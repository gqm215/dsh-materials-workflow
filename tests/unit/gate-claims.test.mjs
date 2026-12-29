// Claim / conflict / traceability / coverage / extraction gate basics
// (spec §6.3.2, §6.4.1, §6.6.1, §3.7): structural violations fail closed with
// structured scope/evidence; valid fixtures pass.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { evaluateChecks } from '../../src/gates/evaluate.js';
import { hashFile } from '../../src/fsx.js';
import {
  makeWorkspace,
  cleanupWorkspace,
  startFake,
  readJson,
  fixedClock,
  fakePreset,
  fakeWorkflow,
  DRAFT_TEXT,
} from './helpers/runtime-fixtures.mjs';

const clock = fixedClock;

async function claimEnv() {
  const ws = await makeWorkspace('mw-claims-');
  await writeFile(path.join(ws, 'sources', 'lecture-2.md'), '# 第二讲\n\n另一个来源也讨论了核心结论。\n', 'utf8');
  const runId = 'claims-run-0001';
  await startFake(ws, { reqId: runId });
  const runDir = path.join(ws, '_dsh', 'runs', runId);
  const state = await readJson(path.join(runDir, '.workflow', 'state.json'));
  const requirement = await readJson(path.join(runDir, '.workflow', 'requirement.json'));
  await mkdir(path.join(runDir, '30_draft'), { recursive: true });
  await mkdir(path.join(runDir, '20_corpus'), { recursive: true });
  await mkdir(path.join(runDir, 'ledger'), { recursive: true });
  await mkdir(path.join(runDir, 'extraction', 'S001'), { recursive: true });
  await mkdir(path.join(runDir, 'extraction', 'S002'), { recursive: true });
  await writeFile(path.join(runDir, '30_draft', 'draft.md'), DRAFT_TEXT, 'utf8');
  await writeFile(path.join(runDir, 'extraction', 'S001', 'blocks.jsonl'), JSON.stringify({ anchor: 'p1', text: '核心结论：整理资料必须保留来源依据。' }) + '\n', 'utf8');
  await writeFile(path.join(runDir, 'extraction', 'S002', 'blocks.jsonl'), JSON.stringify({ anchor: 'p1', text: '另一个来源也讨论了核心结论。' }) + '\n', 'utf8');
  return { ws, runDir, state, requirement };
}

async function write(runDir, rel, content) {
  const abs = path.join(runDir, ...rel.split('/'));
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, content, 'utf8');
}

async function evalClaimStage(env, { checks, artifacts = [], workflow = fakeWorkflow(), stageId = 'claims', kind = 'work' }) {
  return evaluateChecks({
    workspace: env.ws,
    runDir: env.runDir,
    state: env.state,
    stage: { id: stageId, kind },
    stageDef: { id: stageId, kind, artifacts, checks },
    requirement: env.requirement,
    workflow,
    preset: fakePreset(),
    clock,
  });
}

const checkOf = (res, type) => res.results.find((r) => r.type === type);
const codes = (c) => (c?.failures ?? []).map((f) => f.code);

