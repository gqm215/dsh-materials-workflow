/**
 * Rule-based NL intake / high-confidence assessment (spec §5.3, §5.6.2–5.6.4,
 * §3.2.2, §4.1, §9.6). Pure/async rules only:
 *   - no model `confidence` / `conflicts` are read (unknown input keys ignored
 *     unless they are unknown *candidate* keys → INVALID_CANDIDATE);
 *   - the model's `userUtterance` / `answers[].quote` never act as authority;
 *   - the authoritative text `A` is the command request `nlPrompt` or the
 *     Host-injected `authority.utterance`; without A a pure-NL call can never
 *     be `started` (only `preview` / `needs_input`);
 *   - L1: quote is a (NFKC + whitespace-collapsed) substring of A;
 *   - L2: the value is derived from the *complete* A by deterministic vocab /
 *     fragment rules, and the candidate must equal the derived value;
 *   - negation / replacement / multi-value in A → `conflict` / `ambiguous`;
 *   - conflicts are computed by the engine from flag / answer / derived NL /
 *     preset; preset defaults never silently override an explicit statement.
 *
 * Side effects: none except optional reads of `.intake/<requestId>.json`,
 * source directory stats and req-id occupancy checks. No writes, no run
 * creation, no command handler.
 */

import { createHash } from 'node:crypto';
import path from 'node:path';
import { readdir } from 'node:fs/promises';

import { DEFAULT_BUDGET, DEFAULT_DIRECTORIES, REQUIREMENTS_DIR } from '../constants.js';
import { MaterialsError, errorPayload } from '../errors.js';
import { listFiles, readJson } from '../fsx.js';
import { allocateReqId, isReqIdTaken as defaultReqIdTaken, slugify } from '../ids.js';
import { nowIso } from '../time.js';
import { relPathProblem } from '../schema/common.js';
import {
  MODES,
  FORMATS,
  OPERATORS,
  OPERATOR_IDS,
  CRITICAL_FIELDS,
  CRITICAL_PROVENANCE_SOURCES,
  MODE_TERMS,
  FORMAT_TERMS,
  OPERATION_TERMS,
  QUESTION_TYPE_TERMS,
  NEGATION_HARD,
  NEGATION_REPLACE,
  NEGATION_BIE_PATTERN,
  FRAGMENT_KEYWORDS,
  FRAGMENT_SENTENCE_END,
  FRAGMENT_CLAUSE_DELIMITERS,
  FIELD_META,
  fieldLabel,
  formatFieldValue,
  flattenRequirement,
  allowedModesFor,
  allowedFormatsFor,
  availableOperatorsFor,
  normalizeOperationList,
  validateParamValue,
  resolveSetKey,
  checkOperations,
  normalizeDir,
  sourceDirProblem,
  directoryConflicts,
  expandReqId,
  deepEqual,
  valuesEqual,
  cloneJson,
  formatProvenanceSource,
} from './fields.js';
import { mapFlagsToFields } from './flags.js';
import {
  buildRequirementDocument,
  computeNlIdempotencyKey,
  invocationFromRequest,
  lookupNlIdempotency,
} from './materialize.js';
import { buildRequirementCard } from './card.js';

const CANDIDATE_FIELDS = Object.freeze([
  'preset',
  'title',
  'mode',
  'operations',
  'format',
  'structure',
  'sources',
  'acceptance',
  'audience',
  'language',
  'minChars',
  'depth',
  'granularity',
  'parameters',
]);

const ANSWER_EXTRA_KEYS = Object.freeze(['field', 'value', 'questionId', 'quote']);
const RESERVED_DIR_SEGMENTS = Object.freeze([
  '_dsh',
  '.dsh',
  'requirements',
  'deliverables',
  'evidence',
  'templates',
  'node_modules',
  '.git',
  '.workflow',
]);
const ZERO_WIDTH = /[\u200B-\u200D\u2060\uFEFF]/g;

/* ========================================================================== */
/* Text normalization and deterministic derivation                            */
/* ========================================================================== */

/** NFKC, strip zero-width characters, collapse whitespace, trim (§5.6.2). */
export function normalizeAuthorityText(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(ZERO_WIDTH, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function sha256Hex(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isAsciiAlnum(term) {
  return /^[a-z0-9]+$/.test(term);
}

/** Find occurrences of a vocabulary term in lower-cased normalized text. */
export function findTermOccurrences(low, term) {
  const t = String(term).toLowerCase();
  const out = [];
  if (!t) return out;
  if (isAsciiAlnum(t)) {
    const re = new RegExp(`(?<![a-z0-9])${escapeRegExp(t)}(?![a-z0-9])`, 'g');
    let m;
    while ((m = re.exec(low))) out.push({ start: m.index, end: m.index + m[0].length, term: t });
    return out;
  }
  let i = 0;
  while ((i = low.indexOf(t, i)) !== -1) {
    out.push({ start: i, end: i + t.length, term: t });
    i += Math.max(1, t.length);
  }
  return out;
}

function isClauseDelimiter(ch) {
  return FRAGMENT_CLAUSE_DELIMITERS.test(ch);
}

/** Clause bounds around [start,end) in normalized text A. */
function clauseBounds(A, start, end) {
  let cs = start;
  while (cs > 0 && !isClauseDelimiter(A[cs - 1])) cs -= 1;
  let ce = end;
  while (ce < A.length && !isClauseDelimiter(A[ce])) ce += 1;
  return [cs, ce];
}

/**
 * Negation / replacement analysis for one hit in A (§5.6.2 RB-1):
 *  - hard negation words anywhere in the hit's clause negate it;
 *  - replacement words (改为/改成) negate hits before them in the clause;
 *    hits after them are the replacement target (not negated);
 *  - 别 is guarded against 特别/分别/区别/… .
 * @returns {{negated:boolean, word?:string, kind?:'hard'|'replace'}}
 */
export function negationAt(A, start, end) {
  const [cs, ce] = clauseBounds(A, start, end);
  const clause = A.slice(cs, ce);
  for (const w of NEGATION_HARD) {
    if (clause.includes(w)) return { negated: true, word: w, kind: 'hard' };
  }
  if (NEGATION_BIE_PATTERN.test(clause)) return { negated: true, word: '别', kind: 'hard' };
  for (const w of NEGATION_REPLACE) {
    let idx = clause.indexOf(w);
    while (idx !== -1) {
      const pos = cs + idx;
      if (pos >= start) return { negated: true, word: w, kind: 'replace' };
      idx = clause.indexOf(w, idx + w.length);
    }
  }
  return { negated: false };
}

function withNegation(A, low, hits) {
  return hits.map((h) => ({ ...h, ...negationAt(A, h.start, h.end) }));
}

/**
 * Derive a scalar enum value from A using a fixed vocabulary.
 * @returns {{status:'ok'|'conflict'|'ambiguous'|'none', derived:string|null, values:string[], candidates:string[], negatedValues:string[], hits:object[]}}
 */
export function deriveScalar(A, termsByValue, valueOrder = null) {
  const order = valueOrder ?? Object.keys(termsByValue);
  const low = String(A ?? '').toLowerCase();
  const hits = [];
  for (const value of order) {
    for (const term of termsByValue[value] ?? []) {
      for (const occ of findTermOccurrences(low, term)) {
        hits.push({ value, term: String(term).toLowerCase(), start: occ.start, end: occ.end });
      }
    }
  }
  const annotated = withNegation(String(A ?? ''), low, hits);
  const values = order.filter((v) => annotated.some((h) => h.value === v));
  const negatedValues = order.filter((v) => annotated.some((h) => h.value === v && h.negated));
  const nonNegatedValues = order.filter((v) => annotated.some((h) => h.value === v && !h.negated));
  let status;
  let derived = null;
  if (negatedValues.length > 0) {
    status = 'conflict';
    derived = nonNegatedValues.length === 1 ? nonNegatedValues[0] : null;
  } else if (values.length >= 2) {
    status = 'ambiguous';
  } else if (values.length === 1) {
    status = 'ok';
    derived = values[0];
  } else {
    status = 'none';
  }
  return { status, derived, values, candidates: values, negatedValues, hits: annotated };
}

/** Derive the operation set from A using the fixed operator vocabulary. */
export function deriveOperations(A) {
  const text = String(A ?? '');
  const low = text.toLowerCase();
  const hits = [];
  for (const op of OPERATOR_IDS) {
    for (const term of OPERATION_TERMS[op] ?? []) {
      for (const occ of findTermOccurrences(low, term)) {
        hits.push({ value: op, term: String(term).toLowerCase(), start: occ.start, end: occ.end });
      }
    }
  }
  const annotated = withNegation(text, low, hits);
  const all = OPERATOR_IDS.filter((op) => annotated.some((h) => h.value === op));
  const nonNeg = OPERATOR_IDS.filter((op) => annotated.some((h) => h.value === op && !h.negated));
  const negated = OPERATOR_IDS.filter((op) => annotated.some((h) => h.value === op && h.negated));
  return {
    status: negated.length > 0 ? 'conflict' : all.length > 0 ? 'ok' : 'none',
    derived: nonNeg,
    values: all,
    candidates: all,
    negatedValues: negated,
    hits: annotated,
  };
}

/* -------------------------------------------------------------------------- */
/* Fragment extraction (structure / acceptance)                               */
/* -------------------------------------------------------------------------- */

/** Extract quote fragments and keyword-led fragments from A (§5.6.2). */
export function extractFragments(A) {
  const text = String(A ?? '');
  const quotes = [];
  const quoteRe = /“([^”]{1,300})”|「([^」]{1,300})」|"([^"]{1,300})"|'([^']{1,300})'/g;
  let m;
  while ((m = quoteRe.exec(text))) {
    const t = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? '').trim();
    if (t) quotes.push(t);
  }
  const keywords = [...FRAGMENT_KEYWORDS].sort((a, b) => b.length - a.length);
  const kwRe = new RegExp(keywords.map(escapeRegExp).join('|'), 'g');
  const matches = [];
  while ((m = kwRe.exec(text))) matches.push({ index: m.index, end: m.index + m[0].length, keyword: m[0] });
  const kw = [];
  for (let k = 0; k < matches.length; k += 1) {
    let start = matches[k].end;
    while (start < text.length && /[：:\s]/.test(text[start])) start += 1;
    let end = start;
    const nextKw = k + 1 < matches.length ? matches[k + 1].index : text.length;
    while (end < text.length && end < nextKw && !FRAGMENT_SENTENCE_END.test(text[end])) end += 1;
    let frag = text.slice(start, end).trim();
    frag = frag.replace(/^[：:，,、\s]+/, '').replace(/[，,、；;：:\s]+$/, '').replace(/[要并且和及与]+$/, '').trim();
    if (frag) kw.push(frag);
  }
  const all = [];
  const seen = new Set();
  for (const f of [...quotes, ...kw]) {
    const key = normalizeAuthorityText(f).toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    all.push(normalizeAuthorityText(f));
  }
  return { quotes, keywords: kw, all };
}

function literalOccurrences(low, needle) {
  const out = [];
  const n = String(needle).toLowerCase();
  if (!n) return out;
  let i = 0;
  while ((i = low.indexOf(n, i)) !== -1) {
    out.push({ start: i, end: i + n.length });
    i += Math.max(1, n.length);
  }
  return out;
}

/** True when `needle` has at least one non-negated literal occurrence in A. */
function hasPositiveOccurrence(A, needle) {
  const low = String(A ?? '').toLowerCase();
  const occ = literalOccurrences(low, needle);
  if (occ.length === 0) return false;
  return occ.some((o) => !negationAt(String(A ?? ''), o.start, o.end).negated);
}

/**
 * Ground structure/acceptance candidate items against A's deterministic
 * fragments (quotes or keyword-led clauses) and the L1 quote.
 * @returns {{status:'grounded'|'conflict'|'ambiguous'|'weak-evidence', fragment?:string}}
 */
export function groundFragmentItems(A, items, quote) {
  const text = String(A ?? '');
  const list = (Array.isArray(items) ? items : []).map((s) => normalizeAuthorityText(typeof s === 'string' ? s : s?.text ?? '')).filter(Boolean);
  if (list.length === 0) return { status: 'weak-evidence' };
  const lowerItems = list.map((s) => s.toLowerCase());
  // any item only appears in negated/replaced position → conflict
  for (const item of list) {
    if (!hasPositiveOccurrence(text, item)) {
      if (literalOccurrences(text.toLowerCase(), item.toLowerCase()).length > 0) return { status: 'conflict', item };
    }
  }
  const { all } = extractFragments(text);
  const matching = all.filter((f) => {
    const fl = f.toLowerCase();
    return lowerItems.every((it) => fl.includes(it));
  });
  const q = normalizeAuthorityText(quote ?? '').toLowerCase();
  if (matching.length >= 1) {
    const distinct = [...new Set(matching.map((f) => f.toLowerCase()))];
    if (distinct.length > 1) return { status: 'ambiguous', fragments: matching };
    if (!lowerItems.every((it) => q.includes(it))) return { status: 'weak-evidence' };
    return { status: 'grounded', fragment: matching[0] };
  }
  const perItem = lowerItems.map((it) => all.filter((f) => f.toLowerCase().includes(it)));
  const covered = perItem.filter((arr) => arr.length > 0).length;
  const fragCount = new Set(perItem.flat()).size;
  if (covered >= 2 || fragCount >= 2) return { status: 'ambiguous' };
  return { status: 'weak-evidence' };
}

/* -------------------------------------------------------------------------- */
/* Preset / source text matching                                              */
/* -------------------------------------------------------------------------- */

/** Literal presence of a preset/workflow id, command or title in A. */
export function textMentionsName(A, name) {
  const n = normalizeAuthorityText(name);
  if (!n) return false;
  if (/^[a-z0-9][a-z0-9_-]*$/i.test(n)) {
    const re = new RegExp(`(?<![a-z0-9_-])${escapeRegExp(n.toLowerCase())}(?![a-z0-9_-])`, 'i');
    return re.test(A);
  }
  return A.toLowerCase().includes(n.toLowerCase());
}

export function mentionsPreset(A, presetDef, workflowDef = null) {
  if (!presetDef) return false;
  const names = [presetDef.id, ...(presetDef.commands ?? []), presetDef.title];
  if (workflowDef) names.push(workflowDef.id, ...(workflowDef.commands ?? []), workflowDef.title);
  return names.some((nm) => nm && textMentionsName(A, nm));
}

function extractAsciiPathTokens(low) {
  const out = [];
  const re = /[a-z0-9_.\-/]+/g;
  let m;
  while ((m = re.exec(low))) {
    let t = m[0].replace(/^[.\-/]+/, '').replace(/[.\-/]+$/, '');
    if (!t) continue;
    if (!/[a-z]/.test(t)) continue;
    if (t.includes('..')) continue;
    const first = t.split('/')[0];
    if (RESERVED_DIR_SEGMENTS.includes(first)) continue;
    if (!out.includes(t)) out.push(t);
  }
  return out;
}

/** Does `dir` appear as a literal path token in normalized text A? */
export function appearsAsPathToken(A, dir) {
  const norm = normalizeDir(dir);
  if (!norm) return false;
  if (/^[\x20-\x7e]+$/.test(norm)) {
    const low = String(A ?? '').toLowerCase();
    const tokens = extractAsciiPathTokens(low);
    const target = norm.toLowerCase();
    return tokens.some((t) => t === target || t.startsWith(`${target}/`));
  }
  return String(A ?? '').includes(norm);
}

/**
 * Derive existing, non-empty source directory tokens from a text
 * (`A` or an authoritative answer). Only directories that exist and contain
 * at least one file count; engine/reserved directories are excluded.
 */
export async function deriveSourcesFromText(text, { sourceStatus, candidateDirs = [] } = {}) {
  const A = normalizeAuthorityText(text);
  const low = A.toLowerCase();
  const found = [];
  const seen = new Set();
  const tryDir = async (rawDir) => {
    const dir = normalizeDir(rawDir);
    if (!dir || seen.has(dir)) return false;
    seen.add(dir);
    if (dir.includes('..')) return false;
    const first = dir.split('/')[0];
    if (RESERVED_DIR_SEGMENTS.includes(first)) return false;
    const st = await sourceStatus(dir);
    if (st && st.exists && (st.files ?? 0) > 0) {
      found.push(dir);
      return true;
    }
    return false;
  };
  for (const tok of extractAsciiPathTokens(low)) {
    const added = await tryDir(tok);
    // e.g. "slides/lecture" where only "slides" is a directory: fall back to the
    // longest existing path prefix so the source root is still discovered.
    if (!added && tok.includes('/')) {
      const segs = tok.split('/');
      for (let k = segs.length - 1; k >= 1; k -= 1) {
        // eslint-disable-next-line no-await-in-loop
        if (await tryDir(segs.slice(0, k).join('/'))) break;
      }
    }
  }
  for (const dir of candidateDirs ?? []) {
    if (typeof dir === 'string' && appearsAsPathToken(A, dir)) await tryDir(dir);
  }
  return { dirs: found, status: found.length > 0 ? 'ok' : 'none' };
}

function sameDirSet(a, b) {
  return valuesEqual('sources.dirs', a ?? [], b ?? []);
}

/**
 * Blank out preset/workflow ids, commands and titles in an already-normalized
 * authoritative text, preserving length/offsets. Used only before vocabulary
 * derivation: a preset name is a reference, not a mode/operator instruction
 * (e.g. "expand-brief" must not derive mode=expand, "严格摘要卡" must not derive
 * ops=digest by itself).
 */
export function maskPresetNames(A, defs) {
  if (!A) return A;
  const names = new Set();
  for (const [id, p] of Object.entries(defs?.presets ?? {})) {
    if (id) names.add(id);
    for (const c of p?.commands ?? []) if (c) names.add(c);
    if (p?.title) names.add(p.title);
  }
  for (const [id, w] of Object.entries(defs?.workflows ?? {})) {
    if (id) names.add(id);
    for (const c of w?.commands ?? []) if (c) names.add(c);
    if (w?.title) names.add(w.title);
  }
  let out = A;
  const list = [...names].map((n) => normalizeAuthorityText(n)).filter((n) => n.length >= 2).sort((a, b) => b.length - a.length);
  for (const name of list) {
    if (/^[a-z0-9][a-z0-9_-]*$/i.test(name)) {
      const re = new RegExp(`(?<![a-z0-9_-])${escapeRegExp(name)}(?![a-z0-9_-])`, 'gi');
      out = out.replace(re, (m) => ' '.repeat(m.length));
    } else {
      const nl = name.toLowerCase();
      let lower = out.toLowerCase();
      let idx = 0;
      while (idx < out.length) {
        const i = lower.indexOf(nl, idx);
        if (i < 0) break;
        out = out.slice(0, i) + ' '.repeat(nl.length) + out.slice(i + nl.length);
        lower = out.toLowerCase();
        idx = i + nl.length;
      }
    }
  }
  return out;
}

/* ========================================================================== */
/* assessIntake                                                               */
/* ========================================================================== */

function errorResult(err, extra = {}) {
  const payload = errorPayload(err);
  const lines = [`# 启动请求未通过`, '', `- 错误：[${payload.code}] ${payload.message}`];
  if (payload.hint) lines.push(`- 提示：${payload.hint}`);
  if (payload.details) lines.push(`- 详情：\`${JSON.stringify(payload.details)}\``);
  const markdown = lines.join('\n');
  return {
    ok: false,
    status: 'error',
    decision: 'error',
    replayed: false,
    canStart: false,
    canStartHighConfidence: false,
    error: payload,
    pendingQuestions: [],
    blockers: [],
    warnings: [],
    assumptions: [],
    fields: {},
    provenance: {},
    fieldSources: {},
    defaults: [],
    modelDeclared: {},
    requirement: null,
    requirementCard: { markdown, text: markdown, title: '启动请求未通过' },
    cardText: markdown,
    next: { action: 'fix', hint: payload.message },
    ...extra,
  };
}

