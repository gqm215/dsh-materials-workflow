/**
 * Filesystem primitives for dsh-materials-workflow v0.2 (spec §3.1, §4.3.2).
 *
 * Only Node built-ins. Protocol notes:
 * - `writeFileAtomic` follows the DSH `dsh-atomic-write` protocol (same-dir
 *   random tmp + rename + bounded Windows EPERM/EACCES/EBUSY retries) and adds
 *   fsync: file fsync everywhere (`fh.sync()`), directory fsync on POSIX
 *   best-effort. Rename alone gives process-crash atomic visibility; fsync
 *   additionally gives power-loss durability on POSIX. Windows has no
 *   directory fsync (Node), so power-loss durability there is best-effort and
 *   must be disclosed.
 * - Temp files always live next to the target (same volume) so rename is
 *   atomic. `wx` open prevents following a symlink planted at the tmp path.
 * - Errors are never swallowed: write/rename/fsync failures propagate after
 *   best-effort tmp cleanup. Directory fsync ignores only the documented
 *   benign codes (EINVAL/EPERM/ENOTSUP/EISDIR/EBADF).
 * - `fault(point)` implements the §4.4.4 test-only crash injection:
 *   active only when NODE_ENV === 'test' and MATERIALS_TEST_FAULT matches.
 *   `MATERIALS_TEST_FAULT` accepts a comma-separated list; each item is
 *   `point` or `point:target` where target is the target basename (e.g.
 *   `before-rename:state.json`) or `*`. Matching kills the process with 137.
 */

import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  appendFile,
  mkdir,
  open,
  readdir,
  readFile,
  rename as fsRename,
  rm,
  stat,
  access,
} from 'node:fs/promises';
import path from 'node:path';
import {
  FAULT_ENV,
  FAULT_EXIT_CODE,
  TEST_ENV_VALUE,
} from './constants.js';
import { invalidArgument, invalidJson, invalidPath } from './errors.js';
import { sleep as defaultSleep } from './time.js';

/** Canonical JSON text format: 2-space indent + trailing newline (§4.3.2). */
export const JSON_INDENT = 2;
export const JSON_NEWLINE = '\n';
export const DEFAULT_ATOMIC_RETRIES = 5;
export const WINDOWS_RETRYABLE_CODES = Object.freeze(['EPERM', 'EACCES', 'EBUSY']);
const TMP_FILE_PATTERN = /^\..+\.\d+\.[0-9a-f]{12}\.tmp$/;
const FSYNC_DIR_IGNORED = new Set(['EINVAL', 'EPERM', 'ENOTSUP', 'EISDIR', 'EBADF', 'EACCES']);

/* -------------------------------------------------------------------------- */
/* Fault injection (§4.4.4)                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Predicate form of the §4.4.4 fault injection: true only when
 * NODE_ENV === 'test' and MATERIALS_TEST_FAULT matches `point` (or
 * `point:target`, target `*`). Callers that must leave a partial artifact
 * before dying (e.g. `after-events-partial`) can test this first, mutate
 * state, then call `fault()`.
 */
export function faultMatches(point, { target, env = process.env } = {}) {
  if (env.NODE_ENV !== TEST_ENV_VALUE) return false;
  const spec = env[FAULT_ENV];
  if (!spec) return false;
  for (const raw of String(spec).split(',')) {
    const item = raw.trim();
    if (!item) continue;
    const sep = item.indexOf(':');
    const wantedPoint = sep === -1 ? item : item.slice(0, sep);
    const wantedTarget = sep === -1 ? null : item.slice(sep + 1);
    if (wantedPoint !== point) continue;
    if (wantedTarget === null || wantedTarget === '*' || wantedTarget === target) {
      return true;
    }
  }
  return false;
}

/**
 * Test-only crash injection. No-op unless NODE_ENV === 'test' and
 * MATERIALS_TEST_FAULT matches `point` (or `point:target`). On a match the
 * process exits with 137 (simulating SIGKILL at the protocol point).
 */
export function fault(point, { target, env = process.env } = {}) {
  if (faultMatches(point, { target, env })) process.exit(FAULT_EXIT_CODE);
  return false;
}

/* -------------------------------------------------------------------------- */
/* Path safety (§3.1)                                                         */
/* -------------------------------------------------------------------------- */

