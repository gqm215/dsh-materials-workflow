/**
 * Real end-to-end flow drivers for built-in definitions (task-32).
 * Uses the public engine API only; render is performed by the engine Phase 0.
 */

import path from 'node:path';
import { mkdir, copyFile, readFile, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { hashFile } from '../../src/fsx.js';
import {
  OWNER,
  ownerActor,
  makeWorkspace,
  cleanupWorkspace,
  runDirOf,
  readJson,
  readJsonl,
  writeAt,
  nonWsLen,
  fillerParagraphs,
  startBuiltin,
  status,
  mustApprove,
  mustSubmit,
  submit,
  findBlock,
  writeCorpus,
  createProducerTask,
  completeProducerTask,
  markAllUnitsUsed,
  buildTraceRows,
  runIndependentVerification,
  assertPublished,
} from './helpers.mjs';

export const STANDARD_FLOWS = Object.freeze({
  'general-refine': {
    presetId: 'digest-card',
    extractStage: 'extract',
    corpusStage: 'corpus',
    planStage: 'plan',
    planGate: 'confirm-plan',
    draftStage: 'draft',
    draftRel: '30_draft/draft.md',
  },
  'review-guide': {
    presetId: 'review-handbook',
    extractStage: 'extract',
    corpusStage: 'corpus',
    planStage: 'plan',
    planGate: 'confirm-plan',
    draftStage: 'draft',
    draftRel: '30_draft/draft.md',
  },
});

/**
 * Run a general-refine / review-guide style built-in workflow end to end.
 *
 * @param {object} opts
 * @param {string} opts.presetId
 * @param {string} opts.title
 * @param {string|null} [opts.format] override deliverable.format
 * @param {object} [opts.extraRequirement]
 * @param {{heading:string, claimText:string}[]} opts.sections structure order + claim per section
 * @param {number[]} opts.acceptanceClaim 1-based section index (or claim index) per acceptance row
 * @param {number|null} [opts.linkInSection] index of section that gets an external "延伸阅读" link paragraph
 * @param {string} [opts.workflowId] workflow id (default derived from preset)
 */
export async function runStandardFlow({
  presetId,
  title,
  format = null,
  extraRequirement = {},
  sections,
  acceptanceClaim,
  linkInSection = null,
  evidence = 'shallow',
  sources = [],
  workspace = null,
  finalApprove = null,
  prepareOfficeRender = null,
}) {
  const ws = workspace ?? await makeWorkspace(`mw-e2e-${presetId}-`);
  try {
    const t0 = Date.now();
    const mark = (label) => { if (process.env.E2E_TRACE) console.error(`[e2e ${presetId}] ${label} +${Date.now() - t0}ms`); };
    for (const s of sources) {
      // eslint-disable-next-line no-await-in-loop -- deterministic seed order
      await writeAt(ws, `sources/${s.name}`, s.content);
    }
    const start = await startBuiltin(ws, { presetId, title, format, extraRequirement });
    mark('start');
    if (!start.ok) throw new Error(`start failed: ${start.text ?? JSON.stringify(start).slice(0, 800)}`);
    const runId = start.runId;
    const runDir = runDirOf(ws, runId);
    const requirement0 = await readJson(path.join(runDir, '.workflow', 'requirement.json'));
    const workflow = await readJson(path.join(runDir, '.workflow', 'definition.json'));
    const preset = await readJson(path.join(runDir, '.workflow', 'preset.json'));

    // ---- start-side pipeline assertions ----
    const extractionIndex = await readJsonl(path.join(runDir, 'extraction', 'index.jsonl'));
    if (extractionIndex.length === 0) throw new Error('built-in extraction index is empty after start');
    const units = await readJsonl(path.join(runDir, 'units', 'units.jsonl'));
    if (units.length === 0) throw new Error('units were not enumerated at start');
    const coverage0 = await readJson(path.join(runDir, 'ledger', 'coverage.json'));
    if (!coverage0.units.every((u) => u.state === 'pending')) throw new Error('coverage units must start pending');
    const toolchain = await readJson(path.join(runDir, '00_intake', 'toolchain.json'));
    if (toolchain.ok !== true) throw new Error('toolchain preflight not ok after start');
    const tplSnap = await readJson(path.join(runDir, '.workflow', 'templates', 'snapshot.json')).catch(() => null);
    const state0 = await readJson(path.join(runDir, '.workflow', 'state.json'));
    if (tplSnap && state0.hashes.templatesSnapshot !== tplSnap.sha256) throw new Error('templatesSnapshot does not match template snapshot');

    const draftStage = 'draft';
    const draftRel = '30_draft/draft.md';
    const planStage = 'plan';
    const planGate = 'confirm-plan';

    // ---- requirement gate ----
    const reqApproved = await mustApprove(ws, runId, 'confirm-requirement');
    mark('approve-requirement');
    if (reqApproved.currentStage?.id !== 'extract' && reqApproved.view?.currentStage?.id !== 'extract') {
      const st = await status(ws, runId);
      if (st.currentStage.id !== 'extract') throw new Error(`expected extract stage after requirement approval, got ${st.currentStage.id}`);
    }

    // ---- extract stage: brief only (built-in extraction already ran at start; skill hook runs at submit) ----
    const brief = `# 需求简报\n\n${fillerParagraphs('简报', 180).join('\n\n')}\n`;
    await writeAt(runDir, '10_brief/brief.md', brief);
    await mustSubmit(ws, runId, 'extract', '提取与需求简报完成');
    mark('submit-extract');

    // ---- claims from real extraction blocks ----
    const claims = [];
    for (let i = 0; i < sections.length; i += 1) {
      const sec = sections[i];
      // eslint-disable-next-line no-await-in-loop -- deterministic section order
      const block = await findBlock(runDir, 'S001', sec.claimText);
      claims.push({
        id: `C${String(i + 1).padStart(3, '0')}`,
        text: sec.claimText,
        label: '原文事实',
        key: true,
        sources: [{ source: 'S001', anchor: block.anchor, quote: block.text }],
      });
    }

    // ---- corpus stage ----
    await writeCorpus(runDir, { claims, taxonomySeed: '分类对照' });
    await mustSubmit(ws, runId, 'corpus', '语料、主张与冲突台账完成');
    mark('submit-corpus');

    // ---- plan stage + WBS producer task ----
    const planText = `# 执行计划\n\n${fillerParagraphs('计划', 200).join('\n\n')}\n`;
    await writeAt(runDir, '25_plan/plan.md', planText);
    const taskId = await createProducerTask(ws, runId, { stageId: draftStage, artifact: draftRel });
    await mustSubmit(ws, runId, planStage, '计划与 WBS 完成');
    await mustApprove(ws, runId, planGate);
    mark('plan+gate');

    // ---- draft stage (30_draft/draft.md + traceability) ----
    const minChars = requirement0.deliverable.minChars;
    const acceptance = requirement0.acceptance;
    const sectionsWithIds = sections.map((s, i) => ({ ...s, id: `S${i + 1}`, claimId: `C${String(i + 1).padStart(3, '0')}` }));
    const baseParas = sectionsWithIds.map((s, i) => {
      const anchor = claims[i].sources[0].anchor;
      return `${s.claimText}[[mw:claim/${s.claimId}]][[mw:src/S001#${anchor}]]`;
    });
    let current = 0;
    for (let i = 0; i < sectionsWithIds.length; i += 1) {
      current += nonWsLen(`## ${sectionsWithIds[i].heading}`) + nonWsLen(baseParas[i]);
    }
    const remaining = Math.max(0, minChars + 80 - current);
    const perSection = Math.ceil(remaining / sectionsWithIds.length);
    const draftParts = [];
    for (let i = 0; i < sectionsWithIds.length; i += 1) {
      const s = sectionsWithIds[i];
      const fillers = perSection > 0 ? fillerParagraphs(`关于${s.heading}`, perSection) : [];
      const extra = linkInSection === i
        ? ['延伸阅读：可参考[公开学习指南](https://example.org/open-book-guide)了解相关背景与延伸材料。']
        : [];
      draftParts.push([`## ${s.heading}`, baseParas[i], ...fillers, ...extra].join('\n\n'));
    }
    const draft = `# ${title}\n\n${draftParts.join('\n\n')}\n`;
    await writeAt(runDir, draftRel, draft);
    const acceptanceClaimIds = acceptance.map((_, i) => {
      const secIdx = acceptanceClaim[i] ?? i;
      return `C${String(secIdx + 1).padStart(3, '0')}`;
    });
    const traceRows = buildTraceRows({ acceptance, sections: sectionsWithIds, acceptanceClaim: acceptanceClaimIds });
    if (prepareOfficeRender) {
      // The DOCX sidecar is plain extracted text (no markdown `##`); draft rows
      // keep the markdown heading location, final rows use the plain heading.
      for (const row of traceRows) {
        let idx = -1;
        if (row.kind === 'acceptance') idx = Number(String(row.evidence?.[0]?.ref ?? '').replace(/^C/, '')) - 1;
        else if (row.id?.startsWith('S')) idx = Number(row.id.slice(1)) - 1;
        if (idx >= 0 && sectionsWithIds[idx]) row.final = { location: sectionsWithIds[idx].heading };
      }
    }
    const traceDraft = {
      schemaVersion: 2,
      kind: 'materials-workflow/traceability',
      runId,
      rows: traceRows,
    };
    await writeAt(runDir, draftRel.replace('draft.md', 'traceability.json'), JSON.stringify(traceDraft, null, 2) + '\n');

    // post-plan coverage: mark all units used with real claims; complete WBS task
    await markAllUnitsUsed(ws, runId, runDir, 'C001');
    await completeProducerTask(ws, runId, taskId);
    await mustSubmit(ws, runId, draftStage, '草稿与追踪矩阵完成');
    mark('submit-draft');

    // ---- render stage ----
    // builtin-md/html + latex: engine Phase 0 (no candidate pre-written).
    // office: the caller-provided prepareOfficeRender simulates the DSH Office
    // tool/skill writing candidate + render-notes + final-map; the engine then
    // validates them and writes the sidecar/traceability/render.json.
    if (prepareOfficeRender) {
      await prepareOfficeRender({ ws, runId, runDir, requirement: requirement0, workflow, preset, claims, sections: sectionsWithIds, acceptanceClaimIds, draftRel });
      mark('office-render-prepared');
    }
    await mustSubmit(ws, runId, 'render', '引擎内置渲染候选完成');
    mark('submit-render');

    // ---- verify stage: independent non-owner verifier sessions ----
    const verification = await runIndependentVerification(ws, runId, runDir);
    await mustSubmit(ws, runId, 'verify', '独立验证完成');
    mark('submit-verify');

    // ---- final approval → publish (single transaction) ----
    const final = finalApprove ? await finalApprove({ ws, runId }) : await mustApprove(ws, runId, 'approval');
    mark('approve-final');
    if (final.status !== 'completed') throw new Error(`expected completed after final approval, got ${final.status ?? final.text}`);

    const published = await assertPublished(ws, runId, { deliverableFile: requirement0.deliverable.file, evidence });
    mark('published');
    return {
      ws,
      runId,
      runDir,
      requirement: requirement0,
      workflow,
      preset,
      units,
      extractionIndex,
      toolchain,
      claims,
      verification,
      final,
      published,
      stages: await status(ws, runId),
    };
  } catch (err) {
    // keep the workspace on failure for debugging (caller cleans up)
    err.e2eWorkspace = ws;
    throw err;
  }
}

export { OWNER, ownerActor, cleanupWorkspace };

/**
 * faithful-reconstruct + ppt2book E2E on the md fallback (--format md):
 * real pptx source → built-in pptx extraction (slides + image) → unit
 * enumeration (file/slide/image) → outline gate → plan+WBS → write
 * (textbook.md, claims, image-map, traceability) → engine builtin-md render
 * (Phase 0; no LaTeX) → independent verify → final approve → publish.
 */
export async function runFaithfulMdFlow({ title = '信息熵教材', evidence = 'shallow', pdf = false } = {}) {
  const { buildPptx, pptxTextShape, pptxPic, tinyPng } = await import('../unit/helpers/fmt-fixtures.mjs');
  const deck = buildPptx({
    slides: [
      {
        body: [
          pptxTextShape('信息熵基础', { phType: 'title', name: 'Title 1' }),
          pptxTextShape('熵是系统不确定性的度量，信息熵越大表示系统越不确定。', { name: 'Body 1' }),
          pptxPic({ relId: 'rIdImg1', descr: '熵示意图' }),
        ],
        rels: [{ id: 'rIdImg1', target: '../media/entropy.png' }],
      },
      {
        body: [
          pptxTextShape('条件熵与互信息', { phType: 'title', name: 'Title 2' }),
          pptxTextShape('条件熵描述已知另一变量后剩余的不确定性。', { name: 'Body 2' }),
        ],
      },
    ],
    // The md fallback never decodes the picture bytes; the real LaTeX PDF route
    // needs a genuinely valid PNG for xelatex/graphicx (8x8 RGB, valid CRCs).
    media: { 'entropy.png': pdf ? Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAFUlEQVR4nGM8cecDAzbAhFV00EoAAAV2AqRxkcOXAAAAAElFTkSuQmCC', 'base64') : tinyPng('entropy') },
  });
  const ws = await makeWorkspace(pdf ? 'mw-e2e-ppt2book-pdf-' : 'mw-e2e-ppt2book-');
  try {
    const t0 = Date.now();
    const mark = (label) => { if (process.env.E2E_TRACE) console.error(`[e2e ppt2book] ${label} +${Date.now() - t0}ms`); };
    await writeFile(path.join(ws, 'sources', 'deck.pptx'), deck);
    const start = await startBuiltin(ws, { presetId: 'ppt2book', title, format: pdf ? 'pdf' : 'md' });
    if (!start.ok) throw new Error(`start failed: ${start.text ?? JSON.stringify(start).slice(0, 800)}`);
    mark('start');
    const runId = start.runId;
    const runDir = runDirOf(ws, runId);
    const requirement0 = await readJson(path.join(runDir, '.workflow', 'requirement.json'));
    if (requirement0.workflow !== 'faithful-reconstruct') throw new Error(`unexpected workflow ${requirement0.workflow}`);
    if (requirement0.deliverable.format !== (pdf ? 'pdf' : 'md')) throw new Error(`faithful ${pdf ? 'pdf' : 'md fallback'} expected, got ${requirement0.deliverable.format}`);
    if (requirement0.deliverable.structureSource !== 'slide-outline') throw new Error('faithful structureSource must be slide-outline');
    const extractionIndex = await readJsonl(path.join(runDir, 'extraction', 'index.jsonl'));
    if (extractionIndex.length !== 1 || extractionIndex[0].extractor !== 'builtin-pptx') throw new Error('pptx built-in extraction missing at start');
    const units = await readJsonl(path.join(runDir, 'units', 'units.jsonl'));
    for (const t of ['file', 'slide', 'image']) {
      if (!units.some((u) => u.type === t)) throw new Error(`missing ${t} units at start`);
    }
    const toolchain = await readJson(path.join(runDir, '00_intake', 'toolchain.json'));
    if (toolchain.ok !== true || toolchain.requirements?.adapter !== (pdf ? 'latex-pdf' : 'builtin-md')) throw new Error(`faithful ${pdf ? 'latex' : 'md'} preflight not ok`);
    const tplSnap = await readJson(path.join(runDir, '.workflow', 'templates', 'snapshot.json'));
    const state0 = await readJson(path.join(runDir, '.workflow', 'state.json'));
    if (state0.hashes.templatesSnapshot !== tplSnap.sha256) throw new Error('templatesSnapshot mismatch');

    await mustApprove(ws, runId, 'confirm-requirement');
    mark('approve-requirement');

    // ---- extract-outline: brief + outline.json ----
    await writeAt(runDir, '10_brief/brief.md', `# 教材重建简报\n\n${fillerParagraphs('简报', 180).join('\n\n')}\n`);
    const outline = {
      schemaVersion: 2,
      kind: 'materials-workflow/outline',
      runId,
      sections: [
        { sectionId: 'S1', title: '第一章 信息熵基础', slideNos: [1], sourceRefs: [{ source: 'S001', anchor: 'slide.1' }, { source: 'S001', anchor: 'slide.1.img.1' }] },
        { sectionId: 'S2', title: '第二章 条件熵与互信息', slideNos: [2], sourceRefs: [{ source: 'S001', anchor: 'slide.2' }] },
      ],
      unplaced: [],
    };
    await writeAt(runDir, '15_outline/outline.json', JSON.stringify(outline, null, 2) + '\n');
    await mustSubmit(ws, runId, 'extract-outline', '提取与大纲完成');
    mark('submit-extract-outline');

    // ---- plan + WBS ----
    await writeAt(runDir, '25_plan/plan.md', `# 教材重建计划\n\n${fillerParagraphs('计划', 200).join('\n\n')}\n`);
    const taskId = await createProducerTask(ws, runId, { stageId: 'write', artifact: '30_draft/textbook.md', title: '按幻灯片大纲撰写教材正文' });
    await mustSubmit(ws, runId, 'plan', '教材计划与 WBS 完成');
    await mustApprove(ws, runId, 'confirm-plan');
    mark('plan+gate');

    // ---- write: textbook.md + claims + image-map + traceability ----
    const blocks = await readJsonl(path.join(runDir, 'extraction', 'S001', 'blocks.jsonl'));
    const blockOf = (phrase) => {
      const b = blocks.find((x) => typeof x.text === 'string' && x.text.includes(phrase));
      if (!b) throw new Error(`no pptx block contains: ${phrase}`);
      return b;
    };
    const b1 = blockOf('熵是系统不确定性的度量');
    const b2 = blockOf('条件熵描述已知另一变量');
    const claims = [
      { id: 'C001', text: '熵是系统不确定性的度量，信息熵越大表示系统越不确定。', label: '原文事实', key: true, sources: [{ source: 'S001', anchor: b1.anchor, quote: b1.text }] },
      { id: 'C002', text: '条件熵描述已知另一变量后剩余的不确定性。', label: '原文事实', key: true, sources: [{ source: 'S001', anchor: b2.anchor, quote: b2.text }] },
    ];
    const minChars = requirement0.deliverable.minChars;
    const base = [
      `## 第一章 信息熵基础\n\n熵是系统不确定性的度量，信息熵越大表示系统越不确定。[[mw:claim/C001]][[mw:src/S001#${b1.anchor}]]`,
      `## 第二章 条件熵与互信息\n\n条件熵描述已知另一变量后剩余的不确定性。[[mw:claim/C002]][[mw:src/S001#${b2.anchor}]]`,
    ];
    let current = base.reduce((n, p) => n + nonWsLen(p), 0);
    const per = Math.ceil(Math.max(0, minChars + 80 - current) / 2);
    const textbook = `# ${title}\n\n${base[0]}\n\n${fillerParagraphs('第一章', per).join('\n\n')}\n\n${base[1]}\n\n${fillerParagraphs('第二章', per).join('\n\n')}\n`;
    await writeAt(runDir, '30_draft/textbook.md', textbook);
    const sectionsWithIds = [
      { id: 'S1', heading: '第一章 信息熵基础', claimId: 'C001' },
      { id: 'S2', heading: '第二章 条件熵与互信息', claimId: 'C002' },
    ];
    const traceRows = buildTraceRows({
      acceptance: requirement0.acceptance,
      sections: sectionsWithIds,
      acceptanceClaim: ['C001', 'C001', 'C001', 'C002'],
      structureIds: ['S1', 'S2'],
      artifact: '30_draft/textbook.md',
    });
    if (pdf) {
      // pdftotext drops the space between the ctexart section number and the
      // title (and the markdown `##` marker): the draft location stays the
      // markdown heading (for draft traceability-valid), while `final.location`
      // is the actual PDF sidecar heading text so traceability-final can
      // locate it; Phase 0 carries `row.final.location` into the final matrix.
      const pdfLoc = (claimId) => (claimId === 'C001' ? '第一章信息熵基础' : '第二章条件熵与互信息');
      for (const row of traceRows) {
        if (row.kind === 'acceptance') row.final = { location: pdfLoc(row.evidence?.[0]?.ref) };
        else if (row.id === 'S1') row.final = { location: '第一章信息熵基础' };
        else if (row.id === 'S2') row.final = { location: '第二章条件熵与互信息' };
      }
    }
    const traceDraft = {
      schemaVersion: 2,
      kind: 'materials-workflow/traceability',
      runId,
      rows: traceRows,
    };
    await writeAt(runDir, '30_draft/traceability.json', JSON.stringify(traceDraft, null, 2) + '\n');
    const imageRow = extractionIndex[0];
    const img = (imageRow.images ?? [])[0];
    if (!img) throw new Error('pptx extraction produced no image artifact');
    const imgUnit = units.find((u) => u.type === 'image');
    const imageMap = {
      schemaVersion: 2,
      kind: 'materials-workflow/image-map',
      runId,
      placements: [{
        unitId: imgUnit.unitId,
        slideNo: 1,
        imageIndex: 0,
        placement: { section: 'S1', order: 0 },
        mode: 'original',
        asset: { path: img.path, sha256: img.sha256 },
        original: { path: img.path, sha256: img.sha256 },
        annotation: '熵示意图（第 1 页原图）',
      }],
      unplaced: [],
    };
    await writeAt(runDir, '30_draft/image-map.json', JSON.stringify(imageMap, null, 2) + '\n');
    await writeAt(runDir, '20_corpus/claims.jsonl', claims.map((c) => JSON.stringify(c)).join('\n') + '\n');
    await writeAt(runDir, '20_corpus/conflicts.jsonl', '\n');

    await markAllUnitsUsed(ws, runId, runDir, 'C001');
    await completeProducerTask(ws, runId, taskId, '教材正文、图片放置与追踪矩阵完成');
    await mustSubmit(ws, runId, 'write', '教材正文与主张台账完成');
    mark('submit-write');

    // ---- render ----
    if (!pdf) {
      // Engine builtin-md (no pre-written candidate, no LaTeX).
      await mustSubmit(ws, runId, 'render', '引擎内置 Markdown 退路渲染完成');
      mark('submit-render');
      const render = await readJson(path.join(runDir, '50_final', 'render.json'));
      if (render.adapter !== 'builtin-md') throw new Error(`faithful md fallback should use builtin-md, got ${render.adapter}`);
      if (render.source.draftSha256 !== (await hashFileOf(path.join(runDir, '30_draft', 'textbook.md')))) throw new Error('render.json draft hash does not bind 30_draft/textbook.md');
    } else {
      // LaTeX default PDF: agent writes 50_final/build/textbook.tex; the engine
      // runs real xelatex. First render attempt compiles the PDF candidate and
      // fails on the missing agent final-map (candidate hash is produced by the
      // compile, so the agent binds it on the second attempt).
      const imgName = path.basename(img.path);
      const tex = [
        '\\documentclass[UTF8,a4paper,11pt]{ctexart}',
        '\\usepackage[margin=2.4cm]{geometry}',
        '\\usepackage{graphicx}',
        '\\graphicspath{{assets/}}',
        `\\title{${title}}`,
        '\\author{}',
        '\\date{}',
        '\\begin{document}',
        '\\maketitle',
        '\\section{第一章 信息熵基础}',
        '熵是系统不确定性的度量，信息熵越大表示系统越不确定。',
        '\\begin{figure}[htbp]',
        '\\centering',
        `\\includegraphics[width=0.5\\linewidth]{${imgName}}`,
        '\\caption{熵示意图（第 1 页原图）}',
        '\\end{figure}',
        '\\section{第二章 条件熵与互信息}',
        '条件熵描述已知另一变量后剩余的不确定性。',
        '\\end{document}',
        '',
      ].join('\n');
      await writeAt(runDir, '50_final/build/textbook.tex', tex);
      const first = await submit(ws, runId, 'render', 'LaTeX 编译候选（待绑定 final-map）');
      if (first.ok) throw new Error('render unexpectedly passed before agent final-map existed');
      mark('submit-render-attempt1');
      const candidateAbs = path.join(runDir, '50_final', 'candidate', requirement0.deliverable.file);
      let candidateBytes;
      try {
        candidateBytes = await readFile(candidateAbs);
      } catch {
        throw new Error(`LaTeX Phase 0 did not produce candidate ${candidateAbs} before failing on final-map (code=${first.code})`);
      }
      const candSha = await hashFileOf(candidateAbs);
      const sidecar = await readFile(path.join(runDir, '50_final', 'deliverable.txt'), 'utf8');
      const e1 = claims[0].text;
      const e2 = claims[1].text;
      if (!sidecar.includes(e1) || !sidecar.includes(e2)) throw new Error('pdftotext sidecar does not contain the claim sentences; cannot build a truthful final-map');
      const S1 = '第一章信息熵基础';
      const S2 = '第二章条件熵与互信息';
      const finalMap = {
        schemaVersion: 2,
        kind: 'materials-workflow/final-map',
        runId,
        writer: 'agent',
        adapter: 'latex-pdf',
        candidate: { file: requirement0.deliverable.file, sha256: candSha, bytes: candidateBytes.length },
        claims: [
          { claimId: 'C001', section: S1, location: { kind: 'pdf', section: S1, excerpt: e1 } },
          { claimId: 'C002', section: S2, location: { kind: 'pdf', section: S2, excerpt: e2 } },
        ],
        acceptance: [
          { id: 'A1', section: S1, location: { kind: 'pdf', section: S1, excerpt: e1 } },
          { id: 'A2', section: S1, location: { kind: 'pdf', section: S1, excerpt: e1 } },
          { id: 'A3', section: S1, location: { kind: 'pdf', section: S1, excerpt: e1 } },
          { id: 'A4', section: S2, location: { kind: 'pdf', section: S2, excerpt: e2 } },
        ],
        citations: [],
      };
      await writeAt(runDir, '50_final/final-map.json', JSON.stringify(finalMap, null, 2) + '\n');
      await mustSubmit(ws, runId, 'render', 'LaTeX 实际编译与 final-map 绑定完成');
      mark('submit-render');
      const render = await readJson(path.join(runDir, '50_final', 'render.json'));
      if (render.adapter !== 'latex-pdf') throw new Error(`faithful PDF should use latex-pdf, got ${render.adapter}`);
      if (render.tool?.name !== 'xelatex' || render.tool?.exitCode !== 0) throw new Error('render.json must record real xelatex exitCode 0');
      if (render.source.draftSha256 !== (await hashFileOf(path.join(runDir, '30_draft', 'textbook.md')))) throw new Error('render.json draft hash does not bind 30_draft/textbook.md');
      if (render.candidate.sha256 !== candSha) throw new Error(`recompiled candidate hash changed (${render.candidate.sha256} != ${candSha}); final-map would be stale`);
      const pdfHead = candidateBytes.subarray(0, 5).toString('latin1');
      if (!pdfHead.startsWith('%PDF-')) throw new Error(`candidate is not a PDF: ${JSON.stringify(pdfHead)}`);
      const sidecarAfter = await readFile(path.join(runDir, '50_final', 'deliverable.txt'), 'utf8');
      if (!sidecarAfter.includes(e1)) throw new Error('final PDF sidecar does not include the reconstructed text layer');
    }

    const verification = await runIndependentVerification(ws, runId, runDir);
    await mustSubmit(ws, runId, 'verify', '独立验证完成');
    mark('submit-verify');
    const final = await mustApprove(ws, runId, 'approval');
    mark('approve-final');
    if (final.status !== 'completed') throw new Error(`expected completed after final approval, got ${final.status ?? final.text}`);
    const published = await assertPublished(ws, runId, { deliverableFile: requirement0.deliverable.file, evidence });
    mark('published');
    return {
      ws, runId, runDir, requirement: requirement0, units, extractionIndex, toolchain, claims, imageMap,
      verification, final, published, stages: await status(ws, runId),
    };
  } catch (err) {
    err.e2eWorkspace = ws;
    throw err;
  }
}

async function hashFileOf(file) {
  const { hashFile } = await import('../../src/fsx.js');
  return hashFile(file);
}

/**
 * Real Chinese OCR E2E (general-refine + digest-card): the source is a PNG;
 * the agent runs `tesseract ... -l chi_sim` and writes the skill extraction
 * (meta/blocks/normalized + embedded original image); the extract-stage hook
 * registers and hashes it; claims quote the actual OCR text lines; the rest of
 * the pipeline runs with real gates, independent verify, approval and publish.
 */
export async function runOcrFlow({ imagePath, title = 'OCR 中文资料摘要卡', evidence = 'shallow' } = {}) {
  const ws = await makeWorkspace('mw-e2e-ocr-');
  try {
    await writeAt(ws, 'sources/ocr.png', await readFile(imagePath));
    const start = await startBuiltin(ws, { presetId: 'digest-card', title });
    if (!start.ok) throw new Error(`start failed: ${start.text ?? JSON.stringify(start).slice(0, 800)}`);
    const runId = start.runId;
    const runDir = runDirOf(ws, runId);
    const requirement0 = await readJson(path.join(runDir, '.workflow', 'requirement.json'));
    await mustApprove(ws, runId, 'confirm-requirement');

    // ---- real OCR by the agent tool: tesseract + chi_sim ----
    const imgAbs = path.join(ws, 'sources', 'ocr.png');
    const tess = spawnSync('tesseract', [imgAbs, 'stdout', '-l', 'chi_sim', '--psm', '6'], {
      encoding: 'utf8', timeout: 120000, windowsHide: true,
    });
    if (tess.status !== 0) throw new Error(`tesseract failed (exit=${tess.status}): ${cutText(tess.stderr, 500)}`);
    const lines = String(tess.stdout ?? '').replace(/\r/g, '').split('\n').map((s) => s.trim()).filter(Boolean);
    if (lines.length < 4) throw new Error(`real OCR returned only ${lines.length} non-empty line(s): ${JSON.stringify(lines)}`);
    const ocrLines = lines.slice(0, 4);
    const imgSha = await hashFile(imgAbs);
    const extDir = path.join(runDir, 'extraction', 'S001');
    await mkdir(path.join(extDir, 'images'), { recursive: true });
    await copyFile(imgAbs, path.join(extDir, 'images', 'page.png'));
    const blocks = [
      ...ocrLines.map((text, i) => ({ anchor: `p.${i + 1}`, kind: 'text', text })),
      { anchor: 'img.1', kind: 'image', text: 'OCR 源页面原图', image: { path: 'images/page.png', sha256: imgSha } },
    ];
    const meta = {
      schemaVersion: 2,
      kind: 'materials-workflow/extraction-meta',
      sourceId: 'S001',
      extractor: 'skill:ocr',
      tool: { name: 'tesseract', version: (tess.stderr ?? '').match(/tesseract\s+v?([\w.+-]+)/i)?.[1] ?? 'release-machine', command: 'tesseract sources/ocr.png stdout -l chi_sim --psm 6' },
      status: 'ok',
      issues: [],
      stats: { blocks: blocks.length, images: 1 },
      extractedAt: new Date().toISOString(),
    };
    await writeFile(path.join(extDir, 'meta.json'), JSON.stringify(meta, null, 2) + '\n', 'utf8');
    await writeFile(path.join(extDir, 'blocks.jsonl'), blocks.map((b) => JSON.stringify(b)).join('\n') + '\n', 'utf8');
    await writeFile(path.join(extDir, 'normalized.md'), `# OCR 提取正文\n\n${ocrLines.join('\n\n')}\n`, 'utf8');
    await writeAt(runDir, '10_brief/brief.md', `# 需求简报\n\n${fillerParagraphs('OCR 简报', 180).join('\n\n')}\n`);
    await mustSubmit(ws, runId, 'extract', '真实中文 OCR 提取与简报完成');
    const extractionIndex = await readJsonl(path.join(runDir, 'extraction', 'index.jsonl'));
    if (!extractionIndex.some((r) => r.sourceId === 'S001' && r.extractor === 'skill:ocr')) throw new Error(`OCR extraction not registered: ${JSON.stringify(extractionIndex.map((r) => r.extractor))}`);
    const units = await readJsonl(path.join(runDir, 'units', 'units.jsonl'));
    if (!units.some((u) => u.type === 'file' && u.sourceId === 'S001')) throw new Error('OCR source file unit not enumerated');

    // ---- claims quote the ACTUAL OCR text lines ----
    const claims = ocrLines.map((text, i) => ({
      id: `C${String(i + 1).padStart(3, '0')}`, text, label: '原文事实', key: true,
      sources: [{ source: 'S001', anchor: `p.${i + 1}`, quote: text }],
    }));
    await writeCorpus(runDir, { claims, taxonomySeed: 'OCR 语料分类与索引' });
    await mustSubmit(ws, runId, 'corpus', 'OCR 主张台账与分类完成');

    // ---- plan + WBS ----
    await writeAt(runDir, '25_plan/plan.md', `# 执行计划\n\n${fillerParagraphs('OCR 计划', 200).join('\n\n')}\n`);
    const taskId = await createProducerTask(ws, runId, { stageId: 'draft', artifact: '30_draft/draft.md' });
    await mustSubmit(ws, runId, 'plan', '计划与 WBS 完成');
    await mustApprove(ws, runId, 'confirm-plan');

    // ---- draft ----
    const headings = requirement0.deliverable.structure;
    const sectionsWithIds = headings.map((heading, i) => ({ id: `S${i + 1}`, heading, claimId: `C00${i + 1}` }));
    const minChars = requirement0.deliverable.minChars;
    const baseParas = sectionsWithIds.map((s, i) => `${claims[i].text}[[mw:claim/${s.claimId}]][[mw:src/S001#p.${i + 1}]]`);
    let current = 0;
    for (let i = 0; i < sectionsWithIds.length; i += 1) current += nonWsLen(`## ${sectionsWithIds[i].heading}`) + nonWsLen(baseParas[i]);
    const perSection = Math.ceil(Math.max(0, minChars + 80 - current) / sectionsWithIds.length);
    const parts = sectionsWithIds.map((s, i) => [`## ${s.heading}`, baseParas[i], ...fillerParagraphs(`关于${s.heading}`, perSection)].join('\n\n'));
    await writeAt(runDir, '30_draft/draft.md', `# ${title}\n\n${parts.join('\n\n')}\n`);
    const acceptanceClaimIds = requirement0.acceptance.map((_, i) => `C00${(i % 4) + 1}`);
    const traceDraft = {
      schemaVersion: 2, kind: 'materials-workflow/traceability', runId,
      rows: buildTraceRows({ acceptance: requirement0.acceptance, sections: sectionsWithIds, acceptanceClaim: acceptanceClaimIds }),
    };
    await writeAt(runDir, '30_draft/traceability.json', JSON.stringify(traceDraft, null, 2) + '\n');
    await markAllUnitsUsed(ws, runId, runDir, 'C001');
    await completeProducerTask(ws, runId, taskId, 'OCR 摘要卡草稿完成');
    await mustSubmit(ws, runId, 'draft', '草稿与追踪矩阵完成');

    // ---- engine render → independent verify → final approve/publish ----
    await mustSubmit(ws, runId, 'render', '引擎内置渲染候选完成');
    const verification = await runIndependentVerification(ws, runId, runDir);
    await mustSubmit(ws, runId, 'verify', '独立验证完成');
    const final = await mustApprove(ws, runId, 'approval');
    if (final.status !== 'completed') throw new Error(`expected completed after final approval, got ${final.status ?? final.text}`);
    const published = await assertPublished(ws, runId, { deliverableFile: requirement0.deliverable.file, evidence });
    return {
      ws, runId, runDir, requirement: requirement0, ocrLines, claims, units, extractionIndex,
      verification, final, published, stages: await status(ws, runId),
    };
  } catch (err) {
    err.e2eWorkspace = ws;
    throw err;
  }
}

function cutText(s, n) {
  const t = String(s ?? '');
  return t.length > n ? `${t.slice(0, n)}…` : t;
}
