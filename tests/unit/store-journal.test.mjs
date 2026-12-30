/**
 * Journal / commit / crash-recovery skeleton tests (PR-01; spec §4.4, §4.4.2,
 * TEST-STORE-03/06/13 storage-layer parts).
 *
 * Real crash windows are produced by spawning a child that commits (or begins
 * a journal) with NODE_ENV=test + MATERIALS_TEST_FAULT, exiting 137 at the
 * injected point. The parent then runs recover() against the on-disk leftovers.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  mkdir,
  readFile,
  readdir,
  writeFile,
} from 'node:fs/promises';
import {
  appendEventsIdempotent,
  appendRecoveredEvent,
  beginJournal,
  cleanupWorkflowTemps,
  commit,
  eventsRepairFinding,
  eventsFile,
  journalFile,
  readEvents,
  readJournal,
  readState,
  recover,
  repairEventsTail,
  removeJournal,
  stateFile,
  verifyPublishFiles,
  workflowDir,
  writeState,
} from '../../src/journal.js';
import { MaterialsError } from '../../src/errors.js';
import {
  hashText,
  jsonText,
  listTempFiles,
  pathExists,
  readJsonIfExists,
  writeJsonAtomic,
} from '../../src/fsx.js';
import { isIsoUtc } from '../../src/time.js';
import { HELPERS_DIR, makeTempDir } from './helpers/store-tmp.mjs';
import { killChild, parseResult, spawnNode } from './helpers/store-proc.mjs';

const { join } = path;
const CHILD = join(HELPERS_DIR, 'store-journal-child.mjs');
const RUN_ID = 'demo-20261230-a1b2';

function baseState(overrides = {}) {
  return {
    schemaVersion: 2,
    kind: 'materials-workflow/run',
    runId: RUN_ID,
    requirementId: RUN_ID,
    status: 'active',
    revision: 1,
    currentStageIndex: 1,
    stages: [
      { id: 'intake', status: 'done', attempts: 1, artifacts: [], lastChecks: [] },
      { id: 'draft', status: 'current', attempts: 0, artifacts: [], lastChecks: [] },
    ],
    dataRevisions: { coverage: 0, board: 0, evidence: 0 },
    payload: 0,
    ...overrides,
  };
}

async function seedState(runDir, overrides = {}) {
  const state = baseState(overrides);
  await writeState(runDir, state, { injectFault: false });
  return state;
}

function makeEvidenceHook(runDir, calls, extra = {}) {
  return async (newState, journal) => {
    calls.push({ revision: newState.revision, txId: journal.txId, kind: journal.kind });
    await writeJsonAtomic(join(workflowDir(runDir), 'evidence.json'), {
      generatedFromRevision: newState.revision,
      runId: newState.runId ?? null,
      ...extra,
    });
  };
}

function makeIdemHook(runDir, calls) {
  return async (newState, journal) => {
    calls.push({ revision: newState.revision, txId: journal.txId, requestId: journal.idempotency?.requestId ?? null });
    await writeJsonAtomic(join(workflowDir(runDir), 'idem.json'), {
      revision: newState.revision,
      txId: journal.txId,
      requestId: journal.idempotency?.requestId ?? null,
    });
  };
}

async function spawnCrash(runDir, mode, { fault, extra = [], env = {} } = {}) {
  const proc = spawnNode(CHILD, [runDir, mode, ...extra], {
    env: { NODE_ENV: 'test', MATERIALS_TEST_FAULT: fault, ...env },
  });
  const done = await proc.done;
  return { done, proc, result: done.stdout.includes('RESULT ') ? parseResult(done.stdout) : null };
}

/** Build a publish journal + on-disk publish artifacts for recovery tests. */
async function publishFixture(root, { tag = 'dest', stateOverrides = {}, fileContent = 'expected deliverable\n', journalFiles, destPresent = true, extraFiles = [] } = {}) {
  const runDir = join(root, `_dsh-${tag}`, 'runs', RUN_ID);
  const deliverablesParent = join(root, `deliverables-${tag}`);
  const dest = join(deliverablesParent, RUN_ID);
  const deliverableName = 'deliverable.md';
  const deliverableText = fileContent;
  const sha256 = hashText(deliverableText);
  const bytes = Buffer.byteLength(deliverableText, 'utf8');
  const tmp = join(deliverablesParent, `.tmp-publish-${RUN_ID}-token`);

  const current = await seedState(runDir, {
    revision: 5,
    currentStageIndex: 2,
    currentStage: { id: 'publish', kind: 'builtin-publish', title: '发布' },
    stages: [
      { id: 'intake', status: 'done', attempts: 1 },
      { id: 'draft', status: 'done', attempts: 1 },
      { id: 'publish', status: 'current', attempts: 0 },
    ],
    ...stateOverrides,
  });
  const newState = {
    ...current,
    revision: 6,
    status: 'completed',
    completedAt: '2026-12-30T03:00:00.000Z',
    currentStageIndex: 3,
    stages: current.stages.map((s) => ({ ...s, status: 'done', attempts: s.attempts + (s.id === 'publish' ? 1 : 0) })),
    outcome: { acceptanceMet: true, humanApproval: 'approved', deliverableSha256: sha256 },
  };
  const files = journalFiles ?? [{ path: deliverableName, sha256, bytes }];
  const txId = `tx-publish-${tag}`;
  const journal = {
    txId,
    kind: 'publish',
    targetRevision: newState.revision,
    newState,
    events: [
      { type: 'publish/completed', stageId: 'publish', revision: newState.revision },
      { type: 'run/completed', revision: newState.revision },
    ],
    dataRevisions: { coverage: 0, board: 0, evidence: 1 },
    publish: { dest, tmp, files },
  };
  if (destPresent) {
    await mkdir(dest, { recursive: true });
    await writeFile(join(dest, deliverableName), deliverableText);
    for (const [name, content] of extraFiles) await writeFile(join(dest, name), content);
  }
  return { runDir, dest, tmp, journal, newState, current, sha256, deliverableName, deliverableText, deliverablesParent };
}

/* -------------------------------------------------------------------------- */
/* Happy path: journal -> state commit -> events -> evidence -> idem -> unlink */
/* -------------------------------------------------------------------------- */

