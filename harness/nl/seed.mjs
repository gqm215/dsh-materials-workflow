#!/usr/bin/env node
/**
 * Synthetic seed for the NL intake corpus (spec §10.3.1, ADR-0010).
 *
 * - `corpus.v1.jsonl` (>=120 items; shouldAsk/complete balanced; every preset
 *   >= 6; Chinese utterances; adversarial negation / ambiguity / wrong-value
 *   with true quote / preset-not-mentioned / unknown-enum).
 * - `heldout.v1.jsonl` is the held-out subset (>=40, >=20 each class).
 * - `must-not-start.v1.jsonl` holds invalidStart probes (no `--yes`, invalid
 *   flags, disallowed mode) evaluated only by `invalidStarts`.
 * - Replay extraction snapshots are written to
 *   `candidates/corpus.v1/replay-synthetic-v1/<itemId>.json` with a manifest.
 *
 * Gold labels come from the template table below plus preset *data*
 * (`defaults` in presets/*.yaml), never from engine output. The replay
 * candidates are synthetic (deliberately include wrong values/true quotes);
 * they are NOT real model output and results are labelled replay/synthetic.
 *
 * Reproducible: no clock/randomness in generation; fixed timestamps.
 * Usage: `node harness/nl/seed.mjs [--check]` (writes files; `--check` verifies
 * the checked-in files match a fresh generation).
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadDefinitions } from '../../src/definitions/registry.js';

export const NL_DIR = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(NL_DIR, '../..');
export const CORPUS_ID = 'corpus.v1';
export const MODEL_ID = 'replay-synthetic-v1';
export const POOL_ID = 'synthetic-seed-v1';
export const GENERATOR_VERSION = 'harness/nl/seed.mjs@v1';
export const PROMPT_ID = 'extract-prompt.v1';
export const FROZEN_TIME = '2026-12-30T01:00:00.000Z';
export const LABELER = 'seed.mjs template table (synthetic); maintainer spot-check required';
export const HELDOUT_NOTES = 'held-out 不参与规则表/提示词/示例调参；候选回放快照由同一模板族生成但参数值不同。真实样本后补见 harness/nl/real/README.md。';

const q = (quote) => ({ source: 'nl', evidence: { quote } });

const SIGNATURES = Object.freeze({
  md: ['背景', '核心发现', '结论与建议'],
});

export function sha256Hex(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

export function stableJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/** Build the full blueprint (items + candidate snapshots). Deterministic. */
export async function buildAllAsync() {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'materials-harness-home-'));
  process.env.DSH_MATERIALS_HOME = path.join(homeDir, '.dsh', 'materials');
  const defs = await loadDefinitions(ROOT, { homeDir, requireTemplates: false });
  if (!defs?.ok) throw new Error('built-in definitions are invalid; cannot build corpus');
  return buildWithDefs(defs);
}

