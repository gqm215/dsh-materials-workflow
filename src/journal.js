/**
 * Commit journal / crash-recovery skeleton (spec §4.4, ADR-0008, B-03).
 *
 * Single journal, single state commit point:
 *
 *   commit(runDir, {newState, kind, events, ...}):
 *     1. writeFileAtomic(.workflow/journal.json, journal)   // intent (fsync)
 *     2. writeFileAtomic(.workflow/state.json, newState)    // THE commit point
 *     3. append events idempotently by txId
 *     4. rebuild evidence at newState.revision
 *     5. upsert idempotency record
 *     6. unlink journal
 *
 * Crash semantics (C1 process crash):
 *   - before state rename: state is old; recover() rolls BACK (drops journal,
 *     removes temp files; uncommitted artifacts stay unreferenced).
 *   - after state rename: state.revision >= journal.targetRevision; recover()
 *     rolls FORWARD (re-appends events idempotently, rebuilds evidence,
 *     upserts idempotency, removes journal).
 *
 * `kind:'publish'` journals are written by the publish transaction (PR-09)
 * and recovered here per §4.4.2: dest hash == journal.files => roll-forward
 * (never mark a valid publish failed); dest missing => roll-back; dest
 * present with mismatched hashes/file set => isolate into publish-failed/,
 * do not mark completed; state already completed but dest drifted => record
 * publish/drift-detected and do NOT modify files.
 *
 * This module owns NO run business state: callers supply the full newState
 * and idempotent hooks (rebuildEvidence/sealEvidence, upsertIdempotency,
 * onRollback, onNoJournal). CAS/expectedRevision checks happen in the caller
 * while holding the run lock and before calling commit().
 */

import { randomUUID } from 'node:crypto';
import { appendFile, cp, mkdir, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  DEFAULT_JOURNAL_KIND,
  JOURNAL_KINDS,
  PUBLISH_JOURNAL_KIND,
  RUN_META_DIR,
  RUN_PATHS,
  STORAGE_EVENTS,
} from './constants.js';
import {
  invalidArgument,
  isMaterialsError,
  journalCorrupt,
  journalExists,
  journalInvalid,
  runUnreadable,
} from './errors.js';
import {
  appendJsonl,
  cleanupTempFiles,
  fault as rawFault,
  faultMatches,
  hashFile,
  jsonText,
  listFiles,
  parseJsonlTolerantText,
  pathExists,
  readJsonIfExists,
  readJsonlTolerant,
  renameWithRetry,
  safeResolve,
  toPosix,
  writeFileAtomic,
} from './fsx.js';
import { nowIso } from './time.js';

const { join } = path;

/* -------------------------------------------------------------------------- */
/* Paths                                                                      */
/* -------------------------------------------------------------------------- */

export function workflowDir(runDir) {
  return join(path.resolve(runDir), RUN_META_DIR);
}

/** `<run>/.workflow/journal.json` */
export function journalFile(runDir) {
  return join(path.resolve(runDir), RUN_PATHS.journal);
}

/** `<run>/.workflow/state.json` */
export function stateFile(runDir) {
  return join(path.resolve(runDir), RUN_PATHS.state);
}

/** `<run>/.workflow/events.jsonl` */
export function eventsFile(runDir) {
  return join(path.resolve(runDir), RUN_PATHS.events);
}

/** Run-lock directory for a run (re-exported for convenience). */
export function runLockDir(runDir) {
  return join(path.resolve(runDir), RUN_PATHS.lockDir);
}

/** Re-exported fault injection helper so callers can add protocol points. */
export const fault = rawFault;

/* -------------------------------------------------------------------------- */
/* Validation                                                                 */
/* -------------------------------------------------------------------------- */

const HEX64 = /^[0-9a-f]{64}$/;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function safePublishRelPath(value) {
  if (typeof value !== 'string' || value.length === 0) return false;
  const normalized = value.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) return false;
  for (const seg of normalized.split('/')) {
    if (seg === '' || seg === '.' || seg === '..') return false;
  }
  return true;
}

function validatePublish(publish) {
  if (!isPlainObject(publish)) throw journalInvalid('publish journal 缺少 publish 对象');
  if (typeof publish.dest !== 'string' || publish.dest.length === 0 || !path.isAbsolute(publish.dest)) {
    throw journalInvalid('publish.dest 必须是非空绝对路径');
  }
  if (typeof publish.tmp !== 'string' || publish.tmp.length === 0) {
    throw journalInvalid('publish.tmp 必须是非空字符串');
  }
  if (!Array.isArray(publish.files) || publish.files.length === 0) {
    throw journalInvalid('publish.files 必须是非空数组');
  }
  for (const file of publish.files) {
    if (!isPlainObject(file)) throw journalInvalid('publish.files 每项必须是对象');
    if (!safePublishRelPath(file.path)) throw journalInvalid(`publish.files[].path 非法：${String(file.path)}`);
    if (typeof file.sha256 !== 'string' || !HEX64.test(file.sha256)) {
      throw journalInvalid(`publish.files[].sha256 必须是 64 位小写 hex：${String(file.path)}`);
    }
    if (file.bytes !== undefined && (!Number.isInteger(file.bytes) || file.bytes < 0)) {
      throw journalInvalid(`publish.files[].bytes 必须是非负整数：${String(file.path)}`);
    }
  }
  return publish;
}

