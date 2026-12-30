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
import { commit, readState, writeState } from '../journal.js';
import { MaterialsError, isMaterialsError } from '../errors.js';
import { nowIso } from '../time.js';
import { RUN_PATHS } from '../constants.js';
import { resolveWorkspace } from './paths.js';
import { loadRunForRead, resolveRunId, assertWritableRun } from './resolve.js';
import { recoverRunLocked } from './recover.js';
import { assertSnapshotIntegrity } from './snapshot-integrity.js';
import { evidenceHooks } from './evidence-hooks.js';
import { currentStage, advanceState, resolveOnReject, reopenState, reopenTargetIndex, hasHumanFinalGate } from './stage-plan.js';
import { assertActiveOwner, assertOwnerIdentity, assertLeaseOwned, assertStateForCommit, throwStale, throwStageMismatch, requireExpectedRevision, nextApprovalId } from './guards.js';
import { subjectsForGate } from './subjects.js';
import { buildApprovalCard, appendApprovalCard, approvalOptions, approvalQuestionText, gateLabel } from './cards.js';
import { buildStatusView } from './status.js';
import { applyPolicyApprovals } from './policy.js';
import { materializeVerifyTasks, reopenVerifyTasks, readBoard, listVerifyTasks } from './board-lite.js';
import { writeVerifyBriefings } from './verify.js';
import { evaluateClean } from './clean-eval.js';
import { verifyFreshness } from './verify-freshness.js';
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

function normalizeOptionToken(value) {
  return String(value ?? '').trim().toLowerCase();
}

/**
 * BL-5: fixed option mapping ONLY.
 *   ids:    `approve` | `reject`
 *   labels: `批准并继续` | `驳回并修改` (the only options shown on the card)
 * No keyword table: `同意` / `批准` / `通过` / `确认` / `yes` / … do NOT map
 * to approve. Anything else returns null (callers treat free text as
 * conservative reject with a note).
 */
