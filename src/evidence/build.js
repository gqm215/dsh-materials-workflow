/**
 * Proof-pack builder (spec §7.5.1–7.5.3; minimal but real).
 *
 * Writes machine JSON + deterministic report.md/report.html into
 * `evidence/<req-id>/`; manifest.json hashes every other file and records
 * generatedFromRevision / dataRevisions / sealedAt / provenance.
 *
 * Provenance discipline: model/human/workflow statements are labelled as such;
 * only engine recomputation (hashes, existence, ledger/board state, clean
 * scans, rubric thresholds/weightedAverage) is engine-verified.
 *
 * Evidence uses the SAME binding口径 as gates (BL-2/BL-3, NB-E6):
 *   - verification tasks are bound through `verifyFreshness` (report bytes /
 *     verdict / session / subject vs current candidate bytes);
 *   - findings use the strict enum (`open`/`resolved`; `accepted`/`closed`
 *     never hide blocking/major);
 *   - rubric thresholds/weightedAverage are recomputed from the engine rubric
 *     snapshot (`loadRubricContext` + `evaluateRubric`); self-reported values
 *     are disclosed separately and never labelled engine-recomputed.
 */

import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { appendJsonl, hashFile, hashText, listFiles, pathExists, readJsonIfExists, writeJsonAtomic, writeFileAtomic, jsonText } from '../fsx.js';
import { nowIso } from '../time.js';
import { RUN_PATHS } from '../constants.js';
import { hashCanonical, isPlainObject } from '../run/util.js';
import { readBoard, listVerifyTasks } from '../run/board-lite.js';
import { readVerificationReport } from '../run/verify.js';
import {
  verifyFreshness,
  invalidFindingStatuses,
  openBlockingOrMajorStrict,
  FINDING_STATUSES,
} from '../run/verify-freshness.js';
import { evaluateClean } from '../run/clean-eval.js';
import { loadRubricContext, evaluateRubric } from '../gates/rubric-eval.js';
import { computeKeyClaimIds } from '../run/key-claims.js';
import { renderReportHtml, renderReportMd } from './report.js';

export const PROOF_KIND = 'materials-workflow/proof-pack';
export const PROOF_SCHEMA_VERSION = 2;
export const TOOL_NAME = 'dsh-materials-workflow';
export const TOOL_VERSION = '0.2.0';

/**
 * Whole-file provenance is the MOST CONSERVATIVE label for the file.
 * Mixed model/engine files (`coverage.json`, `gaps.json`,
 * `requirement-trace.json`) carry model-supplied content and are therefore
 * labelled `model-attested` at file level; their internal `provenance` block
 * still distinguishes which sub-fields the engine checks (NB-E7).
 */
export const EVIDENCE_FILE_PROVENANCE = Object.freeze({
  'requirement-trace.json': 'model-attested',
  'coverage.json': 'model-attested',
  'claims.json': 'model-attested',
  'sources.json': 'engine-verified',
  'conflicts.json': 'model-attested',
  'gaps.json': 'model-attested',
  'checks.json': 'engine-verified',
  'verification.json': 'model-attested',
  'approvals.json': 'human-attested',
  'board.json': 'engine-verified',
  'commands.json': 'engine-verified',
  'artifacts.json': 'engine-verified',
  'reproductions.json': 'engine-verified',
  'report.md': 'engine-verified',
  'report.html': 'engine-verified',
});

/** Honest note for every reproduction row (NB-E1): shallow verify re-runs nothing. */
export const SHALLOW_REPRODUCTION_NOTE = 'not re-executed by evidence verify (shallow); deep replay is a separate entry point';

async function hashOrNull(file) {
  try {
    return await hashFile(file);
  } catch {
    return null;
  }
}

async function readJsonlRows(file) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    return [];
  }
  const rows = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      /* malformed lines are surfaced by the corresponding gate, not hidden here */
    }
  }
  return rows;
}

export function manifestFileOf(evidenceDir) {
  return path.join(path.resolve(evidenceDir), 'manifest.json');
}

/** Append an attempt row to `.workflow/checks-history.jsonl` (audit for checks.json). */
export async function recordCheckAttempts(runDir, { stageId, stageKind, attempt, outcome, summary, checks, at, txId = null }) {
  const rows = (checks ?? []).map((c) => ({
    at: at ?? nowIso(),
    txId,
    stageId,
    stageKind: stageKind ?? null,
    attempt: attempt ?? null,
    outcome: outcome ?? null,
    summary: summary ?? null,
    checkId: c.checkId,
    type: c.type,
    ok: c.ok,
    detail: c.detail,
    scope: c.scope,
    failures: c.failures ?? [],
    provenance: c.provenance,
    durationMs: c.durationMs ?? 0,
  }));
  if (rows.length > 0) await appendJsonl(path.join(path.resolve(runDir), '.workflow', 'checks-history.jsonl'), rows);
  return rows.length;
}

/**
 * Derive `humanApproval` from approval records / confirmations / workflow.
 * `approved` ONLY for a final approve record with `decidedBy==='human'` and
 * `actor.via==='userQuestions'`; `policy` records → `waived`; waived final
 * gate → `waived`; else `none` (or `pending-approval` while a human final gate
 * is still ahead).
 */
export function deriveHumanApproval(state, definition) {
  const records = Array.isArray(state?.approvalRecords) ? state.approvalRecords : [];
  const finalApproves = records.filter((r) => r && r.decision === 'approve' && (r.gate === 'final' || (Array.isArray(r.confirms) && r.confirms.includes('final'))));
  if (finalApproves.some((r) => r.decidedBy === 'human' && r.actor?.via === 'userQuestions')) return 'approved';
  if (finalApproves.some((r) => r.decidedBy === 'policy')) return 'waived';
  if (state?.confirmations?.final?.status === 'waived') return 'waived';
  if (state?.status === 'completed') {
    const finalGate = (definition?.stages ?? []).find((s) => s.kind === 'approval' && s.gate === 'final');
    if (finalGate && (finalGate.policy ?? 'human') !== 'human') return 'waived';
    return 'none';
  }
  const hasHumanFinal = (definition?.stages ?? []).some((s) => s.kind === 'approval' && s.gate === 'final' && (s.policy ?? 'human') === 'human');
  return hasHumanFinal ? 'pending-approval' : 'none';
}

function summarizeGaps(gapsDoc) {
  const gaps = Array.isArray(gapsDoc?.gaps) ? gapsDoc.gaps : [];
  let open = 0; let accepted = 0; let resolved = 0;
  const acceptedGapIds = [];
  for (const g of gaps) {
    const status = g?.status ?? 'open';
    if (status === 'accepted') { accepted += 1; if (g.id ?? g.gapId) acceptedGapIds.push(g.id ?? g.gapId); }
    else if (status === 'resolved' || status === 'closed') resolved += 1;
    else open += 1;
  }
  return { gaps, open, accepted, resolved, acceptedGapIds };
}

function summarizeAcceptance(rows) {
  let met = 0; let partial = 0; let unmet = 0;
  for (const row of rows) {
    if (row?.status === 'met') met += 1;
    else if (row?.status === 'partial') partial += 1;
    else if (row?.status === 'unmet') unmet += 1;
  }
  return { met, partial, unmet, total: rows.length, metAll: rows.length > 0 && partial === 0 && unmet === 0 };
}

