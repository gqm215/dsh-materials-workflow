// BL-9 extraction hardening: `extraction-complete` / `extraction-integrity` are
// thin adapters over `src/extract/contract.js`. Per-source meta/blocks/hashes,
// extractor identity, failed→unit+gap mapping and tamper detection must fail
// closed; real `extractToRun` fixtures must pass.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { evaluateChecks } from '../../src/gates/evaluate.js';
import { extractToRun } from '../../src/extract/index.js';
import { parseManifest } from '../../src/run/sources.js';
import { hashFile } from '../../src/fsx.js';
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
const INDEX_REL = 'extraction/index.jsonl';
const claimsJsonl = (rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';

async function write(runDir, rel, content) {
  const abs = path.join(runDir, ...rel.split('/'));
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, content, 'utf8');
}

async function extractEnv({ extract = true } = {}) {
  const ws = await makeWorkspace('mw-extract-hard-');
  await writeFile(path.join(ws, 'sources', 'lecture-2.md'), '# 第二讲\n\n另一个来源也讨论了核心结论。\n', 'utf8');
  const runId = 'extract-hard-0001';
  await startFake(ws, { reqId: runId });
  const runDir = path.join(ws, '_dsh', 'runs', runId);
  const state = await readJson(path.join(runDir, '.workflow', 'state.json'));
  const requirement = await readJson(path.join(runDir, '.workflow', 'requirement.json'));
  await mkdir(path.join(runDir, '30_draft'), { recursive: true });
  await mkdir(path.join(runDir, '20_corpus'), { recursive: true });
  await mkdir(path.join(runDir, 'ledger'), { recursive: true });
  await writeFile(path.join(runDir, '30_draft', 'draft.md'), DRAFT_TEXT, 'utf8');
  const manifestEntries = parseManifest(await readFile(path.join(runDir, '00_intake', 'manifest.jsonl'), 'utf8'));
  if (extract) {
    for (const entry of manifestEntries) {
      const bytes = await readFile(path.join(ws, ...entry.path.split('/')));
      const extracted = await extractToRun({
        runDir,
        source: { sourceId: entry.id, path: entry.path, sha256: entry.sha256, bytes: entry.bytes, kind: entry.kind },
        bytes,
        extractedAt: FIXED_TIME,
        now: FIXED_TIME,
      });
      assert.equal(extracted.registered, true, `builtin extraction should register ${entry.id}`);
    }
  }
  return { ws, runDir, state, requirement, manifestEntries };
}

async function evalExtract(env, checks, { workflow = fakeWorkflow(), artifacts = ['30_draft/draft.md'] } = {}) {
  return evaluateChecks({
    workspace: env.ws,
    runDir: env.runDir,
    state: env.state,
    stage: { id: 'extract-hardening', kind: 'work' },
    stageDef: { id: 'extract-hardening', kind: 'work', artifacts, checks },
    requirement: env.requirement,
    workflow,
    preset: fakePreset(),
    clock,
  });
}

const checkOf = (res, type) => res.results.find((r) => r.type === type);
const codes = (c) => (c?.failures ?? []).map((f) => f.code);

async function readIndexRows(runDir) {
  const text = await readFile(path.join(runDir, ...INDEX_REL.split('/')), 'utf8');
  return text.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
}

