/**
 * Idempotency ledger `.workflow/idempotency.json` (spec §4.3.4, §3.9).
 * Keeps the most recent 100 request records:
 *   `{requestId, kind:'submit'|'approve'|'revise', at, stageId, subjectDigest, resultDigest, result}`
 *
 * - same requestId + same kind/stage/subjectDigest => replay stored result
 *   (`replayed:true`), no state change, no attempts increment;
 * - same requestId with a different request => IDEMPOTENCY_KEY_REUSED;
 * - record list capped at IDEMPOTENCY_WINDOW (100).
 */

import path from 'node:path';
import { readJsonIfExists, writeJsonAtomic } from '../fsx.js';
import { IDEMPOTENCY_WINDOW, RUN_PATHS } from '../constants.js';
import { MaterialsError } from '../errors.js';
import { hashCanonical, isPlainObject } from './util.js';

export const IDEMPOTENCY_KIND = 'materials-workflow/idempotency';

export function idempotencyFile(runDir) {
  return path.join(path.resolve(runDir), RUN_PATHS.idempotency);
}

export async function readIdempotency(runDir) {
  let doc;
  try {
    doc = await readJsonIfExists(idempotencyFile(runDir));
  } catch {
    doc = null;
  }
  const requests = Array.isArray(doc?.requests) ? doc.requests : [];
  return { schemaVersion: 2, kind: IDEMPOTENCY_KIND, requests };
}

export function idempotencySubjectDigest(value) {
  return hashCanonical(value);
}

export function makeIdempotencyRecord({ requestId, kind, stageId, subjectDigest, result, at }) {
  return {
    requestId,
    kind,
    at,
    stageId: stageId ?? null,
    subjectDigest,
    resultDigest: hashCanonical(result ?? null),
    result: result ?? null,
  };
}

/**
 * Overwrite the record with the full result after a transaction returns
 * (journal-carried records may carry only a crash-safe minimal result).
 */
export async function finalizeIdempotency(runDir, { requestId, kind, stageId = null, subjectDigest, result, at }) {
  if (!requestId) return null;
  return upsertIdempotency(runDir, makeIdempotencyRecord({ requestId, kind, stageId, subjectDigest, result, at }));
}

/**
 * Look up a requestId. Returns the stored record on a match, `null` when
 * unknown. Throws IDEMPOTENCY_KEY_REUSED when the requestId was used for a
 * different kind/stage/subject.
 */
export async function checkIdempotency(runDir, { requestId, kind, stageId = null, subjectDigest }) {
  if (!requestId) return null;
  const doc = await readIdempotency(runDir);
  const existing = doc.requests.find((r) => r && r.requestId === requestId);
  if (!existing) return null;
  const same =
    existing.kind === kind &&
    (existing.stageId ?? null) === (stageId ?? null) &&
    existing.subjectDigest === subjectDigest;
  if (!same) {
    throw new MaterialsError('IDEMPOTENCY_KEY_REUSED', {
      message: `requestId ${requestId} 已用于不同的请求（kind/stage/subject 不一致）；请为新请求生成新的 requestId`,
      details: { requestId, existing: { kind: existing.kind, stageId: existing.stageId, subjectDigest: existing.subjectDigest } },
    });
  }
  return existing;
}

/** Replay shape: stored result + `replayed:true`. */
export function replayResult(record) {
  return { ...(isPlainObject(record.result) ? record.result : { ok: true, result: record.result }), replayed: true };
}

/**
 * Insert/replace a record by requestId and cap the window. Safe to call
 * repeatedly (recovery roll-forward): an identical requestId record replaces
 * the previous one; at most IDEMPOTENCY_WINDOW entries are kept.
 */
export async function upsertIdempotency(runDir, record) {
  if (!isPlainObject(record) || typeof record.requestId !== 'string' || record.requestId.length === 0) {
    throw new MaterialsError('INVALID_ARGUMENT', { message: 'upsertIdempotency 需要带 requestId 的记录' });
  }
  const doc = await readIdempotency(runDir);
  const filtered = doc.requests.filter((r) => r && r.requestId !== record.requestId);
  filtered.push(record);
  while (filtered.length > IDEMPOTENCY_WINDOW) filtered.shift();
  const next = { schemaVersion: 2, kind: IDEMPOTENCY_KIND, requests: filtered };
  await writeJsonAtomic(idempotencyFile(runDir), next);
  return next;
}

/** Recovery hook: apply the idempotency payload carried by a journal. */
export async function applyJournalIdempotency(runDir, journal) {
  const payload = journal?.idempotency;
  if (!isPlainObject(payload)) return null;
  const record = isPlainObject(payload.record) ? payload.record : null;
  if (!record) return null;
  return upsertIdempotency(runDir, record);
}
