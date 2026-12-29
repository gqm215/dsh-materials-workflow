/**
 * DSH adapter: host-authoritative user speech + ask_user_question answers (A8, spec §3.2.2, §5.6.1).
 *
 * Verified against DSH 0.4.0-rc.1 sources (see scripts/probe-dsh.mjs):
 *   - `agent.session` is a `Session` with `readEvents()` / `snapshotEvents()`
 *     (dsh-session/src/session.ts).
 *   - a real human message is the session event `{type:'user/message', data:
 *     UserMessage}` with `data.source.kind === 'user'` (dsh-session/src/types.ts).
 *   - the agent loop executes tools from a step whose tool calls were appended
 *     as `{type:'tool/call', data:{turn, step, callId, name, arguments}}`;
 *     `dsh-tools/src/batch.ts` appends `tool/call` in `settlement.start()` BEFORE
 *     dispatching the tool body, so the call event for the running
 *     `materials_start` call is already in the log.
 *   - `ask_user_question` legacy answers are persisted as a `tool/result` event
 *     whose `data.message.content` text is `{"answers":[{id, selected:[label...],
 *     custom?}]}` (dsh-tool-ask-user/src/index.ts). Timed replies appear as
 *     `user/message` events with `source.kind === 'user-question-reply'` and a
 *     JSON body `{kind:'answer_to_pending_question', questions, answers}`.
 *
 * The model's own `userUtterance` / `answers[].quote` are NEVER consulted here:
 * only Host session-log data is read. If the log cannot be read, the authority
 * is `unavailable` and the intake layer restricts pure-NL calls to
 * preview/needs_input.
 */

/** Marker placed in the synthetic `[materials]` wake user message (spec §5.7). */
export const WAKE_MARKER = '<!--materials:wake-->';
export const WAKE_PREFIX = '[materials]';

export const ASK_USER_TOOL_NAMES = Object.freeze(['ask_user_question']);

/** Concatenate the text blocks of a message-like object. */
export function messageText(message) {
  if (!message || typeof message !== 'object') return '';
  const content = message.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const block of content) {
    if (typeof block === 'string') {
      parts.push(block);
    } else if (block && block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text);
    }
  }
  return parts.join('\n');
}

/** True when text is a synthetic `[materials]` wake message (must be skipped). */
export function isWakeText(text) {
  return typeof text === 'string' && text.includes(WAKE_MARKER);
}

/**
 * Normalize one session event to `{type, data}`. Accepts both the canonical
 * `{type, data}` event shape and a minimal test shape.
 */
function eventOf(raw) {
  if (!raw || typeof raw !== 'object') return null;
  let type = raw.type;
  let data = raw.data;
  if (type === undefined && raw.event && typeof raw.event === 'object') {
    type = raw.event.type ?? raw.event.kind;
    data = raw.event.data ?? raw.event;
  }
  return { type, data, raw };
}

/** Is this event a real human message that may serve as authoritative speech? */
export function isRealUserMessage(event) {
  if (!event || event.type !== 'user/message') return false;
  const data = event.data;
  if (!data || typeof data !== 'object') return false;
  const kind = data.source?.kind;
  if (kind !== 'user') return false;
  const text = messageText(data);
  if (!text || isWakeText(text)) return false;
  return true;
}

/** Extract one message's user/user-question-reply text from a user/message event. */
function userMessageEvent(event) {
  if (!event || event.type !== 'user/message') return null;
  const data = event.data;
  if (!data || typeof data !== 'object') return null;
  return { kind: data.source?.kind ?? null, text: messageText(data), data };
}

/**
 * Convert an `AskUserQuestionAnswerItem[]` batch into the intake authority
 * answer list `[{text, optionLabel?}]`.
 *
 * Selected options are labels in the DSH protocol (`AskUserQuestionAnswerItem.selected`).
 * Each selected label becomes an authority answer with `optionLabel = label`
 * (so the engine's label matching works); free text becomes a plain text answer
 * with no optionLabel.
 */
export function answersFromAskUserQuestion(answers) {
  const out = [];
  if (!Array.isArray(answers)) return out;
  for (const item of answers) {
    if (!item || typeof item !== 'object') continue;
    const selected = Array.isArray(item.selected) ? item.selected : [];
    for (const label of selected) {
      if (typeof label === 'string' && label.trim() !== '') out.push({ text: label, optionLabel: label });
    }
    if (typeof item.custom === 'string' && item.custom.trim() !== '') {
      out.push({ text: item.custom, optionLabel: null });
    }
  }
  return out;
}

/** Try to parse an `ask_user_question` tool result text into answer items. */
export function parseAskUserResultText(text) {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (trimmed === '' || trimmed[0] !== '{') return null;
  try {
    const value = JSON.parse(trimmed);
    if (value && Array.isArray(value.answers)) return value.answers;
  } catch {
    /* not JSON: ignore */
  }
  return null;
}

/** Try to parse a timed `user-question-reply` message JSON body into answers. */
export function parseUserQuestionReplyText(text) {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (trimmed === '' || trimmed[0] !== '{') return null;
  try {
    const value = JSON.parse(trimmed);
    if (value && value.kind === 'answer_to_pending_question' && Array.isArray(value.answers)) {
      return { answers: value.answers, callId: value.callId ?? null, questions: value.questions ?? [] };
    }
  } catch {
    /* not JSON: ignore */
  }
  return null;
}

