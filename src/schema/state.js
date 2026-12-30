/**
 * Run state schema v2 (spec §3.6, §6.1.4).
 *
 * Hand-written validator (no third-party schema library). The state document
 * is the control-plane source of truth:
 *   `_dsh/runs/<run-id>/.workflow/state.json` (`kind: materials-workflow/run`).
 *
 * Reading is forward-compatible (unknown fields are ignored); writing is
 * strict (`validateState(state, {mode:'write'})`).
 *
 * v1 compatibility: v1 state (`schemaVersion:1`) is never interpreted with
 * v2 semantics. Callers detect it with `isV1State()` and use the read-only
 * legacy view; migration is a separate command (PR-10).
 */

import { REQ_ID_PATTERN, STAGE_ID_PATTERN } from '../constants.js';

export const RUN_STATE_KIND = 'materials-workflow/run';
export const RUN_STATE_SCHEMA_VERSION = 2;
export const RUN_STATUSES = Object.freeze(['active', 'completed', 'cancelled']);
export const STAGE_STATUSES = Object.freeze(['pending', 'current', 'done']);
export const STAGE_OUTCOMES = Object.freeze(['passed', 'failed', 'rejected']);
export const CONFIRMATION_STATUSES = Object.freeze(['pending', 'confirmed', 'invalidated', 'waived']);
export const CONFIRM_KEYS = Object.freeze(['requirement', 'plan', 'final']);
export const APPROVAL_DECISIONS = Object.freeze(['approve', 'reject']);
export const APPROVAL_GATES = Object.freeze(['requirement', 'plan', 'final', 'custom', 'change']);
export const APPROVAL_DECIDED_BY = Object.freeze(['human', 'policy']);
export const APPROVAL_VIAS = Object.freeze(['userQuestions', 'policy', 'test-double']);
export const STAGE_KINDS = Object.freeze([
  'builtin-intake',
  'work',
  'render',
  'verify',
  'approval',
  'builtin-publish',
]);
export const HUMAN_APPROVAL_VALUES = Object.freeze(['approved', 'waived', 'none']);

const HEX64 = /^[0-9a-f]{64}$/;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const APPROVAL_ID = /^APR-\d{4,}$/;

const TOP_LEVEL_KEYS = Object.freeze([
  'schemaVersion',
  'kind',
  'runId',
  'requirementId',
  'workflow',
  'preset',
  'hashes',
  'status',
  'revision',
  'createdAt',
  'updatedAt',
  'completedAt',
  'currentStageIndex',
  'stages',
  'deliverable',
  'approvalRecords',
  'confirmations',
  'reconfirm',
  'changeRecords',
  'ownerSessionId',
  'ownershipHistory',
  'actors',
  'budget',
  'outcome',
  'dataRevisions',
  'startRequest',
  'migratedFrom',
]);

const TOP_LEVEL_REQUIRED = TOP_LEVEL_KEYS;

const HASH_KEYS = Object.freeze([
  'definition',
  'preset',
  'rubric',
  'requirement',
  'manifest',
  'request',
  'templatesSnapshot',
]);

const STAGE_KEYS = Object.freeze([
  'id',
  'kind',
  'title',
  'status',
  'attempts',
  'startedAt',
  'completedAt',
  'artifacts',
  'lastChecks',
  'lastSummary',
  'lastOutcome',
]);

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isStr = (v) => typeof v === 'string' && v.length > 0;
const isInt = (v) => Number.isInteger(v);
const isHex = (v) => typeof v === 'string' && HEX64.test(v);
const isIso = (v) => typeof v === 'string' && ISO_UTC.test(v);
const isStrArray = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');

/**
 * True when `value` looks like a v1 run state. v1 documents are read-only and
 * must not be validated with v2 rules (spec §4.9.1).
 */
export function isV1State(value) {
  if (!isObj(value)) return false;
  if (value.schemaVersion === 1) return true;
  // Some early v1 drafts used a `version: 1` marker without schemaVersion.
  return value.schemaVersion === undefined && value.version === 1;
}

/** Stage record defaults for a freshly created run state. */
export function buildStageRecord(stageDef, { status = 'pending', now = null, attempts = 0 } = {}) {
  if (!isObj(stageDef) || !isStr(stageDef.id) || !STAGE_KINDS.includes(stageDef.kind)) {
    throw new TypeError('buildStageRecord 需要带合法 id/kind 的阶段定义');
  }
  return {
    id: stageDef.id,
    kind: stageDef.kind,
    title: typeof stageDef.title === 'string' ? stageDef.title : stageDef.id,
    status,
    attempts,
    startedAt: status === 'pending' ? null : now,
    completedAt: null,
    artifacts: [],
    lastChecks: [],
    lastSummary: null,
    lastOutcome: null,
  };
}

/** Default confirmation block. */
export function defaultConfirmations() {
  return {
    requirement: { status: 'pending' },
    plan: { status: 'pending' },
    final: { status: 'pending' },
  };
}

/**
 * Create the initial v2 state (revision 1) that `start` commits into staging.
 * `stages` must be the full effective stage plan from the workflow definition.
 */
