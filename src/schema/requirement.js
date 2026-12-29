// Strict validator / normalizer for the effective requirement document
// (`requirements/<req-id>.json`, kind `materials-workflow/requirement`,
// schemaVersion 2). Spec §3.2.1–§3.2.4, §4.1, §4.5, §5.3.
//
// Two entry points:
//   validateRequirement(raw, opts)  -> {ok, value, diagnostics}  (never throws)
//   normalizeRequirement(raw, opts) -> normalized value          (throws MaterialsError)
//
// Unknown non-`x-` fields are errors on write (default) and ignored on read
// (`mode:'read'`), per §3 top-level rule: engine-written state/evidence is
// forward-compatible on read and strict on write. `x-*` keys are preserved.
//
// Provenance (§3.2.2): every present tracked content field must carry a
// source. Critical fields may only come from flag/preset/user_answer/nl;
// `nl` and `user_answer` entries must carry a non-empty `evidence.quote`.

import { DEFAULT_BUDGET } from '../constants.js';
import { MaterialsError } from '../errors.js';
import { isIsoUtc } from '../time.js';
import {
  isPlainObject,
  isXKey,
  copyExtras,
  relPathProblem,
} from './common.js';
import {
  MODES,
  FORMATS,
  DEPTHS,
  GRANULARITIES,
  CITATION_POLICIES,
  AUTHORITY_RULES,
} from './constants.js';
import {
  CRITICAL_FIELDS,
  CRITICAL_PROVENANCE_SOURCES,
  PROVENANCE_SOURCES,
  TRACKED_FIELDS,
  FIELD_META,
  TITLE_MAX,
  AUDIENCE_MAX,
  STRUCTURE_ITEM_MAX,
  ACCEPTANCE_ITEM_MAX,
  ASSUMPTION_ID_PATTERN,
  SHA256_PATTERN,
  LANGUAGE_PATTERN,
  TEMPLATE_NAME_PATTERN,
  PARAMETER_NAME_PATTERN,
  DEFAULT_AUDIENCE,
  DEFAULT_LANGUAGE,
  DEFAULT_DEPTH,
  DEFAULT_GRANULARITY,
  DELIVERABLE_EXTENSIONS,
  normalizeDir,
  sourceDirProblem,
  directoryConflicts,
  checkOperations,
  normalizeOperationList,
  validateParamValue,
  isOperatorId,
  cloneJson,
  resolveSetKey,
  allowedModesFor,
  allowedFormatsFor,
} from '../requirement/fields.js';

export const REQUIREMENT_KIND = 'materials-workflow/requirement';
export const REQUIREMENT_SCHEMA_VERSION = 2;

export const REQUIREMENT_TOP_FIELDS = Object.freeze([
  'schemaVersion',
  'kind',
  'id',
  'title',
  'workflow',
  'preset',
  'mode',
  'operations',
  'sources',
  'deliverable',
  'acceptance',
  'audience',
  'language',
  'depth',
  'granularity',
  'parameters',
  'authority',
  'directories',
  'budget',
  'template',
  'rules',
  'provenance',
  'assumptions',
  'createdAt',
  'updatedAt',
  'revision',
  // Optional prompt archive provenance (open-book Q-01 / MF-5). Not part of
  // the §3.2.1 core table; accepted and validated when present.
  'promptSha256',
  'promptParameterizedSha256',
  'promptSource',
  'promptVersion',
  'promptParameterization',
]);

const PROMPT_FIELDS = Object.freeze([
  'promptSha256',
  'promptParameterizedSha256',
  'promptSource',
  'promptVersion',
  'promptParameterization',
]);

const DELIVERABLE_FIELDS = Object.freeze([
  'format',
  'file',
  'structure',
  'structureSource',
  'minChars',
  'minBytes',
  'citationPolicy',
]);
const SOURCE_FIELDS = Object.freeze(['dirs', 'include', 'exclude']);
const DIRECTORY_KEYS = Object.freeze(['work', 'deliverables', 'evidence']);
const BUDGET_FIELDS = Object.freeze(['maxWallMs', 'maxSubagents', 'longRunning']);
const PROVENANCE_ENTRY_FIELDS = Object.freeze(['source', 'detail', 'evidence']);
const PROVENANCE_EVIDENCE_FIELDS = Object.freeze(['quote', 'utterance', 'utteranceSha256']);

const ERROR_CODES = Object.freeze([
  'INVALID_ARGUMENT',
  'INVALID_PROVENANCE',
  'DIRECTORY_CONFLICT',
  'DUP_OPERATION',
  'MODE_NOT_ALLOWED',
  'OPERATION_NOT_ALLOWED',
  'CONFLICTING_FIELDS',
]);

function makeCtx(diagnostics) {
  return {
    diagnostics,
    add(code, field, message, extra = {}) {
      diagnostics.push({ severity: 'error', code, field, message, ...extra });
    },
  };
}

function isTrackedPath(fieldPath) {
  if (TRACKED_FIELDS.includes(fieldPath)) return true;
  if (typeof fieldPath === 'string' && fieldPath.startsWith('parameters.')) {
    const key = fieldPath.slice('parameters.'.length);
    return PARAMETER_NAME_PATTERN.test(key);
  }
  return false;
}

export function isRequirementFieldPath(fieldPath) {
  return isTrackedPath(fieldPath);
}

/* -------------------------------------------------------------------------- */
/* Small value validators                                                     */
/* -------------------------------------------------------------------------- */

function vString(ctx, value, field, { required = false, min = 1, max = Infinity, label = '字符串', pattern, patternMessage } = {}) {
  if (value === undefined) {
    if (required) ctx.add('INVALID_ARGUMENT', field, `缺少必填字段 ${field}（${label}）`);
    return undefined;
  }
  if (typeof value !== 'string') {
    ctx.add('INVALID_ARGUMENT', field, `字段 ${field} 应为${label}，实际为 ${Array.isArray(value) ? '数组' : typeof value}`);
    return undefined;
  }
  if (value.length < min || value.length > max) {
    ctx.add('INVALID_ARGUMENT', field, `字段 ${field} 长度应为 ${min}..${max === Infinity ? '∞' : max}，实际 ${value.length}`);
    return undefined;
  }
  if (pattern && !pattern.test(value)) {
    ctx.add('INVALID_ARGUMENT', field, patternMessage ?? `字段 ${field} 格式非法：${JSON.stringify(value)}`);
    return undefined;
  }
  return value;
}

function vEnum(ctx, value, field, values, { required = false, label = '枚举值' } = {}) {
  if (value === undefined) {
    if (required) ctx.add('INVALID_ARGUMENT', field, `缺少必填字段 ${field}（${label}，允许：${values.join(' | ')}）`);
    return undefined;
  }
  if (typeof value !== 'string' || !values.includes(value)) {
    ctx.add('INVALID_ARGUMENT', field, `字段 ${field} 取值非法：${JSON.stringify(value)}（允许：${values.join(' | ')}）`);
    return undefined;
  }
  return value;
}

