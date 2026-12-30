// DSH adapter: slash commands — parsing via handleSlashCommand, preview,
// --yes wake message completeness, followup failure, NL requests, reserved
// names, global + dynamic agent-scoped registration and cleanup.
// TEST-DSH-CMD-01…10 (DSH adapter side)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { apply } from '../../index.js';
import {
  handleSlashCommand,
  globalCommandEntries,
  workspaceCommandEntries,
  buildWakeMessage,
  registerCommands,
  DSH_SYSTEM_COMMANDS,
  BUILTIN_COMMAND_NAMES,
} from '../../src/dsh/commands.js';
import {
  makeWorkspace,
  cleanup,
  readJson,
  listIntake,
  writeUserPreset,
  writeWorkspacePreset,
  GENERAL_REFINE_FLAGS,
  GENERAL_REFINE_YES,
  FULL_CUSTOM,
  makeToolEnv,
  makeCommandHost,
  tick,
} from './dsh-helpers.mjs';

function stripDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

test('TEST-DSH-CMD-01: pure-flags preview writes nothing, wakes nobody, shows the card; help and bad flags are handled', async () => {
  const ws = makeWorkspace('mw-cmd-01-');
  try {
    const env = makeToolEnv({ workspace: ws });
    apply(env.ctx);
    const inv = (rawInput, command = 'general-refine') => ({ agent: env.agent, rawInput, commandId: 'cmd-1', attachments: [], signal: env.exec.signal });

    const preview = await handleSlashCommand(env.ctx, inv(GENERAL_REFINE_FLAGS), { command: 'general-refine' });
    assert.equal(preview.kind, 'success', preview.text);
    assert.match(preview.text, /需求单卡/);
    assert.match(preview.text, /预览：尚未创建任何运行、未写任何文件/);
    assert.equal(env.agent.msgs.length, 0, 'preview must not wake the agent');
    assert.equal(fs.existsSync(path.join(ws, '_dsh')), false, 'preview must not create _dsh');
    assert.equal(fs.existsSync(path.join(ws, 'requirements')), false);
    assert.equal(fs.existsSync(path.join(ws, 'deliverables')), false);

    // `/xxx --help` and `/materials --help` / bare `/materials` → help text, no writes.
    const cardHelp = await handleSlashCommand(env.ctx, inv(' --help', 'digest-card'), { command: 'digest-card' });
    assert.equal(cardHelp.kind, 'success');
    assert.match(cardHelp.text, /\/digest-card/);
    assert.match(cardHelp.text, /--set|--mode|flags|参数/);
    const matHelp = await handleSlashCommand(env.ctx, inv(' --help', 'materials'), { command: 'materials' });
    assert.equal(matHelp.kind, 'success');
    assert.match(matHelp.text, /可用命令/);
    assert.match(matHelp.text, /严格摘要卡/);
    assert.match(matHelp.text, /\/materials/);
    const bare = await handleSlashCommand(env.ctx, inv('', 'materials'), { command: 'materials' });
    assert.equal(bare.kind, 'success');
    assert.match(bare.text, /可用命令/);
    assert.equal(env.agent.msgs.length, 0);

    // Unknown preset / unknown flag / missing preset → error, no writes/wake.
    let r = await handleSlashCommand(env.ctx, inv(' nosuch 整理', 'materials'), { command: 'materials' });
    assert.equal(r.kind, 'error');
    assert.match(r.text, /UNKNOWN_PRESET/);
    r = await handleSlashCommand(env.ctx, inv(' --unknown 整理', 'digest-card'), { command: 'digest-card' });
    assert.equal(r.kind, 'error');
    assert.match(r.text, /UNKNOWN_FLAG/);
    r = await handleSlashCommand(env.ctx, inv(' --yes', 'materials'), { command: 'materials' });
    assert.equal(r.kind, 'error');
    assert.match(r.text, /PRESET_REQUIRED/);
    r = await handleSlashCommand(env.ctx, inv(' 把资料整理一下', 'materials'), { command: 'materials' });
    assert.equal(r.kind, 'error');
    r = await handleSlashCommand(env.ctx, inv(' --structure "unclosed', 'digest-card'), { command: 'digest-card' });
    assert.equal(r.kind, 'error');
    assert.match(r.text, /UNCLOSED_QUOTE/);
    r = await handleSlashCommand(env.ctx, inv(' --format pptx 整理', 'digest-card'), { command: 'digest-card' });
    assert.equal(r.kind, 'error');
    assert.match(r.text, /INVALID_FLAG_VALUE/);
    assert.equal(env.agent.msgs.length, 0);
    assert.equal(fs.existsSync(path.join(ws, '_dsh')), false);
  } finally {
    cleanup(ws);
  }
});

