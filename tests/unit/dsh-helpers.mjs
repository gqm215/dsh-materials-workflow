/**
 * Shared fakes/fixtures for the DSH adapter unit tests (tests/unit/dsh-*.test.mjs).
 * No real DSH host is started here; the fakes mirror the verified 0.4.0-rc.1
 * shapes (invocation object, Session.readEvents, userQuestions.ask, commands).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const SOURCE_TEXT = '# 第一节 概述\n\n资料内容足够长，用于内置提取与工作流启动测试。\n\n## 第二节 细节\n\n更多可整理的内容。\n';

export function makeWorkspace(prefix = 'mw-dsh-') {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.mkdirSync(path.join(ws, 'sources'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'sources', 'a.md'), SOURCE_TEXT, 'utf8');
  return ws;
}

export function cleanup(ws) {
  try {
    fs.rmSync(ws, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

export function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function listIntake(ws) {
  const dir = path.join(ws, '_dsh', '.intake');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
}

/** Valid workspace/user custom preset YAML declaring command `myflow`. */
export function customPresetYaml({ id = 'my-preset', command = 'myflow', title = '我的预设', workflow = 'general-refine' } = {}) {
  return [
    'schemaVersion: 2',
    'kind: materials-workflow/preset',
    `id: ${id}`,
    'version: 0.2.0',
    `title: ${title}`,
    'description: 测试用自定义预设',
    `workflow: ${workflow}`,
    'commands:',
    `  - ${command}`,
    'modes: [faithful, synthesize]',
    'formats: [md, html]',
    'defaults:',
    '  mode: faithful',
    '  operations: [understand, organize, digest]',
    '  deliverable:',
    '    format: md',
    '    structure: [要点一, 要点二]',
    '    minChars: 50',
    '    minBytes: 32',
    '    citationPolicy: none',
    '  sources:',
    '    dirs: [sources]',
    '  acceptance:',
    '    - 覆盖要点',
    '  audience: ""',
    '  language: zh-CN',
    '  depth: standard',
    '  granularity: standard',
    'parameters:',
    '  depth:',
    '    type: enum',
    '    values: [overview, standard, deep]',
    '    default: standard',
    '    description: 讲解深度',
    '  granularity:',
    '    type: enum',
    '    values: [brief, standard, detailed]',
    '    default: standard',
    '    description: 展开细度',
    'template:',
    '  name: digest-card',
    'rubric: rubric-digest-v1',
    'externalLinks: forbid',
    '',
  ].join('\n');
}

export function writeUserPreset(homeDir, opts = {}) {
  const dir = path.join(homeDir, '.dsh', 'materials', 'presets');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${opts.id ?? 'my-preset'}.yaml`);
  fs.writeFileSync(file, customPresetYaml(opts), 'utf8');
  return file;
}

export function writeWorkspacePreset(ws, opts = {}) {
  const dir = path.join(ws, '.dsh', 'materials', 'presets');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${opts.id ?? 'my-preset'}.yaml`);
  fs.writeFileSync(file, customPresetYaml(opts), 'utf8');
  return file;
}

/** Fully grounded pure-NL fixture for the built-in custom-template preset. */
export const FULL_CUSTOM = Object.freeze({
  utterance: '用 custom-template 把 sources 里的资料忠实理解并整理成 md。结构：第一部分 概述。验收标准：覆盖核心结论。',
  candidate: {
    preset: 'custom-template',
    mode: 'faithful',
    operations: ['understand', 'organize'],
    format: 'md',
    structure: ['第一部分 概述'],
    acceptance: ['覆盖核心结论'],
    sources: ['sources'],
  },
  provenance: {
    mode: { source: 'nl', evidence: { quote: '忠实理解' } },
    operations: { source: 'nl', evidence: { quote: '忠实理解并整理' } },
    format: { source: 'nl', evidence: { quote: 'md' } },
    structure: { source: 'nl', evidence: { quote: '结构：第一部分 概述' } },
    acceptance: { source: 'nl', evidence: { quote: '验收标准：覆盖核心结论' } },
    sources: { source: 'nl', evidence: { quote: 'sources 里的资料' } },
  },
});

/** Pure-flags /general-refine command (all critical non-preset fields explicit). */
export const GENERAL_REFINE_FLAGS = ' --mode faithful --ops understand,organize --format md --structure 第一部分 --accept 覆盖核心结论 --sources sources';
export const GENERAL_REFINE_YES = ` --yes${GENERAL_REFINE_FLAGS}`;