function vInt(ctx, value, field, { required = false, min = -Infinity, max = Infinity, label = '整数' } = {}) {
  if (value === undefined) {
    if (required) ctx.add('INVALID_ARGUMENT', field, `缺少必填字段 ${field}（${label}）`);
    return undefined;
  }
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    ctx.add('INVALID_ARGUMENT', field, `字段 ${field} 应为${label}，实际为 ${JSON.stringify(value)}`);
    return undefined;
  }
  if (value < min || value > max) {
    ctx.add('INVALID_ARGUMENT', field, `字段 ${field} 超出范围 [${min}, ${max}]：${value}`);
    return undefined;
  }
  return value;
}

function vStringArray(ctx, value, field, { required = false, minItems = 0, itemMin = 1, itemMax = Infinity, unique = false, label = '字符串数组' } = {}) {
  if (value === undefined) {
    if (required) ctx.add('INVALID_ARGUMENT', field, `缺少必填字段 ${field}（${label}）`);
    return undefined;
  }
  if (!Array.isArray(value)) {
    ctx.add('INVALID_ARGUMENT', field, `字段 ${field} 应为${label}，实际为 ${typeof value}`);
    return undefined;
  }
  if (value.length < minItems) {
    ctx.add('INVALID_ARGUMENT', field, `字段 ${field} 至少需要 ${minItems} 项，实际 ${value.length}`);
    return undefined;
  }
  const out = [];
  const seen = new Set();
  let ok = true;
  value.forEach((item, i) => {
    if (typeof item !== 'string') {
      ctx.add('INVALID_ARGUMENT', `${field}[${i}]`, `字段 ${field}[${i}] 应为字符串，实际为 ${typeof item}`);
      ok = false;
      return;
    }
    if (item.length < itemMin || item.length > itemMax) {
      ctx.add('INVALID_ARGUMENT', `${field}[${i}]`, `字段 ${field}[${i}] 长度应为 ${itemMin}..${itemMax === Infinity ? '∞' : itemMax}，实际 ${item.length}`);
      ok = false;
      return;
    }
    if (unique && seen.has(item)) {
      ctx.add('INVALID_ARGUMENT', `${field}[${i}]`, `字段 ${field}[${i}] 重复：${JSON.stringify(item)}`);
      ok = false;
      return;
    }
    seen.add(item);
    out.push(item);
  });
  return ok ? out : undefined;
}

function isJsonValue(value, depth = 0) {
  if (depth > 16) return false;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every((v) => isJsonValue(v, depth + 1));
  if (isPlainObject(value)) return Object.values(value).every((v) => isJsonValue(v, depth + 1));
  return false;
}

/* -------------------------------------------------------------------------- */
/* Deliverable file rules (§3.2.1)                                            */
/* -------------------------------------------------------------------------- */

/** Default single-segment deliverable filename for a format. */
export function defaultDeliverableFile(format) {
  const ext = DELIVERABLE_EXTENSIONS[format];
  return ext ? `deliverable.${ext}` : 'deliverable.bin';
}

/**
 * Validate `deliverable.file`: single path segment, no `/`, `\`, `..`,
 * control characters, not starting with `.`, and a matching format extension.
 * @returns {string|null} problem message or null when valid.
 */
export function deliverableFileProblem(file, format) {
  if (typeof file !== 'string' || file.length === 0) return '必须是 1..120 字符的字符串';
  if (file.length > 120) return '长度不得超过 120 字符';
  if (/[\u0000-\u001f\u007f]/.test(file)) return '不得含控制字符';
  if (file.includes('/') || file.includes('\\')) return '必须是单段文件名（不含 / 或 \\）';
  if (file.includes('..')) return '不得含 ..';
  if (file.startsWith('.')) return '不得以 . 开头';
  if (file.trim() !== file || file.trim() === '') return '不得含首尾空白或为空';
  const ext = DELIVERABLE_EXTENSIONS[format];
  if (ext && !file.endsWith(`.${ext}`)) return `必须匹配输出格式 ${format} 的后缀 .${ext}`;
  return null;
}

/* -------------------------------------------------------------------------- */
/* Provenance entry validation                                                */
/* -------------------------------------------------------------------------- */

/**
 * Validate a single provenance entry against §3.2.2.
 * @returns {{ok:boolean, value?:object, message?:string}}
 */
export function validateProvenanceEntry(entry) {
  if (!isPlainObject(entry)) return { ok: false, message: 'provenance 条目必须是对象' };
  for (const key of Object.keys(entry)) {
    if (!PROVENANCE_ENTRY_FIELDS.includes(key)) return { ok: false, message: `provenance 条目含未知字段 ${key}（允许：${PROVENANCE_ENTRY_FIELDS.join(', ')}）` };
  }
  if (typeof entry.source !== 'string' || !PROVENANCE_SOURCES.includes(entry.source)) {
    return { ok: false, message: `provenance.source 非法：${JSON.stringify(entry.source)}（允许：${PROVENANCE_SOURCES.join(' | ')}）` };
  }
  if (entry.detail !== undefined && typeof entry.detail !== 'string') return { ok: false, message: 'provenance.detail 应为字符串' };
  if (entry.detail !== undefined && entry.detail.length > 300) return { ok: false, message: 'provenance.detail 不得超过 300 字符' };
  const out = { source: entry.source };
  if (entry.detail !== undefined) out.detail = entry.detail;
  if (entry.evidence !== undefined) {
    if (!isPlainObject(entry.evidence)) return { ok: false, message: 'provenance.evidence 应为对象' };
    for (const key of Object.keys(entry.evidence)) {
      if (!PROVENANCE_EVIDENCE_FIELDS.includes(key)) {
        return { ok: false, message: `provenance.evidence 含未知字段 ${key}（允许：${PROVENANCE_EVIDENCE_FIELDS.join(', ')}）` };
      }
    }
    const ev = {};
    if (entry.evidence.quote !== undefined) {
      if (typeof entry.evidence.quote !== 'string' || entry.evidence.quote.length === 0) {
        return { ok: false, message: 'provenance.evidence.quote 必须是非空字符串' };
      }
      ev.quote = entry.evidence.quote;
    }
    if (entry.evidence.utterance !== undefined) {
      if (typeof entry.evidence.utterance !== 'string') return { ok: false, message: 'provenance.evidence.utterance 应为字符串' };
      ev.utterance = entry.evidence.utterance;
    }
    if (entry.evidence.utteranceSha256 !== undefined) {
      if (typeof entry.evidence.utteranceSha256 !== 'string' || !SHA256_PATTERN.test(entry.evidence.utteranceSha256)) {
        return { ok: false, message: 'provenance.evidence.utteranceSha256 应为 64 位十六进制 sha256' };
      }
      ev.utteranceSha256 = entry.evidence.utteranceSha256;
    }
    out.evidence = ev;
  }
  if ((entry.source === 'nl' || entry.source === 'user_answer') && !(out.evidence && out.evidence.quote)) {
    return { ok: false, message: `source=${entry.source} 的 provenance 必须带非空 evidence.quote（L1 引文证据）` };
  }
  return { ok: true, value: out };
}

