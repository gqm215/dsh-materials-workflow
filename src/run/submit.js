/**
 * Stage submission (spec §4.4.1, §6.1.1 T2/T3/T4/T5/T9/T10, §6.4.2).
 *
 * Two-phase checks:
 *   Phase 0 (lock): recover, role/CAS/stage/idempotency/reconfirm guards
 *   Phase A (NO lock, slow): hash declared artifacts
 *   Phase B (lock, authoritative): recover, re-check CAS/stage, re-hash
 *     artifacts (ARTIFACT_CHANGED_DURING_SUBMIT on diff), evaluate checks
 *     (manifest-integrity implicit, fail-closed), commit failure or success,
 *     advance, materialize VT, (waived/policy) publish.
 *
 * STALE_STATE / STAGE_MISMATCH / NOT_RUN_OWNER / RECONFIRM_REQUIRED /
 * APPROVAL_REQUIRED throw with NO state side effects. Check failures (including
 * MANIFEST_TAMPERED) are recorded as a failed attempt: revision +1, attempts+1,
 * lastChecks/lastOutcome='failed', return `{ok:false, code, failedChecks}`.
 */

import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { hashFile, readJsonIfExists } from '../fsx.js';
import { withRunLock } from '../lock.js';
import { commit, readState } from '../journal.js';
import { MaterialsError } from '../errors.js';
import { nowIso } from '../time.js';
import { RUN_PATHS } from '../constants.js';
import { resolveWorkspace } from './paths.js';
import { loadRunForRead, resolveRunId, assertWritableRun } from './resolve.js';
import { recoverRunLocked } from './recover.js';
import { evidenceHooks } from './evidence-hooks.js';
import { currentStage, advanceState, hasHumanFinalGate } from './stage-plan.js';
import { assertActiveOwner, assertOwnerIdentity, assertLeaseOwned, assertStateForCommit, throwStale, throwStageMismatch, requireExpectedRevision } from './guards.js';
import { resolveDeclaredArtifacts, observeArtifacts, artifactDiff } from './artifacts.js';
import { evaluateChecks } from '../gates/evaluate.js';
import { buildStatusView } from './status.js';
import { applyPolicyApprovals } from './policy.js';
import {
  buildVerificationAggregate,
  writeVerificationAggregate,
  writeVerifyBriefings,
} from './verify.js';
import { materializeVerifyTasks, reopenVerifyTasks, readBoard, listVerifyTasks } from './board-lite.js';
import {
  publishCommit,
  commitApproveOnly,
  publishStageIndex,
  publishFailureResultChecks,
} from './publish.js';
import {
  checkIdempotency,
  idempotencySubjectDigest,
  makeIdempotencyRecord,
  finalizeIdempotency,
} from './idempotency.js';
import { recordCheckAttempts } from '../evidence/build.js';
import { deepClone, isPlainObject } from './util.js';
import { runRenderPhase0 } from './render-phase0.js';
import { afterExtractHook, isExtractStage } from './intake-pipeline.js';
import { assertSnapshotIntegrity } from './snapshot-integrity.js';

function argError(message, details) {
  return new MaterialsError('INVALID_ARGUMENT', { message, ...(details ? { details } : {}) });
}

async function loadCtx(workspace, runDir, fallbackRequirement = null, state = null) {
  if (state) await assertSnapshotIntegrity({ runDir, state });
  const [requirement, workflow, preset] = await Promise.all([
    readJsonIfExists(path.join(runDir, RUN_PATHS.requirementSnapshot)).catch(() => null),
    readJsonIfExists(path.join(runDir, RUN_PATHS.definitionSnapshot)).catch(() => null),
    readJsonIfExists(path.join(runDir, RUN_PATHS.presetSnapshot)).catch(() => null),
  ]);
  return { requirement: requirement ?? fallbackRequirement, workflow, preset };
}

function stageDefOf(workflow, stageId) {
  return (workflow?.stages ?? []).find((s) => s.id === stageId) ?? null;
}

function firstFailureCode(results) {
  const failed = results.filter((r) => !r.ok);
  const codes = failed.flatMap((r) => (Array.isArray(r.failures) && r.failures.length > 0 ? r.failures.map((f) => f.code).filter(Boolean) : [r.code ?? 'CHECK_FAILED']));
  // Prefer the most actionable gate code when several checks fail on the same missing/tampered artifact.
  for (const preferred of ['MANIFEST_TAMPERED', 'ARTIFACT_MISSING', 'ARTIFACT_EMPTY', 'CHECK_CONFIG_ERROR', 'VACUOUS_CHECK', 'CHECK_THREW']) {
    if (codes.includes(preferred)) return preferred;
  }
  for (const r of failed) {
    if (Array.isArray(r.failures) && r.failures.length > 0 && r.failures[0].code) return r.failures[0].code;
    if (r.code) return r.code;
  }
  return failed.length > 0 ? 'CHECK_FAILED' : null;
}

