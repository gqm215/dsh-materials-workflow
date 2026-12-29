/**
 * Id generation for dsh-materials-workflow v0.2 (spec §3.1, §4.3.1, §4.3.3).
 *
 * - `<req-id>` / `runId` (they are equal): `^[a-z0-9][a-z0-9-]{2,47}$`;
 *   auto format `<preset-or-workflow-slug>-<YYYYMMDD>-<4 lowercase hex>`;
 *   explicit collisions are NOT suffixed (REQ_ID_TAKEN); automatic allocation
 *   retries up to 16 times.
 * - Counters: `T-0001`, `VT-001`, `APR-0001`, `G-0001` start at 1, never reused.
 * - Lock tokens / transaction ids: `crypto.randomUUID()`.
 * - `clock` and `random` are injectable (`opts.clock`, `opts.random`) for
 *   deterministic tests.
 */

import { randomBytes, randomUUID } from 'node:crypto';
import { access } from 'node:fs/promises';
import path from 'node:path';
import {
  AUTO_REQ_ID_MAX_ATTEMPTS,
  DEFAULT_REQ_ID_SLUG,
  REQ_ID_MAX_LENGTH,
  REQ_ID_MIN_LENGTH,
  REQ_ID_PATTERN,
} from './constants.js';
import { invalidArgument, MaterialsError } from './errors.js';
import { utcDayStamp } from './time.js';

export { randomUUID };

/** UUID token (lock tokens, txIds, requestIds). */
export function newToken() {
  return randomUUID();
}

export const createToken = newToken;

/** Cryptographically random lowercase hex string (default 6 bytes = 12 chars). */
export function randomHex(bytes = 6) {
  return randomBytes(bytes).toString('hex');
}

/** Validate `<req-id>` / `runId` shape. */
export function isValidReqId(value) {
  return typeof value === 'string' && REQ_ID_PATTERN.test(value);
}

/** Throw INVALID_ARGUMENT when an explicitly supplied req-id is malformed. */
export function assertValidReqId(value) {
  if (!isValidReqId(value)) {
    throw invalidArgument(
      `req-id 格式非法：${String(value)}（须匹配 ${REQ_ID_PATTERN}）`,
      { reqId: value, pattern: String(REQ_ID_PATTERN) },
    );
  }
  return value;
}

/**
 * Derive a req-id slug from a preset/workflow id (or display name).
 * Lowercases, maps runs of non `[a-z0-9]` to `-`, trims dashes, and truncates
 * to `maxLength` (default 34 so `<slug>-YYYYMMDD-xxxx` fits in 48 chars).
 */
export function slugify(value, { fallback = DEFAULT_REQ_ID_SLUG, maxLength = 34 } = {}) {
  let slug = String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (slug.length > maxLength) slug = slug.slice(0, maxLength).replace(/-+$/g, '');
  if (!/^[a-z0-9]/.test(slug)) slug = fallback;
  return slug;
}

/** One uniformly distributed hex digit from an injectable `random()` in [0,1). */
function hexDigit(random, index) {
  const r = random();
  const n = Number.isFinite(r) ? Math.min(0.999999999, Math.max(0, r)) : 0;
  return Math.floor(n * 16).toString(16);
}

/** Four hex characters, deterministic with an injected `random`. */
export function fourHex(random = Math.random) {
  let out = '';
  for (let i = 0; i < 4; i += 1) out += hexDigit(random, i);
  return out;
}

/**
 * Format an automatic req-id: `<slug>-<YYYYMMDD>-<4 hex>`.
 * `date`/`clock` are injectable; the result always satisfies REQ_ID_PATTERN.
 */
export function formatAutoReqId({
  slug = DEFAULT_REQ_ID_SLUG,
  clock,
  random = Math.random,
  dayStamp,
  suffix,
} = {}) {
  const stamp = dayStamp ?? utcDayStamp(clock);
  if (typeof stamp !== 'string' || !/^\d{8}$/.test(stamp)) {
    throw invalidArgument(`日期戳非法：${String(stamp)}（须为 YYYYMMDD）`);
  }
  const hex = suffix ?? fourHex(random);
  if (typeof hex !== 'string' || !/^[0-9a-f]{4}$/.test(hex)) {
    throw invalidArgument(`req-id 随机后缀非法：${String(hex)}（须为 4 位小写十六进制）`);
  }
  const base = slugify(slug);
  const id = `${base}-${stamp}-${hex}`;
  if (!REQ_ID_PATTERN.test(id)) {
    throw invalidArgument(`自动生成的 req-id 不符合格式：${id}`, { reqId: id });
  }
  return id;
}

/**
 * Allocate an automatic req-id, retrying on collision up to `maxAttempts` (16).
 * `isTaken(id)` may be sync or async and must check all four occupancy places
 * (runs/<id>, requirements/<id>.json, deliverables/<id>, evidence/<id>) — see
 * `findReqIdOccupancy` below.
 */
