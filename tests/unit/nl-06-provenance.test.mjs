// TEST-NL-06: provenance per field (flag/preset/user_answer/nl/default), critical
// fields never default/model_declared, --set mapped fields are flag-sourced, NL
// evidence spans recorded, requirement card displays sources/defaults/assumptions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { makeWs, cleanup, loadDefs, runCmd, runNl, FULL_CUSTOM } from './nl-helpers.mjs';
import { CRITICAL_FIELDS, PROVENANCE_SOURCE_LABELS } from '../../src/requirement/fields.js';
import { normalizeAuthorityText } from '../../src/requirement/intake.js';
import { renderRequirementCard } from '../../src/requirement/card.js';

let ws;
let defs;

test.before(async () => {
  ws = makeWs();
  defs = await loadDefs(ws);
});
test.after(() => cleanup(ws));

const CN = /[\u4e00-\u9fff]/;

test('TEST-NL-06: flags path — per-field sources, --set mapping as flag, critical fields never default', async () => {
  const res = await runCmd(ws, defs, {
    command: 'open-book',
    rawInput: ' --yes --sources sources --set questionTypes=choice,fill',
  });
  assert.equal(res.status, 'started');
  const prov = res.requirement.provenance;
  assert.equal(prov.mode.source, 'preset');
  assert.equal(prov.mode.detail, 'open-book');
  assert.equal(prov.operations.source, 'preset');
  assert.equal(prov['deliverable.format'].source, 'preset');
  assert.equal(prov['deliverable.structure'].source, 'preset');
  assert.equal(prov.acceptance.source, 'preset');
  assert.equal(prov['sources.dirs'].source, 'flag');
  assert.equal(prov['sources.dirs'].detail, '--sources');
  assert.deepEqual(prov['parameters.questionTypes'], { source: 'flag', detail: '--set questionTypes' });
  assert.deepEqual(prov['deliverable.citationPolicy'], { source: 'preset', detail: 'open-book' });
  assert.equal(prov.audience.source, 'preset');
  assert.equal(prov.language.source, 'preset');
  assert.equal(prov.depth.source, 'preset');
  assert.equal(prov.granularity.source, 'preset');
  assert.equal(prov['deliverable.minChars'].source, 'preset');
  assert.equal(prov['deliverable.minBytes'].source, 'preset');
  assert.equal(prov['deliverable.file'].source, 'default');
  assert.equal(prov['directories.work'].source, 'preset');
  assert.equal(prov['directories.deliverables'].source, 'preset');
  assert.equal(prov['directories.evidence'].source, 'preset');
  assert.equal(prov.budget.source, 'preset');
  assert.equal(prov['template.name'].source, 'preset');
  assert.equal(prov.id.source, 'default');
  assert.equal(prov.operations.source, 'preset');
  // every critical field source is in {flag, preset, user_answer, nl}; never default/model_declared
  for (const cf of CRITICAL_FIELDS) {
    assert.ok(prov[cf], `critical field ${cf} must have provenance`);
    assert.ok(['flag', 'preset', 'user_answer', 'nl'].includes(prov[cf].source), `${cf} source=${prov[cf].source}`);
    assert.notEqual(prov[cf].source, 'default');
    assert.notEqual(prov[cf].source, 'model_declared');
  }

  // card displays Chinese source labels, defaults, assumptions, and the explicit flag detail
  const md = res.requirementCard.markdown;
  for (const label of ['需求单卡', '字段与来源', '默认值与假设', '显式 flag', '预设', '默认', '--sources', '--set questionTypes']) {
    assert.ok(md.includes(label), `card should include ${label}`);
  }
  assert.ok(md.includes('HTML 单文件网页'));
  assert.ok(md.includes('questionTypes'));
  assert.ok(md.includes('choice'));
  assert.ok(md.includes('deliverable.html'));
  assert.ok(md.includes('（空：通用读者）'));
  assert.match(md, /\*\*H1\*\*/);
  assert.equal(res.assumptions.length > 0, true);
  assert.ok(res.assumptions.every((a) => /^H\d+$/.test(a.id) && CN.test(a.text)));
  assert.ok(res.defaults.length > 0);
  assert.ok(res.defaults.some((d) => d.field === 'audience' && d.source === 'preset'));
  // Chinese labels exported for the card are exactly the spec labels
  assert.equal(PROVENANCE_SOURCE_LABELS.flag, '显式 flag');
  assert.equal(PROVENANCE_SOURCE_LABELS.preset, '预设');
  assert.equal(PROVENANCE_SOURCE_LABELS.user_answer, '权威回答');
  assert.equal(PROVENANCE_SOURCE_LABELS.nl, '自然语言（已接地）');
  assert.equal(PROVENANCE_SOURCE_LABELS.model_declared, '模型声明');
  assert.equal(PROVENANCE_SOURCE_LABELS.default, '默认');
});

