// Fixed v0.2 operator catalog (§8.1). Definitions may only select/order these
// seven operators; there is no data-driven operator registration in v0.2.
// Chinese descriptions are the single source used in stage briefings.

export const OPERATOR_IDS = Object.freeze([
  'understand',
  'organize',
  'induce',
  'refine',
  'expand',
  'digest',
  'explain',
]);

export const ALL_MODES = Object.freeze(['faithful', 'synthesize', 'expand']);

/**
 * @typedef {object} OperatorDef
 * @property {string} id
 * @property {string} name          Chinese label
 * @property {string} summary       One-line responsibility
 * @property {string[]} outputs     Artifacts / product roles
 * @property {string} boundary      Boundary by mode
 * @property {{faithful:string,synthesize:string,expand:string}} modeNotes
 * @property {string[]} allowedModes
 */

/** @type {Readonly<Record<string, OperatorDef>>} */
export const OPERATORS = Object.freeze({
  understand: Object.freeze({
    id: 'understand',
    name: '理解',
    summary: '澄清受众、目标、范围、术语、关键问题与验收标准，形成后续工作的共同理解。',
    outputs: Object.freeze(['brief', '来源提取', '大纲']),
    boundary: '全模式适用：只做澄清与结构化理解，不引入源外事实。',
    modeNotes: Object.freeze({
      faithful: '只依据来源澄清受众/范围/关键问题；不得把模型推测写成来源结论。',
      synthesize: '可在理解阶段归纳跨源问题与术语，但关键结论必须有来源依据。',
      expand: '可提出待拓展的问题与外部补充范围；外部资料须标「外部补充」并带 URL 与 accessedAt。',
    }),
    allowedModes: ALL_MODES,
  }),
  organize: Object.freeze({
    id: 'organize',
    name: '整理',
    summary: '去重、分类、索引、时间线、对照表与锚点，产出 claims / taxonomy / outline。',
    outputs: Object.freeze(['claims', 'taxonomy', 'outline', '对照表/时间线/索引']),
    boundary: '全模式适用：只重排与索引既有来源，不新增未经来源支持的事实。',
    modeNotes: Object.freeze({
      faithful: '按来源原意归类与索引；冲突进入 conflicts.jsonl，不擅自裁决。',
      synthesize: '可跨源重组与对照；每条主张保留来源锚点与标签。',
      expand: '可为外部补充建立来源条目与索引；外部资料仍须 URL + accessedAt。',
    }),
    allowedModes: ALL_MODES,
  }),
  induce: Object.freeze({
    id: 'induce',
    name: '归纳',
    summary: '从多条来源提炼主题、规律与结论；每条「跨源归纳」至少 2 个独立来源。',
    outputs: Object.freeze(['主题/规律/结论', 'claims 标签「跨源归纳」']),
    boundary: '全模式适用（faithful 允许有据归纳）；跨源归纳 ≥2 源，模型推断必须显式标注。',
    modeNotes: Object.freeze({
      faithful: '仅可做有 ≥2 锚点的跨源归纳；来源不足时保留缺口，不得补写。',
      synthesize: '可归纳、重组与构造示例（示例须标为示例/模型推断）；不得外部检索补充。',
      expand: '可基于外部补充做拓展性归纳；「外部补充」须 URL + accessedAt。',
    }),
    allowedModes: ALL_MODES,
  }),
  refine: Object.freeze({
    id: 'refine',
    name: '完善',
    summary: '统一口径、结构、术语与表达，补齐过渡与层次，使成稿连贯一致。',
    outputs: Object.freeze(['结构统一后的草稿', '术语一致的表达']),
    boundary: 'faithful 不得引入源外事实；refine 只改表达与结构，不改变事实断言。',
    modeNotes: Object.freeze({
      faithful: '统一口径与表达，不引入任何源外事实；不得扩大原意。',
      synthesize: '可重写与重组表达；新增示例须标注为示例/模型推断。',
      expand: '可整合外部补充并统一口径；外部内容仍须保留来源标注。',
    }),
    allowedModes: ALL_MODES,
  }),
  expand: Object.freeze({
    id: 'expand',
    name: '拓展',
    summary: '在来源基础上补充关联知识、应用、反例与前沿；外部资料须标「外部补充」并带 URL。',
    outputs: Object.freeze(['拓展知识', '应用与案例', '前沿与争议', '延伸阅读']),
    boundary: '仅 expand 模式允许；「外部补充」必须带 URL 与 accessedAt，禁止出现在 faithful/synthesize。',
    modeNotes: Object.freeze({
      faithful: '禁止使用（faithful 模式不得引入源外资料或拓展）。',
      synthesize: '禁止使用（synthesize 禁止外部检索补充；可构造示例但不得标外部补充）。',
      expand: '允许并必须带 URL + accessedAt；只可出现在 expand 模式。',
    }),
    allowedModes: Object.freeze(['expand']),
  }),
  digest: Object.freeze({
    id: 'digest',
    name: '总结',
    summary: '压缩为摘要、要点卡、一页纸；只压缩既有内容，不新增事实。',
    outputs: Object.freeze(['摘要', '要点卡', '一页纸']),
    boundary: '全模式适用：只压缩不新增事实；不得把推断写成事实。',
    modeNotes: Object.freeze({
      faithful: '只摘录与压缩来源；保留适用范围与待确认事项。',
      synthesize: '可跨源压缩；关键结论保留来源标签；模型推断须标注。',
      expand: '摘要可含外部补充，但必须保留 URL/accessedAt 与「外部补充」标签。',
    }),
    allowedModes: ALL_MODES,
  }),
  explain: Object.freeze({
    id: 'explain',
    name: '讲解',
    summary: '分层解释、例题、类比、易错点与自测；构造示例须标为示例/模型推断。',
    outputs: Object.freeze(['分层讲解', '例题与解析', '易错点', '自测题']),
    boundary: '全模式适用：构造的示例/类比必须标为示例/模型推断，不得伪造来源引用。',
    modeNotes: Object.freeze({
      faithful: '只讲解来源已有内容；不得用未出现的例子替代来源事实，构造示例须明示。',
      synthesize: '允许构造示例、类比与例题（标为示例/模型推断）；例题答案须可复核。',
      expand: '可引入外部资料支撑讲解；外部内容标「外部补充」+URL+accessedAt。',
    }),
    allowedModes: ALL_MODES,
  }),
});

