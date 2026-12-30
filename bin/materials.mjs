#!/usr/bin/env node
/**
 * materials CLI (spec §7.4, C-05).
 *
 *   node bin/materials.mjs runs list [--json]
 *   node bin/materials.mjs status --run <id> [--json]
 *   node bin/materials.mjs verify --run <id> [--gate <VG-id>] [--json]
 *   node bin/materials.mjs claim --run <id> --claim <C-id> [--json]
 *   node bin/materials.mjs evidence verify --run <id> [--deep] [--json]
 *   node bin/materials.mjs migrate [--run <id>] [--dry-run] [--json]
 *   node bin/materials.mjs definitions validate [--json]
 *
 * Global flag: --workspace <dir> (default: cwd).
 * Exit codes:
 *   runs/status/migrate: 0 ok, 2 usage/unreadable/conflict
 *   verify: 0 all pass, 1 any check fails, 2 usage/unreadable, 3 drift vs committed checks
 *   claim: 0 pass, 1 anchor/quote/source/mode failure, 2 usage/missing
 *   evidence verify: 0 pass, 3 mismatch/tamper, 2 unreadable/usage
 *   definitions validate: 0 all valid, 1 errors, 2 usage
 *
 * No third-party dependencies; imports the engine only through src/api.js.
 */

import path from 'node:path';
import process from 'node:process';
import * as api from '../src/api.js';
import { isMaterialsError, formatErrorText } from '../src/errors.js';

const HELP = `materials — dsh-materials-workflow v0.2 CLI

用法:
  node bin/materials.mjs runs [list] [--json] [--workspace <dir>]
  node bin/materials.mjs status --run <runId> [--json] [--workspace <dir>]
  node bin/materials.mjs verify --run <runId> [--gate <VG-id>] [--workspace <dir>]
  node bin/materials.mjs claim --run <runId> --claim <C-id> [--workspace <dir>]
  node bin/materials.mjs evidence verify --run <runId> [--deep] [--json] [--workspace <dir>]
  node bin/materials.mjs migrate [--run <id>] [--dry-run] [--json] [--workspace <dir>]
  node bin/materials.mjs definitions validate [--json] [--workspace <dir>]

说明:
  - runs/status 只读列出 v2 与 v1 legacy/unreadable run（不修改任何文件）。
  - verify 只读重算确定性闸门并输出 JSON；不改状态/证据。
  - claim 只读复跑单条主张的锚点/引文/来源哈希/模式规则；语义支持不由引擎证明。
  - evidence verify 默认浅校验；--deep 重跑 claim/gate 复跑（legacy 归档跳过复跑）。
  - migrate 非破坏、幂等迁移 v1 runs（不修改 runs/）；退出码 2 表示冲突/不可读。
  - definitions validate 校验工作区/用户/内置定义；退出码 1 表示存在 error。
`;

function parseArgv(argv) {
  const flags = { json: false, deep: false, dryRun: false, help: false };
  const positional = [];
  const takesValue = new Set(['workspace', 'run', 'gate', 'claim']);
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (tok === '--help' || tok === '-h') { flags.help = true; continue; }
    if (tok === '--json') { flags.json = true; continue; }
    if (tok === '--deep') { flags.deep = true; continue; }
    if (tok === '--dry-run') { flags.dryRun = true; continue; }
    if (tok.startsWith('--')) {
      const eq = tok.indexOf('=');
      const name = (eq === -1 ? tok.slice(2) : tok.slice(2, eq));
      if (!takesValue.has(name)) {
        throw Object.assign(new Error(`未知选项：--${name}`), { usage: true });
      }
      let value;
      if (eq !== -1) value = tok.slice(eq + 1);
      else {
        value = argv[i + 1];
        if (value === undefined || value.startsWith('--')) throw Object.assign(new Error(`选项 --${name} 缺少取值`), { usage: true });
        i += 1;
      }
      if (value === '') throw Object.assign(new Error(`选项 --${name} 缺少取值`), { usage: true });
      flags[name] = value;
      continue;
    }
    positional.push(tok);
  }
  return { flags, positional };
}

