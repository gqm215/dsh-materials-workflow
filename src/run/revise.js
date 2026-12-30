/**
 * Requirement revision (spec §4.5, §5.9.3, §6.1.1 T13): owner-only, CAS,
 * allowed fields only, no new sources, directories immutable; old snapshot kept
 * at `.workflow/requirement.v<old>.json`; critical changes after the
 * requirement was confirmed invalidate confirmations and set `reconfirm`
 * (affects requirement+plan) unless `workflow.reconfirm === 'never'`.
 */

import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { hashText, jsonText, readJsonIfExists, writeFileAtomic } from '../fsx.js';
import { withRunLock } from '../lock.js';
import { commit, readState } from '../journal.js';
import { MaterialsError } from '../errors.js';
import { nowIso } from '../time.js';
import { RUN_PATHS } from '../constants.js';
import { resolveWorkspace } from './paths.js';
import { loadRunForRead, resolveRunId, assertWritableRun } from './resolve.js';
import { recoverRunLocked } from './recover.js';
import { assertSnapshotIntegrity } from './snapshot-integrity.js';
import { evidenceHooks } from './evidence-hooks.js';
import { currentStage } from './stage-plan.js';
import { listVerifyTasks, readBoard, reopenVerifyTasks } from './board-lite.js';
import { assertActiveOwner, assertLeaseOwned, assertStateForCommit, throwStale, requireExpectedRevision } from './guards.js';
import {
  REVISABLE_TOP_FIELDS,
  CRITICAL_REVISION_FIELDS,
  materializeRequirement,
  renderRequirementCard,
} from './requirement.js';
import { buildStatusView } from './status.js';
import {
  checkIdempotency,
  idempotencySubjectDigest,
  makeIdempotencyRecord,
  finalizeIdempotency,
} from './idempotency.js';
import { applyPatch, canonicalJson, deepClone, getPath, hashCanonical, isPlainObject } from './util.js';

const DELIVERABLE_PATCH_KEYS = Object.freeze(['format', 'file', 'structure', 'structureSource', 'citationPolicy', 'minChars', 'minBytes']);
const IMMUTABLE_KEYS = Object.freeze(['id', 'workflow', 'preset', 'directories', 'schemaVersion', 'kind', 'revision', 'createdAt', 'updatedAt', 'provenance', 'assumptions']);

function argError(message, details) {
  return new MaterialsError('INVALID_ARGUMENT', { message, ...(details ? { details } : {}) });
}

function validateChangesShape(changes) {
  if (!isPlainObject(changes) || Object.keys(changes).length === 0) throw argError('materials_revise 需要非空 changes 对象');
  for (const key of Object.keys(changes)) {
    if (IMMUTABLE_KEYS.includes(key)) {
      throw argError(`字段 ${key} 不可经 materials_revise 修改（id/workflow/preset/directories 等不可改；新来源/新目录请新 run）`, { field: key });
    }
    if (!REVISABLE_TOP_FIELDS.includes(key)) throw argError(`未知或不可修订的字段：${key}（允许：${REVISABLE_TOP_FIELDS.join(', ')}）`, { field: key });
  }
  if (changes.deliverable !== undefined) {
    if (!isPlainObject(changes.deliverable)) throw argError('changes.deliverable 必须是对象');
    for (const key of Object.keys(changes.deliverable)) {
      if (!DELIVERABLE_PATCH_KEYS.includes(key)) throw argError(`changes.deliverable 不允许字段：${key}（允许：${DELIVERABLE_PATCH_KEYS.join(', ')}）`, { field: `deliverable.${key}` });
    }
  }
  if (changes.sources !== undefined) {
    if (!isPlainObject(changes.sources) && !Array.isArray(changes.sources)) throw argError('changes.sources 必须是 {dirs,...} 对象或目录数组');
  }
}

