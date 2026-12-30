// TEST-DEF-02 (search priority, whole-definition override, built-in id/command
// reservation, no fallback), TEST-DEF-03 (fail-closed loading and diagnostics),
// TEST-DEF-04 (command collisions and workspace-wins-user).
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { loadDefinitions } from '../../src/definitions/registry.js';
import { validateDefinitions, resolveCommand } from '../../src/definitions/validate.js';
import {
  makeEnv,
  defsRoot,
  writeText,
  writeYaml,
  writePair,
  customWorkflow,
  customPreset,
  hasDiag,
  errorsOf,
  findDiag,
} from './def-helpers.mjs';

// ---------------------------------------------------------------- TEST-DEF-02

test('TEST-DEF-02 search/override: workspace > user > bundle, whole-definition replacement (no deep merge), shadowed recorded', async (t) => {
  const env = makeEnv(t, 'mw-def02-');
  const userRoot = defsRoot(env, 'user');
  const wsRoot = defsRoot(env, 'workspace');

  // user layer defines my-flow/my-preset (and a user-only pair)
  writePair(userRoot, {
    workflowOverrides: { title: '用户层流程', allowedModes: ['faithful'] },
    presetOverrides: {
      title: '用户层预设',
      'x-user-only': { keep: true },
      defaults: { deliverable: { structure: ['用户结构一', '用户结构二'] } },
    },
  });
  writePair(userRoot, { flowId: 'user-flow', presetId: 'user-preset', flowCmd: 'user-flow-cmd', presetCmd: 'user-preset-cmd' });

  // workspace layer replaces the same ids wholly
  writePair(wsRoot, {
    workflowOverrides: { title: '工作区层流程', allowedModes: ['faithful', 'synthesize'] },
    presetOverrides: {
      title: '工作区层预设',
      defaults: { deliverable: { structure: ['工作区结构'] } },
    },
  });

  const defs = await loadDefinitions(env.ws, { homeDir: env.home });
  assert.equal(defs.ok, true, errorsOf(defs.diagnostics).map((d) => d.message).join('; '));

  // workspace winner is used
  assert.equal(defs.workflows['my-flow'].title, '工作区层流程');
  assert.deepEqual(defs.workflows['my-flow'].allowedModes, ['faithful', 'synthesize']);
  assert.equal(defs.presets['my-preset'].title, '工作区层预设');
  assert.equal(defs.resolution.workflows['my-flow'].scope, 'workspace');
  assert.equal(defs.resolution.presets['my-preset'].scope, 'workspace');
  assert.ok(defs.resolution.workflows['my-flow'].file.includes('ws'), 'file path is in the temp workspace');

  // whole replacement: user keys (x-user-only, user structure) do not leak through
  assert.equal(defs.presets['my-preset']['x-user-only'], undefined, 'no deep merge from user layer');
  assert.deepEqual(defs.presets['my-preset'].defaults.deliverable.structure, ['工作区结构']);

  // shadowed lower-layer candidates recorded
  const shadowedFiles = defs.resolution.shadowed.map((s) => s.file);
  assert.ok(shadowedFiles.some((f) => f.includes('my-flow.yaml') && f.includes('home')), 'user my-flow shadowed');
  assert.ok(shadowedFiles.some((f) => f.includes('my-preset.yaml') && f.includes('home')), 'user my-preset shadowed');
  assert.ok(defs.resolution.shadowed.every((s) => s.shadowedBy && s.shadowedBy.scope === 'workspace'));

  // commands: workspace declarations win for the same command name (no collision across scopes)
  assert.equal(defs.commands['my-flow-cmd'].scope, 'workspace');
  assert.equal(defs.commands['my-preset-cmd'].scope, 'workspace');
  assert.equal(defs.commands['my-preset-cmd'].source, 'preset');
  assert.equal(defs.commands['my-preset-cmd'].preset, 'my-preset');
  // same-id definitions are shadowed at the definition layer (only the winner is
  // validated), so the user file's commands never enter the command table.
  assert.equal(defs.resolution.commandShadowed.some((c) => c.command === 'my-preset-cmd' || c.command === 'my-flow-cmd'), false);
  assert.equal(defs.diagnostics.some((d) => d.code === 'DEF_COMMAND_COLLISION'), false, 'cross-scope same command is override, not collision');

  // user-only definitions load from the user scope
  assert.ok(defs.workflows['user-flow']);
  assert.equal(defs.resolution.workflows['user-flow'].scope, 'user');
  assert.equal(defs.commands['user-flow-cmd'].scope, 'user');
  assert.equal(defs.commands['user-flow-cmd'].workflow, 'user-flow');
  assert.equal(defs.commands['user-flow-cmd'].preset, 'user-preset');
  const r = resolveCommand(defs, '/user-flow-cmd', env.ws);
  assert.equal(r.ok, true);
  assert.equal(r.preset, 'user-preset');
  assert.equal(r.workflow, 'user-flow');
});

