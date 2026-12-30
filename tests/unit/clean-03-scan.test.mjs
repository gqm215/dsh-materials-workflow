// TEST-FMT-09 + TEST-CLEAN-03 (scan part): clean syntax positive/negative
// matrix, ordinary-word non-interference, none/references citation checks,
// externalLinks forbid/allow, docx/pptx hidden markers via built-in unzip,
// pdf sidecar / .tex double scan, HTML visible text + raw attributes.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDocx,
  buildPptx,
  pptxTable,
  pptxTextShape,
  wP,
  wTbl,
} from './helpers/fmt-fixtures.mjs';
import {
  cleanArtifact,
  htmlSingleFileCheck,
  scanClean,
  validateCitationPolicy,
} from '../../src/render/index.js';

function hitsOf(text, opts = {}) {
  return scanClean({ text, policy: 'none', externalLinks: 'allow', ...opts }).hits;
}
function rulesOf(text, opts = {}) {
  return [...new Set(hitsOf(text, opts).map((h) => h.rule))];
}
function expectRule(text, rule, opts = {}) {
  const hits = hitsOf(text, opts);
  assert.ok(hits.some((h) => h.rule === rule), `${JSON.stringify(text)} -> expected ${rule}, got ${JSON.stringify(hits.map((h) => h.rule))}`);
}
function expectClean(text, opts = {}) {
  const res = scanClean({ text, policy: 'none', externalLinks: 'allow', ...opts });
  assert.equal(res.ok, true, `${JSON.stringify(text)} should be clean, got ${JSON.stringify(res.hits)}`);
}

test('TEST-FMT-09 forbidden syntax positive matrix (§9.7.3 exact forms)', () => {
  // Internal markers / old anchors / claims file / materials tools.
  expectRule('残留 [[mw:claim/C001]] 标记', 'INTERNAL_MARKER');
  expectRule('残留 [[mw:claim:C1]] 变体', 'INTERNAL_MARKER');
  expectRule('残留 [[mw:src/S001#p.3]] 标记', 'INTERNAL_MARKER');
  expectRule('旧式锚点 [S001 · p.3] 残留', 'LEGACY_ANCHOR');
  expectRule('旧式锚点 [S001·p.3] 残留', 'LEGACY_ANCHOR');
  expectRule('旧式锚点 [S012 · slide.3] 残留', 'LEGACY_ANCHOR');
  expectRule('见 claims.jsonl 文件', 'CLAIMS_FILE');
  expectRule('见 claim.jsonl 文件', 'CLAIMS_FILE');
  expectRule('见 CLAIMS.JSONL 文件', 'CLAIMS_FILE');
  for (const tool of ['materials_start', 'materials_submit', 'materials_approve', 'materials_status', 'materials_revise', 'materials_resume', 'materials_task', 'materials_ledger', 'materials_verify', 'material_start', 'material_verify']) {
    expectRule(`调用 ${tool} 工具`, 'MATERIALS_TOOL');
  }
  // Status bracket / parenthesis forms.
  for (const tag of ['提取失败', '质量不足', '提取存疑', '单源', '存疑', '未核实']) {
    expectRule(`结论【${tag}】。`, 'STATUS_BRACKET');
  }
  for (const tag of ['提取失败', '质量不足', '提取存疑', '单源', '未核实']) {
    expectRule(`结论（${tag}）。`, 'STATUS_PAREN');
    expectRule(`结论(${tag})。`, 'STATUS_PAREN');
  }
  // NOTE: §9.7.3's parenthesized list is exactly 提取失败|质量不足|提取存疑|单源|未核实
  // (bare 存疑 is only forbidden in 【】 or [ ] forms).
  expectClean('结论（存疑）。');
  // Status field forms.
  for (const field of ['来源等级', '置信度', '覆盖状态', '提取状态']) {
    expectRule(`${field}：高`, 'STATUS_FIELD');
    expectRule(`${field}: 高`, 'STATUS_FIELD');
  }
  // Label tags (only with 标签 syntax).
  for (const label of ['原文事实', '跨源归纳', '模型推断', '外部补充']) {
    expectRule(`标签：${label}`, 'LABEL_TAG');
    expectRule(`标签 ${label}`, 'LABEL_TAG');
    expectRule(`标签:${label}`, 'LABEL_TAG');
  }
  // Claim ids.
  for (const claim of ['claim C001', 'claim#C001', 'claim：C001', 'claim: C001', 'Claim C1234']) {
    expectRule(`见 ${claim} 标记`, 'CLAIM_ID');
  }
  // Check tags.
  for (const tag of ['待核实', '未核实', '存疑', '单源']) {
    expectRule(`结论[${tag}]。`, 'CHECK_TAG');
  }
  // Source anchors: bracketed and bare.
  expectRule('见 [S001]。', 'SOURCE_ANCHOR');
  expectRule('见 [S1234]。', 'SOURCE_ANCHOR');
  expectRule('来源 S001 的第 3 页', 'SOURCE_ANCHOR_BARE');
  expectRule('S001 关键结论', 'SOURCE_ANCHOR_BARE');
  // cleanArtifact wraps the same hits as CLEAN_VIOLATION failures.
  const res = cleanArtifact({ format: 'md', artifact: '结论【单源】与 [S001 · p.3]。', policy: 'none', externalLinks: 'forbid' });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => f.code === 'CLEAN_VIOLATION' && f.rule === 'STATUS_BRACKET'));
  assert.ok(res.failures.some((f) => f.code === 'CLEAN_VIOLATION' && f.rule === 'LEGACY_ANCHOR'));
});

