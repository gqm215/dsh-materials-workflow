/**
 * DSH adapter: human approval through `ctx.get('userQuestions')` (spec §5.9.2,
 * §2.6; A5).
 *
 * Verified against DSH 0.4.0-rc.1 (dsh-user-questions/src/types.ts, index.ts):
 *   - `userQuestions.ask({questions:[{id, question, header?, options?}], agent, signal})`
 *     returns `{answers: [{id, selected: string[], custom?: string}]}` where
 *     `selected` holds the human-facing OPTION LABELS (dsh-user-questions
 *     AskUserQuestionOption is `{label, description?}`; there is no option id
 *     on the wire).
 *   - errors: `NO_PROVIDER` (no answerer), `ASK_ABORTED` (signal/abort or
 *     foreground close), `ASK_TIMED_OUT`, `CALLER_NOT_LIVE` (agent is not the
 *     exact live instance), `DELEGATED_CALLER` (subagent origin; a subagent
 *     cannot ask the human directly — it must surface the question in its
 *     final result).
 *
 * Decision mapping is EXACT option id/label only (fixed approval options
 * `approve` / `批准并继续` and `reject` / `驳回并修改`); there is no fuzzy
 * regex over free text. Free text (`custom`) never approves: without a selected
 * option it is kept as `note` and the decision is a conservative reject. Empty
 * / cancelled / timed-out answers throw `HUMAN_ANSWER_EMPTY` and nothing is
 * recorded; a missing channel or `NO_PROVIDER` throws
 * `APPROVAL_CHANNEL_UNAVAILABLE` and the run state is unchanged.
 */
import { MaterialsError } from '../errors.js';

/** Fixed approval options exactly as produced by the engine (src/run/cards.js). */
export const APPROVAL_OPTIONS = Object.freeze([
  Object.freeze({ id: 'approve', label: '批准并继续' }),
  Object.freeze({ id: 'reject', label: '驳回并修改' }),
]);

function normalizeToken(value) {
  return String(value ?? '')
    .trim()
    .replace(/[\s。.!！?？]+$/u, '')
    .toLowerCase();
}

/**
 * Build an exact-match lookup from the runtime question's options. Keys are
 * the option id and label (normalized: trimmed, trailing punctuation dropped,
 * lower-cased); no substring/contains matching is performed.
 */
export function buildOptionLookup(questionOptions) {
  const map = new Map();
  const options = Array.isArray(questionOptions) && questionOptions.length > 0 ? questionOptions : APPROVAL_OPTIONS;
  for (const option of options) {
    if (!option || typeof option !== 'object') continue;
    const decision = option.id === 'approve' || option.id === 'reject'
      ? option.id
      : option.label === '批准并继续'
        ? 'approve'
        : option.label === '驳回并修改'
          ? 'reject'
          : null;
    if (!decision) continue;
    if (typeof option.id === 'string' && option.id !== '') map.set(`id:${normalizeToken(option.id)}`, { decision, optionId: option.id });
    if (typeof option.label === 'string' && option.label !== '') map.set(`label:${normalizeToken(option.label)}`, { decision, optionId: option.id ?? decision });
  }
  return map;
}

/** Convert an engine approval question to the userQuestions.ask request item. */
export function toAskQuestion(question) {
  const optionsSource = Array.isArray(question?.options) && question.options.length > 0 ? question.options : APPROVAL_OPTIONS;
  const options = optionsSource.map((o) => {
    const item = { label: typeof o.label === 'string' && o.label !== '' ? o.label : String(o.id ?? o.label ?? '') };
    if (typeof o.description === 'string' && o.description !== '') item.description = o.description;
    return item;
  });
  const id = typeof question?.id === 'string' && question.id !== '' ? question.id : 'materials-approval';
  const item = { id, question: typeof question?.question === 'string' ? question.question : '请确认是否批准并继续？' };
  if (typeof question?.header === 'string' && question.header !== '') item.header = question.header;
  if (options.length > 0) item.options = options;
  return item;
}

function rawAnswerOf(answerItem) {
  if (!answerItem || typeof answerItem !== 'object') return null;
  const out = {
    id: answerItem.id ?? null,
    selected: Array.isArray(answerItem.selected) ? [...answerItem.selected] : [],
  };
  if (typeof answerItem.custom === 'string') out.custom = answerItem.custom;
  return out;
}

/**
 * Pure mapping from one userQuestions answer to the `{decision, optionId,
 * rawAnswer, note}` object the runtime `parseHumanAnswer` accepts. Throws
 * `HUMAN_ANSWER_EMPTY` for an absent/empty/cancelled answer.
 *
 * @param {object|null} response userQuestions.ask() result `{answers:[{id, selected, custom?}]}`
 * @param {object} question runtime approval question (with fixed options)
 */
