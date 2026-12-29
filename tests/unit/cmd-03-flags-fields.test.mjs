// TEST-CMD-03: flag ↔ requirement field mapping, ops normalization/duplicates,
// --accept → A1..An, --structure vs --set toc, preset-disallowed mode/format,
// reserved --set keys and unknown --set keys (§5.2).
import test from 'node:test';
import assert from 'node:assert/strict';

import { parseCommandLine, tryParseCommandLine } from '../../src/requirement/flags.js';
import { makeWs, cleanup, loadDefs, makeDefs } from './nl-helpers.mjs';

let ws;
let defs;

test.before(async () => {
  ws = makeWs();
  defs = await loadDefs(ws);
});
test.after(() => cleanup(ws));

const err = (command, raw, d = defs) => {
  const r = tryParseCommandLine(raw, { command, defs: d });
  assert.equal(r.ok, false, `expected error for ${raw}`);
  return r.error;
};

test('TEST-CMD-03: --ops normalized to workflow order; duplicates and unavailable/mode-incompatible ops rejected', () => {
  const p = parseCommandLine(' --ops refine,understand', { command: 'ppt2book', defs });
  assert.deepEqual(p.flags.operations, ['understand', 'refine']);
  assert.deepEqual(p.fields.operations, ['understand', 'refine']);
  assert.equal(p.provenance.operations.detail, '--ops');

  const dup = err('ppt2book', ' --ops understand,understand');
  assert.equal(dup.code, 'DUP_OPERATION');
  assert.equal(dup.details.operator, 'understand');

  // digest is not in the faithful-reconstruct available operators
  const notAvail = err('ppt2book', ' --ops digest');
  assert.equal(notAvail.code, 'OPERATION_NOT_ALLOWED');
  assert.deepEqual(notAvail.details.allowed, ['understand', 'organize', 'induce', 'refine']);

  // expand operator only allowed in mode=expand (digest-card mode faithful)
  const expandOp = err('digest-card', ' --ops understand,expand');
  assert.equal(expandOp.code, 'OPERATION_NOT_ALLOWED');
  assert.equal(expandOp.details.operator, 'expand');

  const unknown = err('digest-card', ' --ops understand,fly');
  assert.equal(unknown.code, 'INVALID_FLAG_VALUE');
  assert.ok(unknown.details.allowed.includes('understand'));
});

test('TEST-CMD-03: --accept builds A1..An with verify=deliverable', () => {
  const p = parseCommandLine(' --accept 覆盖要点,来源可查,无内部标记', { command: 'digest-card', defs });
  assert.deepEqual(p.flags.acceptance, [
    { id: 'A1', text: '覆盖要点', verify: 'deliverable' },
    { id: 'A2', text: '来源可查', verify: 'deliverable' },
    { id: 'A3', text: '无内部标记', verify: 'deliverable' },
  ]);
  assert.deepEqual(p.fields.acceptance, p.flags.acceptance);
  assert.equal(p.provenance.acceptance.detail, '--accept');
  assert.equal(p.set.acceptance, undefined);
});

test('TEST-CMD-03: --structure and --set toc conflict when different, agree when equal', () => {
  const conflict = err('open-book', ' --structure 第一章,第二章 --set toc=第二章,第一章');
  assert.equal(conflict.code, 'CONFLICTING_FIELDS');
  assert.equal(conflict.details.field, 'deliverable.structure');

  const same = parseCommandLine(' --structure 第一章,第二章 --set toc=第一章,第二章', { command: 'open-book', defs });
  assert.deepEqual(same.fields['deliverable.structure'], ['第一章', '第二章']);
  assert.equal(same.provenance['deliverable.structure'].detail, '--structure');
  assert.equal(same.provenance['deliverable.structureSource'].source, 'flag');

  const tocOnly = parseCommandLine(' --set toc=第一章,第二章', { command: 'open-book', defs });
  assert.deepEqual(tocOnly.fields['deliverable.structure'], ['第一章', '第二章']);
  assert.equal(tocOnly.provenance['deliverable.structure'].source, 'flag');
  assert.equal(tocOnly.provenance['deliverable.structure'].detail, '--set toc');
  assert.equal(tocOnly.fields['deliverable.structureSource'], 'explicit');
  assert.equal(tocOnly.fields['parameters.toc'], undefined, 'toc maps to deliverable.structure, not parameters');
});

