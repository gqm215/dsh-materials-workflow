/**
 * Requirement materialization, req-id allocation helpers, command-request /
 * idempotency records (spec §3.1, §4.3.1, §4.5, §5.6.4, §5.7).
 *
 * This module writes ONLY the requirement documents and intake bookkeeping
 * helpers; it does not create runs, does not implement the command handler and
 * does not start the runtime. All writes go through an injectable writer
 * (default `fsx.writeFileAtomic`) and never overwrite an existing
 * `requirements/<req-id>.json`.
 */

import { existsSync } from 'node:fs';
import path from 'node:path';

import {
  DEFAULT_DIRECTORIES,
  REQUIREMENTS_DIR,
  RUNS_DIR_NAME,
  INTAKE_DIR_NAME,
} from '../constants.js';
import { MaterialsError, errorPayload } from '../errors.js';
import {
  safeResolve,
  writeFileAtomic,
  writeJsonAtomic,
  readJson,
  pathExists,
  jsonText,
  hashText,
} from '../fsx.js';
import { allocateReqId, isReqIdTaken, formatAutoReqId, slugify } from '../ids.js';
import { nowIso } from '../time.js';
import { normalizeRequirement } from '../schema/requirement.js';
import { OPERATOR_IDS } from './fields.js';

const REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const REQ_ID_PATTERN = /^[a-z0-9][a-z0-9-]{2,47}$/;
const COMMAND_REQUEST_KIND = 'materials-workflow/command-request';
const START_REQUEST_KIND = 'materials-workflow/start-request';
const REQUEST_PATH_KEYS = Object.freeze(['requestId', 'commandRequestId', 'idempotencyKey', 'commandId']);

/* ========================================================================== */
/* Canonical JSON / hashing                                                   */
/* ========================================================================== */

/** Deterministic JSON: object keys sorted recursively, `undefined` omitted. */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value === undefined ? null : value);
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? 'null' : canonicalJson(v))).join(',')}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

function sha256Hex(text) {
  return hashText(String(text));
}

/* ========================================================================== */
/* Command request ids / records (§5.6.4, §5.7)                               */
/* ========================================================================== */

/**
 * Canonical `flags` object for requestId hashing and the request file.
 * Includes the effective preset positional (`presetRef` for `/materials`),
 * explicit semantic flags, typed `--set` values (when non-empty) and `yes`.
 */
export function commandFlagsForRequest(parsed = {}) {
  const flags = {};
  const src = parsed.flags ?? {};
  if (parsed.command === 'materials' && parsed.presetRef !== null && parsed.presetRef !== undefined) {
    flags.presetRef = parsed.presetRef;
  }
  for (const key of ['mode', 'operations', 'format', 'structure', 'sources', 'acceptance', 'audience', 'language', 'minChars']) {
    if (src[key] !== undefined) flags[key] = src[key];
  }
  if (parsed.set && Object.keys(parsed.set).length > 0) flags.set = parsed.set;
  flags.yes = parsed.yes === true;
  return flags;
}

/**
 * Stable command request id:
 *   sha256(ownerSessionId | command | canonical(flags) | nlPrompt ?? '')
 * truncated to the first 32 hex chars (§5.6.4). `--request-id` may override.
 */
export function computeCommandRequestId({ ownerSessionId, command, flags, nlPrompt = null, requestId } = {}) {
  if (typeof requestId === 'string' && requestId.length > 0) {
    if (!REQUEST_ID_PATTERN.test(requestId)) {
      throw new MaterialsError('INVALID_ARGUMENT', { message: `requestId 非法：${JSON.stringify(requestId)}（须匹配 ${REQUEST_ID_PATTERN}）` });
    }
    return requestId;
  }
  const material = `${ownerSessionId ?? ''}|${command ?? ''}|${canonicalJson(flags ?? {})}|${nlPrompt ?? ''}`;
  return sha256Hex(material).slice(0, 32);
}

