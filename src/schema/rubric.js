// Strict rubric validator (kind: materials-workflow/rubric and rubric-base).
// C-06 / §8.5: one base definition (`rubrics/base-v1.yaml`) plus per-preset
// overrides; effective rubric = base merged with overrides (weights/thresholds/
// notes only; dimensions cannot be deleted). §3.4.3 still names 7 built-in
// rubrics, delivered as `rubric-*-v1.yaml` files that `extends: base-v1`.
// Hand-written; no third-party validation library.

import {
  err,
  f,
  fi,
  makeCtx,
  checkKeys,
  pickKnown,
  isPlainObject,
  vString,
  vEnum,
  vInt,
  vNumber,
  vBool,
  vArray,
  vObject,
} from './common.js';
import { SCHEMA_VERSION, KINDS } from './constants.js';

export const STANDARD_DIMENSION_IDS = Object.freeze([
  'structure',
  'completeness',
  'accuracy',
  'language',
  'accessibility',
  'clarity',
  'lookup',
]);

export const DIMENSION_LABELS = Object.freeze({
  structure: '结构严整',
  completeness: '体系完整',
  accuracy: '内容准确全面',
  language: '语言规范严谨',
  accessibility: '深入浅出',
  clarity: '条分缕析',
  lookup: '便于查阅',
});

const ID_PATTERN = /^[a-z][a-z0-9-]{1,47}$/;
const DIM_ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const WEIGHT_TOLERANCE = 1e-9;
const THRESHOLD_KEYS = ['minDimension', 'weightedAverage', 'blockingFindings', 'requireAllDimensions'];

export function validateScale(ctx, value, field, { required = true } = {}) {
  const obj = vObject(ctx, value, field, { required, label: '量表对象' });
  if (!obj) return undefined;
  checkKeys(ctx, obj, field, ['min', 'max'], ['min', 'max']);
  const min = vInt(ctx, obj.min, f(field, 'min'), { required: true, min: 1, max: 5, label: '量表下限' });
  const max = vInt(ctx, obj.max, f(field, 'max'), { required: true, min: 1, max: 5, label: '量表上限' });
  if (min !== undefined && min !== 1) err(ctx, 'DEF_SCHEMA', f(field, 'min'), `量表下限必须为 1（rubric 量表固定 1–5），实际 ${min}`);
  if (max !== undefined && max !== 5) err(ctx, 'DEF_SCHEMA', f(field, 'max'), `量表上限必须为 5（rubric 量表固定 1–5），实际 ${max}`);
  if (min !== undefined && max !== undefined && min >= max) err(ctx, 'DEF_SCHEMA', field, `量表 min 必须小于 max`);
  return { min, max };
}

export function validateAnchors(ctx, value, field) {
  const obj = vObject(ctx, value, field, { required: true, label: '评分锚点对象' });
  if (!obj) return undefined;
  const allowed = ['1', '2', '3', '4', '5'];
  checkKeys(ctx, obj, field, allowed, []);
  const out = {};
  for (const key of Object.keys(obj)) {
    if (key.startsWith('x-')) continue;
    if (!allowed.includes(key)) continue; // reported by checkKeys
    const s = vString(ctx, obj[key], f(field, key), { required: true, min: 1, max: 500, label: '锚点说明' });
    if (s !== undefined) out[key] = s;
  }
  if (Object.keys(out).length === 0) err(ctx, 'DEF_SCHEMA', field, `字段 ${field} 至少需要一个评分锚点（1–5 档）`);
  return out;
}

/**
 * Validate weights: exactly the 7 standard dimensions, each 0..1, sum == 1.
 */
