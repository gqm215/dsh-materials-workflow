// Requirement schema contract (§3.2, §4.1, §9.7): strict validation /
// normalization, provenance coverage & critical-source rules, unknown-field
// policy (write strict / read ignore / x-* kept), deliverable.file rules,
// slide-outline rules, mode×operations, directory exclusivity, defaults.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  validateRequirement,
  normalizeRequirement,
  deliverableFileProblem,
  defaultDeliverableFile,
  validateProvenanceEntry,
} from '../../src/schema/requirement.js';
import { makeWs, cleanup, loadDefs, FIXED_ISO } from './nl-helpers.mjs';

let ws;
let defs;

test.before(async () => {
  ws = makeWs();
  defs = await loadDefs(ws);
});
test.after(() => cleanup(ws));

/** Minimal valid requirement relying on structural defaults where allowed. */
function minimalRaw(overrides = {}) {
  return {
    schemaVersion: 2,
    kind: 'materials-workflow/requirement',
    id: 'req-abc-01',
    title: '测试需求',
    workflow: 'general-refine',
    preset: 'custom-template',
    mode: 'faithful',
    operations: ['organize', 'understand'],
    sources: { dirs: ['sources'] },
    deliverable: { format: 'md', structure: ['第一部分'] },
    acceptance: [{ id: 'A1', text: '覆盖核心结论' }],
    provenance: {
      title: { source: 'preset' },
      mode: { source: 'flag', detail: '--mode' },
      operations: { source: 'flag', detail: '--ops' },
      'sources.dirs': { source: 'preset' },
      'deliverable.format': { source: 'preset' },
      'deliverable.structure': { source: 'preset' },
      acceptance: { source: 'preset' },
    },
    createdAt: FIXED_ISO,
    updatedAt: FIXED_ISO,
    ...overrides,
  };
}

function diagCodes(res) {
  return res.diagnostics.map((d) => d.code);
}

test('schema: minimal requirement normalizes with structural defaults + default provenance; operations re-ordered; acceptance verify defaulted', () => {
  const res = validateRequirement(minimalRaw());
  assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
  const v = res.value;
  assert.equal(v.schemaVersion, 2);
  assert.equal(v.kind, 'materials-workflow/requirement');
  assert.equal(v.id, 'req-abc-01');
  assert.deepEqual(v.operations, ['understand', 'organize'], 'operations normalized to catalog/workflow order');
  assert.equal(v.deliverable.file, 'deliverable.md');
  assert.equal(v.deliverable.structureSource, 'explicit');
  assert.equal(v.deliverable.format, 'md');
  assert.deepEqual(v.acceptance, [{ id: 'A1', text: '覆盖核心结论', verify: 'deliverable' }]);
  assert.equal(v.audience, '');
  assert.equal(v.language, 'zh-CN');
  assert.equal(v.depth, 'standard');
  assert.equal(v.granularity, 'standard');
  assert.equal(v.parameters && typeof v.parameters, 'object');
  assert.deepEqual(v.directories, { work: '_dsh', deliverables: 'deliverables/req-abc-01', evidence: 'evidence/req-abc-01' });
  assert.equal(v.budget.maxWallMs, 7200000);
  assert.equal(v.budget.maxSubagents, 6);
  assert.equal(v.budget.longRunning, false);
  assert.equal(v.revision, 1);
  assert.deepEqual(v.assumptions, []);
  // structural defaults received `default` provenance
  for (const f of ['deliverable.file', 'deliverable.structureSource', 'audience', 'language', 'depth', 'granularity', 'directories.work', 'directories.deliverables', 'directories.evidence', 'budget']) {
    assert.equal(v.provenance[f].source, 'default', `${f} provenance`);
  }
  assert.equal(v.provenance.mode.source, 'flag');
  // idempotent: re-normalizing the normalized value yields the same value
  const again = normalizeRequirement(v);
  assert.deepEqual(again, v);
});

