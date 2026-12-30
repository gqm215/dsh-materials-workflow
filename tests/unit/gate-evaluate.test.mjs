// TEST-VERIFY-01/02: gate engine fail-closed, vacuous-scope rule, check
// ordering/ids, manifest-integrity and clean scan basics (spec §6.4, §7.2.1).
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { evaluateChecks } from '../../src/gates/evaluate.js';
import { defineCheck, unregisterCheck, getCheck } from '../../src/gates/define-check.js';
import { BUILTIN_CHECK_TYPES, isKnownCheckType } from '../../src/gates/catalog.js';
import {
  makeWorkspace,
  cleanupWorkspace,
  startFake,
  readJson,
  writePlan,
  fixedClock,
  fakeWorkflow,
  fakePreset,
  DRAFT_TEXT,
} from './helpers/runtime-fixtures.mjs';

const clock = fixedClock;

async function runEnv(prefix = 'mw-gate-') {
  const ws = await makeWorkspace(prefix);
  const runId = 'gate-run-0001';
  const start = await startFake(ws, { reqId: runId });
  assert.equal(start.ok, true, start.text);
  const runDir = path.join(ws, '_dsh', 'runs', runId);
  const state = await readJson(path.join(runDir, '.workflow', 'state.json'));
  const requirement = await readJson(path.join(runDir, '.workflow', 'requirement.json'));
  return { ws, runId, runDir, state, requirement, workflow: fakeWorkflow() };
}

async function writeRun(runDir, rel, content) {
  const abs = path.join(runDir, ...rel.split('/'));
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, content, 'utf8');
  return abs;
}

async function evalStage(env, { stageId = 'check', kind = 'work', artifacts = [], checks = [] } = {}) {
  const stageDef = { id: stageId, kind, artifacts, checks };
  const stage = { id: stageId, kind };
  return evaluateChecks({
    workspace: env.ws,
    runDir: env.runDir,
    state: env.state,
    stage,
    stageDef,
    requirement: env.requirement,
    workflow: env.workflow,
    preset: fakePreset(),
    clock,
  });
}

function byType(res, type) {
  return res.results.filter((r) => r.type === type);
}

test('TEST-VERIFY-02 min-chars is fail-closed: missing/invalid min, unknown requirementField, missing file', async () => {
  const env = await runEnv();
  try {
    await writeRun(env.runDir, '30_draft/short.md', 'abc');
    // valid config, below minimum
    let res = await evalStage(env, {
      artifacts: ['30_draft/short.md'],
      checks: [{ type: 'min-chars', file: '30_draft/short.md', min: 5 }],
    });
    assert.equal(res.ok, false);
    let c = byType(res, 'min-chars')[0];
    assert.equal(c.ok, false);
    assert.equal(c.failures[0].code, 'MIN_CHARS_NOT_MET');
    assert.equal(c.scope.chars, 3);
    assert.equal(c.scope.min, 5);
    assert.equal(c.provenance, 'engine-verified');

    // missing min (v0.1 bug: `Number.isInteger(min) ? count>=min : true` passed) => config error/fail
    res = await evalStage(env, { artifacts: ['30_draft/short.md'], checks: [{ type: 'min-chars', file: '30_draft/short.md' }] });
    assert.equal(res.ok, false);
    c = byType(res, 'min-chars')[0];
    assert.equal(c.ok, false);
    assert.equal(c.failures[0].code, 'CHECK_CONFIG_ERROR');

    // non-integer min
    res = await evalStage(env, { artifacts: ['30_draft/short.md'], checks: [{ type: 'min-chars', file: '30_draft/short.md', min: 2.5 }] });
    c = byType(res, 'min-chars')[0];
    assert.equal(c.ok, false);
    assert.equal(c.failures[0].code, 'CHECK_CONFIG_ERROR');

    // unknown requirementField
    res = await evalStage(env, { artifacts: ['30_draft/short.md'], checks: [{ type: 'min-chars', file: '30_draft/short.md', requirementField: 'deliverable.unknown' }] });
    c = byType(res, 'min-chars')[0];
    assert.equal(c.ok, false);
    assert.equal(c.failures[0].code, 'CHECK_CONFIG_ERROR');

    // requirementField resolves deliverable.minChars (20): short text fails, long text passes
    res = await evalStage(env, { artifacts: ['30_draft/short.md'], checks: [{ type: 'min-chars', file: '30_draft/short.md', requirementField: 'deliverable.minChars' }] });
    assert.equal(byType(res, 'min-chars')[0].ok, false);
    await writeRun(env.runDir, '30_draft/long.md', DRAFT_TEXT);
    res = await evalStage(env, { artifacts: ['30_draft/long.md'], checks: [{ type: 'min-chars', file: '30_draft/long.md', requirementField: 'deliverable.minChars' }] });
    assert.equal(byType(res, 'min-chars')[0].ok, true);

    // missing file is a failure (not a vacuous pass)
    res = await evalStage(env, { artifacts: ['30_draft/short.md'], checks: [{ type: 'min-chars', file: '30_draft/nope.md', min: 1 }] });
    c = byType(res, 'min-chars')[0];
    assert.equal(c.ok, false);
    assert.equal(c.failures[0].code, 'FILE_MISSING');
  } finally {
    await cleanupWorkspace(env.ws);
  }
});

