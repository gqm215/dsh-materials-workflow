/**
 * Text / file built-in checks: min-chars, required-sections, file-min-bytes,
 * json-gate, forbidden-patterns, internal-markers-valid, clean-deliverable,
 * citation-policy, html-single-file (spec §6.4.1, §9.7).
 */

import { stat } from 'node:fs/promises';
import { MaterialsError } from '../../errors.js';
import { getPath, normalizeHeading, normalizeText } from '../../run/util.js';
import {
  candidateInfo,
  candidateRel,
  claimsInfo,
  effectiveAdapter,
  fail,
  failure,
  finalMapInfo,
  headingsFromText,
  keyClaimIds,
  ok,
  paramFile,
  readJsonSafe,
  readText,
  runRel,
  sidecarInfo,
} from './helpers.js';

function configError(message, details) {
  return new MaterialsError('CHECK_CONFIG_ERROR', { message, details });
}

function resolveIntParam(ctx, params, { direct, field, label }) {
  if (params?.[direct] !== undefined) {
    if (!Number.isInteger(params[direct])) throw configError(`${label} 的 ${direct} 必须是已解析整数（收到 ${JSON.stringify(params[direct])}）`);
    return params[direct];
  }
  if (typeof params?.[field] === 'string') {
    const reqField = params[field];
    const allowed = {
      'deliverable.minChars': ['deliverable.minChars'],
      'deliverable.minBytes': ['deliverable.minBytes'],
    };
    if (!allowed[reqField] || !allowed[reqField].includes(reqField)) {
      throw configError(`${label} 的 requirementField 未知：${reqField}`);
    }
    const value = getPath(ctx.requirement, reqField);
    if (!Number.isInteger(value)) throw configError(`${label} 的 requirementField ${reqField} 不是整数（收到 ${JSON.stringify(value)}）`);
    return value;
  }
  throw configError(`${label} 缺少 min/requirementField（配置错误即失败，绝不默认通过）`);
}

export async function minChars(ctx, params = {}) {
  const rel = paramFile(ctx, params);
  if (!rel) throw configError('min-chars 缺少 file');
  const min = resolveIntParam(ctx, params, { direct: 'min', field: 'requirementField', label: 'min-chars' });
  const abs = runRel(ctx, rel);
  if (!abs) throw configError(`min-chars 的 file 路径非法：${rel}`);
  const text = await readText(abs);
  if (text === null) {
    return fail({ examined: 0, chars: 0, min, file: rel }, [failure('FILE_MISSING', `文件不存在或不可读：${rel}`)]);
  }
  const chars = normalizeText(text).replace(/\s/g, '').length;
  const scope = { examined: chars, chars, min, file: rel };
  if (chars < min) {
    return fail(scope, [failure('MIN_CHARS_NOT_MET', `${rel} 去空白字符数 ${chars} < 下限 ${min}`)]);
  }
  return ok(scope);
}

export async function requiredSections(ctx, params = {}) {
  const rel = paramFile(ctx, params);
  if (!rel) throw configError('required-sections 缺少 file');
  let sections;
  if (Array.isArray(params.sections)) sections = params.sections;
  else if (typeof params.requirementField === 'string') {
    if (params.requirementField !== 'deliverable.structure') throw configError(`required-sections 的 requirementField 未知：${params.requirementField}`);
    sections = getPath(ctx.requirement, params.requirementField);
  } else {
    throw configError('required-sections 缺少 sections/requirementField');
  }
  if (!Array.isArray(sections)) throw configError('required-sections 的 sections 必须是数组');
  if (sections.length === 0) {
    if (params.allowEmpty === true) {
      return ok({ examined: 0, found: 0, missing: [], emptyReason: params.emptyReason ?? 'sections 显式允许为空' }, undefined, { allowEmpty: true });
    }
    return fail({ examined: 0, found: 0, missing: [], file: rel }, [failure('SECTIONS_EMPTY', 'required-sections 的 sections 为空（未声明 allowEmpty+理由时为失败）')]);
  }
  const abs = runRel(ctx, rel);
  if (!abs) throw configError(`required-sections 的 file 路径非法：${rel}`);
  const text = await readText(abs);
  if (text === null) return fail({ examined: 0, found: 0, missing: sections, file: rel }, [failure('FILE_MISSING', `文件不存在或不可读：${rel}`)]);
  const headings = headingsFromText(text);
  const found = [];
  const missing = [];
  for (const section of sections) {
    const norm = normalizeHeading(section);
    if (headings.has(norm)) found.push(section);
    else missing.push(section);
  }
  const scope = { examined: sections.length, found, missing, file: rel };
  if (missing.length > 0) {
    return fail(scope, missing.map((m) => failure('SECTION_MISSING', `缺少 Markdown/HTML 标题：${m}`)));
  }
  return ok(scope);
}