export function mapApprovalAnswer(response, question) {
  const answers = Array.isArray(response?.answers) ? response.answers : [];
  if (answers.length === 0) {
    throw new MaterialsError('HUMAN_ANSWER_EMPTY', {
      message: '未收到人工审批回答（answers 为空/取消）：不记录审批记录、不推进；请重新调用 materials_approve 再次提问',
      hint: '请确认审批问答已提交选项；取消/关闭不会产生审批记录',
    });
  }
  const wantedId = typeof question?.id === 'string' && question.id !== '' ? question.id : null;
  const answerItem = (wantedId ? answers.find((a) => a && a.id === wantedId) : null) ?? (answers.length === 1 ? answers[0] : null);
  if (!answerItem) {
    throw new MaterialsError('HUMAN_ANSWER_EMPTY', {
      message: '未收到与当前审批问题匹配的人工回答：不记录审批记录、不推进',
      details: { expectedId: wantedId, receivedIds: answers.map((a) => a?.id ?? null) },
    });
  }
  const rawAnswer = rawAnswerOf(answerItem);
  const selectedRaw = Array.isArray(answerItem.selected) ? answerItem.selected.filter((s) => typeof s === 'string' && s.trim() !== '') : [];
  const customRaw = typeof answerItem.custom === 'string' ? answerItem.custom : '';
  const custom = customRaw.trim();
  const lookup = buildOptionLookup(question?.options);

  if (selectedRaw.length === 1) {
    const token = selectedRaw[0];
    const hit = lookup.get(`id:${normalizeToken(token)}`) ?? lookup.get(`label:${normalizeToken(token)}`);
    if (hit) {
      return {
        decision: hit.decision,
        optionId: hit.optionId ?? hit.decision,
        rawAnswer,
        note: custom !== '' ? `附加说明：${custom.slice(0, 500)}` : null,
      };
    }
    // A selected option that is not one of the fixed approval options: never
    // approve; conservative reject with the raw text as note.
    return {
      decision: 'reject',
      optionId: null,
      rawAnswer,
      note: `所选选项未匹配固定审批选项，保守按驳回处理：${token.trim().slice(0, 300)}`,
    };
  }
  if (selectedRaw.length > 1) {
    return {
      decision: 'reject',
      optionId: null,
      rawAnswer,
      note: `同时选择了多个选项（${selectedRaw.join('、').slice(0, 300)}），保守按驳回处理`,
    };
  }
  // No selected option: free text only. NEVER approve from free text.
  if (custom !== '') {
    return {
      decision: 'reject',
      optionId: null,
      rawAnswer,
      note: `自由文本未匹配固定审批选项，保守按驳回处理：${custom.slice(0, 300)}`,
    };
  }
  throw new MaterialsError('HUMAN_ANSWER_EMPTY', {
    message: '人工审批回答为空（未选择固定选项，也未填写文本）：不记录审批记录、不推进；请重新调用 materials_approve 再次提问',
    details: { selected: [], custom: '' },
  });
}

/**
 * Map a userQuestions error to the engine's approval error semantics.
 * Cancellation / abort / timeout → HUMAN_ANSWER_EMPTY (no record); missing
 * provider / non-live caller / delegated caller / provider failure →
 * APPROVAL_CHANNEL_UNAVAILABLE (state unchanged).
 */
export function mapAskError(err) {
  const code = err?.code ?? null;
  if (code === 'ASK_CANCELLED' || code === 'ASK_ABORTED' || code === 'ASK_TIMED_OUT') {
    return new MaterialsError('HUMAN_ANSWER_EMPTY', {
      message: `人工审批回答被取消/中断/超时（${code}）：不记录审批记录、不推进；状态未改变`,
      hint: '需要审批时请由 owner 重新调用 materials_approve 再次提问',
      details: { cause: code },
      cause: err,
    });
  }
  if (code === 'NO_PROVIDER' || code === 'CALLER_NOT_LIVE' || code === 'DELEGATED_CALLER' || code === 'APPROVAL_CHANNEL_UNAVAILABLE') {
    return new MaterialsError('APPROVAL_CHANNEL_UNAVAILABLE', {
      message: `审批问答通道不可用（${code}）：无法向真人提问；状态未改变`,
      hint: code === 'DELEGATED_CALLER'
        ? '子代理不能直接向用户提问；请把审批问题交回 owner 会话，由 owner 调用 materials_approve'
        : '请确认当前为交互式会话且 userQuestions 服务有可用的回答提供方',
      details: { cause: code },
      cause: err,
    });
  }
  if (err instanceof MaterialsError) return err;
  return new MaterialsError('APPROVAL_CHANNEL_UNAVAILABLE', {
    message: `审批问答通道失败：${err?.message ?? String(err)}；状态未改变`,
    details: { cause: err?.name ?? 'Error' },
    cause: err,
  });
}

/**
 * Create the `askHuman(question)` callback passed to runtime `approveStage`.
 * The callback only asks the human; the decision is derived by exact option
 * id/label mapping (never by fuzzy regex). `askHuman.via = 'userQuestions'` is
 * what the engine records as `decidedBy: 'human'`.
 *
 * @param {{userQuestions: object, agent: object, signal?: AbortSignal, ask?: Function, lock?: boolean}} deps
 * @returns {Function & {via: 'userQuestions'}}
 */
export function createAskHumanAdapter({ userQuestions, agent, signal } = {}) {
  const askHuman = async (question) => {
    if (!userQuestions || typeof userQuestions.ask !== 'function') {
      throw new MaterialsError('APPROVAL_CHANNEL_UNAVAILABLE', {
        message: '当前宿主没有可用的 userQuestions 服务（无法向真人提问）；状态未改变',
        hint: '审批阶段需要交互式会话与可用的问答通道；无问答通道时不得批准',
      });
    }
    if (!agent) {
      throw new MaterialsError('APPROVAL_CHANNEL_UNAVAILABLE', {
        message: '审批需要 owner 的 owning agent（未提供 exec.agent）；状态未改变',
      });
    }
    const askQuestion = toAskQuestion(question);
    let response;
    try {
      response = await userQuestions.ask({
        questions: [askQuestion],
        agent,
        ...(signal !== undefined ? { signal } : {}),
      });
    } catch (err) {
      throw mapAskError(err);
    }
    return mapApprovalAnswer(response, question);
  };
  // The engine records `decidedBy: 'human'` only when via is 'userQuestions'.
  // A test double injected through runtime tests may use another via.
  try {
    Object.defineProperty(askHuman, 'via', { value: 'userQuestions', enumerable: true, configurable: false, writable: false });
  } catch {
    askHuman.via = 'userQuestions';
  }
  return askHuman;
}

export default createAskHumanAdapter;
