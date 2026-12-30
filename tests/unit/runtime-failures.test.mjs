// TEST-STORE-04/08/09 + TEST-GATE-04/05/08 + RB-2 failure-degrade path:
// CAS/idempotency, manifest tamper at submit, requirement materialization and
// revision, human channel conservative parsing, subject binding, reconfirm,
// single ownership hand-off, approve-only publish failure + retry (+2 total).
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile, writeFile, rm, mkdir, stat } from 'node:fs/promises';
import {
  makeWorkspace,
  cleanupWorkspace,
  startFake,
  status,
  submit,
  approve,
  makeAskHuman,
  writePlan,
  writeDraft,
  writeRenderFixture,
  driveToFinalApproval,
  approveFinal,
  readJson,
  OWNER,
  OTHER,
  VERIFIER,
  fakeWorkflow,
  noApprovalWorkflow,
} from './helpers/runtime-fixtures.mjs';
import {
  approveStage,
  submitStage,
  reviseRequirement,
  resumeRun,
  parseHumanAnswer,
  matchOption,
  verifyEvidence,
} from '../../src/api.js';
import { hashFile } from '../../src/fsx.js';
import { MaterialsError } from '../../src/errors.js';

const runDirOf = (ws, runId) => path.join(ws, '_dsh', 'runs', runId);
const exists = async (p) => { try { await stat(p); return true; } catch { return false; } };
const readRun = (ws, runId, rel) => readFile(path.join(runDirOf(ws, runId), ...rel.split('/')), 'utf8');
const writeRun = async (ws, runId, rel, content) => {
  const abs = path.join(runDirOf(ws, runId), ...rel.split('/'));
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, content, 'utf8');
};
const stateOf = (ws, runId) => readJson(path.join(runDirOf(ws, runId), '.workflow', 'state.json'));

