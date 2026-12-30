// TEST-STORE-01 (B-02 dataRevisions part) + TEST-BOARD-05 / §6.7 minimal
// materials_verify: claim records verifier session; VT claim/submit are DATA
// writes (board/dataRevisions only) and never advance state.revision; role
// isolation, subject binding, non-vacuous report checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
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
  verificationReport,
  readJson,
  OWNER,
  VERIFIER,
  OTHER,
} from './helpers/runtime-fixtures.mjs';
import { verifyAction, verifyEvidence } from '../../src/api.js';
import { hashFile } from '../../src/fsx.js';

const runDirOf = (ws, runId) => path.join(ws, '_dsh', 'runs', runId);
const readState = (ws, runId) => readJson(path.join(runDirOf(ws, runId), '.workflow', 'state.json'));
const readBoard = (ws, runId) => readJson(path.join(runDirOf(ws, runId), 'board', 'board.json'));
const actor = (sessionId, agentKind = 'worker') => ({ sessionId, agentKind, source: 'tool' });

async function toVerifyStage(ws) {
  const runId = 'verify-run-0001';
  await startFake(ws, { reqId: runId });
  await approve(ws, runId, 'confirm-requirement', makeAskHuman());
  await writePlan(runDirOf(ws, runId));
  assert.equal((await submit(ws, runId, 'plan', '计划完成')).ok, true);
  await approve(ws, runId, 'confirm-plan', makeAskHuman());
  await writeDraft(runDirOf(ws, runId));
  assert.equal((await submit(ws, runId, 'draft', '草稿完成')).ok, true);
  await writeRenderFixture({ ws, runId });
  const r = await submit(ws, runId, 'render', '渲染完成');
  assert.equal(r.ok, true, r.text);
  const st = await status(ws, runId);
  assert.equal(st.currentStage.id, 'verify');
  const board = await readBoard(ws, runId);
  const vt = board.tasks.filter((t) => t.kind === 'verify');
  assert.equal(vt.length, 1);
  assert.equal(vt[0].id, 'VT-001');
  return { runId, revision: st.revision, board, vt };
}

