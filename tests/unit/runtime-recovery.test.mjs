// TEST-STORE-03/05/06/13 + TEST-PROOF-05 + recovery table (§4.8):
// start atomicity/crash, ordinary commit roll-back/roll-forward, single
// publish transaction roll-forward (never mark a valid publish failed),
// no-journal publish roll-forward/isolation, drift detection, evidence
// reconciliation.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFile, writeFile, mkdir, rm, readdir, stat, utimes, appendFile } from 'node:fs/promises';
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
  fakeWorkflow,
  fakePreset,
  fakeRequirement,
  CANDIDATE_TEXT,
} from './helpers/runtime-fixtures.mjs';
import {
  getRunStatus,
  listRuns,
  recoverRun,
  verifyEvidence,
  approveStage,
  startRun,
} from '../../src/api.js';
import { hashFile } from '../../src/fsx.js';

const CHILD = fileURLToPath(new URL('./helpers/runtime-crash-child.mjs', import.meta.url));
const runDirOf = (ws, runId) => path.join(ws, '_dsh', 'runs', runId);
const exists = async (p) => { try { await stat(p); return true; } catch { return false; } };
const readRun = (ws, runId, rel) => readFile(path.join(runDirOf(ws, runId), ...rel.split('/')), 'utf8');
const stateOf = (ws, runId) => readJson(path.join(runDirOf(ws, runId), '.workflow', 'state.json'));
const eventsOf = async (ws, runId) => (await readRun(ws, runId, '.workflow/events.jsonl')).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));

