/**
 * DSH adapter: global synchronous file-write guard (spec §2.6, B-06).
 *
 * `ctx.tools.guard` is a BEST-EFFORT interception against accidental or
 * prompt-guided edits. It is NOT a security boundary: shell tools
 * (pwsh/bash/terminal_*), PTC run_code, MCP tools, Office/skill internals and
 * command handlers bypass it; the authoritative protections are submit-time
 * hash recomputation and gate re-checks (manifest-integrity, render-record-valid,
 * final-map-valid, evidence verify). This module never claims shell writes are
 * protected.
 *
 * Covered write tools: `write`, `edit`, `apply_patch` (parses `args.input` for
 * `*** Add/Update/Delete File:` and `*** Move to:` — the v0.1 guard missed it)
 * and `str_replace_editor` (`create`/`str_replace`/`insert` commands write
 * `args.path`; `view` is read-only).
 *
 * Protected paths follow spec §2.6, classified by the current stage and the
 * run's render adapter (read from the run's own snapshots; guard never trusts
 * the model):
 *   always deny: **\/.workflow/**, <work>\/runs\/*\/{00_intake,units,board,ledger}/**
 *     (and 40_verify/**, extraction/index.jsonl, extraction top-level files),
 *     .intake/.start.lock/.migrate.lock, evidence/**, requirements/**,
 *     deliverables/** (plus custom evidence/deliverable directories),
 *     50_final/render.json, deliverable.txt, traceability.json;
 *   active runs: sources.dirs are frozen;
 *   render stage only, per adapter:
 *     office-docx|office-pptx|office-pdf → 50_final/candidate/<deliverable.file>,
 *       50_final/render-notes.json, 50_final/final-map.json;
 *     latex-pdf → 50_final/build/**, 50_final/final-map.json, 50_final/render-notes.json;
 *     builtin-md|builtin-html → nothing under 50_final/**;
 *   ordinary producer paths (10_brief/**, 15_outline/**, 20_corpus/**, 25_plan/**,
 *   30_draft/**, extraction/<S###>/**, .dsh/materials/**, test/**, …) are allowed.
 *
 * Windows: paths are normalized (backslashes, drive letters, case-insensitive
 * comparisons) before matching.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

import { isPathInside } from '../fsx.js';
import { getWorkspaceSync } from './workspace.js';

const SKIP_TOP = new Set([
  'node_modules', '.git', '.dsh', 'sources', 'requirements', 'evidence', 'deliverables',
  'tests', 'test', 'src', 'templates', 'docs', 'scripts', 'formal', 'harness', 'locale',
]);
const GUARD_DIAGNOSTIC_LIMIT = 100;
const diagnostics = [];

/** Recent guard denials (bounded, in-memory diagnostics; not a durable audit log). */
export function getGuardDiagnostics() {
  return diagnostics.slice();
}

export function clearGuardDiagnostics() {
  diagnostics.length = 0;
}

function recordDiagnostic(entry) {
  diagnostics.push(entry);
  if (diagnostics.length > GUARD_DIAGNOSTIC_LIMIT) diagnostics.splice(0, diagnostics.length - GUARD_DIAGNOSTIC_LIMIT);
}

function toPosix(value) {
  return String(value).replace(/\\/g, '/');
}

function isWindows(platform = process.platform) {
  return platform === 'win32';
}

function normSegment(value, ci) {
  return ci ? value.toLowerCase() : value;
}

/** Normalize a workspace-relative directory from a requirement: POSIX, no `./`, no duplicate/edge slashes. */
function normRelDir(value, ci) {
  let s = toPosix(String(value ?? '')).trim();
  s = s.replace(/^(?:\.\/)+/, '').replace(/\/+/g, '/').replace(/^\/+|\/+$/g, '');
  if (s === '.' || s === '') return '';
  return ci ? s.toLowerCase() : s;
}