/**
 * Validate and normalize a journal object per §4.4. Throws JOURNAL_INVALID
 * with a reason on shape violations (never silently drops fields).
 */
export function validateJournal(journal) {
  if (!isPlainObject(journal)) throw journalInvalid('journal 必须是对象');
  if (typeof journal.txId !== 'string' || journal.txId.length === 0) {
    throw journalInvalid('txId 必须是非空字符串');
  }
  if (!JOURNAL_KINDS.includes(journal.kind)) {
    throw journalInvalid(`未知 journal kind：${String(journal.kind)}`);
  }
  if (!isPlainObject(journal.newState)) throw journalInvalid('newState 必须是对象');
  if (!Number.isInteger(journal.newState.revision) || journal.newState.revision < 1) {
    throw journalInvalid('newState.revision 必须是 >=1 的整数');
  }
  if (!Number.isInteger(journal.targetRevision) || journal.targetRevision < 1) {
    throw journalInvalid('targetRevision 必须是 >=1 的整数');
  }
  if (journal.targetRevision !== journal.newState.revision) {
    throw journalInvalid(
      `targetRevision (${journal.targetRevision}) 必须等于 newState.revision (${journal.newState.revision})`,
    );
  }
  if (!Array.isArray(journal.events)) throw journalInvalid('events 必须是数组');
  for (const ev of journal.events) {
    if (!isPlainObject(ev)) throw journalInvalid('events 每项必须是对象');
    if (ev.txId !== undefined && ev.txId !== journal.txId) {
      throw journalInvalid('events[].txId 与 journal.txId 不一致');
    }
  }
  if (journal.dataRevisions !== undefined && journal.dataRevisions !== null && !isPlainObject(journal.dataRevisions)) {
    throw journalInvalid('dataRevisions 必须是对象或 null');
  }
  if (journal.kind === PUBLISH_JOURNAL_KIND) {
    validatePublish(journal.publish);
  } else if (journal.publish !== undefined && journal.publish !== null) {
    throw journalInvalid('只有 kind:publish 的 journal 可以带 publish 字段');
  }
  return journal;
}

/* -------------------------------------------------------------------------- */
/* Journal read / begin / remove                                              */
/* -------------------------------------------------------------------------- */

/**
 * Read `.workflow/journal.json`. Returns `null` when absent. A file that
 * cannot be parsed throws JOURNAL_CORRUPT; a parseable file with the wrong
 * shape throws JOURNAL_INVALID (both carry `{path, reason}`).
 */
export async function readJournal(runDir) {
  const file = journalFile(runDir);
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw journalCorrupt(file, err.message);
  }
  return validateJournal(parsed);
}

/** Read raw journal JSON (for diagnostics); `null` when absent. */
export async function readRawJournal(runDir) {
  return readJsonIfExists(journalFile(runDir));
}

/**
 * Begin a transaction: atomically write the intent journal (fsync).
 * Refuses to start when a journal already exists (single-journal invariant;
 * callers hold the run lock and should recover first).
 */
export async function beginJournal(runDir, journalInput, options = {}) {
  const { fsync = true, clock } = options;
  const input = isPlainObject(journalInput) ? journalInput : {};
  const newState = input.newState;
  if (!isPlainObject(newState) || !Number.isInteger(newState.revision) || newState.revision < 1) {
    throw journalInvalid('newState.revision 必须是 >=1 的整数');
  }
  const txId = input.txId ?? randomUUID();
  const journal = {
    ...input,
    txId,
    kind: input.kind ?? DEFAULT_JOURNAL_KIND,
    targetRevision: input.targetRevision ?? newState.revision,
    newState,
    events: input.events ?? [],
    dataRevisions: input.dataRevisions ?? newState.dataRevisions ?? null,
    createdAt: input.createdAt ?? nowIso(clock),
  };
  validateJournal(journal);
  const file = journalFile(runDir);
  if (await pathExists(file)) throw journalExists(file);
  await writeFileAtomic(file, jsonText(journal), { fsync });
  fault('after-journal-write', { target: journal.kind });
  if (journal.kind === PUBLISH_JOURNAL_KIND) fault('after-publish-journal', { target: 'publish' });
  return journal;
}

/** Alias: write the intent journal (`writeJournal`). */
export const writeJournal = beginJournal;

