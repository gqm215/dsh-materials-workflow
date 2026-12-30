// TEST-FMT-07 (+ TEST-FMT-06 latex/record parts): Office/latex render
// contracts — render-notes, render.json (engine-owned), candidate/sidecar/
// final-map binding, final-map excerpt >= 16 / section / coverage, latex argv
// + fake compile + LATEX_COMPILE_FAILED, office sidecar from built-in
// extraction, adapter matrix.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  FIXED_TIME,
  buildDocx,
  buildPptx,
  fakeSpawn,
  makeRunDir,
  pptxTextShape,
  tinyPng,
  wP,
  writeAt,
} from './helpers/fmt-fixtures.mjs';
import {
  adapterFormat,
  assertLatexCompiled,
  buildLatexArgv,
  buildLatexCommand,
  buildRenderRecord,
  choosePdfSidecar,
  cleanArtifact,
  compileLatex,
  expectedFinalMapWriter,
  latexFailureError,
  officeAdapterForFormat,
  officeContract,
  prepareLatexBuild,
  resolveAdapter,
  sidecarFromHtml,
  sidecarFromMarkdown,
  sidecarFromOfficeCandidate,
  sidecarFromPdfText,
  sidecarFromSkillPdf,
  sidecarFromTexSource,
  sha256Hex,
  sourceDateEpoch,
  texSourceToText,
  validateAgentRenderArtifacts,
  validateFinalMap,
  validateLatexResult,
  validateOfficeArtifacts,
  validateRenderNotes,
  validateRenderRecord,
  validateRenderRecordFiles,
} from '../../src/render/index.js';

const DRAFT_SHA = 'a'.repeat(64);
const TEMPLATE_SHA = 'b'.repeat(64);
const CAND_SHA = 'c'.repeat(64);
const SIDECAR_SHA = 'd'.repeat(64);
const MAP_SHA = 'e'.repeat(64);
const NOTES_SHA = 'f'.repeat(64);
const LOG_SHA = '1'.repeat(64);

function mdRecord(over = {}) {
  return buildRenderRecord({
    runId: 'req-demo',
    adapter: 'builtin-md',
    draftSha256: DRAFT_SHA,
    template: { name: 'general-refine', path: '.workflow/templates/general-refine.md', source: 'bundle', sourcePath: 'bundle:templates/general-refine.md', sha256: TEMPLATE_SHA },
    candidate: { file: 'deliverable.md', bytes: 1234, sha256: CAND_SHA },
    sidecar: { sha256: SIDECAR_SHA, source: 'candidate-text' },
    finalMap: { sha256: MAP_SHA, writer: 'engine' },
    tool: { name: 'builtin-md', version: '0.2.0' },
    startedAt: FIXED_TIME,
    finishedAt: FIXED_TIME,
    ...over,
  });
}

function mdExpected(over = {}) {
  return {
    runId: 'req-demo',
    draftSha256: DRAFT_SHA,
    templateSha256: TEMPLATE_SHA,
    candidate: { file: 'deliverable.md', sha256: CAND_SHA, bytes: 1234 },
    sidecar: { sha256: SIDECAR_SHA },
    finalMap: { sha256: MAP_SHA, writer: 'engine' },
    ...over,
  };
}

