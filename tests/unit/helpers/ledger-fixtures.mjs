/**
 * Fixtures for ledger/board/migration/CLI tests (PR-04/05/10b/12).
 * Builds on runtime-fixtures (fake workflow/preset) but adds unit types,
 * extraction blocks/slides, and small read/write helpers.
 */
import path from 'node:path';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { hashFile, hashText } from '../../../src/fsx.js';
import {
  OWNER,
  VERIFIER,
  OTHER,
  fixedClock,
  fakePreset,
  fakeRequirement,
  fakeWorkflow,
  makeWorkspace,
  cleanupWorkspace,
  startFake,
  approve,
  makeAskHuman,
  status,
  writePlan,
  writeDraft,
  writeRenderFixture,
  verificationReport,
  verifyPass,
} from './runtime-fixtures.mjs';

export { OWNER, VERIFIER, OTHER, fixedClock, fakePreset, fakeRequirement, fakeWorkflow, makeWorkspace, cleanupWorkspace, startFake, approve, makeAskHuman, status, writePlan, writeDraft, writeRenderFixture, verificationReport, verifyPass };

export const RUN = 'ledger-run-0001';

export async function write(ws, rel, content) {
  const abs = path.join(ws, ...rel.split('/'));
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, content, 'utf8');
  return abs;
}

export async function writeRun(runDir, rel, content) {
  return write(runDir, rel, content);
}

export async function readRun(runDir, rel) {
  return readFile(path.join(runDir, ...rel.split('/')), 'utf8');
}

export async function readRunJson(runDir, rel) {
  return JSON.parse(await readRun(runDir, rel));
}

export async function runDirOf(ws, runId) {
  return path.join(ws, '_dsh', 'runs', runId);
}

export async function readRunState(ws, runId) {
  return readRunJson(await runDirOf(ws, runId), '.workflow/state.json');
}

export async function readBoardFile(ws, runId) {
  return readRunJson(await runDirOf(ws, runId), 'board/board.json');
}

export async function readCoverageFile(ws, runId) {
  try {
    return await readRunJson(await runDirOf(ws, runId), 'ledger/coverage.json');
  } catch {
    return { schemaVersion: 2, units: [], stats: {}, revision: 0 };
  }
}

export async function readGapsFile(ws, runId) {
  try {
    return await readRunJson(await runDirOf(ws, runId), 'ledger/gaps.json');
  } catch {
    return { schemaVersion: 2, kind: 'materials-workflow/gaps', gaps: [], revision: 0 };
  }
}

/** Workflow with all 5 unit enumerators declared (file/slide required by default off). */
export function ledgerWorkflow({ units, stages, verification, id = 'ledger-wf' } = {}) {
  const wf = fakeWorkflow();
  wf.id = id;
  wf.title = '台账/任务板测试流程';
  wf.units = units ?? [
    { type: 'file', idPrefix: 'SRC', key: 'file', enumerator: 'manifest-files', required: true },
    { type: 'section', idPrefix: 'SEC', key: 'section', enumerator: 'md-sections', required: false },
    { type: 'slide', idPrefix: 'SL', key: 'slide', enumerator: 'pptx-slides', required: false },
    { type: 'image', idPrefix: 'IMG', key: 'image', enumerator: 'pptx-images', required: false },
    { type: 'question', idPrefix: 'Q', key: 'question', enumerator: 'question-patterns', required: false },
  ];
  wf.ledger = {
    coverage: {
      allowGaps: true,
      allowExcluded: true,
      exclusionReasons: ['duplicate', 'out-of-scope', 'obsolete', 'unreadable', 'user-excluded', 'unit-vanished'],
      failOnUncertain: false,
    },
  };
  if (stages) wf.stages = stages;
  if (verification !== undefined) wf.verification = verification;
  return wf;
}

/** Workspace with an md source + a pptx source (manifest gets S001/S002). */
export async function makeLedgerWorkspace(prefix = 'mw-ledger-') {
  const ws = await makeWorkspace(prefix);
  await write(ws, 'sources/slides.pptx', 'not-a-real-pptx-fixture');
  return ws;
}

