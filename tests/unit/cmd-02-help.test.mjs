// TEST-CMD-02: /materials fallback & help, per-command help, definition diagnostics (§5.1, §5.8).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { parseCommandLine, tryParseCommandLine } from '../../src/requirement/flags.js';
import { renderMaterialsHelp } from '../../src/requirement/card.js';
import { makeWs, cleanup, loadDefs } from './nl-helpers.mjs';

let ws;
let defs;

test.before(async () => {
  ws = makeWs();
  defs = await loadDefs(ws);
});
test.after(() => cleanup(ws));

test('TEST-CMD-02: bare /materials and /materials --help render help with commands, presets and diagnostics', () => {
  const bare = parseCommandLine('', { command: 'materials', defs });
  assert.equal(bare.help, true);
  const h = bare.helpText;
  assert.match(h, /\/materials 帮助/);
  assert.match(h, /可用命令/);
  assert.match(h, /\/materials <preset\|workflow>/);
  for (const cmd of ['digest-card', 'research-report', 'expand-brief', 'faithful-reconstruct', 'ppt2book', 'review-guide', 'review-handbook', 'open-book', 'general-refine']) {
    assert.ok(h.includes(`/${cmd}`), `help should list /${cmd}`);
  }
  for (const title of ['严格摘要卡', 'PPT→教材', '开卷资料', '复习手册/讲解', '通用自定义模板']) {
    assert.ok(h.includes(title), `help should list preset title ${title}`);
  }
  assert.match(h, /定义诊断/);
  assert.ok(h.includes('当前无定义诊断') || h.includes('DEF_'));

  const withHelp = parseCommandLine(' --help', { command: 'materials', defs });
  assert.equal(withHelp.help, true);
  assert.match(withHelp.helpText, /可用命令/);
});

