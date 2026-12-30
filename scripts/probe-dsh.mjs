#!/usr/bin/env node
/**
 * DSH 0.4.0-rc.1 adapter probe for dsh-materials-workflow v0.2.0.
 *
 * What this does (and does NOT do):
 *   - It statically verifies, against the installed DSH package sources inside
 *     app.asar, the Host APIs the adapter relies on: commands (A1 registration
 *     surface), full four-field UserMessage / followup (A2), per-session Agent
 *     identity for tool executions + child sessions (A3), workingDirectory
 *     get/ensure (A4), userQuestions ask/answers/errors (A5), apply_patch /
 *     str_replace_editor / write / edit argument shapes, session-log event
 *     shapes used by A8, and subagent model inheritance (A7 sources).
 *   - It runs pure-local self-tests of the adapter helpers (A2 message shape,
 *     A5 fixed-option mapping, A8 session-log collector, cordis preset config).
 *   - It does NOT drive DSH Desktop and does NOT claim a Desktop E2E result.
 *     A1 (menu refresh / agent-scoped registration in the live UI), A2 (real
 *     followup turn), A3 (real subagent tool call identity), A4 (agent/created
 *     cwd at runtime), A5 (interactive ask UI), A7 (runtime model inheritance)
 *     and A8 (real session log read by the installed plugin inside Desktop)
 *     remain unverified until the bundle is installed in a profile and
 *     TEST-WF-06 is run. See the `unverifiedDesktop` list in the output.
 *
 * Usage:
 *   # Reading app.asar requires Electron's asar-aware fs:
 *   $env:ELECTRON_RUN_AS_NODE=1
 *   & "C:\Users\Geqim\AppData\Local\Programs\DeepSeek Harness\DeepSeek Harness.exe" `
 *       `D:\AI_Lab\dsh\plugins\dsh-materials-workflow\scripts\probe-dsh.mjs`
 *
 *   # Plain node still runs the local self-tests; asar source probes are skipped:
 *   node scripts/probe-dsh.mjs
 *
 * Environment: DSH_INSTALL (optional) overrides the dsh package root; the
 * default is the Windows Desktop install path below. Exit code is 1 only when
 * a probe fails (asar unreadable → source probes are reported as skipped, not
 * failed; use `--strict` to make that exit 1).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  collectAuthorityFromEvents,
  answersFromAskUserQuestion,
  WAKE_MARKER,
} from '../src/dsh/authority.js';
import { mapApprovalAnswer, toAskQuestion, APPROVAL_OPTIONS } from '../src/dsh/approval.js';
import { buildWakeMessage } from '../src/dsh/commands.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.resolve(HERE, '..');
const args = process.argv.slice(2);
const JSON_ONLY = args.includes('--json');
const STRICT = args.includes('--strict');
const DEFAULT_INSTALL = path.join(
  process.env.LOCALAPPDATA || 'C:/Users/Geqim/AppData/Local',
  'Programs', 'DeepSeek Harness', 'resources', 'app.asar', 'dsh',
);
const INSTALL = process.env.DSH_INSTALL || DEFAULT_INSTALL;
const AI = path.join(INSTALL, 'node_modules', '@deepseek-ai');

const results = [];

function record(id, title, status, detail, evidence = []) {
  results.push({ id, title, status, detail, evidence });
}

/* -------------------------------------------------------------------------- */
/* Static source probes (asar-aware fs required)                              */
/* -------------------------------------------------------------------------- */

function readSrc(rel) {
  return fs.readFileSync(path.join(AI, ...rel.split('/')), 'utf8');
}

function lineOf(text, needle) {
  const idx = text.indexOf(needle);
  if (idx < 0) return null;
  return text.slice(0, idx).split('\n').length;
}

/**
 * @param {string} id
 * @param {string} title
 * @param {Array<{file: string, needles: string[], all?: boolean}>} specs
 * @param {{e2e?: string}} meta
 */
