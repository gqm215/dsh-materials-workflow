// DSH adapter: raw tool registration, strict manual input validation, workspace
// resolution (no process.cwd / remote host rejected), materials_start command +
// NL (A8) paths, status/submit/resume/task/ledger/verify wiring.
// TEST-DSH-TOOLS-01…10
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { apply, inject, name } from '../../index.js';
import { handleSlashCommand } from '../../src/dsh/commands.js';
import { completionDisclosure } from '../../src/dsh/tools.js';
import {
  makeWorkspace,
  cleanup,
  readJson,
  listIntake,
  FULL_CUSTOM,
  GENERAL_REFINE_FLAGS,
  GENERAL_REFINE_YES,
  userMessageEvent,
  toolCallEvent,
  makeToolEnv,
  tick,
} from './dsh-helpers.mjs';

const TOOL_NAMES = [
  'materials_start', 'materials_status', 'materials_submit', 'materials_approve',
  'materials_revise', 'materials_resume', 'materials_task', 'materials_ledger', 'materials_verify',
];

test('TEST-DSH-TOOLS-01: apply registers exactly the nine raw tools + guard; inject is only [tools]; works headless', async () => {
  assert.equal(name, 'materials-workflow');
  assert.deepEqual([...inject], ['tools']);
  const ws = makeWorkspace('mw-dsh-t01-');
  try {
    const env = makeToolEnv({ workspace: ws });
    apply(env.ctx);
    assert.deepEqual(Object.keys(env.tools).sort(), [...TOOL_NAMES].sort());
    assert.equal(typeof env.getGuard(), 'function');
    for (const toolName of TOOL_NAMES) {
      const def = env.tools[toolName];
      assert.equal(def.name, toolName);
      assert.equal(def.host, 'independent');
      assert.equal(typeof def.execute, 'function');
      assert.equal(def.parameters.type, 'object');
      assert.equal(def.parameters.additionalProperties, false);
      assert.equal(def.output.schema.type, 'object');
      assert.equal(def.output.schema.additionalProperties, true);
      assert.equal(def.output.schema.required.includes('text'), true);
      assert.equal(typeof def.output.render, 'function');
      const rendered = def.output.render({}, { text: '你好', structured: { a: 1 } });
      assert.ok(Array.isArray(rendered));
      assert.equal(rendered[0].type, 'text');
      assert.match(rendered[0].text, /你好/);
    }
    // Output schema uses only supported JSON-schema keywords.
    const supported = new Set(['type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const', 'description', 'title', 'default', 'examples']);
    const walk = (node, at) => {
      if (!node || typeof node !== 'object') return;
      for (const key of Object.keys(node)) {
        assert.equal(supported.has(key), true, `${at}: unsupported output-schema keyword ${key}`);
      }
      for (const [k, v] of Object.entries(node.properties ?? {})) walk(v, `${at}.properties.${k}`);
      if (node.items) walk(node.items, `${at}.items`);
      for (const [i, v] of (node.oneOf ?? []).entries()) walk(v, `${at}.oneOf[${i}]`);
    };
    for (const toolName of TOOL_NAMES) walk(env.tools[toolName].output.schema, toolName);
  } finally {
    cleanup(ws);
  }
});

