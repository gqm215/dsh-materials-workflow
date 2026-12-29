// Definition registry for v0.2 (spec §2.3, §3.5, §5.1, §5.8, §8).
//
// loadDefinitions(workspace, {homeDir, bundleRoot, ...}) searches three scopes:
//   workspace: <workspace>/.dsh/materials   (priority 3)
//   user:      <homeDir>/.dsh/materials     (priority 2; DSH_MATERIALS_HOME overrides)
//   bundle:    <packageRoot>                (priority 1)
// For each of workflows/, presets/, rubrics/ it reads direct-child *.yaml|*.yml|*.json
// files, groups candidates by (kind,id), picks the highest priority winner,
// validates it strictly, and never falls back to a lower layer when the higher
// layer is invalid. Overriding is whole-definition replacement (no deep merge).

import { readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  dedupeDiagnostics,
  cloneDiagnostics,
  isPlainObject,
} from '../schema/common.js';
import { validateWorkflow } from '../schema/workflow.js';
import { validatePreset } from '../schema/preset.js';
import { validateRubric, validateRubricBase } from '../schema/rubric.js';
import { parseDefinitionFile, DEFAULT_MAX_FILE_BYTES, DEFAULT_MAX_DEPTH, DEFAULT_MAX_ALIAS_COUNT } from './parse.js';
import {
  BUILTIN_PRESET_IDS,
  BUILTIN_RUBRIC_BASE_IDS,
  BUILTIN_RUBRIC_IDS,
  BUILTIN_WORKFLOW_IDS,
  isBuiltinId,
} from './reserved.js';
import { crossValidate, checkTemplateRefs, validateDefinitions, resolveCommand, expectedTemplateRefs, effectiveRubricForPreset } from './validate.js';
import { OPERATOR_LIST } from './operators.js';

export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const KIND_BY_RAW = Object.freeze({
  'materials-workflow/workflow': 'workflow',
  'materials-workflow/preset': 'preset',
  'materials-workflow/rubric': 'rubric',
  'materials-workflow/rubric-base': 'rubric-base',
});

const KIND_TO_DIR = Object.freeze({
  workflow: 'workflows',
  preset: 'presets',
  rubric: 'rubrics',
  'rubric-base': 'rubrics',
});

const KIND_LABEL = Object.freeze({
  workflow: 'workflow',
  preset: 'preset',
  rubric: 'rubric',
  'rubric-base': 'rubric-base',
});

const SEARCH_DIRS = Object.freeze(['workflows', 'presets', 'rubrics']);
const DEF_FILE_PATTERN = /\.(yaml|yml|json)$/i;

const EXPECTED_BUILTINS = Object.freeze({
  workflow: BUILTIN_WORKFLOW_IDS,
  preset: BUILTIN_PRESET_IDS,
  rubric: BUILTIN_RUBRIC_IDS,
  'rubric-base': BUILTIN_RUBRIC_BASE_IDS,
});

/**
 * @typedef {object} LoadOptions
 * @property {string} [homeDir]   home dir whose `.dsh/materials` is the user scope
 * @property {string} [bundleRoot] override package root (tests)
 * @property {boolean} [requireTemplates] template existence: true=error, false=never error, undefined=auto
 * @property {number} [maxFileBytes]
 * @property {number} [maxDepth]
 * @property {number} [maxAliasCount]
 */

/**
 * Load and validate all definitions for a workspace.
 * @param {string} workspace
 * @param {LoadOptions} [opts]
 */
