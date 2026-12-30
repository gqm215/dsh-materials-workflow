// Strict preset validator (kind: materials-workflow/preset, schemaVersion 2).
// Spec §3.4.1/§3.4.2, §8.4 (open-book prompt archive, MF-5), §8.6 preset matrix.
// Hand-written; no third-party validation library.

import {
  err,
  f,
  fi,
  makeCtx,
  checkKeys,
  pickKnown,
  copyExtras,
  isPlainObject,
  vString,
  vEnum,
  vInt,
  vNumber,
  vBool,
  vArray,
  vObject,
  vStringArray,
  promptSha256,
} from './common.js';
import {
  SCHEMA_VERSION,
  KINDS,
  MODES,
  FORMATS,
  DEPTHS,
  GRANULARITIES,
  CITATION_POLICIES,
  EXTERNAL_LINKS,
  PARAM_TYPES,
  LIST_ITEM_TYPES,
  PARAM_TARGETS,
} from './constants.js';
import {
  validateAuthority,
  validateBudget,
  validateDirectories,
  validateSources,
  validateDeliverableDefaults,
  validateAcceptanceDefaults,
} from './shared.js';
import { validateRubricOverrides } from './rubric.js';
import { isOperator, OPERATOR_IDS } from '../definitions/operators.js';
import { BUILTIN_PRESET_IDS } from '../definitions/reserved.js';

export const PRESET_FIELDS = [
  'schemaVersion',
  'kind',
  'id',
  'version',
  'title',
  'description',
  'workflow',
  'commands',
  'defaults',
  'formats',
  'modes',
  'parameters',
  'template',
  'rubric',
  'rubricOverrides',
  'externalLinks',
  'mergeConfirm',
  'prompt',
  'promptParameterized',
  'promptSha256',
  'promptParameterizedSha256',
  'promptSource',
  'promptVersion',
  'promptParameterization',
];

const DEFAULTS_FIELDS = [
  'mode',
  'operations',
  'deliverable',
  'sources',
  'acceptance',
  'audience',
  'language',
  'depth',
  'granularity',
  'authority',
  'budget',
  'directories',
];

