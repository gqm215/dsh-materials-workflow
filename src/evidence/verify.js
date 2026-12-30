/**
 * Proof-pack self-verification (spec §7.5.4, SHALLOW mode only).
 *
 * Shallow checks (cheap, never re-executes claims/gates/validators):
 *   - manifest schema; evidenceFiles cover every file in evidence/<req-id>/
 *     (except manifest itself) with matching bytes/sha256; non-integer
 *     `bytes` is a tamper issue (never silently skipped);
 *   - state/status/sealedAt/generatedFromRevision/dataRevisions alignment;
 *   - manifest key fields vs state: workflow/preset/rubric/requirement/
 *     sources manifest/candidate/deliverable/acceptance/gaps/humanApproval;
 *   - sources.json manifest + extraction index vs current files;
 *   - approvals.json records/confirmations deep-equal state + humanApproval
 *     derivation (approved only for decidedBy=human && actor.via=userQuestions);
 *   - board: evidence board tasks vs current board; done VT result.reportSha256
 *     vs the actual report file on disk; evidence verification.json task
 *     binding fields vs board/disk; findings/rubric/verdict re-derivation;
 *   - final approval subjects vs `finalSubjects()` recomputed on current bytes
 *     (mismatch → APPROVAL_SUBJECT_MISMATCH);
 *   - clean: `evaluateClean()` on current candidate bytes + sidecar vs
 *     artifacts.json/manifest cleanDigest (CLEAN_DELIVERABLE_MISMATCH);
 *   - regenerate ALL machine JSON + report.md/report.html in memory from the
 *     same model and compare to disk/manifest (catches tamper + rewritten
 *     manifest).
 *
 * Deep re-runs (claims/gates/validators) are a separate entry point (not here;
 * `reproductions.json` is a shallow index and explicitly says nothing was
 * re-executed). Never modifies files or state.
 *
 * Always returns `{ok, issues:[{code,reason,message,file,expectedSha256,
 * actualSha256,...}], exitCode}` where exitCode is 0 (ok), 2 (config/unreadable
 * argument) or 3 (tamper/incomplete evidence).
 */

import path from 'node:path';
import { readFile, stat } from 'node:fs/promises';
import { hashFile, hashText, readJsonIfExists } from '../fsx.js';
import { RUN_PATHS } from '../constants.js';
import { nowIso } from '../time.js';
import { loadRunForRead } from '../run/resolve.js';
import {
  buildEvidenceFiles,
  manifestFileOf,
  deriveHumanApproval,
  collectVerificationFindings,
  summarizeFindings,
  buildRubricEvidence,
  buildCheckAttempts,
} from './build.js';
import { deepEqual, hashCanonical } from '../run/util.js';
import { readBoard, listVerifyTasks, verifyReportFile } from '../run/board-lite.js';
import { readVerificationReport } from '../run/verify.js';
import { verifyFreshness } from '../run/verify-freshness.js';
import { evaluateClean } from '../run/clean-eval.js';
import { loadRubricContext } from '../gates/rubric-eval.js';
import { finalSubjects } from '../run/subjects.js';

const CODE_TAMPERED = 'EVIDENCE_TAMPERED';
const CODE_INCOMPLETE = 'EVIDENCE_INCOMPLETE';
const CODE_CONFIG = 'EVIDENCE_CONFIG';

function defaultCodeFor(reason) {
  const r = String(reason ?? '');
  if (/missing|absent|not-recorded/.test(r)) return CODE_INCOMPLETE;
  return CODE_TAMPERED;
}

function issue(file, reason, expectedSha256 = null, actualSha256 = null, code = null, message = null, extra = {}) {
  return {
    code: code ?? defaultCodeFor(reason),
    file,
    reason,
    message: message ?? `${file}: ${reason}`,
    expectedSha256: expectedSha256 ?? null,
    actualSha256: actualSha256 ?? null,
    ...extra,
  };
}

