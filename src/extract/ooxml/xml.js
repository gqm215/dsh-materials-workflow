/**
 * Minimal, safe XML parser for OOXML parts (PR-08, spec §9.2.2).
 *
 * Scope: elements, attributes, namespaces (kept as literal `prefix:local`
 * names), text, the five predefined entities plus numeric character
 * references, CDATA, comments and processing instructions (ignored).
 *
 * Security: any `<!DOCTYPE` / `<!ENTITY` declaration is rejected
 * (`DOCTYPE_FORBIDDEN`); no DTD is processed, no external entity is ever
 * fetched or expanded, and unknown entities are errors (`UNKNOWN_ENTITY`).
 * Depth, node count and input size are bounded. This is intentionally NOT a
 * general-purpose XML implementation.
 */

export const XML_ERROR_CODES = Object.freeze({
  DOCTYPE_FORBIDDEN: 'DOCTYPE_FORBIDDEN',
  XML_MALFORMED: 'XML_MALFORMED',
  UNKNOWN_ENTITY: 'UNKNOWN_ENTITY',
  UNSUPPORTED_DECLARATION: 'UNSUPPORTED_DECLARATION',
  XML_TOO_COMPLEX: 'XML_TOO_COMPLEX',
  INVALID_UTF8: 'INVALID_UTF8',
});

export class XmlError extends Error {
  constructor(code, message, details = {}) {
    super(message || code);
    this.name = 'XmlError';
    this.code = code;
    this.position = details.position;
    this.details = details;
  }
}

export const XML_LIMITS = Object.freeze({
  maxDepth: 512,
  maxNodes: 2_000_000,
  maxInputChars: 128 * 1024 * 1024,
});

const NAME_START = /[A-Za-z_:\u00C0-\uFFFF]/;
const NAME_CHAR = /[A-Za-z0-9_.:\-\u00B7\u00C0-\uFFFF]/;
const PREDEFINED_ENTITIES = Object.freeze({
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
});
const DOCTYPE_RE = /<!(?:DOCTYPE|ENTITY)\b/i;

export function makeElement(name, attrs, children = []) {
  const colon = name.indexOf(':');
  return {
    type: 'element',
    name,
    prefix: colon > 0 ? name.slice(0, colon) : '',
    local: colon > 0 ? name.slice(colon + 1) : name,
    attrs,
    children,
  };
}

export function makeText(value) {
  return { type: 'text', value };
}

function decodeEntities(raw, basePos) {
  if (!raw.includes('&')) return raw;
  let out = '';
  let idx = 0;
  for (;;) {
    const amp = raw.indexOf('&', idx);
    if (amp < 0) {
      out += raw.slice(idx);
      return out;
    }
    out += raw.slice(idx, amp);
    const semi = raw.indexOf(';', amp + 1);
    if (semi < 0 || semi - amp > 16) {
      throw new XmlError(XML_ERROR_CODES.UNKNOWN_ENTITY, 'XML 中存在未终止的实体引用', {
        position: basePos + amp,
      });
    }
    const ent = raw.slice(amp + 1, semi);
    if (Object.prototype.hasOwnProperty.call(PREDEFINED_ENTITIES, ent)) {
      out += PREDEFINED_ENTITIES[ent];
    } else if (ent.startsWith('#x') || ent.startsWith('#X')) {
      const cp = Number.parseInt(ent.slice(2), 16);
      if (!Number.isFinite(cp) || !isValidXmlCodePoint(cp)) {
        throw new XmlError(XML_ERROR_CODES.UNKNOWN_ENTITY, `非法的数字字符引用：&${ent};`, {
          position: basePos + amp,
        });
      }
      out += String.fromCodePoint(cp);
    } else if (ent.startsWith('#')) {
      const cp = Number.parseInt(ent.slice(1), 10);
      if (!Number.isFinite(cp) || !isValidXmlCodePoint(cp)) {
        throw new XmlError(XML_ERROR_CODES.UNKNOWN_ENTITY, `非法的数字字符引用：&${ent};`, {
          position: basePos + amp,
        });
      }
      out += String.fromCodePoint(cp);
    } else {
      // Custom entities require a DTD; DTDs are forbidden by policy.
      throw new XmlError(XML_ERROR_CODES.UNKNOWN_ENTITY, `未知实体引用：&${ent};（禁止 DTD/自定义实体）`, {
        position: basePos + amp,
      });
    }
    idx = semi + 1;
  }
}