function readJsonSyncSafe(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function isDirectory(dir) {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

/* ========================================================================== */
/* Patch / tool target extraction                                             */
/* ========================================================================== */

/**
 * Extract every path mutated by an apply_patch text. Mirrors the upstream
 * parser (dsh-fs-patch/src/parse.ts, Codex-compatible):
 *   - the whole patch is trimmed; an optional `<<EOF … EOF` heredoc wrapper is
 *     stripped; first line must be `*** Begin Patch`, last `*** End Patch`;
 *   - `*** Add File: `, `*** Update File: `, `*** Delete File: ` start operations;
 *   - inside an update, `*** Move to: ` names the destination (mutated too);
 *   - added lines start with `+`, context lines with a space, so header-like
 *     text inside content is not mistaken for an operation header.
 * A malformed patch is rejected by the real tool before any write; for extra
 * safety (and when content does not follow the grammar) we still scan raw
 * lines for headers at column 0.
 *
 * @returns {string[]} target paths in patch order (deduplicated)
 */
export function parsePatchTargets(patchText) {
  if (typeof patchText !== 'string' || patchText.trim() === '') return [];
  const ADD = '*** Add File: ';
  const DELETE = '*** Delete File: ';
  const UPDATE = '*** Update File: ';
  const MOVE = '*** Move to: ';
  const BEGIN = '*** Begin Patch';
  const END = '*** End Patch';
  let lines = patchText.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  if (lines.length >= 4) {
    const first = lines[0].trim();
    const last = lines[lines.length - 1].trim();
    if (['<<EOF', "<<'EOF'", '<<"EOF"'].includes(first) && last.endsWith('EOF')) {
      lines = lines.slice(1, -1);
    }
  }
  const targets = [];
  const hasBegin = lines.length > 0 && lines[0].trim() === BEGIN;
  const start = hasBegin ? 1 : 0;
  let inUpdate = false;
  for (let i = start; i < lines.length; i += 1) {
    const raw = lines[i];
    const isLast = i === lines.length - 1;
    // Mirror dsh-fs-patch parse.ts: inside an update, only trailing whitespace
    // is stripped (so a space-prefixed context line can never look like a
    // header); the final `*** End Patch` is trimmed.
    const header = inUpdate && !isLast ? raw.replace(/\s+$/u, '') : raw.trim();
    if (header === END) break;
    if (header.startsWith(ADD)) {
      targets.push(header.slice(ADD.length));
      inUpdate = false;
      continue;
    }
    if (header.startsWith(DELETE)) {
      targets.push(header.slice(DELETE.length));
      inUpdate = false;
      continue;
    }
    if (header.startsWith(UPDATE)) {
      targets.push(header.slice(UPDATE.length));
      inUpdate = true;
      continue;
    }
    if (inUpdate && raw.startsWith(MOVE)) {
      targets.push(raw.replace(/\s+$/u, '').slice(MOVE.length));
      continue;
    }
    if (!inUpdate && raw.startsWith(MOVE)) {
      // Malformed/out-of-place move: scan conservatively.
      targets.push(raw.replace(/\s+$/u, '').slice(MOVE.length));
    }
  }
  // Fallback scan for malformed input without a Begin marker: any column-0
  // header-looking line is treated as a target (fail closed for these words).
  if (!hasBegin) {
    for (const raw of lines) {
      for (const prefix of [ADD, DELETE, UPDATE, MOVE]) {
        if (raw.startsWith(prefix)) targets.push(raw.replace(/\s+$/u, '').slice(prefix.length));
      }
    }
  }
  const cleaned = targets
    .map((p) => (typeof p === 'string' ? p.trim() : ''))
    // A quoted path is not part of the upstream grammar; only strip a single
    // pair of matching quotes if present (defensive, no silent path loss).
    .map((p) => {
      if (p.length >= 2 && ((p.startsWith('"') && p.endsWith('"')) || (p.startsWith("'") && p.endsWith("'")))) return p.slice(1, -1);
      return p;
    })
    .filter((p) => p.length > 0);
  return [...new Set(cleaned)];
}

/**
 * Paths a write-capable tool call may mutate. Returns `[{path, kind}]`.
 * Read-only calls (str_replace_editor `view`, non-write tools) return [].
 */
export function extractWriteTargets(toolName, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return [];
  if (toolName === 'write' || toolName === 'edit') {
    const target = args.file_path ?? args.filePath ?? args.path;
    return typeof target === 'string' && target !== '' ? [{ path: target, kind: toolName }] : [];
  }
  if (toolName === 'apply_patch') {
    return parsePatchTargets(args.input).map((p) => ({ path: p, kind: 'apply_patch' }));
  }
  if (toolName === 'str_replace_editor') {
    if (args.command === 'view') return [];
    return typeof args.path === 'string' && args.path !== '' ? [{ path: args.path, kind: `str_replace_editor:${String(args.command ?? '')}` }] : [];
  }
  return [];
}

/* ========================================================================== */
/* Run context discovery (synchronous; best-effort)                           */
/* ========================================================================== */

function runContextFromDir(runDir, runId, platform) {
  const state = readJsonSyncSafe(path.join(runDir, '.workflow', 'state.json'));
  const requirement = readJsonSyncSafe(path.join(runDir, '.workflow', 'requirement.json'));
  const workflow = readJsonSyncSafe(path.join(runDir, '.workflow', 'definition.json'));
  const stages = Array.isArray(state?.stages) ? state.stages : [];
  const current = Number.isInteger(state?.currentStageIndex) ? stages[state.currentStageIndex] : null;
  const renderStage = Boolean(current && current.kind === 'render' && state?.status === 'active');
  let adapter = null;
  if (renderStage) {
    const format = requirement?.deliverable?.format ?? null;
    const kind = workflow?.render?.adapters?.[format] ?? null;
    if (kind === 'builtin') adapter = format === 'html' ? 'builtin-html' : format === 'md' ? 'builtin-md' : null;
    else if (kind === 'office') adapter = ['docx', 'pptx', 'pdf'].includes(format) ? `office-${format}` : null;
    else if (kind === 'latex') adapter = 'latex-pdf';
  }
  const runDirPosix = toPosix(path.resolve(runDir));
  return {
    runDir: path.resolve(runDir),
    runDirPosix,
    runId,
    state,
    requirement,
    workflow,
    currentStageKind: current?.kind ?? null,
    renderStage,
    adapter,
    active: state?.status === 'active',
    displayName: runId ?? path.basename(runDir),
  };
}

/**
 * Scan the workspace for run directories (`<work>/runs/<runId>` and legacy
 * `runs/<runId>`), depth-limited to plausible work directories. Missing/
 * unreadable state is still treated as a run directory (fail closed for
 * engine-owned paths; 50_final stays denied).
 */
export function scanRunContexts(workspace, { platform = process.platform } = {}) {
  const ws = path.resolve(workspace);
  const seenDirs = new Set();
  const runDirs = [];
  const addRunsDir = (runsDir) => {
    if (!isDirectory(runsDir)) return;
    let entries;
    try {
      entries = readdirSync(runsDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const runDir = path.resolve(runsDir, entry.name);
      if (seenDirs.has(runDir)) continue;
      seenDirs.add(runDir);
      runDirs.push({ runDir, runId: entry.name });
    }
  };
  addRunsDir(path.join(ws, 'runs'));
  let top = [];
  try {
    top = readdirSync(ws, { withFileTypes: true });
  } catch {
    top = [];
  }
  for (const entry of top) {
    if (!entry.isDirectory() || SKIP_TOP.has(entry.name)) continue;
    const base = path.join(ws, entry.name);
    addRunsDir(path.join(base, 'runs'));
    // custom nested work dir (e.g. out/work): one more level, skipped names excluded.
    let sub = [];
    try {
      sub = readdirSync(base, { withFileTypes: true });
    } catch {
      sub = [];
    }
    for (const e2 of sub) {
      if (!e2.isDirectory() || SKIP_TOP.has(e2.name) || e2.name === 'runs') continue;
      addRunsDir(path.join(base, e2.name, 'runs'));
    }
  }
  return runDirs.map(({ runDir, runId }) => runContextFromDir(runDir, runId, platform));
}

function findRunForTarget(workspace, relPosix, runs, { platform } = {}) {
  const ci = isWindows(platform);
  const relNorm = ci ? relPosix.toLowerCase() : relPosix;
  let best = null;
  for (const run of runs) {
    const runRel = toPosix(path.relative(path.resolve(workspace), run.runDir));
    const norm = ci ? runRel.toLowerCase() : runRel;
    if (relNorm === norm || relNorm.startsWith(`${norm}/`)) {
      if (!best || norm.length > best.norm.length) best = { run, norm };
    }
  }
  if (best) {
    const runRelPart = relPosix.slice(best.norm.length + 1);
    return { run: best.run, runRel: runRelPart };
  }
  // Target inside a run dir not covered by the bounded scan (deep custom work
  // dir, or a not-yet-existing run directory): derive the run boundary from the
  // `runs/<runId>` segment itself and load its snapshots (if any).
  const parts = relPosix.split('/');
  for (let i = parts.length - 2; i >= 0; i -= 1) {
    if (normSegment(parts[i], ci) !== 'runs') continue;
    const runRelPrefix = parts.slice(0, i + 2).join('/');
    const runDir = path.resolve(workspace, ...runRelPrefix.split('/'));
    if (!isDirectory(runDir)) {
      // Not an existing run directory (e.g. `sources/runs/foo/...` in a source
      // tree): do not invent a run boundary. Any real engine paths there
      // (`.workflow`, `.intake`, locks) are still denied by the generic rules.
      continue;
    }
    const run = runContextFromDir(runDir, parts[i + 1], platform);
    return { run, runRel: parts.slice(i + 2).join('/') };
  }
  return null;
}

/* ========================================================================== */
/* Path classification                                                        */
/* ========================================================================== */

function deny(rule, reason) {
  return { deny: true, rule, reason };
}

function allow() {
  return { deny: false, rule: 'allowed', reason: null };
}

function finalDecision(run, runParts, { platform } = {}) {
  const ci = isWindows(platform);
  const rest = runParts.slice(1).map((p) => normSegment(p, ci));
  const base = rest[0];
  // Engine-only files under 50_final (always denied, every stage/adapter).
  if (base === 'render.json') return deny('final-render-record', '50_final/render.json 永远由引擎生成，agent 不得写入');
  if (base === 'deliverable.txt') return deny('final-sidecar', '50_final/deliverable.txt（候选侧车）由引擎生成，agent 不得写入');
  if (base === 'traceability.json') return deny('final-traceability', '50_final/traceability.json（最终追踪矩阵）由引擎生成，agent 不得写入');
  if (rest.length === 0) return deny('final-dir', '50_final/ 目录由引擎/渲染流程管理，不能直接写入');
  if (!run.renderStage) {
    return deny('final-outside-render', '50_final/** 仅在 render 阶段按 adapter 放行；当前阶段 agent 不得写入（生产产物写到 10_brief/15_outline/20_corpus/25_plan/30_draft）');
  }
  const adapter = run.adapter;
  if (!adapter) {
    return deny('final-adapter-unknown', '无法从当前 run 快照确定 render adapter（或 adapter 未知）：50_final/** 一律拒绝');
  }
  if (adapter === 'builtin-md' || adapter === 'builtin-html') {
    return deny('final-builtin-adapter', `${adapter} 的 50_final/**（候选、render.json、deliverable.txt、traceability.json、final-map.json）全部由引擎生成，agent 不得写入`);
  }
  if (adapter === 'latex-pdf') {
    if (base === 'build' && rest.length >= 2) return allow();
    if (base === 'final-map.json' && rest.length === 1) return allow();
    if (base === 'render-notes.json' && rest.length === 1) return allow();
    return deny('final-latex-path', 'latex-pdf 在 render 阶段仅允许 agent 写 50_final/build/**（如 textbook.tex）、50_final/final-map.json、50_final/render-notes.json；候选/render.json/deliverable.txt/traceability.json 由引擎生成');
  }
  if (adapter.startsWith('office-')) {
    if (base === 'render-notes.json' && rest.length === 1) return allow();
    if (base === 'final-map.json' && rest.length === 1) return allow();
    if (base === 'candidate') {
      const expected = run.requirement?.deliverable?.file ?? null;
      if (expected && rest.length === 2 && normSegment(rest[1], ci) === normSegment(expected, ci)) return allow();
      return deny('final-office-candidate', `office 渲染在 render 阶段仅允许写候选文件 50_final/candidate/<deliverable.file>${expected ? `（${expected}）` : '（当前无法确定 deliverable.file）'}；其他候选路径/子目录被拒绝`);
    }
    return deny('final-office-path', 'office 适配器在 render 阶段仅允许 agent 写 50_final/candidate/<deliverable.file>、50_final/render-notes.json、50_final/final-map.json；其余 50_final/**（含 render.json、deliverable.txt、traceability.json、build）由引擎生成');
  }
  return deny('final-adapter-unknown', `未知 render adapter（${adapter}）：50_final/** 一律拒绝`);
}

/**
 * Classify a workspace-relative path (POSIX style, no leading slash) against
 * the protection rules. Pure apart from the supplied run contexts.
 *
 * @param {{workspace: string, relPosix: string, tool?: string, runs: object[], materialsSignal: boolean, platform?: string}} input
 * @returns {{deny: boolean, rule: string, reason: string|null}}
 */
export function classifyWorkspacePath({ workspace, relPosix, tool = null, runs = [], platform = process.platform } = {}) {
  const ci = isWindows(platform);
  const rawParts = relPosix.split('/').filter((p) => p !== '');
  const lowParts = rawParts.map((p) => normSegment(p, ci));
  const lower = lowParts.join('/');

  // 1) Run-relative rules (any run directory).
  const located = findRunForTarget(workspace, relPosix, runs, { platform });
  if (located) {
    const { run, runRel } = located;
    if (runRel === '') return deny('run-root', 'run 目录本身由引擎管理，不能直接写入');
    const runParts = runRel.split('/').filter(Boolean);
    const runLow = runParts.map((p) => normSegment(p, ci));
    const first = runLow[0];
    if (runLow.includes('.intake')) return deny('intake-dir', '.intake/**（命令请求与启动幂等索引）由引擎所有，agent 不得写入');
    if (runLow.includes('.start.lock') || runLow.includes('.migrate.lock')) return deny('engine-lock', '.start.lock/.migrate.lock 是引擎全局锁，agent 不得写入');
    if (runLow.includes('.workflow')) {
      return deny('run-workflow', '运行的 .workflow/**（状态、定义快照、事件、journal、锁、幂等）由引擎所有，agent 不得写入');
    }
    if (first === '00_intake') return deny('run-intake', '00_intake/**（manifest、需求卡、来源清单）由引擎所有，agent 不得写入');
    if (first === 'units') return deny('run-units', 'units/**（单元清单）由引擎所有，agent 不得写入');
    if (first === 'board') return deny('run-board', 'board/**（任务板）由引擎所有，只经 materials_task 修改');
    if (first === 'ledger') return deny('run-ledger', 'ledger/**（覆盖账本、缺口、权威、冲突台账）由引擎所有，只经 materials_ledger 修改');
    if (first === '40_verify') return deny('run-verify', '40_verify/**（验证报告与聚合）由引擎所有，只经 materials_verify 提交');
    if (first === 'extraction') {
      if (runLow.length >= 3) return allow();
      return deny('run-extraction-index', 'extraction/index.jsonl 与 extraction 顶层文件由引擎所有；agent 仅可写 extraction/<S###>/**（技能提取产物）');
    }
    if (first === '50_final') return finalDecision(run, runParts, { platform });
    // Ordinary producer paths: 10_brief/**, 15_outline/**, 20_corpus/**, 25_plan/**, 30_draft/**, logs/**, …
    return allow();
  }

  // 2) Workspace-level protected segments (anywhere in the workspace).
  if (lowParts.includes('.workflow')) {
    return deny('workflow-dir', '.workflow/** 由引擎所有（运行状态/定义/事件/锁/幂等），agent 不得写入');
  }
  if (lowParts.includes('.intake')) {
    return deny('intake-dir', '.intake/**（命令请求与启动幂等索引）由引擎所有，agent 不得写入');
  }
  if (lowParts.includes('.start.lock') || lowParts.includes('.migrate.lock')) {
    return deny('engine-lock', '.start.lock/.migrate.lock 是引擎全局锁，agent 不得写入');
  }

  // 3) Engine-owned top-level directories: ALWAYS denied for agent file tools
  //    in the calling session's workspace (spec §2.6 "永远拒绝 agent 写入").
  //    Ordinary paths in other projects (src/, notes, test/, sources/ before a
  //    run, .dsh/materials/, …) are unaffected; writes that resolve outside
  //    this workspace are not classified by this guard at all.
  const top = lowParts[0];
  if (['requirements', 'evidence', 'deliverables'].includes(top)) {
    if (top === 'requirements') return deny('requirements-dir', 'requirements/**（引擎写出的有效需求单）由引擎所有，仅供 materials_revise/启动流程写入；agent 不得写入');
    if (top === 'evidence') return deny('evidence-dir', 'evidence/**（证明包）由引擎所有；agent 不得写入');
    return deny('deliverables-dir', 'deliverables/** 只在 publish 阶段由引擎原子发布；agent 不得写入');
  }
  // Custom evidence/deliverables directories declared by a run's requirement.
  for (const run of runs) {
    const dirs = run.requirement?.directories ?? {};
    for (const [key, label] of [['evidence', '自定义 evidence 目录'], ['deliverables', '自定义 deliverables 目录']]) {
      const rel = dirs[key];
      if (typeof rel !== 'string' || rel.trim() === '') continue;
      const norm = normRelDir(rel, ci);
      if (norm === '') continue;
      if (lower === norm || lower.startsWith(`${norm}/`)) {
        return deny(`custom-${key}-dir`, `${label}（${rel}）由引擎所有，agent 不得写入`);
      }
    }
  }

  // 4) Frozen sources of active runs.
  for (const run of runs) {
    if (!run.active) continue;
    const dirs = Array.isArray(run.requirement?.sources?.dirs) ? run.requirement.sources.dirs : [];
    for (const dir of dirs) {
      if (typeof dir !== 'string' || dir.trim() === '') continue;
      const norm = normRelDir(dir, ci);
      if (norm === '') continue;
      if (lower === norm || lower.startsWith(`${norm}/`)) {
        return deny('sources-frozen', `来源目录 ${dir} 在 run ${run.displayName} 启动后冻结（活跃 run 的 sources.dirs 不可改/增/删）；需要新素材请新建 run`);
      }
    }
  }

  return allow();
}

/* ========================================================================== */
/* Evaluation                                                                 */
/* ========================================================================== */

/**
 * Evaluate one tool call against the guard rules. Exported for tests and for
 * the `ctx.tools.guard` adapter.
 *
 * @param {{workspace: string, tool: string, args: object, platform?: string, runs?: object[]}} input
 * @returns {{deny: boolean, rule: string, reason: string|null, targets?: object[]}}
 */
export function evaluateGuard({ workspace, tool, args, platform = process.platform, runs = null } = {}) {
  const targets = extractWriteTargets(tool, args);
  if (targets.length === 0 || typeof workspace !== 'string' || workspace === '') return allow();
  const ws = path.resolve(workspace);
  const ci = isWindows(platform);
  const runList = Array.isArray(runs) ? runs : scanRunContexts(ws, { platform });
  for (const target of targets) {
    let abs;
    if (path.isAbsolute(target.path)) abs = path.resolve(target.path);
    else {
      const normal = toPosix(target.path);
      if (/^[A-Za-z]:\//.test(normal) || normal.startsWith('//')) abs = path.resolve(target.path);
      else abs = path.resolve(ws, target.path);
    }
    // Only paths inside this workspace are classified; writes to other
    // workspaces/absolute locations are left to their own protection/engine
    // integrity checks (this guard must not break unrelated workspaces).
    if (!isPathInside(ws, abs, { platform })) {
      if (ci ? abs.toLowerCase() === ws.toLowerCase() : abs === ws) {
        return deny('workspace-root', '不能写入工作区根目录本身');
      }
      continue;
    }
    let rel = path.relative(ws, abs);
    rel = toPosix(rel);
    const decision = classifyWorkspacePath({ workspace: ws, relPosix: rel, tool, runs: runList, platform });
    if (decision.deny) return { ...decision, target: rel, targets };
  }
  return { ...allow(), targets };
}

/**
 * Create the synchronous guard callback for `ctx.tools.guard(guard)`.
 * Reads the workspace from `exec.agent` + `workingDirectory.get` (never
 * process.cwd); no agent/workspace → allow (best-effort; other callers such as
 * shell/MCP bypass the guard anyway).
 *
 * @param {object} ctx plugin context
 * @param {{platform?: string, onDiagnostic?: Function}} [options]
 */
export function createGuard(ctx, options = {}) {
  const platform = options.platform ?? process.platform;
  const logger = ctx?.logger;
  return function guard(exec) {
    try {
      const tool = exec?.name;
      if (tool !== 'write' && tool !== 'edit' && tool !== 'apply_patch' && tool !== 'str_replace_editor') return undefined;
      const args = exec?.arguments;
      if (!args || typeof args !== 'object') return undefined;
      const agent = exec?.agent;
      const session = agent?.session;
      const workspace = getWorkspaceSync(ctx, session, { allowHeaderFallback: true });
      if (!workspace) return undefined;
      const result = evaluateGuard({ workspace, tool, args, platform });
      if (!result.deny) return undefined;
      const diagnostic = {
        at: new Date().toISOString(),
        tool,
        target: result.target ?? null,
        rule: result.rule,
        reason: result.reason,
        agent: session?.id ?? null,
      };
      recordDiagnostic(diagnostic);
      try {
        options.onDiagnostic?.(diagnostic);
      } catch {
        /* diagnostics callback must never affect the guard decision */
      }
      try {
        if (logger && typeof logger.warn === 'function') logger.warn(`materials-workflow guard: deny ${tool} ${result.target ?? ''} (${result.rule})`);
      } catch {
        /* logging must not affect the guard decision */
      }
      return {
        reason: `materials-workflow 守卫拒绝 ${tool} 写入 ${result.target ?? ''}：${result.reason}。（best-effort 防误操作；权威是提交时哈希复核与闸门；shell/命令不受此守卫约束）`,
      };
    } catch {
      // The guard is best-effort; never break unrelated tool calls with a guard
      // bug. Engine integrity checks remain authoritative.
      return undefined;
    }
  };
}

export default createGuard;