export async function fileMinBytes(ctx, params = {}) {
  const rel = paramFile(ctx, params);
  if (!rel) throw configError('file-min-bytes 缺少 file');
  const min = resolveIntParam(ctx, params, { direct: 'min', field: 'requirementField', label: 'file-min-bytes' });
  const abs = runRel(ctx, rel);
  if (!abs) throw configError(`file-min-bytes 的 file 路径非法：${rel}`);
  let info;
  try {
    info = await stat(abs);
  } catch {
    info = null;
  }
  if (!info || !info.isFile()) {
    return fail({ examined: 0, bytes: 0, min, file: rel }, [failure('FILE_MISSING', `文件不存在或不是普通文件：${rel}`)]);
  }
  const scope = { examined: 1, bytes: info.size, min, file: rel };
  if (info.size < min) return fail(scope, [failure('MIN_BYTES_NOT_MET', `${rel} 字节数 ${info.size} < 下限 ${min}`)]);
  return ok(scope);
}

function deepEqualValue(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

export async function jsonGate(ctx, params = {}) {
  const rel = paramFile(ctx, params);
  if (!rel) throw configError('json-gate 缺少 file');
  const hasEquals = params.equals && typeof params.equals === 'object';
  const nonEmpty = Array.isArray(params.nonEmpty) ? params.nonEmpty : null;
  const emptyArray = Array.isArray(params.emptyArray) ? params.emptyArray : null;
  if (!hasEquals && !nonEmpty && !emptyArray) throw configError('json-gate 空配置（至少声明 equals/nonEmpty/emptyArray 之一）');
  const abs = runRel(ctx, rel);
  if (!abs) throw configError(`json-gate 的 file 路径非法：${rel}`);
  const doc = await readJsonSafe(abs);
  if (doc === undefined) {
    return fail({ examined: 0, keys: [], file: rel }, [failure('JSON_INVALID', `JSON 不存在或无法解析：${rel}`)]);
  }
  const failures = [];
  const keys = [];
  if (hasEquals) {
    for (const [pathKey, expected] of Object.entries(params.equals)) {
      keys.push(pathKey);
      const actual = getPath(doc, pathKey);
      if (!deepEqualValue(actual, expected)) {
        failures.push(failure('JSON_VALUE_MISMATCH', `${rel} 的 ${pathKey} 期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`, { path: pathKey }));
      }
    }
  }
  for (const pathKey of nonEmpty ?? []) {
    keys.push(pathKey);
    const actual = getPath(doc, pathKey);
    const nonEmptyValue =
      (typeof actual === 'string' && actual.trim().length > 0) ||
      (Array.isArray(actual) && actual.length > 0) ||
      (actual && typeof actual === 'object' && !Array.isArray(actual) && Object.keys(actual).length > 0);
    if (!nonEmptyValue) failures.push(failure('JSON_EMPTY', `${rel} 的 ${pathKey} 不得为空`, { path: pathKey }));
  }
  for (const pathKey of emptyArray ?? []) {
    keys.push(pathKey);
    const actual = getPath(doc, pathKey);
    if (!Array.isArray(actual) || actual.length !== 0) failures.push(failure('JSON_NOT_EMPTY_ARRAY', `${rel} 的 ${pathKey} 期望空数组`, { path: pathKey }));
  }
  const scope = { examined: keys.length, keys, file: rel };
  if (keys.length === 0) throw configError('json-gate 没有任何可检查路径');
  if (failures.length > 0) return fail(scope, failures);
  return ok(scope, { artifact: rel });
}

export async function forbiddenPatterns(ctx, params = {}) {
  const rel = paramFile(ctx, params);
  if (!rel) throw configError('forbidden-patterns 缺少 file');
  const patterns = Array.isArray(params.patterns) ? params.patterns : (ctx.requirement?.rules?.forbiddenPatterns ?? []);
  if (!Array.isArray(patterns) || patterns.length === 0) {
    return fail({ examined: 0, hits: 0, patterns: 0, file: rel }, [failure('PATTERNS_EMPTY', 'forbidden-patterns 的 patterns 为空（禁止空泛通过）')]);
  }
  const abs = runRel(ctx, rel);
  if (!abs) throw configError(`forbidden-patterns 的 file 路径非法：${rel}`);
  const text = await readText(abs);
  if (text === null) return fail({ examined: 0, hits: 0, file: rel }, [failure('FILE_MISSING', `文件不存在或不可读：${rel}`)]);
  const lower = text.toLowerCase();
  const hits = [];
  for (const pattern of patterns) {
    if (typeof pattern !== 'string' || pattern.length === 0) continue;
    const idx = lower.indexOf(pattern.toLowerCase());
    if (idx !== -1) hits.push({ pattern, where: `${rel}@${idx}`, sample: text.slice(Math.max(0, idx - 20), idx + pattern.length + 20) });
  }
  const scope = { examined: patterns.length, hits: hits.length, file: rel };
  if (hits.length > 0) {
    return fail(scope, hits.map((h) => failure('FORBIDDEN_PATTERN', `命中禁止模式 "${h.pattern}"（${h.where}）`)), { sample: hits.slice(0, 5) });
  }
  return ok(scope);
}

export async function internalMarkersValid(ctx, params = {}) {
  const rel = paramFile(ctx, params) ?? '30_draft/draft.md';
  const abs = runRel(ctx, rel);
  if (!abs) throw configError(`internal-markers-valid 的 file 路径非法：${rel}`);
  const text = await readText(abs);
  if (text === null) return fail({ examined: 0, markers: 0, srcRefs: 0, claimRefs: 0 }, [failure('FILE_MISSING', `文件不存在或不可读：${rel}`)]);
  const failures = [];
  // Legacy v0.1 anchor syntax is forbidden in drafts.
  const legacy = /\[S\d{3,}\s*·[^\]]*\]/g;
  let lm;
  while ((lm = legacy.exec(text))) failures.push(failure('LEGACY_ANCHOR', `发现旧式锚点：${lm[0].slice(0, 40)}`));
  // Source manifest + claims for reference validation.
  const manifestAbs = runRel(ctx, paramFile(ctx, { file: '00_intake/manifest.jsonl' }, '00_intake/manifest.jsonl'));
  let sourceIds = null;
  try {
    const { readFile } = await import('node:fs/promises');
    const raw = await readFile(manifestAbs, 'utf8');
    sourceIds = new Set();
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line);
        if (e && typeof e.id === 'string') sourceIds.add(e.id);
      } catch {
        /* integrity gate reports malformed manifests */
      }
    }
  } catch {
    sourceIds = null;
  }
  let claimIds = null;
  const claims = await claimsInfo(ctx);
  if (claims.exists) claimIds = new Set(claims.rows.filter((c) => c && typeof c.id === 'string').map((c) => c.id));
  let markers = 0;
  let srcRefs = 0;
  let claimRefs = 0;
  const markerRe = /\[\[mw:([^\]]*)\]\]/g;
  let m;
  while ((m = markerRe.exec(text))) {
    markers += 1;
    const body = m[1].trim();
    const src = /^src\/([A-Za-z0-9-]+)#(.+)$/.exec(body);
    const claim = /^claim\/(C\d{3,})$/.exec(body);
    if (src) {
      srcRefs += 1;
      if (sourceIds && !sourceIds.has(src[1])) failures.push(failure('UNKNOWN_SOURCE_REF', `来源标记引用了不存在的来源：${body}`));
      if (!src[2].trim()) failures.push(failure('EMPTY_ANCHOR', `来源标记缺少锚点：${body}`));
    } else if (claim) {
      claimRefs += 1;
      if (claimIds && !claimIds.has(claim[1])) failures.push(failure('UNKNOWN_CLAIM_REF', `主张标记引用了不存在的主张：${claim[1]}`));
    } else {
      failures.push(failure('UNKNOWN_MARKER', `未知/未闭合的 [[mw:…]] 标记：${m[0].slice(0, 60)}`));
    }
  }
  // Unclosed markers.
  if (/\[\[mw:[^\]]*$/.test(text.replace(/\n/g, ' '))) failures.push(failure('UNCLOSED_MARKER', '存在未闭合的 [[mw:…]] 标记'));
  const keys = await keyClaimIds(ctx);
  const claimRefSet = new Set();
  for (const cm of text.matchAll(/\[\[mw:claim\/(C\d{3,})\]\]/g)) claimRefSet.add(cm[1]);
  const marked = keys.filter((id) => claimRefSet.has(id));
  if (keys.length > 0 && markers === 0) failures.push(failure('MARKERS_EMPTY', '草稿没有任何 [[mw:…]] 标记，但存在关键结论'));
  for (const id of keys) {
    if (!claimRefSet.has(id)) failures.push(failure('KEY_CLAIM_NOT_MARKED', `关键结论 ${id} 在草稿中没有 claim 标记`));
  }
  const scope = {
    examined: markers + keys.length,
    markers,
    srcRefs,
    claimRefs,
    keyClaims: keys.length,
    keyClaimsMarked: marked.length,
    file: rel,
  };
  if (failures.length > 0) return fail(scope, failures);
  if (scope.examined === 0) return fail(scope, [failure('VACUOUS_CHECK', '草稿既无标记也无可校验关键结论')]);
  return ok(scope);
}

