// TEST-FMT-04: skill extraction contract — agent-written meta/blocks
// (pdf p.N, html block.N, ocr img.N/p.N), registration/index hashes, missing
// blocks / illegal anchors / unregistered -> failure, failed/low_quality ->
// unit + gap, model-converted unsupported source, tamper detection.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSkillExtractionRow,
  checkExtractionComplete,
  extractToRun,
  isValidAnchor,
  normalizeQuote,
  quoteMatches,
  readExtractionIndex,
  registerSkillExtraction,
  sha256Hex,
  validateBlocks,
  verifyExtractionIntegrity,
} from '../../src/extract/index.js';
import { FIXED_NOW, FIXED_TIME, makeRunDir, writeAt } from './helpers/fmt-fixtures.mjs';

function metaFor(over = {}) {
  return {
    schemaVersion: 2,
    kind: 'materials-workflow/extraction-meta',
    sourceId: 'S002',
    extractor: 'skill:pdf',
    tool: { name: 'pdf-skill', version: 'unknown', command: 'pdf extract --pages all' },
    status: 'ok',
    issues: [],
    stats: { blocks: 2, images: 0 },
    extractedAt: FIXED_TIME,
    ...over,
  };
}

function writeSkill(runDir, sourceId, { meta, blocks, normalized = true, images = {} }) {
  writeAt(runDir, `extraction/${sourceId}/meta.json`, `${JSON.stringify(meta, null, 2)}\n`);
  if (blocks !== undefined) {
    writeAt(runDir, `extraction/${sourceId}/blocks.jsonl`, `${blocks.map((b) => JSON.stringify(b)).join('\n')}\n`);
  }
  if (normalized) writeAt(runDir, `extraction/${sourceId}/normalized.md`, '# 提取正文\n');
  for (const [name, data] of Object.entries(images)) writeAt(runDir, `extraction/${sourceId}/images/${name}`, data);
}

const PDF_BLOCKS = [
  { anchor: 'p.1', kind: 'text', text: '第一页正文' },
  { anchor: 'p.2', kind: 'heading', level: 1, text: '第二页标题' },
];

const PDF_SOURCE = { sourceId: 'S002', path: 'sources/paper.pdf', sha256: 'b'.repeat(64), bytes: 2048, kind: 'pdf' };

test('TEST-FMT-04 skill extraction: pdf p.N meta/blocks registered with hashes; integrity OK', async (t) => {
  const runDir = makeRunDir(t);
  writeSkill(runDir, 'S002', { meta: metaFor(), blocks: PDF_BLOCKS });
  const res = await registerSkillExtraction({ runDir, source: PDF_SOURCE, now: FIXED_NOW });
  assert.equal(res.ok, true, JSON.stringify(res.failures));
  const row = res.row;
  assert.equal(row.sourceId, 'S002');
  assert.equal(row.kind, 'pdf');
  assert.equal(row.extractor, 'skill:pdf');
  assert.equal(row.status, 'ok');
  assert.equal(row.registeredBy, 'stage:extract');
  assert.equal(row.registeredAt, FIXED_NOW);
  assert.equal(row.sha256, PDF_SOURCE.sha256);
  assert.equal(row.bytes, 2048);
  assert.equal(row.path, 'sources/paper.pdf');
  assert.deepEqual(row.tool, { name: 'pdf-skill', version: 'unknown', command: 'pdf extract --pages all' });
  assert.equal(row.blocks.path, 'extraction/S002/blocks.jsonl');
  assert.equal(row.blocks.count, 2);
  assert.deepEqual(row.blocks.anchors.kinds, ['text', 'heading']);
  assert.equal(row.blocks.sha256, sha256Hex(`${PDF_BLOCKS.map((b) => JSON.stringify(b)).join('\n')}\n`));
  assert.equal(row.metaSha256, sha256Hex(`${JSON.stringify(metaFor(), null, 2)}\n`));
  assert.equal(row.normalized.path, 'extraction/S002/normalized.md');
  assert.ok(row.normalized.sha256);
  assert.deepEqual(row.images, []);
  const idx = await readExtractionIndex(runDir);
  assert.equal(idx.rows.length, 1);
  assert.deepEqual(idx.rows[0], row);
  const integrity = await verifyExtractionIntegrity({ runDir });
  assert.equal(integrity.ok, true, JSON.stringify(integrity.failures));
  assert.equal(integrity.scope.files, 3);
});