test('TEST-FMT-09 ordinary words are never flagged (no keyword over-matching)', () => {
  const cleanLines = [
    '# 失败案例与易错点',
    '',
    '失败案例分析表明，该方案失败的原因值得复盘。',
    '',
    '单源数据可能不足，应对单源结论做交叉验证；单源本身不是问题。',
    '',
    '存疑之处需要进一步复核，提取失败的原因可能是语言包缺失。',
    '',
    '示例：计算过程如下，原文事实与模型推断应在内部区分，跨源归纳与外部补充亦然。',
    '',
    '标签设计与 claim 管理属于内部流程，claims 数量不影响成稿。',
    '',
    '材料整理完成后提交，XS001Y 不是来源编号，S001X 也不是。',
    '',
    '参考来源包括三类资料，参考文献格式要求见模板。',
    '',
    '结论（示例）与【示例】只是普通说明，[示例] 同样不是状态标签。',
    '',
  ];
  const text = cleanLines.join('\n');
  expectClean(text);
  const res = scanClean({ text, policy: 'none', externalLinks: 'forbid' });
  assert.equal(res.ok, true, JSON.stringify(res.hits));
  // Individually, each tricky ordinary word is clean too.
  for (const phrase of ['失败案例分析', '单源数据', '存疑之处', '提取失败的原因', '示例', '原文事实', '模型推断', '跨源归纳', '外部补充', '标签', 'claim', 'claims', '单源', '存疑', '失败', '材料整理']) {
    expectClean(`${phrase}。`);
  }
  // An empty document is never a vacuous pass.
  const empty = scanClean({ text: '   \n', policy: 'none', externalLinks: 'forbid' });
  assert.equal(empty.ok, false);
  assert.ok(empty.failures.some((f) => f.code === 'CLEAN_SCAN_EMPTY'));
});