test('TEST-STORE-03 commit 正常路径：单个 journal、唯一 state 提交点、events/evidence/幂等后删除 journal', async (t) => {
  const dir = await makeTempDir(t);
  const runDir = join(dir, 'runs', RUN_ID);
  const state1 = await seedState(runDir);
  assert.equal(await readJournal(runDir), null);
  assert.deepEqual(await readEvents(runDir), []);

  const newState = {
    ...state1,
    revision: 2,
    currentStageIndex: 2,
    payload: 1,
    updatedAt: '2026-12-30T02:00:00.000Z',
  };
  const events = [
    { type: 'stage/completed', stageId: 'draft', revision: 2 },
    { type: 'stage/advanced', from: 'draft', to: 'render', revision: 2 },
  ];
  const idemPayload = { requestId: 'req-1', kind: 'submit', stageId: 'draft', subjectDigest: 'a'.repeat(64), result: { ok: true } };
  const evidenceCalls = [];
  const idemCalls = [];
  let capturedJournal = null;
  let capturedAtHook = null;

  const result = await commit(runDir, {
    kind: 'stage',
    newState,
    events,
    txId: 'tx-happy-1',
    idempotency: idemPayload,
    rebuildEvidence: makeEvidenceHook(runDir, evidenceCalls, { sealedAt: null }),
    upsertIdempotency: makeIdemHook(runDir, idemCalls),
    onJournalWritten: async (journal) => {
      capturedJournal = journal;
      // At this moment the journal exists and state is still the old revision.
      capturedAtHook = {
        journalOnDisk: await readJournal(runDir),
        stateOnDisk: await readState(runDir),
      };
    },
  });

  // Journal written before state: intent observed while state was still rev 1.
  assert.equal(capturedJournal.txId, 'tx-happy-1');
  assert.equal(capturedAtHook.journalOnDisk.txId, 'tx-happy-1');
  assert.equal(capturedAtHook.stateOnDisk.revision, 1, 'state must still be old right after journal write');
  assert.equal(capturedJournal.kind, 'stage');
  assert.equal(capturedJournal.targetRevision, 2);
  assert.equal(capturedJournal.newState.revision, 2);
  assert.deepEqual(capturedJournal.dataRevisions, newState.dataRevisions);
  assert.deepEqual(capturedJournal.idempotency, idemPayload, 'idempotency payload is self-contained in the journal');
  assert.equal(isIsoUtc(capturedJournal.createdAt), true);

  // Result and final on-disk state.
  assert.equal(result.ok, true);
  assert.equal(result.txId, 'tx-happy-1');
  assert.equal(result.kind, 'stage');
  assert.deepEqual(result.state, newState);
  assert.equal(await readJournal(runDir), null, 'journal removed after the transaction committed');
  assert.deepEqual(await readState(runDir), newState);
  assert.deepEqual(await listTempFiles(workflowDir(runDir)), []);
  assert.equal(await pathExists(join(workflowDir(runDir), 'idem.json')), true);

  // Events carry txId + at; order preserved.
  const eventsOnDisk = await readEvents(runDir);
  assert.equal(eventsOnDisk.length, 2);
  assert.deepEqual(eventsOnDisk.map((e) => e.type), ['stage/completed', 'stage/advanced']);
  for (const ev of eventsOnDisk) {
    assert.equal(ev.txId, 'tx-happy-1');
    assert.equal(isIsoUtc(ev.at), true);
    assert.equal(ev.revision, 2);
  }

  // Evidence rebuilt at newState.revision, idempotency upserted once.
  assert.deepEqual(evidenceCalls, [{ revision: 2, txId: 'tx-happy-1', kind: 'stage' }]);
  assert.deepEqual(await readJsonIfExists(join(workflowDir(runDir), 'evidence.json')), {
    generatedFromRevision: 2,
    runId: RUN_ID,
    sealedAt: null,
  });
  assert.equal(idemCalls.length, 1);
  assert.equal(idemCalls[0].revision, 2);
  assert.equal(idemCalls[0].requestId, 'req-1');
  assert.deepEqual(await readJsonIfExists(join(workflowDir(runDir), 'idem.json')), {
    revision: 2,
    txId: 'tx-happy-1',
    requestId: 'req-1',
  });

  // Second commit without hooks or events still works (rev 3).
  const state3 = { ...newState, revision: 3, payload: 2 };
  const r3 = await commit(runDir, { newState: state3, kind: 'approve' });
  assert.equal(r3.ok, true);
  assert.equal(r3.journal.targetRevision, 3);
  assert.equal(r3.journal.events.length, 0);
  assert.equal((await readState(runDir)).revision, 3);
  assert.equal(await readJournal(runDir), null);
  assert.equal((await readEvents(runDir)).length, 2, 'no events for a commit without events');

  // Revision discipline: commit requires newState.revision === prev + 1.
  await assert.rejects(
    () => commit(runDir, { newState: { ...state3, revision: 5 }, kind: 'stage' }),
    (err) => err.code === 'INVALID_ARGUMENT' && err.details.expectedRevision === 4 && err.details.actualRevision === 5,
  );
  await assert.rejects(
    () => commit(runDir, { newState: { ...state3, revision: 3 }, kind: 'stage' }),
    (err) => err.code === 'INVALID_ARGUMENT',
  );
  // Generic commit refuses publish (must use the single publish transaction).
  await assert.rejects(
    () => commit(runDir, { newState: { ...state3, revision: 4 }, kind: 'publish' }),
    (err) => err.code === 'INVALID_ARGUMENT',
  );
  await assert.rejects(() => commit(runDir, { newState: { revision: 0 }, kind: 'stage' }), (err) => err.code === 'INVALID_ARGUMENT');
  await assert.rejects(() => commit(runDir, { newState: { ...state3, revision: 4 }, kind: 'nonsense' }), (err) => err.code === 'INVALID_ARGUMENT');
  assert.equal((await readState(runDir)).revision, 3, 'rejected commits have no side effects');
  assert.equal(await readJournal(runDir), null);

  // Initial commit on a fresh run must be revision 1.
  const freshRun = join(dir, 'runs', 'fresh-run');
  await assert.rejects(
    () => commit(freshRun, { newState: { revision: 2 }, kind: 'stage' }),
    (err) => err.code === 'INVALID_ARGUMENT',
  );
  const fresh = await commit(freshRun, { newState: baseState({ revision: 1 }), kind: 'stage' });
  assert.equal(fresh.ok, true);
  assert.equal((await readState(freshRun)).revision, 1);
});

/* -------------------------------------------------------------------------- */
/* Crash windows: roll-back (before state commit) and roll-forward (after)    */
/* -------------------------------------------------------------------------- */

test('TEST-STORE-03 故障注入 after-journal-write / before-rename:state.json → roll-back：旧状态可读、重试成功、未入账产物保留但不被引用', async (t) => {
  const dir = await makeTempDir(t);
  const runDir = join(dir, 'runs', RUN_ID);
  const state1 = await seedState(runDir);
  const draftDir = join(runDir, '30_draft');
  await mkdir(draftDir, { recursive: true });
  await writeFile(join(draftDir, 'draft.md'), 'uncommitted draft content');

  // (a) Crash right after the journal intent is durable, before writing state.
  const a = await spawnCrash(runDir, 'commit', { fault: 'after-journal-write' });
  assert.equal(a.done.code, 137, a.done.stderr);
  assert.equal(a.result, null);
  let journal = await readJournal(runDir);
  assert.ok(journal, 'journal intent survived the crash');
  assert.equal(journal.targetRevision, 2);
  assert.equal(journal.newState.revision, 2);
  const crashTxIdA = journal.txId;
  assert.equal((await readState(runDir)).revision, 1, 'state is still old');
  assert.equal((await readState(runDir)).payload, 0);
  assert.deepEqual(await readEvents(runDir), []);
  assert.equal(await pathExists(join(workflowDir(runDir), 'evidence.json')), false);

  const evidenceCallsA = [];
  const idemCallsA = [];
  const rollbackCalls = [];
  const recoveredA = await recover(runDir, {
    rebuildEvidence: makeEvidenceHook(runDir, evidenceCallsA),
    upsertIdempotency: makeIdemHook(runDir, idemCallsA),
    onRollback: async (j, ctx) => rollbackCalls.push({ txId: j.txId, hadDraft: await pathExists(join(ctx.runDir, '30_draft', 'draft.md')) }),
  });
  assert.equal(recoveredA.action, 'roll-back');
  assert.equal(recoveredA.txId, crashTxIdA);
  assert.ok(recoveredA.findings.includes('roll-back'));
  assert.equal(await readJournal(runDir), null, 'journal dropped on roll-back');
  assert.equal((await readState(runDir)).revision, 1);
  assert.equal((await readState(runDir)).payload, 0);
  assert.deepEqual(await readEvents(runDir), [], 'no events for a rolled-back transaction');
  assert.equal(evidenceCallsA.length, 0, 'evidence not rebuilt for rolled-back transaction');
  assert.equal(idemCallsA.length, 0);
  assert.deepEqual(rollbackCalls, [{ txId: crashTxIdA, hadDraft: true }]);
  assert.equal(await readFile(join(draftDir, 'draft.md'), 'utf8'), 'uncommitted draft content', 'uncommitted artifacts are kept but unreferenced');
  assert.equal(await readJsonIfExists(join(workflowDir(runDir), 'evidence.json')), null);

  // Retry commits successfully from the old state.
  const retryState = { ...state1, revision: 2, payload: 1, updatedAt: '2026-12-30T02:00:00.000Z' };
  const retryEvidence = [];
  const retried = await commit(runDir, { newState: retryState, kind: 'stage', rebuildEvidence: makeEvidenceHook(runDir, retryEvidence) });
  assert.equal(retried.ok, true);
  assert.equal((await readState(runDir)).revision, 2);
  assert.equal((await readState(runDir)).payload, 1);
  assert.deepEqual(retryEvidence.map((c) => c.revision), [2]);

  // (b) Crash before the state rename (tmp written, target still old); a tmp
  // file is left behind and must be cleaned by roll-back.
  const b = await spawnCrash(runDir, 'commit', { fault: 'before-rename:state.json' });
  assert.equal(b.done.code, 137, b.done.stderr);
  journal = await readJournal(runDir);
  assert.ok(journal, 'journal exists while state rename never happened');
  assert.equal(journal.targetRevision, 3);
  const txB = journal.txId;
  assert.equal((await readState(runDir)).revision, 2, 'state remains at the previous commit');
  const tmpBefore = await listTempFiles(workflowDir(runDir));
  assert.equal(tmpBefore.length, 1, `expected one leftover state tmp, got ${tmpBefore}`);
  assert.match(tmpBefore[0], /^\.state\.json\.\d+\.[0-9a-f]{12}\.tmp$/);
  assert.deepEqual(await readEvents(runDir), [], 'events from retry were not written because state commit never happened');
  assert.equal(await pathExists(join(workflowDir(runDir), 'evidence.json')), true);
  assert.equal((await readJsonIfExists(join(workflowDir(runDir), 'evidence.json'))).generatedFromRevision, 2, 'evidence still from the previous commit');

  const evidenceCallsB = [];
  const recoveredB = await recover(runDir, { rebuildEvidence: makeEvidenceHook(runDir, evidenceCallsB) });
  assert.equal(recoveredB.action, 'roll-back');
  assert.equal(recoveredB.txId, txB);
  assert.equal(await readJournal(runDir), null);
  assert.deepEqual(await listTempFiles(workflowDir(runDir)), [], 'stale state tmp removed by roll-back');
  assert.equal((await readState(runDir)).revision, 2);
  assert.equal(evidenceCallsB.length, 0);

  // Retrying again succeeds and advances to revision 3.
  const state3 = { ...retryState, revision: 3, payload: 2 };
  const retry2 = await commit(runDir, { newState: state3, kind: 'stage' });
  assert.equal(retry2.ok, true);
  assert.equal((await readState(runDir)).revision, 3);
  assert.equal(await readJournal(runDir), null);
});

