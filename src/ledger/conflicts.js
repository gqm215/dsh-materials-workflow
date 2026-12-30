/**
 * Authority order + conflict ledger (spec §3.7.4, §6.6.2, TEST-LEDGER-11).
 *
 * `20_corpus/conflicts.jsonl` is an agent product; the engine validates it and
 * computes the authority snapshot `ledger/authority.json`. Human adjudication
 * (`by:'human'`) is only accepted from the owner with `humanConfirmed:true`
 * and a note, and is recorded with actor/time/rationale (human-attested).
 * `open` conflicts must link a gap (`kind:'conflict-open'`, gap key
 * `conflict:<id>`); `linkConflictGaps()` performs that idempotently.
 */

import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { readJsonIfExists, writeJsonAtomic, hashText } from '../fsx.js';
import { MaterialsError } from '../errors.js';
import { isPlainObject } from '../run/util.js';
import { addGap, findGap, resolveGap } from './gaps.js';

export const CONFLICTS_REL = '20_corpus/conflicts.jsonl';
export const AUTHORITY_REL = 'ledger/authority.json';
export const CONFLICT_RESOLUTION_BY = Object.freeze(['authority-order', 'rule', 'human', 'merge']);
export const AUTHORITY_RULES = Object.freeze(['earlier-wins', 'later-wins']);
export const AUTHORITY_ORIGINS = Object.freeze(['requirement', 'preset', 'workflow', 'manifest', 'manifest-default']);

export function conflictsFile(runDir) {
  return path.join(path.resolve(runDir), CONFLICTS_REL);
}
export function authorityFile(runDir) {
  return path.join(path.resolve(runDir), AUTHORITY_REL);
}

export async function readConflicts(runDir) {
  let text;
  try {
    text = await readFile(conflictsFile(runDir), 'utf8');
  } catch {
    return { exists: false, rows: [], error: null, errors: [], text: null, sha256: null };
  }
  const rows = [];
  const errors = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const t = lines[i].trim();
    if (!t) continue;
    try {
      rows.push(JSON.parse(t));
    } catch (e) {
      errors.push({ line: i + 1, message: e.message });
      break;
    }
  }
  return { exists: true, rows, error: errors.length ? `line ${errors[0].line}: ${errors[0].message}` : null, errors, text, sha256: hashText(text) };
}

export async function readAuthority(runDir) {
  try {
    return await readJsonIfExists(authorityFile(runDir));
  } catch {
    return null;
  }
}

/**
 * Resolve the effective authority order (§6.6.2):
 * requirement.authority ?? preset.authority ?? workflow.authority ?? manifest.
 * `order:'manifest'` expands to manifest order; unknown ids are rejected;
 * missing manifest ids are appended in manifest order (`supplemented`).
 * `origin` is emitted as requirement|preset|workflow|manifest so the existing
 * `authority-valid` gate accepts the snapshot (supplementation is recorded in
 * `supplemented`/`declaredOrigin`/`rationale`).
 */