/**
 * Build the `.intake/<requestId>.json` record (§5.7). Deterministic with an
 * injected clock. `parsed` is the output of `parseCommandLine`.
 */
export function buildCommandRequestRecord(parsed, meta = {}) {
  const flags = commandFlagsForRequest(parsed);
  const requestId = computeCommandRequestId({
    ownerSessionId: meta.ownerSessionId ?? meta.agentSessionId ?? null,
    command: parsed.command ?? 'materials',
    flags,
    nlPrompt: parsed.nl ?? null,
    requestId: meta.requestId ?? meta.overrideRequestId,
  });
  const receivedAt = meta.receivedAt ?? nowIso(meta.clock);
  const record = {
    schemaVersion: 2,
    kind: COMMAND_REQUEST_KIND,
    requestId,
    commandRequestId: requestId,
    idempotencyKey: requestId,
    command: parsed.command ?? 'materials',
    commandId: meta.commandId ?? null,
    preset: parsed.preset ?? null,
    workflow: parsed.workflow ?? null,
    flags,
    yes: parsed.yes === true,
    nlPrompt: parsed.nl ?? null,
    nlOffset: parsed.nlOffset ?? null,
    receivedAt,
    agentSessionId: meta.ownerSessionId ?? meta.agentSessionId ?? null,
    workspace: meta.workspace ? path.resolve(meta.workspace) : null,
    status: 'pending',
    runId: null,
    wake: { attemptedAt: null, ok: null, error: null },
    set: parsed.set ?? {},
    // Convenience mirrors used by the engine; flags/nlPrompt remain authoritative.
    resolved: {
      preset: parsed.preset ?? null,
      workflow: parsed.workflow ?? null,
      presetRef: parsed.presetRef ?? null,
      fields: parsed.fields ?? {},
      provenance: parsed.provenance ?? {},
      id: parsed.id ?? null,
    },
    ...(meta.extra && typeof meta.extra === 'object' ? meta.extra : {}),
  };
  return record;
}

/**
 * Reconstruct a parsed-invocation-like object from a request record.
 * The request file is authoritative (`flags`/`--yes`/`nlPrompt`), never the
 * model's candidate.
 */
export function invocationFromRequest(request = {}) {
  const req = request && typeof request === 'object' ? request : {};
  const flagsIn = req.flags && typeof req.flags === 'object' ? { ...req.flags } : {};
  const nestedSet = flagsIn.set && typeof flagsIn.set === 'object' ? flagsIn.set : {};
  delete flagsIn.set;
  const presetRef = flagsIn.presetRef ?? req.presetRef ?? req.resolved?.presetRef ?? null;
  delete flagsIn.presetRef;
  const set = req.set && typeof req.set === 'object' && Object.keys(req.set).length > 0 ? { ...nestedSet, ...req.set } : { ...nestedSet };
  const yes = req.yes === true || flagsIn.yes === true;
  delete flagsIn.yes;
  return {
    ok: true,
    command: req.command ?? 'materials',
    commandKind: (req.command ?? 'materials') === 'materials' ? 'materials' : 'command',
    resolvedVia: req.resolvedVia ?? null,
    preset: req.preset ?? req.resolved?.preset ?? null,
    workflow: req.workflow ?? req.resolved?.workflow ?? null,
    presetRef: req.command === 'materials' || presetRef ? presetRef : null,
    isMaterials: (req.command ?? 'materials') === 'materials',
    flags: flagsIn,
    set,
    fields: req.resolved?.fields ?? {},
    provenance: req.resolved?.provenance ?? {},
    id: req.resolved?.id ?? set.reqId ?? req.reqId ?? null,
    templateName: null,
    yes,
    help: false,
    nl: req.nlPrompt !== undefined ? req.nlPrompt : req.nl !== undefined ? req.nl : null,
    nlOffset: req.nlOffset === undefined ? null : req.nlOffset,
    requestId: req.requestId ?? null,
  };
}