function firstError(err) {
  if (err instanceof MaterialsError) return errorResult(err);
  throw err;
}

/**
 * Result for an idempotent replay: return the original run (same runId /
 * requirement snapshot) with `replayed:true`; never create a second run.
 */
async function replayForRun({
  ws,
  defs,
  runId,
  source,
  yes,
  commandRequestId = null,
  idempotencyKey = null,
  keyInfo = null,
  preset = null,
  workflow = null,
  authorityName = 'unavailable',
  ownerSessionId = null,
} = {}) {
  let requirement = null;
  if (ws && typeof runId === 'string' && /^[a-z0-9][a-z0-9-]{2,47}$/.test(runId)) {
    try {
      const raw = await readJson(path.join(path.resolve(ws), 'requirements', `${runId}.json`), { allowMissing: true });
      if (raw && typeof raw === 'object' && raw.id === runId) requirement = raw;
    } catch {
      requirement = null;
    }
  }
  const flat = requirement ? flattenRequirement(requirement) : { fields: {}, provenance: {} };
  const presetId = requirement?.preset ?? preset ?? null;
  const workflowId = requirement?.workflow ?? workflow ?? null;
  const presetDef = presetId ? defs?.presets?.[presetId] ?? null : null;
  const workflowDef = workflowId ? defs?.workflows?.[workflowId] ?? null : null;
  const next = {
    tool: 'materials_approve',
    gate: 'requirement',
    args: { run: runId },
    reason: '重放：返回原运行（replayed:true），不重复创建；随后进入需求确认门。',
  };
  const card = buildRequirementCard({
    status: 'started',
    source,
    yes,
    authority: authorityName,
    preset: presetId,
    workflow: workflowId,
    presetTitle: presetDef?.title,
    workflowTitle: workflowDef?.title,
    proposedReqId: runId,
    requirement: requirement ?? undefined,
    fields: flat.fields,
    provenance: flat.provenance,
    assumptions: requirement?.assumptions ?? [],
    pendingQuestions: [],
    warnings: [],
    blockers: [],
    modelDeclared: {},
    next,
    helpHint: '重放：返回原运行（replayed:true），不重复创建运行；原运行保持不变。',
  });
  return {
    ok: true,
    status: 'started',
    decision: 'started',
    replayed: true,
    canStart: true,
    canStartHighConfidence: true,
    wouldStart: true,
    source,
    authority: authorityName,
    yes: source === 'command' ? yes === true : null,
    command: null,
    preset: presetId,
    workflow: workflowId,
    presetTitle: presetDef?.title ?? null,
    workflowTitle: workflowDef?.title ?? null,
    proposedReqId: runId,
    runId,
    id: runId,
    fields: flat.fields,
    effective: flat.fields,
    provenance: flat.provenance,
    fieldSources: flat.provenance,
    defaults: [],
    modelDeclared: {},
    assumptions: requirement?.assumptions ?? [],
    pendingQuestions: [],
    blockers: [],
    warnings: [],
    requirement: requirement ?? null,
    requirementCard: card,
    cardText: card.markdown,
    next,
    idempotencyKey: keyInfo?.key ?? idempotencyKey ?? commandRequestId ?? null,
    keyHash: keyInfo?.keyHash ?? idempotencyKey ?? commandRequestId ?? null,
    candidateHash: keyInfo?.candidateHash ?? null,
    commandRequestId: source === 'command' ? commandRequestId ?? null : null,
    ownerSessionId: ownerSessionId ?? null,
    debug: { replayed: true },
  };
}

/**
 * Assess an intake request and decide started / preview / needs_input / error.
 *
 * @param {string|null} workspace absolute workspace root (may be null when deps inject checks)
 * @param {object} defs loaded definitions from `loadDefinitions`
 * @param {object} input
 * @param {object} [deps] injectable side-effect seams: `sourceStatus`, `isReqIdTaken`,
 *   `readRequest`, `checkTemplate`, `preflight`, `toolchain`, `clock`, `random`,
 *   `ownerSessionId`, `rules`, `workDir`
 */
export async function assessIntake(workspace, defs, input = {}, deps = {}) {
  try {
    return await runAssess(workspace, defs, input ?? {}, deps ?? {});
  } catch (err) {
    return firstError(err);
  }
}

