/**
 * Requirement field metadata shared by the pure intake layer (PR-06a).
 *
 * Spec references: §3.2.1 (requirement fields), §3.2.2 (provenance and
 * authority), §3.2.3 (depth/granularity), §3.2.4 (mode × operations), §5.2
 * (flags ↔ fields), §5.6.2 (deterministic vocabularies and negation words).
 *
 * This module is dependency-free apart from sibling schema/definition
 * constants and deliberately has NO side effects (no fs).
 */

import {
  DEFAULT_BUDGET,
  REQ_ID_PATTERN,
  REQ_ID_MIN_LENGTH,
  REQ_ID_MAX_LENGTH,
} from '../constants.js';
import {
  MODES,
  FORMATS,
  DEPTHS,
  GRANULARITIES,
  CITATION_POLICIES,
  DELIVERABLE_STRUCTURE_SOURCES,
  AUTHORITY_RULES,
} from '../schema/constants.js';
import { OPERATOR_IDS, OPERATORS } from '../definitions/operators.js';

export { OPERATORS };

/* -------------------------------------------------------------------------- */
/* Basic limits and defaults (§3.2.1, §8.6)                                   */
/* -------------------------------------------------------------------------- */

export const TITLE_MAX = 120;
export const STRUCTURE_ITEM_MAX = 80;
export const ACCEPTANCE_ITEM_MAX = 200;
export const AUDIENCE_MAX = 500;
export const PARAMETER_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_.-]*$/;
export const TEMPLATE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
export const LANGUAGE_PATTERN = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/;
export const ACCEPTANCE_ID_PATTERN = /^A[1-9]\d*$/;
export const ASSUMPTION_ID_PATTERN = /^H[1-9]\d*$/;
export const SHA256_PATTERN = /^[0-9a-f]{64}$/;

export const DEFAULT_AUDIENCE = '';
export const DEFAULT_LANGUAGE = 'zh-CN';
export const DEFAULT_DEPTH = 'standard';
export const DEFAULT_GRANULARITY = 'standard';
export const DEFAULT_SOURCES_DIRS = Object.freeze(['sources']);
export const DEFAULT_DELIVERABLE_FILE_BASENAME = 'deliverable';

/** File extension (without dot) required for each output format. */
export const DELIVERABLE_EXTENSIONS = Object.freeze({
  md: 'md',
  docx: 'docx',
  pptx: 'pptx',
  pdf: 'pdf',
  html: 'html',
});

export const STRUCTURE_SOURCES = DELIVERABLE_STRUCTURE_SOURCES;
export { MODES, FORMATS, DEPTHS, GRANULARITIES, CITATION_POLICIES, AUTHORITY_RULES, OPERATOR_IDS };

/* -------------------------------------------------------------------------- */
/* Field table: criticality, labels, tracked provenance (§3.2.1, §3.2.2)      */
/* -------------------------------------------------------------------------- */

/**
 * Critical fields must always be resolved from flag / preset / user_answer /
 * grounded NL — never from `default` or `model_declared` (§3.2.2, §5.6.2).
 */
export const CRITICAL_FIELDS = Object.freeze([
  'mode',
  'operations',
  'deliverable.format',
  'deliverable.structure',
  'sources.dirs',
  'acceptance',
]);

/**
 * Requirement content fields that carry provenance. Engine metadata
 * (schemaVersion/kind/createdAt/updatedAt/revision/provenance/assumptions)
 * is not tracked. `id` is optionally tracked (explicit `--set reqId`).
 * `parameters.*` is tracked per declared parameter key.
 */
export const TRACKED_FIELDS = Object.freeze([
  'id',
  'title',
  'mode',
  'operations',
  'sources.dirs',
  'deliverable.format',
  'deliverable.file',
  'deliverable.structure',
  'deliverable.structureSource',
  'deliverable.minChars',
  'deliverable.minBytes',
  'deliverable.citationPolicy',
  'acceptance',
  'audience',
  'language',
  'depth',
  'granularity',
  'parameters',
  'authority',
  'directories.work',
  'directories.deliverables',
  'directories.evidence',
  'budget',
  'template.name',
  'rules',
]);

/** Tracked fields that are required to carry provenance whenever present. */
export const PROVENANCE_REQUIRED_FIELDS = Object.freeze(
  TRACKED_FIELDS.filter((f) => f !== 'id' && f !== 'parameters'),
);

/** provenance source kinds and their priority (§3.2.2, §5.3). */
export const PROVENANCE_SOURCES = Object.freeze([
  'flag',
  'user_answer',
  'preset',
  'nl',
  'model_declared',
  'default',
]);

