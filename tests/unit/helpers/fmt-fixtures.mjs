// Shared fixtures for tests/unit/fmt-*.test.mjs and clean-*.test.mjs (PR-08/09).
// Builds minimal deterministic DOCX/PPTX ZIP packages in memory with zlib
// (no third-party packages, no large binary fixtures checked in).
import { deflateRawSync } from 'node:zlib';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const FIXED_TIME = '2026-12-30T00:00:00.000Z';
export const FIXED_NOW = '2026-12-30T00:00:01.000Z';

export { sha256Hex } from '../../../src/extract/util.js';

/* -------------------------------------------------------------------------- */
/* ZIP writer                                                                 */
/* -------------------------------------------------------------------------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Build a ZIP archive. `entries` is an array of
 * `{name, data: string|Buffer, method?: 0|8, encrypted?: boolean}`.
 */
export function buildZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data), 'utf8');
    const method = entry.method ?? 8;
    const payload = method === 8 ? deflateRawSync(raw) : raw;
    const crc = crc32(raw);
    const flags = 0x0800 | (entry.encrypted ? 0x0001 : 0);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, payload);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + payload.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, cd, eocd]);
}

/* -------------------------------------------------------------------------- */
/* XML helpers                                                                */
/* -------------------------------------------------------------------------- */

export function esc(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export const NS_W =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" ' +
  'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ' +
  'xmlns:v="urn:schemas-microsoft-com:vml" ' +
  'xmlns:o="urn:schemas-microsoft-com:office:office" ' +
  'xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" ' +
  'xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram"';

export function wP(text, { style, outlineLvl, rawRuns, pPrExtra = '' } = {}) {
  const pPrParts = [];
  if (style) pPrParts.push(`<w:pStyle w:val="${esc(style)}"/>`);
  if (outlineLvl !== undefined) pPrParts.push(`<w:outlineLvl w:val="${outlineLvl}"/>`);
  if (pPrExtra) pPrParts.push(pPrExtra);
  const pPr = pPrParts.length ? `<w:pPr>${pPrParts.join('')}</w:pPr>` : '';
  const runs = rawRuns ?? `<w:r><w:t xml:space="preserve">${esc(text)}</w:t></w:r>`;
  return `<w:p>${pPr}${runs}</w:p>`;
}

export function wHeading(text, level = 1) {
  return wP(text, { style: `Heading${level}` });
}

export function wTbl(rows) {
  const trs = rows
    .map(
      (cells) =>
        `<w:tr>${cells
          .map((cell) => `<w:tc><w:tcPr/>${wP(cell)}</w:tc>`)
          .join('')}</w:tr>`,
    )
    .join('');
  return `<w:tbl><w:tblPr/><w:tblGrid/>${trs}</w:tbl>`;
}

export function wDrawing({ relId = 'rId1', descr = '', title = '', name = 'Picture 1' } = {}) {
  const attrs = [`id="1"`, `name="${esc(name)}"`];
  if (descr !== undefined) attrs.push(`descr="${esc(descr)}"`);
  if (title !== undefined) attrs.push(`title="${esc(title)}"`);
  return (
    `<w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="457200"/>` +
    `<wp:docPr ${attrs.join(' ')}/>` +
    `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="${esc(name)}"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="${esc(relId)}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="914400" cy="457200"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
    `</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`
  );
}

export function wStylesXml(styles) {
  // styles: [{id, name, basedOn?, outlineLvl?}]
  const items = styles
    .map((s) => {
      const parts = [`<w:name w:val="${esc(s.name ?? s.id)}"/>`];
      if (s.basedOn) parts.push(`<w:basedOn w:val="${esc(s.basedOn)}"/>`);
      if (s.outlineLvl !== undefined) parts.push(`<w:pPr><w:outlineLvl w:val="${s.outlineLvl}"/></w:pPr>`);
      return `<w:style w:type="paragraph" w:styleId="${esc(s.id)}">${parts.join('')}</w:style>`;
    })
    .join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles ${NS_W}>${items}</w:styles>`;
}

/* -------------------------------------------------------------------------- */
/* DOCX builder                                                               */
/* -------------------------------------------------------------------------- */

export const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

export function tinyPng(tag = '') {
  return Buffer.concat([Buffer.from(TINY_PNG_BASE64, 'base64'), Buffer.from(String(tag), 'utf8')]);
}

/**
 * Build a minimal DOCX package.
 * @param {{body?:string, rawDocument?:string, styles?:string|Array, rels?:Array|string, media?:Record<string,Buffer|string>, headers?:Record<string,string>, footers?:Record<string,string>, footnotes?:string, endnotes?:string, comments?:string, extraEntries?:Array}} args
 */
export function buildDocx({
  body = '',
  rawDocument,
  styles,
  rels,
  media = {},
  headers = {},
  footers = {},
  footnotes,
  endnotes,
  comments,
  extraEntries = [],
} = {}) {
  const entries = [];
  const docXml =
    rawDocument ??
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${NS_W}><w:body>${body}<w:sectPr/></w:body></w:document>`;
  entries.push({ name: 'word/document.xml', data: docXml });
  if (styles !== undefined) {
    entries.push({ name: 'word/styles.xml', data: typeof styles === 'string' ? styles : wStylesXml(styles) });
  }
  if (rels !== undefined) {
    const relsXml =
      typeof rels === 'string'
        ? rels
        : `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels
            .map(
              (r) =>
                `<Relationship Id="${esc(r.id)}" Type="${esc(r.type ?? 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image')}" Target="${esc(r.target)}"${r.external ? ' TargetMode="External"' : ''}/>`,
            )
            .join('')}</Relationships>`;
    entries.push({ name: 'word/_rels/document.xml.rels', data: relsXml });
  }
  for (const [name, data] of Object.entries(media)) {
    entries.push({ name: `word/media/${name}`, data: Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8') });
  }
  for (const [name, inner] of Object.entries(headers)) {
    const file = name.startsWith('word/') ? name : `word/${name}`;
    entries.push({ name: file, data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr ${NS_W}>${inner}</w:hdr>` });
  }
  for (const [name, inner] of Object.entries(footers)) {
    const file = name.startsWith('word/') ? name : `word/${name}`;
    entries.push({ name: file, data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr ${NS_W}>${inner}</w:ftr>` });
  }
  if (footnotes !== undefined) {
    entries.push({
      name: 'word/footnotes.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:footnotes ${NS_W}>${footnotes}</w:footnotes>`,
    });
  }
  if (endnotes !== undefined) {
    entries.push({
      name: 'word/endnotes.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:endnotes ${NS_W}>${endnotes}</w:endnotes>`,
    });
  }
  if (comments !== undefined) {
    entries.push({
      name: 'word/comments.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:comments ${NS_W}>${comments}</w:comments>`,
    });
  }
  entries.push(...extraEntries);
  return buildZip(entries);
}

