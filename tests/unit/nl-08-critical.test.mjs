// TEST-NL-08: critical-field coverage — omitting any of mode/operations/format/
// structure/sources/acceptance yields its own question; custom-template has no
// mode/ops/structure/acceptance defaults → asks instead of defaulting;
// non-critical audience/language/minChars come from preset/default and are shown.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  makeWs,
  cleanup,
  loadDefs,
  runNl,
  runCmd,
  pendingFieldSet,
  pendingFor,
  makeDefs,
  BARE_PRESET,
  FULL_BARE,
} from './nl-helpers.mjs';

let ws;
let defs;
let bareDefs;

test.before(async () => {
  ws = makeWs();
  defs = await loadDefs(ws);
  bareDefs = makeDefs({ preset: BARE_PRESET });
});
test.after(() => cleanup(ws));

const FIELD_PATH = {
  mode: 'mode',
  operations: 'operations',
  format: 'deliverable.format',
  structure: 'deliverable.structure',
  sources: 'sources.dirs',
  acceptance: 'acceptance',
};

test('TEST-NL-08: each of the six critical fields omitted → exactly its own pending question (no default fills it)', async () => {
  for (const key of Object.keys(FIELD_PATH)) {
    const path = FIELD_PATH[key];
    const candidate = { ...FULL_BARE.candidate };
    const provenance = { ...FULL_BARE.provenance };
    delete candidate[key];
    delete provenance[key];
    const res = await runNl(ws, bareDefs, { utterance: FULL_BARE.utterance, candidate, provenance });
    assert.equal(res.status, 'needs_input', `omitting ${key} must not start`);
    const fields = pendingFieldSet(res);
    assert.deepEqual([...fields], [path], `omitting ${key} should ask exactly ${path}`);
    const q = pendingFor(res, path);
    assert.ok(q, `pending question for ${path}`);
    assert.equal(q.reason, 'missing');
    assert.equal(q.required, true);
    assert.match(q.question, /[\u4e00-\u9fff]/);
    assert.equal(res.fields[path], undefined, `${path} must not be defaulted`);
    assert.equal(res.requirement, null);
    assert.equal(res.canStart, false);
    // only the omitted field is asked; every other critical field resolves
    if (key === 'mode') assert.ok(Array.isArray(q.options) && q.options.length >= 1);
    if (key === 'operations') assert.ok(Array.isArray(q.options) && q.options.includes('understand'));
    if (key === 'format') assert.ok(Array.isArray(q.options) && q.options.includes('md'));
  }
});

test('TEST-NL-08: custom-template has NO defaults for mode/ops/structure/acceptance → asks instead of defaulting', async () => {
  const res = await runNl(ws, defs, {
    utterance: '用 custom-template 把 sources 里的资料做成成品',
    candidate: { preset: 'custom-template' },
    provenance: {},
  });
  assert.equal(res.status, 'needs_input');
  const fields = pendingFieldSet(res);
  for (const f of ['mode', 'operations', 'deliverable.structure', 'acceptance']) {
    assert.ok(fields.has(f), `${f} must be asked (no preset default)`);
    assert.equal(pendingFor(res, f).reason, 'missing');
    assert.equal(res.fields[f], undefined, `${f} must stay unresolved`);
    assert.equal(res.provenance[f], undefined);
  }
  // format and sources do have preset defaults → not asked
  assert.equal(fields.has('deliverable.format'), false);
  assert.equal(fields.has('sources.dirs'), false);
  assert.equal(res.fields['deliverable.format'], 'md');
  assert.deepEqual(res.fields['sources.dirs'], ['sources']);
  assert.equal(res.provenance['deliverable.format'].source, 'preset');
  assert.equal(res.provenance['sources.dirs'].source, 'preset');
});

test('TEST-NL-08: non-critical audience/language/minChars come from preset/default and are displayed on the card', async () => {
  const res = await runCmd(ws, defs, {
    command: 'general-refine',
    rawInput: ' --yes --mode faithful --ops understand,organize --format md --structure 第一部分 --accept 覆盖核心结论 --sources sources',
  });
  assert.equal(res.status, 'started');
  const req = res.requirement;
  assert.equal(req.audience, '');
  assert.equal(req.language, 'zh-CN');
  assert.equal(req.depth, 'standard');
  assert.equal(req.granularity, 'standard');
  assert.equal(req.deliverable.minChars, 800);
  assert.equal(req.deliverable.minBytes, 512);
  assert.equal(req.deliverable.citationPolicy, 'references');
  assert.equal(req.provenance.audience.source, 'preset');
  assert.equal(req.provenance.audience.detail, 'custom-template');
  assert.equal(req.provenance.language.source, 'preset');
  assert.equal(req.provenance['deliverable.minChars'].source, 'preset');
  assert.equal(req.provenance['deliverable.minBytes'].source, 'preset');
  assert.equal(req.provenance.depth.source, 'preset');
  assert.equal(req.provenance.granularity.source, 'preset');
  assert.equal(req.provenance['deliverable.citationPolicy'].source, 'preset');
  // defaults are shown, not hidden
  const md = res.requirementCard.markdown;
  assert.ok(md.includes('受众'));
  assert.ok(md.includes('（空：通用读者）'));
  assert.ok(md.includes('zh-CN'));
  assert.ok(md.includes('800'));
  assert.ok(md.includes('512'));
  assert.ok(md.includes('references'));
  assert.ok(md.includes('预设'));
  const assumptionText = res.assumptions.map((a) => a.text).join('\n');
  assert.ok(assumptionText.includes('受众'));
  assert.ok(assumptionText.includes('zh-CN'));
  assert.ok(assumptionText.includes('800'));

  // explicit flags/--set override the preset defaults for non-critical fields and are flag-sourced
  const overridden = await runCmd(ws, defs, {
    command: 'general-refine',
    rawInput:
      ' --yes --mode faithful --ops understand,organize --format md --structure 第一部分 --accept 覆盖核心结论 --sources sources --audience 本科生 --language en --min-chars 1200 --set depth=deep --set granularity=detailed',
  });
  assert.equal(overridden.status, 'started');
  const r2 = overridden.requirement;
  assert.equal(r2.audience, '本科生');
  assert.equal(r2.language, 'en');
  assert.equal(r2.deliverable.minChars, 1200);
  assert.equal(r2.depth, 'deep');
  assert.equal(r2.granularity, 'detailed');
  assert.equal(r2.provenance.audience.source, 'flag');
  assert.equal(r2.provenance.language.source, 'flag');
  assert.equal(r2.provenance['deliverable.minChars'].source, 'flag');
  assert.equal(r2.provenance['deliverable.minChars'].detail, '--min-chars');
  assert.equal(r2.provenance.depth.source, 'flag');
  assert.equal(r2.provenance.granularity.source, 'flag');
});