function submitText({ ok, stage, code, failedChecks, revision, view }) {
  if (ok) return `阶段 ${stage} 提交成功（revision=${revision}）；当前阶段 ${view.currentStage?.id ?? '（已完成）'}${view.next ? `；下一步 ${view.next.tool}` : ''}`;
  const lines = [`阶段 ${stage} 提交未通过（revision=${revision}，code=${code ?? 'CHECK_FAILED'}）：`];
  for (const c of (failedChecks ?? []).slice(0, 8)) lines.push(`- ${c.checkId} ${c.type}: ${c.detail ?? ''}`);
  if (view.next) lines.push(`下一步：${view.next.tool} ${JSON.stringify(view.next.args)}`);
  return lines.join('\n');
}

/** Publish retry path for `materials_submit({stage:'publish'})` (§5.9.2 T9/T10). */
async function performPublishRetry({ workspace, runDir, layout, actor, stage, expectedRevision, summary, requestId, clock, runId }) {
  return withRunLock(runDir, async (lease) => {
    const now = nowIso(clock);
    const ws = workspace;
    await assertLeaseOwned(lease);
    await recoverRunLocked({ workspace: ws, runDir, layout, clock });
    let state = await readState(runDir, { allowMissing: false });
    const ctx = await loadCtx(ws, runDir);
    const requirement = ctx.requirement;
    const workflow = ctx.workflow;
    const preset = ctx.preset;
    const stageDef = stageDefOf(workflow, stage);
    assertOwnerIdentity(state, actor);
    const subjectDigest = requestId ? idempotencySubjectDigest({ stage, artifacts: [], summary: summary.trim() }) : null;
    if (requestId) {
      const rec = await checkIdempotency(runDir, { requestId, kind: 'submit', stageId: stage, subjectDigest });
      if (rec) return { ...rec.result, replayed: true };
    }
    assertActiveOwner(state, actor);
    throwStale(state, expectedRevision);
    const cur = currentStage(state);
    if (!cur || cur.id !== stage) throwStageMismatch(state, stage);
    if (stageDef?.kind !== 'builtin-publish') throw new MaterialsError('INVALID_RUN_TRANSITION', { message: `阶段 ${stage} 不是 builtin-publish，不能走发布重试` });
    if (state.reconfirm) throw new MaterialsError('RECONFIRM_REQUIRED', { message: '存在待重确认变更：先 materials_approve(gate=change) 再提交' });
    const hooks = evidenceHooks({ workspace: ws, runDir, layout, requirement, clock });
    const approval = [...(state.approvalRecords ?? [])].reverse().find((r) => r && r.decision === 'approve' && (r.gate === 'final' || (r.confirms ?? []).includes('final'))) ?? null;
    const humanFinal = hasHumanFinalGate(workflow);
    const waived = !approval;
    if (!approval && humanFinal) {
      const failures = [{ code: 'APPROVAL_REQUIRED', message: '发布重试需要已记录的 final 批准（无人为批准不得发布）' }];
      await assertLeaseOwned(lease);
      const ao = await commitApproveOnly({ workspace: ws, runDir, layout, state, requirement, workflow, approvalRecord: null, existingApproval: null, code: 'APPROVAL_REQUIRED', failures, now, clock, requestId, subjectDigest, stageId: stage, result: { ok: false, stage: 'publish', runId, revision: state.revision + 1, code: 'APPROVAL_REQUIRED', replayed: false }, evidenceHooks: hooks });
      return finishPublishFailure({ ws, runDir, layout, requirement, workflow, preset, clock, now, state: ao.state, stage, runId, requestId, subjectDigest, code: 'APPROVAL_REQUIRED', failures });
    }
    await assertLeaseOwned(lease);
    const pub = await publishCommit({
      workspace: ws, runDir, layout, state, requirement, workflow, preset,
      approvalRecord: null, existingApproval: approval, waived,
      now, clock,
      lease,
      idempotency: requestId ? { requestId, kind: 'submit', stageId: stage, subjectDigest, result: { ok: true, stage: 'publish', runId, revision: state.revision + 1, replayed: false } } : null,
    });
    if (pub.ok) {
      const finalState = pub.state;
      const view = await buildStatusView({ workspace: ws, runDir, state: finalState, requirement, workflow, preset, layout, clock });
      const result = { ok: true, stage, runId, revision: finalState.revision, status: 'completed', deliverable: finalState.deliverable, outcome: finalState.outcome, view, next: view.next, replayed: false, text: `发布成功：deliverables/${runId}/${requirement.deliverable.file}（sha256 ${finalState.deliverable.sha256}）；revision=${finalState.revision}` };
      await finalizeIdempotency(runDir, { requestId, kind: 'submit', stageId: stage, subjectDigest, result, at: now });
      return result;
    }
    const code = pub.code ?? 'PUBLISH_FAILED';
    const failures = pub.failures ?? [{ code, message: code }];
    await assertLeaseOwned(lease);
    const ao = await commitApproveOnly({ workspace: ws, runDir, layout, state, requirement, workflow, approvalRecord: null, existingApproval: approval, code, failures, now, clock, requestId, subjectDigest, stageId: stage, result: { ok: false, stage: 'publish', runId, revision: state.revision + 1, code, replayed: false }, evidenceHooks: hooks });
    return finishPublishFailure({ ws, runDir, layout, requirement, workflow, preset, clock, now, state: ao.state, stage, runId, requestId, subjectDigest, code, failures });
  }, { purpose: 'submit-publish', clock });
}

