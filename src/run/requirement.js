/**
 * Requirement materialization at start (§3.2, §4.5) + requirement card (§5.9.1).
 *
 * The requirement is normally produced by the intake/requirement modules
 * (PR-06a). The runtime accepts either an already-materialized requirement
 * object or a candidate-shaped object and fills preset/engine defaults here
 * so that `startRun` is independently testable. Critical fields are never
 * defaulted (spec §3.2.2).
 */

import { DEFAULT_DIRECTORIES, DEFAULT_WORK_DIR } from '../constants.js';
import { MaterialsError } from '../errors.js';
import { expandedDirectoryValues } from './paths.js';
import {
  deepClone,
  hashCanonical,
  isPlainObject,
  normalizeText,
  requireArg,
} from './util.js';

export const REQ_SCHEMA_VERSION = 2;
export const REQ_KIND = 'materials-workflow/requirement';

export const MODES = Object.freeze(['faithful', 'synthesize', 'expand']);
export const OPERATIONS = Object.freeze(['understand', 'organize', 'induce', 'refine', 'expand', 'digest', 'explain']);
export const FORMATS = Object.freeze(['md', 'docx', 'pptx', 'pdf', 'html']);
export const CITATION_POLICIES = Object.freeze(['references', 'none']);
export const STRUCTURE_SOURCES = Object.freeze(['explicit', 'slide-outline']);
export const DEPTHS = Object.freeze(['overview', 'standard', 'deep']);
export const GRANULARITIES = Object.freeze(['brief', 'standard', 'detailed']);

/** Fields `materials_revise` may change (§4.5); id/workflow/preset/directories are immutable. */
export const REVISABLE_TOP_FIELDS = Object.freeze([
  'mode',
  'operations',
  'deliverable',
  'sources',
  'acceptance',
  'audience',
  'language',
  'depth',
  'granularity',
  'parameters',
  'authority',
  'budget',
  'rules',
]);

/** Requirement fields whose change triggers reconfirm after the requirement gate (§5.9.3). */
export const CRITICAL_REVISION_FIELDS = Object.freeze([
  'mode',
  'operations',
  'deliverable.format',
  'deliverable.file',
  'deliverable.structure',
  'deliverable.structureSource',
  'deliverable.citationPolicy',
  'acceptance',
  'sources',
  'authority',
  'directories',
]);

export const DEFAULT_RULES = Object.freeze({
  forbiddenPatterns: Object.freeze([
    'claims.jsonl',
    'materials_start',
    'materials_submit',
    'materials_approve',
    'materials_status',
    'materials_revise',
    'materials_resume',
    'materials_task',
    'materials_ledger',
    'materials_verify',
    '【提取失败】',
    '【质量不足】',
    '【提取存疑】',
    '【单源】',
    '【未核实】',
  ]),
  internalMarkerPatterns: Object.freeze(['[[mw:']),
});

const DELIVERABLE_EXT = Object.freeze({ md: 'md', html: 'html', docx: 'docx', pptx: 'pptx', pdf: 'pdf' });

function reqError(message, details) {
  return new MaterialsError('INVALID_CANDIDATE', { message, details });
}

function firstDefined(...values) {
  for (const v of values) if (v !== undefined && v !== null) return v;
  return undefined;
}

function provenanceSource(fieldPath, provenance, explicitKeys) {
  const entry = provenance?.[fieldPath];
  if (entry && typeof entry === 'object' && typeof entry.source === 'string') return entry;
  if (explicitKeys.has(fieldPath)) return { source: 'flag', detail: 'start input' };
  return { source: 'preset', detail: 'preset/engine materialization' };
}

