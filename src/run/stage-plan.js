/**
 * Effective stage sequence helpers and the advance/enter/reopen algorithms
 * (spec §6.1.2, §6.1.4). Pure state transforms; board/VT side effects are
 * applied by the callers under the run lock.
 */

import { MaterialsError } from '../errors.js';
import { deepClone } from './util.js';

export function stageIndexById(stages, stageId) {
  return (stages ?? []).findIndex((s) => s.id === stageId);
}

export function currentStage(state) {
  if (!state || !Array.isArray(state.stages)) return null;
  return state.stages[state.currentStageIndex] ?? null;
}

export function hasHumanFinalGate(workflow) {
  return (workflow?.stages ?? []).some((s) => s.kind === 'approval' && s.gate === 'final' && (s.policy ?? 'human') === 'human');
}

/** The approval stage that currently waits for a human (if any). */
export function humanFinalStage(workflow) {
  return (workflow?.stages ?? []).find((s) => s.kind === 'approval' && s.gate === 'final' && (s.policy ?? 'human') === 'human') ?? null;
}

export function approvalStages(workflow) {
  return (workflow?.stages ?? []).filter((s) => s.kind === 'approval');
}

/**
 * Resolve `onReject` for an approval stage definition. `stay` is the default
 * for requirement/custom; final/plan default to reopening their respective
 * source stage when the definition omits it (definitions validate this).
 */
export function resolveOnReject(stageDef) {
  const raw = stageDef?.onReject;
  if (raw && raw.action === 'reopen') return { action: 'reopen', stage: raw.stage ?? null };
  return { action: 'stay', stage: null };
}

/**
 * Mark the current stage done and enter the next stage (T2/T4/T6).
 * Returns `{state, entered, nextStageDef}`; `entered` is the next stage's kind
 * so callers can materialize verify tasks / hand off to publish.
 * @param {object} state
 * @param {{now:string, workflow?:object}} opts
 */
export function advanceState(state, { now, workflow = null }) {
  const next = deepClone(state);
  const idx = next.currentStageIndex;
  const stages = next.stages;
  if (idx < 0 || idx >= stages.length) throw new MaterialsError('INVALID_RUN_TRANSITION', { message: '当前没有可推进的阶段' });
  const cur = stages[idx];
  if (cur.status !== 'current') throw new MaterialsError('INVALID_RUN_TRANSITION', { message: `阶段 ${cur.id} 不是 current，不能推进` });
  cur.status = 'done';
  cur.completedAt = now;
  if (idx >= stages.length - 1) {
    // Definition validation guarantees builtin-publish is last and cannot be
    // finalized by advance (publish has its own transaction).
    throw new MaterialsError('DEF_INVALID_SEQUENCE', { message: `阶段 ${cur.id} 是最后一个阶段，不能由 advance 推进；发布必须走 publishCommit` });
  }
  next.currentStageIndex = idx + 1;
  const nxt = stages[idx + 1];
  nxt.status = 'current';
  nxt.completedAt = null;
  nxt.startedAt = nxt.startedAt ?? now;
  next.updatedAt = now;
  return { state: next, entered: nxt.kind, nextStageId: nxt.id, nextStageDef: workflow ? (workflow.stages ?? []).find((s) => s.id === nxt.id) ?? null : null };
}

/**
 * Human reject reopen algorithm (T7, §6.1.2): reset target..last to pending
 * (clear artifacts/checks/summary/outcome; keep attempts/startedAt history),
 * make target current, invalidate confirmations, clear reconfirm. Never
 * deletes 50_final files or approval records.
 */
export function reopenState(state, targetIdx, { now, workflow = null } = {}) {
  if (!Number.isInteger(targetIdx) || targetIdx < 1 || targetIdx >= state.stages.length) {
    throw new MaterialsError('INVALID_RUN_TRANSITION', { message: `reopen 目标阶段索引非法：${String(targetIdx)}` });
  }
  const next = deepClone(state);
  const stages = next.stages;
  for (let j = targetIdx; j < stages.length; j += 1) {
    const s = stages[j];
    s.status = 'pending';
    s.artifacts = [];
    s.lastChecks = [];
    s.lastSummary = null;
    s.lastOutcome = null;
    s.completedAt = null;
    // attempts + startedAt are history; target gets a fresh startedAt below.
  }
  next.currentStageIndex = targetIdx;
  stages[targetIdx].status = 'current';
  stages[targetIdx].startedAt = now;
  const stageId = (id) => stageIndexById(stages, id);
  const planIdx = workflow ? stageIndexById(workflow.stages ?? [], (workflow.stages ?? []).find((s) => s.kind === 'approval' && s.gate === 'plan')?.id ?? '') : -1;
  const reqIdx = workflow ? stageIndexById(workflow.stages ?? [], (workflow.stages ?? []).find((s) => s.kind === 'approval' && s.gate === 'requirement')?.id ?? '') : -1;
  const verifyIdx = workflow ? stageIndexById(workflow.stages ?? [], (workflow.stages ?? []).find((s) => s.kind === 'verify')?.id ?? '') : -1;
  // final confirmation always invalidated by a reopen; plan/requirement only
  // when the reopened target is at or before their gate.
  next.confirmations.final = { status: 'invalidated' };
  if (planIdx === -1 || targetIdx <= planIdx) next.confirmations.plan = { status: 'invalidated' };
  if (reqIdx === -1 || targetIdx <= reqIdx) next.confirmations.requirement = { status: 'invalidated' };
  next.reconfirm = null;
  next.updatedAt = now;
  return {
    state: next,
    targetIdx,
    targetStageId: stages[targetIdx].id,
    invalidated: { final: true, plan: targetIdx <= planIdx || planIdx === -1, requirement: targetIdx <= reqIdx || reqIdx === -1 },
    reopenedStages: stages.slice(targetIdx).map((s) => s.id),
    verifyReopen: verifyIdx !== -1 && targetIdx <= verifyIdx,
  };
}

/** Convert a `reopen` target stage id into its index (throws if unknown). */
export function reopenTargetIndex(state, stageId) {
  if (typeof stageId !== 'string' || stageId.length === 0) {
    throw new MaterialsError('DEF_INVALID_SEQUENCE', { message: 'onReject.reopen 未声明目标阶段' });
  }
  const idx = stageIndexById(state.stages, stageId);
  if (idx <= 0) throw new MaterialsError('DEF_INVALID_SEQUENCE', { message: `onReject.reopen 目标阶段非法：${stageId}` });
  return idx;
}

/**
 * Recompute `pending ↔ ready` for producer tasks after a task state change
 * (board protocol; used by verify-lite and tests). VT tasks are untouched.
 */
export function recomputeReady(tasks) {
  const done = new Set((tasks ?? []).filter((t) => t.status === 'done').map((t) => t.id));
  for (const t of tasks ?? []) {
    if (t.kind === 'verify') continue;
    if (t.status === 'pending' || t.status === 'ready') {
      const blocked = (t.blockedBy ?? []).some((id) => !done.has(id));
      t.status = blocked ? 'pending' : 'ready';
    }
  }
  return tasks;
}
