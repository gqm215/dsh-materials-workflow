/**
 * Built-in intake pipeline (task-32 / spec §4.4.3, §8, §9.1–§9.3, §9.6).
 *
 * Wires the already-implemented extract / template / toolchain / ledger
 * modules into `startRun` staging and the extract-stage submission:
 *
 *   - built-in deterministic extraction for md/txt/docx/pptx sources
 *     (`extractToRun` → extraction/<S>/… + extraction/index.jsonl);
 *   - template resolution + snapshot into `.workflow/templates/` (hash is
 *     recorded in `state.hashes.templatesSnapshot`);
 *   - toolchain preflight written to `00_intake/toolchain.json`; blocking
 *     results abort start with TOOLCHAIN_MISSING (never silently continue);
 *   - initial unit enumeration for `workflow.units` (units/units.jsonl,
 *     ledger/coverage.json with `pending` units, ledger/authority.json);
 *   - incremental skill-extraction registration + re-enumeration at the
 *     extract work stage (agent-written extraction dirs become index rows).
 *
 * All writes happen in the caller's staging directory (before the atomic
 * rename) or under the caller's run lock; nothing here takes a lock itself.
 */

import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { hashCanonical } from './util.js';
import { readJsonIfExists, writeJsonAtomic } from '../fsx.js';
import { extractToRun, registerSkillExtraction, readExtractionIndex } from '../extract/index.js';
import { snapshotTemplate, templateExtFor } from '../render/template.js';
import { preflightToolchain, assertPreflight } from '../render/toolchain.js';
import { enumerateUnits, writeUnitsInventory } from '../ledger/units.js';
import { readCoverage, writeCoverage } from '../ledger/coverage.js';
import { syncAuthority } from '../ledger/conflicts.js';
import { parseManifest, isSourceInScope } from './sources.js';
import { UNIT_TYPES } from '../ledger/units.js';

const BUILTIN_EXTRACT_KINDS = new Set(['md', 'txt', 'docx', 'pptx']);

// Environment probes are expensive (~2s: xelatex --version / kpsewhich /
// tesseract / pdftotext spawns). Within one process the real probe outcome is
// cached per (format, workflow, preset, language, office) so repeated starts
// (e.g. many runs in one test process) stay fast; injected probes are never
// cached. The per-run `00_intake/toolchain.json` is still written fresh.
const PREFLIGHT_CACHE = new Map();

function templateNameFor({ requirement, preset, workflow } = {}) {
  const name = requirement?.template?.name
    ?? preset?.template?.name
    ?? workflow?.templates?.default
    ?? null;
  return typeof name === 'string' && name.length > 0 ? name : null;
}

/**
 * Snapshot the selected template into `<runDir>/.workflow/templates/`.
 * Returns `{name, snapshot, sha256}`; sha256 is the template file hash or
 * hashCanonical({files:[]}) when the run has no (or an optional missing) template.
 */
export async function snapshotRunTemplate({ workspace, runDir, requirement, preset, workflow } = {}) {
  const name = templateNameFor({ requirement, preset, workflow });
  const format = requirement?.deliverable?.format ?? null;
  const emptySha = hashCanonical({ files: [] });
  if (!name || !format) return { name: name ?? null, snapshot: null, sha256: emptySha };
  const snapshotDir = path.join(path.resolve(runDir), '.workflow', 'templates');
  const snapshot = await snapshotTemplate({
    name,
    format,
    workspaceTemplatesDir: path.join(path.resolve(workspace), 'templates'),
    snapshotDir,
    snapshotRelBase: '.workflow/templates',
  });
  if (!snapshot.found) {
    return { name, snapshot: null, sha256: emptySha, optional: true };
  }
  const record = {
    name: snapshot.name,
    format: snapshot.format,
    ext: snapshot.ext,
    source: snapshot.source,
    sourcePath: snapshot.sourcePathRel ?? null,
    snapshotRel: snapshot.snapshotRel,
    sha256: snapshot.sha256,
  };
  await writeJsonAtomic(path.join(snapshotDir, 'snapshot.json'), record);
  return { name, snapshot: record, sha256: snapshot.sha256 };
}

