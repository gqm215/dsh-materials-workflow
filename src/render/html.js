/**
 * HTML helpers for the built-in single-file renderer (PR-09, spec §9.4.1 /
 * §9.7 / `html-single-file`).
 *
 * - `escapeHtml` for template variable values.
 * - `htmlVisibleText`: deterministic visible-text extraction used as the
 *   sidecar for html candidates and for clean scanning.
 * - `scanHtmlSelfContained`: detects external resources, scripts, iframes,
 *   forms, CSS imports/url(), non-data images and records external <a href>.
 *   No external network access is ever performed; this is a static scanner.
 */

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
  middot: '·',
  times: '×',
  copy: '©',
  reg: '®',
};

export function decodeHtmlEntities(text) {
  return String(text ?? '').replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z][A-Za-z0-9]*);/g, (m, ent) => {
    if (ent.startsWith('#x') || ent.startsWith('#X')) {
      const cp = Number.parseInt(ent.slice(2), 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    }
    if (ent.startsWith('#')) {
      const cp = Number.parseInt(ent.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    }
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, ent) ? NAMED_ENTITIES[ent] : m;
  });
}

const BLOCK_CLOSE_RE =
  /<\/(?:p|div|h[1-6]|li|tr|blockquote|pre|section|article|header|footer|main|nav|table|ul|ol|dl|dt|dd|figure|figcaption|aside|details|summary|address|fieldset|legend|title)\s*>/gi;

/**
 * Extract deterministic visible text from an HTML document.
 *
 * Script/style/comment content is removed; block boundaries become blank
 * lines (`\n\n`), `<br>`/`<li>`/`<tr>` boundaries become newlines. The
 * `<title>` is prepended (visible-text consumers/clean should see it too).
 */
export function htmlVisibleText(html, { includeTitle = true } = {}) {
  let src = String(html ?? '');
  src = src.replace(/<!--[\s\S]*?-->/g, ' ');
  src = src.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '\n\n');
  src = src.replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, '\n\n');
  src = src.replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript\s*>/gi, '\n\n');
  let title = '';
  src = src.replace(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/gi, (m, inner) => {
    if (!title) title = decodeHtmlEntities(inner.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    return '\n\n';
  });
  src = src.replace(/<br\s*\/?>/gi, '\n');
  src = src.replace(/<hr\b[^>]*\/?>/gi, '\n\n');
  src = src.replace(/<li\b[^>]*>/gi, '\n');
  src = src.replace(/<tr\b[^>]*>/gi, '\n');
  src = src.replace(/<(?:td|th)\b[^>]*>/gi, ' ');
  src = src.replace(BLOCK_CLOSE_RE, '\n\n');
  src = src.replace(/<[^>]+>/g, '');
  let text = decodeHtmlEntities(src);
  text = text.replace(/\r\n?/g, '\n');
  // Normalise horizontal whitespace per line, drop trailing spaces, collapse
  // runs of blank lines to one blank line.
  text = text
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v\u00a0]+/g, ' ').trim())
    .join('\n');
  text = text.replace(/\n{3,}/g, '\n\n').replace(/^\n+/, '').replace(/\n+$/, '');
  if (includeTitle && title) {
    const bodyHasTitle = text.split('\n').some((l) => l.trim() === title);
    if (!bodyHasTitle) text = text ? `${title}\n\n${text}` : title;
  }
  return text;
}

/* -------------------------------------------------------------------------- */
/* Self-contained HTML scanner (§9.4.1 / html-single-file)                    */
/* -------------------------------------------------------------------------- */

const FORBIDDEN_TAGS = new Set([
  'iframe',
  'object',
  'embed',
  'video',
  'audio',
  'source',
  'track',
  'form',
  'base',
  'link',
  'frame',
  'frameset',
  'applet',
  'portal',
]);