test('TEST-FMT-07 adapter matrix + sidecar builders (md/html/docx/pptx/tex/pdf)', async (t) => {
  assert.equal(resolveAdapter({ format: 'md' }), 'builtin-md');
  assert.equal(resolveAdapter({ format: 'html' }), 'builtin-html');
  assert.equal(resolveAdapter({ format: 'docx' }), 'office-docx');
  assert.equal(resolveAdapter({ format: 'pptx' }), 'office-pptx');
  assert.equal(resolveAdapter({ format: 'pdf', workflow: { id: 'faithful-reconstruct', render: { pdf: 'latex' } } }), 'latex-pdf');
  assert.equal(resolveAdapter({ format: 'pdf', workflowId: 'faithful-reconstruct' }), 'latex-pdf');
  assert.equal(resolveAdapter({ format: 'pdf', workflow: { id: 'general-refine' } }), 'office-pdf');
  assert.equal(resolveAdapter({ format: 'pdf', preset: { workflow: 'review-guide' } }), 'office-pdf');
  assert.equal(resolveAdapter({ preset: { workflow: 'faithful-reconstruct', defaults: { deliverable: { format: 'pdf' } } } }), 'latex-pdf');
  assert.throws(() => resolveAdapter({ format: 'xlsx' }), (e) => e.code === 'RENDER_ADAPTER_UNAVAILABLE');
  assert.equal(adapterFormat('latex-pdf'), 'pdf');
  assert.equal(expectedFinalMapWriter('builtin-md'), 'engine');
  assert.equal(expectedFinalMapWriter('builtin-html'), 'engine');
  assert.equal(expectedFinalMapWriter('latex-pdf'), 'agent');
  assert.equal(expectedFinalMapWriter('office-docx'), 'agent');
  assert.equal(officeAdapterForFormat('docx'), 'office-docx');
  assert.equal(officeAdapterForFormat('pptx'), 'office-pptx');
  assert.equal(officeAdapterForFormat('pdf'), 'office-pdf');
  assert.throws(() => officeAdapterForFormat('md'));
  const oc = officeContract({ format: 'docx', workflow: { id: 'general-refine' } });
  assert.equal(oc.adapter, 'office-docx');
  assert.equal(oc.office, true);
  assert.equal(oc.candidateWriter, 'agent');
  assert.equal(oc.notesRequired, true);
  assert.equal(oc.finalMapWriter, 'agent');
  assert.deepEqual(oc.sidecarSource, ['candidate-text']);
  assert.equal(officeContract({ format: 'md' }).office, false);

  // md/html sidecars.
  const md = '# 标题\n\n正文 [1]。\n';
  assert.deepEqual(sidecarFromMarkdown(md), { text: md, source: 'candidate-text', sha256: sha256Hex(md) });
  const html = '<!DOCTYPE html><html><head><title>标题</title><style>p{color:red}</style></head><body><p>正文</p><p>[1] 来源</p></body></html>';
  const hs = sidecarFromHtml(html);
  assert.equal(hs.source, 'candidate-text');
  assert.ok(hs.text.includes('正文'));
  assert.ok(hs.text.includes('[1] 来源'));
  assert.ok(!hs.text.includes('color:red'), 'style content must not be visible text');
  assert.equal(hs.sha256, sha256Hex(hs.text));

  // Office candidate sidecars come from built-in extraction (incl. hidden parts).
  const docx = buildDocx({ body: wP('文档正文'), headers: { 'header1.xml': wP('页眉隐藏标记') }, comments: `<w:comment w:id="0">${wP('批注文本')}</w:comment>` });
  const ds = sidecarFromOfficeCandidate({ format: 'docx', bytes: docx });
  assert.equal(ds.source, 'candidate-text');
  assert.ok(ds.text.includes('文档正文'));
  assert.ok(ds.text.includes('页眉隐藏标记'));
  assert.ok(ds.text.includes('批注文本'));
  const pptx = buildPptx({ slides: [{ body: [pptxTextShape('幻灯片标题', { phType: 'title' }), pptxTextShape('正文要点')], notes: '演讲备注' }] });
  const ps = sidecarFromOfficeCandidate({ format: 'pptx', bytes: pptx });
  assert.ok(ps.text.includes('幻灯片标题'));
  assert.ok(ps.text.includes('正文要点'));
  assert.ok(ps.text.includes('演讲备注'));
  assert.throws(() => sidecarFromOfficeCandidate({ format: 'docx', bytes: Buffer.from('broken') }), (e) => e.code === 'RENDER_SCAN_EMPTY');
  assert.throws(() => sidecarFromOfficeCandidate({ format: 'pptx', bytes: Buffer.from('broken') }), (e) => e.code === 'RENDER_SCAN_EMPTY');

  // LaTeX source -> deterministic text sidecar.
  const tex = [
    '\\documentclass[UTF8]{ctexart}',
    '\\usepackage{ctex}',
    '\\begin{document}',
    '\\section{第一章 导论}',
    '这是正文，含\\textbf{粗体}与公式 $x^2$。',
    '第一行\\\\第二行',
    '% 这是注释，不应进入可见文本',
    '\\end{document}',
  ].join('\n');
  const ts = texSourceToText(tex);
  assert.ok(ts.includes('第一章 导论'));
  assert.ok(ts.includes('这是正文，含粗体与公式'));
  assert.ok(ts.includes('第一行\n第二行'));
  assert.ok(!ts.includes('这是注释'));
  assert.ok(!ts.includes('documentclass'));
  assert.ok(ts.endsWith('\n'));
  const sc = sidecarFromTexSource(tex);
  assert.equal(sc.source, 'tex-source');
  assert.equal(sc.sha256, sha256Hex(ts));

  // PDF sidecar priority.
  assert.equal(choosePdfSidecar({ pdfAdapter: 'latex', pdftotextText: 'PDF TEXT', texSource: tex }).source, 'pdf-text');
  assert.equal(choosePdfSidecar({ pdfAdapter: 'latex', pdftotextText: '  ', texSource: tex }).source, 'tex-source');
  assert.equal(choosePdfSidecar({ pdfAdapter: 'office', pdftotextText: '', skillPdfText: 'SKILL TEXT' }).source, 'skill-pdf');
  assert.equal(choosePdfSidecar({ pdfAdapter: 'office', pdftotextText: '', texSource: tex }).source, 'tex-source');
  assert.equal(choosePdfSidecar({ pdfAdapter: 'office' }), null);
  assert.equal(sidecarFromPdfText('x').source, 'pdf-text');
  assert.equal(sidecarFromSkillPdf('x').source, 'skill-pdf');
  void t;
});