test('schema: provenance coverage — missing / unknown / absent-field / critical default/model_declared / nl without quote are rejected', () => {
  // missing critical provenance
  const noMode = minimalRaw();
  delete noMode.provenance.mode;
  let res = validateRequirement(noMode);
  assert.equal(res.ok, false);
  assert.ok(res.diagnostics.some((d) => d.code === 'INVALID_PROVENANCE' && d.field === 'provenance.mode'));
  assert.throws(() => normalizeRequirement(noMode), (e) => e.code === 'INVALID_PROVENANCE');

  // critical field with default provenance → rejected; non-critical default OK
  for (const source of ['default', 'model_declared']) {
    const bad = minimalRaw();
    bad.provenance.mode = { source };
    res = validateRequirement(bad);
    assert.equal(res.ok, false, `mode source=${source} must be rejected`);
    assert.ok(res.diagnostics.some((d) => d.code === 'INVALID_PROVENANCE' && d.field === 'provenance.mode'));
  }
  const aud = minimalRaw();
  aud.provenance.audience = { source: 'default' };
  assert.equal(validateRequirement(aud).ok, true, 'non-critical default provenance is allowed');

  // nl/user_answer require evidence.quote; other sources may omit it
  const nlNoQuote = minimalRaw();
  nlNoQuote.provenance.mode = { source: 'nl' };
  res = validateRequirement(nlNoQuote);
  assert.equal(res.ok, false);
  assert.ok(res.diagnostics.some((d) => d.code === 'INVALID_PROVENANCE' && d.field === 'provenance.mode'));
  const nlQuote = minimalRaw();
  nlQuote.provenance.mode = { source: 'nl', evidence: { quote: '忠实', utteranceSha256: 'a'.repeat(64) } };
  assert.equal(validateRequirement(nlQuote).ok, true);
  const uaNoQuote = minimalRaw();
  uaNoQuote.provenance.mode = { source: 'user_answer' };
  assert.equal(validateRequirement(uaNoQuote).ok, false);

  // unknown provenance key
  const unknown = minimalRaw();
  unknown.provenance['deliverable.bogus'] = { source: 'flag' };
  res = validateRequirement(unknown);
  assert.equal(res.ok, false);
  assert.ok(res.diagnostics.some((d) => d.code === 'INVALID_PROVENANCE' && d.field === 'provenance.deliverable.bogus'));

  // provenance for a tracked field that is not present
  const absent = minimalRaw();
  absent.provenance['deliverable.minChars'] = { source: 'preset' };
  res = validateRequirement(absent);
  assert.equal(res.ok, false);
  assert.ok(res.diagnostics.some((d) => d.code === 'INVALID_PROVENANCE'));
  assert.throws(() => normalizeRequirement(absent), (e) => e.code === 'INVALID_PROVENANCE');

  // unknown source / bad evidence shape
  assert.equal(validateProvenanceEntry({ source: 'magic' }).ok, false);
  assert.equal(validateProvenanceEntry({ source: 'flag', evidence: { nope: 1 } }).ok, false);
  assert.equal(validateProvenanceEntry({ source: 'flag', extra: 1 }).ok, false);
  assert.equal(validateProvenanceEntry({ source: 'flag', detail: '--mode' }).ok, true);
});

test('schema: unknown-field policy — write strict, read ignores unknown fields, x-* extensions preserved', () => {
  const withUnknown = minimalRaw({ bogus: 'x', 'x-note': { owner: 'test' } });
  const writeRes = validateRequirement(withUnknown);
  assert.equal(writeRes.ok, false);
  assert.ok(writeRes.diagnostics.some((d) => d.code === 'INVALID_ARGUMENT' && d.field === 'bogus'));

  const readRes = validateRequirement(withUnknown, { mode: 'read' });
  assert.equal(readRes.ok, true, JSON.stringify(readRes.diagnostics));
  assert.equal(readRes.value.bogus, undefined, 'unknown field ignored on read');
  assert.deepEqual(readRes.value['x-note'], { owner: 'test' }, 'x-* extension preserved');

  const xOnly = minimalRaw({ 'x-extra': 42 });
  const xRes = validateRequirement(xOnly);
  assert.equal(xRes.ok, true);
  assert.equal(xRes.value['x-extra'], 42);

  // unknown nested keys are errors too
  const nested = minimalRaw();
  nested.deliverable.bogus = 1;
  assert.equal(validateRequirement(nested).ok, false);
  const nestedSrc = minimalRaw();
  nestedSrc.sources.bogus = 1;
  assert.equal(validateRequirement(nestedSrc).ok, false);
});