/** Requirement edits may not add new source dirs (sources are frozen at start). */
function validateSourceNarrowing(oldSources, nextSources) {
  const oldDirs = new Set(oldSources?.dirs ?? []);
  const nextDirs = nextSources?.dirs ?? [];
  if (!Array.isArray(nextDirs) || nextDirs.length === 0) throw argError('修订后的 sources.dirs 不能为空');
  for (const dir of nextDirs) {
    if (!oldDirs.has(dir)) {
      throw argError(`修订不得加入新来源目录：${dir}（来源清单已在启动时冻结；新来源请用新 run）`, { added: dir, allowed: [...oldDirs] });
    }
  }
  if (nextDirs.length > oldDirs.size) throw argError('修订不得加入新来源');
  // NB-R13: include/exclude filters may only NARROW the frozen source set.
  //   - include: adding a pattern (or removing the list) widens → reject.
  //     (Removing a pattern narrows → allowed; a wholly different pattern is
  //     treated as widening because it can match previously-excluded files.)
  //   - exclude: removing a pattern (or emptying the list) widens → reject;
  //     adding patterns narrows → allowed.
  const oldInclude = Array.isArray(oldSources?.include) && oldSources.include.length > 0 ? oldSources.include : null;
  const nextInclude = Array.isArray(nextSources?.include) && nextSources.include.length > 0 ? nextSources.include : null;
  if (oldInclude) {
    if (!nextInclude) throw argError('修订不得删除 sources.include（会扩大来源范围；来源范围在启动时冻结）');
    for (const pattern of nextInclude) {
      if (!oldInclude.includes(pattern)) {
        throw argError(`修订不得在 sources.include 中加入新匹配模式：${String(pattern)}（会扩大来源范围）`, { added: pattern, allowed: [...oldInclude] });
      }
    }
  }
  const oldExclude = Array.isArray(oldSources?.exclude) ? oldSources.exclude : [];
  const nextExclude = Array.isArray(nextSources?.exclude) ? nextSources.exclude : [];
  for (const pattern of oldExclude) {
    if (!nextExclude.includes(pattern)) {
      throw argError(`修订不得删除 sources.exclude 中的排除模式：${String(pattern)}（会扩大来源范围）`, { removed: pattern, required: [...oldExclude] });
    }
  }
}

/**
 * @param {string} workspace
 * @param {{run?:string, expectedRevision:number, changes:object, reason:string, requestId?:string}} args
 * @param {{sessionId:string, agentKind?:string}} actor
 */