test('TEST-DEF-02 same-scope duplicate id is DEF_DUPLICATE and the id is unavailable (no fallback)', async (t) => {
  const env = makeEnv(t, 'mw-def02-dup-');
  const userRoot = defsRoot(env, 'user');
  const wsRoot = defsRoot(env, 'workspace');
  writePair(userRoot);
  // two workspace files declare the same id under different filenames
  writeYaml(wsRoot, 'workflows/my-flow-a.yaml', customWorkflow({ title: 'A' }));
  writeYaml(wsRoot, 'workflows/my-flow-b.yaml', customWorkflow({ title: 'B' }));

  const defs = await loadDefinitions(env.ws, { homeDir: env.home });
  const dups = defs.diagnostics.filter((d) => d.code === 'DEF_DUPLICATE');
  assert.ok(dups.length >= 2, `both duplicate files flagged, got ${JSON.stringify(dups.map((d) => [d.file, d.field]))}`);
  assert.ok(dups.every((d) => d.file.includes('my-flow-') && d.field === 'id'));
  assert.equal(defs.workflows['my-flow'], undefined, 'duplicate id unavailable, does NOT fall back to user or bundle');
  assert.ok(defs.resolution.invalid.some((e) => e.kind === 'workflow' && e.id === 'my-flow' && e.reason === 'DEF_DUPLICATE'));
  // shadowed still records the user layer file (shadowed by the invalid workspace layer)
  assert.ok(defs.resolution.shadowed.some((s) => s.kind === 'workflow' && s.scope === 'user' && s.file.includes('my-flow.yaml')));
  // preset my-preset binds my-flow (workspace, invalid) => removed too
  assert.equal(defs.presets['my-preset'], undefined);
  assert.equal(defs.commands['my-flow-cmd'], undefined);
  // a user-only valid pair is unaffected
  writePair(userRoot, { flowId: 'other-flow', presetId: 'other-preset', flowCmd: 'other-flow-cmd', presetCmd: 'other-preset-cmd' });
  const defs2 = await loadDefinitions(env.ws, { homeDir: env.home });
  assert.ok(defs2.workflows['other-flow']);
});

