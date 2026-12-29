/**
 * Persistent task board protocol (spec §3.8, §6.2, TEST-BOARD-01…07).
 *
 * Board file: `_dsh/runs/<id>/board/board.json` (engine-owned). Actions:
 *   read:  status
 *   write: create | claim | heartbeat | complete | fail | release | reopen
 *
 * `create`/`reopen` are owner-only and only allowed in the plan stage (before
 * plan confirmation) or immediately after an approved `change` reconfirm and
 * before entering `verify` (TASK_BOARD_LOCKED otherwise). Any first board
 * write records the actor in `state.actors.producerSessionIds`; verifier
 * sessions are rejected (`VERIFIER_IS_PRODUCER`). Verify tasks (`VT-*`) are
 * materialized by the engine and can only flow through `materials_verify`.
 *
 * Board writes advance `board.revision` + `state.dataRevisions.board` ONLY and
 * never `state.revision` (B-02/RB-3). Writes hold the run lock, recover first,
 * then read-modify-write atomically (single `board.json` rewrite).
 */

import path from 'node:path';
import { stat, readFile } from 'node:fs/promises';
import { readJsonIfExists, hashFile, writeJsonAtomic } from '../fsx.js';
import { withRunLock } from '../lock.js';
import { MaterialsError } from '../errors.js';
import { nowIso } from '../time.js';
import { readState, writeState, appendEventsIdempotent } from '../journal.js';
import { randomUUID } from 'node:crypto';
import { resolveWorkspace } from '../run/paths.js';
import { findRunDir, loadRunForRead, resolveRunId } from '../run/resolve.js';
import { recoverRunLocked } from '../run/recover.js';
import { assertLeaseOwned } from '../run/guards.js';
import { currentStage } from '../run/stage-plan.js';
import { readBoard, writeBoard, computeScopeHash, listVerifyTasks } from '../run/board-lite.js';
import { getCheck } from '../gates/registry.js';
import { isKnownCheckType } from '../gates/catalog.js';
import '../gates/builtin/index.js';
import { formatTaskId, parseTaskId } from '../ids.js';
import { isPlainObject } from '../run/util.js';
import { DEFAULT_TASK_LEASE_MS, RUN_PATHS } from '../constants.js';
import { readCoverage } from '../ledger/coverage.js';
import { readV1View } from '../migrate/index.js';

export const TASK_ACTIONS = Object.freeze(['status', 'create', 'claim', 'heartbeat', 'complete', 'fail', 'release', 'reopen']);
export const TASK_WRITE_ACTIONS = Object.freeze(['create', 'claim', 'heartbeat', 'complete', 'fail', 'release', 'reopen']);
export const TASK_STATUSES = Object.freeze(['pending', 'ready', 'claimed', 'done', 'failed']);
export const TASK_KINDS = Object.freeze(['extract', 'analyze', 'write', 'review', 'custom']);
export const TASK_ROLES = Object.freeze(['producer', 'reviewer']);
export const OUTPUT_CHECK_DISALLOWED = Object.freeze(['command']);
export const PROTECTED_ARTIFACT_PREFIXES = Object.freeze([
  '_dsh/', 'deliverables/', 'evidence/', 'requirements/', 'runs/', '.workflow/',
  '00_intake/', 'ledger/', 'board/', '40_verify/', '50_final/', 'units/',
]);
export const PROTECTED_ARTIFACT_EXACT = Object.freeze(['extraction/index.jsonl', 'manifest.jsonl', 'traceability.json']);
export const DEFAULT_MAX_ATTEMPTS = 3;

function err(code, message, details) {
  return new MaterialsError(code, { message, ...(details ? { details } : {}) });
}

function requireActor(actor) {
  if (!actor || typeof actor.sessionId !== 'string' || actor.sessionId.length === 0) {
    throw err('ACTOR_UNAVAILABLE', 'materials_task 写操作需要宿主注入的 actor.sessionId');
  }
}

function assertNotVerifier(state, actor) {
  if ((state.actors?.verifierSessionIds ?? []).includes(actor.sessionId)) {
    throw err('VERIFIER_IS_PRODUCER', `会话 ${actor.sessionId} 已作为验证者加入 verifierSessionIds，不得写任务板/生产面`);
  }
}

/** Former owner sessions are permanently read-only after a single-handoff resume (§6.1.5/C-04). */
function assertNotFormerOwner(state, actor) {
  if (actor.sessionId === state.ownerSessionId) return;
  const wasOwner = (state.ownershipHistory ?? []).some((h) => h && h.sessionId === actor.sessionId);
  if (wasOwner) {
    throw err('NOT_RUN_OWNER', `会话 ${actor.sessionId} 曾是 owner，已被 materials_resume 单次交接后永久只读（当前 owner=${state.ownerSessionId}）`);
  }
}

function addProducer(nextState, actor) {
  if (!Array.isArray(nextState.actors.producerSessionIds)) nextState.actors.producerSessionIds = [];
  if (!nextState.actors.producerSessionIds.includes(actor.sessionId)) nextState.actors.producerSessionIds.push(actor.sessionId);
}

function isSafeRel(value) {
  if (typeof value !== 'string' || value.length === 0) return false;
  const rel = value.replace(/\\/g, '/');
  if (rel.startsWith('/') || /^[A-Za-z]:/.test(rel)) return false;
  const parts = rel.split('/');
  return parts.every((p) => p !== '' && p !== '.' && p !== '..');
}

function isProtectedArtifact(rel) {
  const norm = String(rel).replace(/\\/g, '/');
  if (PROTECTED_ARTIFACT_EXACT.includes(norm)) return true;
  if (PROTECTED_ARTIFACT_PREFIXES.some((p) => norm.startsWith(p))) return true;
  if (norm === 'extraction/index.jsonl' || norm.startsWith('extraction/index')) return true;
  return false;
}

function validateArtifactPath(rel, label) {
  if (!isSafeRel(rel)) throw err('TASK_INVALID', `${label} 路径非法（必须是 run 内相对 POSIX 路径）：${String(rel)}`);
  if (isProtectedArtifact(rel)) throw err('TASK_INVALID', `${label} 指向受保护路径：${rel}`);
  return rel.replace(/\\/g, '/');
}

