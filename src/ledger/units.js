/**
 * Coverage-unit enumeration (spec §3.3.3, §6.5, TEST-LEDGER-01).
 *
 * Enumerators (closed set): manifest-files, md-sections, pptx-slides,
 * pptx-images, question-patterns. Unit ids are stable by `key`: re-enumeration
 * reuses the existing id; vanished units become `excluded` with reason
 * `unit-vanished` (authority `rule`). `units/units.jsonl` is the frozen
 * inventory mirror of the engine-owned coverage ledger.
 */

import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { writeFileAtomic } from '../fsx.js';
import { MaterialsError } from '../errors.js';
import { nowIso } from '../time.js';
import { parseManifest } from '../run/sources.js';
import { isPlainObject } from '../run/util.js';
import { statsFor, emptyCoverage, COVERAGE_KIND, COVERAGE_SCHEMA_VERSION } from './coverage.js';

export const UNIT_TYPE_INFO = Object.freeze({
  file: { prefix: 'SRC', enumerator: 'manifest-files' },
  section: { prefix: 'SEC', enumerator: 'md-sections' },
  slide: { prefix: 'SL', enumerator: 'pptx-slides' },
  image: { prefix: 'IMG', enumerator: 'pptx-images' },
  question: { prefix: 'Q', enumerator: 'question-patterns' },
});
export const UNIT_TYPES = Object.freeze(Object.keys(UNIT_TYPE_INFO));
export const ENUMERATORS = Object.freeze(Object.values(UNIT_TYPE_INFO).map((x) => x.enumerator));
export const DEFAULT_QUESTION_PATTERNS = Object.freeze([
  '^\\s*(?:第\\s*[一二三四五六七八九十百]+\\s*[题问]|[一二三四五六七八九十]+\\s*[、.．])\\s*',
  '^\\s*(?:例|例题|练习|习题|思考题|简答题|选择题|填空题|判断题|计算题|论述题)\\s*\\d*\\s*[：:、.．]?\\s*',
  '^\\s*(?:\\(?\\d{1,3}\\)?[.、．)）])\\s*',
]);

export function unitsFile(runDir) {
  return path.join(path.resolve(runDir), 'units', 'units.jsonl');
}

/** Normalize `workflow.units[]` into enumerator descriptors. */
export function unitDefsFor(workflow) {
  const declared = Array.isArray(workflow?.units) ? workflow.units : [];
  const defs = [];
  for (const raw of declared) {
    if (!isPlainObject(raw)) continue;
    const info = UNIT_TYPE_INFO[raw.type];
    if (!info) continue;
    defs.push({
      type: raw.type,
      prefix: typeof raw.idPrefix === 'string' && raw.idPrefix.length > 0 ? raw.idPrefix : info.prefix,
      required: raw.required === true,
      enumerator: raw.enumerator ?? info.enumerator,
      sourceFilter: isPlainObject(raw.sourceFilter) ? raw.sourceFilter : null,
      patterns: Array.isArray(raw.patterns) ? raw.patterns.filter((p) => typeof p === 'string') : null,
      placementCheck: raw.placementCheck === true,
    });
  }
  return defs;
}

async function readJsonlLenient(abs) {
  let text;
  try {
    text = await readFile(abs, 'utf8');
  } catch {
    return { exists: false, rows: [], error: null };
  }
  const rows = [];
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    try {
      const v = JSON.parse(t);
      if (isPlainObject(v)) rows.push(v);
    } catch {
      return { exists: true, rows, error: 'invalid-jsonl' };
    }
  }
  return { exists: true, rows, error: null };
}

export async function readManifestEntries(runDir) {
  let text;
  try {
    text = await readFile(path.join(path.resolve(runDir), '00_intake', 'manifest.jsonl'), 'utf8');
  } catch {
    return { entries: [], error: 'manifest-missing' };
  }
  try {
    return { entries: parseManifest(text), error: null };
  } catch {
    return { entries: [], error: 'manifest-invalid' };
  }
}

export async function readExtractionIndex(runDir) {
  const info = await readJsonlLenient(path.join(path.resolve(runDir), 'extraction', 'index.jsonl'));
  return { rows: info.rows, exists: info.exists, error: info.error };
}

async function loadExtraction(runDir, sourceId) {
  const dir = path.join(path.resolve(runDir), 'extraction', sourceId);
  const blocks = await readJsonlLenient(path.join(dir, 'blocks.jsonl'));
  const slides = await readJsonlLenient(path.join(dir, 'slides.jsonl'));
  return { blocks: blocks.rows, blocksExists: blocks.exists, slides: slides.rows, slidesExists: slides.exists };
}