test('TEST-DSH-CMD-02: --yes writes .intake request atomically, does NOT create a run, wakes with a complete frozen four-field user message; resend is idempotent', async () => {
  const ws = makeWorkspace('mw-cmd-02-');
  try {
    const env = makeToolEnv({ workspace: ws });
    apply(env.ctx);
    const inv = { agent: env.agent, rawInput: GENERAL_REFINE_YES, commandId: 'cmd-42', attachments: [], signal: env.exec.signal };
    const r = await handleSlashCommand(env.ctx, inv, { command: 'general-refine' });
    assert.equal(r.kind, 'success', r.text);
    assert.match(r.text, /已提交启动请求（[0-9a-f]{32}）；若运行未出现，请重发同一命令或使用 \/materials status 查看/);
    assert.equal(env.agent.msgs.length, 1);
    // handler did not create any run / requirement / deliverable.
    assert.equal(fs.existsSync(path.join(ws, '_dsh', 'runs')), false);
    assert.equal(fs.existsSync(path.join(ws, 'requirements')), false);
    assert.equal(fs.existsSync(path.join(ws, 'deliverables')), false);
    // request file written where materials_start reads it.
    const files = listIntake(ws);
    assert.equal(files.length, 1);
    const requestId = files[0].replace(/\.json$/, '');
    assert.match(r.text, new RegExp(requestId));
    const rec = readJson(path.join(ws, '_dsh', '.intake', files[0]));
    assert.equal(rec.kind, 'materials-workflow/command-request');
    assert.equal(rec.requestId, requestId);
    assert.equal(rec.commandRequestId, requestId);
    assert.equal(rec.owner, 'ses_owner');
    assert.equal(rec.agentSessionId, 'ses_owner');
    assert.equal(rec.command, 'general-refine');
    assert.equal(rec.commandId, 'cmd-42');
    assert.equal(rec.preset, 'custom-template');
    assert.equal(rec.workflow, 'general-refine');
    assert.equal(rec.yes, true);
    assert.equal(rec.nlPrompt, null);
    assert.equal(rec.status, 'pending');
    assert.equal(rec.runId, null);
    assert.ok(rec.createdAt);
    assert.ok(rec.receivedAt);
    assert.equal(rec.flags.yes, true);
    assert.equal(rec.flags.mode, 'faithful');
    assert.deepEqual(rec.flags.sources, ['sources']);
    assert.equal(rec.wake.ok, true);
    assert.ok(rec.wake.attemptedAt);

    // Complete frozen four-field UserMessage (id/role/content/source) with [materials] wake marker.
    const msg = env.agent.msgs[0];
    assert.deepEqual(Object.keys(msg).sort(), ['content', 'id', 'role', 'source']);
    assert.equal(msg.role, 'user');
    assert.equal(typeof msg.id, 'string');
    assert.ok(msg.id.length >= 8);
    assert.deepEqual(msg.source, { kind: 'user' });
    assert.ok(Array.isArray(msg.content));
    assert.equal(msg.content[0].type, 'text');
    assert.equal(Object.isFrozen(msg), true);
    assert.equal(Object.isFrozen(msg.content), true);
    const text = msg.content[0].text;
    assert.match(text, /^\[materials\]/);
    assert.ok(text.includes('<!--materials:wake-->'));
    assert.ok(text.includes(requestId));
    assert.ok(text.includes('"command": "general-refine"'));
    assert.ok(text.includes('"yes": true'));
    assert.ok(text.includes('"tool": "materials_start"'));
    assert.ok(text.includes('commandRequestId'));
    assert.ok(text.includes('无需 NL 抽取'));
    assert.ok(text.includes('不要自行创建 run'));
    assert.ok(text.includes('不要改写 flags / nlPrompt / --yes'));
    assert.ok(text.includes('不要跳过敏求确认门') || text.includes('不要跳过敏求确认门'));
    assert.ok(text.includes('不要手改 .workflow/'));
    // Machine-readable JSON block parses.
    const jsonMatch = text.match(/<materials-wake>\n([\s\S]*?)\n<\/materials-wake>/);
    assert.ok(jsonMatch, 'wake JSON block present');
    const wakeJson = JSON.parse(jsonMatch[1]);
    assert.equal(wakeJson.requestId, requestId);
    assert.equal(wakeJson.next.tool, 'materials_start');
    assert.equal(wakeJson.next.args.commandRequestId, requestId);
    assert.equal(wakeJson.requestFile, `_dsh/.intake/${requestId}.json`);

    // Re-sending the same command → same requestId/file, no second request, wakes again.
    env.agent.msgs.length = 0;
    const r2 = await handleSlashCommand(env.ctx, { ...inv, commandId: 'cmd-43' }, { command: 'general-refine' });
    assert.equal(r2.kind, 'success');
    assert.equal(listIntake(ws).length, 1);
    assert.equal(env.agent.msgs.length, 1);
    const rec2 = readJson(path.join(ws, '_dsh', '.intake', files[0]));
    assert.equal(rec2.requestId, requestId);
    // Different flags → different requestId → new request file.
    const r3 = await handleSlashCommand(env.ctx, { ...inv, rawInput: ' --yes --mode synthesize --ops understand,organize --format md --structure 第一部分 --accept 覆盖核心结论 --sources sources' }, { command: 'general-refine' });
    assert.equal(r3.kind, 'success', r3.text);
    assert.equal(listIntake(ws).length, 2);
    // The agent now calls materials_start; idempotent replay on resend keeps one run.
    const started = await env.tools.materials_start.execute({ commandRequestId: requestId }, env.exec);
    assert.equal(started.ok, true, started.text);
    const before = env.agent.msgs.length;
    const r4 = await handleSlashCommand(env.ctx, { ...inv, commandId: 'cmd-44' }, { command: 'general-refine' });
    assert.equal(r4.kind, 'success');
    assert.match(r4.text, /已提交启动请求/);
    assert.equal(env.agent.msgs.length, before + 1);
    const replay = await env.tools.materials_start.execute({ commandRequestId: requestId }, env.exec);
    assert.equal(replay.replayed, true);
    assert.equal(replay.runId, started.runId);
    const runDirs = fs.readdirSync(path.join(ws, '_dsh', 'runs')).filter((d) => !d.startsWith('.'));
    assert.equal(runDirs.length, 1);
  } finally {
    cleanup(ws);
  }
});

