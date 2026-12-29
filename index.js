/**
 * DSH Host plugin for Materials Workflow.
 *
 * Registers four model-facing tools that drive a code-enforced workflow:
 * materials_start / materials_status / materials_submit / materials_approve.
 * Tool definitions are authored as raw DSH ToolDefinition objects so this
 * package has no runtime dependencies on host-provided npm packages.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  approveStage,
  describeState,
  listRuns,
  loadRequirement,
  loadRun,
  renderRunList,
  renderView,
  startRun,
  submitStage,
} from './engine.js'

export const name = 'materials-workflow'
export const inject = ['tools']

const HERE = path.dirname(fileURLToPath(import.meta.url))
const WORKFLOW = JSON.parse(readFileSync(path.join(HERE, 'workflows', 'materials.json'), 'utf8'))

const text = value => [{ type: 'text', text: value }]
const OUTPUT = { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => text(value.text) }

function asArgs(args) {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) throw new Error('arguments must be an object')
  return args
}

function resolveWorkspace(ctx, exec) {
  try {
    const wd = ctx.get('workingDirectory')
    if (wd && exec.agent) return wd.get(exec.agent.session)
  } catch {
    // Fall back to the process working directory when no session directory is recorded.
  }
  return process.cwd()
}

function latestRunId(summaries) {
  if (summaries.length === 0) return null
  return (summaries.find(s => s.status === 'active') || summaries[0]).runId
}

/** True when this workspace already contains at least one engine-owned run. */
function hasWorkflowRuns(workspace) {
  try {
    const runsDir = path.join(workspace, 'runs')
    for (const entry of readdirSync(runsDir, { withFileTypes: true })) {
      if (entry.isDirectory() && existsSync(path.join(runsDir, entry.name, '.workflow', 'state.json'))) return true
    }
  } catch {
    // No runs directory: nothing to protect.
  }
  return false
}

function normalisePath(p) {
  return p.replaceAll('\\', '/')
}

