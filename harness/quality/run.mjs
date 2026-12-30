#!/usr/bin/env node
/**
 * Quality rubric run assembler (spec §10.4).
 *
 * This script NEVER invents scores or signatures. It merges:
 *   --judge  <file>  model-judge result (scores/blockingFindings/evidence hashes + judge metadata)
 *   --human  <file>  human blind review (reviewers/samples/arbitration/signoff)
 * and deterministically recomputes weighted averages / effective scores /
 * passRate / meanWeighted / human sampling / agreement / gates, writing the
 * result file that `verify.mjs` and `release:gate` validate.
 *
 * If judge/human inputs are missing or incomplete, run fails and writes
 * nothing (or a result with verdict=fail); it never writes a passing result
 * without real scores and a human sign-off.
 *
 * Usage:
 *   node harness/quality/run.mjs --judge judge.json --human human.json \
 *     [--out harness/results/v0.2.0/quality.json] [--baseline <file>]
 *   node harness/quality/verify.mjs --result harness/results/v0.2.0/quality.json
 * Templates: harness/quality/templates/*.template.json (clearly NOT results).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { DIMENSIONS, verifyQualityResult } from './scoring.mjs';

const Q_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(Q_DIR, '../..');

function sha256File(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function readIfExists(file) { try { return fs.existsSync(file) ? readJson(file) : null; } catch { return null; } }
function gitHead(root = ROOT) { try { return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(); } catch { return null; } }

export function ctxFor({ root = ROOT, casesPath, thresholdsPath, promptPath, baselinePath } = {}) {
  const casesFile = casesPath ?? path.join(root, 'harness', 'quality', 'cases.v1.json');
  const thresholdsFile = thresholdsPath ?? path.join(root, 'harness', 'thresholds.v0.2.0.json');
  const promptFile = promptPath ?? path.join(root, 'harness', 'quality', 'judge-prompt.v1.md');
  const cases = readJson(casesFile);
  const thresholds = readJson(thresholdsFile);
  const negManifestFile = path.join(root, 'harness', 'quality', 'neg', 'boilerplate', 'manifest.json');
  const baselineFile = baselinePath ?? path.join(root, 'harness', 'baselines', `quality.v${thresholds.version}.json`);
  return {
    cases,
    thresholds,
    casesSha256: sha256File(casesFile),
    thresholdsSha256: sha256File(thresholdsFile),
    judgePromptSha256: sha256File(promptFile),
    negManifest: readIfExists(negManifestFile),
    baseline: readIfExists(baselineFile),
    baselinePath: baselineFile,
  };
}

/** Assemble + verify the final result from judge and human inputs (pure recompute). */
export function assembleQualityResult({ judgeDoc, humanDoc, ctx, commit = null, generatedAt = new Date().toISOString(), root = ROOT }) {
  const { cases, thresholds } = ctx;
  const draft = {
    schemaVersion: 1,
    kind: 'materials-workflow/quality-result',
    harness: 'harness/quality/run.mjs@v1',
    version: thresholds.version,
    generatedAt,
    commit: commit ?? gitHead(root) ?? 'unknown-not-a-git-checkout',
    node: process.version,
    casesId: cases.casesId,
    casesSha256: ctx.casesSha256,
    thresholdsSha256: ctx.thresholdsSha256,
    // Judge input keeps `results` at the top level (see templates/judge-result.template.json);
    // the quality result nests them under `judge.results` so metadata + scores stay bound together.
    judge: { ...(judgeDoc.judge ?? {}), results: judgeDoc.results ?? judgeDoc.judge?.results ?? [] },
    artifacts: judgeDoc.artifacts,
    negControls: judgeDoc.negControls ?? { boilerplate: judgeDoc.boilerplate ?? null },
    human: humanDoc,
    baseline: { status: ctx.baseline?.status === 'frozen' ? 'frozen' : 'not-frozen' },
    reportAnnotations: {
      smallSample: true,
      nonStatistical: true,
      proceduralThreshold: true,
      text: '小样本（≥8 用例 / 人工抽样 ≥30% 且 ≥3 例）/ 程序性门槛 / 非统计证明：本评测是流程+记录，不是统计证明；逐例分数、分差与 CI 见 caseResults/agreement。',
    },
    limitations: [
      '小样本（≥8 用例 / 人工抽样 ≥30% 且 ≥3 例）：程序性门槛 / 非统计证明（不是统计证明；规格 §10.4 / Q-05 / N-09）。',
      '模型评审与人工评分是记录输入，不可由脚本重算；确定性校验只覆盖权重/加权/阈值/抽样/一致性/仲裁/负对照/基线/签名与哈希。',
      '人工评审为盲评（先不看模型分）；分差 >1 已仲裁；模型-人工均分差 >0.5 应触发校准且不得直接过门。',
      '质量用例覆盖 7 预设 + open-book 变体 + faithful 教材（10 例）；research-report 的 docx 真实 Office 路径与 ppt2book 的真实 LaTeX PDF 由 G6 E2E 覆盖，而非本评测。',
      '负对照 neg-boilerplate 为通用套话/模板空壳，必须不通过 rubric（加权 <3.0 或 pass=false）。',
      '首版基线需在绝对门槛通过且人工签署后冻结（harness/baselines/quality.v0.2.0.json）；冻结后后续版本按相对门槛比较。',
    ],
    verdict: 'fail',
    failures: [],
  };
  // First pass: let the deterministic verifier compute aggregate/caseResults/gates.
  const first = verifyQualityResult(draft, ctx);
  const nonDerived = first.failures.filter((f) => !/^(aggregate:|caseResults:|verdict:)/.test(f));
  const computedPass = first.gates.every((g) => g.pass) && nonDerived.length === 0;
  const final = {
    ...draft,
    aggregate: { ...first.aggregate, baselineStatus: first.baselineCheck.status },
    caseResults: first.caseResults,
    gates: first.gates,
    baseline: { status: first.baselineCheck.status, checked: first.baselineCheck.checked, comparisons: first.baselineCheck.comparisons ?? [], tolerance: first.baselineCheck.tolerance ?? null },
    verdict: computedPass ? 'pass' : 'fail',
    failures: [...new Set([...nonDerived, ...first.gates.filter((g) => !g.pass).map((g) => `gate failed: ${g.metric} observed=${g.observed} ${g.op} ${g.threshold}`)])],
  };
  const verified = verifyQualityResult(final, ctx);
  return { result: final, verification: verified };
}

