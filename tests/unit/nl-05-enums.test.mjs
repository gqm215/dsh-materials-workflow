// TEST-NL-05: unknown enums / ambiguity: invalid mode/ops/format, expand op in
// non-expand mode, missing sources dir, multi-format / multi-mode words, pure NL
// preset not mentioned in authority → pendingQuestions, not started; model
// confidence is never read (unknown candidate keys → INVALID_CANDIDATE).
import test from 'node:test';
import assert from 'node:assert/strict';

import { makeWs, cleanup, loadDefs, runNl, pendingFor, pendingFieldSet, makeDefs, BARE_PRESET } from './nl-helpers.mjs';

let ws;
let defs;
let bareDefs;

test.before(async () => {
  ws = makeWs();
  defs = await loadDefs(ws);
  bareDefs = makeDefs({ preset: BARE_PRESET });
});
test.after(() => cleanup(ws));

test('TEST-NL-05: unknown mode/ops/format candidate values → unknown-enum, not started', async () => {
  const base = { utterance: '用 digest-card 把 sources 里的资料做成成品', provenance: {} };
  const badMode = await runNl(ws, defs, { ...base, candidate: { preset: 'digest-card', mode: 'loose' } });
  assert.equal(badMode.status, 'needs_input');
  assert.equal(pendingFor(badMode, 'mode').reason, 'unknown-enum');
  assert.ok(pendingFor(badMode, 'mode').options.includes('faithful'));
  assert.equal(badMode.fields.mode, undefined);

  const badFormat = await runNl(ws, defs, {
    utterance: '用 digest-card 把 sources 里的资料做成成品',
    candidate: { preset: 'digest-card', format: 'txt' },
    provenance: { format: { source: 'nl', evidence: { quote: '成品' } } },
  });
  assert.equal(badFormat.status, 'needs_input');
  assert.equal(pendingFor(badFormat, 'deliverable.format').reason, 'unknown-enum');
  assert.deepEqual(pendingFor(badFormat, 'deliverable.format').options, ['md', 'docx', 'html']);
  assert.equal(badFormat.fields['deliverable.format'], undefined);

  const badOps = await runNl(ws, defs, {
    utterance: '用 digest-card 把 sources 里的资料做成成品',
    candidate: { preset: 'digest-card', operations: ['understand', 'fly'] },
    provenance: { operations: { source: 'nl', evidence: { quote: '成品' } } },
  });
  assert.equal(badOps.status, 'needs_input');
  assert.equal(pendingFor(badOps, 'operations').reason, 'unknown-enum');
  assert.ok(pendingFor(badOps, 'operations').options.includes('understand'));

  // formats not allowed by the preset but grounded by A → invalid-value
  const presetDisallowed = await runNl(ws, defs, {
    utterance: '用 digest-card 把 sources 里的资料做成 PDF',
    candidate: { preset: 'digest-card', format: 'pdf' },
    provenance: { format: { source: 'nl', evidence: { quote: 'PDF' } } },
  });
  assert.equal(presetDisallowed.status, 'needs_input');
  assert.equal(pendingFor(presetDisallowed, 'deliverable.format').reason, 'conflict'); // preset md vs grounded pdf
});

test('TEST-NL-05: expand operator in non-expand mode → invalid-value pending (not started)', async () => {
  // ppt2book has mode faithful and available ops without expand
  const res = await runNl(ws, defs, {
    utterance: '用 ppt2book 把 sources 里的资料做成成品',
    candidate: { preset: 'ppt2book', operations: ['understand', 'expand'] },
    provenance: { operations: { source: 'nl', evidence: { quote: '成品' } } },
  });
  assert.equal(res.status, 'needs_input');
  assert.equal(pendingFor(res, 'operations').reason, 'invalid-value');
  assert.equal(res.fields.operations, undefined);

  // research-report allows mode expand, but the preset default mode is synthesize
  const rr = await runNl(ws, defs, {
    utterance: '用 research-report 把 sources 里的资料做成成品',
    candidate: { preset: 'research-report', operations: ['understand', 'expand'] },
    provenance: { operations: { source: 'nl', evidence: { quote: '成品' } } },
  });
  assert.equal(rr.status, 'needs_input');
  assert.equal(pendingFor(rr, 'operations').reason, 'invalid-value');
});

