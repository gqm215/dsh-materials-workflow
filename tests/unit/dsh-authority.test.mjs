// DSH adapter: A8 host-authoritative user speech + host-persisted
// ask_user_question answers read from the DSH session log. Pure collector tests
// over the verified 0.4.0-rc.1 event shapes plus an end-to-end needs_input →
// ask_user_question → started flow through materials_start.
// TEST-DSH-A8-01…06
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { apply } from '../../index.js';
import {
  WAKE_MARKER,
  messageText,
  isWakeText,
  isRealUserMessage,
  answersFromAskUserQuestion,
  parseAskUserResultText,
  parseUserQuestionReplyText,
  collectAuthorityFromEvents,
  readSessionAuthority,
} from '../../src/dsh/authority.js';
import {
  makeWorkspace,
  cleanup,
  readJson,
  makeToolEnv,
  userMessageEvent,
  toolCallEvent,
  askResultEvent,
} from './dsh-helpers.mjs';

const U = '这是用户真正说的话';

function toolResultEvent(seq, callId, text) {
  return {
    type: 'tool/result',
    seq,
    data: { turn: 1, step: 1, message: { role: 'tool', callId, content: [{ type: 'text', text }] } },
  };
}

function questionReplyEvent(seq, callId, text) {
  return {
    type: 'user/message',
    seq,
    data: {
      id: `q${seq}`,
      role: 'user',
      content: [{ type: 'text', text }],
      source: { kind: 'user-question-reply', callId, outcome: 'answered' },
    },
  };
}

test('TEST-DSH-A8-01: collector picks the latest real user message before the current tool/call, skipping [materials] wake messages and non-user sources', () => {
  const events = [
    userMessageEvent(1, '更早的话'),
    userMessageEvent(2, `[materials] 合成唤醒 ${WAKE_MARKER} 不应被当作真实用户话语`),
    userMessageEvent(3, 'goal 续轮消息', { kind: 'goal' }),
    userMessageEvent(4, U),
    toolCallEvent(5, 'call-A'),
    userMessageEvent(6, '本次工具调用之后用户才发的话'),
    toolCallEvent(7, 'call-B'),
  ];
  // boundary = the running tool call (call-B at seq 7) → 'after' message (seq 6) is before it, so it wins.
  let r = collectAuthorityFromEvents(events, { callId: 'call-B' });
  assert.equal(r.utterance, '本次工具调用之后用户才发的话');
  assert.equal(r.authority, 'session-log');
  assert.equal(r.utteranceSeq, 6);
  assert.equal(r.boundarySeq, 7);
  // boundary = call-A at seq 5 → seq 6 is after the call and excluded → U.
  r = collectAuthorityFromEvents(events, { callId: 'call-A' });
  assert.equal(r.utterance, U);
  assert.equal(r.utteranceSeq, 4);
  assert.equal(r.boundarySeq, 5);
  // unknown callId → whole log → latest real message (seq 6).
  r = collectAuthorityFromEvents(events, { callId: 'call-unknown' });
  assert.equal(r.utterance, '本次工具调用之后用户才发的话');
  assert.equal(r.boundarySeq, null);
  // no callId → whole log.
  r = collectAuthorityFromEvents(events);
  assert.equal(r.utterance, '本次工具调用之后用户才发的话');
  // message helpers
  assert.equal(isWakeText(`x ${WAKE_MARKER} y`), true);
  assert.equal(isWakeText('普通的 <!-- other --> 文本'), false);
  assert.equal(messageText({ content: [{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }] }), 'a\nb');
  assert.equal(messageText({ content: 'plain' }), 'plain');
  assert.equal(isRealUserMessage({ type: 'user/message', data: { content: [{ type: 'text', text: U }], source: { kind: 'user' } } }), true);
  assert.equal(isRealUserMessage({ type: 'user/message', data: { content: [{ type: 'text', text: U }], source: { kind: 'goal' } } }), false);
  assert.equal(isRealUserMessage({ type: 'assistant/message', data: { content: [{ type: 'text', text: U }] } }), false);
});

