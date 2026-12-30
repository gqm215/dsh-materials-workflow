/**
 * Run status / resume brief (spec §6.1.5, §5.10 materials_status).
 * Read-only except for reconcile: when a journal / pending publish / stale
 * evidence is detected it takes the run lock and runs recovery (which may
 * roll-forward a committed publish or rebuild derived evidence) — never
 * advances stages or changes revision otherwise.
 */

import path from 'node:path';
import { readdir } from 'node:fs/promises';
import { hashFile, pathExists, readJsonIfExists } from '../fsx.js';
import { withRunLock } from '../lock.js';
import { RUN_PATHS } from '../constants.js';
import { nowIso } from '../time.js';
import { MaterialsError } from '../errors.js';
import { currentStage, hasHumanFinalGate } from './stage-plan.js';
import { readBoard, listVerifyTasks, verifyTaskStats } from './board-lite.js';
import { evidenceStatusFor } from '../evidence/build.js';
import { summarizeGaps } from './subjects.js';
import { loadRunForRead, resolveRunId } from './resolve.js';
import { recoverRunLocked } from './recover.js';
import { validateState, isV1State } from '../schema/state.js';
import { isPlainObject } from './util.js';

export function deriveRunState(state, workflow = null) {
  if (!state) return 'unknown';
  if (state.status === 'completed') return 'completed';
  if (state.status === 'cancelled') return 'cancelled';
  if (state.reconfirm) return 'awaiting-reconfirm';
  const cur = currentStage(state);
  if (!cur) return 'unknown';
  if (cur.kind === 'approval') {
    const gate = (workflow?.stages ?? []).find((s) => s.id === cur.id)?.gate ?? cur.gate ?? null;
    if (gate === 'requirement') return 'awaiting-requirement';
    if (gate === 'plan') return 'awaiting-plan';
    if (gate === 'final') return 'awaiting-final-approval';
    return 'awaiting-approval';
  }
  if (cur.kind === 'work' || cur.kind === 'render' || cur.kind === 'verify') {
    return cur.lastOutcome === 'failed' ? 'blocked-on-producer' : (cur.kind === 'verify' ? 'verifying' : 'producing');
  }
  if (cur.kind === 'builtin-publish') return 'publishing';
  return 'unknown';
}

function nextFor({ state, derivedState, runId, board, workflow = null }) {
  if (state.status !== 'active') return null;
  const cur = currentStage(state);
  // NB-R7: stage records do not carry `gate`; resolve it from the workflow stage definition.
  const curGate = cur ? ((workflow?.stages ?? []).find((s) => s.id === cur.id)?.gate ?? 'custom') : null;
  const expectedRevision = state.revision;
  if (derivedState === 'awaiting-reconfirm') {
    return { tool: 'materials_approve', args: { run: runId, expectedRevision, gate: 'change' }, reason: '重确认：调用 materials_approve（gate=change）确认变更；或用 materials_revise 调整' };
  }
  if (cur?.kind === 'approval') {
    return { tool: 'materials_approve', args: { run: runId, expectedRevision, stage: cur.id }, reason: `确认门 gate=${curGate}：由 owner 经真人通道调用 materials_approve` };
  }
  if (cur?.kind === 'builtin-publish') {
    return { tool: 'materials_submit', args: { run: runId, stage: cur.id, expectedRevision, summary: '重试发布（保留已有批准）' }, reason: '发布前置失败后重试发布；批准 subject 必须仍与当前候选一致' };
  }
  if (cur?.kind === 'verify') {
    const vt = listVerifyTasks(board);
    const ready = vt.filter((t) => t.status === 'ready');
    const claimed = vt.filter((t) => t.status === 'claimed');
    const done = vt.filter((t) => t.status === 'done');
    if (vt.length > 0 && ready.length === 0 && claimed.length === 0 && done.length === vt.length) {
      return { tool: 'materials_submit', args: { run: runId, stage: cur.id, expectedRevision, summary: '独立验证全部完成，汇总并提交 verify 阶段' }, reason: '全部 VT done，owner 提交 verify 触发 verification-complete 与 40_verify/report.json' };
    }
    const nextTask = ready[0] ?? claimed[0] ?? null;
    return { tool: 'materials_verify', args: { run: runId, action: nextTask ? 'claim' : 'next', ...(nextTask ? { taskId: nextTask.id } : {}) }, reason: nextTask ? `独立验证：非 owner/非 producer 会话 claim ${nextTask.id}` : '独立验证：物化 VT 后由验证者 claim（run 必填）' };
  }
  if (cur?.kind === 'work' || cur?.kind === 'render') {
    return { tool: 'materials_submit', args: { run: runId, stage: cur.id, expectedRevision, summary: '<摘要>' }, reason: cur.lastOutcome === 'failed' ? '修复失败检查后重新提交' : '完成阶段产物后提交' };
  }
  return null;
}

