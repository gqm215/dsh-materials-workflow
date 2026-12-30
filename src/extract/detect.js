/**
 * Input format detection (PR-08, spec §9.1 / REQ-FMT-01).
 *
 * Detection uses extension + content probing (OLE / ZIP / PDF magic).
 * Formal inputs: md/txt, pdf, docx, pptx, html/htm, images.
 * Everything else (xlsx/csv/audio/video/legacy .ppt/.doc ...) is `unsupported`:
 * it does not block start; the model may convert it and register the result
 * as `model-converted` (see contract.js).
 *
 * No third-party packages; pure/synchronous when bytes are supplied.
 */

import { readFile } from 'node:fs/promises';
import { bareExt, isOleMagic, isPdfMagic, isZipMagic, tryDecodeUtf8 } from './util.js';

export const UNSUPPORTED_KIND = 'unsupported';

/** Formal source kinds recorded in manifest/index. */
export const FORMAL_KINDS = Object.freeze(['md', 'txt', 'pdf', 'docx', 'pptx', 'html', 'image']);

/** Kinds extracted deterministically by the engine (spec §9.2.2). */
export const BUILTIN_KINDS = Object.freeze(['md', 'txt', 'docx', 'pptx']);

/** Kinds extracted by agent skills/tools (spec §9.2.3). */
export const SKILL_KINDS = Object.freeze(['pdf', 'html', 'image']);

/** Image extensions recognized as formal image inputs. */
export const IMAGE_EXTS = Object.freeze(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tif', 'tiff']);

/** Extractor id per source kind (spec §9.2.1). `null` = model conversion. */
export const EXTRACTOR_BY_KIND = Object.freeze({
  md: 'builtin-text',
  txt: 'builtin-text',
  docx: 'builtin-docx',
  pptx: 'builtin-pptx',
  pdf: 'skill:pdf',
  html: 'skill:html',
  image: 'skill:ocr',
  unsupported: null,
});

/** All extractor ids allowed in index/meta. */
export const EXTRACTOR_IDS = Object.freeze([
  'builtin-text',
  'builtin-docx',
  'builtin-pptx',
  'skill:pdf',
  'skill:html',
  'skill:ocr',
  'skill:image',
  'model-converted',
]);

/** Formal / legacy / unsupported extension table. */
const EXT_TABLE = Object.freeze({
  md: { kind: 'md', formal: true, builtin: true },
  markdown: { kind: 'md', formal: true, builtin: true },
  txt: { kind: 'txt', formal: true, builtin: true },
  docx: { kind: 'docx', formal: true, builtin: true },
  pptx: { kind: 'pptx', formal: true, builtin: true },
  pdf: { kind: 'pdf', formal: true, builtin: false },
  html: { kind: 'html', formal: true, builtin: false },
  htm: { kind: 'html', formal: true, builtin: false },
  png: { kind: 'image', formal: true, builtin: false, imageType: 'png' },
  jpg: { kind: 'image', formal: true, builtin: false, imageType: 'jpg' },
  jpeg: { kind: 'image', formal: true, builtin: false, imageType: 'jpeg' },
  webp: { kind: 'image', formal: true, builtin: false, imageType: 'webp' },
  gif: { kind: 'image', formal: true, builtin: false, imageType: 'gif' },
  bmp: { kind: 'image', formal: true, builtin: false, imageType: 'bmp' },
  tif: { kind: 'image', formal: true, builtin: false, imageType: 'tif' },
  tiff: { kind: 'image', formal: true, builtin: false, imageType: 'tiff' },
  // Non-formal inputs (kept as unsupported; model conversion allowed).
  ppt: { kind: 'unsupported', formal: false, legacyPpt: true, hint: '旧版 .ppt 非内置格式：请另存为 .pptx 后作为新来源，或由模型转换并登记' },
  doc: { kind: 'unsupported', formal: false, hint: '旧版 .doc 非内置格式：请另存为 .docx 后作为新来源，或由模型转换并登记' },
  xls: { kind: 'unsupported', formal: false, hint: 'xls 非正式输入：可由模型转换为受支持格式后登记' },
  xlsx: { kind: 'unsupported', formal: false, hint: 'xlsx 非正式输入：可由模型转换为受支持格式后登记' },
  csv: { kind: 'unsupported', formal: false, hint: 'csv 非正式输入：可由模型转换为受支持格式后登记' },
  odt: { kind: 'unsupported', formal: false, hint: 'odt 非正式输入：可由模型转换为受支持格式后登记' },
  ods: { kind: 'unsupported', formal: false, hint: 'ods 非正式输入：可由模型转换为受支持格式后登记' },
  odp: { kind: 'unsupported', formal: false, hint: 'odp 非正式输入：可由模型转换为受支持格式后登记' },
  zip: { kind: 'unsupported', formal: false, hint: 'zip 非正式输入：解压后逐个登记，或由模型转换' },
  rar: { kind: 'unsupported', formal: false, hint: '压缩包非正式输入：解压后逐个登记' },
  '7z': { kind: 'unsupported', formal: false, hint: '压缩包非正式输入：解压后逐个登记' },
  mp3: { kind: 'unsupported', formal: false, hint: '音频非正式输入：可由模型转写后登记' },
  wav: { kind: 'unsupported', formal: false, hint: '音频非正式输入：可由模型转写后登记' },
  m4a: { kind: 'unsupported', formal: false, hint: '音频非正式输入：可由模型转写后登记' },
  mp4: { kind: 'unsupported', formal: false, hint: '视频非正式输入：可由模型转写后登记' },
  mov: { kind: 'unsupported', formal: false, hint: '视频非正式输入：可由模型转写后登记' },
  mkv: { kind: 'unsupported', formal: false, hint: '视频非正式输入：可由模型转写后登记' },
  json: { kind: 'unsupported', formal: false, hint: 'json 非正式输入，无法作为素材；可转换后登记' },
  xml: { kind: 'unsupported', formal: false, hint: 'xml 非正式输入，无法作为素材；可转换后登记' },
});

function result(partial) {
  return {
    kind: UNSUPPORTED_KIND,
    ext: '',
    formal: false,
    builtin: false,
    extractor: null,
    container: null,
    encrypted: false,
    legacyPpt: false,
    magicMismatch: false,
    imageType: null,
    hint: '',
    detectionMethod: 'extension',
    ...partial,
  };
}

function sniffImage(bytes) {
  if (!bytes || bytes.length < 4) return null;
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg';
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'gif';
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) return 'bmp';
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'webp';
  }
  if (
    bytes.length >= 4 &&
    ((bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00) ||
      (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a))
  ) {
    return 'tiff';
  }
  return null;
}