export function createInitialState({
  runId,
  requirementId,
  workflow,
  preset,
  hashes,
  stages,
  ownerSessionId,
  startRequest,
  budget,
  now,
  createdAt,
}) {
  if (!isStr(runId) || !REQ_ID_PATTERN.test(runId)) {
    throw new TypeError(`createInitialState 需要合法 runId：${String(runId)}`);
  }
  if (!Array.isArray(stages) || stages.length < 2) {
    throw new TypeError('createInitialState 需要至少 2 个阶段（intake + 后续阶段）');
  }
  if (!isStr(ownerSessionId)) throw new TypeError('createInitialState 需要 ownerSessionId');
  const at = now ?? createdAt;
  if (!isIso(at)) throw new TypeError('createInitialState 需要 ISO UTC 时间（now/createdAt）');
  if (!isObj(workflow) || !isStr(workflow.id)) throw new TypeError('createInitialState 需要 workflow {id,version,sha256}');
  if (!isObj(preset) || !isStr(preset.id)) throw new TypeError('createInitialState 需要 preset {id,version,sha256}');
  if (!isObj(hashes)) throw new TypeError('createInitialState 需要 hashes');

  const stageRecords = stages.map((def, index) => {
    if (index === 0) {
      // intake is performed synchronously by start; it is done at revision 1.
      return { ...buildStageRecord(def, { status: 'done', now: at, attempts: 1 }), completedAt: at, lastOutcome: 'passed' };
    }
    if (index === 1) return buildStageRecord(def, { status: 'current', now: at, attempts: 0 });
    return buildStageRecord(def, { status: 'pending', now: at, attempts: 0 });
  });

  return {
    schemaVersion: RUN_STATE_SCHEMA_VERSION,
    kind: RUN_STATE_KIND,
    runId,
    requirementId: requirementId ?? runId,
    workflow: { id: workflow.id, version: workflow.version ?? '0.0.0', sha256: workflow.sha256 ?? null },
    preset: { id: preset.id, version: preset.version ?? '0.0.0', sha256: preset.sha256 ?? null },
    hashes: Object.fromEntries(HASH_KEYS.map((key) => [key, hashes[key] ?? null])),
    status: 'active',
    revision: 1,
    createdAt: at,
    updatedAt: at,
    completedAt: null,
    currentStageIndex: 1,
    stages: stageRecords,
    deliverable: null,
    approvalRecords: [],
    confirmations: defaultConfirmations(),
    reconfirm: null,
    changeRecords: [],
    ownerSessionId,
    ownershipHistory: [{ sessionId: ownerSessionId, at, via: 'start' }],
    actors: { producerSessionIds: [ownerSessionId], verifierSessionIds: [] },
    budget: {
      maxWallMs: isInt(budget?.maxWallMs) ? budget.maxWallMs : 7_200_000,
      maxSubagents: isInt(budget?.maxSubagents) ? budget.maxSubagents : 6,
      startedAt: budget?.startedAt ?? at,
      softExceeded: Boolean(budget?.softExceeded),
    },
    outcome: null,
    dataRevisions: { coverage: 0, board: 0, evidence: 0 },
    startRequest: {
      idempotencyKey: startRequest?.idempotencyKey ?? null,
      source: startRequest?.source ?? 'tool',
      ...(startRequest?.commandRequestId ? { commandRequestId: startRequest.commandRequestId } : {}),
      requestFile: startRequest?.requestFile ?? '.workflow/request.json',
    },
    migratedFrom: null,
  };
}

/* -------------------------------------------------------------------------- */
/* Validation                                                                 */
/* -------------------------------------------------------------------------- */

function validateArtifacts(list, field, errors) {
  if (!Array.isArray(list)) {
    errors.push({ path: field, message: 'artifacts 必须是数组' });
    return;
  }
  list.forEach((a, i) => {
    const f = `${field}[${i}]`;
    if (!isObj(a)) return errors.push({ path: f, message: 'artifact 必须是对象' });
    if (!isStr(a.path)) errors.push({ path: `${f}.path`, message: 'artifact.path 必须是非空字符串' });
    if (!isInt(a.bytes) || a.bytes < 0) errors.push({ path: `${f}.bytes`, message: 'artifact.bytes 必须是非负整数' });
    if (!isHex(a.sha256)) errors.push({ path: `${f}.sha256`, message: 'artifact.sha256 必须是 64 位小写 hex' });
  });
}

function validateChecks(list, field, errors) {
  if (!Array.isArray(list)) {
    errors.push({ path: field, message: 'lastChecks 必须是数组' });
    return;
  }
  list.forEach((c, i) => {
    const f = `${field}[${i}]`;
    if (!isObj(c)) return errors.push({ path: f, message: 'check 必须是对象' });
    if (!isStr(c.checkId)) errors.push({ path: `${f}.checkId`, message: 'check.checkId 必须是非空字符串' });
    if (typeof c.type !== 'string') errors.push({ path: `${f}.type`, message: 'check.type 必须是字符串' });
    if (typeof c.ok !== 'boolean') errors.push({ path: `${f}.ok`, message: 'check.ok 必须是布尔值' });
    if (!isObj(c.scope)) errors.push({ path: `${f}.scope`, message: 'check.scope 必须是对象（禁止空泛通过）' });
  });
}

function validateStages(stages, state, errors, { mode }) {
  if (!Array.isArray(stages) || stages.length === 0) {
    errors.push({ path: 'stages', message: 'stages 必须是非空数组' });
    return;
  }
  const seen = new Set();
  stages.forEach((s, i) => {
    const f = `stages[${i}]`;
    if (!isObj(s)) return errors.push({ path: f, message: 'stage 必须是对象' });
    if (mode === 'write') {
      for (const key of Object.keys(s)) {
        if (!STAGE_KEYS.includes(key)) errors.push({ path: `${f}.${key}`, message: `未知 stage 字段：${key}` });
      }
    }
    if (!isStr(s.id) || !STAGE_ID_PATTERN.test(s.id)) errors.push({ path: `${f}.id`, message: `stage.id 非法：${String(s.id)}` });
    if (seen.has(s.id)) errors.push({ path: `${f}.id`, message: `stage.id 重复：${s.id}` });
    seen.add(s.id);
    if (!STAGE_KINDS.includes(s.kind)) errors.push({ path: `${f}.kind`, message: `stage.kind 非法：${String(s.kind)}` });
    if (typeof s.title !== 'string') errors.push({ path: `${f}.title`, message: 'stage.title 必须是字符串' });
    if (!STAGE_STATUSES.includes(s.status)) errors.push({ path: `${f}.status`, message: `stage.status 非法：${String(s.status)}` });
    if (!isInt(s.attempts) || s.attempts < 0) errors.push({ path: `${f}.attempts`, message: 'stage.attempts 必须是 >=0 的整数' });
    if (s.startedAt !== null && !isIso(s.startedAt)) errors.push({ path: `${f}.startedAt`, message: 'stage.startedAt 必须是 ISO UTC 或 null' });
    if (s.completedAt !== null && !isIso(s.completedAt)) errors.push({ path: `${f}.completedAt`, message: 'stage.completedAt 必须是 ISO UTC 或 null' });
    validateArtifacts(s.artifacts, `${f}.artifacts`, errors);
    validateChecks(s.lastChecks, `${f}.lastChecks`, errors);
    if (s.lastSummary !== null && typeof s.lastSummary !== 'string') errors.push({ path: `${f}.lastSummary`, message: 'stage.lastSummary 必须是字符串或 null' });
    if (s.lastOutcome !== null && !STAGE_OUTCOMES.includes(s.lastOutcome)) errors.push({ path: `${f}.lastOutcome`, message: `stage.lastOutcome 非法：${String(s.lastOutcome)}` });
  });
  if (stages.length > 0 && (stages[0].id !== 'intake' || stages[0].kind !== 'builtin-intake')) {
    errors.push({ path: 'stages[0]', message: '第 0 阶段必须是 id:intake / kind:builtin-intake' });
  }
}

