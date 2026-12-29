// Preflight blockers/warnings injection, template checks, directory conflict
// errors, authoritative answers for sources/questionTypes/preset, and the
// plan/change/final card renderers.
import test from 'node:test';
import assert from 'node:assert/strict';

import { tryParseCommandLine } from '../../src/requirement/flags.js';
import {
  makeWs,
  cleanup,
  loadDefs,
  runCmd,
  runNl,
  makeDefs,
  BARE_PRESET,
} from './nl-helpers.mjs';
import { renderPlanCard, renderChangeCard, renderFinalApprovalCard } from '../../src/requirement/card.js';

let ws;
let defs;
let bareDefs;

test.before(async () => {
  ws = makeWs();
  defs = await loadDefs(ws);
  bareDefs = makeDefs({ preset: BARE_PRESET });
});
test.after(() => cleanup(ws));

test('preflight: xelatex missing blocks ppt2book pdf; --format md avoids the blocker', async () => {
  const tc = { xelatex: { present: false }, office: { present: false }, pdftotext: { present: true }, tesseract: { present: true, langs: ['chi_sim', 'chi_tra'] } };
  const blocked = await runCmd(ws, defs, { command: 'ppt2book', rawInput: ' --yes --sources slides', toolchain: tc });
  assert.equal(blocked.status, 'error');
  assert.equal(blocked.error.code, 'TOOLCHAIN_MISSING');
  assert.equal(blocked.requirement, null);
  assert.equal(blocked.canStart, false);
  assert.ok(blocked.blockers.some((b) => b.code === 'TOOLCHAIN_MISSING' && b.details.tool === 'xelatex'));
  assert.match(blocked.error.message, /xelatex/);
  assert.match(blocked.error.hint, /--format md/);

  const md = await runCmd(ws, defs, { command: 'ppt2book', rawInput: ' --yes --sources slides --format md', toolchain: tc });
  assert.equal(md.status, 'started');
  assert.equal(md.requirement.deliverable.format, 'md');
  assert.equal(md.blockers.length, 0);
});

test('preflight: office format missing office → TOOLCHAIN_MISSING; builtin html avoids it; warnings do not block', async () => {
  const tc = { xelatex: { present: true }, office: { present: false }, pdftotext: { present: false }, tesseract: { present: true, langs: ['eng'] } };

  const docx = await runCmd(ws, defs, { command: 'research-report', rawInput: ' --yes --sources sources', toolchain: tc });
  assert.equal(docx.status, 'error');
  assert.equal(docx.error.code, 'TOOLCHAIN_MISSING');
  assert.ok(docx.blockers.some((b) => b.details.tool === 'office' && b.details.format === 'docx'));
  assert.match(docx.error.hint, /--format md\/html|--format md/);

  // open-book default html is builtin → no office blocker; tesseract/pdftotext warnings are non-blocking
  const html = await runCmd(ws, defs, { command: 'open-book', rawInput: ' --yes --sources sources', toolchain: tc });
  assert.equal(html.status, 'started');
  assert.equal(html.requirement.deliverable.format, 'html');
  assert.ok(html.warnings.some((w) => w.code === 'TOOLCHAIN_WARNING' && /pdftotext/.test(w.message)));
  assert.ok(html.warnings.some((w) => w.code === 'TOOLCHAIN_WARNING' && /chi_sim/.test(w.message)));
  assert.equal(html.blockers.length, 0);

  // blocked toolchain is reported on the card too
  assert.match(docx.requirementCard.markdown, /阻断/);
  assert.match(docx.requirementCard.markdown, /TOOLCHAIN_MISSING/);
});