/** True when bytes look like plain UTF-8 text (no NUL, few control chars). */
export function looksLikeUtf8Text(bytes) {
  if (!bytes || bytes.length === 0) return false;
  if (bytes.includes(0x00)) return false;
  const res = tryDecodeUtf8(bytes);
  if (!res.ok) return false;
  // Reject binary-ish control characters (allow tab/LF/CR/FF).
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000B\u000E-\u001F\u007F]/.test(res.text)) return false;
  return true;
}

/**
 * Detect the source format from bytes and/or a file name.
 *
 * @param {{bytes?: Buffer|Uint8Array, path?: string, ext?: string}} input
 * @returns {ReturnType<typeof result>}
 */
export function detectFormat({ bytes, path: filePath, ext: explicitExt } = {}) {
  const buf = bytes === undefined ? null : Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  const ext = bareExt(explicitExt !== undefined ? explicitExt : (filePath ?? ''));
  const table = EXT_TABLE[ext];

  if (table && table.kind !== 'unsupported') {
    const base = {
      ...table,
      ext,
      extractor: EXTRACTOR_BY_KIND[table.kind] ?? null,
      detectionMethod: 'extension',
    };
    if (buf !== null && buf.length > 0) {
      if (table.kind === 'docx' || table.kind === 'pptx') {
        const zip = isZipMagic(buf);
        const ole = isOleMagic(buf);
        if (ole) {
          return result({
            ...base,
            formal: true,
            builtin: true,
            container: 'ole',
            encrypted: true,
            magicMismatch: true,
            detectionMethod: 'extension+magic',
            hint: 'OOXML 文件实际为 OLE 复合容器（加密的 OOXML 或旧版二进制误命名）；内置提取将失败 ENCRYPTED',
          });
        }
        if (zip) {
          return result({ ...base, container: 'zip', detectionMethod: 'extension+magic' });
        }
        return result({
          ...base,
          container: 'unknown',
          magicMismatch: true,
          detectionMethod: 'extension+magic',
          hint: '扩展名声明为 OOXML，但内容不是 ZIP；内置提取将失败 CORRUPT_ARCHIVE',
        });
      }
      if (table.kind === 'pdf') {
        const pdf = isPdfMagic(buf);
        return result({
          ...base,
          container: pdf ? 'pdf' : 'unknown',
          magicMismatch: !pdf,
          detectionMethod: 'extension+magic',
        });
      }
      if (table.kind === 'image') {
        const sniffed = sniffImage(buf);
        return result({
          ...base,
          container: sniffed ? 'image' : 'unknown',
          magicMismatch: sniffed === null,
          detectionMethod: 'extension+magic',
        });
      }
      if (table.kind === 'md' || table.kind === 'txt') {
        if (isOleMagic(buf) || isZipMagic(buf) || isPdfMagic(buf)) {
          return result({
            ...base,
            kind: UNSUPPORTED_KIND,
            formal: false,
            builtin: false,
            extractor: null,
            container: isZipMagic(buf) ? 'zip' : isOleMagic(buf) ? 'ole' : 'pdf',
            magicMismatch: true,
            detectionMethod: 'extension+magic',
            hint: '文本扩展名但内容为二进制/归档魔数；作为 unsupported 处理，可转换后登记',
          });
        }
        return result({ ...base, container: 'text', detectionMethod: 'extension+magic' });
      }
      if (table.kind === 'html') {
        return result({ ...base, container: 'text', detectionMethod: 'extension+magic' });
      }
    }
    return result({ ...base, detectionMethod: 'extension' });
  }

  if (table && table.kind === 'unsupported') {
    return result({
      ext,
      formal: false,
      legacyPpt: Boolean(table.legacyPpt),
      hint: table.hint ?? '非正式输入：可由模型转换为受支持格式后登记',
      detectionMethod: 'extension',
      container: ext === 'ppt' || ext === 'doc' || ext === 'xls' ? 'ole' : null,
    });
  }

  // No extension: try strict UTF-8 text; otherwise unsupported (spec §9.1).
  if (ext === '') {
    if (buf !== null && looksLikeUtf8Text(buf)) {
      return result({
        kind: 'txt',
        ext: '',
        formal: true,
        builtin: true,
        extractor: 'builtin-text',
        container: 'text',
        detectionMethod: 'content',
      });
    }
    return result({
      ext: '',
      formal: false,
      hint: '无扩展名且内容不是 UTF-8 文本：作为 unsupported 处理，可转换后登记',
      detectionMethod: 'content',
      container: buf === null ? null : 'unknown',
    });
  }

  // Unknown extension: unsupported (content sniffing only for magic mismatch hints).
  return result({
    ext,
    formal: false,
    container: buf === null ? null : isZipMagic(buf) ? 'zip' : isOleMagic(buf) ? 'ole' : isPdfMagic(buf) ? 'pdf' : sniffImage(buf) ? 'image' : 'unknown',
    hint: `不支持的扩展名 .${ext}：作为 unsupported 处理，可由模型转换后登记`,
    detectionMethod: 'extension',
  });
}