test('TEST-DSH-CMD-03: NL command request — nlPrompt preserved verbatim (incl. newlines and "--yes" after the first NL token); --yes starts via materials_start using request.nlPrompt as authority; no --yes only previews', async () => {
  // (a) NL + --yes
  {
    const ws = makeWorkspace('mw-cmd-03a-');
    try {
      const env = makeToolEnv({ workspace: ws });
      apply(env.ctx);
      const nlPrompt = '把 sources 做成 md\n补充说明：--yes 等字样在这里只是自然语言正文。\n第二行继续。';
      const rawInput = ` --yes --mode faithful --ops understand,organize --format md --structure 第一部分 --accept 覆盖核心结论 --sources sources ${nlPrompt}`;
      const r = await handleSlashCommand(env.ctx, { agent: env.agent, rawInput, commandId: 'cmd-nl', attachments: [], signal: env.exec.signal }, { command: 'general-refine' });
      assert.equal(r.kind, 'success', r.text);
      const requestId = listIntake(ws)[0].replace(/\.json$/, '');
      const rec = readJson(path.join(ws, '_dsh', '.intake', `${requestId}.json`));
      assert.equal(rec.yes, true);
      assert.equal(rec.nlPrompt, nlPrompt, 'nlPrompt must be preserved verbatim');
      assert.match(rec.nlPrompt, /\n/);
      assert.match(rec.nlPrompt, /--yes/);
      // wake message carries the authoritative NL text verbatim + warning.
      const text = env.agent.msgs[0].content[0].text;
      assert.ok(text.includes('权威原文'));
      assert.ok(text.includes(nlPrompt));
      assert.ok(text.includes('权威原文（request.nlPrompt，逐字权威；只可据此抽取，不得改写/截断）'));
      assert.ok(text.includes('<!--materials:wake-->'));
      assert.equal(fs.existsSync(path.join(ws, '_dsh', 'runs')), false);

      const started = await env.tools.materials_start.execute({ commandRequestId: requestId }, env.exec);
      assert.equal(started.ok, true, started.text);
      assert.equal(started.status, 'started');
      assert.equal(started.authority, 'request');
      assert.match(started.text, /需求单卡/);
    } finally {
      cleanup(ws);
    }
  }
  // (b) NL without --yes → yes:false request, wake, materials_start previews only.
  {
    const ws = makeWorkspace('mw-cmd-03b-');
    try {
      const env = makeToolEnv({ workspace: ws });
      apply(env.ctx);
      const rawInput = ' --mode faithful --ops understand,organize --format md --structure 第一部分 --accept 覆盖核心结论 --sources sources 把 sources 里的资料整理成 md';
      const r = await handleSlashCommand(env.ctx, { agent: env.agent, rawInput, commandId: 'cmd-nl2', attachments: [], signal: env.exec.signal }, { command: 'general-refine' });
      assert.equal(r.kind, 'success', r.text);
      assert.match(r.text, /未带 --yes/);
      const requestId = listIntake(ws)[0].replace(/\.json$/, '');
      const rec = readJson(path.join(ws, '_dsh', '.intake', `${requestId}.json`));
      assert.equal(rec.yes, false);
      assert.equal(rec.nlPrompt, '把 sources 里的资料整理成 md');
      assert.match(env.agent.msgs[0].content[0].text, /yes=false/);
      const preview = await env.tools.materials_start.execute({ commandRequestId: requestId }, env.exec);
      assert.equal(preview.status, 'preview');
      assert.equal(preview.runId, null);
      assert.equal(preview.authority, 'request');
      assert.equal(fs.existsSync(path.join(ws, '_dsh', 'runs')), false);
      assert.equal(fs.existsSync(path.join(ws, 'requirements')), false);
      assert.equal(fs.existsSync(path.join(ws, 'deliverables')), false);
    } finally {
      cleanup(ws);
    }
  }
  // (c) Pure NL command (no prefix flags) with a grounded utterance: flags come from request flags (none) + NL.
  {
    const ws = makeWorkspace('mw-cmd-03c-');
    try {
      const env = makeToolEnv({ workspace: ws });
      apply(env.ctx);
      // custom-template has no mode/ops/structure/acceptance defaults; all come
      // from the NL prompt through the command path's nlPrompt authority.
      const rawInput = ' 把 sources 里的资料忠实理解并整理成 md。结构：第一部分 概述。验收标准：覆盖核心结论。';
      const r = await handleSlashCommand(env.ctx, { agent: env.agent, rawInput, commandId: 'cmd-nl3', attachments: [], signal: env.exec.signal }, { command: 'general-refine' });
      assert.equal(r.kind, 'success', r.text);
      const requestId = listIntake(ws)[0].replace(/\.json$/, '');
      const rec = readJson(path.join(ws, '_dsh', '.intake', `${requestId}.json`));
      assert.equal(rec.yes, false);
      assert.equal(rec.nlPrompt, '把 sources 里的资料忠实理解并整理成 md。结构：第一部分 概述。验收标准：覆盖核心结论。');
      assert.equal(rec.flags.mode, undefined);
      // yes:false → preview regardless of NL grounding.
      const preview = await env.tools.materials_start.execute({ commandRequestId: requestId, candidate: FULL_CUSTOM.candidate, provenance: FULL_CUSTOM.provenance }, env.exec);
      assert.equal(preview.ok, true, preview.text);
      assert.equal(preview.status, 'preview');
      assert.equal(preview.authority, 'request');
      assert.equal(preview.runId, null);
      assert.equal(fs.existsSync(path.join(ws, '_dsh', 'runs')), false);
    } finally {
      cleanup(ws);
    }
  }
});

