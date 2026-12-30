// TEST-HARN-01: NL corpus size/schema/uniqueness/held-out split/reproducible hash/real-sample mechanism.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, sha256Text, sha256File, readJson, readIfExists } from './harn-helpers.mjs';

const NL = path.join(ROOT, 'harness', 'nl');
const PRESETS = ['digest-card', 'research-report', 'expand-brief', 'custom-template', 'review-handbook', 'open-book', 'ppt2book'];
const SLOTS = ['mode', 'operations', 'format', 'structure', 'sources', 'acceptance'];
const CORPUS = path.join(NL, 'corpus.v1.jsonl');
const HELDOUT = path.join(NL, 'heldout.v1.jsonl');
const PROBES = path.join(NL, 'must-not-start.v1.jsonl');

function readJsonl(file) {
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l));
}

test('TEST-HARN-01 corpus: ≥120 items, balanced, every preset ≥6, Chinese, schema/gold complete', () => {
  const items = readJsonl(CORPUS);
  const manifest = readJson(path.join(NL, 'manifest.json'));
  assert.ok(items.length >= 120, `corpus items=${items.length} < 120`);
  const ask = items.filter((i) => i.expected.shouldAsk === true);
  const complete = items.filter((i) => i.expected.shouldAsk !== true);
  assert.ok(ask.length >= 60, `shouldAsk=${ask.length} < 60`);
  assert.ok(complete.length >= 60, `complete=${complete.length} < 60`);
  assert.equal(ask.length + complete.length, items.length);
  for (const p of PRESETS) {
    const n = items.filter((i) => i.preset === p).length;
    assert.ok(n >= 6, `preset ${p} only ${n} items (<6)`);
  }
  // unique ids, sequential pattern, synthetic labels
  const ids = new Set(items.map((i) => i.id));
  assert.equal(ids.size, items.length, 'duplicate corpus ids');
  for (const it of items) {
    assert.match(it.id, /^nl-\d{4}$/);
    assert.equal(it.source, 'synthetic-seed-v1');
    assert.equal(it.synthetic, true);
    assert.equal(typeof it.utterance, 'string');
    // pure-NL items and command items with a natural-language prompt must have an utterance;
    // pure-flags command items legitimately have no NL prompt.
    if (it.path === 'nl' || it.utterance !== '') assert.ok(it.utterance.length > 0, `${it.id} empty utterance`);
    if (it.path === 'nl') assert.ok(it.utterance.length > 0, `${it.id} NL item without utterance`);
    assert.ok(['dev', 'heldout'].includes(it.split), `${it.id} bad split`);
    // Chinese utterances present (allow some English/mixed): at least 80% contain CJK.
    // checked in aggregate below.
    // expected schema
    const e = it.expected;
    assert.equal(typeof e.shouldAsk, 'boolean', `${it.id} expected.shouldAsk`);
    assert.ok(Array.isArray(e.askFields), `${it.id} askFields must be array`);
    assert.ok(['started', 'needs_input', 'preview', 'error'].includes(e.expectedDecision), `${it.id} expectedDecision`);
    assert.ok(e.critical && typeof e.critical === 'object', `${it.id} critical missing`);
    for (const s of SLOTS) assert.ok(s in e.critical, `${it.id} critical.${s} missing`);
    if (e.shouldAsk) {
      assert.ok(e.askFields.length > 0, `${it.id} shouldAsk without askFields`);
      for (const f of e.askFields) {
        if (f === 'preset') continue;
        assert.equal(e.critical[f], null, `${it.id} askField ${f} must have gold ABSENT(null)`);
      }
      for (const s of SLOTS) {
        if (e.critical[s] === null) assert.ok(e.askFields.includes(s), `${it.id} null slot ${s} not in askFields`);
      }
    } else {
      assert.equal(e.askFields.length, 0, `${it.id} complete item should have empty askFields`);
      for (const s of SLOTS) assert.notEqual(e.critical[s], null, `${it.id} complete item has null gold ${s}`);
    }
  }
  const withUtterance = items.filter((i) => i.utterance !== '');
  const cjk = withUtterance.filter((i) => /[\u4e00-\u9fff]/.test(i.utterance)).length;
  assert.ok(withUtterance.length >= 90, `items with utterance=${withUtterance.length} < 90`);
  assert.ok(cjk / withUtterance.length >= 0.8, `Chinese utterance ratio ${cjk}/${withUtterance.length} < 80%`);
  // coverage of adversarial / path / parameter types
  const adversarial = new Set(items.map((i) => i.adversarial).filter(Boolean));
  for (const kind of ['negation', 'multi-value', 'wrong-value-true-quote', 'preset-not-mentioned']) assert.ok(adversarial.has(kind), `missing adversarial kind ${kind}`);
  assert.ok(items.some((i) => i.path === 'command'), 'no command-path items');
  assert.ok(items.some((i) => i.path === 'nl'), 'no pure-NL items');
  assert.ok(items.some((i) => i.rawInput && i.rawInput.includes('--set')), 'no --set parameter items');
  assert.ok(items.some((i) => i.rawInput && i.rawInput.includes('--set reqId=')), 'no --set reqId item');
  // manifest counts agree
  assert.equal(manifest.counts.total, items.length);
  assert.equal(manifest.counts.shouldAsk, ask.length);
  assert.equal(manifest.counts.complete, complete.length);
  assert.equal(manifest.synthetic, true);
  assert.deepEqual(manifest.counts.perPreset, Object.fromEntries(PRESETS.map((p) => [p, items.filter((i) => i.preset === p).length])));
  assert.ok(manifest.labeler.length > 0);
  assert.ok(manifest.tuningRisk.length > 0);
});

