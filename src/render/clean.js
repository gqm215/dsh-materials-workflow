/**
 * Final-deliverable clean scanner + citation policy checks (PR-09, spec
 * §9.7.1–§9.7.3, §6.4.1 `clean-deliverable` / `citation-policy`).
 *
 * Deterministic, syntax-based rules only: ordinary words such as
 * 「失败」「存疑」「单源」「示例」 are never flagged; only marker/status/label
 * syntax forms from §9.7.3 are forbidden. Scanned objects:
 *   md      = candidate text
 *   html    = visible text + raw HTML resources/attributes
 *   docx    = built-in unzip extraction (body + tables + headers/footers/
 *             footnotes/endnotes/comments)
 *   pptx    = built-in extraction (all a:t text + notes + tables)
 *   pdf     = sidecar text; faithful-reconstruct additionally scans .tex
 *   tex     = tex source (no comment exception: markers in comments still hit)
 */

import { extractDocx, extractPptx } from '../extract/index.js';
import { sha256Hex } from '../extract/util.js';
import { RENDER_ERROR_CODES, renderError } from './codes.js';
import { htmlVisibleText } from './html.js';
import { extractInTextCitations, parseReferences } from './citation.js';

export const CLEAN_RULES = Object.freeze({
  INTERNAL_MARKER: 'INTERNAL_MARKER',
  LEGACY_ANCHOR: 'LEGACY_ANCHOR',
  CLAIMS_FILE: 'CLAIMS_FILE',
  MATERIALS_TOOL: 'MATERIALS_TOOL',
  STATUS_BRACKET: 'STATUS_BRACKET',
  STATUS_PAREN: 'STATUS_PAREN',
  STATUS_FIELD: 'STATUS_FIELD',
  LABEL_TAG: 'LABEL_TAG',
  CLAIM_ID: 'CLAIM_ID',
  CHECK_TAG: 'CHECK_TAG',
  SOURCE_ANCHOR: 'SOURCE_ANCHOR',
  SOURCE_ANCHOR_BARE: 'SOURCE_ANCHOR_BARE',
  CITATION_INLINE: 'CITATION_INLINE',
  REFERENCES_HEADING: 'REFERENCES_HEADING',
  SOURCE_FILENAME_LIST: 'SOURCE_FILENAME_LIST',
  EXTERNAL_URL: 'EXTERNAL_URL',
  CITATION_UNMAPPED: 'CITATION_UNMAPPED',
  CITATION_UNUSED: 'CITATION_UNUSED',
  CITATION_MAPPING_DUPLICATE: 'CITATION_MAPPING_DUPLICATE',
  REFERENCE_MISSING: 'REFERENCE_MISSING',
  REFERENCE_EXTRA: 'REFERENCE_EXTRA',
  REFERENCE_DUPLICATE: 'REFERENCE_DUPLICATE',
  REFERENCE_COUNT_MISMATCH: 'REFERENCE_COUNT_MISMATCH',
  EXTERNAL_ACCESSED_AT_MISSING: 'EXTERNAL_ACCESSED_AT_MISSING',
  EXTERNAL_REF_URL_MISSING: 'EXTERNAL_REF_URL_MISSING',
});

