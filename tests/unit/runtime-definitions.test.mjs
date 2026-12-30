// Integration with real definitions (PR-02) and the intake-core requirement
// schema: startRun uses loadDefinitions, materializes a requirement that passes
// validateRequirement (field-path provenance incl. rules), snapshots the real
// workflow/preset/rubric, and built-in workflow gates fail closed until their
// artifacts/extraction exist.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { loadDefinitions } from '../../src/definitions/registry.js';
import { validateRequirement } from '../../src/schema/requirement.js';
import { startRun, getRunStatus, approveStage, submitStage } from '../../src/api.js';
import { validateState } from '../../src/schema/state.js';
import { isKnownCheckType, BUILTIN_CHECK_TYPES } from '../../src/gates/catalog.js';
import { hashFile } from '../../src/fsx.js';
import { makeWorkspace, cleanupWorkspace, makeAskHuman, readJson, OWNER } from './helpers/runtime-fixtures.mjs';

const runDirOf = (ws, runId) => path.join(ws, '_dsh', 'runs', runId);

test('real definitions: all built-in workflow check types are in the gate catalog; digest-card start materializes a schema-valid requirement and snapshots', async () => {
  const ws = await makeWorkspace('mw-realdefs-');
  try {
    const defs = await loadDefinitions(ws, {});
    assert.equal(defs.ok, true, JSON.stringify(defs.diagnostics?.slice(0, 5)));
    // Every check type referenced by built-in workflows is a known catalog type.
    for (const wf of Object.values(defs.workflows)) {
      for (const stage of wf.stages) {
        for (const check of stage.checks ?? []) {
          assert.equal(isKnownCheckType(check.type), true, `${wf.id}/${stage.id}: unknown check type ${check.type}`);
        }
      }
    }
    assert.equal(BUILTIN_CHECK_TYPES.length, 31);

    // start with the real digest-card preset; preset provides mode/operations/structure/acceptance
    const res = await startRun(
      ws,
      { presetId: 'digest-card', requirement: { title: '真实定义运行', sources: { dirs: ['sources'] } } },
      { sessionId: OWNER, agentKind: 'main', source: 'tool' },
      {},
    );
    assert.equal(res.ok, true, res.text);
    const runId = res.runId;
    assert.match(runId, /^digest-card-\d{8}-[0-9a-f]{4}$/);
    const runDir = runDirOf(ws, runId);
    const req = await readJson(path.join(ws, 'requirements', `${runId}.json`));
    // (1) requirement passes intake-core's strict schema (field-path provenance, rules provenance, no aggregate keys)
    const check = validateRequirement(req);
    assert.equal(check.ok ?? check.valid, true, JSON.stringify(check.diagnostics ?? check.errors ?? check).slice(0, 1200));
    assert.equal(req.workflow, 'general-refine');
    assert.equal(req.preset, 'digest-card');
    assert.equal(req.mode, 'faithful');
    assert.deepEqual(req.deliverable.structure, ['核心结论', '关键要点', '依据与来源', '适用边界与待确认']);
    assert.equal(req.deliverable.file, 'deliverable.md');
    for (const key of ['deliverable', 'sources', 'directories']) assert.equal(key in req.provenance, false, `aggregate provenance key ${key} must not be emitted`);
    assert.ok(req.provenance['sources.dirs']);
    assert.ok(req.provenance['deliverable.format']);
    assert.ok(req.provenance['directories.work']);
    assert.ok(req.provenance.rules, 'rules must carry provenance');
    assert.ok(req.provenance['template.name']);
    assert.ok(req.provenance['mode'].source === 'preset', 'mode default comes from preset');

    // (2) snapshots reflect the real definitions
    assert.deepEqual(await readJson(path.join(runDir, '.workflow', 'definition.json')), defs.workflows['general-refine']);
    assert.deepEqual(await readJson(path.join(runDir, '.workflow', 'preset.json')), defs.presets['digest-card']);
    const rubricSnap = await readJson(path.join(runDir, '.workflow', 'rubric.json'));
    assert.equal(rubricSnap.id, 'rubric-digest-v1');
    assert.deepEqual(rubricSnap, defs.effectiveRubrics['rubric-digest-v1']);
    // (3) state is schema-valid and snapshots/hashes line up
    const state = await readJson(path.join(runDir, '.workflow', 'state.json'));
    const stateCheck = validateState(state, { mode: 'write' });
    assert.equal(stateCheck.ok, true, JSON.stringify(stateCheck.errors).slice(0, 1200));
    assert.equal(state.workflow.id, 'general-refine');
    assert.equal(state.preset.id, 'digest-card');
    assert.equal(state.hashes.requirement, await hashFile(path.join(ws, 'requirements', `${runId}.json`)));
    assert.equal(state.hashes.definition, await hashFile(path.join(runDir, '.workflow', 'definition.json')));
    assert.equal(state.hashes.preset, await hashFile(path.join(runDir, '.workflow', 'preset.json')));
    assert.equal(state.hashes.rubric, await hashFile(path.join(runDir, '.workflow', 'rubric.json')));
    assert.equal(state.hashes.manifest, await hashFile(path.join(runDir, '00_intake', 'manifest.jsonl')));
    // requirement snapshot and requirements/<id>.json are byte-identical
    assert.deepEqual(await readFile(path.join(runDir, '.workflow', 'requirement.json')), await readFile(path.join(ws, 'requirements', `${runId}.json`)));
    // at the requirement gate; 3 human gates planned by the real workflow
    const st = await getRunStatus(ws, { run: runId });
    assert.equal(st.currentStage.id, 'confirm-requirement');
    assert.equal(st.derivedState, 'awaiting-requirement');
    const gates = st.stages.filter((s) => s.kind === 'approval').map((s) => s.id);
    assert.deepEqual(gates, ['confirm-requirement', 'confirm-plan', 'approval']);
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('real definitions: start auto-extracts built-in sources; requirement approve advances into extract; missing brief fails closed, then extract passes with extraction-complete/integrity really true', async () => {
  const ws = await makeWorkspace('mw-realdefs2-');
  try {
    const start = await startRun(
      ws,
      { presetId: 'digest-card', requirement: { title: '真实定义推进', sources: { dirs: ['sources'] } } },
      { sessionId: OWNER, agentKind: 'main', source: 'tool' },
      {},
    );
    const runId = start.runId;
    const approved = await approveStage(ws, { run: runId, stage: 'confirm-requirement', expectedRevision: 1 }, makeAskHuman({ rawAnswer: '批准并继续' }), { sessionId: OWNER, agentKind: 'main', source: 'tool' }, {});
    assert.equal(approved.ok, true, approved.text);
    assert.equal(approved.revision, 2);
    let st = await getRunStatus(ws, { run: runId });
    assert.equal(st.currentStage.id, 'extract');
    assert.equal(st.derivedState, 'producing');
    assert.equal(st.confirmations.requirement.status, 'confirmed');
    // submit with the declared 10_brief/brief.md missing: failed attempt (rev+1, attempts+1), never advances
    const sub = await submitStage(ws, { run: runId, stage: 'extract', expectedRevision: 2, summary: '提取与简报' }, { sessionId: OWNER, agentKind: 'main', source: 'tool' }, {});
    assert.equal(sub.ok, false);
    assert.equal(sub.revision, 3);
    assert.ok(['ARTIFACT_MISSING', 'FILE_MISSING'].includes(sub.code), sub.code);
    st = await getRunStatus(ws, { run: runId });
    assert.equal(st.currentStage.id, 'extract');
    assert.equal(st.derivedState, 'blocked-on-producer');
    const checkTypes = st.lastChecks.map((c) => c.type);
    // declared checks + implicit ones ran. startRun's intake pipeline already
    // performed the built-in extraction (md/txt/docx/pptx) and enumerated units,
    // so extraction-complete AND extraction-integrity really pass here.
    assert.ok(checkTypes.includes('manifest-integrity'));
    assert.ok(checkTypes.includes('required-artifacts'));
    assert.ok(checkTypes.includes('extraction-complete'));
    const extraction = st.lastChecks.find((c) => c.type === 'extraction-complete');
    assert.equal(extraction.ok, true, 'extraction-complete passes on the real start-time extraction index');
    const extractionIntegrity = st.lastChecks.find((c) => c.type === 'extraction-integrity');
    assert.ok(extractionIntegrity && extractionIntegrity.ok === true, 'extraction-integrity passes on real extraction artifacts');
    const manifest = st.lastChecks.find((c) => c.type === 'manifest-integrity');
    assert.equal(manifest.ok, true, 'source freeze passed on the real workspace sources');
    // writing the brief alone now makes the extract stage pass (extraction was
    // already performed and verified at start; no agent pre-write of extraction).
    await mkdir(path.join(runDirOf(ws, runId), '10_brief'), { recursive: true });
    await writeFile(path.join(runDirOf(ws, runId), '10_brief', 'brief.md'), '# 简报\n\n这是一份足够长的需求简报正文，用于满足最小字符数检查并说明来源与目标。\n'.repeat(4), 'utf8');
    const sub2 = await submitStage(ws, { run: runId, stage: 'extract', expectedRevision: 3, summary: '提取与简报（补简报）' }, { sessionId: OWNER, agentKind: 'main', source: 'tool' }, {});
    assert.equal(sub2.ok, true, sub2.text);
    st = await getRunStatus(ws, { run: runId });
    assert.equal(st.currentStage.id, 'corpus');
    assert.equal(st.stages.find((s) => s.id === 'extract').attempts, 2);
    // failed attempt advanced only the control revision; the successful submit
    // advanced both revision and stage (rev 2 → 3 failure → 4 success).
    assert.equal(st.revision, 4);
  } finally {
    await cleanupWorkspace(ws);
  }
});

test('startRun accepts a flat intake-style candidate (format/structure/sources/acceptance) and produces a schema-valid requirement', async () => {
  const ws = await makeWorkspace('mw-intake-shape-');
  try {
    const res = await startRun(
      ws,
      {
        presetId: 'digest-card',
        candidate: {
          title: '候选形态启动',
          mode: 'synthesize',
          operations: ['understand', 'organize', 'digest'],
          format: 'md',
          structure: ['核心结论', '关键要点', '依据与来源', '适用边界与待确认'],
          sources: ['sources'],
          acceptance: ['核心结论精炼且每条有来源依据', '依据与来源可追溯'],
          audience: '研究生',
          language: 'zh-CN',
          depth: 'overview',
          granularity: 'brief',
        },
      },
      { sessionId: OWNER, agentKind: 'main', source: 'tool' },
      {},
    );
    assert.equal(res.ok, true, res.text);
    const req = await readJson(path.join(ws, 'requirements', `${res.runId}.json`));
    const check = validateRequirement(req);
    assert.equal(check.ok ?? check.valid, true, JSON.stringify(check.diagnostics ?? check.errors ?? check).slice(0, 1200));
    assert.equal(req.mode, 'synthesize');
    assert.deepEqual(req.sources, { dirs: ['sources'] });
    assert.equal(req.audience, '研究生');
    assert.equal(req.deliverable.format, 'md');
    assert.deepEqual(req.acceptance.map((a) => a.id), ['A1', 'A2']);
    assert.equal(req.acceptance[0].verify, 'deliverable');
    // explicit candidate fields are flag provenance; preset-filled fields are preset provenance
    assert.equal(req.provenance.mode.source, 'flag');
    assert.equal(req.provenance['sources.dirs'].source, 'flag');
    assert.equal(req.provenance.acceptance.source, 'flag');
    assert.equal(req.provenance['deliverable.format'].source, 'flag');
    assert.equal(req.provenance['deliverable.citationPolicy'].source, 'preset');
  } finally {
    await cleanupWorkspace(ws);
  }
});
