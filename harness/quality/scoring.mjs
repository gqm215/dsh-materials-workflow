/**
 * Quality rubric scoring + deterministic verification (spec §10.4, ADR-0010).
 *
 * What is deterministic here: weight validation, weighted-average recomputation,
 * per-case pass, aggregate passRate / meanWeighted / human-sample rules,
 * disagreement + arbitration checks, negative-control rules, baseline relative
 * checks, metadata/sign-off presence. What is NOT deterministic and cannot be
 * recomputed: the model judge's and human reviewers' raw 1–5 scores. Those are
 * recorded inputs bound to artifact/proof hashes and sign-offs; `verify.mjs`
 * validates their shape/consistency, not their taste.
 *
 * "小样本（≥8 用例 / 人工抽样 ≥30% 且 ≥3 例）/ 程序性门槛 / 非统计证明" is a
 * required annotation on every result (reportAnnotations).
 */
export const DIMENSIONS = Object.freeze(['structure', 'completeness', 'accuracy', 'language', 'accessibility', 'clarity', 'lookup']);
export const DEFAULT_MIN_DIMENSION = 3;
export const MAX_DIMENSION_GAP_FOR_ARBITRATION = 1;
export const MAX_MODEL_HUMAN_MEAN_ABS_DIFF = 0.5;
const EPS = 1e-9;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isHex64 = (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
const isDateStr = (v) => typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Date.parse(v));
const isNonEmptyStr = (v) => typeof v === 'string' && v.trim() !== '';
const round = (v, digits = 6) => (typeof v === 'number' ? Number(v.toFixed(digits)) : v);
const close = (a, b, eps = 1e-6) => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) <= eps : a === b);

export function compare(observed, op, threshold) {
  switch (op) {
    case 'gte': return observed >= threshold - EPS;
    case 'lte': return observed <= threshold + EPS;
    case 'eq': return observed === threshold;
    case 'ne': return observed !== threshold;
    default: throw new Error(`unknown op ${op}`);
  }
}

/** Validate and normalize weights: all 7 dims, positive, sum ≈ 1. */
export function validateWeights(weights) {
  const errors = [];
  if (!isObj(weights)) return { ok: false, errors: ['weights must be an object'], weights: null };
  for (const d of DIMENSIONS) {
    if (!isNum(weights[d])) errors.push(`weights.${d} missing/non-numeric`);
    else if (weights[d] <= 0) errors.push(`weights.${d} must be > 0`);
  }
  for (const k of Object.keys(weights)) if (!DIMENSIONS.includes(k)) errors.push(`unknown weight dimension ${k}`);
  const sum = DIMENSIONS.reduce((a, d) => a + (isNum(weights[d]) ? weights[d] : 0), 0);
  if (Math.abs(sum - 1) > 1e-6) errors.push(`weights must sum to 1 (sum=${sum})`);
  return { ok: errors.length === 0, errors, weights: errors.length ? null : Object.fromEntries(DIMENSIONS.map((d) => [d, weights[d]])) };
}

/** Validate a 1–5 integer score map for all 7 dimensions. */
export function validateScores(scores, { min = 1, max = 5 } = {}) {
  const errors = [];
  if (!isObj(scores)) return { ok: false, errors: ['scores must be an object'] };
  for (const d of DIMENSIONS) {
    const v = scores[d];
    if (!isNum(v)) errors.push(`scores.${d} missing/non-numeric`);
    else if (!Number.isInteger(v)) errors.push(`scores.${d} must be an integer 1–5 (got ${v})`);
    else if (v < min || v > max) errors.push(`scores.${d} out of range ${min}–${max} (got ${v})`);
  }
  for (const k of Object.keys(scores)) if (!DIMENSIONS.includes(k)) errors.push(`unknown score dimension ${k}`);
  return { ok: errors.length === 0, errors };
}

/** Weighted average (normalized by weight sum; validates weights first). */
export function computeWeighted(scores, weights) {
  const w = validateWeights(weights);
  if (!w.ok) throw new Error(`invalid weights: ${w.errors.join('; ')}`);
  const s = validateScores(scores);
  if (!s.ok) throw new Error(`invalid scores: ${s.errors.join('; ')}`);
  const sumW = DIMENSIONS.reduce((a, d) => a + w.weights[d], 0);
  const total = DIMENSIONS.reduce((a, d) => a + scores[d] * w.weights[d], 0);
  return round(total / sumW, 6);
}