/**
 * Pure-natural-language idempotency key (§5.6.4):
 *   sha256(ownerSessionId | authoritativeUtterance |
 *          canonical(candidate + answers + answersAuthority) | workflow/preset)
 * Model-declared `userUtterance` is NOT part of the key (caller passes Host
 * authority text only).
 */
export function computeNlIdempotencyKey({
  ownerSessionId,
  authoritativeUtterance,
  candidate,
  answers,
  answersAuthority,
  preset,
  workflow,
} = {}) {
  const payload = canonicalJson({
    candidate: candidate ?? {},
    answers: answers ?? [],
    answersAuthority: answersAuthority ?? [],
  });
  const material = `${ownerSessionId ?? ''}|${authoritativeUtterance ?? ''}|${payload}|${workflow ?? ''}/${preset ?? ''}`;
  const key = sha256Hex(material);
  const candidateHash = sha256Hex(canonicalJson({ candidate: candidate ?? {}, answers: answers ?? [] }));
  return { key, keyHash: key, candidateHash };
}

/* ========================================================================== */
/* Requirement document assembly                                              */
/* ========================================================================== */

function pickPaths(fields, prefix) {
  const out = {};
  for (const [k, v] of Object.entries(fields)) {
    if (k.startsWith(prefix)) out[k.slice(prefix.length)] = v;
  }
  return out;
}

/**
 * Assemble a raw requirement document from flat intake fields + provenance
 * and validate/normalize it strictly (§3.2). Throws MaterialsError on any
 * schema/provenance error.
 */
export function buildRequirementDocument({
  id,
  fields = {},
  provenance = {},
  assumptions = [],
  presetId,
  workflowId,
  presetDef = null,
  workflowDef = null,
  clock,
  createdAt,
  updatedAt,
  revision = 1,
  templateOverride,
  promptFields = {},
} = {}) {
  const f = fields;
  const deliverable = {
    format: f['deliverable.format'],
    file: f['deliverable.file'],
    structure: f['deliverable.structure'],
    structureSource: f['deliverable.structureSource'],
  };
  for (const key of ['minChars', 'minBytes', 'citationPolicy']) {
    if (f[`deliverable.${key}`] !== undefined) deliverable[key] = f[`deliverable.${key}`];
  }
  const sources = { dirs: f['sources.dirs'] };
  if (presetDef?.defaults?.sources?.include !== undefined) sources.include = [...presetDef.defaults.sources.include];
  if (presetDef?.defaults?.sources?.exclude !== undefined) sources.exclude = [...presetDef.defaults.sources.exclude];
  const parameters = {};
  for (const [k, v] of Object.entries(f)) {
    if (k.startsWith('parameters.')) parameters[k.slice('parameters.'.length)] = v;
  }
  const dirs = {
    work: f['directories.work'],
    deliverables: f['directories.deliverables'],
    evidence: f['directories.evidence'],
  };
  const createdAtIso = createdAt ?? nowIso(clock);
  const updatedAtIso = updatedAt ?? createdAtIso;
  const raw = {
    schemaVersion: 2,
    kind: 'materials-workflow/requirement',
    id,
    title: f.title,
    workflow: workflowId,
    preset: presetId,
    mode: f.mode,
    operations: f.operations,
    sources,
    deliverable,
    acceptance: f.acceptance,
    audience: f.audience,
    language: f.language,
    depth: f.depth,
    granularity: f.granularity,
    parameters,
  };
  if (f.authority !== undefined) raw.authority = f.authority;
  raw.directories = dirs;
  raw.budget = f.budget;
  if (f['template.name'] !== undefined) {
    raw.template = { name: f['template.name'] };
    if (templateOverride !== undefined) raw.template.override = templateOverride;
  }
  if (f.rules !== undefined) raw.rules = f.rules;
  for (const k of ['promptSha256', 'promptParameterizedSha256', 'promptSource', 'promptVersion', 'promptParameterization']) {
    if (promptFields[k] !== undefined) raw[k] = promptFields[k];
  }
  const prov = {};
  for (const [k, v] of Object.entries(provenance)) {
    if (v !== undefined && v !== null) prov[k] = v;
  }
  raw.provenance = prov;
  raw.assumptions = (assumptions ?? []).map((a, i) => (typeof a === 'string' ? { id: `H${i + 1}`, text: a } : { id: a.id ?? `H${i + 1}`, text: a.text }));
  raw.createdAt = createdAtIso;
  raw.updatedAt = updatedAtIso;
  raw.revision = revision;
  return normalizeRequirement(raw, {
    mode: 'write',
    presetDef,
    workflowDef,
    requireProvenance: 'all',
  });
}

