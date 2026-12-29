/**
 * Extraction layer facade (PR-08, spec §9.1–§9.3).
 *
 * Public surface (import from `src/extract/index.js`):
 *  - detection: detectFormat, detectFile, isBuiltinKind, isFormalKind, ...
 *  - built-in extractors: extractText, extractDocx, extractPptx,
 *    extractBuiltin, extractToRun
 *  - OOXML primitives: readZip, parseXml (+ helpers)
 *  - contract: validateBlocks, validateExtractionMeta, isValidAnchor,
 *    normalizeQuote, quoteMatches, readExtractionIndex, upsertExtractionIndex,
 *    writeExtractionArtifacts, buildBuiltinIndexRow, buildSkillExtractionRow,
 *    registerSkillExtraction, verifyExtractionIndexRow,
 *    verifyExtractionIntegrity, checkExtractionComplete
 *
 * Built-in extraction is deterministic for a given input; `extractedAt` can
 * be injected (fixed clock) for byte-identical meta across runs.
 */

import {
  detectFile,
  detectFormat,
  EXTRACTOR_BY_KIND,
  EXTRACTOR_IDS,
  FORMAL_KINDS,
  formatLabel,
  BUILTIN_KINDS,
  IMAGE_EXTS,
  isBuiltinKind,
  isFormalKind,
  looksLikeUtf8Text,
  SKILL_KINDS,
  UNSUPPORTED_KIND,
} from './detect.js';
import { extractText, normalizedSha256, parseTextBlocks, serializeBlocks, TEXT_EXTRACTOR } from './text.js';
import { extractDocx, DOCX_EXTRACTOR, renderMarkdownTable, resolveRelTarget, serializeDocxBlocks } from './docx.js';
import { extractPptx, PPTX_EXTRACTOR, PPTX_LIMITS, serializeSlides } from './pptx.js';
import {
  anchorKindsFor,
  anchorKindsSummary,
  anchorsOfBlocks,
  assertAnchor,
  BLOCK_KINDS,
  buildBuiltinIndexRow,
  buildSkillExtractionRow,
  checkExtractionComplete,
  EXTRACTION_META_KIND,
  EXTRACTION_STATUSES,
  extractionFailure,
  isValidAnchor,
  normalizeQuote,
  NON_OK_STATUSES,
  quoteMatches,
  readExtractionIndex,
  registerSkillExtraction,
  SKILL_EXTRACTORS,
  upsertExtractionIndex,
  validateBlocks,
  validateExtractionMeta,
  verifyExtractionIndexRow,
  verifyExtractionIntegrity,
  writeExtractionArtifacts,
} from './contract.js';
import { BUILTIN_VERSION, jsonlText, jsonText, sha256Hex, toIsoNow, tryDecodeUtf8 } from './util.js';

/**
 * Run the built-in deterministic extractor for a built-in kind.
 * Returns `null` for non-built-in kinds (skill/model conversion applies).
 *
 * @param {{bytes:Buffer|Uint8Array|string, kind:string, sourceId?:string, extractedAt?:string, limits?:object}} args
 */
export function extractBuiltin({ bytes, kind, sourceId = 'S001', extractedAt, limits = {} } = {}) {
  let resolvedKind = kind;
  if (!resolvedKind) {
    const buf = typeof bytes === 'string' ? Buffer.from(bytes, 'utf8') : Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes ?? []);
    resolvedKind = detectFormat({ bytes: buf }).kind;
  }
  if (!isBuiltinKind(resolvedKind)) return null;
  switch (resolvedKind) {
    case 'md':
    case 'txt':
      return extractText(bytes, { sourceId, kind: resolvedKind, extractedAt });
    case 'docx': {
      const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes ?? []);
      return extractDocx(buf, { sourceId, extractedAt, limits });
    }
    case 'pptx': {
      const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes ?? []);
      return extractPptx(buf, { sourceId, extractedAt, limits });
    }
    default:
      return null;
  }
}