export const S001_BLOCKS = [
  { anchor: 'L1-L1', kind: 'heading', level: 1, text: '第一讲' },
  { anchor: 'L3-L3', kind: 'text', text: '核心结论：整理资料必须保留来源依据。' },
  { anchor: 'L5-L5', kind: 'heading', level: 2, text: '小节：要点' },
  { anchor: 'L7-L8', kind: 'list', text: '1. 第一条要点\n2. 第二条要点\n例题 1：请说明核心结论。' },
  { anchor: 'L10-L10', kind: 'question', text: '思考题 2：为什么需要独立验证？' },
];

export const S002_BLOCKS = [
  { anchor: 'slide.1', kind: 'heading', level: 1, text: '幻灯片标题一' },
  { anchor: 'slide.1', kind: 'text', text: '幻灯片正文内容。' },
  { anchor: 'slide.1.img.1', kind: 'image', text: '示意图', image: { path: 'extraction/S002/images/image-1.png', sha256: 'a'.repeat(64) } },
  { anchor: 'slide.2', kind: 'heading', level: 1, text: '幻灯片标题二' },
];

export const S002_SLIDES = [
  { slideNo: 1, title: '幻灯片标题一', anchors: ['slide.1', 'slide.1.img.1'], notesAnchor: null, imageAnchors: ['slide.1.img.1'], tableAnchors: [] },
  { slideNo: 2, title: '幻灯片标题二', anchors: ['slide.2'], notesAnchor: null, imageAnchors: [], tableAnchors: [] },
];