function staticProbe(id, title, specs, meta = {}) {
  const evidence = [];
  const missing = [];
  for (const spec of specs) {
    let text;
    try {
      text = readSrc(spec.file);
    } catch (err) {
      missing.push(`${spec.file}: unreadable (${err?.code ?? err?.message})`);
      continue;
    }
    for (const needle of spec.needles) {
      const line = lineOf(text, needle);
      if (line === null) missing.push(`${spec.file}: missing ${JSON.stringify(needle)}`);
      else evidence.push(`${spec.file}:${line} — ${needle}`);
    }
  }
  const ok = missing.length === 0;
  record(id, title, ok ? 'confirmed-static' : 'FAILED', ok
    ? `source-confirmed${meta.e2e ? `; Desktop E2E pending: ${meta.e2e}` : ''}`
    : missing.join('; '), evidence);
  return ok;
}

let asarAccessible = false;
try {
  readSrc('dsh-commands/src/index.ts');
  asarAccessible = true;
} catch {
  asarAccessible = false;
}

if (asarAccessible) {
  // A1 / command surface + dynamic scoped registration.
  staticProbe('A1', 'commands registry: single-object handler, rawInput, scoped layers, list(agent); agent.ctx scope; serial agent/created', [
    { file: 'dsh-commands/src/index.ts', needles: ['handler: (invocation', 'rawInput', 'commandId', 'ScopedLayers', 'register(definition', 'list(agent: Agent)', 'command-injected child'] },
    { file: 'dsh-agent-loop/src/agent.ts', needles: ['this.ctx = this.scope.ctx', 'tools.execute'] },
    { file: 'dsh-agent/src/index.ts', needles: ['agent/created', 'serial('] },
    { file: 'dsh-agent/src/runtime-types.ts', needles: ['followup(message: UserMessage)'] },
  ], { e2e: 'live / menu refresh, agent/created → agent.ctx.inject registration, agent-preset switch' });

  // A2 / complete four-field user message + followup.
  staticProbe('A2', 'UserMessage shape: id/role/content/source; createUserMessage fills id+role and freezes', [
    { file: 'dsh-llm/src/message.ts', needles: ['export function createUserMessage', "role: 'user'", 'randomUUID'] },
    { file: 'dsh-agent-loop/src/agent.ts', needles: ['user/message', 'surfaceOp'] },
    { file: 'dsh-agent/src/runtime-types.ts', needles: ['followup(message: UserMessage)'] },
  ], { e2e: 'real followup turn / wake message delivery' });

  // A3 / executing agent identity + child sessions.
  staticProbe('A3', 'tools receive the executing Agent (agent: this); child sessions have their own session id (parentSession link)', [
    { file: 'dsh-tools/src/contracts.ts', needles: ['readonly callId: ToolCallId', 'readonly agent?: Agent'] },
    { file: 'dsh-agent-loop/src/agent.ts', needles: ['agent: this'] },
    { file: 'dsh-subagent/src/child-agent.ts', needles: ['parentSession: parentHeader.id', 'parent.model.current()'] },
  ], { e2e: 'real subagent exec.agent.session.id vs owner; materials_* available inside subagent sessions' });

  // A4 / workspace resolution.
  staticProbe('A4', 'workingDirectory.get(session) / ensure(agent) / host(session); agents.list()', [
    { file: 'dsh-working-directory/src/index.ts', needles: ['get(session', 'ensure(agent', 'host(session'] },
    { file: 'dsh-agent/src/index.ts', needles: ['list()'] },
  ], { e2e: 'cwd available inside agent/created and workspace-root/change behavior' });

  // A5 / userQuestions.
  staticProbe('A5', 'userQuestions.ask(request) answer shape {answers:[{id, selected(labels), custom?}]} + error codes', [
    { file: 'dsh-user-questions/src/types.ts', needles: ['interface AskUserQuestionOption', 'label: string', 'selected: string[]', 'custom?: string', 'interface AskUserQuestionAnswerItem'] },
    { file: 'dsh-user-questions/src/index.ts', needles: ['async ask(request', 'NO_PROVIDER', 'ASK_ABORTED', 'ASK_TIMED_OUT', 'CALLER_NOT_LIVE', 'DELEGATED_CALLER'] },
    { file: 'dsh-tool-ask-user/src/index.ts', needles: ['userQuestions.ask('] },
  ], { e2e: 'interactive approval question in Desktop (options/labels, cancel/timeout)' });

  // A7 / subagent model inheritance sources.
  staticProbe('A7', 'subagent inherits parent.model.current(); modelSelection/modelDiscovery config', [
    { file: 'dsh-subagent/src/child-agent.ts', needles: ['parent.model.current()'] },
    { file: 'dsh-tool-subagent/src/index.ts', needles: ['modelSelection', 'modelDiscovery', 'agentOptions'] },
  ], { e2e: 'runtime child-agent model equals main session model (evidence: configured-not-verified)' });

  // A8 / session log events for host authority.
  staticProbe('A8', 'Session.readEvents/snapshotEvents; user/message + tool/call + tool/result event shapes; tool/call appended before dispatch', [
    { file: 'dsh-session/src/session.ts', needles: ['readEvents(', 'snapshotEvents('] },
    { file: 'dsh-session/src/types.ts', needles: ["'user/message': UserMessage", "'tool/call':", "'tool/result':"] },
    { file: 'dsh-tools/src/batch.ts', needles: ["session.append('tool/call'", "pipeline.dispatch", "session.append('tool/result'"] },
    { file: 'dsh-tool-ask-user/src/index.ts', needles: ['answers:', 'selected:', 'custom:'] },
    { file: 'dsh-user-questions/src/types.ts', needles: ['user-question-reply'] },
  ], { e2e: 'installed plugin reading a REAL Desktop session log for NL authority / ask answers' });

  // Guard write-tool argument shapes (spec §2.6).
  staticProbe('GUARD-TOOLS', 'write/edit file_path; apply_patch input; str_replace_editor command+path', [
    { file: 'dsh-tool-fs/src/apply-patch.ts', needles: ["name: 'apply_patch'", 'input: string', '*** Update File:', '*** Move to:'] },
    { file: 'dsh-tool-fs/src/write.ts', needles: ["name: 'write'", 'file_path'] },
    { file: 'dsh-tool-fs/src/edit.ts', needles: ["name: 'edit'", 'file_path'] },
    { file: 'dsh-tool-str-replace-editor/src/index.ts', needles: ["name: 'str_replace_editor'", "case 'create'", "case 'str_replace'", "case 'insert'", 'command:', 'path:'] },
  ]);
} else {
  for (const [id, title] of [
    ['A1', 'commands registry / dynamic agent-scoped commands'],
    ['A2', 'four-field UserMessage + followup'],
    ['A3', 'exec.agent identity / child sessions'],
    ['A4', 'workingDirectory get/ensure'],
    ['A5', 'userQuestions ask / answers / errors'],
    ['A7', 'subagent model inheritance'],
    ['A8', 'session log events for host authority'],
    ['GUARD-TOOLS', 'write/edit/apply_patch/str_replace_editor argument shapes'],
  ]) {
    record(id, title, 'skipped', `app.asar not readable with plain Node (${INSTALL}); run with ELECTRON_RUN_AS_NODE=1 "<DeepSeek Harness.exe>" scripts/probe-dsh.mjs`);
  }
}

