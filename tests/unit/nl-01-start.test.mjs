// TEST-NL-01: high-confidence start; command authority = request.nlPrompt; pure NL
// authority injected by Host; all critical fields from flag/preset/answer/grounded NL
// → started with requirement card + next=approve(requirement); command yes=false →
// preview; pure NL without authoritative text never started.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  makeWs,
  cleanup,
  loadDefs,
  runCmd,
  runNl,
  pendingFieldSet,
  writeCommandRequest,
  parseCmd,
  FULL_CUSTOM,
  fixedClock,
  hexRandom,
} from './nl-helpers.mjs';
import { assessIntake, previewFromInvocation } from '../../src/requirement/intake.js';

let ws;
let defs;

test.before(async () => {
  ws = makeWs();
  defs = await loadDefs(ws);
});
test.after(() => cleanup(ws));

test('TEST-NL-01: command path — authority is request.nlPrompt; --yes high confidence → started + next approve(requirement)', async () => {
  const parsed = parseCmd(
    defs,
    'general-refine',
    ' --yes --mode faithful --ops understand,organize --format md --structure 第一部分 --accept 覆盖核心结论 --sources sources 把 sources 里的资料做成一份成品',
  );
  assert.equal(parsed.nl, '把 sources 里的资料做成一份成品');
  assert.equal(parsed.yes, true);
  const record = writeCommandRequest(ws, parsed, { ownerSessionId: 'ses_owner' });
  assert.equal(record.nlPrompt, '把 sources 里的资料做成一份成品');
  assert.equal(record.yes, true);
  assert.equal(record.status, 'pending');

  const res = await assessIntake(ws, defs, {
    source: 'command',
    commandRequestId: record.requestId,
    yes: true,
    // model's fake userUtterance is NOT authority; request.nlPrompt is
    userUtterance: '伪造的用户话语',
    authority: { utterance: '伪造的用户话语', answers: [], source: 'session-log' },
    clock: fixedClock,
    random: hexRandom('a1b2'),
  });
  assert.equal(res.status, 'started');
  assert.equal(res.authority, 'request');
  assert.equal(res.source, 'command');
  assert.equal(res.replayed, false);
  assert.equal(res.canStart, true);
  assert.equal(res.canStartHighConfidence, true);
  assert.equal(res.pendingQuestions.length, 0);
  assert.ok(res.runId);
  assert.equal(res.runId, res.proposedReqId);
  assert.match(res.runId, /^custom-template-20261230-[0-9a-f]{4}$/);
  assert.equal(res.next.tool, 'materials_approve');
  assert.equal(res.next.gate, 'requirement');
  assert.equal(res.next.args.run, res.runId);
  assert.match(res.next.reason, /需求确认门/);
  assert.ok(res.requirement);
  assert.equal(res.requirement.id, res.runId);
  assert.equal(res.requirement.mode, 'faithful');
  assert.deepEqual(res.requirement.operations, ['understand', 'organize']);
  assert.equal(res.requirement.deliverable.format, 'md');
  assert.deepEqual(res.requirement.deliverable.structure, ['第一部分']);
  assert.deepEqual(res.requirement.sources.dirs, ['sources']);
  assert.equal(res.requirement.acceptance.length, 1);
  assert.equal(res.requirement.provenance['sources.dirs'].source, 'flag');
  assert.equal(res.requirement.provenance.mode.source, 'flag');
  assert.match(res.requirementCard.markdown, /需求单卡/);
  assert.match(res.requirementCard.markdown, /字段与来源/);
  assert.match(res.requirementCard.markdown, /显式 flag/);
  // card text is returned both as requirementCard and cardText
  assert.equal(res.cardText, res.requirementCard.markdown);
  assert.equal(res.requirementCard.text, res.requirementCard.markdown);
});

test('TEST-NL-01: pure NL with Host authority.utterance → started with requirement card + next', async () => {
  const res = await runNl(ws, defs, {
    utterance: FULL_CUSTOM.utterance,
    candidate: FULL_CUSTOM.candidate,
    provenance: FULL_CUSTOM.provenance,
    ownerSessionId: 'ses_owner',
  });
  assert.equal(res.status, 'started');
  assert.equal(res.authority, 'session-log');
  assert.equal(res.source, 'nl');
  assert.equal(res.canStartHighConfidence, true);
  assert.match(res.runId, /^custom-template-20261230-/);
  assert.equal(res.next.tool, 'materials_approve');
  assert.match(res.next.gate, /requirement/);
  assert.ok(res.requirement);
  assert.equal(res.requirement.mode, 'faithful');
  assert.deepEqual(res.requirement.operations, ['understand', 'organize']);
  assert.equal(res.requirement.deliverable.format, 'md');
  assert.deepEqual(res.requirement.deliverable.structure, ['第一部分 概述']);
  assert.deepEqual(res.requirement.acceptance.map((a) => ({ id: a.id, text: a.text })), [{ id: 'A1', text: '覆盖核心结论' }]);
  assert.equal(res.requirement.provenance.mode.source, 'nl');
  assert.equal(res.requirement.provenance.mode.evidence.quote, '忠实理解');
  assert.match(res.requirementCard.markdown, /自然语言（已接地）/);
  assert.match(res.requirementCard.markdown, /需求单卡/);
});