async function runAssess(workspace, defs, input, deps) {
  const ws = workspace ?? deps.workspace ?? input.workspace ?? null;
  const defsObj = defs && typeof defs === 'object' ? defs : null;
  if (!defsObj) throw new MaterialsError('INVALID_ARGUMENT', { message: 'assessIntake 需要已加载的 definitions（loadDefinitions 结果）' });
  const clock = input.clock ?? deps.clock;
  const random = input.random ?? deps.random ?? Math.random;
  const ownerSessionId = input.ownerSessionId ?? deps.ownerSessionId ?? null;

  /* ------------------------------ source ------------------------------ */
  // A commandRequestId / request / invocation always selects the command path,
  // even if the model claims `source:'nl'` (the request file is authoritative;
  // an unknown id → COMMAND_REQUEST_NOT_FOUND, never a silent fallback).
  let source;
  if (input.commandRequestId || input.request || input.invocation || input.commandRequest) source = 'command';
  else if (input.source === 'command' || input.source === 'nl') source = input.source;
  else source = 'nl';

  let request = input.request ?? null;
  let invocation = input.invocation ?? null;
  if (source === 'command' && !request && !invocation && input.commandRequestId) {
    request = await loadCommandRequest(input.commandRequestId, { ws, deps, input });
  }
  if (source === 'command' && !request && !invocation) {
    throw new MaterialsError('INVALID_ARGUMENT', { message: '命令路径需要 commandRequestId、request 或 invocation 之一' });
  }
  if (source === 'command' && request && input.commandRequestId && request.requestId && request.requestId !== input.commandRequestId && request.commandRequestId !== input.commandRequestId) {
    throw new MaterialsError('INVALID_ARGUMENT', { message: `命令请求 id 不一致：入参 ${input.commandRequestId} 与请求文件 ${request.requestId}` });
  }
  if (source === 'command' && request && request.kind !== undefined && request.kind !== 'materials-workflow/command-request') {
    throw new MaterialsError('INVALID_ARGUMENT', { message: `请求文件 kind 非法：${JSON.stringify(request.kind)}（应为 materials-workflow/command-request）` });
  }

  const inv = source === 'command' ? (invocation ?? invocationFromRequest(request)) : null;
  const invFlags = inv?.flags ?? {};
  const invSet = inv?.set ?? {};
  const commandName = source === 'command' ? inv.command ?? request?.command ?? 'materials' : null;
  // The request file is authoritative for flags/--yes/nlPrompt; input.yes only
  // applies when the caller passes a parsed invocation directly (no request file).
  const yes = source === 'command'
    ? (request ? Boolean(request.yes ?? inv.yes ?? false) : Boolean(input.yes ?? inv.yes ?? false))
    : false;
  const nlPrompt = source === 'command' ? (request ? (request.nlPrompt ?? null) : inv.nl ?? null) : null;
  let explicitId = null;
  if (source === 'command') explicitId = input.reqId ?? inv.id ?? invSet.reqId ?? request?.reqId ?? null;
  else explicitId = input.reqId ?? input.options?.reqId ?? null;

  // Idempotent replay for a command request that already started a run (§5.6.4):
  // the same commandRequestId returns the original run, never a second one.
  if (source === 'command' && request && request.runId && request.status === 'started') {
    return replayForRun({
      ws,
      defs: defsObj,
      runId: request.runId,
      source: 'command',
      yes,
      commandRequestId: request.requestId ?? input.commandRequestId ?? null,
      idempotencyKey: request.idempotencyKey ?? request.requestId ?? null,
      ownerSessionId,
      clock,
    });
  }

  /* --------------------------- authority & A --------------------------- */
  const authorityIn = input.authority && typeof input.authority === 'object' ? input.authority : {};
  const authAnswers = normalizeAuthAnswers(authorityIn.answers);
  let Araw;
  if (source === 'command') Araw = nlPrompt === undefined || nlPrompt === null ? '' : String(nlPrompt);
  else Araw = authorityIn.utterance === undefined || authorityIn.utterance === null ? '' : String(authorityIn.utterance);
  const A = normalizeAuthorityText(Araw);
  const hasA = A.length > 0;
  const AHash = hasA ? sha256Hex(A) : null;
  const authorityName = source === 'command' ? 'request' : hasA ? 'session-log' : 'unavailable';

  // §5.4 / §5.6.1: a pure-NL call whose authoritative utterance matches the
  // nlPrompt of an unconsumed `yes:false` command request is forced to follow
  // that request and only previews (it can never start from model text).
  if (source === 'nl' && ws && hasA) {
    const forced = await findUnconsumedPreviewRequest(ws, input.workDir ?? deps.workDir ?? '_dsh', A);
    if (forced) {
      return assessIntake(
        ws,
        defsObj,
        {
          ...input,
          source: 'command',
          request: forced,
          commandRequestId: forced.requestId ?? input.commandRequestId ?? null,
          yes: false,
          invocation: undefined,
        },
        deps,
      );
    }
  }

  /* ------------------------ candidate / provenance ---------------------- */
  const rawCandidate = input.candidate === undefined || input.candidate === null ? {} : input.candidate;
  if (!isPlainObj(rawCandidate)) throw new MaterialsError('INVALID_CANDIDATE', { message: 'candidate 必须是对象' });
  for (const key of Object.keys(rawCandidate)) {
    if (!CANDIDATE_FIELDS.includes(key)) {
      throw new MaterialsError('INVALID_CANDIDATE', {
        message: `候选字段未知：${key}（只允许：${CANDIDATE_FIELDS.join(', ')}）`,
        details: { unknownKey: key, allowed: CANDIDATE_FIELDS },
      });
    }
  }
  const candidate = rawCandidate;
  const provMap = normalizeModelProvenance(input.provenance, candidate);
  const rawAnswers = input.answers === undefined || input.answers === null ? [] : input.answers;
  if (!Array.isArray(rawAnswers)) throw new MaterialsError('INVALID_CANDIDATE', { message: 'answers 必须是数组 [{field, value, questionId?}]' });
  const answers = rawAnswers.map((a, i) => {
    if (!isPlainObj(a)) throw new MaterialsError('INVALID_CANDIDATE', { message: `answers[${i}] 必须是对象` });
    for (const key of Object.keys(a)) {
      if (!ANSWER_EXTRA_KEYS.includes(key)) {
        throw new MaterialsError('INVALID_CANDIDATE', { message: `answers[${i}] 含未知键 ${key}（只允许：${ANSWER_EXTRA_KEYS.join(', ')}）` });
      }
    }
    if (typeof a.field !== 'string' || a.field.trim() === '') throw new MaterialsError('INVALID_CANDIDATE', { message: `answers[${i}].field 必须是非空字符串` });
    if (a.value === undefined) throw new MaterialsError('INVALID_CANDIDATE', { message: `answers[${i}].value 缺失` });
    return { field: a.field.trim(), value: a.value, questionId: typeof a.questionId === 'string' ? a.questionId : null };
  });

  /* --------------------------- state containers ------------------------ */
  const pendingMap = new Map();
  const fields = {};
  const provenance = {};
  const modelDeclared = {};
  const assumptionTexts = [];
  const warnings = [];
  const blockers = [];
  const debug = { derivations: {}, notes: [] };

  const fmtVal = (v) => (typeof v === 'string' ? v : JSON.stringify(v));
  const assumption = (text) => {
    if (text && !assumptionTexts.includes(text)) assumptionTexts.push(text);
  };
  const setModel = (fieldPath, value, note) => {
    if (value === undefined) return;
    modelDeclared[fieldPath] = { value: cloneJson(value), note };
  };
  const setPending = (fieldPath, reason, question, extra = {}) => {
    if (pendingMap.has(fieldPath)) return;
    const id = `Q-${String(fieldPath).replace(/[^A-Za-z0-9_.-]/g, '-')}-1`;
    pendingMap.set(fieldPath, {
      id,
      field: fieldPath,
      reason,
      question,
      required: extra.required !== false,
      ...extra,
    });
  };
  /** Replace an existing pending item for a field (used when RB-1 grammar-level
   *  conflict/ambiguity must take precedence over a candidate-level issue). */
  const overridePending = (fieldPath, reason, question, extra = {}) => {
    pendingMap.delete(fieldPath);
    setPending(fieldPath, reason, question, extra);
  };
  const hasPending = (fieldPath) => pendingMap.has(fieldPath);
  const setField = (fieldPath, value, prov) => {
    fields[fieldPath] = value;
    provenance[fieldPath] = prov;
  };
  const provFor = (src, detail, quote) => {
    const p = { source: src };
    if (detail !== undefined && detail !== null && detail !== '') p.detail = detail;
    if (src === 'nl' || src === 'user_answer') {
      p.evidence = { quote: quote ?? '' };
      if (AHash) p.evidence.utteranceSha256 = AHash;
      else if (authAnswers.length > 0) p.evidence.utteranceSha256 = sha256Hex(authAnswers.map((a) => a.text ?? a.optionLabel ?? '').join('\n'));
    }
    return p;
  };
  const presetProv = (path) => provFor('preset', presetRefDetail());
  let presetIdResolved = null;
  let workflowIdResolved = null;
  let presetDef = null;
  let workflowDef = null;
  const presetRefDetail = () => presetIdResolved ?? workflowIdResolved ?? 'preset';

  /* ------------------------ resolve preset/workflow -------------------- */
  if (source === 'command') {
    let pid = inv.preset ?? request?.preset ?? null;
    let wid = inv.workflow ?? request?.workflow ?? null;
    if (!pid) {
      // tolerate request records that only carry the command/presetRef
      const ref = inv.presetRef ?? request?.presetRef ?? (commandName && commandName !== 'materials' ? commandName : null);
      const rr = ref ? resolvePresetReference(defsObj, ref) : null;
      if (rr) {
        pid = rr.preset;
        wid = wid ?? rr.workflow ?? null;
      }
    }
    if (!pid) throw new MaterialsError('PRESET_REQUIRED', { message: '命令请求缺少 preset（/materials 需要 preset/workflow 位置参数）' });
    presetDef = defsObj.presets?.[pid] ?? null;
    if (!presetDef) {
      throw new MaterialsError('UNKNOWN_PRESET', {
        message: `未知预设：${JSON.stringify(pid)}（可用预设：${Object.keys(defsObj.presets ?? {}).join(', ')}）`,
        details: { requested: pid, available: Object.keys(defsObj.presets ?? {}) },
      });
    }
    presetIdResolved = pid;
    workflowIdResolved = workflowDef?.id ?? wid ?? presetDef.workflow ?? null;
    workflowDef = defsObj.workflows?.[workflowIdResolved] ?? null;
    if (!workflowDef) {
      throw new MaterialsError('UNKNOWN_PRESET', {
        message: `预设 ${pid} 绑定的流程不存在：${JSON.stringify(workflowIdResolved)}（可用流程：${Object.keys(defsObj.workflows ?? {}).join(', ')}）`,
        details: { requested: workflowIdResolved, available: Object.keys(defsObj.workflows ?? {}) },
      });
    }
  } else {
    const matches = new Set();
    for (const [id, p] of Object.entries(defsObj.presets ?? {})) {
      const names = [id, ...(p.commands ?? []), p.title];
      if (names.some((nm) => nm && textMentionsName(A, nm))) matches.add(id);
    }
    for (const [id, w] of Object.entries(defsObj.workflows ?? {})) {
      const names = [id, ...(w.commands ?? []), w.title];
      if (names.some((nm) => nm && textMentionsName(A, nm))) {
        const dp = w.defaultPreset;
        if (dp && defsObj.presets?.[dp]) matches.add(dp);
      }
    }
    const options = Object.values(defsObj.presets ?? {}).map((p) => `${p.title ?? p.id}（${p.id}）`);
    const candPresetRaw = typeof candidate.preset === 'string' && candidate.preset.trim() !== '' ? candidate.preset.trim() : null;
    // A grounded authoritative answer about the preset may resolve an otherwise
    // ungrounded / missing preset (answers are transcribed from authority.answers).
    let resolvedByAnswer = null;
    {
      for (const a of answers) {
        if (a.field !== 'preset' && a.field !== 'workflow') continue;
        if (typeof a.value !== 'string') continue;
        const rr = resolvePresetReference(defsObj, a.value);
        if (!rr) continue;
        const pDef = defsObj.presets?.[rr.preset] ?? null;
        const wDef = defsObj.workflows?.[rr.workflow ?? pDef?.workflow] ?? null;
        const supported = authAnswers.some((au) => {
          const t = normalizeAuthorityText(au.text ?? au.optionLabel ?? '');
          const lab = normalizeAuthorityText(au.optionLabel ?? '');
          return (t && mentionsPreset(t, pDef, wDef)) || lab === (pDef?.title ?? '') || lab === rr.preset;
        });
        if (supported) {
          resolvedByAnswer = { preset: rr.preset, workflow: rr.workflow ?? pDef?.workflow ?? null, quote: normalizeAuthorityText(authAnswers.find((au) => mentionsPreset(normalizeAuthorityText(au.text ?? au.optionLabel ?? ''), pDef, wDef))?.text ?? '') };
          break;
        }
      }
    }
    if (candPresetRaw !== null) {
      const resolved = resolvePresetReference(defsObj, candPresetRaw);
      if (!resolved) {
        setPending('preset', 'unknown-enum', `无法识别预设/流程 ${JSON.stringify(candPresetRaw)}；请说明要使用的预设。可选：${options.join('、')}`, {
          options,
          candidates: [candPresetRaw],
        });
        setModel('preset', candPresetRaw, '未知预设/流程，未采信');
      } else {
        const pv = provMap.preset;
        const quoteOk = !(pv && pv.source === 'nl') || (hasA && isQuoteSubstring(A, pv.quote));
        // No authoritative text → pure-NL can never start; the candidate preset is
        // provisionally used for preview only (preset stays ungrounded).
        const grounded = !hasA ? true : quoteOk && matches.size === 1 && matches.has(resolved.preset);
        if (!grounded) {
          const matched = [...matches].map((id) => `${defsObj.presets?.[id]?.title ?? id}（${id}）`);
          setPending('preset', 'ambiguous', `无法仅凭权威文本确定预设/流程（候选 ${candPresetRaw}${matched.length ? `；文本提到的预设：${matched.join('、')}` : ''}）。请说明要使用的预设。可选：${options.join('、')}`, {
            options,
            candidates: [...new Set([...matched, resolved.preset])],
            matched: [...matches],
            modelCandidate: resolved.preset,
          });
          setModel('preset', candPresetRaw, '预设名未在权威文本中字面出现或存在多个候选，未采信');
        } else {
          presetIdResolved = resolved.preset;
          presetDef = defsObj.presets?.[resolved.preset] ?? null;
          workflowIdResolved = resolved.workflow ?? presetDef?.workflow ?? null;
          workflowDef = workflowIdResolved ? defsObj.workflows?.[workflowIdResolved] ?? null : null;
          if (!hasA) setModel('preset', candPresetRaw, '权威文本不可用（authority: unavailable），预设未接地，仅用于预览');
        }
      }
    } else if (matches.size === 1) {
      const id = [...matches][0];
      presetIdResolved = id;
      presetDef = defsObj.presets?.[id] ?? null;
      workflowIdResolved = presetDef?.workflow ?? null;
      workflowDef = workflowIdResolved ? defsObj.workflows?.[workflowIdResolved] ?? null : null;
    } else if (matches.size === 0) {
      setPending('preset', 'missing', `未确定预设/流程：请说明要使用的预设（如「严格摘要卡」「PPT→教材」，或 preset id / 命令名）。可选：${options.join('、')}`, { options });
    } else {
      const matched = [...matches].map((id) => `${defsObj.presets?.[id]?.title ?? id}（${id}）`);
      setPending('preset', 'ambiguous', `权威文本提到多个预设/流程（${matched.join('、')}），无法确定使用哪一个；请明确指定。可选：${options.join('、')}`, {
        options,
        candidates: matched,
        matched: [...matches],
      });
    }
    if (!presetDef && resolvedByAnswer) {
      presetIdResolved = resolvedByAnswer.preset;
      presetDef = defsObj.presets?.[resolvedByAnswer.preset] ?? null;
      workflowIdResolved = resolvedByAnswer.workflow ?? presetDef?.workflow ?? null;
      workflowDef = workflowIdResolved ? defsObj.workflows?.[workflowIdResolved] ?? null : null;
      pendingMap.delete('preset');
      delete modelDeclared.preset;
    }
  }

  /* -------------------------- flag mapping ----------------------------- */
  let flagFields = {};
  let flagProv = {};
  if (source === 'command') {
    const mapped = mapFlagsToFields({ flags: invFlags, set: invSet, presetDef, workflowDef, command: commandName });
    if (mapped.errors.length > 0) {
      const e = mapped.errors[0];
      throw new MaterialsError(e.code ?? 'CONFLICTING_FIELDS', { message: e.message, details: e.details });
    }
    flagFields = mapped.fields;
    flagProv = mapped.provenance;
    if (explicitId === null && mapped.id) explicitId = mapped.id;
  }

  const flagPart = (fieldPath) => {
    if (flagFields[fieldPath] === undefined) return undefined;
    return { value: flagFields[fieldPath], prov: flagProv[fieldPath] };
  };

  /* ------------------------- token derivations ------------------------- */
  // Preset/workflow ids, commands and titles are *references*, not instructions:
  // mask them before scanning the fixed vocabularies (e.g. "expand-brief" and
  // "严格摘要卡" must not by themselves derive mode=expand / ops=digest).
  const vocabA = maskPresetNames(A, defsObj);
  const modeD = hasA ? deriveScalar(vocabA, MODE_TERMS, MODES) : null;
  const formatD = hasA ? deriveScalar(vocabA, FORMAT_TERMS, FORMATS) : null;
  const opsD = hasA ? deriveOperations(vocabA) : null;
  debug.derivations = { mode: modeD && { status: modeD.status, derived: modeD.derived, values: modeD.values, negated: modeD.negatedValues }, format: formatD && { status: formatD.status, derived: formatD.derived, values: formatD.values, negated: formatD.negatedValues }, operations: opsD && { status: opsD.status, derived: opsD.derived, negated: opsD.negatedValues } };

  const allowedModes = allowedModesFor(presetDef, workflowDef);
  const allowedFormats = allowedFormatsFor(presetDef);
  const availableOps = availableOperatorsFor(workflowDef);
  const presetDefaults = presetDef?.defaults ?? {};
  const pd = presetDefaults.deliverable ?? {};

  /* ----------------------- source directory status --------------------- */
  const sourceStatus = async (dir) => {
    if (typeof deps.sourceStatus === 'function') {
      const r = await deps.sourceStatus(dir, { workspace: ws });
      if (typeof r === 'boolean') return { exists: r, files: r ? 1 : 0 };
      return { exists: Boolean(r?.exists), files: Number(r?.files ?? (r?.exists ? 1 : 0)) };
    }
    if (!ws) return { exists: true, files: 1 };
    const abs = path.resolve(ws, normalizeDir(dir));
    try {
      const files = await listFiles(abs, { recursive: true, allowMissing: false });
      return { exists: true, files: files.length };
    } catch {
      return { exists: false, files: 0 };
    }
  };
  const dirInvalidReasons = async (dirs) => {
    const bad = [];
    for (const d of dirs ?? []) {
      const nd = normalizeDir(d);
      const problem = sourceDirProblem(nd);
      if (problem) {
        bad.push({ dir: d, reason: problem });
        continue;
      }
      const st = await sourceStatus(nd);
      if (!st.exists) bad.push({ dir: nd, reason: '目录不存在' });
      else if ((st.files ?? 0) < 1) bad.push({ dir: nd, reason: '目录为空（至少需要 1 个文件）' });
    }
    return bad;
  };

  /* --------------------- candidate value validation -------------------- */
  const cand = {};
  const invalidCandidates = new Set();
  const candidateFieldPath = (canon) => canonFieldPath(canon);

  const validateMode = (value, { checkPreset = true } = {}) => {
    if (!MODES.includes(value)) return { ok: false, reason: 'unknown-enum', options: allowedModes.length ? allowedModes : MODES, message: `模式 ${JSON.stringify(value)} 不在允许范围（允许：${(allowedModes.length ? allowedModes : MODES).join(' | ')}）` };
    if (checkPreset && presetDef && !allowedModes.includes(value)) return { ok: false, reason: 'invalid-value', options: allowedModes, message: `模式 ${value} 不被当前预设 ${presetDef.id}/流程允许（允许：${allowedModes.join(' | ')}）` };
    return { ok: true, value };
  };
  const validateFormat = (value, { checkPreset = true } = {}) => {
    if (!FORMATS.includes(value)) return { ok: false, reason: 'unknown-enum', options: allowedFormats.length ? allowedFormats : FORMATS, message: `格式 ${JSON.stringify(value)} 不在输出集（允许：${(allowedFormats.length ? allowedFormats : FORMATS).join(' | ')}）` };
    if (checkPreset && presetDef && !allowedFormats.includes(value)) return { ok: false, reason: 'invalid-value', options: allowedFormats, message: `格式 ${value} 不被当前预设 ${presetDef.id} 允许（允许：${allowedFormats.join(' | ')}）` };
    return { ok: true, value };
  };
  const validateOps = (value, modeHint, { checkAvailable = true, checkMode = true } = {}) => {
    if (value.length === 0) return { ok: false, reason: 'invalid-value', options: OPERATOR_IDS, message: 'operations 不能为空（须为七算子非空子集）' };
    const seen = new Set();
    for (const op of value) {
      if (!OPERATOR_IDS.includes(op)) return { ok: false, reason: 'unknown-enum', options: OPERATOR_IDS, message: `未知算子 ${JSON.stringify(op)}（固定七算子：${OPERATOR_IDS.join(', ')}）` };
      if (seen.has(op)) return { ok: false, reason: 'invalid-value', options: OPERATOR_IDS, message: `算子重复：${op}` };
      seen.add(op);
      if (checkAvailable && (presetDef || workflowDef)) {
        if (!availableOps.includes(op)) return { ok: false, reason: 'invalid-value', options: availableOps, message: `算子 ${op} 不在当前流程可用算子内（${availableOps.join(', ')}）` };
      }
      if (checkMode && modeHint && !OPERATORS[op].allowedModes.includes(modeHint)) {
        return { ok: false, reason: 'invalid-value', options: OPERATORS[op].allowedModes ? [...OPERATORS[op].allowedModes] : OPERATOR_IDS, message: `算子 ${op} 在 mode=${modeHint} 下禁止使用（expand 算子仅 mode=expand 允许）` };
      }
    }
    return { ok: true, value: normalizeOperationList(value, { workflowDef }) };
  };
  const validateStructure = (value) => {
    if (value.length === 0) return { ok: false, reason: 'invalid-value', message: '结构不能为空数组；自动结构仅由预设 structureSource=slide-outline 提供' };
    for (const item of value) {
      if (item.trim() === '' || item.trim().length > 80) return { ok: false, reason: 'invalid-value', message: `结构条目长度须为 1..80 字符：${JSON.stringify(item)}` };
    }
    return { ok: true, value: value.map((s) => s.trim()) };
  };
  const validateAcceptance = (value) => {
    if (value.length === 0) return { ok: false, reason: 'invalid-value', message: '验收标准不能为空' };
    for (const item of value) {
      if (item.trim() === '' || item.trim().length > 200) return { ok: false, reason: 'invalid-value', message: `验收标准条目长度须为 1..200 字符：${JSON.stringify(item)}` };
    }
    const texts = value.map((s) => s.trim());
    return { ok: true, value: texts.map((text, i) => ({ id: `A${i + 1}`, text, verify: 'deliverable' })) };
  };

  const validateScalarAnswer = (canon, value, opts = {}) => {
    // returns {ok, value, reason?, message?, options?}
    switch (canon) {
      case 'mode':
        if (typeof value !== 'string') return { ok: false, reason: 'invalid-value', message: 'mode 应为字符串' };
        return validateMode(value);
      case 'format':
        if (typeof value !== 'string') return { ok: false, reason: 'invalid-value', message: 'format 应为字符串' };
        return validateFormat(value);
      case 'depth':
        if (typeof value !== 'string' || !['overview', 'standard', 'deep'].includes(value)) {
          return { ok: false, reason: 'unknown-enum', options: ['overview', 'standard', 'deep'], message: `depth 取值非法：${JSON.stringify(value)}（允许：overview | standard | deep）` };
        }
        return { ok: true, value };
      case 'granularity':
        if (typeof value !== 'string' || !['brief', 'standard', 'detailed'].includes(value)) {
          return { ok: false, reason: 'unknown-enum', options: ['brief', 'standard', 'detailed'], message: `granularity 取值非法：${JSON.stringify(value)}（允许：brief | standard | detailed）` };
        }
        return { ok: true, value };
      case 'citationPolicy':
        if (typeof value !== 'string' || !['references', 'none'].includes(value)) {
          return { ok: false, reason: 'unknown-enum', options: ['references', 'none'], message: `citationPolicy 取值非法：${JSON.stringify(value)}（允许：references | none）` };
        }
        return { ok: true, value };
      case 'minChars': {
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
          return { ok: false, reason: 'invalid-value', message: `minChars 须为整数 ≥1，实际 ${JSON.stringify(value)}` };
        }
        return { ok: true, value };
      }
      case 'audience':
        if (typeof value !== 'string' || value.length > 500) return { ok: false, reason: 'invalid-value', message: 'audience 应为不超过 500 字符的字符串' };
        return { ok: true, value };
      case 'language':
        if (typeof value !== 'string' || !/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(value)) {
          return { ok: false, reason: 'invalid-value', message: `language 须为 BCP47 风格标签（如 zh-CN），实际 ${JSON.stringify(value)}` };
        }
        return { ok: true, value };
      case 'title':
        if (typeof value !== 'string' || value.length < 1 || value.length > 120) return { ok: false, reason: 'invalid-value', message: 'title 须为 1..120 字符' };
        return { ok: true, value };
      default:
        return { ok: true, value };
    }
  };

  const candidateModeHint = () => {
    if (flagFields.mode !== undefined) return flagFields.mode;
    if (typeof cand.mode === 'string' && MODES.includes(cand.mode) && allowedModes.includes(cand.mode)) return cand.mode;
    const pv = presetDefaults.mode;
    return pv !== undefined ? pv : null;
  };

  const validateCandidateField = async (canon, value) => {
    switch (canon) {
      case 'mode':
        if (typeof value !== 'string') return { ok: false, reason: 'invalid-value', message: 'mode 应为字符串' };
        return validateMode(value, { checkPreset: false });
      case 'format':
        if (typeof value !== 'string') return { ok: false, reason: 'invalid-value', message: 'format 应为字符串' };
        return validateFormat(value, { checkPreset: false });
      case 'operations': {
        if (!Array.isArray(value) || value.some((x) => typeof x !== 'string')) return { ok: false, reason: 'invalid-value', message: 'operations 应为算子字符串数组' };
        return validateOps(value, candidateModeHint(), { checkAvailable: false, checkMode: false });
      }
      case 'structure':
        if (!Array.isArray(value) || value.some((x) => typeof x !== 'string')) return { ok: false, reason: 'invalid-value', message: 'structure 应为字符串数组' };
        return validateStructure(value);
      case 'acceptance':
        if (!Array.isArray(value) || value.some((x) => typeof x !== 'string')) return { ok: false, reason: 'invalid-value', message: 'acceptance 应为字符串数组' };
        return validateAcceptance(value);
      case 'sources': {
        if (!Array.isArray(value) || value.some((x) => typeof x !== 'string')) return { ok: false, reason: 'invalid-value', message: 'sources 应为目录字符串数组' };
        const dirs = [];
        for (const s of value) {
          const nd = normalizeDir(s);
          if (!dirs.includes(nd)) dirs.push(nd);
        }
        if (dirs.length === 0) return { ok: false, reason: 'invalid-value', message: 'sources 不能为空（至少一个来源目录）' };
        const bad = await dirInvalidReasons(dirs);
        if (bad.length > 0) return { ok: false, reason: 'invalid-value', message: `来源目录不可用：${bad.map((b) => `${b.dir}（${b.reason}）`).join('、')}`, badDirs: bad };
        return { ok: true, value: dirs };
      }
      case 'depth':
        return validateScalarAnswer('depth', value);
      case 'granularity':
        return validateScalarAnswer('granularity', value);
      case 'minChars':
        return validateScalarAnswer('minChars', value);
      case 'audience':
      case 'language':
      case 'title':
        return validateScalarAnswer(canon, value);
      case 'parameters': {
        if (!isPlainObj(value)) return { ok: false, reason: 'invalid-value', message: 'parameters 应为对象' };
        const problems = [];
        for (const [key, val] of Object.entries(value)) {
          if (!presetDef) continue;
          const spec = presetDef.parameters?.[key];
          if (!spec) {
            problems.push(`未知参数 ${key}（预设 ${presetDef.id} 允许：${Object.keys(presetDef.parameters ?? {}).join(', ') || '无'}）`);
            continue;
          }
          const res = validateParamValue(spec, val);
          if (!res.ok) problems.push(`参数 ${key}：${res.message}`);
        }
        if (problems.length > 0) return { ok: false, reason: 'invalid-value', message: problems.join('；'), paramProblems: problems };
        return { ok: true, value };
      }
      default:
        return { ok: true, value };
    }
  };

  for (const canon of ['mode', 'format', 'operations', 'structure', 'sources', 'acceptance', 'depth', 'granularity', 'minChars', 'audience', 'language', 'title']) {
    if (candidate[canon] === undefined) continue;
    const res = await validateCandidateField(canon, candidate[canon]);
    const fieldPath = candidateFieldPath(canon);
    if (!res.ok) {
      invalidCandidates.add(canon);
      setPending(fieldPath, res.reason ?? 'invalid-value', `候选 ${fieldPath}（${fieldLabel(fieldPath)}）取值非法：${res.message}。请修正后重试${res.options ? `；可选：${res.options.join(' | ')}` : ''}`, {
        options: res.options,
        candidates: [fmtVal(candidate[canon])],
        ...(res.badDirs ? { badDirs: res.badDirs } : {}),
      });
      setModel(fieldPath, candidate[canon], '候选取值非法，未采信');
    } else {
      cand[canon] = res.value;
    }
  }
  if (candidate.parameters !== undefined) {
    const res = await validateCandidateField('parameters', candidate.parameters);
    if (!res.ok) {
      const keys = Object.keys(candidate.parameters);
      for (const key of keys) {
        const spec = presetDef?.parameters?.[key];
        if (spec) {
          const r = validateParamValue(spec, candidate.parameters[key]);
          if (!r.ok) {
            const fp = `parameters.${key}`;
            setPending(fp, 'invalid-value', `参数 ${key} 取值非法：${r.message}`, { options: spec.values ?? null, candidates: [fmtVal(candidate.parameters[key])] });
            setModel(fp, candidate.parameters[key], '参数取值非法，未采信');
          }
        } else if (presetDef) {
          const fp = `parameters.${key}`;
          setPending(fp, 'invalid-value', `未知参数 ${key}（预设 ${presetDef.id} 允许：${Object.keys(presetDef.parameters ?? {}).join(', ') || '无'}）`, { options: Object.keys(presetDef.parameters ?? {}) });
          setModel(fp, candidate.parameters[key], '未知参数，未采信');
        }
      }
      if (keys.length === 0) {
        setPending('parameters', 'invalid-value', `parameters 取值非法：${res.message}`, {});
      }
    }
    // valid candidate parameters are still only model_declared (no L2 rule for parameters)
  }

  /* -------------------------- answer grounding ------------------------- */
  const answerValues = new Map(); // canon field → {value, prov}
  const answersByCanon = new Map();
  for (const a of answers) {
    const canon = canonicalFieldName(a.field, presetDef);
    if (!canon) {
      throw new MaterialsError('INVALID_CANDIDATE', { message: `answers 字段未知：${a.field}（允许：mode, operations/ops, format, structure, sources, acceptance, preset, title, audience, language, minChars, depth, granularity, citationPolicy, parameters.<key>, toc, workDir, deliverablesDir, evidenceDir）` });
    }
    if (!answersByCanon.has(canon)) answersByCanon.set(canon, []);
    answersByCanon.get(canon).push(a);
  }

  const labelsAll = authAnswers.map((x) => normalizeAuthorityText(x.optionLabel ?? '')).filter(Boolean);
  const authFor = async (canon, value) => {
    if (!authAnswers.length) return null;
    // option labels covering list items
    const listValues = Array.isArray(value) ? value.map((v) => normalizeAuthorityText(typeof v === 'string' ? v : v?.text ?? '')) : null;
    if (listValues && listValues.length > 0 && listValues.every((it) => labelsAll.includes(it))) {
      const quote = labelsAll.filter((l) => listValues.includes(l)).join('、');
      return { quote, via: 'option-label' };
    }
    if (canon === 'preset') {
      const pid = typeof value === 'string' ? value : null;
      const resolved = pid ? resolvePresetReference(defsObj, pid) : null;
      if (!resolved) return null;
      const pDef = defsObj.presets?.[resolved.preset] ?? null;
      const wDef = defsObj.workflows?.[resolved.workflow ?? pDef?.workflow] ?? null;
      for (const auth of authAnswers) {
        const t = normalizeAuthorityText(auth.text ?? auth.optionLabel ?? '');
        const lab = normalizeAuthorityText(auth.optionLabel ?? '');
        const title = pDef?.title ?? '';
        if (labelsAll.includes(title) || labelsAll.includes(pDef?.id ?? '') || lab === title || lab === (pDef?.id ?? '')) return { quote: t || lab, via: 'option-label' };
        if (t && mentionsPreset(t, pDef, wDef)) return { quote: t };
      }
      return null;
    }
    if (canon === 'sources') {
      const dirs = Array.isArray(value) ? value.map((d) => normalizeDir(d)) : [];
      for (const auth of authAnswers) {
        const t = normalizeAuthorityText(auth.text ?? auth.optionLabel ?? '');
        if (!t) continue;
        const derived = await deriveSourcesFromText(t, { sourceStatus, candidateDirs: dirs });
        if (derived.dirs.length > 0 && sameDirSet(dirs, derived.dirs)) return { quote: t, via: 'lexicon' };
        if (dirs.length > 0 && dirs.every((d) => appearsAsPathToken(t, d))) return { quote: t };
      }
      return null;
    }
    for (const auth of authAnswers) {
      const t = normalizeAuthorityText(auth.text ?? auth.optionLabel ?? '');
      if (!t) continue;
      if (answerSupportsSingle(canon, value, { text: t, label: normalizeAuthorityText(auth.optionLabel ?? '') }, labelsAll, presetDef)) {
        return { quote: t, via: 'text' };
      }
    }
    return null;
  };

  for (const [canon, list] of answersByCanon) {
    const fieldPath = candidateFieldPath(canon) ?? fieldPathForCanonical(canon);
    let chosen = null;
    for (const a of list) {
      // validate value domain
      let validated;
      if (canon === 'operations') {
        if (!Array.isArray(a.value) || a.value.some((x) => typeof x !== 'string')) validated = { ok: false, reason: 'invalid-value', message: 'operations 应为字符串数组' };
        else validated = validateOps(a.value, candidateModeHint());
      } else if (canon === 'structure') {
        if (!Array.isArray(a.value) || a.value.some((x) => typeof x !== 'string')) validated = { ok: false, reason: 'invalid-value', message: 'structure 应为字符串数组' };
        else validated = validateStructure(a.value);
      } else if (canon === 'acceptance') {
        if (!Array.isArray(a.value) || a.value.some((x) => typeof x !== 'string')) validated = { ok: false, reason: 'invalid-value', message: 'acceptance 应为字符串数组' };
        else validated = validateAcceptance(a.value);
      } else if (canon === 'sources') {
        validated = await validateCandidateField('sources', a.value);
      } else if (canon === 'preset') {
        if (typeof a.value !== 'string' || !resolvePresetReference(defsObj, a.value)) validated = { ok: false, reason: 'unknown-enum', options: Object.keys(defsObj.presets ?? {}), message: `未知预设/流程：${JSON.stringify(a.value)}` };
        else validated = { ok: true, value: a.value };
      } else if (canon === 'parameters') {
        if (!isPlainObj(a.value)) validated = { ok: false, reason: 'invalid-value', message: 'parameters 应为对象' };
        else validated = { ok: true, value: a.value };
      } else if (canon.startsWith('parameters.')) {
        const key = canon.slice('parameters.'.length);
        const spec = presetDef?.parameters?.[key];
        if (!spec) validated = { ok: false, reason: 'invalid-value', message: `未知参数 ${key}` };
        else {
          const r = validateParamValue(spec, a.value);
          validated = r.ok ? { ok: true, value: a.value } : { ok: false, reason: 'invalid-value', message: `参数 ${key}：${r.message}`, options: spec.values ?? null };
        }
      } else if (canon.startsWith('directories.')) {
        if (typeof a.value !== 'string') validated = { ok: false, reason: 'invalid-value', message: `${canon} 应为目录字符串` };
        else {
          const nd = normalizeDir(a.value);
          const problem = sourceDirProblem(nd);
          validated = problem || nd.includes('<req-id>') ? { ok: false, reason: 'invalid-value', message: `${canon}：${problem ?? '不得含 <req-id> 占位符'}` } : { ok: true, value: nd };
        }
      } else if (canon === 'toc') {
        validated = Array.isArray(a.value) && a.value.every((x) => typeof x === 'string') ? validateStructure(a.value) : { ok: false, reason: 'invalid-value', message: 'toc 应为字符串数组' };
      } else {
        validated = validateScalarAnswer(canon, a.value);
      }
      if (!validated.ok) {
        setPending(fieldPath, validated.reason ?? 'invalid-value', `回答字段 ${fieldPath}（${fieldLabel(fieldPath)}）取值非法：${validated.message}`, { options: validated.options });
        continue;
      }
      const grounded = await authFor(canon, validated.value);
      if (!grounded || !grounded.quote) {
        setModel(fieldPath, a.value, '回答无权威来源或无法由权威回答推出，仅记模型声明');
        continue;
      }
      const value = canon === 'acceptance' || canon === 'structure' ? validated.value : validated.value;
      const entry = {
        value,
        prov: provFor('user_answer', a.questionId ? `answer:${a.questionId}` : 'answer', grounded.quote),
        quote: grounded.quote,
        questionId: a.questionId,
      };
      if (!chosen) chosen = entry;
      else if (!valuesEqual(fieldPath, chosen.value, entry.value)) {
        setPending(fieldPath, 'conflict', `字段 ${fieldLabel(fieldPath)} 的权威回答存在多个不同取值，请明确选择`, {
          sources: [
            { source: 'user_answer', value: chosen.value, quote: chosen.quote },
            { source: 'user_answer', value: entry.value, quote: entry.quote },
          ],
        });
        chosen = null;
        break;
      }
    }
    if (chosen) {
      answerValues.set(canon, chosen);
      // grounded answer overrides an ungrounded candidate model declaration note for the same field
      delete modelDeclared[fieldPath];
    }
  }

  /* --------------------------- question helpers ------------------------ */
  const askByField = (fieldPath, reason, extra = {}) => {
    const label = fieldLabel(fieldPath);
    const sourcesText = Array.isArray(extra.sources)
      ? extra.sources.map((s) => `${sourceName(s.source)}「${fmtVal(s.value)}」`).join('；')
      : '';
    switch (reason) {
      case 'conflict':
        return `字段「${label}」（${fieldPath}）存在冲突：${sourcesText || '多个来源取值不一致'}。请明确选择要采用的值。${extra.options?.length ? `可选：${extra.options.join(' | ')}` : ''}`;
      case 'ambiguous':
        return `字段「${label}」（${fieldPath}）存在歧义/多个候选值${extra.candidates?.length ? `（${extra.candidates.join('、')}）` : ''}，无法确定。请明确指定一个值。${extra.options?.length ? `可选：${extra.options.join(' | ')}` : ''}`;
      case 'weak-evidence':
        return `无法从权威文本确认字段「${label}」（${fieldPath}）${extra.hint ? `：${extra.hint}` : ''}。请明确说明要采用的值。${extra.options?.length ? `可选：${extra.options.join(' | ')}` : ''}`;
      case 'unknown-enum':
        return `字段「${label}」（${fieldPath}）取值不在允许范围${extra.options?.length ? `（允许：${extra.options.join(' | ')}）` : ''}。请选择一个合法值。`;
      case 'invalid-value':
        return `字段「${label}」（${fieldPath}）取值非法或不可用${extra.hint ? `：${extra.hint}` : ''}。请修正后重试。${extra.options?.length ? `可选：${extra.options.join(' | ')}` : ''}`;
      case 'missing':
      default:
        return `缺少关键字段「${label}」（${fieldPath}）。请说明要采用的值。${extra.options?.length ? `可选：${extra.options.join(' | ')}` : ''}`;
    }
  };

  /* ============================ FIELD: mode ============================ */
  {
    const fieldPath = 'mode';
    const flag = flagPart('mode');
    const ans = answerValues.get('mode');
    const preset = presetDefaults.mode !== undefined ? { value: presetDefaults.mode, prov: presetProv(fieldPath) } : undefined;
    const candVal = cand.mode;
    const candInvalid = invalidCandidates.has('mode');
    const nlEntry = provMap.mode && provMap.mode.source === 'nl' ? provMap.mode : null;
    let nl = null;
    let nlState = null;
    if (candVal !== undefined && !candInvalid && nlEntry && !hasA) {
      setModel(fieldPath, candVal, '权威文本不可用（authority: unavailable），NL 证据无法接地，未采信');
    } else if (candVal !== undefined && !candInvalid && nlEntry) {
      if (!isQuoteSubstring(A, nlEntry.quote)) nlState = 'weak';
      else if (modeD.status === 'conflict') nlState = 'conflict';
      else if (modeD.status === 'ambiguous') nlState = 'ambiguous';
      else if (modeD.status === 'none' || modeD.derived !== candVal) nlState = 'weak';
      else {
        const spans = quoteSpans(A, nlEntry.quote);
        const covered = modeD.hits.some((h) => h.value === modeD.derived && !h.negated && spans.some((s) => h.start >= s.start && h.end <= s.end));
        if (covered) {
          nl = { value: modeD.derived, prov: provFor('nl', 'mode 词表', nlEntry.quote) };
          nlState = 'grounded';
        } else nlState = 'weak';
      }
      if (nlState !== 'grounded') {
        setModel(fieldPath, candVal, nlState === 'weak' ? 'NL 证据未接地（quote 不成立或值不可由完整权威文本推出），未采信' : 'NL 推导存在否定/歧义，未采信');
      }
    } else if (candVal !== undefined && !candInvalid) {
      setModel(fieldPath, candVal, '候选未提供 provenance，未采信');
    }
    if (ans) {
      const conflicts = [];
      if (flag && !valuesEqual(fieldPath, flag.value, ans.value)) conflicts.push(fieldSource('flag', flag));
      if (preset && !valuesEqual(fieldPath, preset.value, ans.value)) conflicts.push(fieldSource('preset', preset));
      if (conflicts.length) {
        setPending(fieldPath, 'conflict', askByField(fieldPath, 'conflict', { options: allowedModes.length ? allowedModes : MODES, sources: [...conflicts, fieldSource('user_answer', ans)] }), {
          options: allowedModes.length ? allowedModes : MODES,
          sources: [...conflicts, fieldSource('user_answer', ans)],
        });
      } else if (!hasPending(fieldPath)) {
        setField(fieldPath, ans.value, ans.prov);
      }
    } else {
      if (modeD && modeD.status === 'conflict') {
        overridePending(fieldPath, 'conflict', `权威文本中模式存在否定/替换或冲突（命中：${modeD.candidates.join('、')}${modeD.negatedValues.length ? `；被否定：${modeD.negatedValues.join('、')}` : ''}），无法确定 mode。请明确选择。`, {
          options: allowedModes.length ? allowedModes : MODES,
          candidates: modeD.candidates,
          derived: modeD.derived,
          negatedValues: modeD.negatedValues,
        });
      } else if (modeD && modeD.status === 'ambiguous') {
        overridePending(fieldPath, 'ambiguous', askByField(fieldPath, 'ambiguous', { options: allowedModes.length ? allowedModes : MODES, candidates: modeD.candidates }), {
          options: allowedModes.length ? allowedModes : MODES,
          candidates: modeD.candidates,
        });
      }
      if (!hasPending(fieldPath) && !candInvalid) {
        if (nlEntry && candVal !== undefined && nlState === 'weak') {
          setPending(fieldPath, 'weak-evidence', askByField(fieldPath, 'weak-evidence', { options: allowedModes.length ? allowedModes : MODES, hint: '候选模式与权威文本推导不一致或引文不成立' }), {
            options: allowedModes.length ? allowedModes : MODES,
            candidates: [candVal],
            derived: modeD?.derived ?? null,
          });
        } else if (hasA && nlEntry && candVal === undefined) {
          // provenance for a field without candidate value: treat as ungrounded claim; critical → weak-evidence
          setPending(fieldPath, 'weak-evidence', askByField(fieldPath, 'weak-evidence', { options: allowedModes.length ? allowedModes : MODES, hint: '提供了 NL provenance 但缺少候选值' }), { options: allowedModes.length ? allowedModes : MODES });
        }
      }
      // conflicts between explicit sources (only when nl grounded / candidate provided)
      if (!hasPending(fieldPath) && nl) {
        const srcs = [];
        if (flag && !valuesEqual(fieldPath, flag.value, nl.value)) srcs.push(fieldSource('flag', flag));
        if (preset && !valuesEqual(fieldPath, preset.value, nl.value)) srcs.push(fieldSource('preset', preset));
        if (srcs.length) {
          setPending(fieldPath, 'conflict', askByField(fieldPath, 'conflict', { options: allowedModes.length ? allowedModes : MODES, sources: [...srcs, fieldSource('nl', nl)] }), {
            options: allowedModes.length ? allowedModes : MODES,
            sources: [...srcs, fieldSource('nl', nl)],
            candidates: [nl.value, ...(flag ? [flag.value] : []), ...(preset ? [preset.value] : [])],
          });
        }
      }
      // engine-computed conflicts with flag/preset from derived A even when candidate is silent / ungrounded
      if (!hasPending(fieldPath) && modeD && modeD.status === 'ok' && modeD.derived) {
        const derived = modeD.derived;
        const srcs = [];
        if (flag && !valuesEqual(fieldPath, flag.value, derived)) srcs.push(fieldSource('flag', flag));
        if (preset && !valuesEqual(fieldPath, preset.value, derived)) srcs.push(fieldSource('preset', preset));
        if (srcs.length) {
          setPending(fieldPath, 'conflict', `引擎按权威文本词表推导 mode=${derived}，与已解析值冲突：${srcs.map((s) => `${sourceName(s.source)}「${fmtVal(s.value)}」`).join('；')}。请明确选择。`, {
            options: allowedModes.length ? allowedModes : MODES,
            sources: [...srcs, { source: 'nl', value: derived, derived: true }],
            candidates: [derived, ...srcs.map((s) => s.value)],
            derived,
          });
        }
      }
      // grounded candidate mode disallowed by the preset/workflow → invalid-value
      // (only when there is no higher-priority conflict with flag/preset to report)
      if (!hasPending(fieldPath) && !candInvalid && nlState === 'grounded' && presetDef && !allowedModes.includes(candVal)) {
        setPending(fieldPath, 'invalid-value', `模式 ${candVal} 不被当前预设 ${presetDef.id}/流程允许（允许：${allowedModes.join(' | ')}）；请选择允许的模式或改用 flag --mode。`, {
          options: allowedModes.length ? allowedModes : MODES,
          candidates: [candVal],
        });
      }
      if (!hasPending(fieldPath)) {
        if (flag && flag.value === 'expand') {
          // mode=expand is allowed only when preset/workflow allow it (validated in flag parsing)
        }
        if (flag) {
          setField(fieldPath, flag.value, flag.prov);
        } else if (nl) {
          setField(fieldPath, nl.value, nl.prov);
          assumption(`mode 采用已接地自然语言推导：${nl.value}`);
        } else if (preset) {
          setField(fieldPath, preset.value, preset.prov);
          assumption(`「模式」未显式指定，采用预设 ${presetIdResolved} 默认：${preset.value}`);
        } else {
          setPending(fieldPath, 'missing', askByField(fieldPath, 'missing', { options: allowedModes.length ? allowedModes : MODES, hint: '需要 flag --mode、权威回答或权威文本中的模式词（忠实/原汁原味、综合/整合、拓展/外部资料）' }), {
            options: allowedModes.length ? allowedModes : MODES,
            derived: modeD?.derived ?? null,
          });
        }
      }
    }
  }

  /* =========================== FIELD: format =========================== */
  {
    const fieldPath = 'deliverable.format';
    const flag = flagPart(fieldPath);
    const ans = answerValues.get('format');
    const preset = pd.format !== undefined ? { value: pd.format, prov: presetProv(fieldPath) } : undefined;
    const candVal = cand.format;
    const candInvalid = invalidCandidates.has('format');
    const nlEntry = provMap.format && provMap.format.source === 'nl' ? provMap.format : null;
    let nl = null;
    let nlState = null;
    if (candVal !== undefined && !candInvalid && nlEntry && !hasA) {
      setModel(fieldPath, candVal, '权威文本不可用（authority: unavailable），NL 证据无法接地，未采信');
    } else if (candVal !== undefined && !candInvalid && nlEntry) {
      if (!isQuoteSubstring(A, nlEntry.quote)) nlState = 'weak';
      else if (formatD.status === 'conflict') nlState = 'conflict';
      else if (formatD.status === 'ambiguous') nlState = 'ambiguous';
      else if (formatD.status === 'none' || formatD.derived !== candVal) nlState = 'weak';
      else {
        const spans = quoteSpans(A, nlEntry.quote);
        const covered = formatD.hits.some((h) => h.value === formatD.derived && !h.negated && spans.some((s) => h.start >= s.start && h.end <= s.end));
        if (covered) {
          nl = { value: formatD.derived, prov: provFor('nl', 'format 词表', nlEntry.quote) };
          nlState = 'grounded';
        } else nlState = 'weak';
      }
      if (nlState !== 'grounded') setModel(fieldPath, candVal, nlState === 'weak' ? 'NL 证据未接地（quote 不成立或值不可由完整权威文本推出），未采信' : 'NL 推导存在否定/歧义，未采信');
    } else if (candVal !== undefined && !candInvalid) {
      setModel(fieldPath, candVal, '候选未提供 provenance，未采信');
    }
    if (ans) {
      const conflicts = [];
      if (flag && !valuesEqual(fieldPath, flag.value, ans.value)) conflicts.push(fieldSource('flag', flag));
      if (preset && !valuesEqual(fieldPath, preset.value, ans.value)) conflicts.push(fieldSource('preset', preset));
      if (conflicts.length) {
        setPending(fieldPath, 'conflict', askByField(fieldPath, 'conflict', { options: allowedFormats, sources: [...conflicts, fieldSource('user_answer', ans)] }), {
          options: allowedFormats,
          sources: [...conflicts, fieldSource('user_answer', ans)],
        });
      } else if (!hasPending(fieldPath)) {
        setField(fieldPath, ans.value, ans.prov);
      }
    } else {
      if (formatD && formatD.status === 'conflict') {
        overridePending(fieldPath, 'conflict', `权威文本中输出格式存在否定/替换或冲突（命中：${formatD.candidates.join('、')}${formatD.negatedValues.length ? `；被否定：${formatD.negatedValues.join('、')}` : ''}），无法确定 format。请明确选择。`, {
          options: allowedFormats,
          candidates: formatD.candidates,
          derived: formatD.derived,
          negatedValues: formatD.negatedValues,
        });
      } else if (formatD && formatD.status === 'ambiguous') {
        overridePending(fieldPath, 'ambiguous', askByField(fieldPath, 'ambiguous', { options: allowedFormats, candidates: formatD.candidates }), {
          options: allowedFormats,
          candidates: formatD.candidates,
        });
      }
      if (!hasPending(fieldPath) && !candInvalid) {
        if (nlEntry && candVal !== undefined && nlState === 'weak') {
          setPending(fieldPath, 'weak-evidence', askByField(fieldPath, 'weak-evidence', { options: allowedFormats, hint: '候选格式与权威文本推导不一致或引文不成立' }), {
            options: allowedFormats,
            candidates: [candVal],
            derived: formatD?.derived ?? null,
          });
        } else if (hasA && nlEntry && candVal === undefined) {
          setPending(fieldPath, 'weak-evidence', askByField(fieldPath, 'weak-evidence', { options: allowedFormats, hint: '提供了 NL provenance 但缺少候选值' }), { options: allowedFormats });
        }
      }
      if (!hasPending(fieldPath) && nl) {
        const srcs = [];
        if (flag && !valuesEqual(fieldPath, flag.value, nl.value)) srcs.push(fieldSource('flag', flag));
        if (preset && !valuesEqual(fieldPath, preset.value, nl.value)) srcs.push(fieldSource('preset', preset));
        if (srcs.length) {
          setPending(fieldPath, 'conflict', askByField(fieldPath, 'conflict', { options: allowedFormats, sources: [...srcs, fieldSource('nl', nl)] }), {
            options: allowedFormats,
            sources: [...srcs, fieldSource('nl', nl)],
            candidates: [nl.value, ...(flag ? [flag.value] : []), ...(preset ? [preset.value] : [])],
          });
        }
      }
      if (!hasPending(fieldPath) && formatD && formatD.status === 'ok' && formatD.derived) {
        const derived = formatD.derived;
        const srcs = [];
        if (flag && !valuesEqual(fieldPath, flag.value, derived)) srcs.push(fieldSource('flag', flag));
        if (preset && !valuesEqual(fieldPath, preset.value, derived)) srcs.push(fieldSource('preset', preset));
        if (srcs.length) {
          setPending(fieldPath, 'conflict', `引擎按权威文本词表推导 format=${derived}，与已解析值冲突：${srcs.map((s) => `${sourceName(s.source)}「${fmtVal(s.value)}」`).join('；')}。请明确选择。`, {
            options: allowedFormats,
            sources: [...srcs, { source: 'nl', value: derived, derived: true }],
            candidates: [derived, ...srcs.map((s) => s.value)],
            derived,
          });
        }
      }
      // grounded candidate format disallowed by the preset → invalid-value
      // (only when no higher-priority conflict with flag/preset is pending)
      if (!hasPending(fieldPath) && !candInvalid && nlState === 'grounded' && presetDef && !allowedFormats.includes(candVal)) {
        setPending(fieldPath, 'invalid-value', `格式 ${candVal} 不被当前预设 ${presetDef.id} 允许（允许：${allowedFormats.join(' | ')}）；请选择允许的格式或改用 flag --format。`, {
          options: allowedFormats,
          candidates: [candVal],
        });
      }
      if (!hasPending(fieldPath)) {
        if (flag) setField(fieldPath, flag.value, flag.prov);
        else if (nl) {
          setField(fieldPath, nl.value, nl.prov);
          assumption(`输出格式采用已接地自然语言推导：${nl.value}`);
        } else if (preset) {
          setField(fieldPath, preset.value, preset.prov);
          assumption(`「输出格式」未显式指定，采用预设 ${presetIdResolved} 默认：${preset.value}`);
        } else {
          setPending(fieldPath, 'missing', askByField(fieldPath, 'missing', { options: allowedFormats, hint: '需要 --format、权威回答或权威文本中的格式词（md/markdown、Word/docx、PPT/pptx、PDF、HTML）' }), {
            options: allowedFormats,
            derived: formatD?.derived ?? null,
          });
        }
      }
    }
  }

  /* ========================= FIELD: operations ========================= */
  {
    const fieldPath = 'operations';
    const flag = flagPart(fieldPath);
    const ans = answerValues.get('operations');
    const presetOps = Array.isArray(presetDefaults.operations) ? presetDefaults.operations : null;
    const preset = presetOps ? { value: normalizeOperationList(presetOps, { workflowDef }), prov: presetProv(fieldPath) } : undefined;
    const candVal = cand.operations;
    const candInvalid = invalidCandidates.has('operations');
    const nlEntry = provMap.operations && provMap.operations.source === 'nl' ? provMap.operations : null;
    let nl = null;
    let nlState = null;
    if (candVal !== undefined && !candInvalid && nlEntry && !hasA) {
      setModel(fieldPath, candVal, '权威文本不可用（authority: unavailable），NL 证据无法接地，未采信');
    } else if (candVal !== undefined && !candInvalid && nlEntry) {
      if (!isQuoteSubstring(A, nlEntry.quote)) nlState = 'weak';
      else if (opsD.status === 'conflict') nlState = 'conflict';
      else if (opsD.derived.length === 0 || !valuesEqual('operations', candVal, opsD.derived)) nlState = 'weak';
      else {
        const spans = quoteSpans(A, nlEntry.quote);
        const covered = opsD.derived.every((op) =>
          opsD.hits.some((h) => h.value === op && !h.negated && spans.some((s) => h.start >= s.start && h.end <= s.end)),
        );
        if (covered) {
          nl = { value: candVal, prov: provFor('nl', 'operations 词表', nlEntry.quote) };
          nlState = 'grounded';
        } else nlState = 'weak';
      }
      if (nlState !== 'grounded') setModel(fieldPath, candVal, nlState === 'weak' ? 'NL 证据未接地（quote 不成立或候选算子集合与权威文本推导不一致），未采信' : 'NL 推导存在否定/替换，未采信');
    } else if (candVal !== undefined && !candInvalid) {
      setModel(fieldPath, candVal, '候选未提供 provenance，未采信');
    }
    if (ans) {
      const conflicts = [];
      if (flag && !valuesEqual(fieldPath, flag.value, ans.value)) conflicts.push(fieldSource('flag', flag));
      if (preset && !valuesEqual(fieldPath, preset.value, ans.value)) conflicts.push(fieldSource('preset', preset));
      if (conflicts.length) {
        setPending(fieldPath, 'conflict', askByField(fieldPath, 'conflict', { options: OPERATOR_IDS, sources: [...conflicts, fieldSource('user_answer', ans)] }), {
          options: [...OPERATOR_IDS],
          sources: [...conflicts, fieldSource('user_answer', ans)],
        });
      } else if (!hasPending(fieldPath)) {
        setField(fieldPath, ans.value, ans.prov);
      }
    } else {
      if (opsD && opsD.status === 'conflict') {
        overridePending(fieldPath, 'conflict', `权威文本中算子相关表述存在否定/替换（命中：${opsD.values.join('、')}；被否定：${opsD.negatedValues.join('、')}），无法确定 operations。请明确选择。`, {
          options: [...OPERATOR_IDS],
          candidates: opsD.values,
          derived: opsD.derived,
          negatedValues: opsD.negatedValues,
        });
      }
      // candidate ops must form a legal combo for the effective mode/workflow
      if (!hasPending(fieldPath) && !candInvalid && candVal !== undefined) {
        const combo = validateOps(candVal, candidateModeHint());
        if (!combo.ok) {
          overridePending(fieldPath, 'invalid-value', `候选 operations 非法：${combo.message}`, {
            options: combo.options ?? [...OPERATOR_IDS],
            candidates: [fmtVal(candVal)],
          });
        }
      }
      if (!hasPending(fieldPath) && !candInvalid) {
        if (nlEntry && candVal !== undefined && nlState === 'weak') {
          setPending(fieldPath, 'weak-evidence', askByField(fieldPath, 'weak-evidence', { options: [...OPERATOR_IDS], hint: '候选算子集合须与权威文本词表推导的集合完全相等' }), {
            options: [...OPERATOR_IDS],
            candidates: [fmtVal(candVal)],
            derived: opsD?.derived ?? [],
          });
        } else if (hasA && nlEntry && candVal === undefined) {
          setPending(fieldPath, 'weak-evidence', askByField(fieldPath, 'weak-evidence', { options: [...OPERATOR_IDS], hint: '提供了 NL provenance 但缺少候选值' }), { options: [...OPERATOR_IDS] });
        }
      }
      // flag vs derived (unconditional when flag present); preset vs derived only when grounded NL
      if (!hasPending(fieldPath) && opsD && opsD.status === 'ok' && opsD.derived.length > 0) {
        const derived = opsD.derived;
        const srcs = [];
        if (flag && !valuesEqual(fieldPath, flag.value, derived)) srcs.push(fieldSource('flag', flag));
        if (nl && preset && !valuesEqual(fieldPath, preset.value, nl.value)) srcs.push(fieldSource('preset', preset));
        if (srcs.length) {
          setPending(fieldPath, 'conflict', askByField(fieldPath, 'conflict', { options: [...OPERATOR_IDS], sources: [...srcs, { source: 'nl', value: derived, derived: true }] }), {
            options: [...OPERATOR_IDS],
            sources: [...srcs, { source: 'nl', value: derived, derived: true }],
            candidates: [derived, ...srcs.map((s) => s.value)],
            derived,
          });
        }
      }
      if (!hasPending(fieldPath) && nl) {
        const srcs = [];
        if (flag && !valuesEqual(fieldPath, flag.value, nl.value)) srcs.push(fieldSource('flag', flag));
        if (preset && !valuesEqual(fieldPath, preset.value, nl.value)) srcs.push(fieldSource('preset', preset));
        if (srcs.length) {
          setPending(fieldPath, 'conflict', askByField(fieldPath, 'conflict', { options: [...OPERATOR_IDS], sources: [...srcs, fieldSource('nl', nl)] }), {
            options: [...OPERATOR_IDS],
            sources: [...srcs, fieldSource('nl', nl)],
          });
        }
      }
      if (!hasPending(fieldPath)) {
        if (flag) setField(fieldPath, flag.value, flag.prov);
        else if (nl) {
          setField(fieldPath, nl.value, nl.prov);
          assumption(`算子采用已接地自然语言推导：${nl.value.join(', ')}`);
        } else if (preset) {
          setField(fieldPath, preset.value, preset.prov);
          assumption(`「算子」未显式指定，采用预设 ${presetIdResolved} 默认：${preset.value.join(', ')}`);
        } else {
          setPending(fieldPath, 'missing', askByField(fieldPath, 'missing', { options: [...OPERATOR_IDS], hint: '需要 --ops、权威回答或权威文本中的算子词（理解/梳理、整理/分类、归纳/提炼、完善/润色、拓展、总结/摘要、讲解/例题）' }), {
            options: [...OPERATOR_IDS],
            derived: opsD?.derived ?? [],
          });
        }
      }
    }
  }

  /* =========================== FIELD: sources ========================== */
  {
    const fieldPath = 'sources.dirs';
    const flag = flagPart(fieldPath);
    const ans = answerValues.get('sources');
    const presetDirs = presetDefaults.sources?.dirs;
    const preset =
      Array.isArray(presetDirs) && presetDirs.length > 0
        ? { value: presetDirs.map(normalizeDir), prov: presetProv(fieldPath) }
        : undefined;
    const candVal = cand.sources;
    const candInvalid = invalidCandidates.has('sources');
    const nlEntry = provMap.sources && provMap.sources.source === 'nl' ? provMap.sources : null;
    let derivedDirs = [];
    if (hasA) {
      const derived = await deriveSourcesFromText(A, { sourceStatus, candidateDirs: candVal ?? [] });
      derivedDirs = derived.dirs;
    }
    let nl = null;
    let nlState = null;
    if (candVal !== undefined && !candInvalid && nlEntry && !hasA) {
      setModel(fieldPath, candVal, '权威文本不可用（authority: unavailable），NL 证据无法接地，未采信');
    } else if (candVal !== undefined && !candInvalid && nlEntry) {
      if (!isQuoteSubstring(A, nlEntry.quote)) nlState = 'weak';
      else if (!sameDirSet(candVal, derivedDirs) || derivedDirs.length === 0) nlState = 'weak';
      else if (!candVal.every((d) => appearsAsPathToken(normalizeAuthorityText(nlEntry.quote), d))) nlState = 'weak';
      else {
        nl = { value: candVal, prov: provFor('nl', 'sources 路径 token', nlEntry.quote) };
        nlState = 'grounded';
      }
      if (nlState !== 'grounded') setModel(fieldPath, candVal, 'NL 证据未接地（来源目录未在权威文本/引文中作为路径 token 出现或集合不一致），未采信');
    } else if (candVal !== undefined && !candInvalid) {
      setModel(fieldPath, candVal, '候选未提供 provenance，未采信');
    }
    debug.derivations.sources = { derived: derivedDirs, candidate: candVal ?? null };

    const validateChosenDirs = async (dirs, reasonSource) => {
      const bad = await dirInvalidReasons(dirs);
      if (bad.length > 0) {
        setPending(fieldPath, 'invalid-value', `来源目录不可用：${bad.map((b) => `${b.dir}（${b.reason}）`).join('、')}。来源目录必须存在且至少含 1 个文件；请修正或换一个来源。`, {
          badDirs: bad,
          candidates: dirs,
        });
        return false;
      }
      return true;
    };

    if (ans) {
      const conflicts = [];
      if (flag && !sameDirSet(flag.value, ans.value)) conflicts.push(fieldSource('flag', flag));
      if (preset && !sameDirSet(preset.value, ans.value)) conflicts.push(fieldSource('preset', preset));
      if (derivedDirs.length > 0 && !sameDirSet(derivedDirs, ans.value)) conflicts.push({ source: 'nl', value: derivedDirs, derived: true });
      if (conflicts.length) {
        setPending(fieldPath, 'conflict', askByField(fieldPath, 'conflict', { sources: [...conflicts, fieldSource('user_answer', ans)] }), {
          sources: [...conflicts, fieldSource('user_answer', ans)],
          candidates: [...conflicts.map((c) => c.value), ans.value],
        });
      } else if (!hasPending(fieldPath) && (await validateChosenDirs(ans.value))) {
        setField(fieldPath, ans.value, ans.prov);
      }
    } else {
      if (!candInvalid) {
        if (nlEntry && candVal !== undefined && nlState === 'weak') {
          setPending(fieldPath, 'weak-evidence', askByField(fieldPath, 'weak-evidence', { hint: '候选来源目录须在权威文本中作为路径 token 字面出现、存在且至少含 1 个文件，并与权威文本中出现的目录集合一致' }), {
            candidates: [fmtVal(candVal)],
            derived: derivedDirs,
          });
        } else if (hasA && nlEntry && candVal === undefined) {
          setPending(fieldPath, 'weak-evidence', askByField(fieldPath, 'weak-evidence', { hint: '提供了 NL provenance 但缺少候选值' }), {});
        }
      }
      // engine-computed conflicts: derived existing dirs vs flag/preset
      if (!hasPending(fieldPath) && derivedDirs.length > 0) {
        const srcs = [];
        if (flag && !sameDirSet(flag.value, derivedDirs)) srcs.push(fieldSource('flag', flag));
        if (preset && !sameDirSet(preset.value, derivedDirs)) srcs.push(fieldSource('preset', preset));
        if (srcs.length) {
          setPending(fieldPath, 'conflict', askByField(fieldPath, 'conflict', { sources: [...srcs, { source: 'nl', value: derivedDirs, derived: true }] }), {
            sources: [...srcs, { source: 'nl', value: derivedDirs, derived: true }],
            candidates: [derivedDirs, ...srcs.map((s) => s.value)],
            derived: derivedDirs,
          });
        }
      }
      if (!hasPending(fieldPath)) {
        if (flag) {
          if (await validateChosenDirs(flag.value)) setField(fieldPath, flag.value, flag.prov);
        } else if (nl) {
          if (await validateChosenDirs(nl.value)) {
            setField(fieldPath, nl.value, nl.prov);
            assumption(`来源目录采用已接地自然语言推导：${nl.value.join(', ')}`);
          }
        } else if (preset) {
          if (await validateChosenDirs(preset.value)) {
            setField(fieldPath, preset.value, preset.prov);
            assumption(`「来源目录」未显式指定，采用预设 ${presetIdResolved} 默认：${preset.value.join(', ')}（须存在于工作区）`);
          }
        } else {
          setPending(fieldPath, 'missing', askByField(fieldPath, 'missing', { hint: '需要 --sources、权威回答或权威文本中明确出现的现有目录名（如 slides）', candidates: derivedDirs }), { candidates: derivedDirs });
        }
      }
    }
  }

  /* ========================= FIELD: structure ========================== */
  {
    const fieldPath = 'deliverable.structure';
    const flag = flagPart(fieldPath);
    const ans = answerValues.get('structure');
    const presetStructRaw = pd.structure;
    const presetSS = pd.structureSource ?? 'explicit';
    const presetConcrete = Array.isArray(presetStructRaw) && presetStructRaw.length > 0 && presetSS !== 'slide-outline';
    const presetAuto = presetSS === 'slide-outline' || (Array.isArray(presetStructRaw) && presetStructRaw.length === 0);
    const preset = presetConcrete ? { value: [...presetStructRaw], prov: presetProv(fieldPath) } : undefined;
    const candVal = cand.structure;
    const candInvalid = invalidCandidates.has('structure');
    const nlEntry = provMap.structure && provMap.structure.source === 'nl' ? provMap.structure : null;
    let nl = null;
    let nlState = null;
    if (candVal !== undefined && !candInvalid && nlEntry && !hasA) {
      setModel(fieldPath, candVal, '权威文本不可用（authority: unavailable），NL 证据无法接地，未采信');
    } else if (candVal !== undefined && !candInvalid && nlEntry) {
      if (!isQuoteSubstring(A, nlEntry.quote)) nlState = 'weak';
      else {
        const g = groundFragmentItems(A, candVal, nlEntry.quote);
        if (g.status === 'grounded') {
          nl = { value: candVal, prov: provFor('nl', '结构片段（引号/目录·章节·结构·大纲等关键词后）', nlEntry.quote) };
          nlState = 'grounded';
        } else nlState = g.status === 'weak-evidence' ? 'weak' : g.status;
      }
      if (nlState !== 'grounded') setModel(fieldPath, candVal, 'NL 结构条目未出现在权威文本的确定性片段/引文中，未采信');
    } else if (candVal !== undefined && !candInvalid) {
      setModel(fieldPath, candVal, '候选未提供 provenance，未采信');
    }
    const setExplicitSource = (prov) => setField('deliverable.structureSource', 'explicit', { source: prov.source, ...(prov.detail ? { detail: prov.detail } : {}), ...(prov.evidence ? { evidence: prov.evidence } : {}) });
    if (ans) {
      const ansTexts = ans.value.map((a) => (typeof a === 'string' ? a : a.text));
      const conflicts = [];
      if (flag && !valuesEqual(fieldPath, flag.value, ansTexts)) conflicts.push(fieldSource('flag', flag));
      if (preset && !valuesEqual(fieldPath, preset.value, ansTexts)) conflicts.push(fieldSource('preset', preset));
      if (conflicts.length) {
        setPending(fieldPath, 'conflict', askByField(fieldPath, 'conflict', { sources: [...conflicts, fieldSource('user_answer', ans)] }), { sources: [...conflicts, fieldSource('user_answer', ans)] });
      } else if (!hasPending(fieldPath)) {
        setField(fieldPath, ansTexts, ans.prov);
        setExplicitSource(ans.prov);
      }
    } else {
      if (!candInvalid) {
        if (nlState === 'conflict') setPending(fieldPath, 'conflict', `权威文本中的结构/目录片段存在否定或替换（候选条目：${candVal.join('、')}），无法确认。请明确结构条目。`, { candidates: candVal });
        else if (nlState === 'ambiguous') setPending(fieldPath, 'ambiguous', `权威文本中出现多个不同结构片段/候选清单，无法确认结构条目（候选：${candVal.join('、')}）。请明确结构条目。`, { candidates: candVal });
        else if (nlEntry && candVal !== undefined && nlState === 'weak') {
          setPending(fieldPath, 'weak-evidence', askByField(fieldPath, 'weak-evidence', { hint: '结构条目须全部出现在权威文本的引号片段或「目录/结构/章节/大纲/包含/要求」后的明确片段中，且位于引文内' }), { candidates: candVal });
        } else if (hasA && nlEntry && candVal === undefined) {
          setPending(fieldPath, 'weak-evidence', askByField(fieldPath, 'weak-evidence', { hint: '提供了 NL provenance 但缺少候选值' }), {});
        }
      }
      if (!hasPending(fieldPath) && nl) {
        const srcs = [];
        if (flag && !valuesEqual(fieldPath, flag.value, nl.value)) srcs.push(fieldSource('flag', flag));
        if (preset && !valuesEqual(fieldPath, preset.value, nl.value)) srcs.push(fieldSource('preset', preset));
        if (srcs.length) {
          setPending(fieldPath, 'conflict', askByField(fieldPath, 'conflict', { sources: [...srcs, fieldSource('nl', nl)] }), {
            sources: [...srcs, fieldSource('nl', nl)],
            candidates: [nl.value, ...srcs.map((s) => s.value)],
          });
        }
      }
      if (!hasPending(fieldPath)) {
        if (flag) {
          setField(fieldPath, flag.value, flag.prov);
          setExplicitSource(flag.prov);
        } else if (nl) {
          setField(fieldPath, nl.value, nl.prov);
          setExplicitSource(nl.prov);
          assumption(`结构采用已接地自然语言片段：${nl.value.join('；')}`);
        } else if (preset) {
          setField(fieldPath, preset.value, preset.prov);
          setExplicitSource(preset.prov);
          assumption(`「结构/目录」未显式指定，采用预设 ${presetIdResolved} 默认结构：${preset.value.join('；')}`);
        } else if (presetAuto) {
          setField(fieldPath, [], presetProv('deliverable.structure'));
          setField('deliverable.structureSource', 'slide-outline', presetProv('deliverable.structureSource'));
          assumption('结构按幻灯片大纲自动生成（structureSource=slide-outline；大纲在 15_outline/outline.json 物化）');
        } else {
          setPending(fieldPath, 'missing', askByField(fieldPath, 'missing', { hint: '需要 --structure a,b、--set toc、权威回答，或权威文本中「目录/结构/章节/大纲：…」/引号内的条目清单' }), {});
        }
      }
    }
  }

  /* ========================= FIELD: acceptance ========================= */
  {
    const fieldPath = 'acceptance';
    const flag = flagPart(fieldPath);
    const ans = answerValues.get('acceptance');
    const presetAccRaw = presetDefaults.acceptance;
    let preset;
    if (Array.isArray(presetAccRaw) && presetAccRaw.length > 0) {
      const items = presetAccRaw.map((item, i) => {
        if (typeof item === 'string') return { id: `A${i + 1}`, text: item, verify: 'deliverable' };
        return { id: `A${i + 1}`, text: item.text, verify: item.verify ?? 'deliverable' };
      });
      preset = { value: items, prov: presetProv(fieldPath) };
    }
    const presetTexts = preset ? preset.value.map((a) => a.text) : [];
    const candVal = cand.acceptance;
    const candInvalid = invalidCandidates.has('acceptance');
    const nlEntry = provMap.acceptance && provMap.acceptance.source === 'nl' ? provMap.acceptance : null;
    const candTexts = candVal ? candVal.map((a) => (typeof a === 'string' ? a : a.text)) : null;
    let nl = null;
    let nlState = null;
    if (candVal !== undefined && !candInvalid && nlEntry && !hasA) {
      setModel(fieldPath, candVal, '权威文本不可用（authority: unavailable），NL 证据无法接地，未采信');
    } else if (candVal !== undefined && !candInvalid && nlEntry) {
      if (!isQuoteSubstring(A, nlEntry.quote)) nlState = 'weak';
      else {
        const g = groundFragmentItems(A, candTexts, nlEntry.quote);
        if (g.status === 'grounded') {
          nl = { value: candVal, prov: provFor('nl', '验收片段（引号/验收标准·验收·要求等关键词后）', nlEntry.quote) };
          nlState = 'grounded';
        } else nlState = g.status === 'weak-evidence' ? 'weak' : g.status;
      }
      if (nlState !== 'grounded') setModel(fieldPath, candTexts, 'NL 验收条目未出现在权威文本的确定性片段/引文中，未采信');
    } else if (candVal !== undefined && !candInvalid) {
      setModel(fieldPath, candTexts, '候选未提供 provenance，未采信');
    }
    if (ans) {
      const ansTexts = ans.value.map((a) => a.text);
      const conflicts = [];
      if (flag && !valuesEqual(fieldPath, flag.value.map((a) => a.text), ansTexts)) conflicts.push(fieldSource('flag', flag));
      if (preset && !valuesEqual(fieldPath, presetTexts, ansTexts)) conflicts.push(fieldSource('preset', preset));
      if (conflicts.length) {
        setPending(fieldPath, 'conflict', askByField(fieldPath, 'conflict', { sources: [...conflicts, fieldSource('user_answer', ans)] }), { sources: [...conflicts, fieldSource('user_answer', ans)] });
      } else if (!hasPending(fieldPath)) {
        setField(fieldPath, ans.value, ans.prov);
      }
    } else {
      if (!candInvalid) {
        if (nlState === 'conflict') setPending(fieldPath, 'conflict', `权威文本中的验收片段存在否定或替换（候选条目：${(candTexts ?? []).join('、')}），无法确认。请明确验收标准。`, { candidates: candTexts });
        else if (nlState === 'ambiguous') setPending(fieldPath, 'ambiguous', `权威文本中出现多个不同验收片段/候选清单，无法确认验收标准（候选：${(candTexts ?? []).join('、')}）。请明确验收标准。`, { candidates: candTexts });
        else if (nlEntry && candVal !== undefined && nlState === 'weak') {
          setPending(fieldPath, 'weak-evidence', askByField(fieldPath, 'weak-evidence', { hint: '验收条目须全部出现在权威文本的引号片段或「验收标准/验收/要求/包含」后的明确片段中，且位于引文内' }), { candidates: candTexts });
        } else if (hasA && nlEntry && candVal === undefined) {
          setPending(fieldPath, 'weak-evidence', askByField(fieldPath, 'weak-evidence', { hint: '提供了 NL provenance 但缺少候选值' }), {});
        }
      }
      if (!hasPending(fieldPath) && nl) {
        const srcs = [];
        if (flag && !valuesEqual(fieldPath, flag.value.map((a) => a.text), nl.value.map((a) => a.text))) srcs.push(fieldSource('flag', flag));
        if (preset && !valuesEqual(fieldPath, presetTexts, nl.value.map((a) => a.text))) srcs.push(fieldSource('preset', preset));
        if (srcs.length) {
          setPending(fieldPath, 'conflict', askByField(fieldPath, 'conflict', { sources: [...srcs, fieldSource('nl', nl)] }), {
            sources: [...srcs, fieldSource('nl', nl)],
            candidates: [nl.value.map((a) => a.text), ...srcs.map((s) => s.value)],
          });
        }
      }
      if (!hasPending(fieldPath)) {
        if (flag) setField(fieldPath, flag.value, flag.prov);
        else if (nl) {
          setField(fieldPath, nl.value, nl.prov);
          assumption(`验收标准采用已接地自然语言片段：${nl.value.map((a) => a.text).join('；')}`);
        } else if (preset) {
          setField(fieldPath, preset.value, preset.prov);
          assumption(`「验收标准」未显式指定，采用预设 ${presetIdResolved} 默认验收：${preset.value.map((a) => a.text).join('；')}`);
        } else {
          setPending(fieldPath, 'missing', askByField(fieldPath, 'missing', { hint: '需要 --accept a,b、权威回答，或权威文本中「验收标准：…」/引号内的条目清单' }), {});
        }
      }
    }
  }

  /* ---- non-critical: title / audience / language / depth / granularity ---- */
  const resolveNonCriticalScalar = ({
    fieldPath,
    flag,
    ans,
    presetVal,
    presetDetail,
    engineDefault,
    defaultValue,
    label,
  }) => {
    const preset = presetVal !== undefined ? { value: presetVal, prov: provFor('preset', presetDetail ?? presetRefDetail()) } : engineDefault !== undefined ? { value: engineDefault, prov: provFor('default', '引擎默认') } : undefined;
    if (ans) {
      if (flag && !valuesEqual(fieldPath, flag.value, ans.value)) {
        setPending(fieldPath, 'conflict', askByField(fieldPath, 'conflict', { sources: [fieldSource('flag', flag), fieldSource('user_answer', ans)] }), { sources: [fieldSource('flag', flag), fieldSource('user_answer', ans)] });
        return;
      }
      if (!hasPending(fieldPath)) setField(fieldPath, ans.value, ans.prov);
      return;
    }
    if (flag) {
      setField(fieldPath, flag.value, flag.prov);
      return;
    }
    if (preset) {
      setField(fieldPath, preset.value, preset.prov);
      if (presetVal !== undefined && label) assumption(`「${label}」未显式指定，采用预设 ${presetIdResolved} 默认：${fmtVal(preset.value)}`);
      else if (label) assumption(`未指定${label}，采用默认：${fmtVal(preset.value)}`);
      return;
    }
    if (defaultValue !== undefined) {
      setField(fieldPath, defaultValue, provFor('default', '引擎默认'));
      if (label) assumption(`未指定${label}，采用默认：${fmtVal(defaultValue)}`);
    }
  };

  // title (default = preset Chinese title; answer may override; NL candidate only model_declared)
  {
    let ansTitle = null;
    for (const a of answersByCanon.get('title') ?? []) {
      const v = validateScalarAnswer('title', a.value);
      if (!v.ok) {
        setPending('title', 'invalid-value', `标题取值非法：${v.message}`, {});
        continue;
      }
      const g = await authFor('title', v.value);
      if (g) {
        ansTitle = { value: v.value, prov: provFor('user_answer', 'answer', g.quote) };
        break;
      }
      setModel('title', a.value, '回答无权威来源或无法推出，未采信');
    }
    if (candidate.title !== undefined) setModel('title', candidate.title, nlEntryFor('title') ? '标题不属 L2 确定性取值表，未采信（仅展示）' : '候选未提供 provenance，未采信');
    if (ansTitle) setField('title', ansTitle.value, ansTitle.prov);
    else if (presetDef?.title) {
      setField('title', presetDef.title, presetProv('title'));
      assumption(`标题未显式指定，采用预设中文名「${presetDef.title}」`);
    } else {
      setField('title', '未命名资料', provFor('default', '未命名资料'));
      assumption('未指定标题，使用默认标题「未命名资料」');
    }
  }
  function nlEntryFor(field) {
    return provMap[field];
  }

  // audience
  {
    let ans = null;
    for (const a of answersByCanon.get('audience') ?? []) {
      const v = validateScalarAnswer('audience', a.value);
      if (!v.ok) {
        setPending('audience', 'invalid-value', `受众取值非法：${v.message}`, {});
        continue;
      }
      const g = await authFor('audience', v.value);
      if (g) {
        ans = { value: v.value, prov: provFor('user_answer', 'answer', g.quote) };
        break;
      }
      setModel('audience', a.value, '回答无权威来源或无法推出，未采信');
    }
    if (candidate.audience !== undefined) setModel('audience', candidate.audience, '受众不属 L2 确定性取值表，未采信（仅展示）');
    resolveNonCriticalScalar({
      fieldPath: 'audience',
      flag: flagPart('audience'),
      ans,
      presetVal: presetDefaults.audience,
      presetDetail: presetIdResolved ?? undefined,
      engineDefault: undefined,
      defaultValue: presetDef ? undefined : '',
      label: '受众',
    });
  }

  // language
  {
    let ans = null;
    for (const a of answersByCanon.get('language') ?? []) {
      const v = validateScalarAnswer('language', a.value);
      if (!v.ok) {
        setPending('language', 'invalid-value', `语言取值非法：${v.message}`, {});
        continue;
      }
      const g = await authFor('language', v.value);
      if (g) {
        ans = { value: v.value, prov: provFor('user_answer', 'answer', g.quote) };
        break;
      }
      setModel('language', a.value, '回答无权威来源或无法推出，未采信');
    }
    if (candidate.language !== undefined) setModel('language', candidate.language, '语言不属 L2 确定性取值表，未采信（仅展示）');
    resolveNonCriticalScalar({
      fieldPath: 'language',
      flag: flagPart('language'),
      ans,
      presetVal: presetDefaults.language,
      presetDetail: presetIdResolved ?? undefined,
      engineDefault: presetDef ? undefined : 'zh-CN',
      defaultValue: undefined,
      label: '语言',
    });
  }

  // depth / granularity
  for (const key of ['depth', 'granularity']) {
    const fieldPath = key;
    const fieldKey = key;
    let ans = null;
    for (const a of answersByCanon.get(key) ?? []) {
      const v = validateScalarAnswer(key, a.value);
      if (!v.ok) {
        setPending(fieldPath, 'unknown-enum', `回答字段 ${key} 取值非法：${v.message}`, { options: v.options });
        continue;
      }
      const g = await authFor(key, v.value);
      if (g) {
        ans = { value: v.value, prov: provFor('user_answer', 'answer', g.quote) };
        break;
      }
      setModel(fieldPath, a.value, '回答无权威来源或无法推出，未采信');
    }
    if (candidate[key] !== undefined) {
      if (!invalidCandidates.has(key)) setModel(fieldPath, candidate[key], `${key} 不属 L2 确定性取值表，未采信（仅展示）`);
      else setModel(fieldPath, candidate[key], '候选取值非法，未采信');
    }
    const presetVal = presetDefaults[key] !== undefined ? presetDefaults[key] : presetDef?.parameters?.[key]?.default;
    resolveNonCriticalScalar({
      fieldPath,
      flag: flagPart(fieldKey),
      ans,
      presetVal,
      presetDetail: presetIdResolved ?? undefined,
      engineDefault: 'standard',
      defaultValue: undefined,
      label: key === 'depth' ? '讲解深度' : '展开细度',
    });
  }

  // minChars
  {
    let ans = null;
    for (const a of answersByCanon.get('minChars') ?? []) {
      const v = validateScalarAnswer('minChars', a.value);
      if (!v.ok) {
        setPending('deliverable.minChars', 'invalid-value', `minChars 取值非法：${v.message}`, {});
        continue;
      }
      const g = await authFor('minChars', v.value);
      if (g) {
        ans = { value: v.value, prov: provFor('user_answer', 'answer', g.quote) };
        break;
      }
      setModel('deliverable.minChars', a.value, '回答无权威来源或无法推出，未采信');
    }
    if (candidate.minChars !== undefined) {
      if (!invalidCandidates.has('minChars')) setModel('deliverable.minChars', candidate.minChars, 'minChars 不属 L2 确定性取值表，未采信（仅展示）');
    }
    resolveNonCriticalScalar({
      fieldPath: 'deliverable.minChars',
      flag: flagPart('deliverable.minChars'),
      ans,
      presetVal: pd.minChars,
      presetDetail: presetIdResolved ?? undefined,
      engineDefault: undefined,
      defaultValue: undefined,
      label: '最小字符数',
    });
  }

  // minBytes / citationPolicy
  if (pd.minBytes !== undefined) {
    setField('deliverable.minBytes', pd.minBytes, presetProv('deliverable.minBytes'));
    assumption(`「最小字节数」未显式指定，采用预设 ${presetIdResolved} 默认：${pd.minBytes}`);
  }
  {
    let ans = null;
    for (const a of answersByCanon.get('citationPolicy') ?? []) {
      const v = validateScalarAnswer('citationPolicy', a.value);
      if (!v.ok) {
        setPending('deliverable.citationPolicy', 'unknown-enum', `citationPolicy 取值非法：${v.message}`, { options: v.options });
        continue;
      }
      const g = await authFor('citationPolicy', v.value);
      if (g) {
        ans = { value: v.value, prov: provFor('user_answer', 'answer', g.quote) };
        break;
      }
      setModel('deliverable.citationPolicy', a.value, '回答无权威来源或无法推出，未采信');
    }
    const presetCP = pd.citationPolicy ?? presetDef?.parameters?.citationPolicy?.default;
    resolveNonCriticalScalar({
      fieldPath: 'deliverable.citationPolicy',
      flag: flagPart('deliverable.citationPolicy'),
      ans,
      presetVal: presetCP,
      presetDetail: presetIdResolved ?? undefined,
      engineDefault: undefined,
      defaultValue: undefined,
      label: '引用策略',
    });
  }

  // deliverable.file (always default; non-critical)
  if (fields['deliverable.format'] !== undefined) {
    const file = `deliverable.${fields['deliverable.format']}`;
    setField('deliverable.file', file, provFor('default', '默认文件名 deliverable.<ext>'));
    assumption(`交付文件名未显式指定，默认 ${file}`);
  }

  /* ------------------------- parameters & targets ---------------------- */
  const presetParams = presetDef?.parameters ?? {};
  // candidate parameters: validated; only model_declared (L2 does not cover parameters)
  if (candidate.parameters && isPlainObj(candidate.parameters)) {
    for (const [key, val] of Object.entries(candidate.parameters)) {
      const spec = presetParams[key];
      if (!spec) {
        if (presetDef) setModel(`parameters.${key}`, val, '未知参数，未采信');
        else setModel(`parameters.${key}`, val, '未提供预设定义，未采信');
        continue;
      }
      const r = validateParamValue(spec, val);
      const m = r.ok ? '参数不属 L2 确定性取值表，未采信（仅展示）' : '参数取值非法，未采信';
      setModel(`parameters.${key}`, val, m);
    }
  }
  for (const [key, spec] of Object.entries(presetParams)) {
    if (key === 'depth' || key === 'granularity') continue;
    const info = resolveSetKey(presetDef, key);
    if (info.field && info.field !== `parameters.${key}`) continue; // target fields handled elsewhere
    const fieldPath = `parameters.${key}`;
    const flag = flagPart(fieldPath);
    const ans = answerValues.get(fieldPath);
    const preset = spec.default !== undefined ? { value: cloneJson(spec.default), prov: presetProv(fieldPath) } : undefined;
    if (ans) {
      if (flag && !valuesEqual(fieldPath, flag.value, ans.value)) {
        setPending(fieldPath, 'conflict', askByField(fieldPath, 'conflict', { options: spec.values ?? undefined, sources: [fieldSource('flag', flag), fieldSource('user_answer', ans)] }), {
          options: spec.values ?? undefined,
          sources: [fieldSource('flag', flag), fieldSource('user_answer', ans)],
        });
      } else if (!hasPending(fieldPath)) setField(fieldPath, ans.value, ans.prov);
    } else if (flag) {
      setField(fieldPath, flag.value, flag.prov);
    } else if (preset) {
      setField(fieldPath, preset.value, preset.prov);
      assumption(`参数 ${key} 未显式指定，采用预设 ${presetIdResolved} 默认：${fmtVal(preset.value)}`);
    }
  }

  /* ------------------------- directories (templates) ------------------- */
  const dirKeys = ['work', 'deliverables', 'evidence'];
  const engineDirDefaults = {
    work: DEFAULT_DIRECTORIES.work,
    deliverables: DEFAULT_DIRECTORIES.deliverables,
    evidence: DEFAULT_DIRECTORIES.evidence,
  };
  const dirTemplates = {}; // key → {value(uneexpanded), prov}
  for (const key of dirKeys) {
    const fieldPath = `directories.${key}`;
    let ans = null;
    for (const a of answersByCanon.get(fieldPath) ?? []) {
      const nd = normalizeDir(a.value);
      if (typeof a.value !== 'string' || sourceDirProblem(nd) || nd.includes('<req-id>')) {
        setPending(fieldPath, 'invalid-value', `目录 ${key} 取值非法：${JSON.stringify(a.value)}（须为相对工作区的 POSIX 路径，不含 .. 与 <req-id> 占位符）`, {});
        continue;
      }
      const g = await authFor(fieldPath, nd);
      if (g) {
        ans = { value: nd, prov: provFor('user_answer', 'answer', g.quote) };
        break;
      }
      setModel(fieldPath, a.value, '回答无权威来源或无法推出，未采信');
    }
    const flag = flagPart(fieldPath);
    let presetTpl;
    let presetDetail;
    if (presetDefaults.directories?.[key] !== undefined) {
      presetTpl = presetDefaults.directories[key];
      presetDetail = presetIdResolved ?? undefined;
    } else {
      for (const [pk, pspec] of Object.entries(presetParams)) {
        const pinfo = resolveSetKey(presetDef, pk);
        if (pinfo.field === fieldPath && pspec.default !== undefined) {
          presetTpl = pspec.default;
          presetDetail = presetIdResolved ?? undefined;
          break;
        }
      }
    }
    if (ans) {
      if (flag && !valuesEqual(fieldPath, flag.value, ans.value)) {
        setPending(fieldPath, 'conflict', askByField(fieldPath, 'conflict', { sources: [fieldSource('flag', flag), fieldSource('user_answer', ans)] }), { sources: [fieldSource('flag', flag), fieldSource('user_answer', ans)] });
        continue;
      }
      dirTemplates[key] = { value: ans.value, prov: ans.prov };
    } else if (flag) {
      dirTemplates[key] = { value: flag.value, prov: flag.prov };
    } else if (presetTpl !== undefined) {
      dirTemplates[key] = { value: presetTpl, prov: provFor('preset', presetDetail) };
      assumption(`目录 ${key} 未显式指定，采用预设 ${presetIdResolved} 默认：${presetTpl}`);
    } else {
      dirTemplates[key] = { value: engineDirDefaults[key], prov: provFor('default', '默认目录') };
      assumption(`目录 ${key} 未显式指定，采用默认：${engineDirDefaults[key]}`);
    }
  }

  /* ------------------------------- req-id ------------------------------ */
  let nlKeyInfo = null;
  if (source === 'nl') {
    nlKeyInfo = computeNlIdempotencyKey({
      ownerSessionId: ownerSessionId ?? '',
      authoritativeUtterance: hasA ? A : Araw,
      candidate: rawCandidate,
      answers: rawAnswers,
      answersAuthority: authAnswers,
      preset: presetIdResolved,
      workflow: workflowIdResolved,
    });
    if (ws && !explicitId) {
      const found = await lookupNlIdempotency({
        workspace: ws,
        workDir: deps.workDir ?? input.workDir ?? '_dsh',
        keyHash: nlKeyInfo.keyHash,
        candidateHash: nlKeyInfo.candidateHash,
      });
      if (found.found && found.runId) {
        return replayForRun({
          ws,
          defs: defsObj,
          runId: found.runId,
          source: 'nl',
          yes: false,
          keyInfo: nlKeyInfo,
          preset: presetIdResolved,
          workflow: workflowIdResolved,
          authorityName,
          ownerSessionId,
          clock,
        });
      }
    }
  }
  const slug = slugify(presetIdResolved ?? workflowIdResolved ?? 'run');
  const isTaken =
    typeof deps.isReqIdTaken === 'function'
      ? deps.isReqIdTaken
      : async (id) => {
          if (!ws) return false;
          return defaultReqIdTaken(id, {
            workspace: ws,
            workDir: expandReqId(dirTemplates.work?.value ?? '_dsh', id),
            deliverablesDir: expandReqId(dirTemplates.deliverables?.value ?? 'deliverables/<req-id>', id),
            evidenceDir: expandReqId(dirTemplates.evidence?.value ?? 'evidence/<req-id>', id),
          });
        };
  let reqId;
  let reqIdExplicit = false;
  if (explicitId !== null && explicitId !== undefined && explicitId !== '') {
    if (typeof explicitId !== 'string' || !/^[a-z0-9][a-z0-9-]{2,47}$/.test(explicitId)) {
      throw new MaterialsError('INVALID_ARGUMENT', { message: `reqId 格式非法：${JSON.stringify(explicitId)}（须匹配 ^[a-z0-9][a-z0-9-]{2,47}$）`, details: { reqId: explicitId } });
    }
    if (await isTaken(explicitId)) {
      throw new MaterialsError('REQ_ID_TAKEN', {
        message: `req-id 已被占用：${explicitId}（用户指定的 reqId 不自动加后缀）`,
        hint: '换一个 reqId，或省略 --set reqId 让引擎自动分配；继续旧运行请用 materials_status/materials_resume',
        details: { reqId: explicitId },
      });
    }
    reqId = explicitId;
    reqIdExplicit = true;
  } else {
    reqId = await allocateReqId({ slug, clock, random, isTaken });
  }
  fields.id = reqId;
  provenance.id = reqIdExplicit ? { source: 'flag', detail: '--set reqId' } : { source: 'default', detail: '自动分配' };

  // expand directories with the final req-id
  for (const key of dirKeys) {
    const fieldPath = `directories.${key}`;
    const tpl = dirTemplates[key];
    const expanded = expandReqId(tpl.value, reqId);
    const rp = relPathProblem(expanded, { label: '目录' });
    if (rp) {
      setPending(fieldPath, 'invalid-value', `目录 ${fieldPath} 非法：${rp}（${JSON.stringify(expanded)}）`, {});
      continue;
    }
    setField(fieldPath, expanded, tpl.prov);
  }
  void presetDefaults;

  /* --------------------- authority / budget / template ----------------- */
  {
    const auth = presetDefaults.authority ?? workflowDef?.authority ?? null;
    if (auth) {
      setField('authority', cloneJson(auth), presetProv('authority'));
      assumption(`来源权威顺序未覆盖，采用${presetDefaults.authority ? `预设 ${presetIdResolved}` : `流程 ${workflowIdResolved}`}默认：${JSON.stringify(auth)}`);
    }
    const budgetSrc = presetDefaults.budget ?? workflowDef?.budget ?? null;
    const budget = budgetSrc ? { maxWallMs: budgetSrc.maxWallMs ?? DEFAULT_BUDGET.maxWallMs, maxSubagents: budgetSrc.maxSubagents ?? DEFAULT_BUDGET.maxSubagents, longRunning: budgetSrc.longRunning ?? DEFAULT_BUDGET.longRunning } : { ...DEFAULT_BUDGET };
    setField('budget', budget, budgetSrc ? presetProv('budget') : provFor('default', '默认预算'));
    if (!budgetSrc) assumption('未指定预算，采用默认预算');
  }
  let templateOverrideForBuild;
  {
    let templateName = null;
    let tplProv = null;
    if (flagFields['template.name'] !== undefined) {
      templateName = flagFields['template.name'];
      tplProv = flagProv['template.name'];
    } else if (presetDef?.template?.name) {
      templateName = presetDef.template.name;
      tplProv = presetProv('template.name');
    } else if (presetIdResolved) {
      templateName = presetIdResolved;
      tplProv = provFor('default', '默认模板名=preset id');
    }
    let templateOverride;
    if (templateName) {
      setField('template.name', templateName, tplProv);
      if (tplProv?.source === 'preset') assumption(`模板未显式指定，采用预设 ${presetIdResolved} 默认模板：${templateName}`);
      if (typeof deps.checkTemplate === 'function') {
        const tr = await deps.checkTemplate(templateName, { workspace: ws, preset: presetIdResolved, explicit: flagFields['template.name'] !== undefined });
        if (tr) {
          if (tr.error) {
            const code = tr.error.code ?? 'TEMPLATE_MISSING';
            blockers.push({ code, message: tr.error.message ?? `模板不可用：${templateName}`, ...(tr.error.hint ? { hint: tr.error.hint } : {}) });
          }
          if (tr.override !== undefined) templateOverride = tr.override;
          if (Array.isArray(tr.warnings)) for (const w of tr.warnings) warnings.push(normalizeWarning(w));
        }
      }
    }
    templateOverrideForBuild = templateOverride;
  }
  if (input.rules !== undefined || deps.rules !== undefined) {
    const rules = input.rules ?? deps.rules;
    if (rules && typeof rules === 'object' && !Array.isArray(rules)) {
      fields.rules = cloneJson(rules);
      provenance.rules = provFor('preset', 'rules');
    }
  }

  /* ----------------------- critical completeness ----------------------- */
  for (const cf of CRITICAL_FIELDS) {
    if (fields[cf] !== undefined) continue;
    if (hasPending(cf)) continue;
    const options = cf === 'mode' ? (allowedModes.length ? allowedModes : MODES) : cf === 'deliverable.format' ? allowedFormats : cf === 'operations' ? [...OPERATOR_IDS] : undefined;
    setPending(cf, 'missing', askByField(cf, 'missing', { options }), options ? { options } : {});
  }
  // structure slide-outline special: fields['deliverable.structure'] === [] is resolved
  // mode×operations validation (post-pass)
  if (fields.mode && fields.operations && !hasPending('operations')) {
    const errs = checkOperations(fields.mode, fields.operations, { workflowDef });
    if (errs.length > 0) {
      setPending('operations', 'invalid-value', `mode 与 operations 组合非法：${errs.map((e) => e.message).join('；')}`, { options: [...OPERATOR_IDS] });
    }
  }

  /* ----------------------- directory exclusivity ----------------------- */
  {
    const dirs = {
      work: fields['directories.work'] ?? expandReqId(dirTemplates.work?.value ?? '_dsh', reqId),
      deliverables: fields['directories.deliverables'] ?? expandReqId(dirTemplates.deliverables?.value ?? 'deliverables/<req-id>', reqId),
      evidence: fields['directories.evidence'] ?? expandReqId(dirTemplates.evidence?.value ?? 'evidence/<req-id>', reqId),
    };
    const sourceDirs = fields['sources.dirs'] ?? [];
    const conflicts = directoryConflicts({ directories: dirs, sourceDirs });
    if (conflicts.length > 0) {
      throw new MaterialsError('DIRECTORY_CONFLICT', {
        message: conflicts.map((c) => c.message).join('；'),
        details: { conflicts, directories: dirs, sourceDirs },
      });
    }
  }

  /* ---------------------- toolchain / preflight ------------------------ */
  const preflightBlockers = [];
  const preflightWarnings = [];
  const addBlocker = (b) => {
    if (!b) return;
    const nb = normalizeWarning(b);
    if (nb && !preflightBlockers.some((x) => x.code === nb.code && x.message === nb.message)) preflightBlockers.push(nb);
  };
  const addWarning = (w) => {
    if (!w) return;
    const nw = normalizeWarning(w);
    if (nw && !preflightWarnings.some((x) => x.code === nw.code && x.message === nw.message)) preflightWarnings.push(nw);
  };
  for (const b of input.preflight?.blockers ?? deps.preflight?.blockers ?? []) addBlocker(b);
  for (const w of input.preflight?.warnings ?? deps.preflight?.warnings ?? []) addWarning(w);
  const toolchain = input.toolchain ?? deps.toolchain ?? null;
  if (toolchain && typeof toolchain === 'object') {
    const present = (k) => toolchain[k] === true || toolchain[k]?.present === true || toolchain[k]?.ok === true || toolchain[k]?.status === 'present';
    const fmt = fields['deliverable.format'];
    const adapter = workflowDef?.render?.adapters?.[fmt] ?? (fmt === 'md' || fmt === 'html' ? 'builtin' : fmt ? 'office' : null);
    if (adapter === 'latex' && toolchain.xelatex !== undefined && !present('xelatex')) {
      addBlocker({
        code: 'TOOLCHAIN_MISSING',
        message: `需要 xelatex + ctex 生成 PDF（${presetIdResolved ?? '当前预设'} 的 ${fmt} 走 LaTeX），但工具链预检未通过；可改用 --format md 走内置 Markdown 退路，或安装 TeX 后重试。`,
        hint: '安装 xelatex/ctex 后重试，或使用 --format md',
        details: { tool: 'xelatex', adapter, format: fmt },
      });
    }
    if (adapter === 'office' && toolchain.office !== undefined && !present('office')) {
      addBlocker({
        code: 'TOOLCHAIN_MISSING',
        message: `格式 ${fmt} 走 Office 渲染，要求工具链预检 office=present，但当前未通过；可改用 --format md 或 --format html。`,
        hint: '安装/启用 Office 工具与技能后重试，或改用 --format md/html',
        details: { tool: 'office', adapter, format: fmt },
      });
    }
    if (toolchain.pdftotext !== undefined && !present('pdftotext')) {
      addWarning({ code: 'TOOLCHAIN_WARNING', message: 'pdftotext 缺失：PDF 文本层提取/侧车将受限于可用技能；属运行时警告（发布门槛要求真实能力，见规格 §11.6）。' });
    }
    if (toolchain.tesseract !== undefined) {
      if (!present('tesseract')) {
        addWarning({ code: 'TOOLCHAIN_WARNING', message: 'tesseract 缺失：图片/扫描件 OCR 不可用，将形成提取缺口；属运行时警告（发布门槛要求真实中文 OCR E2E）。' });
      } else {
        const langs = toolchain.tesseract?.langs ?? toolchain.tesseract?.languages ?? null;
        if (Array.isArray(langs)) {
          const missing = ['chi_sim', 'chi_tra'].filter((l) => !langs.includes(l));
          if (missing.length > 0) addWarning({ code: 'TOOLCHAIN_WARNING', message: `tesseract 缺少中文语言包：${missing.join(', ')}；中文 OCR 将受影响（运行时警告）。` });
        }
      }
    }
  }
  for (const b of blockers) addBlocker(b);
  for (const w of warnings) addWarning(w);
  const finalBlockers = preflightBlockers;
  const finalWarnings = preflightWarnings;

  /* --------------------------- assumptions list ------------------------ */
  const assumptions = assumptionTexts.map((text, i) => ({ id: `H${i + 1}`, text }));

  /* ------------------------- substantive pending ----------------------- */
  const pendingQuestions = [...pendingMap.values()];
  const substantivePending = pendingQuestions.some((q) => q.required !== false && q.reason !== 'authority-unavailable');
  if (source === 'nl' && !hasA) {
    // informational item (does not block preview when the rest is complete)
    pendingQuestions.push({
      id: 'Q-authority-1',
      field: 'authority',
      reason: 'authority-unavailable',
      question: '未获取到权威用户话语（authority.utterance 不可用）：纯 NL 路径只能预览/追问，不能直接启动。请由 Host 注入本次工具调用前最近一条真实 user 消息文本，或改用带 --yes 的斜杠命令路径。',
      required: false,
      informational: true,
    });
  }

  const criticalComplete = CRITICAL_FIELDS.every((cf) => fields[cf] !== undefined && provenance[cf] && CRITICAL_PROVENANCE_SOURCES.includes(provenance[cf].source));
  const presetResolved = Boolean(presetDef && workflowDef);
  const highConfidence = presetResolved && !substantivePending && finalBlockers.length === 0 && criticalComplete && (source === 'command' ? true : hasA);

  /* ------------------------------ decision ----------------------------- */
  let status;
  if (finalBlockers.length > 0) status = 'error';
  else if (substantivePending) {
    if (source === 'command' && !hasA) status = 'error';
    else if (source === 'command' && hasA && yes !== true) status = 'preview';
    else status = 'needs_input';
  } else if (source === 'command' && !hasA) {
    status = yes === true ? 'started' : 'preview';
  } else if (source === 'nl' && !hasA) {
    status = 'preview';
  } else if (source === 'command' && yes !== true) {
    status = 'preview';
  } else {
    status = 'started';
  }
  // A pure-NL call must never be `started` without authoritative text.
  if (source === 'nl' && !hasA && status === 'started') status = 'preview';
  // command pure flags with pending → error already handled

  /* --------------------- build requirement (if clean) ------------------ */
  let requirement = null;
  const canBuild = presetResolved && !substantivePending && finalBlockers.length === 0 && criticalComplete && status !== 'error';
  if (canBuild) {
    const promptFields = {};
    for (const k of ['promptSha256', 'promptParameterizedSha256', 'promptSource', 'promptVersion', 'promptParameterization']) {
      if (presetDef?.[k] !== undefined) promptFields[k] = cloneJson(presetDef[k]);
    }
    requirement = buildRequirementDocument({
      id: reqId,
      fields,
      provenance,
      assumptions,
      presetId: presetIdResolved,
      workflowId: workflowIdResolved,
      presetDef,
      workflowDef,
      clock: clock ?? deps.clock,
      createdAt: input.createdAt ?? input.receivedAt,
      updatedAt: input.updatedAt ?? input.createdAt ?? input.receivedAt,
      revision: 1,
      templateOverride: templateOverrideForBuild,
      promptFields,
    });
  }

  /* ------------------------------- next -------------------------------- */
  let next;
  if (status === 'started') {
    next = {
      tool: 'materials_approve',
      gate: 'requirement',
      args: { run: reqId },
      reason: '需求确认门：调用 materials_approve 展示并请真人确认需求单；--yes 仅同意创建运行，不跳过任何确认门。',
    };
  } else if (status === 'preview') {
    next = {
      action: 'confirm-and-resend',
      hint: source === 'nl' && !hasA
        ? '未获取到权威用户话语（authority: unavailable）：纯 NL 只能预览，不能直接启动。请由 Host 注入权威文本后重试，或改用带 --yes 的斜杠命令路径。'
        : '确认启动请重新发送带 --yes 的命令（纯 NL 高置信且有权威文本时可直接启动）。--yes 仅同意创建运行，不跳过需求/计划/最终确认门。',
    };
  } else if (status === 'needs_input') {
    next = { action: 'ask-user', questions: pendingQuestions.filter((q) => q.required !== false).map((q) => q.id), hint: '请把待确认问题转述给用户；收到权威回答后再次调用 materials_start（answers 仅转写，是否采信由引擎按权威回答判定）。' };
  } else {
    next = { action: 'fix', hint: '修正后重试；未创建运行。' };
  }

  /* ------------------------------- error ------------------------------- */
  let errorPayloadOut;
  if (status === 'error') {
    if (finalBlockers.length > 0) {
      const first = finalBlockers[0];
      errorPayloadOut = {
        code: first.code ?? 'TOOLCHAIN_MISSING',
        message: finalBlockers.map((b) => b.message).join('；'),
        ...(first.hint ? { hint: first.hint } : {}),
        details: { blockers: finalBlockers },
        retryable: false,
      };
    } else {
      const firstPending = pendingQuestions[0];
      const invalid = pendingQuestions.find((q) => q.reason === 'invalid-value' || q.reason === 'unknown-enum');
      const conflict = pendingQuestions.find((q) => q.reason === 'conflict');
      const code = invalid ? 'INVALID_FLAG_VALUE' : conflict ? 'CONFLICTING_FIELDS' : 'INTAKE_NEEDS_INPUT';
      const message = `命令参数/预设不足以确定性启动：${pendingQuestions.map((q) => q.question).join('；')}`;
      errorPayloadOut = {
        code,
        message,
        hint: '补齐缺失/合法字段后重试；纯 flags 命令不唤醒、不创建运行',
        details: {
          pendingQuestions,
          missing: pendingQuestions.filter((q) => q.reason === 'missing').map((q) => q.field),
          invalid: pendingQuestions.filter((q) => q.reason === 'invalid-value' || q.reason === 'unknown-enum').map((q) => q.field),
          conflicts: pendingQuestions.filter((q) => q.reason === 'conflict' || q.reason === 'ambiguous').map((q) => q.field),
        },
        retryable: false,
      };
    }
  }

  /* ------------------------- idempotency metadata ---------------------- */
  let idempotencyKey = null;
  let candidateHash = null;
  let keyHash = null;
  if (source === 'command') {
    idempotencyKey = input.commandRequestId ?? request?.idempotencyKey ?? request?.requestId ?? request?.commandRequestId ?? null;
    keyHash = idempotencyKey;
  } else {
    const keyInfo = nlKeyInfo ?? computeNlIdempotencyKey({
      ownerSessionId: ownerSessionId ?? '',
      authoritativeUtterance: hasA ? A : Araw,
      candidate: rawCandidate,
      answers: rawAnswers,
      answersAuthority: authAnswers,
      preset: presetIdResolved,
      workflow: workflowIdResolved,
    });
    idempotencyKey = keyInfo.key;
    keyHash = keyInfo.keyHash;
    candidateHash = keyInfo.candidateHash;
  }

  /* ------------------------------- card -------------------------------- */
  const flatFields = requirement ? { ...fields } : { ...fields };
  const cardView = {
    status,
    source,
    command: commandName ?? undefined,
    authority: authorityName,
    yes: source === 'command' ? yes : undefined,
    preset: presetIdResolved,
    workflow: workflowIdResolved,
    presetTitle: presetDef?.title,
    workflowTitle: workflowDef?.title,
    proposedReqId: reqId,
    requirement: requirement ?? undefined,
    fields: flatFields,
    provenance: requirement?.provenance ?? provenance,
    assumptions,
    pendingQuestions,
    warnings: finalWarnings,
    blockers: finalBlockers,
    modelDeclared,
    next,
    helpHint:
      status === 'started'
        ? '运行已创建并进入需求确认门；请由 owner 会话调用 materials_approve 完成真人确认（--yes 不跳过任何确认门）。'
        : status === 'preview'
          ? source === 'nl' && !hasA
            ? '权威文本不可用：纯 NL 仅预览，不能直接启动。'
            : '这是预览，尚未创建任何运行；确认启动请重新发送带 --yes 的命令。'
          : status === 'needs_input'
            ? '信息不足/存在待确认项：未创建运行；请向用户追问下列问题。'
            : `启动被拒绝：${errorPayloadOut?.message ?? '见错误信息'}`,
  };
  const card = buildRequirementCard(cardView);

  const defaults = Object.entries(provenance)
    .filter(([, p]) => p && (p.source === 'default' || p.source === 'preset'))
    .map(([field, p]) => ({ field, value: fields[field], source: p.source, detail: p.detail ?? null }));

  return {
    ok: status !== 'error',
    status,
    decision: status,
    replayed: false,
    canStart: status === 'started',
    canStartHighConfidence: highConfidence,
    wouldStart: highConfidence,
    source,
    authority: authorityName,
    authoritativeUtterance: hasA ? Araw : null,
    authoritativeText: hasA ? A : null,
    yes: source === 'command' ? yes : null,
    command: commandName,
    preset: presetIdResolved,
    workflow: workflowIdResolved,
    presetTitle: presetDef?.title ?? null,
    workflowTitle: workflowDef?.title ?? null,
    proposedReqId: reqId,
    runId: status === 'started' ? reqId : undefined,
    id: reqId,
    fields: flatFields,
    effective: flatFields,
    provenance: requirement?.provenance ?? provenance,
    fieldSources: requirement?.provenance ?? provenance,
    defaults,
    modelDeclared,
    assumptions,
    pendingQuestions,
    blockers: finalBlockers,
    warnings: finalWarnings,
    requirement: requirement ?? null,
    requirementCard: card,
    cardText: card.markdown,
    next,
    ...(errorPayloadOut ? { error: errorPayloadOut } : {}),
    idempotencyKey,
    keyHash,
    candidateHash,
    commandRequestId: source === 'command' ? idempotencyKey : null,
    debug,
  };
}