async function shaOrNull(file) {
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

function summarizeAcceptance(rows) {
  let met = 0; let partial = 0; let unmet = 0;
  for (const row of rows ?? []) {
    if (row?.status === 'met') met += 1;
    else if (row?.status === 'partial') partial += 1;
    else if (row?.status === 'unmet') unmet += 1;
  }
  return { met, partial, unmet, total: (rows ?? []).length, metAll: (rows ?? []).length > 0 && partial === 0 && unmet === 0 };
}

function summarizeGaps(gapsDoc) {
  const gaps = Array.isArray(gapsDoc?.gaps) ? gapsDoc.gaps : [];
  let open = 0; let accepted = 0; let resolved = 0;
  for (const g of gaps) {
    const status = g?.status ?? 'open';
    if (status === 'accepted') accepted += 1;
    else if (status === 'resolved' || status === 'closed') resolved += 1;
    else open += 1;
  }
  return { gaps, open, accepted, resolved };
}

/**
 * @param {object} input
 * @param {string} input.workspace
 * @param {object} input.record - `{runId, runDir, state, requirement, layout}`
 * @returns {Promise<{ok:boolean, issues:object[], status:string|null, checkedAt:string, exitCode:number}>}
 */
export async function verifyEvidenceForRun({ workspace, record, now = null }) {
  const { runId, runDir, state, requirement, layout } = record;
  const issues = [];
  const add = (file, reason, expectedSha256 = null, actualSha256 = null, code = null, message = null, extra = {}) => {
    const key = `${code ?? defaultCodeFor(reason)}\u0000${file}\u0000${reason}`;
    if (issues.some((i) => `${i.code}\u0000${i.file}\u0000${i.reason}` === key)) return;
    issues.push(issue(file, reason, expectedSha256, actualSha256, code, message, extra));
  };
  const evidenceDir = layout.evidenceDir;
  const manifestFile = manifestFileOf(evidenceDir);
  const checkedAt = now ?? nowIso();
  const manifest = await readJsonIfExists(manifestFile).catch(() => undefined);
  if (!manifest || typeof manifest !== 'object') {
    return {
      ok: false,
      issues: [issue('manifest.json', 'missing-or-unreadable', null, null, CODE_INCOMPLETE)],
      status: null,
      humanApproval: null,
      generatedFromRevision: null,
      sealedAt: null,
      evidenceDir,
      checkedAt,
      runId,
      exitCode: 3,
    };
  }
  // --- manifest schema / run identity ---
  if (manifest.schemaVersion !== 2) add('manifest.json', 'schemaVersion-not-2');
  if (manifest.kind !== 'materials-workflow/proof-pack') add('manifest.json', 'kind-invalid');
  if (manifest.reqId !== runId || manifest.runId !== runId) add('manifest.json', 'run-identity-mismatch');
  if (typeof manifest.generatedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(manifest.generatedAt)) add('manifest.json', 'generatedAt-invalid');
  if (!Array.isArray(manifest.evidenceFiles) || manifest.evidenceFiles.length === 0) {
    add('manifest.json', 'evidenceFiles-missing', null, null, CODE_INCOMPLETE);
  }
  // --- state alignment ---
  if (manifest.generatedFromRevision !== state.revision) {
    add('manifest.json', `generatedFromRevision(${manifest.generatedFromRevision}) != state.revision(${state.revision})`);
  }
  if ((manifest.dataRevisions?.coverage ?? 0) !== (state.dataRevisions?.coverage ?? 0)) add('manifest.json', 'dataRevisions.coverage-mismatch');
  if ((manifest.dataRevisions?.board ?? 0) !== (state.dataRevisions?.board ?? 0)) add('manifest.json', 'dataRevisions.board-mismatch');
  if (state.status === 'completed') {
    if (manifest.status !== 'complete') add('manifest.json', `status(${manifest.status}) must be complete for completed run`);
    if (!manifest.sealedAt) add('manifest.json', 'sealedAt-missing-for-completed-run');
    if (manifest.generatedFromRevision !== state.revision) add('manifest.json', 'completed-evidence-not-at-final-revision');
    if (!deepEqual(manifest.deliverable ?? null, {
      path: `deliverables/${runId}/${state.deliverable?.file}`,
      file: state.deliverable?.file ?? null,
      bytes: state.deliverable?.bytes ?? null,
      sha256: state.deliverable?.sha256 ?? null,
      format: state.deliverable?.format ?? requirement?.deliverable?.format ?? null,
    })) {
      add('manifest.json', 'deliverable-binding-mismatch');
    }
  } else {
    if (manifest.status === 'complete') add('manifest.json', 'sealed-evidence-for-active-run');
    if (manifest.status !== 'in-progress') add('manifest.json', `status(${manifest.status}) must be in-progress for active run`);
    if (manifest.sealedAt) add('manifest.json', 'sealedAt-set-for-active-run');
  }

  // --- load snapshots + evidence documents ---
  const workflow = await readJsonIfExists(path.join(runDir, RUN_PATHS.definitionSnapshot)).catch(() => null);
  const preset = await readJsonIfExists(path.join(runDir, RUN_PATHS.presetSnapshot)).catch(() => null);
  const ev = async (name) => readJsonIfExists(path.join(evidenceDir, name)).catch(() => null);
  const evApprovals = await ev('approvals.json');
  const evBoard = await ev('board.json');
  const evVerification = await ev('verification.json');
  const evSources = await ev('sources.json');
  const evArtifacts = await ev('artifacts.json');
  const evGaps = await ev('gaps.json');
  const evTrace = await ev('requirement-trace.json');

  // --- evidence files coverage + hashes ---
  let actual = [];
  try {
    actual = await (await import('../fsx.js')).listFiles(evidenceDir, { recursive: true, allowMissing: true });
  } catch {
    actual = [];
  }
  const actualFiles = actual.filter((rel) => rel !== 'manifest.json').map((rel) => rel.replace(/\\/g, '/'));
  const declared = new Map((Array.isArray(manifest.evidenceFiles) ? manifest.evidenceFiles : []).map((e) => [String(e?.path), e]));
  const actualSet = new Set(actualFiles);
  for (const rel of actualFiles) {
    const entry = declared.get(rel);
    if (!entry) {
      add(rel, 'unexpected-file-not-in-manifest', null, await shaOrNull(path.join(evidenceDir, ...rel.split('/'))));
      continue;
    }
    const abs = path.join(evidenceDir, ...rel.split('/'));
    // eslint-disable-next-line no-await-in-loop -- small evidence set
    const actualSha = await shaOrNull(abs);
    if (actualSha !== entry.sha256) add(rel, 'sha256-mismatch', entry.sha256 ?? null, actualSha);
    if (Number.isInteger(entry.bytes) && entry.bytes >= 0) {
      // eslint-disable-next-line no-await-in-loop
      const info = await stat(abs).catch(() => null);
      if (!info || info.size !== entry.bytes) add(rel, 'bytes-mismatch', String(entry.bytes), info ? String(info.size) : null);
    } else {
      // NB-E8: non-integer evidence-bytes is an issue, never silently skipped.
      add(rel, 'bytes-invalid', String(entry.bytes), null, CODE_TAMPERED, `${rel}: manifest bytes 必须是非负整数（收到 ${JSON.stringify(entry.bytes)}）`);
    }
  }
  for (const rel of declared.keys()) {
    if (rel === 'manifest.json') continue;
    if (!actualSet.has(rel)) add(rel, 'declared-file-missing', declared.get(rel)?.sha256 ?? null, null, CODE_INCOMPLETE);
  }
  // --- required layout files present ---
  for (const required of ['report.md', 'report.html', 'requirement-trace.json', 'coverage.json', 'claims.json', 'sources.json', 'conflicts.json', 'gaps.json', 'checks.json', 'verification.json', 'approvals.json', 'board.json', 'commands.json', 'artifacts.json', 'reproductions.json']) {
    if (!actualSet.has(required)) add(required, 'required-evidence-file-missing', null, null, CODE_INCOMPLETE);
  }

  // --- requirements hash chain ---
  if (typeof state.hashes?.requirement !== 'string') add('state.hashes.requirement', 'missing', null, null, CODE_INCOMPLETE);
  if (manifest.requirementSha256 !== state.hashes?.requirement) add('manifest.json', 'requirementSha256-mismatch', state.hashes?.requirement ?? null, manifest.requirementSha256 ?? null);
  const reqFileSha = await shaOrNull(layout.requirementFile);
  if (reqFileSha === null) add(`requirements/${runId}.json`, 'missing', state.hashes?.requirement ?? null, null, CODE_INCOMPLETE);
  else {
    if (reqFileSha !== state.hashes?.requirement) add(`requirements/${runId}.json`, 'sha256-mismatch-with-state', state.hashes?.requirement ?? null, reqFileSha);
    if (manifest.requirementSha256 !== reqFileSha) add('manifest.json', 'requirementSha256-mismatch-with-file', reqFileSha, manifest.requirementSha256 ?? null);
  }
  const snapshotSha = await shaOrNull(path.join(runDir, RUN_PATHS.requirementSnapshot));
  if (snapshotSha !== null && state.hashes?.requirement && snapshotSha !== state.hashes.requirement) {
    add('.workflow/requirement.json', 'snapshot-sha256-mismatch-with-state', state.hashes.requirement, snapshotSha);
  }

  // --- manifest workflow/preset/rubric vs state/snapshots (NB-E2) ---
  const stateWorkflow = state.workflow ?? {};
  const expectedWorkflow = {
    id: stateWorkflow.id ?? workflow?.id ?? null,
    version: stateWorkflow.version ?? workflow?.version ?? null,
    sha256: stateWorkflow.sha256 ?? state.hashes?.definition ?? null,
  };
  for (const key of ['id', 'version', 'sha256']) {
    if ((manifest.workflow?.[key] ?? null) !== (expectedWorkflow[key] ?? null)) {
      add('manifest.json', `workflow-${key}-mismatch-with-state`, expectedWorkflow[key] == null ? null : String(expectedWorkflow[key]), manifest.workflow?.[key] == null ? null : String(manifest.workflow[key]), CODE_TAMPERED, `manifest.workflow.${key} 与 state.workflow/${'hashes.definition'} 不一致（证据清单被改写或 state 被替换）`);
    }
  }
  if (stateWorkflow.sha256 && state.hashes?.definition && stateWorkflow.sha256 !== state.hashes.definition) {
    add('state.workflow.sha256', 'mismatch-with-state.hashes.definition', state.hashes.definition, stateWorkflow.sha256);
  }
  const definitionSha = await shaOrNull(path.join(runDir, RUN_PATHS.definitionSnapshot));
  if (state.hashes?.definition && definitionSha !== null && definitionSha !== state.hashes.definition) {
    add('.workflow/definition.json', 'sha256-mismatch-with-state', state.hashes.definition, definitionSha);
  }
  const statePreset = state.preset ?? {};
  const expectedPreset = {
    id: statePreset.id ?? preset?.id ?? null,
    version: statePreset.version ?? preset?.version ?? null,
    sha256: statePreset.sha256 ?? state.hashes?.preset ?? null,
  };
  for (const key of ['id', 'version', 'sha256']) {
    if ((manifest.preset?.[key] ?? null) !== (expectedPreset[key] ?? null)) {
      add('manifest.json', `preset-${key}-mismatch-with-state`, expectedPreset[key] == null ? null : String(expectedPreset[key]), manifest.preset?.[key] == null ? null : String(manifest.preset[key]), CODE_TAMPERED, `manifest.preset.${key} 与 state.preset 不一致`);
    }
  }
  const presetSha = await shaOrNull(path.join(runDir, RUN_PATHS.presetSnapshot));
  if (state.hashes?.preset && presetSha !== null && presetSha !== state.hashes.preset) {
    add('.workflow/preset.json', 'sha256-mismatch-with-state', state.hashes.preset, presetSha);
  }

  // rubric: manifest id/version/hash vs state + snapshot; engine recompute later.
  const rubricCtx = await loadRubricContext({ runDir, state, workflow, preset });
  for (const i of rubricCtx.issues ?? []) {
    add('rubric', `rubric-context:${i.code ?? 'ISSUE'}`, state.hashes?.rubric ?? null, rubricCtx.rubricSha256 ?? null, CODE_TAMPERED, i.message ?? i.code ?? 'rubric context issue');
  }
  const expectedRubricSha = state.hashes?.rubric ?? null;
  const manifestRubric = manifest.rubric ?? null;
  if ((manifestRubric?.sha256 ?? null) !== expectedRubricSha) {
    add('manifest.json', 'rubric-sha256-mismatch-with-state', expectedRubricSha, manifestRubric?.sha256 ?? null, CODE_TAMPERED, `manifest.rubric.sha256 与 state.hashes.rubric 不一致`);
  }
  if (rubricCtx.rubric) {
    if ((manifestRubric?.id ?? null) !== (rubricCtx.rubric.id ?? null)) add('manifest.json', 'rubric-id-mismatch-with-snapshot', String(rubricCtx.rubric.id ?? null), String(manifestRubric?.id ?? null));
    if ((manifestRubric?.version ?? null) !== (rubricCtx.rubric.version ?? null)) add('manifest.json', 'rubric-version-mismatch-with-snapshot', String(rubricCtx.rubric.version ?? null), String(manifestRubric?.version ?? null));
    if (manifestRubric?.sha256 && rubricCtx.rubricSha256 && manifestRubric.sha256 !== rubricCtx.rubricSha256) add('manifest.json', 'rubric-sha256-mismatch-with-snapshot', rubricCtx.rubricSha256, manifestRubric.sha256);
  } else if (manifestRubric) {
    add('manifest.json', 'rubric-present-in-manifest-but-snapshot-missing', null, String(manifestRubric?.sha256 ?? null));
  }

  // --- sources manifest / extraction index ---
  const manifestRowsNow = await readJsonlRows(path.join(runDir, '00_intake', 'manifest.jsonl'));
  const extractionRowsNow = await readJsonlRows(path.join(runDir, 'extraction', 'index.jsonl'));
  const sourcesManifestSha = await shaOrNull(path.join(runDir, '00_intake', 'manifest.jsonl'));
  if (manifest.sourcesManifestSha256 !== state.hashes?.manifest) {
    add('manifest.json', 'sourcesManifestSha256-mismatch-with-state', state.hashes?.manifest ?? null, manifest.sourcesManifestSha256 ?? null);
  }
  if (sourcesManifestSha === null) add('00_intake/manifest.jsonl', 'missing', state.hashes?.manifest ?? null, null, CODE_INCOMPLETE);
  else {
    if (state.hashes?.manifest && sourcesManifestSha !== state.hashes.manifest) add('00_intake/manifest.jsonl', 'sha256-mismatch-with-state', state.hashes.manifest, sourcesManifestSha);
    if (manifest.sourcesManifestSha256 !== sourcesManifestSha) add('manifest.json', 'sourcesManifestSha256-mismatch-with-file', sourcesManifestSha, manifest.sourcesManifestSha256 ?? null);
  }
  if (evSources) {
    if (!deepEqual(evSources.manifest ?? [], manifestRowsNow)) add('sources.json', 'manifest-mismatch-with-00_intake', null, null, CODE_TAMPERED, 'sources.json 的来源清单与当前 00_intake/manifest.jsonl 不一致');
    if (!deepEqual(evSources.extraction ?? [], extractionRowsNow)) add('sources.json', 'extraction-mismatch-with-extraction-index', null, null, CODE_TAMPERED, 'sources.json 的提取索引与当前 extraction/index.jsonl 不一致');
    if ((evSources.hashes?.manifest ?? null) !== (state.hashes?.manifest ?? null)) add('sources.json', 'manifest-hash-mismatch-with-state', state.hashes?.manifest ?? null, evSources.hashes?.manifest ?? null);
    if ((evSources.hashes?.requirement ?? null) !== (state.hashes?.requirement ?? null)) add('sources.json', 'requirement-hash-mismatch-with-state', state.hashes?.requirement ?? null, evSources.hashes?.requirement ?? null);
    if (sourcesManifestSha !== null && evSources.hashes?.manifestActualSha256 !== undefined && evSources.hashes.manifestActualSha256 !== sourcesManifestSha) {
      add('sources.json', 'manifest-actual-sha256-mismatch', sourcesManifestSha, evSources.hashes.manifestActualSha256 ?? null);
    }
  } else {
    add('sources.json', 'missing-or-unreadable', null, null, CODE_INCOMPLETE);
  }

  // --- approvals: records/confirmations deep-equal state; derived humanApproval ---
  const recordsNow = Array.isArray(state.approvalRecords) ? state.approvalRecords : [];
  const derivedHuman = deriveHumanApproval(state, workflow);
  if (evApprovals) {
    if (manifest.humanApproval !== evApprovals.humanApproval) add('manifest.json', 'humanApproval-disagrees-with-approvals.json');
    if ((evApprovals.humanApproval ?? null) !== derivedHuman) add('approvals.json', 'humanApproval-mismatch-with-derived-state', derivedHuman, evApprovals.humanApproval ?? null, CODE_TAMPERED, `approvals.json humanApproval=${String(evApprovals.humanApproval)} 与批准记录/确认推导值 ${derivedHuman} 不一致`);
    if (state.status === 'completed' && state.outcome && manifest.humanApproval !== state.outcome.humanApproval) {
      add('manifest.json', 'humanApproval-disagrees-with-state.outcome');
    }
    if (state.status === 'completed' && state.outcome && state.outcome.humanApproval !== derivedHuman) {
      add('state.outcome', 'humanApproval-mismatch-with-derived-state', derivedHuman, state.outcome.humanApproval ?? null, CODE_TAMPERED, `state.outcome.humanApproval=${String(state.outcome.humanApproval)} 与批准记录/确认推导值 ${derivedHuman} 不一致`);
    }
    if (!deepEqual(evApprovals.records ?? [], recordsNow)) {
      add('approvals.json', 'records-mismatch-with-state', null, null, CODE_TAMPERED, 'approvals.json 的审批记录与 state.approvalRecords 不一致（记录/回答/subjects 被改写）');
    }
    if (!deepEqual(evApprovals.confirmations ?? null, state.confirmations ?? null)) {
      add('approvals.json', 'confirmations-mismatch-with-state', null, null, CODE_TAMPERED, 'approvals.json 的 confirmations 与 state.confirmations 不一致');
    }
    if (!deepEqual(evApprovals.ownershipHistory ?? [], state.ownershipHistory ?? [])) {
      add('approvals.json', 'ownershipHistory-mismatch-with-state');
    }
  }
  if (manifest.humanApproval !== derivedHuman) {
    add('manifest.json', 'humanApproval-mismatch-with-derived-state', derivedHuman, manifest.humanApproval ?? null, CODE_TAMPERED, `manifest.humanApproval=${String(manifest.humanApproval)} 与批准记录/确认推导值 ${derivedHuman} 不一致（approved 仅限 decidedBy=human && actor.via=userQuestions）`);
  }
  const finalApproves = recordsNow.filter((r) => r && r.decision === 'approve' && (r.gate === 'final' || (Array.isArray(r.confirms) && r.confirms.includes('final'))));
  const humanFinal = finalApproves.find((r) => r.decidedBy === 'human' && r.actor?.via === 'userQuestions') ?? null;
  if (state.outcome?.humanApproval === 'approved' && !humanFinal) {
    add('state.outcome', 'human-approval-without-human-final-approval', 'final approve decidedBy=human, actor.via=userQuestions', state.outcome?.humanApproval ?? null, CODE_TAMPERED, 'state.outcome.humanApproval=approved 但缺少 decidedBy=human && actor.via=userQuestions 的 final 批准记录');
  }
  if (manifest.humanApproval === 'approved' && !humanFinal) {
    add('manifest.json', 'human-approval-without-human-final-approval', 'final approve decidedBy=human, actor.via=userQuestions', manifest.humanApproval, CODE_TAMPERED, '证据声称 humanApproval=approved 但 state 中没有 decidedBy=human && actor.via=userQuestions 的 final 批准记录');
  }

  // --- candidate / deliverable hash binding ---
  const candidateFile = requirement?.deliverable?.file ?? state.deliverable?.file ?? 'deliverable.md';
  const candidateAbs = path.join(runDir, '50_final', 'candidate', candidateFile);
  const candidateSha = await shaOrNull(candidateAbs);
  if (candidateSha === null) {
    if (manifest.candidate || evArtifacts?.candidate || state.deliverable) {
      add(`50_final/candidate/${candidateFile}`, 'candidate-missing', manifest.candidate?.sha256 ?? state.deliverable?.sha256 ?? null, null, CODE_TAMPERED, `候选文件缺失：50_final/candidate/${candidateFile}（证据/state 声称存在候选）`);
    }
  } else {
    if (manifest.candidate && manifest.candidate.sha256 !== candidateSha) {
      add(`50_final/candidate/${candidateFile}`, 'candidate-sha256-mismatch-with-manifest', manifest.candidate.sha256 ?? null, candidateSha, CODE_TAMPERED, `候选当前 sha256 与 manifest.candidate.sha256 不一致（封存后候选被替换/篡改）`);
    }
    if (manifest.candidate && manifest.candidate.file && manifest.candidate.file !== candidateFile) add('manifest.json', 'candidate-file-mismatch', candidateFile, manifest.candidate.file);
    if (evArtifacts?.candidate && evArtifacts.candidate.sha256 !== candidateSha) {
      add('artifacts.json', 'candidate-sha256-mismatch', evArtifacts.candidate.sha256 ?? null, candidateSha, CODE_TAMPERED, 'artifacts.json 记录的候选哈希与当前 50_final/candidate 文件不一致');
    }
    if (state.deliverable?.sha256 && state.deliverable.sha256 !== candidateSha) {
      add(`50_final/candidate/${candidateFile}`, 'sha256-mismatch-with-state.deliverable', state.deliverable.sha256, candidateSha, CODE_TAMPERED, '当前候选哈希与 state.deliverable.sha256 不一致（候选在审批/发布后被替换）');
    }
    if (state.outcome?.candidateSha256 && state.outcome.candidateSha256 !== candidateSha) {
      add('state.outcome', 'candidateSha256-mismatch-with-current-candidate', state.outcome.candidateSha256, candidateSha, CODE_TAMPERED, 'state.outcome.candidateSha256 与当前候选哈希不一致');
    }
    if (manifest.candidate && state.outcome?.candidateSha256 && manifest.candidate.sha256 !== state.outcome.candidateSha256) {
      add('manifest.json', 'candidate-sha256-mismatch-with-state.outcome', state.outcome.candidateSha256, manifest.candidate.sha256);
    }
  }
  if (Boolean(manifest.deliverable) !== Boolean(state.deliverable)) {
    add('manifest.json', 'deliverable-binding-mismatch', state.deliverable ? 'present' : 'null', manifest.deliverable ? 'present' : 'null');
  } else if (state.deliverable) {
    for (const key of ['file', 'sha256']) {
      if ((manifest.deliverable?.[key] ?? null) !== (state.deliverable[key] ?? null)) {
        add('manifest.json', `deliverable-${key}-mismatch-with-state`, state.deliverable[key] ?? null, manifest.deliverable?.[key] ?? null);
      }
    }
  }
  if (evArtifacts) {
    if (state.deliverable && evArtifacts.deliverable?.sha256 !== state.deliverable.sha256) {
      add('artifacts.json', 'deliverable-sha256-mismatch-with-state', state.deliverable.sha256 ?? null, evArtifacts.deliverable?.sha256 ?? null);
    }
    if (!state.deliverable && evArtifacts.deliverable) add('artifacts.json', 'deliverable-present-for-unpublished-run');
  }

  // --- acceptance / gaps vs evidence files and current ledger ---
  const traceFinalNow = await readJsonIfExists(path.join(runDir, '50_final', 'traceability.json')).catch(() => null);
  let traceRowsNow = Array.isArray(traceFinalNow?.rows) ? traceFinalNow.rows : [];
  if (traceRowsNow.length === 0) {
    const draftTraceNow = await readJsonIfExists(path.join(runDir, '30_draft', 'traceability.json')).catch(() => null);
    traceRowsNow = Array.isArray(draftTraceNow?.rows) ? draftTraceNow.rows : [];
  }
  const acceptanceCalc = summarizeAcceptance(traceRowsNow);
  const acceptanceNow = { met: acceptanceCalc.met, partial: acceptanceCalc.partial, unmet: acceptanceCalc.unmet, metAll: acceptanceCalc.metAll };
  const acceptanceManifest = { met: manifest.acceptance?.met ?? 0, partial: manifest.acceptance?.partial ?? 0, unmet: manifest.acceptance?.unmet ?? 0, metAll: manifest.acceptance?.metAll === true };
  if (!deepEqual(acceptanceManifest, acceptanceNow)) {
    add('manifest.json', 'acceptance-mismatch-with-current-traceability', JSON.stringify(acceptanceNow), JSON.stringify(acceptanceManifest), CODE_TAMPERED, 'manifest.acceptance 与当前追踪矩阵重算的验收统计不一致');
  }
  if (evTrace) {
    const evAcc = { met: evTrace.acceptance?.met ?? 0, partial: evTrace.acceptance?.partial ?? 0, unmet: evTrace.acceptance?.unmet ?? 0, metAll: evTrace.acceptance?.metAll === true };
    if (!deepEqual(evAcc, acceptanceNow)) add('requirement-trace.json', 'acceptance-mismatch-with-current-traceability', JSON.stringify(acceptanceNow), JSON.stringify(evAcc), CODE_TAMPERED, 'requirement-trace.json 的验收统计与当前追踪矩阵不一致');
    if (!deepEqual(evAcc, acceptanceManifest)) add('manifest.json', 'acceptance-mismatch-with-requirement-trace', JSON.stringify(evAcc), JSON.stringify(acceptanceManifest));
    if (!deepEqual(evTrace.rows ?? [], traceRowsNow)) add('requirement-trace.json', 'rows-mismatch-with-current-traceability', null, null, CODE_TAMPERED, 'requirement-trace.json 的追踪行与当前追踪矩阵不一致');
  }
  const gapsDocNow = await readJsonIfExists(path.join(runDir, 'ledger', 'gaps.json')).catch(() => null);
  const gapsNow = summarizeGaps(gapsDocNow);
  const gapsManifest = { open: manifest.gaps?.open ?? 0, accepted: manifest.gaps?.accepted ?? 0, resolved: manifest.gaps?.resolved ?? 0 };
  const gapsCountsNow = { open: gapsNow.open, accepted: gapsNow.accepted, resolved: gapsNow.resolved };
  if (!deepEqual(gapsManifest, gapsCountsNow)) {
    add('manifest.json', 'gaps-mismatch-with-current-ledger', JSON.stringify(gapsCountsNow), JSON.stringify(gapsManifest), CODE_TAMPERED, 'manifest.gaps 与当前 ledger/gaps.json 重算的缺口统计不一致');
  }
  if (evGaps) {
    const evGapsCounts = { open: evGaps.open ?? 0, accepted: evGaps.accepted ?? 0, resolved: evGaps.resolved ?? 0 };
    if (!deepEqual(evGapsCounts, gapsCountsNow)) add('gaps.json', 'gaps-mismatch-with-current-ledger', JSON.stringify(gapsCountsNow), JSON.stringify(evGapsCounts), CODE_TAMPERED, 'gaps.json 的缺口统计与当前 ledger/gaps.json 不一致');
    if (!deepEqual(evGapsCounts, gapsManifest)) add('manifest.json', 'gaps-mismatch-with-gaps.json', JSON.stringify(evGapsCounts), JSON.stringify(gapsManifest));
    if (!deepEqual(evGaps.gaps ?? [], gapsNow.gaps)) add('gaps.json', 'gap-list-mismatch-with-current-ledger', null, null, CODE_TAMPERED, 'gaps.json 的缺口列表与当前 ledger/gaps.json 不一致');
  }

  // --- board + per-VT report bytes + verification.json binding / findings / rubric ---
  const currentBoard = await readBoard(runDir, { runId: state.runId });
  const boardVts = listVerifyTasks(currentBoard);
  if (evBoard) {
    if (!deepEqual(evBoard.tasks ?? [], currentBoard.tasks ?? [])) add('board.json', 'board-tasks-mismatch-with-current-board', null, null, CODE_TAMPERED, '证据 board.json 的任务列表与当前 board/board.json 不一致');
    if (!deepEqual(evBoard.history ?? [], currentBoard.history ?? [])) add('board.json', 'board-history-mismatch-with-current-board', null, null, CODE_TAMPERED, '证据 board.json 的历史与当前 board/board.json 不一致');
    if ((evBoard.revision ?? null) !== (currentBoard.revision ?? null)) add('board.json', 'board-revision-mismatch-with-current-board', String(currentBoard.revision ?? null), String(evBoard.revision ?? null));
    if ((evBoard.scopeHash ?? null) !== (currentBoard.scopeHash ?? null)) add('board.json', 'board-scopeHash-mismatch-with-current-board');
  }
  if ((currentBoard.revision ?? 0) !== (state.dataRevisions?.board ?? 0)) {
    add('board/board.json', 'revision-mismatch-with-state.dataRevisions.board', String(state.dataRevisions?.board ?? 0), String(currentBoard.revision ?? 0));
  }
  for (const task of boardVts) {
    if (task.status !== 'done') continue;
    // eslint-disable-next-line no-await-in-loop -- small VT list
    const actualSha = await shaOrNull(verifyReportFile(runDir, task.id));
    const recorded = task.result?.reportSha256 ?? null;
    if (actualSha === null) {
      add(`40_verify/verifications/${task.id}.json`, 'vt-report-missing', recorded, null, CODE_TAMPERED, `验证任务 ${task.id} 标为 done 但报告文件缺失`);
    } else if (!recorded || actualSha !== recorded) {
      add(`40_verify/verifications/${task.id}.json`, 'vt-report-sha256-mismatch', recorded, actualSha, CODE_TAMPERED, `验证任务 ${task.id} 的报告字节与 board 提交记录 reportSha256 不一致（报告在提交/封存后被改写）`);
    }
  }
  const reportsForCheck = [];
  for (const task of boardVts) {
    // eslint-disable-next-line no-await-in-loop -- small VT list
    const report = await readVerificationReport(runDir, task.id).catch(() => null);
    reportsForCheck.push({ task, report: report ?? null });
  }
  const reportByTaskNow = new Map(reportsForCheck.map(({ task, report }) => [task.id, report]));
  const freshNow = await verifyFreshness({ runDir, state, requirement, board: currentBoard });
  for (const i of freshNow.issues ?? []) {
    add(`40_verify/verifications/${i.taskId}.json`, `vt-binding:${i.code}`, null, null, CODE_TAMPERED, `验证任务 ${i.taskId} 结构绑定失败（${i.code}）：${i.message}`, { taskId: i.taskId, bindingCode: i.code });
  }
  const findingsNow = collectVerificationFindings({ reports: reportsForCheck, aggregate: null });
  const findingSummaryNow = summarizeFindings(findingsNow);
  const rubricNow = buildRubricEvidence({ rubricCtx, reports: reportsForCheck, openBlockingMajor: findingSummaryNow.openBlockingMajor });
  const reportsAllPassNow = boardVts.length > 0 && boardVts.every((t) => t.status === 'done' && (reportByTaskNow.get(t.id)?.verdict ?? 'fail') === 'pass');
  const rubricPassNow = !rubricNow.required ? true : (rubricNow.applicable ? rubricNow.verdict === 'pass' : false);
  const verdictNow = reportsAllPassNow && findingSummaryNow.openBlockingMajor === 0 && findingSummaryNow.invalidStatusesCount === 0
    && (freshNow.tamperedTaskIds ?? []).length === 0 && (freshNow.staleTaskIds ?? []).length === 0 && rubricPassNow ? 'pass' : 'fail';
  if (evVerification) {
    const evTasks = Array.isArray(evVerification.tasks) ? evVerification.tasks : [];
    for (const t of evTasks) {
      const boardTask = boardVts.find((b) => b.id === t.id) ?? null;
      if (!boardTask) {
        add('verification.json', `task-${t.id}-missing-on-board`, null, null, CODE_TAMPERED, `verification.json 列出的验证任务 ${t.id} 不在当前 board 上`);
        continue;
      }
      // eslint-disable-next-line no-await-in-loop -- small VT list
      const actualSha = boardTask.status === 'done' ? await shaOrNull(verifyReportFile(runDir, boardTask.id)) : null;
      const boardSha = boardTask.result?.reportSha256 ?? null;
      if ((t.boardReportSha256 ?? null) !== boardSha) add('verification.json', `task-${t.id}-board-report-sha-mismatch`, boardSha, t.boardReportSha256 ?? null, CODE_TAMPERED, `verification.json 的 ${t.id} boardReportSha256 与 board 提交记录不一致`);
      if ((t.reportSha256 ?? null) !== actualSha) add('verification.json', `task-${t.id}-report-sha-mismatch-with-disk`, actualSha, t.reportSha256 ?? null, CODE_TAMPERED, `verification.json 的 ${t.id} reportSha256 与磁盘报告实际哈希不一致`);
      if ((t.boardSessionId ?? null) !== (boardTask.result?.by?.sessionId ?? null)) add('verification.json', `task-${t.id}-board-session-mismatch`, boardTask.result?.by?.sessionId ?? null, t.boardSessionId ?? null);
      if ((t.reportSessionId ?? null) !== (reportByTaskNow.get(t.id)?.verifier?.sessionId ?? null)) add('verification.json', `task-${t.id}-report-session-mismatch`, reportByTaskNow.get(t.id)?.verifier?.sessionId ?? null, t.reportSessionId ?? null);
    }
    if (!deepEqual(evVerification.findings ?? [], findingsNow)) {
      add('verification.json', 'findings-mismatch-with-reports', null, null, CODE_TAMPERED, 'verification.json 的 findings 与当前 VT 报告重新收集的发现不一致（发现可能被隐藏/改写）');
    }
    if ((evVerification.openBlockingMajor ?? null) !== findingSummaryNow.openBlockingMajor) {
      add('verification.json', 'open-blocking-major-mismatch', String(findingSummaryNow.openBlockingMajor), String(evVerification.openBlockingMajor ?? null), CODE_TAMPERED, 'verification.json 的 open blocking/major 计数与严格规则重算不一致');
    }
    if (!deepEqual(evVerification.invalidStatuses ?? [], findingSummaryNow.invalidStatuses)) {
      add('verification.json', 'invalid-finding-statuses-mismatch', null, null, CODE_TAMPERED, 'verification.json 的非法 finding 状态列表与当前报告重算不一致');
    }
    if (!deepEqual(evVerification.rubric ?? null, rubricNow)) {
      add('verification.json', 'rubric-recomputation-mismatch', null, null, CODE_TAMPERED, 'verification.json 的 rubric（阈值/引擎重算 weightedAverage/自报值）与基于引擎 rubric 快照的当前重算不一致');
    }
    if ((evVerification.verdict ?? null) !== verdictNow) {
      add('verification.json', 'verdict-mismatch-with-recomputed', verdictNow, evVerification.verdict ?? null, CODE_TAMPERED, 'verification.json 的 verdict 与按当前报告/严格规则/阈值重算的 verdict 不一致');
    }
  } else {
    add('verification.json', 'missing-or-unreadable', null, null, CODE_INCOMPLETE);
  }

  // --- final approval subjects vs current bytes (NB-E2) ---
  const finalRec = [...finalApproves].reverse()[0] ?? null;
  if (finalRec) {
    if (!finalRec.subjects || typeof finalRec.subjects !== 'object') {
      add('approvals.json', 'approval-subjects-missing', 'subjects object', null, 'APPROVAL_SUBJECT_MISMATCH', 'final 批准记录缺少 subjects，无法绑定候选字节/clean/验证结果');
    } else {
      const subjectHashNow = hashCanonical(finalRec.subjects);
      if (finalRec.subjectHash && finalRec.subjectHash !== subjectHashNow) {
        add('approvals.json', 'approval-subject-hash-mismatch', finalRec.subjectHash, subjectHashNow, 'APPROVAL_SUBJECT_MISMATCH', 'final 批准记录的 subjectHash 与 subjects 规范哈希不一致（approval-subject-mismatch）');
      }
      if (requirement) {
        try {
          const current = await finalSubjects({ runDir, requirement, state, workflow, preset });
          const keys = ['candidateSha256', 'deliverableFile', 'sidecarSha256', 'traceabilityFinalSha256', 'finalMapSha256', 'verificationReportSha256', 'gapsDigest', 'cleanDigest', 'vtDigest', 'vtCount'];
          if (finalRec.subjects.acceptedGapIdsHash !== undefined) keys.push('acceptedGapIdsHash');
          for (const key of keys) {
            if (finalRec.subjects[key] !== current[key]) {
              add('approvals.json', `approval-subject-mismatch:${key}`, current[key] == null ? null : String(current[key]), finalRec.subjects[key] == null ? null : String(finalRec.subjects[key]), 'APPROVAL_SUBJECT_MISMATCH', `approval-subject-mismatch：final 批准 subject.${key} 与当前重算值不一致（批准后候选/侧车/追踪/final-map/验证报告/gaps/clean/VT 绑定被改动）；期望 ${String(current[key])}，批准记录 ${String(finalRec.subjects[key])}`, { field: key });
            }
          }
        } catch (err) {
          add('approvals.json', 'approval-subject-recompute-failed', null, null, 'APPROVAL_SUBJECT_MISMATCH', `无法重算 final subjects：${err?.message ?? String(err)}`);
        }
      }
    }
  }

  // --- clean: current candidate bytes + sidecar vs evidence cleanDigest (NB-E2) ---
  if (requirement && requirement.deliverable) {
    let cleanNow = null;
    try {
      cleanNow = await evaluateClean({ runDir, requirement, workflow, preset });
    } catch (err) {
      add('clean', 'clean-rescan-failed', null, null, 'CLEAN_DELIVERABLE_MISMATCH', `当前候选/侧车 clean 复扫异常：${err?.message ?? String(err)}`);
    }
    if (cleanNow) {
      const evClean = evArtifacts?.clean ?? null;
      const manifestClean = manifest.clean ?? null;
      if (!evClean) {
        add('artifacts.json', 'clean-binding-missing', cleanNow.cleanDigest ?? null, null, 'CLEAN_DELIVERABLE_MISMATCH', 'artifacts.json 缺少 clean 复扫块，无法核对当前候选/侧车 clean 结果');
      } else {
        if (evClean.cleanDigest !== cleanNow.cleanDigest) add('artifacts.json', 'clean-digest-mismatch', cleanNow.cleanDigest, evClean.cleanDigest ?? null, 'CLEAN_DELIVERABLE_MISMATCH', '当前候选/侧车 clean 复扫 cleanDigest 与 artifacts.json 记录不一致（候选/侧车被改动或 clean 结果被改写）');
        if (evClean.ok !== cleanNow.ok) add('artifacts.json', 'clean-ok-mismatch', String(cleanNow.ok), String(evClean.ok), 'CLEAN_DELIVERABLE_MISMATCH');
        if ((evClean.candidateSha256 ?? null) !== (cleanNow.candidateSha256 ?? null)) add('artifacts.json', 'clean-candidate-sha256-mismatch', cleanNow.candidateSha256 ?? null, evClean.candidateSha256 ?? null, 'CLEAN_DELIVERABLE_MISMATCH');
        if ((evClean.sidecarSha256 ?? null) !== (cleanNow.sidecarSha256 ?? null)) add('artifacts.json', 'clean-sidecar-sha256-mismatch', cleanNow.sidecarSha256 ?? null, evClean.sidecarSha256 ?? null, 'CLEAN_DELIVERABLE_MISMATCH');
      }
      if (manifestClean) {
        if (manifestClean.cleanDigest !== cleanNow.cleanDigest) add('manifest.json', 'clean-digest-mismatch', cleanNow.cleanDigest, manifestClean.cleanDigest ?? null, 'CLEAN_DELIVERABLE_MISMATCH');
        if (manifestClean.ok !== cleanNow.ok) add('manifest.json', 'clean-ok-mismatch', String(cleanNow.ok), String(manifestClean.ok), 'CLEAN_DELIVERABLE_MISMATCH');
        if ((manifestClean.candidateSha256 ?? null) !== (cleanNow.candidateSha256 ?? null)) add('manifest.json', 'clean-candidate-sha256-mismatch', cleanNow.candidateSha256 ?? null, manifestClean.candidateSha256 ?? null, 'CLEAN_DELIVERABLE_MISMATCH');
      } else if (manifest.status === 'complete' || state.status === 'completed') {
        add('manifest.json', 'clean-binding-missing', cleanNow.cleanDigest ?? null, null, 'CLEAN_DELIVERABLE_MISMATCH', '完成态 manifest.json 缺少 clean 绑定（必须记录当前候选/侧车 cleanDigest）');
      }
      if ((state.status === 'completed' || manifest.status === 'complete') && cleanNow.ok !== true) {
        add('clean', 'clean-failed-on-current-bytes', 'pass', 'fail', 'CLEAN_DELIVERABLE_MISMATCH', `完成态当前候选/侧车 clean 复扫未通过（命中：${(cleanNow.hits ?? []).map((h) => h.rule ?? h.ruleId ?? 'hit').join(', ') || 'scan error'}）；不得作为干净交付物证据`);
      }
      if ((cleanNow.hits ?? []).length > 0) {
        add('clean', 'clean-hits-on-current-bytes', '0 hits', `${cleanNow.hits.length} hits`, 'CLEAN_DELIVERABLE_MISMATCH', `当前候选/侧车 clean 复扫命中 ${cleanNow.hits.length} 条规则：${(cleanNow.hits ?? []).map((h) => h.rule ?? h.ruleId ?? 'hit').join(', ')}`);
      }
    }
  }

  // --- deliverables clean check + hash chain ---
  const expectedDeliverable = state.deliverable?.file ?? requirement?.deliverable?.file ?? null;
  let deliverableFiles = [];
  try {
    deliverableFiles = (await (await import('../fsx.js')).listFiles(layout.deliverablesDir, { recursive: true, allowMissing: true })).map((p) => p.replace(/\\/g, '/'));
  } catch {
    deliverableFiles = [];
  }
  if (state.status === 'completed') {
    if (!state.deliverable) add('state.deliverable', 'missing-for-completed-run', null, null, CODE_INCOMPLETE);
    if (!expectedDeliverable || deliverableFiles.length !== 1 || deliverableFiles[0] !== expectedDeliverable) {
      add(`deliverables/${runId}/`, `file-set-mismatch:[${deliverableFiles.join(',')}]expected:[${expectedDeliverable}]`, null, null, CODE_TAMPERED);
    }
    const delivAbs = path.join(layout.deliverablesDir, expectedDeliverable ?? '');
    const delivSha = await shaOrNull(delivAbs);
    if (delivSha === null) add(`deliverables/${runId}/${expectedDeliverable ?? '?'}`, 'missing', state.deliverable?.sha256 ?? null, null, CODE_INCOMPLETE);
    else {
      if (delivSha !== state.deliverable?.sha256) add(`deliverables/${runId}/${expectedDeliverable}`, 'sha256-mismatch-with-state', state.deliverable?.sha256 ?? null, delivSha);
      if (manifest.deliverable?.sha256 !== delivSha) add('manifest.json', 'deliverable-sha256-mismatch', delivSha, manifest.deliverable?.sha256 ?? null);
      if (state.outcome?.deliverableSha256 !== delivSha) add('state.outcome', 'deliverableSha256-mismatch', delivSha, state.outcome?.deliverableSha256 ?? null);
      if (state.outcome?.candidateSha256 !== delivSha) add('state.outcome', 'candidateSha256-mismatch-with-deliverable', delivSha, state.outcome?.candidateSha256 ?? null);
    }
    // artifacts.json consistency
    if (evArtifacts) {
      if (evArtifacts.deliverable?.sha256 !== state.deliverable?.sha256) add('artifacts.json', 'deliverable-sha256-mismatch-with-state', state.deliverable?.sha256 ?? null, evArtifacts.deliverable?.sha256 ?? null);
      if (evArtifacts.candidate?.sha256 && state.deliverable && evArtifacts.candidate.sha256 !== state.deliverable.sha256) {
        add('artifacts.json', 'candidate-sha256-mismatch-with-deliverable', state.deliverable.sha256, evArtifacts.candidate.sha256);
      }
    }
  } else if (deliverableFiles.length > 0) {
    add(`deliverables/${runId}/`, 'deliverables-present-before-publish', null, null, CODE_TAMPERED);
  }
  // evidence/ and deliverables/ must be disjoint
  const evNorm = path.resolve(layout.evidenceDir);
  const delNorm = path.resolve(layout.deliverablesDir);
  if (evNorm === delNorm || evNorm.startsWith(delNorm + path.sep) || delNorm.startsWith(evNorm + path.sep)) {
    add('evidence/', 'evidence-deliverables-overlap', null, null, CODE_TAMPERED);
  }

  // --- regenerate ALL evidence files + report from the machine model and compare ---
  const seal = manifest.status === 'complete';
  let rebuilt = null;
  try {
    rebuilt = await buildEvidenceFiles({
      workspace,
      runDir,
      layout,
      state,
      requirement,
      seal,
      generatedAt: manifest.generatedAt,
      sealedAt: manifest.sealedAt ?? null,
    });
  } catch (err) {
    add('report.md', `report-regeneration-failed:${err?.message ?? String(err)}`, null, null, CODE_TAMPERED);
  }
  if (rebuilt) {
    for (const f of rebuilt.files) {
      const name = f.path;
      // eslint-disable-next-line no-await-in-loop -- small evidence set
      const diskSha = await shaOrNull(path.join(evidenceDir, ...name.split('/')));
      const declaredSha = declared.get(name)?.sha256 ?? null;
      if (diskSha !== f.sha256) {
        if (name === 'report.md' || name === 'report.html') add(name, 'regenerated-report-mismatch', f.sha256, diskSha ?? null);
        else add(name, 'regenerated-evidence-mismatch', f.sha256, diskSha ?? null, CODE_TAMPERED, `${name} 与按当前 state/报告/账本重新生成的内容不一致（证据文件被改写或与当前运行状态失配）`);
      }
      if (declaredSha && declaredSha !== f.sha256) add('manifest.json', `${name}-manifest-hash-disagrees-with-regenerated`, declaredSha, f.sha256);
    }
    const diskManifestText = await readFile(manifestFile, 'utf8').catch(() => null);
    if (diskManifestText !== null && diskManifestText !== rebuilt.manifestText) {
      add('manifest.json', 'manifest-content-mismatch-with-regenerated', hashText(rebuilt.manifestText), hashText(diskManifestText), CODE_TAMPERED, 'manifest.json 与按当前 state/证据重生成的清单不一致（manifest 被改写）');
    }
  }
  // checks.json attempts must include publish-stage/failed attempts synthesized from state (NB-E3)
  const historyRows = await readJsonlRows(path.join(runDir, '.workflow', 'checks-history.jsonl'));
  const expectedAttempts = buildCheckAttempts({ historyRows, state });
  const evChecks = await ev('checks.json');
  if (evChecks) {
    if (!deepEqual(evChecks.attempts ?? [], expectedAttempts)) add('checks.json', 'attempts-mismatch-with-history-and-state', null, null, CODE_TAMPERED, 'checks.json 的 attempts 与 checks-history + state.stages[].lastChecks（含 publish 阶段/失败尝试）不一致');
    if ((evChecks.summary?.total ?? null) !== expectedAttempts.length || (evChecks.summary?.passed ?? 0) + (evChecks.summary?.failed ?? 0) !== expectedAttempts.length) {
      add('checks.json', 'summary-counts-mismatch', String(expectedAttempts.length), String(evChecks.summary?.total ?? null), CODE_TAMPERED, 'checks.json summary 计数与 attempts 不一致');
    }
  }

  const ok = issues.length === 0;
  const configIssue = issues.some((i) => i.code === CODE_CONFIG || i.code === 'EVIDENCE_UNREADABLE');
  return {
    ok,
    issues,
    status: manifest.status ?? null,
    humanApproval: manifest.humanApproval ?? null,
    generatedFromRevision: manifest.generatedFromRevision ?? null,
    sealedAt: manifest.sealedAt ?? null,
    evidenceDir,
    checkedAt,
    runId,
    exitCode: ok ? 0 : (configIssue ? 2 : 3),
  };
}

/**
 * Public `verifyEvidence(workspace, runId)` (§2.3).
 * Always returns `{ok, issues:[{code,reason,message,...}], exitCode}`; unreadable
 * runs surface as EVIDENCE_CONFIG (exit 2) except RUN_UNREADABLE, which is
 * rethrown so api.js can map legacy v1 directories.
 */
export async function verifyEvidence(workspace, runId) {
  let record;
  try {
    record = await loadRunForRead(workspace, runId, { validate: null });
  } catch (err) {
    if (err && err.code === 'RUN_UNREADABLE') throw err;
    return {
      ok: false,
      runId: runId ?? null,
      issues: [issue('state.json', `unreadable:${err?.code ?? 'ERROR'}`, null, null, CODE_CONFIG, err?.message ?? String(err))],
      status: null,
      checkedAt: nowIso(),
      exitCode: 2,
    };
  }
  if (record.v1) {
    return {
      ok: false,
      runId,
      issues: [issue('state.json', 'v1-run-legacy-read-only', null, null, CODE_TAMPERED, 'v1 run 为只读 legacy；evidence verify 仅支持 v0.2 run')],
      status: 'legacy',
      checkedAt: nowIso(),
      exitCode: 3,
    };
  }
  try {
    return await verifyEvidenceForRun({ workspace, record });
  } catch (err) {
    return {
      ok: false,
      runId,
      issues: [issue('evidence', `verify-failed:${err?.code ?? 'ERROR'}`, null, null, CODE_CONFIG, err?.message ?? String(err))],
      status: null,
      checkedAt: nowIso(),
      exitCode: 2,
    };
  }
}