/** Convert native separators to POSIX `/` (drive letters untouched). */
export function toPosix(value) {
  return String(value).replace(/\\/g, '/');
}

/**
 * True when `target` is strictly inside `base` (not equal, not outside).
 * Case-insensitive on win32; separator-agnostic through path.resolve.
 */
export function isPathInside(base, target, { platform = process.platform } = {}) {
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  let b = pathApi.resolve(base);
  let t = pathApi.resolve(target);
  if (platform === 'win32') {
    b = b.toLowerCase();
    t = t.toLowerCase();
  }
  const rel = pathApi.relative(b, t);
  if (rel === '' || rel === '..' || pathApi.isAbsolute(rel)) return false;
  if (platform === 'win32') return !rel.startsWith(`..${pathApi.sep}`);
  return !rel.startsWith(`..${pathApi.sep}`);
}

/**
 * Resolve `rel` against `base`, refusing anything that could escape `base`.
 *
 * Rejects: non-string/empty rel, NUL bytes, absolute POSIX paths, Windows
 * drive/UNC/device paths (even on POSIX, so a workspace moved across OSes
 * cannot be abused), `..` segments, `.` segments and empty segments (the
 * stricter §4.1 directory rule), and anything that resolves outside `base`.
 * Both `/` and `\` are accepted as separators and normalized.
 *
 * Returns an absolute native path. Lexical only: it does not resolve
 * symlinks; callers that need realpath-based guarantees (e.g. directory
 * conflict checks) must resolve real paths themselves.
 */
export function safeResolve(base, rel) {
  if (typeof base !== 'string' || base.length === 0) {
    throw invalidArgument('safeResolve base 必须是非空字符串', { base });
  }
  if (typeof rel !== 'string') throw invalidPath(rel, base, 'type');
  if (rel.length === 0) throw invalidPath(rel, base, 'empty');
  if (rel.includes('\0')) throw invalidPath(rel, base, 'nul');

  const normalized = rel.replace(/\\/g, '/');
  if (normalized.startsWith('//')) throw invalidPath(rel, base, 'unc');
  if (normalized.startsWith('/')) throw invalidPath(rel, base, 'absolute');
  if (/^[A-Za-z]:/.test(normalized)) throw invalidPath(rel, base, 'drive');

  const segments = normalized.split('/');
  for (const segment of segments) {
    if (segment === '..') throw invalidPath(rel, base, 'traversal');
    if (segment === '.') throw invalidPath(rel, base, 'dot-segment');
    if (segment === '') throw invalidPath(rel, base, 'empty-segment');
  }

  const baseResolved = path.resolve(base);
  const resolved = path.resolve(baseResolved, ...segments);
  if (!isPathInside(baseResolved, resolved)) {
    throw invalidPath(rel, base, 'escaped');
  }
  return resolved;
}

/* -------------------------------------------------------------------------- */
/* Basic fs helpers                                                           */
/* -------------------------------------------------------------------------- */

/** True when the path exists (any type). Non-ENOENT errors propagate. */
export async function pathExists(target) {
  try {
    await access(target);
    return true;
  } catch (err) {
    if (err && err.code === 'ENOENT') return false;
    throw err;
  }
}

/** `mkdir -p` helper. */
export async function ensureDir(dir) {
  await mkdir(dir, { recursive: true });
  return dir;
}

/** Remove a single file; missing files are ignored. */
export async function removeFile(file) {
  await rm(file, { force: true });
}

/** Remove a directory tree; missing directories are ignored. */
export async function removeDir(dir) {
  await rm(dir, { recursive: true, force: true });
}

/**
 * Recursively list files under `rootDir`, returning POSIX relative paths
 * sorted lexicographically (UTF-16 code units). Symlink entries are skipped
 * (never followed, §4.1) unless `includeSymlinks` is set. Directory symlinks
 * are never descended into.
 *
 * Options: `{recursive=true, includeDirs=false, includeSymlinks=false,
 *            absolute=false, allowMissing=false, filter=null}`.
 */