/* ========================================================================== */
/* req-id allocation (workspace occupancy)                                    */
/* ========================================================================== */

function occupancyOptions({ workspace, workDir, deliverablesDir, evidenceDir }) {
  return {
    workspace,
    workDir: workDir ?? '_dsh',
    deliverablesDir: deliverablesDir ?? 'deliverables/<req-id>',
    evidenceDir: evidenceDir ?? 'evidence/<req-id>',
  };
}

/**
 * Allocate or verify a req-id for a start (§3.1, §5.6.4).
 * Explicit ids are never suffixed (`REQ_ID_TAKEN`); automatic allocation
 * retries up to 16 times across runs/requirements/deliverables/evidence.
 */
export async function allocateStartReqId({
  workspace,
  presetId,
  workflowId,
  explicitId = null,
  clock,
  random = Math.random,
  isTaken: isTakenInjected,
  workDir = '_dsh',
  deliverablesDir = 'deliverables/<req-id>',
  evidenceDir = 'evidence/<req-id>',
} = {}) {
  if (!workspace) throw new MaterialsError('INVALID_ARGUMENT', { message: 'allocateStartReqId 需要 workspace' });
  const ws = path.resolve(workspace);
  const expand = (tpl, id) => String(tpl ?? '').replace(/<req-id>/g, id);
  const taken =
    typeof isTakenInjected === 'function'
      ? isTakenInjected
      : async (id) =>
          isReqIdTaken(id, occupancyOptions({ workspace: ws, workDir: expand(workDir, id), deliverablesDir: expand(deliverablesDir, id), evidenceDir: expand(evidenceDir, id) }));
  if (explicitId !== null && explicitId !== undefined && explicitId !== '') {
    if (typeof explicitId !== 'string' || !REQ_ID_PATTERN.test(explicitId)) {
      throw new MaterialsError('INVALID_ARGUMENT', { message: `reqId 格式非法：${JSON.stringify(explicitId)}（须匹配 ^[a-z0-9][a-z0-9-]{2,47}$）` });
    }
    if (await taken(explicitId)) {
      throw new MaterialsError('REQ_ID_TAKEN', {
        message: `req-id 已被占用：${explicitId}（用户指定的 reqId 不自动加后缀）`,
        hint: '换一个 reqId，或省略 --set reqId 让引擎自动分配；继续旧运行请用 materials_status/materials_resume',
        details: { reqId: explicitId },
      });
    }
    return { reqId: explicitId, explicit: true };
  }
  const slug = slugify(presetId ?? workflowId ?? 'run');
  const reqId = await allocateReqId({ slug, clock, random, isTaken: taken });
  return { reqId, explicit: false };
}

/* ========================================================================== */
/* Writing requirement + snapshot (§4.5)                                      */
/* ========================================================================== */

function resolveWriter(writer) {
  if (!writer) {
    return {
      writeFile: (file, text) => writeFileAtomic(file, text),
      writeJson: (file, value, options) => writeJsonAtomic(file, value, options),
    };
  }
  if (typeof writer === 'function') {
    return { writeFile: (file, text) => writer(file, text), writeJson: (file, value) => writer(file, jsonText(value)) };
  }
  return {
    writeFile: writer.writeFile ?? writer.writeText ?? ((file, text) => writeFileAtomic(file, text)),
    writeJson: writer.writeJson ?? ((file, value) => writer.writeFile(file, jsonText(value))),
  };
}

