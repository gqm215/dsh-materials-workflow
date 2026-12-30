/**
 * Deterministic built-in DOCX extraction (PR-08, spec §9.2.2).
 *
 * Minimal OOXML reader built on `ooxml/zip.js` + `ooxml/xml.js`:
 * - word/document.xml: paragraphs (para.<n>), headings (styles/outlineLvl),
 *   tables (tbl.<n>, Markdown pipe table), images (img.<n>, media extracted
 *   to extraction/<S>/images/<sha8>.<ext>), text boxes (best effort).
 * - word/styles.xml: heading style / outline level resolution.
 * - word/_rels/document.xml.rels: image relationships.
 * - word/header*.xml, footer*.xml, footnotes.xml, endnotes.xml,
 *   comments.xml: text appended as para.<n> blocks with attrs.part so the
 *   clean scanner sees hidden markers; footnotes/comments are internal only.
 * - Revisions: w:del/moveFrom text is not exported; w:ins/moveTo is.
 * - Field codes (w:instrText) are skipped; field result text (w:t) is kept.
 * - Macros (vbaProject.bin) are never read or executed.
 * - Encrypted/corrupt archives -> failed; DTD -> partial + UNSUPPORTED_DTD;
 *   unsupported constructs (charts/OLE/altChunk) -> partial + issue with anchor.
 */

import { parseXml, childElements, firstChild, descendants, attr, textContent, XmlError } from './ooxml/xml.js';
import { readZip, ZipError } from './ooxml/zip.js';
import { BUILTIN_VERSION, isOleMagic, isZipMagic, jsonlText, sha256Hex, sha8, toIsoNow, tryDecodeUtf8 } from './util.js';

export const DOCX_EXTRACTOR = 'builtin-docx';
const DOCX_TOOL = Object.freeze({ name: 'dsh-materials-builtin-docx', version: BUILTIN_VERSION });
const DEFAULT_MAX_FILE_BYTES = 200 * 1024 * 1024;

/* -------------------------------------------------------------------------- */
/* Small XML helpers                                                          */
/* -------------------------------------------------------------------------- */

function tryParsePart(zip, name, ctx) {
  const bytes = zip.read(name);
  if (bytes === null) return { missing: true };
  const decoded = tryDecodeUtf8(bytes);
  if (!decoded.ok) {
    ctx.issues.push({ code: 'INVALID_UTF8', detail: `部件 ${name} 不是合法 UTF-8` });
    return { error: 'INVALID_UTF8' };
  }
  try {
    return { root: parseXml(decoded.text) };
  } catch (err) {
    if (err instanceof XmlError && err.code === 'DOCTYPE_FORBIDDEN') {
      ctx.issues.push({
        code: 'UNSUPPORTED_DTD',
        detail: `部件 ${name} 含 <!DOCTYPE/<!ENTITY 声明，已拒绝解析（不处理 DTD/外部实体）`,
      });
      return { error: 'DOCTYPE_FORBIDDEN' };
    }
    ctx.issues.push({ code: 'INVALID_XML', detail: `部件 ${name} 解析失败：${err?.message ?? err}` });
    return { error: 'INVALID_XML', fatal: false };
  }
}

function parseRels(zip, relsPath, ctx) {
  const map = new Map();
  const bytes = zip.read(relsPath);
  if (bytes === null) return map;
  const decoded = tryDecodeUtf8(bytes);
  if (!decoded.ok) {
    ctx.issues.push({ code: 'INVALID_UTF8', detail: `关系部件 ${relsPath} 不是合法 UTF-8` });
    return map;
  }
  let root;
  try {
    root = parseXml(decoded.text);
  } catch (err) {
    if (err instanceof XmlError && err.code === 'DOCTYPE_FORBIDDEN') {
      ctx.issues.push({ code: 'UNSUPPORTED_DTD', detail: `关系部件 ${relsPath} 含 DOCTYPE，已拒绝解析` });
    } else {
      ctx.issues.push({ code: 'INVALID_XML', detail: `关系部件 ${relsPath} 解析失败：${err?.message ?? err}` });
    }
    return map;
  }
  for (const rel of descendants(root, 'Relationship')) {
    const id = attr(rel, 'Id');
    const target = attr(rel, 'Target');
    if (!id || target === undefined) continue;
    map.set(id, {
      id,
      target: String(target),
      type: String(attr(rel, 'Type') ?? ''),
      external: String(attr(rel, 'TargetMode') ?? '').toLowerCase() === 'external',
    });
  }
  return map;
}

