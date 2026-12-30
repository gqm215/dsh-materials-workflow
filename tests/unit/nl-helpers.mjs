// Shared helpers for intake-core tests (cmd-*.test.mjs / nl-*.test.mjs).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { loadDefinitions } from '../../src/definitions/registry.js';
import { parseCommandLine } from '../../src/requirement/flags.js';
import { assessIntake } from '../../src/requirement/intake.js';
import { buildCommandRequestRecord } from '../../src/requirement/materialize.js';

export const FIXED_ISO = '2026-12-30T01:00:00.000Z';
export const fixedClock = () => new Date(FIXED_ISO);

/** Deterministic random() that produces the given hex digits in order. */
export function hexRandom(hex = 'a1b2') {
  const digits = [...hex].map((c) => parseInt(c, 16));
  let i = 0;
  return () => {
    const d = digits[i % digits.length];
    i += 1;
    return (d + 0.5) / 16;
  };
}

export function makeWs(files = ['sources/a.md', 'slides/a.pptx'], label = 'mw-intake') {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), `${label}-`));
  for (const rel of files) {
    const abs = path.join(ws, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, `fixture:${rel}\n`, 'utf8');
  }
  fs.mkdirSync(path.join(ws, 'home'), { recursive: true });
  return ws;
}

export function cleanup(ws) {
  try {
    fs.rmSync(ws, { recursive: true, force: true });
  } catch {
    /* best effort in temp dir */
  }
}

export async function loadDefs(ws, opts = {}) {
  const prev = process.env.DSH_MATERIALS_HOME;
  // isolate from the developer's ~/.dsh/materials
  process.env.DSH_MATERIALS_HOME = path.join(ws, 'home', '.dsh', 'materials');
  try {
    return await loadDefinitions(ws, { homeDir: path.join(ws, 'home'), requireTemplates: false, ...opts });
  } finally {
    if (prev === undefined) delete process.env.DSH_MATERIALS_HOME;
    else process.env.DSH_MATERIALS_HOME = prev;
  }
}

/** Minimal definitions object for synthetic preset/workflow tests. */
export function makeDefs({ preset, workflow, presets = null, workflows = null } = {}) {
  const wf = workflow ?? {
    id: 'wf',
    title: '测试流程',
    allowedModes: ['faithful', 'synthesize', 'expand'],
    operators: {
      available: ['understand', 'organize', 'induce', 'refine', 'expand', 'digest', 'explain'],
      order: ['understand', 'organize', 'induce', 'refine', 'expand', 'digest', 'explain'],
    },
    render: { adapters: { md: 'builtin', html: 'builtin', docx: 'office', pdf: 'office' } },
    budget: { maxWallMs: 100000, maxSubagents: 6, longRunning: false },
    authority: { order: 'manifest', rule: 'earlier-wins' },
  };
  const p = preset ?? {
    id: 'bare',
    title: '裸预设',
    description: '无关键字段默认的测试预设',
    workflow: wf.id,
    commands: ['bare'],
    modes: ['faithful', 'synthesize', 'expand'],
    formats: ['md', 'docx', 'html'],
    defaults: {
      audience: '',
      language: 'zh-CN',
      depth: 'standard',
      granularity: 'standard',
    },
    parameters: {
      depth: { type: 'enum', values: ['overview', 'standard', 'deep'], default: 'standard', description: '深度' },
      granularity: { type: 'enum', values: ['brief', 'standard', 'detailed'], default: 'standard', description: '细度' },
    },
    template: { name: 'bare' },
  };
  const ps = presets ?? { [p.id]: p };
  const ws = workflows ?? { [wf.id]: wf };
  const commands = {};
  for (const [id, pr] of Object.entries(ps)) {
    for (const c of pr.commands ?? []) commands[c] = { command: c, source: 'preset', preset: id, workflow: pr.workflow ?? wf.id, scope: 'bundle' };
  }
  return {
    ok: true,
    presets: ps,
    workflows: ws,
    commands,
    diagnostics: [],
    resolution: { invalid: [], shadowed: [], commandShadowed: [] },
    operators: [],
  };
}

