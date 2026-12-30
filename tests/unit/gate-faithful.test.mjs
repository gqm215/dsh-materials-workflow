// Faithful-reconstruct render / outline / image-placement gates (review BL-9, BL-10):
// - final-map-valid / key-claim-locations delegate to src/render/final-map.js
//   validateFinalMap (FINAL_MAP_INVALID / KEY_CLAIM_LOCATION_MISSING).
// - key claims include claims referenced by acceptance evidence even when key:false.
// - render-record-valid resolves the draft path from the workflow: faithful uses
//   30_draft/textbook.md (no 30_draft/draft.md needed).
// - outline-valid rejects 0 slide units (OUTLINE_NO_SLIDE_UNITS), validates
//   sections/slideNos against slide units, and only allows unplaced units that
//   are excluded/failed in ledger/coverage.json with an open/accepted gap.
// - image-placement is a real check: image units, image-map records, original /
//   redraw hash binding, imageMode, duplicate/unplaced rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { evaluateChecks } from '../../src/gates/evaluate.js';
import {
  effectiveImageMode,
  finalMapValid,
  imagePlacement,
  imagePlacementNotImplemented,
  keyClaimLocations,
  outlineValid,
  renderRecordValid,
} from '../../src/gates/builtin/render.js';
import { effectiveAdapter } from '../../src/gates/builtin/adapter.js';
import { resolveDraftRel } from '../../src/run/clean-eval.js';
import { hashFile, hashText, pathExists } from '../../src/fsx.js';
import {
  CANDIDATE_TEXT,
  cleanupWorkspace,
  driveToFinalApproval,
  fakePreset,
  fixedClock,
  makeWorkspace,
  readJson,
} from './helpers/runtime-fixtures.mjs';

const RUN_ID = 'faithful-run-0001';
const EXCERPT = '本报告基于已冻结来源整理核心结论';
const ISO = '2026-12-30T02:00:00.000Z';
const clock = fixedClock;

const byType = (res, type) => res.results.find((r) => r.type === type);
const codes = (check) => (check?.failures ?? []).map((f) => f.code);
const runDirOf = (ws, runId) => path.join(ws, '_dsh', 'runs', runId);

/* -------------------------------------------------------------------------- */
/* Generic run helpers (manual runDir; no need to drive the full runtime)      */
/* -------------------------------------------------------------------------- */

async function writeAt(root, rel, content) {
  const abs = path.join(root, ...rel.split('/'));
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, content, 'utf8');
  return abs;
}

async function writeJsonAt(root, rel, value) {
  return writeAt(root, rel, JSON.stringify(value, null, 2) + '\n');
}

async function makeRun(prefix) {
  const ws = await makeWorkspace(prefix);
  const runDir = path.join(ws, '_dsh', 'runs', RUN_ID);
  await mkdir(runDir, { recursive: true });
  return { ws, runDir };
}

/** Faithful-reconstruct-like workflow (write stage draft = 30_draft/textbook.md). */
function faithfulWorkflow() {
  return {
    schemaVersion: 2,
    kind: 'materials-workflow/workflow',
    id: 'faithful-reconstruct',
    version: '0.2.0',
    units: [
      { type: 'slide', idPrefix: 'SL', enumerator: 'pptx-slides' },
      { type: 'image', idPrefix: 'IMG', enumerator: 'pptx-images' },
    ],
    stages: [
      { id: 'extract-outline', kind: 'work', artifacts: ['10_brief/brief.md', '15_outline/outline.json'], checks: [] },
      { id: 'plan', kind: 'work', artifacts: ['25_plan/plan.md'], checks: [] },
      { id: 'write', kind: 'work', artifacts: ['30_draft/textbook.md', '30_draft/traceability.json', '30_draft/image-map.json'], checks: [] },
      { id: 'render', kind: 'render', artifacts: ['{{candidate}}', '50_final/build/textbook.tex', '50_final/final-map.json'], checks: [] },
    ],
  };
}

function checkCtx({ ws, runDir, workflow = faithfulWorkflow(), preset = null, requirement = null }) {
  return {
    workspace: ws,
    runDir,
    state: { runId: RUN_ID, hashes: {} },
    stage: { id: 'extract-outline', kind: 'work' },
    stageDef: { id: 'extract-outline', kind: 'work', artifacts: ['15_outline/outline.json'] },
    requirement: requirement ?? {
      deliverable: { format: 'md', file: 'deliverable.md', structure: ['结论'] },
      sources: { dirs: ['sources'] },
      acceptance: [],
    },
    workflow,
    preset,
  };
}

/* -------------------------------------------------------------------------- */
/* 1. final-map delegate through the real evaluateChecks path                  */
/* -------------------------------------------------------------------------- */

async function renderEnv(ws, runId) {
  const runDir = runDirOf(ws, runId);
  const state = await readJson(path.join(runDir, '.workflow', 'state.json'));
  const requirement = await readJson(path.join(runDir, '.workflow', 'requirement.json'));
  const workflow = await readJson(path.join(runDir, '.workflow', 'definition.json'));
  return { runDir, state, requirement, workflow };
}

async function evaluateStage(env, { ws, kind, requirement = null, state = null }) {
  const stageDef = env.workflow.stages.find((s) => s.kind === kind);
  const stage = (state ?? env.state).stages.find((s) => s.kind === kind) ?? { id: stageDef.id, kind };
  return evaluateChecks({
    workspace: ws,
    runDir: env.runDir,
    state: state ?? env.state,
    stage,
    stageDef,
    requirement: requirement ?? env.requirement,
    workflow: env.workflow,
    preset: fakePreset(),
    clock,
  });
}

async function rewriteJson(file, mutate) {
  const doc = await readJson(file);
  mutate(doc);
  await writeFile(file, JSON.stringify(doc, null, 2) + '\n', 'utf8');
}

test('final-map-valid / key-claim-locations delegate to validateFinalMap: baseline passes; wrong writer, candidate hash, missing key claim fail with delegate codes/messages', async () => {
  const ws = await makeWorkspace('mw-faithful-delegate-');
  try {
    const { runId } = await driveToFinalApproval(ws);
    const env = await renderEnv(ws, runId);
    const mapFile = path.join(env.runDir, '50_final', 'final-map.json');
    const mapOriginal = await readFile(mapFile, 'utf8');

    // Baseline: canonical fixture (location.excerpt / location object / writer=engine) passes everything.
    let res = await evaluateStage(env, { ws, kind: 'render' });
    assert.equal(res.ok, true, JSON.stringify(res.failedChecks.map((c) => ({ type: c.type, failures: codes(c) }))));
    let fm = byType(res, 'final-map-valid');
    let kc = byType(res, 'key-claim-locations');
    let rr = byType(res, 'render-record-valid');
    assert.equal(fm.ok, true);
    assert.equal(fm.scope.writer, 'engine');
    assert.equal(fm.scope.keyClaims, 1);
    assert.equal(fm.scope.acceptance, 1);
    assert.equal(fm.scope.candidateSha256, env.requirement.deliverable.file ? (await hashFile(path.join(env.runDir, '50_final', 'candidate', 'deliverable.md'))) : null);
    assert.ok(typeof fm.scope.finalMapSha256 === 'string' && fm.scope.finalMapSha256.length === 64);
    assert.ok(typeof fm.scope.traceabilityFinalSha256 === 'string' && fm.scope.traceabilityFinalSha256.length === 64);
    assert.ok(typeof fm.scope.sidecarSha256 === 'string' && fm.scope.sidecarSha256.length === 64);
    assert.deepEqual(kc.scope, { examined: 1, keyClaims: 1, mapped: 1, missing: 0, file: '50_final/final-map.json' });
    assert.equal(rr.ok, true);
    const dfltDraft = resolveDraftRel({ workflow: env.workflow, stageDef: env.workflow.stages.find((s) => s.kind === 'render'), requirement: env.requirement });
    assert.equal(dfltDraft, '30_draft/draft.md');

    // (a) wrong writer (md/html must be engine) → FINAL_MAP_INVALID; key locations still fine.
    await rewriteJson(mapFile, (m) => { m.writer = 'agent'; });
    res = await evaluateStage(env, { ws, kind: 'render' });
    fm = byType(res, 'final-map-valid');
    kc = byType(res, 'key-claim-locations');
    assert.equal(fm.ok, false);
    assert.ok(fm.failures.some((f) => f.code === 'FINAL_MAP_INVALID' && /writer 必须为 engine/.test(f.message)), JSON.stringify(fm.failures));
    assert.equal(kc.ok, true, 'key-claim-locations only reports key-claim/location failures');
    await writeFile(mapFile, mapOriginal, 'utf8');

    // (b) wrong candidate hash → FINAL_MAP_INVALID.
    await rewriteJson(mapFile, (m) => { m.candidate.sha256 = '0'.repeat(64); });
    res = await evaluateStage(env, { ws, kind: 'render' });
    fm = byType(res, 'final-map-valid');
    assert.equal(fm.ok, false);
    assert.ok(fm.failures.some((f) => f.code === 'FINAL_MAP_INVALID' && /candidate\.sha256 与实际候选哈希不一致/.test(f.message)), JSON.stringify(fm.failures));
    await writeFile(mapFile, mapOriginal, 'utf8');

    // (c) missing key claim → KEY_CLAIM_LOCATION_MISSING in both checks.
    await rewriteJson(mapFile, (m) => { m.claims = []; });
    res = await evaluateStage(env, { ws, kind: 'render' });
    fm = byType(res, 'final-map-valid');
    kc = byType(res, 'key-claim-locations');
    assert.equal(fm.ok, false);
    assert.ok(fm.failures.some((f) => f.code === 'KEY_CLAIM_LOCATION_MISSING' && /关键结论 C001/.test(f.message)), JSON.stringify(fm.failures));
    assert.equal(kc.ok, false);
    assert.ok(codes(kc).includes('KEY_CLAIM_LOCATION_MISSING'));
    assert.equal(kc.scope.missing, 1);
    assert.equal(kc.scope.mapped, 0);
    await writeFile(mapFile, mapOriginal, 'utf8');

    // (d) missing final-map entirely → FINAL_MAP_INVALID (not a throw, not a pass).
    const { rm: rmFile } = await import('node:fs/promises');
    await rmFile(mapFile);
    res = await evaluateStage(env, { ws, kind: 'render' });
    fm = byType(res, 'final-map-valid');
    kc = byType(res, 'key-claim-locations');
    assert.equal(fm.ok, false);
    assert.ok(codes(fm).includes('FINAL_MAP_INVALID'));
    assert.equal(kc.ok, false);
    assert.ok(codes(kc).includes('FINAL_MAP_INVALID'));
    await writeFile(mapFile, mapOriginal, 'utf8');

    // restored baseline passes again
    res = await evaluateStage(env, { ws, kind: 'render' });
    assert.equal(res.ok, true, JSON.stringify(res.failedChecks.map((c) => ({ type: c.type, failures: codes(c) }))));
  } finally {
    await cleanupWorkspace(ws);
  }
});