test('TEST-DEF-02 built-in ids and commands are reserved: workspace/user declarations do not take effect and do not replace builtins', async (t) => {
  const env = makeEnv(t, 'mw-def02-reserved-');
  const userRoot = defsRoot(env, 'user');
  const wsRoot = defsRoot(env, 'workspace');
  writePair(wsRoot); // valid custom pair with my-flow/my-preset

  // workspace tries to override built-in workflow id + built-in preset id
  writeYaml(wsRoot, 'workflows/general-refine.yaml', customWorkflow({ id: 'general-refine', defaultPreset: 'my-preset' }));
  writeYaml(wsRoot, 'presets/digest-card.yaml', customPreset({ id: 'digest-card', workflow: 'my-flow' }));
  // user tries to override built-in preset id open-book
  writeYaml(userRoot, 'presets/open-book.yaml', customPreset({ id: 'open-book', workflow: 'my-flow' }));
  // workspace tries to override built-in rubric ids (named rubric + base-v1)
  writeYaml(wsRoot, 'rubrics/rubric-review-v1.yaml', { schemaVersion: 2, kind: 'materials-workflow/rubric', id: 'rubric-review-v1', version: '9.9.9', title: '伪造 rubric' });
  writeYaml(wsRoot, 'rubrics/base-v1.yaml', { schemaVersion: 2, kind: 'materials-workflow/rubric-base', id: 'base-v1', version: '9.9.9', title: '伪造 base' });
  // workspace custom preset declares reserved commands: built-in command, DSH built-in, /materials
  writePair(wsRoot, { presetOverrides: { commands: ['my-preset-cmd', 'digest-card', 'plan', 'materials'] } });

  const defs = await loadDefinitions(env.ws, { homeDir: env.home });

  // built-in id reservation diagnostics
  for (const [file, kind] of [['general-refine.yaml', 'workflow'], ['digest-card.yaml', 'preset'], ['open-book.yaml', 'preset'], ['rubric-review-v1.yaml', 'rubric'], ['base-v1.yaml', 'rubric-base']]) {
    assert.ok(hasDiag(defs.diagnostics, 'DEF_BUILTIN_ID_RESERVED', { field: 'id', fileIncludes: file }), `${kind} ${file} must be DEF_BUILTIN_ID_RESERVED`);
  }
  // built-in rubrics/base remain the bundle's
  assert.equal(defs.rubrics['rubric-review-v1'].title, '复习手册质量 rubric（review-handbook）');
  assert.equal(defs.resolution.rubrics['rubric-review-v1'].scope, 'bundle');
  assert.equal(defs.rubricBases['base-v1'].version, '1.0.0');
  assert.equal(defs.resolution.bases['base-v1'].scope, 'bundle');
  // built-in definitions still come from the bundle, unchanged (no fallback needed, no override)
  assert.equal(defs.workflows['general-refine'].title, '通用资料整理');
  assert.equal(defs.workflows['general-refine'].defaultPreset, 'custom-template');
  assert.equal(defs.resolution.workflows['general-refine'].scope, 'bundle');
  assert.equal(defs.presets['digest-card'].title, '严格摘要卡');
  assert.equal(defs.resolution.presets['digest-card'].scope, 'bundle');
  assert.equal(defs.presets['open-book'].title, '开卷资料');
  assert.equal(defs.resolution.presets['open-book'].scope, 'bundle');
  assert.ok(defs.resolution.invalid.some((e) => e.kind === 'workflow' && e.id === 'general-refine' && e.reason === 'DEF_BUILTIN_ID_RESERVED'));
  assert.ok(defs.resolution.invalid.some((e) => e.kind === 'preset' && e.id === 'open-book' && e.scope === 'user'));

  // built-in commands stay registered from the bundle; declarations from the higher layer are rejected
  for (const [cmd, expectedScope, expectedSource, expectedPreset] of [
    ['general-refine', 'bundle', 'workflow', 'custom-template'],
    ['digest-card', 'bundle', 'preset', 'digest-card'],
  ]) {
    assert.ok(defs.commands[cmd], `builtin command ${cmd} still registered`);
    assert.equal(defs.commands[cmd].scope, expectedScope);
    assert.equal(defs.commands[cmd].source, expectedSource);
    assert.equal(defs.commands[cmd].preset, expectedPreset);
  }
  // reserved-command diagnostics on the custom preset (fields commands[1..3])
  for (const field of ['commands[1]', 'commands[2]', 'commands[3]']) {
    assert.ok(hasDiag(defs.diagnostics, 'DEF_COMMAND_RESERVED', { field }), `reserved command at ${field}`);
  }
  assert.equal(defs.commands['plan'], undefined, 'DSH built-in command not registered');
  assert.equal(defs.commands['materials'], undefined, '/materials is never in the command table');
  // definitions themselves stay valid/usable: the reserved command does not invalidate them
  assert.ok(defs.workflows['my-flow']);
  assert.ok(defs.presets['my-preset']);
  assert.equal(defs.commands['my-preset-cmd'].source, 'preset');
  assert.equal(defs.commands['my-preset-cmd'].scope, 'workspace');
  assert.equal(resolveCommand(defs, 'my-preset').ok, true, 'invalid command declaration does not remove /materials <id> usability');
  assert.equal(resolveCommand(defs, 'my-preset-cmd').ok, true);
  assert.equal(resolveCommand(defs, 'plan').ok, false, 'DSH built-in is not resolvable through definitions');
});

