/**
 * Coverage ledger state machine (spec §3.7.1, §6.5, TEST-LEDGER-02…06).
 *
 * States: pending -> used|cited|uncertain|failed|excluded; used<->cited;
 * used|cited -> uncertain|failed|excluded; uncertain<->failed;
 * uncertain|failed -> used|cited (resolves the linked gap);
 * excluded -> used|cited (needs explicit authority human|policy).
 * `pending` is never reachable again; same-state marks are idempotent.
 *
 * All functions are pure over `{coverage, gapsDoc}` clones; the action layer
 * (action.js) holds the run lock and writes the documents atomically.
 */

import path from 'node:path';
import { readJsonIfExists, writeJsonAtomic } from '../fsx.js';
import { MaterialsError } from '../errors.js';
import { nowIso } from '../time.js';
import { isPlainObject } from '../run/util.js';
import { addGap, findGap, resolveGap } from './gaps.js';

export const COVERAGE_KIND = 'materials-workflow/coverage';
export const COVERAGE_SCHEMA_VERSION = 2;
export const COVERAGE_STATES = Object.freeze(['pending', 'used', 'cited', 'uncertain', 'failed', 'excluded']);
export const COVERAGE_STATE_SET = new Set(COVERAGE_STATES);
export const DEFAULT_EXCLUSION_REASONS = Object.freeze([
  'duplicate',
  'out-of-scope',
  'obsolete',
  'unreadable',
  'user-excluded',
  'unit-vanished',
]);
export const REQUIRED_EXCLUSION_REASONS = DEFAULT_EXCLUSION_REASONS;

export const ALLOWED_TRANSITIONS = Object.freeze({
  pending: Object.freeze(['used', 'cited', 'uncertain', 'failed', 'excluded']),
  used: Object.freeze(['cited', 'uncertain', 'failed', 'excluded']),
  cited: Object.freeze(['used', 'uncertain', 'failed', 'excluded']),
  uncertain: Object.freeze(['failed', 'used', 'cited']),
  failed: Object.freeze(['uncertain', 'used', 'cited']),
  excluded: Object.freeze(['used', 'cited']),
});

export function coverageFile(runDir) {
  return path.join(path.resolve(runDir), 'ledger', 'coverage.json');
}

export function emptyCoverage(runId, now = nowIso()) {
  return {
    schemaVersion: COVERAGE_SCHEMA_VERSION,
    kind: COVERAGE_KIND,
    runId,
    revision: 0,
    updatedAt: now,
    unitTypes: {},
    units: [],
    stats: statsFor([]),
  };
}

export async function readCoverage(runDir, { runId = null } = {}) {
  const file = coverageFile(runDir);
  let doc;
  try {
    doc = await readJsonIfExists(file);
  } catch {
    doc = null;
  }
  if (!isPlainObject(doc) || !Array.isArray(doc.units)) {
    return emptyCoverage(runId ?? path.basename(path.resolve(runDir)));
  }
  return {
    ...doc,
    schemaVersion: COVERAGE_SCHEMA_VERSION,
    kind: COVERAGE_KIND,
    revision: Number.isInteger(doc.revision) ? doc.revision : 0,
    unitTypes: isPlainObject(doc.unitTypes) ? doc.unitTypes : {},
    units: doc.units,
    stats: doc.stats ?? statsFor(doc.units),
  };
}

export function unitIdOf(unit) {
  return unit?.unitId ?? unit?.id ?? null;
}

/** Recompute stats from units: covered = used + cited (excluded/failed/uncertain never count). */
export function statsFor(units) {
  const stats = {
    total: 0,
    pending: 0,
    used: 0,
    cited: 0,
    uncertain: 0,
    failed: 0,
    excluded: 0,
    covered: 0,
  };
  for (const u of units ?? []) {
    if (!u || typeof u !== 'object') continue;
    stats.total += 1;
    const s = u.state;
    if (Object.hasOwn(stats, s) && s !== 'total' && s !== 'covered') stats[s] += 1;
  }
  stats.covered = stats.used + stats.cited;
  return stats;
}

/**
 * Validate a transition (same-state is idempotent and reported separately).
 * Returns `{ok, code?, message?}`; never throws.
 */
