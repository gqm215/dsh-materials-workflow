// TEST-DEF-08: built-in definitions validate; 3 workflows / 7 presets / 7 rubrics
// (+ base-v1) are consistent with the §8 matrix, stage tables, operators,
// commands, templates refs, and the archived open-book prompt (MF-5).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { loadDefinitions } from '../../src/definitions/registry.js';
import { validateDefinitions } from '../../src/definitions/validate.js';
import { resolveCommand } from '../../src/definitions/validate.js';
import { OPERATOR_IDS } from '../../src/definitions/operators.js';
import {
  makeEnv,
  errorsOf,
  warningsOf,
  hasDiag,
  STANDARD_DIMS,
} from './def-helpers.mjs';

const W = ['understand', 'organize', 'induce', 'refine', 'expand', 'digest', 'explain'];
const R = ['understand', 'organize', 'induce', 'digest', 'explain', 'refine'];
const F = ['understand', 'organize', 'induce', 'refine'];
const SIX = ['claims', 'coverage', 'traceability', 'citations', 'clean-deliverable', 'source-integrity'];

const MATRIX = {
  'digest-card': {
    title: '严格摘要卡', cmds: ['digest-card'], workflow: 'general-refine',
    modes: ['faithful', 'synthesize'], mode: 'faithful',
    ops: ['understand', 'organize', 'induce', 'digest'],
    format: 'md', formats: ['md', 'docx', 'html'],
    structure: ['核心结论', '关键要点', '依据与来源', '适用边界与待确认'],
    depth: 'overview', granularity: 'brief', minChars: 600, minBytes: 512,
    citationPolicy: 'references', externalLinks: 'forbid',
    rubric: 'rubric-digest-v1', template: 'digest-card',
    weights: [0.15, 0.15, 0.25, 0.10, 0.10, 0.15, 0.10], weighted: 4.0,
    setKeys: ['depth', 'granularity'],
  },
  'research-report': {
    title: '调研/尽调报告', cmds: ['research-report'], workflow: 'general-refine',
    modes: ['synthesize', 'expand'], mode: 'synthesize',
    ops: ['understand', 'organize', 'induce', 'digest', 'explain', 'refine'],
    format: 'docx', formats: ['md', 'docx', 'pdf', 'html'],
    structure: ['执行摘要', '背景与范围', '调研方法', '发现与分析', '风险与不确定性', '结论与建议', '参考文献'],
    depth: 'deep', granularity: 'detailed', minChars: 4000, minBytes: 4096,
    citationPolicy: 'references', externalLinks: 'forbid',
    rubric: 'rubric-research-v1', template: 'research-report',
    weights: [0.15, 0.15, 0.20, 0.10, 0.10, 0.15, 0.15], weighted: 3.8,
    setKeys: ['depth', 'granularity'],
  },
  'expand-brief': {
    title: '拓展简报', cmds: ['expand-brief'], workflow: 'general-refine',
    modes: ['expand'], mode: 'expand',
    ops: ['understand', 'organize', 'expand', 'digest', 'explain'],
    format: 'md', formats: ['md', 'docx', 'html'],
    structure: ['主题概览', '核心概念', '拓展知识', '应用与案例', '前沿与争议', '延伸阅读'],
    depth: 'standard', granularity: 'standard', minChars: 1500, minBytes: 1024,
    citationPolicy: 'references', externalLinks: 'forbid',
    rubric: 'rubric-expand-v1', template: 'expand-brief',
    weights: [0.12, 0.15, 0.22, 0.10, 0.13, 0.13, 0.15], weighted: 3.8,
    setKeys: ['depth', 'granularity'],
  },
  'custom-template': {
    title: '通用自定义模板', cmds: [], workflow: 'general-refine',
    modes: ['faithful', 'synthesize', 'expand'], mode: undefined, ops: undefined,
    format: 'md', formats: ['md', 'docx', 'html'], structure: undefined,
    depth: 'standard', granularity: 'standard', minChars: 800, minBytes: 512,
    citationPolicy: 'references', externalLinks: 'forbid',
    rubric: 'rubric-standard-v1', template: 'general-refine',
    weights: [0.15, 0.15, 0.20, 0.10, 0.10, 0.15, 0.15], weighted: 3.8,
    setKeys: ['depth', 'granularity', 'citationPolicy', 'externalLinks'],
  },
  ppt2book: {
    title: 'PPT→教材', cmds: ['ppt2book'], workflow: 'faithful-reconstruct',
    modes: ['faithful'], mode: 'faithful',
    ops: ['understand', 'organize', 'refine'],
    format: 'pdf', formats: ['pdf', 'md'],
    structure: [], structureSource: 'slide-outline',
    depth: 'standard', granularity: 'detailed', minChars: 3000, minBytes: 4096,
    citationPolicy: 'none', externalLinks: 'forbid',
    rubric: 'rubric-textbook-v1', template: 'ppt2book',
    weights: [0.20, 0.15, 0.20, 0.10, 0.10, 0.15, 0.10], weighted: 3.8,
    setKeys: ['depth', 'granularity', 'imageMode'],
  },
  'review-handbook': {
    title: '复习手册/讲解', cmds: ['review-handbook'], workflow: 'review-guide',
    modes: ['faithful', 'synthesize'], mode: 'synthesize',
    ops: ['understand', 'organize', 'induce', 'digest', 'explain', 'refine'],
    format: 'md', formats: ['md', 'docx', 'html', 'pdf'],
    structure: ['学习目标', '知识地图', '核心概念', '例题讲解', '易错点', '自测题'],
    depth: 'deep', granularity: 'detailed', minChars: 3000, minBytes: 2048,
    citationPolicy: 'none', externalLinks: 'forbid',
    rubric: 'rubric-review-v1', template: 'review-handbook',
    weights: [0.15, 0.20, 0.20, 0.10, 0.10, 0.15, 0.10], weighted: 3.8,
    setKeys: ['depth', 'granularity'],
  },
  'open-book': {
    title: '开卷资料', cmds: ['open-book'], workflow: 'review-guide',
    modes: ['faithful', 'synthesize'], mode: 'synthesize',
    ops: ['understand', 'organize', 'induce', 'digest', 'explain', 'refine'],
    format: 'html', formats: ['html', 'md', 'docx', 'pdf'],
    structure: ['开卷使用说明与检索策略', '知识地图与目录', '核心概念与公式速查', '分题型答题模板', '典型例题与解析', '易错点与辨析', '开卷自测与答案'],
    depth: 'standard', granularity: 'detailed', minChars: 3000, minBytes: 4096,
    citationPolicy: 'none', externalLinks: 'allow',
    rubric: 'rubric-openbook-v1', template: 'open-book',
    weights: [0.12, 0.15, 0.20, 0.08, 0.10, 0.15, 0.20], weighted: 4.0,
    setKeys: ['questionTypes', 'toc', 'workDir', 'deliverablesDir', 'evidenceDir', 'depth', 'granularity'],
  },
};

