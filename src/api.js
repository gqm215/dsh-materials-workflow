/**
 * Public engine API (spec §2.3). Tools/CLI/harness import ONLY this module.
 * Implemented modules are re-exported; not-yet-implemented PR areas throw a
 * MaterialsError with code NOT_IMPLEMENTED (never pretend to work).
 *
 * Implemented here:
 *   - definitions: loadDefinitions / validateDefinitions / resolveCommand (PR-02)
 *   - runtime: startRun (extra entry used by materials_start), getRunStatus,
 *     submitStage, approveStage, reviseRequirement, resumeRun,
 *     verifyAction (materials_verify: next/claim/submit/status with role
 *     closure, subject binding, stale-subject reopen handled by submit)
 *   - ledger: ledgerAction (materials_ledger: summary/next/trace-get/check/
 *     enumerate/mark/mark-bulk/gap-add/gap-resolve/gap-accept/
 *     conflict-resolve/conflict-sync/authority-sync) (PR-04)
 *   - board: taskAction (materials_task: status/create/claim/heartbeat/
 *     complete/fail/release/reopen) (PR-05)
 *   - evidence: buildEvidence / verifyEvidence (shallow/deep; legacy aware) (PR-10b)
 *   - migration: migrateRuns (v1 → v2 read-only legacy archive) (PR-10b)
 *   - replay: recheck / reproduceClaim (read-only reproducibility) (PR-10b)
 *   - recovery: recoverRun (extra; also triggered by status/submit/approve)
 * Not implemented (throw NOT_IMPLEMENTED): previewFromInvocation,
 *   startFromCommand, assessIntake, parseCommandLine (PR-06a intake/command
 *   layer owned by another task; never fake success).
 */

import { MaterialsError } from './errors.js';
import path from 'node:path';
import { pathExists } from './fsx.js';
import {
  loadDefinitions,
  validateDefinitions,
  resolveCommand,
} from './definitions/registry.js';
import {
  startRun,
  getRunStatus as getRunStatusCore,
  listRuns,
  submitStage as submitStageCore,
  approveStage as approveStageCore,
  reviseRequirement as reviseRequirementCore,
  resumeRun as resumeRunCore,
  verifyAction as verifyActionCore,
  recoverRunLocked,
  recoverIfNeeded,
  parseHumanAnswer,
  matchOption,
  computeVerifySubject,
} from './run/index.js';
import { buildEvidence, verifyEvidence as verifyEvidenceCore } from './evidence/index.js';
import { validateState, checkStateInvariants, createInitialState, isV1State } from './schema/state.js';
import { resolveWorkspace } from './run/paths.js';
import { findRunDir, loadRunForRead } from './run/resolve.js';
import { ledgerAction } from './ledger/action.js';
import { taskAction } from './board/board.js';
import { migrateRuns, verifyLegacyEvidence, readV1View } from './migrate/index.js';
import { recheck, reproduceClaim, deepVerifyEvidence } from './ledger/replay.js';

function notImplemented(name, note) {
  return async () => {
    throw new MaterialsError('NOT_IMPLEMENTED', {
      message: `${name} 尚未实现（${note ?? '见规格 §2.3/§11.2'}）`,
      details: { api: name },
    });
  };
}

/* ----------------------------- definitions ----------------------------- */

export { loadDefinitions, validateDefinitions, resolveCommand };

/* ----------------------------- intake/start ---------------------------- */

/** PR-06a (src/requirement/intake.js) — not wired in this module. */
export const previewFromInvocation = notImplemented('previewFromInvocation', '需要需求/命令解析模块（PR-06a）');
/** PR-06a (startFromCommand) — not wired in this module. */
export const startFromCommand = notImplemented('startFromCommand', '需要需求/命令解析模块（PR-06a）');
/** PR-06a (assessIntake) — not wired in this module. */
export const assessIntake = notImplemented('assessIntake', '需要 NL 准入模块（PR-06a）；纯 NL 不得启动');
/** PR-06a (parseCommandLine) — not wired in this module. */
export const parseCommandLine = notImplemented('parseCommandLine', '需要命令 tokenizer（PR-06a）');