test('TEST-HARN-01 held-out split: ≥40 items, ≥20 each class, separate file, ≥30% of corpus, not used for tuning', () => {
  const items = readJsonl(CORPUS);
  const heldout = readJsonl(HELDOUT);
  const manifest = readJson(path.join(NL, 'manifest.json'));
  assert.ok(heldout.length >= 40, `heldout=${heldout.length} < 40`);
  const ask = heldout.filter((i) => i.expected.shouldAsk === true);
  const complete = heldout.filter((i) => i.expected.shouldAsk !== true);
  assert.ok(ask.length >= 20, `heldout shouldAsk=${ask.length} < 20`);
  assert.ok(complete.length >= 20, `heldout complete=${complete.length} < 20`);
  assert.ok(heldout.length / items.length >= 0.30, `heldout ratio ${heldout.length}/${items.length} < 30%`);
  assert.deepEqual(heldout.map((i) => i.id), items.filter((i) => i.split === 'heldout').map((i) => i.id), 'heldout file must equal corpus split=heldout subset');
  for (const it of heldout) assert.equal(it.split, 'heldout');
  // same preset coverage across held-out (>=2 each) so held-out is not concentrated in one preset
  for (const p of PRESETS) {
    const n = heldout.filter((i) => i.preset === p).length;
    assert.ok(n >= 2, `heldout preset ${p} only ${n}`);
  }
  assert.equal(manifest.split.heldout.count, heldout.length);
  assert.equal(manifest.split.heldoutNotUsedForTuning, true);
  assert.ok(/held-out 不参与|held-out 未用于/.test(manifest.tuningRisk));
  assert.equal(manifest.files['heldout.v1.jsonl'].sha256, sha256Text(fs.readFileSync(HELDOUT, 'utf8')));
  assert.equal(manifest.files['heldout.v1.jsonl'].items, heldout.length);
});

