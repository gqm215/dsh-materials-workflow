/**
 * Draft marker conversion and reference parsing (PR-09, spec §6.3.1 / §9.7.2 /
 * §9.7.3).
 *
 * Draft markers (the only allowed internal marker syntax):
 *   [[mw:src/S001#slide.3]]  -> references: `[n]` + reference entry;
 *                               none: removed
 *   [[mw:claim/C001]]        -> always removed; the paragraph text is
 *                               recorded for final-map claim locations
 *
 * Old v0.1 markers such as `[S001 · p.3]` are not understood here; the
 * `internal-markers-valid` gate must reject them before rendering, and the
 * clean scanner rejects any that survive.
 */

import { RENDER_ERROR_CODES, renderError } from './codes.js';

const SRC_ID_RE = /^S\d{3,}$/;
const ANCHOR_RE = /^[A-Za-z0-9][A-Za-z0-9_.\-]*$/;
const CLAIM_ID_RE = /^C\d{3,}$/;
const MW_RE = /\[\[mw:([^\]]*)\]\]/g;
const TOKEN_CLAIM = '\u0001MWC';
const TOKEN_REMOVED = '\u0001MWR\u0001';

function normalizeSources(sources) {
  const map = new Map();
  if (!sources) return map;
  if (Array.isArray(sources)) {
    for (const s of sources) {
      if (!s) continue;
      const id = s.id ?? s.sourceId ?? s.source;
      if (id) map.set(String(id), s);
    }
  } else if (typeof sources === 'object') {
    for (const [id, s] of Object.entries(sources)) map.set(String(id), s);
  }
  return map;
}

function basenameOf(p) {
  const s = String(p ?? '').replace(/\\/g, '/');
  const seg = s.split('/').filter(Boolean);
  return seg.length ? seg[seg.length - 1] : '';
}

/** Human title for a source in the reference list: title, file name, or id. */
export function referenceTitle(sourceId, sources) {
  const map = normalizeSources(sources);
  const entry = map.get(String(sourceId));
  if (entry !== undefined && entry !== null) {
    if (typeof entry === 'string') return entry;
    if (typeof entry === 'object') {
      if (typeof entry.title === 'string' && entry.title.trim() !== '') return entry.title.trim();
      const file = entry.path ?? entry.file ?? entry.filename;
      const base = basenameOf(file);
      if (base !== '') return base;
    }
  }
  return String(sourceId);
}

/**
 * Clean up whitespace / orphan punctuation left by removed markers without
 * rewriting sentences (spec §9.7.3 "清理多余空格/孤立标点，不重写句子").
 */
export function cleanupRemovedMarkers(text) {
  let out = String(text ?? '');
  let prev;
  do {
    prev = out;
    out = out
      .replace(/[（(]\s*[)）]/g, '')
      .replace(/【\s*】/g, '')
      .replace(/\[\s*\]/g, '')
      .replace(/「\s*」/g, '')
      .replace(/《\s*》/g, '');
  } while (out !== prev);
  return out
    .split('\n')
    .map((line) =>
      line
        .replace(/[ \t]+([，。、；：！？）》」』】,.;:!?])/g, '$1')
        .replace(/([（(《「『【])[ \t]+/g, '$1')
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/[ \t]+$/g, ''),
    )
    .join('\n');
}

function validateMarkers(draft) {
  const rawCount = draft.split('[[mw:').length - 1;
  const matches = [];
  MW_RE.lastIndex = 0;
  let m;
  while ((m = MW_RE.exec(draft)) !== null) {
    const inner = m[1];
    const src = /^src\/(S\d{3,})#([A-Za-z0-9][A-Za-z0-9_.\-]*)$/.exec(inner);
    if (src) {
      matches.push({ kind: 'src', source: src[1], anchor: src[2], index: m.index, raw: m[0] });
      continue;
    }
    const claim = /^claim\/(C\d{3,})$/.exec(inner);
    if (claim) {
      matches.push({ kind: 'claim', claimId: claim[1], index: m.index, raw: m[0] });
      continue;
    }
    throw renderError(RENDER_ERROR_CODES.INVALID_MARKER, `无法识别的内部标记：${m[0]}（仅允许 [[mw:src/S### #anchor]] 与 [[mw:claim/C###]]）`, {
      marker: m[0],
      index: m.index,
    });
  }
  if (rawCount !== matches.length) {
    throw renderError(RENDER_ERROR_CODES.INVALID_MARKER, '草稿中存在未闭合或畸形的 [[mw:…]] 内部标记', { occurrences: rawCount, matched: matches.length });
  }
  return matches;
}