function isValidXmlCodePoint(cp) {
  return (
    cp === 0x9 ||
    cp === 0xa ||
    cp === 0xd ||
    (cp >= 0x20 && cp <= 0xd7ff) ||
    (cp >= 0xe000 && cp <= 0xfffd) ||
    (cp >= 0x10000 && cp <= 0x10ffff)
  );
}

function isNameStart(ch) {
  return ch !== undefined && NAME_START.test(ch);
}

function isNameChar(ch) {
  return ch !== undefined && NAME_CHAR.test(ch);
}

/**
 * Parse an XML string or UTF-8 bytes into a single root element node.
 *
 * @param {string|Buffer|Uint8Array} input
 * @param {Partial<typeof XML_LIMITS>} [limitOverrides]
 * @returns {{type:'element', name:string, prefix:string, local:string, attrs:Object<string,string>, children:Array}}
 */
export function parseXml(input, limitOverrides = {}) {
  const limits = { ...XML_LIMITS, ...(limitOverrides || {}) };
  let text;
  if (typeof input === 'string') {
    text = input;
  } else {
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.isBuffer(input) ? input : Buffer.from(input));
    } catch {
      throw new XmlError(XML_ERROR_CODES.INVALID_UTF8, 'XML 不是合法的 UTF-8 文本');
    }
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (text.length > limits.maxInputChars) {
    throw new XmlError(XML_ERROR_CODES.XML_TOO_COMPLEX, 'XML 输入过大');
  }
  const doctype = DOCTYPE_RE.exec(text);
  if (doctype) {
    throw new XmlError(
      XML_ERROR_CODES.DOCTYPE_FORBIDDEN,
      'XML 含 <!DOCTYPE/<!ENTITY 声明，拒绝解析（不处理 DTD/外部实体）',
      { position: doctype.index },
    );
  }

  const len = text.length;
  const doc = { type: 'document', name: '#document', local: '#document', prefix: '', attrs: {}, children: [] };
  const stack = [doc];
  let nodeCount = 0;
  let i = 0;

  const current = () => stack[stack.length - 1];
  const addNode = (node) => {
    nodeCount += 1;
    if (nodeCount > limits.maxNodes) {
      throw new XmlError(XML_ERROR_CODES.XML_TOO_COMPLEX, 'XML 节点数超过上限');
    }
    current().children.push(node);
  };

  while (i < len) {
    const lt = text.indexOf('<', i);
    if (lt < 0) {
      const raw = text.slice(i);
      if (raw.length > 0) {
        const decoded = decodeEntities(raw, i);
        if (current() === doc) {
          if (decoded.trim().length > 0) {
            throw new XmlError(XML_ERROR_CODES.XML_MALFORMED, '根元素之外存在文本内容', { position: i });
          }
        } else {
          addNode(makeText(decoded));
        }
      }
      break;
    }
    if (lt > i) {
      const raw = text.slice(i, lt);
      const decoded = decodeEntities(raw, i);
      if (current() === doc) {
        if (decoded.trim().length > 0) {
          throw new XmlError(XML_ERROR_CODES.XML_MALFORMED, '根元素之外存在文本内容', { position: i });
        }
      } else {
        addNode(makeText(decoded));
      }
    }

    if (text.startsWith('<!--', lt)) {
      const end = text.indexOf('-->', lt + 4);
      if (end < 0) throw new XmlError(XML_ERROR_CODES.XML_MALFORMED, 'XML 注释未闭合', { position: lt });
      i = end + 3;
      continue;
    }
    if (text.startsWith('<![CDATA[', lt)) {
      const end = text.indexOf(']]>', lt + 9);
      if (end < 0) throw new XmlError(XML_ERROR_CODES.XML_MALFORMED, 'CDATA 未闭合', { position: lt });
      if (current() === doc) {
        if (text.slice(lt + 9, end).trim().length > 0) {
          throw new XmlError(XML_ERROR_CODES.XML_MALFORMED, '根元素之外存在 CDATA', { position: lt });
        }
      } else {
        addNode(makeText(text.slice(lt + 9, end)));
      }
      i = end + 3;
      continue;
    }
    if (text.startsWith('<?', lt)) {
      const end = text.indexOf('?>', lt + 2);
      if (end < 0) throw new XmlError(XML_ERROR_CODES.XML_MALFORMED, '处理指令未闭合', { position: lt });
      i = end + 2;
      continue;
    }
    if (text.startsWith('<!', lt)) {
      throw new XmlError(XML_ERROR_CODES.UNSUPPORTED_DECLARATION, '不支持 XML 声明（除 DOCTYPE 外）', { position: lt });
    }
    if (text.startsWith('</', lt)) {
      const end = text.indexOf('>', lt + 2);
      if (end < 0) throw new XmlError(XML_ERROR_CODES.XML_MALFORMED, '结束标签未闭合', { position: lt });
      const name = text.slice(lt + 2, end).trim();
      const top = current();
      if (top === doc || top.name !== name) {
        throw new XmlError(XML_ERROR_CODES.XML_MALFORMED, `结束标签不匹配：</${name}>`, { position: lt });
      }
      stack.pop();
      i = end + 1;
      continue;
    }

    // Start tag.
    let j = lt + 1;
    if (!isNameStart(text[j])) {
      throw new XmlError(XML_ERROR_CODES.XML_MALFORMED, '非法的标签起始', { position: lt });
    }
    const nameStart = j;
    j += 1;
    while (j < len && isNameChar(text[j])) j += 1;
    const name = text.slice(nameStart, j);
    const attrs = {};
    let selfClosing = false;
    let closed = false;
    while (j < len) {
      while (j < len && /\s/.test(text[j])) j += 1;
      if (j >= len) break;
      if (text[j] === '>') {
        j += 1;
        closed = true;
        break;
      }
      if (text[j] === '/' && text[j + 1] === '>') {
        j += 2;
        selfClosing = true;
        closed = true;
        break;
      }
      if (!isNameStart(text[j])) {
        throw new XmlError(XML_ERROR_CODES.XML_MALFORMED, `标签属性非法：<${name}>`, { position: j });
      }
      const attrStart = j;
      j += 1;
      while (j < len && isNameChar(text[j])) j += 1;
      const attrName = text.slice(attrStart, j);
      while (j < len && /\s/.test(text[j])) j += 1;
      if (text[j] !== '=') {
        throw new XmlError(XML_ERROR_CODES.XML_MALFORMED, `属性缺少 '='：${attrName}`, { position: j });
      }
      j += 1;
      while (j < len && /\s/.test(text[j])) j += 1;
      const quote = text[j];
      if (quote !== '"' && quote !== "'") {
        throw new XmlError(XML_ERROR_CODES.XML_MALFORMED, `属性值缺少引号：${attrName}`, { position: j });
      }
      const valueStart = j + 1;
      const valueEnd = text.indexOf(quote, valueStart);
      if (valueEnd < 0) {
        throw new XmlError(XML_ERROR_CODES.XML_MALFORMED, `属性值未闭合：${attrName}`, { position: j });
      }
      const rawValue = text.slice(valueStart, valueEnd);
      if (rawValue.includes('<')) {
        throw new XmlError(XML_ERROR_CODES.XML_MALFORMED, `属性值中不允许 '<'：${attrName}`, { position: valueStart });
      }
      if (Object.prototype.hasOwnProperty.call(attrs, attrName)) {
        throw new XmlError(XML_ERROR_CODES.XML_MALFORMED, `属性重复：${attrName}`, { position: attrStart });
      }
      attrs[attrName] = decodeEntities(rawValue, valueStart);
      j = valueEnd + 1;
    }
    if (!closed) {
      throw new XmlError(XML_ERROR_CODES.XML_MALFORMED, `标签未闭合：<${name}>`, { position: lt });
    }
    const node = makeElement(name, attrs);
    addNode(node);
    if (!selfClosing) {
      if (stack.length >= limits.maxDepth + 1) {
        throw new XmlError(XML_ERROR_CODES.XML_TOO_COMPLEX, 'XML 嵌套过深');
      }
      stack.push(node);
    }
    i = j;
  }

  if (stack.length !== 1) {
    throw new XmlError(XML_ERROR_CODES.XML_MALFORMED, `XML 标签未闭合：<${current().name}>`);
  }
  const roots = doc.children.filter((n) => n.type === 'element');
  if (roots.length !== 1) {
    throw new XmlError(XML_ERROR_CODES.XML_MALFORMED, 'XML 必须恰好有一个根元素');
  }
  return roots[0];
}