test('TEST-DSH-CMD-04: followup failure → error "无法启动：唤醒失败…", request kept with wake.ok=false, no run; same command retries with the same requestId', async () => {
  const ws = makeWorkspace('mw-cmd-04-');
  try {
    const env = makeToolEnv({ workspace: ws });
    apply(env.ctx);
    env.agent.failFollowup = true;
    const inv = { agent: env.agent, rawInput: GENERAL_REFINE_YES, commandId: 'cmd-f', attachments: [], signal: env.exec.signal };
    const r = await handleSlashCommand(env.ctx, inv, { command: 'general-refine' });
    assert.equal(r.kind, 'error');
    assert.match(r.text, /^无法启动：唤醒失败/);
    assert.equal(fs.existsSync(path.join(ws, '_dsh', 'runs')), false);
    assert.equal(fs.existsSync(path.join(ws, 'requirements')), false);
    assert.equal(fs.existsSync(path.join(ws, 'deliverables')), false);
    const files = listIntake(ws);
    assert.equal(files.length, 1, 'request file retained for retry');
    const requestId = files[0].replace(/\.json$/, '');
    const rec = readJson(path.join(ws, '_dsh', '.intake', files[0]));
    assert.equal(rec.status, 'pending');
    assert.equal(rec.runId, null);
    assert.equal(rec.wake.ok, false);
    assert.match(rec.wake.error, /followup failed/);
    // Retry the same command after the wake channel recovers.
    env.agent.failFollowup = false;
    const r2 = await handleSlashCommand(env.ctx, { ...inv, commandId: 'cmd-f2' }, { command: 'general-refine' });
    assert.equal(r2.kind, 'success', r2.text);
    assert.equal(listIntake(ws).length, 1);
    assert.match(r2.text, new RegExp(requestId));
    assert.equal(env.agent.msgs.length, 1);
    const rec2 = readJson(path.join(ws, '_dsh', '.intake', files[0]));
    assert.equal(rec2.wake.ok, true);
    // Woken agent starts exactly one run.
    const started = await env.tools.materials_start.execute({ commandRequestId: requestId }, env.exec);
    assert.equal(started.ok, true, started.text);
    assert.equal(fs.readdirSync(path.join(ws, '_dsh', 'runs')).filter((d) => !d.startsWith('.')).length, 1);
  } finally {
    cleanup(ws);
  }
});

