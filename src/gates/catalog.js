/**
 * Built-in check catalog (spec §6.4.1 closed set; `type` is the identifier).
 * `CHECK_TYPES` mirrors the definition-schema closed enum; the catalog adds
 * parameter documentation and implicit/engine flags.
 */

import { CHECK_TYPES } from '../schema/constants.js';
import { MaterialsError } from '../errors.js';

export const BUILTIN_CHECK_TYPES = Object.freeze([...CHECK_TYPES]);

export const CHECK_CATALOG = Object.freeze([
  { type: 'min-chars', params: ['file', 'min', 'requirementField'], description: '去空白字符数 >= 下限；min 必须为已解析整数，否则配置错误=失败' },
  { type: 'required-sections', params: ['file', 'sections', 'requirementField'], description: '每个 section 以 Markdown/HTML 标题出现；sections 为空=失败（除非 allowEmpty+理由）' },
  { type: 'file-min-bytes', params: ['file', 'min', 'requirementField'], description: '普通文件字节数 >= 下限' },
  { type: 'json-gate', params: ['file', 'equals', 'nonEmpty', 'emptyArray'], description: 'JSON 可解析并逐路径比较；空配置=失败' },
  { type: 'forbidden-patterns', params: ['file', 'patterns?'], description: '草稿/中间文本无任一禁止模式；patterns 为空=失败' },
  { type: 'internal-markers-valid', params: ['file', 'claimsFile?'], description: '草稿标记引用存在、无旧式锚点、关键结论有标记' },
  { type: 'claims-sources', params: ['file', 'extractionIndex?'], description: 'claims 结构/标签/来源/锚点/quote/模式规则' },
  { type: 'triangulation', params: ['file'], description: '关键跨源归纳 >=2 源；单源/推断清单入 scope' },
  { type: 'conflicts-adjudicated', params: ['file', 'allowEmpty?'], description: '冲突裁定完整；open 必须关联 gap' },
  { type: 'authority-valid', params: [], description: '权威快照 order/rule/origin 合法' },
  { type: 'coverage-complete', params: ['allowGaps?', 'failOnUncertain?'], description: '覆盖账本完备性（pending/failed/gap/refs/excluded/required）' },
  { type: 'outline-valid', params: ['file', 'units'], description: 'faithful-reconstruct 大纲覆盖幻灯片（基础实现）' },
  { type: 'image-placement', params: ['file', 'units'], description: '图片放置（PR-03：显式未实现，固定失败）' },
  { type: 'extraction-complete', params: [], description: '每个来源在 extraction/index.jsonl 有合法登记（基础实现）' },
  { type: 'extraction-integrity', params: [], description: '提取产物哈希与登记一致（基础实现）' },
  { type: 'render-record-valid', params: ['file?'], description: 'render.json 引擎记录、哈希与工具证据' },
  { type: 'clean-deliverable', params: ['sidecar', 'citationPolicy', 'externalLinks', 'artifact?'], description: '渲染后产物 clean 扫描（内部标记/标签/策略）' },
  { type: 'citation-policy', params: ['sidecar', 'policy', 'finalMap'], description: '引用编号/参考文献与 final-map 一致或 none 无残留' },
  { type: 'html-single-file', params: ['file'], description: 'HTML 自包含，无脚本/外链资源' },
  { type: 'final-map-valid', params: ['file', 'adapter'], description: 'final-map 覆盖/哈希/excerpt/section/引用校验' },
  { type: 'key-claim-locations', params: ['file'], description: '每个关键结论恰一条位置映射且可定位' },
  { type: 'verification-complete', params: [], description: '全部 VT done、subject 匹配、无 open blocking/major、关键结论/验收/rubric 满足' },
  { type: 'tasks-complete', params: [], description: '当前阶段关联任务全部 done 且满足 taskPolicy' },
  { type: 'plan-board', params: [], description: '计划阶段存在 producer 任务且 scopeHash 非空' },
  { type: 'traceability-valid', params: ['file'], description: '草稿追踪矩阵行覆盖/状态/证据/位置' },
  { type: 'traceability-final', params: ['file'], description: '最终追踪矩阵行覆盖/最终位置/缺口/与草稿 id 集合一致' },
  { type: 'command', params: ['command', 'args', 'cwd', 'timeoutMs', 'env', 'reportPathEnv'], description: '工作区命令校验器（运行器 PR-09 之前显式失败）' },
  { type: 'publish-integrity', params: [], description: '批准 subject == 候选；completed 交付物哈希一致（引擎内建）' },
  { type: 'cleanup-check', params: [], description: 'deliverables 干净、证据清单一致、需求哈希一致（引擎内建）' },
  { type: 'manifest-integrity', params: [], description: '来源冻结：清单哈希与来源集合/哈希不可变（每次提交隐式）' },
  { type: 'required-artifacts', params: [], description: '每个声明产物存在且非空（每次提交隐式；空声明=配置错误）' },
].map((entry) => Object.freeze(entry)));

