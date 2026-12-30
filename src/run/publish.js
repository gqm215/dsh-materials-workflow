/**
 * Single publish transaction (spec §4.4.2, §5.9.2 RB-2, §6.1.1 T8/T9/T10).
 *
 * `publishCommit` is the ONLY way state becomes completed:
 *   precheck approval subject/candidate/clean/target
 *   -> build newState (approvalRecord + approval done + publish done + completed + outcome, rev+1)
 *   -> prepare tmp, write journal(kind:'publish') -> rename(tmp,dest)
 *   -> verify dest hashes -> seal evidence at newState.revision -> write state
 *   -> events -> idempotency -> remove journal.
 *
 * On precondition failure it performs NO write and returns `{ok:false, precheck:true}`;
 * callers then commit an approve-only transaction (rev+1) and the owner retries
 * with `materials_submit(stage:'publish')` (another +1; total +2, RB-2).
 */

import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, stat } from 'node:fs/promises';
import {
  hashFile,
  pathExists,
  renameWithRetry,
  writeFileAtomic,
  writeJsonAtomic,
} from '../fsx.js';
import {
  appendEventsIdempotent,
  beginJournal,
  movePublishFailed,
  removeJournal,
  verifyPublishFiles,
  writeState,
} from '../journal.js';
import { MaterialsError } from '../errors.js';
import { nowIso } from '../time.js';
import { hashCanonical, deepClone, isPlainObject } from './util.js';
import { finalSubjects, summarizeGaps, gapsInfoFor } from './subjects.js';
import { readBoard, listVerifyTasks } from './board-lite.js';
import { recordCheckAttempts } from '../evidence/build.js';
import { applyJournalIdempotency, makeIdempotencyRecord } from './idempotency.js';
import { assertSnapshotIntegrity } from './snapshot-integrity.js';
import { assertLeaseOwned, assertStateForCommit } from './guards.js';
import { evaluateClean } from './clean-eval.js';
import { verifyFreshness } from './verify-freshness.js';

export function publishStageIndex(state) {
  return (state.stages ?? []).findIndex((s) => s.kind === 'builtin-publish');
}

function publishFailureChecks({ ok, type, detail, failures = [], scope = {}, now, seq = 1, code = null }) {
  return [{
    schemaVersion: 2,
    kind: 'materials-workflow/check',
    checkId: `VG-publish-${String(seq).padStart(2, '0')}`,
    stageId: 'publish',
    type,
    ok,
    detail,
    scope: { examined: 1, ...scope },
    ...(failures.length > 0 ? { failures } : {}),
    ...(code ? { code } : {}),
    provenance: 'engine-verified',
    at: now,
    durationMs: 0,
  }];
}

/** Render-stage clean-deliverable must have passed before anything can be published. */
function cleanPassed(state) {
  const renderIdx = (state.stages ?? []).findIndex((s) => s.kind === 'render');
  if (renderIdx === -1) return { ok: false, reason: 'no-render-stage' };
  const render = state.stages[renderIdx];
  const checks = [...(render.lastChecks ?? [])];
  const clean = checks.find((c) => c.type === 'clean-deliverable');
  if (!clean) return { ok: false, reason: 'clean-check-not-recorded' };
  if (!clean.ok) return { ok: false, reason: 'clean-check-failed' };
  return { ok: true };
}

/**
 * Publish preconditions (§4.4.2 / §5.9.2). Pure reads; no writes.
 * @param {object} input
 * @param {object|null} input.approval - final approval record (new or from state)
 * @param {boolean} input.waived - policy/no-final-gate path (no human approval)
 */