function defaultExists() {
  return pathExists;
}

/**
 * Write `requirements/<req-id>.json` and the run snapshot
 * (`<work>/runs/<run-id>/.workflow/requirement.json`, byte-identical).
 * Refuses to overwrite an existing requirement file (REQ_ID_TAKEN).
 *
 * @param {object} args
 * @param {string} args.workspace
 * @param {object} args.requirement effective requirement (normalized or raw)
 * @param {string} [args.snapshotPath] override snapshot file path
 * @param {object|Function} [args.writer] injectable writer (`{writeFile}`/`{writeJson}`/fn)
 * @param {Function} [args.exists] injectable exists predicate
 * @param {boolean} [args.checkExisting=true]
 */
export async function materializeRequirement({ workspace, requirement, snapshotPath, writer, exists, checkExisting = true, presetDef = null, workflowDef = null } = {}) {
  if (!workspace) throw new MaterialsError('INVALID_ARGUMENT', { message: 'materializeRequirement 需要 workspace' });
  const req = normalizeRequirement(requirement, { mode: 'write', presetDef, workflowDef, requireProvenance: 'all' });
  const ws = path.resolve(workspace);
  const reqFile = safeResolve(ws, `${REQUIREMENTS_DIR}/${req.id}.json`);
  const relSnapshot = `${req.directories.work}/${RUNS_DIR_NAME}/${req.id}/.workflow/requirement.json`;
  const snapFile = snapshotPath ? path.resolve(snapshotPath) : safeResolve(ws, relSnapshot);
  const text = jsonText(req);
  const sha256 = sha256Hex(text);
  const bytes = Buffer.byteLength(text, 'utf8');
  const existsFn = exists ?? defaultExists();
  if (checkExisting && (await existsFn(reqFile))) {
    throw new MaterialsError('REQ_ID_TAKEN', {
      message: `需求单已存在，不覆盖：requirements/${req.id}.json（已有需求单永不覆盖；同需求重跑请使用新 req-id）`,
      hint: '换新 reqId 或省略 --set reqId 自动分配；旧运行请用 materials_status',
      details: { reqId: req.id, requirementFile: reqFile },
    });
  }
  const w = resolveWriter(writer);
  await w.writeFile(reqFile, text);
  await w.writeFile(snapFile, text);
  return {
    id: req.id,
    requirement: req,
    requirementFile: reqFile,
    requirementPath: reqFile,
    snapshotFile: snapFile,
    snapshotPath: snapFile,
    sha256,
    requirementSha256: sha256,
    snapshotSha256: sha256,
    bytes,
    byteIdentical: true,
  };
}

/* ========================================================================== */
/* Start-request archive (`.workflow/request.json`) and intake bookkeeping     */
/* ========================================================================== */

/**
 * Build the raw start-request archive kept at `runs/<id>/.workflow/request.json`
 * (original utterance, flags, candidate, provenance, authoritative answers,
 * engine decision and source evidence).
 */