export async function allocateReqId({
  slug = DEFAULT_REQ_ID_SLUG,
  clock,
  random = Math.random,
  dayStamp,
  isTaken = async () => false,
  maxAttempts = AUTO_REQ_ID_MAX_ATTEMPTS,
} = {}) {
  const stamp = dayStamp ?? utcDayStamp(clock);
  const attempts = Math.max(1, Math.min(AUTO_REQ_ID_MAX_ATTEMPTS, Number(maxAttempts) || AUTO_REQ_ID_MAX_ATTEMPTS));
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const candidate = formatAutoReqId({ slug, dayStamp: stamp, random });
    // eslint-disable-next-line no-await-in-loop -- sequential collision probing is intentional
    if (!(await isTaken(candidate))) return candidate;
  }
  throw new MaterialsError('REQ_ID_TAKEN', {
    message: `自动分配 req-id 连续 ${attempts} 次碰撞，未能找到空闲 id`,
    hint: '稍后重试，或通过 --set reqId=<id> 指定一个未被占用的 id',
    details: { slug, dayStamp: stamp, attempts },
  });
}

export const allocateRunId = allocateReqId;

/**
 * Four occupancy locations for a req-id (spec §4.3.1). Directories are
 * relative to the workspace; `workDir` is the configured work directory
 * (default `_dsh`), while deliverables/evidence already include the req-id.
 */
export function reqIdOccupancyPaths(
  reqId,
  {
    workspace = process.cwd(),
    workDir = '_dsh',
    deliverablesDir,
    evidenceDir,
    requirementsDir = 'requirements',
  } = {},
) {
  assertValidReqId(reqId);
  const ws = path.resolve(workspace);
  return {
    runDir: path.join(ws, workDir, 'runs', reqId),
    requirementFile: path.join(ws, requirementsDir, `${reqId}.json`),
    deliverableDir: path.join(ws, deliverablesDir ?? path.join('deliverables', reqId)),
    evidenceDir: path.join(ws, evidenceDir ?? path.join('evidence', reqId)),
  };
}

async function pathExists(target) {
  try {
    await access(target);
    return true;
  } catch (err) {
    if (err && err.code === 'ENOENT') return false;
    // Anything other than "not found" is not proof of vacancy: surface it.
    throw err;
  }
}

/**
 * Check the four occupancy locations. Returns `{taken, existing, paths}`.
 * `exists` may be injected for deterministic tests.
 */
export async function findReqIdOccupancy(reqId, options = {}) {
  const paths = reqIdOccupancyPaths(reqId, options);
  const exists = options.exists ?? pathExists;
  const existing = [];
  for (const [key, target] of Object.entries(paths)) {
    // eslint-disable-next-line no-await-in-loop -- tiny fixed list
    if (await exists(target)) existing.push({ key, path: target });
  }
  return { taken: existing.length > 0, existing, paths };
}

/** Boolean convenience around `findReqIdOccupancy`. */
export async function isReqIdTaken(reqId, options = {}) {
  return (await findReqIdOccupancy(reqId, options)).taken;
}

/* -------------------------------------------------------------------------- */
/* Sequential counters (never reused, never recycled)                         */
/* -------------------------------------------------------------------------- */

function assertSequence(seq, prefix) {
  if (!Number.isInteger(seq) || seq < 1) {
    throw invalidArgument(`${prefix} 序号必须是 >= 1 的整数：${String(seq)}`);
  }
}

function formatCounter(prefix, seq, width) {
  assertSequence(seq, prefix);
  return `${prefix}${String(seq).padStart(width, '0')}`;
}

function parseCounter(value, prefix, pattern) {
  if (typeof value !== 'string') return null;
  const match = pattern.exec(value);
  if (!match) return null;
  return Number(match[1]);
}

/** Task id: `T-0001` from seq 1. */
export function formatTaskId(seq) {
  return formatCounter('T-', seq, 4);
}

/** Verification task id: `VT-001` from seq 1. */
export function formatVerifyTaskId(seq) {
  return formatCounter('VT-', seq, 3);
}

/** Approval id: `APR-0001` from seq 1. */
export function formatApprovalId(seq) {
  return formatCounter('APR-', seq, 4);
}

/** Gap id: `G-0001` from seq 1. */
export function formatGapId(seq) {
  return formatCounter('G-', seq, 4);
}

export function parseTaskId(value) {
  return parseCounter(value, 'T-', /^T-(\d{4,})$/);
}

export function parseVerifyTaskId(value) {
  return parseCounter(value, 'VT-', /^VT-(\d{3,})$/);
}

export function parseApprovalId(value) {
  return parseCounter(value, 'APR-', /^APR-(\d{4,})$/);
}

export function parseGapId(value) {
  return parseCounter(value, 'G-', /^G-(\d{4,})$/);
}

/** Next unused sequence from a list of existing ids (max + 1; starts at 1). */
export function nextSequence(existingIds, parse) {
  let max = 0;
  for (const id of existingIds ?? []) {
    const seq = parse(id);
    if (Number.isInteger(seq) && seq > max) max = seq;
  }
  return max + 1;
}

export { REQ_ID_PATTERN, REQ_ID_MIN_LENGTH, REQ_ID_MAX_LENGTH };