function validateOrdering(state, errors) {
  const { stages, currentStageIndex: idx, status } = state;
  if (!Array.isArray(stages) || stages.length === 0) return;
  const n = stages.length;
  if (!isInt(idx) || idx < 0 || idx > n) {
    errors.push({ path: 'currentStageIndex', message: `currentStageIndex 必须在 0..${n} 之间（收到 ${String(idx)}）` });
    return;
  }
  if (status === 'completed') {
    if (idx !== n) errors.push({ path: 'currentStageIndex', message: 'completed 时 currentStageIndex 必须等于 stages.length' });
    stages.forEach((s, i) => {
      if (s.status !== 'done') errors.push({ path: `stages[${i}].status`, message: `completed 时所有阶段必须 done（stages[${i}] 为 ${s.status}）` });
    });
    if (state.completedAt === null || !isIso(state.completedAt)) errors.push({ path: 'completedAt', message: 'completed 时 completedAt 必须是 ISO UTC' });
    if (!isObj(state.outcome)) errors.push({ path: 'outcome', message: 'completed 时必须记录 outcome' });
    if (!isObj(state.deliverable)) errors.push({ path: 'deliverable', message: 'completed 时必须记录 deliverable' });
    return;
  }
  if (status === 'cancelled') {
    // v1 migration archives only; do not impose the active-run stage shape.
    return;
  }
  // active
  if (idx >= n) {
    errors.push({ path: 'currentStageIndex', message: 'active 时 currentStageIndex 必须 < stages.length' });
    return;
  }
  let currentCount = 0;
  stages.forEach((s, i) => {
    let expected;
    if (i < idx) expected = 'done';
    else if (i === idx) expected = 'current';
    else expected = 'pending';
    if (s.status !== expected) {
      errors.push({ path: `stages[${i}].status`, message: `active 不变量 I1：stages[${i}] 应为 ${expected}，实际 ${s.status}` });
    }
    if (s.status === 'current') currentCount += 1;
  });
  if (currentCount !== 1) errors.push({ path: 'stages', message: `active 时必须恰有一个 current 阶段（实际 ${currentCount}）` });
  if (state.completedAt !== null) errors.push({ path: 'completedAt', message: 'active 时 completedAt 必须为 null' });
  if (state.outcome !== null) errors.push({ path: 'outcome', message: 'active 时 outcome 必须为 null' });
  if (state.deliverable !== null) errors.push({ path: 'deliverable', message: 'active 时 deliverable 必须为 null（deliverables 仅在发布后出现）' });
  if (stages[idx] && stages[idx].completedAt !== null) {
    errors.push({ path: `stages[${idx}].completedAt`, message: 'current 阶段 completedAt 必须为 null' });
  }
}

function validateDeliverable(value, errors) {
  if (value === null) return;
  if (!isObj(value)) return errors.push({ path: 'deliverable', message: 'deliverable 必须是对象或 null' });
  for (const key of ['file', 'path']) if (!isStr(value[key])) errors.push({ path: `deliverable.${key}`, message: `deliverable.${key} 必须是非空字符串` });
  if (!isInt(value.bytes) || value.bytes < 0) errors.push({ path: 'deliverable.bytes', message: 'deliverable.bytes 必须是非负整数' });
  if (!isHex(value.sha256)) errors.push({ path: 'deliverable.sha256', message: 'deliverable.sha256 必须是 64 位小写 hex' });
  if (typeof value.format !== 'string') errors.push({ path: 'deliverable.format', message: 'deliverable.format 必须是字符串' });
}

function validateApprovalRecords(list, errors) {
  if (!Array.isArray(list)) return errors.push({ path: 'approvalRecords', message: 'approvalRecords 必须是数组' });
  const seen = new Set();
  list.forEach((r, i) => {
    const f = `approvalRecords[${i}]`;
    if (!isObj(r)) return errors.push({ path: f, message: 'approvalRecord 必须是对象' });
    if (typeof r.id !== 'string' || !APPROVAL_ID.test(r.id)) errors.push({ path: `${f}.id`, message: `approval id 非法：${String(r.id)}` });
    if (seen.has(r.id)) errors.push({ path: `${f}.id`, message: `approval id 重复：${r.id}` });
    seen.add(r.id);
    if (typeof r.stageId !== 'string') errors.push({ path: `${f}.stageId`, message: 'stageId 必须是字符串' });
    if (!APPROVAL_GATES.includes(r.gate)) errors.push({ path: `${f}.gate`, message: `gate 非法：${String(r.gate)}` });
    if (!Array.isArray(r.confirms)) errors.push({ path: `${f}.confirms`, message: 'confirms 必须是数组' });
    if (!APPROVAL_DECISIONS.includes(r.decision)) errors.push({ path: `${f}.decision`, message: `decision 非法：${String(r.decision)}` });
    if (!APPROVAL_DECIDED_BY.includes(r.decidedBy)) errors.push({ path: `${f}.decidedBy`, message: `decidedBy 非法：${String(r.decidedBy)}` });
    if (!isObj(r.actor) || !isStr(r.actor.sessionId) || !APPROVAL_VIAS.includes(r.actor.via)) {
      errors.push({ path: `${f}.actor`, message: 'actor 必须是 {sessionId, via:userQuestions|policy|test-double}' });
    }
    if (typeof r.question !== 'string') errors.push({ path: `${f}.question`, message: 'question 必须是字符串（原始问题文本）' });
    if (!('rawAnswer' in r)) errors.push({ path: `${f}.rawAnswer`, message: 'rawAnswer 字段必须存在（可为 null）' });
    if (r.optionId !== undefined && r.optionId !== null && typeof r.optionId !== 'string') errors.push({ path: `${f}.optionId`, message: 'optionId 必须是字符串或 null' });
    if (r.note !== undefined && r.note !== null && typeof r.note !== 'string') errors.push({ path: `${f}.note`, message: 'note 必须是字符串或 null' });
    if (!isIso(r.at)) errors.push({ path: `${f}.at`, message: 'at 必须是 ISO UTC' });
    if (!isHex(r.subjectHash)) errors.push({ path: `${f}.subjectHash`, message: 'subjectHash 必须是 64 位小写 hex' });
    if (!isObj(r.subjects)) errors.push({ path: `${f}.subjects`, message: 'subjects 必须是对象' });
    if (r.decidedBy === 'human' && r.actor?.via === 'policy') errors.push({ path: `${f}.decidedBy`, message: 'via:policy 的记录不得标 decidedBy:human' });
  });
}