const ID_PATTERN = /^[a-z][a-z0-9-]{1,47}$/;
const COMMAND_PATTERN = /^[a-z][a-z0-9_-]*$/;
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const PARAM_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_.-]*$/;
const TEMPLATE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function validateParamSpec(ctx, spec, field, name) {
  const obj = vObject(ctx, spec, field, { required: true, label: '参数定义对象' });
  if (!obj) return undefined;
  checkKeys(ctx, obj, field, ['type', 'values', 'itemType', 'default', 'min', 'max', 'pattern', 'target', 'description'], ['type', 'description']);
  const type = vEnum(ctx, obj.type, f(field, 'type'), PARAM_TYPES, { required: true, label: '参数类型' });
  const description = vString(ctx, obj.description, f(field, 'description'), { required: true, min: 1, max: 300 });
  const out = { type, description };
  if (obj.target !== undefined) {
    const target = vEnum(ctx, obj.target, f(field, 'target'), PARAM_TARGETS, { label: '需求字段映射 target' });
    if (target !== undefined) out.target = target;
  }
  if (obj.values !== undefined) {
    const values = vStringArray(ctx, obj.values, f(field, 'values'), { required: true, minItems: 1, unique: true, label: '枚举候选值数组' });
    if (values) out.values = values;
  }
  if (obj.itemType !== undefined) {
    if (type !== 'list') err(ctx, 'DEF_SCHEMA', f(field, 'itemType'), `字段 ${f(field, 'itemType')} 仅允许用于 type: list`);
    const it = vEnum(ctx, obj.itemType, f(field, 'itemType'), LIST_ITEM_TYPES, { label: '列表项类型' });
    if (it !== undefined) out.itemType = it;
  }
  if (obj.pattern !== undefined) {
    if (type !== 'string' && type !== 'list') err(ctx, 'DEF_SCHEMA', f(field, 'pattern'), `字段 ${f(field, 'pattern')} 仅允许用于 type: string/list`);
    const p = vString(ctx, obj.pattern, f(field, 'pattern'), { min: 1, max: 500, label: '正则模式' });
    if (p !== undefined) {
      try {
        // eslint-disable-next-line no-new
        new RegExp(p);
        out.pattern = p;
      } catch (e) {
        err(ctx, 'DEF_SCHEMA', f(field, 'pattern'), `字段 ${f(field, 'pattern')} 不是合法正则：${e.message}`);
      }
    }
  }
  // min/max: numeric bounds for integer, length bounds for string/list
  if (type === 'boolean' || type === 'enum') {
    for (const k of ['min', 'max']) {
      if (obj[k] !== undefined) err(ctx, 'DEF_SCHEMA', f(field, k), `字段 ${f(field, k)} 不适用于 type: ${type}`);
    }
  }
  let min;
  let max;
  if (obj.min !== undefined) {
    min = vInt(ctx, obj.min, f(field, 'min'), { min: 0, label: '下限' });
    if (min !== undefined) out.min = min;
  }
  if (obj.max !== undefined) {
    max = vInt(ctx, obj.max, f(field, 'max'), { min: 0, label: '上限' });
    if (max !== undefined) out.max = max;
  }
  if (min !== undefined && max !== undefined && min > max) err(ctx, 'DEF_SCHEMA', field, `参数 ${name} 的 min 不得大于 max`);

  if (type === 'enum' && out.values === undefined) {
    err(ctx, 'DEF_SCHEMA', f(field, 'values'), `type: enum 的参数 ${name} 必须声明非空 values`);
  }
  if (type === 'list' && out.itemType === 'enum' && out.values === undefined) {
    err(ctx, 'DEF_SCHEMA', f(field, 'values'), `type: list 且 itemType: enum 的参数 ${name} 必须声明非空 values`);
  }
  if (obj.default !== undefined) {
    const df = f(field, 'default');
    switch (type) {
      case 'string': {
        const d = vString(ctx, obj.default, df, { min: 0, label: '默认字符串' });
        if (d !== undefined) {
          if (min !== undefined && d.length < min) err(ctx, 'DEF_SCHEMA', df, `字段 ${df} 长度不得小于 ${min}`);
          if (max !== undefined && d.length > max) err(ctx, 'DEF_SCHEMA', df, `字段 ${df} 长度不得大于 ${max}`);
          if (out.pattern && !new RegExp(out.pattern).test(d)) err(ctx, 'DEF_SCHEMA', df, `字段 ${df} 不匹配 pattern ${out.pattern}`);
          if (d !== undefined) out.default = d;
        }
        break;
      }
      case 'integer': {
        const d = vInt(ctx, obj.default, df, { label: '默认整数' });
        if (d !== undefined) {
          if (min !== undefined && d < min) err(ctx, 'DEF_SCHEMA', df, `字段 ${df} 不得小于 ${min}`);
          if (max !== undefined && d > max) err(ctx, 'DEF_SCHEMA', df, `字段 ${df} 不得大于 ${max}`);
          out.default = d;
        }
        break;
      }
      case 'boolean': {
        const d = vBool(ctx, obj.default, df);
        if (d !== undefined) out.default = d;
        break;
      }
      case 'enum': {
        const d = vString(ctx, obj.default, df, { values: out.values ?? [], label: '默认枚举值' });
        if (d !== undefined) out.default = d;
        break;
      }
      case 'list': {
        const arr = vArray(ctx, obj.default, df, { minItems: 0, label: '默认列表' });
        if (arr === undefined) break;
        if (min !== undefined && arr.length < min) err(ctx, 'DEF_SCHEMA', df, `字段 ${df} 元素个数不得小于 ${min}`);
        if (max !== undefined && arr.length > max) err(ctx, 'DEF_SCHEMA', df, `字段 ${df} 元素个数不得大于 ${max}`);
        const itemType = out.itemType ?? 'string';
        arr.forEach((item, i) => {
          const itemField = fi(df, i);
          if (itemType === 'integer') {
            vInt(ctx, item, itemField, { required: true, label: '列表项（整数）' });
          } else {
            const s = vString(ctx, item, itemField, { required: true, min: 0, label: '列表项（字符串）' });
            if (s !== undefined && out.values && !out.values.includes(s)) {
              err(ctx, 'DEF_SCHEMA', itemField, `字段 ${itemField} 取值非法：${JSON.stringify(s)}（允许：${out.values.join(' | ')}）`);
            }
            if (s !== undefined && out.pattern && !new RegExp(out.pattern).test(s)) {
              err(ctx, 'DEF_SCHEMA', itemField, `字段 ${itemField} 不匹配 pattern ${out.pattern}`);
            }
          }
        });
        out.default = arr;
        break;
      }
      default:
        break;
    }
  }
  copyExtras(obj, out);
  return out;
}

