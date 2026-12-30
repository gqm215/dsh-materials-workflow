// TEST-FMT-03: pptx extraction — slide order, hidden slides, title/body,
// notes, tables, image order + bbox + sha, duplicate media dedup;
// SmartArt/chart -> partial + issue; corrupt/encrypted -> failed; limits.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import {
  extractPptx,
  extractToRun,
  isValidAnchor,
  readExtractionIndex,
  sha256Hex,
  validateBlocks,
  verifyExtractionIntegrity,
} from '../../src/extract/index.js';
import {
  FIXED_TIME,
  buildPptx,
  buildZip,
  makeRunDir,
  pptxChartFrame,
  pptxOleFrame,
  pptxPic,
  pptxSlideXml,
  pptxSmartArtFrame,
  pptxTable,
  pptxTextShape,
  tinyPng,
} from './helpers/fmt-fixtures.mjs';

const OLE_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

function deck() {
  const same = tinyPng('same');
  return buildPptx({
    slides: [
      {
        body: [
          pptxTextShape('课程导论', { phType: 'title', name: 'Title 1' }),
          pptxTextShape('第一点\n第二点', { name: 'Body 1' }),
          pptxTable([
            ['概念', '定义'],
            ['熵', '不确定性'],
          ]),
          pptxPic({ relId: 'rIdImg1', descr: '图一', x: 95250, y: 190500, cx: 914400, cy: 457200 }),
          pptxPic({ relId: 'rIdImg2', descr: '图二', x: 0, y: 0, cx: 9525, cy: 9525 }),
        ],
        rels: [
          { id: 'rIdImg1', target: '../media/image1.png' },
          { id: 'rIdImg2', target: '../media/image2.png' },
        ],
        notes: '讲稿备注一',
      },
      {
        show: false,
        body: [pptxTextShape('隐藏页', { phType: 'title' }), pptxTextShape('隐藏正文')],
      },
      {
        body: [
          pptxTextShape('图表页', { phType: 'title' }),
          pptxTextShape('含图表说明'),
          pptxChartFrame(),
          pptxSmartArtFrame(),
        ],
      },
    ],
    media: { 'image1.png': same, 'image2.png': same },
  });
}