/** Whether an actor may still change WBS structure (create/reopen). */
export function boardStructureState(state, workflow) {
  const cur = currentStage(state);
  if (!cur) return { ok: false, reason: '当前没有阶段', phase: 'none' };
  const stages = workflow?.stages ?? [];
  const idx = state.currentStageIndex;
  const curIdx = idx;
  const curDef = stages[curIdx] ?? {};
  const verifyIdx = stages.findIndex((s) => s && s.kind === 'verify');
  // 1) plan stage (before plan confirmation) — plan stage is `produces:'plan'` or id 'plan'.
  const isPlanStage = curDef.produces === 'plan' || curDef.id === 'plan' || cur.id === 'plan';
  if (isPlanStage && state.confirmations?.plan?.status !== 'confirmed') {
    return { ok: true, phase: 'plan' };
  }
  // 2) immediately after an approved change reconfirm, before entering verify.
  if (state.reconfirm) return { ok: false, reason: '存在待重确认变更（先 materials_approve gate=change）', phase: 'reconfirm-pending' };
  if (verifyIdx !== -1 && curIdx >= verifyIdx) return { ok: false, reason: `当前阶段 ${cur.id} 在 verify 之后，任务板结构已锁定`, phase: 'verify-or-later' };
  const records = Array.isArray(state.changeRecords) ? state.changeRecords : [];
  let lastReconfirmIdx = -1;
  for (let i = records.length - 1; i >= 0; i -= 1) {
    if (records[i]?.kind === 'reconfirm' && records[i]?.reconfirmRequired === false) { lastReconfirmIdx = i; break; }
  }
  if (lastReconfirmIdx !== -1) {
    const later = records.slice(lastReconfirmIdx + 1);
    if (!later.some((r) => r?.reconfirmRequired === true)) return { ok: true, phase: 'post-reconfirm' };
  }
  return { ok: false, reason: '计划确认后任务板结构不得变更（范围/关键参数变化统一走 materials_revise 重确认）', phase: 'locked' };
}

function depsAllDone(board, deps) {
  if (!Array.isArray(deps) || deps.length === 0) return true;
  for (const id of deps) {
    const t = board.tasks.find((x) => x.id === id);
    if (!t || t.status !== 'done') return false;
  }
  return true;
}

/** Recompute pending↔ready after task status changes (never touches other states). */
function refreshReady(board) {
  for (const t of board.tasks) {
    if (!t || t.kind === 'verify') continue;
    if (t.status === 'pending' && depsAllDone(board, t.blockedBy)) t.status = 'ready';
    else if (t.status === 'ready' && !depsAllDone(board, t.blockedBy)) t.status = 'pending';
  }
}

function validateCovers({ covers, coverage, label }) {
  if (covers === undefined || covers === null) return null;
  if (!isPlainObject(covers)) throw err('TASK_INVALID', `${label}.covers 必须是对象`);
  const keys = Object.keys(covers);
  if (keys.some((k) => !['unitType', 'unitIds', 'artifacts'].includes(k))) throw err('TASK_INVALID', `${label}.covers 含未知字段：${keys.filter((k) => !['unitType', 'unitIds', 'artifacts'].includes(k)).join(',')}`);
  const out = {};
  if (covers.unitIds !== undefined || covers.unitType !== undefined) {
    if (typeof covers.unitType !== 'string' || covers.unitType.length === 0) throw err('TASK_INVALID', `${label}.covers.unitType 必须是非空字符串`);
    if (!Array.isArray(covers.unitIds) || covers.unitIds.some((u) => typeof u !== 'string')) throw err('TASK_INVALID', `${label}.covers.unitIds 必须是字符串数组`);
    if (covers.unitIds.length > 0) {
      if (!coverage || !Array.isArray(coverage.units) || coverage.units.length === 0) {
        throw err('TASK_INVALID', `${label}.covers.unitIds 无法校验：覆盖账本尚未枚举（先 materials_ledger action:'enumerate'；plan 阶段可先不绑定 unitIds，改用 covers.artifacts）`);
      }
      const byId = new Map(coverage.units.map((u) => [u.unitId, u]));
      for (const id of covers.unitIds) {
        const u = byId.get(id);
        if (!u) throw err('TASK_INVALID', `${label}.covers.unitIds 引用了不存在的单元：${id}`);
        if (u.type !== covers.unitType) throw err('TASK_INVALID', `${label}.covers.unitType=${covers.unitType} 与单元 ${id} 类型 ${u.type} 不一致`);
      }
    }
    out.unitType = covers.unitType;
    out.unitIds = [...covers.unitIds];
  }
  if (covers.artifacts !== undefined) {
    if (!Array.isArray(covers.artifacts) || covers.artifacts.some((a) => typeof a !== 'string')) throw err('TASK_INVALID', `${label}.covers.artifacts 必须是字符串数组`);
    out.artifacts = covers.artifacts.map((a) => validateArtifactPath(a, `${label}.covers.artifacts`));
  }
  if (out.unitIds === undefined && out.artifacts === undefined) throw err('TASK_INVALID', `${label}.covers 需要 unitIds 或 artifacts`);
  if (out.artifacts === undefined && Array.isArray(out.unitIds) && out.unitIds.length === 0) {
    throw err('TASK_INVALID', `${label}.covers.unitIds 为空时必须改绑 covers.artifacts（或省略 covers）`);
  }
  return out;
}