/** Remove `.workflow/journal.json` (missing is fine). */
export async function removeJournal(runDir, { injectFault = true } = {}) {
  if (injectFault) fault('before-journal-remove', { target: 'journal.json' });
  await rm(journalFile(runDir), { force: true });
}

/* -------------------------------------------------------------------------- */
/* State read / write                                                         */
/* -------------------------------------------------------------------------- */

/**
 * Read `.workflow/state.json`; `null` when absent. Corrupt JSON or a missing
 * integer `revision` is reported as RUN_UNREADABLE (never silently ignored).
 */
export async function readState(runDir, { allowMissing = true } = {}) {
  const file = stateFile(runDir);
  let value;
  try {
    value = await readJsonIfExists(file);
  } catch (err) {
    if (isMaterialsError(err) && err.code === 'INVALID_JSON') {
      throw runUnreadable(`状态文件无法解析：${file}`, { path: file, reason: err.details?.reason });
    }
    throw err;
  }
  if (value === null) {
    if (!allowMissing) throw runUnreadable(`状态文件不存在：${file}`, { path: file, reason: 'missing' });
    return null;
  }
  if (!isPlainObject(value) || !Number.isInteger(value.revision) || value.revision < 1) {
    throw runUnreadable(`状态文件缺少合法 revision：${file}`, { path: file, reason: 'invalid-revision' });
  }
  return value;
}

/**
 * THE single state commit point: atomically write `.workflow/state.json`
 * (fsync). Intentionally low-level; the caller holds the run lock and has
 * already validated CAS. Emits `before-state-write` / `after-state-write`
 * fault points (target `state.json`).
 */
export async function writeState(runDir, newState, options = {}) {
  const { fsync = true, injectFault = true } = options;
  if (!isPlainObject(newState) || !Number.isInteger(newState.revision) || newState.revision < 1) {
    throw invalidArgument('writeState 需要带合法 revision 的 state 对象');
  }
  if (injectFault) fault('before-state-write', { target: 'state.json' });
  await writeFileAtomic(stateFile(runDir), jsonText(newState), { fsync });
  if (injectFault) fault('after-state-write', { target: 'state.json' });
  return newState;
}

/* -------------------------------------------------------------------------- */
/* Events (audit, txId-idempotent, recoverable tail — BL-3)                   */
/* -------------------------------------------------------------------------- */

/** Prefix/suffix of quarantined corrupt events tails (`.workflow/events.corrupt-<ts>.log`). */
export const EVENTS_CORRUPT_PREFIX = 'events.corrupt-';
export const EVENTS_CORRUPT_SUFFIX = '.log';

function eventsCorruptStamp(clock) {
  // 2026-12-30T02:00:00.000Z -> 20261230T020000000Z (sortable, collision handled below)
  return nowIso(clock).replace(/[-:]/g, '').replace('.', '');
}

/**
 * Read events.jsonl for audit/diagnostics without modifying it. Tolerates
 * only a corrupt/partial TAIL (see `parseJsonlTolerantText`): the valid
 * complete prefix is returned. Corruption in the middle still throws
 * INVALID_JSON (fail-closed). Missing file => [].
 */
export async function readEvents(runDir) {
  const parsed = await readJsonlTolerant(eventsFile(runDir), { allowMissing: true });
  return parsed.events;
}

/**
 * Repair a crash-damaged events.jsonl tail (BL-3). Only the tail is ever
 * quarantined:
 *   - unterminated final fragment (crash mid-append), or
 *   - the final non-empty line when the file ends with a newline.
 * Middle corruption throws INVALID_JSON and leaves the file untouched.
 *
 * Order: (1) copy the exact raw tail bytes to
 * `.workflow/events.corrupt-<stamp>.log` (auditable, never overwritten —
 * a numeric suffix is added on collision), then (2) atomically truncate
 * events.jsonl to the last complete valid line. Returns
 * `{repaired, events, backupPath, backupFile, tailText, tailReason, truncatedBytes, file}`.
 * The caller records the returned finding (see `eventsRepairFinding`).
 */
export async function repairEventsTail(runDir, { clock, fsync = true } = {}) {
  const runDirAbs = path.resolve(runDir);
  const file = eventsFile(runDirAbs);
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { repaired: false, events: [], backupPath: null, backupFile: null, tailText: null, tailReason: null, truncatedBytes: 0, file };
    }
    throw err;
  }
  const parsed = parseJsonlTolerantText(text, file);
  if (!parsed.tailReason) {
    return { repaired: false, events: parsed.events, backupPath: null, backupFile: null, tailText: null, tailReason: null, truncatedBytes: 0, file };
  }
  const metaDir = workflowDir(runDirAbs);
  await mkdir(metaDir, { recursive: true });
  const stamp = eventsCorruptStamp(clock);
  let backupFile = `${EVENTS_CORRUPT_PREFIX}${stamp}${EVENTS_CORRUPT_SUFFIX}`;
  let backupPath = join(metaDir, backupFile);
  let n = 1;
  while (await pathExists(backupPath)) {
    backupFile = `${EVENTS_CORRUPT_PREFIX}${stamp}-${n}${EVENTS_CORRUPT_SUFFIX}`;
    backupPath = join(metaDir, backupFile);
    n += 1;
  }
  // 1) Preserve raw tail bytes first (fsync), 2) then truncate to the valid prefix.
  await writeFileAtomic(backupPath, parsed.tailText, { fsync: true });
  await writeFileAtomic(file, parsed.validText, { fsync });
  return {
    repaired: true,
    events: parsed.events,
    backupPath,
    backupFile,
    tailText: parsed.tailText,
    tailReason: parsed.tailReason,
    truncatedBytes: parsed.tailBytes,
    file,
  };
}

