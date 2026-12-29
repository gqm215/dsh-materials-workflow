// TEST-CMD-04: --set types (integer/boolean/enum/list), invalid values, duplicate
// keys, --set=... form, parameters & target mappings (§5.2).
import test from 'node:test';
import assert from 'node:assert/strict';

import { parseCommandLine, tryParseCommandLine } from '../../src/requirement/flags.js';
import { makeWs, cleanup, loadDefs, makeDefs } from './nl-helpers.mjs';

let ws;
let defs;

const demoPreset = {
  id: 'demo',
  title: '演示预设',
  description: '参数类型测试预设',
  workflow: 'wf',
  commands: ['demo'],
  modes: ['faithful', 'synthesize'],
  formats: ['md'],
  defaults: {
    mode: 'faithful',
    operations: ['understand'],
    deliverable: { format: 'md', structure: ['A'] },
    sources: { dirs: ['sources'] },
    acceptance: ['ok'],
  },
  parameters: {
    count: { type: 'integer', min: 1, max: 10, default: 5, description: '次数' },
    enabled: { type: 'boolean', default: false, description: '开关' },
    level: { type: 'enum', values: ['low', 'high'], default: 'low', description: '级别' },
    tags: { type: 'list', itemType: 'string', min: 1, description: '标签' },
    labels: { type: 'list', itemType: 'string', min: 0, default: [], description: '可空标签' },
    scores: { type: 'list', itemType: 'integer', description: '分数' },
  },
  template: { name: 'demo' },
};

let demoDefs;

test.before(async () => {
  ws = makeWs();
  defs = await loadDefs(ws);
  demoDefs = makeDefs({ preset: demoPreset });
});
test.after(() => cleanup(ws));

const parseDemo = (raw) => parseCommandLine(raw, { command: 'demo', defs: demoDefs });
const errDemo = (raw) => {
  const r = tryParseCommandLine(raw, { command: 'demo', defs: demoDefs });
  assert.equal(r.ok, false, `expected error for ${raw}`);
  return r.error;
};
const errReal = (command, raw) => {
  const r = tryParseCommandLine(raw, { command, defs });
  assert.equal(r.ok, false, `expected error for ${raw}`);
  return r.error;
};

test('TEST-CMD-04: --set integer/boolean/enum/list types and bounds', () => {
  const p = parseDemo(' --set count=3 --set enabled=true --set level=high --set tags=a,b --set scores=1,2');
  assert.equal(p.set.count, 3);
  assert.equal(typeof p.set.count, 'number');
  assert.equal(p.set.enabled, true);
  assert.equal(p.set.level, 'high');
  assert.deepEqual(p.set.tags, ['a', 'b']);
  assert.deepEqual(p.set.scores, [1, 2]);
  assert.equal(p.fields['parameters.count'], 3);
  assert.equal(p.fields['parameters.enabled'], true);
  assert.equal(p.fields['parameters.level'], 'high');
  assert.deepEqual(p.fields['parameters.tags'], ['a', 'b']);
  assert.deepEqual(p.fields['parameters.scores'], [1, 2]);
  for (const key of ['count', 'enabled', 'level', 'tags', 'scores']) {
    assert.deepEqual(p.provenance[`parameters.${key}`], { source: 'flag', detail: `--set ${key}` });
  }

  // --set=k=v inline form and mixed forms
  const inline = parseCommandLine(' --set=count=4 --set=level=low --set tags=x\\,y', { command: 'demo', defs: demoDefs });
  assert.equal(inline.set.count, 4);
  assert.equal(inline.set.level, 'low');
  assert.deepEqual(inline.set.tags, ['x,y']);
  assert.equal(inline.set.count, 4);

  // min/max bounds
  assert.equal(errDemo(' --set count=0').code, 'INVALID_SET_VALUE');
  assert.equal(errDemo(' --set count=11').code, 'INVALID_SET_VALUE');
  assert.equal(errDemo(' --set count=abc').code, 'INVALID_SET_VALUE');
  assert.equal(errDemo(' --set count=1.5').code, 'INVALID_SET_VALUE');
  assert.equal(errDemo(' --set count=-1').code, 'INVALID_SET_VALUE');
  assert.equal(errDemo(' --set enabled=yes').code, 'INVALID_SET_VALUE');
  assert.equal(errDemo(' --set enabled=1').code, 'INVALID_SET_VALUE');
  assert.equal(errDemo(' --set level=mid').code, 'INVALID_SET_VALUE');
  assert.equal(errDemo(' --set tags=').code, 'INVALID_SET_VALUE');
  assert.equal(errDemo(' --set tags=""').code, 'INVALID_SET_VALUE');
  assert.equal(errDemo(' --set tags=a,').code, 'EMPTY_LIST_ITEM');
  assert.equal(errDemo(' --set scores=1,x').code, 'INVALID_SET_VALUE');
  assert.equal(errDemo(' --set scores=1.5').code, 'INVALID_SET_VALUE');

  // min=0 list: explicit empty string is allowed
  const emptyLabels = parseDemo(' --set labels=""');
  assert.deepEqual(emptyLabels.set.labels, []);
  assert.deepEqual(emptyLabels.fields['parameters.labels'], []);
});