const RUBRIC_TO_PRESET = {
  'rubric-standard-v1': 'custom-template',
  'rubric-digest-v1': 'digest-card',
  'rubric-research-v1': 'research-report',
  'rubric-expand-v1': 'expand-brief',
  'rubric-textbook-v1': 'ppt2book',
  'rubric-review-v1': 'review-handbook',
  'rubric-openbook-v1': 'open-book',
};

const STAGE_SPECS = {
  'general-refine': {
    ids: ['intake', 'confirm-requirement', 'extract', 'corpus', 'plan', 'confirm-plan', 'draft', 'render', 'verify', 'approval', 'publish'],
    gates: {
      'confirm-requirement': { gate: 'requirement', confirms: ['requirement'], onReject: { action: 'stay' } },
      'confirm-plan': { gate: 'plan', confirms: ['plan'], onReject: { action: 'reopen', stage: 'plan' } },
      approval: { gate: 'final', confirms: ['final'], onReject: { action: 'reopen', stage: 'draft' } },
    },
    finalReopen: 'draft',
    units: [
      ['file', 'SRC', 'manifest-files', true],
      ['section', 'SEC', 'md-sections', false],
    ],
    checks: {
      extract: ['extraction-complete', 'min-chars'],
      corpus: ['claims-sources', 'triangulation', 'conflicts-adjudicated', 'min-chars'],
      plan: ['plan-board', 'min-chars'],
      draft: ['min-chars', 'required-sections', 'internal-markers-valid', 'forbidden-patterns', 'coverage-complete', 'traceability-valid', 'tasks-complete'],
      render: ['render-record-valid', 'final-map-valid', 'key-claim-locations', 'clean-deliverable', 'citation-policy', 'traceability-final'],
      verify: ['verification-complete'],
    },
    artifacts: {
      extract: ['10_brief/brief.md'],
      corpus: ['20_corpus/claims.jsonl', '20_corpus/conflicts.jsonl', '20_corpus/taxonomy.md'],
      plan: ['25_plan/plan.md'],
      draft: ['30_draft/draft.md', '30_draft/traceability.json'],
      render: ['{{candidate}}'],
    },
  },
  'faithful-reconstruct': {
    ids: ['intake', 'confirm-requirement', 'extract-outline', 'plan', 'confirm-plan', 'write', 'render', 'verify', 'approval', 'publish'],
    gates: {
      'confirm-requirement': { gate: 'requirement', confirms: ['requirement'], onReject: { action: 'stay' } },
      'confirm-plan': { gate: 'plan', confirms: ['plan'], onReject: { action: 'reopen', stage: 'plan' } },
      approval: { gate: 'final', confirms: ['final'], onReject: { action: 'reopen', stage: 'write' } },
    },
    finalReopen: 'write',
    units: [
      ['file', 'SRC', 'manifest-files', true],
      ['slide', 'SL', 'pptx-slides', true],
      ['image', 'IMG', 'pptx-images', false],
    ],
    checks: {
      'extract-outline': ['extraction-complete', 'outline-valid', 'min-chars'],
      plan: ['plan-board', 'min-chars'],
      write: ['min-chars', 'internal-markers-valid', 'forbidden-patterns', 'claims-sources', 'triangulation', 'conflicts-adjudicated', 'coverage-complete', 'image-placement', 'traceability-valid', 'tasks-complete'],
      render: ['render-record-valid', 'final-map-valid', 'key-claim-locations', 'clean-deliverable', 'citation-policy', 'traceability-final', 'image-placement'],
      verify: ['verification-complete'],
    },
    artifacts: {
      'extract-outline': ['10_brief/brief.md', '15_outline/outline.json'],
      plan: ['25_plan/plan.md'],
      write: ['30_draft/textbook.md', '30_draft/traceability.json', '30_draft/image-map.json', '20_corpus/claims.jsonl', '20_corpus/conflicts.jsonl'],
      render: ['{{candidate}}', '50_final/build/textbook.tex', '50_final/final-map.json'],
    },
  },
  'review-guide': {
    ids: ['intake', 'confirm-requirement', 'extract', 'corpus', 'plan', 'confirm-plan', 'draft', 'render', 'verify', 'approval', 'publish'],
    gates: {
      'confirm-requirement': { gate: 'requirement', confirms: ['requirement'], onReject: { action: 'stay' } },
      'confirm-plan': { gate: 'plan', confirms: ['plan'], onReject: { action: 'reopen', stage: 'plan' } },
      approval: { gate: 'final', confirms: ['final'], onReject: { action: 'reopen', stage: 'draft' } },
    },
    finalReopen: 'draft',
    units: [
      ['file', 'SRC', 'manifest-files', true],
      ['section', 'SEC', 'md-sections', false],
      ['question', 'Q', 'question-patterns', false],
    ],
    checks: {
      extract: ['extraction-complete', 'min-chars'],
      corpus: ['claims-sources', 'triangulation', 'conflicts-adjudicated', 'min-chars'],
      plan: ['plan-board', 'min-chars'],
      draft: ['min-chars', 'required-sections', 'internal-markers-valid', 'forbidden-patterns', 'coverage-complete', 'traceability-valid', 'tasks-complete'],
      render: ['render-record-valid', 'final-map-valid', 'key-claim-locations', 'clean-deliverable', 'citation-policy', 'traceability-final'],
      verify: ['verification-complete'],
    },
    artifacts: {
      extract: ['10_brief/brief.md'],
      corpus: ['20_corpus/claims.jsonl', '20_corpus/conflicts.jsonl', '20_corpus/taxonomy.md'],
      plan: ['25_plan/plan.md'],
      draft: ['30_draft/draft.md', '30_draft/traceability.json'],
      render: ['{{candidate}}'],
    },
  },
};

