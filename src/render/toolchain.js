/**
 * Toolchain capability matrix and preflight (PR-09, spec §9.6 / REQ-FMT-08 /
 * TEST-FMT-10).
 *
 * Blocking rules:
 *  - faithful-reconstruct + format=pdf (latex-pdf): xelatex + ctex + xeCJK +
 *    minimal Chinese smoke compile must all pass, else TOOLCHAIN_MISSING
 *    blocker (suggest --format md).
 *  - docx/pptx/pdf-office: `office` probe must be 'present'; absent or
 *    unverified => TOOLCHAIN_MISSING blocker (suggest --format md|html).
 * Warnings (never block start):
 *  - tesseract missing / required OCR language pack missing (e.g. chi_sim).
 *  - pdftotext missing (pdf sidecar falls back to tex source / skill sidecar;
 *    release gate still requires real smoke on the release machine).
 *
 * Probes are injectable (`probes.xelatex/tesseract/pdftotext/office`, each a
 * function or plain object). Real probes spawn `xelatex --version`,
 * `kpsewhich`, a minimal ctexart smoke compile, `tesseract --version`,
 * `tesseract --list-langs`, `pdftotext -v`. No TeX/Tesseract/Office is
 * bundled or installed by this package.
 */

import { spawn as nodeSpawn } from 'node:child_process';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { RENDER_ERROR_CODES, renderError } from './codes.js';
import { resolveAdapter, isOfficeAdapter } from './record.js';

export const OCR_LANGS_BY_LANGUAGE = Object.freeze({
  'zh-CN': Object.freeze(['chi_sim', 'eng']),
  'zh-TW': Object.freeze(['chi_tra']),
  en: Object.freeze(['eng']),
});

export const OFFICE_STATUSES = Object.freeze(['present', 'absent', 'unverified']);

/** Required tesseract language packs for a requirement language. */
export function requiredOcrLangs(language = 'zh-CN') {
  return [...(OCR_LANGS_BY_LANGUAGE[language] ?? OCR_LANGS_BY_LANGUAGE['zh-CN'])];
}

export const XELATEX_SMOKE_TEX = [
  '\\documentclass[UTF8]{ctexart}',
  '\\begin{document}',
  '中文冒烟测试：材料工作流。',
  '\\end{document}',
  '',
].join('\n');

/* -------------------------------------------------------------------------- */
/* Low-level process capture                                                  */
/* -------------------------------------------------------------------------- */

const MAX_CAPTURE = 128 * 1024;

function execCapture(command, args, { timeoutMs = 8000, cwd, spawnImpl = nodeSpawn } = {}) {
  return new Promise((resolve) => {
    let child;
    let settled = false;
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let timer = null;
    let safety = null;
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (safety) clearTimeout(safety);
      resolve({ stdout, stderr, timedOut, ...payload });
    };
    try {
      child = spawnImpl(command, args, { cwd, env: process.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (err) {
      resolve({ stdout: '', stderr: '', exitCode: null, error: String(err?.message ?? err), timedOut: false });
      return;
    }
    if (child.stdout && typeof child.stdout.on === 'function') {
      child.stdout.on('data', (d) => {
        stdout = (stdout + (Buffer.isBuffer(d) ? d.toString('utf8') : String(d))).slice(-MAX_CAPTURE);
      });
    }
    if (child.stderr && typeof child.stderr.on === 'function') {
      child.stderr.on('data', (d) => {
        stderr = (stderr + (Buffer.isBuffer(d) ? d.toString('utf8') : String(d))).slice(-MAX_CAPTURE);
      });
    }
    child.on('error', (err) => finish({ exitCode: null, error: String(err?.message ?? err) }));
    child.on('close', (code, signal) => finish({ exitCode: typeof code === 'number' ? code : null, signal: signal ?? null }));
    timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
    }, timeoutMs);
    safety = setTimeout(() => finish({ exitCode: null, error: 'timeout', timedOut: true }), timeoutMs + 1500);
  });
}

