/**
 * Template loading, validation, snapshots and whitelist variable replacement
 * (PR-09, spec §9.5 / REQ-FMT-07 / TEST-FMT-08).
 *
 * Resolution: workspace `<work>/templates/<name>.<ext>` overrides bundle
 * `<bundle>/templates/<name>.<ext>` as a whole file (no merging). Missing
 * md/html/tex templates -> TEMPLATE_MISSING; workspace override that is
 * invalid -> TEMPLATE_INVALID (never falls back). docx/pptx templates are
 * optional, workspace-only references for Office rendering.
 *
 * Variables are whitelist-only literal substitutions: no logic, loops,
 * conditionals or JS. HTML values are escaped; md inline values have line
 * breaks folded; tex templates are reference files and are never substituted.
 */

import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileAtomic } from '../fsx.js';
import { sha256Hex } from '../extract/util.js';
import { RENDER_ERROR_CODES, renderError } from './codes.js';
import { escapeHtml, scanHtmlSelfContained } from './html.js';

export const TEMPLATE_VARIABLES = Object.freeze([
  'title',
  'content',
  'toc',
  'audience',
  'language',
  'presetTitle',
  'depth',
  'granularity',
  'date',
]);

export const TEMPLATE_VARIABLE_SET = new Set(TEMPLATE_VARIABLES);

/** Default bundle templates directory (repo `templates/`). */
export const DEFAULT_BUNDLE_TEMPLATES_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'templates',
);

const FORMAT_EXT = Object.freeze({
  md: 'md',
  html: 'html',
  pdf: 'tex',
  tex: 'tex',
  docx: 'docx',
  pptx: 'pptx',
});

const TEMPLATE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Extension used by a template for a deliverable format. */
export function templateExtFor(format) {
  return FORMAT_EXT[format] ?? null;
}

function normalizeFormat(format) {
  if (format === 'tex') return 'pdf';
  return format;
}

/** Validate a template name from `--set template=<name>` (single path segment). */
export function validateTemplateName(name) {
  if (typeof name !== 'string' || !TEMPLATE_NAME_RE.test(name) || name.includes('..')) {
    throw renderError(
      RENDER_ERROR_CODES.TEMPLATE_INVALID,
      `模板名非法：${JSON.stringify(name)}（仅允许字母数字、点、下划线和连字符，不得含路径分隔符）`,
      { name },
    );
  }
  return name;
}

async function fileExists(file) {
  try {
    const st = await stat(file);
    return st.isFile();
  } catch {
    return false;
  }
}

/**
 * Resolve a template file without reading it.
 * @returns {Promise<{found:boolean, optional?:boolean, name:string, format:string, ext:string, source:'workspace'|'bundle'|null, sourcePath:string|null, path?:string}>}
 */
export async function resolveTemplate({ name, format, workspaceTemplatesDir, bundleTemplatesDir = DEFAULT_BUNDLE_TEMPLATES_DIR } = {}) {
  const fmt = normalizeFormat(format);
  const ext = templateExtFor(fmt);
  if (!ext) {
    throw renderError(RENDER_ERROR_CODES.TEMPLATE_INVALID, `未知的模板格式：${JSON.stringify(format)}`, { format });
  }
  validateTemplateName(name);
  const optional = ext === 'docx' || ext === 'pptx';
  const fileName = `${name}.${ext}`;
  if (workspaceTemplatesDir) {
    const wsPath = path.join(workspaceTemplatesDir, fileName);
    if (await fileExists(wsPath)) {
      return { found: true, name, format: fmt, ext, source: 'workspace', sourcePath: wsPath, path: wsPath };
    }
  }
  if (!optional) {
    const bundlePath = path.join(bundleTemplatesDir, fileName);
    if (await fileExists(bundlePath)) {
      return { found: true, name, format: fmt, ext, source: 'bundle', sourcePath: bundlePath, path: bundlePath };
    }
    throw renderError(
      RENDER_ERROR_CODES.TEMPLATE_MISSING,
      `模板缺失：${fileName}（未在工作区 templates/ 或内置模板中找到）`,
      { name, format: fmt, ext, expected: `templates/${fileName}`, workspaceTemplatesDir: workspaceTemplatesDir ?? null },
      { hint: '提供工作区 templates/<name>.<ext> 覆盖，或检查预设 template 名；不自动回退到其他模板' },
    );
  }
  return { found: false, optional: true, name, format: fmt, ext, source: null, sourcePath: null };
}

/**
 * Validate template variables (md/html only).
 * @returns {{variables:string[], unknown:string[]}}
 */