/** Finding string recorded in recovery results / `run/recovered` events for a tail repair. */
export function eventsRepairFinding(repair) {
  if (!repair || repair.repaired !== true) return null;
  return `events-tail-repaired:${repair.backupFile}:${repair.tailReason}`;
}

function noteRepair(findings, repair) {
  const finding = eventsRepairFinding(repair);
  if (finding && !findings.includes(finding)) findings.push(finding);
}

/**
 * Append audit events at most once per txId (spec §4.4 step 3 / §4.4.2).
 * Every event gets `txId` and `at` (if absent). If any existing event already
 * carries this txId, nothing is appended (`skipped:true`).
 *
 * BL-3: before appending, a crash-damaged tail (half line / corrupt final
 * line) is backed up to `.workflow/events.corrupt-<ts>.log` and truncated;
 * the returned `eventsRepair` carries that repair for the caller to record.
 * Corruption in the MIDDLE of the file still throws INVALID_JSON (fail-closed,
 * file untouched).
 *
 * Fault injection `after-events-partial`: after the journal/state commit,
 * half of the next event line is appended (no newline) and the process exits
 * 137, simulating a crash mid-append so recovery exercises the tail repair.
 */
export async function appendEventsIdempotent(runDir, events, options = {}) {
  const { txId, clock, fsync = false } = options;
  if (typeof txId !== 'string' || txId.length === 0) {
    throw invalidArgument('appendEventsIdempotent 需要 txId');
  }
  const list = (events ?? []).map((event) => {
    if (!isPlainObject(event)) throw invalidArgument('事件必须是对象');
    if (event.txId !== undefined && event.txId !== txId) {
      throw invalidArgument(`事件 txId 不一致：${event.txId} !== ${txId}`);
    }
    return { at: event.at ?? nowIso(clock), ...event, txId };
  });
  if (list.length === 0) return { appended: 0, skipped: false, txId };
  const runDirAbs = path.resolve(runDir);
  const file = eventsFile(runDirAbs);
  const repair = await repairEventsTail(runDirAbs, { clock, fsync });
  const existing = repair.events;
  const repairField = repair.repaired ? { eventsRepair: repair } : {};
  if (existing.some((event) => event && event.txId === txId)) {
    return { appended: 0, skipped: true, txId, ...repairField };
  }
  // Fault injection: leave a half-written event line on disk, then die.
  if (faultMatches('after-events-partial', { target: txId })) {
    const fullText = list.map((event) => `${JSON.stringify(event)}\n`).join('');
    const partial = fullText.slice(0, Math.max(1, Math.floor(fullText.length / 2)));
    await appendFile(file, partial, 'utf8');
    rawFault('after-events-partial', { target: txId }); // exits 137 when matched
  }
  const result = await appendJsonl(file, list, { fsync });
  return { appended: result.appended, skipped: false, txId, ...repairField };
}

/**
 * Append a `run/recovered` audit event with the recovery findings. txId is
 * derived from the recovery action/journal so repeated recovery is idempotent.
 */
export async function appendRecoveredEvent(runDir, { findings = [], runId, revision, txId, clock } = {}) {
  const eventTxId = txId ?? `recovered:${randomUUID()}`;
  const event = {
    type: STORAGE_EVENTS.runRecovered,
    runId: runId ?? null,
    revision: revision ?? null,
    findings,
  };
  return appendEventsIdempotent(runDir, [event], { txId: eventTxId, clock });
}

/* -------------------------------------------------------------------------- */
/* Generic commit (ordinary control-plane transaction)                        */
/* -------------------------------------------------------------------------- */

