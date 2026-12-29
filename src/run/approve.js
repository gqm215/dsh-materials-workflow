/**
 * Human approval / confirmation / reconfirm (spec §5.9, §6.1.1 T6/T7/T8/T8a/
 * T12, RB-2).
 *
 *   1. lock (short): recover; guards; CAS; compute subjects; write card;
 *      snapshot question; release lock
 *   2. OUT OF LOCK: askHuman(question) — the only human channel call
 *   3. lock (short): recover; re-read; idempotent replay; CAS; recompute
 *      subjects (SUBJECT_CHANGED_DURING_APPROVAL if changed); record decision
 *      - approve(final): ONE publishCommit (approval record + completed, +1)
 *        or, when preconditions fail, an approve-only commit (+1, current=publish)
 *      - approve(requirement/plan/custom/change): record + advance / clear reconfirm
 *      - reject: record; onReject stay|reopen; change reject keeps reconfirm
 *
 * `materials_approve` never accepts a decision from the caller; the answer is
 * parsed from the askHuman channel result. Free text without an exact option
 * match is conservatively treated as REJECT (never regex-approved).
 */

import path from 'node:path';
import { hashFile, readJsonIfExists } from '../fsx.js';
import { withRunLock } from '../lock.js';
import { commit, readState } from '../journal.js';
import { MaterialsError, isMaterialsError } from '../errors.js';
import { nowIso } from '../time.js';
import { RUN_PATHS } from '../constants.js';
import { resolveWorkspace } from './paths.js';
import { loadRunForRead, resolveRunId } from './resolve.js';
import { recoverRunLocked } from './recover.js';
import { evidenceHooks } from './evidence-hooks.js';
import { currentStage, advanceState, resolveOnReject, reopenState, reopenTargetIndex, hasHumanFinalGate } from './stage-plan.js';
import { assertActiveOwner, assertOwnerIdentity, assertLeaseOwned, throwStale, throwStageMismatch, requireExpectedRevision, nextApprovalId } from './guards.js';
import { subjectsForGate } from './subjects.js';
import { buildApprovalCard, appendApprovalCard, approvalOptions, approvalQuestionText, gateLabel } from './cards.js';
import { buildStatusView } from './status.js';
import { applyPolicyApprovals } from './policy.js';
import { materializeVerifyTasks, reopenVerifyTasks } from './board-lite.js';
import { writeVerifyBriefings } from './verify.js';
import { publishCommit, commitApproveOnly, publishStageIndex } from './publish.js';
import {
  checkIdempotency,
  idempotencySubjectDigest,
  makeIdempotencyRecord,
  finalizeIdempotency,
  readIdempotency,
} from './idempotency.js';
import { deepClone, hashCanonical, isPlainObject } from './util.js';

function argError(message, details) {
  return new MaterialsError('INVALID_ARGUMENT', { message, ...(details ? { details } : {}) });
}

const APPROVE_WORDS = new Set(['approve', 'approved', '批准', '同意', '通过', '批准并继续', '批准并继续执行', '确认', 'confirm', 'yes']);
const REJECT_WORDS = new Set(['reject', 'rejected', '驳回', '拒绝', '驳回并修改', '驳回并重做', '不批准', '不同意', 'no', '修改']);

function normalizeOptionToken(value) {
  return String(value ?? '').trim().toLowerCase().replace(/[\s。.!！]+$/g, '');
}

/** Match an exact option id/label (fixed mapping); anything else returns null. */
export function matchOption(value) {
  const token = normalizeOptionToken(value);
  if (!token) return null;
  if (token === 'approve' || token === 'reject') return token;
  if (APPROVE_WORDS.has(token)) return 'approve';
  if (REJECT_WORDS.has(token)) return 'reject';
  return null;
}

/**
 * Parse an askHuman answer conservatively.
 * Returns `{empty, decision, optionId, rawAnswer, note}`.
 * - empty/null/blank => `{empty:true}` (HUMAN_ANSWER_EMPTY, not recorded)
 * - explicit `decision` or exact option id/label => that decision
 * - any other non-empty free text (including mixed 批准+驳回 keywords) =>
 *   conservative REJECT with the free text kept as note/rawAnswer.
 */