/**
 * Findings across readable VT reports; falls back to the aggregate only when
 * no report carries findings (same logic in build + verify so evidence verify
 * can re-derive the finding list).
 */
export function collectVerificationFindings({ reports = [], aggregate = null } = {}) {
  const all = [];
  for (const { task, report } of reports ?? []) {
    for (const f of report?.findings ?? []) all.push({ ...f, taskId: task?.id ?? null });
  }
  if (all.length > 0) return all;
  return Array.isArray(aggregate?.findings) ? aggregate.findings.map((f) => ({ ...f })) : [];
}

/** Strict finding summary (`open`/`resolved` only; accepted/closed never hide blocking/major). */
export function summarizeFindings(findings = []) {
  const list = Array.isArray(findings) ? findings : [];
  const statuses = [...new Set(list.map((f) => String(f?.status ?? 'open')))].sort();
  const findingStatuses = {};
  for (const s of statuses) findingStatuses[s] = list.filter((f) => String(f?.status ?? 'open') === s).length;
  const invalid = [];
  for (const f of list) {
    if (!FINDING_STATUSES.includes(f?.status ?? 'open')) invalid.push({ id: f?.id ?? null, taskId: f?.taskId ?? null, status: f?.status ?? null });
  }
  const openBM = openBlockingOrMajorStrict(list);
  return {
    findingStatuses,
    invalidStatuses: invalid,
    openBlocking: openBM.filter((f) => f.severity === 'blocking').length,
    openMajor: openBM.filter((f) => f.severity === 'major').length,
    openBlockingMajor: openBM.length,
    invalidStatusesCount: invalid.length,
    invalidFindingStatuses: invalidFindingStatuses(list),
  };
}

/**
 * Build `verification.rubric` for evidence: engine thresholds/weightedAverage
 * from the rubric snapshot; self-reported values disclosed separately (BL-3).
 */
export function buildRubricEvidence({ rubricCtx = null, reports = [], openBlockingMajor = 0 } = {}) {
  const rubric = rubricCtx?.rubric ?? null;
  const reportObjs = (reports ?? []).map((r) => (r && r.report !== undefined ? r.report : r)).filter((r) => r && typeof r === 'object');
  const ev = evaluateRubric({ rubric, reports: reportObjs, openBlockingMajor, required: Boolean(rubricCtx?.required) });
  const issues = [...(rubricCtx?.issues ?? []), ...(ev.issues ?? [])].map((i) => ({ code: i.code ?? 'RUBRIC_ISSUE', message: i.message ?? String(i.code ?? '') }));
  const c = ev.computed;
  const snapshotSha = rubricCtx?.rubricSha256 ?? null;
  if (c && ev.applicable !== false) {
    return {
      applicable: true,
      required: Boolean(rubricCtx?.required),
      id: c.rubricId ?? rubric?.id ?? null,
      version: c.rubricVersion ?? rubric?.version ?? null,
      rubricId: c.rubricId ?? rubric?.id ?? null,
      rubricVersion: c.rubricVersion ?? rubric?.version ?? null,
      rubricSnapshotSha256: snapshotSha,
      thresholds: c.thresholds,
      thresholdSource: 'engine-rubric-snapshot',
      reportedThresholds: c.reportedThresholds ?? null,
      scores: c.scores ?? {},
      scoresProvenance: 'model-attested (dimension scores; engine only validates integer/scale)',
      reportedScores: c.reportedScores ?? {},
      weightedAverage: c.weightedAverage,
      weightedAverageProvenance: 'engine-verified (recomputed from engine rubric snapshot)',
      reportedWeightedAverage: c.reportedWeightedAverage,
      minScore: c.minScore,
      minScoreProvenance: 'engine-verified (min of validated dimension scores)',
      openBlocking: c.openBlocking ?? openBlockingMajor,
      reportedVerdict: c.reportedVerdict ?? null,
      verdict: c.verdict,
      enginePass: c.enginePass,
      recomputed: true,
      issues,
      provenance: c.provenance,
      attestation: {
        weightedAverage: 'engine-verified',
        minScore: 'engine-verified',
        thresholds: 'engine-verified',
        thresholdSource: 'engine-rubric-snapshot',
        scores: 'model-attested',
        reportedScores: 'model-attested',
        reportedWeightedAverage: 'model-attested',
        reportedThresholds: 'model-attested',
        reportedVerdict: 'model-attested',
      },
    };
  }
  return {
    applicable: Boolean(rubric) && ev.applicable !== false,
    required: Boolean(rubricCtx?.required),
    id: rubric?.id ?? null,
    version: rubric?.version ?? null,
    rubricId: rubric?.id ?? null,
    rubricVersion: rubric?.version ?? null,
    rubricSnapshotSha256: snapshotSha,
    thresholds: null,
    thresholdSource: null,
    reportedThresholds: null,
    scores: null,
    scoresProvenance: null,
    reportedScores: null,
    weightedAverage: null,
    weightedAverageProvenance: null,
    reportedWeightedAverage: null,
    minScore: null,
    minScoreProvenance: null,
    openBlocking: openBlockingMajor,
    reportedVerdict: null,
    verdict: null,
    enginePass: null,
    recomputed: false,
    issues,
    note: rubric
      ? 'rubric 快照存在但无法重算（未重算；不得把报告自报值当作引擎重算）'
      : '未应用 rubric：无引擎 rubric 快照（rubric was not applied / not recomputed；不得把报告自报值当作引擎重算）',
    provenance: 'not-applicable (no engine-recomputed weightedAverage)',
    attestation: null,
  };
}

/**
 * Merge `.workflow/checks-history.jsonl` with the current `state.stages[].lastChecks`
 * so the sealed evidence always contains publish-stage attempts and failed
 * attempts even when evidence is sealed before `recordCheckAttempts` appends
 * them (NB-E3). Sorted by `at` ascending with a stable tie-break; deduped by
 * `(stageId, checkId, at)`.
 */
export function buildCheckAttempts({ historyRows = [], state = null } = {}) {
  // Identity is (stageId, checkId, attempt): `evaluateChecks` and `recordCheckAttempts`
  // stamp their rows with slightly different `at` values (clock read at different
  // points), so `at` is NOT a reliable duplicate key. `attempt` IS: a failed
  // publish attempt (attempt 1) and the later successful publish (attempt 2)
  // share checkIds but differ in attempt.
  //
  // The LATEST attempt's rows always come from `state.stages[].lastChecks`
  // (deterministic shape, `synthesizedFromState:true`), regardless of whether
  // `.workflow/checks-history.jsonl` already contains them. This keeps sealed
  // evidence identical to a later rebuild (publish seals before recording the
  // successful attempt; a rebuild after recording must not change checks.json).
  // History rows are kept only for attempts that are no longer the latest
  // (e.g. failed publish attempts).
  const attemptKey = (stageId, checkId, attempt, at) => `${stageId ?? ''}\u0000${checkId ?? ''}\u0000${attempt ?? `at:${at ?? ''}`}`;
  const synthesized = [];
  const synthesizedKeys = new Set();
  for (const s of state?.stages ?? []) {
    for (const c of s?.lastChecks ?? []) {
      if (!c || typeof c !== 'object') continue;
      const at = c.at ?? null;
      const stageId = c.stageId ?? s.id ?? null;
      const attempt = s.attempts ?? null;
      const key = attemptKey(stageId, c.checkId, attempt, at);
      if (synthesizedKeys.has(key)) continue;
      synthesizedKeys.add(key);
      synthesized.push({
        at,
        txId: null,
        stageId,
        stageKind: s.kind ?? null,
        attempt,
        outcome: s.lastOutcome ?? null,
        summary: s.lastSummary ?? null,
        checkId: c.checkId,
        type: c.type,
        ok: c.ok,
        detail: c.detail,
        scope: c.scope,
        failures: c.failures ?? [],
        provenance: c.provenance,
        durationMs: c.durationMs ?? 0,
        synthesizedFromState: true,
      });
    }
  }
  const historyKept = [];
  const seenHistory = new Set();
  for (const r of historyRows ?? []) {
    const key = attemptKey(r?.stageId, r?.checkId, r?.attempt, r?.at);
    if (synthesizedKeys.has(key)) continue;
    if (seenHistory.has(key)) continue;
    seenHistory.add(key);
    historyKept.push(r);
  }
  const merged = [
    ...historyKept.map((row, order) => ({ row, order })),
    ...synthesized.map((row, i) => ({ row, order: historyKept.length + i })),
  ];
  merged.sort((a, b) => {
    const atA = String(a.row?.at ?? '');
    const atB = String(b.row?.at ?? '');
    if (atA < atB) return -1;
    if (atA > atB) return 1;
    return a.order - b.order;
  });
  return merged.map(({ row }) => row);
}