const WORKFLOW_SPECS = {
  'general-refine': {
    cmds: ['general-refine'], defaultPreset: 'custom-template', modes: ['faithful', 'synthesize', 'expand'],
    opsAvailable: W, opsOrder: W, rubric: 'rubric-standard-v1', template: 'general-refine',
  },
  'faithful-reconstruct': {
    cmds: ['faithful-reconstruct'], defaultPreset: 'ppt2book', modes: ['faithful'],
    opsAvailable: F, opsOrder: F, rubric: 'rubric-textbook-v1', template: 'ppt2book',
  },
  'review-guide': {
    cmds: ['review-guide'], defaultPreset: 'review-handbook', modes: ['faithful', 'synthesize'],
    opsAvailable: R, opsOrder: R, rubric: 'rubric-review-v1', template: 'review-handbook',
  },
};

const normPrompt = (s) => `${String(s).replace(/\r\n?/g, '\n').trim()}\n`;
const hashPrompt = (s) => createHash('sha256').update(normPrompt(s), 'utf8').digest('hex');

test('TEST-DEF-08 built-in bundle validates: 3 workflows / 7 presets / 7 rubrics + base-v1, 9 unique commands, template refs', async (t) => {
  const env = makeEnv(t, 'mw-def08-');
  const defs = await loadDefinitions(env.ws, { homeDir: env.home });
  assert.equal(defs.ok, true, `built-in definitions must have no errors: ${errorsOf(defs.diagnostics).map((d) => `${d.code}:${d.message}`).join(' | ')}`);

  assert.deepEqual(Object.keys(defs.workflows).sort(), ['faithful-reconstruct', 'general-refine', 'review-guide']);
  assert.deepEqual(Object.keys(defs.presets).sort(), ['custom-template', 'digest-card', 'expand-brief', 'open-book', 'ppt2book', 'research-report', 'review-handbook']);
  assert.deepEqual(Object.keys(defs.rubrics).sort(), Object.keys(RUBRIC_TO_PRESET).sort());
  assert.equal(Object.keys(defs.rubrics).length, 7);
  assert.deepEqual(Object.keys(defs.rubricBases), ['base-v1']);
  assert.ok(defs.effectiveRubrics['rubric-openbook-v1']);
  assert.equal(Object.keys(defs.presetRubrics).length, 7);

  // commands: exactly the 9 built-ins from §5.1, unique, no collision; /materials is never registered
  const expectedCommands = ['digest-card', 'expand-brief', 'faithful-reconstruct', 'general-refine', 'open-book', 'ppt2book', 'research-report', 'review-guide', 'review-handbook'];
  assert.deepEqual(Object.keys(defs.commands).sort(), expectedCommands);
  assert.equal(new Set(Object.keys(defs.commands)).size, 9);
  assert.equal(defs.commands['materials'], undefined);
  assert.equal(defs.diagnostics.some((d) => d.code === 'DEF_COMMAND_COLLISION' || d.code === 'DEF_COMMAND_RESERVED'), false);
  for (const cmd of expectedCommands) {
    const r = resolveCommand(defs, `/${cmd}`, env.ws);
    assert.equal(r.ok, true, `resolve ${cmd}`);
  }
  assert.equal(defs.diagnostics.filter((d) => d.severity === 'error').length, 0);

  // template references: inferred set is non-empty; missing templates are warnings until PR-06 delivers them
  const refFiles = [...defs.templates.present, ...defs.templates.missing].map((r) => r.file).sort();
  const expectedRefs = [
    'templates/digest-card.html', 'templates/digest-card.md',
    'templates/expand-brief.html', 'templates/expand-brief.md',
    'templates/general-refine.html', 'templates/general-refine.md',
    'templates/open-book.html', 'templates/open-book.md',
    'templates/ppt2book.md', 'templates/ppt2book.tex',
    'templates/research-report.html', 'templates/research-report.md',
    'templates/review-handbook.html', 'templates/review-handbook.md',
  ];
  for (const ref of expectedRefs) assert.ok(refFiles.includes(ref), `template ref ${ref} inferred (got ${refFiles.join(', ')})`);
  const tplDiags = defs.diagnostics.filter((d) => d.code === 'TEMPLATE_MISSING');
  for (const d of tplDiags) {
    assert.equal(d.severity, 'warning', 'missing templates are warnings until the templates PR lands');
    assert.ok(d.field && d.field.startsWith('templates/'));
  }
  assert.ok(tplDiags.length === 0 || defs.templates.missing.length > 0);
  if (defs.templates.missing.length === 0) assert.ok(defs.templates.present.length >= expectedRefs.length, 'all templates delivered and present');

  // validateDefinitions sees the same diagnostics and no errors
  const v = validateDefinitions(defs);
  assert.deepEqual(v.map((d) => d.code), defs.diagnostics.map((d) => d.code));
  assert.equal(v.filter((d) => d.severity === 'error').length, 0);
  // only expected warning kinds: legacy v1 file (until removed), missing templates
  for (const w of warningsOf(defs.diagnostics)) {
    assert.ok(['TEMPLATE_MISSING', 'DEF_LEGACY_V1'].includes(w.code), `unexpected warning ${w.code}: ${w.message}`);
  }
});

