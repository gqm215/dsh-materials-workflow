/**
 * Deterministic built-in md/txt extraction (PR-08, spec §9.2.2).
 *
 * - UTF-8 only (BOM stripped, invalid UTF-8 -> failed INVALID_UTF8, never guess).
 * - EOL normalized to LF.
 * - Blocks: consecutive non-empty lines until blank line / heading / fence.
 * - Anchors: `L<start>-L<end>` (1-based inclusive line range).
 * - Empty (or whitespace-only) files -> failed EMPTY_SOURCE.
 */

import { BUILTIN_VERSION, jsonlText, normalizeEol, sha256Hex, toIsoNow, tryDecodeUtf8 } from './util.js';

const HEADING_RE = /^ {0,3}(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/;
const HEADING_LOOSE_RE = /^ {0,3}(#{1,6})[ \t]+\S/;
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const LIST_RE = /^ {0,3}(?:[-*+]|\d{1,9}[.)])[ \t]+\S/;

const TEXT_TOOL = Object.freeze({ name: 'dsh-materials-builtin-text', version: BUILTIN_VERSION });
export const TEXT_EXTRACTOR = 'builtin-text';

function failed(sourceId, kind, issues, extractedAt) {
  return {
    sourceId,
    extractor: TEXT_EXTRACTOR,
    tool: TEXT_TOOL,
    kind,
    status: 'failed',
    issues,
    blocks: [],
    normalized: null,
    slides: null,
    images: [],
    stats: { blocks: 0, images: 0, lines: 0 },
    extractedAt: toIsoNow(extractedAt),
  };
}

/**
 * Parse markdown/text into anchored blocks.
 * Returns `{blocks, lineCount}`.
 */
export function parseTextBlocks(text) {
  const normalized = normalizeEol(text);
  const lines = normalized.split('\n');
  // A trailing newline yields a final empty element; it is not a content line.
  const contentLineCount = normalized.endsWith('\n') ? lines.length - 1 : lines.length;
  const blocks = [];
  let i = 0;
  while (i < contentLineCount) {
    const line = lines[i];
    if (line.trim() === '') {
      i += 1;
      continue;
    }
    // Fenced code block: kept as one text block; `#` inside is not a heading.
    const fence = FENCE_OPEN_RE.exec(line);
    if (fence) {
      const marker = fence[1][0];
      const minLen = fence[1].length;
      const start = i;
      i += 1;
      while (i < contentLineCount) {
        const closeRe = new RegExp(`^ {0,3}${marker === '`' ? '`' : '~'}{${minLen},}[ \\t]*$`);
        if (closeRe.test(lines[i])) {
          i += 1;
          break;
        }
        i += 1;
      }
      const end = i - 1;
      const raw = lines.slice(start, end + 1);
      blocks.push({
        anchor: `L${start + 1}-L${end + 1}`,
        kind: 'text',
        text: raw.join('\n').trim(),
        attrs: { fenced: true },
      });
      continue;
    }
    // ATX heading (single-line block).
    const heading = HEADING_RE.exec(line);
    if (heading && heading[2].trim() !== '') {
      const rawLevel = heading[1].length;
      const level = Math.min(rawLevel, 3);
      const block = {
        anchor: `L${i + 1}-L${i + 1}`,
        kind: 'heading',
        level,
        text: heading[2].trim(),
      };
      if (rawLevel > 3) block.attrs = { headingLevel: rawLevel };
      blocks.push(block);
      i += 1;
      continue;
    }
    // Normal block: consecutive non-empty lines until blank line / heading / fence.
    const start = i;
    const listLike = LIST_RE.test(line);
    i += 1;
    while (i < contentLineCount) {
      const next = lines[i];
      if (next.trim() === '') break;
      if (HEADING_LOOSE_RE.test(next)) break;
      if (FENCE_OPEN_RE.test(next)) break;
      i += 1;
    }
    const end = i - 1;
    const raw = lines.slice(start, end + 1);
    const body = raw.join('\n').trim();
    if (body === '') continue;
    blocks.push({
      anchor: `L${start + 1}-L${end + 1}`,
      kind: listLike ? 'list' : 'text',
      text: body,
    });
  }
  return { blocks, lineCount: contentLineCount, normalized };
}

/**
 * Extract markdown/txt bytes.
 *
 * @param {Buffer|Uint8Array|string} input
 * @param {{sourceId?:string, kind?:'md'|'txt', extractedAt?:string}} [options]
 */
export function extractText(input, { sourceId = 'S001', kind = 'md', extractedAt } = {}) {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : Buffer.isBuffer(input) ? input : Buffer.from(input ?? []);
  const decoded = tryDecodeUtf8(buf);
  if (!decoded.ok) {
    return failed(
      sourceId,
      kind,
      [{ code: 'INVALID_UTF8', detail: '文件不是合法的 UTF-8 文本；不猜编码（可转换为 UTF-8 后重新登记）' }],
      extractedAt,
    );
  }
  const text = decoded.text;
  const normalizedBody = normalizeEol(text);
  if (normalizedBody.trim() === '') {
    return failed(
      sourceId,
      kind,
      [{ code: 'EMPTY_SOURCE', detail: '文件为空或仅含空白字符' }],
      extractedAt,
    );
  }
  const { blocks, lineCount } = parseTextBlocks(normalizedBody);
  if (blocks.length === 0) {
    return failed(
      sourceId,
      kind,
      [{ code: 'EMPTY_SOURCE', detail: '文件为空或仅含空白字符' }],
      extractedAt,
    );
  }
  const normalized = normalizedBody.endsWith('\n') ? normalizedBody : `${normalizedBody}\n`;
  return {
    sourceId,
    extractor: TEXT_EXTRACTOR,
    tool: TEXT_TOOL,
    kind,
    status: 'ok',
    issues: [],
    blocks,
    normalized,
    slides: null,
    images: [],
    stats: { blocks: blocks.length, images: 0, lines: lineCount },
    extractedAt: toIsoNow(extractedAt),
  };
}

/** Serialize blocks for `blocks.jsonl`; exported for the run writer and tests. */
export function serializeBlocks(blocks) {
  return jsonlText(blocks);
}

/** SHA-256 of normalized text (helper for deterministic assertions). */
export function normalizedSha256(normalized) {
  return sha256Hex(normalized ?? '');
}
