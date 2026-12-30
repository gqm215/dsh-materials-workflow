// TEST-HARN-03 / TEST-HARN-05: quality rubric scoring, verification thresholds, blocking, human sampling,
// disagreement/arbitration, boilerplate negative control, baseline freeze/relative check, templates are not results.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  DIMENSIONS, validateWeights, validateScores, computeWeighted, evaluateCase, humanModelAgreement,
  verifyQualityResult, requiredHumanSamples,
} from '../../harness/quality/scoring.mjs';
import { assembleQualityResult, ctxFor } from '../../harness/quality/run.mjs';
import { freezeQualityBaseline } from '../../scripts/harness-freeze.mjs';
import { ROOT, FIXED_ISO, readJson, readIfExists, clone, mkTmp, rmTmp, writeJson, sha256File, qualityCtx, makeQualityDocs, scoresAll, HUMAN_SAMPLE_CASES } from './harn-helpers.mjs';

const cases = readJson(path.join(ROOT, 'harness', 'quality', 'cases.v1.json'));
const thresholds = readJson(path.join(ROOT, 'harness', 'thresholds.v0.2.0.json'));
const promptSha = sha256File(path.join(ROOT, 'harness', 'quality', 'judge-prompt.v1.md'));

function baseDocs() { return makeQualityDocs(); }
function assemble(docs = baseDocs(), { baseline = null } = {}) {
  const ctx = qualityCtx({ baseline });
  return assembleQualityResult({ judgeDoc: docs.judgeDoc, humanDoc: docs.humanDoc, ctx, commit: 'test-commit', generatedAt: FIXED_ISO, root: ROOT });
}
function expectFail(docs, pattern, label) {
  const { result, verification } = assemble(docs);
  assert.equal(result.verdict, 'fail', `${label}: expected verdict fail, got pass`);
  assert.equal(verification.ok, false, `${label}: verifier should reject`);
  if (pattern) {
    const all = [...verification.failures, ...(result.failures ?? [])].join('\n');
    assert.match(all, pattern, `${label}: missing expected failure ${pattern}; failures=${all}`);
  }
  return { result, verification };
}