/* -------------------------------------------------------------------------- */
/* Authority / budget / rules validators                                     */
/* -------------------------------------------------------------------------- */

function normalizeAuthority(ctx, raw, field = 'authority') {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) {
    ctx.add('INVALID_ARGUMENT', field, 'authority 应为对象');
    return undefined;
  }
  for (const key of Object.keys(raw)) {
    if (!['order', 'rule', 'sources'].includes(key)) {
      ctx.add('INVALID_ARGUMENT', `${field}.${key}`, `authority 含未知字段 ${key}（允许：order, rule, sources）`);
    }
  }
  const hasOrder = raw.order !== undefined;
  const hasRule = raw.rule !== undefined;
  const hasSources = raw.sources !== undefined;
  if (hasSources && (hasOrder || hasRule)) {
    ctx.add('INVALID_ARGUMENT', field, 'authority 不能同时声明 sources 与 order/rule（二选一）');
    return undefined;
  }
  const out = {};
  if (hasOrder) {
    if (raw.order === 'manifest') {
      out.order = 'manifest';
    } else if (Array.isArray(raw.order)) {
      const arr = vStringArray(ctx, raw.order, `${field}.order`, {
        required: true,
        minItems: 1,
        unique: true,
        label: '权威顺序数组（"manifest" 或 S### 列表）',
      });
      if (arr) {
        const bad = arr.filter((x) => x !== 'manifest' && !/^S\d{3,}$/.test(x));
        if (bad.length > 0) ctx.add('INVALID_ARGUMENT', `${field}.order`, `authority.order 每项必须是 "manifest" 或来源 id（如 S001），非法项：${bad.join(', ')}`);
        else out.order = arr;
      }
    } else {
      ctx.add('INVALID_ARGUMENT', `${field}.order`, 'authority.order 应为 "manifest" 或 S### 列表');
    }
  }
  if (hasRule) {
    const rule = vEnum(ctx, raw.rule, `${field}.rule`, AUTHORITY_RULES, { label: '权威规则' });
    if (rule !== undefined) out.rule = rule;
  }
  if (hasSources) {
    if (!Array.isArray(raw.sources) || raw.sources.length === 0) {
      ctx.add('INVALID_ARGUMENT', `${field}.sources`, 'authority.sources 应为非空数组');
    } else {
      const list = [];
      raw.sources.forEach((item, i) => {
        const itemField = `${field}.sources[${i}]`;
        if (!isPlainObject(item)) {
          ctx.add('INVALID_ARGUMENT', itemField, 'authority.sources 每项应为 {id, tier} 对象');
          return;
        }
        for (const key of Object.keys(item)) {
          if (!['id', 'tier'].includes(key)) ctx.add('INVALID_ARGUMENT', `${itemField}.${key}`, `authority.sources 项含未知字段 ${key}（允许：id, tier）`);
        }
        const id = vString(ctx, item.id, `${itemField}.id`, { required: true, max: 64, label: '来源 id' });
        let tier;
        if (typeof item.tier === 'number') tier = vInt(ctx, item.tier, `${itemField}.tier`, { required: true, min: 0, max: 99, label: '整数 tier' });
        else if (typeof item.tier === 'string') tier = vString(ctx, item.tier, `${itemField}.tier`, { required: true, min: 1, max: 32, label: '字符串 tier' });
        else ctx.add('INVALID_ARGUMENT', `${itemField}.tier`, 'authority.sources[].tier 应为整数（0..99）或字符串');
        if (id !== undefined && tier !== undefined) list.push({ id, tier });
      });
      out.sources = list;
    }
  }
  if (!hasOrder && !hasRule && !hasSources) {
    ctx.add('INVALID_ARGUMENT', field, 'authority 至少需要 order、rule 或 sources 之一');
  }
  return out;
}

function normalizeBudget(ctx, raw) {
  const src = raw === undefined ? DEFAULT_BUDGET : raw;
  if (!isPlainObject(src)) {
    ctx.add('INVALID_ARGUMENT', 'budget', 'budget 应为对象');
    return undefined;
  }
  for (const key of Object.keys(src)) {
    if (!BUDGET_FIELDS.includes(key)) ctx.add('INVALID_ARGUMENT', `budget.${key}`, `budget 含未知字段 ${key}（允许：${BUDGET_FIELDS.join(', ')}）`);
  }
  const maxWallMs = vInt(ctx, src.maxWallMs === undefined ? DEFAULT_BUDGET.maxWallMs : src.maxWallMs, 'budget.maxWallMs', { required: true, min: 1, label: '整数（毫秒）' });
  const maxSubagents = vInt(ctx, src.maxSubagents === undefined ? DEFAULT_BUDGET.maxSubagents : src.maxSubagents, 'budget.maxSubagents', { required: true, min: 4, max: 8, label: '整数（4..8）' });
  let longRunning = src.longRunning === undefined ? DEFAULT_BUDGET.longRunning : src.longRunning;
  if (typeof longRunning !== 'boolean') {
    ctx.add('INVALID_ARGUMENT', 'budget.longRunning', 'budget.longRunning 应为布尔值');
    longRunning = undefined;
  }
  return { maxWallMs, maxSubagents, longRunning };
}

