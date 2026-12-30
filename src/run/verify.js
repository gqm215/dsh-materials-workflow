/**
 * Minimal independent-verification protocol for the run control plane
 * (spec §6.7, §6.2.3). Full materials_verify/report validation/rubric recompute
 * is PR-07; this module implements what the verify stage needs to be reachable
 * end-to-end:
 *   - VT task claim/submit/next/status with role isolation
 *     (claim records `verifierSessionIds`; producer/owner are rejected)
 *   - subject computation + stale detection (`VERIFY_SUBJECT_STALE`)
 *   - report shape validation (non-vacuous scope, domains ⊇ covers,
 *     keyClaims/acceptance coverage, open blocking/major rules)
 *   - aggregated `40_verify/report.json`
 *
 * VT claim/submit are DATA writes: they advance `state.dataRevisions.board` and
 * `board.revision`, NEVER `state.revision` (B-02/RB-3).
 */

import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { hashFile, hashText, readJsonIfExists, writeJsonAtomic, writeFileAtomic, jsonText, pathExists } from '../fsx.js';
import { withRunLock } from '../lock.js';
import { MaterialsError } from '../errors.js';
import { nowIso } from '../time.js';
import { appendEventsIdempotent, readState, writeState } from '../journal.js';
import { computeVerifySubject } from './verify-subject.js';
import { computeScopeHash, listVerifyTasks, patchBoardTask, readBoard, reopenVerifyTasks, verifyReportFile, verificationsDir, writeBoard } from './board-lite.js';
import { verifyFreshness } from './verify-freshness.js';
import { currentStage } from './stage-plan.js';
import { deepClone, deepEqual, hashCanonical, isPlainObject } from './util.js';
import { findRunDir, loadRunForRead, assertWritableRun } from './resolve.js';
import { recoverRunLocked } from './recover.js';
import { assertSnapshotIntegrity } from './snapshot-integrity.js';
import { assertLeaseOwned, assertStateForCommit } from './guards.js';
import { RUN_PATHS } from '../constants.js';
import { computeKeyClaims } from '../ledger/claims.js';
import { domainCounterSatisfied, domainCounterKeys, scopeCounterIssues } from '../board/verify-rules.js';

export { computeVerifySubject };

export const VERIFY_SCHEMA_VERSION = 2;
export const VERIFY_REPORT_KIND = 'materials-workflow/verification-report';
export const VERIFY_AGGREGATE_KIND = 'materials-workflow/verification-report-aggregate';
export const VERIFY_VERDICTS = Object.freeze(['pass', 'revise']);
export const VERIFY_KEY_CLAIM_VERDICTS = Object.freeze(['confirmed', 'contradicted', 'insufficient']);
export const VERIFY_ACCEPTANCE_VERDICTS = Object.freeze(['met', 'partial', 'unmet']);
export const FINDING_SEVERITIES = Object.freeze(['blocking', 'major', 'minor', 'note']);
export const VERIFY_LEASE_MS = 10 * 60 * 1000;

function isIso(v) {
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v);
}

export function openBlockingOrMajor(report) {
  return (report?.findings ?? []).filter((f) => {
    const sev = f?.severity;
    const status = f?.status ?? 'open';
    return (sev === 'blocking' || sev === 'major') && status !== 'resolved' && status !== 'closed' && status !== 'accepted';
  });
}

export async function readVerificationReport(runDir, taskId) {
  try {
    return await readJsonIfExists(verifyReportFile(runDir, taskId));
  } catch {
    return undefined;
  }
}

export async function readVerificationReports(runDir, board) {
  const out = [];
  for (const task of listVerifyTasks(board)) {
    // eslint-disable-next-line no-await-in-loop -- small fixed list
    const report = await readVerificationReport(runDir, task.id);
    out.push({ task, report });
  }
  return out;
}

/**
 * Validate a verification report's structure and coverage (not subjects; the
 * caller compares subjects against the engine recomputation). Returns
 * `{ok, errors:[{code, message, ref?}], openBlockingMajor}`.
 */