test('TEST-FMT-09 none policy: inline [n] / references headings / source file lists / externalLinks', () => {
  // Inline [n] is forbidden; ordered list markers 1. are not.
  expectRule('结论引用 [1]。', 'CITATION_INLINE');
  expectRule('结论引用 [12] 与 [123]。', 'CITATION_INLINE');
  expectClean('1. 第一项\n2. 第二项\n3. 第三项\n');
  expectClean('步骤 1. 与步骤 2. 不是引用。');
  // References / reference-source headings.
  expectRule('## 参考文献\n\n内容', 'REFERENCES_HEADING');
  expectRule('### 参考来源\n\n内容', 'REFERENCES_HEADING');
  expectRule('参考文献\n[1] 某条目', 'REFERENCES_HEADING');
  expectRule('参考来源\n某种列表', 'REFERENCES_HEADING');
  expectClean('参考文献格式要求如下，请按学校规范排版。');
  // Source file names in citation context (manifest basenames).
  const manifest = [{ path: 'sources/lecture01.pdf' }, { path: 'sources/notes.txt' }, { id: 'S003', path: 'sources/verylongname.md' }];
  expectRule('来源：lecture01.pdf', 'SOURCE_FILENAME_LIST', { manifest });
  expectRule('参考：notes.txt 与 verylongname.md', 'SOURCE_FILENAME_LIST', { manifest });
  expectRule('## 参考文献\n\n[1] lecture01.pdf（p.1）', 'SOURCE_FILENAME_LIST', { manifest });
  expectClean('本讲义 lecture01.pdf 的第 3 页讨论了该问题，值得一读。', { manifest });
  // Without manifest, basenames are ordinary text.
  expectClean('来源：lecture01.pdf');
  // External URLs: allowed only with externalLinks=allow (open-book); not ftp/http-less.
  const urlText = '延伸阅读：https://example.com/reading 与 http://example.org/a?b=1 。';
  expectRule(urlText, 'EXTERNAL_URL', { externalLinks: 'forbid' });
  expectClean(urlText, { externalLinks: 'allow' });
  expectClean('协议 ftp://example.com/file 不在 http(s) 规则内。', { externalLinks: 'forbid' });
  // allow still forbids mixing with citation syntax / references / anchors.
  expectRule('见 [1] 与 https://example.com/x', 'CITATION_INLINE', { externalLinks: 'allow' });
  expectRule('## 参考文献\nhttps://example.com/x', 'REFERENCES_HEADING', { externalLinks: 'allow' });
  expectRule('见 [S001] 与 https://example.com/x', 'SOURCE_ANCHOR', { externalLinks: 'allow' });
  // allow + open-book normal URL passes.
  const openBook = '## 延伸阅读\n\n可进一步阅读 https://example.com/reading 中的公开材料作为拓展。\n';
  const res = cleanArtifact({ format: 'md', artifact: openBook, policy: 'none', externalLinks: 'allow' });
  assert.equal(res.ok, true, JSON.stringify(res.failures));
  assert.equal(validateCitationPolicy({ policy: 'none', sidecarText: openBook, externalLinks: 'allow' }).ok, true);
  // citation-policy none also rejects source anchors (bare or bracketed).
  const polAnchor = validateCitationPolicy({ policy: 'none', sidecarText: '正文引用来源 S001 与 [S002]。', externalLinks: 'allow' });
  assert.equal(polAnchor.ok, false);
  assert.ok(polAnchor.failures.some((f) => f.rule === 'SOURCE_ANCHOR_BARE'));
  assert.ok(polAnchor.failures.some((f) => f.rule === 'SOURCE_ANCHOR'));
});

