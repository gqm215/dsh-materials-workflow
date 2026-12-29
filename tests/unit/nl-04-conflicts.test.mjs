// TEST-NL-04: engine-computed conflicts (never read from the model):
// flag vs grounded NL, preset vs grounded NL, --structure vs --set toc,
// grounded answer vs resolved value; model supplies no conflicts and the engine
// still reports them; conflicting fields are not silently resolved.
import test from 'node:test';
import assert from 'node:assert/strict';

import { parseCommandLine, tryParseCommandLine } from '../../src/requirement/flags.js';
import { assessIntake } from '../../src/requirement/intake.js';
import { makeWs, cleanup, loadDefs, runNl, runCmd, pendingFor, fixedClock, hexRandom } from './nl-helpers.mjs';

let ws;
let defs;

test.before(async () => {
  ws = makeWs();
  defs = await loadDefs(ws);
});
test.after(() => cleanup(ws));

const sourcesOf = (q) => (q.sources ?? []).map((s) => s.source);

test('TEST-NL-04: flag vs grounded NL differ (format) → conflict, both sources reported, not started', async () => {
  // command + NL: --format md but the authoritative text explicitly asks for PDF
  const res = await runCmd(ws, defs, {
    command: 'general-refine',
    rawInput:
      ' --yes --mode faithful --ops understand,organize --format md --structure 第一部分 --accept 覆盖核心结论 --sources sources 用 custom-template 把 sources 里的资料做成 PDF',
    candidate: {},
    provenance: {},
  });
  assert.equal(res.status, 'needs_input');
  assert.equal(res.canStart, false);
  const q = pendingFor(res, 'deliverable.format');
  assert.ok(q, 'format conflict pending');
  assert.equal(q.reason, 'conflict');
  const srcs = sourcesOf(q);
  assert.ok(srcs.includes('flag'));
  assert.ok(srcs.includes('nl'));
  const flagSrc = q.sources.find((s) => s.source === 'flag');
  const nlSrc = q.sources.find((s) => s.source === 'nl');
  assert.equal(flagSrc.value, 'md');
  assert.equal(nlSrc.value, 'pdf');
  assert.equal(nlSrc.derived, true);
  assert.equal(res.fields['deliverable.format'], undefined, 'no silent pick');
  assert.equal(res.requirement, null);
  assert.equal(res.authority, 'request');
});

test('TEST-NL-04: preset vs grounded NL differ (format) → conflict with preset + grounded NL sources', async () => {
  const res = await runNl(ws, defs, {
    utterance: '用 digest-card 把 sources 里的资料做成 PDF',
    candidate: { preset: 'digest-card', format: 'pdf' },
    provenance: { format: { source: 'nl', evidence: { quote: 'PDF' } } },
  });
  assert.equal(res.status, 'needs_input');
  const q = pendingFor(res, 'deliverable.format');
  assert.ok(q);
  assert.equal(q.reason, 'conflict');
  const srcs = sourcesOf(q);
  assert.ok(srcs.includes('preset'));
  assert.ok(srcs.includes('nl'));
  const presetSrc = q.sources.find((s) => s.source === 'preset');
  const nlSrc = q.sources.find((s) => s.source === 'nl');
  assert.equal(presetSrc.value, 'md');
  assert.equal(nlSrc.value, 'pdf');
  assert.equal(nlSrc.quote, 'PDF');
  assert.equal(res.fields['deliverable.format'], undefined);
  assert.equal(res.requirement, null);
});

test('TEST-NL-04: --structure vs --set toc mismatch → CONFLICTING_FIELDS (parser + engine)', async () => {
  const parseErr = tryParseCommandLine(' --structure 第一章,第二章 --set toc=第二章,第一章', { command: 'open-book', defs });
  assert.equal(parseErr.ok, false);
  assert.equal(parseErr.error.code, 'CONFLICTING_FIELDS');

  // even if a caller bypasses the parser, assessIntake refuses the conflicting invocation
  const invocation = {
    command: 'open-book',
    preset: 'open-book',
    workflow: 'review-guide',
    flags: { structure: ['第一章'], yes: true },
    set: { toc: ['第二章'] },
    yes: true,
    nl: null,
    id: null,
  };
  const res = await assessIntake(ws, defs, { source: 'command', invocation, yes: true, clock: fixedClock, random: hexRandom('a1b2') });
  assert.equal(res.status, 'error');
  assert.equal(res.error.code, 'CONFLICTING_FIELDS');
  assert.equal(res.requirement, null);

  // agreeing values are accepted
  const ok = parseCommandLine(' --structure 第一章,第二章 --set toc=第一章,第二章', { command: 'open-book', defs });
  assert.deepEqual(ok.fields['deliverable.structure'], ['第一章', '第二章']);
});