/** Real user message event. */
export function userMessageEvent(seq, text, source = { kind: 'user' }, id = `m${seq}`) {
  return { type: 'user/message', seq, data: { id, role: 'user', content: [{ type: 'text', text }], source } };
}

export function toolCallEvent(seq, callId, name = 'materials_start') {
  return { type: 'tool/call', seq, data: { turn: 1, step: 1, callId, name, arguments: '{}' } };
}

export function askResultEvent(seq, callId, answers, name = 'ask_user_question') {
  return {
    type: 'tool/result',
    seq,
    data: {
      turn: 1,
      step: 2,
      message: { role: 'tool', callId, content: [{ type: 'text', text: JSON.stringify({ answers }) }] },
    },
  };
}

/**
 * Fake DSH tool environment: ctx + 9 registered tools + guard + agent/exec.
 * @param {{workspace: string, events?: Array, userQuestions?: object|null, agentId?: string, origin?: string, secondAgent?: object}} opts
 */
export function makeToolEnv(opts = {}) {
  const workspace = opts.workspace;
  const events = opts.events ?? [];
  const tools = {};
  let guard = null;
  const uq = opts.userQuestions === undefined ? null : opts.userQuestions;
  const wd = {
    get: (session) => (opts.workspaceBySession && opts.workspaceBySession[session?.id]) ?? workspace,
    ensure: async () => workspace,
    host: () => opts.remoteHost,
  };
  const agents = new Map();
  const ctx = {
    tools: {
      register(definition) {
        tools[definition.name] = definition;
      },
      guard(fn) {
        guard = fn;
      },
    },
    get(name) {
      if (name === 'workingDirectory') return wd;
      if (name === 'userQuestions') return uq;
      if (name === 'agents') return { list: () => [...agents.values()], get: (id) => agents.get(id) };
      return undefined;
    },
    inject() {
      return { then() {} };
    },
    on() {},
    logger: { warn() {}, debug() {} },
  };
  const agentId = opts.agentId ?? 'ses_owner';
  const agent = {
    id: agentId,
    msgs: [],
    failFollowup: false,
    session: {
      id: agentId,
      header: { cwd: workspace, origin: opts.origin ?? 'main' },
      readEvents: async () => (opts.eventsBySession && opts.eventsBySession[agentId]) ?? events,
    },
    followup(message) {
      if (agent.failFollowup) throw new Error('followup failed (test)');
      agent.msgs.push(message);
    },
  };
  agents.set(agentId, agent);
  let second = null;
  if (opts.secondAgent) {
    second = {
      id: opts.secondAgent.id ?? 'ses_worker',
      msgs: [],
      session: {
        id: opts.secondAgent.id ?? 'ses_worker',
        header: { cwd: workspace, origin: opts.secondAgent.origin ?? 'main' },
        readEvents: async () => opts.secondAgent.events ?? [],
      },
      followup(message) {
        second.msgs.push(message);
      },
    };
    agents.set(second.id, second);
  }
  const execFor = (targetAgent, callId = 'call-1') => ({ agent: targetAgent, callId, signal: new AbortController().signal });
  return { ctx, tools, getGuard: () => guard, wd, agent, second, exec: execFor(agent, 'call-1'), execFor, uq, agents };
}

/**
 * Fake slash-command host covering Cordis surfaces used by registerCommands:
 * ctx.inject(['agents','commands'], cb) → global scope; agent.ctx.inject(['commands'], cb)
 * → agent scope; commands.register/list; scope.on/effect; events.
 */