test('TEST-VERIFY-02 required-sections / json-gate / forbidden-patterns / file-min-bytes: empty scope or config never passes', async () => {
  const env = await runEnv();
  try {
    await writeRun(env.runDir, '30_draft/draft.md', '# 标题\n\n## 结论\n\n正文。\n');
    await writeRun(env.runDir, '30_draft/data.json', JSON.stringify({ ok: true, items: [], label: 'x' }));
    await writeRun(env.runDir, '30_draft/clean.md', DRAFT_TEXT);
    await writeRun(env.runDir, '30_draft/dirty.md', '这里出现 claims.jsonl 与 materials_start 字样。\n');
    await writeRun(env.runDir, '30_draft/tiny.bin', 'abc');

    // required-sections: empty sections => failure
    let res = await evalStage(env, { artifacts: ['30_draft/draft.md'], checks: [{ type: 'required-sections', file: '30_draft/draft.md', sections: [] }] });
    let c = byType(res, 'required-sections')[0];
    assert.equal(c.ok, false);
    assert.equal(c.failures[0].code, 'SECTIONS_EMPTY');

    // missing heading vs present heading
    res = await evalStage(env, { artifacts: ['30_draft/draft.md'], checks: [{ type: 'required-sections', file: '30_draft/draft.md', sections: ['结论', '不存在'] }] });
    c = byType(res, 'required-sections')[0];
    assert.equal(c.ok, false);
    assert.deepEqual(c.scope.missing, ['不存在']);
    res = await evalStage(env, { artifacts: ['30_draft/draft.md'], checks: [{ type: 'required-sections', file: '30_draft/draft.md', requirementField: 'deliverable.structure' }] });
    c = byType(res, 'required-sections')[0];
    assert.equal(c.ok, true);
    assert.equal(c.scope.examined, 1);

    // json-gate: empty config => config error
    res = await evalStage(env, { artifacts: ['30_draft/data.json'], checks: [{ type: 'json-gate', file: '30_draft/data.json' }] });
    c = byType(res, 'json-gate')[0];
    assert.equal(c.ok, false);
    assert.equal(c.failures[0].code, 'CHECK_CONFIG_ERROR');
    // equals / nonEmpty / emptyArray
    res = await evalStage(env, {
      artifacts: ['30_draft/data.json'],
      checks: [{ type: 'json-gate', file: '30_draft/data.json', equals: { ok: true, label: 'x' }, nonEmpty: ['label'], emptyArray: ['items'] }],
    });
    c = byType(res, 'json-gate')[0];
    assert.equal(c.ok, true);
    assert.equal(c.scope.examined, 4);
    res = await evalStage(env, {
      artifacts: ['30_draft/data.json'],
      checks: [{ type: 'json-gate', file: '30_draft/data.json', equals: { ok: false }, nonEmpty: ['items'] }],
    });
    c = byType(res, 'json-gate')[0];
    assert.equal(c.ok, false);
    assert.ok(c.failures.some((f) => f.code === 'JSON_VALUE_MISMATCH'));
    assert.ok(c.failures.some((f) => f.code === 'JSON_EMPTY'));

    // forbidden-patterns: empty patterns => failure; hits => failure; clean => pass
    res = await evalStage(env, { artifacts: ['30_draft/clean.md'], checks: [{ type: 'forbidden-patterns', file: '30_draft/clean.md', patterns: [] }] });
    c = byType(res, 'forbidden-patterns')[0];
    assert.equal(c.ok, false);
    assert.equal(c.failures[0].code, 'PATTERNS_EMPTY');
    res = await evalStage(env, { artifacts: ['30_draft/dirty.md'], checks: [{ type: 'forbidden-patterns', file: '30_draft/dirty.md', patterns: ['claims.jsonl', 'MATERIALS_START', '不存在模式'] }] });
    c = byType(res, 'forbidden-patterns')[0];
    assert.equal(c.ok, false);
    assert.equal(c.scope.hits, 2);
    assert.equal(c.scope.examined, 3);
    res = await evalStage(env, { artifacts: ['30_draft/clean.md'], checks: [{ type: 'forbidden-patterns', file: '30_draft/clean.md' }] });
    c = byType(res, 'forbidden-patterns')[0];
    assert.equal(c.ok, true);

    // file-min-bytes
    res = await evalStage(env, { artifacts: ['30_draft/tiny.bin'], checks: [{ type: 'file-min-bytes', file: '30_draft/tiny.bin', min: 10 }] });
    c = byType(res, 'file-min-bytes')[0];
    assert.equal(c.ok, false);
    assert.equal(c.failures[0].code, 'MIN_BYTES_NOT_MET');
    res = await evalStage(env, { artifacts: ['30_draft/tiny.bin'], checks: [{ type: 'file-min-bytes', file: '30_draft/tiny.bin', min: 2 }] });
    c = byType(res, 'file-min-bytes')[0];
    assert.equal(c.ok, true);
    assert.equal(c.scope.bytes, 3);
  } finally {
    await cleanupWorkspace(env.ws);
  }
});

