// TEST-CLEAN-03 (final-map part) + TEST-FMT-07: agent-written final-map for
// office candidates — excerpt >= 16 normalized chars and substring of the
// sidecar, section existence (sidecar headings / extraction headings /
// traceability final.location) and consistency, key-claim and A# coverage,
// candidate hash binding, writer ownership, citation policy; clean on docx
// with references/none.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDocx, makeRunDir, sha256Hex, wHeading, wP, writeAt } from './helpers/fmt-fixtures.mjs';
import {
  blocksToSidecarText,
  cleanArtifact,
  validateCitationPolicy,
  validateFinalMap,
} from '../../src/render/index.js';
import { extractDocx as extractDocxDirect } from '../../src/extract/index.js';

function agentDocx() {
  return buildDocx({
    body: [
      wHeading('结论与建议', 1),
      wP('第一条建议是建立双人复核机制并保留审计记录，确保关键结论可复核。'),
      wHeading('风险与限制', 1),
      wP('本报告存在资料覆盖范围的限制，相关结论需结合最新情况复核。'),
    ].join(''),
    styles: [
      { id: 'Heading1', name: 'heading 1' },
      { id: 'Heading2', name: 'heading 2' },
    ],
  });
}

function agentBundle() {
  const docx = agentDocx();
  const extracted = extractDocxDirect(docx, { sourceId: 'S001', extractedAt: '2026-12-30T00:00:00.000Z' });
  const sidecarText = blocksToSidecarText(extracted);
  const headings = extracted.blocks.filter((b) => b.kind === 'heading').map((b) => b.text);
  const candidateSha = sha256Hex(docx);
  const finalMap = {
    schemaVersion: 2,
    kind: 'materials-workflow/final-map',
    runId: 'req-agent',
    writer: 'agent',
    adapter: 'office-docx',
    candidate: { file: 'deliverable.docx', sha256: candidateSha },
    claims: [
      { claimId: 'C001', section: '## 结论与建议', location: { kind: 'docx', section: '## 结论与建议', paragraphIndex: 2, excerpt: '第一条建议是建立双人复核机制并保留审计记录，确保关键结论可复核' } },
      { claimId: 'C002', section: '## 风险与限制', location: { kind: 'docx', section: '## 风险与限制', paragraphIndex: 4, excerpt: '本报告存在资料覆盖范围的限制，相关结论需结合最新情况复核' } },
    ],
    acceptance: [
      { id: 'A1', section: '## 结论与建议', location: { kind: 'docx', excerpt: '第一条建议是建立双人复核机制并保留审计记录' } },
      { id: 'A2', section: '## 风险与限制', location: { kind: 'docx', excerpt: '本报告存在资料覆盖范围的限制' } },
    ],
    citations: [],
  };
  const traceability = {
    schemaVersion: 2,
    kind: 'materials-workflow/traceability',
    runId: 'req-agent',
    rows: [
      { id: 'A1', kind: 'acceptance', location: '## 结论与建议', evidence: [{ type: 'claim', ref: 'C001' }], final: { artifact: 'deliverable.docx', location: '## 结论与建议' } },
      { id: 'A2', kind: 'acceptance', location: '## 风险与限制', evidence: [{ type: 'claim', ref: 'C002' }], final: { artifact: 'deliverable.docx', location: '## 风险与限制' } },
      { id: 'S1', kind: 'structure', location: '## 结论与建议', evidence: [{ type: 'section', ref: '## 结论与建议' }], final: { artifact: 'deliverable.docx', location: '## 结论与建议' } },
    ],
  };
  return { docx, extracted, sidecarText, headings, candidateSha, finalMap, traceability };
}

function baseArgs(b) {
  return {
    finalMap: b.finalMap,
    adapter: 'office-docx',
    candidate: { file: 'deliverable.docx', sha256: b.candidateSha },
    sidecarText: b.sidecarText,
    traceability: b.traceability,
    keyClaims: ['C001', 'C002'],
    acceptanceIds: ['A1', 'A2'],
    citationPolicy: 'none',
    expectedWriter: 'agent',
    runId: 'req-agent',
    headings: b.headings,
  };
}