/**
 * Runtime start entry (T1): used by materials_start after intake has produced
 * a high-confidence requirement. Exposed so the command/tool adapters and
 * tests can start runs without the intake layer.
 */
export { startRun };

/* -------------------------------- runtime ------------------------------ */

export {
  listRuns,
  parseHumanAnswer,
  matchOption,
  computeVerifySubject,
};

/**
 * v1 runs live under `runs/<id>/` (legacy layout). The v2 run-dir lookup only
 * knows `_dsh/runs`; when it reports the run missing but a v1 state exists,
 * surface `LEGACY_RUN_READ_ONLY` (the contract for every write action, §4.9.1)
 * instead of `RUN_UNREADABLE`. (When the runtime lookup resolves v1 directly,
 * it already throws LEGACY_RUN_READ_ONLY and this fallback is not reached.)
 */
async function legacyWriteGuard(workspace, runId, fn) {
  try {
    return await fn();
  } catch (e) {
    if (e && e.code === 'RUN_UNREADABLE' && typeof runId === 'string' && runId.length > 0) {
      const view = await readV1View(workspace, runId).catch(() => null);
      if (view) {
        throw new MaterialsError('LEGACY_RUN_READ_ONLY', {
          message: `v1 run ${runId} 只读；写操作请先 materials migrate --run ${runId}`,
          details: { runId },
        });
      }
    }
    throw e;
  }
}

export async function submitStage(workspace, args = {}, actor = {}, opts = {}) {
  return legacyWriteGuard(workspace, args?.run, () => submitStageCore(workspace, args, actor, opts));
}
export async function approveStage(workspace, args = {}, askHuman = null, actor = {}, opts = {}) {
  return legacyWriteGuard(workspace, args?.run, () => approveStageCore(workspace, args, askHuman, actor, opts));
}
export async function reviseRequirement(workspace, args = {}, actor = {}, opts = {}) {
  return legacyWriteGuard(workspace, args?.run, () => reviseRequirementCore(workspace, args, actor, opts));
}
export async function resumeRun(workspace, args = {}, actor = {}, opts = {}) {
  return legacyWriteGuard(workspace, args?.run, () => resumeRunCore(workspace, args, actor, opts));
}
export async function verifyAction(workspace, args = {}, actor = {}, opts = {}) {
  return legacyWriteGuard(workspace, args?.run, () => verifyActionCore(workspace, args, actor, opts));
}

/**
 * `materials_status`: runtime status view; for a v1 run that exists only in
 * the legacy `runs/<id>/` layout (not found by the v2 run-dir lookup) return
 * the read-only v1 view (§4.9.1).
 */
export async function getRunStatus(workspace, args = {}, opts = {}) {
  try {
    return await getRunStatusCore(workspace, args, opts);
  } catch (e) {
    if (e && e.code === 'RUN_UNREADABLE' && typeof args?.run === 'string') {
      // A v2 state exists but is unreadable/corrupt (e.g. a migrated legacy
      // archive with deleted required fields): never mask it by falling back
      // to a same-named v0.1 run directory (case-insensitive filesystems).
      const runDir = await findRunDir(workspace, args.run).catch(() => null);
      const hasV2State = runDir ? await pathExists(path.join(runDir, '.workflow', 'state.json')).catch(() => false) : false;
      if (hasV2State) throw e;
      const legacy = await readV1View(workspace, args.run);
      if (legacy) return legacy;
    }
    throw e;
  }
}