export function apply(ctx) {
  // Monotonic guard: the model's file tools cannot edit engine state or the
  // frozen sources of a workspace that already has a run. Shell tools are not
  // covered; manifest hashes still detect source tampering (tamper-evident).
  ctx.tools.guard(exec => {
    if (exec.name !== 'write' && exec.name !== 'edit') return undefined
    const args = exec.arguments
    if (args === null || typeof args !== 'object') return undefined
    const target = args.file_path ?? args.filePath ?? args.path
    if (typeof target !== 'string' || target === '') return undefined
    const normal = normalisePath(target)
    if (normal.split('/').includes('.workflow')) {
      return { reason: 'Workflow state under .workflow/ is owned by the engine. Use materials_submit / materials_approve instead of editing state, definition or ledger files.' }
    }
    const workspace = resolveWorkspace(ctx, exec)
    if (!workspace || !hasWorkflowRuns(workspace)) return undefined
    const abs = path.isAbsolute(target) ? path.resolve(target) : path.resolve(workspace, target)
    const sourcesRoot = path.resolve(workspace, 'sources')
    if (abs === sourcesRoot || abs.startsWith(sourcesRoot + path.sep)) {
      return { reason: 'sources/ is frozen after a workflow run starts. Add new material in a new run instead of editing registered sources.' }
    }
    return undefined
  })

  ctx.tools.register({
    name: 'materials_start',
    description: 'Start a code-enforced materials-refinement workflow run in this workspace. Freezes sources into a SHA-256 manifest, snapshots the requirement and workflow definition, and returns the first stage briefing. Call this at the start of any materials-organising task; do not hand-write run state files.',
    parameters: {
      type: 'object',
      properties: {
        requirement: {
          type: 'string',
          description: 'Workspace-relative path to a requirement JSON file, for example requirements/demo.json.',
        },
        runId: {
          type: 'string',
          description: 'Optional run id matching [A-Za-z0-9][A-Za-z0-9._-]{0,80}. Defaults to <requirement.id>, then -2, -3 … when taken.',
        },
      },
      required: ['requirement'],
      additionalProperties: false,
    },
    host: 'independent',
    output: OUTPUT,
    async execute(args, exec) {
      const a = asArgs(args)
      if (typeof a.requirement !== 'string' || a.requirement.trim() === '') throw new Error('requirement is required')
      const workspace = resolveWorkspace(ctx, exec)
      const { requirement } = await loadRequirement(workspace, a.requirement)
      const { state, runId } = await startRun(workspace, WORKFLOW, requirement, { runId: a.runId })
      const view = describeState(workspace, state, WORKFLOW, requirement)
      return { ok: true, runId, text: renderView(view) }
    },
  })

  ctx.tools.register({
    name: 'materials_status',
    description: 'Show the engine-owned state of one materials-workflow run: current stage, required artifacts, the stage briefing, last failed gates, and the next tool to call. With no run id, picks the latest active run (or the latest run if none is active); with no runs at all, lists nothing and explains how to start.',
    parameters: {
      type: 'object',
      properties: {
        run: { type: 'string', description: 'Optional run id. Defaults to the most recently updated active run.' },
      },
      additionalProperties: false,
    },
    host: 'independent',
    output: OUTPUT,
    async execute(args, exec) {
      const a = asArgs(args)
      const workspace = resolveWorkspace(ctx, exec)
      let runId = typeof a.run === 'string' && a.run.trim() !== '' ? a.run : null
      if (!runId) {
        const summaries = await listRuns(workspace)
        runId = latestRunId(summaries)
        if (!runId) return { ok: true, text: renderRunList(summaries) }
      }
      const { state, definition, requirement } = await loadRun(workspace, runId)
      const view = describeState(workspace, state, definition, requirement)
      return { ok: state.status === 'active', runId, text: renderView(view) }
    },
  })

  ctx.tools.register({
    name: 'materials_submit',
    description: 'Submit the current work stage of a materials-workflow run. The engine checks that the declared artifacts exist and are non-empty, hashes them, runs every gate (including source-integrity), and advances only when all pass. On failure the stage stays current and the tool returns the failing checks to fix. Never edit .workflow/state.json yourself.',
    parameters: {
      type: 'object',
      properties: {
        run: { type: 'string', description: 'Optional run id. Defaults to the most recently updated active run.' },
        stage: { type: 'string', description: 'Optional stage id guard; must equal the current stage, for example draft.' },
        summary: { type: 'string', description: 'One-line description of what this attempt produced.' },
      },
      required: ['summary'],
      additionalProperties: false,
    },
    host: 'independent',
    output: OUTPUT,
    async execute(args, exec) {
      const a = asArgs(args)
      const workspace = resolveWorkspace(ctx, exec)
      const result = await submitStage(workspace, { run: a.run, stage: a.stage, summary: a.summary })
      let body = renderView(result.view)
      if (result.ok === false) body = 'Submission rejected — required artifacts are missing or one or more gates failed.\n\n' + body
      return { ok: result.ok, runId: result.state.runId, text: body }
    },
  })

  ctx.tools.register({
    name: 'materials_approve',
    description: 'At an approval stage, ask the human directly (through the host question channel) whether to approve or reject the run, then record the answer in the run ledger. Use only when materials_status says the current stage is an approval stage. The answer is the human\'s; never fabricate or bypass it.',
    parameters: {
      type: 'object',
      properties: {
        run: { type: 'string', description: 'Optional run id. Defaults to the most recently updated active run.' },
      },
      additionalProperties: false,
    },
    host: 'independent',
    output: OUTPUT,
    async execute(args, exec) {
      const a = asArgs(args)
      const workspace = resolveWorkspace(ctx, exec)
      const uq = ctx.get('userQuestions')
      if (!uq || typeof uq.ask !== 'function') {
        throw new Error('this host has no human question channel; approval stages require an interactive session with a user who can answer')
      }
      if (!exec.agent) throw new Error('approval requires an owning agent session')
      const result = await approveStage(workspace, { run: a.run }, async question => {
        const answer = await uq.ask({
          questions: [{
            id: 'materials-approval',
            question: question.question,
            header: question.header,
            options: question.options,
          }],
          agent: exec.agent,
          signal: exec.signal,
        })
        const first = (answer.answers || []).find(x => x.id === 'materials-approval') || (answer.answers || [])[0] || {}
        const selected = Array.isArray(first.selected) ? first.selected : []
        const custom = typeof first.custom === 'string' ? first.custom : ''
        const hay = [...selected, custom].join(' ')
        const approve = /approve|批准|同意|通过/i.test(hay)
        const reject = /reject|revise|驳回|修改|不同意|不通过/i.test(hay)
        const decision = approve && !reject ? 'approve' : 'reject'
        const note = hay.trim()
        return { decision, note }
      })
      const header = result.decision === 'approve'
        ? 'Human decision recorded: APPROVED.\n\n'
        : 'Human decision recorded: REJECTED — revise the artifacts, then call materials_approve again.\n\n'
      return { ok: result.ok, runId: result.state.runId, decision: result.decision, text: header + renderView(result.view) }
    },
  })
}