test('TEST-FMT-03 pptx: slide order, hidden, title/body, notes, table, images and dedup', () => {
  const bytes = deck();
  const res = extractPptx(bytes, { sourceId: 'S001', extractedAt: FIXED_TIME });
  assert.equal(res.status, 'partial', JSON.stringify(res.issues));
  assert.equal(res.extractor, 'builtin-pptx');
  assert.equal(res.kind, 'pptx');
  assert.ok(validateBlocks(res.blocks, { kind: 'pptx' }).ok);
  assert.equal(res.stats.slides, 3);
  assert.equal(res.stats.shapes, 11);

  assert.deepEqual(
    res.blocks.map((b) => [b.anchor, b.kind, b.text, b.attrs?.hidden === true]),
    [
      ['slide.1', 'heading', '课程导论', false],
      ['slide.1', 'text', '第一点\n第二点', false],
      ['slide.1.tbl.1', 'table', '| 概念 | 定义 |\n| --- | --- |\n| 熵 | 不确定性 |', false],
      ['slide.1.img.1', 'image', '图一', false],
      ['slide.1.img.2', 'image', '图二', false],
      ['slide.1.notes', 'notes', '讲稿备注一', false],
      ['slide.2', 'heading', '隐藏页', true],
      ['slide.2', 'text', '隐藏正文', true],
      ['slide.3', 'heading', '图表页', false],
      ['slide.3', 'text', '含图表说明', false],
    ],
  );
  for (const b of res.blocks) assert.ok(isValidAnchor('pptx', b.anchor), b.anchor);

  // Images: same bytes => one extracted file, two img anchors with bbox and alt.
  const img1 = res.blocks.find((b) => b.anchor === 'slide.1.img.1');
  const img2 = res.blocks.find((b) => b.anchor === 'slide.1.img.2');
  const sha = sha256Hex(tinyPng('same'));
  assert.equal(res.images.length, 1);
  assert.equal(res.images[0].sha256, sha);
  assert.equal(res.images[0].bytes, tinyPng('same').length);
  assert.equal(res.images[0].anchor, 'slide.1.img.1');
  assert.equal(img1.image.path, `extraction/S001/images/${sha.slice(0, 8)}.png`);
  assert.equal(img2.image.path, img1.image.path);
  assert.equal(img1.image.sha256, sha);
  assert.deepEqual(img1.image.bbox, { x: 95250, y: 190500, cx: 914400, cy: 457200 });
  assert.equal(img1.image.width, 96);
  assert.equal(img1.image.height, 48);
  assert.deepEqual(img2.image.bbox, { x: 0, y: 0, cx: 9525, cy: 9525 });
  assert.equal(img2.image.width, 1);
  assert.equal(img2.image.height, 1);

  // SmartArt + chart -> partial + UNSUPPORTED_CONSTRUCT anchored at slide.3, text kept.
  assert.equal(res.issues.length, 2);
  for (const issue of res.issues) {
    assert.equal(issue.code, 'UNSUPPORTED_CONSTRUCT');
    assert.equal(issue.anchor, 'slide.3');
  }
  assert.ok(res.issues.some((i) => /图表/.test(i.detail)));
  assert.ok(res.issues.some((i) => /SmartArt/.test(i.detail)));

  // slides.jsonl summary.
  assert.equal(res.slides.length, 3);
  assert.deepEqual(res.slides[0], {
    slideNo: 1,
    title: '课程导论',
    anchors: ['slide.1', 'slide.1.tbl.1', 'slide.1.img.1', 'slide.1.img.2', 'slide.1.notes'],
    notesAnchor: 'slide.1.notes',
    imageAnchors: ['slide.1.img.1', 'slide.1.img.2'],
    tableAnchors: ['slide.1.tbl.1'],
  });
  assert.deepEqual(res.slides[1], {
    slideNo: 2,
    title: '隐藏页',
    anchors: ['slide.2'],
    notesAnchor: null,
    imageAnchors: [],
    tableAnchors: [],
  });
  assert.equal(res.slides[2].title, '图表页');
  assert.deepEqual(res.slides[2].anchors, ['slide.3']);

  assert.ok(res.normalized.includes('## 幻灯片 1'));
  assert.ok(res.normalized.includes('### 课程导论'));
  assert.ok(res.normalized.includes('> 备注：讲稿备注一'));
  assert.ok(res.normalized.includes('![图一]('));
  assert.ok(res.normalized.endsWith('\n'));
  // Deterministic.
  assert.deepEqual(extractPptx(bytes, { sourceId: 'S001', extractedAt: FIXED_TIME }), res);
});

test('TEST-FMT-03 pptx: slide order follows presentation sldIdLst rels (not file numbering)', () => {
  const pres =
    `<?xml version="1.0"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId1"/></p:sldIdLst></p:presentation>`;
  const rels =
    `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slideA.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slideB.xml"/>` +
    `</Relationships>`;
  const zip = buildZip([
    { name: 'ppt/presentation.xml', data: pres },
    { name: 'ppt/_rels/presentation.xml.rels', data: rels },
    { name: 'ppt/slides/slideA.xml', data: pptxSlideXml(pptxTextShape('文件A-后引用', { phType: 'title' })) },
    { name: 'ppt/slides/slideB.xml', data: pptxSlideXml(pptxTextShape('文件B-先引用', { phType: 'title' })) },
  ]);
  const res = extractPptx(zip, { extractedAt: FIXED_TIME });
  assert.equal(res.status, 'ok');
  assert.deepEqual(
    res.blocks.map((b) => [b.anchor, b.text]),
    [
      ['slide.1', '文件B-先引用'],
      ['slide.2', '文件A-后引用'],
    ],
  );
  assert.deepEqual(res.slides.map((s) => s.title), ['文件B-先引用', '文件A-后引用']);
});