/** Run built-in extraction for md/txt/docx/pptx sources; non-builtin stay pending. */
export async function extractBuiltinSources({ runDir, sources, manifestEntries, now } = {}) {
  const filesById = new Map();
  for (const f of sources?.files ?? []) filesById.set(f.path, f);
  const registered = [];
  const pending = [];
  for (let i = 0; i < (manifestEntries ?? []).length; i += 1) {
    const entry = manifestEntries[i];
    if (!entry || typeof entry.id !== 'string') continue;
    if (!BUILTIN_EXTRACT_KINDS.has(entry.kind)) {
      pending.push({ sourceId: entry.id, path: entry.path, kind: entry.kind, extractor: null });
      continue;
    }
    const file = filesById.get(entry.path);
    const abs = file?.abs ?? path.join(path.resolve(runDir), '..', '..', '..', entry.path);
    let bytes;
    try {
      bytes = await readFile(abs);
    } catch (err) {
      throw new Error(`无法读取来源 ${entry.path} 以进行内置提取：${err?.message ?? String(err)}`);
    }
    // eslint-disable-next-line no-await-in-loop -- deterministic manifest order
    const res = await extractToRun({
      runDir,
      source: { sourceId: entry.id, path: entry.path, sha256: entry.sha256, bytes: entry.bytes, kind: entry.kind },
      bytes,
      extractedAt: now,
      now,
    });
    registered.push({
      sourceId: entry.id,
      path: entry.path,
      kind: res.kind,
      extractor: res.extractor ?? null,
      status: res.result?.status ?? null,
      registered: res.registered === true,
    });
  }
  return { registered, pending };
}

/**
 * Real toolchain preflight (blocking/warning matrix per spec §9.6).
 * Writes `00_intake/toolchain.json`; throws TOOLCHAIN_MISSING on blockers.
 */
export async function runToolchainPreflight({ runDir, requirement, workflow, workflowId, preset, presetId, now, probes, office } = {}) {
  const args = {
    format: requirement?.deliverable?.format ?? 'md',
    workflow,
    workflowId,
    preset,
    presetId,
    language: requirement?.language ?? 'zh-CN',
    ...(probes ? { probes } : {}),
    ...(office !== undefined ? { office } : {}),
    now,
  };
  const cacheable = !probes && office === undefined;
  const cacheKey = JSON.stringify({ format: args.format, workflowId: workflowId ?? null, presetId: presetId ?? null, language: args.language });
  let result = cacheable ? PREFLIGHT_CACHE.get(cacheKey) : null;
  if (result) {
    result = { ...result, checkedAt: now ?? result.checkedAt };
  } else {
    result = await preflightToolchain(args);
    if (cacheable) PREFLIGHT_CACHE.set(cacheKey, result);
  }
  await writeJsonAtomic(path.join(path.resolve(runDir), '00_intake', 'toolchain.json'), result);
  assertPreflight(result);
  return result;
}

function emptyGapsDoc(runId, now) {
  return { schemaVersion: 2, kind: 'materials-workflow/gaps', runId, revision: 0, updatedAt: now, gaps: [] };
}

/**
 * Enumerate `workflow.units` from the current manifest + extraction artifacts,
 * reconcile against the existing coverage ledger and write units inventory,
 * coverage and authority snapshot. Returns `{changed, added, vanished, reused,
 * coverageRevision, unitCount, stats, manifestEntries, authority}`.
 */
