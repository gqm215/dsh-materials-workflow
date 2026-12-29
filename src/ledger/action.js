/**
 * `materials_ledger` action protocol (spec §6.5, §3.7, §5.10).
 *
 * Actions:
 *   read:  summary | next | trace-get | check
 *   write: enumerate | mark | mark-bulk | gap-add | gap-resolve | gap-accept
 *          | conflict-resolve | conflict-sync | authority-sync
 *
 * Every write runs under the run lock (recover first), records the actor in
 * `producerSessionIds`, and advances ONLY `coverage.revision` +
 * `state.dataRevisions.coverage` — never `state.revision` (B-02). Reconfirm
 * state may be set/cleared on the state document without a control-plane
 * revision bump (gap-add/mark/conflict-sync major gap rule, §5.9.3); the
 * subsequent `materials_approve(gate:'change')` is the control-plane action.
 *
 * Roles: verifier sessions are rejected for every write (`VERIFIER_IS_PRODUCER`);
 * worker writes require an existing producer relationship (`NOT_A_PRODUCER`)
 * except `enumerate`/`conflict-sync`/`authority-sync` (engine helpers, any
 * non-verifier actor). `gap-accept` and human `conflict-resolve` are owner-only.
 */

import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { readJsonIfExists, writeJsonAtomic, writeFileAtomic, hashFile } from '../fsx.js';
import { withRunLock } from '../lock.js';
import { MaterialsError } from '../errors.js';
import { nowIso } from '../time.js';
import { readState, writeState, appendEventsIdempotent } from '../journal.js';
import { resolveWorkspace } from '../run/paths.js';
import { findRunDir, loadRunForRead, resolveRunId } from '../run/resolve.js';
import { readBoard } from '../run/board-lite.js';
import { recoverRunLocked } from '../run/recover.js';
import { assertLeaseOwned } from '../run/guards.js';
import { RUN_PATHS } from '../constants.js';
import { hashCanonical, isPlainObject } from '../run/util.js';
import { gapStrategyFor } from '../run/subjects.js';
import { readCoverage, writeCoverage, emptyCoverage, applyMarkToDocs, applyMarkBatch, coverageCompleteness, statsFor, unitIdOf } from './coverage.js';
import { readGaps, writeGaps, addGap, resolveGap, acceptGap, summarizeGaps, findGap } from './gaps.js';
import { enumerateUnits, writeUnitsInventory } from './units.js';
import { validateClaims, validateTriangulation, computeKeyClaims } from './claims.js';
import { validateTraceability, summarizeTraceRows, expectedTraceRows } from './traceability.js';
import { validateConflicts, readConflicts, readAuthority, syncAuthority, authorityWinner, linkConflictGaps, applyConflictResolution, conflictsText } from './conflicts.js';
import { readManifestEntries, readExtractionIndex } from './units.js';
import { readV1View } from '../migrate/index.js';

export const LEDGER_ACTIONS = Object.freeze([
  'summary', 'next', 'trace-get', 'check',
  'enumerate', 'mark', 'mark-bulk', 'gap-add', 'gap-resolve', 'gap-accept',
  'conflict-resolve', 'conflict-sync', 'authority-sync',
]);
export const LEDGER_READ_ACTIONS = Object.freeze(['summary', 'next', 'trace-get', 'check']);
export const LEDGER_WRITE_ACTIONS = Object.freeze(['enumerate', 'mark', 'mark-bulk', 'gap-add', 'gap-resolve', 'gap-accept', 'conflict-resolve', 'conflict-sync', 'authority-sync']);

function err(code, message, details) {
  return new MaterialsError(code, { message, ...(details ? { details } : {}) });
}

function requireActor(actor) {
  if (!actor || typeof actor.sessionId !== 'string' || actor.sessionId.length === 0) {
    throw err('ACTOR_UNAVAILABLE', 'materials_ledger 写操作需要宿主注入的 actor.sessionId');
  }
}

function assertNotVerifier(state, actor) {
  if ((state.actors?.verifierSessionIds ?? []).includes(actor.sessionId)) {
    throw err('VERIFIER_IS_PRODUCER', `会话 ${actor.sessionId} 已作为验证者加入 verifierSessionIds，不得写账本/生产面`);
  }
}

/** Former owner sessions are permanently read-only after a single-handoff resume (§6.1.5/C-04). */
function assertNotFormerOwner(state, actor) {
  if (actor.sessionId === state.ownerSessionId) return;
  if ((state.ownershipHistory ?? []).some((h) => h && h.sessionId === actor.sessionId)) {
    throw err('NOT_RUN_OWNER', `会话 ${actor.sessionId} 曾是 owner，已被 materials_resume 单次交接后永久只读（当前 owner=${state.ownerSessionId}）`);
  }
}

function isProducerActor(state, board, actor) {
  if (state.ownerSessionId === actor.sessionId) return true;
  if ((state.actors?.producerSessionIds ?? []).includes(actor.sessionId)) return true;
  if ((board?.history ?? []).some((h) => h?.actor?.sessionId === actor.sessionId && ['claim', 'heartbeat', 'complete', 'fail', 'release', 'create', 'reopen'].includes(h.action))) return true;
  return (board?.tasks ?? []).some((t) => t?.claim?.sessionId === actor.sessionId);
}

