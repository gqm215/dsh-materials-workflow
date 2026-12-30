// TEST-FMT-06 (+ parts of TEST-FMT-08): deterministic builtin md/html render,
// marker conversion, templates/vars/escaping/TOC, HTML single-file, final-map
// generation/validation, unsupported markdown constructs.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  REPO_ROOT,
  FIXED_TIME,
  makeTmp,
} from './helpers/fmt-fixtures.mjs';
import {
  buildMapForRender,
  cleanArtifact,
  extractMarkdownHeadings,
  htmlSingleFileCheck,
  htmlVisibleText,
  loadTemplateFile,
  markdownToHtml,
  renderHtmlDocument,
  renderMarkdownDocument,
  scanHtmlSelfContained,
  sha256Hex,
  validateCitationPolicy,
  validateFinalMap,
  validateMarkdownSupported,
} from '../../src/render/index.js';

const TEMPLATES = path.join(REPO_ROOT, 'templates');

async function tpl(name, format) {
  const file = path.join(TEMPLATES, `${name}.${format}`);
  const loaded = await loadTemplateFile({ filePath: file, name, format });
  return { name, content: loaded.content, sha256: sha256Hex(loaded.bytes), source: 'bundle' };
}

const BASE_VARS = {
  title: '测试报告',
  audience: '研究生',
  language: 'zh-CN',
  presetTitle: '调研报告',
  depth: 'deep',
  granularity: 'detailed',
  date: '2026-12-30',
};

const REF_DRAFT = [
  '# 结论',
  '',
  '## 结论与建议',
  '',
  '第一条建议是建立双人复核机制并保留审计记录，以便复核关键结论 [[mw:claim/C001]]。',
  '',
  '第二条建议是统一来源标注，引用 [[mw:src/S001#p.3]]，再次引用同一锚点 [[mw:src/S001#p.3]]，并补充 [[mw:src/S002#L1-L2]]。[[mw:claim/C002]]',
  '',
  '## 参考文献',
  '',
  '[1] 旧的占位条目',
  '',
].join('\n');

const REF_SOURCES = [
  { id: 'S001', path: 'sources/report.pdf' },
  { id: 'S002', title: '补充讲义' },
];

const REF_TRACE = {
  schemaVersion: 2,
  kind: 'materials-workflow/traceability',
  runId: 'req-demo',
  rows: [
    {
      id: 'A1',
      kind: 'acceptance',
      text: '给出可执行建议',
      artifact: '30_draft/draft.md',
      location: '## 结论与建议',
      evidence: [{ type: 'claim', ref: 'C001' }],
      status: 'met',
      final: { artifact: 'deliverable.md', location: '## 结论与建议' },
    },
    {
      id: 'A2',
      kind: 'acceptance',
      text: '来源可追溯',
      artifact: '30_draft/draft.md',
      location: '## 结论与建议',
      evidence: [{ type: 'claim', ref: 'C002' }],
      status: 'met',
      final: { artifact: 'deliverable.md', location: '## 结论与建议' },
    },
    {
      id: 'S1',
      kind: 'structure',
      text: '结论与建议',
      artifact: '30_draft/draft.md',
      location: '## 结论与建议',
      evidence: [{ type: 'section', ref: '## 结论与建议' }],
      status: 'met',
      final: { artifact: 'deliverable.md', location: '## 结论与建议' },
    },
  ],
};

