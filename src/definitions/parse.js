// Strict definition source parsing (YAML + JSON). YAML is used ONLY here.
// Security posture (ADR-0007, host notes §6.3, TEST-DEF-01):
//   - core schema only, no custom tags / !!js (unresolved-tag warnings are errors)
//   - duplicate keys rejected (uniqueKeys: true; JSON duplicate keys not detected)
//   - aliases/anchors expansion disabled (maxAliasCount: 0 => any alias is an error)
//   - no merge keys (`<<` is rejected as a forbidden key)
//   - file size cap, nesting depth cap, non-finite number rejection,
//     prototype-pollution key rejection.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { parseDocument } from 'yaml';

export const DEFAULT_MAX_FILE_BYTES = 1024 * 1024; // 1 MiB
export const DEFAULT_MAX_DEPTH = 32;
export const DEFAULT_MAX_ALIAS_COUNT = 0; // reject aliases entirely

const DANGEROUS_KEYS = new Set(['__proto__', 'prototype', 'constructor', '<<']);

/**
 * @param {unknown} root
 * @returns {{ok:boolean, value?:any, error?:string}}
 */
function sanitize(root, maxDepth) {
  const seen = new Set();
  function walk(node, depth, where) {
    if (depth > maxDepth) return { ok: false, error: `嵌套深度超过上限 ${maxDepth}（位置：${where}）` };
    if (node === null || typeof node === 'string' || typeof node === 'boolean') return { ok: true, value: node };
    if (typeof node === 'number') {
      if (!Number.isFinite(node)) return { ok: false, error: `不允许非有限数字（位置：${where}）` };
      return { ok: true, value: node };
    }
    if (typeof node !== 'object') return { ok: false, error: `不支持的值类型 ${typeof node}（位置：${where}）` };
    if (seen.has(node)) return { ok: false, error: `检测到循环引用（位置：${where}）` };
    seen.add(node);
    try {
      if (Array.isArray(node)) {
        const out = [];
        for (let i = 0; i < node.length; i += 1) {
          const r = walk(node[i], depth + 1, `${where}[${i}]`);
          if (!r.ok) return r;
          out.push(r.value);
        }
        return { ok: true, value: out };
      }
      const proto = Object.getPrototypeOf(node);
      if (proto !== Object.prototype && proto !== null) {
        return { ok: false, error: `不允许的映射原型（位置：${where}）` };
      }
      const out = {};
      for (const key of Object.keys(node)) {
        if (DANGEROUS_KEYS.has(key)) return { ok: false, error: `不允许的键名 ${JSON.stringify(key)}（位置：${where}）` };
        if (/[\u0000-\u001f]/.test(key)) return { ok: false, error: `键名含控制字符（位置：${where}）` };
        const r = walk(node[key], depth + 1, where ? `${where}.${key}` : key);
        if (!r.ok) return r;
        Object.defineProperty(out, key, { value: r.value, enumerable: true, writable: true, configurable: true });
      }
      return { ok: true, value: out };
    } finally {
      seen.delete(node);
    }
  }
  return walk(root, 0, '$');
}

/**
 * Parse a definition text (YAML or JSON) with strict security settings.
 * @param {string} text
 * @param {{file?:string, format?:'yaml'|'json', maxFileBytes?:number, maxDepth?:number, maxAliasCount?:number}} [opts]
 * @returns {{ok:boolean, value?:any, errors:{code:string, message:string}[]}}
 */
