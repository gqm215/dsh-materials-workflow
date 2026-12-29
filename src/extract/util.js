/**
 * Small shared helpers for the extraction layer (PR-08).
 * Only Node built-ins; no third-party packages.
 */

import { createHash } from 'node:crypto';

/** Built-in extractor/tool version recorded in meta/index (spec §9.2.1). */
export const BUILTIN_VERSION = '0.2.0';

/** SHA-256 hex digest of a string (UTF-8) or bytes. */
export function sha256Hex(data) {
  const h = createHash('sha256');
  if (typeof data === 'string') h.update(data, 'utf8');
  else h.update(data);
  return h.digest('hex');
}

/** First 8 hex chars of a sha256 hex digest (image file name prefix). */
export function sha8(hex) {
  return String(hex).slice(0, 8);
}

/** True when bytes start with the OLE compound-file magic (D0CF11E0A1B11AE1). */
export function isOleMagic(bytes) {
  if (!bytes || bytes.length < 8) return false;
  return (
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0 &&
    bytes[4] === 0xa1 &&
    bytes[5] === 0xb1 &&
    bytes[6] === 0x1a &&
    bytes[7] === 0xe1
  );
}

/** True when bytes start with a ZIP local-file / empty-archive / spanned signature. */
export function isZipMagic(bytes) {
  if (!bytes || bytes.length < 4) return false;
  return (
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    ((bytes[2] === 0x03 && bytes[3] === 0x04) ||
      (bytes[2] === 0x05 && bytes[3] === 0x06) ||
      (bytes[2] === 0x07 && bytes[3] === 0x08))
  );
}

/** True when bytes start with `%PDF-`. */
export function isPdfMagic(bytes) {
  if (!bytes || bytes.length < 5) return false;
  return (
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  );
}

/**
 * Strict UTF-8 decode (fatal, no BOM guessing). Returns `{ok:true,text}` or
 * `{ok:false, error}`; callers map failure to `INVALID_UTF8` (spec §9.2.2).
 */
export function tryDecodeUtf8(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes ?? []);
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let text = decoder.decode(buf);
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    return { ok: true, text };
  } catch (err) {
    return { ok: false, error: err };
  }
}

/** Strict UTF-8 decode that throws a plain Error with `.code='INVALID_UTF8'`. */
export function decodeUtf8Strict(bytes) {
  const res = tryDecodeUtf8(bytes);
  if (!res.ok) {
    const err = new Error('输入不是合法的 UTF-8 文本');
    err.code = 'INVALID_UTF8';
    throw err;
  }
  return res.text;
}

/** Normalize EOL to LF (CRLF and lone CR). */
export function normalizeEol(text) {
  return String(text).replace(/\r\n?/g, '\n');
}

/**
 * Convert an arbitrary path/extension to a lower-case bare extension.
 * `'A/B/Deck.PPTX'` -> `'pptx'`; `'.md'` -> `'md'`; `''` -> `''`.
 */
export function bareExt(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (!raw) return '';
  const last = raw.split(/[\\/]/).pop() ?? '';
  const dot = last.lastIndexOf('.');
  if (dot < 0) return last.startsWith('.') ? last.slice(1) : '';
  return last.slice(dot + 1);
}

/** Convert native path separators to POSIX `/` for run-relative paths. */
export function toPosixPath(value) {
  return String(value).replace(/\\/g, '/');
}

/** Deterministic canonical JSON text (2-space indent + trailing newline). */
export function jsonText(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/** JSONL text: one compact JSON value per line (trailing newline when non-empty). */
export function jsonlText(values) {
  if (!values || values.length === 0) return '';
  return `${values.map((v) => JSON.stringify(v)).join('\n')}\n`;
}

/** Ensure an ISO timestamp string; default is the current time. */
export function toIsoNow(value) {
  if (value === undefined || value === null) return new Date().toISOString();
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

/** Run-relative extraction directory for a source id. */
export function extractionDirRel(sourceId) {
  return `extraction/${sourceId}`;
}

/** Sort helper for deterministic output. */
export function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}