test('TEST-FMT-06 md render (references): markers -> [n] + merged refs, claims recorded, deterministic', async () => {
  const template = await tpl('general-refine', 'md');
  const args = {
    draft: REF_DRAFT,
    template,
    vars: BASE_VARS,
    citationPolicy: 'references',
    sources: REF_SOURCES,
  };
  const render = renderMarkdownDocument(args);
  assert.equal(render.adapter, 'builtin-md');
  assert.equal(render.format, 'md');
  assert.ok(render.content.startsWith('# 测试报告\n'));
  assert.ok(render.content.includes('调研报告 · 受众：研究生 · 语言：zh-CN'));
  assert.ok(render.content.includes('日期：2026-12-30'));
  // TOC generated from body headings, before content.
  assert.ok(render.content.includes('- 结论\n  - 结论与建议'));
  // Markers converted: first-appearance numbering, same source+anchor reuses n.
  assert.ok(render.content.includes('并补充 [2]。'));
  assert.ok(render.content.includes('引用 [1]，再次引用同一锚点 [1]，并补充 [2]。'));
  assert.ok(!render.content.includes('[[mw:'));
  assert.ok(!render.content.includes('[S001]'));
  // Claim markers removed with whitespace/punctuation cleanup (sentence kept).
  assert.ok(render.content.includes('以便复核关键结论。\n'));
  assert.ok(render.content.includes('并补充 [2]。\n'));
  // Single references section: old placeholder merged and renumbered as extra.
  const refHeadings = render.content.match(/^## 参考文献$/gm) ?? [];
  assert.equal(refHeadings.length, 1);
  assert.ok(render.content.includes('## 参考文献\n\n[1] report.pdf（p.3）\n[2] 补充讲义（L1-L2）\n[3] 旧的占位条目\n'));
  assert.deepEqual(render.citations, [
    { n: 1, source: 'S001', anchor: 'p.3', count: 2 },
    { n: 2, source: 'S002', anchor: 'L1-L2', count: 1 },
    { n: 3, source: null, anchor: '', extra: true, title: '旧的占位条目', count: 1 },
  ]);
  assert.equal(render.strippedMarkers, 2);
  assert.deepEqual(render.claims, [
    {
      claimId: 'C001',
      section: '## 结论与建议',
      paragraphText: '第一条建议是建立双人复核机制并保留审计记录，以便复核关键结论。',
    },
    {
      claimId: 'C002',
      section: '## 结论与建议',
      paragraphText: '第二条建议是统一来源标注，引用 [1]，再次引用同一锚点 [1]，并补充 [2]。',
    },
  ]);
  // Deterministic: same inputs => identical bytes.
  const again = renderMarkdownDocument(args);
  assert.equal(again.content, render.content);
  assert.equal(sha256Hex(again.content), sha256Hex(render.content));
  assert.deepEqual(again.citations, render.citations);
});

test('TEST-FMT-06 md final-map (engine) covers key claims + acceptance and validates; clean passes', async () => {
  const template = await tpl('general-refine', 'md');
  const render = renderMarkdownDocument({ draft: REF_DRAFT, template, vars: BASE_VARS, citationPolicy: 'references', sources: REF_SOURCES });
  const candidateSha = sha256Hex(render.content);
  const map = buildMapForRender({ render, runId: 'req-demo', candidateFile: 'deliverable.md', traceability: REF_TRACE });
  assert.equal(map.schemaVersion, 2);
  assert.equal(map.kind, 'materials-workflow/final-map');
  assert.equal(map.writer, 'engine');
  assert.equal(map.adapter, 'builtin-md');
  assert.equal(map.runId, 'req-demo');
  assert.deepEqual(map.candidate, { file: 'deliverable.md', sha256: candidateSha });
  assert.deepEqual(map.claims.map((c) => c.claimId), ['C001', 'C002']);
  for (const c of map.claims) {
    assert.equal(c.section, '## 结论与建议');
    assert.equal(c.location.kind, 'md');
    assert.ok(Number.isInteger(c.location.paragraphIndex) && c.location.paragraphIndex >= 1);
    assert.match(c.location.paragraphSha256, /^[0-9a-f]{64}$/);
    assert.ok(c.location.excerpt.length >= 16);
    assert.ok(render.content.normalize('NFKC').includes(c.location.excerpt));
  }
  assert.deepEqual(map.acceptance.map((a) => a.id), ['A1', 'A2']);
  assert.deepEqual(map.acceptance.map((a) => a.section), ['## 结论与建议', '## 结论与建议']);
  for (const a of map.acceptance) {
    assert.ok(a.location.excerpt.length > 0);
    assert.ok(render.content.normalize('NFKC').includes(a.location.excerpt));
  }
  assert.equal(map.citations.length, 3);

  const validation = validateFinalMap({
    finalMap: map,
    adapter: 'builtin-md',
    candidate: { file: 'deliverable.md', sha256: candidateSha },
    sidecarText: render.content,
    traceability: REF_TRACE,
    keyClaims: ['C001', 'C002'],
    acceptanceIds: ['A1', 'A2'],
    citationPolicy: 'references',
    runId: 'req-demo',
  });
  assert.equal(validation.ok, true, JSON.stringify(validation.failures));
  assert.equal(validation.scope.writer, 'engine');
  assert.equal(validation.scope.claims, 2);
  assert.equal(validation.scope.keyClaims, 2);
  assert.equal(validation.scope.acceptance, 2);
  assert.equal(validation.scope.citations, 3);

  // clean-deliverable on md candidate passes with the engine map.
  const clean = cleanArtifact({
    format: 'md',
    artifact: render.content,
    policy: 'references',
    externalLinks: 'forbid',
    finalMap: map,
  });
  assert.equal(clean.ok, true, JSON.stringify(clean.failures));
  assert.equal(clean.scope.scanned, 'md');
  assert.equal(clean.scope.policy, 'references');
  assert.ok(clean.scope.chars > 0);
  const cit = validateCitationPolicy({ policy: 'references', sidecarText: render.content, finalMap: map });
  assert.equal(cit.ok, true, JSON.stringify(cit.failures));
  assert.deepEqual(cit.scope, { policy: 'references', citations: 3, references: 3, dangling: [] });
});

test('TEST-FMT-06 final-map validation failures: missing claim, sha mismatch, short/absent excerpt, wrong section/writer', async () => {
  const template = await tpl('general-refine', 'md');
  const render = renderMarkdownDocument({ draft: REF_DRAFT, template, vars: BASE_VARS, citationPolicy: 'references', sources: REF_SOURCES });
  const candidateSha = sha256Hex(render.content);
  const base = buildMapForRender({ render, runId: 'req-demo', candidateFile: 'deliverable.md', traceability: REF_TRACE });
  const common = {
    adapter: 'builtin-md',
    candidate: { file: 'deliverable.md', sha256: candidateSha },
    sidecarText: render.content,
    traceability: REF_TRACE,
    keyClaims: ['C001', 'C002'],
    acceptanceIds: ['A1', 'A2'],
    citationPolicy: 'references',
    runId: 'req-demo',
  };
  const clone = () => structuredClone(base);

  let map = clone();
  map.claims = map.claims.filter((c) => c.claimId !== 'C002');
  let res = validateFinalMap({ ...common, finalMap: map });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => f.code === 'KEY_CLAIM_LOCATION_MISSING' && /C002/.test(f.detail)), JSON.stringify(res.failures));

  map = clone();
  map.candidate.sha256 = '0'.repeat(64);
  res = validateFinalMap({ ...common, finalMap: map });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => f.code === 'FINAL_MAP_INVALID' && /sha256/.test(f.detail)));

  map = clone();
  map.claims[0].location.excerpt = '太短';
  res = validateFinalMap({ ...common, finalMap: map });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => f.code === 'KEY_CLAIM_LOCATION_MISSING' && /excerpt/.test(f.detail)));

  map = clone();
  map.claims[0].location.excerpt = '这是一段在候选侧车中完全不存在的摘录文本内容';
  res = validateFinalMap({ ...common, finalMap: map });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => f.code === 'KEY_CLAIM_LOCATION_MISSING' && /无法定位/.test(f.detail)));

  map = clone();
  map.claims[0].section = '## 不存在的章节';
  map.claims[0].location.section = '## 不存在的章节';
  res = validateFinalMap({ ...common, finalMap: map });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => f.code === 'KEY_CLAIM_LOCATION_MISSING' && /section/.test(f.detail)));

  map = clone();
  map.writer = 'agent';
  res = validateFinalMap({ ...common, finalMap: map });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => f.code === 'FINAL_MAP_INVALID' && /writer/.test(f.detail)));

  // Agent writer for builtin-md with expectedWriter override still fails writer default.
  map = clone();
  map.writer = 'agent';
  res = validateFinalMap({ ...common, finalMap: map, expectedWriter: 'agent' });
  assert.equal(res.ok, true, JSON.stringify(res.failures));

  // Missing acceptance row.
  map = clone();
  map.acceptance = map.acceptance.filter((a) => a.id !== 'A2');
  res = validateFinalMap({ ...common, finalMap: map });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => /acceptance A2/.test(f.detail)));

  // Section inconsistent with traceability final.location.
  map = clone();
  map.acceptance[0].section = '## 结论';
  map.acceptance[0].location.section = '## 结论';
  res = validateFinalMap({ ...common, finalMap: map });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => f.code === 'FINAL_MAP_INVALID' && /A1/.test(f.detail) && /final\.location/.test(f.detail)), JSON.stringify(res.failures));

  // Duplicate claim entry.
  map = clone();
  map.claims.push(structuredClone(map.claims[0]));
  res = validateFinalMap({ ...common, finalMap: map });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => /出现多次/.test(f.detail)));
});