function validateOutputContract({ contract, label, requireNonEmpty = true }) {
  if (!isPlainObject(contract)) throw err('TASK_INVALID', `${label}.outputContract 必须是对象（含 artifacts）`);
  const known = ['artifacts', 'checks', 'minChars'];
  const unknown = Object.keys(contract).filter((k) => !known.includes(k));
  if (unknown.length > 0) throw err('TASK_INVALID', `${label}.outputContract 含未知字段：${unknown.join(',')}`);
  if (!Array.isArray(contract.artifacts) || contract.artifacts.some((a) => typeof a !== 'string')) {
    throw err('TASK_INVALID', `${label}.outputContract.artifacts 必须是字符串数组`);
  }
  const artifacts = contract.artifacts.map((a) => validateArtifactPath(a, `${label}.outputContract.artifacts`));
  if (artifacts.length === 0 && requireNonEmpty && (contract.checks === undefined || (Array.isArray(contract.checks) && contract.checks.length === 0)) && contract.minChars === undefined) {
    throw err('TASK_INVALID', `${label}.outputContract 需要至少一项 artifacts/checks/minChars（否则 complete 无法校验任何产出）`);
  }
  let checks = [];
  if (contract.checks !== undefined) {
    if (!Array.isArray(contract.checks)) throw err('TASK_INVALID', `${label}.outputContract.checks 必须是数组`);
    checks = contract.checks.map((c, i) => {
      const where = `${label}.outputContract.checks[${i}]`;
      if (!isPlainObject(c) || typeof c.type !== 'string') throw err('TASK_INVALID', `${where} 需要 type`);
      if (OUTPUT_CHECK_DISALLOWED.includes(c.type)) throw err('TASK_INVALID', `${where}.type='command' 不允许用于任务级检查（仅内置检查）`);
      if (!isKnownCheckType(c.type)) throw err('TASK_INVALID', `${where}.type 未知：${String(c.type)}`);
      if (JSON.stringify(c).includes('{{deliverable}}')) throw err('TASK_INVALID', `${where} 不得使用 {{deliverable}}（任务级检查不适用最终交付物占位符）`);
      return { ...c };
    });
  }
  let minChars = null;
  if (contract.minChars !== undefined && contract.minChars !== null) {
    if (!Number.isInteger(contract.minChars) || contract.minChars < 0) throw err('TASK_INVALID', `${label}.outputContract.minChars 必须是 >=0 的整数`);
    minChars = contract.minChars;
  }
  return { artifacts, checks, minChars };
}

function validateTaskInput({ raw, label, workflow, stageIndex, state, coverage, refs, allRefs, board }) {
  if (!isPlainObject(raw)) throw err('TASK_INVALID', `${label} 必须是对象`);
  const allowed = ['ref', 'kind', 'role', 'title', 'description', 'stageId', 'blockedBy', 'blockedByRefs', 'covers', 'outputContract', 'maxAttempts'];
  const unknown = Object.keys(raw).filter((k) => !allowed.includes(k));
  if (unknown.length > 0) {
    throw err('TASK_INVALID', `${label} 含未知/不可设置字段：${unknown.join(',')}（不允许设置 status/claim/attempts/result/id 等引擎字段）`);
  }
  const kind = raw.kind;
  if (!TASK_KINDS.includes(kind)) {
    throw err('TASK_INVALID', `${label}.kind 非法：${String(kind)}（允许 ${TASK_KINDS.join('|')}；kind:'verify' 只能由引擎物化）`);
  }
  const role = raw.role ?? 'producer';
  if (!TASK_ROLES.includes(role)) {
    throw err('TASK_INVALID', `${label}.role 非法：${String(role)}（允许 producer|reviewer；role:'verifier' 只能由引擎物化）`);
  }
  if (typeof raw.title !== 'string' || raw.title.trim().length === 0) throw err('TASK_INVALID', `${label}.title 不能为空`);
  if (raw.description !== undefined && typeof raw.description !== 'string') throw err('TASK_INVALID', `${label}.description 必须是字符串`);
  if (typeof raw.stageId !== 'string' || raw.stageId.length === 0) throw err('TASK_INVALID', `${label}.stageId 不能为空`);
  const idx = stageIndex.get(raw.stageId);
  if (idx === undefined) throw err('TASK_INVALID', `${label}.stageId 指向未知阶段：${raw.stageId}`);
  const stDef = (workflow?.stages ?? [])[idx] ?? {};
  if (['approval', 'builtin-intake', 'builtin-publish'].includes(stDef.kind)) {
    throw err('TASK_INVALID', `${label}.stageId=${raw.stageId} 是 ${stDef.kind} 阶段，不能绑定任务`);
  }
  if (idx < state.currentStageIndex) throw err('TASK_INVALID', `${label}.stageId=${raw.stageId} 指向已完成的阶段（当前阶段索引 ${state.currentStageIndex}）`);
  if ((state.stages ?? [])[idx]?.status === 'done') throw err('TASK_INVALID', `${label}.stageId=${raw.stageId} 指向已 done 阶段`);
  if (raw.ref !== undefined && (typeof raw.ref !== 'string' || raw.ref.length === 0)) throw err('TASK_INVALID', `${label}.ref 必须是非空字符串`);
  if (raw.ref !== undefined) {
    if (refs.has(raw.ref)) throw err('TASK_INVALID', `ref 重复：${raw.ref}`);
    if (/^T-\d{4,}$/.test(raw.ref)) throw err('TASK_INVALID', `ref 不得使用任务 id 形式：${raw.ref}`);
  }
  const blockedBy = raw.blockedBy === undefined ? [] : raw.blockedBy;
  if (!Array.isArray(blockedBy) || blockedBy.some((x) => typeof x !== 'string' || x.length === 0)) throw err('TASK_INVALID', `${label}.blockedBy 必须是任务 id 字符串数组`);
  for (const dep of blockedBy) {
    const t = board.tasks.find((x) => x.id === dep);
    if (!t) throw err('TASK_INVALID', `${label}.blockedBy 引用了不存在的任务：${dep}`);
    if (t.kind === 'verify') throw err('TASK_INVALID', `${label}.blockedBy 不得依赖验证任务：${dep}`);
  }
  const blockedByRefs = raw.blockedByRefs === undefined ? [] : raw.blockedByRefs;
  if (!Array.isArray(blockedByRefs) || blockedByRefs.some((x) => typeof x !== 'string' || x.length === 0)) throw err('TASK_INVALID', `${label}.blockedByRefs 必须是 ref 字符串数组`);
  for (const r of blockedByRefs) {
    if (r === raw.ref) throw err('TASK_CYCLE', `任务 ${raw.ref ?? label} 不能依赖自身`);
    if (!allRefs.has(r)) throw err('TASK_INVALID', `${label}.blockedByRefs 引用了本批未声明的 ref：${r}`);
  }
  if (new Set(blockedBy).size !== blockedBy.length) throw err('TASK_INVALID', `${label}.blockedBy 存在重复依赖`);
  if (new Set(blockedByRefs).size !== blockedByRefs.length) throw err('TASK_INVALID', `${label}.blockedByRefs 存在重复依赖`);
  const covers = validateCovers({ covers: raw.covers, coverage, label });
  const outputContract = validateOutputContract({ contract: raw.outputContract, label });
  let maxAttempts = DEFAULT_MAX_ATTEMPTS;
  if (raw.maxAttempts !== undefined) {
    if (!Number.isInteger(raw.maxAttempts) || raw.maxAttempts < 1 || raw.maxAttempts > 50) throw err('TASK_INVALID', `${label}.maxAttempts 必须是 1..50 的整数`);
    maxAttempts = raw.maxAttempts;
  }
  return {
    ref: raw.ref,
    kind,
    role,
    title: raw.title.trim(),
    description: raw.description ?? null,
    stageId: raw.stageId,
    blockedBy: [...blockedBy],
    blockedByRefs: [...blockedByRefs],
    covers,
    outputContract,
    maxAttempts,
  };
}

