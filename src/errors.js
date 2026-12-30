/**
 * Error model for dsh-materials-workflow v0.2.
 *
 * Contract (spec appendix A):
 *   MaterialsError { code, message (Chinese default), hint?, details?, retryable? }
 *
 * `retryable:true` is limited to errors where re-reading and retrying can
 * succeed: STALE_STATE, ARTIFACT_CHANGED_DURING_SUBMIT,
 * EXTERNAL_INPUT_CHANGED and LOCK_TIMEOUT. Retries must use a fresh
 * `expectedRevision` (or the same `requestId` for idempotent replay).
 *
 * Codes in appendix A are stable; implementation-added codes are listed in
 * `EXTRA_ERROR_CODES` below and never reuse appendix-A names.
 */

/** Appendix A codes (stable names/semantics; implementation may add). */
export const APPENDIX_A_ERROR_CODES = Object.freeze([
  // common / input
  'INVALID_ARGUMENT',
  'UNKNOWN_FLAG',
  'FLAG_VALUE_MISSING',
  'DUPLICATE_FLAG',
  'INVALID_FLAG_VALUE',
  'UNCLOSED_QUOTE',
  'EMPTY_LIST_ITEM',
  'DUPLICATE_SET_KEY',
  'UNKNOWN_SET_KEY',
  'INVALID_SET_VALUE',
  'PRESET_REQUIRED',
  'UNKNOWN_PRESET',
  'INVALID_CANDIDATE',
  'INVALID_PROVENANCE',
  'CONFLICTING_FIELDS',
  // intake
  'INTAKE_NEEDS_INPUT',
  'REQ_ID_TAKEN',
  'IDEMPOTENCY_KEY_REUSED',
  'COMMAND_REQUEST_NOT_FOUND',
  'TOOLCHAIN_MISSING',
  'NO_SOURCES',
  'NO_PPTX_SOURCE',
  'DIRECTORY_CONFLICT',
  'TEMPLATE_MISSING',
  'TEMPLATE_INVALID',
  // definitions
  'DEF_PARSE',
  'DEF_SCHEMA',
  'DEF_DUPLICATE',
  'DEF_BUILTIN_ID_RESERVED',
  'DEF_COMMAND_RESERVED',
  'DEF_COMMAND_COLLISION',
  'DEF_UNKNOWN_CHECK',
  'DEF_UNKNOWN_OPERATOR',
  'DEF_UNKNOWN_UNIT',
  'DEF_UNKNOWN_RUBRIC',
  'DEF_INVALID_SEQUENCE',
  'DEF_INVALID_VALIDATOR',
  'DEF_BUNDLE_MISSING',
  // lock / concurrency
  'LOCK_TIMEOUT',
  'LOCK_LOST',
  'STALE_STATE',
  'STAGE_MISMATCH',
  'SUBJECT_CHANGED_DURING_APPROVAL',
  'ARTIFACT_CHANGED_DURING_SUBMIT',
  'EXTERNAL_INPUT_CHANGED',
  'RUN_NOT_ACTIVE',
  // identity / role
  'NOT_RUN_OWNER',
  'NOT_A_VERIFIER',
  'VERIFIER_IS_PRODUCER',
  'NOT_A_PRODUCER',
  'RESUME_NOT_ALLOWED',
  'ACTOR_UNAVAILABLE',
  'NO_ACTIVE_RUN',
  // stage / approval
  'APPROVAL_REQUIRED',
  'APPROVAL_NOT_APPLICABLE',
  'APPROVAL_CHANNEL_UNAVAILABLE',
  'HUMAN_ANSWER_EMPTY',
  'RECONFIRM_REQUIRED',
  'NOT_SUBMITTABLE',
  'INVALID_RUN_TRANSITION',
  // ledger / board
  'INVALID_UNIT_TRANSITION',
  'UNIT_NOT_FOUND',
  'TASK_NOT_CLAIMABLE',
  'TASK_ALREADY_CLAIMED',
  'TASK_LEASE_LOST',
  'TASK_NOT_CLAIMED',
  'TASK_OUTPUT_INVALID',
  'TASK_MAX_ATTEMPTS',
  'TASK_CYCLE',
  'TASK_INVALID',
  'VERIFY_ACTION_REQUIRED',
  // gates / verification
  'CHECK_FAILED',
  'CHECK_CONFIG_ERROR',
  'CHECK_THREW',
  'VACUOUS_CHECK',
  'MANIFEST_TAMPERED',
  'EXTRACTION_INCOMPLETE',
  'VALIDATOR_TIMEOUT',
  'VALIDATOR_SPAWN_FAILED',
  'VALIDATOR_REPORT_INVALID',
  'VERIFY_KEY_CLAIM_UNCOVERED',
  'VERIFY_FINDING_REQUIRED',
  'VERIFY_SCOPE_MISMATCH',
  'VERIFY_SUBJECT_STALE',
  'ACCEPTANCE_STATUS_CONFLICT',
  'RUBRIC_THRESHOLD_FAILED',
  'LATEX_COMPILE_FAILED',
  'RENDER_ADAPTER_UNAVAILABLE',
  'RENDER_NOTES_MISSING',
  'RENDER_UNSUPPORTED_CONTENT',
  'PUBLISH_TARGET_EXISTS',
  'APPROVAL_SUBJECT_MISMATCH',
  'EVIDENCE_STALE',
  // evidence / migration
  'EVIDENCE_TAMPERED',
  'EVIDENCE_INCOMPLETE',
  'LEGACY_RUN_READ_ONLY',
  'RUN_UNREADABLE',
  'MIGRATION_CONFLICT',
]);

