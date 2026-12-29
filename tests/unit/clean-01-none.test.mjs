// TEST-CLEAN-01: citationPolicy:none final output — draft markers all vanish,
// no [n]/references/URLs, no status-label syntax, ordinary words survive,
// paragraphs/claim locations remain locatable (final-map excerpt >= 16).
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { REPO_ROOT, makeTmp } from './helpers/fmt-fixtures.mjs';
import {
  buildMapForRender,
  cleanArtifact,
  loadTemplateFile,
  renderMarkdownDocument,
  sha256Hex,
  validateCitationPolicy,
  validateFinalMap,
} from '../../src/render/index.js';

const TEMPLATES = path.join(REPO_ROOT, 'templates');
async function tpl(name, format) {
  const loaded = await loadTemplateFile({ filePath: path.join(TEMPLATES, `${name}.${format}`), name, format });
  return { name, content: loaded.content, sha256: sha256Hex(loaded.bytes) };
}

test('TEST-CLEAN-01 none: all [[mw:…]] vanish, no [n]/references/URL, ordinary words kept, claim paragraphs kept', async () => {
  const template = await tpl('review-handbook', 'md');
  const draft = [
    '# 开卷资料',
    '',
    '## 失败案例与易错点',
    '',
    '失败案例分析表明，单源数据并不足以说明问题，示例仍然需要可复核 [[mw:claim/C001]]。',
    '',
    '这一段讨论存疑与提取失败的原因，但不使用状态标签；普通词语不应被误伤 [[mw:src/S001#L3-L5]]。',
    '',
    '另一个结论（[[mw:claim/C002]]）是：复习时必须保留复核步骤。',
    '',
  ].join('\n');
  const render = renderMarkdownDocument({
    draft,
    template,
    vars: { title: '开卷资料', audience: '考生', language: 'zh-CN', presetTitle: '开卷资料', depth: 'standard', granularity: 'detailed', date: '2026-12-30' },
    citationPolicy: 'none',
    externalLinks: 'forbid',
    sources: [{ id: 'S001', path: 'sources/lecture.pdf' }],
  });
  // No internal markers, no citation syntax, no references section, no URL.
  assert.ok(!render.content.includes('[[mw:'));
  assert.ok(!/\[\d+\]/.test(render.content), 'none policy must not leave [n]');
  assert.ok(!render.content.includes('参考文献'));
  assert.ok(!render.content.includes('参考来源'));
  assert.ok(!/https?:\/\//.test(render.content));
  assert.ok(!render.content.includes('[S001]'));
  // Ordinary words survive untouched.
  assert.ok(render.content.includes('失败案例分析表明，单源数据并不足以说明问题，示例仍然需要可复核。'));
  assert.ok(render.content.includes('这一段讨论存疑与提取失败的原因，但不使用状态标签；普通词语不应被误伤。'));
  assert.ok(render.content.includes('另一个结论是：复习时必须保留复核步骤。'), 'empty parentheses left by marker removal are cleaned');
  // Claim paragraphs preserved and locatable; section recorded.
  assert.deepEqual(render.claims.map((c) => c.claimId), ['C001', 'C002']);
  assert.equal(render.claims[0].section, '## 失败案例与易错点');
  assert.equal(render.claims[0].paragraphText, '失败案例分析表明，单源数据并不足以说明问题，示例仍然需要可复核。');
  assert.equal(render.claims[1].section, '## 失败案例与易错点');
  assert.equal(render.claims[1].paragraphText, '另一个结论是：复习时必须保留复核步骤。');
  assert.equal(render.strippedMarkers, 3); // 2 claim markers + 1 src marker

  const trace = {
    rows: [
      { id: 'A1', kind: 'acceptance', location: '## 失败案例与易错点', evidence: [{ type: 'claim', ref: 'C001' }], final: { location: '## 失败案例与易错点' } },
      { id: 'A2', kind: 'acceptance', location: '## 失败案例与易错点', evidence: [{ type: 'claim', ref: 'C002' }], final: { location: '## 失败案例与易错点' } },
    ],
  };
  const map = buildMapForRender({ render, runId: 'req-clean-none', candidateFile: 'deliverable.md', traceability: trace });
  const candidate = { file: 'deliverable.md', sha256: sha256Hex(render.content) };
  const val = validateFinalMap({
    finalMap: map,
    adapter: 'builtin-md',
    candidate,
    sidecarText: render.content,
    traceability: trace,
    keyClaims: ['C001', 'C002'],
    acceptanceIds: ['A1', 'A2'],
    citationPolicy: 'none',
    runId: 'req-clean-none',
  });
  assert.equal(val.ok, true, JSON.stringify(val.failures));
  for (const c of map.claims) {
    assert.ok(c.location.excerpt.length >= 16);
    // excerpts are recorded NFKC-normalized; they must be substrings of the normalized sidecar.
    assert.ok(render.content.normalize('NFKC').replace(/\s+/g, ' ').includes(c.location.excerpt));
    assert.equal(c.section, '## 失败案例与易错点');
  }

  // clean on the rendered candidate passes; citation-policy scope has zero citations/refs.
  const clean = cleanArtifact({ format: 'md', artifact: render.content, policy: 'none', externalLinks: 'forbid', finalMap: map, manifest: [{ path: 'sources/lecture.pdf' }] });
  assert.equal(clean.ok, true, JSON.stringify(clean.failures));
  assert.deepEqual(clean.hits, []);
  const policy = validateCitationPolicy({ policy: 'none', sidecarText: render.content, finalMap: map });
  assert.equal(policy.ok, true, JSON.stringify(policy.failures));
  assert.deepEqual(policy.scope, { policy: 'none', citations: 0, references: 0, dangling: [] });
});

test('TEST-CLEAN-01 none: old-style anchors / leftover [n] / references / URLs / label syntax fail clean', async () => {
  const template = await tpl('review-handbook', 'md');
  const draft = '# 标题\n\n## 概念\n\n正文内容足够长，用于检测残留标记 [[mw:claim/C001]]。\n\n';
  const render = renderMarkdownDocument({ draft, template, vars: { title: 'T', language: 'zh-CN', presetTitle: 'P', audience: '', depth: 'standard', granularity: 'standard', date: '2026-12-30' }, citationPolicy: 'none', externalLinks: 'forbid' });
  assert.ok(render.content.includes('正文内容足够长，用于检测残留标记。'));

  const tamper = (text) => ({
    format: 'md',
    artifact: `${render.content}\n${text}\n`,
    policy: 'none',
    externalLinks: 'forbid',
    manifest: [{ path: 'sources/lecture01.pdf' }],
  });
  const expectHit = (text, rule) => {
    const res = cleanArtifact(tamper(text));
    assert.equal(res.ok, false, `should fail clean: ${text}`);
    assert.ok(res.hits.some((h) => h.rule === rule), `${text} -> expected ${rule}, got ${JSON.stringify(res.hits.map((h) => h.rule))}`);
    assert.ok(res.failures.some((f) => f.code === 'CLEAN_VIOLATION'));
  };
  expectHit('遗留锚点 [S001 · p.3] 应当被发现。', 'LEGACY_ANCHOR');
  expectHit('旧式引用 [S001·p.3] 也要被发现。', 'LEGACY_ANCHOR');
  expectHit('残留内联引用 [1]。', 'CITATION_INLINE');
  expectHit('## 参考文献', 'REFERENCES_HEADING');
  expectHit('来源：lecture01.pdf', 'SOURCE_FILENAME_LIST');
  expectHit('残留状态【单源】。', 'STATUS_BRACKET');
  expectHit('残留标签：原文事实。', 'LABEL_TAG');
  expectHit('详见 https://example.com/x 链接。', 'EXTERNAL_URL');
  expectHit('见 [[mw:claim/C001]]。', 'INTERNAL_MARKER');
  expectHit('见 [S001]。', 'SOURCE_ANCHOR');

  // Old-style marker in the DRAFT is not converted away by the renderer, so
  // the rendered candidate fails clean (the draft gate rejects it earlier).
  const draftOld = '# 标题\n\n## 概念\n\n正文含旧式锚点 [S001 · p.3] 不会被渲染器识别。\n';
  const r2 = renderMarkdownDocument({ draft: draftOld, template, vars: { title: 'T' }, citationPolicy: 'none' });
  assert.ok(r2.content.includes('[S001 · p.3]'));
  assert.equal(cleanArtifact({ format: 'md', artifact: r2.content, policy: 'none', externalLinks: 'forbid' }).ok, false);
});

test('TEST-CLEAN-01 none: cleanup only removes markers/space, never rewrites sentences', async () => {
  const template = await tpl('review-handbook', 'md');
  const draft = [
    '# 标题',
    '',
    '## 段落',
    '',
    '句一很长很长[[mw:claim/C001]]，句二也很长很长 [[mw:claim/C002]] 。句三（[[mw:claim/C003]]）保持不变。',
    '',
    '多标记 [[mw:claim/C001]] 重复使用不产生重复映射 [[mw:claim/C001]]。',
    '',
  ].join('\n');
  const render = renderMarkdownDocument({ draft, template, vars: { title: 'T' }, citationPolicy: 'none' });
  assert.ok(render.content.includes('句一很长很长，句二也很长很长。句三保持不变。'), render.content);
  assert.ok(render.content.includes('多标记 重复使用不产生重复映射。'), render.content);
  // First occurrence per claim id is used for the final-map.
  const trace = { rows: [{ id: 'A1', kind: 'acceptance', location: '## 段落', evidence: [{ type: 'claim', ref: 'C001' }], final: { location: '## 段落' } }, { id: 'A2', kind: 'acceptance', location: '## 段落', evidence: [{ type: 'claim', ref: 'C002' }], final: { location: '## 段落' } }, { id: 'A3', kind: 'acceptance', location: '## 段落', evidence: [{ type: 'claim', ref: 'C003' }], final: { location: '## 段落' } }] };
  const map = buildMapForRender({ render, runId: 'req-clean-none2', candidateFile: 'deliverable.md', traceability: trace });
  assert.deepEqual(map.claims.map((c) => c.claimId), ['C001', 'C002', 'C003']);
  assert.equal(new Set(map.claims.map((c) => c.claimId)).size, map.claims.length);
  const val = validateFinalMap({
    finalMap: map,
    adapter: 'builtin-md',
    candidate: { file: 'deliverable.md', sha256: sha256Hex(render.content) },
    sidecarText: render.content,
    traceability: trace,
    keyClaims: ['C001', 'C002', 'C003'],
    acceptanceIds: ['A1', 'A2', 'A3'],
    citationPolicy: 'none',
  });
  assert.equal(val.ok, true, JSON.stringify(val.failures));
  void makeTmp;
});
