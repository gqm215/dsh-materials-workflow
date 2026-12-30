/**
 * Approval subjects + subjectHash (spec §5.9.1, §3.6).
 * `subjectHash = sha256(canonicalJson(subjects))`.
 */

import path from 'node:path';
import { hashFile, readJsonIfExists } from '../fsx.js';
import { hashCanonical, isPlainObject } from './util.js';
import { readBoard, listVerifyTasks } from './board-lite.js';
import { evaluateClean } from './clean-eval.js';

async function shaOrNull(file) {
  try {
    return await hashFile(file);
  } catch {
    return null;
  }
}

export function gapsInfoFor(runDir) {
  return readJsonIfExists(path.join(path.resolve(runDir), 'ledger', 'gaps.json')).catch(() => null);
}

export function summarizeGaps(gapsDoc) {
  const gaps = Array.isArray(gapsDoc?.gaps) ? gapsDoc.gaps : [];
  let open = 0; let accepted = 0; let resolved = 0;
  const acceptedGapIds = [];
  for (const g of gaps) {
    const status = g?.status ?? 'open';
    if (status === 'accepted') { accepted += 1; if (g.id ?? g.gapId) acceptedGapIds.push(g.id ?? g.gapId); }
    else if (status === 'resolved' || status === 'closed') resolved += 1;
    else open += 1;
  }
  acceptedGapIds.sort();
  return { gaps, open, accepted, resolved, acceptedGapIds };
}

/** Requirement gate subject: sha256(requirements/<id>.json). */
export async function requirementSubjects({ layout }) {
  return { requirement: await shaOrNull(layout.requirementFile) };
}

export function gapStrategyFor({ workflow, preset }) {
  const cfg = workflow?.ledger?.coverage ?? {};
  return {
    allowGaps: cfg.allowGaps !== false,
    allowUnmetAcceptance: cfg.allowUnmetAcceptance === true,
    acceptKinds: Array.isArray(cfg.acceptKinds) ? [...cfg.acceptKinds] : [],
    exclusionReasons: Array.isArray(cfg.exclusionReasons)
      ? [...cfg.exclusionReasons]
      : ['duplicate', 'out-of-scope', 'obsolete', 'unreadable', 'user-excluded', 'unit-vanished'],
    imageMode: cfg.imageMode ?? preset?.imageMode ?? workflow?.imageMode ?? 'original',
  };
}

/** Plan gate subjects (§5.9.1): plan.md + board scope/task count + gap strategy + budget + verification plan. */
export async function planSubjects({ runDir, requirement, workflow, preset, state }) {
  const board = await readBoard(runDir, { runId: state?.runId });
  const planSha = await shaOrNull(path.join(path.resolve(runDir), '25_plan', 'plan.md'));
  const gapStrategy = gapStrategyFor({ workflow, preset });
  const budget = {
    maxWallMs: requirement?.budget?.maxWallMs ?? workflow?.budget?.maxWallMs ?? 7_200_000,
    maxSubagents: requirement?.budget?.maxSubagents ?? workflow?.budget?.maxSubagents ?? 6,
    longRunning: Boolean(requirement?.budget?.longRunning ?? workflow?.budget?.longRunning),
  };
  const verificationPlan = {
    tasks: workflow?.verification?.tasks ?? [],
    criticalDomains: workflow?.verification?.criticalDomains ?? [],
    rubric: workflow?.verification?.rubric ?? workflow?.rubric ?? preset?.rubric ?? null,
  };
  return {
    plan: planSha,
    boardScopeHash: board.scopeHash ?? hashCanonical([]),
    boardTaskCount: (board.tasks ?? []).filter((t) => t.kind !== 'verify').length,
    gapStrategyHash: hashCanonical(gapStrategy),
    budgetHash: hashCanonical(budget),
    verificationPlanHash: hashCanonical(verificationPlan),
  };
}

/**
 * Final gate subjects (§5.9.1 + BL-4): candidate + sidecar + traceability +
 * final-map + report + gaps + the FRESH clean result (recomputed on current
 * candidate/sidecar bytes) + the verification binding digest (board VT
 * result reportSha256/verdict). The approval binds "the bytes that passed
 * clean and verification", not just the candidate hash.
 */