function extOf(entry) {
  const ext = entry?.ext ?? (typeof entry?.path === 'string' ? path.extname(entry.path).replace(/^\./, '') : '');
  // Manifest entries carry `ext` with a leading dot (".pptx") while workflow
  // sourceFilter.extensions are declared without it (["pptx"]); normalize both.
  return String(ext ?? '').toLowerCase().replace(/^\./, '');
}

function sourceMatchesFilter(entry, filter) {
  if (!filter) return true;
  const exts = Array.isArray(filter.extensions) ? filter.extensions.map((x) => String(x).toLowerCase()) : null;
  if (exts && exts.length > 0 && !exts.includes(extOf(entry))) return false;
  const kinds = Array.isArray(filter.kinds) ? filter.kinds.map((x) => String(x).toLowerCase()) : null;
  if (kinds && kinds.length > 0 && !kinds.includes(String(entry.kind ?? '').toLowerCase())) return false;
  return true;
}

function compilePatterns(patterns) {
  const out = [];
  for (const p of patterns ?? DEFAULT_QUESTION_PATTERNS) {
    try {
      out.push(new RegExp(p, 'u'));
    } catch {
      /* invalid configured pattern: skip (definition validation reports it) */
    }
  }
  return out;
}

/**
 * Enumerate candidate units from the run's manifest + extraction artifacts.
 * Pure read. Returns `{candidates, warnings, sources}`.
 */
export async function enumerateCandidates({ runDir, workflow }) {
  const { entries, error } = await readManifestEntries(runDir);
  const warnings = [];
  if (error) warnings.push(`manifest:${error}`);
  const defs = unitDefsFor(workflow);
  const byEnumerator = new Map();
  for (const def of defs) {
    if (!byEnumerator.has(def.enumerator)) byEnumerator.set(def.enumerator, []);
    byEnumerator.get(def.enumerator).push(def);
  }
  const candidates = [];
  const extracted = new Map();
  for (const entry of entries) {
    if (typeof entry?.id !== 'string') continue;
    // eslint-disable-next-line no-await-in-loop -- small manifest
    extracted.set(entry.id, await loadExtraction(runDir, entry.id));
  }
  const pushFor = (enumerator, fn) => {
    for (const def of byEnumerator.get(enumerator) ?? []) {
      for (const entry of entries) {
        if (typeof entry?.id !== 'string') continue;
        if (!sourceMatchesFilter(entry, def.sourceFilter)) continue;
        fn(def, entry, extracted.get(entry.id) ?? { blocks: [], slides: [] });
      }
    }
  };

  // 1) file units: one per manifest entry (path-keyed).
  pushFor('manifest-files', (def, entry) => {
    candidates.push({
      type: def.type,
      prefix: def.prefix,
      key: `file:${String(entry.path ?? entry.id)}`,
      sourceId: entry.id,
      label: path.basename(String(entry.path ?? entry.id)),
      anchor: null,
    });
  });

  // 2) section units: heading blocks (H1/H2) from non-pptx extracted sources.
  pushFor('md-sections', (def, entry, ex) => {
    if (extOf(entry) === 'pptx' || entry.kind === 'pptx') return;
    for (const b of ex.blocks ?? []) {
      if (!b || b.kind !== 'heading') continue;
      const level = Number.isInteger(b.level) ? b.level : Number(b.attrs?.headingLevel ?? 1);
      if (level > 2) continue;
      if (typeof b.anchor !== 'string' || b.anchor.length === 0) continue;
      candidates.push({
        type: def.type,
        prefix: def.prefix,
        key: `section:${entry.id}:${b.anchor}`,
        sourceId: entry.id,
        label: String(b.text ?? b.anchor).trim() || b.anchor,
        anchor: b.anchor,
        level,
      });
    }
  });

  // 3) slide units: slides.jsonl preferred, else slide.N anchors in blocks.
  pushFor('pptx-slides', (def, entry, ex) => {
    const seen = new Set();
    for (const s of ex.slides ?? []) {
      const n = Number(s?.slideNo);
      if (!Number.isInteger(n) || n < 1 || seen.has(n)) continue;
      seen.add(n);
      candidates.push({
        type: def.type,
        prefix: def.prefix,
        key: `slide:${entry.id}:${n}`,
        sourceId: entry.id,
        label: String(s.title ?? '').trim() || `slide ${n}`,
        anchor: `slide.${n}`,
        slideNo: n,
      });
    }
    if ((ex.slides ?? []).length === 0) {
      const nos = new Set();
      for (const b of ex.blocks ?? []) {
        const m = /^slide\.(\d+)(?:\.|$)/.exec(String(b?.anchor ?? ''));
        if (m) nos.add(Number(m[1]));
      }
      for (const n of [...nos].sort((a, b) => a - b)) {
        if (seen.has(n)) continue;
        seen.add(n);
        const titleBlock = (ex.blocks ?? []).find((b) => b?.anchor === `slide.${n}` && b?.kind === 'heading');
        candidates.push({
          type: def.type,
          prefix: def.prefix,
          key: `slide:${entry.id}:${n}`,
          sourceId: entry.id,
          label: String(titleBlock?.text ?? '').trim() || `slide ${n}`,
          anchor: `slide.${n}`,
          slideNo: n,
        });
      }
    }
  });

  // 4) image units: image blocks with anchors slide.N.img.K / img.N.
  pushFor('pptx-images', (def, entry, ex) => {
    for (const b of ex.blocks ?? []) {
      if (!b || b.kind !== 'image') continue;
      if (typeof b.anchor !== 'string' || b.anchor.length === 0) continue;
      candidates.push({
        type: def.type,
        prefix: def.prefix,
        key: `image:${entry.id}:${b.anchor}`,
        sourceId: entry.id,
        label: String(b.image?.alt ?? b.text ?? b.anchor).trim() || b.anchor,
        anchor: b.anchor,
        image: isPlainObject(b.image) ? { path: b.image.path ?? null, sha256: b.image.sha256 ?? null } : undefined,
      });
    }
  });

  // 5) question units: matching lines inside text/list blocks.
  pushFor('question-patterns', (def, entry, ex) => {
    const regexes = compilePatterns(def.patterns);
    if (regexes.length === 0) return;
    for (const b of ex.blocks ?? []) {
      if (!b || typeof b.text !== 'string') continue;
      if (['heading', 'image', 'table', 'notes'].includes(b.kind)) continue;
      if (typeof b.anchor !== 'string' || b.anchor.length === 0) continue;
      const lines = b.text.split('\n');
      for (let li = 0; li < lines.length; li += 1) {
        const line = lines[li].trim();
        if (line.length === 0) continue;
        if (!regexes.some((re) => re.test(line))) continue;
        candidates.push({
          type: def.type,
          prefix: def.prefix,
          key: `question:${entry.id}:${b.anchor}:${li}`,
          sourceId: entry.id,
          label: line.slice(0, 120),
          anchor: b.anchor,
        });
      }
    }
  });

  return { candidates, warnings, entries, defs };
}