test('TEST-DSH-TOOLS-02: manual validation rejects unknown keys, actor/owner/decision injection and bad types', async () => {
  const ws = makeWorkspace('mw-dsh-t02-');
  try {
    const env = makeToolEnv({ workspace: ws });
    apply(env.ctx);
    const call = (tool, args) => env.tools[tool].execute(args, env.exec);

    // Model cannot smuggle identity / authority / approval from parameters.
    for (const bad of [
      { source: 'nl', candidate: FULL_CUSTOM.candidate, provenance: FULL_CUSTOM.provenance, userUtterance: FULL_CUSTOM.utterance },
      { source: 'nl', candidate: FULL_CUSTOM.candidate, actor: { sessionId: 'evil' } },
      { source: 'nl', owner: 'evil' },
      { source: 'nl', commandRequestId: 42 },
      { source: 'command' },
      { source: 'other' },
    ]) {
      const r = await call('materials_start', bad);
      assert.equal(r.ok, false, JSON.stringify(bad));
      assert.equal(r.code, 'INVALID_ARGUMENT');
      assert.equal(typeof r.text, 'string');
    }
    // approval parameters never include decision/answer/humanApproval.
    for (const bad of [
      { expectedRevision: 1, decision: 'approve' },
      { expectedRevision: 1, answer: 'yes' },
      { expectedRevision: 1, humanApproval: 'approved' },
      { expectedRevision: '1' },
      { expectedRevision: 0 },
      {},
    ]) {
      const r = await call('materials_approve', bad);
      assert.equal(r.ok, false, JSON.stringify(bad));
      assert.equal(r.code, 'INVALID_ARGUMENT');
    }
    // submit: required stage/expectedRevision/summary + stage pattern.
    for (const bad of [
      {},
      { stage: 'extract', expectedRevision: 1 },
      { stage: 'extract', expectedRevision: 1, summary: '   ' },
      { stage: 'Extract!', expectedRevision: 1, summary: 'x' },
      { stage: 'extract', expectedRevision: 1.5, summary: 'x' },
      { stage: 'extract', expectedRevision: 1, summary: 'x', extra: true },
    ]) {
      const r = await call('materials_submit', bad);
      assert.equal(r.ok, false, JSON.stringify(bad));
      assert.equal(r.code, 'INVALID_ARGUMENT');
    }
    // revise requires changes object + reason.
    for (const bad of [
      { expectedRevision: 1, changes: {}, reason: 'x' },
      { expectedRevision: 1, changes: [], reason: 'x' },
      { expectedRevision: 1, changes: { mode: 'faithful' } },
      { expectedRevision: 1, changes: { mode: 'faithful' }, reason: 'x', extra: 1 },
    ]) {
      const r = await call('materials_revise', bad);
      assert.equal(r.ok, false, JSON.stringify(bad));
      assert.equal(r.code, 'INVALID_ARGUMENT');
    }
    // task / ledger / verify argument contracts.
    let r = await call('materials_task', { action: 'nope' });
    assert.equal(r.code, 'INVALID_ARGUMENT');
    r = await call('materials_task', { action: 'claim' });
    assert.equal(r.code, 'INVALID_ARGUMENT');
    r = await call('materials_task', { action: 'create' });
    assert.equal(r.code, 'INVALID_ARGUMENT');
    r = await call('materials_task', { action: 'create', tasks: 'x' });
    assert.equal(r.code, 'INVALID_ARGUMENT');
    r = await call('materials_ledger', { action: 'bogus' });
    assert.equal(r.code, 'INVALID_ARGUMENT');
    r = await call('materials_ledger', { action: 'summary', actor: 'x' });
    assert.equal(r.code, 'INVALID_ARGUMENT');
    r = await call('materials_verify', { action: 'next' });
    assert.equal(r.code, 'RUN_REQUIRED');
    r = await call('materials_verify', { run: 'r-1', action: 'bogus' });
    assert.equal(r.code, 'VERIFY_ACTION_REQUIRED');
    r = await call('materials_verify', { run: 'r-1', action: 'claim' });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'INVALID_ARGUMENT');
    r = await call('materials_verify', { run: 'r-1', action: 'submit', taskId: 'VT-001' });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'INVALID_ARGUMENT');
    // status detail type.
    r = await call('materials_status', { detail: 'everything' });
    assert.equal(r.code, 'INVALID_ARGUMENT');
    // Nothing was created by invalid calls.
    assert.equal(fs.existsSync(path.join(ws, '_dsh')), false);
  } finally {
    cleanup(ws);
  }
});

test('TEST-DSH-TOOLS-03: workspace comes from exec.agent + workingDirectory; missing agent / remote host / ensure failure are rejected (never process.cwd)', async () => {
  const ws = makeWorkspace('mw-dsh-t03-');
  try {
    const env = makeToolEnv({ workspace: ws });
    apply(env.ctx);
    // No owning agent → ACTOR_UNAVAILABLE (and nothing written to process.cwd).
    const before = fs.readdirSync(process.cwd()).sort();
    let r = await env.tools.materials_start.execute({ source: 'nl' }, { callId: 'c', signal: new AbortController().signal });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'ACTOR_UNAVAILABLE');
    r = await env.tools.materials_status.execute({}, { callId: 'c', signal: new AbortController().signal });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'ACTOR_UNAVAILABLE');
    assert.deepEqual(fs.readdirSync(process.cwd()).sort(), before);

    // Remote exec host → EXEC_HOST_UNSUPPORTED, before any write.
    const remoteEnv = makeToolEnv({ workspace: ws, remoteHost: { id: 'ssh:devbox', cwd: '/srv/ws' } });
    apply(remoteEnv.ctx);
    r = await remoteEnv.tools.materials_start.execute({ source: 'nl' }, remoteEnv.exec);
    assert.equal(r.ok, false);
    assert.equal(r.code, 'EXEC_HOST_UNSUPPORTED');
    assert.match(r.text, /仅支持本地工作区/);
    assert.equal(fs.existsSync(path.join(ws, '_dsh')), false);

    // workingDirectory.ensure throws → WORKING_DIRECTORY_UNAVAILABLE (not process.cwd fallback).
    const env2 = makeToolEnv({ workspace: ws });
    env2.wd.ensure = async () => {
      const err = new Error('gone');
      err.code = 'WORKING_DIRECTORY_UNAVAILABLE';
      throw err;
    };
    apply(env2.ctx);
    r = await env2.tools.materials_status.execute({}, env2.exec);
    assert.equal(r.ok, false);
    assert.equal(r.code, 'WORKING_DIRECTORY_UNAVAILABLE');
  } finally {
    cleanup(ws);
  }
});