const claimsJsonl = (rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
const CLAIM_REL = '20_corpus/claims.jsonl';

test('claims-sources / triangulation: valid claims pass; duplicate ids, bad labels, unknown anchors, quote mismatch, single-source key induction and non-expand external supplements fail', async () => {
  const env = await claimEnv();
  try {
    const good = [
      { id: 'C001', text: '核心结论有来源依据', label: '原文事实', key: true, sources: [{ source: 'S001', anchor: 'p1', quote: '核心结论' }] },
      { id: 'C002', text: '两个来源相互印证', label: '跨源归纳', key: false, sources: [{ source: 'S001', anchor: 'p1', quote: '核心结论' }, { source: 'S002', anchor: 'p1', quote: '核心结论' }] },
    ];
    await write(env.runDir, CLAIM_REL, claimsJsonl(good));
    let res = await evalClaimStage(env, {
      artifacts: [CLAIM_REL],
      checks: [{ type: 'claims-sources', file: CLAIM_REL }, { type: 'triangulation', file: CLAIM_REL }],
    });
    let cs = checkOf(res, 'claims-sources');
    let tri = checkOf(res, 'triangulation');
    assert.equal(cs.ok, true, JSON.stringify(cs.failures));
    assert.equal(cs.scope.claims, 2);
    assert.equal(cs.scope.examinedSources, 2);
    assert.equal(cs.scope.blocksAvailable, 2);
    assert.equal(tri.ok, true, JSON.stringify(tri.failures));
    assert.deepEqual(tri.scope.singleSource, ['C001'], 'single-source key fact is allowed but disclosed');
    assert.equal(tri.scope.keyClaims, 1);
    assert.equal(tri.scope.multiSource, 0);

    // duplicate id + invalid label
    await write(env.runDir, CLAIM_REL, claimsJsonl([...good, { ...good[0], label: '不存在的标签' }]));
    res = await evalClaimStage(env, { artifacts: [CLAIM_REL], checks: [{ type: 'claims-sources', file: CLAIM_REL }] });
    cs = checkOf(res, 'claims-sources');
    assert.equal(cs.ok, false);
    assert.ok(codes(cs).includes('CLAIM_ID_DUPLICATE'));
    assert.ok(codes(cs).includes('CLAIM_LABEL_INVALID'));

    // unknown anchor (blocks exist) and quote mismatch
    await write(env.runDir, CLAIM_REL, claimsJsonl([{ id: 'C001', text: 'x', label: '原文事实', key: true, sources: [{ source: 'S001', anchor: 'p9' }] }]));
    res = await evalClaimStage(env, { artifacts: [CLAIM_REL], checks: [{ type: 'claims-sources', file: CLAIM_REL }] });
    cs = checkOf(res, 'claims-sources');
    assert.ok(codes(cs).includes('CLAIM_ANCHOR_UNKNOWN'), JSON.stringify(codes(cs)));
    await write(env.runDir, CLAIM_REL, claimsJsonl([{ id: 'C001', text: 'x', label: '原文事实', key: true, sources: [{ source: 'S001', anchor: 'p1', quote: '完全不存在的引文' }] }]));
    res = await evalClaimStage(env, { artifacts: [CLAIM_REL], checks: [{ type: 'claims-sources', file: CLAIM_REL }] });
    cs = checkOf(res, 'claims-sources');
    assert.ok(codes(cs).includes('CLAIM_QUOTE_MISMATCH'), JSON.stringify(codes(cs)));

    // 跨源归纳 with only one source: claims-sources fails; as a KEY claim triangulation also fails
    await write(env.runDir, CLAIM_REL, claimsJsonl([{ id: 'C001', text: 'x', label: '跨源归纳', key: true, sources: [{ source: 'S001', anchor: 'p1' }] }]));
    res = await evalClaimStage(env, {
      artifacts: [CLAIM_REL],
      checks: [{ type: 'claims-sources', file: CLAIM_REL }, { type: 'triangulation', file: CLAIM_REL }],
    });
    cs = checkOf(res, 'claims-sources');
    tri = checkOf(res, 'triangulation');
    assert.ok(codes(cs).includes('CLAIM_MULTI_SOURCE_REQUIRED'));
    assert.equal(tri.ok, false);
    assert.ok(codes(tri).includes('TRIANGULATION_REQUIRED'));
    assert.deepEqual(tri.scope.singleSource, []);

    // key 模型推断 is allowed and listed; 外部补充 outside expand mode fails
    await write(env.runDir, CLAIM_REL, claimsJsonl([
      { id: 'C001', text: '推断', label: '模型推断', key: true },
      { id: 'C002', text: '外部', label: '外部补充', key: false, sources: [{ url: 'https://example.com/x', accessedAt: '2026-12-30' }] },
    ]));
    res = await evalClaimStage(env, {
      artifacts: [CLAIM_REL],
      checks: [{ type: 'claims-sources', file: CLAIM_REL }, { type: 'triangulation', file: CLAIM_REL }],
    });
    cs = checkOf(res, 'claims-sources');
    tri = checkOf(res, 'triangulation');
    assert.equal(tri.ok, true, JSON.stringify(tri.failures));
    assert.deepEqual(tri.scope.inference, ['C001']);
    assert.ok(codes(cs).includes('EXTERNAL_SUPPLEMENT_MODE'), JSON.stringify(codes(cs)));

    // empty claims: claims-sources never passes on an empty set
    await write(env.runDir, CLAIM_REL, '');
    res = await evalClaimStage(env, { artifacts: [CLAIM_REL], checks: [{ type: 'claims-sources', file: CLAIM_REL }] });
    cs = checkOf(res, 'claims-sources');
    assert.equal(cs.ok, false);
    assert.ok(codes(cs).includes('CLAIMS_EMPTY'));
    // missing claims file
    res = await evalClaimStage(env, { artifacts: [CLAIM_REL], checks: [{ type: 'claims-sources', file: '20_corpus/nope.jsonl' }] });
    assert.equal(checkOf(res, 'claims-sources').ok, false);
  } finally {
    await cleanupWorkspace(env.ws);
  }
});

test('traceability-valid + conflicts-adjudicated: missing rows, unlocatable met, gap-less partial, unresolved conflicts and bad authority-order winners fail; valid fixtures pass', async () => {
  const env = await claimEnv();
  try {
    await write(env.runDir, CLAIM_REL, claimsJsonl([{ id: 'C001', text: '核心结论有来源依据', label: '原文事实', key: true, sources: [{ source: 'S001', anchor: 'p1' }] }]));
    const traceRel = '30_draft/traceability.json';
    const rows = [
      { id: 'A1', kind: 'acceptance', text: '验收项一', artifact: '30_draft/draft.md', location: '## 结论', evidence: [{ type: 'claim', ref: 'C001' }], status: 'met' },
      { id: 'S1', kind: 'structure', text: '结论', artifact: '30_draft/draft.md', location: '## 结论', evidence: [{ type: 'section', ref: '## 结论' }], status: 'met' },
    ];
    await write(env.runDir, traceRel, JSON.stringify({ schemaVersion: 2, kind: 'materials-workflow/traceability', rows }, null, 2) + '\n');
    let res = await evalClaimStage(env, { artifacts: [traceRel], checks: [{ type: 'traceability-valid', file: traceRel }] });
    let tr = checkOf(res, 'traceability-valid');
    assert.equal(tr.ok, true, JSON.stringify(tr.failures));
    assert.equal(tr.scope.rows, 2);
    assert.equal(tr.scope.met, 2);

    // missing required row
    await write(env.runDir, traceRel, JSON.stringify({ rows: [rows[0]] }));
    res = await evalClaimStage(env, { artifacts: [traceRel], checks: [{ type: 'traceability-valid', file: traceRel }] });
    tr = checkOf(res, 'traceability-valid');
    assert.ok(codes(tr).includes('TRACE_ROW_MISSING'), JSON.stringify(codes(tr)));
    // met row with unlocatable location
    await write(env.runDir, traceRel, JSON.stringify({ rows: [{ ...rows[0], location: '## 不存在的章节' }, rows[1]] }));
    res = await evalClaimStage(env, { artifacts: [traceRel], checks: [{ type: 'traceability-valid', file: traceRel }] });
    tr = checkOf(res, 'traceability-valid');
    assert.ok(codes(tr).includes('TRACE_LOCATION_NOT_FOUND'), JSON.stringify(codes(tr)));
    // partial row without gap
    await write(env.runDir, traceRel, JSON.stringify({ rows: [{ ...rows[0], status: 'partial' }, rows[1]] }));
    res = await evalClaimStage(env, { artifacts: [traceRel], checks: [{ type: 'traceability-valid', file: traceRel }] });
    tr = checkOf(res, 'traceability-valid');
    assert.ok(codes(tr).includes('TRACE_GAP_REQUIRED'), JSON.stringify(codes(tr)));
    // unknown claim evidence
    await write(env.runDir, traceRel, JSON.stringify({ rows: [{ ...rows[0], evidence: [{ type: 'claim', ref: 'C999' }] }, rows[1]] }));
    res = await evalClaimStage(env, { artifacts: [traceRel], checks: [{ type: 'traceability-valid', file: traceRel }] });
    tr = checkOf(res, 'traceability-valid');
    assert.ok(codes(tr).includes('TRACE_EVIDENCE_UNKNOWN'), JSON.stringify(codes(tr)));
    // partial with an existing gap passes
    await write(env.runDir, 'ledger/gaps.json', JSON.stringify({ gaps: [{ id: 'G-0001', severity: 'major', status: 'open' }] }));
    await write(env.runDir, traceRel, JSON.stringify({ rows: [{ ...rows[0], status: 'partial', gapId: 'G-0001', evidence: [{ type: 'gap', ref: 'G-0001' }] }, rows[1]] }));
    res = await evalClaimStage(env, { artifacts: [traceRel], checks: [{ type: 'traceability-valid', file: traceRel }] });
    tr = checkOf(res, 'traceability-valid');
    assert.equal(tr.ok, true, JSON.stringify(tr.failures));
    assert.equal(tr.scope.partial, 1);

    // --- conflicts-adjudicated ---
    const confRel = '20_corpus/conflicts.jsonl';
    await write(env.runDir, confRel, claimsJsonl([{ id: 'CF1', claimIds: ['C001'], status: 'open', gapId: 'G-0001' }]));
    res = await evalClaimStage(env, { artifacts: [confRel], checks: [{ type: 'conflicts-adjudicated', file: confRel }] });
    let cf = checkOf(res, 'conflicts-adjudicated');
    assert.equal(cf.ok, true, JSON.stringify(cf.failures));
    assert.equal(cf.scope.open, 1);
    // open without a real gap
    await write(env.runDir, confRel, claimsJsonl([{ id: 'CF1', claimIds: ['C001'], status: 'open', gapId: 'G-9999' }]));
    res = await evalClaimStage(env, { artifacts: [confRel], checks: [{ type: 'conflicts-adjudicated', file: confRel }] });
    cf = checkOf(res, 'conflicts-adjudicated');
    assert.ok(codes(cf).includes('CONFLICT_OPEN_WITHOUT_GAP'), JSON.stringify(codes(cf)));
    // resolved without a complete resolution
    await write(env.runDir, confRel, claimsJsonl([{ id: 'CF1', claimIds: ['C001'], status: 'resolved', resolution: { by: 'rule' } }]));
    res = await evalClaimStage(env, { artifacts: [confRel], checks: [{ type: 'conflicts-adjudicated', file: confRel }] });
    cf = checkOf(res, 'conflicts-adjudicated');
    assert.ok(codes(cf).includes('CONFLICT_RATIONALE_MISSING'), JSON.stringify(codes(cf)));
    assert.ok(codes(cf).includes('CONFLICT_WINNER_MISSING'));
    // authority-order winner must exist in the authority order (requirement.authority)
    await write(env.runDir, 'ledger/authority.json', JSON.stringify({ order: ['S001', 'S002'], rule: 'earlier-wins', origin: 'requirement' }));
    await write(env.runDir, confRel, claimsJsonl([{ id: 'CF1', claimIds: ['C001'], status: 'resolved', resolution: { by: 'authority-order', rationale: '按权威序', winner: 'S001' } }]));
    res = await evalClaimStage(env, { artifacts: [confRel], checks: [{ type: 'conflicts-adjudicated', file: confRel }] });
    assert.equal(checkOf(res, 'conflicts-adjudicated').ok, true);
    await write(env.runDir, confRel, claimsJsonl([{ id: 'CF1', claimIds: ['C001'], status: 'resolved', resolution: { by: 'authority-order', rationale: '按权威序', winner: 'S009' } }]));
    res = await evalClaimStage(env, { artifacts: [confRel], checks: [{ type: 'conflicts-adjudicated', file: confRel }] });
    cf = checkOf(res, 'conflicts-adjudicated');
    assert.ok(codes(cf).includes('CONFLICT_WINNER_NOT_IN_ORDER'), JSON.stringify(codes(cf)));
    // 0 conflicts only passes with explicit allowEmpty + emptyReason; otherwise fails
    await write(env.runDir, confRel, '');
    res = await evalClaimStage(env, { artifacts: [confRel], checks: [{ type: 'conflicts-adjudicated', file: confRel }] });
    cf = checkOf(res, 'conflicts-adjudicated');
    assert.equal(cf.ok, false);
    assert.ok(codes(cf).includes('CONFLICTS_EMPTY'));
    res = await evalClaimStage(env, { artifacts: [confRel], checks: [{ type: 'conflicts-adjudicated', file: confRel, allowEmpty: true }] });
    cf = checkOf(res, 'conflicts-adjudicated');
    assert.equal(cf.ok, true);
    assert.equal(cf.scope.examined, 0);
    assert.ok(cf.scope.emptyReason);
    // authority-valid: snapshot order/rule/origin
    res = await evalClaimStage(env, { artifacts: [traceRel], checks: [{ type: 'authority-valid' }] });
    const av = checkOf(res, 'authority-valid');
    assert.equal(av.ok, true, JSON.stringify(av.failures));
    assert.deepEqual(av.scope.order, ['S001', 'S002']);
    assert.equal(av.scope.rule, 'earlier-wins');
    await write(env.runDir, 'ledger/authority.json', JSON.stringify({ order: ['S999'], rule: 'bogus', origin: 'alien' }));
    res = await evalClaimStage(env, { artifacts: [traceRel], checks: [{ type: 'authority-valid' }] });
    assert.equal(checkOf(res, 'authority-valid').ok, false);
  } finally {
    await cleanupWorkspace(env.ws);
  }
});

test('coverage-complete / extraction-complete / extraction-integrity: pending, failed-without-gap, allowGaps=false and stats mismatch fail; complete ledgers and hash-consistent extraction index pass', async () => {
  const env = await claimEnv();
  try {
    const wf = fakeWorkflow();
    wf.units = [{ type: 'file', idPrefix: 'SRC', key: 'file', enumerator: 'manifest-files', required: true }];
    wf.ledger = { coverage: { allowGaps: true, allowExcluded: true, exclusionReasons: ['duplicate', 'out-of-scope', 'obsolete', 'unreadable', 'user-excluded', 'unit-vanished'] } };
    await write(env.runDir, '30_draft/draft.md', DRAFT_TEXT);
    await write(env.runDir, 'ledger/gaps.json', JSON.stringify({ gaps: [{ id: 'G-0001', severity: 'major', status: 'open' }] }));
    const cov = (units, stats, cfg = wf) => evalClaimStage(env, { artifacts: ['30_draft/draft.md'], checks: [{ type: 'coverage-complete' }], workflow: cfg });
    // valid: one cited, one failed with gap, allowGaps default true
    await write(env.runDir, 'ledger/coverage.json', JSON.stringify({
      schemaVersion: 2, kind: 'materials-workflow/coverage', runId: 'claims-run-0001', revision: 3,
      units: [
        { unitId: 'SRC-001', type: 'file', state: 'cited', refs: [{ claimId: 'C001' }, { artifact: '30_draft/draft.md', location: '## 结论' }], gapId: null },
        { unitId: 'SRC-002', type: 'file', state: 'failed', refs: [], gapId: 'G-0001' },
      ],
      stats: { total: 2, covered: 1, pending: 0, used: 0, cited: 1, uncertain: 0, failed: 1, excluded: 0 },
    }));
    let res = await cov([], {});
    let c = checkOf(res, 'coverage-complete');
    assert.equal(c.ok, true, JSON.stringify(c.failures));
    assert.equal(c.scope.examined, 2);
    assert.equal(c.scope.covered, 1);
    assert.equal(c.scope.total, 2);
    assert.equal(c.scope.unitTypes.file.failed, 1);
    assert.equal(c.scope.unitTypes.file.used + c.scope.unitTypes.file.cited, 1);

    // pending unit fails
    await write(env.runDir, 'ledger/coverage.json', JSON.stringify({ units: [{ unitId: 'SRC-001', type: 'file', state: 'pending' }], stats: { total: 1, covered: 0 } }));
    res = await cov([], {});
    c = checkOf(res, 'coverage-complete');
    assert.ok(codes(c).includes('UNIT_PENDING'), JSON.stringify(codes(c)));
    // failed without gap fails; required type fully failed fails
    await write(env.runDir, 'ledger/coverage.json', JSON.stringify({ units: [{ unitId: 'SRC-002', type: 'file', state: 'failed', refs: [] }], stats: { total: 1, covered: 0 } }));
    res = await cov([], {});
    c = checkOf(res, 'coverage-complete');
    assert.ok(codes(c).includes('UNIT_FAILED_NO_GAP'));
    assert.ok(codes(c).includes('UNIT_TYPE_REQUIRED_UNCOVERED'));
    // allowGaps=false rejects failed/uncertain
    const strict = structuredClone(wf);
    strict.ledger.coverage.allowGaps = false;
    await write(env.runDir, 'ledger/coverage.json', JSON.stringify({
      units: [
        { unitId: 'SRC-001', type: 'file', state: 'used', refs: [{ claimId: 'C001' }] },
        { unitId: 'SRC-002', type: 'file', state: 'failed', refs: [], gapId: 'G-0001' },
      ],
      stats: { total: 2, covered: 1 },
    }));
    res = await cov([], {}, strict);
    c = checkOf(res, 'coverage-complete');
    assert.ok(codes(c).includes('GAPS_NOT_ALLOWED'), JSON.stringify(codes(c)));
    // stats.covered mismatch is detected against engine recomputation
    await write(env.runDir, 'ledger/coverage.json', JSON.stringify({ units: [{ unitId: 'SRC-001', type: 'file', state: 'used', refs: [{ claimId: 'C001' }] }], stats: { total: 1, covered: 7 } }));
    res = await cov([], {});
    c = checkOf(res, 'coverage-complete');
    assert.ok(codes(c).includes('COVERAGE_STATS_MISMATCH'), JSON.stringify(codes(c)));
    // empty coverage fails
    await write(env.runDir, 'ledger/coverage.json', JSON.stringify({ units: [], stats: { total: 0, covered: 0 } }));
    res = await cov([], {});
    c = checkOf(res, 'coverage-complete');
    assert.equal(c.ok, false);
    assert.ok(codes(c).includes('COVERAGE_EMPTY'));

    // --- extraction-complete / extraction-integrity ---
    const blocksFile = path.join(env.runDir, 'extraction', 'S001', 'blocks.jsonl');
    const blocksSha = await hashFile(blocksFile);
    const idxRows = [
      { sourceId: 'S001', status: 'ok', extractor: 'builtin-md', files: [{ path: 'extraction/S001/blocks.jsonl', sha256: blocksSha }] },
      { sourceId: 'S002', status: 'ok', extractor: 'builtin-md', files: [{ path: 'extraction/S002/blocks.jsonl', sha256: await hashFile(path.join(env.runDir, 'extraction', 'S002', 'blocks.jsonl')) }] },
    ];
    const indexRel = 'extraction/index.jsonl';
    await write(env.runDir, indexRel, claimsJsonl(idxRows));
    res = await evalClaimStage(env, { artifacts: ['30_draft/draft.md'], checks: [{ type: 'extraction-complete' }, { type: 'extraction-integrity' }] });
    let ec = checkOf(res, 'extraction-complete');
    let ei = checkOf(res, 'extraction-integrity');
    assert.equal(ec.ok, true, JSON.stringify(ec.failures));
    assert.equal(ec.scope.sources, 2);
    assert.equal(ec.scope.missing, 0);
    assert.equal(ei.ok, true, JSON.stringify(ei.failures));
    assert.equal(ei.scope.files, 2);
    // missing extraction registration
    await write(env.runDir, indexRel, claimsJsonl([idxRows[0]]));
    res = await evalClaimStage(env, { artifacts: ['30_draft/draft.md'], checks: [{ type: 'extraction-complete' }] });
    ec = checkOf(res, 'extraction-complete');
    assert.equal(ec.ok, false);
    assert.equal(ec.scope.missing, 1);
    assert.ok(codes(ec).includes('EXTRACTION_MISSING'));
    // tampered extraction artefact caught by hash registration
    await write(env.runDir, indexRel, claimsJsonl(idxRows));
    await writeFile(blocksFile, '{"anchor":"p1","text":"篡改后的块"}\n', 'utf8');
    res = await evalClaimStage(env, { artifacts: ['30_draft/draft.md'], checks: [{ type: 'extraction-integrity' }] });
    ei = checkOf(res, 'extraction-integrity');
    assert.equal(ei.ok, false);
    assert.ok(codes(ei).includes('EXTRACTION_TAMPERED'), JSON.stringify(codes(ei)));
    assert.equal(ei.scope.mismatched, 1);
  } finally {
    await cleanupWorkspace(env.ws);
  }
});