test('extraction hardening: real extractToRun fixture passes extraction-complete and extraction-integrity; bare index rows and missing extractor/blocks/meta fail', async () => {
  const env = await extractEnv();
  try {
    // (0) valid builtin extraction: 2 sources × (meta + blocks + normalized) = 6 hashed files
    let res = await evalExtract(env, [{ type: 'extraction-complete' }, { type: 'extraction-integrity' }]);
    let ec = checkOf(res, 'extraction-complete');
    let ei = checkOf(res, 'extraction-integrity');
    assert.equal(ec.ok, true, JSON.stringify(ec.failures));
    assert.equal(ec.scope.sources, 2);
    assert.equal(ec.scope.ok, 2);
    assert.equal(ec.scope.failed, 0);
    assert.equal(ec.scope.missing, 0);
    assert.equal(ec.scope.examined, 2);
    assert.equal(ei.ok, true, JSON.stringify(ei.failures));
    assert.equal(ei.scope.files, 6);
    assert.equal(ei.scope.mismatched, 0);
    assert.equal(ei.scope.examined, 6);

    // (1) the review's reproduction: index row `{sourceId:'S001', status:'ok'}`
    // alone (no files/hashes/extractor/blocks/meta) must NOT pass. S002 is also
    // unregistered here → missing=1.
    await write(env.runDir, INDEX_REL, claimsJsonl([{ sourceId: 'S001', status: 'ok' }]));
    res = await evalExtract(env, [{ type: 'extraction-complete' }]);
    ec = checkOf(res, 'extraction-complete');
    assert.equal(ec.ok, false, 'status-only index row must not satisfy extraction-complete');
    assert.equal(ec.scope.sources, 2);
    assert.equal(ec.scope.missing, 1);
    assert.equal(ec.scope.ok, 1, 'the bare row still claims status ok in the summary');
    assert.ok(codes(ec).includes('EXTRACTION_INCOMPLETE'), JSON.stringify(codes(ec)));
    const msg1 = (ec.failures ?? []).map((f) => f.message).join(' | ');
    assert.match(msg1, /未登记提取/, `unregistered source must be reported: ${msg1}`);

    // (2) both sources have bare status-only rows: nothing is missing, but every
    // per-source meta/blocks/hash/extractor requirement must fail.
    await write(env.runDir, INDEX_REL, claimsJsonl([{ sourceId: 'S001', status: 'ok' }, { sourceId: 'S002', status: 'ok' }]));
    res = await evalExtract(env, [{ type: 'extraction-complete' }, { type: 'extraction-integrity' }]);
    ec = checkOf(res, 'extraction-complete');
    ei = checkOf(res, 'extraction-integrity');
    assert.equal(ec.ok, false);
    assert.equal(ec.scope.missing, 0);
    assert.ok(codes(ec).includes('EXTRACTION_INCOMPLETE'), JSON.stringify(codes(ec)));
    const msg2 = (ec.failures ?? []).map((f) => f.message).join(' | ');
    assert.match(msg2, /builtin-text/, `builtin source must require builtin-text extractor: ${msg2}`);
    assert.match(msg2, /blocks\/meta|blocks/, `missing blocks/meta hash registration must be reported: ${msg2}`);
    assert.equal(ei.ok, false);
    assert.ok(codes(ei).includes('EXTRACTION_INCOMPLETE'), JSON.stringify(codes(ei)));

    // (3) malformed index → EXTRACTION_INCOMPLETE (never silently skipped)
    await write(env.runDir, INDEX_REL, '{"sourceId":"S001"\n');
    res = await evalExtract(env, [{ type: 'extraction-integrity' }]);
    ei = checkOf(res, 'extraction-integrity');
    assert.equal(ei.ok, false);
    assert.ok(codes(ei).includes('EXTRACTION_INCOMPLETE'), JSON.stringify(codes(ei)));
  } finally {
    await cleanupWorkspace(env.ws);
  }
});