export function validateTransition(from, to) {
  if (!COVERAGE_STATE_SET.has(from)) return { ok: false, code: 'INVALID_UNIT_TRANSITION', message: `unknown from-state ${String(from)}` };
  if (!COVERAGE_STATE_SET.has(to)) return { ok: false, code: 'INVALID_UNIT_TRANSITION', message: `target state 非法：${String(to)}（允许 pending|used|cited|uncertain|failed|excluded）` };
  if (from === to) return { ok: true, idempotent: true };
  if (to === 'pending') return { ok: false, code: 'INVALID_UNIT_TRANSITION', message: 'any → pending 不允许（pending 不是可回退状态）' };
  const allowed = ALLOWED_TRANSITIONS[from] ?? [];
  if (!allowed.includes(to)) {
    return { ok: false, code: 'INVALID_UNIT_TRANSITION', message: `不允许的覆盖迁移：${from} → ${to}（允许：${allowed.join('|') || '无'}）` };
  }
  return { ok: true };
}

function err(code, message, details) {
  return new MaterialsError(code, { message, ...(details ? { details } : {}) });
}

function invalid(message, details) {
  return new MaterialsError('INVALID_ARGUMENT', { message, ...(details ? { details } : {}) });
}

function isSafeRelPath(value) {
  if (typeof value !== 'string' || value.length === 0) return false;
  const rel = value.replace(/\\/g, '/');
  if (rel.startsWith('/') || /^[A-Za-z]:/.test(rel)) return false;
  const parts = rel.split('/');
  return parts.every((p) => p !== '' && p !== '.' && p !== '..');
}

/**
 * Normalize mark refs. Accepts explicit `refs` or shorthand `claimId`,
 * `claimIds`, `artifact` + `location`. Returns `{claimId}` / `{artifact, location}`.
 */
export function normalizeRefs(mark) {
  let raw = mark?.refs;
  if (raw === undefined && (mark?.claimId !== undefined || mark?.claimIds !== undefined || mark?.artifact !== undefined || mark?.location !== undefined)) {
    raw = [];
    if (typeof mark.claimId === 'string' && mark.claimId.length > 0) raw.push({ claimId: mark.claimId });
    if (Array.isArray(mark.claimIds)) for (const id of mark.claimIds) raw.push({ claimId: id });
    if (mark.artifact !== undefined || mark.location !== undefined) raw.push({ artifact: mark.artifact, location: mark.location });
  }
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw invalid('refs 必须是数组');
  const out = [];
  for (let i = 0; i < raw.length; i += 1) {
    const r = raw[i];
    if (!isPlainObject(r)) throw invalid(`refs[${i}] 必须是对象`);
    if (typeof r.claimId === 'string') {
      if (r.claimId.trim().length === 0) throw invalid(`refs[${i}].claimId 不能为空`);
      out.push({ claimId: r.claimId });
      continue;
    }
    if (typeof r.artifact === 'string' && r.artifact.length > 0) {
      if (!isSafeRelPath(r.artifact)) throw invalid(`refs[${i}].artifact 必须是 run 内安全相对路径：${String(r.artifact)}`);
      if (r.location !== undefined && (typeof r.location !== 'string' || r.location.trim().length === 0)) {
        throw invalid(`refs[${i}].location 必须是非空字符串`);
      }
      out.push({ artifact: r.artifact, ...(r.location !== undefined ? { location: r.location } : {}) });
      continue;
    }
    throw invalid(`refs[${i}] 需要 {claimId} 或 {artifact, location}`);
  }
  return out;
}

function actorOf(actor) {
  const out = { sessionId: actor?.sessionId ?? 'engine' };
  if (actor?.agentKind) out.agentKind = actor.agentKind;
  if (actor?.source) out.source = actor.source;
  return out;
}

function effectiveExclusionReasons(ctx) {
  const configured = ctx.exclusionReasons
    ?? ctx.workflow?.ledger?.coverage?.exclusionReasons
    ?? ctx.requirement?.ledger?.coverage?.exclusionReasons;
  const base = Array.isArray(configured) ? configured.filter((x) => typeof x === 'string' && x.length > 0) : [];
  // The default whitelist keys must always remain present (§3.7.1).
  return new Set([...DEFAULT_EXCLUSION_REASONS, ...base]);
}