test('TEST-HARN-03 cases.v1: ≥8 cases, all 7 presets, 3 workflows, weights/thresholds match preset definitions; templates are not results', async () => {
  const { loadDefinitions } = await import('../../src/definitions/registry.js');
  assert.ok(cases.cases.length >= 8, `cases=${cases.cases.length}`);
  assert.equal(new Set(cases.cases.map((c) => c.id)).size, cases.cases.length);
  for (const p of ['digest-card', 'research-report', 'expand-brief', 'custom-template', 'review-handbook', 'open-book', 'ppt2book']) {
    assert.ok(cases.cases.some((c) => c.preset === p), `missing quality case for preset ${p}`);
  }
  for (const w of ['general-refine', 'faithful-reconstruct', 'review-guide']) assert.ok(cases.cases.some((c) => c.workflow === w), `missing quality case for workflow ${w}`);
  assert.ok(cases.cases.filter((c) => c.preset === 'open-book').length >= 2, 'open-book variant missing');
  // weights + rubric threshold must equal preset rubricOverrides (no drift between harness cases and definitions)
  const home = mkTmp('harn-defs-home-');
  try {
    const prev = process.env.DSH_MATERIALS_HOME;
    process.env.DSH_MATERIALS_HOME = path.join(home, '.dsh', 'materials');
    let defs;
    try { defs = await loadDefinitions(ROOT, { homeDir: home, requireTemplates: false }); } finally { if (prev === undefined) delete process.env.DSH_MATERIALS_HOME; else process.env.DSH_MATERIALS_HOME = prev; }
    assert.equal(defs.ok, true);
    for (const c of cases.cases) {
      const p = defs.presets[c.preset];
      assert.ok(p, `preset missing: ${c.preset}`);
      assert.deepEqual(c.rubric.weights, p.rubricOverrides.weights, `weights drift for ${c.id}/${c.preset}`);
      assert.equal(c.rubric.weightedThreshold, p.rubricOverrides.thresholds.weightedAverage, `threshold drift for ${c.id}`);
      assert.equal(c.workflow, p.workflow, `workflow mismatch for ${c.id}`);
      assert.equal(c.rubric.dimensions.length, 7);
      const w = validateWeights(c.rubric.weights);
      assert.equal(w.ok, true, `${c.id}: ${w.errors.join('; ')}`);
      assert.deepEqual(c.expectedStructure, c.preset === 'open-book' ? c.params.toc : (c.preset === 'custom-template' ? c.params.structure : c.expectedStructure));
    }
    // open-book case q-07 uses the preset default toc; q-08 is an explicit variant (questionTypes/toc differ)
    const obDefault = defs.presets['open-book'].defaults.deliverable.structure;
    const obCases = cases.cases.filter((x) => x.preset === 'open-book');
    assert.ok(obCases.length >= 2, 'open-book base + variant cases required');
    assert.deepEqual(obCases[0].expectedStructure, obDefault, 'open-book base expectedStructure drift');
    assert.deepEqual(obCases[1].expectedStructure, obCases[1].params.toc);
    assert.notDeepEqual(obCases[1].expectedStructure, obDefault, 'open-book variant must actually differ from default toc');
    assert.notDeepEqual(obCases[1].params.questionTypes, obCases[0].params.questionTypes, 'open-book variant must use different questionTypes');
    assert.deepEqual(cases.cases.find((c) => c.preset === 'digest-card').expectedStructure, defs.presets['digest-card'].defaults.deliverable.structure);
    assert.deepEqual(cases.cases.find((c) => c.preset === 'research-report').expectedStructure, defs.presets['research-report'].defaults.deliverable.structure);
  } finally { rmTmp(home); }
  // templates are explicitly not results
  const tmpl = readJson(path.join(ROOT, 'harness', 'quality', 'templates', 'quality-result.template.json'));
  assert.equal(tmpl._template, true);
  assert.equal(tmpl.verdict, 'incomplete');
  const v = verifyQualityResult(tmpl, qualityCtx());
  assert.equal(v.ok, false, 'template must not verify as a passing result');
  // boilerplate negative control artifact + manifest exist and hash-match
  const negManifest = readJson(path.join(ROOT, 'harness', 'quality', 'neg', 'boilerplate', 'manifest.json'));
  assert.equal(sha256File(path.join(ROOT, negManifest.artifact)), negManifest.artifactSha256);
  assert.equal(negManifest.expected.mustNotPass, true);
  const body = fs.readFileSync(path.join(ROOT, negManifest.artifact), 'utf8');
  assert.ok(body.length > 200);
  // required human sample count: 30% of 10 with min 3
  assert.equal(requiredHumanSamples(cases.cases.length, thresholds), Math.max(3, Math.ceil(0.3 * cases.cases.length - 1e-9)));
  assert.equal(requiredHumanSamples(8, thresholds), 3);
});

test('TEST-HARN-03 scoring primitives: 1–5 integer, weights, engine-recomputed weighted, per-case pass/blocking', () => {
  const w = cases.cases.find((c) => c.id === 'q-01-digest-faithful-md').rubric.weights;
  assert.equal(validateWeights(w).ok, true);
  assert.equal(validateWeights({ ...w, accuracy: 0.5 }).ok, false, 'sum != 1 must fail');
  assert.equal(validateWeights({ ...w, bogus: 0.1 }).ok, false);
  assert.equal(validateScores(scoresAll(4)).ok, true);
  assert.equal(validateScores(scoresAll(0)).ok, false);
  assert.equal(validateScores(scoresAll(6)).ok, false);
  assert.equal(validateScores({ ...scoresAll(4), accuracy: 3.5 }).ok, false, 'non-integer must fail');
  assert.equal(validateScores({ ...scoresAll(4), accuracy: '4' }).ok, false);
  const missing = scoresAll(4); delete missing.lookup;
  assert.equal(validateScores(missing).ok, false);
  assert.equal(computeWeighted(scoresAll(4), w), 4);
  assert.equal(computeWeighted({ ...scoresAll(4), accuracy: 5 }, w), 4.25);
  // digest threshold 4.0: all 3s → weighted 3.0, fail; all 4s → 4.0 pass (boundary)
  const ev3 = evaluateCase({ scores: scoresAll(3), weights: w, weightedThreshold: 4.0 });
  assert.equal(ev3.pass, false);
  assert.equal(ev3.weightedPass, false);
  assert.equal(ev3.weightedAverage, 3);
  const ev4 = evaluateCase({ scores: scoresAll(4), weights: w, weightedThreshold: 4.0, blockingFindings: [] });
  assert.equal(ev4.pass, true);
  assert.equal(ev4.weightedPass, true);
  // any dimension ≤2 fails even if weighted passes; reported in dimensionsAtMost2
  const ev2 = evaluateCase({ scores: { ...scoresAll(5), language: 2 }, weights: w, weightedThreshold: 4.0 });
  assert.equal(ev2.pass, false);
  assert.deepEqual(ev2.dimensionsAtMost2, ['language']);
  assert.equal(ev2.weightedPass, true);
  // unresolved blocking fails; resolved does not
  const blocking = [{ id: 'B1', severity: 'blocking', description: '关键结论无来源依据', resolved: false }];
  const evB = evaluateCase({ scores: scoresAll(4), weights: w, weightedThreshold: 4.0, blockingFindings: blocking });
  assert.equal(evB.pass, false);
  assert.equal(evB.unresolvedBlocking, 1);
  const evR = evaluateCase({ scores: scoresAll(4), weights: w, weightedThreshold: 4.0, blockingFindings: [{ ...blocking[0], resolved: true }] });
  assert.equal(evR.pass, true);
  // blocking severity only
  assert.equal(evaluateCase({ scores: scoresAll(4), weights: w, weightedThreshold: 4.0, blockingFindings: [{ id: 'M1', severity: 'major', description: 'x', resolved: false }] }).pass, true);
});

