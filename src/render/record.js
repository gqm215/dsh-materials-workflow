/**
 * Render adapter matrix, sidecars, render-notes and the engine-owned
 * render-record (`50_final/render.json`) contract (PR-09, spec §9.4.1).
 *
 * Adapter enum (the only allowed values):
 *   builtin-md | builtin-html | latex-pdf | office-docx | office-pptx | office-pdf
 *
 * Ownership (B-06):
 *   render.json        ALWAYS written by the engine (this module builds/validates it)
 *   render-notes.json  written by the agent (office-* required, latex-pdf optional)
 *   final-map.json     engine for builtin-md/html; agent for latex/office
 *   candidate/*        office-* only (agent); builtin/latex are produced by engine
 *   deliverable.txt    always the engine's sidecar
 */

import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { extractDocx, extractPptx } from '../extract/index.js';
import { sha256Hex } from '../extract/util.js';
import { RENDER_ERROR_CODES, renderError } from './codes.js';
import { htmlVisibleText } from './html.js';

export const RENDER_ADAPTERS = Object.freeze([
  'builtin-md',
  'builtin-html',
  'latex-pdf',
  'office-docx',
  'office-pptx',
  'office-pdf',
]);
const BUILTIN = new Set(['builtin-md', 'builtin-html']);
const OFFICE = new Set(['office-docx', 'office-pptx', 'office-pdf']);
export const OFFICE_ADAPTERS = Object.freeze(['office-docx', 'office-pptx', 'office-pdf']);

const RENDER_RECORD_KIND = 'materials-workflow/render-record';
const RENDER_NOTES_KIND = 'materials-workflow/render-notes';
const CANDIDATE_PATH_RE = /^50_final\/candidate\/([^/\\]+)$/;

/** Deliverable format of an adapter (md/html/pdf/docx/pptx). */
export function adapterFormat(adapter) {
  switch (adapter) {
    case 'builtin-md':
      return 'md';
    case 'builtin-html':
      return 'html';
    case 'latex-pdf':
    case 'office-pdf':
      return 'pdf';
    case 'office-docx':
      return 'docx';
    case 'office-pptx':
      return 'pptx';
    default:
      return null;
  }
}

export function isOfficeAdapter(adapter) {
  return OFFICE.has(adapter);
}
export function isBuiltinAdapter(adapter) {
  return BUILTIN.has(adapter);
}

/** Expected final-map writer for an adapter: engine for builtin, agent otherwise. */
export function expectedFinalMapWriter(adapter) {
  return BUILTIN.has(adapter) ? 'engine' : 'agent';
}

/**
 * Resolve the render adapter from format + workflow/preset context.
 * pdf -> latex-pdf for faithful-reconstruct (render.pdf === 'latex'), else office-pdf.
 */
export function resolveAdapter({ format, workflow, workflowId, preset, pdfAdapter } = {}) {
  const fmt = format ?? preset?.defaults?.deliverable?.format;
  const wfId = workflowId ?? workflow?.id ?? preset?.workflow;
  const wfPdf = workflow?.render?.pdf;
  switch (fmt) {
    case 'md':
      return 'builtin-md';
    case 'html':
      return 'builtin-html';
    case 'docx':
      return 'office-docx';
    case 'pptx':
      return 'office-pptx';
    case 'pdf': {
      const latex = pdfAdapter === 'latex' || wfPdf === 'latex' || wfId === 'faithful-reconstruct';
      return latex ? 'latex-pdf' : 'office-pdf';
    }
    default:
      throw renderError(RENDER_ERROR_CODES.RENDER_ADAPTER_UNAVAILABLE, `无法确定格式 ${JSON.stringify(fmt)} 的渲染适配器`, {
        format: fmt ?? null,
        workflowId: wfId ?? null,
      });
  }
}

/* -------------------------------------------------------------------------- */
/* Sidecars                                                                   */
/* -------------------------------------------------------------------------- */

/** Text of a md sidecar: the candidate markdown itself (candidate-text). */
export function sidecarFromMarkdown(md) {
  const text = String(md ?? '');
  return { text, source: 'candidate-text', sha256: sha256Hex(text) };
}

/** Text of an html sidecar: deterministic visible text (candidate-text). */
export function sidecarFromHtml(html) {
  const text = htmlVisibleText(String(html ?? ''));
  return { text, source: 'candidate-text', sha256: sha256Hex(text) };
}