test('TEST-NL-04: grounded answer vs resolved preset value → conflict with both sources, not started', async () => {
  const res = await runNl(ws, defs, {
    utterance: '用 custom-template 把 sources 里的资料做成 md',
    candidate: { preset: 'custom-template' },
    provenance: {},
    answers: [{ field: 'format', value: 'docx', questionId: 'Q-format-1' }],
    authorityAnswers: [{ text: '做成 Word 吧' }],
  });
  assert.equal(res.status, 'needs_input');
  const q = pendingFor(res, 'deliverable.format');
  assert.ok(q);
  assert.equal(q.reason, 'conflict');
  const srcs = sourcesOf(q);
  assert.ok(srcs.includes('preset'));
  assert.ok(srcs.includes('user_answer'));
  assert.equal(q.sources.find((s) => s.source === 'preset').value, 'md');
  assert.equal(q.sources.find((s) => s.source === 'user_answer').value, 'docx');
  assert.equal(res.fields['deliverable.format'], undefined);
  assert.equal(res.requirement, null);
});

test('TEST-NL-04: model supplies no conflicts — engine derives mode=expand from A and reports conflict with flag --mode faithful', async () => {
  const res = await runCmd(ws, defs, {
    command: 'general-refine',
    rawInput:
      ' --yes --mode faithful --ops understand,organize --format md --structure 第一部分 --accept 覆盖核心结论 --sources sources 拓展一下，补充外部资料',
    candidate: { mode: 'faithful' },
    provenance: {},
    // model-declared conflicts are NOT read:
    conflicts: [],
    confidence: 1,
  });
  assert.equal(res.status, 'needs_input');
  const modeQ = pendingFor(res, 'mode');
  assert.ok(modeQ, 'mode conflict must be computed by the engine');
  assert.equal(modeQ.reason, 'conflict');
  assert.equal(modeQ.derived, 'expand');
  const srcs = sourcesOf(modeQ);
  assert.ok(srcs.includes('flag'));
  assert.ok(srcs.includes('nl'));
  assert.equal(modeQ.sources.find((s) => s.source === 'flag').value, 'faithful');
  assert.equal(modeQ.sources.find((s) => s.source === 'nl').value, 'expand');
  assert.equal(res.fields.mode, undefined);

  // operations: flag --ops differs from A-derived {expand} → also conflict
  const opsQ = pendingFor(res, 'operations');
  assert.ok(opsQ, 'operations conflict computed from vocabulary');
  assert.equal(opsQ.reason, 'conflict');
  assert.equal(opsQ.derived[0], 'expand');
  assert.equal(res.fields.operations, undefined);
  assert.equal(res.requirement, null);
});

test('TEST-NL-04: no silent pick on any conflict — provenance never contains the conflicted fields', async () => {
  const flagVsNl = await runCmd(ws, defs, {
    command: 'general-refine',
    rawInput:
      ' --yes --mode faithful --ops understand,organize --format md --structure 第一部分 --accept 覆盖核心结论 --sources sources 用 custom-template 把 sources 里的资料做成 PDF',
  });
  assert.equal(flagVsNl.provenance['deliverable.format'], undefined);
  assert.equal(flagVsNl.fields['deliverable.format'], undefined);
  const presetVsNl = await runNl(ws, defs, {
    utterance: '用 digest-card 把 sources 里的资料做成 PDF',
    candidate: { preset: 'digest-card', format: 'pdf' },
    provenance: { format: { source: 'nl', evidence: { quote: 'PDF' } } },
  });
  assert.equal(presetVsNl.provenance['deliverable.format'], undefined);
  assert.equal(presetVsNl.fields['deliverable.format'], undefined);
});
