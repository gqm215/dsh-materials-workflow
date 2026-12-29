/**
 * Gap ledger (`ledger/gaps.json`, spec §3.7.5) — engine-owned.
 *
 * Pure document helpers + atomic read/write. Actions (ledgerAction) own the
 * run lock, role checks and state.dataRevisions synchronization; this module
 * only validates/updates the gap records themselves.
 */

import path from 'node:path';
import { readJsonIfExists, writeJsonAtomic } from '../fsx.js';
import { MaterialsError } from '../errors.js';
import { nowIso } from '../time.js';
import { formatGapId, parseGapId } from '../ids.js';
import { isPlainObject } from '../run/util.js';

export const GAPS_KIND = 'materials-workflow/gaps';
export const GAPS_SCHEMA_VERSION = 2;

export const GAP_KINDS = Object.freeze([
  'extraction-failed',
  'extraction-low-quality',
  'unit-failed',
  'unit-uncertain',
  'source-unusable',
  'conflict-open',
  'acceptance-unmet',
  'acceptance-partial',
  'verification-finding',
  'toolchain-missing',
  'budget-exceeded',
  'user-excluded',
  'other',
]);
export const GAP_SEVERITIES = Object.freeze(['blocking', 'major', 'minor', 'info']);
export const GAP_STATUSES = Object.freeze(['open', 'resolved', 'accepted']);
export const GAP_ID_RE = /^G-\d{4,}$/;
export const GAP_ORIGINS = Object.freeze(['extraction', 'coverage', 'conflicts', 'traceability', 'verification', 'toolchain', 'budget', 'user', 'model', 'legacy', 'other']);

export function gapsFile(runDir) {
  return path.join(path.resolve(runDir), 'ledger', 'gaps.json');
}

export function emptyGaps(runId, now = nowIso()) {
  return {
    schemaVersion: GAPS_SCHEMA_VERSION,
    kind: GAPS_KIND,
    runId,
    revision: 0,
    updatedAt: now,
    gaps: [],
  };
}

export async function readGaps(runDir, { runId = null } = {}) {
  const file = gapsFile(runDir);
  let doc;
  try {
    doc = await readJsonIfExists(file);
  } catch {
    doc = null;
  }
  if (!isPlainObject(doc) || !Array.isArray(doc.gaps)) {
    return emptyGaps(runId ?? path.basename(path.resolve(runDir)));
  }
  return {
    ...doc,
    schemaVersion: GAPS_SCHEMA_VERSION,
    kind: GAPS_KIND,
    revision: Number.isInteger(doc.revision) ? doc.revision : 0,
    gaps: doc.gaps,
  };
}

export function nextGapId(gaps) {
  let max = 0;
  for (const g of gaps ?? []) {
    if (typeof g?.id !== 'string') continue;
    const seq = parseGapId(g.id);
    if (Number.isInteger(seq)) max = Math.max(max, seq);
  }
  return formatGapId(max + 1);
}

export function findGap(doc, gapId) {
  return (doc?.gaps ?? []).find((g) => g && (g.id === gapId || g.gapId === gapId)) ?? null;
}

function invalid(message, details) {
  return new MaterialsError('INVALID_ARGUMENT', { message, ...(details ? { details } : {}) });
}

function strArray(value, field) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
    throw invalid(`${field} 必须是字符串数组`);
  }
  return [...value];
}

/**
 * Add a gap to the document (pure; returns a new doc and `{gap, created}`).
 * Idempotent by `id` or by `key` among non-resolved gaps (open/accepted).
 */
export function addGap(doc, input = {}, { now = nowIso(), actor = null } = {}) {
  if (!isPlainObject(input)) throw invalid('gap 定义必须是对象');
  const base = {
    schemaVersion: GAPS_SCHEMA_VERSION,
    kind: GAPS_KIND,
    runId: doc?.runId ?? null,
    revision: Number.isInteger(doc?.revision) ? doc.revision : 0,
    updatedAt: doc?.updatedAt ?? now,
    gaps: Array.isArray(doc?.gaps) ? doc.gaps : [],
  };
  if (input.id !== undefined) {
    if (typeof input.id !== 'string' || !GAP_ID_RE.test(input.id)) throw invalid(`gap id 非法：${String(input.id)}`);
    const existing = base.gaps.find((g) => g?.id === input.id);
    if (existing) return { doc: base, gap: existing, created: false };
  }
  if (typeof input.key === 'string' && input.key.length > 0) {
    const existing = base.gaps.find((g) => g?.key === input.key && g?.status !== 'resolved');
    if (existing) return { doc: base, gap: existing, created: false };
  }
  const kind = input.kind;
  if (!GAP_KINDS.includes(kind)) throw invalid(`gap.kind 非法：${String(kind)}（允许 ${GAP_KINDS.join('|')}）`);
  const severity = input.severity ?? 'major';
  if (!GAP_SEVERITIES.includes(severity)) throw invalid(`gap.severity 非法：${String(severity)}`);
  const impactRaw = input.impact ?? input.description ?? input.reason;
  if (typeof impactRaw !== 'string' || impactRaw.trim().length === 0) {
    throw invalid('gap 需要非空 impact（影响说明）');
  }
  const requirementIds = strArray(input.requirementIds, 'requirementIds');
  const unitIds = strArray(input.unitIds, 'unitIds');
  const sourceIds = strArray(input.sourceIds, 'sourceIds');
  if ((kind === 'acceptance-unmet' || kind === 'acceptance-partial') && requirementIds.length === 0) {
    throw invalid(`gap.kind=${kind} 必须关联 requirementIds（A# 验收项）`);
  }
  const origin = input.origin ?? 'model';
  if (!GAP_ORIGINS.includes(origin)) throw invalid(`gap.origin 非法：${String(origin)}`);
  const disclosure = typeof input.disclosure === 'string' && input.disclosure.trim().length > 0
    ? input.disclosure
    : `缺口 ${kind}（${severity}）：${impactRaw.trim()}`;
  const gap = {
    id: typeof input.id === 'string' ? input.id : nextGapId(base.gaps),
    kind,
    severity,
    status: 'open',
    unitIds,
    sourceIds,
    requirementIds,
    impact: impactRaw.trim(),
    disclosure,
    createdAt: now,
    resolvedAt: null,
    resolution: null,
    origin,
    ...(typeof input.key === 'string' && input.key.length > 0 ? { key: input.key } : {}),
    ...(input.actor || actor ? { createdBy: input.actor ?? { sessionId: actor?.sessionId ?? 'engine' } } : {}),
    ...(input.gapId !== undefined ? { gapId: input.gapId } : {}),
  };
  const next = {
    ...base,
    gaps: [...base.gaps, gap],
    revision: base.revision + 1,
    updatedAt: now,
  };
  return { doc: next, gap, created: true };
}