test('TEST-DSH-CMD-05: --yes pure flags preflight failures (missing critical fields / toolchain) do not write a request or wake', async () => {
  const ws = makeWorkspace('mw-cmd-05-');
  try {
    const env = makeToolEnv({ workspace: ws });
    apply(env.ctx);
    // custom-template has no mode/ops/structure/acceptance defaults → --yes without them is an error.
    let r = await handleSlashCommand(env.ctx, { agent: env.agent, rawInput: ' --yes --sources sources', commandId: 'c1', attachments: [], signal: env.exec.signal }, { command: 'general-refine' });
    assert.equal(r.kind, 'error');
    assert.match(r.text, /INTAKE_NEEDS_INPUT|缺少关键字段/);
    assert.equal(fs.existsSync(path.join(ws, '_dsh')), false);
    assert.equal(env.agent.msgs.length, 0);
    // Unknown enum with --yes.
    r = await handleSlashCommand(env.ctx, { agent: env.agent, rawInput: ' --yes --mode loose --ops understand --format md --structure X --accept Y --sources sources', commandId: 'c2', attachments: [], signal: env.exec.signal }, { command: 'general-refine' });
    assert.equal(r.kind, 'error');
    assert.match(r.text, /INVALID_FLAG_VALUE/);
    assert.equal(fs.existsSync(path.join(ws, '_dsh')), false);
    assert.equal(env.agent.msgs.length, 0);
    // Missing source dir is a preflight error (no request/wake).
    r = await handleSlashCommand(env.ctx, { agent: env.agent, rawInput: ' --yes --mode faithful --ops understand,organize --format md --structure 第一部分 --accept 覆盖核心结论 --sources no-such-dir', commandId: 'c3', attachments: [], signal: env.exec.signal }, { command: 'general-refine' });
    assert.equal(r.kind, 'error');
    assert.equal(fs.existsSync(path.join(ws, '_dsh', 'runs')), false);
    assert.equal(env.agent.msgs.length, 0);
  } finally {
    cleanup(ws);
  }
});

test('TEST-DSH-CMD-06: /materials status convenience lists runs read-only; attachments are ignored with a visible note; handler never throws', async () => {
  const ws = makeWorkspace('mw-cmd-06-');
  try {
    const env = makeToolEnv({ workspace: ws });
    apply(env.ctx);
    let r = await handleSlashCommand(env.ctx, { agent: env.agent, rawInput: ' status', commandId: 's1', attachments: [], signal: env.exec.signal }, { command: 'materials' });
    assert.equal(r.kind, 'success');
    assert.match(r.text, /还没有 materials run/);
    // attachments note
    r = await handleSlashCommand(env.ctx, { agent: env.agent, rawInput: ' --yes --sources sources', commandId: 'a1', attachments: [{ type: 'image', name: 'x.png' }], signal: env.exec.signal }, { command: 'digest-card' });
    assert.equal(r.kind, 'success', r.text);
    assert.match(r.text, /不使用附件，已忽略 1 个附件/);
    // start then `/materials status` shows the active run owned by this session.
    const requestId = listIntake(ws)[0].replace(/\.json$/, '');
    const started = await env.tools.materials_start.execute({ commandRequestId: requestId }, env.exec);
    assert.equal(started.ok, true, started.text);
    r = await handleSlashCommand(env.ctx, { agent: env.agent, rawInput: ' status', commandId: 's2', attachments: [], signal: env.exec.signal }, { command: 'materials' });
    assert.equal(r.kind, 'success');
    assert.match(r.text, new RegExp(started.runId));
    assert.match(r.text, /awaiting-requirement/);
    // handler must never throw: force followup to throw → error result.
    env.agent.failFollowup = true;
    r = await handleSlashCommand(env.ctx, { agent: env.agent, rawInput: ' --sources sources 整理一下', commandId: 'x', attachments: [], signal: env.exec.signal }, { command: 'digest-card' });
    assert.equal(r.kind, 'error');
    // signal already aborted → error, no writes.
    const aborted = new AbortController();
    aborted.abort();
    const before = listIntake(ws).length;
    r = await handleSlashCommand(env.ctx, { agent: env.agent, rawInput: ' --yes --sources sources', commandId: 'z', attachments: [], signal: aborted.signal }, { command: 'digest-card' });
    assert.equal(r.kind, 'error');
    assert.equal(listIntake(ws).length, before);
  } finally {
    cleanup(ws);
  }
});

