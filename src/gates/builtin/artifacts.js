/**
 * Artifact / source integrity checks: required-artifacts, manifest-integrity,
 * extraction-complete, extraction-integrity (spec §6.4.1, §4.6, §9.2).
 */

import path from 'node:path';
import { hashFile, pathExists } from '../../fsx.js';
import { enumerateSources, parseManifest } from '../../run/sources.js';
import {
  readExtractionIndex,
  checkExtractionComplete,
  verifyExtractionIntegrity,
} from '../../extract/contract.js';
import { readText, fail, failure, ok, readJsonSafe, readJsonlSafe } from './helpers.js';

export async function requiredArtifacts(ctx) {
  const declared = Array.isArray(ctx.declaredArtifacts) ? ctx.declaredArtifacts : [];
  const allowedEmpty = ctx.stage?.kind === 'verify' || ctx.stage?.kind === 'publish';
  if (declared.length === 0) {
    if (allowedEmpty) {
      return ok({ examined: 0, declared: 0, present: 0, missing: [], empty: [], emptyReason: `${ctx.stage?.kind} 阶段不声明产物` }, undefined, { allowEmpty: true });
    }
    return fail({ examined: 0, declared: 0, present: 0, missing: [], empty: [] }, [
      failure('CHECK_CONFIG_ERROR', `阶段 ${ctx.stage?.id ?? '?'} 未声明任何 artifacts（required-artifacts 是引擎隐式检查，空声明即配置错误）`),
    ], { code: 'CHECK_CONFIG_ERROR' });
  }
  const obsMap = ctx.artifactObs ?? {};
  const present = [];
  const missing = [];
  const empty = [];
  for (const item of declared) {
    const rel = item.path;
    const obs = obsMap[rel];
    if (!obs || !obs.exists || !obs.isFile) {
      missing.push(rel);
      continue;
    }
    present.push(rel);
    if (!obs.bytes || obs.bytes <= 0) empty.push(rel);
  }
  const scope = { examined: declared.length, declared: declared.length, present: present.length, missing, empty };
  const failures = [];
  for (const rel of missing) failures.push(failure('ARTIFACT_MISSING', `必需产物缺失：${rel}`, { ref: rel }));
  for (const rel of empty) failures.push(failure('ARTIFACT_EMPTY', `必需产物为空（0 字节）：${rel}`, { ref: rel }));
  if (failures.length > 0) return fail(scope, failures);
  return ok(scope, { artifacts: Object.fromEntries(declared.map((d) => [d.path, obsMap[d.path]?.sha256 ?? null])) });
}

/**
 * Implicit source-freeze check (§4.6): manifest file hash == state.hashes.manifest,
 * current files under requirement.sources.dirs == manifest entries (no
 * add/remove/change). Entries for directories removed by a shrink-revise are
 * out of scope and do not count as removed.
 */