test('TEST-HARN-03 valid fixture passes: judge 4s, human blind sample 3 cases across 3 workflows, boilerplate fails → verdict pass', () => {
  const { result, verification } = assemble();
  assert.equal(result.verdict, 'pass', verification.failures.join(' | '));
  assert.equal(verification.ok, true, verification.failures.join(' | '));
  assert.equal(result.aggregate.caseCount, cases.cases.length);
  assert.equal(result.aggregate.passCount, cases.cases.length);
  assert.equal(result.aggregate.passRate, 1);
  assert.equal(result.aggregate.meanWeighted, 4);
  assert.equal(result.aggregate.humanSampleCount, 3);
  assert.ok(result.aggregate.humanSampleRate >= 0.30);
  assert.equal(result.aggregate.humanPassRate, 1);
  assert.equal(result.aggregate.minObservedDimension, 4);
  assert.equal(result.aggregate.unresolvedBlocking, 0);
  assert.equal(result.aggregate.modelHumanMeanAbsDiff, 0);
  assert.equal(result.aggregate.boilerplatePass, false);
  assert.equal(result.aggregate.boilerplateControlFailed, true);
  for (const c of result.caseResults) {
    assert.equal(c.effectiveSource, HUMAN_SAMPLE_CASES.includes(c.caseId) ? 'human' : 'model');
    assert.equal(c.pass, true);
    assert.ok(c.weightedAverage >= c.weightedThreshold);
    for (const d of DIMENSIONS) assert.equal(typeof c.effectiveScores[d], 'number');
  }
  assert.equal(result.reportAnnotations.smallSample, true);
  assert.equal(result.reportAnnotations.nonStatistical, true);
  assert.equal(result.reportAnnotations.proceduralThreshold, true);
  assert.ok(result.limitations.join(' ').includes('非统计证明'));
  assert.equal(result.baseline.status, 'not-frozen');
  for (const g of result.gates) assert.equal(g.pass, true, `gate ${g.id} failed`);
  // human sample stratified over 3 workflows
  assert.deepEqual([...verification.humanSample.workflows].sort(), ['faithful-reconstruct', 'general-refine', 'review-guide']);
  // human disagreement helpers
  const ag = humanModelAgreement({
    sampled: ['q-01-digest-faithful-md'], modelByCase: new Map([['q-01-digest-faithful-md', { scores: scoresAll(4) }]]),
    humanByCase: new Map([['q-01-digest-faithful-md', { scores: { ...scoresAll(4), accuracy: 2 } }]]), arbitration: [],
  });
  assert.equal(ag.disagreementCells.length, 1);
  assert.equal(ag.arbitrationRequired, 1);
  assert.ok(Math.abs(ag.meanAbsDiff - 2 / 7) < 1e-5, `meanAbsDiff=${ag.meanAbsDiff}`);
});

