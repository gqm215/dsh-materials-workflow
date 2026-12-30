/**
 * Verification subject (§6.7.2): the exact set of bytes/hashes a verifier
 * report is bound to. Shared by verify-lite and the verification-complete gate
 * (kept in its own module to avoid import cycles).
 */

import path from 'node:path';
import { readdir } from 'node:fs/promises';
import { hashFile, readJsonIfExists } from '../fsx.js';
import { RUN_PATHS } from '../constants.js';
import { readBoard } from './board-lite.js';
import { hashCanonical } from './util.js';

async function hashOrNull(file) {
  try {
    return await hashFile(file);
  } catch {
    return null;
  }
}

/**
 * Resolve the draft artifact for the verification subject (BL-10). Faithful
 * workflows draft `30_draft/textbook.md`; the default is `30_draft/draft.md`.
 * The frozen verify-lite path calls this without a workflow definition, so
 * when no workflow is supplied prefer whichever of the two exists (or the
 * single `30_draft/*.md`), deterministically.
 */
async function pickDraftRel(dir, requirement, workflow) {
  if (workflow && Array.isArray(workflow.stages)) {
    const stages = workflow.stages ?? [];
    const renderIdx = stages.findIndex((s) => s.kind === 'render');
    const limit = renderIdx === -1 ? stages.length : renderIdx;
    for (let i = 0; i < limit; i += 1) {
      const s = stages[i];
      if (s?.kind !== 'work') continue;
      const a = (s.artifacts ?? []).find((p) => typeof p === 'string' && /^30_draft\/[^/]+\.md$/.test(p));
      if (a) return a;
    }
  }
  for (const rel of ['30_draft/draft.md', '30_draft/textbook.md']) {
    // eslint-disable-next-line no-await-in-loop
    try {
      await hashFile(path.join(dir, ...rel.split('/')));
      return rel;
    } catch { /* try next */ }
  }
  try {
    const names = (await readdir(path.join(dir, '30_draft'))).filter((n) => n.endsWith('.md')).sort();
    if (names.length > 0) return `30_draft/${names[0]}`;
  } catch { /* no draft dir */ }
  return '30_draft/draft.md';
}

/**
 * @param {object} opts
 * @param {string} opts.runDir
 * @param {object} [opts.requirement]
 * @param {object} opts.state
 * @param {object} [opts.board]
 * @param {number|null} [opts.boardRevisionOverride] claim-time board revision
 *   (so the claim's own board bump does not stale the verifier's copy)
 */
export async function computeVerifySubject({ runDir, requirement = null, state = null, board = null, boardRevisionOverride = null, workflow = null }) {
  const dir = path.resolve(runDir);
  let req = requirement;
  if (!req) req = await readJsonIfExists(path.join(dir, RUN_PATHS.requirementSnapshot)).catch(() => null);
  const file = req?.deliverable?.file ?? 'deliverable.md';
  const draftRel = await pickDraftRel(dir, req, workflow);
  const b = board ?? (await readBoard(dir, { runId: state?.runId }));
  let coverageRevision = state?.dataRevisions?.coverage ?? 0;
  try {
    const cov = await readJsonIfExists(path.join(dir, 'ledger', 'coverage.json'));
    if (cov && Number.isInteger(cov.revision)) coverageRevision = cov.revision;
  } catch {
    /* coverage unreadable: fall back to state.dataRevisions.coverage */
  }
  return {
    candidateSha256: await hashOrNull(path.join(dir, '50_final', 'candidate', file)),
    deliverableFile: file,
    sidecarSha256: await hashOrNull(path.join(dir, '50_final', 'deliverable.txt')),
    draftSha256: draftRel ? await hashOrNull(path.join(dir, ...draftRel.split('/'))) : null,
    draftFile: draftRel,
    claimsSha256: await hashOrNull(path.join(dir, '20_corpus', 'claims.jsonl')),
    traceabilitySha256: await hashOrNull(path.join(dir, '50_final', 'traceability.json')),
    finalMapSha256: await hashOrNull(path.join(dir, '50_final', 'final-map.json')),
    // NB-R1: acceptance criteria are part of what verification attests to;
    // revising acceptance invalidates a verification report bound to the old set.
    acceptanceHash: hashCanonical(req?.acceptance ?? []),
    coverageRevision,
    boardRevision: boardRevisionOverride ?? (Number.isInteger(b?.revision) ? b.revision : state?.dataRevisions?.board ?? 0),
  };
}