test('TEST-DSH-TOOLS-04: command path — handler writes request and wakes; materials_start creates exactly one run, updates .intake, replays idempotently', async () => {
  const ws = makeWorkspace('mw-dsh-t04-');
  try {
    const env = makeToolEnv({ workspace: ws });
    apply(env.ctx);
    const cmd = await handleSlashCommand(env.ctx, { agent: env.agent, rawInput: GENERAL_REFINE_YES, commandId: 'cmd-1', attachments: [], signal: env.exec.signal }, { command: 'general-refine' });
    assert.equal(cmd.kind, 'success', cmd.text);
    assert.match(cmd.text, /已提交启动请求/);
    assert.equal(env.agent.msgs.length, 1);
    const files = listIntake(ws);
    assert.equal(files.length, 1);
    const requestId = files[0].replace(/\.json$/, '');
    const rec = readJson(path.join(ws, '_dsh', '.intake', files[0]));
    assert.equal(rec.requestId, requestId);
    assert.equal(rec.yes, true);
    assert.equal(rec.command, 'general-refine');
    assert.equal(rec.owner, 'ses_owner');
    assert.ok(rec.createdAt);
    // handler did NOT create a run.
    assert.equal(fs.existsSync(path.join(ws, '_dsh', 'runs')), false);
    assert.equal(fs.existsSync(path.join(ws, 'requirements')), false);
    assert.equal(fs.existsSync(path.join(ws, 'deliverables')), false);

    // Agent calls materials_start with commandRequestId (wake instruction).
    const wakeText = env.agent.msgs[0].content[0].text;
    assert.match(wakeText, /materials_start\(\{ "commandRequestId": "/);
    assert.match(wakeText, /无需 NL 抽取/);
    assert.match(wakeText, /<!--materials:wake-->/);
    const started = await env.tools.materials_start.execute({ commandRequestId: requestId }, env.exec);
    assert.equal(started.ok, true, started.text);
    assert.equal(started.status, 'started');
    assert.equal(started.replayed, false);
    assert.equal(started.authority, 'request');
    assert.equal(started.authorityUnavailable, false);
    assert.match(started.runId, /^custom-template-\d{8}-[0-9a-f]{4}$/);
    assert.equal(started.next.tool, 'materials_approve');
    assert.equal(started.next.gate, 'requirement');
    assert.equal(started.next.args.run, started.runId);
    assert.ok(started.next.args.expectedRevision >= 1);
    assert.match(started.text, /需求单卡/);
    assert.match(started.text, /需求确认门/);
    assert.equal(started.structured.status, 'started');
    assert.equal(started.structured.replayed, false);
    assert.equal(started.structured.authority, 'request');
    // exactly one run / requirement / manifest; requirement is engine-written and byte-equal to snapshot.
    const runDir = path.join(ws, '_dsh', 'runs', started.runId);
    assert.equal(fs.existsSync(runDir), true);
    const runDirs = fs.readdirSync(path.join(ws, '_dsh', 'runs')).filter((d) => !d.startsWith('.'));
    assert.deepEqual(runDirs, [started.runId]);
    const reqText = fs.readFileSync(path.join(ws, 'requirements', `${started.runId}.json`), 'utf8');
    assert.equal(fs.readFileSync(path.join(runDir, '.workflow', 'requirement.json'), 'utf8'), reqText);
    const req = JSON.parse(reqText);
    assert.equal(req.provenance.mode.source, 'flag');
    assert.equal(req.sources.dirs[0], 'sources');
    // .intake request updated to started + runId; wake ok.
    const recAfter = readJson(path.join(ws, '_dsh', '.intake', `${requestId}.json`));
    assert.equal(recAfter.status, 'started');
    assert.equal(recAfter.runId, started.runId);
    assert.equal(recAfter.wake.ok, true);
    // request.json archived the command request.
    const savedRequest = readJson(path.join(runDir, '.workflow', 'request.json'));
    assert.equal(savedRequest.kind, 'materials-workflow/start-request');
    assert.equal(savedRequest.commandRequestId, requestId);
    assert.equal(savedRequest.source, 'command');
    assert.equal(savedRequest.idempotencyKey, requestId);

    // Replay: same commandRequestId → same run, replayed:true, no second run/requirement.
    const replay = await env.tools.materials_start.execute({ commandRequestId: requestId }, env.exec);
    assert.equal(replay.ok, true);
    assert.equal(replay.status, 'started');
    assert.equal(replay.replayed, true);
    assert.equal(replay.runId, started.runId);
    assert.equal(replay.authority, 'request');
    assert.deepEqual(fs.readdirSync(path.join(ws, '_dsh', 'runs')).filter((d) => !d.startsWith('.')), [started.runId]);
    // different candidate for the same request file is ignored: the request file is authoritative.
    const replay2 = await env.tools.materials_start.execute({ commandRequestId: requestId, candidate: { mode: 'expand' } }, env.exec);
    assert.equal(replay2.replayed, true);
    assert.equal(replay2.runId, started.runId);
  } finally {
    cleanup(ws);
  }
});

test('TEST-DSH-TOOLS-05: pure NL A8 — host session-log authority starts; missing authority → preview/needs_input only; model userUtterance never supplies authority', async () => {
  // (a) real host authority, wake message before the real user message is skipped.
  {
    const ws = makeWorkspace('mw-dsh-t05a-');
    try {
      const events = [
        userMessageEvent(1, '[materials] 旧的合成唤醒 <!--materials:wake--> 用 custom-template …'),
        userMessageEvent(2, '这是更早的闲聊'),
        userMessageEvent(3, FULL_CUSTOM.utterance),
        toolCallEvent(4, 'call-nl-1'),
      ];
      const env = makeToolEnv({ workspace: ws, events });
      apply(env.ctx);
      const r = await env.tools.materials_start.execute({ source: 'nl', candidate: FULL_CUSTOM.candidate, provenance: FULL_CUSTOM.provenance }, env.execFor(env.agent, 'call-nl-1'));
      assert.equal(r.ok, true, r.text);
      assert.equal(r.status, 'started');
      assert.equal(r.authority, 'session-log');
      assert.equal(r.authorityUnavailable, false);
      assert.equal(r.replayed, false);
      assert.ok(r.runId);
      assert.equal(r.next.tool, 'materials_approve');
      assert.equal(r.next.gate, 'requirement');
      assert.ok(fs.existsSync(path.join(ws, 'requirements', `${r.runId}.json`)));
      // pure-NL idempotency index recorded; same call again replays the same run.
      const idemDir = path.join(ws, '_dsh', '.intake', 'idempotency');
      assert.equal(fs.existsSync(idemDir), true);
      const again = await env.tools.materials_start.execute({ source: 'nl', candidate: FULL_CUSTOM.candidate, provenance: FULL_CUSTOM.provenance }, env.execFor(env.agent, 'call-nl-2'));
      assert.equal(again.status, 'started');
      assert.equal(again.replayed, true);
      assert.equal(again.runId, r.runId);
      const runDirs = fs.readdirSync(path.join(ws, '_dsh', 'runs')).filter((d) => !d.startsWith('.'));
      assert.equal(runDirs.length, 1);
    } finally {
      cleanup(ws);
    }
  }
  // (b) no authority (empty session / only wake message) → never started, explicit authorityUnavailable.
  {
    const ws = makeWorkspace('mw-dsh-t05b-');
    try {
      const events = [userMessageEvent(1, '[materials] 合成唤醒 <!--materials:wake-->')];
      const env = makeToolEnv({ workspace: ws, events });
      apply(env.ctx);
      const r = await env.tools.materials_start.execute({ source: 'nl', candidate: FULL_CUSTOM.candidate, provenance: FULL_CUSTOM.provenance }, env.exec);
      assert.equal(r.ok, true, r.text);
      assert.notEqual(r.status, 'started');
      assert.ok(['needs_input', 'preview'].includes(r.status), r.status);
      assert.equal(r.runId, null);
      assert.equal(r.authority, 'unavailable');
      assert.equal(r.authorityUnavailable, true);
      assert.equal(r.pendingQuestions.some((q) => q.reason === 'authority-unavailable'), true);
      assert.match(r.text, /authorityUnavailable=true|权威/);
      assert.equal(fs.existsSync(path.join(ws, '_dsh', 'runs')), false);
      assert.equal(fs.existsSync(path.join(ws, 'requirements')), false);
      assert.equal(fs.existsSync(path.join(ws, 'deliverables')), false);
      // No idempotency index / run created for an unstarted NL call.
      assert.equal(fs.existsSync(path.join(ws, '_dsh', '.intake', 'idempotency')), false);
    } finally {
      cleanup(ws);
    }
  }
  // (c) session read failure → authority unavailable, model text is never used.
  {
    const ws = makeWorkspace('mw-dsh-t05c-');
    try {
      const env = makeToolEnv({ workspace: ws });
      env.agent.session.readEvents = async () => {
        throw new Error('session log locked');
      };
      apply(env.ctx);
      const r = await env.tools.materials_start.execute({ source: 'nl', candidate: FULL_CUSTOM.candidate, provenance: FULL_CUSTOM.provenance, userSaid: FULL_CUSTOM.utterance }, env.exec);
      // userSaid is an unknown key → rejected (model cannot smuggle utterance at all).
      assert.equal(r.ok, false);
      assert.equal(r.code, 'INVALID_ARGUMENT');
      const r2 = await env.tools.materials_start.execute({ source: 'nl', candidate: FULL_CUSTOM.candidate, provenance: FULL_CUSTOM.provenance }, env.exec);
      assert.notEqual(r2.status, 'started');
      assert.equal(r2.authority, 'unavailable');
      assert.equal(r2.authorityUnavailable, true);
      assert.equal(fs.existsSync(path.join(ws, '_dsh', 'runs')), false);
    } finally {
      cleanup(ws);
    }
  }
});

test('TEST-DSH-TOOLS-06: command request with yes:false (NL preview) → preview only, no run; unknown commandRequestId → error, no fallback to model text', async () => {
  const ws = makeWorkspace('mw-dsh-t06-');
  try {
    const env = makeToolEnv({ workspace: ws });
    apply(env.ctx);
    const raw = ` --mode faithful --ops understand,organize --format md --structure 第一部分 --accept 覆盖核心结论 --sources sources 把 sources 里的资料整理成 md`;
    const cmd = await handleSlashCommand(env.ctx, { agent: env.agent, rawInput: raw, commandId: 'cmd-1', attachments: [], signal: env.exec.signal }, { command: 'general-refine' });
    assert.equal(cmd.kind, 'success', cmd.text);
    assert.equal(env.agent.msgs.length, 1);
    const requestId = listIntake(ws)[0].replace(/\.json$/, '');
    const rec = readJson(path.join(ws, '_dsh', '.intake', `${requestId}.json`));
    assert.equal(rec.yes, false);
    assert.equal(rec.nlPrompt, '把 sources 里的资料整理成 md');
    assert.match(env.agent.msgs[0].content[0].text, /yes=false/);

    const r = await env.tools.materials_start.execute({ commandRequestId: requestId }, env.exec);
    assert.equal(r.ok, true, r.text);
    assert.equal(r.status, 'preview');
    assert.equal(r.authority, 'request');
    assert.equal(r.runId, null);
    assert.equal(r.replayed, false);
    assert.equal(fs.existsSync(path.join(ws, '_dsh', 'runs')), false);
    assert.equal(fs.existsSync(path.join(ws, 'requirements')), false);
    assert.equal(fs.existsSync(path.join(ws, 'deliverables')), false);
    // still preview after resend (yes remains false in the authoritative request).
    const r2 = await env.tools.materials_start.execute({ commandRequestId: requestId, yes: true, candidate: { mode: 'synthesize' } }, env.exec);
    assert.equal(r2.ok, false); // `yes` is not a legal model parameter at all
    assert.equal(r2.code, 'INVALID_ARGUMENT');

    // Unknown request id → error, never falls back to model-supplied text.
    const missing = await env.tools.materials_start.execute({ commandRequestId: 'unknown-request-xyz', source: 'nl', candidate: FULL_CUSTOM.candidate, provenance: FULL_CUSTOM.provenance }, env.exec);
    assert.equal(missing.ok, false);
    assert.equal(missing.status, 'error');
    assert.equal(missing.code, 'COMMAND_REQUEST_NOT_FOUND');
    assert.equal(fs.existsSync(path.join(ws, '_dsh', 'runs')), false);
  } finally {
    cleanup(ws);
  }
});

test('TEST-DSH-TOOLS-07: status — explicit run, omitted run picks owner active run, other owner gets NO_ACTIVE_RUN + runs list', async () => {
  const ws = makeWorkspace('mw-dsh-t07-');
  try {
    const env = makeToolEnv({ workspace: ws });
    apply(env.ctx);
    const cmd = await handleSlashCommand(env.ctx, { agent: env.agent, rawInput: GENERAL_REFINE_YES, commandId: 'cmd-1', attachments: [], signal: env.exec.signal }, { command: 'general-refine' });
    assert.equal(cmd.kind, 'success', cmd.text);
    const requestId = listIntake(ws)[0].replace(/\.json$/, '');
    const started = await env.tools.materials_start.execute({ commandRequestId: requestId }, env.exec);
    assert.equal(started.ok, true, started.text);

    // explicit run
    const st = await env.tools.materials_status.execute({ run: started.runId }, env.exec);
    assert.equal(st.ok, true, st.text);
    assert.equal(st.runId, started.runId);
    assert.equal(st.revision, 1);
    assert.equal(st.status, 'active');
    assert.equal(st.derivedState, 'awaiting-requirement');
    assert.equal(st.next.tool, 'materials_approve');
    assert.equal(st.structured.revision, 1);
    assert.equal(st.structured.currentStage.id, 'confirm-requirement');
    assert.ok(st.structured.requirement, 'status exposes requirement');
    assert.match(st.text, /需求|run /);
    // owner, run omitted → latest active run owned by this session
    const auto = await env.tools.materials_status.execute({}, env.exec);
    assert.equal(auto.ok, true);
    assert.equal(auto.runId, started.runId);

    // other session (not owner) with run omitted → NO_ACTIVE_RUN and runs listed (any session can read explicit run).
    const otherAgent = { id: 'ses_other', session: { id: 'ses_other', header: { cwd: ws, origin: 'main' }, readEvents: async () => [] } };
    const otherExec = env.execFor(otherAgent, 'call-o');
    const noActive = await env.tools.materials_status.execute({}, otherExec);
    assert.equal(noActive.ok, false);
    assert.equal(noActive.code, 'NO_ACTIVE_RUN');
    assert.equal(noActive.runs.length, 1);
    assert.equal(noActive.runs[0].runId, started.runId);
    assert.match(noActive.text, new RegExp(started.runId));
    const readOnly = await env.tools.materials_status.execute({ run: started.runId }, otherExec);
    assert.equal(readOnly.ok, true);
    assert.equal(readOnly.runId, started.runId);

    // unknown run id → error result, not a throw.
    const bad = await env.tools.materials_status.execute({ run: 'does-not-exist' }, env.exec);
    assert.equal(bad.ok, false);
    assert.equal(typeof bad.code, 'string');
    // summary mode is shorter but still reports the run.
    const summary = await env.tools.materials_status.execute({ run: started.runId, detail: 'summary' }, env.exec);
    assert.equal(summary.ok, true);
    assert.equal(summary.structured.requirement, undefined);
  } finally {
    cleanup(ws);
  }
});

test('TEST-DSH-TOOLS-08: submit — approval stage cannot be advanced by submit; stale expectedRevision → STALE_STATE; no side effects', async () => {
  const ws = makeWorkspace('mw-dsh-t08-');
  try {
    const env = makeToolEnv({ workspace: ws });
    apply(env.ctx);
    const cmd = await handleSlashCommand(env.ctx, { agent: env.agent, rawInput: GENERAL_REFINE_YES, commandId: 'cmd-1', attachments: [], signal: env.exec.signal }, { command: 'general-refine' });
    assert.equal(cmd.kind, 'success', cmd.text);
    const requestId = listIntake(ws)[0].replace(/\.json$/, '');
    const started = await env.tools.materials_start.execute({ commandRequestId: requestId }, env.exec);
    assert.equal(started.ok, true, started.text);

    const r = await env.tools.materials_submit.execute({ run: started.runId, stage: 'confirm-requirement', expectedRevision: 1, summary: '试图跳过审批' }, env.exec);
    assert.equal(r.ok, false);
    assert.equal(r.code, 'APPROVAL_REQUIRED');
    assert.match(r.text, /APPROVAL_REQUIRED/);
    const stateBefore = readJson(path.join(ws, '_dsh', 'runs', started.runId, '.workflow', 'state.json'));
    assert.equal(stateBefore.revision, 1);
    assert.equal(stateBefore.currentStageIndex, 1);

    const stale = await env.tools.materials_submit.execute({ run: started.runId, stage: 'extract', expectedRevision: 99, summary: '旧 revision' }, env.exec);
    assert.equal(stale.ok, false);
    assert.equal(stale.code, 'STALE_STATE');
    const stateAfter = readJson(path.join(ws, '_dsh', 'runs', started.runId, '.workflow', 'state.json'));
    assert.equal(stateAfter.revision, 1);
    assert.equal(stateAfter.currentStageIndex, 1);
  } finally {
    cleanup(ws);
  }
});

test('TEST-DSH-TOOLS-09: resume — single ownership hand-off; old owner writes are rejected; second resume is RESUME_NOT_ALLOWED', async () => {
  const ws = makeWorkspace('mw-dsh-t09-');
  try {
    const env = makeToolEnv({ workspace: ws, secondAgent: { id: 'ses_new' } });
    apply(env.ctx);
    const cmd = await handleSlashCommand(env.ctx, { agent: env.agent, rawInput: GENERAL_REFINE_YES, commandId: 'cmd-1', attachments: [], signal: env.exec.signal }, { command: 'general-refine' });
    assert.equal(cmd.kind, 'success', cmd.text);
    const requestId = listIntake(ws)[0].replace(/\.json$/, '');
    const started = await env.tools.materials_start.execute({ commandRequestId: requestId }, env.exec);
    assert.equal(started.ok, true, started.text);
    const newExec = env.execFor(env.second, 'call-resume');

    // owner calling resume → idempotent briefing, no owner change.
    const self = await env.tools.materials_resume.execute({ run: started.runId }, env.exec);
    assert.equal(self.ok, true, self.text);
    assert.equal(self.owner, true);
    assert.equal(self.changed, false);
    assert.equal(self.ownerSessionId, 'ses_owner');

    // fresh non-producer non-verifier session takes ownership once.
    const handoff = await env.tools.materials_resume.execute({ run: started.runId, expectedRevision: 1 }, newExec);
    assert.equal(handoff.ok, true, handoff.text);
    assert.equal(handoff.changed, true);
    assert.equal(handoff.ownerSessionId, 'ses_new');
    assert.equal(handoff.previousOwnerSessionId, 'ses_owner');
    assert.equal(handoff.revision, 2);
    assert.match(handoff.text, /所有权已单次交接/);
    assert.equal(handoff.next.tool, 'materials_approve');

    // old owner now read-only: submit/approve rejected with NOT_RUN_OWNER.
    const oldApprove = await env.tools.materials_approve.execute({ run: started.runId, expectedRevision: 2 }, env.exec);
    assert.equal(oldApprove.ok, false);
    assert.equal(oldApprove.code, 'NOT_RUN_OWNER');
    const oldSubmit = await env.tools.materials_submit.execute({ run: started.runId, stage: 'confirm-requirement', expectedRevision: 2, summary: 'old owner' }, env.exec);
    assert.equal(oldSubmit.ok, false);
    assert.equal(oldSubmit.code, 'NOT_RUN_OWNER');

    // second hand-off is not allowed (any session).
    const thirdAgent = { id: 'ses_third', session: { id: 'ses_third', header: { cwd: ws, origin: 'main' }, readEvents: async () => [] } };
    const second = await env.tools.materials_resume.execute({ run: started.runId }, env.execFor(thirdAgent, 'call-third'));
    assert.equal(second.ok, false);
    assert.equal(second.code, 'RESUME_NOT_ALLOWED');
    const oldResume = await env.tools.materials_resume.execute({ run: started.runId }, env.exec);
    assert.equal(oldResume.ok, false);
    // run is required.
    const missing = await env.tools.materials_resume.execute({}, env.exec);
    assert.equal(missing.ok, false);
    assert.equal(missing.code, 'INVALID_ARGUMENT');
  } finally {
    cleanup(ws);
  }
});

test('TEST-DSH-TOOLS-11: completion disclosure (§6.6.3) names deliverable + sha256, report path, acceptanceMet, gaps, humanApproval, independent verification and limitations', () => {
  const view = {
    status: 'completed',
    runId: 'digest-card-20261230-abcd',
    deliverable: { file: 'deliverable.md', path: 'deliverables/digest-card-20261230-abcd/deliverable.md', bytes: 8123, sha256: 'a'.repeat(64) },
    evidence: { dir: 'evidence/digest-card-20261230-abcd', status: 'complete', generatedFromRevision: 9 },
    outcome: {
      acceptanceMet: false,
      acceptance: { met: 2, partial: 1, unmet: 1 },
      gaps: 2,
      humanApproval: 'approved',
      acceptedGapIds: ['G-0002'],
      evidenceDir: 'evidence/digest-card-20261230-abcd',
      deliverableSha256: 'a'.repeat(64),
    },
    gaps: { open: 1, accepted: 1, resolved: 0 },
    verification: {
      tasks: [
        { id: 'VT-001', status: 'done', verdict: 'pass' },
        { id: 'VT-002', status: 'done', verdict: 'revise' },
      ],
    },
  };
  const text = completionDisclosure(view);
  assert.match(text, /完成披露/);
  assert.match(text, /交付物：deliverables\/digest-card-20261230-abcd\/deliverable\.md/);
  assert.match(text, new RegExp(`sha256 ${'a'.repeat(64)}`));
  assert.match(text, /证明报告：evidence\/digest-card-20261230-abcd\/report\.md/);
  assert.match(text, /acceptanceMet=false/);
  assert.match(text, /达成 2 \/ 部分达成 1 \/ 未达成 1/);
  assert.match(text, /humanApproval：approved/);
  assert.match(text, /open=1，accepted=1，resolved=0；acceptedGapIds=G-0002/);
  assert.match(text, /独立验证：1\/2 个验证任务 verdict=pass；未通过：VT-002\(revise\)/);
  assert.match(text, /存在未达成\/部分达成的验收项/);
  assert.match(text, /同模型不同会话/);
  assert.equal(completionDisclosure({ status: 'active' }), '');
  // non-human approval is disclosed, not passed off as human approval.
  const waived = completionDisclosure({ ...view, outcome: { ...view.outcome, acceptanceMet: true, humanApproval: 'waived', acceptance: { met: 4, partial: 0, unmet: 0 }, acceptedGapIds: [] }, gaps: { open: 0, accepted: 0, resolved: 0 }, verification: { tasks: [{ id: 'VT-001', verdict: 'pass' }] } });
  assert.match(waived, /humanApproval：waived/);
  assert.match(waived, /humanApproval=waived（非人工审批路径/);
  assert.equal(/存在未达成/.test(waived), false);
});

test('TEST-DSH-TOOLS-10: task/ledger/verify tools are wired to the engine (role & stage errors surface as structured results)', async () => {
  const ws = makeWorkspace('mw-dsh-t10-');
  try {
    const env = makeToolEnv({ workspace: ws });
    apply(env.ctx);
    const cmd = await handleSlashCommand(env.ctx, { agent: env.agent, rawInput: GENERAL_REFINE_YES, commandId: 'cmd-1', attachments: [], signal: env.exec.signal }, { command: 'general-refine' });
    assert.equal(cmd.kind, 'success', cmd.text);
    const requestId = listIntake(ws)[0].replace(/\.json$/, '');
    const started = await env.tools.materials_start.execute({ commandRequestId: requestId }, env.exec);
    assert.equal(started.ok, true, started.text);
    const run = started.runId;

    // materials_task status works; create outside plan/verify-lock window is locked.
    let r = await env.tools.materials_task.execute({ run, action: 'status' }, env.exec);
    assert.equal(r.ok, true, r.text);
    assert.match(r.text, /任务板/);
    r = await env.tools.materials_task.execute({ run, action: 'create', tasks: [{ kind: 'extract', role: 'producer', title: 't', stageId: 'extract', outputContract: { artifacts: ['10_brief/x.md'] } }] }, env.exec);
    assert.equal(r.ok, false);
    assert.equal(r.code, 'TASK_BOARD_LOCKED');

    // materials_ledger summary is read-only and works before verify.
    r = await env.tools.materials_ledger.execute({ run, action: 'summary' }, env.exec);
    assert.equal(r.ok, true, r.text);
    assert.equal(r.action, 'summary');
    r = await env.tools.materials_ledger.execute({ run, action: 'next', limit: 5 }, env.exec);
    assert.equal(r.ok, true, r.text);

    // materials_verify: next works for owner (read); claim by owner → NOT_A_VERIFIER.
    r = await env.tools.materials_verify.execute({ run, action: 'next' }, env.exec);
    assert.equal(r.ok, true, r.text);
    r = await env.tools.materials_verify.execute({ run, action: 'claim', taskId: 'VT-001' }, env.exec);
    assert.equal(r.ok, false);
    assert.equal(r.code, 'NOT_A_VERIFIER');
    r = await env.tools.materials_verify.execute({ run, action: 'status' }, env.exec);
    assert.equal(r.ok, true, r.text);

    // materials_revise: non-critical audience change works (owner) without reconfirm; stale revision fails.
    const st = await env.tools.materials_status.execute({ run }, env.exec);
    r = await env.tools.materials_revise.execute({ run, expectedRevision: st.revision, changes: { audience: '研究生' }, reason: '补充读者' }, env.exec);
    assert.equal(r.ok, true, r.text);
    assert.equal(r.revision, 2);
    assert.equal(r.reconfirmRequired, false);
    assert.equal(r.changedFields.includes('audience'), true);
    const req = readJson(path.join(ws, 'requirements', `${run}.json`));
    assert.equal(req.audience, '研究生');
    const stale = await env.tools.materials_revise.execute({ run, expectedRevision: 1, changes: { language: 'en' }, reason: 'stale' }, env.exec);
    assert.equal(stale.ok, false);
    assert.equal(stale.code, 'STALE_STATE');
  } finally {
    cleanup(ws);
  }
});