test('TEST-FMT-09 references policy: [S###] and old anchors still forbidden; URLs in body forbidden under forbid, allowed under allow', () => {
  const finalMap = { citations: [{ n: 1, source: 'S001', anchor: 'p.3', count: 1 }] };
  const body = '## 发现\n\n正文引用 [1]。\n\n## 参考文献\n\n[1] report.pdf（p.3）\n';
  assert.equal(cleanArtifact({ format: 'md', artifact: body, policy: 'references', externalLinks: 'forbid', finalMap }).ok, true);
  // [S001] / old anchor in body.
  expectRule('正文 [S001] 引用 [1]。', 'SOURCE_ANCHOR', { policy: 'references', externalLinks: 'forbid', finalMap });
  expectRule('正文 [S001 · p.3] 引用 [1]。', 'LEGACY_ANCHOR', { policy: 'references', externalLinks: 'forbid', finalMap });
  // Body URL under forbid; under allow it does not hit EXTERNAL_URL, but citation structure is still checked.
  const bodyUrl = body.replace('正文引用 [1]。', '正文引用 [1]，详见 https://example.com/body 。');
  const forbid = cleanArtifact({ format: 'md', artifact: bodyUrl, policy: 'references', externalLinks: 'forbid', finalMap });
  assert.equal(forbid.ok, false);
  assert.ok(forbid.hits.some((h) => h.rule === 'EXTERNAL_URL'));
  const allow = cleanArtifact({ format: 'md', artifact: bodyUrl, policy: 'references', externalLinks: 'allow', finalMap });
  assert.equal(allow.ok, true, JSON.stringify(allow.failures));
  // Reference entries may contain source file names in references policy.
  const names = body.replace('[1] report.pdf（p.3）', '[1] lecture01.pdf（p.3）');
  assert.equal(cleanArtifact({ format: 'md', artifact: names, policy: 'references', externalLinks: 'forbid', finalMap, manifest: [{ path: 'sources/lecture01.pdf' }] }).ok, true);
  // Internal markers are forbidden in references output too.
  expectRule('残留 [[mw:claim/C001]]', 'INTERNAL_MARKER', { policy: 'references', externalLinks: 'forbid' });
});

test('TEST-FMT-09 binary docx candidate: markers hidden in body/table/header/footer/footnote/comment are caught by built-in unpack scan', () => {
  const docx = buildDocx({
    body: [
      wP('干净的正文段落，没有内部语法。'),
      wTbl([['正常表格', '表格里藏了【提取失败】']]),
    ].join(''),
    headers: { 'header1.xml': wP('页眉藏了 [S001 · p.3]') },
    footers: { 'footer1.xml': wP('页脚 claim C001') },
    footnotes: `<w:footnote w:id="1">${wP('脚注里标签：原文事实')}</w:footnote>`,
    comments: `<w:comment w:id="0">${wP('批注里 [[mw:claim/C001]]')}</w:comment>`,
  });
  const res = cleanArtifact({ format: 'docx', artifact: docx, policy: 'none', externalLinks: 'forbid' });
  assert.equal(res.ok, false);
  assert.equal(res.scope.scanned, 'docx-xml');
  const rules = new Set(res.hits.map((h) => h.rule));
  for (const rule of ['STATUS_BRACKET', 'LEGACY_ANCHOR', 'CLAIM_ID', 'LABEL_TAG', 'INTERNAL_MARKER']) {
    assert.ok(rules.has(rule), `expected docx scan to catch ${rule}, got ${JSON.stringify([...rules])}`);
  }
  // Benign docx candidate passes.
  const benign = buildDocx({ body: [wP('正文段落，内容充分且正常。'), wTbl([['列一', '列二'], ['值一', '值二']])].join('') });
  const ok = cleanArtifact({ format: 'docx', artifact: benign, policy: 'none', externalLinks: 'forbid' });
  assert.equal(ok.ok, true, JSON.stringify(ok.failures));
  // Corrupt / encrypted / empty candidates cannot be scanned -> failure (not silent pass).
  for (const bad of [Buffer.from('not a docx'), Buffer.alloc(0), Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(64)])]) {
    const r = cleanArtifact({ format: 'docx', artifact: bad, policy: 'none', externalLinks: 'forbid' });
    assert.equal(r.ok, false);
    assert.ok(r.failures.some((f) => f.rule === 'CLEAN_SCAN_EMPTY'));
  }
});

