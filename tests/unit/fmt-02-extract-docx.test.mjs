// TEST-FMT-02: docx extraction — paragraphs/headings/tables/images/header/
// footnote/comment anchors; DOCTYPE rejection; corrupt zip -> failed; partial
// issues; macros not followed; zip bomb / size limits.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  extractDocx,
  extractToRun,
  isValidAnchor,
  readExtractionIndex,
  sha256Hex,
  validateBlocks,
  verifyExtractionIntegrity,
} from '../../src/extract/index.js';
import {
  FIXED_TIME,
  buildDocx,
  buildZip,
  makeRunDir,
  tinyPng,
  wDrawing,
  wP,
  wTbl,
  wHeading,
} from './helpers/fmt-fixtures.mjs';

const OLE_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

function fullDocx() {
  const image = tinyPng('fig-1');
  const body = [
    wHeading('第一章 标题', 1),
    `<w:p><w:r><w:t>甲</w:t><w:tab/><w:t>乙</w:t><w:br/><w:t>丙</w:t></w:r></w:p>`,
    wP('二级标题', { outlineLvl: 1 }),
    `<w:p><w:r><w:t>保留</w:t></w:r><w:del w:id="1"><w:r><w:delText>已删除</w:delText></w:r></w:del><w:r><w:t>结尾</w:t></w:r></w:p>`,
    `<w:p><w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:t>3</w:t></w:r></w:p>`,
    wTbl([
      ['表头A', '表头B'],
      ['值1', '值2|竖线'],
    ]),
    `<w:p>${wDrawing({ relId: 'rId1', descr: '示意图', title: '图标题' })}</w:p>`,
    `<w:p><w:r><w:drawing><wp:inline><wp:docPr id="2" name="TextBox"/><a:graphic><a:graphicData uri="urn:tb"><wps:wsp><wps:txbx><w:txbxContent><w:p><w:r><w:t>文本框内容</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`,
  ].join('');
  return buildDocx({
    body,
    styles: [
      { id: 'Heading1', name: 'heading 1' },
      { id: 'Heading2', name: 'heading 2' },
      { id: 'MyHeading', name: 'My Heading', basedOn: 'Heading2' },
      { id: 'Title', name: 'Title' },
    ],
    rels: [{ id: 'rId1', target: 'media/image1.png' }],
    media: { 'image1.png': image },
    headers: { 'header1.xml': wP('页眉秘密') },
    footers: { 'footer1.xml': wP('页脚说明') },
    footnotes: `<w:footnote w:id="1">${wP('脚注内容')}</w:footnote>`,
    comments: `<w:comment w:id="0" w:author="A">${wP('批注内容')}</w:comment>`,
  });
}

