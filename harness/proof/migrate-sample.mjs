#!/usr/bin/env node
/**
 * G7 migration sample: builds a realistic v0.1 run fixture and runs the real
 * non-destructive migration, then verifies the migrated legacy archive through
 * the public API. Writes `harness/results/v0.2.0/migration-sample.json` and a
 * persistent sample workspace under `harness/results/v0.2.0/migration-workspaces/`.
 */
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createV1Run } from '../../tests/unit/helpers/ledger-fixtures.mjs';
import { migrateRuns, getRunStatus, verifyEvidence } from '../../src/api.js';
import { hashFile } from '../../src/fsx.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const RESULTS = path.join(ROOT, 'harness', 'results', 'v0.2.0');
const WS = path.join(RESULTS, 'migration-workspaces', 'v1-sample');

function fail(msg) {
  console.error(`MIGRATION SAMPLE FAILED: ${msg}`);
  process.exit(1);
}

async function snapshotHashes(root) {
  const out = {};
  const walk = async (dir, prefix = '') => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(path.join(dir, e.name), rel);
      else if (e.isFile()) out[rel] = await hashFile(path.join(dir, e.name));
    }
  };
  await walk(root);
  return out;
}

async function main() {
  fs.rmSync(WS, { recursive: true, force: true });
  fs.mkdirSync(WS, { recursive: true });
  await createV1Run(WS, { runId: 'REQ-V1-001', status: 'completed', format: 'md' });
  await createV1Run(WS, {
    runId: 'REQ-V1-002', status: 'completed', format: 'xlsx',
    deliverablePath: '50_final/score.xlsx', deliverableText: 'legacy-xlsx-bytes', withVerification: false, withVerifyMd: false,
  });
  const before = await snapshotHashes(path.join(WS, 'runs'));

  const dry = await migrateRuns(WS, { dryRun: true });
  if (fs.existsSync(path.join(WS, '_dsh', 'runs'))) fail('dry-run wrote _dsh/runs');
  const rep = await migrateRuns(WS, {});
  const after = await snapshotHashes(path.join(WS, 'runs'));
  const v1Intact = Object.keys(before).length === Object.keys(after).length
    && Object.entries(before).every(([k, v]) => after[k] === v);
  if (!v1Intact) fail('v1 runs/ changed during migration');

  const mdRun = rep.runs.find((r) => r.sourceRunId === 'REQ-V1-001');
  const xlsxRun = rep.runs.find((r) => r.sourceRunId === 'REQ-V1-002');
  if (!mdRun || mdRun.status !== 'migrated') fail(`MD migration not migrated: ${JSON.stringify(mdRun)}`);
  if (!xlsxRun || xlsxRun.status !== 'migrated' || xlsxRun.deliverablePublished === true) fail(`XLSX should migrate without publishing: ${JSON.stringify(xlsxRun)}`);
  if (fs.existsSync(path.join(WS, 'deliverables', 'req-v1-002'))) fail('xlsx deliverable was published');

  const status = await getRunStatus(WS, { run: 'req-v1-001' });
  if (status.legacy !== true || status.readOnly !== true) fail(`migrated status must be read-only legacy: ${JSON.stringify({ legacy: status.legacy, readOnly: status.readOnly })}`);
  const ev = await verifyEvidence(WS, 'req-v1-001');
  if (!ev.ok || ev.legacy !== true) fail(`legacy evidence verify failed: ${JSON.stringify(ev.issues)}`);
  const evStatus = await verifyEvidence(WS, 'req-v1-001');
  if (!evStatus.ok) fail('legacy status reconcile changed/broke evidence');
  const evDeep = await verifyEvidence(WS, 'req-v1-001', { deep: true });
  if (!evDeep.ok || evDeep.deepSkipped !== true) fail('legacy deep verify should skip replay and pass');

  const rep2 = await migrateRuns(WS, {});
  const idempotent = rep2.runs.every((r) => r.status === 'skipped');
  if (!idempotent) fail(`rerun not idempotent: ${JSON.stringify(rep2.runs)}`);

  const migrationDir = path.join(WS, '_dsh', 'migrations');
  const sampleReport = fs.readdirSync(migrationDir).filter((n) => n.endsWith('-req-v1-001.json')).sort()[0];
  if (!sampleReport) fail('migration report for req-v1-001 missing');
  const reportAbs = path.join(migrationDir, sampleReport);
  const doc = {
    schemaVersion: 2,
    kind: 'materials-workflow/migration-sample',
    generatedAt: new Date().toISOString(),
    workspace: path.relative(ROOT, WS).replaceAll('\\', '/'),
    sampleReport: path.relative(ROOT, reportAbs).replaceAll('\\', '/'),
    v1RunsIntact: v1Intact,
    migrated: rep.runs.map((r) => ({ sourceRunId: r.sourceRunId, targetId: r.targetId, status: r.status, deliverablePublished: r.deliverablePublished ?? null })),
    xlsxNotPublished: xlsxRun.deliverablePublished !== true,
    legacyStatus: { legacy: status.legacy, readOnly: status.readOnly },
    evidence: { shallow: ev.ok, deep: evDeep.ok, deepSkipped: evDeep.deepSkipped },
    idempotent,
    dryRunWroteNothing: dry.dryRun === true,
  };
  fs.writeFileSync(path.join(RESULTS, 'migration-sample.json'), JSON.stringify(doc, null, 2) + '\n', 'utf8');
  console.log(JSON.stringify({ ok: true, sampleReport: doc.sampleReport, workspace: doc.workspace }, null, 2));
}

main().catch((err) => { console.error(err?.stack ?? String(err)); process.exit(1); });
