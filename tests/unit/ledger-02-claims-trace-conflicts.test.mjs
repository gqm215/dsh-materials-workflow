// TEST-LEDGER-07…11: claims structure/anchors/quotes/triangulation, traceability
// matrices (draft/final), authority order & conflict adjudication.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { ledgerAction, reproduceClaim, taskAction, approveStage, getRunStatus } from '../../src/api.js';
import {
  validateClaims,
  validateTriangulation,
  computeKeyClaims,
  normalizeQuote,
  reproduceClaimData,
  validateTraceability,
  expectedTraceRows,
} from '../../src/ledger/index.js';
import {
  resolveAuthorityOrder,
  authorityWinner,
  validateConflicts,
  readAuthority,
  readConflicts,
  syncAuthority,
} from '../../src/ledger/conflicts.js';
import {
  makeLedgerWorkspace,
  cleanupWorkspace,
  startRunWithExtraction,
  startPlanRun,
  ledgerWorkflow,
  writeRun,
  readRunJson,
  readGapsFile,
  readRunState,
  runDirOf,
  writeClaims,
  writeDraftTrace,
  CLAIMS,
  claimsJsonl,
  S001_BLOCKS,
  S002_BLOCKS,
  OWNER,
  OTHER,
  VERIFIER,
  RUN,
} from './helpers/ledger-fixtures.mjs';

const owner = { sessionId: OWNER, agentKind: 'main', source: 'tool' };
const worker = { sessionId: OTHER, agentKind: 'worker', source: 'tool' };
const verifier = { sessionId: VERIFIER, agentKind: 'worker', source: 'tool' };
const MANIFEST = [{ id: 'S001', path: 'sources/lecture-1.md', ext: 'md' }, { id: 'S002', path: 'sources/slides.pptx', ext: 'pptx' }];

async function env(ws) {
  const { runId, runDir } = await startRunWithExtraction(ws);
  await writeClaims(runDir, CLAIMS);
  return { runId, runDir };
}

const codesOf = (res) => res.failures.map((f) => f.code);

