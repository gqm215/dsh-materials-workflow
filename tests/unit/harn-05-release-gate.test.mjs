// TEST-HARN-04: release gate aggregation — full pass fixture exits 0 and writes release-gate.json;
// every injected missing/invalid evidence type makes the gate non-zero and points at the failing gate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runReleaseGate } from '../../scripts/release-gate.mjs';
import { runNlReplay } from '../../harness/nl/run.mjs';
import { assembleQualityResult } from '../../harness/quality/run.mjs';
import { ROOT, FIXED_ISO, buildReleaseFixture, makeQualityDocs, qualityCtx, readJson, readIfExists, clone, writeJson } from './harn-helpers.mjs';

let nlResultCache = null;
let qualityResultCache = null;
async function inputs() {
  if (!nlResultCache) {
    const { result } = await runNlReplay({ root: ROOT });
    nlResultCache = result;
  }
  if (!qualityResultCache) {
    const docs = makeQualityDocs();
    const { result } = assembleQualityResult({ judgeDoc: docs.judgeDoc, humanDoc: docs.humanDoc, ctx: qualityCtx(), commit: 'test-commit', generatedAt: FIXED_ISO, root: ROOT });
    assert.equal(result.verdict, 'pass');
    qualityResultCache = result;
  }
  return { nlResult: nlResultCache, qualityResult: qualityResultCache };
}

async function withFixture(opts, fn) {
  const { nlResult, qualityResult } = await inputs();
  const fixture = await buildReleaseFixture({ nlResult, qualityResult, ...opts });
  try {
    return await fn(fixture);
  } finally {
    fixture.cleanup();
  }
}

const gateOf = (doc, id) => doc.gates.find((g) => g.id === id);