test('TEST-CMD-04: --set key syntax, duplicate keys, missing values, --set=... form errors', () => {
  assert.equal(errDemo(' --set').code, 'FLAG_VALUE_MISSING');
  assert.equal(errDemo(' --set count').code, 'INVALID_SET_VALUE');
  assert.equal(errDemo(' --set =3').code, 'INVALID_SET_VALUE');
  assert.equal(errDemo(' --set 1count=3').code, 'INVALID_SET_VALUE');
  assert.equal(errDemo(' --set count=').code, 'INVALID_SET_VALUE');
  assert.equal(errDemo(' --set count= ').code, 'INVALID_SET_VALUE');
  assert.equal(errDemo(' --set count=3 --set count=4').code, 'DUPLICATE_SET_KEY');
  assert.equal(errDemo(' --set=count=3 --set count=4').code, 'DUPLICATE_SET_KEY');
  assert.equal(errDemo(' --set count=3 --set level=high --set count=5').details.key, 'count');
  // --set flag itself is not a duplicate as long as keys differ
  const multi = parseDemo(' --set count=1 --set level=high --set enabled=false');
  assert.equal(multi.set.count, 1);
  assert.equal(multi.set.level, 'high');
  assert.equal(multi.set.enabled, false);
  // unknown key lists allowed keys (reserved + preset-declared)
  const unk = errDemo(' --set nope=1');
  assert.equal(unk.code, 'UNKNOWN_SET_KEY');
  assert.ok(unk.details.allowed.includes('count'));
  assert.ok(unk.details.allowed.includes('reqId'));
});