export function main(argv = process.argv.slice(2), { root = ROOT } = {}) {
  const get = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : null; };
  const judgePath = get('--judge');
  const humanPath = get('--human');
  if (!judgePath || !humanPath) {
    console.error('quality run: --judge <judge-result.json> and --human <human-review.json> are required (see harness/quality/README.md and templates/). 本脚本不会伪造评分或人工签字。');
    return 2;
  }
  const judgeDoc = readJson(path.resolve(judgePath));
  const humanDoc = readJson(path.resolve(humanPath));
  const ctx = ctxFor({ root, casesPath: get('--cases'), thresholdsPath: get('--thresholds'), promptPath: get('--judge-prompt'), baselinePath: get('--baseline') });
  const { result, verification } = assembleQualityResult({ judgeDoc, humanDoc, ctx, commit: get('--commit') ?? undefined, root });
  const outFile = get('--out') ? path.resolve(get('--out')) : path.join(root, 'harness', 'results', `v${result.version}`, 'quality.json');
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  console.log(`quality result: verdict=${result.verdict} passRate=${result.aggregate.passRate} meanWeighted=${result.aggregate.meanWeighted} humanSamples=${result.aggregate.humanSampleCount}/${result.aggregate.caseCount} baseline=${result.baseline.status}`);
  console.log(`verify: ${verification.ok ? 'OK' : 'FAIL'} ${verification.failures.slice(0, 8).join(' | ')}`);
  if (!verifiedPass(verification)) console.log(`wrote ${outFile} (verdict=fail; fix failures before release)`);
  else console.log(`wrote ${outFile}`);
  return verification.ok ? 0 : 1;
}
function verifiedPass(verification) { return verification.ok === true; }

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try { process.exitCode = main(); } catch (err) { console.error(err?.stack ?? err); process.exitCode = 2; }
}
export { DIMENSIONS };
