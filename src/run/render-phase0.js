/**
 * Render stage Phase 0 (task-32 / spec §4.4.1, §9.4, §9.7).
 *
 * For builtin-md / builtin-html deliverables the ENGINE performs the slow
 * render OUTSIDE the run lock (draft + template snapshot → candidate + sidecar,
 * engine-owned final-map, final traceability, render.json). The submission then
 * re-checks/commits under the lock (artifact-stability diff + gates).
 *
 * Office formats and latex-pdf are agent-authored candidates: this function
 * skips them (`{handled:false}`) and the existing agent/record validation path
 * applies unchanged. It never fakes success for those adapters.
 */

import path from 'node:path';
import { readFile, mkdir } from 'node:fs/promises';
import { writeFileAtomic, writeJsonAtomic, hashFile, readJsonIfExists, jsonText } from '../fsx.js';
import { nowIso } from '../time.js';
import { MaterialsError } from '../errors.js';
import {
  resolveAdapter,
  buildRenderRecord,
  templateRecord,
  templateExtFor,
  renderMarkdownDocument,
  renderHtmlDocument,
  buildMapForRender,
  sha256Hex,
} from '../render/index.js';
import { resolveDraftRel } from './clean-eval.js';
import { parseManifest } from './sources.js';

function renderErr(code, message, details) {
  return new MaterialsError(code, { message, ...(details ? { details } : {}) });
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
export async function runRenderPhase0({ runDir, state, stageDef, requirement, workflow, preset, clock } = {}) {
  const dir = path.resolve(runDir);
  const format = requirement?.deliverable?.format ?? null;
  const adapter = resolveAdapter({ format, workflow, preset });
  if (adapter !== 'builtin-md' && adapter !== 'builtin-html') {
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

export default { runRenderPhase0 };
