/**
 * Claims / anchors / quotes / triangulation (spec §3.7.3, §6.3, TEST-LEDGER-08…10).
 *
 * claims.jsonl is an agent product; the engine validates structure, anchor
 * existence in the extraction blocks, normalized quote substring match, label
 * rules per mode and computes `support:{distinctSources, singleSource}`.
 * Semantic support is never proven here (`semanticSupport:'not-proven-by-engine'`).
 */

import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { hashText } from '../fsx.js';
import { normalizeText } from '../run/util.js';
import { readManifestEntries } from './units.js';

export const CLAIM_LABELS = Object.freeze(['原文事实', '跨源归纳', '模型推断', '外部补充']);
export const CLAIM_ID_RE = /^C\d{3,}$/;
export const CLAIMS_REL = '20_corpus/claims.jsonl';
export const ZERO_WIDTH_RE = /[\u200B-\u200D\u2060\uFEFF\u00AD]/g;

/** Quote normalization (§6.3.1): NFKC → strip zero-width → collapse whitespace → trim. */
export function normalizeQuote(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(ZERO_WIDTH_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function claimsFile(runDir) {
  return path.join(path.resolve(runDir), CLAIMS_REL);
}

/** Read claims.jsonl leniently, reporting the first bad line. */
export async function readClaims(runDir) {
  let text;
  try {
    text = await readFile(claimsFile(runDir), 'utf8');
  } catch {
    return { exists: false, rows: [], error: null, errors: [], text: null, sha256: null, rel: CLAIMS_REL };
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
  return { exists: true, rows, error: errors.length ? `line ${errors[0].line}: ${errors[0].message}` : null, errors, text, sha256: hashText(text), rel: CLAIMS_REL };
}

/** Read extraction blocks/slides of one source and index text by anchor. */
export async function loadSourceAnchorText(runDir, sourceId) {
  const dir = path.join(path.resolve(runDir), 'extraction', sourceId);
  const anchors = new Map();
  let found = false;
  const add = (anchor, text) => {
    if (typeof anchor !== 'string' || anchor.length === 0) return;
    const prev = anchors.get(anchor);
    anchors.set(anchor, prev === undefined ? String(text ?? '') : `${prev}\n${String(text ?? '')}`);
  };
  for (const name of ['blocks.jsonl', 'slides.jsonl']) {
    let text;
    try {
      // eslint-disable-next-line no-await-in-loop
      text = await readFile(path.join(dir, name), 'utf8');
    } catch {
      continue;
    }
    found = true;
    for (const line of text.split('\n')) {
      const t = line.trim();
      if (!t) continue;
      let row;
      try { row = JSON.parse(t); } catch { continue; }
      if (!row || typeof row !== 'object') continue;
      if (name === 'blocks.jsonl') {
        const anchor = row.anchor ?? row.id ?? row.anchorId;
        const body = row.text ?? row.content ?? row.normalized ?? '';
        add(anchor, body);
      } else {
        // slides.jsonl summary: title belongs to slide.N; notes/table/image anchors
        // are carried by the blocks file (already indexed).
        if (Number.isInteger(row.slideNo)) add(`slide.${row.slideNo}`, row.title ?? '');
      }
    }
  }
  return { found, anchors };
}

function normalizeSourceEntry(s, label) {
  if (!s || typeof s !== 'object') return { external: false, invalid: true };
  if (typeof s.source === 'string') {
    return {
      external: false,
      source: s.source,
      anchor: typeof s.anchor === 'string' ? s.anchor : null,
      quote: typeof s.quote === 'string' ? s.quote : null,
      title: s.title ?? null,
    };
  }
  if (typeof s.url === 'string') {
    return {
      external: true,
      url: s.url,
      accessedAt: typeof s.accessedAt === 'string' ? s.accessedAt : null,
      title: s.title ?? null,
      quote: typeof s.quote === 'string' ? s.quote : null,
      label,
    };
  }
  return { invalid: true };
}

/**
 * Validate claims (structure, anchors, quotes, labels, triangulation) against
 * the run's manifest + extraction artifacts. Pure read; returns structured
 * failures and normalized rows with support/key metadata.
 */
export async function validateClaims({ runDir, requirement = null, mode = null, traceRows = null, manifestEntries = null } = {}) {
  const effectiveMode = mode ?? requirement?.mode ?? null;
  const info = await readClaims(runDir);
  const failures = [];
  const push = (code, message, ref) => failures.push({ code, message, ...(ref ? { ref } : {}) });
  if (!info.exists) {
    return { ok: false, failures: [{ code: 'CLAIMS_MISSING', message: `claims 文件不存在：${CLAIMS_REL}` }], scope: { examined: 0, claims: 0, labels: {}, examinedSources: 0, mode: effectiveMode }, claims: [], keyClaims: [], singleSourceKeyClaims: [], inferenceKeyClaims: [], claimsSha256: null };
  }
  if (info.error) {
    return { ok: false, failures: [{ code: 'CLAIMS_INVALID', message: `claims.jsonl 无法解析：${info.error}` }], scope: { examined: 0, claims: 0, labels: {}, examinedSources: 0, mode: effectiveMode }, claims: [], keyClaims: [], singleSourceKeyClaims: [], inferenceKeyClaims: [], claimsSha256: info.sha256 };
  }
  let entries = manifestEntries;
  if (!entries) entries = (await readManifestEntries(runDir)).entries;
  const sourceIds = new Set(entries.map((e) => e?.id).filter((x) => typeof x === 'string'));
  const rows = info.rows;
  if (rows.length === 0) {
    return { ok: false, failures: [{ code: 'CLAIMS_EMPTY', message: 'claims.jsonl 为 0 条；不允许空集通过' }], scope: { examined: 0, claims: 0, labels: {}, examinedSources: 0, mode: effectiveMode }, claims: [], keyClaims: [], singleSourceKeyClaims: [], inferenceKeyClaims: [], claimsSha256: info.sha256 };
  }
  const anchorCache = new Map();
  const getAnchors = async (sid) => {
    if (!anchorCache.has(sid)) anchorCache.set(sid, await loadSourceAnchorText(runDir, sid));
    return anchorCache.get(sid);
  };
  const labels = {};
  const seen = new Set();
  const examinedSources = new Set();
  const normalized = [];
  for (let i = 0; i < rows.length; i += 1) {
    const c = rows[i];
    const where = `claims[${i}]`;
    const failureStart = failures.length;
    if (!c || typeof c !== 'object' || Array.isArray(c)) {
      push('CLAIM_INVALID', `${where} 必须是对象`);
      continue;
    }
    const id = typeof c.id === 'string' ? c.id : null;
    if (!id || !CLAIM_ID_RE.test(id)) push('CLAIM_ID_INVALID', `${where}.id 非法：${String(c.id)}`);
    else if (seen.has(id)) push('CLAIM_ID_DUPLICATE', `claim id 重复：${id}`);
    else seen.add(id);
    if (typeof c.text !== 'string' || c.text.trim().length === 0) push('CLAIM_TEXT_EMPTY', `${where}.text 不能为空`);
    if (!CLAIM_LABELS.includes(c.label)) push('CLAIM_LABEL_INVALID', `${where}.label 非法：${String(c.label)}`);
    else labels[c.label] = (labels[c.label] ?? 0) + 1;
    if (c.key !== undefined && typeof c.key !== 'boolean') push('CLAIM_KEY_INVALID', `${where}.key 必须是布尔值`);
    if (c.sources !== undefined && !Array.isArray(c.sources)) push('CLAIM_SOURCES_INVALID', `${where}.sources 必须是数组`);
    const sources = Array.isArray(c.sources) ? c.sources : [];
    const label = c.label;
    const distinct = new Set();
    if ((label === '原文事实' || label === '跨源归纳') && sources.length === 0) {
      push('CLAIM_SOURCES_REQUIRED', `${where}（${label}）至少需要 1 个来源`);
    }
    if (label === '外部补充' && effectiveMode && effectiveMode !== 'expand') {
      push('EXTERNAL_SUPPLEMENT_MODE', `${where} 标签为外部补充，但 mode=${effectiveMode}（仅 expand 允许）`);
    }
    const normalizedSources = [];
    for (let j = 0; j < sources.length; j += 1) {
      const ns = normalizeSourceEntry(sources[j], label);
      if (ns.invalid) {
        push('CLAIM_SOURCE_INVALID', `${where}.sources[${j}] 需要 {source, anchor, quote?} 或 {url, accessedAt}`);
        continue;
      }
      if (ns.external) {
        if (label !== '外部补充') push('CLAIM_SOURCE_INVALID', `${where}.sources[${j}] 只有「外部补充」可使用 URL 来源`);
        if (effectiveMode && effectiveMode !== 'expand') push('EXTERNAL_SUPPLEMENT_MODE', `${where} 在非 expand 模式使用了外部 URL 来源`);
        if (!/^https?:\/\//.test(String(ns.url))) push('EXTERNAL_URL_INVALID', `${where}.sources[${j}] URL 必须为 http(s)：${String(ns.url)}`);
        if (typeof ns.accessedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(ns.accessedAt)) {
          push('EXTERNAL_ACCESSED_AT_MISSING', `${where}.sources[${j}] 外部补充缺少 accessedAt（ISO 日期）`);
        }
        normalizedSources.push({ url: ns.url, accessedAt: ns.accessedAt, ...(ns.title ? { title: ns.title } : {}), ...(ns.quote ? { quote: ns.quote } : {}), external: true });
        continue;
      }
      examinedSources.add(ns.source);
      if (!sourceIds.has(ns.source)) {
        push('CLAIM_SOURCE_UNKNOWN', `${where}.sources[${j}] 引用了不存在的来源：${ns.source}`);
        continue;
      }
      distinct.add(ns.source);
      if (!ns.anchor || ns.anchor.trim().length === 0) {
        push('CLAIM_ANCHOR_MISSING', `${where} 来源 ${ns.source} 缺少 anchor`);
        continue;
      }
      // eslint-disable-next-line no-await-in-loop
      const { found, anchors } = await getAnchors(ns.source);
      if (!found) {
        push('CLAIM_ANCHOR_UNKNOWN', `${where} 来源 ${ns.source} 没有提取块（extraction/${ns.source}/blocks.jsonl 缺失），锚点无法验证：${ns.anchor}`);
        normalizedSources.push({ source: ns.source, anchor: ns.anchor, ...(ns.quote !== null ? { quote: ns.quote } : {}) });
        continue;
      }
      if (!anchors.has(ns.anchor)) {
        push('CLAIM_ANCHOR_UNKNOWN', `${where} 锚点不存在：${ns.source}#${ns.anchor}`);
        normalizedSources.push({ source: ns.source, anchor: ns.anchor, ...(ns.quote !== null ? { quote: ns.quote } : {}) });
        continue;
      }
      const mustQuote = label === '原文事实' || label === '跨源归纳';
      if (mustQuote && (typeof ns.quote !== 'string' || ns.quote.trim().length === 0)) {
        push('CLAIM_QUOTE_MISSING', `${where}（${label}）来源 ${ns.source}#${ns.anchor} 缺少 quote`);
      } else if (typeof ns.quote === 'string' && ns.quote.trim().length > 0) {
        const q = normalizeQuote(ns.quote);
        const blockText = normalizeQuote(anchors.get(ns.anchor));
        if (q.length === 0 || !blockText.includes(q)) {
          push('CLAIM_QUOTE_MISMATCH', `${where} quote 不是锚点 ${ns.source}#${ns.anchor} 文本的子串（归一化后）`);
        }
      }
      normalizedSources.push({ source: ns.source, anchor: ns.anchor, ...(typeof ns.quote === 'string' ? { quote: ns.quote } : {}) });
    }
    if (label === '跨源归纳' && distinct.size < 2) {
      push('CLAIM_MULTI_SOURCE_REQUIRED', `${where}（跨源归纳）需要 >=2 个不同来源（实际 ${distinct.size}）`);
    }
    const support = { distinctSources: distinct.size, singleSource: distinct.size === 1 };
    normalized.push({
      id,
      text: c.text,
      label,
      key: c.key === true,
      sources: normalizedSources,
      support,
      ...(c.note !== undefined ? { note: c.note } : {}),
    });
    // Attribute every per-claim failure to its id (reproduceClaim filters by ref).
    for (let k = failureStart; k < failures.length; k += 1) {
      if (failures[k] && !failures[k].ref && id) failures[k].ref = id;
    }
  }
  const claims = normalized;
  const keySet = new Set(claims.filter((c) => c.key === true && typeof c.id === 'string').map((c) => c.id));
  // §6.3.1: key claims = key:true ∪ claims referenced by traceability acceptance rows.
  const trace = traceRows ?? (await readTraceRows(runDir));
  for (const row of trace ?? []) {
    if (!row || row.kind !== 'acceptance' || !Array.isArray(row.evidence)) continue;
    for (const e of row.evidence) if (e && e.type === 'claim' && typeof e.ref === 'string') keySet.add(e.ref);
  }
  const keyClaims = [...keySet].sort();
  const singleSourceKeyClaims = claims.filter((c) => c.key === true && c.label === '原文事实' && c.support.singleSource).map((c) => c.id).sort();
  const inferenceKeyClaims = claims.filter((c) => c.key === true && c.label === '模型推断').map((c) => c.id).sort();
  const triangulation = validateTriangulation(claims, { mode: effectiveMode, keyClaims, traceRows: trace ?? [] });
  failures.push(...triangulation.failures);
  const scope = {
    examined: rows.length,
    claims: claims.length,
    labels,
    examinedSources: examinedSources.size,
    mode: effectiveMode,
    keyClaims: keyClaims.length,
    singleSourceKeyClaims,
    inferenceKeyClaims,
    blocksAvailable: [...anchorCache.values()].filter((v) => v.found).length,
  };
  const ok = failures.length === 0;
  return { ok, failures, scope, claims, keyClaims, singleSourceKeyClaims, inferenceKeyClaims, claimsSha256: info.sha256, triangulation };
}

async function readTraceRows(runDir) {
  for (const rel of ['50_final/traceability.json', '30_draft/traceability.json']) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const text = await readFile(path.join(path.resolve(runDir), ...rel.split('/')), 'utf8');
      const doc = JSON.parse(text);
      if (doc && Array.isArray(doc.rows)) return doc.rows;
    } catch {
      /* try next */
    }
  }
  return [];
}

/**
 * Triangulation rules (§6.3.2, §6.4.1 `triangulation`):
 * key 跨源归纳 must have >=2 distinct sources; single-source key facts and key
 * inferences are disclosed (not failures); 外部补充 only in expand mode.
 */
export function validateTriangulation(claims, { mode = null, keyClaims = null, traceRows = null } = {}) {
  const failures = [];
  const push = (code, message, ref) => failures.push({ code, message, ...(ref ? { ref } : {}) });
  const keySet = new Set(keyClaims ?? claims.filter((c) => c.key === true).map((c) => c.id));
  let multiSource = 0;
  const singleSource = [];
  const inference = [];
  for (const c of claims) {
    if (!keySet.has(c.id)) continue;
    const distinct = new Set((c.sources ?? []).map((s) => s?.source).filter((s) => typeof s === 'string'));
    if (distinct.size >= 2) multiSource += 1;
    if (c.label === '跨源归纳' && distinct.size < 2) {
      push('TRIANGULATION_REQUIRED', `关键结论 ${c.id}（跨源归纳）只有 ${distinct.size} 个来源（需要 >=2）`, c.id);
    }
    if (c.label === '原文事实' && distinct.size < 2) singleSource.push(c.id);
    if (c.label === '模型推断') inference.push(c.id);
    if (c.label === '外部补充' && mode && mode !== 'expand') push('EXTERNAL_SUPPLEMENT_MODE', `关键结论 ${c.id} 为外部补充，但 mode=${mode}`, c.id);
  }
  return {
    ok: failures.length === 0,
    failures,
    keyClaims: [...keySet].sort(),
    multiSource,
    singleSource: singleSource.sort(),
    inference: inference.sort(),
    traceRows,
  };
}

/** Standalone key-claim calculation (key:true ∪ acceptance-evidence claims). */
export async function computeKeyClaims(runDir, { claims = null, traceRows = null } = {}) {
  const rows = claims ?? (await readClaims(runDir)).rows;
  const keySet = new Set(rows.filter((c) => c && c.key === true && typeof c.id === 'string').map((c) => c.id));
  const trace = traceRows ?? (await readTraceRows(runDir));
  for (const row of trace ?? []) {
    if (!row || row.kind !== 'acceptance' || !Array.isArray(row.evidence)) continue;
    for (const e of row.evidence) if (e && e.type === 'claim' && typeof e.ref === 'string') keySet.add(e.ref);
  }
  return [...keySet].sort();
}

/**
 * Reproduce one claim: re-resolve anchors → locate blocks → normalize quote →
 * output matched interval/offset, source/anchor hashes, label/mode checks.
 * Deterministic: `sha256 = hashText(canonicalJson(output))`.
 * Semantic support is NOT proven by the engine.
 */
export async function reproduceClaimData({ runDir, requirement = null, claimId }) {
  const info = await readClaims(runDir);
  const claim = info.rows.find((c) => c && c.id === claimId) ?? null;
  if (!claim) {
    return { ok: false, missing: true, output: { claimId, found: false, reason: 'claim-not-found' }, sha256: null, failures: [{ code: 'CLAIM_NOT_FOUND', message: `找不到 claim：${String(claimId)}` }] };
  }
  const validation = await validateClaims({ runDir, requirement });
  const claimFailures = validation.failures.filter((f) => {
    if (f.ref === claimId) return true;
    // Unattributed failures (e.g. duplicate id from the same claim) can't be
    // mapped reliably; only include when they mention this claim id.
    return typeof f.message === 'string' && f.message.includes(claimId);
  });
  const norm = validation.claims.find((c) => c.id === claimId) ?? null;
  const sample = [];
  const sourceChecks = [];
  for (const entry of Array.isArray(claim.sources) ? claim.sources : []) {
    if (!entry || typeof entry !== 'object') continue;
    if (typeof entry.source !== 'string') {
      sourceChecks.push({ external: true, url: entry.url ?? null, accessedAt: entry.accessedAt ?? null });
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const { found, anchors } = await loadSourceAnchorText(runDir, entry.source);
    const anchor = typeof entry.anchor === 'string' ? entry.anchor : null;
    const blockText = anchor && anchors.has(anchor) ? anchors.get(anchor) : null;
    let matched = false;
    let offset = null;
    let length = null;
    let normalizedQuote = null;
    let normalizedBlock = null;
    if (blockText !== null) {
      normalizedBlock = normalizeQuote(blockText);
      if (typeof entry.quote === 'string' && entry.quote.trim().length > 0) {
        normalizedQuote = normalizeQuote(entry.quote);
        const idx = normalizedBlock.indexOf(normalizedQuote);
        if (normalizedQuote.length > 0 && idx !== -1) {
          matched = true;
          offset = idx;
          length = normalizedQuote.length;
        }
      } else {
        matched = true; // no quote supplied: anchor resolved, nothing to mismatch
      }
    }
    const check = {
      source: entry.source,
      anchor,
      anchorExists: Boolean(found && anchor && anchors.has(anchor)),
      quote: typeof entry.quote === 'string' ? entry.quote : null,
      normalizedQuote,
      normalizedBlock: normalizedBlock === null ? null : normalizedBlock.slice(0, 400),
      matched,
      offset,
      length,
      sourceBlocksSha256: found ? hashText(JSON.stringify([...anchors.entries()])) : null,
      sample: matched && normalizedQuote
        ? { quote: normalizedQuote.slice(0, 200), blockText: normalizedBlock.slice(Math.max(0, offset - 20), offset + length + 20).slice(0, 240), anchor, offset, length }
        : null,
    };
    sourceChecks.push(check);
    if (check.sample) sample.push(check.sample);
  }
  const output = {
    kind: 'materials-workflow/claim-reproduction',
    claimId,
    label: claim.label ?? null,
    key: claim.key === true,
    text: claim.text ?? null,
    mode: requirement?.mode ?? null,
    sources: sourceChecks,
    support: norm?.support ?? { distinctSources: new Set((claim.sources ?? []).map((s) => s?.source).filter((x) => typeof x === 'string')).size, singleSource: false },
    checks: {
      structureOk: claimFailures.filter((f) => !['CLAIM_ANCHOR_UNKNOWN', 'CLAIM_QUOTE_MISMATCH', 'CLAIM_QUOTE_MISSING', 'CLAIM_MULTI_SOURCE_REQUIRED', 'TRIANGULATION_REQUIRED', 'EXTERNAL_SUPPLEMENT_MODE', 'CLAIM_SOURCE_UNKNOWN'].includes(f.code)).length === 0,
      anchorsOk: claimFailures.filter((f) => f.code === 'CLAIM_ANCHOR_UNKNOWN' || f.code === 'CLAIM_ANCHOR_MISSING').length === 0,
      quotesOk: claimFailures.filter((f) => f.code === 'CLAIM_QUOTE_MISMATCH' || f.code === 'CLAIM_QUOTE_MISSING').length === 0,
      modeOk: claimFailures.filter((f) => ['EXTERNAL_SUPPLEMENT_MODE', 'CLAIM_SOURCE_UNKNOWN', 'EXTERNAL_URL_INVALID', 'EXTERNAL_ACCESSED_AT_MISSING', 'CLAIM_MULTI_SOURCE_REQUIRED', 'TRIANGULATION_REQUIRED'].includes(f.code)).length === 0,
    },
    semanticSupport: 'not-proven-by-engine',
    note: '锚点/引文/来源哈希/模式规则由引擎重跑；语义支持与结论正确性由独立验证任务（VT-*）判断，本输出不证明语义。',
    failures: claimFailures,
  };
  const sha256 = hashText(JSON.stringify(output));
  output.outputDigest = sha256;
  return { ok: claimFailures.length === 0 && sourceChecks.every((s) => s.external || s.matched), output, sha256, sample, failures: claimFailures, claim };
}

export default { validateClaims, validateTriangulation, reproduceClaimData, computeKeyClaims, normalizeQuote, readClaims, loadSourceAnchorText };
