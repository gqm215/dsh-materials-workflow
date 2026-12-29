import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  approveStage,
  describeState,
  listRuns,
  loadRun,
  normalizeRequirement,
  startRun,
  submitStage,
} from '../engine.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const WORKFLOW = JSON.parse(await fs.readFile(path.join(HERE, '..', 'workflows', 'materials.json'), 'utf8'))

async function makeWorkspace() {
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), 'materials-workflow-'))
  await fs.mkdir(path.join(ws, 'sources'), { recursive: true })
  await fs.writeFile(path.join(ws, 'sources', 'a.md'), '# Lecture\nSearch is a strategy.\n', 'utf8')
  await fs.writeFile(path.join(ws, 'sources', 'b.txt'), 'A second source mentions cost.\n', 'utf8')
  return ws
}

function requirement(overrides = {}) {
  return {
    id: 'REQ-TEST-001',
    title: 'Test deliverable',
    mode: 'faithful',
    operations: ['understand', 'organize', 'digest'],
    sourcesDir: 'sources',
    deliverable: {
      format: 'md',
      file: '50_final/deliverable.md',
      structure: ['要点', '来源'],
      minChars: 120,
      minBytes: 80,
    },
    ...overrides,
  }
}

const chars = n => '字'.repeat(n)

async function write(ws, rel, content) {
  const abs = path.join(ws, rel)
  await fs.mkdir(path.dirname(abs), { recursive: true })
  await fs.writeFile(abs, content, 'utf8')
}

async function advanceToDraft(ws, runId = 'REQ-TEST-001') {
  await write(ws, `runs/${runId}/10_brief/brief.md`, chars(200))
  let r = await submitStage(ws, { run: runId, summary: 'brief' })
  assert.equal(r.ok, true, JSON.stringify(r.view.lastFailure))
  await write(ws, `runs/${runId}/20_corpus/claims.jsonl`, JSON.stringify({
    id: 'C001', text: 'Search is a strategy.', label: '原文事实', sources: [{ source: 'S001', anchor: 'p.1' }],
  }) + '\n')
  await write(ws, `runs/${runId}/20_corpus/taxonomy.md`, chars(200))
  r = await submitStage(ws, { run: runId, summary: 'corpus' })
  assert.equal(r.ok, true, JSON.stringify(r.view.lastFailure))
  await write(ws, `runs/${runId}/25_plan/plan.md`, chars(200))
  r = await submitStage(ws, { run: runId, summary: 'plan' })
  assert.equal(r.ok, true, JSON.stringify(r.view.lastFailure))
  return r
}

test('requirement validation enforces mode and operation rules', () => {
  assert.throws(() => normalizeRequirement(requirement({ operations: ['understand', 'expand'] })), /expand.*requires mode 'expand'/)
  assert.throws(() => normalizeRequirement(requirement({ mode: 'loose' })), /mode must be one of/)
  assert.throws(() => normalizeRequirement(requirement({ operations: ['teach'] })), /unknown operation: teach/)
  assert.throws(() => normalizeRequirement(requirement({ deliverable: { format: 'docx', file: '50_final/x.md' } })), /must end with \.docx/)
  const ok = normalizeRequirement(requirement({ mode: 'expand', operations: ['understand', 'expand'] }))
  assert.equal(ok.mode, 'expand')
  assert.equal(ok.rules.forbiddenPatterns.length > 0, true)
})

test('start requires at least one source', async () => {
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), 'materials-empty-'))
  await fs.mkdir(path.join(ws, 'sources'))
  await assert.rejects(() => startRun(ws, WORKFLOW, requirement()), /no source files/)
})