/**
 * Execute one ordinary commit transaction (§4.4 pseudo-code).
 *
 * Required: `newState` (fully formed, `revision = previous + 1`).
 * Options:
 *   - `kind` ('stage' | 'approve' | 'revise' | 'reconfirm' | 'resume' | 'reopen')
 *   - `events` (array; get txId/at injected)
 *   - `dataRevisions` (defaults to newState.dataRevisions)
 *   - `txId` (default randomUUID), `clock`, `fsync=true`
 *   - `idempotency`: payload object stored in the journal (self-contained) or
 *     a function `(newState, journal) => Promise<void>`
 *   - `upsertIdempotency(newState, journal)`: idempotent hook called at step 5
 *   - `rebuildEvidence(newState, journal)` (alias `evidence`): idempotent hook
 *     at step 4; must set generatedFromRevision = newState.revision
 *   - `onJournalWritten(journal)`: optional diagnostic hook after step 1
 *
 * If any step after the state commit throws, the journal is left in place for
 * `recover()` (roll-forward); the error propagates unchanged. Fault-injection
 * points: after-journal-write, before-state-write, after-state-write,
 * before-evidence, after-evidence, before-journal-remove (plus the
 * writeFileAtomic points after-tmp-write/before-rename/after-rename with
 * targets `journal.json` / `state.json`).
 */
export async function commit(runDir, options = {}) {
  const {
    kind = DEFAULT_JOURNAL_KIND,
    newState,
    events = [],
    dataRevisions,
    txId = randomUUID(),
    clock,
    fsync = true,
    idempotency = null,
    upsertIdempotency = null,
    rebuildEvidence = null,
    evidence = null,
    onJournalWritten = null,
  } = options;
  const runDirAbs = path.resolve(runDir);
  if (!isPlainObject(newState) || !Number.isInteger(newState.revision) || newState.revision < 1) {
    throw invalidArgument('commit 需要带合法 revision 的 newState');
  }
  if (kind === PUBLISH_JOURNAL_KIND) {
    throw invalidArgument('publish 必须走单一的 publish 事务（publishCommit），不能调用通用 commit');
  }
  if (!JOURNAL_KINDS.includes(kind)) throw invalidArgument(`未知提交 kind：${kind}`);

  // Revisions are single-step under the run lock: newState.revision = prev + 1.
  const prev = await readState(runDirAbs);
  if (prev === null) {
    if (newState.revision !== 1) {
      throw invalidArgument(`没有既有 state 时首次提交的 revision 必须为 1（收到 ${newState.revision}）`, {
        actualRevision: newState.revision,
      });
    }
  } else if (newState.revision !== prev.revision + 1) {
    throw invalidArgument(
      `commit 要求 newState.revision = 当前 revision + 1（当前 ${prev.revision}，收到 ${newState.revision}）`,
      { expectedRevision: prev.revision + 1, actualRevision: newState.revision },
    );
  }

  const evidenceHook = rebuildEvidence ?? evidence;
  if (evidenceHook !== null && typeof evidenceHook !== 'function') {
    throw invalidArgument('rebuildEvidence 必须是函数');
  }
  if (upsertIdempotency !== null && typeof upsertIdempotency !== 'function') {
    throw invalidArgument('upsertIdempotency 必须是函数');
  }
  if (idempotency !== null && typeof idempotency !== 'function' && !isPlainObject(idempotency)) {
    throw invalidArgument('idempotency 必须是对象载荷或函数');
  }

  const journal = {
    txId,
    kind,
    targetRevision: newState.revision,
    newState,
    events,
    dataRevisions: dataRevisions ?? newState.dataRevisions ?? null,
    createdAt: nowIso(clock),
  };
  if (isPlainObject(idempotency)) journal.idempotency = idempotency;

  // 1. Intent (fsync).
  await beginJournal(runDirAbs, journal, { fsync, clock });
  if (typeof onJournalWritten === 'function') await onJournalWritten(journal);

  // 2. THE single state commit point (fsync). fault points are inside writeState.
  await writeState(runDirAbs, newState, { fsync });

  // 3. Audit events, idempotent by txId.
  await appendEventsIdempotent(runDirAbs, events, { txId, clock });

  // 4. Evidence rebuild at newState.revision (idempotent).
  if (evidenceHook) {
    fault('before-evidence');
    await evidenceHook(newState, journal);
    fault('after-evidence');
  }

  // 5. Idempotency record (object payload stored in journal is the default).
  if (upsertIdempotency) await upsertIdempotency(newState, journal);
  else if (typeof idempotency === 'function') await idempotency(newState, journal);

  // 6. End of transaction.
  await removeJournal(runDirAbs);

  return { ok: true, txId, kind, journal, state: newState };
}

/* -------------------------------------------------------------------------- */
/* Publish verification / isolation helpers (§4.4.2)                          */
/* -------------------------------------------------------------------------- */

/**
 * Default publish verification used by recover(): dest must exist, its file
 * set must equal `journal.publish.files`, and every file's sha256 (and
 * `bytes`, when given) must match. Returns `{status:'ok'|'missing'|'mismatch',
 * ...details}`. `dest` may be a directory containing `files[].path`, or a
 * single file when `files` has exactly one entry.
 */