async function finishPublishFailure({ ws, runDir, layout, requirement, workflow, preset, clock, now, state, stage, runId, requestId, subjectDigest, code, failures }) {
  const view = await buildStatusView({ workspace: ws, runDir, state, requirement, workflow, preset, layout, clock });
  const failedChecks = state.stages[state.currentStageIndex]?.lastChecks ?? publishFailureResultChecks({ code, failures, now });
  const result = { ok: false, stage, runId, code, failedChecks, checks: failedChecks, revision: state.revision, view, next: view.next, replayed: false, text: submitText({ ok: false, stage, code, failedChecks, revision: state.revision, view }) };
  await finalizeIdempotency(runDir, { requestId, kind: 'submit', stageId: stage, subjectDigest, result, at: now });
  return result;
}

/**
 * Submit the current work/render/verify/publish stage.
 * @param {string} workspace
 * @param {{run?:string, stage:string, expectedRevision:number, summary:string, requestId?:string}} args
 * @param {{sessionId:string, agentKind?:string, source?:string}} actor
 * @param {{clock?:()=>Date, lockOptions?:object}} opts
 */
export async function submitStage(workspace, args = {}, actor = {}, opts = {}) {
  const ws = resolveWorkspace(workspace);
  const clock = opts.clock;
  if (!actor || typeof actor.sessionId !== 'string' || actor.sessionId.length === 0) {
    throw new MaterialsError('ACTOR_UNAVAILABLE', { message: 'submitStage 需要宿主注入的 actor.sessionId' });
  }
  if (typeof args.stage !== 'string' || args.stage.length === 0) throw argError('materials_submit 需要 stage（当前阶段 id）');
  if (typeof args.summary !== 'string' || args.summary.trim().length === 0) throw argError('materials_submit 需要非空 summary');
  const expectedRevision = requireExpectedRevision(args.expectedRevision);
  const summary = args.summary.trim();
  const requestId = typeof args.requestId === 'string' && args.requestId.length > 0 ? args.requestId : null;
  const stage = args.stage;
  const runId = await resolveRunId(ws, args.run, actor, { allowOmit: true });
  const rec = await loadRunForRead(ws, runId, { validate: null });
  assertWritableRun(rec, runId);
  const runDir = rec.runDir;
  const layout = rec.layout;
  let requirement = rec.requirement;

  // ---------------- Phase 0: recover + guards (lock) ----------------
  const pre = await withRunLock(runDir, async (lease) => {
    await assertLeaseOwned(lease);
    const rr = await recoverRunLocked({ workspace: ws, runDir, layout, requirement, clock });
    let state = rr.state;
    const ctx = await loadCtx(ws, runDir, requirement, state);
    requirement = ctx.requirement;
    const workflow = ctx.workflow;
    const preset = ctx.preset;
    // Order: identity (verifier/non-owner) first, then requestId replay, then
    // active check. A request that already committed (e.g. the single
    // submit+auto-publish transaction that later crashed and rolled forward to
    // completed) must replay its stored result instead of failing RUN_NOT_ACTIVE.
    assertOwnerIdentity(state, actor);
    const stageDef = stageDefOf(workflow, stage);
    if (!stageDef) throw argError(`流程中没有阶段 ${stage}`, { stage, stages: (workflow?.stages ?? []).map((s) => s.id) });
    let subjectDigest = null;
    if (requestId) {
      const declared = resolveDeclaredArtifacts(stageDef, requirement).map((a) => a.path);
      subjectDigest = idempotencySubjectDigest({ stage, artifacts: declared, summary });
      const stored = await checkIdempotency(runDir, { requestId, kind: 'submit', stageId: stage, subjectDigest });
      if (stored) return { replayed: { ...stored.result, replayed: true } };
    }
    assertActiveOwner(state, actor);
    throwStale(state, expectedRevision);
    const cur = currentStage(state);
    if (!cur || cur.id !== stage) throwStageMismatch(state, stage);
    if (stageDef.kind === 'approval') throw new MaterialsError('APPROVAL_REQUIRED', { message: `阶段 ${stage} 是审批门（gate=${stageDef.gate}），只能用 materials_approve 推进；materials_submit 不能跳过审批` });
    if (stageDef.kind === 'builtin-intake') throw new MaterialsError('NOT_SUBMITTABLE', { message: 'intake 阶段由 start 完成，不可提交' });
    if (state.reconfirm) throw new MaterialsError('RECONFIRM_REQUIRED', { message: `存在待重确认变更（${state.reconfirm.reason}）：先 materials_approve(gate=change)；materials_submit 在确认前不推进`, details: { reconfirm: state.reconfirm } });
    if (stageDef.kind === 'builtin-publish') return { publish: true, state, workflow, preset, requirement, subjectDigest };
    return { state, workflow, preset, requirement, stageDef, subjectDigest, declared: resolveDeclaredArtifacts(stageDef, requirement) };
  }, { purpose: 'submit-pre', clock, ...(opts.lockOptions ?? {}) });
  if (pre.replayed) return pre.replayed;
  if (pre.publish) {
    return performPublishRetry({ workspace: ws, runDir, layout, actor, stage, expectedRevision, summary, requestId, clock, runId });
  }

  // ---------------- Render Phase 0 (NO lock, slow) ----------------
  // builtin-md / builtin-html: render draft + template snapshot → candidate,
  // sidecar, final traceability, engine final-map and render.json. Office and
  // latex-pdf are agent-authored and skipped here (never faked). A Phase 0
  // error is recorded as a failed check below instead of aborting silently.
  let renderError = null;
  if (pre.stageDef?.kind === 'render') {
    try {
      await runRenderPhase0({
        runDir,
        state: pre.state,
        stageDef: pre.stageDef,
        requirement: pre.requirement,
        workflow: pre.workflow,
        preset: pre.preset,
        clock,
        expectedRevision,
        expectedStage: stage,
      });
    } catch (err) {
      renderError = err;
    }
  }

  // ---------------- Phase A: hash declared artifacts (no lock) ----------------
  const obsA = await observeArtifacts(runDir, pre.declared);

  // ---------------- Phase B: authoritative evaluation + commit (lock) ----------------
  return withRunLock(runDir, async (lease) => {
    const now = nowIso(clock);
    await assertLeaseOwned(lease);
    const rr = await recoverRunLocked({ workspace: ws, runDir, layout, requirement, clock });
    let state = rr.state;
    const ctx = await loadCtx(ws, runDir, requirement, state);
    const reqNow = ctx.requirement;
    const workflow = ctx.workflow;
    const preset = ctx.preset;
    const stageDef = stageDefOf(workflow, stage);
    assertOwnerIdentity(state, actor);
    let subjectDigest = null;
    if (requestId) {
      subjectDigest = idempotencySubjectDigest({ stage, artifacts: pre.declared.map((a) => a.path), summary });
      const stored = await checkIdempotency(runDir, { requestId, kind: 'submit', stageId: stage, subjectDigest });
      if (stored) return { ...stored.result, replayed: true };
    }
    assertActiveOwner(state, actor);
    throwStale(state, expectedRevision);
    const cur = currentStage(state);
    if (!cur || cur.id !== stage) throwStageMismatch(state, stage);
    if (stageDef.kind === 'approval') throw new MaterialsError('APPROVAL_REQUIRED', { message: `阶段 ${stage} 是审批门（gate=${stageDef.gate}），只能用 materials_approve 推进` });
    if (stageDef.kind === 'builtin-intake') throw new MaterialsError('NOT_SUBMITTABLE', { message: 'intake 阶段由 start 完成，不可提交' });
    if (state.reconfirm) throw new MaterialsError('RECONFIRM_REQUIRED', { message: `存在待重确认变更（${state.reconfirm.reason}）：先 materials_approve(gate=change)`, details: { reconfirm: state.reconfirm } });
    if (stageDef.kind === 'builtin-publish') {
      // Only reachable if the stage changed without a revision change (should not happen); fail safely.
      throw new MaterialsError('STALE_STATE', { message: '阶段在提交期间变化为 publish，请重新 status 后重试', details: { expectedRevision, actualRevision: state.revision, currentStage: cur.id } });
    }
    const hooks = evidenceHooks({ workspace: ws, runDir, layout, requirement: reqNow, clock });
    const declaredNow = resolveDeclaredArtifacts(stageDef, reqNow);
    const obsB = await observeArtifacts(runDir, declaredNow);
    const diffs = artifactDiff(obsA.list, obsB.list);

    // Extract-stage hook: register agent/skill-written extraction dirs into the
    // index, then incrementally re-enumerate units (workflow.units) and persist
    // coverage/units/authority. Runs before the extract gates evaluate so
    // extraction-complete/integrity and the enumerated units are authoritative.
    let sideEffects = null;
    let hookError = null;
    if (stageDef.kind === 'work' && isExtractStage(workflow, stage)) {
      try {
        const hook = await afterExtractHook({ runDir, runId, workflow, requirement: reqNow, preset, now });
        if (hook.units && hook.units.changed) sideEffects = { coverageRevision: hook.units.coverageRevision };
      } catch (err) {
        hookError = err;
      }
    }

    // Evaluate all gates against the authoritative snapshot (manifest recomputed here).
    const evRes = await evaluateChecks({
      workspace: ws, runDir, state, stage: state.stages[state.currentStageIndex], stageDef,
      requirement: reqNow, workflow, preset, layout,
      artifacts: obsB.list, artifactObs: obsB.obs, clock,
    });
    let results = evRes.results;
    const syntheticFailure = (type, err, fallbackCode) => ({
      schemaVersion: 2,
      kind: 'materials-workflow/check',
      checkId: `VG-${stage.id}-${type}`,
      stageId: stage.id,
      type,
      ok: false,
      detail: err?.message ?? String(err),
      scope: { examined: 0, error: err?.message ?? String(err) },
      failures: [{ code: err?.code ?? fallbackCode, message: err?.message ?? String(err) }],
      provenance: 'engine-verified',
      at: now,
      durationMs: 0,
    });
    if (renderError) results = [...results, syntheticFailure('render-phase0', renderError, 'RENDER_FAILED')];
    if (hookError) results = [...results, syntheticFailure('extract-hook', hookError, 'EXTRACTION_HOOK_FAILED')];
    let artifactChanged = false;
    if (diffs.length > 0) {
      artifactChanged = true;
      results = [...results, {
        schemaVersion: 2,
        kind: 'materials-workflow/check',
        checkId: `VG-${stage.id}-${String(results.length + 1).padStart(2, '0')}`,
        stageId: stage.id,
        type: 'artifact-stability',
        ok: false,
        detail: `声明产物在锁外检查与锁内权威判定之间发生变化：${diffs.map((d) => d.path).join(', ')}`,
        scope: { examined: diffs.length, changed: diffs.map((d) => d.path) },
        failures: [{ code: 'ARTIFACT_CHANGED_DURING_SUBMIT', message: '声明产物在提交期间发生变化，请重新提交（需重新读取 revision）' }],
        provenance: 'engine-verified',
        at: now,
        durationMs: 0,
      }];
    }
    const failedChecks = results.filter((r) => !r.ok);
    const ok = failedChecks.length === 0;
    const nextState = deepClone(state);
    if (sideEffects?.coverageRevision !== null && sideEffects?.coverageRevision !== undefined) {
      nextState.dataRevisions = { ...nextState.dataRevisions, coverage: sideEffects.coverageRevision };
    }
    const stageRec = nextState.stages[nextState.currentStageIndex];
    stageRec.attempts += 1;
    stageRec.lastChecks = results;
    stageRec.lastSummary = summary;

    if (!ok) {
      // ---------------- failure attempt (revision +1, attempts+1) ----------------
      stageRec.lastOutcome = 'failed';
      const code = artifactChanged ? 'ARTIFACT_CHANGED_DURING_SUBMIT' : (firstFailureCode(results) ?? 'CHECK_FAILED');
      const events = [{ type: 'stage/failed', runId, revision: state.revision + 1, stageId: stage, code, failureCodes: failedChecks.flatMap((c) => (c.failures ?? []).map((f) => f.code ?? c.code ?? 'CHECK_FAILED')), summary }];
      if (stageDef.kind === 'verify') {
        // BL-2/BL-4: stale OR tampered reports (hash/verdict/session mismatch)
        // are never trusted again: reopen the affected VT (claim cleared, old
        // report archived, attempts kept) so the verifier must redo it.
        const REOPEN_CODES = new Set([
          'VERIFY_SUBJECT_STALE', 'VERIFY_REPORT_TAMPERED', 'VERIFY_SESSION_MISMATCH',
          'VERIFY_VERDICT_FAILED', 'VERIFY_OPEN_FINDING', 'VERIFY_FINDING_STATUS_INVALID', 'VERIFY_REPORT_INVALID',
        ]);
        // Report-fixable verification defects (rubric below threshold, key
        // claim not covered/confirmed, acceptance conflict, uncovered domain):
        // these failures often carry a claim/A# ref rather than a VT id. The
        // affected verifier report(s) must be reopenable, otherwise the run is
        // stuck forever at verify (VT done -> cannot claim -> same failure).
        const REPORT_FIXABLE = new Set([
          'VERIFY_REPORT_INVALID', 'VERIFY_KEY_CLAIM_UNCOVERED', 'VERIFY_KEY_CLAIM_NOT_CONFIRMED',
          'VERIFY_ACCEPTANCE_UNCOVERED', 'ACCEPTANCE_STATUS_CONFLICT', 'VERIFY_DOMAIN_UNCOVERED',
          'RUBRIC_MISSING', 'RUBRIC_NOT_PASSED', 'RUBRIC_SCORE_INVALID', 'RUBRIC_SCORE_MISSING',
          'RUBRIC_THRESHOLD_FAILED', 'RUBRIC_THRESHOLD_TAMPERED', 'RUBRIC_VERDICT_CONTRADICTION',
          'RUBRIC_WEIGHTED_MISMATCH', 'RUBRIC_WEIGHTED_MISSING',
        ]);
        const VT_ID = /^VT-\d+$/;
        const staleIds = [...new Set(results.flatMap((r) => (r.failures ?? []).filter((f) => REOPEN_CODES.has(f.code) && typeof f.ref === 'string' && VT_ID.test(f.ref)).map((f) => f.ref)))];
        const needsAllDoneVts = results.some((r) => (r.failures ?? []).some((f) => REPORT_FIXABLE.has(f.code)));
        let reopenIds = staleIds;
        if (needsAllDoneVts) {
          const boardNow = await readBoard(runDir, { runId: state.runId });
          const doneIds = listVerifyTasks(boardNow).filter((t) => t.status === 'done').map((t) => t.id);
          reopenIds = [...new Set([...reopenIds, ...doneIds])];
        }
        if (reopenIds.length > 0) {
          await assertLeaseOwned(lease);
          const reopened = await reopenVerifyTasks({ runDir, runId: state.runId, ids: reopenIds, now });
          if (reopened.changed) {
            nextState.dataRevisions.board = reopened.board.revision;
            events.push({ type: 'verify/reopened', runId, revision: state.revision + 1, taskIds: reopenIds, reason: needsAllDoneVts ? 'report-fixable' : 'subject-stale' });
          }
        }
      }
      nextState.revision = state.revision + 1;
      nextState.updatedAt = now;
      nextState.dataRevisions = { ...nextState.dataRevisions, evidence: (state.dataRevisions?.evidence ?? 0) + 1 };
      const idemRecord = requestId ? makeIdempotencyRecord({ requestId, kind: 'submit', stageId: stage, subjectDigest, result: { ok: false, stage, runId, code, revision: nextState.revision, replayed: false }, at: now }) : null;
      await assertLeaseOwned(lease);
      assertStateForCommit(nextState);
      const commitRes = await commit(runDir, {
        kind: 'stage', newState: nextState, events, clock,
        ...(idemRecord ? { idempotency: { record: idemRecord } } : {}),
        rebuildEvidence: hooks.rebuildEvidence,
        upsertIdempotency: hooks.upsertIdempotency,
      });
      try {
        await recordCheckAttempts(runDir, { stageId: stage, stageKind: stageDef.kind, attempt: stageRec.attempts, outcome: 'failed', summary, checks: results, at: now, txId: commitRes.txId });
      } catch { /* audit best-effort */ }
      const view = await buildStatusView({ workspace: ws, runDir, state: nextState, requirement: reqNow, workflow, preset, layout, clock });
      const result = { ok: false, stage, runId, code, failedChecks, checks: results, revision: nextState.revision, replayed: false, view, next: view.next, text: submitText({ ok: false, stage, code, failedChecks, revision: nextState.revision, view }) };
      await finalizeIdempotency(runDir, { requestId, kind: 'submit', stageId: stage, subjectDigest, result, at: now });
      return result;
    }

    // ---------------- success: record attempt + advance ----------------
    stageRec.lastOutcome = 'passed';
    const stateArtifacts = obsB.list.filter((a) => a.exists && a.isFile).map((a) => ({ path: a.path, bytes: a.bytes, sha256: a.sha256 }));
    const events = [{ type: 'stage/completed', runId, revision: state.revision + 1, stageId: stage, summary }];
    if (stageDef.kind === 'verify') {
      const board = await readBoard(runDir, { runId: state.runId });
      const aggregate = await buildVerificationAggregate({ runDir, state, workflow, requirement: reqNow, board, now });
      const written = await writeVerificationAggregate({ runDir, aggregate });
      stateArtifacts.push({ path: '40_verify/report.json', bytes: written.bytes, sha256: written.sha256 });
      events.push({ type: 'verification/completed', runId, revision: state.revision + 1, tasks: aggregate.report.tasks.map((t) => t.id), reportSha256: written.sha256 });
    }
    stageRec.artifacts = stateArtifacts;
    // Advance to the next stage, then auto-approve policy stages (§5.9.2).
    let working = advanceState(nextState, { now, workflow }).state;
    const policyRes = await applyPolicyApprovals({ state: working, workflow, preset, requirement: reqNow, runDir, layout, now });
    working = policyRes.state;
    if (policyRes.records.length > 0) {
      events.push({ type: 'approval/policy', runId, revision: state.revision + 1, records: policyRes.records.map((r) => ({ id: r.id, stageId: r.stageId, gate: r.gate, decision: r.decision })) });
    }
    // Entering verify: materialize VT tasks (idempotent) + briefings.
    let curAfter = currentStage(working);
    if (curAfter?.kind === 'verify') {
      const mat = await materializeVerifyTasks({ runDir, runId: state.runId, workflow, now });
      if (mat.changed) {
        working.dataRevisions.board = mat.board.revision;
        await writeVerifyBriefings({ runDir, state: working, workflow, requirement: reqNow, board: mat.board });
        events.push({ type: 'verify/materialized', runId, revision: state.revision + 1, taskIds: mat.added.map((t) => t.id) });
      } else {
        working.dataRevisions.board = mat.board.revision ?? working.dataRevisions.board;
      }
    }
    curAfter = currentStage(working);
    const autoPublish = curAfter?.kind === 'builtin-publish';
    if (autoPublish) {
      // BL-6: waived/none auto publish is ONE publishCommit carrying the submit
      // advance in `preparedState` → one newState / one journal / revision +1.
      // There is no "submit committed, publish pending" crash window, and a
      // requestId replay can never return a fake ok:true without publishing.
      const preparedState = deepClone(working);
      preparedState.revision = state.revision;
      preparedState.updatedAt = now;
      preparedState.dataRevisions = { ...working.dataRevisions };
      await assertLeaseOwned(lease);
      const pub = await publishCommit({
        workspace: ws, runDir, layout, state, requirement: reqNow, workflow, preset,
        approvalRecord: null, existingApproval: null, waived: true, now, clock,
        preparedState, lease, extraEvents: events,
        idempotency: requestId ? { requestId, kind: 'submit', stageId: stage, subjectDigest, result: { ok: true, stage, runId, revision: state.revision + 1, status: 'completed', replayed: false } } : null,
      });
      if (pub.ok) {
        const finalState = pub.state;
        try {
          await recordCheckAttempts(runDir, { stageId: stage, stageKind: stageDef.kind, attempt: stageRec.attempts, outcome: 'passed', summary, checks: results, at: now, txId: pub.txId });
        } catch { /* audit best-effort */ }
        const view = await buildStatusView({ workspace: ws, runDir, state: finalState, requirement: reqNow, workflow, preset, layout, clock });
        const result = {
          ok: true,
          stage,
          runId,
          revision: finalState.revision,
          status: 'completed',
          checks: results,
          publish: { ok: true, revision: finalState.revision, deliverable: finalState.deliverable, outcome: finalState.outcome, singleTransaction: true },
          replayed: false,
          view,
          next: view.next,
          text: `阶段 ${stage} 提交成功并已发布（免审批/自动流程，单一发布事务，revision=${finalState.revision}）：deliverables/${runId}/${reqNow.deliverable.file}；humanApproval=${finalState.outcome.humanApproval}；acceptanceMet=${finalState.outcome.acceptanceMet}`,
        };
        await finalizeIdempotency(runDir, { requestId, kind: 'submit', stageId: stage, subjectDigest, result, at: now });
        return result;
      }
      // Precondition/postcheck failure: record the submit advance + failed
      // publish attempt as ONE pending state (+1), active@publish. No approval
      // exists (waived/none), so retry is `submit(publish)`; recovery uses
      // 50_final/candidate/<file> sha as the expected published bytes.
      const code = pub.code ?? 'PUBLISH_FAILED';
      const failures = pub.failures ?? [{ code, message: code }];
      const pending = deepClone(working);
      const pubIdx = publishStageIndex(pending);
      const pubRec = pending.stages[pubIdx];
      pubRec.attempts = (pubRec.attempts ?? 0) + 1;
      pubRec.status = 'current';
      pubRec.startedAt = pubRec.startedAt ?? now;
      pubRec.completedAt = null;
      pubRec.lastOutcome = 'failed';
      pubRec.lastSummary = `publish failed: ${code}`;
      pubRec.lastChecks = publishFailureResultChecks({ code, failures, now });
      pending.status = 'active';
      pending.completedAt = null;
      pending.deliverable = null;
      pending.outcome = null;
      pending.currentStageIndex = pubIdx;
      pending.revision = state.revision + 1;
      pending.updatedAt = now;
      pending.dataRevisions = { ...state.dataRevisions, evidence: (state.dataRevisions?.evidence ?? 0) + 1 };
      const pendingEvents = [...events, { type: 'publish/failed', runId, revision: pending.revision, code, failures: failures.map((f) => ({ code: f.code, message: f.message })), pendingPublish: true }];
      const pendingIdem = requestId ? makeIdempotencyRecord({ requestId, kind: 'submit', stageId: stage, subjectDigest, result: { ok: false, stage, runId, revision: pending.revision, code, autoPublish: true, pendingPublish: true, replayed: false }, at: now }) : null;
      await assertLeaseOwned(lease);
      assertStateForCommit(pending);
      const pendingCommit = await commit(runDir, { kind: 'stage', newState: pending, events: pendingEvents, clock, ...(pendingIdem ? { idempotency: { record: pendingIdem } } : {}), rebuildEvidence: hooks.rebuildEvidence, upsertIdempotency: hooks.upsertIdempotency });
      try {
        await recordCheckAttempts(runDir, { stageId: stage, stageKind: stageDef.kind, attempt: stageRec.attempts, outcome: 'passed', summary, checks: results, at: now, txId: pendingCommit.txId });
        await recordCheckAttempts(runDir, { stageId: 'publish', stageKind: 'builtin-publish', attempt: pubRec.attempts, outcome: 'failed', summary: pubRec.lastSummary, checks: pubRec.lastChecks, at: now, txId: pendingCommit.txId });
      } catch { /* audit best-effort */ }
      const view = await buildStatusView({ workspace: ws, runDir, state: pending, requirement: reqNow, workflow, preset, layout, clock });
      const result = {
        ok: false,
        stage,
        runId,
        code,
        failedChecks: pubRec.lastChecks,
        checks: results,
        revision: pending.revision,
        status: 'active',
        autoPublish: true,
        pendingPublish: true,
        publish: { ok: false, code, failures, revision: pending.revision },
        replayed: false,
        view,
        next: view.next,
        text: `阶段 ${stage} 已提交，但自动发布前置失败（${code}）；run 保持 active@publish（revision=${pending.revision}）；修复后 materials_submit({stage:'publish', expectedRevision:${pending.revision}}) 重试（免审批流程）`,
      };
      await finalizeIdempotency(runDir, { requestId, kind: 'submit', stageId: stage, subjectDigest, result, at: now });
      return result;
    }
    working.revision = state.revision + 1;
    working.updatedAt = now;
    working.dataRevisions = { ...working.dataRevisions, evidence: (state.dataRevisions?.evidence ?? 0) + 1 };
    const idemRecord = requestId ? makeIdempotencyRecord({ requestId, kind: 'submit', stageId: stage, subjectDigest, result: { ok: true, stage, runId, revision: working.revision, replayed: false, autoPublish: false }, at: now }) : null;
    await assertLeaseOwned(lease);
    assertStateForCommit(working);
    const commitRes = await commit(runDir, {
      kind: 'stage', newState: working, events, clock,
      ...(idemRecord ? { idempotency: { record: idemRecord } } : {}),
      rebuildEvidence: hooks.rebuildEvidence,
      upsertIdempotency: hooks.upsertIdempotency,
    });
    try {
      await recordCheckAttempts(runDir, { stageId: stage, stageKind: stageDef.kind, attempt: stageRec.attempts, outcome: 'passed', summary, checks: results, at: now, txId: commitRes.txId });
    } catch { /* audit best-effort */ }
    const finalState = working;
    const publishOutcome = null;
    const view = await buildStatusView({ workspace: ws, runDir, state: finalState, requirement: reqNow, workflow, preset, layout, clock });
    const okFinal = !publishOutcome || publishOutcome.ok;
    const result = {
      ok: okFinal,
      stage,
      runId,
      revision: finalState.revision,
      status: finalState.status,
      checks: results,
      ...(publishOutcome && !publishOutcome.ok ? { code: publishOutcome.code, failedChecks: publishOutcome.failedChecks } : {}),
      ...(autoPublish ? { publish: publishOutcome } : {}),
      replayed: false,
      view,
      next: view.next,
      text: okFinal
        ? `阶段 ${stage} 提交成功（revision=${finalState.revision}）；${finalState.status === 'completed' ? `已完成并发布：deliverables/${runId}/${reqNow.deliverable.file}` : `当前阶段 ${view.currentStage?.id}${view.next ? `；下一步 ${view.next.tool}` : ''}`}`
        : `阶段 ${stage} 已提交，但发布失败（code=${publishOutcome.code}，revision=${finalState.revision}）；批准保留，可修复后 materials_submit(stage:'publish') 重试`,
    };
    await finalizeIdempotency(runDir, { requestId, kind: 'submit', stageId: stage, subjectDigest, result, at: now });
    return result;
  }, { purpose: 'submit', clock, ...(opts.lockOptions ?? {}) });
}

export { publishStageIndex, hashFile };