test('TEST-FMT-03 pptx: corrupt / encrypted / missing parts -> failed', () => {
  const good = deck();
  const r1 = extractPptx(good.subarray(0, good.length - 10), { extractedAt: FIXED_TIME });
  assert.equal(r1.status, 'failed');
  assert.equal(r1.issues[0].code, 'CORRUPT_ARCHIVE');

  const noPres = buildZip([{ name: 'ppt/slides/slide1.xml', data: '<p:sld/>' }]);
  const r2 = extractPptx(noPres, { extractedAt: FIXED_TIME });
  assert.equal(r2.status, 'failed');
  assert.equal(r2.issues[0].code, 'CORRUPT_ARCHIVE');

  const pres =
    `<?xml version="1.0"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`;
  const rels =
    `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>`;
  const missingSlide = buildZip([
    { name: 'ppt/presentation.xml', data: pres },
    { name: 'ppt/_rels/presentation.xml.rels', data: rels },
  ]);
  const r3 = extractPptx(missingSlide, { extractedAt: FIXED_TIME });
  assert.equal(r3.status, 'failed');
  assert.equal(r3.issues[0].code, 'CORRUPT_ARCHIVE');

  const enc = buildZip([
    { name: 'ppt/presentation.xml', data: pres, encrypted: true },
    { name: 'ppt/_rels/presentation.xml.rels', data: rels },
  ]);
  const r4 = extractPptx(enc, { extractedAt: FIXED_TIME });
  assert.equal(r4.status, 'failed');
  assert.equal(r4.issues[0].code, 'ENCRYPTED');

  const r5 = extractPptx(Buffer.concat([OLE_MAGIC, Buffer.alloc(64, 2)]), { extractedAt: FIXED_TIME });
  assert.equal(r5.status, 'failed');
  assert.equal(r5.issues[0].code, 'ENCRYPTED');

  // No slides at all -> failed EMPTY_SOURCE.
  const emptyPres = buildZip([
    {
      name: 'ppt/presentation.xml',
      data: `<?xml version="1.0"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldIdLst/></p:presentation>`,
    },
    { name: 'ppt/_rels/presentation.xml.rels', data: `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>` },
  ]);
  const r6 = extractPptx(emptyPres, { extractedAt: FIXED_TIME });
  assert.equal(r6.status, 'failed');
  assert.equal(r6.issues[0].code, 'EMPTY_SOURCE');
});

test('TEST-FMT-03 pptx: slide/shape limits -> failed TOO_LARGE', () => {
  const bytes = deck();
  const r1 = extractPptx(bytes, { extractedAt: FIXED_TIME, limits: { maxSlides: 2 } });
  assert.equal(r1.status, 'failed');
  assert.equal(r1.issues[0].code, 'TOO_LARGE');
  assert.match(r1.issues[0].detail, /幻灯片数/);
  const r2 = extractPptx(bytes, { extractedAt: FIXED_TIME, limits: { maxShapes: 3 } });
  assert.equal(r2.status, 'failed');
  assert.equal(r2.issues[0].code, 'TOO_LARGE');
  assert.match(r2.issues[0].detail, /形状数/);
  const r3 = extractPptx(bytes, { extractedAt: FIXED_TIME, limits: { maxFileBytes: 10 } });
  assert.equal(r3.status, 'failed');
  assert.equal(r3.issues[0].code, 'TOO_LARGE');
});

test('TEST-FMT-03 pptx: missing media / external image -> partial; DTD slide rejected as partial', () => {
  const bytes = buildPptx({
    slides: [
      {
        body: [
          pptxTextShape('缺图页', { phType: 'title' }),
          pptxPic({ relId: 'rIdMissing', descr: '缺失' }),
          pptxPic({ relId: 'rIdExt', descr: '外链' }),
          pptxPic({ relId: 'rIdOk', descr: '正常图' }),
        ],
        rels: [
          { id: 'rIdMissing', target: '../media/nope.png' },
          { id: 'rIdExt', target: 'https://example.com/a.png', external: true },
          { id: 'rIdOk', target: '../media/ok.png' },
        ],
      },
      {
        xml:
          '<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY x "boom">]>' +
          `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree>${pptxTextShape('不应解析')}</p:spTree></p:cSld></p:sld>`,
      },
      { body: [pptxTextShape('正常页', { phType: 'title' })] },
    ],
    media: { 'ok.png': tinyPng('ok') },
  });
  const res = extractPptx(bytes, { extractedAt: FIXED_TIME });
  assert.equal(res.status, 'partial');
  assert.deepEqual(res.issues.map((i) => i.code).sort(), ['MISSING_MEDIA', 'UNSUPPORTED_CONSTRUCT', 'UNSUPPORTED_DTD']);
  const imgs = res.blocks.filter((b) => b.kind === 'image');
  assert.equal(imgs.length, 1);
  assert.equal(imgs[0].anchor, 'slide.1.img.3');
  assert.ok(!res.blocks.some((b) => b.text === '不应解析'));
  assert.equal(res.issues.find((i) => i.code === 'UNSUPPORTED_DTD').anchor, 'slide.2');
  assert.ok(res.blocks.some((b) => b.anchor === 'slide.3' && b.text === '正常页'));
  // slides.jsonl still lists every slide (including the rejected one, with no anchors).
  assert.equal(res.slides.length, 3);
  assert.deepEqual(res.slides[1].anchors, []);
});