/* -------------------------------------------------------------------------- */
/* PPTX builder                                                               */
/* -------------------------------------------------------------------------- */

export const NS_P =
  'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" ' +
  'xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram"';

export function pptxSlideXml(bodyXml = '', { show = true } = {}) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld ${NS_P}${show ? '' : ' show="0"'}><p:cSld><p:spTree>${bodyXml}</p:spTree></p:cSld></p:sld>`;
}

export function pptxTextShape(text, { phType, name = 'TextBox 1', id = 2 } = {}) {
  const paras = String(text)
    .split('\n')
    .map((line) => `<a:p><a:r><a:t>${esc(line)}</a:t></a:r></a:p>`)
    .join('');
  const ph = phType ? `<p:ph type="${esc(phType)}"/>` : '';
  return (
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${esc(name)}"/><p:cNvSpPr/><p:nvPr>${ph}</p:nvPr></p:nvSpPr>` +
    `<p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${paras}</p:txBody></p:sp>`
  );
}

export function pptxPic({ relId = 'rId2', descr = '', title = '', name = 'Picture 1', x = 0, y = 0, cx = 914400, cy = 457200 } = {}) {
  const attrs = [`id="5"`, `name="${esc(name)}"`];
  if (descr !== '') attrs.push(`descr="${esc(descr)}"`);
  if (title !== '') attrs.push(`title="${esc(title)}"`);
  return (
    `<p:pic><p:nvPicPr><p:cNvPr ${attrs.join(' ')}/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>` +
    `<p:blipFill><a:blip r:embed="${esc(relId)}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>` +
    `<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`
  );
}

export function pptxTable(rows) {
  const trs = rows
    .map(
      (cells) =>
        `<a:tr h="370840">${cells
          .map(
            (cell) =>
              `<a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>${esc(cell)}</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>`,
          )
          .join('')}</a:tr>`,
    )
    .join('');
  return (
    `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="6" name="Table 1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>` +
    `<p:xfrm><a:off x="0" y="0"/><a:ext cx="1000000" cy="500000"/></p:xfrm>` +
    `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr/><a:tblGrid/>${trs}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`
  );
}

export function pptxChartFrame(relId = 'rIdChart') {
  return (
    `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="7" name="Chart 1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>` +
    `<p:xfrm><a:off x="0" y="0"/><a:ext cx="1000000" cy="500000"/></p:xfrm>` +
    `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="${esc(relId)}"/></a:graphicData></a:graphic></p:graphicFrame>`
  );
}

export function pptxSmartArtFrame() {
  return (
    `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="8" name="Diagram 1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>` +
    `<p:xfrm><a:off x="0" y="0"/><a:ext cx="1000000" cy="500000"/></p:xfrm>` +
    `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/diagram"><dgm:relIds r:dm="rId1" r:lo="rId2" r:qs="rId3" r:cs="rId4"/></a:graphicData></a:graphic></p:graphicFrame>`
  );
}