export function normalizeFindings(findings) {
  if (findings === undefined || findings === null) return { ok: true, findings: [] };
  if (!Array.isArray(findings)) return { ok: false, findings: [], errors: ['blockingFindings must be an array'] };
  const errors = [];
  const out = [];
  findings.forEach((f, i) => {
    if (!isObj(f)) { errors.push(`blockingFindings[${i}] must be an object`); return; }
    if (!['blocking', 'major', 'minor', 'note'].includes(f.severity)) errors.push(`blockingFindings[${i}].severity invalid: ${f.severity}`);
    if (!isNonEmptyStr(f.description ?? f.message ?? f.summary)) errors.push(`blockingFindings[${i}].description required`);
    out.push({ ...f, resolved: f.resolved === true });
  });
  return { ok: errors.length === 0, findings: out, errors };
}

export function unresolvedBlockingCount(findings) {
  return (findings ?? []).filter((f) => f.severity === 'blocking' && f.resolved !== true).length;
}

/** Evaluate a single case's pass condition. */
export function evaluateCase({ scores, weights, weightedThreshold, minDimension = DEFAULT_MIN_DIMENSION, blockingFindings = [] }) {
  const w = validateWeights(weights);
  const s = validateScores(scores);
  if (!w.ok || !s.ok || !isNum(weightedThreshold)) {
    return { ok: false, errors: [...w.errors, ...s.errors, ...(isNum(weightedThreshold) ? [] : ['weightedThreshold must be numeric'])], pass: false, weightedAverage: null };
  }
  const weightedAverage = computeWeighted(scores, weights);
  const minScore = Math.min(...DIMENSIONS.map((d) => scores[d]));
  const dimensionsAtMost2 = DIMENSIONS.filter((d) => scores[d] <= 2);
  const dimensionsBelowMin = DIMENSIONS.filter((d) => scores[d] < minDimension);
  const unresolved = unresolvedBlockingCount(blockingFindings);
  const weightedPass = weightedAverage >= weightedThreshold - 1e-6;
  const dimensionsPass = dimensionsBelowMin.length === 0;
  const blockingPass = unresolved === 0;
  const pass = weightedPass && dimensionsPass && blockingPass;
  return {
    ok: true, errors: [],
    weightedAverage, minScore, dimensionsAtMost2, dimensionsBelowMin, unresolvedBlocking: unresolved,
    weightedPass, dimensionsPass, blockingPass, pass,
  };
}

/** Model-human cell comparison + arbitration requirement. */
export function humanModelAgreement({ sampled, modelByCase, humanByCase, arbitration = [] }) {
  const cells = [];
  let sumAbs = 0;
  let sumSigned = 0;
  const missingArbitration = [];
  for (const caseId of sampled) {
    const model = modelByCase.get(caseId);
    const human = humanByCase.get(caseId);
    if (!model || !human) continue;
    for (const d of DIMENSIONS) {
      const diff = human.scores[d] - model.scores[d];
      const abs = Math.abs(diff);
      sumAbs += abs;
      sumSigned += diff;
      const needsArbitration = abs > MAX_DIMENSION_GAP_FOR_ARBITRATION;
      const entry = (arbitration ?? []).find((a) => a.caseId === caseId && (a.dimension === undefined || a.dimension === null || a.dimension === 'all' || a.dimension === d));
      const arbitrated = !needsArbitration || Boolean(entry && isNonEmptyStr(entry.resolvedBy) && isDateStr(entry.resolvedAt) && isNonEmptyStr(entry.reason ?? 'arbitrated'));
      if (!arbitrated) missingArbitration.push({ caseId, dimension: d, diff });
      cells.push({ caseId, dimension: d, model: model.scores[d], human: human.scores[d], diff, absDiff: abs, gapExceeds1: needsArbitration, arbitrated: needsArbitration ? Boolean(entry) : null });
    }
  }
  const n = cells.length;
  return {
    cells,
    meanAbsDiff: n ? round(sumAbs / n, 6) : null,
    meanSignedDiff: n ? round(sumSigned / n, 6) : null,
    maxAbsDiff: n ? Math.max(...cells.map((c) => c.absDiff)) : null,
    disagreementCells: cells.filter((c) => c.gapExceeds1),
    missingArbitration,
    arbitrationRequired: missingArbitration.length,
    calibrationRequired: n > 0 && sumAbs / n > MAX_MODEL_HUMAN_MEAN_ABS_DIFF + EPS,
  };
}