export async function checkPublishPreconditions({ runDir, layout, state, requirement, workflow, preset = null, approval = null, waived = false }) {
  await assertSnapshotIntegrity({ runDir, state });
  const failures = [];
  const add = (code, message, extra = {}) => failures.push({ code, message, ...extra });
  // Pass workflow/preset so the recomputed clean subject uses the SAME
  // adapter/externalLinks policy as the approval subject (e.g. open-book
  // externalLinks=allow); otherwise approving and publishing disagree on
  // cleanDigest for valid external links.
  const subjects = await finalSubjects({ runDir, requirement, state, workflow, preset });
  const candidatePath = path.join(path.resolve(runDir), '50_final', 'candidate', requirement.deliverable.file);
  let candidateBytes = null;
  let candidateSha = null;
  try {
    const info = await stat(candidatePath);
    if (info.isFile()) {
      candidateBytes = info.size;
      candidateSha = await hashFile(candidatePath);
    }
  } catch {
    candidateBytes = null;
  }
  if (!candidateSha || candidateSha.length !== 64) add('APPROVAL_SUBJECT_MISMATCH', `候选缺失或为空：50_final/candidate/${requirement.deliverable.file}`);
  else if (candidateBytes <= 0) add('APPROVAL_SUBJECT_MISMATCH', '候选为 0 字节，不能发布');
  if (!subjects.sidecarSha256) add('APPROVAL_SUBJECT_MISMATCH', '缺少 50_final/deliverable.txt 侧车');
  if (!subjects.traceabilityFinalSha256) add('APPROVAL_SUBJECT_MISMATCH', '缺少 50_final/traceability.json 最终追踪矩阵');
  if (!subjects.finalMapSha256) add('APPROVAL_SUBJECT_MISMATCH', '缺少 50_final/final-map.json');
  const finalApproval = Boolean(approval && (approval.gate === 'final' || (approval.confirms ?? []).includes('final')));
  if (finalApproval) {
    const expected = approval.subjects ?? {};
    // BL-4: approval binds candidate/sidecar/maps/report/gaps AND the fresh clean
    // result + verification binding digest computed at question time.
    const keys = ['candidateSha256', 'deliverableFile', 'sidecarSha256', 'traceabilityFinalSha256', 'finalMapSha256', 'verificationReportSha256', 'gapsDigest', 'cleanDigest', 'vtDigest', 'vtCount'];
    if (expected.acceptedGapIdsHash !== undefined) keys.push('acceptedGapIdsHash');
    for (const key of keys) {
      if (expected[key] !== subjects[key]) {
        add('APPROVAL_SUBJECT_MISMATCH', `批准 subject 的 ${key} 与当前重算值不一致（期望 ${String(expected[key])}，当前 ${String(subjects[key])}）`, { field: key, expected: expected[key] ?? null, actual: subjects[key] ?? null });
      }
    }
    if (!subjects.verificationReportSha256) add('APPROVAL_SUBJECT_MISMATCH', '缺少 40_verify/report.json 验证聚合报告');
  } else if (waived || approval) {
    // Waived/none flows still need a real rendered candidate + maps; a verify
    // report is optional when the workflow has no verify stage.
    if (!subjects.finalMapSha256) add('APPROVAL_SUBJECT_MISMATCH', '免审批发布缺少 final-map');
  } else {
    add('APPROVAL_REQUIRED', '发布需要 final 批准记录或显式 waived 流程');
  }
  // BL-4/BL-9: re-run clean-deliverable on the CURRENT candidate bytes + sidecar
  // (never rely on the historical render-stage check).
  const freshClean = await evaluateClean({ runDir, requirement, workflow, preset });
  if (!freshClean.ok) {
    const hitRules = [...new Set((freshClean.hits ?? []).map((h) => h.rule ?? h.ruleId ?? 'hit'))];
    add('CLEAN_DELIVERABLE_FAILED', `当前候选/侧车 clean 复扫未通过（命中：${hitRules.join(', ') || 'scan error'}）；不得发布含内部标记/违规的内容`, { hits: hitRules, failures: (freshClean.failures ?? []).slice(0, 8).map((f) => f.detail ?? f.code ?? 'clean failure') });
  }
  // BL-4: every done VT must still be bound to the CURRENT candidate/sidecar
  // (report bytes/session/verdict + subjects recomputed). Stale/tampered
  // verification blocks publishing even if the approval record matches.
  const board = await readBoard(runDir, { runId: state.runId });
  if (listVerifyTasks(board).length > 0) {
    const fresh = await verifyFreshness({ runDir, state, requirement, board });
    for (const issue of fresh.issues ?? []) {
      const code = ['VERIFY_SUBJECT_STALE', 'VERIFY_REPORT_TAMPERED', 'VERIFY_SESSION_MISMATCH'].includes(issue.code) ? issue.code : 'VERIFY_SUBJECT_STALE';
      if (!failures.some((f) => f.code === code && f.message === issue.message)) add(code, issue.message, { taskId: issue.taskId });
    }
  }
  let targetExists = false;
  try {
    targetExists = await pathExists(layout.deliverablesDir);
  } catch {
    targetExists = false;
  }
  if (targetExists) add('PUBLISH_TARGET_EXISTS', `发布目标已存在，不覆盖：${layout.deliverablesDir}`);
  const code = failures.length > 0 ? failures[0].code : null;
  return { ok: failures.length === 0, code, failures, subjects, candidateSha, candidateBytes, targetExists };
}