export async function manifestIntegrity(ctx) {
  const requirement = ctx.requirement;
  const manifestRel = '00_intake/manifest.jsonl';
  const manifestAbs = path.join(ctx.runDir, '00_intake', 'manifest.jsonl');
  const manifestText = await readText(manifestAbs);
  const failures = [];
  if (manifestText === null) {
    return fail({ examined: 0, sources: 0, changed: 0, added: 0, removed: 0, manifestSha256: null }, [
      failure('MANIFEST_TAMPERED', '来源清单 00_intake/manifest.jsonl 缺失（来源冻结后不得删除）'),
    ]);
  }
  const actualManifestSha = await hashFile(manifestAbs);
  const expectedManifestSha = ctx.state?.hashes?.manifest ?? null;
  let entries;
  try {
    entries = parseManifest(manifestText);
  } catch (err) {
    return fail({ examined: 0, sources: 0, changed: 0, added: 0, removed: 0, manifestSha256: actualManifestSha }, [
      failure('MANIFEST_TAMPERED', `来源清单无法解析：${err.message}`),
    ]);
  }
  if (expectedManifestSha && actualManifestSha !== expectedManifestSha) {
    failures.push(failure('MANIFEST_TAMPERED', `来源清单文件本身被改写（期望 sha256 ${expectedManifestSha}，实际 ${actualManifestSha}）`, { reason: 'manifest-file-modified' }));
  }
  const inScope = (rel) => (requirement?.sources?.dirs ?? []).some((dir) => {
    const prefix = String(dir).replace(/\\/g, '/').replace(/\/+$/, '');
    return rel === prefix || rel.startsWith(`${prefix}/`);
  });
  const scopedEntries = entries.filter((e) => typeof e.path === 'string' && inScope(e.path));
  const byPath = new Map(scopedEntries.map((e) => [e.path, e]));
  const current = await enumerateSources(ctx.workspace, requirement, { hash: true });
  const currentByPath = new Map(current.files.map((f) => [f.path, f]));
  const added = current.files.filter((f) => !byPath.has(f.path)).map((f) => f.path);
  const removed = scopedEntries.filter((e) => !currentByPath.has(e.path)).map((e) => e.path);
  const changed = [];
  for (const f of current.files) {
    const e = byPath.get(f.path);
    if (!e) continue;
    if (e.bytes !== f.bytes || e.sha256 !== f.sha256) changed.push(f.path);
  }
  for (const p of added) failures.push(failure('MANIFEST_TAMPERED', `来源被新增（不在冻结清单中）：${p}`, { reason: 'added', path: p }));
  for (const p of removed) failures.push(failure('MANIFEST_TAMPERED', `来源被删除（清单中已冻结）：${p}`, { reason: 'removed', path: p }));
  for (const p of changed) failures.push(failure('MANIFEST_TAMPERED', `来源内容被修改：${p}`, { reason: 'changed', path: p }));
  const scope = {
    examined: current.files.length,
    sources: current.files.length,
    changed: changed.length,
    added: added.length,
    removed: removed.length,
    manifestDeclared: entries.length,
    manifestSha256: actualManifestSha,
    expectedManifestSha,
    missingDirs: current.missingDirs,
    files: current.files.map((f) => ({ path: f.path, bytes: f.bytes, sha256: f.sha256 })),
  };
  if (current.files.length === 0 && failures.length === 0) {
    failures.push(failure('SOURCES_EMPTY', '来源目录下没有任何可读来源文件'));
  }
  if (failures.length > 0) {
    return fail(scope, failures, { evidence: { manifestSha256: actualManifestSha, files: Object.fromEntries(current.files.map((f) => [f.path, `sha256:${f.sha256}`])) } });
  }
  return ok(scope, { manifestSha256: actualManifestSha, files: Object.fromEntries(current.files.map((f) => [f.path, `sha256:${f.sha256}`])) });
}

/* -------------------------------------------------------------------------- */
/* extraction-complete / extraction-integrity (BL-9)                          */
/* Delegated to the strong `src/extract/contract.js` validators.              */
/* -------------------------------------------------------------------------- */

const EXTRACTION_SCOPE = Object.freeze({
  examined: 0,
  sources: 0,
  ok: 0,
  partial: 0,
  lowQuality: 0,
  doubtful: 0,
  failed: 0,
  missing: 0,
});

/** Read frozen manifest entries; missing/invalid manifest is reported, never silently treated as 0 sources. */
async function manifestForExtraction(ctx) {
  const text = await readText(path.join(ctx.runDir, '00_intake', 'manifest.jsonl'));
  if (text === null) return { entries: [], error: '00_intake/manifest.jsonl 缺失（没有可校验的来源）' };
  try {
    return { entries: parseManifest(text), error: null };
  } catch (err) {
    return { entries: [], error: `00_intake/manifest.jsonl 无法解析：${err?.message ?? String(err)}` };
  }
}

/**
 * Units for extraction→coverage mapping. Coverage units use `state`; the
 * extract contract reads `status`, so map `status = state` when presenting
 * coverage rows (failed/uncertain mapping is required for non-ok sources).
 * Falls back to the frozen units inventory (no states → fail-closed for
 * failed sources), or undefined when neither exists (mapping skipped by the
 * contract; per-source rows/meta/blocks/hashes are still validated).
 */
async function unitsForExtraction(ctx) {
  const coverage = await readJsonSafe(path.join(ctx.runDir, 'ledger', 'coverage.json'));
  if (coverage && Array.isArray(coverage.units)) {
    return coverage.units.map((u) => (
      u && typeof u === 'object' && u.status === undefined && typeof u.state === 'string'
        ? { ...u, status: u.state }
        : u
    ));
  }
  const inventory = await readJsonlSafe(path.join(ctx.runDir, 'units', 'units.jsonl'));
  if (inventory.exists && !inventory.error && inventory.rows.length > 0) return inventory.rows;
  return undefined;
}