/** Recover a run's pending transaction now (extra entry; normally automatic). */
export async function recoverRun(workspace, runId, opts = {}) {
  const ws = resolveWorkspace(workspace);
  const runDir = await findRunDir(ws, runId);
  const { readState } = await import('./journal.js');
  const state = await readState(runDir);
  const { layoutForRun } = await import('./run/paths.js');
  const layout = await layoutForRun(ws, runId);
  const res = await recoverRunLocked({ workspace: ws, runDir, layout, clock: opts.clock });
  return { ok: true, runId, action: res.action, kind: res.kind, findings: res.findings, revision: res.state?.revision ?? state?.revision ?? null, state: res.state ?? state };
}

/* ------------------------------ ledger/board --------------------------- */

/** materials_ledger (PR-04): coverage/traceability/claims/conflicts/gaps. */
export { ledgerAction };
/** materials_task (PR-05): persistent board protocol. */
export { taskAction };

/* -------------------------------- evidence ----------------------------- */

/**
 * Verify a proof pack (`evidence verify`; §7.5.4, C-09/N-14).
 * - v1 run: legacy read-only rejection.
 * - migrated legacy archive: legacy-rules verification (hash/manifest/
 *   requirement/deliverable alignment; no v0.2 re-verification).
 * - otherwise: shallow self-check; `opts.deep` re-runs all claim/gate
 *   reproductions from `reproductions.json` (release gate must pass deep).
 */
export async function verifyEvidence(workspace, runId, opts = {}) {
  let rec;
  try {
    rec = await loadRunForRead(workspace, runId, { validate: null });
  } catch (e) {
    // v1 runs live under runs/<id>/ (legacy layout); report read-only rejection
    // consistently (exit 3) instead of RUN_UNREADABLE when the v2 lookup misses.
    if (e && e.code === 'RUN_UNREADABLE') {
      const view = await readV1View(workspace, runId).catch(() => null);
      if (view) {
        return { ok: false, runId, issues: [{ file: 'state.json', reason: 'v1-run-legacy-read-only', expectedSha256: null, actualSha256: null }], status: 'legacy', checkedAt: new Date().toISOString(), exitCode: 3 };
      }
    }
    throw e;
  }
  if (rec.v1) {
    return { ok: false, runId, issues: [{ file: 'state.json', reason: 'v1-run-legacy-read-only', expectedSha256: null, actualSha256: null }], status: 'legacy', checkedAt: new Date().toISOString(), exitCode: 3 };
  }
  const legacy = Boolean(rec.state?.migratedFrom || rec.state?.readOnly === true || rec.state?.legacy === true);
  let res;
  if (legacy) {
    res = await verifyLegacyEvidence({ workspace, runId, state: rec.state, runDir: rec.runDir, layout: rec.layout, requirement: rec.requirement });
  } else {
    res = await verifyEvidenceCore(workspace, runId);
  }
  if (opts.deep === true) res = await deepVerifyEvidence(workspace, runId, res, opts);
  return res;
}

export { buildEvidence, verifyLegacyEvidence, deepVerifyEvidence };

/* -------------------------- migration / replay ------------------------- */

/** v0.1 → v0.2 non-destructive migration (PR-10b; §4.9.2). */
export { migrateRuns };
/** Read-only deterministic gate replay (`materials verify`; §7.4). */
export { recheck };
/** Read-only claim anchor/quote replay (`materials claim`; §7.4). */
export { reproduceClaim };

/* --------------------------- schema helpers ---------------------------- */

export {
  validateState,
  checkStateInvariants,
  createInitialState,
  isV1State,
  recoverIfNeeded,
};

export { MaterialsError };

export default {
  loadDefinitions,
  validateDefinitions,
  resolveCommand,
  previewFromInvocation,
  startFromCommand,
  assessIntake,
  parseCommandLine,
  startRun,
  getRunStatus,
  listRuns,
  submitStage,
  approveStage,
  reviseRequirement,
  resumeRun,
  verifyAction,
  recoverRun,
  ledgerAction,
  taskAction,
  buildEvidence,
  verifyEvidence,
  verifyLegacyEvidence,
  deepVerifyEvidence,
  migrateRuns,
  recheck,
  reproduceClaim,
};
