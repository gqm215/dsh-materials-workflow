// TEST-CMD-01: tokenizer/EBNF + /materials positional + error codes (§5.2).
import test from 'node:test';
import assert from 'node:assert/strict';

import { parseCommandLine, tryParseCommandLine } from '../../src/requirement/flags.js';
import { makeWs, cleanup, loadDefs } from './nl-helpers.mjs';

let ws;
let defs;

test.before(async () => {
  ws = makeWs();
  defs = await loadDefs(ws);
});
test.after(() => cleanup(ws));

function errCode(command, rawInput) {
  const res = tryParseCommandLine(rawInput, { command, defs });
  assert.equal(res.ok, false, `expected parse error for ${JSON.stringify(rawInput)}`);
  return res.error;
}

test('TEST-CMD-01: quotes, escapes, \\, in lists and --flag=value', () => {
  const p = parseCommandLine(' --audience "研究生 一年级" --language zh-CN --structure a\\,b,c --accept "覆盖 要点,来源可查"', { command: 'ppt2book', defs });
  assert.equal(p.ok, true);
  assert.equal(p.flags.audience, '研究生 一年级');
  assert.equal(p.flags.language, 'zh-CN');
  assert.deepEqual(p.flags.structure, ['a,b', 'c']);
  assert.deepEqual(p.flags.acceptance, [
    { id: 'A1', text: '覆盖 要点', verify: 'deliverable' },
    { id: 'A2', text: '来源可查', verify: 'deliverable' },
  ]);
  assert.equal(p.provenance['deliverable.structure'].source, 'flag');
  assert.equal(p.provenance['deliverable.structure'].detail, '--structure');
  assert.equal(p.provenance['deliverable.structureSource'].detail, '--structure');
  assert.deepEqual(p.fields['deliverable.structure'], ['a,b', 'c']);
  assert.equal(p.fields['deliverable.structureSource'], 'explicit');
  assert.deepEqual(p.fields.acceptance.map((a) => a.id), ['A1', 'A2']);

  const single = parseCommandLine(" --audience '研究生' --ops understand,organize", { command: 'ppt2book', defs });
  assert.equal(single.flags.audience, '研究生');
  assert.deepEqual(single.flags.operations, ['understand', 'organize']);

  const eq = parseCommandLine(' --mode=faithful --format=md --sources=slides --ops=refine,understand --min-chars=3000', { command: 'ppt2book', defs });
  assert.equal(eq.flags.mode, 'faithful');
  assert.equal(eq.flags.format, 'md');
  assert.deepEqual(eq.flags.sources, ['slides']);
  assert.deepEqual(eq.flags.operations, ['understand', 'refine']);
  assert.equal(eq.flags.minChars, 3000);
  assert.deepEqual(eq.fields.operations, ['understand', 'refine']);
  assert.equal(eq.provenance.mode.detail, '--mode');
  assert.equal(eq.provenance['deliverable.format'].detail, '--format');
  assert.equal(eq.provenance['sources.dirs'].detail, '--sources');
  assert.equal(eq.provenance['deliverable.minChars'].detail, '--min-chars');

  // values that begin with -- may be passed via = or quotes
  const dashEq = parseCommandLine(' --audience=--weird', { command: 'digest-card', defs });
  assert.equal(dashEq.flags.audience, '--weird');
  const dashQuoted = parseCommandLine(' --audience "--weird"', { command: 'digest-card', defs });
  assert.equal(dashQuoted.flags.audience, '--weird');
  const dashMissing = errCode('digest-card', ' --audience --weird');
  assert.equal(dashMissing.code, 'FLAG_VALUE_MISSING');
  assert.equal(dashMissing.details.flag, '--audience');

  // escaped space in an unquoted token keeps one item; backslash before non-escapable char is literal
  const escSpace = parseCommandLine(' --audience 研究\\ 生 --sources slides', { command: 'digest-card', defs });
  assert.equal(escSpace.flags.audience, '研究 生');
});

test('TEST-CMD-01: -- terminator; first non-flag token; NL raw text preserved (incl. --yes/newlines)', () => {
  const raw = ' --yes -- 你好 --yes\n第二行  --format md';
  const p = parseCommandLine(raw, { command: 'ppt2book', defs });
  assert.equal(p.yes, true);
  assert.equal(p.flags.format, undefined);
  assert.equal(p.nl, ' 你好 --yes\n第二行  --format md');
  assert.equal(p.nlOffset, raw.indexOf(' 你好'));
  assert.equal(p.flags.structure, undefined);

  const firstNonFlag = parseCommandLine(' --yes 你好 --format md --mode faithful', { command: 'ppt2book', defs });
  assert.equal(firstNonFlag.yes, true);
  assert.equal(firstNonFlag.nl, '你好 --format md --mode faithful');
  assert.equal(firstNonFlag.flags.format, undefined);
  assert.equal(firstNonFlag.flags.mode, undefined);

  const multiline = parseCommandLine(' --format md\n把 slides\n做成教材 --yes', { command: 'ppt2book', defs });
  assert.equal(multiline.nl, '把 slides\n做成教材 --yes');
  assert.equal(multiline.yes, false);

  const quotedNl = parseCommandLine(' --yes "原样" 保留 --x', { command: 'ppt2book', defs });
  assert.equal(quotedNl.nl, '"原样" 保留 --x');

  // single dash is not a flag → NL starts there
  const singleDash = parseCommandLine(' -x 你好', { command: 'ppt2book', defs });
  assert.equal(singleDash.nl, '-x 你好');
  assert.equal(singleDash.yes, false);

  // NL after flags in /materials positional form
  const mat = parseCommandLine(' ppt2book --sources slides 把 slides 整理成教材 --yes', { command: 'materials', defs });
  assert.equal(mat.presetRef, 'ppt2book');
  assert.equal(mat.nl, '把 slides 整理成教材 --yes');
  assert.equal(mat.yes, false);
});

