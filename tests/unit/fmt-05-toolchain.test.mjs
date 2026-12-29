// TEST-FMT-10 (and related REQ-FMT-08): toolchain preflight capability matrix,
// blockers (xelatex for faithful pdf; office for docx/pptx/pdf-office),
// warnings (OCR language packs, pdftotext), toolchain.json shape; probes via
// injected fakes (real probes gated by MATERIALS_REAL_TOOLS=1).
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  assertPreflight,
  capabilityMatrix,
  preflightToolchain,
  probeOffice,
  probePdftotext,
  probeTesseract,
  probeXelatex,
  requireToolchain,
  requiredOcrLangs,
} from '../../src/render/index.js';
import { FIXED_TIME, fakeSpawn } from './helpers/fmt-fixtures.mjs';

const PPT2BOOK = {
  id: 'ppt2book',
  workflow: 'faithful-reconstruct',
  formats: ['pdf', 'md'],
  defaults: { deliverable: { format: 'pdf' } },
};
const RESEARCH = {
  id: 'research-report',
  workflow: 'general-refine',
  formats: ['md', 'docx', 'pdf', 'html'],
  defaults: { deliverable: { format: 'docx' } },
};
const OPEN_BOOK = {
  id: 'open-book',
  workflow: 'review-guide',
  formats: ['html', 'md', 'docx', 'pdf'],
  defaults: { deliverable: { format: 'html' } },
};
const FAITHFUL_WF = { id: 'faithful-reconstruct', render: { pdf: 'latex' } };
const GENERAL_WF = { id: 'general-refine', render: { md: 'builtin' } };

function goodXelatex(runSmoke) {
  return { found: true, version: 'XeTeX 3.141592653-2.6-0.999996', path: 'xelatex', ctex: true, xecjk: true, smoke: runSmoke ? 'pass' : 'skipped' };
}
function goodProbes(over = {}) {
  return {
    xelatex: ({ runSmoke } = {}) => goodXelatex(Boolean(runSmoke)),
    tesseract: ({ language } = {}) => ({
      found: true,
      version: '5.3.0',
      langs: ['eng', 'chi_sim', 'chi_tra', 'osd'],
      requiredLangs: requiredOcrLangs(language ?? 'zh-CN'),
      missingLangs: [],
    }),
    pdftotext: () => ({ found: true, version: '24.02.0' }),
    office: () => ({ status: 'present', detail: 'fake host probe' }),
    ...over,
  };
}

test('TEST-FMT-10 preflight: all tools present -> ok, no blockers/warnings, toolchain.json shape', async () => {
  const pf = await preflightToolchain({
    format: 'md',
    workflow: FAITHFUL_WF,
    workflowId: 'faithful-reconstruct',
    preset: { ...PPT2BOOK, defaults: { deliverable: { format: 'md' } } },
    presetId: 'ppt2book',
    probes: goodProbes(),
    now: FIXED_TIME,
    env: { DSH_VERSION: '0.4.0-rc.1' },
  });
  assert.equal(pf.ok, true);
  assert.deepEqual(pf.blockers, []);
  assert.deepEqual(pf.warnings, []);
  assert.equal(pf.checkedAt, FIXED_TIME);
  assert.equal(pf.env.platform, process.platform);
  assert.equal(pf.env.node, process.version);
  assert.equal(pf.env.dshVersion, '0.4.0-rc.1');
  assert.equal(pf.tools.xelatex.found, true);
  assert.equal(pf.tools.xelatex.ctex, true);
  assert.equal(pf.tools.xelatex.xecjk, true);
  assert.equal(pf.tools.xelatex.smoke, 'skipped'); // md run does not need the smoke compile
  assert.equal(pf.tools.xelatex.requiredFor.length, 0);
  assert.equal(pf.tools.tesseract.found, true);
  assert.deepEqual(pf.tools.tesseract.missingLangs, []);
  assert.equal(pf.tools.pdftotext.found, true);
  assert.equal(pf.tools.office.status, 'present');
  assert.equal(pf.requirements.adapter, 'builtin-md');
  assert.equal(pf.requirements.xelatex, false);
  assert.equal(pf.requirements.office, false);
  assert.deepEqual(pf.requirements.fallbackFormats, ['md']);
  // JSON round-trip (written to 00_intake/toolchain.json by the engine).
  assert.deepEqual(JSON.parse(JSON.stringify(pf)), pf);
  // assertPreflight passes.
  assert.equal(assertPreflight(pf), pf);
});