test('TEST-FMT-04 skill extraction: anchor syntax per kind (pdf p.N, html block.N, ocr img.N/p.N)', () => {
  for (const a of ['p.1', 'p.42']) assert.equal(isValidAnchor('pdf', a), true, a);
  for (const a of ['block.1', 'block.12']) assert.equal(isValidAnchor('html', a), true, a);
  for (const a of ['img.1', 'p.3']) assert.equal(isValidAnchor('image', a), true, a);
  for (const a of ['L1-L2', 'para.1', 'slide.1', 'block.1', 'p.0', 'p.x', 'p.1.2']) {
    assert.equal(isValidAnchor('pdf', a), false, `pdf should reject ${a}`);
  }
  for (const a of ['p.1', 'L1-L1', 'para.1']) assert.equal(isValidAnchor('html', a), false, `html should reject ${a}`);
  for (const a of ['block.1', 'L1-L2']) assert.equal(isValidAnchor('image', a), false, `image should reject ${a}`);
  // md/txt line ranges: start <= end and 1-based.
  for (const a of ['L1-L1', 'L10-L20']) assert.equal(isValidAnchor('md', a), true, a);
  for (const a of ['L2-L1', 'L0-L1', 'p.1', 'L1', 'L1-L2-L3']) assert.equal(isValidAnchor('md', a), false, a);
  // docx and pptx anchors.
  for (const a of ['para.1', 'tbl.2', 'img.3']) assert.equal(isValidAnchor('docx', a), true, a);
  for (const a of ['slide.1', 'slide.12.notes', 'slide.3.tbl.1', 'slide.3.img.2']) assert.equal(isValidAnchor('pptx', a), true, a);
  for (const a of ['slide.0', 'slide.1.foo', 'slide.1.tbl.0', 'para.1']) assert.equal(isValidAnchor('pptx', a), false, a);
});

test('TEST-FMT-04 skill extraction: illegal anchor, missing blocks, bad meta, wrong extractor all rejected', async (t) => {
  // Illegal anchor for pdf (line-range anchor used).
  let runDir = makeRunDir(t);
  writeSkill(runDir, 'S002', { meta: metaFor(), blocks: [{ anchor: 'L1-L2', kind: 'text', text: '错误锚点' }] });
  let res = await registerSkillExtraction({ runDir, source: PDF_SOURCE, now: FIXED_NOW });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => /anchor/.test(f.detail) && /L1-L2/.test(f.detail)), JSON.stringify(res.failures));
  assert.equal((await readExtractionIndex(runDir)).rows.length, 0, 'invalid extraction must not be registered');

  // Missing blocks with status ok.
  runDir = makeRunDir(t);
  writeSkill(runDir, 'S002', { meta: metaFor(), blocks: undefined, normalized: false });
  res = await registerSkillExtraction({ runDir, source: PDF_SOURCE, now: FIXED_NOW });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => /blocks\.jsonl/.test(f.detail)), JSON.stringify(res.failures));

  // Empty blocks for ok status.
  runDir = makeRunDir(t);
  writeSkill(runDir, 'S002', { meta: metaFor({ stats: { blocks: 0, images: 0 } }), blocks: [] });
  res = await registerSkillExtraction({ runDir, source: PDF_SOURCE, now: FIXED_NOW });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => /至少需要 1 个块/.test(f.detail)));

  // Missing meta.json.
  runDir = makeRunDir(t);
  writeAt(runDir, 'extraction/S002/blocks.jsonl', `${JSON.stringify(PDF_BLOCKS[0])}\n`);
  res = await registerSkillExtraction({ runDir, source: PDF_SOURCE, now: FIXED_NOW });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => /meta\.json/.test(f.detail)));

  // Skill source declaring a builtin extractor.
  runDir = makeRunDir(t);
  writeSkill(runDir, 'S002', { meta: metaFor({ extractor: 'builtin-docx' }), blocks: PDF_BLOCKS });
  res = await buildSkillExtractionRow({ runDir, source: PDF_SOURCE, now: FIXED_NOW });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => /不得声明内置 extractor/.test(f.detail)), JSON.stringify(res.failures));

  // Unknown/missing tool name, wrong kind, bad status, missing issues for non-ok.
  runDir = makeRunDir(t);
  writeSkill(runDir, 'S002', { meta: metaFor({ tool: { version: '1' } }), blocks: PDF_BLOCKS });
  res = await buildSkillExtractionRow({ runDir, source: PDF_SOURCE });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => /tool\.name/.test(f.detail)));

  runDir = makeRunDir(t);
  writeSkill(runDir, 'S002', { meta: metaFor({ status: 'low_quality', issues: [] }), blocks: PDF_BLOCKS });
  res = await buildSkillExtractionRow({ runDir, source: PDF_SOURCE });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => /issues/.test(f.detail)));

  // meta.sourceId mismatch.
  runDir = makeRunDir(t);
  writeSkill(runDir, 'S002', { meta: metaFor({ sourceId: 'S999' }), blocks: PDF_BLOCKS });
  res = await buildSkillExtractionRow({ runDir, source: PDF_SOURCE });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => /sourceId/.test(f.detail)));
});