function summarizeCheckAttempts(attempts, stages = []) {
  const rows = Array.isArray(attempts) ? attempts : [];
  const passed = rows.filter((a) => a?.ok === true).length;
  const failed = rows.filter((a) => a?.ok !== true).length;
  const byStage = {};
  for (const s of stages) {
    const stageRows = rows.filter((a) => a?.stageId === s.id);
    byStage[s.id] = {
      attempts: stageRows.length,
      passed: stageRows.filter((a) => a.ok === true).length,
      failed: stageRows.filter((a) => a.ok !== true).length,
    };
  }
  // Any attempt rows for stages not present in state.stages are still counted.
  for (const a of rows) {
    const id = a?.stageId;
    if (id && !(id in byStage)) {
      const stageRows = rows.filter((x) => x?.stageId === id);
      byStage[id] = {
        attempts: stageRows.length,
        passed: stageRows.filter((x) => x.ok === true).length,
        failed: stageRows.filter((x) => x.ok !== true).length,
      };
    }
  }
  const publishAttempts = rows.filter((a) => a?.stageId === 'publish' || a?.stageKind === 'builtin-publish');
  return {
    total: rows.length,
    passed,
    failed,
    publishStage: { attempts: publishAttempts.length, passed: publishAttempts.filter((a) => a.ok === true).length, failed: publishAttempts.filter((a) => a.ok !== true).length },
    byStage,
  };
}

