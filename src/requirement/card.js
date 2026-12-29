/**
 * Chinese Markdown renderers for the requirement card, plan/change/final
 * cards and `/… --help` output (spec §3.2.2, §5.1, §5.5, §5.8, §6.3, §8.6).
 *
 * Cards are pure text: no fs, no clock, no model. Every field shows value,
 * source label, default/detail and criticality; defaults are never hidden
 * before user confirmation (§3.2.2).
 */

import { OPERATORS } from '../definitions/operators.js';
import {
  CRITICAL_FIELDS,
  FIELD_META,
  PROVENANCE_SOURCE_LABELS,
  VALUE_LABELS,
  FIELD_ORDER_FOR_CARD,
  fieldLabel,
  formatFieldValue,
  formatProvenanceSource,
  flattenRequirement,
} from './fields.js';

export const STATUS_LABELS = Object.freeze({
  started: '已启动（待需求确认门）',
  preview: '预览（尚未创建运行）',
  needs_input: '需要补充输入（未创建运行）',
  error: '错误（未创建运行）',
});

export const QUESTION_REASON_LABELS = Object.freeze({
  missing: '缺失',
  conflict: '冲突',
  'unknown-enum': '未知枚举',
  ambiguous: '歧义（多值）',
  'weak-evidence': '证据不足（未接地）',
  'invalid-value': '取值非法',
  'authority-unavailable': '权威文本不可用',
});

export const AUTHORITY_LABELS = Object.freeze({
  'session-log': '会话日志权威话语',
  request: '命令请求文件（nlPrompt）',
  unavailable: '不可用（无权威文本）',
});

export const SOURCE_KIND_LABELS = Object.freeze({
  command: '命令路径',
  nl: '自然语言路径',
});

