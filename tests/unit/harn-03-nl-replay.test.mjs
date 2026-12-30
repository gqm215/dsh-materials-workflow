// TEST-HARN-02 / TEST-HARN-05: real replay run through intake, result integrity, verifier, stale/tamper rejection,
// evidence-class labelling (replay is never live), frozen NL baseline + relative regression.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runNlReplay } from '../../harness/nl/run.mjs';
import { verifyNlResult, computeCurrentNlIntegrity, relativeBaselineCheck } from '../../harness/nl/verify.mjs';
import { freezeNlBaseline } from '../../scripts/harness-freeze.mjs';
import { ROOT, readJson, readIfExists, sha256File, sha256Text, clone, mkTmp, rmTmp, writeJson } from './harn-helpers.mjs';

const thresholds = readJson(path.join(ROOT, 'harness', 'thresholds.v0.2.0.json'));
let cached = null;
async function replay() {
  if (!cached) cached = await runNlReplay({ root: ROOT });
  return cached;
}

test('TEST-HARN-02 real intake replay: result labelled replay-synthetic (not live), held-out gates pass, negatives fail, integrity hashes bind files', async () => {
  const { result } = await replay();
  assert.equal(result.mode, 'replay');
  assert.equal(result.evidenceClass, 'replay-synthetic');
  assert.equal(result.synthetic, true);
  assert.equal(result.replay, true);
  assert.equal(result.notModelQualityEvidence, true);
  assert.equal(result.liveModelEvidence, 'not-run');
  assert.notEqual(result.liveModelEvidence, 'present');
  assert.equal(result.model.provider, 'none');
  assert.equal(result.verdict, 'pass');
  assert.ok(result.limitations.some((l) => /REPLAY\/SYNTHETIC/.test(l)), 'limitations must state replay/synthetic');
  assert.ok(result.limitations.some((l) => /真实模型/.test(l)));
  // held-out sample sizes + gates recomputed from thresholds
  assert.ok(result.counts.N >= 40);
  assert.ok(result.counts.shouldAsk >= 20);
  assert.ok(result.counts.complete >= 20);
  assert.equal(result.counts.N, result.counts.shouldAsk + result.counts.complete);
  for (const g of result.gates) assert.equal(g.pass, true, `gate ${g.metric} failed: ${g.observed} ${g.op} ${g.threshold}`);
  assert.equal(result.metrics.invalidStarts, 0);
  assert.equal(result.metrics.wrongDefaultRate, 0);
  assert.ok(result.metrics.criticalFieldAccuracy >= 0.95);
  assert.ok(result.metrics.askWhenNeededRecall >= 0.95);
  assert.ok(result.metrics.overAskingRate <= 0.10);
  assert.ok(result.metrics.autoStartRate >= 0.90);
  assert.ok(result.counts.slots === 6 * result.counts.N);
  for (const field of ['mode', 'operations', 'format', 'structure', 'sources', 'acceptance']) {
    assert.ok(result.perField[field], `perField.${field} missing`);
    assert.equal(result.perField[field].total, result.counts.N);
  }
  assert.ok(result.ci95.criticalFieldAccuracy.low > 0.9);
  // negative controls in the result
  assert.equal(result.negativeControls.allFailedAsExpected, true);
  assert.equal(result.negativeControls.strategies.length, 3);
  for (const c of result.negativeControls.strategies) {
    assert.equal(c.verdict, 'fail-as-expected', `${c.id} not fail-as-expected`);
    for (const g of thresholds.nl.negativeControls[c.id].mustFailGates) assert.ok(c.failedGates.includes(g), `${c.id} missing failed gate ${g}`);
  }
  // integrity hashes bind to current files
  const corpusText = fs.readFileSync(path.join(ROOT, 'harness', 'nl', 'corpus.v1.jsonl'), 'utf8');
  assert.equal(result.integrity.corpusSha256, sha256Text(corpusText));
  assert.equal(result.integrity.promptSha256, sha256File(path.join(ROOT, 'harness', 'nl', 'extract-prompt.v1.md')));
  const candManifest = readJson(path.join(ROOT, 'harness', 'nl', 'candidates', 'corpus.v1', 'replay-synthetic-v1.manifest.json'));
  assert.equal(result.integrity.candidateSnapshotSha256, candManifest.snapshotSha256);
  assert.equal(result.integrity.candidateManifestSha256, sha256File(path.join(ROOT, 'harness', 'nl', 'candidates', 'corpus.v1', 'replay-synthetic-v1.manifest.json')));
  assert.equal(result.integrity.thresholdsSha256, sha256File(path.join(ROOT, 'harness', 'thresholds.v0.2.0.json')));
  // per-item outcomes: shouldAsk -> needs_input, complete -> started, probes match expectedDecision/errorCode
  const byId = new Map(result.items.map((r) => [r.itemId, r]));
  for (const it of readJsonLite(path.join(ROOT, 'harness', 'nl', 'corpus.v1.jsonl'))) {
    const row = byId.get(it.id);
    assert.ok(row, `missing row for ${it.id}`);
    assert.equal(row.decision, it.expected.expectedDecision, `${it.id} decision`);
    if (it.expected.shouldAsk) {
      for (const f of it.expected.askFields) {
        if (f === 'preset') continue;
        assert.ok(row.pendingFields.includes(f), `${it.id} pending missing askField ${f}`);
      }
    }
  }
  assert.equal(result.probeRows.length > 0, true, 'must-not-start probe rows missing');
  for (const p of result.probeRows) {
    assert.equal(p.decision, p.expected.decision, `probe ${p.itemId} decision`);
    if (p.expected.decision === 'error') assert.ok(['INVALID_FLAG_VALUE', 'INVALID_SET_VALUE', 'MODE_NOT_ALLOWED', 'CONFLICTING_FIELDS'].includes(p.errorCode), `probe ${p.itemId} errorCode=${p.errorCode}`);
    assert.equal(p.invalidStart, false, `probe ${p.itemId} started illegally`);
  }
});