function runChild(op, ws, arg, env = {}) {
  return new Promise((resolve) => {
    const args = [CHILD, op, ws, ...(arg ? [arg] : [])];
    const child = spawn(process.execPath, args, {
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

async function writeStartInput(ws, input) {
  const file = path.join(ws, 'start-input.json');
  await writeFile(file, JSON.stringify(input), 'utf8');
  return file;
}

/* ========================================================================== */
/* TEST-STORE-05: start atomicity                                             */
/* ========================================================================== */

test('TEST-STORE-05 start crash before rename: no half run visible; orphan staging cleaned after TTL; retry works', async () => {
  const ws = await makeWorkspace('mw-store05a-');
  try {
    const crashedId = 'start-crash-stg';
    const inputFile = await writeStartInput(ws, { definition: fakeWorkflow(), preset: fakePreset(), requirement: fakeRequirement(), reqId: crashedId });
    const child = await runChild('start', ws, inputFile, { NODE_ENV: 'test', MATERIALS_TEST_FAULT: 'after-start-staging' });
    assert.equal(child.code, 137, `expected crash exit 137, got ${child.code}: ${child.stderr}`);
    // no half run visible
    assert.equal(await exists(path.join(ws, '_dsh', 'runs', crashedId)), false);
    assert.equal(await exists(path.join(ws, 'requirements', `${crashedId}.json`)), false);
    const runsDir = path.join(ws, '_dsh', 'runs');
    let entries = await readdir(runsDir);
    const staging = entries.find((n) => n.startsWith(`.tmp-${crashedId}-`));
    assert.ok(staging, `orphan staging should exist, got ${entries}`);
    assert.equal((await listRuns(ws)).some((r) => r.runId === crashedId), false);
    // make the orphan old; a recovery for another run cleans it (TTL 5 min)
    const old = new Date(Date.now() - 10 * 60 * 1000);
    await utimes(path.join(runsDir, staging), old, old);
    const okRun = await startFake(ws, { reqId: 'start-ok-0001' });
    assert.equal(okRun.ok, true);
    const rec = await recoverRun(ws, 'start-ok-0001');
    assert.ok(rec.findings.some((f) => f.startsWith('orphan-staging-cleaned:')), JSON.stringify(rec.findings));
    assert.equal(await exists(path.join(runsDir, staging)), false);
    // committed run and its evidence/requirements are untouched
    assert.equal(await exists(path.join(runsDir, 'start-ok-0001', '.workflow', 'state.json')), true);
    assert.equal(await exists(path.join(ws, 'requirements', 'start-ok-0001.json')), true);
    assert.equal(await exists(path.join(ws, 'evidence', 'start-ok-0001', 'manifest.json')), true);
    // retry with the same explicit reqId now succeeds
    const retry = await startFake(ws, { reqId: crashedId });
    assert.equal(retry.ok, true, retry.text);
    assert.equal(retry.replayed, false);
    assert.equal((await status(ws, crashedId)).revision, 1);
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('TEST-STORE-05 start crash after rename before requirements: status recovery restores requirements + idempotency index + evidence; start key replays', async () => {
  const ws = await makeWorkspace('mw-store05b-');
  try {
    const crashedId = 'start-crash-rn';
    const key = 'cmd-crash-key-1';
    const inputFile = await writeStartInput(ws, {
      definition: fakeWorkflow(), preset: fakePreset(), requirement: fakeRequirement(), reqId: crashedId, idempotencyKey: key, source: 'command', commandRequestId: 'cmd-req-0001',
    });
    const child = await runChild('start', ws, inputFile, { NODE_ENV: 'test', MATERIALS_TEST_FAULT: 'after-start-rename' });
    assert.equal(child.code, 137, `expected crash exit 137, got ${child.code}: ${child.stderr}`);
    const runDir = runDirOf(ws, crashedId);
    assert.equal(await exists(path.join(runDir, '.workflow', 'state.json')), true, 'run directory became visible (rename happened)');
    assert.equal(await exists(path.join(ws, 'requirements', `${crashedId}.json`)), false, 'requirements write did not happen before the crash');
    assert.equal(await exists(path.join(runDir, '.workflow', 'requirement.json')), true);
    assert.equal(await exists(path.join(ws, 'evidence', crashedId, 'manifest.json')), false);
    // status detects the anomaly (missing evidence) and reconciles under the run lock
    const st = await getRunStatus(ws, { run: crashedId });
    assert.equal(st.ok, true);
    assert.equal(st.revision, 1);
    assert.equal(st.currentStage.id, 'confirm-requirement');
    assert.equal(st.derivedState, 'awaiting-requirement');
    // requirements restored from snapshot byte-identically
    const reqBytes = await readFile(path.join(ws, 'requirements', `${crashedId}.json`));
    assert.deepEqual(reqBytes, await readFile(path.join(runDir, '.workflow', 'requirement.json')));
    assert.equal(await hashFile(path.join(ws, 'requirements', `${crashedId}.json`)), st.hashes ? st.hashes.requirement : (await stateOf(ws, crashedId)).hashes.requirement);
    // start idempotency index restored
    const idemDir = path.join(ws, '_dsh', '.intake', 'idempotency');
    const idemFiles = await readdir(idemDir);
    assert.equal(idemFiles.length, 1);
    const idx = await readJson(path.join(idemDir, idemFiles[0]));
    assert.equal(idx.key, key);
    assert.equal(idx.runId, crashedId);
    assert.equal(idx.candidateHash.length, 64);
    // evidence rebuilt (in-progress at revision 1)
    const manifest = await readJson(path.join(ws, 'evidence', crashedId, 'manifest.json'));
    assert.equal(manifest.status, 'in-progress');
    assert.equal(manifest.generatedFromRevision, 1);
    // recovery audit
    const events = await eventsOf(ws, crashedId);
    const recovered = events.filter((e) => e.type === 'run/recovered');
    assert.ok(recovered.length >= 1, 'run/recovered event appended');
    assert.ok(recovered.some((e) => (e.findings ?? []).includes('requirements-restored-from-snapshot')));
    assert.ok(recovered.some((e) => (e.findings ?? []).includes('start-idempotency-index-restored')));
    // start with the same key + same candidate replays the recovered run (no second run)
    const replay = await startFake(ws, { idempotencyKey: key });
    assert.equal(replay.ok, true, replay.text);
    assert.equal(replay.replayed, true);
    assert.equal(replay.runId, crashedId);
    const runs = (await readdir(path.join(ws, '_dsh', 'runs'))).filter((n) => !n.startsWith('.'));
    assert.deepEqual(runs, [crashedId]);
    // same key + different candidate => IDEMPOTENCY_KEY_REUSED
    await assert.rejects(
      () => startFake(ws, { idempotencyKey: key, requirement: fakeRequirement({ title: '另一个需求' }) }),
      (err) => err.code === 'IDEMPOTENCY_KEY_REUSED',
    );
    // recovered run is usable
    const approved = await approve(ws, crashedId, 'confirm-requirement', makeAskHuman());
    assert.equal(approved.ok, true, approved.text);
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('TEST-STORE-05 concurrent start with the same explicit reqId: exactly one wins, the other gets REQ_ID_TAKEN', async () => {
  const ws = await makeWorkspace('mw-store05c-');
  try {
    const runId = 'start-race-0001';
    const inputFile = await writeStartInput(ws, { definition: fakeWorkflow(), preset: fakePreset(), requirement: fakeRequirement(), reqId: runId });
    const [a, b] = await Promise.all([
      runChildAsync('start', ws, inputFile, {}),
      runChildAsync('start', ws, inputFile, {}),
    ]);
    const codes = [a.code, b.code].sort();
    assert.deepEqual(codes, [0, 2], `one success + one failure expected; got ${JSON.stringify({ a, b })}`);
    const loser = a.code === 2 ? a : b;
    assert.match(loser.stderr, /CHILD_ERROR REQ_ID_TAKEN/);
    const runs = (await readdir(path.join(ws, '_dsh', 'runs'))).filter((n) => !n.startsWith('.'));
    assert.deepEqual(runs, [runId]);
    assert.equal((await status(ws, runId)).revision, 1);
    assert.equal(await exists(path.join(ws, 'requirements', `${runId}.json`)), true);
    const req = await readJson(path.join(ws, 'requirements', `${runId}.json`));
    assert.equal(req.revision, 1);
  } finally {
    await cleanupWorkspace(ws);
  }
});

/* ========================================================================== */
/* TEST-STORE-03: ordinary commit crash + roll-back / roll-forward            */
/* ========================================================================== */

test('TEST-STORE-03 submit crash before state rename (before-rename:state.json): roll-back keeps old state; retry succeeds', async () => {
  const ws = await makeWorkspace('mw-store03a-');
  try {
    const runId = 'store03-before';
    await startFake(ws, { reqId: runId });
    await approve(ws, runId, 'confirm-requirement', makeAskHuman());
    await writePlan(runDirOf(ws, runId));
    const before = await status(ws, runId);
    const child = await runChild('submit', ws, runId, {
      NODE_ENV: 'test', MATERIALS_TEST_FAULT: 'before-rename:state.json',
      STAGE: 'plan', EXPECTED_REVISION: String(before.revision), SUMMARY: '计划完成', REQUEST_ID: 'req-crash-before-state',
    });
    assert.equal(child.code, 137, `expected 137, got ${child.code}: ${child.stderr}`);
    const journal = path.join(runDirOf(ws, runId), '.workflow', 'journal.json');
    assert.equal(await exists(journal), true, 'intent journal exists');
    let state = await stateOf(ws, runId);
    assert.equal(state.revision, before.revision, 'state commit point not reached => old state readable');
    assert.equal(state.stages.find((s) => s.id === 'plan').status, 'current');
    assert.equal(state.stages.find((s) => s.id === 'plan').attempts, 0);
    // evidence still at the old revision
    assert.equal((await readJson(path.join(ws, 'evidence', runId, 'manifest.json'))).generatedFromRevision, before.revision);
    // recovery rolls back
    const rec = await recoverRun(ws, runId);
    assert.equal(rec.action, 'roll-back');
    assert.ok(rec.findings.includes('roll-back'));
    assert.equal(await exists(journal), false);
    state = await stateOf(ws, runId);
    assert.equal(state.revision, before.revision);
    assert.equal(state.stages.find((s) => s.id === 'plan').status, 'current');
    assert.equal(state.stages.find((s) => s.id === 'plan').attempts, 0);
    // no idempotency record for the uncommitted request
    assert.equal(await exists(path.join(runDirOf(ws, runId), '.workflow', 'idempotency.json')), false);
    assert.equal((await eventsOf(ws, runId)).some((e) => e.type === 'stage/completed' && e.stageId === 'plan'), false);
    // retry with the same requestId (nothing was committed, so it is a fresh attempt)
    const retry = await submit(ws, runId, 'plan', '计划完成', { expectedRevision: before.revision, requestId: 'req-crash-before-state' });
    assert.equal(retry.ok, true, retry.text);
    assert.equal(retry.replayed, false);
    assert.equal(retry.revision, before.revision + 1);
    state = await stateOf(ws, runId);
    assert.equal(state.currentStageIndex, 3);
    assert.equal(state.stages.find((s) => s.id === 'plan').attempts, 1);
    assert.equal(state.stages.find((s) => s.id === 'plan').status, 'done');
    assert.equal(state.stages.find((s) => s.id === 'confirm-plan').status, 'current');
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('TEST-STORE-03 submit crash after state write (after-state-write): roll-forward completes events/evidence/idempotency; no double bump', async () => {
  const ws = await makeWorkspace('mw-store03b-');
  try {
    const runId = 'store03-after';
    await startFake(ws, { reqId: runId });
    await approve(ws, runId, 'confirm-requirement', makeAskHuman());
    await writePlan(runDirOf(ws, runId));
    const before = await status(ws, runId);
    const child = await runChild('submit', ws, runId, {
      NODE_ENV: 'test', MATERIALS_TEST_FAULT: 'after-state-write',
      STAGE: 'plan', EXPECTED_REVISION: String(before.revision), SUMMARY: '计划完成', REQUEST_ID: 'req-crash-after-state',
    });
    assert.equal(child.code, 137, `expected 137, got ${child.code}: ${child.stderr}`);
    const journal = path.join(runDirOf(ws, runId), '.workflow', 'journal.json');
    assert.equal(await exists(journal), true);
    // state committed (new state) even though the process died before events/evidence
    let state = await stateOf(ws, runId);
    assert.equal(state.revision, before.revision + 1);
    assert.equal(state.stages.find((s) => s.id === 'plan').status, 'done');
    assert.equal(state.stages.find((s) => s.id === 'confirm-plan').status, 'current');
    assert.equal((await eventsOf(ws, runId)).some((e) => e.type === 'stage/completed' && e.stageId === 'plan'), false, 'events lag behind state');
    assert.equal((await readJson(path.join(ws, 'evidence', runId, 'manifest.json'))).generatedFromRevision, before.revision, 'evidence lags behind state');
    // recovery rolls forward from the state (authoritative)
    const rec = await recoverRun(ws, runId);
    assert.equal(rec.action, 'roll-forward');
    assert.ok(rec.findings.includes('roll-forward'));
    assert.equal(await exists(journal), false);
    state = await stateOf(ws, runId);
    assert.equal(state.revision, before.revision + 1, 'roll-forward must not bump revision again');
    assert.equal(state.stages.find((s) => s.id === 'plan').attempts, 1);
    assert.equal(state.currentStageIndex, 3);
    const events = await eventsOf(ws, runId);
    assert.equal(events.filter((e) => e.type === 'stage/completed' && e.stageId === 'plan').length, 1);
    assert.ok(events.some((e) => e.type === 'run/recovered'));
    const manifest = await readJson(path.join(ws, 'evidence', runId, 'manifest.json'));
    assert.equal(manifest.status, 'in-progress');
    assert.equal(manifest.generatedFromRevision, before.revision + 1);
    // idempotency record restored from the journal; replay returns stored result, no attempts bump
    const idem = await readJson(path.join(runDirOf(ws, runId), '.workflow', 'idempotency.json'));
    assert.ok(idem.requests.some((r) => r.requestId === 'req-crash-after-state'));
    const replay = await submit(ws, runId, 'plan', '计划完成', { expectedRevision: before.revision, requestId: 'req-crash-after-state' });
    assert.equal(replay.replayed, true);
    assert.equal(replay.revision, before.revision + 1);
    assert.equal((await stateOf(ws, runId)).stages.find((s) => s.id === 'plan').attempts, 1);
    // recovery is idempotent: another call changes nothing
    const again = await recoverRun(ws, runId);
    assert.equal(again.revision, before.revision + 1);
    assert.equal((await readJson(path.join(ws, 'evidence', runId, 'manifest.json'))).generatedFromRevision, before.revision + 1);
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('TEST-STORE-03 submit crash before journal removal: reconciliation is idempotent; events/idempotency not duplicated', async () => {
  const ws = await makeWorkspace('mw-store03c-');
  try {
    const runId = 'store03-remove';
    await startFake(ws, { reqId: runId });
    await approve(ws, runId, 'confirm-requirement', makeAskHuman());
    await writePlan(runDirOf(ws, runId));
    const before = await status(ws, runId);
    const child = await runChild('submit', ws, runId, {
      NODE_ENV: 'test', MATERIALS_TEST_FAULT: 'before-journal-remove',
      STAGE: 'plan', EXPECTED_REVISION: String(before.revision), SUMMARY: '计划完成', REQUEST_ID: 'req-crash-before-remove',
    });
    assert.equal(child.code, 137, `expected 137, got ${child.code}: ${child.stderr}`);
    const journal = path.join(runDirOf(ws, runId), '.workflow', 'journal.json');
    assert.equal(await exists(journal), true);
    // everything except journal removal already happened
    let state = await stateOf(ws, runId);
    assert.equal(state.revision, before.revision + 1);
    assert.equal((await readJson(path.join(ws, 'evidence', runId, 'manifest.json'))).generatedFromRevision, before.revision + 1);
    const eventsBefore = (await eventsOf(ws, runId)).filter((e) => e.type === 'stage/completed' && e.stageId === 'plan').length;
    assert.equal(eventsBefore, 1);
    const rec = await recoverRun(ws, runId);
    assert.equal(rec.action, 'roll-forward');
    assert.equal(await exists(journal), false);
    state = await stateOf(ws, runId);
    assert.equal(state.revision, before.revision + 1);
    const eventsAfter = (await eventsOf(ws, runId)).filter((e) => e.type === 'stage/completed' && e.stageId === 'plan').length;
    assert.equal(eventsAfter, 1, 'events append is idempotent by txId');
    const idem = await readJson(path.join(runDirOf(ws, runId), '.workflow', 'idempotency.json'));
    assert.equal(idem.requests.filter((r) => r.requestId === 'req-crash-before-remove').length, 1);
    // repeated recovery is a no-op
    const again = await recoverRun(ws, runId);
    assert.equal(again.action, 'none');
    assert.equal(again.revision, before.revision + 1);
    const replay = await submit(ws, runId, 'plan', '计划完成', { expectedRevision: before.revision, requestId: 'req-crash-before-remove' });
    assert.equal(replay.replayed, true);
    assert.equal(replay.revision, before.revision + 1);
    assert.equal((await stateOf(ws, runId)).stages.find((s) => s.id === 'plan').attempts, 1);
  } finally {
    await cleanupWorkspace(ws);
  }
});

/* ========================================================================== */
/* TEST-PROOF-05 / TEST-STORE-13: single publish transaction crash recovery   */
/* ========================================================================== */

const PUBLISH_ROLL_FORWARD_POINTS = ['after-publish-rename', 'after-publish-evidence', 'before-publish-state', 'after-publish-state', 'before-journal-remove'];
const PUBLISH_ROLL_BACK_POINTS = ['after-publish-journal', 'before-publish-rename'];

for (const point of PUBLISH_ROLL_FORWARD_POINTS) {
  test(`TEST-PROOF-05 publish crash at ${point}: valid dest => recovery roll-forward completes; never marks failed; approval recorded once`, async () => {
    const ws = await makeWorkspace(`mw-pubf-${point.replace(/[^a-z]/g, '')}-`);
    try {
      const { runId, revision: pre } = await driveToFinalApproval(ws);
      const runDir = runDirOf(ws, runId);
      const requestId = `req-pub-${point}`;
      const child = await runChild('approve-final', ws, runId, {
        NODE_ENV: 'test', MATERIALS_TEST_FAULT: point, EXPECTED_REVISION: String(pre), REQUEST_ID: requestId,
      });
      assert.equal(child.code, 137, `${point}: expected crash exit 137, got ${child.code}: ${child.stderr}`);
      const dest = path.join(ws, 'deliverables', runId);
      assert.equal(await exists(dest), true, `${point}: dest must be visible before state commit in this window`);
      assert.deepEqual(await readdir(dest), ['deliverable.md']);
      assert.equal(await exists(path.join(runDir, '.workflow', 'journal.json')), true, `${point}: journal left for recovery`);
      // state not yet completed (except after-publish-state / before-journal-remove)
      if (['after-publish-state', 'before-journal-remove'].includes(point) && point === 'after-publish-state') {
        let s = await stateOf(ws, runId);
        assert.equal(s.revision, pre + 1, `${point}: state was the commit point`);
        assert.equal(s.status, 'completed');
      }
      // recovery: validate dest hashes == journal.files => roll-forward (never validate as failed)
      const rec = await recoverRun(ws, runId);
      assert.ok(rec.action === 'roll-forward', `${point}: action=${rec.action} findings=${JSON.stringify(rec.findings)}`);
      assert.equal(await exists(path.join(runDir, '.workflow', 'journal.json')), false, `${point}: journal removed`);
      const st = await status(ws, runId);
      assert.equal(st.status, 'completed', `${point}: valid publish must not be marked failed`);
      assert.equal(st.revision, pre + 1, `${point}: exactly one newState/revision for approve(final)+publish`);
      assert.equal(st.approvalRecords.filter((r) => r.gate === 'final' && r.decision === 'approve').length, 1, `${point}: approval recorded once`);
      assert.equal(st.confirmations.final.status, 'confirmed');
      assert.equal(st.deliverable.sha256, await hashFile(path.join(dest, 'deliverable.md')));
      assert.deepEqual(await readdir(dest), ['deliverable.md']);
      const manifest = await readJson(path.join(ws, 'evidence', runId, 'manifest.json'));
      assert.equal(manifest.status, 'complete');
      assert.equal(manifest.generatedFromRevision, pre + 1, `${point}: evidence sealed at target revision`);
      assert.equal(manifest.sealedAt !== null, true);
      assert.equal(manifest.humanApproval, 'approved');
      const verified = await verifyEvidence(ws, runId);
      assert.equal(verified.ok, true, `${point}: ${JSON.stringify(verified.issues)}`);
      // no publish temp dirs remain
      const parent = await readdir(path.join(ws, 'deliverables'));
      assert.equal(parent.some((n) => n.startsWith('.tmp-publish-')), false, `${point}: tmp cleaned`);
      // replaying the crashed approve returns the stored result without changing state
      const replay = await approveStage(ws, { run: runId, stage: 'approval', expectedRevision: pre, requestId }, makeAskHuman(), { sessionId: OWNER }, {});
      assert.equal(replay.replayed, true, `${point}: idempotent replay available`);
      assert.equal(replay.ok, true);
      assert.equal((await stateOf(ws, runId)).revision, pre + 1);
      // events include exactly one run/completed and one publish/completed
      const events = await eventsOf(ws, runId);
      assert.equal(events.filter((e) => e.type === 'publish/completed').length, 1);
      assert.equal(events.filter((e) => e.type === 'run/completed').length, 1);
    } finally {
      await cleanupWorkspace(ws);
    }
  });
}

for (const point of PUBLISH_ROLL_BACK_POINTS) {
  test(`TEST-PROOF-05 publish crash at ${point}: dest not visible => roll-back keeps approval (approve-only +1); submit(publish) retry completes (+1, total +2)`, async () => {
    const ws = await makeWorkspace(`mw-pubr-${point.replace(/[^a-z]/g, '')}-`);
    try {
      const { runId, revision: pre } = await driveToFinalApproval(ws);
      const runDir = runDirOf(ws, runId);
      const requestId = `req-pub-${point}`;
      const child = await runChild('approve-final', ws, runId, {
        NODE_ENV: 'test', MATERIALS_TEST_FAULT: point, EXPECTED_REVISION: String(pre), REQUEST_ID: requestId,
      });
      assert.equal(child.code, 137, `${point}: expected crash exit 137, got ${child.code}: ${child.stderr}`);
      const dest = path.join(ws, 'deliverables', runId);
      assert.equal(await exists(dest), false, `${point}: dest must not be visible (roll-back window)`);
      assert.equal(await exists(path.join(runDir, '.workflow', 'journal.json')), true);
      const rec = await recoverRun(ws, runId);
      assert.ok(rec.findings.includes('approve-only-recorded-after-publish-rollback'), `${point}: findings=${JSON.stringify(rec.findings)}`);
      assert.equal(await exists(path.join(runDir, '.workflow', 'journal.json')), false);
      // roll-back: approval kept, state active at publish, revision +1 (approve-only)
      let st = await status(ws, runId);
      assert.equal(st.status, 'active');
      assert.equal(st.currentStage.id, 'publish');
      assert.equal(st.revision, pre + 1, `${point}: approve-only transaction is +1`);
      assert.equal(st.approvalRecords.filter((r) => r.gate === 'final' && r.decision === 'approve').length, 1);
      assert.equal(st.confirmations.final.status, 'confirmed');
      assert.equal(st.deliverable, null);
      assert.equal(await exists(dest), false);
      assert.equal(st.stages.find((s) => s.id === 'publish').lastOutcome, 'failed');
      // temp publish dirs cleaned
      const parent = await readdir(path.join(ws, 'deliverables'));
      assert.equal(parent.some((n) => n.startsWith('.tmp-publish-')), false, `${point}: tmp cleaned on roll-back`);
      // replaying the crashed approve returns the stored failure result (approve-only), no state change
      const replay = await approveStage(ws, { run: runId, stage: 'approval', expectedRevision: pre, requestId }, makeAskHuman(), { sessionId: OWNER }, {});
      assert.equal(replay.replayed, true);
      assert.equal(replay.ok, false);
      assert.equal(replay.code, 'PUBLISH_FAILED');
      // retry publish: completes, +1 more (total +2)
      const retry = await submit(ws, runId, 'publish', '重试发布', { expectedRevision: pre + 1 });
      assert.equal(retry.ok, true, retry.text);
      assert.equal(retry.status, 'completed');
      assert.equal(retry.revision, pre + 2, `${point}: failure-degrade path totals +2`);
      st = await status(ws, runId);
      assert.equal(st.status, 'completed');
      assert.equal(st.revision, pre + 2);
      assert.equal(st.approvalRecords.filter((r) => r.gate === 'final').length, 1, `${point}: approval not repeated on retry`);
      assert.deepEqual(await readdir(dest), ['deliverable.md']);
      const manifest = await readJson(path.join(ws, 'evidence', runId, 'manifest.json'));
      assert.equal(manifest.status, 'complete');
      assert.equal(manifest.generatedFromRevision, pre + 2);
      assert.equal((await verifyEvidence(ws, runId)).ok, true);
    } finally {
      await cleanupWorkspace(ws);
    }
  });
}

/* ========================================================================== */
/* No-journal reconciliation + drift + evidence reconciliation                 */
/* ========================================================================== */

test('no-journal pending publish: dest hash == approved candidate => roll-forward to completed; no second journal needed', async () => {
  const ws = await makeWorkspace('mw-nojournal-ok-');
  try {
    const { runId, revision: pre } = await driveToFinalApproval(ws);
    const decoy = path.join(ws, 'deliverables', runId);
    await mkdir(decoy, { recursive: true });
    await writeFile(path.join(decoy, 'decoy.txt'), '冲突目标', 'utf8');
    const deg = await approveFinal(ws, runId, { expectedRevision: pre });
    assert.equal(deg.ok, false);
    assert.equal(deg.code, 'PUBLISH_TARGET_EXISTS');
    assert.equal(deg.revision, pre + 1);
    // remove the conflict WITHOUT calling status (which would isolate it); simulate the
    // publish bytes having become visible before the state commit (no journal, dest==approved candidate).
    await rm(decoy, { recursive: true, force: true });
    const candidate = await readFile(path.join(runDirOf(ws, runId), '50_final', 'candidate', 'deliverable.md'));
    await mkdir(decoy, { recursive: true });
    await writeFile(path.join(decoy, 'deliverable.md'), candidate);
    const rec = await recoverRun(ws, runId);
    assert.ok(rec.findings.includes('publish-roll-forward-no-journal'), JSON.stringify(rec.findings));
    const st = await status(ws, runId);
    assert.equal(st.status, 'completed');
    assert.equal(st.revision, pre + 2);
    assert.equal(st.approvalRecords.filter((r) => r.gate === 'final' && r.decision === 'approve').length, 1);
    assert.equal(st.deliverable.sha256, await hashFile(path.join(decoy, 'deliverable.md')));
    assert.deepEqual(await readdir(decoy), ['deliverable.md']);
    const manifest = await readJson(path.join(ws, 'evidence', runId, 'manifest.json'));
    assert.equal(manifest.status, 'complete');
    assert.equal(manifest.generatedFromRevision, pre + 2);
    assert.equal(manifest.humanApproval, 'approved');
    assert.equal((await verifyEvidence(ws, runId)).ok, true);
    const events = await eventsOf(ws, runId);
    assert.ok(events.some((e) => e.type === 'publish/completed' && e.recovered === true));
    assert.ok(events.some((e) => e.type === 'run/completed'));
    assert.equal(events.filter((e) => e.type === 'run/completed').length, 1);
    // second recovery is a no-op; state already completed
    const again = await recoverRun(ws, runId);
    assert.equal(again.action, 'none');
    assert.equal((await stateOf(ws, runId)).revision, pre + 2);
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('no-journal pending publish with mismatched dest: isolate into 50_final/publish-failed/, do NOT mark completed; later correct dest rolls forward', async () => {
  const ws = await makeWorkspace('mw-nojournal-bad-');
  try {
    const { runId, revision: pre } = await driveToFinalApproval(ws);
    const dest = path.join(ws, 'deliverables', runId);
    // create a conflicting target so approve(final) takes the approve-only fallback (+1) and records the approval
    await mkdir(dest, { recursive: true });
    await writeFile(path.join(dest, 'decoy.txt'), '冲突目标', 'utf8');
    const deg = await approveFinal(ws, runId, { expectedRevision: pre });
    assert.equal(deg.ok, false);
    assert.equal(deg.revision, pre + 1);
    const runDir = runDirOf(ws, runId);
    // now overwrite with a wrong deliverable (hash mismatch) and recover without status in between
    await rm(dest, { recursive: true, force: true });
    await mkdir(dest, { recursive: true });
    await writeFile(path.join(dest, 'deliverable.md'), '错误交付物：哈希与已批准候选不一致。\n', 'utf8');
    const rec = await recoverRun(ws, runId);
    assert.ok(rec.findings.includes('publish-failed-isolated-no-journal'), JSON.stringify(rec.findings));
    let st = await status(ws, runId);
    assert.equal(st.status, 'active', 'mismatched dest must not be marked completed');
    assert.equal(st.revision, pre + 1, 'isolation does not bump revision');
    assert.equal(st.currentStage.id, 'publish');
    assert.equal(st.deliverable, null);
    assert.equal(st.outcome, null);
    assert.equal(await exists(dest), false, 'mismatched dest moved away');
    const failedDir = path.join(runDir, '50_final', 'publish-failed');
    const failedEntries = await readdir(failedDir);
    assert.equal(failedEntries.length, 1);
    assert.deepEqual(await readdir(path.join(failedDir, failedEntries[0])), ['deliverable.md'], 'mismatched target preserved for inspection, not deleted');
    assert.equal((await eventsOf(ws, runId)).some((e) => e.type === 'publish/failed'), true);
    assert.equal(st.approvalRecords.filter((r) => r.gate === 'final' && r.decision === 'approve').length, 1, 'approval kept');
    // correct bytes become visible => next recovery rolls forward
    const candidate = await readFile(path.join(runDir, '50_final', 'candidate', 'deliverable.md'));
    await mkdir(dest, { recursive: true });
    await writeFile(path.join(dest, 'deliverable.md'), candidate);
    const rec2 = await recoverRun(ws, runId);
    assert.ok(rec2.findings.includes('publish-roll-forward-no-journal'), JSON.stringify(rec2.findings));
    st = await status(ws, runId);
    assert.equal(st.status, 'completed');
    assert.equal(st.revision, pre + 2);
    assert.equal(st.approvalRecords.filter((r) => r.gate === 'final' && r.decision === 'approve').length, 1);
    assert.equal((await verifyEvidence(ws, runId)).ok, true);
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('state completed then deliverables modified: drift event recorded, files NOT auto-modified, evidence verify fails with exit 3', async () => {
  const ws = await makeWorkspace('mw-drift-');
  try {
    const { runId, revision: pre } = await driveToFinalApproval(ws);
    const done = await approveFinal(ws, runId, { expectedRevision: pre });
    assert.equal(done.ok, true, done.text);
    const finalRev = done.revision;
    const deliv = path.join(ws, 'deliverables', runId, 'deliverable.md');
    const original = await readFile(deliv, 'utf8');
    const tampered = `${original}\n被外部改动。\n`;
    await writeFile(deliv, tampered, 'utf8');
    // status detects drift through recovery; it records the event but never rewrites/deletes the deliverable
    const st = await status(ws, runId);
    assert.equal(st.status, 'completed', 'drift never flips completed to failed');
    assert.equal(st.revision, finalRev, 'drift does not bump state revision');
    assert.equal(st.deliverableDrift, true);
    assert.equal(await readFile(deliv, 'utf8'), tampered, 'files are not auto-modified on drift');
    const events = await eventsOf(ws, runId);
    assert.ok(events.some((e) => e.type === 'publish/drift-detected'), 'drift event recorded');
    // evidence unchanged on disk; verify detects mismatch with state/deliverable
    const verified = await verifyEvidence(ws, runId);
    assert.equal(verified.ok, false);
    assert.equal(verified.exitCode, 3);
    assert.ok(verified.issues.some((i) => i.file.startsWith(`deliverables/${runId}/`) && /sha256-mismatch|missing/.test(i.reason)), JSON.stringify(verified.issues));
    // repeated status does not spam drift events unboundedly (txId is deterministic per revision+dest hash)
    await status(ws, runId);
    const driftEvents = (await eventsOf(ws, runId)).filter((e) => e.type === 'publish/drift-detected');
    assert.equal(driftEvents.length, 1, 'drift event idempotent');
    // evidence manifest files themselves untouched by status
    assert.equal(await readFile(deliv, 'utf8'), tampered);
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('TEST-STORE-06 evidence behind/missing => next status/write rebuilds it (in-progress at active revision; sealed at final revision); committed files never deleted', async () => {
  const ws = await makeWorkspace('mw-store06-');
  try {
    const runId = 'store06-run';
    await startFake(ws, { reqId: runId });
    await approve(ws, runId, 'confirm-requirement', makeAskHuman());
    const before = await status(ws, runId);
    assert.equal(before.revision, 2);
    // evidence goes missing while the run is active
    await rm(path.join(ws, 'evidence', runId), { recursive: true, force: true });
    const st = await status(ws, runId);
    assert.equal(st.revision, 2, 'status rebuilds derived evidence without changing revision');
    assert.equal(st.evidence.exists, true);
    assert.equal(st.evidence.stale, false);
    let manifest = await readJson(path.join(ws, 'evidence', runId, 'manifest.json'));
    assert.equal(manifest.status, 'in-progress');
    assert.equal(manifest.generatedFromRevision, 2);
    assert.equal((await verifyEvidence(ws, runId)).ok, true);
    // complete the run; then remove evidence => status re-seals at the final revision
    const { runId: run2, revision: pre } = await driveToFinalApproval(ws, { runId: 'store06-final' });
    const done = await approveFinal(ws, run2, { expectedRevision: pre });
    assert.equal(done.ok, true, done.text);
    await rm(path.join(ws, 'evidence', run2), { recursive: true, force: true });
    const st2 = await status(ws, run2);
    assert.equal(st2.revision, done.revision);
    manifest = await readJson(path.join(ws, 'evidence', run2, 'manifest.json'));
    assert.equal(manifest.status, 'complete');
    assert.equal(manifest.generatedFromRevision, done.revision);
    assert.equal(manifest.sealedAt !== null, true);
    assert.equal((await verifyEvidence(ws, run2)).ok, true);
    assert.equal(st2.evidence.stale, false);
    // no committed run/requirements/deliverables were removed by recovery
    assert.equal(await exists(path.join(ws, '_dsh', 'runs', runId, '.workflow', 'state.json')), true);
    assert.equal(await exists(path.join(ws, '_dsh', 'runs', run2, '.workflow', 'state.json')), true);
    assert.equal(await exists(path.join(ws, 'requirements', `${runId}.json`)), true);
    assert.equal(await exists(path.join(ws, 'requirements', `${run2}.json`)), true);
    assert.equal(await exists(path.join(ws, 'deliverables', run2, 'deliverable.md')), true);
    // run/recovered event recorded for the reconciliation
    const events = await eventsOf(ws, run2);
    assert.ok(events.some((e) => e.type === 'run/recovered'));
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('TEST-STORE-09 revise crash window: old state + new requirement snapshot rolls back to the old requirement via version snapshot', async () => {
  const ws = await makeWorkspace('mw-revise-crash-');
  try {
    const runId = 'revise-crash-1';
    await startFake(ws, { reqId: runId });
    await approve(ws, runId, 'confirm-requirement', makeAskHuman());
    const runDir = runDirOf(ws, runId);
    const reqBefore = await readFile(path.join(ws, 'requirements', `${runId}.json`));
    // simulate a crash after requirement files were rewritten for v2 but before the revise state commit:
    // write the old snapshot (as revise does) and a newer requirement.v2 file, leaving state at v1.
    const oldText = reqBefore.toString('utf8');
    const { jsonText } = await import('../../src/fsx.js');
    const newReq = JSON.parse(oldText);
    newReq.revision = 2;
    newReq.updatedAt = '2026-12-30T03:00:00.000Z';
    newReq.audience = '未提交的修订';
    await writeFile(path.join(runDir, '.workflow', 'requirement.json'), jsonText(newReq), 'utf8');
    await writeFile(path.join(ws, 'requirements', `${runId}.json`), jsonText(newReq), 'utf8');
    await writeFile(path.join(runDir, '.workflow', 'requirement.v1.json'), oldText, 'utf8');
    // recovery sees state.hashes.requirement != snapshot hash and restores the version matching the state
    const rec = await recoverRun(ws, runId);
    assert.ok(rec.findings.some((f) => f.startsWith('requirement-restored-from-version:')), JSON.stringify(rec.findings));
    assert.deepEqual(await readFile(path.join(runDir, '.workflow', 'requirement.json')), reqBefore);
    assert.deepEqual(await readFile(path.join(ws, 'requirements', `${runId}.json`)), reqBefore);
    const state = await stateOf(ws, runId);
    assert.equal(state.hashes.requirement, await hashFile(path.join(ws, 'requirements', `${runId}.json`)));
    assert.equal(state.revision, 2, 'state unchanged; uncommitted revise rolled back');
    // requirement remains usable
    const st = await status(ws, runId);
    assert.equal(st.requirement.audience, '');
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('TEST-STORE-01 concurrent submit (two processes, same revision/stage): exactly one succeeds; the other gets STALE_STATE with no side effects; revision +1, attempts 1', async () => {
  const ws = await makeWorkspace('mw-store01-');
  try {
    const runId = 'conc-submit-0001';
    await startFake(ws, { reqId: runId });
    await approve(ws, runId, 'confirm-requirement', makeAskHuman());
    await writePlan(runDirOf(ws, runId));
    const before = await status(ws, runId);
    const baseEnv = { STAGE: 'plan', EXPECTED_REVISION: String(before.revision) };
    const [a, b] = await Promise.all([
      runChildAsync('submit', ws, runId, { ...baseEnv, SUMMARY: '计划完成（进程 A）' }),
      runChildAsync('submit', ws, runId, { ...baseEnv, SUMMARY: '计划完成（进程 B）' }),
    ]);
    const codes = [a.code, b.code].sort();
    assert.deepEqual(codes, [0, 2], `exactly one success + one failure expected; got ${JSON.stringify({ a: a.stderr, b: b.stderr })}`);
    const winner = a.code === 0 ? a : b;
    const loser = a.code === 2 ? a : b;
    assert.match(winner.stdout, /CHILD_OK submit ok=true/);
    assert.match(loser.stderr, /CHILD_ERROR STALE_STATE/);
    const state = await stateOf(ws, runId);
    assert.equal(state.revision, before.revision + 1, 'exactly one commit took effect (revision +1)');
    assert.equal(state.currentStageIndex, 3, 'advanced to confirm-plan exactly once');
    const planStage = state.stages.find((s) => s.id === 'plan');
    assert.equal(planStage.status, 'done');
    assert.equal(planStage.attempts, 1, 'no lost/duplicated attempts');
    const events = await eventsOf(ws, runId);
    assert.equal(events.filter((e) => e.type === 'stage/completed' && e.stageId === 'plan').length, 1);
    assert.equal(events.some((e) => e.type === 'stage/failed'), false);
    assert.equal(await exists(path.join(runDirOf(ws, runId), '.workflow', 'journal.json')), false);
    // evidence is at the one committed revision
    const manifest = await readJson(path.join(ws, 'evidence', runId, 'manifest.json'));
    assert.equal(manifest.generatedFromRevision, before.revision + 1);
    assert.equal(manifest.status, 'in-progress');
    // data write (verify) would only advance dataRevisions, not state.revision — covered in runtime-verify.test.mjs
  } finally {
    await cleanupWorkspace(ws);
  }
});