export async function reviseRequirement(workspace, args = {}, actor = {}, opts = {}) {
  const ws = resolveWorkspace(workspace);
  const clock = opts.clock;
  if (!actor || typeof actor.sessionId !== 'string' || actor.sessionId.length === 0) {
    throw new MaterialsError('ACTOR_UNAVAILABLE', { message: 'reviseRequirement 需要宿主注入的 actor.sessionId' });
  }
  const expectedRevision = requireExpectedRevision(args.expectedRevision);
  if (typeof args.reason !== 'string' || args.reason.trim().length === 0) throw argError('materials_revise 需要非空 reason');
  const reason = args.reason.trim();
  const changes = args.changes;
  validateChangesShape(changes);
  const requestId = typeof args.requestId === 'string' && args.requestId.length > 0 ? args.requestId : null;
  const subjectDigest = idempotencySubjectDigest({ changes, reason });
  const runId = await resolveRunId(ws, args.run, actor, { allowOmit: true });
  const rec = await loadRunForRead(ws, runId, { validate: null });
  assertWritableRun(rec, runId);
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
    if (!requirement) throw new MaterialsError('RUN_UNREADABLE', { message: `run ${runId} 缺少需求快照，无法修订` });
    assertActiveOwner(state, actor);
    const cur = currentStage(state);
    const stageId = cur?.id ?? null;
    if (requestId) {
      const stored = await checkIdempotency(runDir, { requestId, kind: 'revise', stageId, subjectDigest });
      if (stored) return { ...stored.result, replayed: true };
    }
    throwStale(state, expectedRevision);
    const oldReq = requirement;
    // ---- apply the patch to a clone ----
    const candidate = deepClone(oldReq);
    for (const [key, value] of Object.entries(changes)) {
      if (key === 'deliverable') candidate.deliverable = applyPatch(oldReq.deliverable ?? {}, value);
      else if (key === 'parameters') candidate.parameters = { ...(oldReq.parameters ?? {}), ...(isPlainObject(value) ? value : {}) };
      else if (key === 'sources') candidate.sources = applyPatch(oldReq.sources ?? {}, isPlainObject(value) ? value : { dirs: value });
      else if (key === 'budget') candidate.budget = applyPatch(oldReq.budget ?? {}, value);
      else if (key === 'rules') candidate.rules = applyPatch(oldReq.rules ?? {}, value);
      else candidate[key] = deepClone(value);
    }
    validateSourceNarrowing(oldReq.sources, candidate.sources);
    // Re-validate + normalize through materializeRequirement (keeps id/workflow/preset).
    const nextReq = materializeRequirement({ workspace: ws, reqId: runId, requirement: candidate, workflow, preset, now });
    nextReq.id = oldReq.id;
    nextReq.workflow = oldReq.workflow;
    nextReq.preset = oldReq.preset;
    nextReq.directories = oldReq.directories;
    nextReq.createdAt = oldReq.createdAt;
    nextReq.updatedAt = now;
    nextReq.revision = (Number.isInteger(oldReq.revision) ? oldReq.revision : 1) + 1;
    nextReq.title = candidate.title ?? oldReq.title;
    nextReq.provenance = { ...(oldReq.provenance ?? {}), ...(candidate.provenance ?? {}), ...(changes.provenance ?? {}) };
    // ---- compute changed fields (critical vs non-critical) ----
    const changedFields = [];
    const criticalChanged = [];
    for (const field of CRITICAL_REVISION_FIELDS) {
      const before = getPath(oldReq, field);
      const after = getPath(nextReq, field);
      if (canonicalJson(before) !== canonicalJson(after)) {
        changedFields.push(field);
        criticalChanged.push(field);
      }
    }
    for (const field of ['mode', 'operations', 'acceptance', 'audience', 'language', 'depth', 'granularity', 'parameters', 'authority', 'budget', 'rules', 'sources', 'deliverable']) {
      const before = getPath(oldReq, field);
      const after = getPath(nextReq, field);
      if (canonicalJson(before) !== canonicalJson(after) && !changedFields.includes(field) && !criticalChanged.some((c) => c.startsWith(`${field}.`))) {
        changedFields.push(field);
      }
    }
    // NB-R3: once a final approval has been recorded (including the
    // approve-only@publish failure path), critical requirement fields may no
    // longer be revised: the recorded final approval binds the OLD bytes and
    // must never be reused for a changed deliverable. Non-critical edits stay
    // allowed (they do not change the approval subjects).
    const finalApprovals = (state.approvalRecords ?? []).filter((r) => r && r.decision === 'approve' && (r.gate === 'final' || (Array.isArray(r.confirms) && r.confirms.includes('final'))));
    if (finalApprovals.length > 0 && criticalChanged.length > 0) {
      throw new MaterialsError('INVALID_RUN_TRANSITION', {
        message: `最终批准已记录（${finalApprovals.map((r) => r.id).join(', ')}），关键字段不可再修订：${criticalChanged.join(', ')}；旧 final 批准不可复用于修订后的交付物（请人工驳回或新建 run）`,
        details: { criticalChanged, finalApprovalIds: finalApprovals.map((r) => r.id) },
      });
    }
    const reconfirmMode = workflow?.reconfirm ?? 'on-change';
    const wasConfirmed = ['confirmed', 'invalidated'].includes(oldReq.__confirmationStatus ?? '') || ['confirmed', 'invalidated'].includes(state.confirmations?.requirement?.status ?? '')
      || ['confirmed', 'invalidated'].includes(state.confirmations?.plan?.status ?? '') || ['confirmed', 'invalidated'].includes(state.confirmations?.final?.status ?? '');
    const reconfirmRequired = criticalChanged.length > 0 && wasConfirmed;
    const baseRevision = state.revision + 1;
    // BL-7/BL-4: a critical requirement revision while the run is already past
    // verify (e.g. waiting at final approval) invalidates the verification that
    // was bound to the OLD requirement (acceptance / deliverable path). Reopen
    // the VTs now (claim cleared, old report archived, attempts kept) so the
    // evidence rebuilt in this transaction never presents a stale done VT as
    // current. approve(change) then rolls the stage back to verify and the owner
    // re-dispatches verification; the old approval records stay immutable.
    const reopenEvents = [];
    let reopenedBoardRevision = null;
    const verifyDef = (workflow?.stages ?? []).find((s) => s && s.kind === 'verify');
    const verifyIdx = verifyDef ? state.stages.findIndex((s) => s.id === verifyDef.id) : -1;
    const pastVerify = verifyIdx !== -1 && state.currentStageIndex > verifyIdx;
    // When no reconfirm gate will be raised (reconfirm:'never', or nothing was
    // confirmed yet), nothing would later roll the stage back: re-enter verify
    // in this same transaction so the approval gate cannot reuse the old
    // verification. With a reconfirm pending, approve(change) performs the
    // rollback (NB-R1) after the human sees the change card.
    const rollbackToVerifyNow = criticalChanged.length > 0 && pastVerify && !(reconfirmRequired && reconfirmMode !== 'never');
    if (criticalChanged.length > 0 && pastVerify) {
      const boardNow = await readBoard(runDir, { runId });
      const vts = listVerifyTasks(boardNow);
      if (vts.length > 0) {
        await assertLeaseOwned(lease);
        const reopened = await reopenVerifyTasks({ runDir, runId, ids: vts.map((t) => t.id), now });
        if (reopened.changed) {
          reopenedBoardRevision = reopened.board.revision;
          reopenEvents.push({ type: 'verify/reopened', runId, revision: baseRevision, taskIds: vts.map((t) => t.id), reason: 'requirement-revised' });
        }
      }
    }
    const next = deepClone(state);
    if (rollbackToVerifyNow) {
      for (let j = verifyIdx; j < next.stages.length; j += 1) {
        const s = next.stages[j];
        s.status = 'pending';
        s.artifacts = [];
        s.lastChecks = [];
        s.lastSummary = null;
        s.lastOutcome = null;
        s.completedAt = null;
      }
      next.currentStageIndex = verifyIdx;
      next.stages[verifyIdx].status = 'current';
      next.stages[verifyIdx].startedAt = now;
      next.confirmations.final = { status: 'invalidated' };
      reopenEvents.push({ type: 'stage/reopened', runId, revision: baseRevision, stageId: verifyDef.id, reason: 'requirement-revised-reverify-required', fromStageIndex: state.currentStageIndex });
    }
    next.hashes = { ...state.hashes, requirement: hashText(jsonText(nextReq)) };
    if (criticalChanged.length > 0) {
      if (reconfirmMode !== 'never') {
        next.reconfirm = {
          required: true,
          reason: `需求关键字段修订：${criticalChanged.join(', ')}（${reason}）`,
          sinceRevision: baseRevision,
          changes: criticalChanged.map((f) => ({ kind: 'requirement', detail: `${f} 已修订`, at: now })),
          affects: ['requirement', 'plan'],
          createdAt: now,
        };
        for (const key of ['requirement', 'plan', 'final']) {
          if (['confirmed', 'waived'].includes(next.confirmations?.[key]?.status)) next.confirmations[key] = { status: 'invalidated' };
        }
      } else {
        // reconfirm:'never' — still invalidate stale confirmations and disclose.
        for (const key of ['requirement', 'plan', 'final']) {
          if (['confirmed', 'waived'].includes(next.confirmations?.[key]?.status)) next.confirmations[key] = { status: 'invalidated' };
        }
      }
    }
    const changeRecord = {
      at: now,
      kind: 'requirement',
      detail: `${criticalChanged.length > 0 ? `关键字段修订：${criticalChanged.join(', ')}` : `非关键字段修订：${changedFields.join(', ') || '（无字段变化）'}`}；原因：${reason}`,
      detectedBy: 'engine',
      reconfirmRequired: Boolean(reconfirmRequired && reconfirmMode !== 'never'),
      revision: baseRevision,
    };
    next.changeRecords.push(changeRecord);
    next.revision = baseRevision;
    next.updatedAt = now;
    next.dataRevisions = {
      ...state.dataRevisions,
      evidence: (state.dataRevisions?.evidence ?? 0) + 1,
      ...(reopenedBoardRevision !== null ? { board: reopenedBoardRevision } : {}),
    };
    // BL-7: evidence hooks must be built with the NEW requirement (candidate
    // path / deliverable.file etc. may have changed), not the pre-patch one.
    const hooks = evidenceHooks({ workspace: ws, runDir, layout, requirement: nextReq, clock });
    // ---- persist requirement files (old snapshot first; recovery reconciles windows) ----
    const oldText = oldReqText(await readFile(path.join(runDir, RUN_PATHS.requirementSnapshot), 'utf8'));
    await assertLeaseOwned(lease);
    await writeFileAtomic(path.join(runDir, '.workflow', `requirement.v${oldReq.revision ?? 1}.json`), oldText);
    const nextText = jsonText(nextReq);
    await writeFileAtomic(path.join(runDir, RUN_PATHS.requirementSnapshot), nextText);
    await writeFileAtomic(layout.requirementFile, nextText);
    // requirement card regenerated (new card append at the next gate; refresh the base card file)
    try {
      const cardFile = path.join(runDir, '00_intake', 'requirement-card.md');
      const oldCard = await readFile(cardFile, 'utf8').catch(() => '');
      const marker = `<!-- requirement revised v${nextReq.revision} at ${now} -->`;
      const card = `${renderRequirementCard(nextReq)}\n${marker}\n`;
      if (oldCard.trim().length > 0) await writeFileAtomic(cardFile, `${oldCard}\n\n---\n\n${card}`);
      else await writeFileAtomic(cardFile, card);
    } catch { /* card refresh is best effort; gate cards carry the authoritative content */ }
    const events = [{
      type: 'requirement/revised',
      runId,
      revision: baseRevision,
      fromRevision: oldReq.revision ?? 1,
      toRevision: nextReq.revision,
      changedFields,
      criticalChanged,
      reconfirmRequired: changeRecord.reconfirmRequired,
      reason,
    }];
    if (changeRecord.reconfirmRequired) events.push({ type: 'reconfirm/required', runId, revision: baseRevision, reason: next.reconfirm.reason, affects: next.reconfirm.affects, reconfirm: next.reconfirm });
    events.push(...reopenEvents);
    const idemRecord = requestId ? makeIdempotencyRecord({ requestId, kind: 'revise', stageId, subjectDigest, result: { ok: true, runId, revision: baseRevision, replayed: false }, at: now }) : null;
    await assertLeaseOwned(lease);
    assertStateForCommit(next);
    const commitRes = await commit(runDir, {
      kind: 'revise', newState: next, events, clock,
      ...(idemRecord ? { idempotency: { record: idemRecord } } : {}),
      rebuildEvidence: hooks.rebuildEvidence,
      upsertIdempotency: hooks.upsertIdempotency,
    });
    const view = await buildStatusView({ workspace: ws, runDir, state: next, requirement: nextReq, workflow, preset, layout, clock });
    const result = {
      ok: true,
      runId,
      revision: next.revision,
      requirementRevision: nextReq.revision,
      requirement: nextReq,
      changedFields,
      criticalChanged,
      reconfirm: next.reconfirm ?? null,
      reconfirmRequired: changeRecord.reconfirmRequired,
      changeRecord,
      replayed: false,
      view,
      next: view.next,
      text: `需求已修订到 requirement revision=${nextReq.revision}（run revision=${next.revision}）；变更字段：${changedFields.join(', ') || '（无）'}${changeRecord.reconfirmRequired ? '；关键字段变更 → 已设置 reconfirm（submit 前需 materials_approve gate=change）' : ''}${criticalChanged.length > 0 && reconfirmMode === 'never' ? '；流程 reconfirm=never，仅记录 changeRecords 并在证据披露' : ''}`,
    };
    await finalizeIdempotency(runDir, { requestId, kind: 'revise', stageId, subjectDigest, result, at: now });
    return result;
  }, { purpose: 'revise', clock, ...(opts.lockOptions ?? {}) });
}

function oldReqText(text) {
  return text;
}

export { hashCanonical };