/**
 * Verify a quality result end-to-end.
 * @param {object} result
 * @param {object} ctx {cases, thresholds, baseline?, casesSha256, thresholdsSha256, judgePromptSha256, negManifest?}
 */
export function verifyQualityResult(result, ctx = {}) {
  const { cases, thresholds, baseline = null, casesSha256 = null, thresholdsSha256 = null, judgePromptSha256 = null, negManifest = null } = ctx;
  const checks = [];
  const failures = [];
  const add = (id, ok, detail) => {
    checks.push({ id, ok: Boolean(ok), detail: detail ?? null });
    if (!ok) failures.push(detail ? `${id}: ${detail}` : id);
  };
  const q = thresholds?.quality ?? {};
  const dims = q.cases?.dimensions ?? DIMENSIONS;
  const minDimension = (q.gates ?? []).find((g) => g.id === 'minObservedDimension')?.threshold ?? DEFAULT_MIN_DIMENSION;

  /* ---- structure / metadata ---- */
  add('kind', result?.kind === 'materials-workflow/quality-result', `kind=${result?.kind}`);
  add('schemaVersion', result?.schemaVersion === 1, `schemaVersion=${result?.schemaVersion}`);
  add('version', !thresholds || result?.version === thresholds.version, `version=${result?.version} expected=${thresholds?.version}`);
  add('generatedAt', isDateStr(result?.generatedAt), 'generatedAt must be an ISO timestamp');
  add('commit', isNonEmptyStr(result?.commit), 'commit required');
  add('casesId', !cases || result?.casesId === cases.casesId, `casesId=${result?.casesId}`);
  if (casesSha256) add('casesSha256', result?.casesSha256 === casesSha256, `casesSha256=${result?.casesSha256} current=${casesSha256}（用例已变更，需重跑）`);
  if (thresholdsSha256) add('thresholdsSha256', result?.thresholdsSha256 === thresholdsSha256, `thresholdsSha256=${result?.thresholdsSha256} current=${thresholdsSha256}`);
  add('reportAnnotations', result?.reportAnnotations?.smallSample === true && result?.reportAnnotations?.nonStatistical === true && result?.reportAnnotations?.proceduralThreshold === true, 'reportAnnotations.{smallSample,nonStatistical,proceduralThreshold} must all be true（小样本/程序性门槛/非统计证明）');
  add('limitations', Array.isArray(result?.limitations) && result.limitations.length >= 3, 'limitations[] must state small-sample/non-statistical/procedural limits (≥3 entries)');

  /* ---- cases definition ---- */
  const caseList = cases?.cases ?? [];
  const caseById = new Map(caseList.map((c) => [c.id, c]));
  add('cases:count', caseList.length >= (q.cases?.minCases ?? 8), `cases=${caseList.length} < ${q.cases?.minCases ?? 8}`);
  add('cases:uniqueIds', caseById.size === caseList.length, 'duplicate case ids');
  const presetSet = new Set(caseList.map((c) => c.preset));
  for (const p of q.cases?.requiredPresets ?? []) add(`cases:preset:${p}`, presetSet.has(p), `missing preset case ${p}`);
  const wfSet = new Set(caseList.map((c) => c.workflow));
  for (const w of q.cases?.requiredWorkflows ?? []) add(`cases:workflow:${w}`, wfSet.has(w), `missing workflow case ${w}`);
  for (const c of caseList) {
    const w = validateWeights(c.rubric?.weights);
    add(`cases:weights:${c.id}`, w.ok, w.errors.join('; '));
    add(`cases:threshold:${c.id}`, isNum(c.rubric?.weightedThreshold), 'rubric.weightedThreshold missing');
    add(`cases:dimensions:${c.id}`, Array.isArray(c.rubric?.dimensions) || true, null);
    const r = c.rubric ?? {};
    const dimsForCase = r.dimensions ?? DIMENSIONS;
    add(`cases:allDims:${c.id}`, DIMENSIONS.every((d) => dimsForCase.includes(d)), 'rubric must include all 7 dimensions');
  }

  /* ---- artifacts ---- */
  const artifacts = result?.artifacts ?? {};
  for (const c of caseList) {
    const a = artifacts[c.id];
    add(`artifact:${c.id}`, Boolean(a && isHex64(a.artifactSha256) && isHex64(a.proofSummarySha256)), `artifact/proof hash missing for ${c.id}`);
  }

  /* ---- judge ---- */
  const judge = result?.judge ?? {};
  add('judge:model', isNonEmptyStr(judge.model), 'judge.model required');
  add('judge:modelVersion', isNonEmptyStr(judge.modelVersion), 'judge.modelVersion required');
  add('judge:promptId', judge.promptId === 'judge-prompt.v1', `judge.promptId=${judge.promptId}`);
  if (judgePromptSha256) add('judge:promptSha256', judge.promptSha256 === judgePromptSha256, `judge.promptSha256=${judge.promptSha256} current=${judgePromptSha256}`);
  add('judge:independent', judge.independent === true, 'judge.independent must be true');
  add('judge:producer', judge.producer === false, 'judge.producer must be false（评审不得是生产者）');
  add('judge:sessionId', isNonEmptyStr(judge.sessionId), 'judge.sessionId required');
  add('judge:completedAt', isDateStr(judge.completedAt), 'judge.completedAt required');
  const modelRows = Array.isArray(judge.results) ? judge.results : [];
  const modelByCase = new Map();
  for (const row of modelRows) {
    if (!caseById.has(row?.caseId)) { add(`judge:unknownCase:${row?.caseId}`, false, `unknown case in judge.results: ${row?.caseId}`); continue; }
    if (modelByCase.has(row.caseId)) { add(`judge:duplicateCase:${row.caseId}`, false, `duplicate judge result for ${row.caseId}`); continue; }
    const s = validateScores(row.scores);
    const f = normalizeFindings(row.blockingFindings);
    add(`judge:scores:${row.caseId}`, s.ok, s.errors.join('; '));
    add(`judge:findings:${row.caseId}`, f.ok, (f.errors ?? []).join('; '));
    const art = artifacts[row.caseId];
    const evidenceOk = Boolean(row.evidence && art && row.evidence.artifactSha256 === art.artifactSha256 && row.evidence.proofSummarySha256 === art.proofSummarySha256);
    add(`judge:evidence:${row.caseId}`, evidenceOk, 'judge evidence hashes must match artifacts');
    modelByCase.set(row.caseId, { scores: row.scores, blockingFindings: f.findings, evidence: row.evidence ?? null, notes: row.notes ?? null });
  }
  for (const c of caseList) add(`judge:missing:${c.id}`, modelByCase.has(c.id), `model judge result missing for ${c.id}`);

  /* ---- human review ---- */
  const human = result?.human ?? {};
  const reviewers = Array.isArray(human.reviewers) ? human.reviewers : [];
  const reviewerById = new Map();
  add('human:reviewers', reviewers.length > 0, 'human.reviewers[] required');
  for (const r of reviewers) {
    const ok = isNonEmptyStr(r?.id) && isNonEmptyStr(r?.name) && ['maintainer', 'independent-reviewer'].includes(r?.role) && isDateStr(r?.signedAt);
    add(`human:reviewer:${r?.id ?? '?'}`, ok, 'reviewer needs id/name/role(maintainer|independent-reviewer)/signedAt');
    if (isNonEmptyStr(r?.id)) reviewerById.set(r.id, r);
  }
  const samples = Array.isArray(human.samples) ? human.samples : [];
  const humanByCase = new Map();
  for (const s of samples) {
    const where = `human:sample:${s?.caseId ?? '?'}`;
    if (!caseById.has(s?.caseId)) { add(where, false, `unknown sample caseId ${s?.caseId}`); continue; }
    if (humanByCase.has(s.caseId)) { add(where, false, `duplicate human sample for ${s.caseId}`); continue; }
    const sc = validateScores(s.scores);
    const f = normalizeFindings(s.blockingFindings);
    add(`${where}:scores`, sc.ok, sc.errors.join('; '));
    add(`${where}:findings`, f.ok, (f.errors ?? []).join('; '));
    add(`${where}:blind`, s.blind === true, 'human sample must be blind (blind=true)');
    add(`${where}:reviewer`, reviewerById.has(s.reviewer), `sample.reviewer ${s.reviewer} not in reviewers[]`);
    add(`${where}:scoredAt`, isDateStr(s.scoredAt), 'scoredAt required');
    humanByCase.set(s.caseId, { scores: s.scores, blockingFindings: f.findings, reviewer: s.reviewer, blind: s.blind === true, scoredAt: s.scoredAt });
  }
  const humanSampleCount = humanByCase.size;
  const humanSampleRate = caseList.length ? humanSampleCount / caseList.length : 0;
  const minHumanCases = q.human?.minCases ?? 3;
  const minRate = q.human?.sampleRate ?? 0.30;
  const requiredHuman = Math.max(minHumanCases, Math.ceil(minRate * caseList.length - 1e-9));
  add('human:minCount', humanSampleCount >= requiredHuman, `human samples=${humanSampleCount} < required ${requiredHuman} (>=${minRate * 100}% and >=${minHumanCases})`);
  const sampledWorkflows = new Set([...humanByCase.keys()].map((id) => caseById.get(id)?.workflow));
  const requiredWorkflows = q.cases?.requiredWorkflows ?? ['general-refine', 'faithful-reconstruct', 'review-guide'];
  if (q.human?.stratifyWorkflows !== false) {
    for (const w of requiredWorkflows) add(`human:stratify:${w}`, sampledWorkflows.has(w), `human sample must cover workflow ${w}（分层抽样）`);
  }
  const signoff = human.signoff ?? {};
  add('human:signoff', isNonEmptyStr(signoff.signedBy) && isDateStr(signoff.signedAt) && isNonEmptyStr(signoff.statement), 'human.signoff.{signedBy,signedAt,statement} required（人工签署）');
  add('human:blindAll', samples.length > 0 && samples.every((s) => s.blind === true), 'all human samples must be blind');

  /* ---- agreement / arbitration ---- */
  const agreement = humanModelAgreement({ sampled: [...humanByCase.keys()], modelByCase, humanByCase, arbitration: Array.isArray(human.arbitration) ? human.arbitration : [] });
  for (const m of agreement.missingArbitration) add(`arbitration:${m.caseId}:${m.dimension}`, false, `|model-human|=${Math.abs(m.diff)} > 1 requires recorded arbitration (case ${m.caseId}, dim ${m.dimension})`);
  add('agreement:meanAbsDiff', !(agreement.calibrationRequired), `model-human mean |diff|=${agreement.meanAbsDiff} > 0.5 → 触发校准，不得直接过门`);
  add('agreement:arbitrationComplete', agreement.arbitrationRequired === 0, `${agreement.arbitrationRequired} disagreement cell(s) without arbitration`);

  /* ---- boilerplate negative control ---- */
  const neg = result?.negControls?.boilerplate ?? {};
  const negWeights = q.negativeControl?.boilerplate?.weights ?? { structure: 0.15, completeness: 0.15, accuracy: 0.20, language: 0.10, accessibility: 0.10, clarity: 0.15, lookup: 0.15 };
  const negThreshold = q.negativeControl?.boilerplate?.passThreshold ?? 3.0;
  const negScores = validateScores(neg.scores);
  const negFindings = normalizeFindings(neg.blockingFindings);
  add('negControls:boilerplate:present', neg.caseId === 'neg-boilerplate' && negScores.ok, 'negControls.boilerplate with caseId=neg-boilerplate and 7 scores required');
  let boilerplateWeighted = null;
  let boilerplatePass = null;
  let boilerplateControlFailed = false;
  if (negScores.ok) {
    boilerplateWeighted = computeWeighted(neg.scores, negWeights);
    const negMin = Math.min(...DIMENSIONS.map((d) => neg.scores[d]));
    boilerplatePass = boilerplateWeighted >= negThreshold - 1e-6 && negMin >= minDimension && unresolvedBlockingCount(negFindings.findings) === 0;
    // The control must NOT pass the rubric: weighted < 3.0 OR pass=false.
    boilerplateControlFailed = boilerplateWeighted < negThreshold - 1e-6 || boilerplatePass === false;
    add('negControls:boilerplate:failed', boilerplateControlFailed && boilerplatePass === false, `boilerplate must fail rubric: weighted=${boilerplateWeighted} pass=${boilerplatePass}（套话负对照不得通过）`);
  }
  const negArt = artifacts['neg-boilerplate'];
  add('negControls:boilerplate:artifact', Boolean(negArt && isHex64(negArt.artifactSha256)), 'artifacts[neg-boilerplate] missing');
  if (negManifest && negArt) {
    add('negControls:boilerplate:manifestHash', negArt.artifactSha256 === negManifest.artifactSha256, `artifactSha256=${negArt.artifactSha256} manifest=${negManifest.artifactSha256}`);
  }

  /* ---- effective scores + per-case results ---- */
  const caseResults = [];
  for (const c of caseList) {
    const model = modelByCase.get(c.id);
    const humanSample = humanByCase.get(c.id);
    const effectiveSource = humanSample ? 'human' : 'model';
    const effectiveScores = humanSample ? humanSample.scores : model?.scores;
    const effectiveFindings = humanSample ? humanSample.blockingFindings : (model?.blockingFindings ?? []);
    const ev = evaluateCase({
      scores: effectiveScores,
      weights: c.rubric.weights,
      weightedThreshold: c.rubric.weightedThreshold,
      minDimension,
      blockingFindings: effectiveFindings,
    });
    const gaps = {};
    for (const d of DIMENSIONS) {
      gaps[d] = humanSample && model ? humanSample.scores[d] - model.scores[d] : null;
    }
    caseResults.push({
      caseId: c.id,
      preset: c.preset,
      workflow: c.workflow,
      effectiveSource,
      effectiveScores: effectiveScores ? Object.fromEntries(DIMENSIONS.map((d) => [d, effectiveScores[d]])) : null,
      modelScores: model ? Object.fromEntries(DIMENSIONS.map((d) => [d, model.scores[d]])) : null,
      humanScores: humanSample ? Object.fromEntries(DIMENSIONS.map((d) => [d, humanSample.scores[d]])) : null,
      humanReviewer: humanSample?.reviewer ?? null,
      dimensionGaps: gaps,
      weightedAverage: ev.weightedAverage,
      weightedThreshold: c.rubric.weightedThreshold,
      minScore: ev.minScore ?? null,
      dimensionsAtMost2: ev.dimensionsAtMost2 ?? [],
      unresolvedBlocking: ev.unresolvedBlocking ?? 0,
      weightedPass: ev.weightedPass ?? false,
      dimensionsPass: ev.dimensionsPass ?? false,
      blockingPass: ev.blockingPass ?? false,
      pass: ev.pass === true,
    });
  }

  /* ---- aggregate ---- */
  const caseCount = caseResults.length;
  const passCount = caseResults.filter((r) => r.pass).length;
  const passRate = caseCount ? passCount / caseCount : 0;
  const meanWeighted = caseCount ? round(caseResults.reduce((a, r) => a + (r.weightedAverage ?? 0), 0) / caseCount, 6) : null;
  const humanCaseResults = caseResults.filter((r) => r.effectiveSource === 'human');
  const humanPassCount = humanCaseResults.filter((r) => r.pass).length;
  const humanPassRate = humanCaseResults.length ? humanPassCount / humanCaseResults.length : null;
  const allScores = caseResults.flatMap((r) => (r.effectiveScores ? DIMENSIONS.map((d) => r.effectiveScores[d]) : []));
  const minObservedDimension = allScores.length ? Math.min(...allScores) : null;
  const maxDimensionAtMost2Count = caseResults.filter((r) => (r.dimensionsAtMost2 ?? []).length > 0).length;
  const unresolvedBlocking = caseResults.reduce((a, r) => a + (r.unresolvedBlocking ?? 0), 0);
  const aggregate = {
    caseCount, passCount,
    passRate: round(passRate, 6),
    meanWeighted,
    humanSampleCount,
    humanSampleRate: round(humanSampleRate, 6),
    humanPassCount,
    humanPassRate: humanPassRate === null ? null : round(humanPassRate, 6),
    minObservedDimension,
    maxDimensionAtMost2Count,
    unresolvedBlocking,
    modelHumanMeanAbsDiff: agreement.meanAbsDiff,
    modelHumanMeanSignedDiff: agreement.meanSignedDiff,
    disagreementCells: agreement.disagreementCells.length,
    arbitrationRequired: agreement.arbitrationRequired,
    calibrationRequired: agreement.calibrationRequired,
    boilerplateWeighted,
    boilerplatePass,
    boilerplateControlFailed,
  };
  const metricsForGates = {
    passRate: aggregate.passRate,
    meanWeighted: aggregate.meanWeighted,
    humanPassRate: aggregate.humanPassRate,
    minObservedDimension: aggregate.minObservedDimension,
    unresolvedBlocking: aggregate.unresolvedBlocking,
    humanSampleRate: aggregate.humanSampleRate,
    humanSampleCount: aggregate.humanSampleCount,
    modelHumanMeanAbsDiff: aggregate.modelHumanMeanAbsDiff,
    arbitrationRequired: aggregate.arbitrationRequired,
    boilerplateControlFailed: aggregate.boilerplateControlFailed,
  };
  const gates = (q.gates ?? []).map((g) => {
    const observed = metricsForGates[g.metric];
    const pass = typeof observed === 'number' || typeof observed === 'boolean' ? compare(observed, g.op, g.threshold) : false;
    return { id: g.id ?? g.metric, metric: g.metric, op: g.op, threshold: g.threshold, observed: observed ?? null, pass, note: g.note ?? null };
  });

  /* ---- baseline (relative) ---- */
  let baselineCheck = { status: baseline?.status === 'frozen' ? 'checked' : 'not-frozen', checked: false, failures: [], comparisons: [] };
  if (baseline && baseline.status === 'frozen') {
    const tolerance = q.baseline?.meanWeightedTolerance ?? baseline.tolerance ?? 0.1;
    const comparisons = [];
    const bPass = baseline.passRate;
    const bMean = baseline.meanWeighted;
    const cmpPass = isNum(bPass) && aggregate.passRate >= bPass - EPS;
    const cmpMean = isNum(bMean) && aggregate.meanWeighted !== null && aggregate.meanWeighted >= bMean - tolerance - 1e-6;
    comparisons.push({ metric: 'passRate', rule: 'gteBaseline', observed: aggregate.passRate, baseline: bPass, pass: cmpPass });
    comparisons.push({ metric: 'meanWeighted', rule: 'gteBaselineMinusTolerance', observed: aggregate.meanWeighted, baseline: bMean, tolerance, pass: cmpMean });
    baselineCheck = { status: cmpPass && cmpMean ? 'passed' : 'regressed', checked: true, failures: [], comparisons, tolerance };
    if (!cmpPass) baselineCheck.failures.push(`passRate regressed: ${aggregate.passRate} < baseline ${bPass}`);
    if (!cmpMean) baselineCheck.failures.push(`meanWeighted regressed: ${aggregate.meanWeighted} < baseline ${bMean} - ${tolerance}`);
    for (const f of baselineCheck.failures) failures.push(`baseline: ${f}`);
    gates.push({ id: 'baseline:passRate', metric: 'passRate', op: 'gte', threshold: bPass, observed: aggregate.passRate, pass: cmpPass, note: '相对基线' });
    gates.push({ id: 'baseline:meanWeighted', metric: 'meanWeighted', op: 'gte', threshold: round(bMean - tolerance, 6), observed: aggregate.meanWeighted, pass: cmpMean, note: `相对基线（容差 ${tolerance}）` });
  }
  // NOTE: a stored result may record baseline status from generation time; the relative
  // check is always re-run here against the frozen baseline supplied by the caller.
  // Whether the first-release baseline is frozen is a release-gate (G5)
  // requirement, not part of absolute result verification. `verify.mjs` passes
  // on absolute thresholds; `release-gate` additionally requires
  // harness/baselines/quality.v0.2.0.json (frozen from this result).

  /* ---- stored aggregate / caseResults / verdict must match recomputation ---- */
  if (result?.aggregate && isObj(result.aggregate)) {
    for (const key of ['caseCount', 'passCount', 'passRate', 'meanWeighted', 'humanSampleCount', 'humanSampleRate', 'humanPassCount', 'humanPassRate', 'minObservedDimension', 'maxDimensionAtMost2Count', 'unresolvedBlocking', 'modelHumanMeanAbsDiff', 'modelHumanMeanSignedDiff', 'disagreementCells', 'arbitrationRequired', 'boilerplateWeighted', 'boilerplatePass', 'boilerplateControlFailed']) {
      const stored = result.aggregate[key];
      const computed = aggregate[key];
      const ok = typeof computed === 'number' && typeof stored === 'number' ? close(stored, computed) : stored === computed;
      add(`aggregate:${key}`, ok, `stored=${stored} recomputed=${computed}`);
    }
  } else {
    add('aggregate:present', false, 'result.aggregate missing');
  }
  if (Array.isArray(result?.caseResults)) {
    add('caseResults:count', result.caseResults.length === caseResults.length, `caseResults=${result.caseResults.length} expected ${caseResults.length}`);
    for (const cr of caseResults) {
      const stored = result.caseResults.find((x) => x.caseId === cr.caseId);
      if (!stored) { add(`caseResults:${cr.caseId}`, false, `missing caseResult ${cr.caseId}`); continue; }
      const sameScores = stored.effectiveScores && cr.effectiveScores && DIMENSIONS.every((d) => stored.effectiveScores[d] === cr.effectiveScores[d]);
      const sameModel = cr.modelScores === null ? stored.modelScores === null || stored.modelScores === undefined : stored.modelScores && DIMENSIONS.every((d) => stored.modelScores[d] === cr.modelScores[d]);
      const sameHuman = cr.humanScores === null ? stored.humanScores === null || stored.humanScores === undefined : stored.humanScores && DIMENSIONS.every((d) => stored.humanScores[d] === cr.humanScores[d]);
      const sameGaps = DIMENSIONS.every((d) => (stored.dimensionGaps?.[d] ?? null) === (cr.dimensionGaps?.[d] ?? null));
      add(`caseResults:${cr.caseId}`, stored.effectiveSource === cr.effectiveSource && sameScores && sameModel && sameHuman && sameGaps && close(stored.weightedAverage, cr.weightedAverage) && stored.pass === cr.pass && stored.unresolvedBlocking === cr.unresolvedBlocking, `stored caseResult does not match recomputation for ${cr.caseId}`);
    }
  } else {
    add('caseResults:present', false, 'result.caseResults missing（必须附逐例分数与分差）');
  }

  const computedPass = gates.every((g) => g.pass) && failures.length === 0;
  add('verdict:pass', result?.verdict === 'pass', `verdict=${result?.verdict}`);
  add('verdict:consistent', result?.verdict === (computedPass ? 'pass' : 'fail'), `stored=${result?.verdict} computed=${computedPass ? 'pass' : 'fail'}`);
  const ok = failures.length === 0 && computedPass;
  return {
    ok,
    verdict: ok ? 'pass' : 'fail',
    failures: [...new Set(failures)],
    checks,
    gates,
    aggregate,
    caseResults,
    agreement: { meanAbsDiff: agreement.meanAbsDiff, meanSignedDiff: agreement.meanSignedDiff, maxAbsDiff: agreement.maxAbsDiff, cells: agreement.cells, disagreementCells: agreement.disagreementCells },
    boilerplate: { weighted: boilerplateWeighted, pass: boilerplatePass, controlFailed: boilerplateControlFailed },
    baselineCheck,
    humanSample: { count: humanSampleCount, rate: humanSampleRate, required: requiredHuman, workflows: [...sampledWorkflows] },
  };
}

/** Find required human sample count helper (used by run/templates/docs). */
export function requiredHumanSamples(caseCount, thresholds) {
  const q = thresholds?.quality ?? {};
  return Math.max(q.human?.minCases ?? 3, Math.ceil((q.human?.sampleRate ?? 0.30) * caseCount - 1e-9));
}