test('TEST-CMD-01: /materials positional preset/workflow special case', () => {
  const p = parseCommandLine(' ppt2book --format md', { command: 'materials', defs });
  assert.equal(p.preset, 'ppt2book');
  assert.equal(p.workflow, 'faithful-reconstruct');
  assert.equal(p.presetRef, 'ppt2book');
  assert.equal(p.command, 'materials');
  assert.equal(p.fields['deliverable.format'], 'md');

  const wf = parseCommandLine(' general-refine', { command: 'materials', defs });
  assert.equal(wf.preset, 'custom-template');
  assert.equal(wf.workflow, 'general-refine');

  const quoted = parseCommandLine(' "ppt2book" --format md', { command: 'materials', defs });
  assert.equal(quoted.preset, 'ppt2book');

  // first positional starting with -- (other than --help) → PRESET_REQUIRED
  const missing = errCode('materials', ' --format md');
  assert.equal(missing.code, 'PRESET_REQUIRED');
  const missing2 = errCode('materials', ' --yes');
  assert.equal(missing2.code, 'PRESET_REQUIRED');

  // bare /materials and --help → help
  const bare = parseCommandLine('', { command: 'materials', defs });
  assert.equal(bare.help, true);
  assert.match(bare.helpText, /\/materials 帮助/);
  const help = parseCommandLine(' --help', { command: 'materials', defs });
  assert.equal(help.help, true);
});

test('TEST-CMD-01: syntax/lexical error codes (unclosed quote, missing value, unknown, duplicate, empty list item)', () => {
  const unclosed = errCode('ppt2book', ' --audience "未闭合');
  assert.equal(unclosed.code, 'UNCLOSED_QUOTE');
  const unclosedSingle = errCode('ppt2book', " --audience '未闭合");
  assert.equal(unclosedSingle.code, 'UNCLOSED_QUOTE');

  assert.equal(errCode('ppt2book', ' --mode').code, 'FLAG_VALUE_MISSING');
  assert.equal(errCode('ppt2book', ' --mode --yes').code, 'FLAG_VALUE_MISSING');
  assert.equal(errCode('ppt2book', ' --sources').code, 'FLAG_VALUE_MISSING');
  assert.equal(errCode('ppt2book', ' --set').code, 'FLAG_VALUE_MISSING');

  const unknown = errCode('ppt2book', ' --bogus value');
  assert.equal(unknown.code, 'UNKNOWN_FLAG');
  assert.equal(unknown.details.flag, '--bogus');
  assert.ok(unknown.details.supported.includes('--mode'));
  assert.ok(unknown.details.supported.includes('--set'));
  assert.match(unknown.hint, /用法：\/ppt2book/);

  const dup = errCode('ppt2book', ' --mode faithful --mode faithful');
  assert.equal(dup.code, 'DUPLICATE_FLAG');
  assert.equal(dup.details.flag, '--mode');
  assert.equal(errCode('ppt2book', ' --yes --yes').code, 'DUPLICATE_FLAG');
  assert.equal(errCode('ppt2book', ' --help --help').code, 'DUPLICATE_FLAG');
  assert.equal(errCode('ppt2book', ' --yes=true').code, 'INVALID_FLAG_VALUE');

  assert.equal(errCode('ppt2book', ' --ops understand,').code, 'EMPTY_LIST_ITEM');
  assert.equal(errCode('ppt2book', ' --ops ,understand').code, 'EMPTY_LIST_ITEM');
  assert.equal(errCode('ppt2book', ' --structure ""').code, 'EMPTY_LIST_ITEM');
  assert.equal(errCode('ppt2book', ' --accept "a,,b"').code, 'EMPTY_LIST_ITEM');

  // error messages are Chinese and carry the stable code + usage hint
  const e = errCode('ppt2book', ' --format nope');
  assert.equal(e.code, 'INVALID_FLAG_VALUE');
  assert.match(e.message, /[\u4e00-\u9fff]/);
  assert.ok(Array.isArray(e.details.allowed));
  assert.ok(e.hint.includes('--format'));
});

test('TEST-CMD-01: /materials unknown preset/workflow error lists available definitions', () => {
  const res = tryParseCommandLine(' nosuch --format md', { command: 'materials', defs });
  assert.equal(res.ok, false);
  assert.equal(res.error.code, 'UNKNOWN_PRESET');
  assert.ok(res.error.details.available.presets.includes('ppt2book'));
  assert.ok(res.error.details.available.workflows.includes('general-refine'));
  assert.match(res.error.message, /可用预设/);
});

test('TEST-CMD-01: parseCommandLine also accepts the (rawInput, command, ctx) calling convention', () => {
  const p = parseCommandLine(' --format md --ops understand,organize --sources sources', 'ppt2book', { defs });
  assert.equal(p.command, 'ppt2book');
  assert.equal(p.preset, 'ppt2book');
  assert.equal(p.workflow, 'faithful-reconstruct');
  assert.equal(p.flags.format, 'md');
  const m = parseCommandLine(' general-refine --format md', 'materials', { defs });
  assert.equal(m.preset, 'custom-template');
  assert.equal(m.presetRef, 'general-refine');
});