export function validateWeights(ctx, value, field) {
  const obj = vObject(ctx, value, field, { required: true, label: '维度权重对象' });
  if (!obj) return undefined;
  const out = {};
  let ok = true;
  for (const key of Object.keys(obj)) {
    if (key.startsWith('x-')) continue;
    if (!STANDARD_DIMENSION_IDS.includes(key)) {
      err(ctx, 'DEF_SCHEMA', f(field, key), `未知维度 ${JSON.stringify(key)}（标准 7 维：${STANDARD_DIMENSION_IDS.join(', ')}）`);
      ok = false;
    }
  }
  let sum = 0;
  let sumOk = true;
  for (const dim of STANDARD_DIMENSION_IDS) {
    if (obj[dim] === undefined) {
      err(ctx, 'DEF_SCHEMA', f(field, dim), `缺少维度 ${dim}（${DIMENSION_LABELS[dim]}）的权重：不允许删维度或漏权重`);
      ok = false;
      sumOk = false;
      continue;
    }
    const w = vNumber(ctx, obj[dim], f(field, dim), { required: true, min: 0, max: 1, label: '权重' });
    if (w === undefined) {
      ok = false;
      sumOk = false;
      continue;
    }
    out[dim] = w;
    sum += w;
  }
  if (sumOk && Math.abs(sum - 1) > WEIGHT_TOLERANCE) {
    err(ctx, 'DEF_SCHEMA', field, `维度权重之和必须为 1（实际 ${Number(sum.toFixed(12))}；允许误差 ${WEIGHT_TOLERANCE}）`);
    ok = false;
  }
  return ok ? out : undefined;
}

/**
 * Validate thresholds. `partial` allows a subset (preset overrides / derived
 * rubrics); base and full rubrics require all four keys.
 */
export function validateThresholds(ctx, value, field, { partial = false } = {}) {
  const obj = vObject(ctx, value, field, { required: true, label: '阈值对象' });
  if (!obj) return undefined;
  const required = partial ? [] : THRESHOLD_KEYS;
  checkKeys(ctx, obj, field, THRESHOLD_KEYS, required);
  const out = {};
  let ok = true;
  if (obj.minDimension !== undefined) {
    const v = vInt(ctx, obj.minDimension, f(field, 'minDimension'), { required: true, min: 1, max: 5, label: '单维最低分' });
    if (v === undefined) ok = false;
    else out.minDimension = v;
  }
  if (obj.weightedAverage !== undefined) {
    const v = vNumber(ctx, obj.weightedAverage, f(field, 'weightedAverage'), { required: true, min: 1, max: 5, label: '加权平均阈值' });
    if (v === undefined) ok = false;
    else out.weightedAverage = v;
  }
  if (obj.blockingFindings !== undefined) {
    const v = vInt(ctx, obj.blockingFindings, f(field, 'blockingFindings'), { required: true, min: 0, max: 100000, label: '未解决阻断发现上限' });
    if (v === undefined) ok = false;
    else out.blockingFindings = v;
  }
  if (obj.requireAllDimensions !== undefined) {
    const v = vBool(ctx, obj.requireAllDimensions, f(field, 'requireAllDimensions'), { required: true });
    if (v === undefined) ok = false;
    else out.requireAllDimensions = v;
  }
  return ok ? out : undefined;
}

export function validateNotes(ctx, value, field) {
  const obj = vObject(ctx, value, field, { required: true, label: '维度说明对象' });
  if (!obj) return undefined;
  const out = {};
  for (const key of Object.keys(obj)) {
    if (key.startsWith('x-')) continue;
    if (!STANDARD_DIMENSION_IDS.includes(key)) {
      err(ctx, 'DEF_SCHEMA', f(field, key), `notes 只能按标准维度 id 声明（${STANDARD_DIMENSION_IDS.join(', ')}），未知：${JSON.stringify(key)}`);
      continue;
    }
    const s = vString(ctx, obj[key], f(field, key), { required: true, min: 1, max: 600, label: '维度附加说明' });
    if (s !== undefined) out[key] = s;
  }
  return out;
}

/**
 * Validate a rubric overrides object (used by preset.rubricOverrides and
 * rubric.overrides for `extends` rubrics). Only weights/thresholds/notes are
 * allowed; weights must cover all 7 standard dimensions and sum to 1.
 */