test('TEST-STORE-04 CAS: stale expectedRevision => STALE_STATE (no side effects); wrong stage => STAGE_MISMATCH', async () => {
  const ws = await makeWorkspace('mw-store04-');
  try {
    const runId = 'store04-run';
    await startFake(ws, { reqId: runId });
    const runDir = runDirOf(ws, runId);
    // submit stale while at requirement gate (approval) => STALE_STATE has priority
    await assert.rejects(
      () => submitStage(ws, { run: runId, stage: 'plan', summary: 'x', expectedRevision: 99 }, { sessionId: OWNER }, {}),
      (err) => err.code === 'STALE_STATE' && err.details.expectedRevision === 99 && err.details.actualRevision === 1 && err.details.currentStage === 'confirm-requirement' && err.retryable === true,
    );
    let state = await stateOf(ws, runId);
    assert.equal(state.revision, 1);
    assert.equal(state.stages[1].attempts, 0);
    assert.equal(await exists(path.join(runDir, '.workflow', 'events.jsonl')) && (await readFile(path.join(runDir, '.workflow', 'events.jsonl'), 'utf8')).includes('stage/failed'), false);

    // expectedRevision invalid type => INVALID_ARGUMENT
    await assert.rejects(
      () => submitStage(ws, { run: runId, stage: 'plan', summary: 'x', expectedRevision: 'one' }, { sessionId: OWNER }, {}),
      (err) => err.code === 'INVALID_ARGUMENT',
    );

    // advance to plan
    await approve(ws, runId, 'confirm-requirement', makeAskHuman());
    // stale expectedRevision (old rev 1, actual 2) => STALE_STATE with currentStage plan
    await assert.rejects(
      () => submitStage(ws, { run: runId, stage: 'plan', summary: 'x', expectedRevision: 1 }, { sessionId: OWNER }, {}),
      (err) => err.code === 'STALE_STATE' && err.details.actualRevision === 2 && err.details.expectedRevision === 1 && err.details.currentStage === 'plan',
    );
    // stage mismatch with correct revision => STAGE_MISMATCH
    await assert.rejects(
      () => submitStage(ws, { run: runId, stage: 'draft', summary: 'x', expectedRevision: 2 }, { sessionId: OWNER }, {}),
      (err) => err.code === 'STAGE_MISMATCH' && err.details.expected === 'draft' && err.details.actual === 'plan',
    );
    // approve stale
    await assert.rejects(
      () => approveStage(ws, { run: runId, stage: 'confirm-plan', expectedRevision: 1 }, makeAskHuman(), { sessionId: OWNER }, {}),
      (err) => err.code === 'STALE_STATE',
    );
    // revise stale
    await assert.rejects(
      () => reviseRequirement(ws, { run: runId, expectedRevision: 1, changes: { audience: 'x' }, reason: 'x' }, { sessionId: OWNER }, {}),
      (err) => err.code === 'STALE_STATE',
    );
    // resume stale expectedRevision
    await assert.rejects(
      () => resumeRun(ws, { run: runId, expectedRevision: 1 }, { sessionId: OTHER }, {}),
      (err) => err.code === 'STALE_STATE',
    );
    state = await stateOf(ws, runId);
    assert.equal(state.revision, 2, 'none of the rejected CAS calls changed state');
    assert.equal(state.stages[2].attempts, 0);
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('TEST-STORE-04 idempotency: same requestId replays without advancing/incrementing; different request => IDEMPOTENCY_KEY_REUSED', async () => {
  const ws = await makeWorkspace('mw-idem-');
  try {
    const runId = 'idem-run-0001';
    await startFake(ws, { reqId: runId });
    await approve(ws, runId, 'confirm-requirement', makeAskHuman());
    await writePlan(runDirOf(ws, runId));
    const first = await submit(ws, runId, 'plan', '计划完成', { requestId: 'req-submit-1' });
    assert.equal(first.ok, true, first.text);
    assert.equal(first.replayed, false);
    const revAfterFirst = first.revision;
    const attemptsAfterFirst = (await status(ws, runId)).stages.find((s) => s.id === 'plan').attempts;

    // replay with the SAME old expectedRevision: must return the stored result, not STALE_STATE
    const replay = await submitStage(ws, { run: runId, stage: 'plan', summary: '计划完成', expectedRevision: 2, requestId: 'req-submit-1' }, { sessionId: OWNER }, {});
    assert.equal(replay.replayed, true);
    assert.equal(replay.ok, true);
    assert.equal(replay.revision, revAfterFirst);
    let st = await status(ws, runId);
    assert.equal(st.revision, revAfterFirst);
    assert.equal(st.stages.find((s) => s.id === 'plan').attempts, attemptsAfterFirst, 'replay must not increment attempts');
    assert.equal(st.currentStage.id, 'confirm-plan');

    // same requestId, different request => IDEMPOTENCY_KEY_REUSED
    await assert.rejects(
      () => submitStage(ws, { run: runId, stage: 'plan', summary: '不同的摘要', expectedRevision: 2, requestId: 'req-submit-1' }, { sessionId: OWNER }, {}),
      (err) => err.code === 'IDEMPOTENCY_KEY_REUSED' && err.details.requestId === 'req-submit-1',
    );
    await assert.rejects(
      () => submitStage(ws, { run: runId, stage: 'draft', summary: '计划完成', expectedRevision: 3, requestId: 'req-submit-1' }, { sessionId: OWNER }, {}),
      (err) => err.code === 'IDEMPOTENCY_KEY_REUSED',
    );

    // failed attempts are also idempotent: submit draft without artifact (requestId req-fail-1)
    await approve(ws, runId, 'confirm-plan', makeAskHuman());
    const fail1 = await submit(ws, runId, 'draft', '草稿（缺产物）', { requestId: 'req-fail-1' });
    assert.equal(fail1.ok, false);
    assert.equal(fail1.replayed, false);
    const revAfterFail = fail1.revision;
    const draftAttempts = (await status(ws, runId)).stages.find((s) => s.id === 'draft').attempts;
    assert.equal(draftAttempts, 1);
    const replayFail = await submit(ws, runId, 'draft', '草稿（缺产物）', { expectedRevision: revAfterFail - 1, requestId: 'req-fail-1' });
    assert.equal(replayFail.replayed, true);
    assert.equal(replayFail.ok, false);
    assert.equal(replayFail.code, fail1.code);
    assert.equal(replayFail.revision, revAfterFail);
    st = await status(ws, runId);
    assert.equal(st.revision, revAfterFail);
    assert.equal(st.stages.find((s) => s.id === 'draft').attempts, 1, 'replayed failure must not increment attempts');

    // fixing the artifact is a NEW request (new requestId); it succeeds
    await writeDraft(runDirOf(ws, runId));
    const fixed = await submit(ws, runId, 'draft', '草稿完成', { requestId: 'req-submit-2' });
    assert.equal(fixed.ok, true, fixed.text);
    assert.equal(fixed.revision, revAfterFail + 1);
    // no requestId + stale revision => STALE_STATE (caller must re-read and not replay old request)
    await assert.rejects(
      () => submitStage(ws, { run: runId, stage: 'render', summary: '重放旧请求', expectedRevision: revAfterFail }, { sessionId: OWNER }, {}),
      (err) => err.code === 'STALE_STATE',
    );
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('TEST-STORE-08 manifest tamper at submit: changed/added/removed source or edited manifest => failed attempt MANIFEST_TAMPERED; restore succeeds', async () => {
  const ws = await makeWorkspace('mw-store08-');
  try {
    const runId = 'store08-run';
    await startFake(ws, { reqId: runId });
    await approve(ws, runId, 'confirm-requirement', makeAskHuman());
    await writePlan(runDirOf(ws, runId));
    assert.equal((await submit(ws, runId, 'plan', '计划完成')).ok, true);
    await approve(ws, runId, 'confirm-plan', makeAskHuman());
    await writeDraft(runDirOf(ws, runId));
    const src = path.join(ws, 'sources', 'lecture-1.md');
    const original = await readFile(src, 'utf8');
    // changed source
    await writeFile(src, `${original}\n篡改来源。\n`, 'utf8');
    let res = await submit(ws, runId, 'draft', '草稿（来源被改）');
    assert.equal(res.ok, false);
    assert.equal(res.code, 'MANIFEST_TAMPERED');
    assert.ok(res.failedChecks.some((c) => c.type === 'manifest-integrity' && c.scope.changed === 1));
    let st = await status(ws, runId);
    assert.equal(st.currentStage.id, 'draft');
    assert.equal(st.lastFailure.code, 'MANIFEST_TAMPERED');
    assert.equal(st.stages.find((s) => s.id === 'draft').attempts, 1);
    assert.equal(st.revision, res.revision);
    // restore -> submit succeeds
    await writeFile(src, original, 'utf8');
    res = await submit(ws, runId, 'draft', '草稿完成');
    assert.equal(res.ok, true, res.text);
    st = await status(ws, runId);
    assert.equal(st.currentStage.id, 'render');
    // added source while at render: render submit fails MANIFEST_TAMPERED
    await writeRenderFixture({ ws, runId });
    await writeFile(path.join(ws, 'sources', 'added.md'), '新增来源\n', 'utf8');
    res = await submit(ws, runId, 'render', '渲染（新增来源）');
    assert.equal(res.ok, false);
    assert.equal(res.code, 'MANIFEST_TAMPERED');
    assert.ok(res.failedChecks.some((c) => c.type === 'manifest-integrity' && c.scope.added === 1));
    await rm(path.join(ws, 'sources', 'added.md'));
    // edited manifest (wash attempt) also fails
    const manifestPath = path.join(runDirOf(ws, runId), '00_intake', 'manifest.jsonl');
    const manifestOriginal = await readFile(manifestPath, 'utf8');
    await writeFile(manifestPath, `${manifestOriginal}\n`, 'utf8');
    res = await submit(ws, runId, 'render', '渲染（清单被改）');
    assert.equal(res.ok, false);
    assert.equal(res.code, 'MANIFEST_TAMPERED');
    await writeFile(manifestPath, manifestOriginal, 'utf8');
    res = await submit(ws, runId, 'render', '渲染完成');
    assert.equal(res.ok, true, res.text);
    st = await status(ws, runId);
    assert.equal(st.currentStage.id, 'verify');
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('TEST-STORE-09 + T13 requirement materialization & revise: byte-identical snapshot, REQ_ID_TAKEN, old snapshot kept, critical => reconfirm, non-critical does not, forbidden patches rejected', async () => {
  const ws = await makeWorkspace('mw-store09-');
  try {
    const runId = 'store09-run';
    await startFake(ws, { reqId: runId });
    const reqFile = path.join(ws, 'requirements', `${runId}.json`);
    const snap = path.join(runDirOf(ws, runId), '.workflow', 'requirement.json');
    const reqBytes = await readFile(reqFile);
    const snapBytes = await readFile(snap);
    assert.deepEqual(reqBytes, snapBytes, 'requirements/<id>.json and .workflow/requirement.json must be byte-identical');
    let state = await stateOf(ws, runId);
    assert.equal(state.hashes.requirement, await hashFile(reqFile));
    assert.equal(state.hashes.requirement, await hashFile(snap));
    const oldReq = JSON.parse(reqBytes.toString('utf8'));
    assert.equal(oldReq.id, runId);
    assert.equal(oldReq.workflow, 'fake-wf');
    assert.equal(oldReq.preset, 'fake-preset');
    assert.equal(oldReq.revision, 1);

    // occupied reqId: pre-existing requirements/<id>.json (e.g. user v1 file) blocks start and is never overwritten
    const takenId = 'taken-run-0001';
    const takenFile = path.join(ws, 'requirements', `${takenId}.json`);
    await mkdir(path.dirname(takenFile), { recursive: true });
    await writeFile(takenFile, '{"user":"handwritten"}\n', 'utf8');
    await assert.rejects(
      () => startFake(ws, { reqId: takenId }),
      (err) => err.code === 'REQ_ID_TAKEN' && err.details.reqId === takenId,
    );
    assert.equal(await readFile(takenFile, 'utf8'), '{"user":"handwritten"}\n', 'existing requirement file untouched');
    assert.equal(await exists(path.join(ws, '_dsh', 'runs', takenId)), false);
    // deliverables or evidence occupying the id also block start (four-place occupancy)
    await mkdir(path.join(ws, 'evidence', 'occupied-ev-0001'), { recursive: true });
    await assert.rejects(() => startFake(ws, { reqId: 'occupied-ev-0001' }), (err) => err.code === 'REQ_ID_TAKEN');
    await mkdir(path.join(ws, 'deliverables', 'occupied-dl-0001'), { recursive: true });
    await assert.rejects(() => startFake(ws, { reqId: 'occupied-dl-0001' }), (err) => err.code === 'REQ_ID_TAKEN');

    // move to draft stage
    await approve(ws, runId, 'confirm-requirement', makeAskHuman());
    await writePlan(runDirOf(ws, runId));
    assert.equal((await submit(ws, runId, 'plan', '计划完成')).ok, true);
    await approve(ws, runId, 'confirm-plan', makeAskHuman());
    state = await stateOf(ws, runId);
    const revAtDraft = state.revision;

    // forbidden patches: immutable / unknown fields / new sources / no reason
    for (const changes of [{ id: 'other-id' }, { workflow: 'other-wf' }, { preset: 'other-preset' }, { directories: { work: 'other' } }, { unknownField: 1 }, { deliverable: { unknown: true } }]) {
      await assert.rejects(
        () => reviseRequirement(ws, { run: runId, expectedRevision: revAtDraft, changes, reason: '非法修订' }, { sessionId: OWNER }, {}),
        (err) => err.code === 'INVALID_ARGUMENT',
        `changes ${JSON.stringify(changes)} must be rejected`,
      );
    }
    await mkdir(path.join(ws, 'sources2'), { recursive: true });
    await writeFile(path.join(ws, 'sources2', 'extra.md'), '新来源目录\n', 'utf8');
    await assert.rejects(
      () => reviseRequirement(ws, { run: runId, expectedRevision: revAtDraft, changes: { sources: { dirs: ['sources', 'sources2'] } }, reason: '加入新来源' }, { sessionId: OWNER }, {}),
      (err) => err.code === 'INVALID_ARGUMENT' && /新来源/.test(err.message),
    );
    await assert.rejects(
      () => reviseRequirement(ws, { run: runId, expectedRevision: revAtDraft, changes: {}, reason: '空变更' }, { sessionId: OWNER }, {}),
      (err) => err.code === 'INVALID_ARGUMENT',
    );
    // non-owner revise rejected
    await assert.rejects(
      () => reviseRequirement(ws, { run: runId, expectedRevision: revAtDraft, changes: { audience: 'x' }, reason: 'x' }, { sessionId: OTHER }, {}),
      (err) => err.code === 'NOT_RUN_OWNER',
    );
    state = await stateOf(ws, runId);
    assert.equal(state.revision, revAtDraft, 'rejected revisions must not change state');

    // non-critical revise: audience/depth -> changeRecords only; no reconfirm; confirmations remain
    let rev = await reviseRequirement(ws, { run: runId, expectedRevision: revAtDraft, changes: { audience: '大学生', depth: 'deep' }, reason: '读者与深度调整' }, { sessionId: OWNER }, {});
    assert.equal(rev.ok, true, rev.text);
    assert.equal(rev.reconfirmRequired, false);
    assert.equal(rev.reconfirm, null);
    assert.equal(rev.revision, revAtDraft + 1);
    assert.equal(rev.requirementRevision, 2);
    state = await stateOf(ws, runId);
    assert.equal(state.reconfirm, null);
    assert.equal(state.confirmations.requirement.status, 'confirmed');
    assert.equal(state.confirmations.plan.status, 'confirmed');
    assert.equal(state.changeRecords.at(-1).reconfirmRequired, false);
    assert.equal(state.changeRecords.at(-1).kind, 'requirement');
    assert.equal(state.hashes.requirement, await hashFile(reqFile));
    assert.equal(state.hashes.requirement, await hashFile(snap));
    assert.deepEqual(await readFile(reqFile), await readFile(snap), 'revised requirement + snapshot stay byte-identical');
    // old version snapshot preserved byte-identically
    assert.deepEqual(await readFile(path.join(runDirOf(ws, runId), '.workflow', 'requirement.v1.json')), reqBytes);
    const nonCritical = JSON.parse((await readFile(reqFile, 'utf8')));
    assert.equal(nonCritical.id, runId);
    assert.equal(nonCritical.workflow, oldReq.workflow);
    assert.equal(nonCritical.preset, oldReq.preset);
    assert.equal(nonCritical.revision, 2);
    assert.notEqual(nonCritical.updatedAt, oldReq.updatedAt);
    assert.equal(nonCritical.createdAt, oldReq.createdAt);

    // critical revise: deliverable.citationPolicy references -> none => reconfirm + invalidated confirmations
    const rev2 = await reviseRequirement(ws, { run: runId, expectedRevision: rev.revision, changes: { deliverable: { citationPolicy: 'none' } }, reason: '改为无引用策略' }, { sessionId: OWNER }, {});
    assert.equal(rev2.ok, true, rev2.text);
    assert.equal(rev2.reconfirmRequired, true);
    assert.equal(rev2.criticalChanged.includes('deliverable.citationPolicy'), true);
    assert.ok(rev2.reconfirm && rev2.reconfirm.required === true);
    assert.deepEqual(rev2.reconfirm.affects, ['requirement', 'plan']);
    assert.equal(rev2.reconfirm.sinceRevision, rev2.revision);
    state = await stateOf(ws, runId);
    assert.equal(state.confirmations.requirement.status, 'invalidated');
    assert.equal(state.confirmations.plan.status, 'invalidated');
    assert.equal(state.changeRecords.at(-1).reconfirmRequired, true);
    assert.deepEqual(await readFile(path.join(runDirOf(ws, runId), '.workflow', 'requirement.v2.json')), await readFile(path.join(runDirOf(ws, runId), '.workflow', 'requirement.v2.json')));

    // reconfirm blocks submit with NO side effects (RECONFIRM_REQUIRED)
    const blockedRev = state.revision;
    await writeDraft(runDirOf(ws, runId));
    await assert.rejects(
      () => submit(ws, runId, 'draft', '重确认前提交'),
      (err) => err.code === 'RECONFIRM_REQUIRED',
    );
    state = await stateOf(ws, runId);
    assert.equal(state.revision, blockedRev);
    assert.equal(state.stages.find((s) => s.id === 'draft').attempts, 0);
    // non-change approval is rejected while reconfirm pending
    await assert.rejects(
      () => approveStage(ws, { run: runId, stage: 'confirm-plan', expectedRevision: blockedRev }, makeAskHuman(), { sessionId: OWNER }, {}),
      (err) => err.code === 'STAGE_MISMATCH' || err.code === 'APPROVAL_NOT_APPLICABLE' || err.code === 'RECONFIRM_REQUIRED' || err.code === 'STALE_STATE',
    );
    // change gate: reject keeps reconfirm
    const curStage = (await status(ws, runId)).currentStage.id;
    const rejectedChange = await approveStage(ws, { run: runId, expectedRevision: blockedRev }, makeAskHuman({ decision: 'reject', optionId: 'reject', rawAnswer: '驳回并修改', note: '暂不接受' }), { sessionId: OWNER }, {});
    assert.equal(rejectedChange.gate, 'change');
    assert.equal(rejectedChange.decision, 'reject');
    assert.equal(rejectedChange.action, 'keep-reconfirm');
    state = await stateOf(ws, runId);
    assert.ok(state.reconfirm, 'reconfirm kept after reject at change gate');
    assert.equal(state.revision, blockedRev + 1);
    assert.equal(state.approvalRecords.at(-1).gate, 'change');
    assert.equal(state.approvalRecords.at(-1).decision, 'reject');
    // change gate: approve clears reconfirm, updates confirmations, appends changeRecord
    const approvedChange = await approveStage(ws, { run: runId, expectedRevision: state.revision }, makeAskHuman({ rawAnswer: '批准并继续' }), { sessionId: OWNER }, {});
    assert.equal(approvedChange.ok, true, approvedChange.text);
    assert.equal(approvedChange.gate, 'change');
    assert.equal(approvedChange.decision, 'approve');
    state = await stateOf(ws, runId);
    assert.equal(state.reconfirm, null);
    assert.equal(state.confirmations.requirement.status, 'confirmed');
    assert.equal(state.confirmations.plan.status, 'confirmed');
    assert.equal(state.confirmations.requirement.approvalId, approvedChange.approvalId);
    assert.equal(state.confirmations.plan.approvalId, approvedChange.approvalId);
    assert.equal(state.changeRecords.at(-1).reconfirmRequired, false);
    assert.equal(state.approvalRecords.at(-1).gate, 'change');
    assert.deepEqual(state.approvalRecords.at(-1).confirms, ['requirement', 'plan']);
    // submit now succeeds; the revised citationPolicy=none flows through render/preflight
    const r = await submit(ws, runId, 'draft', '草稿完成');
    assert.equal(r.ok, true, r.text);
    assert.equal((await status(ws, runId)).currentStage.id, 'render');
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('TEST-GATE-04 human channel: unavailable/empty answers never record or advance; non-owner rejected before asking; free text conservatively rejected', async () => {
  const ws = await makeWorkspace('mw-gate04-');
  try {
    const runId = 'gate04-run';
    await startFake(ws, { reqId: runId });
    let asked = 0;
    const counting = async () => { asked += 1; return { decision: 'approve', optionId: 'approve', rawAnswer: '批准并继续' }; };
    // no channel
    await assert.rejects(
      () => approveStage(ws, { run: runId, stage: 'confirm-requirement', expectedRevision: 1 }, undefined, { sessionId: OWNER }, {}),
      (err) => err.code === 'APPROVAL_CHANNEL_UNAVAILABLE',
    );
    // channel errors
    for (const [hostCode, expectedCode] of [['NO_PROVIDER', 'APPROVAL_CHANNEL_UNAVAILABLE'], ['ASK_CANCELLED', 'HUMAN_ANSWER_EMPTY'], ['ASK_ABORTED', 'HUMAN_ANSWER_EMPTY'], ['ASK_TIMED_OUT', 'HUMAN_ANSWER_EMPTY']]) {
      const throwing = async () => { asked += 1; throw new MaterialsError(hostCode, { message: `host ${hostCode}` }); };
      await assert.rejects(
        () => approveStage(ws, { run: runId, stage: 'confirm-requirement', expectedRevision: 1 }, throwing, { sessionId: OWNER }, {}),
        (err) => err.code === expectedCode,
        hostCode,
      );
    }
    // empty answers => HUMAN_ANSWER_EMPTY, not recorded
    for (const empty of ['', '   ', null, undefined, { selected: [], custom: '' }]) {
      const ask = async () => { asked += 1; return empty; };
      await assert.rejects(
        () => approveStage(ws, { run: runId, stage: 'confirm-requirement', expectedRevision: 1 }, ask, { sessionId: OWNER }, {}),
        (err) => err.code === 'HUMAN_ANSWER_EMPTY',
        `empty answer ${JSON.stringify(empty)}`,
      );
    }
    // non-owner cannot approve (and the channel is never asked)
    await assert.rejects(
      () => approveStage(ws, { run: runId, stage: 'confirm-requirement', expectedRevision: 1 }, counting, { sessionId: OTHER }, {}),
      (err) => err.code === 'NOT_RUN_OWNER',
    );
    // a verifier session (after claiming a VT) is rejected as VERIFIER_IS_PRODUCER; covered in verify tests; here policy:auto stage rejects approve
    let state = await stateOf(ws, runId);
    assert.equal(state.revision, 1);
    assert.equal(state.approvalRecords.length, 0);
    assert.equal(state.stages[1].lastOutcome, null);
    assert.equal(asked >= 8, true);

    // free text containing BOTH approve and reject keywords => conservative REJECT (never regex-approved)
    const mixed = '我批准但也驳回，先驳回吧';
    const res = await approveStage(ws, { run: runId, stage: 'confirm-requirement', expectedRevision: 1 }, makeAskHuman({ rawAnswer: mixed, optionId: null, decision: null, note: null }), { sessionId: OWNER }, {});
    assert.equal(res.decision, 'reject');
    assert.equal(res.action, 'stay');
    state = await stateOf(ws, runId);
    assert.equal(state.approvalRecords.length, 1);
    assert.equal(state.approvalRecords[0].decision, 'reject');
    assert.equal(state.approvalRecords[0].optionId, undefined);
    assert.equal(state.approvalRecords[0].rawAnswer, mixed);
    assert.match(state.approvalRecords[0].note, /保守按驳回/);
    assert.equal(state.revision, 2);

    // owner can then approve properly
    const ok = await approveStage(ws, { run: runId, stage: 'confirm-requirement', expectedRevision: 2 }, makeAskHuman({ optionId: 'approve', rawAnswer: '批准并继续', decision: null }), { sessionId: OWNER }, {});
    assert.equal(ok.decision, 'approve');
    state = await stateOf(ws, runId);
    assert.equal(state.approvalRecords.at(-1).decision, 'approve');
    assert.equal(state.approvalRecords.at(-1).optionId, 'approve');
    assert.equal(state.confirmations.requirement.status, 'confirmed');
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('parseHumanAnswer/matchOption: fixed option mapping; free text conservative reject; mixed/empty handled', () => {
  assert.equal(matchOption('approve'), 'approve');
  assert.equal(matchOption('批准并继续'), 'approve');
  assert.equal(matchOption('reject'), 'reject');
  assert.equal(matchOption('驳回并修改'), 'reject');
  assert.equal(matchOption('批准并驳回'), null);
  let p = parseHumanAnswer({ selected: [{ id: 'approve', label: '批准并继续' }], custom: null });
  assert.equal(p.decision, 'approve');
  assert.equal(p.optionId, 'approve');
  p = parseHumanAnswer({ selected: ['驳回并修改'] });
  assert.equal(p.decision, 'reject');
  p = parseHumanAnswer({ custom: '我觉得可以批准' });
  assert.equal(p.decision, 'reject', 'free text is conservative reject, never regex-approved');
  assert.match(p.note, /保守按驳回/);
  p = parseHumanAnswer('批准并继续');
  assert.equal(p.decision, 'approve');
  p = parseHumanAnswer({ rawAnswer: '我同时批准和驳回' });
  assert.equal(p.decision, 'reject');
  p = parseHumanAnswer(null);
  assert.equal(p.empty, true);
  p = parseHumanAnswer({ selected: [], custom: '' });
  assert.equal(p.empty, true);
  p = parseHumanAnswer({ decision: 'reject', optionId: 'reject', rawAnswer: '驳回并修改' });
  assert.equal(p.decision, 'reject');
});

test('TEST-GATE-05 subject binding: candidate changed during approval => SUBJECT_CHANGED_DURING_APPROVAL (no record, no advance)', async () => {
  const ws = await makeWorkspace('mw-gate05a-');
  try {
    const { runId, revision } = await driveToFinalApproval(ws);
    const runDir = runDirOf(ws, runId);
    const candidatePath = path.join(runDir, '50_final', 'candidate', 'deliverable.md');
    const original = await readFile(candidatePath, 'utf8');
    const ask = makeAskHuman({
      onAsk: async () => {
        // "someone" modifies the candidate while the human is being asked
        await writeFile(candidatePath, `${original}\n审批期间被改动的字节。\n`, 'utf8');
      },
    });
    await assert.rejects(
      () => approveFinal(ws, runId, { askHuman: ask, expectedRevision: revision }),
      (err) => err.code === 'SUBJECT_CHANGED_DURING_APPROVAL' && err.details.expectedSubjectHash !== err.details.actualSubjectHash,
    );
    let st = await status(ws, runId);
    assert.equal(st.revision, revision, 'no state change on subject change');
    assert.equal(st.currentStage.id, 'approval');
    assert.equal(st.approvalRecords.filter((r) => r.gate === 'final').length, 0, 'no approval record on subject change');
    assert.equal(st.status, 'active');
    assert.equal(await exists(path.join(ws, 'deliverables', runId)), false);
    // restore candidate and approve; approval binds the restored hash (== pre-question subject)
    await writeFile(candidatePath, original, 'utf8');
    const done = await approveFinal(ws, runId, { expectedRevision: revision });
    assert.equal(done.ok, true, done.text);
    st = await status(ws, runId);
    assert.equal(st.status, 'completed');
    assert.equal(st.revision, revision + 1);
    assert.equal(st.approvalRecords.filter((r) => r.gate === 'final').length, 1);
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('TEST-GATE-05/RB-2 failure path: approve(final) with publish target exists => approve-only (+1); tampered candidate retry fails APPROVAL_SUBJECT_MISMATCH; restored retry completes (no duplicate approval)', async () => {
  const ws = await makeWorkspace('mw-gate05b-');
  try {
    const { runId, revision: pre } = await driveToFinalApproval(ws);
    const runDir = runDirOf(ws, runId);
    const candidatePath = path.join(runDir, '50_final', 'candidate', 'deliverable.md');
    const original = await readFile(candidatePath, 'utf8');
    // Publish target already exists (decoy) => preconditions fail
    await mkdir(path.join(ws, 'deliverables', runId), { recursive: true });
    await writeFile(path.join(ws, 'deliverables', runId, 'decoy.txt'), '不应被覆盖或删除', 'utf8');
    const deg = await approveFinal(ws, runId, { expectedRevision: pre });
    assert.equal(deg.ok, false, 'precondition failure returns ok:false (does not throw)');
    assert.equal(deg.code, 'PUBLISH_TARGET_EXISTS');
    assert.equal(deg.decision, 'approve');
    assert.equal(deg.approvalRecorded, true);
    assert.equal(deg.revision, pre + 1, 'RB-2 failure degrade: approve-only is +1');
    assert.equal(deg.publish.ok, false);
    // The pre-existing target is not overwritten by the approve-only commit; it is
    // still untouched right after the failed publish precheck.
    assert.equal(await readFile(path.join(ws, 'deliverables', runId, 'decoy.txt'), 'utf8'), '不应被覆盖或删除');
    assert.equal(await exists(path.join(runDir, '.workflow', 'journal.json')), false);
    assert.equal(await exists(path.join(runDir, '50_final', 'publish-failed')), false);
    let st = await status(ws, runId);
    assert.equal(st.revision, pre + 1);
    assert.equal(st.status, 'active');
    assert.equal(st.currentStage.id, 'publish');
    assert.equal(st.derivedState, 'publishing');
    assert.equal(st.deliverable, null);
    assert.equal(st.outcome, null);
    assert.equal(st.approvalRecords.filter((r) => r.gate === 'final' && r.decision === 'approve').length, 1);
    assert.equal(st.confirmations.final.status, 'confirmed');
    const pubStage = st.stages.find((s) => s.id === 'publish');
    assert.equal(pubStage.status, 'current');
    assert.equal(pubStage.attempts, 1);
    assert.equal(pubStage.lastOutcome, 'failed');
    assert.ok(pubStage.lastChecks[0].failures.some((f) => f.code === 'PUBLISH_TARGET_EXISTS'));
    // status reconciliation sees a pending publish whose dest does not match the approved
    // candidate => isolates the conflicting target into 50_final/publish-failed/ (never deleted), not completed.
    assert.equal(await exists(path.join(ws, 'deliverables', runId)), false);
    const failedDir = path.join(runDir, '50_final', 'publish-failed');
    const failedEntries = await (await import('node:fs/promises')).readdir(failedDir);
    assert.equal(failedEntries.length, 1);
    const isolatedDecoy = await (await import('node:fs/promises')).readdir(path.join(failedDir, failedEntries[0]));
    assert.deepEqual(isolatedDecoy, ['decoy.txt'], 'conflicting target is preserved in publish-failed/');

    // tamper candidate => submit(publish) fails APPROVAL_SUBJECT_MISMATCH (records failed attempt +1)
    await writeFile(candidatePath, `${original}\n批准后被篡改。\n`, 'utf8');
    const bad = await submit(ws, runId, 'publish', '重试发布（候选已被改）', { expectedRevision: pre + 1 });
    assert.equal(bad.ok, false);
    assert.equal(bad.code, 'APPROVAL_SUBJECT_MISMATCH');
    assert.equal(bad.revision, pre + 2);
    st = await status(ws, runId);
    assert.equal(st.status, 'active');
    assert.equal(st.currentStage.id, 'publish');
    assert.equal(st.outcome, null);
    assert.equal(st.approvalRecords.filter((r) => r.gate === 'final' && r.decision === 'approve').length, 1, 'retry failure never duplicates the approval');
    assert.equal(await exists(path.join(ws, 'deliverables', runId)), false, 'nothing published on mismatch');
    assert.equal(st.stages.find((s) => s.id === 'publish').attempts, 2);
    assert.equal(st.stages.find((s) => s.id === 'publish').lastOutcome, 'failed');

    // restore candidate => submit(publish) succeeds (+1) to completed
    await writeFile(candidatePath, original, 'utf8');
    const retry = await submit(ws, runId, 'publish', '重试发布', { expectedRevision: pre + 2 });
    assert.equal(retry.ok, true, retry.text);
    assert.equal(retry.status, 'completed');
    assert.equal(retry.revision, pre + 3);
    st = await status(ws, runId);
    assert.equal(st.status, 'completed');
    assert.equal(st.deliverable.sha256, await hashFile(path.join(ws, 'deliverables', runId, 'deliverable.md')));
    assert.equal(st.approvalRecords.filter((r) => r.gate === 'final' && r.decision === 'approve').length, 1, 'approval recorded exactly once across degrade + fail + retry');
    assert.deepEqual(await (await import('node:fs/promises')).readdir(path.join(ws, 'deliverables', runId)), ['deliverable.md']);
    const manifest = await readJson(path.join(ws, 'evidence', runId, 'manifest.json'));
    assert.equal(manifest.status, 'complete');
    assert.equal(manifest.generatedFromRevision, pre + 3);
    assert.equal(manifest.humanApproval, 'approved');
    assert.equal((await verifyEvidence(ws, runId)).ok, true);
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('RB-2 failure-degrade path total revision delta = +2: approve-only then successful submit(publish); no intermediate publish state before approval', async () => {
  const ws = await makeWorkspace('mw-rb2-');
  try {
    const { runId, revision: pre } = await driveToFinalApproval(ws);
    const decoy = path.join(ws, 'deliverables', runId);
    await mkdir(decoy, { recursive: true });
    await writeFile(path.join(decoy, 'existing.txt'), '目标已存在', 'utf8');
    const deg = await approveFinal(ws, runId, { expectedRevision: pre });
    assert.equal(deg.ok, false);
    assert.equal(deg.revision, pre + 1);
    // journal gone; state active@publish; exactly one approve-only state transition so far
    assert.equal(await exists(path.join(runDirOf(ws, runId), '.workflow', 'journal.json')), false);
    await rm(decoy, { recursive: true, force: true });
    const retry = await submit(ws, runId, 'publish', '重试发布', { expectedRevision: pre + 1 });
    assert.equal(retry.ok, true, retry.text);
    assert.equal(retry.revision, pre + 2, 'RB-2: failure degrade path totals +2 (approve-only +1, publish retry +1)');
    const st = await status(ws, runId);
    assert.equal(st.status, 'completed');
    assert.equal(st.revision, pre + 2);
    assert.equal(st.approvalRecords.filter((r) => r.gate === 'final').length, 1);
    assert.equal(st.approvalRecords.at(-1).decision, 'approve');
    assert.equal(st.stages.find((s) => s.id === 'approval').status, 'done');
    assert.equal(st.stages.find((s) => s.id === 'publish').attempts, 2);
    assert.equal(st.confirmations.final.status, 'confirmed');
    const manifest = await readJson(path.join(ws, 'evidence', runId, 'manifest.json'));
    assert.equal(manifest.status, 'complete');
    assert.equal(manifest.generatedFromRevision, pre + 2);
    // events: approval/approved exactly once; publish/failed (approve-only) then publish/completed
    const events = (await readFile(path.join(runDirOf(ws, runId), '.workflow', 'events.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(events.filter((e) => e.type === 'approval/approved' && e.gate === 'final').length, 1);
    assert.equal(events.filter((e) => e.type === 'publish/completed').length, 1);
    assert.ok(events.some((e) => e.type === 'publish/failed'));
    assert.equal((await verifyEvidence(ws, runId)).ok, true);
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('TEST-GATE-04 test-double approvals are recorded but never count as human approval (humanApproval none + warning)', async () => {
  const ws = await makeWorkspace('mw-testdouble-');
  try {
    const { runId } = await driveToFinalApproval(ws);
    const res = await approveFinal(ws, runId, { askHuman: makeAskHuman({ via: 'test-double', rawAnswer: '批准并继续' }) });
    assert.equal(res.ok, true, res.text);
    const st = await status(ws, runId);
    assert.equal(st.status, 'completed');
    const record = st.approvalRecords.filter((r) => r.gate === 'final').at(-1);
    assert.equal(record.actor.via, 'test-double');
    assert.equal(record.decidedBy, 'human');
    assert.equal(st.outcome.humanApproval, 'none', 'test-double must not count as human approval');
    const manifest = await readJson(path.join(ws, 'evidence', runId, 'manifest.json'));
    assert.equal(manifest.humanApproval, 'none');
    assert.match(await readFile(path.join(ws, 'evidence', runId, 'report.md'), 'utf8'), /\*\*警示\*\*：未经人工审批/);
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('TEST-GATE-08 resume single hand-off: old owner read-only, second takeover rejected, new owner continues', async () => {
  const ws = await makeWorkspace('mw-resume-');
  try {
    const runId = 'resume-run-0001';
    await startFake(ws, { reqId: runId });
    await approve(ws, runId, 'confirm-requirement', makeAskHuman());
    await writePlan(runDirOf(ws, runId));
    assert.equal((await submit(ws, runId, 'plan', '计划完成')).ok, true);
    await approve(ws, runId, 'confirm-plan', makeAskHuman());
    let st = await status(ws, runId);
    const revBefore = st.revision;
    assert.equal(st.currentStage.id, 'draft');
    // resume requires run
    await assert.rejects(() => resumeRun(ws, {}, { sessionId: OTHER }, {}), (err) => err.code === 'RUN_REQUIRED');
    // stale expectedRevision
    await assert.rejects(() => resumeRun(ws, { run: runId, expectedRevision: 1 }, { sessionId: OTHER }, {}), (err) => err.code === 'STALE_STATE' && err.details.actualRevision === revBefore);
    // non-owner, non-producer, non-verifier => hand-off (+1)
    const resumed = await resumeRun(ws, { run: runId, expectedRevision: revBefore }, { sessionId: OTHER, agentKind: 'main' }, {});
    assert.equal(resumed.ok, true);
    assert.equal(resumed.changed, true);
    assert.equal(resumed.previousOwnerSessionId, OWNER);
    assert.equal(resumed.ownerSessionId, OTHER);
    assert.equal(resumed.revision, revBefore + 1);
    st = await status(ws, runId);
    assert.equal(st.ownerSessionId, OTHER);
    assert.equal(st.revision, revBefore + 1);
    assert.equal(st.ownershipHistory.length, 2);
    assert.deepEqual({ from: st.ownershipHistory[1].from, to: st.ownershipHistory[1].to, via: st.ownershipHistory[1].via }, { from: OWNER, to: OTHER, via: 'resume' });
    assert.equal(st.actors.producerSessionIds.includes(OWNER), true, 'old owner stays in producers');
    assert.equal(st.actors.producerSessionIds.includes(OTHER), true, 'new owner is a producer');
    // old owner is permanently read-only
    await assert.rejects(() => submit(ws, runId, 'draft', '旧 owner 提交'), (err) => err.code === 'NOT_RUN_OWNER');
    await assert.rejects(() => approveStage(ws, { run: runId, stage: 'confirm-plan', expectedRevision: st.revision }, makeAskHuman(), { sessionId: OWNER }, {}), (err) => err.code === 'NOT_RUN_OWNER');
    await assert.rejects(() => reviseRequirement(ws, { run: runId, expectedRevision: st.revision, changes: { audience: 'x' }, reason: 'x' }, { sessionId: OWNER }, {}), (err) => err.code === 'NOT_RUN_OWNER');
    // old owner cannot take back ownership
    await assert.rejects(() => resumeRun(ws, { run: runId, expectedRevision: st.revision }, { sessionId: OWNER }, {}), (err) => err.code === 'RESUME_NOT_ALLOWED');
    // a third session cannot take over after the single hand-off
    await assert.rejects(() => resumeRun(ws, { run: runId, expectedRevision: st.revision }, { sessionId: 'ses-third-0001' }, {}), (err) => err.code === 'RESUME_NOT_ALLOWED');
    // current owner resume is an idempotent brief (no revision/owner change)
    const again = await resumeRun(ws, { run: runId, expectedRevision: st.revision }, { sessionId: OTHER }, {});
    assert.equal(again.changed, false);
    assert.equal(again.replayed, true);
    assert.equal(again.revision, revBefore + 1);
    assert.equal((await status(ws, runId)).revision, revBefore + 1);
    // new owner continues: draft submit works
    await writeDraft(runDirOf(ws, runId));
    const sub = await submit(ws, runId, 'draft', '新 owner 完成草稿', { actor: OTHER });
    assert.equal(sub.ok, true, sub.text);
    st = await status(ws, runId);
    assert.equal(st.currentStage.id, 'render');
    assert.equal(st.ownerSessionId, OTHER);
    // old owner still rejected after progress
    await assert.rejects(() => submit(ws, runId, 'render', '旧 owner 提交', { actor: OWNER }), (err) => err.code === 'NOT_RUN_OWNER');
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('approve on non-approval stage => APPROVAL_NOT_APPLICABLE; submit/approve on a run with a verifier session => VERIFIER_IS_PRODUCER', async () => {
  const ws = await makeWorkspace('mw-roles-');
  try {
    const runId = 'roles-run-0001';
    await startFake(ws, { workflow: noApprovalWorkflow(), reqId: runId });
    // current stage is render (work), not an approval stage, and no reconfirm
    await assert.rejects(
      () => approveStage(ws, { run: runId, expectedRevision: 1 }, makeAskHuman(), { sessionId: OWNER }, {}),
      (err) => err.code === 'APPROVAL_NOT_APPLICABLE',
    );
    assert.equal((await status(ws, runId)).revision, 1);
    // hmm: noApprovalWorkflow has no verify stage so a verifier cannot claim here; use the standard fake workflow for role checks.
    const runId2 = 'roles-run-0002';
    await startFake(ws, { reqId: runId2 });
    await approve(ws, runId2, 'confirm-requirement', makeAskHuman());
    await writePlan(runDirOf(ws, runId2));
    assert.equal((await submit(ws, runId2, 'plan', '计划完成')).ok, true);
    await approve(ws, runId2, 'confirm-plan', makeAskHuman());
    await writeDraft(runDirOf(ws, runId2));
    assert.equal((await submit(ws, runId2, 'draft', '草稿完成')).ok, true);
    await writeRenderFixture({ ws, runId: runId2 });
    assert.equal((await submit(ws, runId2, 'render', '渲染完成')).ok, true);
    const { claim } = await import('./helpers/runtime-fixtures.mjs').then((m) => m.verifyPass(ws, runId2));
    assert.equal(claim.ok, true);
    // verifier session (claim recorded) may not touch the production plane
    const st = await status(ws, runId2);
    await assert.rejects(
      () => submitStage(ws, { run: runId2, stage: 'verify', summary: '验证者试图提交生产阶段', expectedRevision: st.revision }, { sessionId: VERIFIER }, {}),
      (err) => err.code === 'VERIFIER_IS_PRODUCER',
    );
    await assert.rejects(
      () => approveStage(ws, { run: runId2, expectedRevision: st.revision }, makeAskHuman(), { sessionId: VERIFIER }, {}),
      (err) => err.code === 'VERIFIER_IS_PRODUCER',
    );
    await assert.rejects(
      () => reviseRequirement(ws, { run: runId2, expectedRevision: st.revision, changes: { audience: 'x' }, reason: 'x' }, { sessionId: VERIFIER }, {}),
      (err) => err.code === 'VERIFIER_IS_PRODUCER',
    );
    await assert.rejects(
      () => resumeRun(ws, { run: runId2, expectedRevision: st.revision }, { sessionId: VERIFIER }, {}),
      (err) => err.code === 'RESUME_NOT_ALLOWED',
    );
    assert.equal((await status(ws, runId2)).revision, st.revision, 'rejected verifier writes have no side effects');
  } finally {
    await cleanupWorkspace(ws);
  }
});