/* -------------------------------------------------------------------------- */
/* Tree helpers                                                               */
/* -------------------------------------------------------------------------- */

/** Element children of `node`; optionally filtered by local name. */
export function childElements(node, local) {
  const out = [];
  for (const child of node?.children ?? []) {
    if (child.type !== 'element') continue;
    if (local === undefined || child.local === local) out.push(child);
  }
  return out;
}

/** First element child with the given local name (or undefined). */
export function firstChild(node, local) {
  for (const child of node?.children ?? []) {
    if (child.type === 'element' && (local === undefined || child.local === local)) return child;
  }
  return undefined;
}

/** All descendant elements with the given local name, preorder, iterative. */
export function descendants(node, local) {
  const out = [];
  const stack = [...(node?.children ?? [])].reverse();
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur || cur.type !== 'element') continue;
    if (local === undefined || cur.local === local) out.push(cur);
    for (let k = cur.children.length - 1; k >= 0; k -= 1) {
      if (cur.children[k].type === 'element') stack.push(cur.children[k]);
    }
  }
  return out;
}

/** First descendant element with the given local name (preorder). */
export function firstDescendant(node, local) {
  const stack = [...(node?.children ?? [])].reverse();
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur || cur.type !== 'element') continue;
    if (cur.local === local) return cur;
    for (let k = cur.children.length - 1; k >= 0; k -= 1) {
      if (cur.children[k].type === 'element') stack.push(cur.children[k]);
    }
  }
  return undefined;
}

