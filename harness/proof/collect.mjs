#!/usr/bin/env node
/**
 * G8 proof-sample collector: runs a REAL built-in E2E flow into a persistent
 * workspace, injects a crash at `after-publish-rename` during the final
 * approval, rolls the publish forward by recovery, then records the actual
 * `materials evidence verify` shallow/deep results and tamper detection.
 *
 * No result is invented: every boolean/hash is derived from executed commands
 * and real files. The final approval is a test double (no `.via:userQuestions`),
 * so the sample's `humanApproval` is `none`; real human approval is covered by
 * the DSH Desktop install smoke (G9) and independent review, not this sample.
 *
 * usage: node harness/proof/collect.mjs
 * out:   harness/results/v0.2.0/proof-samples.json + proof-workspaces/<sample>/
 */
import path from 'node:path';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runStandardFlow } from '../../tests/e2e/flows.mjs';
import { getRunStatus, recoverRun } from '../../src/api.js';
import { hashFile } from '../../src/fsx.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const RESULTS = path.join(ROOT, 'harness', 'results', 'v0.2.0');
const WS_ROOT = path.join(RESULTS, 'proof-workspaces');
const SAMPLE_DIR = path.join(WS_ROOT, 'general-refine-digest-card');
const SAMPLE_ID = 'general-refine-digest-card';
const CHILD = path.join(HERE, 'approve-child.mjs');
const CLI = path.join(ROOT, 'bin', 'materials.mjs');

function runCli(ws, runId, extra = []) {
  return spawnSync(process.execPath, [CLI, 'evidence', 'verify', '--workspace', ws, '--run', runId, ...extra], {
    cwd: ROOT, encoding: 'utf8', timeout: 240000, windowsHide: true,
  });
}

function fail(msg) {
  console.error(`PROOF COLLECT FAILED: ${msg}`);
  process.exit(1);
}

