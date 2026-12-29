// TEST-NL-09: mode × operations rules — faithful+expand op → pending/error;
// expand preset rejects non-expand modes; invalid depth/granularity enums;
// open-book questionTypes invalid/empty; legal values recorded in parameters.
import test from 'node:test';
import assert from 'node:assert/strict';

import { tryParseCommandLine } from '../../src/requirement/flags.js';
import { makeWs, cleanup, loadDefs, runNl, runCmd, pendingFor, pendingFieldSet } from './nl-helpers.mjs';

let ws;
let defs;

test.before(async () => {
  ws = makeWs();
  defs = await loadDefs(ws);
});
test.after(() => cleanup(ws));

test('TEST-NL-09: faithful + expand operator → NL pending invalid-value; command flag → OPERATION_NOT_ALLOWED error', async () => {
  const A = '用 custom-template 把 sources 里的资料忠实理解并拓展成 md。';
  const res = await runNl(ws, defs, {
    utterance: A,
    candidate: {
      preset: 'custom-template',
      mode: 'faithful',
      operations: ['understand', 'expand'],
      format: 'md',
      structure: ['第一部分'],
      acceptance: ['覆盖核心结论'],
    },
    provenance: {
      mode: { source: 'nl', evidence: { quote: '忠实' } },
      operations: { source: 'nl', evidence: { quote: '理解并拓展' } },
      format: { source: 'nl', evidence: { quote: 'md' } },
    },
  });
  assert.equal(res.status, 'needs_input');
  assert.equal(res.canStart, false);
  const opsQ = pendingFor(res, 'operations');
  assert.ok(opsQ, 'operations pending question');
  assert.equal(opsQ.reason, 'invalid-value');
  assert.match(opsQ.question, /expand/);
  assert.equal(res.fields.operations, undefined, 'invalid combination must not be accepted');
  // "拓展" is also an expand-mode word → mode derivation is ambiguous and must be asked too
  const modeQ = pendingFor(res, 'mode');
  assert.ok(modeQ);
  assert.equal(modeQ.reason, 'ambiguous');

  // command flags: faithful + expand op is rejected at parse time with a clear code
  const commandErr = tryParseCommandLine(
    ' --yes --mode faithful --ops understand,expand --format md --structure 第一部分 --accept 覆盖 --sources sources',
    { command: 'general-refine', defs },
  );
  assert.equal(commandErr.ok, false);
  assert.equal(commandErr.error.code, 'OPERATION_NOT_ALLOWED');
  assert.equal(commandErr.error.details.operator, 'expand');
});

test('TEST-NL-09: expand-brief preset rejects non-expand modes (flag error; NL grounded candidate → invalid-value)', async () => {
  const flagErr = tryParseCommandLine(' --mode synthesize', { command: 'expand-brief', defs });
  assert.equal(flagErr.ok, false);
  assert.equal(flagErr.error.code, 'MODE_NOT_ALLOWED');
  assert.deepEqual(flagErr.error.details.allowed, ['expand']);
  const flagErr2 = tryParseCommandLine(' --mode faithful', { command: 'expand-brief', defs });
  assert.equal(flagErr2.error.code, 'MODE_NOT_ALLOWED');

  const res = await runNl(ws, defs, {
    utterance: '用 expand-brief 综合 sources 里的资料做成 md',
    candidate: { preset: 'expand-brief', mode: 'synthesize' },
    provenance: { mode: { source: 'nl', evidence: { quote: '综合' } } },
  });
  assert.equal(res.status, 'needs_input');
  const q = pendingFor(res, 'mode');
  assert.ok(q);
  // preset expand-brief defaults to mode=expand; the grounded candidate synthesize
  // conflicts with it (and is also outside allowedModes) → pending, not started
  assert.ok(['conflict', 'invalid-value'].includes(q.reason));
  assert.deepEqual(q.options, ['expand']);
  if (q.reason === 'conflict') {
    assert.ok(q.sources.some((s) => s.source === 'preset' && s.value === 'expand'));
    assert.ok(q.sources.some((s) => s.source === 'nl' && s.value === 'synthesize'));
  }
  assert.equal(res.fields.mode, undefined);
});