test('TEST-FMT-09 binary pptx candidate: markers hidden in slide text / table / notes are caught', () => {
  const pptx = buildPptx({
    slides: [
      {
        body: [
          pptxTextShape('标题页', { phType: 'title' }),
          pptxTextShape('正文调用 materials_start 不当'),
          pptxTable([['列', '值'], ['正常', '（单源）']]),
        ],
        notes: '备注里藏着 [S001 · p.3] 与 [待核实]',
      },
      {
        body: [pptxTextShape('第二页', { phType: 'title' }), pptxTextShape('这里正常。')],
      },
    ],
  });
  const res = cleanArtifact({ format: 'pptx', artifact: pptx, policy: 'none', externalLinks: 'forbid' });
  assert.equal(res.ok, false);
  assert.equal(res.scope.scanned, 'pptx-xml');
  const rules = new Set(res.hits.map((h) => h.rule));
  for (const rule of ['MATERIALS_TOOL', 'STATUS_PAREN', 'LEGACY_ANCHOR', 'CHECK_TAG']) {
    assert.ok(rules.has(rule), `expected pptx scan to catch ${rule}, got ${JSON.stringify([...rules])}`);
  }
  const benign = buildPptx({ slides: [{ body: [pptxTextShape('正常标题', { phType: 'title' }), pptxTextShape('正常正文内容。')], notes: '正常备注。' }] });
  const ok = cleanArtifact({ format: 'pptx', artifact: benign, policy: 'none', externalLinks: 'forbid' });
  assert.equal(ok.ok, true, JSON.stringify(ok.failures));
  const bad = cleanArtifact({ format: 'pptx', artifact: Buffer.from('broken'), policy: 'none', externalLinks: 'forbid' });
  assert.equal(bad.ok, false);
  assert.ok(bad.failures.some((f) => f.rule === 'CLEAN_SCAN_EMPTY'));
});

test('TEST-FMT-09 pdf sidecar / .tex double scan: empty sidecar fails; markers in .tex comments still caught', () => {
  const cleanTex = '\\documentclass{ctexart}\n\\begin{document}\n第一章 正文。\n\\end{document}\n';
  const dirtyTexComment = '% [[mw:claim/C001]] 藏注释里\n\\documentclass{ctexart}\n\\begin{document}\n正文。\n\\end{document}\n';
  // Clean sidecar + clean tex -> ok.
  let res = cleanArtifact({ format: 'pdf', sidecarText: '第一章 正文。', texSource: cleanTex, policy: 'none', externalLinks: 'forbid', sidecarSource: 'tex-source' });
  assert.equal(res.ok, true, JSON.stringify(res.failures));
  assert.equal(res.scope.scanned, 'pdf-sidecar');
  assert.equal(res.scope.sidecarSource, 'tex-source');
  // Clean sidecar but tex comment has marker -> caught in tex scan (no comment exception).
  res = cleanArtifact({ format: 'pdf', sidecarText: '第一章 正文。', texSource: dirtyTexComment, policy: 'none', externalLinks: 'forbid' });
  assert.equal(res.ok, false);
  assert.ok(res.hits.some((h) => h.rule === 'INTERNAL_MARKER' && /^tex:/.test(h.where)), JSON.stringify(res.hits));
  assert.deepEqual(res.scope.scannedSources, ['pdf-sidecar', 'tex']);
  // Sidecar has marker -> caught in sidecar scan.
  res = cleanArtifact({ format: 'pdf', sidecarText: '正文 [S001 · p.3]。', texSource: cleanTex, policy: 'none', externalLinks: 'forbid' });
  assert.equal(res.ok, false);
  assert.ok(res.hits.some((h) => h.rule === 'LEGACY_ANCHOR'));
  // Old anchor in tex comment.
  res = cleanArtifact({ format: 'pdf', sidecarText: '正文。', texSource: '% [S001·p.3]\n\\begin{document}x\\end{document}', policy: 'none', externalLinks: 'forbid' });
  assert.equal(res.ok, false);
  assert.ok(res.hits.some((h) => h.rule === 'LEGACY_ANCHOR' && /^tex:/.test(h.where)));
  // Empty sidecar -> clean failure even if tex looks clean.
  res = cleanArtifact({ format: 'pdf', sidecarText: '  ', texSource: cleanTex, policy: 'none', externalLinks: 'forbid' });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => f.code === 'CLEAN_SCAN_EMPTY' || f.rule === 'CLEAN_SCAN_EMPTY'));
  // pdf references policy with mapping: sidecar + tex clean.
  const sidecar = '## 发现\n\n正文引用 [1]。\n\n## 参考文献\n\n[1] report.pdf（p.3）\n';
  const finalMap = { citations: [{ n: 1, source: 'S001', anchor: 'p.3', count: 1 }] };
  res = cleanArtifact({ format: 'pdf', sidecarText: sidecar, texSource: '\\begin{document}正文。\\end{document}', policy: 'references', externalLinks: 'forbid', finalMap, sidecarSource: 'pdf-text' });
  assert.equal(res.ok, true, JSON.stringify(res.failures));
  // tex with no mapping but `[1]`-looking LaTeX option under none policy: use real marker instead.
  res = cleanArtifact({ format: 'tex', artifact: dirtyTexComment, policy: 'none', externalLinks: 'forbid' });
  assert.equal(res.ok, false);
  assert.equal(res.scope.scanned, 'tex');
});