test('TEST-DEF-02 invalid high layer does NOT fall back to a valid lower layer', async (t) => {
  const env = makeEnv(t, 'mw-def02-nofallback-');
  const userRoot = defsRoot(env, 'user');
  const wsRoot = defsRoot(env, 'workspace');
  // valid user layer
  writePair(userRoot);
  // valid user-only pair (must still load)
  writePair(userRoot, { flowId: 'keep-flow', presetId: 'keep-preset', flowCmd: 'keep-flow-cmd', presetCmd: 'keep-preset-cmd' });
  // workspace overrides my-flow with an invalid definition (artifact uses {{deliverable}})
  writePair(wsRoot, {
    workflowOverrides: {
      title: '坏的工作区流程',
      stages: [
        { id: 'intake', kind: 'builtin-intake' },
        { id: 'work', kind: 'work', artifacts: ['{{deliverable}}'] },
        { id: 'render', kind: 'render', artifacts: ['{{candidate}}'] },
        { id: 'publish', kind: 'builtin-publish' },
      ],
    },
  });

  const defs = await loadDefinitions(env.ws, { homeDir: env.home });
  assert.equal(defs.workflows['my-flow'], undefined, 'invalid workspace definition must not fall back to user definition');
  assert.equal(defs.presets['my-preset'], undefined, 'preset whose workflow became invalid is pruned too');
  assert.equal(defs.commands['my-flow-cmd'], undefined);
  assert.equal(defs.commands['my-preset-cmd'], undefined);
  assert.ok(defs.diagnostics.some((d) => d.code === 'DEF_SCHEMA' && d.file.includes('my-flow.yaml') && /publish/.test(d.message)));
  assert.ok(defs.resolution.shadowed.some((s) => s.kind === 'workflow' && s.id === 'my-flow' && s.scope === 'user'));
  assert.ok(defs.resolution.invalid.some((e) => e.kind === 'workflow' && e.id === 'my-flow' && e.scope === 'workspace'));
  // unrelated valid definition still loads
  assert.ok(defs.workflows['keep-flow']);
  assert.ok(defs.presets['keep-preset']);
  assert.ok(defs.commands['keep-flow-cmd']);
  // bundle still fully available
  assert.ok(defs.workflows['general-refine']);
  assert.ok(defs.presets['open-book']);
});

// ---------------------------------------------------------------- TEST-DEF-03

