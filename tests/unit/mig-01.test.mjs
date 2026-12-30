// TEST-MIG-01…05: v1 read-only compatibility, non-destructive idempotent
// migration, unsupported items, interruption/resume & concurrency, ownership
// & naming (handwritten requirements untouched, -legacy target, runId==req-id).
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile, writeFile, mkdir, readdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import {
  migrateRuns,
  verifyEvidence,
  getRunStatus,
  submitStage,
  approveStage,
  reviseRequirement,
  resumeRun,
  verifyAction,
  ledgerAction,
  taskAction,
} from '../../src/api.js';
import { hashFile } from '../../src/fsx.js';
import { scanV1Runs, verifyLegacyEvidence, LEGACY_WARNING, sanitizeRunId } from '../../src/migrate/index.js';
import {
  makeWorkspace,
  cleanupWorkspace,
  createV1Run,
  listFilesRel,
  write,
  readRunJson,
  OWNER,
  OTHER,
} from './helpers/ledger-fixtures.mjs';

const owner = { sessionId: OWNER, agentKind: 'main', source: 'tool' };

async function dirHashes(root) {
  const out = new Map();
  for (const rel of await listFilesRel(root)) {
    out.set(rel, await hashFile(path.join(root, ...rel.split('/'))));
  }
  return out;
}

const exists = (p) => existsSync(p);

