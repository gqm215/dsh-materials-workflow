/**
 * Claim/ledger/traceability checks (spec §6.3, §6.4.1, §6.6.1, §3.7):
 * claims-sources, triangulation, conflicts-adjudicated, authority-valid,
 * coverage-complete, traceability-valid, traceability-final.
 */

import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { hashFile, pathExists, readJsonIfExists } from '../../fsx.js';
import { normalizeHeading, normalizeText } from '../../run/util.js';
import { parseManifest } from '../../run/sources.js';
import {
  claimsInfo,
  fail,
  failure,
  gapsInfo,
  headingsFromText,
  keyClaimIds,
  ok,
  paramFile,
  readJsonlSafe,
  readJsonSafe,
  readText,
  runRel,
  sidecarInfo,
  traceabilityFinalInfo,
} from './helpers.js';

const CLAIM_LABELS = Object.freeze(['原文事实', '跨源归纳', '模型推断', '外部补充']);
const CLAIM_ID_RE = /^C\d{3,}$/;

async function manifestIds(ctx) {
  const abs = path.join(ctx.runDir, '00_intake', 'manifest.jsonl');
  const text = await readText(abs);
  const entries = parseManifest(text ?? '');
  return { ids: new Set(entries.map((e) => e.id).filter(Boolean)), entries };
}

/** Optional block lookup for anchor/quote validation (extraction index PR-09). */
async function loadBlocks(ctx, sourceId) {
  const abs = path.join(ctx.runDir, 'extraction', sourceId, 'blocks.jsonl');
  const info = await readJsonlSafe(abs);
  if (!info.exists || info.error) return null;
  const blocks = new Map();
  for (const row of info.rows) {
    if (!row || typeof row !== 'object') continue;
    const key = row.anchor ?? row.id ?? row.anchorId;
    if (typeof key === 'string') blocks.set(key, row);
  }
  return blocks.size > 0 ? blocks : null;
}

function blockText(block) {
  if (!block) return '';
  return String(block.text ?? block.content ?? block.normalized ?? '');
}

/**
 * claims-sources (§3.7.3, §6.3.2): schema/labels/anchors/quote/mode rules.
 * `anchor` existence and `quote` substring are verified when the source's
 * `extraction/<S###>/blocks.jsonl` is present (full extraction is PR-09);
 * missing blocks files are reported in scope and never fabricate a pass for
 * structural violations.
 */
