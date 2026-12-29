// TEST-NL-03: NL two-layer grounding (adversarial): true quote + wrong value,
// quote not in authority, structure/acceptance not in deterministic fragments,
// model answers without Host authority; negation / multi-value RB-1 cases
// (「不要 PDF，改成 Word」「不要原汁原味，要综合」「A 或 B」) → conflict/ambiguous,
// never started.
import test from 'node:test';
import assert from 'node:assert/strict';

import { makeWs, cleanup, loadDefs, runNl, pendingFor, pendingFieldSet } from './nl-helpers.mjs';

let ws;
let defs;

test.before(async () => {
  ws = makeWs();
  defs = await loadDefs(ws);
});
test.after(() => cleanup(ws));

test('TEST-NL-03: true quote + wrong value → weak-evidence, not started', async () => {
  // A says 原汁原味 (faithful), candidate claims synthesize with a true quote
  const res = await runNl(ws, defs, {
    utterance: '用 ppt2book 原汁原味地保留，做成 PDF。',
    candidate: { preset: 'ppt2book', mode: 'synthesize', format: 'pdf' },
    provenance: {
      mode: { source: 'nl', evidence: { quote: '原汁原味' } },
      format: { source: 'nl', evidence: { quote: 'PDF' } },
    },
  });
  assert.notEqual(res.status, 'started');
  assert.equal(res.status, 'needs_input');
  const q = pendingFor(res, 'mode');
  assert.equal(q.reason, 'weak-evidence');
  assert.equal(q.derived, 'faithful');
  assert.deepEqual(q.candidates, ['synthesize']);
  assert.equal(res.fields.mode, undefined);
  assert.ok(res.modelDeclared.mode);
  assert.match(res.requirementCard.markdown, /证据不足/);

  // A has no mode vocabulary at all; quote is a real substring but derives nothing
  const r2 = await runNl(ws, defs, {
    utterance: '用 custom-template 帮我整理一下这些资料',
    candidate: { preset: 'custom-template', mode: 'faithful' },
    provenance: { mode: { source: 'nl', evidence: { quote: '整理一下' } } },
  });
  assert.equal(r2.status, 'needs_input');
  assert.equal(pendingFor(r2, 'mode').reason, 'weak-evidence');
  assert.equal(pendingFor(r2, 'mode').derived, null);
  assert.equal(r2.fields.mode, undefined);
});

test('TEST-NL-03: quote not contained in the authoritative text → field not grounded (weak-evidence)', async () => {
  const res = await runNl(ws, defs, {
    utterance: '用 digest-card 整理 sources 里的资料',
    candidate: { preset: 'digest-card', mode: 'faithful' },
    provenance: { mode: { source: 'nl', evidence: { quote: '忠实原文' } } },
  });
  assert.equal(res.status, 'needs_input');
  assert.equal(pendingFor(res, 'mode').reason, 'weak-evidence');
  assert.equal(res.fields.mode, undefined);
});

test('TEST-NL-03: structure/acceptance candidates are only grounded in quotes or keyword-led fragments', async () => {
  const A = '用 custom-template 把 sources 里的资料做成成品，请包含第一部分 概述和第二部分 方法';
  const res = await runNl(ws, defs, {
    utterance: A,
    candidate: { preset: 'custom-template', structure: ['第三部分 结论'] },
    provenance: { structure: { source: 'nl', evidence: { quote: '包含第一部分 概述和第二部分 方法' } } },
  });
  assert.equal(res.status, 'needs_input');
  assert.equal(pendingFor(res, 'deliverable.structure').reason, 'weak-evidence');
  assert.equal(res.fields['deliverable.structure'], undefined);

  // candidate item partly in the fragment, partly not → not grounded
  const A2 = '用 custom-template 把 sources 里的资料做成成品。验收标准：覆盖核心结论';
  const r2 = await runNl(ws, defs, {
    utterance: A2,
    candidate: { preset: 'custom-template', acceptance: ['覆盖核心结论', '来源可查'] },
    provenance: { acceptance: { source: 'nl', evidence: { quote: '验收标准：覆盖核心结论' } } },
  });
  assert.equal(r2.status, 'needs_input');
  assert.equal(pendingFor(r2, 'acceptance').reason, 'weak-evidence');
  assert.equal(r2.fields.acceptance, undefined);
});

test('TEST-NL-03: model-provided answers without Host authority are only model_declared', async () => {
  const res = await runNl(ws, defs, {
    utterance: '用 custom-template 把 sources 里的资料做成成品',
    candidate: { preset: 'custom-template' },
    provenance: {},
    answers: [{ field: 'acceptance', value: ['覆盖核心结论'], questionId: 'Q-acceptance-1', quote: '验收标准：覆盖核心结论' }],
    authorityAnswers: [],
  });
  assert.equal(res.status, 'needs_input');
  assert.ok(res.modelDeclared.acceptance, 'answer should be recorded as model_declared');
  assert.equal(res.provenance.acceptance, undefined);
  assert.ok(pendingFor(res, 'acceptance'));
  assert.equal(pendingFor(res, 'acceptance').reason, 'missing');
  assert.equal(res.fields.acceptance, undefined);
  assert.notEqual(res.status, 'started');
});

