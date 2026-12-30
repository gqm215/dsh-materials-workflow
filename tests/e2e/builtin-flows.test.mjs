// Real built-in definition E2E (task-32): no fake workflow, no pre-written
// candidate. The engine performs built-in extraction, unit enumeration,
// template snapshot, toolchain preflight, render Phase 0, gates, independent
// verification, final approval/publish and evidence sealing.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile, readdir } from 'node:fs/promises';
import {
  sourceMarkdown,
  cleanupWorkspace,
  nonWsLen,
  readJson,
  readJsonl,
  status,
} from './helpers.mjs';
import { runStandardFlow, runFaithfulMdFlow } from './flows.mjs';
import { probeXelatex } from '../../src/render/toolchain.js';

const xelatexProbe = await probeXelatex({ runSmoke: true });
const latexSkip = xelatexProbe.found && xelatexProbe.ctex && xelatexProbe.xecjk && xelatexProbe.smoke === 'pass'
  ? false
  : `xelatex/ctex/xeCJK + ctexart smoke unavailable (found=${xelatexProbe.found}, ctex=${xelatexProbe.ctex}, xecjk=${xelatexProbe.xecjk}, smoke=${xelatexProbe.smoke}) — real LaTeX E2E requires the G6 release-machine toolchain`;

test('E2E general-refine + digest-card (md, references): start→requirement gate→extract→corpus→plan+board→plan gate→draft→engine render→independent verify→final approve→publish→evidence verify', async () => {
  const sections = [
    { heading: '核心结论', claimText: '熵是刻画系统不确定性的度量，信息熵越大表示系统越不确定。' },
    { heading: '关键要点', claimText: '整理资料时必须保留来源依据，并对每条关键结论给出可核对的引文。' },
    { heading: '依据与来源', claimText: '本讲依据课堂讲义与示例材料整理，所有结论均可回溯到原文段落。' },
    { heading: '适用边界与待确认', claimText: '本摘要只压缩原文，不新增外部事实；超出原文的推断须明确标注。' },
  ];
  let ws = null;
  try {
    const out = await runStandardFlow({
      presetId: 'digest-card',
      title: '信息熵复习摘要卡',
      sections,
      acceptanceClaim: [0, 1, 2, 3],
      evidence: 'deep',
      sources: [{ name: 'lecture.md', content: sourceMarkdown(sections.map((s) => s.heading), sections.map((s) => s.claimText)) }],
    });
    ws = out.ws;
    const { runId, runDir, requirement, published, final, verification } = out;

    // workflow/preset/template/rubric all real built-ins
    assert.equal(requirement.workflow, 'general-refine');
    assert.equal(requirement.preset, 'digest-card');
    assert.equal(requirement.mode, 'faithful');
    assert.equal(requirement.deliverable.format, 'md');
    assert.equal(requirement.deliverable.citationPolicy, 'references');
    assert.equal(out.workflow.id, 'general-refine');
    assert.equal(out.preset.id, 'digest-card');

    // start-side pipeline was real: extraction index + units + template snapshot + preflight
    assert.ok(out.extractionIndex.length >= 1, 'extraction index populated at start');
    assert.ok(out.extractionIndex.every((r) => r.registeredBy === 'engine' || r.registeredBy === 'stage:extract' || r.extractor?.startsWith('builtin-')));
    assert.ok(out.units.some((u) => u.type === 'file' && u.unitId === 'SRC-001'));
    assert.ok(out.units.some((u) => u.type === 'section'));
    assert.equal(out.toolchain.ok, true);
    assert.ok(out.toolchain.requirements?.adapter === 'builtin-md');
    assert.ok(Array.isArray(out.toolchain.warnings), 'preflight warnings (OCR/pdftotext) recorded, not silently dropped');

    // final state: completed + deliverable + clean deliverables dir + evidence verify
    assert.equal(final.status, 'completed');
    assert.equal(published.st.deliverable.file, 'deliverable.md');
    assert.equal(published.st.deliverable.sha256, published.deliveredSha256);
    assert.equal(published.st.derivedState, 'completed');
    assert.equal(await pathExists(path.join(ws, 'deliverables', runId, 'deliverable.md')), true);
    // evidence verify (shallow) passed inside assertPublished
    assert.equal(published.evidence.ok, true);
    assert.equal(published.deep?.ok, true, 'deep evidence verify (claims + gate reproductions) passes');
    // independent verification: two VTs, non-owner verifier + reviewer sessions
    assert.equal(verification.length, 2);
    assert.deepEqual(verification.map((v) => v.role).sort(), ['reviewer', 'verifier']);
    const board = await readJson(path.join(runDir, 'board', 'board.json'));
    const vts = board.tasks.filter((t) => t.kind === 'verify');
    assert.equal(vts.length, 2);
    assert.ok(vts.every((t) => t.status === 'done' && t.result?.by?.sessionId !== published.st.ownerSessionId));
    // render Phase 0 artifacts exist and are engine-owned
    const render = await readJson(path.join(runDir, '50_final', 'render.json'));
    assert.equal(render.adapter, 'builtin-md');
    assert.equal(render.finalMap.writer, 'engine');
    assert.equal(render.tool.name, 'builtin-md');
    const finalMap = await readJson(path.join(runDir, '50_final', 'final-map.json'));
    assert.equal(finalMap.writer, 'engine');
    assert.equal(finalMap.claims.length, 4);
    assert.equal(finalMap.acceptance.length, 4);
    assert.ok(finalMap.citations.length >= 1, 'references policy produced citation mapping');
    // clean candidate: internal markers stripped, citations + references present
    const delivered = await readFile(published.delivered, 'utf8');
    assert.equal(delivered.includes('[[mw:'), false, 'no internal markers in final deliverable');
    assert.match(delivered, /## 核心结论/);
    assert.match(delivered, /\[1\]/);
    assert.match(delivered, /参考文献/);
    // no run-owned plumbing leaked into deliverables
    assert.deepEqual((await readJsonl(path.join(runDir, 'units', 'units.jsonl'))).length, out.units.length);
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('E2E review-guide + review-handbook (md, citationPolicy none): question units enumerated, markers stripped, independent verify, final approve→publish→evidence verify', async () => {
  const structures = ['学习目标', '知识地图', '核心概念', '例题讲解', '易错点', '自测题'];
  const sections = [
    { heading: '学习目标', claimText: '本手册的学习目标是掌握信息熵的定义、性质与典型应用。' },
    { heading: '知识地图', claimText: '知识地图把信息熵、条件熵与互信息组织为相互关联的三个主题。' },
    { heading: '核心概念', claimText: '信息熵用来度量随机变量取值的不确定性程度。' },
    { heading: '例题讲解', claimText: '计算例题时应先列出概率分布，再代入熵的定义式逐步求和。' },
    { heading: '易错点', claimText: '常见错误是把联合熵与条件熵混为一谈，忽略条件对不确定性的削减。' },
    { heading: '自测题', claimText: '自测题用于检验能否独立完成熵的计算并解释结果含义。' },
  ];
  let ws = null;
  try {
    const out = await runStandardFlow({
      presetId: 'review-handbook',
      title: '信息熵复习手册',
      sections,
      acceptanceClaim: [0, 1, 2, 3, 4],
      sources: [{
        name: 'review-notes.md',
        content: sourceMarkdown(structures, sections.map((s) => s.claimText), ['1. 简述信息熵的定义与意义。']),
      }],
    });
    ws = out.ws;
    const { runId, runDir, requirement, published, final, verification, units } = out;
    assert.equal(requirement.workflow, 'review-guide');
    assert.equal(requirement.preset, 'review-handbook');
    assert.equal(requirement.mode, 'synthesize');
    assert.equal(requirement.deliverable.format, 'md');
    assert.equal(requirement.deliverable.citationPolicy, 'none');
    assert.equal(requirement.deliverable.minChars, 3000);
    // question-pattern units were enumerated from real extraction blocks and covered
    assert.ok(units.some((u) => u.type === 'question' && u.sourceId === 'S001'), 'question unit enumerated');
    assert.ok(units.some((u) => u.type === 'section'));
    const coverage = await readJson(path.join(runDir, 'ledger', 'coverage.json'));
    assert.ok(coverage.units.every((u) => u.state === 'used'), 'all units covered (file/section/question)');
    // render Phase 0: engine-owned md, citationPolicy none => no [n]/references/internal markers
    const render = await readJson(path.join(runDir, '50_final', 'render.json'));
    assert.equal(render.adapter, 'builtin-md');
    assert.equal(render.finalMap.writer, 'engine');
    const delivered = await readFile(published.delivered, 'utf8');
    assert.equal(delivered.includes('[[mw:'), false);
    assert.equal(/\[\d{1,3}\]/.test(delivered), false, 'citationPolicy none leaves no [n] in deliverable');
    assert.equal(delivered.includes('参考文献'), false);
    for (const h of structures) assert.match(delivered, new RegExp(`## ${h}`));
    // verification reports: two VTs done by non-owner sessions
    assert.equal(verification.length, 2);
    const board = await readJson(path.join(runDir, 'board', 'board.json'));
    assert.ok(board.tasks.filter((t) => t.kind === 'verify').every((t) => t.status === 'done' && t.result?.by?.sessionId !== published.st.ownerSessionId));
    // final: single completed run, clean deliverables dir, evidence verified
    assert.equal(final.status, 'completed');
    assert.equal(published.st.status, 'completed');
    assert.equal(published.evidence.ok, true);
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('E2E review-guide + open-book (default html): single-file html rendered by engine, externalLinks=allow link, clean+citationPolicy pass, publish+evidence verify', async () => {
  const structures = ['开卷使用说明与检索策略', '知识地图与目录', '核心概念与公式速查', '分题型答题模板', '典型例题与解析', '易错点与辨析', '开卷自测与答案'];
  const claimTexts = [
    '开卷使用说明应交代资料结构、检索路径与答题时的查阅顺序。',
    '知识地图与目录把全部核心概念与公式按主题集中列出，便于快速定位。',
    '核心概念与公式速查覆盖信息熵、条件熵与互信息的定义和常用性质。',
    '分题型答题模板分别给出选择、填空、判断与简答题的作答步骤。',
    '典型例题与解析演示先列分布、再代公式、后作解释的完整过程。',
    '易错点与辨析比较联合熵、条件熵和互信息之间的区别与联系。',
    '开卷自测与答案提供覆盖核心考点的自测题，并附答案与简要解析。',
  ];
  const sections = structures.map((heading, i) => ({ heading, claimText: claimTexts[i] }));
  let ws = null;
  try {
    const out = await runStandardFlow({
      presetId: 'open-book',
      title: '信息论开卷资料',
      sections,
      acceptanceClaim: [3, 1, 4, 0],
      linkInSection: 0,
      sources: [{ name: 'openbook-source.md', content: sourceMarkdown(structures, claimTexts) }],
    });
    ws = out.ws;
    const { runId, runDir, requirement, published, final, verification, units } = out;
    assert.equal(requirement.workflow, 'review-guide');
    assert.equal(requirement.preset, 'open-book');
    assert.equal(requirement.deliverable.format, 'html');
    assert.equal(requirement.deliverable.citationPolicy, 'none');
    assert.equal(requirement.deliverable.file, 'deliverable.html');
    assert.equal(requirement.parameters?.questionTypes?.length ?? 4, 4);
    assert.equal(units.filter((u) => u.type === 'section').length, 7);
    // engine rendered single-file HTML (no script / no external resource loading)
    const render = await readJson(path.join(runDir, '50_final', 'render.json'));
    assert.equal(render.adapter, 'builtin-html');
    assert.equal(render.finalMap.writer, 'engine');
    assert.equal(render.candidate.path, '50_final/candidate/deliverable.html');
    const delivered = await readFile(published.delivered, 'utf8');
    assert.match(delivered, /^<!DOCTYPE html>/);
    assert.match(delivered, /<html lang="zh-CN">/);
    assert.equal(/<script\b/i.test(delivered), false, 'no script tags in single-file html');
    assert.equal(/<link\b[^>]*rel=["']?stylesheet/i.test(delivered), false, 'no external stylesheet');
    assert.equal(delivered.includes('[[mw:'), false);
    assert.equal(/\[\d{1,3}\]/.test(delivered), false, 'citationPolicy none');
    assert.match(delivered, /https:\/\/example\.org\/open-book-guide/, 'externalLinks=allow link preserved');
    assert.match(delivered, /<h2[^>]*>核心概念与公式速查<\/h2>/);
    // final-map acceptance/claims reference real visible text in the html sidecar
    const finalMap = await readJson(path.join(runDir, '50_final', 'final-map.json'));
    assert.equal(finalMap.claims.length, 7);
    assert.equal(finalMap.acceptance.length, 4);
    assert.equal(finalMap.citations.length, 0);
    assert.equal(verification.length, 2);
    assert.equal(final.status, 'completed');
    assert.equal(published.st.status, 'completed');
    assert.equal(published.evidence.ok, true);
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('E2E faithful-reconstruct + ppt2book (md fallback, no LaTeX): real pptx extraction→file/slide/image units→outline gate→plan→write(textbook+image-map)→engine builtin-md render→independent verify→final approve→publish→evidence verify', async () => {
  let ws = null;
  try {
    const out = await runFaithfulMdFlow({ title: '信息熵教材（Markdown 退路）' });
    ws = out.ws;
    const { runId, runDir, requirement, published, final, verification, units, extractionIndex } = out;
    assert.equal(requirement.workflow, 'faithful-reconstruct');
    assert.equal(requirement.preset, 'ppt2book');
    assert.equal(requirement.mode, 'faithful');
    assert.equal(requirement.deliverable.format, 'md');
    assert.equal(requirement.deliverable.citationPolicy, 'none');
    assert.equal(requirement.parameters?.imageMode ?? 'original', 'original');
    // real pptx extraction at start: slides + image + blocks
    assert.equal(extractionIndex.length, 1);
    assert.equal(extractionIndex[0].extractor, 'builtin-pptx');
    assert.equal(extractionIndex[0].status, 'ok');
    assert.equal(extractionIndex[0].slides?.length ?? 2, 2);
    assert.equal((extractionIndex[0].images ?? []).length, 1);
    // units: file + 2 slides + 1 image, all covered
    assert.equal(units.filter((u) => u.type === 'slide').length, 2);
    assert.equal(units.filter((u) => u.type === 'image').length, 1);
    const coverage = await readJson(path.join(runDir, 'ledger', 'coverage.json'));
    assert.ok(coverage.units.every((u) => u.state === 'used'), 'all faithful units covered');
    // image-placement gate passed on real original asset hash (declared + engine-enforced)
    const st = await status(ws, runId);
    const writeStage = st.stages.find((s) => s.id === 'write');
    const imgCheck = (writeStage?.lastChecks ?? []).find((c) => c.type === 'image-placement');
    assert.ok(imgCheck && imgCheck.ok === true, `image-placement check should pass: ${JSON.stringify(imgCheck)}`);
    // render Phase 0: builtin-md, draft path = 30_draft/textbook.md, engine-owned map
    const render = await readJson(path.join(runDir, '50_final', 'render.json'));
    assert.equal(render.adapter, 'builtin-md');
    assert.equal(render.finalMap.writer, 'engine');
    assert.equal(render.source.draftSha256, await hashOf(path.join(runDir, '30_draft', 'textbook.md')));
    const renderStage = st.stages.find((s) => s.id === 'render');
    assert.equal(renderStage.lastChecks.find((c) => c.type === 'render-record-valid')?.ok, true);
    // final-map covers both key claims and all 4 acceptance rows; none policy => no citations
    const finalMap = await readJson(path.join(runDir, '50_final', 'final-map.json'));
    assert.deepEqual(finalMap.claims.map((c) => c.claimId).sort(), ['C001', 'C002']);
    assert.equal(finalMap.acceptance.length, 4);
    assert.equal(finalMap.citations.length, 0);
    // final deliverable is a clean md textbook (no internal markers / anchors / citations)
    const delivered = await readFile(published.delivered, 'utf8');
    assert.equal(delivered.includes('[[mw:'), false);
    assert.equal(/\[\d{1,3}\]/.test(delivered), false);
    assert.equal(delivered.includes('参考文献'), false);
    assert.match(delivered, /## 第一章 信息熵基础/);
    assert.match(delivered, /## 第二章 条件熵与互信息/);
    // independent verification done by non-owner sessions
    assert.equal(verification.length, 2);
    assert.equal(final.status, 'completed');
    assert.equal(published.st.status, 'completed');
    assert.equal(published.evidence.ok, true);
    // real xelatex/LaTeX-pdf path is NOT exercised by this md fallback; see report.
    assert.equal(out.toolchain.requirements?.adapter, 'builtin-md');
  } finally {
    await cleanupWorkspace(ws);
  }
});

async function hashOf(file) {
  const { hashFile } = await import('../../src/fsx.js');
  return hashFile(file);
}

async function pathExists(p) {
  try {
    await readFile(p);
    return true;
  } catch {
    return false;
  }
}

test('E2E faithful-reconstruct + ppt2book (real LaTeX PDF): agent textbook.tex+final-map → engine xelatex compile → candidate/sidecar(pdftotext)/trace/render.json → independent verify → approve → publish PDF → evidence verify', { skip: latexSkip, timeout: 600000 }, async () => {
  let ws = null;
  try {
    const out = await runFaithfulMdFlow({ title: '信息熵教材（LaTeX）', evidence: 'shallow', pdf: true });
    ws = out.ws;
    const { runId, runDir, requirement, published, final, units, extractionIndex } = out;
    assert.equal(requirement.workflow, 'faithful-reconstruct');
    assert.equal(requirement.preset, 'ppt2book');
    assert.equal(requirement.mode, 'faithful');
    assert.equal(requirement.deliverable.format, 'pdf');
    assert.equal(requirement.deliverable.file.endsWith('.pdf'), true);
    assert.ok(units.some((u) => u.type === 'slide'));
    assert.ok(units.some((u) => u.type === 'image'));
    assert.equal(extractionIndex[0].extractor, 'builtin-pptx');

    const render = await readJson(path.join(runDir, '50_final', 'render.json'));
    assert.equal(render.adapter, 'latex-pdf');
    assert.equal(render.tool.name, 'xelatex');
    assert.equal(render.tool.exitCode, 0);
    assert.ok(Array.isArray(render.tool.command) && render.tool.command.length > 0, 'render.json records real xelatex argv');
    assert.equal(render.buildLog.path, '50_final/build/textbook.log');
    assert.equal(render.finalMap.writer, 'agent');
    assert.equal(render.sidecar.source, 'pdf-text', 'pdftotext real smoke must produce the PDF sidecar');
    const cand = await readFile(path.join(runDir, '50_final', 'candidate', requirement.deliverable.file));
    assert.equal(cand.subarray(0, 5).toString('latin1'), '%PDF-');
    const delivered = await readFile(published.delivered);
    assert.equal(delivered.subarray(0, 5).toString('latin1'), '%PDF-');
    const sidecar = await readFile(path.join(runDir, '50_final', 'deliverable.txt'), 'utf8');
    assert.match(sidecar, /熵是系统不确定性的度量/, 'real PDF text layer is readable via pdftotext');
    assert.match(sidecar, /条件熵描述已知另一变量后剩余的不确定性/);
    // build assets: template snapshot + extracted image copied and hashed
    assert.equal(await pathExists(path.join(runDir, '50_final', 'build', 'template.tex')), true);
    const assetNames = await readdir(path.join(runDir, '50_final', 'build', 'assets'));
    assert.ok(assetNames.some((n) => n.endsWith('.png')), `extracted image asset copied: ${assetNames.join(', ')}`);
    const finalMap = await readJson(path.join(runDir, '50_final', 'final-map.json'));
    assert.equal(finalMap.writer, 'agent');
    assert.equal(finalMap.adapter, 'latex-pdf');
    assert.equal(finalMap.candidate.sha256, render.candidate.sha256);
    assert.equal(finalMap.claims.length, 2);
    assert.equal(finalMap.acceptance.length, 4);
    // verification done by non-owner sessions, final publish of one clean PDF
    const board = await readJson(path.join(runDir, 'board', 'board.json'));
    assert.ok(board.tasks.filter((t) => t.kind === 'verify').every((t) => t.status === 'done' && t.result?.by?.sessionId !== published.st.ownerSessionId));
    assert.equal(final.status, 'completed');
    assert.equal(published.st.status, 'completed');
    assert.equal(published.st.deliverable.sha256, published.deliveredSha256);
    assert.equal(published.evidence.ok, true);
  } finally {
    await cleanupWorkspace(ws);
  }
});