export async function enumerateRunUnits({ runDir, runId, workflow, requirement, preset, manifestEntries = null, now, clock } = {}) {
  const unitsDeclared = Array.isArray(workflow?.units) ? workflow.units : [];
  if (unitsDeclared.length === 0) return { changed: false, skipped: true, coverageRevision: null };
  let entries = manifestEntries;
  if (!entries) {
    try {
      const text = await readFile(path.join(path.resolve(runDir), '00_intake', 'manifest.jsonl'), 'utf8');
      entries = parseManifest(text);
    } catch {
      entries = [];
    }
  }
  const existing = await readCoverage(runDir, { runId });
  const existingCoverage = existing.units.length > 0 ? existing : null;
  const res = await enumerateUnits({ runDir, runId, workflow, existingCoverage, now });
  if (!res.changed && existingCoverage) {
    return {
      changed: false,
      added: [],
      vanished: [],
      reused: res.reused.length,
      coverageRevision: existingCoverage.revision,
      unitCount: existingCoverage.units.length,
      stats: existingCoverage.stats,
      manifestEntries: entries,
    };
  }
  const inv = await writeUnitsInventory(runDir, res.inventory);
  await writeCoverage(runDir, res.coverage, { now });
  const authority = syncAuthority({ runDir, requirement, preset, workflow, manifestEntries: entries, now });
  const { path: _authorityPath, ...authorityDoc } = authority;
  await writeJsonAtomic(path.join(path.resolve(runDir), 'ledger', 'authority.json'), authorityDoc);
  void emptyGapsDoc;
  return {
    changed: true,
    added: res.added,
    vanished: res.vanished,
    reused: res.reused.length,
    coverageRevision: res.coverage.revision,
    unitCount: res.coverage.units.length,
    stats: res.coverage.stats,
    manifestEntries: entries,
    authority: authorityDoc,
    unitsFile: inv,
  };
}

/**
 * Register agent/skill-written extraction dirs that are not yet in the index
 * (`extraction/<S>/…` → `extraction/index.jsonl`). Built-in rows registered by
 * the engine are left untouched. Returns `{registered, failures}`.
 */
export async function syncSkillExtractions({ runDir, now } = {}) {
  const manifest = await readManifestEntries(runDir);
  const index = await readExtractionIndex(runDir);
  const known = new Set(index.rows.map((r) => r?.sourceId).filter((x) => typeof x === 'string'));
  const registered = [];
  const failures = [];
  for (const entry of manifest) {
    if (!entry || typeof entry.id !== 'string') continue;
    if (known.has(entry.id)) continue;
    if (BUILTIN_EXTRACT_KINDS.has(entry.kind)) continue; // engine built-in extraction already ran at start
    // Only attempt when the agent wrote an extraction dir (keep honest per-source failure codes otherwise).
    let exists = false;
    try {
      const st = await readFile(path.join(path.resolve(runDir), 'extraction', entry.id, 'meta.json'), 'utf8');
      exists = st.length > 0;
    } catch {
      exists = false;
    }
    if (!exists) continue;
    // eslint-disable-next-line no-await-in-loop -- small manifest
    const res = await registerSkillExtraction({
      runDir,
      source: { sourceId: entry.id, path: entry.path, sha256: entry.sha256, bytes: entry.bytes, kind: entry.kind },
      now,
    });
    if (res?.ok) registered.push(entry.id);
    else failures.push({ sourceId: entry.id, failures: res?.failures ?? [{ code: 'EXTRACTION_INCOMPLETE', detail: 'registerSkillExtraction failed' }] });
  }
  return { registered, failures };
}

async function readManifestEntries(runDir) {
  try {
    const text = await readFile(path.join(path.resolve(runDir), '00_intake', 'manifest.jsonl'), 'utf8');
    return parseManifest(text);
  } catch {
    return [];
  }
}

/**
 * Extract-stage submission hook: register skill extractions, then incrementally
 * re-enumerate units (if the workflow declares units). Call under the run lock.
 * Returns `{skill:{registered,failures}, units:{changed,coverageRevision,...}}`.
 */
export async function afterExtractHook({ runDir, runId, workflow, requirement, preset, now } = {}) {
  const skill = await syncSkillExtractions({ runDir, now });
  const units = await enumerateRunUnits({ runDir, runId, workflow, requirement, preset, now });
  return { skill, units };
}

/** Which workflow stage is the extract work stage (first `work` stage after intake/gates)? */
export function isExtractStage(workflow, stageId) {
  const stages = workflow?.stages ?? [];
  const first = stages.find((s) => s && s.kind === 'work');
  return Boolean(first && first.id === stageId);
}

export function isUnitTypeDeclared(workflow, type) {
  return (workflow?.units ?? []).some((u) => u && u.type === type);
}

export { extractBuiltinSources as extractSources, UNIT_TYPES, isSourceInScope, templateExtFor, readJsonIfExists };