/**
 * Pure collector over an ordered session event list.
 *
 * @param {Array} rawEvents events (oldest first) as returned by Session.readEvents()
 * @param {{callId?: string|null, untilIndex?: number|null}} [opts]
 * @returns {{
 *   utterance: string|null,
 *   utteranceSeq: number|null,
 *   answers: Array<{text: string, optionLabel?: string}>,
 *   answerSources: Array<{kind: 'ask-result'|'question-reply', callId: string|null, seq: number|null}>,
 *   boundarySeq: number|null,
 *   authority: 'session-log'|'none',
 *   reason: string|null
 * }}
 */
export function collectAuthorityFromEvents(rawEvents, opts = {}) {
  const events = Array.isArray(rawEvents) ? rawEvents.map(eventOf).filter(Boolean) : [];
  const callId = typeof opts.callId === 'string' && opts.callId.length > 0 ? opts.callId : null;

  // Boundary: the `tool/call` event for the running tool call. Falling back to
  // the end of the log is safe: the current tool call cannot append user
  // messages while it runs, and any text present is still before "now".
  let boundary = events.length;
  let boundarySeq = null;
  if (callId) {
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const ev = events[i];
      if (ev.type === 'tool/call' && ev.data && ev.data.callId === callId) {
        boundary = i;
        boundarySeq = typeof ev.raw?.seq === 'number' ? ev.raw.seq : null;
        break;
      }
    }
  }
  const scoped = events.slice(0, boundary);

  // Real user message: the most recent `user/message` with source.kind 'user'
  // that is not a synthetic `[materials]` wake message.
  let lastRealIndex = -1;
  let utterance = null;
  let utteranceSeq = null;
  for (let i = scoped.length - 1; i >= 0; i -= 1) {
    const ev = scoped[i];
    if (isRealUserMessage(ev)) {
      lastRealIndex = i;
      utterance = messageText(ev.data);
      utteranceSeq = typeof ev.raw?.seq === 'number' ? ev.raw.seq : null;
      break;
    }
  }

  // ask_user_question answers: only those recorded AFTER the most recent real
  // user message (a new human utterance starts a new question round). If there
  // is no real user message, answers from the whole scoped log are eligible.
  const toolNames = new Map();
  for (const ev of scoped) {
    if (ev.type === 'tool/call' && ev.data && typeof ev.data.callId === 'string') {
      toolNames.set(ev.data.callId, ev.data.name ?? null);
    }
  }
  const answers = [];
  const answerSources = [];
  for (let i = lastRealIndex + 1; i < scoped.length; i += 1) {
    const ev = scoped[i];
    const seq = typeof ev.raw?.seq === 'number' ? ev.raw.seq : null;
    if (ev.type === 'tool/result') {
      const data = ev.data ?? {};
      const message = data.message ?? data;
      const callIdOfResult = message?.callId ?? data.callId ?? null;
      const name = callIdOfResult ? toolNames.get(callIdOfResult) ?? null : null;
      if (name && ASK_USER_TOOL_NAMES.includes(name)) {
        const parsed = parseAskUserResultText(messageText(message));
        if (parsed) {
          const batch = answersFromAskUserQuestion(parsed);
          if (batch.length > 0) {
            answers.push(...batch);
            answerSources.push({ kind: 'ask-result', callId: callIdOfResult, seq });
          }
        }
      }
      continue;
    }
    if (ev.type === 'user/message') {
      const um = userMessageEvent(ev);
      if (um && um.kind === 'user-question-reply') {
        const parsed = parseUserQuestionReplyText(um.text);
        if (parsed) {
          const batch = answersFromAskUserQuestion(parsed.answers);
          if (batch.length > 0) {
            answers.push(...batch);
            answerSources.push({ kind: 'question-reply', callId: parsed.callId, seq });
          }
        }
      }
    }
  }

  return {
    utterance,
    utteranceSeq,
    answers,
    answerSources,
    boundarySeq,
    authority: utterance !== null ? 'session-log' : 'none',
    reason: utterance !== null ? null : (scoped.length === 0 ? 'empty-session-log' : 'no-real-user-message'),
  };
}

/**
 * Read the host-authoritative user utterance + ask answers from a live DSH
 * session. Never throws: an unreadable/absent session yields
 * `{utterance:null, answers:[], authority:'none', reason:...}` so the intake
 * layer degrades to preview/needs_input (never fabricates authority).
 *
 * @param {object} agent DSH agent (`exec.agent`)
 * @param {{callId?: string|null}} [opts]
 */
export async function readSessionAuthority(agent, opts = {}) {
  const session = agent?.session;
  if (!session) {
    return { utterance: null, answers: [], authority: 'none', reason: 'no-session', answerSources: [] };
  }
  let events;
  try {
    if (typeof session.readEvents === 'function') {
      events = await session.readEvents();
    } else if (typeof session.snapshotEvents === 'function') {
      events = session.snapshotEvents();
    } else {
      return { utterance: null, answers: [], authority: 'none', reason: 'session-events-unavailable', answerSources: [] };
    }
  } catch (err) {
    return {
      utterance: null,
      answers: [],
      authority: 'none',
      reason: 'session-read-failed',
      error: err?.message ?? String(err),
      answerSources: [],
    };
  }
  return collectAuthorityFromEvents(events, opts);
}

export default readSessionAuthority;