test('TEST-FMT-10 preflight: xelatex missing / no ctex / smoke fail blocks ppt2book pdf with --format md escape', async () => {
  const base = { format: 'pdf', workflow: FAITHFUL_WF, workflowId: 'faithful-reconstruct', preset: PPT2BOOK, presetId: 'ppt2book', now: FIXED_TIME };

  // missing xelatex
  let pf = await preflightToolchain({ ...base, probes: goodProbes({ xelatex: () => ({ found: false, version: null, path: null, ctex: false, xecjk: false, smoke: 'skipped' }) }) });
  assert.equal(pf.ok, false);
  assert.equal(pf.tools.xelatex.found, false);
  assert.equal(pf.tools.xelatex.blocking, true);
  const b = pf.blockers[0];
  assert.equal(b.code, 'TOOLCHAIN_MISSING');
  assert.equal(b.tool, 'xelatex');
  assert.equal(b.format, 'pdf');
  assert.match(b.hint, /--format md/);
  assert.throws(() => assertPreflight(pf), (e) => e.code === 'TOOLCHAIN_MISSING' && /xelatex/.test(e.message));
  await assert.rejects(() => requireToolchain({ ...base, probes: goodProbes({ xelatex: () => ({ found: false, ctex: false, xecjk: false }) }) }), (e) => e.code === 'TOOLCHAIN_MISSING');

  // xelatex found, ctex missing
  pf = await preflightToolchain({ ...base, probes: goodProbes({ xelatex: () => ({ ...goodXelatex(true), ctex: false }) }) });
  assert.equal(pf.ok, false);
  assert.equal(pf.blockers[0].tool, 'xelatex');
  assert.match(pf.blockers[0].detail, /ctex/);

  // xelatex found, smoke failed
  pf = await preflightToolchain({ ...base, probes: goodProbes({ xelatex: () => ({ ...goodXelatex(true), smoke: 'fail' }) }) });
  assert.equal(pf.ok, false);
  assert.match(pf.blockers[0].detail, /冒烟/);

  // Same missing xelatex but --format md: no blocker (md escape route).
  pf = await preflightToolchain({
    ...base,
    format: 'md',
    probes: goodProbes({ xelatex: () => ({ found: false, ctex: false, xecjk: false, smoke: 'skipped' }) }),
  });
  assert.equal(pf.ok, true);
  assert.equal(pf.requirements.adapter, 'builtin-md');
  assert.equal(pf.tools.xelatex.requiredFor.length, 0);
  assert.equal(pf.blockers.length, 0);

  // All good for faithful pdf: xelatex required + smoke pass, no blockers.
  pf = await preflightToolchain({ ...base, probes: goodProbes() });
  assert.equal(pf.ok, true, JSON.stringify(pf.blockers));
  assert.equal(pf.tools.xelatex.smoke, 'pass');
  assert.deepEqual(pf.tools.xelatex.requiredFor, ['pdf']);
  assert.equal(pf.tools.xelatex.blocking, false);
  assert.equal(pf.requirements.xelatex, true);
  assert.equal(pf.requirements.office, false);
});