test('TEST-MIG-01: v1 runs read-only — runs list shows legacy, status returns read-only view, all write actions reject LEGACY_RUN_READ_ONLY, v1 bytes unchanged, corrupt/unknown run listed unreadable', async () => {
  const ws = await makeWorkspace('mw-mig01-');
  try {
    const v1 = await createV1Run(ws, { runId: 'REQ-V1-001' });
    // corrupt + unknown schema runs
    await write(ws, 'runs/BROKEN/.workflow/state.json', '{ not json');
    await write(ws, 'runs/UNKNOWN/.workflow/state.json', JSON.stringify({ schemaVersion: 99, runId: 'UNKNOWN', stages: [] }));
    const before = await dirHashes(path.join(ws, 'runs'));
    // list: legacy + unreadable, none hidden
    const st = await getRunStatus(ws, {});
    assert.equal(st.ok, true);
    const legacy = st.runs.find((r) => r.runId === 'REQ-V1-001');
    assert.ok(legacy && legacy.legacy === true && legacy.readOnly === true, JSON.stringify(st.runs));
    const broken = st.runs.find((r) => r.runId === 'BROKEN');
    assert.ok(broken && broken.unreadable === true);
    const unknown = st.runs.find((r) => r.runId === 'UNKNOWN');
    assert.ok(unknown && unknown.unreadable === true, 'unknown schema shown unreadable, not silently dropped');
    // status read-only view
    const view = await getRunStatus(ws, { run: 'REQ-V1-001' });
    assert.equal(view.ok, true);
    assert.equal(view.legacy, true);
    assert.match(String(view.text), /只读/);
    assert.equal(view.runId, 'REQ-V1-001');
    // every write path rejects LEGACY_RUN_READ_ONLY
    const legacyErr = (e) => e.code === 'LEGACY_RUN_READ_ONLY';
    await assert.rejects(() => submitStage(ws, { run: 'REQ-V1-001', stage: 'understand', expectedRevision: 1, summary: 'x' }, owner, {}), legacyErr);
    await assert.rejects(() => approveStage(ws, { run: 'REQ-V1-001', expectedRevision: 1 }, async () => ({ decision: 'approve', optionId: 'approve', rawAnswer: '批准', note: '' }), owner, {}), legacyErr);
    await assert.rejects(() => reviseRequirement(ws, { run: 'REQ-V1-001', expectedRevision: 1, changes: { audience: 'x' }, reason: 'x' }, owner, {}), legacyErr);
    await assert.rejects(() => resumeRun(ws, { run: 'REQ-V1-001', expectedRevision: 1 }, { sessionId: OTHER, agentKind: 'main', source: 'tool' }, {}), legacyErr);
    await assert.rejects(() => verifyAction(ws, { run: 'REQ-V1-001', action: 'next' }, owner, {}), legacyErr);
    await assert.rejects(() => taskAction(ws, { run: 'REQ-V1-001', action: 'create', tasks: [{ kind: 'write', title: 'x', stageId: 'draft', outputContract: { artifacts: ['30_draft/x.md'] } }] }, owner), legacyErr);
    await assert.rejects(() => ledgerAction(ws, { run: 'REQ-V1-001', action: 'enumerate' }, owner), legacyErr);
    await assert.rejects(() => ledgerAction(ws, { run: 'REQ-V1-001', action: 'summary' }, owner), legacyErr);
    await assert.rejects(() => taskAction(ws, { run: 'REQ-V1-001', action: 'status' }, owner), legacyErr);
    // v1 files byte-identical after all rejected writes
    const after = await dirHashes(path.join(ws, 'runs'));
    for (const [rel, sha] of before) assert.equal(after.get(rel), sha, `v1 file changed: ${rel}`);
    assert.equal(after.size, before.size);
    // direct scan helper
    const scanned = await scanV1Runs(ws);
    assert.equal(scanned.find((r) => r.runId === 'REQ-V1-001').v1, true);
    assert.equal(scanned.find((r) => r.runId === 'BROKEN').unreadable, true);
    assert.equal(exists(path.join(ws, '_dsh')), false, 'read paths never create _dsh');
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('TEST-MIG-02: dry-run writes nothing; migrate creates read-only v2 archive + legacy requirement/deliverable/evidence; v1 runs/ intact; rerun idempotent skip; legacy evidence verify passes', async () => {
  const ws = await makeWorkspace('mw-mig02-');
  try {
    const v1 = await createV1Run(ws, { runId: 'REQ-V1-001' });
    const runsBefore = await dirHashes(path.join(ws, 'runs'));
    // ---- dry-run: no writes at all ----
    const dry = await migrateRuns(ws, { dryRun: true });
    assert.equal(dry.dryRun, true);
    assert.equal(dry.runs.length, 1);
    assert.equal(dry.runs[0].status, 'planned');
    assert.equal(dry.runs[0].targetId, 'req-v1-001');
    assert.equal(dry.runs[0].deliverablePublished, true);
    assert.equal(exists(path.join(ws, '_dsh')), false, 'dry-run must not create _dsh');
    assert.equal(exists(path.join(ws, 'requirements')), false);
    assert.equal(exists(path.join(ws, 'deliverables')), false);
    assert.equal(exists(path.join(ws, 'evidence')), false);
    // ---- real migrate ----
    const rep = await migrateRuns(ws, {});
    assert.equal(rep.runs.length, 1);
    const row = rep.runs[0];
    assert.equal(row.status, 'migrated');
    assert.equal(row.sourceRunId, 'REQ-V1-001');
    assert.equal(row.targetId, 'req-v1-001');
    assert.equal(row.deliverablePublished, true);
    const runDir = path.join(ws, '_dsh', 'runs', 'req-v1-001');
    const state = await readRunJson(runDir, '.workflow/state.json');
    assert.equal(state.schemaVersion, 2);
    assert.equal(state.kind, 'materials-workflow/run');
    assert.equal(state.runId, 'req-v1-001');
    assert.equal(state.requirementId, 'req-v1-001');
    assert.equal(state.status, 'completed');
    assert.equal(state.readOnly, true);
    assert.equal(state.legacy, true);
    assert.equal(state.ownerSessionId, null);
    assert.equal(state.migratedFrom.runId, 'REQ-V1-001');
    assert.match(state.migratedFrom.stateSha256, /^[0-9a-f]{64}$/);
    assert.equal(state.migratedFrom.legacyPath, 'runs/REQ-V1-001');
    assert.equal(state.stages.length, 6);
    assert.equal(state.stages.every((s) => s.status === 'done'), true);
    assert.equal(state.currentStageIndex, 6);
    assert.equal(state.currentStageIndex, state.stages.length);
    assert.equal(state.deliverable.file, 'deliverable.md');
    assert.equal(state.deliverable.format, 'md');
    assert.equal(state.deliverable.sha256, v1.deliverable.sha256);
    assert.equal(state.deliverable.path, 'deliverables/req-v1-001/deliverable.md');
    assert.equal(state.approvalRecords.length, 1);
    assert.equal(state.approvalRecords[0].legacy, true);
    assert.equal(state.approvalRecords[0].subjectHash, null);
    assert.equal(state.outcome.humanApproval, 'approved');
    assert.equal(state.outcome.acceptanceMet, false);
    // legacy snapshots in .workflow
    assert.equal(await exists(path.join(runDir, '.workflow', 'legacy-state.v1.json')), true);
    assert.equal(await exists(path.join(runDir, '.workflow', 'legacy-requirement.v1.json')), true);
    assert.equal(await exists(path.join(runDir, '.workflow', 'legacy-definition.v1.json')), true);
    assert.equal(await exists(path.join(runDir, '.workflow', 'legacy-VERIFICATION.json')), true);
    assert.equal(await exists(path.join(runDir, '.workflow', 'legacy-VERIFY.md')), true);
    assert.equal(await exists(path.join(runDir, 'migration.json')), true);
    // legacy requirement: migrated, non-startable
    const req = await readRunJson(path.join(ws), 'requirements/req-v1-001.json');
    assert.equal(req.schemaVersion, 2);
    assert.equal(req.kind, 'materials-workflow/requirement');
    assert.equal(req.id, 'req-v1-001');
    assert.equal(req.migrated, true);
    assert.deepEqual(req.acceptance, []);
    assert.equal(req.provenance.legacy, 'v0.1-migrated');
    // runId == req-id invariant
    assert.equal(state.runId, req.id);
    assert.equal(state.requirementId, req.id);
    assert.equal(path.basename(runDir), req.id);
    // deliverable copied into deliverables/<target>/ single file, bytes equal
    const delivDir = path.join(ws, 'deliverables', 'req-v1-001');
    assert.deepEqual(await readdir(delivDir), ['deliverable.md']);
    assert.equal(await hashFile(path.join(delivDir, 'deliverable.md')), v1.deliverable.sha256);
    // legacy evidence pack
    const evDir = path.join(ws, 'evidence', 'req-v1-001');
    const manifest = JSON.parse(await readFile(path.join(evDir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.kind, 'materials-workflow/proof-pack');
    assert.equal(manifest.status, 'legacy');
    assert.equal(manifest.reqId, 'req-v1-001');
    assert.equal(manifest.acceptance.met, 0);
    assert.equal(manifest.acceptance.metAll, false);
    assert.equal(manifest.deliverable.sha256, v1.deliverable.sha256);
    assert.equal(manifest.humanApproval, 'approved');
    assert.equal(manifest.legacy.sourceRunId, 'REQ-V1-001');
    assert.equal(manifest.evidenceFiles.every((f) => typeof f.sha256 === 'string'), true);
    assert.ok(manifest.evidenceFiles.some((f) => f.path === 'legacy/VERIFICATION.json'));
    assert.ok(manifest.evidenceFiles.some((f) => f.path === 'legacy/VERIFY.md'));
    assert.ok(manifest.evidenceFiles.some((f) => f.path === 'legacy/state.v1.json'));
    const reportMd = await readFile(path.join(evDir, 'report.md'), 'utf8');
    assert.ok(reportMd.includes(LEGACY_WARNING), 'legacy warning must be at the top of report.md');
    assert.ok(reportMd.includes('未经 v0.2 独立验证'));
    const html = await readFile(path.join(evDir, 'report.html'), 'utf8');
    assert.ok(html.includes('v0.1 迁移归档'));
    assert.equal(await exists(path.join(evDir, 'legacy', 'VERIFICATION.json')), true);
    assert.equal(await exists(path.join(evDir, 'legacy', 'VERIFY.md')), true);
    // migration report file
    const migDir = path.join(ws, '_dsh', 'migrations');
    const files = await readdir(migDir);
    assert.ok(files.some((n) => n.endsWith('-req-v1-001.json')));
    const migReport = JSON.parse(await readFile(path.join(migDir, files.find((n) => n.endsWith('-req-v1-001.json'))), 'utf8'));
    assert.equal(migReport.targetId, 'req-v1-001');
    assert.equal(migReport.deliverablePublished, true);
    // v1 runs/ untouched byte-for-byte
    const runsAfter = await dirHashes(path.join(ws, 'runs'));
    for (const [rel, sha] of runsBefore) assert.equal(runsAfter.get(rel), sha, `v1 source changed: ${rel}`);
    assert.equal(runsAfter.size, runsBefore.size);
    // legacy evidence verify passes
    const ev = await verifyEvidence(ws, 'req-v1-001');
    assert.equal(ev.ok, true, JSON.stringify(ev.issues));
    assert.equal(ev.legacy, true);
    assert.equal(ev.exitCode, 0);
    assert.equal(ev.status, 'legacy');
    // deep skips re-run for legacy
    const deep = await verifyEvidence(ws, 'req-v1-001', { deep: true });
    assert.equal(deep.ok, true, JSON.stringify(deep.issues));
    assert.equal(deep.deepSkipped, true);
    // status/read view works on the migrated v2 legacy archive itself (not the
    // case-insensitively-shadowed v1 dir) and is marked read-only legacy.
    const st = await getRunStatus(ws, { run: 'req-v1-001' });
    assert.equal(st.runId, 'req-v1-001');
    assert.equal(st.legacy, true, 'status must resolve the migrated legacy archive');
    assert.equal(st.readOnly, true);
    const listed = await getRunStatus(ws, {});
    const arch = listed.runs.find((r) => r.runId === 'req-v1-001');
    assert.ok(arch && arch.legacy === false, 'migrated archive is a v2 legacy archive, not the v1 dir');
    const ev2 = await verifyEvidence(ws, 'req-v1-001');
    assert.equal(ev2.ok, true, JSON.stringify(ev2.issues));
    // idempotent rerun: skipped, nothing rewritten
    const evManifestSha = await hashFile(path.join(evDir, 'manifest.json'));
    const rep2 = await migrateRuns(ws, {});
    assert.equal(rep2.runs[0].status, 'skipped');
    assert.equal(rep2.summary.skipped, 1);
    assert.equal(await hashFile(path.join(evDir, 'manifest.json')), evManifestSha, 'rerun does not rewrite evidence');
    assert.equal((await dirHashes(path.join(ws, 'runs'))).size, runsBefore.size);
    assert.equal(rep2.summary.migrated, 0);
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('TEST-MIG-03: unsupported items — xlsx/txt deliverables not published and reported; corrupt/unknown state reported as issue without crashing; legacy VERIFICATION copied; legacy evidence verify passes', async () => {
  const ws = await makeWorkspace('mw-mig03-');
  try {
    const xlsx = await createV1Run(ws, { runId: 'XLSX-RUN', format: 'xlsx', deliverablePath: '50_final/deliverable.xlsx', deliverableText: 'not-really-xlsx' });
    await createV1Run(ws, { runId: 'TXT-RUN', format: 'txt', deliverablePath: '50_final/notes.txt', deliverableText: '纯文本交付物' });
    await createV1Run(ws, { runId: 'OK-RUN', format: 'md' });
    // corrupt / unknown v1 run
    await write(ws, 'runs/ZCORRUPT/.workflow/state.json', '{broken');
    await write(ws, 'runs/OK-RUN/00_intake/extra.txt', 'x');
    const rep = await migrateRuns(ws, {});
    const bySource = new Map(rep.runs.map((r) => [r.sourceRunId, r]));
    const xr = bySource.get('XLSX-RUN');
    assert.equal(xr.status, 'migrated');
    assert.equal(xr.targetId, 'xlsx-run');
    assert.equal(xr.deliverablePublished, false);
    assert.ok(xr.unsupported.some((u) => u.code === 'DELIVERABLE_FORMAT_UNSUPPORTED' && u.detail.includes('xlsx')));
    assert.ok(xr.deliverableNotPublished);
    const xstate = await readRunJson(path.join(ws, '_dsh', 'runs', 'xlsx-run'), '.workflow/state.json');
    assert.equal(xstate.deliverable, null);
    assert.equal(xstate.status, 'completed');
    assert.equal(exists(path.join(ws, 'deliverables', 'xlsx-run')), false, 'unsupported format must not be published');
    // legacy evidence for xlsx run still verifies (no deliverable expected)
    let xev = await verifyEvidence(ws, 'xlsx-run');
    assert.equal(xev.ok, true, JSON.stringify(xev.issues));
    // txt run: also not published
    const tr = bySource.get('TXT-RUN');
    assert.equal(tr.deliverablePublished, false);
    assert.ok(tr.unsupported.some((u) => u.code === 'DELIVERABLE_FORMAT_UNSUPPORTED'));
    assert.equal(exists(path.join(ws, 'deliverables', 'txt-run')), false);
    // corrupt run reported unreadable with issue, does not crash; others still migrate
    const zr = bySource.get('ZCORRUPT');
    assert.equal(zr.status, 'unreadable');
    assert.equal(rep.summary.unreadable, 1);
    assert.equal(bySource.get('OK-RUN').status, 'migrated');
    // v1 VERIFICATION.json copied into evidence legacy/ verbatim
    const legacyVer = await readFile(path.join(ws, 'evidence', 'ok-run', 'legacy', 'VERIFICATION.json'));
    const sourceVer = await readFile(path.join(ws, 'runs', 'OK-RUN', '.workflow', 'VERIFICATION.json'));
    assert.deepEqual(legacyVer, sourceVer);
    // humanApproval: no final approve → none, report warning
    const ev = await verifyEvidence(ws, 'ok-run');
    assert.equal(ev.ok, true, JSON.stringify(ev.issues));
    assert.equal(ev.humanApproval, 'approved');
    // tamper legacy evidence → verify fails with issue
    await writeFile(path.join(ws, 'evidence', 'ok-run', 'report.md'), 'tampered', 'utf8');
    const bad = await verifyEvidence(ws, 'ok-run');
    assert.equal(bad.ok, false);
    assert.ok(bad.issues.some((i) => i.file === 'report.md'));
    assert.equal(bad.exitCode, 3);
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('TEST-MIG-04: interrupted migration resumes (missing requirements/evidence/deliverables restored), orphan staging cleaned, concurrent migrate serialized by lock, evidence verify passes', async () => {
  const ws = await makeWorkspace('mw-mig04-');
  try {
    await createV1Run(ws, { runId: 'INT-RUN' });
    const first = await migrateRuns(ws, {});
    assert.equal(first.runs[0].status, 'migrated');
    const target = 'int-run';
    const runDir = path.join(ws, '_dsh', 'runs', target);
    // simulate crash windows: run dir + migration.json exist, but requirements/evidence/deliverables/partial state lost
    await rm(path.join(ws, 'requirements', `${target}.json`), { force: true });
    await rm(path.join(ws, 'evidence', target), { recursive: true, force: true });
    await rm(path.join(ws, 'deliverables', target), { recursive: true, force: true });
    await rm(path.join(runDir, 'migration.json'), { force: true });
    // orphan staging dir
    const orphan = path.join(ws, '_dsh', 'runs', '.tmp-migrate-int-run-deadbeef');
    await mkdir(orphan, { recursive: true });
    await writeFile(path.join(orphan, 'leftover.txt'), 'x', 'utf8');
    const rep = await migrateRuns(ws, {});
    assert.equal(rep.runs[0].status, 'resumed');
    assert.equal(rep.summary.resumed, 1);
    assert.ok(rep.issues.some((i) => i.code === 'STAGING_ORPHAN_CLEANED'));
    assert.equal(await exists(orphan), false, 'orphan staging dir cleaned');
    assert.equal(await exists(path.join(ws, 'requirements', `${target}.json`)), true);
    assert.equal(await exists(path.join(ws, 'deliverables', target, 'deliverable.md')), true);
    assert.equal(await exists(path.join(ws, 'evidence', target, 'manifest.json')), true);
    assert.equal(await exists(path.join(runDir, 'migration.json')), true);
    let ev = await verifyEvidence(ws, target);
    assert.equal(ev.ok, true, JSON.stringify(ev.issues));
    // source state changed after migration → conflict, never overwrite
    const v1StatePath = path.join(ws, 'runs', 'INT-RUN', '.workflow', 'state.json');
    const vs = JSON.parse(await readFile(v1StatePath, 'utf8'));
    vs.approvalRecords.push({ stageId: 'approval', decision: 'approve', note: 'changed after migration', at: '2026-12-30T00:00:00.000Z' });
    await writeFile(v1StatePath, JSON.stringify(vs, null, 2) + '\n', 'utf8');
    const changed = await migrateRuns(ws, {});
    const cr = changed.runs.find((r) => r.sourceRunId === 'INT-RUN');
    assert.equal(cr.status, 'conflict');
    assert.ok(cr.issues.some((i) => i.code === 'MIGRATION_SOURCE_CHANGED'));
    assert.equal(changed.summary.conflicts, 1);
    // restore source for concurrency test? use a second run for concurrent migration
    await createV1Run(ws, { runId: 'CONC-RUN-A' });
    await createV1Run(ws, { runId: 'CONC-RUN-B' });
    const [ra, rb] = await Promise.all([migrateRuns(ws, {}), migrateRuns(ws, {})]);
    for (const repc of [ra, rb]) {
      for (const id of ['conc-run-a', 'conc-run-b']) {
        const row = repc.runs.find((r) => r.targetId === id || r.sourceRunId === id.toUpperCase());
        if (row) assert.ok(['migrated', 'skipped', 'resumed'].includes(row.status), JSON.stringify(row));
      }
    }
    for (const id of ['conc-run-a', 'conc-run-b']) {
      assert.equal(await exists(path.join(ws, '_dsh', 'runs', id, '.workflow', 'state.json')), true);
      // eslint-disable-next-line no-await-in-loop
      const e = await verifyEvidence(ws, id);
      assert.equal(e.ok, true, `${id}: ${JSON.stringify(e.issues)}`);
    }
    // no duplicate migration target dirs (only historical runs + our targets; no .tmp leftover)
    const runDirs = (await readdir(path.join(ws, '_dsh', 'runs'), { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
    assert.equal(runDirs.filter((n) => n.startsWith('.tmp-')).length, 0);
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('TEST-MIG-05: ownership/naming — existing handwritten requirements/<id>.json never overwritten; occupied target uses -legacy; both occupied → conflict; unknown fields reported (raw copies preserved); runId==req-id', async () => {
  const ws = await makeWorkspace('mw-mig05-');
  try {
    assert.equal(sanitizeRunId('REQ-V1-001'), 'req-v1-001');
    assert.equal(sanitizeRunId('a'), 'v1-a');
    assert.equal(sanitizeRunId('Weird_ID.with dots'), 'weird-id-with-dots');
    // handwritten v1 requirement with same id as v1 run
    await write(ws, 'requirements/user-req.json', JSON.stringify({ schemaVersion: 1, id: 'user-req', title: '手写需求' }, null, 2) + '\n');
    const handwrittenBefore = await readFile(path.join(ws, 'requirements', 'user-req.json'));
    const v1 = await createV1Run(ws, { runId: 'user-req', extraState: { customUnknownStateField: { keep: true } }, extraRequirement: { customUnknownReqField: 'keep' }, extraDefinition: { customUnknownDefField: [1, 2] } });
    const rep = await migrateRuns(ws, {});
    const row = rep.runs.find((r) => r.sourceRunId === 'user-req');
    assert.equal(row.targetId, 'user-req-legacy', 'requirements/<id>.json occupied → target uses -legacy');
    // handwritten requirement untouched
    assert.deepEqual(await readFile(path.join(ws, 'requirements', 'user-req.json')), handwrittenBefore);
    // new target requirement created with runId==req-id
    const req = await readRunJson(ws, 'requirements/user-req-legacy.json');
    assert.equal(req.id, 'user-req-legacy');
    assert.equal(req.migrated, true);
    const state = await readRunJson(path.join(ws, '_dsh', 'runs', 'user-req-legacy'), '.workflow/state.json');
    assert.equal(state.runId, 'user-req-legacy');
    assert.equal(state.requirementId, 'user-req-legacy');
    // unknown fields reported per file, raw copies preserved
    assert.ok(row.unknownFields.some((u) => u.file.endsWith('state.json') && u.fields.includes('customUnknownStateField')));
    assert.ok(row.unknownFields.some((u) => u.file.endsWith('requirement.json') && u.fields.includes('customUnknownReqField')));
    assert.ok(row.unknownFields.some((u) => u.file.endsWith('definition.json') && u.fields.includes('customUnknownDefField')));
    const rawDef = JSON.parse(await readFile(path.join(ws, '_dsh', 'runs', 'user-req-legacy', '.workflow', 'legacy-definition.v1.json'), 'utf8'));
    assert.deepEqual(rawDef.customUnknownDefField, [1, 2]);
    const rawState = JSON.parse(await readFile(path.join(ws, '_dsh', 'runs', 'user-req-legacy', '.workflow', 'legacy-state.v1.json'), 'utf8'));
    assert.deepEqual(rawState.customUnknownStateField, { keep: true });
    const rawReq = JSON.parse(await readFile(path.join(ws, '_dsh', 'runs', 'user-req-legacy', '.workflow', 'legacy-requirement.v1.json'), 'utf8'));
    assert.equal(rawReq.customUnknownReqField, 'keep');
    // evidence verify passes with unknown fields preserved
    const ev = await verifyEvidence(ws, 'user-req-legacy');
    assert.equal(ev.ok, true, JSON.stringify(ev.issues));
    // both candidate targets occupied by unrelated data → conflict, no overwrite
    const occupied = await createV1Run(ws, { runId: 'CLASH-RUN' });
    await write(ws, 'requirements/clash-run.json', '{"handwritten":true}\n');
    await mkdir(path.join(ws, '_dsh', 'runs', 'clash-run-legacy'), { recursive: true });
    const clashReqBefore = await readFile(path.join(ws, 'requirements', 'clash-run.json'), 'utf8');
    const rep2 = await migrateRuns(ws, {});
    const cr = rep2.runs.find((r) => r.sourceRunId === 'CLASH-RUN');
    assert.equal(cr.status, 'conflict');
    assert.equal(cr.targetId, null);
    assert.ok(cr.issues.some((i) => i.code === 'MIGRATION_CONFLICT'));
    assert.equal(await readFile(path.join(ws, 'requirements', 'clash-run.json'), 'utf8'), clashReqBefore);
    assert.equal(exists(path.join(ws, 'requirements', 'clash-run-legacy.json')), false);
    assert.equal(exists(path.join(ws, '_dsh', 'runs', 'clash-run', '.workflow', 'state.json')), false);
    // v1 source remains
    assert.equal(exists(path.join(ws, 'runs', 'CLASH-RUN', '.workflow', 'state.json')), true);
    void occupied;
    void v1;
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('TEST-MIG-06: migrated legacy archive is strictly read-only — every write/ledger/task action rejects LEGACY_RUN_READ_ONLY BEFORE lock/recovery (no state/events/evidence bytes changed), status not stale, evidence verify stays green', async () => {
  const ws = await makeWorkspace('mw-mig06-');
  try {
    await createV1Run(ws, { runId: 'REQ-V1-006' });
    const rep = await migrateRuns(ws, {});
    assert.equal(rep.runs[0].status, 'migrated');
    const target = 'req-v1-006';
    const owner = { sessionId: OWNER, agentKind: 'main', source: 'tool' };
    const other = { sessionId: OTHER, agentKind: 'main', source: 'tool' };
    const askHuman = async () => ({ decision: 'approve', optionId: 'approve', rawAnswer: '批准并继续', note: 'x' });
    askHuman.via = 'userQuestions';
    let st = await getRunStatus(ws, { run: target });
    assert.equal(st.legacy, true);
    assert.equal(st.readOnly, true);
    assert.equal(st.evidence.stale, false, 'legacy archive evidence must not be reported stale');
    assert.deepEqual(st.evidence.reasons, []);

    const filesOf = async () => {
      const out = new Map();
      for (const root of [
        path.join(ws, '_dsh', 'runs', target),
        path.join(ws, 'evidence', target),
        path.join(ws, 'deliverables', target),
      ]) {
        for (const rel of await listFilesRel(root)) out.set(`${root.replace(ws, '')}/${rel}`, await hashFile(path.join(root, ...rel.split('/'))));
      }
      out.set(`requirements/${target}.json`, await hashFile(path.join(ws, 'requirements', `${target}.json`)));
      return out;
    };
    const before = await filesOf();
    const legacy = (e) => e?.code === 'LEGACY_RUN_READ_ONLY';
    const attempts = [
      ['submit', () => submitStage(ws, { run: target, stage: 'approval', expectedRevision: 1, summary: 'x' }, owner, {})],
      ['approve', () => approveStage(ws, { run: target, stage: 'approval', expectedRevision: 1 }, askHuman, owner, {})],
      ['revise', () => reviseRequirement(ws, { run: target, expectedRevision: 1, changes: { audience: 'x' }, reason: 'x' }, owner, {})],
      ['resume', () => resumeRun(ws, { run: target, expectedRevision: 1 }, other, {})],
      ['verify-claim', () => verifyAction(ws, { run: target, action: 'claim' }, owner, {})],
      ['ledger-write', () => ledgerAction(ws, { run: target, action: 'mark-bulk', marks: [{ unitId: 'SRC-001', state: 'used', reason: 'x' }] }, owner, {})],
      ['ledger-read', () => ledgerAction(ws, { run: target, action: 'summary' }, owner, {})],
      ['task-create', () => taskAction(ws, { run: target, action: 'create', tasks: [{ kind: 'write', title: 'x', stageId: 'draft', outputContract: { artifacts: ['30_draft/x.md'] } }] }, owner, {})],
      ['task-status', () => taskAction(ws, { run: target, action: 'status' }, owner, {})],
    ];
    for (const [label, fn] of attempts) {
      // eslint-disable-next-line no-await-in-loop
      await assert.rejects(fn, legacy, `${label} must reject migrated legacy archive`);
    }
    const after = await filesOf();
    assert.equal(after.size, before.size);
    for (const [k, v] of before) assert.equal(after.get(k), v, `migrated archive file changed by rejected write: ${k}`);
    const ev = await verifyEvidence(ws, target);
    assert.equal(ev.ok, true, JSON.stringify(ev.issues));
    assert.equal(ev.legacy, true);
    st = await getRunStatus(ws, { run: target });
    assert.equal(st.legacy, true);
    assert.equal(st.evidence.stale, false);
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('TEST-MIG-07: migration never silently skips a corrupt target archive (conflict + issue, bytes untouched); deleting required legacy state fields makes the archive unreadable instead of passing lax validation', async () => {
  const ws = await makeWorkspace('mw-mig07-');
  try {
    await createV1Run(ws, { runId: 'REQ-V1-007' });
    const first = await migrateRuns(ws, {});
    assert.equal(first.runs[0].status, 'migrated');
    const target = 'req-v1-007';
    const reportPath = path.join(ws, 'evidence', target, 'report.md');
    const goodReport = await readFile(reportPath, 'utf8');
    await writeFile(reportPath, `${goodReport}\n篡改的证明报告\n`, 'utf8');
    const corruptSha = await hashFile(reportPath);
    const second = await migrateRuns(ws, {});
    const row = second.runs.find((r) => r.sourceRunId === 'REQ-V1-007');
    assert.equal(row.status, 'conflict');
    assert.ok((row.issues ?? []).some((i) => i.code === 'MIGRATION_TARGET_EVIDENCE_CORRUPT'), JSON.stringify(row.issues));
    assert.equal(await hashFile(reportPath), corruptSha, 'corrupt evidence must not be overwritten by a skipped migration');

    // Delete an essential legacy state field: the archive must be RUN_UNREADABLE,
    // never pass a lax legacy validation path.
    const stateFile = path.join(ws, '_dsh', 'runs', target, '.workflow', 'state.json');
    const state = JSON.parse(await readFile(stateFile, 'utf8'));
    delete state.hashes;
    delete state.actors;
    delete state.budget;
    await writeFile(stateFile, JSON.stringify(state, null, 2) + '\n', 'utf8');
    await assert.rejects(() => getRunStatus(ws, { run: target }), (e) => e?.code === 'RUN_UNREADABLE');
  } finally {
    await cleanupWorkspace(ws);
  }
});