test('TEST-DSH-A8-02: no real user message (only wake/synthetic/tool events) → utterance null, authority none', () => {
  const events = [
    toolCallEvent(1, 'x'),
    userMessageEvent(2, `[materials] ... ${WAKE_MARKER}`),
    userMessageEvent(3, 'goal round', { kind: 'goal' }),
    { type: 'tool/result', seq: 4, data: { message: { role: 'tool', content: [{ type: 'text', text: 'tool output' }] } } },
    userMessageEvent(5, 'user-question-reply 正文', { kind: 'user-question-reply' }),
  ];
  // callId 'x' matches the first tool/call → nothing before the call.
  let r = collectAuthorityFromEvents(events, { callId: 'x' });
  assert.equal(r.utterance, null);
  assert.equal(r.authority, 'none');
  assert.equal(r.reason, 'empty-session-log');
  // A call not found at the end of the log → whole log is scanned, still no real user message.
  r = collectAuthorityFromEvents(events, { callId: 'call-not-found-yet' });
  assert.equal(r.utterance, null);
  assert.equal(r.utteranceSeq, null);
  assert.equal(r.authority, 'none');
  assert.equal(r.answers.length, 0);
  assert.equal(r.reason, 'no-real-user-message');
  assert.equal(collectAuthorityFromEvents([]).reason, 'empty-session-log');
});

test('TEST-DSH-A8-03: ask_user_question legacy answers are read from tool/result events AFTER the last real user message; selected labels become optionLabel answers, free text becomes plain text; earlier answers are dropped', () => {
  const events = [
    // A previous round: real user message, ask, answers — then a NEW real user message resets the round.
    userMessageEvent(1, '旧的用户话语'),
    toolCallEvent(2, 'ask-old', 'ask_user_question'),
    askResultEvent(3, 'ask-old', [{ id: 'q', selected: ['旧答案'] }]),
    userMessageEvent(4, U),
    toolCallEvent(5, 'call-now', 'materials_start'),
    // Current round: ask_user_question call + persisted result.
    toolCallEvent(6, 'ask-1', 'ask_user_question'),
    askResultEvent(7, 'ask-1', [
      { id: 'q-mode', selected: ['faithful'], custom: '严格忠实' },
      { id: 'q-struct', selected: ['第一部分 概述', '第二部分 细节'] },
      { id: 'q-free', selected: [], custom: '自由文本答案' },
      { id: 'q-empty', selected: [] },
    ]),
    toolCallEvent(8, 'call-after', 'materials_start'),
    // A later tool result from a non-ask tool is ignored.
    toolResultEvent(9, 'call-after', '{"answers":[{"selected":["not-an-ask"]}]}'),
  ];
  const r = collectAuthorityFromEvents(events, { callId: 'call-after' });
  // The boundary is call-after (seq 8) → ask-1 result (seq 7) is included; old answer before the new user message is not.
  assert.equal(r.utterance, U);
  assert.equal(r.utteranceSeq, 4);
  assert.deepEqual(r.answers, [
    { text: 'faithful', optionLabel: 'faithful' },
    { text: '严格忠实', optionLabel: null },
    { text: '第一部分 概述', optionLabel: '第一部分 概述' },
    { text: '第二部分 细节', optionLabel: '第二部分 细节' },
    { text: '自由文本答案', optionLabel: null },
  ]);
  assert.equal(r.answers.some((a) => a.text === '旧答案' || a.text === 'not-an-ask'), false);
  assert.equal(r.answerSources.length, 1);
  assert.equal(r.answerSources[0].kind, 'ask-result');
  assert.equal(r.answerSources[0].callId, 'ask-1');
  assert.equal(r.answerSources[0].seq, 7);
  // Parsing helpers.
  assert.deepEqual(parseAskUserResultText('{"answers":[{"id":"q","selected":["a"]}]}'), [{ id: 'q', selected: ['a'] }]);
  assert.equal(parseAskUserResultText('not json'), null);
  assert.equal(parseAskUserResultText('{"foo":1}'), null);
  assert.deepEqual(answersFromAskUserQuestion([{ selected: ['x'], custom: ' y ' }]), [{ text: 'x', optionLabel: 'x' }, { text: ' y ', optionLabel: null }]);
  // Answers before the boundary of the running call (asks that happened after call-now) do not count for call-now.
  const early = collectAuthorityFromEvents(events, { callId: 'call-now' });
  assert.equal(early.utterance, U);
  assert.deepEqual(early.answers, []);
});