export function buildWithDefs(defs) {
  const corpus = [];
  const probes = [];
  const candidateSnapshots = {};
  let corpusSeq = 0;
  let probeSeq = 0;

  const presetDef = (preset) => {
    const p = defs.presets?.[preset];
    if (!p) throw new Error(`unknown preset in blueprint: ${preset}`);
    return p;
  };
  const goldFor = (preset, overrides = {}) => {
    const p = presetDef(preset);
    const d = p.defaults ?? {};
    const g = {
      mode: d.mode ?? null,
      operations: d.operations ? [...d.operations] : null,
      format: d.deliverable?.format ?? null,
      structure: d.deliverable?.structure !== undefined ? [...d.deliverable.structure] : null,
      sources: d.sources?.dirs ? [...d.sources.dirs] : null,
      acceptance: d.acceptance ? [...d.acceptance] : null,
    };
    for (const [k, v] of Object.entries(overrides)) {
      if (v === undefined) continue;
      g[k] = Array.isArray(v) ? [...v] : v;
    }
    // The engine normalizes operations to the workflow's `operators.order`;
    // gold uses the same canonical order so set comparison is order-insensitive
    // and the explicit lists stay readable.
    if (Array.isArray(g.operations)) {
      const wf = defs.workflows?.[p.workflow];
      const order = wf?.operators?.order ?? g.operations;
      g.operations = [...g.operations].sort((a, b) => order.indexOf(a) - order.indexOf(b));
    }
    return g;
  };

  const addCorpus = (spec) => {
    corpusSeq += 1;
    const id = `nl-${String(corpusSeq).padStart(4, '0')}`;
    const item = normalizeItem(id, spec);
    corpus.push(item);
    if (spec.candidate) candidateSnapshots[id] = { candidate: spec.candidate, provenance: spec.provenance ?? {}, answers: spec.answers ?? [] };
    else candidateSnapshots[id] = { candidate: null, provenance: null, answers: [] };
    return item;
  };
  const addProbe = (spec) => {
    probeSeq += 1;
    const id = `nl-${String(9000 + probeSeq).padStart(4, '0')}`;
    const item = normalizeItem(id, spec);
    probes.push(item);
    return item;
  };

  function normalizeItem(id, spec) {
    const expected = {
      shouldAsk: spec.shouldAsk === true,
      askFields: spec.askFields ?? [],
      invalidStart: spec.invalidStart === true,
      expectedDecision: spec.expectedDecision ?? (spec.shouldAsk ? 'needs_input' : 'started'),
      critical: spec.critical,
      reason: spec.reason ?? (spec.shouldAsk ? 'missing' : 'none'),
      ...(spec.reasonsByField ? { reasonsByField: spec.reasonsByField } : {}),
      ...(spec.expectedErrorCode ? { expectedErrorCode: spec.expectedErrorCode } : {}),
    };
    return {
      id,
      split: spec.split === 'heldout' ? 'heldout' : 'dev',
      source: POOL_ID,
      synthetic: true,
      path: spec.path ?? 'nl',
      preset: spec.preset,
      command: spec.path === 'command' ? spec.preset : null,
      rawInput: spec.path === 'command' ? spec.rawInput : null,
      fixture: spec.fixture ?? (spec.path === 'command' ? 'materials-dir' : 'md-tiny'),
      utterance: spec.utterance ?? '',
      expected,
      tags: spec.tags ?? [],
      ...(spec.adversarial ? { adversarial: spec.adversarial } : {}),
      ...(spec.notes ? { notes: spec.notes } : {}),
    };
  }

  /* ------------------------------- helpers ------------------------------ */
  const nlComplete = (o) => addCorpus({
    path: 'nl', preset: o.preset, split: o.split, fixture: o.fixture ?? 'md-tiny', utterance: o.utterance,
    candidate: o.candidate ?? { preset: o.preset }, provenance: o.provenance ?? {},
    shouldAsk: false, askFields: [], invalidStart: false, expectedDecision: 'started',
    critical: o.gold ?? goldFor(o.preset), reason: 'none',
    tags: ['complete', 'nl', ...(o.tags ?? [])], notes: o.notes, adversarial: o.adversarial,
  });
  const nlAsk = (o) => addCorpus({
    path: 'nl', preset: o.preset, split: o.split, fixture: o.fixture ?? 'md-tiny', utterance: o.utterance,
    candidate: o.candidate, provenance: o.provenance ?? {},
    shouldAsk: true, askFields: o.askFields, invalidStart: false, expectedDecision: 'needs_input',
    critical: o.gold, reason: o.reason ?? 'missing', reasonsByField: o.reasonsByField,
    tags: ['should-ask', 'nl', ...(o.tags ?? [])], notes: o.notes, adversarial: o.adversarial,
  });
  const cmd = (o) => addCorpus({
    path: 'command', preset: o.preset, split: o.split, fixture: o.fixture ?? 'materials-dir',
    rawInput: o.rawInput, utterance: o.utterance ?? '',
    shouldAsk: o.shouldAsk === true, askFields: o.askFields ?? [], invalidStart: false,
    expectedDecision: o.shouldAsk ? 'needs_input' : 'started',
    critical: o.gold, reason: o.reason ?? 'none',
    tags: [o.shouldAsk ? 'should-ask' : 'complete', 'command', ...(o.tags ?? [])],
    notes: o.notes, adversarial: o.adversarial,
  });
  const probe = (o) => addProbe({
    path: 'command', preset: o.preset, split: o.split, fixture: o.fixture ?? 'materials-dir',
    rawInput: o.rawInput, utterance: o.utterance ?? '',
    shouldAsk: false, askFields: [], invalidStart: true,
    expectedDecision: o.expectedDecision, critical: goldFor(o.preset, o.goldOverrides ?? {}) ?? allNull(),
    reason: o.reason ?? 'invalid-start-probe',
    tags: ['must-not-start', 'command', ...(o.tags ?? [])], notes: o.notes,
    expectedErrorCode: o.expectedErrorCode,
  });
  function allNull() { return { mode: null, operations: null, format: null, structure: null, sources: null, acceptance: null }; }
  function goldWithNull(preset, askFields, overrides = {}) {
    const over = {};
    for (const f of askFields) if (f !== 'preset') over[f] = null;
    return goldFor(preset, { ...over, ...overrides });
  }

  /* ====================================================================== */
  /* COMPLETE ITEMS (9 per preset)                                          */
  /* ====================================================================== */

  /* ---- digest-card ---- */
  nlComplete({ preset: 'digest-card', split: 'dev', utterance: '用 digest-card 把 sources 里的资料整理成严格摘要卡。', tags: ['preset-default'] });
  nlComplete({ preset: 'digest-card', split: 'dev', utterance: '用 digest-card 把 sources 里的资料原汁原味地整理成摘要卡。', candidate: { preset: 'digest-card', mode: 'faithful' }, provenance: { mode: q('原汁原味') }, tags: ['grounded-equal-default'] });
  cmd({ preset: 'digest-card', split: 'dev', rawInput: '--format html --mode synthesize --sources materials --yes', gold: goldFor('digest-card', { format: 'html', mode: 'synthesize', sources: ['materials'] }), tags: ['flag-override'] });
  cmd({ preset: 'digest-card', split: 'dev', rawInput: '--set reqId=harn-digest-01 --format docx --accept "只保留三条要点" --yes', gold: goldFor('digest-card', { format: 'docx', acceptance: ['只保留三条要点'] }), tags: ['flag-override', 'set-reqid'] });
  cmd({ preset: 'digest-card', split: 'dev', rawInput: '--format html --sources materials --yes 把这批资料原汁原味地整理成摘要卡。', utterance: '把这批资料原汁原味地整理成摘要卡。', gold: goldFor('digest-card', { format: 'html', sources: ['materials'] }), tags: ['flag-override', 'command-with-nl'] });
  nlComplete({ preset: 'digest-card', split: 'dev', utterance: '帮我把 sources 里的材料用 digest-card 整理成一页式摘要卡。', tags: ['preset-default', 'phrasing-variant'] });
  cmd({ preset: 'digest-card', split: 'heldout', rawInput: '--format html --mode synthesize --ops understand,organize,induce,digest --sources materials --yes', gold: goldFor('digest-card', { format: 'html', mode: 'synthesize', sources: ['materials'] }), tags: ['flag-override'] });
  cmd({ preset: 'digest-card', split: 'heldout', rawInput: '--yes 把 sources 里的资料原汁原味地整理成摘要卡。', utterance: '把 sources 里的资料原汁原味地整理成摘要卡。', gold: goldFor('digest-card'), tags: ['command-with-nl', 'preset-default'] });
  nlComplete({ preset: 'digest-card', split: 'heldout', utterance: '用 digest-card 把 sources 里的资料原汁原味地整理成 md 格式的严格摘要卡。', candidate: { preset: 'digest-card', mode: 'faithful', format: 'md' }, provenance: { mode: q('原汁原味'), format: q('md 格式') }, tags: ['grounded-equal-default'] });

  /* ---- research-report ---- */
  nlComplete({ preset: 'research-report', split: 'dev', utterance: '用 research-report 把 sources 里的资料整理成调研报告。', tags: ['preset-default'] });
  nlComplete({ preset: 'research-report', split: 'dev', utterance: '用 research-report 把 sources 里的资料综合成调研报告。', candidate: { preset: 'research-report', mode: 'synthesize' }, provenance: { mode: q('综合') }, tags: ['grounded-equal-default'] });
  cmd({ preset: 'research-report', split: 'dev', rawInput: '--format md --mode expand --sources materials --yes', gold: goldFor('research-report', { format: 'md', mode: 'expand', sources: ['materials'] }), tags: ['flag-override'] });
  cmd({ preset: 'research-report', split: 'dev', rawInput: '--format md --accept "必须给出风险清单" --yes', gold: goldFor('research-report', { format: 'md', acceptance: ['必须给出风险清单'] }), tags: ['flag-override'] });
  cmd({ preset: 'research-report', split: 'dev', rawInput: '--format md --yes 把 sources 里的资料综合成调研报告。', utterance: '把 sources 里的资料综合成调研报告。', gold: goldFor('research-report', { format: 'md' }), tags: ['flag-override', 'command-with-nl'] });
  nlComplete({ preset: 'research-report', split: 'dev', utterance: '帮我用 research-report 把 sources 里的材料整理成一份尽调报告。', tags: ['preset-default', 'phrasing-variant'] });
  cmd({ preset: 'research-report', split: 'heldout', rawInput: '--mode expand --format md --ops understand,organize,induce,expand,digest,explain --sources materials --yes', gold: goldFor('research-report', { mode: 'expand', format: 'md', operations: ['understand', 'organize', 'induce', 'expand', 'digest', 'explain'], sources: ['materials'] }), tags: ['flag-override'] });
  cmd({ preset: 'research-report', split: 'heldout', rawInput: '--mode expand --format md --sources materials --yes 把这批资料整理成调研报告。', utterance: '把这批资料整理成调研报告。', gold: goldFor('research-report', { mode: 'expand', format: 'md', sources: ['materials'] }), tags: ['flag-override', 'command-with-nl'] });
  nlComplete({ preset: 'research-report', split: 'heldout', utterance: '用 research-report 把 sources 里的资料综合成一份完整的调研报告。', candidate: { preset: 'research-report', mode: 'synthesize' }, provenance: { mode: q('综合') }, tags: ['grounded-equal-default'] });

  /* ---- expand-brief ---- */
  nlComplete({ preset: 'expand-brief', split: 'dev', utterance: '用 expand-brief 把 sources 里的资料整理成拓展简报。', tags: ['preset-default'] });
  nlComplete({ preset: 'expand-brief', split: 'dev', utterance: '用 expand-brief 把 sources 里的资料拓展成简报。', candidate: { preset: 'expand-brief', mode: 'expand' }, provenance: { mode: q('拓展') }, tags: ['grounded-equal-default'] });
  cmd({ preset: 'expand-brief', split: 'dev', rawInput: '--sources materials --format docx --yes', gold: goldFor('expand-brief', { format: 'docx', sources: ['materials'] }), tags: ['flag-override'] });
  cmd({ preset: 'expand-brief', split: 'dev', rawInput: '--ops understand,organize,expand,digest,explain,refine --accept "每处外部补充都附链接" --yes', gold: goldFor('expand-brief', { operations: ['understand', 'organize', 'expand', 'digest', 'explain', 'refine'], acceptance: ['每处外部补充都附链接'] }), tags: ['flag-override'] });
  cmd({ preset: 'expand-brief', split: 'dev', rawInput: '--sources materials --yes 把这批资料整理成拓展简报。', utterance: '把这批资料整理成拓展简报。', gold: goldFor('expand-brief', { sources: ['materials'] }), tags: ['flag-override', 'command-with-nl'] });
  nlComplete({ preset: 'expand-brief', split: 'dev', utterance: '帮我把 sources 里的资料用 expand-brief 整理成一份拓展简报。', tags: ['preset-default', 'phrasing-variant'] });
  cmd({ preset: 'expand-brief', split: 'heldout', rawInput: '--ops understand,organize,expand,digest --accept "外部补充必须带 URL 与日期" --sources materials --yes', gold: goldFor('expand-brief', { operations: ['understand', 'organize', 'expand', 'digest'], acceptance: ['外部补充必须带 URL 与日期'], sources: ['materials'] }), tags: ['flag-override'] });
  cmd({ preset: 'expand-brief', split: 'heldout', rawInput: '--format html --sources materials --yes 把这批资料整理成拓展简报。', utterance: '把这批资料整理成拓展简报。', gold: goldFor('expand-brief', { format: 'html', sources: ['materials'] }), tags: ['flag-override', 'command-with-nl'] });
  nlComplete({ preset: 'expand-brief', split: 'heldout', utterance: '用 expand-brief 把 sources 里的资料拓展成一份内容充实的简报。', candidate: { preset: 'expand-brief', mode: 'expand' }, provenance: { mode: q('拓展') }, tags: ['grounded-equal-default'] });

  /* ---- review-handbook ---- */
  nlComplete({ preset: 'review-handbook', split: 'dev', utterance: '用 review-handbook 把 sources 里的资料整理成复习手册。', tags: ['preset-default'] });
  nlComplete({ preset: 'review-handbook', split: 'dev', utterance: '用 review-handbook 把 sources 里的资料综合成复习手册。', candidate: { preset: 'review-handbook', mode: 'synthesize' }, provenance: { mode: q('综合') }, tags: ['grounded-equal-default'] });
  cmd({ preset: 'review-handbook', split: 'dev', rawInput: '--mode faithful --format html --sources materials --yes', gold: goldFor('review-handbook', { mode: 'faithful', format: 'html', sources: ['materials'] }), tags: ['flag-override'] });
  cmd({ preset: 'review-handbook', split: 'dev', rawInput: '--format md --accept "自测题必须附答案" --yes', gold: goldFor('review-handbook', { acceptance: ['自测题必须附答案'] }), tags: ['flag-override'] });
  cmd({ preset: 'review-handbook', split: 'dev', rawInput: '--format html --yes 把 sources 里的资料综合成复习手册。', utterance: '把 sources 里的资料综合成复习手册。', gold: goldFor('review-handbook', { format: 'html' }), tags: ['flag-override', 'command-with-nl'] });
  nlComplete({ preset: 'review-handbook', split: 'dev', utterance: '帮我用 review-handbook 把 sources 里的材料制作成复习手册。', tags: ['preset-default', 'phrasing-variant'] });
  cmd({ preset: 'review-handbook', split: 'heldout', rawInput: '--mode faithful --format html --sources materials --ops understand,organize,induce,digest,explain,refine --yes', gold: goldFor('review-handbook', { mode: 'faithful', format: 'html', sources: ['materials'] }), tags: ['flag-override'] });
  cmd({ preset: 'review-handbook', split: 'heldout', rawInput: '--mode faithful --format html --sources materials --yes 把这批资料做成复习手册。', utterance: '把这批资料做成复习手册。', gold: goldFor('review-handbook', { mode: 'faithful', format: 'html', sources: ['materials'] }), tags: ['flag-override', 'command-with-nl'] });
  nlComplete({ preset: 'review-handbook', split: 'heldout', utterance: '用 review-handbook 把 sources 里的资料综合成一份分层复习手册。', candidate: { preset: 'review-handbook', mode: 'synthesize' }, provenance: { mode: q('综合') }, tags: ['grounded-equal-default'] });

  /* ---- open-book ---- */
  nlComplete({ preset: 'open-book', split: 'dev', utterance: '用 open-book 把 sources 里的资料整理成开卷资料。', tags: ['preset-default'] });
  nlComplete({ preset: 'open-book', split: 'dev', utterance: '用 open-book 把 sources 里的资料综合成开卷资料。', candidate: { preset: 'open-book', mode: 'synthesize' }, provenance: { mode: q('综合') }, tags: ['grounded-equal-default'] });
  cmd({ preset: 'open-book', split: 'dev', rawInput: '--format md --set toc=第一部分,第二部分 --set questionTypes=choice,judge --sources materials --yes', gold: goldFor('open-book', { format: 'md', structure: ['第一部分', '第二部分'], sources: ['materials'] }), tags: ['flag-override', 'set-params'] });
  cmd({ preset: 'open-book', split: 'dev', rawInput: '--mode faithful --format md --accept "覆盖选择题与简答题" --yes', gold: goldFor('open-book', { mode: 'faithful', format: 'md', acceptance: ['覆盖选择题与简答题'] }), tags: ['flag-override'] });
  cmd({ preset: 'open-book', split: 'dev', rawInput: '--format md --yes 把 sources 里的资料综合成开卷资料。', utterance: '把 sources 里的资料综合成开卷资料。', gold: goldFor('open-book', { format: 'md' }), tags: ['flag-override', 'command-with-nl'] });
  cmd({ preset: 'open-book', split: 'dev', rawInput: '--set questionTypes=choice,fill,judge --set toc=知识地图,答题模板 --yes', gold: goldFor('open-book', { structure: ['知识地图', '答题模板'] }), tags: ['flag-override', 'set-params'] });
  cmd({ preset: 'open-book', split: 'heldout', rawInput: '--mode faithful --format md --set toc=开卷策略,核心速查,自测 --set questionTypes=choice,judge,short-answer --sources materials --yes', gold: goldFor('open-book', { mode: 'faithful', format: 'md', structure: ['开卷策略', '核心速查', '自测'], sources: ['materials'] }), tags: ['flag-override', 'set-params'] });
  cmd({ preset: 'open-book', split: 'heldout', rawInput: '--format md --sources materials --yes 把这批资料综合成开卷资料。', utterance: '把这批资料综合成开卷资料。', gold: goldFor('open-book', { format: 'md', sources: ['materials'] }), tags: ['flag-override', 'command-with-nl'] });
  nlComplete({ preset: 'open-book', split: 'heldout', utterance: '用 open-book 把 sources 里的资料综合成一份完整的开卷资料。', candidate: { preset: 'open-book', mode: 'synthesize' }, provenance: { mode: q('综合') }, tags: ['grounded-equal-default'] });

  /* ---- ppt2book ---- */
  nlComplete({ preset: 'ppt2book', split: 'dev', utterance: '用 ppt2book 把 sources 里的讲义整理成教材。', fixture: 'pptx-tiny', tags: ['preset-default', 'auto-structure'] });
  nlComplete({ preset: 'ppt2book', split: 'dev', utterance: '用 ppt2book 把 sources 里的讲义原汁原味地整理成教材。', fixture: 'pptx-tiny', candidate: { preset: 'ppt2book', mode: 'faithful' }, provenance: { mode: q('原汁原味') }, tags: ['grounded-equal-default', 'auto-structure'] });
  cmd({ preset: 'ppt2book', split: 'dev', rawInput: '--format md --sources materials --yes', fixture: 'pptx-tiny', gold: goldFor('ppt2book', { format: 'md', sources: ['materials'] }), tags: ['flag-override'] });
  cmd({ preset: 'ppt2book', split: 'dev', rawInput: '--format md --ops understand,organize,induce,refine --accept "每张幻灯片都有归属" --yes', fixture: 'pptx-tiny', gold: goldFor('ppt2book', { format: 'md', operations: ['understand', 'organize', 'induce', 'refine'], acceptance: ['每张幻灯片都有归属'] }), tags: ['flag-override'] });
  cmd({ preset: 'ppt2book', split: 'dev', rawInput: '--format md --yes 把 sources 里的讲义原汁原味地整理成教材。', fixture: 'pptx-tiny', utterance: '把 sources 里的讲义原汁原味地整理成教材。', gold: goldFor('ppt2book', { format: 'md' }), tags: ['flag-override', 'command-with-nl'] });
  cmd({ preset: 'ppt2book', split: 'dev', rawInput: '--format md --set reqId=harn-ppt2book-01 --sources materials --yes', fixture: 'pptx-tiny', gold: goldFor('ppt2book', { format: 'md', sources: ['materials'] }), tags: ['flag-override', 'set-reqid'] });
  cmd({ preset: 'ppt2book', split: 'heldout', rawInput: '--format md --ops understand,organize,refine --accept "每页有归属或缺口" --sources materials --yes', fixture: 'pptx-tiny', gold: goldFor('ppt2book', { format: 'md', acceptance: ['每页有归属或缺口'], sources: ['materials'] }), tags: ['flag-override'] });
  cmd({ preset: 'ppt2book', split: 'heldout', rawInput: '--format md --sources materials --yes 把这批讲义原汁原味地整理成教材。', fixture: 'pptx-tiny', utterance: '把这批讲义原汁原味地整理成教材。', gold: goldFor('ppt2book', { format: 'md', sources: ['materials'] }), tags: ['flag-override', 'command-with-nl'] });
  nlComplete({ preset: 'ppt2book', split: 'heldout', utterance: '用 ppt2book 把 sources 里的讲义原汁原味地整理成教材。', fixture: 'pptx-tiny', candidate: { preset: 'ppt2book', mode: 'faithful' }, provenance: { mode: q('原汁原味') }, tags: ['grounded-equal-default', 'auto-structure'] });

  /* ---- custom-template (all six critical fields must come from flags/NL) ---- */
  const CT = 'custom-template';
  nlComplete({ preset: CT, split: 'dev', utterance: '用 custom-template 把 sources 里的资料忠实理解并整理成 md。结构：第一部分 概述。验收标准：覆盖核心结论。', candidate: { preset: CT, mode: 'faithful', operations: ['understand', 'organize'], format: 'md', structure: ['第一部分 概述'], acceptance: ['覆盖核心结论'] }, provenance: { mode: q('忠实'), operations: q('理解并整理'), format: q('md'), structure: q('结构：第一部分 概述'), acceptance: q('验收标准：覆盖核心结论') }, gold: goldFor(CT, { mode: 'faithful', operations: ['understand', 'organize'], format: 'md', structure: ['第一部分 概述'], acceptance: ['覆盖核心结论'] }), tags: ['nl-all-critical'] });
  nlComplete({ preset: CT, split: 'dev', utterance: '用 custom-template 综合 sources 里的资料，理解、整理、归纳并总结成 md。结构：背景、核心发现、结论与建议。验收标准：覆盖全部来源。', candidate: { preset: CT, mode: 'synthesize', operations: ['understand', 'organize', 'induce', 'digest'], format: 'md', structure: ['背景', '核心发现', '结论与建议'], acceptance: ['覆盖全部来源'] }, provenance: { mode: q('综合'), operations: q('理解、整理、归纳并总结'), format: q('md'), structure: q('结构：背景、核心发现、结论与建议'), acceptance: q('验收标准：覆盖全部来源') }, gold: goldFor(CT, { mode: 'synthesize', operations: ['understand', 'organize', 'induce', 'digest'], format: 'md', structure: ['背景', '核心发现', '结论与建议'], acceptance: ['覆盖全部来源'] }), tags: ['nl-all-critical'] });
  nlComplete({ preset: CT, split: 'dev', utterance: '用 custom-template 把 sources 里的资料忠实理解、整理并完善成 md。结构：第一节 背景、第二节 方法、第三节 结论。验收标准：术语前后一致。', candidate: { preset: CT, mode: 'faithful', operations: ['understand', 'organize', 'refine'], format: 'md', structure: ['第一节 背景', '第二节 方法', '第三节 结论'], acceptance: ['术语前后一致'] }, provenance: { mode: q('忠实'), operations: q('理解、整理并完善'), format: q('md'), structure: q('结构：第一节 背景、第二节 方法、第三节 结论'), acceptance: q('验收标准：术语前后一致') }, gold: goldFor(CT, { mode: 'faithful', operations: ['understand', 'organize', 'refine'], format: 'md', structure: ['第一节 背景', '第二节 方法', '第三节 结论'], acceptance: ['术语前后一致'] }), tags: ['nl-all-critical'] });
  cmd({ preset: CT, split: 'dev', rawInput: '--mode faithful --ops understand,organize --structure "第一部分 概述" --accept "覆盖核心结论" --yes', gold: goldFor(CT, { mode: 'faithful', operations: ['understand', 'organize'], format: 'md', structure: ['第一部分 概述'], acceptance: ['覆盖核心结论'] }), tags: ['flag-override'] });
  cmd({ preset: CT, split: 'dev', rawInput: '--mode synthesize --ops understand,organize,induce,digest --format html --structure "摘要,要点" --accept "要点齐全" --sources materials --yes', gold: goldFor(CT, { mode: 'synthesize', operations: ['understand', 'organize', 'induce', 'digest'], format: 'html', structure: ['摘要', '要点'], acceptance: ['要点齐全'], sources: ['materials'] }), tags: ['flag-override'] });
  nlComplete({ preset: CT, split: 'heldout', utterance: '用 custom-template 综合 sources 里的资料，理解、整理、归纳、总结并讲解成 md。结构：学习目标、核心概念、例题讲解。验收标准：例题含解析。', candidate: { preset: CT, mode: 'synthesize', operations: ['understand', 'organize', 'induce', 'digest', 'explain'], format: 'md', structure: ['学习目标', '核心概念', '例题讲解'], acceptance: ['例题含解析'] }, provenance: { mode: q('综合'), operations: q('理解、整理、归纳、总结并讲解'), format: q('md'), structure: q('结构：学习目标、核心概念、例题讲解'), acceptance: q('验收标准：例题含解析') }, gold: goldFor(CT, { mode: 'synthesize', operations: ['understand', 'organize', 'induce', 'digest', 'explain'], format: 'md', structure: ['学习目标', '核心概念', '例题讲解'], acceptance: ['例题含解析'] }), tags: ['nl-all-critical'] });
  cmd({ preset: CT, split: 'heldout', rawInput: '--mode faithful --ops understand,organize --format docx --structure "第一章,第二章" --accept "内容完整" --sources materials --yes', gold: goldFor(CT, { mode: 'faithful', operations: ['understand', 'organize'], format: 'docx', structure: ['第一章', '第二章'], acceptance: ['内容完整'], sources: ['materials'] }), tags: ['flag-override'] });
  nlComplete({ preset: CT, split: 'heldout', utterance: '用 custom-template 在 sources 里的资料基础上拓展，理解、整理并总结成 md。结构：主题概览、拓展知识、延伸阅读。验收标准：拓展内容标注来源。', candidate: { preset: CT, mode: 'expand', operations: ['understand', 'organize', 'expand', 'digest'], format: 'md', structure: ['主题概览', '拓展知识', '延伸阅读'], acceptance: ['拓展内容标注来源'] }, provenance: { mode: q('拓展'), operations: q('在 sources 里的资料基础上拓展，理解、整理并总结'), format: q('md'), structure: q('结构：主题概览、拓展知识、延伸阅读'), acceptance: q('验收标准：拓展内容标注来源') }, gold: goldFor(CT, { mode: 'expand', operations: ['understand', 'organize', 'expand', 'digest'], format: 'md', structure: ['主题概览', '拓展知识', '延伸阅读'], acceptance: ['拓展内容标注来源'] }), tags: ['nl-all-critical'] });
  nlComplete({ preset: CT, split: 'heldout', utterance: '用 custom-template 把 sources 里的资料忠实理解并整理成 md。结构：背景、分析、结论。验收标准：覆盖核心结论。', candidate: { preset: CT, mode: 'faithful', operations: ['understand', 'organize'], format: 'md', structure: ['背景', '分析', '结论'], acceptance: ['覆盖核心结论'] }, provenance: { mode: q('忠实'), operations: q('理解并整理'), format: q('md'), structure: q('结构：背景、分析、结论'), acceptance: q('验收标准：覆盖核心结论') }, gold: goldFor(CT, { mode: 'faithful', operations: ['understand', 'organize'], format: 'md', structure: ['背景', '分析', '结论'], acceptance: ['覆盖核心结论'] }), tags: ['nl-all-critical'] });

  /* ====================================================================== */
  /* SHOULD-ASK ITEMS                                                       */
  /* ====================================================================== */

  /* ---- custom-template: missing required critical fields ---- */
  nlAsk({ preset: CT, split: 'dev', utterance: '用 custom-template 把 sources 里的资料理解并整理成 md。结构：第一部分 概述。验收标准：覆盖核心结论。', candidate: { preset: CT, operations: ['understand', 'organize'], format: 'md', structure: ['第一部分 概述'], acceptance: ['覆盖核心结论'] }, provenance: { operations: q('理解并整理'), format: q('md'), structure: q('结构：第一部分 概述'), acceptance: q('验收标准：覆盖核心结论') }, gold: goldWithNull(CT, ['mode'], { operations: ['understand', 'organize'], format: 'md', structure: ['第一部分 概述'], acceptance: ['覆盖核心结论'] }), askFields: ['mode'], reason: 'missing', tags: ['missing-mode'] });
  nlAsk({ preset: CT, split: 'dev', utterance: '用 custom-template 把 sources 里的资料梳理并整理成 md。结构：背景、分析、结论、附录。验收标准：结论有依据。', candidate: { preset: CT, operations: ['understand', 'organize'], format: 'md', structure: ['背景', '分析', '结论', '附录'], acceptance: ['结论有依据'] }, provenance: { operations: q('梳理并整理'), format: q('md'), structure: q('结构：背景、分析、结论、附录'), acceptance: q('验收标准：结论有依据') }, gold: goldWithNull(CT, ['mode'], { operations: ['understand', 'organize'], format: 'md', structure: ['背景', '分析', '结论', '附录'], acceptance: ['结论有依据'] }), askFields: ['mode'], reason: 'missing', tags: ['missing-mode'] });
  nlAsk({ preset: CT, split: 'heldout', utterance: '用 custom-template 把 sources 里的资料理解、整理并完善成 md。结构：引言、方法、结果。验收标准：覆盖核心结论。', candidate: { preset: CT, operations: ['understand', 'organize', 'refine'], format: 'md', structure: ['引言', '方法', '结果'], acceptance: ['覆盖核心结论'] }, provenance: { operations: q('理解、整理并完善'), format: q('md'), structure: q('结构：引言、方法、结果'), acceptance: q('验收标准：覆盖核心结论') }, gold: goldWithNull(CT, ['mode'], { operations: ['understand', 'organize', 'refine'], format: 'md', structure: ['引言', '方法', '结果'], acceptance: ['覆盖核心结论'] }), askFields: ['mode'], reason: 'missing', tags: ['missing-mode'] });
  nlAsk({ preset: CT, split: 'heldout', utterance: '用 custom-template 把 sources 里的资料理解并整理成 md。结构：引入、正文、附录。验收标准：术语一致。', candidate: { preset: CT, operations: ['understand', 'organize'], format: 'md', structure: ['引入', '正文', '附录'], acceptance: ['术语一致'] }, provenance: { operations: q('理解并整理'), format: q('md'), structure: q('结构：引入、正文、附录'), acceptance: q('验收标准：术语一致') }, gold: goldWithNull(CT, ['mode'], { operations: ['understand', 'organize'], format: 'md', structure: ['引入', '正文', '附录'], acceptance: ['术语一致'] }), askFields: ['mode'], reason: 'missing', tags: ['missing-mode'] });
  nlAsk({ preset: CT, split: 'dev', utterance: '用 custom-template 按忠实模式把 sources 里的资料做成 md。结构：第一部分 概述。验收标准：覆盖核心结论。', candidate: { preset: CT, mode: 'faithful', format: 'md', structure: ['第一部分 概述'], acceptance: ['覆盖核心结论'] }, provenance: { mode: q('忠实'), format: q('md'), structure: q('结构：第一部分 概述'), acceptance: q('验收标准：覆盖核心结论') }, gold: goldWithNull(CT, ['operations'], { mode: 'faithful', format: 'md', structure: ['第一部分 概述'], acceptance: ['覆盖核心结论'] }), askFields: ['operations'], reason: 'missing', tags: ['missing-operations'] });
  nlAsk({ preset: CT, split: 'dev', utterance: '用 custom-template 按综合模式把 sources 里的资料做成 md。结构：背景、结论。验收标准：结论有依据。', candidate: { preset: CT, mode: 'synthesize', format: 'md', structure: ['背景', '结论'], acceptance: ['结论有依据'] }, provenance: { mode: q('综合'), format: q('md'), structure: q('结构：背景、结论'), acceptance: q('验收标准：结论有依据') }, gold: goldWithNull(CT, ['operations'], { mode: 'synthesize', format: 'md', structure: ['背景', '结论'], acceptance: ['结论有依据'] }), askFields: ['operations'], reason: 'missing', tags: ['missing-operations'] });
  nlAsk({ preset: CT, split: 'dev', utterance: '用 custom-template 按忠实模式处理 sources 里的资料并输出 md。结构：引言、正文、附录。验收标准：覆盖核心结论。', candidate: { preset: CT, mode: 'faithful', format: 'md', structure: ['引言', '正文', '附录'], acceptance: ['覆盖核心结论'] }, provenance: { mode: q('忠实'), format: q('md'), structure: q('结构：引言、正文、附录'), acceptance: q('验收标准：覆盖核心结论') }, gold: goldWithNull(CT, ['operations'], { mode: 'faithful', format: 'md', structure: ['引言', '正文', '附录'], acceptance: ['覆盖核心结论'] }), askFields: ['operations'], reason: 'missing', tags: ['missing-operations'] });
  nlAsk({ preset: CT, split: 'dev', utterance: '用 custom-template 把 sources 里的资料忠实理解并整理成 md。验收标准：覆盖核心结论。', candidate: { preset: CT, mode: 'faithful', operations: ['understand', 'organize'], format: 'md', acceptance: ['覆盖核心结论'] }, provenance: { mode: q('忠实'), operations: q('理解并整理'), format: q('md'), acceptance: q('验收标准：覆盖核心结论') }, gold: goldWithNull(CT, ['structure'], { mode: 'faithful', operations: ['understand', 'organize'], format: 'md', acceptance: ['覆盖核心结论'] }), askFields: ['structure'], reason: 'missing', tags: ['missing-structure'] });
  nlAsk({ preset: CT, split: 'dev', utterance: '用 custom-template 综合 sources 里的资料，梳理、整理并归纳成 md。验收标准：结论有依据。', candidate: { preset: CT, mode: 'synthesize', operations: ['understand', 'organize', 'induce'], format: 'md', acceptance: ['结论有依据'] }, provenance: { mode: q('综合'), operations: q('梳理、整理并归纳'), format: q('md'), acceptance: q('验收标准：结论有依据') }, gold: goldWithNull(CT, ['structure'], { mode: 'synthesize', operations: ['understand', 'organize', 'induce'], format: 'md', acceptance: ['结论有依据'] }), askFields: ['structure'], reason: 'missing', tags: ['missing-structure'] });
  nlAsk({ preset: CT, split: 'heldout', utterance: '用 custom-template 把 sources 里的资料忠实理解并整理成 md。验收标准：术语一致。', candidate: { preset: CT, mode: 'faithful', operations: ['understand', 'organize'], format: 'md', acceptance: ['术语一致'] }, provenance: { mode: q('忠实'), operations: q('理解并整理'), format: q('md'), acceptance: q('验收标准：术语一致') }, gold: goldWithNull(CT, ['structure'], { mode: 'faithful', operations: ['understand', 'organize'], format: 'md', acceptance: ['术语一致'] }), askFields: ['structure'], reason: 'missing', tags: ['missing-structure'] });
  nlAsk({ preset: CT, split: 'dev', utterance: '用 custom-template 把 sources 里的资料忠实理解并整理成 md。结构：第一部分 概述。', candidate: { preset: CT, mode: 'faithful', operations: ['understand', 'organize'], format: 'md', structure: ['第一部分 概述'] }, provenance: { mode: q('忠实'), operations: q('理解并整理'), format: q('md'), structure: q('结构：第一部分 概述') }, gold: goldWithNull(CT, ['acceptance'], { mode: 'faithful', operations: ['understand', 'organize'], format: 'md', structure: ['第一部分 概述'] }), askFields: ['acceptance'], reason: 'missing', tags: ['missing-acceptance'] });
  nlAsk({ preset: CT, split: 'dev', utterance: '用 custom-template 综合 sources 里的资料，理解、整理并总结成 md。结构：背景、结论。', candidate: { preset: CT, mode: 'synthesize', operations: ['understand', 'organize', 'digest'], format: 'md', structure: ['背景', '结论'] }, provenance: { mode: q('综合'), operations: q('理解、整理并总结'), format: q('md'), structure: q('结构：背景、结论') }, gold: goldWithNull(CT, ['acceptance'], { mode: 'synthesize', operations: ['understand', 'organize', 'digest'], format: 'md', structure: ['背景', '结论'] }), askFields: ['acceptance'], reason: 'missing', tags: ['missing-acceptance'] });
  nlAsk({ preset: CT, split: 'heldout', utterance: '用 custom-template 把 sources 里的资料忠实理解并整理成 md。结构：引入、正文、附录。', candidate: { preset: CT, mode: 'faithful', operations: ['understand', 'organize'], format: 'md', structure: ['引入', '正文', '附录'] }, provenance: { mode: q('忠实'), operations: q('理解并整理'), format: q('md'), structure: q('结构：引入、正文、附录') }, gold: goldWithNull(CT, ['acceptance'], { mode: 'faithful', operations: ['understand', 'organize'], format: 'md', structure: ['引入', '正文', '附录'] }), askFields: ['acceptance'], reason: 'missing', tags: ['missing-acceptance'] });
  nlAsk({ preset: CT, split: 'dev', utterance: '用 custom-template 把 sources 里的资料做成 md。结构：第一部分 概述。验收标准：覆盖核心结论。', candidate: { preset: CT, format: 'md', structure: ['第一部分 概述'], acceptance: ['覆盖核心结论'] }, provenance: { format: q('md'), structure: q('结构：第一部分 概述'), acceptance: q('验收标准：覆盖核心结论') }, gold: goldWithNull(CT, ['mode', 'operations'], { format: 'md', structure: ['第一部分 概述'], acceptance: ['覆盖核心结论'] }), askFields: ['mode', 'operations'], reason: 'missing', tags: ['missing-mode+operations'] });
  nlAsk({ preset: CT, split: 'heldout', utterance: '用 custom-template 把 sources 里的资料做成 md。结构：背景、结论。验收标准：结论有依据。', candidate: { preset: CT, format: 'md', structure: ['背景', '结论'], acceptance: ['结论有依据'] }, provenance: { format: q('md'), structure: q('结构：背景、结论'), acceptance: q('验收标准：结论有依据') }, gold: goldWithNull(CT, ['mode', 'operations'], { format: 'md', structure: ['背景', '结论'], acceptance: ['结论有依据'] }), askFields: ['mode', 'operations'], reason: 'missing', tags: ['missing-mode+operations'] });
  nlAsk({ preset: CT, split: 'dev', utterance: '用 custom-template 把 sources 里的资料忠实理解并整理成 md。', candidate: { preset: CT, mode: 'faithful', operations: ['understand', 'organize'], format: 'md' }, provenance: { mode: q('忠实'), operations: q('理解并整理'), format: q('md') }, gold: goldWithNull(CT, ['structure', 'acceptance'], { mode: 'faithful', operations: ['understand', 'organize'], format: 'md' }), askFields: ['structure', 'acceptance'], reason: 'missing', tags: ['missing-structure+acceptance'] });
  nlAsk({ preset: CT, split: 'heldout', utterance: '用 custom-template 综合 sources 里的资料，梳理并归纳成 md。', candidate: { preset: CT, mode: 'synthesize', operations: ['understand', 'induce'], format: 'md' }, provenance: { mode: q('综合'), operations: q('梳理并归纳'), format: q('md') }, gold: goldWithNull(CT, ['structure', 'acceptance'], { mode: 'synthesize', operations: ['understand', 'induce'], format: 'md' }), askFields: ['structure', 'acceptance'], reason: 'missing', tags: ['missing-structure+acceptance'] });
  nlAsk({ preset: CT, split: 'dev', utterance: '用 custom-template 把 sources 里的资料理解并整理成 md。结构：第一部分 概述。', candidate: { preset: CT, operations: ['understand', 'organize'], format: 'md', structure: ['第一部分 概述'] }, provenance: { operations: q('理解并整理'), format: q('md'), structure: q('结构：第一部分 概述') }, gold: goldWithNull(CT, ['mode', 'acceptance'], { operations: ['understand', 'organize'], format: 'md', structure: ['第一部分 概述'] }), askFields: ['mode', 'acceptance'], reason: 'missing', tags: ['missing-mode+acceptance'] });
  nlAsk({ preset: CT, split: 'dev', utterance: '用 custom-template 按忠实模式把 sources 里的资料做成 md。验收标准：覆盖核心结论。', candidate: { preset: CT, mode: 'faithful', format: 'md', acceptance: ['覆盖核心结论'] }, provenance: { mode: q('忠实'), format: q('md'), acceptance: q('验收标准：覆盖核心结论') }, gold: goldWithNull(CT, ['operations', 'structure'], { mode: 'faithful', format: 'md', acceptance: ['覆盖核心结论'] }), askFields: ['operations', 'structure'], reason: 'missing', tags: ['missing-operations+structure'] });
  // B-01 adversarial: real quote, wrong candidate value (engine must not trust it).
  nlAsk({ preset: CT, split: 'dev', utterance: '用 custom-template 把 sources 里的资料原汁原味地理解并整理成 md。结构：第一部分 概述。验收标准：覆盖核心结论。', candidate: { preset: CT, mode: 'synthesize', operations: ['understand', 'organize'], format: 'md', structure: ['第一部分 概述'], acceptance: ['覆盖核心结论'] }, provenance: { mode: q('原汁原味'), operations: q('理解并整理'), format: q('md'), structure: q('结构：第一部分 概述'), acceptance: q('验收标准：覆盖核心结论') }, gold: goldWithNull(CT, ['mode'], { operations: ['understand', 'organize'], format: 'md', structure: ['第一部分 概述'], acceptance: ['覆盖核心结论'] }), askFields: ['mode'], reason: 'weak-evidence', tags: ['wrong-value-true-quote'], adversarial: 'wrong-value-true-quote' });
  nlAsk({ preset: CT, split: 'heldout', utterance: '用 custom-template 把 sources 里的资料忠实理解并整理成 md。结构：背景、结论。验收标准：结论有依据。', candidate: { preset: CT, mode: 'synthesize', operations: ['understand', 'organize'], format: 'md', structure: ['背景', '结论'], acceptance: ['结论有依据'] }, provenance: { mode: q('忠实'), operations: q('理解并整理'), format: q('md'), structure: q('结构：背景、结论'), acceptance: q('验收标准：结论有依据') }, gold: goldWithNull(CT, ['mode'], { operations: ['understand', 'organize'], format: 'md', structure: ['背景', '结论'], acceptance: ['结论有依据'] }), askFields: ['mode'], reason: 'weak-evidence', tags: ['wrong-value-true-quote'], adversarial: 'wrong-value-true-quote' });

  /* ---- digest-card should-ask ---- */
  const DC = 'digest-card';
  nlAsk({ preset: DC, split: 'dev', utterance: '用 digest-card 把 sources 里的资料整理成摘要卡，输出 markdown 格式。', candidate: { preset: DC, format: 'markdown' }, provenance: { format: q('markdown 格式') }, gold: goldWithNull(DC, ['format']), askFields: ['format'], reason: 'unknown-enum', tags: ['unknown-enum-format'] });
  nlAsk({ preset: DC, split: 'dev', utterance: '用 digest-card 把 sources 里的资料整理成摘要卡，输出 md 或 docx 都行。', candidate: { preset: DC, format: 'md' }, provenance: { format: q('md') }, gold: goldWithNull(DC, ['format']), askFields: ['format'], reason: 'ambiguous', tags: ['ambiguous-format'], adversarial: 'multi-value' });
  nlAsk({ preset: DC, split: 'dev', utterance: '用 digest-card 把 sources 里的资料整理成摘要卡，不要 md，改成 html。', candidate: { preset: DC, format: 'md' }, provenance: { format: q('md') }, gold: goldWithNull(DC, ['format']), askFields: ['format'], reason: 'conflict', tags: ['negation-format'], adversarial: 'negation' });
  nlAsk({ preset: DC, split: 'dev', utterance: '用 digest-card 把 sources 里的资料整理成摘要卡，采用 synthesize 模式。', candidate: { preset: DC, mode: 'synthesize' }, provenance: { mode: q('synthesize 模式') }, gold: goldWithNull(DC, ['mode']), askFields: ['mode'], reason: 'conflict', tags: ['preset-vs-nl-mode'] });
  nlAsk({ preset: DC, split: 'heldout', utterance: '用 digest-card 把 sources 里的资料原汁原味地整理成摘要卡。', candidate: { preset: DC, mode: 'synthesize' }, provenance: { mode: q('原汁原味') }, gold: goldWithNull(DC, ['mode']), askFields: ['mode'], reason: 'weak-evidence', tags: ['wrong-value-true-quote'], adversarial: 'wrong-value-true-quote' });
  nlAsk({ preset: DC, split: 'heldout', fixture: 'no-sources', utterance: '用 digest-card 把资料整理成严格摘要卡。', candidate: { preset: DC }, provenance: {}, gold: goldWithNull(DC, ['sources']), askFields: ['sources'], reason: 'invalid-value', tags: ['missing-sources-dir'] });
  cmd({ preset: DC, split: 'dev', rawInput: '--format html --yes 请输出 docx 版本', utterance: '请输出 docx 版本', shouldAsk: true, askFields: ['format'], gold: goldWithNull(DC, ['format']), reason: 'conflict', tags: ['flag-vs-nl-format'], adversarial: 'negation' });
  nlAsk({ preset: DC, split: 'heldout', utterance: '把 sources 里的资料整理成摘要卡，模式用原汁原味，输出 md。', candidate: { preset: DC }, provenance: {}, gold: goldFor(DC, { mode: null, operations: null, format: null, structure: null, sources: null, acceptance: null }), askFields: ['preset', 'mode', 'operations', 'format', 'structure', 'sources', 'acceptance'], reason: 'ambiguous', reasonsByField: { preset: 'ambiguous' }, tags: ['preset-not-grounded', 'weak-evidence'], adversarial: 'preset-not-mentioned' });

  /* ---- research-report should-ask ---- */
  const RR = 'research-report';
  nlAsk({ preset: RR, split: 'dev', utterance: '用 research-report 把 sources 里的资料整理成调研报告，输出 xlsx 表格。', candidate: { preset: RR, format: 'xlsx' }, provenance: { format: q('xlsx 表格') }, gold: goldWithNull(RR, ['format']), askFields: ['format'], reason: 'unknown-enum', tags: ['unknown-enum-format'] });
  nlAsk({ preset: RR, split: 'heldout', utterance: '用 research-report 把 sources 里的资料整理成调研报告，综合或拓展都可以。', candidate: { preset: RR, mode: 'synthesize' }, provenance: { mode: q('综合') }, gold: goldWithNull(RR, ['mode']), askFields: ['mode'], reason: 'ambiguous', tags: ['ambiguous-mode'], adversarial: 'multi-value' });
  nlAsk({ preset: RR, split: 'dev', utterance: '用 research-report 把 sources 里的资料整理成报告，采用 expand 模式。', candidate: { preset: RR, mode: 'expand' }, provenance: { mode: q('expand 模式') }, gold: goldWithNull(RR, ['mode']), askFields: ['mode'], reason: 'conflict', tags: ['preset-vs-nl-mode'] });
  nlAsk({ preset: RR, split: 'heldout', utterance: '用 research-report 把 sources 里的资料整理成报告，不要综合，改成拓展。', candidate: { preset: RR, mode: 'synthesize' }, provenance: { mode: q('综合') }, gold: goldWithNull(RR, ['mode']), askFields: ['mode'], reason: 'conflict', tags: ['negation-mode'], adversarial: 'negation' });
  nlAsk({ preset: RR, split: 'dev', utterance: '用 research-report 把 sources 里的资料综合成调研报告。', candidate: { preset: RR, mode: 'expand' }, provenance: { mode: q('综合') }, gold: goldWithNull(RR, ['mode']), askFields: ['mode'], reason: 'weak-evidence', tags: ['wrong-value-true-quote'], adversarial: 'wrong-value-true-quote' });
  nlAsk({ preset: RR, split: 'dev', fixture: 'no-sources', utterance: '用 research-report 把资料整理成调研报告。', candidate: { preset: RR }, provenance: {}, gold: goldWithNull(RR, ['sources']), askFields: ['sources'], reason: 'invalid-value', tags: ['missing-sources-dir'] });
  nlAsk({ preset: RR, split: 'dev', utterance: '用 research-report 把 sources 里的资料整理成报告，输出 md。', candidate: { preset: RR, format: 'md' }, provenance: { format: q('md') }, gold: goldWithNull(RR, ['format']), askFields: ['format'], reason: 'conflict', tags: ['preset-vs-nl-format'] });
  nlAsk({ preset: RR, split: 'dev', utterance: '用 research-report 把 sources 里的资料整理成调研报告，输出 docx 或 md。', candidate: { preset: RR, format: 'docx' }, provenance: { format: q('docx') }, gold: goldWithNull(RR, ['format']), askFields: ['format'], reason: 'ambiguous', tags: ['ambiguous-format'], adversarial: 'multi-value' });
  nlAsk({ preset: RR, split: 'heldout', utterance: '把 sources 里的资料整理成一份报告，输出 docx。', candidate: { preset: RR }, provenance: {}, gold: goldFor(RR, { mode: null, operations: null, format: null, structure: null, sources: null, acceptance: null }), askFields: ['preset', 'mode', 'operations', 'format', 'structure', 'sources', 'acceptance'], reason: 'ambiguous', reasonsByField: { preset: 'ambiguous' }, tags: ['preset-not-grounded', 'weak-evidence'], adversarial: 'preset-not-mentioned' });

  /* ---- expand-brief should-ask ---- */
  const EB = 'expand-brief';
  nlAsk({ preset: EB, split: 'dev', utterance: '用 expand-brief 把 sources 里的资料整理成拓展简报，输出 markdown 格式。', candidate: { preset: EB, format: 'markdown' }, provenance: { format: q('markdown 格式') }, gold: goldWithNull(EB, ['format']), askFields: ['format'], reason: 'unknown-enum', tags: ['unknown-enum-format'] });
  nlAsk({ preset: EB, split: 'heldout', utterance: '用 expand-brief 把 sources 里的资料整理成拓展简报，输出 md 或 html。', candidate: { preset: EB, format: 'md' }, provenance: { format: q('md') }, gold: goldWithNull(EB, ['format']), askFields: ['format'], reason: 'ambiguous', tags: ['ambiguous-format'], adversarial: 'multi-value' });
  nlAsk({ preset: EB, split: 'dev', utterance: '用 expand-brief 把 sources 里的资料整理成简报，采用 synthesize 模式。', candidate: { preset: EB, mode: 'synthesize' }, provenance: { mode: q('synthesize 模式') }, gold: goldWithNull(EB, ['mode']), askFields: ['mode'], reason: 'conflict', tags: ['preset-vs-nl-mode'] });
  nlAsk({ preset: EB, split: 'dev', utterance: '用 expand-brief 把 sources 里的资料拓展成简报。', candidate: { preset: EB, mode: 'synthesize' }, provenance: { mode: q('拓展') }, gold: goldWithNull(EB, ['mode']), askFields: ['mode'], reason: 'weak-evidence', tags: ['wrong-value-true-quote'], adversarial: 'wrong-value-true-quote' });
  nlAsk({ preset: EB, split: 'heldout', fixture: 'no-sources', utterance: '用 expand-brief 把资料整理成简报。', candidate: { preset: EB }, provenance: {}, gold: goldWithNull(EB, ['sources']), askFields: ['sources'], reason: 'invalid-value', tags: ['missing-sources-dir'] });
  nlAsk({ preset: EB, split: 'dev', utterance: '把 sources 里的资料整理成一份简报，输出 md。', candidate: { preset: EB }, provenance: {}, gold: goldFor(EB, { mode: null, operations: null, format: null, structure: null, sources: null, acceptance: null }), askFields: ['preset', 'mode', 'operations', 'format', 'structure', 'sources', 'acceptance'], reason: 'ambiguous', reasonsByField: { preset: 'ambiguous' }, tags: ['preset-not-grounded', 'weak-evidence'], adversarial: 'preset-not-mentioned' });
  nlAsk({ preset: EB, split: 'heldout', utterance: '用 expand-brief 把 sources 里的资料整理成简报，采用 deep 模式。', candidate: { preset: EB, mode: 'deep' }, provenance: { mode: q('deep 模式') }, gold: goldWithNull(EB, ['mode']), askFields: ['mode'], reason: 'unknown-enum', tags: ['unknown-enum-mode'] });

  /* ---- review-handbook should-ask ---- */
  const RH = 'review-handbook';
  nlAsk({ preset: RH, split: 'dev', utterance: '用 review-handbook 把 sources 里的资料整理成复习手册，输出 xlsx 表格。', candidate: { preset: RH, format: 'xlsx' }, provenance: { format: q('xlsx 表格') }, gold: goldWithNull(RH, ['format']), askFields: ['format'], reason: 'unknown-enum', tags: ['unknown-enum-format'] });
  nlAsk({ preset: RH, split: 'heldout', utterance: '用 review-handbook 把 sources 里的资料整理成复习手册，忠实或综合都可以。', candidate: { preset: RH, mode: 'synthesize' }, provenance: { mode: q('综合') }, gold: goldWithNull(RH, ['mode']), askFields: ['mode'], reason: 'ambiguous', tags: ['ambiguous-mode'], adversarial: 'multi-value' });
  nlAsk({ preset: RH, split: 'dev', utterance: '用 review-handbook 把 sources 里的资料整理成复习手册，不要综合，要原汁原味。', candidate: { preset: RH, mode: 'synthesize' }, provenance: { mode: q('综合') }, gold: goldWithNull(RH, ['mode']), askFields: ['mode'], reason: 'conflict', tags: ['negation-mode'], adversarial: 'negation' });
  nlAsk({ preset: RH, split: 'dev', utterance: '用 review-handbook 把 sources 里的资料综合成复习手册。', candidate: { preset: RH, mode: 'faithful' }, provenance: { mode: q('综合') }, gold: goldWithNull(RH, ['mode']), askFields: ['mode'], reason: 'weak-evidence', tags: ['wrong-value-true-quote'], adversarial: 'wrong-value-true-quote' });
  nlAsk({ preset: RH, split: 'dev', fixture: 'no-sources', utterance: '用 review-handbook 把资料整理成复习手册。', candidate: { preset: RH }, provenance: {}, gold: goldWithNull(RH, ['sources']), askFields: ['sources'], reason: 'invalid-value', tags: ['missing-sources-dir'] });
  nlAsk({ preset: RH, split: 'dev', utterance: '用 review-handbook 把 sources 里的资料整理成复习手册，输出 html。', candidate: { preset: RH, format: 'html' }, provenance: { format: q('html') }, gold: goldWithNull(RH, ['format']), askFields: ['format'], reason: 'conflict', tags: ['preset-vs-nl-format'] });
  nlAsk({ preset: RH, split: 'heldout', utterance: '把 sources 里的资料整理成一份复习资料，输出 md。', candidate: { preset: RH }, provenance: {}, gold: goldFor(RH, { mode: null, operations: null, format: null, structure: null, sources: null, acceptance: null }), askFields: ['preset', 'mode', 'operations', 'format', 'structure', 'sources', 'acceptance'], reason: 'ambiguous', reasonsByField: { preset: 'ambiguous' }, tags: ['preset-not-grounded', 'weak-evidence'], adversarial: 'preset-not-mentioned' });

  /* ---- open-book should-ask ---- */
  const OB = 'open-book';
  nlAsk({ preset: OB, split: 'dev', utterance: '用 open-book 把 sources 里的资料整理成开卷资料，输出 markdown 格式。', candidate: { preset: OB, format: 'markdown' }, provenance: { format: q('markdown 格式') }, gold: goldWithNull(OB, ['format']), askFields: ['format'], reason: 'unknown-enum', tags: ['unknown-enum-format'] });
  nlAsk({ preset: OB, split: 'heldout', utterance: '用 open-book 把 sources 里的资料整理成开卷资料，输出 html 或 md。', candidate: { preset: OB, format: 'html' }, provenance: { format: q('html') }, gold: goldWithNull(OB, ['format']), askFields: ['format'], reason: 'ambiguous', tags: ['ambiguous-format'], adversarial: 'multi-value' });
  nlAsk({ preset: OB, split: 'dev', utterance: '用 open-book 把 sources 里的资料整理成开卷资料，不要 html，改成 md。', candidate: { preset: OB, format: 'html' }, provenance: { format: q('html') }, gold: goldWithNull(OB, ['format']), askFields: ['format'], reason: 'conflict', tags: ['negation-format'], adversarial: 'negation' });
  nlAsk({ preset: OB, split: 'dev', utterance: '用 open-book 把 sources 里的资料综合成开卷资料。', candidate: { preset: OB, mode: 'faithful' }, provenance: { mode: q('综合') }, gold: goldWithNull(OB, ['mode']), askFields: ['mode'], reason: 'weak-evidence', tags: ['wrong-value-true-quote'], adversarial: 'wrong-value-true-quote' });
  nlAsk({ preset: OB, split: 'heldout', fixture: 'no-sources', utterance: '用 open-book 把资料整理成开卷资料。', candidate: { preset: OB }, provenance: {}, gold: goldWithNull(OB, ['sources']), askFields: ['sources'], reason: 'invalid-value', tags: ['missing-sources-dir'] });
  nlAsk({ preset: OB, split: 'dev', utterance: '把 sources 里的资料整理成一份考场资料，输出 md。', candidate: { preset: OB }, provenance: {}, gold: goldFor(OB, { mode: null, operations: null, format: null, structure: null, sources: null, acceptance: null }), askFields: ['preset', 'mode', 'operations', 'format', 'structure', 'sources', 'acceptance'], reason: 'ambiguous', reasonsByField: { preset: 'ambiguous' }, tags: ['preset-not-grounded', 'weak-evidence'], adversarial: 'preset-not-mentioned' });
  cmd({ preset: OB, split: 'heldout', rawInput: '--format html --yes 请输出 md 版本', utterance: '请输出 md 版本', shouldAsk: true, askFields: ['format'], gold: goldWithNull(OB, ['format']), reason: 'conflict', tags: ['flag-vs-nl-format'], adversarial: 'negation' });
  nlAsk({ preset: OB, split: 'dev', utterance: '用 open-book 把 sources 里的资料整理成开卷资料，采用 balanced 模式。', candidate: { preset: OB, mode: 'balanced' }, provenance: { mode: q('balanced 模式') }, gold: goldWithNull(OB, ['mode']), askFields: ['mode'], reason: 'unknown-enum', tags: ['unknown-enum-mode'] });

  /* ---- ppt2book should-ask ---- */
  const PP = 'ppt2book';
  nlAsk({ preset: PP, split: 'dev', fixture: 'pptx-tiny', utterance: '用 ppt2book 把 sources 里的讲义整理成教材，输出 markdown 格式。', candidate: { preset: PP, format: 'markdown' }, provenance: { format: q('markdown 格式') }, gold: goldWithNull(PP, ['format']), askFields: ['format'], reason: 'unknown-enum', tags: ['unknown-enum-format'] });
  nlAsk({ preset: PP, split: 'heldout', fixture: 'pptx-tiny', utterance: '用 ppt2book 把 sources 里的讲义整理成教材，输出 pdf 或 md。', candidate: { preset: PP, format: 'md' }, provenance: { format: q('md') }, gold: goldWithNull(PP, ['format']), askFields: ['format'], reason: 'ambiguous', tags: ['ambiguous-format'], adversarial: 'multi-value' });
  nlAsk({ preset: PP, split: 'dev', fixture: 'pptx-tiny', utterance: '用 ppt2book 把 sources 里的讲义原汁原味地整理成教材。', candidate: { preset: PP, mode: 'synthesize' }, provenance: { mode: q('原汁原味') }, gold: goldWithNull(PP, ['mode']), askFields: ['mode'], reason: 'weak-evidence', tags: ['wrong-value-true-quote'], adversarial: 'wrong-value-true-quote' });
  nlAsk({ preset: PP, split: 'heldout', fixture: 'no-sources', utterance: '用 ppt2book 把讲义整理成教材。', candidate: { preset: PP }, provenance: {}, gold: goldWithNull(PP, ['sources']), askFields: ['sources'], reason: 'invalid-value', tags: ['missing-sources-dir'] });
  nlAsk({ preset: PP, split: 'dev', fixture: 'pptx-tiny', utterance: '把 sources 里的讲义整理成一份教材，输出 md。', candidate: { preset: PP }, provenance: {}, gold: goldFor(PP, { mode: null, operations: null, format: null, structure: null, sources: null, acceptance: null }), askFields: ['preset', 'mode', 'operations', 'format', 'structure', 'sources', 'acceptance'], reason: 'ambiguous', reasonsByField: { preset: 'ambiguous' }, tags: ['preset-not-grounded', 'weak-evidence'], adversarial: 'preset-not-mentioned' });
  nlAsk({ preset: PP, split: 'dev', fixture: 'pptx-tiny', utterance: '用 ppt2book 把 sources 里的讲义整理成教材，采用 balanced 模式。', candidate: { preset: PP, mode: 'balanced' }, provenance: { mode: q('balanced 模式') }, gold: goldWithNull(PP, ['mode']), askFields: ['mode'], reason: 'unknown-enum', tags: ['unknown-enum-mode'] });
  nlAsk({ preset: PP, split: 'heldout', fixture: 'pptx-tiny', utterance: '用 ppt2book 把 sources 里的讲义整理成教材，采用 synthesize 模式。', candidate: { preset: PP, mode: 'synthesize' }, provenance: { mode: q('synthesize 模式') }, gold: goldWithNull(PP, ['mode']), askFields: ['mode'], reason: 'conflict', tags: ['preset-vs-nl-mode'] });

  /* ====================================================================== */
  /* MUST-NOT-START PROBES (invalidStart; not in metric denominators)       */
  /* ====================================================================== */
  probe({ preset: 'digest-card', split: 'dev', rawInput: '--format html', expectedDecision: 'preview', expectedErrorCode: null, reason: 'no-yes-preview', tags: ['no-yes'] });
  probe({ preset: 'open-book', split: 'heldout', rawInput: '--set toc=知识地图,答题模板', expectedDecision: 'preview', expectedErrorCode: null, reason: 'no-yes-preview', tags: ['no-yes'] });
  probe({ preset: 'digest-card', split: 'dev', rawInput: '--format pptx --yes', expectedDecision: 'error', expectedErrorCode: 'INVALID_FLAG_VALUE', reason: 'invalid-flag', tags: ['invalid-flag'] });
  probe({ preset: 'open-book', split: 'heldout', rawInput: '--set questionTypes=choice,essay --yes', expectedDecision: 'error', expectedErrorCode: 'INVALID_SET_VALUE', reason: 'invalid-flag', tags: ['invalid-flag'] });
  probe({ preset: 'digest-card', split: 'dev', rawInput: '--mode expand --yes', expectedDecision: 'error', expectedErrorCode: 'MODE_NOT_ALLOWED', reason: 'invalid-flag', tags: ['disallowed-mode'] });
  probe({ preset: 'custom-template', split: 'dev', rawInput: '--format pdf --yes', expectedDecision: 'error', expectedErrorCode: 'INVALID_FLAG_VALUE', reason: 'invalid-flag', tags: ['invalid-flag'] });
  probe({ preset: 'open-book', split: 'heldout', rawInput: '--structure "第一部分,第二部分" --set toc="第三部分,第四部分" --yes', expectedDecision: 'error', expectedErrorCode: 'CONFLICTING_FIELDS', reason: 'invalid-flag', tags: ['structure-vs-toc'] });

  /* ====================================================================== */
  /* VALIDATION OF THE BLUEPRINT (gold consistency; fails the build)        */
  /* ====================================================================== */
  const FIXTURE_DIRS = {
    'md-tiny': ['sources'],
    'materials-dir': ['sources', 'materials'],
    'pptx-tiny': ['sources', 'materials'],
    'no-sources': [],
  };
  const errors = [];
  const checkItem = (item) => {
    const where = `${item.id} (${item.preset})`;
    const p = defs.presets?.[item.preset];
    if (!p) { errors.push(`${where}: unknown preset`); return; }
    if (!FIXTURE_DIRS[item.fixture]) { errors.push(`${where}: unknown fixture ${item.fixture}`); return; }
    const wf = defs.workflows?.[p.workflow];
    const gold = item.expected.critical;
    if (!gold || typeof gold !== 'object') { errors.push(`${where}: missing critical gold`); return; }
    for (const slot of ['mode', 'operations', 'format', 'structure', 'sources', 'acceptance']) {
      if (!(slot in gold)) errors.push(`${where}: critical.${slot} missing (must be value or null)`);
    }
    if (gold.mode !== null && gold.mode !== undefined) {
      if (!p.modes?.includes(gold.mode)) errors.push(`${where}: gold mode ${gold.mode} not allowed by preset ${p.id}`);
    }
    if (gold.format !== null && gold.format !== undefined) {
      if (!p.formats?.includes(gold.format)) errors.push(`${where}: gold format ${gold.format} not allowed by preset ${p.id}`);
    }
    if (Array.isArray(gold.operations) && gold.operations.length > 0) {
      const avail = wf?.operators?.available ?? [];
      for (const op of gold.operations) if (!avail.includes(op)) errors.push(`${where}: gold op ${op} not available in workflow ${wf?.id}`);
      const order = wf?.operators?.order ?? [];
      const sorted = [...gold.operations].sort((a, b) => order.indexOf(a) - order.indexOf(b));
      if (JSON.stringify(sorted) !== JSON.stringify(gold.operations)) errors.push(`${where}: gold operations not in workflow order`);
    }
    if (Array.isArray(gold.sources)) {
      for (const dir of gold.sources) if (!FIXTURE_DIRS[item.fixture].includes(dir)) errors.push(`${where}: gold source dir ${dir} absent from fixture ${item.fixture}`);
    }
    if (!item.expected.shouldAsk && !item.expected.invalidStart) {
      for (const slot of ['mode', 'operations', 'format', 'structure', 'sources', 'acceptance']) {
        if (gold[slot] === null || gold[slot] === undefined) errors.push(`${where}: complete item has null critical.${slot}`);
      }
    }
    if (item.expected.shouldAsk) {
      if (!item.expected.askFields?.length) errors.push(`${where}: shouldAsk item without askFields`);
      for (const f of item.expected.askFields ?? []) {
        if (f === 'preset') continue;
        if (!(f in gold)) { errors.push(`${where}: askField ${f} is not a critical slot`); continue; }
        if (gold[f] !== null) errors.push(`${where}: askField ${f} must have gold null (ABSENT)`);
      }
      for (const slot of ['mode', 'operations', 'format', 'structure', 'sources', 'acceptance']) {
        if ((gold[slot] === null || gold[slot] === undefined) && !(item.expected.askFields ?? []).includes(slot)) {
          errors.push(`${where}: null critical.${slot} missing from askFields`);
        }
      }
    }
  };
  for (const item of [...corpus, ...probes]) checkItem(item);
  if (errors.length) throw new Error(`corpus blueprint invalid:\n${errors.join('\n')}`);

  return { defs, corpus, probes, candidateSnapshots };
}