function normalizeAcceptance(value, sourceLabel) {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw reqError(`${sourceLabel} acceptance 必须是数组`);
  return value.map((item, i) => {
    if (typeof item === 'string') {
      const text = item.trim();
      if (!text) throw reqError(`acceptance[${i}] 不能为空`);
      return { id: `A${i + 1}`, text: text.slice(0, 200), verify: 'deliverable' };
    }
    if (!isPlainObject(item)) throw reqError(`acceptance[${i}] 必须是字符串或 {id,text,verify}`);
    const text = String(item.text ?? '').trim();
    if (!text) throw reqError(`acceptance[${i}].text 不能为空`);
    const id = typeof item.id === 'string' && /^A\d+$/.test(item.id) ? item.id : `A${i + 1}`;
    const verify = item.verify === 'rubric' ? 'rubric' : 'deliverable';
    return { id, text: text.slice(0, 200), verify };
  });
}

function normalizeStructure(value) {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw reqError('deliverable.structure 必须是字符串数组');
  return value.map((s, i) => {
    const text = String(s ?? '').trim();
    if (!text) throw reqError(`deliverable.structure[${i}] 不能为空`);
    return text.slice(0, 80);
  });
}

/**
 * Materialize a v2 requirement object from a candidate/requirement input plus
 * preset/workflow defaults. Throws INVALID_CANDIDATE when a critical field is
 * missing or invalid.
 *
 * @param {object} input - `{ requirement?, candidate? }` (either may be the
 *   full requirement shape; `candidate` may be flat like intake candidate).
 */