/**
 * Extract one source into a run directory (built-in kinds only) and register
 * the engine index row. Non-built-in kinds are reported as pending (the agent
 * must extract via skills and call `registerSkillExtraction`).
 *
 * @param {{runDir:string, source:{sourceId?:string, id?:string, path?:string, sha256?:string, bytes?:number|Buffer, kind?:string}, bytes?:Buffer|Uint8Array|string, extractedAt?:string, now?:string, limits?:object}} args
 */
export async function extractToRun({ runDir, source, bytes, extractedAt, now, limits = {} } = {}) {
  const sourceId = source?.sourceId ?? source?.id;
  if (typeof sourceId !== 'string' || sourceId.length === 0) {
    throw new Error('extractToRun 需要 source.sourceId');
  }
  let raw = bytes;
  if (raw === undefined && Buffer.isBuffer(source?.bytes)) raw = source.bytes;
  if (raw === undefined && (typeof source?.content === 'string' || Buffer.isBuffer(source?.content))) raw = source.content;
  if (raw === undefined) raw = Buffer.alloc(0);
  const buf = typeof raw === 'string' ? Buffer.from(raw, 'utf8') : Buffer.isBuffer(raw) ? raw : Buffer.from(raw);

  const detected = detectFormat({ bytes: buf, path: source.path, ext: source.ext });
  const declared = source.kind;
  let kind;
  if (declared && (FORMAL_KINDS.includes(declared) || declared === UNSUPPORTED_KIND)) kind = declared;
  else kind = detected.kind;

  const sha256 = source.sha256 ?? sha256Hex(buf);
  const bytesCount = Buffer.isBuffer(source.bytes) ? source.bytes.length : source.bytes ?? buf.length;
  const sourceInfo = { sourceId, path: source.path ?? '', sha256, bytes: bytesCount, kind };

  if (!isBuiltinKind(kind)) {
    return {
      ok: true,
      registered: false,
      pending: true,
      kind,
      extractor: EXTRACTOR_BY_KIND[kind] ?? null,
      row: null,
      result: null,
      source: sourceInfo,
      detected,
    };
  }

  const result = extractBuiltin({ bytes: buf, kind, sourceId, extractedAt, limits });
  const written = await writeExtractionArtifacts({ runDir, sourceId, result });
  const row = buildBuiltinIndexRow({ source: sourceInfo, sourceId, result, written, now });
  await upsertExtractionIndex(runDir, row);
  return {
    ok: true,
    registered: true,
    pending: false,
    kind,
    extractor: result.extractor,
    row,
    result,
    source: sourceInfo,
    detected,
  };
}

export {
  // detection
  detectFile,
  detectFormat,
  EXTRACTOR_BY_KIND,
  EXTRACTOR_IDS,
  FORMAL_KINDS,
  formatLabel,
  BUILTIN_KINDS,
  IMAGE_EXTS,
  isBuiltinKind,
  isFormalKind,
  looksLikeUtf8Text,
  SKILL_KINDS,
  UNSUPPORTED_KIND,
  // built-in extractors
  extractText,
  extractDocx,
  extractPptx,
  normalizedSha256,
  parseTextBlocks,
  serializeBlocks,
  serializeDocxBlocks,
  serializeSlides,
  renderMarkdownTable,
  resolveRelTarget,
  TEXT_EXTRACTOR,
  DOCX_EXTRACTOR,
  PPTX_EXTRACTOR,
  PPTX_LIMITS,
  // contract
  anchorKindsFor,
  anchorKindsSummary,
  anchorsOfBlocks,
  assertAnchor,
  BLOCK_KINDS,
  buildBuiltinIndexRow,
  buildSkillExtractionRow,
  checkExtractionComplete,
  EXTRACTION_META_KIND,
  EXTRACTION_STATUSES,
  extractionFailure,
  isValidAnchor,
  normalizeQuote,
  NON_OK_STATUSES,
  quoteMatches,
  readExtractionIndex,
  registerSkillExtraction,
  SKILL_EXTRACTORS,
  upsertExtractionIndex,
  validateBlocks,
  validateExtractionMeta,
  verifyExtractionIndexRow,
  verifyExtractionIntegrity,
  writeExtractionArtifacts,
  // util
  BUILTIN_VERSION,
  jsonlText,
  jsonText,
  sha256Hex,
  toIsoNow,
  tryDecodeUtf8,
};