test('TEST-NL-06: grounded NL provenance records quote + authoritative text hash (evidence span)', async () => {
  const res = await runNl(ws, defs, {
    utterance: FULL_CUSTOM.utterance,
    candidate: FULL_CUSTOM.candidate,
    provenance: FULL_CUSTOM.provenance,
  });
  assert.equal(res.status, 'started');
  const prov = res.requirement.provenance;
  const A = normalizeAuthorityText(FULL_CUSTOM.utterance);
  const AHash = createHash('sha256').update(A, 'utf8').digest('hex');
  for (const field of ['mode', 'operations', 'format', 'structure', 'acceptance', 'sources']) {
    const path = field === 'format' ? 'deliverable.format' : field === 'structure' ? 'deliverable.structure' : field === 'sources' ? 'sources.dirs' : field;
    const p = prov[path];
    assert.ok(p, `${path} provenance`);
    assert.equal(p.source, 'nl');
    assert.equal(p.evidence.utteranceSha256, AHash);
    assert.ok(p.evidence.quote.length > 0);
    assert.ok(A.includes(normalizeAuthorityText(p.evidence.quote)), `quote for ${path} must be a substring of normalized A`);
  }
  assert.equal(prov.mode.evidence.quote, '忠实理解');
  assert.equal(prov['deliverable.structure'].evidence.quote, '结构：第一部分 概述');
  const md = res.requirementCard.markdown;
  assert.ok(md.includes('自然语言（已接地）'));
  assert.ok(md.includes('quote：「忠实理解」'));
  assert.ok(md.includes('默认值与假设'));
});

test('TEST-NL-06: --set target mappings are flag-sourced (citationPolicy, externalLinks, workDir)', async () => {
  const ct = await runCmd(ws, defs, {
    command: 'general-refine',
    rawInput:
      ' --yes --mode faithful --ops understand,organize --format md --structure 第一部分 --accept 覆盖核心结论 --sources sources --set citationPolicy=none --set externalLinks=allow',
  });
  assert.equal(ct.status, 'started');
  assert.deepEqual(ct.requirement.provenance['deliverable.citationPolicy'], { source: 'flag', detail: '--set citationPolicy' });
  assert.equal(ct.requirement.deliverable.citationPolicy, 'none');
  assert.deepEqual(ct.requirement.provenance['parameters.externalLinks'], { source: 'flag', detail: '--set externalLinks' });
  assert.equal(ct.requirement.parameters.externalLinks, 'allow');

  const ob = await runCmd(ws, defs, {
    command: 'open-book',
    rawInput: ' --yes --sources sources --set workDir=work --set deliverablesDir=out/deliv --set evidenceDir=out/ev',
  });
  assert.equal(ob.status, 'started');
  assert.deepEqual(ob.requirement.provenance['directories.work'], { source: 'flag', detail: '--set workDir' });
  assert.equal(ob.requirement.directories.work, 'work');
  assert.equal(ob.requirement.directories.deliverables, 'out/deliv');
  assert.equal(ob.requirement.directories.evidence, 'out/ev');

  // ppt2book non-target parameter imageMode defaults to original, --set overrides as flag
  const pptDefault = await runCmd(ws, defs, { command: 'ppt2book', rawInput: ' --yes --sources slides' });
  assert.equal(pptDefault.requirement.parameters.imageMode, 'original');
  assert.equal(pptDefault.requirement.provenance['parameters.imageMode'].source, 'preset');
  const ppt = await runCmd(ws, defs, { command: 'ppt2book', rawInput: ' --yes --sources slides --set imageMode=redraw' });
  assert.equal(ppt.requirement.parameters.imageMode, 'redraw');
  assert.deepEqual(ppt.requirement.provenance['parameters.imageMode'], { source: 'flag', detail: '--set imageMode' });
});

