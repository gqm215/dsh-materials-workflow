/**
 * Render stage Phase 0 (task-32 / spec §4.4.1, §9.4, §9.7).
 *
 * For builtin-md / builtin-html deliverables the ENGINE performs the slow
 * render OUTSIDE the run lock (draft + template snapshot → candidate + sidecar,
 * engine-owned final-map, final traceability, render.json). The submission then
 * re-checks/commits under the lock (artifact-stability diff + gates).
 *
 * latex-pdf: the agent writes `50_final/build/textbook.tex` + final-map; the
 * engine copies the template/assets, runs xelatex (real compile, never faked),
 * builds the PDF candidate/sidecar/final traceability and writes render.json.
 * Office formats remain agent-authored: this function skips them
 * (`{handled:false}`) and never fakes success for those adapters.
 */

import path from 'node:path';
import { readFile, mkdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { writeFileAtomic, writeJsonAtomic, hashFile, readJsonIfExists, jsonText } from '../fsx.js';
import { nowIso } from '../time.js';
import { MaterialsError } from '../errors.js';
import {
  resolveAdapter,
  isOfficeAdapter,
  adapterFormat,
  buildRenderRecord,
  templateRecord,
  templateExtFor,
  renderMarkdownDocument,
  renderHtmlDocument,
  buildMapForRender,
  validateAgentRenderArtifacts,
  sidecarFromOfficeCandidate,
  sha256Hex,
  prepareLatexBuild,
  compileLatex,
  choosePdfSidecar,
  sourceDateEpoch,
  latexFailureError,
} from '../render/index.js';
import { resolveDraftRel } from './clean-eval.js';
import { parseManifest } from './sources.js';

function renderErr(code, message, details) {
  return new MaterialsError(code, { message, ...(details ? { details } : {}) });
}

/**
 * Phase 0 runs outside the run lock (slow render/compile). Before writing any
 * engine-owned 50_final outputs, re-check that the run is still active at the
 * exact revision/stage this submission was validated against. A late/concurrent
 * submission that lost the race must abort here and never overwrite a winner's
 * candidate/sidecar/trace/render.json (the Phase-B lock re-checks + commits).
 */
async function assertPhase0StillCurrent(dir, expectedRevision, expectedStage) {
  if (expectedRevision === null || expectedRevision === undefined) return;
  const st = await readJsonIfExists(path.join(dir, '.workflow', 'state.json')).catch(() => null);
  if (!st || typeof st !== 'object') throw renderErr('STALE_STATE', '渲染 Phase 0 期间无法读取运行状态，放弃写入产物');
  const cur = st.stages?.[st.currentStageIndex];
  if (st.status !== 'active' || st.revision !== expectedRevision || (expectedStage !== null && expectedStage !== undefined && cur?.id !== expectedStage)) {
    throw renderErr('STALE_STATE', `渲染 Phase 0 期间 run 已变化（当前 status=${st.status}, revision=${st.revision}, stage=${cur?.id ?? '?'}；本次基于 revision=${expectedRevision}, stage=${expectedStage}），放弃写入产物`, {
      expectedRevision, actualRevision: st.revision, expectedStage, actualStage: cur?.id ?? null, status: st.status,
    });
  }
}

/**
 * @param {object} args
 * @param {string} args.runDir
 * @param {object} args.state
 * @param {object} args.stageDef
 * @param {object} args.requirement
 * @param {object} args.workflow
 * @param {object} args.preset
 * @param {() => Date} [args.clock]
 * @returns {Promise<{handled:boolean, adapter:string, skipped?:boolean, candidateRel?:string, candidateSha256?:string}>}
 */
export async function runRenderPhase0({ runDir, state, stageDef, requirement, workflow, preset, clock, expectedRevision = null, expectedStage = null } = {}) {
  const dir = path.resolve(runDir);
  const format = requirement?.deliverable?.format ?? null;
  const adapter = resolveAdapter({ format, workflow, preset });
  if (isOfficeAdapter(adapter)) {
    // Office (docx/pptx/pdf): candidate, render-notes and final-map are
    // agent-authored; the engine validates them, builds the sidecar and final
    // traceability, and writes render.json. Never fabricates a candidate.
    return runOfficePhase0({ dir, state, stageDef, requirement, workflow, preset, clock, adapter, expectedRevision, expectedStage });
  }
  if (adapter !== 'builtin-md' && adapter !== 'builtin-html' && adapter !== 'latex-pdf') {
    return { handled: false, adapter, skipped: true };
  }
  // Engine rendering is driven by the startup template snapshot. Runs without
  // a template (e.g. custom workflows that declare no template) keep the
  // agent-authored candidate path: Phase 0 does nothing and the normal
  // render-record / clean gates validate whatever candidate was produced.
  // Nothing is ever faked: a missing candidate still fails closed.
  const snapshotMeta = await readJsonIfExists(path.join(dir, '.workflow', 'templates', 'snapshot.json')).catch(() => null);
  if (!snapshotMeta || typeof snapshotMeta !== 'object' || typeof snapshotMeta.snapshotRel !== 'string') {
    return { handled: false, adapter, skipped: true, reason: 'no-template-snapshot' };
  }
  const startedAt = nowIso(clock);
  const draftRel = resolveDraftRel({ workflow, stageDef, requirement });
  const draftAbs = path.join(dir, ...draftRel.split('/'));
  let draft;
  try {
    draft = await readFile(draftAbs, 'utf8');
  } catch (err) {
    throw renderErr('FILE_MISSING', `渲染 Phase 0 无法读取草稿 ${draftRel}：${err?.message ?? String(err)}`, { draftRel });
  }
  let draftSha;
  try {
    draftSha = await hashFile(draftAbs);
  } catch (err) {
    throw renderErr('FILE_MISSING', `渲染 Phase 0 无法哈希草稿 ${draftRel}`, { draftRel });
  }

  const name = snapshotMeta.name
    ?? requirement?.template?.name
    ?? preset?.template?.name
    ?? workflow?.templates?.default
    ?? null;
  const ext = snapshotMeta.ext ?? templateExtFor(format);
  const tplRel = snapshotMeta.snapshotRel;
  const tplAbs = path.join(dir, ...tplRel.split('/'));
  let tplContent;
  try {
    tplContent = await readFile(tplAbs, 'utf8');
  } catch (err) {
    throw renderErr('TEMPLATE_MISSING', `启动模板快照缺失：${tplRel}（应在 start 阶段快照；${err?.message ?? String(err)}）`, { template: tplRel });
  }
  const tplSha = sha256Hex(tplContent);
  const template = { name, snapshotRel: tplRel, sha256: tplSha, source: null, sourcePathRel: null };
  const renderTemplate = { ...template, content: tplContent };

  const citationPolicy = requirement?.deliverable?.citationPolicy ?? 'references';
  const externalLinks = preset?.externalLinks ?? workflow?.externalLinks ?? 'forbid';

  if (adapter === 'latex-pdf') {
    return runLatexPhase0({ dir, state, requirement, candidateFileHint: requirement?.deliverable?.file, draftRel, draftSha, template, tplAbs, tplContent, clock, expectedRevision, expectedStage });
  }

  // Reference list human titles come from the frozen manifest (file basename),
  // never the bare internal source id (S### is forbidden syntax in deliverables).
  let manifestSources = [];
  try {
    manifestSources = parseManifest(await readFile(path.join(dir, '00_intake', 'manifest.jsonl'), 'utf8'));
  } catch {
    manifestSources = [];
  }
  const vars = {
    title: requirement?.title ?? '',
    audience: requirement?.audience ?? '',
    language: requirement?.language ?? '',
    presetTitle: preset?.title ?? workflow?.title ?? '',
    depth: requirement?.depth ?? '',
    granularity: requirement?.granularity ?? '',
    date: String(requirement?.createdAt ?? nowIso(clock)).slice(0, 10),
  };
  const renderArgs = {
    draft,
    template: renderTemplate,
    templateName: name,
    vars,
    citationPolicy,
    externalLinks,
    sources: manifestSources,
    title: requirement?.title ?? '',
  };
  const render = adapter === 'builtin-html' ? renderHtmlDocument(renderArgs) : renderMarkdownDocument(renderArgs);

  // ---- candidate + sidecar ----
  const candidateFile = requirement?.deliverable?.file;
  if (typeof candidateFile !== 'string' || candidateFile.length === 0) {
    throw renderErr('INVALID_ARGUMENT', '渲染 Phase 0 缺少 requirement.deliverable.file');
  }
  const candidateRel = `50_final/candidate/${candidateFile}`;
  const candAbs = path.join(dir, '50_final', 'candidate', candidateFile);
  await assertPhase0StillCurrent(dir, expectedRevision, expectedStage);
  await mkdir(path.dirname(candAbs), { recursive: true });
  const candBytes = Buffer.byteLength(render.content, 'utf8');
  await writeFileAtomic(candAbs, render.content);
  const candSha = sha256Hex(render.content);
  await mkdir(path.join(dir, '50_final'), { recursive: true });
  await writeFileAtomic(path.join(dir, '50_final', 'deliverable.txt'), render.sidecarText);

  // ---- final traceability: draft rows + final:{artifact, location} ----
  const draftTrace = await readJsonIfExists(path.join(dir, '30_draft', 'traceability.json')).catch(() => null);
  if (!draftTrace || !Array.isArray(draftTrace.rows)) {
    throw renderErr('TRACEABILITY_INVALID', '30_draft/traceability.json 缺失或缺少 rows，无法生成 50_final/traceability.json（引擎不伪造最终追踪）');
  }
  const sidecarNorm = render.sidecarText;
  const finalTrace = {
    schemaVersion: 2,
    kind: 'materials-workflow/traceability',
    runId: state?.runId ?? null,
    rows: draftTrace.rows.map((row) => {
      if (!row || typeof row !== 'object') return row;
      const location = row.final?.location ?? row.location;
      return {
        ...row,
        final: {
          artifact: candidateFile,
          location,
          ...(row.excerpt !== undefined ? { excerpt: row.excerpt } : {}),
        },
      };
    }),
  };
  // The traceability validator itself decides whether each final.location is
  // locatable in the sidecar; Phase 0 only writes the deterministic matrix.
  void sidecarNorm;
  await writeJsonAtomic(path.join(dir, '50_final', 'traceability.json'), finalTrace);

  // ---- engine final-map (throws KEY_CLAIM_LOCATION_MISSING when unlocatable) ----
  const finalMap = buildMapForRender({
    render,
    runId: state?.runId ?? null,
    candidateFile,
    traceability: finalTrace,
  });
  await writeJsonAtomic(path.join(dir, '50_final', 'final-map.json'), finalMap);
  const finalMapSha = sha256Hex(jsonText(finalMap));

  // ---- render.json (engine record) ----
  const finishedAt = nowIso(clock);
  const record = buildRenderRecord({
    runId: state?.runId,
    adapter,
    draftSha256: draftSha,
    template: templateRecord({ found: true, ...template }),
    candidate: { file: candidateFile, bytes: candBytes, sha256: candSha },
    sidecar: { text: render.sidecarText, source: 'candidate-text' },
    finalMap: { sha256: finalMapSha, writer: 'engine' },
    tool: { name: adapter, version: '0.2.0' },
    startedAt,
    finishedAt,
  });
  await writeJsonAtomic(path.join(dir, '50_final', 'render.json'), record);

  return {
    handled: true,
    adapter,
    candidateRel,
    candidateSha256: candSha,
    sidecarSha256: sha256Hex(render.sidecarText),
    finalMapSha256: finalMapSha,
    templateSha256: tplSha,
    draftRel,
  };
}

function runPdftotext(pdfPath) {
  try {
    const pt = spawnSync('pdftotext', ['-enc', 'UTF-8', '-nopgbrk', pdfPath, '-'], {
      encoding: 'utf8', timeout: 30000, windowsHide: true, maxBuffer: 32 * 1024 * 1024,
    });
    if (pt.status === 0 && typeof pt.stdout === 'string' && pt.stdout.trim() !== '') return pt.stdout;
  } catch {
    /* missing pdftotext: caller falls back */
  }
  return null;
}

/**
 * Office Phase 0: validate the agent's candidate + mandatory render-notes +
 * final-map (built by the DSH Office tools/skills), derive the sidecar from
 * the real candidate bytes (docx/pptx built-in extraction, pdf pdftotext or
 * agent skill-pdf text), write the final traceability matrix and render.json.
 */
async function runOfficePhase0({ dir, state, stageDef, requirement, workflow, preset, clock, adapter, expectedRevision = null, expectedStage = null }) {
  const format = adapterFormat(adapter);
  const candidateFile = requirement?.deliverable?.file;
  if (typeof candidateFile !== 'string' || candidateFile.length === 0) {
    throw renderErr('INVALID_ARGUMENT', 'Office Phase 0 缺少 requirement.deliverable.file');
  }
  const draftRel = resolveDraftRel({ workflow, stageDef, requirement });
  const draftAbs = path.join(dir, ...draftRel.split('/'));
  let draftSha;
  try {
    draftSha = await hashFile(draftAbs);
  } catch (err) {
    throw renderErr('FILE_MISSING', `Office 渲染需要草稿 ${draftRel} 绑定哈希：${err?.message ?? String(err)}`, { draftRel });
  }
  const res = await validateAgentRenderArtifacts({ adapter, runDir: dir, deliverableFile: candidateFile });
  if (!res.ok) {
    const first = res.failures[0] ?? { code: 'RENDER_RECORD_INVALID', detail: 'Office 渲染产物校验失败' };
    throw renderErr(first.code ?? 'RENDER_RECORD_INVALID', `Office 渲染产物校验失败：${res.failures.map((f) => f.detail).join('；')}`, { failures: res.failures });
  }
  if (!res.candidate) throw renderErr('RENDER_RECORD_INVALID', `Office 候选缺失：50_final/candidate/${candidateFile}`);
  const candidateRel = res.candidate.path;
  const candidateAbs = path.join(dir, ...candidateRel.split('/'));
  let sidecar;
  if (format === 'pdf') {
    const pdftotextText = runPdftotext(candidateAbs);
    let skillPdfText;
    try {
      skillPdfText = await readFile(path.join(dir, '50_final', 'deliverable.txt'), 'utf8');
    } catch {
      skillPdfText = undefined;
    }
    sidecar = choosePdfSidecar({ pdfAdapter: 'office', pdftotextText: pdftotextText ?? undefined, skillPdfText });
    if (!sidecar || sidecar.text.trim() === '') {
      throw renderErr('RENDER_SCAN_EMPTY', 'Office PDF 侧车为空：需要 pdftotext 可用或 agent 提供 50_final/deliverable.txt');
    }
  } else {
    sidecar = sidecarFromOfficeCandidate({ format, bytes: res.candidate.data });
  }
  await assertPhase0StillCurrent(dir, expectedRevision, expectedStage);
  await mkdir(path.join(dir, '50_final'), { recursive: true });
  await writeFileAtomic(path.join(dir, '50_final', 'deliverable.txt'), sidecar.text);

  // Final traceability: draft rows + final:{artifact, location}. Agent trace
  // rows may carry `final.location` when the sidecar heading differs from the
  // draft markdown heading (e.g. Office extraction strips `##`).
  const draftTrace = await readJsonIfExists(path.join(dir, '30_draft', 'traceability.json')).catch(() => null);
  if (!draftTrace || !Array.isArray(draftTrace.rows)) {
    throw renderErr('TRACEABILITY_INVALID', '30_draft/traceability.json 缺失或缺少 rows，无法生成 50_final/traceability.json（引擎不伪造最终追踪）');
  }
  const finalTrace = {
    schemaVersion: 2,
    kind: 'materials-workflow/traceability',
    runId: state?.runId ?? null,
    rows: draftTrace.rows.map((row) => {
      if (!row || typeof row !== 'object') return row;
      const location = row.final?.location ?? row.location;
      return { ...row, final: { artifact: candidateFile, location, ...(row.excerpt !== undefined ? { excerpt: row.excerpt } : {}) } };
    }),
  };
  await writeJsonAtomic(path.join(dir, '50_final', 'traceability.json'), finalTrace);

  // Template: Office templates are optional workspace references; the record
  // binds the startup template-snapshot hash (empty-set hash when none).
  const snapshotMeta = await readJsonIfExists(path.join(dir, '.workflow', 'templates', 'snapshot.json')).catch(() => null);
  const template = {
    name: snapshotMeta?.name ?? requirement?.template?.name ?? preset?.template?.name ?? workflow?.templates?.default ?? 'office',
    path: snapshotMeta?.snapshotRel ?? null,
    sha256: snapshotMeta?.sha256 ?? state?.hashes?.templatesSnapshot ?? null,
    source: snapshotMeta?.source ?? null,
    sourcePath: snapshotMeta?.sourcePath ?? null,
  };
  if (typeof template.sha256 !== 'string') {
    throw renderErr('TEMPLATE_MISSING', 'Office 渲染记录缺少启动模板快照哈希（state.hashes.templatesSnapshot）');
  }
  const tool = res.notes?.tool ?? {};
  const notes = res.notes ?? {};
  const now = nowIso(clock);
  const record = buildRenderRecord({
    runId: state?.runId,
    adapter,
    draftSha256: draftSha,
    template,
    candidate: { file: candidateFile, bytes: res.candidate.bytes, sha256: res.candidate.sha256 },
    sidecar: { sha256: sidecar.sha256, source: sidecar.source },
    finalMap: { sha256: res.finalMapSha256, writer: 'agent' },
    tool: {
      name: tool.name,
      ...(tool.version !== undefined ? { version: tool.version } : {}),
      ...(tool.command !== undefined ? { command: tool.command } : {}),
      exitCode: tool.exitCode,
    },
    ...(notes.buildLog ? { buildLog: notes.buildLog } : {}),
    notes: { path: '50_final/render-notes.json', sha256: res.notesSha256 },
    startedAt: now,
    finishedAt: now,
  });
  await writeJsonAtomic(path.join(dir, '50_final', 'render.json'), record);
  return {
    handled: true, adapter, candidateRel, candidateSha256: res.candidate.sha256, candidateBytes: res.candidate.bytes,
    sidecarSha256: sidecar.sha256, sidecarSource: sidecar.source, finalMapSha256: res.finalMapSha256,
    templateSha256: template.sha256, draftRel, office: true,
  };
}

/**
 * LaTeX Phase 0 (faithful-reconstruct default PDF): agent-authored
 * `50_final/build/textbook.tex` + `50_final/final-map.json`; engine compiles
 * with xelatex, copies assets/template, builds PDF candidate + sidecar +
 * final traceability + render.json. A failed compile never yields a candidate.
 */
async function runLatexPhase0({ dir, state, requirement, candidateFileHint, draftRel, draftSha, template, tplAbs, tplContent, clock, expectedRevision = null, expectedStage = null }) {
  const candidateFile = candidateFileHint;
  if (typeof candidateFile !== 'string' || candidateFile.length === 0) {
    throw renderErr('INVALID_ARGUMENT', 'LaTeX Phase 0 缺少 requirement.deliverable.file');
  }
  const buildDir = path.join(dir, '50_final', 'build');
  const texAbs = path.join(buildDir, 'textbook.tex');
  let texSource;
  try {
    texSource = await readFile(texAbs, 'utf8');
  } catch (err) {
    throw renderErr('FILE_MISSING', `LaTeX Phase 0 无法读取 50_final/build/textbook.tex：${err?.message ?? String(err)}`);
  }
  if (texSource.trim() === '') throw renderErr('FILE_MISSING', '50_final/build/textbook.tex 为空，无法编译');

  // Image assets: every placement in the draft image-map is copied to
  // 50_final/build/assets with hash verification (template snapshot too).
  let images = [];
  const imageMap = await readJsonIfExists(path.join(dir, '30_draft', 'image-map.json')).catch(() => null);
  if (imageMap && Array.isArray(imageMap.placements)) {
    images = imageMap.placements
      .map((p) => p?.asset)
      .filter((a) => a && typeof a.path === 'string' && a.path.length > 0)
      .map((a) => ({ path: a.path, ...(typeof a.sha256 === 'string' ? { sha256: a.sha256 } : {}) }));
  }
  const prepared = await prepareLatexBuild({ runDir: dir, template: { snapshotPath: tplAbs }, images });

  const startedAt = nowIso(clock);
  const result = await compileLatex({
    runDir: dir,
    texFile: '50_final/build/textbook.tex',
    outputDirectory: '50_final/build',
    passes: 2,
    sourceDateEpoch: sourceDateEpoch(requirement?.createdAt),
    // The template uses `\graphicspath{{assets/}}` while xelatex runs from the
    // run root (argv paths are run-relative); add the build dir to TEXINPUTS so
    // assets relative to 50_final/build resolve (TEXINPUTS is kpathsea's input
    // search path; existing entries are preserved).
    env: {
      TEXINPUTS: `${path.join(dir, '50_final', 'build').replaceAll('\\', '/')}//${path.delimiter}${process.env.TEXINPUTS ?? ''}`,
    },
  });
  if (result.ok !== true) throw latexFailureError(result, { runDir: dir, candidateFile });
  const pdfBytes = await readFile(result.pdfPath);
  if (pdfBytes.length === 0) throw latexFailureError({ ...result, ok: false, reason: 'PDF_NOT_PRODUCED' });
  await assertPhase0StillCurrent(dir, expectedRevision, expectedStage);

  // ---- PDF candidate (engine-owned) ----
  const candidateRel = `50_final/candidate/${candidateFile}`;
  const candAbs = path.join(dir, '50_final', 'candidate', candidateFile);
  await mkdir(path.dirname(candAbs), { recursive: true });
  await writeFileAtomic(candAbs, pdfBytes);
  const candSha = sha256Hex(pdfBytes);
  const candBytes = pdfBytes.length;

  // ---- sidecar: real pdftotext when available/non-empty, else tex source ----
  let pdftotextText = null;
  try {
    const pt = spawnSync('pdftotext', ['-enc', 'UTF-8', '-nopgbrk', result.pdfPath, '-'], {
      encoding: 'utf8', timeout: 30000, windowsHide: true, maxBuffer: 32 * 1024 * 1024,
    });
    if (pt.status === 0 && typeof pt.stdout === 'string' && pt.stdout.trim() !== '') pdftotextText = pt.stdout;
  } catch {
    pdftotextText = null;
  }
  const sidecar = choosePdfSidecar({ pdfAdapter: 'latex', pdftotextText: pdftotextText ?? undefined, texSource });
  if (!sidecar || sidecar.text.trim() === '') {
    throw renderErr('RENDER_SCAN_EMPTY', 'LaTeX PDF 侧车为空：pdftotext 无文本且 .tex 源无法提取可见文本');
  }
  await mkdir(path.join(dir, '50_final'), { recursive: true });
  await writeFileAtomic(path.join(dir, '50_final', 'deliverable.txt'), sidecar.text);

  // ---- final traceability: draft rows + final:{artifact, location} ----
  const draftTrace = await readJsonIfExists(path.join(dir, '30_draft', 'traceability.json')).catch(() => null);
  if (!draftTrace || !Array.isArray(draftTrace.rows)) {
    throw renderErr('TRACEABILITY_INVALID', '30_draft/traceability.json 缺失或缺少 rows，无法生成 50_final/traceability.json（引擎不伪造最终追踪）');
  }
  const finalTrace = {
    schemaVersion: 2,
    kind: 'materials-workflow/traceability',
    runId: state?.runId ?? null,
    rows: draftTrace.rows.map((row) => {
      if (!row || typeof row !== 'object') return row;
      const location = row.final?.location ?? row.location;
      return {
        ...row,
        final: { artifact: candidateFile, location, ...(row.excerpt !== undefined ? { excerpt: row.excerpt } : {}) },
      };
    }),
  };
  await writeJsonAtomic(path.join(dir, '50_final', 'traceability.json'), finalTrace);

  // ---- agent final-map required; candidate hash is now known ----
  const finalMapAbs = path.join(dir, '50_final', 'final-map.json');
  let finalMapBytes;
  try {
    finalMapBytes = await readFile(finalMapAbs);
  } catch {
    throw renderErr('FINAL_MAP_MISSING', `LaTeX 候选已编译：${candidateRel}（sha256=${candSha}，bytes=${candBytes}）；缺少 50_final/final-map.json（agent 必须写入并让 candidate.sha256 绑定该哈希，然后重试 render 提交）`, { candidateRel, candidateSha256: candSha, candidateBytes: candBytes });
  }
  const finalMapSha = sha256Hex(finalMapBytes);

  const candidate = { file: candidateFile, bytes: candBytes, sha256: candSha };
  const record = buildRenderRecord({
    runId: state?.runId,
    adapter: 'latex-pdf',
    draftSha256: draftSha,
    template: templateRecord({ found: true, ...template }),
    candidate,
    sidecar: { sha256: sidecar.sha256, source: sidecar.source },
    finalMap: { sha256: finalMapSha, writer: 'agent' },
    tool: { name: 'xelatex', command: result.argv, exitCode: result.exitCode },
    buildLog: result.buildLog ?? undefined,
    startedAt: result.startedAt ?? startedAt,
    finishedAt: result.finishedAt ?? nowIso(clock),
  });
  await writeJsonAtomic(path.join(dir, '50_final', 'render.json'), record);
  return {
    handled: true, adapter: 'latex-pdf', candidateRel, candidateSha256: candSha, candidateBytes: candBytes,
    sidecarSha256: sidecar.sha256, sidecarSource: sidecar.source, finalMapSha256: finalMapSha,
    templateSha256: template.sha256, draftRel, pdfAdapter: 'latex',
    prepared: { templatePath: prepared.templatePath, assets: prepared.assets.length },
  };
}

export default { runRenderPhase0 };