test('TEST-DSH-CMD-07: global registration — /materials + bundle built-ins + user custom commands; reserved/system names are never registered; missing commands service stays inert', async () => {
  const ws = makeWorkspace('mw-cmd-07-');
  const home = fs.mkdtempSync(path.join(process.env.TEMP ?? process.env.TMPDIR ?? '/tmp', 'mw-cmd-home-'));
  const materialsHome = path.join(home, '.dsh', 'materials');
  const oldEnv = process.env.DSH_MATERIALS_HOME;
  try {
    writeUserPreset(home, { id: 'my-preset', command: 'myflow', title: '我的预设' });
    process.env.DSH_MATERIALS_HOME = materialsHome;
    const host = makeCommandHost({ workspace: ws, agents: [], existingGlobalCommands: ['plan', 'goal', 'timeline'] });
    const controller = registerCommands(host.ctx);
    assert.ok(controller);
    await controller.waitForIdle();
    await tick();
    const names = host.globalRegistrations.map((r) => r.name);
    assert.equal(names[0], 'materials', '/materials is attempted first');
    for (const builtin of BUILTIN_COMMAND_NAMES) assert.ok(names.includes(builtin), `missing builtin /${builtin}`);
    assert.ok(names.includes('myflow'), 'user custom command registered globally');
    // No duplicate registrations.
    assert.equal(new Set(names).size, names.length);
    // Every workspace-command entry is excluded from the global fallback.
    const defsLike = {
      commands: {
        'digest-card': { scope: 'bundle', preset: 'digest-card', workflow: 'general-refine', source: 'preset' },
        'user-flow': { scope: 'user', preset: 'u', workflow: 'general-refine', source: 'preset' },
        'ws-flow': { scope: 'workspace', preset: 'w', workflow: 'general-refine', source: 'preset' },
      },
      resolution: { commandShadowed: [] },
    };
    const globals = globalCommandEntries(defsLike).map((e) => e.name);
    assert.ok(globals.includes('user-flow'));
    assert.equal(globals.includes('ws-flow'), false, 'workspace commands are not global');
    // Workspace-definitions shadowing a user command still leaves the user command as global fallback.
    const shadowDefs = {
      commands: {
        'digest-card': { scope: 'bundle', preset: 'digest-card', workflow: 'general-refine', source: 'preset' },
        'myflow': { scope: 'workspace', preset: 'my-preset', workflow: 'general-refine', source: 'preset' },
      },
      resolution: { commandShadowed: [{ command: 'myflow', scope: 'user', preset: 'my-preset', workflow: 'general-refine', source: 'preset' }] },
    };
    assert.ok(globalCommandEntries(shadowDefs).some((e) => e.name === 'myflow' && e.scope === 'user'));
    // Reserved/system names never appear in any entry list.
    for (const e of globalCommandEntries(defsLike)) {
      assert.equal(e.name === 'materials', false);
      assert.equal(e.name === 'plan' || e.name === 'goal' || e.name === 'timeline', false);
      assert.equal(DSH_SYSTEM_COMMANDS.includes(e.name), false);
    }
    // user custom command handler works end-to-end through the registered global handler.
    const myflow = host.registry.global.get('myflow');
    assert.ok(myflow && typeof myflow.handler === 'function');
    const env = makeToolEnv({ workspace: ws });
    const preview = await myflow.handler({ commandId: 'g1', agent: env.agent, rawInput: ' --help', attachments: [], signal: env.exec.signal });
    assert.equal(preview.kind, 'success', preview.text);
    assert.match(preview.text, /\/myflow/);
    // Workspace command entries exclude reserved/system/builtin names and non-workspace scopes.
    const entries = workspaceCommandEntries({
      ok: true,
      commands: {
        'myflow': { scope: 'workspace', preset: 'my-preset', workflow: 'general-refine', source: 'preset' },
        'permission': { scope: 'workspace', preset: 'p', workflow: 'general-refine', source: 'preset' },
        'digest-card': { scope: 'workspace', preset: 'd', workflow: 'general-refine', source: 'preset' },
        'materials': { scope: 'workspace', preset: 'm', workflow: 'general-refine', source: 'preset' },
        'user-flow': { scope: 'user', preset: 'u', workflow: 'general-refine', source: 'preset' },
      },
    });
    assert.deepEqual(entries.map((e) => e.name), ['myflow']);

    // Missing commands/agents service: registerCommands must not throw or hang; apply still registers tools.
    let injectCalls = 0;
    const headlessCtx = {
      tools: { register() {}, guard() {} },
      get() {
        return undefined;
      },
      inject() {
        injectCalls += 1;
        return { then() { return undefined; } };
      },
      on() {},
      logger: { warn() {}, debug() {} },
    };
    const c2 = registerCommands(headlessCtx);
    assert.ok(c2);
    assert.equal(injectCalls, 1);
    // controller never awaited the optional injection: waitForIdle settles immediately.
    await c2.waitForIdle();
    host.disposeGlobal();
  } finally {
    if (oldEnv === undefined) delete process.env.DSH_MATERIALS_HOME;
    else process.env.DSH_MATERIALS_HOME = oldEnv;
    stripDir(ws);
    stripDir(home);
  }
});

