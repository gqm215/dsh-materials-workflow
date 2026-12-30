/**
 * DSH adapter: strict manual input validation for the nine raw tools
 * (spec §5.10 — raw ToolDefinitions do not validate for us).
 *
 * Every validator rejects unknown keys, wrong types and out-of-range values
 * with a `MaterialsError('INVALID_ARGUMENT')`; no actor/owner/session/authority
 * field is ever accepted from the model. Engine-level semantics (candidate
 * fields, role checks, action-specific payloads, revision CAS, …) stay in the
 * engine and are validated there.
 */
import { MaterialsError } from '../errors.js';

const ACTOR_KEYS = Object.freeze([
  'actor', 'owner', 'ownerSessionId', 'session', 'sessionId', 'agent', 'agentId', 'agentKind',
  'userUtterance', 'authoritativeUtterance', 'authority', 'decidedBy', 'decision', 'answer',
  'humanApproval', 'yes', 'runId', 'revision', 'status', 'stageStatus',
]);
const STAGE_ID_PATTERN = /^[a-z][a-z0-9-]{1,31}$/;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export const TASK_ACTION_VALUES = Object.freeze(['status', 'create', 'claim', 'heartbeat', 'complete', 'fail', 'release', 'reopen']);
export const VERIFY_ACTION_VALUES = Object.freeze(['next', 'claim', 'submit', 'status']);
export const LEDGER_ACTION_VALUES = Object.freeze([
  'summary', 'next', 'trace-get', 'check',
  'enumerate', 'mark', 'mark-bulk', 'gap-add', 'gap-resolve', 'gap-accept',
  'conflict-resolve', 'conflict-sync', 'authority-sync',
]);