test('TEST-FMT-02 docx: paragraphs, headings, tables, images, headers/footnotes/comments', () => {
  const bytes = fullDocx();
  const res = extractDocx(bytes, { sourceId: 'S001', extractedAt: FIXED_TIME });
  assert.equal(res.status, 'ok', JSON.stringify(res.issues));
  assert.equal(res.extractor, 'builtin-docx');
  assert.equal(res.kind, 'docx');
  assert.deepEqual(res.issues, []);
  assert.equal(res.extractedAt, FIXED_TIME);
  assert.ok(validateBlocks(res.blocks, { kind: 'docx' }).ok);
  assert.equal(res.blocks.length, 16);

  const byAnchor = new Map();
  for (const b of res.blocks) {
    if (!byAnchor.has(b.anchor)) byAnchor.set(b.anchor, []);
    byAnchor.get(b.anchor).push(b);
  }
  // Headings: style Heading1 -> level 1; outlineLvl 1 -> level 2.
  assert.deepEqual(byAnchor.get('para.1')[0], { anchor: 'para.1', kind: 'heading', text: '第一章 标题', level: 1 });
  assert.equal(byAnchor.get('para.3')[0].kind, 'heading');
  assert.equal(byAnchor.get('para.3')[0].level, 2);
  // Runs: tab -> \t, br -> \n; deleted text not exported; field code skipped, result kept.
  assert.equal(byAnchor.get('para.2')[0].text, '甲\t乙\n丙');
  assert.equal(byAnchor.get('para.4')[0].text, '保留结尾');
  assert.ok(!byAnchor.get('para.4')[0].text.includes('已删除'));
  assert.equal(byAnchor.get('para.5')[0].text, '3');
  // Table cell paragraphs are in document flow order, then the table block.
  assert.deepEqual(
    ['para.6', 'para.7', 'para.8', 'para.9'].map((a) => byAnchor.get(a)[0].text),
    ['表头A', '表头B', '值1', '值2|竖线'],
  );
  const tbl = byAnchor.get('tbl.1')[0];
  assert.equal(tbl.kind, 'table');
  assert.equal(tbl.text, '| 表头A | 表头B |\n| --- | --- |\n| 值1 | 值2\\|竖线 |');
  // Image block: alt from wp:docPr descr; media extracted with sha8 path.
  const img = byAnchor.get('img.1')[0];
  assert.equal(img.kind, 'image');
  assert.equal(img.text, '示意图');
  const expectedSha = sha256Hex(tinyPng('fig-1'));
  assert.match(img.image.path, /^extraction\/S001\/images\/[0-9a-f]{8}\.png$/);
  assert.equal(img.image.path, `extraction/S001/images/${expectedSha.slice(0, 8)}.png`);
  assert.equal(img.image.sha256, expectedSha);
  // Text box content extracted as a normal paragraph (best effort).
  assert.equal(byAnchor.get('para.12')[0].text, '文本框内容');
  // Headers/footers/footnotes/comments are appended as para blocks with attrs.part.
  assert.deepEqual(byAnchor.get('para.13')[0], { anchor: 'para.13', kind: 'text', text: '页眉秘密', attrs: { part: 'header1.xml' } });
  assert.equal(byAnchor.get('para.14')[0].text, '页脚说明');
  assert.equal(byAnchor.get('para.14')[0].attrs.part, 'footer1.xml');
  assert.equal(byAnchor.get('para.15')[0].text, '脚注内容');
  assert.equal(byAnchor.get('para.15')[0].attrs.part, 'footnotes.xml');
  assert.equal(byAnchor.get('para.16')[0].text, '批注内容');
  assert.equal(byAnchor.get('para.16')[0].attrs.part, 'comments.xml');

  // Every anchor in the contract: para.<n> (only emitted blocks), tbl.<n>, img.<n>.
  for (const b of res.blocks) assert.ok(isValidAnchor('docx', b.anchor), b.anchor);

  // Images: deduped by content; bytes and metadata recorded for the writer.
  assert.equal(res.images.length, 1);
  assert.equal(res.images[0].path, img.image.path);
  assert.equal(res.images[0].sha256, expectedSha);
  assert.equal(res.images[0].bytes, tinyPng('fig-1').length);
  assert.ok(Buffer.isBuffer(res.images[0].data));
  assert.equal(res.images[0].data.toString('base64'), tinyPng('fig-1').toString('base64'));

  // Normalized markdown is deterministic and covers all blocks.
  assert.ok(res.normalized.startsWith('# 第一章 标题\n'));
  assert.ok(res.normalized.includes('## 二级标题'));
  assert.ok(res.normalized.includes('| 表头A | 表头B |'));
  assert.ok(res.normalized.includes(`![示意图](${img.image.path})`));
  assert.ok(res.normalized.includes('页眉秘密'));
  assert.ok(res.normalized.endsWith('\n'));
  // Deterministic: same bytes + same clock => identical result.
  const again = extractDocx(bytes, { sourceId: 'S001', extractedAt: FIXED_TIME });
  assert.deepEqual(again, res);
});

