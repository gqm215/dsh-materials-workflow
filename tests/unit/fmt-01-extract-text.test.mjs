// TEST-FMT-01: md/txt extraction — anchors Lx-Ly, heading blocks, empty file
// failure, invalid UTF-8 failure, BOM, CRLF, blocks/normalized/index hashes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import {
  detectFormat,
  extractText,
  extractToRun,
  isValidAnchor,
  normalizeQuote,
  quoteMatches,
  readExtractionIndex,
  sha256Hex,
  validateBlocks,
  verifyExtractionIndexRow,
  verifyExtractionIntegrity,
} from '../../src/extract/index.js';
import { FIXED_TIME, makeRunDir, writeAt } from './helpers/fmt-fixtures.mjs';

test('TEST-FMT-01 md extraction: anchors, heading/list/text blocks, normalized LF', () => {
  const raw = '\uFEFF# 标题\r\n\r\n第一段第一行\r\n第一段第二行\r\n\r\n- 要点一\r\n- 要点二\r\n\r\n## 二级标题\r\n\r\n结尾段落\r\n';
  const bytes = Buffer.from(raw, 'utf8');
  const res = extractText(bytes, { sourceId: 'S001', kind: 'md', extractedAt: FIXED_TIME });
  assert.equal(res.status, 'ok');
  assert.equal(res.extractor, 'builtin-text');
  assert.deepEqual(res.issues, []);
  assert.equal(res.extractedAt, FIXED_TIME);

  // L1 heading, L3-L4 paragraph, L6-L7 list, L9 heading, L11 text.
  assert.deepEqual(
    res.blocks.map((b) => ({ anchor: b.anchor, kind: b.kind, level: b.level, text: b.text })),
    [
      { anchor: 'L1-L1', kind: 'heading', level: 1, text: '标题' },
      { anchor: 'L3-L4', kind: 'text', level: undefined, text: '第一段第一行\n第一段第二行' },
      { anchor: 'L6-L7', kind: 'list', level: undefined, text: '- 要点一\n- 要点二' },
      { anchor: 'L9-L9', kind: 'heading', level: 2, text: '二级标题' },
      { anchor: 'L11-L11', kind: 'text', level: undefined, text: '结尾段落' },
    ],
  );
  // BOM stripped and CRLF normalised; normalized.md ends with a single LF.
  assert.equal(res.normalized.charCodeAt(0), '#'.charCodeAt(0));
  assert.ok(!res.normalized.includes('\r'));
  assert.ok(res.normalized.endsWith('结尾段落\n'));
  assert.equal(res.stats.blocks, 5);
  for (const b of res.blocks) assert.ok(isValidAnchor('md', b.anchor), b.anchor);
  assert.deepEqual(validateBlocks(res.blocks, { kind: 'md' }), { ok: true, errors: [] });
  // anchors are 1-based inclusive line ranges.
  const m = /^L(\d+)-L(\d+)$/.exec(res.blocks[1].anchor);
  assert.equal(Number(m[1]), 3);
  assert.equal(Number(m[2]), 4);
  // quote matching uses normalisation (NFKC + whitespace folding).
  assert.ok(quoteMatches('第一段第一行 第一段第二行', res.blocks[1].text));
  assert.ok(!quoteMatches('不存在的引文', res.blocks[1].text));
  assert.equal(normalizeQuote('  Ａ\u200bB \n C  '), 'AB C');
});

test('TEST-FMT-01 heading level clamps to 3 and keeps raw level in attrs; deep headings do not split paragraphs weirdly', () => {
  const res = extractText('#### 四级标题\n\n正文\n', { sourceId: 'S001', kind: 'md', extractedAt: FIXED_TIME });
  assert.equal(res.status, 'ok');
  assert.equal(res.blocks[0].kind, 'heading');
  assert.equal(res.blocks[0].level, 3);
  assert.equal(res.blocks[0].attrs.headingLevel, 4);
  assert.equal(res.blocks[1].text, '正文');
});

test('TEST-FMT-01 txt extraction: blank-line blocks, anchor range, shared heading rule', () => {
  const res = extractText('line one\nline two\n\npara two\n', { sourceId: 'S002', kind: 'txt', extractedAt: FIXED_TIME });
  assert.equal(res.status, 'ok');
  assert.equal(res.blocks.length, 2);
  assert.equal(res.blocks[0].anchor, 'L1-L2');
  assert.equal(res.blocks[0].kind, 'text');
  assert.equal(res.blocks[0].text, 'line one\nline two');
  assert.equal(res.blocks[1].anchor, 'L4-L4');
  assert.equal(res.blocks[1].text, 'para two');
  // The line rules are shared between md and txt: a `# ` heading becomes a heading block.
  const withHeading = extractText('# 标题\n正文\n', { sourceId: 'S002', kind: 'txt', extractedAt: FIXED_TIME });
  assert.equal(withHeading.blocks[0].kind, 'heading');
  assert.equal(withHeading.blocks[0].level, 1);
  assert.equal(withHeading.blocks[1].anchor, 'L2-L2');
});