function validateConfirmations(value, errors) {
  if (!isObj(value)) return errors.push({ path: 'confirmations', message: 'confirmations 必须是对象' });
  for (const key of CONFIRM_KEYS) {
    const c = value[key];
    if (!isObj(c)) {
      errors.push({ path: `confirmations.${key}`, message: `confirmations.${key} 必须是对象` });
      continue;
    }
    if (!CONFIRMATION_STATUSES.includes(c.status)) errors.push({ path: `confirmations.${key}.status`, message: `status 非法：${String(c.status)}` });
    if (c.approvalId !== undefined && typeof c.approvalId !== 'string') errors.push({ path: `confirmations.${key}.approvalId`, message: 'approvalId 必须是字符串' });
    if (c.at !== undefined && !isIso(c.at)) errors.push({ path: `confirmations.${key}.at`, message: 'at 必须是 ISO UTC' });
    if (c.subjectHash !== undefined && !isHex(c.subjectHash)) errors.push({ path: `confirmations.${key}.subjectHash`, message: 'subjectHash 必须是 64 位小写 hex' });
  }
}

function validateReconfirm(value, errors) {
  if (value === null) return;
  if (!isObj(value)) return errors.push({ path: 'reconfirm', message: 'reconfirm 必须是对象或 null' });
  if (value.required !== true) errors.push({ path: 'reconfirm.required', message: 'reconfirm.required 必须为 true' });
  if (!isStr(value.reason)) errors.push({ path: 'reconfirm.reason', message: 'reconfirm.reason 必须是非空字符串' });
  if (!isInt(value.sinceRevision) || value.sinceRevision < 1) errors.push({ path: 'reconfirm.sinceRevision', message: 'reconfirm.sinceRevision 必须是 >=1 的整数' });
  if (!Array.isArray(value.changes)) errors.push({ path: 'reconfirm.changes', message: 'reconfirm.changes 必须是数组' });
  if (!Array.isArray(value.affects) || value.affects.length === 0) errors.push({ path: 'reconfirm.affects', message: 'reconfirm.affects 必须是非空数组' });
  else {
    for (const a of value.affects) {
      if (!['requirement', 'plan', 'final'].includes(a)) errors.push({ path: 'reconfirm.affects', message: `affects 非法项：${String(a)}` });
    }
  }
  if (!isIso(value.createdAt)) errors.push({ path: 'reconfirm.createdAt', message: 'reconfirm.createdAt 必须是 ISO UTC' });
}

/**
 * NB-R11: cross-reference consistency between confirmations, approval records
 * and the completed outcome. A confirmation can only be `confirmed` when an
 * approve record with the same id + subjectHash exists and actually confirmed
 * that key; `humanApproval:'approved'` requires a human/userQuestions final
 * approval; `none`/`waived` never hide a human final approval; a completed run
 * never carries an invalidated final confirmation.
 */
function validateCrossReferences(state, errors) {
  const records = Array.isArray(state.approvalRecords) ? state.approvalRecords : [];
  const byId = new Map(records.filter((r) => r && typeof r.id === 'string').map((r) => [r.id, r]));
  const confirmations = isObj(state.confirmations) ? state.confirmations : {};
  const KEY_LABELS = { requirement: 'requirement', plan: 'plan', final: 'final' };
  for (const key of ['requirement', 'plan', 'final']) {
    const c = confirmations[key];
    if (!isObj(c)) continue;
    if (c.status === 'confirmed') {
      const rec = typeof c.approvalId === 'string' ? byId.get(c.approvalId) : null;
      if (!rec) {
        errors.push({ path: `confirmations.${key}.approvalId`, message: `${key} 已确认但找不到对应批准记录（approvalId=${String(c.approvalId)}）` });
        continue;
      }
      if (rec.decision !== 'approve') errors.push({ path: `confirmations.${key}.approvalId`, message: `${key} 确认引用的批准记录 ${rec.id} 不是 approve（decision=${String(rec.decision)}）` });
      const recConfirms = Array.isArray(rec.confirms) ? rec.confirms : [];
      const covers = key === 'final'
        ? (rec.gate === 'final' || recConfirms.includes('final'))
        : recConfirms.includes(key) || rec.gate === key;
      if (!covers) errors.push({ path: `confirmations.${key}.approvalId`, message: `${key} 确认引用的批准记录 ${rec.id} 并未确认 ${KEY_LABELS[key]}（gate=${String(rec.gate)}, confirms=${JSON.stringify(recConfirms)}）` });
      if (typeof c.subjectHash === 'string' && c.subjectHash !== rec.subjectHash) {
        errors.push({ path: `confirmations.${key}.subjectHash`, message: `${key} 确认的 subjectHash 与批准记录 ${rec.id} 不一致` });
      }
    }
    if (c.status === 'waived' && typeof c.approvalId === 'string' && !byId.has(c.approvalId)) {
      errors.push({ path: `confirmations.${key}.approvalId`, message: `${key} 为 waived 但引用的批准记录不存在：${c.approvalId}` });
    }
  }
  if (state.status === 'completed') {
    const outcome = isObj(state.outcome) ? state.outcome : {};
    const finalRecs = records.filter((r) => r && r.decision === 'approve' && (r.gate === 'final' || (Array.isArray(r.confirms) && r.confirms.includes('final'))));
    const humanFinal = finalRecs.filter((r) => r.decidedBy === 'human' && r.actor?.via === 'userQuestions');
    const policyFinal = finalRecs.filter((r) => r.decidedBy === 'policy');
    if (outcome.humanApproval === 'approved') {
      if (humanFinal.length === 0) errors.push({ path: 'outcome.humanApproval', message: "humanApproval:'approved' 必须有 decidedBy:human 且 actor.via:userQuestions 的最终批准记录" });
      if (confirmations.final?.status !== 'confirmed') errors.push({ path: 'confirmations.final', message: "humanApproval:'approved' 要求 confirmations.final.status='confirmed'" });
    } else if (outcome.humanApproval === 'waived') {
      if (!(confirmations.final?.status === 'waived' || policyFinal.length > 0)) errors.push({ path: 'outcome.humanApproval', message: "humanApproval:'waived' 要求 confirmations.final.status='waived' 或存在 policy 最终批准记录" });
      if (humanFinal.length > 0) errors.push({ path: 'outcome.humanApproval', message: "humanApproval:'waived' 与存在人工(userQuestions)最终批准记录矛盾" });
    } else if (outcome.humanApproval === 'none') {
      if (humanFinal.length > 0) errors.push({ path: 'outcome.humanApproval', message: "humanApproval:'none' 不得存在人工(userQuestions)最终批准记录（人工批准必须计为 approved）" });
    }
    if (confirmations.final?.status === 'invalidated') errors.push({ path: 'confirmations.final', message: 'completed 状态不得带 invalidated 的 final 确认（旧批准不得复用）' });
  }
}