test('TEST-CMD-04: real presets — parameters vs target mappings', () => {
  // open-book: toc→structure, questionTypes→parameters.questionTypes, workDir etc→directories.*
  const ob = parseCommandLine(
    ' --set questionTypes=choice,fill --set toc=第一章,第二章 --set workDir=work --set deliverablesDir=out/deliverables --set evidenceDir=out/evidence --set depth=deep --set granularity=detailed',
    { command: 'open-book', defs },
  );
  assert.deepEqual(ob.fields['parameters.questionTypes'], ['choice', 'fill']);
  assert.deepEqual(ob.provenance['parameters.questionTypes'], { source: 'flag', detail: '--set questionTypes' });
  assert.equal(ob.fields['parameters.toc'], undefined);
  assert.deepEqual(ob.fields['deliverable.structure'], ['第一章', '第二章']);
  assert.equal(ob.provenance['deliverable.structure'].source, 'flag');
  assert.equal(ob.provenance['deliverable.structure'].detail, '--set toc');
  assert.equal(ob.fields['directories.work'], 'work');
  assert.equal(ob.fields['directories.deliverables'], 'out/deliverables');
  assert.equal(ob.fields['directories.evidence'], 'out/evidence');
  assert.deepEqual(ob.provenance['directories.work'], { source: 'flag', detail: '--set workDir' });
  assert.deepEqual(ob.provenance['directories.deliverables'], { source: 'flag', detail: '--set deliverablesDir' });
  assert.deepEqual(ob.provenance['directories.evidence'], { source: 'flag', detail: '--set evidenceDir' });
  assert.equal(ob.fields.depth, 'deep');
  assert.equal(ob.fields.granularity, 'detailed');

  // invalid enum / empty list for questionTypes
  assert.equal(errReal('open-book', ' --set questionTypes=essay').code, 'INVALID_SET_VALUE');
  assert.equal(errReal('open-book', ' --set questionTypes=choice,nope').code, 'INVALID_SET_VALUE');
  assert.equal(errReal('open-book', ' --set questionTypes=""').code, 'INVALID_SET_VALUE');
  assert.equal(errReal('open-book', ' --set questionTypes=choice,').code, 'EMPTY_LIST_ITEM');

  // workDir pattern rejects absolute/traversal
  assert.equal(errReal('open-book', ' --set workDir=/abs').code, 'INVALID_SET_VALUE');
  assert.equal(errReal('open-book', ' --set workDir=../escape').code, 'INVALID_SET_VALUE');

  // citationPolicy target on custom-template; externalLinks stays a parameter
  const ct = parseCommandLine(' --set citationPolicy=none --set externalLinks=allow', { command: 'general-refine', defs });
  assert.equal(ct.fields['deliverable.citationPolicy'], 'none');
  assert.deepEqual(ct.provenance['deliverable.citationPolicy'], { source: 'flag', detail: '--set citationPolicy' });
  assert.equal(ct.fields['parameters.externalLinks'], 'allow');
  assert.deepEqual(ct.provenance['parameters.externalLinks'], { source: 'flag', detail: '--set externalLinks' });
  assert.equal(errReal('general-refine', ' --set citationPolicy=maybe').code, 'INVALID_SET_VALUE');

  // imageMode → parameters.imageMode on ppt2book; default stays preset-sourced in intake
  const ppt = parseCommandLine(' --set imageMode=redraw', { command: 'ppt2book', defs });
  assert.equal(ppt.fields['parameters.imageMode'], 'redraw');
  assert.equal(ppt.provenance['parameters.imageMode'].detail, '--set imageMode');
  assert.equal(errReal('ppt2book', ' --set imageMode=sketch').code, 'INVALID_SET_VALUE');
  // preset that does not declare a parameter cannot receive it
  assert.equal(errReal('ppt2book', ' --set citationPolicy=none').code, 'UNKNOWN_SET_KEY');
  assert.equal(errReal('digest-card', ' --set questionTypes=choice').code, 'UNKNOWN_SET_KEY');
});

test('TEST-CMD-04: reserved-key boundaries and parameter name validation', () => {
  // reqId / template are reserved even when a preset declares other parameters
  assert.equal(errDemo(' --set reqId=Bad').code, 'INVALID_SET_VALUE');
  assert.equal(errDemo(' --set template=bad/name').code, 'INVALID_SET_VALUE');
  assert.equal(errDemo(' --set reqId=ab').code, 'INVALID_SET_VALUE');
  const ok = parseDemo(' --set reqId=valid-id-01 --set template=my-template_1.0');
  assert.equal(ok.id, 'valid-id-01');
  assert.equal(ok.fields['template.name'], 'my-template_1.0');
  // reserved keys never land in parameters
  assert.equal(ok.fields['parameters.reqId'], undefined);
  assert.equal(ok.fields['parameters.template'], undefined);
  // preset params without spec validation when no preset definition is available:
  // reserved keys are still validated
  const noDefs = parseCommandLine(' --set reqId=my-run-02 --set template=tpl', { command: 'demo' });
  assert.equal(noDefs.id, 'my-run-02');
  assert.equal(noDefs.fields['template.name'], 'tpl');
});
