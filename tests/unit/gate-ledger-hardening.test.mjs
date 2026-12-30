// BL-9 adversarial tests for the domain gates (claims/coverage/traceability/
// conflicts/authority). Each previously fail-open input from the runtime
// review must now fail closed with the strong validator code; valid fixtures
// (and legitimate disclosures) must keep passing.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { evaluateChecks } from '../../src/gates/evaluate.js';
import { extractToRun } from '../../src/extract/index.js';
import { parseManifest } from '../../src/run/sources.js';
import { computeKeyClaimIds } from '../../src/run/key-claims.js';
import {
  makeWorkspace,
  cleanupWorkspace,
  startFake,
  readJson,
  fixedClock,
  FIXED_TIME,
  fakePreset,
  fakeWorkflow,
  DRAFT_TEXT,
} from './helpers/runtime-fixtures.mjs';

const clock = fixedClock;
const CLAIM_REL = '20_corpus/claims.jsonl';
const CONFLICT_REL = '20_corpus/conflicts.jsonl';
const TRACE_REL = '30_draft/traceability.json';
const FINAL_TRACE_REL = '50_final/traceability.json';
const claimsJsonl = (rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';

const C001 = { id: 'C001', text: '核心结论有来源依据', label: '原文事实', key: true, sources: [{ source: 'S001', anchor: 'L3-L3', quote: '核心结论' }] };
const C002 = { id: 'C002', text: '第二来源同样讨论核心结论', label: '原文事实', key: false, sources: [{ source: 'S002', anchor: 'L3-L3', quote: '核心结论' }] };
const C003 = {
  id: 'C003', text: '两个来源共同支持核心结论', label: '跨源归纳', key: false,
  sources: [
    { source: 'S001', anchor: 'L3-L3', quote: '核心结论' },
    { source: 'S002', anchor: 'L3-L3', quote: '核心结论' },
  ],
};
const DEFAULT_CLAIMS = [C001, C002, C003];

async function ledgerEnv() {
  const ws = await makeWorkspace('mw-ledger-hard-');
  await writeFile(path.join(ws, 'sources', 'lecture-2.md'), '# 第二讲\n\n另一个来源也讨论了核心结论。\n', 'utf8');
  const runId = 'ledger-hard-0001';
  await startFake(ws, { reqId: runId });
  const runDir = path.join(ws, '_dsh', 'runs', runId);
  const state = await readJson(path.join(runDir, '.workflow', 'state.json'));
  const requirement = await readJson(path.join(runDir, '.workflow', 'requirement.json'));
  await mkdir(path.join(runDir, '30_draft'), { recursive: true });
  await mkdir(path.join(runDir, '20_corpus'), { recursive: true });
  await mkdir(path.join(runDir, 'ledger'), { recursive: true });
  await writeFile(path.join(runDir, '30_draft', 'draft.md'), DRAFT_TEXT, 'utf8');
  const manifestEntries = parseManifest(await readFile(path.join(runDir, '00_intake', 'manifest.jsonl'), 'utf8'));
  for (const entry of manifestEntries) {
    const bytes = await readFile(path.join(ws, ...entry.path.split('/')));
    const extracted = await extractToRun({
      runDir,
      source: { sourceId: entry.id, path: entry.path, sha256: entry.sha256, bytes: entry.bytes, kind: entry.kind },
      bytes,
      extractedAt: FIXED_TIME,
      now: FIXED_TIME,
    });
    assert.equal(extracted.registered, true);
  }
  await write(runDir, CLAIM_REL, claimsJsonl(DEFAULT_CLAIMS));
  return { ws, runDir, state, requirement };
}

async function write(runDir, rel, content) {
  const abs = path.join(runDir, ...rel.split('/'));
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, content, 'utf8');
}

async function evalStage(env, { checks, artifacts = [], workflow = fakeWorkflow(), stageId = 'hardening', kind = 'work', requirement = undefined }) {
  return evaluateChecks({
    workspace: env.ws,
    runDir: env.runDir,
    state: env.state,
    stage: { id: stageId, kind },
    stageDef: { id: stageId, kind, artifacts, checks },
    requirement: requirement ?? env.requirement,
    workflow,
    preset: fakePreset(),
    clock,
  });
}

const checkOf = (res, type) => res.results.find((r) => r.type === type);
const codes = (c) => (c?.failures ?? []).map((f) => f.code);

/* ========================================================================== */
/* claims anchors / quotes / key-claim upgrade                                 */
/* ========================================================================== */