export function parseHumanAnswer(answer) {
  if (answer === null || answer === undefined) return { empty: true, decision: null, optionId: null, rawAnswer: null, note: null };
  if (typeof answer === 'string') {
    if (answer.trim() === '') return { empty: true, decision: null, optionId: null, rawAnswer: answer, note: null };
    const m = matchOption(answer);
    if (m) return { empty: false, decision: m, optionId: m, rawAnswer: answer, note: null };
    return { empty: false, decision: 'reject', optionId: null, rawAnswer: answer, note: `自由文本未匹配固定选项，保守按驳回处理：${answer.trim().slice(0, 200)}` };
  }
  if (!isPlainObject(answer)) {
    return { empty: true, decision: null, optionId: null, rawAnswer: null, note: '无法解析的回答' };
  }
  let rawAnswer = null;
  if ('rawAnswer' in answer) rawAnswer = answer.rawAnswer;
  else if ('selected' in answer || 'custom' in answer) rawAnswer = { selected: answer.selected ?? [], custom: answer.custom ?? null };
  else if (typeof answer.answer === 'string') rawAnswer = answer.answer;
  else if (typeof answer.text === 'string') rawAnswer = answer.text;
  let note = typeof answer.note === 'string' && answer.note.trim() !== '' ? answer.note : null;
  let optionId = typeof answer.optionId === 'string' ? answer.optionId : null;
  let decision = null;
  if (typeof answer.decision === 'string' && ['approve', 'reject'].includes(answer.decision)) {
    decision = answer.decision;
    optionId = optionId ?? decision;
  }
  if (!decision && optionId) {
    const m = matchOption(optionId);
    if (m) decision = m;
  }
  if (!decision && Array.isArray(answer.selected)) {
    const selected = answer.selected.map((s) => (typeof s === 'string' ? s : (s && typeof s === 'object' ? (s.id ?? s.label ?? '') : ''))).filter(Boolean);
    if (selected.length === 1) {
      const m = matchOption(selected[0]);
      if (m) { decision = m; optionId = selected[0]; }
    } else if (selected.length > 1) {
      decision = 'reject';
      note = note ?? `同时选择多个选项（${selected.join(', ')}），保守按驳回处理`;
    }
  }
  if (!decision && typeof answer.custom === 'string' && answer.custom.trim() !== '') {
    const m = matchOption(answer.custom);
    if (m) { decision = m; optionId = optionId ?? m; }
    else {
      decision = 'reject';
      note = note ?? `自由文本未匹配固定选项，保守按驳回处理：${answer.custom.trim().slice(0, 200)}`;
    }
  }
  if (!decision && typeof rawAnswer === 'string' && rawAnswer.trim() !== '') {
    const m = matchOption(rawAnswer);
    if (m) { decision = m; optionId = optionId ?? m; }
    else {
      decision = 'reject';
      note = note ?? `自由文本未匹配固定选项，保守按驳回处理：${rawAnswer.trim().slice(0, 200)}`;
    }
  }
  if (!decision) {
    const rawEmpty = rawAnswer === null || rawAnswer === undefined || (typeof rawAnswer === 'string' && rawAnswer.trim() === '')
      || (isPlainObject(rawAnswer) && (rawAnswer.selected ?? []).length === 0 && !(rawAnswer.custom ?? '').trim());
    if (rawEmpty) return { empty: true, decision: null, optionId: null, rawAnswer, note };
    decision = 'reject';
    note = note ?? '回答未匹配固定选项，保守按驳回处理';
  }
  return { empty: false, decision, optionId: optionId ?? null, rawAnswer, note };
}

function mapAskError(err) {
  if (!isMaterialsError(err)) return err;
  if (err.code === 'NO_PROVIDER' || err.code === 'ACTOR_UNAVAILABLE' || err.code === 'APPROVAL_CHANNEL_UNAVAILABLE') {
    return new MaterialsError('APPROVAL_CHANNEL_UNAVAILABLE', {
      message: `审批通道不可用（${err.code}）：无法向真人提问；状态未改变`,
      details: { cause: err.code },
      cause: err,
    });
  }
  if (['ASK_CANCELLED', 'ASK_ABORTED', 'ASK_TIMED_OUT'].includes(err.code)) {
    return new MaterialsError('HUMAN_ANSWER_EMPTY', {
      message: `审批回答为空/被取消/超时（${err.code}）：不记录审批、不推进`,
      details: { cause: err.code },
      cause: err,
    });
  }
  return err;
}