function fail(tool, message, extra = {}) {
  throw new MaterialsError('INVALID_ARGUMENT', {
    message: `materials_${tool} 参数无效：${message}`,
    hint: extra.hint ?? `请按 materials_${tool} 工具 schema 传入合法参数（未知键/错误类型会被拒绝）`,
    ...(extra.details !== undefined ? { details: extra.details } : {}),
  });
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function objectArg(args, tool) {
  if (!isPlainObject(args)) fail(tool, '参数必须是 JSON 对象');
  return args;
}

function rejectUnknown(args, allowed, tool) {
  const allowedSet = new Set(allowed);
  const unknown = Object.keys(args).filter((k) => !allowedSet.has(k));
  if (unknown.length === 0) return;
  const actorLike = unknown.filter((k) => ACTOR_KEYS.includes(k));
  const msg = actorLike.length > 0
    ? `不允许模型传入身份/审批/状态字段：${actorLike.join(', ')}（Actor、owner、authority、审批结论只能由 DSH 宿主/引擎注入）`
    : `未知参数：${unknown.join(', ')}（允许：${allowed.join(', ') || '无'}）`;
  fail(tool, msg, { details: { unknown, allowed } });
}

function optionalString(args, key, tool, { allowEmpty = false } = {}) {
  if (args[key] === undefined) return undefined;
  if (typeof args[key] !== 'string' || (!allowEmpty && args[key].trim() === '')) {
    fail(tool, `${key} 必须是${allowEmpty ? '' : '非空'}字符串`);
  }
  return args[key];
}

function requiredString(args, key, tool) {
  const value = optionalString(args, key, tool);
  if (value === undefined) fail(tool, `缺少必填参数 ${key}`);
  return value;
}

function optionalRequestId(args, tool) {
  const value = optionalString(args, 'requestId', tool);
  if (value === undefined) return undefined;
  if (!REQUEST_ID_PATTERN.test(value)) fail(tool, `requestId 非法：${JSON.stringify(value)}（须匹配 ${REQUEST_ID_PATTERN}）`);
  return value;
}

function optionalPositiveInt(args, key, tool) {
  if (args[key] === undefined) return undefined;
  if (!Number.isInteger(args[key]) || args[key] < 1) fail(tool, `${key} 必须是 >=1 的整数（收到 ${JSON.stringify(args[key])}）`);
  return args[key];
}

function requiredPositiveInt(args, key, tool) {
  const value = optionalPositiveInt(args, key, tool);
  if (value === undefined) fail(tool, `缺少必填参数 ${key}（>=1 的整数）`);
  return value;
}

function optionalPlainObject(args, key, tool) {
  if (args[key] === undefined) return undefined;
  if (!isPlainObject(args[key])) fail(tool, `${key} 必须是对象`);
  return args[key];
}

function optionalArray(args, key, tool) {
  if (args[key] === undefined) return undefined;
  if (!Array.isArray(args[key])) fail(tool, `${key} 必须是数组`);
  return args[key];
}

/* ----------------------------- materials_start ---------------------------- */

const START_KEYS = Object.freeze(['commandRequestId', 'candidate', 'provenance', 'answers', 'source']);

export function validateStartArgs(rawArgs) {
  const args = objectArg(rawArgs, 'start');
  rejectUnknown(args, START_KEYS, 'start');
  const out = {};
  if (args.commandRequestId !== undefined) {
    if (typeof args.commandRequestId !== 'string' || args.commandRequestId.trim() === '') {
      fail('start', 'commandRequestId 必须是非空字符串（命令请求 id）');
    }
    out.commandRequestId = args.commandRequestId;
  }
  if (args.source !== undefined) {
    if (args.source !== 'nl' && args.source !== 'command') {
      fail('start', `source 只能是 'nl'（命令路径请传 commandRequestId，不要用 source 伪造）`);
    }
    out.source = args.source;
  }
  if (args.candidate !== undefined) {
    if (!isPlainObject(args.candidate)) fail('start', 'candidate 必须是对象（只填从权威话语/回答确定的字段，未知字段会被引擎拒绝）');
    out.candidate = args.candidate;
  }
  if (args.provenance !== undefined) {
    if (!isPlainObject(args.provenance)) fail('start', 'provenance 必须是对象 Record<field, {source, evidence:{quote}}>');
    out.provenance = args.provenance;
  }
  if (args.answers !== undefined) {
    if (!Array.isArray(args.answers)) fail('start', 'answers 必须是数组 [{field, value, questionId?}]');
    for (let i = 0; i < args.answers.length; i += 1) {
      if (!isPlainObject(args.answers[i])) fail('start', `answers[${i}] 必须是对象 {field, value, questionId?}`);
    }
    out.answers = args.answers;
  }
  return out;
}

/* ----------------------------- materials_status --------------------------- */

export function validateStatusArgs(rawArgs) {
  const args = objectArg(rawArgs, 'status');
  rejectUnknown(args, ['run', 'detail'], 'status');
  const out = {};
  if (args.run !== undefined) {
    if (typeof args.run !== 'string' || args.run.trim() === '') fail('status', 'run 必须是非空字符串（runId）');
    out.run = args.run;
  }
  if (args.detail !== undefined) {
    if (typeof args.detail !== 'boolean' && !(typeof args.detail === 'string' && ['summary', 'full'].includes(args.detail))) {
      fail('status', "detail 只能是布尔值或 'summary' | 'full'");
    }
    out.detail = args.detail;
  }
  return out;
}

/* ----------------------------- materials_submit --------------------------- */

export function validateSubmitArgs(rawArgs) {
  const args = objectArg(rawArgs, 'submit');
  rejectUnknown(args, ['run', 'stage', 'expectedRevision', 'summary', 'requestId'], 'submit');
  const out = {};
  if (args.run !== undefined) {
    if (typeof args.run !== 'string' || args.run.trim() === '') fail('submit', 'run 必须是非空字符串（runId）');
    out.run = args.run;
  }
  const stage = requiredString(args, 'stage', 'submit');
  if (!STAGE_ID_PATTERN.test(stage)) fail('submit', `stage 非法：${JSON.stringify(stage)}（须匹配 ${STAGE_ID_PATTERN}）`);
  out.stage = stage;
  out.expectedRevision = requiredPositiveInt(args, 'expectedRevision', 'submit');
  out.summary = requiredString(args, 'summary', 'submit');
  const requestId = optionalRequestId(args, 'submit');
  if (requestId !== undefined) out.requestId = requestId;
  return out;
}

/* ---------------------------- materials_approve --------------------------- */

export function validateApproveArgs(rawArgs) {
  const args = objectArg(rawArgs, 'approve');
  rejectUnknown(args, ['run', 'stage', 'expectedRevision', 'requestId'], 'approve');
  const out = {};
  if (args.run !== undefined) {
    if (typeof args.run !== 'string' || args.run.trim() === '') fail('approve', 'run 必须是非空字符串（runId）');
    out.run = args.run;
  }
  if (args.stage !== undefined) {
    if (typeof args.stage !== 'string' || !STAGE_ID_PATTERN.test(args.stage)) fail('approve', 'stage 必须是合法阶段 id');
    out.stage = args.stage;
  }
  out.expectedRevision = requiredPositiveInt(args, 'expectedRevision', 'approve');
  const requestId = optionalRequestId(args, 'approve');
  if (requestId !== undefined) out.requestId = requestId;
  // Deliberately no decision/answer/humanApproval parameter: the model can only
  // initiate the host question channel; the human's answer decides.
  return out;
}

/* ---------------------------- materials_revise ---------------------------- */

export function validateReviseArgs(rawArgs) {
  const args = objectArg(rawArgs, 'revise');
  rejectUnknown(args, ['run', 'expectedRevision', 'changes', 'reason', 'requestId'], 'revise');
  const out = {};
  if (args.run !== undefined) {
    if (typeof args.run !== 'string' || args.run.trim() === '') fail('revise', 'run 必须是非空字符串（runId）');
    out.run = args.run;
  }
  out.expectedRevision = requiredPositiveInt(args, 'expectedRevision', 'revise');
  if (!isPlainObject(args.changes)) fail('revise', 'changes 必须是对象（要修订的需求字段补丁）');
  if (Object.keys(args.changes).length === 0) fail('revise', 'changes 不能是空对象');
  out.changes = args.changes;
  out.reason = requiredString(args, 'reason', 'revise');
  const requestId = optionalRequestId(args, 'revise');
  if (requestId !== undefined) out.requestId = requestId;
  return out;
}

/* ---------------------------- materials_resume ---------------------------- */

export function validateResumeArgs(rawArgs) {
  const args = objectArg(rawArgs, 'resume');
  rejectUnknown(args, ['run', 'expectedRevision'], 'resume');
  const out = { run: requiredString(args, 'run', 'resume') };
  const expectedRevision = optionalPositiveInt(args, 'expectedRevision', 'resume');
  if (expectedRevision !== undefined) out.expectedRevision = expectedRevision;
  return out;
}

/* ----------------------------- materials_task ----------------------------- */

const TASK_KEYS = Object.freeze(['run', 'action', 'tasks', 'taskId', 'summary', 'result', 'reason', 'leaseMs']);

export function validateTaskArgs(rawArgs) {
  const args = objectArg(rawArgs, 'task');
  rejectUnknown(args, TASK_KEYS, 'task');
  const out = {};
  if (args.run !== undefined) {
    if (typeof args.run !== 'string' || args.run.trim() === '') fail('task', 'run 必须是非空字符串（runId）');
    out.run = args.run;
  }
  const action = requiredString(args, 'action', 'task');
  if (!TASK_ACTION_VALUES.includes(action)) {
    fail('task', `action 非法：${JSON.stringify(action)}（允许：${TASK_ACTION_VALUES.join(' | ')}）`);
  }
  out.action = action;
  if (args.tasks !== undefined) {
    if (!Array.isArray(args.tasks)) fail('task', 'tasks 必须是数组（create 批量任务定义）');
    for (let i = 0; i < args.tasks.length; i += 1) {
      if (!isPlainObject(args.tasks[i])) fail('task', `tasks[${i}] 必须是对象`);
    }
    out.tasks = args.tasks;
  }
  const taskId = optionalString(args, 'taskId', 'task');
  if (taskId !== undefined) out.taskId = taskId;
  if (args.summary !== undefined) {
    if (typeof args.summary !== 'string') fail('task', 'summary 必须是字符串');
    out.summary = args.summary;
  }
  if (args.result !== undefined) {
    if (!isPlainObject(args.result)) fail('task', 'result 必须是对象');
    out.result = args.result;
  }
  if (args.reason !== undefined) {
    if (typeof args.reason !== 'string') fail('task', 'reason 必须是字符串');
    out.reason = args.reason;
  }
  const leaseMs = optionalPositiveInt(args, 'leaseMs', 'task');
  if (leaseMs !== undefined) out.leaseMs = leaseMs;
  if (action === 'create' && out.tasks === undefined) fail('task', 'action=create 需要 tasks 数组');
  if (['reopen', 'claim', 'heartbeat', 'complete', 'fail', 'release'].includes(action) && out.taskId === undefined) {
    fail('task', `action=${action} 需要 taskId`);
  }
  return out;
}

/* ---------------------------- materials_ledger ---------------------------- */

const LEDGER_OBJECT_KEYS = Object.freeze(['authority', 'evidence', 'resolution']);
const LEDGER_ARRAY_KEYS = Object.freeze(['refs', 'claimIds', 'unitIds', 'sourceIds', 'requirementIds', 'gapIds', 'marks', 'items', 'updates']);
const LEDGER_STRING_KEYS = Object.freeze([
  'unitId', 'id', 'state', 'to', 'reason', 'claimId', 'artifact', 'location', 'gapId', 'key', 'kind',
  'severity', 'impact', 'description', 'disclosure', 'origin', 'note', 'conflictId', 'by', 'winner',
  'rationale', 'resultClaimId', 'mergeRule',
]);
const LEDGER_KEYS = Object.freeze([
  'run', 'action', 'limit', 'mode', ...LEDGER_STRING_KEYS, ...LEDGER_ARRAY_KEYS, ...LEDGER_OBJECT_KEYS,
]);

export function validateLedgerArgs(rawArgs) {
  const args = objectArg(rawArgs, 'ledger');
  rejectUnknown(args, LEDGER_KEYS, 'ledger');
  const out = {};
  if (args.run !== undefined) {
    if (typeof args.run !== 'string' || args.run.trim() === '') fail('ledger', 'run 必须是非空字符串（runId）');
    out.run = args.run;
  }
  const action = requiredString(args, 'action', 'ledger');
  if (!LEDGER_ACTION_VALUES.includes(action)) {
    fail('ledger', `action 非法：${JSON.stringify(action)}（允许：${LEDGER_ACTION_VALUES.join(' | ')}）`);
  }
  out.action = action;
  const limit = optionalPositiveInt(args, 'limit', 'ledger');
  if (limit !== undefined) out.limit = limit;
  if (args.mode !== undefined) {
    if (args.mode !== 'draft' && args.mode !== 'final') fail('ledger', "mode 只能是 'draft' 或 'final'");
    out.mode = args.mode;
  }
  for (const key of LEDGER_STRING_KEYS) {
    if (args[key] === undefined) continue;
    const value = args[key];
    // `authority` is handled below; all scalar keys here are strings.
    if (typeof value !== 'string') fail('ledger', `${key} 必须是字符串`);
    out[key] = value;
  }
  for (const key of LEDGER_ARRAY_KEYS) {
    if (args[key] === undefined) continue;
    if (!Array.isArray(args[key])) fail('ledger', `${key} 必须是数组`);
    out[key] = args[key];
  }
  for (const key of LEDGER_OBJECT_KEYS) {
    if (args[key] === undefined) continue;
    if (key === 'authority' && typeof args[key] === 'string') {
      // `mark` may carry authority as a scalar ('rule'|'human'|'merge') or an object.
      out[key] = args[key];
      continue;
    }
    if (key === 'evidence' && (typeof args[key] === 'string' || Array.isArray(args[key]))) {
      out[key] = args[key];
      continue;
    }
    if (!isPlainObject(args[key])) fail('ledger', `${key} 必须是对象`);
    out[key] = args[key];
  }
  return out;
}

/* ---------------------------- materials_verify ---------------------------- */

export function validateVerifyArgs(rawArgs) {
  const args = objectArg(rawArgs, 'verify');
  rejectUnknown(args, ['run', 'action', 'taskId', 'report'], 'verify');
  if (args.run === undefined || typeof args.run !== 'string' || args.run.trim() === '') {
    throw new MaterialsError('RUN_REQUIRED', {
      message: 'materials_verify 必须显式提供 run（runId）；验证动作不省略 run',
      hint: '传入 materials_verify({run:"<runId>", action:"next"|"claim"|"submit"|"status", ...})',
    });
  }
  if (typeof args.action !== 'string' || !VERIFY_ACTION_VALUES.includes(args.action)) {
    throw new MaterialsError('VERIFY_ACTION_REQUIRED', {
      message: `materials_verify action 必须是 next|claim|submit|status（收到 ${JSON.stringify(args.action)}）`,
      hint: '例：materials_verify({run:"<runId>", action:"next"})',
    });
  }
  const out = { run: args.run, action: args.action };
  if (args.taskId !== undefined) {
    if (typeof args.taskId !== 'string' || args.taskId.trim() === '') fail('verify', 'taskId 必须是非空字符串');
    out.taskId = args.taskId;
  }
  if (args.report !== undefined) {
    if (!isPlainObject(args.report)) fail('verify', 'report 必须是对象（验证报告 schema materials-workflow/verification-report@2）');
    out.report = args.report;
  }
  if ((args.action === 'claim' || args.action === 'submit') && out.taskId === undefined) {
    fail('verify', `action=${args.action} 需要 taskId（VT-001…）`);
  }
  if (args.action === 'submit' && out.report === undefined) {
    fail('verify', 'action=submit 需要 report 对象');
  }
  return out;
}

export { isPlainObject, REQUEST_ID_PATTERN, STAGE_ID_PATTERN };