export async function listFiles(rootDir, options = {}) {
  const {
    recursive = true,
    includeDirs = false,
    includeSymlinks = false,
    absolute = false,
    allowMissing = false,
    filter = null,
  } = options;
  const out = [];

  async function walk(dirAbs, prefix) {
    let entries;
    try {
      entries = await readdir(dirAbs, { withFileTypes: true });
    } catch (err) {
      if (allowMissing && err && err.code === 'ENOENT') return;
      throw err;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const relPosix = prefix ? `${prefix}/${entry.name}` : entry.name;
      const abs = path.join(dirAbs, entry.name);
      const isLink = entry.isSymbolicLink();
      if (isLink) {
        if (includeSymlinks && (filter === null || filter(relPosix, abs, entry))) {
          out.push(absolute ? abs : relPosix);
        }
        continue;
      }
      if (entry.isDirectory()) {
        if (includeDirs && (filter === null || filter(relPosix, abs, entry))) {
          out.push(absolute ? abs : relPosix);
        }
        if (recursive) await walk(abs, relPosix);
        continue;
      }
      if (entry.isFile()) {
        if (filter === null || filter(relPosix, abs, entry)) {
          out.push(absolute ? abs : relPosix);
        }
      }
    }
  }

  await walk(path.resolve(rootDir), '');
  out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return out;
}

/* -------------------------------------------------------------------------- */
/* Hashing                                                                    */
/* -------------------------------------------------------------------------- */

/** SHA-256 hex of a UTF-8 string. */
export function hashText(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex');
}

/** SHA-256 hex of a Buffer/Uint8Array/string. */
export function hashBytes(data) {
  return createHash('sha256').update(data).digest('hex');
}

/** SHA-256 hex of a file's bytes (streamed, no whole-file buffering). */
export function hashFile(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(file);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

/** SHA-256 hex of the canonical JSON text (`JSON.stringify(v,null,2)+'\n'`). */
export function hashJson(value) {
  return hashText(JSON.stringify(value, null, JSON_INDENT) + JSON_NEWLINE);
}

/* -------------------------------------------------------------------------- */
/* JSON / JSONL reading                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Read and parse JSON. Missing files throw the raw ENOENT unless
 * `allowMissing` (then `null`). Parse failures throw INVALID_JSON with
 * `{path, reason}` and the original SyntaxError as `cause`.
 */
export async function readJson(file, { allowMissing = false, validate = null } = {}) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    if (allowMissing && err && err.code === 'ENOENT') return null;
    throw err;
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch (err) {
    throw invalidJson(file, err);
  }
  if (typeof validate === 'function' && !validate(value)) {
    throw invalidJson(file, new Error('JSON value failed validation'));
  }
  return value;
}

/** `readJson` with `allowMissing:true` (returns `null` when absent). */
export function readJsonIfExists(file, options = {}) {
  return readJson(file, { ...options, allowMissing: true });
}

/**
 * Non-throwing JSON read for diagnostic/tolerant callers (e.g. lock
 * owner.json, where a half-written record is treated as "no owner").
 * Returns `{ok:true, value}` or `{ok:false, missing, error}`.
 */
export async function tryReadJson(file, { validate = null } = {}) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    return { ok: false, missing: Boolean(err && err.code === 'ENOENT'), error: err, value: undefined };
  }
  try {
    const value = JSON.parse(text);
    if (typeof validate === 'function' && !validate(value)) {
      return { ok: false, missing: false, error: new Error('JSON value failed validation'), value: undefined };
    }
    return { ok: true, missing: false, value };
  } catch (err) {
    return { ok: false, missing: false, error: err, value: undefined };
  }
}

/**
 * Read a JSONL file. Blank lines are skipped; a malformed line throws
 * INVALID_JSON with the line number. Missing files return `[]` unless
 * `allowMissing:false`.
 */
export async function readJsonl(file, { allowMissing = true } = {}) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    if (allowMissing && err && err.code === 'ENOENT') return [];
    throw err;
  }
  const out = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      out.push(JSON.parse(line));
    } catch (err) {
      const wrapped = invalidJson(file, err);
      wrapped.details = { ...wrapped.details, line: i + 1 };
      throw wrapped;
    }
  }
  return out;
}