/** Source kinds that make a critical field "provided" (high-confidence set). */
export const CRITICAL_PROVENANCE_SOURCES = Object.freeze(['flag', 'preset', 'user_answer', 'nl']);

/** Chinese source labels used on the requirement card (§3.2.2). */
export const PROVENANCE_SOURCE_LABELS = Object.freeze({
  flag: '显式 flag',
  preset: '预设',
  user_answer: '权威回答',
  nl: '自然语言（已接地）',
  model_declared: '模型声明',
  default: '默认',
});

/**
 * Numeric priority for the single-field resolution order
 * flag > user_answer > preset > nl > default (§3.2.2, §5.3). `model_declared`
 * is display-only and never participates in resolution.
 */
export const PROVENANCE_PRIORITY = Object.freeze({
  flag: 5,
  user_answer: 4,
  preset: 3,
  nl: 2,
  default: 1,
});

export const FIELD_META = Object.freeze({
  id: Object.freeze({ label: '运行 id', critical: false, group: 'meta' }),
  title: Object.freeze({ label: '标题', critical: false, group: 'content' }),
  preset: Object.freeze({ label: '预设', critical: false, group: 'meta' }),
  workflow: Object.freeze({ label: '流程', critical: false, group: 'meta' }),
  mode: Object.freeze({ label: '模式', critical: true, group: 'content' }),
  operations: Object.freeze({ label: '算子', critical: true, group: 'content' }),
  'sources.dirs': Object.freeze({ label: '来源目录', critical: true, group: 'sources' }),
  'sources.include': Object.freeze({ label: '包含模式', critical: false, group: 'sources' }),
  'sources.exclude': Object.freeze({ label: '排除模式', critical: false, group: 'sources' }),
  'deliverable.format': Object.freeze({ label: '输出格式', critical: true, group: 'deliverable' }),
  'deliverable.file': Object.freeze({ label: '交付文件名', critical: false, group: 'deliverable' }),
  'deliverable.structure': Object.freeze({ label: '结构/目录', critical: true, group: 'deliverable' }),
  'deliverable.structureSource': Object.freeze({ label: '结构来源', critical: false, group: 'deliverable' }),
  'deliverable.minChars': Object.freeze({ label: '最小字符数', critical: false, group: 'deliverable' }),
  'deliverable.minBytes': Object.freeze({ label: '最小字节数', critical: false, group: 'deliverable' }),
  'deliverable.citationPolicy': Object.freeze({ label: '引用策略', critical: false, group: 'deliverable' }),
  acceptance: Object.freeze({ label: '验收标准', critical: true, group: 'content' }),
  audience: Object.freeze({ label: '受众', critical: false, group: 'content' }),
  language: Object.freeze({ label: '语言', critical: false, group: 'content' }),
  depth: Object.freeze({ label: '讲解深度', critical: false, group: 'content' }),
  granularity: Object.freeze({ label: '展开细度', critical: false, group: 'content' }),
  parameters: Object.freeze({ label: '预设参数', critical: false, group: 'parameters' }),
  authority: Object.freeze({ label: '来源权威顺序', critical: false, group: 'sources' }),
  'directories.work': Object.freeze({ label: '工作目录', critical: false, group: 'directories' }),
  'directories.deliverables': Object.freeze({ label: '交付目录', critical: false, group: 'directories' }),
  'directories.evidence': Object.freeze({ label: '证据目录', critical: false, group: 'directories' }),
  budget: Object.freeze({ label: '预算', critical: false, group: 'meta' }),
  'template.name': Object.freeze({ label: '模板', critical: false, group: 'meta' }),
  rules: Object.freeze({ label: '规则', critical: false, group: 'meta' }),
});

/** Chinese labels for enum values on the requirement card. */
export const VALUE_LABELS = Object.freeze({
  mode: Object.freeze({ faithful: '忠实整理/重建', synthesize: '跨源综合', expand: '拓展' }),
  depth: Object.freeze({ overview: '概览', standard: '标准', deep: '深入' }),
  granularity: Object.freeze({ brief: '简要', standard: '标准', detailed: '详细' }),
  citationPolicy: Object.freeze({ references: '允许引用/参考文献', none: '无引用痕迹' }),
  structureSource: Object.freeze({ explicit: '显式结构', 'slide-outline': '幻灯片大纲自动生成' }),
  format: Object.freeze({ md: 'Markdown', docx: 'Word 文档', pptx: 'PowerPoint 幻灯片', pdf: 'PDF', html: 'HTML 单文件网页' }),
});

