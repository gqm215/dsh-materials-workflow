/**
 * Approval cards appended to `00_intake/requirement-card.md` (spec §5.9.1,
 * TEST-GATE-06). Deterministic text from current state/definition/files.
 */

import path from 'node:path';
import { readJsonIfExists } from '../fsx.js';
import { nowIso } from '../time.js';
import { summarizeGaps } from './subjects.js';
import { readBoard, listVerifyTasks } from './board-lite.js';
import { renderRequirementCard } from './requirement.js';
import { normalizeText } from './util.js';

async function shaOrNull(file) {
  try {
    const { hashFile } = await import('../fsx.js');
    return await hashFile(file);
  } catch {
    return null;
  }
}

const GATE_LABEL = Object.freeze({ requirement: '需求确认门', plan: '计划确认门', final: '最终确认门', custom: '自定义确认门', change: '变更重确认' });

export function gateLabel(gate) {
  return GATE_LABEL[gate] ?? String(gate);
}

export function approvalOptions() {
  return [
    { id: 'approve', label: '批准并继续' },
    { id: 'reject', label: '驳回并修改' },
  ];
}

export function approvalQuestionText({ gate, stageDef, state, title }) {
  if (gate === 'change') {
    return `需求/计划发生变更，需要重新确认后再继续（${state.reconfirm?.reason ?? '变更'}）。请确认是否接受变更并继续？`;
  }
  return stageDef?.question ?? `请确认${gateLabel(gate)}（${title ?? ''}）是否可以继续？`;
}

/**
 * Build the human-readable approval card for the current gate. Contains the
 * content required by §5.9.1 / TEST-GATE-06 plus the bound subjectHash.
 */
