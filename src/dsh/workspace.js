/**
 * DSH adapter: workspace / actor resolution (spec §2.1, §2.3, §5.10).
 *
 * Rules enforced here:
 *   - the workspace comes ONLY from the Host execution context
 *     (`exec.agent.session` + `ctx.get('workingDirectory')`); `process.cwd()`
 *     is never used as a fallback;
 *   - remote exec hosts are rejected (`EXEC_HOST_UNSUPPORTED`): the engine
 *     writes with local Node fs and would otherwise write to the wrong machine;
 *   - the Actor is constructed only from the Host context; no model parameter
 *     can supply session/owner/actor.
 */
import path from 'node:path';

import { MaterialsError } from '../errors.js';

/** Non-empty string helper. */
export function nonEmptyString(value) {
  return typeof value === 'string' && value.length > 0;
}

/** Stable session identity (`agent.session.id`, which equals `agent.id`). */
export function sessionIdOf(agent) {
  const id = agent?.session?.id ?? agent?.id;
  return nonEmptyString(id) ? id : null;
}

/** Main session vs subagent worker (determined from the Host session header). */
export function agentKindOf(agent) {
  return agent?.session?.header?.origin === 'subagent' ? 'worker' : 'main';
}

/** True when the session's tool calls execute on a remote exec host. */
export function isRemoteHost(wd, session) {
  if (!wd || typeof wd.host !== 'function' || session === undefined || session === null) return false;
  try {
    return wd.host(session) !== undefined;
  } catch {
    return false;
  }
}

/**
 * Build the Host-derived Actor. Never accepts any model-supplied identity.
 * @param {object} exec tool execution context or command invocation
 * @param {{source?: 'tool'|'command'|'cli'}} [opts]
 */
export function actorFromHost(exec, opts = {}) {
  const agent = exec?.agent;
  const sessionId = sessionIdOf(agent);
  if (!sessionId) {
    throw new MaterialsError('ACTOR_UNAVAILABLE', {
      message: 'materials-workflow 需要宿主注入的 agent 会话身份（exec.agent.session.id）；未找到，拒绝以匿名身份执行',
      hint: '请通过 DSH 会话（而非无 agent 的直接调用）调用本工具',
    });
  }
  return {
    sessionId,
    agentKind: agentKindOf(agent),
    source: opts.source ?? 'tool',
  };
}

/**
 * Resolve the current workspace synchronously (used by the guard and command
 * handlers before any write). Returns null when it cannot be determined —
 * callers must not fall back to `process.cwd()`.
 *
 * @param {object} ctx plugin context
 * @param {object} session DSH session (`agent.session`)
 * @param {{allowHeaderFallback?: boolean}} [opts]
 */
export function getWorkspaceSync(ctx, session, opts = {}) {
  if (!session) return null;
  const wd = typeof ctx?.get === 'function' ? ctx.get('workingDirectory') ?? null : null;
  let cwd = null;
  if (wd && typeof wd.get === 'function') {
    try {
      cwd = wd.get(session);
    } catch {
      cwd = null;
    }
  }
  if (!nonEmptyString(cwd) && opts.allowHeaderFallback !== false) {
    cwd = session?.header?.cwd ?? null;
  }
  return nonEmptyString(cwd) ? cwd : null;
}

/**
 * Resolve the workspace for a tool/handler that may write: refuses remote exec
 * hosts, verifies/restores the directory through `workingDirectory.ensure`
 * when the service exists, and only falls back to `session.header.cwd` when
 * the Host provides no workingDirectory service at all.
 *
 * @param {object} ctx plugin context
 * @param {object} agent DSH agent (must exist for tools)
 * @param {AbortSignal} [signal]
 * @returns {Promise<{workspace: string, sessionId: string, agentKind: string, source: 'wd'|'header', remote: false}>}
 */