test('TEST-VERIFY-02 unknown/throwing checks fail closed; vacuous scope fails unless allowEmpty+emptyReason', async () => {
  const env = await runEnv();
  try {
    await writeRun(env.runDir, '30_draft/ok.md', DRAFT_TEXT);
    // unknown declared type
    let res = await evalStage(env, { artifacts: ['30_draft/ok.md'], checks: [{ type: 'no-such-check' }] });
    assert.equal(res.ok, false);
    let c = byType(res, 'no-such-check')[0];
    assert.equal(c.ok, false);
    assert.equal(c.failures[0].code, 'CHECK_NOT_IMPLEMENTED');
    assert.ok(c.scope && typeof c.scope === 'object');

    // command validator runner is NOT implemented yet: must fail closed, never pass
    res = await evalStage(env, { artifacts: ['30_draft/ok.md'], checks: [{ type: 'command', command: 'node', args: ['-e', 'process.exit(0)'] }] });
    c = byType(res, 'command')[0];
    assert.equal(c.ok, false);
    assert.equal(c.failures[0].code, 'CHECK_NOT_IMPLEMENTED');
    assert.equal(c.provenance, 'workflow-declared');

    // check that throws => CHECK_THREW (never swallowed)
    defineCheck('runtime-throw', async () => { throw new Error('boom'); });
    try {
      res = await evalStage(env, { artifacts: ['30_draft/ok.md'], checks: [{ type: 'runtime-throw' }] });
      c = byType(res, 'runtime-throw')[0];
      assert.equal(c.ok, false);
      assert.equal(c.failures[0].code, 'CHECK_THREW');
      assert.match(c.detail, /boom/);
    } finally {
      unregisterCheck('runtime-throw');
    }

    // vacuous scope: examined===0 without allowEmpty+emptyReason => VACUOUS_CHECK
    defineCheck('runtime-vacuous', async () => ({ ok: true, scope: { examined: 0 } }));
    defineCheck('runtime-vacuous-allowed', async () => ({ ok: true, scope: { examined: 0, emptyReason: 'explicitly nothing to check' } }));
    try {
      res = await evalStage(env, { artifacts: ['30_draft/ok.md'], checks: [{ type: 'runtime-vacuous' }] });
      c = byType(res, 'runtime-vacuous')[0];
      assert.equal(c.ok, false);
      assert.ok(c.failures.some((f) => f.code === 'VACUOUS_CHECK'));

      // allowEmpty without a reason still fails
      res = await evalStage(env, { artifacts: ['30_draft/ok.md'], checks: [{ type: 'runtime-vacuous', allowEmpty: true }] });
      c = byType(res, 'runtime-vacuous')[0];
      assert.equal(c.ok, false);
      assert.ok(c.failures.some((f) => f.code === 'VACUOUS_CHECK'));

      // allowEmpty + non-empty emptyReason passes
      res = await evalStage(env, { artifacts: ['30_draft/ok.md'], checks: [{ type: 'runtime-vacuous-allowed', allowEmpty: true }] });
      c = byType(res, 'runtime-vacuous-allowed')[0];
      assert.equal(c.ok, true);
      assert.equal(c.scope.emptyReason, 'explicitly nothing to check');
    } finally {
      unregisterCheck('runtime-vacuous');
      unregisterCheck('runtime-vacuous-allowed');
    }
  } finally {
    await cleanupWorkspace(env.ws);
  }
});

