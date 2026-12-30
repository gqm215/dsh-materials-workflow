// Shared helpers for tests/unit/def-*.test.mjs (PR-02 definition layer).
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const WORKFLOW_KIND = 'materials-workflow/workflow';
export const PRESET_KIND = 'materials-workflow/preset';
export const RUBRIC_KIND = 'materials-workflow/rubric';
export const RUBRIC_BASE_KIND = 'materials-workflow/rubric-base';

export const STANDARD_DIMS = ['structure', 'completeness', 'accuracy', 'language', 'accessibility', 'clarity', 'lookup'];

export function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function deepMix(base, over) {
  if (over === undefined) return structuredClone(base);
  if (!isPlainObject(base) || !isPlainObject(over)) return over;
  const out = structuredClone(base);
  for (const [k, v] of Object.entries(over)) {
    if (v === undefined) delete out[k];
    else if (isPlainObject(v) && isPlainObject(out[k])) out[k] = deepMix(out[k], v);
    else out[k] = structuredClone(v);
  }
  return out;
}

/** Temp workspace + temp home, cleaned up via t.after. */
export function makeEnv(t, prefix = 'mw-def-') {
  const base = mkdtempSync(path.join(tmpdir(), prefix));
  const ws = path.join(base, 'ws');
  const home = path.join(base, 'home');
  mkdirSync(ws, { recursive: true });
  mkdirSync(home, { recursive: true });
  t.after(() => rmSync(base, { recursive: true, force: true }));
  return { base, ws, home };
}

export function defsRoot(env, scope = 'workspace') {
  return scope === 'workspace' ? path.join(env.ws, '.dsh', 'materials') : path.join(env.home, '.dsh', 'materials');
}

export function writeText(root, rel, content) {
  const abs = path.join(root, rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, content, 'utf8');
  return abs;
}

export function writeYaml(root, rel, obj) {
  return writeText(root, rel, stringify(obj));
}

export function writeJson(root, rel, obj) {
  return writeText(root, rel, `${JSON.stringify(obj, null, 2)}\n`);
}

const FULL_PARAMS = {
  depth: {
    type: 'enum',
    values: ['overview', 'standard', 'deep'],
    default: 'standard',
    description: '讲解深度',
  },
  granularity: {
    type: 'enum',
    values: ['brief', 'standard', 'detailed'],
    default: 'standard',
    description: '展开细度',
  },
};

/** A minimal custom workflow that is valid under the spec rules. */
export function customWorkflow(over = {}) {
  const base = {
    schemaVersion: 2,
    kind: WORKFLOW_KIND,
    id: 'my-flow',
    version: '1.0.0',
    title: '自定义测试流程',
    description: '测试用自定义流程',
    commands: ['my-flow-cmd'],
    defaultPreset: 'my-preset',
    allowedModes: ['faithful', 'synthesize'],
    operators: {
      available: ['understand', 'organize', 'induce', 'refine', 'digest', 'explain'],
      order: ['understand', 'organize', 'induce', 'refine', 'digest', 'explain'],
    },
    units: [{ type: 'file', idPrefix: 'SRC', key: 'file', enumerator: 'manifest-files', required: true }],
    ledger: {
      coverage: {
        allowGaps: true,
        allowExcluded: true,
        exclusionReasons: ['duplicate', 'out-of-scope'],
        failOnUncertain: false,
      },
    },
    authority: { order: 'manifest', rule: 'earlier-wins' },
    stages: [
      { id: 'intake', kind: 'builtin-intake', title: '来源冻结与预检' },
      {
        id: 'work',
        kind: 'work',
        title: '整理',
        artifacts: ['30_draft/draft.md'],
        checks: [{ type: 'min-chars', file: '30_draft/draft.md', min: 10 }],
        operators: ['understand'],
      },
      { id: 'render', kind: 'render', title: '渲染', artifacts: ['{{candidate}}'] },
      { id: 'publish', kind: 'builtin-publish', title: '发布' },
    ],
  };
  return deepMix(base, over);
}

/** A minimal custom preset bound to `my-flow` / `my-preset`. */
export function customPreset(over = {}) {
  const base = {
    schemaVersion: 2,
    kind: PRESET_KIND,
    id: 'my-preset',
    version: '1.0.0',
    title: '自定义测试预设',
    description: '测试用自定义预设',
    workflow: 'my-flow',
    commands: ['my-preset-cmd'],
    modes: ['faithful', 'synthesize'],
    formats: ['md'],
    defaults: {
      mode: 'faithful',
      operations: ['understand', 'organize'],
      deliverable: {
        format: 'md',
        structure: ['引言', '结论'],
        minChars: 100,
        minBytes: 128,
        citationPolicy: 'references',
      },
      sources: { dirs: ['sources'] },
      acceptance: ['验收标准一'],
      audience: '',
      language: 'zh-CN',
      depth: 'standard',
      granularity: 'standard',
    },
    parameters: FULL_PARAMS,
    template: { name: 'my-template' },
    rubric: 'rubric-standard-v1',
    externalLinks: 'forbid',
  };
  return deepMix(base, over);
}

/**
 * Write a custom workflow+preset pair into a scope root.
 * Keys: flowId, presetId, flowCmd, presetCmd, workflowOverrides, presetOverrides, workflow
 * (a full object override), writeFlow, writePreset.
 */
export function writePair(root, opts = {}) {
  const flowId = opts.flowId ?? 'my-flow';
  const presetId = opts.presetId ?? 'my-preset';
  const files = {};
  let workflow;
  let preset;
  if (opts.workflowOverrides !== undefined || opts.workflow === undefined) {
    const over = deepMix(
      {
        id: flowId,
        defaultPreset: presetId,
        ...(opts.flowCmd === undefined ? {} : { commands: opts.flowCmd === null ? undefined : [opts.flowCmd] }),
      },
      opts.workflowOverrides ?? {},
    );
    workflow = customWorkflow(over);
  } else {
    workflow = opts.workflow;
  }
  if (opts.presetOverrides !== undefined || opts.preset === undefined) {
    const over = deepMix(
      {
        id: presetId,
        workflow: flowId,
        ...(opts.presetCmd === undefined ? {} : { commands: opts.presetCmd === null ? undefined : [opts.presetCmd] }),
      },
      opts.presetOverrides ?? {},
    );
    preset = customPreset(over);
  } else {
    preset = opts.preset;
  }
  if (opts.writeFlow !== false) files.workflow = writeYaml(root, `workflows/${flowId}.yaml`, workflow);
  if (opts.writePreset !== false) files.preset = writeYaml(root, `presets/${presetId}.yaml`, preset);
  return { workflow, preset, files };
}

export function diagCodes(diags) {
  return diags.map((d) => d.code);
}

export function errorsOf(diags) {
  return diags.filter((d) => d.severity === 'error');
}

export function warningsOf(diags) {
  return diags.filter((d) => d.severity === 'warning');
}

export function findDiag(diags, pred) {
  if (typeof pred === 'string') return diags.find((d) => d.code === pred);
  return diags.find(pred);
}

export function hasDiag(diags, code, extra = {}) {
  return diags.some((d) => {
    if (d.code !== code) return false;
    if (extra.field !== undefined && d.field !== extra.field) return false;
    if (extra.fileIncludes !== undefined && !String(d.file ?? '').includes(extra.fileIncludes)) return false;
    if (extra.severity !== undefined && d.severity !== extra.severity) return false;
    return true;
  });
}

/** Build a valid custom workflow with an approval around the given stages. */
export function flowWithStages(stages, over = {}) {
  return customWorkflow(deepMix({ stages }, over));
}
