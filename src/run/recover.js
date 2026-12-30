/**
 * Run recovery: journal roll-forward/roll-back + no-journal reconciliation
 * (spec §4.4, §4.4.2, §4.8).
 *
 * Called under the run lock before every control-plane write and by
 * `getRunStatus` when it detects an anomaly. Covers:
 *   - ordinary commits: state newer than journal => roll-forward (events,
 *     evidence, idempotency); state old => roll-back (journal + temp files)
 *   - publish commits: valid dest (hashes == journal.files) => roll-forward
 *     (seal evidence, write completed state, events, idempotency) — a valid
 *     publish is NEVER marked failed; dest missing/mismatched => approve-only
 *     state recorded, approval kept, retry via submit(publish); state already
 *     completed but dest drifted => drift event only, files untouched
 *   - no journal: requirements/idempotency-index restore, publish pending by
 *     dest+approval, evidence rebuild/re-seal, orphan staging cleanup
 *   - every recovery appends `run/recovered` when it changed something
 */

import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, stat } from 'node:fs/promises';
import {
  appendJsonl,
  hashFile,
  jsonText,
  listFiles,
  pathExists,
  readJsonIfExists,
  writeFileAtomic,
  writeJsonAtomic,
} from '../fsx.js';
import {
  appendEventsIdempotent,
  commit,
  movePublishFailed,
  readState,
  recover as journalRecover,
  removeJournal,
  writeState,
} from '../journal.js';
import { MaterialsError } from '../errors.js';
import { nowIso } from '../time.js';
import { RUN_PATHS, STAGING_ORPHAN_TTL_MS } from '../constants.js';
import { deepClone, hashCanonical, isSha256 } from './util.js';
import { evidenceHooks } from './evidence-hooks.js';
import { buildEvidenceForState, evidenceStatusFor } from '../evidence/build.js';
import { summarizeGaps, gapsInfoFor } from './subjects.js';
import { currentStage } from './stage-plan.js';
import { publishStageIndex } from './publish.js';
import { applyJournalIdempotency } from './idempotency.js';
import { startCandidateHash } from './requirement.js';
import { evaluateClean } from './clean-eval.js';
import { verifyFreshness } from './verify-freshness.js';
import { readBoard, listVerifyTasks } from './board-lite.js';

async function shaOrNull(file) {
  try {
    return await hashFile(file);
  } catch {
    return null;
  }
}

async function readTraceRows(runDir) {
  const doc = await readJsonIfExists(path.join(path.resolve(runDir), '50_final', 'traceability.json')).catch(() => null);
  return Array.isArray(doc?.rows) ? doc.rows : [];
}

function latestPublishApproval(state) {
  const list = (state.approvalRecords ?? []).filter((r) => r && r.decision === 'approve' && (r.gate === 'final' || (Array.isArray(r.confirms) && r.confirms.includes('final'))));
  return list.length > 0 ? list[list.length - 1] : null;
}

function humanApprovalFor(state, workflow, approval) {
  if (approval) {
    if (approval.decidedBy === 'human' && approval.actor?.via === 'userQuestions') return 'approved';
    if (approval.decidedBy === 'policy') return 'waived';
    return 'none';
  }
  const finalGate = (workflow?.stages ?? []).find((s) => s.kind === 'approval' && s.gate === 'final');
  return finalGate && (finalGate.policy ?? 'human') !== 'human' ? 'waived' : 'none';
}

