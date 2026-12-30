// Intake pipeline E2E (task-32): start-time built-in extraction for
// md/txt/docx/pptx, template snapshot, real toolchain preflight (blocking),
// and initial unit enumeration — using the real digest-card built-in preset.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readdir, readFile } from 'node:fs/promises';
import {
  makeWorkspace,
  cleanupWorkspace,
  writeAt,
  startBuiltin,
  readJson,
  readJsonl,
} from './helpers.mjs';
import { buildDocx, buildPptx, pptxTextShape, wHeading, wP } from '../unit/helpers/fmt-fixtures.mjs';
import { verifyExtractionIntegrity, checkExtractionComplete } from '../../src/extract/index.js';

test('startRun auto-extracts txt/docx/pptx built-in sources into extraction/index.jsonl + meta/blocks/normalized/[slides] and enumerates file units', async () => {
  const ws = await makeWorkspace('mw-e2e-intake-');
  try {
    const docx = buildDocx({
      body: `${wHeading('项目背景', 1)}${wP('本项目整理信息熵相关讲义，所有结论都来自原始材料。')}${wHeading('关键结论', 2)}${wP('信息熵度量随机变量的不确定性。')}`,
    });
    const pptx = buildPptx({
      slides: [{ body: [pptxTextShape('课程导论', { phType: 'title' }), pptxTextShape('本页介绍课程范围与学习方法。')] }],
    });
    await writeAt(ws, 'sources/notes.txt', '第一行：整理资料要保留来源。\n第二行：结论必须可以核对。\n');
    // binary fixtures
    const { writeFile } = await import('node:fs/promises');
    await writeFile(path.join(ws, 'sources', 'memo.docx'), docx);
    await writeFile(path.join(ws, 'sources', 'deck.pptx'), pptx);

    const start = await startBuiltin(ws, { presetId: 'digest-card', title: '多格式来源提取' });
    assert.equal(start.ok, true, start.text);
    const runDir = path.join(ws, '_dsh', 'runs', start.runId);

    const index = await readJsonl(path.join(runDir, 'extraction', 'index.jsonl'));
    assert.equal(index.length, 3, 'three built-in sources registered at start');
    const byKind = Object.fromEntries(index.map((r) => [r.kind, r]));
    assert.equal(byKind.txt.extractor, 'builtin-text');
    assert.equal(byKind.docx.extractor, 'builtin-docx');
    assert.equal(byKind.pptx.extractor, 'builtin-pptx');
    for (const row of index) {
      assert.equal(row.registeredBy, 'engine');
      assert.equal(row.status, 'ok');
      assert.ok(row.metaSha256, 'meta hash recorded');
      assert.ok(row.blocks?.count >= 1, 'blocks recorded');
      assert.ok(row.normalized?.sha256, 'normalized.md recorded');
    }
    // artifacts physically exist
    const expectedFiles = { txt: ['meta.json', 'blocks.jsonl', 'normalized.md'], docx: ['meta.json', 'blocks.jsonl', 'normalized.md'], pptx: ['meta.json', 'blocks.jsonl', 'normalized.md', 'slides.jsonl'] };
    for (const [kind, files] of Object.entries(expectedFiles)) {
      const row = byKind[kind];
      const present = await readdir(path.join(runDir, 'extraction', row.sourceId));
      for (const f of files) assert.ok(present.includes(f), `${row.sourceId} (${kind}) missing ${f}`);
    }
    // extraction integrity + completeness both really pass
    const integrity = await verifyExtractionIntegrity({ runDir });
    assert.equal(integrity.ok, true, JSON.stringify(integrity.failures ?? integrity.mismatches));
    const complete = await checkExtractionComplete({ runDir });
    assert.equal(complete.ok, true, JSON.stringify(complete.failures));
    assert.equal(complete.scope.sources, 3);
    // units enumerated: file units for all 3 sources (+ section units from md/docx headings; pptx has no section units)
    const units = await readJsonl(path.join(runDir, 'units', 'units.jsonl'));
    assert.equal(units.filter((u) => u.type === 'file').length, 3);
    assert.ok(units.some((u) => u.type === 'section' && u.sourceId === byKind.docx.sourceId), 'docx headings enumerated as section units');
    const coverage = await readJson(path.join(runDir, 'ledger', 'coverage.json'));
    assert.equal(coverage.units.length, units.length);
    assert.ok(coverage.units.every((u) => u.state === 'pending'));
    // template snapshot + preflight real outputs
    const snap = await readJson(path.join(runDir, '.workflow', 'templates', 'snapshot.json'));
    assert.equal(snap.name, 'digest-card');
    assert.equal(snap.ext, 'md');
    const state = await readJson(path.join(runDir, '.workflow', 'state.json'));
    assert.equal(state.hashes.templatesSnapshot, snap.sha256);
    const toolchain = await readJson(path.join(runDir, '00_intake', 'toolchain.json'));
    assert.equal(toolchain.ok, true);
    assert.equal(toolchain.requirements.adapter, 'builtin-md');
    assert.equal(toolchain.requirements.xelatex, false, 'md deliverables do not require xelatex');
    assert.ok(Array.isArray(toolchain.tools.xelatex ? [toolchain.tools.xelatex] : []) && toolchain.tools.xelatex, 'real xelatex probe recorded (found or not)');
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('startRun blocks with TOOLCHAIN_MISSING when the format requires Office and office is unverified/absent (no run/requirement created)', async () => {
  const ws = await makeWorkspace('mw-e2e-toolchain-');
  try {
    await writeAt(ws, 'sources/lecture.md', '# 核心结论\n\n信息熵度量不确定性。\n');
    // digest-card allows format docx; docx => office-docx adapter requires office=present.
    let err = null;
    try {
      await startBuiltin(ws, { presetId: 'digest-card', title: 'Office 预检阻断', format: 'docx' });
    } catch (e) {
      err = e;
    }
    assert.ok(err, 'start must reject');
    assert.equal(err.code, 'TOOLCHAIN_MISSING', err.message);
    assert.equal(err.details?.tool, 'office');
    // no run dir, no requirements/<id>.json, no deliverables
    const runsDir = path.join(ws, '_dsh', 'runs');
    let entries = [];
    try { entries = await readdir(runsDir); } catch { entries = []; }
    assert.deepEqual(entries, [], 'no staging/run dir left behind after blocked start');
    let reqs = [];
    try { reqs = await readdir(path.join(ws, 'requirements')); } catch { reqs = []; }
    assert.deepEqual(reqs, [], 'no requirement materialized for a blocked start');
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('preflight toolchain result is part of real start (warnings recorded, never fabricated): md/html paths record OCR/pdftotext probe results', async () => {
  const ws = await makeWorkspace('mw-e2e-warn-');
  try {
    await writeAt(ws, 'sources/lecture.md', '# 核心结论\n\n信息熵度量不确定性。\n');
    const start = await startBuiltin(ws, { presetId: 'digest-card', title: '预检告警记录' });
    const runDir = path.join(ws, '_dsh', 'runs', start.runId);
    const toolchain = await readJson(path.join(runDir, '00_intake', 'toolchain.json'));
    assert.equal(toolchain.ok, true);
    assert.equal(toolchain.blockers.length, 0);
    // every warning is a structured record from the real probe matrix
    for (const w of toolchain.warnings ?? []) {
      assert.equal(typeof w.code, 'string');
      assert.equal(w.blocking, false);
    }
    assert.ok(toolchain.tools && typeof toolchain.tools.tesseract?.found === 'boolean', 'tesseract probe recorded');
    assert.ok(toolchain.tools && typeof toolchain.tools.pdftotext?.found === 'boolean', 'pdftotext probe recorded');
    assert.equal(typeof toolchain.checkedAt, 'string');
  } finally {
    await cleanupWorkspace(ws);
  }
});
