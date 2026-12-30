/**
 * Frozen source enumeration + manifest building (spec §4.6, §3.9).
 * Shared by start (build manifest), manifest-integrity check and evidence.
 */

import path from 'node:path';
import { hashFile, listFiles, pathExists } from '../fsx.js';
import { nowIso } from '../time.js';
import { isIgnoredSourcePath, matchGlob, toPosixPath } from './source-util.js';

export const SOURCE_KIND_BY_EXT = Object.freeze({
  '.md': 'md',
  '.markdown': 'md',
  '.txt': 'txt',
  '.docx': 'docx',
  '.pptx': 'pptx',
  '.pdf': 'pdf',
  '.html': 'html',
  '.htm': 'html',
  '.png': 'image',
  '.jpg': 'image',
  '.jpeg': 'image',
  '.gif': 'image',
  '.webp': 'image',
  '.bmp': 'image',
  '.svg': 'image',
});

export function sourceKind(ext) {
  return SOURCE_KIND_BY_EXT[String(ext).toLowerCase()] ?? 'unsupported';
}

export function isSourceInScope(relPosix, requirement) {
  const dirs = requirement?.sources?.dirs ?? [];
  return dirs.some((dir) => {
    const prefix = String(dir).replace(/\\/g, '/').replace(/\/+$/, '');
    return relPosix === prefix || relPosix.startsWith(`${prefix}/`);
  });
}

function includeExcludeMatch(relInDir, sources) {
  const include = Array.isArray(sources?.include) && sources.include.length > 0 ? sources.include : null;
  const exclude = Array.isArray(sources?.exclude) && sources.exclude.length > 0 ? sources.exclude : null;
  if (exclude && exclude.some((pat) => matchGlob(relInDir, pat))) return 'excluded';
  if (include && !include.some((pat) => matchGlob(relInDir, pat))) return 'not-included';
  return null;
}

/**
 * Enumerate all source files under `requirement.sources.dirs`.
 * - ignores OS temp/thumbnail names plus `*.tmp` (see util IGNORED_SOURCE_PATTERNS) and include/exclude
 * - never follows symlinks; non-included/ignored files are reported in `skipped`
 * - sorted by workspace-relative POSIX path (UTF-16 code units)
 * Returns `{files:[{path, abs, bytes, sha256, ext, kind}], skipped:[{path, reason}], missingDirs}`.
 */
export async function enumerateSources(workspace, requirement, { hash = true, clock } = {}) {
  const ws = path.resolve(workspace);
  const sources = requirement?.sources ?? { dirs: [] };
  const files = [];
  const skipped = [];
  const missingDirs = [];
  for (const dirRel of sources.dirs ?? []) {
    const dirPosix = String(dirRel).replace(/\\/g, '/').replace(/\/+$/, '');
    const dirAbs = path.resolve(ws, dirPosix);
    if (!(await pathExists(dirAbs))) {
      missingDirs.push(dirPosix);
      continue;
    }
    const listed = await listFiles(dirAbs, { recursive: true, allowMissing: true });
    for (const relInDir of listed) {
      const wsRel = toPosixPath(`${dirPosix}/${relInDir}`);
      if (isIgnoredSourcePath(relInDir) || isIgnoredSourcePath(wsRel)) {
        skipped.push({ path: wsRel, reason: 'ignored-name' });
        continue;
      }
      const filter = includeExcludeMatch(relInDir, sources);
      if (filter) {
        skipped.push({ path: wsRel, reason: filter });
        continue;
      }
      const abs = path.resolve(dirAbs, relInDir);
      let bytes;
      let sha256 = null;
      try {
        const info = await import('node:fs/promises').then((m) => m.stat(abs));
        if (!info.isFile()) continue;
        bytes = info.size;
        if (hash) sha256 = await hashFile(abs);
      } catch {
        skipped.push({ path: wsRel, reason: 'unreadable' });
        continue;
      }
      const ext = path.extname(relInDir).toLowerCase();
      files.push({ path: wsRel, abs, bytes, sha256, ext, kind: sourceKind(ext) });
    }
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  skipped.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { files, skipped, missingDirs };
}

/** Manifest entries from enumerated sources: S001… in sorted path order. */
export function buildManifestEntries(files, now = nowIso()) {
  return files.map((f, i) => ({
    id: `S${String(i + 1).padStart(3, '0')}`,
    path: f.path,
    bytes: f.bytes,
    sha256: f.sha256,
    ext: f.ext,
    kind: f.kind,
    registeredAt: now,
  }));
}

/** Serialize manifest entries as JSONL text (one compact object per line). */
export function manifestText(entries) {
  return entries.map((e) => JSON.stringify(e)).join('\n') + (entries.length > 0 ? '\n' : '');
}

export function parseManifest(text) {
  const entries = [];
  for (const line of String(text ?? '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const value = JSON.parse(trimmed);
    if (!value || typeof value !== 'object') throw new Error('manifest line must be an object');
    entries.push(value);
  }
  return entries;
}
