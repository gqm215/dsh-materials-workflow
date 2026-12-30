#!/usr/bin/env node
/**
 * Deterministic quality-result verifier CLI (spec §10.4 / TEST-HARN-03).
 *
 *   node harness/quality/verify.mjs --result harness/results/v0.2.0/quality.json
 *     [--cases harness/quality/cases.v1.json] [--thresholds harness/thresholds.v0.2.0.json]
 *     [--judge-prompt harness/quality/judge-prompt.v1.md] [--baseline harness/baselines/quality.v0.2.0.json]
 *
 * Exit 0 only when the result passes absolute gates, human-sampling/agreement/
 * arbitration/negative-control/sign-off/hash checks and the recomputed verdict
 * equals the stored verdict. Missing human input, low scores, unresolved
 * blocking, missing arbitration, boilerplate passing, or stale cases hash all
 * fail. Templates are not results and fail verification.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { verifyQualityResult } from './scoring.mjs';

const Q_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(Q_DIR, '../..');

function sha256File(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function readIfExists(file) { try { return fs.existsSync(file) ? readJson(file) : null; } catch { return null; } }

export function loadCtx({ root = ROOT, casesPath, thresholdsPath, judgePromptPath, baselinePath } = {}) {
  const casesFile = casesPath ?? path.join(root, 'harness', 'quality', 'cases.v1.json');
  const thresholdsFile = thresholdsPath ?? path.join(root, 'harness', 'thresholds.v0.2.0.json');
  const promptFile = judgePromptPath ?? path.join(root, 'harness', 'quality', 'judge-prompt.v1.md');
  const thresholds = readJson(thresholdsFile);
  const baselineFile = baselinePath ?? path.join(root, 'harness', 'baselines', `quality.v${thresholds.version}.json`);
  const negManifestFile = path.join(root, 'harness', 'quality', 'neg', 'boilerplate', 'manifest.json');
  return {
    cases: readJson(casesFile),
    thresholds,
    casesSha256: sha256File(casesFile),
    thresholdsSha256: sha256File(thresholdsFile),
    judgePromptSha256: sha256File(promptFile),
    negManifest: readIfExists(negManifestFile),
    baseline: readIfExists(baselineFile),
    baselinePath: baselineFile,
  };
}

export function verifyQualityFile({ root = ROOT, resultPath, casesPath, thresholdsPath, judgePromptPath, baselinePath } = {}) {
  const ctx = loadCtx({ root, casesPath, thresholdsPath, judgePromptPath, baselinePath });
  const result = readJson(resultPath);
  const verification = verifyQualityResult(result, ctx);
  return { result, ctx, verification };
}

export function main(argv = process.argv.slice(2), { root = ROOT } = {}) {
  const get = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : null; };
  const resultPath = get('--result');
  if (!resultPath) {
    console.error('usage: node harness/quality/verify.mjs --result <quality-result.json> [--cases ...] [--thresholds ...] [--judge-prompt ...] [--baseline ...]');
    return 2;
  }
  const abs = path.resolve(resultPath);
  if (!fs.existsSync(abs)) {
    console.error(`quality result not found: ${abs}`);
    return 2;
  }
  const { verification } = verifyQualityFile({
    root,
    resultPath: abs,
    casesPath: get('--cases'),
    thresholdsPath: get('--thresholds'),
    judgePromptPath: get('--judge-prompt'),
    baselinePath: get('--baseline'),
  });
  const agg = verification.aggregate;
  console.log(`quality verdict=${verification.verdict} ok=${verification.ok}`);
  if (agg) {
    console.log(`cases=${agg.caseCount} passed=${agg.passCount} passRate=${agg.passRate} meanWeighted=${agg.meanWeighted} humanSamples=${agg.humanSampleCount} humanPassRate=${agg.humanPassRate} minDim=${agg.minObservedDimension} unresolvedBlocking=${agg.unresolvedBlocking} modelHumanMeanAbsDiff=${agg.modelHumanMeanAbsDiff}`);
  }
  console.log(`baseline=${verification.baselineCheck?.status ?? 'n/a'}`);
  for (const g of verification.gates) console.log(`  gate ${g.pass ? 'PASS' : 'FAIL'} ${g.id}: observed=${g.observed} ${g.op} ${g.threshold}`);
  if (verification.failures.length) {
    console.error(`failures (${verification.failures.length}):`);
    for (const f of verification.failures) console.error(`  - ${f}`);
    return 1;
  }
  return 0;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try { process.exitCode = main(); } catch (err) { console.error(err?.stack ?? err); process.exitCode = 2; }
}
