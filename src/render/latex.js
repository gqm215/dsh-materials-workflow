/**
 * LaTeX (faithful-reconstruct / ppt2book) render contract (PR-09, spec §9.4 /
 * §8.3 / TEST-FMT-06/07).
 *
 * The engine builds the argv, runs `xelatex` (default 2 passes, 300s timeout,
 * SOURCE_DATE_EPOCH = requirement createdAt epoch), captures stdout/stderr and
 * the `.log` hash, and on failure raises LATEX_COMPILE_FAILED with the last
 * 40 log lines — never a fake PDF. This module provides the command builder,
 * an injectable process runner (tests use fake spawns; real xelatex is only
 * exercised by MATERIALS_REAL_TOOLS runs), result validation and deterministic
 * `.tex` -> text sidecar extraction.
 */

import { spawn as nodeSpawn } from 'node:child_process';
import { mkdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { sha256Hex } from '../extract/util.js';
import { writeFileAtomic } from '../fsx.js';
import { RENDER_ERROR_CODES, renderError } from './codes.js';

export const DEFAULT_LATEX_TIMEOUT_MS = 300_000;
export const DEFAULT_LATEX_PASSES = 2;
export const LATEX_LOG_TAIL_LINES = 40;
export const DEFAULT_TEX_FILE = '50_final/build/textbook.tex';
export const DEFAULT_LATEX_OUTPUT_DIR = '50_final/build';

/** Epoch seconds for SOURCE_DATE_EPOCH from requirement.createdAt. */
export function sourceDateEpoch(createdAt) {
  const t = Date.parse(String(createdAt ?? ''));
  if (!Number.isFinite(t)) return null;
  return Math.floor(t / 1000);
}

/** Exact xelatex argv required by the spec (no shell interpolation). */
export function buildLatexArgv({
  texFile = DEFAULT_TEX_FILE,
  outputDirectory = DEFAULT_LATEX_OUTPUT_DIR,
  xelatex = 'xelatex',
} = {}) {
  return ['-interaction=nonstopmode', '-halt-on-error', '-output-directory', outputDirectory, texFile];
}

/** Full command contract: `{command, args, passes, timeoutMs}`. */
export function buildLatexCommand({
  texFile = DEFAULT_TEX_FILE,
  outputDirectory = DEFAULT_LATEX_OUTPUT_DIR,
  xelatex = 'xelatex',
  passes = DEFAULT_LATEX_PASSES,
  timeoutMs = DEFAULT_LATEX_TIMEOUT_MS,
} = {}) {
  return {
    command: xelatex,
    args: buildLatexArgv({ texFile, outputDirectory, xelatex }),
    passes,
    timeoutMs,
  };
}

/**
 * Deterministic visible-text extraction from a `.tex` source (fallback
 * sidecar `tex-source`). Keeps braced argument content, drops control words,
 * comments and the preamble; line breaks (`\\`) become newlines.
 */
export function texSourceToText(tex) {
  let s = String(tex ?? '').replace(/\r\n?/g, '\n');
  // Strip comments: `%` not preceded by a backslash.
  s = s.replace(/(^|[^\\])%.*$/gm, '$1');
  // Keep only the document body when present.
  const begin = s.indexOf('\\begin{document}');
  if (begin >= 0) {
    s = s.slice(begin + '\\begin{document}'.length);
    const end = s.lastIndexOf('\\end{document}');
    if (end >= 0) s = s.slice(0, end);
  }
  s = s.replace(/\\(?:begin|end)\s*\{[^{}]*\}(?:\s*\[[^\]]*\])?/g, '\n');
  s = s.replace(/\\\\/g, '\n');
  s = s.replace(/\\(?:par|newline|linebreak)\b/g, '\n\n');
  s = s.replace(/\\item\b/g, '\n- ');
  s = s.replace(/\\(?:title|author|date|maketitle|tableofcontents|centering|noindent|newpage|clearpage|vspace|hspace|label|ref|cite|bibliography|bibliographystyle|documentclass|usepackage|graphicspath|setlength|renewcommand|newcommand|pagestyle|thispagestyle|includegraphics|begin|end)\*?(?:\s*\[[^\]]*\])?/g, '');
  // Escaped characters and spacing commands.
  s = s.replace(/\\([&%$#_{}])/g, '$1');
  s = s.replace(/\\(?:,|;|:|!|quad|qquad| )/g, ' ');
  s = s.replace(/\\(?:textwidth|linewidth|columnwidth|baselineskip)\b/g, '');
  // Remaining control words: drop the command name, keep following braced text.
  s = s.replace(/\\[a-zA-Z@]+\*?/g, '');
  s = s.replace(/\\(.)/g, '$1');
  // Drop grouping braces; keep their content.
  s = s.replace(/[{}]/g, '');
  // LaTeX table separators / math markers.
  s = s.replace(/&/g, ' ');
  s = s.replace(/\$\$?/g, ' ');
  s = s.replace(/~/g, ' ');
  s = s
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n');
  s = s.replace(/\n{3,}/g, '\n\n').replace(/^\n+/, '').replace(/\n+$/, '');
  return s === '' ? '' : `${s}\n`;
}

/** Sidecar derived from `.tex` source (`source:'tex-source'`). */
export function sidecarFromTexSource(tex) {
  const text = texSourceToText(tex);
  return { text, source: 'tex-source', sha256: sha256Hex(text) };
}

/** Sidecars derived from pdftotext or an agent-produced `deliverable.txt`. */
export function sidecarFromPdfText(text) {
  const t = String(text ?? '');
  return { text: t, source: 'pdf-text', sha256: sha256Hex(t) };
}
export function sidecarFromSkillPdf(text) {
  const t = String(text ?? '');
  return { text: t, source: 'skill-pdf', sha256: sha256Hex(t) };
}

/**
 * Choose the deterministic PDF sidecar per adapter (spec §9.4.1):
 *  - latex-pdf: pdftotext if available/non-empty, else tex-source.
 *  - office-pdf: pdftotext if non-empty, else agent `deliverable.txt` (skill-pdf).
 */
export function choosePdfSidecar({ pdfAdapter = 'office', pdftotextText, texSource, skillPdfText, texSourceText } = {}) {
  if (typeof pdftotextText === 'string' && pdftotextText.trim() !== '') return sidecarFromPdfText(pdftotextText);
  if (pdfAdapter === 'latex') {
    const source = texSourceText !== undefined ? texSourceText : texSource;
    if (typeof source === 'string') {
      const sc = sidecarFromTexSource(source);
      if (sc.text.trim() !== '') return sc;
    }
  }
  if (typeof skillPdfText === 'string' && skillPdfText.trim() !== '') return sidecarFromSkillPdf(skillPdfText);
  if (typeof texSource === 'string') {
    const sc = sidecarFromTexSource(texSource);
    if (sc.text.trim() !== '') return sc;
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* Compilation                                                                */
/* -------------------------------------------------------------------------- */

const MAX_CAPTURE = 256 * 1024;

function tailLines(text, n = LATEX_LOG_TAIL_LINES) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines.slice(-n);
}

function spawnOnce({ spawnImpl, command, args, cwd, env, timeoutMs }) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    let child;
    let settled = false;
    let timedOut = false;
    let stdout = '';
    let stderr = '';
    let timer = null;
    let safety = null;
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (safety) clearTimeout(safety);
      resolve({
        stdout,
        stderr,
        timedOut,
        durationMs: Date.now() - startedAt,
        ...payload,
      });
    };
    try {
      child = spawnImpl(command, args, {
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (err) {
      resolve({ exitCode: null, error: String(err?.message ?? err), stdout: '', stderr: '', timedOut: false, durationMs: Date.now() - startedAt });
      return;
    }
    const onData = (which) => (chunk) => {
      const s = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      if (which === 'out') stdout = (stdout + s).slice(-MAX_CAPTURE);
      else stderr = (stderr + s).slice(-MAX_CAPTURE);
    };
    if (child.stdout && typeof child.stdout.on === 'function') child.stdout.on('data', onData('out'));
    if (child.stderr && typeof child.stderr.on === 'function') child.stderr.on('data', onData('err'));
    child.on('error', (err) => finish({ exitCode: null, error: String(err?.message ?? err), signal: null }));
    child.on('close', (code, signal) => {
      finish({ exitCode: typeof code === 'number' ? code : null, signal: signal ?? null, ...(code === null ? { error: '进程未正常退出' } : {}) });
    });
    timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
    }, timeoutMs);
    safety = setTimeout(() => {
      finish({ exitCode: null, error: '进程超时未退出', signal: null });
    }, timeoutMs + 2000);
  });
}