/* ========================================================================== */
/* Helper functions                                                           */
/* ========================================================================== */

function isPlainObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function normalizeAuthAnswers(input) {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) return [];
  const out = [];
  for (const item of input) {
    if (typeof item === 'string') {
      const t = normalizeAuthorityText(item);
      if (t) out.push({ text: t, optionLabel: null });
    } else if (isPlainObj(item)) {
      const text = normalizeAuthorityText(item.text ?? item.answer ?? '');
      const label = item.optionLabel === undefined || item.optionLabel === null ? null : normalizeAuthorityText(item.optionLabel);
      if (text || label) out.push({ text: text || label || '', optionLabel: label });
    }
  }
  return out;
}

function normalizeModelProvenance(rawProv, candidate) {
  if (rawProv === undefined || rawProv === null) return {};
  if (!isPlainObj(rawProv)) throw new MaterialsError('INVALID_PROVENANCE', { message: 'provenance 必须是对象 Record<field, {source, evidence:{quote}}>' });
  const out = {};
  for (const [key, entry] of Object.entries(rawProv)) {
    const allowedKey = CANDIDATE_FIELDS.includes(key) || /^parameters\.[A-Za-z][A-Za-z0-9_.-]*$/.test(key);
    if (!allowedKey) {
      throw new MaterialsError('INVALID_PROVENANCE', { message: `provenance 键未知：${key}（只允许候选字段名或 parameters.<key>）`, details: { key } });
    }
    if (!isPlainObj(entry)) throw new MaterialsError('INVALID_PROVENANCE', { message: `provenance.${key} 必须是对象 {source, evidence:{quote}}` });
    for (const k of Object.keys(entry)) {
      if (!['source', 'evidence'].includes(k)) throw new MaterialsError('INVALID_PROVENANCE', { message: `provenance.${key} 含未知键 ${k}（只允许 source、evidence.quote）` });
    }
    if (entry.source !== 'nl' && entry.source !== 'user_answer') {
      throw new MaterialsError('INVALID_PROVENANCE', { message: `provenance.${key}.source 非法：${JSON.stringify(entry.source)}（模型只允许标 nl 或 user_answer；flag/preset/default 由引擎计算）`, details: { key, source: entry.source } });
    }
    const quote = entry.evidence?.quote;
    if (typeof quote !== 'string' || normalizeAuthorityText(quote).length === 0) {
      throw new MaterialsError('INVALID_PROVENANCE', { message: `provenance.${key}.evidence.quote 必须是非空字符串（L1 引文证据）`, details: { key } });
    }
    out[key] = { source: entry.source, quote };
  }
  void candidate;
  return out;
}