test('TEST-STORE-03 故障注入 after-state-write:state.json → roll-forward：补 events/evidence/幂等，state 为准；重复恢复幂等', async (t) => {
  const dir = await makeTempDir(t);
  const runDir = join(dir, 'runs', RUN_ID);
  await seedState(runDir);

  // Child commits with fault right after the state commit point: state rev 2
  // is durable, but events/evidence/idempotency/journal removal never ran.
  const crash = await spawnCrash(runDir, 'commit', { fault: 'after-state-write:state.json' });
  assert.equal(crash.done.code, 137, crash.done.stderr);
  const journal = await readJournal(runDir);
  assert.ok(journal);
  const txId = journal.txId;
  assert.equal(journal.targetRevision, 2);
  assert.equal((await readState(runDir)).revision, 2, 'state commit point already happened');
  assert.equal((await readState(runDir)).payload, 1);
  assert.deepEqual(await readEvents(runDir), [], 'events were not appended before the crash');
  assert.equal(await pathExists(join(workflowDir(runDir), 'evidence.json')), false);
  assert.equal(await pathExists(join(workflowDir(runDir), 'idem.json')), false);
  assert.deepEqual(await listTempFiles(workflowDir(runDir)), []);

  const evidenceCalls = [];
  const idemCalls = [];
  const recovered = await recover(runDir, {
    rebuildEvidence: makeEvidenceHook(runDir, evidenceCalls, { recovered: true }),
    upsertIdempotency: makeIdemHook(runDir, idemCalls),
  });
  assert.equal(recovered.action, 'roll-forward');
  assert.equal(recovered.txId, txId);
  assert.equal(recovered.state.revision, 2);
  assert.ok(recovered.findings.includes('roll-forward'));
  assert.equal(await readJournal(runDir), null, 'journal removed after roll-forward');
  assert.equal((await readState(runDir)).revision, 2);
  assert.equal((await readState(runDir)).payload, 1);

  // Events appended exactly once, carrying the crashed transaction's txId.
  const events = await readEvents(runDir);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'stage/completed');
  assert.equal(events[0].txId, txId);
  assert.equal(events[0].revision, 2);
  assert.equal(isIsoUtc(events[0].at), true);

  // Evidence rebuilt at newState.revision; idempotency from journal payload.
  assert.deepEqual(evidenceCalls, [{ revision: 2, txId, kind: 'stage' }]);
  assert.equal((await readJsonIfExists(join(workflowDir(runDir), 'evidence.json'))).generatedFromRevision, 2);
  assert.deepEqual(idemCalls, [{ revision: 2, txId, requestId: 'req-child' }]);
  assert.deepEqual(await readJsonIfExists(join(workflowDir(runDir), 'idem.json')), {
    revision: 2,
    txId,
    requestId: 'req-child',
  });

  // Recovery is idempotent: a second call sees no journal and touches nothing.
  const second = await recover(runDir, {
    rebuildEvidence: makeEvidenceHook(runDir, evidenceCalls),
    upsertIdempotency: makeIdemHook(runDir, idemCalls),
  });
  assert.equal(second.action, 'none');
  assert.equal(second.journal, null);
  assert.equal((await readEvents(runDir)).length, 1);
  assert.equal(evidenceCalls.length, 1, 'no evidence rebuild without a journal');
  assert.equal(idemCalls.length, 1);
  assert.equal((await readState(runDir)).revision, 2);
});

test('TEST-STORE-03/06 故障注入 before-journal-remove → roll-forward 可重入：events 按 txId 不重复、证据重建幂等', async (t) => {
  const dir = await makeTempDir(t);
  const runDir = join(dir, 'runs', RUN_ID);
  await seedState(runDir);

  const crash = await spawnCrash(runDir, 'commit', { fault: 'before-journal-remove' });
  assert.equal(crash.done.code, 137, crash.done.stderr);
  const journal = await readJournal(runDir);
  assert.ok(journal, 'journal still present because unlink was interrupted');
  const txId = journal.txId;
  assert.equal((await readState(runDir)).revision, 2);
  assert.equal((await readEvents(runDir)).length, 1, 'events were already appended by the child');
  assert.equal((await readEvents(runDir))[0].txId, txId);
  assert.equal((await readJsonIfExists(join(workflowDir(runDir), 'evidence.json'))).generatedFromRevision, 2);
  assert.equal((await readJsonIfExists(join(workflowDir(runDir), 'idem.json'))).requestId, 'req-child');

  const evidenceCalls = [];
  const idemCalls = [];
  const recovered = await recover(runDir, {
    rebuildEvidence: makeEvidenceHook(runDir, evidenceCalls, { recovered: true }),
    upsertIdempotency: makeIdemHook(runDir, idemCalls),
  });
  assert.equal(recovered.action, 'roll-forward');
  assert.equal(recovered.txId, txId);
  assert.equal(await readJournal(runDir), null);

  // Events were NOT duplicated: txId idempotency skipped the append.
  const events = await readEvents(runDir);
  assert.equal(events.length, 1);
  assert.equal(events[0].txId, txId);
  // Evidence rebuilt (idempotent) at the committed revision; idempotency re-upserted.
  assert.deepEqual(evidenceCalls, [{ revision: 2, txId, kind: 'stage' }]);
  assert.equal((await readJsonIfExists(join(workflowDir(runDir), 'evidence.json'))).recovered, true);
  assert.equal((await readJsonIfExists(join(workflowDir(runDir), 'evidence.json'))).generatedFromRevision, 2);
  assert.deepEqual(idemCalls, [{ revision: 2, txId, requestId: 'req-child' }]);

  // Calling recover again is a no-op.
  const again = await recover(runDir, {
    rebuildEvidence: makeEvidenceHook(runDir, evidenceCalls),
    upsertIdempotency: makeIdemHook(runDir, idemCalls),
  });
  assert.equal(again.action, 'none');
  assert.equal((await readEvents(runDir)).length, 1);
  assert.equal(evidenceCalls.length, 1);
  assert.equal(idemCalls.length, 1);
  assert.equal((await readState(runDir)).revision, 2);
  assert.equal(await readJournal(runDir), null);
});

/* -------------------------------------------------------------------------- */
/* Publish recovery table (§4.4.2) — storage-layer skeleton                   */
/* -------------------------------------------------------------------------- */

test('TEST-STORE-13 publish 恢复：dest 哈希/文件集合与 journal.files 一致 → roll-forward（证据封存于最终 revision、state completed、不判失败）', async (t) => {
  const dir = await makeTempDir(t);

  // (a) Crash after publish journal + visible dest, before state commit.
  const fx = await publishFixture(dir, { tag: 'a' });
  await beginJournal(fx.runDir, fx.journal, { clock: () => new Date('2026-12-30T03:00:01.000Z') });
  assert.equal((await readState(fx.runDir)).revision, 5, 'state still publish-current before recovery');
  assert.equal((await readState(fx.runDir)).status, 'active');

  // verifyPublishFiles agrees the published files are intact.
  const verdict = await verifyPublishFiles(fx.journal);
  assert.equal(verdict.status, 'ok');
  assert.equal(verdict.files, 1);

  const sealCalls = [];
  const idemCalls = [];
  const evidenceFile = join(workflowDir(fx.runDir), 'evidence-final.json');
  const recovered = await recover(fx.runDir, {
    sealEvidence: async (newState, journal) => {
      sealCalls.push({ revision: newState.revision, txId: journal.txId, kind: journal.kind });
      await writeJsonAtomic(evidenceFile, {
        generatedFromRevision: newState.revision,
        status: 'complete',
        sealedAt: '2026-12-30T03:00:02.000Z',
      });
    },
    upsertIdempotency: makeIdemHook(fx.runDir, idemCalls),
    onNoJournal: () => {
      throw new Error('must not hit no-journal path');
    },
  });
  assert.equal(recovered.action, 'roll-forward');
  assert.equal(recovered.kind, 'publish');
  assert.equal(recovered.txId, fx.journal.txId);
  assert.ok(recovered.findings.includes('publish-roll-forward'));
  assert.ok(recovered.findings.includes('publish-state-written'));
  assert.equal(await readJournal(fx.runDir), null);

  // Evidence sealed at the final revision (targetRevision === newState.revision).
  assert.deepEqual(sealCalls, [{ revision: 6, txId: fx.journal.txId, kind: 'publish' }]);
  const sealed = await readJsonIfExists(evidenceFile);
  assert.equal(sealed.generatedFromRevision, 6);
  assert.equal(sealed.status, 'complete');

  // State is completed at rev 6; dest is untouched (never judged failed).
  const finalState = await readState(fx.runDir);
  assert.equal(finalState.revision, 6);
  assert.equal(finalState.status, 'completed');
  assert.equal(finalState.outcome.deliverableSha256, fx.sha256);
  assert.equal(await readFile(join(fx.dest, fx.deliverableName), 'utf8'), fx.deliverableText);
  assert.equal(await pathExists(join(fx.runDir, '50_final', 'publish-failed')), false);

  // Events appended once with publish txId; no second journal/state write.
  const events = await readEvents(fx.runDir);
  assert.deepEqual(events.map((e) => e.type), ['publish/completed', 'run/completed']);
  assert.ok(events.every((e) => e.txId === fx.journal.txId));
  assert.equal(idemCalls.length, 1);
  assert.equal(idemCalls[0].revision, 6);

  // Idempotent second recovery.
  const again = await recover(fx.runDir, { sealEvidence: async () => { throw new Error('must not re-seal'); } });
  assert.equal(again.action, 'none');
  assert.equal((await readState(fx.runDir)).revision, 6);
  assert.equal((await readEvents(fx.runDir)).length, 2);

  // (b) Crash after state already written completed, before journal removal:
  // recovery still rolls forward, re-seals idempotently, and does not duplicate events.
  const fx2 = await publishFixture(dir, { tag: 'b' });
  await writeState(fx2.runDir, fx2.newState, { injectFault: false });
  await appendEventsIdempotent(fx2.runDir, fx2.journal.events, { txId: fx2.journal.txId });
  await beginJournal(fx2.runDir, fx2.journal);
  const sealCalls2 = [];
  const recovered2 = await recover(fx2.runDir, {
    sealEvidence: async (newState, journal) => {
      sealCalls2.push({ revision: newState.revision, txId: journal.txId });
    },
  });
  assert.equal(recovered2.action, 'roll-forward');
  assert.ok(recovered2.findings.includes('publish-state-already-committed'));
  assert.deepEqual(sealCalls2, [{ revision: 6, txId: fx2.journal.txId }]);
  assert.equal(await readJournal(fx2.runDir), null);
  assert.equal((await readState(fx2.runDir)).revision, 6);
  assert.equal((await readEvents(fx2.runDir)).length, 2, 'events not duplicated when state was already committed');
  assert.equal(await readFile(join(fx2.dest, fx2.deliverableName), 'utf8'), fx2.deliverableText);
});

