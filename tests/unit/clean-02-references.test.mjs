// TEST-CLEAN-02: citationPolicy:references — [[mw:src/S#anchor]] -> [n] +
// reference list, first-appearance numbering with reuse, merging an existing
// references section, external supplements (URL + accessedAt), claim markers
// removed but located, [S001] never emitted, citations consistent with
// final-map, clean/citation-policy pass/fail matrix.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { REPO_ROOT } from './helpers/fmt-fixtures.mjs';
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

const DRAFT = [
  '# 调研报告',
  '',
  '## 背景与范围',
  '',
  '本报告聚焦 2025 年之后的资料，引用来源 [[mw:src/S002#p.1]] 与 [[mw:src/S001#p.3]]。',
  '',
  '## 发现与分析',
  '',
  '第一项发现是建立双人复核机制并保留审计记录，确保关键结论可复核 [[mw:claim/C001]]，来源 [[mw:src/S001#p.3]]。',
  '',
  '第二项发现引用同一锚点 [[mw:src/S002#p.1]]，并补充外部来源 [[mw:src/S003#L10-L12]]。[[mw:claim/C002]]',
  '',
  '## 结论与建议',
  '',
  '建议统一来源标注并在发布前完成复核 [[mw:claim/C003]]。',
  '',
].join('\n');

const SOURCES = [
  { id: 'S001', path: 'sources/report.pdf' },
  { id: 'S002', title: '访谈记录' },
  { id: 'S003', path: 'sources/appendix.md' },
];

const EXTRAS = [{ url: 'https://example.com/reading', accessedAt: '2026-12-30', title: '拓展阅读' }];

const TRACE = {
  schemaVersion: 2,
  kind: 'materials-workflow/traceability',
  runId: 'req-ref',
  rows: [
    { id: 'A1', kind: 'acceptance', location: '## 发现与分析', evidence: [{ type: 'claim', ref: 'C001' }], final: { location: '## 发现与分析' } },
    { id: 'A2', kind: 'acceptance', location: '## 发现与分析', evidence: [{ type: 'claim', ref: 'C002' }], final: { location: '## 发现与分析' } },
    { id: 'A3', kind: 'acceptance', location: '## 结论与建议', evidence: [{ type: 'claim', ref: 'C003' }], final: { location: '## 结论与建议' } },
  ],
};

async function renderRef(over = {}) {
  const template = await tpl('research-report', 'md');
  return renderMarkdownDocument({
    draft: DRAFT,
    template,
    vars: { title: '调研报告', audience: '决策层', language: 'zh-CN', presetTitle: '调研报告', depth: 'deep', granularity: 'detailed', date: '2026-12-30' },
    citationPolicy: 'references',
    externalLinks: 'forbid',
    sources: SOURCES,
    extraReferences: EXTRAS,
    ...over,
  });
}

