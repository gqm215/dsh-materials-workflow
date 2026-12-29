/**
 * DSH adapter: the nine raw ToolDefinitions (spec §5.10, §5.6, §5.9, §6.2, §6.7).
 *
 * materials_start / materials_status / materials_submit / materials_approve /
 * materials_revise / materials_resume / materials_task / materials_ledger /
 * materials_verify
 *
 * Every definition is a RAW ToolDefinition (no @deepseek-ai/* imports):
 *   - `parameters` is a JSON Schema object using only the keywords the DSH
 *     tool-schema subset supports (type/oneOf/properties/required/
 *     additionalProperties/items/enum/const/description/title/default/examples);
 *   - `output.schema` stays `{type:'object', additionalProperties:true, …}`
 *     with a required `text: string`;
 *   - inputs are validated MANUALLY at the top of every execute (raw tools do
 *     not validate for us): unknown keys/types/ranges are rejected;
 *   - the workspace comes from `exec.agent` + `workingDirectory` (never
 *     process.cwd); remote exec hosts are rejected; the Actor is built only
 *     from the Host execution context and can never be supplied by the model;
 *   - expected failures return `{ok:false, code, message, hint?, details?, text}`
 *     (no unhandled throws); only internal bugs are reported as INTERNAL_ERROR;
 *   - every result carries stable Chinese `text` plus a JSON-safe `structured`
 *     projection (rendered to the model as a second text block).
 */
import { MaterialsError, errorToToolResult } from '../errors.js';
import { nowIso } from '../time.js';
import { loadDefinitions } from '../definitions/registry.js';
import { assessIntake } from '../requirement/intake.js';
import {
  recordNlIdempotency,
  invocationFromRequest,
  readCommandRequestFile,
  updateCommandRequestFile,
} from '../requirement/materialize.js';
import {
  startRun,
  getRunStatus,
  listRuns,
  submitStage,
  approveStage,
  reviseRequirement,
  resumeRun,
  verifyAction,
} from '../run/index.js';
import {
  actorFromHost,
  resolveWorkspaceForTool,
} from './workspace.js';
import { readSessionAuthority } from './authority.js';
import { createAskHumanAdapter } from './approval.js';
import { BUILTIN_COMMAND_NAMES } from './commands.js';
import {
  validateStartArgs,
  validateStatusArgs,
  validateSubmitArgs,
  validateApproveArgs,
  validateReviseArgs,
  validateResumeArgs,
  validateTaskArgs,
  validateLedgerArgs,
  validateVerifyArgs,
  TASK_ACTION_VALUES,
  LEDGER_ACTION_VALUES,
  VERIFY_ACTION_VALUES,
} from './args.js';

/* ========================================================================== */
/* Shared helpers                                                             */
/* ========================================================================== */

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** JSON-safe clone (drops undefined, strips non-JSON values) for canonical output. */
export function jsonSafe(value) {
  if (value === undefined) return null;
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return String(value);
  }
}

/** Build a structured tool error result (+ Chinese text with [code] and hint). */
export function toolError(code, message, hint, details) {
  const out = { ok: false, code: typeof code === 'string' && code ? code : 'INVALID_ARGUMENT', message: String(message ?? '未知错误') };
  if (typeof hint === 'string' && hint !== '') out.hint = hint;
  if (details !== undefined) out.details = jsonSafe(details);
  out.text = `[${out.code}] ${out.message}${out.hint ? `；${out.hint}` : ''}`;
  return out;
}

export function errorResultFrom(err) {
  if (err instanceof MaterialsError || (err && err.isMaterialsError === true)) {
    const base = errorToToolResult(err);
    const out = { ok: false, code: base.code, message: base.message, text: base.text };
    if (base.hint !== undefined) out.hint = base.hint;
    if (err.details !== undefined) out.details = jsonSafe(err.details);
    return out;
  }
  const message = err?.message ?? String(err);
  return toolError('INTERNAL_ERROR', `内部错误：${message}`, '请重试；若持续失败请保留错误信息并报告（引擎状态仍以工作区文件为准）');
}

function renderFailedChecks(checks, limit = 12) {
  const failed = (Array.isArray(checks) ? checks : []).filter((c) => c && c.ok === false);
  const lines = [];
  for (const c of failed.slice(0, limit)) {
    const name = c.type ?? c.checkId ?? 'check';
    const failures = Array.isArray(c.failures) && c.failures.length > 0
      ? c.failures.map((f) => `[${f.code ?? 'CHECK_FAILED'}] ${f.message ?? ''}`).join('；')
      : (c.detail ?? '未通过');
    lines.push(`- ${name}${c.checkId ? `（${c.checkId}）` : ''}：${failures}`);
  }
  if (failed.length > limit) lines.push(`- …其余 ${failed.length - limit} 项失败检查见 structured.failedChecks`);
  return lines.join('\n');
}

function renderNextActions(actions) {
  const list = Array.isArray(actions) ? actions.filter((a) => a && typeof a === 'object') : [];
  return list.map((a) => {
    const tool = a.tool ?? a.action ?? 'next';
    const args = a.args !== undefined ? JSON.stringify(a.args) : '';
    return `- ${tool} ${args}${a.reason ? ` — ${a.reason}` : ''}`;
  }).join('\n');
}

const ACCEPTANCE_LABEL = Object.freeze({ met: '达成', partial: '部分达成', unmet: '未达成' });

/**
 * Completion disclosure required by spec §6.6.3: on a completed run the output
 * text must name the deliverable path + sha256, proof report path,
 * acceptanceMet, unmet acceptance, open/accepted gaps, humanApproval and the
 * independent verification summary — never just "completed".
 */
export function completionDisclosure(view) {
  if (!view || view.status !== 'completed') return '';
  const out = view.outcome ?? {};
  const del = view.deliverable ?? {};
  const gaps = view.gaps ?? {};
  const ev = view.evidence ?? {};
  const tasks = Array.isArray(view.verification?.tasks) ? view.verification.tasks : [];
  const passCount = tasks.filter((t) => t.verdict === 'pass').length;
  const nonPass = tasks.filter((t) => t.verdict && t.verdict !== 'pass');
  const acc = out.acceptance ?? {};
  const lines = [];
  lines.push('完成披露：');
  lines.push(`- 交付物：${del.path ?? `deliverables/${view.runId}/${del.file ?? '?'}`}（sha256 ${del.sha256 ?? out.deliverableSha256 ?? '?'}，${del.bytes ?? '?'} bytes）`);
  lines.push(`- 证明报告：${ev.dir ?? out.evidenceDir ?? `evidence/${view.runId}`}/report.md（证据 status=${ev.status ?? '?'}，generatedFromRevision=${ev.generatedFromRevision ?? '?'}）`);
  lines.push(`- 验收：acceptanceMet=${out.acceptanceMet === true}（达成 ${acc.met ?? '?'} / 部分达成 ${acc.partial ?? '?'} / 未达成 ${acc.unmet ?? '?'}）`);
  lines.push(`- humanApproval：${out.humanApproval ?? '?'}`);
  lines.push(`- 缺口：open=${gaps.open ?? 0}，accepted=${gaps.accepted ?? 0}，resolved=${gaps.resolved ?? 0}${Array.isArray(out.acceptedGapIds) && out.acceptedGapIds.length > 0 ? `；acceptedGapIds=${out.acceptedGapIds.join(', ')}` : ''}`);
  lines.push(`- 独立验证：${passCount}/${tasks.length} 个验证任务 verdict=pass${nonPass.length > 0 ? `；未通过：${nonPass.map((t) => `${t.id}(${t.verdict ?? '?'})`).join(', ')}` : ''}`);
  if (out.acceptanceMet !== true) {
    lines.push('- 注意：存在未达成/部分达成的验收项；未达成清单与缺口影响详见 50_final/traceability.json、最终审批卡与证明报告，未达成项不计为已达成。');
  }
  if (out.humanApproval !== 'approved') {
    lines.push(`- 注意：humanApproval=${out.humanApproval ?? '?'}（非人工审批路径，报告顶部应披露）。`);
  }
  lines.push('- 已知限制：验证为同模型不同会话的角色隔离评审（非进程/代码隔离）；语义判断属模型评审，确定性哈希/闸门/clean 检查为引擎重算；详见证明报告 limitations。');
  return lines.join('\n');
}

function slimFailedChecks(checks) {
  return (Array.isArray(checks) ? checks : []).filter((c) => c && c.ok === false).map((c) => ({
    checkId: c.checkId ?? null,
    type: c.type ?? null,
    stageId: c.stageId ?? null,
    ok: false,
    detail: c.detail ?? null,
    failures: Array.isArray(c.failures) ? c.failures.map((f) => ({ code: f.code ?? 'CHECK_FAILED', message: f.message ?? '' })) : [],
  }));
}

/* ========================================================================== */
/* Output schema / render                                                     */
/* ========================================================================== */

/** Output schema: only the supported subset; open object so any stable JSON is valid. */
export const TOOL_OUTPUT = Object.freeze({
  schema: {
    type: 'object',
    additionalProperties: true,
    properties: {
      ok: { type: 'boolean' },
      text: { type: 'string' },
      structured: { type: 'object', additionalProperties: true },
    },
    required: ['text'],
  },
  render: (_args, value) => {
    const blocks = [{ type: 'text', text: typeof value?.text === 'string' ? value.text : '' }];
    if (value && value.structured !== undefined && value.structured !== null) {
      blocks.push({ type: 'text', text: `\n结构化结果（JSON）：\n${JSON.stringify(value.structured, null, 2)}` });
    }
    return blocks;
  },
});

/* ========================================================================== */
/* Input schemas (JSON Schema subset supported by DSH)                        */
/* ========================================================================== */