/** Build the completed state from a state that is already at the publish stage (approval recorded). */
async function buildNoJournalCompletedState({ runDir, layout, state, requirement, workflow, approval, now }) {
  const next = deepClone(state);
  const pubIdx = publishStageIndex(next);
  if (pubIdx === -1) throw new MaterialsError('DEF_INVALID_SEQUENCE', { message: '流程缺少 builtin-publish 阶段' });
  for (let i = 0; i < pubIdx; i += 1) {
    if (next.stages[i].status === 'current') {
      next.stages[i].status = 'done';
      next.stages[i].completedAt = next.stages[i].completedAt ?? now;
    }
  }
  const pub = next.stages[pubIdx];
  pub.status = 'done';
  pub.attempts = (pub.attempts ?? 0) + 1;
  pub.completedAt = now;
  pub.lastOutcome = 'passed';
  pub.lastSummary = `published (recovered) deliverables/${state.runId}/${requirement.deliverable.file}`;
  pub.lastChecks = [
    { schemaVersion: 2, kind: 'materials-workflow/check', checkId: 'VG-publish-01', stageId: 'publish', type: 'publish-integrity', ok: true, detail: 'no-journal roll-forward: dest hashes == approved candidate', scope: { examined: 1, recovered: true }, provenance: 'engine-verified', at: now, durationMs: 0 },
    { schemaVersion: 2, kind: 'materials-workflow/check', checkId: 'VG-publish-02', stageId: 'publish', type: 'cleanup-check', ok: true, detail: 'no-journal roll-forward: evidence re-sealed at final revision', scope: { examined: 1, recovered: true }, provenance: 'engine-verified', at: now, durationMs: 0 },
  ];
  const destFile = path.join(layout.deliverablesDir, requirement.deliverable.file);
  const bytes = (await stat(destFile)).size;
  const sha = await hashFile(destFile);
  const rows = await readTraceRows(runDir);
  let met = 0; let partial = 0; let unmet = 0;
  for (const row of rows) {
    if (row?.status === 'met') met += 1;
    else if (row?.status === 'partial') partial += 1;
    else if (row?.status === 'unmet') unmet += 1;
  }
  const acceptanceMet = rows.length > 0 && partial === 0 && unmet === 0;
  const gaps = summarizeGaps(await gapsInfoFor(runDir));
  next.currentStageIndex = next.stages.length;
  next.status = 'completed';
  next.completedAt = now;
  next.updatedAt = now;
  next.deliverable = { file: requirement.deliverable.file, path: `deliverables/${state.runId}/${requirement.deliverable.file}`, bytes, sha256: sha, format: requirement.deliverable.format };
  next.outcome = {
    acceptanceMet,
    acceptance: { met, partial, unmet },
    gaps: gaps.open + gaps.accepted,
    humanApproval: humanApprovalFor(state, workflow, approval),
    evidenceDir: layout.evidenceRel ?? `evidence/${state.runId}`,
    verifiedAt: now,
    candidateSha256: sha,
    deliverableSha256: sha,
    acceptedGapIds: gaps.acceptedGapIds,
  };
  next.revision = state.revision + 1;
  next.dataRevisions = { ...state.dataRevisions, evidence: (state.dataRevisions?.evidence ?? 0) + 1 };
  return next;
}

async function destVerdict(layout, file, expectedSha) {
  let files = [];
  try {
    files = (await listFiles(layout.deliverablesDir, { recursive: true, allowMissing: true })).map((p) => p.replace(/\\/g, '/'));
  } catch {
    files = [];
  }
  if (files.length === 0) return { status: 'missing' };
  if (files.length !== 1 || files[0] !== file) return { status: 'mismatch', reason: 'file-set-mismatch', files };
  const abs = path.join(layout.deliverablesDir, file);
  const sha = await shaOrNull(abs);
  // BL-6: absent expected hash (no approval + cannot read the approved candidate)
  // is never a pass — an arbitrary dest must not be marked completed.
  if (!sha || !expectedSha || sha !== expectedSha) return { status: 'mismatch', reason: 'sha256-mismatch', sha, expectedSha: expectedSha ?? null };
  return { status: 'ok', sha };
}