const URL_ATTRS = new Set(['src', 'poster', 'data', 'background', 'action', 'formaction']);
const TAG_RE = /<([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/g;
const ATTR_RE = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;

function parseAttrs(attrText) {
  const attrs = [];
  ATTR_RE.lastIndex = 0;
  let m;
  while ((m = ATTR_RE.exec(attrText)) !== null) {
    attrs.push({ name: m[1].toLowerCase(), value: m[2] ?? m[3] ?? m[4] ?? '' });
  }
  return attrs;
}

function isDataUri(value, { imageOnly = false } = {}) {
  const v = String(value ?? '').trim();
  if (imageOnly) return /^data:image\/[a-z0-9.+-]+[;,]/i.test(v);
  return /^data:/i.test(v);
}

function scanCssUrls(css, add) {
  const stripped = String(css ?? '').replace(/\/\*[\s\S]*?\*\//g, ' ');
  let m;
  const urlRe = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)/gi;
  while ((m = urlRe.exec(stripped)) !== null) {
    const value = (m[1] ?? m[2] ?? m[3] ?? '').trim();
    if (value === '') {
      add.ref('CSS_EMPTY_URL', 'css-url', value);
    } else if (!isDataUri(value)) {
      add.ref('HTML_EXTERNAL_RESOURCE', 'css-url', value);
    }
  }
  const importRe = /@import\b[^;]*;?/gi;
  while ((m = importRe.exec(stripped)) !== null) {
    add.ref('HTML_CSS_IMPORT', 'css-import', m[0].trim().slice(0, 120));
  }
}

/**
 * Statically validate that an HTML document is self-contained and script-free.
 *
 * @param {string} html
 * @param {{allowExternalLinks?: boolean}} [options]
 * @returns {{ok:boolean, violations:Array<{rule:string, kind:string, value:string}>, externalRefs:Array, scripts:Array, images:{count:number,dataUri:number,external:number}, externalLinks:Array<{href:string}>}}
 */
export function scanHtmlSelfContained(html, { allowExternalLinks = true } = {}) {
  const raw = String(html ?? '');
  const violations = [];
  const externalRefs = [];
  const scripts = [];
  const externalLinks = [];
  const images = { count: 0, dataUri: 0, external: 0 };
  const add = {
    ref(rule, kind, value) {
      const v = { rule, kind, value: String(value ?? '').slice(0, 200) };
      violations.push(v);
      externalRefs.push(v);
    },
    script(rule, kind, value) {
      const v = { rule, kind, value: String(value ?? '').slice(0, 200) };
      violations.push(v);
      scripts.push(v);
    },
  };
  if (raw.trim() === '') {
    return { ok: false, violations: [{ rule: 'HTML_EMPTY', kind: 'document', value: '' }], externalRefs, scripts, images, externalLinks };
  }
  // Strip comments (their content is not executed/rendered); clean scans raw separately.
  const htmlNoComments = raw.replace(/<!--[\s\S]*?-->/g, ' ');

  // <style> blocks: check CSS urls/imports, then remove content from tag scan.
  let styleContent = '';
  htmlNoComments.replace(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi, (m, inner) => {
    styleContent += `${inner}\n`;
    return ' ';
  });
  if (styleContent) scanCssUrls(styleContent, add);

  // <script> in any form (inline or src) is forbidden.
  const scriptRe = /<script\b([^>]*)>/gi;
  let sm;
  while ((sm = scriptRe.exec(htmlNoComments)) !== null) add.script('HTML_SCRIPT', 'script', `<script${sm[1]}>`);

  // Event handler attributes and javascript: URLs anywhere.
  const handlerRe = /\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
  let hm;
  while ((hm = handlerRe.exec(htmlNoComments)) !== null) add.script('HTML_INLINE_HANDLER', 'inline-handler', hm[0].trim().slice(0, 120));
  const jsUrlRe = /(?:href|src|action|xlink:href)\s*=\s*(?:"\s*javascript:[^"]*"|'\s*javascript:[^']*'|javascript:[^\s>]+)/gi;
  let jm;
  while ((jm = jsUrlRe.exec(htmlNoComments)) !== null) add.script('HTML_JS_URL', 'javascript-url', jm[0].trim().slice(0, 120));

  // <meta http-equiv="refresh">.
  const metaRe = /<meta\b([^>]*)>/gi;
  let mm;
  while ((mm = metaRe.exec(htmlNoComments)) !== null) {
    const attrs = parseAttrs(mm[1]);
    const httpEquiv = attrs.find((a) => a.name === 'http-equiv');
    if (httpEquiv && /refresh/i.test(httpEquiv.value)) {
      add.ref('HTML_META_REFRESH', 'meta-refresh', mm[0].slice(0, 120));
    }
  }

  // Tag + attribute scan.
  TAG_RE.lastIndex = 0;
  let m;
  while ((m = TAG_RE.exec(htmlNoComments)) !== null) {
    const tag = m[1].toLowerCase();
    const attrText = m[2] ?? '';
    if (tag === 'script') continue; // already reported
    if (FORBIDDEN_TAGS.has(tag)) {
      add.ref('HTML_EXTERNAL_RESOURCE', `tag:${tag}`, `<${tag}>`);
    }
    const attrs = parseAttrs(attrText);
    for (const a of attrs) {
      if (a.name === 'srcdoc') {
        add.ref('HTML_EXTERNAL_RESOURCE', 'srcdoc', `<${tag} srcdoc>`);
        continue;
      }
      if (a.name === 'srcset') {
        add.ref('HTML_EXTERNAL_RESOURCE', 'srcset', a.value.slice(0, 120));
        continue;
      }
      if (a.name === 'style') {
        scanCssUrls(a.value, add);
        continue;
      }
      if (URL_ATTRS.has(a.name)) {
        const value = a.value.trim();
        if (value === '' || isDataUri(value)) {
          if (tag === 'img' && a.name === 'src') {
            // handled below for img count
          }
          continue;
        }
        if (tag === 'img' && a.name === 'src') continue; // handled below
        add.ref('HTML_EXTERNAL_RESOURCE', `${tag}[${a.name}]`, value);
        continue;
      }
      if (a.name === 'href' || a.name === 'xlink:href') {
        const value = a.value.trim();
        if (/^(?:javascript|vbscript|data:text\/html)/i.test(value)) {
          add.script('HTML_JS_URL', 'href', value.slice(0, 120));
          continue;
        }
        if (tag === 'a') {
          if (value === '' || value.startsWith('#')) continue;
          externalLinks.push({ href: value });
          if (!allowExternalLinks) add.ref('HTML_EXTERNAL_LINK', 'a[href]', value);
          continue;
        }
        if (tag === 'link' || tag === 'base') continue; // forbidden tag already reported
        if (tag !== 'a' && /^[a-z][a-z0-9+.-]*:/i.test(value)) {
          add.ref('HTML_EXTERNAL_RESOURCE', `${tag}[${a.name}]`, value);
        }
        continue;
      }
    }
    if (tag === 'img') {
      images.count += 1;
      const src = attrs.find((a) => a.name === 'src')?.value?.trim() ?? '';
      if (src === '') {
        images.external += 1;
        add.ref('HTML_EXTERNAL_IMAGE', 'img[src]', '(missing src)');
      } else if (isDataUri(src, { imageOnly: true })) {
        images.dataUri += 1;
      } else {
        images.external += 1;
        add.ref('HTML_EXTERNAL_IMAGE', 'img[src]', src);
      }
    }
  }

  return {
    ok: violations.length === 0,
    violations,
    externalRefs,
    scripts,
    images,
    externalLinks,
  };
}

/**
 * `html-single-file` check result (spec §6.4.1 scope shape + failures).
 */
export function htmlSingleFileCheck(html) {
  const res = scanHtmlSelfContained(html, { allowExternalLinks: true });
  const failures = res.violations.map((v) => ({
    code: 'HTML_SINGLE_FILE_VIOLATION',
    rule: v.rule,
    detail: `${v.rule}（${v.kind}）：${v.value}`,
    value: v.value,
  }));
  return {
    ok: res.ok,
    scope: {
      externalRefs: res.externalRefs,
      scripts: res.scripts,
      images: res.images,
      externalLinks: res.externalLinks,
    },
    violations: res.violations,
    failures,
  };
}