export async function buildApprovalCard({ gate, stageDef = null, state, requirement, workflow = null, preset = null, runDir, subjects, subjectHash, approvalId = null, decision = null }) {
  const lines = [];
  const title = gate === 'change' ? '变更重确认' : gateLabel(gate);
  lines.push(`## 确认卡：${title}（stage=${stageDef?.id ?? state.stages[state.currentStageIndex]?.id ?? '?'}，gate=${gate}）`);
  lines.push('');
  lines.push(`- runId：${state.runId}`);
  lines.push(`- revision（提问时）：${state.revision}`);
  if (approvalId) lines.push(`- 审批记录：${approvalId}${decision ? `（${decision}）` : ''}`);
  lines.push(`- subjectHash：\`${subjectHash}\``);
  lines.push(`- subjects：\`${JSON.stringify(subjects)}\``);
  lines.push(`- 展示时间：${nowIso()}`);
  lines.push('');

  if (gate === 'requirement') {
    lines.push(renderRequirementCard(requirement));
    lines.push('');
    const toolchain = await readJsonIfExists(path.join(runDir, '00_intake', 'toolchain.json')).catch(() => null);
    lines.push('### 预检与告警');
    lines.push('');
    if (toolchain?.missing?.length > 0 || toolchain?.warnings?.length > 0) {
      for (const m of toolchain.missing ?? []) lines.push(`- 缺失工具：${m}`);
      for (const w of toolchain.warnings ?? []) lines.push(`- 告警：${typeof w === 'string' ? w : JSON.stringify(w)}`);
    } else {
      lines.push('- 预检结果：未记录工具链硬阻断（详见 00_intake/toolchain.json，如有）。');
    }
    lines.push('- 来源清单：启动时已冻结（00_intake/manifest.jsonl）；来源变更需新运行。');
  } else if (gate === 'plan') {
    const board = await readBoard(runDir, { runId: state.runId });
    const tasks = (board.tasks ?? []).filter((t) => t.kind !== 'verify');
    const builder = (workflow?.stages ?? []).find((s) => s.kind === 'workflow' || s.produces === 'plan') ?? {};
    const cfg = workflow?.ledger?.coverage ?? {};
    const gapStrategy = {
      allowGaps: cfg.allowGaps !== false,
      allowUnmetAcceptance: cfg.allowUnmetAcceptance === true,
      acceptKinds: Array.isArray(cfg.acceptKinds) ? cfg.acceptKinds : [],
      exclusionReasons: Array.isArray(cfg.exclusionReasons) ? cfg.exclusionReasons : ['duplicate', 'out-of-scope', 'obsolete', 'unreadable', 'user-excluded', 'unit-vanished'],
      imageMode: cfg.imageMode ?? 'original',
    };
    lines.push('### 执行计划（WBS）');
    lines.push('');
    lines.push(`- scopeHash：\`${board.scopeHash ?? ''}\``);
    lines.push(`- 任务数：${tasks.length}（producer=${tasks.filter((t) => t.role === 'producer').length}）`);
    if (tasks.length === 0) lines.push('- （尚未创建任务：计划阶段需通过 materials_task create 建立 WBS；否则 plan-board 闸门不会通过）');
    for (const t of tasks) {
      lines.push(`- ${t.id} [${t.kind}/${t.role}] ${t.title} — stage=${t.stageId}，blockedBy=[${(t.blockedBy ?? []).join(',')}]，covers=${t.covers ? JSON.stringify(t.covers) : '—'}`);
    }
    lines.push('');
    lines.push('### 验证方案');
    lines.push('');
    const vt = workflow?.verification?.tasks ?? [];
    lines.push(`- 验证任务：${vt.length} 个；criticalDomains=${(workflow?.verification?.criticalDomains ?? []).join(', ') || '（无）'}；rubric=${workflow?.verification?.rubric ?? workflow?.rubric ?? preset?.rubric ?? '（无）'}`);
    for (const t of vt) lines.push(`  - ${t.id}：${t.title}（role=${t.role}，covers=${(t.covers ?? []).join(', ')}）`);
    lines.push('');
    lines.push('### 预算与缺口策略');
    lines.push('');
    lines.push(`- 预算：maxWallMs=${requirement?.budget?.maxWallMs ?? workflow?.budget?.maxWallMs ?? '?'}，maxSubagents=${requirement?.budget?.maxSubagents ?? workflow?.budget?.maxSubagents ?? '?'}，longRunning=${Boolean(requirement?.budget?.longRunning ?? workflow?.budget?.longRunning)}`);
    lines.push(`- 缺口策略：${JSON.stringify(gapStrategy)}`);
    const gaps = summarizeGaps(await readJsonIfExists(path.join(runDir, 'ledger', 'gaps.json')).catch(() => null));
    lines.push(`- 当前缺口：open=${gaps.open}，accepted=${gaps.accepted}，resolved=${gaps.resolved}`);
    lines.push('- 计划确认后 WBS 结构不得再变更（范围变化走 materials_revise → 重确认）。');
  } else if (gate === 'final') {
    const file = requirement.deliverable.file;
    const candSha = await shaOrNull(path.join(runDir, '50_final', 'candidate', file));
    const sidecar = await readJsonIfExists(path.join(runDir, '50_final', 'deliverable.txt')).catch(() => null);
    const sidecarFile = path.join(runDir, '50_final', 'deliverable.txt');
    let sidecarText = '';
    try {
      sidecarText = await (await import('node:fs/promises')).readFile(sidecarFile, 'utf8');
    } catch {
      sidecarText = '';
    }
    const trace = await readJsonIfExists(path.join(runDir, '50_final', 'traceability.json')).catch(() => null);
    const rows = Array.isArray(trace?.rows) ? trace.rows : [];
    const gaps = summarizeGaps(await readJsonIfExists(path.join(runDir, 'ledger', 'gaps.json')).catch(() => null));
    lines.push('### 渲染后候选（批准对象）');
    lines.push('');
    lines.push(`- 候选路径：50_final/candidate/${file}（在 run 目录内，尚未发布到 deliverables/）`);
    lines.push(`- candidateSha256：\`${candSha ?? '（缺失）'}\``);
    lines.push(`- 侧车：50_final/deliverable.txt，去空白字符数约 ${normalizeText(sidecarText).replace(/\s/g, '').length}`);
    const render = await readJsonIfExists(path.join(runDir, '50_final', 'render.json')).catch(() => null);
    if (render) lines.push(`- render.json：adapter=${render.adapter}，tool=${render.tool?.name ?? '?'}，最终产物候选 sha256=${render.candidate?.sha256 ?? '?'}`);
    const finalMap = await readJsonIfExists(path.join(runDir, '50_final', 'final-map.json')).catch(() => null);
    if (finalMap) lines.push(`- final-map：writer=${finalMap.writer}，claims=${(finalMap.claims ?? []).length}，acceptance=${(finalMap.acceptance ?? []).length}`);
    lines.push('');
    lines.push('### 验收与追踪');
    lines.push('');
    if (rows.length === 0) lines.push('- （无 50_final/traceability.json 行）');
    for (const row of rows) lines.push(`- ${row.id}（${row.kind}）：${row.status}${row.gapId ? `，gap=${row.gapId}` : ''}${row.final?.location ? `，最终位置=${row.final.location}` : ''}`);
    const unmet = rows.filter((r) => r.status === 'unmet');
    const partial = rows.filter((r) => r.status === 'partial');
    lines.push(`- 未达成验收：${unmet.length} 项${unmet.length ? `（${unmet.map((r) => r.id).join(', ')}）` : ''}；部分达成：${partial.length} 项；未达成/部分达成不计为通过。`);
    lines.push('');
    lines.push('### 缺口与独立验证');
    lines.push('');
    lines.push(`- 缺口：open=${gaps.open}，accepted=${gaps.accepted}，resolved=${gaps.resolved}`);
    const agg = await readJsonIfExists(path.join(runDir, '40_verify', 'report.json')).catch(() => null);
    if (agg) {
      const open = (agg.findings ?? []).filter((f) => ['blocking', 'major'].includes(f.severity) && (f.status ?? 'open') !== 'resolved');
      lines.push(`- 验证聚合：VT done=${(agg.tasks ?? []).filter((t) => t.status === 'done').length}/${(agg.tasks ?? []).length}；open blocking/major=${open.length}；rubric=${agg.rubric ? `weightedAverage=${agg.rubric.weightedAverage}` : '未启用'}`);
      for (const t of agg.tasks ?? []) lines.push(`  - ${t.id}：status=${t.status}，verdict=${t.verdict ?? '—'}，covers=${(t.covers ?? []).join(', ')}`);
    } else {
      lines.push('- 验证聚合报告 40_verify/report.json 缺失/尚未生成。');
    }
    // BL-4: show the FRESH clean scan of the current candidate/sidecar bytes,
    // not the historical render-stage check result.
    const { evaluateClean } = await import('./clean-eval.js');
    const freshClean = await evaluateClean({ runDir, requirement, workflow, preset });
    lines.push(`- clean 检查（当前候选字节实时复扫）：${freshClean.ok ? '通过' : '未通过'}（hits=${freshClean.hits?.length ?? 0}，scanned=${freshClean.scope?.scanned ?? '?'}，candidateSha256=\`${freshClean.candidateSha256 ?? '缺失'}\`，cleanDigest=\`${freshClean.cleanDigest}\`）`);
    lines.push('- 批准含义：humanApproval 将记为 approved；批准对象是候选字节及其绑定的侧车/追踪/映射/验证报告/缺口摘要（见 subjects）；发布失败会保留批准并在修复后用 submit(publish) 重试。');
  } else if (gate === 'change') {
    lines.push('### 变更差异');
    lines.push('');
    lines.push(`- 原因：${state.reconfirm?.reason ?? '（未记录）'}`);
    lines.push(`- 影响：${(state.reconfirm?.affects ?? []).join(', ')}`);
    lines.push(`- sinceRevision：${state.reconfirm?.sinceRevision ?? '?'}`);
    for (const c of state.changeRecords ?? []) lines.push(`- ${c.at} ${c.kind}：${c.detail}（reconfirmRequired=${c.reconfirmRequired}，revision=${c.revision}）`);
    lines.push('');
    lines.push('### 更新后的 subjects');
    lines.push('');
    lines.push(`- requirement：\`${subjects.requirement ?? '（未包含）'}\``);
    if (subjects.plan) lines.push(`- plan：\`${subjects.plan}\`；boardScopeHash=\`${subjects.boardScopeHash}\`；boardTaskCount=${subjects.boardTaskCount}`);
    lines.push(`- 重新确认通过后，requirement/plan 确认将绑定新的 subjectHash；拒绝则保持 reconfirm（可用 materials_revise 调整）。`);
  } else {
    lines.push('### 上下文产物');
    lines.push('');
    lines.push(`- subjects：\`${JSON.stringify(subjects)}\``);
    lines.push(`- 问题：${stageDef?.question ?? '（自定义确认门）'}`);
  }
  lines.push('');
  return lines.join('\n');
}

/** Append a card to `00_intake/requirement-card.md` (cards are append-only). */
export async function appendApprovalCard(runDir, cardText) {
  const { mkdir, appendFile } = await import('node:fs/promises');
  const file = path.join(path.resolve(runDir), '00_intake', 'requirement-card.md');
  await mkdir(path.dirname(file), { recursive: true });
  await appendFile(file, `\n\n---\n\n${cardText}\n`, 'utf8');
  return file;
}