function addProducer(nextState, actor) {
  if (!Array.isArray(nextState.actors.producerSessionIds)) nextState.actors.producerSessionIds = [];
  if (!nextState.actors.producerSessionIds.includes(actor.sessionId)) nextState.actors.producerSessionIds.push(actor.sessionId);
}

async function loadSnapshots(runDir) {
  const requirement = await readJsonIfExists(path.join(runDir, RUN_PATHS.requirementSnapshot)).catch(() => null);
  const workflow = await readJsonIfExists(path.join(runDir, RUN_PATHS.definitionSnapshot)).catch(() => null);
  const preset = await readJsonIfExists(path.join(runDir, RUN_PATHS.presetSnapshot)).catch(() => null);
  return { requirement, workflow, preset };
}

async function appendEvent(runDir, event, clock) {
  try {
    const txId = randomUUID();
    await appendEventsIdempotent(runDir, [{ ...event, txId }], { txId, clock });
  } catch {
    /* audit may lag; ledger files + state are authoritative */
  }
}

async function resolveRun(workspace, args, actor) {
  const ws = resolveWorkspace(workspace);
  const runId = await resolveRunId(ws, args?.run, actor, { allowOmit: true });
  const runDir = await findRunDir(ws, runId);
  return { ws, runId, runDir };
}

/**
 * Mark a state doc for reconfirm when a newly added major/blocking gap is not
 * in the confirmed plan's acceptKinds (§5.9.3). Mutates `state`; returns
 * `{reconfirmRequired, recorded}`.
 */
export function applyGapReconfirm({ state, workflow, requirement, gap, now, detectedBy = 'model' }) {
  const out = { reconfirmRequired: false, recorded: false };
  if (!gap || !['major', 'blocking'].includes(gap.severity)) return out;
  if (state.confirmations?.plan?.status !== 'confirmed') return out;
  const strategy = gapStrategyFor({ workflow, preset: null });
  const acceptKinds = new Set([
    ...(Array.isArray(strategy.acceptKinds) ? strategy.acceptKinds : []),
    ...(Array.isArray(requirement?.gapStrategy?.acceptKinds) ? requirement.gapStrategy.acceptKinds : []),
  ]);
  if (acceptKinds.has(gap.kind)) return out;
  const mode = workflow?.reconfirm ?? 'on-change';
  const detail = `新增重大缺口 ${gap.id}（${gap.kind}/${gap.severity}）：${gap.impact}`;
  if (mode === 'never') {
    state.changeRecords.push({ at: now, kind: 'gap', detail: `${detail}（workflow.reconfirm=never，仅记录披露）`, detectedBy, reconfirmRequired: false, revision: state.revision });
    out.recorded = true;
    return out;
  }
  state.changeRecords.push({ at: now, kind: 'gap', detail, detectedBy, reconfirmRequired: true, revision: state.revision });
  const affects = Array.isArray(gap.requirementIds) && gap.requirementIds.length > 0 ? ['requirement', 'plan'] : ['plan'];
  if (!state.reconfirm) {
    state.reconfirm = {
      required: true,
      reason: `新增重大缺口 ${gap.id}（${gap.kind}/${gap.severity}）不在已确认计划的 acceptKinds 内`,
      sinceRevision: state.revision,
      changes: [{ kind: 'gap', detail, at: now }],
      affects,
      createdAt: now,
    };
  } else {
    state.reconfirm.changes = Array.isArray(state.reconfirm.changes) ? state.reconfirm.changes : [];
    state.reconfirm.changes.push({ kind: 'gap', detail, at: now });
    state.reconfirm.affects = [...new Set([...(state.reconfirm.affects ?? []), ...affects])];
  }
  out.reconfirmRequired = true;
  out.recorded = true;
  return out;
}

function newlyAddedGaps(beforeDoc, afterDoc) {
  const before = new Set((beforeDoc?.gaps ?? []).map((g) => g?.id));
  return (afterDoc?.gaps ?? []).filter((g) => g && !before.has(g.id));
}

function applyNewGapReconfirm({ state, workflow, requirement, beforeGaps, afterGaps, now, detectedBy = 'model' }) {
  const added = newlyAddedGaps(beforeGaps, afterGaps);
  let reconfirmRequired = false;
  for (const gap of added) {
    const res = applyGapReconfirm({ state, workflow, requirement, gap, now, detectedBy });
    if (res.reconfirmRequired) reconfirmRequired = true;
  }
  return { reconfirmRequired, addedGapIds: added.map((g) => g.id) };
}

/** Bump coverage revision + updatedAt for gap/conflict-only writes. */
function bumpCoverage(cov, now) {
  return { ...cov, revision: (Number.isInteger(cov.revision) ? cov.revision : 0) + 1, updatedAt: now, stats: statsFor(cov.units) };
}

