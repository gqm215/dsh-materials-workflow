/**
 * Engine-side rubric evaluation (BL-3, §6.7.2/§6.7.3).
 *
 * - thresholds/weights/dimensions come ONLY from the engine rubric snapshot
 *   (`.workflow/rubric.json`, hash-bound by `state.hashes.rubric`);
 * - thresholds supplied by a verification report are NEVER used; if they
 *   differ from the engine snapshot the report is rejected with
 *   `RUBRIC_THRESHOLD_TAMPERED`;
 * - weightedAverage and minDimension/blockingFindings are recomputed; the
 *   report's self-reported weightedAverage is kept only as
 *   `reportedWeightedAverage` and must match the recomputation;
 * - the returned `computed` block is what gates/evidence/report expose as
 *   "engine-recomputed"; self-reported values are labeled separately.
 */

import path from 'node:path';
import { hashFile, readJsonIfExists } from '../fsx.js';
import { isPlainObject } from '../run/util.js';

export const ENGINE_THRESHOLD_KEYS = Object.freeze(['minDimension', 'weightedAverage', 'blockingFindings', 'requireAllDimensions']);

/** Determine whether a rubric is expected and load/validate the engine snapshot. */
export async function loadRubricContext({ runDir, state = null, workflow = null, preset = null }) {
  // Effective rubric selection must match startRun's snapshot selection: a
  // preset-level rubric (merged base + overrides) wins over the workflow's
  // default `verification.rubric` (e.g. digest-card -> rubric-digest-v1 over
  // general-refine's rubric-standard-v1). Fall back to the workflow values.
  const declared = preset?.rubric ?? workflow?.verification?.rubric ?? workflow?.rubric ?? null;
  const coveredByTask = (workflow?.verification?.tasks ?? []).some((t) => Array.isArray(t?.covers) && t.covers.includes('rubric'));
  const issues = [];
  const file = path.join(path.resolve(runDir), '.workflow', 'rubric.json');
  const rubric = await readJsonIfExists(file).catch(() => null);
  // A rubric is required when the workflow/preset declares one (built-in
  // workflows always do). A custom workflow with a rubric-domain task but no
  // rubric configured anywhere is not failed for lacking a snapshot; if a
  // snapshot exists it is still validated/recomputed.
  const required = Boolean(declared) || (coveredByTask && rubric && typeof rubric === 'object');
  if (!rubric || typeof rubric !== 'object') {
    if (declared) issues.push({ code: 'RUBRIC_SNAPSHOT_MISSING', message: `流程声明了 rubric=${String(declared)}，但引擎 rubric 快照（.workflow/rubric.json）缺失/为 null（不得跳过 rubric 阈值）` });
    return { required, declared, rubric: null, rubricSha256: null, issues };
  }
  const sha = await hashFile(file);
  if (state?.hashes?.rubric && sha !== state.hashes.rubric) {
    issues.push({ code: 'RUBRIC_SNAPSHOT_TAMPERED', message: `引擎 rubric 快照哈希与 state.hashes.rubric 不一致（期望 ${state.hashes.rubric}，实际 ${sha}）` });
  }
  if (declared && rubric.id && rubric.id !== declared && rubric.base?.id !== declared) {
    issues.push({ code: 'RUBRIC_SNAPSHOT_MISMATCH', message: `引擎 rubric 快照 id=${rubric.id}（base=${rubric.base?.id ?? '?'}）与流程声明 ${declared} 不一致` });
  }
  return { required, declared, rubric, rubricSha256: sha, issues };
}

function engineThresholds(rubric) {
  const t = isPlainObject(rubric?.thresholds) ? rubric.thresholds : {};
  const dims = Array.isArray(rubric?.dimensions) ? rubric.dimensions : [];
  const scaleMin = Number.isInteger(rubric?.scale?.min) ? rubric.scale.min : 1;
  const scaleMax = Number.isInteger(rubric?.scale?.max) ? rubric.scale.max : 5;
  return {
    minDimension: Number.isFinite(t.minDimension) ? t.minDimension : scaleMin,
    weightedAverage: Number.isFinite(t.weightedAverage) ? t.weightedAverage : 0,
    blockingFindings: Number.isFinite(t.blockingFindings) ? t.blockingFindings : 0,
    requireAllDimensions: t.requireAllDimensions !== false,
    scaleMin,
    scaleMax,
    dims,
  };
}

function findBySeverityBlocking(reports, findings) {
  if (Array.isArray(findings)) {
    return findings.filter((f) => f && f.severity === 'blocking' && (f.status ?? 'open') !== 'resolved').length;
  }
  let n = 0;
  for (const r of reports ?? []) {
    for (const f of r?.findings ?? []) if (f && f.severity === 'blocking' && (f.status ?? 'open') !== 'resolved') n += 1;
  }
  return n;
}