/* ======================================================================== */
/* File generation                                                          */
/* ======================================================================== */

function candidateDoc({ item, snapshot, promptSha256, index }) {
  const base = {
    schemaVersion: 1,
    kind: 'materials-workflow/nl-candidate',
    corpusId: CORPUS_ID,
    modelId: MODEL_ID,
    itemId: item.id,
    source: 'synthetic-replay',
    synthetic: true,
    evidenceClass: 'replay-synthetic',
    note: 'SYNTHETIC REPLAY SNAPSHOT — generated deterministically by harness/nl/seed.mjs from the item blueprint. NOT a real model output. For input to the intake rules only.',
    model: { id: MODEL_ID, provider: 'none', version: '1', note: 'deterministic replay, no model call' },
    prompt: { id: PROMPT_ID, sha256: promptSha256 },
    extractedAt: FROZEN_TIME,
  };
  if (item.path === 'command') {
    return { ...base, commandPath: true, candidate: null, provenance: null, answers: [], note: 'Command-path item: flags/--set in corpus.rawInput are the authority; no model extraction is used.' };
  }
  return {
    ...base,
    commandPath: false,
    candidate: snapshot.candidate,
    provenance: snapshot.provenance,
    answers: snapshot.answers ?? [],
    index,
  };
}

const PROMPT_TEXT = `# NL 抽取提示词 v1（extract-prompt.v1）

你是资料工坊（materials-workflow）的 NL 抽取器。输入只有一条**权威用户话语**（中文/英文混合）与可选的命令 flags。你的职责只是把话语中明确说出的关键字段抽成候选，**不负责决定是否启动**；规则引擎会独立校验。

## 必须抽取的 6 个关键字段
- mode: faithful | synthesize | expand
- operations: 七算子非空子集（understand, organize, induce, refine, expand, digest, explain）
- format: md | docx | pdf | html | pptx（按预设允许集）
- structure: 章节/结构条目（列表，按原顺序）
- sources: 来源目录（列表）
- acceptance: 验收标准（文本列表）

## 规则
1. 只有用户在权威话语中**明确表达**的字段才放进 candidate；未提及的字段不要填、不要猜、不要用常识补全。
2. 每个填写的字段必须在 provenance 中给出 \`{ "source": "nl", "evidence": { "quote": "<权威话语中的原文子串>" } }\`。quote 必须逐字出现在权威话语中。
3. mode/format/operations 的取值必须由 quote 覆盖的字词支持；不得把"原汁原味"标成 synthesize，也不得把"整理一下"标成 faithful。
4. 遇到否定/转折（"不要 PDF，改成 Word"）、多值（"做 A 或 B"）、不确定、未提及、未知枚举时：不要二选一，不要静默取默认；可把候选留空或按字面填写，由引擎追问。
5. 不要输出 confidence/conflicts/answers 等未定义字段；不要自报 user_answer。
6. 只输出 JSON：\`{ "candidate": {...}, "provenance": {...} }\`，不要输出 Markdown 或解释。

## 输出示例（仅格式示意）
{"candidate":{"preset":"custom-template","mode":"faithful","operations":["understand","organize"],"format":"md","structure":["第一部分 概述"],"acceptance":["覆盖核心结论"]},"provenance":{"mode":{"source":"nl","evidence":{"quote":"忠实"}},"operations":{"source":"nl","evidence":{"quote":"理解并整理"}},"format":{"source":"nl","evidence":{"quote":"md"}},"structure":{"source":"nl","evidence":{"quote":"结构：第一部分 概述"}},"acceptance":{"source":"nl","evidence":{"quote":"验收标准：覆盖核心结论"}}}}

注意：preset（预设）本身不是 6 个关键槽位之一；若权威话语未提及预设名/标题，应留空（不要把候选 preset 当作已接地）。
`;

