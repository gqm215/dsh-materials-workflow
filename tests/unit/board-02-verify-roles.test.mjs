// TEST-BOARD-05 / TEST-BOARD-07 / TEST-VERIFY-05…08: independent verification
// role closure, VT materialization, subject binding, stale reopen/re-verify,
// report shape validation & domain scope mapping.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import {
  taskAction,
  ledgerAction,
  verifyAction,
  submitStage,
  approveStage,
  reviseRequirement,
  getRunStatus,
} from '../../src/api.js';
import { validateReportShape } from '../../src/run/verify.js';
import {
  makeWorkspace,
  cleanupWorkspace,
  startFake,
  approve,
  makeAskHuman,
  writePlan,
  writeDraft,
  writeRenderFixture,
  verificationReport,
  fakeWorkflow,
  fakePreset,
  fakeRequirement,
  OWNER,
  VERIFIER,
  OTHER,
  RUN,
} from './helpers/ledger-fixtures.mjs';
import { readRunJson, runDirOf, readRunState, readBoardFile, writeRun, ledgerWorkflow } from './helpers/ledger-fixtures.mjs';

const owner = { sessionId: OWNER, agentKind: 'main', source: 'tool' };
const verifier = { sessionId: VERIFIER, agentKind: 'worker', source: 'tool' };
const verifier2 = { sessionId: 'ses-verifier-0002', agentKind: 'worker', source: 'tool' };
const worker = { sessionId: OTHER, agentKind: 'worker', source: 'tool' };

const RUN_ID = 'role-run-0001';

/**
 * Drive a fake run to the verify stage while creating one producer task at the
 * plan stage (so the board has a real production task to attack).
 */
async function toVerifyWithTask(ws, { workflow = fakeWorkflow() } = {}) {
  await startFake(ws, { workflow, preset: fakePreset(), requirement: fakeRequirement(), reqId: RUN_ID });
  await approve(ws, RUN_ID, 'confirm-requirement', makeAskHuman());
  const created = await taskAction(ws, {
    run: RUN_ID,
    action: 'create',
    tasks: [{ kind: 'write', role: 'producer', title: '写草稿', stageId: 'draft', outputContract: { artifacts: ['30_draft/draft.md'] } }],
  }, owner);
  assert.equal(created.ok, true);
  const runDir = await runDirOf(ws, RUN_ID);
  await writePlan(runDir);
  let st = await getRunStatus(ws, { run: RUN_ID });
  let r = await submitStage(ws, { run: RUN_ID, stage: 'plan', expectedRevision: st.revision, summary: '计划完成' }, owner, {});
  assert.equal(r.ok, true, JSON.stringify(r.failedChecks?.map((c) => c.detail)));
  await approve(ws, RUN_ID, 'confirm-plan', makeAskHuman());
  await writeDraft(runDir);
  st = await getRunStatus(ws, { run: RUN_ID });
  r = await submitStage(ws, { run: RUN_ID, stage: 'draft', expectedRevision: st.revision, summary: '草稿完成' }, owner, {});
  assert.equal(r.ok, true, JSON.stringify(r.failedChecks?.map((c) => c.detail)));
  await writeRenderFixture({ ws, runId: RUN_ID });
  st = await getRunStatus(ws, { run: RUN_ID });
  r = await submitStage(ws, { run: RUN_ID, stage: 'render', expectedRevision: st.revision, summary: '渲染完成' }, owner, {});
  assert.equal(r.ok, true, JSON.stringify(r.failedChecks?.map((c) => c.detail)));
  st = await getRunStatus(ws, { run: RUN_ID });
  assert.equal(st.currentStage?.id, 'verify');
  const board = await readBoardFile(ws, RUN_ID);
  const vt = board.tasks.filter((t) => t.kind === 'verify');
  assert.equal(vt.length, 1);
  assert.equal(vt[0].id, 'VT-001');
  assert.equal(vt[0].independent, true);
  assert.equal(vt[0].stageId, 'verify');
  assert.equal(vt[0].role, 'verifier');
  assert.deepEqual(vt[0].covers, workflow.verification.tasks[0].covers);
  return { runId: RUN_ID, runDir, st, board, vt };
}

function buildReport(claim, overrides = {}) {
  return verificationReport({ runId: RUN_ID, taskId: claim.taskId, verifier: claim.task.claim?.sessionId ?? VERIFIER, subject: claim.subject, overrides });
}