const START_PARAMETERS = {
  type: 'object',
  properties: {
    commandRequestId: { type: 'string', description: '由 /materials 或其它斜杠命令写入 .intake/<requestId>.json 后给出的命令请求 id；命令路径必须原样传入，flags/nlPrompt/--yes 以请求文件为权威。' },
    source: { type: 'string', enum: ['nl', 'command'], description: "纯自然语言路径传 'nl'（默认）；命令路径请改传 commandRequestId。" },
    candidate: {
      type: 'object',
      additionalProperties: false,
      description: '仅填从权威用户话语/权威回答确定的字段；不要用预设/引擎默认充数。未知键会被引擎拒绝（INVALID_CANDIDATE）。',
      properties: {
        preset: { type: 'string', description: '预设或流程 id（纯 NL 时须在权威文本中字面出现才接地）' },
        title: { type: 'string' },
        mode: { type: 'string', enum: ['faithful', 'synthesize', 'expand'] },
        operations: { type: 'array', items: { type: 'string' }, description: '七算子非空子集：understand/organize/induce/refine/expand/digest/explain' },
        format: { type: 'string', enum: ['md', 'docx', 'pptx', 'pdf', 'html'] },
        structure: { type: 'array', items: { type: 'string' }, description: '结构条目（目录/章节）；须出现在权威文本的引号片段或「结构/目录/章节…」明确片段中' },
        sources: { type: 'array', items: { type: 'string' }, description: '来源目录（相对工作区）；须在权威文本中作为路径 token 出现' },
        acceptance: { type: 'array', items: { type: 'string' }, description: '验收标准；须出现在权威文本的引号片段或「验收标准/验收/要求…」明确片段中' },
        audience: { type: 'string' },
        language: { type: 'string' },
        minChars: { type: 'integer' },
        depth: { type: 'string', enum: ['overview', 'standard', 'deep'] },
        granularity: { type: 'string', enum: ['brief', 'standard', 'detailed'] },
        parameters: { type: 'object', additionalProperties: true },
      },
    },
    provenance: {
      type: 'object',
      additionalProperties: true,
      description: "模型只标 {source:'nl'|'user_answer', evidence:{quote: '权威文本中的非空引文'}}；flag/preset/default 由引擎计算。不读模型自报 confidence/conflicts。",
    },
    answers: {
      type: 'array',
      items: { type: 'object', additionalProperties: true },
      description: '对 pendingQuestions 的转写 [{field, value, questionId?}]；是否采信由引擎对照 Host 提供的权威回答（会话日志/ask_user_question 持久化回答）判定；模型自附 quote 不作权威。',
    },
  },
  additionalProperties: false,
};

const STATUS_PARAMETERS = {
  type: 'object',
  properties: {
    run: { type: 'string', description: 'runId。省略时取 owner 为当前会话的最近 active run；没有则返回 NO_ACTIVE_RUN 并列出全部 run。' },
    detail: {
      oneOf: [{ type: 'boolean' }, { type: 'string', enum: ['summary', 'full'] }],
      description: 'true/full=完整视图（默认）；false/summary=精简文本。',
    },
  },
  additionalProperties: false,
};

const SUBMIT_PARAMETERS = {
  type: 'object',
  properties: {
    run: { type: 'string', description: '可选 runId；省略时取 owner 为当前会话的最近 active run。' },
    stage: { type: 'string', description: '当前阶段 id（必填；必须与 state 当前阶段一致，如 extract/corpus/plan/draft/render/verify/publish）。' },
    expectedRevision: { type: 'integer', description: '期望的 state.revision（必填，CAS；不一致 → STALE_STATE 且无副作用）。' },
    summary: { type: 'string', description: '本次提交的一句话说明（必填、非空）。' },
    requestId: { type: 'string', description: '可选幂等键；同 requestId 重放返回已记录结果，不重复推进。' },
  },
  required: ['stage', 'expectedRevision', 'summary'],
  additionalProperties: false,
};

const APPROVE_PARAMETERS = {
  type: 'object',
  properties: {
    run: { type: 'string', description: '可选 runId；省略时取 owner 为当前会话的最近 active run。' },
    stage: { type: 'string', description: '可选阶段 id 守卫；若给则必须等于当前审批阶段/当前阶段。' },
    expectedRevision: { type: 'integer', description: '期望的 state.revision（必填，CAS）。' },
    requestId: { type: 'string', description: '可选幂等键。' },
  },
  required: ['expectedRevision'],
  additionalProperties: false,
};

const REVISE_PARAMETERS = {
  type: 'object',
  properties: {
    run: { type: 'string', description: '可选 runId；省略时取 owner 为当前会话的最近 active run。' },
    expectedRevision: { type: 'integer', description: '期望的 state.revision（必填，CAS）。' },
    changes: { type: 'object', additionalProperties: true, description: '要修订的需求字段补丁（如 mode/operations/deliverable.format/structure/acceptance/sources/audience/language/depth/granularity/parameters 等）；不得加新来源或改目录。' },
    reason: { type: 'string', description: '修订原因（必填，非空）。' },
    requestId: { type: 'string', description: '可选幂等键。' },
  },
  required: ['expectedRevision', 'changes', 'reason'],
  additionalProperties: false,
};

const RESUME_PARAMETERS = {
  type: 'object',
  properties: {
    run: { type: 'string', description: 'runId（必填；materials_resume 不省略 run）。' },
    expectedRevision: { type: 'integer', description: '可选期望 revision；给则必须匹配。' },
  },
  required: ['run'],
  additionalProperties: false,
};

const TASK_PARAMETERS = {
  type: 'object',
  properties: {
    run: { type: 'string', description: '可选 runId；省略时取 owner 为当前会话的最近 active run。' },
    action: { type: 'string', enum: [...TASK_ACTION_VALUES], description: 'create（仅 owner，plan 阶段或已批准 change 重确认后、verify 前）/ reopen（仅 owner）/ claim / heartbeat / complete / fail / release / status。' },
    tasks: {
      type: 'array',
      items: { type: 'object', additionalProperties: true },
      description: 'create 批量任务定义：[{ref?, kind: extract|analyze|write|review|custom, role: producer|reviewer, title, description?, stageId, blockedBy?, blockedByRefs?, covers?, outputContract:{artifacts:[], checks?, minChars?}, maxAttempts?}]；不允许 kind:verify/role:verifier（验证任务由引擎物化）。',
    },
    taskId: { type: 'string', description: '任务 id（T-0001…）；reopen/claim/heartbeat/complete/fail/release 必填（claim 省略时取首个 ready producer 任务）。' },
    summary: { type: 'string', description: 'complete 的结果摘要（也可放在 result.summary）/ fail 的原因（也可用 reason）。' },
    result: { type: 'object', additionalProperties: true, description: 'complete 的结果对象（summary 等）。' },
    reason: { type: 'string', description: 'fail 的失败原因。' },
    leaseMs: { type: 'integer', description: '可选租约毫秒数（默认 600000）。' },
  },
  required: ['action'],
  additionalProperties: false,
};

const LEDGER_KEY_SCHEMA = {
  run: { type: 'string', description: '可选 runId；省略时取 owner 为当前会话的最近 active run。' },
  action: { type: 'string', enum: [...LEDGER_ACTION_VALUES], description: 'summary/next/trace-get/check（只读）；enumerate/mark/mark-bulk/gap-add/gap-resolve/gap-accept/conflict-resolve/conflict-sync/authority-sync（写；记 actor 入 producerSessionIds）。' },
  limit: { type: 'integer', description: 'next 返回的待处理单元上限（默认 20，最大 200）。' },
  mode: { type: 'string', enum: ['draft', 'final'], description: 'trace-get 读取的追踪矩阵（默认 draft）。' },
  unitId: { type: 'string' },
  id: { type: 'string', description: '通用 id 别名（unit/gap/conflict，按 action 解释）。' },
  state: { type: 'string', description: "mark 的目标单元状态：used|cited|uncertain|failed|excluded（或 'to'）。" },
  to: { type: 'string', description: 'state 的别名。' },
  reason: { type: 'string', description: 'mark 的原因/理由；excluded 需理由白名单。' },
  refs: { type: 'array', items: { type: 'string' }, description: 'mark 的 claim id 引用。' },
  claimId: { type: 'string' },
  claimIds: { type: 'array', items: { type: 'string' } },
  artifact: { type: 'string', description: 'mark（used/cited）的产物路径（run 相对）。' },
  location: { type: 'string', description: 'mark（used/cited）的定位（标题/行号等）。' },
  evidence: { description: 'mark/gap-resolve 的证据（字符串、数组或对象）。', oneOf: [{ type: 'string' }, { type: 'array', items: {} }, { type: 'object', additionalProperties: true }] },
  gapId: { type: 'string' },
  gapIds: { type: 'array', items: { type: 'string' } },
  authority: { description: 'mark(excluded) 的裁定者类型（rule|human|merge）或权威对象。', oneOf: [{ type: 'string' }, { type: 'object', additionalProperties: true }] },
  marks: { type: 'array', items: { type: 'object', additionalProperties: true }, description: 'mark-bulk 的批量 mark 对象（每项含 unitId, state, reason, refs, artifact, location, evidence, authority, gapId…）；整批原子。' },
  items: { type: 'array', items: { type: 'object', additionalProperties: true } },
  updates: { type: 'array', items: { type: 'object', additionalProperties: true } },
  key: { type: 'string', description: 'gap-add 的幂等 key。' },
  kind: { type: 'string', description: 'gap-add 的缺口 kind。' },
  severity: { type: 'string', description: 'gap-add 的严重级别（blocking|major|minor|note）。' },
  unitIds: { type: 'array', items: { type: 'string' } },
  sourceIds: { type: 'array', items: { type: 'string' } },
  requirementIds: { type: 'array', items: { type: 'string' } },
  impact: { type: 'string' },
  description: { type: 'string', description: 'impact 的别名。' },
  disclosure: { type: 'string' },
  origin: { type: 'string' },
  resolution: { type: 'object', additionalProperties: true, description: 'gap-resolve 的解决说明（{resolution, evidence}）或 conflict-resolve 的裁定对象。' },
  note: { type: 'string', description: 'gap-accept / conflict-resolve 的说明。' },
  conflictId: { type: 'string' },
  by: { type: 'string', description: 'conflict-resolve 的裁定者：rule|human|merge。' },
  winner: { type: 'string' },
  rationale: { type: 'string' },
  resultClaimId: { type: 'string' },
  mergeRule: { type: 'string' },
};