test('claims hardening: missing extraction blocks no longer skip anchor checks; bogus anchor, missing quote and quote mismatch all fail', async () => {
  const env = await ledgerEnv();
  try {
    const blocksAbs = path.join(env.runDir, 'extraction', 'S001', 'blocks.jsonl');
    const blocksOriginal = await readFile(blocksAbs, 'utf8');
    const bogus = [{ id: 'C001', text: 't', label: '原文事实', key: true, sources: [{ source: 'S001', anchor: 'bogus-anchor', quote: '核心结论' }] }];

    // (a) extraction blocks missing: old gate skipped anchor/quote validation → passed.
    // Strong validator treats an unresolvable anchor as CLAIM_ANCHOR_UNKNOWN.
    await write(env.runDir, CLAIM_REL, claimsJsonl(bogus));
    await rm(blocksAbs, { force: true });
    let res = await evalStage(env, { artifacts: [CLAIM_REL], checks: [{ type: 'claims-sources', file: CLAIM_REL }] });
    let cs = checkOf(res, 'claims-sources');
    assert.equal(cs.ok, false, 'missing extraction blocks must not skip anchor validation');
    assert.ok(codes(cs).includes('CLAIM_ANCHOR_UNKNOWN'), JSON.stringify(codes(cs)));

    // (b) blocks present + bogus anchor → CLAIM_ANCHOR_UNKNOWN
    await writeFile(blocksAbs, blocksOriginal, 'utf8');
    res = await evalStage(env, { artifacts: [CLAIM_REL], checks: [{ type: 'claims-sources', file: CLAIM_REL }] });
    cs = checkOf(res, 'claims-sources');
    assert.equal(cs.ok, false);
    assert.ok(codes(cs).includes('CLAIM_ANCHOR_UNKNOWN'), JSON.stringify(codes(cs)));

    // (c) missing quote for 原文事实: old gate passed when no quote was supplied.
    await write(env.runDir, CLAIM_REL, claimsJsonl([
      { id: 'C001', text: 't', label: '原文事实', key: true, sources: [{ source: 'S001', anchor: 'L3-L3' }] },
    ]));
    res = await evalStage(env, { artifacts: [CLAIM_REL], checks: [{ type: 'claims-sources', file: CLAIM_REL }] });
    cs = checkOf(res, 'claims-sources');
    assert.equal(cs.ok, false);
    assert.ok(codes(cs).includes('CLAIM_QUOTE_MISSING'), JSON.stringify(codes(cs)));

    // (d) quote not present in the anchored block → CLAIM_QUOTE_MISMATCH
    await write(env.runDir, CLAIM_REL, claimsJsonl([
      { id: 'C001', text: 't', label: '原文事实', key: true, sources: [{ source: 'S001', anchor: 'L3-L3', quote: '这句话不在块里' }] },
    ]));
    res = await evalStage(env, { artifacts: [CLAIM_REL], checks: [{ type: 'claims-sources', file: CLAIM_REL }] });
    cs = checkOf(res, 'claims-sources');
    assert.equal(cs.ok, false);
    assert.ok(codes(cs).includes('CLAIM_QUOTE_MISMATCH'), JSON.stringify(codes(cs)));

    // (e) wrong-kind anchor (S002 is a md source; pptx-style slide anchor does not exist)
    await write(env.runDir, CLAIM_REL, claimsJsonl([
      { id: 'C001', text: 't', label: '原文事实', key: true, sources: [{ source: 'S002', anchor: 'slide.1', quote: '核心结论' }] },
    ]));
    res = await evalStage(env, { artifacts: [CLAIM_REL], checks: [{ type: 'claims-sources', file: CLAIM_REL }] });
    cs = checkOf(res, 'claims-sources');
    assert.equal(cs.ok, false);
    assert.ok(codes(cs).includes('CLAIM_ANCHOR_UNKNOWN'), JSON.stringify(codes(cs)));
  } finally {
    await cleanupWorkspace(env.ws);
  }
});

test('claims hardening: a key:false claim referenced only by acceptance evidence becomes a key claim (shared key-claim口径); no key claims still fails NO_KEY_CLAIMS', async () => {
  const env = await ledgerEnv();
  try {
    // No key:true claims at all; C002 is referenced only by the S1 structure row.
    const nonKey = [
      { ...C001, key: false },
      { ...C002, key: false },
    ];
    await write(env.runDir, CLAIM_REL, claimsJsonl(nonKey));
    // Without any acceptance reference there are no key claims: fail closed.
    let res = await evalStage(env, { artifacts: [CLAIM_REL], checks: [{ type: 'triangulation', file: CLAIM_REL }] });
    let tri = checkOf(res, 'triangulation');
    assert.equal(tri.ok, false);
    assert.ok(codes(tri).includes('NO_KEY_CLAIMS'), JSON.stringify(codes(tri)));
    assert.equal(tri.scope.examined, 0);

    // Acceptance row A1 references C001 (key:false); structure row S1 references C002.
    const traceRows = [
      { id: 'A1', kind: 'acceptance', text: '验收项一', artifact: '30_draft/draft.md', location: '## 结论', evidence: [{ type: 'claim', ref: 'C001' }], status: 'met' },
      { id: 'S1', kind: 'structure', text: '结论', artifact: '30_draft/draft.md', location: '## 结论', evidence: [{ type: 'claim', ref: 'C002' }], status: 'met' },
    ];
    await write(env.runDir, TRACE_REL, JSON.stringify({ schemaVersion: 2, kind: 'materials-workflow/traceability', rows: traceRows }, null, 2) + '\n');

    // Shared key-claim helper includes the acceptance-referenced claim but not
    // the structure-only claim.
    assert.deepEqual(await computeKeyClaimIds({ runDir: env.runDir }), ['C001']);

    res = await evalStage(env, {
      artifacts: [CLAIM_REL],
      checks: [{ type: 'claims-sources', file: CLAIM_REL }, { type: 'triangulation', file: CLAIM_REL }],
    });
    const cs = checkOf(res, 'claims-sources');
    tri = checkOf(res, 'triangulation');
    assert.equal(cs.ok, true, JSON.stringify(cs.failures));
    assert.equal(cs.scope.keyClaims, 1, 'claims-sources scope counts acceptance-upgraded key claims');
    assert.equal(tri.ok, true, JSON.stringify(tri.failures));
    assert.equal(tri.scope.keyClaims, 1);
    assert.equal(tri.scope.examined, 1);
    assert.deepEqual(tri.scope.singleSource, ['C001'], 'single-source key fact is disclosed, not rejected');
  } finally {
    await cleanupWorkspace(env.ws);
  }
});