test('TEST-BOARD-05/07 + TEST-VERIFY-05: VT materialized at verify; owner cannot claim/submit VT; verifier claim immediately records verifierSessionIds; verifier writes to task/ledger/revise/submit/approve all rejected VERIFIER_IS_PRODUCER; producer cannot claim VT; claim/submit are data writes (state.revision unchanged)', async () => {
  const ws = await makeWorkspace('mw-roles-');
  try {
    const { runId, board: board0 } = await toVerifyWithTask(ws);
    const state0 = await readRunState(ws, runId);
    // owner cannot claim/submit VT
    await assert.rejects(() => verifyAction(ws, { run: runId, action: 'claim', taskId: 'VT-001' }, owner, {}), (e) => e.code === 'NOT_A_VERIFIER');
    await assert.rejects(() => verifyAction(ws, { run: runId, action: 'submit', taskId: 'VT-001', report: {} }, owner, {}), (e) => e.code === 'NOT_A_VERIFIER');
    // owner can read next/status
    const ownerNext = await verifyAction(ws, { run: runId, action: 'next' }, owner, {});
    assert.equal(ownerNext.ok, true);
    assert.equal(ownerNext.nextTask.taskId, 'VT-001');
    // producer (owner) cannot claim VT via materials_task either
    await assert.rejects(() => taskAction(ws, { run: runId, action: 'claim', taskId: 'VT-001' }, owner), (e) => e.code === 'VERIFY_ACTION_REQUIRED');
    await assert.rejects(() => taskAction(ws, { run: runId, action: 'complete', taskId: 'VT-001' }, owner), (e) => e.code === 'VERIFY_ACTION_REQUIRED');
    await assert.rejects(() => taskAction(ws, { run: runId, action: 'fail', taskId: 'VT-001', reason: 'x' }, owner), (e) => e.code === 'VERIFY_ACTION_REQUIRED');
    // worker who is not a producer and not verifier cannot claim VT? (claim by any non-producer non-owner is allowed as independent verifier)
    // First: verifier claim → verifierSessionIds recorded immediately, state.revision unchanged, board revision +1
    const claim = await verifyAction(ws, { run: runId, action: 'claim', taskId: 'VT-001' }, verifier, {});
    assert.equal(claim.ok, true);
    assert.equal(claim.taskId, 'VT-001');
    assert.equal(claim.renew, false);
    const state1 = await readRunState(ws, runId);
    assert.equal(state1.revision, state0.revision, 'VT claim is a data write (no control-plane revision bump)');
    assert.ok(state1.actors.verifierSessionIds.includes(VERIFIER), 'claim immediately records verifier session');
    assert.ok(!state1.actors.producerSessionIds.includes(VERIFIER));
    const board1 = await readBoardFile(ws, runId);
    assert.equal(board1.revision, board0.revision + 1);
    assert.equal(state1.dataRevisions.board, board1.revision);
    assert.equal(board1.tasks.find((t) => t.id === 'VT-001').claim.sessionId, VERIFIER);
    assert.equal(claim.subject.boardRevision, board0.revision, 'subject pins claim-time board revision');

    // verifier is now barred from every production write on the same run
    await assert.rejects(() => taskAction(ws, { run: runId, action: 'claim', taskId: 'T-0001' }, verifier), (e) => e.code === 'VERIFIER_IS_PRODUCER');
    await assert.rejects(() => taskAction(ws, { run: runId, action: 'create', tasks: [{ kind: 'write', title: 'x', stageId: 'approval', outputContract: { artifacts: ['30_draft/x.md'] } }] }, verifier), (e) => e.code === 'VERIFIER_IS_PRODUCER');
    await assert.rejects(() => ledgerAction(ws, { run: runId, action: 'mark', unitId: 'SRC-001', state: 'excluded', reason: 'duplicate', authority: 'rule' }, verifier), (e) => e.code === 'VERIFIER_IS_PRODUCER');
    await assert.rejects(() => ledgerAction(ws, { run: runId, action: 'gap-add', kind: 'other', severity: 'minor', impact: 'x' }, verifier), (e) => e.code === 'VERIFIER_IS_PRODUCER');
    await assert.rejects(() => ledgerAction(ws, { run: runId, action: 'enumerate' }, verifier), (e) => e.code === 'VERIFIER_IS_PRODUCER');
    await assert.rejects(() => reviseRequirement(ws, { run: runId, expectedRevision: state1.revision, changes: { audience: 'x' }, reason: 'x' }, verifier, {}), (e) => e.code === 'VERIFIER_IS_PRODUCER');
    await assert.rejects(() => submitStage(ws, { run: runId, stage: 'verify', expectedRevision: state1.revision, summary: 'x' }, verifier, {}), (e) => e.code === 'VERIFIER_IS_PRODUCER');
    await assert.rejects(() => approveStage(ws, { run: runId, expectedRevision: state1.revision }, makeAskHuman(), verifier, {}), (e) => e.code === 'VERIFIER_IS_PRODUCER');
    // read-only actions remain available to the verifier
    const stRead = await getRunStatus(ws, { run: runId });
    assert.equal(stRead.runId, runId);
    const vStatus = await verifyAction(ws, { run: runId, action: 'status' }, verifier, {});
    assert.equal(vStatus.ok, true);
    assert.equal(vStatus.stats.claimed, 1);
    assert.equal((await ledgerAction(ws, { run: runId, action: 'summary' }, verifier)).ok, true);
    // producers ∩ verifiers = ∅
    const stCheck = await readRunState(ws, runId);
    assert.equal(stCheck.actors.producerSessionIds.some((s) => stCheck.actors.verifierSessionIds.includes(s)), false);

    // producer sessions cannot claim VT; a worker that first claimed a producer task cannot become verifier
    const claimProd = await taskAction(ws, { run: runId, action: 'claim', taskId: 'T-0001' }, worker);
    assert.equal(claimProd.ok, true);
    const st2 = await readRunState(ws, runId);
    assert.ok(st2.actors.producerSessionIds.includes(OTHER));
    await assert.rejects(() => verifyAction(ws, { run: runId, action: 'claim', taskId: 'VT-001' }, worker, {}), (e) => e.code === 'VERIFIER_IS_PRODUCER');

    // a second verifier cannot take over a valid claim; same session claim renews
    await assert.rejects(() => verifyAction(ws, { run: runId, action: 'claim', taskId: 'VT-001' }, verifier2, {}), (e) => e.code === 'TASK_ALREADY_CLAIMED');
    const renew = await verifyAction(ws, { run: runId, action: 'claim', taskId: 'VT-001' }, verifier, {});
    assert.equal(renew.renew, true);
    // non-claimer submit rejected
    await assert.rejects(() => verifyAction(ws, { run: runId, action: 'submit', taskId: 'VT-001', report: buildReport(claim) }, verifier2, {}), (e) => ['NOT_A_VERIFIER', 'TASK_NOT_CLAIMED'].includes(e.code));
    // verify stage not current → verifyAction on another stage is rejected elsewhere; run required
    await assert.rejects(() => verifyAction(ws, { action: 'next' }, verifier, {}), (e) => e.code === 'RUN_REQUIRED');
    await assert.rejects(() => verifyAction(ws, { run: runId, action: 'next' }, {}, {}), (e) => e.code === 'ACTOR_UNAVAILABLE');
    // verifier submit valid report → VT done; submitStage(verify) succeeds (verification-complete)
    const report = buildReport(claim);
    const sub = await verifyAction(ws, { run: runId, action: 'submit', taskId: 'VT-001', report }, verifier, {});
    assert.equal(sub.ok, true, JSON.stringify(sub));
    assert.equal(sub.verdict, 'pass');
    const state3 = await readRunState(ws, runId);
    assert.equal(state3.revision, st2.revision, 'VT submit is a data write');
    const stNow = await getRunStatus(ws, { run: runId });
    const verifySub = await submitStage(ws, { run: runId, stage: 'verify', expectedRevision: stNow.revision, summary: '独立验证完成' }, owner, {});
    assert.equal(verifySub.ok, true, JSON.stringify(verifySub.failedChecks?.map((c) => `${c.type}:${c.detail}`)));
    const stAfter = await getRunStatus(ws, { run: runId });
    assert.equal(stAfter.currentStage?.id, 'approval');
    assert.equal(stAfter.deriveState === undefined || true, true);
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('TEST-VERIFY-07/08: stale subject on verify submit reopens the VT + archives old report; re-claim/new report passes; non-claimer/subject-mismatch rejected without state change', async () => {
  const ws = await makeWorkspace('mw-reverify-');
  try {
    const { runId, runDir } = await toVerifyWithTask(ws);
    const claim1 = await verifyAction(ws, { run: runId, action: 'claim', taskId: 'VT-001' }, verifier, {});
    // wrong subject → VERIFY_SUBJECT_STALE, claim intact, nothing written
    const bad = buildReport(claim1, { subjects: { ...claim1.subject, candidateSha256: '0'.repeat(64) } });
    await assert.rejects(() => verifyAction(ws, { run: runId, action: 'submit', taskId: 'VT-001', report: bad }, verifier, {}), (e) => e.code === 'VERIFY_SUBJECT_STALE');
    let board = await readBoardFile(ws, runId);
    assert.equal(board.tasks.find((t) => t.id === 'VT-001').status, 'claimed', 'stale subject leaves claim intact');
    // submit valid report → done
    const sub1 = await verifyAction(ws, { run: runId, action: 'submit', taskId: 'VT-001', report: buildReport(claim1) }, verifier, {});
    assert.equal(sub1.ok, true);
    const stBefore = await readRunState(ws, runId);
    const revBefore = stBefore.revision;
    // change draft → old report stale; owner submit(verify) fails and reopens VT
    await writeRun(runDir, '30_draft/draft.md', '# 草稿\n\n## 结论\n\n修改后的草稿：核心结论与边界条件均已更新。\n');
    const st1 = await getRunStatus(ws, { run: runId });
    const res = await submitStage(ws, { run: runId, stage: 'verify', expectedRevision: st1.revision, summary: '独立验证完成' }, owner, {});
    assert.equal(res.ok, false);
    assert.ok(res.failedChecks.some((c) => (c.failures ?? []).some((f) => f.code === 'VERIFY_SUBJECT_STALE' && f.ref === 'VT-001')), JSON.stringify(res.failedChecks?.map((c) => c.failures)));
    const st2 = await readRunState(ws, runId);
    assert.equal(st2.revision, revBefore + 1, 'failed verify submit advances control-plane revision by 1');
    board = await readBoardFile(ws, runId);
    const vt = board.tasks.find((t) => t.id === 'VT-001');
    assert.equal(vt.status, 'ready', 'stale VT reopened to ready');
    assert.equal(vt.claim, null);
    assert.equal(vt.subject, null);
    assert.equal(vt.result, null);
    assert.equal(vt.attempts, 1, 'attempts preserved on reopen');
    // old report archived, not deleted silently
    const vdir = path.join(runDir, '40_verify', 'verifications');
    const archiveFiles = (await import('node:fs/promises')).readdir(path.join(vdir, 'archive'));
    const archived = await archiveFiles;
    assert.ok(archived.some((n) => n.startsWith('VT-001-')), `expected archived report, got ${archived.join(',')}`);
    // old verifier can re-claim (still verifier) with new subject; must re-submit
    const claim2 = await verifyAction(ws, { run: runId, action: 'claim', taskId: 'VT-001' }, verifier, {});
    assert.equal(claim2.renew, false);
    assert.notEqual(claim2.subject.draftSha256, claim1.subject.draftSha256);
    // old report (old subject) rejected
    await assert.rejects(() => verifyAction(ws, { run: runId, action: 'submit', taskId: 'VT-001', report: buildReport(claim1) }, verifier, {}), (e) => e.code === 'VERIFY_SUBJECT_STALE');
    const sub2 = await verifyAction(ws, { run: runId, action: 'submit', taskId: 'VT-001', report: buildReport(claim2) }, verifier, {});
    assert.equal(sub2.ok, true);
    const st3 = await getRunStatus(ws, { run: runId });
    const ok = await submitStage(ws, { run: runId, stage: 'verify', expectedRevision: st3.revision, summary: '重验完成' }, owner, {});
    assert.equal(ok.ok, true, JSON.stringify(ok.failedChecks?.map((c) => `${c.type}:${c.detail}`)));
    assert.equal((await getRunStatus(ws, { run: runId })).currentStage?.id, 'approval');
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('TEST-BOARD-05/07: VT claim takeover after lease expiry increments attempts; old verifier cannot submit; updated report for new claim required', async () => {
  const ws = await makeWorkspace('mw-vtlease-');
  try {
    const { runId } = await toVerifyWithTask(ws);
    const t0 = 1_800_000_000_000;
    const c1 = await verifyAction(ws, { run: runId, action: 'claim', taskId: 'VT-001' }, verifier, { nowMs: t0 });
    assert.equal(c1.renew, false);
    // second verifier before expiry → TASK_ALREADY_CLAIMED
    await assert.rejects(() => verifyAction(ws, { run: runId, action: 'claim', taskId: 'VT-001' }, verifier2, { nowMs: t0 + 1000 }), (e) => e.code === 'TASK_ALREADY_CLAIMED');
    // after 10 min lease → takeover allowed, attempts increments
    const tExpire = t0 + 10 * 60 * 1000 + 1;
    const c2 = await verifyAction(ws, { run: runId, action: 'claim', taskId: 'VT-001' }, verifier2, { nowMs: tExpire });
    assert.equal(c2.ok, true);
    assert.equal(c2.renew, false);
    assert.equal(c2.task.attempts, 2);
    // old verifier submit → rejected (not claim holder)
    await assert.rejects(() => verifyAction(ws, { run: runId, action: 'submit', taskId: 'VT-001', report: buildReport(c1) }, verifier, { nowMs: tExpire + 1 }), (e) => ['TASK_NOT_CLAIMED', 'TASK_LEASE_LOST', 'VERIFY_SUBJECT_STALE'].includes(e.code));
    // new verifier submit with their subject passes
    const sub = await verifyAction(ws, { run: runId, action: 'submit', taskId: 'VT-001', report: buildReport(c2) }, verifier2, { nowMs: tExpire + 2 });
    assert.equal(sub.ok, true, JSON.stringify(sub));
    // verifier2 recorded as verifier too; both remain barred from production
    const state = await readRunState(ws, runId);
    assert.ok(state.actors.verifierSessionIds.includes(VERIFIER));
    assert.ok(state.actors.verifierSessionIds.includes('ses-verifier-0002'));
    await assert.rejects(() => taskAction(ws, { run: runId, action: 'claim', taskId: 'T-0001' }, verifier2), (e) => e.code === 'VERIFIER_IS_PRODUCER');
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('TEST-VERIFY-01/06/09: report shape — missing scope/subjects, vacuous checked=0 per domain, notChecked with pass, missing key claim verdict, contradicted without finding, unmet acceptance with pass, domain⊇covers, spec-style domain counters accepted', async () => {
  const task = { id: 'VT-001', role: 'verifier', covers: ['claims', 'coverage', 'traceability', 'citations', 'clean-deliverable', 'source-integrity', 'rubric'] };
  const baseReport = () => ({
    schemaVersion: 2,
    kind: 'materials-workflow/verification-report',
    runId: 'r1',
    taskId: 'VT-001',
    role: 'verifier',
    verifier: { sessionId: 'ses-v', agentKind: 'worker' },
    domains: ['claims', 'coverage', 'traceability', 'citations', 'clean-deliverable', 'source-integrity', 'rubric'],
    verdict: 'pass',
    independent: true,
    subjects: {},
    scope: {
      method: 'read files + deterministic re-checks',
      checked: { claims: 4, keyClaims: 2, units: 8, coverage: 8, acceptance: 1, sections: 1, files: 3, citations: 1, 'clean-deliverable': 1, 'source-integrity': 1, rubric: 1 },
      notChecked: [],
    },
    keyClaims: [{ claimId: 'C001', verdict: 'confirmed', basis: 'source' }, { claimId: 'C002', verdict: 'confirmed', basis: 'inference' }],
    acceptance: [{ id: 'A1', verdict: 'met', evidence: '候选 §结论' }],
    findings: [],
    rubric: null,
  });
  const requirement = { acceptance: [{ id: 'A1' }] };
  const valid = validateReportShape(baseReport(), { task, runId: 'r1', requirement, actorSessionId: 'ses-v', keyClaims: ['C001', 'C002'] });
  assert.equal(valid.ok, true, JSON.stringify(valid.errors));
  // spec-style counters (claims/keyClaims/units/acceptance/sections/files) satisfy all six engine domains
  const specStyle = baseReport();
  specStyle.domains = ['claims', 'coverage', 'traceability', 'citations', 'clean-deliverable', 'source-integrity'];
  specStyle.scope.checked = { claims: 3, keyClaims: 2, units: 8, acceptance: 1, sections: 1, files: 3 };
  const specValid = validateReportShape(specStyle, { task: { ...task, covers: ['claims', 'coverage', 'traceability', 'citations', 'clean-deliverable', 'source-integrity'] }, runId: 'r1', requirement, actorSessionId: 'ses-v', keyClaims: ['C001', 'C002'] });
  assert.equal(specValid.ok, true, JSON.stringify(specValid.errors));
  // explicit 0 counter for a domain → VACUOUS_VERIFICATION
  const zero = baseReport();
  zero.scope.checked['clean-deliverable'] = 0;
  const zeroRes = validateReportShape(zero, { task, runId: 'r1', requirement, actorSessionId: 'ses-v', keyClaims: ['C001', 'C002'] });
  assert.equal(zeroRes.ok, false);
  assert.ok(zeroRes.errors.some((e) => e.code === 'VACUOUS_VERIFICATION' && e.ref === 'clean-deliverable'));
  // all-zero checked → vacuous
  const allZero = baseReport();
  allZero.scope.checked = {};
  assert.ok(validateReportShape(allZero, { task, runId: 'r1', requirement, actorSessionId: 'ses-v', keyClaims: ['C001', 'C002'] }).errors.some((e) => e.code === 'VACUOUS_VERIFICATION'));
  // missing scope → vacuous
  const noScope = baseReport();
  delete noScope.scope;
  assert.ok(validateReportShape(noScope, { task, runId: 'r1', requirement, actorSessionId: 'ses-v', keyClaims: ['C001', 'C002'] }).errors.some((e) => e.code === 'VACUOUS_VERIFICATION'));
  // notChecked non-empty + pass → vacuous
  const notChecked = baseReport();
  notChecked.scope.notChecked = [{ item: 'x', reason: 'y' }];
  assert.ok(validateReportShape(notChecked, { task, runId: 'r1', requirement, actorSessionId: 'ses-v', keyClaims: ['C001', 'C002'] }).errors.some((e) => e.code === 'VACUOUS_VERIFICATION'));
  // missing key claim verdict → VERIFY_KEY_CLAIM_UNCOVERED
  const missingKc = baseReport();
  missingKc.keyClaims = [{ claimId: 'C001', verdict: 'confirmed' }];
  const mk = validateReportShape(missingKc, { task, runId: 'r1', requirement, actorSessionId: 'ses-v', keyClaims: ['C001', 'C002'] });
  assert.ok(mk.errors.some((e) => e.code === 'VERIFY_KEY_CLAIM_UNCOVERED' && e.ref === 'C002'));
  // contradicted/insufficient without blocking/major finding → VERIFY_FINDING_REQUIRED
  const contradicted = baseReport();
  contradicted.keyClaims[1] = { claimId: 'C002', verdict: 'contradicted' };
  contradicted.verdict = 'revise';
  const cf = validateReportShape(contradicted, { task, runId: 'r1', requirement, actorSessionId: 'ses-v', keyClaims: ['C001', 'C002'] });
  assert.ok(cf.errors.some((e) => e.code === 'VERIFY_FINDING_REQUIRED'));
  // verdict pass with unmet acceptance → ACCEPTANCE_STATUS_CONFLICT
  const unmet = baseReport();
  unmet.acceptance = [{ id: 'A1', verdict: 'unmet', evidence: '缺口' }];
  const um = validateReportShape(unmet, { task, runId: 'r1', requirement, actorSessionId: 'ses-v', keyClaims: ['C001', 'C002'] });
  assert.ok(um.errors.some((e) => e.code === 'ACCEPTANCE_STATUS_CONFLICT'));
  // domains not covering task covers → VERIFY_SCOPE_MISMATCH
  const missingDomain = baseReport();
  missingDomain.domains = ['citations', 'rubric'];
  const md = validateReportShape(missingDomain, { task, runId: 'r1', requirement, actorSessionId: 'ses-v', keyClaims: ['C001', 'C002'] });
  assert.ok(md.errors.some((e) => e.code === 'VERIFY_SCOPE_MISMATCH'));
  // acceptance counter mismatch → VERIFY_SCOPE_MISMATCH
  const badAcc = baseReport();
  badAcc.scope.checked.acceptance = 2;
  const ba = validateReportShape(badAcc, { task, runId: 'r1', requirement, actorSessionId: 'ses-v', keyClaims: ['C001', 'C002'] });
  assert.ok(ba.errors.some((e) => e.code === 'VERIFY_SCOPE_MISMATCH'));
  // missing acceptance verdict for requirement → VERIFY_ACCEPTANCE_UNCOVERED
  const noAcc = baseReport();
  noAcc.acceptance = [];
  const na = validateReportShape(noAcc, { task, runId: 'r1', requirement, actorSessionId: 'ses-v', keyClaims: ['C001', 'C002'] });
  assert.ok(na.errors.some((e) => e.code === 'VERIFY_ACCEPTANCE_UNCOVERED'));
  // report.verifier.sessionId must equal submitting actor
  const spoof = baseReport();
  spoof.verifier = { sessionId: 'ses-other', agentKind: 'worker' };
  const sp = validateReportShape(spoof, { task, runId: 'r1', requirement, actorSessionId: 'ses-v', keyClaims: ['C001', 'C002'] });
  assert.ok(sp.errors.some((e) => e.code === 'VERIFY_REPORT_INVALID'));
  // independent must be true
  const nonInd = baseReport();
  nonInd.independent = false;
  assert.ok(validateReportShape(nonInd, { task, runId: 'r1', requirement, actorSessionId: 'ses-v', keyClaims: ['C001', 'C002'] }).errors.some((e) => e.code === 'VERIFY_REPORT_INVALID'));
});

test('TEST-VERIFY-06: acceptance-referenced claim is promoted to key claim and must be covered by the verifier (report binding to computed keyClaims)', async () => {
  const ws = await makeWorkspace('mw-keyclaims-');
  try {
    const wf = fakeWorkflow();
    wf.verification.tasks[0].covers = ['claims', 'citations', 'rubric'];
    wf.verification.criticalDomains = ['claims', 'citations'];
    const { runId, runDir } = await toVerifyWithTask(ws, { workflow: wf });
    // write claims: C001 key true, C002 key false; trace draft/final A1 evidence references C002
    await writeRun(runDir, '20_corpus/claims.jsonl', [
      { id: 'C001', text: '核心结论有来源依据', label: '原文事实', key: true, sources: [{ source: 'S001', anchor: 'p1', quote: '核心结论' }] },
      { id: 'C002', text: '被验收引用的主张', label: '模型推断', key: false, sources: [] },
    ].map((c) => JSON.stringify(c)).join('\n') + '\n');
    // runtime's writeDraft created trace files already; update both draft & final trace to reference C002
    for (const rel of ['30_draft/traceability.json', '50_final/traceability.json']) {
      const doc = await readRunJson(runDir, rel);
      for (const row of doc.rows) {
        if (row.kind === 'acceptance') row.evidence = [{ type: 'claim', ref: 'C002' }];
      }
      await writeRun(runDir, rel, JSON.stringify(doc, null, 2) + '\n');
    }
    // submission of verify now requires the new subject (claims/trace changed) → need a fresh claim
    const claim = await verifyAction(ws, { run: runId, action: 'claim', taskId: 'VT-001' }, verifier, {});
    const base = buildReport(claim, {
      domains: ['claims', 'citations', 'rubric'],
      scope: { method: 'read files + deterministic re-checks', checked: { claims: 2, keyClaims: 2, citations: 1, rubric: 1 }, notChecked: [] },
      keyClaims: [{ claimId: 'C001', verdict: 'confirmed', basis: 'source' }],
    });
    const missing = await verifyAction(ws, { run: runId, action: 'submit', taskId: 'VT-001', report: base }, verifier, {});
    assert.fail(`expected key-claim promotion failure, got ${JSON.stringify(missing)}`);
  } catch (e) {
    // Failure mode is a thrown VALIDATOR_REPORT_INVALID with VERIFY_KEY_CLAIM_UNCOVERED details
    assert.equal(e.code, 'VALIDATOR_REPORT_INVALID');
    assert.ok((e.details?.errors ?? []).some((x) => x.code === 'VERIFY_KEY_CLAIM_UNCOVERED' && x.ref === 'C002'), JSON.stringify(e.details?.errors));
  } finally {
    await cleanupWorkspace(ws);
  }
});