function cell(text) {
  return String(text ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ')
    .trim();
}

function labelOf(fieldPath) {
  return fieldLabel(fieldPath);
}

function renderPendingQuestions(pendingQuestions) {
  if (!Array.isArray(pendingQuestions) || pendingQuestions.length === 0) return [];
  const lines = ['## 待确认问题', ''];
  pendingQuestions.forEach((q, i) => {
    const reason = QUESTION_REASON_LABELS[q.reason] ?? q.reason ?? '待确认';
    const requiredTag = q.required === false ? '（信息项，不阻断预览）' : '';
    lines.push(`${i + 1}. \`${q.id ?? `Q-${q.field}-${i + 1}`}\` · 字段 \`${q.field ?? '-'}\`（${labelOf(q.field)}）· 原因：${reason}${requiredTag}`);
    lines.push(`   - 问题：${q.question ?? '请补充该字段'}`);
    const opts = q.options ?? q.candidates;
    if (Array.isArray(opts) && opts.length > 0) {
      const shown = opts.map((o) => (typeof o === 'string' ? o : JSON.stringify(o)));
      lines.push(`   - 可选值/候选：${shown.join('、')}`);
    }
    lines.push('');
  });
  if (lines[lines.length - 1] !== '') lines.push('');
  return lines;
}

function renderWarningsBlock(warnings, blockers) {
  const lines = [];
  const w = Array.isArray(warnings) ? warnings : [];
  const b = Array.isArray(blockers) ? blockers : [];
  if (w.length === 0 && b.length === 0) return lines;
  lines.push('## 警告与阻断', '');
  for (const item of b) {
    lines.push(`- **阻断** [${item.code ?? 'BLOCKER'}] ${item.message ?? JSON.stringify(item)}`);
  }
  for (const item of w) {
    lines.push(`- 警告 [${item.code ?? 'WARNING'}] ${item.message ?? JSON.stringify(item)}`);
  }
  lines.push('');
  return lines;
}

function renderModelDeclared(modelDeclared) {
  if (!modelDeclared || typeof modelDeclared !== 'object') return [];
  const entries = Object.entries(modelDeclared).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return [];
  const lines = ['## 模型声明（未采信，仅供预览）', ''];
  for (const [field, entry] of entries) {
    const value = entry && typeof entry === 'object' && 'value' in entry ? entry.value : entry;
    const note = entry && typeof entry === 'object' && entry.note ? `（${entry.note}）` : '';
    lines.push(`- \`${field}\`（${labelOf(field)}）：${cell(formatFieldValue(field, value))}${note}`);
  }
  lines.push('');
  return lines;
}

function renderFieldTable(fields, provenance, options = {}) {
  const lines = [
    '## 字段与来源',
    '',
    '| 字段 | 值 | 来源 | 关键 |',
    '|---|---|---|---|',
  ];
  const order = options.order ?? FIELD_ORDER_FOR_CARD;
  const keys = [];
  for (const f of order) {
    if (f === 'parameters') {
      const paramKeys = Object.keys(fields).filter((k) => k.startsWith('parameters.')).sort();
      for (const k of paramKeys) keys.push(k);
      continue;
    }
    keys.push(f);
  }
  for (const extra of Object.keys(fields)) {
    if (!keys.includes(extra) && !extra.startsWith('parameters.')) keys.push(extra);
  }
  for (const field of keys) {
    const value = fields[field];
    if (field === 'id' && value === undefined) continue;
    const entry = provenance[field];
    const critical = CRITICAL_FIELDS.includes(field);
    let valueText;
    if (value === undefined) {
      valueText = field === 'deliverable.structure' && provenance['deliverable.structureSource']?.source
        ? '（未确定）'
        : '（未确定）';
    } else {
      valueText = formatFieldValue(field, value);
    }
    let sourceText;
    if (entry) sourceText = formatProvenanceSource(entry);
    else if (value === undefined) sourceText = '待确认';
    else sourceText = '（未记录来源）';
    lines.push(`| ${cell(labelOf(field))}（\`${field}\`） | ${cell(valueText)} | ${cell(sourceText)} | ${critical ? '是' : '否'} |`);
  }
  lines.push('');
  return lines;
}

function renderAssumptions(assumptions, requirement) {
  const list = assumptions ?? requirement?.assumptions ?? [];
  const lines = ['## 默认值与假设', ''];
  if (!Array.isArray(list) || list.length === 0) {
    lines.push('（无推导假设）');
  } else {
    const withIds = list.map((a, i) => (typeof a === 'string' ? { id: `H${i + 1}`, text: a } : a));
    for (const a of withIds) lines.push(`- **${a.id ?? 'H'}** ${a.text ?? ''}`);
  }
  lines.push('');
  return lines;
}

/**
 * Build the structured requirement-card view plus its Markdown text.
 *
 * @param {object} view
 * @param {string} [view.status] started|preview|needs_input|error
 * @param {object} [view.requirement] normalized requirement (if materialized)
 * @param {object} [view.fields] flat field map (when no requirement)
 * @param {object} [view.provenance] flat provenance map
 * @returns {{markdown:string,text:string,title:string,fields:object,provenance:object,assumptions:object[]}}
 */
export function buildRequirementCard(view = {}) {
  const requirement = view.requirement ?? null;
  const flat = requirement ? flattenRequirement(requirement) : { fields: {}, provenance: {} };
  const fields = { ...flat.fields, ...(view.fields ?? {}) };
  const provenance = { ...flat.provenance, ...(view.provenance ?? {}) };
  const assumptions = requirement?.assumptions ?? view.assumptions ?? [];
  const pendingQuestions = view.pendingQuestions ?? [];
  const warnings = view.warnings ?? [];
  const blockers = view.blockers ?? [];
  const modelDeclared = view.modelDeclared ?? {};
  const status = view.status ?? 'preview';
  const title = requirement?.title ?? fields.title ?? view.title ?? '（未命名）';
  const presetId = requirement?.preset ?? fields.preset ?? view.preset ?? null;
  const workflowId = requirement?.workflow ?? fields.workflow ?? view.workflow ?? null;
  const presetTitle = view.presetTitle ?? view.presetDef?.title ?? presetId ?? '-';
  const workflowTitle = view.workflowTitle ?? view.workflowDef?.title ?? workflowId ?? '-';
  const runId = view.proposedReqId ?? view.runId ?? requirement?.id ?? fields.id ?? null;

  const lines = [];
  lines.push(`# 需求单卡：${title}`, '');
  const meta = [];
  meta.push(`状态：${STATUS_LABELS[status] ?? status}`);
  if (view.source) meta.push(`路径：${SOURCE_KIND_LABELS[view.source] ?? view.source}`);
  if (runId) meta.push(`运行 id：\`${runId}\``);
  if (presetId) meta.push(`预设：${presetTitle}（\`${presetId}\`）`);
  if (workflowId) meta.push(`流程：${workflowId}`);
  lines.push(`> ${meta.join(' · ')}`, '');
  if (view.authority) lines.push(`- 权威文本：${AUTHORITY_LABELS[view.authority] ?? view.authority}`);
  if (view.command) lines.push(`- 命令：\`/${view.command}\``);
  if (view.yes !== undefined && view.yes !== null) lines.push(`- \`--yes\`：${view.yes ? '是（仅同意创建运行，不跳过任何确认门）' : '否（仅预览）'}`);
  if (view.helpHint) lines.push(`- ${view.helpHint}`);
  lines.push('');

  lines.push(...renderFieldTable(fields, provenance, { order: view.fieldOrder }));
  lines.push(...renderAssumptions(assumptions, requirement));
  lines.push(...renderPendingQuestions(pendingQuestions));
  lines.push(...renderModelDeclared(modelDeclared));
  lines.push(...renderWarningsBlock(warnings, blockers));

  if (view.next && typeof view.next === 'object') {
    lines.push('## 下一步', '');
    if (view.next.tool) {
      lines.push(`- 调用 \`${view.next.tool}\`：\`${JSON.stringify(view.next.args ?? {})}\``);
      if (view.next.gate) lines.push(`- 对应门：\`${view.next.gate}\`（需真人审批；--yes 不跳过）`);
    }
    if (view.next.hint) lines.push(`- ${view.next.hint}`);
    if (Array.isArray(view.next.steps)) {
      for (const s of view.next.steps) lines.push(`- ${s}`);
    }
    lines.push('');
  }

  lines.push('---', '');
  lines.push('> 说明：字段来源标签为「显式 flag／预设／权威回答／自然语言（已接地）／模型声明／默认」。未确认前不隐藏任何默认值与假设；关键字段不得来自默认或模型声明。');
  const markdown = lines.join('\n');
  return {
    markdown,
    text: markdown,
    title,
    fields,
    provenance,
    assumptions: Array.isArray(assumptions)
      ? assumptions.map((a, i) => (typeof a === 'string' ? { id: `H${i + 1}`, text: a } : a))
      : [],
    pendingQuestions,
    warnings,
  };
}

/** Render only the Markdown text of the requirement card. */
export function renderRequirementCard(view = {}) {
  return buildRequirementCard(view).markdown;
}

/**
 * Basic execution-plan card. WBS tasks may be injected from the runtime
 * (`tasks: [{id,title,stageId,blockedBy,covers}]`); stage list is optional.
 */
export function renderPlanCard(view = {}) {
  const requirement = view.requirement ?? null;
  const fields = requirement ? flattenRequirement(requirement).fields : view.fields ?? {};
  const title = requirement?.title ?? fields.title ?? view.title ?? '（未命名）';
  const runId = view.runId ?? requirement?.id ?? fields.id ?? null;
  const lines = [`# 执行计划卡：${title}`, ''];
  const meta = [];
  if (runId) meta.push(`运行 id：\`${runId}\``);
  if (requirement?.preset ?? view.preset) meta.push(`预设：\`${requirement?.preset ?? view.preset}\``);
  if (requirement?.workflow ?? view.workflow) meta.push(`流程：\`${requirement?.workflow ?? view.workflow}\``);
  if (fields.mode) meta.push(`模式：${fields.mode}`);
  if (fields['deliverable.format']) meta.push(`格式：${fields['deliverable.format']}`);
  if (meta.length > 0) lines.push(`> ${meta.join(' · ')}`, '');

  const tasks = Array.isArray(view.tasks) ? view.tasks : [];
  lines.push('## 工作分解（WBS）', '');
  if (tasks.length === 0) {
    lines.push('（工作计划由运行引擎在计划阶段物化；此处为待补充的基础计划卡。）', '');
  } else {
    lines.push('| 任务 | 标题 | 阶段 | 依赖 | 覆盖 |', '|---|---|---|---|---|');
    for (const t of tasks) {
      const blocked = Array.isArray(t.blockedBy) ? t.blockedBy.join(', ') : (t.blockedByRefs ?? []).join(', ');
      const covers = Array.isArray(t.covers) ? t.covers.join(', ') : '';
      lines.push(`| ${cell(t.id ?? '-')} | ${cell(t.title ?? '')} | ${cell(t.stageId ?? t.stage ?? '-')} | ${cell(blocked || '-')} | ${cell(covers || '-')} |`);
    }
    lines.push('');
  }

  const stages = Array.isArray(view.stages) ? view.stages : [];
  if (stages.length > 0) {
    lines.push('## 阶段计划', '');
    lines.push('| # | 阶段 | 类型 | 门 |', '|---|---|---|---|');
    stages.forEach((s, i) => {
      lines.push(`| ${i + 1} | ${cell(s.title ?? s.id ?? '-')}（\`${s.id ?? '-'}\`） | ${cell(s.kind ?? '-')} | ${cell(s.gate ?? s.approval ?? '-')} |`);
    });
    lines.push('');
  }

  const structure = fields['deliverable.structure'] ?? requirement?.deliverable?.structure ?? [];
  if (Array.isArray(structure) && structure.length > 0) {
    lines.push('## 交付结构', '');
    structure.forEach((s, i) => lines.push(`${i + 1}. ${s}`));
    lines.push('');
  }
  const acceptance = requirement?.acceptance ?? view.acceptance ?? [];
  if (Array.isArray(acceptance) && acceptance.length > 0) {
    lines.push('## 验收标准', '');
    for (const a of acceptance) {
      const item = typeof a === 'string' ? { id: `A${acceptance.indexOf(a) + 1}`, text: a, verify: 'deliverable' } : a;
      lines.push(`- **${item.id}** ${item.text}（验证：${item.verify ?? 'deliverable'}）`);
    }
    lines.push('');
  }
  if (Array.isArray(view.pendingQuestions) && view.pendingQuestions.length > 0) {
    lines.push(...renderPendingQuestions(view.pendingQuestions));
  }
  if (view.note) lines.push(`> ${view.note}`);
  return lines.join('\n');
}

/** Basic change card (requirement revision old → new). */
export function renderChangeCard(view = {}) {
  const lines = [`# 变更卡${view.runId ? `：${view.runId}` : ''}`, ''];
  if (view.reason) lines.push(`- 原因：${view.reason}`);
  if (view.revision !== undefined) lines.push(`- 修订后版本：${view.revision}`);
  lines.push('');
  const changes = Array.isArray(view.changes) ? view.changes : [];
  if (changes.length === 0) {
    lines.push('（无字段变更）');
  } else {
    lines.push('| 字段 | 旧值 | 新值 |', '|---|---|---|');
    for (const c of changes) {
      const field = c.field ?? c.path ?? '-';
      const before = c.oldValue ?? c.before;
      const after = c.newValue ?? c.after;
      lines.push(`| ${cell(field)} | ${cell(before === undefined ? '-' : formatFieldValue(field, before))} | ${cell(after === undefined ? '-' : formatFieldValue(field, after))} |`);
    }
  }
  lines.push('');
  if (Array.isArray(view.affects) && view.affects.length > 0) lines.push(`- 影响确认：${view.affects.join('、')}`);
  if (view.note) lines.push(`> ${view.note}`);
  return lines.join('\n');
}

/** Basic final-approval card; runtime injects hashes/checks/evidence. */
export function renderFinalApprovalCard(view = {}) {
  const lines = [`# 最终确认卡${view.runId ? `：${view.runId}` : ''}`, ''];
  if (view.title) lines.push(`- 标题：${view.title}`);
  if (view.deliverable) {
    const d = view.deliverable;
    lines.push(`- 交付物：\`${d.file ?? '-'}\`${d.sha256 ? `（sha256 \`${d.sha256}\`）` : ''}`);
  }
  if (view.acceptanceMet !== undefined) lines.push(`- 验收达成：${view.acceptanceMet ? '是' : '否'}`);
  if (Array.isArray(view.unmetAcceptance) && view.unmetAcceptance.length > 0) {
    lines.push(`- 未达成验收：${view.unmetAcceptance.map((a) => (typeof a === 'string' ? a : `${a.id ?? ''} ${a.text ?? ''}`.trim())).join('；')}`);
  }
  if (Array.isArray(view.gaps) && view.gaps.length > 0) lines.push(`- 缺口：${view.gaps.length} 项`);
  if (Array.isArray(view.findings) && view.findings.length > 0) lines.push(`- 验证发现：${view.findings.length} 项`);
  if (view.note) lines.push(`> ${view.note}`);
  return lines.join('\n');
}

/* -------------------------------------------------------------------------- */
/* Help output (§5.1, §5.8)                                                   */
/* -------------------------------------------------------------------------- */

function dataTypeLabel(spec) {
  if (spec.type === 'list') return `列表<${spec.itemType ?? 'string'}>`;
  if (spec.type === 'enum') return `枚举（${(spec.values ?? []).join(' | ')}）`;
  if (spec.type === 'integer') return '整数';
  if (spec.type === 'boolean') return '布尔';
  return '字符串';
}

function presetSetRows(presetDef) {
  const rows = [
    ['reqId', '字符串', '自动分配', '保留键；运行 id（^[a-z0-9][a-z0-9-]{2,47}$），显式碰撞报 REQ_ID_TAKEN'],
    ['template', '字符串', presetDef?.template?.name ?? presetDef?.id ?? '-', '保留键；模板名（bundle/工作区模板）'],
  ];
  for (const [key, spec] of Object.entries(presetDef?.parameters ?? {})) {
    let def = spec.default;
    if (def === undefined) def = '（无）';
    else if (typeof def === 'string') def = def === '' ? '""' : def;
    else def = JSON.stringify(def);
    const target = spec.target ? ` → ${spec.target}` : '';
    rows.push([key, dataTypeLabel(spec), def, `${spec.description ?? ''}${target}`.trim()]);
  }
  return rows;
}

/**
 * Render help for one command or for `/materials`.
 * @param {object} args
 * @param {string} args.command command name (or 'materials')
 * @param {object} [args.defs] loaded definitions
 * @param {object} [args.presetDef]
 * @param {object} [args.workflowDef]
 * @param {string} [args.presetId]
 * @param {string} [args.workflowId]
 * @param {boolean} [args.isMaterials]
 */
export function renderCommandHelp(args = {}) {
  const command = args.command ?? 'materials';
  const defs = args.defs ?? null;
  if (args.isMaterials || command === 'materials') return renderMaterialsHelp(defs);
  const presetDef = args.presetDef ?? defs?.presets?.[args.presetId ?? command] ?? null;
  const workflowDef = args.workflowDef ?? (presetDef ? defs?.workflows?.[presetDef.workflow] : null);
  const workflowId = args.workflowId ?? workflowDef?.id ?? presetDef?.workflow ?? null;
  const presetId = args.presetId ?? presetDef?.id ?? command;
  const title = presetDef?.title ?? presetId;
  const lines = [`# /${command} 帮助`, ''];
  lines.push(`**${title}**${presetDef?.description ? `：${presetDef.description.trim()}` : ''}`, '');
  lines.push(`- 预设：${title}（\`${presetId}\`）${workflowId ? ` · 流程：\`${workflowId}\`` : ''}`);
  if (presetDef) {
    lines.push(`- 允许模式：${(presetDef.modes ?? []).join(' / ') || '（由流程决定）'}${presetDef.defaults?.mode ? `（默认 ${presetDef.defaults.mode}）` : '（无默认）'}`);
    lines.push(`- 允许格式：${(presetDef.formats ?? []).join(' / ')}${presetDef.defaults?.deliverable?.format ? `（默认 ${presetDef.defaults.deliverable.format}）` : ''}`);
    const st = presetDef.defaults?.deliverable?.structure;
    if (Array.isArray(st) && st.length > 0) lines.push(`- 默认结构：${st.join('；')}`);
    else if (presetDef.defaults?.deliverable?.structureSource === 'slide-outline') lines.push('- 默认结构：自动（slide-outline，按幻灯片大纲生成）');
    else lines.push('- 默认结构：无（须 `--structure` / 权威回答 / NL 给出）');
  }
  lines.push('');
  lines.push('## 可用 flags', '');
  lines.push('| flag | 说明 | 取值 |', '|---|---|---|');
  lines.push('| `--mode` | 模式 | faithful / synthesize / expand（须在预设与流程允许范围内） |');
  lines.push('| `--ops` | 算子（逗号分隔） | understand, organize, induce, refine, expand, digest, explain；expand 仅 mode=expand |');
  lines.push('| `--format` | 输出格式 | md / docx / pptx / pdf / html（须在预设允许范围内） |');
  lines.push('| `--structure` | 结构条目（逗号分隔） | 非空列表；与 `--set toc` 不同时给出 → CONFLICTING_FIELDS |');
  lines.push('| `--sources` | 来源目录（逗号分隔） | 非空相对目录，须存在且至少含 1 个文件 |');
  lines.push('| `--accept` | 验收标准（逗号分隔） | 非空列表 → A1..An（verify=deliverable） |');
  lines.push('| `--audience` | 受众 | 字符串 |');
  lines.push('| `--language` | 语言 | BCP47 风格，如 zh-CN |');
  lines.push('| `--min-chars` | 最小字符数 | 整数 ≥1 |');
  lines.push('| `--yes` | 同意创建运行 | 布尔、无值；不跳过需求/计划/最终确认门 |');
  lines.push('| `--set k=v` | 预设参数/保留键 | 见下表；`--set=k=v` 亦可 |');
  lines.push('| `--help` | 显示本帮助 | 布尔、无值 |');
  lines.push('| `--` | 终止 flag 解析 | 其后整段原样为 NL |');
  lines.push('');
  lines.push('## `--set` 参数', '');
  lines.push('| 键 | 类型 | 默认 | 说明 |', '|---|---|---|---|');
  for (const [key, type, def, desc] of presetSetRows(presetDef)) {
    lines.push(`| \`${key}\` | ${cell(type)} | ${cell(def)} | ${cell(desc)} |`);
  }
  lines.push('');
  lines.push('## 示例', '');
  lines.push(`1. \`/${command} --yes${presetId === 'ppt2book' ? ' --sources slides' : ''}\` — 纯 flags 校验并提交启动请求（handler 不直接建 run；再由 materials_start 幂等创建）`);
  lines.push(`2. \`/${command} --format ${presetDef?.formats?.[0] ?? 'md'} --mode ${presetDef?.modes?.[0] ?? 'faithful'} "自然语言补充需求"\` — 先预览；确认后重新发送带 \`--yes\` 的命令`);
  lines.push('');
  lines.push('> 说明：命令名后只解析开头的 flags；遇到第一个非 flag token 或 `--` 后，剩余整段原文即为 NL（其中出现的 `--x` 亦属 NL）。');
  return lines.join('\n');
}