export function validateRubricOverrides(ctx, value, field, { partialThresholds = true } = {}) {
  const obj = vObject(ctx, value, field, { required: true, label: 'rubric overrides 对象' });
  if (!obj) return undefined;
  checkKeys(ctx, obj, field, ['weights', 'thresholds', 'notes'], ['weights']);
  const out = {};
  let ok = true;
  if (obj.weights === undefined) {
    err(ctx, 'DEF_SCHEMA', f(field, 'weights'), `字段 ${f(field, 'weights')} 必填（必须覆盖标准 7 维权重且和为 1）`);
    ok = false;
  } else {
    const w = validateWeights(ctx, obj.weights, f(field, 'weights'));
    if (w === undefined) ok = false;
    else out.weights = w;
  }
  if (obj.thresholds !== undefined) {
    const t = validateThresholds(ctx, obj.thresholds, f(field, 'thresholds'), { partial: partialThresholds });
    if (t === undefined) ok = false;
    else out.thresholds = t;
  }
  if (obj.notes !== undefined) {
    const n = validateNotes(ctx, obj.notes, f(field, 'notes'));
    if (n === undefined) ok = false;
    else out.notes = n;
  }
  return ok ? out : undefined;
}

export function validateDimensions(ctx, value, field) {
  const arr = vArray(ctx, value, field, { required: true, minItems: 1, label: '维度数组' });
  if (!arr) return undefined;
  const seen = new Set();
  const out = [];
  arr.forEach((item, i) => {
    const itemField = fi(field, i);
    const obj = vObject(ctx, item, itemField, { required: true, label: '维度对象' });
    if (!obj) return;
    checkKeys(ctx, obj, itemField, ['id', 'name', 'weight', 'description', 'anchors'], ['id', 'name', 'weight']);
    const id = vString(ctx, obj.id, f(itemField, 'id'), { required: true, pattern: DIM_ID_PATTERN, patternMessage: `字段 ${f(itemField, 'id')} 应为二维度 id slug` });
    const name = vString(ctx, obj.name, f(itemField, 'name'), { required: true, min: 1, max: 40 });
    const weight = vNumber(ctx, obj.weight, f(itemField, 'weight'), { required: true, min: 0, max: 1, label: '权重' });
    let description;
    if (obj.description !== undefined) description = vString(ctx, obj.description, f(itemField, 'description'), { min: 1, max: 600 });
    let anchors;
    if (obj.anchors !== undefined) anchors = validateAnchors(ctx, obj.anchors, f(itemField, 'anchors'));
    if (id !== undefined) {
      if (!STANDARD_DIMENSION_IDS.includes(id)) {
        err(ctx, 'DEF_SCHEMA', f(itemField, 'id'), `未知维度 id ${JSON.stringify(id)}（标准 7 维：${STANDARD_DIMENSION_IDS.join(', ')}）`);
      }
      if (seen.has(id)) err(ctx, 'DEF_SCHEMA', f(itemField, 'id'), `维度 id 重复：${id}`);
      seen.add(id);
    }
    if (id !== undefined && name !== undefined && weight !== undefined) {
      const dim = { id, name, weight };
      if (description !== undefined) dim.description = description;
      if (anchors !== undefined) dim.anchors = anchors;
      out.push(dim);
    }
  });
  for (const dim of STANDARD_DIMENSION_IDS) {
    if (!seen.has(dim)) err(ctx, 'DEF_SCHEMA', field, `缺少标准维度 ${dim}（${DIMENSION_LABELS[dim]}）：rubric 必须含 7 维`);
  }
  const uniq = new Map(out.map((d) => [d.id, d]));
  const ordered = STANDARD_DIMENSION_IDS.filter((d) => uniq.has(d)).map((d) => uniq.get(d));
  const weights = {};
  for (const d of ordered) weights[d.id] = d.weight;
  let sum = 0;
  for (const d of ordered) sum += d.weight;
  if (ordered.length === STANDARD_DIMENSION_IDS.length && Math.abs(sum - 1) > WEIGHT_TOLERANCE) {
    err(ctx, 'DEF_SCHEMA', field, `维度权重之和必须为 1（实际 ${Number(sum.toFixed(12))}）`);
  }
  return out.length === STANDARD_DIMENSION_IDS.length ? ordered : undefined;
}

const FULL_FIELDS = ['schemaVersion', 'kind', 'id', 'version', 'title', 'description', 'scale', 'dimensions', 'thresholds', 'notes'];
const BASE_FIELDS = ['schemaVersion', 'kind', 'id', 'version', 'title', 'description', 'scale', 'dimensions', 'thresholds', 'notes'];
const RUBRIC_FIELDS = ['schemaVersion', 'kind', 'id', 'version', 'title', 'description', 'extends', 'overrides', 'scale', 'dimensions', 'thresholds', 'notes'];