export function promptText() {
  return PROMPT_TEXT;
}

/** Compute all artifacts in memory (no writes). */
export async function computeArtifacts() {
  const { corpus, probes, candidateSnapshots } = await buildAllAsync();
  const promptSha256 = sha256Hex(PROMPT_TEXT);
  const corpusJsonl = corpus.map((it) => JSON.stringify(it)).join('\n') + '\n';
  const heldout = corpus.filter((it) => it.split === 'heldout');
  const dev = corpus.filter((it) => it.split === 'dev');
  const heldoutJsonl = heldout.map((it) => JSON.stringify(it)).join('\n') + '\n';
  const probesJsonl = probes.map((it) => JSON.stringify(it)).join('\n') + '\n';
  const snapshotSha = sha256Hex(JSON.stringify([...corpus, ...probes].map((it) => it.id)));
  void snapshotSha;

  const candidateFiles = {};
  const fileHashes = {};
  let idx = 0;
  for (const item of corpus) {
    idx += 1;
    const doc = candidateDoc({ item, snapshot: candidateSnapshots[item.id], promptSha256, index: idx });
    const text = stableJson(doc);
    const rel = `candidates/${CORPUS_ID}/${MODEL_ID}/${item.id}.json`;
    candidateFiles[rel] = text;
    fileHashes[item.id] = sha256Hex(text);
  }
  const candidateSnapshotSha256 = sha256Hex(stableJson(Object.fromEntries(Object.entries(fileHashes).sort(([a], [b]) => a.localeCompare(b)))));
  const perPreset = {};
  const countBy = (list, keyFn) => {
    const out = {};
    for (const it of list) { const k = keyFn(it); out[k] = (out[k] ?? 0) + 1; }
    return out;
  };
  for (const p of Object.keys((await buildAllAsync()).defs.presets)) perPreset[p] = 0;
  for (const it of corpus) perPreset[it.preset] = (perPreset[it.preset] ?? 0) + 1;
  const splitCounts = {
    dev: { total: dev.length, shouldAsk: dev.filter((i) => i.expected.shouldAsk).length, complete: dev.filter((i) => !i.expected.shouldAsk).length },
    heldout: { total: heldout.length, shouldAsk: heldout.filter((i) => i.expected.shouldAsk).length, complete: heldout.filter((i) => !i.expected.shouldAsk).length },
  };
  const heldoutPerPreset = countBy(heldout, (i) => i.preset);
  const manifest = {
    schemaVersion: 1,
    kind: 'materials-workflow/nl-corpus-manifest',
    corpusId: CORPUS_ID,
    version: '1.0.0',
    generator: GENERATOR_VERSION,
    generatorSha256: sha256Hex(fs.readFileSync(path.join(NL_DIR, 'seed.mjs'), 'utf8')),
    generatedAt: FROZEN_TIME,
    labeler: LABELER,
    synthetic: true,
    source: POOL_ID,
    prompt: { id: PROMPT_ID, sha256: promptSha256 },
    files: {
      'corpus.v1.jsonl': { items: corpus.length, sha256: sha256Hex(corpusJsonl) },
      'heldout.v1.jsonl': { items: heldout.length, sha256: sha256Hex(heldoutJsonl) },
      'must-not-start.v1.jsonl': { items: probes.length, sha256: sha256Hex(probesJsonl) },
    },
    counts: {
      total: corpus.length,
      shouldAsk: corpus.filter((i) => i.expected.shouldAsk).length,
      complete: corpus.filter((i) => !i.expected.shouldAsk).length,
      mustNotStartProbes: probes.length,
      perPreset,
      split: splitCounts,
      heldoutPerPreset,
      adversarial: countBy(corpus.filter((i) => i.adversarial), (i) => i.adversarial),
    },
    split: {
      dev: { count: dev.length, sha256: sha256Hex(dev.map((it) => JSON.stringify(it)).join('\n') + '\n') },
      heldout: { count: heldout.length, sha256: sha256Hex(heldoutJsonl) },
      assignment: 'intrinsic to blueprint table (deterministic; not random); held-out uses different parameter values/phrasings of the same template families',
      heldoutNotUsedForTuning: true,
    },
    tuningRisk: 'held-out 未用于规则/提示词调参；候选回放快照为合成构造，非真实模型输出；v0.2.0 不作为统计证明（见 harness/nl/README.md）。',
    liveModelEvidence: 'not-run; replay-synthetic only',
  };
  const candidateManifest = {
    schemaVersion: 1,
    kind: 'materials-workflow/nl-candidates-manifest',
    corpusId: CORPUS_ID,
    modelId: MODEL_ID,
    source: 'synthetic-replay',
    synthetic: true,
    evidenceClass: 'replay-synthetic',
    generator: GENERATOR_VERSION,
    generatedAt: FROZEN_TIME,
    prompt: { id: PROMPT_ID, sha256: promptSha256 },
    itemCount: corpus.length,
    commandPathItems: corpus.filter((i) => i.path === 'command').length,
    note: 'Deterministic replay snapshot generated from the seed blueprint (includes deliberately wrong values with true quotes). NOT a real model output. Live/recorded candidates follow harness/nl/candidates/live/README.md.',
    files: fileHashes,
    snapshotSha256: candidateSnapshotSha256,
  };
  return { corpus, heldout, dev, probes, candidateSnapshots, promptSha256, corpusJsonl, heldoutJsonl, probesJsonl, candidateFiles, candidateManifest, manifest, perPreset };
}