/* -------------------------------------------------------------------------- */
/* clean-deliverable / citation-policy / html-single-file                     */
/* -------------------------------------------------------------------------- */

export const CLEAN_RULES = Object.freeze([
  { id: 'internal-marker', re: /\[\[mw:[^\]]+\]\]/g },
  { id: 'legacy-anchor', re: /\[S\d{3,}\s*·[^\]]*\]/g },
  { id: 'claims-file', re: /claims?\.jsonl/gi },
  { id: 'materials-tool', re: /material[s_](?:start|submit|approve|status|revise|resume|task|ledger|verify)/gi },
  { id: 'internal-tag', re: /【(?:提取失败|质量不足|提取存疑|单源|未核实|存疑)】/g },
  { id: 'internal-tag-paren', re: /[（(](?:提取失败|质量不足|提取存疑|单源|未核实)[)）]/g },
  { id: 'status-label', re: /(?:来源等级|置信度|覆盖状态|提取状态)\s*[:：]/g },
  { id: 'claim-label', re: /标签\s*[:：]?\s*(?:原文事实|跨源归纳|模型推断|外部补充)/g },
  { id: 'claim-ref', re: /claim\s*[#:：]?\s*C\d{3,}/gi },
  { id: 'pending-tag', re: /\[(?:待核实|未核实|存疑|单源)\]/g },
]);