function out(line = '') {
  process.stdout.write(`${line}\n`);
}
function errOut(line = '') {
  process.stderr.write(`${line}\n`);
}
function printJson(value) {
  out(JSON.stringify(value, null, 2));
}

function usageError(message) {
  errOut(`用法错误：${message}`);
  errOut('运行 `node bin/materials.mjs --help` 查看用法。');
  return 2;
}

function formatIssue(i) {
  const parts = [`[${i.file ?? '?'}] ${i.reason ?? 'issue'}`];
  if (i.expectedSha256 || i.actualSha256) parts.push(`expected=${i.expectedSha256 ?? '-'} actual=${i.actualSha256 ?? '-'}`);
  return parts.join(' ');
}

/* --------------------------------- runs --------------------------------- */

async function cmdRuns(ws, flags) {
  const res = await api.getRunStatus(ws, {});
  const runs = res.runs ?? [];
  if (flags.json) {
    printJson({ ok: true, runs, count: runs.length });
    return 0;
  }
  if (runs.length === 0) {
    out('（没有 run；v2 位于 _dsh/runs，v1 legacy 位于 runs/）');
    return 0;
  }
  out(`共 ${runs.length} 个 run（legacy=只读 v0.1；unreadable=无法读取）`);
  for (const r of runs) {
    if (r.unreadable) {
      out(`- ${r.runId}  UNREADABLE  ${r.error ?? 'unknown'}`);
      continue;
    }
    if (r.legacy) {
      out(`- ${r.runId}  LEGACY(v1,只读)  status=${r.status ?? '?'}  stage=${r.currentStage ?? '?'}${r.readOnly ? '  readOnly' : ''}`);
      continue;
    }
    out(`- ${r.runId}  status=${r.status ?? '?'}  revision=${r.revision ?? '?'}  derived=${r.derivedState ?? '?'}  stage=${r.currentStage ?? '-'}  updatedAt=${r.updatedAt ?? '-'}`);
  }
  return 0;
}

/* -------------------------------- status -------------------------------- */