/**
 * Evaluate the rubric report(s) against the engine rubric snapshot.
 * @param {object} input
 * @param {object} input.rubric - engine snapshot object
 * @param {object[]} [input.reports] - verification report objects
 * @param {number} [input.openBlockingMajor] - open blocking/major findings across reports
 * @param {boolean} [input.required] - rubric required by the workflow
 */
export function evaluateRubric({ rubric, reports = [], openBlockingMajor = 0, required = false }) {
  const issues = [];
  const push = (code, message) => issues.push({ code, message });
  if (!rubric || typeof rubric !== 'object') {
    if (required) push('RUBRIC_SNAPSHOT_MISSING', '缺少引擎 rubric 快照，无法重算 rubric 阈值');
    return { ok: issues.length === 0, applicable: false, issues, computed: null };
  }
  const eng = engineThresholds(rubric);
  const dims = eng.dims.map((d) => (typeof d === 'string' ? { id: d, weight: 1 } : d));
  if (dims.length === 0) {
    push('RUBRIC_SNAPSHOT_INVALID', '引擎 rubric 快照没有 dimensions');
    return { ok: false, applicable: true, issues, computed: null };
  }
  const withRubric = reports.filter((r) => isPlainObject(r?.rubric));
  if (withRubric.length === 0) {
    push('RUBRIC_MISSING', '流程要求 rubric 评分，但没有任何验证报告提交 rubric');
    return {
      ok: false,
      applicable: true,
      issues,
      computed: {
        rubricId: rubric.id ?? null, rubricVersion: rubric.version ?? null,
        thresholds: { minDimension: eng.minDimension, weightedAverage: eng.weightedAverage, blockingFindings: eng.blockingFindings, requireAllDimensions: eng.requireAllDimensions },
        thresholdSource: 'engine-rubric-snapshot', scores: {}, weightedAverage: null, reportedWeightedAverage: null,
        minScore: null, openBlocking: openBlockingMajor, reportedVerdict: null, verdict: null, enginePass: false,
      },
    };
  }
  const report = withRubric[withRubric.length - 1];
  const rb = report.rubric;
  // 1. report thresholds must never override; differing values are tampering.
  let reportedThresholds = null;
  if (rb.thresholds !== undefined) {
    if (!isPlainObject(rb.thresholds)) {
      push('RUBRIC_THRESHOLD_TAMPERED', '报告 rubric.thresholds 必须是对象；阈值只能来自引擎 rubric 快照');
    } else {
      reportedThresholds = {};
      for (const key of ENGINE_THRESHOLD_KEYS) {
        if (rb.thresholds[key] === undefined) continue;
        reportedThresholds[key] = rb.thresholds[key];
        if (rb.thresholds[key] !== eng[key]) {
          push('RUBRIC_THRESHOLD_TAMPERED', `报告试图改写 rubric 阈值 ${key}：引擎=${JSON.stringify(eng[key])}，报告=${JSON.stringify(rb.thresholds[key])}（阈值只取引擎 rubric 快照）`);
        }
      }
      for (const key of Object.keys(rb.thresholds)) {
        if (!ENGINE_THRESHOLD_KEYS.includes(key)) push('RUBRIC_THRESHOLD_TAMPERED', `报告 rubric.thresholds 含未知键 ${key}`);
      }
    }
  }
  // 2. scores: validate dimensions and scale.
  const scores = isPlainObject(rb.scores) ? rb.scores : {};
  if (!isPlainObject(rb.scores)) push('RUBRIC_SCORE_INVALID', '报告 rubric.scores 必须是对象');
  const dimIds = dims.map((d) => d.id);
  for (const id of Object.keys(scores)) if (!dimIds.includes(id)) push('RUBRIC_SCORE_INVALID', `rubric 出现未知维度：${id}`);
  let weightedSum = 0;
  let weightTotal = 0;
  const scored = {};
  for (const d of dims) {
    const v = scores[d.id];
    if (!Number.isInteger(v)) {
      push('RUBRIC_SCORE_MISSING', `rubric 维度 ${d.id} 缺少整数分数（收到 ${JSON.stringify(v)}）`);
      continue;
    }
    if (v < eng.scaleMin || v > eng.scaleMax) {
      push('RUBRIC_SCORE_INVALID', `rubric 维度 ${d.id} 分数 ${v} 超出 ${eng.scaleMin}..${eng.scaleMax}`);
      continue;
    }
    scored[d.id] = v;
    const w = Number(d.weight ?? rubric.weights?.[d.id] ?? 0);
    weightedSum += (Number.isFinite(w) ? w : 0) * v;
    weightTotal += Number.isFinite(w) ? w : 0;
  }
  const missingDims = dims.filter((d) => !Number.isInteger(scores[d.id]) || scores[d.id] < eng.scaleMin || scores[d.id] > eng.scaleMax).map((d) => d.id);
  if (eng.requireAllDimensions && missingDims.length > 0) push('RUBRIC_SCORE_MISSING', `requireAllDimensions=true：缺少/非法的维度分数：${missingDims.join(', ')}`);
  const computedAvg = weightTotal > 0 && missingDims.length === 0 ? weightedSum / weightTotal : (weightTotal > 0 ? weightedSum / weightTotal : null);
  const minScore = Object.keys(scored).length > 0 ? Math.min(...Object.values(scored)) : null;
  // 3. thresholds (engine values only).
  if (minScore !== null && minScore < eng.minDimension) push('RUBRIC_THRESHOLD_FAILED', `最低维度分 ${minScore} < 引擎阈值 minDimension=${eng.minDimension}`);
  if (missingDims.length > 0 && eng.requireAllDimensions) push('RUBRIC_THRESHOLD_FAILED', '存在缺分维度，无法满足 requireAllDimensions');
  if (computedAvg === null) push('RUBRIC_THRESHOLD_FAILED', '没有可重算的有效分数');
  else if (computedAvg < eng.weightedAverage) push('RUBRIC_THRESHOLD_FAILED', `引擎重算加权均分 ${computedAvg.toFixed(3)} < 引擎阈值 weightedAverage=${eng.weightedAverage}`);
  if (openBlockingMajor > eng.blockingFindings) push('RUBRIC_THRESHOLD_FAILED', `open blocking/major finding 数 ${openBlockingMajor} > 引擎阈值 blockingFindings=${eng.blockingFindings}`);
  // 4. self-reported weighted average is not trusted; must match recomputation.
  const reportedAvg = typeof rb.weightedAverage === 'number' && Number.isFinite(rb.weightedAverage) ? rb.weightedAverage : null;
  if (reportedAvg === null) push('RUBRIC_WEIGHTED_MISSING', '报告 rubric.weightedAverage 缺失或非数值（引擎会重算，但自报值必须如实）');
  else if (computedAvg !== null && Math.abs(reportedAvg - computedAvg) > 0.005) {
    push('RUBRIC_WEIGHTED_MISMATCH', `报告自报 weightedAverage=${reportedAvg} 与引擎重算 ${Number(computedAvg.toFixed(4))} 不一致（引擎以重算值为准）`);
  }
  // 5. verdict consistency with engine recomputation.
  const reportedVerdict = rb.verdict ?? null;
  if (reportedVerdict !== 'pass' && reportedVerdict !== 'fail') push('RUBRIC_VERDICT_CONTRADICTION', `报告 rubric.verdict 必须为 pass|fail（收到 ${JSON.stringify(reportedVerdict)}）`);
  const enginePass = issues.length === 0;
  if (reportedVerdict === 'pass' && !enginePass) push('RUBRIC_VERDICT_CONTRADICTION', '报告 rubric.verdict=pass 与引擎重算的阈值/分数/自报矛盾');
  if (reportedVerdict === 'fail') push('RUBRIC_NOT_PASSED', 'rubric 评审自报 verdict=fail（未达阈值/存在阻断）');
  const computed = {
    rubricId: rubric.id ?? rb.rubricId ?? null,
    rubricVersion: rubric.version ?? rb.rubricVersion ?? null,
    thresholds: {
      minDimension: eng.minDimension,
      weightedAverage: eng.weightedAverage,
      blockingFindings: eng.blockingFindings,
      requireAllDimensions: eng.requireAllDimensions,
    },
    thresholdSource: 'engine-rubric-snapshot',
    reportedThresholds,
    scores: scored,
    reportedScores: scores,
    weightedAverage: computedAvg === null ? null : Number(computedAvg.toFixed(4)),
    reportedWeightedAverage: reportedAvg,
    minScore,
    openBlocking: openBlockingMajor,
    reportedVerdict,
    verdict: enginePass && reportedVerdict === 'pass' ? 'pass' : 'fail',
    enginePass,
    recomputed: true,
    provenance: 'engine-verified (weightedAverage/thresholds recomputed from engine rubric snapshot); dimension scores are model-attested',
  };
  return { ok: issues.length === 0, applicable: true, issues, computed };
}

export { findBySeverityBlocking as countOpenSeverity };
