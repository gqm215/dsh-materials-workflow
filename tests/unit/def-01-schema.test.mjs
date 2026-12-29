// TEST-DEF-01 (strict schema, YAML/JSON safety, x-*), TEST-DEF-05 (closed
// sets, command validator, fixed operators), TEST-DEF-06 (preset parameters),
// TEST-DEF-07 (stage machine legality). Real YAML parsing via the loader.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { loadDefinitions } from '../../src/definitions/registry.js';
import { validateWorkflow } from '../../src/schema/workflow.js';
import { validatePreset } from '../../src/schema/preset.js';
import { validateRubric } from '../../src/schema/rubric.js';
import { validateDefinitions } from '../../src/definitions/validate.js';
import {
  OPERATORS,
  OPERATOR_IDS,
  OPERATOR_LIST,
  isOperator,
  operatorsForMode,
  validateOperators,
  describeOperator,
} from '../../src/definitions/operators.js';
import {
  makeEnv,
  defsRoot,
  writeText,
  writeYaml,
  writeJson,
  writePair,
  customWorkflow,
  customPreset,
  deepMix,
  hasDiag,
  errorsOf,
  diagCodes,
} from './def-helpers.mjs';

const wfCtx = (extra = {}) => ({ file: 'fixture.yaml', scope: 'workspace', builtin: false, ...extra });
const wf = (over = {}, ctx = {}) => validateWorkflow(customWorkflow(over), wfCtx(ctx));

async function builtinDefs(t) {
  const env = makeEnv(t, 'mw-def01-');
  const defs = await loadDefinitions(env.ws, { homeDir: env.home });
  assert.equal(defs.ok, true, `bundle must be valid, got: ${errorsOf(defs.diagnostics).map((d) => `${d.code}:${d.message}`).join('; ')}`);
  return { env, defs };
}

// ---------------------------------------------------------------- TEST-DEF-01

test('TEST-DEF-01 YAML/JSON loading: x-* accepted and preserved, JSON accepted with same schema', async (t) => {
  const env = makeEnv(t, 'mw-def01-x-');
  const root = defsRoot(env);
  const pair = writePair(root, {
    workflowOverrides: {
      'x-flow-ext': { note: 'extension kept in snapshot' },
      stages: [
        { id: 'intake', kind: 'builtin-intake' },
        {
          id: 'work',
          kind: 'work',
          artifacts: ['30_draft/draft.md'],
          checks: [{ type: 'min-chars', file: '30_draft/draft.md', min: 10, 'x-check-ext': true }],
          'x-stage-ext': true,
        },
        { id: 'render', kind: 'render', artifacts: ['{{candidate}}'], 'x-stage-ext': 2 },
        { id: 'publish', kind: 'builtin-publish' },
      ],
    },
    presetOverrides: { 'x-preset-ext': { owner: 'test' } },
  });
  const defs = await loadDefinitions(env.ws, { homeDir: env.home });
  assert.equal(defs.ok, true, errorsOf(defs.diagnostics).map((d) => d.message).join('; '));
  assert.ok(defs.workflows['my-flow'], 'x-* workflow must load');
  assert.deepEqual(defs.workflows['my-flow']['x-flow-ext'], { note: 'extension kept in snapshot' });
  assert.deepEqual(defs.workflows['my-flow'].stages[1]['x-stage-ext'], true);
  assert.deepEqual(defs.workflows['my-flow'].stages[1].checks[0]['x-check-ext'], true);
  assert.deepEqual(defs.presets['my-preset']['x-preset-ext'], { owner: 'test' });

  // JSON definitions go through the same schema.
  const env2 = makeEnv(t, 'mw-def01-json-');
  const root2 = defsRoot(env2);
  writeJson(root2, 'workflows/my-flow.json', customWorkflow({ 'x-json': true }));
  writeJson(root2, 'presets/my-preset.json', customPreset());
  const jsonDefs = await loadDefinitions(env2.ws, { homeDir: env2.home });
  assert.equal(jsonDefs.ok, true, errorsOf(jsonDefs.diagnostics).map((d) => d.message).join('; '));
  assert.ok(jsonDefs.workflows['my-flow']);
  assert.ok(jsonDefs.presets['my-preset']);
  assert.equal(jsonDefs.workflows['my-flow']['x-json'], true);

  // Same schema: an unknown field in JSON is rejected exactly like YAML.
  writeJson(root2, 'presets/bad.json', customPreset({ id: 'bad-preset', bogus: 'nope' }));
  const badDefs = await loadDefinitions(env2.ws, { homeDir: env2.home });
  assert.ok(hasDiag(badDefs.diagnostics, 'DEF_SCHEMA', { field: 'bogus', fileIncludes: 'bad.json' }));
  assert.equal(badDefs.presets['bad-preset'], undefined);
  assert.ok(badDefs.presets['my-preset'], 'other JSON definitions stay usable');
  assert.ok(pair.workflow);
});