export async function loadDefinitions(workspace, opts = {}) {
  const ws = path.resolve(workspace ?? opts.workspace ?? process.cwd());
  const homeDir = opts.homeDir ?? null;
  const bundleRoot = path.resolve(opts.bundleRoot ?? PACKAGE_ROOT);
  const envHome = process.env.DSH_MATERIALS_HOME;
  let userRoot;
  if (homeDir) userRoot = path.join(path.resolve(homeDir), '.dsh', 'materials');
  else if (envHome) userRoot = path.resolve(envHome);
  else userRoot = path.join(os.homedir(), '.dsh', 'materials');

  const scopes = [
    { name: 'workspace', root: path.join(ws, '.dsh', 'materials'), priority: 3 },
    { name: 'user', root: userRoot, priority: 2 },
    { name: 'bundle', root: bundleRoot, priority: 1 },
  ];

  const parseOpts = {
    maxFileBytes: opts.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES,
    maxDepth: opts.maxDepth ?? DEFAULT_MAX_DEPTH,
    maxAliasCount: opts.maxAliasCount ?? DEFAULT_MAX_ALIAS_COUNT,
  };

  const diagnostics = [];
  /** @type {Map<string, object[]>} */
  const candidates = new Map();
  const bundleCandidateIds = new Set();

  for (const scope of scopes) {
    for (const dirName of SEARCH_DIRS) {
      const dir = path.join(scope.root, dirName);
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch (e) {
        if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) continue;
        diagnostics.push({
          severity: 'error',
          code: 'DEF_PARSE',
          file: dir,
          scope: scope.name,
          message: `无法读取定义目录 ${dir}：${e.message}`,
        });
        continue;
      }
      const files = entries
        .filter((e) => e.isFile() && DEF_FILE_PATTERN.test(e.name))
        .map((e) => e.name)
        .sort((a, b) => a.localeCompare(b));
      for (const name of files) {
        const file = path.join(dir, name);
        const parsed = await parseDefinitionFile(file, { ...parseOpts, scope: scope.name });
        if (!parsed.ok) {
          for (const d of parsed.errors) {
            diagnostics.push({
              severity: 'error',
              code: d.code ?? 'DEF_PARSE',
              file: d.file ?? file,
              scope: scope.name,
              message: d.message,
            });
          }
          continue;
        }
        const raw = parsed.value;
        if (!isPlainObject(raw)) {
          diagnostics.push({ severity: 'error', code: 'DEF_SCHEMA', file, scope: scope.name, field: '$', message: `${file}：定义顶层必须是映射/对象` });
          continue;
        }
        // v1 legacy definitions are not loaded in v0.2 (§6.4.3). The v1
        // workflows/materials.json is removed by a later PR; skip it with a
        // warning instead of reporting a bogus v2 schema error.
        const legacyV1 = raw.schemaVersion === 1
          || (raw.schemaVersion === undefined && raw.kind === undefined && dirName === 'workflows' && name === 'materials.json');
        if (legacyV1) {
          diagnostics.push({
            severity: 'warning',
            code: 'DEF_LEGACY_V1',
            file,
            scope: scope.name,
            message: `${file}：v1 旧定义不加载（v0.2 仅加载 schemaVersion 2 的 workflow/preset/rubric；旧定义请走迁移）`,
          });
          continue;
        }
        const rawKind = raw.kind;
        if (rawKind === undefined) {
          diagnostics.push({ severity: 'error', code: 'DEF_SCHEMA', file, scope: scope.name, field: 'kind', message: `缺少必填字段 kind（允许：${Object.keys(KIND_BY_RAW).join(' | ')}）` });
          continue;
        }
        const bucket = KIND_BY_RAW[rawKind];
        if (!bucket) {
          diagnostics.push({ severity: 'error', code: 'DEF_SCHEMA', file, scope: scope.name, field: 'kind', message: `kind 非法：${JSON.stringify(rawKind)}（允许：${Object.keys(KIND_BY_RAW).join(' | ')}）` });
          continue;
        }
        if (typeof raw.id !== 'string' || raw.id.trim() === '') {
          diagnostics.push({ severity: 'error', code: 'DEF_SCHEMA', file, scope: scope.name, field: 'id', message: `缺少必填字段 id（不能为空）` });
          continue;
        }
        const id = raw.id;
        const key = `${bucket}\u0000${id}`;
        if (!candidates.has(key)) candidates.set(key, []);
        const cand = {
          bucket,
          id,
          raw,
          scope: scope.name,
          priority: scope.priority,
          file,
          dirName,
          sha256: parsed.sha256 ?? '',
          byteLength: parsed.byteLength ?? 0,
        };
        candidates.get(key).push(cand);
        if (scope.name === 'bundle') bundleCandidateIds.add(key);
      }
    }
  }

  /** @type {{workflow:Map,preset:Map,rubric:Map,'rubric-base':Map}} */
  const validMaps = { workflow: new Map(), preset: new Map(), rubric: new Map(), 'rubric-base': new Map() };
  const resolution = {
    workflows: {},
    presets: {},
    rubrics: {},
    bases: {},
    shadowed: [],
    invalid: [],
    commandShadowed: [],
  };

  for (const [key, list] of candidates) {
    const bucket = list[0].bucket;
    const id = list[0].id;
    const label = KIND_LABEL[bucket];
    list.sort((a, b) => b.priority - a.priority || a.file.localeCompare(b.file));
    const builtinId = isBuiltinId(bucket, id);
    let win;

    if (builtinId) {
      // Built-in ids are reserved: bundle definitions are the only effective
      // ones. Higher-layer declarations never take effect and can never disable
      // or shadow the built-in (the built-in stays active; there is no
      // "fallback to an overridden lower layer", the higher layer is simply void).
      const bundleList = list.filter((c) => c.scope === 'bundle');
      const nonBundle = list.filter((c) => c.scope !== 'bundle');
      for (const c of nonBundle) {
        diagnostics.push({
          severity: 'error',
          code: 'DEF_BUILTIN_ID_RESERVED',
          file: c.file,
          scope: c.scope,
          kind: bucket,
          field: 'id',
          message: `内置 ${label} id ${JSON.stringify(id)} 为保留 id，不得被 ${c.scope} 作用域定义声明或覆盖；该定义不生效（内置定义继续有效；请改用新 id，如需要可新增预设绑定内置 workflow）`,
        });
        resolution.invalid.push({ kind: bucket, id, scope: c.scope, file: c.file, reason: 'DEF_BUILTIN_ID_RESERVED' });
      }
      if (bundleList.length === 0) continue; // DEF_BUNDLE_MISSING is reported below
      if (bundleList.length > 1) {
        for (const c of bundleList) {
          diagnostics.push({
            severity: 'error',
            code: 'DEF_DUPLICATE',
            file: c.file,
            scope: c.scope,
            kind: bucket,
            field: 'id',
            message: `同作用域（bundle）有多个 ${label} 定义声明 id ${id}：${bundleList.map((x) => x.file).join('、')}；该 id 不可用`,
            details: { id, files: bundleList.map((x) => x.file) },
          });
        }
        resolution.invalid.push({ kind: bucket, id, scope: 'bundle', files: bundleList.map((c) => c.file), reason: 'DEF_DUPLICATE' });
        continue;
      }
      win = bundleList[0];
      for (const c of nonBundle) {
        resolution.shadowed.push({
          kind: bucket,
          id,
          scope: c.scope,
          file: c.file,
          priority: c.priority,
          shadowedBy: { scope: 'bundle', file: win.file, priority: win.priority },
          reservedRejected: true,
        });
      }
    } else {
      const topPriority = list[0].priority;
      const top = list.filter((c) => c.priority === topPriority);
      const lower = list.filter((c) => c.priority < topPriority);

      // same-scope duplicate id: all top files are errors; id unavailable; no fallback
      if (top.length > 1) {
        for (const c of top) {
          diagnostics.push({
            severity: 'error',
            code: 'DEF_DUPLICATE',
            file: c.file,
            scope: c.scope,
            kind: bucket,
            field: 'id',
            message: `同作用域（${c.scope}）有多个 ${label} 定义声明 id ${id}：${top.map((x) => x.file).join('、')}；该 id 不可用，且不回退低层（整体覆盖）`,
            details: { id, files: top.map((x) => x.file) },
          });
        }
        resolution.invalid.push({ kind: bucket, id, scope: top[0].scope, files: top.map((c) => c.file), reason: 'DEF_DUPLICATE' });
        for (const l of lower) {
          resolution.shadowed.push({
            kind: bucket,
            id,
            scope: l.scope,
            file: l.file,
            priority: l.priority,
            shadowedBy: { scope: top[0].scope, file: top[0].file, priority: top[0].priority },
          });
        }
        continue;
      }

      win = top[0];
      const shadowedBy = { scope: win.scope, file: win.file, priority: win.priority };
      for (const l of lower) {
        resolution.shadowed.push({
          kind: bucket,
          id,
          scope: l.scope,
          file: l.file,
          priority: l.priority,
          shadowedBy,
        });
      }
    }

    const winDiagnostics = [];
    const ctx = {
      file: win.file,
      scope: win.scope,
      workspace: ws,
      builtin: win.scope === 'bundle',
      diagnostics: winDiagnostics,
    };
    let res;
    if (bucket === 'workflow') res = validateWorkflow(win.raw, ctx);
    else if (bucket === 'preset') res = validatePreset(win.raw, ctx);
    else if (bucket === 'rubric') res = validateRubric(win.raw, ctx);
    else res = validateRubricBase(win.raw, ctx);
    for (const d of winDiagnostics) diagnostics.push({ ...d, kind: d.kind ?? bucket });

    if (!res || !res.ok || !res.value) {
      resolution.invalid.push({
        kind: bucket,
        id,
        scope: win.scope,
        file: win.file,
        reason: 'DEF_SCHEMA',
        errors: winDiagnostics.filter((d) => d.severity === 'error').map((d) => d.code),
      });
      continue;
    }
    validMaps[bucket].set(id, {
      value: res.value,
      scope: win.scope,
      priority: win.priority,
      file: win.file,
      sha256: win.sha256,
      kind: bucket,
    });
  }

  // cross-definition validation (refs, sequence-adjacent rules, commands, rubrics)
  const cross = crossValidate(validMaps);
  for (const d of cross.diagnostics) diagnostics.push(d);
  // Definitions that were schema-valid but pruned by cross-validation (broken
  // references) are also recorded as unavailable, with their diagnostics above.
  for (const bucket of Object.keys(validMaps)) {
    for (const [id, e] of validMaps[bucket]) {
      if (cross.maps[bucket].has(id)) continue;
      resolution.invalid.push({ kind: bucket, id, scope: e.scope, file: e.file, reason: 'DEF_CROSS_VALIDATION' });
    }
  }

  // built-in definitions must all be present in the bundle (missing = startup error)
  for (const [bucket, ids] of Object.entries(EXPECTED_BUILTINS)) {
    for (const id of ids) {
      const key = `${bucket}\u0000${id}`;
      if (cross.maps[bucket].has(id)) continue;
      if (bundleCandidateIds.has(key)) continue; // bundle candidate exists but was invalid: schema diag already explains
      diagnostics.push({
        severity: 'error',
        code: 'DEF_BUNDLE_MISSING',
        file: path.join(bundleRoot, KIND_TO_DIR[bucket], `${id}.yaml`),
        scope: 'bundle',
        kind: bucket,
        field: 'id',
        message: `bundle 缺少内置 ${KIND_LABEL[bucket]} 定义：id ${JSON.stringify(id)}（内置定义缺失 = 启动即错误；内置清单见规格 §8）`,
        details: { id, expectedDir: KIND_TO_DIR[bucket] },
      });
    }
  }

  // template references (warning until PR-06 templates are delivered; error once they are, unless disabled)
  const templatesDir = path.join(bundleRoot, 'templates');
  const tpl = checkTemplateRefs(cross.templateRefs, { templatesDir, requireTemplates: opts.requireTemplates });
  for (const d of tpl.diagnostics) diagnostics.push(d);

  const defs = {
    ok: true,
    workflows: {},
    presets: {},
    rubrics: {},
    rubricBases: {},
    commands: cross.commands,
    diagnostics: [],
    resolution,
    effectiveRubrics: cross.effectiveRubrics,
    presetRubrics: cross.presetRubrics,
    templateRefs: cross.templateRefs,
    templates: { present: tpl.present, missing: tpl.missing },
    // fixed seven-operator catalog (§8.1); definitions only select/order them
    operators: OPERATOR_LIST,
  };
  for (const [id, e] of cross.maps.workflow) {
    defs.workflows[id] = e.value;
    resolution.workflows[id] = { scope: e.scope, file: e.file, priority: e.priority, version: e.value.version, sha256: e.sha256 };
  }
  for (const [id, e] of cross.maps.preset) {
    defs.presets[id] = e.value;
    resolution.presets[id] = { scope: e.scope, file: e.file, priority: e.priority, version: e.value.version, sha256: e.sha256 };
  }
  for (const [id, e] of cross.maps.rubric) {
    defs.rubrics[id] = e.value;
    resolution.rubrics[id] = { scope: e.scope, file: e.file, priority: e.priority, version: e.value.version, sha256: e.sha256 };
  }
  for (const [id, e] of cross.maps['rubric-base']) {
    defs.rubricBases[id] = e.value;
    resolution.bases[id] = { scope: e.scope, file: e.file, priority: e.priority, version: e.value.version, sha256: e.sha256 };
  }
  resolution.commandShadowed = cross.commandShadowed;
  defs.diagnostics = dedupeDiagnostics(diagnostics);
  defs.ok = !defs.diagnostics.some((d) => d.severity === 'error');
  // non-enumerable marker so validateDefinitions() returns the loader's diagnostics copy
  Object.defineProperty(defs, '_validated', { value: true, enumerable: false });
  return defs;
}

export { validateDefinitions, resolveCommand, crossValidate, expectedTemplateRefs, effectiveRubricForPreset, checkTemplateRefs };
export { validateWorkflow } from '../schema/workflow.js';
export { validatePreset } from '../schema/preset.js';
export { validateRubric, validateRubricBase, mergeRubric } from '../schema/rubric.js';
export { parseDefinitionText, parseDefinitionFile } from './parse.js';
export {
  OPERATORS,
  OPERATOR_IDS,
  OPERATOR_LIST,
  isOperator,
  getOperator,
  operatorName,
  operatorsForMode,
  validateOperators,
  describeOperator,
  describeOperators,
} from './operators.js';
export * from './reserved.js';

/** Async convenience alias returning diagnostics only (used by CLI/scripts). */
export async function validateDefinitionsAt(workspace, opts = {}) {
  const defs = await loadDefinitions(workspace, opts);
  return { diagnostics: cloneDiagnostics(defs.diagnostics), ok: defs.ok, definitions: defs };
}

export default loadDefinitions;
