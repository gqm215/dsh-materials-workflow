// Cross-definition validation, command table construction, effective rubric
// resolution and resolveCommand (spec §3.5, §5.1, §8.5, §8.6).
// Pure w.r.t. its inputs: never mutates the maps it is given.

import { existsSync } from 'node:fs';
import path from 'node:path';
import {
  cloneDiagnostics,
  diagKey,
  dedupeDiagnostics,
  isPlainObject,
} from '../schema/common.js';
import { mergeRubric } from '../schema/rubric.js';
import {
  BUILTIN_COMMAND_OWNERS,
  BUILTIN_PRESET_IDS,
  BUILTIN_RUBRIC_BASE_IDS,
  BUILTIN_RUBRIC_IDS,
  BUILTIN_WORKFLOW_IDS,
  COMMAND_NAME_PATTERN,
  DSH_BUILTIN_COMMANDS,
  builtinCommandOwnership,
  isReservedCommand,
} from './reserved.js';

const DEFAULT_BUDGET = Object.freeze({ maxWallMs: 7200000, maxSubagents: 6, longRunning: false });

const TEMPLATE_EXT_BY_FORMAT = Object.freeze({ md: 'md', html: 'html' });

function makeDiag(entry, severity, code, field, message, extra = {}) {
  return {
    severity,
    code,
    file: entry.file,
    scope: entry.scope,
    ...(entry.kind ? { kind: entry.kind } : {}),
    ...(field !== undefined ? { field } : {}),
    message,
    ...extra,
  };
}

function entryOf(kind, entry) {
  return { ...entry, kind };
}

/**
 * Expected built-in template refs inferred from presets/workflows (§8, §9.5).
 * Only md/html (all presets) and .tex for the LaTeX PDF workflow are inferred;
 * Office templates are not inferred here.
 */
export function expectedTemplateRefs(workflows, presets) {
  const refs = [];
  const seen = new Set();
  const add = (name, source, sourceId, format, required) => {
    const ext = format === 'pdf' ? 'tex' : TEMPLATE_EXT_BY_FORMAT[format];
    if (!ext) return;
    const rel = `templates/${name}.${ext}`;
    const key = `${sourceId}|${rel}`;
    if (seen.has(key)) return;
    seen.add(key);
    refs.push({ name, file: rel, format, source, sourceId, required });
  };
  for (const p of presets.values()) {
    const v = p.value;
    const tname = v.template?.name ?? v.id;
    const formats = v.formats ?? (v.defaults?.deliverable?.format ? [v.defaults.deliverable.format] : []);
    const wf = workflows.get(v.workflow)?.value;
    for (const fmt of formats) {
      if (fmt === 'md' || fmt === 'html') add(tname, 'preset', v.id, fmt, true);
      else if (fmt === 'pdf' && wf?.render?.pdf === 'latex') add(tname, 'preset', v.id, 'pdf', true);
    }
  }
  for (const w of workflows.values()) {
    const tname = w.value.templates?.default;
    if (!tname) continue;
    // only formats that some bound preset can produce (so ppt2book does not
    // require a .html template)
    const bound = [...presets.values()].filter((p) => p.value.workflow === w.value.id);
    const fmts = new Set();
    for (const p of bound) {
      for (const fmt of p.value.formats ?? [p.value.defaults?.deliverable?.format]) {
        if (fmt) fmts.add(fmt);
      }
    }
    for (const fmt of ['md', 'html']) {
      if (fmts.has(fmt)) add(tname, 'workflow', w.value.id, fmt, false);
    }
  }
  return refs;
}

/**
 * Compute the effective rubric for a preset (base + preset.rubricOverrides when
 * declared; otherwise the referenced rubric's effective definition).
 */
export function effectiveRubricForPreset(preset, { rubrics, bases, effectiveRubrics, workflow }) {
  const rubricId = preset.rubric ?? workflow?.verification?.rubric ?? workflow?.rubric;
  if (!rubricId) return undefined;
  const canonical = effectiveRubrics[rubricId];
  if (!canonical) return undefined;
  if (!preset.rubricOverrides) return canonical;
  const rEntry = rubrics.get(rubricId);
  let baseObj;
  let baseId;
  if (rEntry && rEntry.value.extends === undefined) {
    // full standalone rubric: overrides are applied on top of it
    baseObj = rEntry.value;
    baseId = rEntry.value.id;
  } else {
    const base = rEntry ? bases.get(rEntry.value.extends) : bases.get('base-v1');
    baseObj = base?.value;
    baseId = baseObj?.id ?? canonical.base?.id ?? 'base-v1';
  }
  if (!baseObj) return canonical;
  return mergeRubric(baseObj, preset.rubricOverrides, {
    id: rubricId,
    version: canonical.version,
    title: canonical.title,
    description: canonical.description,
    baseId,
  });
}