export function matchOption(value) {
  const token = normalizeOptionToken(value);
  if (!token) return null;
  if (token === 'approve' || token === 'reject') return token;
  if (token === '批准并继续') return 'approve';
  if (token === '驳回并修改') return 'reject';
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

/**
 * BL-4: before a final approval is asked/recorded, re-validate the CURRENT
 * candidate bytes: every done VT must still be bound to them (report hash,
 * session, verdict, subject), and clean-deliverable must pass on a fresh scan.
 * Stale/tampered VTs are reopened (claim cleared, old report archived, attempts
 * kept) so the owner can re-dispatch verification; the approval itself is not
 * recorded and no revision is consumed.
 */
async function assertFinalGateFresh({ runDir, state, requirement, workflow, preset, now }) {
  const problems = [];
  const board = await readBoard(runDir, { runId: state.runId });
  const vts = listVerifyTasks(board);
  if (vts.length > 0) {
    const fresh = await verifyFreshness({ runDir, state, requirement, board });
    if (!fresh.ok) {
      const reopenIds = [...new Set([...fresh.staleTaskIds, ...fresh.tamperedTaskIds])];
      if (reopenIds.length > 0) {
        // BL-4/NB-R1: the run must be able to re-verify. If the run is already
        // at/after the verify stage (e.g. waiting at final approval), roll the
        // stages from verify onward back so the reopened VT can be claimed again;
        // the final confirmation (if any) is invalidated and must be re-obtained.
        const nextState = deepClone(state);
        const verifyDef = (workflow?.stages ?? []).find((s) => s && s.kind === 'verify');
        let rolledBack = false;
        if (verifyDef) {
          const verifyIdx = nextState.stages.findIndex((s) => s.id === verifyDef.id);
          if (verifyIdx !== -1 && state.currentStageIndex > verifyIdx) {
            for (let j = verifyIdx; j < nextState.stages.length; j += 1) {
              const s = nextState.stages[j];
              s.status = 'pending';
              s.artifacts = [];
              s.lastChecks = [];
              s.lastSummary = null;
              s.lastOutcome = null;
              s.completedAt = null;
            }
            nextState.currentStageIndex = verifyIdx;
            nextState.stages[verifyIdx].status = 'current';
            nextState.stages[verifyIdx].startedAt = now;
            if (['confirmed', 'waived'].includes(nextState.confirmations?.final?.status)) nextState.confirmations.final = { status: 'invalidated' };
            rolledBack = true;
          }
        }
        const reopened = await reopenVerifyTasks({ runDir, runId: state.runId, ids: reopenIds, now });
        if (reopened.changed || rolledBack) {
          // Data write (RB-3): only dataRevisions.board moves; state.revision stays.
          if (reopened.changed) nextState.dataRevisions = { ...state.dataRevisions, board: reopened.board.revision };
          nextState.updatedAt = now;
          assertStateForCommit(nextState);
          await writeState(runDir, nextState);
        }
      }
      const code = fresh.issues.some((i) => i.code === 'VERIFY_REPORT_TAMPERED') ? 'VERIFY_REPORT_TAMPERED'
        : fresh.issues.some((i) => i.code === 'VERIFY_SESSION_MISMATCH') ? 'VERIFY_SESSION_MISMATCH'
          : 'VERIFY_SUBJECT_STALE';
      problems.push({ code, message: `验证结果与当前候选不再绑定：${fresh.issues.map((i) => i.message).join('；')}`, issues: fresh.issues, reopenedTaskIds: reopenIds });
    }
  }
  const clean = await evaluateClean({ runDir, requirement, workflow, preset });
  if (!clean.ok) {
    problems.push({
      code: 'CLEAN_DELIVERABLE_FAILED',
      message: `当前候选/侧车 clean 复扫未通过：${(clean.failures ?? []).slice(0, 5).map((f) => f.detail ?? f.code ?? 'clean failure').join('；')}`,
      hits: (clean.hits ?? []).map((h) => h.rule ?? h.ruleId ?? 'hit'),
    });
  }
  if (problems.length > 0) {
    const first = problems[0];
    throw new MaterialsError(first.code, {
      message: `${problems.map((p) => p.message).join('；')}。未记录批准、未推进；已重开的 VT 需重新派发验证`,
      details: { problems },
    });
  }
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
  assertWritableRun(rec, runId);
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
    await assertSnapshotIntegrity({ runDir, state });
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
    if (target.gate === 'final' || (target.confirms ?? []).includes('final')) {
      // BL-4: do not even ask the human to approve bytes that no longer match
      // the independent verification / clean result.
      await assertFinalGateFresh({ runDir, state, requirement: ctx.requirement, workflow: ctx.workflow, preset: ctx.preset, now: nowIso(clock) });
    }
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
    await assertSnapshotIntegrity({ runDir, state });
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
    if (target.gate === 'final' || (target.confirms ?? []).includes('final')) {
      await assertFinalGateFresh({ runDir, state, requirement: reqNow, workflow, preset, now });
    }
    const approvalId = nextApprovalId(state);
    // NB-R8: only an explicit host `via:'userQuestions'` counts as human
    // approval. Missing/unknown via is recorded as test-double (never human)
    // so it can never produce humanApproval:'approved'.
    const viaExplicit = typeof askHuman.via === 'string' && ['userQuestions', 'policy', 'test-double'].includes(askHuman.via);
    const via = viaExplicit ? askHuman.via : 'test-double';
    const viaNote = viaExplicit ? '' : (parsed.note ? '；' : '') + 'askHuman 未声明 via（按 test-double 记，不计为人工批准）';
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
      note: `${parsed.note ?? ''}${viaNote}`,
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
      assertStateForCommit(next);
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
      // NB-R1: a reconfirmed change that touches the requirement invalidates the
      // independent verification bound to the old acceptance/deliverable. VTs
      // are reopened (claim cleared, old report archived, attempts kept) so the
      // owner has an engine path to re-verify. If the run had already passed the
      // verify stage (e.g. it was waiting at final approval), the stages from
      // verify onward are rolled back and the run re-enters verify.
      const events = [
        { type: 'approval/approved', runId, revision: baseRevision, gate: 'change', approvalId, subjectHash: target.subjectHash },
        { type: 'reconfirm/confirmed', runId, revision: baseRevision, approvalId, affects: target.affects },
      ];
      let verifyReopened = null;
      let reopenedBoardRevision = null;
      const affectsRequirement = Array.isArray(target.affects) && target.affects.includes('requirement');
      const verifyStageDef = workflow?.stages ? (workflow.stages ?? []).find((s) => s && s.kind === 'verify') : null;
      if (affectsRequirement && verifyStageDef) {
        const verifyIdxNow = next.stages.findIndex((s) => s.id === verifyStageDef.id);
        if (verifyIdxNow !== -1) {
          const boardNow = await readBoard(runDir, { runId });
          const vts = listVerifyTasks(boardNow);
          if (vts.length > 0) {
            if (state.currentStageIndex > verifyIdxNow) {
              // Roll the stage records after verify back to pending and re-enter verify.
              for (let j = verifyIdxNow; j < next.stages.length; j += 1) {
                const s = next.stages[j];
                s.status = 'pending';
                s.artifacts = [];
                s.lastChecks = [];
                s.lastSummary = null;
                s.lastOutcome = null;
                s.completedAt = null;
              }
              next.currentStageIndex = verifyIdxNow;
              next.stages[verifyIdxNow].status = 'current';
              next.stages[verifyIdxNow].startedAt = now;
              // NB-R1: rolling back from the final-approval gate to verify
              // invalidates the final confirmation that was in progress (even
              // 'pending'): the old final card must not be re-used after the
              // requirement/acceptance changed. Re-entering the approval stage
              // after re-verification resets it to 'pending' (advanceState).
              next.confirmations.final = { status: 'invalidated' };
              events.push({ type: 'stage/reopened', runId, revision: baseRevision, stageId: verifyStageDef.id, reason: 'reconfirm-requirement-changed', fromStageIndex: state.currentStageIndex });
            }
            const reopened = await reopenVerifyTasks({ runDir, runId, ids: vts.map((t) => t.id), now });
            if (reopened.changed) {
              reopenedBoardRevision = reopened.board.revision;
              events.push({ type: 'verify/reopened', runId, revision: baseRevision, taskIds: vts.map((t) => t.id), reason: 'reconfirm-requirement-changed' });
            }
            verifyReopened = { taskIds: vts.map((t) => t.id), rolledBackToVerify: state.currentStageIndex > verifyIdxNow };
          }
        }
      }
      next.revision = baseRevision;
      next.updatedAt = now;
      next.dataRevisions = { ...state.dataRevisions, evidence: (state.dataRevisions?.evidence ?? 0) + 1 };
      if (reopenedBoardRevision !== null) next.dataRevisions = { ...next.dataRevisions, board: reopenedBoardRevision };
      const idemRecord = requestId ? makeIdempotencyRecord({ requestId, kind: 'approve', stageId: target.stageId, subjectDigest: prepared.subjectDigest, result: resultMeta(), at: now }) : null;
      await assertLeaseOwned(lease);
      assertStateForCommit(next);
      await commit(runDir, {
        kind: 'reconfirm', newState: next, events, clock,
        ...(idemRecord ? { idempotency: { record: idemRecord } } : {}),
        rebuildEvidence: hooks.rebuildEvidence,
        upsertIdempotency: hooks.upsertIdempotency,
      });
      const view = await buildStatusView({ workspace: ws, runDir, state: next, requirement: reqNow, workflow, preset, layout, clock });
      const result = { ...resultMeta(), revision: next.revision, ...(verifyReopened ? { verifyReopened } : {}), view, next: view.next, text: `重确认通过（${approvalId}）；reconfirm 已清除，确认已更新；revision=${next.revision}；下一阶段 ${view.currentStage?.id}${verifyReopened ? `；需求相关变更已重开验证任务（${verifyReopened.taskIds.join(', ')}）${verifyReopened.rolledBackToVerify ? '并回退到 verify 阶段' : ''}，需重新验证` : ''}` };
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
        preset,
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
        preset,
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
    assertStateForCommit(working);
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
