#!/usr/bin/env node
/**
 * Freeze first-release harness baselines (spec §10.5 / ADR-0010).
 *
 *   node scripts/harness-freeze.mjs --nl [--result <file>] [--out <file>] [--force]
 *   node scripts/harness-freeze.mjs --quality [--result <file>] [--out <file>] [--force]
 *
 * Rules:
 *  - NL: only a results file that verifies (integrity vs current corpus/prompt/
 *    thresholds + absolute gates + negative controls + fresh replay) with
 *    verdict=pass may be frozen. Baseline records metrics + source result hash.
 *  - Quality: only a verified result with verdict=pass AND a complete human
 *    sign-off (checked by verifyQualityResult) may be frozen. The baseline
 *    records passRate / meanWeighted / per-dimension means / tolerance 0.1.
 *  - An existing frozen baseline is never silently overwritten (use --force on
 *    a release candidate; changes must follow Requirement change/ADR).
 *
 * Baselines must be frozen on the release candidate; tag+release must not
 * modify them. `release:gate` requires the baseline's sourceResult.sha256 to
 * match the stored result file.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { runNlReplay } from '../harness/nl/run.mjs';
import { verifyNlResult, computeCurrentNlIntegrity, verifyNlFile } from '../harness/nl/verify.mjs';
import { verifyQualityResult, DIMENSIONS } from '../harness/quality/scoring.mjs';
import { loadCtx } from '../harness/quality/verify.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export function sha256File(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function readIfExists(file) { try { return fs.existsSync(file) ? readJson(file) : null; } catch { return null; } }

export async function freezeNlBaseline({ root = ROOT, resultPath, outPath = null, force = false } = {}) {
  const thresholds = readJson(path.join(root, 'harness', 'thresholds.v0.2.0.json'));
  const version = thresholds.version;
  const resultFile = resultPath ?? path.join(root, 'harness', 'results', `v${version}`, 'nl.json');
  const baselineFile = outPath ?? path.join(root, 'harness', 'baselines', `nl.v${version}.json`);
  if (!fs.existsSync(resultFile)) return { ok: false, message: `nl result not found: ${resultFile} (run npm run harness:nl first)` };
  const existing = readIfExists(baselineFile);
  if (existing?.status === 'frozen' && !force) {
    return { ok: false, message: `baseline already frozen: ${baselineFile}; refusing to overwrite without --force（首版基线冻结后不得修改，变更走 Requirement change/ADR）` };
  }
  const { result, baseline } = verifyNlFile({ root, resultPath: resultFile });
  if (result.mode !== 'replay') {
    return { ok: false, message: 'NL baseline freeze expects the replay result for this version（live 结果可选另存；基线与 replay 口径一致）' };
  }
  const replay = await runNlReplay({ root });
  const fresh = { metrics: replay.result.metrics, counts: replay.result.counts, verdict: replay.result.verdict, negativeControls: replay.result.negativeControls };
  const v = verifyNlResult(result, { thresholds, baseline: null, currentIntegrity: computeCurrentNlIntegrity(root), fresh });
  if (!v.ok || result.verdict !== 'pass') {
    return { ok: false, message: `refusing to freeze: result does not pass verification: ${v.failures.slice(0, 6).join(' | ') || 'verdict=fail'}` };
  }
  const doc = {
    schemaVersion: 1,
    kind: 'materials-workflow/nl-baseline',
    version,
    status: 'frozen',
    frozenAt: new Date().toISOString(),
    frozenFrom: 'replay-synthetic (see note)',
    evidenceClass: result.evidenceClass,
    note: '首版冻结基线（replay-synthetic 证据，不是真实模型质量证明）。在发布候选上运行 harness:nl 后冻结；tag 后不得修改。后续版本相对门槛：criticalFieldAccuracy/askWhenNeededRecall/autoStartRate >= 基线；wrongDefaultRate/overAskingRate/invalidStarts <= 基线。',
    sourceResult: { path: path.relative(root, resultFile).replaceAll('\\', '/'), sha256: sha256File(resultFile), generatedAt: result.generatedAt, commit: result.commit ?? null },
    corpus: result.corpus,
    candidates: result.candidates,
    prompt: result.prompt,
    thresholdsSha256: result.integrity?.thresholdsSha256 ?? null,
    metrics: {
      criticalFieldAccuracy: result.metrics.criticalFieldAccuracy,
      askWhenNeededRecall: result.metrics.askWhenNeededRecall,
      wrongDefaultRate: result.metrics.wrongDefaultRate,
      invalidStarts: result.metrics.invalidStarts,
      overAskingRate: result.metrics.overAskingRate,
      autoStartRate: result.metrics.autoStartRate,
      pendingQuestionPrecision: result.metrics.pendingQuestionPrecision,
      rawExtractionFieldAccuracy: result.metrics.rawExtractionFieldAccuracy,
    },
    counts: result.counts,
    ci95: result.ci95,
    relative: thresholds.nl.relative,
    negativeControls: result.negativeControls.strategies.map((c) => ({ id: c.id, failedGates: c.failedGates, failedAsExpected: c.failedAsExpected })),
  };
  fs.mkdirSync(path.dirname(baselineFile), { recursive: true });
  fs.writeFileSync(baselineFile, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
  return { ok: true, message: `froze NL baseline ${baselineFile} from ${resultFile} (sourceResult.sha256=${doc.sourceResult.sha256})`, doc };
}

export function freezeQualityBaseline({ root = ROOT, resultPath, outPath = null, force = false } = {}) {
  const ctx = loadCtx({ root });
  const version = ctx.thresholds.version;
  const resultFile = resultPath ?? path.join(root, 'harness', 'results', `v${version}`, 'quality.json');
  const baselineFile = outPath ?? path.join(root, 'harness', 'baselines', `quality.v${version}.json`);
  if (!fs.existsSync(resultFile)) return { ok: false, message: `quality result not found: ${resultFile}（需要真实模型评审 + 人工盲评 + 签字；不能自动生成）` };
  const existing = readIfExists(baselineFile);
  if (existing?.status === 'frozen' && !force) {
    return { ok: false, message: `baseline already frozen: ${baselineFile}; refusing to overwrite without --force` };
  }
  const result = readJson(resultFile);
  const v = verifyQualityResult(result, { ...ctx, baseline: null });
  if (!v.ok || result.verdict !== 'pass') {
    return { ok: false, message: `refusing to freeze: quality result does not pass verification: ${v.failures.slice(0, 8).join(' | ') || 'verdict=fail'}` };
  }
  if (!result.human?.signoff?.signedBy || !result.human?.signoff?.signedAt) {
    return { ok: false, message: 'refusing to freeze: human sign-off missing' };
  }
  const perDimension = {};
  for (const d of DIMENSIONS) {
    const vals = v.caseResults.map((c) => c.effectiveScores?.[d]).filter((x) => typeof x === 'number');
    perDimension[d] = vals.length ? Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(4)) : null;
  }
  const doc = {
    schemaVersion: 1,
    kind: 'materials-workflow/quality-baseline',
    version,
    status: 'frozen',
    frozenAt: new Date().toISOString(),
    note: '首版冻结质量基线（真实模型评审 + 人工盲评/签字后冻结；小样本程序性门槛，非统计证明）。后续版本：passRate >= baseline.passRate；meanWeighted >= baseline.meanWeighted - tolerance(0.1)。tag 后不得修改。',
    sourceResult: { path: path.relative(root, resultFile).replaceAll('\\', '/'), sha256: sha256File(resultFile), generatedAt: result.generatedAt, commit: result.commit ?? null },
    casesId: result.casesId,
    casesSha256: result.casesSha256,
    thresholdsSha256: result.thresholdsSha256,
    passRate: v.aggregate.passRate,
    meanWeighted: v.aggregate.meanWeighted,
    perDimension,
    caseCount: v.aggregate.caseCount,
    humanSampleCount: v.aggregate.humanSampleCount,
    humanSampleRate: v.aggregate.humanSampleRate,
    tolerance: { meanWeighted: ctx.thresholds.quality?.baseline?.meanWeightedTolerance ?? 0.1 },
    relative: { passRate: 'gteBaseline', meanWeighted: 'gteBaselineMinusTolerance' },
    signoff: { signedBy: result.human.signoff.signedBy, signedAt: result.human.signoff.signedAt },
    limitations: result.limitations ?? [],
  };
  fs.mkdirSync(path.dirname(baselineFile), { recursive: true });
  fs.writeFileSync(baselineFile, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
  return { ok: true, message: `froze quality baseline ${baselineFile} from ${resultFile} (sourceResult.sha256=${doc.sourceResult.sha256})`, doc };
}

async function main() {
  const argv = process.argv.slice(2);
  const get = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : null; };
  const force = argv.includes('--force');
  if (argv.includes('--nl')) {
    const r = await freezeNlBaseline({ root: ROOT, resultPath: get('--result') ? path.resolve(get('--result')) : undefined, outPath: get('--out') ? path.resolve(get('--out')) : undefined, force });
    console.log(r.message);
    return r.ok ? 0 : 1;
  }
  if (argv.includes('--quality')) {
    const r = freezeQualityBaseline({ root: ROOT, resultPath: get('--result') ? path.resolve(get('--result')) : undefined, outPath: get('--out') ? path.resolve(get('--out')) : undefined, force });
    console.log(r.message);
    return r.ok ? 0 : 1;
  }
  console.error('usage: node scripts/harness-freeze.mjs --nl|--quality [--result <file>] [--out <file>] [--force]');
  return 2;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().then((c) => { process.exitCode = c; }).catch((e) => { console.error(e?.stack ?? e); process.exitCode = 2; });
}