test('TEST-HARN-01 reproducible seed: fixed blueprint → identical hashes; checked-in files match fresh generation', async () => {
  const { computeArtifacts, generate } = await import('../../harness/nl/seed.mjs');
  const a = await computeArtifacts();
  const b = await computeArtifacts();
  assert.equal(sha256Text(a.corpusJsonl), sha256Text(b.corpusJsonl), 'corpus generation not deterministic');
  assert.equal(sha256Text(a.heldoutJsonl), sha256Text(b.heldoutJsonl));
  assert.equal(sha256Text(a.probesJsonl), sha256Text(b.probesJsonl));
  assert.equal(a.manifest.files['corpus.v1.jsonl'].sha256, sha256Text(a.corpusJsonl));
  assert.equal(a.candidateManifest.snapshotSha256, b.candidateManifest.snapshotSha256);
  assert.equal(a.promptSha256, b.promptSha256);
  // checked-in corpus/heldout/probes/prompt/candidates match the seed exactly
  assert.equal(fs.readFileSync(CORPUS, 'utf8'), a.corpusJsonl, 'corpus.v1.jsonl is stale — run node harness/nl/seed.mjs');
  assert.equal(fs.readFileSync(HELDOUT, 'utf8'), a.heldoutJsonl, 'heldout.v1.jsonl stale');
  assert.equal(fs.readFileSync(PROBES, 'utf8'), a.probesJsonl, 'must-not-start.v1.jsonl stale');
  const promptFile = path.join(NL, 'extract-prompt.v1.md');
  assert.equal(sha256File(promptFile), a.promptSha256, 'extract-prompt.v1.md hash mismatch');
  const onDiskManifest = readJson(path.join(NL, 'manifest.json'));
  assert.equal(onDiskManifest.generatorSha256, a.manifest.generatorSha256);
  assert.equal(onDiskManifest.prompt.sha256, a.promptSha256);
  // candidate snapshot files: count, hashes, manifest snapshot hash
  const candDir = path.join(NL, 'candidates', 'corpus.v1', 'replay-synthetic-v1');
  const candManifest = readJson(path.join(NL, 'candidates', 'corpus.v1', 'replay-synthetic-v1.manifest.json'));
  const files = fs.readdirSync(candDir).filter((f) => f.endsWith('.json'));
  assert.equal(files.length, a.corpus.length, 'candidate snapshot count != corpus items');
  assert.equal(candManifest.itemCount, a.corpus.length);
  assert.equal(candManifest.source, 'synthetic-replay');
  assert.equal(candManifest.synthetic, true);
  for (const it of a.corpus) {
    const f = path.join(candDir, `${it.id}.json`);
    assert.ok(fs.existsSync(f), `missing candidate ${it.id}`);
    assert.equal(sha256File(f), candManifest.files[it.id], `candidate manifest hash mismatch for ${it.id}`);
    const doc = readJson(f);
    assert.equal(doc.itemId, it.id);
    assert.equal(doc.synthetic, true);
    assert.equal(doc.source, 'synthetic-replay');
    assert.equal(doc.prompt.sha256, a.promptSha256);
    if (it.path === 'command') assert.equal(doc.candidate, null);
    else assert.ok(doc.candidate && doc.candidate.preset === it.preset, `${it.id} candidate preset mismatch`);
  }
  const snapshotInput = Object.fromEntries(Object.entries(candManifest.files).sort(([x], [y]) => x.localeCompare(y)));
  assert.equal(candManifest.snapshotSha256, sha256Text(`${JSON.stringify(snapshotInput, null, 2)}\n`));
  // generate --check must be clean (no pending diffs), and must not rewrite when clean
  const r = await generate({ check: true, log: () => {} });
  assert.equal(r.ok, true, `checked-in corpus out of date: ${r.diffs.join(', ')}`);
});

test('TEST-HARN-01 must-not-start probes + real-sample follow-up mechanism + template not a result', () => {
  const probes = readJsonl(PROBES);
  assert.ok(probes.length >= 6, `probes=${probes.length}`);
  for (const p of probes) {
    assert.equal(p.expected.invalidStart, true, `${p.id} must set invalidStart`);
    assert.equal(p.expected.shouldAsk, false, `${p.id} probes are not ask items`);
    assert.ok(['preview', 'error'].includes(p.expected.expectedDecision), `${p.id} probe expectedDecision`);
  }
  // every probe expects either no --yes preview or an invalid-flag error
  assert.ok(probes.some((p) => p.expected.expectedDecision === 'preview'), 'missing no---yes preview probes');
  assert.ok(probes.some((p) => p.expected.expectedDecision === 'error'), 'missing invalid-flag probes');
  const manifest = readJson(path.join(NL, 'manifest.json'));
  assert.equal(manifest.files['must-not-start.v1.jsonl'].sha256, sha256Text(fs.readFileSync(PROBES, 'utf8')));
  assert.equal(manifest.counts.mustNotStartProbes, probes.length);

  // real-sample follow-up mechanism (schema/README/template; no real samples claimed)
  const realReadme = path.join(NL, 'real', 'README.md');
  const realTemplate = path.join(NL, 'real', 'corpus.v2.real.template.jsonl');
  assert.ok(fs.existsSync(realReadme), 'harness/nl/real/README.md missing');
  assert.ok(fs.existsSync(realTemplate), 'harness/nl/real/corpus.v2.real.template.jsonl missing');
  const body = fs.readFileSync(realReadme, 'utf8');
  for (const kw of ['授权', '匿名化', '标注者', '仲裁', 'held-out', 'v2']) assert.ok(body.includes(kw), `real README missing ${kw}`);
  const templateLines = fs.readFileSync(realTemplate, 'utf8').split(/\r?\n/).filter((l) => l.trim());
  assert.ok(templateLines.length >= 1);
  for (const line of templateLines) {
    const t = JSON.parse(line);
    assert.equal(t.source, 'real');
    assert.ok('consent' in t && 'anonymized' in t && 'annotator' in t, 'real sample template requires consent/anonymized/annotator');
    assert.equal(t._template, true, 'template rows must be marked _template:true (not real samples)');
  }
  // the live candidate contract example is a template, not a real recording
  const liveExample = readIfExists(path.join(NL, 'candidates', 'live', 'EXAMPLE.json'));
  assert.ok(liveExample, 'candidates/live/EXAMPLE.json missing');
  assert.equal(liveExample._template, true);
  assert.ok(fs.existsSync(path.join(NL, 'candidates', 'live', 'README.md')), 'candidates/live/README.md missing');
});