test('schema: deliverable.file must be a single-segment filename matching the format extension', () => {
  assert.equal(defaultDeliverableFile('md'), 'deliverable.md');
  assert.equal(defaultDeliverableFile('docx'), 'deliverable.docx');
  assert.equal(deliverableFileProblem('deliverable.md', 'md'), null);
  assert.equal(deliverableFileProblem('成稿.md', 'md'), null);
  assert.equal(deliverableFileProblem('成稿 v2.docx', 'docx'), null);
  for (const bad of ['sub/dir.md', 'sub\\dir.md', '.hidden.md', 'a..b.md', 'deliverable.pdf', 'deliverable', '']) {
    assert.notEqual(deliverableFileProblem(bad, 'md'), null, `expected invalid: ${JSON.stringify(bad)}`);
  }
  for (const [file, problemPart] of [['sub/dir.md', '单段'], ['deliverable.pdf', '后缀']]) {
    const raw = minimalRaw();
    raw.deliverable.format = 'md';
    raw.deliverable.file = file;
    const res = validateRequirement(raw);
    assert.equal(res.ok, false, file);
    assert.ok(res.diagnostics.some((d) => d.field === 'deliverable.file' && d.message.includes(problemPart)), JSON.stringify(res.diagnostics));
  }
  const ok = minimalRaw();
  ok.deliverable.file = '成稿.md';
  ok.provenance['deliverable.file'] = { source: 'default', detail: '自定义文件名' };
  assert.equal(validateRequirement(ok).value.deliverable.file, '成稿.md');
  const docx = minimalRaw();
  docx.deliverable = { format: 'docx', structure: ['第一部分'] };
  assert.equal(validateRequirement(docx).value.deliverable.file, 'deliverable.docx');
});

test('schema: slide-outline rules — only faithful-reconstruct/ppt2book, structure must be [], explicit overrides allowed', () => {
  const raw = minimalRaw({
    workflow: 'faithful-reconstruct',
    preset: 'ppt2book',
    mode: 'faithful',
    deliverable: { format: 'pdf', structure: [], structureSource: 'slide-outline' },
  });
  raw.provenance['deliverable.structureSource'] = { source: 'preset' };
  const res = validateRequirement(raw);
  assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
  assert.equal(res.value.deliverable.structureSource, 'slide-outline');
  assert.deepEqual(res.value.deliverable.structure, []);

  // slide-outline on another preset → rejected
  const wrongPreset = minimalRaw();
  wrongPreset.deliverable.structure = [];
  wrongPreset.deliverable.structureSource = 'slide-outline';
  wrongPreset.provenance['deliverable.structureSource'] = { source: 'preset' };
  assert.equal(validateRequirement(wrongPreset).ok, false);

  // slide-outline with non-empty structure → rejected
  const nonEmpty = minimalRaw({ workflow: 'faithful-reconstruct', preset: 'ppt2book', mode: 'faithful' });
  nonEmpty.deliverable.format = 'pdf';
  nonEmpty.deliverable.structure = ['第一章'];
  nonEmpty.deliverable.structureSource = 'slide-outline';
  nonEmpty.provenance['deliverable.structureSource'] = { source: 'preset' };
  assert.equal(validateRequirement(nonEmpty).ok, false);

  // explicit structure on ppt2book (overrides auto) is allowed
  const explicit = minimalRaw({ workflow: 'faithful-reconstruct', preset: 'ppt2book', mode: 'faithful' });
  explicit.deliverable.format = 'md';
  explicit.deliverable.structure = ['第一章', '第二章'];
  explicit.deliverable.structureSource = 'explicit';
  explicit.provenance['deliverable.structureSource'] = { source: 'flag', detail: '--structure' };
  assert.equal(validateRequirement(explicit).ok, true, JSON.stringify(validateRequirement(explicit).diagnostics));

  // empty structure without slide-outline → rejected
  const empty = minimalRaw();
  empty.deliverable.structure = [];
  assert.equal(validateRequirement(empty).ok, false);
});