export function parseDefinitionText(text, opts = {}) {
  const file = opts.file ?? '<memory>';
  const maxFileBytes = opts.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const maxDepth = opts.maxDepth ?? DEFAULT_MAX_DEPTH;
  const maxAliasCount = opts.maxAliasCount ?? DEFAULT_MAX_ALIAS_COUNT;
  const errors = [];
  const fail = (message) => {
    errors.push({ code: 'DEF_PARSE', message });
    return { ok: false, errors };
  };
  if (typeof text !== 'string') return fail(`${file}：定义内容必须是字符串`);
  if (text.length > 0 && text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > maxFileBytes) return fail(`${file}：定义文件过大（${bytes} 字节 > 上限 ${maxFileBytes} 字节）`);
  if (text.trim() === '') return fail(`${file}：定义文件为空`);
  let format = opts.format;
  if (!format) {
    const ext = path.extname(file).toLowerCase();
    format = ext === '.json' ? 'json' : 'yaml';
  }

  let raw;
  if (format === 'json') {
    try {
      raw = JSON.parse(text);
    } catch (e) {
      return fail(`${file}：JSON 解析失败：${e.message}`);
    }
  } else {
    let doc;
    try {
      doc = parseDocument(text, {
        strict: true,
        uniqueKeys: true,
        customTags: [],
        merge: false,
        maxAliasCount,
        prettyErrors: false,
        logLevel: 'error',
        version: '1.2',
      });
    } catch (e) {
      return fail(`${file}：YAML 解析失败：${e.message}`);
    }
    // Unresolved tags (custom tag / !!js / !!timestamp...) surface as warnings
    // in yaml v2; in strict definition mode every warning is fatal.
    for (const e of doc.errors ?? []) {
      errors.push({ code: 'DEF_PARSE', message: `${file}：YAML 解析错误：${e.code ?? 'ERROR'}：${String(e.message).split('\n')[0]}` });
    }
    for (const w of doc.warnings ?? []) {
      errors.push({ code: 'DEF_PARSE', message: `${file}：YAML 不允许的语法/标签：${w.code ?? 'WARNING'}：${String(w.message).split('\n')[0]}（仅允许核心 YAML 1.2 schema，禁止自定义 tag 与 !!js）` });
    }
    if (errors.length > 0) return { ok: false, errors };
    try {
      raw = doc.toJS({ maxAliasCount });
    } catch (e) {
      return fail(`${file}：YAML 转值失败：${String(e.message).split('\n')[0]}（别名/锚点已禁用；请展开为普通值）`);
    }
    if (raw === null || raw === undefined) return fail(`${file}：YAML 文档为空`);
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return fail(`${file}：定义顶层必须是映射/对象`);
  }
  // Anchors without aliases are harmless, but aliases were already disabled.
  const clean = sanitize(raw, maxDepth);
  if (!clean.ok) return fail(`${file}：${clean.error}`);
  return { ok: true, value: clean.value, errors: [] };
}

/**
 * Read and parse a definition file with a pre-read byte cap.
 * @param {string} file absolute path
 * @param {{maxFileBytes?:number, maxDepth?:number, maxAliasCount?:number, scope?:string, kind?:string}} [opts]
 */
export async function parseDefinitionFile(file, opts = {}) {
  const maxFileBytes = opts.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const scope = opts.scope ?? 'unknown';
  let buf;
  try {
    buf = await readFile(file);
  } catch (e) {
    return {
      ok: false,
      errors: [{ severity: 'error', code: 'DEF_PARSE', file, scope, message: `${file}：无法读取定义文件：${e.message}` }],
    };
  }
  if (buf.byteLength > maxFileBytes) {
    return {
      ok: false,
      errors: [{ severity: 'error', code: 'DEF_PARSE', file, scope, message: `${file}：定义文件过大（${buf.byteLength} 字节 > 上限 ${maxFileBytes} 字节）` }],
    };
  }
  const text = buf.toString('utf8');
  const ext = path.extname(file).toLowerCase();
  const parsed = parseDefinitionText(text, {
    file,
    format: ext === '.json' ? 'json' : 'yaml',
    maxFileBytes,
    maxDepth: opts.maxDepth,
    maxAliasCount: opts.maxAliasCount,
  });
  if (!parsed.ok) {
    return {
      ok: false,
      errors: parsed.errors.map((e) => ({ severity: 'error', code: e.code, file, scope, message: e.message })),
    };
  }
  return { ok: true, value: parsed.value, errors: [], sha256: createHash('sha256').update(buf).digest('hex'), byteLength: buf.byteLength };
}

export { sanitize };
