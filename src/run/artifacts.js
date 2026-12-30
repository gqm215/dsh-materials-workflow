/**
 * Declared stage artifacts: resolve `{{candidate}}`, observe (stat + hash)
 * and compare observations between submit Phase A and Phase B (§4.4.1).
 */

import path from 'node:path';
import { stat } from 'node:fs/promises';
import { hashFile } from '../fsx.js';
import { MaterialsError } from '../errors.js';

function safeDeclaredPath(raw) {
  const rel = String(raw).replace(/\\/g, '/');
  if (!rel || rel.startsWith('/') || /^[A-Za-z]:/.test(rel) || rel.startsWith('//')) {
    throw new MaterialsError('INVALID_ARGUMENT', { message: `阶段 artifacts 声明了非法路径：${String(raw)}`, details: { artifact: String(raw) } });
  }
  if (rel.split('/').some((p) => p === '' || p === '.' || p === '..')) {
    throw new MaterialsError('INVALID_ARGUMENT', { message: `阶段 artifacts 不允许空段/./..：${String(raw)}`, details: { artifact: String(raw) } });
  }
  return rel;
}

/**
 * Resolve the declared artifacts of a stage definition to run-relative paths.
 * `{{candidate}}` => `50_final/candidate/<deliverable.file>`.
 */
export function resolveDeclaredArtifacts(stageDef, requirement) {
  const list = Array.isArray(stageDef?.artifacts) ? stageDef.artifacts : [];
  const format = requirement?.deliverable?.format ?? null;
  // Format-conditional artifacts: faithful-reconstruct's render stage declares
  // `50_final/build/textbook.tex`, which only exists on the LaTeX/PDF route.
  // On the md/html fallback (`--format md`) the engine renders via builtin-md
  // and no .tex source is produced, so that artifact is not required/observed.
  const entries = list.filter((raw) => {
    const text = String(raw);
    if (stageDef?.kind === 'render' && text === '50_final/build/textbook.tex' && format !== 'pdf') return false;
    return true;
  });
  return entries.map((raw) => {
    const text = String(raw);
    let rel;
    if (text === '{{candidate}}') rel = `50_final/candidate/${requirement.deliverable.file}`;
    else if (text.includes('{{deliverable}}')) rel = text.split('{{deliverable}}').join(`deliverables/${requirement.id}/${requirement.deliverable.file}`);
    else rel = text;
    return { path: safeDeclaredPath(rel), declared: text };
  });
}

/** Observe each declared artifact (stat + sha256); missing => exists:false. */
export async function observeArtifacts(runDir, declared) {
  const obs = {};
  const list = [];
  for (const item of declared) {
    const abs = path.join(path.resolve(runDir), ...item.path.split('/'));
    let entry = { path: item.path, declared: item.declared, exists: false, isFile: false, bytes: 0, sha256: null };
    try {
      // eslint-disable-next-line no-await-in-loop -- small declared list
      const info = await stat(abs);
      if (info.isFile()) {
        entry = { ...entry, exists: true, isFile: true, bytes: info.size, sha256: await hashFile(abs) };
      }
    } catch {
      /* missing artifact: required-artifacts reports it */
    }
    obs[item.path] = entry;
    list.push(entry);
  }
  return { obs, list };
}

/** Compare two observations; returns differing paths (exists/bytes/sha256). */
export function artifactDiff(beforeList, afterList) {
  const byPath = new Map((afterList ?? []).map((a) => [a.path, a]));
  const diffs = [];
  for (const b of beforeList ?? []) {
    const a = byPath.get(b.path);
    if (!a || a.exists !== b.exists || a.bytes !== b.bytes || a.sha256 !== b.sha256) {
      diffs.push({ path: b.path, before: { exists: b.exists, bytes: b.bytes, sha256: b.sha256 }, after: a ? { exists: a.exists, bytes: a.bytes, sha256: a.sha256 } : null });
    }
  }
  if ((afterList ?? []).length !== (beforeList ?? []).length) diffs.push({ path: '<list>', before: beforeList?.length ?? 0, after: afterList?.length ?? 0 });
  return diffs;
}