test('TEST-CLEAN-03 agent final-map (office-docx): sidecar from built-in extraction, excerpt >= 16, section/trace consistency, clean + citation policy', () => {
  const b = agentBundle();
  // Sidecar = built-in extraction text; includes headings + paragraphs; plain lines (no markdown #).
  assert.ok(b.sidecarText.includes('第一条建议是建立双人复核机制并保留审计记录，确保关键结论可复核。'));
  assert.ok(!b.sidecarText.includes('## '));
  assert.deepEqual(b.headings, ['结论与建议', '风险与限制']);

  const res = validateFinalMap(baseArgs(b));
  assert.equal(res.ok, true, JSON.stringify(res.failures));
  assert.deepEqual(res.scope, { adapter: 'office-docx', writer: 'agent', claims: 2, keyClaims: 2, acceptance: 2, citations: 0 });

  // clean docx (none) passes with this map; the same docx passes even without the map.
  const clean = cleanArtifact({ format: 'docx', artifact: b.docx, policy: 'none', externalLinks: 'forbid', finalMap: b.finalMap });
  assert.equal(clean.ok, true, JSON.stringify(clean.failures));
  assert.equal(clean.scope.scanned, 'docx-xml');

  // Section existence: with headings from extraction blocks, or traceability final.location.
  const noHeadings = validateFinalMap({ ...baseArgs(b), headings: undefined });
  assert.equal(noHeadings.ok, true, JSON.stringify(noHeadings.failures), 'traceability final.location suffices for section existence');
  // Without headings and without traceability final.location, plain-sidecar headings are unknown -> section fails.
  const noTraceFinal = {
    ...b.traceability,
    rows: b.traceability.rows.map(({ final, ...rest }) => rest),
  };
  const strict = validateFinalMap({ ...baseArgs(b), headings: undefined, traceability: noTraceFinal });
  assert.equal(strict.ok, false);
  assert.ok(strict.failures.some((f) => f.code === 'KEY_CLAIM_LOCATION_MISSING' && /section/.test(f.detail)), JSON.stringify(strict.failures));
});

test('TEST-CLEAN-03 final-map: excerpt >= 16 normalized chars, substring of sidecar, key-claim exact coverage', () => {
  const b = agentBundle();
  const clone = () => structuredClone(b.finalMap);
  const run = (map, patch = {}) => validateFinalMap({ ...baseArgs(b), finalMap: map, ...patch });

  let map = clone();
  map.claims[0].location.excerpt = '太短的摘录不足十六';
  let res = run(map);
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => f.code === 'KEY_CLAIM_LOCATION_MISSING' && /excerpt/.test(f.detail) && /16/.test(f.detail)), JSON.stringify(res.failures));
  // Exactly 16 normalized characters is accepted (boundary).
  map = clone();
  map.claims[0].location.excerpt = '第一条建议是建立双人复核机制并保'; // 16 chars
  assert.equal(Array.from(map.claims[0].location.excerpt.normalize('NFKC')).length, 16);
  res = run(map);
  assert.equal(res.ok, true, JSON.stringify(res.failures));

  // Excerpt not present in sidecar.
  map = clone();
  map.claims[0].location.excerpt = '这是一段完全不存在于候选侧车文本中的摘录内容';
  res = run(map);
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => f.code === 'KEY_CLAIM_LOCATION_MISSING' && /无法定位/.test(f.detail)));

  // Missing key claim C002.
  map = clone();
  map.claims = map.claims.filter((c) => c.claimId !== 'C002');
  res = run(map);
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => f.code === 'KEY_CLAIM_LOCATION_MISSING' && /C002/.test(f.detail)));

  // Duplicate claim entry.
  map = clone();
  map.claims.push(structuredClone(map.claims[0]));
  res = run(map);
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => /出现多次/.test(f.detail)));

  // Excerpt in sidecar but wrong section (not an existing heading, and mismatches traceability).
  map = clone();
  map.claims[0].section = '## 其他章节';
  map.claims[0].location.section = '## 其他章节';
  res = run(map);
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => /section/.test(f.detail)));
  // With traceability final.locations present, C001's trace location is 结论与建议 -> mismatch.
  assert.ok(res.failures.some((f) => f.code === 'FINAL_MAP_INVALID' && /final\.location/.test(f.detail)), JSON.stringify(res.failures));

  // Section exists in sidecar headings but contradicts traceability final.location for acceptance.
  map = clone();
  map.acceptance[0].section = '## 风险与限制';
  map.acceptance[0].location.section = '## 风险与限制';
  res = run(map);
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => f.code === 'FINAL_MAP_INVALID' && /A1/.test(f.detail) && /final\.location/.test(f.detail)));
});

