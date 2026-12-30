/**
 * DSH adapter: slash commands (spec §5.1, §5.4, §5.5, §5.7; A1/A2/A4/A6/A8).
 *
 * Registration (optional capability — never awaited, headless hosts keep the
 * plugin active and tools usable):
 *   ctx.inject(['agents','commands'], scope => {
 *     /materials + bundle built-in commands + user-defined commands  (global)
 *     agent/created → agent.ctx.inject(['commands'], …) → workspace .dsh/materials
 *                      custom commands, agent-scoped (best effort; A1)
 *   })
 *
 * Handler rules:
 *   - handler(invocation) receives ONE object {commandId, agent, rawInput,
 *     attachments, signal}; rawInput is verbatim text after the command name
 *     (including the separating whitespace);
 *   - all exceptions are caught → {kind:'error', text}; never throw to registry;
 *   - pure flags without --yes → deterministic preview, NO writes, NO wake;
 *   - NL (with or without --yes) or --yes → validate flags, atomically write
 *     `_dsh/.intake/<requestId>.json`, then `agent.followup(fullUserMessage)`;
 *     the handler NEVER creates a run. `materials_start` (called by the woken
 *     agent with commandRequestId) is the only run creator;
 *   - followup failure → {kind:'error'} and the request file is preserved;
 *   - result text does not claim a run was created:
 *     "已提交启动请求（<requestId>）；若运行未出现，请重发同一命令或使用 /materials status 查看".
 */
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';

import { COMMAND_NAME_PATTERN, DSH_BUILTIN_COMMANDS, RESERVED_COMMANDS } from '../constants.js';
import { MaterialsError, errorToToolResult } from '../errors.js';
import { writeJsonAtomic } from '../fsx.js';
import { nowIso } from '../time.js';
import { loadDefinitions as defaultLoadDefinitions } from '../definitions/registry.js';
import { parseCommandLine } from '../requirement/flags.js';
import { assessIntake, previewFromInvocation as defaultPreviewFromInvocation } from '../requirement/intake.js';
import {
  buildCommandRequestRecord,
  readCommandRequestFile,
} from '../requirement/materialize.js';
import { listRuns, getRunStatus } from '../run/index.js';
import { WAKE_MARKER, WAKE_PREFIX } from './authority.js';
import {
  ensureWorkspaceForCommand,
  getCommandWorkspace,
} from './workspace.js';

/* -------------------------------------------------------------------------- */
/* Command names / definitions                                                */
/* -------------------------------------------------------------------------- */

/** DSH 0.4.0-rc.1 built-in slash commands discovered from the installed sources. */
export const DSH_SYSTEM_COMMANDS = Object.freeze([
  ...new Set([...DSH_BUILTIN_COMMANDS, 'permission', 'export']),
]);

/** Built-in /materials-family commands declared by bundled definitions. */
export const BUILTIN_COMMAND_NAMES = Object.freeze(RESERVED_COMMANDS.filter((n) => n !== 'materials'));

const GLOBAL_DEFS_WORKSPACE = path.join(os.tmpdir(), 'materials-workflow-global-definitions-empty');

export function isReservedOrSystemCommand(name) {
  return name === 'materials' || DSH_SYSTEM_COMMANDS.includes(name) || RESERVED_COMMANDS.includes(name);
}

const BUILTIN_DESCRIPTIONS = Object.freeze({
  'general-refine': '资料整理：通用自定义模板（workflow general-refine）',
  'digest-card': '资料整理：严格摘要卡',
  'research-report': '资料整理：调研/尽调报告',
  'expand-brief': '资料整理：拓展简报',
  'faithful-reconstruct': '资料整理：PPT→教材（workflow faithful-reconstruct）',
  ppt2book: '资料整理：PPT→教材',
  'review-guide': '资料整理：复习/讲解（workflow review-guide）',
  'review-handbook': '资料整理：复习手册/讲解',
  'open-book': '资料整理：开卷资料（参数化）',
});

function describeDefinition(defs, entry, name) {
  const preset = entry?.preset ? defs?.presets?.[entry.preset] : null;
  const workflow = entry?.workflow ? defs?.workflows?.[entry.workflow] : null;
  const title = preset?.title ?? workflow?.title ?? name;
  const parts = [`资料整理：${title}`];
  if (entry?.source === 'preset') parts.push(`preset ${entry.preset}`);
  else if (entry?.source === 'workflow') parts.push(`workflow ${entry.workflow} → preset ${entry.preset}`);
  return parts.join('（') + (parts.length > 1 ? '）' : '');
}

function hintForCommand() {
  return '[--mode …] [--ops …] [--format …] [--set k=v] [--yes] [自然语言…]';
}

/**
 * Commands to register globally: bundle built-in commands + valid user-scope
 * custom commands (from `~/.dsh/materials` or DSH_MATERIALS_HOME). Workspace
 * definitions are NOT global; they are registered per agent below.
 *
 * @param {object} defs loadDefinitions result for the global (bundle+user) view
 * @returns {Array<{name:string, preset:string|null, workflow:string|null, source:string|null, scope:string}>}
 */