const LEDGER_PARAMETERS = {
  type: 'object',
  properties: LEDGER_KEY_SCHEMA,
  required: ['action'],
  additionalProperties: false,
};

const VERIFY_PARAMETERS = {
  type: 'object',
  properties: {
    run: { type: 'string', description: 'runId（必填；materials_verify 不省略 run，缺失 → RUN_REQUIRED）。' },
    action: { type: 'string', enum: [...VERIFY_ACTION_VALUES], description: 'next（取下一个可认领 VT）/ claim（认领，仅非 owner、非 producer；成功即记入 verifierSessionIds）/ submit（仅 claim 会话提交规范化报告）/ status（只读）。' },
    taskId: { type: 'string', description: '验证任务 id（VT-001…）；claim/submit 必填。' },
    report: { type: 'object', additionalProperties: true, description: '验证报告对象（materials-workflow/verification-report@2）；submit 必填。报告只经工具参数提交，不要写文件冒充。' },
  },
  required: ['run', 'action'],
  additionalProperties: false,
};

/* ========================================================================== */
/* materials_start                                                            */
/* ========================================================================== */

function mergeNext(assessmentNext, startedNext, runId) {
  const a = isPlainObject(assessmentNext) ? assessmentNext : null;
  const b = isPlainObject(startedNext) ? startedNext : null;
  if (!a && !b) return null;
  if (!a) return { ...b, args: { ...(b.args ?? {}), run: runId } };
  if (!b) return { ...a, ...(isPlainObject(a.args) ? { args: { ...a.args, run: a.args.run ?? runId } } : {}) };
  return { ...a, ...b, args: { ...(isPlainObject(a.args) ? a.args : {}), ...(isPlainObject(b.args) ? b.args : {}), run: runId } };
}

function renderPendingList(pendingQuestions) {
  const rows = [];
  for (const q of Array.isArray(pendingQuestions) ? pendingQuestions : []) {
    if (!q || typeof q !== 'object') continue;
    const bits = [];
    if (q.reason) bits.push(q.reason);
    if (q.field) bits.push(`字段 ${q.field}`);
    rows.push(`${rows.length + 1}. ${q.question ?? q.id ?? '（待确认项）'}${bits.length ? `（${bits.join('，')}）` : ''}`);
    if (Array.isArray(q.options) && q.options.length > 0) rows.push(`   - 可选：${q.options.join(' / ')}`);
  }
  return rows.join('\n');
}

async function runStart(ctx, rawArgs, exec, deps) {
  const a = validateStartArgs(rawArgs);
  const wsInfo = await resolveWorkspaceForTool(ctx, exec.agent, exec.signal);
  const actor = actorFromHost(exec, { source: 'tool' });
  const workspace = wsInfo.workspace;
  const clock = deps.clock;
  const commandRequestId = a.commandRequestId ?? null;

  let defs;
  try {
    defs = await loadDefinitions(workspace);
  } catch (err) {
    return errorResultFrom(err);
  }

  // A8: read the real host user utterance + host-persisted ask_user_question
  // answers from the DSH session log. For the command path the authoritative
  // text is request.nlPrompt (inside intake); still pass the persisted answers.
  const sessionAuthority = await readSessionAuthority(exec.agent, { callId: exec.callId ?? null });
  const authority = {
    utterance: commandRequestId ? null : (sessionAuthority.utterance ?? null),
    answers: Array.isArray(sessionAuthority.answers) ? sessionAuthority.answers : [],
    source: commandRequestId ? 'none' : (sessionAuthority.authority === 'session-log' ? 'session-log' : 'none'),
  };
  const ownerSessionId = actor.sessionId;
  const input = {
    source: commandRequestId ? 'command' : (a.source === 'command' ? 'command' : 'nl'),
    authority,
    ownerSessionId,
    ...(commandRequestId ? { commandRequestId } : {}),
    ...(a.candidate !== undefined ? { candidate: a.candidate } : {}),
    ...(a.provenance !== undefined ? { provenance: a.provenance } : {}),
    ...(a.answers !== undefined ? { answers: a.answers } : {}),
  };

  let assessment;
  try {
    assessment = await assessIntake(workspace, defs, input, { ownerSessionId, ...(clock ? { clock } : {}) });
  } catch (err) {
    return errorResultFrom(err);
  }

  const status = assessment?.status ?? 'error';
  // Intake replay for a command request does not carry `authority`; the
  // command path's authoritative text is always request.nlPrompt, so report
  // 'request' for every non-error command-path outcome (including replay).
  let authorityName = assessment?.authority ?? (commandRequestId ? 'request' : 'unavailable');
  if (commandRequestId && status !== 'error') authorityName = 'request';
  if (status === 'error' && assessment?.authority === undefined) authorityName = 'unavailable';
  const authorityUnavailable = authorityName === 'unavailable';
  const cardText = assessment?.cardText ?? assessment?.requirementCard?.markdown ?? '';
  const pendingQuestions = Array.isArray(assessment?.pendingQuestions) ? assessment.pendingQuestions : [];
  const warnings = Array.isArray(assessment?.warnings) ? assessment.warnings : [];
  const blockers = Array.isArray(assessment?.blockers) ? assessment.blockers : [];
  const warningText = warnings.length > 0
    ? `\n\n警告（不阻断启动，但需在需求卡/报告中披露）：\n${warnings.map((w) => `- ${w.code ? `[${w.code}] ` : ''}${w.message ?? JSON.stringify(w)}`).join('\n')}`
    : '';
  const authorityNote = authorityUnavailable
    ? '\n\n注意（A8）：未能从 DSH 会话日志读取本次工具调用前最近一条真实 user 消息（authorityUnavailable=true）。纯 NL 路径不会创建运行，只能 preview/needs_input；请在会话中直接说明需求后重试，或改用带 --yes 的 `/materials …` 命令。模型自报的 userUtterance 不作权威。'
    : '';

  if (status === 'error') {
    const err = assessment?.error ?? { code: 'INTAKE_ERROR', message: '启动请求未通过', hint: null };
    const base = toolError(err.code ?? 'INTAKE_ERROR', err.message ?? '启动请求未通过', err.hint ?? undefined, err.details);
    return {
      ...base,
      status: 'error',
      authority: authorityName,
      authorityUnavailable,
      blockers,
      pendingQuestions,
      warnings,
      next: assessment?.next ?? null,
      structured: jsonSafe({
        status: 'error', code: base.code, message: base.message, hint: base.hint ?? null,
        authority: authorityName, authorityUnavailable, blockers, pendingQuestions, warnings,
        next: assessment?.next ?? null,
      }),
      text: `${base.text}${renderPendingList(pendingQuestions.filter((q) => q && q.required !== false)) ? `\n\n待确认：\n${renderPendingList(pendingQuestions.filter((q) => q && q.required !== false))}` : ''}${warningText}`,
    };
  }

  if (status === 'preview' || status === 'needs_input') {
    const next = assessment?.next ?? null;
    const lines = [cardText];
    if (status === 'preview') {
      lines.push('\n这是预览：尚未创建任何运行、未写入 requirements/deliverables/evidence。确认启动请重新发送带 --yes 的同一命令（--yes 仅同意创建运行，不跳过需求/计划/最终确认门）。');
    } else {
      const required = pendingQuestions.filter((q) => q && q.required !== false);
      if (required.length > 0) {
        lines.push('\n未创建运行：请把下列待确认问题转述给用户；收到权威回答后，将转写放入 answers 再次调用 materials_start（或让用户改用带 --yes 的完整命令）。');
        lines.push(renderPendingList(required));
      }
    }
    lines.push(authorityNote);
    if (warningText) lines.push(warningText);
    if (isPlainObject(next) && isRenderableNext(next)) lines.push(`\n下一步提示：${renderNextActions([next])}`);
    const text = lines.filter((l) => typeof l === 'string' && l !== '').join('\n');
    return {
      ok: true,
      status,
      runId: null,
      replayed: false,
      authority: authorityName,
      authorityUnavailable,
      canStart: false,
      canStartHighConfidence: assessment?.canStartHighConfidence === true,
      pendingQuestions,
      warnings,
      blockers,
      next,
      proposedReqId: assessment?.proposedReqId ?? null,
      requirementCard: assessment?.requirementCard ?? null,
      text,
      structured: jsonSafe({
        status, runId: null, replayed: false, authority: authorityName, authorityUnavailable,
        proposedReqId: assessment?.proposedReqId ?? null,
        preset: assessment?.preset ?? null, workflow: assessment?.workflow ?? null,
        canStartHighConfidence: assessment?.canStartHighConfidence === true,
        pendingQuestions, warnings, blockers, next,
      }),
    };
  }

  // ---------------- started ----------------
  if (assessment.replayed === true) {
    const runId = assessment.runId ?? null;
    const next = mergeNext(assessment.next, null, runId);
    const lines = [cardText];
    lines.push(`\n---\n幂等重放：该请求此前已创建 run ${runId}（replayed:true），本次未重复创建；原运行保持不变。`);
    if (next) lines.push(`下一步：${renderNextActions([next])}`);
    if (warningText) lines.push(warningText);
    return {
      ok: true,
      status: 'started',
      runId,
      replayed: true,
      authority: authorityName,
      authorityUnavailable: false,
      next,
      nextActions: isPlainObject(next) ? [next] : [],
      pendingQuestions: [],
      warnings,
      text: lines.filter(Boolean).join('\n'),
      structured: jsonSafe({
        status: 'started', runId, replayed: true, authority: authorityName, authorityUnavailable: false,
        preset: assessment?.preset ?? null, workflow: assessment?.workflow ?? null,
        next, nextActions: isPlainObject(next) ? [next] : [], pendingQuestions: [], warnings,
      }),
    };
  }

  // Start the run through the runtime (the ONLY writer of requirements/ and run state).
  let request = null;
  if (commandRequestId) {
    try {
      request = await readCommandRequestFile({ workspace, workDir: '_dsh', requestId: commandRequestId });
    } catch {
      request = null;
    }
  }
  const startInput = {
    requirement: assessment.requirement,
    definitions: defs,
    reqId: assessment.proposedReqId ?? assessment.runId ?? undefined,
    idempotencyKey: assessment.idempotencyKey ?? commandRequestId ?? null,
    source: assessment.source ?? (commandRequestId ? 'command' : 'nl'),
    commandRequestId: commandRequestId ?? null,
    authority: assessment.authority ?? 'none',
    ...(request
      ? {
          invocation: invocationFromRequest(request),
          flags: request.flags ?? null,
          nlPrompt: request.nlPrompt ?? null,
        }
      : { nlPrompt: null }),
    candidate: a.candidate ?? null,
    provenance: assessment.provenance ?? null,
    answers: a.answers ?? null,
    userUtterance: commandRequestId ? null : (authority.utterance ?? null),
    evidence: {
      authority: {
        source: authority.source,
        utteranceSeq: sessionAuthority.utteranceSeq ?? null,
        answers: authority.answers,
        answerSources: sessionAuthority.answerSources ?? [],
      },
    },
  };
  let started;
  try {
    started = await startRun(workspace, startInput, actor, clock ? { clock } : {});
  } catch (err) {
    return errorResultFrom(err);
  }
  const runId = started.runId;
  const warningsOut = [...warnings];
  const now = nowIso(clock);

  // Post-start bookkeeping (engine state is already durable; bookkeeping failures are warnings).
  if (commandRequestId) {
    try {
      await updateCommandRequestFile({
        workspace,
        workDir: '_dsh',
        requestId: commandRequestId,
        patch: { status: 'started', runId, startedAt: now, startedRevision: started.revision ?? null, startedBy: actor.sessionId, wake: { ...(request?.wake ?? {}), ok: true, error: null } },
        ...(clock ? { clock } : {}),
      });
    } catch (err) {
      warningsOut.push({ code: 'COMMAND_REQUEST_UPDATE_WARNING', message: `run 已启动，但回写 .intake 请求状态失败（${err?.message ?? String(err)}）；重发同一命令可能重新走幂等重放` });
    }
  } else {
    try {
      await recordNlIdempotency({
        workspace,
        workDir: '_dsh',
        key: assessment.idempotencyKey,
        keyHash: assessment.keyHash,
        candidateHash: assessment.candidateHash,
        runId,
        preset: assessment.preset ?? null,
        workflow: assessment.workflow ?? null,
        ...(clock ? { clock } : {}),
      });
    } catch (err) {
      warningsOut.push({ code: 'NL_IDEMPOTENCY_WARNING', message: `run 已启动，但记录纯 NL 幂等索引失败（${err?.message ?? String(err)}）；同一话语再次调用可能无法重放` });
    }
  }

  const view = started.view ?? null;
  const next = mergeNext(assessment.next, started.next ?? view?.next ?? null, runId);
  const nextActions = Array.isArray(view?.nextActions) && view.nextActions.length > 0 ? view.nextActions : (isPlainObject(next) ? [next] : []);
  const replayed = started.replayed === true;
  const lines = [cardText];
  lines.push('\n---');
  lines.push(replayed
    ? `启动结果：幂等重放，返回已有 run ${runId}（revision=${started.revision ?? '?'}，replayed:true）；未重复创建。`
    : `启动结果：已创建 run ${runId}（revision=${started.revision ?? 1}）；当前阶段 ${view?.currentStage?.id ?? '?'}（${view?.derivedState ?? '?'}）。`);
  if (started.manifest) lines.push(`来源清单：已登记 ${Array.isArray(started.manifest) ? started.manifest.length : started.manifest} 个来源文件（冻结哈希见 00_intake/manifest.jsonl）。`);
  if (isPlainObject(next)) lines.push(`下一步：${renderNextActions([next])}`);
  if (nextActions.length > 1 || (nextActions.length === 1 && isPlainObject(next) && nextActions[0] !== next)) {
    const extra = renderNextActions(nextActions);
    if (extra) lines.push(`可用动作：\n${extra}`);
  }
  if (started.evidenceWarning) lines.push(`证据提示：${started.evidenceWarning}`);
  if (warningsOut.length > 0) lines.push(`\n警告：\n${warningsOut.map((w) => `- ${w.code ? `[${w.code}] ` : ''}${w.message ?? JSON.stringify(w)}`).join('\n')}`);
  return {
    ok: true,
    status: 'started',
    runId,
    replayed,
    revision: started.revision ?? null,
    authority: authorityName,
    authorityUnavailable: false,
    next,
    nextActions,
    pendingQuestions: [],
    warnings: warningsOut,
    manifestCount: Array.isArray(started.manifest) ? started.manifest.length : (typeof started.manifest === 'number' ? started.manifest : null),
    text: lines.filter(Boolean).join('\n'),
    structured: jsonSafe({
      status: 'started', runId, replayed, revision: started.revision ?? null,
      authority: authorityName, authorityUnavailable: false,
      preset: assessment.preset ?? null, workflow: assessment.workflow ?? null,
      currentStage: view?.currentStage ?? null, derivedState: view?.derivedState ?? null,
      next, nextActions, pendingQuestions: [], warnings: warningsOut, blockers: [],
    }),
  };
}