test('TEST-FMT-07 render-notes: required fields, adapter match, tool/command/exitCode, file hashes', async (t) => {
  const runDir = makeRunDir(t);
  const notes = {
    schemaVersion: 2,
    kind: 'materials-workflow/render-notes',
    adapter: 'office-docx',
    tool: { name: 'office-skill', version: '1.0.0', command: 'office render --format docx --out 50_final/candidate/deliverable.docx', exitCode: 0 },
    skill: 'office',
    templateUsed: null,
  };
  let res = await validateRenderNotes(notes, { adapter: 'office-docx', runDir });
  assert.equal(res.ok, true, JSON.stringify(res.failures));
  assert.equal(res.scope.adapter, 'office-docx');
  assert.equal(res.scope.tool.exitCode, 0);

  // Missing notes.
  res = await validateRenderNotes(null, { adapter: 'office-docx' });
  assert.equal(res.ok, false);
  assert.equal(res.failures[0].code, 'RENDER_NOTES_MISSING');
  res = await validateRenderNotes(undefined, { format: 'docx' });
  assert.equal(res.failures[0].code, 'RENDER_NOTES_MISSING');

  const bad = async (patch, pattern) => {
    const r = await validateRenderNotes({ ...notes, ...patch }, { adapter: 'office-docx', runDir });
    assert.equal(r.ok, false, `expected failure for ${pattern}`);
    assert.ok(r.failures.some((f) => pattern.test(f.detail)), JSON.stringify(r.failures));
    return r;
  };
  await bad({ adapter: 'office-pptx' }, /adapter/);
  await bad({ kind: 'something-else' }, /kind/);
  await bad({ schemaVersion: 1 }, /schemaVersion/);
  await bad({ tool: { name: 'office-skill', exitCode: 0 } }, /command/);
  await bad({ tool: { name: 'office-skill', command: 'x', exitCode: 2 } }, /exitCode=2/);
  await bad({ tool: { name: '', command: 'x', exitCode: 0 } }, /tool\.name/);
  await bad({ tool: { name: 'x', command: 'x' } }, /exitCode/);
  await bad({ templateUsed: { path: 'templates/report.docx', sha256: 'not-a-sha' } }, /templateUsed/);
  await bad({ buildLog: { path: '50_final/build/log.txt', sha256: '0'.repeat(64) } }, /buildLog 文件不存在|哈希不符/);

  // templateUsed / buildLog actual hash verification.
  writeAt(runDir, 'templates/report.docx', 'template-bytes');
  writeAt(runDir, '50_final/build/log.txt', 'build log');
  const withHashes = {
    ...notes,
    templateUsed: { path: 'templates/report.docx', sha256: sha256Hex('template-bytes') },
    buildLog: { path: '50_final/build/log.txt', sha256: sha256Hex('build log') },
  };
  res = await validateRenderNotes(withHashes, { adapter: 'office-docx', runDir, templateSnapshotSha256: sha256Hex('template-bytes') });
  assert.equal(res.ok, true, JSON.stringify(res.failures));
  res = await validateRenderNotes(withHashes, { adapter: 'office-docx', runDir, templateSnapshotSha256: '0'.repeat(64) });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => /模板哈希与启动快照不一致/.test(f.detail)));
  res = await validateRenderNotes({ ...withHashes, templateUsed: { path: 'templates/report.docx', sha256: '0'.repeat(64) } }, { adapter: 'office-docx', runDir });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => /templateUsed 哈希不符/.test(f.detail)));

  // latex-pdf notes (optional) with adapter latex-pdf accepted.
  res = await validateRenderNotes({ ...notes, adapter: 'latex-pdf', tool: { name: 'xelatex', command: ['xelatex', '-interaction=nonstopmode'], exitCode: 0 } }, { adapter: 'latex-pdf', runDir });
  assert.equal(res.ok, true, JSON.stringify(res.failures));
  // office-pdf notes accepted for pdf-office.
  res = await validateRenderNotes({ ...notes, adapter: 'office-pdf', tool: { name: 'pdf-skill', command: 'pdf make', exitCode: 0 } }, { adapter: 'office-pdf' });
  assert.equal(res.ok, true, JSON.stringify(res.failures));
});