test('TEST-FMT-10 preflight: office not present blocks docx/pptx/pdf-office; html/md escape routes do not need office', async () => {
  const unverified = { office: () => ({ status: 'unverified', detail: 'Host probe unavailable' }) };
  const absent = { office: () => ({ status: 'absent', detail: 'Office skill disabled' }) };

  for (const [format, preset, wf] of [
    ['docx', RESEARCH, GENERAL_WF],
    ['pdf', RESEARCH, GENERAL_WF],
  ]) {
    const pf = await preflightToolchain({ format, preset, presetId: preset.id, workflow: wf, workflowId: wf.id, probes: goodProbes(unverified), now: FIXED_TIME });
    assert.equal(pf.ok, false, `${format} should be blocked when office unverified`);
    const b = pf.blockers.find((x) => x.tool === 'office');
    assert.ok(b, JSON.stringify(pf.blockers));
    assert.equal(b.code, 'TOOLCHAIN_MISSING');
    assert.equal(b.format, format);
    assert.match(b.hint, /--format md\|html/);
    assert.equal(pf.tools.office.status, 'unverified');
    assert.deepEqual(pf.tools.office.requiredFor, [format]);
  }
  // pptx (not a research-report format, but preflight is format-driven).
  const pptxPf = await preflightToolchain({ format: 'pptx', probes: goodProbes(absent), now: FIXED_TIME });
  assert.equal(pptxPf.ok, false);
  assert.equal(pptxPf.blockers[0].tool, 'office');

  // office present unblocks.
  let pf = await preflightToolchain({ format: 'docx', preset: RESEARCH, presetId: 'research-report', workflow: GENERAL_WF, workflowId: 'general-refine', probes: goodProbes(), now: FIXED_TIME });
  assert.equal(pf.ok, true, JSON.stringify(pf.blockers));
  assert.equal(pf.requirements.adapter, 'office-docx');
  assert.equal(pf.requirements.office, true);
  assert.deepEqual(pf.requirements.fallbackFormats, ['md', 'html']);

  // html on open-book does not need office even when unverified/absent.
  pf = await preflightToolchain({ format: 'html', preset: OPEN_BOOK, presetId: 'open-book', workflow: { id: 'review-guide' }, workflowId: 'review-guide', probes: goodProbes(unverified), now: FIXED_TIME });
  assert.equal(pf.ok, true, JSON.stringify(pf.blockers));
  assert.equal(pf.requirements.adapter, 'builtin-html');
  assert.equal(pf.requirements.office, false);
  assert.equal(pf.blockers.length, 0);

  // md escape route for docx-default preset does not need office.
  pf = await preflightToolchain({ format: 'md', preset: RESEARCH, presetId: 'research-report', workflow: GENERAL_WF, workflowId: 'general-refine', probes: goodProbes(absent), now: FIXED_TIME });
  assert.equal(pf.ok, true);
  assert.equal(pf.requirements.office, false);
});

test('TEST-FMT-10 preflight: OCR language packs and pdftotext are warnings, never blockers', async () => {
  // tesseract with only eng/osd -> chi_sim missing for zh-CN.
  const noChi = goodProbes({
    tesseract: ({ language } = {}) => ({
      found: true,
      version: '5.3.0',
      langs: ['eng', 'osd'],
      requiredLangs: requiredOcrLangs(language ?? 'zh-CN'),
      missingLangs: requiredOcrLangs(language ?? 'zh-CN').filter((l) => !['eng', 'osd'].includes(l)),
    }),
    pdftotext: () => ({ found: false, version: null }),
  });
  let pf = await preflightToolchain({ format: 'md', language: 'zh-CN', probes: noChi, now: FIXED_TIME });
  assert.equal(pf.ok, true, 'warnings must not block start');
  assert.equal(pf.blockers.length, 0);
  assert.equal(pf.tools.tesseract.missingLangs.includes('chi_sim'), true);
  assert.deepEqual(pf.tools.tesseract.requiredLangs, ['chi_sim', 'eng']);
  assert.equal(pf.tools.tesseract.blocking, false);
  const ocrWarn = pf.warnings.find((w) => w.code === 'OCR_LANG_MISSING');
  assert.ok(ocrWarn, JSON.stringify(pf.warnings));
  assert.equal(ocrWarn.blocking, false);
  assert.deepEqual(ocrWarn.missingLangs, ['chi_sim']);
  assert.match(ocrWarn.detail, /chi_sim/);
  assert.match(ocrWarn.detail, /failed\/uncertain|major/);
  const pdfWarn = pf.warnings.find((w) => w.code === 'PDFTOTEXT_MISSING');
  assert.ok(pdfWarn);
  assert.equal(pdfWarn.blocking, false);
  assert.match(pdfWarn.detail, /pdftotext/);

  // zh-TW requires chi_tra; en requires only eng.
  assert.deepEqual(requiredOcrLangs('zh-TW'), ['chi_tra']);
  assert.deepEqual(requiredOcrLangs('en'), ['eng']);
  pf = await preflightToolchain({
    format: 'md',
    language: 'en',
    probes: goodProbes({ tesseract: ({ language } = {}) => ({ found: true, version: '5.3.0', langs: ['eng'], requiredLangs: requiredOcrLangs(language ?? 'zh-CN'), missingLangs: [] }) }),
    now: FIXED_TIME,
  });
  assert.equal(pf.warnings.some((w) => w.code === 'OCR_LANG_MISSING'), false);

  // tesseract absent entirely -> warning (not blocker).
  pf = await preflightToolchain({ format: 'md', probes: goodProbes({ tesseract: () => ({ found: false, version: null, langs: [], requiredLangs: ['chi_sim', 'eng'], missingLangs: ['chi_sim', 'eng'] }) }), now: FIXED_TIME });
  assert.equal(pf.ok, true);
  assert.ok(pf.warnings.some((w) => w.code === 'OCR_TOOLCHAIN_MISSING' && w.blocking === false));

  // Missing xelatex for a non-latex format is not a warning/blocker.
  pf = await preflightToolchain({ format: 'md', probes: goodProbes({ xelatex: () => ({ found: false, ctex: false, xecjk: false, smoke: 'skipped' }) }), now: FIXED_TIME });
  assert.equal(pf.ok, true);
  assert.equal(pf.blockers.length, 0);
  assert.equal(pf.warnings.some((w) => w.tool === 'xelatex'), false);
});