/**
 * Attribute lookup: exact qualified name first; if `name` has no prefix,
 * falls back to the first attribute whose local part matches.
 */
export function attr(node, name) {
  if (!node || !node.attrs) return undefined;
  if (Object.prototype.hasOwnProperty.call(node.attrs, name)) return node.attrs[name];
  if (!name.includes(':')) {
    for (const [key, value] of Object.entries(node.attrs)) {
      const colon = key.indexOf(':');
      if ((colon >= 0 ? key.slice(colon + 1) : key) === name) return value;
    }
  }
  return undefined;
}

/** Exact attribute lookup only (no local fallback). */
export function attrExact(node, name) {
  if (!node || !node.attrs) return undefined;
  return Object.prototype.hasOwnProperty.call(node.attrs, name) ? node.attrs[name] : undefined;
}

/** Concatenated text of all descendant text nodes (document order). */
export function textContent(node) {
  if (!node) return '';
  if (node.type === 'text') return node.value;
  let out = '';
  const stack = [{ node, index: 0 }];
  while (stack.length > 0) {
    const frame = stack[stack.length - 1];
    if (frame.index >= frame.node.children.length) {
      stack.pop();
      continue;
    }
    const child = frame.node.children[frame.index];
    frame.index += 1;
    if (child.type === 'text') out += child.value;
    else if (child.type === 'element') stack.push({ node: child, index: 0 });
  }
  return out;
}

/** Own text directly under `node` (children text nodes only). */
export function ownText(node) {
  let out = '';
  for (const child of node?.children ?? []) {
    if (child.type === 'text') out += child.value;
  }
  return out;
}

/** True when `node` has any element descendant with local name `local`. */
export function hasDescendant(node, local) {
  return firstDescendant(node, local) !== undefined;
}