test('TEST-HARN-03 failures: low dimension, unresolved blocking, passRate, missing dims, missing human sample/signoff, templates', () => {
  // (a) non-human-sampled case has a dimension ≤2 → minObservedDimension gate fails
  {
    const docs = makeQualityDocs({ modelScores: { 'q-02-digest-synthesize-html': { accuracy: 2 } } });
    const { verification } = expectFail(docs, /minObservedDimension|maxDimension/, 'low dimension');
    const g = verification.gates.find((x) => x.id === 'minObservedDimension');
    assert.equal(g.pass, false);
    assert.equal(g.observed, 2);
  }
  // (b) unresolved blocking finding → case fails; unresolvedBlocking gate fails
  {
    const docs = makeQualityDocs({ extraModelFindings: { 'q-03-research-synthesize-md': [{ id: 'B1', severity: 'blocking', description: '关键结论无来源依据', resolved: false }] } });
    const { verification } = expectFail(docs, /unresolvedBlocking|blocking/, 'blocking');
    assert.equal(verification.aggregate.unresolvedBlocking, 1);
    assert.equal(verification.gates.find((x) => x.id === 'unresolvedBlocking').pass, false);
  }
  // (c) too few human samples (<30% / <3) → human:minCount
  {
    const docs = makeQualityDocs({ humanCaseIds: ['q-01-digest-faithful-md', 'q-06-review-handbook-synthesize-md'] });
    expectFail(docs, /human:minCount/, 'human sample too small');
  }
  // (d) human sample not stratified across 3 workflows
  {
    const docs = makeQualityDocs({ humanCaseIds: ['q-01-digest-faithful-md', 'q-02-digest-synthesize-html', 'q-03-research-synthesize-md'] });
    expectFail(docs, /human:stratify:/, 'not stratified');
  }
  // (e) missing score dimension for a case
  {
    const docs = baseDocs();
    delete docs.judgeDoc.results[0].scores.language;
    expectFail(docs, /judge:scores:q-01-digest-faithful-md/, 'missing dimension');
  }
  // (f) out-of-range / non-integer score
  {
    const docs = baseDocs();
    docs.judgeDoc.results[1].scores.accuracy = 6;
    expectFail(docs, /judge:scores:q-02-digest-synthesize-html/, 'score out of range');
  }
  // (g) missing human signoff
  {
    const docs = baseDocs();
    docs.humanDoc.signoff = { signedBy: '', signedAt: null, statement: '' };
    expectFail(docs, /human:signoff/, 'missing signoff');
  }
  // (h) no human samples at all
  {
    const docs = baseDocs();
    docs.humanDoc.samples = [];
    expectFail(docs, /human:minCount|human:stratify/, 'no human samples');
  }
  // (i) human reviewer blind flag false
  {
    const docs = baseDocs();
    docs.humanDoc.samples[0].blind = false;
    expectFail(docs, /human:sample:q-01-digest-faithful-md:blind/, 'not blind');
  }
  // (j) model producer / non-independent
  {
    const docs = baseDocs();
    docs.judgeDoc.judge.independent = false;
    expectFail(docs, /judge:independent/, 'judge not independent');
  }
  // (k) stale cases hash
  {
    const docs = baseDocs();
    const ctx = qualityCtx();
    const { result } = assembleQualityResult({ judgeDoc: docs.judgeDoc, humanDoc: docs.humanDoc, ctx, commit: 'test-commit', generatedAt: FIXED_ISO, root: ROOT });
    const v = verifyQualityResult({ ...result, casesSha256: '0'.repeat(64) }, ctx);
    assert.equal(v.ok, false);
    assert.ok(v.failures.some((f) => f.startsWith('casesSha256')));
  }
  // (l) missing artifact / judge evidence hash mismatch
  {
    const docs = baseDocs();
    docs.judgeDoc.artifacts['q-04-expand-brief-expand-md'] = undefined;
    expectFail(docs, /artifact:q-04-expand-brief-expand-md/, 'missing artifact');
  }
  {
    const docs = baseDocs();
    docs.judgeDoc.results[0].evidence.artifactSha256 = 'f'.repeat(64);
    expectFail(docs, /judge:evidence:q-01-digest-faithful-md/, 'evidence hash mismatch');
  }
  // (m) passRate below 0.80: 3 non-sampled cases weighted below their threshold (3s) → 7/10 pass
  {
    const docs = makeQualityDocs({ modelScores: { 'q-02-digest-synthesize-html': scoresAll(3), 'q-03-research-synthesize-md': scoresAll(3), 'q-04-expand-brief-expand-md': scoresAll(3) } });
    const { verification } = expectFail(docs, /passRate/, 'passRate');
    assert.equal(verification.aggregate.passRate, 0.7);
    assert.equal(verification.gates.find((x) => x.id === 'passRate').pass, false);
    assert.equal(verification.aggregate.minObservedDimension, 3, 'dimension floor is not the failing condition here');
  }
  // (n) meanWeighted below 3.8 while passRate ≥ 0.8: 2 non-sampled cases all 3s (failing), 8 cases 4s → mean 3.8? use 1 case 3s + threshold? digest 4.0 case all 4s... compute: 2 low cases weighted 3.0 → mean (8*4+2*3)/10 = 3.8 exactly passes mean; 3 low → 3.7 fails mean too. Covered above.
});