test('TEST-DEF-08 §8.6 preset matrix: commands, workflow, modes, defaults ops/format/structure/depth/granularity/minChars/minBytes/policy/rubric/template', async (t) => {
  const env = makeEnv(t, 'mw-def08-matrix-');
  const defs = await loadDefinitions(env.ws, { homeDir: env.home });
  assert.equal(defs.ok, true);

  for (const [id, m] of Object.entries(MATRIX)) {
    const p = defs.presets[id];
    assert.ok(p, `preset ${id} exists`);
    assert.equal(p.title, m.title, `${id} title`);
    assert.deepEqual(p.commands ?? [], m.cmds, `${id} commands`);
    assert.equal(p.workflow, m.workflow, `${id} workflow`);
    assert.deepEqual(p.modes, m.modes, `${id} modes`);
    assert.deepEqual(p.formats, m.formats, `${id} formats`);
    assert.equal(p.defaults.mode, m.mode, `${id} default mode`);
    assert.deepEqual(p.defaults.operations, m.ops, `${id} default ops`);
    assert.equal(p.defaults.deliverable.format, m.format, `${id} default format`);
    assert.ok(m.formats.includes(m.format), `${id} default format in formats`);
    assert.deepEqual(p.defaults.deliverable.structure, m.structure, `${id} structure`);
    assert.equal(p.defaults.deliverable.structureSource, m.structureSource, `${id} structureSource`);
    assert.equal(p.defaults.depth, m.depth, `${id} depth`);
    assert.equal(p.defaults.granularity, m.granularity, `${id} granularity`);
    assert.equal(p.defaults.deliverable.minChars, m.minChars, `${id} minChars`);
    assert.equal(p.defaults.deliverable.minBytes, m.minBytes, `${id} minBytes`);
    assert.equal(p.defaults.deliverable.citationPolicy, m.citationPolicy, `${id} citationPolicy`);
    assert.equal(p.externalLinks, m.externalLinks, `${id} externalLinks`);
    assert.equal(p.rubric, m.rubric, `${id} rubric`);
    assert.equal(p.template.name, m.template, `${id} template`);
    assert.deepEqual(p.defaults.sources, { dirs: ['sources'] }, `${id} sources default`);
    const acceptance = p.defaults.acceptance;
    if (id === 'custom-template') assert.equal(acceptance, undefined, 'custom-template has no default acceptance (must be supplied)');
    else assert.ok(Array.isArray(acceptance) && acceptance.length >= 1, `${id} acceptance default`);
    for (const key of m.setKeys) assert.ok(p.parameters?.[key], `${id} --set key ${key} declared`);
    // every default mode must be allowed by the bound workflow
    assert.ok(defs.workflows[m.workflow].allowedModes.includes(m.mode ?? defs.workflows[m.workflow].allowedModes[0]), `${id} mode allowed by workflow`);
    // effective rubric weights + thresholds
    const eff = defs.presetRubrics[id];
    assert.ok(eff, `${id} effective rubric`);
    assert.equal(eff.id, m.rubric, `${id} effective rubric id`);
    assert.deepEqual(eff.dimensions.map((d) => d.id), STANDARD_DIMS);
    assert.deepEqual(eff.dimensions.map((d) => d.weight), m.weights, `${id} effective weights`);
    assert.equal(eff.thresholds.minDimension, 3, `${id} minDimension`);
    assert.equal(eff.thresholds.weightedAverage, m.weighted, `${id} weightedAverage threshold`);
    assert.equal(eff.thresholds.blockingFindings, 0, `${id} blockingFindings`);
    assert.equal(eff.thresholds.requireAllDimensions, true, `${id} requireAllDimensions`);
    const sum = eff.dimensions.reduce((a, d) => a + d.weight, 0);
    assert.ok(Math.abs(sum - 1) < 1e-9, `${id} weights sum to 1 (${sum})`);
    // preset rubricOverrides agrees with the referenced rubric file (C-06)
    assert.ok(p.rubricOverrides, `${id} rubricOverrides`);
    assert.deepEqual(p.rubricOverrides.weights, Object.fromEntries(STANDARD_DIMS.map((d, i) => [d, m.weights[i]])), `${id} override weights`);
    const fileEff = defs.effectiveRubrics[m.rubric];
    assert.deepEqual(fileEff.dimensions.map((d) => d.weight), m.weights, `${id} rubric file effective weights`);
    assert.deepEqual(fileEff.thresholds, eff.thresholds, `${id} rubric file thresholds == preset effective thresholds`);
  }

  // only ppt2book uses slide-outline; custom-template has no defaults for critical fields
  for (const id of Object.keys(MATRIX)) {
    if (id === 'ppt2book') assert.equal(defs.presets[id].defaults.deliverable.structureSource, 'slide-outline');
    else assert.equal(defs.presets[id].defaults.deliverable.structureSource, undefined, `${id} must not use slide-outline`);
  }
  const ct = defs.presets['custom-template'];
  assert.equal(ct.defaults.mode, undefined);
  assert.equal(ct.defaults.operations, undefined);
  assert.equal(ct.defaults.deliverable.structure, undefined);
  assert.equal(ct.defaults.acceptance, undefined);
  assert.equal(ct.defaults.deliverable.format, 'md');
  assert.deepEqual(ct.defaults.sources, { dirs: ['sources'] });
});

