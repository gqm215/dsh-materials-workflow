/**
 * Artifact / source integrity checks: required-artifacts, manifest-integrity,
 * extraction-complete, extraction-integrity (spec §6.4.1, §4.6, §9.2).
 */

import path from 'node:path';
import { hashFile, pathExists } from '../../fsx.js';
import { enumerateSources, parseManifest } from '../../run/sources.js';
import { readText, fail, failure, ok, runRel, readJsonlSafe } from './helpers.js';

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

function extractionIndex(ctx) {
  return readJsonlSafe(path.join(ctx.runDir, 'extraction', 'index.jsonl'));
}

/**
 * Basic extraction-complete: every manifest source has an index entry with a
 * legal status. Deep block/hash/gap checks (extraction-integrity, skills
 * contract) remain PR-09 (listed as a limitation in the hand-off).
 */
export async function extractionComplete(ctx) {
  const manifestText = await readText(path.join(ctx.runDir, '00_intake', 'manifest.jsonl'));
  let entries = [];
  try {
    entries = parseManifest(manifestText ?? '');
  } catch {
    entries = [];
  }
  const index = await extractionIndex(ctx);
  const statuses = ['ok', 'partial', 'low_quality', 'doubtful', 'failed'];
  if (!index.exists || index.error) {
    return fail({ examined: 0, sources: entries.length, ok: 0, partial: 0, lowQuality: 0, failed: 0, missing: entries.length }, [
      failure('EXTRACTION_INCOMPLETE', index.error ? `提取索引无法解析：${index.error}` : '提取索引 extraction/index.jsonl 缺失'),
    ]);
  }
  const bySource = new Map();
  for (const row of index.rows) {
    const id = row?.sourceId ?? row?.source ?? row?.id;
    if (typeof id === 'string') bySource.set(id, row);
  }
  const counts = { ok: 0, partial: 0, low_quality: 0, doubtful: 0, failed: 0 };
  const missing = [];
  const badStatus = [];
  for (const entry of entries) {
    const row = bySource.get(entry.id) ?? bySource.get(entry.path);
    if (!row) {
      missing.push(entry.id);
      continue;
    }
    if (statuses.includes(row.status)) counts[row.status] += 1;
    else badStatus.push({ sourceId: entry.id, status: row.status });
  }
  const scope = {
    examined: entries.length,
    sources: entries.length,
    ok: counts.ok,
    partial: counts.partial,
    lowQuality: counts.low_quality,
    doubtful: counts.doubtful,
    failed: counts.failed,
    missing: missing.length,
  };
  const failures = [];
  for (const id of missing) failures.push(failure('EXTRACTION_MISSING', `来源 ${id} 在 extraction/index.jsonl 没有登记`, { ref: id }));
  for (const b of badStatus) failures.push(failure('EXTRACTION_STATUS_INVALID', `来源 ${b.sourceId} 的提取状态非法：${String(b.status)}`, { ref: b.sourceId }));
  if (failures.length > 0) return fail(scope, failures);
  return ok(scope, { index: { sources: entries.length, counts } });
}

/** Basic extraction-integrity: verify registered output file hashes. */
export async function extractionIntegrity(ctx) {
  const index = await extractionIndex(ctx);
  if (!index.exists || index.error) {
    return fail({ examined: 0, files: 0, mismatched: 0 }, [failure('EXTRACTION_INCOMPLETE', index.error ? `提取索引无法解析：${index.error}` : '提取索引 extraction/index.jsonl 缺失')]);
  }
  const registered = [];
  for (const row of index.rows) {
    if (Array.isArray(row?.files)) {
      for (const f of row.files) {
        if (f && typeof f.path === 'string' && typeof f.sha256 === 'string') registered.push({ path: f.path, sha256: f.sha256 });
      }
    }
    if (row?.hashes && typeof row.hashes === 'object') {
      for (const [p, sha] of Object.entries(row.hashes)) {
        if (typeof p === 'string' && typeof sha === 'string') registered.push({ path: p, sha256: sha });
      }
    }
  }
  const mismatched = [];
  const missing = [];
  for (const f of registered) {
    const abs = runRel(ctx, f.path);
    if (!abs || !(await pathExists(abs))) {
      missing.push(f.path);
      continue;
    }
    const actual = await hashFile(abs);
    if (actual !== f.sha256) mismatched.push({ path: f.path, expected: f.sha256, actual });
  }
  const scope = { examined: registered.length, files: registered.length, mismatched: mismatched.length, missing: missing.length };
  if (registered.length === 0) {
    return fail(scope, [failure('EXTRACTION_INDEX_EMPTY', '提取索引未登记任何可校验文件（空检查不得通过）')]);
  }
  const failures = [];
  for (const m of mismatched) failures.push(failure('EXTRACTION_TAMPERED', `提取产物哈希不符：${m.path}`, { path: m.path }));
  for (const m of missing) failures.push(failure('EXTRACTION_FILE_MISSING', `提取产物缺失：${m}`, { path: m }));
  if (failures.length > 0) return fail(scope, failures);
  return ok(scope, { files: registered.length });
}