test('TEST-STORE-13 publish 恢复：dest 缺失 → roll-back 删 tmp+journal、state 保持 publish current、保留批准待重试；不写第二 journal', async (t) => {
  const dir = await makeTempDir(t);
  const fx = await publishFixture(dir, { tag: 'missing', destPresent: false });
  // tmp staging exists because the rename never happened.
  await mkdir(fx.tmp, { recursive: true });
  await writeFile(join(fx.tmp, fx.deliverableName), fx.deliverableText);
  await beginJournal(fx.runDir, fx.journal);

  const sealCalls = [];
  const idemCalls = [];
  const rollbackCalls = [];
  const recovered = await recover(fx.runDir, {
    sealEvidence: async (st, j) => sealCalls.push({ revision: st.revision, txId: j.txId }),
    upsertIdempotency: makeIdemHook(fx.runDir, idemCalls),
    onPublishRollback: async (journal, ctx) => rollbackCalls.push({ txId: journal.txId, stateRevision: ctx.state.revision }),
  });
  assert.equal(recovered.action, 'roll-back');
  assert.equal(recovered.kind, 'publish');
  assert.ok(recovered.findings.includes('publish-roll-back'));
  assert.equal(sealCalls.length, 0, 'no evidence seal for a rolled-back publish');
  assert.equal(idemCalls.length, 0);
  assert.deepEqual(rollbackCalls, [{ txId: fx.journal.txId, stateRevision: 5 }]);

  // temp staging removed, journal removed, no dest, state untouched.
  assert.equal(await pathExists(fx.tmp), false);
  assert.equal(await pathExists(fx.dest), false);
  assert.equal(await readJournal(fx.runDir), null);
  const state = await readState(fx.runDir);
  assert.equal(state.revision, 5);
  assert.equal(state.status, 'active', 'state must not be marked completed');
  assert.equal(await pathExists(join(fx.runDir, '50_final', 'publish-failed')), false);
  assert.deepEqual(await readEvents(fx.runDir), [], 'no run/completed or publish/failed events on roll-back');
  assert.equal(await readJsonIfExists(join(workflowDir(fx.runDir), 'evidence-final.json')), null);

  // No second journal is created by recovery; retry can begin a new transaction.
  assert.equal(await readJournal(fx.runDir), null);
  const retryJournal = { ...fx.journal, txId: 'tx-publish-retry' };
  const began = await beginJournal(fx.runDir, retryJournal);
  assert.equal(began.txId, 'tx-publish-retry');
  await removeJournal(fx.runDir);
});

test('TEST-STORE-13 publish 恢复：dest 哈希/文件集合不符 → 整体移入 50_final/publish-failed/（不删除）、不 completed、记 publish/failed、不封存证据', async (t) => {
  const dir = await makeTempDir(t);

  // (a) Content hash mismatch.
  const fx = await publishFixture(dir, { tag: 'badhash', fileContent: 'expected deliverable\n' });
  // Tamper after fixtures: journal expects sha(expected), dest holds different bytes.
  await writeFile(join(fx.dest, fx.deliverableName), 'TAMPERED deliverable\n');
  await beginJournal(fx.runDir, fx.journal);
  assert.equal((await verifyPublishFiles(fx.journal)).status, 'mismatch');
  assert.equal((await verifyPublishFiles(fx.journal)).reason, 'sha256-mismatch');

  const sealCalls = [];
  const failedCalls = [];
  const recovered = await recover(fx.runDir, {
    sealEvidence: async (st, j) => sealCalls.push({ revision: st.revision, txId: j.txId }),
    onPublishFailed: async (journal, ctx) => failedCalls.push({ txId: journal.txId, verdict: ctx.verdict.status }),
  });
  assert.equal(recovered.action, 'failed-isolated');
  assert.equal(recovered.kind, 'publish');
  assert.equal(sealCalls.length, 0, 'evidence must not be sealed for a failed publish');
  assert.deepEqual(failedCalls, [{ txId: fx.journal.txId, verdict: 'mismatch' }]);
  assert.equal(recovered.move.moved, true);
  assert.equal(recovered.move.from, fx.dest);

  // dest was moved (not deleted) into <run>/50_final/publish-failed/, content preserved.
  assert.equal(await pathExists(fx.dest), false);
  assert.equal(recovered.move.to, join(fx.runDir, '50_final', 'publish-failed', RUN_ID));
  assert.deepEqual(await readdir(recovered.move.to), [fx.deliverableName]);
  assert.equal(await readFile(join(recovered.move.to, fx.deliverableName), 'utf8'), 'TAMPERED deliverable\n');
  assert.equal(await readJournal(fx.runDir), null);

  // State stays publish-current (not completed), publish/failed event recorded, no run/completed.
  const state = await readState(fx.runDir);
  assert.equal(state.revision, 5);
  assert.equal(state.status, 'active');
  const events = await readEvents(fx.runDir);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'publish/failed');
  assert.equal(events[0].txId, `${fx.journal.txId}:failed`);
  assert.equal(events[0].details.dest, fx.dest);
  assert.equal(events[0].details.verdict.status, 'mismatch');
  assert.equal(events.some((e) => e.type === 'run/completed'), false);

  // (b) File-set mismatch: extra file in dest => mismatch too.
  const fx2 = await publishFixture(dir, { tag: 'extrafiles', extraFiles: [['stray.txt', 'not listed in journal.files']] });
  await beginJournal(fx2.runDir, fx2.journal);
  assert.equal((await verifyPublishFiles(fx2.journal)).status, 'mismatch');
  assert.equal((await verifyPublishFiles(fx2.journal)).reason, 'file-set-mismatch');
  const recovered2 = await recover(fx2.runDir, {});
  assert.equal(recovered2.action, 'failed-isolated');
  assert.equal(await pathExists(fx2.dest), false);
  assert.equal(recovered2.move.to, join(fx2.runDir, '50_final', 'publish-failed', RUN_ID));
  assert.deepEqual((await readdir(recovered2.move.to)).sort(), [fx2.deliverableName, 'stray.txt'].sort());
  assert.equal((await readState(fx2.runDir)).revision, 5);
  assert.equal((await readState(fx2.runDir)).status, 'active');
  const events2 = await readEvents(fx2.runDir);
  assert.deepEqual(events2.map((e) => e.type), ['publish/failed']);
  assert.equal(events2[0].details.verdict.reason, 'file-set-mismatch');
});