export function fieldLabel(fieldPath) {
  if (FIELD_META[fieldPath]) return FIELD_META[fieldPath].label;
  if (fieldPath.startsWith('parameters.')) {
    return `参数 ${fieldPath.slice('parameters.'.length)}`;
  }
  return fieldPath;
}

export function isCriticalField(fieldPath) {
  return CRITICAL_FIELDS.includes(fieldPath);
}

/** Display order of requirement fields on the requirement card. */
export const FIELD_ORDER_FOR_CARD = Object.freeze([
  'id',
  'title',
  'mode',
  'operations',
  'deliverable.format',
  'deliverable.file',
  'deliverable.structure',
  'deliverable.structureSource',
  'deliverable.minChars',
  'deliverable.minBytes',
  'deliverable.citationPolicy',
  'sources.dirs',
  'acceptance',
  'audience',
  'language',
  'depth',
  'granularity',
  'parameters',
  'authority',
  'directories.work',
  'directories.deliverables',
  'directories.evidence',
  'budget',
  'template.name',
  'rules',
]);

/**
 * Flatten a normalized requirement into `{fields, provenance}` keyed by
 * field path (`parameters.<key>` for parameters). Used by the card renderer.
 */
export function flattenRequirement(req) {
  const fields = {};
  if (!req || typeof req !== 'object') return { fields, provenance: {} };
  if (req.id !== undefined) fields.id = req.id;
  if (req.title !== undefined) fields.title = req.title;
  if (req.mode !== undefined) fields.mode = req.mode;
  if (req.operations !== undefined) fields.operations = req.operations;
  const d = req.deliverable ?? {};
  if (d.format !== undefined) fields['deliverable.format'] = d.format;
  if (d.file !== undefined) fields['deliverable.file'] = d.file;
  if (d.structure !== undefined) fields['deliverable.structure'] = d.structure;
  if (d.structureSource !== undefined) fields['deliverable.structureSource'] = d.structureSource;
  if (d.minChars !== undefined) fields['deliverable.minChars'] = d.minChars;
  if (d.minBytes !== undefined) fields['deliverable.minBytes'] = d.minBytes;
  if (d.citationPolicy !== undefined) fields['deliverable.citationPolicy'] = d.citationPolicy;
  if (req.sources?.dirs !== undefined) fields['sources.dirs'] = req.sources.dirs;
  if (req.acceptance !== undefined) fields.acceptance = req.acceptance;
  if (req.audience !== undefined) fields.audience = req.audience;
  if (req.language !== undefined) fields.language = req.language;
  if (req.depth !== undefined) fields.depth = req.depth;
  if (req.granularity !== undefined) fields.granularity = req.granularity;
  for (const [key, value] of Object.entries(req.parameters ?? {})) {
    fields[`parameters.${key}`] = value;
  }
  if (req.authority !== undefined) fields.authority = req.authority;
  for (const key of ['work', 'deliverables', 'evidence']) {
    if (req.directories?.[key] !== undefined) fields[`directories.${key}`] = req.directories[key];
  }
  if (req.budget !== undefined) fields.budget = req.budget;
  if (req.template?.name !== undefined) fields['template.name'] = req.template.name;
  if (req.rules !== undefined) fields.rules = req.rules;
  return { fields, provenance: { ...(req.provenance ?? {}) } };
}

function withValueLabel(group, value) {
  const label = VALUE_LABELS[group]?.[value];
  return label && label !== value ? `${value}（${label}）` : String(value);
}

