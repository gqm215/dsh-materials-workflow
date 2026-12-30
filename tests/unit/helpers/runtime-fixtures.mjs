/**
 * Shared fixtures for runtime/gate/proof unit tests (PR-03).
 * Uses injected fake workflow/preset objects so tests do not depend on the
 * built-in YAML definitions; the same runner works with real definitions from
 * loadDefinitions (see runtime-definitions.test.mjs).
 */

import path from 'node:path';
import os from 'node:os';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import {
  startRun,
  getRunStatus,
  submitStage,
  approveStage,
  verifyAction,
  computeVerifySubject,
  recoverRun,
  reviseRequirement,
} from '../../../src/api.js';
import { hashFile, hashText } from '../../../src/fsx.js';
import { nowIso } from '../../../src/time.js';

export const OWNER = 'ses-owner-0001';
export const VERIFIER = 'ses-verifier-0001';
export const OTHER = 'ses-other-0001';

export const FIXED_TIME = '2026-12-30T02:00:00.000Z';
export const fixedClock = () => new Date(FIXED_TIME);
export const RANDOM = () => 0.4242;
export const RANDOM_SEQ = (() => {
  let seed = 0.1234;
  return () => {
    seed = (seed * 9301 + 0.49297) % 1;
    return seed;
  };
})();

export async function makeWorkspace(prefix = 'mw-runtime-') {
  const ws = await mkdtemp(path.join(os.tmpdir(), prefix));
  await mkdir(path.join(ws, 'sources'), { recursive: true });
  await writeFile(path.join(ws, 'sources', 'lecture-1.md'), '# 第一讲\n\n核心结论：整理资料必须保留来源依据。\n', 'utf8');
  return ws;
}

export async function cleanupWorkspace(ws) {
  if (!ws) return;
  await rm(ws, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 }).catch(() => {});
}

/** Full fake workflow: two confirmation gates + verify + final approval + publish. */
export function fakeWorkflow() {
  return {
    schemaVersion: 2,
    kind: 'materials-workflow/workflow',
    id: 'fake-wf',
    version: '0.2.0',
    title: '伪工作流（测试）',
    commands: [],
    defaultPreset: 'fake-preset',
    allowedModes: ['faithful', 'synthesize', 'expand'],
    operators: { available: ['understand', 'organize', 'induce', 'refine', 'expand', 'digest', 'explain'], order: ['understand', 'organize', 'induce', 'refine', 'expand', 'digest', 'explain'] },
    units: [],
    authority: { order: 'manifest', rule: 'earlier-wins' },
    budget: { maxWallMs: 7_200_000, maxSubagents: 6, longRunning: false },
    verification: {
      criticalDomains: ['citations'],
      tasks: [{ id: 'audit', title: '关键结论与来源一致性审计', role: 'verifier', covers: ['citations', 'rubric'], instructions: '只读核验；不得修改生产文件。' }],
    },
    stages: [
      { id: 'intake', kind: 'builtin-intake', title: '来源冻结与预检' },
      { id: 'confirm-requirement', kind: 'approval', title: '需求确认门', gate: 'requirement', confirms: ['requirement'], policy: 'human', onReject: { action: 'stay' }, question: '请确认需求单？' },
      { id: 'plan', kind: 'work', title: '计划与 WBS', produces: 'plan', artifacts: ['25_plan/plan.md'], checks: [{ type: 'min-chars', file: '25_plan/plan.md', min: 5 }], instructions: '写计划。' },
      { id: 'confirm-plan', kind: 'approval', title: '计划确认门', gate: 'plan', confirms: ['plan'], policy: 'human', onReject: { action: 'reopen', stage: 'plan' }, question: '请确认执行计划？' },
      {
        id: 'draft', kind: 'work', title: '正文草稿', artifacts: ['30_draft/draft.md'],
        checks: [
          { type: 'min-chars', file: '30_draft/draft.md', min: 10 },
          { type: 'required-sections', file: '30_draft/draft.md', requirementField: 'deliverable.structure' },
          { type: 'forbidden-patterns', file: '30_draft/draft.md' },
        ],
        instructions: '写草稿。',
      },
      { id: 'render', kind: 'render', title: '渲染候选', artifacts: ['{{candidate}}'], checks: [], instructions: '渲染候选。' },
      { id: 'verify', kind: 'verify', title: '独立验证', checks: [{ type: 'verification-complete' }], instructions: '独立验证。' },
      { id: 'approval', kind: 'approval', title: '最终确认门', gate: 'final', confirms: ['final'], policy: 'human', onReject: { action: 'reopen', stage: 'draft' }, contextArtifacts: ['{{candidate}}', '40_verify/report.json'], question: '请确认最终交付物？' },
      { id: 'publish', kind: 'builtin-publish', title: '发布与证据封存' },
    ],
  };
}