async function computeOutcome({ runDir, requirement, state, layout, now, humanApproval, candidateSha, deliverableSha }) {
  const trace = await readJsonIfExistsSafe(path.join(path.resolve(runDir), '50_final', 'traceability.json'));
  const rows = Array.isArray(trace?.rows) ? trace.rows : [];
  let met = 0; let partial = 0; let unmet = 0;
  for (const row of rows) {
    if (row?.status === 'met') met += 1;
    else if (row?.status === 'partial') partial += 1;
    else if (row?.status === 'unmet') unmet += 1;
  }
  const acceptanceMet = rows.length > 0 && partial === 0 && unmet === 0;
  const gaps = summarizeGaps(await gapsInfoFor(runDir));
  return {
    acceptanceMet,
    acceptance: { met, partial, unmet },
    gaps: gaps.open + gaps.accepted,
    humanApproval,
    evidenceDir: layout.evidenceRel ?? `evidence/${state.runId}`,
    verifiedAt: now,
    candidateSha256: candidateSha,
    deliverableSha256: deliverableSha,
    acceptedGapIds: gaps.acceptedGapIds,
  };
}

async function readJsonIfExistsSafe(file) {
  try {
    const { readJsonIfExists } = await import('../fsx.js');
    return await readJsonIfExists(file);
  } catch {
    return null;
  }
}

/**
 * Insert the approval record into a state clone, mark its stage done and move
 * to the publish stage (current). Used both by the publish transaction and by
 * the approve-only fallback.
 */
function applyApprovalToState({ state, approvalRecord, now, precheck }) {
  const next = deepClone(state);
  if (approvalRecord) {
    next.approvalRecords.push(approvalRecord);
    const confirms = Array.isArray(approvalRecord.confirms) && approvalRecord.confirms.length > 0 ? approvalRecord.confirms : ['custom'];
    for (const c of confirms) {
      if (c === 'final') next.confirmations.final = { status: 'confirmed', approvalId: approvalRecord.id, at: now, subjectHash: approvalRecord.subjectHash };
      else if (c === 'plan') next.confirmations.plan = { status: 'confirmed', approvalId: approvalRecord.id, at: now, subjectHash: approvalRecord.subjectHash };
      else if (c === 'requirement') next.confirmations.requirement = { status: 'confirmed', approvalId: approvalRecord.id, at: now, subjectHash: approvalRecord.subjectHash };
    }
    const stage = next.stages.find((s) => s.id === approvalRecord.stageId);
    if (stage && stage.status !== 'done') {
      stage.attempts += 1;
      stage.status = 'done';
      stage.completedAt = now;
      stage.lastOutcome = 'passed';
      stage.lastChecks = [];
      stage.lastSummary = `approved by ${approvalRecord.actor?.sessionId ?? '?'} (${approvalRecord.id})`;
    }
  }
  const pubIdx = publishStageIndex(next);
  if (pubIdx === -1) throw new MaterialsError('DEF_INVALID_SEQUENCE', { message: '流程缺少 builtin-publish 阶段，无法发布' });
  // Mark any approval stage between the current index and publish done (the
  // final approval may be the current stage; custom confirmation gates too).
  for (let i = 0; i < pubIdx; i += 1) {
    const s = next.stages[i];
    if (s.status === 'current') {
      s.status = 'done';
      s.completedAt = s.completedAt ?? now;
    }
  }
  const pub = next.stages[pubIdx];
  pub.status = 'current';
  pub.startedAt = pub.startedAt ?? now;
  pub.completedAt = null;
  pub.lastOutcome = null;
  pub.lastChecks = [];
  pub.lastSummary = null;
  next.currentStageIndex = pubIdx;
  pub.attempts = (pub.attempts ?? 0);
  return next;
}