test('schema: mode×operations — duplicates, unknown, expand only in expand mode, workflow availability, preset modes/formats when definitions supplied', () => {
  const dup = minimalRaw();
  dup.operations = ['understand', 'understand'];
  let res = validateRequirement(dup);
  assert.equal(res.ok, false);
  assert.ok(diagCodes(res).includes('DUP_OPERATION'));

  const unknown = minimalRaw();
  unknown.operations = ['understand', 'fly'];
  res = validateRequirement(unknown);
  assert.equal(res.ok, false);
  assert.equal(res.ok, false);
  assert.throws(() => normalizeRequirement(unknown), (e) => e.code === 'INVALID_ARGUMENT');

  const expandFaithful = minimalRaw();
  expandFaithful.mode = 'faithful';
  expandFaithful.operations = ['understand', 'expand'];
  res = validateRequirement(expandFaithful);
  assert.equal(res.ok, false);
  assert.ok(diagCodes(res).includes('OPERATION_NOT_ALLOWED'));
  assert.throws(() => normalizeRequirement(expandFaithful), (e) => e.code === 'OPERATION_NOT_ALLOWED');

  const expandMode = minimalRaw();
  expandMode.mode = 'expand';
  expandMode.operations = ['understand', 'expand'];
  assert.equal(validateRequirement(expandMode).ok, true, JSON.stringify(validateRequirement(expandMode).diagnostics));

  // workflow operator order / availability when workflowDef supplied (real defs)
  const wf = defs.workflows['general-refine'];
  const reordered = minimalRaw();
  reordered.operations = ['refine', 'understand'];
  const withWf = validateRequirement(reordered, { workflowDef: wf });
  assert.equal(withWf.ok, true);
  assert.deepEqual(withWf.value.operations, ['understand', 'refine']);
  const notAvail = minimalRaw();
  notAvail.operations = ['explain'];
  const faithfulWf = validateRequirement(notAvail, { workflowDef: defs.workflows['faithful-reconstruct'] });
  assert.equal(faithfulWf.ok, false, 'explain is not available in faithful-reconstruct');
  assert.ok(diagCodes(faithfulWf).includes('OPERATION_NOT_ALLOWED'));

  // preset modes/formats enforced when presetDef supplied
  const pptRaw = minimalRaw({
    workflow: 'faithful-reconstruct',
    preset: 'ppt2book',
    mode: 'synthesize',
    operations: ['understand'],
    deliverable: { format: 'docx', structure: ['第一章'] },
  });
  const withPreset = validateRequirement(pptRaw, { presetDef: defs.presets.ppt2book, workflowDef: defs.workflows['faithful-reconstruct'] });
  assert.equal(withPreset.ok, false);
  assert.ok(withPreset.diagnostics.some((d) => d.code === 'MODE_NOT_ALLOWED' && d.field === 'mode'));
  assert.ok(withPreset.diagnostics.some((d) => d.code === 'INVALID_ARGUMENT' && d.field === 'deliverable.format'));
});