/** Render the `/materials`, `/materials --help`, or bare `/materials` help. */
export function renderMaterialsHelp(defs) {
  const lines = ['# /materials 帮助', ''];
  lines.push('用法：`/materials <preset|workflow> [flags] [--set k=v …] [--] 自然语言…`', '');
  lines.push('`/materials` 是唯一带位置参数的命令：第一个位置参数是 preset id 或 workflow id（workflow → 其 defaultPreset）。');
  lines.push('任何工作区/用户定义（含自定义预设/流程）都可用 `/materials <id>` 兜底；其余命令注册情况见下。', '');
  lines.push('## 可用命令', '');
  lines.push('| 命令 | 解析为 | 说明 |', '|---|---|---|');
  lines.push('| `/materials <preset|workflow>` | 兜底（preset 或 workflow 的 defaultPreset） | 始终可用 |');
  const commands = defs?.commands ?? {};
  const cmdNames = Object.keys(commands).sort();
  for (const name of cmdNames) {
    const c = commands[name];
    const preset = c.preset ? defs?.presets?.[c.preset] : null;
    const label = preset?.title ?? c.preset ?? c.workflow ?? '-';
    lines.push(`| \`/${name}\` | ${c.source === 'workflow' ? `workflow \`${c.workflow}\` → preset \`${c.preset}\`` : `preset \`${c.preset}\``} | ${label} |`);
  }
  lines.push('');
  lines.push('## 预设', '');
  lines.push('| 预设 | 中文名 | 流程 | 模式（默认） | 格式 |', '|---|---|---|---|---|');
  for (const [id, p] of Object.entries(defs?.presets ?? {})) {
    const modes = (p.modes ?? []).join('/');
    const defMode = p.defaults?.mode ? `（${p.defaults.mode}）` : '（无默认）';
    lines.push(`| \`${id}\` | ${cell(p.title ?? '')} | ${cell(p.workflow ?? '')} | ${cell(`${modes}${defMode}`)} | ${cell((p.formats ?? []).join('/'))} |`);
  }
  lines.push('');
  lines.push('## 定义诊断', '');
  const diagLines = [];
  for (const d of defs?.diagnostics ?? []) {
    if (d.severity !== 'error' && d.severity !== 'warning') continue;
    const scope = d.scope ? `（${d.scope}）` : '';
    diagLines.push(`- ${d.severity === 'error' ? '错误' : '警告'} [${d.code}]${scope} ${d.message}`);
  }
  for (const inv of defs?.resolution?.invalid ?? []) {
    diagLines.push(`- 无效定义：${inv.kind} \`${inv.id}\`（${inv.scope ?? '-'}${inv.file ? `，${inv.file}` : ''}）原因 ${inv.reason}`);
  }
  for (const sh of defs?.resolution?.shadowed ?? []) {
    diagLines.push(`- 被遮蔽定义：${sh.kind} \`${sh.id}\`（${sh.scope}，${sh.file}）${sh.reservedRejected ? '为保留内置 id，自定义声明无效' : `被 ${sh.shadowedBy?.scope} 的 ${sh.shadowedBy?.file} 覆盖`}`);
  }
  for (const cs of defs?.resolution?.commandShadowed ?? []) {
    diagLines.push(`- 命令遮蔽/冲突：\`/${cs.command}\`（${cs.scope ?? '-'}）${cs.shadowedBy ? `被 ${cs.shadowedBy.scope ?? '-'} 覆盖` : ''}${cs.reason ? `：${cs.reason}` : ''}`);
  }
  if (diagLines.length === 0) lines.push('- 当前无定义诊断（全部定义有效；无保留名冲突/被遮蔽项）');
  else lines.push(...diagLines);
  lines.push('');
  lines.push('> 恢复：若某自定义命令未注册或冲突，可始终用 `/materials <preset|workflow id>`。');
  return lines.join('\n');
}

export { OPERATORS, FIELD_META, PROVENANCE_SOURCE_LABELS, VALUE_LABELS };

export default buildRequirementCard;