/* -------------------------------------------------------------------------- */
/* 2. key claim referenced ONLY by acceptance evidence (claim key:false)        */
/* -------------------------------------------------------------------------- */

test('key-claim-locations / final-map-valid require a claim referenced only by acceptance evidence (claim key:false); key:false claim not referenced by acceptance is not a key claim', async () => {
  const { ws, runDir } = await makeRun('mw-faithful-keyclaim-');
  try {
    await writeAt(runDir, '50_final/candidate/deliverable.md', CANDIDATE_TEXT);
    await writeAt(runDir, '50_final/deliverable.txt', CANDIDATE_TEXT);
    const claimsRows = [
      { id: 'C001', text: '来源整理结论', label: '原文事实', key: false, sources: [{ source: 'S001', anchor: 'p1', quote: '核心结论' }] },
      { id: 'C002', text: '验收结论有据', label: '原文事实', key: false, sources: [{ source: 'S001', anchor: 'p1', quote: '核心结论' }] },
    ];
    await writeAt(runDir, '20_corpus/claims.jsonl', claimsRows.map((c) => JSON.stringify(c)).join('\n') + '\n');
    const traceFinal = {
      schemaVersion: 2,
      kind: 'materials-workflow/traceability',
      runId: RUN_ID,
      rows: [
        { id: 'A1', kind: 'acceptance', text: '验收项一', artifact: 'deliverable.md', location: '## 结论', evidence: [{ type: 'claim', ref: 'C002' }], status: 'met', final: { artifact: 'deliverable.md', location: '## 结论' } },
        { id: 'S1', kind: 'structure', text: '结论', artifact: 'deliverable.md', location: '## 结论', evidence: [{ type: 'claim', ref: 'C001' }], status: 'met', final: { artifact: 'deliverable.md', location: '## 结论' } },
      ],
    };
    await writeJsonAt(runDir, '50_final/traceability.json', traceFinal);
    const candSha = await hashFile(path.join(runDir, '50_final', 'candidate', 'deliverable.md'));
    const claimEntry = (claimId) => ({ claimId, section: '## 结论', location: { kind: 'md', section: '## 结论', paragraphIndex: 1, excerpt: EXCERPT } });
    const baseMap = {
      schemaVersion: 2,
      kind: 'materials-workflow/final-map',
      runId: RUN_ID,
      adapter: 'builtin-md',
      writer: 'engine',
      candidate: { file: 'deliverable.md', sha256: candSha },
      claims: [claimEntry('C002')],
      acceptance: [{ id: 'A1', section: '## 结论', location: { kind: 'md', section: '## 结论', excerpt: EXCERPT } }],
      citations: [],
    };
    const requirement = {
      title: '测试',
      mode: 'faithful',
      deliverable: { format: 'md', file: 'deliverable.md', structure: ['结论'], citationPolicy: 'references' },
      sources: { dirs: ['sources'] },
      acceptance: [{ id: 'A1', text: '验收项一', verify: 'deliverable' }],
      parameters: {},
    };
    const ctx = checkCtx({ ws, runDir, requirement });

    // (a) final-map without C002 → both checks fail KEY_CLAIM_LOCATION_MISSING.
    await writeJsonAt(runDir, '50_final/final-map.json', { ...baseMap, claims: [] });
    let fm = await finalMapValid(ctx);
    let kc = await keyClaimLocations(ctx);
    assert.equal(fm.ok, false);
    assert.ok(fm.failures.some((f) => f.code === 'KEY_CLAIM_LOCATION_MISSING' && /关键结论 C002/.test(f.message)), JSON.stringify(fm.failures));
    assert.equal(kc.ok, false);
    assert.ok(kc.failures.some((f) => f.code === 'KEY_CLAIM_LOCATION_MISSING' && /关键结论 C002/.test(f.message)), JSON.stringify(kc.failures));
    assert.deepEqual(kc.scope, { examined: 1, keyClaims: 1, mapped: 0, missing: 1, file: '50_final/final-map.json' });
    assert.equal(fm.scope.keyClaims, 1);

    // (b) mapping only C001 (key:false, not acceptance-referenced) does NOT satisfy C002.
    await writeJsonAt(runDir, '50_final/final-map.json', { ...baseMap, claims: [claimEntry('C001')] });
    fm = await finalMapValid(ctx);
    kc = await keyClaimLocations(ctx);
    assert.equal(fm.ok, false);
    assert.ok(fm.failures.some((f) => f.code === 'KEY_CLAIM_LOCATION_MISSING' && /关键结论 C002/.test(f.message)), JSON.stringify(fm.failures));
    assert.equal(kc.ok, false);
    assert.equal(kc.scope.missing, 1);
    assert.equal(kc.scope.mapped, 0);

    // (c) mapping C002 passes both checks.
    await writeJsonAt(runDir, '50_final/final-map.json', baseMap);
    fm = await finalMapValid(ctx);
    kc = await keyClaimLocations(ctx);
    assert.equal(fm.ok, true, JSON.stringify(fm.failures));
    assert.equal(kc.ok, true, JSON.stringify(kc.failures));
    assert.deepEqual(kc.scope, { examined: 1, keyClaims: 1, mapped: 1, missing: 0, file: '50_final/final-map.json' });
    assert.equal(fm.scope.keyClaims, 1);
    assert.equal(fm.scope.acceptance, 1);

    // (d) empty-range rule: no key claims at all → NO_KEY_CLAIMS; allowEmpty /
    // allowNoKeyClaims + reason → ok+allowEmpty; final-map-valid still passes.
    await writeAt(runDir, '20_corpus/claims.jsonl', JSON.stringify({ id: 'C001', text: '普通结论', label: '原文事实', key: false, sources: [] }) + '\n');
    const traceNoKey = structuredClone(traceFinal);
    traceNoKey.rows[0].evidence = [{ type: 'section', ref: '## 结论' }];
    await writeJsonAt(runDir, '50_final/traceability.json', traceNoKey);
    await writeJsonAt(runDir, '50_final/final-map.json', { ...baseMap, claims: [] });
    kc = await keyClaimLocations(ctx);
    assert.equal(kc.ok, false);
    assert.ok(codes(kc).includes('NO_KEY_CLAIMS'), JSON.stringify(kc.failures));
    assert.equal(kc.scope.examined, 0);
    assert.equal(kc.scope.keyClaims, 0);
    const kcAllow = await keyClaimLocations(ctx, { allowEmpty: true });
    assert.equal(kcAllow.ok, true);
    assert.equal(kcAllow.allowEmpty, true);
    assert.ok(typeof kcAllow.scope.emptyReason === 'string' && kcAllow.scope.emptyReason.length > 0);
    const kcAllow2 = await keyClaimLocations(ctx, { allowNoKeyClaims: true });
    assert.equal(kcAllow2.ok, true);
    assert.equal(kcAllow2.allowEmpty, true);
    fm = await finalMapValid(ctx);
    assert.equal(fm.ok, true, JSON.stringify(fm.failures));
    assert.equal(fm.scope.keyClaims, 0);
  } finally {
    await cleanupWorkspace(ws);
  }
});

/* -------------------------------------------------------------------------- */
/* 3. faithful pdf → latex-pdf; final-map writer expected 'agent'              */
/* -------------------------------------------------------------------------- */