function resolvePresetReference(defs, ref) {
  const raw = String(ref ?? '').trim().replace(/^\//, '');
  if (!raw) return null;
  if (defs.presets?.[raw]) return { preset: raw, workflow: defs.presets[raw].workflow };
  if (defs.workflows?.[raw]) {
    const w = defs.workflows[raw];
    if (w.defaultPreset && defs.presets?.[w.defaultPreset]) return { preset: w.defaultPreset, workflow: raw };
    return null;
  }
  const cmd = defs.commands?.[raw];
  if (cmd) {
    if (cmd.preset && defs.presets?.[cmd.preset]) return { preset: cmd.preset, workflow: cmd.workflow ?? defs.presets[cmd.preset].workflow };
    if (cmd.workflow && defs.workflows?.[cmd.workflow]) {
      const w = defs.workflows[cmd.workflow];
      if (w.defaultPreset && defs.presets?.[w.defaultPreset]) return { preset: w.defaultPreset, workflow: cmd.workflow };
    }
  }
  return null;
}

async function loadCommandRequest(commandRequestId, { ws, deps, input }) {
  if (typeof deps.readRequest === 'function') {
    const r = await deps.readRequest(commandRequestId, { workspace: ws });
    if (!r) {
      throw new MaterialsError('COMMAND_REQUEST_NOT_FOUND', {
        message: `找不到命令请求：${JSON.stringify(commandRequestId)}（.intake/<requestId>.json 不存在）`,
        hint: '请重新发送原斜杠命令以生成请求文件；不要用模型文本回落启动',
        details: { commandRequestId },
      });
    }
    return r;
  }
  if (!ws) {
    throw new MaterialsError('COMMAND_REQUEST_NOT_FOUND', { message: `无法读取命令请求 ${JSON.stringify(commandRequestId)}：未提供 workspace 且未注入 readRequest`, details: { commandRequestId } });
  }
  if (typeof commandRequestId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(commandRequestId)) {
    throw new MaterialsError('COMMAND_REQUEST_NOT_FOUND', { message: `找不到命令请求：${JSON.stringify(commandRequestId)}（requestId 非法）`, details: { commandRequestId } });
  }
  const workDir = input.workDir ?? deps.workDir ?? '_dsh';
  const file = path.join(path.resolve(ws), workDir, '.intake', `${commandRequestId}.json`);
  let req;
  try {
    req = await readJson(file, { allowMissing: true });
  } catch (err) {
    throw new MaterialsError('COMMAND_REQUEST_NOT_FOUND', {
      message: `命令请求文件不可读：${file}（${err?.message ?? err}）`,
      details: { commandRequestId, file },
    });
  }
  if (!req) {
    throw new MaterialsError('COMMAND_REQUEST_NOT_FOUND', {
      message: `找不到命令请求：${JSON.stringify(commandRequestId)}（${file} 不存在）`,
      hint: '请重新发送原斜杠命令以生成请求文件；不要用模型文本回落启动',
      details: { commandRequestId, file },
    });
  }
  return req;
}

/**
 * Find a not-yet-consumed `yes:false` command request whose nlPrompt matches
 * the authoritative utterance (normalized equality). Used to force preview for
 * pure-NL calls that echo a command's natural language (§5.4, TEST-CMD-08).
 */
async function findUnconsumedPreviewRequest(ws, workDir, normalizedA) {
  try {
    const dir = path.join(path.resolve(ws), workDir, '.intake');
    const entries = await readdir(dir, { withFileTypes: true });
    const candidates = [];
    for (const e of entries) {
      if (!e.isFile() || !e.name.endsWith('.json')) continue;
      let req;
      try {
        req = await readJson(path.join(dir, e.name), { allowMissing: true });
      } catch {
        continue;
      }
      if (!req || typeof req !== 'object') continue;
      if (req.yes !== false) continue;
      if (req.status === 'started' || req.runId) continue;
      if (req.nlPrompt === undefined || req.nlPrompt === null) continue;
      if (normalizeAuthorityText(req.nlPrompt) !== normalizedA) continue;
      candidates.push(req);
    }
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => String(b.receivedAt ?? '').localeCompare(String(a.receivedAt ?? '')));
    return candidates[0];
  } catch {
    return null;
  }
}

