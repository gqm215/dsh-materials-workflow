/**
 * Deterministic Markdown subset -> HTML conversion for built-in rendering
 * (PR-09, spec §9.4.1 / TEST-FMT-06).
 *
 * Supported: ATX headings, paragraphs, unordered/ordered lists, pipe tables,
 * fenced code blocks, blockquotes, horizontal rules, inline strong/em/code
 * and links.
 *
 * Explicitly unsupported (throws RENDER_UNSUPPORTED_CONTENT with the 1-based
 * source line): raw HTML, images (relative/external), math blocks (`$$`,
 * `\[`), HTML comments/declarations. Inline code spans are exempt.
 */

import { RENDER_ERROR_CODES, renderError } from './codes.js';
import { escapeHtml } from './html.js';

const HEADING_RE = /^( {0,3})(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\s`]*)[ \t]*$/;
const UL_RE = /^ {0,3}[-*+][ \t]+(.*)$/;
const OL_RE = /^ {0,3}\d{1,9}[.)][ \t]+(.*)$/;
const HR_RE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const BQ_RE = /^ {0,3}>[ \t]?(.*)$/;

function stripInlineCode(line) {
  return String(line).replace(/`[^`]*`/g, '``');
}

/**
 * Validate that markdown only uses the supported subset. Throws
 * RENDER_UNSUPPORTED_CONTENT with `{line, construct, snippet}` details.
 */
export function validateMarkdownSupported(markdown) {
  const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n');
  let inFence = false;
  let fenceMarker = '';
  let fenceLen = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const lineNo = i + 1;
    const fence = FENCE_RE.exec(raw);
    if (inFence) {
      if (fence && fence[1][0] === fenceMarker && fence[1].length >= fenceLen && fence[2] === '') {
        inFence = false;
      }
      continue;
    }
    if (fence) {
      inFence = true;
      fenceMarker = fence[1][0];
      fenceLen = fence[1].length;
      continue;
    }
    const probe = stripInlineCode(raw);
    const fail = (construct) => {
      throw renderError(
        RENDER_ERROR_CODES.RENDER_UNSUPPORTED_CONTENT,
        `Markdown 第 ${lineNo} 行包含渲染器不支持的内容：${construct}`,
        { line: lineNo, construct, snippet: raw.trim().slice(0, 100) },
      );
    };
    if (/<!--/.test(probe) || /<!\[CDATA\[/.test(probe) || /<![A-Za-z]/.test(probe)) fail('原始 HTML（注释/声明）');
    const tag = /<\/?[A-Za-z][A-Za-z0-9:-]*(?:\s[^<>]*)?\/?>/.exec(probe);
    if (tag) fail(`原始 HTML（${tag[0].slice(0, 40)}）`);
    if (/!\[[^\]]*\]\([^)]*\)/.test(probe)) fail('图片语法（不支持相对/外链图片）');
    if (/\$\$/.test(probe)) fail('数学块（$$）');
    if (/^[ \t]*\\\[/.test(probe) || /\\\]/.test(probe)) fail('数学块（\\[ … \\]）');
  }
  return true;
}

