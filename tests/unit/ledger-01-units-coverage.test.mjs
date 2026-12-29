// TEST-LEDGER-01…06: unit enumeration, coverage state machine, exclusion
// reasons/authority, completeness, failed/uncertain gap handling.
// (spec §3.7.1/§3.7.5, §6.5, TEST-LEDGER-01…06)
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import {
  ledgerAction,
  getRunStatus,
  recheck,
} from '../../src/api.js';
import { coverageCompleteness, validateTransition, ALLOWED_TRANSITIONS } from '../../src/ledger/coverage.js';
import {
  makeLedgerWorkspace,
  cleanupWorkspace,
  startPlanRun,
  startRunWithExtraction,
  ledgerWorkflow,
  writeExtraction,
  writeRun,
  readRunJson,
  readCoverageFile,
  readGapsFile,
  readRunState,
  runDirOf,
  writeClaims,
  S001_BLOCKS,
  S002_BLOCKS,
  OWNER,
  OTHER,
  fixedClock,
  RUN,
} from './helpers/ledger-fixtures.mjs';

const owner = { sessionId: OWNER, agentKind: 'main', source: 'tool' };
const worker = { sessionId: OTHER, agentKind: 'worker', source: 'tool' };

async function enumerate(ws, runId = RUN, actor = owner) {
  return ledgerAction(ws, { run: runId, action: 'enumerate' }, actor);
}

async function mark(ws, markArgs, { runId = RUN, actor = owner } = {}) {
  return ledgerAction(ws, { run: runId, action: 'mark', ...markArgs }, actor);
}

async function newRun(ws) {
  const { runId, runDir } = await startRunWithExtraction(ws);
  const en = await enumerate(ws, runId);
  assert.equal(en.ok, true, JSON.stringify(en));
  return { runId, runDir };
}

const byUnit = (cov) => new Map(cov.units.map((u) => [u.unitId, u]));