async function resolveTarget({ args, state, workflow, preset, requirement, runDir, layout }) {
  const cur = currentStage(state);
  if (state.reconfirm) {
    if (typeof args.stage === 'string' && args.stage !== cur.id) throwStageMismatch(state, args.stage);
    const affects = Array.isArray(state.reconfirm.affects) && state.reconfirm.affects.length > 0 ? state.reconfirm.affects : ['requirement', 'plan'];
    const { subjects, subjectHash } = await subjectsForGate({ gate: 'change', affects, runDir, requirement, workflow, preset, state, layout });
    return {
      gate: 'change',
      stageId: cur.id,
      stageDef: null,
      confirms: affects.filter((a) => ['requirement', 'plan', 'final'].includes(a)),
      affects,
      subjects,
      subjectHash,
      questionText: approvalQuestionText({ gate: 'change', state }),
      policy: 'human',
    };
  }
  if (!cur || cur.kind !== 'approval') {
    throw new MaterialsError('APPROVAL_NOT_APPLICABLE', { message: `当前阶段 ${cur?.id ?? '?'}（${cur?.kind ?? '?'}）不是审批门，且没有待重确认变更；没有可批准的内容` });
  }
  if (typeof args.stage === 'string' && args.stage !== cur.id) throwStageMismatch(state, args.stage);
  const stageDef = (workflow?.stages ?? []).find((s) => s.id === cur.id);
  if (!stageDef) throw argError(`流程定义缺少阶段 ${cur.id}`);
  const policy = stageDef.policy ?? 'human';
  if (policy !== 'human') {
    throw new MaterialsError('APPROVAL_NOT_APPLICABLE', { message: `阶段 ${cur.id} 的审批策略为 ${policy}（非人工）：由引擎自动通过，不得调用 materials_approve` });
  }
  const gate = stageDef.gate ?? 'custom';
  const confirms = Array.isArray(stageDef.confirms) && stageDef.confirms.length > 0 ? [...stageDef.confirms] : [gate === 'final' ? 'final' : 'custom'];
  const { subjects, subjectHash } = await subjectsForGate({ gate, stageDef, runDir, requirement, workflow, preset, state, layout });
  return {
    gate,
    stageId: cur.id,
    stageDef,
    confirms,
    affects: null,
    subjects,
    subjectHash,
    questionText: approvalQuestionText({ gate, stageDef, state, title: cur.title }),
    policy,
  };
}

/**
 * Idempotent replay lookup for materials_approve. The target may already have
 * advanced past the gate, so a requestId match with the same kind/stage is
 * replayed; if the current gate is still resolvable, the recomputed subject
 * digest must also match (otherwise IDEMPOTENCY_KEY_REUSED).
 */
async function approveReplayLookup({ runDir, requestId, args, state, workflow, preset, requirement, layout }) {
  if (!requestId) return null;
  const doc = await readIdempotency(runDir);
  const existing = doc.requests.find((r) => r && r.requestId === requestId);
  if (!existing) return null;
  if (existing.kind !== 'approve') throw new MaterialsError('IDEMPOTENCY_KEY_REUSED', { message: `requestId ${requestId} 已用于 ${existing.kind} 请求，不能用于 approve`, details: { requestId, existing: { kind: existing.kind, stageId: existing.stageId } } });
  if (typeof args.stage === 'string' && args.stage !== existing.stageId) {
    throw new MaterialsError('IDEMPOTENCY_KEY_REUSED', { message: `requestId ${requestId} 已用于阶段 ${existing.stageId} 的审批，不能用于 ${args.stage}`, details: { requestId, existing: { kind: existing.kind, stageId: existing.stageId }, requestedStage: args.stage } });
  }
  try {
    const target = await resolveTarget({ args, state, workflow, preset, requirement, runDir, layout });
    const digest = idempotencySubjectDigest({ gate: target.gate, stageId: target.stageId, subjectHash: target.subjectHash, subjects: target.subjects });
    if (digest !== existing.subjectDigest) {
      throw new MaterialsError('IDEMPOTENCY_KEY_REUSED', { message: `requestId ${requestId} 已用于不同的审批内容（subject 不同）；新审批请生成新的 requestId`, details: { requestId, existing: { kind: existing.kind, stageId: existing.stageId, subjectDigest: existing.subjectDigest } } });
    }
  } catch (err) {
    if (err?.code === 'IDEMPOTENCY_KEY_REUSED') throw err;
    // The gate already advanced (or is no longer the noted stage): replay.
  }
  return { replayed: { ...existing.result, replayed: true } };
}

function humanRejectCheck({ stageId, detail, approvalId, now }) {
  return {
    schemaVersion: 2,
    kind: 'materials-workflow/check',
    checkId: `VG-${stageId}-human-reject`,
    stageId,
    type: 'human-reject',
    ok: false,
    detail: detail ?? 'human rejected',
    scope: { examined: 1, decision: 'reject', approvalId },
    provenance: 'human-attested',
    at: now,
    durationMs: 0,
  };
}

/**
 * @param {string} workspace
 * @param {{run?:string, stage?:string, expectedRevision:number, requestId?:string}} args
 * @param {(question:object)=>Promise<object|string>} askHuman
 * @param {{sessionId:string, agentKind?:string, source?:string}} actor
 * @param {{clock?:()=>Date, lockOptions?:object}} opts
 */