test('TEST-DEF-03 fail-closed loading: broken definitions each produce file/field diagnostics, other definitions stay usable', async (t) => {
  const env = makeEnv(t, 'mw-def03-');
  const wsRoot = defsRoot(env, 'workspace');
  writePair(wsRoot); // valid pair (commands my-flow-cmd / my-preset-cmd)

  writeText(wsRoot, 'workflows/bad-yaml.yaml', 'schemaVersion: 2\nkind: materials-workflow/workflow\nid: [unclosed\n');
  const noStages = customWorkflow({ id: 'no-stages', defaultPreset: 'my-preset' });
  delete noStages.stages;
  writeYaml(wsRoot, 'workflows/no-stages.yaml', noStages);
  writeYaml(wsRoot, 'workflows/not-intake.yaml', customWorkflow({
    id: 'not-intake',
    stages: [
      { id: 'first', kind: 'work', artifacts: ['30_draft/draft.md'] },
      { id: 'render', kind: 'render', artifacts: ['{{candidate}}'] },
      { id: 'publish', kind: 'builtin-publish' },
    ],
  }));
  writeYaml(wsRoot, 'workflows/no-publish.yaml', customWorkflow({
    id: 'no-publish',
    stages: [
      { id: 'intake', kind: 'builtin-intake' },
      { id: 'work', kind: 'work', artifacts: ['30_draft/draft.md'] },
      { id: 'render', kind: 'render', artifacts: ['{{candidate}}'] },
    ],
  }));
  writeYaml(wsRoot, 'workflows/approval-last.yaml', customWorkflow({
    id: 'approval-last',
    stages: [
      { id: 'intake', kind: 'builtin-intake' },
      { id: 'work', kind: 'work', artifacts: ['30_draft/draft.md'] },
      { id: 'render', kind: 'render', artifacts: ['{{candidate}}'] },
      { id: 'verify', kind: 'verify' },
      { id: 'final', kind: 'approval', gate: 'final', confirms: ['final'], policy: 'human', onReject: { action: 'stay' } },
    ],
    verification: {
      tasks: [
        { id: 'critical-audit', title: '审计', role: 'verifier', covers: ['claims', 'coverage', 'traceability', 'citations', 'clean-deliverable', 'source-integrity'], instructions: '核验' },
        { id: 'rubric-review', title: '评审', role: 'reviewer', covers: ['rubric'], instructions: '评审' },
      ],
    },
  }));
  writeYaml(wsRoot, 'workflows/deliverable-placeholder.yaml', customWorkflow({
    id: 'deliverable-placeholder',
    stages: [
      { id: 'intake', kind: 'builtin-intake' },
      { id: 'work', kind: 'work', artifacts: ['{{deliverable}}'] },
      { id: 'render', kind: 'render', artifacts: ['{{candidate}}'] },
      { id: 'publish', kind: 'builtin-publish' },
    ],
  }));
  writeYaml(wsRoot, 'workflows/unknown-check.yaml', customWorkflow({
    id: 'unknown-check',
    stages: [
      { id: 'intake', kind: 'builtin-intake' },
      { id: 'work', kind: 'work', artifacts: ['30_draft/draft.md'], checks: [{ type: 'not-a-check' }] },
      { id: 'render', kind: 'render', artifacts: ['{{candidate}}'] },
      { id: 'publish', kind: 'builtin-publish' },
    ],
  }));
  writeYaml(wsRoot, 'workflows/unknown-op.yaml', customWorkflow({
    id: 'unknown-op',
    operators: { available: ['understand', 'not-an-operator'], order: ['understand'], stagePlan: undefined },
  }));
  writeYaml(wsRoot, 'workflows/unknown-unit.yaml', customWorkflow({
    id: 'unknown-unit',
    units: [{ type: 'file', idPrefix: 'SRC', key: 'file', enumerator: 'not-an-enumerator', required: true }],
  }));
  // unknown rubric: workflow + preset pair referencing rubric-nope
  writeYaml(wsRoot, 'workflows/unknown-rubric.yaml', customWorkflow({ id: 'unknown-rubric', defaultPreset: 'unknown-rubric-preset', rubric: 'rubric-nope' }));
  writeYaml(wsRoot, 'presets/unknown-rubric-preset.yaml', customPreset({
    id: 'unknown-rubric-preset',
    workflow: 'unknown-rubric',
    commands: ['unknown-rubric-preset-cmd'],
    rubric: 'rubric-nope',
  }));
  // preset binds a non-existent workflow
  writeYaml(wsRoot, 'presets/orphan-preset.yaml', customPreset({ id: 'orphan-preset', workflow: 'no-such-workflow', commands: ['orphan-preset-cmd'] }));
  // bad stage order: render after verify (and approval final before verify etc.)
  writeYaml(wsRoot, 'workflows/render-after-verify.yaml', customWorkflow({
    id: 'render-after-verify',
    stages: [
      { id: 'intake', kind: 'builtin-intake' },
      { id: 'work', kind: 'work', artifacts: ['30_draft/draft.md'] },
      { id: 'verify', kind: 'verify' },
      { id: 'render', kind: 'render', artifacts: ['{{candidate}}'] },
      { id: 'publish', kind: 'builtin-publish' },
    ],
    verification: {
      tasks: [
        { id: 'critical-audit', title: '审计', role: 'verifier', covers: ['claims', 'coverage', 'traceability', 'citations', 'clean-deliverable', 'source-integrity'], instructions: '核验' },
        { id: 'rubric-review', title: '评审', role: 'reviewer', covers: ['rubric'], instructions: '评审' },
      ],
    },
  }));

  const defs = await loadDefinitions(env.ws, { homeDir: env.home });
  assert.equal(defs.ok, false);
  const D = defs.diagnostics;
  const expect = (label, pred) => {
    const d = D.find(pred);
    assert.ok(d, `${label}: no matching diagnostic; got ${JSON.stringify(D.filter((x) => x.severity === 'error').map((x) => [x.code, x.file?.split(/[\\/]/).pop(), x.field, x.message?.slice(0, 80)]))}`);
    assert.ok(d.file, `${label}: diagnostic has file`);
    return d;
  };
  expect('bad YAML parse', (d) => d.code === 'DEF_PARSE' && d.file.includes('bad-yaml.yaml'));
  expect('missing stages', (d) => d.code === 'DEF_SCHEMA' && d.field === 'stages' && d.file.includes('no-stages.yaml'));
  expect('first stage not intake', (d) => d.code === 'DEF_INVALID_SEQUENCE' && d.field === 'stages[0].kind' && d.file.includes('not-intake.yaml'));
  expect('missing publish', (d) => d.code === 'DEF_INVALID_SEQUENCE' && /builtin-publish/.test(d.message) && d.file.includes('no-publish.yaml'));
  expect('approval last', (d) => d.code === 'DEF_INVALID_SEQUENCE' && /builtin-publish/.test(d.message) && d.file.includes('approval-last.yaml'));
  expect('{{deliverable}} outside publish', (d) => d.code === 'DEF_SCHEMA' && d.field === 'stages[1].artifacts[0]' && /publish/.test(d.message) && d.file.includes('deliverable-placeholder.yaml'));
  expect('unknown check', (d) => d.code === 'DEF_UNKNOWN_CHECK' && d.field === 'stages[1].checks[0].type' && d.file.includes('unknown-check.yaml'));
  expect('unknown operator', (d) => d.code === 'DEF_UNKNOWN_OPERATOR' && d.file.includes('unknown-op.yaml'));
  expect('unknown unit enumerator', (d) => d.code === 'DEF_UNKNOWN_UNIT' && d.file.includes('unknown-unit.yaml'));
  expect('render after verify', (d) => d.code === 'DEF_INVALID_SEQUENCE' && /render 阶段必须在 verify 之前/.test(d.message) && d.file.includes('render-after-verify.yaml'));
  // unknown rubric references (workflow + preset)
  expect('workflow unknown rubric', (d) => d.code === 'DEF_UNKNOWN_RUBRIC' && d.field === 'rubric' && d.file.includes('unknown-rubric.yaml'));
  expect('preset unknown rubric', (d) => d.code === 'DEF_UNKNOWN_RUBRIC' && d.field === 'rubric' && d.file.includes('unknown-rubric-preset.yaml'));
  // preset binding a missing workflow
  expect('orphan preset', (d) => d.code === 'DEF_SCHEMA' && d.field === 'workflow' && /no-such-workflow/.test(d.message) && d.file.includes('orphan-preset.yaml'));

  // invalid definitions are not loaded / have no commands
  for (const id of ['no-stages', 'not-intake', 'no-publish', 'approval-last', 'deliverable-placeholder', 'unknown-check', 'unknown-op', 'unknown-unit', 'unknown-rubric', 'render-after-verify']) {
    assert.equal(defs.workflows[id], undefined, `${id} must not be loaded`);
  }
  assert.equal(defs.presets['orphan-preset'], undefined);
  assert.equal(defs.presets['unknown-rubric-preset'], undefined);
  assert.equal(defs.commands['orphan-preset-cmd'], undefined);
  assert.equal(defs.commands['unknown-rubric-preset-cmd'], undefined);
  assert.ok(defs.resolution.invalid.length >= 10);

  // valid definitions survive; bundle survives; command table only from valid definitions
  assert.ok(defs.workflows['my-flow']);
  assert.ok(defs.presets['my-preset']);
  assert.equal(defs.commands['my-flow-cmd'].workflow, 'my-flow');
  assert.equal(defs.commands['my-preset-cmd'].preset, 'my-preset');
  assert.ok(defs.workflows['general-refine']);
  assert.ok(defs.workflows['faithful-reconstruct']);
  assert.ok(defs.workflows['review-guide']);
  assert.equal(Object.keys(defs.presets).length, 8, '7 bundle presets + my-preset');

  // diagnostics are listable (the data behind `/materials --help` / definitions validate) and validateDefinitions returns them
  assert.ok(defs.diagnostics.every((d) => typeof d.code === 'string' && typeof d.message === 'string' && d.message.length > 0 && d.file));
  const v = validateDefinitions(defs);
  assert.equal(v.length, defs.diagnostics.length);
  assert.deepEqual(v.map((d) => d.code), defs.diagnostics.map((d) => d.code));
});