test('TEST-FMT-07 render.json (engine-owned): valid md record passes; hash/path/writer/tool/source tampering fails', () => {
  const record = mdRecord();
  assert.equal(record.kind, 'materials-workflow/render-record');
  assert.equal(record.candidate.path, '50_final/candidate/deliverable.md');
  assert.equal(record.sidecar.path, '50_final/deliverable.txt');
  assert.equal(record.finalMap.path, '50_final/final-map.json');
  assert.equal(record.finalMap.writer, 'engine');
  let res = validateRenderRecord(record, { format: 'md', expected: mdExpected() });
  assert.equal(res.ok, true, JSON.stringify(res.failures));
  assert.deepEqual(res.scope, { adapter: 'builtin-md', candidateSha256: CAND_SHA, sidecarSha256: SIDECAR_SHA, finalMapSha256: MAP_SHA, writer: 'engine' });

  const clone = () => structuredClone(record);
  const failWith = (mutate, expectedPatch, pattern, ctx = {}) => {
    const r = clone();
    mutate(r);
    const out = validateRenderRecord(r, { format: 'md', expected: mdExpected(expectedPatch), ...ctx });
    assert.equal(out.ok, false, `expected failure for ${pattern}`);
    assert.ok(out.failures.some((f) => pattern.test(f.detail)), JSON.stringify(out.failures));
  };
  failWith((r) => { r.candidate.sha256 = '0'.repeat(64); }, {}, /candidate\.sha256/);
  failWith((r) => { r.candidate.path = '50_final/candidate/sub/deliverable.md'; }, {}, /单文件/);
  failWith((r) => { r.candidate.path = '50_final/candidate/other.md'; }, {}, /deliverable\.file/);
  failWith((r) => { r.sidecar.source = 'skill-pdf'; }, {}, /sidecar\.source/);
  failWith((r) => { r.sidecar.sha256 = '0'.repeat(64); }, {}, /sidecar\.sha256/);
  failWith((r) => { r.finalMap.writer = 'agent'; }, {}, /finalMap\.writer/);
  failWith((r) => { r.finalMap.sha256 = '0'.repeat(64); }, {}, /finalMap\.sha256/);
  failWith((r) => { r.template.sha256 = '0'.repeat(64); }, {}, /template\.sha256/);
  failWith((r) => { r.template = null; }, {}, /template/);
  failWith((r) => { r.source.draftSha256 = '0'.repeat(64); }, {}, /draftSha256/);
  failWith((r) => { r.adapter = 'office-docx'; }, {}, /adapter/);
  // format mismatch (record is md, validated as html)
  res = validateRenderRecord(record, { format: 'html', expected: mdExpected() });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => /adapter/.test(f.detail)));
  // missing candidate bytes expected mismatch.
  failWith(() => {}, { candidate: { file: 'deliverable.md', sha256: CAND_SHA, bytes: 1 } }, /candidate\.bytes/);
  // builder rejects bad inputs.
  assert.throws(() => mdRecord({ candidate: { file: 'a/b.md', bytes: 1, sha256: CAND_SHA } }), (e) => e.code === 'INVALID_ARGUMENT');
  assert.throws(() => mdRecord({ adapter: 'bogus' }), (e) => e.code === 'RENDER_ADAPTER_UNAVAILABLE');
  assert.throws(() => mdRecord({ draftSha256: 'nope' }), (e) => e.code === 'INVALID_ARGUMENT');
});