export function pptxOleFrame() {
  return (
    `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="9" name="Object 1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>` +
    `<p:xfrm><a:off x="0" y="0"/><a:ext cx="1000000" cy="500000"/></p:xfrm>` +
    `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/presentationml/2006/ole"><p:oleObj name="Object" r:id="rIdOle"/></a:graphicData></a:graphic></p:graphicFrame>`
  );
}

export function pptxNotesXml(text) {
  const paras = String(text)
    .split('\n')
    .map((line) => `<a:p><a:r><a:t>${esc(line)}</a:t></a:r></a:p>`)
    .join('');
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:notes ${NS_P}><p:cSld><p:spTree>` +
    `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes Placeholder"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>` +
    `<p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${paras}</p:txBody></p:sp>` +
    `</p:spTree></p:cSld></p:notes>`
  );
}

/**
 * Build a minimal PPTX package.
 * @param {{slides:Array<{body?:string, xml?:string, show?:boolean, rels?:Array<{id:string,target:string,type?:string,external?:boolean}>, notes?:string, notesRelId?:string}>, media?:Record<string,Buffer|string>, presRelsExtra?:Array, extraEntries?:Array}} args
 */
export function buildPptx({ slides, media = {}, extraEntries = [], presentationRelsExtra = [] } = {}) {
  const entries = [];
  const sldIds = slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 1}"/>`).join('');
  const presXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation ${NS_P}>` +
    `<p:sldMasterIdLst/><p:sldIdLst>${sldIds}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`;
  entries.push({ name: 'ppt/presentation.xml', data: presXml });
  const presRels = slides
    .map(
      (_, i) =>
        `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"/>`,
    )
    .concat(
      presentationRelsExtra.map(
        (r) => `<Relationship Id="${esc(r.id)}" Type="${esc(r.type)}" Target="${esc(r.target)}"/>`,
      ),
    )
    .join('');
  entries.push({
    name: 'ppt/_rels/presentation.xml.rels',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${presRels}</Relationships>`,
  });
  slides.forEach((slide, i) => {
    const n = i + 1;
    entries.push({ name: `ppt/slides/slide${n}.xml`, data: slide.xml ?? pptxSlideXml(slide.body ?? '', { show: slide.show !== false }) });
    const rels = [...(slide.rels ?? [])];
    if (slide.notes !== undefined) {
      rels.push({
        id: slide.notesRelId ?? 'rIdNotes',
        type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide',
        target: `../notesSlides/notesSlide${n}.xml`,
      });
      entries.push({ name: `ppt/notesSlides/notesSlide${n}.xml`, data: pptxNotesXml(slide.notes) });
    }
    if (rels.length > 0) {
      entries.push({
        name: `ppt/slides/_rels/slide${n}.xml.rels`,
        data:
          `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
          rels
            .map(
              (r) =>
                `<Relationship Id="${esc(r.id)}" Type="${esc(r.type ?? (r.external ? 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink' : 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image'))}" Target="${esc(r.target)}"${r.external ? ' TargetMode="External"' : ''}/>`,
            )
            .join('') +
          `</Relationships>`,
      });
    }
  });
  for (const [name, data] of Object.entries(media)) {
    entries.push({ name: `ppt/media/${name}`, data: Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8') });
  }
  entries.push(...extraEntries);
  return buildZip(entries);
}

/* -------------------------------------------------------------------------- */
/* Temp dirs / files                                                          */
/* -------------------------------------------------------------------------- */

export function makeTmp(t, prefix = 'mw-fmt-') {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function makeRunDir(t, prefix = 'mw-fmt-run-') {
  const dir = makeTmp(t, prefix);
  return dir;
}

export function writeAt(base, rel, data) {
  const abs = path.join(base, ...rel.split('/'));
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, data);
  return abs;
}

/**
 * Fake child_process.spawn for probing/LaTeX tests. `handler(command, args,
 * options, child)` is called asynchronously and may return
 * `{exitCode?, stdout?, stderr?, error?, onStart?}`; `onStart(child)` runs
 * before output is emitted (e.g. to write a fake PDF). `child.kill()` emits a
 * close event so timeout paths settle quickly.
 */
export function fakeSpawn(handler) {
  return (command, args, options) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.killed = false;
    child.kill = (signal) => {
      if (child.killed) return;
      child.killed = true;
      setImmediate(() => child.emit('close', null, signal ?? 'SIGKILL'));
    };
    setImmediate(async () => {
      try {
        const spec = (await handler(command, args, options, child)) ?? {};
        if (spec.onStart) await spec.onStart(child);
        if (spec.stdout) child.stdout.write(spec.stdout);
        if (spec.stderr) child.stderr.write(spec.stderr);
        if (spec.error) {
          child.emit('error', new Error(spec.error));
          return;
        }
        if (!child.killed) child.emit('close', spec.exitCode ?? 0, spec.signal ?? null);
      } catch (err) {
        child.emit('error', err);
      }
    });
    return child;
  };
}