export function resolveAuthorityOrder({ requirement = null, preset = null, workflow = null, manifestIds = [] } = {}) {
  const manifest = manifestIds.filter((x) => typeof x === 'string');
  const manifestSet = new Set(manifest);
  let raw = null;
  let sourceOrigin = 'manifest';
  if (isPlainObject(requirement?.authority)) { raw = requirement.authority; sourceOrigin = 'requirement'; }
  else if (isPlainObject(preset?.authority)) { raw = preset.authority; sourceOrigin = 'preset'; }
  else if (isPlainObject(workflow?.authority)) { raw = workflow.authority; sourceOrigin = 'workflow'; }
  if (!raw) raw = { order: 'manifest', rule: 'earlier-wins' };
  const declaredOrigin = raw.origin ?? (sourceOrigin === 'manifest' ? 'manifest-default' : sourceOrigin);
  const orderRaw = raw.order ?? 'manifest';
  let order;
  if (orderRaw === 'manifest') {
    order = [...manifest];
  } else if (Array.isArray(orderRaw)) {
    order = [];
    const seen = new Set();
    for (const id of orderRaw) {
      if (typeof id !== 'string' || id.length === 0) throw new MaterialsError('INVALID_ARGUMENT', { message: 'authority.order 只能包含 S### 字符串' });
      if (seen.has(id)) throw new MaterialsError('INVALID_ARGUMENT', { message: `authority.order 存在重复来源：${id}` });
      if (!manifestSet.has(id)) throw new MaterialsError('INVALID_ARGUMENT', { message: `authority.order 引用了不存在的来源：${id}` });
      seen.add(id);
      order.push(id);
    }
  } else {
    throw new MaterialsError('INVALID_ARGUMENT', { message: 'authority.order 必须是 "manifest" 或 S### 数组' });
  }
  const rule = raw.rule ?? 'earlier-wins';
  if (!AUTHORITY_RULES.includes(rule)) throw new MaterialsError('INVALID_ARGUMENT', { message: `authority.rule 非法：${String(rule)}（允许 earlier-wins|later-wins）` });
  let supplemented = false;
  if (orderRaw !== 'manifest') {
    for (const id of manifest) {
      if (!order.includes(id)) { order.push(id); supplemented = true; }
    }
  }
  if (order.length === 0) throw new MaterialsError('INVALID_ARGUMENT', { message: 'authority.order 为空（没有已登记来源）' });
  const origin = sourceOrigin;
  return {
    schemaVersion: 2,
    kind: 'materials-workflow/authority',
    order,
    rule,
    origin,
    declaredOrigin,
    supplemented,
    rationale: typeof raw.rationale === 'string' && raw.rationale.trim().length > 0
      ? raw.rationale
      : (sourceOrigin === 'manifest' ? '默认权威顺序：按 manifest 登记顺序，靠前者优先（earlier-wins）' : `来源顺序取自 ${sourceOrigin} 的 authority 配置`),
  };
}

/** Higher-authority winner among conflict sources per order+rule. */
export function authorityWinner({ sources = [], order = [], rule = 'earlier-wins' } = {}) {
  const ranked = (sources ?? []).filter((s) => typeof s === 'string' && order.includes(s));
  if (ranked.length === 0) return null;
  let best = ranked[0];
  let bestIdx = order.indexOf(best);
  for (const s of ranked.slice(1)) {
    const idx = order.indexOf(s);
    if (rule === 'later-wins' ? idx > bestIdx : idx < bestIdx) { best = s; bestIdx = idx; }
  }
  return best;
}

export function syncAuthority({ runDir, requirement = null, preset = null, workflow = null, manifestEntries = [], now = null }) {
  const manifestIds = (manifestEntries ?? []).map((e) => e?.id).filter((x) => typeof x === 'string');
  const resolved = resolveAuthorityOrder({ requirement, preset, workflow, manifestIds });
  return { ...resolved, ...(now ? { updatedAt: now } : {}), path: AUTHORITY_REL };
}

function safeWriteAuthority(runDir, doc) {
  return writeJsonAtomic(authorityFile(runDir), doc);
}

/**
 * Idempotently link every `open` conflict to a gap (`key: conflict:<id>`).
 * Returns `{gapsDoc, conflictsRows, linked, created, changed, gapIdByConflict}`.
 */