export async function verifyPublishFiles(journal) {
  const pub = journal.publish;
  const files = pub.files;
  let destStat;
  try {
    destStat = await stat(pub.dest);
  } catch (err) {
    if (err && err.code === 'ENOENT') return { status: 'missing', dest: pub.dest };
    throw err;
  }

  async function checkOne(absPath, entry) {
    let info;
    try {
      info = await stat(absPath);
    } catch (err) {
      if (err && err.code === 'ENOENT') return { ok: false, reason: 'missing-file', path: entry.path };
      throw err;
    }
    if (!info.isFile()) return { ok: false, reason: 'not-a-file', path: entry.path };
    if (entry.bytes !== undefined && info.size !== entry.bytes) {
      return { ok: false, reason: 'bytes-mismatch', path: entry.path, expected: entry.bytes, actual: info.size };
    }
    const actual = await hashFile(absPath);
    if (actual !== entry.sha256) {
      return { ok: false, reason: 'sha256-mismatch', path: entry.path, expected: entry.sha256, actual };
    }
    return { ok: true, path: entry.path };
  }

  if (destStat.isDirectory()) {
    const present = await listFiles(pub.dest);
    const presentPosix = present.map((p) => toPosix(p));
    const expectedPosix = files.map((f) => toPosix(f.path));
    const presentSet = new Set(presentPosix);
    const expectedSet = new Set(expectedPosix);
    if (presentSet.size !== expectedSet.size || expectedPosix.some((p) => !presentSet.has(p))) {
      return {
        status: 'mismatch',
        reason: 'file-set-mismatch',
        dest: pub.dest,
        expected: expectedPosix,
        present: presentPosix,
      };
    }
    for (const entry of files) {
      // eslint-disable-next-line no-await-in-loop -- small deliverable set
      const abs = safeResolve(pub.dest, toPosix(entry.path));
      // eslint-disable-next-line no-await-in-loop
      const checked = await checkOne(abs, entry);
      if (!checked.ok) return { status: 'mismatch', reason: checked.reason, dest: pub.dest, ...checked };
    }
    return { status: 'ok', dest: pub.dest, files: files.length };
  }

  if (destStat.isFile()) {
    if (files.length !== 1) {
      return { status: 'mismatch', reason: 'dest-single-file-vs-multiple-files', dest: pub.dest };
    }
    const entry = files[0];
    const base = path.basename(pub.dest);
    if (toPosix(entry.path) !== base && toPosix(entry.path) !== toPosix(pub.dest)) {
      return { status: 'mismatch', reason: 'dest-filename-mismatch', dest: pub.dest, expected: entry.path };
    }
    const checked = await checkOne(pub.dest, entry);
    if (!checked.ok) return { status: 'mismatch', reason: checked.reason, dest: pub.dest, ...checked };
    return { status: 'ok', dest: pub.dest, files: 1 };
  }

  return { status: 'mismatch', reason: 'dest-not-file-or-directory', dest: pub.dest };
}

/**
 * Default isolation move for a mismatched publish: move `dest` into
 * `<run>/50_final/publish-failed/` without deleting it. Never called when
 * state is already completed (drift is only recorded, files untouched).
 */
export async function movePublishFailed(runDir, journal) {
  const dest = journal.publish.dest;
  const failedDir = join(path.resolve(runDir), RUN_PATHS.publishFailedDir);
  await mkdir(failedDir, { recursive: true });
  const base = path.basename(dest);
  let target = join(failedDir, base);
  if (await pathExists(target)) target = join(failedDir, `${base}-${journal.txId}`);
  if (await pathExists(target)) target = join(failedDir, `${base}-${journal.txId}-${Date.now()}`);
  try {
    await renameWithRetry(dest, target, { retries: 5 });
  } catch (err) {
    if (err && err.code === 'EXDEV') {
      await cp(dest, target, { recursive: true, errorOnExist: false, force: false });
      await rm(dest, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 });
    } else {
      throw err;
    }
  }
  return { moved: true, from: dest, to: target };
}