/**
 * Resolve a gap (`open|accepted -> resolved`). Idempotent: an already resolved
 * gap returns `changed:false` without touching the record.
 */
export function resolveGap(doc, input = {}, { now = nowIso(), actor = null } = {}) {
  const base = {
    schemaVersion: GAPS_SCHEMA_VERSION,
    kind: GAPS_KIND,
    runId: doc?.runId ?? null,
    revision: Number.isInteger(doc?.revision) ? doc.revision : 0,
    updatedAt: doc?.updatedAt ?? now,
    gaps: Array.isArray(doc?.gaps) ? doc.gaps : [],
  };
  const gapId = input.gapId ?? input.id;
  const idx = base.gaps.findIndex((g) => g && (g.id === gapId || g.gapId === gapId));
  if (idx === -1) throw new MaterialsError('GAP_NOT_FOUND', { message: `找不到缺口：${String(gapId)}`, details: { gapId: gapId ?? null } });
  const prev = base.gaps[idx];
  if (prev.status === 'resolved') return { doc: base, gap: prev, changed: false };
  const resolution = input.resolution;
  const okResolution = (typeof resolution === 'string' && resolution.trim().length > 0) || isPlainObject(resolution);
  if (!okResolution) throw invalid('gap-resolve 需要非空 resolution（做了什么重试/替代/确认）');
  const gap = {
    ...prev,
    status: 'resolved',
    resolvedAt: now,
    resolution: typeof resolution === 'string' ? resolution.trim() : resolution,
    ...(input.evidence !== undefined ? { resolutionEvidence: input.evidence } : {}),
    ...(actor?.sessionId ? { resolvedBy: { sessionId: actor.sessionId } } : {}),
  };
  const gaps = base.gaps.slice();
  gaps[idx] = gap;
  return { doc: { ...base, gaps, revision: base.revision + 1, updatedAt: now }, gap, changed: true };
}

/** Accept a gap (human acknowledgement; still NOT verified/resolved). */
export function acceptGap(doc, input = {}, { now = nowIso(), actor = null } = {}) {
  const base = {
    schemaVersion: GAPS_SCHEMA_VERSION,
    kind: GAPS_KIND,
    runId: doc?.runId ?? null,
    revision: Number.isInteger(doc?.revision) ? doc.revision : 0,
    updatedAt: doc?.updatedAt ?? now,
    gaps: Array.isArray(doc?.gaps) ? doc.gaps : [],
  };
  const gapId = input.gapId ?? input.id;
  const idx = base.gaps.findIndex((g) => g && (g.id === gapId || g.gapId === gapId));
  if (idx === -1) throw new MaterialsError('GAP_NOT_FOUND', { message: `找不到缺口：${String(gapId)}`, details: { gapId: gapId ?? null } });
  const prev = base.gaps[idx];
  if (prev.status === 'accepted') return { doc: base, gap: prev, changed: false };
  if (prev.status === 'resolved') throw invalid(`缺口 ${prev.id} 已 resolved，不能再标 accepted`);
  const gap = {
    ...prev,
    status: 'accepted',
    acceptedAt: now,
    acceptedBy: { sessionId: actor?.sessionId ?? null, note: input.note ?? null },
  };
  const gaps = base.gaps.slice();
  gaps[idx] = gap;
  return { doc: { ...base, gaps, revision: base.revision + 1, updatedAt: now }, gap, changed: true };
}

export function summarizeGaps(doc) {
  const gaps = Array.isArray(doc?.gaps) ? doc.gaps : [];
  const open = gaps.filter((g) => (g?.status ?? 'open') === 'open');
  const accepted = gaps.filter((g) => g?.status === 'accepted');
  const resolved = gaps.filter((g) => g?.status === 'resolved' || g?.status === 'closed');
  return {
    total: gaps.length,
    open: open.length,
    accepted: accepted.length,
    resolved: resolved.length,
    openGapIds: open.map((g) => g.id),
    acceptedGapIds: accepted.map((g) => g.id).sort(),
    unresolved: [...open, ...accepted],
    blockingOpen: open.filter((g) => g.severity === 'blocking').map((g) => g.id),
    majorOpen: open.filter((g) => g.severity === 'major').map((g) => g.id),
  };
}

/** Atomically write the gaps document (no revision bump unless caller did). */
export async function writeGaps(runDir, doc, { now = nowIso() } = {}) {
  const next = { ...doc, updatedAt: doc.updatedAt ?? now };
  await writeJsonAtomic(gapsFile(runDir), next);
  return next;
}

export default { addGap, resolveGap, acceptGap, summarizeGaps, readGaps, writeGaps, nextGapId, findGap };