/** Resolve a relationship target relative to a part (e.g. `word/document.xml`). */
export function resolveRelTarget(basePart, target) {
  const raw = String(target ?? '').replace(/\\/g, '/');
  if (raw === '' || /^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith('//')) return null;
  const baseDir = basePart.includes('/') ? basePart.slice(0, basePart.lastIndexOf('/')) : '';
  let parts;
  if (raw.startsWith('/')) {
    parts = raw.slice(1).split('/');
  } else {
    parts = `${baseDir ? `${baseDir}/` : ''}${raw}`.split('/');
  }
  const out = [];
  for (const seg of parts) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (out.length === 0) return null;
      out.pop();
    } else {
      out.push(seg);
    }
  }
  return out.join('/');
}

/* -------------------------------------------------------------------------- */
/* Styles                                                                     */
/* -------------------------------------------------------------------------- */

function readStyles(zip, ctx) {
  const map = new Map();
  const bytes = zip.read('word/styles.xml');
  if (bytes === null) return map;
  const decoded = tryDecodeUtf8(bytes);
  if (!decoded.ok) {
    ctx.issues.push({ code: 'INVALID_UTF8', detail: 'word/styles.xml 不是合法 UTF-8' });
    return map;
  }
  let root;
  try {
    root = parseXml(decoded.text);
  } catch (err) {
    if (err instanceof XmlError && err.code === 'DOCTYPE_FORBIDDEN') {
      ctx.issues.push({ code: 'UNSUPPORTED_DTD', detail: 'word/styles.xml 含 DOCTYPE，已拒绝解析' });
    } else {
      ctx.issues.push({ code: 'INVALID_XML', detail: `word/styles.xml 解析失败：${err?.message ?? err}` });
    }
    return map;
  }
  for (const style of descendants(root, 'style')) {
    const id = attr(style, 'styleId');
    if (!id) continue;
    const nameEl = firstChild(style, 'name');
    const basedOnEl = firstChild(style, 'basedOn');
    const pPr = firstChild(style, 'pPr');
    const outlineEl = pPr ? firstChild(pPr, 'outlineLvl') : undefined;
    const outlineRaw = outlineEl ? Number.parseInt(attr(outlineEl, 'val') ?? '', 10) : NaN;
    map.set(String(id), {
      name: nameEl ? String(attr(nameEl, 'val') ?? '') : '',
      basedOn: basedOnEl ? String(attr(basedOnEl, 'val') ?? '') : '',
      outlineLvl: Number.isFinite(outlineRaw) ? outlineRaw : null,
    });
  }
  return map;
}

function levelFromStyleName(name) {
  if (!name) return 0;
  const lower = name.trim().toLowerCase();
  const m = /^heading\s*([1-9])$/.exec(lower);
  if (m) return Number.parseInt(m[1], 10);
  if (/^标题\s*([1-9])$/.test(lower)) return Number.parseInt(lower.replace(/[^1-9]/g, ''), 10) || 1;
  if (lower === 'title') return 1;
  return 0;
}

function levelFromStyleId(id) {
  if (!id) return 0;
  const m = /^heading\s*([1-9])$/i.exec(id);
  if (m) return Number.parseInt(m[1], 10);
  const cn = /^标题\s*([1-9])$/.exec(id);
  if (cn) return Number.parseInt(cn[1], 10);
  if (/^title$/i.test(id)) return 1;
  return 0;
}

function levelFromStyle(styleId, styleMap, visited = new Set()) {
  if (!styleId || visited.has(styleId)) return 0;
  visited.add(styleId);
  const style = styleMap.get(styleId);
  if (style) {
    const byName = levelFromStyleName(style.name);
    if (byName > 0) return byName;
    if (style.outlineLvl !== null && style.outlineLvl >= 0 && style.outlineLvl <= 8) {
      return style.outlineLvl + 1;
    }
    if (style.basedOn) {
      const viaBase = levelFromStyle(style.basedOn, styleMap, visited);
      if (viaBase > 0) return viaBase;
    }
  }
  return levelFromStyleId(styleId);
}