test('TEST-FMT-04 skill extraction: failed status may omit blocks but requires issues; low_quality/doubtful keep blocks', async (t) => {
  const runDir = makeRunDir(t);
  // failed + issue + no blocks is a valid registration, but does not count as processed.
  writeSkill(runDir, 'S002', {
    meta: metaFor({ status: 'failed', issues: [{ code: 'OCR_FAILED', detail: '缺少 chi_sim 语言包' }], stats: { blocks: 0, images: 0 } }),
    blocks: undefined,
    normalized: false,
  });
  const res = await registerSkillExtraction({ runDir, source: PDF_SOURCE, now: FIXED_NOW });
  assert.equal(res.ok, true, JSON.stringify(res.failures));
  assert.equal(res.row.status, 'failed');
  assert.equal(res.row.blocks, null);
  assert.equal(res.row.normalized, null);
  assert.equal(res.row.extractor, 'skill:pdf');
  const integrity = await verifyExtractionIntegrity({ runDir });
  assert.equal(integrity.ok, true, JSON.stringify(integrity.failures));
  assert.equal(integrity.scope.files, 1); // meta only

  // failed without issues is rejected.
  const runDir2 = makeRunDir(t);
  writeSkill(runDir2, 'S002', { meta: metaFor({ status: 'failed', issues: [], stats: { blocks: 0, images: 0 } }), blocks: undefined, normalized: false });
  const bad = await buildSkillExtractionRow({ runDir: runDir2, source: PDF_SOURCE });
  assert.equal(bad.ok, false);
  assert.ok(bad.failures.some((f) => /status=failed/.test(f.detail)));

  // low_quality with issues + blocks is allowed by the contract; ownership rules
  // (unit failed/uncertain + gap) are enforced by extraction-complete.
  const runDir3 = makeRunDir(t);
  writeSkill(runDir3, 'S002', {
    meta: metaFor({ status: 'low_quality', issues: [{ code: 'LOW_OCR_CONFIDENCE', detail: 'OCR 置信度低' }] }),
    blocks: PDF_BLOCKS,
  });
  const lq = await buildSkillExtractionRow({ runDir: runDir3, source: PDF_SOURCE });
  assert.equal(lq.ok, true, JSON.stringify(lq.failures));
  assert.equal(lq.row.status, 'low_quality');
});