/** Implementation-added codes owned by the storage layer (PR-01). */
export const EXTRA_ERROR_CODES = Object.freeze([
  'INVALID_PATH', // safeResolve rejected an unsafe relative path
  'INVALID_JSON', // readJson/readJsonl could not parse a JSON/JSONL file
  'JOURNAL_CORRUPT', // journal.json exists but is unreadable/invalid
  'JOURNAL_EXISTS', // attempted to begin a second journal while one is pending
  'JOURNAL_INVALID', // journal payload does not satisfy the §4.4 shape
  'RUN_LOCK_HELD', // reserved for diagnostics; normal acquisition throws LOCK_TIMEOUT
]);

const ALL_CODES = [...APPENDIX_A_ERROR_CODES, ...EXTRA_ERROR_CODES];

/** `ERROR_CODES.LOCK_TIMEOUT === 'LOCK_TIMEOUT'` style constants. */
export const ERROR_CODES = Object.freeze(
  Object.fromEntries(ALL_CODES.map((code) => [code, code])),
);

/** Chinese default messages (appendix A requires Chinese defaults). */
export const ERROR_MESSAGES = Object.freeze({
  // common / input
  INVALID_ARGUMENT: '参数无效',
  UNKNOWN_FLAG: '未知的命令参数',
  FLAG_VALUE_MISSING: '命令参数缺少取值',
  DUPLICATE_FLAG: '命令参数重复',
  INVALID_FLAG_VALUE: '命令参数取值无效',
  UNCLOSED_QUOTE: '命令中存在未闭合的引号',
  EMPTY_LIST_ITEM: '列表参数中存在空项',
  DUPLICATE_SET_KEY: '--set 键重复',
  UNKNOWN_SET_KEY: '未知的 --set 键',
  INVALID_SET_VALUE: '--set 取值无效',
  PRESET_REQUIRED: '需要指定预设',
  UNKNOWN_PRESET: '未知的预设',
  INVALID_CANDIDATE: '候选字段无效',
  INVALID_PROVENANCE: '字段来源（provenance）无效',
  CONFLICTING_FIELDS: '字段之间存在冲突',
  // intake
  INTAKE_NEEDS_INPUT: '信息不足，需要补充输入',
  REQ_ID_TAKEN: 'req-id 已被占用',
  IDEMPOTENCY_KEY_REUSED: '同一幂等键被用于不同请求',
  COMMAND_REQUEST_NOT_FOUND: '找不到对应的命令请求',
  TOOLCHAIN_MISSING: '所需工具链缺失',
  NO_SOURCES: '未找到可用来源',
  NO_PPTX_SOURCE: '未找到 PPTX 来源',
  DIRECTORY_CONFLICT: '目录配置冲突：目录互相重叠或越界',
  TEMPLATE_MISSING: '模板缺失',
  TEMPLATE_INVALID: '模板无效',
  // definitions
  DEF_PARSE: '定义文件解析失败',
  DEF_SCHEMA: '定义文件不符合 schema',
  DEF_DUPLICATE: '定义 id 重复',
  DEF_BUILTIN_ID_RESERVED: '定义使用了保留的内置 id',
  DEF_COMMAND_RESERVED: '定义命令名与保留命令冲突',
  DEF_COMMAND_COLLISION: '同作用域内定义命令名冲突',
  DEF_UNKNOWN_CHECK: '定义引用了未知检查类型',
  DEF_UNKNOWN_OPERATOR: '定义引用了未知算子',
  DEF_UNKNOWN_UNIT: '定义引用了未知单元',
  DEF_UNKNOWN_RUBRIC: '定义引用了未知 rubric',
  DEF_INVALID_SEQUENCE: '定义阶段序列非法',
  DEF_INVALID_VALIDATOR: '定义校验器配置非法',
  DEF_BUNDLE_MISSING: '内置定义缺失',
  // lock / concurrency
  LOCK_TIMEOUT: '等待运行锁超时',
  LOCK_LOST: '运行锁已丢失或已被其他进程接管',
  STALE_STATE: '状态已变化：expectedRevision 与当前状态不一致',
  STAGE_MISMATCH: '当前阶段与请求的 stage 不一致',
  SUBJECT_CHANGED_DURING_APPROVAL: '审批期间审批对象发生变化',
  ARTIFACT_CHANGED_DURING_SUBMIT: '提交期间声明产物发生变化',
  EXTERNAL_INPUT_CHANGED: '外部检查输入在提交期间发生变化',
  RUN_NOT_ACTIVE: '运行不处于活跃状态',
  // identity / role
  NOT_RUN_OWNER: '当前会话不是该运行的 owner',
  NOT_A_VERIFIER: '当前会话不是该验证任务的验证者',
  VERIFIER_IS_PRODUCER: '验证者会话不得写生产面',
  NOT_A_PRODUCER: '当前会话不是生产者',
  RESUME_NOT_ALLOWED: '不允许接管该运行',
  ACTOR_UNAVAILABLE: '无法确定调用者身份',
  NO_ACTIVE_RUN: '没有活跃的运行',
  // stage / approval
  APPROVAL_REQUIRED: '当前阶段需要人工审批，不能直接提交',
  APPROVAL_NOT_APPLICABLE: '当前阶段不适用该审批',
  APPROVAL_CHANNEL_UNAVAILABLE: '审批问答通道不可用',
  HUMAN_ANSWER_EMPTY: '未收到人工回答',
  RECONFIRM_REQUIRED: '需要先完成变更重确认',
  NOT_SUBMITTABLE: '当前阶段不可提交',
  INVALID_RUN_TRANSITION: '非法的运行状态转移',
  // ledger / board
  INVALID_UNIT_TRANSITION: '非法的单元状态转移',
  UNIT_NOT_FOUND: '找不到指定单元',
  TASK_NOT_CLAIMABLE: '任务当前不可认领',
  TASK_ALREADY_CLAIMED: '任务已被其他会话认领',
  TASK_LEASE_LOST: '任务租约已丢失',
  TASK_NOT_CLAIMED: '任务尚未被认领',
  TASK_OUTPUT_INVALID: '任务输出无效',
  TASK_MAX_ATTEMPTS: '任务已达到最大尝试次数',
  TASK_CYCLE: '任务依赖存在环',
  TASK_INVALID: '任务定义无效',
  VERIFY_ACTION_REQUIRED: '需要通过验证动作处理该任务',
  // gates / verification
  CHECK_FAILED: '检查未通过',
  CHECK_CONFIG_ERROR: '检查配置错误',
  CHECK_THREW: '检查执行时抛出异常',
  VACUOUS_CHECK: '空泛检查：未覆盖任何对象',
  MANIFEST_TAMPERED: '来源清单被修改',
  EXTRACTION_INCOMPLETE: '提取不完整',
  VALIDATOR_TIMEOUT: '工作区校验器超时',
  VALIDATOR_SPAWN_FAILED: '工作区校验器启动失败',
  VALIDATOR_REPORT_INVALID: '工作区校验器报告无效',
  VERIFY_KEY_CLAIM_UNCOVERED: '关键结论未被验证覆盖',
  VERIFY_FINDING_REQUIRED: '验证报告缺少必需发现',
  VERIFY_SCOPE_MISMATCH: '验证范围不匹配',
  VERIFY_SUBJECT_STALE: '验证对象已过期',
  ACCEPTANCE_STATUS_CONFLICT: '验收状态冲突',
  RUBRIC_THRESHOLD_FAILED: '未达到 rubric 阈值',
  LATEX_COMPILE_FAILED: 'LaTeX 编译失败',
  RENDER_ADAPTER_UNAVAILABLE: '渲染适配器不可用',
  RENDER_NOTES_MISSING: '缺少渲染说明',
  RENDER_UNSUPPORTED_CONTENT: '渲染器不支持的内容',
  PUBLISH_TARGET_EXISTS: '发布目标已存在，不覆盖',
  APPROVAL_SUBJECT_MISMATCH: '审批对象与当前候选不一致',
  EVIDENCE_STALE: '证据已过期',
  // evidence / migration
  EVIDENCE_TAMPERED: '证据被篡改或与记录不一致',
  EVIDENCE_INCOMPLETE: '证据不完整',
  LEGACY_RUN_READ_ONLY: 'v0.1 运行只读',
  RUN_UNREADABLE: '运行数据损坏或无法读取',
  MIGRATION_CONFLICT: '迁移冲突',
  // storage extras
  INVALID_PATH: '路径非法或越出工作区',
  INVALID_JSON: 'JSON 文件无法解析',
  JOURNAL_CORRUPT: '提交日志（journal）损坏或无法读取',
  JOURNAL_EXISTS: '已存在未完成的 journal 事务，请先执行恢复',
  JOURNAL_INVALID: 'journal 内容不符合提交协议结构',
  RUN_LOCK_HELD: '运行锁已被持有',
});