test('TEST-NL-06: authoritative answers are user_answer-sourced with quotes; unanswered fields stay preset/default', async () => {
  const res = await runNl(ws, defs, {
    utterance: FULL_CUSTOM.utterance,
    candidate: { preset: 'custom-template' },
    provenance: {},
    answers: [
      { field: 'mode', value: 'faithful', questionId: 'Q-mode-1' },
      { field: 'operations', value: ['understand', 'organize'], questionId: 'Q-operations-1' },
      { field: 'structure', value: ['第一部分 概述'], questionId: 'Q-structure-1' },
      { field: 'acceptance', value: ['覆盖核心结论'], questionId: 'Q-acceptance-1' },
    ],
    authorityAnswers: [{ text: '忠实模式' }, { text: '理解、整理' }, { text: '结构：第一部分 概述' }, { text: '验收标准：覆盖核心结论' }],
  });
  assert.equal(res.status, 'started');
  const prov = res.requirement.provenance;
  for (const p of ['mode', 'operations', 'deliverable.structure', 'acceptance']) {
    assert.equal(prov[p].source, 'user_answer', `${p} should be user_answer`);
    assert.ok(prov[p].evidence.quote.length > 0);
    assert.equal(typeof prov[p].evidence.utteranceSha256, 'string');
  }
  assert.equal(prov.mode.detail, 'answer:Q-mode-1');
  assert.equal(prov.mode.evidence.quote, '忠实模式');
  // preset-sourced non-asked fields
  assert.equal(prov['deliverable.format'].source, 'preset');
  assert.equal(prov['sources.dirs'].source, 'preset');
  assert.equal(prov.audience.source, 'preset');
  // answered fields are not in modelDeclared
  assert.equal(res.modelDeclared.mode, undefined);
  assert.ok(res.requirementCard.markdown.includes('权威回答'));
});

test('TEST-NL-06: ungrounded model candidates are model_declared display only — never written into the requirement', async () => {
  const res = await runNl(ws, defs, {
    utterance: FULL_CUSTOM.utterance,
    candidate: { ...FULL_CUSTOM.candidate, title: '模型自拟标题', audience: '研究生' },
    provenance: {
      ...FULL_CUSTOM.provenance,
      title: { source: 'nl', evidence: { quote: '模型自拟标题' } },
    },
  });
  assert.equal(res.status, 'started');
  assert.ok(res.modelDeclared.title, 'title is model_declared (not in L2 vocabulary table)');
  assert.ok(res.modelDeclared.audience, 'audience is model_declared (no provenance)');
  assert.equal(res.requirement.title, '通用自定义模板', 'title falls back to preset Chinese name');
  assert.equal(res.requirement.audience, '', 'audience falls back to preset default');
  assert.equal(res.requirement.provenance.title.source, 'preset');
  assert.equal(res.requirement.provenance.audience.source, 'preset');
  const md = res.requirementCard.markdown;
  assert.ok(md.includes('模型声明（未采信，仅供预览）'));
  assert.ok(md.includes('模型自拟标题'));
  assert.ok(md.includes('研究生'));
  // model_declared never satisfies critical fields
  for (const cf of CRITICAL_FIELDS) {
    assert.notEqual(res.requirement.provenance[cf].source, 'model_declared');
  }
});

test('TEST-NL-06: card for needs_input lists pending questions and shows unresolved fields without hiding defaults', async () => {
  const res = await runNl(ws, defs, {
    utterance: '用 custom-template 把 sources 里的资料做成成品',
    candidate: { preset: 'custom-template' },
    provenance: {},
  });
  assert.equal(res.status, 'needs_input');
  const md = res.requirementCard.markdown;
  assert.ok(md.includes('待确认问题'));
  assert.ok(md.includes('需要补充输入'));
  assert.ok(md.includes('（未确定）'));
  assert.ok(md.includes('默认值与假设'));
  assert.ok(md.includes('缺失'));
  assert.ok(md.includes('md'), 'default format is shown');
  assert.ok(md.includes('sources'), 'default sources shown');
  // standalone renderer accepts the requirement view
  const started = await runCmd(ws, defs, { command: 'digest-card', rawInput: ' --yes --sources sources' });
  const rendered = renderRequirementCard({ requirement: started.requirement, status: 'started', proposedReqId: started.proposedReqId });
  assert.equal(typeof rendered, 'string');
  assert.ok(rendered.includes('需求单卡'));
  assert.ok(rendered.includes('严格摘要卡'));
});