async function readMaybe(file) {
  try {
    return await readFile(file);
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

/**
 * Compile `textbook.tex` with xelatex, deterministically, via an injectable
 * spawn function. Never throws for compile failure: returns
 * `{ok:false, code:'LATEX_COMPILE_FAILED', exitCode, logTail, ...}`.
 *
 * @param {object} args
 * @param {string} args.runDir run root (cwd default)
 * @param {string} [args.cwd]
 * @param {string} [args.command] xelatex executable (default 'xelatex')
 * @param {string} [args.texFile]
 * @param {string} [args.outputDirectory]
 * @param {number} [args.passes]
 * @param {number} [args.timeoutMs]
 * @param {number|null} [args.sourceDateEpoch] epoch seconds for SOURCE_DATE_EPOCH
 * @param {object} [args.env]
 * @param {Function} [args.spawnImpl] injectable spawn (tests use fakes)
 * @param {string} [args.now]
 */
export async function compileLatex({
  runDir,
  cwd,
  command = 'xelatex',
  texFile = DEFAULT_TEX_FILE,
  outputDirectory = DEFAULT_LATEX_OUTPUT_DIR,
  passes = DEFAULT_LATEX_PASSES,
  timeoutMs = DEFAULT_LATEX_TIMEOUT_MS,
  sourceDateEpoch: epoch,
  env,
  spawnImpl = nodeSpawn,
  now,
} = {}) {
  const workDir = cwd ?? runDir ?? process.cwd();
  const startedAt = now ?? new Date().toISOString();
  const t0 = Date.now();
  const argv = buildLatexArgv({ texFile, outputDirectory, xelatex: command });
  const spawnEnv = {
    ...process.env,
    ...(env ?? {}),
    ...(epoch !== null && epoch !== undefined ? { SOURCE_DATE_EPOCH: String(epoch), FORCE_SOURCE_DATE: '1' } : {}),
  };
  const passResults = [];
  let last = null;
  for (let p = 1; p <= passes; p += 1) {
    // eslint-disable-next-line no-await-in-loop
    const res = await spawnOnce({ spawnImpl, command, args: argv, cwd: workDir, env: spawnEnv, timeoutMs });
    passResults.push({ pass: p, exitCode: res.exitCode, timedOut: res.timedOut, error: res.error ?? null, stdout: res.stdout, stderr: res.stderr, durationMs: res.durationMs });
    last = res;
    if (res.timedOut || res.exitCode !== 0 || res.error) break;
  }
  const base = path.basename(texFile).replace(/\.tex$/i, '');
  const logRel = `${outputDirectory}/${base}.log`;
  const pdfRel = `${outputDirectory}/${base}.pdf`;
  const logBytes = await readMaybe(path.join(workDir, logRel));
  const logText = logBytes ? logBytes.toString('utf8') : '';
  const stderr = last?.stderr ?? '';
  const logTail = logText !== '' ? tailLines(logText) : tailLines(stderr);
  const buildLog = logBytes
    ? { path: logRel, sha256: sha256Hex(logBytes), bytes: logBytes.length }
    : null;
  const exitCode = last?.exitCode ?? null;
  const failed = !last || last.timedOut || last.error || last.exitCode !== 0;
  let pdfStat = null;
  try {
    pdfStat = await stat(path.join(workDir, pdfRel));
  } catch {
    pdfStat = null;
  }
  const pdfOk = Boolean(pdfStat && pdfStat.isFile() && pdfStat.size > 0);
  const finishedAt = now ?? new Date().toISOString();
  const result = {
    ok: false,
    adapter: 'latex-pdf',
    command,
    argv,
    passes: passResults,
    exitCode,
    timedOut: Boolean(last?.timedOut),
    ...(last?.error ? { error: last.error } : {}),
    stdout: passResults.map((p) => p.stdout).join(''),
    stderr,
    logTail,
    pdfRel,
    pdfPath: path.join(workDir, pdfRel),
    buildLog,
    sourceDateEpoch: epoch ?? null,
    startedAt,
    finishedAt,
    durationMs: Date.now() - t0,
  };
  if (failed) {
    return {
      ...result,
      ok: false,
      code: RENDER_ERROR_CODES.LATEX_COMPILE_FAILED,
      reason: last?.timedOut ? 'TIMEOUT' : last?.error ? 'SPAWN_FAILED' : 'NONZERO_EXIT',
    };
  }
  if (!pdfOk) {
    return {
      ...result,
      ok: false,
      code: RENDER_ERROR_CODES.LATEX_COMPILE_FAILED,
      reason: 'PDF_NOT_PRODUCED',
      logTail: tailLines(`${logText}\n${stderr}`.trim()),
    };
  }
  return { ...result, ok: true };
}

/** Convert a failed compile result into the LATEX_COMPILE_FAILED error. */
export function latexFailureError(result, extra = {}) {
  const tail = (result?.logTail ?? []).join('\n');
  return renderError(
    RENDER_ERROR_CODES.LATEX_COMPILE_FAILED,
    `LaTeX 编译失败（exitCode=${result?.exitCode ?? 'null'}${result?.reason ? `，${result.reason}` : ''}${result?.timedOut ? '，超时' : ''}）；不生成候选、不回退假 PDF`,
    { ...extra, exitCode: result?.exitCode ?? null, reason: result?.reason ?? null, argv: result?.argv ?? null, logTail: result?.logTail ?? [] },
    { hint: tail ? `日志尾 ${LATEX_LOG_TAIL_LINES} 行：\n${tail}` : undefined },
  );
}

/** Throw LATEX_COMPILE_FAILED unless the compile result is successful. */
export function assertLatexCompiled(result, extra = {}) {
  if (!result || result.ok !== true) throw latexFailureError(result, extra);
  return result;
}

/**
 * Validate a LaTeX compile result (pure, for `render-record-valid`/tests).
 * Checks exitCode 0, all passes 0, not timed out and a non-empty PDF.
 */
export function validateLatexResult({ result, pdfBytes } = {}) {
  const failures = [];
  if (!result || result.ok !== true) {
    failures.push({ code: RENDER_ERROR_CODES.LATEX_COMPILE_FAILED, detail: `LaTeX 结果未成功：${result?.reason ?? 'unknown'}` });
  }
  if (!result || result.exitCode !== 0) {
    failures.push({ code: RENDER_ERROR_CODES.LATEX_COMPILE_FAILED, detail: `xelatex 退出码非 0：${result?.exitCode ?? 'null'}` });
  }
  if (result?.timedOut) failures.push({ code: RENDER_ERROR_CODES.LATEX_COMPILE_FAILED, detail: 'xelatex 编译超时' });
  if (Array.isArray(result?.passes) && result.passes.some((p) => p.exitCode !== 0 || p.timedOut)) {
    failures.push({ code: RENDER_ERROR_CODES.LATEX_COMPILE_FAILED, detail: 'xelatex 存在失败的编译轮次' });
  }
  const size = Buffer.isBuffer(pdfBytes) ? pdfBytes.length : Number(pdfBytes ?? 0);
  if (size <= 0) failures.push({ code: RENDER_ERROR_CODES.LATEX_COMPILE_FAILED, detail: '未生成非空 PDF 候选' });
  return {
    ok: failures.length === 0,
    failures,
    scope: {
      exitCode: result?.exitCode ?? null,
      passes: result?.passes?.length ?? 0,
      logTailLines: result?.logTail?.length ?? 0,
      pdfBytes: size,
    },
  };
}

/**
 * Engine Phase-0 helper: copy the snapshot template to
 * `50_final/build/template.tex` and image assets to `50_final/build/assets/`.
 * Returns `{templatePath, assets:[{source, path, sha256}]}`.
 */
export async function prepareLatexBuild({ runDir, template, images = [] } = {}) {
  const buildDir = path.join(runDir, '50_final', 'build');
  const assetsDir = path.join(buildDir, 'assets');
  await mkdir(assetsDir, { recursive: true });
  let templatePath = null;
  let templateSha = null;
  if (template) {
    const snapshotPath = typeof template === 'string' ? template : template.snapshotPath ?? template.path;
    if (snapshotPath) {
      const bytes = await readFile(snapshotPath);
      templateSha = sha256Hex(bytes);
      const dest = path.join(buildDir, 'template.tex');
      await writeFileAtomic(dest, bytes);
      templatePath = '50_final/build/template.tex';
    }
  }
  const assets = [];
  for (const img of images) {
    const src = typeof img === 'string' ? img : img.path;
    if (!src) continue;
    const abs = path.isAbsolute(src) ? src : path.join(runDir, src);
    const bytes = await readFile(abs);
    const sha = sha256Hex(bytes);
    if (img && img.sha256 && img.sha256 !== sha) {
      throw renderError(RENDER_ERROR_CODES.LATEX_COMPILE_FAILED, `图片资产哈希不符：${src}（期望 ${img.sha256}，实际 ${sha}）`);
    }
    const base = path.basename(src);
    const dest = path.join(assetsDir, base);
    await writeFileAtomic(dest, bytes);
    assets.push({ source: img?.path ?? src, path: `50_final/build/assets/${base}`, sha256: sha });
  }
  return { templatePath, templateSha256: templateSha, assets };
}