/** Strip inline markdown markers for TOC/heading text. */
export function stripInlineMarkdown(text) {
  return String(text ?? '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*\n]+)\*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function inlineHtml(text) {
  const codes = [];
  let out = String(text ?? '').replace(/`([^`]+)`/g, (m, code) => {
    codes.push(code);
    return `\u0000C${codes.length - 1}\u0000`;
  });
  out = escapeHtml(out);
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label, url) => {
    const href = url.replace(/&amp;/g, '&');
    if (/^(?:javascript|vbscript|data:text\/html)/i.test(href)) return m;
    if (!/^(?:https?:|mailto:|#)/i.test(href) && /^[a-z][a-z0-9+.-]*:/i.test(href)) return m;
    return `<a href="${url}">${label}</a>`;
  });
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  out = out.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
  out = out.replace(/(^|[\s(（])_([^_\n]+)_(?=[\s).,;:!?，。；：！？）]|$)/g, '$1<em>$2</em>');
  out = out.replace(/\u0000C(\d+)\u0000/g, (m, idx) => `<code>${escapeHtml(codes[Number(idx)])}</code>`);
  return out;
}

function splitTableRow(line) {
  let s = String(line).trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = [];
  let cur = '';
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === '\\' && s[i + 1] === '|') {
      cur += '|';
      i += 1;
    } else if (ch === '|') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function isTableSeparator(line) {
  if (!line || !line.includes('|') && !/^[ \t]*:?-{3,}/.test(line)) return false;
  const cells = splitTableRow(line);
  return cells.length >= 1 && cells.every((c) => /^:?-{3,}:?$/.test(c));
}

function isTableStart(lines, i) {
  if (i + 1 >= lines.length) return false;
  if (!lines[i].includes('|')) return false;
  return isTableSeparator(lines[i + 1]);
}

/** Extract markdown headings (outside fenced code) with raw line text. */
export function extractMarkdownHeadings(markdown) {
  const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let inFence = false;
  let fenceMarker = '';
  let fenceLen = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const fence = FENCE_RE.exec(raw);
    if (inFence) {
      if (fence && fence[1][0] === fenceMarker && fence[1].length >= fenceLen) inFence = false;
      continue;
    }
    if (fence) {
      inFence = true;
      fenceMarker = fence[1][0];
      fenceLen = fence[1].length;
      continue;
    }
    const h = HEADING_RE.exec(raw);
    if (h && h[3].trim() !== '') {
      out.push({ level: h[2].length, text: stripInlineMarkdown(h[3]), raw: raw.trim(), line: i + 1 });
    }
  }
  return out;
}

function isReferencesHeading(text) {
  return /^(参考文献|参考来源)$/.test(String(text ?? '').trim());
}

/** TOC as nested-free deterministic HTML list for `{{toc}}` (references heading excluded). */
export function buildTocHtml(headings, { maxLevel = 3 } = {}) {
  const items = (headings ?? []).filter((h) => h.level <= maxLevel && !isReferencesHeading(h.text));
  if (items.length === 0) return '';
  const lis = items
    .map((h) => `<li class="toc-level-${h.level}"><a href="#${h.id}">${escapeHtml(h.text)}</a></li>`)
    .join('');
  return `<ul class="toc">${lis}</ul>`;
}

/** TOC as markdown bullet list for md templates (references heading excluded). */
export function buildTocMarkdown(headings, { maxLevel = 3 } = {}) {
  const items = (headings ?? []).filter((h) => h.level <= maxLevel && !isReferencesHeading(h.text));
  if (items.length === 0) return '';
  return items.map((h) => `${'  '.repeat(Math.max(0, h.level - 1))}- ${h.text}`).join('\n');
}

function renderBlocks(lines, state, options) {
  let html = '';
  let i = 0;
  const { idPrefix = 'sec', maxLevel = 3 } = options;
  const flushParagraph = (paraLines) => {
    if (paraLines.length === 0) return '';
    return `<p>${inlineHtml(paraLines.join('\n'))}</p>`;
  };
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === '') {
      i += 1;
      continue;
    }
    // Fenced code
    const fence = FENCE_RE.exec(line);
    if (fence) {
      const marker = fence[1][0];
      const minLen = fence[1].length;
      const lang = fence[2] || '';
      const codeLines = [];
      i += 1;
      while (i < lines.length) {
        const close = FENCE_RE.exec(lines[i]);
        if (close && close[1][0] === marker && close[1].length >= minLen && close[2] === '') {
          i += 1;
          break;
        }
        codeLines.push(lines[i]);
        i += 1;
      }
      html += `<pre><code${lang ? ` class="language-${escapeHtml(lang)}"` : ''}>${escapeHtml(codeLines.join('\n'))}</code></pre>`;
      continue;
    }
    // ATX heading
    const heading = HEADING_RE.exec(line);
    if (heading && heading[3].trim() !== '') {
      state.headingSeq += 1;
      const id = `${idPrefix}-${state.headingSeq}`;
      const level = heading[2].length;
      const text = stripInlineMarkdown(heading[3]);
      state.headings.push({ level, text, id, line: i + 1 });
      html += `<h${level} id="${id}">${inlineHtml(heading[3])}</h${level}>`;
      i += 1;
      continue;
    }
    // Horizontal rule
    if (HR_RE.test(line)) {
      html += '<hr>';
      i += 1;
      continue;
    }
    // Blockquote (recursive)
    if (BQ_RE.test(line)) {
      const inner = [];
      while (i < lines.length) {
        const m = BQ_RE.exec(lines[i]);
        if (!m) break;
        inner.push(m[1]);
        i += 1;
      }
      html += `<blockquote>${renderBlocks(inner, state, options)}</blockquote>`;
      continue;
    }
    // Table
    if (isTableStart(lines, i)) {
      const header = splitTableRow(lines[i]);
      const sep = splitTableRow(lines[i + 1]);
      i += 2;
      const bodyRows = [];
      while (i < lines.length && lines[i].trim() !== '' && lines[i].includes('|') && !HEADING_RE.test(lines[i])) {
        bodyRows.push(splitTableRow(lines[i]));
        i += 1;
      }
      const aligns = sep.map((c) => {
        const l = c.startsWith(':');
        const r = c.endsWith(':');
        return l && r ? 'center' : r ? 'right' : l ? 'left' : null;
      });
      const cell = (tag, text, idx) => {
        const align = aligns[idx] ? ` style="text-align:${aligns[idx]}"` : '';
        return `<${tag}${align}>${inlineHtml(text)}</${tag}>`;
      };
      const width = Math.max(header.length, ...bodyRows.map((r) => r.length), 1);
      let table = '<table><thead><tr>';
      for (let c = 0; c < width; c += 1) table += cell('th', header[c] ?? '', c);
      table += '</tr></thead><tbody>';
      for (const row of bodyRows) {
        table += '<tr>';
        for (let c = 0; c < width; c += 1) table += cell('td', row[c] ?? '', c);
        table += '</tr>';
      }
      table += '</tbody></table>';
      html += table;
      continue;
    }
    // Lists (flat; indentation does not create nested lists)
    const ul = UL_RE.exec(line);
    const ol = OL_RE.exec(line);
    if (ul || ol) {
      const ordered = Boolean(ol);
      const items = [];
      while (i < lines.length) {
        const cur = lines[i];
        const m = ordered ? OL_RE.exec(cur) : UL_RE.exec(cur);
        if (m) {
          items.push(m[1].trim());
          i += 1;
          continue;
        }
        if (cur.trim() === '' || HEADING_RE.test(cur) || FENCE_RE.test(cur) || HR_RE.test(cur) || BQ_RE.test(cur) || isTableStart(lines, i)) break;
        // continuation line of the previous item
        items[items.length - 1] += ` ${cur.trim()}`;
        i += 1;
      }
      const tag = ordered ? 'ol' : 'ul';
      html += `<${tag}>${items.map((t) => `<li>${inlineHtml(t)}</li>`).join('')}</${tag}>`;
      continue;
    }
    // Paragraph: collect until a blank line or another block construct.
    const para = [];
    while (i < lines.length) {
      const cur = lines[i];
      if (cur.trim() === '') break;
      if (HEADING_RE.test(cur) || FENCE_RE.test(cur) || HR_RE.test(cur) || BQ_RE.test(cur) || UL_RE.test(cur) || OL_RE.test(cur) || isTableStart(lines, i)) break;
      para.push(cur);
      i += 1;
    }
    if (para.length > 0) html += flushParagraph(para);
    else i += 1;
  }
  void maxLevel;
  return html;
}

/**
 * Convert supported markdown to an HTML fragment.
 * @returns {{html:string, headings:Array<{level:number,text:string,id:string,line:number}>, tocHtml:string, tocMarkdown:string}}
 */
export function markdownToHtml(markdown, { validate = true, idPrefix = 'sec', maxLevel = 3 } = {}) {
  const normalized = String(markdown ?? '').replace(/\r\n?/g, '\n');
  if (validate) validateMarkdownSupported(normalized);
  const state = { headingSeq: 0, headings: [] };
  const html = renderBlocks(normalized.split('\n'), state, { idPrefix, maxLevel });
  return {
    html,
    headings: state.headings,
    tocHtml: buildTocHtml(state.headings, { maxLevel }),
    tocMarkdown: buildTocMarkdown(state.headings, { maxLevel }),
  };
}

export { inlineHtml };
