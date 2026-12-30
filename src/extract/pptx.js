/**
 * Deterministic built-in PPTX extraction (PR-08, spec §9.2.2).
 *
 * Minimal OOXML reader on top of `ooxml/zip.js` + `ooxml/xml.js`:
 * - Slide order comes from ppt/presentation.xml + its rels `sldIdLst`.
 * - Hidden slides are still extracted; every block gets `attrs.hidden:true`.
 * - Title placeholders -> heading block `slide.<n>` (level 1).
 * - Body text shapes -> one merged `slide.<n>` text block, in spTree order.
 * - Tables -> `slide.<n>.tbl.<k>` (Markdown pipe table).
 * - Pictures -> `slide.<n>.img.<k>` with `image:{path,sha256,width,height,bbox}`
 *   in spTree order; media files are extracted to
 *   extraction/<S>/images/<sha8>.<ext> and de-duplicated by content sha + ext.
 * - Speaker notes -> `slide.<n>.notes`; slides.jsonl summarizes each page.
 * - SmartArt (dgm), charts, OLE and embedded objects -> partial +
 *   UNSUPPORTED_CONSTRUCT issue anchored at `slide.<n>` (page text still kept).
 * - Encrypted/corrupt archives -> failed; DTD -> partial + UNSUPPORTED_DTD.
 * - Limits: <= 1000 slides, <= 5000 shapes (overridable for tests) -> TOO_LARGE.
 */

import { parseXml, childElements, firstChild, firstDescendant, descendants, attr, textContent, XmlError } from './ooxml/xml.js';
import { readZip, ZipError } from './ooxml/zip.js';
import { BUILTIN_VERSION, isOleMagic, isZipMagic, jsonlText, sha256Hex, sha8, toIsoNow, tryDecodeUtf8 } from './util.js';
import { renderMarkdownTable, resolveRelTarget } from './docx.js';

export const PPTX_EXTRACTOR = 'builtin-pptx';
const PPTX_TOOL = Object.freeze({ name: 'dsh-materials-builtin-pptx', version: BUILTIN_VERSION });
const DEFAULT_MAX_FILE_BYTES = 200 * 1024 * 1024;
export const PPTX_LIMITS = Object.freeze({ maxSlides: 1000, maxShapes: 5000 });

const EMU_PER_PX = 9525;

class TooLargeError extends Error {}

function failedResult(sourceId, issues, extractedAt) {
  return {
    sourceId,
    extractor: PPTX_EXTRACTOR,
    tool: PPTX_TOOL,
    kind: 'pptx',
    status: 'failed',
    issues,
    blocks: [],
    normalized: null,
    slides: [],
    images: [],
    stats: { blocks: 0, images: 0, slides: 0, shapes: 0 },
    extractedAt: toIsoNow(extractedAt),
  };
}