/** Build the compact ledger summary returned by read/write actions. */
async function ledgerView({ state, runDir, workflow, requirement, preset, coverage, gapsDoc, board }) {
  const claimsRes = await validateClaims({ runDir, requirement });
  const conflicts = await readConflicts(runDir);
  const authority = (await readAuthority(runDir)) ?? null;
  const traceDraft = await readJsonIfExists(path.join(runDir, '30_draft', 'traceability.json')).catch(() => null);
  return {
    runId: state.runId,
    revision: state.revision,
    dataRevisions: { ...state.dataRevisions },
    coverage: {
      revision: coverage.revision,
      stats: coverage.stats ?? statsFor(coverage.units),
      unitTypes: coverage.unitTypes ?? {},
      unitCount: coverage.units.length,
      pending: coverage.units.filter((u) => u.state === 'pending').map((u) => u.unitId),
      failedUncertain: coverage.units.filter((u) => u.state === 'failed' || u.state === 'uncertain').map((u) => ({ unitId: u.unitId, state: u.state, gapId: u.gapId ?? null })),
    },
    gaps: summarizeGaps(gapsDoc),
    claims: {
      total: claimsRes.claims.length,
      keyClaims: claimsRes.keyClaims,
      singleSourceKeyClaims: claimsRes.singleSourceKeyClaims,
      inferenceKeyClaims: claimsRes.inferenceKeyClaims,
      ok: claimsRes.ok,
      failures: claimsRes.failures.length,
    },
    conflicts: {
      total: conflicts.rows.length,
      open: conflicts.rows.filter((c) => c?.status === 'open').length,
      resolved: conflicts.rows.filter((c) => c?.status === 'resolved').length,
    },
    authority: authority ? { order: authority.order, rule: authority.rule, origin: authority.origin, supplemented: authority.supplemented === true } : null,
    trace: traceDraft && Array.isArray(traceDraft.rows) ? summarizeTraceRows(traceDraft.rows) : null,
    roles: {
      producers: state.actors?.producerSessionIds ?? [],
      verifiers: state.actors?.verifierSessionIds ?? [],
    },
    board: { revision: board?.revision ?? 0, tasks: (board?.tasks ?? []).length },
    reconfirm: state.reconfirm ?? null,
  };
}

async function readAction({ workspace, args, actor }) {
  const { runId, runDir } = await resolveRun(workspace, args, actor);
  if (await readV1View(workspace, runId)) throw err('LEGACY_RUN_READ_ONLY', `v1 run ${runId} 只读；materials_ledger 仅支持 v2 run；请先 materials migrate --run ${runId}`);
  const rec = await loadRunForRead(workspace, runId, { validate: null });
  if (rec.v1) throw err('LEGACY_RUN_READ_ONLY', `v1 run ${runId} 只读；materials_ledger 仅支持 v2 run；请先 materials migrate --run ${runId}`);
  const state = rec.state;
  const { requirement, workflow } = await loadSnapshots(runDir);
  const board = await readBoard(runDir, { runId });
  const coverage = await readCoverage(runDir, { runId });
  const gapsDoc = await readGaps(runDir, { runId });
  const action = args.action;
  if (action === 'summary') {
    const view = await ledgerView({ state, runDir, workflow, requirement, preset: null, coverage, gapsDoc, board });
    return { ok: true, action: 'summary', ...view };
  }
  if (action === 'next') {
    const limit = Number.isInteger(args.limit) && args.limit > 0 ? Math.min(args.limit, 200) : 20;
    const pending = coverage.units.filter((u) => u.state === 'pending');
    const nextUnits = pending.slice(0, limit).map((u) => ({ unitId: u.unitId, type: u.type, key: u.key, sourceId: u.sourceId ?? null, label: u.label ?? null, anchor: u.anchor ?? null }));
    const failedUncertain = coverage.units.filter((u) => u.state === 'failed' || u.state === 'uncertain').map((u) => ({ unitId: u.unitId, state: u.state, gapId: u.gapId ?? null, reason: u.reason ?? null }));
    return {
      ok: true,
      action: 'next',
      runId,
      revision: state.revision,
      coverageRevision: coverage.revision,
      pendingCount: pending.length,
      pendingByType: pending.reduce((acc, u) => { acc[u.type] = (acc[u.type] ?? 0) + 1; return acc; }, {}),
      nextUnits,
      failedUncertain,
      openGaps: summarizeGaps(gapsDoc).openGapIds,
      nextActions: nextUnits.length > 0
        ? [{ tool: 'materials_ledger', args: { run: runId, action: 'mark-bulk', marks: nextUnits.map((u) => ({ unitId: u.unitId, state: 'used', refs: [], reason: 'TODO' })) }, reason: `处理下一批 ${nextUnits.length} 个 pending 单元（请填 refs/reason 后调用 mark 或 mark-bulk）` }]
        : [],
    };
  }
  if (action === 'trace-get') {
    const mode = args.mode === 'final' ? 'final' : 'draft';
    const rel = mode === 'final' ? '50_final/traceability.json' : '30_draft/traceability.json';
    const file = path.join(runDir, ...rel.split('/'));
    let doc = null;
    let sha256 = null;
    try {
      doc = await readJsonIfExists(file);
      sha256 = await hashFile(file);
    } catch {
      doc = null;
    }
    return { ok: true, action: 'trace-get', runId, mode, file: rel, exists: doc !== null, doc, sha256, expected: await expectedTraceRows({ runDir, requirement }) };
  }
  if (action === 'check') {
    const gaps = gapsDoc;
    const covCheck = coverageCompleteness({ coverage, gaps, workflow });
    const claimsRes = await validateClaims({ runDir, requirement });
    const manifest = (await readManifestEntries(runDir)).entries;
    const conflicts = await validateConflicts({ runDir, requirement, workflow, manifestEntries: manifest, claimsRows: claimsRes.claims, gapsDoc: gaps, authorityDoc: await readAuthority(runDir) });
    const draft = await validateTraceability({ runDir, requirement, workflow, mode: 'draft', state, claims: claimsRes.claims, gapsDoc: gaps });
    let final = null;
    if (await readJsonIfExists(path.join(runDir, '50_final', 'traceability.json')).catch(() => null)) {
      final = await validateTraceability({ runDir, requirement, workflow, mode: 'final', state, claims: claimsRes.claims, gapsDoc: gaps });
    }
    const ok = covCheck.ok && claimsRes.ok && conflicts.ok && draft.ok && (final === null || final.ok);
    return {
      ok,
      action: 'check',
      runId,
      checks: {
        coverage: { ok: covCheck.ok, failures: covCheck.failures, scope: covCheck.scope },
        claims: { ok: claimsRes.ok, failures: claimsRes.failures, scope: claimsRes.scope },
        triangulation: { ok: claimsRes.triangulation?.ok !== false, ...(claimsRes.triangulation ?? {}) },
        conflicts: { ok: conflicts.ok, failures: conflicts.failures, scope: conflicts.scope },
        traceabilityDraft: { ok: draft.ok, failures: draft.failures, scope: draft.scope },
        ...(final ? { traceabilityFinal: { ok: final.ok, failures: final.failures, scope: final.scope } } : {}),
      },
    };
  }
  throw err('LEDGER_ACTION_REQUIRED', `materials_ledger 未知 action：${String(action)}（允许 ${LEDGER_ACTIONS.join('|')}）`);
}