/** Forbidden syntax patterns (§9.7.3), applied to every deliverable. */
export const FORBIDDEN_PATTERNS = Object.freeze([
  { id: CLEAN_RULES.INTERNAL_MARKER, re: /\[\[mw:[^\]]+\]\]/g },
  { id: CLEAN_RULES.LEGACY_ANCHOR, re: /\[S\d{3,}\s*·[^\]]*\]/g },
  { id: CLEAN_RULES.CLAIMS_FILE, re: /claims?\.jsonl/gi },
  // §9.7.3 writes `material[s_]`; actual tool names are `materials_start` etc.,
  // so both `material_*` and `materials_*` are matched (spec regex typo).
  { id: CLEAN_RULES.MATERIALS_TOOL, re: /materials?_(?:start|submit|approve|status|revise|resume|task|ledger|verify)/gi },
  { id: CLEAN_RULES.STATUS_BRACKET, re: /【(?:提取失败|质量不足|提取存疑|单源|存疑|未核实)】/g },
  { id: CLEAN_RULES.STATUS_PAREN, re: /[（(](?:提取失败|质量不足|提取存疑|单源|未核实)[)）]/g },
  { id: CLEAN_RULES.STATUS_FIELD, re: /(?:来源等级|置信度|覆盖状态|提取状态)\s*[:：]/g },
  { id: CLEAN_RULES.LABEL_TAG, re: /标签\s*[:：]?\s*(?:原文事实|跨源归纳|模型推断|外部补充)/g },
  { id: CLEAN_RULES.CLAIM_ID, re: /claim\s*[#:：]?\s*C\d{3,}/gi },
  { id: CLEAN_RULES.CHECK_TAG, re: /\[(?:待核实|未核实|存疑|单源)\]/g },
  { id: CLEAN_RULES.SOURCE_ANCHOR, re: /\[S\d{3,}\]/g },
  { id: CLEAN_RULES.SOURCE_ANCHOR_BARE, re: /(?<![A-Za-z0-9_])S\d{3,}(?![A-Za-z0-9_])/g },
]);

/** Rules also applied to raw HTML (attributes/comments may hide markers). */
const RAW_RULES = new Set([
  CLEAN_RULES.INTERNAL_MARKER,
  CLEAN_RULES.LEGACY_ANCHOR,
  CLEAN_RULES.CLAIMS_FILE,
  CLEAN_RULES.MATERIALS_TOOL,
  CLEAN_RULES.STATUS_BRACKET,
  CLEAN_RULES.STATUS_PAREN,
  CLEAN_RULES.STATUS_FIELD,
  CLEAN_RULES.LABEL_TAG,
  CLEAN_RULES.CLAIM_ID,
  CLEAN_RULES.CHECK_TAG,
  CLEAN_RULES.SOURCE_ANCHOR,
  CLEAN_RULES.SOURCE_ANCHOR_BARE,
]);

const URL_RE = /https?:\/\/[^\s<>"'`）)\]】]+/gi;
const REF_HEADING_MD_RE = /^#{1,6}\s*(参考文献|参考来源)\s*$/;
const REF_HEADING_PLAIN = new Set(['参考文献', '参考来源']);

function lineOf(text, index) {
  return text.slice(0, Math.max(0, index)).split('\n').length;
}

function makeHit(rule, where, sample) {
  return { rule, where, sample: String(sample ?? '').replace(/\s+/g, ' ').trim().slice(0, 100) };
}

function matchAll(text, re, rule, whereFor, hits, whereOverride) {
  re.lastIndex = 0;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m[0] === '') {
      re.lastIndex += 1;
      continue;
    }
    hits.push(makeHit(rule, whereOverride ?? whereFor(m.index), m[0]));
  }
}

function findRefsHeadingLine(text, lines) {
  const parsed = parseReferences(text);
  if (parsed.found) {
    const headingLine = parsed.headingLine;
    const idx = lines.findIndex((l) => l.trim() === headingLine);
    return { found: true, index: idx, parsed, lines };
  }
  return { found: false, parsed, lines };
}

function manifestBasenames(manifest) {
  const out = [];
  const list = Array.isArray(manifest) ? manifest : Array.isArray(manifest?.sources) ? manifest.sources : [];
  for (const m of list) {
    if (!m) continue;
    const p = typeof m === 'string' ? m : m.path ?? m.file ?? '';
    const base = String(p).replace(/\\/g, '/').split('/').filter(Boolean).pop();
    if (base && base.length >= 3 && !out.includes(base)) out.push(base);
  }
  return out;
}

/**
 * Citation structure checks shared by `clean-deliverable` and
 * `citation-policy`. Returns `{hits, citations, references, dangling}`.
 */