test('TEST-FMT-07 render.json: office (agent notes/final-map/candidate) and latex records; writer and tool rules', () => {
  // Office docx record.
  const office = buildRenderRecord({
    runId: 'req-docx',
    adapter: 'office-docx',
    draftSha256: DRAFT_SHA,
    template: null,
    candidate: { file: 'deliverable.docx', bytes: 2048, sha256: CAND_SHA },
    sidecar: { sha256: SIDECAR_SHA, source: 'candidate-text' },
    finalMap: { sha256: MAP_SHA, writer: 'agent' },
    tool: { name: 'office-skill', version: '1.0.0', command: 'office render', exitCode: 0 },
    notes: { path: '50_final/render-notes.json', sha256: NOTES_SHA },
    startedAt: FIXED_TIME,
    finishedAt: FIXED_TIME,
  });
  const officeExpected = {
    runId: 'req-docx',
    draftSha256: DRAFT_SHA,
    candidate: { file: 'deliverable.docx', sha256: CAND_SHA, bytes: 2048 },
    sidecar: { sha256: SIDECAR_SHA },
    finalMap: { sha256: MAP_SHA, writer: 'agent' },
    notesSha256: NOTES_SHA,
  };
  let res = validateRenderRecord(office, { format: 'docx', expected: officeExpected });
  assert.equal(res.ok, true, JSON.stringify(res.failures));
  assert.equal(res.scope.writer, 'agent');
  // Office without notes -> RENDER_NOTES_MISSING.
  const noNotes = structuredClone(office);
  delete noNotes.notes;
  res = validateRenderRecord(noNotes, { format: 'docx', expected: officeExpected });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => f.code === 'RENDER_NOTES_MISSING'));
  // notes hash mismatch.
  res = validateRenderRecord(office, { format: 'docx', expected: { ...officeExpected, notesSha256: '0'.repeat(64) } });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => /notes\.sha256/.test(f.detail)));
  // Office tool exitCode / command required.
  const badTool = structuredClone(office);
  badTool.tool.exitCode = 3;
  res = validateRenderRecord(badTool, { format: 'docx', expected: officeExpected });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => /exitCode/.test(f.detail)));
  const noCmd = structuredClone(office);
  delete noCmd.tool.command;
  res = validateRenderRecord(noCmd, { format: 'docx', expected: officeExpected });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => /command/.test(f.detail)));
  // Agent final-map writer must not be engine for office.
  const engWriter = structuredClone(office);
  engWriter.finalMap.writer = 'engine';
  res = validateRenderRecord(engWriter, { format: 'docx', expected: officeExpected });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => /finalMap\.writer/.test(f.detail)));

  // LaTeX record.
  const latex = buildRenderRecord({
    runId: 'req-tex',
    adapter: 'latex-pdf',
    draftSha256: DRAFT_SHA,
    template: { name: 'ppt2book', path: '.workflow/templates/ppt2book.tex', source: 'bundle', sourcePath: 'bundle:templates/ppt2book.tex', sha256: TEMPLATE_SHA },
    candidate: { file: 'textbook.pdf', bytes: 5120, sha256: CAND_SHA },
    sidecar: { sha256: SIDECAR_SHA, source: 'tex-source' },
    finalMap: { sha256: MAP_SHA, writer: 'agent' },
    tool: { name: 'xelatex', command: buildLatexArgv(), exitCode: 0 },
    buildLog: { path: '50_final/build/textbook.log', sha256: LOG_SHA },
    startedAt: FIXED_TIME,
    finishedAt: FIXED_TIME,
  });
  const latexExpected = {
    runId: 'req-tex',
    draftSha256: DRAFT_SHA,
    templateSha256: TEMPLATE_SHA,
    candidate: { file: 'textbook.pdf', sha256: CAND_SHA, bytes: 5120 },
    sidecar: { sha256: SIDECAR_SHA },
    finalMap: { sha256: MAP_SHA, writer: 'agent' },
    buildLogSha256: LOG_SHA,
  };
  res = validateRenderRecord(latex, { format: 'pdf', workflowId: 'faithful-reconstruct', expected: latexExpected });
  assert.equal(res.ok, true, JSON.stringify(res.failures));
  // faithful-reconstruct pdf must use latex-pdf.
  const wrongAdapter = structuredClone(latex);
  wrongAdapter.adapter = 'office-pdf';
  wrongAdapter.sidecar.source = 'skill-pdf';
  res = validateRenderRecord(wrongAdapter, { format: 'pdf', workflowId: 'faithful-reconstruct', expected: { ...latexExpected, finalMap: { ...latexExpected.finalMap, writer: 'agent' } } });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => /faithful-reconstruct|adapter/.test(f.detail)));
  // buildLog hash mismatch / missing when expected.
  res = validateRenderRecord(latex, { format: 'pdf', expected: { ...latexExpected, buildLogSha256: '0'.repeat(64) } });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => /buildLog\.sha256/.test(f.detail)));
  const noLog = structuredClone(latex);
  delete noLog.buildLog;
  res = validateRenderRecord(noLog, { format: 'pdf', expected: latexExpected });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => /缺少 buildLog/.test(f.detail)));
  // latex exitCode 0 required.
  const badExit = structuredClone(latex);
  badExit.tool.exitCode = 1;
  res = validateRenderRecord(badExit, { format: 'pdf', expected: latexExpected });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => /exitCode/.test(f.detail)));
  // office-pdf sidecar allows skill-pdf.
  const officePdf = buildRenderRecord({
    adapter: 'office-pdf',
    draftSha256: DRAFT_SHA,
    template: null,
    candidate: { file: 'deliverable.pdf', bytes: 100, sha256: CAND_SHA },
    sidecar: { sha256: SIDECAR_SHA, source: 'skill-pdf' },
    finalMap: { sha256: MAP_SHA, writer: 'agent' },
    tool: { name: 'pdf-skill', command: 'pdf make', exitCode: 0 },
    notes: { path: '50_final/render-notes.json', sha256: NOTES_SHA },
    startedAt: FIXED_TIME,
    finishedAt: FIXED_TIME,
  });
  res = validateRenderRecord(officePdf, {
    format: 'pdf',
    expected: { draftSha256: DRAFT_SHA, candidate: { file: 'deliverable.pdf', sha256: CAND_SHA, bytes: 100 }, sidecar: { sha256: SIDECAR_SHA }, finalMap: { sha256: MAP_SHA, writer: 'agent' }, notesSha256: NOTES_SHA },
  });
  assert.equal(res.ok, true, JSON.stringify(res.failures));
});