function validateOutcome(value, state, errors) {
  if (value === null) return;
  if (!isObj(value)) return errors.push({ path: 'outcome', message: 'outcome 必须是对象或 null' });
  if (typeof value.acceptanceMet !== 'boolean') errors.push({ path: 'outcome.acceptanceMet', message: 'outcome.acceptanceMet 必须是布尔值' });
  if (!isObj(value.acceptance) || !['met', 'partial', 'unmet'].every((k) => isInt(value.acceptance[k]))) {
    errors.push({ path: 'outcome.acceptance', message: 'outcome.acceptance 必须是 {met,partial,unmet} 整数' });
  }
  if (!isInt(value.gaps) || value.gaps < 0) errors.push({ path: 'outcome.gaps', message: 'outcome.gaps 必须是非负整数' });
  if (!HUMAN_APPROVAL_VALUES.includes(value.humanApproval)) errors.push({ path: 'outcome.humanApproval', message: `humanApproval 非法：${String(value.humanApproval)}` });
  if (!isStr(value.evidenceDir)) errors.push({ path: 'outcome.evidenceDir', message: 'outcome.evidenceDir 必须是非空字符串' });
  if (!isIso(value.verifiedAt)) errors.push({ path: 'outcome.verifiedAt', message: 'outcome.verifiedAt 必须是 ISO UTC' });
  if (!isHex(value.candidateSha256)) errors.push({ path: 'outcome.candidateSha256', message: 'outcome.candidateSha256 必须是 64 位小写 hex' });
  if (!isHex(value.deliverableSha256)) errors.push({ path: 'outcome.deliverableSha256', message: 'outcome.deliverableSha256 必须是 64 位小写 hex' });
  if (!Array.isArray(value.acceptedGapIds)) errors.push({ path: 'outcome.acceptedGapIds', message: 'outcome.acceptedGapIds 必须是数组' });
  if (state.status === 'completed') {
    if (isObj(state.deliverable) && isHex(value.deliverableSha256) && state.deliverable.sha256 !== value.deliverableSha256) {
      errors.push({ path: 'outcome.deliverableSha256', message: 'outcome.deliverableSha256 必须等于 state.deliverable.sha256' });
    }
    if (value.candidateSha256 !== value.deliverableSha256) {
      errors.push({ path: 'outcome.candidateSha256', message: '发布成功后 candidateSha256 必须等于 deliverableSha256（候选字节未被改写）' });
    }
  }
}

function validateMisc(state, errors, { mode }) {
  const { hashes, ownerSessionId, actors, budget, dataRevisions, startRequest } = state;
  if (!isObj(hashes)) errors.push({ path: 'hashes', message: 'hashes 必须是对象' });
  else {
    for (const key of HASH_KEYS) {
      const v = hashes[key];
      if (v !== null && !isHex(v)) errors.push({ path: `hashes.${key}`, message: `hashes.${key} 必须是 sha256 hex 或 null` });
    }
    if (mode === 'write') {
      for (const key of Object.keys(hashes)) {
        if (!HASH_KEYS.includes(key)) errors.push({ path: `hashes.${key}`, message: `未知 hashes 字段：${key}` });
      }
      for (const key of ['definition', 'preset', 'requirement', 'manifest']) {
        if (!isHex(hashes[key])) errors.push({ path: `hashes.${key}`, message: `写入时 hashes.${key} 必须是 sha256` });
      }
    }
  }
  if (!isStr(ownerSessionId)) errors.push({ path: 'ownerSessionId', message: 'ownerSessionId 必须是非空字符串' });
  if (!isObj(actors)) errors.push({ path: 'actors', message: 'actors 必须是对象' });
  else {
    for (const key of ['producerSessionIds', 'verifierSessionIds']) {
      if (!isStrArray(actors[key])) errors.push({ path: `actors.${key}`, message: `actors.${key} 必须是字符串数组` });
    }
    if (isStrArray(actors.producerSessionIds) && isStrArray(actors.verifierSessionIds) && isStr(ownerSessionId)) {
      if (!actors.producerSessionIds.includes(ownerSessionId)) {
        errors.push({ path: 'actors.producerSessionIds', message: 'owner 必须始终在 producerSessionIds 中' });
      }
      const overlap = actors.producerSessionIds.filter((s) => actors.verifierSessionIds.includes(s));
      if (overlap.length > 0) errors.push({ path: 'actors', message: `生产/验证会话集合必须不相交（交集：${overlap.join(', ')}）` });
    }
  }
  if (!Array.isArray(state.ownershipHistory) || state.ownershipHistory.length === 0) {
    errors.push({ path: 'ownershipHistory', message: 'ownershipHistory 必须是非空数组' });
  } else {
    const resumes = state.ownershipHistory.filter((h) => h?.via === 'resume');
    if (resumes.length > 1) errors.push({ path: 'ownershipHistory', message: `单次交接：ownershipHistory 至多一条 via:resume（实际 ${resumes.length}）` });
    state.ownershipHistory.forEach((h, i) => {
      const f = `ownershipHistory[${i}]`;
      if (!isObj(h)) return errors.push({ path: f, message: 'ownershipHistory 项必须是对象' });
      if (!isStr(h.sessionId) && !isStr(h.to)) errors.push({ path: f, message: 'ownershipHistory 项需要 sessionId 或 to' });
      if (!isIso(h.at)) errors.push({ path: `${f}.at`, message: 'at 必须是 ISO UTC' });
      if (!['start', 'resume'].includes(h.via)) errors.push({ path: `${f}.via`, message: `via 非法：${String(h.via)}` });
    });
  }
  if (!isObj(budget)) errors.push({ path: 'budget', message: 'budget 必须是对象' });
  else {
    if (!isInt(budget.maxWallMs) || budget.maxWallMs < 1) errors.push({ path: 'budget.maxWallMs', message: 'budget.maxWallMs 必须是正整数' });
    if (!isInt(budget.maxSubagents) || budget.maxSubagents < 1) errors.push({ path: 'budget.maxSubagents', message: 'budget.maxSubagents 必须是正整数' });
    if (!isIso(budget.startedAt)) errors.push({ path: 'budget.startedAt', message: 'budget.startedAt 必须是 ISO UTC' });
    if (typeof budget.softExceeded !== 'boolean') errors.push({ path: 'budget.softExceeded', message: 'budget.softExceeded 必须是布尔值' });
  }
  if (!isObj(dataRevisions)) errors.push({ path: 'dataRevisions', message: 'dataRevisions 必须是对象' });
  else {
    for (const key of ['coverage', 'board', 'evidence']) {
      if (!isInt(dataRevisions[key]) || dataRevisions[key] < 0) errors.push({ path: `dataRevisions.${key}`, message: `dataRevisions.${key} 必须是非负整数` });
    }
  }
  if (!isObj(startRequest)) errors.push({ path: 'startRequest', message: 'startRequest 必须是对象' });
  else {
    if (startRequest.idempotencyKey !== null && !isStr(startRequest.idempotencyKey)) errors.push({ path: 'startRequest.idempotencyKey', message: 'idempotencyKey 必须是字符串或 null' });
    if (!isStr(startRequest.source)) errors.push({ path: 'startRequest.source', message: 'startRequest.source 必须是非空字符串' });
    if (!isStr(startRequest.requestFile)) errors.push({ path: 'startRequest.requestFile', message: 'startRequest.requestFile 必须是非空字符串' });
  }
  if (state.migratedFrom !== null && !isObj(state.migratedFrom)) errors.push({ path: 'migratedFrom', message: 'migratedFrom 必须是对象或 null' });
  if (!Array.isArray(state.changeRecords)) errors.push({ path: 'changeRecords', message: 'changeRecords 必须是数组' });
  else {
    state.changeRecords.forEach((r, i) => {
      const f = `changeRecords[${i}]`;
      if (!isObj(r)) return errors.push({ path: f, message: 'changeRecord 必须是对象' });
      if (!isIso(r.at)) errors.push({ path: `${f}.at`, message: 'at 必须是 ISO UTC' });
      if (typeof r.kind !== 'string') errors.push({ path: `${f}.kind`, message: 'kind 必须是字符串' });
      if (typeof r.detail !== 'string') errors.push({ path: `${f}.detail`, message: 'detail 必须是字符串' });
      if (typeof r.reconfirmRequired !== 'boolean') errors.push({ path: `${f}.reconfirmRequired`, message: 'reconfirmRequired 必须是布尔值' });
      if (!isInt(r.revision) || r.revision < 1) errors.push({ path: `${f}.revision`, message: 'revision 必须是 >=1 的整数' });
    });
  }
  if (state.reconfirm !== null && state.reconfirm !== undefined) {
    // I4: reconfirm blocks stage progress; it may coexist with a current stage
    // whose lastOutcome is failed (blocked-on-producer), never with a done
    // current stage.
    const cur = Array.isArray(state.stages) ? state.stages[state.currentStageIndex] : null;
    if (cur && cur.status === 'done') errors.push({ path: 'reconfirm', message: 'reconfirm 存在时当前阶段不得为 done（I4）' });
  }
}

