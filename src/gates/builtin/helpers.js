/**
 * Shared helpers for built-in gate checks (spec §6.4.1).
 * Every check returns `{ok, scope, evidence?, failures?, sample?, detail?}`;
 * `evaluateChecks` enforces the vacuous-scope rule and checkId assignment.
 */

import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { hashFile, pathExists, readJsonIfExists } from '../../fsx.js';
import { normalizeHeading, normalizeText } from '../../run/util.js';

export { normalizeText, normalizeHeading };

export function ok(scope, evidence = undefined, extra = {}) {
  return { ok: true, scope, ...(evidence !== undefined ? { evidence } : {}), ...extra };
}

export function fail(scope, failures, extra = {}) {
  const list = Array.isArray(failures) ? failures : [failures];
  const detail = extra.detail ?? list.map((f) => f?.message ?? f?.code ?? String(f)).join('; ');
  return { ok: false, ...extra, scope, failures: list, detail };
}

export function failure(code, message, extra = {}) {
  return { code, message, ...extra };
}

export async function readText(abs) {
  try {
    return await readFile(abs, 'utf8');
  } catch {
    return null;
  }
}

export async function readJsonSafe(abs) {
  try {
    return await readJsonIfExists(abs);
  } catch {
    return undefined;
  }
}

export async function readJsonlSafe(abs) {
  const text = await readText(abs);
  if (text === null) return { exists: false, rows: [], error: null };
  const rows = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      rows.push(JSON.parse(line));
    } catch (err) {
      return { exists: true, rows, error: `line ${i + 1}: ${err.message}` };
    }
  }
  return { exists: true, rows, error: null };
}

/** Resolve a run-relative POSIX path; rejects absolute paths and `..`. */
export function runRel(ctx, rel) {
  const value = String(rel ?? '').replace(/\\/g, '/');
  if (!value || value.startsWith('/') || /^[A-Za-z]:/.test(value)) return null;
  const parts = value.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return null;
  return path.join(ctx.runDir, ...parts);
}

export function candidateRel(requirement) {
  return `50_final/candidate/${requirement.deliverable.file}`;
}

export function effectiveAdapter(ctx) {
  const fmt = ctx.requirement?.deliverable?.format;
  if (fmt === 'md') return 'builtin-md';
  if (fmt === 'html') return 'builtin-html';
  if (fmt === 'docx') return 'office-docx';
  if (fmt === 'pptx') return 'office-pptx';
  if (fmt === 'pdf') {
    const wf = ctx.workflow ?? {};
    if (wf.render?.pdf === 'latex' || wf.id === 'faithful-reconstruct') return 'latex-pdf';
    return 'office-pdf';
  }
  return 'builtin-md';
}

export function adapterWriter(adapter) {
  return ['builtin-md', 'builtin-html'].includes(adapter) ? 'engine' : 'agent';
}

export async function candidateInfo(ctx) {
  const file = ctx.requirement.deliverable.file;
  const rel = candidateRel(ctx.requirement);
  const abs = path.join(ctx.runDir, ...rel.split('/'));
  let info = null;
  let sha256 = null;
  let text = null;
  try {
    const { stat } = await import('node:fs/promises');
    const st = await stat(abs);
    if (st.isFile()) {
      info = { bytes: st.size };
      sha256 = await hashFile(abs);
      if (ctx.requirement.deliverable.format === 'md' || ctx.requirement.deliverable.format === 'html') text = await readText(abs);
    }
  } catch {
    info = null;
  }
  return { file, rel, abs, exists: Boolean(info), bytes: info?.bytes ?? 0, sha256, text };
}

export async function sidecarInfo(ctx) {
  const rel = '50_final/deliverable.txt';
  const abs = path.join(ctx.runDir, '50_final', 'deliverable.txt');
  const text = await readText(abs);
  let sha256 = null;
  try {
    sha256 = await hashFile(abs);
  } catch {
    sha256 = null;
  }
  return { rel, abs, exists: text !== null, text: text ?? '', sha256, chars: normalizeText(text ?? '').length };
}

export async function traceabilityFinalInfo(ctx) {
  const rel = '50_final/traceability.json';
  const abs = path.join(ctx.runDir, '50_final', 'traceability.json');
  const doc = await readJsonSafe(abs);
  let sha256 = null;
  try {
    sha256 = await hashFile(abs);
  } catch {
    sha256 = null;
  }
  return { rel, abs, exists: doc !== null && doc !== undefined, doc, sha256 };
}

export async function finalMapInfo(ctx) {
  const rel = '50_final/final-map.json';
  const abs = path.join(ctx.runDir, '50_final', 'final-map.json');
  const doc = await readJsonSafe(abs);
  let sha256 = null;
  try {
    sha256 = await hashFile(abs);
  } catch {
    sha256 = null;
  }
  return { rel, abs, exists: doc !== null && doc !== undefined, doc, sha256 };
}

export async function renderRecordInfo(ctx) {
  const rel = '50_final/render.json';
  const abs = path.join(ctx.runDir, '50_final', 'render.json');
  const doc = await readJsonSafe(abs);
  let sha256 = null;
  try {
    sha256 = await hashFile(abs);
  } catch {
    sha256 = null;
  }
  return { rel, abs, exists: doc !== null && doc !== undefined, doc, sha256 };
}

export async function claimsInfo(ctx) {
  const rel = '20_corpus/claims.jsonl';
  const abs = path.join(ctx.runDir, '20_corpus', 'claims.jsonl');
  const result = await readJsonlSafe(abs);
  return { rel, abs, ...result };
}

/** Key claims = claims with `key:true` (acceptance-referenced upgrade is PR-04). */
export async function keyClaimIds(ctx) {
  const info = await claimsInfo(ctx);
  return info.rows.filter((c) => c && c.key === true && typeof c.id === 'string').map((c) => c.id);
}

export async function gapsInfo(ctx) {
  const abs = path.join(ctx.runDir, 'ledger', 'gaps.json');
  const doc = await readJsonSafe(abs);
  const gaps = Array.isArray(doc?.gaps) ? doc.gaps : [];
  return { exists: doc !== null && doc !== undefined, doc, gaps };
}

export function statusOfFinding(f) {
  const s = f?.status ?? 'open';
  return s;
}

export function isOpenBlockingOrMajor(f) {
  const sev = f?.severity;
  const status = statusOfFinding(f);
  return (sev === 'blocking' || sev === 'major') && status !== 'resolved' && status !== 'closed' && status !== 'accepted';
}

export function headingsFromText(text) {
  const set = new Set();
  for (const line of String(text ?? '').split('\n')) {
    const m = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) set.add(normalizeHeading(m[2]));
    const h = /<h[1-3][^>]*>(.*?)<\/h[1-3]>/gi;
    let hm;
    while ((hm = h.exec(line))) set.add(normalizeHeading(hm[1].replace(/<[^>]+>/g, '')));
  }
  return set;
}

/**
 * Resolve a parameter that may name a file (`file`) or an engine-derived
 * default path. Returns the run-relative path or null for config errors.
 */
export function paramFile(ctx, params, fallbackRel = null) {
  if (typeof params?.file === 'string' && params.file.length > 0) return params.file;
  return fallbackRel;
}

export { pathExists, hashFile };