function isRenderableNext(next) {
  return typeof next.action === 'string' || typeof next.tool === 'string' || typeof next.hint === 'string';
}

/* ========================================================================== */
/* materials_status                                                           */
/* ========================================================================== */

function listRunsText(runs) {
  const list = Array.isArray(runs) ? runs : [];
  if (list.length === 0) return '当前工作区尚无 run。';
  return list.map((r) => {
    const state = r.unreadable ? 'unreadable' : r.legacy ? 'legacy' : r.status;
    return `- ${r.runId}：${state}${r.derivedState ? `（${r.derivedState}）` : ''}${r.currentStage ? `，阶段=${r.currentStage}` : ''}${r.ownerSessionId ? `，owner=${r.ownerSessionId}` : ''}${r.revision !== undefined && r.revision !== null ? `，revision=${r.revision}` : ''}`;
  }).join('\n');
}

function statusStructured(view, { summary = false } = {}) {
  const core = {
    runId: view.runId,
    revision: view.revision,
    dataRevisions: view.dataRevisions ?? null,
    status: view.status,
    derivedState: view.derivedState,
    currentStage: view.currentStage ?? null,
    next: view.next ?? null,
    nextActions: view.nextActions ?? [],
    lastFailure: view.lastFailure ?? null,
    reconfirm: view.reconfirm ?? null,
    gaps: view.gaps ?? null,
    verification: view.verification ?? null,
    evidence: view.evidence ?? null,
    outcome: view.outcome ?? null,
    deliverable: view.deliverable ?? null,
    reconfirmRequired: Boolean(view.reconfirm),
  };
  if (summary) return core;
  return {
    ...core,
    stage: view.stage ?? null,
    stages: Array.isArray(view.stages) ? view.stages.map((s) => ({ id: s.id, kind: s.kind, title: s.title ?? null, status: s.status, attempts: s.attempts ?? 0, lastOutcome: s.lastOutcome ?? null })) : [],
    lastChecks: view.lastChecks ?? [],
    confirmations: view.confirmations ?? null,
    ownerSessionId: view.ownerSessionId ?? null,
    ownershipHistory: view.ownershipHistory ?? [],
    actors: view.actors ?? null,
    budget: view.budget ?? null,
    hasHumanFinalGate: view.hasHumanFinalGate ?? null,
    requirement: view.requirement ?? null,
    workflow: view.workflow ?? null,
    preset: view.preset ?? null,
    deliverableDrift: view.deliverableDrift ?? null,
    boardSummary: view.boardSummary ?? null,
    ledgerSummary: view.ledgerSummary ?? null,
    approvalRecords: view.approvalRecords ?? [],
    changeRecords: view.changeRecords ?? [],
    recoveryPending: view.recoveryPending === true,
    ...(view.recoveryError ? { recoveryError: view.recoveryError } : {}),
  };
}

function statusText(view, { summary = false } = {}) {
  const lines = [view.text ?? `run ${view.runId}：revision=${view.revision}，status=${view.status}，派生状态=${view.derivedState}`];
  if (!summary) {
    const failed = (view.lastChecks ?? []).filter((c) => c && c.ok === false);
    if (failed.length > 0) {
      lines.push('', '最近一次失败检查：');
      lines.push(renderFailedChecks(failed));
    }
    if (view.lastFailure) lines.push('', `lastFailure：code=${view.lastFailure.code ?? '?'}，stage=${view.lastFailure.stageId ?? '?'}，summary=${view.lastFailure.summary ?? '（无）'}`);
    if (view.reconfirm) lines.push('', `待重确认：${view.reconfirm.reason ?? '变更'}（affects=${(view.reconfirm.affects ?? []).join(',')}）；submit 前需 materials_approve(gate=change)，或按差异卡调整。`);
    if (view.deliverableDrift && view.deliverableDrift.drifted === true) lines.push('', `警告：交付物漂移（${JSON.stringify(view.deliverableDrift)}）；evidence verify 将失败。`);
    const actions = view.nextActions ?? [];
    if (actions.length > 0) {
      lines.push('', 'nextActions：');
      lines.push(renderNextActions(actions));
    }
    if (view.status === 'completed') {
      const disclosure = completionDisclosure(view);
      if (disclosure) lines.push('', disclosure);
    }
  } else {
    if (view.next) lines.push(`下一步：${renderNextActions([view.next])}`);
    if (view.reconfirm) lines.push('待重确认：需 materials_approve(gate=change)。');
  }
  return lines.filter((l) => typeof l === 'string' && l !== '').join('\n');
}