function sourceName(source) {
  const map = { flag: '显式 flag', preset: '预设', nl: '已接地 NL', user_answer: '权威回答', default: '默认', model_declared: '模型声明' };
  return map[source] ?? source;
}

function fieldSource(source, part) {
  return {
    source,
    value: part?.value,
    ...(part?.prov?.detail ? { detail: part.prov.detail } : {}),
    ...(part?.prov?.evidence?.quote ? { quote: part.prov.evidence.quote } : {}),
  };
}

function normalizeWarning(item) {
  if (typeof item === 'string') return { code: 'WARNING', message: item };
  if (item && typeof item === 'object') {
    const out = { code: item.code ?? 'WARNING', message: item.message ?? JSON.stringify(item) };
    if (item.hint !== undefined) out.hint = item.hint;
    if (item.details !== undefined) out.details = item.details;
    return out;
  }
  return null;
}

function isQuoteSubstring(A, quote) {
  const nq = normalizeAuthorityText(quote);
  if (!nq) return false;
  return String(A ?? '').includes(nq);
}

function quoteSpans(A, quote) {
  const nq = normalizeAuthorityText(quote);
  const spans = [];
  if (!nq) return spans;
  let i = 0;
  while ((i = A.indexOf(nq, i)) !== -1) {
    spans.push({ start: i, end: i + nq.length });
    i += 1;
  }
  return spans;
}