/** Human-readable Chinese rendering of a field value for the card. */
export function formatFieldValue(field, value) {
  if (value === undefined) return '（未确定）';
  if (value === null) return '（空）';
  switch (field) {
    case 'operations':
      if (!Array.isArray(value) || value.length === 0) return '（空）';
      return value.map((op) => `${op}（${OPERATORS[op]?.name ?? op}）`).join('、');
    case 'deliverable.structure': {
      if (!Array.isArray(value) || value.length === 0) return '（空：按幻灯片大纲自动生成）';
      return value.map((s, i) => `${i + 1}) ${s}`).join('；');
    }
    case 'acceptance': {
      if (!Array.isArray(value) || value.length === 0) return '（空）';
      return value
        .map((a, i) => {
          if (typeof a === 'string') return `A${i + 1} ${a}（deliverable）`;
          return `${a.id ?? `A${i + 1}`} ${a.text ?? ''}（${a.verify ?? 'deliverable'}）`;
        })
        .join('；');
    }
    case 'sources.dirs':
      if (!Array.isArray(value) || value.length === 0) return '（空）';
      return value.map((d) => `\`${d}\``).join('、');
    case 'parameters':
      return JSON.stringify(value);
    case 'budget': {
      if (typeof value !== 'object') return String(value);
      return `maxWallMs=${value.maxWallMs}、maxSubagents=${value.maxSubagents}、longRunning=${value.longRunning}`;
    }
    case 'authority':
      return JSON.stringify(value);
    case 'rules':
      return JSON.stringify(value);
    case 'mode':
      return withValueLabel('mode', value);
    case 'depth':
      return withValueLabel('depth', value);
    case 'granularity':
      return withValueLabel('granularity', value);
    case 'deliverable.citationPolicy':
      return withValueLabel('citationPolicy', value);
    case 'deliverable.structureSource':
      return withValueLabel('structureSource', value);
    case 'deliverable.format':
      return withValueLabel('format', value);
    case 'audience':
      return value === '' ? '（空：通用读者）' : String(value);
    case 'deliverable.file':
    case 'template.name':
      return `\`${value}\``;
    case 'directories.work':
    case 'directories.deliverables':
    case 'directories.evidence':
      return `\`${value}\``;
    case 'id':
      return `\`${value}\``;
    default:
      if (typeof value === 'string') return value;
      if (typeof value === 'number' || typeof value === 'boolean') return String(value);
      return JSON.stringify(value);
  }
}

/** Chinese source label + optional detail/quote for one provenance entry. */
export function formatProvenanceSource(entry) {
  if (!entry) return '（未记录来源）';
  const label = PROVENANCE_SOURCE_LABELS[entry.source] ?? entry.source;
  const bits = [];
  if (entry.detail) bits.push(entry.detail);
  const quote = entry.evidence?.quote;
  if (quote) {
    const short = quote.length > 40 ? `${quote.slice(0, 40)}…` : quote;
    bits.push(`quote：「${short}」`);
  }
  return bits.length > 0 ? `${label}（${bits.join('；')}）` : label;
}

/* -------------------------------------------------------------------------- */
/* Deterministic vocabularies for L2 derivation (§5.6.2)                      */
/* -------------------------------------------------------------------------- */

export const MODE_TERMS = Object.freeze({
  faithful: Object.freeze(['faithful', '忠实', '原汁原味', '原样', '忠实原文']),
  synthesize: Object.freeze(['synthesize', '综合', '整合', '归纳', '融会贯通']),
  expand: Object.freeze(['expand', '拓展', '扩展', '补充外部', '外部资料']),
});

export const OPERATION_TERMS = Object.freeze({
  understand: Object.freeze(['理解', '梳理', '读懂']),
  organize: Object.freeze(['整理', '分类', '结构化']),
  induce: Object.freeze(['归纳', '提炼']),
  refine: Object.freeze(['完善', '润色', '修订']),
  expand: Object.freeze(['拓展', '扩展']),
  digest: Object.freeze(['总结', '摘要', '要点']),
  explain: Object.freeze(['讲解', '解释', '例题']),
});

export const FORMAT_TERMS = Object.freeze({
  md: Object.freeze(['md', 'markdown', '纯文本', '文本']),
  docx: Object.freeze(['docx', 'word', '文档']),
  pptx: Object.freeze(['pptx', 'ppt', '幻灯片']),
  pdf: Object.freeze(['pdf']),
  html: Object.freeze(['html', '网页', '单文件网页']),
});

/**
 * Extra vocabulary used only for authoritative *answers* about
 * `parameters.questionTypes` (not for free NL grounding; §5.6.2 L2 does not
 * list parameters). Labels always work as exact option labels too.
 */
export const QUESTION_TYPE_TERMS = Object.freeze({
  choice: Object.freeze(['choice', '选择', '单选', '选择题']),
  fill: Object.freeze(['fill', '填空', '填空题']),
  judge: Object.freeze(['judge', '判断', '判断题']),
  'short-answer': Object.freeze(['short-answer', '简答', '简答题', '问答']),
});

export const NEGATION_HARD = Object.freeze([
  '不要',
  '不是',
  '无需',
  '取消',
  '不用',
  '不需要',
  '排除',
  '避免',
  '而非',
]);
export const NEGATION_REPLACE = Object.freeze(['改为', '改成']);
/** `别` is checked separately to avoid false positives such as「特别」. */
export const NEGATION_BIE_PATTERN = /(?<![特分区告类级识辨性个])别/;