test('TEST-HARN-03 disagreements: gap >1 requires arbitration; arbitrary gap without arbitration fails; gaps within 1 pass; mean |diff| >0.5 requires calibration', () => {
  // model 3 vs human 5 on accuracy (gap 2); human is authoritative; q-01 weighted = 4.25 → passes
  const docsNoArb = makeQualityDocs({
    modelScores: { 'q-01-digest-faithful-md': { accuracy: 3 } },
    humanScores: { 'q-01-digest-faithful-md': { accuracy: 5 } },
  });
  expectFail(docsNoArb, /arbitration:q-01-digest-faithful-md:accuracy/, 'gap without arbitration');
  // with arbitration recorded → passes (mean abs diff = 2/21 ≈ 0.095 ≤ 0.5)
  const docsArb = makeQualityDocs({
    modelScores: { 'q-01-digest-faithful-md': { accuracy: 3 } },
    humanScores: { 'q-01-digest-faithful-md': { accuracy: 5 } },
    arbitration: [{ caseId: 'q-01-digest-faithful-md', dimension: 'accuracy', reason: '模型低估来源覆盖，人工核对后维持 5 分', resolvedBy: 'third-party-reviewer', resolvedAt: FIXED_ISO }],
  });
  const okArb = assemble(docsArb);
  assert.equal(okArb.result.verdict, 'pass', okArb.verification.failures.join(' | '));
  assert.equal(okArb.verification.ok, true);
  assert.equal(okArb.result.aggregate.arbitrationRequired, 0);
  assert.ok(okArb.result.aggregate.modelHumanMeanAbsDiff > 0 && okArb.result.aggregate.modelHumanMeanAbsDiff <= 0.5);
  assert.ok(okArb.result.caseResults.find((c) => c.caseId === 'q-01-digest-faithful-md').weightedAverage === 4.25);
  // arbitration entry lacking fields does not count
  const docsBadArb = makeQualityDocs({
    modelScores: { 'q-01-digest-faithful-md': { accuracy: 3 } },
    humanScores: { 'q-01-digest-faithful-md': { accuracy: 5 } },
    arbitration: [{ caseId: 'q-01-digest-faithful-md', dimension: 'accuracy', reason: 'x' }],
  });
  expectFail(docsBadArb, /arbitration:q-01-digest-faithful-md:accuracy/, 'incomplete arbitration');
  // gap exactly 1 (model 4 vs human 5) → no arbitration required, mean diff = 3/21 = 0.1428 ≤ 0.5 → passes
  const docsGap1 = makeQualityDocs({ humanScores: { 'q-01-digest-faithful-md': { lookup: 5 }, 'q-06-review-handbook-synthesize-md': { lookup: 5 }, 'q-09-ppt2book-faithful-md': { lookup: 5 } } });
  const okGap1 = assemble(docsGap1);
  assert.equal(okGap1.result.verdict, 'pass', okGap1.verification.failures.join(' | '));
  assert.equal(okGap1.result.aggregate.arbitrationRequired, 0);
  // mean |diff| > 0.5: human 5s vs model 4s on all three sampled cases → 1.0 → must not pass (calibration)
  const docsCal = makeQualityDocs({ humanScores: { 'q-01-digest-faithful-md': scoresAll(5), 'q-06-review-handbook-synthesize-md': scoresAll(5), 'q-09-ppt2book-faithful-md': scoresAll(5) } });
  const cal = expectFail(docsCal, /agreement:meanAbsDiff|modelHumanMeanAbsDiff/, 'calibration');
  assert.equal(cal.verification.gates.find((g) => g.id === 'modelHumanMeanAbsDiff').pass, false);
  assert.ok(cal.verification.aggregate.modelHumanMeanAbsDiff > 0.5);
});