test('injected blockers/warnings via input.preflight are merged and block/preview as specified', async () => {
  const blocked = await runCmd(ws, defs, {
    command: 'digest-card',
    rawInput: ' --yes --sources sources',
    preflight: { blockers: [{ code: 'TOOLCHAIN_MISSING', message: '注入的阻断：模板引擎缺失' }], warnings: [{ code: 'W', message: '注入的警告' }] },
  });
  assert.equal(blocked.status, 'error');
  assert.equal(blocked.error.code, 'TOOLCHAIN_MISSING');
  assert.ok(blocked.blockers.some((b) => b.message.includes('注入的阻断')));
  assert.ok(blocked.warnings.some((w) => w.message.includes('注入的警告')));
  // preview (no --yes) with a blocker is still an error — nothing is created
  const previewBlocked = await runCmd(ws, defs, {
    command: 'digest-card',
    rawInput: ' --sources sources',
    preflight: { blockers: [{ code: 'TOOLCHAIN_MISSING', message: '阻断' }] },
  });
  assert.equal(previewBlocked.status, 'error');
  assert.equal(previewBlocked.canStart, false);
});

test('template check injection: missing template → blocker; resolved override recorded in requirement.template', async () => {
  const missing = await runCmd(ws, defs, {
    command: 'digest-card',
    rawInput: ' --yes --sources sources --set template=my-template',
    deps: { checkTemplate: (name) => ({ error: { code: 'TEMPLATE_MISSING', message: `模板不存在：${name}` } }) },
  });
  assert.equal(missing.status, 'error');
  assert.equal(missing.error.code, 'TEMPLATE_MISSING');
  assert.ok(missing.blockers.some((b) => b.code === 'TEMPLATE_MISSING'));
  assert.equal(missing.requirement, null);

  const resolved = await runCmd(ws, defs, {
    command: 'digest-card',
    rawInput: ' --yes --sources sources --set template=my-template',
    deps: { checkTemplate: (name) => ({ ok: true, override: `templates/${name}.md` }) },
  });
  assert.equal(resolved.status, 'started');
  assert.equal(resolved.requirement.template.name, 'my-template');
  assert.equal(resolved.requirement.template.override, 'templates/my-template.md');
  assert.equal(resolved.requirement.provenance['template.name'].source, 'flag');
  assert.equal(resolved.requirement.provenance['template.name'].detail, '--set template');
});

test('directory conflict: workDir overlapping a source dir / requirements dir → DIRECTORY_CONFLICT error, no run', async () => {
  const r1 = await runCmd(ws, defs, { command: 'open-book', rawInput: ' --yes --sources sources --set workDir=sources' });
  assert.equal(r1.status, 'error');
  assert.equal(r1.error.code, 'DIRECTORY_CONFLICT');
  assert.equal(r1.requirement, null);
  assert.ok(r1.error.details.conflicts.length > 0);
  assert.ok(r1.error.details.conflicts.some((c) => c.pair.includes('directories.work') && c.pair.includes('sources.dirs')));
  // digest-card does not declare workDir/deliverablesDir → parser rejects with UNKNOWN_SET_KEY
  await assert.rejects(
    () => runCmd(ws, defs, { command: 'digest-card', rawInput: ' --yes --sources sources --set deliverablesDir=requirements' }),
    (e) => e.code === 'UNKNOWN_SET_KEY',
  );
  const r3 = await runCmd(ws, defs, { command: 'open-book', rawInput: ' --yes --sources sources --set deliverablesDir=requirements' });
  assert.equal(r3.status, 'error');
  assert.equal(r3.error.code, 'DIRECTORY_CONFLICT');
});