test('TEST-FMT-04 skill extraction: html block.N and OCR img.N/p.N shapes + image hash binding', async (t) => {
  const htmlRun = makeRunDir(t);
  writeSkill(htmlRun, 'S002', {
    meta: metaFor({ extractor: 'skill:html', tool: { name: 'defuddle', version: '1.2.0' }, stats: { blocks: 2, images: 0 } }),
    blocks: [
      { anchor: 'block.1', kind: 'heading', level: 1, text: '网页标题' },
      { anchor: 'block.2', kind: 'text', text: '网页正文' },
    ],
  });
  const htmlRes = await registerSkillExtraction({
    runDir: htmlRun,
    source: { sourceId: 'S002', path: 'sources/page.html', sha256: 'c'.repeat(64), bytes: 500, kind: 'html' },
    now: FIXED_NOW,
  });
  assert.equal(htmlRes.ok, true, JSON.stringify(htmlRes.failures));
  assert.equal(htmlRes.row.extractor, 'skill:html');
  assert.equal(htmlRes.row.blocks.count, 2);

  // OCR image source with an embedded image block whose file must exist + sha match.
  const ocrRun = makeRunDir(t);
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  writeSkill(ocrRun, 'S002', {
    meta: metaFor({
      extractor: 'skill:ocr',
      tool: { name: 'tesseract', version: '5.3.0', command: 'tesseract page.png out -l chi_sim+eng' },
      stats: { blocks: 2, images: 1 },
    }),
    blocks: [
      { anchor: 'img.1', kind: 'text', text: 'OCR 第一页文本' },
      { anchor: 'img.1', kind: 'image', text: '原始页图', image: { path: 'images/page.png', sha256: sha256Hex(png) } },
    ],
    images: { 'page.png': png },
  });
  const ocrRes = await registerSkillExtraction({
    runDir: ocrRun,
    source: { sourceId: 'S002', path: 'sources/page.png', sha256: 'd'.repeat(64), bytes: png.length, kind: 'image' },
    now: FIXED_NOW,
  });
  assert.equal(ocrRes.ok, true, JSON.stringify(ocrRes.failures));
  assert.equal(ocrRes.row.extractor, 'skill:ocr');
  assert.equal(ocrRes.row.images.length, 1);
  assert.equal(ocrRes.row.images[0].path, 'extraction/S002/images/page.png');
  assert.equal(ocrRes.row.images[0].sha256, sha256Hex(png));
  assert.equal(ocrRes.row.images[0].bytes, png.length);
  assert.equal(ocrRes.row.images[0].anchor, 'img.1');
  const integrity = await verifyExtractionIntegrity({ runDir: ocrRun });
  assert.equal(integrity.ok, true, JSON.stringify(integrity.failures));

  // Wrong image sha in block -> rejected.
  writeAt(ocrRun, 'extraction/S002/blocks.jsonl', `${JSON.stringify({ anchor: 'img.1', kind: 'image', text: '', image: { path: 'images/page.png', sha256: '0'.repeat(64) } })}\n`);
  const badImage = await buildSkillExtractionRow({
    runDir: ocrRun,
    source: { sourceId: 'S002', path: 'sources/page.png', sha256: 'd'.repeat(64), bytes: png.length, kind: 'image' },
  });
  assert.equal(badImage.ok, false);
  assert.ok(badImage.failures.some((f) => /image\.sha256/.test(f.detail)));
});