test('TEST-DEF-08 §8 workflows: stage order, three human approval gates, stage checks/artifacts/operators, units, verification tasks', async (t) => {
  const env = makeEnv(t, 'mw-def08-stages-');
  const defs = await loadDefinitions(env.ws, { homeDir: env.home });
  assert.equal(defs.ok, true);

  for (const [id, spec] of Object.entries(STAGE_SPECS)) {
    const wf = defs.workflows[id];
    const ws = WORKFLOW_SPECS[id];
    assert.ok(wf, `workflow ${id}`);
    assert.deepEqual(wf.commands, ws.cmds, `${id} commands`);
    assert.equal(wf.defaultPreset, ws.defaultPreset, `${id} defaultPreset`);
    assert.deepEqual(wf.allowedModes, ws.modes, `${id} allowedModes`);
    assert.deepEqual(wf.operators.available, ws.opsAvailable, `${id} operators.available`);
    assert.deepEqual(wf.operators.order, ws.opsOrder, `${id} operators.order`);
    assert.equal(wf.rubric, ws.rubric, `${id} default rubric`);
    assert.equal(wf.verification.rubric, ws.rubric, `${id} verification.rubric`);
    assert.equal(wf.templates.default, ws.template, `${id} default template`);
    assert.equal(wf.defaults?.mode, undefined, `${id} has no top-level defaults`);
    assert.equal(wf.budget.maxSubagents, 6, `${id} budget.maxSubagents`);
    assert.equal(wf.concurrency.maxSubagents, 6, `${id} concurrency.maxSubagents`);
    assert.equal(wf.ledger.coverage.allowGaps, true);
    assert.equal(wf.ledger.coverage.allowExcluded, true);
    assert.deepEqual(wf.ledger.coverage.exclusionReasons, ['duplicate', 'out-of-scope', 'obsolete', 'unreadable', 'user-excluded', 'unit-vanished']);
    assert.deepEqual(wf.authority, { order: 'manifest', rule: 'earlier-wins' });

    // stage order
    assert.deepEqual(wf.stages.map((s) => s.id), spec.ids, `${id} stage ids/order`);
    const byId = Object.fromEntries(wf.stages.map((s) => [s.id, s]));
    assert.equal(wf.stages[0].kind, 'builtin-intake');
    assert.equal(wf.stages[0].id, 'intake');
    assert.equal(wf.stages[wf.stages.length - 1].kind, 'builtin-publish');
    assert.equal(wf.stages[wf.stages.length - 1].artifacts, undefined);
    assert.equal(wf.stages[wf.stages.length - 1].checks, undefined);
    assert.equal(wf.stages[wf.stages.length - 1].operators, undefined);

    // approvals: exactly three human gates (requirement, plan, final), confirms not merged
    const approvals = wf.stages.filter((s) => s.kind === 'approval');
    assert.equal(approvals.length, 3, `${id} has 3 approval stages`);
    assert.deepEqual(approvals.map((a) => a.gate), ['requirement', 'plan', 'final']);
    for (const a of approvals) {
      assert.equal(a.policy, 'human', `${id}/${a.id} policy human`);
      assert.deepEqual(a.confirms, [a.gate], `${id}/${a.id} confirms not merged`);
      assert.ok(a.question && a.question.length > 5, `${id}/${a.id} question`);
      assert.equal(a.artifacts, undefined);
      assert.equal(a.checks, undefined);
      assert.equal(a.operators, undefined);
    }
    for (const [stageId, g] of Object.entries(spec.gates)) {
      const st = byId[stageId];
      assert.ok(st, `${id}/${stageId} exists`);
      assert.equal(st.gate, g.gate, `${id}/${stageId} gate`);
      assert.deepEqual(st.confirms, g.confirms, `${id}/${stageId} confirms`);
      assert.deepEqual(st.onReject, g.onReject, `${id}/${stageId} onReject`);
    }
    // final gate: reopen target earlier than render; context artifacts for human review
    const finalSt = byId.approval;
    assert.equal(finalSt.onReject.action, 'reopen');
    assert.equal(finalSt.onReject.stage, spec.finalReopen);
    const stageIndex = Object.fromEntries(wf.stages.map((s, i) => [s.id, i]));
    assert.ok(stageIndex[spec.finalReopen] < stageIndex.render, `${id} final reopen target before render`);
    assert.ok(finalSt.contextArtifacts.includes('{{candidate}}'));
    assert.ok(finalSt.contextArtifacts.includes('40_verify/report.json'));
    assert.ok(finalSt.contextArtifacts.includes('50_final/traceability.json'));
    // plan gate reopen target is the plan-producing work stage
    const planGate = byId['confirm-plan'];
    assert.equal(planGate.onReject.stage, 'plan');
    assert.equal(byId.plan.produces, 'plan');
    assert.ok(planGate.contextArtifacts.includes('25_plan/plan.md'), `${id} plan gate shows plan.md`);
    if (id === 'faithful-reconstruct') assert.ok(planGate.contextArtifacts.includes('15_outline/outline.json'), 'faithful plan gate also shows outline');
    else assert.deepEqual(planGate.contextArtifacts, ['25_plan/plan.md']);
    // render and verify positions
    assert.ok(stageIndex.render < stageIndex.verify && stageIndex.verify < stageIndex.approval, `${id} render -> verify -> final`);
    assert.equal(byId.render.kind, 'render');
    assert.equal(byId.verify.kind, 'verify');

    // checks per stage
    for (const [stageId, expectedChecks] of Object.entries(spec.checks)) {
      const st = byId[stageId];
      assert.ok(st, `${id}/${stageId} exists`);
      const actual = (st.checks ?? []).map((c) => c.type);
      assert.deepEqual(actual, expectedChecks, `${id}/${stageId} checks`);
      for (const c of st.checks ?? []) {
        assert.ok(['manifest-integrity', 'required-artifacts', 'guard-consistency'].includes(c.type) === false, 'implicit checks are not declared');
      }
    }
    // artifacts per stage
    for (const [stageId, expectedArtifacts] of Object.entries(spec.artifacts)) {
      assert.deepEqual(byId[stageId].artifacts, expectedArtifacts, `${id}/${stageId} artifacts`);
    }
    // render always declares {{candidate}}; verify has no artifact declaration (engine report)
    assert.ok(byId.render.artifacts.includes('{{candidate}}'), `${id} render candidate`);
    assert.equal(byId.verify.artifacts, undefined, `${id} verify artifacts omitted (engine-generated)`);
    // min-chars checks use the requirement field for final text
    const draftLike = byId[spec.ids.includes('write') ? 'write' : 'draft'];
    const minChars = draftLike.checks.find((c) => c.type === 'min-chars');
    assert.equal(minChars.requirementField, 'deliverable.minChars', `${id} draft min-chars requirementField`);
    // claims-sources / triangulation / conflicts-adjudicated use the corpus files
    const corpusLike = byId[spec.ids.includes('write') ? 'write' : 'corpus'];
    const claimsCheck = corpusLike.checks.find((c) => c.type === 'claims-sources');
    assert.equal(claimsCheck.file, '20_corpus/claims.jsonl');
    const conflictsCheck = corpusLike.checks.find((c) => c.type === 'conflicts-adjudicated');
    assert.equal(conflictsCheck.file, '20_corpus/conflicts.jsonl');
    assert.equal(conflictsCheck.allowEmpty, true, `${id} empty conflicts allowed`);
    const tri = corpusLike.checks.find((c) => c.type === 'triangulation');
    assert.equal(tri.file, '20_corpus/claims.jsonl');
    if (spec.ids.includes('write')) {
      const ip = corpusLike.checks.find((c) => c.type === 'image-placement');
      assert.equal(ip.file, '30_draft/image-map.json');
      assert.deepEqual(ip.units, ['image']);
    }
    // operators: only hard-coded stage subsets; draft/write stage has no static operator list
    for (const st of wf.stages) {
      if (st.operators) {
        for (const op of st.operators) assert.ok(wf.operators.available.includes(op), `${id}/${st.id} operator ${op} in available`);
      }
    }
    const extractStage = byId[spec.ids.includes('extract-outline') ? 'extract-outline' : 'extract'];
    if (id === 'faithful-reconstruct') assert.deepEqual(extractStage.operators, ['understand', 'organize'], 'faithful extract-outline operators');
    else assert.deepEqual(extractStage.operators, ['understand'], `${id} extract operators`);
    assert.equal(extractStage.allowDynamicArtifacts, true, `${id} extract allows dynamic artifacts`);

    // units
    assert.deepEqual(
      wf.units.map((u) => [u.type, u.idPrefix, u.enumerator, u.required]),
      spec.units,
      `${id} units`,
    );
    const slideUnit = wf.units.find((u) => u.type === 'slide');
    if (slideUnit) {
      assert.deepEqual(slideUnit.sourceFilter, { extensions: ['pptx'] });
      assert.equal(slideUnit.required, true);
    }
    const imageUnit = wf.units.find((u) => u.type === 'image');
    if (imageUnit) {
      assert.deepEqual(imageUnit.sourceFilter, { extensions: ['pptx'] });
      assert.equal(imageUnit.placementCheck, true);
      assert.equal(imageUnit.required, false);
    }
    const questionUnit = wf.units.find((u) => u.type === 'question');
    if (questionUnit) {
      assert.equal(questionUnit.idPrefix, 'Q');
      assert.equal(questionUnit.enumerator, 'question-patterns');
      assert.ok(Array.isArray(questionUnit.patterns) && questionUnit.patterns.length >= 1, 'question unit declares patterns');
      for (const pat of questionUnit.patterns) assert.doesNotThrow(() => new RegExp(pat));
    }

    // verification: six critical domains, critical-audit + rubric-review tasks, rubric configured
    assert.deepEqual(wf.verification.criticalDomains, SIX, `${id} criticalDomains`);
    assert.equal(wf.verification.tasks.length, 2, `${id} verification tasks`);
    const audit = wf.verification.tasks.find((t) => t.id === 'critical-audit');
    const rubricTask = wf.verification.tasks.find((t) => t.id === 'rubric-review');
    assert.ok(audit && rubricTask);
    assert.equal(audit.role, 'verifier');
    assert.deepEqual(audit.covers, SIX, `${id} critical-audit covers six domains`);
    assert.equal(rubricTask.role, 'reviewer');
    assert.deepEqual(rubricTask.covers, ['rubric']);
    for (const t of wf.verification.tasks) assert.ok(t.title.length > 2 && t.instructions.length > 10);

    // render config: faithful uses LaTeX PDF + md fallback; others builtin md/html + office
    if (id === 'faithful-reconstruct') {
      assert.equal(wf.render.pdf, 'latex');
      assert.equal(wf.render.adapters.pdf, 'latex');
      assert.equal(wf.render.adapters.md, 'builtin');
      assert.deepEqual(wf.render.latex, { engine: 'xelatex', passes: 2 });
    } else {
      assert.equal(wf.render.adapters.md, 'builtin');
      assert.equal(wf.render.adapters.html, 'builtin');
      assert.equal(wf.render.adapters.docx, 'office');
      assert.equal(wf.render.adapters.pdf, 'office');
    }
  }
});