export function validateReportShape(report, { task = null, runId = null, requirement = null, actorSessionId = null, keyClaims = null } = {}) {
  const errors = [];
  const push = (code, message, ref) => errors.push({ code, message, ...(ref ? { ref } : {}) });
  if (!isPlainObject(report)) return { ok: false, errors: [{ code: 'VERIFY_REPORT_INVALID', message: 'report 必须是对象' }], openBlockingMajor: 0 };
  if (report.schemaVersion !== 2) push('VERIFY_REPORT_INVALID', 'report.schemaVersion 必须为 2');
  if (report.kind !== VERIFY_REPORT_KIND) push('VERIFY_REPORT_INVALID', `report.kind 必须为 ${VERIFY_REPORT_KIND}`);
  if (runId && report.runId !== runId) push('VERIFY_REPORT_INVALID', `report.runId 必须为 ${runId}`);
  if (task) {
    if (report.taskId !== task.id) push('VERIFY_REPORT_INVALID', `report.taskId 必须为 ${task.id}`);
    if (report.role !== task.role) push('VERIFY_REPORT_INVALID', `report.role 必须为 ${task.role}`);
  }
  if (actorSessionId && report.verifier?.sessionId !== actorSessionId) {
    push('VERIFY_REPORT_INVALID', 'report.verifier.sessionId 必须等于提交会话（不得代交）');
  }
  if (!Array.isArray(report.domains)) push('VERIFY_REPORT_INVALID', 'report.domains 必须是数组');
  else if (task && Array.isArray(task.covers)) {
    for (const d of task.covers) if (!report.domains.includes(d)) push('VERIFY_SCOPE_MISMATCH', `report.domains 未覆盖任务领域 ${d}`, d);
  }
  if (!VERIFY_VERDICTS.includes(report.verdict)) push('VERIFY_REPORT_INVALID', `report.verdict 必须是 pass|revise（实际 ${String(report.verdict)}）`);
  if (report.independent !== true) push('VERIFY_REPORT_INVALID', 'report.independent 必须为 true');
  const scope = report.scope;
  if (!isPlainObject(scope)) {
    push('VACUOUS_VERIFICATION', 'report.scope 缺失（不得只写 verdict pass 而无范围）');
  } else {
    if (typeof scope.method !== 'string' || scope.method.trim().length === 0) push('VACUOUS_VERIFICATION', 'report.scope.method 不能为空');
    if (!isPlainObject(scope.checked)) {
      push('VACUOUS_VERIFICATION', 'report.scope.checked 缺失');
    } else {
      const positive = Object.entries(scope.checked).filter(([, v]) => Number.isFinite(v) && v > 0);
      if (positive.length === 0) push('VACUOUS_VERIFICATION', 'report.scope.checked 没有任何 >0 的检查计数');
      const domains = Array.isArray(report.domains) ? report.domains : [];
      for (const d of domains) {
        if (!domainCounterSatisfied(scope.checked, d)) push('VACUOUS_VERIFICATION', `领域 ${d} 的 scope.checked 计数必须 >0（0 计数的领域不得通过；可用计数键：${domainCounterKeys(d).join('/')}）`, d);
      }
    }
    if (scope.notChecked !== undefined && !Array.isArray(scope.notChecked)) push('VERIFY_REPORT_INVALID', 'scope.notChecked 必须是数组');
    if (Array.isArray(scope.notChecked) && scope.notChecked.length > 0 && report.verdict === 'pass') {
      push('VACUOUS_VERIFICATION', 'scope.notChecked 非空时不得 verdict=pass');
    }
  }
  const findings = Array.isArray(report.findings) ? report.findings : [];
  if (!Array.isArray(report.findings)) push('VERIFY_REPORT_INVALID', 'report.findings 必须是数组');
  for (const f of findings) {
    if (!isPlainObject(f)) { push('VERIFY_REPORT_INVALID', 'findings 每项必须是对象'); continue; }
    if (!FINDING_SEVERITIES.includes(f.severity)) push('VERIFY_REPORT_INVALID', `finding severity 非法：${String(f.severity)}`);
    if (typeof f.issue !== 'string' || f.issue.trim().length === 0) push('VERIFY_REPORT_INVALID', `finding ${String(f.id ?? '?')} 缺少 issue`);
  }
  // keyClaims
  const kc = Array.isArray(report.keyClaims) ? report.keyClaims : [];
  if (report.keyClaims !== undefined && !Array.isArray(report.keyClaims)) push('VERIFY_REPORT_INVALID', 'report.keyClaims 必须是数组');
  const kcSeen = new Map();
  for (const entry of kc) {
    if (!isPlainObject(entry) || typeof entry.claimId !== 'string') { push('VERIFY_REPORT_INVALID', 'keyClaims 条目需要 claimId'); continue; }
    if (!VERIFY_KEY_CLAIM_VERDICTS.includes(entry.verdict)) push('VERIFY_REPORT_INVALID', `keyClaims ${entry.claimId} 的 verdict 非法：${String(entry.verdict)}`);
    if (kcSeen.has(entry.claimId)) push('VERIFY_REPORT_INVALID', `keyClaims 中 ${entry.claimId} 重复`);
    kcSeen.set(entry.claimId, entry);
  }
  // acceptance
  const acc = Array.isArray(report.acceptance) ? report.acceptance : [];
  if (report.acceptance !== undefined && !Array.isArray(report.acceptance)) push('VERIFY_REPORT_INVALID', 'report.acceptance 必须是数组');
  const accSeen = new Map();
  for (const entry of acc) {
    if (!isPlainObject(entry) || typeof entry.id !== 'string') { push('VERIFY_REPORT_INVALID', 'acceptance 条目需要 id'); continue; }
    if (!VERIFY_ACCEPTANCE_VERDICTS.includes(entry.verdict)) push('VERIFY_REPORT_INVALID', `acceptance ${entry.id} 的 verdict 非法：${String(entry.verdict)}`);
    if (typeof entry.evidence !== 'string' || entry.evidence.trim().length === 0) push('VERIFY_REPORT_INVALID', `acceptance ${entry.id} 缺少 evidence`);
    if (accSeen.has(entry.id)) push('VERIFY_REPORT_INVALID', `acceptance 中 ${entry.id} 重复`);
    accSeen.set(entry.id, entry);
  }
  const domains = Array.isArray(report.domains) ? report.domains : [];
  const keys = keyClaims ?? null;
  if (domains.includes('claims') && keys) {
    for (const id of keys) {
      if (!kcSeen.has(id)) push('VERIFY_KEY_CLAIM_UNCOVERED', `claims 域报告未覆盖关键结论 ${id}`, id);
    }
  }
  if (domains.includes('traceability') && requirement) {
    for (const a of requirement.acceptance ?? []) {
      if (!accSeen.has(a.id)) push('VERIFY_ACCEPTANCE_UNCOVERED', `traceability 域报告未覆盖验收项 ${a.id}`, a.id);
    }
  }
  for (const entry of kc.values()) {
    if ((entry.verdict === 'contradicted' || entry.verdict === 'insufficient') && !findings.some((f) => (f.severity === 'blocking' || f.severity === 'major'))) {
      push('VERIFY_FINDING_REQUIRED', `关键结论 ${entry.claimId} 为 ${entry.verdict}，必须伴随 blocking/major finding`, entry.claimId);
    }
  }
  const openBM = openBlockingOrMajor(report);
  if (report.verdict === 'pass' && openBM.length > 0) {
    push('VERIFY_FINDING_REQUIRED', `verdict=pass 但存在 ${openBM.length} 条 open blocking/major finding`);
  }
  if (report.verdict === 'pass') {
    for (const entry of kc.values()) {
      if (entry.verdict !== 'confirmed') push('VERIFY_KEY_CLAIM_NOT_CONFIRMED', `关键结论 ${entry.claimId} 为 ${entry.verdict}，不得 pass`, entry.claimId);
    }
    for (const entry of acc.values()) {
      if (entry.verdict === 'unmet') push('ACCEPTANCE_STATUS_CONFLICT', `验收项 ${entry.id} 为 unmet，verdict 不得为 pass（未达成项必须由人工审批披露）`, entry.id);
    }
  }
  // traceability/coverage scope counters must match the requirement/ledger
  // when the corresponding domain is claimed (engine checks structure only).
  if (isPlainObject(scope) && isPlainObject(scope.checked)) {
    for (const issue of scopeCounterIssues({ scope, domains, requirement })) push(issue.code, issue.message, issue.ref);
  }
  if (report.rubric !== undefined && report.rubric !== null) {
    if (!isPlainObject(report.rubric)) push('VERIFY_REPORT_INVALID', 'report.rubric 必须是对象或 null');
    else {
      if (!isPlainObject(report.rubric.scores)) push('VERIFY_REPORT_INVALID', 'report.rubric.scores 必须是对象');
      if (report.rubric.verdict !== undefined && !['pass', 'fail'].includes(report.rubric.verdict)) push('VERIFY_REPORT_INVALID', 'report.rubric.verdict 必须是 pass|fail');
    }
  }
  return { ok: errors.length === 0, errors, openBlockingMajor: openBM.length };
}