test('TEST-HARN-03 boilerplate negative control: passing boilerplate fails the gate; artifact hash must match manifest; missing control fails', () => {
  // boilerplate all 4s + no blocking → passes rubric → gate must fail
  {
    const docs = makeQualityDocs({ boilerplateScores: scoresAll(4) });
    docs.judgeDoc.negControls.boilerplate.blockingFindings = [];
    const { result, verification } = expectFail(docs, /boilerplate/, 'boilerplate passes');
    assert.equal(result.aggregate.boilerplatePass, true);
    assert.equal(result.aggregate.boilerplateControlFailed, false);
  }
  // boilerplate low weighted but blocking resolved → still fails rubric → gate passes
  {
    const docs = makeQualityDocs({ boilerplateScores: { structure: 2, completeness: 2, accuracy: 1, language: 4, accessibility: 2, clarity: 3, lookup: 2 } });
    docs.judgeDoc.negControls.boilerplate.blockingFindings = [];
    const { result, verification } = assemble(docs);
    assert.equal(result.aggregate.boilerplateControlFailed, true);
    assert.equal(result.aggregate.boilerplatePass, false);
    assert.equal(verification.ok, true, verification.failures.join(' | '));
  }
  // artifact hash mismatch vs manifest
  {
    const docs = baseDocs();
    docs.judgeDoc.artifacts['neg-boilerplate'].artifactSha256 = 'a'.repeat(64);
    expectFail(docs, /negControls:boilerplate:manifestHash/, 'boilerplate hash mismatch');
  }
  // missing boilerplate control entirely
  {
    const docs = baseDocs();
    delete docs.judgeDoc.negControls;
    expectFail(docs, /boilerplate/, 'missing boilerplate');
  }
});

test('TEST-HARN-05 quality baseline: freeze only passing verified result; relative passRate/meanWeighted with 0.1 tolerance; no silent overwrite', () => {
  const { result } = assemble();
  const tmp = mkTmp('harn-quality-baseline-');
  try {
    const resultPath = path.join(tmp, 'quality.json');
    writeJson(resultPath, result);
    const basePath = path.join(tmp, 'quality.v0.2.0.json');
    const frozen = freezeQualityBaseline({ root: ROOT, resultPath, outPath: basePath });
    assert.equal(frozen.ok, true, frozen.message);
    const base = readJson(basePath);
    assert.equal(base.status, 'frozen');
    assert.equal(base.passRate, 1);
    assert.equal(base.meanWeighted, 4);
    assert.equal(base.tolerance.meanWeighted, 0.1);
    assert.equal(base.sourceResult.sha256, sha256File(resultPath));
    assert.ok(base.perDimension.structure === 4);
    assert.equal(base.signoff.signedBy, 'Test Maintainer');
    assert.ok(!('verdict' in base), 'baseline is metrics, not a fake quality result');
    // second freeze refuses without force
    const again = freezeQualityBaseline({ root: ROOT, resultPath, outPath: basePath });
    assert.equal(again.ok, false);
    assert.match(again.message, /already frozen/);
    // verify with frozen baseline → relative passed, baseline gates present
    const ctx = qualityCtx({ baseline: base });
    const v = verifyQualityResult(result, ctx);
    assert.equal(v.ok, true, v.failures.join(' | '));
    assert.equal(v.baselineCheck.status, 'passed');
    assert.ok(v.gates.some((g) => g.id === 'baseline:passRate' && g.pass === true));
    assert.ok(v.gates.some((g) => g.id === 'baseline:meanWeighted' && g.pass === true));
    // tolerance: baseline mean 4.1 → observed 4.0 must pass (>= 4.1 - 0.1); baseline 4.11 → fail
    const b41 = { ...base, meanWeighted: 4.1 };
    assert.equal(verifyQualityResult(result, qualityCtx({ baseline: b41 })).baselineCheck.status, 'passed');
    const b411 = { ...base, meanWeighted: 4.11 };
    const vFail = verifyQualityResult(result, qualityCtx({ baseline: b411 }));
    assert.equal(vFail.baselineCheck.status, 'regressed');
    assert.equal(vFail.ok, false);
    assert.ok(vFail.failures.some((f) => f.startsWith('baseline:') && f.includes('meanWeighted')));
    // passRate regression: baseline passRate 1.0, result passRate 0.9 → fail
    const docs9 = makeQualityDocs({ modelScores: { 'q-02-digest-synthesize-html': { accuracy: 2 } } });
    const { result: r9 } = assemble(docs9);
    assert.equal(r9.verdict, 'fail');
    const vPassRate = verifyQualityResult(r9, qualityCtx({ baseline: base }));
    assert.ok(vPassRate.failures.some((f) => f.includes('passRate') && f.startsWith('baseline')));
    // refuse to freeze a failing result
    const badPath = path.join(tmp, 'quality-bad.json');
    writeJson(badPath, r9);
    const refused = freezeQualityBaseline({ root: ROOT, resultPath: badPath, outPath: path.join(tmp, 'bad-baseline.json') });
    assert.equal(refused.ok, false);
    assert.equal(readIfExists(path.join(tmp, 'bad-baseline.json')), null);
    // refuse missing result / missing sign-off
    const noSign = clone(result); noSign.human.signoff = { signedBy: '', signedAt: null, statement: '' };
    const noSignPath = path.join(tmp, 'quality-nosign.json');
    writeJson(noSignPath, noSign);
    const refused2 = freezeQualityBaseline({ root: ROOT, resultPath: noSignPath, outPath: path.join(tmp, 'nosign-baseline.json') });
    assert.equal(refused2.ok, false);
    const missing = freezeQualityBaseline({ root: ROOT, resultPath: path.join(tmp, 'nope.json'), outPath: path.join(tmp, 'nope-baseline.json') });
    assert.equal(missing.ok, false);
  } finally { rmTmp(tmp); }
});