test('TEST-FMT-02 docx: style basedOn and Title resolve heading levels; <w:del> and <w:instrText> skipped', () => {
  const body = [
    wP('继承标题', { style: 'MyHeading' }),
    wP('文档题目', { style: 'Title' }),
    `<w:p><w:r><w:instrText>HYPERLINK "x"</w:instrText><w:t>可见结果</w:t></w:r></w:p>`,
    `<w:p><w:r><w:t>A &amp; B &lt;C&gt; &#x4E2D;&#25991;</w:t></w:r></w:p>`,
    `<w:p><w:r><w:t><![CDATA[<raw & text>]]></w:t></w:r></w:p>`,
  ].join('');
  const bytes = buildDocx({
    body,
    styles: [
      { id: 'Heading2', name: 'heading 2' },
      { id: 'MyHeading', name: 'My Heading', basedOn: 'Heading2' },
      { id: 'Title', name: 'Title' },
    ],
  });
  const res = extractDocx(bytes, { extractedAt: FIXED_TIME });
  assert.equal(res.status, 'ok');
  const blocks = new Map(res.blocks.map((b) => [b.anchor, b]));
  assert.equal(blocks.get('para.1').kind, 'heading');
  assert.equal(blocks.get('para.1').level, 2);
  assert.equal(blocks.get('para.2').kind, 'heading');
  assert.equal(blocks.get('para.2').level, 1);
  assert.equal(blocks.get('para.3').text, '可见结果');
  assert.equal(blocks.get('para.4').text, 'A & B <C> 中文');
  assert.equal(blocks.get('para.5').text, '<raw & text>');
});

test('TEST-FMT-02 docx: DOCTYPE / external entity is rejected (partial + UNSUPPORTED_DTD, never expanded)', () => {
  const xxeDoc =
    '<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>' +
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>&xxe; 不应该展开</w:t></w:r></w:p></w:body></w:document>`;
  const bytes = buildDocx({ rawDocument: xxeDoc });
  const res = extractDocx(bytes, { sourceId: 'S001', extractedAt: FIXED_TIME });
  assert.equal(res.status, 'partial');
  assert.equal(res.issues[0].code, 'UNSUPPORTED_DTD');
  assert.deepEqual(res.blocks, []);
  assert.equal(res.normalized, null);
  assert.ok(!JSON.stringify(res).includes('root:'));
  assert.ok(!JSON.stringify(res).includes('不应该展开'));

  // DTD in a secondary part rejects only that part; main text stays, status partial.
  const bytes2 = buildDocx({
    body: wP('正文'),
    comments: `<!DOCTYPE x [<!ENTITY e "boom">]>${wP('批注')}`,
  });
  const res2 = extractDocx(bytes2, { extractedAt: FIXED_TIME });
  assert.equal(res2.status, 'partial');
  assert.equal(res2.blocks[0].text, '正文');
  assert.ok(res2.issues.some((i) => i.code === 'UNSUPPORTED_DTD'));
  assert.ok(!res2.blocks.some((b) => b.text.includes('批注')));
});

test('TEST-FMT-02 docx: corrupt / non-zip / missing document.xml / unsafe entry -> failed CORRUPT_ARCHIVE', () => {
  const good = fullDocx();
  for (const bad of [good.subarray(0, 20), Buffer.from('not a zip at all'), good.subarray(0, good.length - 5)]) {
    const res = extractDocx(bad, { extractedAt: FIXED_TIME });
    assert.equal(res.status, 'failed');
    assert.equal(res.issues[0].code, 'CORRUPT_ARCHIVE');
    assert.equal(res.normalized, null);
  }
  const notDocx = buildZip([{ name: 'hello.txt', data: 'hi' }]);
  const res = extractDocx(notDocx, { extractedAt: FIXED_TIME });
  assert.equal(res.status, 'failed');
  assert.equal(res.issues[0].code, 'CORRUPT_ARCHIVE');
  assert.match(res.issues[0].detail, /word\/document\.xml/);

  const unsafe = buildZip([
    { name: '../evil.txt', data: 'x' },
    { name: 'word/document.xml', data: '<w:document xmlns:w="x"><w:body><w:p><w:r><w:t>x</w:t></w:r></w:p></w:body></w:document>' },
  ]);
  const res2 = extractDocx(unsafe, { extractedAt: FIXED_TIME });
  assert.equal(res2.status, 'failed');
  assert.equal(res2.issues[0].code, 'CORRUPT_ARCHIVE');
  assert.equal(res2.extractor, 'builtin-docx');
});

test('TEST-FMT-02 docx: encrypted ZIP flag and OLE container -> failed ENCRYPTED', () => {
  const body = wP('encrypted');
  const zipEnc = buildZip([
    { name: 'word/document.xml', data: `<w:document xmlns:w="x"><w:body>${body}</w:body></w:document>`, encrypted: true },
  ]);
  const r1 = extractDocx(zipEnc, { extractedAt: FIXED_TIME });
  assert.equal(r1.status, 'failed');
  assert.equal(r1.issues[0].code, 'ENCRYPTED');

  const r2 = extractDocx(Buffer.concat([OLE_MAGIC, Buffer.alloc(64, 1)]), { extractedAt: FIXED_TIME });
  assert.equal(r2.status, 'failed');
  assert.equal(r2.issues[0].code, 'ENCRYPTED');
});

test('TEST-FMT-02 docx: unsupported constructs (chart / OLE / altChunk) -> partial + issue anchored at para', () => {
  const body = [
    `<w:p><w:r><w:drawing><wp:inline><wp:docPr id="1" name="Chart 1"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rIdChart"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r><w:r><w:t>图旁说明</w:t></w:r></w:p>`,
    `<w:p><w:r><w:object><o:OLEObject ProgID="Excel.Sheet"/></w:object></w:r><w:r><w:t>对象说明</w:t></w:r></w:p>`,
    `<w:altChunk r:id="rIdAlt"/>`,
    wP('尾段仍在'),
  ].join('');
  const res = extractDocx(buildDocx({ body }), { extractedAt: FIXED_TIME });
  assert.equal(res.status, 'partial');
  const unsupported = res.issues.filter((i) => i.code === 'UNSUPPORTED_CONSTRUCT');
  assert.ok(unsupported.length >= 3, JSON.stringify(res.issues));
  assert.ok(unsupported.some((i) => i.anchor === 'para.1' && /图表/.test(i.detail)));
  assert.ok(unsupported.some((i) => i.anchor === 'para.2' && /OLE/.test(i.detail)));
  assert.ok(unsupported.some((i) => /altChunk/.test(i.detail)));
  assert.ok(res.blocks.some((b) => b.anchor === 'para.1' && b.text === '图旁说明'));
  assert.ok(res.blocks.some((b) => b.anchor === 'para.2' && b.text === '对象说明'));
  assert.ok(res.blocks.some((b) => b.text === '尾段仍在'));
  // Page text is still citable even though the page is partial.
  assert.ok(res.normalized.includes('尾段仍在'));
});