test('TEST-STORE-13 publish 恢复：state 已 completed 但 dest 漂移/缺失 → 不自动改文件、不标失败，记 publish/drift-detected；证据不重封', async (t) => {
  const dir = await makeTempDir(t);

  // (a) Completed state + leftover journal + dest content altered.
  const fx = await publishFixture(dir, { tag: 'drift', fileContent: 'original deliverable\n' });
  // Seed state as completed at rev 6 (state commit already happened before crash).
  await writeState(fx.runDir, fx.newState, { injectFault: false });
  await writeFile(join(fx.dest, fx.deliverableName), 'post-completion drift\n');
  await beginJournal(fx.runDir, fx.journal);

  const sealCalls = [];
  const driftCalls = [];
  const recovered = await recover(fx.runDir, {
    sealEvidence: async (st, j) => sealCalls.push({ revision: st.revision, txId: j.txId }),
    onDrift: async (journal, ctx) => driftCalls.push({ txId: journal.txId, verdict: ctx.verdict.status }),
  });
  assert.equal(recovered.action, 'drift-detected');
  assert.equal(sealCalls.length, 0, 'no evidence re-seal for drifted completed publish');
  assert.deepEqual(driftCalls, [{ txId: fx.journal.txId, verdict: 'mismatch' }]);

  // Dest is NOT moved/deleted/modified; no publish-failed dir; state stays completed.
  assert.equal(await readFile(join(fx.dest, fx.deliverableName), 'utf8'), 'post-completion drift\n');
  assert.equal(await pathExists(join(fx.runDir, '50_final', 'publish-failed')), false);
  const state = await readState(fx.runDir);
  assert.equal(state.status, 'completed');
  assert.equal(state.revision, 6);
  assert.equal(await readJournal(fx.runDir), null);
  const events = await readEvents(fx.runDir);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'publish/drift-detected');
  assert.equal(events[0].txId, `${fx.journal.txId}:drift`);
  assert.equal(events[0].details.dest, fx.dest);
  assert.equal(events.some((e) => e.type === 'publish/failed' || e.type === 'run/completed'), false);

  // Second recovery is a no-op; drift event not duplicated.
  assert.equal((await recover(fx.runDir, {})).action, 'none');
  assert.equal((await readEvents(fx.runDir)).length, 1);

  // (b) Completed state + leftover journal + dest missing => also drift, no file changes.
  const fx2 = await publishFixture(dir, { tag: 'driftmissing', destPresent: false });
  await writeState(fx2.runDir, fx2.newState, { injectFault: false });
  await beginJournal(fx2.runDir, fx2.journal);
  const recovered2 = await recover(fx2.runDir, { onDrift: async () => {} });
  assert.equal(recovered2.action, 'drift-detected');
  assert.equal(await pathExists(fx2.dest), false);
  assert.equal(await pathExists(join(fx2.runDir, '50_final', 'publish-failed')), false);
  assert.equal((await readState(fx2.runDir)).status, 'completed');
  const events2 = await readEvents(fx2.runDir);
  assert.deepEqual(events2.map((e) => e.type), ['publish/drift-detected']);
  assert.equal(events2[0].details.verdict.status, 'missing');
  assert.equal(await readJournal(fx2.runDir), null);
});

test('TEST-STORE-13/03 publish 故障点 after-publish-journal（子进程在写 journal 后被杀）→ dest 完整时恢复 roll-forward；无 journal 时 onNoJournal 钩子', async (t) => {
  const dir = await makeTempDir(t);
  const fx = await publishFixture(dir, { tag: 'child' });
  const journalInputFile = join(dir, 'publish-journal-input.json');
  await writeJsonAtomic(journalInputFile, fx.journal);

  // Child begins the publish journal then dies at after-publish-journal.
  const crash = await spawnCrash(fx.runDir, 'begin-journal', { fault: 'after-publish-journal', extra: [journalInputFile] });
  assert.equal(crash.done.code, 137, crash.done.stderr);
  assert.equal(crash.result, null);
  const journal = await readJournal(fx.runDir);
  assert.ok(journal, 'publish journal was written before the injected crash');
  assert.equal(journal.kind, 'publish');
  assert.equal(journal.targetRevision, 6);
  assert.equal((await readState(fx.runDir)).revision, 5);
  assert.equal(await pathExists(fx.dest), true, 'dest is intact (simulating the rename having happened)');

  const sealCalls = [];
  const recovered = await recover(fx.runDir, {
    sealEvidence: async (st, j) => sealCalls.push({ revision: st.revision, txId: j.txId }),
    upsertIdempotency: async () => {},
  });
  assert.equal(recovered.action, 'roll-forward');
  assert.equal(recovered.txId, fx.journal.txId);
  assert.deepEqual(sealCalls, [{ revision: 6, txId: fx.journal.txId }]);
  assert.equal((await readState(fx.runDir)).status, 'completed');
  assert.equal((await readState(fx.runDir)).revision, 6);
  assert.equal(await readFile(join(fx.dest, fx.deliverableName), 'utf8'), fx.deliverableText);
  assert.equal(await readJournal(fx.runDir), null);
  assert.equal((await readEvents(fx.runDir)).filter((e) => e.txId === fx.journal.txId).length, 2);

  // No journal: recover returns action none and invokes onNoJournal for caller reconciliation.
  const freshRun = join(dir, 'runs', 'no-journal');
  const seen = [];
  const none = await recover(freshRun, {
    onNoJournal: async (ctx) => {
      seen.push({ runDir: ctx.runDir, state: ctx.state });
      return { reconciled: false };
    },
  });
  assert.equal(none.action, 'none');
  assert.equal(none.journal, null);
  assert.equal(none.state, null);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].runDir, path.resolve(freshRun));
  assert.equal(seen[0].state, null);
  assert.deepEqual(none.extra, { reconciled: false });
});

/* -------------------------------------------------------------------------- */
/* Journal/state validation & single-journal invariant                        */
/* -------------------------------------------------------------------------- */

test('TEST-STORE-03 journal/state 校验不吞错：损坏 journal → JOURNAL_CORRUPT、非法结构 → JOURNAL_INVALID、已有 journal → JOURNAL_EXISTS、损坏 state → RUN_UNREADABLE', async (t) => {
  const dir = await makeTempDir(t);
  const runDir = join(dir, 'runs', RUN_ID);
  const meta = workflowDir(runDir);
  await mkdir(meta, { recursive: true });

  // (a) Corrupt JSON journal.
  await writeFile(journalFile(runDir), '{"txId":"x",');
  await assert.rejects(
    () => readJournal(runDir),
    (err) => err instanceof MaterialsError && err.code === 'JOURNAL_CORRUPT' && err.details.path === journalFile(runDir) && typeof err.details.reason === 'string',
  );
  await assert.rejects(() => recover(runDir), (err) => err.code === 'JOURNAL_CORRUPT');

  // (b) Parseable but structurally invalid journal.
  const invalidShapes = [
    { txId: '', kind: 'stage', targetRevision: 2, newState: { revision: 2 }, events: [] },
    { txId: 't', kind: 'bogus', targetRevision: 2, newState: { revision: 2 }, events: [] },
    { txId: 't', kind: 'stage', targetRevision: 3, newState: { revision: 2 }, events: [] },
    { txId: 't', kind: 'stage', targetRevision: 2, newState: { revision: 2 }, events: 'nope' },
    { txId: 't', kind: 'stage', targetRevision: 2, newState: { revision: 0 }, events: [] },
    { txId: 't', kind: 'stage', targetRevision: 2, newState: { revision: 2 }, events: [], dataRevisions: 'x' },
    { txId: 't', kind: 'stage', targetRevision: 2, newState: { revision: 2 }, events: [], publish: { dest: '/x' } },
    { txId: 't', kind: 'publish', targetRevision: 2, newState: { revision: 2 }, events: [] },
    {
      txId: 't',
      kind: 'publish',
      targetRevision: 2,
      newState: { revision: 2 },
      events: [],
      publish: { dest: 'relative/path', tmp: '/t', files: [{ path: 'a', sha256: 'a'.repeat(64) }] },
    },
    {
      txId: 't',
      kind: 'publish',
      targetRevision: 2,
      newState: { revision: 2 },
      events: [],
      publish: { dest: '/d', tmp: '/t', files: [{ path: '../escape', sha256: 'a'.repeat(64) }] },
    },
    {
      txId: 't',
      kind: 'publish',
      targetRevision: 2,
      newState: { revision: 2 },
      events: [],
      publish: { dest: '/d', tmp: '/t', files: [{ path: 'a', sha256: 'not-a-hash' }] },
    },
    {
      txId: 't',
      kind: 'stage',
      targetRevision: 2,
      newState: { revision: 2 },
      events: [{ type: 'x', txId: 'other-tx' }],
    },
  ];
  for (const shape of invalidShapes) {
    // eslint-disable-next-line no-await-in-loop
    await writeFile(journalFile(runDir), JSON.stringify(shape));
    // eslint-disable-next-line no-await-in-loop
    await assert.rejects(
      () => readJournal(runDir),
      (err) => err.code === 'JOURNAL_INVALID' && typeof err.details.reason === 'string',
      `shape should be rejected: ${JSON.stringify(shape)}`,
    );
  }
  await assert.rejects(() => recover(runDir), (err) => err.code === 'JOURNAL_INVALID');
  await removeJournal(runDir, { injectFault: false });
  assert.equal(await readJournal(runDir), null, 'removed journal reads as null');
});

