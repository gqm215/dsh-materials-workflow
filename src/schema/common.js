// Hand-written validation primitives for definition v2 schemas.
// Design: every validator takes a `ctx = {file, scope, diagnostics, ...}` and a
// dotted/bracketed `field` path, pushes Diagnostic objects and returns the
// normalized value (or undefined when invalid). No third-party validation lib.

import { createHash } from 'node:crypto';

export const DIAG_SEVERITY = Object.freeze({ error: 'error', warning: 'warning' });

export function newDiagnostics() {
  return [];
}

/**
 * @param {{file?:string, scope?:string}} ctx
 * @returns {{file:string, scope:string}}
 */
export function makeCtx(ctx = {}) {
  return { file: ctx.file ?? '<memory>', scope: ctx.scope ?? 'memory' };
}

export function push(ctx, diag) {
  const d = {
    severity: diag.severity ?? 'error',
    code: diag.code,
    file: diag.file ?? ctx.file ?? '<memory>',
    scope: diag.scope ?? ctx.scope ?? 'memory',
    message: diag.message,
  };
  if (diag.field !== undefined) d.field = diag.field;
  if (diag.details !== undefined) d.details = diag.details;
  ctx.diagnostics.push(d);
  return d;
}

export function err(ctx, code, field, message, extra = {}) {
  return push(ctx, { severity: 'error', code, field, message, ...extra });
}

export function warn(ctx, code, field, message, extra = {}) {
  return push(ctx, { severity: 'warning', code, field, message, ...extra });
}

/** Join a parent field path and a child key: `stages[3]` + `gate` -> `stages[3].gate`. */
export function f(base, key) {
  return base ? `${base}.${key}` : String(key);
}

/** Index into an array field: `stages` + 2 -> `stages[2]`. */
export function fi(base, index) {
  return `${base}[${index}]`;
}

export function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function describeType(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return '数组';
  if (typeof v === 'string') return '字符串';
  if (typeof v === 'number') return Number.isInteger(v) ? '整数' : '数字';
  if (typeof v === 'boolean') return '布尔值';
  if (typeof v === 'object') return '对象';
  return typeof v;
}

export function isXKey(key) {
  return typeof key === 'string' && key.startsWith('x-');
}

/**
 * Strict key whitelist. Unknown keys are errors; `x-*` keys are kept as
 * extension data and ignored by the engine (§3.4.1).
 */
export function checkKeys(ctx, obj, field, allowed, required = []) {
  if (!isPlainObject(obj)) return false;
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(obj)) {
    if (isXKey(key)) continue;
    if (allowedSet.has(key)) continue;
    err(ctx, 'DEF_SCHEMA', f(field, key), `未知字段 ${f(field, key)}（${ctx.file}；允许字段：${allowed.join(', ')}；扩展键请用 x- 前缀）`);
  }
  for (const key of required) {
    if (obj[key] === undefined) {
      err(ctx, 'DEF_SCHEMA', f(field, key), `缺少必填字段 ${f(field, key)}`);
    }
  }
  return true;
}

/** Return only whitelisted + x-* keys (unknown keys already reported by checkKeys). */
export function pickKnown(obj, allowed) {
  const out = {};
  for (const key of allowed) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) out[key] = obj[key];
  }
  for (const key of Object.keys(obj)) {
    if (isXKey(key)) out[key] = obj[key];
  }
  return out;
}

/** Copy `x-*` extension keys from raw onto a normalized output object (kept in snapshots). */
export function copyExtras(obj, out) {
  if (!isPlainObject(obj) || !isPlainObject(out)) return out;
  for (const key of Object.keys(obj)) {
    if (isXKey(key)) out[key] = obj[key];
  }
  return out;
}

export function vString(ctx, value, field, opts = {}) {
  const { required = false, min = 1, max = Infinity, pattern, patternMessage, values, label = '字符串', code = 'DEF_SCHEMA' } = opts;
  if (value === undefined) {
    if (required) err(ctx, code, field, `缺少必填字段 ${field}（${label}）`);
    return undefined;
  }
  if (typeof value !== 'string') {
    err(ctx, code, field, `字段 ${field} 应为${label}，实际为 ${describeType(value)}`);
    return undefined;
  }
  if (value.length < min || value.length > max) {
    const range = max === Infinity ? `至少 ${min} 个字符` : `${min}..${max} 个字符`;
    err(ctx, code, field, `字段 ${field} 长度应为 ${range}，实际 ${value.length}`);
    return undefined;
  }
  if (pattern && !pattern.test(value)) {
    err(ctx, code, field, patternMessage ?? `字段 ${field} 格式非法（需匹配 ${pattern}）：${JSON.stringify(value)}`);
    return undefined;
  }
  if (values && !values.includes(value)) {
    err(ctx, code, field, `字段 ${field} 取值非法：${JSON.stringify(value)}（允许：${values.join(' | ')}）`);
    return undefined;
  }
  return value;
}