/** Validate the rubric report against the effective rubric (engine recompute). */
export function validateRubricReport(report, rubric, { openBlockingMajor = 0 } = {}) {
  const issues = [];
  if (!isPlainObject(rubric) || !Array.isArray(rubric.dimensions)) return { ok: true, issues, applicable: false, computed: null };
  const rb = report?.rubric;
  if (!isPlainObject(rb)) return { ok: false, issues: [{ code: 'RUBRIC_MISSING', message: '流程声明了 rubric，但未提交 rubric 评分' }], applicable: true, computed: null };
  const dims = rubric.dimensions.map((d) => d.id);
  const scores = isPlainObject(rb.scores) ? rb.scores : {};
  const weights = isPlainObject(rubric.weights) ? rubric.weights : Object.fromEntries(rubric.dimensions.map((d) => [d.id, d.weight]));
  const thresholds = { ...(rubric.thresholds ?? {}) };
  if (rb.thresholds && isPlainObject(rb.thresholds)) {
    for (const k of ['minDimension', 'weightedAverage', 'blockingFindings', 'requireAllDimensions']) {
      if (rb.thresholds[k] !== undefined) thresholds[k] = rb.thresholds[k];
    }
  }
  const scaleMin = rubric.scale?.min ?? 1;
  const scaleMax = rubric.scale?.max ?? 5;
  let weightedSum = 0;
  let weightTotal = 0;
  for (const id of dims) {
    const v = scores[id];
    if (!Number.isInteger(v) || v < scaleMin || v > scaleMax) {
      issues.push({ code: 'RUBRIC_SCORE_INVALID', message: `rubric 维度 ${id} 缺少分数或超出 ${scaleMin}..${scaleMax}（收到 ${JSON.stringify(v)}）`, ref: id });
      continue;
    }
    const w = Number(weights[id] ?? 0);
    weightedSum += w * v;
    weightTotal += w;
  }
  for (const id of Object.keys(scores)) if (!dims.includes(id)) issues.push({ code: 'RUBRIC_SCORE_INVALID', message: `rubric 出现未知维度：${id}`, ref: id });
  const computedAvg = weightTotal > 0 ? weightedSum / weightTotal : 0;
  const minDim = Number(thresholds.minDimension ?? scaleMin);
  const minAvg = Number(thresholds.weightedAverage ?? 0);
  const maxBlocking = Number(thresholds.blockingFindings ?? 0);
  if (thresholds.requireAllDimensions !== false && dims.some((id) => !Number.isInteger(scores[id]))) {
    issues.push({ code: 'RUBRIC_SCORE_MISSING', message: 'requireAllDimensions=true：必须给全部维度打分' });
  }
  if (dims.some((id) => Number.isInteger(scores[id]) && scores[id] < minDim)) issues.push({ code: 'RUBRIC_THRESHOLD_FAILED', message: `存在维度分数低于 minDimension=${minDim}` });
  if (computedAvg < minAvg) issues.push({ code: 'RUBRIC_THRESHOLD_FAILED', message: `引擎重算加权均分 ${computedAvg.toFixed(3)} < 阈值 ${minAvg}` });
  if (openBlockingMajor > maxBlocking) issues.push({ code: 'RUBRIC_THRESHOLD_FAILED', message: `open blocking/major finding 数 ${openBlockingMajor} > blockingFindings=${maxBlocking}` });
  if (rb.verdict === 'pass' && issues.length > 0) issues.push({ code: 'RUBRIC_VERDICT_CONTRADICTION', message: 'rubric 自报 verdict=pass 与引擎重算阈值/分数矛盾' });
  return {
    ok: issues.length === 0,
    issues,
    applicable: true,
    computed: { weightedAverage: Number(computedAvg.toFixed(4)), reportedWeightedAverage: rb.weightedAverage ?? null, thresholds, scores, rubricId: rubric.id ?? rb.rubricId ?? null, rubricVersion: rubric.version ?? rb.rubricVersion ?? null },
  };
}