function numericSuffix(id, prefix) {
  if (typeof id !== 'string' || !id.startsWith(`${prefix}-`)) return 0;
  const n = Number(id.slice(prefix.length + 1));
  return Number.isInteger(n) && n > 0 ? n : 0;
}

/**
 * Merge enumeration candidates with the existing coverage ledger.
 * Stable ids by key; vanished units are excluded with `unit-vanished`.
 * Returns `{coverage, inventory, units, added, vanished, reused, changed}`.
 */
export function reconcileUnits({ runId, workflow, existingCoverage = null, candidates = [], now = nowIso() }) {
  const defs = unitDefsFor(workflow);
  const hadCoverage = Boolean(existingCoverage && Array.isArray(existingCoverage.units) && existingCoverage.units.length > 0);
  const existingUnits = hadCoverage ? existingCoverage.units : [];
  const byKey = new Map();
  const maxByPrefix = new Map();
  for (const u of existingUnits) {
    if (!u || typeof u !== 'object') continue;
    if (typeof u.key === 'string') byKey.set(u.key, u);
    const prefix = String(u.unitId ?? '').replace(/-\d+$/, '');
    maxByPrefix.set(prefix, Math.max(maxByPrefix.get(prefix) ?? 0, numericSuffix(u.unitId, prefix)));
  }
  const candidateKeys = new Set(candidates.map((c) => c.key));
  const units = [];
  const added = [];
  const reused = [];
  const seenKeys = new Set();
  for (const cand of candidates) {
    if (seenKeys.has(cand.key)) continue;
    seenKeys.add(cand.key);
    const existing = byKey.get(cand.key);
    if (existing) {
      reused.push(existing.unitId);
      units.push({
        ...existing,
        type: cand.type,
        key: cand.key,
        sourceId: cand.sourceId ?? existing.sourceId ?? null,
        label: cand.label ?? existing.label ?? cand.key,
        ...(cand.anchor ? { anchor: cand.anchor } : existing.anchor ? { anchor: existing.anchor } : {}),
        ...(cand.slideNo !== undefined ? { slideNo: cand.slideNo } : existing.slideNo !== undefined ? { slideNo: existing.slideNo } : {}),
      });
      continue;
    }
    const prefix = cand.prefix ?? UNIT_TYPE_INFO[cand.type]?.prefix ?? 'U';
    const seq = (maxByPrefix.get(prefix) ?? 0) + 1;
    maxByPrefix.set(prefix, seq);
    const unit = {
      unitId: `${prefix}-${String(seq).padStart(3, '0')}`,
      type: cand.type,
      key: cand.key,
      sourceId: cand.sourceId ?? null,
      label: cand.label ?? cand.key,
      ...(cand.anchor ? { anchor: cand.anchor } : {}),
      ...(cand.slideNo !== undefined ? { slideNo: cand.slideNo } : {}),
      state: 'pending',
      refs: [],
      history: [],
      gapId: null,
    };
    units.push(unit);
    added.push(unit.unitId);
  }
  const vanished = [];
  for (const old of existingUnits) {
    if (!old || typeof old !== 'object' || typeof old.key !== 'string') continue;
    if (candidateKeys.has(old.key)) continue;
    if (old.state === 'excluded' && old.reason === 'unit-vanished') {
      units.push(old);
      continue;
    }
    vanished.push(old.unitId);
    units.push({
      ...old,
      state: 'excluded',
      refs: [],
      gapId: null,
      reason: 'unit-vanished',
      authority: 'rule',
      history: [
        ...(Array.isArray(old.history) ? old.history : []),
        {
          at: now,
          by: { sessionId: 'engine' },
          from: old.state,
          to: 'excluded',
          reason: 'unit-vanished（重枚举后单元消失）',
          evidence: [],
        },
      ],
    });
  }
  const unitTypes = {};
  for (const d of defs) unitTypes[d.type] = { prefix: d.prefix, required: d.required, enumerator: d.enumerator };
  const addedChanged = added.length > 0 || vanished.length > 0 || !hadCoverage;
  const next = {
    schemaVersion: COVERAGE_SCHEMA_VERSION,
    kind: COVERAGE_KIND,
    runId,
    revision: hadCoverage ? (Number.isInteger(existingCoverage.revision) ? existingCoverage.revision : 0) + (addedChanged ? 1 : 0) : 1,
    updatedAt: now,
    unitTypes,
    units,
    stats: statsFor(units),
  };
  // Any drop/rename of existing unit ids also counts as a change.
  const sameIds = hadCoverage && existingUnits.length === units.length && existingUnits.every((u, i) => u?.unitId === units[i]?.unitId);
  const changed = addedChanged || !sameIds || !hadCoverage;
  const inventory = units.map((u) => ({
    unitId: u.unitId,
    type: u.type,
    key: u.key,
    sourceId: u.sourceId ?? null,
    label: u.label ?? null,
    ...(u.anchor ? { anchor: u.anchor } : {}),
    ...(u.slideNo !== undefined ? { slideNo: u.slideNo } : {}),
  }));
  return { coverage: next, inventory, units, added, vanished, reused, changed, unitTypes };
}