export function buildRequestRecord({ assessment, input = {}, ownerSessionId = null, clock } = {}) {
  if (!assessment || typeof assessment !== 'object') throw new MaterialsError('INVALID_ARGUMENT', { message: 'buildRequestRecord 需要 assessment' });
  const authority = input.authority && typeof input.authority === 'object' ? input.authority : {};
  const reqObj = input.request ?? input.commandRequest ?? null;
  const authoritativeUtterance =
    authority.utterance ?? input.utterance ?? reqObj?.nlPrompt ?? assessment.authoritativeUtterance ?? null;
  const record = {
    schemaVersion: 2,
    kind: START_REQUEST_KIND,
    requestId: assessment.idempotencyKey ?? assessment.commandRequestId ?? null,
    commandRequestId: assessment.commandRequestId ?? null,
    runId: assessment.id ?? assessment.runId ?? null,
    source: assessment.source ?? null,
    sourceKind: assessment.source === 'command' ? 'command' : 'nl',
    preset: assessment.preset ?? null,
    workflow: assessment.workflow ?? null,
    status: assessment.status ?? null,
    decision: assessment.decision ?? assessment.status ?? null,
    yes: assessment.yes ?? null,
    authority: {
      kind: assessment.authority ?? null,
      utterance: authoritativeUtterance,
      answers: Array.isArray(authority.answers) ? authority.answers : [],
      source: authority.source ?? null,
    },
    // Model-visible inputs, recorded verbatim for audit/replay.
    candidate: input.candidate ?? null,
    provenance: input.provenance ?? null,
    answers: Array.isArray(input.answers) ? input.answers : [],
    commandRequest: input.request ?? null,
    commandRequestId: input.commandRequestId ?? assessment.commandRequestId ?? null,
    modelDeclared: assessment.modelDeclared ?? {},
    // Engine-computed evidence.
    fields: assessment.fields ?? {},
    fieldSources: assessment.provenance ?? {},
    assumptions: assessment.assumptions ?? [],
    pendingQuestions: assessment.pendingQuestions ?? [],
    warnings: assessment.warnings ?? [],
    blockers: assessment.blockers ?? [],
    candidateHash: assessment.candidateHash ?? null,
    idempotencyKey: assessment.idempotencyKey ?? null,
    ownerSessionId: ownerSessionId ?? input.ownerSessionId ?? null,
    startedAt: nowIso(clock),
  };
  return record;
}

async function writeJsonFile(w, file, value) {
  if (w.writeJson) return w.writeJson(file, value);
  return w.writeFile(file, jsonText(value));
}

/**
 * Write the start request archive to `runs/<run-id>/.workflow/request.json`.
 * Idempotent-safe: caller holds the run/start lock in the runtime.
 */
export async function writeStartRequestRecord({ workspace, requirement, record, writer, workDir } = {}) {
  if (!workspace) throw new MaterialsError('INVALID_ARGUMENT', { message: 'writeStartRequestRecord 需要 workspace' });
  const ws = path.resolve(workspace);
  const runId = requirement?.id ?? record?.runId;
  if (!runId) throw new MaterialsError('INVALID_ARGUMENT', { message: 'writeStartRequestRecord 需要 runId' });
  const work = workDir ?? requirement?.directories?.work ?? '_dsh';
  const file = safeResolve(ws, `${work}/${RUNS_DIR_NAME}/${runId}/.workflow/request.json`);
  const w = resolveWriter(writer);
  await writeJsonFile(w, file, record);
  return { file, requestFile: file, runId };
}

function intakeDir(workspace, workDir = '_dsh') {
  return path.join(path.resolve(workspace), workDir, INTAKE_DIR_NAME);
}

function validateRequestIdForPath(requestId) {
  if (typeof requestId !== 'string' || !REQUEST_ID_PATTERN.test(requestId)) {
    throw new MaterialsError('INVALID_ARGUMENT', { message: `requestId 非法：${JSON.stringify(requestId)}` });
  }
}

/** Read `.intake/<requestId>.json` (returns null when absent). */
export async function readCommandRequestFile({ workspace, workDir = '_dsh', requestId } = {}) {
  if (!workspace) throw new MaterialsError('INVALID_ARGUMENT', { message: 'readCommandRequestFile 需要 workspace' });
  validateRequestIdForPath(requestId);
  const file = path.join(intakeDir(workspace, workDir), `${requestId}.json`);
  try {
    return await readJson(file, { allowMissing: true });
  } catch {
    return null;
  }
}