/** Merged confirmation (requirement+plan in one human answer), no final gate. */
export function mergedWorkflow() {
  const wf = fakeWorkflow();
  wf.id = 'fake-merged-wf';
  wf.stages = [
    { id: 'intake', kind: 'builtin-intake', title: '来源冻结与预检' },
    { id: 'confirm', kind: 'approval', title: '需求与计划合并确认', gate: 'custom', confirms: ['requirement', 'plan'], policy: 'human', onReject: { action: 'stay' }, question: '请确认需求与计划？' },
    { id: 'plan', kind: 'work', title: '计划与 WBS', produces: 'plan', artifacts: ['25_plan/plan.md'], checks: [{ type: 'min-chars', file: '25_plan/plan.md', min: 5 }], instructions: '写计划。' },
    { id: 'render', kind: 'render', title: '渲染候选', artifacts: ['{{candidate}}'], checks: [], instructions: '渲染候选。' },
    { id: 'publish', kind: 'builtin-publish', title: '发布与证据封存' },
  ];
  wf.verification = undefined;
  return wf;
}

/** Final approval with policy:'auto' (no human; confirmation waived). */
export function autoFinalWorkflow() {
  const wf = fakeWorkflow();
  wf.id = 'fake-auto-wf';
  wf.stages = [
    { id: 'intake', kind: 'builtin-intake', title: '来源冻结与预检' },
    { id: 'render', kind: 'render', title: '渲染候选', artifacts: ['{{candidate}}'], checks: [], instructions: '渲染候选。' },
    { id: 'approval', kind: 'approval', title: '自动确认门', gate: 'final', confirms: ['final'], policy: 'auto', onReject: { action: 'stay' }, question: '（自动）' },
    { id: 'publish', kind: 'builtin-publish', title: '发布与证据封存' },
  ];
  wf.verification = undefined;
  return wf;
}

/** No approval stage at all (render -> publish). */
export function noApprovalWorkflow() {
  const wf = fakeWorkflow();
  wf.id = 'fake-none-wf';
  wf.stages = [
    { id: 'intake', kind: 'builtin-intake', title: '来源冻结与预检' },
    { id: 'render', kind: 'render', title: '渲染候选', artifacts: ['{{candidate}}'], checks: [], instructions: '渲染候选。' },
    { id: 'publish', kind: 'builtin-publish', title: '发布与证据封存' },
  ];
  wf.verification = undefined;
  return wf;
}

export function fakePreset() {
  return {
    schemaVersion: 2,
    kind: 'materials-workflow/preset',
    id: 'fake-preset',
    version: '0.2.0',
    title: '伪预设（测试）',
    workflow: 'fake-wf',
    modes: ['faithful', 'synthesize', 'expand'],
    formats: ['md', 'html'],
    defaults: {
      mode: 'synthesize',
      operations: ['understand', 'organize', 'digest'],
      deliverable: { format: 'md', structure: ['结论'], minChars: 20, minBytes: 20, citationPolicy: 'references' },
      sources: { dirs: ['sources'] },
      acceptance: ['验收项一：核心结论有来源依据'],
      audience: '',
      language: 'zh-CN',
      depth: 'standard',
      granularity: 'standard',
    },
    externalLinks: 'forbid',
  };
}

export function fakeRequirement(overrides = {}) {
  return {
    title: '测试运行',
    mode: 'synthesize',
    operations: ['understand', 'organize', 'digest'],
    deliverable: { format: 'md', structure: ['结论'], citationPolicy: 'references' },
    sources: { dirs: ['sources'] },
    acceptance: ['验收项一：核心结论有来源依据'],
    audience: '',
    language: 'zh-CN',
    depth: 'standard',
    granularity: 'standard',
    ...overrides,
  };
}