/**
 * Apply one mark to cloned `{coverage, gaps}` docs.
 *
 * @param {object} input
 * @param {object} input.coverage
 * @param {object} input.gapsDoc
 * @param {object} input.mark `{unitId, state, reason?, refs?, evidence?, gapId?, authority?}`
 * @param {object} [input.actor]
 * @param {string} [input.now]
 * @param {Set<string>|string[]} [input.exclusionReasons]
 * @returns {{coverage:object, gapsDoc:object, result:object}}
 */
export function applyMarkToDocs({ coverage, gapsDoc, mark, actor = null, now = nowIso(), exclusionReasons = null, workflow = null }) {
  if (!isPlainObject(mark)) throw invalid('mark 必须是对象');
  const unitId = mark.unitId ?? mark.id;
  if (typeof unitId !== 'string' || unitId.length === 0) throw invalid('mark 需要 unitId');
  const cov = structuredClone(coverage);
  let gaps = structuredClone(gapsDoc);
  const idx = cov.units.findIndex((u) => u && unitIdOf(u) === unitId);
  if (idx === -1) throw err('UNIT_NOT_FOUND', `找不到覆盖单元：${unitId}`, { unitId });
  const unit = cov.units[idx];
  const from = unit.state;
  const to = mark.state ?? mark.to;
  if (!COVERAGE_STATE_SET.has(to)) {
    throw err('INVALID_UNIT_TRANSITION', `单元 ${unitId} 目标状态非法：${String(to)}（允许 used|cited|uncertain|failed|excluded；不能回 pending）`, { unitId, from, to });
  }
  if (from === to) {
    return {
      coverage: cov,
      gapsDoc: gaps,
      result: { unitId, from, to, changed: false, idempotent: true, gapId: unit.gapId ?? null, reason: mark.reason ?? null },
    };
  }
  const trans = validateTransition(from, to);
  if (!trans.ok) throw err(trans.code, `单元 ${unitId}：${trans.message}`, { unitId, from, to });

  const reason = typeof mark.reason === 'string' ? mark.reason.trim() : '';
  if (reason.length === 0) throw invalid(`单元 ${unitId} ${from}→${to} 需要非空 reason`);
  const actorInfo = actorOf(actor);

  let refs = normalizeRefs(mark);
  const evidenceList = Array.isArray(mark.evidence)
    ? mark.evidence.map((e) => (typeof e === 'string' ? e : JSON.stringify(e)))
    : refs.filter((r) => typeof r.claimId === 'string').map((r) => r.claimId);

  const historyEntry = (extra = {}) => ({
    at: now,
    by: actorInfo,
    from,
    to,
    reason,
    evidence: evidenceList,
    ...extra,
  });

  let gapId = unit.gapId ?? null;
  let nextUnit = { ...unit };

  if (to === 'used' || to === 'cited') {
    if (refs.length === 0) throw invalid(`单元 ${unitId} 标为 ${to} 需要 refs（claim 或 {artifact, location}）`);
    if (to === 'cited' && !refs.some((r) => typeof r.artifact === 'string' && typeof r.location === 'string' && r.location.length > 0)) {
      throw invalid(`单元 ${unitId} 标为 cited 至少需要一条 {artifact, location} ref`);
    }
    if (from === 'excluded') {
      // §3.7.1: excluded -> used|cited requires explicit authority human|policy.
      if (!['human', 'policy'].includes(mark.authority)) {
        throw invalid(`单元 ${unitId} 从 excluded 回到 ${to} 需要 authority:'human'|'policy'（明确谁推翻排除）`);
      }
      nextUnit.authority = mark.authority;
    }
    // Leaving failed/uncertain resolves the linked gap(s).
    if (from === 'failed' || from === 'uncertain') {
      const linked = new Set();
      if (gapId) linked.add(gapId);
      for (const g of gaps.gaps ?? []) {
        if (g && g.status !== 'resolved' && Array.isArray(g.unitIds) && g.unitIds.includes(unitId)) linked.add(g.id);
      }
      for (const gid of linked) {
        const g = findGap(gaps, gid);
        if (!g || g.status === 'resolved') continue;
        const res = resolveGap(gaps, {
          gapId: gid,
          resolution: `单元 ${unitId} 已从 ${from} 回到 ${to}：${reason}`,
          evidence: evidenceList,
        }, { now, actor: actorInfo });
        gaps = res.doc;
      }
    }
    nextUnit = {
      ...nextUnit,
      state: to,
      refs,
      gapId: null,
      reason: null,
      authority: null,
      history: [...(unit.history ?? []), historyEntry()],
    };
    gapId = null;
  } else if (to === 'failed' || to === 'uncertain') {
    nextUnit.refs = refs;
    // Link to a supplied gap, reuse an open gap for this unit, or auto-create one.
    let targetGap = null;
    if (mark.gapId !== undefined && mark.gapId !== null && mark.gapId !== '') {
      const given = findGap(gaps, mark.gapId);
      if (!given) throw err('GAP_NOT_FOUND', `单元 ${unitId} 指定了不存在的 gapId：${String(mark.gapId)}`, { unitId, gapId: mark.gapId });
      targetGap = given;
    }
    if (!targetGap) {
      const existing = (gaps.gaps ?? []).find((g) => g && g.status !== 'resolved' && Array.isArray(g.unitIds) && g.unitIds.includes(unitId) && (g.kind === 'unit-failed' || g.kind === 'unit-uncertain'));
      if (existing) targetGap = existing;
    }
    if (!targetGap) {
      const gapKind = to === 'failed' ? 'unit-failed' : 'unit-uncertain';
      const added = addGap(gaps, {
        kind: gapKind,
        severity: 'major',
        unitIds: [unitId],
        sourceIds: unit.sourceId ? [unit.sourceId] : [],
        impact: `单元 ${unitId} ${to}：${reason}`,
        disclosure: `覆盖账本未覆盖单元 ${unitId}（${to}）：${reason}`,
        origin: 'coverage',
        key: `coverage:${unitId}:${gapKind}`,
      }, { now, actor: actorInfo });
      gaps = added.doc;
      targetGap = added.gap;
    }
    gapId = targetGap.id;
    nextUnit = {
      ...nextUnit,
      state: to,
      refs,
      gapId,
      reason,
      authority: null,
      history: [...(unit.history ?? []), historyEntry({ gapId })],
    };
  } else if (to === 'excluded') {
    const allowed = effectiveExclusionReasons({ exclusionReasons, workflow });
    if (!allowed.has(reason)) {
      throw invalid(`单元 ${unitId} 的排除理由不在白名单：${reason}（允许：${[...allowed].join('|')}）`);
    }
    const authority = mark.authority;
    if (!['human', 'rule'].includes(authority)) {
      throw invalid(`单元 ${unitId} 标为 excluded 需要 authority:'human'|'rule'`);
    }
    if (reason === 'user-excluded' && authority !== 'human') throw invalid(`排除理由 user-excluded 必须 authority:'human'（单元 ${unitId}）`);
    if (reason === 'unit-vanished' && authority !== 'rule') throw invalid(`排除理由 unit-vanished 必须 authority:'rule'（单元 ${unitId}）`);
    nextUnit = {
      ...nextUnit,
      state: 'excluded',
      refs: [],
      gapId: null,
      reason,
      authority,
      history: [...(unit.history ?? []), historyEntry({ authority })],
    };
    gapId = null;
  } else {
    // Defensive: unknown target states were rejected above.
    throw err('INVALID_UNIT_TRANSITION', `单元 ${unitId} 目标状态非法：${String(to)}`, { unitId, from, to });
  }

  cov.units[idx] = nextUnit;
  cov.stats = statsFor(cov.units);
  cov.updatedAt = now;
  cov.revision = (Number.isInteger(cov.revision) ? cov.revision : 0) + 1;
  return {
    coverage: cov,
    gapsDoc: gaps,
    result: {
      unitId,
      from,
      to,
      changed: true,
      reason,
      gapId,
      refs: nextUnit.refs,
      coverageRevision: cov.revision,
    },
  };
}