function canonFieldPath(canon) {
  if (!canon) return null;
  if (canon.startsWith('parameters.')) return canon;
  if (canon.startsWith('directories.')) return canon;
  const map = {
    mode: 'mode',
    operations: 'operations',
    format: 'deliverable.format',
    structure: 'deliverable.structure',
    sources: 'sources.dirs',
    acceptance: 'acceptance',
    preset: 'preset',
    title: 'title',
    audience: 'audience',
    language: 'language',
    minChars: 'deliverable.minChars',
    depth: 'depth',
    granularity: 'granularity',
    citationPolicy: 'deliverable.citationPolicy',
  };
  return map[canon] ?? canon;
}

function fieldPathForCanonical(canon) {
  return canonFieldPath(canon);
}

/**
 * Canonicalize a model answer field name to the internal canonical name:
 * mode, operations, format, structure, sources, acceptance, preset, title,
 * audience, language, minChars, depth, granularity, citationPolicy,
 * parameters.<key>, directories.<k>, toc→structure.
 */
export function canonicalFieldName(field, presetDef = null) {
  const raw = String(field ?? '').trim();
  if (!raw) return null;
  const direct = {
    mode: 'mode',
    operations: 'operations',
    ops: 'operations',
    format: 'format',
    'deliverable.format': 'format',
    structure: 'structure',
    'deliverable.structure': 'structure',
    toc: 'structure',
    sources: 'sources',
    'sources.dirs': 'sources',
    acceptance: 'acceptance',
    preset: 'preset',
    workflow: 'preset',
    title: 'title',
    audience: 'audience',
    language: 'language',
    minChars: 'minChars',
    'min-chars': 'minChars',
    'deliverable.minChars': 'minChars',
    depth: 'depth',
    granularity: 'granularity',
    citationPolicy: 'citationPolicy',
    'deliverable.citationPolicy': 'citationPolicy',
    workDir: 'directories.work',
    deliverablesDir: 'directories.deliverables',
    evidenceDir: 'directories.evidence',
    'directories.work': 'directories.work',
    'directories.deliverables': 'directories.deliverables',
    'directories.evidence': 'directories.evidence',
  };
  if (direct[raw]) return direct[raw];
  if (raw.startsWith('parameters.')) {
    const key = raw.slice('parameters.'.length);
    if (presetDef?.parameters?.[key]) {
      const info = resolveSetKey(presetDef, key);
      if (info.field === 'deliverable.structure') return 'structure';
      if (info.field === 'deliverable.citationPolicy') return 'citationPolicy';
      if (info.field === 'depth') return 'depth';
      if (info.field === 'granularity') return 'granularity';
      if (info.field && info.field.startsWith('directories.')) return info.field;
      return `parameters.${key}`;
    }
    return null;
  }
  if (presetDef?.parameters?.[raw]) {
    const info = resolveSetKey(presetDef, raw);
    if (info.field === 'deliverable.structure') return 'structure';
    if (info.field === 'deliverable.citationPolicy') return 'citationPolicy';
    if (info.field === 'depth') return 'depth';
    if (info.field === 'granularity') return 'granularity';
    if (info.field && info.field.startsWith('directories.')) return info.field;
    return `parameters.${raw}`;
  }
  // generic parameters answer without preset definition
  if (/^[A-Za-z][A-Za-z0-9_.-]*$/.test(raw) && !presetDef) return `parameters.${raw}`;
  return null;
}