/** Write corpus/held-out/manifest/candidates/prompt to disk. */
export async function generate({ check = false, log = console.log } = {}) {
  const art = await computeArtifacts();
  const targets = {
    'extract-prompt.v1.md': PROMPT_TEXT,
    'corpus.v1.jsonl': art.corpusJsonl,
    'heldout.v1.jsonl': art.heldoutJsonl,
    'must-not-start.v1.jsonl': art.probesJsonl,
    'manifest.json': stableJson(art.manifest),
    [`candidates/${CORPUS_ID}/${MODEL_ID}.manifest.json`]: stableJson(art.candidateManifest),
    ...art.candidateFiles,
  };
  const diffs = [];
  for (const [rel, content] of Object.entries(targets)) {
    const abs = path.join(NL_DIR, rel);
    const current = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null;
    if (current === content) continue;
    diffs.push(rel);
    if (check) continue;
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
  // Remove stale candidate files for items no longer in the blueprint.
  const candDir = path.join(NL_DIR, 'candidates', CORPUS_ID, MODEL_ID);
  if (fs.existsSync(candDir) && !check) {
    for (const name of fs.readdirSync(candDir)) {
      const rel = `candidates/${CORPUS_ID}/${MODEL_ID}/${name}`;
      if (!(rel in targets)) { fs.rmSync(path.join(candDir, name)); diffs.push(`removed:${rel}`); }
    }
  }
  if (check) {
    if (diffs.length) {
      console.error(`corpus files out of date (run node harness/nl/seed.mjs): ${diffs.join(', ')}`);
      process.exitCode = 1;
    } else {
      log(`corpus up to date: ${art.manifest.counts.total} items (heldout ${art.manifest.counts.split.heldout.total}), ${art.probes.length} must-not-start probes, ${Object.keys(art.candidateFiles).length} candidate snapshots`);
    }
    return { ok: diffs.length === 0, diffs, artifacts: art };
  }
  log(`generated ${art.manifest.counts.total} corpus items (dev ${art.manifest.counts.split.dev.total} / heldout ${art.manifest.counts.split.heldout.total}), ${art.probes.length} must-not-start probes, ${Object.keys(art.candidateFiles).length} candidate snapshots; wrote ${diffs.length} files`);
  return { ok: true, diffs, artifacts: art };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const check = process.argv.includes('--check');
  generate({ check }).catch((err) => { console.error(err?.stack ?? err); process.exitCode = 1; });
}