test('TEST-HARN-03 stored aggregate/verdict contradictions rejected; quality verify CLI accepts a valid result and rejects the template', () => {
  const { result } = assemble();
  // contradiction: verdict says fail while everything passes
  const v1 = verifyQualityResult({ ...result, verdict: 'fail' }, qualityCtx());
  assert.equal(v1.ok, false);
  assert.ok(v1.failures.some((f) => f.startsWith('verdict')));
  // contradiction: self-reported aggregate differs from engine recomputation
  const v2 = verifyQualityResult({ ...result, aggregate: { ...result.aggregate, meanWeighted: 4.9 } }, qualityCtx());
  assert.equal(v2.ok, false);
  assert.ok(v2.failures.some((f) => f.startsWith('aggregate:meanWeighted')));
  const v3 = verifyQualityResult({ ...result, aggregate: { ...result.aggregate, passRate: 0.9 } }, qualityCtx());
  assert.equal(v3.ok, false);
  assert.ok(v3.failures.some((f) => f.startsWith('aggregate:passRate')));
  // contradiction: stored caseResults weighted/pass mismatch
  const badCaseResults = clone(result.caseResults); badCaseResults[0].weightedAverage = 4.9;
  const v4 = verifyQualityResult({ ...result, caseResults: badCaseResults }, qualityCtx());
  assert.equal(v4.ok, false);
  assert.ok(v4.failures.some((f) => f.startsWith('caseResults:')));
  // self-reported weighted is corrected by the engine: wrong claimed weighted in result → rejected (not trusted)
  const badClaim = clone(result); badClaim.caseResults[0].weightedAverage = 3.0;
  assert.equal(verifyQualityResult(badClaim, qualityCtx()).ok, false);

  // CLI: valid result (temp, with frozen baseline) exits 0; template exits non-zero
  const tmp = mkTmp('harn-quality-cli-');
  try {
    const resultPath = path.join(tmp, 'quality.json');
    writeJson(resultPath, result);
    const basePath = path.join(tmp, 'quality.v0.2.0.json');
    const frozen = freezeQualityBaseline({ root: ROOT, resultPath, outPath: basePath });
    assert.equal(frozen.ok, true, frozen.message);
    const cli = path.join(ROOT, 'harness', 'quality', 'verify.mjs');
    const ok = spawnSync(process.execPath, [cli, '--result', resultPath, '--baseline', basePath], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(ok.status, 0, `verify CLI should exit 0:\n${ok.stdout}\n${ok.stderr}`);
    assert.match(ok.stdout, /verdict=pass/);
    const tmpl = spawnSync(process.execPath, [cli, '--result', path.join(ROOT, 'harness', 'quality', 'templates', 'quality-result.template.json')], { cwd: ROOT, encoding: 'utf8' });
    assert.notEqual(tmpl.status, 0, 'template must be rejected by verify CLI');
    assert.match(tmpl.stderr, /failures/);
  } finally { rmTmp(tmp); }
});