test('TEST-NL-03: candidate provenance source=user_answer without a Host-grounded answer is not adopted as NL', async () => {
  const res = await runNl(ws, defs, {
    utterance: '用 custom-template 把 sources 里的资料做成成品',
    candidate: { preset: 'custom-template', mode: 'faithful' },
    provenance: { mode: { source: 'user_answer', evidence: { quote: '成品' } } },
    answers: [],
    authorityAnswers: [],
  });
  assert.equal(res.status, 'needs_input');
  assert.equal(pendingFor(res, 'mode').reason, 'missing', 'candidate mode is not grounded by NL or an authoritative answer');
  assert.equal(res.fields.mode, undefined);
  assert.ok(res.modelDeclared.mode);
  assert.equal(res.requirement, null);
});

test('TEST-NL-03: RB-1 「不要 PDF，改成 Word」 + candidate format=pdf + quote PDF → conflict (derived docx), not started', async () => {
  const res = await runNl(ws, defs, {
    utterance: '用 custom-template 不要 PDF，改成 Word',
    candidate: { preset: 'custom-template', format: 'pdf' },
    provenance: { format: { source: 'nl', evidence: { quote: 'PDF' } } },
  });
  assert.equal(res.status, 'needs_input');
  const q = pendingFor(res, 'deliverable.format');
  assert.ok(q, 'format pending question');
  assert.equal(q.reason, 'conflict');
  assert.equal(q.derived, 'docx');
  assert.ok(q.candidates.includes('pdf'));
  assert.ok(q.candidates.includes('docx'));
  assert.deepEqual(q.negatedValues, ['pdf']);
  assert.equal(res.fields['deliverable.format'], undefined);
  assert.notEqual(res.status, 'started');
});

test('TEST-NL-03: RB-1 「不要原汁原味，要综合」 + candidate mode=faithful + quote 原汁原味 → conflict (derived synthesize), not started', async () => {
  const res = await runNl(ws, defs, {
    utterance: '用 custom-template 不要原汁原味，要综合',
    candidate: { preset: 'custom-template', mode: 'faithful' },
    provenance: { mode: { source: 'nl', evidence: { quote: '原汁原味' } } },
  });
  assert.equal(res.status, 'needs_input');
  const q = pendingFor(res, 'mode');
  assert.ok(q);
  assert.equal(q.reason, 'conflict');
  assert.equal(q.derived, 'synthesize');
  assert.deepEqual(q.negatedValues, ['faithful']);
  assert.equal(res.fields.mode, undefined);
  assert.notEqual(res.status, 'started');
});

test('TEST-NL-03: RB-1 multi-value 「pdf 或 docx」 → ambiguous, not started', async () => {
  const res = await runNl(ws, defs, {
    utterance: '用 digest-card 做成 pdf 或 docx',
    candidate: { preset: 'digest-card', format: 'pdf' },
    provenance: { format: { source: 'nl', evidence: { quote: 'pdf' } } },
  });
  assert.equal(res.status, 'needs_input');
  const q = pendingFor(res, 'deliverable.format');
  assert.ok(q);
  assert.equal(q.reason, 'ambiguous');
  assert.deepEqual([...q.candidates].sort(), ['docx', 'pdf']);
  assert.equal(res.fields['deliverable.format'], undefined);
  assert.notEqual(res.status, 'started');
});

test('TEST-NL-03: no adversarial candidate starts a run', async () => {
  const cases = [
    { utterance: '用 custom-template 不要 PDF，改成 Word', candidate: { preset: 'custom-template', format: 'pdf' }, provenance: { format: { source: 'nl', evidence: { quote: 'PDF' } } } },
    { utterance: '用 custom-template 不要原汁原味，要综合', candidate: { preset: 'custom-template', mode: 'faithful' }, provenance: { mode: { source: 'nl', evidence: { quote: '原汁原味' } } } },
    { utterance: '用 digest-card 做成 pdf 或 docx', candidate: { preset: 'digest-card', format: 'pdf' }, provenance: { format: { source: 'nl', evidence: { quote: 'pdf' } } } },
  ];
  for (const c of cases) {
    const r = await runNl(ws, defs, c);
    assert.notEqual(r.status, 'started');
    assert.equal(r.canStart, false);
    assert.equal(r.requirement, null);
    assert.ok(pendingFieldSet(r).size > 0);
  }
});
