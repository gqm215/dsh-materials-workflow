/**
 * Command-line tokenizer + EBNF parser for `/xxx` and `/materials <preset>`
 * (spec §5.1, §5.2, §5.3, §5.8). Pure functions: no fs, no clock.
 *
 * Grammar (after the command name; `rawInput` is the raw text after the
 * command, including leading whitespace):
 *   invocation = ws* [ preset-ref ws+ ] prefix* [ nl ]
 *   preset-ref only for /materials
 *   prefix     = flag | set-flag | bool-flag | terminator
 *   flag       = "--" flag-name ( ws+ value | "=" value )
 *   set-flag   = "--set" ( ws+ | "=" ) key "=" value
 *   bool-flag  = "--yes" | "--help"
 *   terminator = "--"
 *   nl         = raw text from the first non-flag token (or after "--")
 *
 * Escaping: unquoted and double-quoted values treat `\` as escaping the next
 * character when it is whitespace, `,`, `=`, a quote, `-` or `\`. Single
 * quotes are literal (no escapes). List flags split on unescaped commas;
 * `\,` yields a literal comma. `--` after the terminator / first NL token
 * belongs to the NL text (never parsed as a flag).
 *
 * Errors are `MaterialsError` (Chinese message + stable code + usage hint):
 *   UNKNOWN_FLAG, FLAG_VALUE_MISSING, DUPLICATE_FLAG, INVALID_FLAG_VALUE,
 *   UNCLOSED_QUOTE, EMPTY_LIST_ITEM, DUPLICATE_SET_KEY, UNKNOWN_SET_KEY,
 *   INVALID_SET_VALUE, PRESET_REQUIRED, UNKNOWN_PRESET, CONFLICTING_FIELDS,
 *   DUP_OPERATION, MODE_NOT_ALLOWED, OPERATION_NOT_ALLOWED.
 */

import { MaterialsError, errorPayload } from '../errors.js';
import {
  MODES,
  FORMATS,
  OPERATOR_IDS,
} from './fields.js';
import { OPERATORS } from '../definitions/operators.js';
import { resolveCommand } from '../definitions/validate.js';
import {
  FLAG_DEFS,
  BOOL_FLAG_NAMES,
  VALUE_FLAG_NAMES,
  KNOWN_FLAG_NAMES,
  SET_RESERVED_KEYS,
  TEMPLATE_NAME_PATTERN,
  REQ_ID_PATTERN,
  resolveSetKey,
  allowedSetKeys,
  allowedModesFor,
  allowedFormatsFor,
  availableOperatorsFor,
  operatorOrderFor,
  normalizeOperationList,
  normalizeDir,
  sourceDirProblem,
  validateParamValue,
  isOperatorId,
  STRUCTURE_ITEM_MAX,
  ACCEPTANCE_ITEM_MAX,
  AUDIENCE_MAX,
  LANGUAGE_PATTERN,
} from './fields.js';
import { acceptanceFromTexts } from '../schema/requirement.js';
import { renderCommandHelp } from './card.js';

const SET_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_.-]*$/;
const INT_PATTERN = /^-?\d+$/;

function usageFor(command) {
  const prefix = command === 'materials' ? '/materials <preset|workflow>' : `/${command}`;
  return `用法：${prefix} [--mode faithful|synthesize|expand] [--ops a,b,…] [--format md|docx|pptx|pdf|html] [--structure a,b,…] [--sources a,b,…] [--accept a,b,…] [--audience X] [--language zh-CN] [--min-chars N] [--set k=v] [--yes] [--help] [--] 自然语言…`;
}

function fail(code, command, message, details) {
  return new MaterialsError(code, {
    message,
    hint: usageFor(command),
    ...(details !== undefined ? { details } : {}),
  });
}

function isWs(ch) {
  return /\s/.test(ch);
}

function isQuoteChar(ch) {
  return ch === '"' || ch === "'";
}

/** Characters that a backslash may escape in unquoted / double-quoted text. */
function isEscapable(ch) {
  return ch !== undefined && (/\s/.test(ch) || ch === ',' || ch === '=' || ch === "'" || ch === '"' || ch === '-' || ch === '\\');
}

function skipWs(text, pos) {
  let i = pos;
  while (i < text.length && isWs(text[i])) i += 1;
  return i;
}

/**
 * Read one token starting at `start` (must be a non-whitespace offset).
 * @returns {{text:string, esc:boolean[], quoted:boolean, quoteRanges:{start:number,end:number}[], raw:string, start:number, end:number}}
 */