async function isolateDest({ runDir, layout, file, now, reason }) {
  const dest = layout.deliverablesDir;
  const failedDir = path.join(path.resolve(runDir), RUN_PATHS.publishFailedDir);
  await mkdir(failedDir, { recursive: true });
  const stamp = String(now).replace(/[:.]/g, '-');
  let target = path.join(failedDir, `${path.basename(dest)}-${stamp}`);
  let n = 1;
  while (await pathExists(target)) {
    target = path.join(failedDir, `${path.basename(dest)}-${stamp}-${n}`);
    n += 1;
  }
  try {
    await rename(dest, target);
  } catch (err) {
    if (err && err.code === 'EXDEV') {
      await (await import('node:fs/promises')).cp(dest, target, { recursive: true });
      await rm(dest, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 });
    } else {
      throw err;
    }
  }
  return { moved: true, from: dest, to: target, reason, file };
}

/**
 * No-journal reconciliation (called from journalRecover's onNoJournal hook).
 * Returns `{findings}`; may write state (pending publish roll-forward) and
 * derived evidence.
 */
async function reconcileNoJournal({ workspace, runDir, layout, requirement, workflow, clock, seal = true }) {
  const findings = [];
  const now = nowIso(clock);
  let state = await readState(runDir);
  if (!state || !layout || !requirement) return { findings };

  // 1. requirements/<id>.json + .workflow/requirement.json must equal
  //    state.hashes.requirement. Missing files are restored from the snapshot;
  //    a crash window during revise (state old, snapshot new) is rolled back
  //    from `.workflow/requirement.v<n>.json` whose hash matches the state.
  //    If no copy matches the state hash, nothing is overwritten (tamper).
  try {
    const snapshotFile = path.join(path.resolve(runDir), RUN_PATHS.requirementSnapshot);
    const expected = state.hashes?.requirement ?? null;
    let snapshotSha = await shaOrNull(snapshotFile);
    if (expected && snapshotSha !== expected) {
      // Look for a matching version snapshot (revise roll-back window).
      let restored = false;
      try {
        const entries = (await readdir(path.join(path.resolve(runDir), '.workflow'))).filter((n) => /^requirement\.v\d+\.json$/.test(n)).sort().reverse();
        for (const name of entries) {
          const file = path.join(path.resolve(runDir), '.workflow', name);
          // eslint-disable-next-line no-await-in-loop
          const sha = await shaOrNull(file);
          if (sha === expected) {
            // eslint-disable-next-line no-await-in-loop
            const bytes = await readFile(file);
            // eslint-disable-next-line no-await-in-loop
            await writeFileAtomic(snapshotFile, bytes);
            // eslint-disable-next-line no-await-in-loop
            await writeFileAtomic(layout.requirementFile, bytes);
            findings.push(`requirement-restored-from-version:${name}`);
            snapshotSha = expected;
            restored = true;
            break;
          }
        }
      } catch {
        restored = false;
      }
      if (!restored) findings.push('requirement-snapshot-mismatch-not-overwritten');
    }
    if (snapshotSha === expected || !expected) {
      let reqSha = await shaOrNull(layout.requirementFile);
      if (reqSha !== snapshotSha) {
        const bytes = await readFile(snapshotFile);
        await writeFileAtomic(layout.requirementFile, bytes);
        findings.push('requirements-restored-from-snapshot');
      }
    } else {
      const reqSha = await shaOrNull(layout.requirementFile);
      if (reqSha !== expected) findings.push('requirements-hash-mismatch-not-overwritten');
    }
  } catch (err) {
    findings.push(`requirements-restore-failed:${err?.code ?? err?.message}`);
  }

  // 2. Start idempotency index missing after rename => restore (§4.4.3 step 5).
  const startKey = state.startRequest?.idempotencyKey;
  if (typeof startKey === 'string' && startKey.length > 0 && layout.intakeIdempotencyDir) {
    try {
      const keyHash = hashCanonical({ key: startKey });
      const indexFile = path.join(layout.intakeIdempotencyDir, `${keyHash}.json`);
      if (!(await pathExists(indexFile))) {
        // Reuse the exact candidate digest recorded in the start request (the
        // requirement's directories have the real reqId expanded, so hashing
        // the stored requirement directly would not match the start digest).
        const requestSnap = await readJsonIfExists(path.join(path.resolve(runDir), RUN_PATHS.request)).catch(() => null);
        const candidateHash = requestSnap?.decision?.candidateHash
          ?? startCandidateHash({ ...requirement, title: requirement.title === state.runId ? '' : requirement.title });
        await writeJsonAtomic(indexFile, { key: startKey, runId: state.runId, candidateHash, at: now });
        findings.push('start-idempotency-index-restored');
      }
    } catch {
      findings.push('start-idempotency-index-restore-failed');
    }
  }

  // 3. Pending publish: state active at builtin-publish + dest exists.
  if (state.status === 'active') {
    const cur = currentStage(state);
    if (cur?.kind === 'builtin-publish') {
      const approval = latestPublishApproval(state);
      // BL-6: waived/none flows have no approval record; expected bytes are the
      // current rendered candidate `50_final/candidate/<file>` (never "any dest").
      let expectedSha = approval?.subjects?.candidateSha256 ?? null;
      if (!expectedSha && requirement?.deliverable?.file) {
        expectedSha = await shaOrNull(path.join(path.resolve(runDir), '50_final', 'candidate', requirement.deliverable.file));
      }
      const dest = await destVerdict(layout, requirement.deliverable.file, expectedSha);
      if (dest.status === 'ok') {
        // BL-4/BL-6: before rolling forward, re-validate the CURRENT candidate
        // bytes: clean-deliverable must pass on a fresh scan and every done VT
        // must still bind to them. A tampered/clean-violating candidate means
        // the dest is NOT a valid publish => isolate, record publish/failed, and
        // never mark completed.
        let blocked = null;
        try {
          const presetSnap = await readJsonIfExists(path.join(path.resolve(runDir), RUN_PATHS.presetSnapshot)).catch(() => null);
          const clean = await evaluateClean({ runDir, requirement, workflow, preset: presetSnap });
          if (!clean.ok) {
            blocked = { code: 'CLEAN_DELIVERABLE_FAILED', reason: 'clean-failed', message: (clean.failures ?? []).slice(0, 3).map((f) => f.detail ?? f.code ?? 'clean failure').join('；') };
          } else {
            const boardNow = await readBoard(runDir, { runId: state.runId });
            const vts = listVerifyTasks(boardNow);
            if (vts.length > 0) {
              const fresh = await verifyFreshness({ runDir, state, requirement, board: boardNow });
              if (!fresh.ok) {
                blocked = { code: fresh.issues[0]?.code ?? 'VERIFY_SUBJECT_STALE', reason: 'verify-stale-or-tampered', message: (fresh.issues ?? []).map((i) => i.message).join('；') };
              }
            }
          }
        } catch (err) {
          blocked = { code: 'CLEAN_DELIVERABLE_FAILED', reason: 'recheck-failed', message: `发布前复核异常：${err?.code ?? err?.message ?? String(err)}` };
        }
        if (blocked) {
          let moved = null;
          try {
            moved = await isolateDest({ runDir, layout, file: requirement.deliverable.file, now, reason: blocked.reason });
          } catch (err) {
            findings.push(`publish-isolation-failed:${err?.code ?? err?.message}`);
          }
          if (moved) {
            await appendEventsIdempotent(runDir, [{ type: 'publish/failed', runId: state.runId, revision: state.revision, code: blocked.code, details: { dest: layout.deliverablesDir, reason: blocked.reason, message: blocked.message, movedTo: moved.to, recovered: true } }], { txId: `nojournal-publish-blocked:${state.runId}:${state.revision}:${dest.sha ?? 'x'}`, clock });
            findings.push(`publish-roll-forward-blocked:${blocked.code}`);
          }
        } else {
          // Roll-forward: dest bytes match the approved candidate (or the current
          // candidate in a waived flow) and the current bytes pass clean/verify.
          // Never mark a valid publish failed.
          const completed = await buildNoJournalCompletedState({ runDir, layout, state, requirement, workflow, approval, now });
          await buildEvidenceForState({ workspace, runDir, layout, state: completed, requirement, seal: true, clock });
          await writeState(runDir, completed);
          const events = [
            { type: 'publish/completed', runId: state.runId, revision: completed.revision, dest: layout.deliverablesDir, files: [{ path: requirement.deliverable.file, sha256: dest.sha, bytes: completed.deliverable.bytes }], recovered: true, approvalId: approval?.id ?? null },
            { type: 'run/completed', runId: state.runId, revision: completed.revision, status: 'completed', recovered: true },
          ];
          await appendEventsIdempotent(runDir, events, { txId: `nojournal-publish:${state.runId}:${completed.revision}`, clock });
          findings.push('publish-roll-forward-no-journal');
          state = completed;
        }
      } else if (dest.status === 'mismatch') {
        // Dest exists but does not match the approved candidate => isolate.
        let moved = null;
        try {
          moved = await isolateDest({ runDir, layout, file: requirement.deliverable.file, now, reason: dest.reason });
        } catch (err) {
          findings.push(`publish-isolation-failed:${err?.code ?? err?.message}`);
        }
        if (moved) {
          await appendEventsIdempotent(runDir, [{ type: 'publish/failed', runId: state.runId, revision: state.revision, details: { dest: layout.deliverablesDir, reason: dest.reason, movedTo: moved.to, recovered: true } }], { txId: `nojournal-publish-failed:${state.runId}:${state.revision}:${dest.sha ?? 'x'}`, clock });
          findings.push('publish-failed-isolated-no-journal');
        }
      } else if (approval && state.currentStageIndex >= 0 && state.stages[state.currentStageIndex]?.status === 'current') {
        // dest missing: approval retained (if recorded); owner retries submit(publish).
      }
    }
  }

  // 4. Completed run: deliverables drift detection (never modify files) + evidence re-seal.
  if (state.status === 'completed' && state.deliverable) {
    const dest = await destVerdict(layout, state.deliverable.file, state.deliverable.sha256);
    if (dest.status !== 'ok') {
      const tx = `drift:${state.runId}:${state.revision}:${dest.sha ?? dest.status}`;
      await appendEventsIdempotent(runDir, [{ type: 'publish/drift-detected', runId: state.runId, revision: state.revision, details: { dest: layout.deliverablesDir, verdict: dest } }], { txId: tx, clock });
      findings.push('deliverable-drift-detected');
    }
  }

  // 5. Evidence alignment: completed => sealed at final revision; active => in-progress at current revision.
  if (layout) {
    const status = await evidenceStatusFor({ layout, state });
    if (status.stale && (!status.exists || state.status !== 'completed' || status.reasons.some((r) => r !== 'not-sealed' && r !== 'missing-sealedAt'))) {
      await buildEvidenceForState({ workspace, runDir, layout, state, requirement, seal: state.status === 'completed', clock });
      findings.push(state.status === 'completed' ? 'evidence-resealed' : 'evidence-rebuilt');
    } else if (status.stale && state.status === 'completed') {
      await buildEvidenceForState({ workspace, runDir, layout, state, requirement, seal: true, clock });
      findings.push('evidence-resealed');
    }
  }
  return { findings, state };
}