function headingLevelForParagraph(p, styleMap) {
  const pPr = firstChild(p, 'pPr');
  if (pPr) {
    const outlineEl = firstChild(pPr, 'outlineLvl');
    if (outlineEl) {
      const raw = Number.parseInt(attr(outlineEl, 'val') ?? '', 10);
      if (Number.isFinite(raw) && raw >= 0 && raw <= 8) return raw + 1;
    }
    const pStyle = firstChild(pPr, 'pStyle');
    if (pStyle) {
      const id = attr(pStyle, 'val');
      if (id) return levelFromStyle(String(id), styleMap);
    }
  }
  return 0;
}

/* -------------------------------------------------------------------------- */
/* Inline text / drawings                                                     */
/* -------------------------------------------------------------------------- */

const INLINE_SKIP = new Set([
  'pPr',
  'rPr',
  'del',
  'moveFrom',
  'instrText',
  'delText',
  'commentReference',
  'footnoteReference',
  'endnoteReference',
  'bookmarkStart',
  'bookmarkEnd',
  'proofErr',
  'permStart',
  'permEnd',
  'commentRangeStart',
  'commentRangeEnd',
  'sdtPr',
  'sdtEndPr',
  'fldChar',
  'lastRenderedPageBreak',
  'noProof',
  'rPrChange',
  'pPrChange',
  'sectPr',
  'tblPr',
  'trPr',
  'tcPr',
  'tblGrid',
  'moveFromRangeStart',
  'moveFromRangeEnd',
  'moveToRangeStart',
  'moveToRangeEnd',
  'customXmlPr',
  'smartTagPr',
]);

function chooseAlternate(node) {
  const choice = childElements(node, 'Choice')[0];
  if (choice) return choice;
  const fallback = childElements(node, 'Fallback')[0];
  return fallback;
}

function walkInline(node, state) {
  for (const child of node.children ?? []) {
    if (child.type === 'text') continue;
    if (child.type !== 'element') continue;
    const local = child.local;
    if (INLINE_SKIP.has(local)) continue;
    switch (local) {
      case 't':
        state.text += textContent(child);
        break;
      case 'tab':
        state.text += '\t';
        break;
      case 'br':
      case 'cr':
        state.text += '\n';
        break;
      case 'noBreakHyphen':
        state.text += '\u2011';
        break;
      case 'softHyphen':
        break;
      case 'sym':
        break;
      case 'drawing':
      case 'pict':
        handleDrawing(child, state);
        break;
      case 'object':
        state.unsupported.push('OLE 嵌入对象');
        collectTextBoxes(child, state);
        break;
      case 'AlternateContent': {
        const chosen = chooseAlternate(child);
        if (chosen) walkInline(chosen, state);
        break;
      }
      case 'txbxContent':
        state.textboxes.push(child);
        break;
      case 'fldSimple':
      case 'hyperlink':
      case 'ins':
      case 'moveTo':
      case 'smartTag':
      case 'sdt':
      case 'sdtContent':
      case 'customXml':
      case 'r':
      case 'rPr':
      default:
        walkInline(child, state);
        break;
    }
  }
}

function collectTextBoxes(node, state) {
  for (const d of descendants(node)) {
    if (d.local === 'txbxContent') state.textboxes.push(d);
  }
}

function handleDrawing(drawing, state) {
  let alt = '';
  const docPr = descendants(drawing, 'docPr')[0];
  if (docPr) {
    alt = String(attr(docPr, 'descr') ?? '').trim() || String(attr(docPr, 'title') ?? '').trim();
  }
  // Charts / SmartArt / OLE representations inside drawings.
  const hasChart = descendants(drawing, 'chart').length > 0;
  const hasDiagram = descendants(drawing, 'relIds').some((n) => n.prefix === 'dgm' || n.local === 'relIds');
  if (hasChart) state.unsupported.push('图表（chart）');
  if (hasDiagram) state.unsupported.push('SmartArt（dgm）');
  const blips = descendants(drawing, 'blip');
  const imagedata = descendants(drawing, 'imagedata');
  let found = false;
  for (const blip of blips) {
    const embed = attr(blip, 'r:embed') ?? attr(blip, 'embed') ?? attr(blip, 'r:link') ?? attr(blip, 'link');
    if (embed) {
      state.images.push({ relId: String(embed), alt });
      found = true;
    }
  }
  for (const img of imagedata) {
    const rid = attr(img, 'r:id') ?? attr(img, 'id');
    if (rid) {
      state.images.push({ relId: String(rid), alt });
      found = true;
    }
  }
  collectTextBoxes(drawing, state);
  // A drawing with no image and no textbox and no known unsupported content
  // is treated as a shape (ignored, not an issue).
  void found;
}