/* -------------------------------------------------------------------------- */
/* Pure-local self-tests (always run)                                         */
/* -------------------------------------------------------------------------- */

{
  const failures = [];
  // A2 — frozen four-field UserMessage.
  const msg = buildWakeMessage('hello');
  if (!(msg && typeof msg.id === 'string' && msg.role === 'user' && Array.isArray(msg.content) && msg.source?.kind === 'user')) failures.push('wake message shape');
  if (!(Object.isFrozen(msg) && Object.isFrozen(msg.content) && Object.isFrozen(msg.source))) failures.push('wake message freeze');
  // A5 — exact labels/id approve; free text never approves; ask options carry no ids.
  const q = { id: 'q1', question: 'Q?', header: 'H', options: APPROVAL_OPTIONS.map((o) => ({ ...o })) };
  const approve = mapApprovalAnswer({ answers: [{ id: 'q1', selected: ['批准并继续'] }] }, q);
  const reject = mapApprovalAnswer({ answers: [{ id: 'q1', selected: ['驳回并修改'] }] }, q);
  const free = mapApprovalAnswer({ answers: [{ id: 'q1', selected: [], custom: '我同意，批准' }] }, q);
  if (approve.decision !== 'approve' || reject.decision !== 'reject') failures.push('fixed-option mapping');
  if (free.decision !== 'reject') failures.push('free text must not approve');
  const ask = toAskQuestion(q);
  if (!(ask.options.length === 2 && ask.options.every((o) => typeof o.label === 'string' && !('id' in o)))) failures.push('ask options shape');
  // A8 — collector: wake skipped, latest real user message before the call, ask answers read after the last real user message.
  const events = [
    { type: 'user/message', seq: 1, data: { id: 'm0', role: 'user', content: [{ type: 'text', text: `[materials] x ${WAKE_MARKER}` }], source: { kind: 'user' } } },
    { type: 'user/message', seq: 2, data: { id: 'm1', role: 'user', content: [{ type: 'text', text: '真实用户话语' }], source: { kind: 'user' } } },
    { type: 'tool/call', seq: 3, data: { turn: 1, step: 1, callId: 'ask-1', name: 'ask_user_question', arguments: '{}' } },
    { type: 'tool/result', seq: 4, data: { turn: 1, step: 2, message: { role: 'tool', callId: 'ask-1', content: [{ type: 'text', text: JSON.stringify({ answers: [{ id: 'q1', selected: ['faithful'], custom: '说明' }] }) }] } } },
    { type: 'tool/call', seq: 5, data: { turn: 1, step: 2, callId: 'call-1', name: 'materials_start', arguments: '{}' } },
  ];
  const auth = collectAuthorityFromEvents(events, { callId: 'call-1' });
  if (auth.utterance !== '真实用户话语') failures.push('A8 utterance selection');
  if (auth.answers.length !== 2 || auth.answers[0].optionLabel !== 'faithful') failures.push('A8 ask answers');
  if (answersFromAskUserQuestion([{ selected: ['a'], custom: 'b' }]).length !== 2) failures.push('A8 answer mapping');
  record('LOCAL-A2/A5/A8', 'adapter pure-local self-tests (wake message, approval mapping, session authority collector)', failures.length === 0 ? 'passed-local' : 'FAILED', failures.length === 0 ? 'all local assertions passed' : failures.join('; '), [
    'buildWakeMessage → {id, role, content, source} frozen',
    'mapApprovalAnswer → 批准并继续=approve / 驳回并修改=reject / free text=reject',
    'collectAuthorityFromEvents → utterance=真实用户话语, ask answers=[faithful(label), 说明]',
  ]);
}