test('TEST-FMT-01 fenced code keeps # lines as text and stays one block', () => {
  const md = '```js\n# not a heading\nconst x = 1;\n```\n\n后文\n';
  const res = extractText(md, { kind: 'md', extractedAt: FIXED_TIME });
  assert.equal(res.status, 'ok');
  assert.equal(res.blocks.length, 2);
  assert.equal(res.blocks[0].kind, 'text');
  assert.equal(res.blocks[0].anchor, 'L1-L4');
  assert.ok(res.blocks[0].text.includes('# not a heading'));
  assert.equal(res.blocks[1].anchor, 'L6-L6');
});

test('TEST-FMT-01 empty and whitespace-only sources fail with EMPTY_SOURCE', () => {
  for (const input of ['', '   \n\t\r\n']) {
    const res = extractText(input, { sourceId: 'S003', kind: 'md', extractedAt: FIXED_TIME });
    assert.equal(res.status, 'failed');
    assert.equal(res.issues[0].code, 'EMPTY_SOURCE');
    assert.equal(res.normalized, null);
    assert.deepEqual(res.blocks, []);
    assert.equal(res.extractor, 'builtin-text');
  }
});

test('TEST-FMT-01 invalid UTF-8 fails with INVALID_UTF8 (never guesses encoding)', () => {
  // UTF-16LE BOM + text is not valid UTF-8 and must not be decoded by guessing.
  const utf16 = Buffer.from('\uFEFFhello', 'utf16le');
  const res = extractText(utf16, { sourceId: 'S003', kind: 'txt', extractedAt: FIXED_TIME });
  assert.equal(res.status, 'failed');
  assert.equal(res.issues[0].code, 'INVALID_UTF8');
  assert.equal(res.normalized, null);
  const raw = Buffer.from([0x23, 0x20, 0xff, 0xfe, 0x0a]);
  const res2 = extractText(raw, { sourceId: 'S003', kind: 'md', extractedAt: FIXED_TIME });
  assert.equal(res2.status, 'failed');
  assert.equal(res2.issues[0].code, 'INVALID_UTF8');
});

test('TEST-FMT-01 BOM + CRLF only file is not empty when it has content; lone CR normalised', () => {
  const res = extractText(Buffer.from('\uFEFFA\rB\r\rC', 'utf8'), { kind: 'txt', extractedAt: FIXED_TIME });
  assert.equal(res.status, 'ok');
  assert.equal(res.blocks.length, 2);
  assert.equal(res.blocks[0].anchor, 'L1-L2');
  assert.equal(res.blocks[1].anchor, 'L4-L4');
});