export function globalCommandEntries(defs) {
  const out = [];
  const builtins = new Set(BUILTIN_COMMAND_NAMES);
  const commands = defs?.commands ?? {};
  for (const name of BUILTIN_COMMAND_NAMES) {
    const info = commands[name] ?? null;
    out.push({ name, preset: info?.preset ?? name, workflow: info?.workflow ?? null, source: info?.source ?? 'bundle', scope: 'bundle', builtin: true });
  }
  // User-scope custom commands (winners among user definitions). If a workspace
  // command shadows a user command, the shadowed user command is still the
  // global fallback for other workspaces.
  const userNames = new Set();
  for (const [name, info] of Object.entries(commands)) {
    if (!COMMAND_NAME_PATTERN.test(name)) continue;
    if (builtins.has(name) || isReservedOrSystemCommand(name)) continue;
    if (info?.scope === 'user') userNames.add(name);
  }
  for (const shadowed of defs?.resolution?.commandShadowed ?? []) {
    if (shadowed?.scope !== 'user') continue;
    if (shadowed.command && !builtins.has(shadowed.command) && !isReservedOrSystemCommand(shadowed.command)) userNames.add(shadowed.command);
  }
  for (const name of [...userNames].sort()) {
    const info = commands[name]?.scope === 'user' ? commands[name] : null;
    const shadowed = info ? null : (defs?.resolution?.commandShadowed ?? []).find((s) => s.command === name && s.scope === 'user');
    const src = info ?? shadowed;
    if (!src) continue;
    out.push({ name, preset: src.preset ?? null, workflow: src.workflow ?? null, source: src.source ?? 'preset', scope: 'user' });
  }
  return out;
}

/**
 * Workspace custom commands for agent-scoped registration (best effort).
 * Built-ins, `/materials`, DSH system commands and reserved names are never
 * returned.
 */
