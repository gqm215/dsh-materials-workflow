/**
 * Run lookup helpers: resolve a runId from `{run?}` arguments and locate the
 * run directory (default `_dsh`, or a custom configured work dir).
 */

import path from 'node:path';
import { readdir } from 'node:fs/promises';
import { pathExists, readJsonIfExists } from '../fsx.js';
import { MaterialsError } from '../errors.js';
import { DEFAULT_WORK_DIR, RUNS_DIR_NAME, RUN_PATHS } from '../constants.js';
import { isV1State } from '../schema/state.js';
import { defaultRunDir, defaultRunsDir, layoutForRun, resolveWorkspace } from './paths.js';

function statePathIn(runDir) {
  return path.join(runDir, RUN_PATHS.state);
}

/** Locate a run directory by id (default work dir first, then first-level dirs). */
export async function findRunDir(workspace, runId) {
  const ws = resolveWorkspace(workspace);
  const candidates = [path.join(ws, DEFAULT_WORK_DIR, RUNS_DIR_NAME, runId)];
  let entries = [];
  try {
    entries = await readdir(ws, { withFileTypes: true });
  } catch {
    entries = [];
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name === DEFAULT_WORK_DIR || entry.name.startsWith('.')) continue;
    if (['node_modules', 'requirements', 'deliverables', 'evidence', 'sources', 'docs', 'tests', 'src'].includes(entry.name)) continue;
    candidates.push(path.join(ws, entry.name, RUNS_DIR_NAME, runId));
  }
  for (const dir of candidates) {
    // eslint-disable-next-line no-await-in-loop -- tiny candidate list
    if (await pathExists(statePathIn(dir))) return dir;
  }
  return defaultRunDir(ws, runId);
}

/**
 * Resolve `{run?}`: explicit runId, or the actor's most recent active run
 * (spec §5.10: only status/task/ledger may omit `run`; callers enforce).
 */
export async function resolveRunId(workspace, run, actor, { allowOmit = false, required = false } = {}) {
  const ws = resolveWorkspace(workspace);
  if (typeof run === 'string' && run.length > 0) return run;
  if (run !== undefined && run !== null && typeof run !== 'string') {
    throw new MaterialsError('INVALID_ARGUMENT', { message: 'run 必须是 runId 字符串' });
  }
  if (required) throw new MaterialsError('RUN_REQUIRED', { message: '该操作必须显式提供 run（runId）' });
  if (!allowOmit) throw new MaterialsError('RUN_REQUIRED', { message: '缺少 run（runId）' });
  const runsDir = defaultRunsDir(ws);
  let entries = [];
  try {
    entries = await readdir(runsDir, { withFileTypes: true });
  } catch {
    entries = [];
  }
  const found = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const stateFile = path.join(runsDir, entry.name, RUN_PATHS.state);
    // eslint-disable-next-line no-await-in-loop
    const state = await readJsonIfExists(stateFile).catch(() => null);
    if (!state || isV1State(state)) continue;
    if (state.status === 'active' && state.ownerSessionId === actor?.sessionId) {
      found.push({ runId: entry.name, updatedAt: state.updatedAt ?? '' });
    }
  }
  if (found.length === 0) {
    throw new MaterialsError('NO_ACTIVE_RUN', { message: `会话 ${actor?.sessionId ?? '?'} 没有 active 的 run；请显式传 run 或先 materials_start` });
  }
  found.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
  return found[0].runId;
}

/**
 * Read a run state for read/control-plane use. Throws RUN_UNREADABLE when the
 * state is missing or (v2) fails validation. Returns `{v1:true, ...}` for v1
 * documents so callers can produce a read-only legacy view.
 */
export async function loadRunForRead(workspace, runId, { validate = null } = {}) {
  const runDir = await findRunDir(workspace, runId);
  const stateFile = statePathIn(runDir);
  let state;
  try {
    state = await readJsonIfExists(stateFile);
  } catch (err) {
    throw new MaterialsError('RUN_UNREADABLE', {
      message: `运行状态无法解析：${stateFile}`,
      details: { runId, path: stateFile, reason: err?.details?.reason ?? err?.message ?? String(err) },
      cause: err,
    });
  }
  if (state === null) {
    throw new MaterialsError('RUN_UNREADABLE', {
      message: `run 不存在或状态文件缺失：${runId}`,
      details: { runId, path: stateFile, reason: 'missing' },
    });
  }
  if (isV1State(state)) {
    return { v1: true, runId, runDir, stateFile, state };
  }
  if (validate) {
    const result = validate(state);
    if (result && result.ok === false) {
      throw new MaterialsError('RUN_UNREADABLE', {
        message: `运行状态不满足 v2 契约：${runId}`,
        details: { runId, path: stateFile, errors: result.errors ?? [] },
      });
    }
  }
  const requirement = await readJsonIfExists(path.join(runDir, RUN_PATHS.requirementSnapshot)).catch(() => null);
  const layout = requirement
    ? await layoutForRun(workspace, runId, { requirement })
    : await layoutForRun(workspace, runId);
  return { v1: false, runId, runDir, stateFile, state, requirement, layout };
}

/**
 * True for a read-only historical archive: either a v0.1 run (rec.v1) or a
 * migrated v0.1 archive (`schemaVersion:2`, `legacy:true`/`readOnly:true`).
 * These must never enter any write/recovery path.
 */
export function isReadOnlyHistoricalRun(rec) {
  if (!rec) return false;
  if (rec.v1) return true;
  const s = rec.state;
  return Boolean(s && isPlainState(s) && (s.legacy === true || s.readOnly === true || s.migratedFrom));
}

function isPlainState(s) {
  return typeof s === 'object' && s !== null && !Array.isArray(s);
}

/**
 * Reject every write action on read-only v0.1 runs / migrated legacy archives
 * BEFORE any lock or recovery (so rejected writes never mutate evidence,
 * events, or state). Throws LEGACY_RUN_READ_ONLY; returns rec otherwise.
 */
export function assertWritableRun(rec, runId) {
  if (isReadOnlyHistoricalRun(rec)) {
    const kind = rec?.v1 ? 'v1 run' : 'v1 迁移归档（只读）';
    throw new MaterialsError('LEGACY_RUN_READ_ONLY', {
      message: `${kind} ${runId} 只读：写操作被拒绝，不会修改其状态/事件/证据；请先 materials migrate --run ${runId}`,
      details: { runId, readOnly: true, legacy: true },
    });
  }
  return rec;
}