test('TEST-CMD-03: preset-disallowed mode/format → error listing legal values', () => {
  const mode1 = err('ppt2book', ' --mode synthesize');
  assert.equal(mode1.code, 'MODE_NOT_ALLOWED');
  assert.deepEqual(mode1.details.allowed, ['faithful']);

  const mode2 = err('digest-card', ' --mode expand');
  assert.equal(mode2.code, 'MODE_NOT_ALLOWED');
  assert.deepEqual(mode2.details.allowed, ['faithful', 'synthesize']);

  const mode3 = err('ppt2book', ' --mode loose');
  assert.equal(mode3.code, 'INVALID_FLAG_VALUE');
  assert.deepEqual(mode3.details.allowed, ['faithful']);

  const fmt = err('digest-card', ' --format pdf');
  assert.equal(fmt.code, 'INVALID_FLAG_VALUE');
  assert.deepEqual(fmt.details.allowed, ['md', 'docx', 'html']);
  assert.match(fmt.message, /md \| docx \| html/);

  const fmt2 = err('digest-card', ' --format txt');
  assert.equal(fmt2.code, 'INVALID_FLAG_VALUE');

  // mode allowed by preset but ops default may become incompatible → ops must be provided explicitly
  const okMode = parseCommandLine(' --mode synthesize --ops understand,digest', { command: 'digest-card', defs });
  assert.equal(okMode.flags.mode, 'synthesize');
  assert.deepEqual(okMode.fields.operations, ['understand', 'digest']);
});

test('TEST-CMD-03: --set reserved keys reqId/template and unknown keys', () => {
  const p = parseCommandLine(' --set reqId=my-digest-001 --set template=my-tpl --set depth=deep --set granularity=brief', { command: 'digest-card', defs });
  assert.equal(p.id, 'my-digest-001');
  assert.equal(p.fields.id, 'my-digest-001');
  assert.deepEqual(p.provenance.id, { source: 'flag', detail: '--set reqId' });
  assert.equal(p.fields['template.name'], 'my-tpl');
  assert.equal(p.provenance['template.name'].detail, '--set template');
  assert.equal(p.fields.depth, 'deep');
  assert.equal(p.fields.granularity, 'brief');
  assert.deepEqual(p.provenance.depth, { source: 'flag', detail: '--set depth' });
  assert.equal(p.provenance.granularity.detail, '--set granularity');
  assert.equal(p.set.reqId, 'my-digest-001');
  assert.equal(p.set.template, 'my-tpl');

  const unknown = err('digest-card', ' --set foo=bar');
  assert.equal(unknown.code, 'UNKNOWN_SET_KEY');
  assert.deepEqual(unknown.details.allowed, ['reqId', 'template', 'depth', 'granularity']);
  assert.match(unknown.message, /reqId, template, depth, granularity/);

  const badReqId = err('digest-card', ' --set reqId=Bad_ID');
  assert.equal(badReqId.code, 'INVALID_SET_VALUE');
  assert.equal(badReqId.details.key, 'reqId');

  const badTpl = err('digest-card', ' --set template=../escape');
  assert.equal(badTpl.code, 'INVALID_SET_VALUE');
  assert.equal(badTpl.details.key, 'template');

  // unknown --set key without a preset definition for the parameter
  const demoPreset = {
    id: 'demo',
    title: '演示',
    description: '演示预设',
    workflow: 'wf',
    commands: ['demo'],
    modes: ['faithful'],
    formats: ['md'],
    defaults: { mode: 'faithful', operations: ['understand'], deliverable: { format: 'md', structure: ['A'] }, sources: { dirs: ['sources'] }, acceptance: ['ok'] },
    parameters: {},
    template: { name: 'demo' },
  };
  const demoDefs = makeDefs({ preset: demoPreset });
  const noDepth = err('demo', ' --set depth=deep', demoDefs);
  assert.equal(noDepth.code, 'UNKNOWN_SET_KEY');
  assert.deepEqual(noDepth.details.allowed, ['reqId', 'template']);

  // depth/granularity are universal optional params only when declared by the preset
  const okCustom = parseCommandLine(' --set depth=standard --set granularity=standard', { command: 'digest-card', defs });
  assert.equal(okCustom.fields.depth, 'standard');
  assert.equal(okCustom.fields.granularity, 'standard');
});

test('TEST-CMD-03: flag provenance details and mapping for all formal flags', () => {
  const p = parseCommandLine(
    ' --mode faithful --ops understand,organize --format md --structure 一,二 --sources sources --accept 甲,乙 --audience 本科生 --language zh-CN --min-chars 1200',
    { command: 'digest-card', defs },
  );
  assert.equal(p.provenance.mode.detail, '--mode');
  assert.equal(p.provenance.operations.detail, '--ops');
  assert.equal(p.provenance['deliverable.format'].detail, '--format');
  assert.equal(p.provenance['deliverable.structure'].detail, '--structure');
  assert.equal(p.provenance['sources.dirs'].detail, '--sources');
  assert.equal(p.provenance.acceptance.detail, '--accept');
  assert.equal(p.provenance.audience.detail, '--audience');
  assert.equal(p.provenance.language.detail, '--language');
  assert.equal(p.provenance['deliverable.minChars'].detail, '--min-chars');
  for (const [field, prov] of Object.entries(p.provenance)) {
    assert.equal(prov.source, 'flag', `${field} should be flag-sourced`);
  }
  assert.equal(p.fields.audience, '本科生');
  assert.equal(p.fields.language, 'zh-CN');
  assert.equal(p.fields['deliverable.minChars'], 1200);
});