/**
 * Topologically order a batch of validated tasks (Kahn, declaration order
 * within ready set). Throws TASK_CYCLE when a cycle exists.
 */
function topoOrder(items) {
  const byRef = new Map(items.filter((it) => it.ref).map((it) => [it.ref, it]));
  if (byRef.size !== items.filter((it) => it.ref).length) throw err('TASK_INVALID', '本批 ref 重复');
  const indeg = new Map(items.map((it) => [it, 0]));
  const dependents = new Map(items.map((it) => [it, []]));
  for (const it of items) {
    for (const r of it.blockedByRefs) {
      const dep = byRef.get(r);
      if (!dep) throw err('TASK_INVALID', `blockedByRefs 引用了不存在的 ref：${r}`);
      indeg.set(it, indeg.get(it) + 1);
      dependents.get(dep).push(it);
    }
  }
  const ordered = [];
  const remaining = [...items];
  while (remaining.length > 0) {
    const readyIdx = remaining.findIndex((it) => indeg.get(it) === 0);
    if (readyIdx === -1) {
      const cycleRefs = remaining.map((it) => it.ref ?? it.title).join(', ');
      throw err('TASK_CYCLE', `任务依赖存在环：${cycleRefs}`, { refs: remaining.map((it) => it.ref ?? null) });
    }
    const [it] = remaining.splice(readyIdx, 1);
    ordered.push(it);
    for (const d of dependents.get(it)) indeg.set(d, indeg.get(d) - 1);
  }
  return ordered;
}

function nowFor(opts) {
  const nowMs = Number.isFinite(opts?.nowMs) ? opts.nowMs : (opts?.clock ? new Date(opts.clock()).getTime() : Date.now());
  const now = opts?.clock ? nowIso(opts.clock) : new Date(nowMs).toISOString();
  return { now, nowMs };
}

function actorAgentKind(actor, state) {
  if (actor.sessionId === state.ownerSessionId) return 'main';
  return actor.agentKind === 'main' ? 'main' : 'worker';
}

async function appendEvent(runDir, event, clock) {
  try {
    const txId = randomUUID();
    await appendEventsIdempotent(runDir, [{ ...event, txId }], { txId, clock });
  } catch { /* audit may lag */ }
}

function compactTask(t) {
  return {
    id: t.id,
    kind: t.kind,
    role: t.role,
    title: t.title,
    stageId: t.stageId,
    status: t.status,
    blockedBy: t.blockedBy ?? [],
    covers: t.covers ?? null,
    outputContract: t.outputContract ?? null,
    attempts: t.attempts ?? 0,
    maxAttempts: t.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
    claim: t.claim ?? null,
    result: t.result ?? null,
    lastFailure: t.lastFailure ?? null,
    failure: t.failure ?? null,
    independent: t.independent === true,
    ...(t.instructions ? { instructions: t.instructions } : {}),
  };
}

function boardSummary(board, state, runId) {
  const tasks = (board.tasks ?? []).filter((t) => t.kind !== 'verify');
  const byStatus = {};
  for (const s of TASK_STATUSES) byStatus[s] = tasks.filter((t) => t.status === s).length;
  return {
    runId,
    revision: state.revision,
    boardRevision: board.revision ?? 0,
    dataRevisions: { ...state.dataRevisions },
    scopeHash: board.scopeHash ?? computeScopeHash(board.tasks),
    counts: { total: tasks.length, ...byStatus, verifyTasks: (board.tasks ?? []).length - tasks.length },
    tasks: tasks.map(compactTask),
    verifyTasks: listVerifyTasks(board).map((t) => ({ id: t.id, role: t.role, title: t.title, covers: t.covers ?? [], status: t.status, attempts: t.attempts ?? 0, claim: t.claim ? { sessionId: t.claim.sessionId, leaseExpiresAt: t.claim.leaseExpiresAt } : null, verdict: t.result?.verdict ?? null })),
    roles: {
      producers: state.actors?.producerSessionIds ?? [],
      verifiers: state.actors?.verifierSessionIds ?? [],
    },
  };
}

/**
 * Compute the expected verification subject for a task (used by both
 * task/verify paths) — kept in run/verify-subject.js; board only cares about
 * output contracts.
 */