/* -------------------------------------------------------------------------- */
/* Recovery (§4.4 / §4.4.2)                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Recover a run's pending transaction. Call under the run lock (or before
 * any write). Idempotent: a second call after a successful recovery sees no
 * journal and returns `{action:'none'}`.
 *
 * Handlers (all optional):
 *   - `clock`, `fsync`
 *   - `rebuildEvidence(newState, journal)`: ordinary roll-forward evidence;
 *     must be idempotent and set generatedFromRevision = newState.revision.
 *   - `sealEvidence(newState, journal)`: publish roll-forward evidence seal
 *     (falls back to `rebuildEvidence` when absent).
 *   - `upsertIdempotency(newState, journal)`: idempotent idempotency step.
 *   - `onRollback(journal, ctx)`: ordinary roll-back hook (e.g. drop
 *     uncommitted temp artifacts).
 *   - `onNoJournal(ctx)`: called when no journal exists, so callers can do
 *     no-journal reconciliation (evidence behind state, publish pending).
 *   - `verifyPublish(journal)`: override default `verifyPublishFiles`.
 *   - `movePublishFailed(journal, ctx)`: override default isolation move.
 *   - `onPublishRollback(journal, ctx)`, `onPublishFailed(journal, ctx)`,
 *     `onDrift(journal, ctx)`: diagnostics hooks.
 *
 * BL-3: before any branch, a crash-damaged `events.jsonl` tail (half line /
 * corrupt final line) is quarantined to `.workflow/events.corrupt-<ts>.log`
 * and truncated; a finding `events-tail-repaired:<backup>:<reason>` is added
 * to `findings` (and surfaced in the caller's `run/recovered` event). Middle
 * corruption still throws INVALID_JSON and leaves the journal in place.
 *
 * Returns `{action, kind, txId, targetRevision, journal, state, findings}`
 * where action is one of:
 *   'none' | 'roll-forward' | 'roll-back' | 'failed-isolated' | 'drift-detected'.
 */