function scanHits(text, rules, label) {
  const hits = [];
  let total = 0;
  for (const rule of rules) {
    rule.re.lastIndex = 0;
    let m;
    while ((m = rule.re.exec(text))) {
      total += 1;
      if (hits.length < 30) {
        hits.push({ rule: rule.id, where: `${label}@${m.index}`, sample: text.slice(Math.max(0, m.index - 16), m.index + m[0].length + 16) });
      }
      if (m[0].length === 0) rule.re.lastIndex += 1;
    }
  }
  return { hits, total };
}

async function cleanScan(ctx) {
  const req = ctx.requirement;
  const format = req.deliverable.format;
  const adapter = effectiveAdapter(ctx);
  const sidecar = await sidecarInfo(ctx);
  const cand = await candidateInfo(ctx);
  const texts = [];
  if (sidecar.exists && sidecar.text.trim().length > 0) texts.push({ label: '50_final/deliverable.txt', text: sidecar.text });
  else if (cand.exists && cand.text) texts.push({ label: cand.rel, text: cand.text });
  // faithful-reconstruct additionally scans the .tex source when present.
  if (adapter === 'latex-pdf') {
    const tex = await readText(runRel(ctx, '50_final/build/textbook.tex'));
    if (tex) texts.push({ label: '50_final/build/textbook.tex', text: tex });
  }
  const combined = texts.map((t) => t.text).join('\n');
  let hits = [];
  let rules = CLEAN_RULES.length;
  const extLinks = ctx.preset?.externalLinks ?? ctx.workflow?.externalLinks ?? 'forbid';
  const policy = req.deliverable.citationPolicy ?? 'references';
  if (policy === 'none') {
    const extra = [
      { id: 'none-inline-citation', re: /\[\d{1,3}\]/g },
      { id: 'none-reference-heading', re: /^#{1,6}\s*(?:参考文献|参考来源).*$/gm },
      { id: 'none-source-id', re: /(?:\[S\d{3,}\]|(?<![A-Za-z0-9])S\d{3,}(?![A-Za-z0-9]))/g },
    ];
    if (extLinks === 'forbid') extra.push({ id: 'forbid-url', re: /https?:\/\/[^\s)>"']+/gi });
    for (const t of texts) {
      const scan = scanHits(t.text, [...CLEAN_RULES, ...extra], t.label);
      hits = hits.concat(scan.hits);
    }
    rules += extra.length;
  } else {
    const extra = [];
    if (extLinks === 'forbid') extra.push({ id: 'forbid-url', re: /https?:\/\/[^\s)>"']+/gi });
    extra.push({ id: 'bare-source-id', re: /\[S\d{3,}\]/g });
    for (const t of texts) {
      const scan = scanHits(t.text, [...CLEAN_RULES, ...extra], t.label);
      hits = hits.concat(scan.hits);
    }
    rules += extra.length;
  }
  return {
    adapter,
    policy,
    extLinks,
    texts,
    text: combined,
    chars: normalizeText(combined).length,
    sidecarSource: sidecar.exists ? 'candidate-text' : (cand.exists ? 'candidate' : 'none'),
    candidateSha256: cand.sha256,
    sidecarSha256: sidecar.sha256,
    hits,
    rules,
  };
}

export async function cleanDeliverable(ctx, params = {}) {
  const scan = await cleanScan(ctx);
  const scanned = scan.texts.length === 0 ? 'none'
    : scan.adapter === 'builtin-md' ? 'md'
      : scan.adapter === 'builtin-html' ? 'html'
        : scan.adapter === 'latex-pdf' ? 'tex'
          : scan.adapter === 'office-docx' ? 'docx-xml'
            : scan.adapter === 'office-pptx' ? 'pptx-xml'
              : 'pdf-sidecar';
  const scope = {
    examined: scan.chars,
    scanned,
    chars: scan.chars,
    sidecarSource: scan.sidecarSource,
    hits: scan.hits,
    policy: scan.policy,
    externalLinks: scan.extLinks,
    adapter: scan.adapter,
    rules: scan.rules,
  };
  if (scan.texts.length === 0 || scan.chars === 0) {
    return fail(scope, [failure('CLEAN_NO_TEXT', '无法取得候选/侧车文本，clean 检查失败（空文本不得通过）')]);
  }
  const failures = scan.hits.map((h) => failure('CLEAN_HIT', `clean 命中 ${h.rule}（${h.where}）`, { rule: h.rule }));
  if (failures.length > 0) {
    return fail(scope, failures, { sample: scan.hits.slice(0, 10), evidence: { candidateSha256: scan.candidateSha256, sidecarSha256: scan.sidecarSha256 } });
  }
  return ok(scope, { candidateSha256: scan.candidateSha256, sidecarSha256: scan.sidecarSha256 });
}

export async function citationPolicy(ctx, params = {}) {
  const scan = await cleanScan(ctx);
  const map = await finalMapInfo(ctx);
  const policy = scan.policy;
  const text = scan.text;
  const cited = [...text.matchAll(/\[(\d{1,3})\]/g)].map((m) => Number(m[1]));
  const citedSet = new Set(cited);
  const refEntries = new Set();
  for (const m of text.matchAll(/^\s*\[(\d{1,3})\]\s+\S+/gm)) refEntries.add(Number(m[1]));
  const citations = Array.isArray(map.doc?.citations) ? map.doc.citations : [];
  const mapNs = new Set(citations.map((c) => Number(c?.n)).filter((n) => Number.isInteger(n)));
  const failures = [];
  let scope;
  if (policy === 'none') {
    const bad = [];
    if (cited.length > 0) bad.push(`残留 [n] 引用 ${cited.length} 处`);
    if (/^#{1,6}\s*(?:参考文献|参考来源)/m.test(text)) bad.push('残留参考文献节');
    if (/\[S\d{3,}\]/.test(text)) bad.push('残留 [S###] 来源锚点');
    if (map.exists && citations.length > 0) bad.push('citationPolicy=none 但 final-map.citations 非空');
    for (const b of bad) failures.push(failure('CITATION_POLICY_VIOLATION', b));
    scope = { examined: scan.chars, policy, citations: citations.length, references: refEntries.size, dangling: bad.length };
  } else {
    if (map.exists) {
      for (const n of citedSet) if (!mapNs.has(n)) failures.push(failure('CITATION_DANGLING', `正文 [${n}] 没有对应的 final-map.citations 映射`));
      for (const n of mapNs) if (!citedSet.has(n)) failures.push(failure('CITATION_UNREFERENCED', `final-map.citations 的 [${n}] 在正文中未被引用`));
      for (const n of mapNs) if (!refEntries.has(n)) failures.push(failure('REFERENCE_ENTRY_MISSING', `引用 [${n}] 缺少参考文献条目（[n] 行）`));
    } else if (citedSet.size > 0) {
      failures.push(failure('FINAL_MAP_MISSING', '正文含 [n] 引用但缺少 50_final/final-map.json 映射'));
    }
    scope = { examined: scan.chars, policy, citations: citations.length, references: refEntries.size, dangling: failures.length };
  }
  if (scope.examined === 0 || scan.texts.length === 0) {
    return fail(scope, [failure('CLEAN_NO_TEXT', '无法取得候选/侧车文本，citation-policy 检查失败')]);
  }
  if (failures.length > 0) return fail(scope, failures);
  return ok(scope, { finalMapSha256: map.sha256 });
}

export async function htmlSingleFile(ctx, params = {}) {
  const rel = paramFile(ctx, params) ?? candidateRel(ctx.requirement);
  const abs = runRel(ctx, rel);
  if (!abs) throw configError(`html-single-file 的 file 路径非法：${rel}`);
  const html = await readText(abs);
  if (html === null) return fail({ examined: 0, scanned: 'html', chars: 0 }, [failure('FILE_MISSING', `候选 HTML 不存在：${rel}`)]);
  const chars = normalizeText(html).length;
  const rules = [
    { id: 'external-stylesheet', re: /<link\b[^>]*\brel\s*=\s*["']?stylesheet/gi },
    { id: 'script-src', re: /<script\b[^>]*\bsrc\s*=/gi },
    { id: 'inline-script', re: /<script\b/gi },
    { id: 'external-img', re: /<img\b[^>]*\bsrc\s*=\s*["'](?!data:)/gi },
    { id: 'css-import', re: /@import\b/gi },
    { id: 'css-url-http', re: /url\(\s*["']?https?:/gi },
    { id: 'iframe', re: /<iframe\b/gi },
    { id: 'object', re: /<object\b/gi },
    { id: 'embed', re: /<embed\b/gi },
    { id: 'media', re: /<(?:video|audio|source)\b/gi },
  ];
  const { hits, total } = scanHits(html, rules, rel);
  const externalLinks = [...html.matchAll(/<a\b[^>]*\bhref\s*=\s*["'](https?:\/\/[^"']+)["']/gi)].map((m) => m[1]);
  const images = [...html.matchAll(/<img\b/gi)].length;
  const scripts = [...html.matchAll(/<script\b/gi)].length;
  const scope = {
    examined: chars,
    scanned: 'html',
    chars,
    externalRefs: hits.filter((h) => h.rule !== 'inline-script').length,
    scripts,
    images,
    externalLinks: externalLinks.length,
    hits,
  };
  if (chars === 0) return fail(scope, [failure('HTML_EMPTY', '候选 HTML 为空')]);
  if (total > 0) {
    return fail(scope, hits.map((h) => failure('HTML_NOT_SINGLE_FILE', `html-single-file 命中 ${h.rule}（${h.where}）`)), { sample: hits.slice(0, 10) });
  }
  return ok(scope, { externalLinks: externalLinks.slice(0, 10) });
}