function validateParameters(ctx, value, field, defaults) {
  const obj = vObject(ctx, value, field, { required: false, label: 'parameters 对象' });
  if (obj === undefined) return undefined;
  const out = {};
  for (const name of Object.keys(obj)) {
    if (name.startsWith('x-')) continue;
    const keyField = f(field, name);
    if (!PARAM_NAME_PATTERN.test(name)) {
      err(ctx, 'DEF_SCHEMA', keyField, `参数名非法：${JSON.stringify(name)}（需匹配 ${PARAM_NAME_PATTERN}）`);
      continue;
    }
    if (['reqId', 'template', 'preset', 'format'].includes(name)) {
      err(ctx, 'DEF_SCHEMA', keyField, `参数名 ${name} 为保留键/flag 名，不得在 parameters 中重新声明`);
      continue;
    }
    const spec = validateParamSpec(ctx, obj[name], keyField, name);
    if (spec !== undefined) out[name] = spec;
  }
  // depth / granularity are universal optional params and must be declared by
  // every built-in preset (§3.2.3, §5.2 line "内置预设全部声明").
  for (const key of ['depth', 'granularity']) {
    if (out[key] === undefined) continue;
    const spec = out[key];
    const allowed = key === 'depth' ? DEPTHS : GRANULARITIES;
    if (spec.type !== 'enum') err(ctx, 'DEF_SCHEMA', f(field, key), `参数 ${key} 必须为 enum（${allowed.join(' | ')}）`);
    if (spec.values && (spec.values.length !== allowed.length || !allowed.every((v) => spec.values.includes(v)))) {
      err(ctx, 'DEF_SCHEMA', f(field, key), `参数 ${key} 的可选值必须恰为 ${allowed.join(' | ')}`);
    }
    if (defaults[key] !== undefined && spec.default !== undefined && spec.default !== defaults[key]) {
      err(ctx, 'DEF_SCHEMA', f(field, key), `参数 ${key} 的 default（${spec.default}）与 defaults.${key}（${defaults[key]}）不一致`);
    }
  }
  return out;
}