test('TEST-FMT-06 md render (none): markers removed, no [n]/refs/URL, ordinary words kept, cleanup', async () => {
  const template = await tpl('review-handbook', 'md');
  const draft = [
    '# 复习笔记',
    '',
    '## 核心概念',
    '',
    '失败案例分析表明，单源数据并不足以说明问题，示例仍然需要可复核 [[mw:claim/C001]]。',
    '',
    '这里是普通段落 [[mw:src/S001#p.1]]，以及另一个标记 [[mw:claim/C002]]。',
    '',
  ].join('\n');
  const render = renderMarkdownDocument({ draft, template, vars: { ...BASE_VARS, presetTitle: '复习手册' }, citationPolicy: 'none', sources: [{ id: 'S001', path: 'sources/notes.pdf' }] });
  assert.equal(render.citations.length, 0);
  assert.ok(render.content.includes('失败案例分析表明，单源数据并不足以说明问题，示例仍然需要可复核。'));
  assert.ok(render.content.includes('这里是普通段落，以及另一个标记。'));
  assert.ok(!render.content.includes('[[mw:'));
  assert.ok(!/\[\d+\]/.test(render.content), 'none policy must not leave [n] citations');
  assert.ok(!render.content.includes('参考文献'));
  assert.ok(!/https?:\/\//.test(render.content));
  assert.deepEqual(render.claims.map((c) => c.claimId), ['C001', 'C002']);
  assert.equal(render.claims[0].paragraphText, '失败案例分析表明，单源数据并不足以说明问题，示例仍然需要可复核。');
  assert.equal(render.claims[0].section, '## 核心概念');
  assert.equal(render.claims[1].paragraphText, '这里是普通段落，以及另一个标记。');

  const trace = {
    rows: [
      { id: 'A1', kind: 'acceptance', location: '## 核心概念', evidence: [{ type: 'claim', ref: 'C001' }], final: { location: '## 核心概念' } },
      { id: 'A2', kind: 'acceptance', location: '## 核心概念', evidence: [{ type: 'claim', ref: 'C002' }], final: { location: '## 核心概念' } },
    ],
  };
  const map = buildMapForRender({ render, runId: 'req-none', candidateFile: 'deliverable.md', traceability: trace });
  assert.equal(map.citations.length, 0);
  const clean = cleanArtifact({ format: 'md', artifact: render.content, policy: 'none', externalLinks: 'forbid', finalMap: map });
  assert.equal(clean.ok, true, JSON.stringify(clean.failures));
  const val = validateFinalMap({
    finalMap: map,
    adapter: 'builtin-md',
    candidate: { file: 'deliverable.md', sha256: sha256Hex(render.content) },
    sidecarText: render.content,
    traceability: trace,
    keyClaims: ['C001', 'C002'],
    acceptanceIds: ['A1', 'A2'],
    citationPolicy: 'none',
    runId: 'req-none',
  });
  assert.equal(val.ok, true, JSON.stringify(val.failures));
  const pol = validateCitationPolicy({ policy: 'none', sidecarText: render.content, finalMap: map });
  assert.equal(pol.ok, true, JSON.stringify(pol.failures));
  assert.deepEqual(pol.scope, { policy: 'none', citations: 0, references: 0, dangling: [] });
});

test('TEST-FMT-06 none + externalLinks allow (open-book) keeps normal URLs; forbid flags them', async () => {
  const template = await tpl('open-book', 'md');
  const draft = [
    '# 开卷资料',
    '',
    '## 延伸阅读',
    '',
    '可进一步阅读 https://example.com/reading 中的公开材料作为拓展。',
    '',
    '## 核心概念',
    '',
    '核心概念的解释段落足够长，用于测试成稿干净与允许外链的组合 [[mw:claim/C001]]。',
    '',
  ].join('\n');
  const render = renderMarkdownDocument({ draft, template, vars: { ...BASE_VARS, presetTitle: '开卷资料' }, citationPolicy: 'none', externalLinks: 'allow' });
  assert.ok(render.content.includes('https://example.com/reading'));
  assert.ok(!render.content.includes('[[mw:'));
  const cleanAllow = cleanArtifact({ format: 'md', artifact: render.content, policy: 'none', externalLinks: 'allow' });
  assert.equal(cleanAllow.ok, true, JSON.stringify(cleanAllow.failures));
  const cleanForbid = cleanArtifact({ format: 'md', artifact: render.content, policy: 'none', externalLinks: 'forbid' });
  assert.equal(cleanForbid.ok, false);
  assert.ok(cleanForbid.hits.some((h) => h.rule === 'EXTERNAL_URL'));
  // Mixing an external URL with citation syntax must still fail even when allow.
  const mixed = `${render.content}\n另见 [1] 与 https://example.com/other\n`;
  const mixedRes = cleanArtifact({ format: 'md', artifact: mixed, policy: 'none', externalLinks: 'allow' });
  assert.equal(mixedRes.ok, false);
  assert.ok(mixedRes.hits.some((h) => h.rule === 'CITATION_INLINE'));
});

test('TEST-FMT-06 html render: self-contained single file, escaped vars, TOC, engine map + clean', async () => {
  const template = await tpl('general-refine', 'html');
  const draft = [
    '# 结论',
    '',
    '## 核心结论',
    '',
    '关键结论是采用分层校验并保留审计记录以支持复核 [[mw:claim/C001]]。',
    '',
    '依据来源 [[mw:src/S001#p.3]] 与 [[mw:src/S001#p.3]]。',
    '',
  ].join('\n');
  const title = '报告 <script>alert(1)</script> & 标题';
  const render = renderHtmlDocument({
    draft,
    template,
    vars: { ...BASE_VARS, title },
    citationPolicy: 'references',
    externalLinks: 'forbid',
    sources: REF_SOURCES,
  });
  assert.equal(render.adapter, 'builtin-html');
  assert.equal(render.format, 'html');
  assert.ok(render.content.startsWith('<!DOCTYPE html>'));
  assert.ok(render.content.includes('<meta charset="utf-8">'));
  assert.ok(!render.content.includes('<script>alert(1)</script>'));
  assert.ok(render.content.includes('报告 &lt;script&gt;alert(1)&lt;/script&gt; &amp; 标题'));
  // TOC links to generated heading ids.
  assert.ok(render.content.includes('<a href="#sec-1">结论</a>'));
  assert.ok(render.content.includes('<a href="#sec-2">核心结论</a>'));
  assert.ok(render.content.includes('<h2 id="sec-2">核心结论</h2>'));
  // References rendered as visible text list; claim marker removed.
  assert.ok(render.content.includes('<p>[1] report.pdf（p.3）</p>'));
  assert.ok(render.content.includes('依据来源 [1] 与 [1]。'));
  assert.ok(!render.content.includes('[[mw:'));
  // Single-file check: no scripts/external resources; no external links in this doc.
  const single = htmlSingleFileCheck(render.content);
  assert.equal(single.ok, true, JSON.stringify(single.violations));
  assert.equal(single.scope.scripts.length, 0);
  assert.equal(single.scope.externalRefs.length, 0);
  assert.equal(single.scope.externalLinks.length, 0);
  // Sidecar = deterministic visible text.
  assert.ok(render.sidecarText.includes('报告 <script>alert(1)</script> & 标题'));
  assert.ok(render.sidecarText.includes('关键结论是采用分层校验并保留审计记录以支持复核。'));
  assert.ok(render.sidecarText.includes('[1] report.pdf（p.3）'));
  assert.ok(render.sidecarText.includes('参考文献'));
  assert.equal(render.sidecarText, htmlVisibleText(render.content));

  // Engine final-map for html: excerpts come from the visible-text candidate.
  const trace = {
    rows: [
      { id: 'A1', kind: 'acceptance', location: '## 核心结论', evidence: [{ type: 'claim', ref: 'C001' }], final: { location: '## 核心结论' } },
    ],
  };
  const candidateSha = sha256Hex(render.content);
  const map = buildMapForRender({ render, runId: 'req-html', candidateFile: 'deliverable.html', traceability: trace });
  assert.equal(map.adapter, 'builtin-html');
  assert.equal(map.writer, 'engine');
  assert.deepEqual(map.candidate, { file: 'deliverable.html', sha256: candidateSha });
  assert.equal(map.claims.length, 1);
  assert.equal(map.claims[0].claimId, 'C001');
  assert.equal(map.claims[0].location.kind, 'html');
  assert.ok(map.claims[0].location.excerpt.length >= 16);
  assert.ok(render.sidecarText.normalize('NFKC').includes(map.claims[0].location.excerpt));
  const val = validateFinalMap({
    finalMap: map,
    adapter: 'builtin-html',
    candidate: { file: 'deliverable.html', sha256: candidateSha },
    sidecarText: render.sidecarText,
    traceability: trace,
    keyClaims: ['C001'],
    acceptanceIds: ['A1'],
    citationPolicy: 'references',
    runId: 'req-html',
    headings: render.headings.map((h) => h.text),
  });
  assert.equal(val.ok, true, JSON.stringify(val.failures));
  const clean = cleanArtifact({
    format: 'html',
    artifact: render.content,
    policy: 'references',
    externalLinks: 'forbid',
    finalMap: map,
  });
  assert.equal(clean.ok, true, JSON.stringify(clean.failures));
  assert.equal(clean.scope.scanned, 'html');
  const pol = validateCitationPolicy({ policy: 'references', sidecarText: render.sidecarText, finalMap: map });
  assert.equal(pol.ok, true, JSON.stringify(pol.failures));
  assert.deepEqual(pol.scope, { policy: 'references', citations: 2, references: 1, dangling: [] });
  // Deterministic output.
  const again = renderHtmlDocument({ draft, template, vars: { ...BASE_VARS, title }, citationPolicy: 'references', externalLinks: 'forbid', sources: REF_SOURCES });
  assert.equal(again.content, render.content);
  assert.equal(again.sidecarText, render.sidecarText);
});

test('TEST-FMT-06 html single-file scanner: external resources/scripts/forms flagged; data-URI image + external <a> allowed', () => {
  const okDoc =
    '<!DOCTYPE html><html><head><style>body{background:url(data:image/png;base64,AAAA)}</style></head><body>' +
    '<img src="data:image/png;base64,AAAA" alt="图"><p>正文</p><a href="https://example.com/ref">外部链接</a></body></html>';
  const ok = scanHtmlSelfContained(okDoc);
  assert.equal(ok.ok, true, JSON.stringify(ok.violations));
  assert.equal(ok.images.count, 1);
  assert.equal(ok.images.dataUri, 1);
  assert.equal(ok.images.external, 0);
  assert.equal(ok.externalLinks.length, 1);
  assert.equal(ok.externalLinks[0].href, 'https://example.com/ref');

  const cases = [
    ['<script>alert(1)</script>', 'HTML_SCRIPT'],
    ['<script src="app.js"></script>', 'HTML_SCRIPT'],
    ['<img src="https://example.com/a.png">', 'HTML_EXTERNAL_IMAGE'],
    ['<img src="images/a.png">', 'HTML_EXTERNAL_IMAGE'],
    ['<link rel="stylesheet" href="https://example.com/a.css">', 'HTML_EXTERNAL_RESOURCE'],
    ['<iframe src="https://example.com/x"></iframe>', 'HTML_EXTERNAL_RESOURCE'],
    ['<object data="x.swf"></object>', 'HTML_EXTERNAL_RESOURCE'],
    ['<embed src="x">', 'HTML_EXTERNAL_RESOURCE'],
    ['<video src="x.mp4"></video>', 'HTML_EXTERNAL_RESOURCE'],
    ['<audio><source src="x.mp3"></audio>', 'HTML_EXTERNAL_RESOURCE'],
    ['<form action="https://example.com"><input></form>', 'HTML_EXTERNAL_RESOURCE'],
    ['<style>@import url("https://example.com/a.css");</style>', 'HTML_CSS_IMPORT'],
    ['<style>body{background:url(https://example.com/bg.png)}</style>', 'HTML_EXTERNAL_RESOURCE'],
    ['<div style="background:url(img/bg.png)">x</div>', 'HTML_EXTERNAL_RESOURCE'],
    ['<a href="javascript:alert(1)">x</a>', 'HTML_JS_URL'],
    ['<div onclick="alert(1)">x</div>', 'HTML_INLINE_HANDLER'],
    ['<meta http-equiv="refresh" content="0;url=https://example.com">', 'HTML_META_REFRESH'],
    ['<base href="https://example.com/">', 'HTML_EXTERNAL_RESOURCE'],
    ['<img src="data:image/png;base64,AAAA" srcset="https://example.com/a.png 2x">', 'HTML_EXTERNAL_RESOURCE'],
  ];
  for (const [fragment, rule] of cases) {
    const doc = `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>${fragment}</body></html>`;
    const res = scanHtmlSelfContained(doc);
    assert.equal(res.ok, false, `should flag: ${fragment}`);
    assert.ok(res.violations.some((v) => v.rule === rule), `${fragment} -> expected ${rule}, got ${JSON.stringify(res.violations)}`);
  }
  // External <a href> is allowed but recorded; allowExternalLinks:false flags it.
  const ext = '<!DOCTYPE html><html><body><a href="https://example.com">x</a></body></html>';
  assert.equal(scanHtmlSelfContained(ext).ok, true);
  const strict = scanHtmlSelfContained(ext, { allowExternalLinks: false });
  assert.equal(strict.ok, false);
  assert.ok(strict.violations.some((v) => v.rule === 'HTML_EXTERNAL_LINK'));
  // htmlSingleFileCheck scope shape + empty file.
  const check = htmlSingleFileCheck('<script>x</script>');
  assert.equal(check.ok, false);
  assert.ok(Array.isArray(check.scope.externalRefs));
  assert.ok(Array.isArray(check.scope.scripts));
  assert.deepEqual(check.scope.images, { count: 0, dataUri: 0, external: 0 });
  assert.ok(Array.isArray(check.scope.externalLinks));
  assert.equal(htmlSingleFileCheck('   ').ok, false);
});

test('TEST-FMT-06 markdown subset: unsupported constructs raise RENDER_UNSUPPORTED_CONTENT with line; supported subset renders', () => {
  const okMd = [
    '## 标题',
    '',
    '段落含 **粗体**、*斜体*、`code` 与 [链接](https://example.com)。',
    '',
    '- 项一',
    '- 项二',
    '',
    '1. 第一',
    '2. 第二',
    '',
    '| 列A | 列B |',
    '| --- | --- |',
    '| 值1 | 值2 |',
    '',
    '> 引用文本',
    '',
    '```js',
    '<b>not html</b>',
    '```',
    '',
    '---',
    '',
    '`<b>inline code</b>` 是安全的。',
    '',
  ].join('\n');
  validateMarkdownSupported(okMd);
  const md = markdownToHtml(okMd);
  assert.equal(md.html.includes('<h2 id="sec-1">标题</h2>'), true);
  assert.ok(md.html.includes('<strong>粗体</strong>'));
  assert.ok(md.html.includes('<em>斜体</em>'));
  assert.ok(md.html.includes('<code>code</code>'));
  assert.ok(md.html.includes('<a href="https://example.com">链接</a>'));
  assert.ok(md.html.includes('<ul><li>项一</li><li>项二</li></ul>'));
  assert.ok(md.html.includes('<ol><li>第一</li><li>第二</li></ol>'));
  assert.ok(md.html.includes('<table><thead><tr><th>列A</th><th>列B</th></tr></thead>'));
  assert.ok(md.html.includes('<blockquote><p>引用文本</p></blockquote>'));
  assert.ok(md.html.includes('<pre><code class="language-js">&lt;b&gt;not html&lt;/b&gt;</code></pre>'));
  assert.ok(md.html.includes('<hr>'));
  assert.ok(md.html.includes('<code>&lt;b&gt;inline code&lt;/b&gt;</code>'));
  assert.ok(md.tocHtml.includes('<a href="#sec-1">标题</a>'));
  assert.ok(md.tocHtml.includes('class="toc-level-2"'));
  assert.deepEqual(extractMarkdownHeadings(okMd).map((h) => [h.level, h.text]), [[2, '标题']]);

  const bad = [
    ['第一行\n\n<div>原始 HTML</div>\n', '原始 HTML', 3],
    ['第一行\n\n![图](a.png)\n', '图片语法', 3],
    ['第一行\n\n$$x^2$$\n', '数学块', 3],
    ['前文\n\\[\nx=1\n\\]\n', '数学块', 2],
    ['a\n<!-- comment -->\n', '原始 HTML', 2],
  ];
  for (const [src, construct, line] of bad) {
    assert.throws(
      () => markdownToHtml(src),
      (err) => {
        assert.equal(err.code, 'RENDER_UNSUPPORTED_CONTENT');
        assert.equal(err.details.line, line, JSON.stringify(err.details));
        assert.match(err.details.construct, new RegExp(construct));
        return true;
      },
    );
  }
});

test('TEST-FMT-06 html template vars: content HTML inserted raw, other vars escaped; toc generated', async () => {
  const template = { name: 'mini-html', content: '<!DOCTYPE html><html lang="{{language}}"><head><title>{{title}}</title></head><body><nav>{{toc}}</nav><main>{{content}}</main><footer>{{audience}} / {{depth}} / {{granularity}} / {{date}} / {{presetTitle}}</footer></body></html>' };
  const draft = '# 标题一\n\n正文含 < 符号？不会出现尖括号。\n\n## 小节\n\n更多正文。\n';
  // Draft contains `<` in prose: `< 符号` is not a tag (< followed by space) => allowed.
  const render = renderHtmlDocument({
    draft,
    template,
    vars: { title: 'A & "B" <C>', audience: '<aud>', language: 'zh-CN', presetTitle: 'P', depth: 'deep', granularity: 'brief', date: '2026-12-30' },
    citationPolicy: 'none',
  });
  assert.ok(render.content.includes('<title>A &amp; &quot;B&quot; &lt;C&gt;</title>'));
  assert.ok(render.content.includes('<footer>&lt;aud&gt; / deep / brief / 2026-12-30 / P</footer>'));
  assert.ok(render.content.includes('<h1 id="sec-1">标题一</h1>'));
  assert.ok(render.content.includes('<a href="#sec-1">标题一</a>'));
  assert.ok(render.content.includes('<a href="#sec-2">小节</a>'));
  assert.ok(render.content.includes('正文含 &lt; 符号？不会出现尖括号。'));
});
