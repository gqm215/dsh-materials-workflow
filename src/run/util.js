/**
 * Small shared helpers for the run control plane (src/run/**).
 * Pure functions only; storage primitives come from ../fsx.js, ../lock.js,
 * ../journal.js, ../errors.js, ../ids.js, ../time.js.
 */

import path from 'node:path';
import { hashText } from '../fsx.js';
import { isMaterialsError, MaterialsError } from '../errors.js';

export { isMaterialsError, MaterialsError };

export function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function isNonEmptyString(value) {
  return typeof value === 'string' && value.length > 0;
}

/**
 * Canonical JSON: object keys sorted by UTF-16 code units (JS default sort),
 * no whitespace. Arrays keep their order. Follows JSON.stringify semantics for
 * undefined/function properties (omitted from objects, null in arrays).
 */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    const text = JSON.stringify(value);
    return text === undefined ? 'null' : text;
  }
  if (Array.isArray(value)) {
    const parts = value.map((item) => {
      const text = canonicalJson(item);
      return text === undefined ? 'null' : text;
    });
    return `[${parts.join(',')}]`;
  }
  if (typeof value.toJSON === 'function') return canonicalJson(value.toJSON());
  const keys = Object.keys(value).sort();
  const parts = [];
  for (const key of keys) {
    if (value[key] === undefined || typeof value[key] === 'function' || typeof value[key] === 'symbol') continue;
    parts.push(`${JSON.stringify(key)}:${canonicalJson(value[key])}`);
  }
  return `{${parts.join(',')}}`;
}

/** sha256(canonicalJson(value)) — the subjectHash / digest primitive (§3.6). */
export function hashCanonical(value) {
  return hashText(canonicalJson(value));
}

/** sha256 of a UTF-8 string. */
export function sha256Text(text) {
  return hashText(String(text));
}

/** True when value is a 64-char lowercase hex digest. */
export function isSha256(value) {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

/** NFKC + collapse all whitespace to single spaces + trim (spec §9.6/§9.7). */
export function normalizeText(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Normalize a heading/title for comparison (strip leading #'s, NFKC, casefold). */
export function normalizeHeading(value) {
  return normalizeText(String(value ?? '').replace(/^\s*#{1,6}\s*/, '')).toLowerCase();
}

export function deepClone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

export function deepEqual(a, b) {
  return canonicalJson(a) === canonicalJson(b);
}

/** Deep-merge a patch into a clone of base (objects merge, arrays/scalars replace). */
export function applyPatch(base, patch) {
  if (!isPlainObject(patch) || !isPlainObject(base)) return deepClone(patch);
  const out = deepClone(base);
  for (const [key, value] of Object.entries(patch)) {
    if (isPlainObject(value) && isPlainObject(out[key])) out[key] = applyPatch(out[key], value);
    else out[key] = deepClone(value);
  }
  return out;
}

export function getPath(obj, dotted) {
  let cur = obj;
  for (const part of String(dotted).split('.')) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    cur = cur[part];
  }
  return cur;
}

export function setPath(obj, dotted, value) {
  const parts = String(dotted).split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i += 1) {
    if (!isPlainObject(cur[parts[i]])) cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = value;
  return obj;
}

/* -------------------------------------------------------------------------- */
/* Glob matching for sources include/exclude + ignored names (§3.2.1, §4.6)   */
/* -------------------------------------------------------------------------- */

const IGNORED_SOURCE_PATTERNS = Object.freeze(['**/~$*', '**/.DS_Store', '**/Thumbs.db', '**/*.tmp']);

let matchesGlobImpl = null;
try {
  matchesGlobImpl = typeof path.matchesGlob === 'function' ? path.matchesGlob.bind(path) : null;
} catch {
  matchesGlobImpl = null;
}

function globToRegExp(pattern) {
  let out = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 2;
        } else {
          out += '.*';
          i += 1;
        }
      } else {
        out += '[^/]*';
      }
    } else if (ch === '?') {
      out += '[^/]';
    } else if ('\\^$.|+()[]{}'.includes(ch)) {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
  }
  return new RegExp(`^${out}$`);
}

/**
 * Match a POSIX workspace-relative path against a glob pattern.
 * Uses Node's `path.matchesGlob` when available, with a small portable fallback.
 */
export function matchGlob(relPosix, pattern) {
  const rel = String(relPosix).replace(/\\/g, '/');
  const pat = String(pattern).replace(/\\/g, '/');
  if (matchesGlobImpl) {
    try {
      return matchesGlobImpl(rel, pat);
    } catch {
      /* fall through to the local matcher */
    }
  }
  try {
    return globToRegExp(pat).test(rel);
  } catch {
    return false;
  }
}

/** True when a source-relative POSIX path is ignored by the built-in rules. */
export function isIgnoredSourcePath(relPosix) {
  const base = String(relPosix).split('/').pop() ?? '';
  if (base.startsWith('~$') || base.endsWith('.tmp')) return true;
  if (base === '.DS_Store' || base === 'Thumbs.db') return true;
  return IGNORED_SOURCE_PATTERNS.some((pattern) => matchGlob(relPosix, pattern));
}

export { IGNORED_SOURCE_PATTERNS };

/** Normalize any thrown value into a MaterialsError. */
export function asMaterialsError(err, fallback = 'INVALID_ARGUMENT') {
  if (isMaterialsError(err)) return err;
  const message = err && typeof err.message === 'string' ? err.message : String(err);
  return new MaterialsError(fallback, { message, cause: err });
}

/** Simple argument guard that throws INVALID_ARGUMENT with a clear message. */
export function requireArg(condition, message, details) {
  if (!condition) throw new MaterialsError('INVALID_ARGUMENT', { message, ...(details ? { details } : {}) });
}

export function clampInt(value, { min = 0, max = Number.MAX_SAFE_INTEGER, fallback = min } = {}) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}