/**
 * Apply a batch atomically on clones. Returns `{coverage, gapsDoc, results, changed}`;
 * throws on the first invalid item (no partial application).
 */
export function applyMarkBatch({ coverage, gapsDoc, marks, actor = null, now = nowIso(), exclusionReasons = null, workflow = null }) {
  if (!Array.isArray(marks) || marks.length === 0) throw invalid('mark-bulk 需要非空 marks/items 数组');
  let cov = structuredClone(coverage);
  let gaps = structuredClone(gapsDoc);
  const results = [];
  let changed = false;
  for (let i = 0; i < marks.length; i += 1) {
    const mark = marks[i];
    try {
      const res = applyMarkToDocs({ coverage: cov, gapsDoc: gaps, mark, actor, now, exclusionReasons, workflow });
      cov = res.coverage;
      gaps = res.gapsDoc;
      results.push({ index: i, ...res.result });
      if (res.result.changed) changed = true;
    } catch (e) {
      if (e && typeof e === 'object') {
        e.message = `mark-bulk 第 ${i} 项失败（整批拒绝，不写入）：${e.message}`;
        e.details = { ...(e.details && typeof e.details === 'object' ? e.details : {}), batchIndex: i };
      }
      throw e;
    }
  }
  if (changed) {
    // One batch = one coverage revision bump, regardless of item count.
    const perItemBumps = results.filter((r) => r.changed).length;
    cov.revision = (Number.isInteger(coverage.revision) ? coverage.revision : 0) + 1;
    cov.updatedAt = now;
    for (const r of results) r.coverageRevision = cov.revision;
    // Keep gap/unit-level revision consistent (already bumped per item by applyMarkToDocs).
    void perItemBumps;
  } else {
    cov = structuredClone(coverage);
  }
  return { coverage: cov, gapsDoc: gaps, results, changed };
}