test('TEST-NL-01: command yes=false → preview (no run, no next approve); high confidence reported', async () => {
  const res = await runCmd(ws, defs, { command: 'ppt2book', rawInput: ' --sources slides' });
  assert.equal(res.status, 'preview');
  assert.equal(res.yes, false);
  assert.equal(res.canStart, false);
  assert.equal(res.canStartHighConfidence, true);
  assert.equal(res.runId, undefined);
  assert.equal(res.next.tool, undefined);
  assert.equal(res.next.action, 'confirm-and-resend');
  assert.match(res.next.hint, /--yes/);
  // preview computes the effective requirement for display; it writes nothing and creates no run
  assert.ok(res.requirement, 'preview shows the effective requirement');
  assert.equal(res.requirement.id, res.proposedReqId);
  assert.ok(res.proposedReqId);
  assert.match(res.requirementCard.markdown, /预览/);
  assert.equal(res.pendingQuestions.length, 0);

  // command + NL + yes:false → preview even though fields are complete
  const parsed2 = parseCmd(defs, 'digest-card', ' 把 sources 里的资料做成严格摘要卡');
  const r2 = await assessIntake(ws, defs, {
    source: 'command',
    invocation: parsed2,
    yes: false,
    clock: fixedClock,
    random: hexRandom('a1b2'),
  });
  // "/digest-card ..." rawInput has no leading --yes; yes=false → preview
  assert.equal(r2.status, 'preview');
  assert.equal(r2.yes, false);
  assert.equal(r2.authority, 'request');
  assert.equal(r2.next.action, 'confirm-and-resend');
});

test('TEST-NL-01: pure NL without authoritative text → preview/needs_input, never started', async () => {
  // complete preset defaults → preview
  const preview = await runNl(ws, defs, { utterance: null, candidate: { preset: 'digest-card' }, provenance: {} });
  assert.equal(preview.status, 'preview');
  assert.equal(preview.authority, 'unavailable');
  assert.equal(preview.canStart, false);
  assert.equal(preview.canStartHighConfidence, false);
  assert.equal(preview.runId, undefined);
  assert.ok(preview.requirement, 'preview may compute a provisional requirement for display');
  const info = preview.pendingQuestions.find((q) => q.reason === 'authority-unavailable');
  assert.ok(info, 'authority-unavailable info item is present');
  assert.equal(info.required, false);
  assert.notEqual(preview.status, 'started');

  // custom-template needs NL for critical fields → needs_input (still never started)
  const ni = await runNl(ws, defs, {
    utterance: null,
    candidate: { preset: 'custom-template', mode: 'faithful', operations: ['understand'] },
    provenance: { mode: { source: 'nl', evidence: { quote: '忠实' } } },
  });
  assert.equal(ni.status, 'needs_input');
  assert.equal(ni.authority, 'unavailable');
  assert.notEqual(ni.status, 'started');
  assert.ok(pendingFieldSet(ni).has('mode'));
  assert.notEqual(ni.canStart, true);

  // authority.utterance whitespace-only behaves as unavailable
  const blank = await runNl(ws, defs, { utterance: '   \n  ', candidate: { preset: 'digest-card' }, provenance: {} });
  assert.equal(blank.authority, 'unavailable');
  assert.notEqual(blank.status, 'started');
  assert.equal(blank.canStart, false);
});

test('TEST-NL-01: previewFromInvocation is a pure preview wrapper (yes:false, no run)', async () => {
  const parsed = parseCmd(defs, 'ppt2book', ' --yes --sources slides');
  const res = await previewFromInvocation(ws, defs, parsed);
  assert.equal(res.status, 'preview');
  assert.equal(res.yes, false, 'preview wrapper forces yes:false even if the invocation carried --yes');
  assert.equal(res.runId, undefined);
  assert.equal(res.canStartHighConfidence, true);
  assert.equal(res.next.action, 'confirm-and-resend');
});