test('TEST-DEF-01 strict schema: missing schemaVersion/kind, unknown fields (top-level and nested) report file + field', async (t) => {
  const env = makeEnv(t, 'mw-def01-schema-');
  const root = defsRoot(env);

  // missing kind: registry cannot bucket the file -> DEF_SCHEMA field kind
  const wfNoKind = customWorkflow({ id: 'no-kind' });
  delete wfNoKind.kind;
  writeYaml(root, 'workflows/no-kind.yaml', wfNoKind);

  // missing schemaVersion: schema validator reports schemaVersion
  const wfNoVer = customWorkflow({ id: 'no-ver', defaultPreset: 'my-preset' });
  delete wfNoVer.schemaVersion;
  writeYaml(root, 'workflows/no-ver.yaml', wfNoVer);

  // unknown top-level field on a preset
  writeYaml(root, 'presets/unknown-top.yaml', customPreset({ id: 'unknown-top', bogusTop: 1 }));
  // unknown nested stage field on a workflow
  writeYaml(
    root,
    'workflows/unknown-nested.yaml',
    customWorkflow({
      id: 'unknown-nested',
      stages: [
        { id: 'intake', kind: 'builtin-intake' },
        { id: 'work', kind: 'work', artifacts: ['30_draft/draft.md'], chekcs: [] },
        { id: 'render', kind: 'render', artifacts: ['{{candidate}}'] },
        { id: 'publish', kind: 'builtin-publish' },
      ],
    }),
  );
  // unknown field on an approval stage gate value (enum)
  writeYaml(
    root,
    'workflows/bad-gate.yaml',
    customWorkflow({
      id: 'bad-gate',
      stages: [
        { id: 'intake', kind: 'builtin-intake' },
        { id: 'confirm', kind: 'approval', gate: 'nonsense', confirms: ['requirement'] },
        { id: 'render', kind: 'render', artifacts: ['{{candidate}}'] },
      ],
    }),
  );

  const defs = await loadDefinitions(env.ws, { homeDir: env.home });
  assert.ok(hasDiag(defs.diagnostics, 'DEF_SCHEMA', { field: 'kind', fileIncludes: 'no-kind.yaml' }), 'missing kind');
  assert.ok(hasDiag(defs.diagnostics, 'DEF_SCHEMA', { field: 'schemaVersion', fileIncludes: 'no-ver.yaml' }), 'missing schemaVersion');
  assert.ok(hasDiag(defs.diagnostics, 'DEF_SCHEMA', { field: 'bogusTop', fileIncludes: 'unknown-top.yaml' }), 'unknown top-level field');
  const nested = defs.diagnostics.find((d) => d.file.includes('unknown-nested.yaml') && d.field === 'stages[1].chekcs');
  assert.ok(nested, `nested unknown field must carry stages[1].chekcs, got ${JSON.stringify(defs.diagnostics.filter((d) => d.file.includes('unknown-nested.yaml')).map((d) => d.field))}`);
  assert.ok(hasDiag(defs.diagnostics, 'DEF_SCHEMA', { field: 'stages[1].gate', fileIncludes: 'bad-gate.yaml' }), 'bad gate enum');
  for (const id of ['no-kind', 'no-ver', 'unknown-top', 'unknown-nested', 'bad-gate']) {
    assert.equal(defs.workflows[id], undefined, `${id} must not load`);
    assert.equal(defs.presets[id], undefined, `${id} must not load`);
  }
  // builtins unaffected
  assert.ok(defs.workflows['general-refine']);
  assert.ok(defs.presets['digest-card']);
  // every diagnostic has file + message; schema diagnostics carry field
  for (const d of defs.diagnostics.filter((x) => x.code === 'DEF_SCHEMA')) {
    assert.ok(d.file, 'diagnostic has file');
    assert.ok(typeof d.message === 'string' && d.message.length > 0);
  }
});

test('TEST-DEF-01 YAML safety: duplicate keys, !!js/custom tags, aliases/bombs, deep nesting, oversized files => DEF_PARSE', async (t) => {
  const env = makeEnv(t, 'mw-def01-yaml-');
  const root = defsRoot(env);
  writePair(root); // valid custom pair to prove isolation

  // duplicate keys
  writeText(root, 'workflows/dup.yaml', 'schemaVersion: 2\nkind: materials-workflow/workflow\nid: dup\nid: dup2\n');
  // !!js/function (unresolved tag)
  writeText(root, 'workflows/js.yaml', 'schemaVersion: 2\nkind: materials-workflow/workflow\nid: js\nx-fn: !!js/function "function(){}"\n');
  // custom tag
  writeText(root, 'workflows/custom-tag.yaml', 'schemaVersion: 2\nkind: materials-workflow/workflow\nid: custom-tag\nx-v: !evil foo\n');
  // aliases (anchor + alias) -> alias resolution disabled
  writeText(root, 'workflows/alias.yaml', `schemaVersion: 2\nkind: materials-workflow/workflow\nid: alias-wf\nx-a: &a [1, 2, 3]\nx-b: *a\n`);
  // alias bomb
  writeText(
    root,
    'workflows/alias-bomb.yaml',
    [
      'schemaVersion: 2',
      'kind: materials-workflow/workflow',
      'id: alias-bomb',
      'x-a: &a [1, 1, 1, 1, 1, 1, 1, 1, 1, 1]',
      'x-b: &b [*a, *a, *a, *a, *a, *a, *a, *a, *a, *a]',
      'x-c: &c [*b, *b, *b, *b, *b, *b, *b, *b, *b, *b]',
      'x-d: &d [*c, *c, *c, *c, *c, *c, *c, *c, *c, *c]',
      'x-e: *d',
      '',
    ].join('\n'),
  );
  // deep nesting (> maxDepth 32)
  let deep = 'leaf';
  for (let i = 0; i < 80; i += 1) deep = [deep];
  writeText(root, 'workflows/deep.yaml', `schemaVersion: 2\nkind: materials-workflow/workflow\nid: deep\nx-deep: ${JSON.stringify(deep)}\n`);
  // oversized file (> 1 MiB default cap)
  const filler = 'x'.repeat(1024 * 1024 + 100);
  writeText(root, 'workflows/big.yaml', `schemaVersion: 2\nkind: materials-workflow/workflow\nid: big\nx-filler: "${filler}"\n`);

  const defs = await loadDefinitions(env.ws, { homeDir: env.home });
  for (const name of ['dup.yaml', 'js.yaml', 'custom-tag.yaml', 'alias.yaml', 'alias-bomb.yaml', 'deep.yaml', 'big.yaml']) {
    assert.ok(hasDiag(defs.diagnostics, 'DEF_PARSE', { fileIncludes: name }), `${name} must produce DEF_PARSE; got ${JSON.stringify(defs.diagnostics.filter((d) => d.file.includes(name)).map((d) => d.code))}`);
  }
  assert.equal(defs.workflows['dup'], undefined);
  assert.equal(defs.workflows['alias-wf'], undefined);
  assert.ok(defs.workflows['my-flow'], 'valid definition survives malformed neighbours');
  assert.ok(defs.workflows['general-refine'], 'bundle survives malformed workspace files');

  // validateDefinitions is pure and returns the same diagnostics as a fresh array
  const snap = defs.diagnostics.length;
  const revalidated = validateDefinitions(defs);
  assert.notEqual(revalidated, defs.diagnostics, 'returns a copy');
  assert.equal(revalidated.length, snap);
  assert.equal(defs.diagnostics.length, snap, 'defs.diagnostics not mutated');
});

// ---------------------------------------------------------------- TEST-DEF-05