test('TEST-CLEAN-03 final-map: candidate binding, writer ownership, A# coverage, policy consistency', () => {
  const b = agentBundle();
  const clone = () => structuredClone(b.finalMap);
  const run = (map, patch = {}) => validateFinalMap({ ...baseArgs(b), finalMap: map, ...patch });

  // Candidate hash / file mismatch.
  let res = run(clone(), { candidate: { file: 'deliverable.docx', sha256: '0'.repeat(64) } });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => f.code === 'FINAL_MAP_INVALID' && /sha256/.test(f.detail)));
  res = run(clone(), { candidate: { file: 'other.docx', sha256: b.candidateSha } });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => /candidate\.file/.test(f.detail)));

  // Writer ownership: office final-map must be written by agent, not engine.
  let map = clone();
  map.writer = 'engine';
  res = run(map);
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => /writer/.test(f.detail)));

  // md/html are engine-written: an agent-written map for builtin-md must fail.
  const mdMap = {
    schemaVersion: 2,
    kind: 'materials-workflow/final-map',
    runId: 'req-md',
    writer: 'agent',
    adapter: 'builtin-md',
    candidate: { file: 'deliverable.md', sha256: 'a'.repeat(64) },
    claims: [],
    acceptance: [],
    citations: [],
  };
  const mdRes = validateFinalMap({
    finalMap: mdMap,
    adapter: 'builtin-md',
    candidate: { file: 'deliverable.md', sha256: 'a'.repeat(64) },
    sidecarText: '# T\n\n正文。\n',
    keyClaims: [],
    acceptanceIds: [],
    citationPolicy: 'none',
    runId: 'req-md',
  });
  assert.equal(mdRes.ok, false);
  assert.ok(mdRes.failures.some((f) => f.code === 'FINAL_MAP_INVALID' && /writer/.test(f.detail)));

  // Acceptance coverage: missing A2 -> failure; extra A9 -> failure.
  map = clone();
  map.acceptance = map.acceptance.filter((a) => a.id !== 'A2');
  res = run(map);
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => /acceptance A2/.test(f.detail)));
  map = clone();
  map.acceptance.push({ id: 'A9', section: '## 结论与建议', location: { kind: 'docx', excerpt: '第一条建议是建立双人复核机制并保留审计记录' } });
  res = run(map);
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => /A9/.test(f.detail)));

  // citationPolicy none: non-empty citations -> failure.
  map = clone();
  map.citations = [{ n: 1, source: 'S001', anchor: 'p.3', count: 1 }];
  res = run(map);
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => /citationPolicy=none/.test(f.detail)));

  // Wrong adapter in map vs expected.
  map = clone();
  map.adapter = 'office-pptx';
  res = run(map);
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => /adapter/.test(f.detail)));
});