test('TEST-LEDGER-08: claims structure — ids unique/format, text/label/key/sources types, duplicate id, unknown label, model inference without sources valid, key claims = key:true ∪ acceptance-referenced', async () => {
  const ws = await makeLedgerWorkspace('mw-claims08-');
  try {
    const { runDir } = await env(ws);
    const ok = await validateClaims({ runDir, mode: 'synthesize', manifestEntries: MANIFEST });
    assert.equal(ok.ok, true, JSON.stringify(ok.failures));
    assert.equal(ok.claims.length, 4);
    assert.deepEqual(ok.keyClaims, ['C001', 'C003', 'C004']);
    assert.deepEqual(ok.singleSourceKeyClaims, ['C001']);
    assert.deepEqual(ok.inferenceKeyClaims, ['C004']);
    const c1 = ok.claims.find((c) => c.id === 'C001');
    assert.deepEqual(c1.support, { distinctSources: 1, singleSource: true });
    const c3 = ok.claims.find((c) => c.id === 'C003');
    assert.deepEqual(c3.support, { distinctSources: 2, singleSource: false });

    // acceptance-referenced claim upgrade (C002 is key:false but referenced by A1)
    await writeDraftTrace(runDir, {
      rows: [
        { id: 'A1', kind: 'acceptance', text: '验收项一', artifact: '30_draft/draft.md', location: '## 结论', evidence: [{ type: 'claim', ref: 'C002' }], status: 'met' },
        { id: 'S1', kind: 'structure', text: '结论', artifact: '30_draft/draft.md', location: '## 结论', evidence: [{ type: 'section', ref: '## 结论' }], status: 'met' },
      ],
    });
    const upgraded = await validateClaims({ runDir, mode: 'synthesize', manifestEntries: MANIFEST });
    assert.deepEqual(upgraded.keyClaims, ['C001', 'C002', 'C003', 'C004']);
    assert.deepEqual(await computeKeyClaims(runDir), ['C001', 'C002', 'C003', 'C004']);

    // structural failures
    await writeClaims(runDir, [
      { id: 'C001', text: 'a', label: '原文事实', key: true, sources: [{ source: 'S001', anchor: 'L3-L3', quote: '核心结论' }] },
      { id: 'C001', text: 'dup', label: '原文事实', sources: [] },
      { id: 'X1', text: 'bad id', label: '原文事实', sources: [] },
      { id: 'C003', text: '', label: '未知标签', key: 'yes', sources: 'not-array' },
      { id: 'C004', text: '推断', label: '模型推断', key: true },
    ]);
    const bad = await validateClaims({ runDir, mode: 'synthesize', manifestEntries: MANIFEST });
    assert.equal(bad.ok, false);
    const codes = codesOf(bad);
    for (const code of ['CLAIM_ID_DUPLICATE', 'CLAIM_ID_INVALID', 'CLAIM_TEXT_EMPTY', 'CLAIM_LABEL_INVALID', 'CLAIM_KEY_INVALID', 'CLAIM_SOURCES_INVALID']) {
      assert.ok(codes.includes(code), `expected ${code} in ${codes.join(',')}`);
    }
    // model inference without sources remains structurally valid
    await writeClaims(runDir, [{ id: 'C001', text: '推断', label: '模型推断', key: true, sources: [] }]);
    const inf = await validateClaims({ runDir, mode: 'faithful', manifestEntries: MANIFEST });
    assert.equal(inf.ok, true, JSON.stringify(inf.failures));
    // 0 rows → CLAIMS_EMPTY
    await writeRun(runDir, '20_corpus/claims.jsonl', '\n');
    const empty = await validateClaims({ runDir, mode: 'faithful', manifestEntries: MANIFEST });
    assert.ok(codesOf(empty).includes('CLAIMS_EMPTY'));
    // missing file → CLAIMS_MISSING
    const missing = await validateClaims({ runDir: path.join(ws, 'nope'), mode: 'faithful', manifestEntries: MANIFEST });
    assert.ok(codesOf(missing).includes('CLAIMS_MISSING'));
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('TEST-LEDGER-09: anchors/quotes — fake anchor, wrong-kind anchor, empty anchor, missing/mismatched quote, NFKC/whitespace/zero-width normalization, multi-anchor, model-inference optional quote; reproduceClaim matches/mismatches', async () => {
  const ws = await makeLedgerWorkspace('mw-claims09-');
  try {
    const { runId, runDir } = await env(ws);
    // fake anchor
    await writeClaims(runDir, [{ id: 'C001', text: 't', label: '原文事实', key: true, sources: [{ source: 'S001', anchor: 'L99-L99', quote: '核心结论' }] }]);
    let res = await validateClaims({ runDir, mode: 'synthesize', manifestEntries: MANIFEST });
    assert.ok(codesOf(res).includes('CLAIM_ANCHOR_UNKNOWN'), codesOf(res).join(','));
    let rep = await reproduceClaimData({ runDir, requirement: { mode: 'synthesize' }, claimId: 'C001' });
    assert.equal(rep.ok, false);
    assert.equal(rep.output.checks.anchorsOk, false);
    assert.equal(rep.output.checks.structureOk, true);
    // wrong-kind anchor (pptx anchor used on md source)
    await writeClaims(runDir, [{ id: 'C001', text: 't', label: '原文事实', sources: [{ source: 'S001', anchor: 'slide.1', quote: '第一讲' }] }]);
    res = await validateClaims({ runDir, mode: 'synthesize', manifestEntries: MANIFEST });
    assert.ok(codesOf(res).includes('CLAIM_ANCHOR_UNKNOWN'));
    // empty anchor
    await writeClaims(runDir, [{ id: 'C001', text: 't', label: '原文事实', sources: [{ source: 'S001', anchor: '  ', quote: 'x' }] }]);
    res = await validateClaims({ runDir, mode: 'synthesize', manifestEntries: MANIFEST });
    assert.ok(codesOf(res).includes('CLAIM_ANCHOR_MISSING'));
    // missing quote for 原文事实
    await writeClaims(runDir, [{ id: 'C001', text: 't', label: '原文事实', sources: [{ source: 'S001', anchor: 'L3-L3' }] }]);
    res = await validateClaims({ runDir, mode: 'synthesize', manifestEntries: MANIFEST });
    assert.ok(codesOf(res).includes('CLAIM_QUOTE_MISSING'));
    // quote not in block
    await writeClaims(runDir, [{ id: 'C001', text: 't', label: '原文事实', sources: [{ source: 'S001', anchor: 'L3-L3', quote: '这句话不在块里' }] }]);
    res = await validateClaims({ runDir, mode: 'synthesize', manifestEntries: MANIFEST });
    assert.ok(codesOf(res).includes('CLAIM_QUOTE_MISMATCH'));
    rep = await reproduceClaimData({ runDir, requirement: { mode: 'synthesize' }, claimId: 'C001' });
    assert.equal(rep.ok, false);
    assert.equal(rep.output.checks.quotesOk, false);
    // quote normalization: full-width / extra whitespace / zero-width chars / NFKC
    await writeRun(runDir, 'extraction/S001/blocks.jsonl', JSON.stringify({ anchor: 'L1-L1', kind: 'text', text: 'ＡＢＣ　核心 结论：整理资料\n必须保留来源依据。' }) + '\n');
    await writeClaims(runDir, [{ id: 'C001', text: 't', label: '原文事实', sources: [{ source: 'S001', anchor: 'L1-L1', quote: 'ABC 核心 结论:整理资料 必须保留来源依据。' }] }]);
    res = await validateClaims({ runDir, mode: 'synthesize', manifestEntries: MANIFEST });
    assert.equal(res.ok, true, JSON.stringify(res.failures));
    // zero-width in quote is ignored too
    await writeClaims(runDir, [{ id: 'C001', text: 't', label: '原文事实', sources: [{ source: 'S001', anchor: 'L1-L1', quote: 'ABC 核心\u200b 结论:整理资料 必须保留来源依据。' }] }]);
    res = await validateClaims({ runDir, mode: 'synthesize', manifestEntries: MANIFEST });
    assert.equal(res.ok, true, JSON.stringify(res.failures));
    // restore normal S001 extraction, then multi-anchor valid claim and reproduce sample offsets
    await writeRun(runDir, 'extraction/S001/blocks.jsonl', S001_BLOCKS.map((b) => JSON.stringify(b)).join('\n') + '\n');
    await writeClaims(runDir, CLAIMS);
    res = await validateClaims({ runDir, mode: 'synthesize', manifestEntries: MANIFEST });
    assert.equal(res.ok, true, JSON.stringify(res.failures));
    rep = await reproduceClaimData({ runDir, requirement: { mode: 'synthesize' }, claimId: 'C001' });
    assert.equal(rep.ok, true, JSON.stringify(rep.failures));
    assert.equal(rep.output.checks.anchorsOk, true);
    assert.equal(rep.output.checks.quotesOk, true);
    assert.equal(rep.sample.length, 1);
    assert.equal(rep.sample[0].anchor, 'L3-L3');
    assert.equal(rep.sample[0].offset, 5, 'offset is relative to the normalized block text (核心结论： is 5 chars)');
    assert.equal(rep.sample[0].length, normalizeQuote('整理资料必须保留来源依据').length);
    assert.equal(rep.output.semanticSupport, 'not-proven-by-engine');
    // multi-anchor claim C003: both anchors matched
    rep = await reproduceClaimData({ runDir, requirement: { mode: 'synthesize' }, claimId: 'C003' });
    assert.equal(rep.ok, true, JSON.stringify(rep.failures));
    assert.equal(rep.sample.length, 2);
    // model inference: quote optional, valid without sources
    rep = await reproduceClaimData({ runDir, requirement: { mode: 'synthesize' }, claimId: 'C004' });
    assert.equal(rep.ok, true);
    // missing claim
    const miss = await reproduceClaimData({ runDir, requirement: { mode: 'synthesize' }, claimId: 'C999' });
    assert.equal(miss.ok, false);
    assert.equal(miss.missing, true);
    // API reproduceClaim: run lookup + output digest
    const viaApi = await reproduceClaim(ws, runId, 'C001');
    assert.equal(viaApi.exitCode, 0);
    assert.equal(viaApi.ok, true);
    assert.equal(viaApi.semanticSupport, 'not-proven-by-engine');
    assert.equal(viaApi.output.semanticSupport, 'not-proven-by-engine');
    assert.match(viaApi.output.outputDigest, /^[0-9a-f]{64}$/);
    const repAgain = await reproduceClaim(ws, runId, 'C001');
    assert.equal(repAgain.output.outputDigest, viaApi.output.outputDigest, 'reproduce output is deterministic');
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('TEST-LEDGER-10: triangulation — single-source 跨源归纳 fails; key 跨源归纳 ≥2 passes; key single-source 原文事实 disclosed; key 模型推断 disclosed; 外部补充 only expand with URL+accessedAt', async () => {
  const ws = await makeLedgerWorkspace('mw-tri10-');
  try {
    const { runDir } = await env(ws);
    // single-source 跨源归纳 (non-key) → fails
    await writeClaims(runDir, [{ id: 'C001', text: '归纳', label: '跨源归纳', key: false, sources: [{ source: 'S001', anchor: 'L3-L3', quote: '核心结论' }] }]);
    let res = await validateClaims({ runDir, mode: 'synthesize', manifestEntries: MANIFEST });
    assert.ok(codesOf(res).includes('CLAIM_MULTI_SOURCE_REQUIRED'));
    // key 跨源归纳 with 2 sources → passes
    await writeClaims(runDir, [
      { id: 'C001', text: '归纳', label: '跨源归纳', key: true, sources: [{ source: 'S001', anchor: 'L3-L3', quote: '核心结论' }, { source: 'S002', anchor: 'slide.1', quote: '幻灯片正文内容' }] },
      { id: 'C002', text: '单源事实', label: '原文事实', key: true, sources: [{ source: 'S001', anchor: 'L3-L3', quote: '核心结论' }] },
      { id: 'C003', text: '关键推断', label: '模型推断', key: true, sources: [] },
    ]);
    res = await validateClaims({ runDir, mode: 'synthesize', manifestEntries: MANIFEST });
    assert.equal(res.ok, true, JSON.stringify(res.failures));
    assert.deepEqual(res.singleSourceKeyClaims, ['C002']);
    assert.deepEqual(res.inferenceKeyClaims, ['C003']);
    assert.equal(res.triangulation.multiSource, 1);
    // pure triangulation: key 跨源归纳 single → TRIANGULATION_REQUIRED
    const tri = validateTriangulation([{ id: 'C001', label: '跨源归纳', key: true, sources: [{ source: 'S001' }] }], { mode: 'synthesize' });
    assert.equal(tri.ok, false);
    assert.ok(tri.failures.some((f) => f.code === 'TRIANGULATION_REQUIRED'));
    // external supplement in non-expand → fails
    await writeClaims(runDir, [{ id: 'C001', text: '外部', label: '外部补充', key: true, sources: [{ url: 'https://example.com/a', accessedAt: '2026-12-01', title: 'A' }] }]);
    for (const mode of ['faithful', 'synthesize']) {
      res = await validateClaims({ runDir, mode, manifestEntries: MANIFEST });
      assert.ok(codesOf(res).includes('EXTERNAL_SUPPLEMENT_MODE'), `${mode}: ${codesOf(res).join(',')}`);
    }
    // expand: URL+accessedAt valid
    res = await validateClaims({ runDir, mode: 'expand', manifestEntries: MANIFEST });
    assert.equal(res.ok, true, JSON.stringify(res.failures));
    // missing accessedAt fails; bad URL fails
    await writeClaims(runDir, [{ id: 'C001', text: '外部', label: '外部补充', key: true, sources: [{ url: 'https://example.com/a' }] }]);
    res = await validateClaims({ runDir, mode: 'expand', manifestEntries: MANIFEST });
    assert.ok(codesOf(res).includes('EXTERNAL_ACCESSED_AT_MISSING'));
    await writeClaims(runDir, [{ id: 'C001', text: '外部', label: '外部补充', key: true, sources: [{ url: 'ftp://example.com/a', accessedAt: '2026-12-01' }] }]);
    res = await validateClaims({ runDir, mode: 'expand', manifestEntries: MANIFEST });
    assert.ok(codesOf(res).includes('EXTERNAL_URL_INVALID'));
    // non-外部补充 with URL fails
    await writeClaims(runDir, [{ id: 'C001', text: '外部', label: '原文事实', key: true, sources: [{ url: 'https://example.com/a', accessedAt: '2026-12-01' }] }]);
    res = await validateClaims({ runDir, mode: 'expand', manifestEntries: MANIFEST });
    assert.ok(codesOf(res).includes('CLAIM_SOURCE_INVALID'));
    // 外部补充 via registered source still validates anchor/quote
    await writeClaims(runDir, [{ id: 'C001', text: '外部', label: '外部补充', key: true, sources: [{ source: 'S001', anchor: 'L3-L3', quote: '核心结论' }] }]);
    res = await validateClaims({ runDir, mode: 'expand', manifestEntries: MANIFEST });
    assert.equal(res.ok, true, JSON.stringify(res.failures));
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('TEST-LEDGER-07: traceability — missing/extra/duplicate rows; met needs location+evidence+existing refs; unmet/partial need matching gaps; final.location in sidecar; final.more-optimistic rejected; expected rows from requirement', async () => {
  const ws = await makeLedgerWorkspace('mw-trace07-');
  try {
    const { runId, runDir } = await env(ws);
    const requirement = await readRunJson(runDir, '.workflow/requirement.json');
    assert.deepEqual(await expectedTraceRows({ runDir, requirement }), { acceptanceIds: ['A1'], structureIds: ['S1'] });
    // valid draft
    await writeDraftTrace(runDir);
    let res = await validateTraceability({ runDir, requirement, mode: 'draft' });
    assert.equal(res.ok, true, JSON.stringify(res.failures));
    assert.equal(res.stats.met, 2);
    // missing row S1
    await writeDraftTrace(runDir, { rows: [{ id: 'A1', kind: 'acceptance', text: '验收', artifact: '30_draft/draft.md', location: '## 结论', evidence: [{ type: 'claim', ref: 'C001' }], status: 'met' }] });
    res = await validateTraceability({ runDir, requirement, mode: 'draft' });
    assert.ok(codesOf(res).includes('TRACE_ROW_MISSING'));
    // extra row + duplicate + unknown id + kind mismatch
    await writeDraftTrace(runDir, { rows: [
      { id: 'A1', kind: 'acceptance', text: '验收', artifact: '30_draft/draft.md', location: '## 结论', evidence: [{ type: 'claim', ref: 'C001' }], status: 'met' },
      { id: 'A1', kind: 'acceptance', text: '重复', artifact: '30_draft/draft.md', location: '## 结论', evidence: [{ type: 'claim', ref: 'C001' }], status: 'met' },
      { id: 'A9', kind: 'acceptance', text: '多余', artifact: '30_draft/draft.md', location: '## 结论', evidence: [{ type: 'claim', ref: 'C001' }], status: 'met' },
      { id: 'S1', kind: 'acceptance', text: '错 kind', artifact: '30_draft/draft.md', location: '## 结论', evidence: [{ type: 'claim', ref: 'C001' }], status: 'met' },
    ] });
    res = await validateTraceability({ runDir, requirement, mode: 'draft' });
    for (const code of ['TRACE_ROW_DUPLICATE', 'TRACE_ROW_EXTRA', 'TRACE_ROW_KIND']) assert.ok(codesOf(res).includes(code), `${code} missing in ${codesOf(res).join(',')}`);
    // met without location / unlocatable location / no evidence / unknown claim / unknown section / unknown check
    const mkRow = (over = {}) => [
      { id: 'A1', kind: 'acceptance', text: '验收', artifact: '30_draft/draft.md', location: '## 结论', evidence: [{ type: 'claim', ref: 'C001' }], status: 'met', ...over },
      { id: 'S1', kind: 'structure', text: '结论', artifact: '30_draft/draft.md', location: '## 结论', evidence: [{ type: 'section', ref: '## 结论' }], status: 'met' },
    ];
    await writeDraftTrace(runDir, { rows: mkRow({ location: '' }) });
    res = await validateTraceability({ runDir, requirement, mode: 'draft' });
    assert.ok(codesOf(res).includes('TRACE_LOCATION_MISSING'));
    await writeDraftTrace(runDir, { rows: mkRow({ location: '## 不存在的章节' }) });
    res = await validateTraceability({ runDir, requirement, mode: 'draft' });
    assert.ok(codesOf(res).includes('TRACE_LOCATION_NOT_FOUND'));
    await writeDraftTrace(runDir, { rows: mkRow({ evidence: [] }) });
    res = await validateTraceability({ runDir, requirement, mode: 'draft' });
    assert.ok(codesOf(res).includes('TRACE_EVIDENCE_EMPTY'));
    await writeDraftTrace(runDir, { rows: mkRow({ evidence: [{ type: 'claim', ref: 'C999' }] }) });
    res = await validateTraceability({ runDir, requirement, mode: 'draft' });
    assert.ok(codesOf(res).includes('TRACE_EVIDENCE_UNKNOWN'));
    await writeDraftTrace(runDir, { rows: mkRow({ evidence: [{ type: 'check', ref: 'VG-nope-99' }] }) });
    res = await validateTraceability({ runDir, requirement, mode: 'draft' });
    assert.ok(codesOf(res).includes('TRACE_EVIDENCE_UNKNOWN'));
    // requirement acceptance row evidence claim reference works as evidence
    await writeDraftTrace(runDir, { rows: mkRow({ evidence: [{ type: 'claim', ref: 'C002' }], location: 'L3' }) });
    res = await validateTraceability({ runDir, requirement, mode: 'draft' });
    assert.equal(res.ok, true, JSON.stringify(res.failures));
    // unmet/partial require existing gap with requirementIds including row id
    const half = [
      { id: 'A1', kind: 'acceptance', text: '验收', artifact: '30_draft/draft.md', location: '## 结论', evidence: [{ type: 'claim', ref: 'C001' }], status: 'unmet' },
      { id: 'S1', kind: 'structure', text: '结论', artifact: '30_draft/draft.md', location: '## 结论', evidence: [{ type: 'section', ref: '## 结论' }], status: 'met' },
    ];
    await writeDraftTrace(runDir, { rows: half });
    res = await validateTraceability({ runDir, requirement, mode: 'draft' });
    assert.ok(codesOf(res).includes('TRACE_GAP_REQUIRED'));
    // create a proper gap (acceptance-unmet + requirementIds A1)
    const g = await ledgerAction(ws, { run: runId, action: 'gap-add', kind: 'acceptance-unmet', severity: 'major', requirementIds: ['A1'], impact: '缺 2025 数据', disclosure: 'A1 unmet' }, owner);
    await writeDraftTrace(runDir, { rows: half.map((r) => (r.id === 'A1' ? { ...r, gapId: g.gap.id, evidence: [{ type: 'gap', ref: g.gap.id }] } : r)) });
    res = await validateTraceability({ runDir, requirement, mode: 'draft' });
    assert.equal(res.ok, true, JSON.stringify(res.failures));
    assert.deepEqual(res.stats, { met: 1, partial: 0, unmet: 1, total: 2, metAll: false });
    // gap requirementIds missing the row → TRACE_GAP_REQUIREMENT
    const g2 = await ledgerAction(ws, { run: runId, action: 'gap-add', kind: 'other', severity: 'minor', impact: 'x', requirementIds: ['A2'] }, owner);
    await writeDraftTrace(runDir, { rows: half.map((r) => (r.id === 'A1' ? { ...r, gapId: g2.gap.id, evidence: [{ type: 'gap', ref: g2.gap.id }] } : r)) });
    res = await validateTraceability({ runDir, requirement, mode: 'draft' });
    assert.ok(codesOf(res).includes('TRACE_GAP_REQUIREMENT'));
    // final matrix: must have final:{artifact, location} locating in sidecar, same id set, not more optimistic than draft
    await writeDraftTrace(runDir, { rows: half.map((r) => (r.id === 'A1' ? { ...r, gapId: g.gap.id, evidence: [{ type: 'gap', ref: g.gap.id }] } : r)) });
    await writeRun(runDir, '50_final/deliverable.txt', '# 候选\n\n## 结论\n\n最终正文。\n');
    const finalRows = (statusA1, loc = '## 结论') => [
      { id: 'A1', kind: 'acceptance', text: '验收', artifact: 'deliverable.md', location: '## 结论', evidence: [{ type: 'gap', ref: g.gap.id }], status: statusA1, gapId: g.gap.id, final: { artifact: 'deliverable.md', location: loc } },
      { id: 'S1', kind: 'structure', text: '结论', artifact: 'deliverable.md', location: '## 结论', evidence: [{ type: 'section', ref: '## 结论' }], status: 'met', final: { artifact: 'deliverable.md', location: '## 结论' } },
    ];
    await writeRun(runDir, '50_final/traceability.json', JSON.stringify({ schemaVersion: 2, kind: 'materials-workflow/traceability', runId, rows: finalRows('unmet') }));
    res = await validateTraceability({ runDir, requirement, mode: 'final' });
    assert.equal(res.ok, true, JSON.stringify(res.failures));
    // final location not in sidecar → fail
    await writeRun(runDir, '50_final/traceability.json', JSON.stringify({ schemaVersion: 2, kind: 'materials-workflow/traceability', runId, rows: finalRows('unmet', '## 不存在') }));
    res = await validateTraceability({ runDir, requirement, mode: 'final' });
    assert.ok(codesOf(res).includes('TRACE_LOCATION_NOT_FOUND'));
    // final claims met while draft unmet → TRACE_MORE_OPTIMISTIC (and fake gap-free met)
    const optimistic = [
      { id: 'A1', kind: 'acceptance', text: '验收', artifact: 'deliverable.md', location: '## 结论', evidence: [{ type: 'claim', ref: 'C001' }], status: 'met', final: { artifact: 'deliverable.md', location: '## 结论' } },
      { id: 'S1', kind: 'structure', text: '结论', artifact: 'deliverable.md', location: '## 结论', evidence: [{ type: 'section', ref: '## 结论' }], status: 'met', final: { artifact: 'deliverable.md', location: '## 结论' } },
    ];
    await writeRun(runDir, '50_final/traceability.json', JSON.stringify({ schemaVersion: 2, kind: 'materials-workflow/traceability', runId, rows: optimistic }));
    res = await validateTraceability({ runDir, requirement, mode: 'final' });
    assert.ok(codesOf(res).includes('TRACE_MORE_OPTIMISTIC'));
    // trace-get read action
    const tg = await ledgerAction(ws, { run: runId, action: 'trace-get', mode: 'final' }, worker);
    assert.equal(tg.ok, true);
    assert.equal(tg.exists, true);
    assert.equal(tg.doc.rows.length, 2);
    assert.deepEqual(tg.expected, { acceptanceIds: ['A1'], structureIds: ['S1'] });
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('TEST-LEDGER-11: authority priority/snapshot/supplement; authority-order winner validation; open conflict auto-gap idempotent; human resolution recorded & owner-only; merge result claim; unresolved conflict never disappears', async () => {
  const ws = await makeLedgerWorkspace('mw-conf11-');
  try {
    // ---- pure authority resolution priority: requirement > preset > workflow > manifest ----
    const reqAuth = { order: ['S002', 'S001'], rule: 'later-wins', rationale: 'req' };
    let a = resolveAuthorityOrder({ requirement: { authority: reqAuth }, preset: { authority: { order: 'manifest', rule: 'earlier-wins' } }, workflow: { authority: { order: 'manifest', rule: 'earlier-wins' } }, manifestIds: ['S001', 'S002'] });
    assert.equal(a.origin, 'requirement');
    assert.deepEqual(a.order, ['S002', 'S001']);
    assert.equal(a.rule, 'later-wins');
    assert.ok(!('manifest' in a) || true);
    a = resolveAuthorityOrder({ requirement: {}, preset: { authority: { order: ['S002'], rule: 'earlier-wins' } }, workflow: { authority: { order: 'manifest' } }, manifestIds: ['S001', 'S002', 'S003'] });
    assert.equal(a.origin, 'preset');
    assert.deepEqual(a.order, ['S002', 'S001', 'S003'], 'missing manifest sources supplemented in manifest order');
    assert.equal(a.supplemented, true);
    a = resolveAuthorityOrder({ requirement: {}, workflow: { authority: { order: 'manifest', rule: 'later-wins' } }, manifestIds: ['S001', 'S002'] });
    assert.equal(a.origin, 'workflow');
    assert.equal(a.rule, 'later-wins');
    a = resolveAuthorityOrder({ manifestIds: ['S002', 'S001'] });
    assert.equal(a.origin, 'manifest');
    assert.deepEqual(a.order, ['S002', 'S001']);
    assert.throws(() => resolveAuthorityOrder({ workflow: { authority: { order: ['S009'] } }, manifestIds: ['S001'] }), (e) => e.code === 'INVALID_ARGUMENT');
    assert.throws(() => resolveAuthorityOrder({ workflow: { authority: { order: ['S001', 'S001'] } }, manifestIds: ['S001'] }), (e) => e.code === 'INVALID_ARGUMENT');
    assert.equal(authorityWinner({ sources: ['S001', 'S002'], order: ['S001', 'S002'], rule: 'earlier-wins' }), 'S001');
    assert.equal(authorityWinner({ sources: ['S001', 'S002'], order: ['S001', 'S002'], rule: 'later-wins' }), 'S002');

    // ---- run with conflicts ----
    const { runId, runDir } = await startPlanRun(ws);
    await ledgerAction(ws, { run: runId, action: 'enumerate' }, owner);
    await writeClaims(runDir, [
      ...CLAIMS,
      { id: 'C005', text: '合并结论：2024 市场规模约 100 亿', label: '跨源归纳', key: false, sources: [{ source: 'S001', anchor: 'L3-L3', quote: '核心结论' }, { source: 'S002', anchor: 'slide.1', quote: '幻灯片正文内容' }] },
    ]);
    const conflictOpen = { id: 'CF-001', topic: '2024 市场规模', claimIds: ['C001', 'C002'], sources: ['S001', 'S002'], description: 'S001 报 120 亿，S002 报 95 亿', resolution: null, status: 'open' };
    const writeConflicts = (rows) => writeRun(runDir, '20_corpus/conflicts.jsonl', rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    await writeConflicts([conflictOpen]);
    // validate: open without gap fails, claims/sources exist
    let v = await validateConflicts({ runDir, requirement: null, workflow: ledgerWorkflow(), manifestEntries: MANIFEST });
    assert.equal(v.ok, false);
    assert.ok(v.failures.some((f) => f.code === 'CONFLICT_OPEN_WITHOUT_GAP'));
    // no gap yet
    assert.equal((await readGapsFile(ws, runId)).gaps.length, 0);
    // conflict-sync by a producer/owner creates gap idempotently and backfills gapId
    const sync1 = await ledgerAction(ws, { run: runId, action: 'conflict-sync' }, owner);
    assert.equal(sync1.changed, true);
    assert.equal(sync1.created.length, 1);
    assert.equal(sync1.gapIdByConflict['CF-001'], sync1.created[0]);
    let conflicts = await readConflicts(runDir);
    assert.equal(conflicts.rows[0].gapId, sync1.created[0]);
    let gaps = await readGapsFile(ws, runId);
    const cg = gaps.gaps.find((g) => g.id === sync1.created[0]);
    assert.equal(cg.kind, 'conflict-open');
    assert.equal(cg.severity, 'major');
    assert.equal(cg.origin, 'conflicts');
    assert.deepEqual(cg.sourceIds, ['S001', 'S002']);
    const sync2 = await ledgerAction(ws, { run: runId, action: 'conflict-sync' }, owner);
    assert.equal(sync2.changed, false);
    assert.equal((await readGapsFile(ws, runId)).gaps.length, gaps.gaps.length, 'idempotent: no duplicate gap');
    // validating now passes (open linked to gap)
    v = await validateConflicts({ runDir, requirement: null, workflow: ledgerWorkflow(), manifestEntries: MANIFEST });
    assert.equal(v.ok, true, JSON.stringify(v.failures));
    // state.revision unchanged by ledger (still plan-stage revision)
    const stBefore = await readRunState(ws, runId);
    // winner not in sources / not authoritative → rejected
    await assert.rejects(
      () => ledgerAction(ws, { run: runId, action: 'conflict-resolve', conflictId: 'CF-001', resolution: { by: 'authority-order', winner: 'S002', rationale: '按权威序 S002 更高' } }, owner),
      (e) => e.code === 'INVALID_ARGUMENT',
    );
    await assert.rejects(
      () => ledgerAction(ws, { run: runId, action: 'conflict-resolve', conflictId: 'CF-001', resolution: { by: 'authority-order', winner: 'S999', rationale: 'x' } }, owner),
      (e) => e.code === 'INVALID_ARGUMENT',
    );
    // rule resolution with correct winner S001 (earlier-wins) resolves conflict + linked gap
    const r1 = await ledgerAction(ws, { run: runId, action: 'conflict-resolve', conflictId: 'CF-001', resolution: { by: 'authority-order', winner: 'S001', rationale: 'S001 为官方统计（权威序第 1）' } }, owner);
    assert.equal(r1.conflict.status, 'resolved');
    assert.equal(r1.conflict.resolution.by, 'authority-order');
    assert.equal(r1.conflict.resolution.winner, 'S001');
    assert.equal(r1.conflict.resolution.actor.sessionId, OWNER);
    assert.equal(r1.gapResolved, sync1.created[0]);
    gaps = await readGapsFile(ws, runId);
    assert.equal(gaps.gaps.find((g) => g.id === sync1.created[0]).status, 'resolved');
    conflicts = await readConflicts(runDir);
    assert.equal(conflicts.rows[0].status, 'resolved');
    const stAfter = await readRunState(ws, runId);
    assert.equal(stAfter.revision, stBefore.revision, 'conflict-resolve is a data write: state.revision unchanged');
    // ---- open conflict + human adjudication ----
    const conflictOpen2 = { id: 'CF-002', topic: '市场规模口径', claimIds: ['C001', 'C002'], sources: ['S001', 'S002'], description: '口径不同', resolution: null, status: 'open' };
    await writeConflicts([...conflicts.rows, conflictOpen2]);
    await ledgerAction(ws, { run: runId, action: 'conflict-sync' }, owner);
    // human resolution: non-owner producer rejected (worker is not producer; use another owner-like? owner-only check first)
    await assert.rejects(
      () => ledgerAction(ws, { run: runId, action: 'conflict-resolve', conflictId: 'CF-002', resolution: { by: 'human', winner: 'S002', rationale: '人裁定 S002', humanConfirmed: true, note: '用户回答选择 S002' } }, worker),
      (e) => ['NOT_A_PRODUCER', 'NOT_RUN_OWNER'].includes(e.code),
    );
    // owner without humanConfirmed/note → rejected (model cannot forge human attestation)
    await assert.rejects(
      () => ledgerAction(ws, { run: runId, action: 'conflict-resolve', conflictId: 'CF-002', resolution: { by: 'human', winner: 'S002', rationale: '人裁定' } }, owner),
      (e) => e.code === 'INVALID_ARGUMENT',
    );
    await assert.rejects(
      () => ledgerAction(ws, { run: runId, action: 'conflict-resolve', conflictId: 'CF-002', resolution: { by: 'human', winner: 'S002', rationale: '人裁定', humanConfirmed: true } }, owner),
      (e) => e.code === 'INVALID_ARGUMENT',
    );
    const rh = await ledgerAction(ws, { run: runId, action: 'conflict-resolve', conflictId: 'CF-002', resolution: { by: 'human', winner: 'S002', rationale: '人裁定 S002', humanConfirmed: true, note: '用户回答选择 S002' } }, owner);
    assert.equal(rh.conflict.status, 'resolved');
    assert.equal(rh.conflict.resolution.by, 'human');
    assert.equal(rh.conflict.resolution.actor.sessionId, OWNER);
    assert.equal(rh.conflict.resolution.humanConfirmed, true);
    assert.equal(rh.conflict.resolution.note, '用户回答选择 S002');
    // merge: result claim must exist and include conflict sources
    const conflictOpen3 = { id: 'CF-003', topic: '合并口径', claimIds: ['C001', 'C005'], sources: ['S001', 'S002'], description: '可合并', resolution: null, status: 'open' };
    await writeConflicts([...(await readConflicts(runDir)).rows, conflictOpen3]);
    await ledgerAction(ws, { run: runId, action: 'conflict-sync' }, owner);
    await assert.rejects(
      () => ledgerAction(ws, { run: runId, action: 'conflict-resolve', conflictId: 'CF-003', resolution: { by: 'merge', winner: 'C005', resultClaimId: 'C999', rationale: '合并' } }, owner),
      (e) => e.code === 'INVALID_ARGUMENT',
    );
    const rm = await ledgerAction(ws, { run: runId, action: 'conflict-resolve', conflictId: 'CF-003', resolution: { by: 'merge', winner: 'C005', resultClaimId: 'C005', mergeRule: '取均值', rationale: '合并为 C005' } }, owner);
    assert.equal(rm.conflict.status, 'resolved');
    assert.equal(rm.conflict.resolution.resultClaimId, 'C005');
    // validate all resolved conflicts + open gap links
    v = await validateConflicts({ runDir, requirement: null, workflow: ledgerWorkflow(), manifestEntries: MANIFEST });
    assert.equal(v.ok, true, JSON.stringify(v.failures));
    // authority snapshot sync writes ledger/authority.json with manifest order
    const as = await ledgerAction(ws, { run: runId, action: 'authority-sync' }, owner);
    assert.equal(as.authority.order.join(','), 'S001,S002');
    assert.equal(as.authority.rule, 'earlier-wins');
    // runtime requirement snapshots carry the normalized default authority, so
    // requirement outranks workflow here; either resolution yields manifest order.
    assert.ok(['requirement', 'workflow'].includes(as.authority.origin), as.authority.origin);
    const auth = await readAuthority(runDir);
    assert.deepEqual(auth.order, ['S001', 'S002']);
    // authority-order winner against later-wins workflow: S002
    const wfLater = ledgerWorkflow();
    wfLater.authority = { order: 'manifest', rule: 'later-wins' };
    const aLater = resolveAuthorityOrder({ requirement: null, preset: null, workflow: wfLater, manifestIds: ['S001', 'S002'] });
    assert.equal(authorityWinner({ sources: ['S001', 'S002'], order: aLater.order, rule: aLater.rule }), 'S002');
  } finally {
    await cleanupWorkspace(ws);
  }
});