function parseRels(zip, relsPath, issues) {
  const map = new Map();
  const bytes = zip.read(relsPath);
  if (bytes === null) return map;
  const decoded = tryDecodeUtf8(bytes);
  if (!decoded.ok) {
    issues.push({ code: 'INVALID_UTF8', detail: `关系部件 ${relsPath} 不是合法 UTF-8` });
    return map;
  }
  let root;
  try {
    root = parseXml(decoded.text);
  } catch (err) {
    if (err instanceof XmlError && err.code === 'DOCTYPE_FORBIDDEN') {
      issues.push({ code: 'UNSUPPORTED_DTD', detail: `关系部件 ${relsPath} 含 DOCTYPE，已拒绝解析` });
    } else {
      issues.push({ code: 'INVALID_XML', detail: `关系部件 ${relsPath} 解析失败：${err?.message ?? err}` });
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

function relsPathFor(partPath) {
  const slash = partPath.lastIndexOf('/');
  const dir = slash >= 0 ? partPath.slice(0, slash) : '';
  const base = slash >= 0 ? partPath.slice(slash + 1) : partPath;
  return `${dir ? `${dir}/` : ''}_rels/${base}.rels`;
}

function slideKindFromPlaceholder(ph) {
  if (!ph) return { title: false, type: null };
  const type = String(attr(ph, 'type') ?? 'body');
  return { title: type === 'title' || type === 'ctrTitle', type };
}

function collectTextBody(txBody) {
  const paragraphs = [];
  for (const p of childElements(txBody, 'p')) {
    let line = '';
    for (const a of childElements(p)) {
      switch (a.local) {
        case 'r':
        case 'fld': {
          for (const t of descendants(a, 't')) line += textContent(t);
          break;
        }
        case 'br':
          line += '\n';
          break;
        case 'tab':
          line += '\t';
          break;
        default:
          break;
      }
    }
    paragraphs.push(line);
  }
  return paragraphs.join('\n').trim();
}

function numericAttr(node, name) {
  const raw = attr(node, name);
  if (raw === undefined) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function bboxOfPic(pic) {
  const spPr = firstChild(pic, 'spPr');
  if (!spPr) return null;
  const xfrm = firstChild(spPr, 'xfrm');
  if (!xfrm) return null;
  const off = firstChild(xfrm, 'off');
  const ext = firstChild(xfrm, 'ext');
  const x = off ? numericAttr(off, 'x') : null;
  const y = off ? numericAttr(off, 'y') : null;
  const cx = ext ? numericAttr(ext, 'cx') : null;
  const cy = ext ? numericAttr(ext, 'cy') : null;
  if (x === null && y === null && cx === null && cy === null) return null;
  return { x: x ?? 0, y: y ?? 0, cx: cx ?? 0, cy: cy ?? 0 };
}

function picAlt(pic) {
  const nvPicPr = firstChild(pic, 'nvPicPr');
  const cNvPr = nvPicPr ? firstChild(nvPicPr, 'cNvPr') : undefined;
  if (!cNvPr) return '';
  return String(attr(cNvPr, 'descr') ?? '').trim() || String(attr(cNvPr, 'title') ?? '').trim();
}

function makeSlideState(n, hidden) {
  return {
    slideNo: n,
    hidden,
    title: '',
    blocks: [],
    imageAnchors: [],
    tableAnchors: [],
    notesAnchor: null,
    imgCounter: 0,
    tableCounter: 0,
    bodyBlock: null,
  };
}

function setHidden(block, hidden) {
  if (!hidden) return block;
  block.attrs = { ...(block.attrs ?? {}), hidden: true };
  return block;
}

function handleShape(sp, ctx, st) {
  const nvSpPr = firstChild(sp, 'nvSpPr');
  const nvPr = nvSpPr ? firstChild(nvSpPr, 'nvPr') : undefined;
  const ph = nvPr ? firstChild(nvPr, 'ph') : undefined;
  const kind = slideKindFromPlaceholder(ph);
  const txBody = firstChild(sp, 'txBody');
  if (!txBody) return;
  const text = collectTextBody(txBody);
  if (text === '') return;
  if (kind.title && st.title === '') {
    st.title = text;
    const block = setHidden(
      { anchor: `slide.${st.slideNo}`, kind: 'heading', level: 1, text },
      st.hidden,
    );
    st.blocks.push(block);
    return;
  }
  if (st.bodyBlock) {
    st.bodyBlock.text += `\n${text}`;
  } else {
    const block = setHidden(
      { anchor: `slide.${st.slideNo}`, kind: 'text', text },
      st.hidden,
    );
    st.bodyBlock = block;
    st.blocks.push(block);
  }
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

function handlePic(pic, ctx, st) {
  st.imgCounter += 1;
  const k = st.imgCounter;
  const anchor = `slide.${st.slideNo}.img.${k}`;
  const blip = firstDescendant(pic, 'blip');
  const rid = blip ? (attr(blip, 'r:embed') ?? attr(blip, 'embed') ?? attr(blip, 'r:link') ?? attr(blip, 'link')) : undefined;
  if (!rid) {
    ctx.issues.push({ code: 'MISSING_REL', anchor: `slide.${st.slideNo}`, detail: `图片缺少关系 id（slide ${st.slideNo} img ${k}）` });
    return;
  }
  const rel = ctx.slideRels.get(String(rid));
  if (!rel) {
    ctx.issues.push({ code: 'MISSING_REL', anchor: `slide.${st.slideNo}`, detail: `图片关系未找到：${rid}` });
    return;
  }
  if (rel.external) {
    ctx.issues.push({ code: 'UNSUPPORTED_CONSTRUCT', anchor: `slide.${st.slideNo}`, detail: `外部图片关系（未内嵌）：${rel.target}` });
    return;
  }
  const resolved = resolveRelTarget(ctx.slidePath, rel.target);
  if (!resolved || !resolved.startsWith('ppt/')) {
    ctx.issues.push({ code: 'UNSUPPORTED_CONSTRUCT', anchor: `slide.${st.slideNo}`, detail: `图片关系目标越界或不受支持：${rel.target}` });
    return;
  }
  const data = ctx.zip.read(resolved);
  if (data === null) {
    ctx.issues.push({ code: 'MISSING_MEDIA', anchor: `slide.${st.slideNo}`, detail: `媒体文件不存在：${resolved}` });
    return;
  }
  const extMatch = /\.([A-Za-z0-9]+)$/.exec(resolved);
  const ext = extMatch ? extMatch[1].toLowerCase() : 'bin';
  const sha = sha256Hex(data);
  const relPath = imagePathFor(ctx, sha, ext);
  const runPath = `extraction/${ctx.sourceId}/${relPath}`;
  if (!ctx.images.some((im) => im.path === runPath)) {
    ctx.images.push({ path: runPath, sha256: sha, bytes: data.length, ext, anchor, data });
  }
  const bbox = bboxOfPic(pic);
  const image = { path: runPath, sha256: sha };
  if (bbox) {
    image.width = Math.round(bbox.cx / EMU_PER_PX);
    image.height = Math.round(bbox.cy / EMU_PER_PX);
    image.bbox = bbox;
  }
  const block = setHidden(
    { anchor, kind: 'image', text: picAlt(pic), image },
    st.hidden,
  );
  st.blocks.push(block);
  st.imageAnchors.push(anchor);
}

function tableRows(tbl) {
  const rows = [];
  for (const tr of childElements(tbl, 'tr')) {
    const cells = [];
    for (const tc of childElements(tr, 'tc')) {
      const txBody = firstChild(tc, 'txBody');
      let text = '';
      if (txBody) {
        const paras = [];
        for (const p of childElements(txBody, 'p')) {
          let line = '';
          for (const t of descendants(p, 't')) line += textContent(t);
          paras.push(line);
        }
        text = paras.join(' ').trim();
      }
      cells.push(text);
    }
    rows.push(cells);
  }
  return rows;
}

function handleGraphicFrame(frame, ctx, st) {
  const tbl = firstDescendant(frame, 'tbl');
  const hasChart = descendants(frame, 'chart').length > 0;
  const hasDiagram = descendants(frame, 'relIds').some((n) => n.prefix === 'dgm' || n.local === 'relIds');
  const hasOle = descendants(frame, 'oleObj').length > 0 || descendants(frame, 'OLEObject').length > 0;
  if (hasChart) {
    ctx.issues.push({ code: 'UNSUPPORTED_CONSTRUCT', anchor: `slide.${st.slideNo}`, detail: '图表（chart）无法确定性提取' });
  }
  if (hasDiagram) {
    ctx.issues.push({ code: 'UNSUPPORTED_CONSTRUCT', anchor: `slide.${st.slideNo}`, detail: 'SmartArt（dgm）无法确定性提取' });
  }
  if (hasOle) {
    ctx.issues.push({ code: 'UNSUPPORTED_CONSTRUCT', anchor: `slide.${st.slideNo}`, detail: 'OLE 嵌入对象无法确定性提取' });
  }
  if (tbl) {
    st.tableCounter += 1;
    const anchor = `slide.${st.slideNo}.tbl.${st.tableCounter}`;
    const text = renderMarkdownTable(tableRows(tbl));
    if (text.trim() !== '') {
      st.blocks.push(setHidden({ anchor, kind: 'table', text }, st.hidden));
      st.tableAnchors.push(anchor);
    }
    return;
  }
  if (!hasChart && !hasDiagram && !hasOle) {
    ctx.issues.push({ code: 'UNSUPPORTED_CONSTRUCT', anchor: `slide.${st.slideNo}`, detail: '不支持的图形框内容' });
  }
}

function walkSpTree(container, ctx, st) {
  for (const child of childElements(container)) {
    switch (child.local) {
      case 'sp':
        ctx.shapeCount += 1;
        if (ctx.shapeCount > ctx.maxShapes) throw new TooLargeError('形状数超过上限');
        handleShape(child, ctx, st);
        break;
      case 'pic':
        ctx.shapeCount += 1;
        if (ctx.shapeCount > ctx.maxShapes) throw new TooLargeError('形状数超过上限');
        handlePic(child, ctx, st);
        break;
      case 'graphicFrame':
        ctx.shapeCount += 1;
        if (ctx.shapeCount > ctx.maxShapes) throw new TooLargeError('形状数超过上限');
        handleGraphicFrame(child, ctx, st);
        break;
      case 'grpSp':
        ctx.shapeCount += 1;
        if (ctx.shapeCount > ctx.maxShapes) throw new TooLargeError('形状数超过上限');
        walkSpTree(child, ctx, st);
        break;
      case 'cxnSp':
        ctx.shapeCount += 1;
        if (ctx.shapeCount > ctx.maxShapes) throw new TooLargeError('形状数超过上限');
        break;
      case 'contentPart':
        ctx.shapeCount += 1;
        if (ctx.shapeCount > ctx.maxShapes) throw new TooLargeError('形状数超过上限');
        ctx.issues.push({ code: 'UNSUPPORTED_CONSTRUCT', anchor: `slide.${st.slideNo}`, detail: 'contentPart（墨迹/嵌入内容）无法确定性提取' });
        break;
      case 'AlternateContent': {
        const choice = childElements(child, 'Choice')[0] ?? childElements(child, 'Fallback')[0];
        if (choice) walkSpTree(choice, ctx, st);
        break;
      }
      default:
        break;
    }
  }
}

function notesText(root) {
  const paras = [];
  for (const p of descendants(root, 'p')) {
    let line = '';
    for (const a of childElements(p)) {
      if (a.local === 'r' || a.local === 'fld') {
        for (const t of descendants(a, 't')) line += textContent(t);
      } else if (a.local === 'br') {
        line += '\n';
      } else if (a.local === 't') {
        line += textContent(a);
      }
    }
    if (line.trim() !== '') paras.push(line.trim());
  }
  return paras.join('\n');
}

function handleNotes(root, ctx, st) {
  const notesTextValue = notesText(root);
  if (notesTextValue === '') return;
  const anchor = `slide.${st.slideNo}.notes`;
  st.blocks.push(setHidden({ anchor, kind: 'notes', text: notesTextValue }, st.hidden));
  st.notesAnchor = anchor;
}

function buildNormalized(slideStates, blocksBySlide) {
  const lines = [];
  for (const st of slideStates) {
    const blocks = blocksBySlide.get(st.slideNo) ?? [];
    if (blocks.length === 0) continue;
    lines.push(`## 幻灯片 ${st.slideNo}`);
    for (const b of blocks) {
      if (b.kind === 'heading') lines.push(`### ${b.text}`);
      else if (b.kind === 'text') lines.push(b.text);
      else if (b.kind === 'table') lines.push(b.text);
      else if (b.kind === 'image') lines.push(`![${(b.text ?? '').replace(/\]/g, '\\]')}](${b.image.path})`);
      else if (b.kind === 'notes') lines.push(`> 备注：${b.text.replace(/\n/g, '\n> ')}`);
    }
    lines.push('');
  }
  if (lines.length === 0) return null;
  return `${lines.join('\n').trimEnd()}\n`;
}

/**
 * Extract a PPTX package.
 *
 * @param {Buffer|Uint8Array} input
 * @param {{sourceId?:string, extractedAt?:string, limits?:{maxFileBytes?:number, maxSlides?:number, maxShapes?:number, maxEntries?:number, maxEntryBytes?:number, maxTotalBytes?:number, maxCompressionRatio?:number}}} [options]
 */
export function extractPptx(input, { sourceId = 'S001', extractedAt, limits = {} } = {}) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input ?? []);
  const maxFileBytes = limits.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const maxSlides = limits.maxSlides ?? PPTX_LIMITS.maxSlides;
  const maxShapes = limits.maxShapes ?? PPTX_LIMITS.maxShapes;
  if (buf.length > maxFileBytes) {
    return failedResult(
      sourceId,
      [{ code: 'TOO_LARGE', detail: `文件大小 ${buf.length} 字节超过上限 ${maxFileBytes} 字节；请分片或改用技能提取` }],
      extractedAt,
    );
  }
  if (isOleMagic(buf)) {
    return failedResult(
      sourceId,
      [{ code: 'ENCRYPTED', detail: 'PPTX 实为 OLE 复合容器（加密的 OOXML 或旧版二进制误命名），无法内置解包' }],
      extractedAt,
    );
  }
  if (!isZipMagic(buf)) {
    return failedResult(sourceId, [{ code: 'CORRUPT_ARCHIVE', detail: 'PPTX 不是合法的 ZIP 归档（损坏或非 OOXML）' }], extractedAt);
  }
  let zip;
  try {
    zip = readZip(buf, limits);
  } catch (err) {
    if (err instanceof ZipError) {
      if (err.code === 'ENCRYPTED') return failedResult(sourceId, [{ code: 'ENCRYPTED', detail: 'PPTX ZIP 条目已加密' }], extractedAt);
      if (err.code === 'ZIP_BOMB') return failedResult(sourceId, [{ code: 'ZIP_BOMB', detail: err.message }], extractedAt);
      if (err.code === 'TOO_LARGE') return failedResult(sourceId, [{ code: 'TOO_LARGE', detail: `${err.message}；请分片或改用技能提取` }], extractedAt);
      return failedResult(sourceId, [{ code: 'CORRUPT_ARCHIVE', detail: `PPTX 归档损坏：${err.message}` }], extractedAt);
    }
    throw err;
  }

  const ctx = {
    sourceId,
    zip,
    issues: [],
    blocks: [],
    images: [],
    imagePathByKey: new Map(),
    usedImageFiles: new Set(),
    slideRels: new Map(),
    slidePath: '',
    shapeCount: 0,
    maxShapes,
  };
  const presBytes = zip.read('ppt/presentation.xml');
  if (presBytes === null) {
    return failedResult(sourceId, [{ code: 'CORRUPT_ARCHIVE', detail: 'PPTX 缺少 ppt/presentation.xml' }], extractedAt);
  }
  const presDecoded = tryDecodeUtf8(presBytes);
  if (!presDecoded.ok) {
    return failedResult(sourceId, [{ code: 'INVALID_UTF8', detail: 'ppt/presentation.xml 不是合法 UTF-8' }], extractedAt);
  }
  let presRoot;
  try {
    presRoot = parseXml(presDecoded.text);
  } catch (err) {
    if (err instanceof XmlError && err.code === 'DOCTYPE_FORBIDDEN') {
      return failedResult(
        sourceId,
        [{ code: 'UNSUPPORTED_DTD', detail: 'ppt/presentation.xml 含 <!DOCTYPE/<!ENTITY 声明，已拒绝解析（不处理 DTD/外部实体）' }],
        extractedAt,
      );
    }
    return failedResult(
      sourceId,
      [{ code: 'CORRUPT_ARCHIVE', detail: `ppt/presentation.xml 解析失败：${err?.message ?? err}` }],
      extractedAt,
    );
  }
  const presRels = parseRels(zip, 'ppt/_rels/presentation.xml.rels', ctx.issues);
  const sldIdLst = firstChild(presRoot, 'sldIdLst');
  const sldIds = sldIdLst ? childElements(sldIdLst, 'sldId') : [];
  if (sldIds.length === 0) {
    return failedResult(sourceId, [{ code: 'EMPTY_SOURCE', detail: 'PPTX 不含任何幻灯片' }], extractedAt);
  }
  if (sldIds.length > maxSlides) {
    return failedResult(
      sourceId,
      [{ code: 'TOO_LARGE', detail: `幻灯片数 ${sldIds.length} 超过上限 ${maxSlides}；请分片或改用技能提取` }],
      extractedAt,
    );
  }

  const slideStates = [];
  const blocksBySlide = new Map();
  try {
    for (let idx = 0; idx < sldIds.length; idx += 1) {
      const slideNo = idx + 1;
      const sldId = sldIds[idx];
      const rid = attr(sldId, 'r:id') ?? attr(sldId, 'id');
      const rel = rid ? presRels.get(String(rid)) : undefined;
      if (!rel) {
        return failedResult(
          sourceId,
          [{ code: 'CORRUPT_ARCHIVE', detail: `presentation 引用了不存在的关系：${rid ?? '(missing)'}` }],
          extractedAt,
        );
      }
      const slidePath = resolveRelTarget('ppt/presentation.xml', rel.target);
      if (!slidePath || !slidePath.startsWith('ppt/')) {
        return failedResult(sourceId, [{ code: 'CORRUPT_ARCHIVE', detail: `幻灯片路径非法：${rel.target}` }], extractedAt);
      }
      const slideBytes = zip.read(slidePath);
      if (slideBytes === null) {
        return failedResult(sourceId, [{ code: 'CORRUPT_ARCHIVE', detail: `幻灯片部件缺失：${slidePath}` }], extractedAt);
      }
      const decoded = tryDecodeUtf8(slideBytes);
      if (!decoded.ok) {
        return failedResult(sourceId, [{ code: 'INVALID_UTF8', detail: `幻灯片 ${slidePath} 不是合法 UTF-8` }], extractedAt);
      }
      let root;
      try {
        root = parseXml(decoded.text);
      } catch (err) {
        if (err instanceof XmlError && err.code === 'DOCTYPE_FORBIDDEN') {
          ctx.issues.push({
            code: 'UNSUPPORTED_DTD',
            anchor: `slide.${slideNo}`,
            detail: `幻灯片 ${slidePath} 含 <!DOCTYPE/<!ENTITY 声明，已拒绝解析`,
          });
          slideStates.push(makeSlideState(slideNo, false));
          blocksBySlide.set(slideNo, []);
          continue;
        }
        return failedResult(
          sourceId,
          [{ code: 'CORRUPT_ARCHIVE', detail: `幻灯片 ${slidePath} 解析失败：${err?.message ?? err}` }],
          extractedAt,
        );
      }
      const hidden = attr(root, 'show') === '0' || String(attr(root, 'show') ?? '').toLowerCase() === 'false';
      const st = makeSlideState(slideNo, hidden);
      ctx.slideRels = parseRels(zip, relsPathFor(slidePath), ctx.issues);
      ctx.slidePath = slidePath;
      const spTree = firstDescendant(root, 'spTree');
      if (!spTree) {
        ctx.issues.push({ code: 'MISSING_PART', anchor: `slide.${slideNo}`, detail: `幻灯片 ${slidePath} 缺少 p:spTree` });
      } else {
        walkSpTree(spTree, ctx, st);
      }
      // Speaker notes (via slide relationship of type notesSlide).
      let notesRel = null;
      for (const r of ctx.slideRels.values()) {
        if (r.type.endsWith('/notesSlide') || /notesSlide/i.test(r.target)) {
          notesRel = r;
          break;
        }
      }
      if (notesRel) {
        if (notesRel.external) {
          ctx.issues.push({ code: 'UNSUPPORTED_CONSTRUCT', anchor: `slide.${slideNo}`, detail: '备注为外部关系，未内嵌' });
        } else {
          const notesPath = resolveRelTarget(slidePath, notesRel.target);
          if (!notesPath || !notesPath.startsWith('ppt/')) {
            ctx.issues.push({ code: 'MISSING_PART', anchor: `slide.${slideNo}`, detail: `备注路径非法：${notesRel.target}` });
          } else {
            const nBytes = zip.read(notesPath);
            if (nBytes === null) {
              ctx.issues.push({ code: 'MISSING_PART', anchor: `slide.${slideNo}`, detail: `备注部件缺失：${notesPath}` });
            } else {
              const nDecoded = tryDecodeUtf8(nBytes);
              if (!nDecoded.ok) {
                ctx.issues.push({ code: 'INVALID_UTF8', anchor: `slide.${slideNo}`, detail: `备注 ${notesPath} 不是合法 UTF-8` });
              } else {
                try {
                  const nRoot = parseXml(nDecoded.text);
                  handleNotes(nRoot, ctx, st);
                } catch (err) {
                  if (err instanceof XmlError && err.code === 'DOCTYPE_FORBIDDEN') {
                    ctx.issues.push({ code: 'UNSUPPORTED_DTD', anchor: `slide.${slideNo}`, detail: `备注 ${notesPath} 含 DOCTYPE，已拒绝解析` });
                  } else {
                    ctx.issues.push({ code: 'INVALID_XML', anchor: `slide.${slideNo}`, detail: `备注 ${notesPath} 解析失败：${err?.message ?? err}` });
                  }
                }
              }
            }
          }
        }
      }
      slideStates.push(st);
      blocksBySlide.set(slideNo, st.blocks);
      for (const b of st.blocks) ctx.blocks.push(b);
    }
  } catch (err) {
    if (err instanceof TooLargeError) {
      return failedResult(
        sourceId,
        [{ code: 'TOO_LARGE', detail: `形状数超过上限 ${maxShapes}；请分片或改用技能提取` }],
        extractedAt,
      );
    }
    throw err;
  }

  const slides = slideStates.map((st) => {
    const anchors = [];
    for (const b of st.blocks) {
      if (!anchors.includes(b.anchor)) anchors.push(b.anchor);
    }
    return {
      slideNo: st.slideNo,
      title: st.title,
      anchors,
      notesAnchor: st.notesAnchor,
      imageAnchors: st.imageAnchors,
      tableAnchors: st.tableAnchors,
    };
  });

  const status = ctx.issues.length > 0 ? 'partial' : ctx.blocks.length > 0 ? 'ok' : 'failed';
  const issues = ctx.issues.slice();
  if (status === 'failed') issues.push({ code: 'EMPTY_SOURCE', detail: 'PPTX 未提取到任何文本或图片' });
  const normalized = status === 'failed' ? null : buildNormalized(slideStates, blocksBySlide);
  return {
    sourceId,
    extractor: PPTX_EXTRACTOR,
    tool: PPTX_TOOL,
    kind: 'pptx',
    status,
    issues,
    blocks: ctx.blocks,
    normalized,
    slides,
    images: ctx.images,
    stats: {
      blocks: ctx.blocks.length,
      images: ctx.images.length,
      slides: slides.length,
      shapes: ctx.shapeCount,
    },
    extractedAt: toIsoNow(extractedAt),
  };
}

/** Serialize slides.jsonl for a PPTX extraction. */
export function serializeSlides(slides) {
  return jsonlText(slides);
}
