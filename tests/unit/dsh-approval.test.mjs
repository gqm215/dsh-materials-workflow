// DSH adapter: human approval through userQuestions — exact option id/label
// mapping, conservative free text, cancellation/timeout/provider errors and
// state invariance, end-to-end via materials_approve.
// TEST-DSH-APPROVAL-01…07
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { apply } from '../../index.js';
import {
  APPROVAL_OPTIONS,
  buildOptionLookup,
  toAskQuestion,
  mapApprovalAnswer,
  mapAskError,
  createAskHumanAdapter,
} from '../../src/dsh/approval.js';
import {
  makeWorkspace,
  cleanup,
  readJson,
  makeToolEnv,
  makeUserQuestions,
  userQuestionsError,
  GENERAL_REFINE_YES,
  listIntake,
} from './dsh-helpers.mjs';
import { handleSlashCommand } from '../../src/dsh/commands.js';

const Q = (overrides = {}) => ({
  id: 'Q-APR-confirm-requirement-APR-0001',
  question: '请确认需求单是否可以继续？',
  header: '需求确认',
  options: APPROVAL_OPTIONS.map((o) => ({ ...o })),
  ...overrides,
});

const resp = (id, selected, custom) => ({
  answers: [{ id, ...(selected !== undefined ? { selected } : {}), ...(custom !== undefined ? { custom } : {}) }],
});

test('TEST-DSH-APPROVAL-01: exact option id/label → decision; free text never approves; multi/unknown selected → conservative reject', () => {
  const q = Q();
  const id = q.id;
  // fixed labels
  let m = mapApprovalAnswer(resp(id, ['批准并继续']), q);
  assert.equal(m.decision, 'approve');
  assert.equal(m.optionId, 'approve');
  assert.equal(m.note, null);
  assert.deepEqual(m.rawAnswer, { id, selected: ['批准并继续'] });
  m = mapApprovalAnswer(resp(id, ['驳回并修改']), q);
  assert.equal(m.decision, 'reject');
  assert.equal(m.optionId, 'reject');
  // exact ids also accepted (in case a host/provider echoes ids instead of labels)
  assert.equal(mapApprovalAnswer(resp(id, ['approve']), q).decision, 'approve');
  assert.equal(mapApprovalAnswer(resp(id, ['reject']), q).decision, 'reject');
  // fixed label with trailing punctuation/whitespace/case differences
  assert.equal(mapApprovalAnswer(resp(id, [' 批准并继续。 ']), q).decision, 'approve');
  // selected option + free text: decision from the option, free text only as note.
  m = mapApprovalAnswer(resp(id, ['批准并继续'], '请加快进度'), q);
  assert.equal(m.decision, 'approve');
  assert.match(m.note, /请加快进度/);
  assert.deepEqual(m.rawAnswer, { id, selected: ['批准并继续'], custom: '请加快进度' });

  // Free text alone is NEVER an approval — even if it literally contains "批准"/"同意"/"通过" or the exact label.
  for (const free of ['我同意，批准', '通过', '批准并继续', '驳回并修改', 'approve', 'yes']) {
    m = mapApprovalAnswer(resp(id, [], free), q);
    assert.equal(m.decision, 'reject', `free text must not approve: ${free}`);
    assert.equal(m.optionId, null);
    assert.match(m.note, /自由文本未匹配固定审批选项/);
    assert.equal(m.rawAnswer.custom, free);
  }
  // Unknown selected option → conservative reject.
  m = mapApprovalAnswer(resp(id, ['随便选一个']), q);
  assert.equal(m.decision, 'reject');
  assert.match(m.note, /所选选项未匹配固定审批选项/);
  // Multiple selected options → conservative reject.
  m = mapApprovalAnswer(resp(id, ['批准并继续', '驳回并修改']), q);
  assert.equal(m.decision, 'reject');
  assert.match(m.note, /同时选择了多个选项/);
  // Lookup includes both id and label keys; no substring matching.
  const lookup = buildOptionLookup(q.options);
  assert.equal(lookup.get('label:批准并继续').decision, 'approve');
  assert.equal(lookup.get('id:approve').decision, 'approve');
  assert.equal(lookup.has('label:批准'), false);
  assert.equal(lookup.has('label:请批准并继续'), false);
});

