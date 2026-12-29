// Validators shared by workflow and preset schemas (authority, budget,
// sources, directories, acceptance, ...). Spec §3.2.1, §3.3.6, §4.1, §8.6.

import {
  err,
  warn,
  f,
  fi,
  checkKeys,
  isPlainObject,
  pickKnown,
  vString,
  vEnum,
  vInt,
  vBool,
  vArray,
  vObject,
  vStringArray,
  safeRelPath,
  relPathProblem,
} from './common.js';
import { AUTHORITY_RULES, DELIVERABLE_STRUCTURE_SOURCES } from './constants.js';

export function validateAuthority(ctx, value, field) {
  const obj = vObject(ctx, value, field, { required: false, label: '权威顺序对象' });
  if (obj === undefined) return undefined;
  checkKeys(ctx, obj, field, ['order', 'rule', 'sources'], []);
  const out = pickKnown(obj, ['order', 'rule', 'sources']);
  const hasOrder = obj.order !== undefined;
  const hasRule = obj.rule !== undefined;
  const hasSources = obj.sources !== undefined;
  if (hasSources && (hasOrder || hasRule)) {
    err(ctx, 'DEF_SCHEMA', field, `字段 ${field} 不能同时声明 sources 与 order/rule（两种形式二选一）`);
  }
  if (hasOrder) {
    if (typeof obj.order === 'string') {
      if (obj.order !== 'manifest') {
        err(ctx, 'DEF_SCHEMA', f(field, 'order'), `字段 ${f(field, 'order')} 为字符串时只允许 "manifest"，实际 ${JSON.stringify(obj.order)}`);
      } else {
        out.order = 'manifest';
      }
    } else if (Array.isArray(obj.order)) {
      const arr = vStringArray(ctx, obj.order, f(field, 'order'), {
        minItems: 1,
        unique: true,
        pattern: /^(manifest|S\d{3,})$/,
        patternMessage: `字段 ${f(field, 'order')} 每项必须是 "manifest" 或来源 id（如 S001）`,
      });
      if (arr) out.order = arr;
      else delete out.order;
    } else {
      err(ctx, 'DEF_SCHEMA', f(field, 'order'), `字段 ${f(field, 'order')} 应为 "manifest" 或 S### 列表`);
      delete out.order;
    }
  }
  if (hasRule) {
    const rule = vEnum(ctx, obj.rule, f(field, 'rule'), AUTHORITY_RULES, { label: '权威规则' });
    if (rule === undefined) delete out.rule;
  }
  if (hasSources) {
    const arr = vArray(ctx, obj.sources, f(field, 'sources'), { minItems: 1, label: '来源权威列表' });
    if (arr) {
      const list = [];
      arr.forEach((item, i) => {
        const itemField = fi(f(field, 'sources'), i);
        const o = vObject(ctx, item, itemField);
        if (!o) return;
        checkKeys(ctx, o, itemField, ['id', 'tier'], ['id', 'tier']);
        const id = vString(ctx, o.id, f(itemField, 'id'), { required: true, max: 64 });
        let tier;
        if (typeof o.tier === 'number') tier = vInt(ctx, o.tier, f(itemField, 'tier'), { required: true, min: 0, max: 99 });
        else if (typeof o.tier === 'string') tier = vString(ctx, o.tier, f(itemField, 'tier'), { required: true, max: 32 });
        else if (o.tier !== undefined) err(ctx, 'DEF_SCHEMA', f(itemField, 'tier'), `字段 ${f(itemField, 'tier')} 应为整数或字符串`);
        if (id !== undefined && tier !== undefined) list.push({ id, tier });
      });
      out.sources = list;
    } else {
      delete out.sources;
    }
  }
  if (!hasOrder && !hasRule && !hasSources) {
    err(ctx, 'DEF_SCHEMA', field, `字段 ${field} 至少需要 order/rule 或 sources 之一`);
  }
  return out;
}

export function validateBudget(ctx, value, field) {
  const obj = vObject(ctx, value, field, { required: false, label: '预算对象' });
  if (obj === undefined) return undefined;
  checkKeys(ctx, obj, field, ['maxWallMs', 'maxSubagents', 'longRunning'], []);
  const out = pickKnown(obj, ['maxWallMs', 'maxSubagents', 'longRunning']);
  if (obj.maxWallMs !== undefined) vInt(ctx, obj.maxWallMs, f(field, 'maxWallMs'), { required: true, min: 1, label: '整数（毫秒）' });
  if (obj.maxSubagents !== undefined) vInt(ctx, obj.maxSubagents, f(field, 'maxSubagents'), { required: true, min: 4, max: 8 });
  if (obj.longRunning !== undefined) vBool(ctx, obj.longRunning, f(field, 'longRunning'));
  return out;
}