export function runCitationChecks({ text = '', policy = 'references', externalLinks = 'forbid', finalMap, manifest } = {}) {
  const hits = [];
  const src = String(text ?? '');
  const lines = src.split('\n');
  if (policy !== 'references' && policy !== 'none') {
    throw renderError(RENDER_ERROR_CODES.INVALID_ARGUMENT, `citationPolicy 非法：${JSON.stringify(policy)}`);
  }
  if (externalLinks !== 'forbid' && externalLinks !== 'allow') {
    throw renderError(RENDER_ERROR_CODES.INVALID_ARGUMENT, `externalLinks 非法：${JSON.stringify(externalLinks)}`);
  }
  const refs = parseReferences(src);
  if (policy === 'none') {
    // Inline [n] citations.
    const re = /\[\d{1,3}\]/g;
    let m;
    while ((m = re.exec(src)) !== null) {
      hits.push(makeHit(CLEAN_RULES.CITATION_INLINE, `line:${lineOf(src, m.index)}`, m[0]));
    }
    // References / reference-source headings.
    for (let i = 0; i < lines.length; i += 1) {
      const t = lines[i].trim();
      if (REF_HEADING_MD_RE.test(t) || REF_HEADING_PLAIN.has(t)) {
        hits.push(makeHit(CLEAN_RULES.REFERENCES_HEADING, `line:${i + 1}`, t));
      }
    }
    // Source file names in citation context (reference list / source lists).
    const bases = manifestBasenames(manifest);
    if (bases.length > 0) {
      const refStart = refs.found ? refs.start : -1;
      const refEnd = refs.found ? refs.end : -1;
      let offset = 0;
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        const inRefs = refs.found && offset >= refStart && offset < refEnd;
        const foundHere = bases.filter((b) => line.includes(b));
        const contextLine =
          inRefs ||
          /(?:来源|参考|出处|资料|引用)\s*[:：]/.test(line) ||
          /^\s*\[\d+\]/.test(line) ||
          foundHere.length >= 2;
        if (foundHere.length > 0 && contextLine) {
          for (const b of foundHere) hits.push(makeHit(CLEAN_RULES.SOURCE_FILENAME_LIST, `line:${i + 1}`, line.trim()));
        }
        offset += line.length + 1;
      }
    }
    // External URLs.
    if (externalLinks === 'forbid') {
      const reUrl = new RegExp(URL_RE.source, 'gi');
      let u;
      while ((u = reUrl.exec(src)) !== null) hits.push(makeHit(CLEAN_RULES.EXTERNAL_URL, `line:${lineOf(src, u.index)}`, u[0]));
    }
    return { hits, citations: extractInTextCitations(src).length, references: refs.entries.length, dangling: [] };
  }

  // references policy.
  const mappingList = Array.isArray(finalMap?.citations) ? finalMap.citations : [];
  const mapping = new Map();
  for (const c of mappingList) {
    if (!c || !Number.isInteger(c.n)) continue;
    if (mapping.has(c.n)) {
      hits.push(makeHit(CLEAN_RULES.CITATION_MAPPING_DUPLICATE, 'final-map', `[${c.n}]`));
      continue;
    }
    mapping.set(c.n, c);
  }
  const inText = extractInTextCitations(src);
  const inTextNs = new Set(inText.map((c) => c.n));
  const dangling = [];
  for (const c of inText) {
    if (!mapping.has(c.n)) {
      dangling.push(c.n);
      hits.push(makeHit(CLEAN_RULES.CITATION_UNMAPPED, `line:${c.line}`, `[${c.n}]`));
    }
  }
  for (const [n, c] of mapping) {
    // Extra manual entries preserved from an existing references section, and
    // external-supplement bibliography entries, are mapped 1:1 with reference
    // entries but have no in-text marker by design.
    const listedOnly = c.extra === true || c.external === true || c.source === 'external';
    if (!inTextNs.has(n) && !listedOnly) hits.push(makeHit(CLEAN_RULES.CITATION_UNUSED, 'final-map', `[${n}]`));
  }
  const entryByN = new Map();
  for (const e of refs.entries) {
    if (entryByN.has(e.n)) hits.push(makeHit(CLEAN_RULES.REFERENCE_DUPLICATE, `line:${e.line}`, `[${e.n}]`));
    entryByN.set(e.n, e);
  }
  for (const [n, c] of mapping) {
    const entry = entryByN.get(n);
    if (!entry) {
      hits.push(makeHit(CLEAN_RULES.REFERENCE_MISSING, 'refs', `[${n}]`));
      continue;
    }
    const url = typeof c.url === 'string' ? c.url : c.external === true ? c.url : null;
    if (url !== null && url !== undefined) {
      if (!/^https?:\/\//i.test(String(url))) {
        hits.push(makeHit(CLEAN_RULES.EXTERNAL_REF_URL_MISSING, 'refs', `[${n}]`));
      } else if (!entry.text.includes(String(url))) {
        hits.push(makeHit(CLEAN_RULES.EXTERNAL_REF_URL_MISSING, `line:${entry.line}`, `[${n}]`));
      }
      if (typeof c.accessedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(c.accessedAt)) {
        hits.push(makeHit(CLEAN_RULES.EXTERNAL_ACCESSED_AT_MISSING, 'final-map', `[${n}]`));
      } else if (!entry.text.includes(c.accessedAt)) {
        hits.push(makeHit(CLEAN_RULES.EXTERNAL_ACCESSED_AT_MISSING, `line:${entry.line}`, `[${n}]`));
      }
    }
  }
  for (const e of refs.entries) {
    if (!mapping.has(e.n)) hits.push(makeHit(CLEAN_RULES.REFERENCE_EXTRA, `line:${e.line}`, `[${e.n}]`));
  }
  if (refs.entries.length !== mapping.size) {
    hits.push(makeHit(CLEAN_RULES.REFERENCE_COUNT_MISMATCH, 'refs', `entries=${refs.entries.length}, mappings=${mapping.size}`));
  }
  // externalLinks: forbid body URLs (references entries with external URLs are
  // allowed only when mapped with accessedAt — checked above).
  if (externalLinks === 'forbid') {
    const body = refs.body;
    const reUrl = new RegExp(URL_RE.source, 'gi');
    let u;
    while ((u = reUrl.exec(body)) !== null) hits.push(makeHit(CLEAN_RULES.EXTERNAL_URL, `line:${lineOf(body, u.index)}`, u[0]));
  }
  return { hits, citations: inText.length, references: refs.entries.length, dangling: [...new Set(dangling)].sort((a, b) => a - b) };
}