test('TEST-VERIFY-01 check ordering, checkId format, required-artifacts and structured scope/evidence', async () => {
  const env = await runEnv();
  try {
    await writeRun(env.runDir, '30_draft/ok.md', DRAFT_TEXT);
    // ordering: implicit manifest-integrity -> declared checks -> implicit required-artifacts
    let res = await evalStage(env, {
      stageId: 'draft',
      artifacts: ['30_draft/ok.md'],
      checks: [{ type: 'min-chars', file: '30_draft/ok.md', min: 5 }, { type: 'forbidden-patterns', file: '30_draft/ok.md' }],
    });
    assert.deepEqual(res.results.map((r) => r.type), ['manifest-integrity', 'min-chars', 'forbidden-patterns', 'required-artifacts']);
    assert.deepEqual(res.results.map((r) => r.checkId), ['VG-draft-01', 'VG-draft-02', 'VG-draft-03', 'VG-draft-04']);
    assert.equal(res.ok, true);
    for (const r of res.results) {
      assert.equal(r.schemaVersion, 2);
      assert.equal(r.kind, 'materials-workflow/check');
      assert.equal(r.stageId, 'draft');
      assert.ok(r.scope && typeof r.scope === 'object');
      assert.equal(typeof r.ok, 'boolean');
      assert.equal(r.provenance, 'engine-verified');
      assert.equal(typeof r.durationMs, 'number');
    }
    const artifactsCheck = byType(res, 'required-artifacts')[0];
    assert.equal(artifactsCheck.scope.declared, 1);
    assert.equal(artifactsCheck.scope.present, 1);

    // missing declared artifact => required-artifacts fails
    await writeRun(env.runDir, '30_draft/ok.md', DRAFT_TEXT);
    res = await evalStage(env, { stageId: 'draft', artifacts: ['30_draft/ok.md', '30_draft/missing.md'], checks: [{ type: 'min-chars', file: '30_draft/ok.md', min: 5 }] });
    assert.equal(res.ok, false);
    let c = byType(res, 'required-artifacts')[0];
    assert.equal(c.ok, false);
    assert.deepEqual(c.scope.missing, ['30_draft/missing.md']);
    assert.ok(c.failures.some((f) => f.code === 'ARTIFACT_MISSING'));

    // empty artifact (0 bytes) => required-artifacts fails
    await writeRun(env.runDir, '30_draft/empty.md', '');
    res = await evalStage(env, { stageId: 'draft', artifacts: ['30_draft/empty.md'], checks: [] });
    c = byType(res, 'required-artifacts')[0];
    assert.equal(c.ok, false);
    assert.deepEqual(c.scope.empty, ['30_draft/empty.md']);
    assert.ok(c.failures.some((f) => f.code === 'ARTIFACT_EMPTY'));

    // empty declarations on a work stage => config error (not a vacuous pass)
    res = await evalStage(env, { stageId: 'draft', artifacts: [], checks: [{ type: 'min-chars', file: '30_draft/ok.md', min: 5 }] });
    c = byType(res, 'required-artifacts')[0];
    assert.equal(c.ok, false);
    assert.equal(c.failures[0].code, 'CHECK_CONFIG_ERROR');
    assert.equal(res.ok, false);
  } finally {
    await cleanupWorkspace(env.ws);
  }
});

