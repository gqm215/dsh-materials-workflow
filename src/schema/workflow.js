// Strict workflow definition validator (kind: materials-workflow/workflow,
// schemaVersion 2). Hand-written; see spec §3.3, §6.4.1, §8.

import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import {
  err,
  warn,
  f,
  fi,
  makeCtx,
  checkKeys,
  pickKnown,
  copyExtras,
  isPlainObject,
  vString,
  vEnum,
  vInt,
  vBool,
  vArray,
  vObject,
  vStringArray,
  relPathProblem,
} from './common.js';
import {
  SCHEMA_VERSION,
  KINDS,
  MODES,
  STAGE_KINDS,
  GATE_KINDS,
  CONFIRM_TARGETS,
  APPROVAL_POLICIES,
  UNIT_TYPES,
  ENUMERATORS,
  ENUMERATOR_UNIT,
  EXCLUSION_REASONS,
  CHECK_TYPES,
  REQUIREMENT_FIELDS_BY_CHECK,
  INSTRUCTION_VARIABLES,
  VERIFY_ROLES,
  DEFAULT_CRITICAL_DOMAINS,
} from './constants.js';
import {
  validateAuthority,
  validateBudget,
  validateConcurrency,
  validateExtraction,
} from './shared.js';
import { isOperator, OPERATOR_IDS } from '../definitions/operators.js';
import { BUILTIN_WORKFLOW_IDS } from '../definitions/reserved.js';

export const WORKFLOW_FIELDS = [
  'schemaVersion',
  'kind',
  'id',
  'version',
  'title',
  'description',
  'commands',
  'defaultPreset',
  'allowedModes',
  'operators',
  'units',
  'ledger',
  'authority',
  'rubric',
  'stages',
  'verification',
  'verify',
  'budget',
  'concurrency',
  'extraction',
  'render',
  'templates',
];

const STAGE_FIELDS = [
  'id',
  'kind',
  'title',
  'artifacts',
  'checks',
  'operators',
  'instructions',
  'gate',
  'confirms',
  'policy',
  'onReject',
  'question',
  'contextArtifacts',
  'taskPolicy',
  'allowDynamicArtifacts',
  'render',
  'produces',
];

const ID_PATTERN = /^[a-z][a-z0-9-]{1,47}$/;
const STAGE_ID_PATTERN = /^[a-z][a-z0-9-]{1,31}$/;
const COMMAND_PATTERN = /^[a-z][a-z0-9_-]*$/;
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

const RUN_REL_PLACEHOLDERS = ['candidate', 'deliverableFile', 'deliverable'];

const FORBIDDEN_ARTIFACT_PREFIXES = ['.workflow/', 'evidence/', '00_intake/', 'deliverables/', '40_verify/', 'board/'];
const FORBIDDEN_ARTIFACT_EXACT = ['extraction/index.jsonl', 'ledger/coverage.json', 'ledger/gaps.json', 'ledger/authority.json'];

// Per-check allowed params and required params (§6.4.1, §7.2.3).
// Note: only parameters that the spec marks as mandatory at definition time are
// `required` here. Engine-derived context (canonical sidecar/report paths,
// citationPolicy/externalLinks from preset/requirement) may be omitted in stage
// `checks` and resolved at evaluation time (stage tables in §8 list most checks
// by type only). `type: command` is always strict (scriptFiles + command).
const CHECK_SPECS = {
  'min-chars': { params: ['file', 'min', 'requirementField', 'allowEmpty'], required: ['file'] },
  'required-sections': { params: ['file', 'sections', 'requirementField', 'allowEmpty'], required: ['file'] },
  'file-min-bytes': { params: ['file', 'min', 'requirementField', 'allowEmpty'], required: ['file'] },
  'json-gate': { params: ['file', 'equals', 'nonEmpty', 'emptyArray', 'allowEmpty'], required: [] },
  'forbidden-patterns': { params: ['file', 'patterns', 'allowEmpty'], required: [] },
  'internal-markers-valid': { params: ['file', 'claimsFile', 'allowEmpty'], required: [] },
  'claims-sources': { params: ['file', 'extractionIndex', 'allowEmpty'], required: [] },
  triangulation: { params: ['file', 'allowNoKeyClaims', 'allowEmpty'], required: [] },
  'conflicts-adjudicated': { params: ['file', 'allowEmpty'], required: [] },
  'authority-valid': { params: ['allowEmpty'], required: [] },
  'coverage-complete': { params: ['allowGaps', 'failOnUncertain', 'allowEmpty'], required: [] },
  'outline-valid': { params: ['file', 'units', 'allowEmpty'], required: [] },
  'image-placement': { params: ['file', 'units', 'allowEmpty'], required: [] },
  'extraction-complete': { params: ['allowEmpty'], required: [] },
  'extraction-integrity': { params: ['allowEmpty'], required: [] },
  'render-record-valid': { params: ['file', 'allowEmpty'], required: [] },
  'clean-deliverable': { params: ['sidecar', 'citationPolicy', 'externalLinks', 'artifact', 'allowEmpty'], required: [] },
  'citation-policy': { params: ['sidecar', 'policy', 'finalMap', 'allowEmpty'], required: [] },
  'html-single-file': { params: ['file', 'allowEmpty'], required: [] },
  'final-map-valid': { params: ['file', 'adapter', 'allowEmpty'], required: [] },
  'key-claim-locations': { params: ['file', 'allowEmpty'], required: [] },
  'verification-complete': { params: ['allowEmpty'], required: [] },
  'tasks-complete': { params: ['allowEmpty'], required: [] },
  'plan-board': { params: ['allowEmpty'], required: [] },
  'traceability-valid': { params: ['file', 'allowEmpty'], required: [] },
  'traceability-final': { params: ['file', 'allowEmpty'], required: [] },
  command: {
    params: ['id', 'version', 'command', 'args', 'cwd', 'timeoutMs', 'env', 'scriptFiles', 'reportPathEnv', 'allowEmpty'],
    required: ['command', 'scriptFiles'],
  },
  'publish-integrity': { params: ['allowEmpty'], required: [] },
  'cleanup-check': { params: ['allowEmpty'], required: [] },
  'manifest-integrity': { params: ['allowEmpty'], required: [] },
  'required-artifacts': { params: ['allowEmpty'], required: [] },
};

const PATH_CHECK_PARAMS = new Set(['file', 'sidecar', 'finalMap', 'artifact', 'claimsFile', 'extractionIndex']);
const ADAPTER_VALUES = ['md', 'html', 'docx', 'pptx', 'pdf'];

function checkRunPath(ctx, value, field, { allowCandidate = true, allowDeliverableFile = true } = {}) {
  if (typeof value !== 'string' || value.length === 0) {
    err(ctx, 'DEF_SCHEMA', field, `字段 ${field} 应为非空路径字符串`);
    return;
  }
  if (value === '{{candidate}}') {
    if (!allowCandidate) err(ctx, 'DEF_SCHEMA', field, `字段 ${field} 不允许使用 {{candidate}}`);
    return;
  }
  const allowPlaceholders = allowDeliverableFile ? ['deliverableFile'] : [];
  const problem = relPathProblem(value, { allowPlaceholders, label: '路径' });
  if (problem) err(ctx, 'DEF_SCHEMA', field, `字段 ${field}：${problem}`);
}