async function collectData({ workspace, runDir, layout, state, requirement }) {
  const ws = path.resolve(workspace);
  const definition = await readJsonIfExists(path.join(runDir, RUN_PATHS.definitionSnapshot)).catch(() => null);
  const preset = await readJsonIfExists(path.join(runDir, RUN_PATHS.presetSnapshot)).catch(() => null);
  const rubric = await readJsonIfExists(path.join(runDir, RUN_PATHS.rubricSnapshot)).catch(() => null);
  const manifestEntries = await readJsonlRows(path.join(runDir, '00_intake', 'manifest.jsonl'));
  const extractionIndex = await readJsonlRows(path.join(runDir, 'extraction', 'index.jsonl'));
  const skipped = await readJsonlRows(path.join(runDir, '00_intake', 'skipped.jsonl'));
  const board = await readBoard(runDir, { runId: state.runId });
  const coverage = await readJsonIfExists(path.join(runDir, 'ledger', 'coverage.json')).catch(() => null);
  const gapsDoc = await readJsonIfExists(path.join(runDir, 'ledger', 'gaps.json')).catch(() => null);
  const authorityDoc = await readJsonIfExists(path.join(runDir, 'ledger', 'authority.json')).catch(() => null);
  const claimsRows = await readJsonlRows(path.join(runDir, '20_corpus', 'claims.jsonl'));
  const conflictRows = await readJsonlRows(path.join(runDir, '20_corpus', 'conflicts.jsonl'));
  let traceSource = null;
  let traceRows = [];
  for (const rel of ['50_final/traceability.json', '30_draft/traceability.json']) {
    // eslint-disable-next-line no-await-in-loop
    const doc = await readJsonIfExists(path.join(runDir, ...rel.split('/'))).catch(() => null);
    if (doc && Array.isArray(doc.rows)) {
      traceSource = rel;
      traceRows = doc.rows;
      break;
    }
  }
  const traceabilityFinal = await readJsonIfExists(path.join(runDir, '50_final', 'traceability.json')).catch(() => null);
  const finalRows = Array.isArray(traceabilityFinal?.rows) ? traceabilityFinal.rows : [];
  const gapsSummary = summarizeGaps(gapsDoc);
  const acceptance = summarizeAcceptance(traceRows);

  // --- verification (BL-2/BL-3: same binding口径 as gates) ---
  const vt = listVerifyTasks(board);
  const reports = [];
  for (const task of vt) {
    // eslint-disable-next-line no-await-in-loop -- small list
    const report = await readVerificationReport(runDir, task.id);
    reports.push({ task, report });
  }
  const reportByTask = new Map(reports.map(({ task, report }) => [task.id, report ?? null]));
  const aggregate = await readJsonIfExists(path.join(runDir, '40_verify', 'report.json')).catch(() => null);
  const freshness = await verifyFreshness({ runDir, state, requirement, board });
  const freshById = new Map((freshness.tasks ?? []).map((t) => [t.id, t]));
  const findingsList = collectVerificationFindings({ reports, aggregate });
  const findingSummary = summarizeFindings(findingsList);

  // key claims = key:true ∪ acceptance-evidence claims (same口径 as gates)
  const keyClaimIds = await computeKeyClaimIds({ runDir, claims: claimsRows, traceRows });
  const claimsById = new Map(claimsRows.filter((c) => c && typeof c.id === 'string').map((c) => [c.id, c]));
  const keyClaimRows = [];
  const kcMap = new Map();
  for (const id of keyClaimIds) kcMap.set(id, { claimId: id, key: claimsById.get(id)?.key === true, verdicts: [] });
  for (const { task, report } of reports) {
    for (const kc of report?.keyClaims ?? []) {
      if (!kc || typeof kc.claimId !== 'string') continue;
      if (!kcMap.has(kc.claimId)) kcMap.set(kc.claimId, { claimId: kc.claimId, key: false, verdicts: [] });
      kcMap.get(kc.claimId).verdicts.push({ taskId: task.id, ...kc });
    }
  }
  keyClaimRows.push(...kcMap.values());

  // rubric recomputation from the engine snapshot only (BL-3)
  const rubricCtx = await loadRubricContext({ runDir, state, workflow: definition, preset });
  const rubricSection = buildRubricEvidence({ rubricCtx, reports, openBlockingMajor: findingSummary.openBlockingMajor });

  const verificationTasks = vt.map((task) => {
    const report = reportByTask.get(task.id) ?? null;
    const f = freshById.get(task.id) ?? {};
    const taskIssues = (freshness.issues ?? []).filter((i) => i.taskId === task.id);
    let binding;
    if (f.binding === 'ok') binding = 'ok';
    else if (task.status !== 'done') binding = { code: 'VERIFY_TASK_NOT_DONE' };
    else if (taskIssues[0]?.code) binding = { code: taskIssues[0].code };
    else if (f.binding === 'report-missing') binding = { code: 'VERIFY_REPORT_TAMPERED' };
    else binding = { code: 'VERIFY_SUBJECT_STALE' };
    const reportSha256 = f.reportSha256 ?? null;
    const boardReportSha256 = f.boardReportSha256 ?? task.result?.reportSha256 ?? null;
    return {
      id: task.id,
      taskDefId: task.taskDefId ?? task.coversTaskDefId ?? null,
      role: task.role ?? null,
      covers: task.covers ?? [],
      status: task.status,
      attempts: task.attempts ?? 0,
      claimSessionId: task.claim?.sessionId ?? task.result?.by?.sessionId ?? null,
      boardSessionId: f.boardSessionId ?? task.result?.by?.sessionId ?? null,
      reportSessionId: f.reportSessionId ?? report?.verifier?.sessionId ?? null,
      subjects: report?.subjects ?? task.subject ?? null,
      verdict: report?.verdict ?? task.result?.verdict ?? null,
      boardVerdict: f.boardVerdict ?? task.result?.verdict ?? null,
      reportVerdict: f.reportVerdict ?? report?.verdict ?? null,
      reportSha256,
      boardReportSha256,
      reportShaMismatch: task.status === 'done' ? reportSha256 !== boardReportSha256 : false,
      subjectMatches: f.subjectMatches === true,
      binding,
      tampered: (freshness.tamperedTaskIds ?? []).includes(task.id),
      stale: (freshness.staleTaskIds ?? []).includes(task.id),
      findings: report?.findings ?? [],
      reportProvenance: 'model-attested',
    };
  });

  // independence disclosure (NB-E6): sessions by role, reuse, empty-verifier
  const producerSessionIds = [...(state.actors?.producerSessionIds ?? [])];
  const verifierSessionIds = [...(state.actors?.verifierSessionIds ?? [])];
  const roleBuckets = {
    producer: [...new Set(producerSessionIds)].sort(),
    verifier: [],
    reviewer: [],
  };
  const taskIdsBySession = new Map();
  for (const task of vt) {
    const sid = task.claim?.sessionId ?? task.result?.by?.sessionId ?? null;
    if (!sid) continue;
    const role = task.role === 'reviewer' ? 'reviewer' : 'verifier';
    if (!roleBuckets[role].includes(sid)) roleBuckets[role].push(sid);
    if (!taskIdsBySession.has(sid)) taskIdsBySession.set(sid, []);
    taskIdsBySession.get(sid).push(task.id);
  }
  for (const sid of verifierSessionIds) {
    if (!roleBuckets.verifier.includes(sid) && !roleBuckets.reviewer.includes(sid)) roleBuckets.verifier.push(sid);
  }
  roleBuckets.verifier.sort();
  roleBuckets.reviewer.sort();
  const sessionRoles = {};
  for (const [role, sids] of Object.entries(roleBuckets)) {
    for (const sid of sids) {
      if (!sessionRoles[sid]) sessionRoles[sid] = [];
      if (!sessionRoles[sid].includes(role)) sessionRoles[sid].push(role);
    }
  }
  for (const sid of Object.keys(sessionRoles)) sessionRoles[sid].sort();
  const reusedSessionIds = Object.keys(sessionRoles)
    .filter((sid) => sessionRoles[sid].length > 1 || (taskIdsBySession.get(sid)?.length ?? 0) > 1)
    .sort();
  const usedVerifierSessions = roleBuckets.verifier;
  const verifiedBy = vt.map((task) => ({
    taskId: task.id,
    role: task.role ?? null,
    sessionId: task.claim?.sessionId ?? task.result?.by?.sessionId ?? null,
    status: task.status,
    reportSha256: task.result?.reportSha256 ?? null,
  }));
  const disjoint = verifierSessionIds.length > 0 && !producerSessionIds.some((s) => verifierSessionIds.includes(s));
  const verifierOnly = usedVerifierSessions.length > 0
    && usedVerifierSessions.every((s) => !producerSessionIds.includes(s) && !roleBuckets.reviewer.includes(s))
    && reusedSessionIds.length === 0;

  const humanApproval = deriveHumanApproval(state, definition);
  const reportsAllPass = vt.length > 0 && vt.every((t) => t.status === 'done' && (reportByTask.get(t.id)?.verdict ?? 'fail') === 'pass');
  const rubricPass = !rubricSection.required ? true : (rubricSection.applicable ? rubricSection.verdict === 'pass' : false);
  const verdict = reportsAllPass && findingSummary.openBlockingMajor === 0 && findingSummary.invalidStatusesCount === 0
    && (freshness.tamperedTaskIds ?? []).length === 0 && (freshness.staleTaskIds ?? []).length === 0 && rubricPass ? 'pass' : 'fail';

  const verification = {
    schemaVersion: 2,
    kind: 'materials-workflow/verification',
    runId: state.runId,
    // Aggregate generation time (when available); evidence assembly time is in
    // `assembledAt` (set by buildEvidenceFiles) — never conflated (NB-E6).
    generatedAt: aggregate?.generatedAt ?? null,
    assembledAt: null,
    criticalDomains: definition?.verification?.criticalDomains ?? [],
    aggregate: aggregate
      ? {
        generatedAt: aggregate.generatedAt ?? null,
        generatedFromRevision: aggregate.generatedFromRevision ?? null,
        reportSha256: await hashOrNull(path.join(runDir, '40_verify', 'report.json')),
        staleTaskIds: Array.isArray(aggregate.staleTaskIds) ? aggregate.staleTaskIds : [],
      }
      : null,
    tasks: verificationTasks,
    keyClaims: keyClaimRows,
    acceptance: aggregate?.acceptance ?? [],
    findings: findingsList,
    findingStatuses: findingSummary.findingStatuses,
    invalidStatuses: findingSummary.invalidStatuses,
    openBlocking: findingSummary.openBlocking,
    openMajor: findingSummary.openMajor,
    openBlockingMajor: findingSummary.openBlockingMajor,
    strictFindingRule: 'open = status !== "resolved"; accepted/closed never hide blocking/major; allowed statuses = open|resolved',
    rubric: rubricSection,
    verdict,
    verdictSemantics: 'model-attested (derived from VT reports; engine only checks structural binding/findings enum/rubric thresholds)',
    stats: {
      total: vt.length,
      done: vt.filter((t) => t.status === 'done').length,
      openBlocking: findingSummary.openBlocking,
      openMajor: findingSummary.openMajor,
      openBlockingMajor: findingSummary.openBlockingMajor,
      invalidFindings: findingSummary.invalidStatusesCount,
    },
    freshness: {
      ok: freshness.ok === true,
      issues: freshness.issues ?? [],
      staleTaskIds: freshness.staleTaskIds ?? [],
      tamperedTaskIds: freshness.tamperedTaskIds ?? [],
    },
    independence: {
      producerSessionIds,
      verifierSessionIds,
      sessionsByRole: roleBuckets,
      sessionRoles,
      reusedSessionIds,
      verifiedBy,
      disjoint,
      verifierOnly,
      verifierOnlyNote: verifierOnly
        ? 'verifier 会话与 producer/reviewer 角色不重叠且无复用'
        : (usedVerifierSessions.length === 0
          ? 'verifier 列表为空或尚未 claim：disjoint=false（不适用，不得解读为独立验证已完成）'
          : '存在角色复用或与 producer 重叠（见 reusedSessionIds/sessionRoles）；disjoint 仅表示 verifier 集合与 producer 集合无交集'),
      note: 'role/session independence, not process isolation；同模型不同会话不等于新 spawn；空 verifier 列表时 disjoint=false',
    },
    modelInheritance: 'configured-not-verified',
    modelInheritanceNote: '子代理模型继承由 DSH 派发时决定；运行期无法证明，标 configured-not-verified（见 §2.4）。同模型/不同会话是已声明边界，不是 fresh spawn 的证明',
    modelInheritanceBoundary: 'same-model/different-session is a declared boundary, not proof of a fresh spawn',
    humanReview: state.confirmations?.final?.status === 'confirmed' ? 'final-approval' : (state.confirmations?.final?.status === 'waived' ? 'not-performed' : 'pending'),
    humanReviewNote: '人工复核记录见 approvals（human-attested）；policy/auto/test-double 不算人工批准',
    provenance: {
      structuralValidation: 'engine-verified',
      verdictsAndSemantics: 'model-attested',
      binding: 'engine-verified',
      bindingNote: 'engine-verified 仅指结构绑定（报告字节/会话/verdict/subject 对 board 与当前字节）；验证结论与语义支持仍为 model-attested',
      sessionBinding: 'engine-verified',
      rubricThresholdsAndAverage: 'engine-verified (recomputed from engine rubric snapshot)',
      rubricScores: 'model-attested',
      findingsEnum: 'engine-verified (strict status enum); finding semantics model-attested',
    },
  };

  // --- checks (NB-E3: include publish stage + failed attempts from state) ---
  const historyRows = await readJsonlRows(path.join(runDir, '.workflow', 'checks-history.jsonl'));
  const attempts = buildCheckAttempts({ historyRows, state });
  const checks = {
    schemaVersion: 2,
    kind: 'materials-workflow/checks',
    runId: state.runId,
    stages: (state.stages ?? []).map((s) => ({
      stageId: s.id,
      kind: s.kind,
      status: s.status,
      attempts: s.attempts,
      lastOutcome: s.lastOutcome ?? null,
      lastSummary: s.lastSummary ?? null,
      lastChecks: s.lastChecks ?? [],
    })),
    attempts,
    summary: summarizeCheckAttempts(attempts, state.stages ?? []),
    provenance: { builtinChecks: 'engine-verified', commandChecks: 'workflow-declared', synthesizedRows: 'engine-verified (from state.stages[].lastChecks; marked synthesizedFromState)' },
  };

  // --- artifacts (+ fresh clean on current candidate bytes) ---
  const candidateFile = requirement?.deliverable?.file ?? 'deliverable.md';
  const candidateAbs = path.join(runDir, '50_final', 'candidate', candidateFile);
  const candidateSha = await hashOrNull(candidateAbs);
  let candidateBytes = null;
  try {
    const { stat } = await import('node:fs/promises');
    candidateBytes = (await stat(candidateAbs)).size;
  } catch {
    candidateBytes = null;
  }
  const renderRecord = await readJsonIfExists(path.join(runDir, '50_final', 'render.json')).catch(() => null);
  let clean = null;
  if (requirement && requirement.deliverable) {
    try {
      clean = await evaluateClean({ runDir, requirement, workflow: definition, preset });
    } catch (err) {
      clean = { ok: false, failures: [{ code: 'CLEAN_SCAN_ERROR', detail: `clean 扫描异常：${err?.message ?? String(err)}` }], hits: [], cleanDigest: null, candidateSha256: null, sidecarSha256: null, policy: requirement.deliverable.citationPolicy ?? 'references', externalLinks: preset?.externalLinks ?? definition?.externalLinks ?? 'forbid', adapter: null, scope: null };
    }
  }
  const artifacts = {
    schemaVersion: 2,
    kind: 'materials-workflow/artifacts',
    runId: state.runId,
    candidate: candidateSha ? { file: candidateFile, path: `50_final/candidate/${candidateFile}`, bytes: candidateBytes, sha256: candidateSha } : null,
    deliverable: state.deliverable ? { ...state.deliverable, path: `deliverables/${state.runId}/${state.deliverable.file}` } : null,
    candidateMatchesDeliverable: state.deliverable && candidateSha ? state.deliverable.sha256 === candidateSha : null,
    clean: clean
      ? {
        ok: clean.ok === true,
        cleanDigest: clean.cleanDigest ?? null,
        candidateSha256: clean.candidateSha256 ?? null,
        sidecarSha256: clean.sidecarSha256 ?? null,
        policy: clean.policy ?? null,
        externalLinks: clean.externalLinks ?? null,
        adapter: clean.adapter ?? null,
        hits: Array.isArray(clean.hits) ? clean.hits.length : 0,
        hitRules: [...new Set((clean.hits ?? []).map((h) => h?.rule ?? h?.ruleId ?? 'hit'))].sort(),
        failures: (clean.failures ?? []).map((f) => ({ code: f.code ?? 'CLEAN_VIOLATION', rule: f.rule ?? null, where: f.where ?? null, detail: f.detail ?? f.code ?? 'clean failure' })),
        scope: clean.scope
          ? {
            scanned: clean.scope.scanned ?? null,
            chars: clean.scope.chars ?? 0,
            policy: clean.scope.policy ?? null,
            externalLinks: clean.scope.externalLinks ?? null,
            citations: clean.scope.citations ?? 0,
            references: clean.scope.references ?? 0,
            dangling: clean.scope.dangling ?? 0,
            html: clean.scope.html ?? null,
          }
          : null,
        provenance: 'engine-verified (current candidate bytes + sidecar rescanned at evidence build; not a historical check)',
      }
      : null,
    sidecarSha256: await hashOrNull(path.join(runDir, '50_final', 'deliverable.txt')),
    traceabilityFinalSha256: await hashOrNull(path.join(runDir, '50_final', 'traceability.json')),
    finalMapSha256: await hashOrNull(path.join(runDir, '50_final', 'final-map.json')),
    renderSha256: await hashOrNull(path.join(runDir, '50_final', 'render.json')),
    draftSha256: await hashOrNull(path.join(runDir, '30_draft', 'draft.md')),
    claimsSha256: await hashOrNull(path.join(runDir, '20_corpus', 'claims.jsonl')),
    verificationReportSha256: await hashOrNull(path.join(runDir, '40_verify', 'report.json')),
    render: renderRecord ? { adapter: renderRecord.adapter ?? null, candidate: renderRecord.candidate ?? null, tool: renderRecord.tool ?? null } : null,
    hashes: state.hashes ?? {},
    provenance: 'engine-verified',
  };

  // --- sources / coverage / claims / conflicts / gaps / approvals / board / commands ---
  const coverageSnapshot = coverage ?? { schemaVersion: 2, kind: 'materials-workflow/coverage', runId: state.runId, units: [], stats: { total: 0, pending: 0, used: 0, cited: 0, uncertain: 0, failed: 0, excluded: 0, covered: 0 } };
  const claimsSnapshot = {
    schemaVersion: 2,
    kind: 'materials-workflow/claims',
    runId: state.runId,
    claims: claimsRows,
    stats: {
      total: claimsRows.length,
      key: claimsRows.filter((c) => c?.key === true).length,
      keyClaimIds,
      singleSource: claimsRows.filter((c) => (c?.sources ?? []).filter((s) => typeof s?.source === 'string').length === 1).map((c) => c.id),
      byLabel: claimsRows.reduce((acc, c) => { const l = c?.label ?? '?'; acc[l] = (acc[l] ?? 0) + 1; return acc; }, {}),
    },
    provenance: { textAndLabels: 'model-attested', anchorsAndQuotes: 'engine-verified (when extraction blocks available)' },
  };
  const conflictsSnapshot = {
    schemaVersion: 2,
    kind: 'materials-workflow/conflicts',
    runId: state.runId,
    conflicts: conflictRows,
    stats: { total: conflictRows.length, resolved: conflictRows.filter((c) => c?.status === 'resolved').length, open: conflictRows.filter((c) => c?.status === 'open').length },
    provenance: { resolution: 'model-attested', byHuman: 'human-attested', openGapLink: 'engine-verified' },
  };
  const evidenceManifestEntries = manifestEntries;
  const sources = {
    schemaVersion: 2,
    kind: 'materials-workflow/sources',
    runId: state.runId,
    manifest: evidenceManifestEntries,
    extraction: extractionIndex,
    authority: authorityDoc ?? (requirement?.authority ? { ...requirement.authority, origin: 'requirement' } : (definition?.authority ? { ...definition.authority, origin: 'workflow' } : null)),
    skipped,
    hashes: {
      manifest: state.hashes?.manifest ?? null,
      requirement: state.hashes?.requirement ?? null,
      manifestActualSha256: await hashOrNull(path.join(runDir, '00_intake', 'manifest.jsonl')),
      extractionIndexActualSha256: await hashOrNull(path.join(runDir, 'extraction', 'index.jsonl')),
    },
    provenance: { hashesAndIndex: 'engine-verified', skillExtractionTools: 'workflow-declared' },
  };
  const targetRows = finalRows.length > 0 ? finalRows : traceRows;
  const requirementTrace = {
    schemaVersion: 2,
    kind: 'materials-workflow/requirement-trace',
    runId: state.runId,
    source: traceSource,
    isFinal: finalRows.length > 0,
    acceptance: summarizeAcceptance(targetRows),
    rows: targetRows,
    provenance: { rowTextAndEvidence: 'model-attested', locationsAndRefs: 'engine-verified (existence/locatability checked by gates)', wholeFileProvenance: 'model-attested (most conservative: rows are model-supplied)' },
  };
  const gapsSnapshot = {
    schemaVersion: 2,
    kind: 'materials-workflow/gaps',
    runId: state.runId,
    ...gapsSummary,
    provenance: { derivedLedger: 'engine-verified', resolution: 'model-attested', wholeFileProvenance: 'model-attested (mixed: model resolution text)' },
  };
  const approvals = {
    schemaVersion: 2,
    kind: 'materials-workflow/approvals',
    runId: state.runId,
    humanApproval,
    records: state.approvalRecords ?? [],
    confirmations: state.confirmations ?? null,
    ownershipHistory: state.ownershipHistory ?? [],
    provenance: { userQuestionsRecords: 'human-attested', policyRecords: 'workflow-declared', testDoubleRecords: 'test-double (不得作为人工批准)' },
  };
  const commands = {
    schemaVersion: 2,
    kind: 'materials-workflow/commands',
    runId: state.runId,
    preflight: await readJsonIfExists(path.join(runDir, '00_intake', 'toolchain.json')).catch(() => null),
    validators: [],
    render: renderRecord?.tool ? [{ adapter: renderRecord.adapter, tool: renderRecord.tool, startedAt: renderRecord.startedAt ?? null, finishedAt: renderRecord.finishedAt ?? null }] : [],
    extraction: extractionIndex.map((e) => ({ sourceId: e.sourceId ?? e.source ?? null, status: e.status ?? null, extractor: e.extractor ?? null })),
    provenance: { argvExitCodeHashes: 'engine-verified', validatorScopeAndVerdict: 'workflow-declared' },
  };
  // NB-E1: shallow only — no claim/gate is re-executed by evidence verify, and
  // entries never claim `--deep` or point at a CLI that does not exist yet.
  const reproductionRows = [
    ...(state.stages ?? []).flatMap((s) => (s.lastChecks ?? []).map((c) => ({
      kind: 'gate',
      id: c.checkId,
      name: c.checkId,
      gateId: c.checkId,
      stageId: s.id,
      type: c.type,
      ok: c.ok,
      executedByShallowVerify: false,
      note: SHALLOW_REPRODUCTION_NOTE,
    }))),
    ...keyClaimIds.map((claimId) => {
      const c = claimsById.get(claimId);
      return {
        kind: 'claim',
        id: claimId,
        name: `claim:${claimId}`,
        claimId,
        anchors: Array.isArray(c?.sources) ? c.sources.map((s) => ({ source: s?.source ?? null, anchor: s?.anchor ?? null })) : [],
        executedByShallowVerify: false,
        note: SHALLOW_REPRODUCTION_NOTE,
      };
    }),
  ];
  const reproductions = {
    schemaVersion: 2,
    kind: 'materials-workflow/reproductions',
    runId: state.runId,
    mode: 'shallow',
    note: '浅校验（shallow）：未重跑任何 claim/gate/外部校验器，也不重新执行验证结论；复跑条目仅为可复跑对象索引。深复跑（deep replay）是独立入口，当前未在此执行/未由本证明包声称。',
    entries: reproductionRows,
    rows: reproductionRows,
    reproductions: reproductionRows,
    knownDrift: [],
    provenance: 'engine-verified (hash/anchor index only; no claim/gate re-executed)',
  };
  const boardSnapshot = {
    schemaVersion: 2,
    kind: 'materials-workflow/board',
    runId: state.runId,
    revision: board.revision ?? state.dataRevisions?.board ?? 0,
    scopeHash: board.scopeHash ?? null,
    nextTaskOrdinal: board.nextTaskOrdinal ?? 1,
    nextVerifyOrdinal: board.nextVerifyOrdinal ?? 1,
    tasks: board.tasks ?? [],
    history: board.history ?? [],
    provenance: { structureClaimsHashes: 'engine-verified', resultSummary: 'model-attested' },
  };

  return {
    definition, preset, rubric, rubricCtx, rubricSha256: rubricCtx?.rubricSha256 ?? null,
    board, coverage, gapsDoc, authorityDoc,
    traceRows, finalRows, traceSource, acceptance, gapsSummary, aggregate,
    verification, checks, artifacts, coverageSnapshot, claimsSnapshot, conflictsSnapshot,
    sources, requirementTrace, gapsSnapshot, approvals, commands, reproductions, boardSnapshot,
    manifestEntries, extractionIndex, clean, humanApproval,
  };
}