async function cmdStatus(ws, flags) {
  if (!flags.run) return usageError('status 需要 --run <runId>');
  const res = await api.getRunStatus(ws, { run: flags.run });
  if (flags.json) {
    printJson(res);
    return 0;
  }
  if (res.legacy) {
    out(String(res.text ?? 'v1 legacy run（只读视图）'));
    return 0;
  }
  out(`runId: ${res.runId ?? flags.run}`);
  out(`status: ${res.status ?? '?'}   derivedState: ${res.derivedState ?? '?'}   revision: ${res.revision ?? '?'}`);
  if (res.dataRevisions) out(`dataRevisions: coverage=${res.dataRevisions.coverage ?? 0} board=${res.dataRevisions.board ?? 0} evidence=${res.dataRevisions.evidence ?? 0}`);
  out(`currentStage: ${res.currentStage?.id ?? res.currentStage ?? '-'}${res.currentStage?.title ? `（${res.currentStage.title}）` : ''}`);
  if (res.ownerSessionId !== undefined) out(`ownerSessionId: ${res.ownerSessionId ?? '(null)'}`);
  if (res.reconfirm) out(`reconfirm: required（${res.reconfirm.reason ?? '变更'}）`);
  if (res.text) out('');
  if (res.text) out(String(res.text));
  const failed = res.lastChecks ?? res.currentStage?.lastChecks ?? [];
  if (Array.isArray(failed) && failed.some((c) => c && c.ok === false)) {
    out('');
    out('未通过检查：');
    for (const c of failed.filter((x) => x && x.ok === false)) out(`- ${c.checkId ?? '?'} ${c.type ?? ''}: ${c.detail ?? ''}`);
  }
  if (Array.isArray(res.nextActions) && res.nextActions.length > 0) {
    out('');
    out('nextActions:');
    for (const a of res.nextActions.slice(0, 6)) out(`- ${a.tool ?? '?'} ${JSON.stringify(a.args ?? {})}${a.reason ? `  // ${a.reason}` : ''}`);
  }
  return 0;
}

/* -------------------------------- verify -------------------------------- */

async function cmdVerify(ws, flags) {
  if (!flags.run) return usageError('verify 需要 --run <runId>');
  const res = await api.recheck(ws, flags.run, flags.gate ?? null);
  // Spec §7.4: verify always outputs JSON (per-check ok/scope/evidence/reproduce).
  printJson(res);
  return res.exitCode ?? (res.ok ? 0 : 1);
}

/* --------------------------------- claim -------------------------------- */

async function cmdClaim(ws, flags) {
  if (!flags.run) return usageError('claim 需要 --run <runId>');
  if (!flags.claim) return usageError('claim 需要 --claim <C-id>');
  const res = await api.reproduceClaim(ws, flags.run, flags.claim);
  printJson(res);
  return res.exitCode ?? (res.ok ? 0 : 1);
}

/* ----------------------------- evidence verify -------------------------- */

async function cmdEvidence(ws, flags, positional) {
  if (positional[1] !== 'verify') return usageError('evidence 仅支持 `evidence verify`（v0.2 无 evidence build --force）');
  if (!flags.run) return usageError('evidence verify 需要 --run <runId>');
  const res = await api.verifyEvidence(ws, flags.run, { deep: flags.deep === true });
  if (flags.json) {
    printJson(res);
  } else {
    const label = res.ok ? 'PASS' : 'FAIL';
    out(`${label} evidence verify${flags.deep ? ' --deep' : '（浅校验）'}  run=${flags.run}  status=${res.status ?? '?'}${res.legacy ? '  legacy规则' : ''}${res.deepSkipped ? '  deep-skipped(legacy)' : ''}`);
    if (res.checkedAt) out(`checkedAt: ${res.checkedAt}`);
    if (res.deepChecked) out(`deepChecked: claims=${res.deepChecked.claims} gates=${res.deepChecked.gates} skipped=${(res.deepChecked.skipped ?? []).length}`);
    if (Array.isArray(res.issues) && res.issues.length > 0) {
      out(`问题 ${res.issues.length} 项：`);
      for (const i of res.issues) out(`- ${formatIssue(i)}`);
    }
  }
  return res.exitCode ?? (res.ok ? 0 : 3);
}

/* -------------------------------- migrate ------------------------------- */

async function cmdMigrate(ws, flags) {
  const res = await api.migrateRuns(ws, { ...(flags.run ? { run: flags.run } : {}), ...(flags.dryRun ? { dryRun: true } : {}) });
  if (flags.json) {
    printJson(res);
  } else {
    out(`迁移${res.dryRun ? '（dry-run，不写任何文件）' : ''} @ ${res.generatedAt}`);
    for (const r of res.runs ?? []) {
      if (r.status === 'skipped') { out(`- SKIP   ${r.sourceRunId} → ${r.targetId}（已迁移且完整）`); continue; }
      if (r.status === 'planned') { out(`- PLAN   ${r.sourceRunId} → ${r.targetId}${r.wouldSkip ? '（已迁移，将 skip）' : r.wouldResume ? '（中断恢复）' : ''}`); continue; }
      if (r.status === 'conflict' || r.status === 'unreadable') {
        out(`- ${r.status === 'conflict' ? 'CONFLICT' : 'UNREADABLE'}  ${r.sourceRunId}${r.targetId ? ` → ${r.targetId}` : ''}`);
        for (const i of r.issues ?? (r.issue ? [r.issue] : [])) out(`    ${i.code ?? '?'}: ${i.message ?? ''}`);
        continue;
      }
      out(`- ${r.status.toUpperCase()} ${r.sourceRunId} → ${r.targetId}  state=${r.targetStateStatus ?? '?'}  deliverable=${r.deliverablePublished ? 'published' : 'not-published'}${r.deliverableNotPublished && !r.deliverablePublished ? `(${r.deliverableNotPublished})` : ''}`);
      for (const u of r.unsupported ?? []) out(`    unsupported: ${u.code}: ${u.detail}`);
      for (const u of r.unknownFields ?? []) out(`    unknown fields kept in raw copies: ${u.file}: ${u.fields.join(', ')}`);
    }
    const s = res.summary ?? {};
    out(`summary: migrated=${s.migrated ?? 0} resumed=${s.resumed ?? 0} skipped=${s.skipped ?? 0} planned=${s.planned ?? 0} conflicts=${s.conflicts ?? 0} unreadable=${s.unreadable ?? 0} unsupported=${s.unsupported ?? 0}`);
  }
  const bad = (res.summary?.conflicts ?? 0) + (res.summary?.unreadable ?? 0);
  return bad > 0 ? 2 : 0;
}

/* ------------------------------ definitions ----------------------------- */

async function cmdDefinitions(ws, flags, positional) {
  if (positional[1] !== 'validate') return usageError('definitions 仅支持 `definitions validate`');
  const defs = await api.loadDefinitions(ws);
  const diagnostics = api.validateDefinitions(defs);
  const errors = diagnostics.filter((d) => d.severity === 'error');
  const warnings = diagnostics.filter((d) => d.severity !== 'error');
  if (flags.json) {
    printJson({
      ok: errors.length === 0,
      workspace: ws,
      counts: {
        workflows: Object.keys(defs.workflows ?? {}).length,
        presets: Object.keys(defs.presets ?? {}).length,
        rubrics: Object.keys(defs.rubrics ?? {}).length,
        rubricBases: Object.keys(defs.rubricBases ?? {}).length,
      },
      errors: errors.length,
      warnings: warnings.length,
      diagnostics,
    });
  } else {
    const c = {
      workflows: Object.keys(defs.workflows ?? {}).length,
      presets: Object.keys(defs.presets ?? {}).length,
      rubrics: Object.keys(defs.rubrics ?? {}).length,
      rubricBases: Object.keys(defs.rubricBases ?? {}).length,
    };
    out(`definitions validate  workspace=${ws}`);
    out(`loaded: workflows=${c.workflows} presets=${c.presets} rubrics=${c.rubrics} rubricBases=${c.rubricBases}`);
    for (const d of diagnostics) {
      const where = [d.file, d.field].filter(Boolean).join(' ');
      out(`- ${String(d.severity ?? 'error').toUpperCase()} ${d.code ?? 'DIAG'}${where ? ` [${where}]` : ''}: ${d.message ?? ''}`);
    }
    out(errors.length === 0 ? `OK：0 个错误，${warnings.length} 个警告` : `FAIL：${errors.length} 个错误，${warnings.length} 个警告`);
  }
  return errors.length === 0 ? 0 : 1;
}

/* --------------------------------- main --------------------------------- */

async function main() {
  let parsed;
  try {
    parsed = parseArgv(process.argv.slice(2));
  } catch (e) {
    return usageError(e.message);
  }
  const { flags, positional } = parsed;
  if (flags.help || positional.length === 0) {
    out(HELP);
    return flags.help ? 0 : 2;
  }
  const ws = path.resolve(flags.workspace ?? process.cwd());
  const cmd = positional[0];
  try {
    switch (cmd) {
      case 'runs':
        if (positional[1] && positional[1] !== 'list') return usageError(`runs 仅支持 list（收到 ${positional[1]}）`);
        return await cmdRuns(ws, flags);
      case 'status':
        return await cmdStatus(ws, flags);
      case 'verify':
        return await cmdVerify(ws, flags);
      case 'claim':
        return await cmdClaim(ws, flags);
      case 'evidence':
        return await cmdEvidence(ws, flags, positional);
      case 'migrate':
        return await cmdMigrate(ws, flags);
      case 'definitions':
        return await cmdDefinitions(ws, flags, positional);
      default:
        return usageError(`未知命令：${cmd}`);
    }
  } catch (e) {
    if (isMaterialsError(e)) {
      errOut(formatErrorText(e));
      // Usage/unreadable/legacy errors → exit 2 per §7.4.
      return 2;
    }
    errOut(`未处理错误：${e?.stack ?? e?.message ?? String(e)}`);
    return 2;
  }
}

main().then((code) => {
  process.exitCode = code;
}).catch((e) => {
  errOut(`致命错误：${e?.stack ?? e?.message ?? String(e)}`);
  process.exitCode = 2;
});