// cordis.patch.yml preset/tool-subagent audit (static, local file).
{
  let text = '';
  try {
    text = fs.readFileSync(path.join(PKG_ROOT, 'cordis.patch.yml'), 'utf8');
  } catch {
    text = '';
  }
  const checks = {
    presetName: /^\s*name:\s*资料工坊\s*$/m.test(text),
    hostPluginRow: /-\s*id:\s*materials-workflow\s*\n\s*name:\s*dsh-materials-workflow/.test(text),
    subagentSpawn: /id:\s*tool-subagent\b[\s\S]{0,300}?provider:\s*spawn/.test(text),
    modelSelectionFalse: /id:\s*tool-subagent\b[\s\S]{0,300}?modelSelection:\s*false/.test(text),
    modelDiscoveryFalse: /id:\s*tool-subagent\b[\s\S]{0,300}?modelDiscovery:\s*false/.test(text),
    noAgentOptions: !/^\s*agentOptions:/m.test(text),
    noAgentPreset: !/^\s*agentPreset:/m.test(text),
    noAllowedAgentPresets: !/^\s*allowedAgentPresets:/m.test(text),
    bashPwshConditional: /disabled:\s*!!js process\.platform === 'win32'/.test(text) && /disabled:\s*!!js process\.platform !== 'win32'/.test(text),
    keepsSubagentControl: /id:\s*tool-subagent-control/.test(text),
    keepsOffice: /name:\s*'@deepseek-ai\/dsh-tool-document'/.test(text),
    keepsAskUser: /name:\s*'@deepseek-ai\/dsh-tool-ask-user'/.test(text),
  };
  const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
  record('PRESET', 'cordis.patch.yml: 资料工坊 preset, modelSelection/modelDiscovery false, no agentOptions/agentPreset/allowedAgentPresets, tools kept', failed.length === 0 ? 'passed-local' : 'FAILED', failed.length === 0 ? 'all preset config checks passed' : `failed: ${failed.join(', ')}`, Object.keys(checks).filter((k) => checks[k]));
}