test('TEST-FMT-02 docx: macros are never followed (vbaProject.bin ignored, no execution)', () => {
  const macroMarker = 'MACRO_SHOULD_NOT_APPEAR';
  const bytes = buildDocx({
    body: wP('正文安全'),
    extraEntries: [{ name: 'word/vbaProject.bin', data: `VBA ${macroMarker}` }],
  });
  const res = extractDocx(bytes, { extractedAt: FIXED_TIME });
  assert.equal(res.status, 'ok');
  assert.ok(!JSON.stringify(res.blocks).includes(macroMarker));
  assert.ok(!res.normalized.includes(macroMarker));
  assert.ok(!JSON.stringify(res.images).includes(macroMarker));
});

test('TEST-FMT-02 docx: zip bomb and size limits -> failed TOO_LARGE / ZIP_BOMB', () => {
  const huge = `<w:document xmlns:w="x"><w:body><w:p><w:r><w:t>${'A'.repeat(1_300_000)}</w:t></w:r></w:p></w:body></w:document>`;
  const bomb = buildDocx({ rawDocument: huge });
  assert.ok(bomb.length < 100_000, 'bomb fixture must be small on disk');
  const r1 = extractDocx(bomb, { extractedAt: FIXED_TIME });
  assert.equal(r1.status, 'failed');
  assert.equal(r1.issues[0].code, 'ZIP_BOMB');
  assert.match(r1.issues[0].detail, /ZIP 炸弹|压缩比/);

  const normal = fullDocx();
  const r2 = extractDocx(normal, { extractedAt: FIXED_TIME, limits: { maxFileBytes: 40 } });
  assert.equal(r2.status, 'failed');
  assert.equal(r2.issues[0].code, 'TOO_LARGE');

  const r3 = extractDocx(normal, { extractedAt: FIXED_TIME, limits: { maxTotalBytes: 100 } });
  assert.equal(r3.status, 'failed');
  assert.equal(r3.issues[0].code, 'TOO_LARGE');
});