test('TEST-DEF-05 closed sets: unknown check/operator/unit enumerator, verify without tasks, command validator', async (t) => {
  const env = makeEnv(t, 'mw-def05-');
  // unknown check type
  let res = wf({
    stages: [
      { id: 'intake', kind: 'builtin-intake' },
      { id: 'work', kind: 'work', artifacts: ['30_draft/draft.md'], checks: [{ type: 'no-such-check' }] },
      { id: 'render', kind: 'render', artifacts: ['{{candidate}}'] },
      { id: 'publish', kind: 'builtin-publish' },
    ],
  });
  assert.equal(res.ok, false);
  assert.ok(hasDiag(res.diagnostics, 'DEF_UNKNOWN_CHECK', { field: 'stages[1].checks[0].type' }));

  // unknown operator in available
  res = wf({ operators: { available: ['understand', 'summarize'], order: ['understand'], stagePlan: undefined } });
  assert.ok(hasDiag(res.diagnostics, 'DEF_UNKNOWN_OPERATOR', { field: 'operators.available[1]' }));

  // unknown operator on a stage; operator outside available
  res = wf({ operators: { available: ['understand'], order: ['understand'], stagePlan: undefined }, stages: [{ id: 'intake', kind: 'builtin-intake' }, { id: 'work', kind: 'work', artifacts: ['30_draft/draft.md'], operators: ['teleport'] }, { id: 'render', kind: 'render', artifacts: ['{{candidate}}'] }, { id: 'publish', kind: 'builtin-publish' }] });
  assert.ok(hasDiag(res.diagnostics, 'DEF_UNKNOWN_OPERATOR', { field: 'stages[1].operators[0]' }));
  res = wf({ operators: { available: ['understand'], order: ['understand'], stagePlan: undefined }, stages: [{ id: 'intake', kind: 'builtin-intake' }, { id: 'work', kind: 'work', artifacts: ['30_draft/draft.md'], operators: ['organize'] }, { id: 'render', kind: 'render', artifacts: ['{{candidate}}'] }, { id: 'publish', kind: 'builtin-publish' }] });
  assert.ok(hasDiag(res.diagnostics, 'DEF_SCHEMA', { field: 'stages[1].operators[0]' }), 'stage operator must be subset of available');

  // unknown unit enumerator
  res = wf({ units: [{ type: 'file', idPrefix: 'SRC', key: 'file', enumerator: 'files-magic', required: true }] });
  assert.ok(hasDiag(res.diagnostics, 'DEF_UNKNOWN_UNIT', { field: 'units[0].enumerator' }));
  // unit type/enumerator mismatch
  res = wf({ units: [{ type: 'file', idPrefix: 'SRC', key: 'file', enumerator: 'pptx-slides', required: true }] });
  assert.ok(hasDiag(res.diagnostics, 'DEF_SCHEMA', { field: 'units[0].enumerator' }));

  // verify stage without verification.tasks (custom workflow)
  const verifyStages = [
    { id: 'intake', kind: 'builtin-intake' },
    { id: 'work', kind: 'work', artifacts: ['30_draft/draft.md'] },
    { id: 'render', kind: 'render', artifacts: ['{{candidate}}'] },
    { id: 'verify', kind: 'verify' },
    { id: 'final', kind: 'approval', gate: 'final', confirms: ['final'], policy: 'human', onReject: { action: 'stay' } },
    { id: 'publish', kind: 'builtin-publish' },
  ];
  res = wf({ stages: verifyStages });
  assert.ok(res.diagnostics.some((d) => d.code === 'DEF_INVALID_SEQUENCE' && /verify 阶段要求 workflow\.verification\.tasks 非空/.test(d.message) && d.field === 'stages[3].kind'), 'verify without tasks must fail');
  // with verification.tasks it passes (criticalDomains omitted => default six)
  res = wf({
    stages: verifyStages,
    verification: {
      tasks: [
        { id: 'critical-audit', title: '审计', role: 'verifier', covers: ['claims', 'coverage', 'traceability', 'citations', 'clean-deliverable', 'source-integrity'], instructions: '核验' },
        { id: 'rubric-review', title: '评审', role: 'reviewer', covers: ['rubric'], instructions: '评审' },
      ],
    },
  });
  assert.equal(res.ok, true, errorsOf(res.diagnostics).map((d) => d.message).join('; '));
  assert.deepEqual(res.value.verification.criticalDomains, ['claims', 'coverage', 'traceability', 'citations', 'clean-deliverable', 'source-integrity']);
  // unknown domain in covers
  res = wf({
    stages: verifyStages,
    verification: {
      tasks: [
        { id: 'critical-audit', title: '审计', role: 'verifier', covers: ['claims', 'mystery-domain'], instructions: '核验' },
        { id: 'rubric-review', title: '评审', role: 'reviewer', covers: ['rubric'], instructions: '评审' },
      ],
    },
  });
  assert.ok(res.diagnostics.some((d) => d.code === 'DEF_SCHEMA' && /covers 领域/.test(d.message)));
  // uncovered critical domain
  res = wf({
    stages: verifyStages,
    verification: {
      tasks: [{ id: 'rubric-review', title: '评审', role: 'reviewer', covers: ['rubric'], instructions: '评审' }],
    },
  });
  assert.ok(res.diagnostics.some((d) => d.code === 'DEF_SCHEMA' && /未被任何验证任务覆盖/.test(d.message)));

  // type:'command' validator: missing scriptFiles / missing script file / valid
  const cmdStage = (check) => [
    { id: 'intake', kind: 'builtin-intake' },
    { id: 'work', kind: 'work', artifacts: ['30_draft/draft.md'], checks: [check] },
    { id: 'render', kind: 'render', artifacts: ['{{candidate}}'] },
    { id: 'publish', kind: 'builtin-publish' },
  ];
  res = validateWorkflow(customWorkflow({ stages: cmdStage({ type: 'command', command: 'node', args: ['{{workspace}}/scripts/check.mjs'] }) }), wfCtx({ workspace: env.ws }));
  assert.ok(hasDiag(res.diagnostics, 'DEF_INVALID_VALIDATOR', { field: 'stages[1].checks[0].scriptFiles' }), 'command without scriptFiles');
  res = validateWorkflow(customWorkflow({ stages: cmdStage({ type: 'command', command: 'node', args: [], scriptFiles: ['scripts/missing.mjs'] }) }), wfCtx({ workspace: env.ws }));
  assert.ok(hasDiag(res.diagnostics, 'DEF_INVALID_VALIDATOR', { field: 'stages[1].checks[0].scriptFiles[0]' }), 'missing script file');
  writeText(env.ws, 'scripts/check.mjs', 'console.log("ok");\n');
  res = validateWorkflow(customWorkflow({ stages: cmdStage({ type: 'command', command: 'node', args: ['{{workspace}}/scripts/check.mjs'], timeoutMs: 5000, env: { CHECK: '1' }, scriptFiles: ['scripts/check.mjs'] }) }), wfCtx({ workspace: env.ws }));
  assert.equal(res.ok, true, errorsOf(res.diagnostics).map((d) => d.message).join('; '));
  // placeholder outside whitelist in args
  res = validateWorkflow(customWorkflow({ stages: cmdStage({ type: 'command', command: 'node', args: ['{{evil}}'], scriptFiles: ['scripts/check.mjs'] }) }), wfCtx({ workspace: env.ws }));
  assert.ok(res.diagnostics.some((d) => d.code === 'DEF_INVALID_VALIDATOR' && /不允许的占位符/.test(d.message)));
  // scriptFiles path traversal
  res = validateWorkflow(customWorkflow({ stages: cmdStage({ type: 'command', command: 'node', args: [], scriptFiles: ['../escape.mjs'] }) }), wfCtx({ workspace: env.ws }));
  assert.ok(hasDiag(res.diagnostics, 'DEF_INVALID_VALIDATOR', { field: 'stages[1].checks[0].scriptFiles[0]' }));
});