async function runStatus(ctx, rawArgs, exec, deps) {
  const a = validateStatusArgs(rawArgs);
  const wsInfo = await resolveWorkspaceForTool(ctx, exec.agent, exec.signal);
  const actor = actorFromHost(exec, { source: 'tool' });
  const workspace = wsInfo.workspace;
  const clock = deps.clock;
  const summary = a.detail === false || a.detail === 'summary';
  const opts = clock ? { clock } : {};

  if (a.run !== undefined) {
    const view = await getRunStatus(workspace, { run: a.run }, opts);
    return statusResult(view, { summary });
  }
  const runs = await listRuns(workspace);
  const mine = (Array.isArray(runs) ? runs : [])
    .filter((r) => r && r.ownerSessionId === actor.sessionId && r.status === 'active' && !r.legacy && !r.unreadable)
    .sort((x, y) => String(y.updatedAt ?? '').localeCompare(String(x.updatedAt ?? '')) || String(y.runId).localeCompare(String(x.runId)));
  if (mine.length > 0) {
    const view = await getRunStatus(workspace, { run: mine[0].runId }, opts);
    return statusResult(view, { summary });
  }
  const text = [
    `[NO_ACTIVE_RUN] 当前会话没有活跃 run（owner=${actor.sessionId}）。`,
    '可传入 run 查看历史/其他会话的 run；或者用 /materials <preset|workflow> --yes … 启动新 run（或正常对话让模型调用 materials_start）。',
    '',
    '全部 run：',
    listRunsText(runs),
  ].join('\n');
  return {
    ok: false,
    code: 'NO_ACTIVE_RUN',
    message: '当前会话没有活跃 run（owner=当前会话）。',
    hint: '传入 run 查看指定 run；或启动新的 run（/materials … --yes 或 materials_start）',
    runs: jsonSafe(runs ?? []),
    count: Array.isArray(runs) ? runs.length : 0,
    text,
    structured: jsonSafe({ code: 'NO_ACTIVE_RUN', runs: runs ?? [], count: Array.isArray(runs) ? runs.length : 0 }),
  };
}

function statusResult(view, { summary = false } = {}) {
  const text = statusText(view, { summary });
  const structured = jsonSafe(statusStructured(view, { summary }));
  return {
    ok: view.ok !== false,
    runId: view.runId ?? null,
    revision: view.revision ?? null,
    status: view.status ?? null,
    derivedState: view.derivedState ?? null,
    currentStage: view.currentStage?.id ?? view.currentStage ?? null,
    next: view.next ?? null,
    nextActions: view.nextActions ?? [],
    ...(view.status === 'completed' ? { outcome: jsonSafe(view.outcome ?? null), deliverable: jsonSafe(view.deliverable ?? null) } : {}),
    text,
    structured,
  };
}

/* ========================================================================== */
/* materials_submit                                                           */
/* ========================================================================== */

async function runSubmit(ctx, rawArgs, exec, deps) {
  const a = validateSubmitArgs(rawArgs);
  const wsInfo = await resolveWorkspaceForTool(ctx, exec.agent, exec.signal);
  const actor = actorFromHost(exec, { source: 'tool' });
  const clock = deps.clock;
  const result = await submitStage(
    wsInfo.workspace,
    { run: a.run, stage: a.stage, expectedRevision: a.expectedRevision, summary: a.summary, ...(a.requestId ? { requestId: a.requestId } : {}) },
    actor,
    clock ? { clock } : {},
  );
  const view = result.view ?? null;
  const failed = Array.isArray(result.failedChecks) ? result.failedChecks : (Array.isArray(result.checks) ? result.checks.filter((c) => c && c.ok === false) : []);
  const next = result.next ?? view?.next ?? null;
  const nextActions = Array.isArray(view?.nextActions) && view.nextActions.length > 0 ? view.nextActions : (isPlainObject(next) ? [next] : []);
  const status = result.status ?? view?.status ?? null;
  const lines = [];
  lines.push(result.text ?? `阶段 ${a.stage} 提交${result.ok ? '成功' : '未通过'}（revision=${result.revision ?? '?'}）`);
  if (result.replayed === true) lines.push('（幂等重放：返回已记录的提交结果，未重复推进，未增加 attempts。）');
  if (failed.length > 0) {
    lines.push('', result.ok === false ? '未通过的检查：' : '失败检查：');
    lines.push(renderFailedChecks(failed));
  }
  if (result.code && result.ok === false) lines.push('', `失败代码：${result.code}`);
  if (result.publish && result.publish.ok === false) lines.push('', `发布失败代码：${result.publish.code ?? 'PUBLISH_FAILED'}；批准保留，修复后可 materials_submit({stage:'publish', expectedRevision:<当前 revision>, summary}) 重试。`);
  if (nextActions.length > 0) {
    lines.push('', '下一步：');
    lines.push(renderNextActions(nextActions));
  }
  if (status === 'completed' && view) {
    const disclosure = completionDisclosure(view);
    if (disclosure) lines.push('', disclosure);
  }
  const structured = jsonSafe({
    ok: result.ok === true,
    stage: result.stage ?? a.stage,
    runId: result.runId ?? view?.runId ?? null,
    revision: result.revision ?? null,
    status,
    replayed: result.replayed === true,
    ...(result.code ? { code: result.code } : {}),
    failedChecks: slimFailedChecks(failed),
    next,
    nextActions,
    ...(result.publish ? { publish: result.publish } : {}),
    ...(status === 'completed' ? { outcome: view?.outcome ?? null, deliverable: view?.deliverable ?? null, gaps: view?.gaps ?? null, verification: view?.verification ?? null, evidence: view?.evidence ?? null } : {}),
  });
  return {
    ok: result.ok === true,
    stage: result.stage ?? a.stage,
    runId: result.runId ?? view?.runId ?? null,
    revision: result.revision ?? null,
    status,
    replayed: result.replayed === true,
    ...(result.code ? { code: result.code } : {}),
    ...(failed.length > 0 ? { failedChecks: jsonSafe(failed) } : {}),
    next,
    nextActions,
    ...(result.publish ? { publish: jsonSafe(result.publish) } : {}),
    ...(status === 'completed' ? { outcome: jsonSafe(view?.outcome ?? null), deliverable: jsonSafe(view?.deliverable ?? null) } : {}),
    text: lines.filter((l) => typeof l === 'string' && l !== '').join('\n'),
    structured,
  };
}

/* ========================================================================== */
/* materials_approve                                                          */
/* ========================================================================== */

async function runApprove(ctx, rawArgs, exec, deps) {
  const a = validateApproveArgs(rawArgs);
  const clock = deps.clock;
  // Spec §2.6: no owning agent / no userQuestions service → APPROVAL_CHANNEL_UNAVAILABLE,
  // state unchanged. Check before resolving anything else.
  if (!exec?.agent || !exec.agent.session) {
    throw new MaterialsError('APPROVAL_CHANNEL_UNAVAILABLE', {
      message: '审批需要 owner 的 owning agent 与真人问答通道（未提供 exec.agent）；状态未改变',
      hint: '请由 owner 会话通过交互式 DSH 调用 materials_approve',
    });
  }
  if (!actorFromHost(exec, { source: 'tool' })) {
    throw new MaterialsError('APPROVAL_CHANNEL_UNAVAILABLE', { message: '审批需要宿主注入的会话身份；状态未改变' });
  }
  const uq = typeof ctx?.get === 'function' ? ctx.get('userQuestions') ?? null : null;
  // Do not pre-check `uq` here: runtime approveStage checks role/CAS/approval
  // applicability BEFORE calling askHuman, so a non-owner still gets
  // NOT_RUN_OWNER and a stale revision STALE_STATE; when the owner does reach
  // the question and no channel exists, createAskHumanAdapter throws
  // APPROVAL_CHANNEL_UNAVAILABLE and the run state stays unchanged.
  const wsInfo = await resolveWorkspaceForTool(ctx, exec.agent, exec.signal);
  const actor = actorFromHost(exec, { source: 'tool' });
  const askHuman = createAskHumanAdapter({ userQuestions: uq, agent: exec.agent, signal: exec.signal });
  const result = await approveStage(
    wsInfo.workspace,
    { run: a.run, ...(a.stage !== undefined ? { stage: a.stage } : {}), expectedRevision: a.expectedRevision, ...(a.requestId ? { requestId: a.requestId } : {}) },
    askHuman,
    actor,
    clock ? { clock } : {},
  );
  const view = result.view ?? null;
  const failed = Array.isArray(result.failedChecks) ? result.failedChecks : (Array.isArray(result.checks) ? result.checks.filter((c) => c && c.ok === false) : []);
  const next = result.next ?? view?.next ?? null;
  const nextActions = Array.isArray(view?.nextActions) && view.nextActions.length > 0 ? view.nextActions : (isPlainObject(next) ? [next] : []);
  const status = result.status ?? view?.status ?? null;
  const decisionLabel = result.decision === 'approve' ? '批准' : result.decision === 'reject' ? '驳回' : String(result.decision ?? '未记录');
  const lines = [];
  lines.push(`人工决定：${decisionLabel}（approvalId=${result.approvalId ?? '?'}，gate=${result.gate ?? '?'}${result.stageId ? `，stage=${result.stageId}` : ''}）。决定来自 userQuestions 固定选项的精确 id/label 映射（自由文本只作 note，不会批准）。`);
  lines.push(result.text ?? '');
  if (result.replayed === true) lines.push('（幂等重放：返回已记录的审批结果，未重复推进。）');
  if (result.action === 'reopen') {
    lines.push('', `已按流程 onReject 重开到阶段 ${result.reopen?.targetStageId ?? '?'}；请修复后重新提交/重验并再次审批。历史批准记录与事件保留。`);
  }
  if (result.action === 'keep-reconfirm') {
    lines.push('', '重确认被驳回：reconfirm 保持；请用 materials_revise 调整需求/计划后再 materials_approve(gate=change)。');
  }
  if (failed.length > 0) {
    lines.push('', result.ok === false ? '发布/审批未完成，失败检查：' : '失败检查：');
    lines.push(renderFailedChecks(failed));
  }
  if (result.code && result.ok === false) lines.push('', `失败代码：${result.code}${result.approvalRecorded ? '（审批已记录；发布未完成，修复后由 owner 调用 materials_submit stage=publish 重试）' : ''}`);
  if (nextActions.length > 0) {
    lines.push('', '下一步：');
    lines.push(renderNextActions(nextActions));
  }
  if (status === 'completed' && view) {
    const disclosure = completionDisclosure(view);
    if (disclosure) lines.push('', disclosure);
  }
  const structured = jsonSafe({
    ok: result.ok === true,
    decision: result.decision ?? null,
    gate: result.gate ?? null,
    stageId: result.stageId ?? null,
    runId: result.runId ?? view?.runId ?? null,
    approvalId: result.approvalId ?? null,
    revision: result.revision ?? null,
    replayed: result.replayed === true,
    status,
    ...(result.code ? { code: result.code } : {}),
    ...(result.approvalRecorded ? { approvalRecorded: true } : {}),
    ...(result.action ? { action: result.action } : {}),
    ...(result.reopen ? { reopen: result.reopen } : {}),
    ...(result.reconfirm !== undefined ? { reconfirm: result.reconfirm } : {}),
    failedChecks: slimFailedChecks(failed),
    next,
    nextActions,
    ...(status === 'completed' ? { outcome: view?.outcome ?? null, deliverable: view?.deliverable ?? null, gaps: view?.gaps ?? null, verification: view?.verification ?? null, evidence: view?.evidence ?? null } : {}),
  });
  return {
    ok: result.ok === true,
    decision: result.decision ?? null,
    gate: result.gate ?? null,
    stageId: result.stageId ?? null,
    runId: result.runId ?? view?.runId ?? null,
    approvalId: result.approvalId ?? null,
    revision: result.revision ?? null,
    replayed: result.replayed === true,
    status,
    ...(result.code ? { code: result.code } : {}),
    ...(result.approvalRecorded ? { approvalRecorded: true } : {}),
    ...(result.action ? { action: result.action } : {}),
    ...(result.reopen ? { reopen: jsonSafe(result.reopen) } : {}),
    ...(failed.length > 0 ? { failedChecks: jsonSafe(failed) } : {}),
    next,
    nextActions,
    ...(status === 'completed' ? { outcome: jsonSafe(view?.outcome ?? null), deliverable: jsonSafe(view?.deliverable ?? null) } : {}),
    text: lines.filter((l) => typeof l === 'string' && l !== '').join('\n'),
    structured,
  };
}