function headingOfLine(line) {
  const m = /^( {0,3}#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/.exec(line);
  if (!m) return null;
  return { raw: line.trim(), level: m[1].trim().length };
}

function sectionAtOffset(segment, offset, fallbackSection) {
  let section = fallbackSection;
  let pos = 0;
  for (const line of segment.split('\n')) {
    const lineStart = pos;
    if (lineStart > offset) break;
    const h = headingOfLine(line);
    if (h) section = h.raw;
    pos += line.length + 1;
  }
  return section;
}

function lastHeading(segment, fallback) {
  let section = fallback;
  for (const line of segment.split('\n')) {
    const h = headingOfLine(line);
    if (h) section = h.raw;
  }
  return section;
}

function findMarkdownRefsSection(text) {
  const lines = String(text ?? '').split('\n');
  const offsets = [];
  let acc = 0;
  for (const line of lines) {
    offsets.push(acc);
    acc += line.length + 1;
  }
  let found = -1;
  let level = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^(#{1,6})\s*(参考文献|参考来源)\s*$/.exec(lines[i]);
    if (m) {
      found = i;
      level = m[1].length;
      break;
    }
  }
  if (found < 0) return { found: false };
  let endLine = lines.length;
  for (let i = found + 1; i < lines.length; i += 1) {
    const m = /^(#{1,6})\s+\S/.exec(lines[i]);
    if (m && m[1].length <= level) {
      endLine = i;
      break;
    }
  }
  const entries = [];
  for (let i = found + 1; i < endLine; i += 1) {
    const line = lines[i];
    const m = /^\[(\d{1,4})\]\s+(.*)$/.exec(line);
    if (m) {
      entries.push({ n: Number.parseInt(m[1], 10), text: m[2].trim() });
    } else if (line.trim() !== '' && entries.length > 0) {
      entries[entries.length - 1].text += ` ${line.trim()}`;
    }
  }
  return {
    found: true,
    level,
    headingLine: lines[found].trim(),
    start: offsets[found],
    end: endLine < lines.length ? offsets[endLine] : text.length,
    endLine,
    entries,
  };
}

function buildExternalEntry({ n, url, accessedAt, title }) {
  const label = title && String(title).trim() !== '' ? String(title).trim() : String(url);
  return `[${n}] ${label}（${url}，访问日期：${accessedAt}）`;
}

/**
 * Convert draft markers into final reference syntax (or strip them).
 *
 * @param {{draft:string, citationPolicy?:'references'|'none', sources?:Array|object, extraReferences?:Array<{url:string,accessedAt:string,title?:string}>}} args
 * @returns {{markdown:string, citations:Array, claims:Array<{claimId:string, section:string|null, paragraphText:string}>, strippedMarkers:number, srcMarkers:number, claimMarkers:number, references:{heading:string, entries:string[]}}}
 */
export function convertDraftMarkers({ draft, citationPolicy = 'references', sources, extraReferences = [] } = {}) {
  if (citationPolicy !== 'references' && citationPolicy !== 'none') {
    throw renderError(RENDER_ERROR_CODES.INVALID_ARGUMENT, `citationPolicy 非法：${JSON.stringify(citationPolicy)}（允许 references|none）`, { citationPolicy });
  }
  if (typeof draft !== 'string') {
    throw renderError(RENDER_ERROR_CODES.INVALID_ARGUMENT, '草稿必须是字符串');
  }
  if (draft.includes('\u0001')) {
    throw renderError(RENDER_ERROR_CODES.RENDER_UNSUPPORTED_CONTENT, '草稿包含保留控制字符 U+0001，无法安全渲染');
  }
  const markers = validateMarkers(draft);
  const nByKey = new Map();
  const citations = [];
  const claimTokens = [];
  let nextN = 1;
  let srcMarkers = 0;
  let claimMarkers = 0;

  const replaced = draft.replace(MW_RE, (raw, inner) => {
    const src = /^src\/(S\d{3,})#([A-Za-z0-9][A-Za-z0-9_.\-]*)$/.exec(inner);
    if (src) {
      srcMarkers += 1;
      if (citationPolicy === 'none') return TOKEN_REMOVED;
      const [, source, anchor] = src;
      const key = `${source}#${anchor}`;
      if (nByKey.has(key)) {
        const n = nByKey.get(key);
        citations.find((c) => c.n === n).count += 1;
        return `[${n}]`;
      }
      const n = nextN;
      nextN += 1;
      nByKey.set(key, n);
      citations.push({ n, source, anchor, count: 1 });
      return `[${n}]`;
    }
    const claim = /^claim\/(C\d{3,})$/.exec(inner);
    if (claim) {
      claimMarkers += 1;
      claimTokens.push({ token: `${TOKEN_CLAIM}${claimMarkers}\u0001`, claimId: claim[1] });
      return `${TOKEN_CLAIM}${claimMarkers}\u0001`;
    }
    // validateMarkers already rejected unknown forms.
    throw renderError(RENDER_ERROR_CODES.INVALID_MARKER, `无法识别的内部标记：${raw}`);
  });
  void markers;

  // Process paragraph by paragraph: record claim paragraph text + section,
  // and clean whitespace around removed markers.
  const parts = replaced.split(/(\n[ \t]*\n)/);
  const claims = [];
  let currentSection = null;
  const claimByToken = new Map(claimTokens.map((t) => [t.token, t.claimId]));
  for (let i = 0; i < parts.length; i += 1) {
    const seg = parts[i];
    if (i % 2 === 1) continue; // separator
    if (seg === '') continue;
    const hasClaim = seg.includes(TOKEN_CLAIM);
    const hasRemoved = seg.includes(TOKEN_REMOVED);
    if (!hasClaim && !hasRemoved) {
      currentSection = lastHeading(seg, currentSection);
      continue;
    }
    // Record claim locations before cleanup.
    if (hasClaim) {
      const tokenRe = /\u0001MWC(\d+)\u0001/g;
      let tm;
      while ((tm = tokenRe.exec(seg)) !== null) {
        const token = tm[0];
        const claimId = claimByToken.get(token);
        if (!claimId) continue;
        const section = sectionAtOffset(seg, tm.index, currentSection);
        claims.push({ claimId, section, paragraphText: '' });
      }
    }
    const cleaned = cleanupRemovedMarkers(seg.replace(/\u0001MWC\d+\u0001/g, '').replaceAll(TOKEN_REMOVED, '')).trim();
    // Assign cleaned paragraph text to the claims recorded from this segment.
    if (hasClaim) {
      const count = (seg.match(/\u0001MWC\d+\u0001/g) ?? []).length;
      for (let k = claims.length - count; k < claims.length; k += 1) claims[k].paragraphText = cleaned;
    }
    currentSection = lastHeading(seg, currentSection);
    parts[i] = cleaned;
  }
  let text = parts.join('');

  // References section construction.
  const existing = findMarkdownRefsSection(text);
  let body = text;
  let existingEntries = [];
  if (existing.found) {
    body = text.slice(0, existing.start) + text.slice(existing.end);
    existingEntries = existing.entries;
  }
  body = body.replace(/\n{3,}/g, '\n\n').replace(/[ \t]+\n/g, '\n').trimEnd();

  const generatedEntries = [];
  const entries = [];
  if (citationPolicy === 'references') {
    for (const c of citations) {
      const title = referenceTitle(c.source, sources);
      const entryText = `${title}（${c.anchor}）`;
      generatedEntries.push(entryText);
      entries.push(`[${c.n}] ${entryText}`);
    }
    // External supplements: URL + accessedAt (references list only).
    for (const extra of extraReferences ?? []) {
      const url = String(extra?.url ?? '').trim();
      const accessedAt = String(extra?.accessedAt ?? '').trim();
      if (!/^https?:\/\//i.test(url) || accessedAt === '') {
        throw renderError(RENDER_ERROR_CODES.INVALID_ARGUMENT, '外部补充引用需要 https?:// URL 与 accessedAt', { extra });
      }
      const n = nextN;
      nextN += 1;
      const title = extra.title !== undefined && String(extra.title).trim() !== '' ? String(extra.title).trim() : undefined;
      citations.push({ n, source: 'external', anchor: '', url, accessedAt, ...(title ? { title } : {}), count: 1, external: true });
      entries.push(buildExternalEntry({ n, url, accessedAt, title }));
    }
    // Merge entries already present in the draft's references section: exact
    // duplicates are dropped, other entries are preserved and renumbered as
    // extra citations so the reference list stays mapped 1:1.
    for (const old of existingEntries) {
      const oldText = String(old.text ?? '').trim();
      if (oldText === '') continue;
      if (generatedEntries.includes(oldText)) continue;
      if (entries.some((e) => e.replace(/^\[\d+\]\s+/, '') === oldText)) continue;
      const n = nextN;
      nextN += 1;
      citations.push({ n, source: null, anchor: '', extra: true, title: oldText, count: 1 });
      entries.push(`[${n}] ${oldText}`);
    }
  }

  let finalText;
  if (entries.length > 0) {
    finalText = `${body}\n\n## 参考文献\n\n${entries.join('\n')}\n`;
  } else {
    finalText = body === '' ? '\n' : `${body}\n`;
  }
  const orderedCitations = citations.slice().sort((a, b) => a.n - b.n);
  return {
    markdown: finalText,
    citations: orderedCitations,
    claims,
    strippedMarkers: claimMarkers + (citationPolicy === 'none' ? srcMarkers : 0),
    srcMarkers,
    claimMarkers,
    references: { heading: '## 参考文献', entries },
  };
}

/**
 * Parse a references section from markdown OR plain sidecar text.
 *
 * Accepts `## 参考文献` / `## 参考来源` headings, or a plain line equal to
 * `参考文献` / `参考来源` (visible text sidecars of html/docx/pptx/pdf).
 *
 * @returns {{found:boolean, headingLine?:string, level?:number, start:number, end:number, entries:Array<{n:number,text:string,line:number}>, body:string, refsText:string}}
 */
export function parseReferences(text) {
  const src = String(text ?? '');
  const lines = src.split('\n');
  const offsets = [];
  let acc = 0;
  for (const line of lines) {
    offsets.push(acc);
    acc += line.length + 1;
  }
  let found = -1;
  let level = 0;
  let plain = false;
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^(#{1,6})\s*(参考文献|参考来源)\s*$/.exec(lines[i]);
    if (m) {
      found = i;
      level = m[1].length;
      plain = false;
      break;
    }
    const t = lines[i].trim();
    if (t === '参考文献' || t === '参考来源') {
      found = i;
      plain = true;
      break;
    }
  }
  if (found < 0) {
    return { found: false, start: src.length, end: src.length, entries: [], body: src, refsText: '' };
  }
  let endLine = lines.length;
  if (!plain) {
    for (let i = found + 1; i < lines.length; i += 1) {
      const m = /^(#{1,6})\s+\S/.exec(lines[i]);
      if (m && m[1].length <= level) {
        endLine = i;
        break;
      }
      // A second plain references heading also ends the section.
      const t = lines[i].trim();
      if (t === '参考文献' || t === '参考来源') {
        endLine = i;
        break;
      }
    }
  }
  const entries = [];
  for (let i = found + 1; i < endLine; i += 1) {
    const line = lines[i];
    const m = /^\[(\d{1,4})\]\s+(.*)$/.exec(line.trim());
    if (m) {
      entries.push({ n: Number.parseInt(m[1], 10), text: m[2].trim(), line: i + 1 });
    } else if (line.trim() !== '' && entries.length > 0) {
      entries[entries.length - 1].text += ` ${line.trim()}`;
    }
  }
  const start = offsets[found];
  const end = endLine < lines.length ? offsets[endLine] : src.length;
  return {
    found: true,
    headingLine: lines[found].trim(),
    level: plain ? 0 : level,
    start,
    end,
    entries,
    body: src.slice(0, start) + src.slice(end),
    refsText: src.slice(start, end),
  };
}

/**
 * In-text citation markers `[n]` in the body (excluding the references
 * section). Ordered list markers `1.` never match; `[n]` is the citation
 * syntax. Returns `{n, index, line}` entries.
 */
export function extractInTextCitations(text) {
  const src = String(text ?? '');
  const { body } = parseReferences(src);
  const out = [];
  const re = /\[(\d{1,3})\]/g;
  let m;
  while ((m = re.exec(body)) !== null) {
    const n = Number.parseInt(m[1], 10);
    if (n <= 0) continue;
    const line = body.slice(0, m.index).split('\n').length;
    out.push({ n, index: m.index, line });
  }
  return out;
}

export { SRC_ID_RE, ANCHOR_RE, CLAIM_ID_RE, buildExternalEntry as buildExternalReferenceEntry };