export function makeCommandHost({ workspace, agents = [], existingGlobalCommands = [] } = {}) {
  const registry = { global: new Map(), scoped: new Map() };
  for (const name of existingGlobalCommands) registry.global.set(name, { name, description: 'host command', handler: async () => ({ kind: 'success', text: 'host' }) });
  const listeners = new Map();
  const disposed = [];
  const globalRegistrations = [];
  const agentRegistrations = [];
  const diagnostics = [];
  const wd = { get: (session) => session?.__workspace ?? workspace, ensure: async () => workspace, host: () => undefined };
  const agentsService = { list: () => [...agents], get: (id) => agents.find((a) => a.id === id) };

  function makeCommandsApi(layer, agent) {
    return {
      list(a) {
        const scopeMap = registry.scoped.get(a) ?? new Map();
        const names = new Map();
        for (const [n, d] of registry.global) names.set(n, d);
        for (const [n, d] of scopeMap) names.set(n, d);
        return [...names.values()].map((d) => ({ name: d.name, description: d.description }));
      },
      register(definition) {
        if (layer === 'global') {
          if (registry.global.has(definition.name)) throw new Error(`commands: duplicate command /${definition.name}`);
          const entry = { ...definition };
          registry.global.set(definition.name, entry);
          const rec = { layer: 'global', name: definition.name, description: definition.description, hint: definition.input?.hint, entry };
          globalRegistrations.push(rec);
          return () => registry.global.delete(definition.name);
        }
        let scopeMap = registry.scoped.get(agent);
        if (!scopeMap) {
          scopeMap = new Map();
          registry.scoped.set(agent, scopeMap);
        }
        if (scopeMap.has(definition.name)) throw new Error(`commands: duplicate agent command /${definition.name}`);
        const entry = { ...definition };
        scopeMap.set(definition.name, entry);
        agentRegistrations.push({ layer: 'agent', agent, name: definition.name, description: definition.description, hint: definition.input?.hint, entry });
        return () => scopeMap.delete(definition.name);
      },
    };
  }

  function makeScope(layer, agent) {
    const commands = makeCommandsApi(layer, agent);
    let disposedFlag = false;
    const cleanups = [];
    return {
      commands,
      get(name) {
        if (name === 'commands') return commands;
        if (name === 'agents') return agentsService;
        if (name === 'workingDirectory') return wd;
        return undefined;
      },
      on(event, fn) {
        if (!listeners.has(event)) listeners.set(event, []);
        listeners.get(event).push(fn);
        return () => {
          const list = listeners.get(event) ?? [];
          const idx = list.indexOf(fn);
          if (idx >= 0) list.splice(idx, 1);
        };
      },
      effect(fn, label) {
        const disposer = fn();
        cleanups.push({ label, disposer });
        return disposer;
      },
      _cleanups: cleanups,
      _markDisposed() {
        disposedFlag = true;
        for (const c of cleanups.reverse()) {
          try {
            if (typeof c.disposer === 'function') c.disposer();
          } catch {
            /* ignore */
          }
        }
      },
    };
  }

  // agent.ctx.inject(['commands'], cb) — agent scope bound to that agent.
  let globalScope = null;
  function bindAgent(agent) {
    agent.ctx = {
      inject(deps, cb) {
        const scope = makeScope('agent', agent);
        const fiber = {
          then(onFulfilled) {
            try {
              onFulfilled?.(undefined);
            } catch {
              /* ignore */
            }
            return undefined;
          },
          dispose() {
            scope._markDisposed();
          },
        };
        try {
          cb(scope);
        } catch (err) {
          diagnostics.push(String(err?.message ?? err));
        }
        return fiber;
      },
    };
    agent._scope = null;
  }
  for (const a of agents) bindAgent(a);

  const ctx = {
    tools: { register() {}, guard() {} },
    get(name) {
      if (name === 'workingDirectory') return wd;
      if (name === 'agents') return agentsService;
      if (name === 'commands') return makeCommandsApi('global', null);
      return undefined;
    },
    inject(deps, cb) {
      globalScope = makeScope('global', null);
      const fiber = {
        then(onFulfilled) {
          try {
            onFulfilled?.(undefined);
          } catch {
            /* ignore */
          }
          return undefined;
        },
        dispose() {
          globalScope._markDisposed();
        },
      };
      try {
        cb(globalScope);
      } catch (err) {
        diagnostics.push(String(err?.message ?? err));
      }
      return fiber;
    },
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(fn);
    },
    logger: { warn() {}, debug() {} },
  };

  function emit(event, payload) {
    for (const fn of listeners.get(event) ?? []) {
      try {
        fn(payload);
      } catch (err) {
        diagnostics.push(String(err?.message ?? err));
      }
    }
  }

  return {
    ctx,
    registry,
    listeners,
    emit,
    bindAgent,
    wd,
    agentsService,
    globalRegistrations,
    agentRegistrations,
    diagnostics,
    async emitAndSettle(event, payload) {
      const results = [];
      for (const fn of listeners.get(event) ?? []) {
        try {
          results.push(await fn(payload));
        } catch (err) {
          diagnostics.push(String(err?.message ?? err));
        }
      }
      return results;
    },
    disposeGlobal() {
      if (globalScope) globalScope._markDisposed();
    },
  };
}

/** A userQuestions fake recording asks and returning a scripted answer/error. */
export function makeUserQuestions(script) {
  return {
    calls: [],
    async ask(request) {
      this.calls.push(request);
      if (typeof script === 'function') return script(request);
      if (script instanceof Error) throw script;
      return script ?? { answers: [] };
    },
  };
}

export function userQuestionsError(code, message = code) {
  const err = new Error(message);
  err.code = code;
  err.name = 'UserQuestionError';
  return err;
}

export function tick(ms = 5) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