export function scanToken(text, start) {
  let i = start;
  const chars = [];
  const esc = [];
  const quoteRanges = [];
  let quoted = false;
  while (i < text.length) {
    const ch = text[i];
    if (isWs(ch)) break;
    if (isQuoteChar(ch)) {
      quoted = true;
      const quote = ch;
      const rangeStart = chars.length;
      i += 1;
      let closed = false;
      while (i < text.length) {
        const c = text[i];
        if (quote === "'") {
          if (c === "'") {
            i += 1;
            closed = true;
            break;
          }
          chars.push(c);
          esc.push(false);
          i += 1;
        } else if (c === '"') {
          i += 1;
          closed = true;
          break;
        } else if (c === '\\' && i + 1 < text.length && isEscapable(text[i + 1])) {
          chars.push(text[i + 1]);
          esc.push(true);
          i += 2;
        } else {
          chars.push(c);
          esc.push(false);
          i += 1;
        }
      }
      if (!closed) {
        throw new MaterialsError('UNCLOSED_QUOTE', {
          message: `命令中存在未闭合的${quote === '"' ? '双' : '单'}引号（起始位置 ${start}）：${JSON.stringify(text.slice(start, Math.min(text.length, start + 40)))}`,
          hint: usageFor('<command>'),
          details: { position: start, quote },
        });
      }
      quoteRanges.push({ start: rangeStart, end: chars.length });
      continue;
    }
    if (ch === '\\' && i + 1 < text.length && isEscapable(text[i + 1])) {
      chars.push(text[i + 1]);
      esc.push(true);
      i += 2;
      continue;
    }
    chars.push(ch);
    esc.push(false);
    i += 1;
  }
  return {
    text: chars.join(''),
    esc,
    quoted,
    quoteRanges,
    raw: text.slice(start, i),
    start,
    end: i,
  };
}

function sliceToken(token, from) {
  return {
    text: token.text.slice(from),
    esc: token.esc.slice(from),
    quoted: token.quoted,
    quoteRanges: token.quoteRanges
      .map((r) => ({ start: r.start - from, end: r.end - from }))
      .filter((r) => r.end >= 0 && r.start <= token.text.length - from),
    raw: token.raw,
    start: token.start + from,
    end: token.end,
  };
}

function firstUnescaped(token, ch, from = 0) {
  for (let i = from; i < token.text.length; i += 1) {
    if (token.text[i] === ch && token.esc[i] !== true) return i;
  }
  return -1;
}