function validateCheckParam(ctx, type, key, value, field, check, checkField) {
  switch (key) {
    case 'allowEmpty':
      vBool(ctx, value, field);
      return;
    case 'allowNoKeyClaims':
    case 'allowGaps':
    case 'failOnUncertain':
      vBool(ctx, value, field);
      return;
    case 'min':
      vInt(ctx, value, field, { min: 1, label: '整数下限' });
      return;
    case 'requirementField': {
      const allowed = REQUIREMENT_FIELDS_BY_CHECK[type] ?? [];
      if (typeof value !== 'string' || !allowed.includes(value)) {
        err(ctx, 'DEF_SCHEMA', field, `字段 ${field} 取值非法：${JSON.stringify(value)}（${type} 允许：${allowed.join(' | ') || '无'}）`);
      }
      return;
    }
    case 'file':
    case 'sidecar':
    case 'finalMap':
    case 'artifact':
    case 'claimsFile':
    case 'extractionIndex':
      checkRunPath(ctx, value, field, { allowCandidate: type !== 'render-record-valid' || true, allowDeliverableFile: true });
      return;
    case 'sections':
      vStringArray(ctx, value, field, { required: true, minItems: 1, label: '章节数组' });
      return;
    case 'patterns':
      vStringArray(ctx, value, field, { required: true, minItems: 1, label: '模式数组' });
      return;
    case 'nonEmpty':
    case 'emptyArray':
    case 'units':
      vStringArray(ctx, value, field, { required: true, minItems: 1, label: '数组' });
      return;
    case 'equals': {
      const o = vObject(ctx, value, field, { required: true, label: 'equals 对象' });
      if (o && Object.keys(o).length === 0) err(ctx, 'DEF_SCHEMA', field, `字段 ${field} 不能为空对象（空配置=失败）`);
      return;
    }
    case 'citationPolicy':
    case 'policy':
      vEnum(ctx, value, field, ['references', 'none'], { required: true, label: '引用策略' });
      return;
    case 'externalLinks':
      vEnum(ctx, value, field, ['forbid', 'allow'], { required: true, label: '外部链接策略' });
      return;
    case 'adapter':
      vString(ctx, value, field, { required: true, min: 1, max: 64 });
      return;
    case 'id':
      vString(ctx, value, field, { pattern: /^[a-z][a-z0-9-]{0,47}$/, patternMessage: `字段 ${field} 应为小写 slug（如 sources-crosscheck）` });
      return;
    case 'version':
      vString(ctx, value, field, { min: 1, max: 32 });
      return;
    case 'command': {
      const c = vString(ctx, value, field, { required: true, min: 1, max: 256, label: '可执行名' });
      if (c !== undefined && /\{\{/.test(c)) err(ctx, 'DEF_INVALID_VALIDATOR', field, `字段 ${field} 不允许占位符（command 必须是直接可执行名/路径，不经过 shell）`);
      return;
    }
    case 'args': {
      const arr = vStringArray(ctx, value, field, { required: true, minItems: 0, itemMin: 0, itemMax: 4096, label: 'argv 数组' });
      if (arr) {
        arr.forEach((a, i) => {
          const tokens = [...a.matchAll(/\{\{([^{}]*)\}\}/g)].map((m) => m[1]);
          for (const tok of tokens) {
            if (!['workspace', 'runId', 'runDir', 'evidenceDir', 'reportPath', 'gateId', 'stageId'].includes(tok)) {
              err(ctx, 'DEF_INVALID_VALIDATOR', fi(field, i), `字段 ${fi(field, i)} 使用了不允许的占位符 {{${tok}}}（允许：workspace/runId/runDir/evidenceDir/reportPath/gateId/stageId）`);
            }
          }
          if (a.replace(/\{\{[^{}]*\}\}/g, '').includes('{{')) err(ctx, 'DEF_INVALID_VALIDATOR', fi(field, i), `字段 ${fi(field, i)} 占位符未闭合`);
        });
      }
      return;
    }
    case 'cwd': {
      if (typeof value !== 'string') {
        err(ctx, 'DEF_SCHEMA', field, `字段 ${field} 应为字符串`);
        return;
      }
      if (value === '{{runDir}}') return;
      const problem = relPathProblem(value, { label: 'cwd' });
      if (problem) err(ctx, 'DEF_INVALID_VALIDATOR', field, `字段 ${field}：${problem}（workspace 相对路径或 {{runDir}}）`);
      return;
    }
    case 'timeoutMs':
      vInt(ctx, value, field, { min: 1, max: 600000, label: '超时毫秒' });
      return;
    case 'env': {
      const o = vObject(ctx, value, field, { required: true, label: '环境变量对象' });
      if (!o) return;
      for (const k of Object.keys(o)) {
        if (k.startsWith('x-')) continue;
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) {
          err(ctx, 'DEF_INVALID_VALIDATOR', f(field, k), `字段 ${f(field, k)}：环境变量名非法`);
          continue;
        }
        if (typeof o[k] !== 'string') {
          err(ctx, 'DEF_INVALID_VALIDATOR', f(field, k), `字段 ${f(field, k)} 应为字符串`);
        }
      }
      return;
    }
    case 'scriptFiles': {
      const arr = vArray(ctx, value, field, { required: true, minItems: 1, label: 'scriptFiles 数组' });
      if (!arr) return;
      arr.forEach((item, i) => {
        const itemField = fi(field, i);
        if (typeof item !== 'string') {
          err(ctx, 'DEF_INVALID_VALIDATOR', itemField, `字段 ${itemField} 应为工作区相对脚本路径`);
          return;
        }
        const problem = relPathProblem(item, { label: 'scriptFiles 路径' });
        if (problem) {
          err(ctx, 'DEF_INVALID_VALIDATOR', itemField, `字段 ${itemField}：${problem}`);
          return;
        }
        if (ctx.workspace) {
          const abs = path.resolve(ctx.workspace, item);
          let ok = false;
          try {
            ok = existsSync(abs) && statSync(abs).isFile();
          } catch {
            ok = false;
          }
          if (!ok) {
            err(ctx, 'DEF_INVALID_VALIDATOR', itemField, `字段 ${itemField}：工作区校验器脚本不存在或不是普通文件：${item}（解析为 ${abs}）`);
          }
        }
      });
      return;
    }
    case 'reportPathEnv':
      vString(ctx, value, field, { min: 1, max: 128 });
      return;
    default:
      err(ctx, 'DEF_SCHEMA', field, `未知检查参数 ${key}（检查 ${type}）`);
  }
}

function validateCheck(ctx, raw, field, checkIndex) {
  const obj = vObject(ctx, raw, field, { required: true, label: '检查对象' });
  if (!obj) return undefined;
  if (obj.type === undefined) {
    err(ctx, 'DEF_SCHEMA', f(field, 'type'), `检查缺少 type（${field}）`);
    return undefined;
  }
  if (typeof obj.type !== 'string' || !CHECK_TYPES.includes(obj.type)) {
    err(ctx, 'DEF_UNKNOWN_CHECK', f(field, 'type'), `未知 check 类型：${JSON.stringify(obj.type)}（闭集见 §6.4.1；允许：${CHECK_TYPES.join(', ')}）`);
    return undefined;
  }
  const type = obj.type;
  const spec = CHECK_SPECS[type];
  checkKeys(ctx, obj, field, ['type', ...spec.params], ['type', ...spec.required]);
  const out = { type };

  // Generic structural checks for required values (type-level errors are reported here).
  for (const key of spec.required) {
    if (obj[key] === undefined) {
      const code = type === 'command' ? 'DEF_INVALID_VALIDATOR' : 'DEF_SCHEMA';
      err(ctx, code, f(field, key), type === 'command'
        ? `字段 ${f(field, key)}：类型为 command 的检查缺少 ${key}（scriptFiles 必填、非空且脚本必须存在）`
        : `缺少必填字段 ${f(field, key)}（检查 ${type}）`);
    }
  }
  for (const key of Object.keys(obj)) {
    if (key === 'type' || key.startsWith('x-')) continue;
    if (!spec.params.includes(key)) continue; // unknown keys already reported by checkKeys
    validateCheckParam(ctx, type, key, obj[key], f(field, key), out, field);
  }

  // Cross-parameter rules: configuration errors are load-time errors (fail-closed).
  if (type === 'min-chars' || type === 'file-min-bytes') {
    const hasMin = obj.min !== undefined;
    const hasReq = obj.requirementField !== undefined;
    if (hasMin && hasReq) err(ctx, 'DEF_SCHEMA', field, `${type} 不能同时声明 min 与 requirementField`);
    if (!hasMin && !hasReq && obj.allowEmpty !== true) err(ctx, 'DEF_SCHEMA', field, `${type} 必须声明 min 或 requirementField（缺失下限 = 配置错误，不允许默认通过）`);
  }
  if (type === 'required-sections') {
    const hasSections = obj.sections !== undefined;
    const hasReq = obj.requirementField !== undefined;
    if (hasSections && hasReq) err(ctx, 'DEF_SCHEMA', field, 'required-sections 不能同时声明 sections 与 requirementField');
    if (!hasSections && !hasReq) err(ctx, 'DEF_SCHEMA', field, 'required-sections 必须声明 sections 或 requirementField（空 sections 不允许默认通过）');
  }
  if (type === 'json-gate') {
    if (obj.equals === undefined && obj.nonEmpty === undefined && obj.emptyArray === undefined && obj.allowEmpty !== true) {
      err(ctx, 'DEF_SCHEMA', field, 'json-gate 至少需要 equals/nonEmpty/emptyArray 之一（空配置=失败）');
    }
  }
  if (type === 'command') {
    // scriptFiles missing/empty handled above; report empty array as validator error too.
    if (Array.isArray(obj.scriptFiles) && obj.scriptFiles.length === 0) {
      err(ctx, 'DEF_INVALID_VALIDATOR', f(field, 'scriptFiles'), `字段 ${f(field, 'scriptFiles')} 不能为空数组（脚本哈希必须入证据）`);
    }
    if (typeof obj.command === 'string' && obj.command.trim() === '') {
      err(ctx, 'DEF_INVALID_VALIDATOR', f(field, 'command'), `字段 ${f(field, 'command')} 不能为空`);
    }
  }
  for (const key of ['allowEmpty', 'allowNoKeyClaims', 'allowGaps', 'failOnUncertain']) {
    if (obj[key] !== undefined) out[key] = obj[key];
  }
  // Keep every validated check parameter in the normalized definition (file,
  // min, requirementField, patterns, sidecar, policy, command/args/scriptFiles…)
  // even if a value was invalid: diagnostics already mark the definition bad.
  for (const key of spec.params) {
    if (obj[key] !== undefined && out[key] === undefined) out[key] = obj[key];
  }
  copyExtras(obj, out);
  return out;
}

function validateChecks(ctx, value, field) {
  const arr = vArray(ctx, value, field, { required: false, label: '检查数组' });
  if (arr === undefined) return undefined;
  const out = [];
  arr.forEach((item, i) => {
    const c = validateCheck(ctx, item, fi(field, i), i);
    if (c !== undefined) out.push(c);
  });
  return out;
}

function validateStageRender(ctx, value, field) {
  const obj = vObject(ctx, value, field, { required: true, label: '阶段 render 对象' });
  if (!obj) return undefined;
  checkKeys(ctx, obj, field, ['adapters'], []);
  if (obj.adapters === undefined) return {};
  const a = vObject(ctx, obj.adapters, f(field, 'adapters'), { required: true, label: 'adapters 对象' });
  if (!a) return {};
  checkKeys(ctx, a, f(field, 'adapters'), ADAPTER_VALUES, []);
  const out = { adapters: pickKnown(a, ADAPTER_VALUES) };
  if (a.md !== undefined) vEnum(ctx, a.md, f(f(field, 'adapters'), 'md'), ['builtin'], { label: 'md adapter' });
  if (a.html !== undefined) vEnum(ctx, a.html, f(f(field, 'adapters'), 'html'), ['builtin'], { label: 'html adapter' });
  if (a.pdf !== undefined) vEnum(ctx, a.pdf, f(f(field, 'adapters'), 'pdf'), ['office', 'latex'], { label: 'pdf adapter' });
  if (a.docx !== undefined) vEnum(ctx, a.docx, f(f(field, 'adapters'), 'docx'), ['office'], { label: 'docx adapter' });
  if (a.pptx !== undefined) vEnum(ctx, a.pptx, f(f(field, 'adapters'), 'pptx'), ['office'], { label: 'pptx adapter' });
  return out;
}

function validateTaskPolicy(ctx, value, field) {
  const obj = vObject(ctx, value, field, { required: true, label: 'taskPolicy 对象' });
  if (!obj) return undefined;
  checkKeys(ctx, obj, field, ['required', 'kinds', 'minTasks'], []);
  const out = {};
  if (obj.required !== undefined) out.required = vBool(ctx, obj.required, f(field, 'required'));
  if (obj.kinds !== undefined) out.kinds = vStringArray(ctx, obj.kinds, f(field, 'kinds'), { minItems: 0, unique: true, label: '任务类型数组' });
  if (obj.minTasks !== undefined) out.minTasks = vInt(ctx, obj.minTasks, f(field, 'minTasks'), { min: 0 });
  return out;
}

function validateOnReject(ctx, value, field) {
  const obj = vObject(ctx, value, field, { required: true, label: 'onReject 对象' });
  if (!obj) return undefined;
  checkKeys(ctx, obj, field, ['action', 'stage'], ['action']);
  const action = vEnum(ctx, obj.action, f(field, 'action'), ['stay', 'reopen'], { required: true, label: '驳回动作' });
  if (action === 'stay') {
    if (obj.stage !== undefined) err(ctx, 'DEF_SCHEMA', f(field, 'stage'), `onReject.action=stay 时不得声明 stage`);
    return { action: 'stay' };
  }
  if (action === 'reopen') {
    const stage = vString(ctx, obj.stage, f(field, 'stage'), { required: true, min: 1, max: 32 });
    return stage === undefined ? { action: 'reopen' } : { action: 'reopen', stage };
  }
  return undefined;
}

function validateInstructions(ctx, value, field) {
  const s = vString(ctx, value, field, { min: 1, max: 20000, label: '阶段说明文本' });
  if (s === undefined) return undefined;
  if (s.includes('${')) err(ctx, 'DEF_SCHEMA', field, `字段 ${field} 不允许表达式/JS（禁止 \${...}），只允许白名单 {{变量}}`);
  const tokens = [...s.matchAll(/\{\{([^{}]*)\}\}/g)].map((m) => m[1].trim());
  for (const tok of tokens) {
    if (!INSTRUCTION_VARIABLES.includes(tok)) {
      err(ctx, 'DEF_SCHEMA', field, `字段 ${field} 使用了不允许的模板变量 {{${tok}}}（白名单：${INSTRUCTION_VARIABLES.join(', ')}）`);
    }
  }
  const leftover = s.replace(/\{\{[^{}]*\}\}/g, '');
  if (leftover.includes('{{') || leftover.includes('}}')) err(ctx, 'DEF_SCHEMA', field, `字段 ${field} 模板变量未闭合`);
  return s;
}

function isForbiddenArtifact(p) {
  if (FORBIDDEN_ARTIFACT_EXACT.includes(p)) return true;
  return FORBIDDEN_ARTIFACT_PREFIXES.some((prefix) => p === prefix.slice(0, -1) || p.startsWith(prefix));
}

function validateArtifact(ctx, value, field, stage, stageIndex) {
  if (typeof value !== 'string' || value.length === 0) {
    err(ctx, 'DEF_SCHEMA', field, `字段 ${field} 应为非空 run 相对路径字符串`);
    return;
  }
  if (value.includes('{{deliverable}}')) {
    err(ctx, 'DEF_SCHEMA', field, `字段 ${field} 使用了 {{deliverable}}：该占位符仅供 publish 阶段引擎内部使用，不得出现在声明产物中（非 publish 阶段一律禁止）`);
    return;
  }
  if (value === '{{candidate}}') {
    if (stage.kind !== 'render') err(ctx, 'DEF_SCHEMA', field, `字段 ${field}：{{candidate}} 仅允许出现在 render 阶段`);
    return;
  }
  if (value.includes('{{candidate}}')) {
    err(ctx, 'DEF_SCHEMA', field, `字段 ${field}：{{candidate}} 必须单独作为产物条目（展开为 50_final/candidate/<deliverable.file>）`);
    return;
  }
  const tokens = [...value.matchAll(/\{\{([^{}]*)\}\}/g)].map((m) => m[1].trim());
  for (const tok of tokens) {
    if (tok !== 'deliverableFile') {
      err(ctx, 'DEF_SCHEMA', field, `字段 ${field} 使用了不允许的占位符 {{${tok}}}（仅支持 {{candidate}}、{{deliverableFile}}；{{deliverable}} 仅 publish 引擎内部）`);
      return;
    }
  }
  const problem = relPathProblem(value, { allowPlaceholders: ['deliverableFile'], label: '产物路径' });
  if (problem) {
    err(ctx, 'DEF_SCHEMA', field, `字段 ${field}：${problem}`);
    return;
  }
  if (isForbiddenArtifact(value)) {
    err(ctx, 'DEF_SCHEMA', field, `字段 ${field}：产物路径不得指向引擎/禁止区 ${JSON.stringify(value)}（禁止 .workflow/、evidence/、00_intake/、deliverables/、40_verify/、board/、extraction/index.jsonl、ledger/{coverage,gaps,authority}.json）`);
  }
}

function validateContextArtifact(ctx, value, field) {
  if (typeof value !== 'string' || value.length === 0) {
    err(ctx, 'DEF_SCHEMA', field, `字段 ${field} 应为非空 run 相对路径字符串`);
    return;
  }
  if (value.includes('{{deliverable}}')) {
    err(ctx, 'DEF_SCHEMA', field, `字段 ${field} 不得使用 {{deliverable}}`);
    return;
  }
  if (value === '{{candidate}}') return;
  const problem = relPathProblem(value, { allowPlaceholders: ['deliverableFile'], label: 'contextArtifacts 路径' });
  if (problem) err(ctx, 'DEF_SCHEMA', field, `字段 ${field}：${problem}`);
}

function validateStage(ctx, raw, field, stageIndex) {
  const obj = vObject(ctx, raw, field, { required: true, label: '阶段对象' });
  if (!obj) return undefined;
  checkKeys(ctx, obj, field, STAGE_FIELDS, ['id', 'kind']);
  const out = {};
  const id = vString(ctx, obj.id, f(field, 'id'), {
    required: true,
    pattern: STAGE_ID_PATTERN,
    patternMessage: `字段 ${f(field, 'id')} 应为阶段 id（^[a-z][a-z0-9-]{1,31}$）`,
  });
  const kind = vEnum(ctx, obj.kind, f(field, 'kind'), STAGE_KINDS, { required: true, label: '阶段类型' });
  if (id !== undefined) out.id = id;
  if (kind !== undefined) out.kind = kind;
  if (obj.title !== undefined) out.title = vString(ctx, obj.title, f(field, 'title'), { max: 120 });
  if (obj.instructions !== undefined) out.instructions = validateInstructions(ctx, obj.instructions, f(field, 'instructions'));
  if (obj.produces !== undefined) out.produces = vEnum(ctx, obj.produces, f(field, 'produces'), ['plan'], { label: '产出标注' });

  const isApproval = kind === 'approval';
  const isPublish = kind === 'builtin-publish';
  const isIntake = kind === 'builtin-intake';

  // artifacts
  if (obj.artifacts !== undefined) {
    if (isApproval || isPublish || isIntake) {
      err(ctx, 'DEF_SCHEMA', f(field, 'artifacts'), `阶段 ${obj.id ?? stageIndex}（kind=${kind ?? '?'}）不得声明 artifacts${isPublish ? '（builtin-publish 由引擎执行发布与清理检查）' : ''}`);
    } else {
      const arr = vArray(ctx, obj.artifacts, f(field, 'artifacts'), { minItems: 0, label: '产物数组' });
      if (arr) {
        arr.forEach((a, i) => validateArtifact(ctx, a, fi(f(field, 'artifacts'), i), { kind }, stageIndex));
        out.artifacts = arr;
        if (kind === 'render' && !arr.includes('{{candidate}}')) {
          err(ctx, 'DEF_SCHEMA', f(field, 'artifacts'), `字段 ${f(field, 'artifacts')}：render 阶段的 artifacts 必须包含 {{candidate}}`);
        }
        if (kind === 'verify') {
          arr.forEach((a, i) => {
            if (a !== '40_verify/report.json') {
              err(ctx, 'DEF_SCHEMA', fi(f(field, 'artifacts'), i), `verify 阶段的 artifacts 只能为引擎生成的 40_verify/report.json（可省略），实际 ${JSON.stringify(a)}`);
            }
          });
        }
      }
    }
  } else if (kind === 'render') {
    err(ctx, 'DEF_SCHEMA', f(field, 'artifacts'), `render 阶段必须声明 artifacts 并包含 {{candidate}}`);
  }

  // checks
  if (obj.checks !== undefined) {
    if (isApproval || isPublish || isIntake) {
      err(ctx, 'DEF_SCHEMA', f(field, 'checks'), `阶段 ${obj.id ?? stageIndex}（kind=${kind ?? '?'}）不得声明 checks${isPublish ? '（builtin-publish 的 publish-integrity/cleanup-check 由引擎执行）' : ''}`);
    } else {
      out.checks = validateChecks(ctx, obj.checks, f(field, 'checks')) ?? [];
    }
  } else if (kind !== 'builtin-intake' && kind !== 'approval' && kind !== 'builtin-publish') {
    out.checks = [];
  }

  // operators
  if (obj.operators !== undefined) {
    if (kind !== 'work' && kind !== 'render') {
      err(ctx, 'DEF_SCHEMA', f(field, 'operators'), `阶段 ${obj.id ?? stageIndex}（kind=${kind ?? '?'}）不得声明 operators（仅 work/render 阶段可声明）`);
    } else {
      const arr = vArray(ctx, obj.operators, f(field, 'operators'), { minItems: 1, label: '算子数组' });
      if (arr) {
        arr.forEach((op, i) => {
          if (typeof op !== 'string' || !isOperator(op)) {
            err(ctx, 'DEF_UNKNOWN_OPERATOR', fi(f(field, 'operators'), i), `未知算子：${JSON.stringify(op)}（固定七算子：${OPERATOR_IDS.join(', ')}）`);
          }
        });
        out.operators = arr.filter((op) => typeof op === 'string' && isOperator(op));
      }
    }
  }

  // approval-only fields
  const approvalOnly = ['gate', 'confirms', 'policy', 'onReject', 'question', 'contextArtifacts'];
  for (const k of approvalOnly) {
    if (obj[k] !== undefined && !isApproval) {
      err(ctx, 'DEF_SCHEMA', f(field, k), `字段 ${f(field, k)} 仅允许用于 approval 阶段（当前 kind=${kind ?? '?'}）`);
    }
  }
  if (isApproval) {
    out.gate = vEnum(ctx, obj.gate, f(field, 'gate'), GATE_KINDS, { required: true, label: '审批门类型' });
    if (obj.confirms !== undefined) {
      const arr = vArray(ctx, obj.confirms, f(field, 'confirms'), { minItems: 1, label: '确认对象数组' });
      if (arr) {
        arr.forEach((c, i) => {
          if (typeof c !== 'string' || !CONFIRM_TARGETS.includes(c)) {
            err(ctx, 'DEF_SCHEMA', fi(f(field, 'confirms'), i), `字段 ${fi(f(field, 'confirms'), i)} 取值非法：${JSON.stringify(c)}（允许：${CONFIRM_TARGETS.join(' | ')}）`);
          }
        });
        const valid = arr.filter((c) => typeof c === 'string' && CONFIRM_TARGETS.includes(c));
        if (new Set(valid).size !== valid.length) err(ctx, 'DEF_SCHEMA', f(field, 'confirms'), `字段 ${f(field, 'confirms')} 含重复项`);
        out.confirms = valid;
      }
      if (out.gate && out.confirms && out.gate !== 'custom' && !out.confirms.includes(out.gate)) {
        err(ctx, 'DEF_SCHEMA', f(field, 'confirms'), `gate=${out.gate} 的 confirms 必须包含 ${out.gate}（可合并确认仅在 gate: custom 或额外确认对象时使用）`);
      }
    } else if (out.gate && out.gate !== 'custom') {
      out.confirms = [out.gate];
    } else if (out.gate === 'custom') {
      err(ctx, 'DEF_SCHEMA', f(field, 'confirms'), `gate: custom 的 approval 阶段必须声明 confirms（如 ["requirement","plan"]）`);
    }
    if (obj.policy !== undefined) {
      out.policy = vEnum(ctx, obj.policy, f(field, 'policy'), APPROVAL_POLICIES, { label: '审批策略' });
    } else {
      out.policy = 'human';
    }
    if (obj.onReject !== undefined) out.onReject = validateOnReject(ctx, obj.onReject, f(field, 'onReject'));
    else out.onReject = { action: 'stay' };
    if (obj.question !== undefined) out.question = vString(ctx, obj.question, f(field, 'question'), { min: 1, max: 1000 });
    if (obj.contextArtifacts !== undefined) {
      const arr = vArray(ctx, obj.contextArtifacts, f(field, 'contextArtifacts'), { minItems: 0, label: 'contextArtifacts 数组' });
      if (arr) {
        arr.forEach((a, i) => validateContextArtifact(ctx, a, fi(f(field, 'contextArtifacts'), i)));
        out.contextArtifacts = arr;
      }
    }
  }

  // generic stage policies
  if (obj.taskPolicy !== undefined) {
    if (kind !== 'work' && kind !== 'verify') {
      err(ctx, 'DEF_SCHEMA', f(field, 'taskPolicy'), `字段 ${f(field, 'taskPolicy')} 仅允许用于 work/verify 阶段`);
    } else {
      out.taskPolicy = validateTaskPolicy(ctx, obj.taskPolicy, f(field, 'taskPolicy'));
    }
  }
  if (obj.allowDynamicArtifacts !== undefined) {
    out.allowDynamicArtifacts = vBool(ctx, obj.allowDynamicArtifacts, f(field, 'allowDynamicArtifacts'));
  }
  if (obj.render !== undefined) {
    if (kind !== 'render') {
      err(ctx, 'DEF_SCHEMA', f(field, 'render'), `字段 ${f(field, 'render')} 仅允许用于 render 阶段（当前 kind=${kind ?? '?'}）`);
    } else {
      out.render = validateStageRender(ctx, obj.render, f(field, 'render'));
    }
  }
  copyExtras(obj, out);
  return out;
}

function validateOperatorsBlock(ctx, value, field, stageIds) {
  const obj = vObject(ctx, value, field, { required: true, label: 'operators 对象' });
  if (!obj) return undefined;
  checkKeys(ctx, obj, field, ['available', 'order', 'stagePlan'], ['available']);
  const out = {};
  const available = vArray(ctx, obj.available, f(field, 'available'), { required: true, minItems: 1, label: '可用算子数组' });
  let avail = [];
  if (available) {
    available.forEach((op, i) => {
      if (typeof op !== 'string' || !isOperator(op)) {
        err(ctx, 'DEF_UNKNOWN_OPERATOR', fi(f(field, 'available'), i), `未知算子：${JSON.stringify(op)}（固定七算子：${OPERATOR_IDS.join(', ')}）`);
      } else if (!avail.includes(op)) {
        avail.push(op);
      } else {
        err(ctx, 'DEF_SCHEMA', fi(f(field, 'available'), i), `字段 ${fi(f(field, 'available'), i)} 重复：${op}`);
      }
    });
    out.available = avail;
  }
  if (obj.order !== undefined) {
    const arr = vStringArray(ctx, obj.order, f(field, 'order'), { minItems: 1, unique: true, label: '算子展示顺序' });
    if (arr) {
      arr.forEach((op, i) => {
        if (!isOperator(op)) {
          err(ctx, 'DEF_UNKNOWN_OPERATOR', fi(f(field, 'order'), i), `未知算子：${JSON.stringify(op)}（固定七算子：${OPERATOR_IDS.join(', ')}）`);
        } else if (available && !avail.includes(op)) {
          err(ctx, 'DEF_SCHEMA', fi(f(field, 'order'), i), `order 中的算子 ${op} 必须属于 operators.available`);
        }
      });
      out.order = arr.filter((op) => isOperator(op) && avail.includes(op));
    }
  }
  if (obj.stagePlan !== undefined) {
    const plan = vObject(ctx, obj.stagePlan, f(field, 'stagePlan'), { required: true, label: 'stagePlan 对象' });
    if (plan) {
      const cleanPlan = {};
      for (const key of Object.keys(plan)) {
        if (key.startsWith('x-')) continue;
        const keyField = f(f(field, 'stagePlan'), key);
        if (stageIds && !stageIds.includes(key)) {
          err(ctx, 'DEF_SCHEMA', keyField, `stagePlan 引用了不存在的阶段 ${JSON.stringify(key)}（实际阶段：${stageIds.join(', ')}）`);
          continue;
        }
        const arr = vStringArray(ctx, plan[key], keyField, { required: true, minItems: 1, unique: true, label: '阶段算子数组' });
        if (!arr) continue;
        arr.forEach((op, i) => {
          if (!isOperator(op)) {
            err(ctx, 'DEF_UNKNOWN_OPERATOR', fi(keyField, i), `未知算子：${JSON.stringify(op)}（固定七算子：${OPERATOR_IDS.join(', ')}）`);
          } else if (available && !avail.includes(op)) {
            err(ctx, 'DEF_SCHEMA', fi(keyField, i), `stagePlan 中的算子 ${op} 必须是 operators.available 的子集`);
          }
        });
        cleanPlan[key] = arr.filter((op) => isOperator(op) && avail.includes(op));
      }
      out.stagePlan = cleanPlan;
    }
  }
  copyExtras(obj, out);
  return out;
}

function validateUnits(ctx, value, field) {
  const arr = vArray(ctx, value, field, { required: true, label: 'units 数组' });
  if (!arr) return undefined;
  const out = [];
  const prefixes = new Map();
  const types = new Map();
  arr.forEach((item, i) => {
    const itemField = fi(field, i);
    const obj = vObject(ctx, item, itemField, { required: true, label: '单元声明对象' });
    if (!obj) return;
    checkKeys(ctx, obj, itemField, ['type', 'idPrefix', 'key', 'enumerator', 'required', 'sourceFilter', 'placementCheck', 'patterns'], ['type', 'idPrefix', 'key', 'enumerator']);
    const type = vEnum(ctx, obj.type, f(itemField, 'type'), UNIT_TYPES, { required: true, label: '单元类型' });
    const key = vEnum(ctx, obj.key, f(itemField, 'key'), UNIT_TYPES, { required: true, label: '自然键类型' });
    let enumerator;
    if (obj.enumerator === undefined) {
      err(ctx, 'DEF_UNKNOWN_UNIT', f(itemField, 'enumerator'), `缺少必填字段 ${f(itemField, 'enumerator')}（内置枚举器闭集：${ENUMERATORS.join(', ')}）`);
    } else if (typeof obj.enumerator !== 'string' || !ENUMERATORS.includes(obj.enumerator)) {
      err(ctx, 'DEF_UNKNOWN_UNIT', f(itemField, 'enumerator'), `未知单元枚举器：${JSON.stringify(obj.enumerator)}（闭集：${ENUMERATORS.join(', ')}）`);
    } else {
      enumerator = obj.enumerator;
    }
    // §3.3.3 says "2–4 位大写字母" but §8.4 defines the question unit as `Q-`;
    // accept 1–4 uppercase letters so the spec's own review-guide unit (Q) is valid.
    const idPrefix = vString(ctx, obj.idPrefix, f(itemField, 'idPrefix'), {
      required: true,
      pattern: /^[A-Z]{1,4}$/,
      patternMessage: `字段 ${f(itemField, 'idPrefix')} 应为 1–4 位大写字母（如 SRC、SL、IMG、Q；§8.4 question 单元使用 Q-）`,
    });
    if (type !== undefined && key !== undefined && type !== key) {
      err(ctx, 'DEF_SCHEMA', f(itemField, 'key'), `key 必须与 type 一致（type=${type}，key=${key}）`);
    }
    if (enumerator !== undefined && type !== undefined && ENUMERATOR_UNIT[enumerator] !== type) {
      err(ctx, 'DEF_SCHEMA', f(itemField, 'enumerator'), `枚举器 ${enumerator} 只能产生 ${ENUMERATOR_UNIT[enumerator]} 单元，与 type=${type} 不匹配`);
    }
    if (obj.required !== undefined) {
      vBool(ctx, obj.required, f(itemField, 'required'));
    }
    if (obj.placementCheck !== undefined) vBool(ctx, obj.placementCheck, f(itemField, 'placementCheck'));
    let sourceFilter;
    if (obj.sourceFilter !== undefined) {
      sourceFilter = validateSourceFilterLocal(ctx, obj.sourceFilter, f(itemField, 'sourceFilter'));
    }
    let patterns;
    if (enumerator === 'question-patterns') {
      const p = vStringArray(ctx, obj.patterns, f(itemField, 'patterns'), { required: true, minItems: 1, label: '问题起始行正则数组' });
      if (p) {
        p.forEach((pat, j) => {
          try {
            // eslint-disable-next-line no-new
            new RegExp(pat);
          } catch (e) {
            err(ctx, 'DEF_SCHEMA', fi(f(itemField, 'patterns'), j), `字段 ${fi(f(itemField, 'patterns'), j)} 不是合法正则：${e.message}`);
          }
        });
        patterns = p;
      }
    } else if (obj.patterns !== undefined) {
      err(ctx, 'DEF_SCHEMA', f(itemField, 'patterns'), `patterns 仅允许用于 enumerator: question-patterns（当前 ${enumerator ?? '?'}）`);
    }
    if (idPrefix !== undefined) {
      if (prefixes.has(idPrefix)) err(ctx, 'DEF_SCHEMA', f(itemField, 'idPrefix'), `idPrefix 重复：${idPrefix}（已用于 units[${prefixes.get(idPrefix)}]）`);
      else prefixes.set(idPrefix, i);
    }
    if (type !== undefined) {
      if (types.has(type)) err(ctx, 'DEF_SCHEMA', f(itemField, 'type'), `单元类型重复：${type}（已用于 units[${types.get(type)}]）`);
      else types.set(type, i);
    }
    if (type !== undefined && key !== undefined && enumerator !== undefined) {
      const unit = { type, idPrefix, key, enumerator, required: obj.required === true };
      if (sourceFilter !== undefined) unit.sourceFilter = sourceFilter;
      if (patterns !== undefined) unit.patterns = patterns;
      if (obj.placementCheck !== undefined) unit.placementCheck = obj.placementCheck;
      copyExtras(obj, unit);
      out.push(unit);
    }
  });
  return out;
}

function validateSourceFilterLocal(ctx, value, field) {
  const obj = vObject(ctx, value, field, { required: true, label: 'sourceFilter 对象' });
  if (!obj) return undefined;
  checkKeys(ctx, obj, field, ['extensions'], ['extensions']);
  const arr = vStringArray(ctx, obj.extensions, f(field, 'extensions'), {
    required: true,
    minItems: 1,
    unique: true,
    pattern: /^[a-z0-9]+$/,
    patternMessage: `字段 ${f(field, 'extensions')} 每项应为不带点的小写扩展名（如 pptx）`,
    label: '扩展名数组',
  });
  return arr ? { extensions: arr } : undefined;
}

function validateLedger(ctx, value, field) {
  const obj = vObject(ctx, value, field, { required: true, label: 'ledger 对象' });
  if (!obj) return undefined;
  checkKeys(ctx, obj, field, ['coverage'], ['coverage']);
  const cov = vObject(ctx, obj.coverage, f(field, 'coverage'), { required: true, label: 'coverage 对象' });
  if (!cov) return undefined;
  checkKeys(ctx, cov, f(field, 'coverage'), ['allowGaps', 'allowExcluded', 'exclusionReasons', 'failOnUncertain'], ['allowGaps', 'allowExcluded', 'exclusionReasons']);
  vBool(ctx, cov.allowGaps, f(f(field, 'coverage'), 'allowGaps'), { required: true });
  vBool(ctx, cov.allowExcluded, f(f(field, 'coverage'), 'allowExcluded'), { required: true });
  const reasons = vStringArray(ctx, cov.exclusionReasons, f(f(field, 'coverage'), 'exclusionReasons'), {
    required: true,
    minItems: 0,
    unique: true,
    label: '排除理由白名单',
  });
  if (reasons) {
    reasons.forEach((r, i) => {
      if (!EXCLUSION_REASONS.includes(r)) {
        err(ctx, 'DEF_SCHEMA', fi(f(f(field, 'coverage'), 'exclusionReasons'), i), `排除理由非法：${JSON.stringify(r)}（允许：${EXCLUSION_REASONS.join(', ')}）`);
      }
    });
  }
  if (cov.failOnUncertain !== undefined) vBool(ctx, cov.failOnUncertain, f(f(field, 'coverage'), 'failOnUncertain'));
  return {
    coverage: {
      allowGaps: cov.allowGaps === true,
      allowExcluded: cov.allowExcluded === true,
      exclusionReasons: reasons ?? [],
      ...(cov.failOnUncertain !== undefined ? { failOnUncertain: cov.failOnUncertain } : {}),
    },
  };
}

function validateVerification(ctx, value, field) {
  const obj = vObject(ctx, value, field, { required: true, label: 'verification 对象' });
  if (!obj) return undefined;
  checkKeys(ctx, obj, field, ['criticalDomains', 'tasks', 'rubric'], ['tasks']);
  const out = {};
  let domains;
  if (obj.criticalDomains === undefined) {
    // §3.3.5: criticalDomains defaults to the six standard domains.
    domains = [...DEFAULT_CRITICAL_DOMAINS];
    out.criticalDomains = domains;
  } else {
    domains = vStringArray(ctx, obj.criticalDomains, f(field, 'criticalDomains'), {
      required: true,
      minItems: 1,
      unique: true,
      pattern: /^[a-z][a-z0-9-]{0,47}$/,
      patternMessage: `字段 ${f(field, 'criticalDomains')} 每项应为领域 slug`,
      label: '关键领域数组',
    });
    if (domains) {
      domains.forEach((d, i) => {
        if (d === 'rubric') err(ctx, 'DEF_SCHEMA', fi(f(field, 'criticalDomains'), i), `criticalDomains 不应包含 "rubric"（rubric 域由任务 covers 单独声明）`);
      });
      out.criticalDomains = domains;
    }
  }
  if (obj.rubric !== undefined) out.rubric = vString(ctx, obj.rubric, f(field, 'rubric'), { min: 1, max: 48 });
  const tasks = vArray(ctx, obj.tasks, f(field, 'tasks'), { required: true, minItems: 1, label: '验证任务数组' });
  if (tasks) {
    const ids = new Set();
    const outTasks = [];
    tasks.forEach((t, i) => {
      const itemField = fi(f(field, 'tasks'), i);
      const to = vObject(ctx, t, itemField, { required: true, label: '验证任务对象' });
      if (!to) return;
      checkKeys(ctx, to, itemField, ['id', 'title', 'role', 'covers', 'instructions'], ['id', 'title', 'role', 'covers', 'instructions']);
      const id = vString(ctx, to.id, f(itemField, 'id'), { required: true, pattern: /^[a-z][a-z0-9-]{1,47}$/, patternMessage: `字段 ${f(itemField, 'id')} 应为小写 slug（如 critical-audit）` });
      const title = vString(ctx, to.title, f(itemField, 'title'), { required: true, min: 1, max: 120 });
      const role = vEnum(ctx, to.role, f(itemField, 'role'), VERIFY_ROLES, { required: true, label: '验证角色' });
      const covers = vStringArray(ctx, to.covers, f(itemField, 'covers'), { required: true, minItems: 1, unique: true, label: '覆盖领域数组' });
      const instructions = vString(ctx, to.instructions, f(itemField, 'instructions'), { required: true, min: 1, max: 20000 });
      if (id !== undefined) {
        if (ids.has(id)) err(ctx, 'DEF_SCHEMA', f(itemField, 'id'), `验证任务 id 重复：${id}`);
        ids.add(id);
      }
      const domainSet = new Set([...(domains ?? []), 'rubric']);
      if (covers) {
        covers.forEach((c, j) => {
          if (!domainSet.has(c)) {
            err(ctx, 'DEF_SCHEMA', fi(f(itemField, 'covers'), j), `covers 领域 ${JSON.stringify(c)} 必须 ⊆ criticalDomains ∪ {rubric}（允许：${[...domainSet].join(', ')}）`);
          }
        });
      }
      if (id !== undefined && title !== undefined && role !== undefined && covers !== undefined && instructions !== undefined) {
        outTasks.push({ id, title, role, covers, instructions });
      }
    });
    out.tasks = outTasks;
    // every critical domain covered; rubric domain covered
    if (domains) {
      for (const d of domains) {
        if (!outTasks.some((t) => t.covers.includes(d))) {
          err(ctx, 'DEF_SCHEMA', f(field, 'tasks'), `关键领域 ${d} 未被任何验证任务覆盖（每个领域至少被一个任务覆盖）`);
        }
      }
      if (!outTasks.some((t) => t.covers.includes('rubric'))) {
        err(ctx, 'DEF_SCHEMA', f(field, 'tasks'), `rubric 域未被任何验证任务覆盖（需要 covers: [..., "rubric"] 的评审任务）`);
      }
    }
  }
  return out;
}

function validateRenderConfig(ctx, value, field) {
  const obj = vObject(ctx, value, field, { required: true, label: 'render 配置对象' });
  if (!obj) return undefined;
  checkKeys(ctx, obj, field, ['md', 'html', 'docx', 'pptx', 'pdf', 'latex', 'adapters'], []);
  const out = {};
  for (const key of ['md', 'html']) {
    if (obj[key] === undefined) continue;
    const v = obj[key];
    if (typeof v === 'string') {
      const name = vString(ctx, v, f(field, key), { min: 1, max: 64, pattern: /^[A-Za-z0-9][A-Za-z0-9._-]*$/, patternMessage: `字段 ${f(field, key)} 应为模板名` });
      if (name !== undefined) out[key] = { name };
    } else if (isPlainObject(v)) {
      const vf = f(field, key);
      checkKeys(ctx, v, vf, ['name'], ['name']);
      const name = vString(ctx, v.name, f(vf, 'name'), { required: true, min: 1, max: 64, pattern: /^[A-Za-z0-9][A-Za-z0-9._-]*$/, patternMessage: `字段 ${f(vf, 'name')} 应为模板名` });
      if (name !== undefined) out[key] = { name };
    } else {
      err(ctx, 'DEF_SCHEMA', f(field, key), `字段 ${f(field, key)} 应为模板名或 {name} 对象`);
    }
  }
  for (const key of ['docx', 'pptx']) {
    if (obj[key] === undefined) continue;
    const vf = f(field, key);
    const v = vObject(ctx, obj[key], vf, { required: true, label: `${key} 渲染配置` });
    if (!v) continue;
    checkKeys(ctx, v, vf, ['skill'], []);
    if (v.skill !== undefined) {
      vEnum(ctx, v.skill, f(vf, 'skill'), key === 'docx' ? ['office', 'docx'] : ['office', 'pptx'], { label: '渲染技能' });
    }
    out[key] = pickKnown(v, ['skill']);
  }
  if (obj.pdf !== undefined) {
    out.pdf = vEnum(ctx, obj.pdf, f(field, 'pdf'), ['office', 'latex'], { label: 'pdf 渲染后端' });
  }
  if (obj.latex !== undefined) {
    const lf = f(field, 'latex');
    const l = vObject(ctx, obj.latex, lf, { required: true, label: 'LaTeX 配置' });
    if (l) {
      checkKeys(ctx, l, lf, ['engine', 'passes'], []);
      const outL = {};
      if (l.engine !== undefined) outL.engine = vEnum(ctx, l.engine, f(lf, 'engine'), ['xelatex'], { required: true, label: 'LaTeX 引擎' });
      if (l.passes !== undefined) outL.passes = vInt(ctx, l.passes, f(lf, 'passes'), { min: 1, max: 5 });
      out.latex = outL;
    }
  }
  if (obj.adapters !== undefined) {
    const a = validateStageRender(ctx, { adapters: obj.adapters }, f(field, 'adapters'));
    if (a) out.adapters = a.adapters;
  }
  return out;
}

function validateTemplates(ctx, value, field) {
  const obj = vObject(ctx, value, field, { required: true, label: 'templates 对象' });
  if (!obj) return undefined;
  checkKeys(ctx, obj, field, ['default'], ['default']);
  const d = vString(ctx, obj.default, f(field, 'default'), { required: true, min: 1, max: 64, pattern: /^[A-Za-z0-9][A-Za-z0-9._-]*$/, patternMessage: `字段 ${f(field, 'default')} 应为模板名` });
  return d === undefined ? {} : { default: d };
}

// ---- stage sequence / gate legality (§3.3.2) ----

function validateSequence(ctx, stages, { builtin, verification, stageCount }) {
  const n = stages.length;
  const fields = (i, k) => f(fi('stages', i), k);
  if (n === 0) {
    err(ctx, 'DEF_INVALID_SEQUENCE', 'stages', 'stages 不能为空（第 0 个阶段必须为 id: intake, kind: builtin-intake）');
    return;
  }
  // 1. intake fixed at 0
  if (stages[0].id !== 'intake' || stages[0].kind !== 'builtin-intake') {
    err(ctx, 'DEF_INVALID_SEQUENCE', fields(0, 'kind'), `第 0 个阶段必须为 id: intake 且 kind: builtin-intake（实际 id=${stages[0].id ?? '?'}, kind=${stages[0].kind ?? '?'}）`);
  }
  // 2. unique ids
  const seen = new Map();
  stages.forEach((s, i) => {
    if (s.id === undefined) return;
    if (seen.has(s.id)) err(ctx, 'DEF_INVALID_SEQUENCE', fields(i, 'id'), `阶段 id 重复：${s.id}（已出现在 stages[${seen.get(s.id)}]）`);
    else seen.set(s.id, i);
  });
  const idx = new Map(stages.map((s, i) => [s.id, i]));

  const byKind = (kind) => stages.map((s, i) => ({ s, i })).filter((x) => x.s.kind === kind);
  const approvals = byKind('approval');
  const renders = byKind('render');
  const verifies = byKind('verify');
  const publishes = byKind('builtin-publish');
  const workStages = byKind('work');
  const firstWork = workStages.length ? workStages[0].i : Infinity;

  const reqGates = approvals.filter((x) => x.s.gate === 'requirement');
  const planGates = approvals.filter((x) => x.s.gate === 'plan');
  const finalGates = approvals.filter((x) => x.s.gate === 'final');

  // 3. cardinalities
  if (reqGates.length > 1) err(ctx, 'DEF_INVALID_SEQUENCE', 'stages', `gate: requirement 至多 1 个（实际 ${reqGates.length} 个）`);
  if (planGates.length > 1) err(ctx, 'DEF_INVALID_SEQUENCE', 'stages', `gate: plan 至多 1 个（实际 ${planGates.length} 个）`);
  if (finalGates.length > 1) err(ctx, 'DEF_INVALID_SEQUENCE', 'stages', `gate: final 至多 1 个（实际 ${finalGates.length} 个）`);
  if (verifies.length > 1) err(ctx, 'DEF_INVALID_SEQUENCE', 'stages', `kind: verify 至多 1 个（实际 ${verifies.length} 个）`);
  if (renders.length > 1) err(ctx, 'DEF_INVALID_SEQUENCE', 'stages', `kind: render 至多 1 个（实际 ${renders.length} 个；final 门之前必须恰有一个 render）`);
  if (publishes.length > 1) err(ctx, 'DEF_INVALID_SEQUENCE', 'stages', `kind: builtin-publish 至多 1 个（实际 ${publishes.length} 个）`);

  // requirement gate before any work/render/verify
  if (reqGates.length === 1) {
    const g = reqGates[0];
    const firstContent = Math.min(firstWork, renders[0]?.i ?? Infinity, verifies[0]?.i ?? Infinity);
    if (firstContent !== Infinity && g.i > firstContent) {
      err(ctx, 'DEF_INVALID_SEQUENCE', fields(g.i, 'gate'), `gate: requirement 必须位于任何 work/render/verify 阶段之前（当前在 stages[${g.i}]）`);
    }
    if (g.s.onReject && g.s.onReject.action === 'reopen') {
      err(ctx, 'DEF_INVALID_SEQUENCE', fields(g.i, 'onReject'), `gate: requirement 的 onReject 必须为 {action: stay}（不得 reopen）`);
    }
    if (g.s.policy === 'auto' || g.s.policy === 'none') {
      // policy auto/none allowed for custom workflows; built-in human is checked below
    }
  }

  // plan gate: before it must be a work stage producing plan; before render/verify
  const planProducers = workStages.filter((x) => x.s.produces === 'plan');
  if (planGates.length === 1) {
    const g = planGates[0];
    if (!workStages.some((x) => x.i < g.i)) {
      err(ctx, 'DEF_INVALID_SEQUENCE', fields(g.i, 'gate'), `gate: plan 之前必须存在产出计划的 work 阶段（当前 stages[${g.i}] 之前没有 work 阶段）`);
    } else if (planProducers.length === 0) {
      warn(ctx, 'DEF_PLAN_PRODUCER_MISSING', fields(g.i, 'gate'), `gate: plan 之前没有用 produces: "plan" 标注的计划产出阶段（lint 警告；建议给计划阶段加 produces: plan）`);
    } else if (!planProducers.some((x) => x.i < g.i)) {
      err(ctx, 'DEF_INVALID_SEQUENCE', fields(g.i, 'gate'), `gate: plan 之前必须存在 produces: "plan" 的 work 阶段`);
    }
    for (const r of renders) if (r.i < g.i) err(ctx, 'DEF_INVALID_SEQUENCE', fields(r.i, 'kind'), `render 阶段必须在 gate: plan 之后（当前 render 在 stages[${r.i}]，plan 门在 stages[${g.i}]）`);
    for (const v of verifies) if (v.i < g.i) err(ctx, 'DEF_INVALID_SEQUENCE', fields(v.i, 'kind'), `verify 阶段必须在 gate: plan 之后（当前 verify 在 stages[${v.i}]，plan 门在 stages[${g.i}]）`);
  }

  // render before verify, after plan gate
  for (const r of renders) {
    for (const v of verifies) {
      if (r.i > v.i) err(ctx, 'DEF_INVALID_SEQUENCE', fields(v.i, 'kind'), `render 阶段必须在 verify 之前（当前 render 在 stages[${r.i}]、verify 在 stages[${v.i}]，顺序错位）`);
    }
  }

  // final gate: last approval, requires exactly one render + one verify before it, render -> verify -> final
  if (finalGates.length === 1) {
    const g = finalGates[0];
    if (approvals.some((a) => a.i > g.i)) {
      err(ctx, 'DEF_INVALID_SEQUENCE', fields(g.i, 'gate'), `gate: final 必须是最后一个 approval 阶段（其后还有 approval：stages[${approvals.filter((a) => a.i > g.i).map((a) => a.i).join(',')}]）`);
    }
    if (renders.length !== 1) err(ctx, 'DEF_INVALID_SEQUENCE', fields(g.i, 'gate'), `gate: final 之前必须恰有一个 render 阶段（实际 ${renders.length} 个）`);
    if (verifies.length !== 1) err(ctx, 'DEF_INVALID_SEQUENCE', fields(g.i, 'gate'), `gate: final 之前必须恰有一个 verify 阶段（实际 ${verifies.length} 个）`);
    if (renders.length === 1 && verifies.length === 1) {
      if (renders[0].i < g.i && verifies[0].i < g.i && !(renders[0].i < verifies[0].i)) {
        err(ctx, 'DEF_INVALID_SEQUENCE', fields(g.i, 'gate'), `gate: final 之前必须按 render → verify 顺序（当前 render stages[${renders[0].i}]、verify stages[${verifies[0].i}]）`);
      }
    }
    for (const v of verifies) if (v.i > g.i) err(ctx, 'DEF_INVALID_SEQUENCE', fields(v.i, 'kind'), `verify 阶段必须位于 gate: final 之前（当前 verify stages[${v.i}]、final 门 stages[${g.i}]）`);
    for (const r of renders) if (r.i > g.i) err(ctx, 'DEF_INVALID_SEQUENCE', fields(r.i, 'kind'), `render 阶段必须位于 gate: final 之前（当前 render stages[${r.i}]、final 门 stages[${g.i}]）`);
    for (let i = g.i + 1; i < n; i += 1) {
      if (stages[i].kind !== 'builtin-publish') {
        err(ctx, 'DEF_INVALID_SEQUENCE', fields(i, 'kind'), `gate: final 之后除 builtin-publish 外不允许任何阶段（stages[${i}] kind=${stages[i].kind ?? '?'}）`);
      }
    }
  }

  // verify stage requires verification.tasks
  if (verifies.length >= 1) {
    for (const v of verifies) {
      if (!verification || !Array.isArray(verification.tasks) || verification.tasks.length === 0) {
        err(ctx, 'DEF_INVALID_SEQUENCE', fields(v.i, 'kind'), `verify 阶段要求 workflow.verification.tasks 非空（自定义 verify 阶段缺 tasks）`);
      }
    }
  }

  // publish: last, only after final gate or waived/no-approval flow
  if (publishes.length === 1) {
    const p = publishes[0];
    if (p.i !== n - 1) {
      err(ctx, 'DEF_INVALID_SEQUENCE', fields(p.i, 'kind'), `builtin-publish 必须是最后阶段（当前在 stages[${p.i}]，共 ${n} 个阶段）`);
    }
    for (const key of ['artifacts', 'checks', 'operators']) {
      if (p.s[key] !== undefined) {
        err(ctx, 'DEF_INVALID_SEQUENCE', fields(p.i, key), `builtin-publish 阶段不得声明 ${key}（由引擎执行发布与清理检查）`);
      }
    }
    if (finalGates.length === 0 && renders.length === 0) {
      // No final gate: an unapproved/auto or merged-confirmation custom flow still
      // needs render -> publish (§3.3.2 rule 4/8). A merged confirmation
      // (confirms: ['requirement','plan'], gate: custom) is allowed to publish
      // without a final gate (TEST-GATE-02).
      err(ctx, 'DEF_INVALID_SEQUENCE', fields(p.i, 'kind'), `无 final 审批的自定义流程仍需 render → publish（当前 publish 前没有 render 阶段）`);
    }
  } else if (builtin) {
    err(ctx, 'DEF_INVALID_SEQUENCE', 'stages', `内置流程必须包含 builtin-publish 阶段（且为最后阶段）`);
  } else if (renders.length > 0 || verifies.length > 0) {
    err(ctx, 'DEF_INVALID_SEQUENCE', 'stages', `含 render/verify 的流程必须以 builtin-publish 为最后阶段（缺失 builtin-publish；不得以 approval 收尾）`);
  }

  // onReject.reopen targets: must be an earlier stage; gate-specific rules
  approvals.forEach(({ s, i }) => {
    if (!s.onReject || s.onReject.action !== 'reopen') return;
    const target = s.onReject.stage;
    const tField = fields(i, 'onReject.stage');
    if (target === undefined) {
      err(ctx, 'DEF_INVALID_SEQUENCE', tField, `onReject.action=reopen 缺少 stage`);
      return;
    }
    const j = idx.get(target);
    if (j === undefined) {
      err(ctx, 'DEF_INVALID_SEQUENCE', tField, `onReject.reopen 目标阶段不存在：${JSON.stringify(target)}`);
      return;
    }
    if (j >= i) {
      err(ctx, 'DEF_INVALID_SEQUENCE', tField, `onReject.reopen 目标必须是更早阶段：${target}（stages[${j}]）不得晚于或等于当前审批阶段 stages[${i}]`);
      return;
    }
    if (s.gate === 'final') {
      const r = renders[0];
      if (r && j >= r.i) {
        err(ctx, 'DEF_INVALID_SEQUENCE', tField, `gate: final 的 reopen 目标必须早于 render（当前目标 ${target} stages[${j}]，render stages[${r.i}]）`);
      }
    }
    if (s.gate === 'plan') {
      const isWork = stages[j].kind === 'work';
      const producersBefore = planProducers.filter((x) => x.i < i);
      if (!isWork) {
        err(ctx, 'DEF_INVALID_SEQUENCE', tField, `gate: plan 的 reopen 目标必须是产出计划的 work 阶段（当前 ${target} 为 ${stages[j].kind}）`);
      } else if (producersBefore.length > 0 && !producersBefore.some((x) => x.i === j)) {
        err(ctx, 'DEF_INVALID_SEQUENCE', tField, `gate: plan 的 reopen 目标必须位于产生计划的阶段（${producersBefore.map((x) => x.s.id).join(', ')}）`);
      }
    }
  });

  // built-in completeness and approval floor
  if (builtin) {
    if (reqGates.length !== 1) err(ctx, 'DEF_INVALID_SEQUENCE', 'stages', `内置流程必须含 gate: requirement 阶段（实际 ${reqGates.length} 个）`);
    if (planGates.length !== 1) err(ctx, 'DEF_INVALID_SEQUENCE', 'stages', `内置流程必须含 gate: plan 阶段（实际 ${planGates.length} 个）`);
    if (finalGates.length !== 1) err(ctx, 'DEF_INVALID_SEQUENCE', 'stages', `内置流程必须含 gate: final 阶段（实际 ${finalGates.length} 个）`);
    if (renders.length !== 1) err(ctx, 'DEF_INVALID_SEQUENCE', 'stages', `内置流程必须含且仅含 1 个 render 阶段（实际 ${renders.length} 个）`);
    if (verifies.length !== 1) err(ctx, 'DEF_INVALID_SEQUENCE', 'stages', `内置流程必须含且仅含 1 个 verify 阶段（实际 ${verifies.length} 个）`);
    if (publishes.length !== 1) err(ctx, 'DEF_INVALID_SEQUENCE', 'stages', `内置流程必须含且仅含 1 个 builtin-publish 阶段（实际 ${publishes.length} 个）`);
    for (const { s, i } of approvals) {
      if (s.policy !== 'human') {
        err(ctx, 'DEF_INVALID_SEQUENCE', fields(i, 'policy'), `内置流程审批必须为 policy: human（stages[${i}] 为 ${s.policy}；免审批仅限新 id 的自定义流程）`);
      }
      if (s.gate === 'requirement' || s.gate === 'plan' || s.gate === 'final') {
        if (!Array.isArray(s.confirms) || s.confirms.length !== 1 || s.confirms[0] !== s.gate) {
          err(ctx, 'DEF_INVALID_SEQUENCE', fields(i, 'confirms'), `内置流程的 confirms 不得合并：gate=${s.gate} 必须 confirms: [${s.gate}]`);
        }
      }
    }
  }
}

/**
 * Validate a workflow definition.
 * @param {any} raw parsed YAML/JSON value
 * @param {{file?:string, scope?:string, workspace?:string, builtin?:boolean, diagnostics?:any[]}} [ctxIn]
 * @returns {{ok:boolean, value?:object, diagnostics:object[]}}
 */
export function validateWorkflow(raw, ctxIn = {}) {
  const diagnostics = ctxIn.diagnostics ?? [];
  const ctx = { ...makeCtx(ctxIn), workspace: ctxIn.workspace, diagnostics };
  const before = diagnostics.length;
  if (!isPlainObject(raw)) {
    err(ctx, 'DEF_SCHEMA', '$', 'workflow 定义顶层必须是对象');
    return { ok: false, value: undefined, diagnostics };
  }
  // schemaVersion / kind first so the diagnostics are explicit
  if (raw.schemaVersion === undefined) err(ctx, 'DEF_SCHEMA', 'schemaVersion', `缺少必填字段 schemaVersion（必须为 ${SCHEMA_VERSION}）`);
  else if (raw.schemaVersion !== SCHEMA_VERSION) err(ctx, 'DEF_SCHEMA', 'schemaVersion', `schemaVersion 必须为整数 ${SCHEMA_VERSION}，实际 ${JSON.stringify(raw.schemaVersion)}`);
  if (raw.kind === undefined) err(ctx, 'DEF_SCHEMA', 'kind', `缺少必填字段 kind（必须为 ${KINDS.workflow}）`);
  else if (raw.kind !== KINDS.workflow) err(ctx, 'DEF_SCHEMA', 'kind', `kind 必须为 ${KINDS.workflow}，实际 ${JSON.stringify(raw.kind)}`);

  checkKeys(ctx, raw, '', WORKFLOW_FIELDS, ['schemaVersion', 'kind', 'id', 'version', 'defaultPreset', 'operators', 'units', 'ledger', 'stages']);
  const out = pickKnown(raw, WORKFLOW_FIELDS);

  const id = vString(ctx, raw.id, 'id', { required: true, pattern: ID_PATTERN, patternMessage: 'id 必须匹配 ^[a-z][a-z0-9-]{1,47}$' });
  const version = vString(ctx, raw.version, 'version', { required: true, pattern: SEMVER_PATTERN, patternMessage: 'version 必须为 semver（如 0.2.0）' });
  if (id !== undefined) out.id = id;
  if (version !== undefined) out.version = version;
  if (raw.title !== undefined) out.title = vString(ctx, raw.title, 'title', { min: 1, max: 120 });
  if (raw.description !== undefined) out.description = vString(ctx, raw.description, 'description', { min: 1, max: 2000 });
  if (raw.defaultPreset !== undefined) {
    out.defaultPreset = vString(ctx, raw.defaultPreset, 'defaultPreset', { required: true, pattern: ID_PATTERN, patternMessage: 'defaultPreset 必须为预设 id' });
  }
  if (raw.rubric !== undefined) out.rubric = vString(ctx, raw.rubric, 'rubric', { min: 1, max: 48 });
  if (raw.commands !== undefined) {
    const cmds = vStringArray(ctx, raw.commands, 'commands', {
      minItems: 1,
      unique: true,
      pattern: COMMAND_PATTERN,
      patternMessage: '命令名必须匹配 ^[a-z][a-z0-9_-]*$（不能是中文；中文名是预设 title）',
      label: '命令名数组',
    });
    if (cmds) out.commands = cmds;
  }
  if (raw.allowedModes !== undefined) {
    const modes = vStringArray(ctx, raw.allowedModes, 'allowedModes', { minItems: 1, unique: true, label: '允许模式数组' });
    if (modes) {
      modes.forEach((m, i) => {
        if (!MODES.includes(m)) err(ctx, 'DEF_SCHEMA', fi('allowedModes', i), `allowedModes 取值非法：${JSON.stringify(m)}（允许：${MODES.join(' | ')}）`);
      });
      out.allowedModes = modes.filter((m) => MODES.includes(m));
    }
  }
  if (out.allowedModes === undefined) out.allowedModes = [...MODES];

  // stages first (operators.stagePlan and stage operators depend on stage ids)
  let stages;
  if (raw.stages !== undefined) {
    const arr = vArray(ctx, raw.stages, 'stages', { required: true, minItems: 1, label: '阶段数组' });
    if (arr) {
      stages = [];
      arr.forEach((s, i) => {
        const st = validateStage(ctx, s, fi('stages', i), i);
        if (st !== undefined) stages.push(st);
      });
      out.stages = stages;
    }
  } else {
    err(ctx, 'DEF_SCHEMA', 'stages', '缺少必填字段 stages');
  }
  const stageIds = stages ? stages.map((s) => s.id).filter((x) => x !== undefined) : [];

  // operators
  let ops;
  if (raw.operators !== undefined) {
    ops = validateOperatorsBlock(ctx, raw.operators, 'operators', stageIds);
    if (ops) out.operators = ops;
  }
  if (ops) {
    const avail = ops.available ?? [];
    (stages ?? []).forEach((s, i) => {
      if (!Array.isArray(s.operators)) return;
      s.operators.forEach((op, j) => {
        if (!avail.includes(op)) {
          err(ctx, 'DEF_SCHEMA', fi(f('stages[' + i + ']', 'operators'), j), `阶段算子 ${op} 必须 ⊆ workflow.operators.available（${avail.join(', ')}）`);
        }
      });
    });
  }

  // units
  if (raw.units !== undefined) {
    const units = validateUnits(ctx, raw.units, 'units');
    if (units !== undefined) out.units = units;
  }
  // ledger
  if (raw.ledger !== undefined) {
    const ledger = validateLedger(ctx, raw.ledger, 'ledger');
    if (ledger !== undefined) out.ledger = ledger;
  }
  if (raw.authority !== undefined) {
    const a = validateAuthority(ctx, raw.authority, 'authority');
    if (a !== undefined) out.authority = a;
  }
  // verification / verify alias
  if (raw.verification !== undefined && raw.verify !== undefined) {
    err(ctx, 'DEF_SCHEMA', 'verify', '不能同时声明 verification 与 verify（只写 verification）');
  }
  const verificationRaw = raw.verification !== undefined ? raw.verification : raw.verify;
  if (verificationRaw !== undefined) {
    const vf = raw.verification !== undefined ? 'verification' : 'verify';
    const v = validateVerification(ctx, verificationRaw, vf);
    if (v !== undefined) {
      out.verification = v;
      delete out.verify;
      if (vf === 'verify') {
        // normalize alias so downstream only sees `verification`
        delete out.verify;
      }
    }
  }
  if (raw.budget !== undefined) {
    const b = validateBudget(ctx, raw.budget, 'budget');
    if (b !== undefined) out.budget = b;
  }
  if (raw.concurrency !== undefined) {
    const c = validateConcurrency(ctx, raw.concurrency, 'concurrency');
    if (c !== undefined) out.concurrency = c;
  }
  if (raw.extraction !== undefined) {
    const e = validateExtraction(ctx, raw.extraction, 'extraction');
    if (e !== undefined) out.extraction = e;
  }
  if (raw.render !== undefined) {
    const r = validateRenderConfig(ctx, raw.render, 'render');
    if (r !== undefined) out.render = r;
  }
  if (raw.templates !== undefined) {
    const t = validateTemplates(ctx, raw.templates, 'templates');
    if (t !== undefined) out.templates = t;
  }

  // sequence + gate legality
  const builtin = ctxIn.builtin ?? (typeof raw.id === 'string' && BUILTIN_WORKFLOW_IDS.includes(raw.id));
  if (stages) {
    validateSequence(ctx, stages, { builtin, verification: out.verification, stageCount: stageIds.length });
  }

  const ok = diagnostics.slice(before).every((d) => d.severity !== 'error');
  return { ok, value: out, diagnostics };
}

export { CHECK_TYPES, CHECK_SPECS };