/**
 * Tolerant JSONL parsing used ONLY for append-only audit logs such as
 * `events.jsonl` (BL-3). A crash during `appendFile` can leave the final line
 * unterminated or corrupt; that tail must not make recovery impossible.
 *
 * Rules (nothing else is tolerated):
 *   - An unterminated non-empty fragment at EOF (text after the last `\n`,
 *     e.g. a half-written event) is a corrupt tail. Everything before it must
 *     parse; otherwise INVALID_JSON is thrown (middle corruption, fail-closed).
 *   - When the file ends with `\n`, ONLY the last non-empty line may be
 *     corrupt. Everything before it must parse; otherwise INVALID_JSON.
 *   - `validText` is the prefix to keep (ends at a complete-line boundary, or
 *     is empty); `tailText` is the exact raw bytes to quarantine/back up.
 *   - Blank/whitespace-only complete lines are skipped, as in `readJsonl`.
 *
 * Returns `{events, validText, tailText, tailReason, tailBytes}` where
 * `tailReason` is `null | 'unterminated-tail' | 'corrupt-last-line'`.
 */
export function parseJsonlTolerantText(text, file = '<jsonl>') {
  const source = typeof text === 'string' ? text : '';
  const empty = { events: [], validText: '', tailText: '', tailReason: null, tailBytes: 0 };
  if (source.length === 0) return { ...empty, validText: '' };

  const lines = [];
  let start = 0;
  while (start < source.length) {
    const nl = source.indexOf('\n', start);
    if (nl === -1) {
      lines.push({ raw: source.slice(start), content: source.slice(start), start, end: source.length, terminated: false });
      break;
    }
    lines.push({
      raw: source.slice(start, nl + 1),
      content: source.slice(start, nl).replace(/\r$/, ''),
      start,
      end: nl + 1,
      terminated: true,
    });
    start = nl + 1;
  }
  if (lines.length === 0) return empty;

  const last = lines[lines.length - 1];
  const events = [];
  let tailText = '';
  let tailReason = null;
  let validText = source;
  let corruptIndex = -1;

  // Parse every line except a possibly-unterminated final fragment.
  const parseLimit = last.terminated ? lines.length : lines.length - 1;
  for (let i = 0; i < parseLimit; i += 1) {
    const line = lines[i];
    const trimmed = line.content.trim();
    if (!trimmed) continue;
    try {
      events.push(JSON.parse(trimmed));
    } catch (err) {
      corruptIndex = i;
      break;
    }
  }

  if (corruptIndex !== -1) {
    // Fail closed unless the corrupt line is the very last physical line of
    // the file (no later non-empty content and no unterminated fragment).
    if (!last.terminated) {
      const err = invalidJson(file, new Error('corrupt line before unterminated tail'));
      err.details = { ...err.details, line: corruptIndex + 1, reason: 'corrupt-middle-line' };
      throw err;
    }
    const laterNonEmpty = lines.slice(corruptIndex + 1).some((line) => line.content.trim().length > 0);
    if (laterNonEmpty) {
      const err = invalidJson(file, new Error('corrupt non-final JSONL line'));
      err.details = { ...err.details, line: corruptIndex + 1, reason: 'corrupt-middle-line' };
      throw err;
    }
    tailReason = 'corrupt-last-line';
    tailText = source.slice(lines[corruptIndex].start);
    validText = source.slice(0, lines[corruptIndex].start);
  } else if (!last.terminated) {
    // No corrupt complete line, but the final fragment has no newline:
    // always treat it as an incomplete tail (even if it happens to parse).
    tailReason = 'unterminated-tail';
    tailText = last.raw;
    validText = source.slice(0, last.start);
  }

  return {
    events,
    validText,
    tailText,
    tailReason,
    tailBytes: Buffer.byteLength(tailText, 'utf8'),
  };
}

/**
 * Tolerant read of an append-only JSONL file. Never modifies the file.
 * Missing files return an empty result (when `allowMissing`) and middle
 * corruption throws INVALID_JSON with `{path, line, reason:'corrupt-middle-line'}`.
 */
export async function readJsonlTolerant(file, { allowMissing = true } = {}) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    if (allowMissing && err && err.code === 'ENOENT') {
      return { events: [], validText: '', tailText: '', tailReason: null, tailBytes: 0, exists: false };
    }
    throw err;
  }
  const parsed = parseJsonlTolerantText(text, file);
  return { ...parsed, exists: true };
}