function validatePromptArchive(ctx, raw, out) {
  const hasAny = ['prompt', 'promptParameterized', 'promptSha256', 'promptParameterizedSha256', 'promptSource', 'promptVersion', 'promptParameterization'].some((k) => raw[k] !== undefined);
  if (!hasAny) return;
  if (raw.prompt !== undefined) {
    const p = vString(ctx, raw.prompt, 'prompt', { min: 1, max: 20000, label: '用户原始提示词' });
    if (p !== undefined) {
      out.prompt = p;
      if (raw.promptSha256 === undefined) {
        err(ctx, 'DEF_SCHEMA', 'promptSha256', '声明 prompt 时必须同时归档 promptSha256（UTF-8、LF、去首尾空白+末尾 LF 口径）');
      }
    }
  }
  if (raw.promptSha256 !== undefined) {
    const h = vString(ctx, raw.promptSha256, 'promptSha256', { required: true, pattern: /^[0-9a-f]{64}$/, patternMessage: 'promptSha256 必须为 64 位小写十六进制 SHA-256' });
    if (h !== undefined) {
      if (raw.prompt === undefined) err(ctx, 'DEF_SCHEMA', 'promptSha256', '声明 promptSha256 时必须同时归档 prompt 原文');
      else {
        out.promptSha256 = h;
        const actual = promptSha256(raw.prompt);
        if (actual !== h) {
          err(ctx, 'DEF_SCHEMA', 'promptSha256', `promptSha256 与归档 prompt 原文不一致（存档 ${h}，实际 ${actual}；口径：UTF-8、LF、去首尾空白+末尾 LF）`);
        }
      }
    }
  }
  if (raw.promptParameterized !== undefined) {
    const p = vString(ctx, raw.promptParameterized, 'promptParameterized', { min: 1, max: 20000, label: '参数化提示词' });
    if (p !== undefined) {
      out.promptParameterized = p;
      if (raw.promptParameterizedSha256 === undefined) err(ctx, 'DEF_SCHEMA', 'promptParameterizedSha256', '声明 promptParameterized 时必须同时归档 promptParameterizedSha256');
    }
  }
  if (raw.promptParameterizedSha256 !== undefined) {
    const h = vString(ctx, raw.promptParameterizedSha256, 'promptParameterizedSha256', { required: true, pattern: /^[0-9a-f]{64}$/, patternMessage: 'promptParameterizedSha256 必须为 64 位小写十六进制 SHA-256' });
    if (h !== undefined) {
      if (raw.promptParameterized === undefined) err(ctx, 'DEF_SCHEMA', 'promptParameterizedSha256', '声明 promptParameterizedSha256 时必须同时归档 promptParameterized');
      else {
        out.promptParameterizedSha256 = h;
        const actual = promptSha256(raw.promptParameterized);
        if (actual !== h) {
          err(ctx, 'DEF_SCHEMA', 'promptParameterizedSha256', `promptParameterizedSha256 与归档 promptParameterized 不一致（存档 ${h}，实际 ${actual}）`);
        }
      }
    }
  }
  if (raw.promptSource !== undefined) out.promptSource = vString(ctx, raw.promptSource, 'promptSource', { min: 1, max: 64 });
  if (raw.promptVersion !== undefined) out.promptVersion = vInt(ctx, raw.promptVersion, 'promptVersion', { min: 1, max: 1000 });
  if (raw.promptParameterization !== undefined) {
    const pobj = vObject(ctx, raw.promptParameterization, 'promptParameterization', { required: true, label: '提示词参数化对象' });
    if (pobj) {
      checkKeys(ctx, pobj, 'promptParameterization', ['placeholder', 'originalExamplePath', 'defaultWorkDir'], ['placeholder', 'originalExamplePath', 'defaultWorkDir']);
      const placeholder = vString(ctx, pobj.placeholder, 'promptParameterization.placeholder', { required: true, min: 1, max: 64 });
      const originalExamplePath = vString(ctx, pobj.originalExamplePath, 'promptParameterization.originalExamplePath', { required: true, min: 1, max: 300 });
      const defaultWorkDir = vString(ctx, pobj.defaultWorkDir, 'promptParameterization.defaultWorkDir', { required: true, min: 1, max: 200 });
      out.promptParameterization = pickKnown(pobj, ['placeholder', 'originalExamplePath', 'defaultWorkDir']);
      if (placeholder !== undefined && raw.promptParameterized !== undefined && typeof raw.promptParameterized === 'string' && !raw.promptParameterized.includes(placeholder)) {
        err(ctx, 'DEF_SCHEMA', 'promptParameterized', `promptParameterized 未包含声明的占位符 ${placeholder}`);
      }
      if (originalExamplePath !== undefined && raw.prompt !== undefined && typeof raw.prompt === 'string' && !raw.prompt.includes(originalExamplePath)) {
        err(ctx, 'DEF_SCHEMA', 'promptParameterization.originalExamplePath', `originalExamplePath 未出现在归档 prompt 原文中：${originalExamplePath}`);
      }
    }
  }
}

/**
 * Validate a preset definition.
 * @param {any} raw
 * @param {{file?:string, scope?:string, workspace?:string, builtin?:boolean, diagnostics?:any[]}} [ctxIn]
 */
