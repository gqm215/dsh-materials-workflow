/**
 * Proof-pack builder (spec §7.5.1–7.5.3; minimal but real).
 *
 * Writes machine JSON + deterministic report.md/report.html into
 * `evidence/<req-id>/`; manifest.json hashes every other file and records
 * generatedFromRevision / dataRevisions / sealedAt / provenance.
 *
 * Provenance discipline: model/human/workflow statements are labelled as such;
 * only engine recomputation (hashes, existence, ledger/board state, clean
 * scans) is engine-verified.
 */

import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { appendJsonl, hashFile, hashText, listFiles, pathExists, readJsonIfExists, writeJsonAtomic, writeFileAtomic, jsonText } from '../fsx.js';
import { nowIso } from '../time.js';
import { RUN_PATHS } from '../constants.js';
import { hashCanonical, isPlainObject } from '../run/util.js';
import { readBoard, listVerifyTasks } from '../run/board-lite.js';
import { readVerificationReport } from '../run/verify.js';
import { renderReportHtml, renderReportMd } from './report.js';

export const PROOF_KIND = 'materials-workflow/proof-pack';
export const PROOF_SCHEMA_VERSION = 2;
export const TOOL_NAME = 'dsh-materials-workflow';
export const TOOL_VERSION = '0.2.0';