export async function resolveWorkspaceForTool(ctx, agent, signal) {
  const sessionId = sessionIdOf(agent);
  if (!sessionId || !agent?.session) {
    throw new MaterialsError('ACTOR_UNAVAILABLE', {
      message: 'materials-workflow 需要调用方 agent 会话才能定位工作区（未提供 exec.agent）；拒绝以 process.cwd() 代替',
      hint: '请通过 DSH 会话调用本工具',
    });
  }
  const session = agent.session;
  const wd = typeof ctx?.get === 'function' ? ctx.get('workingDirectory') ?? null : null;
  if (isRemoteHost(wd, session)) {
    throw new MaterialsError('EXEC_HOST_UNSUPPORTED', {
      message: 'materials-workflow 目前仅支持本地工作区：当前会话的工具执行在远端 exec host 上，引擎的本地 Node fs 会写错机器',
      hint: '请把会话工作区切回本地主机后再运行资料整理工作流',
      details: { host: safeHostInfo(wd, session) },
    });
  }
  if (wd && typeof wd.ensure === 'function') {
    let cwd;
    try {
      cwd = await wd.ensure(agent, signal);
    } catch (err) {
      throw new MaterialsError('WORKING_DIRECTORY_UNAVAILABLE', {
        message: `无法解析/恢复当前工作区目录：${err?.message ?? String(err)}`,
        hint: '请确认会话工作区存在；或在 DSH 中重新选择工作区',
        details: { cause: err?.code ?? err?.name ?? null },
        cause: err,
      });
    }
    if (nonEmptyString(cwd)) {
      return { workspace: cwd, sessionId, agentKind: agentKindOf(agent), source: 'wd', remote: false };
    }
  }
  const cwd = session?.header?.cwd ?? null;
  if (nonEmptyString(cwd)) {
    return { workspace: cwd, sessionId, agentKind: agentKindOf(agent), source: 'header', remote: false };
  }
  throw new MaterialsError('WORKING_DIRECTORY_UNAVAILABLE', {
    message: '当前会话没有工作区目录记录（workingDirectory 服务不可用且 header.cwd 缺失）；拒绝使用 process.cwd()',
    hint: '请在 DSH 中为会话选择工作区后重试',
  });
}

function safeHostInfo(wd, session) {
  try {
    const h = wd.host(session);
    if (h && typeof h === 'object') return { id: h.id ?? null, cwd: h.cwd ?? null };
    return h ?? null;
  } catch {
    return null;
  }
}

/**
 * Resolve the workspace for a command handler. Commands are triggered by the
 * UI and may be read-only (preview/help), so this uses `workingDirectory.get`
 * (sync) and falls back to `header.cwd`; callers that write use ensure via
 * `ensureWorkspaceForCommand`.
 */
export function getCommandWorkspace(ctx, agent) {
  const sessionId = sessionIdOf(agent);
  if (!sessionId || !agent?.session) {
    return { ok: false, code: 'ACTOR_UNAVAILABLE', message: '命令缺少 agent 会话，无法定位工作区。' };
  }
  const session = agent.session;
  const wd = typeof ctx?.get === 'function' ? ctx.get('workingDirectory') ?? null : null;
  if (isRemoteHost(wd, session)) {
    return {
      ok: false,
      code: 'EXEC_HOST_UNSUPPORTED',
      message: 'materials-workflow 目前仅支持本地工作区（当前会话运行在远端 exec host 上）。',
    };
  }
  const workspace = getWorkspaceSync(ctx, session);
  if (!workspace) {
    return { ok: false, code: 'WORKING_DIRECTORY_UNAVAILABLE', message: '无法解析当前工作区目录（请确认会话工作区存在）。' };
  }
  return { ok: true, workspace, sessionId, agentKind: agentKindOf(agent), remote: false };
}

/** Async ensure variant used by command handlers before writing `.intake`. */
export async function ensureWorkspaceForCommand(ctx, agent, signal) {
  const sessionId = sessionIdOf(agent);
  if (!sessionId || !agent?.session) {
    return { ok: false, code: 'ACTOR_UNAVAILABLE', message: '命令缺少 agent 会话，无法定位工作区。' };
  }
  const session = agent.session;
  const wd = typeof ctx?.get === 'function' ? ctx.get('workingDirectory') ?? null : null;
  if (isRemoteHost(wd, session)) {
    return {
      ok: false,
      code: 'EXEC_HOST_UNSUPPORTED',
      message: 'materials-workflow 目前仅支持本地工作区（当前会话运行在远端 exec host 上）。',
    };
  }
  if (wd && typeof wd.ensure === 'function') {
    try {
      const cwd = await wd.ensure(agent, signal);
      if (nonEmptyString(cwd)) return { ok: true, workspace: cwd, sessionId, agentKind: agentKindOf(agent), remote: false };
    } catch (err) {
      return {
        ok: false,
        code: 'WORKING_DIRECTORY_UNAVAILABLE',
        message: `无法解析/恢复当前工作区目录：${err?.message ?? String(err)}`,
      };
    }
  }
  const workspace = getWorkspaceSync(ctx, session);
  if (!workspace) return { ok: false, code: 'WORKING_DIRECTORY_UNAVAILABLE', message: '无法解析当前工作区目录。' };
  return { ok: true, workspace, sessionId, agentKind: agentKindOf(agent), remote: false };
}

/** Resolve a possibly-relative target path against the workspace. */
export function resolveTargetPath(workspace, target) {
  if (!nonEmptyString(workspace) || !nonEmptyString(target)) return null;
  try {
    return path.isAbsolute(target) ? path.resolve(target) : path.resolve(workspace, target);
  } catch {
    return null;
  }
}