/** Keywords that open a deterministic list fragment (§5.6.2). */
export const FRAGMENT_KEYWORDS = Object.freeze([
  '章节结构',
  '验收标准',
  '包含',
  '包括',
  '目录',
  '结构',
  '章节',
  '大纲',
  '验收',
  '要求',
]);
export const FRAGMENT_SENTENCE_END = /[。；;！!？?\n]/;
export const FRAGMENT_CLAUSE_DELIMITERS = /[。；;！!？?\n，,、]/;

/* -------------------------------------------------------------------------- */
/* Flags and --set mapping (§5.2)                                             */
/* -------------------------------------------------------------------------- */

/**
 * Flag table. `field` is the default requirement field; `--structure` and
 * `--set toc` both target `deliverable.structure` (+ structureSource explicit).
 */
export const FLAG_DEFS = Object.freeze([
  Object.freeze({ name: 'mode', type: 'enum', field: 'mode', valueName: 'faithful|synthesize|expand', label: '模式', values: MODES }),
  Object.freeze({ name: 'ops', type: 'list', field: 'operations', valueName: 'a,b,…', label: '算子（逗号分隔）' }),
  Object.freeze({ name: 'format', type: 'enum', field: 'deliverable.format', valueName: 'md|docx|pptx|pdf|html', label: '输出格式', values: FORMATS }),
  Object.freeze({ name: 'structure', type: 'list', field: 'deliverable.structure', valueName: 'a,b,…', label: '结构条目（逗号分隔）' }),
  Object.freeze({ name: 'sources', type: 'list', field: 'sources.dirs', valueName: 'a,b,…', label: '来源目录（逗号分隔）' }),
  Object.freeze({ name: 'accept', type: 'list', field: 'acceptance', valueName: 'a,b,…', label: '验收标准（逗号分隔）' }),
  Object.freeze({ name: 'audience', type: 'string', field: 'audience', valueName: 'X', label: '受众' }),
  Object.freeze({ name: 'language', type: 'string', field: 'language', valueName: 'zh-CN', label: '语言（BCP47 风格）' }),
  Object.freeze({ name: 'min-chars', type: 'int', field: 'deliverable.minChars', valueName: 'N', label: '最小字符数（整数 ≥1）' }),
  Object.freeze({ name: 'yes', type: 'bool', field: null, valueName: '', label: '同意创建运行（不跳过任何确认门）' }),
  Object.freeze({ name: 'help', type: 'bool', field: null, valueName: '', label: '显示帮助' }),
]);

/** Value-taking formal flags (excluding --set / bool flags). */
export const VALUE_FLAG_NAMES = Object.freeze(
  FLAG_DEFS.filter((d) => d.type !== 'bool').map((d) => d.name),
);
export const BOOL_FLAG_NAMES = Object.freeze(['yes', 'help']);
export const KNOWN_FLAG_NAMES = Object.freeze([...VALUE_FLAG_NAMES, ...BOOL_FLAG_NAMES, 'set']);

/** Reserved `--set` keys that are not preset parameters (§5.2). */
export const SET_RESERVED_KEYS = Object.freeze(['reqId', 'template']);

/** `--set` reserved-key targets. */
export const SET_RESERVED_TARGETS = Object.freeze({
  reqId: 'id',
  template: 'template.name',
});

/** Target parameter field paths declared by preset ParamSpec.target. */
export const SET_TARGET_FIELD = Object.freeze({
  'deliverable.structure': 'deliverable.structure',
  'deliverable.citationPolicy': 'deliverable.citationPolicy',
  'directories.work': 'directories.work',
  'directories.deliverables': 'directories.deliverables',
  'directories.evidence': 'directories.evidence',
});

/** Universal preset parameters that live at requirement top level. */
export const UNIVERSAL_PARAM_FIELDS = Object.freeze({
  depth: 'depth',
  granularity: 'granularity',
});

/**
 * Resolve a `--set` key against a preset definition.
 * @returns {{kind:'reserved'|'param'|'unknown', key:string, field?:string, spec?:object, target?:string|null, paramKey?:string}}
 */
export function resolveSetKey(presetDef, key) {
  if (SET_RESERVED_KEYS.includes(key)) {
    return { kind: 'reserved', key, field: SET_RESERVED_TARGETS[key] };
  }
  const spec = presetDef?.parameters?.[key];
  if (!spec) return { kind: 'unknown', key };
  if (UNIVERSAL_PARAM_FIELDS[key]) {
    return { kind: 'param', key, field: UNIVERSAL_PARAM_FIELDS[key], spec, target: null, paramKey: key };
  }
  if (spec.target) {
    const field = SET_TARGET_FIELD[spec.target] ?? spec.target;
    return { kind: 'param', key, field, spec, target: spec.target, paramKey: null };
  }
  return { kind: 'param', key, field: `parameters.${key}`, spec, target: null, paramKey: key };
}