const BY_TYPE = new Map(CHECK_CATALOG.map((e) => [e.type, e]));

export function isKnownCheckType(type) {
  return BY_TYPE.has(type);
}

export function getCatalogEntry(type) {
  return BY_TYPE.get(type) ?? null;
}

export function assertCheckTypeKnown(type) {
  if (!isKnownCheckType(type)) {
    throw new MaterialsError('DEF_UNKNOWN_CHECK', {
      message: `未知的检查类型：${String(type)}（允许：${BUILTIN_CHECK_TYPES.join(', ')} 或 command）`,
      details: { type },
    });
  }
  return type;
}

/**
 * Which check types are engine-enforced for a stage (BL-8, §6.4.1). Never
 * removable; `evaluateChecks` always appends these with normalized targets and
 * ignores declared params for them (a declared check of the same type can only
 * add an extra evaluation, never replace/weaken the engine one).
 *
 * Dynamic rules:
 *   - extraction-integrity: any work/render/verify stage when workflow.units
 *     declares units (extraction is then mandatory data);
 *   - coverage-complete: work/render/verify stages after the plan gate (or any
 *     such stage when the workflow has no plan gate) when units are declared;
 *   - render: render-record-valid, final-map-valid, key-claim-locations,
 *     clean-deliverable, citation-policy, traceability-final; html-single-file
 *     for html deliverables; image-placement when image units are declared;
 *   - verify: verification-complete.
 */
export function engineEnforcedTypesForStage(stageKind, { workflow = null, requirement = null, stageId = null } = {}) {
  const units = Array.isArray(workflow?.units) ? workflow.units : [];
  const hasUnits = units.length > 0;
  const hasImageUnits = units.some((u) => u && u.type === 'image');
  const format = requirement?.deliverable?.format ?? null;
  const out = [];
  if (stageKind === 'render') {
    out.push('render-record-valid', 'final-map-valid', 'key-claim-locations', 'clean-deliverable', 'citation-policy', 'traceability-final');
    if (format === 'html') out.push('html-single-file');
    if (hasImageUnits) out.push('image-placement');
  }
  if (stageKind === 'verify') out.push('verification-complete');
  if (['work', 'render', 'verify'].includes(stageKind)) {
    if (hasUnits) out.push('extraction-integrity');
    if (hasUnits) {
      const stages = workflow?.stages ?? [];
      const stageIdx = stageId === null ? -1 : stages.findIndex((s) => s && s.id === stageId);
      const planGateIdx = stages.findIndex((s) => s.kind === 'approval' && s.gate === 'plan');
      // Coverage completeness is enforced once the plan is confirmed (draft /
      // write / render / verify …); stages before the plan gate (extract,
      // corpus, plan) are still filling the ledger. Unknown/custom stages are
      // treated as post-plan (fail-closed), and workflows without a plan gate
      // always enforce it.
      const postPlan = planGateIdx === -1 || stageIdx === -1 || stageIdx > planGateIdx;
      if (postPlan) out.push('coverage-complete');
    }
  }
  return out;
}