test('TEST-DEF-05 seven operators are a fixed catalog: selection/order only, mode boundaries, duplicates', () => {
  assert.deepEqual([...OPERATOR_IDS], ['understand', 'organize', 'induce', 'refine', 'expand', 'digest', 'explain']);
  assert.equal(OPERATOR_LIST.length, 7);
  for (const id of OPERATOR_IDS) {
    const op = OPERATORS[id];
    assert.equal(op.id, id);
    assert.match(op.name, /[\u4e00-\u9fff]/, `${id} has a Chinese name`);
    assert.ok(op.summary.length > 10);
    assert.ok(op.outputs.length >= 1);
    assert.ok(op.boundary && op.boundary.length >= 8, `${id} boundary documented`);
    assert.ok(op.modeNotes.faithful && op.modeNotes.synthesize && op.modeNotes.expand);
    assert.ok(isOperator(id));
  }
  assert.ok(!isOperator('summarize'));
  assert.ok(!operatorsForMode('faithful').includes('expand'));
  assert.ok(!operatorsForMode('synthesize').includes('expand'));
  assert.ok(operatorsForMode('expand').includes('expand'));
  assert.match(describeOperator('digest', 'faithful'), /总结.*digest/);
  assert.match(describeOperator('expand', 'faithful'), /禁止/);

  // dedupe/normalize to workflow order
  let r = validateOperators(['digest', 'understand', 'digest'], { available: OPERATOR_IDS, order: OPERATOR_IDS, mode: 'faithful' });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.code === 'DUP_OPERATION'));
  assert.deepEqual(r.operators, ['understand', 'digest']);
  // unknown operator
  r = validateOperators(['understand', 'summarize'], { available: OPERATOR_IDS, order: OPERATOR_IDS });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.code === 'DEF_UNKNOWN_OPERATOR'));
  // expand only in expand mode
  r = validateOperators(['understand', 'expand'], { available: OPERATOR_IDS, order: OPERATOR_IDS, mode: 'faithful' });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.code === 'OPERATION_NOT_ALLOWED'));
  r = validateOperators(['understand', 'expand'], { available: OPERATOR_IDS, order: OPERATOR_IDS, mode: 'expand' });
  assert.equal(r.ok, true);
  // outside workflow available
  r = validateOperators(['explain'], { available: ['understand', 'organize', 'induce', 'refine'], order: ['understand', 'organize', 'induce', 'refine'], mode: 'faithful' });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.code === 'OPERATION_NOT_ALLOWED'));
  // empty
  r = validateOperators([], { available: OPERATOR_IDS, order: OPERATOR_IDS });
  assert.equal(r.ok, false);
  // definitions cannot invent operators
  const res = wf({ operators: { available: ['understand', 'measure'], order: ['understand'], stagePlan: undefined } });
  assert.ok(hasDiag(res.diagnostics, 'DEF_UNKNOWN_OPERATOR'));
});

// ---------------------------------------------------------------- TEST-DEF-06

test('TEST-DEF-06 preset parameters: every built-in declares depth/granularity and its --set keys; defaults agree', async (t) => {
  const { defs } = await builtinDefs(t);
  const expectedKeys = {
    'digest-card': ['depth', 'granularity'],
    'research-report': ['depth', 'granularity'],
    'expand-brief': ['depth', 'granularity'],
    'custom-template': ['depth', 'granularity', 'citationPolicy', 'externalLinks'],
    ppt2book: ['depth', 'granularity', 'imageMode'],
    'review-handbook': ['depth', 'granularity'],
    'open-book': ['questionTypes', 'toc', 'workDir', 'deliverablesDir', 'evidenceDir', 'depth', 'granularity'],
  };
  for (const [id, keys] of Object.entries(expectedKeys)) {
    const p = defs.presets[id];
    assert.ok(p, `preset ${id}`);
    assert.ok(p.parameters, `${id}.parameters`);
    for (const key of keys) assert.ok(p.parameters[key], `${id} must declare --set key ${key}`);
    assert.equal(p.parameters.depth.default, p.defaults.depth, `${id} depth default == parameter default`);
    assert.equal(p.parameters.granularity.default, p.defaults.granularity, `${id} granularity default == parameter default`);
    for (const [name, spec] of Object.entries(p.parameters)) {
      assert.ok(spec.description && spec.description.length > 0, `${id}.${name} description`);
    }
  }
  // open-book parameter mappings (§3.4.2, §8.4)
  const ob = defs.presets['open-book'];
  assert.equal(ob.parameters.questionTypes.type, 'list');
  assert.deepEqual(ob.parameters.questionTypes.values, ['choice', 'fill', 'judge', 'short-answer']);
  assert.deepEqual(ob.parameters.questionTypes.default, ['choice', 'fill', 'judge', 'short-answer']);
  assert.equal(ob.parameters.toc.target, 'deliverable.structure');
  assert.deepEqual(ob.parameters.toc.default, ob.defaults.deliverable.structure);
  assert.equal(ob.parameters.workDir.target, 'directories.work');
  assert.equal(ob.parameters.workDir.default, '_dsh');
  assert.equal(ob.parameters.deliverablesDir.target, 'directories.deliverables');
  assert.equal(ob.parameters.deliverablesDir.default, 'deliverables/<req-id>');
  assert.equal(ob.parameters.evidenceDir.target, 'directories.evidence');
  assert.equal(ob.parameters.evidenceDir.default, 'evidence/<req-id>');
  assert.equal(ob.parameters.imageMode, undefined);
  // ppt2book imageMode
  assert.equal(defs.presets.ppt2book.parameters.imageMode.type, 'enum');
  assert.deepEqual(defs.presets.ppt2book.parameters.imageMode.values, ['original', 'redraw']);
  assert.equal(defs.presets.ppt2book.parameters.imageMode.default, 'original');
  // custom-template citationPolicy maps to the requirement field; externalLinks has no target (parameters.externalLinks)
  assert.equal(defs.presets['custom-template'].parameters.citationPolicy.target, 'deliverable.citationPolicy');
  assert.equal(defs.presets['custom-template'].parameters.externalLinks.target, undefined);
});