test('TEST-DEF-08 rubrics: base-v1 7 dimensions/anchors/scale, 7 derived rubrics, presets resolve to an effective rubric', async (t) => {
  const env = makeEnv(t, 'mw-def08-rubrics-');
  const defs = await loadDefinitions(env.ws, { homeDir: env.home });
  assert.equal(defs.ok, true);
  const base = defs.rubricBases['base-v1'];
  assert.equal(base.id, 'base-v1');
  assert.deepEqual(base.scale, { min: 1, max: 5 });
  assert.deepEqual(base.dimensions.map((d) => d.id), STANDARD_DIMS);
  assert.deepEqual(base.dimensions.map((d) => d.name), ['结构严整', '体系完整', '内容准确全面', '语言规范严谨', '深入浅出', '条分缕析', '便于查阅']);
  assert.deepEqual(base.dimensions.map((d) => d.weight), [0.15, 0.15, 0.20, 0.10, 0.10, 0.15, 0.15]);
  assert.equal(base.dimensions.reduce((a, d) => a + d.weight, 0), 1);
  for (const d of base.dimensions) {
    assert.ok(d.description && d.description.length > 5, `${d.id} description`);
    assert.ok(d.anchors && d.anchors['1'] && d.anchors['3'] && d.anchors['5'], `${d.id} anchors 1/3/5`);
  }
  assert.deepEqual(base.thresholds, { minDimension: 3, weightedAverage: 3.8, blockingFindings: 0, requireAllDimensions: true });

  for (const [rid, pid] of Object.entries(RUBRIC_TO_PRESET)) {
    const r = defs.rubrics[rid];
    assert.ok(r, `${rid} exists`);
    assert.equal(r.id, rid);
    assert.equal(r.extends, 'base-v1', `${rid} extends base-v1`);
    assert.ok(r.overrides && r.overrides.weights && r.overrides.thresholds, `${rid} overrides`);
    const eff = defs.effectiveRubrics[rid];
    assert.ok(eff, `${rid} effective rubric computed`);
    assert.equal(eff.base.id, 'base-v1');
    assert.equal(eff.dimensions.length, 7);
    assert.deepEqual(eff.dimensions.map((d) => d.weight), MATRIX[pid].weights, `${rid} effective weights match ${pid}`);
    assert.equal(eff.thresholds.minDimension, 3);
    assert.equal(eff.thresholds.weightedAverage, MATRIX[pid].weighted);
    assert.equal(eff.thresholds.blockingFindings, 0);
    assert.equal(eff.thresholds.requireAllDimensions, true);
    const sum = eff.dimensions.reduce((a, d) => a + d.weight, 0);
    assert.ok(Math.abs(sum - 1) < 1e-9);
    // every preset resolves to its rubric and the effective rubric equals base + preset overrides
    assert.equal(defs.presets[pid].rubric, rid);
    const pe = defs.presetRubrics[pid];
    assert.equal(pe.id, rid);
    assert.deepEqual(pe.dimensions.map((d) => d.weight), eff.dimensions.map((d) => d.weight));
    assert.deepEqual(pe.thresholds, eff.thresholds);
  }
  // open-book rubrics: lookup 0.20, minDimension 3 (lookup not < 3), weighted >= 4.0, emphasis notes
  const ob = defs.effectiveRubrics['rubric-openbook-v1'];
  const lookup = ob.dimensions.find((d) => d.id === 'lookup');
  assert.equal(lookup.weight, 0.20);
  assert.equal(ob.thresholds.minDimension, 3);
  assert.ok(ob.thresholds.weightedAverage >= 4.0);
  assert.match(lookup.note, /不得低于 3 分/);
  assert.match(ob.dimensions.find((d) => d.id === 'clarity').note, /条分缕析/);
  assert.ok(ob.dimensions.find((d) => d.id === 'completeness').note.length > 5);
  const obPreset = defs.presets['open-book'];
  assert.equal(obPreset.rubricOverrides.weights.lookup, 0.20);
  assert.equal(obPreset.rubricOverrides.weights.clarity, 0.15);
  assert.equal(obPreset.rubricOverrides.weights.accuracy, 0.20);
  assert.equal(obPreset.rubricOverrides.thresholds.weightedAverage, 4.0);
  assert.match(obPreset.rubricOverrides.notes.lookup, /不得低于 3 分/);
  // textbook rubric notes mention 幻灯结构对应 / 原文忠实 / 图文对应
  const tb = defs.effectiveRubrics['rubric-textbook-v1'];
  assert.match(tb.dimensions.find((d) => d.id === 'structure').note, /幻灯结构对应/);
  assert.match(tb.dimensions.find((d) => d.id === 'accuracy').note, /原文忠实/);
  assert.match(tb.dimensions.find((d) => d.id === 'completeness').note, /图文对应/);
});