/** Deterministic text of the built-in extraction blocks (used as docx/pptx sidecar). */
export function blocksToSidecarText(result) {
  return (result?.blocks ?? [])
    .map((b) => b.text ?? '')
    .filter((t) => t !== '')
    .join('\n\n');
}

/**
 * Sidecar for a docx/pptx candidate: engine's built-in extraction of the
 * binary candidate (candidate-text). Throws RENDER_SCAN_EMPTY on unreadable
 * candidates so the gate fails closed instead of passing with an empty scan.
 */
export function sidecarFromOfficeCandidate({ format, bytes } = {}) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes ?? []);
  const res = format === 'docx' ? extractDocx(buf) : format === 'pptx' ? extractPptx(buf) : null;
  if (!res) throw renderError(RENDER_ERROR_CODES.INVALID_ARGUMENT, `sidecarFromOfficeCandidate 需要 format=docx|pptx`);
  const text = blocksToSidecarText(res);
  if (res.status === 'failed' || text.trim() === '') {
    throw renderError(
      RENDER_ERROR_CODES.RENDER_SCAN_EMPTY,
      `无法从候选 ${format} 提取侧车文本（${res.status}${res.issues?.[0] ? `：${res.issues[0].code}` : ''}）`,
      { format, status: res.status, issues: res.issues },
    );
  }
  return { text, source: 'candidate-text', sha256: sha256Hex(text) };
}

/**
 * Sidecar for a built-in or candidate artifact.
 * md/html: candidate text/visible text; docx/pptx: built-in extraction.
 */
export function sidecarForBuiltinOrOffice({ adapter, artifact } = {}) {
  const fmt = adapterFormat(adapter);
  if (fmt === 'md') return sidecarFromMarkdown(artifact);
  if (fmt === 'html') return sidecarFromHtml(artifact);
  if (fmt === 'docx' || fmt === 'pptx') return sidecarFromOfficeCandidate({ format: fmt, bytes: artifact });
  throw renderError(RENDER_ERROR_CODES.INVALID_ARGUMENT, `adapter=${adapter} 不使用 builtin/office 侧车构造器`);
}

/* -------------------------------------------------------------------------- */
/* render-notes (agent-written)                                               */
/* -------------------------------------------------------------------------- */
/* -------------------------------------------------------------------------- */

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