test('TEST-FMT-10 capabilityMatrix: adapter, xelatex/office requirements and fallback formats', () => {
  assert.deepEqual(capabilityMatrix({ format: 'md', workflow: GENERAL_WF, workflowId: 'general-refine' }), {
    adapter: 'builtin-md',
    format: 'md',
    requires: { xelatex: false, office: false },
    fallbackFormats: ['md', 'html'],
    blockingTools: [],
  });
  assert.equal(capabilityMatrix({ format: 'html', preset: OPEN_BOOK, presetId: 'open-book' }).adapter, 'builtin-html');
  assert.equal(capabilityMatrix({ format: 'docx', preset: RESEARCH, presetId: 'research-report' }).adapter, 'office-docx');
  assert.equal(capabilityMatrix({ format: 'pptx' }).adapter, 'office-pptx');
  const latex = capabilityMatrix({ format: 'pdf', workflow: FAITHFUL_WF, workflowId: 'faithful-reconstruct', preset: PPT2BOOK, presetId: 'ppt2book' });
  assert.equal(latex.adapter, 'latex-pdf');
  assert.deepEqual(latex.requires, { xelatex: true, office: false });
  assert.deepEqual(latex.fallbackFormats, ['md']);
  assert.deepEqual(latex.blockingTools, ['xelatex']);
  // ppt2book --format md does not require xelatex.
  assert.deepEqual(capabilityMatrix({ format: 'md', workflow: FAITHFUL_WF, workflowId: 'faithful-reconstruct', preset: PPT2BOOK, presetId: 'ppt2book' }).requires, { xelatex: false, office: false });
  const officePdf = capabilityMatrix({ format: 'pdf', preset: RESEARCH, presetId: 'research-report', workflow: GENERAL_WF, workflowId: 'general-refine' });
  assert.equal(officePdf.adapter, 'office-pdf');
  assert.deepEqual(officePdf.requires, { xelatex: false, office: true });
  assert.deepEqual(officePdf.fallbackFormats, ['md', 'html']);
  assert.deepEqual(officePdf.blockingTools, ['office']);
});