function validateHeader(ctx, raw, expectedKind) {
  if (!isPlainObject(raw)) {
    err(ctx, 'DEF_SCHEMA', '$', 'rubric 定义顶层必须是对象');
    return false;
  }
  if (raw.schemaVersion === undefined) err(ctx, 'DEF_SCHEMA', 'schemaVersion', `缺少必填字段 schemaVersion（必须为 ${SCHEMA_VERSION}）`);
  else if (raw.schemaVersion !== SCHEMA_VERSION) err(ctx, 'DEF_SCHEMA', 'schemaVersion', `schemaVersion 必须为整数 ${SCHEMA_VERSION}，实际 ${JSON.stringify(raw.schemaVersion)}`);
  if (raw.kind === undefined) err(ctx, 'DEF_SCHEMA', 'kind', `缺少必填字段 kind（必须为 ${expectedKind}）`);
  else if (raw.kind !== expectedKind) err(ctx, 'DEF_SCHEMA', 'kind', `kind 必须为 ${expectedKind}，实际 ${JSON.stringify(raw.kind)}`);
  return true;
}

/** Validate `rubrics/base-v1.yaml` (kind: materials-workflow/rubric-base). */
export function validateRubricBase(raw, ctxIn = {}) {
  const diagnostics = ctxIn.diagnostics ?? [];
  const ctx = { ...makeCtx(ctxIn), diagnostics };
  const before = diagnostics.length;
  if (!validateHeader(ctx, raw, KINDS.rubricBase)) return { ok: false, value: undefined, diagnostics };
  checkKeys(ctx, raw, '', BASE_FIELDS, ['schemaVersion', 'kind', 'id', 'version', 'scale', 'dimensions', 'thresholds']);
  const out = pickKnown(raw, BASE_FIELDS);
  const id = vString(ctx, raw.id, 'id', { required: true, pattern: ID_PATTERN, patternMessage: 'id 必须匹配 ^[a-z][a-z0-9-]{1,47}$' });
  const version = vString(ctx, raw.version, 'version', { required: true, pattern: SEMVER_PATTERN, patternMessage: 'version 必须为 semver（如 1.0.0）' });
  if (id !== undefined) out.id = id;
  if (version !== undefined) out.version = version;
  if (raw.title !== undefined) out.title = vString(ctx, raw.title, 'title', { min: 1, max: 120 });
  if (raw.description !== undefined) out.description = vString(ctx, raw.description, 'description', { min: 1, max: 2000 });
  if (raw.scale !== undefined) {
    const s = validateScale(ctx, raw.scale, 'scale');
    if (s !== undefined) out.scale = s;
  }
  if (raw.dimensions !== undefined) {
    const d = validateDimensions(ctx, raw.dimensions, 'dimensions');
    if (d !== undefined) out.dimensions = d;
  }
  if (raw.thresholds !== undefined) {
    const t = validateThresholds(ctx, raw.thresholds, 'thresholds', { partial: false });
    if (t !== undefined) out.thresholds = t;
  }
  if (raw.notes !== undefined) {
    const n = validateNotes(ctx, raw.notes, 'notes');
    if (n !== undefined) out.notes = n;
  }
  const ok = diagnostics.slice(before).every((d) => d.severity !== 'error');
  return { ok, value: out, diagnostics };
}

/**
 * Validate a rubric definition. Two forms:
 *  A) full rubric: scale + dimensions + thresholds (+ notes)
 *  B) derived rubric: extends: <base id> + overrides {weights, thresholds?, notes?}
 */