// ---------------------------------------------------------------- TEST-DEF-04

test('TEST-DEF-04 command collisions: same-scope duplicate command not registered + DEF_COMMAND_COLLISION; definitions stay usable via /materials <id>', async (t) => {
  const env = makeEnv(t, 'mw-def04-');
  const wsRoot = defsRoot(env, 'workspace');
  // two presets in the same scope declare the same command (different definitions)
  writePair(wsRoot, { flowId: 'flow-a', presetId: 'preset-a', flowCmd: null, presetCmd: null, presetOverrides: { commands: ['shared-cmd'] } });
  writePair(wsRoot, { flowId: 'flow-b', presetId: 'preset-b', flowCmd: null, presetCmd: null, presetOverrides: { commands: ['shared-cmd'] } });
  // a workflow and its preset in the same scope declare the same command
  writePair(wsRoot, { flowId: 'flow-c', presetId: 'preset-c', flowCmd: 'dup-wp', presetCmd: 'dup-wp' });

  const defs = await loadDefinitions(env.ws, { homeDir: env.home });
  const collisions = defs.diagnostics.filter((d) => d.code === 'DEF_COMMAND_COLLISION');
  const shared = collisions.filter((d) => /shared-cmd/.test(d.message));
  assert.equal(shared.length, 2, `both colliding definitions flagged, got ${JSON.stringify(shared.map((d) => [d.file, d.field]))}`);
  assert.ok(shared.every((d) => d.field === 'commands[0]'));
  assert.ok(shared.some((d) => d.file.includes('preset-a.yaml')));
  assert.ok(shared.some((d) => d.file.includes('preset-b.yaml')));
  assert.equal(defs.commands['shared-cmd'], undefined, 'colliding command is not registered');
  const dupWp = collisions.filter((d) => /dup-wp/.test(d.message));
  assert.equal(dupWp.length, 2);
  assert.ok(dupWp.some((d) => d.file.includes('flow-c.yaml')) && dupWp.some((d) => d.file.includes('preset-c.yaml')));
  assert.equal(defs.commands['dup-wp'], undefined);

  // definitions themselves remain loaded and usable via /materials <id>
  for (const id of ['flow-a', 'flow-b', 'flow-c']) assert.ok(defs.workflows[id], `workflow ${id} still loaded`);
  for (const id of ['preset-a', 'preset-b', 'preset-c']) assert.ok(defs.presets[id], `preset ${id} still loaded`);
  for (const ref of ['preset-a', 'preset-b', 'flow-a', 'flow-b']) {
    const r = resolveCommand(defs, ref, env.ws);
    assert.equal(r.ok, true, `/materials ${ref} remains usable`);
    assert.equal(r.command, 'materials');
    assert.equal(r.resolvedVia.startsWith('materials-'), true);
  }
  // bundle commands are unaffected by the collision
  assert.equal(defs.commands['digest-card'].preset, 'digest-card');
  assert.equal(defs.commands['general-refine'].workflow, 'general-refine');
});