/* -------------------------------------------------------------------------- */
/* Atomic writes                                                              */
/* -------------------------------------------------------------------------- */

/** True for transient Windows rename errors worth retrying. */
export function isWindowsRetryableError(err) {
  return Boolean(err && WINDOWS_RETRYABLE_CODES.includes(err.code));
}

export const isWinRetryable = isWindowsRetryableError;

/**
 * Rename with bounded retries for transient Windows errors
 * (EPERM/EACCES/EBUSY), sleeping 20*(attempt+1) ms between attempts
 * (§4.3.2: attempts 0..5 => 6 total tries). Non-Windows platforms and
 * non-retryable errors throw immediately. Injectable `rename`/`sleep`/
 * `platform` exist for deterministic tests.
 */
export async function renameWithRetry(from, to, options = {}) {
  const {
    retries = DEFAULT_ATOMIC_RETRIES,
    platform = process.platform,
    rename = fsRename,
    sleep = defaultSleep,
  } = options;
  const maxAttempts = Math.max(1, Number(retries) + 1);
  let lastError;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      // eslint-disable-next-line no-await-in-loop -- retry loop is sequential by design
      await rename(from, to);
      return { attempts: attempt + 1, delaysMs: [] };
    } catch (err) {
      lastError = err;
      const retryable = platform === 'win32' && isWindowsRetryableError(err);
      if (!retryable || attempt === maxAttempts - 1) throw err;
      // eslint-disable-next-line no-await-in-loop
      await sleep(20 * (attempt + 1));
    }
  }
  throw lastError;
}

const FS_KIND = process.platform === 'win32' ? 'win32' : 'posix';

/**
 * Best-effort fsync of a directory (POSIX only). On Windows this is a no-op
 * because Node has no directory fsync there (C2 is best-effort on Windows).
 * Benign codes are ignored; unexpected errors propagate.
 */
export async function fsyncDir(dir, { platform = process.platform, openImpl = open } = {}) {
  if (platform === 'win32') return { supported: false, skipped: true };
  let fh;
  try {
    fh = await openImpl(dir, 'r');
    await fh.sync();
    return { supported: true, ok: true };
  } catch (err) {
    if (err && FSYNC_DIR_IGNORED.has(err.code)) {
      return { supported: true, ok: false, ignored: err.code };
    }
    throw err;
  } finally {
    if (fh) {
      try {
        await fh.close();
      } catch {
        /* closing a read-only dir handle is best-effort */
      }
    }
  }
}

/**
 * Atomically replace `file` with `data` (§4.3.2):
 *   mkdir -p dirname -> open tmp 'wx' (same dir, random name) -> write ->
 *   fsync file -> close -> rename with Windows retries -> fsync dir (POSIX).
 * On any failure the tmp is removed best-effort and the error rethrown.
 * `file` and `data` accept string | Buffer | Uint8Array.
 *
 * Options: `{fsync=true, mode=0o600, retries=5, platform, renameImpl,
 *            sleepImpl, fsyncDirImpl}`. The impl options are for tests.
 */
export async function writeFileAtomic(file, data, options = {}) {
  if (typeof file !== 'string' || file.length === 0) {
    throw invalidArgument('writeFileAtomic 需要非空文件路径');
  }
  if (
    typeof data !== 'string' &&
    !(data instanceof Uint8Array) &&
    !(data instanceof ArrayBuffer)
  ) {
    throw invalidArgument('writeFileAtomic 的 data 必须是 string、Buffer 或 Uint8Array');
  }
  const {
    fsync = true,
    mode = 0o600,
    retries = DEFAULT_ATOMIC_RETRIES,
    platform = process.platform,
    renameImpl,
    sleepImpl,
    fsyncDirImpl,
  } = options;

  const dir = path.dirname(file);
  const base = path.basename(file);
  await mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${base}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  const payload = data instanceof ArrayBuffer ? Buffer.from(data) : data;
  let fh;
  try {
    fh = await open(tmp, 'wx', mode);
    if (typeof payload === 'string') await fh.writeFile(payload, 'utf8');
    else await fh.writeFile(payload);
    if (fsync) await fh.sync();
    await fh.close();
    fh = undefined;

    fault('after-tmp-write', { target: base });
    fault('before-rename', { target: base });

    await renameWithRetry(tmp, file, {
      retries,
      platform,
      rename: renameImpl ?? fsRename,
      sleep: sleepImpl ?? defaultSleep,
    });

    fault('after-rename', { target: base });

    if (fsync) {
      if (platform === 'win32') {
        // C2: Windows has no directory fsync; file FlushFileBuffers happened above.
      } else {
        await fsyncDir(dir, { platform, openImpl: fsyncDirImpl ?? open });
      }
    }
    return { file, tmp, bytes: typeof payload === 'string' ? Buffer.byteLength(payload, 'utf8') : payload.byteLength };
  } catch (err) {
    if (fh) {
      try {
        await fh.close();
      } catch {
        /* best-effort close before cleanup */
      }
    }
    try {
      await rm(tmp, { force: true });
    } catch {
      /* best-effort tmp cleanup; original error is rethrown */
    }
    throw err;
  }
}