/** Allowed `--set` keys (reserved + preset-declared) for error hints. */
export function allowedSetKeys(presetDef) {
  return [...SET_RESERVED_KEYS, ...Object.keys(presetDef?.parameters ?? {})];
}

/* -------------------------------------------------------------------------- */
/* Mode / operations / workflow rules (§3.2.4, §5.2)                          */
/* -------------------------------------------------------------------------- */

export function allowedModesFor(presetDef, workflowDef) {
  const presetModes = presetDef?.modes?.length ? presetDef.modes : MODES;
  const wfModes = workflowDef?.allowedModes?.length ? workflowDef.allowedModes : MODES;
  const out = MODES.filter((m) => presetModes.includes(m) && wfModes.includes(m));
  return out;
}

export function allowedFormatsFor(presetDef) {
  const formats = presetDef?.formats?.length ? presetDef.formats : FORMATS;
  return FORMATS.filter((f) => formats.includes(f));
}

export function availableOperatorsFor(workflowDef) {
  const available = workflowDef?.operators?.available;
  if (Array.isArray(available) && available.length > 0) return available;
  return [...OPERATOR_IDS];
}

export function operatorOrderFor(workflowDef) {
  const order = workflowDef?.operators?.order;
  if (Array.isArray(order) && order.length > 0) return order;
  return availableOperatorsFor(workflowDef);
}

/** Normalize an operator list into workflow order (dedupe is reported elsewhere). */
export function normalizeOperationList(ops, { workflowDef } = {}) {
  const order = operatorOrderFor(workflowDef);
  const set = new Set(Array.isArray(ops) ? ops : []);
  const normalized = order.filter((id) => set.has(id));
  for (const op of ops ?? []) {
    if (isOperatorId(op) && !normalized.includes(op)) normalized.push(op);
  }
  return normalized;
}

export function isOperatorId(value) {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(OPERATORS, value);
}

/**
 * Validate mode/operations combination against the fixed seven-operator
 * catalog and (when supplied) workflow availability (§3.2.4).
 * @returns {{code:string, message:string, operator?:string}[]}
 */
export function checkOperations(mode, ops, { workflowDef } = {}) {
  const errors = [];
  if (!Array.isArray(ops) || ops.length === 0) {
    errors.push({ code: 'OPERATION_REQUIRED', message: 'operations 不能为空（须为七算子非空子集）' });
    return errors;
  }
  const available = availableOperatorsFor(workflowDef);
  const seen = new Set();
  for (const op of ops) {
    if (!isOperatorId(op)) {
      errors.push({
        code: 'UNKNOWN_OPERATOR',
        message: `未知算子：${JSON.stringify(op)}（固定七算子：${OPERATOR_IDS.join(', ')}）`,
        operator: String(op),
      });
      continue;
    }
    if (seen.has(op)) {
      errors.push({ code: 'DUP_OPERATION', message: `算子重复：${op}`, operator: op });
      continue;
    }
    seen.add(op);
    if (!available.includes(op)) {
      errors.push({
        code: 'OPERATION_NOT_ALLOWED',
        message: `算子 ${op} 不在当前流程可用算子内（${available.join(', ')}）`,
        operator: op,
      });
    }
    if (mode && !OPERATORS[op].allowedModes.includes(mode)) {
      errors.push({
        code: 'OPERATION_NOT_ALLOWED',
        message: `算子 ${op} 在 mode=${mode} 下禁止使用（expand 算子仅 mode=expand 允许）`,
        operator: op,
      });
    }
  }
  return errors;
}

/* -------------------------------------------------------------------------- */
/* Paths and directory exclusivity (§4.1)                                     */
/* -------------------------------------------------------------------------- */

/** Normalize a POSIX-ish relative dir (backslashes → '/', strip trailing '/'). */
export function normalizeDir(value) {
  return String(value ?? '').replace(/\\/g, '/').replace(/\/+$/g, '');
}