test('TEST-FMT-07 validateRenderRecordFiles: recompute actual draft/candidate/sidecar/final-map/template/log/notes hashes', async (t) => {
  const runDir = makeRunDir(t);
  const draft = '# 草稿\n\n正文。\n';
  const candidate = '# 草稿\n\n正文。\n';
  const sidecar = candidate;
  const finalMap = JSON.stringify({ schemaVersion: 2, kind: 'materials-workflow/final-map', claims: [] });
  const template = 'tpl-bytes';
  const log = 'log content';
  const notes = JSON.stringify({ schemaVersion: 2, kind: 'materials-workflow/render-notes' });
  writeAt(runDir, '30_draft/draft.md', draft);
  writeAt(runDir, '50_final/candidate/deliverable.md', candidate);
  writeAt(runDir, '50_final/deliverable.txt', sidecar);
  writeAt(runDir, '50_final/final-map.json', finalMap);
  writeAt(runDir, '50_final/render-notes.json', notes);
  writeAt(runDir, '.workflow/templates/general-refine.md', template);
  writeAt(runDir, '50_final/build/build.log', log);
  const record = buildRenderRecord({
    runId: 'req-files',
    adapter: 'builtin-md',
    draftSha256: sha256Hex(draft),
    template: { name: 'general-refine', path: '.workflow/templates/general-refine.md', sha256: sha256Hex(template) },
    candidate: { file: 'deliverable.md', bytes: Buffer.byteLength(candidate), sha256: sha256Hex(candidate) },
    sidecar: { sha256: sha256Hex(sidecar), source: 'candidate-text' },
    finalMap: { sha256: sha256Hex(finalMap), writer: 'engine' },
    tool: { name: 'builtin-md', version: '0.2.0' },
    buildLog: { path: '50_final/build/build.log', sha256: sha256Hex(log) },
    startedAt: FIXED_TIME,
    finishedAt: FIXED_TIME,
  });
  let res = await validateRenderRecordFiles({ runDir, record, format: 'md' });
  assert.equal(res.ok, true, JSON.stringify(res.failures));
  assert.equal(res.scope.candidateSha256, sha256Hex(candidate));
  assert.equal(res.scope.sidecarSha256, sha256Hex(sidecar));
  assert.equal(res.scope.finalMapSha256, sha256Hex(finalMap));

  // Tamper candidate -> hash mismatch failure.
  writeAt(runDir, '50_final/candidate/deliverable.md', '# 篡改\n');
  res = await validateRenderRecordFiles({ runDir, record, format: 'md' });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => /candidate\.sha256/.test(f.detail)));

  // Tamper draft -> draft hash mismatch.
  writeAt(runDir, '50_final/candidate/deliverable.md', candidate);
  writeAt(runDir, '30_draft/draft.md', '# 草稿改了\n');
  res = await validateRenderRecordFiles({ runDir, record, format: 'md' });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => /source\.draftSha256/.test(f.detail)));

  // Missing sidecar -> failure.
  writeAt(runDir, '30_draft/draft.md', draft);
  const recordNoSidecar = structuredClone(record);
  recordNoSidecar.sidecar.path = '50_final/nope.txt';
  res = await validateRenderRecordFiles({ runDir, record: recordNoSidecar, format: 'md' });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => /侧车文件不存在/.test(f.detail)));
});

test('TEST-FMT-07 validateAgentRenderArtifacts: candidate + notes (office required) + final-map presence', async (t) => {
  const runDir = makeRunDir(t);
  const docx = buildDocx({ body: wP('候选正文') });
  writeAt(runDir, '50_final/candidate/deliverable.docx', docx);
  writeAt(runDir, '50_final/render-notes.json', JSON.stringify({
    schemaVersion: 2,
    kind: 'materials-workflow/render-notes',
    adapter: 'office-docx',
    tool: { name: 'office-skill', version: '1.0.0', command: 'office render', exitCode: 0 },
  }));
  writeAt(runDir, '50_final/final-map.json', JSON.stringify({ schemaVersion: 2, kind: 'materials-workflow/final-map', candidate: { file: 'deliverable.docx', sha256: sha256Hex(docx) } }));

  let res = await validateAgentRenderArtifacts({ adapter: 'office-docx', runDir, deliverableFile: 'deliverable.docx' });
  assert.equal(res.ok, true, JSON.stringify(res.failures));
  assert.equal(res.candidate.sha256, sha256Hex(docx));
  assert.equal(res.candidate.bytes, docx.length);
  assert.equal(res.notes.adapter, 'office-docx');
  assert.equal(res.notesSha256, sha256Hex(await readFile(path.join(runDir, '50_final/render-notes.json'))));
  assert.equal(res.finalMapSha256, sha256Hex(await readFile(path.join(runDir, '50_final/final-map.json'))));

  const office = await validateOfficeArtifacts({ runDir, format: 'docx', deliverableFile: 'deliverable.docx' });
  assert.equal(office.ok, true, JSON.stringify(office.failures));
  assert.equal(office.adapter, 'office-docx');

  // Missing notes -> RENDER_NOTES_MISSING.
  const run2 = makeRunDir(t);
  writeAt(run2, '50_final/candidate/deliverable.docx', docx);
  writeAt(run2, '50_final/final-map.json', '{}');
  res = await validateAgentRenderArtifacts({ adapter: 'office-docx', runDir: run2, deliverableFile: 'deliverable.docx' });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => f.code === 'RENDER_NOTES_MISSING'));
  // latex-pdf: notes optional but final-map required.
  res = await validateAgentRenderArtifacts({ adapter: 'latex-pdf', runDir: run2, deliverableFile: 'deliverable.pdf' });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => f.code === 'RENDER_RECORD_INVALID' && /候选交付物缺失/.test(f.detail)));
  assert.equal(res.failures.some((f) => f.code === 'RENDER_NOTES_MISSING'), false);
  // Missing final-map.
  const run3 = makeRunDir(t);
  writeAt(run3, '50_final/candidate/deliverable.pdf', '%PDF-1.7 fake');
  res = await validateAgentRenderArtifacts({ adapter: 'latex-pdf', runDir: run3, deliverableFile: 'deliverable.pdf' });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => f.code === 'FINAL_MAP_INVALID'));
});