/** Canonical JSON text (`JSON.stringify(value, null, 2) + '\n'`). */
export function jsonText(value) {
  return JSON.stringify(value, null, JSON_INDENT) + JSON_NEWLINE;
}

/** Atomically write canonical JSON (2-space indent + newline). */
export async function writeJsonAtomic(file, value, options = {}) {
  return writeFileAtomic(file, jsonText(value), options);
}

/**
 * Append one or more objects to a JSONL file as one `appendFile` write
 * (one line per object). Creates parent directories. For events this is
 * called after the state commit point; for journal/idempotency use atomic
 * replace instead. Optional `fsync` opens in append mode and syncs.
 */
export async function appendJsonl(file, values, options = {}) {
  const { mode = 0o600, fsync = false } = options;
  const list = Array.isArray(values) ? values : [values];
  if (list.length === 0) return { file, appended: 0, bytes: 0 };
  let text = '';
  for (const value of list) {
    if (value === undefined) throw invalidArgument('appendJsonl 不接受 undefined 记录');
    text += `${JSON.stringify(value)}${JSON_NEWLINE}`;
  }
  const dir = path.dirname(file);
  await mkdir(dir, { recursive: true });
  if (fsync) {
    let fh;
    try {
      fh = await open(file, 'a', mode);
      await fh.writeFile(text, 'utf8');
      await fh.sync();
      return { file, appended: list.length, bytes: Buffer.byteLength(text, 'utf8') };
    } finally {
      if (fh) {
        try {
          await fh.close();
        } catch {
          /* ignore close error when a write error is already propagating */
        }
      }
    }
  }
  await appendFile(file, text, { encoding: 'utf8', mode });
  return { file, appended: list.length, bytes: Buffer.byteLength(text, 'utf8') };
}

/* -------------------------------------------------------------------------- */
/* Temp-file cleanup helpers (used by recovery, §4.4)                         */
/* -------------------------------------------------------------------------- */

/** List temp files created by `writeFileAtomic` directly inside `dir`. */
export async function listTempFiles(dir, { allowMissing = true } = {}) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (allowMissing && err && err.code === 'ENOENT') return [];
    throw err;
  }
  return entries
    .filter((entry) => entry.isFile() && TMP_FILE_PATTERN.test(entry.name))
    .map((entry) => entry.name)
    .sort();
}

/**
 * Remove leftover atomic-write temp files directly inside `dir` (never
 * recurses, never touches committed files). Returns removed basenames.
 * `filter(name)` may narrow the set; `olderThanMs` (with `stat`) is optional.
 */
export async function cleanupTempFiles(dir, { filter = null, olderThanMs = null, nowMs = Date.now } = {}) {
  const names = await listTempFiles(dir);
  const removed = [];
  for (const name of names) {
    if (filter && !filter(name)) continue;
    const target = path.join(dir, name);
    if (olderThanMs !== null) {
      // eslint-disable-next-line no-await-in-loop -- tiny list
      const info = await stat(target);
      if (nowMs() - info.mtimeMs <= olderThanMs) continue;
    }
    // eslint-disable-next-line no-await-in-loop
    await rm(target, { force: true });
    removed.push(name);
  }
  return removed;
}

/** Platform marker for callers that branch on directory-fsync support. */
export const FS_PLATFORM = FS_KIND;