/**
 * Build the completed newState (single newState for approval + publish + completed).
 * Also returns the matching approve-only fallback state (for journal recovery).
 */
export async function buildPublishedNewState({ runDir, layout, state, requirement, workflow, approvalRecord = null, existingApproval = null, waived = false, now, precheck, acceptance, gaps, preparedState = null }) {
  const base = preparedState ? deepClone(preparedState) : applyApprovalToState({ state, approvalRecord, now, precheck });
  const pubIdx = publishStageIndex(base);
  const pub = base.stages[pubIdx];
  const mode = approvalRecord ? 'approval' : 'waived';
  let humanApproval;
  const effectiveApproval = approvalRecord ?? existingApproval ?? null;
  if (effectiveApproval) {
    const isFinalApproval = effectiveApproval.gate === 'final' || (effectiveApproval.confirms ?? []).includes('final');
    if (isFinalApproval) {
      if (effectiveApproval.decidedBy === 'human' && effectiveApproval.actor?.via === 'userQuestions') humanApproval = 'approved';
      else if (effectiveApproval.decidedBy === 'policy') humanApproval = 'waived';
      else humanApproval = 'none';
    } else {
      // Non-final approval (merged confirmation / custom gate): no human final
      // approval exists; a policy:auto final gate would make it 'waived'.
      const finalGate = (workflow?.stages ?? []).find((s) => s.kind === 'approval' && s.gate === 'final');
      humanApproval = finalGate && (finalGate.policy ?? 'human') !== 'human' ? 'waived' : 'none';
    }
  } else {
    const finalGate = (workflow?.stages ?? []).find((s) => s.kind === 'approval' && s.gate === 'final');
    humanApproval = finalGate && (finalGate.policy ?? 'human') !== 'human' ? 'waived' : 'none';
  }
  const acceptanceSummary = await computeAcceptanceSummary(runDir);
  const gapsSummary = summarizeGaps(await gapsInfoFor(runDir));
  const deliverable = {
    file: requirement.deliverable.file,
    path: `deliverables/${state.runId}/${requirement.deliverable.file}`,
    bytes: precheck.candidateBytes,
    sha256: precheck.candidateSha,
    format: requirement.deliverable.format,
  };
  const outcome = {
    acceptanceMet: acceptanceSummary.metAll,
    acceptance: { met: acceptanceSummary.met, partial: acceptanceSummary.partial, unmet: acceptanceSummary.unmet },
    gaps: gapsSummary.open + gapsSummary.accepted,
    humanApproval,
    evidenceDir: layout.evidenceRel ?? `evidence/${state.runId}`,
    verifiedAt: now,
    candidateSha256: precheck.candidateSha,
    deliverableSha256: precheck.candidateSha,
    acceptedGapIds: gapsSummary.acceptedGapIds,
  };
  // Completed state
  const completed = deepClone(base);
  const cpub = completed.stages[pubIdx];
  cpub.status = 'done';
  cpub.attempts = (cpub.attempts ?? 0) + 1;
  cpub.completedAt = now;
  cpub.lastOutcome = 'passed';
  cpub.lastSummary = `published ${deliverable.path} (${deliverable.bytes} bytes)`;
  cpub.lastChecks = [
    ...publishFailureChecks({ ok: true, type: 'publish-integrity', detail: 'approval subject == current candidate; target absent; dest hash verified', scope: { candidateSha256: precheck.candidateSha, targetExists: false }, now, seq: 1 }),
    ...publishFailureChecks({ ok: true, type: 'cleanup-check', detail: 'deliverables clean; evidence sealed at final revision; requirement hash matches', scope: { deliverables: 1 }, now, seq: 2 }),
  ];
  completed.currentStageIndex = completed.stages.length;
  completed.status = 'completed';
  completed.completedAt = now;
  completed.updatedAt = now;
  completed.deliverable = deliverable;
  completed.outcome = outcome;
  completed.revision = state.revision + 1;
  completed.dataRevisions = {
    ...state.dataRevisions,
    evidence: (state.dataRevisions?.evidence ?? 0) + 1,
  };
  // Approve-only fallback (for journal recovery when dest is missing/mismatched)
  const approveOnly = deepClone(base);
  const apub = approveOnly.stages[pubIdx];
  apub.status = 'current';
  apub.attempts = (apub.attempts ?? 0) + 1;
  apub.completedAt = null;
  apub.lastOutcome = 'failed';
  apub.lastSummary = `publish precondition failed: ${precheck?.code ?? 'PUBLISH_FAILED'}`;
  approveOnly.currentStageIndex = pubIdx;
  approveOnly.status = 'active';
  approveOnly.completedAt = null;
  approveOnly.deliverable = null;
  approveOnly.outcome = null;
  approveOnly.revision = state.revision + 1;
  approveOnly.updatedAt = now;
  approveOnly.dataRevisions = { ...state.dataRevisions, evidence: (state.dataRevisions?.evidence ?? 0) + 1 };
  return { completed, approveOnly, deliverable, outcome, humanApproval, mode };
}