test('TEST-DSH-APPROVAL-02: empty / cancelled / mismatched answers throw HUMAN_ANSWER_EMPTY (no record, no advance)', () => {
  const q = Q();
  const cases = [
    null,
    undefined,
    {},
    { answers: [] },
    resp(q.id, [], ''),
    resp(q.id, [], '   '),
    resp(q.id, []),
    { answers: [{ id: 'other-a', selected: ['批准并继续'] }, { id: 'other-b', selected: ['批准并继续'] }] },
  ];
  for (const case_ of cases) {
    assert.throws(() => mapApprovalAnswer(case_, q), (err) => err.code === 'HUMAN_ANSWER_EMPTY', JSON.stringify(case_));
  }
  // A single answer without matching id is tolerated only when there is exactly one answer.
  assert.equal(mapApprovalAnswer(resp('different-id', ['批准并继续']), q).decision, 'approve');
});

test('TEST-DSH-APPROVAL-03: toAskQuestion passes only label/description options (no protocol ids), keeps id/question/header; ask adapter passes agent + signal and marks via=userQuestions', async () => {
  const q = Q();
  const ask = toAskQuestion(q);
  assert.equal(ask.id, q.id);
  assert.equal(ask.question, q.question);
  assert.equal(ask.header, q.header);
  assert.deepEqual(ask.options, [{ label: '批准并继续' }, { label: '驳回并修改' }]);
  assert.equal('id' in ask.options[0], false, 'AskUserQuestionOption has no id on the wire');
  assert.equal('multiSelect' in ask, false);
  const fallback = toAskQuestion({ question: 'Q', options: [] });
  assert.equal(fallback.id, 'materials-approval');
  assert.equal(fallback.options.length, 2);

  const calls = [];
  const agent = { id: 'a1', session: { id: 'a1' } };
  const signal = new AbortController().signal;
  const uq = {
    calls,
    async ask(request) {
      calls.push(request);
      return resp(request.questions[0].id, ['批准并继续']);
    },
  };
  const askHuman = createAskHumanAdapter({ userQuestions: uq, agent, signal });
  assert.equal(askHuman.via, 'userQuestions');
  const mapped = await askHuman(q);
  assert.equal(mapped.decision, 'approve');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].questions, [ask]);
  assert.equal(calls[0].agent, agent);
  assert.equal(calls[0].signal, signal);
  // Missing channel / agent → APPROVAL_CHANNEL_UNAVAILABLE (thrown only when asked).
  const noChannel = createAskHumanAdapter({ userQuestions: null, agent });
  await assert.rejects(() => noChannel(q), (err) => err.code === 'APPROVAL_CHANNEL_UNAVAILABLE');
  const noAgent = createAskHumanAdapter({ userQuestions: uq, agent: null });
  await assert.rejects(() => noAgent(q), (err) => err.code === 'APPROVAL_CHANNEL_UNAVAILABLE');
});

test('TEST-DSH-APPROVAL-04: userQuestions errors map — cancel/abort/timeout → HUMAN_ANSWER_EMPTY; NO_PROVIDER / non-live / delegated / provider failure → APPROVAL_CHANNEL_UNAVAILABLE', async () => {
  for (const code of ['ASK_CANCELLED', 'ASK_ABORTED', 'ASK_TIMED_OUT']) {
    const mapped = mapAskError(userQuestionsError(code));
    assert.equal(mapped.code, 'HUMAN_ANSWER_EMPTY', code);
    assert.match(mapped.message, new RegExp(code));
  }
  for (const code of ['NO_PROVIDER', 'CALLER_NOT_LIVE', 'DELEGATED_CALLER', 'APPROVAL_CHANNEL_UNAVAILABLE']) {
    const mapped = mapAskError(userQuestionsError(code));
    assert.equal(mapped.code, 'APPROVAL_CHANNEL_UNAVAILABLE', code);
  }
  const generic = mapAskError(new Error('provider exploded'));
  assert.equal(generic.code, 'APPROVAL_CHANNEL_UNAVAILABLE');
  assert.match(generic.message, /provider exploded/);
  // createAskHumanAdapter maps ask rejections.
  const make = (err) => createAskHumanAdapter({
    userQuestions: { ask: async () => { throw err; } },
    agent: { id: 'a' },
  });
  for (const [err, code] of [
    [userQuestionsError('NO_PROVIDER'), 'APPROVAL_CHANNEL_UNAVAILABLE'],
    [userQuestionsError('DELEGATED_CALLER'), 'APPROVAL_CHANNEL_UNAVAILABLE'],
    [userQuestionsError('ASK_ABORTED'), 'HUMAN_ANSWER_EMPTY'],
    [userQuestionsError('ASK_TIMED_OUT'), 'HUMAN_ANSWER_EMPTY'],
  ]) {
    const fn = make(err);
    // eslint-disable-next-line no-await-in-loop
    await assert.rejects(() => fn(Q()), (e) => e.code === code);
  }
});