/* -------------------------------------------------------------------------- */
/* Authoritative-answer grounding helpers (non-source fields)                 */
/* -------------------------------------------------------------------------- */

function labelMatches(label, value) {
  if (!label) return false;
  if (typeof value === 'string') return label === value || label.toLowerCase() === value.toLowerCase();
  return label === String(value);
}

function literalPositive(text, value) {
  if (typeof value !== 'string' || value.length === 0) return false;
  const low = text.toLowerCase();
  const occ = findTermOccurrences(low, value) ?? [];
  const lit = occ.length > 0 ? occ : literalOccurrences(low, value.toLowerCase());
  return lit.some((o) => !negationAt(text, o.start, o.end).negated);
}

function uniqueIntegers(text) {
  const out = new Set();
  const re = /\d+/g;
  let m;
  while ((m = re.exec(text))) out.add(Number(m[0]));
  return [...out];
}

function scalarFromAnswer(text, value, termsByValue) {
  const d = deriveScalar(text, termsByValue);
  if (d.derived === value) return true;
  return literalPositive(text, value);
}

function opsFromAnswer(text, value) {
  const d = deriveOperations(text);
  if (d.derived.length > 0 && valuesEqual('operations', d.derived, value)) return true;
  return value.every((op) => literalPositive(text, op));
}

function itemsFromAnswer(text, items, labelsAll) {
  const list = items.map((v) => normalizeAuthorityText(typeof v === 'string' ? v : v?.text ?? '')).filter(Boolean);
  if (list.length === 0) return false;
  if (list.every((it) => labelsAll.includes(it))) return true;
  return list.every((it) => literalPositive(text, it));
}

function listAnswerSupported(text, value, values, termsByValue, labelsAll) {
  const list = (value ?? []).map(String);
  if (list.length === 0) return false;
  if (list.every((it) => labelsAll.includes(it))) return true;
  if (termsByValue) {
    const derived = [];
    for (const [v, terms] of Object.entries(termsByValue)) {
      if (terms.some((t) => {
        const occ = findTermOccurrences(text.toLowerCase(), t);
        return occ.some((o) => !negationAt(text, o.start, o.end).negated);
      })) derived.push(v);
    }
    if (derived.length > 0 && valuesEqual('operations', derived, list)) return true;
  }
  void values;
  return list.every((it) => literalPositive(text, it));
}

function answerSupportsSingle(canon, value, auth, labelsAll, presetDef) {
  const text = normalizeAuthorityText(auth.text ?? '');
  const label = auth.label ?? '';
  if (label && labelMatches(label, value)) return true;
  switch (canon) {
    case 'mode':
      return scalarFromAnswer(text, value, MODE_TERMS);
    case 'format':
      return scalarFromAnswer(text, value, FORMAT_TERMS);
    case 'operations':
      return opsFromAnswer(text, value);
    case 'structure':
    case 'acceptance':
      return itemsFromAnswer(text, value, labelsAll);
    case 'title':
    case 'audience':
    case 'language':
      if (typeof value !== 'string') return false;
      if (value === '') return false;
      return literalPositive(text, value) || text.toLowerCase().includes(value.toLowerCase());
    case 'minChars': {
      if (labelsAll.includes(String(value))) return true;
      const ints = uniqueIntegers(text);
      return ints.length === 1 && ints[0] === value;
    }
    case 'depth':
    case 'granularity':
    case 'citationPolicy':
      return scalarFromAnswer(text, value, { [value]: [value] });
    default:
      break;
  }
  if (canon.startsWith('directories.')) {
    return typeof value === 'string' && (literalPositive(text, value) || text.toLowerCase().includes(value.toLowerCase()));
  }
  if (canon.startsWith('parameters.')) {
    const key = canon.slice('parameters.'.length);
    const spec = presetDef?.parameters?.[key];
    if (!spec) return false;
    switch (spec.type) {
      case 'enum':
        return scalarFromAnswer(text, value, { [value]: [value] });
      case 'list': {
        const itemType = spec.itemType ?? 'string';
        const list = (value ?? []).map(String);
        if (itemType === 'enum') {
          const vocab = key === 'questionTypes' ? QUESTION_TYPE_TERMS : null;
          if (vocab) {
            const derived = [];
            for (const [v, terms] of Object.entries(vocab)) {
              if (terms.some((t) => {
                const occ = findTermOccurrences(text.toLowerCase(), t);
                return occ.some((o) => !negationAt(text, o.start, o.end).negated);
              })) derived.push(v);
            }
            if (derived.length > 0 && valuesEqual('operations', derived, list)) return true;
          }
          return list.every((it) => labelsAll.includes(it) || literalPositive(text, it));
        }
        return itemsFromAnswer(text, value, labelsAll);
      }
      case 'integer': {
        if (labelsAll.includes(String(value))) return true;
        const ints = uniqueIntegers(text);
        return ints.length === 1 && ints[0] === value;
      }
      case 'boolean': {
        const s = value ? 'true' : 'false';
        return labelsAll.includes(s) || literalPositive(text, s);
      }
      default:
        return typeof value === 'string' && (literalPositive(text, value) || text.toLowerCase().includes(value.toLowerCase()));
    }
  }
  return false;
}

/** Alias: spec §5.6.2 names the high-confidence rule function `assessCandidate`. */
export const assessCandidate = assessIntake;

/**
 * Pure preview for a parsed command invocation (no `--yes` semantics): runs
 * `assessIntake` with `yes:false`; never creates a run or writes files.
 */
export async function previewFromInvocation(workspace, defs, invocation, deps = {}) {
  return assessIntake(workspace, defs, { source: 'command', invocation, yes: false }, deps);
}

export default assessIntake;