test('TEST-DEF-06 preset validation rejects invalid parameters, formats/modes, structure and directory config', async (t) => {
  const { defs } = await builtinDefs(t);
  const revalidate = (id, mutate) => {
    const p = structuredClone(defs.presets[id]);
    mutate(p);
    return validatePreset(p, { file: 'fixture-preset.yaml', scope: 'workspace', builtin: true });
  };
  const expectErr = (id, mutate, pred, label) => {
    const r = revalidate(id, mutate);
    assert.equal(r.ok, false, `${label}: expected invalid`);
    assert.ok(r.diagnostics.some((d) => d.severity === 'error' && pred(d)), `${label}: ${JSON.stringify(r.diagnostics.map((d) => [d.code, d.field, d.message]))}`);
  };

  // format / modes restrictions
  expectErr('open-book', (p) => { p.defaults.deliverable.format = 'pptx'; }, (d) => d.code === 'DEF_SCHEMA' && d.field === 'defaults.deliverable.format', 'default format not in formats');
  expectErr('open-book', (p) => { p.formats = ['md']; }, (d) => d.code === 'DEF_SCHEMA' && d.field === 'defaults.deliverable.format', 'formats excludes default format');
  expectErr('open-book', (p) => { p.defaults.mode = 'expand'; }, (d) => d.code === 'DEF_SCHEMA' && d.field === 'defaults.mode', 'default mode not in modes');
  expectErr('digest-card', (p) => { p.modes = ['synthesize']; }, (d) => d.code === 'DEF_SCHEMA' && d.field === 'defaults.mode', 'digest default faithful not allowed');
  // structure
  expectErr('open-book', (p) => { p.defaults.deliverable.structure = []; }, (d) => d.code === 'DEF_SCHEMA' && /structure/.test(d.field), 'empty structure without slide-outline');
  expectErr('ppt2book', (p) => { p.defaults.deliverable.structure = ['X']; }, (d) => d.code === 'DEF_SCHEMA' && /structure/.test(d.field), 'slide-outline requires structure []');
  expectErr('ppt2book', (p) => { p.defaults.deliverable.structureSource = 'explicit'; }, (d) => d.code === 'DEF_SCHEMA' && /structure/.test(d.field), 'empty structure with explicit source');
  expectErr('open-book', (p) => { p.defaults.deliverable.structureSource = 'slide-outline'; }, (d) => d.code === 'DEF_SCHEMA' && /structure/.test(d.field), 'open-book cannot use slide-outline');
  // enum / range
  expectErr('open-book', (p) => { p.defaults.depth = 'huge'; }, (d) => d.code === 'DEF_SCHEMA' && d.field === 'defaults.depth', 'bad depth');
  expectErr('open-book', (p) => { p.defaults.deliverable.minChars = 0; }, (d) => d.code === 'DEF_SCHEMA' && d.field === 'defaults.deliverable.minChars', 'bad minChars');
  expectErr('open-book', (p) => { p.defaults.deliverable.minBytes = -1; }, (d) => d.code === 'DEF_SCHEMA' && d.field === 'defaults.deliverable.minBytes', 'bad minBytes');
  expectErr('open-book', (p) => { p.defaults.deliverable.citationPolicy = 'maybe'; }, (d) => d.code === 'DEF_SCHEMA' && d.field === 'defaults.deliverable.citationPolicy', 'bad citationPolicy');
  expectErr('open-book', (p) => { p.externalLinks = 'sometimes'; }, (d) => d.code === 'DEF_SCHEMA' && d.field === 'externalLinks', 'bad externalLinks');
  // parameters
  expectErr('open-book', (p) => { p.parameters.questionTypes.default = ['essay']; }, (d) => /parameters\.questionTypes\.default/.test(d.field ?? ''), 'questionTypes default outside values');
  expectErr('open-book', (p) => { p.parameters.questionTypes.type = 'enum'; }, (d) => /parameters\.questionTypes\./.test(d.field ?? ''), 'questionTypes must be list');
  expectErr('open-book', (p) => { p.parameters.toc.target = 'deliverable.unknown'; }, (d) => d.field === 'parameters.toc.target', 'bad target');
  expectErr('open-book', (p) => { p.parameters.workDir.pattern = '['; }, (d) => d.field === 'parameters.workDir.pattern', 'bad regex');
  expectErr('open-book', (p) => { p.parameters.depth.default = 'ultra'; }, (d) => /parameters\.depth\.default/.test(d.field ?? ''), 'param default not in enum');
  expectErr('open-book', (p) => { p.parameters.questionTypes.values = []; }, (d) => /parameters\.questionTypes\.values/.test(d.field ?? ''), 'empty enum values');
  // custom-template must not carry defaults for the four user-critical fields
  expectErr('custom-template', (p) => { p.defaults.mode = 'faithful'; }, (d) => d.code === 'DEF_SCHEMA' && d.field === 'defaults.mode', 'custom-template default mode');
  expectErr('custom-template', (p) => { p.defaults.operations = ['understand', 'organize']; }, (d) => d.code === 'DEF_SCHEMA' && d.field === 'defaults.operations', 'custom-template default ops');
  expectErr('custom-template', (p) => { p.defaults.deliverable.structure = ['A']; }, (d) => d.code === 'DEF_SCHEMA' && /structure/.test(d.field), 'custom-template default structure');
  expectErr('custom-template', (p) => { p.defaults.acceptance = ['A']; }, (d) => d.code === 'DEF_SCHEMA' && d.field === 'defaults.acceptance', 'custom-template default acceptance');
  // expand operator outside expand mode
  expectErr('research-report', (p) => { p.defaults.operations = ['understand', 'expand']; }, (d) => d.code === 'DEF_SCHEMA' && /expand 算子仅 mode=expand/.test(d.message), 'expand op in synthesize default');
  // custom-template: externalLinks / citationPolicy enums
  expectErr('custom-template', (p) => { p.parameters.citationPolicy.values = ['references']; }, (d) => d.code === 'DEF_SCHEMA', 'citationPolicy must allow none too');
  // directories safety in defaults
  expectErr('open-book', (p) => { p.defaults.directories = { work: '../escape' }; }, (d) => /directories\.work/.test(d.field ?? ''), 'directory traversal');
  expectErr('open-book', (p) => { p.defaults.directories = { work: '/abs' }; }, (d) => /directories\.work/.test(d.field ?? ''), 'absolute directory');
});

