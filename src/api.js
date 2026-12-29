/**
 * Public engine API (spec §2.3). Tools/CLI/harness import ONLY this module.
 * Implemented modules are re-exported; not-yet-implemented PR areas throw a
 * MaterialsError with code NOT_IMPLEMENTED (never pretend to work).
 *
 * Implemented here (PR-03 runtime core):
 *   - definitions: loadDefinitions / validateDefinitions / resolveCommand (PR-02)
 *   - runtime: startRun (extra entry used by materials_start), getRunStatus,
 *     submitStage, approveStage, reviseRequirement, resumeRun,
 *     verifyAction (minimal materials_verify: next/claim/submit/status)
 *   - evidence: buildEvidence / verifyEvidence (shallow self-check)
 *   - recovery: recoverRun (extra; also triggered by status/submit/approve)
 * Not implemented (throw NOT_IMPLEMENTED): previewFromInvocation,
 *   startFromCommand, assessIntake, ledgerAction, taskAction, migrateRuns,
 *   recheck, reproduceClaim, parseCommandLine.
 */

import { MaterialsError } from './errors.js';
import {
  loadDefinitions,
  validateDefinitions,
  resolveCommand,
} from './definitions/registry.js';
import {
  startRun,
  getRunStatus,
  listRuns,
  submitStage,
  approveStage,
  reviseRequirement,
  resumeRun,
  verifyAction,
  recoverRunLocked,
  recoverIfNeeded,
  parseHumanAnswer,
  matchOption,
  computeVerifySubject,
} from './run/index.js';
import { buildEvidence, verifyEvidence } from './evidence/index.js';
import { validateState, checkStateInvariants, createInitialState, isV1State } from './schema/state.js';
import { resolveWorkspace } from './run/paths.js';
import { findRunDir } from './run/resolve.js';

function notImplemented(name, note) {
  return async () => {
    throw new MaterialsError('NOT_IMPLEMENTED', {
      message: `${name} 尚未实现（PR-03 范围外；${note ?? '见规格 §2.3/§11.2'}）`,
      details: { api: name },
    });
  };
}

/* ----------------------------- definitions ----------------------------- */

export { loadDefinitions, validateDefinitions, resolveCommand };

/* ----------------------------- intake/start ---------------------------- */

/** PR-06a (src/requirement/intake.js) — not implemented in PR-03. */
export const previewFromInvocation = notImplemented('previewFromInvocation', '需要需求/命令解析模块');
/** PR-06a (startFromCommand) — not implemented in PR-03. */
export const startFromCommand = notImplemented('startFromCommand', '需要需求/命令解析模块');
/** PR-06a (assessIntake) — not implemented in PR-03. */
export const assessIntake = notImplemented('assessIntake', '需要 NL 准入模块；纯 NL 不得启动');
/** PR-06a (parseCommandLine) — not implemented in PR-03. */
export const parseCommandLine = notImplemented('parseCommandLine', '需要命令 tokenizer');

/**
 * Runtime start entry (T1): used by materials_start after intake has produced
 * a high-confidence requirement. Exposed so the command/tool adapters and
 * tests can start runs without the intake layer.
 */
export { startRun };

/* -------------------------------- runtime ------------------------------ */

export {
  getRunStatus,
  listRuns,
  submitStage,
  approveStage,
  reviseRequirement,
  resumeRun,
  verifyAction,
  parseHumanAnswer,
  matchOption,
  computeVerifySubject,
};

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

/** PR-04 (src/ledger, materials_ledger) — not implemented in PR-03. */
export const ledgerAction = notImplemented('ledgerAction', '覆盖账本/缺口/冲突模块属 PR-04');
/** PR-05 (src/board, materials_task) — not implemented in PR-03. */
export const taskAction = notImplemented('taskAction', '任务板协议属 PR-05（运行期仅物化 VT 与最小 board.json）');

/* -------------------------------- evidence ----------------------------- */

export { buildEvidence, verifyEvidence };

/* -------------------------- migration / replay ------------------------- */

/** PR-10 (src/migrate/v1.js) — not implemented in PR-03. */
export const migrateRuns = notImplemented('migrateRuns', 'v1 迁移属 PR-10');
/** PR-10 / PR-04 recheck runner — not implemented in PR-03. */
export const recheck = notImplemented('recheck', '只读复跑门禁属 PR-10');
/** PR-10 / claim CLI — not implemented in PR-03. */
export const reproduceClaim = notImplemented('reproduceClaim', 'claim 复跑属 PR-10');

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
  migrateRuns,
  recheck,
  reproduceClaim,
};
