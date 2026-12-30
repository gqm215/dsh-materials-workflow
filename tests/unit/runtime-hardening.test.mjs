// Adversarial / lifecycle hardening tests for the runtime review
// (docs/reviews/2026-12-30-runtime-review.md):
//   BL-2 report bytes+session binding and VT reopen
//   BL-3 rubric thresholds only from the engine snapshot (+ positive control)
//   BL-4 candidate/sidecar replaced after verify => final approval rejects + reopens VT
//   BL-5 fixed option mapping only; missing askHuman.via never counts as human
//   BL-6 waived/none auto-publish single transaction: crash / replay / wrong dest
//   BL-7 revise(deliverable.file) => evidence built from the NEW requirement
//   NB-R1 reconfirm after acceptance revise reopens VTs (verify stage and approval stage)
//   NB-R2 merged confirmation reopen does not clear requirement/plan confirmations
//   NB-R3 critical revise after a recorded final approval is refused
//   NB-R7 status next/nextActions read the gate from the workflow stage definition
//   NB-R11 state validation (confirmations/approval/outcome consistency) before commit
//   NB-R13 revise cannot widen sources.include/exclude
//   BL-8 engine-enforced checks (extraction-integrity/coverage-complete/clean/...)
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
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
  verificationReport,
  readJson,
  writeJson,
  OWNER,
  VERIFIER,
  fakeWorkflow,
  fakePreset,
  fakeRequirement,
  noApprovalWorkflow,
  autoFinalWorkflow,
  fixedClock,
  verifyAction,
  reviseRequirement,
  recoverRun,
  hashFile,
} from './helpers/runtime-fixtures.mjs';
import {
  approveStage,
  verifyEvidence,
  getRunStatus,
} from '../../src/api.js';
import { parseHumanAnswer, matchOption } from '../../src/run/approve.js';
import { validateState } from '../../src/schema/state.js';
import { assertStateForCommit } from '../../src/run/guards.js';
import { evaluateChecks, buildCheckPlan } from '../../src/gates/evaluate.js';

const CHILD = fileURLToPath(new URL('./helpers/runtime-crash-child.mjs', import.meta.url));
const runDirOf = (ws, runId) => path.join(ws, '_dsh', 'runs', runId);
const readState = (ws, runId) => readJson(path.join(runDirOf(ws, runId), '.workflow', 'state.json'));
const readBoard = (ws, runId) => readJson(path.join(runDirOf(ws, runId), 'board', 'board.json'));
const exists = async (p) => { try { await stat(p); return true; } catch { return false; } };
const actor = (sessionId, agentKind = 'worker') => ({ sessionId, agentKind, source: 'tool' });

function runChildAsync(op, ws, arg, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CHILD, op, ws, ...(arg ? [arg] : [])], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

async function toVerifyStage(ws, { runId = 'hard-run-0001', workflow = fakeWorkflow(), preset = fakePreset(), extra = {} } = {}) {
  const start = await startFake(ws, { workflow, preset, reqId: runId, extra });
  assert.equal(start.ok, true, start.text);
  await approve(ws, runId, 'confirm-requirement', makeAskHuman());
  await writePlan(runDirOf(ws, runId));
  const plan = await submit(ws, runId, 'plan', '计划完成');
  assert.equal(plan.ok, true, plan.text);
  await approve(ws, runId, 'confirm-plan', makeAskHuman());
  await writeDraft(runDirOf(ws, runId));
  const draft = await submit(ws, runId, 'draft', '草稿完成');
  assert.equal(draft.ok, true, draft.text);
  await writeRenderFixture({ ws, runId });
  const render = await submit(ws, runId, 'render', '渲染完成');
  assert.equal(render.ok, true, render.text);
  const st = await status(ws, runId);
  assert.equal(st.currentStage.id, 'verify');
  return { runId, revision: st.revision, board: await readBoard(ws, runId) };
}

/* ========================================================================== */
/* BL-2: verification report bytes + session binding; tamper => fail + reopen  */
/* ========================================================================== */

test('BL-2: report rewritten from verdict=revise to pass / forged verifier => submit(verify) fails VERIFY_REPORT_TAMPERED + VERIFY_SESSION_MISMATCH, VT reopened + archived; honest re-verify passes', async () => {
  const ws = await makeWorkspace('mw-hard-bl2-');
  try {
    const { runId } = await toVerifyStage(ws, { runId: 'hard-bl2-0001' });
    const runDir = runDirOf(ws, runId);
    const reportFile = path.join(runDir, '40_verify', 'verifications', 'VT-001.json');

    // Verifier submits a truthful revise report with an open major finding.
    const claim = await verifyAction(ws, { run: runId, action: 'claim' }, actor(VERIFIER), {});
    assert.equal(claim.ok, true);
    const reviseReport = verificationReport({
      runId, taskId: claim.taskId, verifier: VERIFIER, subject: claim.subject,
      overrides: {
        verdict: 'revise',
        findings: [{ id: 'F1', severity: 'major', domain: 'citations', where: 'C001', issue: '引用与来源不一致', status: 'open' }],
      },
    });
    const submitted = await verifyAction(ws, { run: runId, action: 'submit', taskId: claim.taskId, report: reviseReport }, actor(VERIFIER), {});
    assert.equal(submitted.ok, true, submitted.text);
    let board = await readBoard(ws, runId);
    let vt = board.tasks.find((t) => t.id === 'VT-001');
    assert.equal(vt.status, 'done');
    assert.equal(vt.result.verdict, 'revise');
    const submittedSha = vt.result.reportSha256;

    // Attacker rewrites the on-disk report: revise -> pass, clears findings, forges verifier session.
    const onDisk = await readJson(reportFile);
    onDisk.verdict = 'pass';
    onDisk.findings = [];
    onDisk.verifier.sessionId = 'ses-forged-0001';
    await writeFile(reportFile, JSON.stringify(onDisk, null, 2) + '\n', 'utf8');

    const before = await status(ws, runId);
    const fail = await submit(ws, runId, 'verify', '提交验证汇总');
    assert.equal(fail.ok, false, 'tampered report must never pass verification-complete');
    assert.equal(fail.code, 'VERIFY_REPORT_TAMPERED');
    const vc = fail.failedChecks.find((c) => c.type === 'verification-complete');
    assert.ok(vc, JSON.stringify(fail.failedChecks.map((c) => c.type)));
    const codes = (vc.failures ?? []).map((f) => f.code);
    assert.ok(codes.includes('VERIFY_REPORT_TAMPERED'), JSON.stringify(codes));
    assert.ok(codes.includes('VERIFY_SESSION_MISMATCH'), JSON.stringify(codes));

    // VT reopened: claim cleared, result cleared, attempts preserved, report archived.
    board = await readBoard(ws, runId);
    vt = board.tasks.find((t) => t.id === 'VT-001');
    assert.equal(vt.status, 'ready');
    assert.equal(vt.claim, null);
    assert.equal(vt.result, null);
    assert.equal(vt.attempts, 1);
    assert.equal(await exists(reportFile), false, 'tampered report must no longer be the live report');
    assert.equal(await exists(path.join(runDir, '40_verify', 'verifications', 'archive')), true);
    const state = await readState(ws, runId);
    assert.equal(state.status, 'active');
    assert.equal(state.currentStageIndex, state.stages.findIndex((s) => s.id === 'verify'), 'still at verify');
    assert.equal(state.confirmations.final.status, 'pending');
    assert.equal(state.deliverable, null);
    assert.equal(state.revision, before.revision + 1, 'failed submit attempt is recorded as +1 with lastOutcome=failed');
    const verifyStage = state.stages[state.currentStageIndex];
    assert.equal(verifyStage.id, 'verify');
    assert.equal(verifyStage.lastOutcome, 'failed');
    assert.ok(verifyStage.lastChecks.some((c) => (c.failures ?? []).some((f) => f.code === 'VERIFY_REPORT_TAMPERED')));
    assert.equal(await exists(path.join(ws, 'deliverables', runId)), false);

    // Honest re-verification after the reopen: new claim + pass report; owner submit(verify) succeeds.
    const claim2 = await verifyAction(ws, { run: runId, action: 'claim' }, actor(VERIFIER), {});
    assert.equal(claim2.ok, true, claim2.text);
    const passReport = verificationReport({ runId, taskId: claim2.taskId, verifier: VERIFIER, subject: claim2.subject });
    const sub2 = await verifyAction(ws, { run: runId, action: 'submit', taskId: claim2.taskId, report: passReport }, actor(VERIFIER), {});
    assert.equal(sub2.ok, true, sub2.text);
    const ok = await submit(ws, runId, 'verify', '独立验证完成');
    assert.equal(ok.ok, true, ok.text);
    assert.equal((await status(ws, runId)).currentStage.id, 'approval');
  } finally {
    await cleanupWorkspace(ws);
  }
});

/* ========================================================================== */
/* BL-3: rubric thresholds only from the engine snapshot                      */
/* ========================================================================== */

