/**
 * Build the human blind-review SOURCE pack for the 3 sampled G5 cases.
 *
 * A reviewer cannot judge faithfulness / accuracy / completeness without the
 * original source materials. This script writes the exact source bytes used
 * by the G5 generator (same fixture definitions, same deterministic PPTX
 * builder) into human-review-kit/sources/<caseId>/ and verifies each file's
 * sha256 against the manifest recorded in the archived proof-summary.
 *
 * It never touches the artifacts or judge results. Run:
 *   node harness/quality/build-source-pack.mjs
 */

import { createHash } from 'node:crypto';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ARTIFACT_CASES } from './artifact-cases.v1.mjs';
import { buildPptx, pptxTextShape, pptxPic, tinyPng } from '../../tests/unit/helpers/fmt-fixtures.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const KIT = path.join(HERE, 'human-review-kit');
const ARTIFACTS = path.join(HERE, 'artifacts', 'v0.2.0');
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

// sha256 of the source files as frozen in each case's proof-summary (§2 来源清单).
const EXPECTED = {
  'q-01-digest-faithful-md': {
    '01-entropy-basics.md': '77e48d8d992d2ee4ccfb3390cee2aec4dffefa27b237b200bdceafa401cfaa04',
    '02-channel-coding.md': 'eb5de7b2e7052be5b41052ba6d6acac9cfb47ce45eaa71534470927582b5e54b',
  },
  'q-06-review-handbook-synthesize-md': {
    '01-probability-review.md': 'cf06a5715ff48d1666be06729db2d86e6082f862b8755ea34a9b2b2b597f2edc',
  },
  'q-09-ppt2book-faithful-md': {
    'deck.pptx': '420f7b3ebf2f48dd2972780fd158c0878369dab69fdb3104518733d49d691314',
  },
};

async function buildDeckBytes(cfg) {
  const spec = cfg.pptxSpec;
  const slides = spec.slides.map((s) => {
    const img = s.image;
    const rels = img ? [{ id: 'rIdImg1', target: `../media/${img.file}` }] : [];
    return {
      body: [
        pptxTextShape(s.title, { phType: 'title', name: 'Title 1', id: 2 }),
        pptxTextShape(s.body.join('\n'), { name: 'Body 1', id: 3 }),
        ...(img ? [pptxPic({ relId: 'rIdImg1', descr: img.descr, name: 'Picture 1' })] : []),
      ].join(''),
      rels,
    };
  });
  const media = Object.fromEntries(spec.slides.filter((s) => s.image).map((s, i) => [s.image.file, tinyPng(`g5-slide-${i + 1}`)]));
  return buildPptx({ slides, media });
}

function deckText(cfg) {
  const spec = cfg.pptxSpec;
  const L = [
    '# 原始素材（可读转写）：deck.pptx',
    '',
    '> 本文件由 `build-source-pack.mjs` 从与 `.pptx` 相同的 `pptxSpec` 转写，仅用于方便阅读；权威原始文件为同目录 `deck.pptx`（sha256 已与 proof-summary 核对）。',
    '',
    `- 幻灯片数：${spec.slides.length}；每页 1 张图（1×1 占位 PNG，带 g5-slide-N 尾标）。`,
    '',
  ];
  spec.slides.forEach((s, i) => {
    L.push(`## 第 ${i + 1} 页：${s.title}`, '');
    for (const b of s.body) L.push(`- ${b}`);
    L.push('', `- 图片：${s.image.file}（descr=「${s.image.descr}」；alt=「${s.image.alt}」）；标注：${s.annotation}`, '');
  });
  return L.join('\n');
}

async function main() {
  const manifest = { schemaVersion: 1, kind: 'materials-workflow/human-source-pack', generatedAt: new Date().toISOString(), note: 'Original source materials for the 3 sampled G5 cases (synthetic fixtures, not real publications). sha256 verified against each case proof-summary.', cases: {} };
  for (const [caseId, files] of Object.entries(EXPECTED)) {
    const cfg = ARTIFACT_CASES[caseId];
    if (!cfg) throw new Error(`missing case ${caseId}`);
    const dir = path.join(KIT, 'sources', caseId);
    await mkdir(dir, { recursive: true });
    const rows = [];
    const proof = await readFile(path.join(ARTIFACTS, caseId, 'proof-summary.md'), 'utf8');
    for (const [name, expected] of Object.entries(files)) {
      let bytes;
      if (name === 'deck.pptx') bytes = await buildDeckBytes(cfg);
      else {
        const src = (cfg.sources ?? []).find((s) => s.name === name);
        if (!src) throw new Error(`missing source ${name} for ${caseId}`);
        bytes = Buffer.from(src.content, 'utf8');
      }
      const actual = sha256(bytes);
      const inProof = proof.includes(actual);
      if (actual !== expected || !inProof) throw new Error(`hash mismatch for ${caseId}/${name}: actual=${actual} expected=${expected} inProof=${inProof}`);
      await writeFile(path.join(dir, name), bytes);
      rows.push({ path: `sources/${caseId}/${name}`, bytes: bytes.length, sha256: actual, verifiedAgainstProofSummary: true });
    }
    if (caseId === 'q-09-ppt2book-faithful-md') {
      const txt = deckText(cfg);
      await writeFile(path.join(dir, 'deck-extracted.md'), txt, 'utf8');
      rows.push({ path: `sources/${caseId}/deck-extracted.md`, bytes: Buffer.byteLength(txt), sha256: sha256(Buffer.from(txt, 'utf8')), verifiedAgainstProofSummary: false, note: 'readable transcription derived from the same pptxSpec; not used by the pipeline' });
    }
    manifest.cases[caseId] = { fixture: cfg.fixture ?? (cfg.pptx ? 'sources-pptx' : null), sources: rows };
    console.log(`source pack ${caseId}: ${rows.map((r) => r.path.split('/').pop()).join(', ')}`);
  }
  await writeFile(path.join(KIT, 'sources', 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log('wrote', path.join('human-review-kit', 'sources', 'manifest.json'));
}

main().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