test('TEST-FMT-10 probes: parse fake xelatex/tesseract/pdftotext output; office default unverified', async () => {
  // tesseract fake output.
  const tSpawn = fakeSpawn((command, args) => {
    if (args[0] === '--version') return { stdout: 'tesseract 5.3.0\n leptonica-1.82.0\n', exitCode: 0 };
    if (args[0] === '--list-langs') return { stdout: 'List of available languages in /usr/share/tesseract-ocr/5/tessdata/ (2):\neng\nosd\n', exitCode: 0 };
    return { exitCode: 1 };
  });
  let t = await probeTesseract({ spawnImpl: tSpawn, language: 'zh-CN' });
  assert.equal(t.found, true);
  assert.equal(t.version, '5.3.0');
  assert.deepEqual(t.langs, ['eng', 'osd']);
  assert.deepEqual(t.requiredLangs, ['chi_sim', 'eng']);
  assert.deepEqual(t.missingLangs, ['chi_sim']);
  t = await probeTesseract({ spawnImpl: tSpawn, language: 'en' });
  assert.deepEqual(t.missingLangs, []);

  // pdftotext fake output on stderr with exit 99.
  const pSpawn = fakeSpawn(() => ({ stderr: 'pdftotext version 24.02.0\nCopyright 2005-2024 The Poppler Developers\n', exitCode: 99 }));
  const p = await probePdftotext({ spawnImpl: pSpawn });
  assert.equal(p.found, true);
  assert.equal(p.version, '24.02.0');

  // xelatex fake: version, kpsewhich, smoke writing a PDF.
  const xSpawn = fakeSpawn(async (command, args) => {
    if (command === 'xelatex' && args[0] === '--version') return { stdout: 'XeTeX 3.141592653-2.6-0.999996 (TeX Live 2026)\n', exitCode: 0 };
    if (command === 'kpsewhich') return { stdout: `/texmf/${args[0]}\n`, exitCode: 0 };
    if (command === 'xelatex' && args.includes('-output-directory')) {
      const outDir = args[args.indexOf('-output-directory') + 1];
      writeFileSync(path.join(outDir, 'smoke.pdf'), '%PDF-1.7 fake smoke\n');
      return { stdout: 'This is XeTeX\nOutput written on smoke.pdf (1 page).\n', exitCode: 0 };
    }
    return { exitCode: 1, stderr: 'unexpected' };
  });
  const x = await probeXelatex({ spawnImpl: xSpawn, runSmoke: true });
  assert.equal(x.found, true);
  assert.equal(x.ctex, true);
  assert.equal(x.xecjk, true);
  assert.equal(x.smoke, 'pass');
  assert.match(x.version, /XeTeX 3\.141592653/);
  const xNoSmoke = await probeXelatex({ spawnImpl: xSpawn, runSmoke: false });
  assert.equal(xNoSmoke.smoke, 'skipped');

  // xelatex absent (spawn error) -> found false.
  const missingSpawn = fakeSpawn(() => ({ error: 'spawn xelatex ENOENT' }));
  const xMissing = await probeXelatex({ spawnImpl: missingSpawn });
  assert.equal(xMissing.found, false);
  assert.equal(xMissing.smoke, 'skipped');

  // smoke failure: xelatex exits 1.
  const xFailSpawn = fakeSpawn((command, args) => {
    if (command === 'xelatex' && args[0] === '--version') return { stdout: 'XeTeX 3.141592653\n', exitCode: 0 };
    if (command === 'kpsewhich') return { stdout: '/texmf/x\n', exitCode: 0 };
    return { stdout: '! Fatal error\n', stderr: '! Fatal error\n', exitCode: 1 };
  });
  const xFail = await probeXelatex({ spawnImpl: xFailSpawn, runSmoke: true });
  assert.equal(xFail.found, true);
  assert.equal(xFail.smoke, 'fail');

  // office probe default is unverified unless env override.
  assert.equal(probeOffice({ env: {} }).status, 'unverified');
  assert.equal(probeOffice({ env: { MATERIALS_OFFICE_STATUS: 'present' } }).status, 'present');
  assert.equal(probeOffice({ env: { MATERIALS_OFFICE_STATUS: 'absent' } }).status, 'absent');
  assert.equal(probeOffice({ env: { MATERIALS_OFFICE_STATUS: 'bogus' } }).status, 'unverified');

  // Explicit office option overrides default probe.
  const pf = await preflightToolchain({
    format: 'docx',
    office: { status: 'present', detail: 'injected' },
    probes: { xelatex: () => ({ found: false, ctex: false, xecjk: false, smoke: 'skipped' }), tesseract: () => ({ found: true, version: 'x', langs: ['chi_sim', 'eng'], requiredLangs: ['chi_sim', 'eng'], missingLangs: [] }), pdftotext: () => ({ found: true, version: 'x' }) },
    now: FIXED_TIME,
  });
  assert.equal(pf.ok, true, JSON.stringify(pf.blockers));
  assert.equal(pf.tools.office.status, 'present');
});

test('TEST-FMT-10 real probes (MATERIALS_REAL_TOOLS=1 only; skipped otherwise, recorded in release evidence)', async (t) => {
  if (process.env.MATERIALS_REAL_TOOLS !== '1') {
    t.skip('设置 MATERIALS_REAL_TOOLS=1 才运行真实工具探测（发布证据要求真实探测未跳过）');
    return;
  }
  const xelatex = await probeXelatex({ runSmoke: true });
  const tesseract = await probeTesseract({ language: 'zh-CN' });
  const pdftotext = await probePdftotext();
  // Record real findings; shape-only assertions (presence is a release-gate concern).
  console.log('REAL_TOOLS', JSON.stringify({ xelatex, tesseract, pdftotext }, null, 2));
  assert.equal(typeof xelatex.found, 'boolean');
  assert.equal(typeof tesseract.found, 'boolean');
  assert.equal(typeof pdftotext.found, 'boolean');
  if (tesseract.found) assert.ok(Array.isArray(tesseract.langs));
});