test('answers: sources filled by authoritative answer (existing dir) → user_answer provenance; preset lacks sources default', async () => {
  const A = '用 bare 把资料忠实理解并整理成 md。结构：第一部分 概述。验收标准：覆盖核心结论。';
  const res = await runNl(ws, bareDefs, {
    utterance: A,
    candidate: {
      preset: 'bare',
      mode: 'faithful',
      operations: ['understand', 'organize'],
      format: 'md',
      structure: ['第一部分 概述'],
      acceptance: ['覆盖核心结论'],
    },
    provenance: {
      mode: { source: 'nl', evidence: { quote: '忠实理解' } },
      operations: { source: 'nl', evidence: { quote: '忠实理解并整理' } },
      format: { source: 'nl', evidence: { quote: 'md' } },
      structure: { source: 'nl', evidence: { quote: '结构：第一部分 概述' } },
      acceptance: { source: 'nl', evidence: { quote: '验收标准：覆盖核心结论' } },
    },
    answers: [{ field: 'sources', value: ['slides'], questionId: 'Q-sources-1' }],
    authorityAnswers: [{ text: '用 slides 里的课件' }],
  });
  assert.equal(res.status, 'started', JSON.stringify(res.pendingQuestions));
  assert.deepEqual(res.requirement.sources.dirs, ['slides']);
  assert.equal(res.requirement.provenance['sources.dirs'].source, 'user_answer');
  assert.equal(res.requirement.provenance['sources.dirs'].evidence.quote, '用 slides 里的课件');
  assert.equal(res.requirement.provenance['sources.dirs'].detail, 'answer:Q-sources-1');
});

test('answers: open-book questionTypes filled by authoritative answer (Chinese options) → parameters.questionTypes user_answer', async () => {
  const res = await runNl(ws, defs, {
    utterance: '用 open-book 把 sources 里的资料做成 html',
    candidate: { preset: 'open-book' },
    provenance: {},
    answers: [{ field: 'questionTypes', value: ['choice', 'fill'], questionId: 'Q-questionTypes-1' }],
    authorityAnswers: [{ text: '题型：选择题、填空题' }],
  });
  assert.equal(res.status, 'started', JSON.stringify(res.pendingQuestions));
  assert.deepEqual(res.requirement.parameters.questionTypes, ['choice', 'fill']);
  assert.equal(res.requirement.provenance['parameters.questionTypes'].source, 'user_answer');
  assert.equal(res.requirement.provenance['parameters.questionTypes'].evidence.quote, '题型:选择题、填空题');
  assert.equal(res.requirement.deliverable.format, 'html');

  // option labels alone (ask_user_question persisted labels) are authoritative too
  const byLabel = await runNl(ws, defs, {
    utterance: '用 open-book 把 sources 里的资料做成 html',
    candidate: { preset: 'open-book' },
    provenance: {},
    answers: [{ field: 'questionTypes', value: ['choice', 'fill'], questionId: 'Q-questionTypes-2' }],
    authorityAnswers: [{ text: '', optionLabel: 'choice' }, { text: '', optionLabel: 'fill' }],
  });
  assert.equal(byLabel.status, 'started', JSON.stringify(byLabel.pendingQuestions));
  assert.deepEqual(byLabel.requirement.parameters.questionTypes, ['choice', 'fill']);
  assert.equal(byLabel.requirement.provenance['parameters.questionTypes'].source, 'user_answer');
  assert.equal(byLabel.requirement.provenance['parameters.questionTypes'].evidence.quote, 'choice、fill');
});

test('answers: preset resolved by a grounded authoritative answer when the candidate preset is not named in A', async () => {
  const res = await runNl(ws, defs, {
    utterance: '用 sources 里的资料做成成品',
    candidate: { preset: 'ppt2book' },
    provenance: {},
    answers: [{ field: 'preset', value: 'ppt2book', questionId: 'Q-preset-1' }],
    authorityAnswers: [{ text: '用 ppt2book 做教材' }],
  });
  assert.equal(res.status, 'started', JSON.stringify(res.pendingQuestions));
  assert.equal(res.requirement.preset, 'ppt2book');
  assert.equal(res.requirement.workflow, 'faithful-reconstruct');
  assert.equal(res.requirement.mode, 'faithful');
  assert.equal(res.requirement.provenance['sources.dirs'].source, 'preset');
  assert.equal(res.modelDeclared.preset, undefined, 'grounded answer clears the preset model-declaration');
});