/**
 * Build all evidence file contents + manifest in memory (no writes).
 * Deterministic given identical inputs and `generatedAt`/`sealedAt`.
 */
export async function buildEvidenceFiles({ workspace, runDir, layout, state, requirement, seal = false, generatedAt = null, sealedAt = null, clock }) {
  const data = await collectData({ workspace, runDir, layout, state, requirement });
  const now = generatedAt ?? nowIso(clock);
  const isSealed = seal === true;
  const finalSealedAt = isSealed ? (sealedAt ?? now) : null;
  // Evidence assembly time is distinct from the aggregate's generation time.
  data.verification.assembledAt = now;
  if (!data.verification.generatedAt) data.verification.generatedAt = now;
  const rawFiles = [
    ['requirement-trace.json', data.requirementTrace],
    ['coverage.json', data.coverageSnapshot],
    ['claims.json', data.claimsSnapshot],
    ['sources.json', data.sources],
    ['conflicts.json', data.conflictsSnapshot],
    ['gaps.json', data.gapsSnapshot],
    ['checks.json', data.checks],
    ['verification.json', data.verification],
    ['approvals.json', data.approvals],
    ['board.json', data.boardSnapshot],
    ['commands.json', data.commands],
    ['artifacts.json', data.artifacts],
    ['reproductions.json', data.reproductions],
  ];
  const files = [];
  const provenanceMap = {};
  for (const [name, content] of rawFiles) {
    const text = jsonText(content);
    files.push({ path: name, text, bytes: Buffer.byteLength(text, 'utf8'), sha256: hashText(text), provenance: EVIDENCE_FILE_PROVENANCE[name] ?? 'engine-verified' });
    provenanceMap[name] = EVIDENCE_FILE_PROVENANCE[name] ?? 'engine-verified';
  }

  const humanApproval = data.humanApproval;
  const candidateSha = data.artifacts.candidate?.sha256 ?? null;
  const manifest = {
    schemaVersion: PROOF_SCHEMA_VERSION,
    kind: PROOF_KIND,
    reqId: state.runId,
    runId: state.runId,
    status: isSealed ? 'complete' : 'in-progress',
    generatedAt: now,
    generatedFromRevision: state.revision,
    dataRevisions: {
      coverage: state.dataRevisions?.coverage ?? 0,
      board: state.dataRevisions?.board ?? 0,
    },
    workflow: {
      id: state.workflow?.id ?? data.definition?.id ?? null,
      version: state.workflow?.version ?? data.definition?.version ?? null,
      sha256: state.workflow?.sha256 ?? state.hashes?.definition ?? null,
      scope: data.definition?.scope ?? null,
      path: data.definition?.path ?? null,
    },
    preset: {
      id: state.preset?.id ?? data.preset?.id ?? null,
      version: state.preset?.version ?? data.preset?.version ?? null,
      sha256: state.preset?.sha256 ?? state.hashes?.preset ?? null,
    },
    rubric: data.rubricCtx?.rubric
      ? {
        id: data.rubricCtx.rubric.id ?? null,
        version: data.rubricCtx.rubric.version ?? null,
        sha256: data.rubricCtx.rubricSha256 ?? state.hashes?.rubric ?? hashCanonical(data.rubricCtx.rubric),
      }
      : null,
    requirementSha256: state.hashes?.requirement ?? null,
    sourcesManifestSha256: state.hashes?.manifest ?? null,
    deliverable: state.deliverable
      ? { path: `deliverables/${state.runId}/${state.deliverable.file}`, file: state.deliverable.file, bytes: state.deliverable.bytes, sha256: state.deliverable.sha256, format: state.deliverable.format ?? requirement?.deliverable?.format ?? null }
      : null,
    candidate: candidateSha ? { file: data.artifacts.candidate.file, sha256: candidateSha } : null,
    clean: data.artifacts.clean
      ? {
        ok: data.artifacts.clean.ok,
        cleanDigest: data.artifacts.clean.cleanDigest,
        candidateSha256: data.artifacts.clean.candidateSha256,
        sidecarSha256: data.artifacts.clean.sidecarSha256,
        policy: data.artifacts.clean.policy,
        externalLinks: data.artifacts.clean.externalLinks,
        adapter: data.artifacts.clean.adapter,
      }
      : null,
    humanApproval,
    acceptance: { met: data.acceptance.met, partial: data.acceptance.partial, unmet: data.acceptance.unmet, metAll: data.acceptance.metAll },
    gaps: { open: data.gapsSummary.open, accepted: data.gapsSummary.accepted, resolved: data.gapsSummary.resolved },
    evidenceFiles: [],
    tool: { name: TOOL_NAME, version: TOOL_VERSION },
    dsh: { version: null },
    node: process.version,
    sealedAt: finalSealedAt,
    provenance: provenanceMap,
  };

  // Reports are generated from the same machine model; their hashes go into the manifest.
  const vr = data.verification.rubric;
  const model = {
    manifest,
    requirement,
    traceRows: data.traceRows,
    gaps: data.gapsSnapshot,
    claims: data.claimsSnapshot,
    coverage: data.coverage,
    verification: data.verification,
    approvals: data.approvals,
    checks: data.checks,
    artifacts: data.artifacts,
    board: data.boardSnapshot,
    commands: data.commands,
    reproductions: data.reproductions,
    authority: data.sources.authority,
    conflicts: data.conflictsSnapshot,
    summary: {
      verificationSummary: `VT done ${data.verification.stats.done}/${data.verification.stats.total}；open blocking/major（严格规则）=${data.verification.openBlockingMajor}；invalid finding status=${data.verification.invalidStatuses?.length ?? 0}；结论为 model-attested（结构绑定 engine-verified）`,
      rubricSummary: vr?.applicable
        ? `引擎重算 weightedAverage=${vr.weightedAverage ?? '?'}（thresholdSource=${vr.thresholdSource}）；报告自报 reportedWeightedAverage=${vr.reportedWeightedAverage ?? '?'}（model-attested，未采信为引擎值）；scores 为 model-attested`
        : `未应用/未启用 rubric（${vr?.required ? 'required=true 但无可用引擎 rubric 快照' : '无引擎 rubric 快照'}；未重算，不得引用自报值作为引擎重算）`,
      cleanSummary: data.artifacts.clean
        ? `${data.artifacts.clean.ok ? 'pass' : 'fail'}（当前候选/侧车复扫；hits=${data.artifacts.clean.hits}；cleanDigest=${data.artifacts.clean.cleanDigest ?? '?'}；engine-verified）`
        : '未运行/未记录（无 requirement 或 clean 扫描未执行）',
    },
  };
  const md = renderReportMd(model);
  const html = renderReportHtml(md, { title: `证明报告：${state.runId}` });
  // The human report lists the machine-JSON evidence index (excluding itself;
  // a report cannot contain its own hash).
  manifest.evidenceFiles = files.map((f) => ({ path: f.path, bytes: f.bytes, sha256: f.sha256, provenance: f.provenance }));
  for (const [name, text] of [['report.md', md], ['report.html', html]]) {
    files.push({ path: name, text, bytes: Buffer.byteLength(text, 'utf8'), sha256: hashText(text), provenance: EVIDENCE_FILE_PROVENANCE[name] });
  }
  // Manifest evidenceFiles covers every file except manifest.json itself.
  manifest.evidenceFiles = files.map((f) => ({ path: f.path, bytes: f.bytes, sha256: f.sha256, provenance: f.provenance }));
  const manifestText = jsonText(manifest);
  return { files, manifest, manifestText, model };
}