export async function approveStage(workspace, args = {}, askHuman, actor = {}, opts = {}) {
  const ws = resolveWorkspace(workspace);
  const clock = opts.clock;
  if (!actor || typeof actor.sessionId !== 'string' || actor.sessionId.length === 0) {
    throw new MaterialsError('ACTOR_UNAVAILABLE', { message: 'approveStage 需要宿主注入的 actor.sessionId' });
  }
  const expectedRevision = requireExpectedRevision(args.expectedRevision);
  const requestId = typeof args.requestId === 'string' && args.requestId.length > 0 ? args.requestId : null;
  const runId = await resolveRunId(ws, args.run, actor, { allowOmit: true });
  const rec = await loadRunForRead(ws, runId, { validate: null });
  if (rec.v1) throw new MaterialsError('LEGACY_RUN_READ_ONLY', { message: `v1 run ${runId} 只读；写操作请先 materials migrate --run ${runId}`, details: { runId } });
  const runDir = rec.runDir;
  const layout = rec.layout;
  let requirement = rec.requirement;
  const readCtx = async () => {
    const [req, workflow, preset] = await Promise.all([
      readJsonIfExists(path.join(runDir, RUN_PATHS.requirementSnapshot)).catch(() => null),
      readJsonIfExists(path.join(runDir, RUN_PATHS.definitionSnapshot)).catch(() => null),
      readJsonIfExists(path.join(runDir, RUN_PATHS.presetSnapshot)).catch(() => null),
    ]);
    requirement = req ?? requirement;
    return { requirement, workflow, preset };
  };

  // ---------------- Phase 1: prepare question (short lock) ----------------
  const prepared = await withRunLock(runDir, async (lease) => {
    await assertLeaseOwned(lease);
    await recoverRunLocked({ workspace: ws, runDir, layout, requirement, clock });
    const state = await readState(runDir, { allowMissing: false });
    const ctx = await readCtx();
    assertOwnerIdentity(state, actor);
    if (requestId) {
      const replay = await approveReplayLookup({ runDir, requestId, args, state, workflow: ctx.workflow, preset: ctx.preset, requirement: ctx.requirement, layout });
      if (replay) return replay;
    }
    if (state.status !== 'active') {
      throw new MaterialsError('RUN_NOT_ACTIVE', { message: `run 状态为 ${state.status}，仅 active 可写` });
    }
    throwStale(state, expectedRevision);
    const target = await resolveTarget({ args, state, workflow: ctx.workflow, preset: ctx.preset, requirement: ctx.requirement, runDir, layout });
    const subjectDigest = idempotencySubjectDigest({ gate: target.gate, stageId: target.stageId, subjectHash: target.subjectHash, subjects: target.subjects });
    const approvalId = nextApprovalId(state);
    const cardText = await buildApprovalCard({
      gate: target.gate, stageDef: target.stageDef, state, requirement: ctx.requirement, workflow: ctx.workflow, preset: ctx.preset,
      runDir, subjects: target.subjects, subjectHash: target.subjectHash, approvalId,
    });
    await assertLeaseOwned(lease);
    await appendApprovalCard(runDir, cardText);
    const question = {
      id: `Q-APR-${target.stageId}-${approvalId}`,
      runId,
      gate: target.gate,
      gateLabel: gateLabel(target.gate),
      stageId: target.stageId,
      header: gateLabel(target.gate),
      question: target.questionText,
      options: approvalOptions(),
      subjects: target.subjects,
      subjectHash: target.subjectHash,
      approvalId,
      expectedRevision,
      cardPath: '00_intake/requirement-card.md',
    };
    return { target: { ...target, approvalId }, question, subjectDigest, stateRevision: state.revision };
  }, { purpose: 'approve-prepare', clock, ...(opts.lockOptions ?? {}) });
  if (prepared.replayed) return prepared.replayed;

  // ---------------- Phase 2: ask the human OUT OF LOCK ----------------
  if (typeof askHuman !== 'function') {
    throw new MaterialsError('APPROVAL_CHANNEL_UNAVAILABLE', { message: '未提供真人问答通道（askHuman）；状态未改变' });
  }
  let rawAnswer;
  try {
    rawAnswer = await askHuman(prepared.question);
  } catch (err) {
    throw mapAskError(err);
  }
  const parsed = parseHumanAnswer(rawAnswer);
  if (parsed.empty) {
    throw new MaterialsError('HUMAN_ANSWER_EMPTY', { message: '审批回答为空/被取消：不记录审批记录、不推进；请重新调用 materials_approve 再次提问', details: { gate: prepared.target.gate } });
  }
  const decision = parsed.decision;

  // ---------------- Phase 3: record decision (short lock) ----------------
  return withRunLock(runDir, async (lease) => {
    const now = nowIso(clock);
    await assertLeaseOwned(lease);
    await recoverRunLocked({ workspace: ws, runDir, layout, requirement, clock });
    const state = await readState(runDir, { allowMissing: false });
    const ctx = await readCtx();
    const { workflow, preset, requirement: reqNow } = ctx;
    assertOwnerIdentity(state, actor);
    // Idempotent replay before CAS: a duplicate request that already committed returns its record.
    if (requestId) {
      const replay = await approveReplayLookup({ runDir, requestId, args, state, workflow, preset, requirement: reqNow, layout });
      if (replay) return replay;
    }
    if (state.status !== 'active') {
      throw new MaterialsError('RUN_NOT_ACTIVE', { message: `run 状态为 ${state.status}，仅 active 可写` });
    }
    throwStale(state, expectedRevision);
    const target = await resolveTarget({ args, state, workflow, preset, requirement: reqNow, runDir, layout });
    if (target.gate !== prepared.target.gate || target.stageId !== prepared.target.stageId) {
      throw new MaterialsError('SUBJECT_CHANGED_DURING_APPROVAL', {
        message: `审批目标在提问后发生变化（提问时 gate=${prepared.target.gate}@${prepared.target.stageId}，当前 gate=${target.gate}@${target.stageId}）；不记录、不推进`,
        details: { expected: { gate: prepared.target.gate, stageId: prepared.target.stageId }, actual: { gate: target.gate, stageId: target.stageId } },
      });
    }
    if (target.subjectHash !== prepared.target.subjectHash) {
      throw new MaterialsError('SUBJECT_CHANGED_DURING_APPROVAL', {
        message: '被确认内容在提问后发生变化（subjectHash 不一致）：不记录、不推进；请重新发起 materials_approve',
        details: { expectedSubjectHash: prepared.target.subjectHash, actualSubjectHash: target.subjectHash, subjects: target.subjects },
      });
    }
    const approvalId = nextApprovalId(state);
    const via = typeof askHuman.via === 'string' && ['userQuestions', 'policy', 'test-double'].includes(askHuman.via) ? askHuman.via : 'userQuestions';
    const record = {
      id: approvalId,
      stageId: target.stageId,
      gate: target.gate,
      confirms: target.confirms,
      decision,
      decidedBy: via === 'policy' ? 'policy' : 'human',
      actor: { sessionId: actor.sessionId, via },
      question: prepared.question.question,
      rawAnswer: parsed.rawAnswer,
      ...(parsed.optionId ? { optionId: parsed.optionId } : {}),
      note: parsed.note ?? '',
      at: now,
      subjectHash: target.subjectHash,
      subjects: target.subjects,
    };
    const hooks = evidenceHooks({ workspace: ws, runDir, layout, requirement: reqNow, clock });
    const baseRevision = state.revision + 1;
    const resultMeta = (extra = {}) => ({ ok: true, decision, gate: target.gate, stageId: target.stageId, runId, approvalId, revision: baseRevision, replayed: false, ...extra });

    /* ============================== REJECT ============================== */
    if (decision === 'reject') {
      const next = deepClone(state);
      next.approvalRecords.push(record);
      const events = [{ type: 'approval/rejected', runId, revision: baseRevision, gate: target.gate, approvalId, subjectHash: target.subjectHash, stageId: target.stageId }];
      let reopenInfo = null;
      if (target.gate === 'change') {
        // Reconfirm rejected: keep reconfirm; only record the reject (+1).
        next.revision = baseRevision;
        next.updatedAt = now;
        next.dataRevisions = { ...state.dataRevisions, evidence: (state.dataRevisions?.evidence ?? 0) + 1 };
      } else {
        const onReject = resolveOnReject(target.stageDef);
        if (onReject.action === 'stay') {
          const stageRec = next.stages[next.currentStageIndex];
          stageRec.attempts += 1;
          stageRec.lastOutcome = 'rejected';
          stageRec.lastChecks = [humanRejectCheck({ stageId: target.stageId, detail: parsed.note ?? `human rejected: ${String(parsed.rawAnswer ?? '')}`, approvalId, now })];
          stageRec.lastSummary = parsed.note ?? `rejected by human (${approvalId})`;
          next.revision = baseRevision;
          next.updatedAt = now;
          next.dataRevisions = { ...state.dataRevisions, evidence: (state.dataRevisions?.evidence ?? 0) + 1 };
          events.push({ type: 'stage/rejected', runId, revision: baseRevision, stageId: target.stageId, action: 'stay', approvalId });
        } else {
          // reopen: target..end -> pending; only human reject may move currentStageIndex back.
          let targetStageId = onReject.stage;
          if (!targetStageId) {
            const firstWork = (workflow.stages ?? []).find((s) => s.kind === 'work' && s.id !== 'intake');
            targetStageId = firstWork?.id ?? null;
          }
          const targetIdx = reopenTargetIndex(next, targetStageId);
          // Record the approval attempt before resetting (attempts are history).
          next.stages[next.currentStageIndex].attempts += 1;
          const reopenRes = reopenState(next, targetIdx, { now, workflow });
          const reopened = reopenRes.state;
          reopened.revision = baseRevision;
          reopened.updatedAt = now;
          reopened.dataRevisions = { ...state.dataRevisions, evidence: (state.dataRevisions?.evidence ?? 0) + 1 };
        if (reopenRes.verifyReopen || (workflow.stages ?? []).some((s) => s.kind === 'verify')) {
          await assertLeaseOwned(lease);
          const vtReopen = await reopenVerifyTasks({ runDir, runId, now });
            if (vtReopen.changed) {
              reopened.dataRevisions.board = vtReopen.board.revision;
              events.push({ type: 'verify/reopened', runId, revision: baseRevision, taskIds: vtReopen.reopened, reason: 'human-reject-reopen' });
            }
          }
          reopenInfo = { targetStageId, targetIdx: reopenRes.targetIdx, reopenedStages: reopenRes.reopenedStages, invalidated: reopenRes.invalidated };
          events.push({ type: 'stage/reopened', runId, revision: baseRevision, from: target.stageId, to: targetStageId, approvalId });
          // Swap the cloned state for the reopened one.
          for (const key of Object.keys(next)) delete next[key];
          Object.assign(next, reopened);
        }
      }
      const idemRecord = requestId ? makeIdempotencyRecord({ requestId, kind: 'approve', stageId: target.stageId, subjectDigest: prepared.subjectDigest, result: resultMeta({ ok: false, decision: 'reject', code: 'HUMAN_REJECTED', reopen: reopenInfo }), at: now }) : null;
      await assertLeaseOwned(lease);
      await commit(runDir, {
        kind: 'approve', newState: next, events, clock,
        ...(idemRecord ? { idempotency: { record: idemRecord } } : {}),
        rebuildEvidence: hooks.rebuildEvidence,
        upsertIdempotency: hooks.upsertIdempotency,
      });
      const view = await buildStatusView({ workspace: ws, runDir, state: next, requirement: reqNow, workflow, preset, layout, clock });
      const result = {
        ok: true,
        decision: 'reject',
        gate: target.gate,
        stageId: target.stageId,
        runId,
        approvalId,
        revision: next.revision,
        ...(reopenInfo ? { reopen: reopenInfo, action: 'reopen' } : { action: target.gate === 'change' ? 'keep-reconfirm' : 'stay', reconfirm: next.reconfirm ?? null }),
        replayed: false,
        view,
        next: view.next,
        text: `已记录驳回（${approvalId}，gate=${target.gate}）；revision=${next.revision}；派生状态=${view.derivedState}${reopenInfo ? `；已重开到 ${reopenInfo.targetStageId}` : ''}${target.gate === 'change' ? '；保持 reconfirm，可用 materials_revise 调整' : ''}`,
      };
      await finalizeIdempotency(runDir, { requestId, kind: 'approve', stageId: target.stageId, subjectDigest: prepared.subjectDigest, result, at: now });
      return result;
    }

    /* ============================== APPROVE: change ============================== */
    if (target.gate === 'change') {
      const next = deepClone(state);
      next.approvalRecords.push(record);
      for (const c of target.confirms) {
        if (c === 'requirement' || c === 'plan' || c === 'final') {
          next.confirmations[c] = c === 'final'
            ? { status: 'confirmed', approvalId, at: now, subjectHash: target.subjectHash }
            : { status: 'confirmed', approvalId, at: now, subjectHash: target.subjectHash };
        }
      }
      const previous = next.reconfirm;
      next.reconfirm = null;
      next.changeRecords.push({ at: now, kind: 'reconfirm', detail: `重确认通过（${approvalId}）：${previous?.reason ?? '变更'}`, detectedBy: 'engine', reconfirmRequired: false, revision: baseRevision });
      next.revision = baseRevision;
      next.updatedAt = now;
      next.dataRevisions = { ...state.dataRevisions, evidence: (state.dataRevisions?.evidence ?? 0) + 1 };
      const events = [
        { type: 'approval/approved', runId, revision: baseRevision, gate: 'change', approvalId, subjectHash: target.subjectHash },
        { type: 'reconfirm/confirmed', runId, revision: baseRevision, approvalId, affects: target.affects },
      ];
      const idemRecord = requestId ? makeIdempotencyRecord({ requestId, kind: 'approve', stageId: target.stageId, subjectDigest: prepared.subjectDigest, result: resultMeta(), at: now }) : null;
      await assertLeaseOwned(lease);
      await commit(runDir, {
        kind: 'reconfirm', newState: next, events, clock,
        ...(idemRecord ? { idempotency: { record: idemRecord } } : {}),
        rebuildEvidence: hooks.rebuildEvidence,
        upsertIdempotency: hooks.upsertIdempotency,
      });
      const view = await buildStatusView({ workspace: ws, runDir, state: next, requirement: reqNow, workflow, preset, layout, clock });
      const result = { ...resultMeta(), revision: next.revision, view, next: view.next, text: `重确认通过（${approvalId}）；reconfirm 已清除，确认已更新；revision=${next.revision}；下一阶段 ${view.currentStage?.id}` };
      await finalizeIdempotency(runDir, { requestId, kind: 'approve', stageId: target.stageId, subjectDigest: prepared.subjectDigest, result, at: now });
      return result;
    }

    /* ============================== APPROVE: final / custom-confirms-final ============================== */
    const isFinal = target.gate === 'final' || target.confirms.includes('final');
    if (isFinal && publishStageIndex(state) === state.currentStageIndex + 1) {
      // RB-2 normal path: ONE publishCommit carrying approvalRecord + completed.
      await assertLeaseOwned(lease);
      const pub = await publishCommit({
        workspace: ws, runDir, layout, state, requirement: reqNow, workflow,
        approvalRecord: record, existingApproval: null, waived: false, now, clock,
        lease,
        idempotency: requestId
          ? { requestId, kind: 'approve', stageId: target.stageId, subjectDigest: prepared.subjectDigest, result: resultMeta({ status: 'completed', revision: baseRevision }) }
          : null,
      });
      if (pub.ok) {
        const finalState = pub.state;
        const view = await buildStatusView({ workspace: ws, runDir, state: finalState, requirement: reqNow, workflow, preset, layout, clock });
        const result = {
          ...resultMeta(),
          ok: true,
          revision: finalState.revision,
          status: 'completed',
          completed: true,
          deliverable: finalState.deliverable,
          outcome: finalState.outcome,
          publish: { ok: true, txId: pub.txId, singleTransaction: true },
          view,
          next: view.next,
          text: `最终批准并已发布（${approvalId}，单一发布事务，revision=${finalState.revision}）：deliverables/${runId}/${finalState.deliverable.file}（sha256 ${finalState.deliverable.sha256}）；humanApproval=${finalState.outcome.humanApproval}；acceptanceMet=${finalState.outcome.acceptanceMet}`,
        };
        await finalizeIdempotency(runDir, { requestId, kind: 'approve', stageId: target.stageId, subjectDigest: prepared.subjectDigest, result, at: now });
        return result;
      }
      // Publish preconditions failed: approve-only (+1; current=publish; approval kept).
      const code = pub.code ?? 'PUBLISH_FAILED';
      const failures = pub.failures ?? [{ code, message: code }];
      await assertLeaseOwned(lease);
      const ao = await commitApproveOnly({
        workspace: ws, runDir, layout, state, requirement: reqNow, workflow,
        approvalRecord: record, existingApproval: null, code, failures, now, clock,
        requestId, subjectDigest: prepared.subjectDigest, stageId: target.stageId,
        result: resultMeta({ ok: false, code, status: 'publishing', revision: state.revision + 1 }),
        evidenceHooks: hooks,
      });
      const failedChecks = ao.state.stages[ao.state.currentStageIndex]?.lastChecks ?? [];
      const view = await buildStatusView({ workspace: ws, runDir, state: ao.state, requirement: reqNow, workflow, preset, layout, clock });
      const result = {
        ...resultMeta(),
        ok: false,
        code,
        revision: ao.revision,
        approvalRecorded: true,
        failedChecks,
        checks: failedChecks,
        currentStage: view.currentStage?.id ?? 'publish',
        publish: { ok: false, code, failures },
        view,
        next: view.next,
        text: `已记录最终批准（${approvalId}），但发布前置失败（${code}）：批准保留，run 保持 active@publish（revision=${ao.revision}）；修复后调用 materials_submit({stage:'publish', expectedRevision:${ao.revision}, summary}) 重试`,
      };
      await finalizeIdempotency(runDir, { requestId, kind: 'approve', stageId: target.stageId, subjectDigest: prepared.subjectDigest, result, at: now });
      return result;
    }

    /* ============================== APPROVE: requirement / plan / custom (non-final) ============================== */
    const next = deepClone(state);
    next.approvalRecords.push(record);
    for (const c of target.confirms) {
      if (c === 'requirement' || c === 'plan') next.confirmations[c] = { status: 'confirmed', approvalId, at: now, subjectHash: target.subjectHash };
      else if (c === 'final') next.confirmations.final = { status: 'confirmed', approvalId, at: now, subjectHash: target.subjectHash };
    }
    const stageRec = next.stages[next.currentStageIndex];
    stageRec.attempts += 1;
    stageRec.lastOutcome = 'passed';
    stageRec.lastChecks = [];
    stageRec.lastSummary = `approved by human (${approvalId})`;
    const events = [{ type: 'approval/approved', runId, revision: baseRevision, gate: target.gate, approvalId, subjectHash: target.subjectHash, stageId: target.stageId }];
    events.push({ type: 'stage/completed', runId, revision: baseRevision, stageId: target.stageId });
    let working = advanceState(next, { now, workflow }).state;
    // Auto-approve any following policy stages (auto/none).
    const policyRes = await applyPolicyApprovals({ state: working, workflow, preset, requirement: reqNow, runDir, layout, now });
    working = policyRes.state;
    if (policyRes.records.length > 0) {
      events.push({ type: 'approval/policy', runId, revision: baseRevision, records: policyRes.records.map((r) => ({ id: r.id, stageId: r.stageId, gate: r.gate, decision: r.decision })) });
    }
    let curAfter = currentStage(working);
    if (curAfter?.kind === 'verify') {
      const mat = await materializeVerifyTasks({ runDir, runId, workflow, now });
      if (mat.changed) {
        working.dataRevisions.board = mat.board.revision;
        await writeVerifyBriefings({ runDir, state: working, workflow, requirement: reqNow, board: mat.board });
        events.push({ type: 'verify/materialized', runId, revision: baseRevision, taskIds: mat.added.map((t) => t.id) });
      } else {
        working.dataRevisions.board = mat.board.revision ?? working.dataRevisions.board;
      }
    }
    curAfter = currentStage(working);
    const publishNow = curAfter?.kind === 'builtin-publish';
    if (publishNow) {
      // Merged-confirmation / policy flow: publish as a single publishCommit using
      // the already-advanced prepared state (approval record + any policy records).
      const preparedState = deepClone(working);
      preparedState.revision = baseRevision - 1; // publishCommit adds +1 => baseRevision
      preparedState.updatedAt = now;
      preparedState.dataRevisions = { ...state.dataRevisions };
      await assertLeaseOwned(lease);
      const pub = await publishCommit({
        workspace: ws, runDir, layout, state, requirement: reqNow, workflow,
        approvalRecord: record, existingApproval: null, waived: false, now, clock,
        preparedState,
        lease,
        idempotency: requestId
          ? { requestId, kind: 'approve', stageId: target.stageId, subjectDigest: prepared.subjectDigest, result: resultMeta({ status: 'completed', revision: baseRevision }) }
          : null,
      });
      if (pub.ok) {
        const finalState = pub.state;
        const view = await buildStatusView({ workspace: ws, runDir, state: finalState, requirement: reqNow, workflow, preset, layout, clock });
        const result = {
          ...resultMeta(),
          revision: finalState.revision,
          status: 'completed',
          completed: true,
          deliverable: finalState.deliverable,
          outcome: finalState.outcome,
          publish: { ok: true, txId: pub.txId, singleTransaction: true },
          view,
          next: view.next,
          text: `已批准（${approvalId}）并发布：deliverables/${runId}/${finalState.deliverable.file}（sha256 ${finalState.deliverable.sha256}）；revision=${finalState.revision}；humanApproval=${finalState.outcome.humanApproval}`,
        };
        await finalizeIdempotency(runDir, { requestId, kind: 'approve', stageId: target.stageId, subjectDigest: prepared.subjectDigest, result, at: now });
        return result;
      }
      const code = pub.code ?? 'PUBLISH_FAILED';
      const failures = pub.failures ?? [{ code, message: code }];
      await assertLeaseOwned(lease);
      const ao = await commitApproveOnly({
        workspace: ws, runDir, layout, state, requirement: reqNow, workflow,
        approvalRecord: record, existingApproval: null, code, failures, now, clock,
        requestId, subjectDigest: prepared.subjectDigest, stageId: target.stageId,
        result: resultMeta({ ok: false, code, status: 'publishing', revision: baseRevision }),
        evidenceHooks: hooks,
      });
      const failedChecks = ao.state.stages[ao.state.currentStageIndex]?.lastChecks ?? [];
      const view = await buildStatusView({ workspace: ws, runDir, state: ao.state, requirement: reqNow, workflow, preset, layout, clock });
      const result = { ...resultMeta(), ok: false, code, revision: ao.revision, approvalRecorded: true, failedChecks, checks: failedChecks, view, next: view.next, text: `已批准（${approvalId}），但发布前置失败（${code}）；批准保留，run 处于 publish（revision=${ao.revision}），修复后 submit(publish) 重试` };
      await finalizeIdempotency(runDir, { requestId, kind: 'approve', stageId: target.stageId, subjectDigest: prepared.subjectDigest, result, at: now });
      return result;
    }
    working.revision = baseRevision;
    working.updatedAt = now;
    working.dataRevisions = { ...working.dataRevisions, evidence: (state.dataRevisions?.evidence ?? 0) + 1 };
    const idemRecord = requestId ? makeIdempotencyRecord({ requestId, kind: 'approve', stageId: target.stageId, subjectDigest: prepared.subjectDigest, result: resultMeta(), at: now }) : null;
    await assertLeaseOwned(lease);
    await commit(runDir, {
      kind: 'approve', newState: working, events, clock,
      ...(idemRecord ? { idempotency: { record: idemRecord } } : {}),
      rebuildEvidence: hooks.rebuildEvidence,
      upsertIdempotency: hooks.upsertIdempotency,
    });
    const view = await buildStatusView({ workspace: ws, runDir, state: working, requirement: reqNow, workflow, preset, layout, clock });
    const result = { ...resultMeta(), revision: working.revision, view, next: view.next, text: `已批准（${approvalId}，gate=${target.gate}）；revision=${working.revision}；当前阶段 ${view.currentStage?.id}${view.next ? `；下一步 ${view.next.tool}` : ''}` };
    await finalizeIdempotency(runDir, { requestId, kind: 'approve', stageId: target.stageId, subjectDigest: prepared.subjectDigest, result, at: now });
    return result;
  }, { purpose: 'approve-record', clock, ...(opts.lockOptions ?? {}) });
}

export { hasHumanFinalGate, hashCanonical, hashFile };