async function main() {
  fs.rmSync(SAMPLE_DIR, { recursive: true, force: true });
  fs.mkdirSync(SAMPLE_DIR, { recursive: true });

  const sections = [
    { heading: '核心结论', claimText: '熵是刻画系统不确定性的度量，信息熵越大表示系统越不确定。' },
    { heading: '关键要点', claimText: '整理资料时必须保留来源依据，并对每条关键结论给出可核对的引文。' },
    { heading: '依据与来源', claimText: '本讲依据课堂讲义与示例材料整理，所有结论均可回溯到原文段落。' },
    { heading: '适用边界与待确认', claimText: '本摘要只压缩原文，不新增外部事实；超出原文的推断须明确标注。' },
  ];
  const { sourceMarkdown } = await import('../../tests/e2e/helpers.mjs');

  let crash = null;
  let recovery = null;
  const out = await runStandardFlow({
    presetId: 'digest-card',
    title: '信息熵复习摘要卡（G8 证明样例）',
    sections,
    acceptanceClaim: [0, 1, 2, 3],
    sources: [{ name: 'lecture.md', content: sourceMarkdown(sections.map((s) => s.heading), sections.map((s) => s.claimText)) }],
    workspace: SAMPLE_DIR,
    finalApprove: async ({ ws, runId }) => {
      const before = await getRunStatus(ws, { run: runId });
      const child = spawnSync(process.execPath, [CHILD, ws, runId, String(before.revision)], {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 120000,
        windowsHide: true,
        env: { ...process.env, NODE_ENV: 'test', MATERIALS_TEST_FAULT: 'after-publish-rename' },
      });
      crash = { exitCode: child.status, stdout: (child.stdout ?? '').trim().slice(-500), stderr: (child.stderr ?? '').trim().slice(-500), revisionBefore: before.revision };
      if (child.status !== 137) fail(`approval crash child expected exit 137, got ${child.status}: ${crash.stderr}`);
      const rec = await recoverRun(ws, runId);
      recovery = { action: rec.action, kind: rec.kind ?? null, revisionBefore: before.revision, revisionAfter: rec.revision, findings: rec.findings ?? [] };
      if (rec.action !== 'roll-forward') fail(`recovery action expected roll-forward, got ${rec.action}`);
      const st = await getRunStatus(ws, { run: runId });
      if (st.status !== 'completed') fail(`expected completed after roll-forward, got ${st.status}`);
      if (st.revision !== before.revision + 1) fail(`publish recovery must be a single +1 revision: before=${before.revision} after=${st.revision}`);
      return st;
    },
  });
  const { runId, runDir, published } = out;
  const ws = out.ws;
  const state = JSON.parse(fs.readFileSync(path.join(runDir, '.workflow', 'state.json'), 'utf8'));
  if (state.status !== 'completed') fail(`state.status=${state.status}`);
  if (state.outcome?.humanApproval !== 'none') fail(`test-double approval must record humanApproval:none, got ${state.outcome?.humanApproval}`);
  if (recovery?.revisionAfter !== state.revision) fail('recovery revision does not match final state revision');

  // ---- real CLI verification (shallow + deep) ----
  const shallow = runCli(ws, runId);
  const deep = runCli(ws, runId, ['--deep']);
  if (shallow.status !== 0) fail(`shallow evidence verify failed (${shallow.status}): ${shallow.stdout}\n${shallow.stderr}`);
  if (deep.status !== 0) fail(`deep evidence verify failed (${deep.status}): ${deep.stdout}\n${deep.stderr}`);

  // ---- tamper detection on a copy (never mutates the sample) ----
  const tamperWs = path.join(WS_ROOT, '.tamper-copy');
  fs.rmSync(tamperWs, { recursive: true, force: true });
  fs.cpSync(SAMPLE_DIR, tamperWs, { recursive: true });
  try {
    const delivered = path.join(tamperWs, 'deliverables', runId, state.deliverable.file);
    fs.appendFileSync(delivered, '\n\n篡改：未经引擎发布的后加段落。\n', 'utf8');
    const t = runCli(tamperWs, runId);
    if (t.status === 0) fail('tamper was not detected by shallow evidence verify');
    var tamper = { exitCode: t.status, stdoutTail: (t.stdout ?? '').trim().split(/\r?\n/).slice(-6) };
  } finally {
    fs.rmSync(tamperWs, { recursive: true, force: true });
  }

  // ---- machine-derived assertions ----
  const evDir = path.join(ws, 'evidence', runId);
  const manifest = JSON.parse(fs.readFileSync(path.join(evDir, 'manifest.json'), 'utf8'));
  const reportMd = fs.readFileSync(path.join(evDir, 'report.md'), 'utf8');
  const reproductions = JSON.parse(fs.readFileSync(path.join(evDir, 'reproductions.json'), 'utf8'));
  const repRows = Array.isArray(reproductions.entries) ? reproductions.entries : (Array.isArray(reproductions.reproductions) ? reproductions.reproductions : []);
  const reportFromMachineData = reportMd.includes('生成器：dsh-materials-workflow')
    && reportMd.includes('浅校验')
    && manifest.tool?.name === 'dsh-materials-workflow'
    && shallow.status === 0;
  if (!reportFromMachineData) fail('report.md/manifest do not show machine-generated provenance');
  const knownDrift = Array.isArray(reproductions.knownDrift) ? reproductions.knownDrift : [];
  const reproductionsComplete = repRows.length > 0 && knownDrift.length === 0 && deep.status === 0;
  if (!reproductionsComplete) fail(`reproductions incomplete: rows=${repRows.length} knownDrift=${knownDrift.length} deep=${deep.status}`);
  const deliveredFile = path.join(ws, 'deliverables', runId, state.deliverable.file);
  const deliveredSha = await hashFile(deliveredFile);
  const deliverablesClean = fs.readdirSync(path.join(ws, 'deliverables', runId)).length === 1
    && deliveredSha === state.deliverable.sha256
    && deliveredSha === published.deliveredSha256;
  if (!deliverablesClean) fail('deliverables are not clean / hash mismatch');

  const sample = {
    reqId: runId,
    workspace: path.relative(ROOT, ws).replaceAll('\\', '/'),
    workflow: 'general-refine',
    preset: 'digest-card',
    artifact: `deliverables/${runId}/${state.deliverable.file}`,
    deliverableSha256: state.deliverable.sha256,
    humanApproval: state.outcome.humanApproval,
    approvalChannel: 'test-double (no .via:userQuestions; NOT a human approval)',
    shallow: { exitCode: shallow.status },
    deep: { exitCode: deep.status },
    crash,
    recovery,
    tamper,
    tamperDetected: tamper.exitCode !== 0,
    reportFromMachineData,
    deliverablesClean,
    publishRecovery: recovery.action === 'roll-forward' && state.status === 'completed' && state.revision === recovery.revisionAfter,
    reproductionsComplete,
    reproductionCount: repRows.length,
    provenance: {
      collectedBy: 'harness/proof/collect.mjs',
      collectedAt: new Date().toISOString(),
      commit: spawnSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).stdout?.trim() ?? null,
    },
  };
  const doc = {
    schemaVersion: 2,
    kind: 'materials-workflow/proof-samples',
    version: '0.2.0',
    generatedAt: new Date().toISOString(),
    note: '真实执行证据：E2E general-refine+digest-card；最终审批为 test-double（humanApproval:none），崩溃注入 after-publish-rename 后 recovery roll-forward 到 completed。非人工审批样本。',
    samples: [sample],
  };
  fs.writeFileSync(path.join(RESULTS, 'proof-samples.json'), JSON.stringify(doc, null, 2) + '\n', 'utf8');
  console.log(JSON.stringify({ ok: true, sample: { reqId: runId, workspace: sample.workspace, revision: state.revision, reproductions: repRows.length, tamperExit: tamper.exitCode, humanApproval: state.outcome.humanApproval } }, null, 2));
}

main().catch((err) => { console.error(err?.stack ?? String(err)); process.exit(1); });