function sameDataRevisions(manifest, state) {
  return (manifest?.dataRevisions?.coverage ?? 0) === (state.dataRevisions?.coverage ?? 0)
    && (manifest?.dataRevisions?.board ?? 0) === (state.dataRevisions?.board ?? 0);
}

/**
 * Rebuild + write evidence for `state`. `seal:true` writes status:'complete'
 * with sealedAt (publish transaction / completed reconcile).
 *
 * NB-E5 idempotency: when an already-sealed manifest is at the same
 * generatedFromRevision/dataRevisions, reuse its generatedAt/sealedAt and, if
 * every rebuilt file + the manifest are byte-identical to disk, skip the write
 * entirely (so two `buildEvidence` calls on a completed run keep sealedAt).
 */
export async function buildEvidenceForState({ workspace, runDir, layout, state, requirement = null, seal = false, generatedAt = null, sealedAt = null, clock }) {
  const req = requirement ?? (await readJsonIfExists(path.join(runDir, RUN_PATHS.requirementSnapshot)).catch(() => null));
  const evidenceDir = layout?.evidenceDir ?? path.join(path.resolve(workspace), 'evidence', state.runId);
  const manifestFile = manifestFileOf(evidenceDir);
  const existing = await readJsonIfExists(manifestFile).catch(() => null);
  let reuseGeneratedAt = generatedAt;
  let reuseSealedAt = sealedAt;
  let existingSealedSame = false;
  if (
    seal === true
    && isPlainObject(existing)
    && existing.kind === PROOF_KIND
    && existing.status === 'complete'
    && existing.generatedFromRevision === state.revision
    && sameDataRevisions(existing, state)
    && typeof existing.generatedAt === 'string'
    && typeof existing.sealedAt === 'string'
  ) {
    existingSealedSame = true;
    reuseGeneratedAt = reuseGeneratedAt ?? existing.generatedAt;
    reuseSealedAt = reuseSealedAt ?? existing.sealedAt;
  }
  const built = await buildEvidenceFiles({ workspace, runDir, layout, state, requirement: req, seal, generatedAt: reuseGeneratedAt, sealedAt: reuseSealedAt, clock });
  if (existingSealedSame) {
    const diskManifestText = await readFile(manifestFile, 'utf8').catch(() => null);
    let identical = diskManifestText !== null && diskManifestText === built.manifestText;
    if (identical) {
      for (const f of built.files) {
        // eslint-disable-next-line no-await-in-loop -- small evidence set
        const diskSha = await hashOrNull(path.join(evidenceDir, ...f.path.split('/')));
        if (diskSha !== f.sha256) { identical = false; break; }
      }
    }
    if (identical) {
      return {
        manifest: existing,
        evidenceDir,
        files: Array.isArray(existing.evidenceFiles) ? existing.evidenceFiles : built.files.map((f) => ({ path: f.path, bytes: f.bytes, sha256: f.sha256, provenance: f.provenance })),
        unchanged: true,
      };
    }
  }
  // Write all non-manifest files first, then the manifest that hashes them.
  for (const f of built.files) {
    // eslint-disable-next-line no-await-in-loop -- ordered evidence write (manifest last)
    await writeFileAtomic(path.join(evidenceDir, ...f.path.split('/')), f.text);
  }
  await writeFileAtomic(manifestFile, built.manifestText);
  return {
    manifest: built.manifest,
    evidenceDir,
    files: built.files.map((f) => ({ path: f.path, bytes: f.bytes, sha256: f.sha256, provenance: f.provenance })),
    unchanged: false,
  };
}

