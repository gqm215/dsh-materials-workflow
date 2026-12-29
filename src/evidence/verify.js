/**
 * Proof-pack self-verification (spec §7.5.4, shallow mode).
 *
 * Checks: manifest schema; evidenceFiles cover every file in evidence/<req-id>/
 * (except manifest itself) with matching bytes/sha256; status/sealedAt/
 * generatedFromRevision/dataRevisions align with state; report.md/report.html
 * regenerated from machine JSON match disk; requirements hash chain;
 * deliverables clean + hash == state.deliverable == artifacts.json;
 * evidence/ and deliverables/ disjoint.
 *
 * Never modifies files or state. Deep re-runs (claims/gates/validators) are
 * PR-10; this shallow verification is what publish recovery/status use.
 */

import path from 'node:path';
import { readFile, stat } from 'node:fs/promises';
import { hashFile, listFiles, readJsonIfExists } from '../fsx.js';
import { RUN_PATHS } from '../constants.js';
import { nowIso } from '../time.js';
import { loadRunForRead } from '../run/resolve.js';
import { buildEvidenceFiles, manifestFileOf } from './build.js';
import { deepEqual } from '../run/util.js';

function issue(file, reason, expectedSha256 = null, actualSha256 = null) {
  return { file, reason, expectedSha256, actualSha256 };
}

async function shaOrNull(file) {
  try {
    return await hashFile(file);
  } catch {
    return null;
  }
}

/**
 * @param {object} input
 * @param {string} input.workspace
 * @param {object} input.record - `{runId, runDir, state, requirement, layout}`
 * @returns {Promise<{ok:boolean, issues:object[], status:string|null, checkedAt:string}>}
 */
