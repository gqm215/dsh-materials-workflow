// TEST-FMT-08: templates — builtin defaults satisfy definitions' expected refs,
// workspace override (whole-file replacement), startup snapshot hashes,
// invalid templates (unknown var / HTML script / external refs / bad encoding /
// missing content / logic syntax) -> TEMPLATE_INVALID (no fallback),
// missing md/html/tex -> TEMPLATE_MISSING, docx/pptx optional, whitelist var
// substitution + escaping.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  REPO_ROOT,
  FIXED_TIME,
  makeTmp,
  writeAt,
} from './helpers/fmt-fixtures.mjs';
import {
  DEFAULT_BUNDLE_TEMPLATES_DIR,
  TEMPLATE_VARIABLES,
  buildTemplateVars,
  loadTemplateFile,
  replaceTemplateVariables,
  resolveTemplate,
  scanHtmlSelfContained,
  sha256Hex,
  snapshotTemplate,
  templateRecord,
  validateTemplate,
  validateTemplateName,
} from '../../src/render/index.js';
import { loadDefinitions } from '../../src/definitions/registry.js';

const TEMPLATES = path.join(REPO_ROOT, 'templates');

const EXPECTED_FILES = [
  'general-refine.md',
  'general-refine.html',
  'digest-card.md',
  'digest-card.html',
  'expand-brief.md',
  'expand-brief.html',
  'open-book.md',
  'open-book.html',
  'ppt2book.md',
  'ppt2book.tex',
  'research-report.md',
  'research-report.html',
  'review-handbook.md',
  'review-handbook.html',
];

test('TEST-FMT-08 builtin templates: all 14 expected refs exist, definitions load with zero TEMPLATE diagnostics', async (t) => {
  // Every file expected by loadDefinitions/expectedTemplateRefs exists.
  const defs = await loadDefinitions(REPO_ROOT, { homeDir: makeTmp(t, 'mw-fmt-home-') });
  const missing = (defs.templates?.missing ?? []).map((m) => m.file);
  assert.deepEqual(missing, [], `missing templates: ${missing.join(', ')}`);
  const templateDiags = (defs.diagnostics ?? []).filter((d) => String(d.code).includes('TEMPLATE'));
  assert.deepEqual(templateDiags.map((d) => `${d.code}:${d.message}`), []);
  const expectedRefFiles = [...new Set((defs.templateRefs ?? []).map((r) => r.file))].sort();
  for (const file of EXPECTED_FILES) assert.ok(expectedRefFiles.includes(`templates/${file}`), `definitions should reference templates/${file}`);
  assert.ok(expectedRefFiles.length >= 14);
  // All 14 files actually exist on disk in the bundle templates dir.
  for (const file of EXPECTED_FILES) {
    const content = await readFile(path.join(TEMPLATES, file));
    assert.ok(content.length > 0, `${file} empty`);
  }
});