/** Read evidence manifest (null when missing/unreadable). */
export async function readEvidenceManifest(layout) {
  const file = manifestFileOf(layout.evidenceDir);
  try {
    return await readJsonIfExists(file);
  } catch {
    return undefined;
  }
}

/**
 * Evidence freshness vs state: stale when manifest missing, generatedFromRevision
 * differs, dataRevisions.{coverage,board} differ, or completed run lacks a seal
 * at the final revision.
 */
export async function evidenceStatusFor({ layout, state }) {
  const manifest = await readEvidenceManifest(layout);
  if (!manifest || typeof manifest !== 'object') {
    return { exists: false, stale: true, reason: 'manifest-missing', status: null, generatedFromRevision: null, sealedAt: null };
  }
  let stale = false;
  const reasons = [];
  if (manifest.generatedFromRevision !== state.revision) { stale = true; reasons.push('revision-behind'); }
  if ((manifest.dataRevisions?.coverage ?? 0) !== (state.dataRevisions?.coverage ?? 0) || (manifest.dataRevisions?.board ?? 0) !== (state.dataRevisions?.board ?? 0)) {
    stale = true; reasons.push('dataRevisions-behind');
  }
  if (state.status === 'completed') {
    if (manifest.status !== 'complete') { stale = true; reasons.push('not-sealed'); }
    if (!manifest.sealedAt) { stale = true; reasons.push('missing-sealedAt'); }
  }
  if (manifest.status === 'complete' && state.status !== 'completed') { stale = true; reasons.push('sealed-but-not-completed'); }
  return {
    exists: true,
    stale,
    reasons,
    status: manifest.status ?? null,
    generatedFromRevision: manifest.generatedFromRevision ?? null,
    sealedAt: manifest.sealedAt ?? null,
    evidenceDir: layout.evidenceDir,
    humanApproval: manifest.humanApproval ?? null,
  };
}

