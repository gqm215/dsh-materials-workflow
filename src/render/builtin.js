/**
 * Built-in deterministic rendering for md and html (PR-09, spec §9.4.1 /
 * §9.7.2 / TEST-FMT-06 / TEST-CLEAN-01/02).
 *
 * Same draft + template + vars + policy => byte-identical output. The
 * engine writes the candidate and the final-map; the sidecar is the candidate
 * text itself (md) or deterministic visible text (html).
 */

import { sha256Hex } from '../extract/util.js';
import { buildTocMarkdown, extractMarkdownHeadings, markdownToHtml, validateMarkdownSupported } from './markdown.js';
import { convertDraftMarkers } from './citation.js';
import { htmlVisibleText, htmlSingleFileCheck } from './html.js';
import { buildTemplateVars, replaceTemplateVariables } from './template.js';
import { buildEngineFinalMap } from './final-map.js';
import { RENDER_ERROR_CODES, renderError } from './codes.js';

function templateText(template) {
  if (typeof template === 'string') return template;
  if (template && typeof template === 'object' && typeof template.content === 'string') return template.content;
  throw renderError(RENDER_ERROR_CODES.TEMPLATE_INVALID, 'renderMarkdownDocument/renderHtmlDocument 需要模板内容');
}

function templateMeta(template) {
  if (template && typeof template === 'object') {
    return {
      name: template.name ?? null,
      path: template.snapshotRel ?? template.path ?? null,
      source: template.source ?? null,
      sourcePath: template.sourcePathRel ?? null,
      sha256: template.sha256 ?? null,
    };
  }
  return null;
}

/**
 * Render the built-in markdown deliverable (draft + template).
 *
 * @param {{draft:string, template:string|{content:string, name?:string, snapshotRel?:string, sha256?:string}, templateName?:string, vars?:object, citationPolicy?:'references'|'none', externalLinks?:'forbid'|'allow', sources?:Array|object, extraReferences?:Array, title?:string}} args
 * @returns {{format:'md', adapter:'builtin-md', content:string, body:string, sidecarText:string, template:object|null, vars:object, headings:Array, toc:{markdown:string, html:null}, citations:Array, claims:Array, references:object, strippedMarkers:number}}
 */
export function renderMarkdownDocument({
  draft,
  template,
  templateName,
  vars = {},
  citationPolicy = 'references',
  externalLinks = 'forbid',
  sources,
  extraReferences,
  title,
} = {}) {
  const text = templateText(template);
  const tplName = templateName ?? template?.name ?? '';
  const conv = convertDraftMarkers({ draft, citationPolicy, sources, extraReferences });
  const body = conv.markdown;
  validateMarkdownSupported(body);
  const headings = extractMarkdownHeadings(body);
  const tocMarkdown = buildTocMarkdown(headings);
  const merged = buildTemplateVars({
    title: title ?? vars.title ?? '',
    audience: vars.audience ?? '',
    language: vars.language ?? '',
    presetTitle: vars.presetTitle ?? '',
    depth: vars.depth ?? '',
    granularity: vars.granularity ?? '',
    date: vars.date ?? '',
    content: body,
    toc: tocMarkdown,
  });
  const content = replaceTemplateVariables(text, merged, { format: 'md', name: tplName });
  if (content.includes('[[mw:')) {
    throw renderError(RENDER_ERROR_CODES.RENDER_UNSUPPORTED_CONTENT, '渲染后的 Markdown 仍含内部标记 [[mw:…]]，拒绝产出');
  }
  return {
    format: 'md',
    adapter: 'builtin-md',
    content,
    body,
    sidecarText: content,
    template: templateMeta(template),
    vars: merged,
    headings,
    toc: { markdown: tocMarkdown, html: null },
    citations: conv.citations,
    claims: conv.claims,
    references: conv.references,
    strippedMarkers: conv.strippedMarkers,
    externalLinks,
  };
}

/**
 * Render the built-in single-file HTML deliverable (draft -> HTML + inline
 * template CSS). No scripts, no external resources; images must be data URIs
 * in the template (markdown image syntax is unsupported by the subset).
 */
export function renderHtmlDocument({
  draft,
  template,
  templateName,
  vars = {},
  citationPolicy = 'references',
  externalLinks = 'forbid',
  sources,
  extraReferences,
  title,
} = {}) {
  const text = templateText(template);
  const tplName = templateName ?? template?.name ?? '';
  const conv = convertDraftMarkers({ draft, citationPolicy, sources, extraReferences });
  const body = conv.markdown;
  validateMarkdownSupported(body);
  const md = markdownToHtml(body, { validate: false });
  const merged = buildTemplateVars({
    title: title ?? vars.title ?? '',
    audience: vars.audience ?? '',
    language: vars.language ?? '',
    presetTitle: vars.presetTitle ?? '',
    depth: vars.depth ?? '',
    granularity: vars.granularity ?? '',
    date: vars.date ?? '',
    content: md.html,
    toc: md.tocHtml,
  });
  const html = replaceTemplateVariables(text, merged, { format: 'html', name: tplName });
  const single = htmlSingleFileCheck(html);
  if (!single.ok) {
    throw renderError(
      RENDER_ERROR_CODES.HTML_SINGLE_FILE_VIOLATION,
      `HTML 渲染结果不满足单文件/无脚本要求：${single.violations.map((v) => v.rule).join(', ')}`,
      { violations: single.violations },
    );
  }
  const sidecarText = htmlVisibleText(html);
  return {
    format: 'html',
    adapter: 'builtin-html',
    content: html,
    html,
    body,
    bodyHtml: md.html,
    sidecarText,
    template: templateMeta(template),
    vars: merged,
    headings: md.headings.map((h) => ({ level: h.level, text: h.text, id: h.id, line: h.line })),
    toc: { html: md.tocHtml, markdown: buildTocMarkdown(md.headings) },
    citations: conv.citations,
    claims: conv.claims,
    references: conv.references,
    strippedMarkers: conv.strippedMarkers,
    externalLinks,
  };
}

/**
 * Build the engine final-map for a completed md/html render result.
 * Candidate hash is computed from the rendered text (md) or HTML content.
 */
export function buildMapForRender({ render, runId, candidateFile, traceability, acceptanceExcerpts } = {}) {
  if (!render || (render.adapter !== 'builtin-md' && render.adapter !== 'builtin-html')) {
    throw renderError(RENDER_ERROR_CODES.INVALID_ARGUMENT, 'buildMapForRender 仅支持 builtin-md/builtin-html 的渲染结果');
  }
  const candidateSha256 = sha256Hex(render.content);
  return buildEngineFinalMap({
    adapter: render.adapter,
    runId,
    candidateFile,
    candidateSha256,
    candidateText: render.adapter === 'builtin-html' ? render.sidecarText : render.content,
    sidecarText: render.adapter === 'builtin-html' ? render.sidecarText : render.content,
    claims: render.claims,
    citations: render.citations,
    traceability,
    acceptanceExcerpts,
    headings: render.headings.map((h) => h.text),
  });
}
