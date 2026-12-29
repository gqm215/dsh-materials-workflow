// TEST-NL-02: missing critical fields → needs_input + one pendingQuestions per
// missing field (Chinese question/reason/options), answers fill them, answered
// fields are not asked again (§5.6.2 steps 4/6/10).
import test from 'node:test';
import assert from 'node:assert/strict';

import { makeWs, cleanup, loadDefs, runNl, pendingFieldSet, pendingFor } from './nl-helpers.mjs';

let ws;
let defs;

test.before(async () => {
  ws = makeWs();
  defs = await loadDefs(ws);
});
test.after(() => cleanup(ws));

const UTTERANCE = '用 custom-template 把 sources 里的资料做成一份成品';
const CANDIDATE = { preset: 'custom-template' };
const BASE = { utterance: UTTERANCE, candidate: CANDIDATE, provenance: {} };

const ANSWERS = [
  { field: 'mode', value: 'faithful', questionId: 'Q-mode-1' },
  { field: 'operations', value: ['understand', 'organize'], questionId: 'Q-operations-1' },
  { field: 'structure', value: ['第一部分 概述'], questionId: 'Q-deliverable.structure-1' },
  { field: 'acceptance', value: ['覆盖核心结论'], questionId: 'Q-acceptance-1' },
];
const AUTHORITY_ANSWERS = [
  { text: '忠实模式' },
  { text: '理解、整理' },
  { text: '结构：第一部分 概述' },
  { text: '验收标准：覆盖核心结论' },
];

test('TEST-NL-02: partial NL → needs_input with one pending question per missing critical field', async () => {
  const res = await runNl(ws, defs, BASE);
  assert.equal(res.status, 'needs_input');
  assert.equal(res.canStart, false);
  assert.equal(res.requirement, null);
  assert.equal(res.runId, undefined);
  assert.equal(res.error, undefined);

  // preset custom-template has no defaults for mode/operations/structure/acceptance;
  // format (md) and sources (["sources"]) ARE preset defaults and must not be asked.
  const fields = pendingFieldSet(res);
  assert.deepEqual([...fields].sort(), ['acceptance', 'deliverable.structure', 'mode', 'operations']);
  assert.equal(fields.has('deliverable.format'), false);
  assert.equal(fields.has('sources.dirs'), false);

  for (const field of fields) {
    const q = pendingFor(res, field);
    assert.equal(q.reason, 'missing', `${field} should be missing`);
    assert.equal(q.required, true);
    assert.match(q.question, /[\u4e00-\u9fff]/, 'question must be Chinese');
    assert.match(q.id, /^Q-/);
    assert.ok(q.id.includes(field.replace(/\./g, '.')), `id ${q.id} references field ${field}`);
  }
  assert.ok(pendingFor(res, 'mode').options.includes('faithful'));
  assert.ok(pendingFor(res, 'operations').options.includes('understand'));
  assert.equal(res.fields.mode, undefined);
  assert.equal(res.fields.operations, undefined);
  assert.equal(res.fields['deliverable.format'], 'md');
  assert.deepEqual(res.fields['sources.dirs'], ['sources']);
  // card shows pending questions and does not hide defaults
  assert.match(res.requirementCard.markdown, /待确认问题/);
  assert.match(res.requirementCard.markdown, /需要补充输入/);
  assert.match(res.requirementCard.markdown, /（未确定）/);
  assert.match(res.requirementCard.markdown, /默认值与假设/);
});

test('TEST-NL-02: authoritative answers fill the missing fields → started; answered fields are not asked again', async () => {
  const res = await runNl(ws, defs, {
    ...BASE,
    answers: ANSWERS,
    authorityAnswers: AUTHORITY_ANSWERS,
  });
  assert.equal(res.status, 'started');
  assert.equal(res.pendingQuestions.length, 0);
  assert.equal(res.requirement.provenance.mode.source, 'user_answer');
  assert.equal(res.requirement.provenance.operations.source, 'user_answer');
  assert.equal(res.requirement.provenance['deliverable.structure'].source, 'user_answer');
  assert.equal(res.requirement.provenance.acceptance.source, 'user_answer');
  assert.equal(res.requirement.mode, 'faithful');
  assert.deepEqual(res.requirement.operations, ['understand', 'organize']);
  assert.deepEqual(res.requirement.deliverable.structure, ['第一部分 概述']);
  assert.deepEqual(res.requirement.acceptance.map((a) => a.text), ['覆盖核心结论']);
  // preset defaults remain for the non-asked fields
  assert.equal(res.requirement.provenance['deliverable.format'].source, 'preset');
  assert.equal(res.requirement.provenance['sources.dirs'].source, 'preset');
  // answers' quotes are authoritative texts
  assert.equal(res.requirement.provenance.mode.evidence.quote, '忠实模式');
  // authority texts are NFKC-normalized (full-width colon → ASCII colon) before comparison/recording
  assert.equal(res.requirement.provenance.acceptance.evidence.quote, '验收标准:覆盖核心结论');
  assert.equal(res.requirement.provenance.mode.detail, 'answer:Q-mode-1');
  assert.equal(res.next.tool, 'materials_approve');
  assert.match(res.requirementCard.markdown, /权威回答/);
  assert.doesNotMatch(res.requirementCard.markdown, /## 待确认问题/);
});

test('TEST-NL-02: only the remaining fields are asked when some answers are authoritative and others are not', async () => {
  const res = await runNl(ws, defs, {
    ...BASE,
    answers: ANSWERS.slice(0, 2), // mode + operations
    authorityAnswers: AUTHORITY_ANSWERS.slice(0, 2),
  });
  assert.equal(res.status, 'needs_input');
  const fields = pendingFieldSet(res);
  assert.deepEqual([...fields].sort(), ['acceptance', 'deliverable.structure']);
  const modeQ = pendingFor(res, 'mode');
  assert.equal(modeQ, undefined, 'answered mode must not be asked again');
  assert.equal(res.fields.mode, 'faithful');
  assert.equal(res.provenance.mode.source, 'user_answer');
  assert.equal(res.provenance.operations.source, 'user_answer');
});

test('TEST-NL-02: answers from the model without authority are not accepted (model_declared only)', async () => {
  const res = await runNl(ws, defs, {
    ...BASE,
    answers: ANSWERS,
    authorityAnswers: [],
    provenance: {},
  });
  assert.equal(res.status, 'needs_input');
  const fields = pendingFieldSet(res);
  assert.deepEqual([...fields].sort(), ['acceptance', 'deliverable.structure', 'mode', 'operations']);
  for (const f of ['mode', 'operations', 'deliverable.structure', 'acceptance']) {
    assert.ok(res.modelDeclared[f], `${f} should be recorded as model_declared`);
    assert.equal(res.provenance[f], undefined);
  }
  assert.equal(res.fields.mode, undefined);
  assert.equal(res.next.tool, undefined);
});