test('TEST-FMT-09 html clean: visible text + raw attributes/comments scanned; external <a href> under forbid/allow', () => {
  const html =
    '<!DOCTYPE html><html><head><title>标题 [[mw:claim/C001]]</title></head><body>' +
    '<p>正常正文，内容充分。</p>' +
    '<img src="data:image/png;base64,AAAA" alt="状态：【单源】">' +
    '<!-- 注释里藏 [S001 · p.3] -->' +
    '<a href="https://example.com/x">外部链接</a>' +
    '</body></html>';
  let res = cleanArtifact({ format: 'html', artifact: html, policy: 'none', externalLinks: 'forbid' });
  assert.equal(res.ok, false);
  assert.equal(res.scope.scanned, 'html');
  const rules = new Set(res.hits.map((h) => h.rule));
  for (const rule of ['INTERNAL_MARKER', 'STATUS_BRACKET', 'LEGACY_ANCHOR', 'EXTERNAL_URL']) {
    assert.ok(rules.has(rule), `expected html clean to catch ${rule}, got ${JSON.stringify([...rules])}`);
  }
  assert.ok(res.hits.some((h) => h.rule === 'STATUS_BRACKET' && h.where === 'raw'), 'alt attribute marker is caught in raw scan');
  // allow: external href allowed; other markers still caught.
  res = cleanArtifact({ format: 'html', artifact: html, policy: 'none', externalLinks: 'allow' });
  assert.equal(res.ok, false);
  assert.equal(res.hits.some((h) => h.rule === 'EXTERNAL_URL'), false);

  // Clean html with an ordinary external link (open-book style) passes with allow, fails with forbid.
  const okHtml = '<!DOCTYPE html><html><head><title>开卷资料</title></head><body><h2 id="sec-1">延伸阅读</h2><p>延伸阅读：<a href="https://example.com/reading">公开材料</a></p></body></html>';
  assert.equal(cleanArtifact({ format: 'html', artifact: okHtml, policy: 'none', externalLinks: 'allow' }).ok, true);
  const forbid = cleanArtifact({ format: 'html', artifact: okHtml, policy: 'none', externalLinks: 'forbid' });
  assert.equal(forbid.ok, false);
  assert.ok(forbid.hits.some((h) => h.rule === 'EXTERNAL_URL' && h.where === 'raw'));
  // Unquoted href must not bypass the raw-HTML external URL check.
  const unquotedHtml = okHtml.replace('href="https://example.com/reading"', 'href=https://example.com/reading');
  const forbidUnquoted = cleanArtifact({ format: 'html', artifact: unquotedHtml, policy: 'none', externalLinks: 'forbid' });
  assert.equal(forbidUnquoted.ok, false);
  assert.ok(forbidUnquoted.hits.some((h) => h.rule === 'EXTERNAL_URL' && h.where === 'raw'), JSON.stringify(forbidUnquoted.hits));
  // html-single-file is a separate gate: external <img> fails it, clean alone focuses on markers/URLs.
  const extImg = '<!DOCTYPE html><html><body><img src="https://example.com/a.png"><p>正文。</p></body></html>';
  assert.equal(htmlSingleFileCheck(extImg).ok, false);
  assert.equal(cleanArtifact({ format: 'html', artifact: extImg, policy: 'none', externalLinks: 'forbid' }).ok, true);
});
