/**
 * Minimal board support owned by the run control plane (spec §3.8, §6.2.3):
 *   - read/write `board/board.json` (full task-board protocol lives in PR-05)
 *   - materialize `VT-*` verification tasks when entering `verify`
 *   - reopen / archive verification tasks on human reject and stale subjects
 *   - compute `scopeHash` for the plan gate subject
 *
 * Board writes advance `board.revision` + `state.dataRevisions.board` ONLY;
 * they never advance `state.revision` (RB-3, I7).
 */

import path from 'node:path';
import { mkdir, rename, rm } from 'node:fs/promises';
import { pathExists, readJsonIfExists, writeJsonAtomic } from '../fsx.js';
import { nowIso } from '../time.js';
import { hashCanonical, isPlainObject } from './util.js';

export const BOARD_KIND = 'materials-workflow/board';
export const BOARD_SCHEMA_VERSION = 2;
export const VERIFY_REPORT_DIR = '40_verify/verifications';

export function boardFile(runDir) {
  return path.join(path.resolve(runDir), 'board', 'board.json');
}

export function verificationsDir(runDir) {
  return path.join(path.resolve(runDir), VERIFY_REPORT_DIR);
}

export function verifyReportFile(runDir, taskId) {
  return path.join(verificationsDir(runDir), `${taskId}.json`);
}

export function emptyBoard(runId, now = nowIso()) {
  return {
    schemaVersion: BOARD_SCHEMA_VERSION,
    kind: BOARD_KIND,
    runId,
    revision: 0,
    updatedAt: now,
    nextTaskOrdinal: 1,
    nextVerifyOrdinal: 1,
    scopeHash: hashCanonical([]),
    tasks: [],
    history: [],
  };
}

/** `scopeHash = sha256(canonicalJson(tasks.map({id,kind,stageId,covers,blockedBy})))`, VT excluded. */
export function computeScopeHash(tasks) {
  const rows = (tasks ?? [])
    .filter((t) => t?.kind !== 'verify')
    .slice()
    .sort((a, b) => String(a.id).localeCompare(String(b.id)))
    .map((t) => ({ id: t.id, kind: t.kind, stageId: t.stageId, covers: t.covers ?? null, blockedBy: t.blockedBy ?? [] }));
  return hashCanonical(rows);
}

export async function readBoard(runDir, { runId = null } = {}) {
  const file = boardFile(runDir);
  let board;
  try {
    board = await readJsonIfExists(file);
  } catch {
    board = null;
  }
  if (!isPlainObject(board) || !Array.isArray(board.tasks)) {
    return emptyBoard(runId ?? path.basename(path.resolve(runDir)));
  }
  return {
    ...board,
    tasks: board.tasks,
    history: Array.isArray(board.history) ? board.history : [],
  };
}

/** Atomically write the board, bumping its revision when `bump` is true. */
export async function writeBoard(runDir, board, { now = nowIso(), bump = true } = {}) {
  const next = { ...board, updatedAt: now };
  if (bump) next.revision = (Number.isInteger(board.revision) ? board.revision : 0) + 1;
  if (next.kind === undefined) next.kind = BOARD_KIND;
  if (next.schemaVersion === undefined) next.schemaVersion = BOARD_SCHEMA_VERSION;
  next.scopeHash = computeScopeHash(next.tasks);
  await writeJsonAtomic(boardFile(runDir), next);
  return next;
}

/**
 * Materialize one `VT-###` task per `workflow.verification.tasks[]` entry.
 * Idempotent: existing tasks are matched by `coversTaskDefId` and left alone
 * (or reopened if `reopenExisting` is set and they are not done... callers use
 * `reopenAllVerifyTasks` for reopen semantics). Returns `{board, added, changed}`.
 */