/* -------------------------------------------------------------------------- */
/* Report                                                                     */
/* -------------------------------------------------------------------------- */

const failed = results.filter((r) => r.status === 'FAILED');
const skipped = results.filter((r) => r.status === 'skipped');
const unverifiedDesktop = [
  'A1: live / menu visibility and commands/change refresh of agent-scoped workspace commands; agent-preset switch',
  'A2: real Desktop agent.followup wake turn delivery',
  'A3: real subagent tool call — exec.agent.session.id ≠ owner; materials_* availability in subagent sessions',
  'A4: workingDirectory.get inside agent/created; workspace-root/change',
  'A5: interactive userQuestions approval UI (submit/cancel/timeout) in Desktop',
  'A7: runtime subagent model inheritance (report modelInheritance as configured-not-verified until measured)',
  'A8: installed plugin reading a real Desktop session log for NL authority / ask_user_question answers',
  'TEST-WF-06: clean-profile install, preset/tools/commands visible, /ppt2book --yes, approval, publish; headless commands-absent activation',
];

const summary = {
  probe: 'dsh-materials-workflow v0.2.0 DSH 0.4.0-rc.1 adapter probe',
  install: INSTALL,
  asarAccessible,
  mode: 'static-source + pure-local self-tests (NOT a Desktop E2E)',
  generatedAt: new Date().toISOString(),
  results,
  counts: {
    confirmedStatic: results.filter((r) => r.status === 'confirmed-static').length,
    passedLocal: results.filter((r) => r.status === 'passed-local').length,
    skipped: skipped.length,
    failed: failed.length,
  },
  unverifiedDesktop,
};

if (JSON_ONLY) {
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
} else {
  process.stdout.write(`${summary.probe}\n`);
  process.stdout.write(`install: ${INSTALL}\n`);
  process.stdout.write(`mode: ${summary.mode}\n`);
  process.stdout.write(`asar readable: ${asarAccessible ? 'yes' : 'no'}\n\n`);
  for (const r of results) {
    process.stdout.write(`[${r.status}] ${r.id} — ${r.title}\n`);
    process.stdout.write(`    ${r.detail}\n`);
    for (const e of r.evidence.slice(0, 6)) process.stdout.write(`    · ${e}\n`);
    if (r.evidence.length > 6) process.stdout.write(`    · … ${r.evidence.length - 6} more evidence lines\n`);
  }
  process.stdout.write('\nNot verified in this process (Desktop E2E pending — do not claim as tested):\n');
  for (const u of unverifiedDesktop) process.stdout.write(`  - ${u}\n`);
  process.stdout.write(`\nSummary: confirmed-static=${summary.counts.confirmedStatic}, passed-local=${summary.counts.passedLocal}, skipped=${summary.counts.skipped}, failed=${summary.counts.failed}\n`);
  if (!asarAccessible) {
    process.stdout.write('\nTo run the source probes: $env:ELECTRON_RUN_AS_NODE=1; & "<DeepSeek Harness.exe>" scripts/probe-dsh.mjs\n');
  }
}

const bad = failed.length > 0 || (STRICT && !asarAccessible);
process.exit(bad ? 1 : 0);