/**
 * Validate a v2 run state. Returns `{ok, errors:[{path,message}]}`.
 * `mode:'read'` tolerates unknown fields and a few lenient/legacy omissions;
 * `mode:'write'` is strict (unknown fields rejected; required hashes present).
 */
export function validateState(state, { mode = 'read' } = {}) {
  const errors = [];
  if (!isObj(state)) return { ok: false, errors: [{ path: '', message: 'state 必须是对象' }] };
  if (isV1State(state)) return { ok: false, errors: [{ path: 'schemaVersion', message: 'v1 state 不得按 v2 语义校验（请走只读/迁移路径）' }] };
  // Migrated v0.1 archives are read-only history: they intentionally keep
  // ownerSessionId:null, no ownership history, legacy approval records without
  // subjectHash and pending confirmations (spec §4.9.2). Validate them against
  // the legacy archive contract instead of the active-run invariants, while
  // still failing closed on structural corruption.
  if (state.legacy === true) {
    validateLegacyArchiveState(state, errors);
    return { ok: errors.length === 0, errors };
  }
  if (state.schemaVersion !== RUN_STATE_SCHEMA_VERSION) errors.push({ path: 'schemaVersion', message: `schemaVersion 必须为 ${RUN_STATE_SCHEMA_VERSION}` });
  if (state.kind !== RUN_STATE_KIND) errors.push({ path: 'kind', message: `kind 必须为 ${RUN_STATE_KIND}` });
  if (typeof state.runId !== 'string' || !REQ_ID_PATTERN.test(state.runId)) errors.push({ path: 'runId', message: `runId 非法：${String(state.runId)}` });
  if (state.requirementId !== state.runId) errors.push({ path: 'requirementId', message: 'requirementId 必须等于 runId' });
  if (!isObj(state.workflow) || !isStr(state.workflow.id)) errors.push({ path: 'workflow', message: 'workflow 必须是 {id,version,sha256}' });
  if (!isObj(state.preset) || !isStr(state.preset.id)) errors.push({ path: 'preset', message: 'preset 必须是 {id,version,sha256}' });
  if (!RUN_STATUSES.includes(state.status)) errors.push({ path: 'status', message: `status 非法：${String(state.status)}` });
  if (!isInt(state.revision) || state.revision < 1) errors.push({ path: 'revision', message: 'revision 必须是 >=1 的整数' });
  if (!isIso(state.createdAt)) errors.push({ path: 'createdAt', message: 'createdAt 必须是 ISO UTC' });
  if (!isIso(state.updatedAt)) errors.push({ path: 'updatedAt', message: 'updatedAt 必须是 ISO UTC' });
  if (state.completedAt !== null && !isIso(state.completedAt)) errors.push({ path: 'completedAt', message: 'completedAt 必须是 ISO UTC 或 null' });
  validateStages(state.stages, state, errors, { mode });
  validateOrdering(state, errors);
  validateDeliverable(state.deliverable ?? null, errors);
  validateApprovalRecords(state.approvalRecords ?? [], errors);
  validateConfirmations(state.confirmations, errors);
  validateReconfirm(state.reconfirm ?? null, errors);
  validateOutcome(state.outcome ?? null, state, errors);
  validateCrossReferences(state, errors);
  validateMisc(state, errors, { mode });
  if (mode === 'write') {
    for (const key of Object.keys(state)) {
      if (!TOP_LEVEL_KEYS.includes(key)) errors.push({ path: key, message: `未知 state 字段：${key}` });
    }
    for (const key of TOP_LEVEL_REQUIRED) {
      if (!(key in state)) errors.push({ path: key, message: `缺少 state 字段：${key}` });
    }
  }
  return { ok: errors.length === 0, errors };
}