export function vEnum(ctx, value, field, values, opts = {}) {
  const { required = false, label = '枚举值', code = 'DEF_SCHEMA' } = opts;
  if (value === undefined) {
    if (required) err(ctx, code, field, `缺少必填字段 ${field}（${label}，允许：${values.join(' | ')}）`);
    return undefined;
  }
  if (typeof value !== 'string' || !values.includes(value)) {
    err(ctx, code, field, `字段 ${field} 取值非法：${JSON.stringify(value)}（允许：${values.join(' | ')}）`);
    return undefined;
  }
  return value;
}

export function vInt(ctx, value, field, opts = {}) {
  const { required = false, min = -Infinity, max = Infinity, label = '整数', code = 'DEF_SCHEMA' } = opts;
  if (value === undefined) {
    if (required) err(ctx, code, field, `缺少必填字段 ${field}（${label}）`);
    return undefined;
  }
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    err(ctx, code, field, `字段 ${field} 应为${label}，实际为 ${describeType(value)}`);
    return undefined;
  }
  if (value < min || value > max) {
    err(ctx, code, field, `字段 ${field} 超出范围 [${min}, ${max}]：${value}`);
    return undefined;
  }
  return value;
}

export function vNumber(ctx, value, field, opts = {}) {
  const { required = false, min = -Infinity, max = Infinity, label = '数字', code = 'DEF_SCHEMA' } = opts;
  if (value === undefined) {
    if (required) err(ctx, code, field, `缺少必填字段 ${field}（${label}）`);
    return undefined;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    err(ctx, code, field, `字段 ${field} 应为有限${label}，实际为 ${describeType(value)}`);
    return undefined;
  }
  if (value < min || value > max) {
    err(ctx, code, field, `字段 ${field} 超出范围 [${min}, ${max}]：${value}`);
    return undefined;
  }
  return value;
}

export function vBool(ctx, value, field, opts = {}) {
  const { required = false, label = '布尔值', code = 'DEF_SCHEMA' } = opts;
  if (value === undefined) {
    if (required) err(ctx, code, field, `缺少必填字段 ${field}（${label}）`);
    return undefined;
  }
  if (typeof value !== 'boolean') {
    err(ctx, code, field, `字段 ${field} 应为${label}，实际为 ${describeType(value)}`);
    return undefined;
  }
  return value;
}

export function vArray(ctx, value, field, opts = {}) {
  const { required = false, minItems = 0, maxItems = Infinity, label = '数组', code = 'DEF_SCHEMA' } = opts;
  if (value === undefined) {
    if (required) err(ctx, code, field, `缺少必填字段 ${field}（${label}）`);
    return undefined;
  }
  if (!Array.isArray(value)) {
    err(ctx, code, field, `字段 ${field} 应为${label}，实际为 ${describeType(value)}`);
    return undefined;
  }
  if (value.length < minItems || value.length > maxItems) {
    err(ctx, code, field, `字段 ${field} 元素个数应为 ${minItems}..${maxItems === Infinity ? '∞' : maxItems}，实际 ${value.length}`);
    return undefined;
  }
  return value;
}

export function vObject(ctx, value, field, opts = {}) {
  const { required = false, label = '对象', code = 'DEF_SCHEMA' } = opts;
  if (value === undefined) {
    if (required) err(ctx, code, field, `缺少必填字段 ${field}（${label}）`);
    return undefined;
  }
  if (!isPlainObject(value)) {
    err(ctx, code, field, `字段 ${field} 应为${label}，实际为 ${describeType(value)}`);
    return undefined;
  }
  return value;
}

export function vStringArray(ctx, value, field, opts = {}) {
  const {
    required = false,
    minItems = 0,
    itemMin = 1,
    itemMax = Infinity,
    unique = false,
    pattern,
    patternMessage,
    label = '字符串数组',
    code = 'DEF_SCHEMA',
  } = opts;
  const arr = vArray(ctx, value, field, { required, minItems, label, code });
  if (arr === undefined) return undefined;
  const out = [];
  const seen = new Set();
  let ok = true;
  arr.forEach((item, i) => {
    const itemField = fi(field, i);
    if (typeof item !== 'string') {
      err(ctx, code, itemField, `字段 ${itemField} 应为字符串，实际为 ${describeType(item)}`);
      ok = false;
      return;
    }
    if (item.length < itemMin || item.length > itemMax) {
      err(ctx, code, itemField, `字段 ${itemField} 长度应为 ${itemMin}..${itemMax === Infinity ? '∞' : itemMax}，实际 ${item.length}`);
      ok = false;
      return;
    }
    if (pattern && !pattern.test(item)) {
      err(ctx, code, itemField, patternMessage ?? `字段 ${itemField} 格式非法（需匹配 ${pattern}）：${JSON.stringify(item)}`);
      ok = false;
      return;
    }
    if (unique && seen.has(item)) {
      err(ctx, code, itemField, `字段 ${itemField} 重复：${JSON.stringify(item)}`);
      ok = false;
      return;
    }
    seen.add(item);
    out.push(item);
  });
  return ok ? out : undefined;
}