export function linkConflictGaps({ gapsDoc, conflicts, now = null }) {
  let gaps = structuredClone(gapsDoc);
  let changed = false;
  const linked = [];
  const created = [];
  const gapIdByConflict = {};
  const rows = (conflicts ?? []).map((c) => {
    if (!c || c.status !== 'open') return c;
    let gapId = typeof c.gapId === 'string' ? c.gapId : null;
    if (gapId && findGap(gaps, gapId)) {
      gapIdByConflict[c.id] = gapId;
      return c;
    }
    const key = `conflict:${c.id}`;
    const added = addGap(gaps, {
      kind: 'conflict-open',
      severity: 'major',
      origin: 'conflicts',
      impact: isPlainObject(c) && typeof c.description === 'string' && c.description.trim() ? `${c.topic ?? c.id}：${c.description}` : `未决冲突 ${c.id}：${c.topic ?? ''}`,
      disclosure: `未决冲突 ${c.id}（${c.topic ?? '?'}）未裁定；相关来源不得作为已核实依据`,
      sourceIds: Array.isArray(c.sources) ? c.sources.filter((s) => typeof s === 'string') : [],
      key,
    }, { now: now ?? new Date().toISOString(), actor: { sessionId: 'engine' } });
    gaps = added.doc;
    if (added.created) created.push(added.gap.id);
    else linked.push(added.gap.id);
    gapIdByConflict[c.id] = added.gap.id;
    return { ...c, gapId: added.gap.id };
  });
  const before = JSON.stringify(conflicts ?? []);
  const after = JSON.stringify(rows);
  if (before !== after) changed = true;
  return { gapsDoc: gaps, conflicts: rows, linked, created, changed, gapIdByConflict };
}

/**
 * Validate the conflict ledger (structure, claim/source existence,
 * authority-order winner, open→gap link, merge result claim).
 */