/* -------------------------------------------------------------------------- */
/* Real probes                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Probe xelatex: `--version`, ctex/xeCJK via kpsewhich, minimal Chinese smoke
 * compile. When `runSmoke` is false the smoke is 'skipped'.
 */
export async function probeXelatex({
  command = 'xelatex',
  kpsewhich = 'kpsewhich',
  runSmoke = true,
  spawnImpl = nodeSpawn,
  timeoutMs = 10000,
  smokeTimeoutMs = 60000,
} = {}) {
  const ver = await execCapture(command, ['--version'], { timeoutMs, spawnImpl });
  if (ver.error || (ver.exitCode !== 0 && !/xetex|xe latex/i.test(`${ver.stdout}\n${ver.stderr}`))) {
    return { found: false, version: null, path: null, ctex: false, xecjk: false, smoke: 'skipped', detail: ver.error ?? `exit ${ver.exitCode}` };
  }
  const combined = `${ver.stdout}\n${ver.stderr}`;
  const versionMatch = /(XeTeX[^\n\r]*|xelatex[^\n\r]*)/i.exec(combined);
  const version = versionMatch ? versionMatch[1].trim() : combined.split('\n')[0].trim();
  const checkSty = async (sty) => {
    const r = await execCapture(kpsewhich, [sty], { timeoutMs, spawnImpl });
    return !r.error && r.exitCode === 0 && r.stdout.trim() !== '';
  };
  const [ctex, xecjk] = await Promise.all([checkSty('ctex.sty'), checkSty('xeCJK.sty')]);
  let smoke = 'skipped';
  if (runSmoke) {
    if (!ctex) {
      smoke = 'fail';
    } else {
      const tmp = await mkdtemp(path.join(os.tmpdir(), 'mw-xelatex-smoke-'));
      try {
        const texPath = path.join(tmp, 'smoke.tex');
        await writeFile(texPath, XELATEX_SMOKE_TEX, 'utf8');
        const r = await execCapture(
          command,
          ['-interaction=nonstopmode', '-halt-on-error', '-output-directory', tmp, texPath],
          { timeoutMs: smokeTimeoutMs, spawnImpl },
        );
        let pdfOk = false;
        try {
          const st = await stat(path.join(tmp, 'smoke.pdf'));
          pdfOk = st.isFile() && st.size > 0;
        } catch {
          pdfOk = false;
        }
        smoke = !r.error && r.exitCode === 0 && pdfOk ? 'pass' : 'fail';
      } finally {
        await rm(tmp, { recursive: true, force: true }).catch(() => {});
      }
    }
  }
  return { found: true, version, path: command, ctex, xecjk, smoke };
}

/** Probe tesseract: `--version` and `--list-langs`; compute missing language packs. */
export async function probeTesseract({
  command = 'tesseract',
  language = 'zh-CN',
  spawnImpl = nodeSpawn,
  timeoutMs = 8000,
} = {}) {
  const requiredLangs = requiredOcrLangs(language);
  const ver = await execCapture(command, ['--version'], { timeoutMs, spawnImpl });
  if (ver.error) {
    return { found: false, version: null, langs: [], requiredLangs, missingLangs: requiredLangs, detail: ver.error };
  }
  const firstLine = `${ver.stdout}\n${ver.stderr}`.split('\n').map((l) => l.trim()).find((l) => l !== '') ?? '';
  const version = /tesseract\s+v?([\w.+-]+)/i.exec(firstLine)?.[1] ?? firstLine;
  const list = await execCapture(command, ['--list-langs'], { timeoutMs, spawnImpl });
  const langs = [];
  const out = `${list.stdout}\n${list.stderr}`;
  for (const raw of out.split('\n')) {
    const line = raw.trim();
    if (line === '' || /^list of available languages/i.test(line) || line.endsWith(':')) continue;
    if (/^[a-z]{3,}(?:_[a-z0-9]+)*$/i.test(line)) langs.push(line);
  }
  const missingLangs = requiredLangs.filter((l) => !langs.includes(l));
  return { found: true, version, langs, requiredLangs, missingLangs };
}