async function computeAcceptanceSummary(runDir) {
  const trace = await readJsonIfExistsSafe(path.join(path.resolve(runDir), '50_final', 'traceability.json'));
  const rows = Array.isArray(trace?.rows) ? trace.rows : [];
  let met = 0; let partial = 0; let unmet = 0;
  for (const row of rows) {
    if (row?.status === 'met') met += 1;
    else if (row?.status === 'partial') partial += 1;
    else if (row?.status === 'unmet') unmet += 1;
  }
  return { met, partial, unmet, total: rows.length, metAll: rows.length > 0 && partial === 0 && unmet === 0 };
}

/** Build a failure check list for publish attempts recorded in state. */
export function publishFailureResultChecks({ code, failures, now }) {
  return publishFailureChecks({
    ok: false,
    type: code === 'PUBLISH_TARGET_EXISTS' || code === 'APPROVAL_SUBJECT_MISMATCH' || code === 'CLEAN_DELIVERABLE_FAILED' ? 'publish-integrity' : 'publish-integrity',
    detail: failures.length > 0 ? failures.map((f) => f.message).join('; ') : `publish failed: ${code}`,
    failures,
    scope: { code },
    now,
    seq: 1,
    code,
  });
}

/**
 * Commit an approve-only state (no publish). Used when publish preconditions
 * fail during `materials_approve(gate=final)` and on submit(publish) retry
 * failures. Records the approval (if not yet in state), approval stage done,
 * publish stage current + failed checks; revision +1.
 */
