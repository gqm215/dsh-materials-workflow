/**
 * Text / file built-in checks: min-chars, required-sections, file-min-bytes,
 * json-gate, forbidden-patterns, internal-markers-valid, clean-deliverable,
 * citation-policy, html-single-file (spec §6.4.1, §9.7).
 *
 * BL-9: clean-deliverable / citation-policy / html-single-file delegate to the
 * committed strong validators in src/render/clean.js + src/render/html.js
 * (via src/run/clean-eval.js), which scan real docx/pptx XML, raw HTML
 * resources and both candidate + sidecar bytes. internal-markers-valid
 * verifies source anchors against the extraction blocks (no silent skip when
 * blocks are missing) and uses the key-claim set key:true ∪ acceptance refs.
 */

import { stat } from 'node:fs/promises';
import path from 'node:path';
import { MaterialsError } from '../../errors.js';
import { getPath, normalizeHeading, normalizeText } from '../../run/util.js';
import { evaluateClean } from '../../run/clean-eval.js';
import { computeKeyClaimIds } from '../../run/key-claims.js';
import { htmlSingleFileCheck } from '../../render/html.js';
import {
  candidateRel,
  claimsInfo,
  effectiveAdapter,
  fail,
  failure,
  finalMapInfo,
  headingsFromText,
  ok,
  paramFile,
  readJsonSafe,
  readJsonlSafe,
  readText,
  runRel,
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
  const rawPatterns = Array.isArray(params.patterns) ? params.patterns : (ctx.requirement?.rules?.forbiddenPatterns ?? []);
  const invalidEntries = (rawPatterns ?? []).filter((p) => typeof p !== 'string' || p.length === 0);
  const patterns = (rawPatterns ?? []).filter((p) => typeof p === 'string' && p.length > 0);
  if (patterns.length === 0) {
    return fail({ examined: 0, hits: 0, patterns: 0, file: rel }, [failure('PATTERNS_EMPTY', 'forbidden-patterns 的 patterns 为空（禁止空泛通过）')]);
  }
  if (invalidEntries.length > 0) {
    return fail({ examined: patterns.length, hits: 0, patterns: patterns.length, file: rel, invalidPatterns: invalidEntries.length }, [failure('PATTERN_INVALID', `forbidden-patterns 的 patterns 含 ${invalidEntries.length} 个非字符串/空模式条目（配置错误）`)]);
  }
  const abs = runRel(ctx, rel);
  if (!abs) throw configError(`forbidden-patterns 的 file 路径非法：${rel}`);
  const text = await readText(abs);
  if (text === null) return fail({ examined: 0, hits: 0, file: rel }, [failure('FILE_MISSING', `文件不存在或不可读：${rel}`)]);
  const lower = text.toLowerCase();
  const hits = [];
  for (const pattern of patterns) {
    const idx = lower.indexOf(pattern.toLowerCase());
    if (idx !== -1) hits.push({ pattern, where: `${rel}@${idx}`, sample: text.slice(Math.max(0, idx - 20), idx + pattern.length + 20) });
  }
  const scope = { examined: patterns.length, hits: hits.length, file: rel };
  if (hits.length > 0) {
    return fail(scope, hits.map((h) => failure('FORBIDDEN_PATTERN', `命中禁止模式 "${h.pattern}"（${h.where}）`)), { sample: hits.slice(0, 5) });
  }
  return ok(scope);
}

/* -------------------------------------------------------------------------- */
/* internal-markers-valid                                                     */
/* -------------------------------------------------------------------------- */

async function anchorSetForSource(ctx, sourceId) {
  const file = path.join(path.resolve(ctx.runDir), 'extraction', sourceId, 'blocks.jsonl');
  const info = await readJsonlSafe(file);
  if (!info.exists || info.error) return null;
  const set = new Set();
  for (const row of info.rows) {
    if (!row || typeof row !== 'object') continue;
    const a = row.anchor ?? row.id ?? row.anchorId;
    if (typeof a === 'string') set.add(a);
  }
  return set;
}