export function parseCmd(defs, command, rawInput) {
  return parseCommandLine(rawInput, { command, defs });
}

/** Command path: parse → assess (no request file needed when using invocation). */
export async function runCmd(ws, defs, { command, rawInput, yes, deps, ...extra }) {
  const parsed = parseCommandLine(rawInput ?? '', { command, defs });
  return assessIntake(ws, defs, {
    source: 'command',
    invocation: parsed,
    yes: yes === undefined ? parsed.yes : yes,
    clock: fixedClock,
    random: hexRandom('a1b2'),
    ...extra,
  }, deps ?? {});
}

/** Pure NL path with Host-injected authority. */
export async function runNl(ws, defs, { utterance, candidate, provenance, answers, authorityAnswers, authoritySource, ownerSessionId, clock, random, deps, ...extra }) {
  return assessIntake(ws, defs, {
    source: 'nl',
    candidate,
    provenance,
    answers,
    authority: {
      utterance: utterance === undefined ? null : utterance,
      answers: authorityAnswers ?? [],
      source: authoritySource ?? (utterance === undefined || utterance === null ? 'none' : 'session-log'),
    },
    ownerSessionId,
    clock: clock ?? fixedClock,
    random: random ?? hexRandom('a1b2'),
    ...extra,
  }, deps ?? {});
}

export function pendingFieldSet(result) {
  return new Set((result.pendingQuestions ?? []).filter((q) => q.required !== false).map((q) => q.field));
}

export function pendingFor(result, field) {
  return (result.pendingQuestions ?? []).find((q) => q.field === field);
}

/** Write `.intake/<requestId>.json` for a parsed command and return the record. */
export function writeCommandRequest(ws, parsed, meta = {}) {
  const record = buildCommandRequestRecord(parsed, {
    ownerSessionId: meta.ownerSessionId ?? 'ses_owner',
    commandId: meta.commandId ?? 'dsh-cmd-1',
    workspace: ws,
    clock: meta.clock ?? fixedClock,
    ...meta,
  });
  const dir = path.join(ws, '_dsh', '.intake');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${record.requestId}.json`), `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  return record;
}

export function readJsonFile(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** Complete custom-template pure-NL fixture: all critical fields grounded in A. */
export const FULL_CUSTOM = Object.freeze({
  utterance:
    '用 custom-template 把 sources 里的资料忠实理解并整理成 md。结构：第一部分 概述。验收标准：覆盖核心结论。',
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

/** Fully grounded bare-preset NL fixture (no critical defaults in preset). */
export const FULL_BARE = Object.freeze({
  utterance:
    '用 bare 把 sources 里的资料忠实理解并整理成 md。结构：第一部分 概述。验收标准：覆盖核心结论。',
  candidate: {
    preset: 'bare',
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

export const BARE_PRESET = Object.freeze({
  id: 'bare',
  title: '裸预设',
  description: '无关键字段默认的测试预设',
  workflow: 'wf',
  commands: ['bare'],
  modes: ['faithful', 'synthesize', 'expand'],
  formats: ['md', 'docx', 'html'],
  defaults: {
    audience: '',
    language: 'zh-CN',
    depth: 'standard',
    granularity: 'standard',
  },
  parameters: {
    depth: { type: 'enum', values: ['overview', 'standard', 'deep'], default: 'standard', description: '深度' },
    granularity: { type: 'enum', values: ['brief', 'standard', 'detailed'], default: 'standard', description: '细度' },
  },
  template: { name: 'bare' },
});

export function withTimeout(promise, ms = 5000) {
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      const t = setTimeout(() => reject(new Error(`timeout after ${ms}ms`)), ms);
      if (typeof t.unref === 'function') t.unref();
    }),
  ]);
}