test('TEST-DEF-04 command resolution: workspace beats user for same non-builtin command; built-in stays; unknown => UNKNOWN_PRESET', async (t) => {
  const env = makeEnv(t, 'mw-def04-prio-');
  const userRoot = defsRoot(env, 'user');
  const wsRoot = defsRoot(env, 'workspace');
  // user scope declares a command
  writePair(userRoot, { flowId: 'user-flow', presetId: 'user-preset', flowCmd: null, presetCmd: null, presetOverrides: { commands: ['ws-wins', 'user-only'] } });
  // workspace scope declares the same command on a different definition
  writePair(wsRoot, { flowId: 'ws-flow', presetId: 'ws-preset', flowCmd: null, presetCmd: null, presetOverrides: { commands: ['ws-wins'] } });

  const defs = await loadDefinitions(env.ws, { homeDir: env.home });
  assert.equal(defs.ok, true, errorsOf(defs.diagnostics).map((d) => d.message).join('; '));
  assert.equal(defs.commands['ws-wins'].scope, 'workspace');
  assert.equal(defs.commands['ws-wins'].preset, 'ws-preset');
  assert.equal(defs.commands['ws-wins'].workflow, 'ws-flow');
  assert.equal(defs.commands['user-only'].scope, 'user');
  assert.equal(defs.diagnostics.some((d) => d.code === 'DEF_COMMAND_COLLISION'), false);
  assert.ok(defs.resolution.commandShadowed.some((c) => c.command === 'ws-wins' && c.scope === 'user' && c.shadowedBy.preset === 'ws-preset'));
  const r = resolveCommand(defs, 'ws-wins', env.ws);
  assert.equal(r.ok, true);
  assert.equal(r.preset, 'ws-preset');
  assert.equal(r.presetDef.id, 'ws-preset');

  // built-in command table per §5.1 (entry = [source, bound workflow, preset])
  const expected = {
    'general-refine': ['workflow', 'general-refine', 'custom-template'],
    'faithful-reconstruct': ['workflow', 'faithful-reconstruct', 'ppt2book'],
    'review-guide': ['workflow', 'review-guide', 'review-handbook'],
    'digest-card': ['preset', 'general-refine', 'digest-card'],
    'research-report': ['preset', 'general-refine', 'research-report'],
    'expand-brief': ['preset', 'general-refine', 'expand-brief'],
    ppt2book: ['preset', 'faithful-reconstruct', 'ppt2book'],
    'review-handbook': ['preset', 'review-guide', 'review-handbook'],
    'open-book': ['preset', 'review-guide', 'open-book'],
  };
  for (const [cmd, [source, workflow, preset]] of Object.entries(expected)) {
    const c = defs.commands[cmd];
    assert.ok(c, `builtin command ${cmd}`);
    assert.equal(c.source, source, cmd);
    assert.equal(c.workflow, workflow, cmd);
    assert.equal(c.preset, preset, cmd);
    const resolved = resolveCommand(defs, `/${cmd}`, env.ws);
    assert.equal(resolved.ok, true, cmd);
    assert.equal(resolved.workflow, workflow, cmd);
    assert.equal(resolved.preset, preset, cmd);
    assert.equal(resolved.workflowDef.id, workflow);
    assert.equal(resolved.presetDef.id, preset);
  }
  // /materials fallback: preset id or workflow id (for ids that are not themselves registered commands)
  let m = resolveCommand(defs, 'materials', env.ws);
  assert.equal(m.ok, true);
  assert.equal(m.fallback, true);
  m = resolveCommand(defs, 'custom-template', env.ws);
  assert.equal(m.ok, true);
  assert.equal(m.resolvedVia, 'materials-preset');
  assert.equal(m.preset, 'custom-template');
  assert.equal(m.workflow, 'general-refine');
  m = resolveCommand(defs, 'open-book', env.ws);
  assert.equal(m.ok, true);
  assert.equal(m.resolvedVia, 'command', 'open-book is both a preset id and a registered command; command table wins');
  assert.equal(m.preset, 'open-book');
  m = resolveCommand(defs, 'general-refine', env.ws);
  assert.equal(m.ok, true);
  assert.equal(m.resolvedVia, 'command', 'general-refine is also a registered command');
  m = resolveCommand(defs, 'does-not-exist', env.ws);
  assert.equal(m.ok, false);
  assert.equal(m.code, 'UNKNOWN_PRESET');
  for (const unknown of ['', '   ', '/']) {
    const e = resolveCommand(defs, unknown, env.ws);
    assert.equal(e.ok, false);
    assert.equal(e.code, 'PRESET_REQUIRED');
  }
});