/** Completed run: deliverables/<id>/<file> hash vs state.deliverable.sha256. */
async function deliverableDriftFor(layout, state) {
  if (!layout || state.status !== 'completed' || !state.deliverable?.file) return false;
  try {
    const sha = await hashFile(path.join(layout.deliverablesDir, state.deliverable.file));
    return sha !== state.deliverable.sha256;
  } catch {
    return true;
  }
}

function nextActionsFor({ state, derivedState, runId, board, next, ownerSessionId, workflow = null }) {
  const actions = [];
  const expectedRevision = state.revision;
  if (next) actions.push(next);
  if (state.status !== 'active') return actions;
  const cur = currentStage(state);
  const curGate = cur ? ((workflow?.stages ?? []).find((s) => s.id === cur.id)?.gate ?? 'custom') : null;
  if (derivedState === 'awaiting-reconfirm') {
    actions.push({ tool: 'materials_revise', args: { run: runId, expectedRevision, changes: {}, reason: '<说明>' }, reason: '如变更内容需调整，先 materials_revise 再重确认' });
  }
  if (cur?.kind === 'verify') {
    actions.push({ tool: 'materials_submit', args: { run: runId, stage: cur.id, expectedRevision, summary: '<摘要>' }, reason: '全部 VT done 后由 owner 提交 verify' });
  }
  if (cur?.kind === 'approval' && curGate === 'requirement') {
    actions.push({ tool: 'materials_revise', args: { run: runId, expectedRevision, changes: {}, reason: '<说明>' }, reason: '需求有误时先修订需求（需求门 stay）' });
  }
  return actions;
}

/**
 * Build the structured status view for a v2 run. Pure reads.
 */