test('faithful pdf → effectiveAdapter latex-pdf; final-map expects writer agent (engine fails), missing adapter fails', async () => {
  const { ws, runDir } = await makeRun('mw-faithful-pdf-');
  try {
    const candidate = '%PDF-1.4\nfaithful textbook candidate fixture\n';
    const candAbs = await writeAt(runDir, '50_final/candidate/deliverable.pdf', candidate);
    const sidecar = '## 第一章 绪论\n\n本报告基于已冻结来源整理核心结论，并说明适用边界与待确认事项。\n';
    await writeAt(runDir, '50_final/deliverable.txt', sidecar);
    await writeAt(runDir, '20_corpus/claims.jsonl', JSON.stringify({ id: 'C001', text: '核心结论', label: '原文事实', key: true, sources: [{ source: 'S001', anchor: 'p1', quote: '核心结论' }] }) + '\n');
    await writeJsonAt(runDir, '50_final/traceability.json', {
      schemaVersion: 2,
      kind: 'materials-workflow/traceability',
      runId: RUN_ID,
      rows: [
        { id: 'A1', kind: 'acceptance', text: '验收项一', artifact: 'deliverable.pdf', location: '## 第一章 绪论', evidence: [{ type: 'claim', ref: 'C001' }], status: 'met', final: { artifact: 'deliverable.pdf', location: '## 第一章 绪论' } },
      ],
    });
    const candSha = await hashFile(candAbs);
    const baseMap = {
      schemaVersion: 2,
      kind: 'materials-workflow/final-map',
      runId: RUN_ID,
      adapter: 'latex-pdf',
      writer: 'agent',
      candidate: { file: 'deliverable.pdf', sha256: candSha },
      claims: [{ claimId: 'C001', section: '## 第一章 绪论', location: { kind: 'pdf', section: '## 第一章 绪论', excerpt: EXCERPT } }],
      acceptance: [{ id: 'A1', section: '## 第一章 绪论', location: { kind: 'pdf', section: '## 第一章 绪论', excerpt: EXCERPT } }],
      citations: [],
    };
    const requirement = {
      title: '教材',
      mode: 'faithful',
      deliverable: { format: 'pdf', file: 'deliverable.pdf', structure: ['第一章 绪论'], citationPolicy: 'references' },
      sources: { dirs: ['sources'] },
      acceptance: [{ id: 'A1', text: '验收项一', verify: 'deliverable' }],
      parameters: {},
    };
    const ctx = checkCtx({ ws, runDir, requirement });
    assert.equal(effectiveAdapter(ctx), 'latex-pdf');
    assert.equal(resolveDraftRel({ workflow: faithfulWorkflow(), stageDef: ctx.stageDef, requirement }), '30_draft/textbook.md');

    await writeJsonAt(runDir, '50_final/final-map.json', baseMap);
    let fm = await finalMapValid(ctx);
    assert.equal(fm.ok, true, JSON.stringify(fm.failures));
    assert.equal(fm.scope.adapter, 'latex-pdf');
    assert.equal(fm.scope.writer, 'agent');
    let kc = await keyClaimLocations(ctx);
    assert.equal(kc.ok, true, JSON.stringify(kc.failures));
    assert.equal(kc.scope.mapped, 1);

    // agent-written final-map for latex must NOT be engine.
    await writeJsonAt(runDir, '50_final/final-map.json', { ...baseMap, writer: 'engine' });
    fm = await finalMapValid(ctx);
    assert.equal(fm.ok, false);
    assert.ok(fm.failures.some((f) => f.code === 'FINAL_MAP_INVALID' && /writer 必须为 agent/.test(f.message)), JSON.stringify(fm.failures));

    // adapter is now mandatory (old implementation allowed it missing).
    await writeJsonAt(runDir, '50_final/final-map.json', { ...baseMap, adapter: undefined });
    fm = await finalMapValid(ctx);
    assert.equal(fm.ok, false);
    assert.ok(fm.failures.some((f) => f.code === 'FINAL_MAP_INVALID' && /adapter/.test(f.message)), JSON.stringify(fm.failures));
  } finally {
    await cleanupWorkspace(ws);
  }
});

/* -------------------------------------------------------------------------- */
/* 4. faithful draft path: render-record-valid hashes 30_draft/textbook.md      */
/* -------------------------------------------------------------------------- */

test('render-record-valid: faithful workflow binds source.draftSha256 to 30_draft/textbook.md (no draft.md); tamper/missing textbook fails with the textbook path', async () => {
  const { ws, runDir } = await makeRun('mw-faithful-draft-');
  try {
    const workflow = faithfulWorkflow();
    const requirement = {
      title: '教材',
      mode: 'faithful',
      deliverable: { format: 'md', file: 'deliverable.md', structure: ['结论'], citationPolicy: 'references' },
      sources: { dirs: ['sources'] },
      acceptance: [{ id: 'A1', text: '验收项一', verify: 'deliverable' }],
      parameters: {},
    };
    const draftText = '# 教材\n\n## 结论\n\n本报告基于已冻结来源整理核心结论，并说明适用边界与待确认事项。\n';
    const draftAbs = await writeAt(runDir, '30_draft/textbook.md', draftText);
    const candidate = '## 结论\n\n本报告基于已冻结来源整理核心结论，并说明适用边界与待确认事项。\n';
    const candAbs = await writeAt(runDir, '50_final/candidate/deliverable.md', candidate);
    await writeAt(runDir, '50_final/deliverable.txt', candidate);
    const candSha = await hashFile(candAbs);
    const sidecarSha = await hashFile(path.join(runDir, '50_final', 'deliverable.txt'));
    const mapDoc = {
      schemaVersion: 2,
      kind: 'materials-workflow/final-map',
      runId: RUN_ID,
      adapter: 'builtin-md',
      writer: 'engine',
      candidate: { file: 'deliverable.md', sha256: candSha },
      claims: [],
      acceptance: [],
      citations: [],
    };
    await writeJsonAt(runDir, '50_final/final-map.json', mapDoc);
    const mapSha = await hashFile(path.join(runDir, '50_final', 'final-map.json'));
    const templateSha = 'a'.repeat(64);
    const renderDoc = {
      schemaVersion: 2,
      kind: 'materials-workflow/render-record',
      runId: RUN_ID,
      adapter: 'builtin-md',
      source: { draftSha256: await hashFile(draftAbs) },
      template: { name: 'ppt2book', path: 'templates/ppt2book.md', sha256: templateSha },
      candidate: { path: '50_final/candidate/deliverable.md', bytes: Buffer.byteLength(candidate, 'utf8'), sha256: candSha },
      sidecar: { path: '50_final/deliverable.txt', sha256: sidecarSha, source: 'candidate-text' },
      finalMap: { path: '50_final/final-map.json', sha256: mapSha, writer: 'engine' },
      tool: { name: 'builtin-md', version: '0.2.0' },
      startedAt: ISO,
      finishedAt: ISO,
    };
    const renderAbs = await writeJsonAt(runDir, '50_final/render.json', renderDoc);
    const renderOriginal = await readFile(renderAbs, 'utf8');
    const ctx = {
      workspace: ws,
      runDir,
      state: { runId: RUN_ID, hashes: { templatesSnapshot: templateSha } },
      stage: { id: 'render', kind: 'render' },
      stageDef: workflow.stages.find((s) => s.id === 'render'),
      requirement,
      workflow,
      preset: null,
    };
    // No 30_draft/draft.md at all: only textbook.md exists.
    assert.equal(await pathExists(path.join(runDir, '30_draft', 'draft.md')), false);

    let rr = await renderRecordValid(ctx);
    assert.equal(rr.ok, true, JSON.stringify(rr.failures));
    assert.equal(rr.scope.adapter, 'builtin-md');
    assert.equal(rr.scope.writer, 'engine');
    assert.equal(rr.scope.draftRel, '30_draft/textbook.md');
    assert.equal(rr.scope.draftSha256, await hashFile(draftAbs));
    assert.equal(rr.evidence.renderJsonSha256, await hashFile(renderAbs));

    // Tamper the textbook draft after render.json was produced → mismatch names textbook.md.
    await appendFile(draftAbs, '\n篡改追加的字节。\n', 'utf8');
    rr = await renderRecordValid(ctx);
    assert.equal(rr.ok, false);
    assert.ok(rr.failures.some((f) => f.code === 'RENDER_RECORD_INVALID' && /source\.draftSha256 与 30_draft\/textbook\.md 哈希不符/.test(f.message)), JSON.stringify(rr.failures));
    assert.ok(!rr.failures.some((f) => /draft\.md/.test(f.message)), 'faithful run must not reference 30_draft/draft.md');

    // Missing textbook.md → explicit path in the failure.
    await rm(draftAbs);
    rr = await renderRecordValid(ctx);
    assert.equal(rr.ok, false);
    assert.ok(rr.failures.some((f) => f.code === 'RENDER_RECORD_INVALID' && /缺少 30_draft\/textbook\.md/.test(f.message)), JSON.stringify(rr.failures));

    // Restore draft; wrong finalMap.writer still caught for faithful md.
    await writeFile(draftAbs, draftText, 'utf8');
    await rewriteJson(renderAbs, (r) => { r.finalMap.writer = 'agent'; });
    rr = await renderRecordValid(ctx);
    assert.equal(rr.ok, false);
    assert.ok(rr.failures.some((f) => /finalMap\.writer 应为 engine/.test(f.message)), JSON.stringify(rr.failures));
    await writeFile(renderAbs, renderOriginal, 'utf8');

    // Default/fake workflow still resolves to 30_draft/draft.md.
    assert.equal(resolveDraftRel({ workflow: { stages: [{ id: 'draft', kind: 'work', artifacts: ['30_draft/draft.md'] }, { id: 'render', kind: 'render', artifacts: ['{{candidate}}'] }] } }), '30_draft/draft.md');
    assert.equal(resolveDraftRel({}), '30_draft/draft.md');
    assert.equal(resolveDraftRel({ stageDef: { artifacts: ['30_draft/textbook.md'] } }), '30_draft/textbook.md');
  } finally {
    await cleanupWorkspace(ws);
  }
});