/**
 * Update `.intake/<requestId>.json` (status/runId/wake/…) after start or wake.
 * Merges the patch into the existing record; throws COMMAND_REQUEST_NOT_FOUND
 * when the request file is missing (never falls back to model text).
 */
export async function updateCommandRequestFile({ workspace, workDir = '_dsh', requestId, patch = {}, writer, clock, create = false } = {}) {
  if (!workspace) throw new MaterialsError('INVALID_ARGUMENT', { message: 'updateCommandRequestFile 需要 workspace' });
  validateRequestIdForPath(requestId);
  const file = path.join(intakeDir(workspace, workDir), `${requestId}.json`);
  const existing = await readCommandRequestFile({ workspace, workDir, requestId });
  if (!existing && !create) {
    throw new MaterialsError('COMMAND_REQUEST_NOT_FOUND', {
      message: `找不到命令请求：${JSON.stringify(requestId)}（${file} 不存在）`,
      hint: '请重新发送原斜杠命令生成请求文件',
      details: { commandRequestId: requestId, file },
    });
  }
  const next = {
    ...(existing ?? { schemaVersion: 2, kind: COMMAND_REQUEST_KIND, requestId, commandRequestId: requestId }),
    ...patch,
    updatedAt: nowIso(clock),
  };
  const w = resolveWriter(writer);
  await writeJsonFile(w, file, next);
  return { file, request: next };
}

/** Write `.intake/idempotency/<keyHash>.json` (§5.6.4). */
export async function recordNlIdempotency({
  workspace,
  workDir = '_dsh',
  key,
  keyHash,
  candidateHash,
  runId,
  preset = null,
  workflow = null,
  clock,
  writer,
} = {}) {
  if (!workspace) throw new MaterialsError('INVALID_ARGUMENT', { message: 'recordNlIdempotency 需要 workspace' });
  const hash = keyHash ?? key;
  if (typeof hash !== 'string' || !/^[0-9a-f]{32,64}$/.test(hash)) {
    throw new MaterialsError('INVALID_ARGUMENT', { message: `幂等键哈希非法：${JSON.stringify(hash)}` });
  }
  const dir = path.join(intakeDir(workspace, workDir), 'idempotency');
  const file = path.join(dir, `${hash}.json`);
  let existing = null;
  try {
    existing = await readJson(file, { allowMissing: true });
  } catch {
    existing = null;
  }
  if (existing) {
    if (existing.candidateHash !== candidateHash) {
      throw new MaterialsError('IDEMPOTENCY_KEY_REUSED', {
        message: `同一幂等键被用于不同请求：${hash}`,
        hint: '同一幂等键只能对应同一候选；请改变请求内容生成新键，重试原请求请保持参数一致',
        details: { keyHash: hash, existingRunId: existing.runId ?? null, existingCandidateHash: existing.candidateHash ?? null, candidateHash },
      });
    }
    return { file, record: existing, replayed: true };
  }
  const record = {
    schemaVersion: 2,
    kind: 'materials-workflow/nl-idempotency',
    key: key ?? hash,
    keyHash: hash,
    runId: runId ?? null,
    candidateHash: candidateHash ?? null,
    preset,
    workflow,
    at: nowIso(clock),
  };
  const w = resolveWriter(writer);
  await writeJsonFile(w, file, record);
  return { file, record, replayed: false };
}

/**
 * Look up a pure-NL idempotency key. Same key + same candidateHash → replay
 * (`replayed:true`, existing runId); same key + different candidateHash →
 * throws IDEMPOTENCY_KEY_REUSED; absent → `{found:false}`.
 */