export const EVIDENCE_FILE_PROVENANCE = Object.freeze({
  'requirement-trace.json': 'engine-verified',
  'coverage.json': 'engine-verified',
  'claims.json': 'model-attested',
  'sources.json': 'engine-verified',
  'conflicts.json': 'model-attested',
  'gaps.json': 'engine-verified',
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
    const { readFile } = await import('node:fs/promises');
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

function deriveHumanApproval(state, definition) {
  if (state.outcome?.humanApproval) return state.outcome.humanApproval;
  const finalRec = [...(state.approvalRecords ?? [])].reverse().find((r) => r && r.gate === 'final' && r.decision === 'approve');
  if (finalRec) return finalRec.actor?.via === 'userQuestions' && finalRec.decidedBy === 'human' ? 'approved' : 'none';
  if (state.confirmations?.final?.status === 'waived') return 'waived';
  if (state.status === 'completed') return 'none';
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

  // --- verification ---
  const vt = listVerifyTasks(board);
  const reports = [];
  for (const task of vt) {
    // eslint-disable-next-line no-await-in-loop -- small list
    const report = await readVerificationReport(runDir, task.id);
    reports.push({ task, report });
  }
  const aggregate = await readJsonIfExists(path.join(runDir, '40_verify', 'report.json')).catch(() => null);
  const allFindings = [];
  for (const { task, report } of reports) {
    for (const f of report?.findings ?? []) allFindings.push({ ...f, taskId: task.id });
  }
  const keyClaimRows = [];
  const kcMap = new Map();
  for (const c of claimsRows) if (c && c.key === true && typeof c.id === 'string') kcMap.set(c.id, { claimId: c.id, verdicts: [] });
  for (const { task, report } of reports) {
    for (const kc of report?.keyClaims ?? []) {
      if (!kcMap.has(kc.claimId)) kcMap.set(kc.claimId, { claimId: kc.claimId, verdicts: [] });
      kcMap.get(kc.claimId).verdicts.push({ taskId: task.id, ...kc });
    }
  }
  keyClaimRows.push(...kcMap.values());
  const verification = {
    schemaVersion: 2,
    kind: 'materials-workflow/verification',
    runId: state.runId,
    generatedAt: null,
    criticalDomains: definition?.verification?.criticalDomains ?? [],
    tasks: reports.map(({ task, report }) => ({
      id: task.id,
      taskDefId: task.taskDefId ?? task.coversTaskDefId ?? null,
      role: task.role,
      covers: task.covers ?? [],
      status: task.status,
      attempts: task.attempts ?? 0,
      claimSessionId: task.claim?.sessionId ?? task.result?.by?.sessionId ?? null,
      subjects: report?.subjects ?? task.subject ?? null,
      verdict: report?.verdict ?? task.result?.verdict ?? null,
      findings: report?.findings ?? [],
      reportProvenance: 'model-attested',
    })),
    keyClaims: keyClaimRows.length > 0 ? keyClaimRows : (aggregate?.keyClaims ?? []),
    acceptance: aggregate?.acceptance ?? [],
    findings: allFindings.length > 0 ? allFindings : (aggregate?.findings ?? []),
    rubric: aggregate?.rubric ?? reports.find((r) => r.report?.rubric)?.report?.rubric ?? null,
    stats: { total: vt.length, done: vt.filter((t) => t.status === 'done').length },
    independence: {
      producerSessionIds: state.actors?.producerSessionIds ?? [],
      verifierSessionIds: state.actors?.verifierSessionIds ?? [],
      disjoint: !(state.actors?.producerSessionIds ?? []).some((s) => (state.actors?.verifierSessionIds ?? []).includes(s)),
      note: 'role/session independence, not process isolation',
    },
    modelInheritance: 'configured-not-verified',
    modelInheritanceNote: '子代理模型继承由 DSH 派发时决定；运行期无法证明，标 configured-not-verified（见 §2.4）',
    humanReview: state.confirmations?.final?.status === 'confirmed' ? 'final-approval' : (state.confirmations?.final?.status === 'waived' ? 'not-performed' : 'pending'),
    provenance: {
      structuralValidation: 'engine-verified',
      verdictsAndSemantics: 'model-attested',
      sessionBinding: 'engine-verified',
    },
  };

  // --- checks ---
  const historyRows = await readJsonlRows(path.join(runDir, '.workflow', 'checks-history.jsonl'));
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
    attempts: historyRows,
    provenance: { builtinChecks: 'engine-verified', commandChecks: 'workflow-declared' },
  };

  // --- artifacts ---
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
  const artifacts = {
    schemaVersion: 2,
    kind: 'materials-workflow/artifacts',
    runId: state.runId,
    candidate: candidateSha ? { file: candidateFile, path: `50_final/candidate/${candidateFile}`, bytes: candidateBytes, sha256: candidateSha } : null,
    deliverable: state.deliverable ? { ...state.deliverable, path: `deliverables/${state.runId}/${state.deliverable.file}` } : null,
    candidateMatchesDeliverable: state.deliverable && candidateSha ? state.deliverable.sha256 === candidateSha : null,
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
    hashes: { manifest: state.hashes?.manifest ?? null, requirement: state.hashes?.requirement ?? null },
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
    provenance: { rowTextAndEvidence: 'model-attested', locationsAndRefs: 'engine-verified (existence/locatability checked by gates)' },
  };
  const gapsSnapshot = {
    schemaVersion: 2,
    kind: 'materials-workflow/gaps',
    runId: state.runId,
    ...gapsSummary,
    provenance: { derivedLedger: 'engine-verified', resolution: 'model-attested' },
  };
  const approvals = {
    schemaVersion: 2,
    kind: 'materials-workflow/approvals',
    runId: state.runId,
    humanApproval: deriveHumanApproval(state, definition),
    records: state.approvalRecords ?? [],
    confirmations: state.confirmations ?? null,
    ownershipHistory: state.ownershipHistory ?? [],
    provenance: { userQuestionsRecords: 'human-attested', policyRecords: 'workflow-declared', testDoubleRecords: 'test-double (不得作为人工批准)' },
  };
  const targetRow = (requirement?.acceptance ?? []).length;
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
  const reproductions = {
    schemaVersion: 2,
    kind: 'materials-workflow/reproductions',
    runId: state.runId,
    reproductions: [
      ...(state.stages ?? []).flatMap((s) => (s.lastChecks ?? []).map((c) => ({
        kind: 'gate',
        gateId: c.checkId,
        stageId: s.id,
        type: c.type,
        command: `node bin/materials.mjs verify --run ${state.runId} --gate ${c.checkId}`,
        ok: c.ok,
        provenance: c.provenance ?? 'engine-verified',
      }))),
      ...claimsRows.filter((c) => c?.key === true && typeof c.id === 'string').map((c) => ({
        kind: 'claim',
        claimId: c.id,
        command: `node bin/materials.mjs claim --run ${state.runId} --claim ${c.id}`,
        anchors: Array.isArray(c.sources) ? c.sources.map((s) => ({ source: s?.source ?? null, anchor: s?.anchor ?? null })) : [],
        provenance: 'engine-verified for anchor/quote; semantics model-attested',
      })),
    ],
    knownDrift: [],
    note: 'SEMANTIC_SUPPORT_IS_NOT_PROVEN_BY_ENGINE: 语义支持/结论正确性属 model-attested；引擎仅复跑锚点/引文/哈希/结构检查。',
    provenance: 'engine-verified',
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
    definition, preset, rubric, board, coverage, gapsDoc, authorityDoc,
    traceRows, finalRows, traceSource, acceptance, gapsSummary, aggregate,
    verification, checks, artifacts, coverageSnapshot, claimsSnapshot, conflictsSnapshot,
    sources, requirementTrace, gapsSnapshot, approvals, commands, reproductions, boardSnapshot,
    manifestEntries, extractionIndex,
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
  // freeze the aggregate verification timestamp to the evidence generation time
  data.verification.generatedAt = now;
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

  const humanApproval = deriveHumanApproval(state, data.definition);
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
    rubric: data.rubric
      ? { id: data.rubric.id ?? null, version: data.rubric.version ?? null, sha256: state.hashes?.rubric ?? hashCanonical(data.rubric) }
      : null,
    requirementSha256: state.hashes?.requirement ?? null,
    sourcesManifestSha256: state.hashes?.manifest ?? null,
    deliverable: state.deliverable
      ? { path: `deliverables/${state.runId}/${state.deliverable.file}`, file: state.deliverable.file, bytes: state.deliverable.bytes, sha256: state.deliverable.sha256, format: state.deliverable.format ?? requirement?.deliverable?.format ?? null }
      : null,
    candidate: candidateSha ? { file: data.artifacts.candidate.file, sha256: candidateSha } : null,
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
      verificationSummary: `VT done ${data.verification.stats.done}/${data.verification.stats.total}；open blocking/major 由发现列表披露；结论为 model-attested`,
      rubricSummary: data.verification.rubric ? `weightedAverage=${data.verification.rubric.weightedAverage ?? '?'}（引擎重算）` : '未启用（no effective rubric）',
      cleanSummary: (() => {
        const renderStage = (state.stages ?? []).find((s) => s.kind === 'render');
        const clean = (renderStage?.lastChecks ?? []).find((c) => c.type === 'clean-deliverable');
        return clean ? `${clean.ok ? 'pass' : 'fail'}（hits=${clean.scope?.hits?.length ?? 0}）` : '未运行/未记录';
      })(),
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

/**
 * Rebuild + write evidence for `state`. `seal:true` writes status:'complete'
 * with sealedAt (publish transaction / completed reconcile).
 */
export async function buildEvidenceForState({ workspace, runDir, layout, state, requirement = null, seal = false, generatedAt = null, sealedAt = null, clock }) {
  const req = requirement ?? (await readJsonIfExists(path.join(runDir, RUN_PATHS.requirementSnapshot)).catch(() => null));
  const evidenceDir = layout?.evidenceDir ?? path.join(path.resolve(workspace), 'evidence', state.runId);
  const built = await buildEvidenceFiles({ workspace, runDir, layout, state, requirement: req, seal, generatedAt, sealedAt, clock });
  // Write all non-manifest files first, then the manifest that hashes them.
  for (const f of built.files) {
    // eslint-disable-next-line no-await-in-loop -- ordered evidence write (manifest last)
    await writeFileAtomic(path.join(evidenceDir, ...f.path.split('/')), f.text);
  }
  await writeFileAtomic(manifestFileOf(evidenceDir), built.manifestText);
  return { manifest: built.manifest, evidenceDir, files: built.files.map((f) => ({ path: f.path, bytes: f.bytes, sha256: f.sha256, provenance: f.provenance })) };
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

/** Public `buildEvidence(workspace, runId)` (§2.3): rebuild at current state; seals completed runs. */
export async function buildEvidence(workspace, runId) {
  const { loadRunForRead } = await import('../run/resolve.js');
  const rec = await loadRunForRead(workspace, runId);
  if (rec.v1) throw new (await import('../errors.js')).MaterialsError('LEGACY_RUN_READ_ONLY', { message: 'v1 run 证据只能通过迁移生成 legacy 包' });
  const seal = rec.state.status === 'completed';
  const built = await buildEvidenceForState({ workspace, runDir: rec.runDir, layout: rec.layout, state: rec.state, requirement: rec.requirement, seal });
  return {
    ok: true,
    runId,
    evidenceDir: built.evidenceDir,
    manifest: built.manifest,
    files: built.files,
    sealed: seal,
    generatedFromRevision: built.manifest.generatedFromRevision,
  };
}

/** Append an audit row for a control-plane attempt (used by tests/proof). */
export async function appendEvidenceAudit(runDir, event) {
  await appendJsonl(path.join(path.resolve(runDir), '.workflow', 'evidence-audit.jsonl'), [{ at: nowIso(), id: randomUUID(), ...event }]);
}