test('TEST-CMD-02: /xxx --help lists flags, --set keys, defaults and examples', () => {
  const ppt = parseCommandLine(' --help', { command: 'ppt2book', defs });
  assert.equal(ppt.help, true);
  const h = ppt.helpText;
  assert.match(h, /\/ppt2book 帮助/);
  assert.match(h, /PPT→教材/);
  for (const flag of ['--mode', '--ops', '--format', '--structure', '--sources', '--accept', '--audience', '--language', '--min-chars', '--yes', '--set', '--help']) {
    assert.ok(h.includes(flag), `help should document ${flag}`);
  }
  for (const key of ['imageMode', 'depth', 'granularity', 'reqId', 'template']) {
    assert.ok(h.includes(key), `--set help should include ${key}`);
  }
  assert.match(h, /示例/);
  assert.ok(h.split('\n').filter((l) => /^\d+\. `\//.test(l)).length >= 2);
  assert.match(h, /slide-outline/);
  assert.match(h, /original/);

  const custom = parseCommandLine(' --help', { command: 'general-refine', defs });
  assert.equal(custom.help, true);
  const ch = custom.helpText;
  assert.match(ch, /通用自定义模板/);
  assert.ok(ch.includes('citationPolicy'));
  assert.ok(ch.includes('externalLinks'));
  assert.match(ch, /无（须 `--structure`/);
  assert.match(ch, /无默认/);

  const open = parseCommandLine(' --help', { command: 'open-book', defs });
  for (const key of ['questionTypes', 'toc', 'workDir', 'deliverablesDir', 'evidenceDir']) {
    assert.ok(open.helpText.includes(key), `open-book help should include ${key}`);
  }
});

test('TEST-CMD-02: unknown commands/presets and help on unknown target are explicit errors', () => {
  const badCmd = tryParseCommandLine(' --format md', { command: 'no-such-command', defs });
  assert.equal(badCmd.ok, false);
  assert.equal(badCmd.error.code, 'UNKNOWN_PRESET');
  assert.ok(badCmd.error.details.available.presets.includes('digest-card'));

  const badMat = tryParseCommandLine(' no-such-preset', { command: 'materials', defs });
  assert.equal(badMat.error.code, 'UNKNOWN_PRESET');
  assert.match(badMat.error.message, /可用预设/);

  const badHelp = tryParseCommandLine(' no-such-preset --help', { command: 'materials', defs });
  assert.equal(badHelp.ok, false);
  assert.equal(badHelp.error.code, 'UNKNOWN_PRESET');
});

test('TEST-CMD-02: diagnostics list invalid / shadowed / reserved-conflict definitions', async () => {
  // 1) a workspace with a broken preset definition
  const wsBad = makeWs([], 'mw-bad');
  try {
    fs.mkdirSync(path.join(wsBad, '.dsh', 'materials', 'presets'), { recursive: true });
    fs.writeFileSync(
      path.join(wsBad, '.dsh', 'materials', 'presets', 'broken.yaml'),
      ['schemaVersion: 2', 'kind: materials-workflow/preset', 'id: broken', 'title: 坏预设'].join('\n'),
      'utf8',
    );
    const badDefs = await loadDefs(wsBad);
    assert.equal(badDefs.ok, false);
    const help = parseCommandLine('', { command: 'materials', defs: badDefs }).helpText;
    assert.match(help, /DEF_SCHEMA/);
    assert.match(help, /无效定义/);
    assert.ok(help.includes('broken'));
  } finally {
    cleanup(wsBad);
  }

  // 2) shadowing (user + workspace same id) and reserved-command conflict
  const wsDiag = makeWs([], 'mw-diag');
  try {
    const validPreset = (command) =>
      [
        'schemaVersion: 2',
        'kind: materials-workflow/preset',
        'id: my-preset',
        'version: 0.2.0',
        'title: 我的自定义预设',
        'description: 测试用自定义预设',
        'workflow: general-refine',
        `commands: [${command}]`,
        'modes: [faithful]',
        'formats: [md]',
        'defaults:',
        '  mode: faithful',
        '  operations: [understand, organize]',
        '  deliverable:',
        '    format: md',
        '    structure: [概述]',
        '  sources:',
        '    dirs: [sources]',
        '  acceptance: [覆盖要点]',
      ].join('\n');
    fs.mkdirSync(path.join(wsDiag, '.dsh', 'materials', 'presets'), { recursive: true });
    fs.mkdirSync(path.join(wsDiag, 'home', '.dsh', 'materials', 'presets'), { recursive: true });
    fs.writeFileSync(path.join(wsDiag, '.dsh', 'materials', 'presets', 'my-preset.yaml'), validPreset('my-preset'), 'utf8');
    fs.writeFileSync(path.join(wsDiag, 'home', '.dsh', 'materials', 'presets', 'my-preset.yaml'), validPreset('my-preset'), 'utf8');
    // a second workspace preset whose command conflicts with a reserved DSH command
    fs.writeFileSync(
      path.join(wsDiag, '.dsh', 'materials', 'presets', 'reserved-cmd.yaml'),
      validPreset('plan').replace('id: my-preset', 'id: reserved-cmd').replace('title: 我的自定义预设', 'title: 保留名冲突预设'),
      'utf8',
    );
    const diagDefs = await loadDefs(wsDiag);
    const help = parseCommandLine('', { command: 'materials', defs: diagDefs }).helpText;
    assert.ok(help.includes('my-preset'), 'custom preset should be listed');
    assert.match(help, /被遮蔽定义/);
    assert.ok(help.includes('my-preset'));
    assert.match(help, /DEF_COMMAND_RESERVED/);
    assert.ok(help.includes('plan'));
    assert.match(help, /保留名冲突预设/);
    assert.match(help, /\/my-preset/);

    // /materials my-preset still resolves the custom preset (fallback always available)
    const parsed = parseCommandLine(' my-preset --sources sources --format md', { command: 'materials', defs: diagDefs });
    assert.equal(parsed.preset, 'my-preset');
    assert.equal(parsed.workflow, 'general-refine');
  } finally {
    cleanup(wsDiag);
  }
});

test('TEST-CMD-02: renderMaterialsHelp formats invalid/shadowed/commandShadowed records', () => {
  const fake = {
    presets: { p1: { id: 'p1', title: '预设一', workflow: 'w1', modes: ['faithful'], formats: ['md'] } },
    workflows: {},
    commands: {},
    diagnostics: [{ severity: 'error', code: 'DEF_SCHEMA', scope: 'workspace', message: '字段 x 缺失' }],
    resolution: {
      invalid: [{ kind: 'preset', id: 'bad', scope: 'workspace', file: 'bad.yaml', reason: 'DEF_SCHEMA' }],
      shadowed: [{ kind: 'preset', id: 'p1', scope: 'user', file: 'u.yaml', shadowedBy: { scope: 'workspace', file: 'w.yaml' } }],
      commandShadowed: [{ command: 'dup', scope: 'workspace', shadowedBy: { scope: 'user' }, reason: '同名冲突' }],
    },
  };
  const h = renderMaterialsHelp(fake);
  assert.match(h, /\[DEF_SCHEMA\]/);
  assert.match(h, /无效定义：preset `bad`/);
  assert.match(h, /被遮蔽定义：preset `p1`/);
  assert.match(h, /命令遮蔽\/冲突：`\/dup`/);
  assert.ok(h.includes('预设一'));
});