test('extraction hardening: tampered blocks or meta hash fail integrity + complete; index rows without meta/blocks files fail', async () => {
  const env = await extractEnv();
  try {
    const blocksAbs = path.join(env.runDir, 'extraction', 'S001', 'blocks.jsonl');
    const metaAbs = path.join(env.runDir, 'extraction', 'S002', 'meta.json');
    const blocksOriginal = await readFile(blocksAbs, 'utf8');
    const metaOriginal = await readFile(metaAbs, 'utf8');

    // (a) blocks tampered after registration → hash binding fails both gates
    await writeFile(blocksAbs, '{"anchor":"L1-L1","kind":"text","text":"篡改后的块"}\n', 'utf8');
    let res = await evalExtract(env, [{ type: 'extraction-integrity' }, { type: 'extraction-complete' }]);
    let ei = checkOf(res, 'extraction-integrity');
    let ec = checkOf(res, 'extraction-complete');
    assert.equal(ei.ok, false);
    assert.ok(codes(ei).includes('EXTRACTION_INCOMPLETE'), JSON.stringify(codes(ei)));
    assert.ok(ei.scope.mismatched >= 1, `expected mismatched>=1, got ${ei.scope.mismatched}`);
    assert.match((ei.failures ?? []).map((f) => f.message).join(' | '), /S001|blocks/);
    assert.equal(ec.ok, false);
    assert.ok(codes(ec).includes('EXTRACTION_INCOMPLETE'), JSON.stringify(codes(ec)));
    await writeFile(blocksAbs, blocksOriginal, 'utf8');

    // (b) meta.json tampered (status/issue changed → sha mismatch) → integrity fails
    const meta = JSON.parse(metaOriginal);
    meta.status = 'partial';
    meta.issues = [{ code: 'LOW_QUALITY', detail: '被篡改' }];
    await writeFile(metaAbs, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
    res = await evalExtract(env, [{ type: 'extraction-integrity' }]);
    ei = checkOf(res, 'extraction-integrity');
    assert.equal(ei.ok, false);
    assert.ok(codes(ei).includes('EXTRACTION_INCOMPLETE'), JSON.stringify(codes(ei)));
    assert.ok(ei.scope.mismatched >= 1);
    assert.match((ei.failures ?? []).map((f) => f.message).join(' | '), /meta/);
    await writeFile(metaAbs, metaOriginal, 'utf8');

    // (c) restore → passes again (no sticky failure)
    res = await evalExtract(env, [{ type: 'extraction-integrity' }, { type: 'extraction-complete' }]);
    assert.equal(checkOf(res, 'extraction-integrity').ok, true, JSON.stringify(checkOf(res, 'extraction-integrity').failures));
    assert.equal(checkOf(res, 'extraction-complete').ok, true, JSON.stringify(checkOf(res, 'extraction-complete').failures));

    // (d) index row still registered but meta/blocks files removed → fail both
    const blocksAbs2 = path.join(env.runDir, 'extraction', 'S002', 'blocks.jsonl');
    const blocksS002 = await readFile(blocksAbs2, 'utf8');
    await rm(metaAbs, { force: true });
    await rm(blocksAbs2, { force: true });
    res = await evalExtract(env, [{ type: 'extraction-complete' }, { type: 'extraction-integrity' }]);
    ec = checkOf(res, 'extraction-complete');
    ei = checkOf(res, 'extraction-integrity');
    assert.equal(ec.ok, false, 'index row without meta/blocks files must fail');
    assert.ok(codes(ec).includes('EXTRACTION_INCOMPLETE'), JSON.stringify(codes(ec)));
    assert.equal(ei.ok, false);
    assert.ok(codes(ei).includes('EXTRACTION_INCOMPLETE'), JSON.stringify(codes(ei)));
    assert.ok(ei.scope.mismatched >= 2, `meta+blocks missing → at least 2 mismatches, got ${ei.scope.mismatched}`);
    await writeFile(metaAbs, metaOriginal, 'utf8');
    await writeFile(blocksAbs2, blocksS002, 'utf8');
  } finally {
    await cleanupWorkspace(env.ws);
  }
});

test('extraction hardening: failed/low_quality source requires a failed/uncertain coverage unit + gap (state↔status mapping); missing mapping fails closed', async () => {
  const env = await extractEnv();
  try {
    // Turn S002 into a genuine failed builtin row: index status=failed, meta status=failed,
    // metaSha256 recomputed; blocks/normalized remain hash-consistent.
    const metaAbs = path.join(env.runDir, 'extraction', 'S002', 'meta.json');
    const meta = JSON.parse(await readFile(metaAbs, 'utf8'));
    meta.status = 'failed';
    meta.issues = [{ code: 'LOW_QUALITY', detail: 'fixture: 提取失败' }];
    await writeFile(metaAbs, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
    const newMetaSha = await hashFile(metaAbs);
    const idxRows = await readIndexRows(env.runDir);
    const failedRows = idxRows.map((r) => (r.sourceId === 'S002' ? { ...r, status: 'failed', metaSha256: newMetaSha } : r));
    await write(env.runDir, INDEX_REL, claimsJsonl(failedRows));

    const coverageDoc = (s002state) => JSON.stringify({
      schemaVersion: 2, kind: 'materials-workflow/coverage', runId: 'extract-hard-0001', revision: 2,
      units: [
        { unitId: 'SRC-001', type: 'file', sourceId: 'S001', state: 'used', refs: [{ claimId: 'C001' }] },
        { unitId: 'SRC-002', type: 'file', sourceId: 'S002', state: s002state, refs: [], gapId: 'G-0001' },
      ],
      stats: { total: 2, covered: s002state === 'failed' ? 1 : 2 },
    });
    const gapDoc = JSON.stringify({
      gaps: [{ id: 'G-0001', kind: 'unit-failed', severity: 'major', status: 'open', unitIds: ['SRC-002'], sourceIds: ['S002'] }],
    });

    // (a) failed source mapped to a failed coverage unit + major gap → passes
    await write(env.runDir, 'ledger/coverage.json', coverageDoc('failed'));
    await write(env.runDir, 'ledger/gaps.json', gapDoc);
    let res = await evalExtract(env, [{ type: 'extraction-complete' }]);
    let ec = checkOf(res, 'extraction-complete');
    assert.equal(ec.ok, true, JSON.stringify(ec.failures));
    assert.equal(ec.scope.failed, 1);
    assert.equal(ec.scope.ok, 1);

    // (b) failed source mapped to a used unit → fail (no failed/uncertain unit covers it)
    await write(env.runDir, 'ledger/coverage.json', coverageDoc('used'));
    res = await evalExtract(env, [{ type: 'extraction-complete' }]);
    ec = checkOf(res, 'extraction-complete');
    assert.equal(ec.ok, false);
    assert.ok(codes(ec).includes('EXTRACTION_INCOMPLETE'), JSON.stringify(codes(ec)));
    assert.match((ec.failures ?? []).map((f) => f.message).join(' | '), /failed\/uncertain 单元/);

    // (c) failed unit but no gap → fail (missing gaps doc treated as no gaps)
    await write(env.runDir, 'ledger/coverage.json', coverageDoc('failed'));
    await rm(path.join(env.runDir, 'ledger', 'gaps.json'), { force: true });
    res = await evalExtract(env, [{ type: 'extraction-complete' }]);
    ec = checkOf(res, 'extraction-complete');
    assert.equal(ec.ok, false, 'failed source without a gap must not pass');
    assert.ok(codes(ec).includes('EXTRACTION_INCOMPLETE'), JSON.stringify(codes(ec)));
    assert.match((ec.failures ?? []).map((f) => f.message).join(' | '), /缺少关联缺口/);

    // (d) gap exists but does not reference the source/unit → still fails
    await write(env.runDir, 'ledger/gaps.json', JSON.stringify({ gaps: [{ id: 'G-0001', kind: 'unit-failed', severity: 'major', status: 'open', sourceIds: ['S001'], unitIds: ['SRC-001'] }] }));
    res = await evalExtract(env, [{ type: 'extraction-complete' }]);
    ec = checkOf(res, 'extraction-complete');
    assert.equal(ec.ok, false);
    assert.ok(codes(ec).includes('EXTRACTION_INCOMPLETE'), JSON.stringify(codes(ec)));
  } finally {
    await cleanupWorkspace(env.ws);
  }
});

test('extraction hardening: empty/missing manifest fails closed (no vacuous pass on 0 sources)', async () => {
  const env = await extractEnv();
  try {
    const manifestAbs = path.join(env.runDir, '00_intake', 'manifest.jsonl');
    const manifestOriginal = await readFile(manifestAbs, 'utf8');
    // 0 manifest entries: contract alone would return ok:true; the gate must fail.
    await writeFile(manifestAbs, '', 'utf8');
    let res = await evalExtract(env, [{ type: 'extraction-complete' }]);
    let ec = checkOf(res, 'extraction-complete');
    assert.equal(ec.ok, false, 'empty manifest must not vacuously pass extraction-complete');
    assert.ok(codes(ec).includes('EXTRACTION_INCOMPLETE'), JSON.stringify(codes(ec)));
    // missing manifest: fail closed with EXTRACTION_INCOMPLETE too
    await rm(manifestAbs, { force: true });
    res = await evalExtract(env, [{ type: 'extraction-complete' }]);
    ec = checkOf(res, 'extraction-complete');
    assert.equal(ec.ok, false);
    assert.ok(codes(ec).includes('EXTRACTION_INCOMPLETE'), JSON.stringify(codes(ec)));
    // restore → passes again (extraction index was never touched)
    await writeFile(manifestAbs, manifestOriginal, 'utf8');
    res = await evalExtract(env, [{ type: 'extraction-complete' }]);
    ec = checkOf(res, 'extraction-complete');
    assert.equal(ec.ok, true, JSON.stringify(ec.failures));
  } finally {
    await cleanupWorkspace(env.ws);
  }
});