/** Probe pdftotext: `-v` writes version info (often to stderr). */
export async function probePdftotext({ command = 'pdftotext', spawnImpl = nodeSpawn, timeoutMs = 8000 } = {}) {
  const r = await execCapture(command, ['-v'], { timeoutMs, spawnImpl });
  if (r.error) return { found: false, version: null, detail: r.error };
  const out = `${r.stdout}\n${r.stderr}`;
  const m = /pdftotext\s+version\s+([^\s]+)/i.exec(out);
  const first = out.split('\n').map((l) => l.trim()).find((l) => l !== '') ?? '';
  const plausible = m || /pdftotext|poppler/i.test(out) || r.exitCode === 0;
  if (!plausible) return { found: false, version: null, detail: `exit ${r.exitCode}` };
  return { found: true, version: m ? m[1] : first };
}

/**
 * Office tool-surface probe. The real availability signal comes from the DSH
 * Host tool surface (A9), which this pure module cannot see; the default is
 * therefore 'unverified' (blocking for docx/pptx/office-pdf). The Host
 * integration injects the real status; env MATERIALS_OFFICE_STATUS can
 * override for manual runs.
 */
export function probeOffice({ env = process.env } = {}) {
  const override = String(env.MATERIALS_OFFICE_STATUS ?? '').toLowerCase();
  if (OFFICE_STATUSES.includes(override)) {
    return { status: override, detail: `MATERIALS_OFFICE_STATUS=${override}` };
  }
  return {
    status: 'unverified',
    detail: 'Host Office 工具面（A9）未注入预检：无法判定 Office 技能/工具是否可用',
  };
}

/* -------------------------------------------------------------------------- */
/* Capability matrix                                                          */
/* -------------------------------------------------------------------------- */

function fallbackFormatsFor({ preset, presetId, adapter }) {
  if (adapter === 'latex-pdf') return ['md'];
  const formats = Array.isArray(preset?.formats) ? preset.formats : null;
  if (formats) {
    const fb = formats.filter((f) => f === 'md' || f === 'html');
    if (fb.length > 0) return fb;
  }
  if (presetId === 'ppt2book') return ['md'];
  return ['md', 'html'];
}

/**
 * Pure capability matrix (no probes): which external tools a format requires.
 * @returns {{adapter:string, format:string, requires:{xelatex:boolean, office:boolean}, fallbackFormats:string[], blockingTools:string[]}}
 */
export function capabilityMatrix({ format = 'md', workflow, workflowId, preset, presetId, pdfAdapter } = {}) {
  const adapter = resolveAdapter({ format, workflow, workflowId, preset, pdfAdapter });
  const requiresXelatex = adapter === 'latex-pdf';
  const requiresOffice = isOfficeAdapter(adapter);
  const fallbackFormats = fallbackFormatsFor({ preset, presetId, adapter });
  return {
    adapter,
    format,
    requires: { xelatex: requiresXelatex, office: requiresOffice },
    fallbackFormats,
    blockingTools: [...(requiresXelatex ? ['xelatex'] : []), ...(requiresOffice ? ['office'] : [])],
  };
}

async function resolveProbe(probe, defaultsFn, arg = {}) {
  if (probe === undefined || probe === null) return defaultsFn();
  if (typeof probe === 'function') {
    const res = await probe(arg);
    return res ?? defaultsFn();
  }
  return probe;
}