/** Split a token on unescaped commas; each segment is trimmed later. */
function splitCommas(token) {
  const segments = [];
  let cur = '';
  for (let i = 0; i < token.text.length; i += 1) {
    const ch = token.text[i];
    if (ch === ',' && token.esc[i] !== true) {
      segments.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  segments.push(cur);
  return segments;
}

/** Was any part of `[from, to)` produced from a quoted segment (incl. `""`)? */
function wasQuoted(token, from, to) {
  return token.quoteRanges.some((r) => {
    if (r.start === r.end) return r.start >= from && r.start <= to;
    return r.start < to && r.end > from;
  });
}

function listItems(token, command, flagLabel) {
  const parts = splitCommas(token).map((s) => s.trim());
  if (parts.some((p) => p.length === 0)) {
    throw fail('EMPTY_LIST_ITEM', command, `${flagLabel} 列表中存在空项（检查多余逗号；字面逗号请写 \\,）`, {
      flag: flagLabel,
      items: parts,
    });
  }
  return parts;
}

/* -------------------------------------------------------------------------- */
/* Command resolution                                                         */
/* -------------------------------------------------------------------------- */

function availableDefinitionNames(defs) {
  return {
    presets: Object.keys(defs?.presets ?? {}),
    workflows: Object.keys(defs?.workflows ?? {}),
    commands: Object.keys(defs?.commands ?? {}),
  };
}

function resolveTarget({ command, presetRef, defs, presetDef: injectedPresetDef, workflowDef: injectedWorkflowDef, presetId: injectedPresetId }) {
  let presetDef = injectedPresetDef ?? null;
  let workflowDef = injectedWorkflowDef ?? null;
  let resolved = null;
  if (defs) {
    if (command === 'materials') {
      if (presetRef === null) return { presetDef: null, workflowDef: null, resolved: null, preset: null, workflow: null };
      resolved = resolveCommand(defs, presetRef);
    } else {
      resolved = resolveCommand(defs, command);
    }
    if (!resolved.ok) {
      const avail = availableDefinitionNames(defs);
      const availableText = `可用预设：${avail.presets.join(', ') || '无'}；可用流程：${avail.workflows.join(', ') || '无'}`;
      throw new MaterialsError(resolved.code ?? 'UNKNOWN_PRESET', {
        message: `${resolved.message ?? `未知命令或预设：${JSON.stringify(presetRef ?? command)}`}（${availableText}）`,
        hint: `${resolved.hint ?? '用 /materials --help 查看有效命令与预设'}；${usageFor(command)}`,
        details: { available: avail, requested: presetRef ?? command },
      });
    }
    presetDef = resolved.presetDef ?? defs.presets?.[resolved.preset] ?? null;
    workflowDef = resolved.workflowDef ?? defs.workflows?.[resolved.workflow] ?? null;
  }
  let presetId;
  let workflowId;
  if (resolved) {
    presetId = resolved.preset ?? presetDef?.id ?? null;
    workflowId = resolved.workflow ?? workflowDef?.id ?? presetDef?.workflow ?? null;
  } else if (command === 'materials') {
    presetId = injectedPresetId ?? presetRef;
    workflowId = workflowDef?.id ?? presetDef?.workflow ?? null;
  } else {
    presetId = injectedPresetId ?? presetDef?.id ?? command;
    workflowId = workflowDef?.id ?? presetDef?.workflow ?? null;
  }
  return {
    presetDef,
    workflowDef,
    resolved,
    preset: presetId,
    workflow: workflowId,
    presetRef: command === 'materials' ? presetRef : null,
  };
}

/* -------------------------------------------------------------------------- */
/* Flag → requirement field mapping (§5.2 table)                              */
/* -------------------------------------------------------------------------- */

/**
 * Map parsed/validated flags and `--set` values to requirement fields and
 * `flag` provenance. `flags` uses parser keys: mode, operations, format,
 * structure, sources, acceptance, audience, language, minChars, yes.
 * `set` is the typed `--set` map. Works for both `parseCommandLine` output and
 * command-request files.
 *
 * @returns {{fields:object, provenance:object, id:string|null, templateName:string|null, errors:object[]}}
 */
export function mapFlagsToFields({ flags = {}, set = {}, presetDef = null, command = '<command>' } = {}) {
  const fields = {};
  const provenance = {};
  const errors = [];
  let id = null;
  let templateName = null;
  const add = (field, value, detail) => {
    fields[field] = value;
    provenance[field] = { source: 'flag', detail };
  };

  if (flags.mode !== undefined) add('mode', flags.mode, '--mode');
  if (flags.operations !== undefined) add('operations', flags.operations, '--ops');
  if (flags.format !== undefined) add('deliverable.format', flags.format, '--format');
  if (flags.structure !== undefined) {
    add('deliverable.structure', flags.structure, '--structure');
    add('deliverable.structureSource', 'explicit', '--structure');
  }
  if (flags.sources !== undefined) add('sources.dirs', flags.sources, '--sources');
  if (flags.acceptance !== undefined) add('acceptance', flags.acceptance, '--accept');
  if (flags.audience !== undefined) add('audience', flags.audience, '--audience');
  if (flags.language !== undefined) add('language', flags.language, '--language');
  if (flags.minChars !== undefined) add('deliverable.minChars', flags.minChars, '--min-chars');

  for (const [key, value] of Object.entries(set ?? {})) {
    if (SET_RESERVED_KEYS.includes(key)) {
      if (key === 'reqId') {
        id = value;
        fields.id = value;
        provenance.id = { source: 'flag', detail: '--set reqId' };
      } else if (key === 'template') {
        templateName = value;
        add('template.name', value, '--set template');
      }
      continue;
    }
    if (key === 'depth') {
      add('depth', value, '--set depth');
      continue;
    }
    if (key === 'granularity') {
      add('granularity', value, '--set granularity');
      continue;
    }
    const info = resolveSetKey(presetDef, key);
    if (info.kind === 'param' && info.field) {
      if (info.field === 'deliverable.structure') {
        if (flags.structure !== undefined) {
          if (JSON.stringify(flags.structure) !== JSON.stringify(value)) {
            errors.push({
              code: 'CONFLICTING_FIELDS',
              message: `--structure（${JSON.stringify(flags.structure)}）与 --set ${key}（${JSON.stringify(value)}）不一致`,
              details: { field: 'deliverable.structure', structure: flags.structure, [key]: value },
            });
          }
          continue;
        }
        add('deliverable.structure', value, `--set ${key}`);
        add('deliverable.structureSource', 'explicit', `--set ${key}`);
        continue;
      }
      add(info.field, value, `--set ${key}`);
      continue;
    }
    // no preset definition available (pure parser use): keep as a parameter
    add(`parameters.${key}`, value, `--set ${key}`);
  }

  return { fields, provenance, id, templateName, errors };
}

/* -------------------------------------------------------------------------- */
/* Parser                                                                     */
/* -------------------------------------------------------------------------- */

function normalizeCall(options, maybeCtx) {
  if (typeof options === 'string') return { ...(maybeCtx ?? {}), command: options };
  return options ?? {};
}

function parseFlagValues(raw, options, presetDef, workflowDef) {
  const { command, flagTokens, setTokens } = raw;
  const flags = {};
  const set = {};
  const setRaw = {};
  let id = null;

  // --mode
  if (flagTokens.mode !== undefined) {
    const value = flagTokens.mode.text;
    const allowed = allowedModesFor(presetDef, workflowDef);
    if (!MODES.includes(value)) {
      throw fail('INVALID_FLAG_VALUE', command, `--mode 取值非法：${JSON.stringify(value)}（允许：${allowed.join(' | ')}）`, { flag: '--mode', value, allowed });
    }
    if (!allowed.includes(value)) {
      throw fail('MODE_NOT_ALLOWED', command, `模式 ${value} 不被当前${presetDef ? `预设 ${presetDef.id} ` : '流程'}允许（允许：${allowed.join(' | ')}）`, { flag: '--mode', value, allowed });
    }
    flags.mode = value;
  }

  // --format
  if (flagTokens.format !== undefined) {
    const value = flagTokens.format.text;
    const allowed = allowedFormatsFor(presetDef);
    if (!FORMATS.includes(value) || !allowed.includes(value)) {
      throw fail('INVALID_FLAG_VALUE', command, `--format 取值非法：${JSON.stringify(value)}（${presetDef ? `预设 ${presetDef.id} ` : ''}允许：${allowed.join(' | ')}）`, { flag: '--format', value, allowed });
    }
    flags.format = value;
  }

  // --ops
  if (flagTokens.ops !== undefined) {
    const items = listItems(flagTokens.ops, command, '--ops');
    const available = availableOperatorsFor(workflowDef);
    const seen = new Set();
    for (const op of items) {
      if (!isOperatorId(op)) {
        throw fail('INVALID_FLAG_VALUE', command, `--ops 含未知算子：${JSON.stringify(op)}（固定七算子：${OPERATOR_IDS.join(', ')}）`, { flag: '--ops', value: op, allowed: [...OPERATOR_IDS] });
      }
      if (seen.has(op)) {
        throw fail('DUP_OPERATION', command, `--ops 中算子重复：${op}（每个算子只能出现一次）`, { flag: '--ops', operator: op });
      }
      seen.add(op);
      if (!available.includes(op)) {
        throw fail('OPERATION_NOT_ALLOWED', command, `算子 ${op} 不在当前流程可用算子内（${available.join(', ')}）`, { flag: '--ops', operator: op, allowed: available });
      }
    }
    const modeForOps = flags.mode ?? presetDef?.defaults?.mode ?? null;
    if (modeForOps) {
      for (const op of items) {
        if (!OPERATORS[op].allowedModes.includes(modeForOps)) {
          throw fail('OPERATION_NOT_ALLOWED', command, `算子 ${op} 在 mode=${modeForOps} 下禁止使用（expand 算子仅 mode=expand 允许）`, { flag: '--ops', operator: op, mode: modeForOps });
        }
      }
    }
    flags.operations = normalizeOperationList(items, { workflowDef });
  }

  // --structure
  if (flagTokens.structure !== undefined) {
    const items = listItems(flagTokens.structure, command, '--structure');
    for (const item of items) {
      if (item.length > STRUCTURE_ITEM_MAX) {
        throw fail('INVALID_FLAG_VALUE', command, `--structure 条目过长（每项 1..${STRUCTURE_ITEM_MAX} 字符）：${item.length} 字符`, { flag: '--structure', value: item });
      }
    }
    flags.structure = items;
  }

  // --sources
  if (flagTokens.sources !== undefined) {
    const items = listItems(flagTokens.sources, command, '--sources');
    const dirs = [];
    for (const item of items) {
      const normalized = normalizeDir(item);
      const problem = sourceDirProblem(normalized);
      if (problem) {
        throw fail('INVALID_FLAG_VALUE', command, `--sources 目录非法：${JSON.stringify(item)}（${problem}）`, { flag: '--sources', value: item, reason: problem });
      }
      if (!dirs.includes(normalized)) dirs.push(normalized);
    }
    flags.sources = dirs;
  }

  // --accept
  if (flagTokens.accept !== undefined) {
    const items = listItems(flagTokens.accept, command, '--accept');
    for (const item of items) {
      if (item.length > ACCEPTANCE_ITEM_MAX) {
        throw fail('INVALID_FLAG_VALUE', command, `--accept 条目过长（每项 1..${ACCEPTANCE_ITEM_MAX} 字符）：${item.length} 字符`, { flag: '--accept', value: item });
      }
    }
    flags.acceptance = acceptanceFromTexts(items, 'deliverable');
  }

  // --audience
  if (flagTokens.audience !== undefined) {
    const value = flagTokens.audience.text;
    if (value.length > AUDIENCE_MAX) {
      throw fail('INVALID_FLAG_VALUE', command, `--audience 过长（最多 ${AUDIENCE_MAX} 字符）`, { flag: '--audience', max: AUDIENCE_MAX });
    }
    flags.audience = value;
  }

  // --language
  if (flagTokens.language !== undefined) {
    const value = flagTokens.language.text;
    if (!LANGUAGE_PATTERN.test(value)) {
      throw fail('INVALID_FLAG_VALUE', command, `--language 取值非法：${JSON.stringify(value)}（须为 BCP47 风格非空标签，如 zh-CN、en）`, { flag: '--language', value });
    }
    flags.language = value;
  }

  // --min-chars
  if (flagTokens['min-chars'] !== undefined) {
    const rawValue = flagTokens['min-chars'].text;
    if (!/^[0-9]+$/.test(rawValue)) {
      throw fail('INVALID_FLAG_VALUE', command, `--min-chars 取值非法：${JSON.stringify(rawValue)}（须为严格十进制整数 ≥1）`, { flag: '--min-chars', value: rawValue });
    }
    const n = Number(rawValue);
    if (!Number.isSafeInteger(n) || n < 1) {
      throw fail('INVALID_FLAG_VALUE', command, `--min-chars 取值非法：${JSON.stringify(rawValue)}（须为整数 ≥1）`, { flag: '--min-chars', value: rawValue });
    }
    flags.minChars = n;
  }

  // --set
  for (const entry of setTokens) {
    const { key, valueToken, valueStart, emptyQuoted } = entry;
    if (Object.prototype.hasOwnProperty.call(set, key)) {
      throw fail('DUPLICATE_SET_KEY', command, `--set 键重复：${key}（同一键只能出现一次）`, { key });
    }
    let resolvedKind = null;
    if (SET_RESERVED_KEYS.includes(key)) {
      resolvedKind = { kind: 'reserved', key, field: key === 'reqId' ? 'id' : 'template.name' };
    } else if (presetDef) {
      resolvedKind = resolveSetKey(presetDef, key);
      if (resolvedKind.kind === 'unknown') {
        const allowed = allowedSetKeys(presetDef);
        throw fail('UNKNOWN_SET_KEY', command, `未知的 --set 键：${key}（预设 ${presetDef.id} 允许：${allowed.join(', ')}）`, { key, allowed });
      }
    } else {
      resolvedKind = { kind: 'param', key, field: key === 'depth' ? 'depth' : key === 'granularity' ? 'granularity' : `parameters.${key}`, spec: null };
    }
    setRaw[key] = valueToken.text.slice(valueStart);
    if (resolvedKind.kind === 'reserved') {
      const text = valueToken.text.slice(valueStart);
      if (key === 'reqId') {
        if (!REQ_ID_PATTERN.test(text)) {
          throw fail('INVALID_SET_VALUE', command, `--set reqId 取值非法：${JSON.stringify(text)}（须匹配 ^[a-z0-9][a-z0-9-]{2,47}$）`, { key, value: text });
        }
        id = text;
        set[key] = text;
      } else {
        if (!TEMPLATE_NAME_PATTERN.test(text)) {
          throw fail('INVALID_SET_VALUE', command, `--set template 取值非法：${JSON.stringify(text)}（须匹配 ^[A-Za-z0-9][A-Za-z0-9._-]*$）`, { key, value: text });
        }
        set[key] = text;
      }
      continue;
    }
    const spec = resolvedKind.spec ?? null;
    if (!spec) {
      // Without a preset definition only structure is known; keep raw text.
      if (key === 'toc') {
        const items = listItems(sliceToken(valueToken, valueStart), command, `--set ${key}`);
        set[key] = items;
      } else {
        set[key] = emptyQuoted ? '' : valueToken.text.slice(valueStart);
      }
      continue;
    }
    set[key] = parseParamValue({ spec, key, valueToken, valueStart, emptyQuoted, command });
  }

  return { flags, set, setRaw, id, mode: flags.mode, format: flags.format };
}

function parseStrictInt(text, command, key) {
  if (!INT_PATTERN.test(text)) {
    throw fail('INVALID_SET_VALUE', command, `--set ${key} 取值非法：${JSON.stringify(text)}（须为整数）`, { key, value: text });
  }
  const n = Number(text);
  if (!Number.isSafeInteger(n)) {
    throw fail('INVALID_SET_VALUE', command, `--set ${key} 取值非法：${text}（整数超出安全范围）`, { key, value: text });
  }
  return n;
}

function parseParamValue({ spec, key, valueToken, valueStart, emptyQuoted, command }) {
  const type = spec.type;
  const text = valueToken.text.slice(valueStart);
  if (type === 'list') {
    const tok = sliceToken(valueToken, valueStart);
    if (tok.text === '' && emptyQuoted) {
      const res = validateParamValue(spec, []);
      if (!res.ok) throw fail('INVALID_SET_VALUE', command, `--set ${key} 取值非法：${res.message}`, { key, allowed: spec.values ?? null });
      return [];
    }
    const parts = listItems(tok, command, `--set ${key}`);
    const itemType = spec.itemType ?? 'string';
    const out = [];
    for (const part of parts) {
      if (itemType === 'integer') {
        out.push(parseStrictInt(part, command, key));
      } else if (spec.values && !spec.values.includes(part)) {
        throw fail('INVALID_SET_VALUE', command, `--set ${key} 取值非法：${JSON.stringify(part)}（允许：${spec.values.join(' | ')}）`, { key, value: part, allowed: spec.values });
      } else if (itemType === 'enum' && spec.values && !spec.values.includes(part)) {
        throw fail('INVALID_SET_VALUE', command, `--set ${key} 取值非法：${JSON.stringify(part)}（允许：${spec.values.join(' | ')}）`, { key, value: part, allowed: spec.values });
      } else {
        out.push(part);
      }
    }
    const res = validateParamValue(spec, out);
    if (!res.ok) throw fail('INVALID_SET_VALUE', command, `--set ${key} 取值非法：${res.message}`, { key, value: out });
    return out;
  }
  if (type === 'integer') {
    if (text === '') throw fail('INVALID_SET_VALUE', command, `--set ${key} 缺少取值（须为整数）`, { key });
    const n = parseStrictInt(text, command, key);
    const res = validateParamValue(spec, n);
    if (!res.ok) throw fail('INVALID_SET_VALUE', command, `--set ${key} 取值非法：${n}（${res.message}）`, { key, value: text });
    return n;
  }
  if (type === 'boolean') {
    if (text === 'true') return true;
    if (text === 'false') return false;
    throw fail('INVALID_SET_VALUE', command, `--set ${key} 取值非法：${JSON.stringify(text)}（允许：true | false）`, { key, value: text, allowed: ['true', 'false'] });
  }
  if (type === 'enum') {
    if (!(spec.values ?? []).includes(text)) {
      throw fail('INVALID_SET_VALUE', command, `--set ${key} 取值非法：${JSON.stringify(text)}（允许：${(spec.values ?? []).join(' | ')}）`, { key, value: text, allowed: spec.values ?? [] });
    }
    return text;
  }
  // string / unknown
  const value = text;
  const res = validateParamValue({ ...spec, type: 'string' }, value);
  if (!res.ok) throw fail('INVALID_SET_VALUE', command, `--set ${key} 取值非法：${JSON.stringify(value)}（${res.message}）`, { key, value });
  return value;
}

/**
 * Parse the raw text after a slash command.
 *
 * @param {string} rawInput raw text after the command name (verbatim, not trimmed)
 * @param {object|string} [options] `{command, defs, presetDef?, workflowDef?}` or a command name string
 * @param {object} [maybeCtx] when the second argument is a command name string
 * @returns {object} parsed invocation (see README/report); throws MaterialsError on input errors
 */
export function parseCommandLine(rawInput, options = {}, maybeCtx = {}) {
  const opts = normalizeCall(options, maybeCtx);
  const command = typeof opts.command === 'string' && opts.command.length > 0 ? opts.command.replace(/^\//, '') : 'materials';
  const defs = opts.defs ?? null;
  const text = rawInput === undefined || rawInput === null ? '' : String(rawInput);
  let pos = 0;
  let presetRef = null;
  let helpEarly = false;

  if (command === 'materials') {
    pos = skipWs(text, pos);
    if (pos >= text.length) {
      helpEarly = true;
    } else {
      const tok = scanToken(text, pos);
      if (!tok.quoted && tok.text === '--help') {
        helpEarly = true;
      } else if (tok.text.startsWith('--')) {
        throw fail('PRESET_REQUIRED', command, `/materials 缺少预设/流程位置参数（第一个位置参数须为 preset id 或 workflow id；--help 查看用法）`, { got: tok.text });
      } else {
        presetRef = tok.text;
        pos = tok.end;
      }
    }
  }

  const flagTokens = {};
  const setTokens = [];
  const seenFlags = new Set();
  let yes = false;
  let help = helpEarly;
  let nl = null;
  let nlOffset = null;

  if (!helpEarly) {
    for (;;) {
      pos = skipWs(text, pos);
      if (pos >= text.length) break;
      if (!(text[pos] === '-' && text[pos + 1] === '-')) {
        nl = text.slice(pos);
        nlOffset = pos;
        break;
      }
      const tok = scanToken(text, pos);
      if (!tok.quoted && tok.text === '--') {
        pos = tok.end;
        nl = text.slice(pos);
        nlOffset = pos;
        break;
      }
      if (!tok.text.startsWith('--')) {
        nl = text.slice(pos);
        nlOffset = pos;
        break;
      }
      pos = tok.end;
      const eq = firstUnescaped(tok, '=');
      const name = eq >= 0 ? tok.text.slice(0, eq) : tok.text;
      const flagName = name.slice(2);
      if (!KNOWN_FLAG_NAMES.includes(flagName)) {
        const supported = [...VALUE_FLAG_NAMES, ...BOOL_FLAG_NAMES, 'set'].map((n) => `--${n}`);
        throw fail('UNKNOWN_FLAG', command, `未知的命令参数：${name}（支持：${supported.join(', ')}；-- 之后或首个非 flag token 起的文本原样作为自然语言）`, { flag: name, supported });
      }
      if (BOOL_FLAG_NAMES.includes(flagName)) {
        if (eq >= 0) {
          throw fail('INVALID_FLAG_VALUE', command, `--${flagName} 是布尔 flag，不接受取值（写 --${flagName} 即可）`, { flag: `--${flagName}` });
        }
        if (seenFlags.has(flagName)) {
          throw fail('DUPLICATE_FLAG', command, `命令参数重复：--${flagName}（每个 flag 只能出现一次）`, { flag: `--${flagName}` });
        }
        seenFlags.add(flagName);
        if (flagName === 'yes') yes = true;
        if (flagName === 'help') help = true;
        continue;
      }
      if (flagName !== 'set' && seenFlags.has(flagName)) {
        throw fail('DUPLICATE_FLAG', command, `命令参数重复：--${flagName}（每个 flag 只能出现一次）`, { flag: `--${flagName}` });
      }
      if (flagName === 'set') {
        let setTok;
        if (eq >= 0) {
          setTok = sliceToken(tok, eq + 1);
        } else {
          pos = skipWs(text, pos);
          if (pos >= text.length) throw fail('FLAG_VALUE_MISSING', command, '--set 缺少 k=v 取值', { flag: '--set' });
          if (!isQuoteChar(text[pos]) && text.startsWith('--', pos)) {
            throw fail('FLAG_VALUE_MISSING', command, `--set 缺少 k=v 取值（下一个 token 以 -- 开头；请写 --set=k=v 或加引号）`, { flag: '--set' });
          }
          setTok = scanToken(text, pos);
          pos = setTok.end;
        }
        const setEq = firstUnescaped(setTok, '=');
        if (setEq < 0) {
          throw fail('INVALID_SET_VALUE', command, `--set 需要 key=value 形式：${JSON.stringify(setTok.text)}`, { value: setTok.text });
        }
        const key = setTok.text.slice(0, setEq);
        if (!SET_KEY_PATTERN.test(key)) {
          throw fail('INVALID_SET_VALUE', command, `--set 键非法：${JSON.stringify(key)}（须匹配 ^[A-Za-z][A-Za-z0-9_.-]*$）`, { key });
        }
        const valueStart = setEq + 1;
        const valueText = setTok.text.slice(valueStart);
        const quoted = wasQuoted(setTok, valueStart, setTok.text.length);
        if (valueText === '' && !quoted) {
          throw fail('INVALID_SET_VALUE', command, `--set ${key}= 缺少取值（空字符串请写 --set ${key}=""）`, { key });
        }
        setTokens.push({ key, valueToken: setTok, valueStart, emptyQuoted: valueText === '' && quoted });
        continue;
      }
      seenFlags.add(flagName);
      // value flag
      let valTok;
      if (eq >= 0) {
        valTok = sliceToken(tok, eq + 1);
      } else {
        pos = skipWs(text, pos);
        if (pos >= text.length) {
          throw fail('FLAG_VALUE_MISSING', command, `--${flagName} 缺少取值`, { flag: `--${flagName}` });
        }
        if (!isQuoteChar(text[pos]) && text.startsWith('--', pos)) {
          throw fail('FLAG_VALUE_MISSING', command, `--${flagName} 缺少取值（下一个 token 以 -- 开头；需要以 -- 开头的值请写 --${flagName}=值 或加引号）`, { flag: `--${flagName}` });
        }
        valTok = scanToken(text, pos);
        pos = valTok.end;
      }
      flagTokens[flagName] = valTok;
    }
  }

  let target;
  try {
    target = resolveTarget({
      command,
      presetRef,
      defs,
      presetDef: opts.presetDef,
      workflowDef: opts.workflowDef,
      presetId: opts.presetId,
    });
  } catch (err) {
    if (err instanceof MaterialsError) throw err;
    throw err;
  }

  if (help || helpEarly) {
    const helpText = renderCommandHelp({
      command,
      defs,
      presetDef: target.presetDef,
      workflowDef: target.workflowDef,
      presetId: target.preset,
      workflowId: target.workflow,
      isMaterials: command === 'materials',
    });
    return {
      ok: true,
      command,
      commandKind: command === 'materials' ? 'materials' : 'command',
      resolvedVia: target.resolved?.resolvedVia ?? null,
      preset: target.preset,
      workflow: target.workflow,
      presetRef: target.presetRef,
      isMaterials: command === 'materials',
      help: true,
      helpText,
      flags: { ...(yes ? { yes: true } : {}) },
      set: {},
      setRaw: {},
      fields: {},
      provenance: {},
      id: null,
      templateName: null,
      yes,
      nl: null,
      nlOffset: null,
    };
  }

  const raw = parseFlagValues({ command, flagTokens, setTokens }, opts, target.presetDef, target.workflowDef);
  const mapped = mapFlagsToFields({
    flags: raw.flags,
    set: raw.set,
    presetDef: target.presetDef,
    command,
  });
  if (mapped.errors.length > 0) {
    const e = mapped.errors[0];
    throw fail(e.code === 'CONFLICTING_FIELDS' ? 'CONFLICTING_FIELDS' : 'INVALID_ARGUMENT', command, e.message, e.details);
  }

  const flags = { ...raw.flags, yes };
  return {
    ok: true,
    command,
    commandKind: command === 'materials' ? 'materials' : 'command',
    resolvedVia: target.resolved?.resolvedVia ?? null,
    preset: target.preset,
    workflow: target.workflow,
    presetRef: target.presetRef,
    isMaterials: command === 'materials',
    flags,
    set: raw.set,
    setRaw: raw.setRaw,
    fields: mapped.fields,
    provenance: mapped.provenance,
    id: raw.id ?? mapped.id ?? null,
    templateName: mapped.templateName ?? null,
    yes,
    help: false,
    nl,
    nlOffset,
  };
}

/** Non-throwing wrapper returning `{ok, value}` or `{ok:false, error}`. */
export function tryParseCommandLine(rawInput, options = {}, maybeCtx = {}) {
  try {
    return { ok: true, value: parseCommandLine(rawInput, options, maybeCtx) };
  } catch (err) {
    return { ok: false, error: errorPayload(err) };
  }
}

export { usageFor, renderCommandHelp };

export default parseCommandLine;