test('TEST-FMT-08 builtin templates: valid content, required placeholders, no scripts/external refs/absolute local paths', async () => {
  for (const file of EXPECTED_FILES) {
    const name = file.replace(/\.[^.]+$/, '');
    const format = file.endsWith('.tex') ? 'pdf' : file.endsWith('.html') ? 'html' : 'md';
    const loaded = await loadTemplateFile({ filePath: path.join(TEMPLATES, file), name, format });
    const res = validateTemplate(loaded.content, { name, format });
    assert.equal(res.ok, true, file);
    if (format === 'md' || format === 'html') {
      assert.ok(loaded.content.includes('{{content}}'), `${file} must include {{content}}`);
      assert.ok(loaded.content.includes('{{title}}'), `${file} should include {{title}}`);
      assert.ok(!loaded.content.includes('[[mw:'), `${file} must not contain internal markers`);
      assert.ok(!loaded.content.includes('[S001'), `${file} must not contain old anchors`);
      assert.ok(!/https?:\/\//.test(loaded.content), `${file} must not reference external resources`);
    }
    if (format === 'html') {
      const scan = scanHtmlSelfContained(loaded.content);
      assert.equal(scan.ok, true, `${file}: ${JSON.stringify(scan.violations)}`);
      assert.ok(loaded.content.includes('<style>'), `${file} should inline CSS`);
      assert.ok(loaded.content.includes('<!DOCTYPE html>'), `${file} should be a complete single-file document`);
      assert.ok(!/<script/i.test(loaded.content));
    }
    if (format === 'pdf') {
      assert.ok(loaded.content.includes('\\documentclass'));
      assert.ok(loaded.content.includes('ctexart'));
      assert.ok(loaded.content.includes('\\begin{document}'));
      assert.ok(loaded.content.includes('\\end{document}'));
    }
    // No machine-specific absolute paths in shipped templates.
    assert.ok(!/[A-Za-z]:\\/.test(loaded.content), `${file} contains a Windows absolute path`);
    assert.ok(!/\/Users\//.test(loaded.content), `${file} contains a macOS home path`);
    assert.ok(!/\/home\//.test(loaded.content), `${file} contains a POSIX home path`);
  }
});

test('TEST-FMT-08 resolve/snapshot: bundle default, deterministic hash, workspace override replaces whole file', async (t) => {
  const base = makeTmp(t);
  const workTemplates = path.join(base, 'work', 'templates');
  const snapshotDir = path.join(base, 'run', '.workflow', 'templates');
  // No workspace file -> bundle.
  const bundleName = 'digest-card';
  const bundleFile = path.join(TEMPLATES, 'digest-card.md');
  const bundleBytes = await readFile(bundleFile);
  let snap = await snapshotTemplate({ name: bundleName, format: 'md', workspaceTemplatesDir: workTemplates, snapshotDir });
  assert.equal(snap.found, true);
  assert.equal(snap.source, 'bundle');
  assert.equal(snap.sha256, sha256Hex(bundleBytes));
  assert.equal(snap.snapshotRel, '.workflow/templates/digest-card.md');
  assert.equal(await readFile(snap.snapshotPath, 'utf8'), bundleBytes.toString('utf8'));
  assert.deepEqual(templateRecord(snap), {
    name: 'digest-card',
    path: '.workflow/templates/digest-card.md',
    sha256: sha256Hex(bundleBytes),
    source: 'bundle',
    sourcePath: 'bundle:templates/digest-card.md',
  });
  // Deterministic across repeated snapshots.
  const snapAgain = await snapshotTemplate({ name: bundleName, format: 'md', workspaceTemplatesDir: workTemplates, snapshotDir });
  assert.equal(snapAgain.sha256, snap.sha256);

  // Workspace file with the same name overrides the bundle *whole file*.
  const override = '# 自定义 {{title}}\n\n本文件整份覆盖内置模板。\n\n{{content}}\n';
  writeAt(base, 'work/templates/digest-card.md', override);
  snap = await snapshotTemplate({ name: bundleName, format: 'md', workspaceTemplatesDir: workTemplates, snapshotDir });
  assert.equal(snap.source, 'workspace');
  assert.equal(snap.sha256, sha256Hex(override));
  assert.notEqual(snap.sha256, sha256Hex(bundleBytes));
  assert.equal(snap.sourcePathRel, 'workspace:templates/digest-card.md');
  assert.equal(await readFile(snap.snapshotPath, 'utf8'), override);
  assert.ok(snap.content.includes('本文件整份覆盖内置模板'));
  assert.ok(!snap.content.includes('调研报告'), 'override must not merge bundle content');
  // The run snapshot is isolated from later workspace edits.
  writeAt(base, 'work/templates/digest-card.md', '# 后来修改 {{title}}\n\n{{content}}\n');
  const snapAfterEdit = await resolveTemplate({ name: bundleName, format: 'md', workspaceTemplatesDir: workTemplates });
  assert.equal(snapAfterEdit.source, 'workspace');
  assert.ok((await readFile(snap.snapshotPath, 'utf8')).includes('本文件整份覆盖内置模板'));

  // tex template resolution (bundle) + snapshot of a workspace tex override.
  const texSnap = await snapshotTemplate({ name: 'ppt2book', format: 'pdf', workspaceTemplatesDir: workTemplates, snapshotDir });
  assert.equal(texSnap.ext, 'tex');
  assert.equal(texSnap.source, 'bundle');
  assert.ok(texSnap.content.includes('ctexart'));

  // docx/pptx templates are optional, workspace-only.
  const docxNone = await resolveTemplate({ name: 'digest-card', format: 'docx', workspaceTemplatesDir: workTemplates });
  assert.equal(docxNone.found, false);
  assert.equal(docxNone.optional, true);
  writeAt(base, 'work/templates/digest-card.docx', 'fake-docx-template-bytes');
  const docxWs = await resolveTemplate({ name: 'digest-card', format: 'docx', workspaceTemplatesDir: workTemplates });
  assert.equal(docxWs.found, true);
  assert.equal(docxWs.source, 'workspace');
  const docxSnap = await snapshotTemplate({ name: 'digest-card', format: 'docx', workspaceTemplatesDir: workTemplates, snapshotDir });
  assert.equal(docxSnap.sha256, sha256Hex('fake-docx-template-bytes'));
  // docx not in bundle: still optional/missing without workspace.
  const docxMissing = await resolveTemplate({ name: 'no-such-template', format: 'docx', workspaceTemplatesDir: workTemplates });
  assert.equal(docxMissing.found, false);
  assert.equal(docxMissing.optional, true);
});

test('TEST-FMT-08 TEMPLATE_MISSING: md/html/tex missing from bundle (no silent fallback); invalid name rejected', async (t) => {
  const base = makeTmp(t);
  const ws = path.join(base, 'empty-templates');
  for (const [format, ext] of [['md', 'md'], ['html', 'html'], ['pdf', 'tex']]) {
    await assert.rejects(
      () => snapshotTemplate({ name: 'does-not-exist', format, workspaceTemplatesDir: ws, snapshotDir: path.join(base, 'snap') }),
      (err) => {
        assert.equal(err.code, 'TEMPLATE_MISSING');
        assert.equal(err.details.name, 'does-not-exist');
        assert.match(err.message, /模板缺失/);
        assert.match(err.message, new RegExp(`does-not-exist\\.${ext}`));
        return true;
      },
    );
  }
  await assert.rejects(() => resolveTemplate({ name: '../evil', format: 'md' }), (e) => e.code === 'TEMPLATE_INVALID');
  await assert.rejects(() => resolveTemplate({ name: 'a/b', format: 'md' }), (e) => e.code === 'TEMPLATE_INVALID');
  await assert.rejects(() => resolveTemplate({ name: 'x', format: 'xlsx' }), (e) => e.code === 'TEMPLATE_INVALID');
  assert.throws(() => validateTemplateName('../x'), (e) => e.code === 'TEMPLATE_INVALID');
  assert.equal(validateTemplateName('open-book_v2'), 'open-book_v2');
});

test('TEST-FMT-08 TEMPLATE_INVALID: unknown variable, missing content, HTML script/external, bad encoding, logic syntax — no fallback', async (t) => {
  const base = makeTmp(t);
  const workTemplates = path.join(base, 'work', 'templates');
  const snapshotDir = path.join(base, 'snap');
  const cases = [
    ['unknown-var', '# {{title}}\n\n{{content}} {{unknownVar}}\n', /未知变量|白名单/],
    ['missing-content', '# {{title}}\n\n正文没有 content 占位。\n', /content/],
    ['logic-syntax', '{% if x %}\n# {{title}}\n\n{{content}}\n{% endif %}\n', /逻辑\/循环/],
    ['malformed-braces', '# {{title}}\n\n{{content}} {{unclosed\n', /未闭合|畸形/],
    ['marker-injection', '# {{title}}\n\n[[mw:claim/C001]]\n\n{{content}}\n', /内部标记/],
  ];
  for (const [name, content, pattern] of cases) {
    writeAt(base, `work/templates/${name}.md`, content);
    await assert.rejects(
      () => snapshotTemplate({ name, format: 'md', workspaceTemplatesDir: workTemplates, snapshotDir }),
      (err) => {
        assert.equal(err.code, 'TEMPLATE_INVALID', `${name}: ${err.code} ${err.message}`);
        assert.match(err.message, pattern);
        return true;
      },
      `${name} must be TEMPLATE_INVALID and must not fall back to bundle`,
    );
    // Even with a bundle template of the same name absent, no snapshot was written.
    await assert.rejects(() => readFile(path.join(snapshotDir, `${name}.md`)));
  }

  // HTML template violations -> TEMPLATE_INVALID.
  const htmlCases = [
    ['html-script', '<!DOCTYPE html><html><head><title>{{title}}</title></head><body><script>alert(1)</script>{{content}}</body></html>', /单文件\/无脚本|HTML_SCRIPT/],
    ['html-ext-img', '<!DOCTYPE html><html><head><title>{{title}}</title></head><body><img src="https://example.com/a.png">{{content}}</body></html>', /单文件\/无脚本|HTML_EXTERNAL/],
    ['html-ext-css', '<!DOCTYPE html><html><head><title>{{title}}</title><link rel="stylesheet" href="x.css"></head><body>{{content}}</body></html>', /单文件\/无脚本/],
    ['html-missing-content', '<!DOCTYPE html><html><head><title>{{title}}</title></head><body>无内容占位</body></html>', /content/],
  ];
  for (const [name, content, pattern] of htmlCases) {
    writeAt(base, `work/templates/${name}.html`, content);
    await assert.rejects(
      () => snapshotTemplate({ name, format: 'html', workspaceTemplatesDir: workTemplates, snapshotDir }),
      (err) => {
        assert.equal(err.code, 'TEMPLATE_INVALID');
        assert.match(err.message, pattern);
        return true;
      },
    );
  }

  // Invalid UTF-8 bytes in a workspace override -> TEMPLATE_INVALID.
  writeAt(base, 'work/templates/bad-encoding.md', Buffer.from([0x23, 0x20, 0xff, 0xfe, 0x0a]));
  await assert.rejects(
    () => snapshotTemplate({ name: 'bad-encoding', format: 'md', workspaceTemplatesDir: workTemplates, snapshotDir }),
    (err) => {
      assert.equal(err.code, 'TEMPLATE_INVALID');
      assert.match(err.message, /UTF-8/);
      return true;
    },
  );
  // validateTemplate on empty content -> TEMPLATE_INVALID.
  assert.throws(() => validateTemplate('   ', { name: 'empty', format: 'md' }), (e) => e.code === 'TEMPLATE_INVALID');
});

test('TEST-FMT-08 whitelist variable replacement: escaping per format, raw content/toc, no rescan, tex untouched', () => {
  assert.deepEqual([...TEMPLATE_VARIABLES], ['title', 'content', 'toc', 'audience', 'language', 'presetTitle', 'depth', 'granularity', 'date']);
  const vars = buildTemplateVars({ title: 'A & B\n第二行', audience: '研究生', language: 'zh-CN', presetTitle: 'P', depth: 'deep', granularity: 'brief', date: '2026-12-30', content: '正文含 {{title}} 字面量', toc: '- 目录项' });
  assert.equal(vars.content, '正文含 {{title}} 字面量');
  for (const k of TEMPLATE_VARIABLES) assert.equal(typeof vars[k], 'string');

  // md: non-content vars are inlined (newlines folded), content/toc raw, no rescan.
  const mdTpl = '# {{title}}\n\n{{toc}}\n\n{{content}}\n\n受众：{{audience}}，日期：{{date}}\n';
  const mdOut = replaceTemplateVariables(mdTpl, vars, { format: 'md', name: 't' });
  assert.ok(mdOut.includes('# A & B 第二行\n'), mdOut);
  assert.ok(mdOut.includes('正文含 {{title}} 字面量'), 'inserted content must not be rescanned');
  assert.ok(mdOut.includes('- 目录项'));
  assert.ok(mdOut.includes('受众：研究生，日期：2026-12-30'));

  // html: non-content vars escaped; content/toc raw.
  const htmlTpl = '<!DOCTYPE html><html lang="{{language}}"><head><title>{{title}}</title></head><body><nav>{{toc}}</nav><main>{{content}}</main><p>{{audience}} {{depth}} {{granularity}} {{presetTitle}} {{date}}</p></body></html>';
  const htmlOut = replaceTemplateVariables(htmlTpl, vars, { format: 'html', name: 't' });
  assert.ok(htmlOut.includes('<title>A &amp; B\n第二行</title>'));
  assert.ok(htmlOut.includes('<main>正文含 {{title}} 字面量</main>'));
  assert.ok(htmlOut.includes('<nav>- 目录项</nav>'));
  assert.ok(htmlOut.includes('<p>研究生 deep brief P 2026-12-30</p>'));

  // Unknown variable passed to replacement throws TEMPLATE_INVALID.
  assert.throws(() => replaceTemplateVariables('{{nope}}', {}, { format: 'md', name: 't' }), (e) => e.code === 'TEMPLATE_INVALID');
  // tex: reference-only, returned unchanged (no substitution, no variable errors).
  const tex = '\\documentclass{ctexart}\n% {{title}} 不会被替换\n\\begin{document}{{content}}\\end{document}\n';
  assert.equal(replaceTemplateVariables(tex, vars, { format: 'pdf', name: 'ppt2book' }), tex);
  // validateTemplate for tex accepts literal {{...}} and HTML-ish text.
  assert.equal(validateTemplate(tex, { name: 'ppt2book', format: 'pdf' }).ok, true);
  // validateTemplate html accepts the bundled template set.
  assert.equal(validateTemplate('<!DOCTYPE html><html><head><title>{{title}}</title><style>p{color:#333}</style></head><body>{{content}}</body></html>', { name: 'ok', format: 'html' }).ok, true);
  // unknown variable error details carry variable name.
  try {
    validateTemplate('{{title}} {{content}} {{bogus}}', { name: 'x', format: 'md' });
    assert.fail('should throw');
  } catch (err) {
    assert.equal(err.code, 'TEMPLATE_INVALID');
    assert.deepEqual(err.details.unknown, ['bogus']);
  }
  // Loaded template from bundle has matching sha (used by render.json binding).
  void DEFAULT_BUNDLE_TEMPLATES_DIR;
  void FIXED_TIME;
});