/**
 * Recover a run. Caller holds the run lock. `layout`/`requirement` may be
 * omitted and are loaded from the snapshot. Returns
 * `{state, action, kind, txId, targetRevision, findings, verdict}`.
 */
export async function recoverRunLocked({
  workspace,
  runDir,
  clock,
  layout = null,
  requirement = null,
  appendEvent = true,
  cleanupStaging = true,
  sealEvidenceOnRollForward = true,
  allowPublishRollback = true,
}) {
  const dir = path.resolve(runDir);
  // Read-only historical archives (v0.1 migrated legacy) are never recovered,
  // reconciled, re-sealed or rewritten: their proof pack is the historical
  // snapshot. Return a no-op before reading/writing anything.
  let preState = null;
  try {
    preState = await readState(dir);
  } catch {
    preState = null;
  }
  if (preState && preState.schemaVersion === 2 && (preState.legacy === true || preState.readOnly === true || preState.migratedFrom)) {
    return { action: 'none', kind: null, findings: ['legacy-archive-read-only-noop'], state: preState, noop: true };
  }
  // Load snapshots lazily (state may be missing in staging / unreadable).
  let req = requirement;
  if (!req) req = await readJsonIfExists(path.join(dir, RUN_PATHS.requirementSnapshot)).catch(() => null);
  let wf = await readJsonIfExists(path.join(dir, RUN_PATHS.definitionSnapshot)).catch(() => null);
  if (!layout) {
    const { layoutForRun } = await import('./paths.js');
    layout = await layoutForRun(workspace, path.basename(dir), { requirement: req ?? undefined });
  }
  const hooks = evidenceHooks({ workspace, runDir: dir, layout, requirement: req, clock });
  const callerFindings = [];
  let noJournalExtra = null;
  let result;
  try {
    result = await journalRecover(dir, {
      clock,
      rebuildEvidence: hooks.rebuildEvidence,
      sealEvidence: hooks.sealEvidence,
      upsertIdempotency: hooks.upsertIdempotency,
      onNoJournal: async (ctx) => {
        noJournalExtra = await reconcileNoJournal({ workspace, runDir: dir, layout, requirement: req, workflow: wf, clock });
        return noJournalExtra;
      },
    });
  } catch (err) {
    // Corrupt journal / unreadable state: surface, never silently ignore.
    throw err;
  }
  const findings = [...(result.findings ?? [])];
  let state = await readState(dir);

  // Publish roll-back / failed-isolation with an approve-only state in the
  // journal: record the approval (+1) and keep publish current so the owner can
  // retry `materials_submit(stage:'publish')`. This is the ONLY approve-only
  // window (§5.9.2 RB-2).
  if (
    allowPublishRollback &&
    result.kind === 'publish' &&
    (result.action === 'roll-back' || result.action === 'failed-isolated') &&
    result.journal?.publish?.approveOnlyState &&
    state &&
    state.status !== 'completed' &&
    state.revision < result.journal.targetRevision
  ) {
    const approvalOnly = result.journal.publish.approveOnlyState;
    if (approvalOnly.revision === state.revision + 1) {
      const approvalRecord = result.journal.publish.approvalRecord ?? null;
      const already = approvalRecord && (state.approvalRecords ?? []).some((r) => r.id === approvalRecord.id);
      const events = [];
      if (approvalRecord && !already) {
        events.push({ type: 'approval/approved', runId: state.runId, revision: approvalOnly.revision, gate: approvalRecord.gate, approvalId: approvalRecord.id, subjectHash: approvalRecord.subjectHash });
        events.push({ type: 'stage/completed', runId: state.runId, revision: approvalOnly.revision, stageId: approvalRecord.stageId });
      }
      events.push({ type: 'publish/failed', runId: state.runId, revision: approvalOnly.revision, code: result.action === 'roll-back' ? 'PUBLISH_DEST_MISSING' : 'PUBLISH_VERIFY_FAILED', recovered: true });
      const idemRecord = result.journal.publish.approveOnlyIdempotency?.record ?? null;
      await commit(dir, {
        kind: 'approve',
        newState: approvalOnly,
        events,
        clock,
        ...(idemRecord ? { idempotency: { record: idemRecord } } : {}),
        rebuildEvidence: hooks.rebuildEvidence,
        upsertIdempotency: hooks.upsertIdempotency,
      });
      // Record the rollback evidence in checks-history for transparency.
      try {
        const pubIdx = publishStageIndex(approvalOnly);
        const pubStage = approvalOnly.stages[pubIdx];
        await appendJsonl(path.join(dir, '.workflow', 'checks-history.jsonl'), pubStage.lastChecks.map((c) => ({ at: nowIso(clock), txId: null, stageId: 'publish', stageKind: 'builtin-publish', attempt: pubStage.attempts, outcome: 'failed', summary: pubStage.lastSummary, checkId: c.checkId, type: c.type, ok: c.ok, detail: c.detail, scope: c.scope, failures: c.failures ?? [], provenance: c.provenance, durationMs: c.durationMs ?? 0 })));
      } catch {
        /* audit history is best-effort */
      }
      state = await readState(dir);
      findings.push('approve-only-recorded-after-publish-rollback');
    }
  }

  // No-journal reconciliation findings (when the journal path did not run it).
  if (result.action === 'none' && noJournalExtra) {
    findings.push(...(noJournalExtra.findings ?? []));
    state = await readState(dir);
  }

  // Orphan staging cleanup: `_dsh/runs/.tmp-*` older than TTL with no active lock.
  if (cleanupStaging && layout?.runsDir) {
    try {
      const entries = await readdir(layout.runsDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory() || !entry.name.startsWith('.tmp-')) continue;
        const abs = path.join(layout.runsDir, entry.name);
        // eslint-disable-next-line no-await-in-loop -- tiny list
        const info = await stat(abs);
        if (Date.now() - info.mtimeMs > STAGING_ORPHAN_TTL_MS) {
          // eslint-disable-next-line no-await-in-loop
          await rm(abs, { recursive: true, force: true, maxRetries: 2, retryDelay: 20 });
          findings.push(`orphan-staging-cleaned:${entry.name}`);
        }
      }
    } catch {
      /* staging dir absent is fine */
    }
  }

  // Evidence alignment for journal paths (no-journal already reconciled; make
  // sure roll-forward/roll-back left evidence consistent too).
  if (state && layout && (result.action === 'roll-forward' || result.action === 'roll-back' || result.kind === 'publish')) {
    try {
      const status = await evidenceStatusFor({ layout, state });
      if (status.stale) {
        await buildEvidenceForState({ workspace, runDir: dir, layout, state, requirement: req, seal: state.status === 'completed', clock });
        findings.push(state.status === 'completed' ? 'evidence-resealed' : 'evidence-rebuilt');
      }
    } catch (err) {
      findings.push(`evidence-reconcile-failed:${err?.code ?? err?.message}`);
    }
  }

  const uniqueFindings = [...new Set(findings)];
  if (state && uniqueFindings.length > 0 && appendEvent) {
    try {
      const txId = `recovered:${state.runId}:${state.revision}:${hashCanonical(uniqueFindings).slice(0, 16)}`;
      await appendEventsIdempotent(dir, [{ type: 'run/recovered', runId: state.runId, revision: state.revision, findings: uniqueFindings }], { txId, clock });
    } catch {
      /* recovery audit is best-effort; state is authoritative */
    }
  }
  return {
    state,
    action: result.action,
    kind: result.kind,
    txId: result.txId,
    targetRevision: result.targetRevision,
    findings: uniqueFindings,
    verdict: result.verdict ?? null,
  };
}

/** Read-only-ish recovery used by getRunStatus when it detects an anomaly. */
export async function recoverIfNeeded({ workspace, runDir, layout, requirement, clock }) {
  const state = await readState(runDir);
  if (!state || !layout) return { state, recovered: false, findings: [] };
  const journalFile = path.join(path.resolve(runDir), RUN_PATHS.journal);
  const hasJournal = await pathExists(journalFile);
  const status = await evidenceStatusFor({ layout, state });
  if (!hasJournal && !status.stale && state.status !== 'active') return { state, recovered: false, findings: [] };
  const res = await recoverRunLocked({ workspace, runDir, layout, requirement, clock });
  return { state: res.state, recovered: res.findings.length > 0, findings: res.findings };
}

export { applyJournalIdempotency, writeJsonAtomic };