test('TEST-LEDGER-01: enumeration of file/section/slide/image/question units; stable ids by key; re-enumeration reuses ids; vanished units become excluded unit-vanished; incremental new unit gets next id', async () => {
  const ws = await makeLedgerWorkspace('mw-ledger01-');
  try {
    const { runId, runDir } = await startRunWithExtraction(ws);
    const en = await enumerate(ws, runId);
    assert.equal(en.ok, true);
    assert.equal(en.action, 'enumerate');
    assert.equal(en.changed, true);
    const cov = await readCoverageFile(ws, runId);
    const m = byUnit(cov);
    assert.equal(cov.schemaVersion, 2);
    assert.equal(cov.kind, 'materials-workflow/coverage');
    assert.equal(cov.runId, runId);
    assert.equal(cov.units.length, 11, JSON.stringify(cov.units.map((u) => `${u.unitId}:${u.key}`)));
    // file units (manifest order): S001 md, S002 pptx
    assert.equal(m.get('SRC-001').key, 'file:sources/lecture-1.md');
    assert.equal(m.get('SRC-001').sourceId, 'S001');
    assert.equal(m.get('SRC-002').key, 'file:sources/slides.pptx');
    // section units only from non-pptx sources (H1/H2)
    assert.deepEqual(cov.units.filter((u) => u.type === 'section').map((u) => u.label), ['第一讲', '小节：要点']);
    // slide units from slides.jsonl (2), image unit from image block (1)
    assert.deepEqual(cov.units.filter((u) => u.type === 'slide').map((u) => [u.unitId, u.anchor, u.label]), [['SL-001', 'slide.1', '幻灯片标题一'], ['SL-002', 'slide.2', '幻灯片标题二']]);
    assert.equal(cov.units.filter((u) => u.type === 'image').length, 1);
    const img = cov.units.find((u) => u.type === 'image');
    assert.equal(img.anchor, 'slide.1.img.1');
    assert.equal(img.key, 'image:S002:slide.1.img.1');
    // question units: list lines matching patterns + question block
    const qs = cov.units.filter((u) => u.type === 'question');
    assert.equal(qs.length, 4, qs.map((q) => q.label).join(' | '));
    assert.ok(qs.some((q) => q.label.includes('例题 1')));
    assert.ok(qs.some((q) => q.label.includes('思考题 2')));
    assert.ok(cov.units.every((u) => u.state === 'pending' && Array.isArray(u.history) && u.history.length === 0));
    assert.equal(cov.stats.pending, 11);
    assert.equal(cov.stats.covered, 0);
    assert.equal(cov.unitTypes.file.required, true);
    // units.jsonl inventory written and mirrors coverage
    const inv = (await readFile(path.join(runDir, 'units', 'units.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(inv.length, 11);
    assert.deepEqual(inv.map((u) => u.unitId), cov.units.map((u) => u.unitId));
    // dataRevisions.coverage advanced, state.revision untouched
    const state = await readRunState(ws, runId);
    assert.equal(state.dataRevisions.coverage, cov.revision);
    assert.equal(state.revision, 1, 'ledger enumerate must not advance control-plane revision');
    // idempotent re-enumeration: changed:false, same ids, no revision bump
    const again = await enumerate(ws, runId);
    assert.equal(again.changed, false);
    assert.equal(again.reused, 11);
    const cov2 = await readCoverageFile(ws, runId);
    assert.equal(cov2.revision, cov.revision);
    assert.deepEqual(cov2.units.map((u) => u.unitId), cov.units.map((u) => u.unitId));
    // add a new heading block → new section unit gets next id; existing ids reused
    const blocks = [...S001_BLOCKS, { anchor: 'L12-L12', kind: 'heading', level: 2, text: '新章节' }];
    await writeExtraction(runDir, { s001: blocks });
    const inc = await enumerate(ws, runId);
    assert.equal(inc.changed, true);
    assert.equal(inc.added.length, 1);
    const cov3 = await readCoverageFile(ws, runId);
    const newSec = cov3.units.find((u) => u.key === 'section:S001:L12-L12');
    assert.equal(newSec.unitId, 'SEC-003', 'new unit gets next stable ordinal');
    assert.equal(cov3.units.find((u) => u.unitId === 'SEC-001').key, 'section:S001:L1-L1');
    assert.equal(cov3.revision, cov2.revision + 1);
    // S002 extraction disappears (pptx blocks/slides removed) → slide/image units vanish
    await writeExtraction(runDir, { s001: blocks, s002: [], slides: [] });
    const van = await enumerate(ws, runId);
    assert.equal(van.changed, true);
    assert.deepEqual(van.vanished.sort(), ['IMG-001', 'SL-001', 'SL-002']);
    const cov4 = await readCoverageFile(ws, runId);
    const m4 = byUnit(cov4);
    for (const id of ['IMG-001', 'SL-001', 'SL-002']) {
      const u = m4.get(id);
      assert.equal(u.state, 'excluded');
      assert.equal(u.reason, 'unit-vanished');
      assert.equal(u.authority, 'rule');
      const last = u.history[u.history.length - 1];
      assert.equal(last.from, 'pending');
      assert.equal(last.to, 'excluded');
      assert.equal(last.by.sessionId, 'engine');
    }
    assert.equal(cov4.stats.excluded, 3);
    // re-enumerating again does not duplicate vanished units / history
    const van2 = await enumerate(ws, runId);
    assert.equal(van2.changed, false);
    const cov5 = await readCoverageFile(ws, runId);
    assert.equal(cov5.units.find((u) => u.unitId === 'SL-001').history.length, 1);
    // recovery/status still clean (no journal/corruption)
    const st = await getRunStatus(ws, { run: runId });
    assert.equal(st.runId, runId);
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('TEST-LEDGER-02: full legal transition table; illegal transitions INVALID_UNIT_TRANSITION; same-state idempotent changed:false; history audit; mark-bulk atomic; revisions only data-layer', async () => {
  const ws = await makeLedgerWorkspace('mw-ledger02-');
  try {
    const { runId, runDir } = await startRunWithExtraction(ws);
    await enumerate(ws, runId);
    await writeClaims(runDir);
    const st0 = await readRunState(ws, runId);
    const cov0 = await readCoverageFile(ws, runId);
    const rev0 = st0.revision;

    // pending → used (refs required; claim refs allowed even before claims exist? claims-sources checks later)
    const r1 = await mark(ws, { unitId: 'SRC-001', state: 'used', reason: 'extracted 14 blocks', refs: [{ claimId: 'C001' }] });
    assert.equal(r1.changed, true);
    assert.equal(r1.from, 'pending');
    assert.equal(r1.to, 'used');
    assert.equal(r1.stats.used, 1);
    assert.equal(r1.stats.covered, 1);
    let cov = await readCoverageFile(ws, runId);
    let u = byUnit(cov).get('SRC-001');
    assert.equal(u.state, 'used');
    assert.deepEqual(u.refs, [{ claimId: 'C001' }]);
    assert.equal(u.history.length, 1);
    assert.equal(u.history[0].by.sessionId, OWNER);
    assert.equal(u.history[0].from, 'pending');
    assert.equal(u.history[0].to, 'used');
    assert.equal(u.history[0].reason, 'extracted 14 blocks');
    assert.deepEqual(u.history[0].evidence, ['C001']);
    assert.ok(u.history[0].at);
    let st = await readRunState(ws, runId);
    assert.equal(st.revision, rev0, 'ledger mark must not advance state.revision');
    assert.equal(st.dataRevisions.coverage, cov.revision);
    assert.equal(cov.revision, cov0.revision + 1);

    // used ↔ cited (cited needs artifact+location)
    await assert.rejects(() => mark(ws, { unitId: 'SRC-001', state: 'cited', reason: 'cite', refs: [{ claimId: 'C001' }] }), (e) => e.code === 'INVALID_ARGUMENT');
    const r2 = await mark(ws, { unitId: 'SRC-001', state: 'cited', reason: 'cited in 结论', refs: [{ artifact: '30_draft/draft.md', location: '## 结论' }, { claimId: 'C001' }] });
    assert.equal(r2.changed, true);
    assert.equal(r2.to, 'cited');
    const r3 = await mark(ws, { unitId: 'SRC-001', state: 'used', reason: 'revert to used', refs: [{ claimId: 'C001' }] });
    assert.equal(r3.to, 'used');
    // same-state idempotent: changed:false, revision unchanged
    const covBefore = await readCoverageFile(ws, runId);
    const r4 = await mark(ws, { unitId: 'SRC-001', state: 'used', reason: 'noop' });
    assert.equal(r4.changed, false);
    assert.equal(r4.idempotent, true);
    const covAfter = await readCoverageFile(ws, runId);
    assert.equal(covAfter.revision, covBefore.revision);
    assert.equal(covAfter.units.find((x) => x.unitId === 'SRC-001').history.length, 3);

    // used → uncertain (auto gap), uncertain ↔ failed, failed → used (resolves gap)
    const r5 = await mark(ws, { unitId: 'SRC-001', state: 'uncertain', reason: 'OCR 质量不足' });
    assert.equal(r5.to, 'uncertain');
    assert.ok(r5.gapId);
    let gaps = await readGapsFile(ws, runId);
    const g1 = gaps.gaps.find((g) => g.id === r5.gapId);
    assert.equal(g1.kind, 'unit-uncertain');
    assert.equal(g1.severity, 'major');
    assert.equal(g1.status, 'open');
    assert.deepEqual(g1.unitIds, ['SRC-001']);
    const r6 = await mark(ws, { unitId: 'SRC-001', state: 'failed', reason: '确认无法读取', gapId: r5.gapId });
    assert.equal(r6.to, 'failed');
    assert.equal(r6.gapId, r5.gapId, 'failed keeps/links the same gap for the unit');
    const r7 = await mark(ws, { unitId: 'SRC-001', state: 'used', reason: '重抽成功', refs: [{ claimId: 'C001' }], evidence: ['C001'] });
    assert.equal(r7.changed, true);
    assert.equal(r7.gapId, null);
    gaps = await readGapsFile(ws, runId);
    const g1b = gaps.gaps.find((g) => g.id === r5.gapId);
    assert.equal(g1b.status, 'resolved');
    assert.ok(g1b.resolvedAt);
    assert.match(String(g1b.resolution), /SRC-001/);
    cov = await readCoverageFile(ws, runId);
    assert.equal(byUnit(cov).get('SRC-001').gapId, null);

    // used → excluded (whitelist + authority), excluded → used needs human|policy authority
    const r8 = await mark(ws, { unitId: 'SRC-001', state: 'excluded', reason: 'duplicate', authority: 'rule' });
    assert.equal(r8.to, 'excluded');
    assert.equal(r8.stats.excluded, 1);
    assert.equal(r8.stats.covered, 0);
    cov = await readCoverageFile(ws, runId);
    u = byUnit(cov).get('SRC-001');
    assert.equal(u.reason, 'duplicate');
    assert.equal(u.authority, 'rule');
    await assert.rejects(() => mark(ws, { unitId: 'SRC-001', state: 'used', reason: 'back', refs: [{ claimId: 'C001' }] }), (e) => e.code === 'INVALID_ARGUMENT');
    await assert.rejects(() => mark(ws, { unitId: 'SRC-001', state: 'used', reason: 'back', refs: [{ claimId: 'C001' }], authority: 'rule' }), (e) => e.code === 'INVALID_ARGUMENT');
    const r9 = await mark(ws, { unitId: 'SRC-001', state: 'used', reason: '人工确认推翻排除', refs: [{ claimId: 'C001' }], authority: 'human' });
    assert.equal(r9.to, 'used');

    // illegal transitions: any → pending; excluded → failed; pending → excluded then excluded→failed
    await assert.rejects(() => mark(ws, { unitId: 'SRC-001', state: 'pending', reason: 'back' }), (e) => e.code === 'INVALID_UNIT_TRANSITION');
    await assert.rejects(() => mark(ws, { unitId: 'SRC-001', state: 'bogus', reason: 'x' }), (e) => e.code === 'INVALID_UNIT_TRANSITION');
    assert.deepEqual(ALLOWED_TRANSITIONS.excluded, ['used', 'cited']);
    assert.equal(validateTransition('pending', 'used').ok, true);
    assert.equal(validateTransition('excluded', 'failed').ok, false);
    // excluded → failed is illegal (excluded may only return to used|cited)
    const ex = await mark(ws, { unitId: 'Q-001', state: 'excluded', reason: 'duplicate', authority: 'rule' });
    assert.equal(ex.to, 'excluded');
    await assert.rejects(() => mark(ws, { unitId: 'Q-001', state: 'failed', reason: 'x' }), (e) => e.code === 'INVALID_UNIT_TRANSITION');
    await assert.rejects(() => mark(ws, { unitId: 'NOPE-999', state: 'used', reason: 'x', refs: [{ claimId: 'C001' }] }), (e) => e.code === 'UNIT_NOT_FOUND');
    // missing fields
    await assert.rejects(() => mark(ws, { unitId: 'SRC-002', state: 'used', reason: 'no refs' }), (e) => e.code === 'INVALID_ARGUMENT');
    await assert.rejects(() => mark(ws, { unitId: 'SRC-002', state: 'used', refs: [{ claimId: 'C001' }] }), (e) => e.code === 'INVALID_ARGUMENT');
    await assert.rejects(() => mark(ws, { unitId: 'SRC-002', state: 'failed', reason: 'x' }, { actor: worker }), (e) => e.code === 'NOT_A_PRODUCER');

    // read actions are open to any session; a worker without a producer relationship cannot write
    const summaryByWorker = await ledgerAction(ws, { run: runId, action: 'summary' }, worker);
    assert.equal(summaryByWorker.ok, true);
    assert.equal(summaryByWorker.coverage.stats.used >= 1, true);

    // mark-bulk atomic: valid + invalid → whole batch rejected, nothing written
    const covPre = await readCoverageFile(ws, runId);
    const gapsPre = await readGapsFile(ws, runId);
    await assert.rejects(
      () => ledgerAction(ws, { run: runId, action: 'mark-bulk', marks: [
        { unitId: 'SRC-002', state: 'used', reason: 'ok', refs: [{ claimId: 'C001' }] },
        { unitId: 'SEC-001', state: 'excluded', reason: 'user-excluded', authority: 'rule' },
      ] }, owner),
      (e) => e.code === 'INVALID_ARGUMENT' && e.details?.batchIndex === 1,
    );
    const covMid = await readCoverageFile(ws, runId);
    assert.equal(covMid.units.find((x) => x.unitId === 'SRC-002').state, 'pending', 'atomic batch must not apply valid item when another fails');
    assert.equal(covMid.revision, covPre.revision);
    assert.deepEqual((await readGapsFile(ws, runId)).gaps.map((g) => g.id), gapsPre.gaps.map((g) => g.id));

    // valid bulk: two marks, one revision bump, both applied
    const bulk = await ledgerAction(ws, { run: runId, action: 'mark-bulk', marks: [
      { unitId: 'SRC-002', state: 'used', reason: '幻灯片已处理', refs: [{ claimId: 'C002' }] },
      { unitId: 'SL-001', state: 'cited', reason: '引用第一页', refs: [{ artifact: '30_draft/draft.md', location: '## 结论' }] },
    ] }, owner);
    assert.equal(bulk.ok, true);
    assert.equal(bulk.changed, true);
    assert.equal(bulk.results.length, 2);
    assert.ok(bulk.results.every((r) => r.changed === true));
    assert.equal(bulk.coverageRevision, covPre.revision + 1);
    const covBulk = await readCoverageFile(ws, runId);
    assert.equal(covBulk.revision, covPre.revision + 1);
    assert.equal(byUnit(covBulk).get('SRC-002').state, 'used');
    assert.equal(byUnit(covBulk).get('SL-001').state, 'cited');
    // mixed bulk with one no-op: changed count only for actual changes, still one revision
    const bulk2 = await ledgerAction(ws, { run: runId, action: 'mark-bulk', marks: [
      { unitId: 'SRC-002', state: 'used', reason: 'noop' },
      { unitId: 'SL-001', state: 'used', reason: '回到 used', refs: [{ claimId: 'C002' }] },
    ] }, owner);
    assert.equal(bulk2.changed, true);
    assert.equal(bulk2.results[0].changed, false);
    assert.equal(bulk2.results[1].changed, true);
    assert.equal(bulk2.coverageRevision, covBulk.revision + 1);
    // event audit recorded
    const events = (await readFile(path.join(runDir, '.workflow', 'events.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
    assert.ok(events.some((e) => e.type === 'ledger/marked'));
    assert.ok(events.some((e) => e.type === 'ledger/mark-bulk'));
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('TEST-LEDGER-03: exclusion whitelist/authority validation (user-excluded→human, unit-vanished→rule, unknown reason rejected, excluded→used requires human|policy, custom reasons extended)', async () => {
  const ws = await makeLedgerWorkspace('mw-ledger03-');
  try {
    const wf = ledgerWorkflow();
    wf.ledger.coverage.exclusionReasons = ['duplicate', 'out-of-scope', 'obsolete', 'unreadable', 'user-excluded', 'unit-vanished', 'custom-reason'];
    const { runId } = await startRunWithExtraction(ws, { workflow: wf });
    await enumerate(ws, runId);
    // user-excluded requires human
    await assert.rejects(() => mark(ws, { unitId: 'SRC-002', state: 'excluded', reason: 'user-excluded', authority: 'rule' }), (e) => e.code === 'INVALID_ARGUMENT');
    const ok1 = await mark(ws, { unitId: 'SRC-002', state: 'excluded', reason: 'user-excluded', authority: 'human' });
    assert.equal(ok1.to, 'excluded');
    // unit-vanished requires rule
    await assert.rejects(() => mark(ws, { unitId: 'SEC-001', state: 'excluded', reason: 'unit-vanished', authority: 'human' }), (e) => e.code === 'INVALID_ARGUMENT');
    const ok2 = await mark(ws, { unitId: 'SEC-001', state: 'excluded', reason: 'unit-vanished', authority: 'rule' });
    assert.equal(ok2.to, 'excluded');
    // unknown reason rejected
    await assert.rejects(() => mark(ws, { unitId: 'SEC-002', state: 'excluded', reason: 'because', authority: 'rule' }), (e) => e.code === 'INVALID_ARGUMENT');
    // missing authority rejected
    await assert.rejects(() => mark(ws, { unitId: 'SEC-002', state: 'excluded', reason: 'duplicate' }), (e) => e.code === 'INVALID_ARGUMENT');
    // custom reason allowed when configured; defaults still allowed
    const ok3 = await mark(ws, { unitId: 'SEC-002', state: 'excluded', reason: 'custom-reason', authority: 'rule' });
    assert.equal(ok3.to, 'excluded');
    const ok4 = await mark(ws, { unitId: 'Q-001', state: 'excluded', reason: 'obsolete', authority: 'rule' });
    assert.equal(ok4.to, 'excluded');
    // excluded → cited only with authority human|policy
    await assert.rejects(() => mark(ws, { unitId: 'Q-001', state: 'cited', reason: 'back', refs: [{ artifact: '30_draft/draft.md', location: '## 结论' }], authority: 'rule' }), (e) => e.code === 'INVALID_ARGUMENT');
    const back = await mark(ws, { unitId: 'Q-001', state: 'cited', reason: '人工翻案', refs: [{ artifact: '30_draft/draft.md', location: '## 结论' }], authority: 'policy' });
    assert.equal(back.to, 'cited');
    assert.equal(back.stats.excluded, 3);
    assert.equal(back.stats.cited, 1);
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('TEST-LEDGER-04: coverage completeness — pending fails, required type with 0 units fails, no units fails, used/cited without refs fails, vacuous scope', async () => {
  const ws = await makeLedgerWorkspace('mw-ledger04-');
  try {
    const wf = ledgerWorkflow();
    wf.units.push({ type: 'slide', idPrefix: 'SL', key: 'slide', enumerator: 'pptx-slides', required: true });
    const { runId, runDir } = await startRunWithExtraction(ws, { workflow: wf });
    // required slide type has 2 units here; make a workflow-only check below for 0-unit required type.
    await enumerate(ws, runId);
    const cov0 = await readCoverageFile(ws, runId);
    let chk = coverageCompleteness({ coverage: cov0, gaps: { gaps: [] }, workflow: wf });
    assert.equal(chk.ok, false);
    assert.ok(chk.failures.some((f) => f.code === 'UNIT_PENDING' && f.ref === 'SRC-001'));
    // no units → fail
    const empty = coverageCompleteness({ coverage: { units: [] }, gaps: { gaps: [] }, workflow: wf });
    assert.equal(empty.ok, false);
    assert.ok(empty.failures.some((f) => f.code === 'COVERAGE_EMPTY'));
    // used/cited without refs → fail
    const bad = {
      units: [
        { unitId: 'SRC-001', type: 'file', key: 'file:a', state: 'used', refs: [] },
        { unitId: 'SRC-002', type: 'file', key: 'file:b', state: 'cited', refs: [{ claimId: 'C001' }] },
      ],
      stats: { total: 2, covered: 2, pending: 0, used: 1, cited: 1, uncertain: 0, failed: 0, excluded: 0 },
    };
    const badChk = coverageCompleteness({ coverage: bad, gaps: { gaps: [] }, workflow: wf });
    assert.equal(badChk.ok, false);
    assert.ok(badChk.failures.some((f) => f.code === 'UNIT_REFS_MISSING' && f.ref === 'SRC-001'));
    assert.ok(badChk.failures.some((f) => f.code === 'UNIT_CITED_NO_LOCATION' && f.ref === 'SRC-002'));
    // stats mismatch detected
    const covMismatch = JSON.parse(JSON.stringify(cov0));
    covMismatch.units.forEach((u) => { if (u.type === 'file') { u.state = 'used'; u.refs = [{ claimId: 'C001' }]; } else if (u.state === 'pending') { u.state = 'excluded'; u.reason = 'duplicate'; u.authority = 'rule'; } });
    covMismatch.units.find((u) => u.type === 'slide').state = 'used'; covMismatch.units.find((u) => u.type === 'slide').refs = [{ claimId: 'C001' }];
    covMismatch.units.filter((u) => u.type === 'slide')[1].state = 'used'; covMismatch.units.filter((u) => u.type === 'slide')[1].refs = [{ claimId: 'C001' }];
    covMismatch.stats = { total: 99, covered: 99, pending: 0, used: 5, cited: 0, uncertain: 0, failed: 0, excluded: 0 };
    const mm = coverageCompleteness({ coverage: covMismatch, gaps: { gaps: [] }, workflow: wf });
    assert.ok(mm.failures.some((f) => f.code === 'COVERAGE_STATS_MISMATCH'));
    // required type with zero units → fail
    const covNoSlide = { units: [{ unitId: 'SRC-001', type: 'file', key: 'file:a', state: 'used', refs: [{ claimId: 'C001' }] }], stats: { total: 1, covered: 1 } };
    const noSlide = coverageCompleteness({ coverage: covNoSlide, gaps: { gaps: [] }, workflow: wf });
    assert.equal(noSlide.ok, false);
    assert.ok(noSlide.failures.some((f) => f.code === 'UNIT_TYPE_REQUIRED_EMPTY' && f.ref === 'slide'));
    // action 'check' on live run reports coverage not ok while pending remain
    const live = await ledgerAction(ws, { run: runId, action: 'check' }, owner);
    assert.equal(live.checks.coverage.ok, false);
    assert.ok(live.checks.coverage.failures.some((f) => f.code === 'UNIT_PENDING' || f.code === 'UNIT_TYPE_REQUIRED_EMPTY'));
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('TEST-LEDGER-05: missing page/image left pending fails; excluded with reason+authority passes but never counts as covered; required type all-excluded fails', async () => {
  const ws = await makeLedgerWorkspace('mw-ledger05-');
  try {
    const { runId, runDir } = await startRunWithExtraction(ws);
    await enumerate(ws, runId);
    // Mark every file/section/slide/image/question except SL-002 and IMG-001 → those remain pending → fail.
    const cov0 = await readCoverageFile(ws, runId);
    const marks = [];
    for (const u of cov0.units) {
      if (u.unitId === 'SL-002' || u.unitId === 'IMG-001') continue;
      if (u.type === 'file' || u.type === 'slide' || u.type === 'question') marks.push({ unitId: u.unitId, state: 'used', reason: 'processed', refs: [{ claimId: 'C001' }] });
      else marks.push({ unitId: u.unitId, state: 'cited', reason: 'cited', refs: [{ artifact: '30_draft/draft.md', location: '## 结论' }] });
    }
    await ledgerAction(ws, { run: runId, action: 'mark-bulk', marks }, owner);
    let cov = await readCoverageFile(ws, runId);
    let chk = coverageCompleteness({ coverage: cov, gaps: (await readGapsFile(ws, runId)), workflow: ledgerWorkflow() });
    assert.equal(chk.ok, false);
    assert.deepEqual(chk.failures.filter((f) => f.code === 'UNIT_PENDING').map((f) => f.ref).sort(), ['IMG-001', 'SL-002']);
    // Exclude the missed slide/image with reason+authority → passes, not counted as covered
    await mark(ws, { unitId: 'SL-002', state: 'excluded', reason: 'out-of-scope', authority: 'human' });
    const done = await mark(ws, { unitId: 'IMG-001', state: 'excluded', reason: 'duplicate', authority: 'rule' });
    assert.equal(done.stats.excluded, 2);
    cov = await readCoverageFile(ws, runId);
    chk = coverageCompleteness({ coverage: cov, gaps: (await readGapsFile(ws, runId)), workflow: ledgerWorkflow() });
    assert.equal(chk.ok, true, JSON.stringify(chk.failures));
    assert.equal(chk.scope.covered, cov.units.filter((u) => u.state === 'used' || u.state === 'cited').length);
    assert.equal(chk.scope.covered + chk.scope.unitTypes.slide.excluded + chk.scope.unitTypes.image.excluded, cov.units.length);
    // required type all excluded → fail
    const onlyFiles = cov.units.filter((u) => u.type === 'file');
    const allExcluded = {
      units: onlyFiles.map((u) => ({ ...u, state: 'excluded', reason: 'duplicate', authority: 'rule', refs: [], gapId: null })),
      stats: { total: onlyFiles.length, covered: 0, pending: 0, used: 0, cited: 0, uncertain: 0, failed: 0, excluded: onlyFiles.length },
    };
    const chkAllEx = coverageCompleteness({ coverage: allExcluded, gaps: { gaps: [] }, workflow: ledgerWorkflow() });
    assert.equal(chkAllEx.ok, false);
    assert.ok(chkAllEx.failures.some((f) => f.code === 'UNIT_TYPE_REQUIRED_UNCOVERED' && f.ref === 'file'));
    // missing page/image not marked at all remains pending → completeness fails (asserted above)
    void runDir;
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('TEST-LEDGER-06: failed/uncertain auto-create major gap, never count as covered; allowGaps=false fails; unresolved gap/resolved-without-return fails; resolving returns coverage; resolved gap auto-resolves on mark back', async () => {
  const ws = await makeLedgerWorkspace('mw-ledger06-');
  try {
    const { runId, runDir } = await startRunWithExtraction(ws);
    await enumerate(ws, runId);
    const r = await mark(ws, { unitId: 'SRC-002', state: 'failed', reason: 'pptx 损坏无法读取' });
    assert.equal(r.to, 'failed');
    assert.ok(r.gapId);
    let gaps = await readGapsFile(ws, runId);
    const gap = gaps.gaps.find((g) => g.id === r.gapId);
    assert.equal(gap.kind, 'unit-failed');
    assert.equal(gap.severity, 'major');
    assert.equal(gap.origin, 'coverage');
    assert.ok(gap.impact.includes('SRC-002'));
    let cov = await readCoverageFile(ws, runId);
    assert.equal(cov.stats.failed, 1);
    assert.equal(cov.stats.covered, 0);
    // open gap + allowGaps true → coverage-complete passes (failed not covered but disclosed)
    let chk = coverageCompleteness({ coverage: cov, gaps, workflow: ledgerWorkflow() });
    assert.equal(chk.ok, false, 'pending units still fail');
    // pending units remain → mark all others so only SRC-002 failed remains
    const marks = cov.units.filter((u) => u.unitId !== 'SRC-002').map((u) => ({ unitId: u.unitId, state: 'used', reason: 'ok', refs: [{ claimId: 'C001' }] }));
    await ledgerAction(ws, { run: runId, action: 'mark-bulk', marks }, owner);
    cov = await readCoverageFile(ws, runId);
    gaps = await readGapsFile(ws, runId);
    chk = coverageCompleteness({ coverage: cov, gaps, workflow: ledgerWorkflow() });
    assert.equal(chk.ok, true, JSON.stringify(chk.failures));
    assert.equal(chk.scope.covered, cov.units.length - 1);
    assert.equal(chk.scope.failedUncertain, 1);
    // allowGaps=false → fail
    chk = coverageCompleteness({ coverage: cov, gaps, workflow: ledgerWorkflow(), allowGaps: false });
    assert.equal(chk.ok, false);
    assert.ok(chk.failures.some((f) => f.code === 'GAPS_NOT_ALLOWED'));
    // uncertain↔failed allowed; same gap reused
    const r2 = await mark(ws, { unitId: 'SRC-002', state: 'uncertain', reason: '改为存疑' });
    assert.equal(r2.to, 'uncertain');
    assert.equal(r2.gapId, gap.id, 'failed↔uncertain reuses the open gap');
    // failed/uncertain unit whose gap was resolved while unit still failed → completeness fails (resolved gap does not count)
    const covStill = await readCoverageFile(ws, runId);
    const gapsResolved = await readGapsFile(ws, runId);
    gapsResolved.gaps.find((g) => g.id === gap.id).status = 'resolved';
    const chkResolved = coverageCompleteness({ coverage: covStill, gaps: gapsResolved, workflow: ledgerWorkflow() });
    assert.equal(chkResolved.ok, false);
    assert.ok(chkResolved.failures.some((f) => f.code === 'UNIT_UNRESOLVED_GAP' && f.ref === 'SRC-002'));
    // mark uncertain → used with reason + new evidence → gap auto resolved
    const back = await mark(ws, { unitId: 'SRC-002', state: 'used', reason: '修复 pptx 后重抽成功', refs: [{ claimId: 'C002' }], evidence: ['C002', 'retry:1'] });
    assert.equal(back.to, 'used');
    gaps = await readGapsFile(ws, runId);
    const gAfter = gaps.gaps.find((g) => g.id === gap.id);
    assert.equal(gAfter.status, 'resolved');
    assert.ok(gAfter.resolvedAt);
    assert.match(String(gAfter.resolution), /SRC-002/);
    cov = await readCoverageFile(ws, runId);
    assert.equal(cov.stats.covered, cov.units.length);
    chk = coverageCompleteness({ coverage: cov, gaps, workflow: ledgerWorkflow() });
    assert.equal(chk.ok, true, JSON.stringify(chk.failures));
    // explicit gap-add then mark failed with gapId uses that gap (major gap + reconfirm behaviour tested in gate tests)
    const added = await ledgerAction(ws, { run: runId, action: 'gap-add', kind: 'source-unusable', severity: 'major', unitIds: ['SL-001'], impact: '幻灯片来源不可用', disclosure: '不引用 SL-001' }, owner);
    assert.equal(added.created, true);
    assert.equal(added.gap.id, 'G-0002');
    const r3 = await mark(ws, { unitId: 'SL-001', state: 'failed', reason: '来源不可用', gapId: added.gap.id });
    assert.equal(r3.gapId, added.gap.id);
    gaps = await readGapsFile(ws, runId);
    assert.equal(gaps.gaps.filter((g) => g.unitIds.includes('SL-001') && g.status === 'open').length >= 1, true);
    // gap-add idempotent by key
    const a1 = await ledgerAction(ws, { run: runId, action: 'gap-add', kind: 'other', severity: 'minor', impact: 'x', key: 'my-key' }, owner);
    const a2 = await ledgerAction(ws, { run: runId, action: 'gap-add', kind: 'other', severity: 'minor', impact: 'x', key: 'my-key' }, owner);
    assert.equal(a1.created, true);
    assert.equal(a2.created, false);
    assert.equal(a2.gap.id, a1.gap.id);
    // gap-resolve requires resolution; idempotent second call
    await assert.rejects(() => ledgerAction(ws, { run: runId, action: 'gap-resolve', gapId: a1.gap.id, resolution: '' }, owner), (e) => e.code === 'INVALID_ARGUMENT');
    const gr = await ledgerAction(ws, { run: runId, action: 'gap-resolve', gapId: a1.gap.id, resolution: '已确认无需处理', evidence: ['note'] }, owner);
    assert.equal(gr.changed, true);
    assert.equal(gr.gap.status, 'resolved');
    const gr2 = await ledgerAction(ws, { run: runId, action: 'gap-resolve', gapId: a1.gap.id, resolution: 'again' }, owner);
    assert.equal(gr2.changed, false);
    void runDir;
  } finally {
    await cleanupWorkspace(ws);
  }
});