function normalizeRules(ctx, raw) {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) {
    ctx.add('INVALID_ARGUMENT', 'rules', 'rules 应为对象');
    return undefined;
  }
  for (const key of Object.keys(raw)) {
    if (!['forbiddenPatterns', 'internalMarkerPatterns'].includes(key)) {
      ctx.add('INVALID_ARGUMENT', `rules.${key}`, `rules 含未知字段 ${key}（允许：forbiddenPatterns, internalMarkerPatterns）`);
    }
  }
  const out = {};
  for (const key of ['forbiddenPatterns', 'internalMarkerPatterns']) {
    if (raw[key] === undefined) continue;
    const arr = vStringArray(ctx, raw[key], `rules.${key}`, { required: true, minItems: 1, itemMin: 1, itemMax: 500, label: '模式数组' });
    if (arr) out[key] = arr;
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Content normalization                                                      */
/* -------------------------------------------------------------------------- */

function normalizeContent(raw, ctx, opts) {
  const autoProv = {};
  const content = {};
  const present = new Set();

  content.schemaVersion = REQUIREMENT_SCHEMA_VERSION;
  content.kind = REQUIREMENT_KIND;

  const id = vString(ctx, raw.id, 'id', {
    required: true,
    min: 3,
    max: 48,
    label: '运行 id',
    pattern: /^[a-z0-9][a-z0-9-]{2,47}$/,
    patternMessage: `字段 id 非法：${JSON.stringify(raw.id)}（须匹配 ^[a-z0-9][a-z0-9-]{2,47}$）`,
  });
  if (id !== undefined) content.id = id;
  present.add('id');

  const titleMax = TITLE_MAX;
  const title = vString(ctx, raw.title, 'title', { required: true, min: 1, max: titleMax, label: '标题（1..120 字符）' });
  if (title !== undefined) content.title = title;
  present.add('title');

  const workflow = vString(ctx, raw.workflow, 'workflow', {
    required: true,
    max: 48,
    label: '工作流 id',
    pattern: /^[a-z][a-z0-9-]{1,47}$/,
    patternMessage: 'workflow 必须为合法 workflow id（^[a-z][a-z0-9-]{1,47}$）',
  });
  if (workflow !== undefined) content.workflow = workflow;
  const preset = vString(ctx, raw.preset, 'preset', {
    required: true,
    max: 48,
    label: '预设 id',
    pattern: /^[a-z][a-z0-9-]{1,47}$/,
    patternMessage: 'preset 必须为合法 preset id（^[a-z][a-z0-9-]{1,47}$）',
  });
  if (preset !== undefined) content.preset = preset;

  // mode
  const mode = vEnum(ctx, raw.mode, 'mode', MODES, { required: true, label: '模式' });
  if (mode !== undefined) {
    if (opts.presetDef) {
      const allowed = allowedModesFor(opts.presetDef, opts.workflowDef);
      if (!allowed.includes(mode)) {
        ctx.add('MODE_NOT_ALLOWED', 'mode', `模式 ${mode} 不被预设 ${opts.presetDef.id}${opts.workflowDef ? `/流程 ${opts.workflowDef.id}` : ''}允许（允许：${allowed.join(' | ')}）`);
      } else {
        content.mode = mode;
      }
    } else {
      content.mode = mode;
    }
  }
  present.add('mode');

  // operations
  if (raw.operations === undefined) {
    ctx.add('INVALID_ARGUMENT', 'operations', `缺少必填字段 operations（七算子非空子集：${'understand, organize, induce, refine, expand, digest, explain'}）`);
  } else if (!Array.isArray(raw.operations) || raw.operations.length === 0) {
    ctx.add('INVALID_ARGUMENT', 'operations', 'operations 必须是非空数组（七算子非空子集）');
  } else {
    const seen = new Set();
    let ok = true;
    for (const op of raw.operations) {
      if (typeof op !== 'string' || !isOperatorId(op)) {
        ctx.add('INVALID_ARGUMENT', 'operations', `未知算子：${JSON.stringify(op)}（固定七算子：understand, organize, induce, refine, expand, digest, explain）`);
        ok = false;
        continue;
      }
      if (seen.has(op)) {
        ctx.add('DUP_OPERATION', 'operations', `算子重复：${op}`);
        ok = false;
        continue;
      }
      seen.add(op);
    }
    if (ok) {
      const errs = checkOperations(mode, raw.operations, { workflowDef: opts.workflowDef });
      for (const e of errs) {
        const code = e.code === 'OPERATION_NOT_ALLOWED' ? 'OPERATION_NOT_ALLOWED' : e.code === 'DUP_OPERATION' ? 'DUP_OPERATION' : 'INVALID_ARGUMENT';
        ctx.add(code, 'operations', e.message, e.operator ? { operator: e.operator } : {});
      }
      if (errs.length === 0) {
        content.operations = normalizeOperationList(raw.operations, { workflowDef: opts.workflowDef });
      }
    }
  }
  present.add('operations');

  // sources
  if (raw.sources === undefined) {
    ctx.add('INVALID_ARGUMENT', 'sources', '缺少必填字段 sources（至少含非空 dirs）');
  } else if (!isPlainObject(raw.sources)) {
    ctx.add('INVALID_ARGUMENT', 'sources', 'sources 应为对象 {dirs, include?, exclude?}');
  } else {
    for (const key of Object.keys(raw.sources)) {
      if (!SOURCE_FIELDS.includes(key)) ctx.add('INVALID_ARGUMENT', `sources.${key}`, `sources 含未知字段 ${key}（允许：${SOURCE_FIELDS.join(', ')}）`);
    }
    const out = {};
    if (raw.sources.dirs === undefined) {
      ctx.add('INVALID_ARGUMENT', 'sources.dirs', 'sources.dirs 为必填（非空相对目录数组）');
    } else if (!Array.isArray(raw.sources.dirs) || raw.sources.dirs.length === 0) {
      ctx.add('INVALID_ARGUMENT', 'sources.dirs', 'sources.dirs 必须是非空数组');
    } else {
      const dirs = [];
      let ok = true;
      raw.sources.dirs.forEach((item, i) => {
        const f = `sources.dirs[${i}]`;
        if (typeof item !== 'string') {
          ctx.add('INVALID_ARGUMENT', f, `sources.dirs[${i}] 应为目录字符串`);
          ok = false;
          return;
        }
        const normalized = normalizeDir(item);
        const problem = sourceDirProblem(normalized);
        if (problem) {
          ctx.add('INVALID_ARGUMENT', f, `sources.dirs[${i}]：${problem}（${JSON.stringify(item)}）`);
          ok = false;
          return;
        }
        if (!dirs.includes(normalized)) dirs.push(normalized);
      });
      if (ok) out.dirs = dirs;
    }
    for (const key of ['include', 'exclude']) {
      if (raw.sources[key] === undefined) continue;
      const arr = vStringArray(ctx, raw.sources[key], `sources.${key}`, { required: true, minItems: 1, itemMin: 1, itemMax: 300, label: 'glob 模式数组' });
      if (arr) out[key] = arr;
    }
    content.sources = out;
  }
  present.add('sources.dirs');

  // deliverable
  if (raw.deliverable === undefined) {
    ctx.add('INVALID_ARGUMENT', 'deliverable', '缺少必填字段 deliverable（format 与 structure 必填）');
  } else if (!isPlainObject(raw.deliverable)) {
    ctx.add('INVALID_ARGUMENT', 'deliverable', 'deliverable 应为对象');
  } else {
    for (const key of Object.keys(raw.deliverable)) {
      if (!DELIVERABLE_FIELDS.includes(key)) ctx.add('INVALID_ARGUMENT', `deliverable.${key}`, `deliverable 含未知字段 ${key}（允许：${DELIVERABLE_FIELDS.join(', ')}）`);
    }
    const out = {};
    const format = vEnum(ctx, raw.deliverable.format, 'deliverable.format', FORMATS, { required: true, label: '输出格式' });
    if (format !== undefined) {
      if (opts.presetDef) {
        const allowed = allowedFormatsFor(opts.presetDef);
        if (!allowed.includes(format)) {
          ctx.add('INVALID_ARGUMENT', 'deliverable.format', `输出格式 ${format} 不被预设 ${opts.presetDef.id} 允许（允许：${allowed.join(' | ')}）`);
        } else {
          out.format = format;
        }
      } else {
        out.format = format;
      }
    }
    // file
    if (raw.deliverable.file === undefined) {
      if (format !== undefined) {
        out.file = defaultDeliverableFile(format);
        autoProv['deliverable.file'] = { source: 'default', detail: '默认文件名 deliverable.<ext>' };
      }
    } else {
      const file = vString(ctx, raw.deliverable.file, 'deliverable.file', { required: true, min: 1, max: 120, label: '单段交付文件名' });
      if (file !== undefined) {
        if (format !== undefined) {
          const problem = deliverableFileProblem(file, format);
          if (problem) ctx.add('INVALID_ARGUMENT', 'deliverable.file', `deliverable.file：${problem}（${JSON.stringify(file)}）`);
          else out.file = file;
        } else {
          const problem = deliverableFileProblem(file, undefined);
          if (problem) ctx.add('INVALID_ARGUMENT', 'deliverable.file', `deliverable.file：${problem}（${JSON.stringify(file)}）`);
          else out.file = file;
        }
      }
    }
    // structureSource first (validates structure emptiness)
    let structureSource;
    if (raw.deliverable.structureSource === undefined) {
      structureSource = 'explicit';
      if (raw.deliverable.structure !== undefined) {
        autoProv['deliverable.structureSource'] = { source: 'default', detail: '默认 structureSource=explicit' };
      }
    } else {
      structureSource = vEnum(ctx, raw.deliverable.structureSource, 'deliverable.structureSource', ['explicit', 'slide-outline'], { required: true, label: '结构来源' });
    }
    if (structureSource !== undefined) {
      const slideAllowed = preset === 'ppt2book' || workflow === 'faithful-reconstruct';
      if (structureSource === 'slide-outline' && !slideAllowed) {
        ctx.add('INVALID_ARGUMENT', 'deliverable.structureSource', 'structureSource=slide-outline 仅 faithful-reconstruct 流程 / ppt2book 预设允许');
      } else {
        out.structureSource = structureSource;
      }
    }
    // structure
    if (raw.deliverable.structure === undefined) {
      ctx.add('INVALID_ARGUMENT', 'deliverable.structure', '缺少必填字段 deliverable.structure（结构条目数组；为空仅当 structureSource=slide-outline）');
    } else {
      const arr = vStringArray(ctx, raw.deliverable.structure, 'deliverable.structure', {
        required: true,
        minItems: 0,
        itemMin: 1,
        itemMax: STRUCTURE_ITEM_MAX,
        label: '结构条目数组（每项 1..80 字符）',
      });
      if (arr !== undefined) {
        if (arr.length === 0 && out.structureSource !== 'slide-outline') {
          ctx.add('INVALID_ARGUMENT', 'deliverable.structure', '结构为空数组时仅允许 structureSource=slide-outline（否则结构条目须非空）');
        } else if (arr.length > 0 && out.structureSource === 'slide-outline') {
          ctx.add('INVALID_ARGUMENT', 'deliverable.structure', 'structureSource=slide-outline 时 structure 必须为空数组（由幻灯片大纲自动生成）');
        } else {
          out.structure = arr;
        }
      }
    }
    for (const key of ['minChars', 'minBytes']) {
      if (raw.deliverable[key] === undefined) continue;
      const n = vInt(ctx, raw.deliverable[key], `deliverable.${key}`, { required: true, min: 1, label: '整数 ≥1' });
      if (n !== undefined) out[key] = n;
    }
    if (raw.deliverable.citationPolicy !== undefined) {
      const cp = vEnum(ctx, raw.deliverable.citationPolicy, 'deliverable.citationPolicy', CITATION_POLICIES, { required: true, label: '引用策略' });
      if (cp !== undefined) out.citationPolicy = cp;
    }
    content.deliverable = out;
  }
  present.add('deliverable.format');
  present.add('deliverable.file');
  present.add('deliverable.structure');
  present.add('deliverable.structureSource');
  if (content.deliverable && content.deliverable.minChars !== undefined) present.add('deliverable.minChars');
  if (content.deliverable && content.deliverable.minBytes !== undefined) present.add('deliverable.minBytes');
  if (content.deliverable && content.deliverable.citationPolicy !== undefined) present.add('deliverable.citationPolicy');

  // acceptance
  if (raw.acceptance === undefined) {
    ctx.add('INVALID_ARGUMENT', 'acceptance', '缺少必填字段 acceptance（非空验收标准数组）');
  } else if (!Array.isArray(raw.acceptance) || raw.acceptance.length === 0) {
    ctx.add('INVALID_ARGUMENT', 'acceptance', 'acceptance 必须是非空数组（每项 {id:"A1", text, verify?}）');
  } else {
    const out = [];
    let ok = true;
    raw.acceptance.forEach((item, i) => {
      const f = `acceptance[${i}]`;
      const expectedId = `A${i + 1}`;
      if (typeof item === 'string') {
        if (item.length < 1 || item.length > ACCEPTANCE_ITEM_MAX) {
          ctx.add('INVALID_ARGUMENT', f, `验收项长度应为 1..200，实际 ${item.length}`);
          ok = false;
          return;
        }
        out.push({ id: expectedId, text: item, verify: 'deliverable' });
        return;
      }
      if (!isPlainObject(item)) {
        ctx.add('INVALID_ARGUMENT', f, '验收项应为 {id, text, verify?} 对象');
        ok = false;
        return;
      }
      for (const key of Object.keys(item)) {
        if (!['id', 'text', 'verify'].includes(key)) ctx.add('INVALID_ARGUMENT', `${f}.${key}`, `验收项含未知字段 ${key}（允许：id, text, verify）`);
      }
      if (item.id !== undefined && item.id !== expectedId) {
        ctx.add('INVALID_ARGUMENT', `${f}.id`, `验收项 id 必须按顺序为 A1..An：第 ${i + 1} 项应为 ${expectedId}，实际 ${JSON.stringify(item.id)}`);
        ok = false;
      }
      const text = vString(ctx, item.text, `${f}.text`, { required: true, min: 1, max: ACCEPTANCE_ITEM_MAX, label: '验收标准文本（1..200 字符）' });
      const verify = item.verify === undefined ? 'deliverable' : vEnum(ctx, item.verify, `${f}.verify`, ['deliverable', 'rubric'], { required: true, label: '验收验证方式' });
      if (text === undefined || verify === undefined) {
        ok = false;
        return;
      }
      out.push({ id: expectedId, text, verify });
    });
    if (ok) content.acceptance = out;
  }
  present.add('acceptance');

  // audience / language / depth / granularity
  if (raw.audience === undefined) {
    content.audience = DEFAULT_AUDIENCE;
    autoProv.audience = { source: 'default', detail: '默认受众为空（通用读者）' };
  } else {
    const audience = vString(ctx, raw.audience, 'audience', { required: true, min: 0, max: AUDIENCE_MAX, label: '受众字符串' });
    if (audience !== undefined) content.audience = audience;
  }
  present.add('audience');
  if (raw.language === undefined) {
    content.language = DEFAULT_LANGUAGE;
    autoProv.language = { source: 'default', detail: '默认语言 zh-CN' };
  } else {
    const language = vString(ctx, raw.language, 'language', {
      required: true,
      min: 1,
      max: 40,
      label: 'BCP47 风格语言标签',
      pattern: LANGUAGE_PATTERN,
      patternMessage: 'language 必须为 BCP47 风格非空标签（如 zh-CN、en）',
    });
    if (language !== undefined) content.language = language;
  }
  present.add('language');
  if (raw.depth === undefined) {
    content.depth = DEFAULT_DEPTH;
    autoProv.depth = { source: 'default', detail: `默认 depth=${DEFAULT_DEPTH}` };
  } else {
    const depth = vEnum(ctx, raw.depth, 'depth', DEPTHS, { required: true, label: '讲解深度' });
    if (depth !== undefined) content.depth = depth;
  }
  present.add('depth');
  if (raw.granularity === undefined) {
    content.granularity = DEFAULT_GRANULARITY;
    autoProv.granularity = { source: 'default', detail: `默认 granularity=${DEFAULT_GRANULARITY}` };
  } else {
    const granularity = vEnum(ctx, raw.granularity, 'granularity', GRANULARITIES, { required: true, label: '展开细度' });
    if (granularity !== undefined) content.granularity = granularity;
  }
  present.add('granularity');

  // parameters
  if (raw.parameters === undefined) {
    content.parameters = {};
  } else if (!isPlainObject(raw.parameters)) {
    ctx.add('INVALID_ARGUMENT', 'parameters', 'parameters 应为对象');
  } else {
    const out = {};
    const presetDef = opts.presetDef;
    for (const [key, value] of Object.entries(raw.parameters)) {
      if (isXKey(key)) continue;
      const f = `parameters.${key}`;
      if (!PARAMETER_NAME_PATTERN.test(key)) {
        ctx.add('INVALID_ARGUMENT', f, `参数名非法：${JSON.stringify(key)}（需匹配 ^[A-Za-z][A-Za-z0-9_.-]*$）`);
        continue;
      }
      if (['reqId', 'template', 'preset', 'format'].includes(key)) {
        ctx.add('INVALID_ARGUMENT', f, `parameters 不得包含保留键 ${key}`);
        continue;
      }
      if (!isJsonValue(value)) {
        ctx.add('INVALID_ARGUMENT', f, '参数值必须是 JSON 可序列化值');
        continue;
      }
      if (presetDef) {
        const spec = presetDef.parameters?.[key];
        if (!spec) {
          ctx.add('INVALID_ARGUMENT', f, `未知参数 ${key}（预设 ${presetDef.id} 允许：${Object.keys(presetDef.parameters ?? {}).join(', ') || '无'}）`);
          continue;
        }
        const targetField = resolveSetKey(presetDef, key);
        if (targetField.kind === 'param' && targetField.field && targetField.field !== `parameters.${key}`) {
          ctx.add('INVALID_ARGUMENT', f, `参数 ${key} 应映射到需求字段 ${targetField.field}，不得存放在 parameters.${key}`);
          continue;
        }
        const res = validateParamValue(spec, value);
        if (!res.ok) {
          ctx.add('INVALID_ARGUMENT', f, `参数 ${key} 取值非法：${res.message}`);
          continue;
        }
      }
      out[key] = cloneJson(value);
      present.add(f);
    }
    content.parameters = out;
  }
  present.add('parameters');

  // authority
  const authority = normalizeAuthority(ctx, raw.authority, 'authority');
  if (authority !== undefined) {
    content.authority = authority;
    present.add('authority');
  }

  // directories
  {
    const defaults = {
      work: '_dsh',
      deliverables: `deliverables/${id ?? '<req-id>'}`,
      evidence: `evidence/${id ?? '<req-id>'}`,
    };
    let src = raw.directories;
    if (src === undefined) {
      src = {};
      for (const k of DIRECTORY_KEYS) {
        src[k] = defaults[k];
        autoProv[`directories.${k}`] = { source: 'default', detail: `默认目录 ${defaults[k]}` };
      }
    } else if (!isPlainObject(src)) {
      ctx.add('INVALID_ARGUMENT', 'directories', 'directories 应为对象 {work, deliverables, evidence}');
      src = {};
    } else {
      for (const key of Object.keys(src)) {
        if (!DIRECTORY_KEYS.includes(key)) ctx.add('INVALID_ARGUMENT', `directories.${key}`, `directories 含未知字段 ${key}（允许：${DIRECTORY_KEYS.join(', ')}）`);
      }
    }
    const out = {};
    for (const key of DIRECTORY_KEYS) {
      const f = `directories.${key}`;
      if (src[key] === undefined) {
        out[key] = defaults[key];
        autoProv[f] = { source: 'default', detail: `默认目录 ${defaults[key]}` };
        continue;
      }
      if (typeof src[key] !== 'string') {
        ctx.add('INVALID_ARGUMENT', f, `directories.${key} 应为字符串`);
        continue;
      }
      const normalized = normalizeDir(src[key]);
      if (normalized.includes('<req-id>')) {
        ctx.add('INVALID_ARGUMENT', f, `directories.${key} 的 <req-id> 占位符必须在物化时展开，不应残留：${JSON.stringify(src[key])}`);
        continue;
      }
      const problem = relPathProblem(normalized, { label: '目录' });
      if (problem) {
        ctx.add('INVALID_ARGUMENT', f, `directories.${key}：${problem}（${JSON.stringify(src[key])}）`);
        continue;
      }
      out[key] = normalized;
    }
    content.directories = out;
  }
  present.add('directories.work');
  present.add('directories.deliverables');
  present.add('directories.evidence');
  // directory exclusivity (only when sources parsed)
  {
    const dirs = content.directories ?? {};
    if (dirs.work && dirs.deliverables && dirs.evidence) {
      const sourceDirs = content.sources?.dirs ?? [];
      for (const e of directoryConflicts({ directories: dirs, sourceDirs })) {
        ctx.add('DIRECTORY_CONFLICT', 'directories', e.message, { pair: e.pair });
      }
    }
  }

  // budget
  {
    const budget = normalizeBudget(ctx, raw.budget);
    if (budget !== undefined) content.budget = budget;
    if (raw.budget === undefined) autoProv.budget = { source: 'default', detail: '默认预算' };
  }
  present.add('budget');

  // template
  if (raw.template !== undefined) {
    if (!isPlainObject(raw.template)) {
      ctx.add('INVALID_ARGUMENT', 'template', 'template 应为对象 {name, override?}');
    } else {
      for (const key of Object.keys(raw.template)) {
        if (!['name', 'override'].includes(key)) ctx.add('INVALID_ARGUMENT', `template.${key}`, `template 含未知字段 ${key}（允许：name, override）`);
      }
      const out = {};
      const name = vString(ctx, raw.template.name, 'template.name', {
        required: true,
        max: 80,
        label: '模板名',
        pattern: TEMPLATE_NAME_PATTERN,
        patternMessage: 'template.name 必须匹配 ^[A-Za-z0-9][A-Za-z0-9._-]*$',
      });
      if (name !== undefined) out.name = name;
      if (raw.template.override !== undefined) {
        if (raw.template.override !== null && typeof raw.template.override !== 'string') {
          ctx.add('INVALID_ARGUMENT', 'template.override', 'template.override 应为字符串或 null');
        } else {
          out.override = raw.template.override;
        }
      }
      if (out.name !== undefined) {
        content.template = out;
        present.add('template.name');
      }
    }
  }

  // rules
  const rules = normalizeRules(ctx, raw.rules);
  if (rules !== undefined) {
    content.rules = rules;
    present.add('rules');
  }

  // optional prompt archive fields
  for (const key of PROMPT_FIELDS) {
    if (raw[key] === undefined) continue;
    if (key === 'promptSha256' || key === 'promptParameterizedSha256') {
      if (typeof raw[key] !== 'string' || !SHA256_PATTERN.test(raw[key])) {
        ctx.add('INVALID_ARGUMENT', key, `${key} 应为 64 位小写十六进制 sha256`);
      } else {
        content[key] = raw[key];
      }
    } else if (key === 'promptSource') {
      const v = vString(ctx, raw[key], key, { required: true, min: 1, max: 80, label: '提示词来源' });
      if (v !== undefined) content[key] = v;
    } else if (key === 'promptVersion') {
      const v = vInt(ctx, raw[key], key, { required: true, min: 1, label: '正整数' });
      if (v !== undefined) content[key] = v;
    } else {
      if (!isJsonValue(raw[key]) || !isPlainObject(raw[key])) ctx.add('INVALID_ARGUMENT', key, `${key} 应为 JSON 对象`);
      else content[key] = cloneJson(raw[key]);
    }
  }

  // timestamps / revision
  const createdAt = raw.createdAt === undefined ? undefined : vString(ctx, raw.createdAt, 'createdAt', { required: true, label: 'ISO-8601 UTC 时间' });
  if (raw.createdAt !== undefined && createdAt !== undefined && !isIsoUtc(createdAt)) {
    ctx.add('INVALID_ARGUMENT', 'createdAt', `createdAt 必须为 ISO-8601 UTC 时间（如 2026-12-30T01:00:00.000Z）：${JSON.stringify(raw.createdAt)}`);
  }
  const updatedAt = raw.updatedAt === undefined ? undefined : vString(ctx, raw.updatedAt, 'updatedAt', { required: true, label: 'ISO-8601 UTC 时间' });
  if (raw.updatedAt !== undefined && updatedAt !== undefined && !isIsoUtc(updatedAt)) {
    ctx.add('INVALID_ARGUMENT', 'updatedAt', `updatedAt 必须为 ISO-8601 UTC 时间：${JSON.stringify(raw.updatedAt)}`);
  }
  let revision = 1;
  if (raw.revision !== undefined) {
    const r = vInt(ctx, raw.revision, 'revision', { required: true, min: 1, label: '正整数' });
    if (r !== undefined) revision = r;
  }
  if (createdAt === undefined) ctx.add('INVALID_ARGUMENT', 'createdAt', '缺少必填字段 createdAt（ISO-8601 UTC）');
  if (updatedAt === undefined) ctx.add('INVALID_ARGUMENT', 'updatedAt', '缺少必填字段 updatedAt（ISO-8601 UTC）');
  if (createdAt !== undefined) content.createdAt = createdAt;
  if (updatedAt !== undefined) content.updatedAt = updatedAt;
  content.revision = revision;

  // assumptions
  if (raw.assumptions === undefined) {
    content.assumptions = [];
  } else if (!Array.isArray(raw.assumptions)) {
    ctx.add('INVALID_ARGUMENT', 'assumptions', 'assumptions 应为数组 [{id:"H1", text}]');
  } else {
    const out = [];
    let ok = true;
    raw.assumptions.forEach((item, i) => {
      const f = `assumptions[${i}]`;
      const expectedId = `H${i + 1}`;
      if (!isPlainObject(item)) {
        ctx.add('INVALID_ARGUMENT', f, '假设项应为 {id, text} 对象');
        ok = false;
        return;
      }
      for (const key of Object.keys(item)) {
        if (!['id', 'text'].includes(key)) ctx.add('INVALID_ARGUMENT', `${f}.${key}`, `假设项含未知字段 ${key}（允许：id, text）`);
      }
      if (item.id !== undefined && (typeof item.id !== 'string' || !ASSUMPTION_ID_PATTERN.test(item.id) || item.id !== expectedId)) {
        ctx.add('INVALID_ARGUMENT', `${f}.id`, `假设项 id 必须按顺序为 H1..Hn：第 ${i + 1} 项应为 ${expectedId}`);
        ok = false;
      }
      const text = vString(ctx, item.text, `${f}.text`, { required: true, min: 1, max: 500, label: '假设文本（1..500 字符）' });
      if (text === undefined) {
        ok = false;
        return;
      }
      out.push({ id: expectedId, text });
    });
    if (ok) content.assumptions = out;
  }

  return { content, present, autoProv };
}

/* -------------------------------------------------------------------------- */
/* Provenance normalization & coverage                                        */
/* -------------------------------------------------------------------------- */

function requiredProvenancePaths(content, present) {
  const required = [];
  for (const f of TRACKED_FIELDS) {
    if (f === 'id' || f === 'parameters') continue;
    if (f === 'template.name') {
      if (content.template?.name !== undefined) required.push('template.name');
      continue;
    }
    if (present.has(f)) required.push(f);
  }
  for (const key of Object.keys(content.parameters ?? {})) required.push(`parameters.${key}`);
  return [...new Set(required)];
}

function normalizeProvenance(ctx, raw, content, opts) {
  if (!isPlainObject(raw)) {
    ctx.add('INVALID_PROVENANCE', 'provenance', '缺少 provenance（Record<fieldPath, {source, detail?, evidence?}>)');
    return undefined;
  }
  const out = {};
  for (const [fieldPath, entry] of Object.entries(raw)) {
    if (!isTrackedPath(fieldPath)) {
      ctx.add('INVALID_PROVENANCE', `provenance.${fieldPath}`, `provenance 引用了未知字段 ${fieldPath}`);
      continue;
    }
    const res = validateProvenanceEntry(entry);
    if (!res.ok) {
      ctx.add('INVALID_PROVENANCE', `provenance.${fieldPath}`, `provenance.${fieldPath}：${res.message}`);
      continue;
    }
    out[fieldPath] = res.value;
  }
  return out;
}

function checkProvenanceCoverage(ctx, prov, content, present, autoProv, opts) {
  const requireMode = opts.requireProvenance === undefined ? 'all' : opts.requireProvenance;
  if (requireMode === false) return;
  const required = requiredProvenancePaths(content, present);
  for (const f of required) {
    if (prov[f]) continue;
    if (autoProv[f]) {
      prov[f] = autoProv[f];
      continue;
    }
    if (requireMode === 'critical' && !CRITICAL_FIELDS.includes(f)) continue;
    ctx.add('INVALID_PROVENANCE', `provenance.${f}`, `缺少字段 ${f} 的来源（provenance）`);
  }
  // entries pointing at fields that are not present in the requirement
  for (const f of Object.keys(prov)) {
    if (f === 'id') continue;
    if (f.startsWith('parameters.')) {
      const key = f.slice('parameters.'.length);
      if (content.parameters?.[key] === undefined) {
        ctx.add('INVALID_PROVENANCE', `provenance.${f}`, `provenance 引用了不存在的参数 ${f}`);
      }
      continue;
    }
    if (f === 'template.name') {
      if (content.template?.name === undefined) ctx.add('INVALID_PROVENANCE', `provenance.${f}`, 'provenance 引用了不存在的字段 template.name');
      continue;
    }
    if (!present.has(f)) {
      ctx.add('INVALID_PROVENANCE', `provenance.${f}`, `provenance 引用了需求单中不存在的字段 ${f}`);
    }
  }
  // critical fields: source must be flag/preset/user_answer/nl
  for (const f of CRITICAL_FIELDS) {
    const entry = prov[f];
    if (!entry) continue;
    if (!CRITICAL_PROVENANCE_SOURCES.includes(entry.source)) {
      ctx.add('INVALID_PROVENANCE', `provenance.${f}`, `关键字段 ${f} 的来源不得为 ${entry.source}（仅允许 ${CRITICAL_PROVENANCE_SOURCES.join('/')}）`);
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Public API                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Validate and normalize a requirement document.
 *
 * @param {object} raw
 * @param {object} [ctxIn]
 * @param {'write'|'read'} [ctxIn.mode='write']  write=strict (unknown fields error); read=ignore unknown fields
 * @param {object} [ctxIn.presetDef]   effective preset definition (enables parameter validation)
 * @param {object} [ctxIn.workflowDef] effective workflow definition (operator order/availability/modes)
 * @param {'all'|'critical'|false} [ctxIn.requireProvenance='all']
 * @returns {{ok:boolean, value?:object, diagnostics:object[]}}
 */
export function validateRequirement(raw, ctxIn = {}) {
  const opts = {
    mode: ctxIn.mode ?? 'write',
    presetDef: ctxIn.presetDef ?? null,
    workflowDef: ctxIn.workflowDef ?? null,
    requireProvenance: ctxIn.requireProvenance === undefined ? 'all' : ctxIn.requireProvenance,
  };
  const diagnostics = [];
  const ctx = makeCtx(diagnostics);
  if (!isPlainObject(raw)) {
    ctx.add('INVALID_ARGUMENT', '$', '需求单顶层必须是对象');
    return { ok: false, value: undefined, diagnostics };
  }
  if (opts.mode === 'write') {
    for (const key of Object.keys(raw)) {
      if (isXKey(key)) continue;
      if (!REQUIREMENT_TOP_FIELDS.includes(key)) {
        ctx.add('INVALID_ARGUMENT', key, `未知字段 ${key}（允许字段：${REQUIREMENT_TOP_FIELDS.join(', ')}；扩展键请用 x- 前缀）`);
      }
    }
  }
  if (raw.schemaVersion === undefined) ctx.add('INVALID_ARGUMENT', 'schemaVersion', `缺少必填字段 schemaVersion（必须为 ${REQUIREMENT_SCHEMA_VERSION}）`);
  else if (raw.schemaVersion !== REQUIREMENT_SCHEMA_VERSION) ctx.add('INVALID_ARGUMENT', 'schemaVersion', `schemaVersion 必须为整数 ${REQUIREMENT_SCHEMA_VERSION}，实际 ${JSON.stringify(raw.schemaVersion)}`);
  if (raw.kind === undefined) ctx.add('INVALID_ARGUMENT', 'kind', `缺少必填字段 kind（必须为 ${REQUIREMENT_KIND}）`);
  else if (raw.kind !== REQUIREMENT_KIND) ctx.add('INVALID_ARGUMENT', 'kind', `kind 必须为 ${REQUIREMENT_KIND}，实际 ${JSON.stringify(raw.kind)}`);

  const { content, present, autoProv } = normalizeContent(raw, ctx, opts);

  let provenance;
  if (raw.provenance === undefined) {
    ctx.add('INVALID_PROVENANCE', 'provenance', '缺少 provenance（Record<fieldPath, {source, detail?, evidence?}>)');
  } else {
    provenance = normalizeProvenance(ctx, raw.provenance, content, opts);
    if (provenance !== undefined) checkProvenanceCoverage(ctx, provenance, content, present, autoProv, opts);
  }

  // fixed key order per §3.2.1
  const value = {
    schemaVersion: content.schemaVersion,
    kind: content.kind,
    id: content.id,
    title: content.title,
    workflow: content.workflow,
    preset: content.preset,
    mode: content.mode,
    operations: content.operations,
    sources: content.sources,
    deliverable: content.deliverable,
    acceptance: content.acceptance,
    audience: content.audience,
    language: content.language,
    depth: content.depth,
    granularity: content.granularity,
    parameters: content.parameters,
  };
  if (content.authority !== undefined) value.authority = content.authority;
  value.directories = content.directories;
  value.budget = content.budget;
  if (content.template !== undefined) value.template = content.template;
  if (content.rules !== undefined) value.rules = content.rules;
  if (provenance !== undefined) value.provenance = provenance;
  value.assumptions = content.assumptions;
  if (content.promptSha256 !== undefined) value.promptSha256 = content.promptSha256;
  if (content.promptParameterizedSha256 !== undefined) value.promptParameterizedSha256 = content.promptParameterizedSha256;
  if (content.promptSource !== undefined) value.promptSource = content.promptSource;
  if (content.promptVersion !== undefined) value.promptVersion = content.promptVersion;
  if (content.promptParameterization !== undefined) value.promptParameterization = content.promptParameterization;
  value.createdAt = content.createdAt;
  value.updatedAt = content.updatedAt;
  value.revision = content.revision;
  copyExtras(raw, value);

  const ok = !diagnostics.some((d) => d.severity === 'error');
  return { ok, value: ok ? value : undefined, diagnostics };
}

/**
 * Validate and return the normalized requirement, or throw MaterialsError
 * with a stable code and `details.diagnostics`.
 */
export function normalizeRequirement(raw, opts = {}) {
  const res = validateRequirement(raw, opts);
  if (res.ok) return res.value;
  const first = res.diagnostics.find((d) => d.severity === 'error') ?? res.diagnostics[0];
  const code = ERROR_CODES.includes(first?.code) ? first.code : 'INVALID_ARGUMENT';
  const extra = res.diagnostics.length > 1 ? `（共 ${res.diagnostics.length} 项校验错误）` : '';
  throw new MaterialsError(code, {
    message: `${first?.message ?? '需求单校验失败'}${extra}`,
    hint: '检查需求单字段与 provenance（字段来源）；完整错误列表见 details.diagnostics',
    details: { diagnostics: res.diagnostics },
  });
}

/** Convenience: acceptance objects from plain texts (`--accept` → A1..An). */
export function acceptanceFromTexts(texts, verify = 'deliverable') {
  return (texts ?? []).map((text, i) => ({ id: `A${i + 1}`, text, verify }));
}

export { CRITICAL_FIELDS };

export default validateRequirement;