/** Start a fake run; returns start result. */
export async function startFake(ws, { workflow = fakeWorkflow(), preset = fakePreset(), requirement = fakeRequirement(), reqId = null, idempotencyKey = null, actor = OWNER, extra = {} } = {}) {
  return startRun(
    ws,
    {
      definition: workflow,
      preset,
      requirement,
      ...(reqId ? { reqId } : {}),
      ...(idempotencyKey ? { idempotencyKey } : {}),
      ...extra,
    },
    { sessionId: actor, agentKind: 'main', source: 'tool' },
    {},
  );
}

export function makeAskHuman({ via = 'userQuestions', decision = 'approve', optionId = 'approve', rawAnswer = '批准并继续', note = 'ok', onAsk = null, throws = null } = {}) {
  const fn = async (question) => {
    if (onAsk) await onAsk(question);
    if (throws) throw throws;
    return { decision, optionId, rawAnswer, note };
  };
  fn.via = via;
  return fn;
}

export async function status(ws, runId) {
  return getRunStatus(ws, { run: runId });
}

export async function submit(ws, runId, stage, summary, { expectedRevision = null, requestId = null, actor = OWNER } = {}) {
  const st = expectedRevision ?? (await status(ws, runId)).revision;
  return submitStage(ws, { run: runId, stage, summary, expectedRevision: st, ...(requestId ? { requestId } : {}) }, { sessionId: actor, agentKind: 'main', source: 'tool' }, {});
}

export async function approve(ws, runId, stage, askHuman = makeAskHuman(), { expectedRevision = null, requestId = null, actor = OWNER, requestStage = null } = {}) {
  const st = expectedRevision ?? (await status(ws, runId)).revision;
  return approveStage(
    ws,
    { run: runId, ...(requestStage === false ? {} : { stage: requestStage ?? stage }), expectedRevision: st, ...(requestId ? { requestId } : {}) },
    askHuman,
    { sessionId: actor, agentKind: 'main', source: 'tool' },
    {},
  );
}

export async function writePlan(runDir) {
  await mkdir(path.join(runDir, '25_plan'), { recursive: true });
  await writeFile(path.join(runDir, '25_plan', 'plan.md'), '# 计划\n\n按结论章节组织来源并安排独立验证。\n', 'utf8');
}

export const DRAFT_TEXT = '# 草稿\n\n## 结论\n\n本报告基于已冻结来源整理核心结论，并说明适用边界与待确认事项。\n';
export const CANDIDATE_TEXT = '## 结论\n\n本报告基于已冻结来源整理核心结论，并说明适用边界与待确认事项。\n';
export const EXCERPT = '本报告基于已冻结来源整理核心结论';

export async function writeDraft(runDir) {
  await mkdir(path.join(runDir, '30_draft'), { recursive: true });
  await mkdir(path.join(runDir, '20_corpus'), { recursive: true });
  await writeFile(path.join(runDir, '30_draft', 'draft.md'), DRAFT_TEXT, 'utf8');
  const claims = [
    { id: 'C001', text: '核心结论有来源依据', label: '原文事实', key: true, sources: [{ source: 'S001', anchor: 'p1', quote: '核心结论' }] },
  ];
  await writeFile(path.join(runDir, '20_corpus', 'claims.jsonl'), claims.map((c) => JSON.stringify(c)).join('\n') + '\n', 'utf8');
  // Draft traceability matrix (used by traceability-valid if a workflow declares it).
  const traceDraft = {
    schemaVersion: 2,
    kind: 'materials-workflow/traceability',
    runId: path.basename(path.resolve(runDir)),
    rows: [
      { id: 'A1', kind: 'acceptance', text: '验收项一：核心结论有来源依据', artifact: '30_draft/draft.md', location: '## 结论', evidence: [{ type: 'claim', ref: 'C001' }], status: 'met' },
      { id: 'S1', kind: 'structure', text: '结论', artifact: '30_draft/draft.md', location: '## 结论', evidence: [{ type: 'claim', ref: 'C001' }], status: 'met' },
    ],
  };
  await writeFile(path.join(runDir, '30_draft', 'traceability.json'), JSON.stringify(traceDraft, null, 2) + '\n', 'utf8');
}

/**
 * Prepare a complete, self-consistent render fixture: candidate, sidecar,
 * final/draft traceability, final-map, render.json, claims + draft. Writes
 * every file the render-stage engine checks need.
 */