test('TEST-FMT-01 extractToRun writes blocks/normalized/meta/index with hashes', async (t) => {
  const runDir = makeRunDir(t);
  const content = '# 标题\n\n正文一段。\n';
  const bytes = Buffer.from(content, 'utf8');
  writeAt(runDir, '00_intake/manifest.jsonl', `${JSON.stringify({ id: 'S001', path: 'sources/a.md', sha256: sha256Hex(bytes), bytes: bytes.length, kind: 'md' })}\n`);
  const out = await extractToRun({
    runDir,
    source: { sourceId: 'S001', path: 'sources/a.md', sha256: sha256Hex(bytes), bytes: bytes.length, kind: 'md' },
    bytes,
    extractedAt: FIXED_TIME,
    now: FIXED_TIME,
  });
  assert.equal(out.ok, true);
  assert.equal(out.registered, true);
  assert.equal(out.pending, false);
  assert.equal(out.row.registeredBy, 'engine');
  assert.equal(out.row.extractor, 'builtin-text');
  assert.equal(out.row.status, 'ok');
  assert.equal(out.row.sourceId, 'S001');

  const dir = path.join(runDir, 'extraction', 'S001');
  const files = (await readdir(dir)).sort();
  assert.deepEqual(files, ['blocks.jsonl', 'images', 'meta.json', 'normalized.md']);
  const blocksText = await readFile(path.join(dir, 'blocks.jsonl'), 'utf8');
  assert.equal(blocksText, out.result.blocks.map((b) => JSON.stringify(b)).join('\n') + '\n');
  const normalized = await readFile(path.join(dir, 'normalized.md'), 'utf8');
  assert.equal(normalized, content);
  const meta = JSON.parse(await readFile(path.join(dir, 'meta.json'), 'utf8'));
  assert.equal(meta.kind, 'materials-workflow/extraction-meta');
  assert.equal(meta.schemaVersion, 2);
  assert.equal(meta.extractor, 'builtin-text');
  assert.equal(meta.status, 'ok');
  assert.equal(meta.extractedAt, FIXED_TIME);
  assert.equal(meta.stats.blocks, 2);

  // Index row hash facts match actual files.
  assert.equal(out.row.blocks.count, 2);
  assert.deepEqual(out.row.blocks.anchors.kinds, ['heading', 'text']);
  assert.equal(out.row.blocks.sha256, sha256Hex(blocksText));
  assert.equal(out.row.metaSha256, sha256Hex(await readFile(path.join(dir, 'meta.json'))));
  assert.equal(out.row.normalized.path, 'extraction/S001/normalized.md');
  assert.equal(out.row.normalized.sha256, sha256Hex(normalized));
  const idx = await readExtractionIndex(runDir);
  assert.equal(idx.errors.length, 0);
  assert.equal(idx.rows.length, 1);
  assert.deepEqual(idx.rows[0], out.row);

  // Integrity OK, then tamper blocks.jsonl -> mismatch caught.
  const integrity1 = await verifyExtractionIntegrity({ runDir });
  assert.equal(integrity1.ok, true);
  assert.ok(integrity1.scope.files >= 3);
  await writeAt(runDir, 'extraction/S001/blocks.jsonl', blocksText.replace('标题', '篡改'));
  const integrity2 = await verifyExtractionIntegrity({ runDir });
  assert.equal(integrity2.ok, false);
  assert.ok(integrity2.mismatches.some((m) => m.kind === 'blocks' && m.reason === 'sha256-mismatch'));
  const rowCheck = await verifyExtractionIndexRow({ runDir, row: out.row });
  assert.equal(rowCheck.ok, false);
});

test('TEST-FMT-01 extractToRun registers failed extraction (empty file) with blocks and failed status', async (t) => {
  const runDir = makeRunDir(t);
  const bytes = Buffer.alloc(0);
  const out = await extractToRun({
    runDir,
    source: { sourceId: 'S002', path: 'sources/empty.txt', sha256: sha256Hex(bytes), bytes: 0, kind: 'txt' },
    bytes,
    extractedAt: FIXED_TIME,
    now: FIXED_TIME,
  });
  assert.equal(out.registered, true);
  assert.equal(out.row.status, 'failed');
  assert.equal(out.row.issues[0].code, 'EMPTY_SOURCE');
  assert.equal(out.row.normalized, null);
  assert.equal(out.row.blocks.count, 0);
  const integrity = await verifyExtractionIntegrity({ runDir });
  assert.equal(integrity.ok, true);
});

test('TEST-FMT-01 detectFormat: formal kinds, unsupported, no-extension text sniffing, OLE OOXML encryption', () => {
  const md = Buffer.from('# hi\n');
  assert.equal(detectFormat({ bytes: md, path: 'a/b/Note.MD' }).kind, 'md');
  assert.equal(detectFormat({ bytes: md, path: 'x.txt' }).kind, 'txt');
  const txtNoExt = detectFormat({ bytes: Buffer.from('纯文本', 'utf8'), path: 'README' });
  assert.equal(txtNoExt.kind, 'txt');
  assert.equal(txtNoExt.formal, true);
  assert.equal(txtNoExt.builtin, true);
  assert.equal(detectFormat({ bytes: Buffer.from([0, 1, 2, 3, 0, 0]), path: 'blob' }).kind, 'unsupported');
  const xlsx = detectFormat({ bytes: Buffer.from('PK\u0003\u0004xxxx'), path: 'a.xlsx' });
  assert.equal(xlsx.kind, 'unsupported');
  assert.equal(xlsx.formal, false);
  const ppt = detectFormat({ bytes: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), path: 'old.ppt' });
  assert.equal(ppt.kind, 'unsupported');
  assert.equal(ppt.legacyPpt, true);
  assert.ok(ppt.hint.includes('.pptx'));
  const fakeDocxOle = detectFormat({ bytes: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), path: 'enc.docx' });
  assert.equal(fakeDocxOle.kind, 'docx');
  assert.equal(fakeDocxOle.encrypted, true);
  assert.equal(detectFormat({ bytes: Buffer.from('%PDF-1.7 x'), path: 'a.pdf' }).kind, 'pdf');
  const mismatch = detectFormat({ bytes: Buffer.from('not a zip'), path: 'broken.docx' });
  assert.equal(mismatch.kind, 'docx');
  assert.equal(mismatch.magicMismatch, true);
});