export async function commitApproveOnly({
  workspace,
  runDir,
  layout,
  state,
  requirement,
  workflow,
  approvalRecord = null,
  existingApproval = null,
  code,
  failures = [],
  now,
  clock,
  requestId = null,
  subjectDigest = null,
  stageId = null,
  result = null,
  evidenceHooks,
}) {
  let next;
  let pubIdx;
  if (approvalRecord) {
    next = applyApprovalToState({ state, approvalRecord, now });
    pubIdx = publishStageIndex(next);
  } else {
    next = deepClone(state);
    pubIdx = publishStageIndex(next);
    if (pubIdx === -1) throw new MaterialsError('DEF_INVALID_SEQUENCE', { message: '流程缺少 builtin-publish 阶段' });
    next.currentStageIndex = pubIdx;
    const pub = next.stages[pubIdx];
    pub.status = 'current';
    pub.startedAt = pub.startedAt ?? now;
  }
  const pub = next.stages[pubIdx];
  pub.attempts = (pub.attempts ?? 0) + 1;
  pub.completedAt = null;
  pub.lastOutcome = 'failed';
  pub.lastSummary = `publish failed: ${code}`;
  pub.lastChecks = publishFailureResultChecks({ code, failures, now });
  next.status = 'active';
  next.completedAt = null;
  next.deliverable = null;
  next.outcome = null;
  next.currentStageIndex = pubIdx;
  next.revision = state.revision + 1;
  next.updatedAt = now;
  next.dataRevisions = { ...state.dataRevisions, evidence: (state.dataRevisions?.evidence ?? 0) + 1 };
  const events = [];
  if (approvalRecord) {
    events.push({ type: 'approval/approved', runId: state.runId, revision: next.revision, gate: approvalRecord.gate, approvalId: approvalRecord.id, subjectHash: approvalRecord.subjectHash });
    events.push({ type: 'stage/completed', runId: state.runId, revision: next.revision, stageId: approvalRecord.stageId });
  }
  events.push({ type: 'publish/failed', runId: state.runId, revision: next.revision, code, failures: failures.map((f) => ({ code: f.code, message: f.message })) });
  const { commit } = await import('../journal.js');
  const idemRecord = requestId
    ? makeIdempotencyRecord({
      requestId,
      kind: approvalRecord ? 'approve' : 'submit',
      stageId: stageId ?? 'publish',
      subjectDigest: subjectDigest ?? hashCanonical({ stage: 'publish', approvalId: existingApproval?.id ?? approvalRecord?.id ?? null }),
      result: result ?? { ok: false, code, runId: state.runId, revision: next.revision, replayed: false },
      at: now,
    })
    : null;
  assertStateForCommit(next);
  const res = await commit(runDir, {
    kind: 'approve',
    newState: next,
    events,
    clock,
    ...(idemRecord ? { idempotency: { record: idemRecord } } : {}),
    rebuildEvidence: evidenceHooks.rebuildEvidence,
    upsertIdempotency: evidenceHooks.upsertIdempotency,
  });
  try {
    const { recordCheckAttempts: record } = await import('../evidence/build.js');
    await record(runDir, { stageId: 'publish', stageKind: 'builtin-publish', attempt: pub.attempts, outcome: 'failed', summary: pub.lastSummary, checks: pub.lastChecks, at: now, txId: res.txId });
  } catch {
    /* audit history is best-effort */
  }
  return { state: next, txId: res.txId, revision: next.revision };
}

async function writeTmpCandidate({ dest, tmp, file, candidateAbs, expectedSha, expectedBytes }) {
  await mkdir(tmp, { recursive: true });
  const bytes = await readFile(candidateAbs);
  if (bytes.length !== expectedBytes) throw new MaterialsError('APPROVAL_SUBJECT_MISMATCH', { message: '候选字节数在发布过程中发生变化' });
  await writeFileAtomic(path.join(tmp, file), bytes);
  const writtenSha = await hashFile(path.join(tmp, file));
  if (writtenSha !== expectedSha) throw new MaterialsError('APPROVAL_SUBJECT_MISMATCH', { message: '候选在复制到发布暂存区时发生变化（哈希不一致）' });
  return bytes.length;
}

/**
 * The single publish transaction. Caller holds the run lock and has already
 * recovered. Returns `{ok:true, state:newState, ...}` on success or
 * `{ok:false, precheck:true|false, code, failures}`; never writes state on
 * precheck failure.
 *
 * @param {object} input
 * @param {object|null} input.approvalRecord - NEW approval record (approve flow)
 * @param {object|null} input.existingApproval - approval already in state (retry flow)
 * @param {boolean} input.waived - notify/none flow (submit/approve non-final auto publish)
 * @param {object|null} input.idempotency - `{requestId, kind, stageId, subjectDigest, result}`
 */