test('TEST-FMT-04 model-converted unsupported source: convertedFrom evidence recorded and registered', async (t) => {
  const runDir = makeRunDir(t);
  const meta = metaFor({
    sourceId: 'S003',
    extractor: 'model-converted',
    tool: { name: 'model-conversion', version: 'unknown', command: 'markitdown sources/old.xlsx > extraction/S003/normalized.md' },
    status: 'ok',
    stats: { blocks: 1, images: 0 },
    convertedFrom: { source: 'sources/old.xlsx', tool: 'markitdown', command: 'markitdown sources/old.xlsx' },
  });
  writeSkill(runDir, 'S003', {
    meta,
    blocks: [{ anchor: 'L1-L2', kind: 'text', text: '转换后的文本' }],
    normalized: true,
  });
  const source = { sourceId: 'S003', path: 'sources/old.xlsx', sha256: 'e'.repeat(64), bytes: 999, kind: 'unsupported' };
  const res = await registerSkillExtraction({ runDir, source, now: FIXED_NOW });
  assert.equal(res.ok, true, JSON.stringify(res.failures));
  assert.equal(res.row.kind, 'unsupported');
  assert.equal(res.row.extractor, 'model-converted');
  assert.deepEqual(res.row.convertedFrom, meta.convertedFrom);
  assert.equal(res.row.sha256, source.sha256, 'original source hash is preserved');
  assert.equal(res.row.blocks.count, 1);

  // unsupported source cannot be registered as builtin or plain skill.
  const runDir2 = makeRunDir(t);
  writeSkill(runDir2, 'S003', { meta: metaFor({ sourceId: 'S003', extractor: 'skill:pdf', convertedFrom: undefined }), blocks: [{ anchor: 'p.1', kind: 'text', text: 'x' }] });
  const res2 = await buildSkillExtractionRow({ runDir: runDir2, source });
  assert.equal(res2.ok, false);
  assert.ok(res2.failures.some((f) => /model-converted/.test(f.detail)), JSON.stringify(res2.failures));

  // model-converted without convertedFrom is rejected.
  const runDir3 = makeRunDir(t);
  writeSkill(runDir3, 'S003', { meta: metaFor({ sourceId: 'S003', extractor: 'model-converted', convertedFrom: undefined }), blocks: [{ anchor: 'L1-L1', kind: 'text', text: '转换' }] });
  const res3 = await buildSkillExtractionRow({ runDir: runDir3, source });
  assert.equal(res3.ok, false);
  assert.ok(res3.failures.some((f) => /convertedFrom/.test(f.detail)));
});

test('TEST-FMT-04 tampering with meta/blocks/images after registration is caught by extraction-integrity', async (t) => {
  const runDir = makeRunDir(t);
  writeSkill(runDir, 'S002', { meta: metaFor(), blocks: PDF_BLOCKS });
  const res = await registerSkillExtraction({ runDir, source: PDF_SOURCE, now: FIXED_NOW });
  assert.equal(res.ok, true);
  assert.equal((await verifyExtractionIntegrity({ runDir })).ok, true);

  // Tamper blocks.
  writeAt(runDir, 'extraction/S002/blocks.jsonl', `${JSON.stringify({ anchor: 'p.1', kind: 'text', text: '被篡改' })}\n`);
  let integrity = await verifyExtractionIntegrity({ runDir });
  assert.equal(integrity.ok, false);
  assert.ok(integrity.mismatches.some((m) => m.kind === 'blocks' && m.reason === 'sha256-mismatch'));

  // Restore, tamper meta.
  writeSkill(runDir, 'S002', { meta: metaFor(), blocks: PDF_BLOCKS });
  writeAt(runDir, 'extraction/S002/meta.json', `${JSON.stringify(metaFor({ status: 'partial', issues: [{ code: 'X', detail: 'x' }] }), null, 2)}\n`);
  integrity = await verifyExtractionIntegrity({ runDir });
  assert.equal(integrity.ok, false);
  assert.ok(integrity.mismatches.some((m) => m.kind === 'meta' && m.reason === 'sha256-mismatch'));

  // Empty index -> failure (never vacuous pass).
  const emptyRun = makeRunDir(t);
  const emptyIntegrity = await verifyExtractionIntegrity({ runDir: emptyRun });
  assert.equal(emptyIntegrity.ok, false);
  assert.ok(emptyIntegrity.failures.length > 0);
});