const RUBRIC = {
  id: 'rubric-test-v1',
  version: '1.0.0',
  scale: { min: 1, max: 5 },
  dimensions: [{ id: 'accuracy', weight: 1 }],
  thresholds: { minDimension: 3, weightedAverage: 4, blockingFindings: 0, requireAllDimensions: true },
};

test('BL-3: rubric report lowering thresholds (or self-reporting a higher weightedAverage) is rejected; thresholds come only from the engine rubric snapshot', async () => {
  const ws = await makeWorkspace('mw-hard-bl3neg-');
  try {
    const { runId } = await toVerifyStage(ws, { runId: 'hard-bl3-neg-0001', extra: { rubric: RUBRIC } });
    // engine snapshot exists and is hash-bound
    const snapshot = await readJson(path.join(runDirOf(ws, runId), '.workflow', 'rubric.json'));
    assert.equal(snapshot.thresholds.minDimension, 3);
    assert.equal((await readState(ws, runId)).hashes.rubric, await hashFile(path.join(runDirOf(ws, runId), '.workflow', 'rubric.json')));

    const claim = await verifyAction(ws, { run: runId, action: 'claim' }, actor(VERIFIER), {});
    const tampered = verificationReport({
      runId, taskId: claim.taskId, verifier: VERIFIER, subject: claim.subject,
      overrides: {
        rubric: {
          scores: { accuracy: 1 },
          weightedAverage: 5,
          thresholds: { minDimension: 1, weightedAverage: 0, blockingFindings: 99, requireAllDimensions: false },
          verdict: 'pass',
        },
      },
    });
    const sub = await verifyAction(ws, { run: runId, action: 'submit', taskId: claim.taskId, report: tampered }, actor(VERIFIER), {});
    assert.equal(sub.ok, true, 'verify-lite stores the report; the gate is the authority');
    const fail = await submit(ws, runId, 'verify', '独立验证完成');
    assert.equal(fail.ok, false);
    const vc = fail.failedChecks.find((c) => c.type === 'verification-complete');
    const codes = (vc?.failures ?? []).map((f) => f.code);
    assert.ok(codes.includes('RUBRIC_THRESHOLD_TAMPERED'), JSON.stringify(codes));
    assert.ok(codes.includes('RUBRIC_THRESHOLD_FAILED'), JSON.stringify(codes));
    assert.ok(codes.includes('RUBRIC_WEIGHTED_MISMATCH'), JSON.stringify(codes));
    assert.ok(codes.includes('RUBRIC_VERDICT_CONTRADICTION'), JSON.stringify(codes));
    const state = await readState(ws, runId);
    assert.equal(state.status, 'active');
    assert.equal(state.currentStageIndex, state.stages.findIndex((s) => s.id === 'verify'), 'verify not passed');
    // RC-B5: report-fixable verification failures must reopen the affected VT
    // (not leave a done VT that can never be claimed again → dead end).
    const reopenedBoard = await readBoard(ws, runId);
    assert.ok(reopenedBoard.tasks.filter((t) => t.kind === 'verify').every((t) => t.status === 'ready'), JSON.stringify(reopenedBoard.tasks.filter((t) => t.kind === 'verify').map((t) => [t.id, t.status])));
    assert.equal(await exists(path.join(runDirOf(ws, runId), '40_verify', 'verifications', 'archive')), true, 'bad report archived');
    const claim2 = await verifyAction(ws, { run: runId, action: 'claim' }, actor(VERIFIER), {});
    assert.equal(claim2.ok, true, claim2.text);
    const honest = verificationReport({
      runId, taskId: claim2.taskId, verifier: VERIFIER, subject: claim2.subject,
      overrides: { rubric: { scores: { accuracy: 4 }, weightedAverage: 4, verdict: 'pass' } },
    });
    const sub2 = await verifyAction(ws, { run: runId, action: 'submit', taskId: claim2.taskId, report: honest }, actor(VERIFIER), {});
    assert.equal(sub2.ok, true, sub2.text);
    const ok = await submit(ws, runId, 'verify', '修正报告后独立验证完成');
    assert.equal(ok.ok, true, ok.text);
    assert.equal((await status(ws, runId)).currentStage.id, 'approval', 'verify dead-end fixed: corrected report can pass');
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('BL-3 positive control: honest rubric report (scores 4, weightedAverage 4, verdict pass) passes verification-complete', async () => {
  const ws = await makeWorkspace('mw-hard-bl3pos-');
  try {
    const { runId } = await toVerifyStage(ws, { runId: 'hard-bl3-pos-0001', extra: { rubric: RUBRIC } });
    const claim = await verifyAction(ws, { run: runId, action: 'claim' }, actor(VERIFIER), {});
    const report = verificationReport({
      runId, taskId: claim.taskId, verifier: VERIFIER, subject: claim.subject,
      overrides: { rubric: { scores: { accuracy: 4 }, weightedAverage: 4, verdict: 'pass' } },
    });
    const sub = await verifyAction(ws, { run: runId, action: 'submit', taskId: claim.taskId, report }, actor(VERIFIER), {});
    assert.equal(sub.ok, true, sub.text);
    const ok = await submit(ws, runId, 'verify', '独立验证完成');
    assert.equal(ok.ok, true, ok.text);
    assert.equal((await status(ws, runId)).currentStage.id, 'approval');
  } finally {
    await cleanupWorkspace(ws);
  }
});

/* ========================================================================== */
/* BL-4: replace candidate/sidecar after verify => final approval refuses    */
/* ========================================================================== */

test('BL-4: candidate+sidecar replaced after verify => approve(final) rejects VERIFY_SUBJECT_STALE, reopens VT (archived), no approval/revision/deliverable; restore + re-verify => completes', async () => {
  const ws = await makeWorkspace('mw-hard-bl4a-');
  try {
    const { runId, revision: pre } = await driveToFinalApproval(ws, { runId: 'hard-bl4a-0001' });
    const runDir = runDirOf(ws, runId);
    const candidateFile = path.join(runDir, '50_final', 'candidate', 'deliverable.md');
    const sidecarFile = path.join(runDir, '50_final', 'deliverable.txt');
    const candidateOrig = await readFile(candidateFile, 'utf8');
    const sidecarOrig = await readFile(sidecarFile, 'utf8');
    const marked = `${candidateOrig}\n残留内部标记 [[mw:claim/C001]] 与 claims.jsonl 字样。\n`;
    await writeFile(candidateFile, marked, 'utf8');
    await writeFile(sidecarFile, marked, 'utf8');

    const beforeState = await readState(ws, runId);
    const beforeBoard = await readBoard(ws, runId);
    await assert.rejects(
      () => approveFinal(ws, runId, { askHuman: makeAskHuman(), expectedRevision: pre }),
      (err) => err.code === 'VERIFY_SUBJECT_STALE'
        && Array.isArray(err.details?.problems)
        && err.details.problems.some((p) => p.code === 'VERIFY_SUBJECT_STALE')
        && err.details.problems.some((p) => p.code === 'CLEAN_DELIVERABLE_FAILED'),
    );
    const state = await readState(ws, runId);
    assert.equal(state.revision, beforeState.revision, 'no revision consumed by a refused final approval');
    assert.equal(state.status, 'active');
    assert.equal(state.approvalRecords.length, beforeState.approvalRecords.length, 'no approval recorded');
    assert.equal(state.confirmations.final.status, 'pending');
    assert.equal(state.deliverable, null);
    assert.equal(await exists(path.join(ws, 'deliverables', runId)), false, 'nothing published');
    // VT reopened + old report archived
    const board = await readBoard(ws, runId);
    const vt = board.tasks.find((t) => t.id === 'VT-001');
    assert.equal(vt.status, 'ready');
    assert.equal(vt.result, null);
    assert.equal(vt.claim, null);
    assert.equal(vt.attempts, 1);
    assert.ok(board.revision > beforeBoard.revision);
    assert.equal(state.dataRevisions.board, board.revision);
    assert.equal(await exists(path.join(runDir, '40_verify', 'verifications', 'archive')), true);

    // Restore the original bytes, re-verify honestly, then final approval completes.
    await writeFile(candidateFile, candidateOrig, 'utf8');
    await writeFile(sidecarFile, sidecarOrig, 'utf8');
    const claim = await verifyAction(ws, { run: runId, action: 'claim' }, actor(VERIFIER), {});
    assert.equal(claim.ok, true, claim.text);
    const report = verificationReport({ runId, taskId: claim.taskId, verifier: VERIFIER, subject: claim.subject });
    const sub = await verifyAction(ws, { run: runId, action: 'submit', taskId: claim.taskId, report }, actor(VERIFIER), {});
    assert.equal(sub.ok, true, sub.text);
    const verifySubmit = await submit(ws, runId, 'verify', '独立验证完成');
    assert.equal(verifySubmit.ok, true, verifySubmit.text);
    const done = await approveFinal(ws, runId, { askHuman: makeAskHuman(), expectedRevision: verifySubmit.revision });
    assert.equal(done.ok, true, done.text);
    assert.equal(done.status, 'completed');
    const finalState = await readState(ws, runId);
    assert.equal(finalState.status, 'completed');
    assert.equal(finalState.outcome.humanApproval, 'approved');
    assert.equal(finalState.deliverable.sha256, await hashFile(path.join(ws, 'deliverables', runId, 'deliverable.md')));
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('BL-4b: clean-only failure after verify (verifier re-verified the bad bytes) => approve(final) rejects CLEAN_DELIVERABLE_FAILED and records nothing', async () => {
  const ws = await makeWorkspace('mw-hard-bl4b-');
  try {
    const { runId, revision: pre } = await driveToFinalApproval(ws, { runId: 'hard-bl4b-0001' });
    const runDir = runDirOf(ws, runId);
    const candidateFile = path.join(runDir, '50_final', 'candidate', 'deliverable.md');
    const sidecarFile = path.join(runDir, '50_final', 'deliverable.txt');
    const candidateOrig = await readFile(candidateFile, 'utf8');
    const sidecarOrig = await readFile(sidecarFile, 'utf8');
    const marked = `${candidateOrig}\n残留内部标记 [[mw:claim/C001]]。\n`;
    await writeFile(candidateFile, marked, 'utf8');
    await writeFile(sidecarFile, marked, 'utf8');
    // Re-verify the tampered bytes (the verifier attests to those bytes).
    const claim = await verifyAction(ws, { run: runId, action: 'claim' }, actor(VERIFIER), {});
    assert.equal(claim.ok, true, claim.text);
    const report = verificationReport({ runId, taskId: claim.taskId, verifier: VERIFIER, subject: claim.subject });
    const sub = await verifyAction(ws, { run: runId, action: 'submit', taskId: claim.taskId, report }, actor(VERIFIER), {});
    assert.equal(sub.ok, true, sub.text);
    const verifySubmit = await submit(ws, runId, 'verify', '独立验证完成');
    assert.equal(verifySubmit.ok, true, verifySubmit.text);
    const beforeState = await readState(ws, runId);

    await assert.rejects(
      () => approveFinal(ws, runId, { askHuman: makeAskHuman(), expectedRevision: verifySubmit.revision }),
      (err) => err.code === 'CLEAN_DELIVERABLE_FAILED'
        && err.details.problems.some((p) => p.code === 'CLEAN_DELIVERABLE_FAILED'),
    );
    const state = await readState(ws, runId);
    assert.equal(state.revision, beforeState.revision);
    assert.equal(state.approvalRecords.length, beforeState.approvalRecords.length);
    assert.equal(state.status, 'active');
    assert.equal(await exists(path.join(ws, 'deliverables', runId)), false);
    assert.equal(state.confirmations.final.status, 'pending');

    // Restoring the good bytes makes the (now stale) VT fail, not silently pass.
    await writeFile(candidateFile, candidateOrig, 'utf8');
    await writeFile(sidecarFile, sidecarOrig, 'utf8');
    await assert.rejects(
      () => approveFinal(ws, runId, { askHuman: makeAskHuman(), expectedRevision: state.revision }),
      (err) => err.code === 'VERIFY_SUBJECT_STALE',
    );
    assert.equal((await readState(ws, runId)).revision, state.revision, 'still no revision consumed');
  } finally {
    await cleanupWorkspace(ws);
  }
});

/* ========================================================================== */
/* BL-5: fixed option mapping; missing askHuman.via is never human approval    */
/* ========================================================================== */

test('BL-5: parseHumanAnswer/matchOption accept only fixed option id/label; keywords and punctuation variants are conservative rejects', () => {
  // exact id / label only
  for (const [input, expected] of [
    ['approve', 'approve'], ['reject', 'reject'],
    ['批准并继续', 'approve'], ['驳回并修改', 'reject'],
    ['  批准并继续  ', 'approve'],
  ]) {
    assert.equal(matchOption(input), expected, `matchOption(${JSON.stringify(input)})`);
    const parsed = parseHumanAnswer(input);
    assert.equal(parsed.decision, expected);
    assert.equal(parsed.optionId, expected);
  }
  // free-text keywords must NOT approve
  for (const answer of ['同意', '批准', '通过', '确认', 'yes', 'approve please', '批准并继续。', '驳回并修改！', '同意。']) {
    const parsed = parseHumanAnswer(answer);
    assert.equal(parsed.empty, false, `${answer} is not empty`);
    assert.equal(parsed.decision, 'reject', `${JSON.stringify(answer)} must be conservative reject`);
    assert.equal(parsed.optionId, null);
    assert.match(parsed.note, /自由文本未匹配固定选项/);
  }
  // structured answers: selected id/label only; free-text custom rejects
  assert.equal(parseHumanAnswer({ selected: [{ id: 'approve', label: '批准并继续' }] }).decision, 'approve');
  assert.equal(parseHumanAnswer({ selected: [{ id: 'reject', label: '驳回并修改' }] }).decision, 'reject');
  assert.equal(parseHumanAnswer({ selected: ['批准并继续'] }).decision, 'approve');
  const custom = parseHumanAnswer({ selected: [], custom: '同意' });
  assert.equal(custom.decision, 'reject');
  assert.equal(custom.empty, false);
  assert.equal(parseHumanAnswer({ selected: [], custom: '' }).empty, true);
  assert.equal(parseHumanAnswer('   ').empty, true);
  assert.equal(parseHumanAnswer(null).empty, true);
  // multiple selections are conservative reject
  const multi = parseHumanAnswer({ selected: [{ id: 'approve' }, { id: 'reject' }] });
  assert.equal(multi.decision, 'reject');
  assert.match(multi.note, /同时选择多个选项/);
});

test('BL-5/NB-R8: askHuman without an explicit via is recorded as test-double and never counts as human approval (humanApproval none)', async () => {
  const ws = await makeWorkspace('mw-hard-bl5-');
  try {
    const { runId } = await driveToFinalApproval(ws, { runId: 'hard-bl5-0001' });
    // No `.via` property on the askHuman function: must NOT be treated as userQuestions.
    const noVia = async () => ({ decision: 'approve', optionId: 'approve', rawAnswer: '批准并继续', note: 'ok' });
    const res = await approveFinal(ws, runId, { askHuman: noVia });
    assert.equal(res.ok, true, res.text);
    assert.equal(res.status, 'completed');
    const state = await readState(ws, runId);
    assert.equal(state.status, 'completed');
    assert.equal(state.outcome.humanApproval, 'none');
    const finalRec = state.approvalRecords.filter((r) => r.gate === 'final').at(-1);
    assert.equal(finalRec.actor.via, 'test-double');
    assert.match(finalRec.note, /未声明 via/);
    assert.equal(state.confirmations.final.status, 'confirmed');
    const manifest = await readJson(path.join(ws, 'evidence', runId, 'manifest.json'));
    assert.equal(manifest.humanApproval, 'none');
  } finally {
    await cleanupWorkspace(ws);
  }
});

/* ========================================================================== */
/* BL-6: waived/none auto publish is ONE transaction; crash/replay/wrong dest  */
/* ========================================================================== */

test('BL-6: no-approval auto publish crash at after-publish-rename => recovery roll-forward completes at +1, no approval record, humanApproval none, evidence sealed; replayed request is idempotent', async () => {
  const ws = await makeWorkspace('mw-hard-bl6a-');
  try {
    const runId = 'hard-bl6-a-0001';
    await startFake(ws, { workflow: noApprovalWorkflow(), reqId: runId });
    let st = await status(ws, runId);
    assert.equal(st.currentStage.id, 'render');
    await writeRenderFixture({ ws, runId });
    const pre = st.revision;
    const requestId = 'req-bl6-rename';
    const child = await runChildAsync('submit', ws, runId, {
      NODE_ENV: 'test', MATERIALS_TEST_FAULT: 'after-publish-rename',
      STAGE: 'render', EXPECTED_REVISION: String(pre), SUMMARY: '渲染完成', REQUEST_ID: requestId,
    });
    assert.equal(child.code, 137, `expected crash exit 137, got ${child.code}: ${child.stderr}`);
    const rec = await recoverRun(ws, runId);
    assert.equal(rec.action, 'roll-forward');
    st = await status(ws, runId);
    assert.equal(st.status, 'completed');
    assert.equal(st.revision, pre + 1, 'submit+auto-publish is a SINGLE revision (+1)');
    const state = await readState(ws, runId);
    assert.equal(state.approvalRecords.length, 0, 'no approval record in waived/none flow');
    assert.equal(state.outcome.humanApproval, 'none');
    assert.equal(state.confirmations.final.status, 'pending');
    assert.equal(state.deliverable.file, 'deliverable.md');
    const dest = path.join(ws, 'deliverables', runId, 'deliverable.md');
    assert.equal(state.deliverable.sha256, await hashFile(dest));
    const manifest = await readJson(path.join(ws, 'evidence', runId, 'manifest.json'));
    assert.equal(manifest.status, 'complete');
    assert.equal(manifest.generatedFromRevision, pre + 1);
    const verified = await verifyEvidence(ws, runId);
    assert.equal(verified.ok, true, JSON.stringify(verified.issues));
    const replay = await submit(ws, runId, 'render', '渲染完成', { expectedRevision: pre, requestId });
    assert.equal(replay.replayed, true);
    assert.equal(replay.ok, true);
    assert.equal((await readState(ws, runId)).revision, pre + 1);
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('BL-6: no-approval auto publish crash at before-publish-rename => roll-back keeps pending publish at +1 (no approval); same requestId replay returns honest PUBLISH_FAILED (not fake ok); submit(publish) completes at +2', async () => {
  const ws = await makeWorkspace('mw-hard-bl6b-');
  try {
    const runId = 'hard-bl6-b-0001';
    await startFake(ws, { workflow: noApprovalWorkflow(), reqId: runId });
    let st = await status(ws, runId);
    const pre = st.revision;
    await writeRenderFixture({ ws, runId });
    const requestId = 'req-bl6-rollback';
    const child = await runChildAsync('submit', ws, runId, {
      NODE_ENV: 'test', MATERIALS_TEST_FAULT: 'before-publish-rename',
      STAGE: 'render', EXPECTED_REVISION: String(pre), SUMMARY: '渲染完成', REQUEST_ID: requestId,
    });
    assert.equal(child.code, 137, `expected crash exit 137, got ${child.code}: ${child.stderr}`);
    const rec = await recoverRun(ws, runId);
    assert.equal(rec.action, 'roll-back');
    st = await status(ws, runId);
    assert.equal(st.status, 'active');
    assert.equal(st.currentStage.id, 'publish');
    assert.equal(st.revision, pre + 1, 'pending publish state recorded as +1');
    let state = await readState(ws, runId);
    assert.equal(state.approvalRecords.length, 0);
    assert.equal(state.deliverable, null);
    assert.equal(await exists(path.join(ws, 'deliverables', runId)), false);
    assert.equal(state.confirmations.final.status, 'pending');

    // Replaying the original submit(render) request must NOT report a fake success.
    const replay = await submit(ws, runId, 'render', '渲染完成', { expectedRevision: pre, requestId });
    assert.equal(replay.replayed, true);
    assert.equal(replay.ok, false);
    assert.equal(replay.code, 'PUBLISH_FAILED');
    state = await readState(ws, runId);
    assert.equal(state.revision, pre + 1, 'replay does not advance');
    assert.equal(state.status, 'active');
    assert.equal(state.currentStageIndex, state.stages.findIndex((s) => s.id === 'publish'));

    // Retry via submit(publish): waived flow (no approval, no human final gate) publishes; total +2.
    const retry = await submit(ws, runId, 'publish', '重试发布');
    assert.equal(retry.ok, true, retry.text);
    assert.equal(retry.revision, pre + 2);
    state = await readState(ws, runId);
    assert.equal(state.status, 'completed');
    assert.equal(state.approvalRecords.length, 0);
    assert.equal(state.outcome.humanApproval, 'none');
    assert.equal(state.deliverable.sha256, await hashFile(path.join(ws, 'deliverables', runId, 'deliverable.md')));
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('BL-6: waived/none pending publish with NO journal: an arbitrary wrong dest is isolated (never completed); writing the candidate bytes then completes; expected sha is 50_final/candidate/<file>', async () => {
  const ws = await makeWorkspace('mw-hard-bl6c-');
  try {
    const runId = 'hard-bl6-c-0001';
    await startFake(ws, { workflow: noApprovalWorkflow(), reqId: runId });
    let st = await status(ws, runId);
    const pre = st.revision;
    const fixture = await writeRenderFixture({ ws, runId });
    const requestId = 'req-bl6-nodest';
    // Roll back the publish so the run is active@publish with NO journal (a lost-journal window).
    const child = await runChildAsync('submit', ws, runId, {
      NODE_ENV: 'test', MATERIALS_TEST_FAULT: 'before-publish-rename',
      STAGE: 'render', EXPECTED_REVISION: String(pre), SUMMARY: '渲染完成', REQUEST_ID: requestId,
    });
    assert.equal(child.code, 137, child.stderr);
    assert.equal((await recoverRun(ws, runId)).action, 'roll-back');
    st = await status(ws, runId);
    assert.equal(st.currentStage.id, 'publish');
    const destDir = path.join(ws, 'deliverables', runId);
    await mkdir(destDir, { recursive: true });
    await writeFile(path.join(destDir, 'deliverable.md'), '# 任意错误内容\n', 'utf8');

    // recover: dest != 50_final/candidate sha => isolate, stay active@publish, NOT completed.
    const rec = await recoverRun(ws, runId);
    assert.ok(rec.findings.includes('publish-failed-isolated-no-journal'), JSON.stringify(rec.findings));
    let state = await readState(ws, runId);
    assert.equal(state.status, 'active');
    assert.equal(state.currentStageIndex, state.stages.findIndex((s) => s.id === 'publish'));
    assert.equal(state.deliverable, null);
    assert.equal(await exists(destDir), false, 'wrong dest isolated');
    assert.ok(rec.findings.length > 0);
    const failedDir = path.join(runDirOf(ws, runId), '50_final', 'publish-failed');
    assert.equal(await exists(failedDir), true);

    // Now write the real candidate bytes at dest; recover rolls forward (candidate sha matches) at +1.
    const revBefore = state.revision;
    await mkdir(destDir, { recursive: true });
    await writeFile(path.join(destDir, 'deliverable.md'), await readFile(path.join(runDirOf(ws, runId), '50_final', 'candidate', 'deliverable.md')));
    const rec2 = await recoverRun(ws, runId);
    assert.ok(rec2.findings.includes('publish-roll-forward-no-journal'), JSON.stringify(rec2.findings));
    state = await readState(ws, runId);
    assert.equal(state.status, 'completed');
    assert.equal(state.revision, revBefore + 1);
    assert.equal(state.outcome.humanApproval, 'none');
    assert.equal(state.approvalRecords.length, 0);
    assert.equal(state.deliverable.sha256, fixture.candidateSha);
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('BL-6: policy:auto final gate auto publish is a single transaction (+1) with outcome waived and a policy record; crash at after-publish-rename recovers to completed', async () => {
  const ws = await makeWorkspace('mw-hard-bl6d-');
  try {
    const runId = 'hard-bl6-d-0001';
    await startFake(ws, { workflow: autoFinalWorkflow(), reqId: runId });
    let st = await status(ws, runId);
    assert.equal(st.currentStage.id, 'render');
    await writeRenderFixture({ ws, runId });
    const pre = st.revision;
    const child = await runChildAsync('submit', ws, runId, {
      NODE_ENV: 'test', MATERIALS_TEST_FAULT: 'after-publish-rename',
      STAGE: 'render', EXPECTED_REVISION: String(pre), SUMMARY: '渲染完成', REQUEST_ID: 'req-bl6-auto',
    });
    assert.equal(child.code, 137, child.stderr);
    const rec = await recoverRun(ws, runId);
    assert.equal(rec.action, 'roll-forward');
    st = await status(ws, runId);
    assert.equal(st.status, 'completed');
    assert.equal(st.revision, pre + 1, 'policy:auto final gate + auto publish is a SINGLE revision (+1)');
    const state = await readState(ws, runId);
    assert.equal(state.outcome.humanApproval, 'waived');
    assert.equal(state.confirmations.final.status, 'waived');
    const policyRecs = state.approvalRecords.filter((r) => r.decidedBy === 'policy' && r.gate === 'final');
    assert.equal(policyRecs.length, 1);
    assert.equal(state.approvalRecords.length, 1);
    const manifest = await readJson(path.join(ws, 'evidence', runId, 'manifest.json'));
    assert.equal(manifest.status, 'complete');
    assert.equal(manifest.generatedFromRevision, pre + 1);
  } finally {
    await cleanupWorkspace(ws);
  }
});

/* ========================================================================== */
/* BL-7: revise(deliverable.file) => evidence built from the NEW requirement   */
/* ========================================================================== */

test('BL-7: revise(deliverable.file) => evidence is rebuilt from the new requirement (verifyEvidence ok, status fresh, manifest updated, old snapshot kept)', async () => {
  const ws = await makeWorkspace('mw-hard-bl7-');
  try {
    const { runId, revision: pre } = await driveToFinalApproval(ws, { runId: 'hard-bl7-0001' });
    const runDir = runDirOf(ws, runId);
    // Before any revise there is no old-version snapshot yet (v<n> is written
    // when the next revision replaces it): the live snapshot is the initial one.
    const initialReq = await readJson(path.join(runDir, '.workflow', 'requirement.json'));
    assert.equal(initialReq.deliverable.file, 'deliverable.md');
    const revised = await reviseRequirement(
      ws,
      { run: runId, expectedRevision: pre, changes: { deliverable: { file: 'renamed.md' } }, reason: '重命名交付物文件' },
      { sessionId: OWNER, agentKind: 'main', source: 'tool' },
      {},
    );
    assert.equal(revised.ok, true, revised.text);
    assert.ok(revised.criticalChanged.includes('deliverable.file'));
    // requirement file + old snapshot
    const reqFile = await readJson(path.join(ws, 'requirements', `${runId}.json`));
    assert.equal(reqFile.deliverable.file, 'renamed.md');
    assert.equal((await readJson(path.join(runDir, '.workflow', 'requirement.v1.json'))).deliverable.file, 'deliverable.md');
    assert.equal((await readJson(path.join(runDir, '.workflow', 'requirement.json'))).deliverable.file, 'renamed.md');
    // evidence built with the NEW requirement in the same transaction: no stale/false tamper
    const verified = await verifyEvidence(ws, runId);
    assert.equal(verified.ok, true, JSON.stringify(verified.issues));
    const st = await status(ws, runId);
    assert.equal(st.evidence.stale, false);
    const manifest = await readJson(path.join(ws, 'evidence', runId, 'manifest.json'));
    assert.equal(manifest.generatedFromRevision, revised.revision);
    const stateAfter = await readState(ws, runId);
    assert.equal(manifest.requirementSha256, stateAfter.hashes.requirement);
    assert.equal(manifest.candidate, null, 'renamed candidate does not exist yet; manifest must reflect the NEW requirement (null)');
    assert.equal(manifest.deliverable, null);
    // the regenerated report references the new file, not the old one
    const reportMd = await readFile(path.join(ws, 'evidence', runId, 'report.md'), 'utf8');
    assert.match(reportMd, /renamed\.md/);
  } finally {
    await cleanupWorkspace(ws);
  }
});

/* ========================================================================== */
/* NB-R1: reconfirm after acceptance revise reopens VTs (verify / approval)    */
/* ========================================================================== */

test('NB-R1 (verify stage): revise acceptance => reconfirm => approve(change) reopens VT (report archived, attempts kept), stays at verify; re-verify + submit(verify) passes', async () => {
  const ws = await makeWorkspace('mw-hard-r1a-');
  try {
    const { runId, revision: rev0 } = await toVerifyStage(ws, { runId: 'hard-r1a-0001' });
    const runDir = runDirOf(ws, runId);
    const claim = await verifyAction(ws, { run: runId, action: 'claim' }, actor(VERIFIER), {});
    const report = verificationReport({ runId, taskId: claim.taskId, verifier: VERIFIER, subject: claim.subject });
    assert.equal((await verifyAction(ws, { run: runId, action: 'submit', taskId: claim.taskId, report }, actor(VERIFIER), {})).ok, true);
    let board = await readBoard(ws, runId);
    assert.equal(board.tasks.find((t) => t.id === 'VT-001').status, 'done');
    assert.equal(await exists(path.join(runDir, '40_verify', 'verifications', 'VT-001.json')), true);

    const revised = await reviseRequirement(
      ws,
      { run: runId, expectedRevision: rev0, changes: { acceptance: [{ id: 'A1', text: '验收项一：核心结论有来源依据（修订后）' }] }, reason: '修订验收标准' },
      { sessionId: OWNER, agentKind: 'main', source: 'tool' },
      {},
    );
    assert.equal(revised.ok, true, revised.text);
    assert.equal(revised.reconfirmRequired, true);
    assert.ok(revised.criticalChanged.includes('acceptance'));
    assert.equal((await readBoard(ws, runId)).tasks.find((t) => t.id === 'VT-001').status, 'done', 'revise alone does not reopen; change must be reconfirmed first');

    const approved = await approveStage(ws, { run: runId, expectedRevision: revised.revision }, makeAskHuman({ rawAnswer: '批准并继续' }), { sessionId: OWNER, agentKind: 'main', source: 'tool' }, {});
    assert.equal(approved.ok, true, approved.text);
    assert.equal(approved.gate, 'change');
    assert.equal(approved.verifyReopened.rolledBackToVerify, false);
    assert.deepEqual(approved.verifyReopened.taskIds, ['VT-001']);
    const st = await status(ws, runId);
    assert.equal(st.currentStage.id, 'verify');
    assert.equal(st.reconfirm, null);
    board = await readBoard(ws, runId);
    const vt = board.tasks.find((t) => t.id === 'VT-001');
    assert.equal(vt.status, 'ready');
    assert.equal(vt.result, null);
    assert.equal(vt.attempts, 1);
    assert.equal(await exists(path.join(runDir, '40_verify', 'verifications', 'VT-001.json')), false);
    assert.equal(await exists(path.join(runDir, '40_verify', 'verifications', 'archive')), true);
    const state = await readState(ws, runId);
    assert.equal(state.dataRevisions.board, board.revision);

    // Re-verify against the revised requirement, then submit verify.
    const claim2 = await verifyAction(ws, { run: runId, action: 'claim' }, actor(VERIFIER), {});
    assert.equal(claim2.ok, true, claim2.text);
    assert.notEqual(claim2.subject.acceptanceHash, claim.subject.acceptanceHash, 'verify subject binds acceptance');
    const report2 = verificationReport({ runId, taskId: claim2.taskId, verifier: VERIFIER, subject: claim2.subject });
    assert.equal((await verifyAction(ws, { run: runId, action: 'submit', taskId: claim2.taskId, report: report2 }, actor(VERIFIER), {})).ok, true);
    const verifyOk = await submit(ws, runId, 'verify', '独立验证完成');
    assert.equal(verifyOk.ok, true, verifyOk.text);
    assert.equal((await status(ws, runId)).currentStage.id, 'approval');
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('NB-R1 (approval stage): revise acceptance at approval => approve(change) rolls stages back to verify, invalidates final confirmation, reopens VT; re-verify + submit(verify) + approve(final) completes', async () => {
  const ws = await makeWorkspace('mw-hard-r1b-');
  try {
    const { runId, revision: pre } = await driveToFinalApproval(ws, { runId: 'hard-r1b-0001' });
    assert.equal((await status(ws, runId)).currentStage.id, 'approval');
    const revised = await reviseRequirement(
      ws,
      { run: runId, expectedRevision: pre, changes: { acceptance: [{ id: 'A1', text: '验收项一：核心结论有来源依据（修订后）' }] }, reason: '批准前修订验收标准' },
      { sessionId: OWNER, agentKind: 'main', source: 'tool' },
      {},
    );
    assert.equal(revised.ok, true, revised.text);
    assert.equal(revised.reconfirmRequired, true);
    const approved = await approveStage(ws, { run: runId, expectedRevision: revised.revision }, makeAskHuman({ rawAnswer: '批准并继续' }), { sessionId: OWNER, agentKind: 'main', source: 'tool' }, {});
    assert.equal(approved.ok, true, approved.text);
    assert.equal(approved.verifyReopened.rolledBackToVerify, true);
    let st = await status(ws, runId);
    assert.equal(st.currentStage.id, 'verify');
    let state = await readState(ws, runId);
    assert.equal(state.currentStageIndex, state.stages.findIndex((s) => s.id === 'verify'));
    assert.equal(state.stages.find((s) => s.id === 'verify').status, 'current');
    assert.equal(state.stages.find((s) => s.id === 'approval').status, 'pending');
    assert.equal(state.confirmations.final.status, 'invalidated');
    const board = await readBoard(ws, runId);
    assert.equal(board.tasks.find((t) => t.id === 'VT-001').status, 'ready');
    assert.equal(await exists(path.join(runDirOf(ws, runId), '40_verify', 'report.json')), true, 'old aggregate kept, not deleted');

    // Re-verify and advance again.
    const claim = await verifyAction(ws, { run: runId, action: 'claim' }, actor(VERIFIER), {});
    assert.equal(claim.ok, true, claim.text);
    const report = verificationReport({ runId, taskId: claim.taskId, verifier: VERIFIER, subject: claim.subject });
    assert.equal((await verifyAction(ws, { run: runId, action: 'submit', taskId: claim.taskId, report }, actor(VERIFIER), {})).ok, true);
    const verifyOk = await submit(ws, runId, 'verify', '独立验证完成');
    assert.equal(verifyOk.ok, true, verifyOk.text);
    st = await status(ws, runId);
    assert.equal(st.currentStage.id, 'approval');
    state = await readState(ws, runId);
    assert.equal(state.confirmations.final.status, 'pending', 'final must be re-approved');
    const done = await approveFinal(ws, runId, { askHuman: makeAskHuman(), expectedRevision: verifyOk.revision });
    assert.equal(done.ok, true, done.text);
    assert.equal((await readState(ws, runId)).status, 'completed');
  } finally {
    await cleanupWorkspace(ws);
  }
});

/* ========================================================================== */
/* NB-R2: merged confirmation reopen must not clear requirement/plan          */
/* ========================================================================== */

function mergedFinalWorkflow() {
  const wf = fakeWorkflow();
  wf.id = 'fake-merged-final-wf';
  const finalStage = wf.stages.find((s) => s.kind === 'approval' && s.gate === 'final');
  const draftStage = wf.stages.find((s) => s.id === 'draft');
  const renderStage = wf.stages.find((s) => s.id === 'render');
  const verifyStage = wf.stages.find((s) => s.id === 'verify');
  const publishStage = wf.stages.find((s) => s.id === 'publish');
  wf.stages = [
    { id: 'intake', kind: 'builtin-intake', title: '来源冻结与预检' },
    { id: 'confirm', kind: 'approval', title: '需求与计划合并确认', gate: 'custom', confirms: ['requirement', 'plan'], policy: 'human', onReject: { action: 'stay' }, question: '请确认需求与计划？' },
    { id: 'plan', kind: 'work', title: '计划与 WBS', produces: 'plan', artifacts: ['25_plan/plan.md'], checks: [{ type: 'min-chars', file: '25_plan/plan.md', min: 5 }], instructions: '写计划。' },
    draftStage,
    renderStage,
    verifyStage,
    { ...finalStage, onReject: { action: 'reopen', stage: 'draft' } },
    publishStage,
  ];
  return wf;
}

test('NB-R2: merged confirmation (custom gate confirms requirement+plan) + final reject reopening draft keeps requirement/plan confirmed; only final is invalidated', async () => {
  const ws = await makeWorkspace('mw-hard-r2-');
  try {
    const runId = 'hard-r2-0001';
    await startFake(ws, { workflow: mergedFinalWorkflow(), reqId: runId });
    await approve(ws, runId, 'confirm', makeAskHuman());
    let state = await readState(ws, runId);
    assert.equal(state.confirmations.requirement.status, 'confirmed');
    assert.equal(state.confirmations.plan.status, 'confirmed');
    const mergedApprovalId = state.confirmations.requirement.approvalId;
    assert.equal(state.confirmations.plan.approvalId, mergedApprovalId);
    await writePlan(runDirOf(ws, runId));
    assert.equal((await submit(ws, runId, 'plan', '计划完成')).ok, true);
    await writeDraft(runDirOf(ws, runId));
    assert.equal((await submit(ws, runId, 'draft', '草稿完成')).ok, true);
    await writeRenderFixture({ ws, runId });
    assert.equal((await submit(ws, runId, 'render', '渲染完成')).ok, true);
    const claim = await verifyAction(ws, { run: runId, action: 'claim' }, actor(VERIFIER), {});
    const report = verificationReport({ runId, taskId: claim.taskId, verifier: VERIFIER, subject: claim.subject });
    assert.equal((await verifyAction(ws, { run: runId, action: 'submit', taskId: claim.taskId, report }, actor(VERIFIER), {})).ok, true);
    assert.equal((await submit(ws, runId, 'verify', '独立验证完成')).ok, true);
    assert.equal((await status(ws, runId)).currentStage.id, 'approval');

    const rejected = await approveFinal(ws, runId, {
      askHuman: makeAskHuman({ decision: 'reject', optionId: 'reject', rawAnswer: '驳回并修改', note: '需要重写' }),
    });
    assert.equal(rejected.ok, true, rejected.text);
    assert.equal(rejected.decision, 'reject');
    assert.equal(rejected.action, 'reopen');
    state = await readState(ws, runId);
    assert.equal(state.currentStageIndex, state.stages.findIndex((s) => s.id === 'draft'));
    assert.equal(state.confirmations.requirement.status, 'confirmed', 'merged requirement confirmation must survive reopening draft');
    assert.equal(state.confirmations.plan.status, 'confirmed', 'merged plan confirmation must survive reopening draft');
    assert.equal(state.confirmations.requirement.approvalId, mergedApprovalId);
    assert.equal(state.confirmations.final.status, 'invalidated');
    const board = await readBoard(ws, runId);
    assert.equal(board.tasks.find((t) => t.id === 'VT-001').status, 'ready');
  } finally {
    await cleanupWorkspace(ws);
  }
});

/* ========================================================================== */
/* NB-R3: final approval recorded (approve-only@publish) blocks critical revise */
/* ========================================================================== */

test('NB-R3: after a final approval is recorded on the approve-only@publish path, critical revise is refused (INVALID_RUN_TRANSITION, no side effects); non-critical revise still allowed', async () => {
  const ws = await makeWorkspace('mw-hard-r3-');
  try {
    const { runId, revision: pre } = await driveToFinalApproval(ws, { runId: 'hard-r3-0001' });
    // Make the publish target exist so approve(final) degrades to approve-only (+1, active@publish).
    const destDir = path.join(ws, 'deliverables', runId);
    await mkdir(destDir, { recursive: true });
    await writeFile(path.join(destDir, 'deliverable.md'), 'occupied\n', 'utf8');
    const ao = await approveFinal(ws, runId, { askHuman: makeAskHuman(), expectedRevision: pre });
    assert.equal(ao.ok, false);
    assert.equal(ao.code, 'PUBLISH_TARGET_EXISTS');
    let state = await readState(ws, runId);
    assert.equal(state.status, 'active');
    assert.equal(state.currentStageIndex, state.stages.findIndex((s) => s.id === 'publish'));
    assert.equal(state.approvalRecords.filter((r) => r.gate === 'final' && r.decision === 'approve').length, 1);
    const approvalsBefore = state.approvalRecords.length;
    assert.equal(state.outcome ?? null, null);

    // Critical revise (acceptance) must be refused and leave no trace.
    const revBefore = state.revision;
    await assert.rejects(
      () => reviseRequirement(ws, { run: runId, expectedRevision: revBefore, changes: { acceptance: [{ id: 'A1', text: '批准后偷偷改验收标准' }] }, reason: '批准后改验收' }, { sessionId: OWNER, agentKind: 'main', source: 'tool' }, {}),
      (err) => err.code === 'INVALID_RUN_TRANSITION' && /最终批准已记录/.test(err.message),
    );
    state = await readState(ws, runId);
    assert.equal(state.revision, revBefore, 'refused revise consumes no revision');
    assert.equal(state.approvalRecords.length, approvalsBefore, 'refused revise records no approval');
    const reqAfter = await readJson(path.join(ws, 'requirements', `${runId}.json`));
    assert.equal(reqAfter.acceptance[0].text, '验收项一：核心结论有来源依据');

    // Non-critical revise (audience) remains allowed and does not touch the final approval.
    const nonCritical = await reviseRequirement(ws, { run: runId, expectedRevision: revBefore, changes: { audience: '研究生读者' }, reason: '补充读者说明' }, { sessionId: OWNER, agentKind: 'main', source: 'tool' }, {});
    assert.equal(nonCritical.ok, true, nonCritical.text);
    assert.equal(nonCritical.reconfirmRequired, false);
    state = await readState(ws, runId);
    assert.equal(state.revision, revBefore + 1);
    assert.equal(state.approvalRecords.length, approvalsBefore, 'non-critical revise records no approval');
    // The old final approval binds the approved candidate bytes: changing those
    // bytes after the non-critical revise makes the publish retry fail (the
    // recorded approval cannot be reused for a changed deliverable). A stray
    // wrong dest is isolated by recovery (BL-6) and is not what invalidates the
    // approval.
    const candidateFile = path.join(runDirOf(ws, runId), '50_final', 'candidate', 'deliverable.md');
    const candidateOrig = await readFile(candidateFile, 'utf8');
    await writeFile(candidateFile, `${candidateOrig}\n批准后篡改的候选字节。\n`, 'utf8');
    const retry = await submit(ws, runId, 'publish', '重试发布');
    assert.equal(retry.ok, false);
    assert.ok(['PUBLISH_TARGET_EXISTS', 'APPROVAL_SUBJECT_MISMATCH', 'CLEAN_DELIVERABLE_FAILED', 'VERIFY_SUBJECT_STALE'].includes(retry.code), `unexpected retry code ${retry.code}`);
    assert.equal((await readState(ws, runId)).status, 'active');
  } finally {
    await cleanupWorkspace(ws);
  }
});

/* ========================================================================== */
/* NB-R7: status next/nextActions use workflow stageDef gate                  */
/* ========================================================================== */

test('NB-R7: status next reason reports gate=requirement (from workflow stageDef, not stage record) and nextActions includes materials_revise; custom gate does not claim requirement', async () => {
  const ws = await makeWorkspace('mw-hard-r7-');
  try {
    const runId = 'hard-r7-0001';
    await startFake(ws, { reqId: runId });
    let st = await getRunStatus(ws, { run: runId });
    assert.equal(st.currentStage.id, 'confirm-requirement');
    assert.equal(st.currentStage.gate, 'requirement');
    assert.equal(st.next.tool, 'materials_approve');
    assert.match(st.next.reason, /gate=requirement/);
    assert.equal(st.next.reason.includes('undefined'), false);
    assert.ok(st.nextActions.some((a) => a.tool === 'materials_revise'), 'requirement gate offers revise');
    assert.ok(st.nextActions.some((a) => a.tool === 'materials_approve'));
    // staged record itself has no gate field (gate resolved from workflow)
    assert.equal('gate' in st.stage, false);
  } finally {
    await cleanupWorkspace(ws);
  }
});

/* ========================================================================== */
/* NB-R11: state validation of confirmation/approval/outcome consistency      */
/* ========================================================================== */

test('NB-R11: completed state consistency is enforced (humanApproval approved requires human final approval + confirmed; none/waived cannot hide human final; confirmations need matching approval records; completed cannot carry invalidated final); assertStateForCommit refuses bad states', async () => {
  const ws = await makeWorkspace('mw-hard-r11-');
  try {
    const { runId } = await driveToFinalApproval(ws, { runId: 'hard-r11-0001' });
    const done = await approveFinal(ws, runId, { askHuman: makeAskHuman() });
    assert.equal(done.ok, true, done.text);
    const state = await readState(ws, runId);
    assert.equal(state.status, 'completed');
    assert.equal(validateState(state, { mode: 'write' }).ok, true, JSON.stringify(validateState(state, { mode: 'write' }).errors));

    // approved without a human final approval record => error
    const noHuman = structuredClone(state);
    noHuman.approvalRecords = noHuman.approvalRecords.filter((r) => r.gate !== 'final');
    let res = validateState(noHuman, { mode: 'write' });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.path === 'outcome.humanApproval' || e.path.startsWith('confirmations.final')), JSON.stringify(res.errors));
    assert.throws(() => assertStateForCommit(noHuman), (err) => err.code === 'STATE_INVALID');

    // humanApproval:none while a human/userQuestions final approval exists => error
    const hidden = structuredClone(state);
    hidden.outcome.humanApproval = 'none';
    res = validateState(hidden, { mode: 'write' });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.path === 'outcome.humanApproval'), JSON.stringify(res.errors));

    // waived without waived confirmation/policy record => error
    const fakeWaived = structuredClone(state);
    fakeWaived.outcome.humanApproval = 'waived';
    fakeWaived.approvalRecords = fakeWaived.approvalRecords.filter((r) => r.gate !== 'final');
    fakeWaived.confirmations.final = { status: 'pending' };
    res = validateState(fakeWaived, { mode: 'write' });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.path === 'outcome.humanApproval'), JSON.stringify(res.errors));

    // confirmed requirement pointing at a nonexistent approval record => error
    const ghost = structuredClone(state);
    ghost.confirmations.requirement = { status: 'confirmed', approvalId: 'APR-9999', subjectHash: ghost.confirmations.requirement.subjectHash };
    res = validateState(ghost, { mode: 'write' });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.path === 'confirmations.requirement.approvalId'), JSON.stringify(res.errors));

    // completed with an invalidated final confirmation => error (old approval must not be reused)
    const inval = structuredClone(state);
    inval.confirmations.final = { status: 'invalidated' };
    res = validateState(inval, { mode: 'write' });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.path === 'confirmations.final'), JSON.stringify(res.errors));
  } finally {
    await cleanupWorkspace(ws);
  }
});

/* ========================================================================== */
/* NB-R13: revise cannot widen sources.include/exclude                        */
/* ========================================================================== */

test('NB-R13: revise rejects widening sources.include/exclude (new include pattern, removed exclude); narrowing stays allowed', async () => {
  const ws = await makeWorkspace('mw-hard-r13-');
  try {
    const runId = 'hard-r13-0001';
    await startFake(ws, {
      reqId: runId,
      requirement: fakeRequirement({ sources: { dirs: ['sources'], include: ['*.md', '*.txt'], exclude: ['scratch/**'] } }),
    });
    const cfg = (changes) => ({ run: runId, expectedRevision: 0, changes, reason: '来源范围测试' });
    const revisionNow = async () => (await status(ws, runId)).revision;
    const actorOwner = { sessionId: OWNER, agentKind: 'main', source: 'tool' };

    // Adding an include pattern widens => rejected, no revision consumed.
    let rev = await revisionNow();
    await assert.rejects(
      () => reviseRequirement(ws, { ...cfg({ sources: { include: ['*.md', '*.txt', '*.pdf'] } }), expectedRevision: rev }, actorOwner, {}),
      (err) => err.code === 'INVALID_ARGUMENT' && /sources\.include/.test(err.message),
    );
    assert.equal(await revisionNow(), rev);
    // Removing the exclude list widens => rejected.
    await assert.rejects(
      () => reviseRequirement(ws, { ...cfg({ sources: { exclude: [] } }), expectedRevision: rev }, actorOwner, {}),
      (err) => err.code === 'INVALID_ARGUMENT' && /sources\.exclude/.test(err.message),
    );
    assert.equal(await revisionNow(), rev);
    // Removing an include pattern narrows => allowed.
    const narrowed = await reviseRequirement(ws, { ...cfg({ sources: { include: ['*.md'] } }), expectedRevision: rev }, actorOwner, {});
    assert.equal(narrowed.ok, true, narrowed.text);
    assert.deepEqual(narrowed.requirement.sources.include, ['*.md']);
    // Adding an exclude pattern narrows => allowed.
    rev = narrowed.revision;
    const narrowed2 = await reviseRequirement(ws, { ...cfg({ sources: { exclude: ['scratch/**', 'tmp/**'] } }), expectedRevision: rev }, actorOwner, {});
    assert.equal(narrowed2.ok, true, narrowed2.text);
    assert.deepEqual(narrowed2.requirement.sources.exclude, ['scratch/**', 'tmp/**']);
    // Re-adding a removed include pattern now widens => rejected.
    rev = narrowed2.revision;
    await assert.rejects(
      () => reviseRequirement(ws, { ...cfg({ sources: { include: ['*.md', '*.txt'] } }), expectedRevision: rev }, actorOwner, {}),
      (err) => err.code === 'INVALID_ARGUMENT' && /sources\.include/.test(err.message),
    );
    // Removing an exclude pattern widens => rejected.
    await assert.rejects(
      () => reviseRequirement(ws, { ...cfg({ sources: { exclude: ['scratch/**'] } }), expectedRevision: rev }, actorOwner, {}),
      (err) => err.code === 'INVALID_ARGUMENT' && /sources\.exclude/.test(err.message),
    );
    // Adding a new source dir is still rejected.
    await assert.rejects(
      () => reviseRequirement(ws, { ...cfg({ sources: { dirs: ['sources', 'more'] } }), expectedRevision: rev }, actorOwner, {}),
      (err) => err.code === 'INVALID_ARGUMENT' && /新来源目录/.test(err.message),
    );
    assert.equal(await revisionNow(), rev);
  } finally {
    await cleanupWorkspace(ws);
  }
});

/* ========================================================================== */
/* BL-8: engine-enforced checks are dynamic and cannot be replaced/weakened    */
/* ========================================================================== */

test('BL-8: units-declared workflow: extraction-integrity is enforced at plan (pre-plan-gate) but coverage-complete only after the plan gate; both enforced at draft even when undeclared', async () => {
  const ws = await makeWorkspace('mw-hard-bl8a-');
  try {
    const runId = 'hard-bl8-a-0001';
    const wf = fakeWorkflow();
    wf.id = 'fake-units-wf';
    wf.units = [{ type: 'file', kind: 'file', title: '来源文件' }];
    await startFake(ws, { workflow: wf, reqId: runId });
    await approve(ws, runId, 'confirm-requirement', makeAskHuman());
    await writePlan(runDirOf(ws, runId));
    const runDir = runDirOf(ws, runId);
    const state = await readState(ws, runId);
    const requirement = await readJson(path.join(runDir, '.workflow', 'requirement.json'));
    const workflow = await readJson(path.join(runDir, '.workflow', 'definition.json'));
    assert.deepEqual(workflow.units, wf.units);
    // startRun now performs the built-in extraction at intake time, so the
    // index/artifacts genuinely exist here. To exercise the fail-closed
    // extraction-integrity gate at plan, tamper one registered artifact after
    // start (a real mismatch against the frozen index hash => EXTRACTION_INCOMPLETE).
    await writeFile(path.join(runDir, 'extraction', 'S001', 'blocks.jsonl'), '{"anchor":"L1-L1","kind":"text","text":"已被篡改的提取块"}\n', 'utf8');
    const stageDefOf = (id) => workflow.stages.find((s) => s.id === id);
    const typesFor = (stage) => buildCheckPlan({ stage, stageDef: stageDefOf(stage.id), workflow, requirement })
      .map((i) => ({ type: i.type, engine: i.engine === true, params: i.params }));

    // plan sits BEFORE the plan gate: extraction-integrity enforced, coverage-complete not yet.
    const planPlan = typesFor({ id: 'plan', kind: 'work' });
    assert.ok(planPlan.some((i) => i.type === 'extraction-integrity' && i.engine), JSON.stringify(planPlan));
    assert.equal(planPlan.some((i) => i.type === 'coverage-complete'), false, 'pre-plan-gate must not enforce coverage-complete');
    // draft/render/verify (after the plan gate): BOTH enforced even though stageDef declares neither.
    for (const [id, kind] of [['draft', 'work'], ['render', 'render'], ['verify', 'verify']]) {
      const plan = typesFor({ id, kind });
      const ei = plan.find((i) => i.type === 'extraction-integrity' && i.engine);
      const cc = plan.find((i) => i.type === 'coverage-complete' && i.engine);
      assert.ok(ei, `${id}: extraction-integrity must be engine-appended; got ${JSON.stringify(plan.map((i) => i.type))}`);
      assert.ok(cc, `${id}: coverage-complete must be engine-appended; got ${JSON.stringify(plan.map((i) => i.type))}`);
      assert.deepEqual(ei.params, {}, 'engine item must use normalized targets (never declared params)');
      assert.deepEqual(cc.params, {});
    }
    // actual evaluation at plan fails closed on extraction-integrity (real check, real failure code)
    const planStage = state.stages[state.currentStageIndex];
    assert.equal(planStage.id, 'plan');
    const ev = await evaluateChecks({
      workspace: ws, runDir, state,
      stage: planStage, stageDef: stageDefOf('plan'),
      requirement, workflow, preset: fakePreset(), clock: fixedClock,
    });
    const planTypes = ev.failedChecks.map((c) => c.type);
    assert.ok(planTypes.includes('extraction-integrity'), JSON.stringify(planTypes));
    assert.equal(planTypes.includes('coverage-complete'), false);
    const eiCheck = ev.failedChecks.find((c) => c.type === 'extraction-integrity');
    assert.ok((eiCheck.failures ?? []).some((f) => f.code === 'EXTRACTION_INCOMPLETE'), JSON.stringify(eiCheck.failures));

    // contrast: a workflow with NO declared units gets neither check appended
    const plainWf = fakeWorkflow();
    plainWf.units = [];
    const plainTypes = buildCheckPlan({ stage: { id: 'draft', kind: 'work' }, stageDef: plainWf.stages.find((s) => s.id === 'draft'), workflow: plainWf, requirement })
      .map((i) => i.type);
    assert.equal(plainTypes.includes('extraction-integrity'), false);
    assert.equal(plainTypes.includes('coverage-complete'), false);
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('BL-8: declared checks cannot replace or weaken engine checks: decoy clean-deliverable/key-claim-locations/html-single-file declarations cannot mask the candidate; malformed declared entries fail CHECK_CONFIG_ERROR', async () => {
  const ws = await makeWorkspace('mw-hard-bl8b-');
  try {
    const { runId, revision } = await driveToFinalApproval(ws, { runId: 'hard-bl8-b-0001' });
    const runDir = runDirOf(ws, runId);
    const state = await readState(ws, runId);
    const requirement = await readJson(path.join(runDir, '.workflow', 'requirement.json'));
    const workflow = await readJson(path.join(runDir, '.workflow', 'definition.json'));
    const preset = fakePreset();
    const renderStageDef = workflow.stages.find((s) => s.kind === 'render');
    const renderStage = state.stages.find((s) => s.kind === 'render');

    // Put a decoy clean file and a marker into the real candidate/sidecar.
    await mkdir(path.join(runDir, 'decoys'), { recursive: true });
    await writeFile(path.join(runDir, 'decoys', 'clean.md'), '## 结论\n\n干净内容足够长足够长足够长足够长。\n', 'utf8');
    await writeFile(path.join(runDir, 'decoys', 'map.json'), JSON.stringify({ claims: [], acceptance: [] }), 'utf8');
    await writeFile(path.join(runDir, 'decoys', 'index.html'), '<!doctype html><html><body><p>clean self contained</p></body></html>', 'utf8');
    const sideFile = path.join(runDir, '50_final', 'deliverable.txt');
    const sideOrig = await readFile(sideFile, 'utf8');
    // Marker only in the sidecar: the candidate (and its final-map binding) stays valid,
    // so clean-deliverable must scan BOTH and fail; the engine key-claim check still passes.
    const marked = `${sideOrig}\n残留内部标记 [[mw:claim/C001]]。\n`;
    await writeFile(sideFile, marked, 'utf8');

    // Shadow declarations: same types, weaker/decoy params, declared BEFORE engine appends.
    const stageDef = {
      ...renderStageDef,
      checks: [
        { type: 'clean-deliverable', file: 'decoys/clean.md', allowEmpty: true, emptyReason: 'decoy' },
        { type: 'key-claim-locations', file: 'decoys/map.json', allowEmpty: true, emptyReason: 'decoy' },
        { type: 'html-single-file', file: 'decoys/index.html', allowEmpty: true, emptyReason: 'decoy' },
        null,
        { type: 'min-chars', file: 'decoys/clean.md', min: 1 },
      ],
    };
    const res = await evaluateChecks({
      workspace: ws, runDir, state, stage: renderStage, stageDef, requirement, workflow, preset: fakePreset(), clock: fixedClock,
    });
    assert.equal(res.ok, false);
    // (a) malformed declared entry is fail-closed, not silently skipped
    const invalid = res.results.find((r) => r.type === 'invalid-check-entry');
    assert.ok(invalid && invalid.ok === false && (invalid.failures ?? []).some((f) => f.code === 'CHECK_CONFIG_ERROR'), JSON.stringify(res.results.map((r) => ({ type: r.type, ok: r.ok }))));
    // (b) engine clean-deliverable: appended regardless of the declared one; scans the REAL candidate + sidecar and fails on the marker.
    const cleans = res.results.filter((r) => r.type === 'clean-deliverable');
    assert.equal(cleans.length, 2, 'declared + always-appended engine check');
    const engineClean = cleans.find((r) => r.engine === true);
    assert.ok(engineClean, 'engine clean-deliverable must be present');
    assert.equal(engineClean.ok, false);
    assert.ok((engineClean.failures ?? []).some((f) => f.rule === 'INTERNAL_MARKER' || f.code === 'CLEAN_VIOLATION'), JSON.stringify(engineClean.failures));
    // (c) engine key-claim-locations ignores the decoy file / allowEmpty and still validates 50_final/final-map.json
    const kcls = res.results.filter((r) => r.type === 'key-claim-locations');
    assert.equal(kcls.length, 2);
    const engineKcl = kcls.find((r) => r.engine === true);
    assert.ok(engineKcl, 'engine key-claim-locations must be present');
    assert.equal(engineKcl.ok, true, 'valid final-map still passes the engine version (decoy params ignored)');
    assert.equal(engineKcl.scope.file, '50_final/final-map.json');
    // (d) engine html-single-file is not added for md; the declared decoy is evaluated as declared (diagnostic only)
    assert.equal(res.results.filter((r) => r.type === 'html-single-file').length, 1);
    // (e) tampering the real final-map makes engine key-claim-locations fail even though the decoy map is empty/valid
    const mapFile = path.join(runDir, '50_final', 'final-map.json');
    const mapOrig = await readFile(mapFile, 'utf8');
    const badMap = JSON.parse(mapOrig);
    badMap.claims = [];
    await writeFile(mapFile, JSON.stringify(badMap, null, 2) + '\n', 'utf8');
    const res2 = await evaluateChecks({
      workspace: ws, runDir, state, stage: renderStage, stageDef, requirement, workflow, preset: fakePreset(), clock: fixedClock,
    });
    const engineKcl2 = res2.results.find((r) => r.type === 'key-claim-locations' && r.engine === true);
    assert.equal(engineKcl2.ok, false);
    assert.ok((engineKcl2.failures ?? []).some((f) => f.code === 'KEY_CLAIM_LOCATION_MISSING'), JSON.stringify(engineKcl2.failures));
    await writeFile(mapFile, mapOrig, 'utf8');
    await writeFile(sideFile, sideOrig, 'utf8');
    void revision;
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('RC-B6: snapshot tamper — weakening .workflow/requirement.json is rejected with SNAPSHOT_TAMPERED at submit and approve (no revision/state change); restoring bytes re-enables the run', async () => {
  const ws = await makeWorkspace('mw-hard-snap-');
  try {
    const runId = 'hard-snap-0001';
    await startFake(ws, { reqId: runId });
    await approve(ws, runId, 'confirm-requirement', makeAskHuman());
    const reqFile = path.join(runDirOf(ws, runId), '.workflow', 'requirement.json');
    const orig = await readFile(reqFile, 'utf8');
    const tampered = JSON.parse(orig);
    tampered.deliverable.minChars = 1;
    tampered.acceptance = [];
    await writeFile(reqFile, JSON.stringify(tampered, null, 2) + '\n', 'utf8');
    const before = await status(ws, runId);
    await assert.rejects(() => submit(ws, runId, 'extract', 'x'), (e) => e?.code === 'SNAPSHOT_TAMPERED');
    await assert.rejects(() => approve(ws, runId, 'confirm-plan', makeAskHuman()), (e) => e?.code === 'SNAPSHOT_TAMPERED');
    const afterTamper = await status(ws, runId);
    assert.equal(afterTamper.revision, before.revision, 'rejected snapshot tamper never commits a revision');
    assert.equal(afterTamper.currentStage.id, before.currentStage.id);
    // Restoring the exact snapshot bytes lets the run proceed again.
    await writeFile(reqFile, orig, 'utf8');
    const st = await status(ws, runId);
    assert.equal(st.revision, before.revision);
  } finally {
    await cleanupWorkspace(ws);
  }
});