export async function validateConflicts({ runDir, requirement = null, preset = null, workflow = null, manifestEntries = [], claimsRows = null, gapsDoc = null, authorityDoc = null } = {}) {
  const info = await readConflicts(runDir);
  const failures = [];
  const push = (code, message, ref) => failures.push({ code, message, ...(ref ? { ref } : {}) });
  const emptyScope = { examined: 0, conflicts: 0, resolved: 0, open: 0, gapsCreated: 0, file: CONFLICTS_REL };
  if (!info.exists) return { ok: true, empty: true, failures: [], scope: { ...emptyScope, emptyReason: 'conflicts.jsonl 不存在（视为 0 条冲突）' }, conflicts: [], authority: null };
  if (info.error) return { ok: false, empty: false, failures: [{ code: 'CONFLICTS_INVALID', message: `conflicts.jsonl 无法解析：${info.error}` }], scope: emptyScope, conflicts: [], authority: null };
  const rows = info.rows;
  const authority = authorityDoc ?? (await readAuthority(runDir)) ?? resolveAuthorityOrder({
    requirement, preset, workflow,
    manifestIds: (manifestEntries ?? []).map((e) => e?.id).filter((x) => typeof x === 'string'),
  });
  const order = Array.isArray(authority?.order) ? authority.order : [];
  const rule = authority?.rule ?? 'earlier-wins';
  const claims = claimsRows ?? (await readClaimsRows(runDir));
  const claimById = new Map(claims.filter((c) => c && typeof c.id === 'string').map((c) => [c.id, c]));
  let gapsResolved = gapsDoc;
  if (!isPlainObject(gapsResolved) || !Array.isArray(gapsResolved.gaps)) {
    try {
      const gapsText = await readFile(path.join(path.resolve(runDir), 'ledger', 'gaps.json'), 'utf8');
      gapsResolved = JSON.parse(gapsText);
    } catch {
      gapsResolved = { gaps: [] };
    }
  }
  const gapById = new Map((gapsResolved.gaps ?? []).filter((g) => g && g.id).map((g) => [g.id, g]));
  const sourceIds = new Set((manifestEntries ?? []).map((e) => e?.id).filter((x) => typeof x === 'string'));
  const seen = new Set();
  let resolvedCount = 0; let openCount = 0;
  for (let i = 0; i < rows.length; i += 1) {
    const c = rows[i];
    const where = `conflicts[${i}]`;
    if (!isPlainObject(c)) { push('CONFLICT_INVALID', `${where} 必须是对象`); continue; }
    const cid = typeof c.id === 'string' ? c.id : '';
    if (cid.length === 0) push('CONFLICT_ID_INVALID', `${where}.id 非法`);
    else if (seen.has(cid)) push('CONFLICT_ID_DUPLICATE', `conflict id 重复：${cid}`, cid);
    else seen.add(cid);
    if (typeof c.topic !== 'string' || c.topic.trim().length === 0) push('CONFLICT_TOPIC_MISSING', `${where}.topic 不能为空`, cid);
    if (typeof c.description !== 'string' || c.description.trim().length === 0) push('CONFLICT_DESCRIPTION_MISSING', `${where}.description 不能为空`, cid);
    if (c.claimIds !== undefined) {
      if (!Array.isArray(c.claimIds) || c.claimIds.some((x) => typeof x !== 'string')) push('CONFLICT_CLAIM_IDS_INVALID', `${where}.claimIds 必须是字符串数组`, cid);
      else for (const id of c.claimIds) if (!claimById.has(id)) push('CONFLICT_CLAIM_UNKNOWN', `${where}.claimIds 引用了不存在的 claim：${id}`, cid);
    }
    const sources = Array.isArray(c.sources) ? c.sources.filter((s) => typeof s === 'string') : [];
    if (!Array.isArray(c.sources) || sources.length === 0) push('CONFLICT_SOURCES_MISSING', `${where}.sources 必须是非空来源数组`, cid);
    for (const s of sources) if (sourceIds.size > 0 && !sourceIds.has(s)) push('CONFLICT_SOURCE_UNKNOWN', `${where}.sources 引用了不存在的来源：${s}`, cid);
    if (c.status === 'resolved') {
      resolvedCount += 1;
      const r = c.resolution;
      if (!isPlainObject(r)) {
        push('CONFLICT_RESOLUTION_MISSING', `${where} status=resolved 但缺少 resolution`, cid);
      } else {
        if (!CONFLICT_RESOLUTION_BY.includes(r.by)) push('CONFLICT_RESOLUTION_INVALID', `${where}.resolution.by 非法：${String(r.by)}`, cid);
        if (typeof r.rationale !== 'string' || r.rationale.trim().length === 0) push('CONFLICT_RATIONALE_MISSING', `${where}.resolution.rationale 不能为空`, cid);
        if (typeof r.winner !== 'string' || r.winner.length === 0) push('CONFLICT_WINNER_MISSING', `${where}.resolution.winner 不能为空`, cid);
        if (typeof r.winner === 'string' && r.winner.length > 0 && sources.length > 0 && !sources.includes(r.winner) && r.by !== 'merge') {
          push('CONFLICT_WINNER_NOT_SOURCE', `${where}.resolution.winner=${r.winner} 不在冲突来源中`, cid);
        }
        if (r.by === 'merge' && typeof r.resultClaimId === 'string' && typeof r.winner === 'string' && r.winner !== r.resultClaimId && !sources.includes(r.winner)) {
          push('CONFLICT_WINNER_NOT_SOURCE', `${where} merge 的 winner 应为 resultClaimId 或冲突来源（实际 ${r.winner}）`, cid);
        }
        if (r.by === 'authority-order' && sources.length > 0) {
          const expected = authorityWinner({ sources, order, rule });
          if (r.winner !== expected) {
            push('CONFLICT_WINNER_NOT_AUTHORITATIVE', `${where} authority-order 的 winner 应为 ${String(expected)}（${rule}），实际 ${String(r.winner)}`, cid);
          }
        }
        if (r.by === 'human') {
          if (r.humanConfirmed !== true || typeof r.note !== 'string' || r.note.trim().length === 0) {
            push('CONFLICT_HUMAN_UNCONFIRMED', `${where} by:'human' 需要 humanConfirmed:true 与 note（人工裁定记录）`, cid);
          }
        }
        if (r.by === 'merge') {
          const resultId = r.resultClaimId;
          if (typeof resultId !== 'string' || !claimById.has(resultId)) {
            push('CONFLICT_MERGE_CLAIM_MISSING', `${where} merge 需要存在的 resultClaimId`, cid);
          } else {
            const merged = claimById.get(resultId);
            const mergedSources = new Set((Array.isArray(merged.sources) ? merged.sources : []).map((s) => s?.source).filter((x) => typeof x === 'string'));
            for (const src of sources) if (sourceIds.size === 0 || sourceIds.has(src)) { if (!mergedSources.has(src)) push('CONFLICT_MERGE_SOURCES_MISSING', `${where} merge 结果 claim ${resultId} 未包含冲突来源 ${src}`, cid); }
          }
          if (typeof r.mergeRule !== 'string' && typeof r.rationale !== 'string') push('CONFLICT_MERGE_RULE_MISSING', `${where} merge 需要 mergeRule 或 rationale`, cid);
        }
      }
    } else if (c.status === 'open') {
      openCount += 1;
      if (typeof c.gapId !== 'string' || !gapById.has(c.gapId)) {
        push('CONFLICT_OPEN_WITHOUT_GAP', `${where} status=open 必须关联已存在的 gapId（实际 ${String(c.gapId)}）；用 ledgerAction action:'conflict-sync' 幂等建缺口`, cid);
      }
    } else {
      push('CONFLICT_STATUS_INVALID', `${where}.status 必须是 resolved|open（实际 ${String(c.status)}）`, cid);
    }
  }
  return {
    ok: failures.length === 0,
    empty: false,
    failures,
    scope: { examined: rows.length, conflicts: rows.length, resolved: resolvedCount, open: openCount, gapsCreated: 0, file: CONFLICTS_REL },
    conflicts: rows,
    authority,
    conflictsSha256: info.sha256,
  };
}