test('TEST-NL-05: sources directory that does not exist → invalid-value pending', async () => {
  const res = await runNl(ws, defs, {
    utterance: '用 custom-template 用 nosuchdir 做资料',
    candidate: { preset: 'custom-template', sources: ['nosuchdir'] },
    provenance: { sources: { source: 'nl', evidence: { quote: 'nosuchdir' } } },
  });
  assert.equal(res.status, 'needs_input');
  const q = pendingFor(res, 'sources.dirs');
  assert.ok(q);
  assert.equal(q.reason, 'invalid-value');
  assert.ok(q.badDirs.some((b) => b.dir === 'nosuchdir' && b.reason === '目录不存在'));
  assert.equal(res.fields['sources.dirs'], undefined);
});

test('TEST-NL-05: a subpath token (slides/lecture) grounds its existing directory prefix as the source root', async () => {
  const A = '用 bare 把 slides/lecture 里的资料忠实理解并整理成 md。结构：第一部分 概述。验收标准：覆盖核心结论。';
  const res = await runNl(ws, bareDefs, {
    utterance: A,
    candidate: {
      preset: 'bare',
      mode: 'faithful',
      operations: ['understand', 'organize'],
      format: 'md',
      structure: ['第一部分 概述'],
      acceptance: ['覆盖核心结论'],
      sources: ['slides'],
    },
    provenance: {
      mode: { source: 'nl', evidence: { quote: '忠实理解' } },
      operations: { source: 'nl', evidence: { quote: '忠实理解并整理' } },
      format: { source: 'nl', evidence: { quote: 'md' } },
      structure: { source: 'nl', evidence: { quote: '结构：第一部分 概述' } },
      acceptance: { source: 'nl', evidence: { quote: '验收标准：覆盖核心结论' } },
      sources: { source: 'nl', evidence: { quote: 'slides/lecture 里的资料' } },
    },
  });
  assert.equal(res.status, 'started', JSON.stringify(res.pendingQuestions));
  assert.deepEqual(res.requirement.sources.dirs, ['slides']);
  assert.equal(res.requirement.provenance['sources.dirs'].source, 'nl');
});

test('TEST-NL-05: multi-format words (pdf 或 docx) → ambiguous', async () => {
  const res = await runNl(ws, defs, {
    utterance: '用 research-report 把 sources 里的资料做成 pdf 或 docx',
    candidate: { preset: 'research-report', format: 'pdf' },
    provenance: { format: { source: 'nl', evidence: { quote: 'pdf' } } },
  });
  assert.equal(res.status, 'needs_input');
  const q = pendingFor(res, 'deliverable.format');
  assert.ok(q);
  assert.equal(q.reason, 'ambiguous');
  assert.deepEqual([...q.candidates].sort(), ['docx', 'pdf']);
  assert.equal(res.fields['deliverable.format'], undefined);
});

test('TEST-NL-05: multi-mode words → ambiguous', async () => {
  const res = await runNl(ws, defs, {
    utterance: '用 research-report 把 sources 里的资料做成综合又拓展的报告',
    candidate: { preset: 'research-report', mode: 'synthesize' },
    provenance: { mode: { source: 'nl', evidence: { quote: '综合又拓展' } } },
  });
  assert.equal(res.status, 'needs_input');
  const q = pendingFor(res, 'mode');
  assert.ok(q);
  assert.equal(q.reason, 'ambiguous');
  assert.deepEqual([...q.candidates].sort(), ['expand', 'synthesize']);
  assert.equal(res.fields.mode, undefined);
});

