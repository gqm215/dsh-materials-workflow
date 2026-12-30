/**
 * Run directory layout + directory-contract validation (spec §4.1, §4.2).
 *
 * `requirements/<req-id>.json`, `directories.work/deliverables/evidence` come
 * from the requirement (defaults `_dsh`, `deliverables/<req-id>`,
 * `evidence/<req-id>`); configurable values were validated at start/revise.
 */

import path from 'node:path';
import {
  DEFAULT_DIRECTORIES,
  DEFAULT_WORK_DIR,
  EVIDENCE_DIR,
  REQ_ID_PLACEHOLDER,
  REQUIREMENTS_DIR,
  RUN_PATHS,
  RUNS_DIR_NAME,
  WORKSPACE_DEFINITIONS_DIR,
  RUN_META_DIR,
} from '../constants.js';
import { readJsonIfExists } from '../fsx.js';
import { MaterialsError } from '../errors.js';

export function resolveWorkspace(workspace) {
  if (typeof workspace !== 'string' || workspace.length === 0) {
    throw new MaterialsError('INVALID_ARGUMENT', { message: 'workspace 必须是非空路径字符串' });
  }
  return path.resolve(workspace);
}

function expandPlaceholder(value, reqId) {
  return String(value).split(REQ_ID_PLACEHOLDER).join(reqId);
}

/** Normalize a directory value to a clean POSIX relative path or throw. */
export function normalizeRelDir(value, field) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new MaterialsError('DIRECTORY_CONFLICT', {
      message: `${field} 必须是非空相对目录（POSIX 路径）`,
      details: { field, value: value ?? null },
    });
  }
  let rel = value.replace(/\\/g, '/');
  if (rel.startsWith('/') || /^[A-Za-z]:/.test(rel) || rel.startsWith('//')) {
    throw new MaterialsError('DIRECTORY_CONFLICT', {
      message: `${field} 必须是工作区内的相对路径（收到 ${value}）`,
      details: { field, value },
    });
  }
  const segments = rel.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) {
    throw new MaterialsError('DIRECTORY_CONFLICT', {
      message: `${field} 不允许空段/./..（收到 ${value}）`,
      details: { field, value },
    });
  }
  return segments.join('/');
}