test('schema: acceptance / sources / directories / budget / parameters validation', () => {
  // acceptance: ids must be A1..An in order, non-empty, text 1..200, verify enum
  const badId = minimalRaw();
  badId.acceptance = [{ id: 'A2', text: 'x' }];
  assert.equal(validateRequirement(badId).ok, false);
  const noId = minimalRaw();
  noId.acceptance = [{ text: 'x' }];
  assert.equal(validateRequirement(noId).ok, true, 'missing id is renumbered by normalization');
  assert.deepEqual(validateRequirement(noId).value.acceptance, [{ id: 'A1', text: 'x', verify: 'deliverable' }]);
  const emptyAcc = minimalRaw();
  emptyAcc.acceptance = [];
  assert.equal(validateRequirement(emptyAcc).ok, false);
  const longAcc = minimalRaw();
  longAcc.acceptance = [{ id: 'A1', text: 'x'.repeat(201) }];
  assert.equal(validateRequirement(longAcc).ok, false);
  const badVerify = minimalRaw();
  badVerify.acceptance = [{ id: 'A1', text: 'x', verify: 'magic' }];
  assert.equal(validateRequirement(badVerify).ok, false);
  const rubricAcc = minimalRaw();
  rubricAcc.acceptance = [{ id: 'A1', text: 'x', verify: 'rubric' }];
  assert.equal(validateRequirement(rubricAcc).value.acceptance[0].verify, 'rubric');

  // sources: dirs non-empty safe relative paths; absolute/.. rejected
  const emptySrc = minimalRaw();
  emptySrc.sources = { dirs: [] };
  assert.equal(validateRequirement(emptySrc).ok, false);
  const absSrc = minimalRaw();
  absSrc.sources = { dirs: ['/abs/path'] };
  assert.equal(validateRequirement(absSrc).ok, false);
  const travSrc = minimalRaw();
  travSrc.sources = { dirs: ['../outside'] };
  assert.equal(validateRequirement(travSrc).ok, false);
  const includeExclude = minimalRaw();
  includeExclude.sources = { dirs: ['sources', 'slides/'], include: ['**/*.md'], exclude: ['**/~$*'] };
  const incRes = validateRequirement(includeExclude);
  assert.equal(incRes.ok, true, JSON.stringify(incRes.diagnostics));
  assert.deepEqual(incRes.value.sources.dirs, ['sources', 'slides']);
  assert.deepEqual(incRes.value.sources.include, ['**/*.md']);

  // directories: overlapping sources/work/requirements → DIRECTORY_CONFLICT; unresolved placeholder → error
  const conflict = minimalRaw();
  conflict.directories = { work: 'sources', deliverables: 'deliverables/req-abc-01', evidence: 'evidence/req-abc-01' };
  conflict.provenance['directories.work'] = { source: 'flag', detail: '--set workDir' };
  conflict.provenance['directories.deliverables'] = { source: 'default' };
  conflict.provenance['directories.evidence'] = { source: 'default' };
  const cRes = validateRequirement(conflict);
  assert.equal(cRes.ok, false);
  assert.ok(diagCodes(cRes).includes('DIRECTORY_CONFLICT'));
  assert.throws(() => normalizeRequirement(conflict), (e) => e.code === 'DIRECTORY_CONFLICT');
  const placeholder = minimalRaw();
  placeholder.directories = { work: '_dsh', deliverables: 'deliverables/<req-id>', evidence: 'evidence/<req-id>' };
  for (const k of ['work', 'deliverables', 'evidence']) placeholder.provenance[`directories.${k}`] = { source: 'default' };
  assert.equal(validateRequirement(placeholder).ok, false, 'unexpanded <req-id> must be rejected');

  // budget bounds; partial budget filled from defaults
  const badBudget = minimalRaw();
  badBudget.provenance.budget = { source: 'preset', detail: 'custom-template' };
  badBudget.budget = { maxWallMs: 1000, maxSubagents: 9, longRunning: false };
  assert.equal(validateRequirement(badBudget).ok, false);
  const partialBudget = minimalRaw();
  partialBudget.provenance.budget = { source: 'preset', detail: 'custom-template' };
  partialBudget.budget = { maxWallMs: 1000 };
  const pb = validateRequirement(partialBudget);
  assert.equal(pb.ok, true, JSON.stringify(pb.diagnostics));
  assert.deepEqual(pb.value.budget, { maxWallMs: 1000, maxSubagents: 6, longRunning: false });

  // parameters: JSON values; reserved keys rejected; per-key provenance required; declared preset params validated
  const badParam = minimalRaw();
  badParam.parameters = { 'bad key': 1 };
  assert.equal(validateRequirement(badParam).ok, false);
  const reservedParam = minimalRaw();
  reservedParam.parameters = { reqId: 'x' };
  assert.equal(validateRequirement(reservedParam).ok, false);
  const goodParam = minimalRaw();
  goodParam.parameters = { questionTypes: ['choice', 'fill'] };
  goodParam.provenance['parameters.questionTypes'] = { source: 'flag', detail: '--set questionTypes' };
  assert.equal(validateRequirement(goodParam).ok, true, JSON.stringify(validateRequirement(goodParam).diagnostics));
  assert.equal(validateRequirement(goodParam, { presetDef: defs.presets['custom-template'] }).ok, false, 'questionTypes is not declared by custom-template');

  // assumptions sequential H1..Hn
  const badAssumption = minimalRaw();
  badAssumption.assumptions = [{ id: 'H2', text: 'x' }];
  assert.equal(validateRequirement(badAssumption).ok, false);
  const goodAssumption = minimalRaw();
  goodAssumption.assumptions = [{ id: 'H1', text: '默认值说明' }];
  assert.equal(validateRequirement(goodAssumption).value.assumptions[0].id, 'H1');

  // timestamps / revision / kind / schemaVersion
  for (const bad of [
    { ...minimalRaw(), schemaVersion: 1 },
    { ...minimalRaw(), kind: 'materials-workflow/run' },
    { ...minimalRaw(), createdAt: '2026-12-30' },
    { ...minimalRaw(), revision: 0 },
    { ...minimalRaw(), id: 'Bad_ID' },
    { ...minimalRaw(), title: '' },
    { ...minimalRaw(), language: 'not a language!' },
    { ...minimalRaw(), depth: 'ultra' },
    { ...minimalRaw(), granularity: 'coarse' },
  ]) {
    const r = validateRequirement(bad);
    assert.equal(r.ok, false, `expected invalid: ${JSON.stringify(Object.keys(bad).filter((k) => bad[k] !== minimalRaw()[k]))}`);
  }
});
