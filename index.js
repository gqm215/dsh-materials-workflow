/**
 * DSH Host plugin for Materials Workflow (v0.2.0) — 资料工坊.
 *
 * This is the ONLY file that touches the DSH context. It wires:
 *   - ctx.tools.register × 9 raw ToolDefinitions (materials_start/status/
 *     submit/approve/revise/resume/task/ledger/verify);
 *   - ctx.tools.guard — synchronous best-effort write guard (write/edit/
 *     apply_patch/str_replace_editor). NOT a security boundary: shell tools,
 *     PTC run_code, MCP tools, Office/skill internals and command handlers are
 *     not covered; submit-time hash recomputation + gates + evidence verify are
 *     authoritative;
 *   - optional slash commands (`/materials` + bundle/user commands globally;
 *     workspace `.dsh/materials` custom commands per agent). Commands are
 *     installed through `ctx.inject(['agents','commands'], …)` and never
 *     awaited, so headless/ACP hosts without a command surface still load the
 *     plugin with all nine tools active;
 *   - human approval through `ctx.get('userQuestions')` inside materials_approve;
 *   - Host session-log authority for NL intake (A8) inside materials_start.
 *
 * The business logic lives in `src/` (pure Node ESM, no DSH package imports);
 * this file only adapts Host calls into engine calls and back.
 */
import { createGuard } from './src/dsh/guard.js';
import { registerTools } from './src/dsh/tools.js';
import { registerCommands } from './src/dsh/commands.js';

export const name = 'materials-workflow';
export const version = '0.2.0';

/**
 * Static inject: only `tools`. `commands`, `agents`, `workingDirectory` and
 * `userQuestions` are optional services obtained lazily (`ctx.inject` /
 * `ctx.get`); a host without commands must still activate the plugin.
 */
export const inject = ['tools'];

function warn(ctx, msg, err) {
  try {
    const logger = ctx?.logger;
    if (logger && typeof logger.warn === 'function') logger.warn(`materials-workflow: ${msg}`, err);
  } catch {
    /* logging must never break plugin activation */
  }
}

export function apply(ctx) {
  // 1) Global synchronous guard (best effort; never claims shell protection).
  try {
    if (ctx?.tools && typeof ctx.tools.guard === 'function') {
      const guard = createGuard(ctx);
      ctx.tools.guard(guard);
    }
  } catch (err) {
    warn(ctx, '注册文件写守卫失败（守卫为 best-effort；提交时哈希复核仍是权威）', err);
  }

  // 2) The nine raw tools. `tools` is a required service, so registration
  // failures are real plugin activation failures and are allowed to surface.
  registerTools(ctx);

  // 3) Optional slash commands. Never throws into activation; never awaited.
  try {
    registerCommands(ctx);
  } catch (err) {
    warn(ctx, '可选命令注册失败（工具仍可用，/materials <id> 为兜底）', err);
  }
}

export default { name, version, inject, apply };