export function validatePreset(raw, ctxIn = {}) {
  const diagnostics = ctxIn.diagnostics ?? [];
  const ctx = { ...makeCtx(ctxIn), workspace: ctxIn.workspace, diagnostics };
  const before = diagnostics.length;
  if (!isPlainObject(raw)) {
    err(ctx, 'DEF_SCHEMA', '$', 'preset 定义顶层必须是对象');
    return { ok: false, value: undefined, diagnostics };
  }
  if (raw.schemaVersion === undefined) err(ctx, 'DEF_SCHEMA', 'schemaVersion', `缺少必填字段 schemaVersion（必须为 ${SCHEMA_VERSION}）`);
  else if (raw.schemaVersion !== SCHEMA_VERSION) err(ctx, 'DEF_SCHEMA', 'schemaVersion', `schemaVersion 必须为整数 ${SCHEMA_VERSION}，实际 ${JSON.stringify(raw.schemaVersion)}`);
  if (raw.kind === undefined) err(ctx, 'DEF_SCHEMA', 'kind', `缺少必填字段 kind（必须为 ${KINDS.preset}）`);
  else if (raw.kind !== KINDS.preset) err(ctx, 'DEF_SCHEMA', 'kind', `kind 必须为 ${KINDS.preset}，实际 ${JSON.stringify(raw.kind)}`);

  checkKeys(ctx, raw, '', PRESET_FIELDS, ['schemaVersion', 'kind', 'id', 'version', 'workflow', 'defaults']);
  const out = pickKnown(raw, PRESET_FIELDS);
  const id = vString(ctx, raw.id, 'id', { required: true, pattern: ID_PATTERN, patternMessage: 'id 必须匹配 ^[a-z][a-z0-9-]{1,47}$' });
  const version = vString(ctx, raw.version, 'version', { required: true, pattern: SEMVER_PATTERN, patternMessage: 'version 必须为 semver（如 0.2.0）' });
  if (id !== undefined) out.id = id;
  if (version !== undefined) out.version = version;
  if (raw.title !== undefined) out.title = vString(ctx, raw.title, 'title', { min: 1, max: 120 });
  if (raw.description !== undefined) out.description = vString(ctx, raw.description, 'description', { min: 1, max: 3000 });
  if (raw.workflow !== undefined) out.workflow = vString(ctx, raw.workflow, 'workflow', { required: true, pattern: ID_PATTERN, patternMessage: 'workflow 必须为 workflow id' });
  if (raw.commands !== undefined) {
    const cmds = vStringArray(ctx, raw.commands, 'commands', {
      minItems: 1,
      unique: true,
      pattern: COMMAND_PATTERN,
      patternMessage: '命令名必须匹配 ^[a-z][a-z0-9_-]*$（不能是中文；中文名是预设 title）',
      label: '命令名数组',
    });
    if (cmds) out.commands = cmds;
  }
  if (raw.formats !== undefined) {
    const arr = vStringArray(ctx, raw.formats, 'formats', { minItems: 1, unique: true, label: '允许格式数组' });
    if (arr) {
      arr.forEach((fmt, i) => {
        if (!FORMATS.includes(fmt)) err(ctx, 'DEF_SCHEMA', fi('formats', i), `formats 取值非法：${JSON.stringify(fmt)}（允许：${FORMATS.join(' | ')}）`);
      });
      out.formats = arr.filter((fmt) => FORMATS.includes(fmt));
    }
  }
  if (raw.modes !== undefined) {
    const arr = vStringArray(ctx, raw.modes, 'modes', { minItems: 1, unique: true, label: '允许模式数组' });
    if (arr) {
      arr.forEach((m, i) => {
        if (!MODES.includes(m)) err(ctx, 'DEF_SCHEMA', fi('modes', i), `modes 取值非法：${JSON.stringify(m)}（允许：${MODES.join(' | ')}）`);
      });
      out.modes = arr.filter((m) => MODES.includes(m));
    }
  }
  if (raw.externalLinks !== undefined) out.externalLinks = vEnum(ctx, raw.externalLinks, 'externalLinks', EXTERNAL_LINKS, { label: '外部链接策略' });
  if (raw.mergeConfirm !== undefined) out.mergeConfirm = vBool(ctx, raw.mergeConfirm, 'mergeConfirm');
  if (raw.template !== undefined) {
    const t = vObject(ctx, raw.template, 'template', { required: true, label: 'template 对象' });
    if (t) {
      checkKeys(ctx, t, 'template', ['name'], ['name']);
      const name = vString(ctx, t.name, 'template.name', { required: true, min: 1, max: 64, pattern: TEMPLATE_NAME_PATTERN, patternMessage: 'template.name 应为模板名（如 digest-card）' });
      if (name !== undefined) out.template = { name };
    }
  }
  if (raw.rubric !== undefined) out.rubric = vString(ctx, raw.rubric, 'rubric', { min: 1, max: 48 });
  if (raw.rubricOverrides !== undefined) {
    const o = validateRubricOverrides(ctx, raw.rubricOverrides, 'rubricOverrides');
    if (o !== undefined) out.rubricOverrides = o;
  }

  // defaults
  const defaultsField = 'defaults';
  const d = raw.defaults === undefined ? undefined : vObject(ctx, raw.defaults, defaultsField, { required: true, label: 'defaults 对象' });
  const defaultsOut = {};
  if (d) {
    checkKeys(ctx, d, defaultsField, DEFAULTS_FIELDS, []);
    if (d.mode !== undefined) {
      const mode = vEnum(ctx, d.mode, f(defaultsField, 'mode'), MODES, { label: '默认模式' });
      if (mode !== undefined) defaultsOut.mode = mode;
    }
    if (d.operations !== undefined) {
      const arr = vArray(ctx, d.operations, f(defaultsField, 'operations'), { minItems: 1, label: '默认算子数组' });
      if (arr) {
        const seen = new Set();
        arr.forEach((op, i) => {
          const of = fi(f(defaultsField, 'operations'), i);
          if (typeof op !== 'string' || !isOperator(op)) {
            err(ctx, 'DEF_UNKNOWN_OPERATOR', of, `未知算子：${JSON.stringify(op)}（固定七算子：${OPERATOR_IDS.join(', ')}）`);
          } else if (seen.has(op)) {
            err(ctx, 'DEF_SCHEMA', of, `默认算子重复：${op}`);
          } else {
            seen.add(op);
          }
        });
        const valid = arr.filter((op, i) => typeof op === 'string' && isOperator(op) && arr.indexOf(op) === i);
        defaultsOut.operations = valid;
        if (valid.includes('expand')) {
          if (defaultsOut.mode !== undefined && defaultsOut.mode !== 'expand') {
            err(ctx, 'DEF_SCHEMA', f(defaultsField, 'operations'), `expand 算子仅 mode=expand 允许；当前默认 mode=${defaultsOut.mode}`);
          }
          if (out.modes && !out.modes.includes('expand')) {
            err(ctx, 'DEF_SCHEMA', f(defaultsField, 'operations'), `expand 算子仅 mode=expand 允许；当前 modes 不含 expand`);
          }
        }
      }
    }
    if (d.deliverable !== undefined) {
      const dv = validateDeliverableDefaults(ctx, d.deliverable, f(defaultsField, 'deliverable'));
      if (dv !== undefined) defaultsOut.deliverable = dv;
    }
    if (d.sources !== undefined) {
      const s = validateSources(ctx, d.sources, f(defaultsField, 'sources'));
      if (s !== undefined) defaultsOut.sources = s;
    }
    if (d.acceptance !== undefined) {
      const a = validateAcceptanceDefaults(ctx, d.acceptance, f(defaultsField, 'acceptance'));
      if (a !== undefined) defaultsOut.acceptance = a;
    }
    if (d.audience !== undefined) defaultsOut.audience = vString(ctx, d.audience, f(defaultsField, 'audience'), { min: 0, max: 200 });
    if (d.language !== undefined) defaultsOut.language = vString(ctx, d.language, f(defaultsField, 'language'), { min: 1, max: 64, pattern: /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/, patternMessage: 'language 应为 BCP47 风格（如 zh-CN）' });
    if (d.depth !== undefined) defaultsOut.depth = vEnum(ctx, d.depth, f(defaultsField, 'depth'), DEPTHS, { label: '默认深度' });
    if (d.granularity !== undefined) defaultsOut.granularity = vEnum(ctx, d.granularity, f(defaultsField, 'granularity'), GRANULARITIES, { label: '默认细度' });
    if (d.authority !== undefined) {
      const a = validateAuthority(ctx, d.authority, f(defaultsField, 'authority'));
      if (a !== undefined) defaultsOut.authority = a;
    }
    if (d.budget !== undefined) {
      const b = validateBudget(ctx, d.budget, f(defaultsField, 'budget'));
      if (b !== undefined) defaultsOut.budget = b;
    }
    if (d.directories !== undefined) {
      const dir = validateDirectories(ctx, d.directories, f(defaultsField, 'directories'));
      if (dir !== undefined) defaultsOut.directories = dir;
    }
    copyExtras(d, defaultsOut);
    out.defaults = defaultsOut;
  }

  // cross-field: modes / default mode / formats / default format
  if (defaultsOut.mode !== undefined && out.modes !== undefined && !out.modes.includes(defaultsOut.mode)) {
    err(ctx, 'DEF_SCHEMA', f(defaultsField, 'mode'), `默认 mode=${defaultsOut.mode} 不在预设允许的 modes 内（${out.modes.join(', ')}）`);
  }
  if (defaultsOut.deliverable?.format !== undefined && out.formats !== undefined && !out.formats.includes(defaultsOut.deliverable.format)) {
    err(ctx, 'DEF_SCHEMA', f(f(defaultsField, 'deliverable'), 'format'), `默认 format=${defaultsOut.deliverable.format} 不在预设允许的 formats 内（${out.formats.join(', ')}）`);
  }
  if (defaultsOut.deliverable?.format !== undefined && out.formats === undefined) {
    // default formats = all 5; format is in the output set by schema
  }
  if (defaultsOut.deliverable?.structureSource === 'slide-outline' && d) {
    if (defaultsOut.deliverable.structure === undefined) {
      err(ctx, 'DEF_SCHEMA', f(f(defaultsField, 'deliverable'), 'structure'), 'structureSource: slide-outline 时必须声明 defaults.deliverable.structure: []');
    }
  }

  // parameters
  if (raw.parameters !== undefined) {
    const p = validateParameters(ctx, raw.parameters, 'parameters', defaultsOut);
    if (p !== undefined) out.parameters = p;
  }

  // prompt archive (open-book; MF-5)
  validatePromptArchive(ctx, raw, out);

  // built-in preset contract completeness (preset matrix, §8.6)
  const builtin = ctxIn.builtin ?? (typeof raw.id === 'string' && BUILTIN_PRESET_IDS.includes(raw.id));
  if (builtin) {
    const isCustomTemplate = raw.id === 'custom-template';
    const req = {
      modes: out.modes,
      template: out.template,
      rubric: out.rubric,
      rubricOverrides: out.rubricOverrides,
      externalLinks: out.externalLinks,
    };
    for (const [k, v] of Object.entries(req)) {
      if (v === undefined) err(ctx, 'DEF_SCHEMA', k, `内置预设 ${raw.id} 必须声明 ${k}`);
    }
    if (d === undefined) err(ctx, 'DEF_SCHEMA', 'defaults', `内置预设 ${raw.id} 必须声明 defaults`);
    const mustDefaults = ['depth', 'granularity', 'deliverable', 'sources'];
    for (const k of mustDefaults) {
      if (defaultsOut[k] === undefined) err(ctx, 'DEF_SCHEMA', f(defaultsField, k), `内置预设 ${raw.id} 的 defaults 必须声明 ${k}`);
    }
    if (defaultsOut.deliverable?.format === undefined) err(ctx, 'DEF_SCHEMA', f(f(defaultsField, 'deliverable'), 'format'), `内置预设 ${raw.id} 必须声明默认 format`);
    if (!isCustomTemplate) {
      for (const k of ['mode', 'operations', 'acceptance']) {
        if (defaultsOut[k] === undefined) err(ctx, 'DEF_SCHEMA', f(defaultsField, k), `内置预设 ${raw.id} 的 defaults 必须声明 ${k}`);
      }
      if (defaultsOut.deliverable?.structure === undefined) {
        err(ctx, 'DEF_SCHEMA', f(f(defaultsField, 'deliverable'), 'structure'), `内置预设 ${raw.id} 的 defaults.deliverable 必须声明 structure`);
      }
    } else {
      if (defaultsOut.mode !== undefined) err(ctx, 'DEF_SCHEMA', f(defaultsField, 'mode'), 'custom-template 不得有默认 mode（须由 flag/NL/权威回答给出）');
      if (defaultsOut.operations !== undefined) err(ctx, 'DEF_SCHEMA', f(defaultsField, 'operations'), 'custom-template 不得有默认 operations（须由 flag/NL/权威回答给出）');
      if (defaultsOut.deliverable?.structure !== undefined) err(ctx, 'DEF_SCHEMA', f(f(defaultsField, 'deliverable'), 'structure'), 'custom-template 不得有默认 structure（须由 --structure 给出）');
      if (defaultsOut.acceptance !== undefined) err(ctx, 'DEF_SCHEMA', f(defaultsField, 'acceptance'), 'custom-template 不得有默认 acceptance（须由 --accept 给出）');
    }
    for (const key of ['depth', 'granularity']) {
      if (out.parameters?.[key] === undefined) err(ctx, 'DEF_SCHEMA', f('parameters', key), `内置预设 ${raw.id} 必须声明 parameters.${key}（所有内置预设支持 --set ${key}）`);
    }
    if (raw.id === 'custom-template') {
      // §8.6: custom-template defaults citationPolicy references, and --set can change it to none.
      const cp = out.parameters?.citationPolicy;
      if (!cp || cp.type !== 'enum' || !['references', 'none'].every((v) => (cp.values ?? []).includes(v))) {
        err(ctx, 'DEF_SCHEMA', 'parameters.citationPolicy', 'custom-template 必须声明 parameters.citationPolicy（type: enum，values 同时允许 references 与 none，可 --set 改为 none）');
      }
    }
  }

  const ok = diagnostics.slice(before).every((d2) => d2.severity !== 'error');
  return { ok, value: out, diagnostics };
}

export { err };