test('TEST-DSH-CMD-08: dynamic workspace commands — installed per agent on agent/created / existing agents, shadow a same-name user command, skip reserved/system/subagent/taken names, and are cleaned up on disposal/unload', async () => {
  const ws = makeWorkspace('mw-cmd-08-');
  const home = fs.mkdtempSync(path.join(process.env.TEMP ?? process.env.TMPDIR ?? '/tmp', 'mw-cmd-home2-'));
  const materialsHome = path.join(home, '.dsh', 'materials');
  const oldEnv = process.env.DSH_MATERIALS_HOME;
  try {
    writeUserPreset(home, { id: 'my-preset', command: 'myflow', title: '我的预设' });
    process.env.DSH_MATERIALS_HOME = materialsHome;
    writeWorkspacePreset(ws, { id: 'my-preset', command: 'myflow', title: '工作区自定义' });
    const env = makeToolEnv({ workspace: ws });
    apply(env.ctx);
    const otherAgent = {
      id: 'ses_other',
      msgs: [],
      session: { id: 'ses_other', header: { cwd: ws, origin: 'main' }, readEvents: async () => [] },
      followup(m) {
        this.msgs.push(m);
      },
    };
    const host = makeCommandHost({ workspace: ws, agents: [env.agent, otherAgent] });
    const controller = registerCommands(host.ctx);
    assert.ok(controller);
    await controller.waitForIdle();
    await tick();

    // Both existing (non-subagent) agents get the workspace command /myflow.
    const myflowRegs = host.agentRegistrations.filter((r) => r.name === 'myflow');
    assert.equal(myflowRegs.length, 2);
    for (const reg of myflowRegs) {
      assert.equal(reg.layer, 'agent');
      assert.match(reg.description, /工作区自定义/);
    }
    // The global user command /myflow was registered too (workspace shadows it for these agents).
    assert.ok(host.registry.global.has('myflow'));
    const defs = host.registry.scoped.get(env.agent);
    assert.ok(defs.has('myflow'));
    // Call the agent-scoped handler: preview includes title from workspace definition and writes nothing.
    const entry = defs.get('myflow');
    const preview = await entry.handler({ commandId: 'd1', agent: env.agent, rawInput: ' --help', attachments: [], signal: env.exec.signal });
    assert.equal(preview.kind, 'success', preview.text);
    assert.match(preview.text, /\/myflow/);
    const yes = await entry.handler({ commandId: 'd2', agent: env.agent, rawInput: ' --yes', attachments: [], signal: env.exec.signal });
    assert.equal(yes.kind, 'success', yes.text);
    assert.equal(env.agent.msgs.length, 1);
    const requestId = listIntake(ws)[0].replace(/\.json$/, '');
    const rec = readJson(path.join(ws, '_dsh', '.intake', `${requestId}.json`));
    assert.equal(rec.command, 'myflow');
    assert.equal(rec.preset, 'my-preset');
    assert.equal(rec.yes, true);
    const started = await env.tools.materials_start.execute({ commandRequestId: requestId }, env.exec);
    assert.equal(started.ok, true, started.text);

    // New agent after plugin load → agent/created installs workspace commands; never rejects.
    const lateAgent = {
      id: 'ses_late',
      msgs: [],
      session: { id: 'ses_late', header: { cwd: ws, origin: 'main' }, readEvents: async () => [] },
      followup() {},
    };
    host.bindAgent(lateAgent);
    const results = await host.emitAndSettle('agent/created', { agent: lateAgent });
    assert.equal(results.length, 1, 'agent/created listener ran');
    await Promise.allSettled(results);
    await controller.waitForIdle();
    await tick();
    assert.ok(host.registry.scoped.get(lateAgent)?.has('myflow'), 'agent/created registers workspace command');

    // Subagent origin → skipped.
    const subAgent = {
      id: 'ses_sub',
      msgs: [],
      session: { id: 'ses_sub', header: { cwd: ws, origin: 'subagent' }, readEvents: async () => [] },
      followup() {},
    };
    host.bindAgent(subAgent);
    await host.emitAndSettle('agent/created', { agent: subAgent });
    await controller.waitForIdle();
    assert.equal(host.registry.scoped.get(subAgent), undefined);

    // Cleanup: agent/disposed removes the scoped commands.
    host.emit('agent/disposed', { agent: lateAgent });
    await tick();
    assert.equal(host.registry.scoped.get(lateAgent)?.has('myflow') ?? false, false);
    // Plugin unload (global effect disposer) removes remaining agent registrations.
    host.disposeGlobal();
    await tick();
    assert.equal(host.registry.scoped.get(env.agent)?.size ?? 0, 0);
    assert.equal(host.registry.scoped.get(otherAgent)?.size ?? 0, 0);
    assert.equal([...host.registry.scoped.values()].every((m) => m.size === 0), true);
  } finally {
    if (oldEnv === undefined) delete process.env.DSH_MATERIALS_HOME;
    else process.env.DSH_MATERIALS_HOME = oldEnv;
    stripDir(ws);
    stripDir(home);
  }
  // (b) reserved/system names and names owned by other plugins are skipped; agent/created never throws even if inject throws.
  {
    const ws2 = makeWorkspace('mw-cmd-08b-');
    try {
      writeWorkspacePreset(ws2, { id: 'perm-preset', command: 'permission', title: '权限命令' });
      writeWorkspacePreset(ws2, { id: 'foo-preset', command: 'foo', title: '占用命令' });
      const env = makeToolEnv({ workspace: ws2 });
      const host = makeCommandHost({ workspace: ws2, agents: [env.agent], existingGlobalCommands: ['foo', 'plan', 'permission'] });
      const controller = registerCommands(host.ctx);
      await controller.waitForIdle();
      await tick();
      const names = host.agentRegistrations.map((r) => r.name);
      assert.equal(names.includes('permission'), false, 'DSH system command name must not be shadowed');
      assert.equal(names.includes('foo'), false, 'command owned by another plugin must not be shadowed');
      assert.equal(host.registry.scoped.get(env.agent), undefined);
      // agent/created listener failure containment: agent.ctx.inject throws → no rejected listener.
      const badAgent = {
        id: 'ses_bad',
        session: { id: 'ses_bad', header: { cwd: ws2, origin: 'main' }, readEvents: async () => [] },
        ctx: {
          inject() {
            throw new Error('inject exploded');
          },
        },
        followup() {},
      };
      const res = await host.emitAndSettle('agent/created', { agent: badAgent });
      await Promise.allSettled(res);
      await controller.waitForIdle();
      assert.ok(controller.diagnostics.some((d) => /注入失败|inject/.test(d.message)));
      host.disposeGlobal();
    } finally {
      cleanup(ws2);
    }
  }
});