/** Write extraction blocks/slides for S001/S002. */
export async function writeExtraction(runDir, { s001 = S001_BLOCKS, s002 = S002_BLOCKS, slides = S002_SLIDES } = {}) {
  const workspace = path.resolve(runDir, '..', '..', '..');
  const s001SourceSha = await hashFile(path.join(workspace, 'sources', 'lecture-1.md')).catch(() => hashText(''));
  const s002SourceSha = await hashFile(path.join(workspace, 'sources', 'slides.pptx')).catch(() => hashText(''));
  await mkdir(path.join(runDir, 'extraction', 'S001'), { recursive: true });
  await mkdir(path.join(runDir, 'extraction', 'S002'), { recursive: true });
  const s001Text = s001.map((b) => JSON.stringify(b)).join('\n') + (s001.length ? '\n' : '');
  const s002Text = s002.map((b) => JSON.stringify(b)).join('\n') + (s002.length ? '\n' : '');
  const slidesText = slides.map((s) => JSON.stringify(s)).join('\n') + (slides.length ? '\n' : '');
  await writeFile(path.join(runDir, 'extraction', 'S001', 'blocks.jsonl'), s001Text, 'utf8');
  await writeFile(path.join(runDir, 'extraction', 'S002', 'blocks.jsonl'), s002Text, 'utf8');
  await writeFile(path.join(runDir, 'extraction', 'S002', 'slides.jsonl'), slidesText, 'utf8');
  const metaText = (sourceId, extractor, status) => JSON.stringify({
    schemaVersion: 2,
    kind: 'materials-workflow/extraction-meta',
    sourceId,
    extractor,
    tool: { name: 'ledger-fixture', version: '1' },
    status,
    issues: status === 'ok' ? [] : [{ code: 'EMPTY_EXTRACTION', detail: 'fixture has no blocks' }],
    stats: {},
    extractedAt: '2026-01-01T00:00:00.000Z',
  }, null, 2) + '\n';
  const s001Meta = metaText('S001', 'builtin-text', s001.length ? 'ok' : 'failed');
  const s002Meta = metaText('S002', 'builtin-pptx', s002.length ? 'ok' : 'failed');
  await writeFile(path.join(runDir, 'extraction', 'S001', 'meta.json'), s001Meta, 'utf8');
  await writeFile(path.join(runDir, 'extraction', 'S002', 'meta.json'), s002Meta, 'utf8');
  // Extraction index rows with hashed files so engine-enforced extraction-integrity
  // (workflow.units declared) passes on later stage submissions.
  const indexRows = [
    {
      sourceId: 'S001',
      path: 'sources/lecture-1.md',
      sha256: s001SourceSha,
      kind: 'md',
      extractor: 'builtin-text',
      status: s001.length ? 'ok' : 'failed',
      issues: s001.length ? [] : [{ code: 'EMPTY_EXTRACTION' }],
      metaSha256: hashText(s001Meta),
      blocks: { path: 'extraction/S001/blocks.jsonl', sha256: hashText(s001Text), count: s001.length },
      images: [],
    },
    {
      sourceId: 'S002',
      path: 'sources/slides.pptx',
      sha256: s002SourceSha,
      kind: 'pptx',
      extractor: 'builtin-pptx',
      status: s002.length ? 'ok' : 'failed',
      issues: s002.length ? [] : [{ code: 'EMPTY_EXTRACTION' }],
      metaSha256: hashText(s002Meta),
      blocks: { path: 'extraction/S002/blocks.jsonl', sha256: hashText(s002Text), count: s002.length },
      slidesSha256: hashText(slidesText),
      images: [],
    },
  ];
  await writeFile(path.join(runDir, 'extraction', 'index.jsonl'), indexRows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
}

/**
 * Start a run and stop at the `plan` work stage (requirement confirmed).
 * fakeWorkflow: intake → confirm-requirement → plan → ...
 */
export async function startPlanRun(ws, { runId = RUN, workflow = ledgerWorkflow(), requirement = fakeRequirement(), preset = fakePreset() } = {}) {
  const started = await startFake(ws, { workflow, preset, requirement, reqId: runId });
  if (!started.ok) throw new Error(`start failed: ${started.text ?? JSON.stringify(started)}`);
  await approve(ws, runId, 'confirm-requirement', makeAskHuman());
  const st = await status(ws, runId);
  if (st.currentStage?.id !== 'plan') throw new Error(`expected plan stage, got ${st.currentStage?.id}`);
  return { ws, runId, runDir: await runDirOf(ws, runId), revision: st.revision };
}

/** Start a run with extraction written right after start (still at intake/confirm). */
export async function startRunWithExtraction(ws, { runId = RUN, workflow = ledgerWorkflow(), requirement = fakeRequirement(), preset = fakePreset() } = {}) {
  const started = await startFake(ws, { workflow, preset, requirement, reqId: runId });
  if (!started.ok) throw new Error(`start failed: ${started.text ?? JSON.stringify(started)}`);
  const runDir = await runDirOf(ws, runId);
  await writeExtraction(runDir, {});
  return { ws, runId, runDir };
}

export async function rmRunFile(runDir, rel) {
  await rm(path.join(runDir, ...rel.split('/')), { recursive: true, force: true });
}

export async function existsRunFile(runDir, rel) {
  try {
    await readFile(path.join(runDir, ...rel.split('/')));
    return true;
  } catch {
    return false;
  }
}

/** Standard claims fixture matching S001_BLOCKS text (anchors L3-L3 etc.). */
export const CLAIMS = [
  { id: 'C001', text: '整理资料必须保留来源依据', label: '原文事实', key: true, sources: [{ source: 'S001', anchor: 'L3-L3', quote: '整理资料必须保留来源依据' }] },
  { id: 'C002', text: '幻灯片标题一说明第一页主题', label: '原文事实', key: false, sources: [{ source: 'S002', anchor: 'slide.1', quote: '幻灯片标题一' }] },
  { id: 'C003', text: '两处来源共同支持核心结论', label: '跨源归纳', key: true, sources: [{ source: 'S001', anchor: 'L3-L3', quote: '核心结论' }, { source: 'S002', anchor: 'slide.1', quote: '幻灯片正文内容' }] },
  { id: 'C004', text: '建议采用分层整理', label: '模型推断', key: true, sources: [] },
];

export function claimsJsonl(rows = CLAIMS) {
  return rows.map((c) => JSON.stringify(c)).join('\n') + '\n';
}

export async function writeClaims(runDir, rows = CLAIMS) {
  await writeRun(runDir, '20_corpus/claims.jsonl', claimsJsonl(rows));
}

export const DRAFT_MD = '# 草稿\n\n## 结论\n\n本报告基于已冻结来源整理核心结论，并说明适用边界与待确认事项。\n';

/** Write a draft + traceability matrix with A1/S1 (fakeRequirement default has 1 structure '结论'). */
export async function writeDraftTrace(runDir, { rows, draft = DRAFT_MD } = {}) {
  await writeRun(runDir, '30_draft/draft.md', draft);
  const defaultRows = [
    { id: 'A1', kind: 'acceptance', text: '验收项一：核心结论有来源依据', artifact: '30_draft/draft.md', location: '## 结论', evidence: [{ type: 'claim', ref: 'C001' }, { type: 'check', ref: 'draft' }], status: 'met' },
    { id: 'S1', kind: 'structure', text: '结论', artifact: '30_draft/draft.md', location: '## 结论', evidence: [{ type: 'section', ref: '## 结论' }], status: 'met' },
  ];
  await writeRun(runDir, '30_draft/traceability.json', JSON.stringify({ schemaVersion: 2, kind: 'materials-workflow/traceability', runId: 'x', rows: rows ?? defaultRows }, null, 2) + '\n');
}

export async function writeGapsFixture(runDir, gaps) {
  await writeRun(runDir, 'ledger/gaps.json', JSON.stringify({ schemaVersion: 2, kind: 'materials-workflow/gaps', runId: 'x', revision: 1, updatedAt: new Date().toISOString(), gaps }, null, 2) + '\n');
}

/**
 * Create a v0.1 run under `runs/<runId>/` (state schemaVersion 1) mirroring the
 * legacy engine layout: state/requirement/definition snapshots, intake manifest,
 * deliverable under 50_final/, and VERIFICATION.json/VERIFY.md.
 */
export async function createV1Run(ws, opts = {}) {
  const {
    runId = 'REQ-V1-001',
    status = 'completed',
    format = 'md',
    deliverablePath,
    deliverableText = '# 旧交付物\n\n这是 v0.1 生成的交付物正文，用于迁移测试。\n',
    approvalDecision = 'approve',
    extraState = {},
    extraRequirement = {},
    extraDefinition = {},
    withVerification = true,
    withVerifyMd = true,
  } = opts;
  const runDir = path.join(ws, 'runs', runId);
  const ext = format === 'md' ? 'md' : format;
  const delivRel = deliverablePath ?? `50_final/deliverable.${ext}`;
  const now = '2026-12-29T10:00:00.000Z';
  const stages = [
    { id: 'intake', kind: 'builtin-intake', title: '登记素材', status: 'done', attempts: 1, startedAt: now, completedAt: now, artifacts: [{ path: '00_intake/manifest.jsonl' }], lastChecks: [], lastSummary: 'registered 1 source file(s)' },
    { id: 'understand', kind: 'work', title: '理解', status: 'done', attempts: 1, startedAt: now, completedAt: now, artifacts: [], lastChecks: [], lastSummary: 'ok' },
    { id: 'plan', kind: 'work', title: '计划', status: 'done', attempts: 1, startedAt: now, completedAt: now, artifacts: [], lastChecks: [], lastSummary: 'ok' },
    { id: 'draft', kind: 'work', title: '草稿', status: 'done', attempts: 1, startedAt: now, completedAt: now, artifacts: [], lastChecks: [], lastSummary: 'ok' },
    { id: 'approval', kind: 'approval', title: '审批', status: 'done', attempts: 1, startedAt: now, completedAt: now, artifacts: [], lastChecks: [], lastSummary: 'approved' },
    { id: 'finalize', kind: 'work', title: '定稿', status: 'done', attempts: 1, startedAt: now, completedAt: now, artifacts: [], lastChecks: [], lastSummary: 'ok' },
  ];
  const activeStages = status === 'completed'
    ? stages
    : stages.map((s, i) => ({ ...s, status: i < 2 ? 'done' : i === 2 ? 'current' : 'pending', completedAt: i < 2 ? now : null }));
  const definition = {
    schemaVersion: 1,
    id: 'materials-refine',
    version: '1.0.0',
    title: 'v0.1 资料整理',
    stages: stages.map((s) => ({ id: s.id, kind: s.kind, title: s.title, ...(s.kind === 'approval' ? { gate: 'final', policy: 'human', confirms: ['final'], question: '确认？' } : {}) })),
    ...extraDefinition,
  };
  const requirement = {
    schemaVersion: 1,
    id: runId,
    title: '旧版需求',
    audience: '',
    language: 'zh-CN',
    mode: 'faithful',
    operations: ['understand', 'organize', 'digest'],
    sourcesDir: 'sources',
    deliverable: { format, file: delivRel, structure: ['要点'], minChars: 100, minBytes: 64 },
    rules: { forbiddenPatterns: ['BEGIN SYSTEM PROMPT'] },
    ...extraRequirement,
  };
  let deliverable = null;
  if (status === 'completed') {
    await write(ws, `runs/${runId}/${delivRel}`, deliverableText);
    const abs = path.join(runDir, ...delivRel.split('/'));
    const bytes = Buffer.byteLength(deliverableText, 'utf8');
    const sha256 = (await import('node:crypto')).createHash('sha256').update(deliverableText, 'utf8').digest('hex');
    deliverable = { path: delivRel, bytes, sha256, format };
    void abs;
  }
  const state = {
    schemaVersion: 1,
    runId,
    workflowId: definition.id,
    workflowVersion: definition.version,
    requirementId: runId,
    createdAt: now,
    updatedAt: '2026-12-29T10:30:00.000Z',
    status,
    currentStageIndex: status === 'completed' ? stages.length : 2,
    stages: activeStages,
    deliverable,
    approvalRecords: status === 'completed'
      ? [{ stageId: 'approval', decision: approvalDecision, note: 'v1 审批通过', at: '2026-12-29T10:20:00.000Z' }]
      : [],
    manifestSha256: 'f'.repeat(64),
    ...extraState,
  };
  const manifestRow = { id: 'S001', path: 'sources/lecture-1.md', bytes: 50, sha256: 'e'.repeat(64), ext: 'md', kind: 'md', registeredAt: now };
  await write(ws, `runs/${runId}/.workflow/state.json`, JSON.stringify(state, null, 2) + '\n');
  await write(ws, `runs/${runId}/.workflow/requirement.json`, JSON.stringify(requirement, null, 2) + '\n');
  await write(ws, `runs/${runId}/.workflow/definition.json`, JSON.stringify(definition, null, 2) + '\n');
  await write(ws, `runs/${runId}/00_intake/manifest.jsonl`, JSON.stringify(manifestRow) + '\n');
  if (withVerification) {
    await write(ws, `runs/${runId}/.workflow/VERIFICATION.json`, JSON.stringify({ schema: 'materials-workflow/verification@1', runId, status, approvals: state.approvalRecords }, null, 2) + '\n');
  }
  if (withVerifyMd) {
    await write(ws, `runs/${runId}/50_final/VERIFY.md`, '# v1 验证说明\n\nv0.1 手写验证记录（迁移后作为历史副本保留）。\n');
  }
  return { runId, runDir, state, requirement, definition, deliverable };
}

/** Recursively list files under a directory (relative POSIX) for byte-stability checks. */
export async function listFilesRel(root) {
  const { readdir } = await import('node:fs/promises');
  const out = [];
  const walk = async (dir, prefix = '') => {
    let entries = [];
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(path.join(dir, e.name), rel);
      else if (e.isFile()) out.push(rel);
    }
  };
  await walk(root);
  return out.sort();
}