/* ========================================================================== */
/* materials_revise                                                           */
/* ========================================================================== */

async function runRevise(ctx, rawArgs, exec, deps) {
  const a = validateReviseArgs(rawArgs);
  const wsInfo = await resolveWorkspaceForTool(ctx, exec.agent, exec.signal);
  const actor = actorFromHost(exec, { source: 'tool' });
  const clock = deps.clock;
  const result = await reviseRequirement(
    wsInfo.workspace,
    { run: a.run, expectedRevision: a.expectedRevision, changes: a.changes, reason: a.reason, ...(a.requestId ? { requestId: a.requestId } : {}) },
    actor,
    clock ? { clock } : {},
  );
  const view = result.view ?? null;
  const next = result.next ?? view?.next ?? null;
  const nextActions = Array.isArray(view?.nextActions) && view.nextActions.length > 0 ? view.nextActions : (isPlainObject(next) ? [next] : []);
  const lines = [
    `需求修订${result.ok ? '成功' : '未通过'}：run ${result.runId ?? '?'}，requirement revision=${result.requirementRevision ?? '?'}，state revision=${result.revision ?? '?'}。`,
    `变更字段：${Array.isArray(result.changedFields) && result.changedFields.length > 0 ? result.changedFields.join(', ') : '（无）'}`,
  ];
  if (result.replayed === true) lines.push('（幂等重放：返回已记录的修订结果，未重复修订。）');
  if (result.reconfirmRequired === true || result.reconfirm) {
    lines.push('关键字段变更：已设置 reconfirm。在 materials_approve(gate=change) 通过前 materials_submit 会返回 RECONFIRM_REQUIRED（不推进）。');
  }
  if (Array.isArray(result.criticalChanged) && result.criticalChanged.length > 0 && result.reconfirmRequired === false) {
    lines.push('注意：关键字段已变更，但流程 reconfirm=never，仅记录 changeRecords 并在证据披露。');
  }
  if (nextActions.length > 0) {
    lines.push('', '下一步：');
    lines.push(renderNextActions(nextActions));
  }
  const structured = jsonSafe({
    ok: result.ok === true,
    runId: result.runId ?? null,
    revision: result.revision ?? null,
    requirementRevision: result.requirementRevision ?? null,
    changedFields: result.changedFields ?? [],
    criticalChanged: result.criticalChanged ?? [],
    reconfirm: result.reconfirm ?? null,
    reconfirmRequired: result.reconfirmRequired === true,
    replayed: result.replayed === true,
    next,
    nextActions,
  });
  return {
    ok: result.ok === true,
    runId: result.runId ?? null,
    revision: result.revision ?? null,
    requirementRevision: result.requirementRevision ?? null,
    changedFields: result.changedFields ?? [],
    criticalChanged: result.criticalChanged ?? [],
    reconfirm: jsonSafe(result.reconfirm ?? null),
    reconfirmRequired: result.reconfirmRequired === true,
    replayed: result.replayed === true,
    next,
    nextActions,
    text: lines.filter((l) => typeof l === 'string' && l !== '').join('\n'),
    structured,
  };
}

/* ========================================================================== */
/* materials_resume                                                           */
/* ========================================================================== */

async function runResume(ctx, rawArgs, exec, deps) {
  const a = validateResumeArgs(rawArgs);
  const wsInfo = await resolveWorkspaceForTool(ctx, exec.agent, exec.signal);
  const actor = actorFromHost(exec, { source: 'tool' });
  const clock = deps.clock;
  const result = await resumeRun(
    wsInfo.workspace,
    { run: a.run, ...(a.expectedRevision !== undefined ? { expectedRevision: a.expectedRevision } : {}) },
    actor,
    clock ? { clock } : {},
  );
  const view = result.view ?? null;
  const next = result.next ?? view?.next ?? null;
  const nextActions = Array.isArray(result.nextActions) ? result.nextActions : (Array.isArray(view?.nextActions) ? view.nextActions : (isPlainObject(next) ? [next] : []));
  const texts = [result.text ?? `materials_resume：run ${result.runId ?? a.run}（revision=${result.revision ?? '?'}，status=${result.status ?? '?'}）。`];
  if (result.changed === true) texts.push(`所有权已单次交接：${result.previousOwnerSessionId ?? '?'} → ${result.ownerSessionId ?? actor.sessionId}；旧 owner 永久只读，不可再次 resume。`);
  if (result.owner === true && result.changed !== true) texts.push('调用者已是 owner：幂等返回当前简报，未修改所有权与 revision。');
  if (result.status === 'completed' || result.status === 'cancelled') texts.push('该 run 已结束（只读简报，未修改所有权）。');
  if (result.lastFailure) texts.push(`lastFailure：code=${result.lastFailure.code ?? '?'}，stage=${result.lastFailure.stageId ?? '?'}。`);
  if (result.reconfirm) texts.push(`待重确认：${result.reconfirm.reason ?? ''}（affects=${(result.reconfirm.affects ?? []).join(',')}）；需 materials_approve(gate=change)。`);
  if (nextActions.length > 0) {
    texts.push('', 'nextActions：');
    texts.push(renderNextActions(nextActions));
  }
  if (view) {
    texts.push('', statusText(view));
  }
  const structured = jsonSafe({
    ok: result.ok === true,
    runId: result.runId ?? a.run,
    revision: result.revision ?? null,
    status: result.status ?? view?.status ?? null,
    derivedState: result.derivedState ?? view?.derivedState ?? null,
    owner: result.owner === true,
    changed: result.changed === true,
    replayed: result.replayed === true,
    ownerSessionId: result.ownerSessionId ?? view?.ownerSessionId ?? null,
    previousOwnerSessionId: result.previousOwnerSessionId ?? null,
    currentStage: result.currentStage ?? view?.currentStage ?? null,
    lastFailure: result.lastFailure ?? view?.lastFailure ?? null,
    reconfirm: result.reconfirm ?? view?.reconfirm ?? null,
    pendingTasks: result.pendingTasks ?? view?.boardSummary?.byStatus ?? null,
    verification: result.verification ?? view?.verification ?? null,
    gaps: result.gaps ?? view?.gaps ?? null,
    next,
    nextActions,
    view: view ? statusStructured(view, { summary: false }) : null,
  });
  return {
    ok: result.ok === true,
    runId: result.runId ?? a.run,
    revision: result.revision ?? null,
    status: result.status ?? view?.status ?? null,
    derivedState: result.derivedState ?? view?.derivedState ?? null,
    owner: result.owner === true,
    changed: result.changed === true,
    replayed: result.replayed === true,
    ownerSessionId: result.ownerSessionId ?? view?.ownerSessionId ?? null,
    ...(result.previousOwnerSessionId !== undefined ? { previousOwnerSessionId: result.previousOwnerSessionId } : {}),
    next,
    nextActions,
    text: texts.filter((l) => typeof l === 'string' && l !== '').join('\n'),
    structured,
  };
}

/* ========================================================================== */
/* materials_task / materials_ledger (runtime modules wired by PR-04/05)      */
/* ========================================================================== */

async function loadEngineAction(kind) {
  if (kind === 'ledger') {
    try {
      const m = await import('../ledger/index.js');
      if (typeof m.ledgerAction === 'function') return m.ledgerAction;
    } catch {
      /* fall through to api.js */
    }
  }
  if (kind === 'task') {
    try {
      const m = await import('../board/index.js');
      if (typeof m.taskAction === 'function') return m.taskAction;
    } catch {
      /* fall through to api.js */
    }
  }
  try {
    const api = await import('../api.js');
    const fn = kind === 'ledger' ? api.ledgerAction : api.taskAction;
    if (typeof fn === 'function') return fn;
  } catch {
    /* ignore */
  }
  return null;
}