function collectParagraphContent(p) {
  const state = { text: '', images: [], textboxes: [], unsupported: [] };
  walkInline(p, state);
  return state;
}

/** Plain text of a paragraph (no image/textbox side effects) for table cells. */
function plainParagraphText(p) {
  const state = { text: '', images: [], textboxes: [], unsupported: [] };
  walkInline(p, state);
  return state.text.replace(/\r\n?/g, '\n').trim();
}

/* -------------------------------------------------------------------------- */
/* Tables                                                                     */
/* -------------------------------------------------------------------------- */

function collectContainers(node, local) {
  const out = [];
  for (const child of childElements(node)) {
    if (child.local === local) out.push(child);
    else if (child.local === 'sdt') {
      const content = firstChild(child, 'sdtContent');
      if (content) out.push(...collectContainers(content, local));
    } else if (child.local === 'customXml') {
      out.push(...collectContainers(child, local));
    }
  }
  return out;
}

function escapeTableCell(cell) {
  return String(cell ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n+/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();
}

export function renderMarkdownTable(rows) {
  if (!rows || rows.length === 0) return '';
  const normalized = rows.map((r) => r.map(escapeTableCell));
  const width = Math.max(1, ...normalized.map((r) => r.length));
  const pad = (r) => {
    const copy = [...r];
    while (copy.length < width) copy.push('');
    return copy;
  };
  const lines = [];
  const header = pad(normalized[0]);
  lines.push(`| ${header.join(' | ')} |`);
  lines.push(`| ${header.map(() => '---').join(' | ')} |`);
  for (let i = 1; i < normalized.length; i += 1) {
    lines.push(`| ${pad(normalized[i]).join(' | ')} |`);
  }
  return lines.join('\n');
}

function plainTableText(tbl) {
  const rows = [];
  for (const tr of collectContainers(tbl, 'tr')) {
    const cells = [];
    for (const tc of collectContainers(tr, 'tc')) {
      const texts = [];
      for (const child of childElements(tc)) {
        if (child.local === 'p') {
          const t = plainParagraphText(child);
          if (t) texts.push(t.replace(/\n+/g, ' '));
        } else if (child.local === 'tbl') {
          const t = plainTableText(child);
          if (t) texts.push(t.replace(/\n+/g, ' '));
        } else if (child.local === 'sdt') {
          const content = firstChild(child, 'sdtContent');
          if (content) {
            for (const inner of childElements(content, 'p')) {
              const t = plainParagraphText(inner);
              if (t) texts.push(t.replace(/\n+/g, ' '));
            }
          }
        }
      }
      cells.push(texts.join(' '));
    }
    rows.push(cells);
  }
  return renderMarkdownTable(rows);
}

/* -------------------------------------------------------------------------- */
/* Extraction context                                                         */
/* -------------------------------------------------------------------------- */

function makeContext(sourceId, zip, extractedAt) {
  return {
    sourceId,
    zip,
    extractedAt,
    styleMap: new Map(),
    rels: new Map(),
    blocks: [],
    issues: [],
    images: [],
    slides: null,
    paraCounter: 0,
    tableCounter: 0,
    imgCounter: 0,
    imagePathByKey: new Map(),
    usedImageFiles: new Set(),
  };
}

function imagePathFor(ctx, sha, ext) {
  const key = `${sha}|${ext}`;
  if (ctx.imagePathByKey.has(key)) return ctx.imagePathByKey.get(key);
  let take = 8;
  let candidate = `images/${sha8(sha)}.${ext}`;
  while (ctx.usedImageFiles.has(candidate) && take < sha.length) {
    take += 4;
    candidate = `images/${sha.slice(0, take)}.${ext}`;
  }
  ctx.usedImageFiles.add(candidate);
  ctx.imagePathByKey.set(key, candidate);
  return candidate;
}

function emitImageBlock(ref, anchor, ctx, part) {
  ctx.imgCounter += 1;
  const imgAnchor = `img.${ctx.imgCounter}`;
  const rel = ctx.rels.get(ref.relId);
  if (!rel) {
    ctx.issues.push({ code: 'MISSING_REL', anchor, detail: `图片关系未找到：${ref.relId}` });
    return;
  }
  if (rel.external) {
    ctx.issues.push({ code: 'UNSUPPORTED_CONSTRUCT', anchor, detail: `外部图片关系（未内嵌）：${rel.target}` });
    return;
  }
  const resolved = resolveRelTarget('word/document.xml', rel.target);
  if (!resolved || !resolved.startsWith('word/')) {
    ctx.issues.push({ code: 'UNSUPPORTED_CONSTRUCT', anchor, detail: `图片关系目标越界或不受支持：${rel.target}` });
    return;
  }
  const data = ctx.zip.read(resolved);
  if (data === null) {
    ctx.issues.push({ code: 'MISSING_MEDIA', anchor, detail: `媒体文件不存在：${resolved}` });
    return;
  }
  const extMatch = /\.([A-Za-z0-9]+)$/.exec(resolved);
  const ext = extMatch ? extMatch[1].toLowerCase() : 'bin';
  const sha = sha256Hex(data);
  const relPath = imagePathFor(ctx, sha, ext);
  const runPath = `extraction/${ctx.sourceId}/${relPath}`;
  let imageEntry = ctx.images.find((im) => im.path === runPath);
  if (!imageEntry) {
    imageEntry = { path: runPath, sha256: sha, bytes: data.length, ext, anchor: imgAnchor, data };
    ctx.images.push(imageEntry);
  }
  const block = {
    anchor: imgAnchor,
    kind: 'image',
    text: ref.alt || '',
    image: { path: runPath, sha256: sha },
  };
  if (part) block.attrs = { part };
  ctx.blocks.push(block);
}

function handleParagraph(p, ctx, part, emit = true) {
  ctx.paraCounter += 1;
  const paraNo = ctx.paraCounter;
  const anchor = `para.${paraNo}`;
  const rawLevel = headingLevelForParagraph(p, ctx.styleMap);
  const content = collectParagraphContent(p);
  const text = content.text.replace(/\r\n?/g, '\n').trim();
  if (emit) {
    if (text !== '') {
      const block = { anchor, kind: rawLevel > 0 ? 'heading' : 'text', text };
      if (rawLevel > 0) block.level = Math.min(rawLevel, 3);
      const attrs = {};
      if (rawLevel > 3) attrs.headingLevel = rawLevel;
      if (part) attrs.part = part;
      if (Object.keys(attrs).length > 0) block.attrs = attrs;
      ctx.blocks.push(block);
    }
    for (const ref of content.images) emitImageBlock(ref, anchor, ctx, part);
    for (const u of content.unsupported) {
      ctx.issues.push({ code: 'UNSUPPORTED_CONSTRUCT', anchor, detail: `${u} 无法确定性提取` });
    }
    for (const tb of content.textboxes) walkBlockContainer(tb, ctx, part);
  }
}

function handleTable(tbl, ctx, part) {
  ctx.tableCounter += 1;
  const tableNo = ctx.tableCounter;
  const rows = [];
  for (const tr of collectContainers(tbl, 'tr')) {
    const cells = [];
    for (const tc of collectContainers(tr, 'tc')) {
      const texts = [];
      // Gather plain cell text first (including nested tables), then emit the
      // cell's paragraphs/tables as normal blocks (document order).
      for (const child of childElements(tc)) {
        if (child.local === 'p') {
          const t = plainParagraphText(child);
          if (t) texts.push(t.replace(/\n+/g, ' '));
        } else if (child.local === 'tbl') {
          const t = plainTableText(child);
          if (t) texts.push(t.replace(/\n+/g, ' '));
        }
      }
      cells.push(texts.join(' '));
      walkBlockContainer(tc, ctx, part);
    }
    rows.push(cells);
  }
  const text = renderMarkdownTable(rows);
  if (text.trim() !== '') {
    const block = { anchor: `tbl.${tableNo}`, kind: 'table', text };
    if (part) block.attrs = { part };
    ctx.blocks.push(block);
  }
}

const BLOCK_SKIP = new Set([
  'sectPr',
  'bookmarkStart',
  'bookmarkEnd',
  'proofErr',
  'permStart',
  'permEnd',
  'commentRangeStart',
  'commentRangeEnd',
  'del',
  'moveFrom',
  'tblPr',
  'tblGrid',
  'trPr',
  'tcPr',
  'sdtPr',
  'sdtEndPr',
  'customXmlPr',
]);

function hasBlockChildren(node) {
  for (const child of childElements(node)) {
    if (['p', 'tbl', 'sdt', 'AlternateContent', 'ins', 'customXml', 'altChunk'].includes(child.local)) return true;
  }
  return false;
}

function walkBlockContainer(node, ctx, part) {
  for (const child of childElements(node)) {
    switch (child.local) {
      case 'p':
        handleParagraph(child, ctx, part);
        break;
      case 'tbl':
        handleTable(child, ctx, part);
        break;
      case 'sdt': {
        const content = firstChild(child, 'sdtContent');
        if (content) walkBlockContainer(content, ctx, part);
        break;
      }
      case 'AlternateContent': {
        const chosen = chooseAlternate(child);
        if (chosen) walkBlockContainer(chosen, ctx, part);
        break;
      }
      case 'altChunk':
        ctx.issues.push({ code: 'UNSUPPORTED_CONSTRUCT', detail: 'altChunk（嵌入外部内容）无法确定性提取' });
        break;
      default:
        if (BLOCK_SKIP.has(child.local)) break;
        if (hasBlockChildren(child)) walkBlockContainer(child, ctx, part);
        break;
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Result assembly                                                            */
/* -------------------------------------------------------------------------- */

function emptyResult(sourceId, status, issues, extractedAt, kind = 'docx') {
  return {
    sourceId,
    extractor: DOCX_EXTRACTOR,
    tool: DOCX_TOOL,
    kind,
    status,
    issues,
    blocks: [],
    normalized: null,
    slides: null,
    images: [],
    stats: { blocks: 0, images: 0, pages: 0 },
    extractedAt: toIsoNow(extractedAt),
  };
}

function buildNormalized(blocks) {
  const parts = [];
  for (const b of blocks) {
    if (b.kind === 'heading') parts.push(`${'#'.repeat(b.level ?? 1)} ${b.text}`);
    else if (b.kind === 'image') parts.push(`![${(b.text ?? '').replace(/\]/g, '\\]')}](${b.image.path})`);
    else parts.push(b.text);
  }
  if (parts.length === 0) return null;
  return `${parts.join('\n\n')}\n`;
}

const HEADER_RE = /^word\/header(\d*)\.xml$/;
const FOOTER_RE = /^word\/footer(\d*)\.xml$/;

function sortNumberedParts(names, re) {
  return names
    .map((name) => {
      const m = re.exec(name);
      return { name, n: m && m[1] ? Number.parseInt(m[1], 10) : 0 };
    })
    .sort((a, b) => a.n - b.n || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map((x) => x.name);
}

/**
 * Extract a DOCX package.
 *
 * @param {Buffer|Uint8Array} input
 * @param {{sourceId?:string, extractedAt?:string, limits?:{maxFileBytes?:number, maxEntries?:number, maxEntryBytes?:number, maxTotalBytes?:number, maxCompressionRatio?:number}}} [options]
 */
export function extractDocx(input, { sourceId = 'S001', extractedAt, limits = {} } = {}) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input ?? []);
  const maxFileBytes = limits.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  if (buf.length > maxFileBytes) {
    return emptyResult(
      sourceId,
      'failed',
      [{ code: 'TOO_LARGE', detail: `文件大小 ${buf.length} 字节超过上限 ${maxFileBytes} 字节；请改用技能/工具分片提取` }],
      extractedAt,
    );
  }
  if (isOleMagic(buf)) {
    return emptyResult(
      sourceId,
      'failed',
      [{ code: 'ENCRYPTED', detail: 'DOCX 实为 OLE 复合容器（加密的 OOXML 或旧版二进制误命名），无法内置解包' }],
      extractedAt,
    );
  }
  if (!isZipMagic(buf)) {
    return emptyResult(
      sourceId,
      'failed',
      [{ code: 'CORRUPT_ARCHIVE', detail: 'DOCX 不是合法的 ZIP 归档（损坏或非 OOXML）' }],
      extractedAt,
    );
  }
  let zip;
  try {
    zip = readZip(buf, limits);
  } catch (err) {
    if (err instanceof ZipError) {
      if (err.code === 'ENCRYPTED') {
        return emptyResult(sourceId, 'failed', [{ code: 'ENCRYPTED', detail: 'DOCX ZIP 条目已加密' }], extractedAt);
      }
      if (err.code === 'ZIP_BOMB') {
        return emptyResult(sourceId, 'failed', [{ code: 'ZIP_BOMB', detail: err.message }], extractedAt);
      }
      if (err.code === 'TOO_LARGE') {
        return emptyResult(sourceId, 'failed', [{ code: 'TOO_LARGE', detail: `${err.message}；可改用技能/工具分片提取` }], extractedAt);
      }
      return emptyResult(sourceId, 'failed', [{ code: 'CORRUPT_ARCHIVE', detail: `DOCX 归档损坏：${err.message}` }], extractedAt);
    }
    throw err;
  }

  const ctx = makeContext(sourceId, zip, extractedAt);
  const docBytes = zip.read('word/document.xml');
  if (docBytes === null) {
    return emptyResult(
      sourceId,
      'failed',
      [{ code: 'CORRUPT_ARCHIVE', detail: 'DOCX 缺少 word/document.xml' }],
      extractedAt,
    );
  }
  const docDecoded = tryDecodeUtf8(docBytes);
  if (!docDecoded.ok) {
    return emptyResult(sourceId, 'failed', [{ code: 'INVALID_UTF8', detail: 'word/document.xml 不是合法 UTF-8' }], extractedAt);
  }
  let docRoot;
  try {
    docRoot = parseXml(docDecoded.text);
  } catch (err) {
    if (err instanceof XmlError && err.code === 'DOCTYPE_FORBIDDEN') {
      return emptyResult(
        sourceId,
        'partial',
        [{ code: 'UNSUPPORTED_DTD', detail: 'word/document.xml 含 <!DOCTYPE/<!ENTITY 声明，已拒绝解析（不处理 DTD/外部实体）' }],
        extractedAt,
      );
    }
    return emptyResult(
      sourceId,
      'failed',
      [{ code: 'CORRUPT_ARCHIVE', detail: `word/document.xml 解析失败：${err?.message ?? err}` }],
      extractedAt,
    );
  }
  const body = firstChild(docRoot, 'body');
  if (!body) {
    return emptyResult(
      sourceId,
      'failed',
      [{ code: 'CORRUPT_ARCHIVE', detail: 'word/document.xml 缺少 w:body' }],
      extractedAt,
    );
  }

  ctx.styleMap = readStyles(zip, ctx);
  ctx.rels = parseRels(zip, 'word/_rels/document.xml.rels', ctx);

  // Body paragraphs / tables / images.
  walkBlockContainer(body, ctx, null);

  // Headers, footers, footnotes, endnotes, comments: appended as para.<n>
  // blocks (attrs.part) so internal markers hidden there are still scanned.
  const allNames = zip.names;
  const extraParts = [
    ...sortNumberedParts(allNames.filter((n) => HEADER_RE.test(n)), HEADER_RE),
    ...sortNumberedParts(allNames.filter((n) => FOOTER_RE.test(n)), FOOTER_RE),
    'word/footnotes.xml',
    'word/endnotes.xml',
    'word/comments.xml',
  ];
  for (const partName of extraParts) {
    if (!zip.has(partName)) continue;
    const parsed = tryParsePart(zip, partName, ctx);
    if (!parsed.root) continue;
    const shortName = partName.slice('word/'.length);
    walkBlockContainer(parsed.root, ctx, shortName);
  }

  const status = ctx.issues.length > 0 ? 'partial' : ctx.blocks.length > 0 ? 'ok' : 'failed';
  const issues = ctx.issues.slice();
  if (status === 'failed') {
    issues.push({ code: 'EMPTY_SOURCE', detail: 'DOCX 未提取到任何文本或图片' });
  }
  const normalized = status === 'failed' ? null : buildNormalized(ctx.blocks);
  return {
    sourceId,
    extractor: DOCX_EXTRACTOR,
    tool: DOCX_TOOL,
    kind: 'docx',
    status,
    issues,
    blocks: ctx.blocks,
    normalized,
    slides: null,
    images: ctx.images,
    stats: {
      blocks: ctx.blocks.length,
      images: ctx.images.length,
      paragraphs: ctx.paraCounter,
      tables: ctx.tableCounter,
      imageRefs: ctx.imgCounter,
    },
    extractedAt: toIsoNow(extractedAt),
  };
}

/** Serialize blocks.jsonl for a DOCX extraction. */
export function serializeDocxBlocks(blocks) {
  return jsonlText(blocks);
}