export function validateTemplateVariables(content, { format, name = '' } = {}) {
  const fmt = normalizeFormat(format);
  if (fmt === 'pdf' || fmt === 'tex') return { variables: [], unknown: [], skipped: true };
  const text = String(content ?? '');
  if (/\{%|%\}|<%=?|%>/.test(text)) {
    throw renderError(RENDER_ERROR_CODES.TEMPLATE_INVALID, `模板 ${name} 含逻辑/循环语法（{% %} / <% %>）；模板只支持白名单变量字面替换`, { name });
  }
  const variables = [];
  const unknown = [];
  const re = /\{\{([^{}]*)\}\}/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const raw = m[1].trim();
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(raw)) {
      throw renderError(RENDER_ERROR_CODES.TEMPLATE_INVALID, `模板 ${name} 存在非法变量占位符 {{${m[1]}}}`, {
        name,
        placeholder: m[0],
      });
    }
    if (!TEMPLATE_VARIABLE_SET.has(raw)) {
      unknown.push(raw);
      continue;
    }
    if (!variables.includes(raw)) variables.push(raw);
  }
  if (unknown.length > 0) {
    throw renderError(
      RENDER_ERROR_CODES.TEMPLATE_INVALID,
      `模板 ${name} 使用了不在白名单中的变量：${[...new Set(unknown)].join(', ')}（允许：${TEMPLATE_VARIABLES.join(', ')}）`,
      { name, unknown: [...new Set(unknown)], allowed: TEMPLATE_VARIABLES },
    );
  }
  // Any leftover `{{` or `}}` outside matched placeholders is malformed.
  const residual = text.replace(/\{\{[^{}]*\}\}/g, '');
  if (residual.includes('{{') || residual.includes('}}')) {
    throw renderError(RENDER_ERROR_CODES.TEMPLATE_INVALID, `模板 ${name} 存在未闭合或畸形的 {{ }} 占位符`, { name });
  }
  if (!variables.includes('content')) {
    throw renderError(RENDER_ERROR_CODES.TEMPLATE_INVALID, `模板 ${name} 缺少必需的 {{content}} 占位符`, { name, variables });
  }
  return { variables, unknown: [] };
}

/**
 * Validate template content for its format. Throws TEMPLATE_INVALID.
 * Returns `{ok:true, variables}` for md/html; `{ok:true, raw:true}` for tex/pdf.
 */
export function validateTemplate(content, { name = '', format } = {}) {
  const fmt = normalizeFormat(format);
  const text = String(content ?? '');
  if (text.trim() === '') {
    throw renderError(RENDER_ERROR_CODES.TEMPLATE_INVALID, `模板 ${name} 内容为空`, { name, format: fmt });
  }
  if (fmt === 'md' || fmt === 'html') {
    if (text.includes('[[mw:')) {
      throw renderError(RENDER_ERROR_CODES.TEMPLATE_INVALID, `模板 ${name} 不得包含内部标记 [[mw:…]]（模板是可信输入，但不得注入内部标记）`, { name, format: fmt });
    }
    const vars = validateTemplateVariables(text, { format: fmt, name });
    if (fmt === 'html') {
      const scan = scanHtmlSelfContained(text, { allowExternalLinks: true });
      if (!scan.ok) {
        throw renderError(
          RENDER_ERROR_CODES.TEMPLATE_INVALID,
          `HTML 模板 ${name} 违反单文件/无脚本规则：${scan.violations.map((v) => `${v.rule}(${v.kind})`).join(', ')}`,
          { name, violations: scan.violations },
        );
      }
    }
    return { ok: true, variables: vars.variables, format: fmt };
  }
  if (fmt === 'pdf' || fmt === 'tex') {
    // Reference-only skeleton: no variable substitution, no HTML rules.
    return { ok: true, raw: true, variables: [], format: 'pdf' };
  }
  // docx/pptx binary templates are validated by presence/hash only.
  return { ok: true, variables: [], format: fmt };
}

/**
 * Read + validate a template from an explicit path (used for workspace
 * overrides in tests and by snapshotTemplate).
 */
export async function loadTemplateFile({ filePath, name, format }) {
  const fmt = normalizeFormat(format);
  let bytes;
  try {
    bytes = await readFile(filePath);
  } catch (err) {
    throw renderError(RENDER_ERROR_CODES.TEMPLATE_MISSING, `模板文件无法读取：${filePath}（${err.code ?? err.message}）`, {
      name,
      format: fmt,
      path: filePath,
    });
  }
  if (fmt === 'docx' || fmt === 'pptx') {
    return { bytes, content: null, sha256: null };
  }
  let content;
  try {
    content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw renderError(RENDER_ERROR_CODES.TEMPLATE_INVALID, `模板 ${name} 不是合法的 UTF-8 文本（编码错误）`, { name, format: fmt, path: filePath });
  }
  if (content.charCodeAt(0) === 0xfeff) content = content.slice(1);
  validateTemplate(content, { name, format: fmt });
  return { bytes, content };
}