export async function buildStatusView({ workspace, runDir, state, requirement = null, workflow = null, preset = null, layout = null, board = null, clock } = {}) {
  const dir = path.resolve(runDir);
  const req = requirement ?? (await readJsonIfExists(path.join(dir, RUN_PATHS.requirementSnapshot)).catch(() => null));
  const wf = workflow ?? (await readJsonIfExists(path.join(dir, RUN_PATHS.definitionSnapshot)).catch(() => null));
  const boardDoc = board ?? (await readBoard(dir, { runId: state.runId }));
  if (!layout) {
    const { layoutForRun } = await import('./paths.js');
    layout = await layoutForRun(workspace, state.runId, { requirement: req ?? undefined });
  }
  const cur = currentStage(state);
  const derivedState = deriveRunState(state, wf);
  const ev = await evidenceStatusFor({ layout, state });
  const legacyArchive = state.legacy === true || state.readOnly === true;
  const gaps = summarizeGaps(await readJsonIfExists(path.join(dir, 'ledger', 'gaps.json')).catch(() => null));
  const vtStats = verifyTaskStats(boardDoc);
  const coverage = await readJsonIfExists(path.join(dir, 'ledger', 'coverage.json')).catch(() => null);
  const deliverableDrift = await deliverableDriftFor(layout, state);
  const failedChecks = cur ? (cur.lastChecks ?? []).filter((c) => !c.ok) : [];
  const failureCodes = failedChecks.flatMap((c) => (Array.isArray(c.failures) && c.failures.length > 0 ? c.failures.map((f) => f.code).filter(Boolean) : [c.code ?? 'CHECK_FAILED']));
  let failureCode = failureCodes[0] ?? 'CHECK_FAILED';
  for (const preferred of ['MANIFEST_TAMPERED', 'ARTIFACT_CHANGED_DURING_SUBMIT', 'ARTIFACT_MISSING', 'ARTIFACT_EMPTY', 'CHECK_CONFIG_ERROR', 'VACUOUS_CHECK', 'CHECK_THREW']) {
    if (failureCodes.includes(preferred)) { failureCode = preferred; break; }
  }
  const lastFailure = cur && cur.lastOutcome === 'failed' && failedChecks.length > 0
    ? { stageId: cur.id, code: failureCode, failureCodes, checks: failedChecks, summary: cur.lastSummary ?? null }
    : (cur && cur.lastOutcome === 'rejected' ? { stageId: cur.id, code: 'HUMAN_REJECTED', checks: cur.lastChecks ?? [], summary: cur.lastSummary ?? null } : null);
  const next = nextFor({ state, derivedState, runId: state.runId, board: boardDoc, workflow: wf });
  const nextActions = nextActionsFor({ state, derivedState, runId: state.runId, board: boardDoc, next, ownerSessionId: state.ownerSessionId, workflow: wf });
  const humanFinal = hasHumanFinalGate(wf);
  return {
    ok: true,
    ...(state.legacy === true ? { legacy: true, readOnly: true, migratedFrom: state.migratedFrom ?? null } : {}),
    runId: state.runId,
    requirementId: state.requirementId,
    revision: state.revision,
    dataRevisions: state.dataRevisions,
    status: state.status,
    derivedState,
    currentStage: cur ? { id: cur.id, kind: cur.kind, title: cur.title, index: state.currentStageIndex, gate: (wf?.stages ?? []).find((s) => s.id === cur.id)?.gate ?? null } : null,
    stage: cur ? { ...cur } : null,
    stages: (state.stages ?? []).map((s) => ({ id: s.id, kind: s.kind, title: s.title, status: s.status, attempts: s.attempts, startedAt: s.startedAt, completedAt: s.completedAt, lastOutcome: s.lastOutcome ?? null, lastSummary: s.lastSummary ?? null, lastChecks: s.lastChecks ?? [], artifacts: s.artifacts ?? [] })),
    lastChecks: cur?.lastChecks ?? [],
    lastFailure,
    reconfirm: state.reconfirm ?? null,
    confirmations: state.confirmations,
    ownerSessionId: state.ownerSessionId,
    ownershipHistory: state.ownershipHistory ?? [],
    actors: state.actors,
    budget: state.budget,
    deliverable: state.deliverable ?? null,
    deliverableDrift,
    outcome: state.outcome ?? null,
    requirement: req ? {
      id: req.id,
      title: req.title,
      workflow: req.workflow,
      preset: req.preset,
      mode: req.mode,
      operations: req.operations,
      deliverable: req.deliverable,
      sources: req.sources,
      acceptance: req.acceptance,
      audience: req.audience,
      language: req.language,
      depth: req.depth,
      granularity: req.granularity,
      parameters: req.parameters ?? {},
      directories: req.directories,
      budget: req.budget,
      revision: req.revision ?? 1,
      assumptions: req.assumptions ?? [],
    } : null,
    workflow: state.workflow,
    preset: state.preset,
    hasHumanFinalGate: humanFinal,
    boardSummary: { revision: boardDoc.revision ?? 0, scopeHash: boardDoc.scopeHash ?? null, total: (boardDoc.tasks ?? []).length, byStatus: (boardDoc.tasks ?? []).reduce((acc, t) => { acc[t.status] = (acc[t.status] ?? 0) + 1; return acc; }, {}), verify: { total: vtStats.total, done: vtStats.done, ready: vtStats.ready, claimed: vtStats.claimed, failed: vtStats.failed } },
    ledgerSummary: {
      coverageRevision: coverage?.revision ?? state.dataRevisions?.coverage ?? 0,
      stats: coverage?.stats ?? null,
      gaps: { open: gaps.open, accepted: gaps.accepted, resolved: gaps.resolved },
    },
    gaps: { open: gaps.open, accepted: gaps.accepted, resolved: gaps.resolved },
    verification: {
      tasks: vtStats.tasks.map((t) => ({ id: t.id, taskDefId: t.taskDefId ?? t.coversTaskDefId ?? null, role: t.role, covers: t.covers ?? [], status: t.status, attempts: t.attempts ?? 0, claimedBy: t.claim?.sessionId ?? null, verdict: t.result?.verdict ?? null })),
      pending: vtStats.tasks.filter((t) => t.status === 'ready').map((t) => t.id),
      done: vtStats.done,
      total: vtStats.total,
    },
    evidence: {
      exists: ev.exists,
      // Historical legacy archives are complete snapshots by definition; they
      // are never "stale" or in need of v0.2 evidence re-sealing.
      stale: legacyArchive ? false : ev.stale,
      reasons: legacyArchive ? [] : (ev.reasons ?? []),
      status: ev.status,
      generatedFromRevision: ev.generatedFromRevision,
      sealedAt: ev.sealedAt,
      dir: layout.evidenceRel ?? `evidence/${state.runId}`,
      humanApproval: ev.humanApproval ?? null,
    },
    approvalRecords: state.approvalRecords ?? [],
    changeRecords: state.changeRecords ?? [],
    next,
    nextActions,
    text: buildStatusText({ state, cur, derivedState, next, lastFailure, evidence: ev }),
  };
}