export function materializeRequirement({
  workspace,
  reqId,
  requirement: rawRequirement,
  candidate: rawCandidate,
  workflow,
  preset,
  now,
}) {
  const explicit = new Set();
  const input = {};
  const src = rawRequirement ?? rawCandidate ?? {};
  if (!isPlainObject(src)) throw reqError('requirement/candidate 必须是对象');
  const candidateFlat = rawRequirement === undefined && rawCandidate !== undefined;

  // Flatten the intake candidate shape (`mode`, `format`, `structure`, ...).
  const pickFlat = (key) => {
    if (src[key] !== undefined) {
      explicit.add(key);
      return src[key];
    }
    return undefined;
  };
  if (candidateFlat || src.deliverable === undefined) {
    const mode = pickFlat('mode');
    if (mode !== undefined) input.mode = mode;
    const operations = pickFlat('operations');
    if (operations !== undefined) input.operations = operations;
    const format = pickFlat('format');
    const file = pickFlat('file') ?? pickFlat('deliverableFile');
    const structure = pickFlat('structure');
    const structureSource = pickFlat('structureSource');
    const minChars = pickFlat('minChars');
    const minBytes = pickFlat('minBytes');
    const citationPolicy = pickFlat('citationPolicy');
    if ([format, file, structure, structureSource, minChars, minBytes, citationPolicy].some((v) => v !== undefined)) {
      input.deliverable = {
        ...(format !== undefined ? { format } : {}),
        ...(file !== undefined ? { file } : {}),
        ...(structure !== undefined ? { structure } : {}),
        ...(structureSource !== undefined ? { structureSource } : {}),
        ...(minChars !== undefined ? { minChars } : {}),
        ...(minBytes !== undefined ? { minBytes } : {}),
        ...(citationPolicy !== undefined ? { citationPolicy } : {}),
      };
    }
    const sources = pickFlat('sources');
    if (sources !== undefined) {
      input.sources = Array.isArray(sources) ? { dirs: sources } : sources;
    }
    for (const key of ['acceptance', 'audience', 'language', 'depth', 'granularity', 'parameters', 'authority', 'title', 'rules']) {
      const v = pickFlat(key);
      if (v !== undefined) input[key] = v;
    }
  }
  if (rawRequirement !== undefined && isPlainObject(rawRequirement)) {
    for (const key of [
      'mode', 'operations', 'deliverable', 'sources', 'acceptance', 'audience', 'language', 'depth',
      'granularity', 'parameters', 'authority', 'title', 'rules', 'budget', 'directories', 'template',
      'provenance', 'assumptions', 'structureSource', 'format', 'file', 'structure', 'minChars',
      'minBytes', 'citationPolicy',
    ]) {
      if (rawRequirement[key] !== undefined) {
        explicit.add(key);
        if (key === 'format' || key === 'file' || key === 'structure' || key === 'minChars' || key === 'minBytes' || key === 'citationPolicy') {
          input.deliverable = { ...(input.deliverable ?? {}), [key]: rawRequirement[key] };
        } else if (key === 'structureSource') {
          input.deliverable = { ...(input.deliverable ?? {}), structureSource: rawRequirement[key] };
        } else if (key === 'sources' && Array.isArray(rawRequirement[key])) {
          input.sources = { dirs: rawRequirement[key] };
        } else {
          input[key] = rawRequirement[key];
        }
      }
    }
    if (rawRequirement.deliverable && isPlainObject(rawRequirement.deliverable)) {
      for (const k of ['format', 'file', 'structure', 'structureSource', 'minChars', 'minBytes', 'citationPolicy']) {
        if (rawRequirement.deliverable[k] !== undefined) explicit.add(`deliverable.${k}`);
      }
    }
  }

  const pd = preset?.defaults ?? {};
  const pdel = pd.deliverable ?? {};
  const wf = workflow ?? {};
  const provenance = isPlainObject(input.provenance) ? { ...input.provenance } : {};

  // --- mode / operations ---
  const mode = firstDefined(input.mode, pd.mode);
  if (mode === undefined) throw reqError('缺少关键字段 mode（faithful|synthesize|expand）');
  if (!MODES.includes(mode)) throw reqError(`mode 非法：${String(mode)}（合法：${MODES.join(', ')}）`);
  const allowedModes = Array.isArray(preset?.modes) ? preset.modes : Array.isArray(wf.allowedModes) ? wf.allowedModes : MODES;
  if (!allowedModes.includes(mode)) {
    throw new MaterialsError('MODE_NOT_ALLOWED', {
      message: `mode=${mode} 不被当前预设/流程允许（允许：${allowedModes.join(', ')}）`,
      details: { mode, allowedModes },
    });
  }
  const operationsRaw = firstDefined(input.operations, pd.operations);
  if (operationsRaw === undefined) throw reqError('缺少关键字段 operations');
  if (!Array.isArray(operationsRaw) || operationsRaw.length === 0) throw reqError('operations 必须是非空数组');
  const seenOps = new Set();
  for (const op of operationsRaw) {
    if (!OPERATIONS.includes(op)) throw reqError(`未知算子：${String(op)}（合法：${OPERATIONS.join(', ')}）`);
    if (seenOps.has(op)) throw new MaterialsError('DUP_OPERATION', { message: `operations 重复：${op}`, details: { operation: op } });
    seenOps.add(op);
  }
  const operations = [...seenOps];
  if (operations.includes('expand') && mode !== 'expand') {
    throw reqError('expand 算子仅允许 mode=expand');
  }
  const availableOps = Array.isArray(wf.operators?.available) ? wf.operators.available : null;
  if (availableOps) {
    for (const op of operations) {
      if (!availableOps.includes(op)) {
        throw new MaterialsError('OPERATION_NOT_ALLOWED', {
          message: `算子 ${op} 不被当前流程允许`,
          details: { operation: op, available: availableOps },
        });
      }
    }
  }

  // --- deliverable ---
  const deliverableIn = isPlainObject(input.deliverable) ? input.deliverable : {};
  const format = firstDefined(deliverableIn.format, input.format, pdel.format);
  if (format === undefined) throw reqError('缺少关键字段 deliverable.format');
  if (!FORMATS.includes(format)) throw reqError(`deliverable.format 非法：${String(format)}（合法：${FORMATS.join(', ')}）`);
  const allowedFormats = Array.isArray(preset?.formats) ? preset.formats : FORMATS;
  if (!allowedFormats.includes(format)) {
    throw new MaterialsError('INVALID_CANDIDATE', {
      message: `deliverable.format=${format} 不被当前预设允许（允许：${allowedFormats.join(', ')}）`,
      details: { format, allowedFormats },
    });
  }
  let file = firstDefined(deliverableIn.file, input.file, pdel.file);
  if (file === undefined) file = `deliverable.${DELIVERABLE_EXT[format]}`;
  if (typeof file !== 'string' || file.length === 0 || file.length > 120) throw reqError('deliverable.file 必须是 1..120 字符');
  if (/[\\/]/.test(file) || file.includes('..') || file.startsWith('.') || /[\u0000-\u001f\u007f]/.test(file)) {
    throw reqError('deliverable.file 必须是单段文件名（不含 / \\ ..、不以 . 开头、不含控制字符）');
  }
  if (!file.toLowerCase().endsWith(`.${DELIVERABLE_EXT[format]}`)) {
    throw reqError(`deliverable.file 必须匹配格式后缀 .${DELIVERABLE_EXT[format]}（收到 ${file}）`);
  }
  const structureSource = firstDefined(deliverableIn.structureSource, input.structureSource, pdel.structureSource, 'explicit');
  if (!STRUCTURE_SOURCES.includes(structureSource)) throw reqError(`deliverable.structureSource 非法：${String(structureSource)}`);
  const structure = normalizeStructure(firstDefined(deliverableIn.structure, input.structure, pdel.structure, []));
  if (structureSource !== 'slide-outline' && structure.length === 0) {
    throw reqError('缺少关键字段 deliverable.structure（仅 structureSource:slide-outline 允许为空）');
  }
  const minChars = firstDefined(deliverableIn.minChars, pdel.minChars, 1);
  if (!Number.isInteger(minChars) || minChars < 1) throw reqError('deliverable.minChars 必须是 >=1 的整数');
  const minBytes = firstDefined(deliverableIn.minBytes, pdel.minBytes, 1);
  if (!Number.isInteger(minBytes) || minBytes < 1) throw reqError('deliverable.minBytes 必须是 >=1 的整数');
  const citationPolicy = firstDefined(
    deliverableIn.citationPolicy,
    input.citationPolicy,
    pdel.citationPolicy,
    pd.citationPolicy,
    'references',
  );
  if (!CITATION_POLICIES.includes(citationPolicy)) throw reqError(`deliverable.citationPolicy 非法：${String(citationPolicy)}`);
  const deliverable = { format, file, structure, structureSource, minChars, minBytes, citationPolicy };

  // --- sources ---
  const sourcesIn = firstDefined(input.sources, pd.sources, { dirs: ['sources'] });
  const sources = isPlainObject(sourcesIn) ? { ...sourcesIn } : { dirs: sourcesIn };
  if (!Array.isArray(sources.dirs) || sources.dirs.length === 0) throw reqError('缺少关键字段 sources.dirs（非空数组）');
  for (const dir of sources.dirs) {
    if (typeof dir !== 'string' || dir.trim() === '') throw reqError('sources.dirs 每项必须是非空目录字符串');
    if (/^[A-Za-z]:/.test(dir) || dir.startsWith('/') || dir.startsWith('\\')) throw reqError(`sources.dirs 必须是相对工作区的目录：${dir}`);
  }
  sources.dirs = [...sources.dirs];
  for (const key of ['include', 'exclude']) {
    if (sources[key] !== undefined && !Array.isArray(sources[key])) throw reqError(`sources.${key} 必须是数组`);
  }

  // --- acceptance ---
  const acceptanceRaw = firstDefined(input.acceptance, pd.acceptance);
  if (acceptanceRaw === undefined) throw reqError('缺少关键字段 acceptance');
  const acceptance = normalizeAcceptance(acceptanceRaw, 'requirement');
  if (!acceptance || acceptance.length === 0) throw reqError('acceptance 不能为空');
  const accIds = new Set();
  for (const a of acceptance) {
    if (accIds.has(a.id)) throw reqError(`acceptance id 重复：${a.id}`);
    accIds.add(a.id);
  }

  // --- non-critical ---
  const audience = firstDefined(input.audience, pd.audience, '');
  const language = firstDefined(input.language, pd.language, 'zh-CN');
  const depth = firstDefined(input.depth, pd.depth, 'standard');
  if (!DEPTHS.includes(depth)) throw reqError(`depth 非法：${String(depth)}`);
  const granularity = firstDefined(input.granularity, pd.granularity, 'standard');
  if (!GRANULARITIES.includes(granularity)) throw reqError(`granularity 非法：${String(granularity)}`);
  const parameters = { ...(pd.parameters ?? {}), ...(isPlainObject(input.parameters) ? input.parameters : {}) };
  const authority = firstDefined(input.authority, preset?.authority, wf.authority);
  const workflowId = wf.id ?? 'unknown';
  const presetId = preset?.id ?? 'inline';
  const titleRaw = firstDefined(input.title, preset?.title, wf.title, reqId);
  const title = String(titleRaw).slice(0, 120);
  const budgetRaw = firstDefined(input.budget, wf.budget, preset?.budget, {});
  const budget = {
    maxWallMs: Number.isInteger(budgetRaw.maxWallMs) ? budgetRaw.maxWallMs : 7_200_000,
    maxSubagents: Number.isInteger(budgetRaw.maxSubagents) ? budgetRaw.maxSubagents : 6,
    longRunning: Boolean(budgetRaw.longRunning),
  };
  const templateIn = firstDefined(input.template, preset?.template, wf.templates?.default);
  const template = typeof templateIn === 'string'
    ? { name: templateIn }
    : isPlainObject(templateIn)
      ? { ...templateIn }
      : null;

  // directories: requirement > preset defaults > engine default; placeholders expanded.
  const dirRaw = firstDefined(input.directories, pd.directories, DEFAULT_DIRECTORIES);
  const expandedDirs = expandedDirectoryValues({ directories: dirRaw }, reqId);
  const directories = {
    work: expandedDirs.work ?? DEFAULT_WORK_DIR,
    deliverables: expandedDirs.deliverables,
    evidence: expandedDirs.evidence,
  };

  const rulesIn = isPlainObject(input.rules) ? input.rules : {};
  const rules = {
    forbiddenPatterns: Array.isArray(rulesIn.forbiddenPatterns)
      ? [...rulesIn.forbiddenPatterns]
      : [...DEFAULT_RULES.forbiddenPatterns],
    internalMarkerPatterns: Array.isArray(rulesIn.internalMarkerPatterns)
      ? [...rulesIn.internalMarkerPatterns]
      : [...DEFAULT_RULES.internalMarkerPatterns],
  };
  const assumptions = Array.isArray(input.assumptions)
    ? input.assumptions
    : [
        { id: 'H1', text: '来源按 sources.dirs 列出的目录读取；运行开始后来源清单冻结。' },
        { id: 'H2', text: '关键字段来自调用方/预设；非关键字段由预设或引擎默认填充。' },
      ];

  // Provenance is keyed by tracked FIELD PATHS only (spec §3.2.2; validated by
  // src/schema/requirement.js: `mode`, `sources.dirs`, `deliverable.format`,
  // `directories.work`, `rules`, `template.name`, `parameters.<key>`, …). No
  // aggregate `deliverable`/`sources`/`directories` keys are emitted.
  const PROVENANCE_FIELD_PATHS = [
    'title', 'mode', 'operations', 'sources.dirs', 'acceptance', 'audience', 'language', 'depth', 'granularity',
    'authority', 'budget', 'rules', 'deliverable.format', 'deliverable.file', 'deliverable.structure',
    'deliverable.structureSource', 'deliverable.minChars', 'deliverable.minBytes', 'deliverable.citationPolicy',
    'directories.work', 'directories.deliverables', 'directories.evidence', 'template.name',
  ];
  const provenanceOut = {};
  for (const [k, v] of Object.entries(provenance ?? {})) {
    if (PROVENANCE_FIELD_PATHS.includes(k) || (k.startsWith('parameters.') && k.length > 'parameters.'.length)) provenanceOut[k] = v;
  }
  const setProv = (field, source, detail) => {
    if (!provenanceOut[field]) provenanceOut[field] = { source, ...(detail ? { detail } : {}) };
  };
  const ex = (...names) => names.some((n) => explicit.has(n));
  const dEx = (k) => ex(`deliverable.${k}`, k, 'deliverable');
  setProv('title', ...(ex('title') ? ['flag', 'start input'] : (preset?.title ? ['preset', presetId] : (wf.title ? ['preset', workflowId] : ['default', 'engine default']))));
  setProv('mode', ...(ex('mode') ? ['flag', 'start input'] : ['preset', presetId]));
  setProv('operations', ...(ex('operations') ? ['flag', 'start input'] : ['preset', presetId]));
  for (const k of ['format', 'file', 'structure', 'structureSource', 'minChars', 'minBytes', 'citationPolicy']) {
    setProv(`deliverable.${k}`, ...(dEx(k) ? ['flag', 'start input'] : ['preset', `${presetId}.defaults`]));
  }
  setProv('sources.dirs', ...(ex('sources') ? ['flag', 'start input'] : ['preset', `${presetId}.defaults`]));
  setProv('acceptance', ...(ex('acceptance') ? ['flag', 'start input'] : ['preset', `${presetId}.defaults`]));
  setProv('audience', ...(ex('audience') ? ['flag', 'start input'] : (pd.audience !== undefined ? ['preset', `${presetId}.defaults`] : ['default', 'engine default'])));
  setProv('language', ...(ex('language') ? ['flag', 'start input'] : (pd.language !== undefined ? ['preset', `${presetId}.defaults`] : ['default', 'engine default'])));
  setProv('depth', ...(ex('depth') ? ['flag', 'start input'] : (pd.depth !== undefined ? ['preset', `${presetId}.defaults`] : ['default', 'engine default'])));
  setProv('granularity', ...(ex('granularity') ? ['flag', 'start input'] : (pd.granularity !== undefined ? ['preset', `${presetId}.defaults`] : ['default', 'engine default'])));
  setProv('directories.work', ...(ex('directories') ? ['flag', 'start input'] : (pd.directories?.work !== undefined ? ['preset', `${presetId}.defaults`] : ['default', 'engine default'])));
  setProv('directories.deliverables', ...(ex('directories') ? ['flag', 'start input'] : (pd.directories?.deliverables !== undefined ? ['preset', `${presetId}.defaults`] : ['default', 'engine default'])));
  setProv('directories.evidence', ...(ex('directories') ? ['flag', 'start input'] : (pd.directories?.evidence !== undefined ? ['preset', `${presetId}.defaults`] : ['default', 'engine default'])));
  setProv('budget', ...(ex('budget') ? ['flag', 'start input'] : ((wf.budget || preset?.budget) ? ['preset', wf.budget ? `${workflowId}.budget` : `${presetId}.defaults`] : ['default', 'engine default'])));
  setProv('rules', ...(ex('rules') ? ['flag', 'start input'] : ['default', 'engine default']));
  if (template?.name !== undefined && template?.name !== null) {
    setProv('template.name', ...(ex('template', 'template.name') ? ['flag', 'start input'] : (preset?.template || wf.templates?.default ? ['preset', `${presetId}.template`] : ['default', 'engine default'])));
  }
  if (authority !== undefined) {
    setProv('authority', ...(ex('authority') ? ['flag', 'start input'] : (preset?.authority || wf.authority ? ['preset', preset?.authority ? presetId : workflowId] : ['default', 'engine default'])));
  }
  for (const key of Object.keys(parameters)) {
    setProv(`parameters.${key}`, ...(ex('parameters', `parameters.${key}`) ? ['flag', 'start input'] : ['preset', `${presetId}.parameters`]));
  }

  return {
    schemaVersion: REQ_SCHEMA_VERSION,
    kind: REQ_KIND,
    id: reqId,
    title,
    workflow: workflowId,
    preset: presetId,
    mode,
    operations,
    sources,
    deliverable,
    acceptance,
    audience: String(audience ?? ''),
    language: String(language ?? 'zh-CN'),
    depth,
    granularity,
    parameters,
    ...(authority !== undefined ? { authority } : {}),
    directories,
    budget,
    ...(template ? { template } : {}),
    rules,
    provenance: provenanceOut,
    assumptions,
    createdAt: now,
    updatedAt: now,
    revision: 1,
  };
}