async function runTask(ctx, rawArgs, exec, deps) {
  const a = validateTaskArgs(rawArgs);
  const wsInfo = await resolveWorkspaceForTool(ctx, exec.agent, exec.signal);
  const actor = actorFromHost(exec, { source: 'tool' });
  const clock = deps.clock;
  const action = await loadEngineAction('task');
  if (!action) {
    return toolError('NOT_IMPLEMENTED', 'materials_task 尚未接线（任务板模块不可用）', '请确认 src/board/** 已安装；不要改用直接写 board.json');
  }
  const argsOut = {
    ...(a.run !== undefined ? { run: a.run } : {}),
    action: a.action,
    ...(a.tasks !== undefined ? { tasks: a.tasks } : {}),
    ...(a.taskId !== undefined ? { taskId: a.taskId } : {}),
    ...(a.summary !== undefined ? { summary: a.summary } : {}),
    ...(a.result !== undefined ? { result: a.result } : {}),
    ...(a.reason !== undefined ? { reason: a.reason } : {}),
    ...(a.leaseMs !== undefined ? { leaseMs: a.leaseMs } : {}),
  };
  let result;
  try {
    result = await action(wsInfo.workspace, argsOut, actor, clock ? { clock } : {});
  } catch (err) {
    return errorResultFrom(err);
  }
  const runId = result?.runId ?? a.run ?? null;
  const lines = [];
  lines.push(`materials_task ${a.action} ${result?.ok === false ? '未通过' : '成功'}（run ${runId ?? '?'}，board revision=${result?.boardRevision ?? '?'}，state revision=${result?.revision ?? '?'}）。`);
  if (a.action === 'create') {
    const created = Array.isArray(result?.created) ? result.created : [];
    lines.push(`已创建 ${result?.count ?? created.length} 个任务：${created.map((t) => `${t.id}(${t.status}${t.title ? `：${t.title}` : ''})`).join('、') || '（无）'}`);
    if (result?.scopeHash) lines.push(`scopeHash=${result.scopeHash}`);
  } else if (a.action === 'claim') {
    const t = result?.task ?? null;
    lines.push(`已认领 ${t?.id ?? a.taskId ?? '?'}（attempt=${t?.attempts ?? result?.attempt ?? '?'}，leaseExpiresAt=${result?.claim?.leaseExpiresAt ?? t?.claim?.leaseExpiresAt ?? '?'}）。${result?.renew || result?.replayed ? '（已有本人有效 claim：幂等续租）' : ''}`);
    if (t?.outputContract) lines.push(`产出契约：${JSON.stringify(t.outputContract)}`);
  } else if (a.action === 'heartbeat') {
    lines.push(`已续租 ${a.taskId}（leaseExpiresAt=${result?.task?.claim?.leaseExpiresAt ?? '?'}）。`);
  } else if (a.action === 'complete') {
    const arts = Array.isArray(result?.artifacts) ? result.artifacts : [];
    lines.push(`任务 ${a.taskId} 已完成（产物：${arts.map((x) => `${x.path}${x.sha256 ? ` sha256=${x.sha256}` : ''}`).join('、') || '（无）'}）。`);
  } else if (a.action === 'fail') {
    lines.push(`任务 ${a.taskId} 已标记失败：${result?.failure?.reason ?? result?.task?.failure?.reason ?? a.reason ?? a.summary ?? '（未提供原因）'}；依赖任务保持 pending，当前阶段 tasks-complete 将失败，需 owner reopen。`);
  } else if (a.action === 'release') {
    lines.push(`任务 ${a.taskId} 已释放回 ready（attempts 保留，不计失败）。`);
  } else if (a.action === 'reopen') {
    lines.push(`任务 ${a.taskId} 已重开为 ready（attempts 保留）。`);
  } else if (a.action === 'status') {
    const counts = result?.counts ?? result?.stats ?? {};
    lines.push(`任务板：总任务 ${counts.total ?? '?'}（ready=${counts.ready ?? 0}，claimed=${counts.claimed ?? 0}，done=${counts.done ?? 0}，failed=${counts.failed ?? 0}，pending=${counts.pending ?? 0}，verifyTasks=${counts.verifyTasks ?? 0}）。`);
    for (const t of (Array.isArray(result?.tasks) ? result.tasks : []).slice(0, 20)) {
      lines.push(`- ${t.id}：${t.status}（${t.kind}/${t.role}，stage=${t.stageId}）${t.title ? ` ${t.title}` : ''}${t.claim?.sessionId ? `；claimedBy=${t.claim.sessionId}` : ''}`);
    }
  }
  if (result?.ok === false) lines.push(`结果：${result?.code ?? 'TASK_FAILED'}${result?.message ? ` — ${result.message}` : ''}`);
  const structured = jsonSafe({ ...result, action: result?.action ?? a.action });
  return {
    ok: result?.ok !== false,
    action: a.action,
    runId,
    revision: result?.revision ?? null,
    boardRevision: result?.boardRevision ?? null,
    ...(result?.ok === false ? { code: result?.code ?? 'TASK_FAILED' } : {}),
    ...(result?.task ? { task: jsonSafe(result.task) } : {}),
    ...(result?.created ? { created: jsonSafe(result.created) } : {}),
    text: lines.filter((l) => typeof l === 'string' && l !== '').join('\n'),
    structured,
  };
}

async function runLedger(ctx, rawArgs, exec, deps) {
  const a = validateLedgerArgs(rawArgs);
  const wsInfo = await resolveWorkspaceForTool(ctx, exec.agent, exec.signal);
  const actor = actorFromHost(exec, { source: 'tool' });
  const clock = deps.clock;
  const action = await loadEngineAction('ledger');
  if (!action) {
    return toolError('NOT_IMPLEMENTED', 'materials_ledger 尚未接线（账本模块不可用）', '请确认 src/ledger/** 已安装；不要改用直接写 ledger/*.json');
  }
  const requestedAction = a.action;
  let result;
  try {
    result = await action(wsInfo.workspace, a, actor, clock ? { clock } : {});
  } catch (err) {
    return errorResultFrom(err);
  }
  const runId = result?.runId ?? a.run ?? null;
  const lines = [];
  lines.push(`materials_ledger ${requestedAction} ${result?.ok === false ? '未通过' : '完成'}（run ${runId ?? '?'}${result?.coverageRevision !== undefined ? `，coverageRevision=${result.coverageRevision}` : ''}${result?.revision !== undefined ? `，state revision=${result.revision}` : ''}）。`);
  if (result?.ok === false) {
    const failures = Array.isArray(result?.failures) ? result.failures : [];
    for (const f of failures.slice(0, 8)) lines.push(`- ${f.code ?? 'LEDGER_CHECK_FAILED'}：${f.message ?? JSON.stringify(f)}`);
  }
  const structured = jsonSafe({ ...result, action: result?.action ?? requestedAction });
  return {
    ok: result?.ok !== false,
    action: requestedAction,
    runId,
    revision: result?.revision ?? null,
    coverageRevision: result?.coverageRevision ?? null,
    ...(result?.ok === false ? { code: result?.code ?? 'LEDGER_CHECK_FAILED' } : {}),
    text: lines.filter((l) => typeof l === 'string' && l !== '').join('\n'),
    structured,
  };
}

async function runVerify(ctx, rawArgs, exec, deps) {
  const a = validateVerifyArgs(rawArgs);
  const wsInfo = await resolveWorkspaceForTool(ctx, exec.agent, exec.signal);
  const actor = actorFromHost(exec, { source: 'tool' });
  const clock = deps.clock;
  let result;
  try {
    result = await verifyAction(
      wsInfo.workspace,
      { run: a.run, action: a.action, ...(a.taskId !== undefined ? { taskId: a.taskId } : {}), ...(a.report !== undefined ? { report: a.report } : {}) },
      actor,
      clock ? { clock } : {},
    );
  } catch (err) {
    return errorResultFrom(err);
  }
  const lines = [];
  if (a.action === 'next') {
    const nt = result?.nextTask ?? null;
    if (nt) {
      lines.push(`下一个可认领验证任务：${nt.taskId}（${nt.title ?? ''}；role=${nt.role ?? '?'}；covers=${(nt.covers ?? []).join(', ') || '（无）'}）。`);
      lines.push(`briefing 路径：${nt.briefingPath ?? `40_verify/verifications/${nt.taskId}.briefing.md`}`);
      lines.push(`认领：materials_verify({ run: ${JSON.stringify(a.run)}, action: "claim", taskId: ${JSON.stringify(nt.taskId)} })。注意：验证者必须是独立会话（非 owner、非 producer）；claim 成功后该会话即记入 verifierSessionIds，不得再写生产面。`);
      lines.push('请先阅读 40_verify/verifications/<VT>.briefing.md 的只读路径清单与报告 schema；不要修改任何生产文件/账本/证据。');
    } else {
      lines.push(result?.tasks?.some((t) => t.status === 'done')
        ? '当前没有可认领的验证任务（已有任务完成）；全部 VT done 后由 owner 调用 materials_submit({stage:"verify", expectedRevision, summary}) 汇总。'
        : '当前没有可认领的验证任务（可能尚未进入 verify 阶段或任务已被认领/完成）。');
    }
    if (Array.isArray(result?.nextActions) && result.nextActions.length > 0) {
      lines.push('', 'nextActions：');
      lines.push(renderNextActions(result.nextActions));
    }
  } else if (a.action === 'claim') {
    const t = result?.task ?? null;
    lines.push(`已认领验证任务 ${result?.taskId ?? a.taskId}（attempt=${t?.attempts ?? '?'}${result?.renew ? '；续租，已有本人 claim' : ''}）。`);
    lines.push('subject 已绑定到 claim；提交报告时引擎会重算并比对 subjects（过期 → VERIFY_SUBJECT_STALE 并重开任务）。');
    lines.push(`下一步：完成独立验证后调用 materials_verify({ run: ${JSON.stringify(a.run)}, action: "submit", taskId: ${JSON.stringify(result?.taskId ?? a.taskId)}, report: { ...verification-report@2... } })。`);
    if (result?.briefing) lines.push('', '验证 briefing（完整内容见 structured.briefing）：', String(result.briefing).slice(0, 4000));
  } else if (a.action === 'submit') {
    lines.push(`验证报告已提交：${result?.taskId ?? a.taskId}（verdict=${result?.verdict ?? '?'}，reportSha256=${result?.reportSha256 ?? '?'}${result?.alreadySubmitted ? '；此前已提交同一报告（幂等）' : ''}）。`);
    lines.push('解析器/引擎已完成报告结构、subject 与角色校验；全部 VT done 后由 owner 调用 materials_submit({stage:"verify", expectedRevision, summary}) 生成聚合报告并推进。');
  } else {
    const stats = result?.stats ?? {};
    lines.push(`材料验证状态（run ${result?.runId ?? a.run}）：total=${stats.total ?? '?'}，ready=${stats.ready ?? '?'}，claimed=${stats.claimed ?? '?'}，done=${stats.done ?? '?'}。`);
    const tasks = Array.isArray(result?.tasks) ? result.tasks : [];
    for (const t of tasks.slice(0, 20)) {
      lines.push(`- ${t.id}：${t.status}${t.claimedBy ? `，claimedBy=${t.claimedBy}` : ''}${t.verdict ? `，verdict=${t.verdict}` : ''}；covers=${(t.covers ?? []).join(', ')}`);
    }
  }
  const structured = jsonSafe({ ...result, action: result?.action ?? a.action });
  return {
    ok: result?.ok !== false,
    action: a.action,
    runId: result?.runId ?? a.run,
    ...(result?.taskId ? { taskId: result.taskId } : {}),
    ...(result?.nextTask ? { nextTask: jsonSafe(result.nextTask) } : {}),
    ...(result?.stats ? { stats: jsonSafe(result.stats) } : {}),
    text: lines.filter((l) => typeof l === 'string' && l !== '').join('\n'),
    structured,
  };
}