async function startRunForApproval(ws, uqScript, opts = {}) {
  const uq = makeUserQuestions(uqScript);
  const env = makeToolEnv({ workspace: ws, userQuestions: uq });
  apply(env.ctx);
  const command = await handleSlashCommand(env.ctx, { agent: env.agent, rawInput: GENERAL_REFINE_YES, commandId: 'cmd-ap', attachments: [], signal: env.exec.signal }, { command: 'general-refine' });
  assert.equal(command.kind, 'success', command.text);
  const requestId = listIntake(ws)[0].replace(/\.json$/, '');
  const started = await env.tools.materials_start.execute({ commandRequestId: requestId }, env.exec);
  assert.equal(started.ok, true, started.text);
  return { env, uq, runId: started.runId };
}

function stateOf(ws, runId) {
  return readJson(path.join(ws, '_dsh', 'runs', runId, '.workflow', 'state.json'));
}

test('TEST-DSH-APPROVAL-05: end-to-end approve with the exact option records a human approval (via userQuestions) and advances the stage; question carries fixed labels only', async () => {
  const ws = makeWorkspace('mw-ap-05-');
  try {
    const { env, uq, runId } = await startRunForApproval(ws, (req) => resp(req.questions[0].id, ['批准并继续'], '同意按计划推进'));
    const r = await env.tools.materials_approve.execute({ run: runId, expectedRevision: 1, stage: 'confirm-requirement' }, env.exec);
    assert.equal(r.ok, true, r.text);
    assert.equal(r.decision, 'approve');
    assert.equal(r.gate, 'requirement');
    assert.equal(r.revision, 2);
    assert.equal(r.replayed, false);
    assert.equal(r.approvalId, 'APR-0001');
    assert.match(r.text, /人工决定：批准/);
    assert.match(r.text, /精确 id\/label/);
    assert.equal(r.next.tool, 'materials_submit');
    // Ask request shape.
    assert.equal(uq.calls.length, 1);
    const ask = uq.calls[0];
    assert.equal(ask.questions.length, 1);
    assert.equal(ask.questions[0].id, 'Q-APR-confirm-requirement-APR-0001');
    assert.equal(ask.questions[0].header, '需求确认门');
    assert.deepEqual(ask.questions[0].options, [{ label: '批准并继续' }, { label: '驳回并修改' }]);
    assert.equal(ask.agent, env.agent);
    assert.ok(ask.signal instanceof AbortSignal);
    // State: human attestation is only because the answer came through userQuestions.
    const state = stateOf(ws, runId);
    assert.equal(state.revision, 2);
    assert.equal(state.stages[1].status, 'done');
    assert.equal(state.currentStageIndex, 2);
    assert.equal(state.approvalRecords.length, 1);
    const rec = state.approvalRecords[0];
    assert.equal(rec.decision, 'approve');
    assert.equal(rec.optionId, 'approve');
    assert.equal(rec.decidedBy, 'human');
    assert.equal(rec.actor.via, 'userQuestions');
    assert.equal(rec.actor.sessionId, 'ses_owner');
    assert.equal(rec.gate, 'requirement');
    assert.equal(rec.stageId, 'confirm-requirement');
    assert.equal(rec.rawAnswer.custom, '同意按计划推进');
    assert.deepEqual(rec.rawAnswer.selected, ['批准并继续']);
    assert.match(rec.note, /同意按计划推进/);
    assert.equal(rec.confirms.includes('requirement'), true);
    assert.ok(rec.subjectHash);
    assert.equal(state.confirmations.requirement.status, 'confirmed');
    // Approve again at the non-approval stage → APPROVAL_NOT_APPLICABLE, uq not called again.
    const again = await env.tools.materials_approve.execute({ run: runId, expectedRevision: 2 }, env.exec);
    assert.equal(again.ok, false);
    assert.equal(again.code, 'APPROVAL_NOT_APPLICABLE');
    assert.equal(uq.calls.length, 1);
  } finally {
    cleanup(ws);
  }
});