function comparable(p) {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** True when a === b or one is an ancestor of the other. */
export function dirsOverlap(a, b) {
  const ca = comparable(a);
  const cb = comparable(b);
  if (ca === cb) return true;
  const rel = path.relative(ca, cb);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return true;
  const rel2 = path.relative(cb, ca);
  return Boolean(rel2) && !rel2.startsWith('..') && !path.isAbsolute(rel2);
}

/**
 * Resolve requirement directories (already expanded) and validate the
 * workspace-level mutual-exclusion matrix (§4.1). Returns absolute paths.
 */
export function resolveDirectories(workspace, requirement) {
  const ws = resolveWorkspace(workspace);
  const reqId = requirement?.id ?? '<req-id>';
  const raw = requirement?.directories ?? {};
  const merged = { ...DEFAULT_DIRECTORIES, ...raw };
  const rels = {
    work: normalizeRelDir(expandPlaceholder(merged.work ?? DEFAULT_WORK_DIR, reqId), 'directories.work'),
    deliverables: normalizeRelDir(expandPlaceholder(merged.deliverables, reqId), 'directories.deliverables'),
    evidence: normalizeRelDir(expandPlaceholder(merged.evidence, reqId), 'directories.evidence'),
    requirements: REQUIREMENTS_DIR,
    definitions: WORKSPACE_DEFINITIONS_DIR,
  };
  const abs = Object.fromEntries(Object.entries(rels).map(([k, v]) => [k, path.resolve(ws, v)]));
  for (const [k, v] of Object.entries(abs)) {
    if (!dirsOverlap(ws, v) && comparable(ws) !== comparable(v) && v !== ws) {
      // A directory is inside the workspace iff workspace is an ancestor or equal.
      if (!dirsOverlap(v, ws)) {
        throw new MaterialsError('DIRECTORY_CONFLICT', {
          message: `directories.${k} 必须位于工作区内：${rels[k]}`,
          details: { field: `directories.${k}`, value: rels[k] },
        });
      }
    }
  }
  // Pairwise mutual exclusion among work/deliverables/evidence/requirements/.dsh/materials.
  const exclusive = ['work', 'deliverables', 'evidence', 'requirements', 'definitions'];
  for (let i = 0; i < exclusive.length; i += 1) {
    for (let j = i + 1; j < exclusive.length; j += 1) {
      const a = exclusive[i];
      const b = exclusive[j];
      if (dirsOverlap(abs[a], abs[b])) {
        throw new MaterialsError('DIRECTORY_CONFLICT', {
          message: `目录必须两两互斥：${a}（${rels[a]}）与 ${b}（${rels[b]}）重叠或互相包含`,
          details: { a: rels[a], b: rels[b] },
        });
      }
    }
  }
  // sources.dirs must not overlap any engine dir, must not be the workspace
  // root, and must not nest each other.
  const sourceDirs = requirement?.sources?.dirs ?? [];
  const sourceAbs = [];
  for (const dir of sourceDirs) {
    const rel = normalizeRelDir(dir, 'sources.dirs[]');
    const absDir = path.resolve(ws, rel);
    if (comparable(absDir) === comparable(ws)) {
      throw new MaterialsError('DIRECTORY_CONFLICT', {
        message: 'sources.dirs 不得是工作区根目录',
        details: { source: rel },
      });
    }
    if (!dirsOverlap(ws, absDir)) {
      throw new MaterialsError('DIRECTORY_CONFLICT', {
        message: `sources.dirs 必须位于工作区内：${rel}`,
        details: { source: rel },
      });
    }
    for (const key of exclusive) {
      if (dirsOverlap(absDir, abs[key])) {
        throw new MaterialsError('DIRECTORY_CONFLICT', {
          message: `sources.dirs ${rel} 与 ${key}（${rels[key]}）重叠或互相包含`,
          details: { source: rel, field: key },
        });
      }
    }
    for (const other of sourceAbs) {
      if (dirsOverlap(absDir, other.abs)) {
        throw new MaterialsError('DIRECTORY_CONFLICT', {
          message: `sources.dirs 之间不得嵌套/重叠：${rel} 与 ${other.rel}`,
          details: { a: rel, b: other.rel },
        });
      }
    }
    sourceAbs.push({ rel, abs: absDir });
  }
  return { ...abs, rels, sources: sourceAbs.map((s) => s.abs), sourceRels: sourceAbs.map((s) => s.rel), workspace: ws };
}

/** Directory values stored in the requirement (expanded, POSIX relative). */
export function expandedDirectoryValues(requirement, reqId) {
  const raw = requirement?.directories ?? {};
  const id = reqId ?? requirement?.id ?? '<req-id>';
  return {
    work: normalizeRelDir(expandPlaceholder(raw.work ?? DEFAULT_WORK_DIR, id), 'directories.work'),
    deliverables: normalizeRelDir(expandPlaceholder(raw.deliverables ?? DEFAULT_DIRECTORIES.deliverables, id), 'directories.deliverables'),
    evidence: normalizeRelDir(expandPlaceholder(raw.evidence ?? DEFAULT_DIRECTORIES.evidence, id), 'directories.evidence'),
  };
}

/** Run layout for a requirement + runId (runId == requirement.id). */
export function runLayout(workspace, requirement, runId = requirement?.id) {
  const ws = resolveWorkspace(workspace);
  const dirs = resolveDirectories(ws, { ...requirement, id: runId });
  const workRel = dirs.rels.work;
  const runDir = path.join(dirs.work, RUNS_DIR_NAME, runId);
  return {
    workspace: ws,
    runId,
    workDir: dirs.work,
    workRel,
    runsDir: path.join(dirs.work, RUNS_DIR_NAME),
    runDir,
    workflowDir: path.join(runDir, RUN_META_DIR),
    requirementsDir: dirs.requirements,
    requirementFile: path.join(dirs.requirements, `${runId}.json`),
    deliverablesDir: dirs.deliverables,
    deliverableFile: path.join(dirs.deliverables, requirement?.deliverable?.file ?? 'deliverable.md'),
    evidenceDir: dirs.evidence,
    evidenceRel: dirs.rels.evidence,
    deliverablesRel: dirs.rels.deliverables,
    intakeIdempotencyDir: path.join(dirs.work, '.intake', 'idempotency'),
    startLockDir: path.join(dirs.work, '.start.lock'),
  };
}

/** Absolute path inside a run directory from a POSIX relative run path. */
export function runPath(runDir, rel) {
  return path.join(path.resolve(runDir), ...String(rel).split('/'));
}

export function runFile(runDir, key) {
  return runPath(runDir, RUN_PATHS[key] ?? key);
}

/** Read the requirement snapshot stored in the run (`.workflow/requirement.json`). */
export async function loadRequirementSnapshot(runDir) {
  return readJsonIfExists(path.join(path.resolve(runDir), RUN_PATHS.requirementSnapshot));
}

export async function loadDefinitionSnapshot(runDir) {
  return readJsonIfExists(path.join(path.resolve(runDir), RUN_PATHS.definitionSnapshot));
}

export async function loadPresetSnapshot(runDir) {
  return readJsonIfExists(path.join(path.resolve(runDir), RUN_PATHS.presetSnapshot));
}

export async function loadRubricSnapshot(runDir) {
  return readJsonIfExists(path.join(path.resolve(runDir), RUN_PATHS.rubricSnapshot));
}

export async function loadRequestSnapshot(runDir) {
  return readJsonIfExists(path.join(path.resolve(runDir), RUN_PATHS.request));
}

/**
 * Resolve layout for an existing run by reading the requirement snapshot
 * (falling back to default directories when the snapshot is missing).
 */
export async function layoutForRun(workspace, runId, { requirement = undefined, workDir = null } = {}) {
  const ws = resolveWorkspace(workspace);
  let req = requirement;
  let runDirGuess;
  if (!req) {
    runDirGuess = path.join(ws, workDir ?? DEFAULT_WORK_DIR, RUNS_DIR_NAME, runId);
    req = await loadRequirementSnapshot(runDirGuess);
  }
  if (!req) {
    // No snapshot: default layout (still able to locate state for diagnostics).
    return runLayout(ws, { id: runId, deliverable: { file: 'deliverable.md' }, directories: undefined }, runId);
  }
  return runLayout(ws, { ...req, id: runId }, runId);
}

/** Find a run directory for `runId` under the default work dir. */
export function defaultRunDir(workspace, runId) {
  return path.join(resolveWorkspace(workspace), DEFAULT_WORK_DIR, RUNS_DIR_NAME, runId);
}

/** List candidate run dirs under `<work>/runs` (default work dir only). */
export function defaultRunsDir(workspace) {
  return path.join(resolveWorkspace(workspace), DEFAULT_WORK_DIR, RUNS_DIR_NAME);
}

export { RUN_PATHS, RUN_META_DIR, EVIDENCE_DIR, REQUIREMENTS_DIR };