test('full run: gates hold, reject works, approval advances, completion is evidenced', async () => {
  const ws = await makeWorkspace()
  const started = await startRun(ws, WORKFLOW, requirement())
  const runId = started.runId
  assert.equal(runId, 'REQ-TEST-001')
  assert.equal(started.state.stages[0].status, 'done')
  assert.equal(started.state.stages[0].artifacts[0].path, '00_intake/manifest.jsonl')
  assert.equal(started.state.currentStageIndex, 1)

  // Missing artifact keeps the stage current.
  let r = await submitStage(ws, { run: runId, summary: 'nothing yet' })
  assert.equal(r.ok, false)
  assert.equal(r.view.currentStage.id, 'understand')
  assert.equal(r.view.lastFailure.failedChecks[0].type, 'required-artifacts')

  await advanceToDraft(ws)

  // Draft without required sections and citation fails.
  await write(ws, `runs/${runId}/30_draft/draft.md`, chars(300))
  r = await submitStage(ws, { run: runId, stage: 'draft', summary: 'bad draft' })
  assert.equal(r.ok, false)
  const failedTypes = r.view.lastFailure.failedChecks.map(c => c.type).sort()
  assert.deepEqual(failedTypes, ['citations', 'required-sections'])
  assert.equal(r.view.currentStage.id, 'draft')

  // Leak pattern fails too.
  await write(ws, `runs/${runId}/30_draft/draft.md`, `# 要点\n\n## 来源\n\n[materials_start] ${chars(300)} [S001 · p.1]`)
  r = await submitStage(ws, { run: runId, summary: 'leaky draft' })
  assert.equal(r.ok, false)
  assert.deepEqual(r.view.lastFailure.failedChecks.map(c => c.type), ['forbidden-patterns'])

  await write(ws, `runs/${runId}/30_draft/draft.md`, `# 要点\n\n${chars(200)} [S001 · p.1]\n\n## 来源\n\n- S001\n`)
  r = await submitStage(ws, { run: runId, summary: 'good draft' })
  assert.equal(r.ok, true, JSON.stringify(r.view.lastFailure))
  assert.equal(r.view.currentStage.id, 'review')

  // Review must pass; a revise verdict stays on the review stage.
  await write(ws, `runs/${runId}/40_review/report.json`, JSON.stringify({
    reviewer: 'independent-reviewer', verdict: 'revise', blockingDefects: [{ where: 'p1', issue: 'missing', fix: 'add' }], findings: [],
  }))
  r = await submitStage(ws, { run: runId, summary: 'review found issues' })
  assert.equal(r.ok, false)
  assert.equal(r.view.currentStage.id, 'review')
  await write(ws, `runs/${runId}/40_review/report.json`, JSON.stringify({
    reviewer: 'independent-reviewer', verdict: 'pass', blockingDefects: [], findings: ['ok'], scores: { requirementFit: 5 },
  }))
  r = await submitStage(ws, { run: runId, summary: 'review passed' })
  assert.equal(r.ok, true, JSON.stringify(r.view.lastFailure))
  assert.equal(r.view.currentStage.id, 'approval')
  assert.equal(r.view.currentStage.kind, 'approval')

  // Work submit is not accepted at the approval stage.
  await assert.rejects(() => submitStage(ws, { run: runId, summary: 'skip approval' }), /approval stage/)

  // Reject keeps the run at approval; approve advances to finalize.
  let asked = 0
  let rejected = await approveStage(ws, { run: runId }, async q => {
    asked += 1
    assert.match(q.question, /是否批准/)
    assert.match(q.question, /30_draft\/draft\.md/)
    return { decision: 'reject', note: '需要补充来源说明' }
  })
  assert.equal(rejected.ok, false)
  assert.equal(rejected.view.currentStage.id, 'approval')
  assert.equal(rejected.state.approvalRecords.at(-1).note, '需要补充来源说明')
  const approved = await approveStage(ws, { run: runId }, async () => ({ decision: 'approve', note: '同意交付' }))
  assert.equal(approved.ok, true)
  assert.equal(approved.view.currentStage.id, 'finalize')
  assert.equal(asked, 1)
  assert.equal(approved.state.approvalRecords.at(-1).decision, 'approve')

  // Final artifacts: too small fails, then passes and completes with evidence.
  await write(ws, `runs/${runId}/50_final/deliverable.md`, 'too small')
  await write(ws, `runs/${runId}/50_final/VERIFY.md`, chars(120))
  r = await submitStage(ws, { run: runId, summary: 'tiny final' })
  assert.equal(r.ok, false)
  assert.equal(r.view.currentStage.id, 'finalize')
  await write(ws, `runs/${runId}/50_final/deliverable.md`, `# 要点\n\n${chars(300)} [S001 · p.1]\n\n## 来源\n\nS001\n`)
  r = await submitStage(ws, { run: runId, summary: 'final rendered' })
  assert.equal(r.ok, true, JSON.stringify(r.view.lastFailure))
  assert.equal(r.state.status, 'completed')
  assert.equal(r.state.deliverable.path, '50_final/deliverable.md')
  const verification = JSON.parse(await fs.readFile(path.join(ws, 'runs', runId, '50_final', 'VERIFICATION.json'), 'utf8'))
  assert.equal(verification.deliverable.sha256.length, 64)
  assert.equal(verification.stages.length, 8)
  assert.equal(verification.approvals.at(-1).decision, 'approve')
  const events = (await fs.readFile(path.join(ws, 'runs', runId, '.workflow', 'events.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse)
  assert.ok(events.some(e => e.type === 'run/completed'))
  // An explicit stage mismatch is rejected.
  await assert.rejects(() => submitStage(ws, { run: runId, stage: 'draft', summary: 'x' }), /already completed/)
  const summaries = await listRuns(ws)
  assert.equal(summaries.length, 1)
  assert.equal(summaries[0].status, 'completed')
})

test('source changes after start fail the implicit manifest-integrity check', async () => {
  const ws = await makeWorkspace()
  const started = await startRun(ws, WORKFLOW, requirement())
  const runId = started.runId
  await write(ws, `runs/${runId}/10_brief/brief.md`, chars(200))
  // Tamper with content and add an unregistered file.
  await fs.writeFile(path.join(ws, 'sources', 'a.md'), 'changed\n', 'utf8')
  await fs.writeFile(path.join(ws, 'sources', 'new.md'), 'new\n', 'utf8')
  const r = await submitStage(ws, { run: runId, summary: 'brief after tamper' })
  assert.equal(r.ok, false)
  const check = r.view.lastFailure.failedChecks.find(c => c.type === 'manifest-integrity')
  assert.ok(check)
  assert.match(check.detail, /modified source: sources\/a\.md/)
  assert.match(check.detail, /unregistered new source: sources\/new\.md/)
})

test('claims validation rejects fake facts and unknown anchors', async () => {
  const ws = await makeWorkspace()
  const started = await startRun(ws, WORKFLOW, requirement())
  const runId = started.runId
  await write(ws, `runs/${runId}/10_brief/brief.md`, chars(200))
  await submitStage(ws, { run: runId, summary: 'brief' })
  const badClaims = [
    { id: 'C001', text: 'unsupported', label: '原文事实', sources: [] },
    { id: 'C001', text: 'unknown source', label: '跨源归纳', sources: [{ source: 'S999', anchor: 'p.1' }] },
    { id: 'C002', text: 'no anchor', label: '原文事实', sources: [{ source: 'S001', anchor: '' }] },
    { id: 'C003', text: 'bad label', label: '我觉得', sources: [] },
  ].map(x => JSON.stringify(x)).join('\n') + '\n'
  await write(ws, `runs/${runId}/20_corpus/claims.jsonl`, badClaims)
  await write(ws, `runs/${runId}/20_corpus/taxonomy.md`, chars(200))
  const r = await submitStage(ws, { run: runId, summary: 'bad corpus' })
  assert.equal(r.ok, false)
  const check = r.view.lastFailure.failedChecks.find(c => c.type === 'claims-valid')
  assert.ok(check)
  assert.match(check.detail, /requires at least one anchored source/)
  assert.match(check.detail, /unknown source reference "S999"/)
  assert.match(check.detail, /duplicate id C001/)
  // A model inference without sources is valid when labelled honestly.
  await write(ws, `runs/${runId}/20_corpus/claims.jsonl`, JSON.stringify({ id: 'C001', text: 'inference', label: '模型推断', sources: [] }) + '\n')
  const ok = await submitStage(ws, { run: runId, summary: 'honest corpus' })
  assert.equal(ok.ok, true, JSON.stringify(ok.view.lastFailure))
  assert.equal(ok.view.currentStage.id, 'plan')
})

test('snapshots make runs reproducible after the bundled definition changes', async () => {
  const ws = await makeWorkspace()
  const started = await startRun(ws, WORKFLOW, requirement())
  const runId = started.runId
  // Mutating the in-memory definition after start must not affect the run.
  const mutated = JSON.parse(JSON.stringify(WORKFLOW))
  mutated.stages[1].title = 'CHANGED'
  const loaded = await loadRun(ws, runId)
  assert.notEqual(loaded.definition.stages[1].title, 'CHANGED')
  const view = describeState(ws, loaded.state, loaded.definition, loaded.requirement)
  assert.equal(view.currentStage.title, loaded.definition.stages[1].title)
})