/* ========================================================================== */
/* coverage refs / gap semantics                                               */
/* ========================================================================== */

test('coverage hardening: unknown claim refs, missing artifacts, unlocatable locations and minor/resolved gaps on failed units fail; excluded+accepted-gap ledger passes', async () => {
  const env = await ledgerEnv();
  try {
    const wf = fakeWorkflow();
    wf.units = [{ type: 'file', idPrefix: 'SRC', key: 'file', enumerator: 'manifest-files', required: true }];
    wf.ledger = { coverage: { allowGaps: true, allowExcluded: true } };
    const gapAccepted = { id: 'G-0001', kind: 'unit-failed', severity: 'major', status: 'accepted', unitIds: ['SRC-003'], sourceIds: ['S001'] };
    const baseUnits = () => ([
      { unitId: 'SRC-001', type: 'file', state: 'used', refs: [{ claimId: 'C001' }] },
      { unitId: 'SRC-002', type: 'file', state: 'cited', refs: [{ claimId: 'C001' }, { artifact: '30_draft/draft.md', location: '## 结论' }] },
      { unitId: 'SRC-003', type: 'file', state: 'failed', refs: [], gapId: 'G-0001' },
      { unitId: 'SRC-004', type: 'file', state: 'excluded', refs: [], reason: 'duplicate', authority: 'rule' },
    ]);
    const stats = { total: 4, pending: 0, used: 1, cited: 1, uncertain: 0, failed: 1, excluded: 1, covered: 2 };
    const runCov = async (units, gaps = [gapAccepted], cfg = wf) => {
      await write(env.runDir, 'ledger/coverage.json', JSON.stringify({ schemaVersion: 2, kind: 'materials-workflow/coverage', runId: 'ledger-hard-0001', revision: 5, units, stats }));
      await write(env.runDir, 'ledger/gaps.json', JSON.stringify({ gaps }));
      return evalStage(env, { artifacts: ['30_draft/draft.md'], checks: [{ type: 'coverage-complete' }], workflow: cfg });
    };

    // (0) valid ledger: cited + used refs valid; failed unit → accepted major gap;
    // excluded unit (duplicate/rule) is legitimate and not counted as covered.
    let res = await runCov(baseUnits());
    let c = checkOf(res, 'coverage-complete');
    assert.equal(c.ok, true, JSON.stringify(c.failures));
    assert.equal(c.scope.examined, 4);
    assert.equal(c.scope.covered, 2);
    assert.equal(c.scope.total, 4);
    assert.equal(c.scope.unitTypes.file.failed, 1);
    assert.equal(c.scope.unitTypes.file.excluded, 1);
    assert.equal(c.scope.refsChecked, 3);

    // (1) used ref to a nonexistent claim → fail (old gate only checked refs non-empty)
    let units = baseUnits();
    units[0].refs = [{ claimId: 'C999-DOES-NOT-EXIST' }];
    res = await runCov(units);
    c = checkOf(res, 'coverage-complete');
    assert.equal(c.ok, false);
    assert.ok(codes(c).includes('COVERAGE_REF_CLAIM_UNKNOWN'), JSON.stringify(codes(c)));

    // (2) cited ref to a nonexistent artifact → fail
    units = baseUnits();
    units[1].refs = [{ claimId: 'C001' }, { artifact: 'no/such/file.md', location: '## nope' }];
    res = await runCov(units);
    c = checkOf(res, 'coverage-complete');
    assert.equal(c.ok, false);
    assert.ok(codes(c).includes('COVERAGE_REF_ARTIFACT_MISSING'), JSON.stringify(codes(c)));

    // (3) existing artifact but location not locatable → fail
    units = baseUnits();
    units[1].refs = [{ claimId: 'C001' }, { artifact: '30_draft/draft.md', location: '## 不存在的章节' }];
    res = await runCov(units);
    c = checkOf(res, 'coverage-complete');
    assert.equal(c.ok, false);
    assert.ok(codes(c).includes('COVERAGE_REF_LOCATION_NOT_FOUND'), JSON.stringify(codes(c)));

    // (4) artifact ref without any location → fail (artifact alone is not a valid ref)
    units = baseUnits();
    units[0].refs = [{ artifact: '30_draft/draft.md' }];
    res = await runCov(units);
    c = checkOf(res, 'coverage-complete');
    assert.equal(c.ok, false);
    assert.ok(codes(c).includes('COVERAGE_REF_LOCATION_MISSING'), JSON.stringify(codes(c)));

    // (5) failed unit linked to a minor+resolved gap → fail: resolved gap cannot
    // stand in for an unresolved failed unit, and a minor gap understates it.
    res = await runCov(baseUnits(), [{ id: 'G-0001', kind: 'unit-failed', severity: 'minor', status: 'resolved', unitIds: ['SRC-003'] }]);
    c = checkOf(res, 'coverage-complete');
    assert.equal(c.ok, false);
    assert.ok(codes(c).includes('UNIT_UNRESOLVED_GAP'), JSON.stringify(codes(c)));
    assert.ok(codes(c).includes('UNIT_GAP_SEVERITY'), JSON.stringify(codes(c)));

    // (6) minor open gap is still insufficient for a failed unit
    res = await runCov(baseUnits(), [{ id: 'G-0001', kind: 'unit-failed', severity: 'minor', status: 'open', unitIds: ['SRC-003'] }]);
    c = checkOf(res, 'coverage-complete');
    assert.equal(c.ok, false);
    assert.ok(codes(c).includes('UNIT_GAP_SEVERITY'), JSON.stringify(codes(c)));

    // (7) excluded unit with a non-whitelisted reason / wrong authority → fail
    units = baseUnits();
    units[3] = { unitId: 'SRC-004', type: 'file', state: 'excluded', refs: [], reason: 'because', authority: 'rule' };
    res = await runCov(units);
    c = checkOf(res, 'coverage-complete');
    assert.equal(c.ok, false);
    assert.ok(codes(c).includes('UNIT_EXCLUDED_REASON'), JSON.stringify(codes(c)));
    units = baseUnits();
    units[3] = { unitId: 'SRC-004', type: 'file', state: 'excluded', refs: [], reason: 'user-excluded', authority: 'rule' };
    res = await runCov(units);
    c = checkOf(res, 'coverage-complete');
    assert.equal(c.ok, false);
    assert.ok(codes(c).includes('UNIT_EXCLUDED_AUTHORITY'), JSON.stringify(codes(c)));
  } finally {
    await cleanupWorkspace(env.ws);
  }
});