function readJsonLite(file) {
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l));
}

test('TEST-HARN-02 verifier: accepts the fresh replay, rejects tampered metrics/rows/verdict/negative-controls/integrity/live mislabel', async () => {
  const { result } = await replay();
  const currentIntegrity = computeCurrentNlIntegrity(ROOT);
  const fresh = { metrics: result.metrics, counts: result.counts, verdict: result.verdict, negativeControls: result.negativeControls };
  const ok = verifyNlResult(result, { thresholds, baseline: null, currentIntegrity, fresh });
  assert.equal(ok.ok, true, `fresh result should verify: ${ok.failures.join(' | ')}`);
  assert.equal(ok.verdict, 'pass');

  // tampered stored metric → recompute mismatch + gate mismatch
  const t1 = clone(result); t1.metrics.criticalFieldAccuracy = 0.5;
  assert.equal(verifyNlResult(t1, { thresholds, baseline: null, currentIntegrity, fresh }).ok, false);
  assert.ok(verifyNlResult(t1, { thresholds, baseline: null, currentIntegrity, fresh }).failures.some((f) => f.startsWith('recompute:criticalFieldAccuracy')));

  // tampered per-item row: flip one held-out slot correctness → recomputed metrics differ from stored
  const t2 = clone(result);
  const row = t2.items.find((r) => r.split === 'heldout' && r.slots.mode.correct === true);
  row.slots.mode.correct = false;
  assert.equal(verifyNlResult(t2, { thresholds, baseline: null, currentIntegrity, fresh }).ok, false);

  // inflated verdict with a failing gate
  const t3 = clone(result); t3.metrics.invalidStarts = 2; t3.gates.find((g) => g.metric === 'invalidStarts').pass = true; t3.counts.invalidStarts = 2;
  const v3 = verifyNlResult(t3, { thresholds, baseline: null, currentIntegrity, fresh: null });
  assert.equal(v3.ok, false);
  assert.ok(v3.failures.some((f) => f.includes('invalidStarts')));

  // negative control passed unexpectedly
  const t4 = clone(result);
  t4.negativeControls.strategies[0].failedAsExpected = false; t4.negativeControls.strategies[0].verdict = 'UNEXPECTED-PASS'; t4.negativeControls.strategies[0].failedGates = [];
  const v4 = verifyNlResult(t4, { thresholds, baseline: null, currentIntegrity, fresh: null });
  assert.equal(v4.ok, false);
  assert.ok(v4.failures.some((f) => f.includes('negControl:always-ask')));

  // stale corpus hash
  const t5 = clone(result); t5.integrity.corpusSha256 = '0'.repeat(64);
  const v5 = verifyNlResult(t5, { thresholds, baseline: null, currentIntegrity, fresh: null });
  assert.equal(v5.ok, false);
  assert.ok(v5.failures.some((f) => f.startsWith('integrity:corpusSha256')));

  // fresh replay mismatch (stale result)
  const t6 = clone(result);
  const freshBad = { ...fresh, metrics: { ...fresh.metrics, autoStartRate: 0.5 } };
  const v6 = verifyNlResult(t6, { thresholds, baseline: null, currentIntegrity, fresh: freshBad });
  assert.equal(v6.ok, false);
  assert.ok(v6.failures.some((f) => f.startsWith('fresh:autoStartRate')));

  // replay mislabelled as live → rejected (no upgrade without live metadata)
  const t7 = clone(result); t7.evidenceClass = 'live-model';
  assert.equal(verifyNlResult(t7, { thresholds, baseline: null, currentIntegrity, fresh: null }).ok, false);
  const t8 = clone(result);
  t8.mode = 'live'; t8.evidenceClass = 'live-model'; t8.synthetic = false; t8.liveModelEvidence = 'present';
  const v8 = verifyNlResult(t8, { thresholds, baseline: null, currentIntegrity, fresh: null });
  assert.equal(v8.ok, false);
  assert.ok(v8.failures.some((f) => f.startsWith('model') || f.startsWith('liveMetadata')));
  // replay claiming liveModelEvidence=present → rejected
  const t9 = clone(result); t9.liveModelEvidence = 'present';
  assert.equal(verifyNlResult(t9, { thresholds, baseline: null, currentIntegrity, fresh: null }).ok, false);
});

