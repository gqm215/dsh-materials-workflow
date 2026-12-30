/**
 * final-map contract (PR-09, spec §9.7.2 / §6.4.1 `final-map-valid` +
 * `key-claim-locations`).
 *
 * Canonical schema (B-05, rev3):
 *   {schemaVersion:2, kind:'materials-workflow/final-map', runId, writer, adapter,
 *    candidate:{file, sha256},
 *    claims:[{claimId, section, location:{kind, section, paragraphIndex?,
 *             paragraphSha256?, excerpt}}],
 *    acceptance:[{id, section, location:{kind, excerpt}}],
 *    citations:[{n, source, anchor, count?} | {n, extra:true, title} |
 *                {n, source:'external', url, accessedAt, title?}]}
 *
 * Writer ownership:
 *  - builtin-md / builtin-html: the ENGINE writes final-map.json in Phase 0
 *    (`writer:'engine'`); `buildEngineFinalMap` derives it deterministically
 *    from the rendered candidate, claim paragraph records and citations.
 *  - latex-pdf / office-*: the AGENT writes it (`writer:'agent'`); this module
 *    validates coverage, hashes, excerpts (normalized length >= 16 for key
 *    claims), section existence/consistency and citation policy.
 *
 * Note: §3.7.2 still mentions a `markers:[...]`/`strippedMarkers` shape; that
 * rev2 wording was superseded by the B-05 rewrite in §9.7.2 ("唯一确定协议").
 * This implementation follows §9.7.2; the claim-location information is
 * carried by `claims[].location`.
 */

import { sha256Hex } from '../extract/util.js';
import { RENDER_ERROR_CODES, renderError } from './codes.js';
import { extractInTextCitations, parseReferences } from './citation.js';
import { extractMarkdownHeadings, stripInlineMarkdown } from './markdown.js';