test('TEST-FMT-07 latex: command construction, fake compile success/failure/timeout, log tail, result validation', async (t) => {
  assert.deepEqual(buildLatexArgv(), [
    '-interaction=nonstopmode',
    '-halt-on-error',
    '-output-directory',
    '50_final/build',
    '50_final/build/textbook.tex',
  ]);
  const cmd = buildLatexCommand({ passes: 2, timeoutMs: 300000 });
  assert.equal(cmd.command, 'xelatex');
  assert.equal(cmd.passes, 2);
  assert.equal(cmd.timeoutMs, 300000);
  assert.equal(sourceDateEpoch('2026-12-30T00:00:00.000Z'), 1798588800);
  assert.equal(sourceDateEpoch('not-a-date'), null);

  // Success: 2 passes, fake xelatex writes log + pdf; env carries SOURCE_DATE_EPOCH.
  const runDir = makeRunDir(t);
  const logText = Array.from({ length: 60 }, (_, i) => `log line ${i + 1}`).join('\n') + '\n';
  const calls = [];
  const okSpawn = fakeSpawn(async (command, args, options) => {
    calls.push({ command, args: [...args], env: options.env, cwd: options.cwd });
    const outDir = path.join(options.cwd, '50_final', 'build');
    mkdirSync(outDir, { recursive: true });
    writeFileSync(path.join(outDir, 'textbook.log'), logText);
    writeFileSync(path.join(outDir, 'textbook.pdf'), '%PDF-1.7 fake textbook\n');
    return { stdout: 'This is XeTeX, output written.\n', stderr: '', exitCode: 0 };
  });
  const result = await compileLatex({
    runDir,
    passes: 2,
    timeoutMs: 5000,
    sourceDateEpoch: sourceDateEpoch('2026-12-30T00:00:00.000Z'),
    spawnImpl: okSpawn,
    now: FIXED_TIME,
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.adapter, 'latex-pdf');
  assert.equal(result.exitCode, 0);
  assert.equal(result.passes.length, 2);
  assert.deepEqual(result.argv, buildLatexArgv());
  assert.equal(calls.length, 2);
  assert.equal(calls[0].command, 'xelatex');
  assert.equal(calls[0].env.SOURCE_DATE_EPOCH, '1798588800');
  assert.equal(calls[0].args[0], '-interaction=nonstopmode');
  assert.equal(result.pdfRel, '50_final/build/textbook.pdf');
  assert.equal(result.buildLog.path, '50_final/build/textbook.log');
  assert.equal(result.buildLog.sha256, sha256Hex(logText));
  assert.equal(result.logTail.length, 40);
  assert.equal(result.logTail[0], 'log line 21');
  assert.equal(result.logTail[39], 'log line 60');
  assert.equal(result.startedAt, FIXED_TIME);
  assert.equal(result.finishedAt, FIXED_TIME);
  const pdfBytes = await readFile(path.join(runDir, '50_final', 'build', 'textbook.pdf'));
  let val = validateLatexResult({ result, pdfBytes });
  assert.equal(val.ok, true, JSON.stringify(val.failures));
  assert.equal(val.scope.exitCode, 0);
  assert.equal(val.scope.passes, 2);
  assert.equal(assertLatexCompiled(result), result);

  // Failure: nonzero exit on pass 1 -> stops, LATEX_COMPILE_FAILED, last 40 log lines, no throw from compileLatex.
  const runFail = makeRunDir(t);
  let failCalls = 0;
  const failSpawn = fakeSpawn(async (command, args, options) => {
    failCalls += 1;
    const outDir = path.join(options.cwd, '50_final', 'build');
    mkdirSync(outDir, { recursive: true });
    const failLog = Array.from({ length: 55 }, (_, i) => `! error line ${i + 1}`).join('\n') + '\n';
    writeFileSync(path.join(outDir, 'textbook.log'), failLog);
    return { stdout: '', stderr: '! LaTeX Error: File `ctexart.cls\' not found.\n', exitCode: 1 };
  });
  const failed = await compileLatex({ runDir: runFail, passes: 2, spawnImpl: failSpawn, now: FIXED_TIME });
  assert.equal(failed.ok, false);
  assert.equal(failed.code, 'LATEX_COMPILE_FAILED');
  assert.equal(failed.reason, 'NONZERO_EXIT');
  assert.equal(failed.exitCode, 1);
  assert.equal(failCalls, 1, 'must not run pass 2 after pass 1 fails');
  assert.equal(failed.passes.length, 1);
  assert.equal(failed.logTail.length, 40);
  assert.equal(failed.logTail[0], '! error line 16');
  assert.equal(failed.logTail[39], '! error line 55');
  assert.throws(() => assertLatexCompiled(failed), (e) => e.code === 'LATEX_COMPILE_FAILED' && /exitCode=1/.test(e.message));
  const err = latexFailureError(failed);
  assert.equal(err.code, 'LATEX_COMPILE_FAILED');
  assert.match(err.hint, /error line 55/);
  val = validateLatexResult({ result: failed, pdfBytes: Buffer.alloc(0) });
  assert.equal(val.ok, false);
  assert.ok(val.failures.some((f) => f.code === 'LATEX_COMPILE_FAILED'));

  // Exit 0 but no PDF written -> still failure (never a fake PDF).
  const runNoPdf = makeRunDir(t);
  const noPdfSpawn = fakeSpawn(async (command, args, options) => {
    const outDir = path.join(options.cwd, '50_final', 'build');
    mkdirSync(outDir, { recursive: true });
    writeFileSync(path.join(outDir, 'textbook.log'), 'no pdf here\n');
    return { stdout: 'done', exitCode: 0 };
  });
  const noPdf = await compileLatex({ runDir: runNoPdf, passes: 1, spawnImpl: noPdfSpawn });
  assert.equal(noPdf.ok, false);
  assert.equal(noPdf.reason, 'PDF_NOT_PRODUCED');
  assert.equal(noPdf.code, 'LATEX_COMPILE_FAILED');

  // Timeout -> LATEX_COMPILE_FAILED with timedOut, killed.
  const runTimeout = makeRunDir(t);
  const hangSpawn = fakeSpawn(() => new Promise(() => {}));
  const timedOut = await compileLatex({ runDir: runTimeout, passes: 1, timeoutMs: 25, spawnImpl: hangSpawn });
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.timedOut, true);
  assert.equal(timedOut.reason, 'TIMEOUT');
  assert.equal(timedOut.code, 'LATEX_COMPILE_FAILED');

  // prepareLatexBuild copies template + image assets, verifies image sha.
  const runPrep = makeRunDir(t);
  writeAt(runPrep, '.workflow/templates/ppt2book.tex', '\\documentclass{ctexart}\n');
  const png = tinyPng('asset');
  writeAt(runPrep, 'extraction/S001/images/a.png', png);
  const prep = await prepareLatexBuild({
    runDir: runPrep,
    template: { snapshotPath: path.join(runPrep, '.workflow', 'templates', 'ppt2book.tex') },
    images: [{ path: 'extraction/S001/images/a.png', sha256: sha256Hex(png) }],
  });
  assert.equal(prep.templatePath, '50_final/build/template.tex');
  assert.equal(prep.templateSha256, sha256Hex('\\documentclass{ctexart}\n'));
  assert.deepEqual(prep.assets, [{ source: 'extraction/S001/images/a.png', path: '50_final/build/assets/a.png', sha256: sha256Hex(png) }]);
  assert.equal(await readFile(path.join(runPrep, '50_final', 'build', 'assets', 'a.png'), 'utf8'), png.toString('utf8'));
  await assert.rejects(
    () => prepareLatexBuild({ runDir: runPrep, images: [{ path: 'extraction/S001/images/a.png', sha256: '0'.repeat(64) }] }),
    (e) => /图片资产哈希不符/.test(e.message),
  );
});