/**
 * Cross-validate the schema-valid definitions and prune anything with broken
 * references (iteratively, because workflows and presets reference each other).
 * @param {{workflow?:Map, preset?:Map, rubric?:Map, 'rubric-base'?:Map}} validMaps
 * @returns {{maps:{workflow:Map,preset:Map,rubric:Map,'rubric-base':Map}, diagnostics:object[], commands:object, commandShadowed:object[], effectiveRubrics:object, presetRubrics:object, templateRefs:object[]}}
 */
export function crossValidate(validMaps = {}) {
  const workflows = new Map(validMaps.workflow ?? []);
  const presets = new Map(validMaps.preset ?? []);
  const rubrics = new Map(validMaps.rubric ?? []);
  const bases = new Map(validMaps['rubric-base'] ?? []);
  const diagnostics = [];
  const emitted = new Set();
  const emit = (entry, severity, code, field, message, extra = {}) => {
    const d = makeDiag(entry, severity, code, field, message, extra);
    const k = diagKey(d);
    if (emitted.has(k)) return;
    emitted.add(k);
    diagnostics.push(d);
  };

  // 1. rubric -> base resolution
  for (const [id, entry] of [...rubrics]) {
    const v = entry.value;
    if (v.extends !== undefined) {
      const base = bases.get(v.extends);
      if (!base) {
        emit(entry, 'error', 'DEF_UNKNOWN_RUBRIC', 'extends', `rubric ${id} 的 extends 引用不存在的 rubric base：${JSON.stringify(v.extends)}（需要 rubrics/base-v1.yaml 或同名 base 定义）`);
        rubrics.delete(id);
      }
    }
  }

  // 2. iterative pruning of broken references (no silent fallback)
  for (let iter = 0; iter < 12; iter += 1) {
    let changed = false;

    // presets depend on workflows + rubrics
    for (const [id, entry] of [...presets]) {
      const v = entry.value;
      let bad = false;
      const fail = (field, message, code = 'DEF_SCHEMA') => {
        emit(entry, 'error', code, field, message);
        bad = true;
      };
      const wf = workflows.get(v.workflow);
      if (!wf) {
        fail('workflow', `preset ${id} 绑定的 workflow 不存在或无效：${JSON.stringify(v.workflow)}`);
      } else {
        const wv = wf.value;
        if (v.modes) {
          for (let i = 0; i < v.modes.length; i += 1) {
            if (!wv.allowedModes.includes(v.modes[i])) {
              fail(`modes[${i}]`, `preset ${id} 的 mode ${v.modes[i]} 不在 workflow ${v.workflow} 的 allowedModes 内（${wv.allowedModes.join(', ')}）`);
            }
          }
        }
        if (v.defaults?.mode && !wv.allowedModes.includes(v.defaults.mode)) {
          fail('defaults.mode', `preset ${id} 的默认 mode=${v.defaults.mode} 不在 workflow ${v.workflow} 的 allowedModes 内（${wv.allowedModes.join(', ')}）`);
        }
        if (v.defaults?.operations) {
          const avail = wv.operators?.available ?? [];
          for (let i = 0; i < v.defaults.operations.length; i += 1) {
            if (!avail.includes(v.defaults.operations[i])) {
              fail(`defaults.operations[${i}]`, `preset ${id} 的算子 ${v.defaults.operations[i]} 不在 workflow ${v.workflow} 的 operators.available 内（${avail.join(', ')}）`);
            }
          }
        }
        if (v.defaults?.deliverable?.structureSource === 'slide-outline' && v.workflow !== 'faithful-reconstruct') {
          fail('defaults.deliverable.structureSource', `structureSource: slide-outline 仅 faithful-reconstruct 预设允许（preset ${id} 绑定 ${v.workflow}）`);
        }
      }
      if (v.rubric !== undefined && !rubrics.has(v.rubric)) {
        fail('rubric', `preset ${id} 引用的 rubric 不存在或无效：${JSON.stringify(v.rubric)}`, 'DEF_UNKNOWN_RUBRIC');
      }
      if (v.rubricOverrides !== undefined && v.rubric === undefined) {
        // allowed only if the bound workflow has a default rubric; checked below for the effective rubric
        const wf = workflows.get(v.workflow);
        const fallback = wf?.value?.verification?.rubric ?? wf?.value?.rubric;
        if (!fallback || !rubrics.has(fallback)) {
          fail('rubricOverrides', `preset ${id} 声明了 rubricOverrides，但既无 preset.rubric 也无 workflow 默认 rubric 可覆盖`);
        }
      }
      if (bad) {
        presets.delete(id);
        changed = true;
      }
    }

    // workflows depend on presets + rubrics
    for (const [id, entry] of [...workflows]) {
      const v = entry.value;
      let bad = false;
      const fail = (field, message, code = 'DEF_SCHEMA') => {
        emit(entry, 'error', code, field, message);
        bad = true;
      };
      const p = presets.get(v.defaultPreset);
      if (!p) {
        fail('defaultPreset', `workflow ${id} 的 defaultPreset 不存在或无效：${JSON.stringify(v.defaultPreset)}`);
      } else if (p.value.workflow !== id) {
        fail('defaultPreset', `workflow ${id} 的 defaultPreset ${v.defaultPreset} 绑定的 workflow 是 ${p.value.workflow}，与当前 workflow 不一致`);
      }
      if (v.rubric !== undefined && !rubrics.has(v.rubric)) {
        fail('rubric', `workflow ${id} 的默认 rubric 不存在或无效：${JSON.stringify(v.rubric)}`, 'DEF_UNKNOWN_RUBRIC');
      }
      if (v.verification?.rubric !== undefined && !rubrics.has(v.verification.rubric)) {
        fail('verification.rubric', `workflow ${id} 的 verification.rubric 不存在或无效：${JSON.stringify(v.verification.rubric)}`, 'DEF_UNKNOWN_RUBRIC');
      }
      const coversRubric = v.verification?.tasks?.some((t) => t.covers.includes('rubric')) ?? false;
      const hasVerify = v.stages.some((s) => s.kind === 'verify');
      if ((coversRubric || hasVerify) && !bad) {
        let configured = false;
        if (v.verification?.rubric && rubrics.has(v.verification.rubric)) configured = true;
        if (v.rubric && rubrics.has(v.rubric)) configured = true;
        for (const pr of presets.values()) {
          if (pr.value.workflow === id && pr.value.rubric && rubrics.has(pr.value.rubric)) configured = true;
        }
        if (!configured) {
          fail('verification', `workflow ${id} 含 verify/rubric 域任务，但 workflow.verification.rubric、workflow.rubric 与任一绑定预设均无有效 rubric 配置`);
        }
      }
      if (bad) {
        workflows.delete(id);
        changed = true;
      }
    }

    if (!changed) break;
  }

  // 3. rebuild effective rubrics for surviving definitions
  const effectiveRubrics = {};
  for (const [id, entry] of rubrics) {
    const v = entry.value;
    if (v.extends !== undefined) {
      const base = bases.get(v.extends);
      if (!base) continue;
      effectiveRubrics[id] = mergeRubric(base.value, v.overrides ?? {}, {
        id: v.id,
        version: v.version,
        title: v.title,
        description: v.description,
        baseId: base.value.id,
      });
    } else {
      effectiveRubrics[id] = {
        schemaVersion: 2,
        kind: 'materials-workflow/rubric',
        id: v.id,
        version: v.version,
        title: v.title ?? v.id,
        ...(v.description !== undefined ? { description: v.description } : {}),
        base: { id: v.id, version: v.version },
        scale: v.scale,
        dimensions: v.dimensions,
        thresholds: v.thresholds,
        ...(v.notes !== undefined ? { notes: v.notes } : {}),
      };
    }
  }
  const presetRubrics = {};
  for (const [id, entry] of presets) {
    const wf = workflows.get(entry.value.workflow)?.value;
    const eff = effectiveRubricForPreset(entry.value, { rubrics, bases, effectiveRubrics, workflow: wf });
    if (eff) presetRubrics[id] = eff;
  }

  // 4. command table (valid definitions only; reserved/collision diagnostics do not invalidate definitions)
  const declarations = [];
  const registerDecl = (entry, kind, id, command, index) => {
    const field = `commands[${index}]`;
    if (command === 'materials' || DSH_BUILTIN_COMMANDS.includes(command)) {
      emit(entry, 'error', 'DEF_COMMAND_RESERVED', field, `命令 ${command} 为保留名（/materials 或 DSH 内置命令），不得被 ${kind} ${id} 声明；该命令不注册（定义仍可用 /materials ${id}）`);
      return;
    }
    const ownership = builtinCommandOwnership(entry.scope, kind, id, command);
    if (isReservedCommand(command)) {
      if (!ownership || !ownership.allowed) {
        emit(entry, 'error', 'DEF_COMMAND_RESERVED', field, `命令 ${command} 为内置保留命令，只能由 bundle 内置定义声明；${entry.scope} 作用域的 ${kind} ${id} 声明无效，该命令不注册（定义仍可用 /materials ${id}）`);
        return;
      }
    }
    declarations.push({
      command,
      source: kind,
      workflow: kind === 'workflow' ? id : entry.value.workflow,
      preset: kind === 'workflow' ? entry.value.defaultPreset : id,
      scope: entry.scope,
      priority: entry.priority,
      file: entry.file,
      field,
      entry,
    });
  };
  for (const [id, entry] of workflows) {
    for (let i = 0; i < (entry.value.commands ?? []).length; i += 1) registerDecl({ ...entry, kind: 'workflow' }, 'workflow', id, entry.value.commands[i], i);
  }
  for (const [id, entry] of presets) {
    for (let i = 0; i < (entry.value.commands ?? []).length; i += 1) registerDecl({ ...entry, kind: 'preset' }, 'preset', id, entry.value.commands[i], i);
  }

  const byCommand = new Map();
  for (const d of declarations) {
    if (!byCommand.has(d.command)) byCommand.set(d.command, []);
    byCommand.get(d.command).push(d);
  }
  const commands = {};
  const commandShadowed = [];
  for (const [command, list] of [...byCommand.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const maxPriority = Math.max(...list.map((d) => d.priority));
    const winners = list.filter((d) => d.priority === maxPriority);
    const losers = list.filter((d) => d.priority !== maxPriority);
    for (const l of losers) {
      commandShadowed.push({
        command,
        scope: l.scope,
        file: l.file,
        source: l.source,
        workflow: l.workflow,
        preset: l.preset,
        shadowedBy: winners[0] ? { scope: winners[0].scope, file: winners[0].file, source: winners[0].source, workflow: winners[0].workflow, preset: winners[0].preset } : undefined,
      });
    }
    if (winners.length > 1) {
      for (const w of winners) {
        emit(
          w.entry,
          'error',
          'DEF_COMMAND_COLLISION',
          w.field,
          `命令 ${command} 被同一作用域（${w.scope}）的多个定义声明：${winners.map((x) => `${x.source}:${x.source === 'workflow' ? x.workflow : x.preset}`).join('、')}；该命令不注册（各定义仍可用 /materials <id>）`,
        );
      }
      continue;
    }
    const w = winners[0];
    commands[command] = {
      command,
      source: w.source,
      workflow: w.workflow,
      preset: w.preset,
      scope: w.scope,
      priority: w.priority,
      file: w.file,
      field: w.field,
    };
  }

  const templateRefs = expectedTemplateRefs(workflows, presets);

  return {
    maps: { workflow: workflows, preset: presets, rubric: rubrics, 'rubric-base': bases },
    diagnostics: dedupeDiagnostics(diagnostics),
    commands,
    commandShadowed,
    effectiveRubrics,
    presetRubrics,
    templateRefs,
  };
}

/**
 * Template existence lint (§8, TEST-DEF-08 "模板引用存在"). Templates are owned
 * by PR-06; until they are delivered this is a warning. With
 * `requireTemplates: true` (or once any expected template file exists) missing
 * template files are errors.
 */
export function checkTemplateRefs(templateRefs, { templatesDir, requireTemplates = false } = {}) {
  if (!templatesDir) return { diagnostics: [], missing: [], present: [] };
  const missing = [];
  const present = [];
  for (const ref of templateRefs) {
    const abs = path.join(templatesDir, ref.file.slice('templates/'.length));
    if (existsSync(abs)) present.push({ ...ref, path: abs });
    else missing.push(ref);
  }
  const delivered = present.length > 0;
  const strict = requireTemplates === true || (requireTemplates !== false && delivered);
  const diagnostics = missing.map((ref) => ({
    severity: strict ? 'error' : 'warning',
    code: 'TEMPLATE_MISSING',
    file: templatesDir,
    scope: 'bundle',
    field: ref.file,
    message: `模板引用不存在：${ref.file}（来源：${ref.source} ${ref.sourceId}，格式 ${ref.format}）。${strict ? '模板文件缺失（TEMPLATE_MISSING）' : '模板由后续 PR 交付；当前仅记录警告'}`,
    details: { template: ref.name, format: ref.format, source: ref.source, sourceId: ref.sourceId },
  }));
  return { diagnostics, missing, present };
}

const OPEN_BOOK_EXPECTED = Object.freeze({
  format: 'html',
  formats: ['html', 'md', 'docx', 'pdf'],
  citationPolicy: 'none',
  externalLinks: 'allow',
  mode: 'synthesize',
  operations: ['understand', 'organize', 'induce', 'digest', 'explain', 'refine'],
  depth: 'standard',
  granularity: 'detailed',
  template: 'open-book',
  workflow: 'review-guide',
});

/**
 * validateDefinitions(defs): pure function returning diagnostics (§2.3).
 * For definitions produced by loadDefinitions the loader already computed the
 * authoritative list; a copy is returned. For hand-built Definitions objects
 * cross-validation is recomputed.
 */
export function validateDefinitions(defs) {
  if (!defs || typeof defs !== 'object') {
    return [{ severity: 'error', code: 'DEF_SCHEMA', file: '<defs>', message: 'validateDefinitions 需要 Definitions 对象' }];
  }
  if (defs._validated === true && Array.isArray(defs.diagnostics)) return cloneDiagnostics(defs.diagnostics);
  const toMap = (obj) => {
    const m = new Map();
    for (const [id, value] of Object.entries(obj ?? {})) {
      m.set(id, { value, scope: 'memory', file: '<memory>', priority: 0, sha256: '' });
    }
    return m;
  };
  const res = crossValidate({
    workflow: toMap(defs.workflows),
    preset: toMap(defs.presets),
    rubric: toMap(defs.rubrics),
    'rubric-base': toMap(defs.rubricBases),
  });
  return dedupeDiagnostics([...(defs.rawDiagnostics ?? []), ...res.diagnostics]);
}

/**
 * resolveCommand(defs, name, workspace): resolve a registered command name, or
 * fall back to `/materials <preset|workflow>` for preset/workflow ids. Pure.
 * Returns a ResolvedCommand (`{ok:true,...}`) or a CommandError (`{ok:false, code, message, hint}`).
 */
export function resolveCommand(defs, name, workspace) {
  const raw = typeof name === 'string' ? name.trim() : '';
  const cmd = raw.startsWith('/') ? raw.slice(1) : raw;
  if (!cmd) {
    return { ok: false, code: 'PRESET_REQUIRED', message: '缺少命令/预设名', hint: '用法：/materials <preset|workflow> [flags] [NL]；/materials --help 查看可用定义' };
  }
  if (cmd === 'materials') {
    return { ok: true, command: 'materials', fallback: true, hint: '用法：/materials <preset|workflow> [flags] [NL]' };
  }
  const registered = defs?.commands?.[cmd];
  if (registered) {
    return {
      ok: true,
      command: cmd,
      source: registered.source,
      workflow: registered.workflow,
      preset: registered.preset,
      scope: registered.scope,
      workflowDef: defs.workflows?.[registered.workflow],
      presetDef: defs.presets?.[registered.preset],
      resolvedVia: 'command',
    };
  }
  // `/materials <preset|workflow>` fallback is always available for valid definitions.
  if (defs?.presets?.[cmd]) {
    const preset = defs.presets[cmd];
    return {
      ok: true,
      command: 'materials',
      source: 'preset',
      preset: cmd,
      workflow: preset.workflow,
      workflowDef: defs.workflows?.[preset.workflow],
      presetDef: preset,
      resolvedVia: 'materials-preset',
    };
  }
  if (defs?.workflows?.[cmd]) {
    const wf = defs.workflows[cmd];
    return {
      ok: true,
      command: 'materials',
      source: 'workflow',
      workflow: cmd,
      preset: wf.defaultPreset,
      workflowDef: wf,
      presetDef: defs.presets?.[wf.defaultPreset],
      resolvedVia: 'materials-workflow',
    };
  }
  return {
    ok: false,
    code: 'UNKNOWN_PRESET',
    message: `未知命令或预设：${JSON.stringify(cmd)}`,
    hint: '用 /materials --help 查看有效命令与预设；若定义诊断显示无效，请先修复定义文件',
    ...(workspace ? { workspace } : {}),
  };
}

export { DEFAULT_BUDGET, BUILTIN_WORKFLOW_IDS, BUILTIN_PRESET_IDS, BUILTIN_RUBRIC_IDS, BUILTIN_RUBRIC_BASE_IDS, BUILTIN_COMMAND_OWNERS, COMMAND_NAME_PATTERN };
export { isPlainObject };