async function readMaybe(file) {
  try {
    return await readFile(file);
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

async function resolveFileInRun(runDir, relOrAbs) {
  if (!relOrAbs) return null;
  return path.isAbsolute(relOrAbs) ? relOrAbs : path.join(runDir, relOrAbs);
}

function hasCommand(value) {
  if (typeof value === 'string') return value.trim() !== '';
  if (Array.isArray(value)) return value.length > 0 && value.every((v) => typeof v === 'string' && v.trim() !== '');
  return false;
}

function isSha256(value) {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

/**
 * Validate agent-written `50_final/render-notes.json` (office-* required,
 * latex-pdf optional). Shape + tool/command/exitCode + adapter + optional
 * templateUsed/buildLog hash verification.
 *
 * @returns {Promise<{ok:boolean, failures:Array<{code:string,detail:string}>, scope:object}>}
 */
export async function validateRenderNotes(notes, { adapter, format, runDir, checkFiles = true, templateSnapshotSha256 } = {}) {
  const expectedAdapter = adapter ?? (format ? resolveAdapter({ format }) : undefined);
  const failures = [];
  const add = (code, detail) => failures.push({ code, detail });
  if (notes === null || notes === undefined) {
    return { ok: false, failures: [{ code: 'RENDER_NOTES_MISSING', detail: '缺少 50_final/render-notes.json' }], scope: { adapter: expectedAdapter ?? null } };
  }
  if (!isPlainObject(notes)) {
    add('RENDER_RECORD_INVALID', 'render-notes 必须是 JSON 对象');
    return { ok: false, failures, scope: { adapter: expectedAdapter ?? null } };
  }
  if (notes.schemaVersion !== 2) add('RENDER_RECORD_INVALID', 'render-notes.schemaVersion 必须为 2');
  if (notes.kind !== RENDER_NOTES_KIND) add('RENDER_RECORD_INVALID', `render-notes.kind 必须为 ${RENDER_NOTES_KIND}`);
  const adapterAllowed = [...OFFICE_ADAPTERS, 'latex-pdf'];
  if (!adapterAllowed.includes(notes.adapter)) {
    add('RENDER_RECORD_INVALID', `render-notes.adapter 非法：${JSON.stringify(notes.adapter)}（允许：${adapterAllowed.join(', ')}）`);
  } else if (expectedAdapter && notes.adapter !== expectedAdapter) {
    add('RENDER_RECORD_INVALID', `render-notes.adapter=${notes.adapter} 与预期适配器 ${expectedAdapter} 不匹配`);
  }
  // tool/command/exitCode non-empty.
  if (!isPlainObject(notes.tool)) {
    add('RENDER_RECORD_INVALID', 'render-notes.tool 必须是对象');
  } else {
    if (typeof notes.tool.name !== 'string' || notes.tool.name.trim() === '') add('RENDER_RECORD_INVALID', 'render-notes.tool.name 必须是非空字符串');
    if (!hasCommand(notes.tool.command)) add('RENDER_RECORD_INVALID', 'render-notes.tool.command 必须是非空字符串/argv 数组');
    if (!Number.isInteger(notes.tool.exitCode)) {
      add('RENDER_RECORD_INVALID', 'render-notes.tool.exitCode 必须是整数');
    } else if (notes.tool.exitCode !== 0) {
      add('RENDER_RECORD_INVALID', `render-notes.tool.exitCode=${notes.tool.exitCode} 非 0，渲染失败`);
    }
    if (notes.tool.version !== undefined && typeof notes.tool.version !== 'string') add('RENDER_RECORD_INVALID', 'render-notes.tool.version 必须是字符串');
  }
  if (notes.skill !== undefined && typeof notes.skill !== 'string') add('RENDER_RECORD_INVALID', 'render-notes.skill 必须是字符串');
  if (notes.notes !== undefined && typeof notes.notes !== 'string') add('RENDER_RECORD_INVALID', 'render-notes.notes 必须是字符串');
  // templateUsed.
  if (notes.templateUsed !== undefined && notes.templateUsed !== null) {
    if (!isPlainObject(notes.templateUsed) || typeof notes.templateUsed.path !== 'string' || notes.templateUsed.path.trim() === '' || !isSha256(notes.templateUsed.sha256)) {
      add('RENDER_RECORD_INVALID', 'render-notes.templateUsed 必须是 {path, sha256(64 hex)} 或 null');
    } else if (checkFiles && runDir) {
      const abs = await resolveFileInRun(runDir, notes.templateUsed.path);
      const bytes = abs ? await readMaybe(abs) : null;
      if (bytes === null) add('RENDER_RECORD_INVALID', `render-notes.templateUsed 文件不存在：${notes.templateUsed.path}`);
      else {
        const actual = sha256Hex(bytes);
        if (actual !== notes.templateUsed.sha256) add('RENDER_RECORD_INVALID', `render-notes.templateUsed 哈希不符（期望 ${notes.templateUsed.sha256}，实际 ${actual}）`);
        if (templateSnapshotSha256 && templateSnapshotSha256 !== actual) {
          add('RENDER_RECORD_INVALID', '模板哈希与启动快照不一致');
        }
      }
    }
  }
  // buildLog.
  if (notes.buildLog !== undefined && notes.buildLog !== null) {
    if (!isPlainObject(notes.buildLog) || typeof notes.buildLog.path !== 'string' || notes.buildLog.path.trim() === '' || !isSha256(notes.buildLog.sha256)) {
      add('RENDER_RECORD_INVALID', 'render-notes.buildLog 必须是 {path, sha256(64 hex)}');
    } else if (checkFiles && runDir) {
      const abs = await resolveFileInRun(runDir, notes.buildLog.path);
      const bytes = abs ? await readMaybe(abs) : null;
      if (bytes === null) add('RENDER_RECORD_INVALID', `render-notes.buildLog 文件不存在：${notes.buildLog.path}`);
      else if (sha256Hex(bytes) !== notes.buildLog.sha256) add('RENDER_RECORD_INVALID', 'render-notes.buildLog 哈希不符');
    }
  }
  return {
    ok: failures.length === 0,
    failures,
    scope: {
      adapter: notes.adapter ?? null,
      tool: isPlainObject(notes.tool) ? { name: notes.tool.name, version: notes.tool.version, exitCode: notes.tool.exitCode } : null,
      hasTemplate: Boolean(notes.templateUsed),
      hasBuildLog: Boolean(notes.buildLog),
    },
  };
}

/* -------------------------------------------------------------------------- */
/* render-record (engine-written)                                             */
/* -------------------------------------------------------------------------- */

/**
 * Build the engine-owned render record (`50_final/render.json`).
 * Throws INVALID_ARGUMENT for missing required fields.
 */
export function buildRenderRecord({
  runId,
  adapter,
  draftSha256,
  template = null,
  candidate,
  sidecar,
  finalMap,
  tool,
  buildLog,
  notes,
  startedAt,
  finishedAt,
} = {}) {
  if (!RENDER_ADAPTERS.includes(adapter)) {
    throw renderError(RENDER_ERROR_CODES.RENDER_ADAPTER_UNAVAILABLE, `render-record adapter 非法：${JSON.stringify(adapter)}`);
  }
  if (typeof draftSha256 !== 'string' || !isSha256(draftSha256)) throw renderError(RENDER_ERROR_CODES.INVALID_ARGUMENT, 'buildRenderRecord 需要 draftSha256（64 位 hex）');
  if (!isPlainObject(candidate) || typeof candidate.file !== 'string' || candidate.file === '' || !isSha256(candidate.sha256)) {
    throw renderError(RENDER_ERROR_CODES.INVALID_ARGUMENT, 'buildRenderRecord 需要 candidate {file, sha256}');
  }
  if (candidate.file.includes('/') || candidate.file.includes('\\') || candidate.file.includes('..')) {
    throw renderError(RENDER_ERROR_CODES.INVALID_ARGUMENT, `candidate.file 必须是单段文件名：${candidate.file}`);
  }
  const candidateBytes = candidate.bytes !== undefined ? candidate.bytes : Buffer.isBuffer(candidate.data) ? candidate.data.length : null;
  if (!Number.isInteger(candidateBytes) || candidateBytes < 0) throw renderError(RENDER_ERROR_CODES.INVALID_ARGUMENT, 'buildRenderRecord 需要 candidate.bytes');
  let sidecarSha = sidecar?.sha256;
  if (!sidecarSha && sidecar && typeof sidecar.text === 'string') sidecarSha = sha256Hex(sidecar.text);
  if (!isSha256(sidecarSha)) throw renderError(RENDER_ERROR_CODES.INVALID_ARGUMENT, 'buildRenderRecord 需要 sidecar {sha256} 或 {text}');
  if (!sidecar || typeof sidecar.source !== 'string' || sidecar.source === '') throw renderError(RENDER_ERROR_CODES.INVALID_ARGUMENT, 'buildRenderRecord 需要 sidecar.source');
  if (!isPlainObject(finalMap) || !isSha256(finalMap.sha256)) throw renderError(RENDER_ERROR_CODES.INVALID_ARGUMENT, 'buildRenderRecord 需要 finalMap {sha256}');
  const writer = finalMap.writer ?? expectedFinalMapWriter(adapter);
  if (!isPlainObject(tool) || typeof tool.name !== 'string' || tool.name.trim() === '') {
    throw renderError(RENDER_ERROR_CODES.INVALID_ARGUMENT, 'buildRenderRecord 需要 tool.name');
  }
  if (typeof startedAt !== 'string' || typeof finishedAt !== 'string') {
    throw renderError(RENDER_ERROR_CODES.INVALID_ARGUMENT, 'buildRenderRecord 需要 startedAt/finishedAt');
  }
  const record = {
    schemaVersion: 2,
    kind: RENDER_RECORD_KIND,
    ...(runId !== undefined ? { runId } : {}),
    adapter,
    source: { draftSha256 },
    template: template ?? null,
    candidate: {
      path: `50_final/candidate/${candidate.file}`,
      bytes: candidateBytes,
      sha256: candidate.sha256,
    },
    sidecar: { path: '50_final/deliverable.txt', sha256: sidecarSha, source: sidecar.source },
    finalMap: { path: '50_final/final-map.json', sha256: finalMap.sha256, writer },
    tool: {
      name: tool.name,
      ...(tool.version !== undefined ? { version: tool.version } : {}),
      ...(tool.command !== undefined ? { command: tool.command } : {}),
      ...(tool.exitCode !== undefined ? { exitCode: tool.exitCode } : {}),
    },
    ...(buildLog ? { buildLog: { path: buildLog.path, sha256: buildLog.sha256 } } : {}),
    ...(notes ? { notes: { path: notes.path, sha256: notes.sha256 } } : {}),
    startedAt,
    finishedAt,
  };
  return record;
}

const ALLOWED_SIDECAR_SOURCES = Object.freeze({
  'builtin-md': ['candidate-text'],
  'builtin-html': ['candidate-text'],
  'office-docx': ['candidate-text'],
  'office-pptx': ['candidate-text'],
  'office-pdf': ['pdf-text', 'skill-pdf'],
  'latex-pdf': ['pdf-text', 'tex-source'],
});

/**
 * Pure validation of a render record against expected actuals.
 * `expected` carries the caller-computed hashes/sizes:
 *   {runId?, draftSha256, templateSha256?, candidate:{file, sha256, bytes},
 *    sidecar:{sha256}, finalMap:{sha256, writer?}, buildLogSha256?,
 *    notesSha256?}
 */
export function validateRenderRecord(record, { format, adapter, expected = {}, workflow, workflowId, pdfAdapter } = {}) {
  const failures = [];
  const add = (code, detail) => failures.push({ code, detail });
  const scope = { adapter: record?.adapter ?? null, candidateSha256: null, sidecarSha256: null, finalMapSha256: null, writer: null };
  if (!isPlainObject(record)) {
    add('RENDER_RECORD_INVALID', 'render.json 必须是 JSON 对象');
    return { ok: false, scope, failures };
  }
  const expAdapter = adapter ?? (format ? resolveAdapter({ format, workflow, workflowId, pdfAdapter }) : null);
  if (!RENDER_ADAPTERS.includes(record.adapter)) {
    add('RENDER_RECORD_INVALID', `render.json.adapter 非法：${JSON.stringify(record.adapter)}`);
  } else if (expAdapter && record.adapter !== expAdapter) {
    add('RENDER_RECORD_INVALID', `render.json.adapter=${record.adapter} 与预期 ${expAdapter} 不一致`);
  }
  if (format && adapterFormat(record.adapter) !== format) {
    add('RENDER_RECORD_INVALID', `render.json.adapter=${record.adapter} 与格式 ${format} 不匹配`);
  }
  if (workflowId === 'faithful-reconstruct' && format === 'pdf' && record.adapter !== 'latex-pdf') {
    add('RENDER_RECORD_INVALID', `faithful-reconstruct pdf 必须使用 latex-pdf（实际 ${record.adapter}）`);
  }
  if (record.schemaVersion !== 2) add('RENDER_RECORD_INVALID', 'render.json.schemaVersion 必须为 2');
  if (record.kind !== RENDER_RECORD_KIND) add('RENDER_RECORD_INVALID', `render.json.kind 必须为 ${RENDER_RECORD_KIND}`);
  if (expected.runId !== undefined && record.runId !== expected.runId) add('RENDER_RECORD_INVALID', `render.json.runId 与运行不一致`);
  // source (draft hash).
  const draftSha = record.source?.draftSha256;
  if (!isSha256(draftSha)) add('RENDER_RECORD_INVALID', 'render.json.source.draftSha256 缺失/非法');
  else if (expected.draftSha256 && draftSha !== expected.draftSha256) add('RENDER_RECORD_INVALID', 'render.json.source.draftSha256 与 30_draft/draft.md 实际哈希不一致');
  // template.
  const tpl = record.template;
  const templateRequired = !!expAdapter && expAdapter !== 'office-docx' && expAdapter !== 'office-pptx' && expAdapter !== 'office-pdf';
  if (templateRequired) {
    if (!isPlainObject(tpl) || typeof tpl.name !== 'string' || tpl.name === '' || typeof tpl.path !== 'string' || tpl.path === '' || !isSha256(tpl.sha256)) {
      add('RENDER_RECORD_INVALID', 'render.json.template 缺失/非法（builtin/latex 路径必须有 name/path/sha256）');
    }
  } else if (tpl !== null && tpl !== undefined) {
    if (!isPlainObject(tpl) || typeof tpl.path !== 'string' || !isSha256(tpl.sha256)) add('RENDER_RECORD_INVALID', 'render.json.template 非法（应为 null 或含 sha256 的对象）');
  }
  if (isPlainObject(tpl) && expected.templateSha256 && tpl.sha256 !== expected.templateSha256) {
    add('RENDER_RECORD_INVALID', 'render.json.template.sha256 与启动快照/实际模板哈希不一致');
  }
  if (expected.templateSha256 && templateRequired && (!isPlainObject(tpl) || tpl.sha256 !== expected.templateSha256)) {
    // already reported above when object; report when missing entirely
    if (!isPlainObject(tpl)) add('RENDER_RECORD_INVALID', 'render.json.template 缺失，无法与启动快照比对');
  }
  // candidate.
  const cand = record.candidate;
  if (!isPlainObject(cand) || typeof cand.path !== 'string') {
    add('RENDER_RECORD_INVALID', 'render.json.candidate 缺失/非法');
  } else {
    const m = CANDIDATE_PATH_RE.exec(cand.path);
    if (!m) add('RENDER_RECORD_INVALID', `render.json.candidate.path 必须是 50_final/candidate/<单文件>：${cand.path}`);
    if (!Number.isInteger(cand.bytes) || cand.bytes < 0) add('RENDER_RECORD_INVALID', 'render.json.candidate.bytes 必须是非负整数');
    if (!isSha256(cand.sha256)) add('RENDER_RECORD_INVALID', 'render.json.candidate.sha256 缺失/非法');
    scope.candidateSha256 = cand.sha256 ?? null;
    if (m && expected.candidate?.file !== undefined && m[1] !== expected.candidate.file) {
      add('RENDER_RECORD_INVALID', `render.json.candidate.path 文件 ${m[1]} 与 deliverable.file ${expected.candidate.file} 不一致`);
    }
    if (expected.candidate?.sha256 !== undefined && cand.sha256 !== expected.candidate.sha256) add('RENDER_RECORD_INVALID', 'render.json.candidate.sha256 与候选实际哈希不一致');
    if (expected.candidate?.bytes !== undefined && cand.bytes !== expected.candidate.bytes) add('RENDER_RECORD_INVALID', `render.json.candidate.bytes=${cand.bytes} 与候选实际 ${expected.candidate.bytes} 不一致`);
  }
  // sidecar.
  const sc = record.sidecar;
  if (!isPlainObject(sc) || sc.path !== '50_final/deliverable.txt') {
    add('RENDER_RECORD_INVALID', 'render.json.sidecar 必须指向 50_final/deliverable.txt');
  } else {
    if (!isSha256(sc.sha256)) add('RENDER_RECORD_INVALID', 'render.json.sidecar.sha256 缺失/非法');
    scope.sidecarSha256 = sc.sha256 ?? null;
    const allowed = ALLOWED_SIDECAR_SOURCES[record.adapter] ?? [];
    if (!allowed.includes(sc.source)) add('RENDER_RECORD_INVALID', `render.json.sidecar.source=${JSON.stringify(sc.source)} 不适用于 ${record.adapter}（允许：${allowed.join(', ')}）`);
    if (expected.sidecar?.sha256 !== undefined && sc.sha256 !== expected.sidecar.sha256) add('RENDER_RECORD_INVALID', 'render.json.sidecar.sha256 与 deliverable.txt 实际哈希不一致');
  }
  // finalMap.
  const fm = record.finalMap;
  if (!isPlainObject(fm) || fm.path !== '50_final/final-map.json') {
    add('RENDER_RECORD_INVALID', 'render.json.finalMap 必须指向 50_final/final-map.json');
  } else {
    if (!isSha256(fm.sha256)) add('RENDER_RECORD_INVALID', 'render.json.finalMap.sha256 缺失/非法');
    scope.finalMapSha256 = fm.sha256 ?? null;
    scope.writer = fm.writer ?? null;
    const wantWriter = expectedFinalMapWriter(record.adapter);
    if (fm.writer !== wantWriter) add('RENDER_RECORD_INVALID', `render.json.finalMap.writer 必须为 ${wantWriter}（adapter=${record.adapter}），实际 ${JSON.stringify(fm.writer)}`);
    if (expected.finalMap?.writer !== undefined && fm.writer !== expected.finalMap.writer) add('RENDER_RECORD_INVALID', 'render.json.finalMap.writer 与预期不一致');
    if (expected.finalMap?.sha256 !== undefined && fm.sha256 !== expected.finalMap.sha256) add('RENDER_RECORD_INVALID', 'render.json.finalMap.sha256 与 final-map.json 实际哈希不一致');
  }
  // tool.
  const tool = record.tool;
  if (!isPlainObject(tool) || typeof tool.name !== 'string' || tool.name.trim() === '') {
    add('RENDER_RECORD_INVALID', 'render.json.tool.name 缺失');
  } else {
    const needsCommand = OFFICE.has(record.adapter) || record.adapter === 'latex-pdf';
    if (needsCommand) {
      if (!hasCommand(tool.command)) add('RENDER_RECORD_INVALID', `${record.adapter} 的 render.json.tool.command 必须非空`);
      if (tool.exitCode !== 0) add('RENDER_RECORD_INVALID', `${record.adapter} 的 render.json.tool.exitCode 必须为 0（实际 ${JSON.stringify(tool.exitCode)}）`);
    } else if (tool.exitCode !== undefined && tool.exitCode !== 0) {
      add('RENDER_RECORD_INVALID', `render.json.tool.exitCode 非 0：${tool.exitCode}`);
    }
  }
  // buildLog.
  if (record.buildLog !== undefined) {
    if (!isPlainObject(record.buildLog) || typeof record.buildLog.path !== 'string' || record.buildLog.path === '' || !isSha256(record.buildLog.sha256)) {
      add('RENDER_RECORD_INVALID', 'render.json.buildLog 必须是 {path, sha256}');
    } else if (expected.buildLogSha256 !== undefined && record.buildLog.sha256 !== expected.buildLogSha256) {
      add('RENDER_RECORD_INVALID', 'render.json.buildLog.sha256 与日志实际哈希不一致');
    }
  } else if (expected.buildLogSha256 !== undefined) {
    add('RENDER_RECORD_INVALID', 'render.json 缺少 buildLog 记录（日志哈希缺失）');
  }
  // notes.
  if (record.notes !== undefined) {
    if (!isPlainObject(record.notes) || typeof record.notes.path !== 'string' || record.notes.path === '' || !isSha256(record.notes.sha256)) {
      add('RENDER_RECORD_INVALID', 'render.json.notes 必须是 {path, sha256}');
    } else if (expected.notesSha256 !== undefined && record.notes.sha256 !== expected.notesSha256) {
      add('RENDER_RECORD_INVALID', 'render.json.notes.sha256 与 render-notes.json 实际哈希不一致');
    }
  } else if (OFFICE.has(record.adapter)) {
    add('RENDER_NOTES_MISSING', 'office 适配器必须在 render.json.notes 记录 render-notes.json 哈希');
  } else if (expected.notesSha256 !== undefined) {
    add('RENDER_RECORD_INVALID', 'render.json 缺少 notes 记录（render-notes 哈希缺失）');
  }
  return { ok: failures.length === 0, scope, failures };
}

/**
 * Validate a render record against the actual files in a run directory
 * (Phase A helper): recomputes hashes of draft, candidate, sidecar,
 * final-map, template snapshot, build log and notes, then runs
 * `validateRenderRecord`.
 *
 * @param {{runDir:string, record:object, format?:string, adapter?:string, workflow?:object, workflowId?:string, pdfAdapter?:string, draftSha256?:string, templateSnapshotSha256?:string}} args
 */
export async function validateRenderRecordFiles({
  runDir,
  record,
  format,
  adapter,
  workflow,
  workflowId,
  pdfAdapter,
  draftSha256,
  templateSnapshotSha256,
} = {}) {
  const failures = [];
  const add = (code, detail) => failures.push({ code, detail });
  const expected = { candidate: {}, sidecar: {}, finalMap: {} };
  // draft
  let draftHash = draftSha256;
  if (!draftHash) {
    const b = await readMaybe(path.join(runDir, '30_draft', 'draft.md'));
    if (b === null) add('RENDER_RECORD_INVALID', '30_draft/draft.md 不存在，无法绑定草稿哈希');
    else draftHash = sha256Hex(b);
  }
  expected.draftSha256 = draftHash;
  // candidate
  const candPath = record?.candidate?.path;
  if (typeof candPath === 'string' && CANDIDATE_PATH_RE.test(candPath)) {
    const b = await readMaybe(path.join(runDir, ...candPath.split('/')));
    if (b === null) add('RENDER_RECORD_INVALID', `候选文件不存在：${candPath}`);
    else {
      expected.candidate.sha256 = sha256Hex(b);
      expected.candidate.bytes = b.length;
      expected.candidate.file = CANDIDATE_PATH_RE.exec(candPath)[1];
    }
  }
  // sidecar
  const scPath = record?.sidecar?.path ?? '50_final/deliverable.txt';
  const scBytes = await readMaybe(path.join(runDir, ...String(scPath).split('/')));
  if (scBytes === null) add('RENDER_RECORD_INVALID', `侧车文件不存在：${scPath}`);
  else expected.sidecar.sha256 = sha256Hex(scBytes);
  // final-map
  const fmPath = record?.finalMap?.path ?? '50_final/final-map.json';
  const fmBytes = await readMaybe(path.join(runDir, ...String(fmPath).split('/')));
  if (fmBytes === null) add('RENDER_RECORD_INVALID', `final-map 不存在：${fmPath}`);
  else expected.finalMap.sha256 = sha256Hex(fmBytes);
  // template
  if (record?.template && typeof record.template.path === 'string') {
    let actualTpl = templateSnapshotSha256;
    if (actualTpl === undefined) {
      const abs = await resolveFileInRun(runDir, record.template.path);
      const b = abs ? await readMaybe(abs) : null;
      if (b === null) add('RENDER_RECORD_INVALID', `模板文件不存在：${record.template.path}`);
      else actualTpl = sha256Hex(b);
    }
    if (actualTpl !== undefined) expected.templateSha256 = actualTpl;
  } else if (templateSnapshotSha256 !== undefined) {
    expected.templateSha256 = templateSnapshotSha256;
  }
  // buildLog
  if (record?.buildLog && typeof record.buildLog.path === 'string') {
    const abs = await resolveFileInRun(runDir, record.buildLog.path);
    const b = abs ? await readMaybe(abs) : null;
    if (b === null) add('RENDER_RECORD_INVALID', `buildLog 文件不存在：${record.buildLog.path}`);
    else expected.buildLogSha256 = sha256Hex(b);
  }
  // notes
  if (record?.notes && typeof record.notes.path === 'string') {
    const abs = await resolveFileInRun(runDir, record.notes.path);
    const b = abs ? await readMaybe(abs) : null;
    if (b === null) add('RENDER_RECORD_INVALID', `render-notes 文件不存在：${record.notes.path}`);
    else expected.notesSha256 = sha256Hex(b);
  }
  const res = validateRenderRecord(record, { format, adapter, workflow, workflowId, pdfAdapter, expected });
  const all = [...failures.map((f) => ({ ...f })), ...res.failures];
  return { ok: all.length === 0, scope: res.scope, failures: all, expected };
}

/**
 * Read + validate the agent-written render artifacts for latex/office:
 * candidate file exists/non-empty, render-notes required for office-*,
 * final-map present and parseable. Returns parsed values and hashes.
 */
export async function validateAgentRenderArtifacts({ adapter, runDir, deliverableFile } = {}) {
  const failures = [];
  const add = (code, detail) => failures.push({ code, detail });
  if (!isOfficeAdapter(adapter) && adapter !== 'latex-pdf') {
    throw renderError(RENDER_ERROR_CODES.INVALID_ARGUMENT, `validateAgentRenderArtifacts 仅用于 latex-pdf/office-*，实际 ${adapter}`);
  }
  const candidateRel = `50_final/candidate/${deliverableFile}`;
  const candidateAbs = path.join(runDir, '50_final', 'candidate', deliverableFile);
  let data = null;
  try {
    data = await readFile(candidateAbs);
  } catch (err) {
    if (err && err.code === 'ENOENT') add('RENDER_RECORD_INVALID', `候选交付物缺失：${candidateRel}`);
    else throw err;
  }
  if (data !== null && data.length === 0) add('RENDER_RECORD_INVALID', `候选交付物为空：${candidateRel}`);
  // render-notes
  const notesPath = path.join(runDir, '50_final', 'render-notes.json');
  const notesBytes = await readMaybe(notesPath);
  let notes = null;
  let notesSha256 = null;
  let notesResult = null;
  if (notesBytes === null) {
    if (isOfficeAdapter(adapter)) add('RENDER_NOTES_MISSING', `office 适配器 ${adapter} 必须写 50_final/render-notes.json`);
  } else {
    notesSha256 = sha256Hex(notesBytes);
    try {
      notes = JSON.parse(notesBytes.toString('utf8'));
    } catch (e) {
      add('RENDER_RECORD_INVALID', `50_final/render-notes.json 无法解析：${e.message}`);
    }
    if (notes !== null) {
      notesResult = await validateRenderNotes(notes, { adapter, runDir });
      for (const f of notesResult.failures) add(f.code, f.detail);
    }
  }
  // final-map
  const fmPath = path.join(runDir, '50_final', 'final-map.json');
  const fmBytes = await readMaybe(fmPath);
  let finalMap = null;
  let finalMapSha256 = null;
  if (fmBytes === null) {
    add('FINAL_MAP_INVALID', '缺少 50_final/final-map.json（latex/office 由 agent 必填）');
  } else {
    finalMapSha256 = sha256Hex(fmBytes);
    try {
      finalMap = JSON.parse(fmBytes.toString('utf8'));
    } catch (e) {
      add('FINAL_MAP_INVALID', `50_final/final-map.json 无法解析：${e.message}`);
    }
  }
  return {
    ok: failures.length === 0,
    failures,
    candidate: data ? { path: candidateRel, bytes: data.length, sha256: sha256Hex(data), data } : null,
    notes,
    notesSha256,
    notesResult,
    finalMap,
    finalMapSha256,
  };
}