test('TEST-FMT-07 office candidate + latex sidecar clean integration: hidden labels inside binary caught; tex comments also scanned', async (t) => {
  // docx candidate hides an internal tag in a comment; sidecar + clean catch it.
  const docx = buildDocx({
    body: wP('这是干净的成稿正文，内容充分。'),
    comments: `<w:comment w:id="0">${wP('这里藏着【单源】标记')}</w:comment>`,
  });
  const sidecar = sidecarFromOfficeCandidate({ format: 'docx', bytes: docx });
  const clean = cleanArtifact({ format: 'docx', artifact: docx, policy: 'none', externalLinks: 'forbid' });
  assert.equal(clean.ok, false);
  assert.ok(clean.hits.some((h) => h.rule === 'STATUS_BRACKET'), JSON.stringify(clean.hits));
  assert.ok(sidecar.text.includes('【单源】'));
  // clean pptx notes marker.
  const pptx = buildPptx({ slides: [{ body: [pptxTextShape('标题', { phType: 'title' })], notes: '备注里 [[mw:claim/C001]]' }] });
  const pClean = cleanArtifact({ format: 'pptx', artifact: pptx, policy: 'none', externalLinks: 'forbid' });
  assert.equal(pClean.ok, false);
  assert.ok(pClean.hits.some((h) => h.rule === 'INTERNAL_MARKER'));
  // pdf sidecar + tex source: marker only in a tex comment is still caught (no comment exception).
  const tex = '% [[mw:claim/C001]]\n\\begin{document}正文\\end{document}\n';
  const pdfClean = cleanArtifact({ format: 'pdf', sidecarText: '正文干净。', texSource: tex, policy: 'none', externalLinks: 'forbid' });
  assert.equal(pdfClean.ok, false);
  assert.ok(pdfClean.hits.some((h) => h.rule === 'INTERNAL_MARKER' && /^tex:/.test(h.where)), JSON.stringify(pdfClean.hits));
  // Empty pdf sidecar -> clean fails.
  const emptyPdf = cleanArtifact({ format: 'pdf', sidecarText: '   ', policy: 'none', externalLinks: 'forbid' });
  assert.equal(emptyPdf.ok, false);
  assert.ok(emptyPdf.failures.some((f) => f.code === 'CLEAN_SCAN_EMPTY'));
  void t;
});