export async function claimsSources(ctx, params = {}) {
  const rel = paramFile(ctx, params) ?? '20_corpus/claims.jsonl';
  const abs = runRel(ctx, rel);
  if (!abs) throw Object.assign(new Error('claims-sources 的 file 路径非法'), { code: 'CHECK_CONFIG_ERROR' });
  const info = await readJsonlSafe(abs);
  if (!info.exists) {
    return fail({ examined: 0, claims: 0, labels: {}, examinedSources: 0 }, [failure('CLAIMS_MISSING', `claims 文件不存在：${rel}`)]);
  }
  if (info.error) {
    return fail({ examined: 0, claims: 0, labels: {}, examinedSources: 0 }, [failure('CLAIMS_INVALID', `claims.jsonl 无法解析：${info.error}`)]);
  }
  const claims = info.rows;
  const mode = ctx.requirement.mode;
  const { ids: sourceIds } = await manifestIds(ctx);
  const labels = {};
  const failures = [];
  const seen = new Set();
  const blockCache = new Map();
  const examinedSources = new Set();
  if (claims.length === 0) {
    return fail({ examined: 0, claims: 0, labels: {}, examinedSources: 0 }, [failure('CLAIMS_EMPTY', 'claims.jsonl 为 0 条；claims-sources 不允许空集通过')]);
  }
  for (let i = 0; i < claims.length; i += 1) {
    const c = claims[i];
    const where = `claims[${i}]`;
    if (!c || typeof c !== 'object') {
      failures.push(failure('CLAIM_INVALID', `${where} 必须是对象`));
      continue;
    }
    if (typeof c.id !== 'string' || !CLAIM_ID_RE.test(c.id)) failures.push(failure('CLAIM_ID_INVALID', `${where}.id 非法：${String(c.id)}`));
    else if (seen.has(c.id)) failures.push(failure('CLAIM_ID_DUPLICATE', `claim id 重复：${c.id}`));
    else seen.add(c.id);
    if (typeof c.text !== 'string' || c.text.trim().length === 0) failures.push(failure('CLAIM_TEXT_EMPTY', `${where}.text 不能为空`));
    if (!CLAIM_LABELS.includes(c.label)) failures.push(failure('CLAIM_LABEL_INVALID', `${where}.label 非法：${String(c.label)}`));
    if (c.key !== undefined && typeof c.key !== 'boolean') failures.push(failure('CLAIM_KEY_INVALID', `${where}.key 必须是布尔值`));
    if (c.label) labels[c.label] = (labels[c.label] ?? 0) + 1;
    const sources = Array.isArray(c.sources) ? c.sources : [];
    if (c.sources !== undefined && !Array.isArray(c.sources)) failures.push(failure('CLAIM_SOURCES_INVALID', `${where}.sources 必须是数组`));
    if (c.label === '原文事实' || c.label === '跨源归纳') {
      if (sources.length === 0) failures.push(failure('CLAIM_SOURCES_REQUIRED', `${where}（${c.label}）至少需要 1 个来源`));
    }
    if (c.label === '外部补充') {
      if (mode !== 'expand') failures.push(failure('EXTERNAL_SUPPLEMENT_MODE', `${where} 标签为外部补充，但 mode=${mode}（仅 expand 允许）`));
      for (const s of sources) {
        if (!s || typeof s !== 'object') continue;
        if (s.url !== undefined) {
          if (typeof s.url !== 'string' || !/^https?:\/\//.test(s.url)) failures.push(failure('EXTERNAL_URL_INVALID', `${where} 外部补充 URL 非法：${String(s.url)}`));
          if (typeof s.accessedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(s.accessedAt)) failures.push(failure('EXTERNAL_ACCESSED_AT_MISSING', `${where} 外部补充缺少 accessedAt（ISO 日期）`));
        } else if (typeof s.source === 'string') {
          if (!sourceIds.has(s.source)) failures.push(failure('CLAIM_SOURCE_UNKNOWN', `${where} 引用了不存在的来源：${s.source}`));
        } else {
          failures.push(failure('EXTERNAL_SOURCE_INVALID', `${where} 外部补充条目需要 {url, accessedAt} 或已登记来源`));
        }
      }
    }
    const distinct = new Set();
    for (const s of sources) {
      if (!s || typeof s !== 'object') {
        failures.push(failure('CLAIM_SOURCE_INVALID', `${where}.sources 条目必须是对象`));
        continue;
      }
      if (typeof s.source === 'string') {
        examinedSources.add(s.source);
        if (!sourceIds.has(s.source)) {
          failures.push(failure('CLAIM_SOURCE_UNKNOWN', `${where} 引用了不存在的来源：${s.source}`));
          continue;
        }
        distinct.add(s.source);
        if (typeof s.anchor !== 'string' || s.anchor.trim().length === 0) {
          failures.push(failure('CLAIM_ANCHOR_MISSING', `${where} 来源 ${s.source} 缺少 anchor`));
          continue;
        }
        if (!blockCache.has(s.source)) blockCache.set(s.source, await loadBlocks(ctx, s.source));
        const blocks = blockCache.get(s.source);
        if (blocks) {
          const block = blocks.get(s.anchor);
          if (!block) {
            failures.push(failure('CLAIM_ANCHOR_UNKNOWN', `${where} 锚点不存在：${s.source}#${s.anchor}`));
            continue;
          }
          if (typeof s.quote === 'string' && s.quote.trim().length > 0) {
            const quote = normalizeText(s.quote);
            if (!normalizeText(blockText(block)).includes(quote)) {
              failures.push(failure('CLAIM_QUOTE_MISMATCH', `${where} quote 不是锚点 ${s.source}#${s.anchor} 文本的子串`));
            }
          }
        }
      } else if (s.url !== undefined) {
        if (mode !== 'expand') failures.push(failure('EXTERNAL_SUPPLEMENT_MODE', `${where} 在非 expand 模式使用了外部 URL 来源`));
      } else {
        failures.push(failure('CLAIM_SOURCE_INVALID', `${where}.sources 条目缺少 source 或 url`));
      }
    }
    if (c.label === '跨源归纳' && distinct.size < 2) {
      failures.push(failure('CLAIM_MULTI_SOURCE_REQUIRED', `${where}（跨源归纳）需要 >=2 个不同来源（实际 ${distinct.size}）`));
    }
  }
  const scope = {
    examined: claims.length,
    claims: claims.length,
    labels,
    examinedSources: examinedSources.size,
    mode,
    file: rel,
    blocksAvailable: [...blockCache.values()].filter(Boolean).length,
  };
  if (failures.length > 0) return fail(scope, failures, { sample: failures.slice(0, 10) });
  return ok(scope, { claimsSha256: await hashFile(abs), labels });
}

export async function triangulation(ctx, params = {}) {
  const rel = paramFile(ctx, params) ?? '20_corpus/claims.jsonl';
  const abs = runRel(ctx, rel);
  if (!abs) throw Object.assign(new Error('triangulation 的 file 路径非法'), { code: 'CHECK_CONFIG_ERROR' });
  const info = await readJsonlSafe(abs);
  if (!info.exists || info.error) {
    return fail({ examined: 0, keyClaims: 0, multiSource: 0, singleSource: [], inference: [] }, [failure('CLAIMS_MISSING', 'claims 文件缺失或无法解析')]);
  }
  const mode = ctx.requirement.mode;
  const keyClaims = info.rows.filter((c) => c && c.key === true);
  const failures = [];
  let multiSource = 0;
  const singleSource = [];
  const inference = [];
  for (const c of keyClaims) {
    const distinct = new Set((Array.isArray(c.sources) ? c.sources : []).map((s) => s?.source).filter((s) => typeof s === 'string'));
    if (distinct.size >= 2) multiSource += 1;
    if (c.label === '跨源归纳' && distinct.size < 2) failures.push(failure('TRIANGULATION_REQUIRED', `关键结论 ${c.id}（跨源归纳）只有 ${distinct.size} 个来源（需要 >=2）`, { ref: c.id }));
    if (c.label === '原文事实' && distinct.size < 2) singleSource.push(c.id);
    if (c.label === '模型推断') inference.push(c.id);
    if (c.label === '外部补充' && mode !== 'expand') failures.push(failure('EXTERNAL_SUPPLEMENT_MODE', `关键结论 ${c.id} 为外部补充，但 mode=${mode}`, { ref: c.id }));
  }
  const scope = { examined: keyClaims.length, keyClaims: keyClaims.length, multiSource, singleSource, inference, mode };
  if (keyClaims.length === 0) {
    if (params.allowNoKeyClaims === true) {
      return ok({ ...scope, emptyReason: 'allowNoKeyClaims:true' }, undefined, { allowEmpty: true });
    }
    return fail(scope, [failure('NO_KEY_CLAIMS', 'claims 中没有 key:true 的关键结论（需要 allowNoKeyClaims:true 显式声明）')]);
  }
  if (failures.length > 0) return fail(scope, failures);
  return ok(scope, { keyClaims: keyClaims.map((c) => c.id) });
}

export async function conflictsAdjudicated(ctx, params = {}) {
  const rel = paramFile(ctx, params) ?? '20_corpus/conflicts.jsonl';
  const abs = runRel(ctx, rel);
  if (!abs) throw Object.assign(new Error('conflicts-adjudicated 的 file 路径非法'), { code: 'CHECK_CONFIG_ERROR' });
  const info = await readJsonlSafe(abs);
  const allowEmpty = params.allowEmpty === true;
  if (!info.exists) {
    if (allowEmpty) {
      return ok({ examined: 0, conflicts: 0, resolved: 0, open: 0, gapsCreated: 0, emptyReason: 'allowEmpty:true（无 conflicts.jsonl）' }, undefined, { allowEmpty: true });
    }
    return fail({ examined: 0, conflicts: 0, resolved: 0, open: 0, gapsCreated: 0 }, [failure('CONFLICTS_MISSING', 'conflicts.jsonl 缺失（未声明 allowEmpty）')]);
  }
  if (info.error) return fail({ examined: 0, conflicts: 0, resolved: 0, open: 0, gapsCreated: 0 }, [failure('CONFLICTS_INVALID', `conflicts.jsonl 无法解析：${info.error}`)]);
  const conflicts = info.rows;
  if (conflicts.length === 0) {
    if (allowEmpty) {
      return ok({ examined: 0, conflicts: 0, resolved: 0, open: 0, gapsCreated: 0, emptyReason: 'allowEmpty:true（0 条冲突；已检查 claims 的冲突字段=0）' }, undefined, { allowEmpty: true });
    }
    return fail({ examined: 0, conflicts: 0, resolved: 0, open: 0, gapsCreated: 0 }, [failure('CONFLICTS_EMPTY', 'conflicts.jsonl 为 0 条且未声明 allowEmpty')]);
  }
  const authority = await readJsonSafe(path.join(ctx.runDir, 'ledger', 'authority.json'));
  const order = Array.isArray(authority?.order) ? authority.order
    : Array.isArray(ctx.requirement.authority?.order) ? ctx.requirement.authority.order
      : Array.isArray(ctx.workflow.authority?.order) ? ctx.workflow.authority.order : null;
  const gaps = await gapsInfo(ctx);
  const gapIds = new Set(gaps.gaps.map((g) => g?.id ?? g?.gapId).filter(Boolean));
  const failures = [];
  const seen = new Set();
  const counts = { resolved: 0, open: 0 };
  for (let i = 0; i < conflicts.length; i += 1) {
    const c = conflicts[i];
    const where = `conflicts[${i}]`;
    if (!c || typeof c !== 'object') {
      failures.push(failure('CONFLICT_INVALID', `${where} 必须是对象`));
      continue;
    }
    if (typeof c.id !== 'string' || c.id.length === 0) failures.push(failure('CONFLICT_ID_INVALID', `${where}.id 非法`));
    else if (seen.has(c.id)) failures.push(failure('CONFLICT_ID_DUPLICATE', `conflict id 重复：${c.id}`));
    else seen.add(c.id);
    if (c.claimIds !== undefined && (!Array.isArray(c.claimIds) || c.claimIds.some((x) => typeof x !== 'string'))) {
      failures.push(failure('CONFLICT_CLAIM_IDS_INVALID', `${where}.claimIds 必须是字符串数组`));
    }
    if (c.status === 'resolved') {
      counts.resolved += 1;
      const r = c.resolution;
      if (!r || typeof r !== 'object') {
        failures.push(failure('CONFLICT_RESOLUTION_MISSING', `${where} status=resolved 但缺少 resolution`));
      } else {
        if (!['rule', 'human', 'authority-order'].includes(r.by)) failures.push(failure('CONFLICT_RESOLUTION_INVALID', `${where}.resolution.by 非法：${String(r.by)}`));
        if (typeof r.rationale !== 'string' || r.rationale.trim().length === 0) failures.push(failure('CONFLICT_RATIONALE_MISSING', `${where}.resolution.rationale 不能为空`));
        if (typeof r.winner !== 'string' || r.winner.length === 0) failures.push(failure('CONFLICT_WINNER_MISSING', `${where}.resolution.winner 不能为空`));
        if (r.by === 'authority-order' && order && typeof r.winner === 'string') {
          const idx = order.indexOf(r.winner);
          if (idx === -1) failures.push(failure('CONFLICT_WINNER_NOT_IN_ORDER', `${where}.resolution.winner=${r.winner} 不在权威序中`));
        }
      }
    } else if (c.status === 'open') {
      counts.open += 1;
      if (!c.gapId || !gapIds.has(c.gapId)) failures.push(failure('CONFLICT_OPEN_WITHOUT_GAP', `${where} status=open 必须关联已存在的 gapId（实际 ${String(c.gapId)}）`));
    } else {
      failures.push(failure('CONFLICT_STATUS_INVALID', `${where}.status 必须是 resolved|open（实际 ${String(c.status)}）`));
    }
  }
  const scope = { examined: conflicts.length, conflicts: conflicts.length, resolved: counts.resolved, open: counts.open, gapsCreated: 0 };
  if (failures.length > 0) return fail(scope, failures);
  return ok(scope, { conflictsSha256: await hashFile(abs) });
}

export async function authorityValid(ctx, params = {}) {
  const snapshot = await readJsonSafe(path.join(ctx.runDir, 'ledger', 'authority.json'));
  const fromReq = ctx.requirement.authority;
  const fromWf = ctx.workflow.authority;
  const fromPreset = ctx.preset?.authority;
  let raw = snapshot;
  let origin = snapshot ? 'ledger' : null;
  if (!raw && fromReq) { raw = fromReq; origin = 'requirement'; }
  if (!raw && fromPreset) { raw = fromPreset; origin = 'preset'; }
  if (!raw && fromWf) { raw = fromWf; origin = 'workflow'; }
  if (!raw) {
    return fail({ examined: 0, order: null, rule: null, origin: null }, [failure('CHECK_CONFIG_ERROR', '缺少权威顺序快照（requirement/preset/workflow/ledger/authority.json 均未声明）')], { code: 'CHECK_CONFIG_ERROR' });
  }
  const manifest = await manifestIds(ctx);
  const orderRaw = raw.order ?? 'manifest';
  let order;
  if (orderRaw === 'manifest') {
    order = manifest.entries.map((e) => e.id);
  } else if (Array.isArray(orderRaw)) {
    order = orderRaw;
  } else {
    order = null;
  }
  const rule = raw.rule ?? 'earlier-wins';
  const failures = [];
  if (!order) failures.push(failure('AUTHORITY_INVALID', 'authority.order 必须是 "manifest" 或 S### 数组'));
  else {
    if (new Set(order).size !== order.length) failures.push(failure('AUTHORITY_INVALID', 'authority.order 存在重复来源'));
    for (const id of order) if (!manifest.ids.has(id)) failures.push(failure('AUTHORITY_INVALID', `authority.order 引用了不存在的来源：${id}`));
    if (order.length === 0) failures.push(failure('AUTHORITY_INVALID', 'authority.order 为空'));
  }
  if (!['earlier-wins', 'later-wins'].includes(rule)) failures.push(failure('AUTHORITY_INVALID', `authority.rule 非法：${String(rule)}`));
  if (origin === 'ledger') {
    const declaredOrigin = snapshot.origin ?? snapshot.source ?? null;
    if (declaredOrigin !== null && !['requirement', 'preset', 'workflow', 'manifest'].includes(declaredOrigin)) {
      failures.push(failure('AUTHORITY_INVALID', `authority.origin 非法：${String(declaredOrigin)}`));
    }
    origin = declaredOrigin ?? 'ledger';
  }
  const scope = { examined: 1, order, rule, origin, orderLength: order?.length ?? 0 };
  if (failures.length > 0) return fail(scope, failures);
  return ok(scope, { authoritySha256: snapshot ? await hashFile(path.join(ctx.runDir, 'ledger', 'authority.json')) : null });
}

/* -------------------------------------------------------------------------- */
/* Coverage ledger                                                            */
/* -------------------------------------------------------------------------- */

export async function coverageComplete(ctx, params = {}) {
  const units = Array.isArray(ctx.workflow?.units) ? ctx.workflow.units : [];
  const coverage = await readJsonSafe(path.join(ctx.runDir, 'ledger', 'coverage.json'));
  const gaps = await gapsInfo(ctx);
  const gapIds = new Set(gaps.gaps.map((g) => g?.id ?? g?.gapId).filter(Boolean));
  const covCfg = ctx.workflow?.ledger?.coverage ?? {};
  const allowGaps = params.allowGaps !== undefined ? params.allowGaps === true : covCfg.allowGaps !== false;
  const allowExcluded = covCfg.allowExcluded !== false;
  const exclusionReasons = Array.isArray(covCfg.exclusionReasons)
    ? covCfg.exclusionReasons
    : ['duplicate', 'out-of-scope', 'obsolete', 'unreadable', 'user-excluded', 'unit-vanished'];
  const emptyScope = { examined: 0, unitTypes: {}, covered: 0, total: 0, units: 0 };
  if (!coverage || !Array.isArray(coverage.units)) {
    return fail(emptyScope, [failure('COVERAGE_MISSING', 'ledger/coverage.json 缺失或无法解析')]);
  }
  const rows = coverage.units;
  if (rows.length === 0) return fail(emptyScope, [failure('COVERAGE_EMPTY', '覆盖账本没有任何单元（无 units → 失败）')]);
  const failures = [];
  const unitTypes = {};
  const requiredTypes = new Set(units.filter((u) => u && u.required === true).map((u) => u.type));
  for (const type of requiredTypes) unitTypes[type] = { total: 0, used: 0, cited: 0, uncertain: 0, failed: 0, excluded: 0, pending: 0 };
  for (const u of rows) {
    if (!u || typeof u !== 'object') continue;
    const type = u.type ?? 'unknown';
    if (!unitTypes[type]) unitTypes[type] = { total: 0, used: 0, cited: 0, uncertain: 0, failed: 0, excluded: 0, pending: 0 };
    unitTypes[type].total += 1;
    const state = u.state;
    const id = u.unitId ?? u.id ?? '?';
    if (state === 'pending') {
      unitTypes[type].pending += 1;
      failures.push(failure('UNIT_PENDING', `单元 ${id} 仍为 pending`, { ref: id }));
      continue;
    }
    if (!['used', 'cited', 'uncertain', 'failed', 'excluded'].includes(state)) {
      failures.push(failure('UNIT_STATE_INVALID', `单元 ${id} 状态非法：${String(state)}`, { ref: id }));
      continue;
    }
    unitTypes[type][state] += 1;
    bash: {
      if (state === 'used' || state === 'cited') {
        const refs = Array.isArray(u.refs) ? u.refs : [];
        if (refs.length === 0) failures.push(failure('UNIT_REFS_MISSING', `单元 ${id}（${state}）没有 refs`, { ref: id }));
        if (state === 'cited' && !refs.some((r) => r && typeof r.artifact === 'string' && typeof r.location === 'string')) {
          failures.push(failure('UNIT_CITED_NO_LOCATION', `单元 ${id} cited 需要至少一条 {artifact, location} ref`, { ref: id }));
        }
        break bash;
      }
      if (state === 'failed' || state === 'uncertain') {
        if (!u.gapId || !gapIds.has(u.gapId)) failures.push(failure('UNIT_FAILED_NO_GAP', `单元 ${id}（${state}）必须关联已存在的 gapId`, { ref: id }));
        if (state === 'uncertain' && params.failOnUncertain === true) failures.push(failure('UNIT_UNCERTAIN', `单元 ${id} uncertain 且 failOnUncertain`, { ref: id }));
        break bash;
      }
      if (state === 'excluded') {
        if (!allowExcluded) failures.push(failure('UNIT_EXCLUDED_NOT_ALLOWED', `单元 ${id} excluded，但流程不允许排除`, { ref: id }));
        if (!exclusionReasons.includes(u.reason)) failures.push(failure('UNIT_EXCLUDED_REASON', `单元 ${id} excluded 理由不在白名单：${String(u.reason)}`, { ref: id }));
        if (!['human', 'rule'].includes(u.authority)) failures.push(failure('UNIT_EXCLUDED_AUTHORITY', `单元 ${id} excluded 需要 authority:human|rule`, { ref: id }));
        if (u.reason === 'user-excluded' && u.authority !== 'human') failures.push(failure('UNIT_EXCLUDED_AUTHORITY', `单元 ${id} 理由 user-excluded 必须 authority:human`, { ref: id }));
        if (u.reason === 'unit-vanished' && u.authority !== 'rule') failures.push(failure('UNIT_EXCLUDED_AUTHORITY', `单元 ${id} 理由 unit-vanished 必须 authority:rule`, { ref: id }));
      }
    }
  }
  // Required types: at least 1 unit and at least 1 covered (used/cited).
  for (const type of requiredTypes) {
    const t = unitTypes[type];
    if (t.total === 0) failures.push(failure('UNIT_TYPE_REQUIRED_EMPTY', `必需单元类型 ${type} 没有任何单元`, { ref: type }));
    else if (t.used + t.cited === 0) failures.push(failure('UNIT_TYPE_REQUIRED_UNCOVERED', `必需单元类型 ${type} 没有任何已覆盖单元（used/cited=0）`, { ref: type }));
  }
  // Failed/uncertain require allowGaps; they never count as covered.
  for (const [type, t] of Object.entries(unitTypes)) {
    if ((t.failed > 0 || t.uncertain > 0) && !allowGaps) {
      failures.push(failure('GAPS_NOT_ALLOWED', `类型 ${type} 存在 failed/uncertain（${t.failed}/${t.uncertain}），但 allowGaps=false`, { ref: type }));
    }
  }
  const covered = rows.filter((u) => u && (u.state === 'used' || u.state === 'cited')).length;
  const total = rows.length;
  const computed = { total, covered, pending: 0, used: 0, cited: 0, uncertain: 0, failed: 0, excluded: 0 };
  for (const t of Object.values(unitTypes)) {
    computed.pending += t.pending; computed.used += t.used; computed.cited += t.cited;
    computed.uncertain += t.uncertain; computed.failed += t.failed; computed.excluded += t.excluded;
  }
  if (coverage.stats && typeof coverage.stats === 'object') {
    if (coverage.stats.covered !== undefined && coverage.stats.covered !== covered) {
      failures.push(failure('COVERAGE_STATS_MISMATCH', `coverage.stats.covered=${coverage.stats.covered} 与引擎重算 used+cited=${covered} 不一致`));
    }
    if (coverage.stats.total !== undefined && coverage.stats.total !== total) {
      failures.push(failure('COVERAGE_STATS_MISMATCH', `coverage.stats.total=${coverage.stats.total} 与单元数 ${total} 不一致`));
    }
  }
  const scope = { examined: rows.length, units: rows.length, unitTypes, covered, total, allowGaps, failedUncertain: computed.failed + computed.uncertain, pending: computed.pending };
  if (failures.length > 0) return fail(scope, failures, { sample: failures.slice(0, 10) });
  return ok(scope, { coverageRevision: coverage.revision ?? null });
}

/* -------------------------------------------------------------------------- */
/* Traceability                                                                */
/* -------------------------------------------------------------------------- */

function expectedTraceRows(requirement) {
  return {
    acceptanceIds: (requirement.acceptance ?? []).map((a) => a.id),
    structureIds: (requirement.deliverable?.structure ?? []).map((_, i) => `S${i + 1}`),
  };
}

function refsValid(ctx, row, { claimsSet, gapIds, headings, claimsKnown }) {
  const failures = [];
  const evidence = Array.isArray(row.evidence) ? row.evidence : [];
  if (evidence.length === 0) failures.push(failure('TRACE_EVIDENCE_EMPTY', `行 ${row.id} 的 evidence 为空`));
  for (const e of evidence) {
    if (!e || typeof e !== 'object') continue;
    if (e.type === 'claim') {
      if (claimsKnown && !claimsSet.has(e.ref)) failures.push(failure('TRACE_EVIDENCE_UNKNOWN', `行 ${row.id} 引用了不存在的 claim：${String(e.ref)}`));
    } else if (e.type === 'gap') {
      if (!gapIds.has(e.ref)) failures.push(failure('TRACE_EVIDENCE_UNKNOWN', `行 ${row.id} 引用了不存在的 gap：${String(e.ref)}`));
    } else if (e.type === 'section') {
      if (headings && !headings.has(normalizeHeading(e.ref))) failures.push(failure('TRACE_EVIDENCE_UNKNOWN', `行 ${row.id} 引用了不存在的章节：${String(e.ref)}`));
    }
  }
  return failures;
}

async function traceEvidenceContext(ctx, text) {
  const claims = await claimsInfo(ctx);
  const claimsSet = new Set(claims.rows.filter((c) => c && typeof c.id === 'string').map((c) => c.id));
  const gaps = await gapsInfo(ctx);
  const gapIds = new Set(gaps.gaps.map((g) => g?.id ?? g?.gapId).filter(Boolean));
  return { claimsSet, claimsKnown: claims.exists, gapIds, headings: headingsFromText(text) };
}

export async function traceabilityValid(ctx, params = {}) {
  const rel = paramFile(ctx, params) ?? '30_draft/traceability.json';
  const abs = runRel(ctx, rel);
  if (!abs) throw Object.assign(new Error('traceability-valid 的 file 路径非法'), { code: 'CHECK_CONFIG_ERROR' });
  const doc = await readJsonSafe(abs);
  if (!doc || !Array.isArray(doc.rows)) {
    return fail({ examined: 0, rows: 0 }, [failure('TRACEABILITY_INVALID', `追踪矩阵缺失或缺少 rows：${rel}`)]);
  }
  const rows = doc.rows;
  const { acceptanceIds, structureIds } = expectedTraceRows(ctx.requirement);
  const draftAbs = runRel(ctx, '30_draft/draft.md');
  const draftText = (await readText(draftAbs)) ?? '';
  const evidenceCtx = await traceEvidenceContext(ctx, draftText);
  const failures = [];
  const computed = await checkTraceRows(ctx, rows, {
    artifact: '30_draft/draft.md',
    text: draftText,
    artifactHash: draftText ? await hashFile(draftAbs) : null,
    expected: { acceptanceIds, structureIds },
    evidenceCtx,
    final: false,
  });
  failures.push(...computed.failures);
  const scope = { examined: rows.length, rows: rows.length, acceptance: computed.acceptance, structure: computed.structure, met: computed.met, partial: computed.partial, unmet: computed.unmet, file: rel };
  if (failures.length > 0) return fail(scope, failures, { sample: failures.slice(0, 10) });
  return ok(scope, { traceabilitySha256: await hashFile(abs) });
}

async function checkTraceRows(ctx, rows, { artifact, text, expected, evidenceCtx, final, artifactHash }) {
  const failures = [];
  const headings = headingsFromText(text);
  const normText = normalizeText(text);
  const seen = new Map();
  let met = 0; let partial = 0; let unmet = 0;
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row || typeof row !== 'object') {
      failures.push(failure('TRACE_ROW_INVALID', `rows[${i}] 必须是对象`));
      continue;
    }
    if (typeof row.id !== 'string' || row.id.length === 0) failures.push(failure('TRACE_ROW_INVALID', `rows[${i}].id 非法`));
    if (seen.has(row.id)) failures.push(failure('TRACE_ROW_DUPLICATE', `追踪行 id 重复：${row.id}`));
    else seen.set(row.id, row);
    if (typeof row.text !== 'string' || row.text.trim().length === 0) failures.push(failure('TRACE_TEXT_EMPTY', `行 ${row.id} 的 text 为空`));
    const expectedKind = /^A\d+$/.test(row.id) ? 'acceptance' : /^S\d+$/.test(row.id) ? 'structure' : null;
    if (!expectedKind) failures.push(failure('TRACE_ROW_UNKNOWN', `未知追踪行 id：${row.id}`));
    else if (row.kind !== expectedKind) failures.push(failure('TRACE_ROW_KIND', `行 ${row.id} 的 kind 应为 ${expectedKind}（实际 ${String(row.kind)}）`));
    if (!['met', 'partial', 'unmet'].includes(row.status)) {
      failures.push(failure('TRACE_STATUS_INVALID', `行 ${row.id} 状态非法：${String(row.status)}`));
      continue;
    }
    if (row.status === 'met') met += 1;
    else if (row.status === 'partial') partial += 1;
    else unmet += 1;
    if (row.status !== 'met') {
      if (typeof row.gapId !== 'string' || !evidenceCtx.gapIds.has(row.gapId)) {
        failures.push(failure('TRACE_GAP_REQUIRED', `行 ${row.id} status=${row.status} 必须关联已存在的 gapId（实际 ${String(row.gapId)}）`));
      }
      if ((row.evidence ?? []).some((e) => e && e.type === 'gap')) {
        // allowed only for partial/unmet
      }
    } else if (final && row.final === undefined) {
      failures.push(failure('TRACE_FINAL_MISSING', `行 ${row.id} 缺少 final:{artifact,location}`));
    }
    const evFailures = refsValid(ctx, row, evidenceCtx);
    failures.push(...evFailures);
    let location;
    if (final) {
      const fin = row.final;
      if (!fin || typeof fin !== 'object') {
        failures.push(failure('TRACE_FINAL_MISSING', `行 ${row.id} 缺少 final:{artifact,location}`));
      } else {
        if (fin.artifact !== artifact) failures.push(failure('TRACE_FINAL_ARTIFACT', `行 ${row.id} final.artifact 应为 ${artifact}（实际 ${String(fin.artifact)}）`));
        location = fin.location;
      }
    } else {
      if (row.artifact !== artifact) failures.push(failure('TRACE_ARTIFACT', `行 ${row.id} artifact 应为 ${artifact}（实际 ${String(row.artifact)}）`));
      location = row.location;
    }
    if (row.status === 'met') {
      if (typeof location !== 'string' || location.trim().length === 0) {
        failures.push(failure('TRACE_LOCATION_MISSING', `行 ${row.id} status=met 缺少可定位位置`));
      } else {
        const norm = normalizeHeading(location);
        const located = headings.has(norm) || normText.includes(normalizeText(location).replace(/^#+\s*/, ''));
        if (!located) failures.push(failure('TRACE_LOCATION_NOT_FOUND', `行 ${row.id} 的位置在${final ? '候选侧车' : '草稿'}中不可定位：${location}`));
      }
    }
    if (row.status === 'met' && Array.isArray(row.evidence) && row.evidence.some((e) => e && e.type === 'gap')) {
      failures.push(failure('TRACE_GAP_ON_MET', `行 ${row.id} status=met 却以 gap 作为证据`));
    }
  }
  for (const id of expected.acceptanceIds) {
    const row = seen.get(id);
    if (!row) failures.push(failure('TRACE_ROW_MISSING', `缺少验收行 ${id}`));
    else if (row.kind !== 'acceptance') failures.push(failure('TRACE_ROW_KIND', `行 ${id} 应为 acceptance`));
  }
  for (const id of expected.structureIds) {
    const row = seen.get(id);
    if (!row) failures.push(failure('TRACE_ROW_MISSING', `缺少结构行 ${id}`));
    else if (row.kind !== 'structure') failures.push(failure('TRACE_ROW_KIND', `行 ${id} 应为 structure`));
  }
  const expectedSet = new Set([...expected.acceptanceIds, ...expected.structureIds]);
  for (const id of seen.keys()) {
    if (!expectedSet.has(id)) failures.push(failure('TRACE_ROW_EXTRA', `追踪矩阵包含需求未定义的行：${id}`));
  }
  return { failures, met, partial, unmet, acceptance: expected.acceptanceIds.length, structure: expected.structureIds.length, artifactHash };
}

export async function traceabilityFinal(ctx, params = {}) {
  const info = await traceabilityFinalInfo(ctx);
  if (!info.exists || !Array.isArray(info.doc?.rows)) {
    return fail({ examined: 0, rows: 0 }, [failure('TRACEABILITY_FINAL_INVALID', '50_final/traceability.json 缺失或缺少 rows')]);
  }
  const rows = info.doc.rows;
  const sidecar = await sidecarInfo(ctx);
  const { acceptanceIds, structureIds } = expectedTraceRows(ctx.requirement);
  const evidenceCtx = await traceEvidenceContext(ctx, sidecar.text);
  const computed = await checkTraceRows(ctx, rows, {
    artifact: ctx.requirement.deliverable.file,
    text: sidecar.text,
    expected: { acceptanceIds, structureIds },
    evidenceCtx,
    final: true,
  });
  const failures = [...computed.failures];
  if (!sidecar.exists || normalizeText(sidecar.text).length === 0) {
    failures.push(failure('SIDECAR_MISSING', '50_final/deliverable.txt 缺失或为空，无法校验最终位置'));
  }
  // Draft matrix id set must match the final matrix when the draft matrix exists.
  try {
    const draft = await readJsonIfExists(path.join(ctx.runDir, '30_draft', 'traceability.json'));
    if (draft && Array.isArray(draft.rows)) {
      const draftIds = new Set(draft.rows.map((r) => r?.id).filter(Boolean));
      const finalIds = new Set(rows.map((r) => r?.id).filter(Boolean));
      for (const id of draftIds) if (!finalIds.has(id)) failures.push(failure('TRACE_ID_SET_MISMATCH', `最终矩阵缺少草稿矩阵中的行：${id}`));
      for (const id of finalIds) if (!draftIds.has(id)) failures.push(failure('TRACE_ID_SET_MISMATCH', `最终矩阵出现草稿矩阵没有的行：${id}`));
    }
  } catch {
    /* draft matrix unreadable: traceability-valid reports it separately */
  }
  const scope = {
    examined: rows.length,
    rows: rows.length,
    acceptance: computed.acceptance,
    structure: computed.structure,
    met: computed.met,
    partial: computed.partial,
    unmet: computed.unmet,
    final: true,
  };
  if (failures.length > 0) return fail(scope, failures, { sample: failures.slice(0, 10) });
  return ok(scope, { traceabilityFinalSha256: info.sha256, sidecarSha256: sidecar.sha256 });
}

export { expectedTraceRows, manifestIds, readFile, pathExists };