export function validateConcurrency(ctx, value, field) {
  const obj = vObject(ctx, value, field, { required: false, label: '并发配置对象' });
  if (obj === undefined) return undefined;
  checkKeys(ctx, obj, field, ['shardSize', 'maxSubagents'], []);
  if (obj.shardSize !== undefined) vInt(ctx, obj.shardSize, f(field, 'shardSize'), { min: 1, max: 1000 });
  if (obj.maxSubagents !== undefined) vInt(ctx, obj.maxSubagents, f(field, 'maxSubagents'), { min: 4, max: 8 });
  return pickKnown(obj, ['shardSize', 'maxSubagents']);
}

export function validateDirectories(ctx, value, field) {
  const obj = vObject(ctx, value, field, { required: false, label: '目录配置对象' });
  if (obj === undefined) return undefined;
  checkKeys(ctx, obj, field, ['work', 'deliverables', 'evidence'], []);
  const out = pickKnown(obj, ['work', 'deliverables', 'evidence']);
  for (const key of ['work', 'deliverables', 'evidence']) {
    if (obj[key] === undefined) continue;
    const v = obj[key];
    if (typeof v !== 'string') {
      err(ctx, 'DEF_SCHEMA', f(field, key), `字段 ${f(field, key)} 应为目录字符串`);
      continue;
    }
    const normalized = v.replace(/\\/g, '/');
    const problem = relPathProblem(normalized, { allowReqId: true, label: '目录' });
    if (problem) {
      err(ctx, 'DEF_SCHEMA', f(field, key), `字段 ${f(field, key)}：${problem}`);
      delete out[key];
      continue;
    }
    out[key] = normalized;
  }
  return out;
}

export function validateSources(ctx, value, field) {
  const obj = vObject(ctx, value, field, { required: false, label: '来源配置对象' });
  if (obj === undefined) return undefined;
  checkKeys(ctx, obj, field, ['dirs', 'include', 'exclude'], ['dirs']);
  const out = {};
  const dirs = vArray(ctx, obj.dirs, f(field, 'dirs'), { required: true, minItems: 1, label: '来源目录数组' });
  if (dirs) {
    const list = [];
    dirs.forEach((item, i) => {
      const itemField = fi(f(field, 'dirs'), i);
      if (typeof item !== 'string') {
        err(ctx, 'DEF_SCHEMA', itemField, `字段 ${itemField} 应为目录字符串`);
        return;
      }
      const normalized = item.replace(/\\/g, '/').replace(/\/+$/, '');
      const problem = relPathProblem(normalized, { label: '来源目录' });
      if (problem) {
        err(ctx, 'DEF_SCHEMA', itemField, `字段 ${itemField}：${problem}`);
        return;
      }
      list.push(normalized);
    });
    out.dirs = list;
  }
  if (obj.include !== undefined) {
    const inc = vStringArray(ctx, obj.include, f(field, 'include'), { minItems: 1, label: 'include 模式数组' });
    if (inc) out.include = inc;
  }
  if (obj.exclude !== undefined) {
    const exc = vStringArray(ctx, obj.exclude, f(field, 'exclude'), { minItems: 1, label: 'exclude 模式数组' });
    if (exc) out.exclude = exc;
  }
  return out;
}

export function validateDeliverableDefaults(ctx, value, field, { allowStructure = true } = {}) {
  const obj = vObject(ctx, value, field, { required: false, label: 'deliverable 默认值对象' });
  if (obj === undefined) return undefined;
  const allowed = ['format', 'structure', 'structureSource', 'minChars', 'minBytes', 'citationPolicy'];
  checkKeys(ctx, obj, field, allowed, []);
  const out = pickKnown(obj, allowed);
  if (obj.format !== undefined) vEnum(ctx, obj.format, f(field, 'format'), ['md', 'docx', 'pptx', 'pdf', 'html'], { label: '输出格式' });
  if (obj.structure !== undefined) {
    if (!allowStructure) {
      err(ctx, 'DEF_SCHEMA', f(field, 'structure'), `字段 ${f(field, 'structure')} 在此处不允许`);
    } else {
      const arr = vStringArray(ctx, obj.structure, f(field, 'structure'), { itemMin: 1, itemMax: 80, label: '结构条目数组' });
      if (arr && arr.length === 0 && obj.structureSource !== 'slide-outline') {
        err(ctx, 'DEF_SCHEMA', f(field, 'structure'), `字段 ${f(field, 'structure')} 为空数组时仅允许 structureSource: slide-outline`);
      }
    }
  }
  if (obj.structureSource !== undefined) {
    vEnum(ctx, obj.structureSource, f(field, 'structureSource'), DELIVERABLE_STRUCTURE_SOURCES, { label: '结构来源' });
    if (obj.structureSource === 'slide-outline' && obj.structure !== undefined) {
      const arr = obj.structure;
      if (!Array.isArray(arr) || arr.length !== 0) {
        err(ctx, 'DEF_SCHEMA', f(field, 'structure'), `structureSource: slide-outline 时 defaults.deliverable.structure 必须为 []（由幻灯片大纲自动生成）`);
      }
    }
  }
  if (obj.minChars !== undefined) vInt(ctx, obj.minChars, f(field, 'minChars'), { min: 1 });
  if (obj.minBytes !== undefined) vInt(ctx, obj.minBytes, f(field, 'minBytes'), { min: 1 });
  if (obj.citationPolicy !== undefined) vEnum(ctx, obj.citationPolicy, f(field, 'citationPolicy'), ['references', 'none'], { label: '引用策略' });
  return out;
}