async function validateOutputContractOnDisk({ runDir, requirement, board, task, state, workflow, preset, contract, now }) {
  const failures = [];
  const push = (code, message, ref) => failures.push({ code, message, ...(ref ? { ref } : {}) });
  const artifacts = [];
  let totalChars = 0;
  for (const rel of contract.artifacts) {
    const abs = path.join(runDir, ...rel.split('/'));
    let st;
    try {
      // eslint-disable-next-line no-await-in-loop
      st = await stat(abs);
    } catch {
      push('ARTIFACT_MISSING', `任务 ${task.id} 的产出文件不存在：${rel}`, rel);
      continue;
    }
    if (!st.isFile()) { push('ARTIFACT_NOT_FILE', `任务 ${task.id} 的产出不是普通文件：${rel}`, rel); continue; }
    if (st.size <= 0) { push('ARTIFACT_EMPTY', `任务 ${task.id} 的产出为空（0 字节）：${rel}`, rel); continue; }
    // eslint-disable-next-line no-await-in-loop
    const sha256 = await hashFile(abs);
    artifacts.push({ path: rel, sha256, bytes: st.size });
    // eslint-disable-next-line no-await-in-loop
    let text = null;
    try { text = await readFile(abs, 'utf8'); } catch { text = null; }
    if (text !== null) totalChars += text.replace(/\s+/g, '').length;
  }
  if (contract.minChars !== null && contract.minChars !== undefined) {
    if (totalChars < contract.minChars) push('MIN_CHARS_NOT_MET', `任务 ${task.id} 产出字符数 ${totalChars} < minChars=${contract.minChars}`);
  }
  const checkResults = [];
  const stageDef = (workflow?.stages ?? []).find((s) => s.id === task.stageId) ?? { id: task.stageId, kind: 'work', artifacts: [], checks: [] };
  const stageRec = (state.stages ?? [])[state.currentStageIndex] ?? { id: task.stageId, kind: stageDef.kind };
  const ctx = {
    workspace: null,
    runDir,
    state,
    stage: stageRec,
    stageDef,
    requirement,
    workflow,
    preset: preset ?? null,
    layout: null,
    artifactObs: null,
    artifacts: null,
    board,
    now,
    declaredArtifacts: contract.artifacts,
  };
  for (let i = 0; i < contract.checks.length; i += 1) {
    const params = contract.checks[i];
    const type = params.type;
    const fn = getCheck(type);
    if (typeof fn !== 'function') { push('CHECK_NOT_IMPLEMENTED', `任务级检查 ${type} 未实现（fail-closed）`); checkResults.push({ type, ok: false, detail: 'not-implemented' }); continue; }
    let raw;
    let thrown = null;
    try {
      // eslint-disable-next-line no-await-in-loop
      raw = await fn(ctx, params);
    } catch (e) {
      thrown = e;
    }
    if (thrown) {
      push('CHECK_THREW', `任务级检查 ${type} 抛出异常：${thrown?.message ?? String(thrown)}`);
      checkResults.push({ type, ok: false, detail: thrown?.message ?? String(thrown) });
      continue;
    }
    const scope = isPlainObject(raw?.scope) ? raw.scope : null;
    let ok = raw?.ok === true && scope !== null;
    if (ok && scope.examined === 0) {
      const allowEmpty = params.allowEmpty === true || raw?.allowEmpty === true;
      const emptyReason = typeof scope.emptyReason === 'string' ? scope.emptyReason.trim() : '';
      if (!(allowEmpty && emptyReason.length > 0)) ok = false;
    }
    if (!ok) {
      const msgs = Array.isArray(raw?.failures) ? raw.failures.map((f) => f?.message ?? f?.code ?? String(f)) : [];
      push('TASK_CHECK_FAILED', `任务级检查 ${type} 失败：${msgs.join('; ') || raw?.detail || '未通过'}`);
    }
    checkResults.push({ type, ok, scope: scope ? { examined: scope.examined ?? null } : null, detail: raw?.detail ?? null });
  }
  return { ok: failures.length === 0, failures, artifacts, checks: checkResults };
}

/**
 * `materials_task` entry (spec §2.3/§5.10).
 * @param {string} workspace
 * @param {object} args `{run?, action, ...}`
 * @param {{sessionId:string, agentKind?:string, source?:string}} actor
 * @param {{clock?:()=>Date, nowMs?:number, lockOptions?:object}} [opts]
 */