async function readClaimsRows(runDir) {
  try {
    const text = await readFile(path.join(path.resolve(runDir), '20_corpus', 'claims.jsonl'), 'utf8');
    const rows = [];
    for (const line of text.split('\n')) {
      const t = line.trim();
      if (!t) continue;
      try { rows.push(JSON.parse(t)); } catch { /* skip */ }
    }
    return rows;
  } catch {
    return [];
  }
}

/**
 * Build the next conflicts document after `conflict-resolve` (pure). The
 * caller validates role/human confirmation and persists.
 */
export function applyConflictResolution({ conflicts, conflictId, resolution, actor = null, now = null }) {
  const rows = (conflicts ?? []).map((c) => (c && c.id === conflictId ? c : c));
  const idx = rows.findIndex((c) => c && c.id === conflictId);
  if (idx === -1) throw new MaterialsError('CONFLICT_NOT_FOUND', { message: `找不到冲突：${String(conflictId)}` });
  const prev = rows[idx];
  if (!isPlainObject(resolution) || !CONFLICT_RESOLUTION_BY.includes(resolution.by)) {
    throw new MaterialsError('INVALID_ARGUMENT', { message: `resolution.by 必须是 ${CONFLICT_RESOLUTION_BY.join('|')}` });
  }
  if (typeof resolution.rationale !== 'string' || resolution.rationale.trim().length === 0) {
    throw new MaterialsError('INVALID_ARGUMENT', { message: '冲突裁定需要非空 rationale（理据）' });
  }
  const next = structuredClone(prev);
  const res = { ...resolution, rationale: resolution.rationale.trim() };
  if (resolution.by === 'human') {
    res.humanConfirmed = true;
    res.actor = { sessionId: actor?.sessionId ?? null, at: now };
    if (typeof res.note !== 'string' || res.note.trim().length === 0) {
      throw new MaterialsError('INVALID_ARGUMENT', { message: "human 裁定需要 note（说明真人回答/裁决依据；不得伪造）" });
    }
  } else {
    res.actor = { sessionId: actor?.sessionId ?? 'engine', at: now };
  }
  if (typeof res.winner !== 'string' || res.winner.length === 0) {
    throw new MaterialsError('INVALID_ARGUMENT', { message: '冲突裁定需要 winner' });
  }
  next.resolution = res;
  next.status = 'resolved';
  next.resolvedAt = now;
  const out = rows.slice();
  out[idx] = next;
  return { conflicts: out, conflict: next, previous: prev };
}

/** Serialize conflicts rows to JSONL text. */
export function conflictsText(rows) {
  return (rows ?? []).map((r) => JSON.stringify(r)).join('\n') + ((rows ?? []).length > 0 ? '\n' : '');
}

export { safeWriteAuthority, resolveGap };
export default { validateConflicts, syncAuthority, resolveAuthorityOrder, authorityWinner, linkConflictGaps, applyConflictResolution, readConflicts, readAuthority };
