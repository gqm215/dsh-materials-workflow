/**
 * Extraction contract, registration and integrity (PR-08, spec §9.2 / §9.3 /
 * §6.4.1 `extraction-complete` / `extraction-integrity`).
 *
 * Two paths:
 * 1. Built-in extractors (md/txt/docx/pptx): engine computes the result and
 *    writes `extraction/<S>/{meta.json,blocks.jsonl,normalized.md,slides.jsonl,images/}`
 *    plus the engine-owned index row (`registeredBy:'engine'`).
 * 2. Skill/tool extraction (pdf/html/OCR/image) and model conversion of
 *    unsupported sources: the agent writes `extraction/<S>/*`; this module
 *    validates structure/anchors/hashes and produces the index row
 *    (`registeredBy:'stage:extract'`, written by the engine on extract submit).
 *
 * `register*` functions only write `extraction/index.jsonl`; unregistered
 * extraction does not count (spec §9.2.3).
 */

import { mkdir, readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { MaterialsError } from '../errors.js';
import { writeFileAtomic } from '../fsx.js';
import { detectFormat, EXTRACTOR_BY_KIND, EXTRACTOR_IDS, FORMAL_KINDS, isBuiltinKind, UNSUPPORTED_KIND } from './detect.js';
import {
  extractionDirRel,
  jsonlText,
  jsonText,
  sha256Hex,
  toIsoNow,
  tryDecodeUtf8,
} from './util.js';

export const EXTRACTION_META_KIND = 'materials-workflow/extraction-meta';
export const BLOCK_KINDS = Object.freeze(['heading', 'text', 'list', 'table', 'notes', 'image', 'question']);
export const EXTRACTION_STATUSES = Object.freeze(['ok', 'partial', 'low_quality', 'doubtful', 'failed']);
export const NON_OK_STATUSES = Object.freeze(['partial', 'low_quality', 'doubtful', 'failed']);
export const SKILL_EXTRACTORS = Object.freeze(['skill:pdf', 'skill:html', 'skill:ocr', 'skill:image', 'model-converted']);

/* -------------------------------------------------------------------------- */
/* Anchors                                                                    */
/* -------------------------------------------------------------------------- */

const ANCHOR_RE = Object.freeze({
  md: /^L([1-9]\d*)-L([1-9]\d*)$/,
  txt: /^L([1-9]\d*)-L([1-9]\d*)$/,
  docx: /^(?:para|tbl|img)\.[1-9]\d*$/,
  pptx: /^slide\.[1-9]\d*(?:\.notes|\.tbl\.[1-9]\d*|\.img\.[1-9]\d*)?$/,
  pdf: /^p\.[1-9]\d*$/,
  html: /^block\.[1-9]\d*$/,
  image: /^(?:img\.[1-9]\d*|p\.[1-9]\d*)$/,
});

export const ANCHOR_KINDS_BY_SOURCE = Object.freeze({
  md: ['md'],
  txt: ['txt'],
  docx: ['docx'],
  pptx: ['pptx'],
  pdf: ['pdf'],
  html: ['html'],
  image: ['image'],
  unsupported: ['md', 'txt', 'docx', 'pptx', 'pdf', 'html', 'image'],
});

/** True when `anchor` is syntactically valid for a source kind (§6.3.1). */
export function isValidAnchor(kind, anchor) {
  if (typeof anchor !== 'string') return false;
  const kinds = ANCHOR_KINDS_BY_SOURCE[kind] ?? [];
  for (const k of kinds) {
    const re = ANCHOR_RE[k];
    if (!re.test(anchor)) continue;
    if (k === 'md' || k === 'txt') {
      const m = re.exec(anchor);
      if (Number(m[1]) <= Number(m[2])) return true;
      continue;
    }
    return true;
  }
  return false;
}

/** Anchor kinds accepted for a source kind (used for messages/tests). */
export function anchorKindsFor(kind) {
  return ANCHOR_KINDS_BY_SOURCE[kind] ?? [];
}

/** Anchor must belong to the kind's anchor syntax (throws for unknown kinds). */
export function assertAnchor(kind, anchor) {
  if (!isValidAnchor(kind, anchor)) {
    throw new MaterialsError('INVALID_ARGUMENT', {
      message: `锚点 ${JSON.stringify(anchor)} 不符合来源 kind=${kind} 的语法（允许：${anchorKindsFor(kind).join(', ')}）`,
      details: { kind, anchor },
    });
  }
}

/** Quote normalization (§6.3.1): NFKC -> strip zero-width -> collapse whitespace -> trim. */
export function normalizeQuote(text) {
  return String(text ?? '')
    .normalize('NFKC')
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Deterministic substring quote match (no fuzzy/semantic matching). */
export function quoteMatches(quote, blockText) {
  const q = normalizeQuote(quote);
  if (q === '') return false;
  return normalizeQuote(blockText).includes(q);
}

/* -------------------------------------------------------------------------- */
/* Structure validation                                                       */
/* -------------------------------------------------------------------------- */

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function err(list, field, message, extra = {}) {
  list.push({ field, message, ...extra });
}

/**
 * Validate a blocks array against the §9.2.1 contract.
 * @returns {{ok:boolean, errors:Array<{index?:number, field:string, message:string}>}}
 */
export function validateBlocks(blocks, { kind, allowEmpty = false } = {}) {
  const errors = [];
  if (!Array.isArray(blocks)) {
    err(errors, 'blocks', 'blocks 必须是数组');
    return { ok: false, errors };
  }
  if (blocks.length === 0 && !allowEmpty) {
    err(errors, 'blocks', 'blocks 不能为空（failed 状态除外）');
  }
  blocks.forEach((b, i) => {
    const f = (name) => `blocks[${i}].${name}`;
    if (!isPlainObject(b)) {
      err(errors, f(''), 'block 必须是对象', { index: i });
      return;
    }
    if (!isValidAnchor(kind, b.anchor)) {
      err(errors, f('anchor'), `锚点 ${JSON.stringify(b.anchor)} 不符合来源 kind=${kind} 的语法（允许：${anchorKindsFor(kind).join(', ')}）`, { index: i });
    }
    if (!BLOCK_KINDS.includes(b.kind)) {
      err(errors, f('kind'), `block.kind 非法：${JSON.stringify(b.kind)}（允许：${BLOCK_KINDS.join('|')}）`, { index: i });
    }
    if (typeof b.text !== 'string') {
      err(errors, f('text'), 'block.text 必须是字符串（图片可为空串）', { index: i });
    }
    if (b.level !== undefined) {
      if (!Number.isInteger(b.level) || b.level < 1 || b.level > 3) {
        err(errors, f('level'), 'block.level 必须是 1..3 的整数', { index: i });
      }
      if (b.kind !== 'heading') {
        err(errors, f('level'), '仅 heading 块可以有 level', { index: i });
      }
    }
    if (b.kind === 'heading' && b.level === undefined) {
      // `level` is optional in the schema; keep it allowed for external/skill
      // producers but note that built-in extractors always set it.
    }
    if (b.kind === 'image') {
      if (!isPlainObject(b.image)) {
        err(errors, f('image'), 'image 块必须带 image 对象', { index: i });
      } else {
        if (typeof b.image.path !== 'string' || b.image.path.length === 0) {
          err(errors, f('image.path'), 'image.path 必须是非空字符串', { index: i });
        }
        if (b.image.sha256 !== undefined && !/^[0-9a-f]{64}$/.test(String(b.image.sha256))) {
          err(errors, f('image.sha256'), 'image.sha256 必须是 64 位小写十六进制', { index: i });
        }
      }
    }
    if (b.attrs !== undefined && !isPlainObject(b.attrs)) {
      err(errors, f('attrs'), 'block.attrs 必须是对象', { index: i });
    }
  });
  return { ok: errors.length === 0, errors };
}

/** Anchor set from blocks (deduplicated, first-seen order). */
export function anchorsOfBlocks(blocks) {
  const set = new Set();
  for (const b of blocks ?? []) {
    if (b && typeof b.anchor === 'string') set.add(b.anchor);
  }
  return set;
}

/** Kind summary `{kinds:[...]}` for index `blocks.anchors`. */
export function anchorKindsSummary(blocks) {
  const kinds = [];
  for (const b of blocks ?? []) {
    if (b && typeof b.kind === 'string' && !kinds.includes(b.kind)) kinds.push(b.kind);
  }
  return { kinds };
}

function validateSlides(slides, { kind, errors }) {
  if (slides === undefined || slides === null) return;
  if (kind !== 'pptx') {
    err(errors, 'slides', '仅 pptx 来源可以有 slides.jsonl');
    return;
  }
  if (!Array.isArray(slides)) {
    err(errors, 'slides', 'slides 必须是数组');
    return;
  }
  slides.forEach((s, i) => {
    const f = (name) => `slides[${i}].${name}`;
    if (!isPlainObject(s)) {
      err(errors, f(''), 'slides 条目必须是对象');
      return;
    }
    if (!Number.isInteger(s.slideNo) || s.slideNo < 1) err(errors, f('slideNo'), 'slideNo 必须是正整数');
    if (typeof s.title !== 'string') err(errors, f('title'), 'title 必须是字符串');
    for (const key of ['anchors', 'imageAnchors', 'tableAnchors']) {
      if (!Array.isArray(s[key]) || s[key].some((a) => typeof a !== 'string')) {
        err(errors, f(key), `${key} 必须是字符串数组`);
      }
    }
    if (s.notesAnchor !== null && s.notesAnchor !== undefined && typeof s.notesAnchor !== 'string') {
      err(errors, f('notesAnchor'), 'notesAnchor 必须是字符串或 null');
    }
  });
}

/**
 * Validate a skill/model-written meta.json (structure only).
 * @returns {{ok:boolean, errors:Array<{field:string, message:string}>}}
 */
export function validateExtractionMeta(meta, { sourceId, kind } = {}) {
  const errors = [];
  const f = (name) => `meta.${name}`;
  if (!isPlainObject(meta)) {
    return { ok: false, errors: [{ field: 'meta', message: 'meta.json 必须是对象' }] };
  }
  if (meta.schemaVersion !== 2) err(errors, f('schemaVersion'), 'schemaVersion 必须为 2');
  if (meta.kind !== EXTRACTION_META_KIND) err(errors, f('kind'), `kind 必须为 ${EXTRACTION_META_KIND}`);
  if (sourceId !== undefined && meta.sourceId !== sourceId) {
    err(errors, f('sourceId'), `sourceId 应为 ${sourceId}，实际 ${JSON.stringify(meta.sourceId)}`);
  }
  if (typeof meta.extractor !== 'string' || !EXTRACTOR_IDS.includes(meta.extractor)) {
    err(errors, f('extractor'), `extractor 非法：${JSON.stringify(meta.extractor)}（允许：${EXTRACTOR_IDS.join(', ')}）`);
  } else if (kind !== undefined) {
    const expected = EXTRACTOR_BY_KIND[kind];
    if (isBuiltinKind(kind)) {
      if (meta.extractor !== expected) {
        err(errors, f('extractor'), `内置来源 ${kind} 的 extractor 必须为 ${expected}（由引擎提取），实际 ${meta.extractor}`);
      }
    } else if (kind === UNSUPPORTED_KIND) {
      if (meta.extractor !== 'model-converted') {
        err(errors, f('extractor'), `unsupported 来源仅允许 extractor=model-converted，实际 ${meta.extractor}`);
      }
    } else if (meta.extractor.startsWith('builtin-')) {
      err(errors, f('extractor'), `技能提取来源 ${kind} 不得声明内置 extractor ${meta.extractor}`);
    }
  }
  if (!isPlainObject(meta.tool) || typeof meta.tool.name !== 'string' || meta.tool.name.trim() === '') {
    err(errors, f('tool.name'), 'tool.name 必须是非空字符串（无法得知版本时 version 记 "unknown"）');
  } else if (meta.tool.version !== undefined && typeof meta.tool.version !== 'string') {
    err(errors, f('tool.version'), 'tool.version 必须是字符串');
  }
  if (!EXTRACTION_STATUSES.includes(meta.status)) {
    err(errors, f('status'), `status 非法：${JSON.stringify(meta.status)}（允许：${EXTRACTION_STATUSES.join('|')}）`);
  }
  if (!Array.isArray(meta.issues)) {
    err(errors, f('issues'), 'issues 必须是数组');
  } else {
    meta.issues.forEach((issue, i) => {
      if (!isPlainObject(issue) || typeof issue.code !== 'string' || issue.code.trim() === '') {
        err(errors, `meta.issues[${i}].code`, 'issue 必须带非空 code');
      } else if (issue.detail !== undefined && typeof issue.detail !== 'string') {
        err(errors, `meta.issues[${i}].detail`, 'issue.detail 必须是字符串');
      }
    });
    if (meta.status !== 'ok' && meta.issues.length === 0) {
      err(errors, f('issues'), `status=${meta.status} 时必须在 issues 中说明原因`);
    }
  }
  if (!isPlainObject(meta.stats)) err(errors, f('stats'), 'stats 必须是对象');
  if (typeof meta.extractedAt !== 'string' || meta.extractedAt.trim() === '') {
    err(errors, f('extractedAt'), 'extractedAt 必须是非空 ISO 时间字符串');
  }
  if (meta.extractor === 'model-converted') {
    if (!isPlainObject(meta.convertedFrom)) {
      err(errors, f('convertedFrom'), 'model-converted 必须在 meta.convertedFrom 记录 {source, tool, command?}');
    } else {
      if (typeof meta.convertedFrom.source !== 'string' || meta.convertedFrom.source.trim() === '') {
        err(errors, f('convertedFrom.source'), 'convertedFrom.source 必须是非空字符串（原始来源路径/哈希）');
      }
      if (typeof meta.convertedFrom.tool !== 'string' || meta.convertedFrom.tool.trim() === '') {
        err(errors, f('convertedFrom.tool'), 'convertedFrom.tool 必须是非空字符串');
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

/* -------------------------------------------------------------------------- */
/* File helpers                                                               */
/* -------------------------------------------------------------------------- */

async function readFileMaybe(file) {
  try {
    return await readFile(file);
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

function parseJsonl(text) {
  const rows = [];
  const lines = String(text).split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (line === '') continue;
    try {
      rows.push(JSON.parse(line));
    } catch (e) {
      const error = new Error(`JSONL 第 ${i + 1} 行无法解析：${e.message}`);
      error.line = i + 1;
      throw error;
    }
  }
  return rows;
}

async function listFilesRecursive(dir, base = dir) {
  const out = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (err && err.code === 'ENOENT') return out;
    throw err;
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await listFilesRecursive(abs, base)));
    } else if (entry.isFile()) {
      out.push(abs);
    }
  }
  return out;
}

function failure(code, detail, extra = {}) {
  return { code, detail, ...extra };
}

/* -------------------------------------------------------------------------- */
/* Built-in artifacts writer                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Write built-in extraction artifacts under `extraction/<S>/`.
 * Returns hash facts used to build the index row.
 */
export async function writeExtractionArtifacts({ runDir, sourceId, result }) {
  const relDir = extractionDirRel(sourceId);
  const absDir = path.join(runDir, relDir);
  await mkdir(path.join(absDir, 'images'), { recursive: true });
  const meta = {
    schemaVersion: 2,
    kind: EXTRACTION_META_KIND,
    sourceId,
    extractor: result.extractor,
    tool: result.tool,
    status: result.status,
    issues: result.issues,
    stats: result.stats,
    extractedAt: result.extractedAt,
  };
  if (result.convertedFrom) meta.convertedFrom = result.convertedFrom;
  const metaText = jsonText(meta);
  const blocksText = jsonlText(result.blocks);
  let slidesText = null;
  if (result.slides !== null && result.slides !== undefined) slidesText = jsonlText(result.slides);

  const metaPath = `${relDir}/meta.json`;
  const blocksPath = `${relDir}/blocks.jsonl`;
  const normalizedPath = `${relDir}/normalized.md`;
  let slidesPath = null;

  await writeFileAtomic(path.join(runDir, metaPath), metaText);
  await writeFileAtomic(path.join(runDir, blocksPath), blocksText);
  let normalized = null;
  if (result.normalized !== null && result.normalized !== undefined) {
    const normalizedText = String(result.normalized);
    await writeFileAtomic(path.join(runDir, normalizedPath), normalizedText);
    normalized = { path: normalizedPath, sha256: sha256Hex(normalizedText) };
  }
  let slidesSha256;
  if (slidesText !== null) {
    slidesPath = `${relDir}/slides.jsonl`;
    await writeFileAtomic(path.join(runDir, slidesPath), slidesText);
    slidesSha256 = sha256Hex(slidesText);
  }
  const images = [];
  for (const img of result.images ?? []) {
    const relPath = img.path && img.path.startsWith('extraction/') ? img.path : `${relDir}/${img.path}`;
    await writeFileAtomic(path.join(runDir, relPath), img.data);
    images.push({ path: relPath, sha256: img.sha256, bytes: img.data.length, ...(img.anchor ? { anchor: img.anchor } : {}) });
  }
  return {
    meta,
    metaPath,
    metaSha256: sha256Hex(metaText),
    blocks: {
      path: blocksPath,
      sha256: sha256Hex(blocksText),
      count: result.blocks.length,
      anchors: anchorKindsSummary(result.blocks),
    },
    normalized,
    ...(slidesPath ? { slides: { path: slidesPath, sha256: slidesSha256 } } : {}),
    images,
  };
}

/* -------------------------------------------------------------------------- */
/* Index I/O                                                                  */
/* -------------------------------------------------------------------------- */

/** Read `extraction/index.jsonl`; returns `{rows, errors}` (missing file = empty). */
export async function readExtractionIndex(runDir) {
  const file = path.join(runDir, 'extraction', 'index.jsonl');
  const bytes = await readFileMaybe(file);
  if (bytes === null) return { rows: [], errors: [], exists: false };
  const decoded = tryDecodeUtf8(bytes);
  if (!decoded.ok) {
    return { rows: [], errors: [{ file: 'extraction/index.jsonl', message: 'index.jsonl 不是合法 UTF-8' }], exists: true };
  }
  try {
    const rows = parseJsonl(decoded.text);
    return { rows, errors: [], exists: true };
  } catch (e) {
    return { rows: [], errors: [{ file: 'extraction/index.jsonl', message: e.message }], exists: true };
  }
}

/**
 * Insert/replace the index row for a source (engine-owned index).
 * Keeps registration order; replaces an existing row for the same sourceId.
 */
export async function upsertExtractionIndex(runDir, row) {
  if (!row || typeof row.sourceId !== 'string') {
    throw new MaterialsError('INVALID_ARGUMENT', { message: 'upsertExtractionIndex 需要带 sourceId 的登记行' });
  }
  const { rows, errors } = await readExtractionIndex(runDir);
  if (errors.length > 0) {
    throw new MaterialsError('INVALID_JSON', { message: `extraction/index.jsonl 损坏：${errors[0].message}` });
  }
  const idx = rows.findIndex((r) => r && r.sourceId === row.sourceId);
  if (idx >= 0) rows[idx] = row;
  else rows.push(row);
  const file = path.join(runDir, 'extraction', 'index.jsonl');
  await writeFileAtomic(file, jsonlText(rows));
  return row;
}

/** Build the engine index row for a built-in extraction result. */
export function buildBuiltinIndexRow({ source, sourceId, result, written, now }) {
  const sid = sourceId ?? source.sourceId;
  return {
    sourceId: sid,
    path: source.path ?? '',
    sha256: source.sha256 ?? '',
    bytes: source.bytes ?? 0,
    kind: result.kind,
    extractor: result.extractor,
    tool: result.tool,
    status: result.status,
    issues: result.issues,
    blocks: written.blocks,
    metaSha256: written.metaSha256,
    normalized: written.normalized,
    ...(written.slides ? { slidesSha256: written.slides.sha256 } : {}),
    images: written.images,
    registeredAt: toIsoNow(now),
    registeredBy: 'engine',
    ...(result.convertedFrom ? { convertedFrom: result.convertedFrom } : {}),
  };
}

/* -------------------------------------------------------------------------- */
/* Skill extraction contract                                                  */
/* -------------------------------------------------------------------------- */

function resolveImageRef(sourceId, imagePath) {
  const p = String(imagePath ?? '').replace(/\\/g, '/');
  if (p.startsWith('extraction/')) return p;
  if (p.startsWith('images/')) return `extraction/${sourceId}/${p}`;
  if (p.startsWith('/')) return null;
  return `extraction/${sourceId}/${p}`;
}

/**
 * Validate agent-written skill/conversion artifacts and build the index row.
 * Does not write the index (use `registerSkillExtraction` for that).
 *
 * @param {{runDir:string, source:{sourceId:string, path?:string, sha256?:string, bytes?:number, kind?:string}, now?:string}} args
 * @returns {Promise<{ok:boolean, row?:object, failures:Array<{code:string, detail:string}>}>}
 */
export async function buildSkillExtractionRow({ runDir, source, now }) {
  const failures = [];
  const sourceId = source?.sourceId ?? source?.id;
  if (typeof sourceId !== 'string' || !/^S\d{3,}$/.test(sourceId)) {
    return { ok: false, failures: [failure('EXTRACTION_INCOMPLETE', `sourceId 非法：${JSON.stringify(sourceId)}`)] };
  }
  let kind = source.kind;
  if (!kind && source.path) kind = detectFormat({ path: source.path }).kind;
  if (!kind || !(FORMAL_KINDS.includes(kind) || kind === UNSUPPORTED_KIND)) {
    return { ok: false, failures: [failure('EXTRACTION_INCOMPLETE', `source.kind 非法：${JSON.stringify(kind)}`)] };
  }
  const relDir = extractionDirRel(sourceId);
  const absDir = path.join(runDir, relDir);
  let dirStat = null;
  try {
    dirStat = await stat(absDir);
  } catch {
    dirStat = null;
  }
  if (!dirStat || !dirStat.isDirectory()) {
    return { ok: false, failures: [failure('EXTRACTION_INCOMPLETE', `缺少提取目录 ${relDir}/`)] };
  }

  const metaBytes = await readFileMaybe(path.join(absDir, 'meta.json'));
  if (metaBytes === null) {
    return { ok: false, failures: [failure('EXTRACTION_INCOMPLETE', `缺少 ${relDir}/meta.json（未登记 = 未提取）`)] };
  }
  const metaDecoded = tryDecodeUtf8(metaBytes);
  if (!metaDecoded.ok) {
    return { ok: false, failures: [failure('EXTRACTION_INCOMPLETE', `${relDir}/meta.json 不是合法 UTF-8`)] };
  }
  let meta;
  try {
    meta = JSON.parse(metaDecoded.text);
  } catch (e) {
    return { ok: false, failures: [failure('EXTRACTION_INCOMPLETE', `${relDir}/meta.json 无法解析：${e.message}`)] };
  }
  const metaValidation = validateExtractionMeta(meta, { sourceId, kind });
  for (const e of metaValidation.errors) failures.push(failure('EXTRACTION_INCOMPLETE', `${e.field}: ${e.message}`));
  if (metaValidation.errors.length > 0) return { ok: false, failures };

  // blocks.jsonl
  const blocksBytes = await readFileMaybe(path.join(absDir, 'blocks.jsonl'));
  let blocks = null;
  let blocksSha256;
  if (blocksBytes !== null) {
    const decoded = tryDecodeUtf8(blocksBytes);
    if (!decoded.ok) {
      failures.push(failure('EXTRACTION_INCOMPLETE', `${relDir}/blocks.jsonl 不是合法 UTF-8`));
    } else {
      try {
        blocks = parseJsonl(decoded.text);
        blocksSha256 = sha256Hex(blocksBytes);
      } catch (e) {
        failures.push(failure('EXTRACTION_INCOMPLETE', `${relDir}/blocks.jsonl 非法：${e.message}`));
      }
    }
  }
  const isFailed = meta.status === 'failed';
  if (blocks === null) {
    if (!isFailed) failures.push(failure('EXTRACTION_INCOMPLETE', `缺少 ${relDir}/blocks.jsonl（仅 failed 状态可省略）`));
  } else {
    const v = validateBlocks(blocks, { kind, allowEmpty: isFailed });
    for (const e of v.errors) failures.push(failure('EXTRACTION_INCOMPLETE', `blocks: ${e.field} ${e.message}`));
    if (blocks.length === 0 && !isFailed) {
      failures.push(failure('EXTRACTION_INCOMPLETE', 'blocks.jsonl 为空：非 failed 状态至少需要 1 个块'));
    }
    if (isPlainObject(meta.stats) && meta.stats.blocks !== undefined && meta.stats.blocks !== blocks.length) {
      failures.push(failure('EXTRACTION_INCOMPLETE', `meta.stats.blocks=${meta.stats.blocks} 与 blocks.jsonl 实际 ${blocks.length} 不一致`));
    }
    // Referenced images must exist and match sha when declared.
    for (let i = 0; i < (blocks ?? []).length; i += 1) {
      const b = blocks[i];
      if (!isPlainObject(b) || b.kind !== 'image' || !isPlainObject(b.image)) continue;
      if (!b.image.path) continue;
      const resolved = resolveImageRef(sourceId, b.image.path);
      if (!resolved) {
        failures.push(failure('EXTRACTION_INCOMPLETE', `blocks[${i}].image.path 非法：${b.image.path}`));
        continue;
      }
      const imgBytes = await readFileMaybe(path.join(runDir, resolved));
      if (imgBytes === null) {
        failures.push(failure('EXTRACTION_INCOMPLETE', `blocks[${i}].image.path 指向的图片不存在：${resolved}`));
        continue;
      }
      if (b.image.sha256 && sha256Hex(imgBytes) !== b.image.sha256) {
        failures.push(failure('EXTRACTION_INCOMPLETE', `blocks[${i}].image.sha256 与图片实际哈希不符：${resolved}`));
      }
    }
  }

  // slides.jsonl (pptx only)
  const slidesBytes = await readFileMaybe(path.join(absDir, 'slides.jsonl'));
  let slidesSha256;
  if (slidesBytes !== null) {
    const decoded = tryDecodeUtf8(slidesBytes);
    if (!decoded.ok) {
      failures.push(failure('EXTRACTION_INCOMPLETE', `${relDir}/slides.jsonl 不是合法 UTF-8`));
    } else {
      try {
        const slides = parseJsonl(decoded.text);
        const slideErrors = [];
        validateSlides(slides, { kind, errors: slideErrors });
        for (const e of slideErrors) failures.push(failure('EXTRACTION_INCOMPLETE', `slides: ${e.field} ${e.message}`));
        if (kind !== 'pptx') failures.push(failure('EXTRACTION_INCOMPLETE', `kind=${kind} 的来源不应有 slides.jsonl`));
      } catch (e) {
        failures.push(failure('EXTRACTION_INCOMPLETE', `${relDir}/slides.jsonl 非法：${e.message}`));
      }
    }
    slidesSha256 = sha256Hex(slidesBytes);
  }

  // normalized.md (optional)
  const normalizedBytes = await readFileMaybe(path.join(absDir, 'normalized.md'));
  let normalized = null;
  if (normalizedBytes !== null) {
    const decoded = tryDecodeUtf8(normalizedBytes);
    if (!decoded.ok) failures.push(failure('EXTRACTION_INCOMPLETE', `${relDir}/normalized.md 不是合法 UTF-8`));
    else normalized = { path: `${relDir}/normalized.md`, sha256: sha256Hex(normalizedBytes) };
  }

  // Images directory: hash every file; attach anchors from blocks.
  const imageFiles = await listFilesRecursive(path.join(absDir, 'images'));
  const blockAnchors = new Map();
  for (const b of blocks ?? []) {
    if (b && b.kind === 'image' && b.image && b.image.path) {
      const resolved = resolveImageRef(sourceId, b.image.path);
      if (resolved && !blockAnchors.has(resolved)) blockAnchors.set(resolved, b.anchor);
    }
  }
  const images = [];
  for (const abs of imageFiles) {
    const rel = path.relative(runDir, abs).split(path.sep).join('/');
    const data = await readFile(abs);
    const anchor = blockAnchors.get(rel);
    images.push({ path: rel, sha256: sha256Hex(data), bytes: data.length, ...(anchor ? { anchor } : {}) });
  }
  const referencedImages = new Set();
  for (const b of blocks ?? []) {
    if (b && b.kind === 'image' && b.image && b.image.path) {
      const resolved = resolveImageRef(sourceId, b.image.path);
      if (resolved) referencedImages.add(resolved);
    }
  }
  if (isPlainObject(meta.stats) && meta.stats.images !== undefined && meta.stats.images !== images.length) {
    failures.push(failure('EXTRACTION_INCOMPLETE', `meta.stats.images=${meta.stats.images} 与 images/ 实际 ${images.length} 不一致`));
  }
  if (referencedImages.size > images.length) {
    failures.push(failure('EXTRACTION_INCOMPLETE', `image 块引用了 ${referencedImages.size} 个图片，但 images/ 中只有 ${images.length} 个`));
  }

  if (failures.length > 0) return { ok: false, failures };

  const blocksRecord =
    blocks === null
      ? null
      : {
          path: `${relDir}/blocks.jsonl`,
          sha256: blocksSha256,
          count: blocks.length,
          anchors: anchorKindsSummary(blocks),
        };
  const row = {
    sourceId,
    path: source.path ?? '',
    sha256: source.sha256 ?? '',
    bytes: source.bytes ?? 0,
    kind,
    extractor: meta.extractor,
    tool: meta.tool,
    status: meta.status,
    issues: meta.issues,
    blocks: blocksRecord,
    metaSha256: sha256Hex(metaBytes),
    normalized,
    ...(slidesSha256 ? { slidesSha256 } : {}),
    images,
    registeredAt: toIsoNow(now),
    registeredBy: 'stage:extract',
    ...(meta.convertedFrom ? { convertedFrom: meta.convertedFrom } : {}),
  };
  return { ok: true, row, failures: [] };
}

/**
 * Validate + register an agent-written extraction (skill/model-converted).
 * Returns `{ok, row?, failures}`; the index is only written when valid.
 */
export async function registerSkillExtraction({ runDir, source, now }) {
  const built = await buildSkillExtractionRow({ runDir, source, now });
  if (!built.ok) return built;
  await upsertExtractionIndex(runDir, built.row);
  return built;
}

/* -------------------------------------------------------------------------- */
/* Integrity                                                                  */
/* -------------------------------------------------------------------------- */

async function checkFileHash(runDir, relPath, expectedSha, label, sourceId, files, mismatches) {
  files.count += 1;
  const abs = path.join(runDir, relPath);
  const bytes = await readFileMaybe(abs);
  if (bytes === null) {
    mismatches.push({ sourceId, path: relPath, kind: label, expected: expectedSha ?? null, actual: null, reason: 'missing' });
    return null;
  }
  const actual = sha256Hex(bytes);
  if (expectedSha !== undefined && expectedSha !== null && actual !== expectedSha) {
    mismatches.push({ sourceId, path: relPath, kind: label, expected: expectedSha, actual, reason: 'sha256-mismatch' });
  }
  return { bytes, actual };
}

/**
 * Recompute and compare every hashed artifact of one index row.
 * @returns {Promise<{ok:boolean, files:number, mismatches:Array<object>}>}
 */
export async function verifyExtractionIndexRow({ runDir, row }) {
  const files = { count: 0 };
  const mismatches = [];
  const sourceId = row?.sourceId;
  if (!row || typeof sourceId !== 'string' || !/^S\d{3,}$/.test(sourceId)) {
    return { ok: false, files: 0, mismatches: [{ sourceId: String(sourceId), path: null, kind: 'row', reason: 'invalid-source-id' }] };
  }
  const relDir = extractionDirRel(sourceId);
  // meta.json
  const meta = await checkFileHash(runDir, `${relDir}/meta.json`, row.metaSha256, 'meta', sourceId, files, mismatches);
  if (meta) {
    const decoded = tryDecodeUtf8(meta.bytes);
    if (decoded.ok) {
      try {
        const parsed = JSON.parse(decoded.text);
        if (parsed.sourceId !== sourceId) {
          mismatches.push({ sourceId, path: `${relDir}/meta.json`, kind: 'meta', reason: 'sourceId-mismatch', expected: sourceId, actual: parsed.sourceId });
        }
      } catch {
        mismatches.push({ sourceId, path: `${relDir}/meta.json`, kind: 'meta', reason: 'invalid-json' });
      }
    } else {
      mismatches.push({ sourceId, path: `${relDir}/meta.json`, kind: 'meta', reason: 'invalid-utf8' });
    }
  }
  // blocks.jsonl
  if (row.blocks !== null && row.blocks !== undefined) {
    if (!isPlainObject(row.blocks) || typeof row.blocks.path !== 'string') {
      mismatches.push({ sourceId, path: null, kind: 'blocks', reason: 'invalid-row-block-record' });
    } else {
      const b = await checkFileHash(runDir, row.blocks.path, row.blocks.sha256, 'blocks', sourceId, files, mismatches);
      if (b) {
        const decoded = tryDecodeUtf8(b.bytes);
        if (!decoded.ok) {
          mismatches.push({ sourceId, path: row.blocks.path, kind: 'blocks', reason: 'invalid-utf8' });
        } else {
          try {
            const parsed = parseJsonl(decoded.text);
            if (row.blocks.count !== undefined && parsed.length !== row.blocks.count) {
              mismatches.push({ sourceId, path: row.blocks.path, kind: 'blocks', reason: 'count-mismatch', expected: row.blocks.count, actual: parsed.length });
            }
            const kinds = anchorKindsSummary(parsed).kinds;
            if (isPlainObject(row.blocks.anchors) && Array.isArray(row.blocks.anchors.kinds)) {
              const expectedKinds = row.blocks.anchors.kinds;
              if (JSON.stringify(expectedKinds) !== JSON.stringify(kinds)) {
                mismatches.push({ sourceId, path: row.blocks.path, kind: 'blocks', reason: 'anchors-mismatch', expected: expectedKinds, actual: kinds });
              }
            }
          } catch (e) {
            mismatches.push({ sourceId, path: row.blocks.path, kind: 'blocks', reason: 'invalid-jsonl', detail: e.message });
          }
        }
      }
    }
  } else if (row.status !== 'failed') {
    mismatches.push({ sourceId, path: null, kind: 'blocks', reason: 'blocks-missing-without-failed' });
  }
  // normalized.md
  if (row.normalized !== null && row.normalized !== undefined) {
    if (!isPlainObject(row.normalized) || typeof row.normalized.path !== 'string') {
      mismatches.push({ sourceId, path: null, kind: 'normalized', reason: 'invalid-row-normalized-record' });
    } else {
      await checkFileHash(runDir, row.normalized.path, row.normalized.sha256, 'normalized', sourceId, files, mismatches);
    }
  }
  // slides.jsonl
  if (row.slidesSha256 !== undefined && row.slidesSha256 !== null) {
    await checkFileHash(runDir, `${relDir}/slides.jsonl`, row.slidesSha256, 'slides', sourceId, files, mismatches);
  }
  // images
  if (Array.isArray(row.images)) {
    for (const img of row.images) {
      if (!isPlainObject(img) || typeof img.path !== 'string') {
        mismatches.push({ sourceId, path: null, kind: 'image', reason: 'invalid-row-image-record' });
        continue;
      }
      const res = await checkFileHash(runDir, img.path, img.sha256, 'image', sourceId, files, mismatches);
      if (res && img.bytes !== undefined && res.bytes.length !== img.bytes) {
        mismatches.push({ sourceId, path: img.path, kind: 'image', reason: 'bytes-mismatch', expected: img.bytes, actual: res.bytes.length });
      }
    }
  }
  return { ok: mismatches.length === 0, files: files.count, mismatches };
}

/**
 * `extraction-integrity`: recompute hashes for every registered source.
 * Empty/missing index or zero hashed files -> failure (§6.4.1).
 */
export async function verifyExtractionIntegrity({ runDir, indexRows } = {}) {
  let rows = indexRows;
  if (rows === undefined) {
    const idx = await readExtractionIndex(runDir);
    rows = idx.rows;
    if (idx.errors.length > 0) {
      return {
        ok: false,
        scope: { files: 0, mismatched: 0 },
        mismatches: [],
        failures: idx.errors.map((e) => failure('EXTRACTION_INCOMPLETE', `${e.file}: ${e.message}`)),
      };
    }
  }
  const mismatches = [];
  let fileCount = 0;
  const seen = new Set();
  for (const row of rows) {
    if (!row || typeof row.sourceId !== 'string') {
      mismatches.push({ sourceId: String(row?.sourceId), path: null, kind: 'row', reason: 'invalid-row' });
      continue;
    }
    if (seen.has(row.sourceId)) {
      mismatches.push({ sourceId: row.sourceId, path: null, kind: 'row', reason: 'duplicate-source-row' });
      continue;
    }
    seen.add(row.sourceId);
    const res = await verifyExtractionIndexRow({ runDir, row });
    fileCount += res.files;
    mismatches.push(...res.mismatches);
  }
  const failures = [];
  if (rows.length === 0) failures.push(failure('EXTRACTION_INCOMPLETE', '提取索引为空：没有任何已登记来源'));
  else if (fileCount === 0) failures.push(failure('EXTRACTION_INCOMPLETE', '没有可复核的提取文件（0 文件）'));
  for (const m of mismatches) {
    failures.push(
      failure(
        'EXTRACTION_INCOMPLETE',
        `提取完整性校验失败：${m.sourceId} ${m.path ?? '(row)'} ${m.reason}${m.expected !== undefined && m.actual !== undefined ? `（期望 ${m.expected}，实际 ${m.actual}）` : ''}`,
        { sourceId: m.sourceId, path: m.path ?? null, reason: m.reason },
      ),
    );
  }
  return {
    ok: failures.length === 0 && mismatches.length === 0,
    scope: { files: fileCount, mismatched: mismatches.length },
    mismatches,
    failures,
  };
}

/* -------------------------------------------------------------------------- */
/* extraction-complete                                                        */
/* -------------------------------------------------------------------------- */

function normalizeManifest(manifest) {
  if (Array.isArray(manifest)) return manifest;
  if (isPlainObject(manifest) && Array.isArray(manifest.sources)) return manifest.sources;
  return [];
}

function normalizeGaps(gaps) {
  if (Array.isArray(gaps)) return gaps;
  if (isPlainObject(gaps) && Array.isArray(gaps.gaps)) return gaps.gaps;
  return null;
}

function unitIdOf(u) {
  return u?.unitId ?? u?.id ?? null;
}

function gapReferencesSource(gap, sourceId, unitIds) {
  if (!isPlainObject(gap)) return false;
  if (gap.sourceId === sourceId || gap.source === sourceId) return true;
  if (Array.isArray(gap.sourceIds) && gap.sourceIds.includes(sourceId)) return true;
  if (gap.unitId && unitIds.has(gap.unitId)) return true;
  if (gap.unit && unitIds.has(gap.unit)) return true;
  if (Array.isArray(gap.unitIds) && gap.unitIds.some((id) => unitIds.has(id))) return true;
  return false;
}

/**
 * `extraction-complete` gate (engine-facing, deterministic).
 *
 * Every manifest source must have an index row with matching sha256; built-in
 * sources must come from builtin-* extractors; skill/converted sources must
 * have valid meta/blocks; failed/low_quality/doubtful sources must map to
 * failed/uncertain units and a gap (when `units` / `gaps` are supplied).
 *
 * @param {{runDir:string, manifest?:Array|{sources:Array}, indexRows?:Array, units?:Array, gaps?:Array|{gaps:Array}}} args
 */
export async function checkExtractionComplete({ runDir, manifest, indexRows, units, gaps } = {}) {
  const failures = [];
  let sources = normalizeManifest(manifest);
  if (manifest === undefined) {
    const manifestBytes = await readFileMaybe(path.join(runDir, '00_intake', 'manifest.jsonl'));
    if (manifestBytes !== null) {
      const decoded = tryDecodeUtf8(manifestBytes);
      if (decoded.ok) {
        try {
          sources = normalizeManifest(parseJsonl(decoded.text));
        } catch (e) {
          failures.push(failure('EXTRACTION_INCOMPLETE', `manifest.jsonl 非法：${e.message}`));
        }
      } else {
        failures.push(failure('EXTRACTION_INCOMPLETE', 'manifest.jsonl 不是合法 UTF-8'));
      }
    }
  }
  let rows = indexRows;
  if (rows === undefined) {
    const idx = await readExtractionIndex(runDir);
    if (idx.errors.length > 0) {
      for (const e of idx.errors) failures.push(failure('EXTRACTION_INCOMPLETE', `${e.file}: ${e.message}`));
    }
    rows = idx.rows;
  }
  const rowBySource = new Map();
  for (const row of rows) {
    if (row && typeof row.sourceId === 'string') {
      if (rowBySource.has(row.sourceId)) failures.push(failure('EXTRACTION_INCOMPLETE', `提取索引中来源 ${row.sourceId} 重复登记`));
      rowBySource.set(row.sourceId, row);
    }
  }

  const scope = { sources: sources.length, ok: 0, partial: 0, lowQuality: 0, doubtful: 0, failed: 0, missing: 0 };
  const allUnits = Array.isArray(units) ? units : null;
  const allGaps = gaps === undefined ? null : normalizeGaps(gaps);

  for (const src of sources) {
    const sourceId = src?.id ?? src?.sourceId;
    if (!sourceId) {
      failures.push(failure('EXTRACTION_INCOMPLETE', 'manifest 来源缺少 id/sourceId'));
      continue;
    }
    const row = rowBySource.get(sourceId);
    if (!row) {
      scope.missing += 1;
      failures.push(failure('EXTRACTION_INCOMPLETE', `来源 ${sourceId} 未登记提取（未登记 = 未提取）`, { sourceId }));
      continue;
    }
    if (src.sha256 && row.sha256 !== src.sha256) {
      failures.push(failure('EXTRACTION_INCOMPLETE', `来源 ${sourceId} 的提取登记 sha256 与 manifest 不一致`, { sourceId }));
    }
    const kind = row.kind ?? src?.kind;
    if (!EXTRACTION_STATUSES.includes(row.status)) {
      failures.push(failure('EXTRACTION_INCOMPLETE', `来源 ${sourceId} 的提取状态非法：${JSON.stringify(row.status)}`, { sourceId }));
      continue;
    }
    if (row.status === 'ok') scope.ok += 1;
    else if (row.status === 'partial') scope.partial += 1;
    else if (row.status === 'low_quality') scope.lowQuality += 1;
    else if (row.status === 'doubtful') scope.doubtful += 1;
    else if (row.status === 'failed') scope.failed += 1;

    // Hash binding: every registered artifact must exist and match.
    const integrity = await verifyExtractionIndexRow({ runDir, row });
    for (const m of integrity.mismatches) {
      failures.push(
        failure('EXTRACTION_INCOMPLETE', `来源 ${sourceId} 提取文件哈希/结构不符：${m.path ?? '(row)'} ${m.reason}`, { sourceId }),
      );
    }

    if (isBuiltinKind(kind)) {
      const expected = EXTRACTOR_BY_KIND[kind];
      if (!String(row.extractor ?? '').startsWith('builtin-') || row.extractor !== expected) {
        failures.push(
          failure('EXTRACTION_INCOMPLETE', `内置来源 ${sourceId}（kind=${kind}）必须由 ${expected} 提取，实际 extractor=${row.extractor}`, { sourceId }),
        );
      }
      if (!row.blocks || !row.metaSha256) {
        failures.push(failure('EXTRACTION_INCOMPLETE', `内置来源 ${sourceId} 缺少 blocks/meta 哈希登记`, { sourceId }));
      }
    } else {
      // Skill or model-converted extraction: validate agent files & row/meta agreement.
      const built = await buildSkillExtractionRow({ runDir, source: { ...src, sourceId, kind, sha256: src.sha256 ?? row.sha256, bytes: src.bytes ?? row.bytes } });
      if (!built.ok) {
        for (const f of built.failures) failures.push(failure('EXTRACTION_INCOMPLETE', `来源 ${sourceId}：${f.detail}`, { sourceId }));
      } else {
        if (built.row.extractor !== row.extractor) {
          failures.push(failure('EXTRACTION_INCOMPLETE', `来源 ${sourceId} 索引 extractor=${row.extractor} 与 meta.extractor=${built.row.extractor} 不一致`, { sourceId }));
        }
        if (built.row.status !== row.status) {
          failures.push(failure('EXTRACTION_INCOMPLETE', `来源 ${sourceId} 索引 status=${row.status} 与 meta.status=${built.row.status} 不一致`, { sourceId }));
        }
        if (built.row.metaSha256 !== row.metaSha256) {
          failures.push(failure('EXTRACTION_INCOMPLETE', `来源 ${sourceId} 索引 metaSha256 与 meta.json 实际不一致`, { sourceId }));
        }
      }
    }

    // failed/low_quality/doubtful must map to failed/uncertain units + gap.
    if (row.status !== 'ok' && row.status !== 'partial') {
      if (allUnits !== null) {
        const affected = allUnits.filter((u) => u && (u.sourceId === sourceId || u.source === sourceId));
        const bad = affected.filter((u) => u.status === 'failed' || u.status === 'uncertain');
        if (bad.length === 0) {
          failures.push(
            failure('EXTRACTION_INCOMPLETE', `来源 ${sourceId} 提取状态为 ${row.status}，但没有 failed/uncertain 单元关联该来源`, { sourceId }),
          );
        }
        if (allGaps !== null) {
          const unitIds = new Set(affected.flatMap((u) => [unitIdOf(u), u.unitId, u.id]).filter(Boolean));
          if (!allGaps.some((g) => gapReferencesSource(g, sourceId, unitIds))) {
            failures.push(
              failure('EXTRACTION_INCOMPLETE', `来源 ${sourceId} 提取状态为 ${row.status}，但缺少关联缺口（gap）`, { sourceId }),
            );
          }
        }
      }
    }
  }

  return { ok: failures.length === 0 && scope.missing === 0, scope, failures };
}

export { failure as extractionFailure };