export async function materializeVerifyTasks({ runDir, runId, workflow, now = nowIso() }) {
  const defs = workflow?.verification?.tasks;
  if (!Array.isArray(defs) || defs.length === 0) return { board: await readBoard(runDir, { runId }), added: [], changed: false };
  const board = await readBoard(runDir, { runId });
  let changed = false;
  const added = [];
  const byDef = new Map(board.tasks.filter((t) => t?.kind === 'verify').map((t) => [t.coversTaskDefId ?? t.taskDefId, t]));
  for (const def of defs) {
    if (byDef.has(def.id)) continue;
    let ordinal = Number.isInteger(board.nextVerifyOrdinal) && board.nextVerifyOrdinal > 0 ? board.nextVerifyOrdinal : 1;
    const id = `VT-${String(ordinal).padStart(3, '0')}`;
    board.nextVerifyOrdinal = ordinal + 1;
    const task = {
      id,
      kind: 'verify',
      role: def.role === 'reviewer' ? 'reviewer' : 'verifier',
      title: def.title ?? def.id,
      stageId: 'verify',
      status: 'ready',
      independent: true,
      covers: Array.isArray(def.covers) ? [...def.covers] : [],
      coversTaskDefId: def.id,
      taskDefId: def.id,
      instructions: def.instructions ?? '',
      blockedBy: [],
      attempts: 0,
      maxAttempts: 5,
      claim: null,
      subject: null,
      result: null,
      createdAt: now,
      updatedAt: now,
    };
    board.tasks.push(task);
    board.history.push({ at: now, taskId: id, action: 'create', actor: { sessionId: 'engine' }, detail: { kind: 'verify', coversTaskDefId: def.id } });
    added.push(task);
    changed = true;
  }
  if (!changed) {
    if (`${board.nextVerifyOrdinal ?? 1}` === '' || board.nextVerifyOrdinal === undefined) board.nextVerifyOrdinal = 1;
    return { board, added, changed: false };
  }
  const written = await writeBoard(runDir, board, { now, bump: true });
  return { board: written, added, changed: true };
}

async function archiveReport(runDir, taskId, now) {
  const src = verifyReportFile(runDir, taskId);
  if (!(await pathExists(src))) return null;
  const archiveDir = path.join(verificationsDir(runDir), 'archive');
  await mkdir(archiveDir, { recursive: true });
  const stamp = String(now).replace(/[:.]/g, '-');
  let dest = path.join(archiveDir, `${taskId}-${stamp}.json`);
  let n = 1;
  while (await pathExists(dest)) {
    dest = path.join(archiveDir, `${taskId}-${stamp}-${n}.json`);
    n += 1;
  }
  try {
    await rename(src, dest);
  } catch {
    return null;
  }
  return dest;
}

function resetVerifyTask(task, now) {
  return {
    ...task,
    status: 'ready',
    claim: null,
    subject: null,
    result: null,
    updatedAt: now,
  };
}

/**
 * Reopen verification tasks. `ids` omitted => all VT tasks; otherwise only
 * those ids. Claims are cleared, attempts preserved, existing reports archived
 * (旧报告归档, §6.2.3). Returns `{board, changed, reopened, archived}`.
 */
export async function reopenVerifyTasks({ runDir, runId, ids = null, now = nowIso(), archive = true }) {
  const board = await readBoard(runDir, { runId });
  const wanted = ids === null ? null : new Set(ids);
  const reopened = [];
  const archived = [];
  for (const task of board.tasks) {
    if (task?.kind !== 'verify') continue;
    if (wanted && !wanted.has(task.id)) continue;
    const needs = task.status !== 'ready' || task.claim !== null || task.subject !== null || task.result !== null;
    if (!needs && !wanted) continue;
    if (needs) {
      Object.assign(task, resetVerifyTask(task, now));
      reopened.push(task.id);
      board.history.push({ at: now, taskId: task.id, action: 'reopen', actor: { sessionId: 'engine' }, detail: { reason: wanted ? 'subject-stale' : 'run-reopen' } });
    }
    if (archive) {
      const dest = await archiveReport(runDir, task.id, now);
      if (dest) archived.push({ taskId: task.id, path: dest.replace(/\\/g, '/') });
    }
  }
  if (reopened.length === 0 && archived.length === 0) return { board, changed: false, reopened, archived };
  const written = await writeBoard(runDir, board, { now, bump: true });
  return { board: written, changed: reopened.length > 0 || archived.length > 0, reopened, archived };
}

/** Patch a board task in place and write the board (bumps board.revision). */
export async function patchBoardTask({ runDir, runId, taskId, patch, now = nowIso() }) {
  const board = await readBoard(runDir, { runId });
  const task = board.tasks.find((t) => t.id === taskId);
  if (!task) return null;
  Object.assign(task, patch, { updatedAt: now });
  const written = await writeBoard(runDir, board, { now, bump: true });
  return { board: written, task };
}

export function listVerifyTasks(board) {
  return (board?.tasks ?? []).filter((t) => t?.kind === 'verify');
}

export function verifyTaskStats(board) {
  const tasks = listVerifyTasks(board);
  return {
    total: tasks.length,
    done: tasks.filter((t) => t.status === 'done').length,
    ready: tasks.filter((t) => t.status === 'ready').length,
    claimed: tasks.filter((t) => t.status === 'claimed').length,
    failed: tasks.filter((t) => t.status === 'failed').length,
    tasks,
  };
}

/** Remove a stale archived/unreferenced temp path best-effort (recovery helper). */
export async function removeIfExists(target) {
  try {
    await rm(target, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}