export const FINAL_MAP_KIND = 'materials-workflow/final-map';
export const MIN_CLAIM_EXCERPT_CHARS = 16;
const BUILTIN_ADAPTERS = new Set(['builtin-md', 'builtin-html']);
const RENDER_ADAPTERS = Object.freeze([
  'builtin-md',
  'builtin-html',
  'latex-pdf',
  'office-docx',
  'office-pptx',
  'office-pdf',
]);

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Normalize a section/heading name: NFKC, strip leading #, fold spaces, lowercase. */
export function normalizeSection(section) {
  return String(section ?? '')
    .normalize('NFKC')
    .replace(/^\s*#{1,6}\s*/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** Split text into paragraphs separated by blank lines (normalized trim). */
export function splitParagraphs(text) {
  return String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .split(/\n[ \t]*\n+/)
    .map((p) => p.replace(/^[ \t]+|[ \t]+$/g, ''))
    .filter((p) => p.trim() !== '');
}

/** Normalize quote-style text for excerpt/sidecar matching. */
export function normalizeForMatch(text) {
  return String(text ?? '')
    .normalize('NFKC')
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripBlockMarkdown(text) {
  return String(text ?? '')
    .split('\n')
    .map((line) =>
      stripInlineMarkdown(
        line
          .replace(/^\s{0,3}#{1,6}[ \t]+/, '')
          .replace(/^\s{0,3}>[ \t]?/, '')
          .replace(/^\s{0,3}(?:[-*+]|\d{1,9}[.)])[ \t]+/, ''),
      ),
    )
    .join('\n');
}

/** Key claims = key:true ∪ claims referenced by traceability acceptance evidence (spec §6.3.1). */
export function deriveKeyClaims({ claims, traceability } = {}) {
  const ids = new Set();
  for (const c of claims ?? []) {
    if (!c) continue;
    const id = c.id ?? c.claimId;
    if (id && c.key === true) ids.add(String(id));
  }
  for (const row of traceability?.rows ?? []) {
    if (!row || (row.kind !== undefined && row.kind !== 'acceptance' && !/^A\d+$/.test(String(row.id ?? '')))) continue;
    for (const ev of row.evidence ?? []) {
      if (ev && ev.type === 'claim' && ev.ref) ids.add(String(ev.ref));
    }
  }
  return [...ids].sort();
}

/** Acceptance ids from a traceability matrix (rows with kind acceptance / id A#). */
export function deriveAcceptanceIds(traceability) {
  const ids = [];
  for (const row of traceability?.rows ?? []) {
    if (!row || !row.id) continue;
    if (row.kind === 'acceptance' || /^A\d+$/.test(String(row.id))) ids.push(String(row.id));
  }
  return ids;
}

function traceFinalLocation(row) {
  if (!row || !isPlainObject(row)) return undefined;
  if (row.final && typeof row.final === 'object') {
    return row.final.location ?? row.location;
  }
  return undefined;
}

function collectExistingSections(sidecarText, { headings, traceability } = {}) {
  const set = new Set();
  // Markdown-style headings in the sidecar (works for md candidates).
  for (const h of extractMarkdownHeadings(sidecarText ?? '')) set.add(normalizeSection(h.text));
  // Explicit headings supplied by the caller (html TOC headings, extraction
  // heading blocks for docx/pptx/pdf, etc.).
  for (const h of headings ?? []) {
    const text = typeof h === 'string' ? h : h?.text ?? h?.value ?? '';
    if (text) set.add(normalizeSection(text));
  }
  // Final traceability matrix `final.location` values count as existing sections.
  for (const row of traceability?.rows ?? []) {
    const loc = traceFinalLocation(row);
    if (typeof loc === 'string' && loc.trim() !== '') set.add(normalizeSection(loc));
  }
  set.delete('');
  return set;
}

function traceSectionConstraints(traceability) {
  const acceptanceLocations = new Map();
  const claimLocations = new Map();
  for (const row of traceability?.rows ?? []) {
    if (!row || !row.id) continue;
    const loc = traceFinalLocation(row);
    if (typeof loc !== 'string' || loc.trim() === '') continue;
    const norm = normalizeSection(loc);
    if (row.kind === 'acceptance' || /^A\d+$/.test(String(row.id))) {
      if (!acceptanceLocations.has(String(row.id))) acceptanceLocations.set(String(row.id), new Set());
      acceptanceLocations.get(String(row.id)).add(norm);
    }
    for (const ev of row.evidence ?? []) {
      if (ev && ev.type === 'claim' && ev.ref) {
        const id = String(ev.ref);
        if (!claimLocations.has(id)) claimLocations.set(id, new Set());
        claimLocations.get(id).add(norm);
      }
    }
  }
  return { acceptanceLocations, claimLocations };
}

function keyClaimIds(keyClaims) {
  return (keyClaims ?? []).map((k) => (typeof k === 'string' ? k : k?.claimId ?? k?.id)).filter(Boolean).map(String);
}

function normLocSet(set) {
  return set instanceof Set ? set : new Set((set ?? []).map((v) => String(v)));
}

function validateCitations({ finalMap, sidecarText, citationPolicy, failures }) {
  const policy = citationPolicy ?? 'references';
  const citations = finalMap.citations ?? [];
  const add = (code, detail, extra = {}) => failures.push({ code, detail, ...extra });
  if (!Array.isArray(citations)) {
    add('FINAL_MAP_INVALID', 'final-map.citations 必须是数组');
    return { count: 0 };
  }
  if (policy === 'none') {
    if (citations.length > 0) add('FINAL_MAP_INVALID', `citationPolicy=none 时 final-map.citations 必须为空/缺省（实际 ${citations.length} 条）`);
    return { count: 0 };
  }
  // references
  const mapping = new Map();
  for (const c of citations) {
    if (!isPlainObject(c) || !Number.isInteger(c.n) || c.n < 1) {
      add('FINAL_MAP_INVALID', `final-map.citations 条目非法（需要正整数 n）：${JSON.stringify(c)}`);
      continue;
    }
    if (mapping.has(c.n)) {
      add('FINAL_MAP_INVALID', `final-map.citations 中编号 [${c.n}] 重复映射`);
      continue;
    }
    const isExternal = c.external === true || typeof c.url === 'string' || c.source === 'external';
    const isExtra = !isExternal && (c.extra === true || (c.source === null && c.extra !== false && typeof c.title === 'string'));
    if (isExtra) {
      if (typeof c.title !== 'string' || c.title.trim() === '') add('FINAL_MAP_INVALID', `final-map.citations 额外条目 [${c.n}] 缺少 title`);
    } else if (isExternal) {
      if (!/^https?:\/\//i.test(String(c.url ?? ''))) add('FINAL_MAP_INVALID', `external 引用 [${c.n}] 缺少 https?:// URL`);
      if (typeof c.accessedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(c.accessedAt)) {
        add('FINAL_MAP_INVALID', `external 引用 [${c.n}] 缺少合法的 accessedAt（ISO 日期）`);
      }
    } else {
      if (typeof c.source !== 'string' || c.source.trim() === '') add('FINAL_MAP_INVALID', `final-map.citations [${c.n}] 缺少 source`);
      if (typeof c.anchor !== 'string' || c.anchor.trim() === '') add('FINAL_MAP_INVALID', `final-map.citations [${c.n}] 缺少 anchor`);
    }
    mapping.set(c.n, c);
  }
  const { entries } = parseReferences(sidecarText ?? '');
  const entryByN = new Map();
  for (const e of entries) {
    if (entryByN.has(e.n)) add('FINAL_MAP_INVALID', `参考文献条目 [${e.n}] 重复`);
    entryByN.set(e.n, e);
  }
  const inText = extractInTextCitations(sidecarText ?? '');
  const inTextN = new Set(inText.map((c) => c.n));
  for (const c of inText) {
    if (!mapping.has(c.n)) add('FINAL_MAP_INVALID', `正文引用 [${c.n}]（第 ${c.line} 行）缺少 final-map.citations 映射`);
  }
  for (const [n, c] of mapping) {
    const listedOnly = c.extra === true || c.external === true || c.source === 'external' || typeof c.url === 'string';
    if (!inTextN.has(n) && !listedOnly) add('FINAL_MAP_INVALID', `final-map.citations 映射 [${n}] 未在正文中被引用（未引用条目）`);
    const entry = entryByN.get(n);
    if (!entry) {
      add('FINAL_MAP_INVALID', `参考文献缺少 [${n}] 条目`);
      continue;
    }
    if (typeof c.url === 'string') {
      if (!entry.text.includes(c.url)) add('FINAL_MAP_INVALID', `参考文献 [${n}] 未包含外部补充 URL ${c.url}`);
      if (typeof c.accessedAt === 'string' && !entry.text.includes(c.accessedAt)) {
        add('FINAL_MAP_INVALID', `参考文献 [${n}] 未包含访问日期 ${c.accessedAt}`);
      }
    }
  }
  for (const e of entries) {
    if (!mapping.has(e.n)) add('FINAL_MAP_INVALID', `参考文献条目 [${e.n}] 无对应 citations 映射（悬空条目）`);
  }
  if (entries.length !== mapping.size) {
    add('FINAL_MAP_INVALID', `参考文献条目数（${entries.length}）与 citations 映射数（${mapping.size}）不一致`);
  }
  return { count: citations.length };
}

/**
 * Validate a final-map (engine-generated or agent-written).
 *
 * @param {object} args
 * @param {object} args.finalMap
 * @param {string} args.adapter
 * @param {{file?:string, sha256?:string}} [args.candidate] actual candidate file + hash
 * @param {string} args.sidecarText 50_final/deliverable.txt content (or md/html candidate text)
 * @param {string[]|object[]} [args.keyClaims] key claim ids (or {claimId}); derived from traceability/claims if omitted
 * @param {string[]} [args.acceptanceIds] expected A# ids; derived from traceability if omitted
 * @param {object} [args.traceability] final traceability matrix (50_final/traceability.json)
 * @param {object[]} [args.claims] claims (for deriving key claims)
 * @param {'engine'|'agent'} [args.expectedWriter]
 * @param {'references'|'none'} [args.citationPolicy]
 * @param {string[]|object[]} [args.headings] extra known heading texts (html sidecar / extraction blocks)
 * @param {string} [args.runId]
 */
export function validateFinalMap({
  finalMap,
  adapter,
  candidate,
  sidecarText,
  keyClaims,
  acceptanceIds,
  traceability,
  claims,
  expectedWriter,
  citationPolicy = 'references',
  headings,
  runId,
} = {}) {
  const failures = [];
  const add = (code, detail, extra = {}) => failures.push({ code, detail, ...extra });
  const scope = { adapter: adapter ?? null, writer: null, claims: 0, keyClaims: 0, acceptance: 0, citations: 0 };
  if (!adapter || !RENDER_ADAPTERS.includes(adapter)) {
    add('FINAL_MAP_INVALID', `未知的 render adapter：${JSON.stringify(adapter)}`);
    return { ok: false, scope, failures };
  }
  if (!isPlainObject(finalMap)) {
    add('FINAL_MAP_INVALID', 'final-map 必须是 JSON 对象');
    return { ok: false, scope, failures };
  }
  const writerExpected = expectedWriter ?? (BUILTIN_ADAPTERS.has(adapter) ? 'engine' : 'agent');
  scope.writer = finalMap.writer ?? null;
  if (finalMap.schemaVersion !== 2) add('FINAL_MAP_INVALID', 'final-map.schemaVersion 必须为 2');
  if (finalMap.kind !== FINAL_MAP_KIND) add('FINAL_MAP_INVALID', `final-map.kind 必须为 ${FINAL_MAP_KIND}`);
  if (finalMap.adapter !== adapter) add('FINAL_MAP_INVALID', `final-map.adapter=${JSON.stringify(finalMap.adapter)} 与预期 ${adapter} 不一致`);
  if (finalMap.writer !== writerExpected) {
    add('FINAL_MAP_INVALID', `final-map.writer 必须为 ${writerExpected}（adapter=${adapter}），实际 ${JSON.stringify(finalMap.writer)}`);
  }
  if (runId !== undefined && finalMap.runId !== runId) {
    add('FINAL_MAP_INVALID', `final-map.runId=${JSON.stringify(finalMap.runId)} 与运行 ${runId} 不一致`);
  }
  // Candidate binding.
  const cand = finalMap.candidate;
  if (!isPlainObject(cand) || typeof cand.file !== 'string' || cand.file === '' || typeof cand.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(cand.sha256)) {
    add('FINAL_MAP_INVALID', 'final-map.candidate 必须包含 {file, sha256(64 位小写十六进制)}');
  } else {
    if (candidate?.file !== undefined && cand.file !== candidate.file) {
      add('FINAL_MAP_INVALID', `final-map.candidate.file=${cand.file} 与实际候选 ${candidate.file} 不一致`);
    }
    if (candidate?.sha256 !== undefined && cand.sha256 !== candidate.sha256) {
      add('FINAL_MAP_INVALID', `final-map.candidate.sha256 与实际候选哈希不一致（${cand.sha256} != ${candidate.sha256}）`);
    }
  }
  const sidecarNorm = normalizeForMatch(sidecarText ?? '');
  const existingSections = collectExistingSections(sidecarText ?? '', { headings, traceability });
  const { acceptanceLocations, claimLocations } = traceSectionConstraints(traceability);

  // Key claims.
  let expectedKeys;
  if (keyClaims !== undefined) expectedKeys = keyClaimIds(keyClaims);
  else if (traceability !== undefined || claims !== undefined) expectedKeys = deriveKeyClaims({ claims, traceability });
  else expectedKeys = null;
  scope.keyClaims = expectedKeys ? expectedKeys.length : 0;

  // Claims.
  const claimsList = finalMap.claims;
  const claimById = new Map();
  if (claimsList !== undefined && !Array.isArray(claimsList)) add('FINAL_MAP_INVALID', 'final-map.claims 必须是数组');
  const claimEntries = Array.isArray(claimsList) ? claimsList : [];
  for (const entry of claimEntries) {
    if (!isPlainObject(entry) || typeof entry.claimId !== 'string' || !/^C\d{3,}$/.test(entry.claimId)) {
      add('FINAL_MAP_INVALID', `final-map.claims 条目非法：${JSON.stringify(entry)}`);
      continue;
    }
    if (claimById.has(entry.claimId)) {
      add('KEY_CLAIM_LOCATION_MISSING', `关键结论 ${entry.claimId} 在 final-map.claims 中出现多次（每个恰一条）`);
      continue;
    }
    claimById.set(entry.claimId, entry);
    const section = entry.section;
    const loc = entry.location;
    if (typeof section !== 'string' || normalizeSection(section) === '') {
      add('KEY_CLAIM_LOCATION_MISSING', `关键结论 ${entry.claimId} 缺少非空 section`);
    }
    if (!isPlainObject(loc)) {
      add('KEY_CLAIM_LOCATION_MISSING', `关键结论 ${entry.claimId} 缺少 location 对象`);
      continue;
    }
    if (loc.section !== undefined && normalizeSection(loc.section) !== normalizeSection(section)) {
      add('FINAL_MAP_INVALID', `关键结论 ${entry.claimId} 的 location.section 与 section 不一致`);
    }
    if (typeof loc.kind !== 'string' || loc.kind.trim() === '') {
      add('FINAL_MAP_INVALID', `关键结论 ${entry.claimId} 的 location.kind 必须是非空字符串`);
    }
    if (loc.paragraphIndex !== undefined && (!Number.isInteger(loc.paragraphIndex) || loc.paragraphIndex < 1)) {
      add('FINAL_MAP_INVALID', `关键结论 ${entry.claimId} 的 location.paragraphIndex 必须是正整数`);
    }
    if (loc.paragraphSha256 !== undefined && !/^[0-9a-f]{64}$/.test(String(loc.paragraphSha256))) {
      add('FINAL_MAP_INVALID', `关键结论 ${entry.claimId} 的 location.paragraphSha256 非法`);
    }
    const excerptNorm = normalizeForMatch(loc.excerpt);
    if (typeof loc.excerpt !== 'string' || excerptNorm === '') {
      add('KEY_CLAIM_LOCATION_MISSING', `关键结论 ${entry.claimId} 缺少 excerpt`);
    } else {
      if (excerptNorm.length < MIN_CLAIM_EXCERPT_CHARS) {
        add('KEY_CLAIM_LOCATION_MISSING', `关键结论 ${entry.claimId} 的 excerpt 归一化后仅 ${excerptNorm.length} 字符（要求 >= ${MIN_CLAIM_EXCERPT_CHARS}）`);
      }
      if (!sidecarNorm.includes(excerptNorm)) {
        add('KEY_CLAIM_LOCATION_MISSING', `关键结论 ${entry.claimId} 的 excerpt 在候选侧车中无法定位`);
      }
    }
    if (typeof section === 'string' && normalizeSection(section) !== '' && !existingSections.has(normalizeSection(section))) {
      add('KEY_CLAIM_LOCATION_MISSING', `关键结论 ${entry.claimId} 的 section「${section}」不是侧车/最终追踪中存在的标题`);
    }
    const allowed = claimLocations.get(entry.claimId);
    if (allowed && allowed.size > 0 && typeof section === 'string') {
      const norm = normalizeSection(section);
      const locs = normLocSet(allowed);
      const ok = locs.has(norm);
      if (!ok) {
        // A claim referenced by several rows may match any one of them.
        add('FINAL_MAP_INVALID', `关键结论 ${entry.claimId} 的 section「${section}」与最终追踪矩阵 final.location 不一致`);
      }
    }
  }
  scope.claims = claimById.size;
  if (expectedKeys !== null) {
    for (const id of expectedKeys) {
      if (!claimById.has(id)) add('KEY_CLAIM_LOCATION_MISSING', `关键结论 ${id} 缺少 final-map.claims 条目`);
    }
  }

  // Acceptance coverage.
  let expectedAcceptance;
  if (acceptanceIds !== undefined) expectedAcceptance = acceptanceIds.map(String);
  else if (traceability !== undefined) expectedAcceptance = deriveAcceptanceIds(traceability);
  else expectedAcceptance = null;
  const accList = finalMap.acceptance;
  const accById = new Map();
  if (accList !== undefined && !Array.isArray(accList)) add('FINAL_MAP_INVALID', 'final-map.acceptance 必须是数组');
  const accEntries = Array.isArray(accList) ? accList : [];
  for (const entry of accEntries) {
    if (!isPlainObject(entry) || typeof entry.id !== 'string' || entry.id.trim() === '') {
      add('FINAL_MAP_INVALID', `final-map.acceptance 条目非法：${JSON.stringify(entry)}`);
      continue;
    }
    if (accById.has(entry.id)) {
      add('FINAL_MAP_INVALID', `acceptance ${entry.id} 在 final-map.acceptance 中出现多次`);
      continue;
    }
    accById.set(entry.id, entry);
    const section = entry.section;
    if (typeof section !== 'string' || normalizeSection(section) === '') {
      add('FINAL_MAP_INVALID', `acceptance ${entry.id} 缺少非空 section`);
    }
    const loc = entry.location;
    if (!isPlainObject(loc)) {
      add('FINAL_MAP_INVALID', `acceptance ${entry.id} 缺少 location 对象`);
      continue;
    }
    const excerptNorm = normalizeForMatch(loc.excerpt);
    if (typeof loc.excerpt !== 'string' || excerptNorm === '') {
      add('FINAL_MAP_INVALID', `acceptance ${entry.id} 缺少非空 excerpt`);
    } else if (!sidecarNorm.includes(excerptNorm)) {
      add('FINAL_MAP_INVALID', `acceptance ${entry.id} 的 excerpt 在候选侧车中无法定位`);
    }
    if (typeof section === 'string' && normalizeSection(section) !== '' && !existingSections.has(normalizeSection(section))) {
      add('FINAL_MAP_INVALID', `acceptance ${entry.id} 的 section「${section}」不是侧车/最终追踪中存在的标题`);
    }
    const allowed = acceptanceLocations.get(entry.id);
    if (allowed && allowed.size > 0 && typeof section === 'string') {
      const locs = normLocSet(allowed);
      if (!locs.has(normalizeSection(section))) {
        add('FINAL_MAP_INVALID', `acceptance ${entry.id} 的 section「${section}」与最终追踪矩阵 final.location 不一致`);
      }
    }
  }
  scope.acceptance = accById.size;
  if (expectedAcceptance !== null) {
    const expectedSet = new Set(expectedAcceptance);
    for (const id of expectedSet) {
      if (!accById.has(id)) add('FINAL_MAP_INVALID', `acceptance ${id} 未在 final-map.acceptance 中覆盖`);
    }
    for (const id of accById.keys()) {
      if (!expectedSet.has(id)) add('FINAL_MAP_INVALID', `final-map.acceptance 中的 ${id} 不是最终追踪矩阵声明的验收标准`);
    }
  }

  // Citations.
  const { count: citationCount } = validateCitations({ finalMap, sidecarText: sidecarText ?? '', citationPolicy, failures });
  scope.citations = citationCount;

  return { ok: failures.length === 0, scope, failures };
}

/** Throw a MaterialsError with the first failure code when invalid. */
export function assertFinalMapValid(args) {
  const res = validateFinalMap(args);
  if (!res.ok) {
    const first = res.failures[0] ?? { code: 'FINAL_MAP_INVALID', detail: 'final-map 校验失败' };
    throw renderError(first.code ?? 'FINAL_MAP_INVALID', `final-map 校验失败：${first.detail}（共 ${res.failures.length} 项）`, {
      failures: res.failures,
    });
  }
  return res;
}

function locateClaimParagraph(paragraphsNorm, claim, adapter) {
  const searchNorm = normalizeForMatch(adapter === 'builtin-html' ? stripBlockMarkdown(claim.paragraphText) : claim.paragraphText);
  if (searchNorm === '') return { index: -1, paragraph: '', searchNorm };
  for (let i = 0; i < paragraphsNorm.length; i += 1) {
    const p = paragraphsNorm[i];
    if (p.includes(searchNorm)) return { index: i, paragraph: p, searchNorm };
  }
  // Table cells: fall back to a pipe-stripped comparison (best effort).
  if (claim.paragraphText.includes('|')) {
    const loose = normalizeForMatch(stripBlockMarkdown(claim.paragraphText).replace(/\|/g, ' '));
    for (let i = 0; i < paragraphsNorm.length; i += 1) {
      const p = paragraphsNorm[i].replace(/\|/g, ' ');
      if (p.includes(loose)) return { index: i, paragraph: paragraphsNorm[i], searchNorm: loose };
    }
  }
  return { index: -1, paragraph: '', searchNorm };
}

/**
 * Deterministically build the ENGINE-written final-map for builtin-md/html
 * (spec §9.7.2). Throws KEY_CLAIM_LOCATION_MISSING when a claim paragraph
 * cannot be located or is too short (< 16 normalized chars) to yield a valid
 * excerpt.
 *
 * @param {{adapter:'builtin-md'|'builtin-html', runId?:string, candidateFile:string, candidateSha256:string, candidateText?:string, sidecarText:string, claims:Array<{claimId:string,section:string|null,paragraphText:string}>, citations?:Array, traceability?:object, acceptanceExcerpts?:Record<string,string>, headings?:Array}} args
 */
export function buildEngineFinalMap({
  adapter,
  runId,
  candidateFile,
  candidateSha256,
  candidateText,
  sidecarText,
  claims = [],
  citations = [],
  traceability,
  acceptanceExcerpts = {},
  headings,
} = {}) {
  if (adapter !== 'builtin-md' && adapter !== 'builtin-html') {
    throw renderError(RENDER_ERROR_CODES.INVALID_ARGUMENT, `buildEngineFinalMap 仅用于 builtin-md/builtin-html，实际 ${adapter}`, { adapter });
  }
  const locateText = adapter === 'builtin-html' ? sidecarText ?? candidateText ?? '' : candidateText ?? sidecarText ?? '';
  const paragraphs = splitParagraphs(locateText);
  const paragraphsNorm = paragraphs.map((p) => normalizeForMatch(p));
  const sectionHeadings = extractMarkdownHeadings(adapter === 'builtin-html' ? sidecarText ?? '' : locateText);
  const kind = adapter === 'builtin-md' ? 'md' : 'html';
  const seen = new Set();
  const claimEntries = [];
  for (const claim of claims) {
    if (!claim || !claim.claimId || seen.has(claim.claimId)) continue;
    seen.add(claim.claimId);
    const found = locateClaimParagraph(paragraphsNorm, claim, adapter);
    if (found.index < 0) {
      throw renderError(
        RENDER_ERROR_CODES.KEY_CLAIM_LOCATION_MISSING,
        `关键结论 ${claim.claimId} 的段落无法在候选文本中定位（KEY_CLAIM_LOCATION_MISSING）`,
        { claimId: claim.claimId, paragraphText: String(claim.paragraphText ?? '').slice(0, 120) },
      );
    }
    const candidateParagraphNorm = paragraphsNorm[found.index];
    if (candidateParagraphNorm.length < MIN_CLAIM_EXCERPT_CHARS) {
      throw renderError(
        RENDER_ERROR_CODES.KEY_CLAIM_LOCATION_MISSING,
        `关键结论 ${claim.claimId} 所在段落归一化后仅 ${candidateParagraphNorm.length} 字符，不足 ${MIN_CLAIM_EXCERPT_CHARS} 字符，无法生成合法 excerpt`,
        { claimId: claim.claimId },
      );
    }
    let section = claim.section;
    if (section === null || section === undefined || normalizeSection(section) === '') {
      // Derive from a candidate heading preceding the paragraph if possible.
      let derived = null;
      for (const h of sectionHeadings) {
        if (h.line <= (paragraphs.slice(0, found.index).join('\n\n').split('\n').length || 0) + 1) derived = h.raw;
      }
      section = derived;
    }
    const excerpt = candidateParagraphNorm.slice(0, 120);
    claimEntries.push({
      claimId: claim.claimId,
      section,
      location: {
        kind,
        section,
        paragraphIndex: found.index + 1,
        paragraphSha256: sha256Hex(candidateParagraphNorm),
        excerpt,
      },
    });
  }

  // Acceptance entries from the final traceability matrix.
  const acceptance = [];
  const accIds = traceability ? deriveAcceptanceIds(traceability) : [];
  const rowById = new Map();
  for (const row of traceability?.rows ?? []) if (row && row.id) rowById.set(String(row.id), row);
  for (const id of accIds) {
    const row = rowById.get(id);
    const loc = traceFinalLocation(row) ?? (typeof row?.location === 'string' ? row.location : '');
    const section = typeof loc === 'string' ? loc : '';
    let excerpt = acceptanceExcerpts?.[id] ?? row?.final?.excerpt ?? row?.excerpt ?? '';
    if (excerpt === '') {
      const normSection = normalizeSection(section);
      const idx = paragraphsNorm.findIndex((p) => normalizeSection(p) === normSection && normSection !== '');
      if (idx >= 0 && idx + 1 < paragraphsNorm.length) excerpt = paragraphsNorm[idx + 1].slice(0, 120);
      else if (idx >= 0) excerpt = paragraphsNorm[idx].slice(0, 120);
      else excerpt = normalizeForMatch(section).slice(0, 120);
    } else {
      excerpt = normalizeForMatch(excerpt);
    }
    acceptance.push({ id, section, location: { kind, section, excerpt } });
  }

  const normalizedCitations = (citations ?? []).map((c) => {
    const out = { n: c.n };
    if (c.source !== undefined) out.source = c.source;
    if (c.anchor !== undefined) out.anchor = c.anchor;
    if (c.count !== undefined) out.count = c.count;
    if (c.url !== undefined) out.url = c.url;
    if (c.accessedAt !== undefined) out.accessedAt = c.accessedAt;
    if (c.title !== undefined) out.title = c.title;
    if (c.external === true) out.external = true;
    if (c.extra === true) out.extra = true;
    return out;
  });

  return {
    schemaVersion: 2,
    kind: FINAL_MAP_KIND,
    runId: runId ?? null,
    writer: 'engine',
    adapter,
    candidate: { file: candidateFile, sha256: candidateSha256 },
    claims: claimEntries,
    acceptance,
    citations: normalizedCitations,
  };
}

export { traceFinalLocation, collectExistingSections };