test('TEST-STORE-03 beginJournal 单 journal 不变量与规范化；合法 publish journal 通过校验', async (t) => {
  const dir = await makeTempDir(t);
  const runDir = join(dir, 'runs', RUN_ID);
  const newState = baseState({ revision: 2 });
  const minimal = { kind: 'stage', newState };
  const written = await beginJournal(runDir, minimal, { clock: () => new Date('2026-12-30T02:00:00.000Z') });
  assert.match(written.txId, /^[0-9a-f-]{36}$/);
  assert.equal(written.targetRevision, 2);
  assert.deepEqual(written.events, []);
  assert.deepEqual(written.dataRevisions, newState.dataRevisions);
  assert.equal(written.createdAt, '2026-12-30T02:00:00.000Z');
  assert.equal(written.publish, undefined);
  const onDisk = await readJournal(runDir);
  assert.deepEqual(onDisk, written);

  // A second journal cannot begin while one is pending.
  await assert.rejects(
    () => beginJournal(runDir, { txId: 'second', kind: 'stage', newState }),
    (err) => err.code === 'JOURNAL_EXISTS' && err.details.path === journalFile(runDir),
  );
  assert.equal((await readJournal(runDir)).txId, written.txId, 'existing journal untouched');
  assert.equal((await readFile(journalFile(runDir), 'utf8')), jsonText(written));

  // Invalid input never writes a journal (existing journal still there for this
  // check we use a fresh runDir).
  const runDir2 = join(dir, 'runs', 'second-run');
  for (const bad of [
    { kind: 'stage', newState: { revision: 0 } },
    { kind: 'stage', newState: { revision: 2 }, targetRevision: 3 },
    { kind: 'nope', newState: { revision: 1 } },
    { kind: 'stage', newState: { revision: 1 }, events: [{ type: 'x', txId: 'mismatch' }], txId: 'tx' },
    { kind: 'publish', newState: { revision: 1 } },
    { kind: 'stage', newState: { revision: 1 }, publish: { dest: '/x' } },
    { kind: 'stage', newState: { revision: 1 }, txId: '' },
  ]) {
    // eslint-disable-next-line no-await-in-loop
    await assert.rejects(() => beginJournal(runDir2, bad), (err) => err.code === 'JOURNAL_INVALID', JSON.stringify(bad));
  }
  assert.equal(await pathExists(journalFile(runDir2)), false, 'rejected journals are never written');

  // Valid publish journal passes validation; writeState validates its argument.
  const pubState = baseState({ revision: 2, status: 'completed' });
  const pubJournal = {
    txId: 'tx-pub',
    kind: 'publish',
    targetRevision: 2,
    newState: pubState,
    events: [],
    publish: {
      dest: path.join(dir, 'deliverables', RUN_ID),
      tmp: path.join(dir, 'deliverables', `.tmp-publish-${RUN_ID}-t`),
      files: [{ path: 'deliverable.md', sha256: 'b'.repeat(64), bytes: 3 }],
    },
  };
  const began = await beginJournal(runDir2, pubJournal);
  assert.equal(began.kind, 'publish');
  assert.equal((await readJournal(runDir2)).publish.dest, pubJournal.publish.dest);
  await removeJournal(runDir2);

  await assert.rejects(() => writeState(runDir2, { revision: 0 }), (err) => err.code === 'INVALID_ARGUMENT');
  await assert.rejects(() => writeState(runDir2, null), (err) => err.code === 'INVALID_ARGUMENT');

  // Corrupt state is a hard RUN_UNREADABLE, never silently ignored.
  const badStateRun = join(dir, 'runs', 'bad-state');
  await mkdir(workflowDir(badStateRun), { recursive: true });
  await writeFile(stateFile(badStateRun), '{"revision":');
  await assert.rejects(() => readState(badStateRun), (err) => err.code === 'RUN_UNREADABLE' && err.details.path === stateFile(badStateRun));
  await assert.rejects(() => recover(badStateRun), (err) => err.code === 'RUN_UNREADABLE');
  await writeFile(stateFile(badStateRun), JSON.stringify({ schemaVersion: 2, kind: 'materials-workflow/run' }));
  await assert.rejects(() => readState(badStateRun), (err) => err.code === 'RUN_UNREADABLE');
  await assert.rejects(() => readState(join(dir, 'runs', 'missing-state'), { allowMissing: false }), (err) => err.code === 'RUN_UNREADABLE');
  assert.equal(await readState(join(dir, 'runs', 'missing-state')), null);
});

/* -------------------------------------------------------------------------- */
/* Events idempotency, audit events, cleanup (TEST-STORE-06 storage part)     */
/* -------------------------------------------------------------------------- */

test('TEST-STORE-06 appendEventsIdempotent 按 txId 幂等、events 中间损坏 fail-closed/尾部损坏可恢复（BL-3）；run/recovered 事件；清理只删 tmp/未提交 journal，不删已提交数据', async (t) => {
  const dir = await makeTempDir(t);
  const runDir = join(dir, 'runs', RUN_ID);
  const state = await seedState(runDir, { revision: 2, payload: 1 });
  await writeJsonAtomic(join(workflowDir(runDir), 'evidence.json'), { generatedFromRevision: 2 });

  // txId idempotency.
  const first = await appendEventsIdempotent(runDir, [{ type: 'a', revision: 2 }, { type: 'b', revision: 2 }], { txId: 'tx-1' });
  assert.deepEqual(first, { appended: 2, skipped: false, txId: 'tx-1' });
  const dup = await appendEventsIdempotent(runDir, [{ type: 'a', revision: 2 }, { type: 'b', revision: 2 }], { txId: 'tx-1' });
  assert.deepEqual(dup, { appended: 0, skipped: true, txId: 'tx-1' });
  const second = await appendEventsIdempotent(runDir, [{ type: 'c', revision: 2 }], { txId: 'tx-2' });
  assert.deepEqual(second, { appended: 1, skipped: false, txId: 'tx-2' });
  const events = await readEvents(runDir);
  assert.deepEqual(events.map((e) => [e.type, e.txId]), [['a', 'tx-1'], ['b', 'tx-1'], ['c', 'tx-2']]);
  assert.equal(events.every((e) => isIsoUtc(e.at)), true);
  assert.deepEqual(await appendEventsIdempotent(runDir, [], { txId: 'tx-empty' }), { appended: 0, skipped: false, txId: 'tx-empty' });
  await assert.rejects(() => appendEventsIdempotent(runDir, [{ type: 'x' }], { txId: '' }), (err) => err.code === 'INVALID_ARGUMENT');
  await assert.rejects(() => appendEventsIdempotent(runDir, [{ type: 'x', txId: 'other' }], { txId: 'tx-3' }), (err) => err.code === 'INVALID_ARGUMENT');

  // (a) MIDDLE corruption is fail-closed: append refuses, does not rewrite or
  // truncate audit history, and creates no backup (BL-3).
  const corruptRun = join(dir, 'runs', 'corrupt-middle');
  await mkdir(workflowDir(corruptRun), { recursive: true });
  const middleCorrupt = '{"ok":1}\nnot-json\n{"ok":2}\n';
  await writeFile(join(workflowDir(corruptRun), 'events.jsonl'), middleCorrupt);
  await assert.rejects(
    () => appendEventsIdempotent(corruptRun, [{ type: 'x' }], { txId: 'tx-x' }),
    (err) => err.code === 'INVALID_JSON' && err.details.line === 2 && err.details.reason === 'corrupt-middle-line',
  );
  assert.equal(await readFile(join(workflowDir(corruptRun), 'events.jsonl'), 'utf8'), middleCorrupt);
  assert.deepEqual(
    (await readdir(workflowDir(corruptRun))).filter((n) => n.startsWith('events.corrupt-')),
    [],
    'middle corruption never produces a backup (fail-closed, untouched)',
  );
  await assert.rejects(() => readEvents(corruptRun), (err) => err.code === 'INVALID_JSON' && err.details.line === 2);

  // (b) A CORRUPT FINAL line is a recoverable tail: readEvents keeps the valid
  // prefix without modifying the file; append backs up the tail verbatim,
  // truncates to the last complete valid line, then appends (BL-3).
  const tailRun = join(dir, 'runs', 'corrupt-tail');
  const tailMeta = workflowDir(tailRun);
  await mkdir(tailMeta, { recursive: true });
  const corruptTail = '{"ok":1}\nnot-json\n';
  await writeFile(join(tailMeta, 'events.jsonl'), corruptTail);
  assert.deepEqual(await readEvents(tailRun), [{ ok: 1 }], 'tolerant read keeps the last complete valid line');
  assert.equal(await readFile(join(tailMeta, 'events.jsonl'), 'utf8'), corruptTail, 'readEvents never modifies the file');
  const tailClock = () => new Date('2026-12-30T05:00:00.000Z');
  const repaired = await appendEventsIdempotent(tailRun, [{ type: 'after-repair' }], { txId: 'tx-after', clock: tailClock });
  assert.equal(repaired.appended, 1);
  assert.equal(repaired.skipped, false);
  assert.equal(repaired.eventsRepair.repaired, true);
  assert.equal(repaired.eventsRepair.tailReason, 'corrupt-last-line');
  assert.equal(repaired.eventsRepair.tailText, 'not-json\n');
  assert.equal(repaired.eventsRepair.backupFile, 'events.corrupt-20261230T050000000Z.log');
  assert.equal(await readFile(repaired.eventsRepair.backupPath, 'utf8'), 'not-json\n', 'corrupt tail preserved verbatim');
  const repairedEvents = await readEvents(tailRun);
  assert.equal(repairedEvents.length, 2);
  assert.deepEqual(repairedEvents[0], { ok: 1 });
  assert.equal(repairedEvents[1].type, 'after-repair');
  assert.equal(repairedEvents[1].txId, 'tx-after');
  assert.equal(await readFile(join(tailMeta, 'events.jsonl'), 'utf8'), `{"ok":1}\n${JSON.stringify(repairedEvents[1])}\n`);
  assert.deepEqual(
    (await readdir(tailMeta)).filter((n) => n.startsWith('events.corrupt-')),
    [repaired.eventsRepair.backupFile],
  );

  // run/recovered event with findings; idempotent when txId is reused.
  const rec = await appendRecoveredEvent(runDir, {
    findings: ['roll-forward', 'publish-state-written'],
    runId: RUN_ID,
    revision: 2,
    txId: 'recovered:tx-1',
    clock: () => new Date('2026-12-30T04:00:00.000Z'),
  });
  assert.deepEqual(rec, { appended: 1, skipped: false, txId: 'recovered:tx-1' });
  const afterRec = await readEvents(runDir);
  const recoveredEvent = afterRec[afterRec.length - 1];
  assert.equal(recoveredEvent.type, 'run/recovered');
  assert.equal(recoveredEvent.runId, RUN_ID);
  assert.equal(recoveredEvent.revision, 2);
  assert.deepEqual(recoveredEvent.findings, ['roll-forward', 'publish-state-written']);
  assert.equal(recoveredEvent.at, '2026-12-30T04:00:00.000Z');
  const recAgain = await appendRecoveredEvent(runDir, { findings: ['roll-forward'], txId: 'recovered:tx-1' });
  assert.equal(recAgain.skipped, true);
  assert.equal((await readEvents(runDir)).length, afterRec.length);

  // Temp cleanup removes only atomic-write temp files; committed files survive.
  const meta = workflowDir(runDir);
  await writeFile(join(meta, '.state.json.123.abcdefabcdef.tmp'), 'leftover');
  await writeFile(join(meta, '.journal.json.456.0123456789ab.tmp'), 'leftover');
  await mkdir(join(runDir, '00_intake'), { recursive: true });
  await writeFile(join(runDir, '00_intake', 'manifest.jsonl'), '{"id":"S001"}\n');
  const removed = await cleanupWorkflowTemps(runDir);
  assert.deepEqual(removed.sort(), ['.journal.json.456.0123456789ab.tmp', '.state.json.123.abcdefabcdef.tmp'].sort());
  assert.equal(await pathExists(join(meta, 'state.json')), true);
  assert.equal(await pathExists(join(meta, 'events.jsonl')), true);
  assert.equal(await pathExists(join(meta, 'evidence.json')), true);
  assert.equal(await pathExists(join(runDir, '00_intake', 'manifest.jsonl')), true);
  assert.deepEqual(await listTempFiles(meta), []);

  // Recovery with no journal never deletes committed run data.
  const before = {
    state: await readFile(stateFile(runDir), 'utf8'),
    events: await readFile(eventsFile(runDir), 'utf8'),
    evidence: await readFile(join(meta, 'evidence.json'), 'utf8'),
  };
  const none = await recover(runDir, {});
  assert.equal(none.action, 'none');
  assert.equal(await readJournal(runDir), null);
  assert.equal((await readState(runDir)).revision, state.revision);
  assert.equal(await readFile(stateFile(runDir), 'utf8'), before.state);
  assert.equal(await readFile(eventsFile(runDir), 'utf8'), before.events);
  assert.equal(await readFile(join(meta, 'evidence.json'), 'utf8'), before.evidence);
  assert.equal(await pathExists(join(runDir, '00_intake', 'manifest.jsonl')), true);
  assert.deepEqual(await pathExists(join(runDir, 'deliverables')), false);
});