/**
 * Validate a POSIX relative path (no absolute, drive/UNC, empty, `.` or `..`
 * segments, backslashes or control chars). Placeholders may be allowed.
 * @returns {string|null} error message, or null when safe.
 */
export function relPathProblem(value, opts = {}) {
  const {
    allowPlaceholders = [],
    allowReqId = false,
    allowBackslash = false,
    allowRoot = false,
    label = '路径',
  } = opts;
  if (typeof value !== 'string' || value.length === 0) return `${label}必须是非空字符串`;
  if (/[\u0000-\u001f\u007f]/.test(value)) return `${label}不得含控制字符`;
  if (!allowBackslash && value.includes('\\')) return `${label}必须是 POSIX 路径（不含反斜杠）：${JSON.stringify(value)}`;
  if (value.startsWith('/')) return `${label}必须是相对路径，不得以 / 开头：${JSON.stringify(value)}`;
  if (/^[A-Za-z]:/.test(value)) return `${label}不得含盘符：${JSON.stringify(value)}`;
  if (value.startsWith('//')) return `${label}不得为 UNC 路径：${JSON.stringify(value)}`;
  // placeholder validation
  const placeholders = [];
  const stripped = value.replace(/\{\{([^{}]*)\}\}/g, (m, name) => {
    placeholders.push(name);
    return 'PLACEHOLDER';
  });
  for (const name of placeholders) {
    if (!allowPlaceholders.includes(name)) {
      return `${label}使用了不允许的占位符 {{${name}}}（允许：${allowPlaceholders.join(', ') || '无'}）：${JSON.stringify(value)}`;
    }
  }
  if (stripped.includes('{{') || stripped.includes('}}')) return `${label}占位符未闭合：${JSON.stringify(value)}`;
  let rest = stripped;
  if (allowReqId) rest = rest.replace(/<req-id>/g, 'REQID');
  const segments = rest.split('/');
  if (segments.length === 1 && segments[0] === '' && allowRoot) return null;
  for (const seg of segments) {
    if (seg === '') return `${label}含空路径段：${JSON.stringify(value)}`;
    if (seg === '.' || seg === '..') return `${label}不得含 . 或 .. 路径段：${JSON.stringify(value)}`;
    if (seg === 'PLACEHOLDER') continue;
    if (allowReqId && seg === 'REQID') continue;
    if (/^[A-Za-z]:/.test(seg)) return `${label}不得含盘符：${JSON.stringify(value)}`;
  }
  if (value.endsWith('/')) return `${label}不得以 / 结尾：${JSON.stringify(value)}`;
  return null;
}

export function safeRelPath(ctx, value, field, opts = {}) {
  const { required = false, code = 'DEF_SCHEMA', ...rest } = opts;
  if (value === undefined) {
    if (required) err(ctx, code, field, `缺少必填字段 ${field}（${rest.label ?? '路径'}）`);
    return undefined;
  }
  if (typeof value !== 'string') {
    err(ctx, code, field, `字段 ${field} 应为路径字符串，实际为 ${describeType(value)}`);
    return undefined;
  }
  const problem = relPathProblem(value, rest);
  if (problem) {
    err(ctx, code, field, `字段 ${field}：${problem}`);
    return undefined;
  }
  return value;
}

export function sha256Text(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Prompt hash rule (§8.4): UTF-8, LF, trim leading/trailing whitespace, append one LF. */
export function normalizePromptText(text) {
  return `${String(text).replace(/\r\n?/g, '\n').trim()}\n`;
}

export function promptSha256(text) {
  return sha256Text(normalizePromptText(text));
}

export function cloneDiagnostics(diagnostics) {
  return (diagnostics ?? []).map((d) => ({ ...d, ...(d.details !== undefined ? { details: Array.isArray(d.details) ? d.details.map((x) => (x && typeof x === 'object' ? { ...x } : x)) : { ...d.details } } : {}) }));
}

export function diagKey(d) {
  return `${d.code}|${d.file ?? ''}|${d.field ?? ''}|${d.severity ?? 'error'}|${d.message}`;
}

export function dedupeDiagnostics(list) {
  const seen = new Set();
  const out = [];
  for (const d of list) {
    const key = diagKey(d);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(d);
  }
  return out;
}