export async function finalSubjects({ runDir, requirement, state, workflow = null, preset = null }) {
  const dir = path.resolve(runDir);
  const file = requirement.deliverable.file;
  const gaps = summarizeGaps(await gapsInfoFor(dir));
  const gapsDigest = await shaOrNull(path.join(dir, 'ledger', 'gaps.json')) ?? hashCanonical({ gaps: [] });
  const clean = await evaluateClean({ runDir: dir, requirement, workflow, preset });
  const board = await readBoard(dir, { runId: state?.runId });
  const vts = listVerifyTasks(board)
    .filter((t) => t.status === 'done')
    .map((t) => ({ id: t.id, reportSha256: t.result?.reportSha256 ?? null, verdict: t.result?.verdict ?? null }))
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const vtDigest = hashCanonical({ tasks: vts, verificationReportSha256: await shaOrNull(path.join(dir, '40_verify', 'report.json')) });
  const subjects = {
    candidateSha256: clean.candidateSha256 ?? await shaOrNull(path.join(dir, '50_final', 'candidate', file)),
    deliverableFile: file,
    sidecarSha256: clean.sidecarSha256 ?? await shaOrNull(path.join(dir, '50_final', 'deliverable.txt')),
    traceabilityFinalSha256: await shaOrNull(path.join(dir, '50_final', 'traceability.json')),
    finalMapSha256: await shaOrNull(path.join(dir, '50_final', 'final-map.json')),
    verificationReportSha256: await shaOrNull(path.join(dir, '40_verify', 'report.json')),
    gapsDigest,
    cleanDigest: clean.cleanDigest,
    cleanOk: clean.ok,
    vtDigest,
    vtCount: vts.length,
  };
  if (gaps.acceptedGapIds.length > 0) subjects.acceptedGapIdsHash = hashCanonical(gaps.acceptedGapIds);
  return subjects;
}

/** Custom gate subjects: declared contextArtifacts hashes. */
export async function customSubjects({ runDir, stageDef, requirement }) {
  const dir = path.resolve(runDir);
  const artifacts = {};
  for (const raw of stageDef?.contextArtifacts ?? []) {
    let rel = String(raw);
    if (rel === '{{candidate}}') rel = `50_final/candidate/${requirement.deliverable.file}`;
    artifacts[rel] = await shaOrNull(path.join(dir, ...rel.split('/')));
  }
  return { artifacts };
}

/**
 * Resolve subjects for an approval gate.
 * `gate`: requirement|plan|final|custom|change.
 */
export async function subjectsForGate({ gate, stageDef, runDir, requirement, workflow, preset, state, affects = null, layout = null }) {
  let subjects;
  if (gate === 'requirement') subjects = await requirementSubjects({ layout: { requirementFile: layout?.requirementFile ?? requirementFileOf(runDir, requirement) } });
  else if (gate === 'plan') subjects = await planSubjects({ runDir, requirement, workflow, preset, state });
  else if (gate === 'final') subjects = await finalSubjects({ runDir, requirement, state, workflow, preset });
  else if (gate === 'change') {
    const list = Array.isArray(affects) && affects.length > 0 ? affects : ['requirement', 'plan'];
    subjects = {};
    if (list.includes('requirement')) {
      subjects.requirement = await shaOrNull(path.join(path.resolve(runDir), '.workflow', 'requirement.json')) ?? await shaOrNull(requirementFileOf(runDir, requirement));
    }
    if (list.includes('plan')) Object.assign(subjects, await planSubjects({ runDir, requirement, workflow, preset, state }));
    if (list.includes('final')) Object.assign(subjects, await finalSubjects({ runDir, requirement, state, workflow, preset }));
    if (Object.keys(subjects).length === 0) subjects = await requirementSubjects({ layout: { requirementFile: requirementFileOf(runDir, requirement) } });
  } else {
    subjects = await customSubjects({ runDir, stageDef, requirement });
  }
  return { subjects, subjectHash: hashCanonical(subjects) };
}

function requirementFileOf(runDir, requirement) {
  // requirements/<req-id>.json lives outside the run; callers that need the
  // authoritative requirements hash pass layout separately. For gate subjects,
  // the run snapshot is byte-identical to requirements/<id>.json.
  const dir = path.resolve(runDir);
  return path.join(dir, '.workflow', 'requirement.json');
}

export { hashCanonical, isPlainObject };