export async function publishCommit({
  workspace,
  runDir,
  layout,
  state,
  requirement,
  workflow,
  approvalRecord = null,
  existingApproval = null,
  waived = false,
  idempotency = null,
  preparedState = null,
  lease = null,
  preset = null,
  extraEvents = [],
  now,
  clock,
}) {
  const approval = approvalRecord ?? existingApproval ?? null;
  const pre = await checkPublishPreconditions({ runDir, layout, state, requirement, workflow, preset, approval, waived });
  if (!pre.ok) {
    return { ok: false, precheck: true, code: pre.code, failures: pre.failures, subjects: pre.subjects };
  }
  const { completed, approveOnly, deliverable, outcome } = await buildPublishedNewState({
    runDir, layout, state, requirement, workflow, approvalRecord, existingApproval, waived, now, precheck: pre, preparedState,
  });
  // NB-R11: never persist/derive evidence for an inconsistent completed state.
  assertStateForCommit(completed);
  const pubIdx = publishStageIndex(completed);
  const dest = layout.deliverablesDir;
  const tmp = path.join(path.dirname(dest), `.tmp-publish-${state.runId}-${randomUUID().slice(0, 8)}`);
  const files = [{ path: requirement.deliverable.file, sha256: pre.candidateSha, bytes: pre.candidateBytes }];
  const candidateAbs = path.join(path.resolve(runDir), '50_final', 'candidate', requirement.deliverable.file);
  try {
    await writeTmpCandidate({ dest, tmp, file: requirement.deliverable.file, candidateAbs, expectedSha: pre.candidateSha, expectedBytes: pre.candidateBytes });
  } catch (err) {
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
    return { ok: false, precheck: true, code: err?.code === 'APPROVAL_SUBJECT_MISMATCH' ? 'APPROVAL_SUBJECT_MISMATCH' : 'PUBLISH_FAILED', failures: [{ code: 'PUBLISH_FAILED', message: err?.message ?? String(err) }], subjects: pre.subjects };
  }
  const events = [...extraEvents];
  if (approvalRecord) {
    events.push({ type: 'approval/approved', runId: state.runId, revision: completed.revision, gate: approvalRecord.gate, approvalId: approvalRecord.id, subjectHash: approvalRecord.subjectHash });
    events.push({ type: 'stage/completed', runId: state.runId, revision: completed.revision, stageId: approvalRecord.stageId });
  }
  events.push({ type: 'stage/completed', runId: state.runId, revision: completed.revision, stageId: 'publish' });
  events.push({ type: 'publish/completed', runId: state.runId, revision: completed.revision, dest, files, humanApproval: outcome.humanApproval, approvalId: approval?.id ?? null });
  events.push({ type: 'run/completed', runId: state.runId, revision: completed.revision, status: 'completed' });
  const txId = randomUUID();
  const journal = {
    txId,
    kind: 'publish',
    targetRevision: completed.revision,
    newState: completed,
    publish: {
      dest,
      tmp,
      files,
      approvalRecord: approvalRecord ?? null,
      approveOnlyState: approveOnly,
      ...(idempotency?.requestId
        ? {
          approveOnlyIdempotency: {
            record: makeIdempotencyRecord({
              requestId: idempotency.requestId,
              kind: idempotency.kind ?? 'approve',
              stageId: idempotency.stageId ?? 'publish',
              subjectDigest: idempotency.subjectDigest ?? hashCanonical({ approvalId: approval?.id ?? null, stage: 'publish' }),
              result: { ok: false, code: 'PUBLISH_FAILED', runId: state.runId, revision: approveOnly.revision, replayed: false },
              at: now,
            }),
          },
        }
        : {}),
    },
    events,
    dataRevisions: completed.dataRevisions,
    ...(idempotency?.requestId
      ? { idempotency: { record: makeIdempotencyRecord({ requestId: idempotency.requestId, kind: idempotency.kind ?? 'approve', stageId: idempotency.stageId ?? 'publish', subjectDigest: idempotency.subjectDigest ?? hashCanonical({ approvalId: approval?.id ?? null }), result: idempotency.result ?? null, at: now }) } }
      : {}),
  };
  // 1. Intent journal (fsync). beginJournal emits after-publish-journal fault.
  await assertLeaseOwned(lease);
  await beginJournal(runDir, journal, { fsync: true, clock });
  // 2. Atomic visibility of deliverables/<req-id>/.
  await (await import('../fsx.js')).fault('before-publish-rename', { target: 'publish' });
  await assertLeaseOwned(lease);
  try {
    await renameWithRetry(tmp, dest, { retries: 5 });
  } catch (err) {
    // Publish never became visible: roll back tmp + journal, no state write.
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
    await removeJournal(runDir, { injectFault: false }).catch(() => {});
    return { ok: false, precheck: false, code: 'PUBLISH_FAILED', failures: [{ code: 'PUBLISH_FAILED', message: `rename tmp→dest 失败：${err?.message ?? String(err)}` }], subjects: pre.subjects, txId };
  }
  await (await import('../fsx.js')).fault('after-publish-rename', { target: 'publish' });
  // 3. Verify dest file set + hashes against journal.files.
  const verdict = await verifyPublishFiles(journal);
  if (!verdict || verdict.status !== 'ok') {
    let moved = null;
    try {
      moved = await movePublishFailed(runDir, journal);
    } catch {
      moved = null;
    }
    await removeJournal(runDir, { injectFault: false }).catch(() => {});
    await appendEventsIdempotent(runDir, [{ type: 'publish/failed', runId: state.runId, revision: null, details: { dest, verdict, movedTo: moved?.to ?? null } }], { txId: `${txId}:failed`, clock }).catch(() => {});
    return { ok: false, precheck: false, code: 'PUBLISH_VERIFY_FAILED', failures: [{ code: 'PUBLISH_VERIFY_FAILED', message: `发布后哈希复核失败：${verdict?.reason ?? 'unknown'}；dest 已隔离到 publish-failed/` }], subjects: pre.subjects, txId, moved };
  }
  // 4. Seal evidence at final revision (before state commit; roll-forward idempotent).
  const { buildEvidenceForState } = await import('../evidence/build.js');
  const { fault } = await import('../fsx.js');
  await assertLeaseOwned(lease);
  await fault('before-publish-evidence', { target: 'publish' });
  await buildEvidenceForState({ workspace, runDir, layout, state: completed, requirement, seal: true, clock });
  await fault('after-publish-evidence', { target: 'publish' });
  // 5. THE state commit point (completed, revision+1).
  await assertLeaseOwned(lease);
  await fault('before-publish-state', { target: 'publish' });
  await writeState(runDir, completed, { fsync: true });
  await fault('after-publish-state', { target: 'publish' });
  // 6. Audit events (txId idempotent).
  await appendEventsIdempotent(runDir, events, { txId, clock });
  // 7. Idempotency.
  if (journal.idempotency?.record) await applyJournalIdempotency(runDir, journal);
  // 8. End of transaction.
  await removeJournal(runDir);
  try {
    await recordCheckAttempts(runDir, {
      stageId: 'publish',
      stageKind: 'builtin-publish',
      attempt: completed.stages[pubIdx].attempts,
      outcome: 'passed',
      summary: completed.stages[pubIdx].lastSummary,
      checks: completed.stages[pubIdx].lastChecks,
      at: now,
      txId,
    });
  } catch {
    /* audit history is best-effort */
  }
  return {
    ok: true,
    precheck: false,
    txId,
    state: completed,
    revision: completed.revision,
    deliverable,
    outcome,
    approvalRecord: approvalRecord ?? existingApproval ?? null,
    subjects: pre.subjects,
    files,
  };
}

export { publishFailureChecks, applyApprovalToState };