export function validateAcceptanceDefaults(ctx, value, field) {
  const arr = vArray(ctx, value, field, { required: false, minItems: 1, label: '验收标准数组' });
  if (arr === undefined) return undefined;
  const out = [];
  arr.forEach((item, i) => {
    const itemField = fi(field, i);
    if (typeof item === 'string') {
      if (item.length < 1 || item.length > 200) {
        err(ctx, 'DEF_SCHEMA', itemField, `字段 ${itemField} 长度应为 1..200，实际 ${item.length}`);
        return;
      }
      out.push(item);
      return;
    }
    if (isPlainObject(item)) {
      checkKeys(ctx, item, itemField, ['text', 'verify'], ['text']);
      const text = vString(ctx, item.text, f(itemField, 'text'), { required: true, min: 1, max: 200 });
      let verify;
      if (item.verify !== undefined) verify = vEnum(ctx, item.verify, f(itemField, 'verify'), ['deliverable', 'rubric'], { label: '验收验证方式' });
      if (text !== undefined) out.push(verify ? { text, verify } : { text });
      return;
    }
    err(ctx, 'DEF_SCHEMA', itemField, `字段 ${itemField} 应为字符串或 {text, verify?} 对象，实际为 ${typeof item}`);
  });
  return out;
}

export function validateExtraction(ctx, value, field) {
  const obj = vObject(ctx, value, field, { required: false, label: '提取配置对象' });
  if (obj === undefined) return undefined;
  checkKeys(ctx, obj, field, ['builtin', 'skill'], []);
  const out = pickKnown(obj, ['builtin', 'skill']);
  if (obj.builtin !== undefined) {
    const arr = vStringArray(ctx, obj.builtin, f(field, 'builtin'), { minItems: 1, unique: true, label: '内置提取类型数组' });
    if (arr) {
      for (let i = 0; i < arr.length; i += 1) {
        if (!['md', 'txt', 'docx', 'pptx'].includes(arr[i])) {
          err(ctx, 'DEF_SCHEMA', fi(f(field, 'builtin'), i), `字段 ${fi(f(field, 'builtin'), i)} 取值非法：${JSON.stringify(arr[i])}（允许：md | txt | docx | pptx）`);
        }
      }
    }
  }
  if (obj.skill !== undefined) {
    const skill = vObject(ctx, obj.skill, f(field, 'skill'), { label: '技能提示对象' });
    if (skill) {
      for (const key of Object.keys(skill)) {
        if (key.startsWith('x-')) continue;
        vString(ctx, skill[key], f(f(field, 'skill'), key), { required: true, min: 1, max: 80, label: '技能名' });
      }
    }
  }
  return out;
}

export function validateSourceFilter(ctx, value, field) {
  const obj = vObject(ctx, value, field, { label: 'sourceFilter 对象' });
  if (!obj) return undefined;
  checkKeys(ctx, obj, field, ['extensions'], ['extensions']);
  const out = {};
  if (obj.extensions !== undefined) {
    const arr = vStringArray(ctx, obj.extensions, f(field, 'extensions'), {
      required: true,
      minItems: 1,
      unique: true,
      pattern: /^[a-z0-9]+$/,
      patternMessage: `字段 ${f(field, 'extensions')} 每项应为不带点的小写扩展名（如 pptx）`,
      label: '扩展名数组',
    });
    if (arr) out.extensions = arr;
  }
  return out;
}

export { warn, err };