export function workspaceCommandEntries(defs) {
  const out = [];
  if (defs?.ok === false) return out;
  for (const [name, info] of Object.entries(defs?.commands ?? {})) {
    if (!COMMAND_NAME_PATTERN.test(name)) continue;
    if (isReservedOrSystemCommand(name)) continue;
    if (info?.scope !== 'workspace') continue;
    out.push({ name, preset: info.preset ?? null, workflow: info.workflow ?? null, source: info.source ?? 'preset', scope: 'workspace' });
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Wake message                                                               */
/* -------------------------------------------------------------------------- */

/** Build the full frozen four-field UserMessage for `agent.followup` (§5.5/§5.7). */
export function buildWakeMessage(text) {
  const content = Object.freeze([Object.freeze({ type: 'text', text: String(text) })]);
  return Object.freeze({
    id: randomUUID(),
    role: 'user',
    content,
    source: Object.freeze({ kind: 'user' }),
  });
}

/**
 * Self-contained wake prompt: `[materials]` prefix + `<!--materials:wake-->`
 * marker + machine-readable JSON + verbatim NL prompt + next tool call and
 * prohibitions. The model cannot see the command's success text, so everything
 * it needs is here.
 */
export function buildWakePrompt(record, extra = {}) {
  const presetTitle = extra.presetTitle ?? null;
  const workflowTitle = extra.workflowTitle ?? null;
  const payload = {
    type: 'materials-wake',
    requestId: record.requestId,
    command: record.command,
    commandId: record.commandId ?? null,
    preset: record.preset ?? null,
    workflow: record.workflow ?? null,
    ...(presetTitle ? { presetTitle } : {}),
    ...(workflowTitle ? { workflowTitle } : {}),
    yes: record.yes === true,
    flags: record.flags ?? {},
    nlPrompt: record.nlPrompt ?? null,
    nlPromptSource: record.nlPrompt ? 'request.nlPrompt（权威原文；逐字，不得改写/截断）' : null,
    requestFile: `_dsh/.intake/${record.requestId}.json`,
    workspace: record.workspace ?? null,
    ownerSessionId: record.owner ?? record.agentSessionId ?? null,
    next: { tool: 'materials_start', args: { commandRequestId: record.requestId } },
    rules: [
      '不要自行创建 run；run 只能由 materials_start 在引擎内创建',
      '不要改写 flags / nlPrompt / --yes；引擎以 .intake/<requestId>.json 为权威',
      '不要跳过敏求确认门/计划确认门/最终审批门；审批只能由 materials_approve 经真人通道完成',
      '不要手改 .workflow/ 状态、账本、任务板、证明包、requirements/、deliverables/',
    ],
  };
  const lines = [];
  lines.push(`${WAKE_PREFIX} 资料整理工作流启动请求已写入，请立即继续。${WAKE_MARKER}`);
  lines.push('<materials-wake>');
  lines.push(JSON.stringify(payload, null, 2));
  lines.push('</materials-wake>');
  lines.push('');
  if (record.nlPrompt) {
    lines.push('权威原文（request.nlPrompt，逐字权威；只可据此抽取，不得改写/截断）：');
    lines.push('<<<MATERIALS_NL');
    lines.push(record.nlPrompt);
    lines.push('MATERIALS_NL>>>');
  } else {
    lines.push('本请求为纯 flags（nlPrompt=null）：无需 NL 抽取，直接以 flags+预设确定性启动。');
  }
  lines.push('');
  lines.push(`下一步：调用 materials_start({ "commandRequestId": "${record.requestId}" })。`);
  if (record.yes !== true) {
    lines.push('注意：本次请求 yes=false，materials_start 只会返回预览/追问，不会创建运行；请把预览与问题展示给用户，并提示用户重新发送带 --yes 的同一命令以启动。');
  }
  lines.push('若 materials_start 返回 started：按返回的 next（materials_approve / materials_submit 等）继续。');
  lines.push('若返回 preview / needs_input：展示需求单卡/待确认问题并请用户补充；此路径不会创建运行。');
  lines.push('若返回 error：修正后重试或把错误与下一步提示转述给用户。');
  lines.push('禁止：在未调用 materials_start 前自行创建 run、跳过确认门、手改 .workflow/ 状态/账本/任务板/证明包/交付物、改写 flags/nlPrompt/--yes。');
  lines.push('若运行已存在（重复发送同一命令）：materials_start 会幂等返回原 run（replayed:true），不要新建。');
  return lines.join('\n');
}

/* -------------------------------------------------------------------------- */
/* Request file / preview helpers                                             */
/* -------------------------------------------------------------------------- */

function cmdErrorFrom(err, prefix = '') {
  const result = errorToToolResult(err);
  return { kind: 'error', text: `${prefix ? `${prefix}：` : ''}${result.text}` };
}

function cmdError(code, message) {
  return { kind: 'error', text: `[${code}] ${message}` };
}

/** Render pending questions / error payloads for command (and tool) error text. */
export function renderPendingQuestions(pendingQuestions, { includeInformational = true } = {}) {
  const list = Array.isArray(pendingQuestions) ? pendingQuestions : [];
  const rows = [];
  for (const q of list) {
    if (!q || typeof q !== 'object') continue;
    if (!includeInformational && q.required === false) continue;
    const bits = [];
    if (q.reason) bits.push(q.reason);
    if (q.field) bits.push(`字段 ${q.field}`);
    const suffix = bits.length > 0 ? `（${bits.join('，')}）` : '';
    rows.push(`${rows.length + 1}. ${q.question ?? q.id ?? '（待确认项）'}${suffix}`);
    if (Array.isArray(q.options) && q.options.length > 0) rows.push(`   - 可选：${q.options.join(' / ')}`);
    if (Array.isArray(q.candidates) && q.candidates.length > 0 && !Array.isArray(q.options)) rows.push(`   - 候选：${q.candidates.join(' / ')}`);
  }
  return rows.join('\n');
}

/** Human-readable failure for a non-started assessment (preview/needs_input/error). */
export function renderAssessmentFailure(assessment) {
  const lines = [];
  const err = assessment?.error ?? null;
  if (err) {
    lines.push(`[${err.code ?? 'INTAKE_ERROR'}] ${err.message ?? '启动校验未通过'}`);
    if (err.hint) lines.push(`提示：${err.hint}`);
  } else {
    lines.push('[INTAKE_NEEDS_INPUT] 当前参数不足以确定性启动（未创建运行）。');
  }
  const pending = Array.isArray(assessment?.pendingQuestions) ? assessment.pendingQuestions : [];
  const required = pending.filter((q) => q && q.required !== false);
  if (required.length > 0) {
    lines.push('');
    lines.push('待确认问题：');
    lines.push(renderPendingQuestions(required));
  }
  const blockers = Array.isArray(assessment?.blockers) ? assessment.blockers : [];
  if (blockers.length > 0) {
    lines.push('');
    lines.push('硬阻断：');
    for (const b of blockers) lines.push(`- [${b.code ?? 'BLOCKER'}] ${b.message ?? JSON.stringify(b)}`);
  }
  return lines.join('\n');
}

const STATUS_SUBCOMMAND_PATTERN = /^\s*status(?:\s|$)/u;

function isStatusSubcommand(rawInput, defs) {
  if (typeof rawInput !== 'string' || !STATUS_SUBCOMMAND_PATTERN.test(rawInput)) return false;
  // Do not steal a legitimate preset/workflow/command literally named "status".
  if (defs?.presets?.status || defs?.workflows?.status || defs?.commands?.status) return false;
  return true;
}

async function materialsStatusSummary(ctx, workspace, agentSessionId) {
  let runs = [];
  try {
    runs = await listRuns(workspace);
  } catch (err) {
    return `无法读取运行列表：${err?.message ?? String(err)}`;
  }
  if (!Array.isArray(runs) || runs.length === 0) {
    return '当前工作区还没有 materials run。\n启动方式：`/materials <preset|workflow> [--yes] [自然语言…]`，或正常对话让模型调用 materials_start。';
  }
  const mine = runs.filter((r) => r.ownerSessionId === agentSessionId && r.status === 'active' && !r.legacy && !r.unreadable);
  const lines = [];
  if (mine.length > 0) {
    const latest = mine.slice().sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')) || String(b.runId).localeCompare(String(a.runId)))[0];
    try {
      const view = await getRunStatus(workspace, { run: latest.runId });
      lines.push(`当前会话最近的活跃 run：${latest.runId}`);
      lines.push('');
      lines.push(view.text ?? '');
      for (const action of view.nextActions ?? []) {
        lines.push(`- 下一步：${action.tool} ${JSON.stringify(action.args ?? {})}${action.reason ? ` — ${action.reason}` : ''}`);
      }
    } catch (err) {
      lines.push(`活跃 run ${latest.runId} 的状态读取失败：${err?.message ?? String(err)}`);
    }
  } else {
    lines.push('当前会话没有活跃 run（owner=当前会话）。');
  }
  lines.push('');
  lines.push('全部 run：');
  for (const r of runs) {
    const state = r.unreadable ? 'unreadable' : r.legacy ? 'legacy' : r.status;
    lines.push(`- ${r.runId}：${state}${r.ownerSessionId ? `，owner=${r.ownerSessionId}` : ''}${r.currentStage ? `，阶段=${r.currentStage}` : ''}`);
  }
  return lines.join('\n');
}

/* -------------------------------------------------------------------------- */
/* Slash command handler                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Handle one slash command invocation. Exported for tests; the registered
 * handlers are thin closures over this function.
 *
 * @param {object} ctx plugin context (or fake in tests)
 * @param {object} invocation {commandId, agent, rawInput, attachments, signal}
 * @param {{command?: string, clock?: ()=>Date, logger?: object, loadDefinitions?: Function, previewFromInvocation?: Function, assessIntake?: Function, diagnostics?: ()=>Array}} [options]
 * @returns {Promise<{kind:'success'|'error', text:string}>}
 */
export async function handleSlashCommand(ctx, invocation, options = {}) {
  const command = options.command ?? 'materials';
  const { agent, rawInput, attachments, signal, commandId } = invocation ?? {};
  const clock = options.clock;
  const loadDefs = options.loadDefinitions ?? defaultLoadDefinitions;
  const previewFromInvocation = options.previewFromInvocation ?? defaultPreviewFromInvocation;
  const assess = options.assessIntake ?? assessIntake;
  try {
    if (!agent || !agent.session) return cmdError('ACTOR_UNAVAILABLE', '命令缺少 agent 会话，无法定位工作区；未写任何文件、未唤醒。');
    if (signal?.aborted) return cmdError('CANCELLED', '命令已取消；未写任何文件、未唤醒。');
    const attachNote = Array.isArray(attachments) && attachments.length > 0
      ? `\n\n注意：v0.2 命令不使用附件，已忽略 ${attachments.length} 个附件。`
      : '';
    const wsInfo = getCommandWorkspace(ctx, agent);
    if (!wsInfo.ok) return cmdError(wsInfo.code ?? 'WORKING_DIRECTORY_UNAVAILABLE', `${wsInfo.message}${attachNote}`);
    const workspace = wsInfo.workspace;

    let defs;
    try {
      defs = await loadDefs(workspace);
    } catch (err) {
      return cmdErrorFrom(err, '加载定义失败');
    }

    // `/materials status` is a read-only convenience matching the MF-6 hint text.
    if (command === 'materials' && isStatusSubcommand(rawInput, defs)) {
      const text = await materialsStatusSummary(ctx, workspace, wsInfo.sessionId);
      return { kind: 'success', text: text + attachNote };
    }

    let parsed;
    try {
      parsed = parseCommandLine(rawInput ?? '', { command, defs });
    } catch (err) {
      return cmdErrorFrom(err);
    }

    if (parsed.help) {
      let text = parsed.helpText ?? '# 帮助\n（无帮助文本）';
      if (command === 'materials') {
        const diag = typeof options.diagnostics === 'function' ? options.diagnostics() : [];
        const extra = renderRegistrationDiagnostics(diag);
        if (extra) text += `\n\n## 命令注册诊断（工作区自定义命令为尽力而为；/materials <id> 始终可用）\n${extra}`;
      }
      return { kind: 'success', text: text + attachNote };
    }

    const hasNl = typeof parsed.nl === 'string' && parsed.nl.length > 0;

    /* ---- path 1: pure flags without --yes → deterministic preview, no writes ---- */
    if (!hasNl && !parsed.yes) {
      let preview;
      try {
        preview = await previewFromInvocation(workspace, defs, parsed, { ownerSessionId: wsInfo.sessionId });
      } catch (err) {
        return cmdErrorFrom(err);
      }
      if (preview?.status === 'preview') {
        const card = preview.cardText ?? preview.requirementCard?.markdown ?? '（无预览文本）';
        const note = '\n\n（预览：尚未创建任何运行、未写任何文件；确认启动请重新发送带 --yes 的同一命令。--yes 仅同意创建运行，不跳过任何确认门。）';
        return { kind: 'success', text: `${card}${note}${attachNote}` };
      }
      if (preview?.status === 'started') {
        return cmdError('INTERNAL', '预览意外返回 started；未写任何文件、未唤醒。请重试或使用 /materials --help。');
      }
      return { kind: 'error', text: `${renderAssessmentFailure(preview)}${attachNote}` };
    }

    /* ---- path 2: pure flags with --yes → deterministic preflight (no writes yet) ---- */
    if (!hasNl && parsed.yes) {
      let pre;
      try {
        pre = await assess(workspace, defs, { source: 'command', invocation: parsed, yes: true, ownerSessionId: wsInfo.sessionId }, { ownerSessionId: wsInfo.sessionId });
      } catch (err) {
        return cmdErrorFrom(err);
      }
      if (pre?.status === 'started') {
        // Validated; continue to write the request and wake the agent. The
        // handler still does not create the run.
      } else if (pre?.status === 'preview' && pre?.canStartHighConfidence === true) {
        // Defensive: treat a complete high-confidence preview as valid.
      } else {
        return { kind: 'error', text: `${renderAssessmentFailure(pre)}\n\n（未写入启动请求、未唤醒 agent；请修正后重发。）${attachNote}` };
      }
    }

    /* ---- path 3: NL (yes/no) or pure flags --yes → write request, then wake ---- */
    const ensured = await ensureWorkspaceForCommand(ctx, agent, signal);
    if (!ensured.ok) return cmdError(ensured.code ?? 'WORKING_DIRECTORY_UNAVAILABLE', ensured.message);
    const ws = ensured.workspace;
    if (signal?.aborted) return cmdError('CANCELLED', '命令已取消；未写入启动请求、未唤醒。');

    const receivedAt = nowIso(clock);
    let record;
    try {
      record = buildCommandRequestRecord(parsed, {
        ownerSessionId: wsInfo.sessionId,
        commandId: commandId ?? null,
        workspace: ws,
        clock,
        receivedAt,
        extra: {
          owner: wsInfo.sessionId,
          createdAt: receivedAt,
          agentKind: wsInfo.agentKind,
        },
      });
    } catch (err) {
      return cmdErrorFrom(err, '构造启动请求失败');
    }

    const intakeDir = path.join(ws, '_dsh', '.intake');
    const requestFile = path.join(intakeDir, `${record.requestId}.json`);
    let existing = null;
    try {
      existing = await readCommandRequestFile({ workspace: ws, workDir: '_dsh', requestId: record.requestId });
    } catch {
      existing = null;
    }
    const base = existing
      ? {
          ...existing,
          ...record,
          status: existing.status ?? 'pending',
          runId: existing.runId ?? null,
          createdAt: existing.createdAt ?? record.createdAt,
          receivedAt: existing.receivedAt ?? record.receivedAt,
          wake: existing.wake ?? record.wake,
          ...(existing.startedAt !== undefined ? { startedAt: existing.startedAt } : {}),
          owner: existing.owner ?? record.owner,
          commandId: record.commandId ?? existing.commandId ?? null,
        }
      : record;

    try {
      await mkdir(intakeDir, { recursive: true });
      await writeJsonAtomic(requestFile, base);
    } catch (err) {
      return cmdError('START_REQUEST_WRITE_FAILED', `无法写入启动请求文件（${requestFile}）：${err?.message ?? String(err)}；未唤醒 agent、未创建运行。`);
    }

    /* ---- wake the agent with a complete, frozen four-field UserMessage ---- */
    const promptText = buildWakePrompt(base, {
      presetTitle: base.preset ? defs?.presets?.[base.preset]?.title ?? null : null,
      workflowTitle: base.workflow ? defs?.workflows?.[base.workflow]?.title ?? null : null,
    });
    const message = buildWakeMessage(promptText);
    const attemptedAt = nowIso(clock);
    let wakeOk = true;
    let wakeError = null;
    try {
      if (typeof agent.followup !== 'function') throw new Error('agent.followup 不可用（命令无法显式唤醒 agent）');
      await agent.followup(message);
    } catch (err) {
      wakeOk = false;
      wakeError = err?.message ?? String(err);
    }
    base.wake = { attemptedAt, ok: wakeOk, error: wakeError };
    try {
      await writeJsonAtomic(requestFile, base);
    } catch {
      // Wake result bookkeeping is best-effort; the request itself is already durable.
    }

    if (!wakeOk) {
      return {
        kind: 'error',
        text: `无法启动：唤醒失败（${wakeError}）。启动请求已保留（requestId=${base.requestId}，yes=${base.yes === true}），未创建运行、未改变任何 run 状态；请重发同一命令重试。`,
      };
    }
    if (base.status === 'started' && base.runId) {
      return {
        kind: 'success',
        text: `已提交启动请求（${base.requestId}）；该请求此前已创建 run ${base.runId}，已再次唤醒 agent（materials_start 将幂等返回原 run，replayed:true）；也可使用 /materials status 查看。${attachNote}`,
      };
    }
    const extraNote = base.yes === true
      ? ''
      : '\n（本次请求未带 --yes：materials_start 只会返回预览/追问，不会创建运行；确认启动请重新发送带 --yes 的同一命令。）';
    return {
      kind: 'success',
      text: `已提交启动请求（${base.requestId}）；若运行未出现，请重发同一命令或使用 /materials status 查看。${extraNote}${attachNote}`,
    };
  } catch (err) {
    // Last-resort catch: handlers must never throw back to the commands registry.
    try {
      return cmdErrorFrom(err, `/${command} 执行失败`);
    } catch {
      return { kind: 'error', text: `[INVALID_ARGUMENT] /${command} 执行失败（未知错误）` };
    }
  }
}

export function renderRegistrationDiagnostics(diagnostics) {
  const list = Array.isArray(diagnostics) ? diagnostics : [];
  if (list.length === 0) return '';
  return list.map((d) => `- ${d.level ?? 'warning'}：${d.message ?? JSON.stringify(d)}`).join('\n');
}

/* -------------------------------------------------------------------------- */
/* Registration controller                                                    */
/* -------------------------------------------------------------------------- */

function safeLogger(ctx, logger) {
  const l = logger ?? ctx?.logger ?? null;
  return {
    warn: (msg, err) => {
      try {
        if (l && typeof l.warn === 'function') l.warn(`materials-workflow: ${msg}`, err);
      } catch {
        /* ignore logging failures */
      }
    },
    debug: (msg, err) => {
      try {
        if (l && typeof l.debug === 'function') l.debug(`materials-workflow: ${msg}`, err);
      } catch {
        /* ignore */
      }
    },
  };
}

function registerInScope(scope, definition) {
  const run = () => scope.commands.register(definition);
  if (typeof scope.effect === 'function') {
    return scope.effect(run, `materials-workflow: /${definition.name}`);
  }
  return run();
}

function listNames(commandsService, agent) {
  try {
    if (!commandsService || typeof commandsService.list !== 'function') return new Set();
    const list = commandsService.list(agent);
    return new Set((Array.isArray(list) ? list : []).map((c) => c?.name).filter(Boolean));
  } catch {
    return new Set();
  }
}

function agentsListOf(scope, ctx) {
  try {
    const agents = (typeof scope.get === 'function' ? scope.get('agents') : null) ?? (typeof ctx.get === 'function' ? ctx.get('agents') : null) ?? scope.agents ?? null;
    if (!agents || typeof agents.list !== 'function') return [];
    const list = agents.list();
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/**
 * Install optional command support. Never awaited by `apply`; when `commands`
 * or `agents` are absent (headless/ACP) the outer inject simply never runs and
 * the plugin stays active with its tools.
 *
 * @param {object} ctx plugin context
 * @param {{loader?: object, clock?: ()=>Date, loadDefinitions?: Function, previewFromInvocation?: Function, assessIntake?: Function}} [deps]
 * @returns {{diagnostics: Array, installed: Map, globalNames: Set, pending: Set, installGlobal: Function, installAgent: Function, uninstallAgent: Function, waitForIdle: ()=>Promise<void>, dispose: Function}|null}
 */
export function registerCommands(ctx, deps = {}) {
  if (typeof ctx?.inject !== 'function') return null;
  const logger = safeLogger(ctx, deps.logger);
  const loadDefs = deps.loadDefinitions ?? defaultLoadDefinitions;
  const diagnostics = [];
  const installed = new Map();
  const pending = new Set();
  const pendingPromises = new Set();
  const disposedAgents = new WeakSet();
  const globalNames = new Set();
  let disposed = false;

  const diag = (level, code, message) => {
    diagnostics.push({ level, code, message });
    if (diagnostics.length > 100) diagnostics.splice(0, diagnostics.length - 100);
    logger.debug(`${code}: ${message}`);
  };

  const handlerOptions = () => ({
    clock: deps.clock,
    logger,
    loadDefinitions: loadDefs,
    previewFromInvocation: deps.previewFromInvocation,
    assessIntake: deps.assessIntake,
    diagnostics: () => diagnostics.slice(),
  });

  const controller = {
    diagnostics,
    installed,
    pending,
    globalNames,
    isDisposed: () => disposed,
    waitForIdle: async () => {
      // Let newly started installs settle (and a second turn pick up any they trigger).
      for (let round = 0; round < 3; round += 1) {
        const current = [...pendingPromises];
        if (current.length === 0) break;
        // eslint-disable-next-line no-await-in-loop
        await Promise.allSettled(current);
      }
    },
    installGlobal: async (scope) => {
      if (disposed || !scope?.commands || typeof scope.commands.register !== 'function') return;
      // Note: no `commands.list(agent)` dedupe here. At plugin startup there may
      // be no agent, and an existing agent's merged view can already contain
      // agent-scoped workspace commands (making a same-name user global command
      // look "taken"). DSH system names are excluded statically (reserved +
      // DSH_SYSTEM_COMMANDS / builtin ownership via definitions validation), and
      // a duplicate registration is caught per command below.
      const registerOne = (def, { builtin = false } = {}) => {
        try {
          registerInScope(scope, def);
          globalNames.add(def.name);
        } catch (err) {
          diag('warning', 'CMD_REGISTER_FAILED', `注册 /${def.name} 失败：${err?.message ?? String(err)}（可用 /materials <id>）`);
        }
      };
      // /materials is always attempted first and is the guaranteed fallback.
      registerOne({
        name: 'materials',
        description: '资料工坊：资料整理工作流（预览/启动/查询）。/materials <preset|workflow> [flags] [--yes] [自然语言…]',
        input: { hint: '<preset|workflow> [--mode …] [--format …] [--set k=v] [--yes] [自然语言…]' },
        handler: (inv) => handleSlashCommand(ctx, inv, { ...handlerOptions(), command: 'materials' }),
      });
      // Built-in commands are known statically; register them immediately so
      // they do not wait on the definitions load (a user can type /ppt2book
      // right after the plugin activates). Their handlers re-load definitions
      // from the agent's workspace on every call.
      for (const name of BUILTIN_COMMAND_NAMES) {
        registerOne({
          name,
          description: BUILTIN_DESCRIPTIONS[name] ?? `资料整理：/${name}`,
          input: { hint: hintForCommand() },
          handler: (inv) => handleSlashCommand(ctx, inv, { ...handlerOptions(), command: name }),
        }, { builtin: true });
      }
      let defs = null;
      try {
        defs = await loadDefs(GLOBAL_DEFS_WORKSPACE);
      } catch (err) {
        diag('warning', 'GLOBAL_DEFS_LOAD_FAILED', `加载全局定义失败：${err?.message ?? String(err)}；仅注册内置命令（/materials <id> 仍可用）`);
      }
      // User-scope custom commands (from ~/.dsh/materials or DSH_MATERIALS_HOME).
      for (const entry of globalCommandEntries(defs)) {
        if (disposed) return;
        if (entry.builtin) continue; // already registered above
        registerOne({
          name: entry.name,
          description: describeDefinition(defs, entry, entry.name),
          input: { hint: hintForCommand() },
          handler: (inv) => handleSlashCommand(ctx, inv, { ...handlerOptions(), command: entry.name }),
        });
      }
    },
    installAgent: (scope, agent) => {
      const run = async () => {
        try {
          if (disposed || !agent || !agent.session || disposedAgents.has(agent) || installed.has(agent) || pending.has(agent)) return;
          if (agent.session.header?.origin === 'subagent') return;
          pending.add(agent);
          const wd = typeof ctx.get === 'function' ? ctx.get('workingDirectory') ?? null : null;
          let cwd = null;
          try {
            if (wd && typeof wd.get === 'function') cwd = wd.get(agent.session);
          } catch {
            cwd = null;
          }
          if (typeof cwd !== 'string' || cwd === '') cwd = agent.session.header?.cwd ?? null;
          if (typeof cwd !== 'string' || cwd === '') return;
          let defs;
          try {
            defs = await loadDefs(cwd);
          } catch (err) {
            diag('warning', 'WORKSPACE_DEFS_LOAD_FAILED', `加载工作区定义失败（${cwd}）：${err?.message ?? String(err)}；仅 /materials <id> 可用`);
            return;
          }
          const entries = workspaceCommandEntries(defs);
          if (entries.length === 0) return;
          if (disposed || installed.has(agent) || disposedAgents.has(agent)) return;
          if (!agent.ctx || typeof agent.ctx.inject !== 'function') {
            diag('warning', 'AGENT_SCOPE_UNAVAILABLE', '该 agent 没有可用的 agent.ctx.inject；工作区自定义命令跳过（/materials <id> 仍可用）');
            return;
          }
          let fiber;
          try {
            fiber = agent.ctx.inject(['commands'], (cmdScope) => {
              try {
                const commandsService = cmdScope.commands ?? (typeof ctx.get === 'function' ? ctx.get('commands') : null);
                if (!commandsService || typeof commandsService.register !== 'function') return;
                const taken = listNames(commandsService, agent);
                for (const entry of entries) {
                  const name = entry.name;
                  if (!COMMAND_NAME_PATTERN.test(name) || isReservedOrSystemCommand(name)) {
                    diag('warning', 'WORKSPACE_CMD_RESERVED', `跳过工作区自定义命令 /${name}：与保留/系统/内置命令冲突（可用 /materials <id>）`);
                    continue;
                  }
                  // A workspace command may legally shadow our own global
                  // user-defined command of the same name (workspace wins), but
                  // never DSH system commands, /materials, built-ins or commands
                  // owned by other plugins.
                  if (taken.has(name) && !globalNames.has(name)) {
                    diag('warning', 'WORKSPACE_CMD_TAKEN', `跳过工作区自定义命令 /${name}：该名称已被宿主或其它插件占用`);
                    continue;
                  }
                  try {
                    registerInScope(cmdScope, {
                      name,
                      description: describeDefinition(defs, entry, name),
                      input: { hint: hintForCommand() },
                      handler: (inv) => handleSlashCommand(ctx, inv, { ...handlerOptions(), command: name }),
                    });
                    taken.add(name);
                    diag('info', 'WORKSPACE_CMD_REGISTERED', `已为会话 ${agent.session.id} 注册工作区命令 /${name}`);
                  } catch (err) {
                    diag('warning', 'WORKSPACE_CMD_REGISTER_FAILED', `注册工作区命令 /${name} 失败：${err?.message ?? String(err)}（可用 /materials <id>）`);
                  }
                }
              } catch (err) {
                diag('warning', 'WORKSPACE_CMD_REGISTER_FAILED', `注册工作区命令失败：${err?.message ?? String(err)}（可用 /materials <id>）`);
              }
            });
          } catch (err) {
            diag('warning', 'AGENT_SCOPE_INJECT_FAILED', `agent.ctx.inject(['commands']) 失败：${err?.message ?? String(err)}（/materials <id> 仍可用）`);
            return;
          }
          if (fiber && typeof fiber.then === 'function') {
            fiber.then(undefined, (err) => {
              diag('warning', 'AGENT_SCOPE_FIBER_FAILED', `agent 作用域命令注入失败：${err?.message ?? String(err)}（/materials <id> 仍可用）`);
            });
          }
          installed.set(agent, fiber ?? null);
        } catch (err) {
          diag('warning', 'AGENT_CMD_INSTALL_FAILED', `安装 agent 作用域命令失败：${err?.message ?? String(err)}（/materials <id> 仍可用）`);
        } finally {
          pending.delete(agent);
        }
      };
      const promise = run().catch((err) => {
        diag('warning', 'AGENT_CMD_INSTALL_FAILED', `安装 agent 作用域命令失败：${err?.message ?? String(err)}`);
      });
      pendingPromises.add(promise);
      promise.finally(() => pendingPromises.delete(promise));
      return promise;
    },
    uninstallAgent: (agent) => {
      disposedAgents.add(agent);
      const fiber = installed.get(agent);
      installed.delete(agent);
      if (fiber && typeof fiber.dispose === 'function') {
        try {
          const res = fiber.dispose();
          if (res && typeof res.catch === 'function') res.catch(() => {});
        } catch {
          /* agent scope disposal is best effort */
        }
      }
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      for (const agent of [...installed.keys()]) {
        try {
          controller.uninstallAgent(agent);
        } catch {
          /* ignore */
        }
      }
    },
  };

  // Optional injection: never awaited. In a headless host without `commands`
  // or `agents` the callback simply never runs and the plugin stays active.
  try {
    const fiber = ctx.inject(['agents', 'commands'], (scope) => {
      if (disposed) return;
      try {
        const globalPromise = controller.installGlobal(scope);
        if (globalPromise && typeof globalPromise.then === 'function') {
          pendingPromises.add(globalPromise);
          globalPromise.finally(() => pendingPromises.delete(globalPromise));
        }
        for (const agent of agentsListOf(scope, ctx)) {
          try {
            void controller.installAgent(scope, agent);
          } catch (err) {
            diag('warning', 'AGENT_CMD_INSTALL_FAILED', `补装已有 agent 命令失败：${err?.message ?? String(err)}`);
          }
        }
        const on = typeof scope.on === 'function' ? scope.on.bind(scope) : typeof ctx.on === 'function' ? ctx.on.bind(ctx) : null;
        if (on) {
          // agent/created is serial + awaited by the registry; our listener
          // catches everything and never rejects, so agent creation cannot fail
          // because of dynamic commands. Workspace command registration is a
          // best-effort convenience; /materials <id> is always available.
          on('agent/created', (payload) => {
            try {
              const agent = payload?.agent ?? payload;
              return controller.installAgent(scope, agent);
            } catch (err) {
              diag('warning', 'AGENT_CMD_INSTALL_FAILED', `agent/created 安装命令失败：${err?.message ?? String(err)}`);
              return undefined;
            }
          });
          on('agent/disposed', (payload) => {
            try {
              const agent = payload?.agent ?? payload;
              controller.uninstallAgent(agent);
            } catch {
              /* best effort */
            }
          });
        }
        if (typeof scope.effect === 'function') {
          scope.effect(() => () => {
            try {
              controller.dispose();
            } catch {
              /* ignore */
            }
          }, 'materials-workflow: agent commands');
        }
      } catch (err) {
        diag('warning', 'COMMAND_INSTALL_FAILED', `安装命令失败：${err?.message ?? String(err)}；插件工具仍可用，/materials <id> 为兜底`);
      }
    });
    if (fiber && typeof fiber.then === 'function') {
      fiber.then(undefined, (err) => {
        diag('warning', 'COMMAND_INJECT_FAILED', `可选命令注入失败：${err?.message ?? String(err)}；工具仍可用`);
      });
    }
  } catch (err) {
    diag('warning', 'COMMAND_INJECT_FAILED', `可选命令注入失败：${err?.message ?? String(err)}；工具仍可用`);
  }
  return controller;
}

export default handleSlashCommand;