/**
 * Candidate digest used by the start idempotency index: excludes the assigned
 * id / timestamps / revision (`runId` and requirement identity may differ on
 * auto-allocation) but covers every material field.
 */
export function startCandidateHash(requirement) {
  const { id: _id, createdAt: _c, updatedAt: _u, revision: _r, ...rest } = requirement;
  return hashCanonical(rest);
}

const PROVENANCE_LABELS = Object.freeze({
  flag: '显式 flag',
  preset: '预设',
  user_answer: '权威回答',
  nl: '自然语言（已接地）',
  model_declared: '模型声明',
  default: '默认',
});

export function provenanceLabel(source) {
  return PROVENANCE_LABELS[source] ?? String(source ?? '未标注');
}

function formatValue(value) {
  if (Array.isArray(value)) return value.map((v) => (isPlainObject(v) ? `${v.id}: ${v.text}` : String(v))).join('；');
  if (isPlainObject(value)) return JSON.stringify(value);
  return value === '' ? '（空）' : String(value ?? '');
}

/** Deterministic requirement card (`00_intake/requirement-card.md` 首段). */
export function renderRequirementCard(requirement) {
  const prov = requirement.provenance ?? {};
  const rows = [
    ['运行', `${requirement.id}`],
    ['标题', requirement.title],
    ['流程 / 预设', `${requirement.workflow} / ${requirement.preset}`],
    ['mode', requirement.mode],
    ['operations', requirement.operations.join(', ')],
    ['来源目录', (requirement.sources?.dirs ?? []).join(', ')],
    ['交付物格式 / 文件', `${requirement.deliverable.format} / ${requirement.deliverable.file}`],
    ['结构', (requirement.deliverable.structure ?? []).join('；') || '（由 slide-outline 自动生成）'],
    ['字符/字节下限', `${requirement.deliverable.minChars} 去空白字符 / ${requirement.deliverable.minBytes} 字节`],
    ['引用策略', requirement.deliverable.citationPolicy],
    ['验收标准', requirement.acceptance.map((a) => `${a.id}: ${a.text}`).join('；')],
    ['受众 / 语言', `${requirement.audience || '（通用读者）'} / ${requirement.language}`],
    ['depth / granularity', `${requirement.depth} / ${requirement.granularity}`],
    ['工作目录', requirement.directories.work],
    ['交付目录', requirement.directories.deliverables],
    ['证明目录', requirement.directories.evidence],
    ['预算', `maxWallMs=${requirement.budget.maxWallMs}; maxSubagents=${requirement.budget.maxSubagents}; longRunning=${requirement.budget.longRunning}`],
  ];
  const lines = ['## 需求单', '', '| 字段 | 值 | 来源 |', '|---|---|---|'];
  for (const [label, value] of rows) lines.push(`| ${label} | ${String(value).replace(/\|/g, '\\|')} | — |`);
  lines.push('', '### 字段来源', '');
  const provEntries = Object.entries(prov);
  if (provEntries.length === 0) lines.push('- （未提供 provenance）');
  for (const [field, entry] of provEntries) {
    lines.push(`- \`${field}\`：${formatValue(requirement[field])}（${provenanceLabel(entry.source)}${entry.detail ? `：${entry.detail}` : ''}）`);
  }
  lines.push('', '### 关键假设', '');
  for (const a of requirement.assumptions ?? []) lines.push(`- ${a.id}: ${a.text}`);
  lines.push('', '### 验收标准', '');
  for (const a of requirement.acceptance) lines.push(`- ${a.id}: ${a.text}（verify=${a.verify}）`);
  lines.push('', '### 来源清单', '');
  for (const dir of requirement.sources?.dirs ?? []) lines.push(`- ${dir}`);
  lines.push('');
  return lines.join('\n');
}

/** Normalize white-space-folded text (re-exported for cards/tests). */
export function cardNormalize(value) {
  return normalizeText(value);
}

export { requireArg, deepClone };