export async function recover(runDir, handlers = {}) {
  const runDirAbs = path.resolve(runDir);
  const clock = handlers.clock;
  const fsync = handlers.fsync !== false;
  const findings = [];

  const journal = await readJournal(runDirAbs);
  const state = await readState(runDirAbs);

  // BL-3: repair a crash-damaged events tail before any roll-forward appends
  // events (and even on the no-journal path, so a half-written audit line
  // never blocks recovery). Middle corruption throws (fail-closed) before
  // anything is modified; the journal stays in place for diagnosis.
  const eventsRepair0 = await repairEventsTail(runDirAbs, { clock, fsync });
  noteRepair(findings, eventsRepair0);

  if (!journal) {
    let extra = null;
    if (typeof handlers.onNoJournal === 'function') {
      extra = await handlers.onNoJournal({ runDir: runDirAbs, state, clock });
    }
    return { action: 'none', kind: null, txId: null, targetRevision: null, journal: null, state, findings, extra };
  }

  const kind = journal.kind;
  const txId = journal.txId;
  const targetRevision = journal.targetRevision;
  const stateRevision = state ? state.revision : null;
  const committed = Boolean(state && state.revision >= targetRevision);

  /* ------------------------------ publish ------------------------------ */
  if (kind === PUBLISH_JOURNAL_KIND) {
    const verify = typeof handlers.verifyPublish === 'function'
      ? handlers.verifyPublish
      : (j) => verifyPublishFiles(j);
    const verdict = await verify(journal, { runDir: runDirAbs, state });
    const status = verdict && verdict.status;

    if (status === 'ok') {
      // Roll-forward: re-seal evidence at targetRevision (idempotent), write
      // state if not yet committed, then events/idempotency, then drop journal.
      // This applies whether or not state was already written (§4.4.2 row 1).
      const seal = handlers.sealEvidence ?? handlers.rebuildEvidence ?? null;
      if (seal) {
        fault('before-evidence');
        await seal(journal.newState, journal);
        fault('after-evidence');
      }
      let finalState = state;
      const alreadyCompleted = Boolean(state && state.status === 'completed' && state.revision >= targetRevision);
      if (alreadyCompleted) {
        findings.push('publish-state-already-committed');
      } else {
        fault('before-publish-state');
        await writeState(runDirAbs, journal.newState, { fsync });
        fault('after-publish-state');
        finalState = journal.newState;
        findings.push('publish-state-written');
      }
      const evRes = await appendEventsIdempotent(runDirAbs, journal.events, { txId, clock });
      noteRepair(findings, evRes.eventsRepair);
      if (typeof handlers.upsertIdempotency === 'function') {
        await handlers.upsertIdempotency(finalState, journal);
      }
      if (typeof handlers.onPublishRollForward === 'function') {
        await handlers.onPublishRollForward(journal, { runDir: runDirAbs, state: finalState });
      }
      await removeJournal(runDirAbs);
      findings.push('publish-roll-forward');
      return { action: 'roll-forward', kind, txId, targetRevision, journal, state: finalState, findings, verdict };
    }

    // State already completed but dest is missing/mismatched: drift. Never
    // move files and never mark the completed run failed; record the event.
    if (state && state.status === 'completed' && state.revision >= targetRevision) {
      const detail = { dest: journal.publish.dest, verdict: verdict ?? null };
      const driftEv = await appendEventsIdempotent(
        runDirAbs,
        [{ type: STORAGE_EVENTS.publishDriftDetected, runId: state.runId ?? null, revision: state.revision, details: detail }],
        { txId: `${txId}:drift`, clock },
      );
      noteRepair(findings, driftEv.eventsRepair);
      if (typeof handlers.onDrift === 'function') {
        await handlers.onDrift(journal, { runDir: runDirAbs, state, verdict });
      }
      await removeJournal(runDirAbs);
      findings.push('publish-drift-detected');
      return { action: 'drift-detected', kind, txId, targetRevision, journal, state, findings, verdict };
    }

    if (status === 'missing') {
      // Roll-back: publish never became visible. Drop tmp + journal; state
      // stays at the publish-current revision (approval handling is the
      // caller's job via onPublishRollback).
      try {
        await rm(journal.publish.tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 });
      } catch (err) {
        findings.push(`publish-tmp-cleanup-failed:${err?.code ?? err?.message}`);
      }
      if (typeof handlers.onPublishRollback === 'function') {
        await handlers.onPublishRollback(journal, { runDir: runDirAbs, state, verdict });
      }
      await removeJournal(runDirAbs);
      findings.push('publish-roll-back');
      return { action: 'roll-back', kind, txId, targetRevision, journal, state, findings, verdict };
    }

    if (status === 'mismatch') {
      const mover = typeof handlers.movePublishFailed === 'function'
        ? handlers.movePublishFailed
        : (j) => movePublishFailed(runDirAbs, j);
      let move = null;
      let moveError = null;
      try {
        move = await mover(journal, { runDir: runDirAbs, state, verdict });
      } catch (err) {
        moveError = err;
        findings.push(`publish-isolation-failed:${err?.code ?? err?.message}`);
      }
      try {
        await rm(journal.publish.tmp, { recursive: true, force: true, maxRetries: 2, retryDelay: 20 });
      } catch {
        /* tmp is normally gone (renamed to dest); cleanup is best-effort */
      }
      const failedEv = await appendEventsIdempotent(
        runDirAbs,
        [{
          type: STORAGE_EVENTS.publishFailed,
          runId: state?.runId ?? journal.newState.runId ?? null,
          revision: state?.revision ?? null,
          details: { dest: journal.publish.dest, verdict: verdict ?? null, movedTo: move?.to ?? null },
        }],
        { txId: `${txId}:failed`, clock },
      );
      noteRepair(findings, failedEv.eventsRepair);
      if (typeof handlers.onPublishFailed === 'function') {
        await handlers.onPublishFailed(journal, { runDir: runDirAbs, state, verdict, move, moveError });
      }
      if (!moveError) await removeJournal(runDirAbs);
      findings.push('publish-failed-isolated');
      return {
        action: 'failed-isolated',
        kind,
        txId,
        targetRevision,
        journal,
        state,
        findings,
        verdict,
        move,
        ...(moveError ? { moveError } : {}),
      };
    }

    throw journalInvalid(`publish 恢复无法判定的 dest 状态：${String(status)}`, { txId });
  }

  /* --------------------------- ordinary commits ------------------------- */
  if (committed) {
    // Roll-forward: state is authoritative. If state is somehow ahead of the
    // journal target, rebuild evidence for the current state revision.
    const authoritativeState = state.revision > targetRevision ? state : journal.newState;
    if (state.revision > targetRevision) findings.push('journal-target-behind-state');
    const evRes = await appendEventsIdempotent(runDirAbs, journal.events, { txId, clock });
    noteRepair(findings, evRes.eventsRepair);
    if (typeof handlers.rebuildEvidence === 'function') {
      fault('before-evidence');
      await handlers.rebuildEvidence(authoritativeState, journal);
      fault('after-evidence');
    }
    if (typeof handlers.upsertIdempotency === 'function') {
      await handlers.upsertIdempotency(authoritativeState, journal);
    }
    await removeJournal(runDirAbs);
    findings.push('roll-forward');
    return { action: 'roll-forward', kind, txId, targetRevision, journal, state: authoritativeState, findings };
  }

  // Roll-back: state is absent or behind; drop journal + temp files. Any
  // uncommitted artifacts stay on disk but are not referenced by state.
  let tmpRemoved = [];
  try {
    tmpRemoved = await cleanupTempFiles(workflowDir(runDirAbs));
  } catch (err) {
    findings.push(`tmp-cleanup-failed:${err?.code ?? err?.message}`);
  }
  if (typeof handlers.onRollback === 'function') {
    await handlers.onRollback(journal, { runDir: runDirAbs, state, tmpRemoved });
  }
  await removeJournal(runDirAbs);
  findings.push('roll-back');
  return { action: 'roll-back', kind, txId, targetRevision, journal, state, findings, tmpRemoved };
}

/** Alias: `recoverJournal(runDir, handlers)`. */
export const recoverJournal = recover;

/** Clean `.workflow/*.tmp` leftovers for a run (never touches committed files). */
export async function cleanupWorkflowTemps(runDir) {
  return cleanupTempFiles(workflowDir(runDir));
}

/* Short aliases matching the "begin/read/write/commit/recover" vocabulary. */
export const begin = beginJournal;
export const read = readJournal;
export const write = beginJournal;