/* ========================================================================== */
/* Tool definitions                                                           */
/* ========================================================================== */

export const TOOL_NAMES = Object.freeze([
  'materials_start',
  'materials_status',
  'materials_submit',
  'materials_approve',
  'materials_revise',
  'materials_resume',
  'materials_task',
  'materials_ledger',
  'materials_verify',
]);

function def(name, description, parameters, handler) {
  return {
    name,
    description,
    parameters,
    host: 'independent',
    output: TOOL_OUTPUT,
    async execute(args, exec) {
      try {
        return await handler(args, exec ?? {});
      } catch (err) {
        return errorResultFrom(err);
      }
    },
  };
}

/**
 * Build the nine raw ToolDefinitions bound to the plugin context (and optional
 * deps for tests, e.g. `{clock}`).
 */
export function createToolDefinitions(ctx, deps = {}) {
  return [
    def(
      'materials_start',
      '启动（或预览/追问）一次资料整理工作流：这是唯一创建 run 的入口。两种用法：① 命令路径——斜杠命令已写 .intake/<requestId>.json 并唤醒你，传入 commandRequestId，flags/nlPrompt/--yes 以请求文件为权威（不要改写）；② 纯自然语言路径——source:"nl" + candidate + provenance（逐字段引文必须来自权威用户话语）+ 可选 answers（转写 pendingQuestions 的回答）。Host 自动把会话日志中本次调用前最近一条真实 user 消息作为权威文本（跳过 [materials] 唤醒消息）；权威文本缺失时纯 NL 只能 preview/needs_input，永不创建 run，模型自报的 userUtterance 不作权威。高置信（全部关键字段由 flag/preset/已接地 NL/权威回答提供、无冲突/歧义/硬阻断）才创建 run 并进入需求确认门；--yes 与 NL 高置信只决定是否创建 run，绝不跳过需求/计划/最终审批门。返回 started/preview/needs_input/error、需求单卡、pendingQuestions、next（启动后为 materials_approve）。',
      START_PARAMETERS,
      (args, exec) => runStart(ctx, args, exec, deps),
    ),
    def(
      'materials_status',
      '查看 materials run 的引擎状态（只读）：revision、dataRevisions、派生状态、需求、当前阶段与 briefing/检查、lastFailure、reconfirm、board/ledger/gaps/verification/evidence 摘要与 nextActions。run 省略时取 owner 为当前会话的最近 active run；没有则返回 NO_ACTIVE_RUN 并列出全部 run（含 legacy/unreadable）。也可传入任意 runId 查看（只读，任何会话可用）。',
      STATUS_PARAMETERS,
      (args, exec) => runStatus(ctx, args, exec, deps),
    ),
    def(
      'materials_submit',
      '提交当前工作阶段的产物并推进（仅 owner 会话）。引擎检查声明的产物存在且非空、哈希，运行全部阶段闸门（含来源完整性/clean/追踪/final-map 等），全部通过才推进；失败时阶段保持 current 并返回未通过检查与修复提示。必填 stage（当前阶段 id）、expectedRevision（state.revision 的 CAS；不一致 → STALE_STATE 且无副作用）、summary。approval 阶段不可用 submit 推进，必须 materials_approve；publish 阶段仅重试引擎发布。',
      SUBMIT_PARAMETERS,
      (args, exec) => runSubmit(ctx, args, exec, deps),
    ),
    def(
      'materials_approve',
      '在审批阶段发起真人确认（仅 owner；经 Host 的 userQuestions 通道向真人提问，然后记录回答）。参数不含 decision/answer：模型只能发起提问，不能自带批准结论、不能伪造。固定选项「批准并继续/驳回并修改」按精确 id/label 映射为 approve/reject；自由文本只作 note 并保守按驳回处理；取消/超时/空回答不记录不推进；无问答通道则报错且状态不变。所需参数：expectedRevision；run 省略时取当前会话最近 active run；stage 可选作为守卫。final 门批准会走单一发布事务（成功即 completed 并发布到 deliverables/）；驳回按流程 onReject 重开或停留。若返回 ok:false 且 approvalRecorded=true，批准已记录但发布前置失败，修复后由 owner 用 materials_submit(stage:"publish") 重试。',
      APPROVE_PARAMETERS,
      (args, exec) => runApprove(ctx, args, exec, deps),
    ),
    def(
      'materials_revise',
      '修订当前 run 的需求单（仅 owner）。传入 expectedRevision、changes（要改的需求字段补丁，如 mode/operations/deliverable.format/structure/acceptance/sources/audience/language/depth/granularity/parameters 等）与 reason。引擎写旧快照、更新 requirements/<id>.json 与需求 revision、记录 changeRecords；关键字段修订会设置 reconfirm（在 materials_approve(gate=change) 通过前 submit 返回 RECONFIRM_REQUIRED）。不得新增来源、不得改目录/owner/runId。',
      REVISE_PARAMETERS,
      (args, exec) => runRevise(ctx, args, exec, deps),
    ),
    def(
      'materials_resume',
      '单次所有权交接并获取与 materials_status 相同的完整恢复简报（run 必填；expectedRevision 可选）。仅当 run 为 active、调用会话既不是 owner 也不在 producer/verifier 集合、且该 run 从未发生过 resume 时：把 owner 改为调用会话并追加 ownershipHistory。owner 调用 → 幂等返回当前简报（不改所有权/revision）；已交接过的 run 再次调用 → RESUME_NOT_ALLOWED（旧 owner 永久只读，不得夺回）；completed/cancelled 仅返回只读简报。',
      RESUME_PARAMETERS,
      (args, exec) => runResume(ctx, args, exec, deps),
    ),
    def(
      'materials_task',
      '操作持久任务板（DAG/租约/产出契约）。action: create（仅 owner；仅 plan 阶段或一次已批准 change 重确认后、进入 verify 前；批量 tasks）、reopen（仅 owner，failed→ready，attempts 保留）、claim（认领 ready 任务；不传 taskId 取首个 ready）、heartbeat（续租）、complete（校验 outputContract 产物存在/非空/哈希与内建 checks；通过→done）、fail（记原因→failed）、release（释放回 ready）、status（只读）。任何写动作把调用会话记入 producerSessionIds；verifier 会话一律被拒（VERIFIER_IS_PRODUCER）；验证任务（VT）不能经此认领/完成。任务板写只推进 dataRevisions.board，不推进 state.revision。',
      TASK_PARAMETERS,
      (args, exec) => runTask(ctx, args, exec, deps),
    ),
    def(
      'materials_ledger',
      '操作覆盖账本/缺口/追踪/冲突（引擎所有文件，只经本工具修改）。action: summary（只读概览）、next（列出待处理单元）、trace-get（读草稿/最终追踪矩阵）、check（只读校验）、enumerate（枚举单元）、mark（单单元迁移：used/cited/uncertain/failed/excluded，校验迁移表/理由/裁定者）、mark-bulk（批量原子，任一非法整批拒绝）、gap-add（预建缺口）、gap-resolve（解决缺口）、gap-accept（owner 接受缺口）、conflict-resolve（裁定冲突；human 裁定仅 owner 转发且需 humanConfirmed+note）、conflict-sync、authority-sync。写动作把 actor 记入 producerSessionIds；verifier 被拒；只推进 dataRevisions.coverage。',
      LEDGER_PARAMETERS,
      (args, exec) => runLedger(ctx, args, exec, deps),
    ),
    def(
      'materials_verify',
      '执行独立验证协议（run 必填，缺失 → RUN_REQUIRED）。action: next（取下一个可认领 VT 及其 briefing）、claim（认领 VT；run 必填、taskId 必填；仅非 owner、非 producer 的独立会话；claim 成功即加入 verifierSessionIds，之后不得再写生产面）、submit（提交规范化验证报告 report，仅该 VT 的 claim 会话；引擎校验 schema/subject/角色并写 40_verify/verifications/<VT>.json）、status（只读）。验证者只读生产文件，不得修改它们；全部 VT done 后由 owner 调 materials_submit(stage:"verify")。',
      VERIFY_PARAMETERS,
      (args, exec) => runVerify(ctx, args, exec, deps),
    ),
  ];
}

/**
 * Register the nine raw tools with `ctx.tools.register`. Returns the
 * definitions (also useful for tests).
 */
export function registerTools(ctx, deps = {}) {
  const defs = createToolDefinitions(ctx, deps);
  for (const definition of defs) {
    ctx.tools.register(definition);
  }
  return defs;
}

export {
  BUILTIN_COMMAND_NAMES,
  TASK_ACTION_VALUES,
  LEDGER_ACTION_VALUES,
  VERIFY_ACTION_VALUES,
};