/**
 * Resolve + validate + snapshot a template into `.workflow/templates/`.
 *
 * @param {{name:string, format:string, workspaceTemplatesDir?:string, bundleTemplatesDir?:string, snapshotDir:string, snapshotRelBase?:string}} args
 * @returns {Promise<{found:boolean, optional?:boolean, name:string, format:string, ext:string, source?:'workspace'|'bundle', sourcePath?:string, sourcePathRel?:string, snapshotPath?:string, snapshotRel?:string, sha256?:string, content?:string|null, bytes?:Buffer}>}
 */
export async function snapshotTemplate({
  name,
  format,
  workspaceTemplatesDir,
  bundleTemplatesDir = DEFAULT_BUNDLE_TEMPLATES_DIR,
  snapshotDir,
  snapshotRelBase = '.workflow/templates',
}) {
  const resolved = await resolveTemplate({ name, format, workspaceTemplatesDir, bundleTemplatesDir });
  if (!resolved.found) return resolved;
  const loaded = await loadTemplateFile({ filePath: resolved.sourcePath, name, format: resolved.format });
  const sha256 = sha256Hex(loaded.bytes);
  const snapshotPath = path.join(snapshotDir, `${name}.${resolved.ext}`);
  await writeFileAtomic(snapshotPath, loaded.bytes);
  const snapshotRel = `${snapshotRelBase}/${name}.${resolved.ext}`;
  const sourcePathRel =
    resolved.source === 'workspace' ? `workspace:templates/${name}.${resolved.ext}` : `bundle:templates/${name}.${resolved.ext}`;
  return {
    ...resolved,
    snapshotPath,
    snapshotRel,
    sourcePathRel,
    sha256,
    content: loaded.content,
    bytes: loaded.bytes,
  };
}

/** Template reference recorded in render.json (`template:{name,path,sha256}` + provenance). */
export function templateRecord(snapshot) {
  if (!snapshot || !snapshot.found) return null;
  return {
    name: snapshot.name,
    path: snapshot.snapshotRel ?? `.workflow/templates/${snapshot.name}.${snapshot.ext}`,
    sha256: snapshot.sha256,
    source: snapshot.source ?? null,
    sourcePath: snapshot.sourcePathRel ?? null,
  };
}

/** Fill every whitelisted variable with '' and coerce values to strings. */
export function buildTemplateVars(partial = {}) {
  const out = {};
  for (const key of TEMPLATE_VARIABLES) out[key] = partial[key] === undefined || partial[key] === null ? '' : String(partial[key]);
  return out;
}

/** md inline escaping for non-content variables: fold line breaks / whitespace. */
export function inlineEscapeMd(value) {
  return String(value ?? '')
    .replace(/\r\n?|\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function valueForVariable(name, vars, format) {
  if (!TEMPLATE_VARIABLE_SET.has(name)) {
    throw renderError(RENDER_ERROR_CODES.TEMPLATE_INVALID, `模板替换遇到未知变量：{{${name}}}`, { variable: name });
  }
  const value = vars[name] === undefined || vars[name] === null ? '' : String(vars[name]);
  if (name === 'content' || name === 'toc') return value;
  if (format === 'html') return escapeHtml(value);
  if (format === 'md') return inlineEscapeMd(value);
  return value;
}

/**
 * Single-pass whitelist literal substitution.
 * `content` and `toc` are inserted raw (already controlled md/html); all
 * other values are escaped for the target format. Never rescans inserted
 * values. tex/pdf templates are returned unchanged (reference files).
 */
export function replaceTemplateVariables(content, vars, { format, name = '' } = {}) {
  const fmt = normalizeFormat(format);
  if (fmt === 'pdf' || fmt === 'tex') return String(content ?? '');
  const merged = buildTemplateVars(vars);
  return String(content ?? '').replace(/\{\{([^{}]*)\}\}/g, (m, rawName) => {
    const varName = rawName.trim();
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(varName) || !TEMPLATE_VARIABLE_SET.has(varName)) {
      throw renderError(RENDER_ERROR_CODES.TEMPLATE_INVALID, `模板 ${name} 含未知变量 {{${rawName}}}`, { name, variable: varName });
    }
    return valueForVariable(varName, merged, fmt);
  });
}

/** Alias used by renderers. */
export function renderTemplate(content, vars, options = {}) {
  return replaceTemplateVariables(content, vars, options);
}