export async function taskAction(workspace, args = {}, actor = {}, opts = {}) {
  if (!isPlainObject(args)) throw err('INVALID_ARGUMENT', 'materials_task 参数必须是对象');
  const action = args.action;
  if (typeof action !== 'string' || action.length === 0) throw err('INVALID_ARGUMENT', 'materials_task 需要 action（status|create|claim|heartbeat|complete|fail|release|reopen）');
  if (!TASK_ACTIONS.includes(action)) throw err('INVALID_ARGUMENT', `materials_task 未知 action：${String(action)}（允许 ${TASK_ACTIONS.join('|')}）`);
  const ws = resolveWorkspace(workspace);
  const runId = await resolveRunId(ws, args.run, actor, { allowOmit: true });
  if (await readV1View(ws, runId)) {
    throw err('LEGACY_RUN_READ_ONLY', `v1 run ${runId} 只读：materials_task 不可用；请先 materials migrate --run ${runId}`, { runId });
  }
  const runDir = await findRunDir(ws, runId);
  const { now, nowMs } = nowFor(opts);
  const clock = opts.clock;

  const read = await loadRunForRead(ws, runId, { validate: null });
  if (read.v1) throw err('LEGACY_RUN_READ_ONLY', `v1 run ${runId} 只读：materials_task 不可用；请先 materials migrate --run ${runId}`);
  if (action === 'status') {
    const state = read.state;
    const board = await readBoard(runDir, { runId });
    return { ok: true, action: 'status', ...boardSummary(board, state, runId), history: board.history ?? [] };
  }

  requireActor(actor);
  return withRunLock(runDir, async (lease) => {
    await assertLeaseOwned(lease);
    await recoverRunLocked({ workspace: ws, runDir, clock });
    const state = await readState(runDir, { allowMissing: false });
    assertNotVerifier(state, actor);
    assertNotFormerOwner(state, actor);
    if (state.status !== 'active') throw err('RUN_NOT_ACTIVE', `run 状态为 ${state.status}，仅 active 可写任务板`);
    const requirement = await readJsonIfExists(path.join(runDir, RUN_PATHS.requirementSnapshot)).catch(() => null);
    const workflow = await readJsonIfExists(path.join(runDir, RUN_PATHS.definitionSnapshot)).catch(() => null);
    const preset = await readJsonIfExists(path.join(runDir, RUN_PATHS.presetSnapshot)).catch(() => null);
    let board = await readBoard(runDir, { runId });
    let nextState = structuredClone(state);
    const finish = async (extra, result, actionName, audit = {}) => {
      refreshReady(board);
      const written = await writeBoard(runDir, board, { now });
      addProducer(nextState, actor);
      nextState.dataRevisions = { ...nextState.dataRevisions, board: written.revision };
      nextState.updatedAt = now;
      await assertLeaseOwned(lease);
      await writeState(runDir, nextState);
      await appendEvent(runDir, { type: `task/${actionName}`, runId, revision: state.revision, boardRevision: written.revision, actor: { sessionId: actor.sessionId }, ...audit }, clock);
      return {
        ok: true,
        action: actionName,
        runId,
        revision: state.revision,
        boardRevision: written.revision,
        scopeHash: written.scopeHash,
        ...extra,
        ...result,
      };
    };

    // ---------------- create (owner only; plan/post-reconfirm before verify) ----------------
    if (action === 'create') {
      if (state.ownerSessionId !== actor.sessionId) {
        throw err('NOT_RUN_OWNER', `materials_task create 仅 owner 可调用（owner=${state.ownerSessionId}，调用者=${actor.sessionId}）`);
      }
      const editable = boardStructureState(state, workflow);
      if (!editable.ok) throw err('TASK_BOARD_LOCKED', `任务板结构已锁定：${editable.reason}（范围/关键参数变化走 materials_revise，重确认通过后可在 verify 前调整 WBS）`, { phase: editable.phase });
      if (!Array.isArray(args.tasks) || args.tasks.length === 0) throw err('TASK_INVALID', 'materials_task create 需要非空 tasks 数组');
      if (args.tasks.length > 2000) throw err('TASK_INVALID', '单次 create 任务数超过 2000 上限；请分批');
      const stageIndex = new Map((workflow?.stages ?? []).map((s, i) => [s.id, i]));
      const coverage = await readCoverage(runDir, { runId });
      const refs = new Set();
      // First pass: collect refs (uniqueness + shape) so blockedByRefs can resolve.
      for (let i = 0; i < args.tasks.length; i += 1) {
        const raw = args.tasks[i];
        if (!isPlainObject(raw)) throw err('TASK_INVALID', `tasks[${i}] 必须是对象`);
        if (raw.ref !== undefined) {
          if (typeof raw.ref !== 'string' || raw.ref.length === 0) throw err('TASK_INVALID', `tasks[${i}].ref 必须是非空字符串`);
          if (refs.has(raw.ref)) throw err('TASK_INVALID', `ref 重复：${raw.ref}`);
          if (/^T-\d{4,}$/.test(raw.ref)) throw err('TASK_INVALID', `ref 不得使用任务 id 形式：${raw.ref}`);
          refs.add(raw.ref);
        }
      }
      const items = [];
      for (let i = 0; i < args.tasks.length; i += 1) {
        // refs set already holds all refs → validateTaskInput ref uniqueness must be
        // checked against earlier items only. Build a per-item earlier-refs set.
        const earlier = new Set(items.map((it) => it.ref).filter(Boolean));
        const v = validateTaskInput({ raw: args.tasks[i], label: `tasks[${i}]`, workflow, stageIndex, state, coverage, refs: earlier, allRefs: refs, board });
        items.push(v);
      }
      const ordered = topoOrder(items);
      let ordinal = Number.isInteger(board.nextTaskOrdinal) && board.nextTaskOrdinal > 0 ? board.nextTaskOrdinal : 1;
      const refToId = new Map();
      const idByItem = new Map();
      const created = [];
      for (const it of ordered) {
        const id = formatTaskId(ordinal);
        ordinal += 1;
        idByItem.set(it, id);
        if (it.ref) refToId.set(it.ref, id);
      }
      for (const it of ordered) {
        const id = idByItem.get(it);
        const depIds = [...it.blockedBy, ...it.blockedByRefs.map((r) => refToId.get(r))];
        for (const dep of depIds) {
          if (!dep || dep === id) throw err('TASK_INVALID', `任务 ${id} 的依赖非法：${String(dep)}`);
        }
        const task = {
          id,
          kind: it.kind,
          role: it.role,
          title: it.title,
          description: it.description,
          stageId: it.stageId,
          status: 'pending',
          blockedBy: [...new Set(depIds)],
          ...(it.covers ? { covers: it.covers } : {}),
          outputContract: it.outputContract,
          attempts: 0,
          maxAttempts: it.maxAttempts,
          claim: null,
          result: null,
          lastFailure: null,
          independent: false,
          createdAt: now,
          updatedAt: now,
        };
        board.tasks.push(task);
        board.history.push({ at: now, taskId: id, action: 'create', actor: { sessionId: actor.sessionId }, detail: { kind: it.kind, role: it.role, stageId: it.stageId } });
        created.push(task);
      }
      board.nextTaskOrdinal = ordinal;
      refreshReady(board);
      return finish({ created: created.map(compactTask), count: created.length }, {}, 'create', { taskIds: created.map((t) => t.id), count: created.length });
    }

    // ---------------- reopen (owner only; failed → ready/pending) ----------------
    if (action === 'reopen') {
      if (state.ownerSessionId !== actor.sessionId) {
        throw err('NOT_RUN_OWNER', `materials_task reopen 仅 owner 可调用（owner=${state.ownerSessionId}，调用者=${actor.sessionId}）`);
      }
      const editable = boardStructureState(state, workflow);
      if (!editable.ok) throw err('TASK_BOARD_LOCKED', `任务板结构已锁定：${editable.reason}`, { phase: editable.phase });
      const taskId = args.taskId;
      if (typeof taskId !== 'string' || taskId.length === 0) throw err('TASK_INVALID', 'reopen 需要 taskId');
      const task = board.tasks.find((t) => t.id === taskId);
      if (!task) throw err('TASK_INVALID', `任务不存在：${taskId}`, { taskId });
      if (task.kind === 'verify') throw err('VERIFY_ACTION_REQUIRED', '验证任务不能经 materials_task reopen（由验证协议管理）', { taskId });
      if (task.status !== 'failed') throw err('TASK_INVALID', `只能 reopen failed 任务（${taskId} 当前 ${task.status}）`, { taskId });
      task.status = depsAllDone(board, task.blockedBy) ? 'ready' : 'pending';
      task.claim = null;
      task.updatedAt = now;
      board.history.push({ at: now, taskId, action: 'reopen', actor: { sessionId: actor.sessionId }, detail: { attempts: task.attempts ?? 0 } });
      refreshReady(board);
      return finish({ task: compactTask(task) }, { reopened: taskId }, 'reopen', { taskId });
    }

    // ---------------- claim ----------------
    if (action === 'claim') {
      let task;
      if (args.taskId !== undefined) {
        if (typeof args.taskId !== 'string' || args.taskId.length === 0) throw err('INVALID_ARGUMENT', 'taskId 必须是非空字符串');
        task = board.tasks.find((t) => t.id === args.taskId);
        if (!task) throw err('TASK_NOT_CLAIMABLE', `任务不存在：${args.taskId}`, { taskId: args.taskId });
      } else {
        task = board.tasks.find((t) => t.kind !== 'verify' && t.status === 'ready');
        if (!task) {
          const mine = board.tasks.find((t) => t.kind !== 'verify' && t.status === 'claimed' && t.claim?.sessionId === actor.sessionId);
          if (mine) task = mine;
          else throw err('TASK_NOT_CLAIMABLE', '没有可认领的 ready 任务（可能已被认领、依赖未完成或阶段任务未创建）');
        }
      }
      if (task.kind === 'verify' || task.role === 'verifier') {
        throw err('VERIFY_ACTION_REQUIRED', `任务 ${task.id} 是验证任务，只能经 materials_verify claim/submit 流转`, { taskId: task.id });
      }
      if (task.status === 'done' || task.status === 'failed') {
        throw err('TASK_NOT_CLAIMABLE', `任务 ${task.id} 当前状态 ${task.status}，不可认领`, { taskId: task.id, status: task.status });
      }
      if (task.status === 'pending') {
        throw err('TASK_NOT_CLAIMABLE', `任务 ${task.id} 依赖未全部完成（blockedBy=${(task.blockedBy ?? []).join(',')}），尚不可认领`, { taskId: task.id, blockedBy: task.blockedBy ?? [] });
      }
      const existing = task.claim;
      const expiresMs = existing && typeof existing.leaseExpiresAt === 'string' ? Date.parse(existing.leaseExpiresAt) : NaN;
      const expired = existing ? (!Number.isFinite(expiresMs) || nowMs >= expiresMs) : false;
      if (existing && existing.sessionId === actor.sessionId && !expired) {
        // Idempotent renew: same session, still valid → extend lease.
        const leaseMs = Number.isInteger(args.leaseMs) && args.leaseMs > 0 ? args.leaseMs : (existing.leaseMs ?? DEFAULT_TASK_LEASE_MS);
        existing.heartbeatAt = now;
        existing.leaseExpiresAt = new Date(nowMs + leaseMs).toISOString();
        existing.leaseMs = leaseMs;
        task.updatedAt = now;
        board.history.push({ at: now, taskId: task.id, action: 'heartbeat', actor: { sessionId: actor.sessionId }, detail: { renew: true, via: 'claim' } });
        return finish({ task: compactTask(task), renew: true, replayed: true, claim: existing }, {}, 'claim', { taskId: task.id, renew: true });
      }
      if (existing && existing.sessionId !== actor.sessionId && !expired) {
        throw err('TASK_ALREADY_CLAIMED', `任务 ${task.id} 已被会话 ${existing.sessionId} 有效认领（leaseExpiresAt=${existing.leaseExpiresAt}）`, { taskId: task.id, holder: existing.sessionId, leaseExpiresAt: existing.leaseExpiresAt });
      }
      const maxAttempts = Number.isInteger(task.maxAttempts) ? task.maxAttempts : DEFAULT_MAX_ATTEMPTS;
      if ((task.attempts ?? 0) >= maxAttempts) {
        throw err('TASK_MAX_ATTEMPTS', `任务 ${task.id} 已达最大尝试次数（attempts=${task.attempts ?? 0}/${maxAttempts}）`, { taskId: task.id, attempts: task.attempts ?? 0, maxAttempts });
      }
      const leaseMs = Number.isInteger(args.leaseMs) && args.leaseMs > 0 ? args.leaseMs : DEFAULT_TASK_LEASE_MS;
      const attempt = (task.attempts ?? 0) + 1;
      const takeover = Boolean(existing && existing.sessionId !== actor.sessionId);
      const staleSelf = Boolean(existing && existing.sessionId === actor.sessionId && expired);
      task.attempts = attempt;
      task.status = 'claimed';
      task.claim = {
        sessionId: actor.sessionId,
        agentKind: actorAgentKind(actor, state),
        claimedAt: now,
        heartbeatAt: now,
        leaseExpiresAt: new Date(nowMs + leaseMs).toISOString(),
        leaseMs,
        attempt,
      };
      task.updatedAt = now;
      if (takeover || staleSelf) {
        board.history.push({ at: now, taskId: task.id, action: 'reclaim', actor: { sessionId: actor.sessionId }, detail: { attempt, previousSessionId: existing.sessionId, previousExpiredAt: existing.leaseExpiresAt, takeover, staleSelf } });
      }
      board.history.push({ at: now, taskId: task.id, action: 'claim', actor: { sessionId: actor.sessionId }, detail: { attempt, leaseMs, leaseExpiresAt: task.claim.leaseExpiresAt, takeover } });
      return finish({ task: compactTask(task), claim: task.claim, renew: false, replayed: false, attempt }, {}, 'claim', { taskId: task.id, attempt, takeover });
    }

    // Common checks for task-scoped actions.
    const taskId = args.taskId;
    if (typeof taskId !== 'string' || taskId.length === 0) throw err('INVALID_ARGUMENT', `materials_task ${action} 需要 taskId`);
    const task = board.tasks.find((t) => t.id === taskId);
    if (!task) throw err('TASK_NOT_CLAIMABLE', `任务不存在：${taskId}`, { taskId });
    if (task.kind === 'verify' || task.role === 'verifier') {
      throw err('VERIFY_ACTION_REQUIRED', `任务 ${task.id} 是验证任务，只能经 materials_verify 流转`, { taskId: task.id });
    }
    if (action === 'heartbeat') {
      if (!task.claim) throw err('TASK_NOT_CLAIMED', `任务 ${taskId} 尚未被认领`, { taskId });
      if (task.claim.sessionId !== actor.sessionId) {
        throw err('TASK_LEASE_LOST', `任务 ${taskId} 当前认领者为 ${task.claim.sessionId}（调用者 ${actor.sessionId}）；租约已丢失`, { taskId, holder: task.claim.sessionId });
      }
      if (nowMs >= Date.parse(task.claim.leaseExpiresAt)) {
        throw err('TASK_LEASE_LOST', `任务 ${taskId} 的租约已过期（${task.claim.leaseExpiresAt}）；请重新 claim`, { taskId, leaseExpiresAt: task.claim.leaseExpiresAt });
      }
      const leaseMs = Number.isInteger(task.claim.leaseMs) ? task.claim.leaseMs : DEFAULT_TASK_LEASE_MS;
      task.claim.heartbeatAt = now;
      task.claim.leaseExpiresAt = new Date(nowMs + leaseMs).toISOString();
      task.updatedAt = now;
      board.history.push({ at: now, taskId, action: 'heartbeat', actor: { sessionId: actor.sessionId }, detail: { leaseExpiresAt: task.claim.leaseExpiresAt } });
      return finish({ task: compactTask(task), claim: task.claim }, {}, 'heartbeat', { taskId });
    }
    if (action === 'complete') {
      if (task.status !== 'claimed' || !task.claim) throw err('TASK_NOT_CLAIMED', `任务 ${taskId} 未被认领（status=${task.status}）`, { taskId, status: task.status });
      if (task.claim.sessionId !== actor.sessionId) {
        throw err('TASK_LEASE_LOST', `任务 ${taskId} 当前认领者为 ${task.claim.sessionId}（调用者 ${actor.sessionId}）；不得代交`, { taskId, holder: task.claim.sessionId });
      }
      if (nowMs >= Date.parse(task.claim.leaseExpiresAt)) {
        throw err('TASK_LEASE_LOST', `任务 ${taskId} 的租约已过期（${task.claim.leaseExpiresAt}）；请重新 claim 后完成`, { taskId, leaseExpiresAt: task.claim.leaseExpiresAt });
      }
      const contract = task.outputContract ?? { artifacts: [], checks: [], minChars: null };
      const evaluation = await validateOutputContractOnDisk({
        runDir, requirement, board, task, state, workflow, preset, contract, now,
      });
      if (!evaluation.ok) {
        // Failure keeps `claimed`; record lastFailure, bump board and throw TASK_OUTPUT_INVALID.
        task.lastFailure = { at: now, by: { sessionId: actor.sessionId }, code: 'TASK_OUTPUT_INVALID', failures: evaluation.failures };
        task.updatedAt = now;
        board.history.push({ at: now, taskId, action: 'complete', actor: { sessionId: actor.sessionId }, detail: { ok: false, code: 'TASK_OUTPUT_INVALID', failures: evaluation.failures } });
        await finish({}, {}, 'complete-rejected', { taskId, ok: false });
        throw err('TASK_OUTPUT_INVALID', `任务 ${taskId} 产出契约校验失败：${evaluation.failures.slice(0, 4).map((f) => f.message).join('; ')}`, { taskId, failures: evaluation.failures });
      }
      const summary = typeof args.summary === 'string'
        ? args.summary
        : (isPlainObject(args.result) && typeof args.result.summary === 'string' ? args.result.summary : '');
      task.status = 'done';
      task.claim = null;
      task.lastFailure = null;
      task.result = {
        summary,
        artifacts: evaluation.artifacts,
        checks: evaluation.checks,
        completedAt: now,
        by: { sessionId: actor.sessionId, agentKind: actorAgentKind(actor, state) },
      };
      task.updatedAt = now;
      board.history.push({ at: now, taskId, action: 'complete', actor: { sessionId: actor.sessionId }, detail: { ok: true, artifacts: evaluation.artifacts.map((a) => ({ path: a.path, sha256: a.sha256, bytes: a.bytes })) } });
      refreshReady(board);
      return finish({ task: compactTask(task), result: task.result, artifacts: evaluation.artifacts, verified: { checks: evaluation.checks } }, {}, 'complete', { taskId, artifacts: evaluation.artifacts.map((a) => ({ path: a.path, sha256: a.sha256 })) });
    }
    if (action === 'fail') {
      if (task.status !== 'claimed' || !task.claim) throw err('TASK_NOT_CLAIMED', `任务 ${taskId} 未被认领（status=${task.status}）`, { taskId, status: task.status });
      if (task.claim.sessionId !== actor.sessionId) {
        throw err('TASK_LEASE_LOST', `任务 ${taskId} 当前认领者为 ${task.claim.sessionId}（调用者 ${actor.sessionId}）`, { taskId, holder: task.claim.sessionId });
      }
      const reason = typeof args.reason === 'string' && args.reason.trim().length > 0
        ? args.reason.trim()
        : (typeof args.summary === 'string' && args.summary.trim().length > 0 ? args.summary.trim() : '未提供失败原因');
      task.status = 'failed';
      task.claim = null;
      task.failure = { reason, at: now, by: { sessionId: actor.sessionId }, attempts: task.attempts ?? 0, maxAttempts: task.maxAttempts ?? DEFAULT_MAX_ATTEMPTS };
      task.updatedAt = now;
      board.history.push({ at: now, taskId, action: 'fail', actor: { sessionId: actor.sessionId }, detail: { reason, attempts: task.attempts ?? 0 } });
      refreshReady(board);
      return finish({ task: compactTask(task), failure: task.failure }, {}, 'fail', { taskId, reason });
    }
    if (action === 'release') {
      if (task.status !== 'claimed' || !task.claim) throw err('TASK_NOT_CLAIMED', `任务 ${taskId} 未被认领（status=${task.status}）`, { taskId, status: task.status });
      if (task.claim.sessionId !== actor.sessionId) {
        throw err('TASK_LEASE_LOST', `任务 ${taskId} 当前认领者为 ${task.claim.sessionId}（调用者 ${actor.sessionId}）`, { taskId, holder: task.claim.sessionId });
      }
      task.claim = null;
      task.status = depsAllDone(board, task.blockedBy) ? 'ready' : 'pending';
      task.updatedAt = now;
      board.history.push({ at: now, taskId, action: 'release', actor: { sessionId: actor.sessionId }, detail: { attempts: task.attempts ?? 0 } });
      refreshReady(board);
      return finish({ task: compactTask(task) }, {}, 'release', { taskId });
    }
    throw err('INVALID_ARGUMENT', `materials_task 未知 action：${String(action)}`);
  }, { purpose: 'task', clock, ...(opts.lockOptions ?? {}) });
}

export default taskAction;