test('TEST-DSH-APPROVAL-06: free text only → conservative reject recorded with note (not approve); selected reject at requirement gate → stay with attempts+1; rejected record is human-attested', async () => {
  // (a) free text containing "同意"/"批准" must not approve.
  {
    const ws = makeWorkspace('mw-ap-06a-');
    try {
      const { env, runId } = await startRunForApproval(ws, (req) => resp(req.questions[0].id, [], '我同意，批准并继续吧'));
      const r = await env.tools.materials_approve.execute({ run: runId, expectedRevision: 1 }, env.exec);
      assert.equal(r.ok, true, r.text);
      assert.equal(r.decision, 'reject');
      assert.equal(r.action, 'stay');
      assert.equal(r.next.tool, 'materials_approve');
      assert.match(r.text, /人工决定：驳回/);
      const state = stateOf(ws, runId);
      assert.equal(state.approvalRecords.length, 1);
      const rec = state.approvalRecords[0];
      assert.equal(rec.decision, 'reject');
      assert.equal(rec.decidedBy, 'human');
      assert.equal(rec.actor.via, 'userQuestions');
      assert.match(rec.note, /自由文本未匹配固定审批选项，保守按驳回处理：我同意，批准并继续吧/);
      assert.equal(rec.stageId, 'confirm-requirement');
      assert.equal(state.stages[1].status, 'current');
      assert.equal(state.stages[1].attempts, 1);
      assert.equal(state.stages[1].lastOutcome, 'rejected');
      assert.equal(state.currentStageIndex, 1);
      assert.equal(state.confirmations.requirement.status, 'pending');
    } finally {
      cleanup(ws);
    }
  }
  // (b) explicit reject option at requirement gate (onReject: stay).
  {
    const ws = makeWorkspace('mw-ap-06b-');
    try {
      const { env, runId } = await startRunForApproval(ws, (req) => resp(req.questions[0].id, ['驳回并修改']));
      const r = await env.tools.materials_approve.execute({ run: runId, expectedRevision: 1 }, env.exec);
      assert.equal(r.ok, true, r.text);
      assert.equal(r.decision, 'reject');
      assert.equal(r.action, 'stay');
      const rec = stateOf(ws, runId).approvalRecords[0];
      assert.equal(rec.decision, 'reject');
      assert.equal(rec.optionId, 'reject');
      assert.equal(rec.actor.via, 'userQuestions');
    } finally {
      cleanup(ws);
    }
  }
});