test('TEST-CLEAN-02 references: numbering/reuse, reference list, external URL+accessedAt, claims located, [S###] absent', async () => {
  const render = await renderRef();
  assert.ok(render.content.includes('引用来源 [1] 与 [2]。'));
  assert.ok(render.content.includes('确保关键结论可复核，来源 [2]。'), 'claim marker removed with punctuation cleanup');
  assert.ok(render.content.includes('引用同一锚点 [1]，并补充外部来源 [3]。'));
  assert.ok(!render.content.includes('[[mw:'));
  assert.ok(!render.content.includes('[S001]'));
  assert.ok(!render.content.includes('[S002]'));
  assert.ok(!render.content.includes('[S003]'));

  assert.deepEqual(render.citations, [
    { n: 1, source: 'S002', anchor: 'p.1', count: 2 },
    { n: 2, source: 'S001', anchor: 'p.3', count: 2 },
    { n: 3, source: 'S003', anchor: 'L10-L12', count: 1 },
    { n: 4, source: 'external', anchor: '', url: 'https://example.com/reading', accessedAt: '2026-12-30', title: '拓展阅读', count: 1, external: true },
  ]);
  // Single references section with entries in numbering order, external with URL + date.
  const refBlock = render.content.slice(render.content.indexOf('## 参考文献'));
  assert.equal((render.content.match(/^## 参考文献$/gm) ?? []).length, 1);
  assert.ok(refBlock.includes('[1] 访谈记录（p.1）\n[2] report.pdf（p.3）\n[3] appendix.md（L10-L12）\n[4] 拓展阅读（https://example.com/reading，访问日期：2026-12-30）\n'), refBlock);
  // TOC excludes the generated references heading.
  assert.ok(!render.content.includes('- 参考文献'));

  // Claim paragraphs recorded; marker removed but text kept.
  assert.deepEqual(render.claims.map((c) => ({ id: c.claimId, section: c.section })), [
    { id: 'C001', section: '## 发现与分析' },
    { id: 'C002', section: '## 发现与分析' },
    { id: 'C003', section: '## 结论与建议' },
  ]);
  assert.equal(render.claims[0].paragraphText, '第一项发现是建立双人复核机制并保留审计记录，确保关键结论可复核，来源 [2]。');
  assert.equal(render.claims[1].paragraphText, '第二项发现引用同一锚点 [1]，并补充外部来源 [3]。');
  assert.equal(render.claims[2].paragraphText, '建议统一来源标注并在发布前完成复核。');

  const candidate = { file: 'deliverable.md', sha256: sha256Hex(render.content) };
  const map = buildMapForRender({ render, runId: 'req-ref', candidateFile: 'deliverable.md', traceability: TRACE });
  const val = validateFinalMap({
    finalMap: map,
    adapter: 'builtin-md',
    candidate,
    sidecarText: render.content,
    traceability: TRACE,
    keyClaims: ['C001', 'C002', 'C003'],
    acceptanceIds: ['A1', 'A2', 'A3'],
    citationPolicy: 'references',
    runId: 'req-ref',
  });
  assert.equal(val.ok, true, JSON.stringify(val.failures));
  // Normalized excerpt containment (NFKC) for every claim.
  for (const c of map.claims) {
    assert.ok(c.location.excerpt.length >= 16);
    assert.ok(render.content.normalize('NFKC').replace(/\s+/g, ' ').includes(c.location.excerpt));
  }
  assert.equal(map.claims[1].location.excerpt.includes('[1]'), true, 'excerpt keeps in-text citation numbers');
  assert.equal(map.citations.length, 4);

  const clean = cleanArtifact({
    format: 'md',
    artifact: render.content,
    policy: 'references',
    externalLinks: 'forbid',
    finalMap: map,
    manifest: [{ path: 'sources/report.pdf' }, { path: 'sources/appendix.md' }],
  });
  assert.equal(clean.ok, true, JSON.stringify(clean.failures));
  assert.deepEqual(clean.hits, []);
  assert.equal(clean.scope.policy, 'references');
  assert.equal(clean.scope.externalLinks, 'forbid');

  const cit = validateCitationPolicy({ policy: 'references', sidecarText: render.content, finalMap: map });
  assert.equal(cit.ok, true, JSON.stringify(cit.failures));
  assert.equal(cit.scope.policy, 'references');
  assert.equal(cit.scope.references, 4);
  assert.equal(cit.scope.citations, 5); // [1][2] + [2] + [1][3] in the body; reference entries excluded
  assert.deepEqual(cit.scope.dangling, []);
});

test('TEST-CLEAN-02 references: existing references section merged (duplicates dropped, extras renumbered & mapped)', async () => {
  const template = await tpl('research-report', 'md');
  const draft = [
    '# 报告',
    '',
    '## 发现',
    '',
    '发现一引用 [[mw:src/S001#p.3]]，并给出可复核的结论 [[mw:claim/C001]]。',
    '',
    '## 参考文献',
    '',
    '[1] report.pdf（p.3）',
    '[2] 旧的手工条目',
    '',
  ].join('\n');
  const render = renderMarkdownDocument({
    draft,
    template,
    vars: { title: '报告', language: 'zh-CN', presetTitle: '报告', audience: '', depth: 'standard', granularity: 'standard', date: '2026-12-30' },
    citationPolicy: 'references',
    sources: SOURCES,
  });
  assert.equal((render.content.match(/^## 参考文献$/gm) ?? []).length, 1);
  const refBlock = render.content.slice(render.content.indexOf('## 参考文献'));
  assert.ok(refBlock.includes('[1] report.pdf（p.3）\n[2] 旧的手工条目\n'), refBlock);
  assert.equal(render.citations.length, 2);
  assert.deepEqual(render.citations[0], { n: 1, source: 'S001', anchor: 'p.3', count: 1 });
  assert.deepEqual(render.citations[1], { n: 2, source: null, anchor: '', extra: true, title: '旧的手工条目', count: 1 });
  const trace = {
    rows: [
      { id: 'A1', kind: 'acceptance', location: '## 发现', evidence: [{ type: 'claim', ref: 'C001' }], final: { location: '## 发现' } },
    ],
  };
  const map = buildMapForRender({ render, runId: 'req-merge', candidateFile: 'deliverable.md', traceability: trace });
  const val = validateFinalMap({
    finalMap: map,
    adapter: 'builtin-md',
    candidate: { file: 'deliverable.md', sha256: sha256Hex(render.content) },
    sidecarText: render.content,
    traceability: trace,
    keyClaims: ['C001'],
    acceptanceIds: ['A1'],
    citationPolicy: 'references',
  });
  assert.equal(val.ok, true, JSON.stringify(val.failures));
  const clean = cleanArtifact({ format: 'md', artifact: render.content, policy: 'references', externalLinks: 'forbid', finalMap: map });
  assert.equal(clean.ok, true, JSON.stringify(clean.failures));
  const cit = validateCitationPolicy({ policy: 'references', sidecarText: render.content, finalMap: map });
  assert.equal(cit.ok, true, JSON.stringify(cit.failures));
  assert.equal(cit.scope.references, 2);
  assert.equal(cit.scope.citations, 1);
});

test('TEST-CLEAN-02 references: external-only bibliography (no in-text marker) is valid and policy-consistent', async () => {
  const template = await tpl('research-report', 'md');
  const draft = '# 报告\n\n## 发现\n\n本段是足够长的正文，包含关键结论用于定位验证 [[mw:claim/C001]]。\n\n';
  const render = renderMarkdownDocument({
    draft,
    template,
    vars: { title: '报告', language: 'zh-CN', presetTitle: '报告', audience: '', depth: 'standard', granularity: 'standard', date: '2026-12-30' },
    citationPolicy: 'references',
    extraReferences: [{ url: 'https://example.com/a', accessedAt: '2026-12-30', title: '外部资料' }],
  });
  assert.deepEqual(render.citations, [{ n: 1, source: 'external', anchor: '', url: 'https://example.com/a', accessedAt: '2026-12-30', title: '外部资料', count: 1, external: true }]);
  assert.ok(render.content.includes('[1] 外部资料（https://example.com/a，访问日期：2026-12-30）'));
  const trace = { rows: [{ id: 'A1', kind: 'acceptance', location: '## 发现', evidence: [{ type: 'claim', ref: 'C001' }], final: { location: '## 发现' } }] };
  const map = buildMapForRender({ render, candidateFile: 'deliverable.md', traceability: trace });
  const val = validateFinalMap({
    finalMap: map,
    adapter: 'builtin-md',
    candidate: { file: 'deliverable.md', sha256: sha256Hex(render.content) },
    sidecarText: render.content,
    traceability: trace,
    keyClaims: ['C001'],
    acceptanceIds: ['A1'],
    citationPolicy: 'references',
  });
  assert.equal(val.ok, true, JSON.stringify(val.failures));
  const clean = cleanArtifact({ format: 'md', artifact: render.content, policy: 'references', externalLinks: 'forbid', finalMap: map });
  assert.equal(clean.ok, true, JSON.stringify(clean.failures));
  const cit = validateCitationPolicy({ policy: 'references', sidecarText: render.content, finalMap: map });
  assert.equal(cit.ok, true, JSON.stringify(cit.failures));
  assert.deepEqual(cit.scope, { policy: 'references', citations: 0, references: 1, dangling: [] });
});

test('TEST-CLEAN-02 references: missing mapping / unused mapping / missing entry / extra entry / [S###] / accessedAt fail clean + citation-policy', async () => {
  const render = await renderRef();
  const map = buildMapForRender({ render, runId: 'req-ref', candidateFile: 'deliverable.md', traceability: TRACE });
  const baseOpts = { format: 'md', policy: 'references', externalLinks: 'forbid', manifest: [{ path: 'sources/report.pdf' }] };
  const hit = (opts, rule, extra = {}) => {
    const res = cleanArtifact({ ...baseOpts, artifact: render.content, finalMap: map, ...opts });
    assert.equal(res.ok, false, `expected clean failure for ${rule}${extra.label ? ` (${extra.label})` : ''}`);
    assert.ok(res.hits.some((h) => h.rule === rule), `${extra.label ?? ''} expected ${rule}, got ${JSON.stringify(res.hits.map((h) => h.rule))}`);
    return res;
  };
  // Baseline passes.
  assert.equal(cleanArtifact({ ...baseOpts, artifact: render.content, finalMap: map }).ok, true);

  // 1) mapping without in-text citation -> unused mapping (dangling entry).
  const unusedMap = structuredClone(map);
  unusedMap.citations.push({ n: 9, source: 'S009', anchor: 'p.1', count: 1 });
  hit({ finalMap: unusedMap }, 'CITATION_UNUSED', { label: 'unused mapping' });

  // 2) body citation without mapping -> unmapped + dangling.
  const noMap3 = structuredClone(map);
  noMap3.citations = noMap3.citations.filter((c) => c.n !== 3);
  let res = hit({ finalMap: noMap3 }, 'CITATION_UNMAPPED', { label: 'missing mapping for [3]' });
  assert.ok(res.hits.some((h) => h.rule === 'REFERENCE_EXTRA'), 'entry [3] becomes extra without mapping');
  assert.ok(res.scope.dangling.includes(3));

  // 3) mapping without reference entry -> REFERENCE_MISSING.
  const contentNoEntry = render.content.replace('[3] appendix.md（L10-L12）\n', '');
  res = hit({ artifact: contentNoEntry }, 'REFERENCE_MISSING', { label: 'missing [3] reference entry' });
  assert.ok(res.hits.some((h) => h.rule === 'REFERENCE_COUNT_MISMATCH'));

  // 4) extra entry not mapped -> REFERENCE_EXTRA + count mismatch.
  const contentExtraEntry = render.content.replace('\n\n## 参考文献', '\n\n## 参考文献\n\n[9] 悬空条目');
  res = hit({ artifact: contentExtraEntry }, 'REFERENCE_EXTRA', { label: 'extra [9] entry' });
  assert.ok(res.hits.some((h) => h.rule === 'REFERENCE_COUNT_MISMATCH'));

  // 5) [S001] / old-style anchor leak -> SOURCE_ANCHOR / LEGACY_ANCHOR (references also forbids them).
  hit({ artifact: `${render.content}\n见 [S001]。\n` }, 'SOURCE_ANCHOR');
  hit({ artifact: `${render.content}\n旧锚点 [S001 · p.3]。\n` }, 'LEGACY_ANCHOR');

  // 6) external citation missing accessedAt in mapping.
  const badExt = structuredClone(map);
  delete badExt.citations.find((c) => c.n === 4).accessedAt;
  res = hit({ finalMap: badExt }, 'EXTERNAL_ACCESSED_AT_MISSING', { label: 'missing accessedAt mapping' });
  const valBad = validateFinalMap({
    finalMap: badExt,
    adapter: 'builtin-md',
    candidate: { file: 'deliverable.md', sha256: sha256Hex(render.content) },
    sidecarText: render.content,
    traceability: TRACE,
    keyClaims: ['C001', 'C002', 'C003'],
    acceptanceIds: ['A1', 'A2', 'A3'],
    citationPolicy: 'references',
  });
  assert.equal(valBad.ok, false);
  assert.ok(valBad.failures.some((f) => /accessedAt/.test(f.detail)));

  // 7) external reference entry missing the access date -> EXTERNAL_ACCESSED_AT_MISSING.
  const contentBadDate = render.content.replace('访问日期：2026-12-30', '访问日期：未知');
  res = hit({ artifact: contentBadDate }, 'EXTERNAL_ACCESSED_AT_MISSING', { label: 'missing date in entry' });
  // 8) external reference entry missing URL -> EXTERNAL_REF_URL_MISSING.
  const contentBadUrl = render.content.replace('https://example.com/reading', '');
  res = hit({ artifact: contentBadUrl }, 'EXTERNAL_REF_URL_MISSING', { label: 'missing url in entry' });

  // 9) body URL under externalLinks:forbid -> EXTERNAL_URL; references list URL alone is fine.
  const contentBodyUrl = render.content.replace('\n\n## 参考文献', '\n\n正文链接 https://example.com/body\n\n## 参考文献');
  hit({ artifact: contentBodyUrl }, 'EXTERNAL_URL');

  // 10) references policy map validated under citationPolicy none -> citations must be empty.
  const valNone = validateFinalMap({
    finalMap: map,
    adapter: 'builtin-md',
    candidate: { file: 'deliverable.md', sha256: sha256Hex(render.content) },
    sidecarText: render.content,
    traceability: TRACE,
    keyClaims: ['C001', 'C002', 'C003'],
    acceptanceIds: ['A1', 'A2', 'A3'],
    citationPolicy: 'none',
  });
  assert.equal(valNone.ok, false);
  assert.ok(valNone.failures.some((f) => /citationPolicy=none/.test(f.detail)));

  // 11) citation-policy gate fails on the same structural issues.
  const polUnused = validateCitationPolicy({ policy: 'references', sidecarText: render.content, finalMap: unusedMap });
  assert.equal(polUnused.ok, false);
  assert.ok(polUnused.failures.some((f) => f.rule === 'CITATION_UNUSED'));
  const polMissing = validateCitationPolicy({ policy: 'references', sidecarText: contentNoEntry, finalMap: map });
  assert.equal(polMissing.ok, false);
  assert.ok(polMissing.failures.some((f) => f.rule === 'REFERENCE_MISSING'));
  const polNone = validateCitationPolicy({ policy: 'none', sidecarText: render.content, finalMap: map });
  assert.equal(polNone.ok, false);
  assert.ok(polNone.failures.some((f) => f.rule === 'CITATION_INLINE'));
  assert.ok(polNone.failures.some((f) => f.rule === 'REFERENCES_HEADING'));
});

test('TEST-CLEAN-02 references: renderer rejects malformed/unknown [[mw:…]] markers; plain-text draft without markers yields no refs section', async () => {
  const template = await tpl('research-report', 'md');
  const base = { template, vars: { title: 'T' }, citationPolicy: 'references' };
  assert.throws(() => renderMarkdownDocument({ ...base, draft: '正文 [[mw:claim/C1]] 短 id 非法。' }), (e) => e.code === 'INVALID_MARKER');
  assert.throws(() => renderMarkdownDocument({ ...base, draft: '正文 [[mw:src/S001]] 缺锚点。' }), (e) => e.code === 'INVALID_MARKER');
  assert.throws(() => renderMarkdownDocument({ ...base, draft: '正文 [[mw:unknown/X]] 未知标记。' }), (e) => e.code === 'INVALID_MARKER');
  assert.throws(() => renderMarkdownDocument({ ...base, draft: '正文 [[mw:claim/C001 未闭合。' }), (e) => e.code === 'INVALID_MARKER');
  assert.throws(() => renderMarkdownDocument({ ...base, draft: '正文 [[mw:src/S001#p.1]]。', extraReferences: [{ url: 'ftp://x', accessedAt: '2026-12-30' }] }), (e) => e.code === 'INVALID_ARGUMENT');

  // No markers at all: no references section, still valid under references policy.
  const r = renderMarkdownDocument({ ...base, draft: '# 标题\n\n## 结论\n\n这是完全不含标记的正文段落，用于验证参考文献处理。\n\n' });
  assert.ok(!r.content.includes('## 参考文献'));
  assert.deepEqual(r.citations, []);
  const clean = cleanArtifact({ format: 'md', artifact: r.content, policy: 'references', externalLinks: 'forbid' });
  assert.equal(clean.ok, true, JSON.stringify(clean.failures));
  const pol = validateCitationPolicy({ policy: 'references', sidecarText: r.content, finalMap: { citations: [] } });
  assert.equal(pol.ok, true, JSON.stringify(pol.failures));
  assert.deepEqual(pol.scope, { policy: 'references', citations: 0, references: 0, dangling: [] });
});