/* ========================================================================== */
/* traceability washing                                                        */
/* ========================================================================== */

test('traceability hardening: draft partial+gap → final met is TRACE_MORE_OPTIMISTIC; nonexistent check evidence, met+gapId and unknown gaps fail; valid draft/final pass', async () => {
  const env = await ledgerEnv();
  try {
    const deliverableFile = env.requirement.deliverable?.file ?? 'deliverable.md';
    const gap = { id: 'G-0001', kind: 'acceptance-partial', severity: 'major', status: 'open', requirementIds: ['A1'] };
    await write(env.runDir, 'ledger/gaps.json', JSON.stringify({ gaps: [gap] }));
    const draftRows = (a1 = {}) => ([
      { id: 'A1', kind: 'acceptance', text: '验收项一', artifact: '30_draft/draft.md', location: '## 结论', evidence: [{ type: 'claim', ref: 'C001' }], status: 'met', ...a1 },
      { id: 'S1', kind: 'structure', text: '结论', artifact: '30_draft/draft.md', location: '## 结论', evidence: [{ type: 'section', ref: '## 结论' }], status: 'met' },
    ]);
    const finalRows = (a1 = {}) => ([
      { id: 'A1', kind: 'acceptance', text: '验收项一', artifact: deliverableFile, location: '## 结论', evidence: [{ type: 'claim', ref: 'C001' }], status: 'met', final: { artifact: deliverableFile, location: '## 结论' }, ...a1 },
      { id: 'S1', kind: 'structure', text: '结论', artifact: deliverableFile, location: '## 结论', evidence: [{ type: 'section', ref: '## 结论' }], status: 'met', final: { artifact: deliverableFile, location: '## 结论' } },
    ]);
    const writeDraft = (rows) => write(env.runDir, TRACE_REL, JSON.stringify({ schemaVersion: 2, kind: 'materials-workflow/traceability', rows }, null, 2) + '\n');
    const writeFinal = (rows) => write(env.runDir, FINAL_TRACE_REL, JSON.stringify({ schemaVersion: 2, kind: 'materials-workflow/traceability', rows }, null, 2) + '\n');
    await write(env.runDir, '50_final/deliverable.txt', '# 候选\n\n## 结论\n\n最终正文。\n');

    // (a) valid draft (met rows) passes; scope kept
    await writeDraft(draftRows());
    let res = await evalStage(env, { artifacts: [TRACE_REL], checks: [{ type: 'traceability-valid', file: TRACE_REL }] });
    let tr = checkOf(res, 'traceability-valid');
    assert.equal(tr.ok, true, JSON.stringify(tr.failures));
    assert.equal(tr.scope.rows, 2);
    assert.equal(tr.scope.met, 2);
    assert.equal(tr.scope.final, false);

    // (b) evidence referencing a nonexistent check id → fail (old gate ignored type:'check')
    await writeDraft(draftRows({ evidence: [{ type: 'claim', ref: 'C001' }, { type: 'check', ref: 'VG-does-not-exist' }] }));
    res = await evalStage(env, { artifacts: [TRACE_REL], checks: [{ type: 'traceability-valid', file: TRACE_REL }] });
    tr = checkOf(res, 'traceability-valid');
    assert.equal(tr.ok, false);
    assert.ok(codes(tr).includes('TRACE_EVIDENCE_UNKNOWN'), JSON.stringify(codes(tr)));

    // (c) met row carrying a gapId → TRACE_MET_WITH_GAP (old gate accepted it)
    await writeDraft(draftRows({ gapId: 'G-0001' }));
    res = await evalStage(env, { artifacts: [TRACE_REL], checks: [{ type: 'traceability-valid', file: TRACE_REL }] });
    tr = checkOf(res, 'traceability-valid');
    assert.equal(tr.ok, false);
    assert.ok(codes(tr).includes('TRACE_MET_WITH_GAP'), JSON.stringify(codes(tr)));

    // (d) partial row with unknown gapId and unknown gap evidence → TRACE_GAP_REQUIRED + TRACE_EVIDENCE_UNKNOWN
    await writeDraft(draftRows({ status: 'partial', gapId: 'G-9999', evidence: [{ type: 'claim', ref: 'C001' }, { type: 'gap', ref: 'G-9999' }] }));
    res = await evalStage(env, { artifacts: [TRACE_REL], checks: [{ type: 'traceability-valid', file: TRACE_REL }] });
    tr = checkOf(res, 'traceability-valid');
    assert.equal(tr.ok, false);
    assert.ok(codes(tr).includes('TRACE_GAP_REQUIRED'), JSON.stringify(codes(tr)));
    assert.ok(codes(tr).includes('TRACE_EVIDENCE_UNKNOWN'), JSON.stringify(codes(tr)));

    // (e) gap exists but its requirementIds do not include the row → TRACE_GAP_REQUIREMENT
    await write(env.runDir, 'ledger/gaps.json', JSON.stringify({ gaps: [{ id: 'G-0002', kind: 'acceptance-partial', severity: 'major', status: 'open', requirementIds: ['A2'] }] }));
    await writeDraft(draftRows({ status: 'partial', gapId: 'G-0002', evidence: [{ type: 'claim', ref: 'C001' }, { type: 'gap', ref: 'G-0002' }] }));
    res = await evalStage(env, { artifacts: [TRACE_REL], checks: [{ type: 'traceability-valid', file: TRACE_REL }] });
    tr = checkOf(res, 'traceability-valid');
    assert.equal(tr.ok, false);
    assert.ok(codes(tr).includes('TRACE_GAP_REQUIREMENT'), JSON.stringify(codes(tr)));
    await write(env.runDir, 'ledger/gaps.json', JSON.stringify({ gaps: [gap] }));

    // (f) valid draft/final pair (A1 partial+gap, S1 met) passes both gates
    await writeDraft(draftRows({ status: 'partial', gapId: 'G-0001', evidence: [{ type: 'claim', ref: 'C001' }, { type: 'gap', ref: 'G-0001' }] }));
    await writeFinal(finalRows({ status: 'partial', gapId: 'G-0001', evidence: [{ type: 'claim', ref: 'C001' }, { type: 'gap', ref: 'G-0001' }] }));
    res = await evalStage(env, { artifacts: [TRACE_REL], checks: [{ type: 'traceability-valid', file: TRACE_REL }] });
    tr = checkOf(res, 'traceability-valid');
    assert.equal(tr.ok, true, JSON.stringify(tr.failures));
    assert.equal(tr.scope.partial, 1);
    res = await evalStage(env, { artifacts: [FINAL_TRACE_REL], checks: [{ type: 'traceability-final', file: FINAL_TRACE_REL }] });
    let tf = checkOf(res, 'traceability-final');
    assert.equal(tf.ok, true, JSON.stringify(tf.failures));
    assert.equal(tf.scope.final, true);
    assert.equal(tf.scope.mode, 'final');
    assert.equal(tf.scope.met, 1);
    assert.equal(tf.scope.partial, 1);
    assert.equal(tf.scope.acceptance, 1);
    assert.equal(tf.scope.structure, 1);
    assert.equal(tf.scope.file, FINAL_TRACE_REL);
    assert.ok(Number.isInteger(tf.scope.examined) && tf.scope.examined === 2);

    // (g) washing: draft A1 partial+gap → final A1 met (gapId dropped) is rejected
    await writeDraft(draftRows({ status: 'partial', gapId: 'G-0001', evidence: [{ type: 'claim', ref: 'C001' }, { type: 'gap', ref: 'G-0001' }] }));
    await writeFinal(finalRows());
    res = await evalStage(env, { artifacts: [FINAL_TRACE_REL], checks: [{ type: 'traceability-final', file: FINAL_TRACE_REL }] });
    tf = checkOf(res, 'traceability-final');
    assert.equal(tf.ok, false);
    assert.ok(codes(tf).includes('TRACE_MORE_OPTIMISTIC'), JSON.stringify(codes(tf)));

    // (h) final met row still carrying gapId → TRACE_MET_WITH_GAP
    await writeDraft(draftRows());
    await writeFinal(finalRows({ gapId: 'G-0001' }));
    res = await evalStage(env, { artifacts: [FINAL_TRACE_REL], checks: [{ type: 'traceability-final', file: FINAL_TRACE_REL }] });
    tf = checkOf(res, 'traceability-final');
    assert.equal(tf.ok, false);
    assert.ok(codes(tf).includes('TRACE_MET_WITH_GAP'), JSON.stringify(codes(tf)));

    // (i) missing sidecar → SIDECAR_MISSING (final location cannot be verified)
    await writeDraft(draftRows());
    await writeFinal(finalRows());
    await rm(path.join(env.runDir, '50_final', 'deliverable.txt'), { force: true });
    res = await evalStage(env, { artifacts: [FINAL_TRACE_REL], checks: [{ type: 'traceability-final', file: FINAL_TRACE_REL }] });
    tf = checkOf(res, 'traceability-final');
    assert.equal(tf.ok, false);
    assert.ok(codes(tf).includes('SIDECAR_MISSING'), JSON.stringify(codes(tf)));
  } finally {
    await cleanupWorkspace(env.ws);
  }
});