test('card renderers: plan card WBS (injected tasks/stages), change card and final approval card', async () => {
  const started = await runCmd(ws, defs, { command: 'digest-card', rawInput: ' --yes --sources sources' });
  assert.equal(started.status, 'started');
  const plan = renderPlanCard({
    requirement: started.requirement,
    tasks: [
      { id: 'T-0001', title: '提取来源', stageId: 'extract', covers: ['claims'], blockedBy: [] },
      { id: 'T-0002', title: '撰写草稿', stageId: 'draft', covers: ['coverage'], blockedBy: ['T-0001'] },
    ],
    stages: [
      { id: 'intake', title: '需求确认', kind: 'builtin-intake', gate: 'requirement' },
      { id: 'draft', title: '草稿', kind: 'work' },
    ],
  });
  assert.match(plan, /执行计划卡/);
  assert.match(plan, /工作分解（WBS）/);
  assert.ok(plan.includes('T-0001'));
  assert.ok(plan.includes('T-0002'));
  assert.ok(plan.includes('阶段计划'));
  assert.ok(plan.includes('交付结构'));
  assert.ok(plan.includes('验收标准'));
  assert.ok(plan.includes('严格摘要卡'));
  // basic plan without injected WBS still renders
  const planBasic = renderPlanCard({ fields: { title: '无 WBS', mode: 'faithful', 'deliverable.format': 'md' } });
  assert.match(planBasic, /（工作计划由运行引擎在计划阶段物化/);

  const change = renderChangeCard({
    runId: 'digest-card-20261230-a1b2',
    reason: '用户补充验收标准',
    revision: 2,
    changes: [{ field: 'deliverable.format', oldValue: 'md', newValue: 'docx' }],
    affects: ['requirement', 'plan'],
  });
  assert.match(change, /变更卡/);
  assert.ok(change.includes('digest-card-20261230-a1b2'));
  assert.ok(change.includes('deliverable.format'));
  assert.ok(change.includes('md'));
  assert.ok(change.includes('docx'));
  assert.ok(change.includes('用户补充验收标准'));

  const finalCard = renderFinalApprovalCard({
    runId: 'digest-card-20261230-a1b2',
    title: '严格摘要卡',
    deliverable: { file: 'deliverable.md', sha256: 'f'.repeat(64) },
    acceptanceMet: false,
    unmetAcceptance: [{ id: 'A2', text: '来源可查' }],
    gaps: [{ id: 'G-0001' }],
    findings: [{ severity: 'minor' }],
  });
  assert.match(finalCard, /最终确认卡/);
  assert.ok(finalCard.includes('deliverable.md'));
  assert.ok(finalCard.includes('验收达成：否'));
  assert.ok(finalCard.includes('A2 来源可查'));
  assert.ok(finalCard.includes('缺口：1 项'));
  assert.ok(finalCard.includes('验证发现：1 项'));
});

test('extra flag boundaries: --min-chars strict integer, --language BCP47, --accept/--structure length limits', () => {
  const err = (raw) => {
    const r = tryParseCommandLine(raw, { command: 'digest-card', defs });
    assert.equal(r.ok, false, raw);
    return r.error;
  };
  assert.equal(err(' --min-chars 0').code, 'INVALID_FLAG_VALUE');
  assert.equal(err(' --min-chars 1.5').code, 'INVALID_FLAG_VALUE');
  assert.equal(err(' --min-chars -3').code, 'INVALID_FLAG_VALUE');
  assert.equal(err(' --min-chars abc').code, 'INVALID_FLAG_VALUE');
  assert.equal(err(' --language zh_CN').code, 'INVALID_FLAG_VALUE');
  assert.equal(err(' --language ""').code, 'INVALID_FLAG_VALUE');
  assert.equal(err(` --structure ${'长'.repeat(81)}`).code, 'INVALID_FLAG_VALUE');
  assert.equal(err(` --accept ${'长'.repeat(201)}`).code, 'INVALID_FLAG_VALUE');
  const ok = tryParseCommandLine(' --min-chars 01 --language en-US --audience ""', { command: 'digest-card', defs });
  assert.equal(ok.ok, true);
  assert.equal(ok.value.flags.minChars, 1);
  assert.equal(ok.value.flags.language, 'en-US');
  assert.equal(ok.value.flags.audience, '');
});