export async function writeRenderFixture({ ws, runId, candidateText = CANDIDATE_TEXT, tamper = null }) {
  const st = await status(ws, runId);
  const runDir = path.join(ws, '_dsh', 'runs', runId);
  await writeDraft(runDir);
  await mkdir(path.join(runDir, '50_final', 'candidate'), { recursive: true });
  await mkdir(path.join(runDir, '40_verify'), { recursive: true });
  const candidateRel = '50_final/candidate/deliverable.md';
  const finalText = tamper === 'candidate' ? `${candidateText}\n（被篡改的额外内容）\n` : candidateText;
  await writeFile(path.join(runDir, ...candidateRel.split('/')), finalText, 'utf8');
  await writeFile(path.join(runDir, '50_final', 'deliverable.txt'), finalText, 'utf8');
  const candidateSha = await hashFile(path.join(runDir, ...candidateRel.split('/')));
  const candidateBytes = Buffer.byteLength(finalText, 'utf8');
  const sidecarSha = await hashFile(path.join(runDir, '50_final', 'deliverable.txt'));
  const traceFinal = {
    schemaVersion: 2,
    kind: 'materials-workflow/traceability',
    runId,
    rows: [
      { id: 'A1', kind: 'acceptance', text: '验收项一：核心结论有来源依据', artifact: 'deliverable.md', location: '## 结论', evidence: [{ type: 'claim', ref: 'C001' }], status: 'met', final: { artifact: 'deliverable.md', location: '## 结论' } },
      { id: 'S1', kind: 'structure', text: '结论', artifact: 'deliverable.md', location: '## 结论', evidence: [{ type: 'claim', ref: 'C001' }], status: 'met', final: { artifact: 'deliverable.md', location: '## 结论' } },
    ],
  };
  await writeFile(path.join(runDir, '50_final', 'traceability.json'), JSON.stringify(traceFinal, null, 2) + '\n', 'utf8');
  const finalMap = {
    schemaVersion: 2,
    kind: 'materials-workflow/final-map',
    runId,
    adapter: 'builtin-md',
    writer: 'engine',
    candidate: { file: 'deliverable.md', sha256: candidateSha },
    claims: [{ claimId: 'C001', section: '## 结论', excerpt: EXCERPT, location: { kind: 'md', section: '## 结论', paragraphIndex: 1, excerpt: EXCERPT } }],
    acceptance: [{ id: 'A1', section: '## 结论', location: { kind: 'md', section: '## 结论', excerpt: EXCERPT } }],
    citations: [],
    strippedMarkers: 0,
  };
  await writeFile(path.join(runDir, '50_final', 'final-map.json'), JSON.stringify(finalMap, null, 2) + '\n', 'utf8');
  const finalMapSha = await hashFile(path.join(runDir, '50_final', 'final-map.json'));
  const draftSha = await hashFile(path.join(runDir, '30_draft', 'draft.md'));
  const stateDoc = await readStateSafe(runDir);
  const render = {
    schemaVersion: 2,
    kind: 'materials-workflow/render-record',
    adapter: 'builtin-md',
    source: { draftSha256: draftSha },
    template: { name: 'fake-template', path: 'templates/fake-template.md', sha256: stateDoc.hashes.templatesSnapshot },
    candidate: { path: candidateRel, bytes: candidateBytes, sha256: candidateSha },
    sidecar: { path: '50_final/deliverable.txt', sha256: sidecarSha, source: 'candidate-text' },
    finalMap: { path: '50_final/final-map.json', sha256: finalMapSha, writer: 'engine' },
    tool: { name: 'builtin-md', version: '0.2.0' },
    startedAt: nowIso(),
    finishedAt: nowIso(),
  };
  await writeFile(path.join(runDir, '50_final', 'render.json'), JSON.stringify(render, null, 2) + '\n', 'utf8');
  return { runDir, candidateSha, candidateBytes, sidecarSha, finalMapSha, draftSha, traceFinal };
}

async function readStateSafe(runDir) {
  return JSON.parse(await readFile(path.join(runDir, '.workflow', 'state.json'), 'utf8'));
}