/**
 * Only these errors are retryable after a fresh read (appendix A).
 * LOCK_LOST is intentionally NOT retryable: the caller lost ownership and
 * must re-read state before deciding what to do.
 */
export const RETRYABLE_CODES = Object.freeze(
  new Set([
    'STALE_STATE',
    'ARTIFACT_CHANGED_DURING_SUBMIT',
    'EXTERNAL_INPUT_CHANGED',
    'LOCK_TIMEOUT',
  ]),
);

/** Default actionable hints for errors raised by the storage layer. */
export const DEFAULT_HINTS = Object.freeze({
  LOCK_TIMEOUT:
    '确认没有进程正在运行该 run 后，手工删除该锁目录；不会按心跳/TTL 自动破活锁',
  LOCK_LOST: '重新读取状态后重试；不要删除不属于本进程的锁或 quarantine 目录',
  STALE_STATE: '重新调用 materials_status 获取最新 revision 后重试',
  STAGE_MISMATCH: '重新调用 materials_status 确认当前阶段后重试',
  REQ_ID_TAKEN:
    '新运行请换新 reqId 或省略该键；继续旧运行请用 materials_status/materials_resume',
  IDEMPOTENCY_KEY_REUSED: '新请求请生成新的 requestId；重试原请求请保持参数一致',
  DIRECTORY_CONFLICT: '检查 directories 与 sources.dirs 是否两两互斥且都位于工作区内',
  INVALID_PATH: '路径必须是工作区内的相对 POSIX 路径，不得包含 ..、盘符或 UNC',
  JOURNAL_EXISTS: '先完成崩溃恢复（recover）再开始新的提交',
  JOURNAL_CORRUPT: '保留现场并检查 .workflow/journal.json；不要静默丢弃未完成事务',
  RUN_UNREADABLE: '保留现场并通过 materials_status/恢复流程诊断；不要覆盖历史数据',
});