export async function verifyEvidenceForRun({ workspace, record, now = null }) {
  const { runId, runDir, state, requirement, layout } = record;
  const issues = [];
  const evidenceDir = layout.evidenceDir;
  const manifestFile = manifestFileOf(evidenceDir);
  const manifest = await readJsonIfExists(manifestFile).catch(() => undefined);
  if (!manifest || typeof manifest !== 'object') {
    return { ok: false, issues: [issue('manifest.json', 'missing-or-unreadable')], status: null, checkedAt: now ?? nowIso(), runId, evidenceDir };
  }
  // --- manifest schema / run identity ---
  if (manifest.schemaVersion !== 2) issues.push(issue('manifest.json', 'schemaVersion-not-2'));
  if (manifest.kind !== 'materials-workflow/proof-pack') issues.push(issue('manifest.json', 'kind-invalid'));
  if (manifest.reqId !== runId || manifest.runId !== runId) issues.push(issue('manifest.json', 'run-identity-mismatch'));
  if (typeof manifest.generatedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(manifest.generatedAt)) issues.push(issue('manifest.json', 'generatedAt-invalid'));
  if (!Array.isArray(manifest.evidenceFiles) || manifest.evidenceFiles.length === 0) {
    issues.push(issue('manifest.json', 'evidenceFiles-missing'));
  }
  // --- state alignment ---
  if (manifest.generatedFromRevision !== state.revision) {
    issues.push(issue('manifest.json', `generatedFromRevision(${manifest.generatedFromRevision}) != state.revision(${state.revision})`));
  }
  if ((manifest.dataRevisions?.coverage ?? 0) !== (state.dataRevisions?.coverage ?? 0)) issues.push(issue('manifest.json', 'dataRevisions.coverage-mismatch'));
  if ((manifest.dataRevisions?.board ?? 0) !== (state.dataRevisions?.board ?? 0)) issues.push(issue('manifest.json', 'dataRevisions.board-mismatch'));
  if (state.status === 'completed') {
    if (manifest.status !== 'complete') issues.push(issue('manifest.json', `status(${manifest.status}) must be complete for completed run`));
    if (!manifest.sealedAt) issues.push(issue('manifest.json', 'sealedAt-missing-for-completed-run'));
    if (manifest.generatedFromRevision !== state.revision) issues.push(issue('manifest.json', 'completed-evidence-not-at-final-revision'));
    if (!deepEqual(manifest.deliverable ?? null, {
      path: `deliverables/${runId}/${state.deliverable?.file}`,
      file: state.deliverable?.file ?? null,
      bytes: state.deliverable?.bytes ?? null,
      sha256: state.deliverable?.sha256 ?? null,
      format: state.deliverable?.format ?? requirement?.deliverable?.format ?? null,
    })) {
      issues.push(issue('manifest.json', 'deliverable-binding-mismatch'));
    }
  } else {
    if (manifest.status === 'complete') issues.push(issue('manifest.json', 'sealed-evidence-for-active-run'));
    if (manifest.status !== 'in-progress') issues.push(issue('manifest.json', `status(${manifest.status}) must be in-progress for active run`));
    if (manifest.sealedAt) issues.push(issue('manifest.json', 'sealedAt-set-for-active-run'));
  }
  // humanApproval truthfulness vs state/approvals
  const approvalsFile = path.join(evidenceDir, 'approvals.json');
  const approvals = await readJsonIfExists(approvalsFile).catch(() => null);
  if (approvals) {
    if (manifest.humanApproval !== approvals.humanApproval) issues.push(issue('manifest.json', 'humanApproval-disagrees-with-approvals.json'));
    if (state.status === 'completed' && state.outcome && manifest.humanApproval !== state.outcome.humanApproval) {
      issues.push(issue('manifest.json', 'humanApproval-disagrees-with-state.outcome'));
    }
  }

  // --- evidence files coverage + hashes ---
  let actual = [];
  try {
    actual = await listFiles(evidenceDir, { recursive: true, allowMissing: true });
  } catch {
    actual = [];
  }
  const actualFiles = actual.filter((rel) => rel !== 'manifest.json').map((rel) => rel.replace(/\\/g, '/'));
  const declared = new Map((Array.isArray(manifest.evidenceFiles) ? manifest.evidenceFiles : []).map((e) => [String(e?.path), e]));
  const actualSet = new Set(actualFiles);
  for (const rel of actualFiles) {
    const entry = declared.get(rel);
    if (!entry) {
      issues.push(issue(rel, 'unexpected-file-not-in-manifest', null, await shaOrNull(path.join(evidenceDir, ...rel.split('/')))));
      continue;
    }
    const abs = path.join(evidenceDir, ...rel.split('/'));
    // eslint-disable-next-line no-await-in-loop -- small evidence set
    const actualSha = await shaOrNull(abs);
    if (actualSha !== entry.sha256) issues.push(issue(rel, 'sha256-mismatch', entry.sha256 ?? null, actualSha));
    if (Number.isInteger(entry.bytes)) {
      // eslint-disable-next-line no-await-in-loop
      const info = await stat(abs).catch(() => null);
      if (!info || info.size !== entry.bytes) issues.push(issue(rel, 'bytes-mismatch', String(entry.bytes), info ? String(info.size) : null));
    }
  }
  for (const rel of declared.keys()) {
    if (rel === 'manifest.json') continue;
    if (!actualSet.has(rel)) issues.push(issue(rel, 'declared-file-missing', declared.get(rel)?.sha256 ?? null, null));
  }
  // --- required layout files present ---
  for (const required of ['report.md', 'report.html', 'requirement-trace.json', 'coverage.json', 'claims.json', 'sources.json', 'conflicts.json', 'gaps.json', 'checks.json', 'verification.json', 'approvals.json', 'board.json', 'commands.json', 'artifacts.json', 'reproductions.json']) {
    if (!actualSet.has(required)) issues.push(issue(required, 'required-evidence-file-missing', null, null));
  }

  // --- requirements hash chain ---
  if (typeof state.hashes?.requirement !== 'string') issues.push(issue('state.hashes.requirement', 'missing'));
  if (manifest.requirementSha256 !== state.hashes?.requirement) issues.push(issue('manifest.json', 'requirementSha256-mismatch', state.hashes?.requirement ?? null, manifest.requirementSha256 ?? null));
  const reqFileSha = await shaOrNull(layout.requirementFile);
  if (reqFileSha === null) issues.push(issue(`requirements/${runId}.json`, 'missing', state.hashes?.requirement ?? null, null));
  else if (reqFileSha !== state.hashes?.requirement) issues.push(issue(`requirements/${runId}.json`, 'sha256-mismatch-with-state', state.hashes?.requirement ?? null, reqFileSha));
  const snapshotSha = await shaOrNull(path.join(runDir, RUN_PATHS.requirementSnapshot));
  if (snapshotSha !== null && state.hashes?.requirement && snapshotSha !== state.hashes.requirement) {
    issues.push(issue('.workflow/requirement.json', 'snapshot-sha256-mismatch-with-state', state.hashes.requirement, snapshotSha));
  }

  // --- deliverables clean check + hash chain ---
  const expectedDeliverable = state.deliverable?.file ?? requirement?.deliverable?.file ?? null;
  let deliverableFiles = [];
  try {
    deliverableFiles = (await listFiles(layout.deliverablesDir, { recursive: true, allowMissing: true })).map((p) => p.replace(/\\/g, '/'));
  } catch {
    deliverableFiles = [];
  }
  if (state.status === 'completed') {
    if (!state.deliverable) issues.push(issue('state.deliverable', 'missing-for-completed-run'));
    if (!expectedDeliverable || deliverableFiles.length !== 1 || deliverableFiles[0] !== expectedDeliverable) {
      issues.push(issue(`deliverables/${runId}/`, `file-set-mismatch:[${deliverableFiles.join(',')}]expected:[${expectedDeliverable}]`));
    }
    const delivAbs = path.join(layout.deliverablesDir, expectedDeliverable ?? '');
    const delivSha = await shaOrNull(delivAbs);
    if (delivSha === null) issues.push(issue(`deliverables/${runId}/${expectedDeliverable ?? '?'}`, 'missing', state.deliverable?.sha256 ?? null, null));
    else {
      if (delivSha !== state.deliverable?.sha256) issues.push(issue(`deliverables/${runId}/${expectedDeliverable}`, 'sha256-mismatch-with-state', state.deliverable?.sha256 ?? null, delivSha));
      if (manifest.deliverable?.sha256 !== delivSha) issues.push(issue('manifest.json', 'deliverable-sha256-mismatch', delivSha, manifest.deliverable?.sha256 ?? null));
      if (state.outcome?.deliverableSha256 !== delivSha) issues.push(issue('state.outcome', 'deliverableSha256-mismatch', delivSha, state.outcome?.deliverableSha256 ?? null));
      if (state.outcome?.candidateSha256 !== delivSha) issues.push(issue('state.outcome', 'candidateSha256-mismatch-with-deliverable', delivSha, state.outcome?.candidateSha256 ?? null));
    }
    // artifacts.json consistency
    const artifacts = await readJsonIfExists(path.join(evidenceDir, 'artifacts.json')).catch(() => null);
    if (artifacts) {
      if (artifacts.deliverable?.sha256 !== state.deliverable?.sha256) issues.push(issue('artifacts.json', 'deliverable-sha256-mismatch-with-state', state.deliverable?.sha256 ?? null, artifacts.deliverable?.sha256 ?? null));
      if (artifacts.candidate?.sha256 && state.deliverable && artifacts.candidate.sha256 !== state.deliverable.sha256) {
        issues.push(issue('artifacts.json', 'candidate-sha256-mismatch-with-deliverable', state.deliverable.sha256, artifacts.candidate.sha256));
      }
    }
  } else if (deliverableFiles.length > 0) {
    issues.push(issue(`deliverables/${runId}/`, 'deliverables-present-before-publish'));
  }
  // evidence/ and deliverables/ must be disjoint
  const evNorm = path.resolve(layout.evidenceDir);
  const delNorm = path.resolve(layout.deliverablesDir);
  if (evNorm === delNorm || evNorm.startsWith(delNorm + path.sep) || delNorm.startsWith(evNorm + path.sep)) {
    issues.push(issue('evidence/', 'evidence-deliverables-overlap'));
  }

  // --- regenerate report.md/report.html from machine data and compare ---
  const seal = manifest.status === 'complete';
  let rebuilt = null;
  try {
    rebuilt = await buildEvidenceFiles({
      workspace,
      runDir,
      layout,
      state,
      requirement,
      seal,
      generatedAt: manifest.generatedAt,
      sealedAt: manifest.sealedAt ?? null,
    });
  } catch (err) {
    issues.push(issue('report.md', `report-regeneration-failed:${err?.message ?? String(err)}`));
  }
  if (rebuilt) {
    for (const name of ['report.md', 'report.html']) {
      const diskSha = await shaOrNull(path.join(evidenceDir, name));
      const regen = rebuilt.files.find((f) => f.path === name);
      const declaredSha = declared.get(name)?.sha256 ?? null;
      if (regen && diskSha !== regen.sha256) {
        issues.push(issue(name, 'regenerated-report-mismatch', regen.sha256, diskSha ?? null));
      }
      if (declaredSha && regen && declaredSha !== regen.sha256) {
        issues.push(issue('manifest.json', `${name}-manifest-hash-disagrees-with-regenerated`, declaredSha, regen.sha256));
      }
    }
  }
  const ok = issues.length === 0;
  return {
    ok,
    issues,
    status: manifest.status ?? null,
    humanApproval: manifest.humanApproval ?? null,
    generatedFromRevision: manifest.generatedFromRevision ?? null,
    sealedAt: manifest.sealedAt ?? null,
    evidenceDir,
    checkedAt: now ?? nowIso(),
    runId,
    exitCode: ok ? 0 : 3,
  };
}

/** Public `verifyEvidence(workspace, runId)` (§2.3). */
export async function verifyEvidence(workspace, runId) {
  const record = await loadRunForRead(workspace, runId, { validate: null });
  if (record.v1) {
    return { ok: false, runId, issues: [issue('state.json', 'v1-run-legacy-read-only')], status: 'legacy', checkedAt: nowIso(), exitCode: 3 };
  }
  return verifyEvidenceForRun({ workspace, record });
}