export function validateRubric(raw, ctxIn = {}) {
  const diagnostics = ctxIn.diagnostics ?? [];
  const ctx = { ...makeCtx(ctxIn), diagnostics };
  const before = diagnostics.length;
  if (!validateHeader(ctx, raw, KINDS.rubric)) return { ok: false, value: undefined, diagnostics };
  checkKeys(ctx, raw, '', RUBRIC_FIELDS, ['schemaVersion', 'kind', 'id', 'version']);
  const out = pickKnown(raw, RUBRIC_FIELDS);
  const id = vString(ctx, raw.id, 'id', { required: true, pattern: ID_PATTERN, patternMessage: 'id 必须匹配 ^[a-z][a-z0-9-]{1,47}$' });
  const version = vString(ctx, raw.version, 'version', { required: true, pattern: SEMVER_PATTERN, patternMessage: 'version 必须为 semver（如 1.0.0）' });
  if (id !== undefined) out.id = id;
  if (version !== undefined) out.version = version;
  if (raw.title !== undefined) out.title = vString(ctx, raw.title, 'title', { min: 1, max: 120 });
  if (raw.description !== undefined) out.description = vString(ctx, raw.description, 'description', { min: 1, max: 2000 });

  const derived = raw.extends !== undefined || raw.overrides !== undefined;
  if (derived) {
    for (const key of ['scale', 'dimensions', 'thresholds', 'notes']) {
      if (raw[key] !== undefined) err(ctx, 'DEF_SCHEMA', key, `extends/overrides 形式的 rubric 不得再声明 ${key}（有效 rubric = base 深合并 overrides）`);
    }
    if (raw.extends === undefined) err(ctx, 'DEF_SCHEMA', 'extends', `使用 overrides 时必须声明 extends: <base id>（如 base-v1）`);
    else out.extends = vString(ctx, raw.extends, 'extends', { required: true, min: 1, max: 48 });
    if (raw.overrides === undefined) err(ctx, 'DEF_SCHEMA', 'overrides', `extends 形式的 rubric 必须声明 overrides（weights/thresholds/notes）`);
    else {
      const o = validateRubricOverrides(ctx, raw.overrides, 'overrides');
      if (o !== undefined) out.overrides = o;
      else delete out.overrides;
    }
  } else {
    for (const key of ['scale', 'dimensions', 'thresholds']) {
      if (raw[key] === undefined) err(ctx, 'DEF_SCHEMA', key, `完整 rubric 缺少必填字段 ${key}（或改用 extends + overrides 形式）`);
    }
    if (raw.scale !== undefined) {
      const s = validateScale(ctx, raw.scale, 'scale');
      if (s !== undefined) out.scale = s;
    }
    if (raw.dimensions !== undefined) {
      const d = validateDimensions(ctx, raw.dimensions, 'dimensions');
      if (d !== undefined) out.dimensions = d;
    }
    if (raw.thresholds !== undefined) {
      const t = validateThresholds(ctx, raw.thresholds, 'thresholds', { partial: false });
      if (t !== undefined) out.thresholds = t;
    }
    if (raw.notes !== undefined) {
      const n = validateNotes(ctx, raw.notes, 'notes');
      if (n !== undefined) out.notes = n;
    }
  }
  const ok = diagnostics.slice(before).every((d) => d.severity !== 'error');
  return { ok, value: out, diagnostics };
}

/**
 * Merge a base rubric with overrides into the effective rubric used by the
 * engine. Pure function. Dimensions cannot be removed; only weight, thresholds
 * and per-dimension notes are overridden.
 * @param {object} base validated base rubric
 * @param {{weights:Record<string,number>, thresholds?:object, notes?:Record<string,string>}} overrides
 * @param {{id?:string, version?:string, title?:string, description?:string, baseId?:string}} [meta]
 */
export function mergeRubric(base, overrides = {}, meta = {}) {
  const dims = base.dimensions.map((d) => {
    const note = overrides.notes?.[d.id] ?? base.notes?.[d.id];
    const out = { ...d, weight: overrides.weights?.[d.id] ?? d.weight };
    if (note !== undefined) out.note = note;
    return out;
  });
  const thresholds = { ...base.thresholds, ...(overrides.thresholds ?? {}) };
  return {
    schemaVersion: 2,
    kind: KINDS.rubric,
    id: meta.id ?? base.id,
    version: meta.version ?? base.version,
    title: meta.title ?? base.title ?? base.id,
    ...(meta.description !== undefined ? { description: meta.description } : {}),
    extends: meta.baseId ?? base.id,
    base: { id: base.id, version: base.version },
    scale: { ...base.scale },
    dimensions: dims,
    thresholds,
    ...(overrides.weights ? { weights: { ...overrides.weights } } : {}),
    ...(overrides.thresholds ? { overridesThresholds: { ...overrides.thresholds } } : {}),
    ...(overrides.notes ? { notes: { ...overrides.notes } } : {}),
  };
}

export { err };