/** All known error codes (appendix A + storage extras). */
export const ALL_ERROR_CODES = Object.freeze(ALL_CODES);

export function isKnownErrorCode(code) {
  return typeof code === 'string' && ALL_CODES.includes(code);
}

/**
 * Structured error thrown by engine/storage code.
 *
 * Flexible constructor:
 *   new MaterialsError(code)
 *   new MaterialsError(code, 'custom Chinese message')
 *   new MaterialsError(code, 'custom message', { hint, details, retryable, cause })
 *   new MaterialsError(code, { message, hint, details, retryable, cause })
 */
export class MaterialsError extends Error {
  constructor(code, messageOrOptions, maybeOptions) {
    let opts;
    if (typeof messageOrOptions === 'string') {
      opts = { ...(maybeOptions ?? {}), message: messageOrOptions };
    } else {
      opts = { ...(messageOrOptions ?? {}) };
    }
    const message =
      typeof opts.message === 'string' && opts.message.length > 0
        ? opts.message
        : (ERROR_MESSAGES[code] ?? `错误：${code}`);
    super(message, opts.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = 'MaterialsError';
    this.code = code;
    this.message = message;
    this.hint = opts.hint !== undefined ? opts.hint : DEFAULT_HINTS[code];
    this.details = opts.details !== undefined ? opts.details : undefined;
    this.retryable =
      opts.retryable !== undefined ? Boolean(opts.retryable) : RETRYABLE_CODES.has(code);
    Object.defineProperty(this, 'isMaterialsError', {
      value: true,
      enumerable: false,
      configurable: true,
    });
  }

  /** Plain payload `{ code, message, hint, details, retryable }`. */
  toErrorPayload() {
    return errorPayload(this);
  }

  toJSON() {
    return errorPayload(this);
  }
}

export function isMaterialsError(err) {
  return err instanceof MaterialsError || Boolean(err && err.isMaterialsError === true);
}

/** Plain serialisable payload for a MaterialsError (undefined fields omitted). */
export function errorPayload(err) {
  if (!isMaterialsError(err)) {
    const e = err instanceof Error ? err : new Error(String(err));
    return {
      code: 'INVALID_ARGUMENT',
      message: e.message || '未知错误',
      retryable: false,
    };
  }
  const payload = { code: err.code, message: err.message, retryable: err.retryable };
  if (err.hint !== undefined) payload.hint = err.hint;
  if (err.details !== undefined) payload.details = err.details;
  return payload;
}

/** Tool/command-friendly `{ ok:false, code, message, hint, text }` (appendix A). */
export function errorToToolResult(err) {
  const payload = errorPayload(err);
  const hintText = payload.hint ? `；${payload.hint}` : '';
  return {
    ok: false,
    code: payload.code,
    message: payload.message,
    hint: payload.hint,
    text: `[${payload.code}] ${payload.message}${hintText}`,
  };
}

/** One-line text form: `[CODE] message（hint）`. */
export function formatErrorText(err) {
  return errorToToolResult(err).text;
}

/* -------------------------------------------------------------------------- */
/* Factories                                                                  */
/* -------------------------------------------------------------------------- */

/** Create a MaterialsError: `createError(code, message?, opts?)`. */
export function createError(code, messageOrOptions, maybeOptions) {
  return new MaterialsError(code, messageOrOptions, maybeOptions);
}

export const error = createError;

export function invalidArgument(message, details) {
  return new MaterialsError('INVALID_ARGUMENT', { message, details });
}

/** safeResolve rejection; `reason` is one of: type, empty, absolute, drive, unc, traversal, escaped, empty-segment, dot-segment. */
export function invalidPath(rel, base, reason) {
  return new MaterialsError('INVALID_PATH', {
    message: `路径非法或越出工作区（${reason}）：${String(rel)}`,
    hint: DEFAULT_HINTS.INVALID_PATH,
    details: { rel: String(rel), base: String(base), reason },
  });
}

export function invalidJson(file, cause) {
  return new MaterialsError('INVALID_JSON', {
    message: `JSON 文件无法解析：${file}`,
    details: { path: String(file), reason: cause?.message ?? String(cause) },
    cause,
  });
}

/** `details` must carry `{ lockPath, owner, hbAgeMs, waitedMs }` (§4.3.3). */
export function lockTimeout(details = {}) {
  const { lockPath, owner = null, hbAgeMs = null, waitedMs = null, ...rest } = details;
  return new MaterialsError('LOCK_TIMEOUT', {
    message: `等待运行锁超时（${waitedMs ?? '?'}ms）：${lockPath}`,
    hint: `确认没有进程正在运行该 run 后，手工删除该锁目录（${lockPath}）；不会按心跳/TTL 自动破活锁`,
    details: { lockPath, owner, hbAgeMs, waitedMs, ...rest },
  });
}

export function lockLost(details = {}) {
  const { lockPath, ...rest } = details;
  return new MaterialsError('LOCK_LOST', {
    message: `运行锁已丢失：${lockPath ?? '(unknown)'}`,
    hint: DEFAULT_HINTS.LOCK_LOST,
    details: { lockPath, ...rest },
  });
}

export function staleState(details = {}) {
  return new MaterialsError('STALE_STATE', {
    hint: DEFAULT_HINTS.STALE_STATE,
    details,
  });
}

export function stageMismatch(details = {}) {
  return new MaterialsError('STAGE_MISMATCH', {
    hint: DEFAULT_HINTS.STAGE_MISMATCH,
    details,
  });
}

export function reqIdTaken(reqId, details = {}) {
  return new MaterialsError('REQ_ID_TAKEN', {
    message: `req-id 已被占用：${reqId}`,
    hint: DEFAULT_HINTS.REQ_ID_TAKEN,
    details: { reqId, ...details },
  });
}

export function idempotencyKeyReused(requestId, details = {}) {
  return new MaterialsError('IDEMPOTENCY_KEY_REUSED', {
    message: `同一幂等键被用于不同请求：${requestId}`,
    hint: DEFAULT_HINTS.IDEMPOTENCY_KEY_REUSED,
    details: { requestId, ...details },
  });
}

export function directoryConflict(details = {}) {
  return new MaterialsError('DIRECTORY_CONFLICT', {
    hint: DEFAULT_HINTS.DIRECTORY_CONFLICT,
    details,
  });
}

export function runUnreadable(message, details = {}) {
  return new MaterialsError('RUN_UNREADABLE', { message, details });
}

export function journalCorrupt(file, reason, details = {}) {
  return new MaterialsError('JOURNAL_CORRUPT', {
    message: `提交日志损坏：${file}`,
    hint: DEFAULT_HINTS.JOURNAL_CORRUPT,
    details: { path: String(file), reason: String(reason), ...details },
  });
}

export function journalInvalid(reason, details = {}) {
  return new MaterialsError('JOURNAL_INVALID', {
    message: `journal 内容不符合提交协议结构：${reason}`,
    details: { reason, ...details },
  });
}

export function journalExists(file) {
  return new MaterialsError('JOURNAL_EXISTS', {
    message: `已存在未完成的 journal 事务：${file}`,
    hint: DEFAULT_HINTS.JOURNAL_EXISTS,
    details: { path: String(file) },
  });
}