/* ========================================================================== */
/* conflicts adjudication                                                      */
/* ========================================================================== */

test('conflicts hardening: authority-order winner, claimIds, open-gap status/severity, required fields and merge rules fail closed; merge and authority winner pass', async () => {
  const env = await ledgerEnv();
  try {
    const snapshot = { order: ['S001', 'S002'], rule: 'earlier-wins', origin: 'requirement' };
    await write(env.runDir, 'ledger/authority.json', JSON.stringify(snapshot));
    const gaps = [
      { id: 'G-0001', kind: 'conflict-open', severity: 'major', status: 'open', sourceIds: ['S001', 'S002'] },
      { id: 'G-0002', kind: 'conflict-open', severity: 'minor', status: 'resolved', sourceIds: ['S001', 'S002'] },
      { id: 'G-0003', kind: 'conflict-open', severity: 'minor', status: 'open', sourceIds: ['S001', 'S002'] },
    ];
    await write(env.runDir, 'ledger/gaps.json', JSON.stringify({ gaps }));
    const base = { topic: '2024 市场规模', description: 'S001 报 120 亿，S002 报 95 亿', claimIds: ['C001', 'C002'], sources: ['S001', 'S002'] };
    const runConf = async (rows) => {
      await write(env.runDir, CONFLICT_REL, claimsJsonl(rows));
      return evalStage(env, { artifacts: [CONFLICT_REL], checks: [{ type: 'conflicts-adjudicated', file: CONFLICT_REL }] });
    };

    // (a) valid: resolved by authority-order (winner S001 = earlier-wins) + open
    // conflict linked to an open major gap → passes
    let res = await runConf([
      { id: 'CF-001', ...base, status: 'resolved', resolution: { by: 'authority-order', rationale: 'S001 为官方统计', winner: 'S001' } },
      { id: 'CF-002', ...base, status: 'open', gapId: 'G-0001' },
    ]);
    let cf = checkOf(res, 'conflicts-adjudicated');
    assert.equal(cf.ok, true, JSON.stringify(cf.failures));
    assert.equal(cf.scope.examined, 2);
    assert.equal(cf.scope.resolved, 1);
    assert.equal(cf.scope.open, 1);

    // (a2) an invalid authority snapshot (bogus rule + alien origin) is not
    // accepted by conflicts-adjudicated either — adjudication cannot lean on a
    // corrupt authority order.
    await write(env.runDir, 'ledger/authority.json', JSON.stringify({ order: ['S001', 'S002'], rule: 'bogus', origin: 'alien' }));
    res = await runConf([{ id: 'CF-001', ...base, status: 'open', gapId: 'G-0001' }]);
    cf = checkOf(res, 'conflicts-adjudicated');
    assert.equal(cf.ok, false, 'conflicts must not pass with a bogus authority snapshot');
    assert.ok(codes(cf).includes('AUTHORITY_INVALID'), JSON.stringify(codes(cf)));
    // ... even when there are no conflicts and allowEmpty:true is declared.
    await write(env.runDir, CONFLICT_REL, '');
    res = await evalStage(env, { artifacts: [CONFLICT_REL], checks: [{ type: 'conflicts-adjudicated', file: CONFLICT_REL, allowEmpty: true }] });
    cf = checkOf(res, 'conflicts-adjudicated');
    assert.equal(cf.ok, false, 'allowEmpty:true must not mask a corrupt authority snapshot');
    assert.ok(codes(cf).includes('AUTHORITY_INVALID'), JSON.stringify(codes(cf)));
    await write(env.runDir, 'ledger/authority.json', JSON.stringify(snapshot));

    // (b) authority-order names the losing source (S002 under earlier-wins)
    res = await runConf([{ id: 'CF-001', ...base, status: 'resolved', resolution: { by: 'authority-order', rationale: '按权威序', winner: 'S002' } }]);
    cf = checkOf(res, 'conflicts-adjudicated');
    assert.equal(cf.ok, false);
    assert.ok(codes(cf).includes('CONFLICT_WINNER_NOT_AUTHORITATIVE'), JSON.stringify(codes(cf)));
    // winner outside the conflict sources (and the order) → both codes
    res = await runConf([{ id: 'CF-001', ...base, status: 'resolved', resolution: { by: 'authority-order', rationale: '按权威序', winner: 'S009' } }]);
    cf = checkOf(res, 'conflicts-adjudicated');
    assert.equal(cf.ok, false);
    assert.ok(codes(cf).includes('CONFLICT_WINNER_NOT_SOURCE'), JSON.stringify(codes(cf)));
    assert.ok(codes(cf).includes('CONFLICT_WINNER_NOT_AUTHORITATIVE'), JSON.stringify(codes(cf)));

    // (c) claimIds reference a nonexistent claim → fail (old gate did not check)
    res = await runConf([{ id: 'CF-001', ...base, claimIds: ['C999'], status: 'resolved', resolution: { by: 'rule', rationale: '按规则', winner: 'S001' } }]);
    cf = checkOf(res, 'conflicts-adjudicated');
    assert.equal(cf.ok, false);
    assert.ok(codes(cf).includes('CONFLICT_CLAIM_UNKNOWN'), JSON.stringify(codes(cf)));

    // (d) open conflict linked to a minor+resolved gap → fail (validator only
    // checks gap existence; the gate enforces open gap + major+ severity)
    res = await runConf([{ id: 'CF-001', ...base, status: 'open', gapId: 'G-0002' }]);
    cf = checkOf(res, 'conflicts-adjudicated');
    assert.equal(cf.ok, false);
    assert.ok(codes(cf).includes('CONFLICT_OPEN_GAP_RESOLVED'), JSON.stringify(codes(cf)));
    assert.ok(codes(cf).includes('CONFLICT_OPEN_GAP_SEVERITY'), JSON.stringify(codes(cf)));

    // (e) open conflict linked to an open but minor gap → severity failure only
    res = await runConf([{ id: 'CF-001', ...base, status: 'open', gapId: 'G-0003' }]);
    cf = checkOf(res, 'conflicts-adjudicated');
    assert.equal(cf.ok, false);
    assert.ok(codes(cf).includes('CONFLICT_OPEN_GAP_SEVERITY'), JSON.stringify(codes(cf)));
    assert.ok(!codes(cf).includes('CONFLICT_OPEN_GAP_RESOLVED'), JSON.stringify(codes(cf)));

    // (f) bare conflict without topic/description/sources/claimIds → fail
    // (the review's reproduction had this passing before)
    res = await runConf([{ id: 'CF-001', status: 'open', gapId: 'G-0001' }]);
    cf = checkOf(res, 'conflicts-adjudicated');
    assert.equal(cf.ok, false);
    for (const code of ['CONFLICT_TOPIC_MISSING', 'CONFLICT_DESCRIPTION_MISSING', 'CONFLICT_SOURCES_MISSING']) {
      assert.ok(codes(cf).includes(code), `${code} missing in ${JSON.stringify(codes(cf))}`);
    }

    // (g) by:'merge' with an existing resultClaimId that contains both sources passes
    const mergeRes = { by: 'merge', winner: 'C003', resultClaimId: 'C003', mergeRule: '取均值', rationale: '合并为 C003' };
    res = await runConf([{ id: 'CF-M', ...base, claimIds: ['C001', 'C003'], status: 'resolved', resolution: mergeRes }]);
    cf = checkOf(res, 'conflicts-adjudicated');
    assert.equal(cf.ok, true, JSON.stringify(cf.failures));
    // merge result claim missing → fail
    res = await runConf([{ id: 'CF-M', ...base, claimIds: ['C001', 'C003'], status: 'resolved', resolution: { ...mergeRes, winner: 'C999', resultClaimId: 'C999' } }]);
    cf = checkOf(res, 'conflicts-adjudicated');
    assert.equal(cf.ok, false);
    assert.ok(codes(cf).includes('CONFLICT_MERGE_CLAIM_MISSING'), JSON.stringify(codes(cf)));
  } finally {
    await cleanupWorkspace(env.ws);
  }
});