test('TEST-DSH-A8-04: timed user-question-reply messages are parsed as answers (not as the authoritative utterance); malformed replies ignored', () => {
  const reply = {
    kind: 'answer_to_pending_question',
    tool: 'ask_user_question',
    callId: 'ask-timed',
    questions: [{ id: 'q1', question: 'Q', options: [{ label: 'faithful' }] }],
    answers: [{ id: 'q1', selected: ['faithful'], custom: '说明' }],
  };
  const events = [
    userMessageEvent(1, U),
    questionReplyEvent(2, 'ask-timed', JSON.stringify(reply)),
    questionReplyEvent(3, 'ask-bad', '{"kind":"answer_to_pending_question","answers":"nope"}'),
    questionReplyEvent(4, 'ask-bad2', 'not json'),
    toolCallEvent(5, 'call-now'),
  ];
  const r = collectAuthorityFromEvents(events, { callId: 'call-now' });
  assert.equal(r.utterance, U, 'a user-question-reply is not a real user utterance');
  // questionReplyEvent(2) is after the real user message (index 0) and before the boundary → included.
  assert.deepEqual(r.answers, [{ text: 'faithful', optionLabel: 'faithful' }, { text: '说明', optionLabel: null }]);
  assert.equal(r.answerSources.length, 1);
  assert.equal(r.answerSources[0].kind, 'question-reply');
  assert.equal(r.answerSources[0].callId, 'ask-timed');
  const parsed = parseUserQuestionReplyText(JSON.stringify(reply));
  assert.equal(parsed.callId, 'ask-timed');
  assert.equal(parseUserQuestionReplyText('{"kind":"other"}'), null);
});

test('TEST-DSH-A8-05: readSessionAuthority uses session.readEvents (async) with snapshotEvents fallback; failures never throw and yield authority none', async () => {
  const events = [userMessageEvent(1, U), toolCallEvent(2, 'c1')];
  const agent = { session: { readEvents: async () => events } };
  let r = await readSessionAuthority(agent, { callId: 'c1' });
  assert.equal(r.utterance, U);
  assert.equal(r.authority, 'session-log');
  assert.equal(r.boundarySeq, 2);
  // snapshotEvents fallback
  let calledS = 0;
  const agent2 = { session: { snapshotEvents: () => { calledS += 1; return events; } } };
  r = await readSessionAuthority(agent2);
  assert.equal(r.utterance, U);
  assert.equal(calledS, 1);
  // no session / no event API
  assert.equal((await readSessionAuthority(null)).authority, 'none');
  assert.equal((await readSessionAuthority({ session: {} })).reason, 'session-events-unavailable');
  // readEvents throws → none, no throw
  const agent3 = { session: { readEvents: async () => { throw new Error('log corrupted'); } } };
  r = await readSessionAuthority(agent3);
  assert.equal(r.utterance, null);
  assert.equal(r.authority, 'none');
  assert.equal(r.reason, 'session-read-failed');
  assert.match(r.error, /log corrupted/);
});