/** Validate a relative source directory; returns an error message or null. */
export function sourceDirProblem(dir) {
  if (typeof dir !== 'string' || dir.length === 0) return '来源目录必须是非空字符串';
  if (/[\u0000-\u001f\u007f]/.test(dir)) return '来源目录不得含控制字符';
  if (dir.includes('\\')) return '来源目录必须是 POSIX 路径（不含反斜杠）';
  if (dir.startsWith('/')) return '来源目录必须是相对路径，不得以 / 开头';
  if (/^[A-Za-z]:/.test(dir)) return '来源目录不得含盘符';
  if (dir.startsWith('//')) return '来源目录不得为 UNC 路径';
  if (dir === '.' || dir === '..') return '来源目录不得是 . 或 ..';
  const segments = dir.split('/');
  for (const seg of segments) {
    if (seg === '') return '来源目录含空路径段';
    if (seg === '.' || seg === '..') return '来源目录不得含 . 或 .. 路径段';
  }
  if (dir.endsWith('/')) return '来源目录不得以 / 结尾';
  return null;
}

/** Lower-cased comparable form of a POSIX relative dir (Windows semantics). */
function cmpPath(p) {
  return normalizeDir(p).toLowerCase();
}

/** True when `a` equals `b` or one is an ancestor of the other. */
export function pathsOverlap(a, b) {
  const x = cmpPath(a);
  const y = cmpPath(b);
  if (x === y) return true;
  return x.startsWith(`${y}/`) || y.startsWith(`${x}/`);
}

/**
 * Lexical directory exclusivity check (§4.1 matrix). Returns
 * `{code:'DIRECTORY_CONFLICT', message, pair:[a,b]}[]`.
 * Real-path/case checks are layered on top by the materializer when fs is
 * available; this lexical check is always safe and deterministic.
 */
export function directoryConflicts({ directories = {}, sourceDirs = [] } = {}) {
  const errors = [];
  const work = normalizeDir(directories.work ?? '_dsh');
  const deliverables = normalizeDir(directories.deliverables ?? 'deliverables/<req-id>');
  const evidence = normalizeDir(directories.evidence ?? 'evidence/<req-id>');
  const fixed = [
    ['directories.work', work],
    ['directories.deliverables', deliverables],
    ['directories.evidence', evidence],
    ['requirements', 'requirements'],
    ['.dsh/materials', '.dsh/materials'],
  ];
  const push = (a, b, why) => {
    errors.push({
      code: 'DIRECTORY_CONFLICT',
      message: `目录冲突：${a} 与 ${b} ${why}`,
      pair: [a, b],
    });
  };
  for (let i = 0; i < fixed.length; i += 1) {
    for (let j = i + 1; j < fixed.length; j += 1) {
      const [ka, va] = fixed[i];
      const [kb, vb] = fixed[j];
      if (pathsOverlap(va, vb)) push(ka, kb, '相等或互为祖先/后代（目录必须两两互斥）');
    }
  }
  const dirs = Array.isArray(sourceDirs) ? sourceDirs.map(normalizeDir) : [];
  for (const src of dirs) {
    if (src === '' || src === '.') {
      errors.push({ code: 'DIRECTORY_CONFLICT', message: '目录冲突：来源目录不得是工作区根', pair: ['sources.dirs', src] });
      continue;
    }
    for (const [k, v] of fixed) {
      if (pathsOverlap(src, v)) push('sources.dirs', k, '互不包含（来源目录不得与引擎目录重叠）');
    }
  }
  for (let i = 0; i < dirs.length; i += 1) {
    for (let j = i + 1; j < dirs.length; j += 1) {
      if (pathsOverlap(dirs[i], dirs[j])) push('sources.dirs', 'sources.dirs', `来源目录不得互相嵌套：${dirs[i]} 与 ${dirs[j]}`);
    }
  }
  return errors;
}

/** Expand the `<req-id>` placeholder in a directory template. */
export function expandReqId(template, reqId) {
  return String(template ?? '').replace(/<req-id>/g, String(reqId ?? ''));
}

/* -------------------------------------------------------------------------- */
/* Preset parameters: value validation and defaults (§3.4.1, §5.2)           */
/* -------------------------------------------------------------------------- */

/**
 * Validate an already-typed value against a preset ParamSpec.
 * @returns {{ok:boolean, message?:string}}
 */