/* -------------------------------------------------------------------------- */
/* 5. outline-valid                                                           */
/* -------------------------------------------------------------------------- */

function slideUnitRow(n, overrides = {}) {
  return {
    unitId: `SL-${String(n).padStart(3, '0')}`,
    type: 'slide',
    key: `slide:S002:${n}`,
    sourceId: 'S002',
    label: `第${n}页`,
    anchor: `slide.${n}`,
    slideNo: n,
    ...overrides,
  };
}

const slideRows = (count) => Array.from({ length: count }, (_, i) => slideUnitRow(i + 1));

async function writeUnits(runDir, rows) {
  await writeAt(runDir, 'units/units.jsonl', rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''));
}

const outlineDoc = (sections, unplaced = undefined) => ({
  schemaVersion: 2,
  kind: 'materials-workflow/outline',
  runId: RUN_ID,
  sections,
  ...(unplaced !== undefined ? { unplaced } : {}),
});

test('outline-valid: 0 slide units (no units/coverage/extraction) fails OUTLINE_NO_SLIDE_UNITS even with plausible sections/unplaced', async () => {
  const { ws, runDir } = await makeRun('mw-outline-zero-');
  try {
    const ctx = checkCtx({ ws, runDir });
    await writeJsonAt(runDir, '15_outline/outline.json', outlineDoc(
      [{ sectionId: 'S1', title: '第一章', slideNos: [1] }, { sectionId: 'S2', title: '第二章', slideNos: [2] }],
      [{ unitId: 'SL-999', reason: '随便' }],
    ));
    let res = await outlineValid(ctx);
    assert.equal(res.ok, false);
    assert.ok(codes(res).includes('OUTLINE_NO_SLIDE_UNITS'), JSON.stringify(res.failures));
    assert.equal(res.scope.slidesTotal, 0);
    assert.deepEqual(res.scope.slideUnits, []);
    assert.equal(res.scope.file, '15_outline/outline.json');

    // Empty sections + no slide units still reports OUTLINE_NO_SLIDE_UNITS.
    await writeJsonAt(runDir, '15_outline/outline.json', outlineDoc([]));
    res = await outlineValid(ctx);
    assert.equal(res.ok, false);
    assert.ok(codes(res).includes('OUTLINE_NO_SLIDE_UNITS'), JSON.stringify(res.failures));

    // Missing outline file + 0 slide units also fails with OUTLINE_NO_SLIDE_UNITS.
    await rm(path.join(runDir, '15_outline', 'outline.json'));
    res = await outlineValid(ctx);
    assert.equal(res.ok, false);
    assert.ok(codes(res).includes('OUTLINE_NO_SLIDE_UNITS'), JSON.stringify(res.failures));
    assert.ok(codes(res).includes('OUTLINE_INVALID'), JSON.stringify(res.failures));
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('outline-valid: units.jsonl slide units — valid sections pass; duplicate/missing/unknown slideNos, duplicate sectionIds and malformed sections fail', async () => {
  const { ws, runDir } = await makeRun('mw-outline-units-');
  try {
    const ctx = checkCtx({ ws, runDir });
    // Prompt example shape: slide rows without slideNo/anchor; SL-### → page 1..N.
    const rows = slideRows(3).map((r) => ({ unitId: r.unitId, type: 'slide', key: r.key, sourceId: r.sourceId, label: r.label }));
    await writeUnits(runDir, rows);
    const validDoc = outlineDoc([
      { sectionId: 'S1', title: '第一章', slideNos: [1, 2], sourceRefs: ['S002#slide.1', 'S002#slide.2'] },
      { sectionId: 'S2', title: '第二章', slideNos: [3] },
    ]);
    await writeJsonAt(runDir, '15_outline/outline.json', validDoc);
    let res = await outlineValid(ctx);
    assert.equal(res.ok, true, JSON.stringify(res.failures));
    assert.equal(res.scope.slidesTotal, 3);
    assert.deepEqual(res.scope.slideUnits, ['SL-001', 'SL-002', 'SL-003']);
    assert.equal(res.scope.sections, 2);
    assert.equal(res.scope.placedSlides, 3);
    assert.equal(res.scope.unplaced, 0);
    assert.equal(res.scope.file, '15_outline/outline.json');
    assert.ok(res.scope.examined > 0);
    assert.equal(res.evidence.outlineSha256, await hashFile(path.join(runDir, '15_outline', 'outline.json')));

    // Duplicate slideNo across sections.
    await writeJsonAt(runDir, '15_outline/outline.json', outlineDoc([
      { sectionId: 'S1', title: '第一章', slideNos: [1, 2] },
      { sectionId: 'S2', title: '第二章', slideNos: [2, 3] },
    ]));
    res = await outlineValid(ctx);
    assert.equal(res.ok, false);
    assert.ok(res.failures.some((f) => f.code === 'OUTLINE_INVALID' && /幻灯片 2 被多个章节覆盖（S1 与 S2）/.test(f.message)), JSON.stringify(res.failures));

    // Missing slide (no section covers it and no unplaced entry).
    await writeJsonAt(runDir, '15_outline/outline.json', outlineDoc([
      { sectionId: 'S1', title: '第一章', slideNos: [1] },
      { sectionId: 'S2', title: '第二章', slideNos: [2] },
    ], []));
    res = await outlineValid(ctx);
    assert.equal(res.ok, false);
    assert.ok(res.failures.some((f) => f.code === 'OUTLINE_INVALID' && /幻灯片 3（SL-003）既未被任何章节覆盖也未列入 unplaced/.test(f.message)), JSON.stringify(res.failures));
    assert.equal(res.scope.placedSlides, 2);

    // slideNo that does not correspond to any existing slide unit.
    await writeJsonAt(runDir, '15_outline/outline.json', outlineDoc([
      { sectionId: 'S1', title: '第一章', slideNos: [1, 2, 9] },
      { sectionId: 'S2', title: '第二章', slideNos: [3] },
    ]));
    res = await outlineValid(ctx);
    assert.equal(res.ok, false);
    assert.ok(res.failures.some((f) => f.code === 'OUTLINE_INVALID' && /slideNo 9 不对应任何现有 slide 单元/.test(f.message)), JSON.stringify(res.failures));

    // Duplicate sectionId.
    await writeJsonAt(runDir, '15_outline/outline.json', outlineDoc([
      { sectionId: 'S1', title: '第一章', slideNos: [1] },
      { sectionId: 'S1', title: '重复章节', slideNos: [2] },
      { sectionId: 'S2', title: '第二章', slideNos: [3] },
    ]));
    res = await outlineValid(ctx);
    assert.equal(res.ok, false);
    assert.ok(res.failures.some((f) => f.code === 'OUTLINE_INVALID' && /sectionId S1 重复/.test(f.message)), JSON.stringify(res.failures));

    // Malformed sections: bad sectionId, empty title, empty slideNos, non-integer/<=0 slideNos.
    await writeJsonAt(runDir, '15_outline/outline.json', outlineDoc([
      { sectionId: 'chapter-1', title: '', slideNos: [] },
      { sectionId: 'S2', title: '第二章', slideNos: [0, 1.5, '3'] },
    ]));
    res = await outlineValid(ctx);
    assert.equal(res.ok, false);
    assert.ok(res.failures.some((f) => f.code === 'OUTLINE_INVALID' && /sectionId 必须是 S# 形式/.test(f.message)), JSON.stringify(res.failures));
    assert.ok(res.failures.some((f) => f.code === 'OUTLINE_INVALID' && /title 为空/.test(f.message)), JSON.stringify(res.failures));
    assert.ok(res.failures.some((f) => f.code === 'OUTLINE_INVALID' && /slideNos 必须是非空整数数组/.test(f.message)), JSON.stringify(res.failures));
    assert.ok(res.failures.some((f) => f.code === 'OUTLINE_INVALID' && /slideNos 含非法页码/.test(f.message)), JSON.stringify(res.failures));
    // The 3 real slides are uncovered because the only numeric page list was invalid.
    assert.ok(res.failures.some((f) => f.code === 'OUTLINE_INVALID' && /既未被任何章节覆盖也未列入 unplaced/.test(f.message)), JSON.stringify(res.failures));
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('outline-valid: unplaced only for excluded/failed coverage units with an open/accepted gap; valid excluded/failed + gap passes', async () => {
  const { ws, runDir } = await makeRun('mw-outline-unplaced-');
  try {
    const ctx = checkCtx({ ws, runDir });
    await writeUnits(runDir, slideRows(2));
    const doc = (unplaced) => outlineDoc([{ sectionId: 'S1', title: '第一章', slideNos: [1] }], unplaced);
    const coverage = (second) => ({ schemaVersion: 2, kind: 'materials-workflow/coverage', runId: RUN_ID, revision: 1, units: [{ unitId: 'SL-001', type: 'slide', state: 'used', refs: [{ artifact: 'deliverable.md', location: '## 结论' }] }, second] });
    const gapsDoc = (gap) => ({ schemaVersion: 2, kind: 'materials-workflow/gaps', runId: RUN_ID, revision: 1, gaps: [gap] });
    const gap = (overrides = {}) => ({ id: 'G-0001', kind: 'unit-failed', severity: 'major', status: 'open', unitIds: ['SL-002'], impact: '第二页不可用', disclosure: '第二页缺失', ...overrides });

    // (1) No coverage ledger at all → unplaced not eligible.
    await writeJsonAt(runDir, '15_outline/outline.json', doc([{ unitId: 'SL-002', reason: '幻灯片不可读' }]));
    let res = await outlineValid(ctx);
    assert.equal(res.ok, false);
    assert.ok(res.failures.some((f) => f.code === 'OUTLINE_INVALID' && /ledger\/coverage\.json 中没有覆盖记录/.test(f.message)), JSON.stringify(res.failures));
    assert.equal(res.scope.unplaced, 1);
    assert.equal(res.scope.placedSlides, 1);

    // (2) Coverage unit still pending → fail.
    await writeJsonAt(runDir, 'ledger/coverage.json', coverage({ unitId: 'SL-002', type: 'slide', state: 'pending', refs: [] }));
    res = await outlineValid(ctx);
    assert.equal(res.ok, false);
    assert.ok(res.failures.some((f) => f.code === 'OUTLINE_INVALID' && /覆盖状态为 pending/.test(f.message)), JSON.stringify(res.failures));

    // (3) failed with gapId but no gaps.json → fail.
    await writeJsonAt(runDir, 'ledger/coverage.json', coverage({ unitId: 'SL-002', type: 'slide', state: 'failed', gapId: 'G-0001' }));
    res = await outlineValid(ctx);
    assert.equal(res.ok, false);
    assert.ok(res.failures.some((f) => f.code === 'OUTLINE_INVALID' && /缺少关联的 open\/accepted gap/.test(f.message)), JSON.stringify(res.failures));

    // (4) failed + gap that is resolved → fail (resolved is not open/accepted).
    await writeJsonAt(runDir, 'ledger/gaps.json', gapsDoc(gap({ status: 'resolved' })));
    res = await outlineValid(ctx);
    assert.equal(res.ok, false);
    assert.ok(res.failures.some((f) => f.code === 'OUTLINE_INVALID' && /缺少关联的 open\/accepted gap/.test(f.message)), JSON.stringify(res.failures));

    // (5) failed + open gap linked by coverage.gapId → pass.
    await writeJsonAt(runDir, 'ledger/gaps.json', gapsDoc(gap({ status: 'open' })));
    res = await outlineValid(ctx);
    assert.equal(res.ok, true, JSON.stringify(res.failures));
    assert.equal(res.scope.slidesTotal, 2);
    assert.equal(res.scope.placedSlides, 1);
    assert.equal(res.scope.unplaced, 1);

    // (6) excluded + accepted gap linked only via gap.unitIds (coverage.gapId null) → pass.
    await writeJsonAt(runDir, 'ledger/coverage.json', coverage({ unitId: 'SL-002', type: 'slide', state: 'excluded', reason: 'out-of-scope', authority: 'human', refs: [] }));
    await writeJsonAt(runDir, 'ledger/gaps.json', gapsDoc({ id: 'G-0002', kind: 'user-excluded', severity: 'minor', status: 'accepted', unitIds: ['SL-002'], impact: '范围外', disclosure: '范围外' }));
    res = await outlineValid(ctx);
    assert.equal(res.ok, true, JSON.stringify(res.failures));
    assert.equal(res.scope.unplaced, 1);

    // (7) unplaced referencing a nonexistent slide unit → fail.
    await writeJsonAt(runDir, '15_outline/outline.json', doc([{ unitId: 'SL-999', reason: '随便' }]));
    res = await outlineValid(ctx);
    assert.equal(res.ok, false);
    assert.ok(res.failures.some((f) => f.code === 'OUTLINE_INVALID' && /unplaced 引用了不存在的 slide 单元：SL-999/.test(f.message)), JSON.stringify(res.failures));

    // (8) unit covered by a section AND listed in unplaced → fail.
    await writeJsonAt(runDir, '15_outline/outline.json', outlineDoc([{ sectionId: 'S1', title: '第一章', slideNos: [1, 2] }], [{ unitId: 'SL-002', reason: '重复' }]));
    res = await outlineValid(ctx);
    assert.equal(res.ok, false);
    assert.ok(res.failures.some((f) => f.code === 'OUTLINE_INVALID' && /既被章节 S1 覆盖又列入 unplaced/.test(f.message)), JSON.stringify(res.failures));

    // (9) unplaced entry without a reason → shape failure.
    await writeJsonAt(runDir, '15_outline/outline.json', doc([{ unitId: 'SL-002' }]));
    res = await outlineValid(ctx);
    assert.equal(res.ok, false);
    assert.ok(res.failures.some((f) => f.code === 'OUTLINE_INVALID' && /unplaced\[0\] 需要 \{unitId, reason\}/.test(f.message)), JSON.stringify(res.failures));
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('outline-valid: slide units can come from ledger/coverage.json or extraction slides/blocks when units.jsonl is absent', async () => {
  const { ws, runDir } = await makeRun('mw-outline-fallback-');
  try {
    const ctx = checkCtx({ ws, runDir });
    const outline = outlineDoc([
      { sectionId: 'S1', title: '第一章', slideNos: [1] },
      { sectionId: 'S2', title: '第二章', slideNos: [2] },
    ]);
    await writeJsonAt(runDir, '15_outline/outline.json', outline);

    // (a) coverage.json only: type=slide with SL-### id, and kind=slide with explicit slideNo.
    await writeJsonAt(runDir, 'ledger/coverage.json', {
      schemaVersion: 2,
      kind: 'materials-workflow/coverage',
      runId: RUN_ID,
      revision: 1,
      units: [
        { unitId: 'SL-001', type: 'slide', state: 'pending' },
        { unitId: 'SLIDE-A', kind: 'slide', slideNo: 2, state: 'pending' },
      ],
    });
    let res = await outlineValid(ctx);
    assert.equal(res.ok, true, JSON.stringify(res.failures));
    assert.equal(res.scope.slidesTotal, 2);
    assert.deepEqual(res.scope.slideUnits, ['SL-001', 'SLIDE-A']);
    assert.equal(res.scope.placedSlides, 2);

    // (b) extraction/<S>/slides.jsonl (no units, no coverage).
    await rm(path.join(runDir, 'ledger', 'coverage.json'));
    await writeAt(runDir, 'extraction/S002/slides.jsonl', [{ slideNo: 1, title: '一' }, { slideNo: 2, title: '二' }].map((s) => JSON.stringify(s)).join('\n') + '\n');
    await writeAt(runDir, 'extraction/index.jsonl', JSON.stringify({ sourceId: 'S002', kind: 'pptx', status: 'ok', files: [] }) + '\n');
    res = await outlineValid(ctx);
    assert.equal(res.ok, true, JSON.stringify(res.failures));
    assert.equal(res.scope.slidesTotal, 2);
    assert.deepEqual(res.scope.slideUnits, ['SL-001', 'SL-002']);
    assert.equal(res.scope.unplaced, 0);

    // (c) extraction blocks with slide.N anchors when slides.jsonl is absent.
    await rm(path.join(runDir, 'extraction', 'S002', 'slides.jsonl'));
    await writeAt(runDir, 'extraction/S002/blocks.jsonl', [
      { anchor: 'slide.1', kind: 'heading', text: '一' },
      { anchor: 'slide.2', kind: 'text', text: '二' },
      { anchor: 'slide.2.img.1', kind: 'image' },
    ].map((b) => JSON.stringify(b)).join('\n') + '\n');
    res = await outlineValid(ctx);
    assert.equal(res.ok, true, JSON.stringify(res.failures));
    assert.equal(res.scope.slidesTotal, 2);
    assert.deepEqual(res.scope.slideUnits, ['SL-001', 'SL-002']);
  } finally {
    await cleanupWorkspace(ws);
  }
});

/* -------------------------------------------------------------------------- */
/* 6. image-placement                                                         */
/* -------------------------------------------------------------------------- */

const ORIG_TEXT = 'original-image-bytes-v1\n';
const REDRAW_TEXT = 'redrawn-image-bytes-v1\n';
const ORIG_SHA = hashText(ORIG_TEXT);
const REDRAW_SHA = hashText(REDRAW_TEXT);

function imageCtx(ws, runDir, { imageMode = undefined, workflow = faithfulWorkflow(), preset = null } = {}) {
  return {
    workspace: ws,
    runDir,
    state: { runId: RUN_ID, hashes: {} },
    stage: { id: 'render', kind: 'render' },
    stageDef: { id: 'render', kind: 'render', artifacts: ['{{candidate}}'] },
    requirement: {
      deliverable: { format: 'md', file: 'deliverable.md', structure: ['结论'] },
      sources: { dirs: ['sources'] },
      acceptance: [],
      parameters: imageMode === undefined ? {} : { imageMode },
    },
    workflow,
    preset,
  };
}

async function imageRun({ prefix = 'mw-img-', imageUnits = ['IMG-001'], coverage = null, gaps = null } = {}) {
  const ws = await makeWorkspace(prefix);
  const runDir = path.join(ws, '_dsh', 'runs', RUN_ID);
  await mkdir(runDir, { recursive: true });
  await writeAt(runDir, 'extraction/S002/images/img-1.png', ORIG_TEXT);
  if (imageUnits.length > 0) {
    const rows = imageUnits.map((unitId, i) => ({
      unitId,
      type: 'image',
      key: `image:S002:slide.${i + 1}.img.1`,
      sourceId: 'S002',
      anchor: `slide.${i + 1}.img.1`,
      label: `图 ${i + 1}`,
    }));
    await writeAt(runDir, 'units/units.jsonl', rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  }
  if (coverage) {
    await writeJsonAt(runDir, 'ledger/coverage.json', { schemaVersion: 2, kind: 'materials-workflow/coverage', runId: RUN_ID, revision: 1, units: coverage });
  }
  if (gaps) {
    await writeJsonAt(runDir, 'ledger/gaps.json', { schemaVersion: 2, kind: 'materials-workflow/gaps', runId: RUN_ID, revision: 1, gaps });
  }
  return { ws, runDir };
}

async function writeOriginalFiles(runDir) {
  await writeAt(runDir, 'extraction/S002/images/img-1.png', ORIG_TEXT);
  await writeAt(runDir, '50_final/build/assets/img-1.png', ORIG_TEXT);
}

function originalRecord(overrides = {}) {
  return {
    unitId: 'IMG-001',
    slideNo: 1,
    imageIndex: 0,
    placement: { section: 'S1', order: 1 },
    mode: 'original',
    asset: { path: '50_final/build/assets/img-1.png', sha256: ORIG_SHA },
    original: { path: 'extraction/S002/images/img-1.png', sha256: ORIG_SHA },
    annotation: '原图保留',
    ...overrides,
  };
}

function redrawRecord(redrawOverrides = {}, overrides = {}) {
  return {
    unitId: 'IMG-001',
    slideNo: 1,
    imageIndex: 0,
    placement: { section: 'S1', order: 1 },
    mode: 'redraw',
    asset: { path: '50_final/build/assets/img-1-redraw.png', sha256: REDRAW_SHA },
    original: { path: 'extraction/S002/images/img-1.png', sha256: ORIG_SHA },
    redraw: {
      path: '50_final/build/assets/img-1-redraw.png',
      sha256: REDRAW_SHA,
      tool: 'draw-cli',
      comparisonPath: '50_final/build/assets/compare.png',
      ...redrawOverrides,
    },
    annotation: '转绘对照',
    ...overrides,
  };
}

async function writeImageMap(runDir, doc) {
  await writeJsonAt(runDir, '30_draft/image-map.json', doc);
}

test('image-placement: 0 image units + no map fails IMAGE_UNITS_MISSING; 0 units + empty map passes as explicit allowEmpty (evaluator does not flag VACUOUS_CHECK); alias export is the real check', async () => {
  const { ws, runDir } = await imageRun({ prefix: 'mw-img-zero-', imageUnits: [] });
  try {
    const ctx = imageCtx(ws, runDir);
    let res = await imagePlacement(ctx);
    assert.equal(res.ok, false);
    assert.ok(codes(res).includes('IMAGE_UNITS_MISSING'), JSON.stringify(res.failures));
    assert.equal(res.scope.examined, 0);
    assert.deepEqual(res.scope.images, []);
    assert.equal(res.scope.placed, 0);

    // Empty image-map + 0 image units → explicit allowEmpty pass (scope.examined=0).
    await writeImageMap(runDir, { schemaVersion: 2, kind: 'materials-workflow/image-map', runId: RUN_ID, placements: [] });
    res = await imagePlacement(ctx);
    assert.equal(res.ok, true, JSON.stringify(res.failures));
    assert.equal(res.allowEmpty, true);
    assert.equal(res.scope.examined, 0);
    assert.deepEqual(res.scope.images, []);
    assert.equal(res.scope.placed, 0);
    assert.equal(res.scope.redrawn, 0);
    assert.equal(res.scope.unplaced, 0);
    assert.ok(typeof res.scope.emptyReason === 'string' && res.scope.emptyReason.length > 0);
    assert.ok(typeof res.evidence.imageMapSha256 === 'string' && res.evidence.imageMapSha256.length === 64);

    // Registry import name (imagePlacementNotImplemented) resolves to the real implementation.
    const alias = await imagePlacementNotImplemented(ctx);
    assert.equal(alias.ok, true, JSON.stringify(alias.failures));
    assert.equal(alias.allowEmpty, true);
    assert.ok(!codes(alias).includes('CHECK_NOT_IMPLEMENTED'));

    // Top-level array form of an empty map passes too.
    await writeImageMap(runDir, []);
    res = await imagePlacement(ctx);
    assert.equal(res.ok, true, JSON.stringify(res.failures));
    assert.equal(res.allowEmpty, true);

    // Evaluator-level: the explicit allowEmpty is accepted (no VACUOUS_CHECK).
    const wf = {
      schemaVersion: 2,
      kind: 'materials-workflow/workflow',
      id: 'img-eval-wf',
      units: [],
      stages: [{ id: 'check', kind: 'work', artifacts: ['30_draft/image-map.json'], checks: [{ type: 'image-placement', file: '30_draft/image-map.json' }] }],
    };
    const srcAbs = path.join(ws, 'sources', 'lecture-1.md');
    const srcRow = { id: 'S001', path: 'sources/lecture-1.md', bytes: (await readFile(srcAbs)).length, sha256: await hashFile(srcAbs), ext: 'md', kind: 'md' };
    const manifestAbs = await writeAt(runDir, '00_intake/manifest.jsonl', JSON.stringify(srcRow) + '\n');
    const ev = await evaluateChecks({
      workspace: ws,
      runDir,
      state: { runId: RUN_ID, hashes: { manifest: await hashFile(manifestAbs) } },
      stage: { id: 'check', kind: 'work' },
      stageDef: wf.stages[0],
      requirement: { deliverable: { format: 'md', file: 'deliverable.md', structure: ['结论'] }, sources: { dirs: ['sources'] }, acceptance: [] },
      workflow: wf,
      preset: null,
      clock,
    });
    const imgRes = byType(ev, 'image-placement');
    assert.equal(imgRes.ok, true, JSON.stringify(imgRes.failures));
    assert.ok(!codes(imgRes).includes('VACUOUS_CHECK'), JSON.stringify(codes(imgRes)));
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('image-placement: valid original placement passes (asset hash == original.sha256; build-assets basename fallback); tampered asset, wrong original hash, missing asset/original and missing map fail', async () => {
  const { ws, runDir } = await imageRun({
    prefix: 'mw-img-ok-',
    coverage: [{ unitId: 'IMG-001', type: 'image', state: 'used', refs: [{ artifact: 'deliverable.md', location: '## 结论' }] }],
  });
  try {
    await writeOriginalFiles(runDir);
    const ctx = imageCtx(ws, runDir);
    await writeImageMap(runDir, { schemaVersion: 2, kind: 'materials-workflow/image-map', runId: RUN_ID, placements: [originalRecord()] });
    let res = await imagePlacement(ctx);
    assert.equal(res.ok, true, JSON.stringify(res.failures));
    assert.deepEqual(res.scope, { examined: 1, images: ['IMG-001'], placed: 1, redrawn: 0, unplaced: 0 });
    assert.ok(typeof res.evidence.imageMapSha256 === 'string' && res.evidence.imageMapSha256.length === 64);

    // asset.path as a bare basename resolves under 50_final/build/assets/.
    await writeImageMap(runDir, { placements: [originalRecord({ asset: { path: 'img-1.png', sha256: ORIG_SHA } })] });
    res = await imagePlacement(ctx);
    assert.equal(res.ok, true, JSON.stringify(res.failures));

    // Tampered asset bytes after the map was written → IMAGE_ASSET_MISMATCH (ref unitId).
    await writeImageMap(runDir, { placements: [originalRecord()] });
    await writeAt(runDir, '50_final/build/assets/img-1.png', 'tampered-asset-bytes\n');
    res = await imagePlacement(ctx);
    assert.equal(res.ok, false);
    assert.ok(res.failures.some((f) => f.code === 'IMAGE_ASSET_MISMATCH' && f.ref === 'IMG-001'), JSON.stringify(res.failures));

    // Asset file self-consistent but hash != original.sha256 → IMAGE_ASSET_MISMATCH.
    await writeAt(runDir, '50_final/build/assets/img-1.png', ORIG_TEXT);
    const otherText = 'some-other-image-bytes\n';
    await writeAt(runDir, '50_final/build/assets/other.png', otherText);
    await writeImageMap(runDir, { placements: [originalRecord({ asset: { path: '50_final/build/assets/other.png', sha256: hashText(otherText) } })] });
    res = await imagePlacement(ctx);
    assert.equal(res.ok, false);
    assert.ok(res.failures.some((f) => f.code === 'IMAGE_ASSET_MISMATCH' && /mode=original 时 asset 哈希必须等于 original\.sha256/.test(f.message)), JSON.stringify(res.failures));

    // Missing asset file → IMAGE_ASSET_MISMATCH.
    await writeImageMap(runDir, { placements: [originalRecord({ asset: { path: '50_final/build/assets/nope.png', sha256: ORIG_SHA } })] });
    res = await imagePlacement(ctx);
    assert.equal(res.ok, false);
    assert.ok(res.failures.some((f) => f.code === 'IMAGE_ASSET_MISMATCH' && /asset 文件不存在/.test(f.message)), JSON.stringify(res.failures));

    // Missing original file → IMAGE_ASSET_MISMATCH. Use an original path whose
    // basename is NOT present under 50_final/build/assets/, so the build-assets
    // fallback cannot mask the missing source image.
    await writeAt(runDir, 'extraction/S002/images/orig-unique.png', ORIG_TEXT);
    await writeImageMap(runDir, { placements: [originalRecord({ original: { path: 'extraction/S002/images/orig-unique.png', sha256: ORIG_SHA } })] });
    res = await imagePlacement(ctx);
    assert.equal(res.ok, true, JSON.stringify(res.failures));
    await rm(path.join(runDir, 'extraction', 'S002', 'images', 'orig-unique.png'));
    await writeImageMap(runDir, { placements: [originalRecord({ original: { path: 'extraction/S002/images/orig-unique.png', sha256: ORIG_SHA } })] });
    res = await imagePlacement(ctx);
    assert.equal(res.ok, false);
    assert.ok(res.failures.some((f) => f.code === 'IMAGE_ASSET_MISMATCH' && /original 文件不存在/.test(f.message)), JSON.stringify(res.failures));

    // Image units exist but the map is missing → IMAGE_MAP_MISSING.
    await rm(path.join(runDir, '30_draft', 'image-map.json'));
    res = await imagePlacement(ctx);
    assert.equal(res.ok, false);
    assert.ok(codes(res).includes('IMAGE_MAP_MISSING'), JSON.stringify(res.failures));
    assert.equal(res.scope.examined, 1);
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('image-placement: imageMode=original forbids redraw (mode=redraw or any redraw object); redraw needs tool + comparisonPath + redraw file; valid redraw passes only when imageMode=redraw', async () => {
  const { ws, runDir } = await imageRun({
    prefix: 'mw-img-redraw-',
    coverage: [{ unitId: 'IMG-001', type: 'image', state: 'used', refs: [] }],
  });
  try {
    await writeAt(runDir, 'extraction/S002/images/img-1.png', ORIG_TEXT);
    await writeAt(runDir, '50_final/build/assets/img-1.png', ORIG_TEXT);
    await writeAt(runDir, '50_final/build/assets/img-1-redraw.png', REDRAW_TEXT);
    await writeAt(runDir, '50_final/build/assets/compare.png', ORIG_TEXT); // original comparison file
    const ctxOriginal = imageCtx(ws, runDir); // default imageMode = original

    // (a) imageMode=original + mode=redraw → IMAGE_REDRAW_FORBIDDEN.
    await writeImageMap(runDir, { placements: [redrawRecord()] });
    let res = await imagePlacement(ctxOriginal);
    assert.equal(res.ok, false);
    assert.ok(res.failures.some((f) => f.code === 'IMAGE_REDRAW_FORBIDDEN' && f.ref === 'IMG-001'), JSON.stringify(res.failures));

    // (b) mode=original with a redraw object present → IMAGE_REDRAW_FORBIDDEN (+ map-invalid: mode=original 携带 redraw).
    await writeImageMap(runDir, { placements: [originalRecord({ redraw: redrawRecord().redraw })] });
    res = await imagePlacement(ctxOriginal);
    assert.equal(res.ok, false);
    assert.ok(res.failures.some((f) => f.code === 'IMAGE_REDRAW_FORBIDDEN' && /含 redraw 对象/.test(f.message)), JSON.stringify(res.failures));
    assert.ok(res.failures.some((f) => f.code === 'IMAGE_MAP_INVALID' && /mode=original 时不得携带 redraw 对象/.test(f.message)), JSON.stringify(res.failures));

    // (c) imageMode=redraw (via requirement.parameters.imageMode) + valid redraw → pass.
    const ctxRedraw = imageCtx(ws, runDir, { imageMode: 'redraw' });
    await writeImageMap(runDir, { placements: [redrawRecord()] });
    res = await imagePlacement(ctxRedraw);
    assert.equal(res.ok, true, JSON.stringify(res.failures));
    assert.deepEqual(res.scope, { examined: 1, images: ['IMG-001'], placed: 1, redrawn: 1, unplaced: 0 });

    // (d) redraw missing comparisonPath → IMAGE_REDRAW_INCOMPLETE.
    await writeImageMap(runDir, { placements: [redrawRecord({ comparisonPath: undefined })] });
    res = await imagePlacement(ctxRedraw);
    assert.equal(res.ok, false);
    assert.ok(res.failures.some((f) => f.code === 'IMAGE_REDRAW_INCOMPLETE' && /comparisonPath 必须是非空字符串/.test(f.message)), JSON.stringify(res.failures));

    // (e) comparisonPath file does not exist → IMAGE_REDRAW_INCOMPLETE.
    await writeImageMap(runDir, { placements: [redrawRecord({ comparisonPath: '50_final/build/assets/nope.png' })] });
    res = await imagePlacement(ctxRedraw);
    assert.equal(res.ok, false);
    assert.ok(res.failures.some((f) => f.code === 'IMAGE_REDRAW_INCOMPLETE' && /comparisonPath 文件不存在/.test(f.message)), JSON.stringify(res.failures));

    // (f) redraw.tool missing/empty → IMAGE_REDRAW_INCOMPLETE.
    await writeImageMap(runDir, { placements: [redrawRecord({ tool: '' })] });
    res = await imagePlacement(ctxRedraw);
    assert.equal(res.ok, false);
    assert.ok(res.failures.some((f) => f.code === 'IMAGE_REDRAW_INCOMPLETE' && /redraw\.tool/.test(f.message)), JSON.stringify(res.failures));

    // (g) mode=redraw with no redraw object → IMAGE_REDRAW_INCOMPLETE.
    await writeImageMap(runDir, { placements: [redrawRecord({}, { redraw: undefined })] });
    res = await imagePlacement(ctxRedraw);
    assert.equal(res.ok, false);
    assert.ok(res.failures.some((f) => f.code === 'IMAGE_REDRAW_INCOMPLETE' && /必须提供 redraw/.test(f.message)), JSON.stringify(res.failures));

    // (h) redraw asset hash mismatch (asset points at the original file) → IMAGE_ASSET_MISMATCH.
    await writeImageMap(runDir, { placements: [redrawRecord({}, { asset: { path: '50_final/build/assets/img-1.png', sha256: REDRAW_SHA } })] });
    res = await imagePlacement(ctxRedraw);
    assert.equal(res.ok, false);
    assert.ok(res.failures.some((f) => f.code === 'IMAGE_ASSET_MISMATCH'), JSON.stringify(res.failures));

    // (i) mode=original with imageMode=redraw is allowed (provider-declined images stay original).
    await writeImageMap(runDir, { placements: [originalRecord()] });
    res = await imagePlacement(ctxRedraw);
    assert.equal(res.ok, true, JSON.stringify(res.failures));
    assert.equal(res.scope.redrawn, 0);
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('image-placement: unplaced images require excluded/failed + open/accepted gap; duplicate records, unknown unit, malformed records and bad map JSON fail', async () => {
  const { ws, runDir } = await imageRun({
    prefix: 'mw-img-unplaced-',
    imageUnits: ['IMG-001', 'IMG-002'],
    coverage: [
      { unitId: 'IMG-001', type: 'image', state: 'used', refs: [{ artifact: 'deliverable.md', location: '## 结论' }] },
      { unitId: 'IMG-002', type: 'image', state: 'pending', refs: [] },
    ],
  });
  try {
    await writeOriginalFiles(runDir);
    const ctx = imageCtx(ws, runDir);
    const cov = (second) => ({
      schemaVersion: 2,
      kind: 'materials-workflow/coverage',
      runId: RUN_ID,
      revision: 1,
      units: [{ unitId: 'IMG-001', type: 'image', state: 'used', refs: [] }, second],
    });
    const gapsDoc = (gaps) => ({ schemaVersion: 2, kind: 'materials-workflow/gaps', runId: RUN_ID, revision: 1, gaps });

    // (a) IMG-002 has no record and only pending coverage → IMAGE_UNPLACED.
    await writeImageMap(runDir, { placements: [originalRecord()] });
    let res = await imagePlacement(ctx);
    assert.equal(res.ok, false);
    assert.ok(res.failures.some((f) => f.code === 'IMAGE_UNPLACED' && f.ref === 'IMG-002'), JSON.stringify(res.failures));
    assert.deepEqual(res.scope, { examined: 2, images: ['IMG-001', 'IMG-002'], placed: 1, redrawn: 0, unplaced: 1 });

    // (b) excluded but NO gap → IMAGE_UNPLACED.
    await writeJsonAt(runDir, 'ledger/coverage.json', cov({ unitId: 'IMG-002', type: 'image', state: 'excluded', reason: 'out-of-scope', authority: 'human' }));
    res = await imagePlacement(ctx);
    assert.equal(res.ok, false);
    assert.ok(res.failures.some((f) => f.code === 'IMAGE_UNPLACED' && f.ref === 'IMG-002' && /缺少关联的 open\/accepted gap/.test(f.message)), JSON.stringify(res.failures));

    // (c) failed + gapId but the gap is resolved → IMAGE_UNPLACED.
    await writeJsonAt(runDir, 'ledger/coverage.json', cov({ unitId: 'IMG-002', type: 'image', state: 'failed', gapId: 'G-0001' }));
    await writeJsonAt(runDir, 'ledger/gaps.json', gapsDoc([{ id: 'G-0001', kind: 'unit-failed', severity: 'major', status: 'resolved', unitIds: ['IMG-002'], impact: 'x', disclosure: 'x' }]));
    res = await imagePlacement(ctx);
    assert.equal(res.ok, false);
    assert.ok(res.failures.some((f) => f.code === 'IMAGE_UNPLACED' && f.ref === 'IMG-002' && /缺少关联的 open\/accepted gap/.test(f.message)), JSON.stringify(res.failures));

    // (d) failed + open gap linked via coverage.gapId → pass.
    await writeJsonAt(runDir, 'ledger/gaps.json', gapsDoc([{ id: 'G-0001', kind: 'unit-failed', severity: 'major', status: 'open', unitIds: ['IMG-002'], impact: 'x', disclosure: 'x' }]));
    res = await imagePlacement(ctx);
    assert.equal(res.ok, true, JSON.stringify(res.failures));
    assert.deepEqual(res.scope, { examined: 2, images: ['IMG-001', 'IMG-002'], placed: 1, redrawn: 0, unplaced: 1 });

    // (e) excluded + accepted gap linked only via gap.unitIds (coverage.gapId null) → pass.
    await writeJsonAt(runDir, 'ledger/coverage.json', cov({ unitId: 'IMG-002', type: 'image', state: 'excluded', reason: 'out-of-scope', authority: 'human' }));
    await writeJsonAt(runDir, 'ledger/gaps.json', gapsDoc([{ id: 'G-0002', kind: 'user-excluded', severity: 'minor', status: 'accepted', unitIds: ['IMG-002'], impact: 'x', disclosure: 'x' }]));
    res = await imagePlacement(ctx);
    assert.equal(res.ok, true, JSON.stringify(res.failures));
    assert.equal(res.scope.unplaced, 1);

    // (f) map-level unplaced declaration without excluded/failed+gap → IMAGE_UNPLACED.
    await writeJsonAt(runDir, 'ledger/coverage.json', cov({ unitId: 'IMG-002', type: 'image', state: 'used', refs: [] }));
    await writeJsonAt(runDir, 'ledger/gaps.json', gapsDoc([]));
    await writeImageMap(runDir, { placements: [originalRecord()], unplaced: [{ unitId: 'IMG-002', reason: '不放了' }] });
    res = await imagePlacement(ctx);
    assert.equal(res.ok, false);
    assert.ok(res.failures.some((f) => f.code === 'IMAGE_UNPLACED' && f.ref === 'IMG-002'), JSON.stringify(res.failures));

    // (g) same map-level unplaced with excluded + gap → pass; unplaced counted from missing units.
    await writeJsonAt(runDir, 'ledger/coverage.json', cov({ unitId: 'IMG-002', type: 'image', state: 'excluded', reason: 'out-of-scope', authority: 'human' }));
    await writeJsonAt(runDir, 'ledger/gaps.json', gapsDoc([{ id: 'G-0003', kind: 'user-excluded', severity: 'minor', status: 'accepted', unitIds: ['IMG-002'], impact: 'x', disclosure: 'x' }]));
    res = await imagePlacement(ctx);
    assert.equal(res.ok, true, JSON.stringify(res.failures));
    assert.equal(res.scope.unplaced, 1);

    // (h) a placed unit also listed in unplaced → IMAGE_MAP_INVALID.
    await writeImageMap(runDir, { placements: [originalRecord()], unplaced: [{ unitId: 'IMG-001', reason: '矛盾' }] });
    res = await imagePlacement(ctx);
    assert.equal(res.ok, false);
    assert.ok(res.failures.some((f) => f.code === 'IMAGE_MAP_INVALID' && /同时有放置记录又列入 unplaced/.test(f.message)), JSON.stringify(res.failures));

    // (i) duplicate placement record for one image unit → IMAGE_DUPLICATE.
    await writeImageMap(runDir, { placements: [originalRecord(), originalRecord()] });
    res = await imagePlacement(ctx);
    assert.equal(res.ok, false);
    assert.ok(res.failures.some((f) => f.code === 'IMAGE_DUPLICATE' && f.ref === 'IMG-001'), JSON.stringify(res.failures));

    // (j) record for an unknown image unit → IMAGE_MAP_INVALID.
    await writeImageMap(runDir, { placements: [originalRecord(), originalRecord({ unitId: 'IMG-999' })] });
    res = await imagePlacement(ctx);
    assert.equal(res.ok, false);
    assert.ok(res.failures.some((f) => f.code === 'IMAGE_MAP_INVALID' && f.ref === 'IMG-999'), JSON.stringify(res.failures));

    // (k) malformed record fields (placement/slideNo/imageIndex/mode).
    await writeImageMap(runDir, { placements: [originalRecord({ placement: { section: '', order: -1 }, slideNo: 0, imageIndex: -1, mode: 'copy' })] });
    res = await imagePlacement(ctx);
    assert.equal(res.ok, false);
    for (const re of [/placement 必须为/, /slideNo 必须是/, /imageIndex 必须是/, /mode 必须是/]) {
      assert.ok(res.failures.some((f) => f.code === 'IMAGE_MAP_INVALID' && re.test(f.message)), `missing ${re}: ${JSON.stringify(res.failures)}`);
    }

    // (l) bad JSON / non-array placements → IMAGE_MAP_INVALID.
    await writeAt(runDir, '30_draft/image-map.json', '{ not json');
    res = await imagePlacement(ctx);
    assert.equal(res.ok, false);
    assert.ok(res.failures.some((f) => f.code === 'IMAGE_MAP_INVALID' && /不是合法 JSON/.test(f.message)), JSON.stringify(res.failures));
    await writeImageMap(runDir, { placements: 'nope' });
    res = await imagePlacement(ctx);
    assert.equal(res.ok, false);
    assert.ok(res.failures.some((f) => f.code === 'IMAGE_MAP_INVALID' && /placements 必须是数组/.test(f.message)), JSON.stringify(res.failures));

    // (m) coverage-only image units (no units/units.jsonl) are still discovered.
    await rm(path.join(runDir, 'units', 'units.jsonl'));
    await writeJsonAt(runDir, 'ledger/coverage.json', cov({ unitId: 'IMG-002', type: 'image', state: 'used', refs: [] }));
    await writeImageMap(runDir, { placements: [originalRecord()] });
    res = await imagePlacement(ctx);
    assert.equal(res.ok, false);
    assert.ok(res.failures.some((f) => f.code === 'IMAGE_UNPLACED' && f.ref === 'IMG-002'), JSON.stringify(res.failures));
    // kind=image coverage units are discovered too.
    await writeJsonAt(runDir, 'ledger/coverage.json', { schemaVersion: 2, kind: 'materials-workflow/coverage', runId: RUN_ID, revision: 1, units: [{ unitId: 'IMG-001', kind: 'image', state: 'used', refs: [] }] });
    await writeImageMap(runDir, { placements: [originalRecord()] });
    res = await imagePlacement(ctx);
    assert.equal(res.ok, true, JSON.stringify(res.failures));
    assert.deepEqual(res.scope, { examined: 1, images: ['IMG-001'], placed: 1, redrawn: 0, unplaced: 0 });
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('effectiveImageMode precedence: requirement.parameters.imageMode > preset.defaults.imageMode > workflow.imageMode > preset.parameters.imageMode.default > original', () => {
  // requirement.parameters wins over preset/workflow.
  assert.equal(effectiveImageMode({ requirement: { parameters: { imageMode: 'redraw' } }, preset: { defaults: { imageMode: 'original' } }, workflow: { imageMode: 'original' } }), 'redraw');
  // preset.defaults wins over workflow and preset.parameters.default.
  assert.equal(effectiveImageMode({ requirement: { parameters: {} }, preset: { defaults: { imageMode: 'redraw' }, parameters: { imageMode: { default: 'original' } } }, workflow: { imageMode: 'original' } }), 'redraw');
  // workflow.imageMode wins over preset.parameters.default.
  assert.equal(effectiveImageMode({ requirement: { parameters: {} }, preset: { parameters: { imageMode: { default: 'original' } } }, workflow: { imageMode: 'redraw' } }), 'redraw');
  // built-in ppt2book shape: default lives under preset.parameters.imageMode.default.
  assert.equal(effectiveImageMode({ requirement: { parameters: {} }, preset: { id: 'ppt2book', parameters: { imageMode: { default: 'redraw' } } }, workflow: {} }), 'redraw');
  assert.equal(effectiveImageMode({ requirement: { parameters: {} }, preset: { id: 'ppt2book', parameters: { imageMode: { default: 'original' } } }, workflow: {} }), 'original');
  // fallback: original.
  assert.equal(effectiveImageMode({}), 'original');
  assert.equal(effectiveImageMode({ requirement: {}, preset: null, workflow: null }), 'original');
});