export async function writeUnitsInventory(runDir, inventory) {
  const text = inventory.map((u) => JSON.stringify(u)).join('\n') + (inventory.length > 0 ? '\n' : '');
  await writeFileAtomic(unitsFile(runDir), text);
  return { path: 'units/units.jsonl', count: inventory.length, bytes: Buffer.byteLength(text, 'utf8') };
}

/**
 * Enumerate + reconcile in one call (reads coverage existing doc if provided).
 * Does not write; the caller (ledgerAction 'enumerate') persists.
 */
export async function enumerateUnits({ runDir, runId, workflow, existingCoverage = null, now = nowIso() }) {
  const { candidates, warnings, entries } = await enumerateCandidates({ runDir, workflow });
  const merged = reconcileUnits({ runId, workflow, existingCoverage, candidates, now });
  return { ...merged, candidates, warnings, manifestEntries: entries };
}

export function validateUnitTypeDefs(workflow) {
  const issues = [];
  const defs = unitDefsFor(workflow);
  for (const d of defs) {
    if (!UNIT_TYPES.includes(d.type)) issues.push({ code: 'DEF_UNKNOWN_UNIT', message: `未知单元类型 ${d.type}` });
    if (!ENUMERATORS.includes(d.enumerator)) issues.push({ code: 'DEF_UNKNOWN_UNIT', message: `未知单元枚举器 ${d.enumerator}` });
  }
  return issues;
}

export default { enumerateUnits, enumerateCandidates, reconcileUnits, unitDefsFor, writeUnitsInventory };