function buildStatusText({ state, cur, derivedState, next, lastFailure, evidence }) {
  const lines = [
    `run ${state.runId}：revision=${state.revision}，status=${state.status}，派生状态=${derivedState}`,
    cur ? `当前阶段：${cur.id}（${cur.kind}，attempts=${cur.attempts}）` : '当前阶段：无',
  ];
  if (lastFailure) lines.push(`最近失败：${lastFailure.code}（${(lastFailure.checks ?? []).length} 项检查失败）`);
  if (state.reconfirm) lines.push(`待重确认：${state.reconfirm.reason}（affects=${(state.reconfirm.affects ?? []).join(',')}）`);
  lines.push(`证据：status=${evidence.status ?? 'missing'}，stale=${evidence.stale}，generatedFromRevision=${evidence.generatedFromRevision ?? '?'}`);
  if (next) lines.push(`下一步：${next.tool} ${JSON.stringify(next.args)} — ${next.reason}`);
  else if (state.status === 'completed') lines.push('run 已完成（只读）。');
  return lines.join('\n');
}

/** v1 run read-only view (never interpreted with v2 semantics, §4.9.1). */
function buildV1View(runId, state, runDir) {
  return {
    ok: true,
    legacy: true,
    readOnly: true,
    migrationHint: `materials migrate --run ${runId}`,
    runId,
    schemaVersion: 1,
    status: state?.status ?? 'unknown',
    stages: Array.isArray(state?.stages) ? state.stages : [],
    currentStage: state?.currentStage ?? state?.currentStageId ?? null,
    approvalRecords: Array.isArray(state?.approvalRecords) ? state.approvalRecords : [],
    deliverable: state?.deliverable ?? null,
    runDir,
    text: `v1 run ${runId}：只读视图（不按 v2 语义解释）；写操作请先 materials migrate --run ${runId}`,
  };
}

function summarizeRunEntry(state, workflow = null) {
  return {
    runId: state.runId,
    status: state.status,
    revision: state.revision,
    derivedState: deriveRunState(state, workflow),
    currentStage: currentStage(state)?.id ?? null,
    updatedAt: state.updatedAt ?? null,
    ownerSessionId: state.ownerSessionId ?? null,
  };
}