test('TEST-DSH-CMD-09: wake message builder — four fields, freeze, unique ids, marker; command result never claims a run was created', async () => {
  const a = buildWakeMessage('hello');
  const b = buildWakeMessage('hello');
  assert.notEqual(a.id, b.id);
  assert.equal(a.role, 'user');
  assert.deepEqual(a.content, [{ type: 'text', text: 'hello' }]);
  assert.deepEqual(a.source, { kind: 'user' });
  assert.equal(Object.isFrozen(a), true);
  assert.equal(Object.isFrozen(a.content[0]), true);
  assert.equal(Object.isFrozen(a.source), true);

  const ws = makeWorkspace('mw-cmd-09-');
  try {
    const env = makeToolEnv({ workspace: ws });
    apply(env.ctx);
    const r = await handleSlashCommand(env.ctx, { agent: env.agent, rawInput: GENERAL_REFINE_YES, commandId: 'c', attachments: [], signal: env.exec.signal }, { command: 'general-refine' });
    assert.equal(r.kind, 'success');
    assert.equal(/已创建 run|运行已启动|已启动 run/.test(r.text), false, 'handler result must not claim the run was created');
    assert.match(r.text, /已提交启动请求/);
    assert.match(r.text, /若运行未出现，请重发同一命令或使用 \/materials status 查看/);
    assert.equal(env.agent.msgs.length, 1);
  } finally {
    cleanup(ws);
  }
});