test('TEST-HARN-04 full-pass fixture: all 13 gates pass, release-gate.json written, exit 0; replay evidence is labelled replay-synthetic and never live', async () => {
  await withFixture({}, async (fixture) => {
    const out = await runReleaseGate({ repo: ROOT, root: fixture.root, packJson: fixture.packJson, cli: fixture.cli });
    assert.equal(out.exitCode, 0, `gates failing: ${out.doc.gates.filter((g) => g.status !== 'pass').map((g) => `${g.id}: ${g.errors.join('; ')}`).join(' | ')}`);
    assert.equal(out.doc.status, 'pass');
    assert.equal(out.doc.counts.pass, 13);
    assert.equal(out.doc.counts.fail, 0);
    assert.equal(out.doc.counts.pending, 0);
    assert.deepEqual(out.doc.byStatus.pass.length, 13);
    for (const id of ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8', 'G9', 'G10', 'G11', 'G12', 'G13']) assert.equal(gateOf(out.doc, id)?.status, 'pass', `${id} should pass`);
    // file written
    const file = path.join(fixture.root, 'harness', 'results', 'v0.2.0', 'release-gate.json');
    assert.ok(fs.existsSync(file));
    const written = readJson(file);
    assert.equal(written.status, 'pass');
    assert.equal(written.exitCode, 0);
    assert.equal(written.kind, 'materials-workflow/release-gate');
    // G4 evidence class: replay-synthetic, not live
    const g4 = gateOf(out.doc, 'G4');
    assert.equal(g4.details.evidenceClass, 'replay-synthetic');
    assert.equal(g4.details.mode, 'replay');
    assert.equal(g4.details.liveModelRun, false);
    assert.notEqual(g4.details.liveModelEvidence, 'present');
    assert.equal(g4.details.notModelQualityEvidence, true);
    assert.equal(g4.details.freshReplayChecked, true);
    assert.equal(g4.details.baseline.status, 'frozen');
    assert.equal(g4.details.negativeControls.every((c) => c.failedAsExpected), true);
    // G3 summary copied as evidence; G1 definitions written
    const formal = readJson(path.join(fixture.root, 'harness', 'results', 'v0.2.0', 'formal.json'));
    assert.equal(formal.kind, 'materials-workflow/formal-evidence');
    assert.equal(formal.summary.ok, true);
    const defs = readJson(path.join(fixture.root, 'harness', 'results', 'v0.2.0', 'definitions.json'));
    assert.equal(defs.ok, true);
    assert.equal(defs.counts.presets >= 7, true);
    // G5 detail
    const g5 = gateOf(out.doc, 'G5');
    assert.equal(g5.details.aggregate.passRate, 1);
    assert.equal(g5.details.aggregate.humanSampleCount, 3);
    assert.equal(g5.details.baseline.status, 'frozen');
    assert.equal(g5.details.boilerplate.controlFailed, true);
    // G8 ran the CLI twice per sample (shallow + deep)
    assert.equal(gateOf(out.doc, 'G8').details.cliChecks.length, 1);
    assert.equal(gateOf(out.doc, 'G8').details.cliChecks[0].deepExit, 0);
  });
});

test('TEST-HARN-04 missing evidence → non-zero and specific gate fails/pends (tests, formal, quality, proof, record, baselines)', async () => {
  // 1. missing tests.json → G2 fail
  await withFixture({ freezeBaselines: false }, async (fixture) => {
    fs.rmSync(path.join(fixture.root, 'harness', 'results', 'v0.2.0', 'tests.json'));
    const out = await runReleaseGate({ repo: ROOT, root: fixture.root, packJson: fixture.packJson, cli: fixture.cli });
    assert.equal(out.exitCode, 1);
    assert.equal(out.doc.status, 'fail');
    assert.equal(gateOf(out.doc, 'G2').status, 'fail');
    assert.ok(gateOf(out.doc, 'G2').errors.some((e) => /missing test evidence/.test(e)));
    assert.equal(readJson(path.join(fixture.root, 'harness', 'results', 'v0.2.0', 'release-gate.json')).status, 'fail');
  });
  // 2. missing formal summary → G3 fail
  await withFixture({ freezeBaselines: false }, async (fixture) => {
    fs.rmSync(path.join(fixture.root, 'formal', 'out', 'summary.json'));
    const out = await runReleaseGate({ repo: ROOT, root: fixture.root, packJson: fixture.packJson, cli: fixture.cli });
    assert.equal(out.exitCode, 1);
    assert.equal(gateOf(out.doc, 'G3').status, 'fail');
    assert.ok(gateOf(out.doc, 'G3').errors.some((e) => /missing formal summary/.test(e)));
  });
  // 3. missing quality result → G5 fail
  await withFixture({ freezeBaselines: false }, async (fixture) => {
    fs.rmSync(path.join(fixture.root, 'harness', 'results', 'v0.2.0', 'quality.json'));
    const out = await runReleaseGate({ repo: ROOT, root: fixture.root, packJson: fixture.packJson, cli: fixture.cli });
    assert.equal(out.exitCode, 1);
    assert.equal(gateOf(out.doc, 'G5').status, 'fail');
    assert.ok(gateOf(out.doc, 'G5').errors.some((e) => /missing quality result/.test(e)));
  });
  // 4. missing proof samples → G8 fail; missing proof-samples + missing CLI both fail
  await withFixture({ freezeBaselines: false }, async (fixture) => {
    fs.rmSync(path.join(fixture.root, 'harness', 'results', 'v0.2.0', 'proof-samples.json'));
    const out = await runReleaseGate({ repo: ROOT, root: fixture.root, packJson: fixture.packJson, cli: fixture.cli });
    assert.equal(out.exitCode, 1);
    assert.equal(gateOf(out.doc, 'G8').status, 'fail');
    assert.ok(gateOf(out.doc, 'G8').errors.some((e) => /missing proof samples/.test(e)));
  });
  // 5. missing record g6 → pending (human record not fabricated), exit non-zero
  await withFixture({ freezeBaselines: false }, async (fixture) => {
    fs.rmSync(path.join(fixture.root, 'harness', 'results', 'v0.2.0', 'records', 'g6.json'));
    const out = await runReleaseGate({ repo: ROOT, root: fixture.root, packJson: fixture.packJson, cli: fixture.cli });
    assert.equal(out.exitCode, 1);
    assert.equal(gateOf(out.doc, 'G6').status, 'pending');
    assert.ok(out.doc.pendingHumanItems.some((p) => p.gate === 'G6'));
  });
  // 6. all evidence present but baselines not frozen → G4/G5 pending, never a fake pass
  await withFixture({ freezeBaselines: false }, async (fixture) => {
    const out = await runReleaseGate({ repo: ROOT, root: fixture.root, packJson: fixture.packJson, cli: fixture.cli });
    assert.equal(out.exitCode, 1);
    assert.equal(out.doc.status, 'fail');
    assert.equal(gateOf(out.doc, 'G4').status, 'pending');
    assert.equal(gateOf(out.doc, 'G5').status, 'pending');
    for (const id of ['G1', 'G2', 'G3', 'G6', 'G7', 'G8', 'G9', 'G10', 'G11', 'G12', 'G13']) assert.equal(gateOf(out.doc, id).status, 'pass', `${id} should pass in this fixture`);
    assert.equal(gateOf(out.doc, 'G4').details.freshReplayChecked, true);
    assert.ok(gateOf(out.doc, 'G4').errors.some((e) => /基线尚未冻结/.test(e)));
    assert.deepEqual(out.doc.byStatus.pending.sort(), ['G4', 'G5']);
  });
  // 7. stale NL result → G4 fail (fresh replay / recompute mismatch)
  await withFixture({ freezeBaselines: false }, async (fixture) => {
    const p = path.join(fixture.root, 'harness', 'results', 'v0.2.0', 'nl.json');
    const r = readJson(p); r.metrics.criticalFieldAccuracy = 0.5; writeJson(p, r);
    const out = await runReleaseGate({ repo: ROOT, root: fixture.root, packJson: fixture.packJson, cli: fixture.cli });
    assert.equal(out.exitCode, 1);
    assert.equal(gateOf(out.doc, 'G4').status, 'fail');
    assert.ok(gateOf(out.doc, 'G4').errors.some((e) => /criticalFieldAccuracy|fresh|recompute/.test(e)));
  });
  // 8. quality result with boilerplate passing → G5 fail
  await withFixture({ freezeBaselines: false }, async (fixture) => {
    const p = path.join(fixture.root, 'harness', 'results', 'v0.2.0', 'quality.json');
    const q = readJson(p);
    q.negControls.boilerplate.scores = { structure: 4, completeness: 4, accuracy: 4, language: 4, accessibility: 4, clarity: 4, lookup: 4 };
    q.negControls.boilerplate.blockingFindings = [];
    writeJson(p, q);
    const out = await runReleaseGate({ repo: ROOT, root: fixture.root, packJson: fixture.packJson, cli: fixture.cli });
    assert.equal(out.exitCode, 1);
    assert.equal(gateOf(out.doc, 'G5').status, 'fail');
    assert.ok(gateOf(out.doc, 'G5').errors.some((e) => /boilerplate/.test(e)));
  });
});

test('TEST-HARN-04 invalid evidence & environment injections → non-zero (stale tests, skipped real tools, bad pack, missing CLI, invalid record, --require-live, no evidence)', async () => {
  // stale tests head → G2 fail
  await withFixture({ freezeBaselines: false }, async (fixture) => {
    const p = path.join(fixture.root, 'harness', 'results', 'v0.2.0', 'tests.json');
    const t = readJson(p); t.head = '0'.repeat(40); writeJson(p, t);
    const out = await runReleaseGate({ repo: ROOT, root: fixture.root, packJson: fixture.packJson, cli: fixture.cli });
    assert.equal(out.exitCode, 1);
    assert.equal(gateOf(out.doc, 'G2').status, 'fail');
    assert.ok(gateOf(out.doc, 'G2').errors.some((e) => /stale/.test(e)));
  });
  // skipped real-tool tests → G2 fails and G6 fails via cross-check
  await withFixture({ freezeBaselines: false }, async (fixture) => {
    const p = path.join(fixture.root, 'harness', 'results', 'v0.2.0', 'tests.json');
    const t = readJson(p); t.realToolSkipped = ['TEST-WF-04 faithful-reconstruct real xelatex PDF']; t.skipped = ['TEST-WF-04 real xelatex PDF']; t.skippedCount = 1; t.totals.skipped = 1; writeJson(p, t);
    const out = await runReleaseGate({ repo: ROOT, root: fixture.root, packJson: fixture.packJson, cli: fixture.cli });
    assert.equal(out.exitCode, 1);
    assert.equal(gateOf(out.doc, 'G2').status, 'fail');
    assert.ok(gateOf(out.doc, 'G2').errors.some((e) => /real-tool tests skipped/.test(e)));
    assert.equal(gateOf(out.doc, 'G6').status, 'fail');
  });
  // pack contains forbidden/harness/docs-adr files or misses required files → G10 fail
  await withFixture({ freezeBaselines: false }, async (fixture) => {
    writeJson(fixture.packJson, [{ files: [{ path: 'package.json' }, { path: 'index.js' }, { path: 'docs/adr/0005-x.md' }, { path: 'harness/nl/corpus.v1.jsonl' }, { path: 'engine.js' }] }]);
    const out = await runReleaseGate({ repo: ROOT, root: fixture.root, packJson: fixture.packJson, cli: fixture.cli });
    assert.equal(out.exitCode, 1);
    assert.equal(gateOf(out.doc, 'G10').status, 'fail');
    const errs = gateOf(out.doc, 'G10').errors.join('\n');
    assert.match(errs, /unexpected files in package/);
    assert.match(errs, /required package content missing/);
  });
  // evidence CLI unavailable → G8 fail
  await withFixture({ freezeBaselines: false }, async (fixture) => {
    const out = await runReleaseGate({ repo: ROOT, root: fixture.root, packJson: fixture.packJson, cli: path.join(fixture.root, 'does-not-exist-cli.mjs') });
    assert.equal(out.exitCode, 1);
    assert.equal(gateOf(out.doc, 'G8').status, 'fail');
    assert.ok(gateOf(out.doc, 'G8').errors.some((e) => /evidence CLI unavailable/.test(e)));
  });
  // record present but claiming skipped real tools → G6 fail (not pending)
  await withFixture({ freezeBaselines: false }, async (fixture) => {
    const p = path.join(fixture.root, 'harness', 'results', 'v0.2.0', 'records', 'g6.json');
    const r = readJson(p); r.realTools = { skipped: 1, passed: 11 }; writeJson(p, r);
    const out = await runReleaseGate({ repo: ROOT, root: fixture.root, packJson: fixture.packJson, cli: fixture.cli });
    assert.equal(out.exitCode, 1);
    assert.equal(gateOf(out.doc, 'G6').status, 'fail');
    assert.ok(gateOf(out.doc, 'G6').errors.some((e) => /realTools\.skipped=1/.test(e)));
  });
  // --require-live rejects replay-synthetic evidence
  await withFixture({}, async (fixture) => {
    const out = await runReleaseGate({ repo: ROOT, root: fixture.root, packJson: fixture.packJson, cli: fixture.cli, requireLive: true });
    assert.equal(out.exitCode, 1);
    assert.equal(gateOf(out.doc, 'G4').status, 'fail');
    assert.ok(gateOf(out.doc, 'G4').errors.some((e) => /require-live/.test(e)));
  });
  // completely empty evidence root → every gate fails or pends; nothing is fabricated as pass
  {
    const { mkTmp, rmTmp } = await import('./harn-helpers.mjs');
    const empty = mkTmp('harn-gate-empty-');
    try {
      const out = await runReleaseGate({ repo: ROOT, root: empty, cli: path.join(empty, 'no-cli.mjs') });
      assert.equal(out.exitCode, 1);
      assert.equal(out.doc.status, 'fail');
      // G1 validates the real built-in definitions from the repo and G10 packs
      // the real repo (whitelist incl. cordis.patch.yml), so both pass even
      // with an empty evidence root; every evidence-dependent gate must fail or
      // pend (nothing fabricated).
      assert.deepEqual(out.doc.byStatus.pass, ['G1', 'G10'], `unexpected passing gates on empty evidence: ${out.doc.byStatus.pass.join(',')}`);
      assert.ok(out.doc.counts.fail + out.doc.counts.pending === 11);
      assert.equal(readIfExists(path.join(empty, 'harness', 'results', 'v0.2.0', 'release-gate.json'))?.status, 'fail');
    } finally {
      rmTmp(empty);
    }
  }
});

test('TEST-HARN-04 gate never writes a passing release-gate.json for failing evidence; formal negative-control validation catches bad TLC counts', async () => {
  // TLC summary with a negative control that exited 0 → G3 fail
  await withFixture({ freezeBaselines: false }, async (fixture) => {
    const p = path.join(fixture.root, 'formal', 'out', 'summary.json');
    const s = readJson(p);
    s.negative[0].exitCode = 0;
    s.negative[0].status = 'passed';
    writeJson(p, s);
    const out = await runReleaseGate({ repo: ROOT, root: fixture.root, packJson: fixture.packJson, cli: fixture.cli });
    assert.equal(out.exitCode, 1);
    assert.equal(gateOf(out.doc, 'G3').status, 'fail');
    assert.equal(readJson(path.join(fixture.root, 'harness', 'results', 'v0.2.0', 'release-gate.json')).status, 'fail');
  });
  // TLC summary with non-zero-exit negative missing violated invariant → G3 fail
  await withFixture({ freezeBaselines: false }, async (fixture) => {
    const p = path.join(fixture.root, 'formal', 'out', 'summary.json');
    const s = readJson(p);
    s.negative[1].violatedInvariant = null;
    writeJson(p, s);
    const out = await runReleaseGate({ repo: ROOT, root: fixture.root, packJson: fixture.packJson, cli: fixture.cli });
    assert.equal(out.exitCode, 1);
    assert.equal(gateOf(out.doc, 'G3').status, 'fail');
    assert.ok(gateOf(out.doc, 'G3').errors.some((e) => /violatedInvariant/.test(e)));
  });
});