/* -------------------------------------------------------------------------- */
/* BL-3: events.jsonl tail tolerance (half line / corrupt final line)          */
/* -------------------------------------------------------------------------- */

test('TEST-STORE-03/06 BL-3 after-events-partial：尾部半行 → roll-forward 恢复、原样备份尾行、事件不重复；坏尾行+before-journal-remove 可恢复；无 journal 也修复', async (t) => {
  const dir = await makeTempDir(t);

  // (a) after-events-partial: journal + state committed, events half-written.
  const runDir = join(dir, 'runs', RUN_ID);
  await seedState(runDir);
  const evidenceCalls0 = [];
  const st2 = { ...baseState(), revision: 2, payload: 1 };
  await commit(runDir, {
    newState: st2,
    kind: 'stage',
    txId: 'tx-before-partial',
    events: [{ type: 'stage/completed', stageId: 'draft', revision: 2 }],
    rebuildEvidence: makeEvidenceHook(runDir, evidenceCalls0),
  });
  const eventsBefore = await readFile(eventsFile(runDir), 'utf8');
  assert.equal(eventsBefore.endsWith('\n'), true);
  assert.equal((await readEvents(runDir)).length, 1);

  // Child commit rev 3 dies mid-append after the state commit point: events
  // gets half a line (no trailing newline).
  const crash = await spawnCrash(runDir, 'commit', { fault: 'after-events-partial' });
  assert.equal(crash.done.code, 137, crash.done.stderr);
  const journal = await readJournal(runDir);
  assert.ok(journal, 'journal survived the crash');
  assert.equal(journal.targetRevision, 3);
  assert.equal((await readState(runDir)).revision, 3, 'state commit point already happened');
  const rawAfterCrash = await readFile(eventsFile(runDir), 'utf8');
  assert.ok(rawAfterCrash.startsWith(eventsBefore), 'previous complete events remain');
  const partialTail = rawAfterCrash.slice(eventsBefore.length);
  assert.ok(partialTail.length > 0, 'a partial event fragment was written');
  assert.equal(partialTail.endsWith('\n'), false, 'crash left an unterminated half-line');
  assert.match(partialTail, /^\{"at":/);
  // Tolerant read returns only complete events and does not modify the file.
  assert.equal((await readEvents(runDir)).length, 1, 'half line is not an event');
  assert.equal(await readFile(eventsFile(runDir), 'utf8'), rawAfterCrash);
  assert.deepEqual(
    (await readdir(workflowDir(runDir))).filter((n) => n.startsWith('events.corrupt-')),
    [],
    'no backup exists before recovery',
  );

  // Recovery: tail backed up verbatim, events truncated, tx re-appended once,
  // evidence rebuilt, journal removed, finding recorded.
  const evidenceCalls = [];
  const idemCalls = [];
  const recovered = await recover(runDir, {
    rebuildEvidence: makeEvidenceHook(runDir, evidenceCalls, { recovered: true }),
    upsertIdempotency: makeIdemHook(runDir, idemCalls),
    clock: () => new Date('2026-12-30T06:00:00.000Z'),
  });
  assert.equal(recovered.action, 'roll-forward');
  assert.equal(recovered.txId, journal.txId);
  const repairFinding = recovered.findings.find((f) => f.startsWith('events-tail-repaired:'));
  assert.ok(repairFinding, `expected events-tail-repaired finding, got ${JSON.stringify(recovered.findings)}`);
  assert.equal(repairFinding, 'events-tail-repaired:events.corrupt-20261230T060000000Z.log:unterminated-tail');
  const backupFiles = (await readdir(workflowDir(runDir))).filter((n) => n.startsWith('events.corrupt-'));
  assert.deepEqual(backupFiles, ['events.corrupt-20261230T060000000Z.log']);
  assert.equal(
    await readFile(join(workflowDir(runDir), backupFiles[0]), 'utf8'),
    partialTail,
    'partial tail preserved verbatim in the backup',
  );
  assert.equal(await readJournal(runDir), null, 'journal removed after roll-forward');
  assert.equal((await readState(runDir)).revision, 3);

  // Events: old event + recovered tx event exactly once; no partial bytes left.
  const eventsAfter = await readEvents(runDir);
  assert.equal(eventsAfter.length, 2);
  assert.equal(eventsAfter[0].txId, 'tx-before-partial');
  assert.equal(eventsAfter[1].txId, journal.txId);
  assert.equal(eventsAfter[1].type, 'stage/completed');
  assert.equal(eventsAfter[1].revision, 3);
  const eventsRaw = await readFile(eventsFile(runDir), 'utf8');
  assert.equal(eventsRaw.endsWith('\n'), true);
  assert.equal(eventsRaw.split('\n').filter(Boolean).length, 2);
  assert.equal(eventsRaw.split(journal.txId).length - 1, 1, 'recovered tx event written exactly once');
  // The bytes after the old prefix are exactly one complete JSON line (the
  // truncated fragment was replaced, not left in front of the full event).
  const appended = eventsRaw.slice(eventsBefore.length);
  assert.equal(appended.startsWith('{'), true);
  assert.equal(appended.trimEnd().includes('\n'), false, 'exactly one event line appended');
  assert.deepEqual(JSON.parse(appended), eventsAfter[1]);

  // Evidence/idempotency rolled forward at the final revision.
  assert.deepEqual(evidenceCalls.map((c) => c.revision), [3]);
  assert.equal((await readJsonIfExists(join(workflowDir(runDir), 'evidence.json'))).generatedFromRevision, 3);
  assert.equal((await readJsonIfExists(join(workflowDir(runDir), 'evidence.json'))).recovered, true);
  assert.equal(idemCalls.length, 1);
  assert.equal(idemCalls[0].revision, 3);
  assert.equal(idemCalls[0].requestId, 'req-child');

  // Recovery again is a no-op: no new backup, no duplicated events.
  const again = await recover(runDir, {
    rebuildEvidence: makeEvidenceHook(runDir, evidenceCalls),
    upsertIdempotency: makeIdemHook(runDir, idemCalls),
  });
  assert.equal(again.action, 'none');
  assert.equal((await readEvents(runDir)).length, 2);
  assert.deepEqual(
    (await readdir(workflowDir(runDir))).filter((n) => n.startsWith('events.corrupt-')),
    backupFiles,
    'repeated recovery creates no extra backup',
  );
  assert.equal(evidenceCalls.length, 1);
  assert.equal(idemCalls.length, 1);

  // (b) before-journal-remove crash + CORRUPT FINAL LINE in events: recovery
  // still rolls forward, quarantines the corrupt last line, does not duplicate events.
  const runDir2 = join(dir, 'runs', 'tail2');
  await seedState(runDir2);
  const crash2 = await spawnCrash(runDir2, 'commit', { fault: 'before-journal-remove' });
  assert.equal(crash2.done.code, 137, crash2.done.stderr);
  const journal2 = await readJournal(runDir2);
  assert.ok(journal2);
  assert.equal((await readEvents(runDir2)).length, 1);
  const rawEvents2 = await readFile(eventsFile(runDir2), 'utf8');
  const corruptLine = '{"truncated-event":\n';
  await writeFile(eventsFile(runDir2), `${rawEvents2}${corruptLine}`);
  assert.equal((await readEvents(runDir2)).length, 1, 'tolerant read keeps the valid prefix');

  const evidenceCalls2 = [];
  const recovered2 = await recover(runDir2, {
    rebuildEvidence: makeEvidenceHook(runDir2, evidenceCalls2),
    clock: () => new Date('2026-12-30T06:30:00.000Z'),
  });
  assert.equal(recovered2.action, 'roll-forward');
  assert.ok(
    recovered2.findings.includes('events-tail-repaired:events.corrupt-20261230T063000000Z.log:corrupt-last-line'),
    JSON.stringify(recovered2.findings),
  );
  assert.equal(
    await readFile(join(workflowDir(runDir2), 'events.corrupt-20261230T063000000Z.log'), 'utf8'),
    corruptLine,
    'corrupt final line backed up verbatim',
  );
  const eventsAfter2 = await readEvents(runDir2);
  assert.equal(eventsAfter2.length, 1, 'tx events already present are not duplicated');
  assert.equal(eventsAfter2[0].txId, journal2.txId);
  assert.equal(await readFile(eventsFile(runDir2), 'utf8'), rawEvents2, 'events.jsonl restored to the last complete valid line');
  assert.equal(await readJournal(runDir2), null);

  // (c) No-journal path: a half-written tail is repaired and reported too.
  const runDir3 = join(dir, 'runs', 'tail3');
  await seedState(runDir3, { revision: 2, payload: 1 });
  const meta3 = workflowDir(runDir3);
  await writeFile(eventsFile(runDir3), '{"type":"old","txId":"tx-old"}\n{"type":"half');
  const noJournalSeen = [];
  const recovered3 = await recover(runDir3, {
    clock: () => new Date('2026-12-30T07:00:00.000Z'),
    onNoJournal: async (ctx) => {
      noJournalSeen.push(ctx.state.revision);
      return { ok: true };
    },
  });
  assert.equal(recovered3.action, 'none');
  assert.equal(noJournalSeen.length, 1);
  assert.equal(
    recovered3.findings.find((f) => f.startsWith('events-tail-repaired:')),
    'events-tail-repaired:events.corrupt-20261230T070000000Z.log:unterminated-tail',
  );
  assert.equal(await readFile(join(meta3, 'events.corrupt-20261230T070000000Z.log'), 'utf8'), '{"type":"half');
  assert.deepEqual(await readEvents(runDir3), [{ type: 'old', txId: 'tx-old' }]);
  assert.equal(await readFile(eventsFile(runDir3), 'utf8'), '{"type":"old","txId":"tx-old"}\n');
  assert.equal((await readState(runDir3)).revision, 2);

  // (d) Backup naming is collision-safe: same clock + another corrupt tail => -1 suffix, both preserved.
  const raw3 = await readFile(eventsFile(runDir3), 'utf8');
  await writeFile(eventsFile(runDir3), `${raw3}bad\n`);
  const repairAgain = await repairEventsTail(runDir3, { clock: () => new Date('2026-12-30T07:00:00.000Z') });
  assert.equal(repairAgain.repaired, true);
  assert.equal(repairAgain.tailReason, 'corrupt-last-line');
  assert.equal(repairAgain.backupFile, 'events.corrupt-20261230T070000000Z-1.log');
  assert.equal(await readFile(join(meta3, repairAgain.backupFile), 'utf8'), 'bad\n');
  assert.equal(await readFile(join(meta3, 'events.corrupt-20261230T070000000Z.log'), 'utf8'), '{"type":"half');
  assert.deepEqual(await readEvents(runDir3), [{ type: 'old', txId: 'tx-old' }]);
  assert.equal(eventsRepairFinding({ repaired: false }), null);
  assert.equal(
    eventsRepairFinding({ repaired: true, backupFile: 'x.log', tailReason: 'unterminated-tail' }),
    'events-tail-repaired:x.log:unterminated-tail',
  );
});

test('TEST-STORE-03 BL-3 中间行损坏 fail-closed：recover 抛 INVALID_JSON、保留 journal、不写证据/不备份；修复 events 后可继续恢复', async (t) => {
  const dir = await makeTempDir(t);
  const runDir = join(dir, 'runs', RUN_ID);
  await seedState(runDir);
  const crash = await spawnCrash(runDir, 'commit', { fault: 'after-state-write:state.json' });
  assert.equal(crash.done.code, 137, crash.done.stderr);
  const journal = await readJournal(runDir);
  assert.ok(journal);
  assert.equal((await readState(runDir)).revision, 2);
  const middleCorrupt = '{"type":"ok"}\nnot-json\n{"type":"also-ok"}\n';
  await writeFile(eventsFile(runDir), middleCorrupt);
  const evidenceCalls = [];
  await assert.rejects(
    () => recover(runDir, { rebuildEvidence: makeEvidenceHook(runDir, evidenceCalls) }),
    (err) => err.code === 'INVALID_JSON' && err.details.line === 2 && err.details.reason === 'corrupt-middle-line',
  );
  // Fail-closed: journal kept for a later attempt, events untouched, no backup, no evidence rebuild.
  assert.ok(await readJournal(runDir), 'journal remains after a fail-closed recovery');
  assert.equal(await readFile(eventsFile(runDir), 'utf8'), middleCorrupt);
  assert.deepEqual(
    (await readdir(workflowDir(runDir))).filter((n) => n.startsWith('events.corrupt-')),
    [],
    'middle corruption must not be quarantined/truncated',
  );
  assert.equal(evidenceCalls.length, 0);
  assert.equal((await readState(runDir)).revision, 2);
  // A second attempt still fails closed (the journal is not silently dropped).
  await assert.rejects(
    () => recover(runDir, { rebuildEvidence: makeEvidenceHook(runDir, evidenceCalls) }),
    (err) => err.code === 'INVALID_JSON' && err.details.line === 2,
  );
  assert.ok(await readJournal(runDir));
  assert.equal((await readState(runDir)).revision, 2);

  // Operator repairs the middle line; recovery then succeeds (roll-forward) and removes the journal.
  await writeFile(eventsFile(runDir), '{"type":"ok"}\n');
  const recovered = await recover(runDir, {
    rebuildEvidence: makeEvidenceHook(runDir, evidenceCalls),
    upsertIdempotency: makeIdemHook(runDir, []),
  });
  assert.equal(recovered.action, 'roll-forward');
  assert.equal(recovered.txId, journal.txId);
  assert.equal(await readJournal(runDir), null);
  const evs = await readEvents(runDir);
  assert.deepEqual(evs.map((e) => e.type), ['ok', 'stage/completed']);
  assert.equal(evs.filter((e) => e.txId === journal.txId).length, 1);
  assert.deepEqual(evidenceCalls.map((c) => c.revision), [2]);
  assert.equal((await readState(runDir)).revision, 2);
});

// keep helpers referenced for lint/parity
void readJsonIfExists;
void spawnNode;
void killChild;