/** List runs from `<work>/runs` + legacy `runs/` (v1), flagging unreadable dirs. */
export async function listRuns(workspace) {
  const ws = path.resolve(workspace);
  const entries = [];
  const scanDir = async (runsDir, legacyRoot) => {
    let dirs = [];
    try {
      dirs = await readdir(runsDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of dirs) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const runDir = path.join(runsDir, entry.name);
      let state;
      try {
        state = JSON.parse(await (await import('node:fs/promises')).readFile(path.join(runDir, RUN_PATHS.state), 'utf8'));
      } catch (err) {
        entries.push({ runId: entry.name, unreadable: true, error: err?.message ?? String(err), legacy: legacyRoot });
        continue;
      }
      if (isV1State(state)) {
        entries.push({ runId: state.runId ?? entry.name, status: state.status ?? 'unknown', revision: state.revision ?? null, legacy: true, readOnly: true, derivedState: 'legacy', currentStage: state.currentStage ?? null });
        continue;
      }
      const check = validateState(state, { mode: 'read' });
      if (!check.ok) {
        entries.push({ runId: entry.name, unreadable: true, error: check.errors.slice(0, 3).map((e) => `${e.path}: ${e.message}`).join('; '), legacy: false });
        continue;
      }
      let wf = null;
      try {
        wf = JSON.parse(await (await import('node:fs/promises')).readFile(path.join(runDir, RUN_PATHS.definitionSnapshot), 'utf8'));
      } catch {
        wf = null;
      }
      entries.push({ ...summarizeRunEntry(state, wf), legacy: false });
    }
  };
  await scanDir(path.join(ws, '_dsh', 'runs'), false);
  await scanDir(path.join(ws, 'runs'), true);
  entries.sort((a, b) => String(a.runId).localeCompare(String(b.runId)));
  return entries;
}

/**
 * Public `getRunStatus(workspace, {run?, detail?})`.
 * With `run` omitted: list runs (v2 + legacy + unreadable).
 */
export async function getRunStatus(workspace, args = {}, opts = {}) {
  const clock = opts.clock;
  const runArg = args?.run;
  if (runArg === undefined || runArg === null || runArg === '') {
    const runs = await listRuns(workspace);
    return { ok: true, runs, count: runs.length, text: `共 ${runs.length} 个 run（含 legacy/unreadable 标记）；指定 run 查看详情` };
  }
  if (typeof runArg !== 'string') throw new MaterialsError('INVALID_ARGUMENT', { message: 'run 必须是 runId 字符串' });
  const rec = await loadRunForRead(workspace, runArg, { validate: null });
  if (rec.v1) return buildV1View(rec.runId, rec.state, rec.runDir);
  // Validate v2 shape (unreadable states are never silently ignored).
  const check = validateState(rec.state, { mode: 'read' });
  if (!check.ok) {
    throw new MaterialsError('RUN_UNREADABLE', {
      message: `运行状态不满足 v2 契约：${rec.runId}`,
      details: { runId: rec.runId, path: rec.stateFile, errors: check.errors },
    });
  }
  let state = rec.state;
  const journalFile = path.join(rec.runDir, RUN_PATHS.journal);
  const hasJournal = await pathExists(journalFile);
  const ev = await evidenceStatusFor({ layout: rec.layout, state });
  const cur = currentStage(state);
  const pendingPublish = state.status === 'active' && cur?.kind === 'builtin-publish';
  const drift = await deliverableDriftFor(rec.layout, state);
  // Read-only migrated v0.1 archives are history: never run recovery or
  // rebuild evidence against them (their proof pack is the legacy snapshot).
  const legacyArchive = state.legacy === true || state.readOnly === true;
  if (!legacyArchive && (hasJournal || ev.stale || pendingPublish || drift)) {
    // Reconcile anomalies under the run lock (may roll-forward a committed
    // publish / rebuild evidence; never advances stages otherwise).
    try {
      await withRunLock(rec.runDir, async (lease) => {
        try { await lease.assertOwned?.(); } catch (err) { throw err; }
        await recoverRunLocked({ workspace, runDir: rec.runDir, layout: rec.layout, requirement: rec.requirement, clock });
      }, { purpose: 'status-reconcile', clock, ...(opts.lockOptions ?? {}) });
      state = JSON.parse(await (await import('node:fs/promises')).readFile(rec.stateFile, 'utf8'));
    } catch (err) {
      if (err?.code === 'LOCK_TIMEOUT' || err?.code === 'LOCK_LOST') {
        // Fall back to the last readable state; report recovery pending.
        return { ...(await buildStatusView({ workspace, runDir: rec.runDir, state, requirement: rec.requirement, layout: rec.layout, clock })), recoveryPending: true, recoveryError: { code: err.code, message: err.message } };
      }
      throw err;
    }
  }
  return buildStatusView({ workspace, runDir: rec.runDir, state, requirement: rec.requirement, layout: rec.layout, clock });
}