/** Missing/invalid gaps doc is treated as "no gaps": a required unit→gap mapping then fails closed. */
async function gapsForExtraction(ctx) {
  const doc = await readJsonSafe(path.join(ctx.runDir, 'ledger', 'gaps.json'));
  if (doc && Array.isArray(doc.gaps)) return doc;
  return [];
}

/** Normalize contract failure records to the gate failure shape `{code, message, ref?}`. */
function extractionFailures(list) {
  const out = [];
  for (const f of list ?? []) {
    if (typeof f === 'string') {
      out.push(failure('EXTRACTION_INCOMPLETE', f));
      continue;
    }
    if (!f || typeof f !== 'object') continue;
    out.push({
      code: f.code ?? 'EXTRACTION_INCOMPLETE',
      message: f.message ?? f.detail ?? '提取校验失败',
      ...(f.sourceId ? { ref: f.sourceId } : {}),
    });
  }
  return out;
}

/**
 * `extraction-complete` (§6.4.1): every manifest source is registered in
 * `extraction/index.jsonl` with matching sha256, valid builtin/skill
 * meta/blocks/hashes, and failed/low_quality/doubtful sources map to
 * failed/uncertain units + a gap. No manifest sources or no manifest at all is
 * a fail-closed `EXTRACTION_INCOMPLETE` (never a vacuous pass).
 */
export async function extractionComplete(ctx) {
  const manifest = await manifestForExtraction(ctx);
  if (manifest.error) {
    return fail({ ...EXTRACTION_SCOPE }, [failure('EXTRACTION_INCOMPLETE', manifest.error)]);
  }
  if (manifest.entries.length === 0) {
    return fail({ ...EXTRACTION_SCOPE }, [
      failure('EXTRACTION_INCOMPLETE', '来源清单为 0 条：extraction-complete 不对空来源集通过（没有可校验的提取）'),
    ]);
  }
  const idx = await readExtractionIndex(ctx.runDir);
  if (idx.errors.length > 0) {
    return fail({ ...EXTRACTION_SCOPE, sources: manifest.entries.length }, idx.errors.map((e) => failure('EXTRACTION_INCOMPLETE', `${e.file}: ${e.message}`)));
  }
  const units = await unitsForExtraction(ctx);
  const gaps = await gapsForExtraction(ctx);
  const out = await checkExtractionComplete({
    runDir: ctx.runDir,
    manifest: manifest.entries,
    indexRows: idx.rows,
    units,
    gaps,
  });
  const scope = { ...EXTRACTION_SCOPE, ...(out.scope ?? {}) };
  // engine vacuous-scope rule reads scope.examined: the manifest sources are
  // the examined surface (sources=0 already failed above).
  scope.examined = scope.sources;
  const failures = extractionFailures(out.failures);
  if (!out.ok || failures.length > 0) {
    return fail(scope, failures, { sample: failures.slice(0, 10) });
  }
  return ok(scope, {
    index: {
      sources: scope.sources,
      counts: { ok: scope.ok, partial: scope.partial, lowQuality: scope.lowQuality, doubtful: scope.doubtful, failed: scope.failed },
    },
  });
}

/**
 * `extraction-integrity` (§6.4.1): recompute every registered
 * meta/blocks/normalized/slides/image hash and structural record. Missing or
 * empty index / zero hashed files fails (`EXTRACTION_INCOMPLETE`).
 */
export async function extractionIntegrity(ctx) {
  const idx = await readExtractionIndex(ctx.runDir);
  if (idx.errors.length > 0) {
    return fail({ examined: 0, files: 0, mismatched: 0 }, idx.errors.map((e) => failure('EXTRACTION_INCOMPLETE', `${e.file}: ${e.message}`)));
  }
  const out = await verifyExtractionIntegrity({ runDir: ctx.runDir, indexRows: idx.rows });
  const scope = {
    examined: out.scope?.files ?? 0,
    files: out.scope?.files ?? 0,
    mismatched: out.scope?.mismatched ?? 0,
  };
  const failures = extractionFailures(out.failures);
  if (!out.ok || failures.length > 0) {
    return fail(scope, failures, { sample: (out.mismatches ?? []).slice(0, 10) });
  }
  return ok(scope, { files: scope.files });
}