export async function lookupNlIdempotency({ workspace, workDir = '_dsh', keyHash, candidateHash } = {}) {
  if (!workspace) throw new MaterialsError('INVALID_ARGUMENT', { message: 'lookupNlIdempotency 需要 workspace' });
  if (typeof keyHash !== 'string' || !/^[0-9a-f]{32,64}$/.test(keyHash)) {
    throw new MaterialsError('INVALID_ARGUMENT', { message: `幂等键哈希非法：${JSON.stringify(keyHash)}` });
  }
  const file = path.join(intakeDir(workspace, workDir), 'idempotency', `${keyHash}.json`);
  let existing = null;
  try {
    existing = await readJson(file, { allowMissing: true });
  } catch {
    existing = null;
  }
  if (!existing) return { found: false, file };
  if (candidateHash !== undefined && existing.candidateHash !== candidateHash) {
    throw new MaterialsError('IDEMPOTENCY_KEY_REUSED', {
      message: `同一幂等键被用于不同请求：${keyHash}`,
      hint: '同一幂等键只能对应同一候选；请改变请求内容生成新键，重试原请求请保持参数一致',
      details: { keyHash, existingRunId: existing.runId ?? null, existingCandidateHash: existing.candidateHash ?? null, candidateHash },
    });
  }
  return { found: true, file, record: existing, runId: existing.runId ?? null, replayed: true };
}

/**
 * Convenience: write the requirement + snapshot, archive the start request and
 * record command-request / idempotency bookkeeping for a `started` assessment.
 * Does NOT create run state or acquire locks (the runtime owns those).
 */
export async function materializeStartArtifacts({
  workspace,
  assessment,
  input = {},
  ownerSessionId = null,
  clock,
  workDir = '_dsh',
  writer,
  snapshotPath,
  requestRecord,
  presetDef = null,
  workflowDef = null,
} = {}) {
  if (!workspace) throw new MaterialsError('INVALID_ARGUMENT', { message: 'materializeStartArtifacts 需要 workspace' });
  if (!assessment || assessment.status !== 'started' || !assessment.requirement) {
    throw new MaterialsError('INVALID_ARGUMENT', { message: `materializeStartArtifacts 需要 status=started 且包含 requirement 的 assessment（实际：${assessment?.status ?? 'undefined'}）` });
  }
  const reqId = assessment.requirement.id;
  const materialized = await materializeRequirement({
    workspace,
    requirement: assessment.requirement,
    snapshotPath,
    writer,
    presetDef,
    workflowDef,
  });
  const record = requestRecord ?? buildRequestRecord({ assessment, input, ownerSessionId, clock });
  const requestWritten = await writeStartRequestRecord({
    workspace,
    requirement: assessment.requirement,
    record,
    writer,
    workDir: assessment.requirement.directories?.work ?? workDir,
  });
  const out = {
    ...materialized,
    requestFile: requestWritten.file,
    requestRecord: record,
    idempotencyFile: null,
    commandRequestFile: null,
  };
  if (assessment.source === 'command') {
    const crid = assessment.commandRequestId ?? assessment.idempotencyKey;
    if (crid) {
      const upd = await updateCommandRequestFile({
        workspace,
        workDir,
        requestId: crid,
        patch: { status: 'started', runId: reqId, startedAt: nowIso(clock) },
        writer,
        clock,
      }).catch((err) => {
        // A missing command request file is not fatal for materialization when
        // the runtime supplied the request inline; surface it for diagnostics.
        if (err instanceof MaterialsError && err.code === 'COMMAND_REQUEST_NOT_FOUND') return { file: null, missing: true };
        throw err;
      });
      out.commandRequestFile = upd.file ?? null;
    }
  } else if (assessment.keyHash) {
    const idem = await recordNlIdempotency({
      workspace,
      workDir,
      key: assessment.idempotencyKey,
      keyHash: assessment.keyHash,
      candidateHash: assessment.candidateHash,
      runId: reqId,
      preset: assessment.preset,
      workflow: assessment.workflow,
      clock,
      writer,
    });
    out.idempotencyFile = idem.file;
    out.replayed = idem.replayed === true;
  }
  return out;
}

/* Re-exports for convenience. */
export { formatAutoReqId, allocateReqId, isReqIdTaken, slugify, DEFAULT_DIRECTORIES };

export default materializeRequirement;