/**
 * Build the aggregate verification report (§6.7.3) and its canonical text.
 * Reads board + VT reports + claims + traceability + gaps. Returns
 * `{report, text, sha256, staleTaskIds}`.
 */
export async function buildVerificationAggregate({ runDir, state, workflow, requirement, board, now }) {
  const vt = listVerifyTasks(board);
  const reports = [];
  const staleTaskIds = [];
  const conflicts = [];
  const tasks = [];
  let claimsRows = [];
  try {
    const claimsText = await readFile(path.join(runDir, '20_corpus', 'claims.jsonl'), 'utf8');
    claimsRows = claimsText.split('\n').filter((l) => l.trim()).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch {
    claimsRows = [];
  }
  const keyClaims = await computeKeyClaims(runDir, { claims: claimsRows });
  for (const task of vt) {
    // eslint-disable-next-line no-await-in-loop
    const report = await readVerificationReport(runDir, task.id);
    let reportSha256 = null;
    try {
      reportSha256 = await hashFile(verifyReportFile(runDir, task.id));
    } catch {
      reportSha256 = null;
    }
    const override = task.claim?.subject?.boardRevision ?? task.subject?.boardRevision ?? null;
    // eslint-disable-next-line no-await-in-loop
    const subject = await computeVerifySubject({ runDir, requirement, state, board, boardRevisionOverride: override ?? board.revision });
    const subjectMatches = Boolean(report && isPlainObject(report.subjects) && deepEqual(report.subjects, subject));
    if (!subjectMatches && task.status === 'done') staleTaskIds.push(task.id);
    tasks.push({
      id: task.id,
      taskDefId: task.taskDefId ?? task.coversTaskDefId ?? null,
      role: task.role,
      covers: task.covers ?? [],
      status: task.status,
      attempts: task.attempts ?? 0,
      claimSessionId: task.claim?.sessionId ?? null,
      subjects: report?.subjects ?? null,
      reportSha256,
      verdict: report?.verdict ?? null,
      findings: report?.findings ?? [],
    });
    if (report) reports.push({ task, report, reportSha256, subject, subjectMatches });
  }
  const findings = [];
  for (const { task, report } of reports) for (const f of report.findings ?? []) findings.push({ ...f, taskId: task.id });
  const acceptanceMap = new Map();
  for (const a of requirement.acceptance ?? []) acceptanceMap.set(a.id, { id: a.id, verdicts: [] });
  for (const { task, report } of reports) {
    for (const a of report.acceptance ?? []) {
      if (!acceptanceMap.has(a.id)) acceptanceMap.set(a.id, { id: a.id, verdicts: [] });
      acceptanceMap.get(a.id).verdicts.push({ taskId: task.id, ...a });
    }
  }
  const keyClaimMap = new Map();
  for (const id of keyClaims) keyClaimMap.set(id, { claimId: id, verdicts: [] });
  for (const { task, report } of reports) {
    for (const kc of report.keyClaims ?? []) {
      if (!keyClaimMap.has(kc.claimId)) keyClaimMap.set(kc.claimId, { claimId: kc.claimId, verdicts: [] });
      keyClaimMap.get(kc.claimId).verdicts.push({ taskId: task.id, ...kc });
    }
  }
  const rubricReport = reports.find((r) => r.report.rubric)?.report ?? null;
  const criticalDomains = workflow?.verification?.criticalDomains ?? [];
  const report = {
    schemaVersion: 2,
    kind: VERIFY_AGGREGATE_KIND,
    runId: state.runId,
    generatedAt: now,
    generatedFromRevision: state.revision,
    criticalDomains,
    tasks,
    keyClaims: [...keyClaimMap.values()],
    acceptance: [...acceptanceMap.values()],
    findings,
    rubric: rubricReport?.rubric ?? null,
    conflicts,
    staleTaskIds,
  };
  report.reportSha256 = hashCanonical(report);
  const text = jsonText(report);
  return { report, text, sha256: hashText(text), staleTaskIds };
}

export async function writeVerificationAggregate({ runDir, aggregate }) {
  const file = path.join(runDir, '40_verify', 'report.json');
  await writeJsonAtomic(file, aggregate.report);
  return { file, sha256: aggregate.sha256, bytes: Buffer.byteLength(aggregate.text, 'utf8') };
}

/** Briefing for a VT task (`40_verify/verifications/<VT>.briefing.md`). */
export function buildVerifyBriefing({ task, state, workflow, requirement }) {
  const lines = [
    `# 独立验证任务 ${task.id}（${task.coversTaskDefId ?? task.taskDefId ?? task.id}）`,
    '',
    `- runId: ${state.runId}`,
    `- taskId: ${task.id}`,
    `- role: ${task.role}`,
    `- covers: ${(task.covers ?? []).join(', ')}`,
    `- 候选: 50_final/candidate/${requirement.deliverable.file}`,
    `- 侧车: 50_final/deliverable.txt`,
    `- 最终追踪: 50_final/traceability.json`,
    `- final-map: 50_final/final-map.json`,
    `- 报告写入: 40_verify/verifications/${task.id}.json（通过 materials_verify submit 提交，勿直接写文件）`,
    '',
    '## 检查清单',
    '',
    task.instructions || '（无额外指令）',
    '',
    '## 边界',
    '',
    '- 不得修改任何生产文件/账本/证据；验证者与生产者会话隔离。',
    '- 先 `materials_verify({run, action:"claim", taskId})`，再 `materials_verify({run, action:"submit", taskId, report})`。',
    '- 报告必须含 scope（checked 计数 >0、roots 非空）、subjects（与 claim 返回一致）、verdict、findings、keyClaims、acceptance。',
    '',
  ];
  return lines.join('\n');
}

/** Write briefing markdown files for all materialized VT tasks. */
export async function writeVerifyBriefings({ runDir, state, workflow, requirement, board }) {
  const vt = listVerifyTasks(board);
  const written = [];
  for (const task of vt) {
    const text = buildVerifyBriefing({ task, state, workflow, requirement });
    const file = path.join(verificationsDir(runDir), `${task.id}.briefing.md`);
    // eslint-disable-next-line no-await-in-loop
    await writeFileAtomic(file, text);
    written.push({ taskId: task.id, path: `40_verify/verifications/${task.id}.briefing.md` });
  }
  return written;
}

function roleError(code, message, details) {
  return new MaterialsError(code, { message, ...(details ? { details } : {}) });
}

function assertVerifierRole(state, actor, { forSubmit = false } = {}) {
  if (actor.sessionId === state.ownerSessionId) throw roleError('NOT_A_VERIFIER', 'owner 不得 claim/submit 验证任务（owner 恒为生产者）');
  if ((state.actors?.producerSessionIds ?? []).includes(actor.sessionId)) {
    throw roleError('VERIFIER_IS_PRODUCER', `会话 ${actor.sessionId} 已在 producerSessionIds 中，不能作为验证者`);
  }
  if (state.status !== 'active') throw roleError('RUN_NOT_ACTIVE', `run 状态为 ${state.status}，验证操作仅在 active 时可用`);
  if (forSubmit && !(state.actors?.verifierSessionIds ?? []).includes(actor.sessionId)) {
    throw roleError('NOT_A_VERIFIER', '该会话尚未 claim 任何验证任务');
  }
}

function currentIsVerify(state) {
  return currentStage(state)?.kind === 'verify';
}

async function readLockedState(runDir) {
  return readState(runDir, { allowMissing: false });
}

async function appendDataEvent(runDir, event, clock) {
  try {
    await appendEventsIdempotent(runDir, [event], { txId: event.txId ?? randomUUID(), clock });
  } catch {
    /* audit may lag; data writes are authoritative via board/state */
  }
}

function verifyNextActions(state, board, actor) {
  const tasks = listVerifyTasks(board);
  const ready = tasks.filter((t) => t.status === 'ready');
  const mine = tasks.filter((t) => t.status === 'claimed' && t.claim?.sessionId === actor.sessionId);
  return { ready, mine, done: tasks.filter((t) => t.status === 'done') };
}

/**
 * BL-4b: production bytes changed after verification passed. A verifier asking
 * to claim while the run is waiting at final approval must be able to re-verify
 * the current bytes (ADR-0009: modifying a product artifact invalidates old
 * verification and requires re-verification). If the done VTs no longer bind
 * to the current candidate/sidecar (or a VT is not done), roll the stages from
 * verify onward back to verify (same shape as assertFinalGateFresh), invalidate
 * the in-progress final confirmation, and reopen the stale/tampered VTs (claim
 * cleared, old report archived, attempts kept). Nothing is rolled back when the
 * verification still matches the current bytes.
 */
async function rollbackToVerifyForStaleClaim({ runDir, state, workflow, requirement, now, lease, clock }) {
  if (currentIsVerify(state)) return state;
  // A pending reconfirm is cleared only by materials_approve(gate=change),
  // which itself performs the stage rollback + VT reopen (NB-R1). A verifier
  // claim must not bypass that confirmation path.
  if (state.reconfirm) return state;
  const cur = currentStage(state);
  const verifyDef = (workflow?.stages ?? []).find((s) => s && s.kind === 'verify');
  if (!verifyDef || !cur || cur.kind !== 'approval') return state;
  const verifyIdx = state.stages.findIndex((s) => s.id === verifyDef.id);
  if (verifyIdx === -1 || state.currentStageIndex <= verifyIdx) return state;
  const board = await readBoard(runDir, { runId: state.runId });
  const vts = listVerifyTasks(board);
  if (vts.length === 0) return state;
  const fresh = await verifyFreshness({ runDir, state, requirement, board });
  const hasPending = vts.some((t) => t.status !== 'done');
  if (fresh.ok && !hasPending) return state;
  const reopenIds = [...new Set([...fresh.staleTaskIds, ...fresh.tamperedTaskIds])];
  const nextState = deepClone(state);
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
  nextState.updatedAt = now;
  const reopened = reopenIds.length > 0
    ? await reopenVerifyTasks({ runDir, runId: state.runId, ids: reopenIds, now })
    : { changed: false, board };
  if (reopened.changed) nextState.dataRevisions = { ...state.dataRevisions, board: reopened.board.revision };
  await assertLeaseOwned(lease);
  assertStateForCommit(nextState);
  await writeState(runDir, nextState);
  await appendDataEvent(runDir, { type: 'stage/reopened', runId: state.runId, revision: state.revision, stageId: verifyDef.id, reason: 'claim-stale-verification', fromStageIndex: state.currentStageIndex }, clock);
  if (reopened.changed) await appendDataEvent(runDir, { type: 'verify/reopened', runId: state.runId, revision: state.revision, taskIds: reopenIds, reason: 'claim-stale-verification' }, clock);
  return nextState;
}

async function doClaim({ runDir, state, actor, args, clock, now, lease = null, nowMs = Date.now(), workflow = null, requirement = null }) {
  assertVerifierRole(state, actor);
  state = await rollbackToVerifyForStaleClaim({ runDir, state, workflow, requirement, now, lease, clock });
  if (!currentIsVerify(state)) throw roleError('TASK_NOT_CLAIMABLE', `当前阶段不是 verify（当前 ${currentStage(state)?.id ?? '?'}），不能 claim VT`);
  let board = await readBoard(runDir, { runId: state.runId });
  let task;
  if (typeof args.taskId === 'string' && args.taskId.length > 0) {
    task = listVerifyTasks(board).find((t) => t.id === args.taskId);
    if (!task) throw roleError('TASK_NOT_CLAIMABLE', `验证任务不存在：${args.taskId}`);
  } else {
    task = listVerifyTasks(board).find((t) => t.status === 'ready') ?? null;
    if (!task) {
      const mine = listVerifyTasks(board).find((t) => t.status === 'claimed' && t.claim?.sessionId === actor.sessionId);
      if (!mine) throw roleError('TASK_NOT_CLAIMABLE', '没有可认领的验证任务（可能已被认领或尚未物化）');
      task = mine;
    }
  }
  const leaseMs = VERIFY_LEASE_MS;
  const existing = task.claim;
  const expired = existing && typeof existing.leaseExpiresAt === 'string' ? Date.parse(existing.leaseExpiresAt) <= nowMs : false;
  if (task.status === 'done') throw roleError('TASK_NOT_CLAIMABLE', `验证任务 ${task.id} 已完成`);
  if (task.status === 'claimed' && existing && existing.sessionId !== actor.sessionId && !expired) {
    throw roleError('TASK_ALREADY_CLAIMED', `验证任务 ${task.id} 已被 ${existing.sessionId} 认领`, { taskId: task.id, holder: existing.sessionId });
  }
  const renew = task.status === 'claimed' && existing && existing.sessionId === actor.sessionId;
  const override = renew ? (existing.subject?.boardRevision ?? null) : null;
  const subject = await computeVerifySubject({ runDir, requirement: null, state, board, boardRevisionOverride: override });
  if (!renew) {
    task.attempts = (task.attempts ?? 0) + 1;
    task.status = 'claimed';
    task.claim = {
      sessionId: actor.sessionId,
      agentKind: actor.agentKind ?? 'worker',
      claimedAt: now,
      heartbeatAt: now,
      leaseExpiresAt: new Date(nowMs + leaseMs).toISOString(),
      leaseMs,
      attempt: task.attempts,
      subject,
    };
    task.subject = subject;
    board.history.push({ at: now, taskId: task.id, action: 'claim', actor: { sessionId: actor.sessionId }, detail: { attempt: task.attempts, takeover: Boolean(existing && existing.sessionId !== actor.sessionId) } });
  } else {
    existing.heartbeatAt = now;
    existing.leaseExpiresAt = new Date(nowMs + leaseMs).toISOString();
    task.subject = subject;
  }
  await assertLeaseOwned(lease);
  board = await writeBoard(runDir, board, { now, bump: true });
  const nextState = structuredClone(state);
  if (!nextState.actors.verifierSessionIds.includes(actor.sessionId)) nextState.actors.verifierSessionIds.push(actor.sessionId);
  nextState.dataRevisions.board = board.revision;
  nextState.updatedAt = now;
  await assertLeaseOwned(lease);
  await writeState(runDir, nextState);
  await appendDataEvent(runDir, { type: 'verify/claimed', runId: state.runId, revision: state.revision, taskId: task.id, actor: { sessionId: actor.sessionId }, subject, attempt: task.attempts, renew }, clock);
  return {
    ok: true,
    action: 'claim',
    runId: state.runId,
    taskId: task.id,
    task: { ...task, instructions: undefined },
    subject,
    briefing: buildVerifyBriefing({ task, state, workflow: args._workflow ?? null, requirement: args._requirement ?? { deliverable: { file: 'deliverable' } } }),
    renew,
    replayed: renew,
    revision: state.revision,
  };
}

async function doSubmit({ runDir, state, actor, args, clock, now, workflow, requirement, lease = null, nowMs = Date.now() }) {
  assertVerifierRole(state, actor, { forSubmit: true });
  if (!currentIsVerify(state)) throw roleError('TASK_NOT_CLAIMABLE', `当前阶段不是 verify（当前 ${currentStage(state)?.id ?? '?'}），不能提交验证报告`);
  if (typeof args.taskId !== 'string' || args.taskId.length === 0) throw roleError('VERIFY_ACTION_REQUIRED', 'materials_verify submit 需要 taskId');
  if (!isPlainObject(args.report)) throw roleError('INVALID_ARGUMENT', 'materials_verify submit 需要 report 对象');
  const board = await readBoard(runDir, { runId: state.runId });
  const task = listVerifyTasks(board).find((t) => t.id === args.taskId);
  if (!task) throw roleError('TASK_NOT_CLAIMABLE', `验证任务不存在：${args.taskId}`);
  if (!task.claim || task.claim.sessionId !== actor.sessionId) {
    throw roleError('TASK_NOT_CLAIMED', `验证任务 ${task.id} 未被会话 ${actor.sessionId} 认领（提交者必须等于 claim 会话）`);
  }
  if (Date.parse(task.claim.leaseExpiresAt) <= nowMs) throw roleError('TASK_LEASE_LOST', `验证任务 ${task.id} 的租约已过期，请重新 claim`);
  // Engine recomputes the subject; boardRevision is pinned to the claim-time
  // value so the claim's own board bump does not invalidate the verifier's copy.
  const subject = await computeVerifySubject({ runDir, requirement, state, board, boardRevisionOverride: task.claim.subject?.boardRevision ?? board.revision });
  if (!isPlainObject(args.report.subjects) || !deepEqual(args.report.subjects, subject)) {
    throw roleError('VERIFY_SUBJECT_STALE', '报告 subjects 与引擎当前重算值不一致（候选/侧车/草稿/claims/追踪/final-map 或修订号已变化）；请重新 claim 并重验', { taskId: task.id, expected: subject, actual: args.report.subjects ?? null });
  }
  let claimsRows = [];
  try {
    const claimsText = await readFile(path.join(runDir, '20_corpus', 'claims.jsonl'), 'utf8');
    claimsRows = claimsText.split('\n').filter((l) => l.trim()).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch {
    claimsRows = [];
  }
  const keyClaims = await computeKeyClaims(runDir, { claims: claimsRows });
  const shape = validateReportShape(args.report, { task, runId: state.runId, requirement, actorSessionId: actor.sessionId, keyClaims });
  if (!shape.ok) {
    throw roleError('VALIDATOR_REPORT_INVALID', `验证报告校验失败：${shape.errors.slice(0, 4).map((e) => e.message).join('; ')}`, { errors: shape.errors });
  }
  const report = {
    schemaVersion: 2,
    kind: VERIFY_REPORT_KIND,
    runId: state.runId,
    taskId: task.id,
    taskDefId: task.taskDefId ?? task.coversTaskDefId ?? null,
    role: task.role,
    verifier: { sessionId: actor.sessionId, agentKind: actor.agentKind ?? 'worker' },
    domains: [...args.report.domains],
    verdict: args.report.verdict,
    independent: true,
    independenceNote: args.report.independenceNote ?? '同模型不同子代理会话；非进程隔离（角色/会话独立性，不是进程/代码隔离）',
    subjects: subject,
    scope: args.report.scope,
    keyClaims: args.report.keyClaims ?? [],
    acceptance: args.report.acceptance ?? [],
    singleSourceKeyClaims: args.report.singleSourceKeyClaims ?? [],
    inferenceKeyClaims: args.report.inferenceKeyClaims ?? [],
    findings: (args.report.findings ?? []).map((f) => ({ ...f, status: f.status ?? 'open' })),
    rubric: args.report.rubric ?? null,
    limitations: args.report.limitations ?? [],
    reproduce: args.report.reproduce ?? [],
    createdAt: isIso(args.report.createdAt) ? args.report.createdAt : now,
  };
  const file = verifyReportFile(runDir, task.id);
  await writeJsonAtomic(file, report);
  const reportSha256 = await hashFile(file);
  const nextBoard = structuredClone(board);
  const t = listVerifyTasks(nextBoard).find((x) => x.id === task.id);
  t.status = 'done';
  t.result = { reportSha256, verdict: report.verdict, by: { sessionId: actor.sessionId }, completedAt: now, subjects: subject };
  t.claim = null;
  nextBoard.history.push({ at: now, taskId: t.id, action: 'submit', actor: { sessionId: actor.sessionId }, detail: { reportSha256, verdict: report.verdict } });
  await assertLeaseOwned(lease);
  const written = await writeBoard(runDir, nextBoard, { now, bump: true });
  const nextState = structuredClone(state);
  nextState.dataRevisions.board = written.revision;
  nextState.updatedAt = now;
  await assertLeaseOwned(lease);
  await writeState(runDir, nextState);
  await appendDataEvent(runDir, { type: 'verify/submitted', runId: state.runId, revision: state.revision, taskId: task.id, actor: { sessionId: actor.sessionId }, reportSha256, verdict: report.verdict }, clock);
  return {
    ok: true,
    action: 'submit',
    runId: state.runId,
    taskId: task.id,
    reportSha256,
    verdict: report.verdict,
    subjects: subject,
    alreadySubmitted: false,
    revision: state.revision,
    report,
  };
}

/**
 * materials_verify (minimal): `action: next|claim|submit|status`; run required.
 * Read actions are open to any session; claim/submit enforce role isolation.
 */
export async function verifyAction(workspace, args = {}, actor = {}, opts = {}) {
  const clock = opts.clock;
  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  if (!actor || typeof actor.sessionId !== 'string' || actor.sessionId.length === 0) {
    throw new MaterialsError('ACTOR_UNAVAILABLE', { message: 'materials_verify 需要宿主注入的 actor.sessionId' });
  }
  const action = args.action;
  if (!['next', 'claim', 'submit', 'status'].includes(action)) {
    throw new MaterialsError('VERIFY_ACTION_REQUIRED', { message: `materials_verify action 必须是 next|claim|submit|status（收到 ${String(action)}）` });
  }
  if (typeof args.run !== 'string' || args.run.length === 0) {
    throw new MaterialsError('RUN_REQUIRED', { message: 'materials_verify 必须显式提供 run（runId）' });
  }
  const runDir = await findRunDir(workspace, args.run);
  // Reject read-only v0.1 runs / migrated legacy archives BEFORE any lock or
  // recovery for every action (next/status/claim/submit).
  const preRec = await loadRunForRead(workspace, args.run, { validate: null });
  assertWritableRun(preRec, args.run);
  // Read state once for workflow/requirement + role hints.
  if (action === 'next' || action === 'status') {
  const rec = await loadRunForRead(workspace, args.run);
  assertWritableRun(rec, rec.runId);
    const board = await readBoard(runDir, { runId: rec.runId });
    const tasks = listVerifyTasks(board);
    const summary = tasks.map((t) => ({ id: t.id, taskDefId: t.taskDefId ?? t.coversTaskDefId ?? null, role: t.role, title: t.title, covers: t.covers ?? [], status: t.status, attempts: t.attempts ?? 0, claimedBy: t.claim?.sessionId ?? null, verdict: t.result?.verdict ?? null, subject: t.subject ?? null }));
    if (action === 'status') {
      return { ok: true, action: 'status', runId: rec.runId, revisions: { revision: rec.state.revision, dataRevisions: rec.state.dataRevisions }, tasks: summary, stats: { total: tasks.length, ready: tasks.filter((t) => t.status === 'ready').length, claimed: tasks.filter((t) => t.status === 'claimed').length, done: tasks.filter((t) => t.status === 'done').length } };
    }
    const workflow = await readJsonIfExists(path.join(runDir, RUN_PATHS.definitionSnapshot)).catch(() => null);
    const requirement = rec.requirement;
    const next = tasks.find((t) => t.status === 'ready') ?? tasks.find((t) => t.status === 'claimed' && t.claim?.sessionId === actor.sessionId) ?? null;
    return {
      ok: true,
      action: 'next',
      runId: rec.runId,
      revision: rec.state.revision,
      tasks: summary,
      nextTask: next ? { taskId: next.id, taskDefId: next.taskDefId ?? next.coversTaskDefId ?? null, role: next.role, title: next.title, covers: next.covers ?? [], instructions: next.instructions ?? '', briefingPath: `40_verify/verifications/${next.id}.briefing.md`, claimedBy: next.claim?.sessionId ?? null, claimSubject: next.claim?.subject ?? null } : null,
      nextActions: next
        ? [{ tool: 'materials_verify', args: { run: rec.runId, action: 'claim', taskId: next.id }, reason: '认领验证任务' }]
        : tasks.some((t) => t.status === 'done')
          ? [{ tool: 'materials_submit', args: { run: rec.runId, stage: currentStage(rec.state)?.id ?? 'verify', expectedRevision: rec.state.revision, summary: '独立验证全部完成，汇总并提交 verify 阶段' }, reason: '全部 VT done 后由 owner 提交 verify 阶段' }]
          : [],
    };
  }
  // Write actions: recover + act under the run lock.
  return withRunLock(runDir, async (lease) => {
    const now = nowIso(clock);
    await assertLeaseOwned(lease);
    await recoverRunLocked({ workspace, runDir, clock });
    let state = await readLockedState(runDir);
    await assertSnapshotIntegrity({ runDir, state });
    const requirement = await readJsonIfExists(path.join(runDir, RUN_PATHS.requirementSnapshot)).catch(() => null);
    const workflow = await readJsonIfExists(path.join(runDir, RUN_PATHS.definitionSnapshot)).catch(() => null);
    if (action === 'claim') {
      const res = await doClaim({ runDir, state, actor, args: { ...args, _workflow: workflow, _requirement: requirement }, clock, now, lease, nowMs, workflow, requirement });
      return res;
    }
    const res = await doSubmit({ runDir, state, actor, args, clock, now, workflow, requirement, lease, nowMs });
    return res;
  }, { purpose: 'verify', clock, ...(opts.lockOptions ?? {}) });
}