/**
 * Coverage completeness evaluation (§6.4.1 `coverage-complete`, §6.5):
 * mirrors the built-in gate and additionally fails when a `resolved` gap's
 * unit is still failed/uncertain or a failed/uncertain unit has no gap.
 */
export function coverageCompleteness({ coverage, gaps, workflow = null, allowGaps = null, failOnUncertain = false } = {}) {
  const failures = [];
  const push = (code, message, ref) => failures.push({ code, message, ...(ref ? { ref } : {}) });
  const unitDefs = Array.isArray(workflow?.units) ? workflow.units : [];
  const covCfg = workflow?.ledger?.coverage ?? {};
  const allow = allowGaps === null ? covCfg.allowGaps !== false : allowGaps === true;
  const allowExcluded = covCfg.allowExcluded !== false;
  const exclusionReasons = new Set([...DEFAULT_EXCLUSION_REASONS, ...(Array.isArray(covCfg.exclusionReasons) ? covCfg.exclusionReasons : [])]);
  const units = Array.isArray(coverage?.units) ? coverage.units : [];
  const gapList = Array.isArray(gaps?.gaps) ? gaps.gaps : [];
  const gapById = new Map(gapList.filter((g) => g && g.id).map((g) => [g.id, g]));
  if (units.length === 0) {
    return { ok: false, failures: [{ code: 'COVERAGE_EMPTY', message: '覆盖账本没有任何单元（无 units → 失败）' }], scope: { examined: 0, unitTypes: {}, covered: 0, total: 0 } };
  }
  const unitTypes = {};
  const requiredTypes = new Set(unitDefs.filter((u) => u && u.required === true).map((u) => u.type));
  for (const type of requiredTypes) unitTypes[type] = { total: 0, pending: 0, used: 0, cited: 0, uncertain: 0, failed: 0, excluded: 0 };
  for (const u of units) {
    if (!u || typeof u !== 'object') continue;
    const type = u.type ?? 'unknown';
    if (!unitTypes[type]) unitTypes[type] = { total: 0, pending: 0, used: 0, cited: 0, uncertain: 0, failed: 0, excluded: 0 };
    unitTypes[type].total += 1;
    const id = unitIdOf(u) ?? '?';
    const state = u.state;
    if (state === 'pending') {
      unitTypes[type].pending += 1;
      push('UNIT_PENDING', `单元 ${id} 仍为 pending`, id);
      continue;
    }
    if (!COVERAGE_STATE_SET.has(state) || state === 'pending') {
      push('UNIT_STATE_INVALID', `单元 ${id} 状态非法：${String(state)}`, id);
      continue;
    }
    unitTypes[type][state] += 1;
    if (state === 'used' || state === 'cited') {
      const refs = Array.isArray(u.refs) ? u.refs : [];
      if (refs.length === 0) push('UNIT_REFS_MISSING', `单元 ${id}（${state}）没有 refs`, id);
      if (state === 'cited' && !refs.some((r) => r && typeof r.artifact === 'string' && typeof r.location === 'string')) {
        push('UNIT_CITED_NO_LOCATION', `单元 ${id} cited 需要至少一条 {artifact, location} ref`, id);
      }
    } else if (state === 'failed' || state === 'uncertain') {
      const g = u.gapId ? gapById.get(u.gapId) : null;
      if (!g) {
        push('UNIT_FAILED_NO_GAP', `单元 ${id}（${state}）必须关联已存在的 gapId（实际 ${String(u.gapId)}）`, id);
      } else if (g.status === 'resolved') {
        push('UNIT_UNRESOLVED_GAP', `单元 ${id}（${state}）关联的缺口 ${g.id} 已 resolved，但单元尚未回到 used/cited（仍视为未解决）`, id);
      }
      if (state === 'uncertain' && failOnUncertain === true) push('UNIT_UNCERTAIN', `单元 ${id} uncertain 且 failOnUncertain`, id);
    } else if (state === 'excluded') {
      if (!allowExcluded) push('UNIT_EXCLUDED_NOT_ALLOWED', `单元 ${id} excluded，但流程不允许排除`, id);
      if (!exclusionReasons.has(u.reason)) push('UNIT_EXCLUDED_REASON', `单元 ${id} excluded 理由不在白名单：${String(u.reason)}`, id);
      if (!['human', 'rule'].includes(u.authority)) push('UNIT_EXCLUDED_AUTHORITY', `单元 ${id} excluded 需要 authority:human|rule`, id);
      if (u.reason === 'user-excluded' && u.authority !== 'human') push('UNIT_EXCLUDED_AUTHORITY', `单元 ${id} 理由 user-excluded 必须 authority:human`, id);
      if (u.reason === 'unit-vanished' && u.authority !== 'rule') push('UNIT_EXCLUDED_AUTHORITY', `单元 ${id} 理由 unit-vanished 必须 authority:rule`, id);
    }
  }
  for (const type of requiredTypes) {
    const t = unitTypes[type];
    if (t.total === 0) push('UNIT_TYPE_REQUIRED_EMPTY', `必需单元类型 ${type} 没有任何单元`, type);
    else if (t.used + t.cited === 0) push('UNIT_TYPE_REQUIRED_UNCOVERED', `必需单元类型 ${type} 没有任何已覆盖单元（used/cited=0）`, type);
  }
  for (const [type, t] of Object.entries(unitTypes)) {
    if ((t.failed > 0 || t.uncertain > 0) && !allow) push('GAPS_NOT_ALLOWED', `类型 ${type} 存在 failed/uncertain（${t.failed}/${t.uncertain}），但 allowGaps=false`, type);
  }
  const stats = statsFor(units);
  if (coverage?.stats && typeof coverage.stats === 'object') {
    if (coverage.stats.covered !== undefined && coverage.stats.covered !== stats.covered) {
      push('COVERAGE_STATS_MISMATCH', `coverage.stats.covered=${coverage.stats.covered} 与引擎重算 used+cited=${stats.covered} 不一致`);
    }
    if (coverage.stats.total !== undefined && coverage.stats.total !== stats.total) {
      push('COVERAGE_STATS_MISMATCH', `coverage.stats.total=${coverage.stats.total} 与单元数 ${stats.total} 不一致`);
    }
  }
  return {
    ok: failures.length === 0,
    failures,
    scope: {
      examined: units.length,
      units: units.length,
      unitTypes,
      covered: stats.covered,
      total: stats.total,
      allowGaps: allow,
      failedUncertain: stats.failed + stats.uncertain,
      pending: stats.pending,
    },
  };
}

export async function writeCoverage(runDir, doc, { now = nowIso() } = {}) {
  const next = { ...doc, updatedAt: doc.updatedAt ?? now, stats: statsFor(doc.units) };
  await writeJsonAtomic(coverageFile(runDir), next);
  return next;
}

export default {
  applyMarkToDocs,
  applyMarkBatch,
  validateTransition,
  coverageCompleteness,
  statsFor,
  readCoverage,
  writeCoverage,
  normalizeRefs,
};