/* ========================================================================== */
/* authority snapshots                                                         */
/* ========================================================================== */

test('authority hardening: bogus rule/origin/order fail; manifest-default origin resolves and passes; snapshot and resolved sources are validated', async () => {
  const env = await ledgerEnv();
  try {
    const authRel = 'ledger/authority.json';
    const runAuth = (overrides = {}) => evalStage(env, { artifacts: ['30_draft/draft.md'], checks: [{ type: 'authority-valid' }], ...overrides });

    // (a) no snapshot: resolved from requirement.authority (materialized from the
    // workflow default order:'manifest') → passes, scope reports source=resolved.
    let res = await runAuth();
    let av = checkOf(res, 'authority-valid');
    assert.equal(av.ok, true, JSON.stringify(av.failures));
    assert.equal(av.scope.source, 'resolved');
    assert.deepEqual(av.scope.order, ['S001', 'S002']);
    assert.equal(av.scope.orderLength, 2);
    assert.equal(av.scope.rule, 'earlier-wins');
    assert.equal(av.scope.origin, 'requirement');

    // (b) no snapshot, no declared authority anywhere → manifest-default origin
    // (origin 'manifest', declaredOrigin 'manifest-default') resolves and passes.
    const reqNoAuth = { ...env.requirement };
    delete reqNoAuth.authority;
    const wfNoAuth = fakeWorkflow();
    delete wfNoAuth.authority;
    res = await runAuth({ requirement: reqNoAuth, workflow: wfNoAuth });
    av = checkOf(res, 'authority-valid');
    assert.equal(av.ok, true, JSON.stringify(av.failures));
    assert.equal(av.scope.origin, 'manifest');
    assert.equal(av.scope.declaredOrigin, 'manifest-default');
    assert.deepEqual(av.scope.order, ['S001', 'S002']);

    // (c) snapshot explicitly carrying origin:'manifest-default' passes
    await write(env.runDir, authRel, JSON.stringify({ order: ['S001', 'S002'], rule: 'earlier-wins', origin: 'manifest-default', rationale: '默认权威顺序' }));
    res = await runAuth();
    av = checkOf(res, 'authority-valid');
    assert.equal(av.ok, true, JSON.stringify(av.failures));
    assert.equal(av.scope.origin, 'manifest-default');
    assert.equal(av.scope.source, 'ledger');

    // (d) snapshot with bogus rule + alien origin + unknown source → fail
    await write(env.runDir, authRel, JSON.stringify({ order: ['S999'], rule: 'bogus', origin: 'alien' }));
    res = await runAuth();
    av = checkOf(res, 'authority-valid');
    assert.equal(av.ok, false);
    assert.ok(codes(av).includes('AUTHORITY_INVALID'), JSON.stringify(codes(av)));
    const messages = (av.failures ?? []).map((f) => f.message).join('; ');
    assert.match(messages, /rule/);
    assert.match(messages, /origin/);
    assert.match(messages, /不存在的来源/);

    // (e) snapshot with an empty order / unexpanded 'manifest' string / invalid JSON → fail
    await write(env.runDir, authRel, JSON.stringify({ order: [], rule: 'earlier-wins', origin: 'requirement' }));
    res = await runAuth();
    assert.equal(checkOf(res, 'authority-valid').ok, false);
    await write(env.runDir, authRel, JSON.stringify({ order: 'manifest', rule: 'earlier-wins', origin: 'requirement' }));
    res = await runAuth();
    av = checkOf(res, 'authority-valid');
    assert.equal(av.ok, false);
    assert.ok(codes(av).includes('AUTHORITY_INVALID'), JSON.stringify(codes(av)));
    await write(env.runDir, authRel, '{not-json');
    res = await runAuth();
    av = checkOf(res, 'authority-valid');
    assert.equal(av.ok, false);
    assert.ok(codes(av).includes('AUTHORITY_INVALID'), JSON.stringify(codes(av)));

    // (f) snapshot with valid later-wins order and preset origin + supplemented flag passes
    await write(env.runDir, authRel, JSON.stringify({ order: ['S002', 'S001'], rule: 'later-wins', origin: 'preset', declaredOrigin: 'preset', supplemented: true, rationale: '预设覆盖' }));
    res = await runAuth();
    av = checkOf(res, 'authority-valid');
    assert.equal(av.ok, true, JSON.stringify(av.failures));
    assert.deepEqual(av.scope.order, ['S002', 'S001']);
    assert.equal(av.scope.rule, 'later-wins');
    assert.equal(av.scope.origin, 'preset');
    assert.equal(av.scope.supplemented, true);
  } finally {
    await cleanupWorkspace(env.ws);
  }
});