export async function internalMarkersValid(ctx, params = {}) {
  // BL-10: draft path comes from the workflow stage artifacts (faithful uses
  // 30_draft/textbook.md), not a hard-coded 30_draft/draft.md.
  const { resolveDraftRel } = await import('../../run/clean-eval.js');
  const rel = paramFile(ctx, params) ?? resolveDraftRel({ workflow: ctx.workflow, requirement: ctx.requirement });
  const abs = runRel(ctx, rel);
  if (!abs) throw configError(`internal-markers-valid 的 file 路径非法：${rel}`);
  const text = await readText(abs);
  if (text === null) return fail({ examined: 0, markers: 0, srcRefs: 0, claimRefs: 0 }, [failure('FILE_MISSING', `文件不存在或不可读：${rel}`)]);
  const failures = [];
  // Legacy v0.1 anchor syntax is forbidden in drafts.
  const legacy = /\[S\d{3,}\s*·[^\]]*\]/g;
  let lm;
  while ((lm = legacy.exec(text))) failures.push(failure('LEGACY_ANCHOR', `发现旧式锚点：${lm[0].slice(0, 40)}`));
  // Source ids from the frozen manifest.
  const manifestAbs = path.join(path.resolve(ctx.runDir), '00_intake', 'manifest.jsonl');
  const manifestInfo = await readJsonlSafe(manifestAbs);
  const sourceIds = new Set(manifestInfo.rows.map((e) => e?.id).filter((x) => typeof x === 'string'));
  // Claim ids from claims.jsonl; if the file is missing any claim marker is unknown.
  const claims = await claimsInfo(ctx);
  const claimIds = new Set(claims.rows.filter((c) => c && typeof c.id === 'string').map((c) => c.id));
  const keyIds = await computeKeyClaimIds({ runDir: ctx.runDir });
  let markers = 0;
  let srcRefs = 0;
  let claimRefs = 0;
  const anchorCache = new Map();
  const markerRe = /\[\[mw:([^\]]*)\]\]/g;
  let m;
  while ((m = markerRe.exec(text))) {
    markers += 1;
    const body = m[1].trim();
    const src = /^src\/([A-Za-z0-9-]+)#(.+)$/.exec(body);
    const claim = /^claim\/(C\d{3,})$/.exec(body);
    if (src) {
      srcRefs += 1;
      const [, sourceId, anchor] = src;
      if (!sourceIds.has(sourceId)) {
        failures.push(failure('UNKNOWN_SOURCE_REF', `来源标记引用了不在清单中的来源：${body}`));
        continue;
      }
      if (!anchor.trim()) {
        failures.push(failure('EMPTY_ANCHOR', `来源标记缺少锚点：${body}`));
        continue;
      }
      if (!anchorCache.has(sourceId)) {
        // eslint-disable-next-line no-await-in-loop -- bounded by distinct sources in a draft
        anchorCache.set(sourceId, await anchorSetForSource(ctx, sourceId));
      }
      const anchors = anchorCache.get(sourceId);
      if (anchors === null) {
        // BL-9: missing extraction blocks is a failure, never a silent skip.
        failures.push(failure('MARKER_ANCHOR_UNVERIFIED', `来源 ${sourceId} 缺少提取块 extraction/${sourceId}/blocks.jsonl，无法验证锚点 ${anchor}`));
      } else if (!anchors.has(anchor)) {
        failures.push(failure('MARKER_ANCHOR_UNKNOWN', `来源标记锚点不存在于提取块中：${sourceId}#${anchor}`));
      }
    } else if (claim) {
      claimRefs += 1;
      if (!claimIds.has(claim[1])) failures.push(failure('UNKNOWN_CLAIM_REF', `主张标记引用了不存在的主张：${claim[1]}（claims.jsonl 缺失或未登记）`));
    } else {
      failures.push(failure('UNKNOWN_MARKER', `未知/未闭合的 [[mw:…]] 标记：${m[0].slice(0, 60)}`));
    }
  }
  if (/\[\[mw:[^\]]*$/.test(text.replace(/\n/g, ' '))) failures.push(failure('UNCLOSED_MARKER', '存在未闭合的 [[mw:…]] 标记'));
  const claimRefSet = new Set();
  for (const cm of text.matchAll(/\[\[mw:claim\/(C\d{3,})\]\]/g)) claimRefSet.add(cm[1]);
  const marked = keyIds.filter((id) => claimRefSet.has(id));
  if (keyIds.length > 0 && markers === 0) failures.push(failure('MARKERS_EMPTY', '草稿没有任何 [[mw:…]] 标记，但存在关键结论'));
  for (const id of keyIds) {
    if (!claimRefSet.has(id)) failures.push(failure('KEY_CLAIM_NOT_MARKED', `关键结论 ${id} 在草稿中没有 claim 标记`));
  }
  const scope = {
    examined: markers + keyIds.length,
    markers,
    srcRefs,
    claimRefs,
    keyClaims: keyIds.length,
    keyClaimsMarked: marked.length,
    file: rel,
  };
  if (failures.length > 0) return fail(scope, failures, { sample: failures.slice(0, 10) });
  if (scope.examined === 0) return fail(scope, [failure('VACUOUS_CHECK', '草稿既无标记也无可校验关键结论')]);
  return ok(scope);
}

/* -------------------------------------------------------------------------- */
/* clean-deliverable / citation-policy / html-single-file (BL-9 delegation)   */
/* -------------------------------------------------------------------------- */

