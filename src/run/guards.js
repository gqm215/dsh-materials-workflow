/**
 * Shared role/CAS guards for the control plane.
 */

import { staleState, stageMismatch, MaterialsError } from '../errors.js';
import { formatApprovalId } from '../ids.js';
import { currentStage } from './stage-plan.js';
import { assertValidState } from '../schema/state.js';

/**
 * NB-R11: every control-plane commit validates the new v2 state BEFORE it is
 * written. A state violating confirmations/approval/outcome consistency (or
 * schema shape) is never persisted; the write fails with STATE_INVALID.
 */
export function assertStateForCommit(state) {
  assertValidState(state, {
    mode: 'write',
    errorFactory: (message, details) => new MaterialsError('STATE_INVALID', {
      message: `拒绝提交非法运行状态（未写入）：${message}`,
      details,
    }),
  });
  return state;
}

/**
 * Assert lock ownership immediately before committing/writing (BL-2/BL-3).
 * The heartbeat timer can only notice lock loss after the fact; callers pass
 * their lease and fail with LOCK_LOST before any commit point if lost.
 */
export async function assertLeaseOwned(lease) {
  if (!lease) return;
  if (typeof lease.assertOwned === 'function') {
    await lease.assertOwned();
    return;
  }
  if (lease.lost === true) {
    throw new MaterialsError('LOCK_LOST', { message: '运行锁已丢失（lease.lost=true）；拒绝在失效锁下写入/提交', details: { lockPath: lease.lockDir ?? null, reason: lease.lostReason ?? 'lost' } });
  }
}

/** Identity checks without the run-status check: verifier sessions rejected first, then non-owner. */
export function assertOwnerIdentity(state, actor) {
  if (!actor || typeof actor.sessionId !== 'string' || actor.sessionId.length === 0) {
    throw new MaterialsError('ACTOR_UNAVAILABLE', { message: '需要宿主注入的 actor.sessionId' });
  }
  if ((state.actors?.verifierSessionIds ?? []).includes(actor.sessionId)) {
    throw new MaterialsError('VERIFIER_IS_PRODUCER', {
      message: `会话 ${actor.sessionId} 已作为验证者加入 verifierSessionIds，不得再执行生产面写操作`,
      details: { sessionId: actor.sessionId },
    });
  }
  if (state.ownerSessionId !== actor.sessionId) {
    throw new MaterialsError('NOT_RUN_OWNER', {
      message: `只有 owner 会话可执行该写操作（owner=${state.ownerSessionId}，调用者=${actor.sessionId}）；如 owner 已离开请用 materials_resume 单次交接`,
      details: { ownerSessionId: state.ownerSessionId, sessionId: actor.sessionId },
    });
  }
}

/** Write actions: verifier sessions are rejected first, then non-owner, then inactive. */
export function assertActiveOwner(state, actor) {
  assertOwnerIdentity(state, actor);
  if (state.status !== 'active') {
    throw new MaterialsError('RUN_NOT_ACTIVE', { message: `run 状态为 ${state.status}，仅 active 可写` });
  }
}

/** CAS failure: STALE_STATE with the required details; no side effects. */
export function throwStale(state, expectedRevision) {
  if (state.revision === expectedRevision) return;
  const cur = currentStage(state);
  throw staleState({
    expectedRevision,
    actualRevision: state.revision,
    currentRevision: state.revision,
    currentStage: cur ? cur.id : null,
    currentStageKind: cur ? cur.kind : null,
  });
}

/** Stage mismatch: STAGE_MISMATCH with expected/actual; no side effects. */
export function throwStageMismatch(state, stage) {
  const cur = currentStage(state);
  if (cur && cur.id === stage) return;
  throw stageMismatch({
    expected: stage,
    actual: cur ? cur.id : null,
    currentStage: cur ? cur.id : null,
    currentRevision: state.revision,
  });
}

/** Next immutable approval id: APR-0001, APR-0002, … (never reused). */
export function nextApprovalId(state) {
  let max = 0;
  for (const r of state.approvalRecords ?? []) {
    const m = /^APR-(\d+)$/.exec(r?.id ?? '');
    if (m) max = Math.max(max, Number(m[1]));
  }
  return formatApprovalId(max + 1);
}

export function requireExpectedRevision(value) {
  if (!Number.isInteger(value) || value < 1) {
    throw new MaterialsError('INVALID_ARGUMENT', { message: `expectedRevision 必须是 >=1 的整数（收到 ${JSON.stringify(value)}）` });
  }
  return value;
}