export const OPERATOR_LIST = Object.freeze(OPERATOR_IDS.map((id) => OPERATORS[id]));

export function isOperator(value) {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(OPERATORS, value);
}

export function getOperator(id) {
  return isOperator(id) ? OPERATORS[id] : undefined;
}

export function operatorName(id) {
  return getOperator(id)?.name ?? id;
}

/** Operators allowed for a given mode. */
export function operatorsForMode(mode) {
  if (!ALL_MODES.includes(mode)) return [];
  return OPERATOR_IDS.filter((id) => OPERATORS[id].allowedModes.includes(mode));
}

/**
 * Normalize a selection: validate known ids, detect duplicates, keep the
 * preferred workflow order for the result.
 * @param {unknown} selected
 * @param {{available?: string[], order?: string[], mode?: string}} [opts]
 * @returns {{ok:boolean, operators:string[], errors:{code:string, message:string, operator?:string}[]}}
 */
export function validateOperators(selected, opts = {}) {
  const errors = [];
  const available = opts.available ?? OPERATOR_IDS;
  const order = opts.order && opts.order.length ? opts.order : available;
  if (!Array.isArray(selected)) {
    errors.push({ code: 'OPERATION_NOT_ALLOWED', message: 'operations 必须是算子数组' });
    return { ok: false, operators: [], errors };
  }
  if (selected.length === 0) {
    errors.push({ code: 'OPERATION_REQUIRED', message: 'operations 不能为空' });
    return { ok: false, operators: [], errors };
  }
  const seen = new Set();
  for (const op of selected) {
    if (typeof op !== 'string' || !isOperator(op)) {
      errors.push({ code: 'DEF_UNKNOWN_OPERATOR', message: `未知算子：${JSON.stringify(op)}（固定七算子：${OPERATOR_IDS.join(', ')}）`, operator: String(op) });
      continue;
    }
    if (seen.has(op)) {
      errors.push({ code: 'DUP_OPERATION', message: `算子重复：${op}`, operator: op });
      continue;
    }
    seen.add(op);
    if (!available.includes(op)) {
      errors.push({ code: 'OPERATION_NOT_ALLOWED', message: `算子 ${op} 不在当前流程可用算子内（${available.join(', ')}）`, operator: op });
    }
    if (opts.mode && !OPERATORS[op].allowedModes.includes(opts.mode)) {
      errors.push({ code: 'OPERATION_NOT_ALLOWED', message: `算子 ${op} 在 mode=${opts.mode} 下禁止使用（仅 expand 模式允许 expand 算子）`, operator: op });
    }
  }
  const normalized = [];
  for (const id of order) {
    if (seen.has(id)) normalized.push(id);
  }
  for (const id of selected) {
    if (isOperator(id) && seen.has(id) && !normalized.includes(id) && available.includes(id)) normalized.push(id);
  }
  return { ok: errors.length === 0, operators: normalized, errors };
}

/** Human-readable operator block for stage briefings. */
export function describeOperator(id, mode) {
  const op = getOperator(id);
  if (!op) return `${id}：未知算子（不在固定七算子目录中）`;
  const note = mode && op.modeNotes[mode] ? op.modeNotes[mode] : op.boundary;
  return `【${op.name} / ${op.id}】${op.summary}\n  产物角色：${op.outputs.join('、')}\n  边界：${note}`;
}

export function describeOperators(ids, mode) {
  return ids.map((id) => describeOperator(id, mode)).join('\n');
}