test('TEST-FMT-04 extraction-complete: every manifest source must be registered; failed/low_quality need units + gaps', async (t) => {
  const runDir = makeRunDir(t);
  // S001: builtin md registered.
  const mdBytes = Buffer.from('# 讲义\n\n正文。\n', 'utf8');
  const s1 = { sourceId: 'S001', path: 'sources/a.md', sha256: sha256Hex(mdBytes), bytes: mdBytes.length, kind: 'md' };
  await extractToRun({ runDir, source: s1, bytes: mdBytes, extractedAt: FIXED_TIME, now: FIXED_TIME });
  // S002: skill pdf registered.
  writeSkill(runDir, 'S002', { meta: metaFor(), blocks: PDF_BLOCKS });
  await registerSkillExtraction({ runDir, source: PDF_SOURCE, now: FIXED_NOW });
  // S004: image OCR failed (no blocks, issue).
  writeSkill(runDir, 'S004', {
    meta: metaFor({ sourceId: 'S004', extractor: 'skill:ocr', tool: { name: 'tesseract', version: 'unknown' }, status: 'failed', issues: [{ code: 'OCR_LANG_MISSING', detail: '缺少 chi_sim' }], stats: { blocks: 0, images: 0 } }),
    blocks: undefined,
    normalized: false,
  });
  const s4 = { sourceId: 'S004', path: 'sources/scan.png', sha256: '4'.repeat(64), bytes: 300, kind: 'image' };
  const reg4 = await registerSkillExtraction({ runDir, source: s4, now: FIXED_NOW });
  assert.equal(reg4.ok, true, JSON.stringify(reg4.failures));

  const manifest = [s1, PDF_SOURCE, s4];
  // Without unit/gap context: structural checks pass.
  let complete = await checkExtractionComplete({ runDir, manifest });
  assert.equal(complete.ok, true, JSON.stringify(complete.failures));
  assert.deepEqual(complete.scope, { sources: 3, ok: 2, partial: 0, lowQuality: 0, doubtful: 0, failed: 1, missing: 0 });

  // Failed source without failed/uncertain unit -> failure.
  complete = await checkExtractionComplete({
    runDir,
    manifest,
    units: [{ unitId: 'U1', sourceId: 'S004', status: 'used' }],
    gaps: [{ gapId: 'G1', sourceId: 'S004' }],
  });
  assert.equal(complete.ok, false);
  assert.ok(complete.failures.some((f) => /failed\/uncertain 单元/.test(f.detail)), JSON.stringify(complete.failures));

  // Failed source with failed unit but no gap -> failure.
  complete = await checkExtractionComplete({
    runDir,
    manifest,
    units: [{ unitId: 'U1', sourceId: 'S004', status: 'failed' }],
    gaps: [],
  });
  assert.equal(complete.ok, false);
  assert.ok(complete.failures.some((f) => /缺少关联缺口/.test(f.detail)));

  // Failed source mapped to uncertain unit + gap -> pass.
  complete = await checkExtractionComplete({
    runDir,
    manifest,
    units: [{ unitId: 'U1', sourceId: 'S004', status: 'uncertain' }],
    gaps: [{ gapId: 'G1', unitId: 'U1', severity: 'major' }],
  });
  assert.equal(complete.ok, true, JSON.stringify(complete.failures));

  // Missing registration for a manifest source -> missing + failure.
  const completeMissing = await checkExtractionComplete({
    runDir,
    manifest: [...manifest, { id: 'S009', path: 'sources/new.txt', sha256: '9'.repeat(64), bytes: 12, kind: 'txt' }],
  });
  assert.equal(completeMissing.ok, false);
  assert.equal(completeMissing.scope.missing, 1);
  assert.ok(completeMissing.failures.some((f) => f.sourceId === 'S009' && /未登记提取/.test(f.detail)));

  // Manifest sha changed -> registration hash mismatch.
  const completeTampered = await checkExtractionComplete({
    runDir,
    manifest: [s1, { ...PDF_SOURCE, sha256: 'f'.repeat(64) }, s4],
  });
  assert.equal(completeTampered.ok, false);
  assert.ok(completeTampered.failures.some((f) => f.sourceId === 'S002' && /sha256 与 manifest 不一致/.test(f.detail)));
});