async function writeAction({ workspace, args, actor, opts }) {
  const clock = opts.clock;
  requireActor(actor);
  const action = args.action;
  const { ws, runId, runDir } = await resolveRun(workspace, args, actor);
  if (await readV1View(ws, runId)) throw err('LEGACY_RUN_READ_ONLY', `v1 run ${runId} 只读：materials_ledger 不可用；请先 materials migrate --run ${runId}`, { runId });
  // v1 runs are read-only for ledger writes (checked before locking; no v1 writes).
  const rec = await loadRunForRead(ws, runId, { validate: null });
  if (rec.v1) throw err('LEGACY_RUN_READ_ONLY', `v1 run ${runId} 只读：materials_ledger 不可用；请先 materials migrate --run ${runId}`, { runId });
  return withRunLock(runDir, async (lease) => {
    const now = nowIso(clock);
    await assertLeaseOwned(lease);
    await recoverRunLocked({ workspace: ws, runDir, clock });
    let state = await readState(runDir, { allowMissing: false });
    assertNotVerifier(state, actor);
    assertNotFormerOwner(state, actor);
    if (state.status !== 'active') throw err('RUN_NOT_ACTIVE', `run 状态为 ${state.status}，仅 active 可写账本`);
    const { requirement, workflow, preset } = await loadSnapshots(runDir);
    const board = await readBoard(runDir, { runId });
    const ownerOnly = action === 'gap-accept' || action === 'conflict-resolve' && args?.resolution?.by === 'human';
    if (ownerOnly) {
      if (state.ownerSessionId !== actor.sessionId) {
        throw err('NOT_RUN_OWNER', `只有 owner 会话可执行 ${action}${args?.resolution?.by === 'human' ? '（human 裁定）' : ''}（owner=${state.ownerSessionId}，调用者=${actor.sessionId}）`);
      }
    } else if (!['enumerate', 'conflict-sync', 'authority-sync'].includes(action)) {
      if (!isProducerActor(state, board, actor)) {
        throw err('NOT_A_PRODUCER', `会话 ${actor.sessionId} 既不是 owner，也没有 producer 任务归属/认领记录，不能写账本（先用 materials_task claim 生产任务）`);
      }
    }
    let coverage = await readCoverage(runDir, { runId });
    let gapsDoc = await readGaps(runDir, { runId });
    // ---- enumerate ----
    if (action === 'enumerate') {
      const existing = coverage.units.length > 0 ? coverage : null;
      const res = await enumerateUnits({ runDir, runId, workflow, existingCoverage: existing, now });
      coverage = res.coverage;
      if (!res.changed && existing) {
        return { ok: true, action: 'enumerate', runId, changed: false, added: [], vanished: [], reused: res.reused.length, unitCount: coverage.units.length, stats: coverage.stats, coverageRevision: coverage.revision, revision: state.revision, warnings: res.warnings };
      }
      const inv = await writeUnitsInventory(runDir, res.inventory);
      await writeCoverage(runDir, coverage, { now });
      const authority = syncAuthority({ runDir, requirement, preset, workflow, manifestEntries: res.manifestEntries, now });
      const existingAuth = await readAuthority(runDir);
      const authChanged = !existingAuth || hashCanonical(existingAuth) !== hashCanonical(authority);
      if (authChanged) await writeJsonAtomic(path.join(runDir, 'ledger', 'authority.json'), authority);
      const nextState = structuredClone(state);
      addProducer(nextState, actor);
      nextState.dataRevisions = { ...nextState.dataRevisions, coverage: coverage.revision };
      nextState.updatedAt = now;
      await assertLeaseOwned(lease);
      await writeState(runDir, nextState);
      await appendEvent(runDir, { type: 'ledger/enumerated', runId, revision: state.revision, coverageRevision: coverage.revision, added: res.added, vanished: res.vanished, units: coverage.units.length, authorityChanged: authChanged }, clock);
      return {
        ok: true,
        action: 'enumerate',
        runId,
        changed: true,
        added: res.added,
        vanished: res.vanished,
        reused: res.reused.length,
        unitCount: coverage.units.length,
        stats: coverage.stats,
        coverageRevision: coverage.revision,
        unitsFile: inv,
        authority: { order: authority.order, rule: authority.rule, origin: authority.origin, supplemented: authority.supplemented },
        revision: state.revision,
        warnings: res.warnings,
      };
    }

    // ---- mark ----
    if (action === 'mark') {
      const mark = {
        unitId: args.unitId ?? args.id,
        state: args.state ?? args.to,
        reason: args.reason,
        refs: args.refs,
        claimId: args.claimId,
        claimIds: args.claimIds,
        artifact: args.artifact,
        location: args.location,
        evidence: args.evidence,
        gapId: args.gapId,
        authority: args.authority,
      };
      const beforeGaps = gapsDoc;
      const res = applyMarkToDocs({ coverage, gapsDoc, mark, actor, now, exclusionReasons: null, workflow });
      coverage = res.coverage;
      gapsDoc = res.gapsDoc;
      if (!res.result.changed) {
        return { ok: true, action: 'mark', runId, ...res.result, coverageRevision: coverage.revision, stats: coverage.stats, gaps: summarizeGaps(gapsDoc), revision: state.revision, replayed: true };
      }
      const nextState = structuredClone(state);
      addProducer(nextState, actor);
      const rec = applyNewGapReconfirm({ state: nextState, workflow, requirement, beforeGaps, afterGaps: gapsDoc, now, detectedBy: 'engine' });
      nextState.dataRevisions = { ...nextState.dataRevisions, coverage: coverage.revision };
      nextState.updatedAt = now;
      await assertLeaseOwned(lease);
      await writeJsonAtomic(path.join(runDir, 'ledger', 'coverage.json'), coverage);
      // gapsDoc revision was bumped by addGap/resolveGap inside applyMark; ensure updatedAt.
      await writeGaps(runDir, { ...gapsDoc, updatedAt: now }, { now });
      await writeState(runDir, nextState);
      await appendEvent(runDir, { type: 'ledger/marked', runId, revision: state.revision, coverageRevision: coverage.revision, unitId: res.result.unitId, from: res.result.from, to: res.result.to, reason: res.result.reason, gapId: res.result.gapId ?? null, actor: { sessionId: actor.sessionId }, reconfirmRequired: rec.reconfirmRequired }, clock);
      return {
        ok: true,
        action: 'mark',
        runId,
        ...res.result,
        stats: coverage.stats,
        gaps: summarizeGaps(gapsDoc),
        reconfirmRequired: rec.reconfirmRequired,
        addedGapIds: rec.addedGapIds,
        coverageRevision: coverage.revision,
        revision: state.revision,
      };
    }

    // ---- mark-bulk ----
    if (action === 'mark-bulk') {
      const marksRaw = args.marks ?? args.items ?? args.updates;
      if (!Array.isArray(marksRaw)) throw err('INVALID_ARGUMENT', 'mark-bulk 需要 marks（或 items/updates）数组');
      const marks = marksRaw.map((m) => (isPlainObject(m) ? { ...m } : m));
      const beforeGaps = gapsDoc;
      const res = applyMarkBatch({ coverage, gapsDoc, marks, actor, now, exclusionReasons: null, workflow });
      coverage = res.coverage;
      gapsDoc = res.gapsDoc;
      if (!res.changed) {
        return { ok: true, action: 'mark-bulk', runId, results: res.results, changed: false, coverageRevision: coverage.revision, stats: coverage.stats, gaps: summarizeGaps(gapsDoc), revision: state.revision, replayed: true };
      }
      const nextState = structuredClone(state);
      addProducer(nextState, actor);
      const rec = applyNewGapReconfirm({ state: nextState, workflow, requirement, beforeGaps, afterGaps: gapsDoc, now, detectedBy: 'engine' });
      nextState.dataRevisions = { ...nextState.dataRevisions, coverage: coverage.revision };
      nextState.updatedAt = now;
      await assertLeaseOwned(lease);
      await writeJsonAtomic(path.join(runDir, 'ledger', 'coverage.json'), coverage);
      await writeGaps(runDir, { ...gapsDoc, updatedAt: now }, { now });
      await writeState(runDir, nextState);
      await appendEvent(runDir, { type: 'ledger/mark-bulk', runId, revision: state.revision, coverageRevision: coverage.revision, changed: res.results.filter((r) => r.changed).length, actor: { sessionId: actor.sessionId }, reconfirmRequired: rec.reconfirmRequired }, clock);
      return {
        ok: true,
        action: 'mark-bulk',
        runId,
        results: res.results,
        changed: true,
        stats: coverage.stats,
        gaps: summarizeGaps(gapsDoc),
        reconfirmRequired: rec.reconfirmRequired,
        addedGapIds: rec.addedGapIds,
        coverageRevision: coverage.revision,
        revision: state.revision,
      };
    }

    // ---- gap-add ----
    if (action === 'gap-add') {
      const beforeGaps = gapsDoc;
      const input = {
        id: args.id ?? args.gapId,
        key: args.key,
        kind: args.kind,
        severity: args.severity,
        unitIds: args.unitIds,
        sourceIds: args.sourceIds,
        requirementIds: args.requirementIds,
        impact: args.impact ?? args.description,
        disclosure: args.disclosure,
        origin: args.origin ?? 'model',
      };
      const added = addGap(gapsDoc, input, { now, actor });
      gapsDoc = added.doc;
      if (!added.created) {
        return { ok: true, action: 'gap-add', runId, gap: added.gap, created: false, gaps: summarizeGaps(gapsDoc), coverageRevision: coverage.revision, revision: state.revision, replayed: true };
      }
      coverage = bumpCoverage(coverage, now);
      const nextState = structuredClone(state);
      addProducer(nextState, actor);
      const rec = applyGapReconfirm({ state: nextState, workflow, requirement, gap: added.gap, now, detectedBy: 'model' });
      nextState.dataRevisions = { ...nextState.dataRevisions, coverage: coverage.revision };
      nextState.updatedAt = now;
      await assertLeaseOwned(lease);
      await writeJsonAtomic(path.join(runDir, 'ledger', 'coverage.json'), coverage);
      await writeGaps(runDir, { ...gapsDoc, updatedAt: now }, { now });
      await writeState(runDir, nextState);
      await appendEvent(runDir, { type: 'ledger/gap-added', runId, revision: state.revision, coverageRevision: coverage.revision, gapId: added.gap.id, kind: added.gap.kind, severity: added.gap.severity, actor: { sessionId: actor.sessionId }, reconfirmRequired: rec.reconfirmRequired }, clock);
      return {
        ok: true,
        action: 'gap-add',
        runId,
        gap: added.gap,
        created: true,
        gaps: summarizeGaps(gapsDoc),
        reconfirmRequired: rec.reconfirmRequired,
        reconfirm: nextState.reconfirm ?? null,
        coverageRevision: coverage.revision,
        revision: state.revision,
      };
    }

    // ---- gap-resolve ----
    if (action === 'gap-resolve') {
      const beforeGaps = gapsDoc;
      const gapId = args.gapId ?? args.id;
      const res = resolveGap(gapsDoc, { gapId, resolution: args.resolution, evidence: args.evidence }, { now, actor });
      gapsDoc = res.doc;
      if (!res.changed) {
        return { ok: true, action: 'gap-resolve', runId, gap: res.gap, changed: false, gaps: summarizeGaps(gapsDoc), coverageRevision: coverage.revision, revision: state.revision, replayed: true };
      }
      coverage = bumpCoverage(coverage, now);
      const nextState = structuredClone(state);
      addProducer(nextState, actor);
      const rec = applyNewGapReconfirm({ state: nextState, workflow, requirement, beforeGaps, afterGaps: gapsDoc, now, detectedBy: 'engine' });
      nextState.dataRevisions = { ...nextState.dataRevisions, coverage: coverage.revision };
      nextState.updatedAt = now;
      await assertLeaseOwned(lease);
      await writeJsonAtomic(path.join(runDir, 'ledger', 'coverage.json'), coverage);
      await writeGaps(runDir, { ...gapsDoc, updatedAt: now }, { now });
      await writeState(runDir, nextState);
      await appendEvent(runDir, { type: 'ledger/gap-resolved', runId, revision: state.revision, coverageRevision: coverage.revision, gapId: res.gap.id, actor: { sessionId: actor.sessionId } }, clock);
      return { ok: true, action: 'gap-resolve', runId, gap: res.gap, changed: true, gaps: summarizeGaps(gapsDoc), reconfirmRequired: rec.reconfirmRequired, coverageRevision: coverage.revision, revision: state.revision };
    }

    // ---- gap-accept (owner only; human acknowledgement ≠ verified) ----
    if (action === 'gap-accept') {
      const ids = Array.isArray(args.gapIds) ? args.gapIds : [args.gapId ?? args.id].filter(Boolean);
      if (ids.length === 0) throw err('INVALID_ARGUMENT', 'gap-accept 需要 gapId 或 gapIds');
      let changed = false;
      const accepted = [];
      for (const gid of ids) {
        const res = acceptGap(gapsDoc, { gapId: gid, note: args.note }, { now, actor });
        gapsDoc = res.doc;
        accepted.push({ gapId: res.gap.id, status: res.gap.status, changed: res.changed });
        if (res.changed) changed = true;
      }
      if (!changed) {
        return { ok: true, action: 'gap-accept', runId, accepted, changed: false, gaps: summarizeGaps(gapsDoc), coverageRevision: coverage.revision, revision: state.revision, replayed: true };
      }
      coverage = bumpCoverage(coverage, now);
      const nextState = structuredClone(state);
      addProducer(nextState, actor);
      nextState.dataRevisions = { ...nextState.dataRevisions, coverage: coverage.revision };
      nextState.updatedAt = now;
      await assertLeaseOwned(lease);
      await writeJsonAtomic(path.join(runDir, 'ledger', 'coverage.json'), coverage);
      await writeGaps(runDir, { ...gapsDoc, updatedAt: now }, { now });
      await writeState(runDir, nextState);
      await appendEvent(runDir, { type: 'ledger/gap-accepted', runId, revision: state.revision, coverageRevision: coverage.revision, gapIds: ids, actor: { sessionId: actor.sessionId } }, clock);
      return { ok: true, action: 'gap-accept', runId, accepted, changed: true, gaps: summarizeGaps(gapsDoc), coverageRevision: coverage.revision, revision: state.revision };
    }

    // ---- conflict-sync: link open conflicts to gaps idempotently ----
    if (action === 'conflict-sync') {
      const cinfo = await readConflicts(runDir);
      if (!cinfo.exists || cinfo.error) throw err('INVALID_ARGUMENT', `conflicts.jsonl ${cinfo.exists ? '无法解析' : '不存在'}，无法同步缺口`);
      const beforeGaps = gapsDoc;
      const linked = linkConflictGaps({ gapsDoc, conflicts: cinfo.rows, now });
      gapsDoc = linked.gapsDoc;
      const gapsChanged = linked.created.length > 0 || linked.linked.length > 0;
      let conflictsChanged = linked.changed;
      if (conflictsChanged) await writeFileAtomic(path.join(runDir, '20_corpus', 'conflicts.jsonl'), conflictsText(linked.conflicts));
      if (!gapsChanged && !conflictsChanged) {
        return { ok: true, action: 'conflict-sync', runId, changed: false, created: [], existing: linked.linked, gapIdByConflict: linked.gapIdByConflict, gaps: summarizeGaps(gapsDoc), coverageRevision: coverage.revision, revision: state.revision };
      }
      coverage = bumpCoverage(coverage, now);
      const nextState = structuredClone(state);
      addProducer(nextState, actor);
      const rec = applyNewGapReconfirm({ state: nextState, workflow, requirement, beforeGaps, afterGaps: gapsDoc, now, detectedBy: 'engine' });
      nextState.dataRevisions = { ...nextState.dataRevisions, coverage: coverage.revision };
      nextState.updatedAt = now;
      await assertLeaseOwned(lease);
      await writeJsonAtomic(path.join(runDir, 'ledger', 'coverage.json'), coverage);
      await writeGaps(runDir, { ...gapsDoc, updatedAt: now }, { now });
      await writeState(runDir, nextState);
      await appendEvent(runDir, { type: 'ledger/conflict-sync', runId, revision: state.revision, coverageRevision: coverage.revision, created: linked.created, linked: linked.linked, actor: { sessionId: actor.sessionId }, reconfirmRequired: rec.reconfirmRequired }, clock);
      return { ok: true, action: 'conflict-sync', runId, changed: true, created: linked.created, existing: linked.linked, gapIdByConflict: linked.gapIdByConflict, gaps: summarizeGaps(gapsDoc), reconfirmRequired: rec.reconfirmRequired, coverageRevision: coverage.revision, revision: state.revision };
    }

    // ---- conflict-resolve ----
    if (action === 'conflict-resolve') {
      const cinfo = await readConflicts(runDir);
      if (!cinfo.exists || cinfo.error) throw err('INVALID_ARGUMENT', `conflicts.jsonl ${cinfo.exists ? '无法解析' : '不存在'}，无法裁定`);
      const conflictId = args.conflictId ?? args.id;
      const resolution = args.resolution ?? { by: args.by, winner: args.winner, rationale: args.rationale, note: args.note, resultClaimId: args.resultClaimId, mergeRule: args.mergeRule };
      if (!isPlainObject(resolution)) throw err('INVALID_ARGUMENT', 'conflict-resolve 需要 resolution 对象（by/winner/rationale）');
      if (resolution.by === 'human') {
        if (state.ownerSessionId !== actor.sessionId) throw err('NOT_RUN_OWNER', 'human 冲突裁定只能由 owner 转发（且必须 humanConfirmed:true + note；不得由模型伪造）');
        if (resolution.humanConfirmed !== true) throw err('INVALID_ARGUMENT', "human 裁定需要 humanConfirmed:true（真人回答/裁决）与 note");
        if (typeof resolution.note !== 'string' || resolution.note.trim().length === 0) throw err('INVALID_ARGUMENT', 'human 裁定需要非空 note');
      }
      const authority = (await readAuthority(runDir)) ?? syncAuthority({ runDir, requirement, preset, workflow, manifestEntries: (await readManifestEntries(runDir)).entries, now });
      const target = cinfo.rows.find((c) => c && c.id === conflictId);
      if (!target) throw err('CONFLICT_NOT_FOUND', `找不到冲突：${String(conflictId)}`);
      const sources = Array.isArray(target.sources) ? target.sources.filter((s) => typeof s === 'string') : [];
      if (resolution.by === 'authority-order') {
        const expected = authorityWinner({ sources, order: authority.order ?? [], rule: authority.rule ?? 'earlier-wins' });
        if (resolution.winner !== expected) {
          throw err('INVALID_ARGUMENT', `authority-order 的 winner 必须是权威序更高的来源：期望 ${String(expected)}（rule=${authority.rule ?? 'earlier-wins'}），收到 ${String(resolution.winner)}`);
        }
      }
      if (resolution.by === 'merge') {
        const claimId = resolution.resultClaimId;
        const claimsRes = await validateClaims({ runDir, requirement });
        const merged = claimsRes.claims.find((c) => c.id === claimId);
        if (!merged) throw err('INVALID_ARGUMENT', `merge 需要存在的 resultClaimId（实际 ${String(claimId)}）`);
        const mergedSources = new Set((merged.sources ?? []).map((s) => s?.source).filter((x) => typeof x === 'string'));
        for (const src of sources) if (!mergedSources.has(src)) throw err('INVALID_ARGUMENT', `merge 结果 claim ${claimId} 未包含冲突来源 ${src}`);
      }
      const beforeGaps = gapsDoc;
      const applied = applyConflictResolution({ conflicts: cinfo.rows, conflictId, resolution, actor, now });
      await writeFileAtomic(path.join(runDir, '20_corpus', 'conflicts.jsonl'), conflictsText(applied.conflicts));
      let gapResolved = null;
      if (typeof target.gapId === 'string') {
        const g = findGap(gapsDoc, target.gapId);
        if (g && g.status === 'open') {
          const r = resolveGap(gapsDoc, {
            gapId: g.id,
            resolution: `冲突 ${conflictId} 已裁定（by=${resolution.by}，winner=${resolution.winner}）：${resolution.rationale}`,
            evidence: [conflictId],
          }, { now, actor });
          gapsDoc = r.doc;
          gapResolved = g.id;
        }
      }
      coverage = bumpCoverage(coverage, now);
      const nextState = structuredClone(state);
      addProducer(nextState, actor);
      nextState.dataRevisions = { ...nextState.dataRevisions, coverage: coverage.revision };
      nextState.updatedAt = now;
      await assertLeaseOwned(lease);
      await writeJsonAtomic(path.join(runDir, 'ledger', 'coverage.json'), coverage);
      if (gapResolved || JSON.stringify(beforeGaps) !== JSON.stringify(gapsDoc)) await writeGaps(runDir, { ...gapsDoc, updatedAt: now }, { now });
      await writeState(runDir, nextState);
      await appendEvent(runDir, { type: 'ledger/conflict-resolved', runId, revision: state.revision, coverageRevision: coverage.revision, conflictId, by: resolution.by, winner: resolution.winner, gapResolved, actor: { sessionId: actor.sessionId } }, clock);
      return {
        ok: true,
        action: 'conflict-resolve',
        runId,
        conflictId,
        conflict: applied.conflict,
        gapResolved,
        gaps: summarizeGaps(gapsDoc),
        coverageRevision: coverage.revision,
        revision: state.revision,
      };
    }

    // ---- authority-sync ----
    if (action === 'authority-sync') {
      const manifest = (await readManifestEntries(runDir)).entries;
      const authority = syncAuthority({ runDir, requirement, preset, workflow, manifestEntries: manifest, now });
      const prev = await readAuthority(runDir);
      if (prev && hashCanonical(prev) === hashCanonical(authority)) {
        return { ok: true, action: 'authority-sync', runId, changed: false, authority: { order: authority.order, rule: authority.rule, origin: authority.origin, supplemented: authority.supplemented }, coverageRevision: coverage.revision, revision: state.revision };
      }
      await writeJsonAtomic(path.join(runDir, 'ledger', 'authority.json'), authority);
      coverage = bumpCoverage(coverage, now);
      const nextState = structuredClone(state);
      addProducer(nextState, actor);
      nextState.dataRevisions = { ...nextState.dataRevisions, coverage: coverage.revision };
      nextState.updatedAt = now;
      await assertLeaseOwned(lease);
      await writeJsonAtomic(path.join(runDir, 'ledger', 'coverage.json'), coverage);
      await writeState(runDir, nextState);
      await appendEvent(runDir, { type: 'ledger/authority-synced', runId, revision: state.revision, coverageRevision: coverage.revision, order: authority.order, rule: authority.rule, origin: authority.origin, actor: { sessionId: actor.sessionId } }, clock);
      return { ok: true, action: 'authority-sync', runId, changed: true, authority: { order: authority.order, rule: authority.rule, origin: authority.origin, supplemented: authority.supplemented, declaredOrigin: authority.declaredOrigin }, coverageRevision: coverage.revision, revision: state.revision };
    }

    throw err('LEDGER_ACTION_REQUIRED', `materials_ledger 未知 action：${String(action)}（允许 ${LEDGER_ACTIONS.join('|')}）`);
  }, { purpose: 'ledger', clock, ...(opts.lockOptions ?? {}) });
}

/**
 * `materials_ledger` entry (spec §2.3/§5.10).
 * @param {string} workspace
 * @param {object} args `{run?, action, ...}`
 * @param {{sessionId:string, agentKind?:string, source?:string}} actor
 * @param {{clock?:()=>Date, lockOptions?:object}} [opts]
 */
export async function ledgerAction(workspace, args = {}, actor = {}, opts = {}) {
  if (!isPlainObject(args)) throw err('INVALID_ARGUMENT', 'materials_ledger 参数必须是对象');
  const action = args.action;
  if (typeof action !== 'string' || action.length === 0) {
    throw err('LEDGER_ACTION_REQUIRED', `materials_ledger 需要 action（允许 ${LEDGER_ACTIONS.join('|')}）`);
  }
  if (!LEDGER_ACTIONS.includes(action)) {
    throw err('LEDGER_ACTION_REQUIRED', `materials_ledger 未知 action：${String(action)}（允许 ${LEDGER_ACTIONS.join('|')}）`);
  }
  if (LEDGER_READ_ACTIONS.includes(action)) {
    return readAction({ workspace, args, actor: actor ?? {}, opts });
  }
  return writeAction({ workspace, args, actor, opts });
}

export default ledgerAction;