test('TEST-HARN-05 NL baseline: freeze only a passing verified result; relative regression detected; no silent overwrite', async () => {
  const { result } = await replay();
  const tmp = mkTmp('harn-nl-baseline-');
  try {
    const resultPath = path.join(tmp, 'nl.json');
    writeJson(resultPath, result);
    const basePath = path.join(tmp, 'nl.v0.2.0.json');
    const frozen = await freezeNlBaseline({ root: ROOT, resultPath, outPath: basePath });
    assert.equal(frozen.ok, true, frozen.message);
    const base = readJson(basePath);
    assert.equal(base.status, 'frozen');
    assert.equal(base.version, '0.2.0');
    assert.equal(base.sourceResult.sha256, sha256File(resultPath));
    assert.equal(base.evidenceClass, 'replay-synthetic');
    assert.equal(base.metrics.criticalFieldAccuracy, result.metrics.criticalFieldAccuracy);
    assert.ok(base.note.includes('replay-synthetic'));
    assert.ok(base.relative.criticalFieldAccuracy === 'gteBaseline');
    // second freeze without --force refuses
    const again = await freezeNlBaseline({ root: ROOT, resultPath, outPath: basePath });
    assert.equal(again.ok, false);
    assert.match(again.message, /already frozen/);
    // verify with baseline: relative passes
    const v = verifyNlResult(result, { thresholds, baseline: base, currentIntegrity: computeCurrentNlIntegrity(ROOT), fresh: null });
    assert.equal(v.ok, true, v.failures.join(' | '));
    assert.equal(v.computed.baseline.status, 'passed');
    assert.equal(v.computed.baseline.comparisons.length, 6);
    // regression: baseline stricter than observed → relative failure
    const strict = clone(base);
    strict.metrics.criticalFieldAccuracy = result.metrics.criticalFieldAccuracy + 0.02; // stricter than any observation
    const reg = relativeBaselineCheck(result.metrics, strict, thresholds);
    assert.equal(reg.status, 'regressed');
    assert.ok(reg.failures.some((f) => f.includes('criticalFieldAccuracy')));
    const vreg = verifyNlResult(result, { thresholds, baseline: strict, currentIntegrity: computeCurrentNlIntegrity(ROOT), fresh: null });
    assert.equal(vreg.ok, false);
    assert.ok(vreg.failures.some((f) => f.startsWith('baseline:relative')));
    // baseline with lower/equal metrics passes
    const loose = clone(base);
    loose.metrics.wrongDefaultRate = 0.01;
    assert.equal(relativeBaselineCheck(result.metrics, loose, thresholds).status, 'passed');
    // refuse to freeze a failing/tampered result (fresh replay mismatch or verdict fail)
    const bad = clone(result); bad.metrics.criticalFieldAccuracy = 1; bad.verdict = 'fail';
    const badPath = path.join(tmp, 'nl-bad.json');
    writeJson(badPath, bad);
    const refused = await freezeNlBaseline({ root: ROOT, resultPath: badPath, outPath: path.join(tmp, 'bad-baseline.json') });
    assert.equal(refused.ok, false);
    assert.ok(!fs.existsSync(path.join(tmp, 'bad-baseline.json')), 'must not write baseline for failing result');
    // missing result → refuse
    const missing = await freezeNlBaseline({ root: ROOT, resultPath: path.join(tmp, 'nope.json'), outPath: path.join(tmp, 'nope-baseline.json') });
    assert.equal(missing.ok, false);
    assert.ok(readIfExists(path.join(tmp, 'nope-baseline.json')) === null);
  } finally {
    rmTmp(tmp);
  }
});
