/**
 * Key claims (§6.3.1): `key:true` ∪ claims referenced by acceptance rows of
 * the traceability matrix (draft or final). Mirrors src/ledger/claims.js
 * `computeKeyClaims` (frozen verify.js contract) so gates/evidence/report use
 * one口径.
 */

import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { readJsonIfExists } from '../fsx.js';

async function readClaimsRows(runDir) {
  try {
    const text = await readFile(path.join(path.resolve(runDir), '20_corpus', 'claims.jsonl'), 'utf8');
    const rows = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try { rows.push(JSON.parse(line)); } catch { /* malformed lines are reported by claims-sources */ }
    }
    return rows;
  } catch {
    return [];
  }
}

async function readTraceRows(runDir) {
  for (const rel of ['50_final/traceability.json', '30_draft/traceability.json']) {
    // eslint-disable-next-line no-await-in-loop
    const doc = await readJsonIfExists(path.join(path.resolve(runDir), ...rel.split('/'))).catch(() => null);
    if (doc && Array.isArray(doc.rows)) return doc.rows;
  }
  return [];
}

/** @returns {Promise<string[]>} sorted unique key-claim ids */
export async function computeKeyClaimIds({ runDir, claims = null, traceRows = null } = {}) {
  const rows = claims ?? (await readClaimsRows(runDir));
  const keySet = new Set((rows ?? []).filter((c) => c && c.key === true && typeof c.id === 'string').map((c) => c.id));
  const trace = traceRows ?? (await readTraceRows(runDir));
  for (const row of trace ?? []) {
    if (!row || row.kind !== 'acceptance' || !Array.isArray(row.evidence)) continue;
    for (const e of row.evidence) if (e && e.type === 'claim' && typeof e.ref === 'string') keySet.add(e.ref);
  }
  return [...keySet].sort();
}

export { readTraceRows };