// ---------------------------------------------------------------- TEST-DEF-07

test('TEST-DEF-07 stage machine: invalid gate order, render/verify order, missing publish, reopen targets, artifacts', async (t) => {
  const reqGate = { id: 'confirm-requirement', kind: 'approval', gate: 'requirement', confirms: ['requirement'], policy: 'human', onReject: { action: 'stay' } };
  const planGate = (over = {}) => ({ id: 'confirm-plan', kind: 'approval', gate: 'plan', confirms: ['plan'], policy: 'human', onReject: { action: 'reopen', stage: 'work' }, ...over });
  const finalGate = (over = {}) => ({ id: 'final', kind: 'approval', gate: 'final', confirms: ['final'], policy: 'human', onReject: { action: 'reopen', stage: 'work' }, ...over });
  const intake = { id: 'intake', kind: 'builtin-intake' };
  const work = (over = {}) => ({ id: 'work', kind: 'work', artifacts: ['30_draft/draft.md'], checks: [{ type: 'min-chars', file: '30_draft/draft.md', min: 10 }], ...over });
  const render = { id: 'render', kind: 'render', artifacts: ['{{candidate}}'] };
  const verify = { id: 'verify', kind: 'verify', checks: [{ type: 'verification-complete' }] };
  const publish = { id: 'publish', kind: 'builtin-publish' };
  const verification = {
    tasks: [
      { id: 'critical-audit', title: '审计', role: 'verifier', covers: ['claims', 'coverage', 'traceability', 'citations', 'clean-deliverable', 'source-integrity'], instructions: '核验' },
      { id: 'rubric-review', title: '评审', role: 'reviewer', covers: ['rubric'], instructions: '评审' },
    ],
  };
  const seqError = (res, pred, label) => {
    assert.equal(res.ok, false, `${label}: expected invalid`);
    assert.ok(res.diagnostics.some((d) => d.code === 'DEF_INVALID_SEQUENCE' && d.severity === 'error' && pred(d)), `${label}: ${JSON.stringify(res.diagnostics.filter((d) => d.severity === 'error').map((d) => [d.code, d.field, d.message]))}`);
  };

  // first stage must be intake
  seqError(wf({ stages: [{ ...work(), id: 'not-intake' }, render, publish] }), (d) => d.field === 'stages[0].kind', 'first stage not intake');
  // requirement gate after work
  seqError(wf({ stages: [intake, work(), reqGate, render, publish] }), (d) => d.field === 'stages[2].gate' && /requirement 必须位于/.test(d.message), 'requirement gate after work');
  // plan gate before any work
  seqError(wf({ stages: [intake, planGate(), work({ produces: 'plan' }), render, publish] }), (d) => /gate: plan 之前必须存在/.test(d.message), 'plan gate before work');
  // plan gate before the plan-producing work (work without produces => warning only)
  const planWarn = wf({
    stages: [intake, work(), planGate({ onReject: { action: 'reopen', stage: 'work' } }), render, publish],
  });
  assert.equal(planWarn.ok, true, errorsOf(planWarn.diagnostics).map((d) => d.message).join('; '));
  assert.ok(planWarn.diagnostics.some((d) => d.code === 'DEF_PLAN_PRODUCER_MISSING' && d.severity === 'warning'), 'missing produces: plan is a warning');
  // render after verify
  seqError(wf({ stages: [intake, work(), verify, render, publish], verification }), (d) => /render 阶段必须在 verify 之前/.test(d.message), 'render after verify');
  // render before plan gate
  seqError(wf({ stages: [intake, work({ produces: 'plan' }), render, planGate(), verify, finalGate(), publish], verification }), (d) => /render 阶段必须在 gate: plan 之后/.test(d.message), 'render before plan gate');
  // missing publish in a built-in workflow
  seqError(validateWorkflow(customWorkflow({ stages: [intake, work(), render] }), wfCtx({ builtin: true })), (d) => /内置流程必须包含 builtin-publish/.test(d.message), 'builtin missing publish');
  // publish not last
  seqError(wf({ stages: [intake, work(), render, publish, work()] }), (d) => /builtin-publish 必须是最后阶段/.test(d.message), 'publish not last');
  // final gate followed by another stage
  seqError(wf({ stages: [intake, work(), render, verify, finalGate(), work({ id: 'after' }), publish], verification }), (d) => /gate: final 之后除 builtin-publish 外不允许任何阶段/.test(d.message), 'stage after final gate');
  // final gate must be last approval
  seqError(wf({ stages: [intake, work(), render, verify, finalGate(), { ...finalGate(), id: 'final2' }, publish], verification }), (d) => d.code === 'DEF_INVALID_SEQUENCE', 'two final gates');
  // final gate requires render + verify in order
  seqError(wf({ stages: [intake, work(), verify, render, finalGate(), publish], verification }), (d) => /render 阶段必须在 verify 之前|gate: final 之前必须按 render → verify/.test(d.message), 'final with wrong order');
  seqError(wf({ stages: [intake, work(), render, finalGate(), publish] }), (d) => /gate: final 之前必须恰有一个 verify/.test(d.message), 'final without verify');
  // onReject targets: later/self/unknown, final reopen >= render, requirement reopen, plan reopen not work
  seqError(wf({ stages: [intake, work({ produces: 'plan' }), planGate({ onReject: { action: 'reopen', stage: 'render' } }), render, publish] }), (d) => /必须是更早阶段|必须是产出计划的 work 阶段/.test(d.message), 'plan reopen to later stage');
  seqError(wf({ stages: [intake, work({ produces: 'plan' }), planGate({ onReject: { action: 'reopen', stage: 'confirm-plan' } }), render, publish] }), (d) => /必须是更早阶段/.test(d.message), 'plan reopen to self');
  seqError(wf({ stages: [intake, work({ produces: 'plan' }), planGate({ onReject: { action: 'reopen', stage: 'nope' } }), render, publish] }), (d) => /目标阶段不存在/.test(d.message), 'reopen unknown target');
  seqError(wf({ stages: [intake, work({ produces: 'plan' }), planGate({ onReject: { action: 'reopen', stage: 'render' } }), render, publish] }), (d) => /更早|产出计划/.test(d.message), 'reopen later');
  seqError(wf({ stages: [intake, work({ produces: 'plan' }), planGate({ onReject: { action: 'reopen', stage: 'intake' } }), render, publish] }), (d) => /必须是产出计划的 work 阶段/.test(d.message), 'plan reopen to non-work');
  seqError(wf({ stages: [intake, work(), render, verify, finalGate({ onReject: { action: 'reopen', stage: 'render' } }), publish], verification }), (d) => /reopen 目标必须早于 render/.test(d.message), 'final reopen to render');
  seqError(wf({ stages: [intake, { ...reqGate, onReject: { action: 'reopen', stage: 'work' } }, work(), render, publish] }), (d) => /gate: requirement 的 onReject 必须为/.test(d.message), 'requirement reopen');
  // built-in approval must be human; policy auto for builtin is rejected
  seqError(validateWorkflow(customWorkflow({ stages: [intake, work(), render, verify, finalGate({ policy: 'auto' }), publish], verification }), wfCtx({ builtin: true })), (d) => /内置流程审批必须为 policy: human/.test(d.message), 'builtin auto policy');
  // custom workflow policy auto with final + publish is valid (waived human approval)
  let r = wf({ stages: [intake, work(), render, verify, finalGate({ policy: 'auto', onReject: { action: 'stay' } }), publish], verification });
  assert.equal(r.ok, true, errorsOf(r.diagnostics).map((d) => d.message).join('; '));
  // custom workflow without any approval: render -> publish valid
  r = wf({ stages: [intake, work(), render, publish] });
  assert.equal(r.ok, true, errorsOf(r.diagnostics).map((d) => d.message).join('; '));
  // custom workflow merged confirmation (TEST-GATE-02 contract): one approval confirms requirement+plan, then render -> publish
  r = wf({ stages: [intake, work({ produces: 'plan' }), { id: 'merged', kind: 'approval', gate: 'custom', confirms: ['requirement', 'plan'], policy: 'human', onReject: { action: 'stay' } }, render, publish] });
  assert.equal(r.ok, true, errorsOf(r.diagnostics).map((d) => d.message).join('; '));
  // a flow with render/verify must end with builtin-publish (approval cannot be last)
  seqError(wf({ stages: [intake, work(), render, verify, finalGate()], verification }), (d) => /必须以 builtin-publish 为最后阶段/.test(d.message), 'approval last / missing publish');
  // custom flow with render and no publish is rejected as well
  seqError(wf({ stages: [intake, work(), render] }), (d) => /必须以 builtin-publish 为最后阶段/.test(d.message), 'custom render without publish');

  // artifacts: {{deliverable}} non-publish; {{candidate}} outside render; render without candidate; forbidden dirs; verify artifacts
  let res = wf({ stages: [intake, work({ artifacts: ['{{deliverable}}'] }), render, publish] });
  assert.ok(hasDiag(res.diagnostics, 'DEF_SCHEMA', { field: 'stages[1].artifacts[0]' }) && res.diagnostics.some((d) => /publish 阶段|publish/.test(d.message) && d.field === 'stages[1].artifacts[0]'), '{{deliverable}} in non-publish artifact');
  res = wf({ stages: [intake, work({ artifacts: ['{{candidate}}'] }), render, publish] });
  assert.ok(hasDiag(res.diagnostics, 'DEF_SCHEMA', { field: 'stages[1].artifacts[0]' }));
  res = wf({ stages: [intake, work(), { id: 'render', kind: 'render' }, publish] });
  assert.ok(hasDiag(res.diagnostics, 'DEF_SCHEMA', { field: 'stages[2].artifacts' }), 'render must declare {{candidate}}');
  for (const bad of ['.workflow/x.md', 'evidence/x.md', '00_intake/x.md', 'deliverables/x.md', '40_verify/x.md', 'board/x.md', 'extraction/index.jsonl', 'ledger/coverage.json', 'ledger/gaps.json', 'ledger/authority.json', '../escape.md', 'sub/../../escape.md', '/abs.md', 'C:/win.md']) {
    res = wf({ stages: [intake, work({ artifacts: [bad] }), render, publish] });
    assert.ok(hasDiag(res.diagnostics, 'DEF_SCHEMA', { field: 'stages[1].artifacts[0]' }), `artifact ${bad} must be rejected`);
  }
  res = wf({ stages: [intake, work({ artifacts: ['50_final/{{deliverableFile}}'] }), render, publish] });
  assert.equal(res.ok, true, errorsOf(res.diagnostics).map((d) => d.message).join('; '));
  // publish/intake/approval must not declare artifacts/checks/operators
  res = wf({ stages: [intake, work(), render, { id: 'publish', kind: 'builtin-publish', checks: [{ type: 'min-chars', file: 'x.md', min: 1 }] }] });
  assert.ok(res.diagnostics.some((d) => d.code === 'DEF_SCHEMA' && d.field === 'stages[3].checks'));
  res = wf({ stages: [{ ...intake, checks: [{ type: 'verification-complete' }] }, work(), render, publish] });
  assert.ok(res.diagnostics.some((d) => d.code === 'DEF_SCHEMA' && d.field === 'stages[0].checks'));
  res = wf({ stages: [intake, work(), render, { id: 'final', kind: 'approval', gate: 'final', confirms: ['final'], policy: 'human', artifacts: ['x.md'] }, publish], verification });
  assert.ok(res.diagnostics.some((d) => d.code === 'DEF_SCHEMA' && d.field === 'stages[3].artifacts'));
  // approval stage must declare gate
  res = wf({ stages: [intake, { id: 'a', kind: 'approval', confirms: ['requirement'] }, work(), render, publish] });
  assert.ok(hasDiag(res.diagnostics, 'DEF_SCHEMA', { field: 'stages[1].gate' }));
  // instructions: unknown template variable / expression rejected
  res = wf({ stages: [intake, work({ instructions: '你好 {{unknownVar}}' }), render, publish] });
  assert.ok(res.diagnostics.some((d) => d.code === 'DEF_SCHEMA' && d.field === 'stages[1].instructions' && /不允许的模板变量/.test(d.message)));
  res = wf({ stages: [intake, work({ instructions: '值 ${process.env.X}' }), render, publish] });
  assert.ok(res.diagnostics.some((d) => d.code === 'DEF_SCHEMA' && d.field === 'stages[1].instructions' && /表达式/.test(d.message)));

  // built-in 3 workflows + 7 presets pass validation (also covered by TEST-DEF-08)
  const env = makeEnv(t, 'mw-def07-');
  const defs = await loadDefinitions(env.ws, { homeDir: env.home });
  assert.equal(defs.ok, true);
  for (const id of ['general-refine', 'faithful-reconstruct', 'review-guide']) {
    assert.ok(defs.workflows[id], id);
    const rw = validateWorkflow(defs.workflows[id], { file: `bundle:${id}`, scope: 'bundle', builtin: true });
    assert.equal(rw.ok, true, `${id}: ${errorsOf(rw.diagnostics).map((d) => d.message).join('; ')}`);
  }
  for (const id of ['digest-card', 'research-report', 'expand-brief', 'custom-template', 'ppt2book', 'review-handbook', 'open-book']) {
    assert.ok(defs.presets[id], id);
    const rp = validatePreset(defs.presets[id], { file: `bundle:${id}`, scope: 'bundle', builtin: true });
    assert.equal(rp.ok, true, `${id}: ${errorsOf(rp.diagnostics).map((d) => d.message).join('; ')}`);
  }
});