test('TEST-NL-05: pure NL candidate preset not literally present in authority → preset pending, not started', async () => {
  const res = await runNl(ws, defs, {
    utterance: '把 sources 里的课件做成教材',
    candidate: { preset: 'ppt2book', sources: ['sources'] },
    provenance: { sources: { source: 'nl', evidence: { quote: 'sources 里的课件' } } },
  });
  assert.notEqual(res.status, 'started');
  assert.equal(res.status, 'needs_input');
  const q = pendingFor(res, 'preset');
  assert.ok(q);
  assert.equal(q.reason, 'ambiguous');
  assert.ok(q.options.some((o) => o.includes('PPT→教材')));
  assert.ok(q.options.some((o) => o.includes('严格摘要卡')));
  assert.equal(res.preset, null);
  assert.equal(res.fields.mode, undefined, 'ungrounded preset defaults must not be applied');
  assert.equal(res.requirement, null);
});

test('TEST-NL-05: model-reported confidence/conflicts are ignored; unknown candidate keys are rejected', async () => {
  const A = '用 digest-card 把 sources 里的资料做成成品';
  const high = await runNl(ws, defs, { utterance: A, candidate: { preset: 'digest-card' }, provenance: {}, confidence: 0.99, conflicts: [] });
  const low = await runNl(ws, defs, { utterance: A, candidate: { preset: 'digest-card' }, provenance: {}, confidence: 0.01, conflicts: ['format'] });
  assert.equal(high.status, 'started');
  assert.equal(low.status, 'started');
  assert.deepEqual(high.fields, low.fields);
  assert.equal(high.canStartHighConfidence, true);
  assert.equal(low.canStartHighConfidence, true);

  // unknown keys inside candidate → INVALID_CANDIDATE (error, not needs_input)
  for (const key of ['confidence', 'conflicts', 'userUtterance']) {
    const bad = await runNl(ws, defs, { utterance: A, candidate: { preset: 'digest-card', [key]: 1 }, provenance: {} });
    assert.equal(bad.status, 'error');
    assert.equal(bad.error.code, 'INVALID_CANDIDATE');
    assert.equal(bad.canStart, false);
  }
  // model-declared `answers[].quote` is not authority either; unknown answer field is rejected
  const badAnswer = await runNl(ws, defs, { utterance: A, candidate: { preset: 'digest-card' }, provenance: {}, answers: [{ field: 'nonsense', value: 'x' }] });
  assert.equal(badAnswer.status, 'error');
  assert.equal(badAnswer.error.code, 'INVALID_CANDIDATE');
});

test('TEST-NL-05: invalid candidate provenance is rejected with INVALID_PROVENANCE', async () => {
  const A = '用 digest-card 把 sources 里的资料做成成品';
  const flagLike = await runNl(ws, defs, {
    utterance: A,
    candidate: { preset: 'digest-card', mode: 'faithful' },
    provenance: { mode: { source: 'flag', evidence: { quote: '成品' } } },
  });
  assert.equal(flagLike.status, 'error');
  assert.equal(flagLike.error.code, 'INVALID_PROVENANCE');

  const noQuote = await runNl(ws, defs, {
    utterance: A,
    candidate: { preset: 'digest-card', mode: 'faithful' },
    provenance: { mode: { source: 'nl', evidence: { quote: '' } } },
  });
  assert.equal(noQuote.status, 'error');
  assert.equal(noQuote.error.code, 'INVALID_PROVENANCE');

  const unknownKey = await runNl(ws, defs, {
    utterance: A,
    candidate: { preset: 'digest-card' },
    provenance: { nope: { source: 'nl', evidence: { quote: '成品' } } },
  });
  assert.equal(unknownKey.status, 'error');
  assert.equal(unknownKey.error.code, 'INVALID_PROVENANCE');
});