test('TEST-FMT-04 extraction-complete: low_quality/doubtful counted separately; builtin tamper fails hash binding', async (t) => {
  const runDir = makeRunDir(t);
  // low_quality skill source.
  writeSkill(runDir, 'S002', {
    meta: metaFor({ status: 'low_quality', issues: [{ code: 'LOW_QUALITY', detail: '文本过短' }] }),
    blocks: PDF_BLOCKS,
  });
  await registerSkillExtraction({ runDir, source: PDF_SOURCE, now: FIXED_NOW });
  // builtin md source.
  const mdBytes = Buffer.from('正文内容\n', 'utf8');
  const s1 = { sourceId: 'S001', path: 'sources/a.md', sha256: sha256Hex(mdBytes), bytes: mdBytes.length, kind: 'md' };
  await extractToRun({ runDir, source: s1, bytes: mdBytes, extractedAt: FIXED_TIME, now: FIXED_TIME });

  let res = await checkExtractionComplete({
    runDir,
    manifest: [s1, PDF_SOURCE],
    units: [{ unitId: 'U1', sourceId: 'S002', status: 'failed' }],
    gaps: [{ gapId: 'G1', sourceId: 'S002' }],
  });
  assert.equal(res.ok, true, JSON.stringify(res.failures));
  assert.equal(res.scope.lowQuality, 1);
  assert.equal(res.scope.ok, 1);

  // builtin source registered by a non-builtin extractor -> failure.
  const idx = await readExtractionIndex(runDir);
  const badRow = idx.rows.map((r) => (r.sourceId === 'S001' ? { ...r, extractor: 'skill:pdf' } : r));
  res = await checkExtractionComplete({ runDir, manifest: [s1, PDF_SOURCE], indexRows: badRow, units: [{ unitId: 'U1', sourceId: 'S002', status: 'failed' }], gaps: [{ gapId: 'G1', sourceId: 'S002' }] });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => /必须由 builtin-text 提取/.test(f.detail)));

  // Tamper registered builtin blocks -> hash mismatch.
  writeAt(runDir, 'extraction/S001/blocks.jsonl', `${JSON.stringify({ anchor: 'L1-L1', kind: 'text', text: '被改' })}\n`);
  res = await checkExtractionComplete({
    runDir,
    manifest: [s1, PDF_SOURCE],
    units: [{ unitId: 'U1', sourceId: 'S002', status: 'failed' }],
    gaps: [{ gapId: 'G1', sourceId: 'S002' }],
  });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => f.sourceId === 'S001' && /哈希\/结构不符/.test(f.detail)));
});

test('TEST-FMT-04 quote normalisation / matching and block validation', () => {
  assert.equal(normalizeQuote('  Ａ\u200bB\t\nC  '), 'AB C');
  assert.equal(normalizeQuote('第一页  正文'), '第一页 正文');
  assert.equal(quoteMatches('第一页 正文', '第一页正文\n第二行'), false);
  assert.equal(quoteMatches('第一页正文', '第一页正文\n第二行'), true);
  assert.equal(quoteMatches('   ', 'anything'), false);
  assert.equal(quoteMatches('', 'anything'), false);
  assert.ok(normalizeQuote('①').includes('1')); // NFKC

  const bad = validateBlocks(
    [
      { anchor: 'p.1', kind: 'text', text: 42 },
      { anchor: 'bad', kind: 'nope', text: 'x' },
      { anchor: 'p.2', kind: 'heading', level: 5, text: 'x' },
      { anchor: 'p.3', kind: 'image', text: '', image: { path: '' } },
    ],
    { kind: 'pdf' },
  );
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.length >= 5);
  assert.equal(validateBlocks([], { kind: 'pdf' }).ok, false);
  assert.equal(validateBlocks([], { kind: 'pdf', allowEmpty: true }).ok, true);
});