/**
 * Run preflight probes and apply the blocking/warning matrix.
 *
 * @param {object} args
 * @param {string} [args.format] deliverable format md|html|docx|pptx|pdf
 * @param {object} [args.workflow] workflow definition (render.pdf === 'latex')
 * @param {string} [args.workflowId]
 * @param {object} [args.preset] preset definition (formats/defaults)
 * @param {string} [args.presetId]
 * @param {string} [args.language] requirement language (default zh-CN)
 * @param {{status?:string, detail?:string}} [args.office] explicit office probe result
 * @param {{xelatex?:Function|object, tesseract?:Function|object, pdftotext?:Function|object, office?:Function|object}} [args.probes]
 * @param {string} [args.now] checkedAt override (fixed clock for tests)
 * @param {Function} [args.spawnImpl] injectable spawn for real probes
 * @param {object} [args.env]
 * @param {boolean} [args.realXelatexSmoke] run the real Chinese smoke only when needed (default)
 * @returns {Promise<object>} toolchain.json shape `{checkedAt, env, tools, blockers, warnings, ok, requirements}`
 */
export async function preflightToolchain({
  format = 'md',
  workflow,
  workflowId,
  preset,
  presetId,
  language = 'zh-CN',
  office,
  probes = {},
  now,
  spawnImpl = nodeSpawn,
  env = process.env,
} = {}) {
  const matrix = capabilityMatrix({ format, workflow, workflowId, preset, presetId });
  const needsXelatex = matrix.requires.xelatex;
  const needsOffice = matrix.requires.office;
  const requiredLangs = requiredOcrLangs(language);

  const xelatex = await resolveProbe(probes.xelatex, () => probeXelatex({ runSmoke: needsXelatex, spawnImpl }), { runSmoke: needsXelatex });
  const tesseract = await resolveProbe(probes.tesseract, () => probeTesseract({ language, spawnImpl }), { language, requiredLangs });
  const pdftotext = await resolveProbe(probes.pdftotext, () => probePdftotext({ spawnImpl }), {});
  const officeRes = await resolveProbe(
    probes.office,
    () =>
      office && typeof office === 'object'
        ? office
        : typeof office === 'string'
          ? { status: office, detail: `注入的 office 预检状态：${office}` }
          : probeOffice({ env: env ?? process.env }),
    { format, needsOffice },
  );
  const officeStatus = OFFICE_STATUSES.includes(officeRes?.status) ? officeRes.status : 'unverified';

  const xFound = Boolean(xelatex?.found);
  const ctex = Boolean(xelatex?.ctex);
  const xecjk = Boolean(xelatex?.xecjk);
  const smoke = ['pass', 'fail', 'skipped'].includes(xelatex?.smoke) ? xelatex.smoke : 'skipped';
  const xelatexReady = xFound && ctex && xecjk && smoke === 'pass';
  const blockers = [];
  const warnings = [];

  // xelatex: hard blocker for faithful-reconstruct pdf.
  if (needsXelatex && !xelatexReady) {
    let reason;
    if (!xFound) reason = '未找到 xelatex';
    else if (!ctex) reason = '缺少 ctex.sty';
    else if (!xecjk) reason = '缺少 xeCJK.sty';
    else reason = `最小中文冒烟编译未通过（smoke=${smoke}）`;
    blockers.push({
      code: 'TOOLCHAIN_MISSING',
      tool: 'xelatex',
      format: 'pdf',
      blocking: true,
      detail: `faithful-reconstruct/pdf 需要 xelatex + ctex/xeCJK + 中文字体：${reason}`,
      hint: '安装 TeX Live（含 ctex/xeCJK 与中文字体）后重试，或改用 --format md（ppt2book 支持 md 退路，不需要 xelatex）',
    });
  }
  // office: hard blocker for docx/pptx/office-pdf when not 'present'.
  if (needsOffice && officeStatus !== 'present') {
    blockers.push({
      code: 'TOOLCHAIN_MISSING',
      tool: 'office',
      format,
      blocking: true,
      detail: `Office 格式（${format}）要求预检 office=present，实际 ${officeStatus}${officeRes?.detail ? `（${officeRes.detail}）` : ''}`,
      hint: `启用 DSH Office 工具/技能并让 Host 预检返回 present 后重试，或改用 --format ${matrix.fallbackFormats.join('|')}`,
    });
  }

  // Warnings: OCR and pdftotext never block start.
  const tRequired = Array.isArray(tesseract?.requiredLangs) ? tesseract.requiredLangs : requiredLangs;
  const tLangs = Array.isArray(tesseract?.langs) ? tesseract.langs : [];
  const tMissing = Array.isArray(tesseract?.missingLangs) ? tesseract.missingLangs : tRequired.filter((l) => !tLangs.includes(l));
  if (!tesseract?.found) {
    warnings.push({
      code: 'OCR_TOOLCHAIN_MISSING',
      tool: 'tesseract',
      blocking: false,
      detail: '未找到 tesseract：OCR 依赖来源将在 extract 标 failed/uncertain + major 缺口（不阻断启动）；发布门禁要求真实中文 OCR E2E',
    });
  } else if (tMissing.length > 0) {
    warnings.push({
      code: 'OCR_LANG_MISSING',
      tool: 'tesseract',
      blocking: false,
      missingLangs: tMissing,
      requiredLangs: tRequired,
      detail: `tesseract 缺少语言包：${tMissing.join(', ')}（需求语言 ${language} 需要 ${tRequired.join('+')}）；OCR 来源将在 extract 标 failed/uncertain + major 缺口，安装语言包后可重提`,
    });
  }
  if (!pdftotext?.found) {
    warnings.push({
      code: 'PDFTOTEXT_MISSING',
      tool: 'pdftotext',
      blocking: false,
      detail: '未找到 pdftotext：pdf 侧车回退 .tex 源（faithful-reconstruct）或 agent 产出的 50_final/deliverable.txt（office-pdf）；发布门禁要求发布机安装并真实冒烟',
    });
  }

  const tools = {
    xelatex: {
      found: xFound,
      version: xFound ? xelatex?.version ?? null : null,
      path: xFound ? xelatex?.path ?? 'xelatex' : null,
      ctex: xFound ? ctex : false,
      xecjk: xFound ? xecjk : false,
      smoke: xFound ? smoke : 'skipped',
      requiredFor: needsXelatex ? ['pdf'] : [],
      blocking: needsXelatex && !xelatexReady,
    },
    tesseract: {
      found: Boolean(tesseract?.found),
      version: tesseract?.version ?? null,
      langs: tLangs,
      requiredLangs: tRequired,
      missingLangs: tMissing,
      blocking: false,
    },
    pdftotext: {
      found: Boolean(pdftotext?.found),
      version: pdftotext?.version ?? null,
    },
    office: {
      status: officeStatus,
      detail: officeRes?.detail ?? null,
      requiredFor: needsOffice ? [format] : [],
    },
  };

  const checkedAt = now ?? new Date().toISOString();
  return {
    checkedAt,
    env: {
      platform: process.platform,
      node: process.version,
      ...(env?.DSH_VERSION ? { dshVersion: env.DSH_VERSION } : {}),
    },
    tools,
    blockers,
    warnings,
    ok: blockers.length === 0,
    requirements: {
      adapter: matrix.adapter,
      format,
      xelatex: needsXelatex,
      office: needsOffice,
      fallbackFormats: matrix.fallbackFormats,
    },
  };
}

/** Throw TOOLCHAIN_MISSING for any blocking preflight result. */
export function assertPreflight(preflight) {
  if (!preflight || preflight.ok !== false) {
    if (!preflight || preflight.ok !== true) {
      throw renderError(RENDER_ERROR_CODES.TOOLCHAIN_MISSING, '预检结果缺失或不完整，拒绝启动');
    }
    return preflight;
  }
  const b = preflight.blockers?.[0];
  throw renderError(
    RENDER_ERROR_CODES.TOOLCHAIN_MISSING,
    `工具链预检阻断：${b?.detail ?? 'TOOLCHAIN_MISSING'}`,
    { blockers: preflight.blockers, tool: b?.tool ?? null, format: b?.format ?? null },
    { hint: b?.hint },
  );
}

/** Convenience: preflight + assert (throws TOOLCHAIN_MISSING on blockers). */
export async function requireToolchain(args) {
  const preflight = await preflightToolchain(args);
  return assertPreflight(preflight);
}