/**
 * Scan text for clean violations.
 *
 * @param {{text:string, raw?:string, scanned?:string, policy?:'references'|'none', externalLinks?:'forbid'|'allow', manifest?:Array, finalMap?:object, sidecarSource?:string, artifactSha256?:string}} args
 */
export function scanClean({
  text = '',
  raw,
  scanned = 'md',
  policy = 'references',
  externalLinks = 'forbid',
  manifest,
  finalMap,
  sidecarSource = 'candidate-text',
  artifactSha256,
} = {}) {
  const src = String(text ?? '');
  const hits = [];
  const rules = [];
  const addRule = (id) => {
    if (!rules.includes(id)) rules.push(id);
  };
  const failures = [];
  if (src.trim() === '') {
    return {
      ok: false,
      hits: [],
      failures: [
        {
          code: 'CLEAN_SCAN_EMPTY',
          rule: 'CLEAN_SCAN_EMPTY',
          detail: `扫描对象（${scanned}）文本为空：无法验证成稿是否干净`,
        },
      ],
      scope: {
        scanned,
        chars: src.length,
        sidecarSource,
        ...(artifactSha256 ? { artifactSha256 } : {}),
        rules: [],
        hits: [],
        policy,
        externalLinks,
        empty: true,
      },
    };
  }
  // Generic forbidden syntax across the scanning text.
  for (const p of FORBIDDEN_PATTERNS) {
    addRule(p.id);
    matchAll(src, new RegExp(p.re.source, p.re.flags), p.id, (idx) => `line:${lineOf(src, idx)}`, hits);
  }
  // Raw HTML resources/attributes: markers may hide in alt/title/comments.
  if (typeof raw === 'string' && raw.length > 0) {
    const seen = new Set(hits.map((h) => `${h.rule}|${h.sample}`));
    for (const p of FORBIDDEN_PATTERNS) {
      if (!RAW_RULES.has(p.id)) continue;
      const re = new RegExp(p.re.source, p.re.flags.includes('g') ? p.re.flags : `${p.re.flags}g`);
      let m;
      while ((m = re.exec(raw)) !== null) {
        if (m[0] === '') {
          re.lastIndex += 1;
          continue;
        }
        const key = `${p.id}|${String(m[0]).replace(/\s+/g, ' ').trim().slice(0, 100)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        hits.push(makeHit(p.id, 'raw', m[0]));
      }
    }
    if (externalLinks === 'forbid') {
      // Quoted OR unquoted attribute forms (`href="https://…"` AND
      // `href=https://…`), so a raw HTML link cannot bypass EXTERNAL_URL.
      const hrefRe = /href\s*=\s*(?:["']\s*(https?:\/\/[^"']+)["']|(https?:\/\/[^\s>]+))/gi;
      let hm;
      while ((hm = hrefRe.exec(raw)) !== null) hits.push(makeHit(CLEAN_RULES.EXTERNAL_URL, 'raw', hm[1] ?? hm[2]));
    }
  }
  // Citation/policy checks.
  addRule(CLEAN_RULES.CITATION_INLINE);
  addRule(CLEAN_RULES.REFERENCES_HEADING);
  addRule(CLEAN_RULES.EXTERNAL_URL);
  addRule(CLEAN_RULES.SOURCE_FILENAME_LIST);
  const citation = runCitationChecks({ text: src, policy, externalLinks, finalMap, manifest });
  for (const h of citation.hits) {
    addRule(h.rule);
    if (!hits.some((x) => x.rule === h.rule && x.where === h.where && x.sample === h.sample)) hits.push(h);
  }
  for (const h of hits) {
    failures.push({ code: 'CLEAN_VIOLATION', rule: h.rule, where: h.where, sample: h.sample, detail: `${h.rule} @ ${h.where}: ${h.sample}` });
  }
  const cleanRules = ['INTERNAL_MARKER', 'LEGACY_ANCHOR', 'CLAIMS_FILE', 'MATERIALS_TOOL', 'STATUS_BRACKET', 'STATUS_PAREN', 'STATUS_FIELD', 'LABEL_TAG', 'CLAIM_ID', 'CHECK_TAG', 'SOURCE_ANCHOR', 'SOURCE_ANCHOR_BARE'];
  return {
    ok: hits.length === 0,
    hits,
    failures,
    scope: {
      scanned,
      chars: src.length,
      sidecarSource,
      ...(artifactSha256 ? { artifactSha256 } : {}),
      rules: [...new Set([...cleanRules, ...rules])],
      hits,
      policy,
      externalLinks,
      citations: citation.citations,
      references: citation.references,
      dangling: citation.dangling,
    },
  };
}

function textFromBlocks(result) {
  return (result.blocks ?? []).map((b) => b.text ?? '').filter((t) => t !== '').join('\n\n');
}

function mergeCleanResults(base, extra, scannedLabel) {
  const hits = [...base.hits, ...extra.hits.map((h) => ({ ...h, where: `${scannedLabel}:${h.where}` }))];
  const failures = [...base.failures, ...extra.failures.map((f) => ({ ...f, where: f.where ? `${scannedLabel}:${f.where}` : scannedLabel }))];
  return {
    ok: base.ok && extra.ok,
    hits,
    failures,
    scope: {
      ...base.scope,
      hits,
      scannedSources: [base.scope.scanned, extra.scope.scanned],
      chars: (base.scope.chars ?? 0) + (extra.scope.chars ?? 0),
      rules: [...new Set([...(base.scope.rules ?? []), ...(extra.scope.rules ?? [])])],
    },
  };
}

/**
 * Full clean-deliverable check for a rendered artifact.
 *
 * @param {{format:'md'|'html'|'docx'|'pptx'|'pdf'|'tex', artifact?:string|Buffer, text?:string, sidecarText?:string, texSource?:string, policy?:'references'|'none', externalLinks?:'forbid'|'allow', manifest?:Array, finalMap?:object, sidecarSource?:string, artifactSha256?:string}} args
 */
export function cleanArtifact({
  format,
  artifact,
  text,
  sidecarText,
  texSource,
  policy = 'references',
  externalLinks = 'forbid',
  manifest,
  finalMap,
  sidecarSource,
  artifactSha256,
} = {}) {
  const baseOpts = { policy, externalLinks, manifest, finalMap };
  if (format === 'md') {
    const mdText = typeof artifact === 'string' ? artifact : text ?? '';
    return scanClean({ ...baseOpts, text: mdText, scanned: 'md', sidecarSource: sidecarSource ?? 'candidate-text', artifactSha256 });
  }
  if (format === 'html') {
    const html = typeof artifact === 'string' ? artifact : text ?? '';
    const visible = htmlVisibleText(html);
    return scanClean({
      ...baseOpts,
      text: visible,
      raw: html,
      scanned: 'html',
      sidecarSource: sidecarSource ?? 'candidate-text',
      artifactSha256: artifactSha256 ?? (html ? sha256Hex(html) : undefined),
    });
  }
  if (format === 'docx' || format === 'pptx') {
    const bytes = Buffer.isBuffer(artifact) ? artifact : Buffer.from(artifact ?? []);
    if (bytes.length === 0) {
      return {
        ok: false,
        hits: [],
        failures: [{ code: 'CLEAN_SCAN_EMPTY', rule: 'CLEAN_SCAN_EMPTY', detail: `候选 ${format} 为空，无法解包扫描` }],
        scope: { scanned: format === 'docx' ? 'docx-xml' : 'pptx-xml', chars: 0, sidecarSource: sidecarSource ?? 'candidate-text', rules: [], hits: [], policy, externalLinks },
      };
    }
    const res = format === 'docx' ? extractDocx(bytes) : extractPptx(bytes);
    const extracted = textFromBlocks(res);
    if (res.status === 'failed' || extracted.trim() === '') {
      return {
        ok: false,
        hits: [],
        failures: [
          {
            code: 'CLEAN_SCAN_EMPTY',
            rule: 'CLEAN_SCAN_EMPTY',
            detail: `候选 ${format} 无法解包/提取文本（${res.status}${res.issues?.[0] ? `：${res.issues[0].code} ${res.issues[0].detail ?? ''}` : ''}），clean 失败`,
          },
        ],
        scope: { scanned: format === 'docx' ? 'docx-xml' : 'pptx-xml', chars: 0, sidecarSource: sidecarSource ?? 'candidate-text', rules: [], hits: [], policy, externalLinks },
      };
    }
    return scanClean({
      ...baseOpts,
      text: extracted,
      scanned: format === 'docx' ? 'docx-xml' : 'pptx-xml',
      sidecarSource: sidecarSource ?? 'candidate-text',
      artifactSha256: artifactSha256 ?? sha256Hex(bytes),
    });
  }
  if (format === 'pdf') {
    const sidecar = sidecarText ?? (typeof artifact === 'string' ? artifact : '');
    const base = scanClean({ ...baseOpts, text: sidecar, scanned: 'pdf-sidecar', sidecarSource: sidecarSource ?? 'pdf-text', artifactSha256 });
    if (texSource !== undefined && texSource !== null && base.failures.every((f) => f.rule !== 'CLEAN_SCAN_EMPTY')) {
      // `.tex` is scanned for forbidden marker/status syntax and URL policy; the
      // references citation mapping belongs to the rendered sidecar, not to the
      // LaTeX source, so it is not re-applied to the tex source.
      const texRes = scanClean({
        ...baseOpts,
        finalMap: policy === 'none' ? finalMap : undefined,
        text: String(texSource),
        scanned: 'tex',
        sidecarSource: 'tex-source',
      });
      return mergeCleanResults(base, texRes, 'tex');
    }
    return base;
  }
  if (format === 'tex') {
    const tex = typeof artifact === 'string' ? artifact : text ?? '';
    return scanClean({ ...baseOpts, text: tex, scanned: 'tex', sidecarSource: sidecarSource ?? 'tex-source', artifactSha256 });
  }
  throw renderError(RENDER_ERROR_CODES.INVALID_ARGUMENT, `cleanArtifact 不支持的 format：${JSON.stringify(format)}`);
}

/** `citation-policy` gate: policy + in-text citations + reference list + dangling. */
export function validateCitationPolicy({ policy = 'references', sidecarText = '', finalMap, manifest, externalLinks = 'forbid' } = {}) {
  const src = String(sidecarText ?? '');
  if (src.trim() === '') {
    return {
      ok: false,
      scope: { policy, citations: 0, references: 0, dangling: [] },
      failures: [{ code: 'CLEAN_SCAN_EMPTY', detail: 'citation-policy：侧车文本为空，无法验证引用策略' }],
    };
  }
  const res = runCitationChecks({ text: src, policy, externalLinks, finalMap, manifest });
  // Source anchors (bracketed or bare) are citation residue in both policies;
  // runCitationChecks handles citation syntax, so add them here.
  for (const p of FORBIDDEN_PATTERNS) {
    if (p.id !== CLEAN_RULES.SOURCE_ANCHOR && p.id !== CLEAN_RULES.SOURCE_ANCHOR_BARE) continue;
    matchAll(src, new RegExp(p.re.source, p.re.flags), p.id, (idx) => `line:${lineOf(src, idx)}`, res.hits);
  }
  // citation-policy focuses on citation structure; external URL syntax belongs
  // to clean-deliverable. Keep only citation/reference/accessedAt rules here.
  const ownedRules = new Set([
    CLEAN_RULES.CITATION_INLINE,
    CLEAN_RULES.REFERENCES_HEADING,
    CLEAN_RULES.SOURCE_FILENAME_LIST,
    CLEAN_RULES.SOURCE_ANCHOR,
    CLEAN_RULES.SOURCE_ANCHOR_BARE,
    CLEAN_RULES.CITATION_UNMAPPED,
    CLEAN_RULES.CITATION_UNUSED,
    CLEAN_RULES.CITATION_MAPPING_DUPLICATE,
    CLEAN_RULES.REFERENCE_MISSING,
    CLEAN_RULES.REFERENCE_EXTRA,
    CLEAN_RULES.REFERENCE_DUPLICATE,
    CLEAN_RULES.REFERENCE_COUNT_MISMATCH,
    CLEAN_RULES.EXTERNAL_ACCESSED_AT_MISSING,
    CLEAN_RULES.EXTERNAL_REF_URL_MISSING,
  ]);
  const hits = res.hits.filter((h) => ownedRules.has(h.rule));
  return {
    ok: hits.length === 0,
    scope: { policy, citations: res.citations, references: res.references, dangling: res.dangling },
    hits,
    failures: hits.map((h) => ({ code: 'CLEAN_VIOLATION', rule: h.rule, where: h.where, sample: h.sample, detail: `${h.rule} @ ${h.where}: ${h.sample}` })),
  };
}

/** Convenience wrappers used by gates/tests. */
export function scanDocxCandidate(bytes, opts = {}) {
  return cleanArtifact({ ...opts, format: 'docx', artifact: bytes });
}
export function scanPptxCandidate(bytes, opts = {}) {
  return cleanArtifact({ ...opts, format: 'pptx', artifact: bytes });
}
export function scanHtmlArtifact(html, opts = {}) {
  return cleanArtifact({ ...opts, format: 'html', artifact: html });
}
export function scanMdArtifact(md, opts = {}) {
  return cleanArtifact({ ...opts, format: 'md', artifact: md });
}
export function scanTexCandidate({ texSource, sidecarText, ...opts } = {}) {
  return cleanArtifact({ ...opts, format: 'pdf', sidecarText, texSource });
}