test('TEST-DEF-08 open-book prompt archive (MF-5): verbatim prompt hash 2119bad7…b69f, parameterized version, default html, parameters and mappings', async (t) => {
  const env = makeEnv(t, 'mw-def08-openbook-');
  const defs = await loadDefinitions(env.ws, { homeDir: env.home });
  assert.equal(defs.ok, true);
  const ob = defs.presets['open-book'];

  // --- prompt archive ---
  assert.equal(typeof ob.prompt, 'string');
  assert.equal(typeof ob.promptParameterized, 'string');
  assert.equal(ob.promptSha256, '2119bad7b5a61cf79164bc767df3cf96cb0fc70fbadc2a9196f01f647cb3b69f', 'archived user prompt hash (§8.4)');
  assert.equal(ob.promptParameterizedSha256, 'f1a09a86f77a7e99e84893bd54897a5d822e12d5b0559477a248a237bbf0360c');
  // independent recomputation from the archived text (UTF-8, LF, trim + trailing LF)
  assert.equal(hashPrompt(ob.prompt), '2119bad7b5a61cf79164bc767df3cf96cb0fc70fbadc2a9196f01f647cb3b69f');
  assert.equal(hashPrompt(ob.prompt), ob.promptSha256);
  assert.equal(hashPrompt(ob.promptParameterized), ob.promptParameterizedSha256);
  // verbatim content anchors from §8.4
  for (const line of [
    '针对chatqwen的输出进行优化、扩充加深、完善、规整，要求结构严整，体系完全，内容完整准确全面，语言规范严谨，讲解深入浅出、条分缕析、便于理解，注意粒度细一点，展开一点',
    '产出形成一整套开卷考场可实用的完整资料（类似于教材、笔记融合体，高度超过课件，比课件易学性强、更易懂，但涉及和保障到的深度更深，理解更透彻，讲解更全面）',
    '题型:选择，填空，判断，简答',
    '注意维护好目录',
    '工作、中间产物："D:\\网络空间安全 专业 课程体系\\26秋 应用密码学\\复习\\_dsh"',
    '其他目录、产物目录规范自建',
    '开卷资料要齐全严整，核心在于复习时面面俱到不可能（因此资料跟要既面面俱到，又重点突出，既全面完整又高效易查），只能观其大略，考场上时间反而相对充裕（只是相对充裕）能够现学现卖，但得清晰既好找又好学（学不明白也有标准的实例去仿）',
  ]) {
    assert.ok(ob.prompt.includes(line), `verbatim prompt line present: ${line.slice(0, 24)}…`);
  }
  // parameterized prompt = prompt with the example absolute path replaced by {{workDir}}, everything else verbatim
  const originalPath = 'D:\\网络空间安全 专业 课程体系\\26秋 应用密码学\\复习\\_dsh';
  assert.equal(ob.promptParameterized, ob.prompt.replace(originalPath, '{{workDir}}'));
  assert.ok(ob.promptParameterized.includes('工作、中间产物："{{workDir}}"'));
  assert.ok(!ob.promptParameterized.includes(originalPath));
  assert.ok(!ob.promptParameterized.includes('应用密码学'));
  assert.ok(ob.prompt.includes(originalPath), 'archive keeps the verbatim original path');
  assert.deepEqual(ob.promptParameterization, {
    placeholder: '{{workDir}}',
    originalExamplePath: originalPath,
    defaultWorkDir: '_dsh',
  });
  assert.equal(ob.promptSource, 'user-provided');
  assert.equal(ob.promptVersion, 1);
  // running the parameterized prompt: replacing {{workDir}} with the real work dir yields no absolute example path
  const rendered = ob.promptParameterized.replaceAll('{{workDir}}', '_dsh');
  assert.ok(rendered.includes('工作、中间产物："_dsh"'));
  assert.ok(!rendered.includes(originalPath));

  // --- default html + parameterization mapping (§8.4/§8.6) ---
  assert.equal(ob.defaults.deliverable.format, 'html', 'open-book default format is html');
  assert.deepEqual(ob.formats, ['html', 'md', 'docx', 'pdf'], 'pptx not supported');
  assert.ok(!ob.formats.includes('pptx'));
  assert.equal(ob.defaults.deliverable.citationPolicy, 'none');
  assert.equal(ob.externalLinks, 'allow');
  assert.equal(ob.workflow, 'review-guide');
  assert.equal(ob.defaults.mode, 'synthesize');
  assert.deepEqual(ob.modes, ['faithful', 'synthesize']);
  assert.deepEqual(ob.defaults.operations, ['understand', 'organize', 'induce', 'digest', 'explain', 'refine']);
  assert.ok(!ob.defaults.operations.includes('expand'));
  assert.equal(ob.defaults.depth, 'standard');
  assert.equal(ob.defaults.granularity, 'detailed');
  assert.equal(ob.defaults.deliverable.minChars, 3000);
  assert.equal(ob.defaults.deliverable.minBytes, 4096);
  assert.equal(ob.template.name, 'open-book');
  assert.equal(ob.rubric, 'rubric-openbook-v1');
  assert.equal(ob.parameters.workDir.target, 'directories.work');
  assert.equal(ob.parameters.workDir.default, '_dsh', 'default work dir is _dsh, NOT the example absolute path');
  assert.ok(!JSON.stringify(ob.parameters).includes(originalPath), 'no absolute example path is used as a default');
  assert.equal(ob.parameters.deliverablesDir.target, 'directories.deliverables');
  assert.equal(ob.parameters.evidenceDir.target, 'directories.evidence');
  assert.equal(ob.parameters.toc.target, 'deliverable.structure');
  assert.deepEqual(ob.parameters.questionTypes.default, ['choice', 'fill', 'judge', 'short-answer']);
  assert.deepEqual(ob.parameters.questionTypes.values, ['choice', 'fill', 'judge', 'short-answer']);
  assert.deepEqual(ob.defaults.acceptance, [
    '按 questionTypes 覆盖全部题型并给出答题模板',
    '目录/速查可快速定位全部核心概念与公式（易查性）',
    '例题与自测题附答案和解析且正确',
    '严格按目录结构组织，无内部标记与引用痕迹',
  ]);
  // open-book effective rubric requirements
  const eff = defs.presetRubrics['open-book'];
  assert.equal(eff.thresholds.minDimension, 3);
  assert.equal(eff.thresholds.weightedAverage, 4.0);
  assert.equal(eff.dimensions.find((d) => d.id === 'lookup').weight, 0.20);
});