test('TEST-DSH-APPROVAL-07: no state change on cancel/timeout/NO_PROVIDER/missing channel/non-owner/stale; ask is not called when role/CAS fails first', async () => {
  // (a) ASK_ABORTED → HUMAN_ANSWER_EMPTY, no record, revision unchanged.
  {
    const ws = makeWorkspace('mw-ap-07a-');
    try {
      const { env, uq, runId } = await startRunForApproval(ws, () => { throw userQuestionsError('ASK_ABORTED', 'aborted'); });
      const before = stateOf(ws, runId);
      const r = await env.tools.materials_approve.execute({ run: runId, expectedRevision: 1 }, env.exec);
      assert.equal(r.ok, false);
      assert.equal(r.code, 'HUMAN_ANSWER_EMPTY');
      assert.match(r.text, /HUMAN_ANSWER_EMPTY/);
      const after = stateOf(ws, runId);
      assert.equal(after.revision, before.revision);
      assert.equal(after.approvalRecords.length, 0);
      assert.equal(after.currentStageIndex, before.currentStageIndex);
      assert.equal(uq.calls.length, 1);
    } finally {
      cleanup(ws);
    }
  }
  // (b) ASK_TIMED_OUT → HUMAN_ANSWER_EMPTY; NO_PROVIDER → APPROVAL_CHANNEL_UNAVAILABLE; both leave state unchanged.
  for (const [code, expected] of [['ASK_TIMED_OUT', 'HUMAN_ANSWER_EMPTY'], ['NO_PROVIDER', 'APPROVAL_CHANNEL_UNAVAILABLE'], ['CALLER_NOT_LIVE', 'APPROVAL_CHANNEL_UNAVAILABLE'], ['DELEGATED_CALLER', 'APPROVAL_CHANNEL_UNAVAILABLE']]) {
    const ws = makeWorkspace(`mw-ap-07-${code}-`);
    try {
      const { env, runId } = await startRunForApproval(ws, () => { throw userQuestionsError(code, code); });
      const before = stateOf(ws, runId);
      const r = await env.tools.materials_approve.execute({ run: runId, expectedRevision: 1 }, env.exec);
      assert.equal(r.ok, false, code);
      assert.equal(r.code, expected, code);
      const after = stateOf(ws, runId);
      assert.equal(after.revision, before.revision, code);
      assert.equal(after.approvalRecords.length, 0, code);
      assert.equal(after.currentStageIndex, 1, code);
      assert.equal(after.confirmations.requirement.status, 'pending', code);
    } finally {
      cleanup(ws);
    }
  }
  // (c) no userQuestions service at all → APPROVAL_CHANNEL_UNAVAILABLE, state unchanged.
  {
    const ws = makeWorkspace('mw-ap-07c-');
    try {
      const { env, runId } = await startRunForApproval(ws, () => ({ answers: [] }));
      env.ctx.get = ((orig) => (name) => (name === 'userQuestions' ? null : orig(name)))(env.ctx.get.bind(env.ctx));
      const before = stateOf(ws, runId);
      const r = await env.tools.materials_approve.execute({ run: runId, expectedRevision: 1 }, env.exec);
      assert.equal(r.ok, false);
      assert.equal(r.code, 'APPROVAL_CHANNEL_UNAVAILABLE');
      assert.match(r.message, /审批通道不可用|APPROVAL_CHANNEL_UNAVAILABLE/);
      const after = stateOf(ws, runId);
      assert.equal(after.revision, 1);
      assert.equal(after.approvalRecords.length, 0);
      assert.equal(after.currentStageIndex, 1);
      assert.equal(before.revision, 1);
    } finally {
      cleanup(ws);
    }
  }
  // (d) no owning agent → APPROVAL_CHANNEL_UNAVAILABLE.
  {
    const ws = makeWorkspace('mw-ap-07d-');
    try {
      const { env, runId } = await startRunForApproval(ws, () => ({ answers: [] }));
      const r = await env.tools.materials_approve.execute({ run: runId, expectedRevision: 1 }, { callId: 'c', signal: new AbortController().signal });
      assert.equal(r.ok, false);
      assert.equal(r.code, 'APPROVAL_CHANNEL_UNAVAILABLE');
      assert.equal(stateOf(ws, runId).approvalRecords.length, 0);
    } finally {
      cleanup(ws);
    }
  }
  // (e) non-owner: NOT_RUN_OWNER, ask NOT called even when a channel exists.
  {
    const ws = makeWorkspace('mw-ap-07e-');
    try {
      const { env, uq, runId } = await startRunForApproval(ws, () => ({ answers: [] }));
      const other = { id: 'ses_intruder', session: { id: 'ses_intruder', header: { cwd: ws, origin: 'main' }, readEvents: async () => [] } };
      const r = await env.tools.materials_approve.execute({ run: runId, expectedRevision: 1 }, env.execFor(other, 'c-x'));
      assert.equal(r.ok, false);
      assert.equal(r.code, 'NOT_RUN_OWNER');
      assert.equal(uq.calls.length, 0);
      assert.equal(stateOf(ws, runId).approvalRecords.length, 0);
    } finally {
      cleanup(ws);
    }
  }
  // (f) stale expectedRevision: STALE_STATE, ask NOT called, no record.
  {
    const ws = makeWorkspace('mw-ap-07f-');
    try {
      const { env, uq, runId } = await startRunForApproval(ws, () => ({ answers: [] }));
      const r = await env.tools.materials_approve.execute({ run: runId, expectedRevision: 99 }, env.exec);
      assert.equal(r.ok, false);
      assert.equal(r.code, 'STALE_STATE');
      assert.equal(uq.calls.length, 0);
      assert.equal(stateOf(ws, runId).approvalRecords.length, 0);
    } finally {
      cleanup(ws);
    }
  }
});