/**
 * Public `buildEvidence(workspace, runId)` (§2.3): rebuild at current state;
 * seals completed runs. Runs inside the run lock and re-reads
 * state/requirement/workflow/preset inside the lock (NB-E5).
 */
export async function buildEvidence(workspace, runId) {
  const { loadRunForRead } = await import('../run/resolve.js');
  const { layoutForRun } = await import('../run/paths.js');
  const { readState } = await import('../journal.js');
  const { withRunLock } = await import('../lock.js');
  const { MaterialsError } = await import('../errors.js');
  const initial = await loadRunForRead(workspace, runId);
  if (initial.v1) throw new MaterialsError('LEGACY_RUN_READ_ONLY', { message: 'v1 run 证据只能通过迁移生成 legacy 包' });
  const runDir = initial.runDir;
  return withRunLock(runDir, async () => {
    const state = await readState(runDir);
    if (!state) throw new MaterialsError('RUN_UNREADABLE', { message: `run 不存在或状态文件缺失：${runId}` });
    const requirement = (await readJsonIfExists(path.join(runDir, RUN_PATHS.requirementSnapshot)).catch(() => null)) ?? initial.requirement ?? null;
    const layout = requirement ? await layoutForRun(workspace, runId, { requirement }) : initial.layout;
    const seal = state.status === 'completed';
    const built = await buildEvidenceForState({ workspace, runDir, layout, state, requirement, seal });
    return {
      ok: true,
      runId,
      evidenceDir: built.evidenceDir,
      manifest: built.manifest,
      files: built.files,
      sealed: seal,
      sealedAt: built.manifest.sealedAt ?? null,
      unchanged: built.unchanged === true,
      generatedFromRevision: built.manifest.generatedFromRevision,
    };
  });
}

/** Append an audit row for a control-plane attempt (used by tests/proof). */
export async function appendEvidenceAudit(runDir, event) {
  await appendJsonl(path.join(path.resolve(runDir), '.workflow', 'evidence-audit.jsonl'), [{ at: nowIso(), id: randomUUID(), ...event }]);
}