test('manifest-integrity (implicit) passes on frozen sources and fails on change/add/remove or edited manifest', async () => {
  const env = await runEnv();
  try {
    await writePlan(env.runDir);
    let res = await evalStage(env, { stageId: 'plan', artifacts: ['25_plan/plan.md'], checks: [{ type: 'min-chars', file: '25_plan/plan.md', min: 5 }] });
    let m = byType(res, 'manifest-integrity')[0];
    assert.equal(m.ok, true, JSON.stringify(m.failures));
    assert.equal(m.scope.sources, 1);
    assert.equal(m.scope.changed, 0);
    assert.equal(res.ok, true);

    // change source content
    const src = path.join(env.ws, 'sources', 'lecture-1.md');
    const { readFile } = await import('node:fs/promises');
    const original = await readFile(src, 'utf8');
    await writeFile(src, `${original}\n被篡改。\n`, 'utf8');
    res = await evalStage(env, { stageId: 'plan', artifacts: ['25_plan/plan.md'], checks: [{ type: 'min-chars', file: '25_plan/plan.md', min: 5 }] });
    m = byType(res, 'manifest-integrity')[0];
    assert.equal(m.ok, false);
    assert.equal(m.scope.changed, 1);
    assert.ok(m.failures.some((f) => f.code === 'MANIFEST_TAMPERED' && f.reason === 'changed'));
    assert.equal(res.ok, false);
    await writeFile(src, original, 'utf8');

    // add a source file
    await writeFile(path.join(env.ws, 'sources', 'new.md'), '新来源\n', 'utf8');
    res = await evalStage(env, { stageId: 'plan', artifacts: ['25_plan/plan.md'], checks: [] });
    m = byType(res, 'manifest-integrity')[0];
    assert.equal(m.ok, false);
    assert.equal(m.scope.added, 1);
    assert.ok(m.failures.some((f) => f.code === 'MANIFEST_TAMPERED' && f.reason === 'added'));
    await import('node:fs/promises').then((fs) => fs.rm(path.join(env.ws, 'sources', 'new.md'), { force: true }));

    // remove a source file
    const moved = path.join(env.ws, 'moved-away.md');
    await import('node:fs/promises').then((fs) => fs.rename(src, moved));
    res = await evalStage(env, { stageId: 'plan', artifacts: ['25_plan/plan.md'], checks: [] });
    m = byType(res, 'manifest-integrity')[0];
    assert.equal(m.ok, false);
    assert.equal(m.scope.removed, 1);
    assert.ok(m.failures.some((f) => f.code === 'MANIFEST_TAMPERED' && f.reason === 'removed'));
    await import('node:fs/promises').then((fs) => fs.rename(moved, src));

    // edit manifest.jsonl itself (trying to "wash" a change) => hash mismatch
    const manifestPath = path.join(env.runDir, '00_intake', 'manifest.jsonl');
    const manifestOriginal = await readFile(manifestPath, 'utf8');
    await writeFile(manifestPath, manifestOriginal.replace('lecture-1.md', 'lecture-1.md ') + '\n', 'utf8');
    res = await evalStage(env, { stageId: 'plan', artifacts: ['25_plan/plan.md'], checks: [] });
    m = byType(res, 'manifest-integrity')[0];
    assert.equal(m.ok, false);
    assert.ok(m.failures.some((f) => f.code === 'MANIFEST_TAMPERED' && f.reason === 'manifest-file-modified'));
    await writeFile(manifestPath, manifestOriginal, 'utf8');
    res = await evalStage(env, { stageId: 'plan', artifacts: ['25_plan/plan.md'], checks: [] });
    assert.equal(byType(res, 'manifest-integrity')[0].ok, true);
  } finally {
    await cleanupWorkspace(env.ws);
  }
});

test('catalog exposes the full §6.4.1 closed set and engine-enforced check types are registered', () => {
  const expected = [
    'min-chars', 'required-sections', 'file-min-bytes', 'json-gate', 'forbidden-patterns', 'internal-markers-valid',
    'claims-sources', 'triangulation', 'conflicts-adjudicated', 'authority-valid', 'coverage-complete', 'outline-valid',
    'image-placement', 'extraction-complete', 'extraction-integrity', 'render-record-valid', 'clean-deliverable',
    'citation-policy', 'html-single-file', 'final-map-valid', 'key-claim-locations', 'verification-complete',
    'tasks-complete', 'plan-board', 'traceability-valid', 'traceability-final', 'command', 'publish-integrity',
    'cleanup-check', 'manifest-integrity', 'required-artifacts',
  ];
  assert.deepEqual([...BUILTIN_CHECK_TYPES].sort(), [...expected].sort());
  for (const type of expected) {
    assert.equal(isKnownCheckType(type), true, type);
    assert.equal(typeof getCheck(type), 'function', `check ${type} must be registered`);
  }
});