test('TEST-DSH-A8-06: end-to-end — pure NL first call asks (needs_input, no run); after ask_user_question answers are persisted in the session log, the second call is grounded as user_answer by the host answers and starts', async () => {
  const ws = makeWorkspace('mw-a8-e2e-');
  try {
    // First call: only preset + sources are grounded in the user's utterance; critical fields are missing.
    const events = [
      userMessageEvent(1, '用 custom-template 处理 sources 里的资料'),
      toolCallEvent(2, 'call-1', 'materials_start'),
    ];
    const env = makeToolEnv({ workspace: ws, events });
    apply(env.ctx);
    const firstProv = {
      preset: { source: 'nl', evidence: { quote: 'custom-template' } },
      sources: { source: 'nl', evidence: { quote: 'sources' } },
    };
    const first = await env.tools.materials_start.execute({ source: 'nl', candidate: { preset: 'custom-template', sources: ['sources'] }, provenance: firstProv }, env.execFor(env.agent, 'call-1'));
    assert.equal(first.ok, true, first.text);
    assert.equal(first.status, 'needs_input');
    assert.equal(first.authority, 'session-log');
    assert.equal(first.authorityUnavailable, false);
    assert.equal(first.pendingQuestions.length > 0, true);
    const pendingFields = first.pendingQuestions.map((q) => q.field);
    for (const field of ['mode', 'operations', 'deliverable.structure', 'acceptance']) {
      assert.ok(pendingFields.includes(field), `expected pending ${field}; got ${pendingFields.join(',')}`);
    }
    assert.equal(fs.existsSync(path.join(ws, '_dsh', 'runs')), false);

    // The assistant asked ask_user_question (persisted as tool/call + tool/result) and the human answered.
    const askAnswers = [
      { id: 'q-mode', selected: ['faithful'] },
      { id: 'q-ops', selected: ['understand', 'organize'] },
      { id: 'q-format', selected: ['md'] },
      { id: 'q-structure', selected: ['第一部分 概述'] },
      { id: 'q-accept', selected: ['覆盖核心结论'] },
    ];
    events.push(toolCallEvent(3, 'ask-1', 'ask_user_question'));
    events.push(askResultEvent(4, 'ask-1', askAnswers));
    events.push(toolCallEvent(5, 'call-2', 'materials_start'));

    const candidate = {
      preset: 'custom-template', sources: ['sources'], mode: 'faithful', operations: ['understand', 'organize'],
      format: 'md', structure: ['第一部分 概述'], acceptance: ['覆盖核心结论'],
    };
    const provenance = {
      ...firstProv,
      mode: { source: 'user_answer', evidence: { quote: 'faithful' } },
      operations: { source: 'user_answer', evidence: { quote: 'understand,organize' } },
      format: { source: 'user_answer', evidence: { quote: 'md' } },
      structure: { source: 'user_answer', evidence: { quote: '第一部分 概述' } },
      acceptance: { source: 'user_answer', evidence: { quote: '覆盖核心结论' } },
    };
    const answers = [
      { field: 'mode', value: 'faithful' },
      { field: 'operations', value: ['understand', 'organize'] },
      { field: 'format', value: 'md' },
      { field: 'structure', value: ['第一部分 概述'] },
      { field: 'acceptance', value: ['覆盖核心结论'] },
    ];
    const second = await env.tools.materials_start.execute({ source: 'nl', candidate, provenance, answers }, env.execFor(env.agent, 'call-2'));
    assert.equal(second.ok, true, second.text);
    assert.equal(second.status, 'started');
    assert.equal(second.authority, 'session-log');
    assert.equal(second.authorityUnavailable, false);
    assert.ok(second.runId);
    assert.equal(second.next.tool, 'materials_approve');
    assert.equal(second.next.gate, 'requirement');
    const req = readJson(path.join(ws, 'requirements', `${second.runId}.json`));
    assert.equal(req.mode, 'faithful');
    assert.equal(req.provenance.mode.source, 'user_answer');
    assert.equal(req.provenance.operations.source, 'user_answer');
    assert.equal(req.provenance['deliverable.format'].source, 'user_answer');
    assert.equal(req.sources.dirs[0], 'sources');
    // request.json records the host authority answers (labels) as evidence.
    const request = readJson(path.join(ws, '_dsh', 'runs', second.runId, '.workflow', 'request.json'));
    assert.equal(request.source, 'nl');
    assert.equal(request.evidence.authority.source, 'session-log');
    assert.ok(request.evidence.authority.answers.some((a) => a.optionLabel === 'faithful'));
    assert.ok(request.evidence.authority.answers.some((a) => a.optionLabel === '第一部分 概述'));
    assert.equal(request.evidence.authority.answerSources[0].kind, 'ask-result');
    // Single run created; only one requirement.
    assert.equal(fs.readdirSync(path.join(ws, '_dsh', 'runs')).filter((d) => !d.startsWith('.')).length, 1);
    assert.equal(fs.readdirSync(path.join(ws, 'requirements')).filter((f) => f.endsWith('.json')).length, 1);
  } finally {
    cleanup(ws);
  }
});