export async function cleanDeliverable(ctx, params = {}) {
  const res = await evaluateClean({ runDir: ctx.runDir, requirement: ctx.requirement, workflow: ctx.workflow, preset: ctx.preset });
  const scope = {
    examined: res.scope?.chars ?? res.scope?.hits?.length ?? 0,
    scanned: res.scope?.scanned ?? ctx.requirement.deliverable.format,
    chars: res.scope?.chars ?? 0,
    hits: res.hits ?? [],
    policy: res.policy,
    externalLinks: res.externalLinks,
    adapter: res.adapter,
    candidateSha256: res.candidateSha256,
    sidecarSha256: res.sidecarSha256,
    cleanDigest: res.cleanDigest,
    html: res.scope?.html ?? null,
  };
  if (res.candidateSha256 === null) {
    return fail({ ...scope, examined: 0 }, res.failures?.length ? res.failures.map((f) => failure(f.code ?? 'CLEAN_SCAN_EMPTY', f.detail ?? f.code ?? 'clean scan failed')) : [failure('CLEAN_SCAN_EMPTY', '候选不存在，clean 检查失败')]);
  }
  if (!res.ok) {
    const failures = (res.failures ?? []).map((f) => failure(f.code ?? 'CLEAN_VIOLATION', f.detail ?? `${f.rule ?? f.code ?? 'clean violation'}`, { rule: f.rule ?? null }));
    return fail(scope, failures.length ? failures : [failure('CLEAN_VIOLATION', 'clean 扫描未通过')], { sample: (res.hits ?? []).slice(0, 10), evidence: { candidateSha256: res.candidateSha256, sidecarSha256: res.sidecarSha256, cleanDigest: res.cleanDigest } });
  }
  return ok(scope, { candidateSha256: res.candidateSha256, sidecarSha256: res.sidecarSha256, cleanDigest: res.cleanDigest });
}

export async function citationPolicy(ctx, params = {}) {
  const res = await evaluateClean({ runDir: ctx.runDir, requirement: ctx.requirement, workflow: ctx.workflow, preset: ctx.preset });
  const scope = {
    examined: res.scope?.chars ?? 0,
    policy: res.policy,
    citations: res.citation?.scope?.citations ?? 0,
    references: res.citation?.scope?.references ?? 0,
    dangling: (res.citation?.failures ?? []).length,
  };
  if (!res.citation) {
    return fail({ ...scope, examined: 0 }, [failure('CLEAN_SCAN_EMPTY', '侧车文本缺失/为空，citation-policy 检查失败')]);
  }
  if (!res.citation.ok) {
    // Preserve the strong validator's rule identity (CITATION_UNMAPPED,
    // CITATION_INLINE, REFERENCE_EXTRA, …) as the check failure code so
    // callers can tell *which* citation rule failed.
    const failures = (res.citation.failures ?? []).map((f) => failure(f.code ?? 'CLEAN_VIOLATION', f.detail ?? `${f.rule ?? 'citation violation'}`, { rule: f.rule ?? null }));
    return fail(scope, failures.length ? failures : [failure('CLEAN_VIOLATION', '引用策略未通过')], { sample: (res.citation.hits ?? []).slice(0, 10) });
  }
  return ok(scope, { policy: res.policy, citations: scope.citations });
}

export async function htmlSingleFile(ctx, params = {}) {
  // BL-8: engine version always targets the current candidate HTML; a declared
  // version may point at another file for diagnostics.
  const rel = paramFile(ctx, params) ?? candidateRel(ctx.requirement);
  const abs = runRel(ctx, rel);
  if (!abs) throw configError(`html-single-file 的 file 路径非法：${rel}`);
  const html = await readText(abs);
  if (html === null) return fail({ examined: 0, scanned: 'html', chars: 0 }, [failure('FILE_MISSING', `候选 HTML 不存在：${rel}`)]);
  const res = htmlSingleFileCheck(html);
  const scope = {
    examined: normalizeText(html).length,
    scanned: 'html',
    chars: normalizeText(html).length,
    externalRefs: res.scope.externalRefs,
    scripts: res.scope.scripts,
    images: res.scope.images,
    externalLinks: res.scope.externalLinks,
    file: rel,
  };
  if (scope.chars === 0) return fail({ ...scope, examined: 0 }, [failure('HTML_EMPTY', '候选 HTML 为空')]);
  if (!res.ok) {
    const failures = (res.failures ?? []).map((f) => failure(f.code ?? 'HTML_SINGLE_FILE_VIOLATION', f.detail ?? 'html-single-file violation', { rule: f.rule ?? null }));
    return fail(scope, failures, { sample: (res.violations ?? []).slice(0, 10), evidence: { externalRefs: res.violations ?? [] } });
  }
  return ok(scope);
}
