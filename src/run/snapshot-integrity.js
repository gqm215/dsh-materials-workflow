/**
 * Snapshot hash binding (BL-8/BL-9 hardening):
 * `.workflow/{definition,preset,rubric,requirement,request}.json` and
 * `00_intake/manifest.jsonl` are the authoritative inputs every gate evaluates
 * against, so their bytes must equal `state.hashes.*` at every write/verify
 * point. A modified snapshot (e.g. weakened acceptance / minChars / rubric) is
 * rejected with SNAPSHOT_TAMPERED instead of being silently trusted.
 */

import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { readJsonIfExists } from '../fsx.js';
import { hashText } from '../fsx.js';
import { MaterialsError } from '../errors.js';
import { RUN_PATHS } from '../constants.js';

const BINDINGS = Object.freeze([
  ['definition', RUN_PATHS.definitionSnapshot],
  ['preset', RUN_PATHS.presetSnapshot],
  ['rubric', RUN_PATHS.rubricSnapshot],
  ['requirement', RUN_PATHS.requirementSnapshot],
  ['request', RUN_PATHS.request],
  ['manifest', RUN_PATHS.manifest],
]);

/**
 * Assert snapshot bytes match state.hashes. `rubric` may legitimately be null
 * (no rubric in the workflow); when the state hash is null the file is only
 * checked when present and non-null.
 * @throws {MaterialsError} SNAPSHOT_TAMPERED
 */
export async function assertSnapshotIntegrity({ runDir, state } = {}) {
  if (!state || state.schemaVersion !== 2 || state.legacy === true || state.readOnly === true) return;
  const dir = path.resolve(runDir);
  const hashes = state.hashes ?? {};
  const failures = [];
  for (const [key, rel] of BINDINGS) {
    const expected = hashes[key] ?? null;
    if (expected === null && key === 'rubric') {
      // Null rubric: a `null\n` placeholder is allowed; any non-null content is
      // not hash-bound and therefore suspicious.
      try {
        const text = await readFile(path.join(dir, ...rel.split('/')), 'utf8');
        if (text.trim() !== 'null') failures.push({ key, rel, expected: null, actual: hashText(text), reason: 'rubric-snapshot-ungrounded' });
      } catch {
        /* missing null rubric file is fine */
      }
      continue;
    }
    if (typeof expected !== 'string') {
      failures.push({ key, rel, expected: null, actual: null, reason: 'state-hash-missing' });
      continue;
    }
    let bytes;
    try {
      bytes = await readFile(path.join(dir, ...rel.split('/')));
    } catch {
      failures.push({ key, rel, expected, actual: null, reason: 'snapshot-missing' });
      continue;
    }
    const actual = hashText(bytes.toString('utf8'));
    if (actual !== expected) failures.push({ key, rel, expected, actual, reason: 'hash-mismatch' });
  }
  // requirements/<runId>.json must agree with the requirement snapshot when the
  // file exists (it is written at start and on revise).
  if (typeof hashes.requirement === 'string') {
    try {
      const ws = path.resolve(dir, '..', '..', '..');
      const reqFile = path.join(ws, 'requirements', `${state.runId}.json`);
      const bytes = await readFile(reqFile);
      if (hashText(bytes.toString('utf8')) !== hashes.requirement) {
        failures.push({ key: 'requirements', rel: `requirements/${state.runId}.json`, expected: hashes.requirement, actual: hashText(bytes.toString('utf8')), reason: 'hash-mismatch' });
      }
    } catch {
      /* missing requirements file is checked by publish cleanup; snapshot is authoritative here */
    }
  }
  // Template snapshot: when a template record exists its file hash must equal
  // state.hashes.templatesSnapshot (empty-set hash when no template).
  try {
    const snap = await readJsonIfExists(path.join(dir, '.workflow', 'templates', 'snapshot.json'));
    if (snap && typeof snap.snapshotRel === 'string' && typeof hashes.templatesSnapshot === 'string') {
      const bytes = await readFile(path.join(dir, ...snap.snapshotRel.split('/')));
      if (hashText(bytes.toString('utf8')) !== hashes.templatesSnapshot) {
        failures.push({ key: 'templatesSnapshot', rel: snap.snapshotRel, expected: hashes.templatesSnapshot, actual: hashText(bytes.toString('utf8')), reason: 'hash-mismatch' });
      }
    }
  } catch {
    /* no template snapshot record */
  }
  if (failures.length > 0) {
    throw new MaterialsError('SNAPSHOT_TAMPERED', {
      message: `运行快照与 state.hashes 不一致（疑似篡改）：${failures.slice(0, 4).map((f) => `${f.rel}:${f.reason}`).join('; ')}`,
      details: { runId: state.runId, failures },
    });
  }
}

export default { assertSnapshotIntegrity };