test('TEST-CLEAN-03 agent final-map (office-docx, references): [n] citations + references section in sidecar are consistent and clean', () => {
  const docx = buildDocx({
    body: [
      wHeading('发现', 1),
      wP('本报告发现来源标注存在不一致，正文引用 [1]，需要建立统一规范以便复核。'),
      wHeading('参考文献', 1),
      wP('[1] report.pdf（p.3）'),
    ].join(''),
    styles: [{ id: 'Heading1', name: 'heading 1' }],
  });
  const extracted = extractDocxDirect(docx, { sourceId: 'S001' });
  const sidecarText = blocksToSidecarText(extracted);
  assert.ok(sidecarText.includes('发现'));
  assert.ok(sidecarText.includes('正文引用 [1]'));
  assert.ok(sidecarText.includes('[1] report.pdf（p.3）'));
  const headings = extracted.blocks.filter((b) => b.kind === 'heading').map((b) => b.text);
  const candidateSha = sha256Hex(docx);
  const finalMap = {
    schemaVersion: 2,
    kind: 'materials-workflow/final-map',
    runId: 'req-docref',
    writer: 'agent',
    adapter: 'office-docx',
    candidate: { file: 'deliverable.docx', sha256: candidateSha },
    claims: [{ claimId: 'C001', section: '## 发现', location: { kind: 'docx', section: '## 发现', excerpt: '本报告发现来源标注存在不一致，正文引用 [1]' } }],
    acceptance: [{ id: 'A1', section: '## 发现', location: { kind: 'docx', excerpt: '本报告发现来源标注存在不一致' } }],
    citations: [{ n: 1, source: 'S001', anchor: 'p.3', count: 1 }],
  };
  const trace = {
    rows: [
      { id: 'A1', kind: 'acceptance', location: '## 发现', evidence: [{ type: 'claim', ref: 'C001' }], final: { artifact: 'deliverable.docx', location: '## 发现' } },
    ],
  };
  const val = validateFinalMap({
    finalMap,
    adapter: 'office-docx',
    candidate: { file: 'deliverable.docx', sha256: candidateSha },
    sidecarText,
    traceability: trace,
    keyClaims: ['C001'],
    acceptanceIds: ['A1'],
    citationPolicy: 'references',
    runId: 'req-docref',
    headings,
  });
  assert.equal(val.ok, true, JSON.stringify(val.failures));
  assert.equal(val.scope.citations, 1);
  const clean = cleanArtifact({ format: 'docx', artifact: docx, policy: 'references', externalLinks: 'forbid', finalMap });
  assert.equal(clean.ok, true, JSON.stringify(clean.failures));
  const cit = validateCitationPolicy({ policy: 'references', sidecarText, finalMap });
  assert.equal(cit.ok, true, JSON.stringify(cit.failures));
  assert.deepEqual(cit.scope, { policy: 'references', citations: 1, references: 1, dangling: [] });
  // If the reference entry loses the mapping, clean catches reference [1] as extra + missing citation map.
  const brokenMap = { citations: [] };
  const broken = cleanArtifact({ format: 'docx', artifact: docx, policy: 'references', externalLinks: 'forbid', finalMap: brokenMap });
  assert.equal(broken.ok, false);
  assert.ok(broken.hits.some((h) => h.rule === 'CITATION_UNMAPPED'));
  // references forbid: body URL in docx is caught.
  const withUrl = buildDocx({ body: [wHeading('发现', 1), wP('正文见 https://example.com/x 链接，内容充分。')].join(''), styles: [{ id: 'Heading1', name: 'heading 1' }] });
  const urlClean = cleanArtifact({ format: 'docx', artifact: withUrl, policy: 'references', externalLinks: 'forbid', finalMap: { citations: [] } });
  assert.equal(urlClean.ok, false);
  assert.ok(urlClean.hits.some((h) => h.rule === 'EXTERNAL_URL'));
});

test('TEST-CLEAN-03 final-map artifacts on disk: candidate sha rule with agent bundle (uses runDir only for notes/record integration)', async (t) => {
  const b = agentBundle();
  const runDir = makeRunDir(t);
  writeAt(runDir, '50_final/candidate/deliverable.docx', b.docx);
  writeAt(runDir, '50_final/final-map.json', JSON.stringify(b.finalMap, null, 2));
  writeAt(runDir, '50_final/deliverable.txt', b.sidecarText);
  // The map hash must match the on-disk candidate bytes.
  const onDisk = await import('node:fs/promises').then((m) => m.readFile(`${runDir}/50_final/candidate/deliverable.docx`));
  assert.equal(sha256Hex(onDisk), b.finalMap.candidate.sha256);
  const res = validateFinalMap(baseArgs(b));
  assert.equal(res.ok, true, JSON.stringify(res.failures));
  void makeRunDir;
});