/** Convenience: detect from a file path, probing its first bytes (whole file if extensionless). */
export async function detectFile(filePath) {
  const ext = bareExt(filePath);
  if (ext === '') {
    const bytes = await readFile(filePath);
    return detectFormat({ bytes, path: filePath });
  }
  const { open } = await import('node:fs/promises');
  const fh = await open(filePath, 'r');
  try {
    const head = Buffer.alloc(64);
    const { bytesRead } = await fh.read(head, 0, head.length, 0);
    return detectFormat({ bytes: head.subarray(0, bytesRead), path: filePath });
  } finally {
    await fh.close();
  }
}

/** True when a source kind is extracted deterministically by the engine. */
export function isBuiltinKind(kind) {
  return BUILTIN_KINDS.includes(kind);
}

/** True when the kind is a formal input kind. */
export function isFormalKind(kind) {
  return FORMAL_KINDS.includes(kind);
}

/** Human-readable format label (used in cards/reports). */
export function formatLabel(kind) {
  switch (kind) {
    case 'md':
      return 'Markdown';
    case 'txt':
      return '纯文本';
    case 'docx':
      return 'Word 文档（docx）';
    case 'pptx':
      return '演示文稿（pptx）';
    case 'pdf':
      return 'PDF';
    case 'html':
      return 'HTML';
    case 'image':
      return '图片（OCR）';
    default:
      return '非正式输入（需转换）';
  }
}