test('TEST-DEF-01/05 rubric schema: strict fields, x-*, weights sum, thresholds range, dimensions cannot be deleted', async (t) => {
  const { defs } = await builtinDefs(t);
  const base = structuredClone(defs.rubricBases['base-v1']);
  assert.equal(base.dimensions.length, 7);
  assert.equal(base.scale.min, 1);
  assert.equal(base.scale.max, 5);
  const sum = base.dimensions.reduce((a, d) => a + d.weight, 0);
  assert.ok(Math.abs(sum - 1) < 1e-9, `base weights sum to 1 (${sum})`);
  assert.deepEqual(base.dimensions.map((d) => d.name), ['结构严整', '体系完整', '内容准确全面', '语言规范严谨', '深入浅出', '条分缕析', '便于查阅']);

  // derived rubric with x-* and overrides accepted
  const derived = structuredClone(defs.rubrics['rubric-digest-v1']);
  derived['x-rubric-ext'] = true;
  assert.equal(validateRubric(derived, { file: 'x.yaml', scope: 'memory' }).ok, true);

  const rv = (mutate) => {
    const r = structuredClone(defs.rubrics['rubric-digest-v1']);
    mutate(r);
    return validateRubric(r, { file: 'rubric.yaml', scope: 'workspace' });
  };
  // unknown field
  let res = rv((r) => { r.bogus = 1; });
  assert.ok(hasDiag(res.diagnostics, 'DEF_SCHEMA', { field: 'bogus' }));
  // weights sum != 1
  res = rv((r) => { r.overrides.weights.accuracy = 0.5; });
  assert.ok(res.diagnostics.some((d) => d.code === 'DEF_SCHEMA' && /权重之和必须为 1/.test(d.message)));
  // missing dimension (cannot delete)
  res = rv((r) => { delete r.overrides.weights.lookup; });
  assert.ok(res.diagnostics.some((d) => d.code === 'DEF_SCHEMA' && /缺少维度 lookup/.test(d.message)));
  // unknown dimension
  res = rv((r) => { r.overrides.weights.vibes = 0.0; });
  assert.ok(res.diagnostics.some((d) => d.code === 'DEF_SCHEMA' && /未知维度/.test(d.message)));
  // threshold out of range
  res = rv((r) => { r.overrides.thresholds.weightedAverage = 9; });
  assert.ok(res.diagnostics.some((d) => d.code === 'DEF_SCHEMA' && /超出范围/.test(d.message)));
  res = rv((r) => { r.overrides.thresholds.minDimension = 0; });
  assert.ok(res.diagnostics.some((d) => d.code === 'DEF_SCHEMA' && /超出范围/.test(d.message)));
  // unknown override key (only weights/thresholds/notes allowed)
  res = rv((r) => { r.overrides.dimensions = []; });
  assert.ok(res.diagnostics.some((d) => d.code === 'DEF_SCHEMA' && d.field === 'overrides.dimensions'));
  // extends + full form mixed
  res = rv((r) => { r.scale = { min: 1, max: 5 }; });
  assert.ok(res.diagnostics.some((d) => d.code === 'DEF_SCHEMA' && d.field === 'scale'));
  // full (non-extends) rubric is accepted with the rubric kind, and a wrong kind is rejected
  res = validateRubric({ ...base, kind: 'materials-workflow/rubric' }, { file: 'x.yaml' });
  assert.equal(res.ok, true, errorsOf(res.diagnostics).map((d) => d.message).join('; '));
  assert.equal(res.value.extends, undefined);
  assert.equal(res.value.dimensions.length, 7);
  res = validateRubric({ ...base, kind: 'materials-workflow/other' }, { file: 'x.yaml' });
  assert.ok(hasDiag(res.diagnostics, 'DEF_SCHEMA', { field: 'kind' }));
  // full rubric missing thresholds
  const full = structuredClone(base);
  delete full.thresholds;
  full.kind = 'materials-workflow/rubric';
  res = validateRubric(full, { file: 'x.yaml' });
  assert.ok(hasDiag(res.diagnostics, 'DEF_SCHEMA', { field: 'thresholds' }));
});