test('TEST-STORE-01 (B-02): VT claim/submit advance only dataRevisions.board + board.revision, never state.revision; verifier roles + subject binding enforced', async () => {
  const ws = await makeWorkspace('mw-verify-');
  try {
    const { runId, revision: rev0, board: board0 } = await toVerifyStage(ws);
    const runDir = runDirOf(ws, runId);
    assert.equal((await readState(ws, runId)).revision, rev0);
    const prods0 = (await readState(ws, runId)).actors.producerSessionIds;
    assert.deepEqual(prods0, [OWNER]);

    // run is required for materials_verify; action must be valid; actor must exist
    await assert.rejects(() => verifyAction(ws, { action: 'next' }, actor(VERIFIER), {}), (err) => err.code === 'RUN_REQUIRED');
    await assert.rejects(() => verifyAction(ws, { run: runId, action: 'bogus' }, actor(VERIFIER), {}), (err) => err.code === 'VERIFY_ACTION_REQUIRED');
    await assert.rejects(() => verifyAction(ws, { run: runId, action: 'next' }, {}, {}), (err) => err.code === 'ACTOR_UNAVAILABLE');

    // next is readable by any session and lists the VT
    let next = await verifyAction(ws, { run: runId, action: 'next' }, actor(VERIFIER), {});
    assert.equal(next.ok, true);
    assert.equal(next.nextTask.taskId, 'VT-001');
    assert.deepEqual(next.nextTask.covers, ['citations', 'rubric']);
    // owner cannot claim/submit VTs (owner is always a producer)
    await assert.rejects(() => verifyAction(ws, { run: runId, action: 'claim', taskId: 'VT-001' }, actor(OWNER), {}), (err) => err.code === 'NOT_A_VERIFIER');
    // submit before claiming => NOT_A_VERIFIER
    await assert.rejects(
      () => verifyAction(ws, { run: runId, action: 'submit', taskId: 'VT-001', report: {} }, actor(VERIFIER), {}),
      (err) => err.code === 'NOT_A_VERIFIER',
    );
    // claim as independent verifier
    const claim = await verifyAction(ws, { run: runId, action: 'claim', taskId: 'VT-001' }, actor(VERIFIER), {});
    assert.equal(claim.ok, true);
    assert.equal(claim.action, 'claim');
    assert.equal(claim.taskId, 'VT-001');
    assert.equal(claim.renew, false);
    assert.ok(claim.subject.candidateSha256);
    assert.equal(claim.subject.deliverableFile, 'deliverable.md');
    assert.equal(claim.subject.boardRevision, board0.revision, 'subject pins the claim-time board revision');
    let state = await readState(ws, runId);
    assert.equal(state.revision, rev0, 'VT claim must not advance control-plane revision (B-02)');
    assert.equal(state.actors.verifierSessionIds.includes(VERIFIER), true, 'claim records the verifier session immediately');
    assert.equal(state.actors.producerSessionIds.includes(VERIFIER), false);
    let board = await readBoard(ws, runId);
    assert.equal(board.revision, board0.revision + 1);
    assert.equal(state.dataRevisions.board, board.revision);
    assert.equal(board.tasks.find((t) => t.id === 'VT-001').status, 'claimed');
    assert.equal(board.tasks.find((t) => t.id === 'VT-001').claim.sessionId, VERIFIER);
    // a second session cannot claim the same VT; same-session claim is an idempotent renew
    await assert.rejects(() => verifyAction(ws, { run: runId, action: 'claim', taskId: 'VT-001' }, actor('ses-second-verifier'), {}), (err) => err.code === 'TASK_ALREADY_CLAIMED');
    const renew = await verifyAction(ws, { run: runId, action: 'claim', taskId: 'VT-001' }, actor(VERIFIER), {});
    assert.equal(renew.renew, true);
    state = await readState(ws, runId);
    assert.equal(state.revision, rev0);

    // only the claim session may submit; wrong subject => VERIFY_SUBJECT_STALE (no state change)
    const goodReport = verificationReport({ runId, taskId: 'VT-001', verifier: VERIFIER, subject: claim.subject });
    await assert.rejects(
      () => verifyAction(ws, { run: runId, action: 'submit', taskId: 'VT-001', report: goodReport }, actor('ses-second-verifier'), {}),
      (err) => err.code === 'NOT_A_VERIFIER',
    );
    const badSubject = { ...goodReport, subjects: { ...claim.subject, candidateSha256: '0'.repeat(64) } };
    await assert.rejects(
      () => verifyAction(ws, { run: runId, action: 'submit', taskId: 'VT-001', report: badSubject }, actor(VERIFIER), {}),
      (err) => err.code === 'VERIFY_SUBJECT_STALE' && err.details.expected?.candidateSha256 === claim.subject.candidateSha256,
    );
    state = await readState(ws, runId);
    board = await readBoard(ws, runId);
    assert.equal(state.revision, rev0);
    assert.equal(board.tasks.find((t) => t.id === 'VT-001').status, 'claimed', 'stale subject leaves the claim intact');
    // vacuous report (0 checked counters) is rejected
    const vacuous = verificationReport({ runId, taskId: 'VT-001', verifier: VERIFIER, subject: claim.subject, overrides: { scope: { method: 'looked', checked: { citations: 0, rubric: 0 } } } });
    await assert.rejects(
      () => verifyAction(ws, { run: runId, action: 'submit', taskId: 'VT-001', report: vacuous }, actor(VERIFIER), {}),
      (err) => err.code === 'VALIDATOR_REPORT_INVALID' && err.details.errors.some((e) => e.code === 'VACUOUS_VERIFICATION'),
    );
    // valid report
    const submitted = await verifyAction(ws, { run: runId, action: 'submit', taskId: 'VT-001', report: goodReport }, actor(VERIFIER), {});
    assert.equal(submitted.ok, true);
    assert.equal(submitted.action, 'submit');
    assert.equal(submitted.verdict, 'pass');
    const reportFile = path.join(runDir, '40_verify', 'verifications', 'VT-001.json');
    assert.equal(submitted.reportSha256, await hashFile(reportFile));
    state = await readState(ws, runId);
    assert.equal(state.revision, rev0, 'VT submit must not advance control-plane revision (B-02)');
    board = await readBoard(ws, runId);
    assert.equal(board.tasks.find((t) => t.id === 'VT-001').status, 'done');
    assert.equal(board.tasks.find((t) => t.id === 'VT-001').claim, null);
    assert.equal(board.tasks.find((t) => t.id === 'VT-001').result.reportSha256, submitted.reportSha256);
    assert.ok(board.revision > board0.revision + 1);
    assert.equal(state.dataRevisions.board, board.revision);
    // submitted VT cannot be claimed/submitted again
    await assert.rejects(() => verifyAction(ws, { run: runId, action: 'claim', taskId: 'VT-001' }, actor(VERIFIER), {}), (err) => err.code === 'TASK_NOT_CLAIMABLE');
    // status shows done + next suggests submit(verify) by owner
    const statusRes = await verifyAction(ws, { run: runId, action: 'status' }, actor(OTHER), {});
    assert.equal(statusRes.stats.done, 1);
    assert.equal(statusRes.revisions.revision, rev0);
    next = await verifyAction(ws, { run: runId, action: 'next' }, actor(OTHER), {});
    assert.equal(next.nextTask, null);
    assert.ok(next.nextActions.some((a) => a.tool === 'materials_submit' && a.args.stage === 'verify'));

    // owner submit(verify) with the unchanged control revision works and advances (+1)
    const st = await status(ws, runId);
    assert.equal(st.revision, rev0);
    const done = await submit(ws, runId, 'verify', '独立验证完成', { expectedRevision: rev0 });
    assert.equal(done.ok, true, done.text);
    assert.equal(done.revision, rev0 + 1);
    const after = await status(ws, runId);
    assert.equal(after.currentStage.id, 'approval');
    assert.ok(after.approvalRecords.length === 2, 'two human approvals so far (requirement, plan)');
    const manifest = await readJson(path.join(ws, 'evidence', runId, 'manifest.json'));
    assert.equal(manifest.generatedFromRevision, rev0 + 1);
    assert.equal((await verifyEvidence(ws, runId)).ok, true);
    // report aggregate was generated at verify submit
    const aggregate = await readJson(path.join(runDir, '40_verify', 'report.json'));
    assert.equal(aggregate.kind, 'materials-workflow/verification-report-aggregate');
    assert.equal(aggregate.tasks.length, 1);
    assert.equal(aggregate.staleTaskIds.length, 0);
    // verifier session remains blocked from production writes after done
    await assert.rejects(() => submit(ws, runId, 'approval', '验证者试图审批', { actor: VERIFIER }), (err) => err.code === 'VERIFIER_IS_PRODUCER' || err.code === 'APPROVAL_REQUIRED');
    // verification.json provenance: reports are model-attested; independence is recorded
    const verification = await readJson(path.join(ws, 'evidence', runId, 'verification.json'));
    assert.equal(verification.independence.disjoint, true);
    assert.ok(verification.independence.verifierSessionIds.includes(VERIFIER));
    assert.equal(verification.modelInheritance, 'configured-not-verified');
    assert.equal(verification.provenance.verdictsAndSemantics, 'model-attested');
  } finally {
    await cleanupWorkspace(ws);
  }
});