test('TEST-FMT-03 pptx: OLE object -> partial + issue; image used on two slides deduped to one file', async (t) => {
  const same = tinyPng('shared');
  const bytes = buildPptx({
    slides: [
      {
        body: [pptxTextShape('第一页', { phType: 'title' }), pptxPic({ relId: 'rId1', descr: '共享图' })],
        rels: [{ id: 'rId1', target: '../media/shared.png' }],
      },
      {
        body: [pptxTextShape('第二页', { phType: 'title' }), pptxPic({ relId: 'rId1', descr: '共享图2' })],
        rels: [{ id: 'rId1', target: '../media/shared.png' }],
      },
      {
        body: [pptxTextShape('OLE 页', { phType: 'title' }), pptxTextShape('OLE 旁文本'), pptxOleFrame()],
      },
    ],
    media: { 'shared.png': same },
  });
  const res = extractPptx(bytes, { extractedAt: FIXED_TIME });
  assert.equal(res.status, 'partial');
  assert.ok(res.issues.some((i) => i.code === 'UNSUPPORTED_CONSTRUCT' && i.anchor === 'slide.3' && /OLE/.test(i.detail)));
  const imgBlocks = res.blocks.filter((b) => b.kind === 'image');
  assert.deepEqual(imgBlocks.map((b) => b.anchor), ['slide.1.img.1', 'slide.2.img.1']);
  assert.equal(imgBlocks[0].image.path, imgBlocks[1].image.path);
  assert.equal(res.images.length, 1);

  // Run writer: slides.jsonl, blocks, normalized, meta, image; index hashes.
  const runDir = makeRunDir(t);
  const out = await extractToRun({
    runDir,
    source: { sourceId: 'S001', path: 'sources/deck.pptx', sha256: sha256Hex(bytes), bytes: bytes.length, kind: 'pptx' },
    bytes,
    extractedAt: FIXED_TIME,
    now: FIXED_TIME,
  });
  assert.equal(out.registered, true);
  assert.equal(out.row.kind, 'pptx');
  assert.equal(out.row.extractor, 'builtin-pptx');
  assert.equal(out.row.slidesSha256, sha256Hex(await readFile(path.join(runDir, 'extraction', 'S001', 'slides.jsonl'))));
  assert.equal(out.row.images.length, 1);
  assert.equal(out.row.blocks.anchors.kinds.includes('image'), true);
  assert.equal(out.row.blocks.anchors.kinds.includes('notes'), false);
  const files = (await readdir(path.join(runDir, 'extraction', 'S001'))).sort();
  assert.deepEqual(files, ['blocks.jsonl', 'images', 'meta.json', 'normalized.md', 'slides.jsonl']);
  const idx = await readExtractionIndex(runDir);
  assert.equal(idx.rows.length, 1);
  const integrity = await verifyExtractionIntegrity({ runDir });
  assert.equal(integrity.ok, true, JSON.stringify(integrity.failures));
  assert.equal(integrity.scope.files, 5); // meta + blocks + normalized + slides + 1 image
});

test('TEST-FMT-03 pptx: notes-only slide and empty text shapes do not produce empty blocks', () => {
  const bytes = buildPptx({
    slides: [
      {
        body: [pptxTextShape('有标题', { phType: 'title' })],
        notes: '只有备注',
      },
      { body: [pptxTextShape('   ', { name: 'Blank' })] },
    ],
  });
  const res = extractPptx(bytes, { extractedAt: FIXED_TIME });
  // Slide 2 has no text and no issues; overall status stays ok because slide 1 has content.
  assert.equal(res.status, 'ok');
  assert.deepEqual(
    res.blocks.map((b) => [b.anchor, b.kind, b.text]),
    [
      ['slide.1', 'heading', '有标题'],
      ['slide.1.notes', 'notes', '只有备注'],
    ],
  );
  assert.equal(res.slides[1].anchors.length, 0);
  // A completely empty deck is failed EMPTY_SOURCE rather than a silent ok.
  const empty = buildPptx({ slides: [{ body: [pptxTextShape('   ')] }] });
  const r2 = extractPptx(empty, { extractedAt: FIXED_TIME });
  assert.equal(r2.status, 'failed');
  assert.equal(r2.issues[0].code, 'EMPTY_SOURCE');
});