test('TEST-FMT-02 docx: image rel missing / external / dedup of same media', () => {
  const imgBytes = tinyPng('dup');
  const body = [
    `<w:p>${wDrawing({ relId: 'rId1', descr: '第一张' })}${wDrawing({ relId: 'rId1', descr: '同一媒体重用', name: 'Picture 2' })}</w:p>`,
    `<w:p>${wDrawing({ relId: 'rId2', descr: '另一份相同字节' })}</w:p>`,
    `<w:p>${wDrawing({ relId: 'rIdExternal', descr: '外链图片' })}</w:p>`,
    `<w:p>${wDrawing({ relId: 'rIdMissing', descr: '缺失关系' })}</w:p>`,
  ].join('');
  const bytes = buildDocx({
    body,
    rels: [
      { id: 'rId1', target: 'media/image1.png' },
      { id: 'rId2', target: 'media/image2.png' },
      { id: 'rIdExternal', target: 'https://example.com/x.png', external: true },
    ],
    media: { 'image1.png': imgBytes, 'image2.png': imgBytes },
  });
  const res = extractDocx(bytes, { extractedAt: FIXED_TIME });
  assert.equal(res.status, 'partial');
  const imgBlocks = res.blocks.filter((b) => b.kind === 'image');
  // 3 media references resolve (rId1 twice + rId2); external and missing are issues.
  assert.deepEqual(imgBlocks.map((b) => b.anchor), ['img.1', 'img.2', 'img.3']);
  assert.equal(new Set(imgBlocks.map((b) => b.image.path)).size, 1);
  assert.equal(res.images.length, 1);
  assert.equal(res.images[0].sha256, sha256Hex(imgBytes));
  assert.ok(res.issues.some((i) => i.code === 'UNSUPPORTED_CONSTRUCT' && /外部图片/.test(i.detail)));
  assert.ok(res.issues.some((i) => i.code === 'MISSING_REL'));
});

test('TEST-FMT-02 docx: extractToRun writes assets + index with image anchors and hashes', async (t) => {
  const runDir = makeRunDir(t);
  const bytes = fullDocx();
  const source = { sourceId: 'S001', path: 'sources/lecture.docx', sha256: sha256Hex(bytes), bytes: bytes.length, kind: 'docx' };
  const out = await extractToRun({ runDir, source, bytes, extractedAt: FIXED_TIME, now: FIXED_TIME });
  assert.equal(out.registered, true);
  assert.equal(out.row.kind, 'docx');
  assert.equal(out.row.extractor, 'builtin-docx');
  assert.equal(out.row.blocks.count, 16);
  assert.deepEqual(out.row.blocks.anchors.kinds, ['heading', 'text', 'table', 'image']);
  assert.equal(out.row.images.length, 1);
  assert.equal(out.row.images[0].anchor, 'img.1');
  assert.equal(out.row.images[0].path, out.result.images[0].path);
  const written = await readFile(path.join(runDir, ...out.row.images[0].path.split('/')));
  assert.equal(sha256Hex(written), out.row.images[0].sha256);
  assert.equal(out.row.images[0].bytes, written.length);
  const meta = JSON.parse(await readFile(path.join(runDir, 'extraction', 'S001', 'meta.json'), 'utf8'));
  assert.equal(meta.stats.images, 1);
  assert.equal(meta.stats.blocks, 16);
  const idx = await readExtractionIndex(runDir);
  assert.equal(idx.rows.length, 1);
  assert.equal(idx.rows[0].metaSha256, out.row.metaSha256);
  const integrity = await verifyExtractionIntegrity({ runDir });
  assert.equal(integrity.ok, true, JSON.stringify(integrity.failures));
  assert.equal(integrity.scope.files, 4); // meta + blocks + normalized + 1 image
});