function validateLegacyArchiveState(state, errors) {
  if (state.schemaVersion !== RUN_STATE_SCHEMA_VERSION) errors.push({ path: 'schemaVersion', message: `schemaVersion 必须为 ${RUN_STATE_SCHEMA_VERSION}` });
  if (state.kind !== RUN_STATE_KIND) errors.push({ path: 'kind', message: `kind 必须为 ${RUN_STATE_KIND}` });
  if (typeof state.runId !== 'string' || !REQ_ID_PATTERN.test(state.runId)) errors.push({ path: 'runId', message: `runId 非法：${String(state.runId)}` });
  if (state.requirementId !== state.runId) errors.push({ path: 'requirementId', message: 'requirementId 必须等于 runId' });
  if (!['completed', 'cancelled'].includes(state.status)) {
    errors.push({ path: 'status', message: `legacy 归档 status 只能是 completed/cancelled：${String(state.status)}` });
  }
  if (state.readOnly !== true) errors.push({ path: 'readOnly', message: 'legacy 归档必须标记 readOnly:true' });
  if (!isObj(state.migratedFrom) || !isStr(state.migratedFrom.runId)) {
    errors.push({ path: 'migratedFrom', message: 'legacy 归档必须记录 migratedFrom.runId' });
  }
  if (!isInt(state.revision) || state.revision < 1) errors.push({ path: 'revision', message: 'revision 必须是 >=1 的整数' });
  if (!isIso(state.createdAt)) errors.push({ path: 'createdAt', message: 'createdAt 必须是 ISO UTC' });
  if (!isIso(state.updatedAt)) errors.push({ path: 'updatedAt', message: 'updatedAt 必须是 ISO UTC' });
  if (state.completedAt !== null && state.completedAt !== undefined && !isIso(state.completedAt)) {
    errors.push({ path: 'completedAt', message: 'completedAt 必须是 ISO UTC 或 null' });
  }
  if (!isObj(state.workflow) || !isStr(state.workflow.id)) errors.push({ path: 'workflow', message: 'workflow 必须是 {id,version,sha256}' });
  if (!isObj(state.preset) || !isStr(state.preset.id)) errors.push({ path: 'preset', message: 'preset 必须是 {id,version,sha256}' });
  if (!Array.isArray(state.stages) || state.stages.length === 0) {
    errors.push({ path: 'stages', message: 'stages 必须是非空数组' });
  } else {
    state.stages.forEach((s, i) => {
      if (!isObj(s) || !isStr(s.id)) errors.push({ path: `stages[${i}]`, message: 'legacy stage 需要字符串 id' });
      else if (!['done', 'pending'].includes(s.status)) {
        errors.push({ path: `stages[${i}].status`, message: `legacy stage.status 只能是 done/pending：${String(s.status)}` });
      }
    });
  }
  if (!isInt(state.currentStageIndex) || state.currentStageIndex < 0 || (Array.isArray(state.stages) && state.currentStageIndex > state.stages.length)) {
    errors.push({ path: 'currentStageIndex', message: 'currentStageIndex 必须在 0..stages.length 之间' });
  }
  if (state.status === 'completed') {
    if (!isObj(state.deliverable)) errors.push({ path: 'deliverable', message: 'completed legacy 归档必须记录 deliverable（或按 unsupported 记为 cancelled）' });
    if (!isObj(state.outcome)) errors.push({ path: 'outcome', message: 'completed legacy 归档必须记录 outcome' });
    if (isObj(state.outcome) && !HUMAN_APPROVAL_VALUES.includes(state.outcome.humanApproval)) {
      errors.push({ path: 'outcome.humanApproval', message: `humanApproval 非法：${String(state.outcome.humanApproval)}` });
    }
    if (isObj(state.deliverable) && isObj(state.outcome) && isHex(state.outcome.deliverableSha256) && state.deliverable.sha256 !== state.outcome.deliverableSha256) {
      errors.push({ path: 'outcome.deliverableSha256', message: 'legacy outcome.deliverableSha256 必须等于 state.deliverable.sha256' });
    }
  } else if (state.deliverable !== null && state.deliverable !== undefined) {
    errors.push({ path: 'deliverable', message: 'cancelled legacy 归档 deliverable 必须为 null' });
  }
  validateDeliverable(state.deliverable ?? null, errors);
  // Legacy archive structural fields: presence/type is still required even
  // though the values are historical sentinels (owner null, empty history,
  // zero budget, null request). Deleting them must not silently pass.
  if (!isObj(state.hashes)) errors.push({ path: 'hashes', message: 'legacy 归档缺少 hashes 对象' });
  else {
    for (const key of ['definition', 'preset', 'rubric', 'requirement', 'manifest', 'request', 'templatesSnapshot']) {
      const v = state.hashes[key];
      if (v !== null && v !== undefined && !isHex(v)) errors.push({ path: `hashes.${key}`, message: `hashes.${key} 必须是 sha256 hex 或 null` });
    }
    for (const key of ['definition', 'requirement']) {
      if (!isHex(state.hashes[key])) errors.push({ path: `hashes.${key}`, message: `legacy 归档 hashes.${key} 必须是 sha256 hex` });
    }
  }
  if (!isObj(state.actors)) errors.push({ path: 'actors', message: 'legacy 归档缺少 actors 对象' });
  else {
    for (const key of ['producerSessionIds', 'verifierSessionIds']) {
      if (!isStrArray(state.actors[key])) errors.push({ path: `actors.${key}`, message: `actors.${key} 必须是字符串数组` });
    }
  }
  if (!isObj(state.budget)) errors.push({ path: 'budget', message: 'legacy 归档缺少 budget 对象' });
  else {
    if (!isInt(state.budget.maxWallMs) || state.budget.maxWallMs < 0) errors.push({ path: 'budget.maxWallMs', message: 'budget.maxWallMs 必须是非负整数' });
    if (!isInt(state.budget.maxSubagents) || state.budget.maxSubagents < 0) errors.push({ path: 'budget.maxSubagents', message: 'budget.maxSubagents 必须是非负整数' });
    if (state.budget.startedAt !== null && !isIso(state.budget.startedAt)) errors.push({ path: 'budget.startedAt', message: 'budget.startedAt 必须是 ISO UTC 或 null' });
    if (typeof state.budget.softExceeded !== 'boolean') errors.push({ path: 'budget.softExceeded', message: 'budget.softExceeded 必须是布尔值' });
  }
  if (!isObj(state.dataRevisions)) errors.push({ path: 'dataRevisions', message: 'legacy 归档缺少 dataRevisions 对象' });
  else {
    for (const key of ['coverage', 'board', 'evidence']) {
      if (!isInt(state.dataRevisions[key]) || state.dataRevisions[key] < 0) errors.push({ path: `dataRevisions.${key}`, message: `dataRevisions.${key} 必须是非负整数` });
    }
  }
  if (!('startRequest' in state) || (state.startRequest !== null && !isObj(state.startRequest))) {
    errors.push({ path: 'startRequest', message: 'legacy 归档 startRequest 必须存在且为 null 或对象' });
  }
  if (!isObj(state.confirmations)) errors.push({ path: 'confirmations', message: 'legacy 归档缺少 confirmations 对象' });
  else {
    for (const key of ['requirement', 'plan', 'final']) {
      if (!isObj(state.confirmations[key]) || typeof state.confirmations[key].status !== 'string') {
        errors.push({ path: `confirmations.${key}`, message: `confirmations.${key}.status 必须存在` });
      }
    }
  }
  if (!Array.isArray(state.changeRecords)) errors.push({ path: 'changeRecords', message: 'legacy 归档 changeRecords 必须是数组' });
  if (state.ownerSessionId !== null && state.ownerSessionId !== undefined && !isStr(state.ownerSessionId)) {
    errors.push({ path: 'ownerSessionId', message: 'legacy 归档 ownerSessionId 必须为 null 或字符串' });
  }
  if (!Array.isArray(state.ownershipHistory)) errors.push({ path: 'ownershipHistory', message: 'legacy 归档 ownershipHistory 必须是数组' });
  if (!isObj(state.migratedFrom) || !isStr(state.migratedFrom.runId)) {
    errors.push({ path: 'migratedFrom', message: 'legacy 归档必须记录 migratedFrom.runId' });
  } else {
    if (!isHex(state.migratedFrom.stateSha256)) errors.push({ path: 'migratedFrom.stateSha256', message: 'migratedFrom.stateSha256 必须是 sha256 hex' });
    if (!isHex(state.migratedFrom.requirementSha256)) errors.push({ path: 'migratedFrom.requirementSha256', message: 'migratedFrom.requirementSha256 必须是 sha256 hex' });
    if (state.migratedFrom.migratedAt !== undefined && !isIso(state.migratedFrom.migratedAt)) errors.push({ path: 'migratedFrom.migratedAt', message: 'migratedFrom.migratedAt 必须是 ISO UTC' });
  }
  if (state.status === 'completed' && isObj(state.outcome)) {
    if (typeof state.outcome.acceptanceMet !== 'boolean') errors.push({ path: 'outcome.acceptanceMet', message: 'outcome.acceptanceMet 必须是布尔值' });
    if (!isObj(state.outcome.acceptance) || !['met', 'partial', 'unmet'].every((k) => isInt(state.outcome.acceptance[k]))) {
      errors.push({ path: 'outcome.acceptance', message: 'outcome.acceptance 必须是 {met,partial,unmet} 整数' });
    }
    if (!isInt(state.outcome.gaps) || state.outcome.gaps < 0) errors.push({ path: 'outcome.gaps', message: 'outcome.gaps 必须是非负整数' });
    if (!isStr(state.outcome.evidenceDir)) errors.push({ path: 'outcome.evidenceDir', message: 'outcome.evidenceDir 必须是非空字符串' });
    if (!isIso(state.outcome.verifiedAt)) errors.push({ path: 'outcome.verifiedAt', message: 'outcome.verifiedAt 必须是 ISO UTC' });
    if (!isHex(state.outcome.candidateSha256)) errors.push({ path: 'outcome.candidateSha256', message: 'outcome.candidateSha256 必须是 sha256 hex' });
    if (!isHex(state.outcome.deliverableSha256)) errors.push({ path: 'outcome.deliverableSha256', message: 'outcome.deliverableSha256 必须是 sha256 hex' });
    if (!Array.isArray(state.outcome.acceptedGapIds)) errors.push({ path: 'outcome.acceptedGapIds', message: 'outcome.acceptedGapIds 必须是数组' });
  }
  if (!Array.isArray(state.approvalRecords)) {
    errors.push({ path: 'approvalRecords', message: 'approvalRecords 必须是数组' });
  } else {
    state.approvalRecords.forEach((r, i) => {
      if (!isObj(r)) errors.push({ path: `approvalRecords[${i}]`, message: 'legacy approvalRecord 必须是对象' });
      else if (r.legacy === true) {
        if (!isStr(r.id)) errors.push({ path: `approvalRecords[${i}].id`, message: 'legacy approvalRecord 需要 id' });
      }
    });
  }
}

/** Throw RUN_UNREADABLE when a v2 state violates invariants (never ignore). */
export function assertValidState(state, { mode = 'write', errorFactory = null } = {}) {
  const result = validateState(state, { mode });
  if (result.ok) return state;
  const message = `运行状态校验失败：${result.errors.slice(0, 4).map((e) => `${e.path || '<root>'}: ${e.message}`).join('; ')}`;
  const details = { errors: result.errors, runId: isObj(state) ? state.runId ?? null : null };
  if (typeof errorFactory === 'function') throw errorFactory(message, details);
  const err = new Error(message);
  err.code = 'RUN_UNREADABLE';
  err.details = details;
  throw err;
}

/** State invariant checks beyond schema shape (I1/I7/I10/I11), for tests/audits. */
export function checkStateInvariants(state) {
  const result = validateState(state, { mode: 'write' });
  return result.ok ? [] : result.errors.map((e) => ({ code: 'STATE_INVARIANT', path: e.path, message: e.message }));
}

export default {
  RUN_STATE_KIND,
  RUN_STATE_SCHEMA_VERSION,
  createInitialState,
  validateState,
  assertValidState,
  checkStateInvariants,
  isV1State,
  buildStageRecord,
  defaultConfirmations,
};
