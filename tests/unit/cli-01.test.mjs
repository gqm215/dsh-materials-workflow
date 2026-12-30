// CLI (bin/materials.mjs) smoke: runs/status/verify/claim/evidence verify/
// migrate/definitions validate, human + --json output, exit codes per §7.4.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  makeWorkspace,
  cleanupWorkspace,
  startPlanRun,
  startFake,
  approve,
  makeAskHuman,
  writePlan,
  writeDraft,
  writeRun,
  writeExtraction,
  readRunJson,
  runDirOf,
  createV1Run,
  ledgerWorkflow,
  fakeWorkflow,
  fakePreset,
  fakeRequirement,
  OWNER,
} from './helpers/ledger-fixtures.mjs';
import { getRunStatus, submitStage } from '../../src/api.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const CLI = path.join(REPO, 'bin', 'materials.mjs');
const owner = { sessionId: OWNER, agentKind: 'main', source: 'tool' };
const HOME = await mkdtemp(path.join(os.tmpdir(), 'mw-cli-home-'));

function cli(args, { cwd = REPO } = {}) {
  const res = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, DSH_MATERIALS_HOME: HOME },
    timeout: 60000,
  });
  return { code: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

function parseJsonOut(out) {
  const start = out.indexOf('{');
  const end = out.lastIndexOf('}');
  assert.ok(start !== -1 && end > start, `no JSON in output: ${out.slice(0, 300)}`);
  return JSON.parse(out.slice(start, end + 1));
}

async function planSubmittedRun(ws, runId) {
  await startPlanRun(ws, { runId });
  const runDir = await runDirOf(ws, runId);
  await writeExtraction(runDir);
  await writePlan(runDir);
  const st = await getRunStatus(ws, { run: runId });
  const r = await submitStage(ws, { run: runId, stage: 'plan', expectedRevision: st.revision, summary: '计划完成' }, owner, {});
  assert.equal(r.ok, true, JSON.stringify(r.failedChecks?.map((c) => c.detail)));
  return { runDir, st: await getRunStatus(ws, { run: runId }) };
}

/** Drive to the draft-submitted state (current=render) with claims + extraction + evidence. */
async function draftSubmittedRun(ws, runId) {
  await startFake(ws, { workflow: fakeWorkflow(), preset: fakePreset(), requirement: fakeRequirement(), reqId: runId });
  await approve(ws, runId, 'confirm-requirement', makeAskHuman());
  const runDir = await runDirOf(ws, runId);
  await writePlan(runDir);
  let st = await getRunStatus(ws, { run: runId });
  let r = await submitStage(ws, { run: runId, stage: 'plan', expectedRevision: st.revision, summary: '计划完成' }, owner, {});
  assert.equal(r.ok, true, JSON.stringify(r.failedChecks?.map((c) => c.detail)));
  await approve(ws, runId, 'confirm-plan', makeAskHuman());
  await writeRun(runDir, 'extraction/S001/blocks.jsonl', JSON.stringify({ anchor: 'p1', kind: 'text', text: '核心结论：整理资料必须保留来源依据。' }) + '\n');
  await writeDraft(runDir);
  st = await getRunStatus(ws, { run: runId });
  r = await submitStage(ws, { run: runId, stage: 'draft', expectedRevision: st.revision, summary: '草稿完成' }, owner, {});
  assert.equal(r.ok, true, JSON.stringify(r.failedChecks?.map((c) => c.detail)));
  return { runDir, runId };
}

test('CLI runs/status: list v2 + v1 legacy + unreadable; json & human output; v1 read-only view; missing run/args exit 2', async () => {
  const ws = await makeWorkspace('mw-cli-runs-');
  try {
    await planSubmittedRun(ws, 'cli-run-0001');
    await createV1Run(ws, { runId: 'REQ-V1-001' });
    await writeRun(path.join(ws, 'runs'), 'BROKEN/.workflow/state.json', '{bad');
    let r = cli(['runs', 'list', '--json', '--workspace', ws]);
    assert.equal(r.code, 0, r.stderr);
    const list = parseJsonOut(r.stdout);
    assert.equal(list.count, 3);
    assert.ok(list.runs.some((x) => x.runId === 'cli-run-0001' && !x.legacy));
    assert.ok(list.runs.some((x) => x.runId === 'REQ-V1-001' && x.legacy === true));
    assert.ok(list.runs.some((x) => x.runId === 'BROKEN' && x.unreadable === true));
    // human output
    r = cli(['runs', '--workspace', ws]);
    assert.equal(r.code, 0);
    assert.match(r.stdout, /LEGACY/);
    assert.match(r.stdout, /UNREADABLE/);
    // v2 status
    r = cli(['status', '--run', 'cli-run-0001', '--workspace', ws]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /cli-run-0001/);
    assert.match(r.stdout, /revision/);
    r = cli(['status', '--run', 'cli-run-0001', '--json', '--workspace', ws]);
    assert.equal(r.code, 0);
    const st = parseJsonOut(r.stdout);
    assert.equal(st.ok, true);
    assert.equal(st.runId, 'cli-run-0001');
    // v1 read-only view
    r = cli(['status', '--run', 'REQ-V1-001', '--workspace', ws]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /v1 run REQ-V1-001/);
    assert.match(r.stdout, /只读/);
    r = cli(['status', '--run', 'REQ-V1-001', '--json', '--workspace', ws]);
    assert.equal(r.code, 0);
    assert.equal(parseJsonOut(r.stdout).legacy, true);
    // unreadable run → exit 2
    r = cli(['status', '--run', 'BROKEN', '--workspace', ws]);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /RUN_UNREADABLE/);
    // usage errors → exit 2
    assert.equal(cli(['status', '--workspace', ws]).code, 2);
    assert.equal(cli(['bogus', '--workspace', ws]).code, 2);
    assert.equal(cli(['verify', '--workspace', ws]).code, 2);
    assert.equal(cli(['--workspace', ws]).code, 2);
    assert.equal(cli(['--help']).code, 0);
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('CLI verify: read-only recheck JSON; pass exit 0, fail exit 1, drift vs committed checks exit 3, gate filter, bad gate exit 2', async () => {
  const ws = await makeWorkspace('mw-cli-verify-');
  try {
    const { runDir } = await planSubmittedRun(ws, 'cli-verify-0001');
    // pass (current stage is approval → last stage with checks = plan)
    let r = cli(['verify', '--run', 'cli-verify-0001', '--workspace', ws]);
    assert.equal(r.code, 0, `stdout=${r.stdout}\nstderr=${r.stderr}`);
    let out = parseJsonOut(r.stdout);
    assert.equal(out.ok, true);
    assert.equal(out.drift, false);
    assert.equal(out.exitCode, 0);
    assert.equal(out.stageId, 'plan');
    assert.ok(out.results.every((x) => x.ok === true));
    assert.ok(out.comparisons.every((c) => c.recorded && c.recorded.ok === true));
    assert.ok(Array.isArray(out.reproduce.argv));
    assert.match(out.reproduce.argv.join(' '), /verify --workspace .* --run cli-verify-0001/);
    // gate filter
    r = cli(['verify', '--run', 'cli-verify-0001', '--gate', 'VG-plan-01', '--workspace', ws]);
    assert.equal(r.code, 0, r.stderr);
    out = parseJsonOut(r.stdout);
    assert.equal(out.gateId, 'VG-plan-01');
    assert.equal(out.results.length, 1);
    // unknown gate → exit 2
    r = cli(['verify', '--run', 'cli-verify-0001', '--gate', 'VG-nope-99', '--workspace', ws]);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /INVALID_ARGUMENT/);
    // drift: tamper plan.md so previously-passing check fails (no state change) → exit 3
    const planPath = path.join(runDir, '25_plan', 'plan.md');
    const original = await readFile(planPath, 'utf8');
    await writeFile(planPath, '短\n', 'utf8');
    const stateBefore = await readFile(path.join(runDir, '.workflow', 'state.json'), 'utf8');
    r = cli(['verify', '--run', 'cli-verify-0001', '--workspace', ws]);
    assert.equal(r.code, 3, `stdout=${r.stdout}\nstderr=${r.stderr}`);
    out = parseJsonOut(r.stdout);
    assert.equal(out.ok, false);
    assert.equal(out.drift, true);
    assert.equal(out.exitCode, 3);
    assert.ok(out.comparisons.some((c) => c.drift === true && c.reason === 'recorded-pass-now-fails'));
    // read-only: state untouched by verify
    assert.equal(await readFile(path.join(runDir, '.workflow', 'state.json'), 'utf8'), stateBefore);

    // fail without recorded pass → exit 1
    const ws2 = await makeWorkspace('mw-cli-verify-fail-');
    try {
      await startPlanRun(ws2, { runId: 'cli-fail-0001' });
      const dir2 = await runDirOf(ws2, 'cli-fail-0001');
      await writeExtraction(dir2);
      await writePlan(dir2);
      // corrupt plan.md to fail min-chars on submit → lastChecks records failed
      await writeRun(dir2, '25_plan/plan.md', '短\n');
      const st = await getRunStatus(ws2, { run: 'cli-fail-0001' });
      const sub = await submitStage(ws2, { run: 'cli-fail-0001', stage: 'plan', expectedRevision: st.revision, summary: '计划' }, owner, {});
      assert.equal(sub.ok, false);
      const rr = cli(['verify', '--run', 'cli-fail-0001', '--workspace', ws2]);
      assert.equal(rr.code, 1, `stdout=${rr.stdout}\nstderr=${rr.stderr}`);
      const o = parseJsonOut(rr.stdout);
      assert.equal(o.ok, false);
      assert.equal(o.drift, false);
      assert.equal(o.exitCode, 1);
    } finally {
      await cleanupWorkspace(ws2);
    }
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('CLI claim: pass exit 0 with sample/offset/sha; quote mismatch exit 1; missing claim exit 2; missing args exit 2; semantic support marked not-proven', async () => {
  const ws = await makeWorkspace('mw-cli-claim-');
  try {
    const { runDir, runId } = await draftSubmittedRun(ws, 'cli-claim-0001');
    let r = cli(['claim', '--run', runId, '--claim', 'C001', '--workspace', ws]);
    assert.equal(r.code, 0, `stdout=${r.stdout}\nstderr=${r.stderr}`);
    const out = parseJsonOut(r.stdout);
    assert.equal(out.ok, true);
    assert.equal(out.claimId, 'C001');
    assert.equal(out.semanticSupport, 'not-proven-by-engine');
    assert.equal(out.output.semanticSupport, 'not-proven-by-engine');
    assert.equal(out.sample.length, 1);
    assert.equal(out.sample[0].anchor, 'p1');
    assert.equal(out.sample[0].quote, '核心结论');
    assert.equal(typeof out.sample[0].offset, 'number');
    assert.equal(out.output.checks.anchorsOk, true);
    assert.match(out.output.outputDigest, /^[0-9a-f]{64}$/);
    assert.match(out.output.sources[0].sourceBlocksSha256, /^[0-9a-f]{64}$/);
    // tamper quote → exit 1
    const claimsPath = path.join(runDir, '20_corpus', 'claims.jsonl');
    const good = await readFile(claimsPath, 'utf8');
    await writeFile(claimsPath, good.replace('"quote":"核心结论"', '"quote":"根本不存在的引文"'), 'utf8');
    r = cli(['claim', '--run', runId, '--claim', 'C001', '--workspace', ws]);
    assert.equal(r.code, 1, `stdout=${r.stdout}\nstderr=${r.stderr}`);
    const bad = parseJsonOut(r.stdout);
    assert.equal(bad.ok, false);
    assert.equal(bad.output.checks.quotesOk, false);
    assert.ok(bad.failures.some((f) => f.code === 'CLAIM_QUOTE_MISMATCH'));
    await writeFile(claimsPath, good, 'utf8');
    // fake anchor → exit 1
    await writeFile(claimsPath, good.replace('"anchor":"p1"', '"anchor":"p99"'), 'utf8');
    r = cli(['claim', '--run', runId, '--claim', 'C001', '--workspace', ws]);
    assert.equal(r.code, 1);
    assert.equal(parseJsonOut(r.stdout).output.checks.anchorsOk, false);
    await writeFile(claimsPath, good, 'utf8');
    // missing claim → exit 2
    r = cli(['claim', '--run', runId, '--claim', 'C999', '--workspace', ws]);
    assert.equal(r.code, 2, `stdout=${r.stdout}\nstderr=${r.stderr}`);
    assert.equal(parseJsonOut(r.stdout).ok, false);
    // missing args → exit 2 usage
    assert.equal(cli(['claim', '--run', runId, '--workspace', ws]).code, 2);
    assert.equal(cli(['claim', '--claim', 'C001', '--workspace', ws]).code, 2);
    // unknown flag → 2
    assert.equal(cli(['claim', '--run', runId, '--claim', 'C001', '--bogus', 'x', '--workspace', ws]).code, 2);
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('CLI evidence verify: shallow PASS exit 0; tamper → exit 3 with issue list; --deep re-runs claim/gate and catches tampered quote; --json shape', async () => {
  const ws = await makeWorkspace('mw-cli-ev-');
  try {
    const { runDir, runId } = await draftSubmittedRun(ws, 'cli-ev-0001');
    let r = cli(['evidence', 'verify', '--run', runId, '--workspace', ws]);
    assert.equal(r.code, 0, `stdout=${r.stdout}\nstderr=${r.stderr}`);
    assert.match(r.stdout, /PASS evidence verify/);
    // json shallow
    r = cli(['evidence', 'verify', '--run', runId, '--json', '--workspace', ws]);
    assert.equal(r.code, 0, r.stderr);
    let out = parseJsonOut(r.stdout);
    assert.equal(out.ok, true);
    assert.equal(out.exitCode, 0);
    assert.equal(out.deep, undefined);
    // deep passes on clean evidence
    r = cli(['evidence', 'verify', '--run', runId, '--deep', '--json', '--workspace', ws]);
    assert.equal(r.code, 0, `stdout=${r.stdout}\nstderr=${r.stderr}`);
    out = parseJsonOut(r.stdout);
    assert.equal(out.ok, true);
    assert.equal(out.deep, true);
    assert.equal(out.deepSkipped, false);
    assert.ok(out.deepChecked.claims >= 1, JSON.stringify(out.deepChecked));
    assert.ok(out.deepChecked.gates >= 1, JSON.stringify(out.deepChecked));
    // Shallow verification rebuilds evidence from the current run and therefore
    // also detects live-run drift (claims.json changed) without re-running claims.
    const claimsPath = path.join(runDir, '20_corpus', 'claims.jsonl');
    const good = await readFile(claimsPath, 'utf8');
    await writeFile(claimsPath, good.replace('"quote":"核心结论"', '"quote":"伪造的引文"'), 'utf8');
    r = cli(['evidence', 'verify', '--run', runId, '--workspace', ws]);
    assert.equal(r.code, 3, `shallow detects live-run drift: ${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /claims\.json|regenerated-evidence-mismatch/);
    // --deep additionally re-runs the claim reproduction and reports it
    r = cli(['evidence', 'verify', '--run', runId, '--deep', '--workspace', ws]);
    assert.equal(r.code, 3, `stdout=${r.stdout}\nstderr=${r.stderr}`);
    assert.match(r.stdout, /FAIL evidence verify --deep/);
    assert.match(r.stdout, /deep-claim-reproduction-failed:C001/);
    await writeFile(claimsPath, good, 'utf8');
    // tamper an evidence file → shallow exit 3, lists file
    const evFile = path.join(ws, 'evidence', runId, 'claims.json');
    await writeFile(evFile, (await readFile(evFile, 'utf8')) + '\n', 'utf8');
    r = cli(['evidence', 'verify', '--run', runId, '--workspace', ws]);
    assert.equal(r.code, 3, `stdout=${r.stdout}\nstderr=${r.stderr}`);
    assert.match(r.stdout, /FAIL/);
    assert.match(r.stdout, /claims\.json/);
    assert.match(r.stdout, /sha256-mismatch/);
    // missing run → exit 2
    r = cli(['evidence', 'verify', '--run', 'no-such-run', '--workspace', ws]);
    assert.equal(r.code, 2);
    // wrong evidence subcommand → 2
    assert.equal(cli(['evidence', 'build', '--run', runId, '--workspace', ws]).code, 2);
    // v1 run → exit 3 legacy read-only rejection (no v2 evidence)
    await createV1Run(ws, { runId: 'V1-EV' });
    r = cli(['evidence', 'verify', '--run', 'V1-EV', '--workspace', ws]);
    assert.equal(r.code, 3, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('CLI migrate: dry-run PLAN no writes; migrate MIGRATED exit 0; rerun SKIP idempotent; conflict exit 2; evidence verify on migrated run passes legacy rules', async () => {
  const ws = await makeWorkspace('mw-cli-mig-');
  try {
    await createV1Run(ws, { runId: 'REQ-V1-001' });
    let r = cli(['migrate', '--dry-run', '--workspace', ws]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /dry-run/);
    assert.match(r.stdout, /PLAN\s+REQ-V1-001 → req-v1-001/);
    assert.equal(cli(['runs', '--workspace', ws]).stdout.includes('req-v1-001'), false, 'dry-run must not create _dsh run');
    r = cli(['migrate', '--workspace', ws]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /MIGRATED\s+REQ-V1-001 → req-v1-001/);
    assert.match(r.stdout, /deliverable=published/);
    r = cli(['migrate', '--workspace', ws]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /SKIP\s+REQ-V1-001 → req-v1-001/);
    // --json report
    r = cli(['migrate', '--json', '--workspace', ws]);
    assert.equal(r.code, 0);
    const rep = parseJsonOut(r.stdout);
    assert.equal(rep.runs[0].status, 'skipped');
    // legacy evidence verify passes
    r = cli(['evidence', 'verify', '--run', 'req-v1-001', '--workspace', ws]);
    assert.equal(r.code, 0, `stdout=${r.stdout}\nstderr=${r.stderr}`);
    assert.match(r.stdout, /PASS/);
    assert.match(r.stdout, /legacy/);
    // conflict → exit 2
    await createV1Run(ws, { runId: 'CLASH-RUN' });
    await writeRun(ws, 'requirements/clash-run.json', '{"handwritten":true}\n');
    await mkdir(path.join(ws, '_dsh', 'runs', 'clash-run-legacy'), { recursive: true });
    r = cli(['migrate', '--workspace', ws]);
    assert.equal(r.code, 2, `stdout=${r.stdout}\nstderr=${r.stderr}`);
    assert.match(r.stdout, /CONFLICT\s+CLASH-RUN/);
    // unknown run filter → no runs, exit 0
    r = cli(['migrate', '--run', 'nope', '--workspace', ws]);
    assert.equal(r.code, 0, r.stderr);
    // runs list shows migrated run (v2) and original v1 still legacy
    r = cli(['runs', '--json', '--workspace', ws]);
    const list = parseJsonOut(r.stdout);
    assert.ok(list.runs.some((x) => x.runId === 'req-v1-001' && !x.legacy));
    assert.ok(list.runs.some((x) => x.runId === 'REQ-V1-001' && x.legacy === true));
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('CLI definitions validate: builtin bundle valid exit 0; invalid workspace definition → exit 1 with diagnostics', async () => {
  const ws = await makeWorkspace('mw-cli-defs-');
  try {
    let r = cli(['definitions', 'validate', '--workspace', ws]);
    assert.equal(r.code, 0, `stdout=${r.stdout}\nstderr=${r.stderr}`);
    assert.match(r.stdout, /definitions validate/);
    assert.match(r.stdout, /OK：0 个错误/);
    assert.match(r.stdout, /workflows=3/);
    r = cli(['definitions', 'validate', '--json', '--workspace', ws]);
    assert.equal(r.code, 0);
    const out = parseJsonOut(r.stdout);
    assert.equal(out.ok, true);
    assert.equal(out.errors, 0);
    assert.equal(out.counts.workflows, 3);
    // invalid workspace workflow → error diagnostics, exit 1
    await writeRun(ws, '.dsh/materials/workflows/broken.yaml', 'schemaVersion: 2\nkind: materials-workflow/workflow\nid: broken-wf\ntitle: 坏流程\n');
    r = cli(['definitions', 'validate', '--workspace', ws]);
    assert.equal(r.code, 1, `stdout=${r.stdout}\nstderr=${r.stderr}`);
    assert.match(r.stdout, /FAIL/);
    assert.match(r.stdout, /broken-wf|broken\.yaml|DEF_/);
    // unknown definitions subcommand → usage 2
    assert.equal(cli(['definitions', '--workspace', ws]).code, 2);
  } finally {
    await cleanupWorkspace(ws);
  }
});