export function validateParamValue(spec, value) {
  if (!spec || typeof spec !== 'object') return { ok: true };
  const type = spec.type;
  switch (type) {
    case 'string': {
      if (typeof value !== 'string') return { ok: false, message: `应为字符串，实际 ${typeof value}` };
      if (spec.min !== undefined && value.length < spec.min) return { ok: false, message: `长度不得小于 ${spec.min}` };
      if (spec.max !== undefined && value.length > spec.max) return { ok: false, message: `长度不得大于 ${spec.max}` };
      if (spec.pattern) {
        try {
          if (!new RegExp(spec.pattern).test(value)) return { ok: false, message: `不匹配 pattern ${spec.pattern}` };
        } catch {
          /* invalid pattern in definition is a definition error, not an input error */
        }
      }
      return { ok: true };
    }
    case 'integer': {
      if (typeof value !== 'number' || !Number.isInteger(value)) return { ok: false, message: `应为整数，实际 ${JSON.stringify(value)}` };
      if (spec.min !== undefined && value < spec.min) return { ok: false, message: `不得小于 ${spec.min}` };
      if (spec.max !== undefined && value > spec.max) return { ok: false, message: `不得大于 ${spec.max}` };
      return { ok: true };
    }
    case 'boolean': {
      if (typeof value !== 'boolean') return { ok: false, message: `应为布尔值 true/false，实际 ${JSON.stringify(value)}` };
      return { ok: true };
    }
    case 'enum': {
      if (typeof value !== 'string' || !(spec.values ?? []).includes(value)) {
        return { ok: false, message: `取值非法：${JSON.stringify(value)}（允许：${(spec.values ?? []).join(' | ')}）` };
      }
      return { ok: true };
    }
    case 'list': {
      if (!Array.isArray(value)) return { ok: false, message: `应为列表，实际 ${typeof value}` };
      if (spec.min !== undefined && value.length < spec.min) return { ok: false, message: `元素个数不得少于 ${spec.min}` };
      if (spec.max !== undefined && value.length > spec.max) return { ok: false, message: `元素个数不得多于 ${spec.max}` };
      const itemType = spec.itemType ?? 'string';
      for (const item of value) {
        if (itemType === 'integer') {
          if (typeof item !== 'number' || !Number.isInteger(item)) return { ok: false, message: `列表项应为整数：${JSON.stringify(item)}` };
          if (spec.min !== undefined && item < spec.min) return { ok: false, message: `列表项不得小于 ${spec.min}：${item}` };
          if (spec.max !== undefined && item > spec.max) return { ok: false, message: `列表项不得大于 ${spec.max}：${item}` };
        } else {
          if (typeof item !== 'string') return { ok: false, message: `列表项应为字符串：${JSON.stringify(item)}` };
          if (spec.values && !spec.values.includes(item)) {
            return { ok: false, message: `列表项取值非法：${JSON.stringify(item)}（允许：${spec.values.join(' | ')}）` };
          }
          if (spec.pattern) {
            try {
              if (!new RegExp(spec.pattern).test(item)) return { ok: false, message: `列表项不匹配 pattern ${spec.pattern}：${JSON.stringify(item)}` };
            } catch {
              /* ignore invalid definition regex */
            }
          }
        }
      }
      return { ok: true };
    }
    default:
      return { ok: true };
  }
}

/** Deep clone plain JSON-ish values (arrays/objects/primitives). */
export function cloneJson(value) {
  if (Array.isArray(value)) return value.map(cloneJson);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) out[key] = cloneJson(value[key]);
    return out;
  }
  return value;
}

/** Deep equality for JSON values. */
export function deepEqual(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) if (!deepEqual(a[i], b[i])) return false;
    return true;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (const key of ka) {
      if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
      if (!deepEqual(a[key], b[key])) return false;
    }
    return true;
  }
  return false;
}

/** Normalize a value for equality comparison on a given requirement field. */
export function valuesEqual(field, a, b) {
  if (field === 'operations') {
    const sa = [...new Set(a ?? [])].sort();
    const sb = [...new Set(b ?? [])].sort();
    return deepEqual(sa, sb);
  }
  if (field === 'sources.dirs') {
    const na = (a ?? []).map(normalizeDir);
    const nb = (b ?? []).map(normalizeDir);
    if (na.length !== nb.length) return false;
    return deepEqual([...new Set(na)].sort(), [...new Set(nb)].sort());
  }
  return deepEqual(a, b);
}

/* -------------------------------------------------------------------------- */
/* Misc helpers                                                               */
/* -------------------------------------------------------------------------- */

export { DEFAULT_BUDGET, REQ_ID_PATTERN, REQ_ID_MIN_LENGTH, REQ_ID_MAX_LENGTH };

/** Resolve a `--set` value into the default map: parameter default value. */
export function paramDefault(spec) {
  if (!spec || spec.default === undefined) return undefined;
  return cloneJson(spec.default);
}
