/**
 * Single ownership hand-off (spec §6.1.5, T14).
 *
 * `materials_resume({run, expectedRevision?}, actor)`:
 *   - run required; owner calling => idempotent brief (no change, no revision)
 *   - completed/cancelled => read-only brief (no owner change)
 *   - non-owner who is not in producers∪verifiers AND the run never had a
 *     resume => owner := actor, ownershipHistory += {from,to,at,via:'resume'},
 *     revision +1, event run/ownership-transferred
 *   - old owner / producers / verifiers => RESUME_NOT_ALLOWED
 *   - second hand-off (any session that is not the current owner) => RESUME_NOT_ALLOWED
 */

import path from 'node:path';
import { readJsonIfExists } from '../fsx.js';
import { withRunLock } from '../lock.js';
import { commit, readState } from '../journal.js';
import { MaterialsError } from '../errors.js';
import { nowIso } from '../time.js';
import { RUN_PATHS } from '../constants.js';
import { resolveWorkspace } from './paths.js';
import { loadRunForRead, assertWritableRun } from './resolve.js';
import { recoverRunLocked } from './recover.js';
import { assertSnapshotIntegrity } from './snapshot-integrity.js';
import { evidenceHooks } from './evidence-hooks.js';
import { assertLeaseOwned, assertStateForCommit, throwStale } from './guards.js';
import { buildStatusView } from './status.js';
import { deepClone } from './util.js';

/**
 * @param {string} workspace
 * @param {{run:string, expectedRevision?:number}} args
 * @param {{sessionId:string, agentKind?:string}} actor
 */
export async function resumeRun(workspace, args = {}, actor = {}, opts = {}) {
  const ws = resolveWorkspace(workspace);
  const clock = opts.clock;
  if (!actor || typeof actor.sessionId !== 'string' || actor.sessionId.length === 0) {
    throw new MaterialsError('ACTOR_UNAVAILABLE', { message: 'resumeRun 需要宿主注入的 actor.sessionId' });
  }
  if (typeof args.run !== 'string' || args.run.length === 0) {
    throw new MaterialsError('RUN_REQUIRED', { message: 'materials_resume 必须显式提供 run（runId）' });
  }
  if (args.expectedRevision !== undefined && args.expectedRevision !== null) {
    if (!Number.isInteger(args.expectedRevision) || args.expectedRevision < 1) {
      throw new MaterialsError('INVALID_ARGUMENT', { message: `expectedRevision 必须是 >=1 的整数（收到 ${JSON.stringify(args.expectedRevision)}）` });
    }
  }
  const rec = await loadRunForRead(ws, args.run, { validate: null });
  assertWritableRun(rec, rec.runId);
  const runDir = rec.runDir;
  const layout = rec.layout;

  return withRunLock(runDir, async (lease) => {
    const now = nowIso(clock);
    await assertLeaseOwned(lease);
    await recoverRunLocked({ workspace: ws, runDir, layout, requirement: rec.requirement, clock });
    const state = await readState(runDir, { allowMissing: false });
    await assertSnapshotIntegrity({ runDir, state });
    const requirement = await readJsonIfExists(path.join(runDir, RUN_PATHS.requirementSnapshot)).catch(() => null);
    const workflow = await readJsonIfExists(path.join(runDir, RUN_PATHS.definitionSnapshot)).catch(() => null);
    const preset = await readJsonIfExists(path.join(runDir, RUN_PATHS.presetSnapshot)).catch(() => null);
    const buildView = (st) => buildStatusView({ workspace: ws, runDir, state: st, requirement, workflow, preset, layout, clock });
    const makeBrief = (st, view, extra = {}) => ({
      ok: true,
      runId: st.runId,
      revision: st.revision,
      status: st.status,
      derivedState: view.derivedState,
      ownerSessionId: st.ownerSessionId,
      currentStage: view.currentStage,
      lastFailure: view.lastFailure,
      reconfirm: view.reconfirm,
      pendingTasks: view.boardSummary?.byStatus ?? {},
      verification: view.verification,
      gaps: view.gaps,
      next: view.next,
      nextActions: view.nextActions,
      view,
      ...extra,
    });

    if (state.status !== 'active') {
      const view = await buildView(state);
      return makeBrief(state, view, { readOnly: true, replayed: false, changed: false, text: `run 状态为 ${state.status}：仅返回只读简报，不改变 owner（owner=${state.ownerSessionId}）` });
    }
    // Explicit expectedRevision is optional for resume; when given it must match.
    if (args.expectedRevision !== undefined && args.expectedRevision !== null && args.expectedRevision !== state.revision) {
      throwStale(state, args.expectedRevision);
    }
    const owner = state.ownerSessionId;
    if (actor.sessionId === owner) {
      const view = await buildView(state);
      return makeBrief(state, view, { owner: true, replayed: true, changed: false, text: `owner ${owner} 调用 materials_resume：幂等返回简报（owner/revision 未变，revision=${state.revision}）` });
    }
    const history = state.ownershipHistory ?? [];
    if (history.some((h) => h?.via === 'resume')) {
      throw new MaterialsError('RESUME_NOT_ALLOWED', {
        message: `该 run 已发生过一次所有权交接（owner=${owner}）：v0.2 不提供第二次接管；旧 owner 永久只读，请由当前 owner 继续或新 req-id 重跑`,
        details: { runId: state.runId, ownerSessionId: owner, sessionId: actor.sessionId },
      });
    }
    const producers = state.actors?.producerSessionIds ?? [];
    const verifiers = state.actors?.verifierSessionIds ?? [];
    if (producers.includes(actor.sessionId) || verifiers.includes(actor.sessionId)) {
      throw new MaterialsError('RESUME_NOT_ALLOWED', {
        message: `会话 ${actor.sessionId} 已是该 run 的 producer/verifier，不得接管 owner`,
        details: { runId: state.runId, inProducers: producers.includes(actor.sessionId), inVerifiers: verifiers.includes(actor.sessionId) },
      });
    }
    // Hand-off.
    const previousOwner = owner;
    const next = deepClone(state);
    next.ownerSessionId = actor.sessionId;
    next.ownershipHistory.push({ sessionId: actor.sessionId, from: previousOwner, to: actor.sessionId, at: now, via: 'resume' });
    if (!next.actors.producerSessionIds.includes(actor.sessionId)) next.actors.producerSessionIds.push(actor.sessionId);
    next.revision = state.revision + 1;
    next.updatedAt = now;
    next.dataRevisions = { ...state.dataRevisions, evidence: (state.dataRevisions?.evidence ?? 0) + 1 };
    const events = [{ type: 'run/ownership-transferred', runId: state.runId, revision: next.revision, from: previousOwner, to: actor.sessionId, at: now }];
    const hooks = evidenceHooks({ workspace: ws, runDir, layout, requirement, clock });
    await assertLeaseOwned(lease);
    assertStateForCommit(next);
    await commit(runDir, { kind: 'resume', newState: next, events, clock, rebuildEvidence: hooks.rebuildEvidence, upsertIdempotency: hooks.upsertIdempotency });
    const view = await buildView(next);
    return makeBrief(next, view, {
      owner: true,
      replayed: false,
      changed: true,
      previousOwnerSessionId: previousOwner,
      revision: next.revision,
      text: `所有权已单次交接：${previousOwner} → ${actor.sessionId}（revision=${next.revision}）；旧 owner 永久只读；继续当前阶段 ${view.currentStage?.id ?? '?'}${view.next ? `；下一步 ${view.next.tool}` : ''}`,
    });
  }, { purpose: 'resume', clock, ...(opts.lockOptions ?? {}) });
}