export function verificationReport({ runId, taskId = 'VT-001', verifier = VERIFIER, subject, domainClaims = {}, overrides = {} }) {
  return {
    schemaVersion: 2,
    kind: 'materials-workflow/verification-report',
    runId,
    taskId,
    taskDefId: 'audit',
    role: 'verifier',
    verifier: { sessionId: verifier, agentKind: 'worker' },
    domains: ['citations', 'rubric'],
    verdict: 'pass',
    independent: true,
    independenceNote: '同模型不同子代理会话；非进程隔离',
    subjects: subject,
    scope: {
      method: 'read files + deterministic re-checks',
      checked: { citations: domainClaims.citations ?? 1, rubric: domainClaims.rubric ?? 1 },
      sample: { keyClaims: 'all' },
      skipped: [],
      notChecked: [],
    },
    keyClaims: [{ claimId: 'C001', verdict: 'confirmed', basis: 'source', anchors: ['S001#p1'], note: '引文与主张一致' }],
    acceptance: [{ id: 'A1', verdict: 'met', evidence: '候选 §结论；C001 已确认' }],
    singleSourceKeyClaims: ['C001'],
    inferenceKeyClaims: [],
    findings: [],
    rubric: null,
    limitations: ['PDF 侧车等工具链依赖（本测试为 md）'],
    reproduce: [],
    createdAt: nowIso(),
    ...overrides,
  };
}

/**
 * Claim the first VT as VERIFIER (via verifyAction) and submit a passing report.
 * Returns `{claim, submit}` results.
 */
export async function verifyPass(ws, runId, { verifier = VERIFIER, reportOverrides = {} } = {}) {
  const claim = await verifyAction(ws, { run: runId, action: 'claim' }, { sessionId: verifier, agentKind: 'worker', source: 'tool' }, {});
  const subject = claim.subject;
  const report = verificationReport({ runId, taskId: claim.taskId, verifier, subject, overrides: reportOverrides });
  const submitted = await verifyAction(ws, { run: runId, action: 'submit', taskId: claim.taskId, report }, { sessionId: verifier, agentKind: 'worker', source: 'tool' }, {});
  return { claim, submit: submitted };
}

/**
 * Drive the fake full workflow to the final approval gate (awaiting-final-approval).
 * Returns `{runId, ws, revision, fixture}`.
 */
export async function driveToFinalApproval(ws, { runId = 'fake-run-0001', workflow = fakeWorkflow(), preset = fakePreset() } = {}) {
  const start = await startFake(ws, { workflow, preset, reqId: runId });
  if (!start.ok) throw new Error(`start failed: ${start.text ?? JSON.stringify(start)}`);
  await approve(ws, runId, 'confirm-requirement', makeAskHuman({ rawAnswer: '批准并继续' }));
  await writePlan(path.join(ws, '_dsh', 'runs', runId));
  let r = await submit(ws, runId, 'plan', '计划完成');
  if (!r.ok) throw new Error(`plan submit failed: ${r.text ?? JSON.stringify(r.failedChecks?.map((c) => c.detail))}`);
  await approve(ws, runId, 'confirm-plan', makeAskHuman({ rawAnswer: '批准并继续' }));
  await writeDraft(path.join(ws, '_dsh', 'runs', runId));
  r = await submit(ws, runId, 'draft', '草稿完成');
  if (!r.ok) throw new Error(`draft submit failed: ${r.text ?? JSON.stringify(r.failedChecks?.map((c) => c.detail))}`);
  const fixture = await writeRenderFixture({ ws, runId });
  r = await submit(ws, runId, 'render', '渲染完成');
  if (!r.ok) throw new Error(`render submit failed: ${r.text ?? JSON.stringify(r.failedChecks?.map((c) => ({ type: c.type, detail: c.detail })))}`);
  await verifyPass(ws, runId);
  r = await submit(ws, runId, 'verify', '独立验证完成');
  if (!r.ok) throw new Error(`verify submit failed: ${r.text ?? JSON.stringify(r.failedChecks?.map((c) => ({ type: c.type, detail: c.detail })))}`);
  const st = await status(ws, runId);
  if (st.currentStage?.id !== 'approval') throw new Error(`expected awaiting final approval, got ${st.currentStage?.id} (${st.derivedState})`);
  return { runId, ws, revision: st.revision, fixture };
}

/** Approve the final gate and return the approve result. */
export async function approveFinal(ws, runId, opts = {}) {
  return approve(ws, runId, 'approval', opts.askHuman ?? makeAskHuman({ rawAnswer: '批准并继续' }), opts);
}

export async function readJson(file) {
  return JSON.parse(await readFile(file, 'utf8'));
}

export async function writeJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

export { hashFile, hashText, reviseRequirement, recoverRun, verifyAction, computeVerifySubject };