test('TEST-NL-09: invalid depth / granularity enums → unknown-enum pending (not silently dropped/defaulted)', async () => {
  const A = '用 digest-card 把 sources 里的资料做成成品';
  const depth = await runNl(ws, defs, { utterance: A, candidate: { preset: 'digest-card', depth: 'ultra' }, provenance: {} });
  assert.equal(depth.status, 'needs_input');
  assert.equal(pendingFor(depth, 'depth').reason, 'unknown-enum');
  assert.deepEqual(pendingFor(depth, 'depth').options, ['overview', 'standard', 'deep']);
  assert.equal(depth.requirement, null);
  assert.equal(depth.fields.depth, 'overview', 'display keeps the preset default while the invalid candidate is pending');
  assert.ok(depth.modelDeclared.depth);

  const gran = await runNl(ws, defs, { utterance: A, candidate: { preset: 'digest-card', granularity: 'coarse' }, provenance: {} });
  assert.equal(gran.status, 'needs_input');
  assert.equal(pendingFor(gran, 'granularity').reason, 'unknown-enum');
  assert.deepEqual(pendingFor(gran, 'granularity').options, ['brief', 'standard', 'detailed']);
  assert.equal(gran.requirement, null);
  assert.ok(gran.modelDeclared.granularity);

  // valid enum via --set is recorded; invalid enum is a flag error
  const ok = await runCmd(ws, defs, { command: 'digest-card', rawInput: ' --yes --sources sources --set depth=deep --set granularity=detailed' });
  assert.equal(ok.status, 'started');
  assert.equal(ok.requirement.depth, 'deep');
  assert.equal(ok.requirement.granularity, 'detailed');
  assert.equal(ok.requirement.provenance.depth.source, 'flag');
  assert.equal(ok.requirement.provenance.depth.detail, '--set depth');
  const badFlag = tryParseCommandLine(' --set depth=ultra', { command: 'digest-card', defs });
  assert.equal(badFlag.error.code, 'INVALID_SET_VALUE');
  assert.deepEqual(badFlag.error.details.allowed, ['overview', 'standard', 'deep']);
});

test('TEST-NL-09: open-book questionTypes invalid/empty → candidate pending invalid-value; flag → INVALID_SET_VALUE', async () => {
  const A = '用 open-book 把 sources 里的资料做成 html';
  const bad = await runNl(ws, defs, {
    utterance: A,
    candidate: { preset: 'open-book', parameters: { questionTypes: ['essay'] } },
    provenance: {},
  });
  assert.equal(bad.status, 'needs_input');
  const q = pendingFor(bad, 'parameters.questionTypes');
  assert.ok(q, 'questionTypes pending question');
  assert.equal(q.reason, 'invalid-value');
  assert.deepEqual(q.options, ['choice', 'fill', 'judge', 'short-answer']);
  assert.equal(bad.requirement, null);
  assert.ok(bad.modelDeclared['parameters.questionTypes']);

  const empty = await runNl(ws, defs, {
    utterance: A,
    candidate: { preset: 'open-book', parameters: { questionTypes: [] } },
    provenance: {},
  });
  assert.equal(empty.status, 'needs_input');
  assert.equal(pendingFor(empty, 'parameters.questionTypes').reason, 'invalid-value');

  // flags reject the same invalid values at parse time
  for (const raw of [' --set questionTypes=essay', ' --set questionTypes=""', ' --set questionTypes=choice,essay']) {
    const r = tryParseCommandLine(raw, { command: 'open-book', defs });
    assert.equal(r.ok, false, raw);
    assert.equal(r.error.code, 'INVALID_SET_VALUE');
  }
});

test('TEST-NL-09: legal parameter values are recorded in parameters / target fields with flag provenance', async () => {
  const ob = await runCmd(ws, defs, {
    command: 'open-book',
    rawInput:
      ' --yes --sources sources --set questionTypes=choice,fill --set toc=第一章,第二章 --set workDir=work --set deliverablesDir=deliv --set evidenceDir=ev',
  });
  assert.equal(ob.status, 'started');
  const req = ob.requirement;
  assert.deepEqual(req.parameters.questionTypes, ['choice', 'fill']);
  assert.equal(req.parameters.toc, undefined, 'toc must map to deliverable.structure, not parameters');
  assert.deepEqual(req.deliverable.structure, ['第一章', '第二章']);
  assert.equal(req.deliverable.structureSource, 'explicit');
  assert.equal(req.directories.work, 'work');
  assert.equal(req.directories.deliverables, 'deliv');
  assert.equal(req.directories.evidence, 'ev');
  assert.equal(req.provenance['parameters.questionTypes'].source, 'flag');
  assert.equal(req.provenance['parameters.questionTypes'].detail, '--set questionTypes');
  assert.equal(req.provenance['deliverable.structure'].detail, '--set toc');
  assert.equal(req.provenance['directories.work'].detail, '--set workDir');
  // open-book archives its user prompt hash in the requirement (Q-01/MF-5)
  assert.match(req.promptSha256, /^2119bad7b5a61cf79164bc767df3cf96cb0fc70fbadc2a9196f01f647cb3b69f$/);
  assert.match(req.promptParameterizedSha256, /^f1a09a86f77a7e99e84893bd54897a5d822e12d5b0559477a248a237bbf0360c$/);
  assert.equal(req.promptSource, 'user-provided');
  assert.equal(req.promptVersion, 1);

  // custom-template: externalLinks is a non-target preset parameter
  const ct = await runCmd(ws, defs, {
    command: 'general-refine',
    rawInput:
      ' --yes --mode faithful --ops understand,organize --format md --structure 第一部分 --accept 覆盖核心结论 --sources sources --set externalLinks=allow',
  });
  assert.equal(ct.status, 'started');
  assert.equal(ct.requirement.parameters.externalLinks, 'allow');
  assert.equal(ct.requirement.provenance['parameters.externalLinks'].source, 'flag');
});
