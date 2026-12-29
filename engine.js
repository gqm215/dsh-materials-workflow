/**
 * Deterministic run engine for the Materials Workflow DSH plugin.
 *
 * The engine owns run state, artifact hashing, gate evaluation and the
 * evidence ledger. It has no dependency on DSH or any third-party package,
 * so it can be unit-tested with plain Node and reused by other hosts.
 */
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'

export const MODES = ['faithful', 'synthesize', 'expand']
export const OPERATORS = ['understand', 'organize', 'induce', 'refine', 'expand', 'digest', 'explain']
export const PROVENANCE_LABELS = ['原文事实', '跨源归纳', '模型推断', '外部补充']
const FORMAT_EXT = { md: 'md', docx: 'docx', pptx: 'pptx', xlsx: 'xlsx', pdf: 'pdf', txt: 'txt' }
const DEFAULT_PATTERNS = ['BEGIN SYSTEM PROMPT', '<system>', 'materials_submit', 'materials_start', 'workflow_status']
const RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/

function nowIso() { return new Date().toISOString() }

function sha256Text(text) { return createHash('sha256').update(text, 'utf8').digest('hex') }

async function sha256File(file) {
  const hash = createHash('sha256')
  const handle = await fs.open(file, 'r')
  try {
    for await (const chunk of handle.createReadStream()) hash.update(chunk)
  } finally {
    await handle.close()
  }
  return hash.digest('hex')
}

/** Resolve a workspace-relative path, rejecting absolute paths and escapes. */
export function safeResolve(base, rel) {
  if (typeof rel !== 'string' || rel.trim() === '') throw new Error('path must be a non-empty string')
  if (path.isAbsolute(rel)) throw new Error(`path must be relative to the workspace: ${rel}`)
  const abs = path.resolve(base, rel)
  const root = path.resolve(base)
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error(`path escapes its base directory: ${rel}`)
  return abs
}

function toPosix(p) { return p.split(path.sep).join('/') }

function deepClone(v) { return JSON.parse(JSON.stringify(v)) }

async function pathExists(p) {
  try { await fs.access(p); return true } catch { return false }
}

async function writeJsonAtomic(file, value) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8')
  await fs.rename(tmp, file)
}

async function appendEvent(runDir, event) {
  await fs.mkdir(path.join(runDir, '.workflow'), { recursive: true })
  await fs.appendFile(path.join(runDir, '.workflow', 'events.jsonl'), JSON.stringify({ at: nowIso(), ...event }) + '\n', 'utf8')
}

async function listFilesRecursive(root) {
  const out = []
  async function walk(dir) {
    let entries
    try { entries = await fs.readdir(dir, { withFileTypes: true }) } catch (err) { return }
    for (const entry of entries) {
      const abs = path.join(dir, entry.name)
      if (entry.isDirectory()) await walk(abs)
      else if (entry.isFile()) out.push(abs)
      // Symlinks are deliberately not followed: the manifest covers real files only.
    }
  }
  await walk(root)
  return out.sort((a, b) => a.localeCompare(b, 'en'))
}

/** Validate and normalize a requirement document. */
export function normalizeRequirement(raw) {
  const errors = []
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('requirement must be a JSON object')
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,60}$/.test(id)) errors.push('id must match [A-Za-z0-9][A-Za-z0-9._-]{1,60}')
  const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : ''
  if (!title) errors.push('title must be a non-empty string')
  const mode = raw.mode === undefined ? 'faithful' : raw.mode
  if (!MODES.includes(mode)) errors.push(`mode must be one of ${MODES.join(', ')}`)
  const operations = raw.operations === undefined
    ? ['understand', 'organize', 'induce', 'digest', 'explain']
    : raw.operations
  if (!Array.isArray(operations) || operations.length === 0) errors.push('operations must be a non-empty array')
  else {
    for (const op of operations) if (!OPERATORS.includes(op)) errors.push(`unknown operation: ${String(op)}`)
    if (operations.includes('expand') && mode !== 'expand') errors.push("the 'expand' operation requires mode 'expand'")
    if (new Set(operations).size !== operations.length) errors.push('operations must not repeat')
  }
  const sourcesDir = raw.sourcesDir === undefined ? 'sources' : raw.sourcesDir
  if (typeof sourcesDir !== 'string' || sourcesDir.trim() === '') errors.push('sourcesDir must be a non-empty relative path')
  else if (path.isAbsolute(sourcesDir) || sourcesDir.split(/[\\/]/).includes('..')) errors.push('sourcesDir must stay inside the workspace')
  const rawDeliverable = raw.deliverable && typeof raw.deliverable === 'object' ? raw.deliverable : {}
  const format = rawDeliverable.format === undefined ? 'md' : rawDeliverable.format
  if (!Object.hasOwn(FORMAT_EXT, format)) errors.push(`deliverable.format must be one of ${Object.keys(FORMAT_EXT).join(', ')}`)
  const ext = FORMAT_EXT[format]
  const file = rawDeliverable.file === undefined ? `50_final/deliverable.${ext}` : rawDeliverable.file
  if (typeof file !== 'string' || !file.startsWith('50_final/') || file.split('/').includes('..')) {
    errors.push('deliverable.file must be a workspace-relative path under 50_final/')
  } else if (ext && !file.toLowerCase().endsWith('.' + ext)) {
    errors.push(`deliverable.file must end with .${ext} for format ${format}`)
  }
  const structure = rawDeliverable.structure === undefined ? [] : rawDeliverable.structure
  if (!Array.isArray(structure) || structure.some(s => typeof s !== 'string' || s.trim() === '')) {
    errors.push('deliverable.structure must be an array of non-empty strings')
  }
  const minChars = rawDeliverable.minChars === undefined ? 600 : rawDeliverable.minChars
  if (!Number.isInteger(minChars) || minChars < 1) errors.push('deliverable.minChars must be a positive integer')
  const minBytes = rawDeliverable.minBytes === undefined ? 64 : rawDeliverable.minBytes
  if (!Number.isInteger(minBytes) || minBytes < 1) errors.push('deliverable.minBytes must be a positive integer')
  const rules = raw.rules && typeof raw.rules === 'object' ? raw.rules : {}
  const forbiddenPatterns = rules.forbiddenPatterns === undefined ? DEFAULT_PATTERNS : rules.forbiddenPatterns
  if (!Array.isArray(forbiddenPatterns) || forbiddenPatterns.some(p => typeof p !== 'string' || p === '')) {
    errors.push('rules.forbiddenPatterns must be an array of non-empty strings')
  }
  if (errors.length > 0) throw new Error(`invalid requirement:\n- ${errors.join('\n- ')}`)
  return {
    schemaVersion: 1,
    id,
    title,
    audience: typeof raw.audience === 'string' ? raw.audience.trim() : '',
    language: typeof raw.language === 'string' && raw.language.trim() ? raw.language.trim() : 'zh-CN',
    mode,
    operations: [...operations],
    sourcesDir: toPosix(sourcesDir),
    deliverable: { format, file, structure: [...structure], minChars, minBytes },
    rules: { forbiddenPatterns: [...forbiddenPatterns] },
  }
}

/** Read and normalize a requirement JSON file inside the workspace. */
export async function loadRequirement(workspace, relPath) {
  const abs = safeResolve(workspace, relPath)
  let text
  try { text = await fs.readFile(abs, 'utf8') } catch (err) {
    throw new Error(`cannot read requirement file ${relPath}: ${err.message}`)
  }
  let raw
  try { raw = JSON.parse(text.replace(/^\uFEFF/, '')) } catch (err) {
    throw new Error(`requirement file ${relPath} is not valid JSON: ${err.message}`)
  }
  return { requirement: normalizeRequirement(raw), absPath: abs, rawText: text }
}

function parseJsonl(text) {
  const items = []
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    if (!line) continue
    try { items.push({ line: i + 1, value: JSON.parse(line) }) } catch (err) {
      throw new Error(`line ${i + 1} is not valid JSON: ${err.message}`)
    }
  }
  return items
}

async function readManifest(runDir) {
  const file = path.join(runDir, '00_intake', 'manifest.jsonl')
  const items = parseJsonl(await fs.readFile(file, 'utf8'))
  const entries = items.map(i => i.value)
  return entries
}

function manifestIndex(entries) {
  const byId = new Map()
  const byPath = new Map()
  for (const entry of entries) {
    if (entry && typeof entry.id === 'string') byId.set(entry.id, entry)
    if (entry && typeof entry.path === 'string') byPath.set(entry.path, entry)
  }
  return { byId, byPath }
}

async function chooseRunId(runBase, requested, reqId) {
  if (requested !== undefined && requested !== null && requested !== '') {
    if (typeof requested !== 'string' || !RUN_ID_RE.test(requested)) {
      throw new Error('runId must match [A-Za-z0-9][A-Za-z0-9._-]{0,80}')
    }
    if (await pathExists(path.join(runBase, requested))) throw new Error(`runId already exists: ${requested}`)
    return requested
  }
  const stem = reqId.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 60)
  for (let i = 1; i <= 999; i++) {
    const candidate = i === 1 ? stem : `${stem}-${i}`
    if (!(await pathExists(path.join(runBase, candidate)))) return candidate
  }
  throw new Error('could not allocate a run id')
}

function initialStages(definition) {
  return definition.stages.map((stage, index) => ({
    id: stage.id,
    title: stage.title || stage.id,
    kind: stage.kind || 'work',
    order: index + 1,
    status: 'pending',
    attempts: 0,
    startedAt: null,
    completedAt: null,
    artifacts: [],
    lastChecks: [],
    lastSummary: null,
  }))
}

/** Engine-owned built-in stage: freeze the source snapshot into a hash manifest. */
async function runIntake(workspace, runDir, req, state) {
  const sourceRoot = safeResolve(workspace, req.sourcesDir)
  const files = await listFilesRecursive(sourceRoot)
  if (files.length === 0) throw new Error(`no source files found under ${req.sourcesDir}`)
  const registeredAt = nowIso()
  const lines = []
  let index = 0
  for (const abs of files) {
    index += 1
    const stat = await fs.stat(abs)
    const relWorkspace = toPosix(path.relative(workspace, abs))
    const entry = {
      id: `S${String(index).padStart(3, '0')}`,
      path: relWorkspace,
      bytes: stat.size,
      sha256: await sha256File(abs),
      extension: path.extname(abs).slice(1).toLowerCase(),
      registeredAt,
    }
    lines.push(JSON.stringify(entry))
  }
  const manifestDir = path.join(runDir, '00_intake')
  await fs.mkdir(manifestDir, { recursive: true })
  const manifestFile = path.join(manifestDir, 'manifest.jsonl')
  await fs.writeFile(manifestFile, lines.join('\n') + '\n', 'utf8')
  const manifestBytes = (await fs.stat(manifestFile)).size
  return {
    artifact: {
      path: '00_intake/manifest.jsonl',
      bytes: manifestBytes,
      sha256: await sha256File(manifestFile),
    },
    sourceCount: lines.length,
  }
}

/**
 * Start a run: validate the requirement, freeze source hashes, snapshot the
 * definition and requirement, and advance to the first work stage.
 */
export async function startRun(workspace, definition, requirementInput, opts = {}) {
  if (!definition || typeof definition !== 'object' || !Array.isArray(definition.stages) || definition.stages.length === 0) {
    throw new Error('workflow definition has no stages')
  }
  const req = normalizeRequirement(requirementInput)
  if (path.isAbsolute(req.sourcesDir)) throw new Error('sourcesDir must be relative')
  const sourceRoot = safeResolve(workspace, req.sourcesDir)
  const probe = await listFilesRecursive(sourceRoot)
  if (probe.length === 0) throw new Error(`no source files found under ${req.sourcesDir}; add materials before starting a run`)
  const runBase = path.join(workspace, 'runs')
  await fs.mkdir(runBase, { recursive: true })
  const runId = await chooseRunId(runBase, opts.runId, req.id)
  const runDir = path.join(runBase, runId)
  const metaDir = path.join(runDir, '.workflow')
  await fs.mkdir(metaDir, { recursive: true })
  const createdAt = nowIso()
  const state = {
    schemaVersion: 1,
    runId,
    workflowId: definition.id,
    workflowVersion: definition.version,
    requirementId: req.id,
    createdAt,
    updatedAt: createdAt,
    status: 'active',
    currentStageIndex: 0,
    stages: initialStages(definition),
    deliverable: null,
    approvalRecords: [],
  }
  // Snapshot definition + requirement before any work so a run is reproducible.
  await writeJsonAtomic(path.join(metaDir, 'definition.json'), deepClone(definition))
  await writeJsonAtomic(path.join(metaDir, 'requirement.json'), req)
  // Stage 0 is the engine-owned intake stage.
  const first = definition.stages[0]
  if ((first.kind || 'work') !== 'builtin-intake') {
    throw new Error('workflow definition must start with a kind "builtin-intake" stage')
  }
  const intake = await runIntake(workspace, runDir, req, state)
  state.stages[0].status = 'done'
  state.stages[0].startedAt = createdAt
  state.stages[0].completedAt = nowIso()
  state.stages[0].attempts = 1
  state.stages[0].artifacts = [intake.artifact]
  state.stages[0].lastSummary = `registered ${intake.sourceCount} source file(s)`
  state.currentStageIndex = 1
  if (state.stages.length > 1) {
    state.stages[1].status = 'current'
    state.stages[1].startedAt = nowIso()
  } else {
    state.status = 'completed'
  }
  await writeJsonAtomic(path.join(metaDir, 'state.json'), state)
  await appendEvent(runDir, { type: 'run/started', runId, workflowId: definition.id, requirementId: req.id, sourceCount: intake.sourceCount })
  await appendEvent(runDir, { type: 'stage/completed', runId, stageId: 'intake', artifacts: state.stages[0].artifacts })
  return { state, runId }
}

/** Internal: load state, its frozen definition and requirement. */
export async function loadRun(workspace, runId) {
  if (typeof runId !== 'string' || !RUN_ID_RE.test(runId)) {
    throw new Error(`no run selected${runId ? `: invalid run id ${runId}` : ''}`)
  }
  const runDir = path.join(workspace, 'runs', runId)
  const metaDir = path.join(runDir, '.workflow')
  const [stateText, defText, reqText] = await Promise.all([
    fs.readFile(path.join(metaDir, 'state.json'), 'utf8'),
    fs.readFile(path.join(metaDir, 'definition.json'), 'utf8'),
    fs.readFile(path.join(metaDir, 'requirement.json'), 'utf8'),
  ])
  return {
    state: JSON.parse(stateText),
    definition: JSON.parse(defText),
    requirement: JSON.parse(reqText),
    runDir,
    metaDir,
  }
}

/** Internal: save state and bump updatedAt. */
async function saveState(runDir, state) {
  state.updatedAt = nowIso()
  await writeJsonAtomic(path.join(runDir, '.workflow', 'state.json'), state)
}

async function listRunDirs(workspace) {
  const base = path.join(workspace, 'runs')
  let entries
  try { entries = await fs.readdir(base, { withFileTypes: true }) } catch { return [] }
  return entries.filter(e => e.isDirectory()).map(e => e.name)
}

/** Summaries for all runs, newest updated first. */
export async function listRuns(workspace) {
  const ids = await listRunDirs(workspace)
  const summaries = []
  for (const id of ids) {
    if (!RUN_ID_RE.test(id)) continue
    try {
      const { state, definition, requirement } = await loadRun(workspace, id)
      const current = state.status === 'completed' ? null : state.stages[state.currentStageIndex]
      summaries.push({
        runId: state.runId,
        status: state.status,
        title: requirement.title,
        requirementId: requirement.id,
        workflow: `${definition.id}@${definition.version}`,
        currentStage: current ? current.id : null,
        currentStageTitle: current ? current.title : null,
        progress: `${state.stages.filter(s => s.status === 'done').length}/${state.stages.length}`,
        updatedAt: state.updatedAt,
        deliverable: state.deliverable ? state.deliverable.path : null,
      })
    } catch {
      // A directory without a readable engine state is not a run; ignore it.
    }
  }
  summaries.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
  return summaries
}

/**
 * Resolve an explicit run or the most recently updated active run. Returns
 * null when no active run exists and no id was given.
 */
export async function resolveRunId(workspace, requested) {
  if (requested !== undefined && requested !== null && requested !== '') {
    const { state } = await loadRun(workspace, requested)
    return state.runId
  }
  const summaries = await listRuns(workspace)
  const active = summaries.find(s => s.status === 'active')
  return active ? active.runId : null
}

export function artifactList(definition, requirement, stage) {
  const declared = Array.isArray(stage.artifacts) ? stage.artifacts : []
  return declared.map(a => String(a).replaceAll('{{deliverableFile}}', requirement.deliverable.file))
}

function checkMinChars(workspace, runDir, req, check) {
  return async () => {
    const file = check.file
    if (typeof file !== 'string') return { ok: false, detail: 'check misconfigured: file is required' }
    const abs = safeResolve(runDir, file)
    let text
    try { text = await fs.readFile(abs, 'utf8') } catch { return { ok: false, detail: `missing file: ${file}` } }
    const min = check.min !== undefined
      ? check.min
      : (check.requirementField ? readPath(req, check.requirementField) : check.defaultValue)
    const count = [...text.replace(/\s/g, '')].length
    const ok = Number.isInteger(min) ? count >= min : true
    return { ok, detail: `${file}: ${count} non-whitespace chars (minimum ${min})`, count, min }
  }
}

function readPath(obj, dotted) {
  let cur = obj
  for (const key of String(dotted).split('.')) {
    if (cur === null || cur === undefined) return undefined
    cur = cur[key]
  }
  return cur
}

function checkRequiredSections(workspace, runDir, req, check) {
  return async () => {
    const file = check.file
    const sections = check.sections !== undefined
      ? check.sections
      : (check.requirementField ? readPath(req, check.requirementField) : [])
    if (typeof file !== 'string') return { ok: false, detail: 'check misconfigured: file is required' }
    let text
    try { text = await fs.readFile(safeResolve(runDir, file), 'utf8') } catch { return { ok: false, detail: `missing file: ${file}` } }
    const haystack = text.toLowerCase()
    const missing = (sections || []).filter(s => typeof s === 'string' && s.trim() !== '' && !haystack.includes(s.toLowerCase()))
    return { ok: missing.length === 0, detail: missing.length === 0 ? `all ${sections.length} required section(s) present` : `missing section(s): ${missing.join(' | ')}`, missing }
  }
}

function checkCitations(workspace, runDir, req, state, check) {
  return async () => {
    const file = check.file
    let text
    try { text = await fs.readFile(safeResolve(runDir, file), 'utf8') } catch { return { ok: false, detail: `missing file: ${file}` } }
    const manifest = manifestIndex(await readManifest(runDir))
    const refs = [...text.matchAll(/\[\s*(S\d{3,})\b/g)].map(m => m[1])
    const min = Number.isInteger(check.min) ? check.min : 1
    const unknown = [...new Set(refs.filter(id => !manifest.byId.has(id)))]
    const ok = refs.length >= min && unknown.length === 0
    return { ok, detail: `citation markers: ${refs.length} (minimum ${min})${unknown.length ? `; unknown ids: ${unknown.join(', ')}` : ''}`, count: refs.length, unknown }
  }
}

function checkClaims(workspace, runDir, req, state) {
  return async () => {
    const file = '20_corpus/claims.jsonl'
    let text
    try { text = await fs.readFile(path.join(runDir, file), 'utf8') } catch { return { ok: false, detail: `missing file: ${file}` } }
    let items
    try { items = parseJsonl(text) } catch (err) { return { ok: false, detail: err.message } }
    if (items.length === 0) return { ok: false, detail: 'claims.jsonl is empty' }
    const manifest = manifestIndex(await readManifest(runDir))
    const problems = []
    const seen = new Set()
    const counts = {}
    for (const { line, value: c } of items) {
      const where = `line ${line}`
      if (!c || typeof c !== 'object' || Array.isArray(c)) { problems.push(`${where}: not an object`); continue }
      if (typeof c.id !== 'string' || !c.id.trim()) problems.push(`${where}: id missing`)
      else if (seen.has(c.id)) problems.push(`${where}: duplicate id ${c.id}`)
      else seen.add(c.id)
      if (typeof c.text !== 'string' || !c.text.trim()) problems.push(`${where}: text missing`)
      const label = c.label
      if (!PROVENANCE_LABELS.includes(label)) { problems.push(`${where}: label must be one of ${PROVENANCE_LABELS.join('/')}`); continue }
      counts[label] = (counts[label] || 0) + 1
      const sources = c.sources === undefined ? [] : c.sources
      if (!Array.isArray(sources)) { problems.push(`${where}: sources must be an array`); continue }
      const requiresAnchoredSource = label === '原文事实' || label === '跨源归纳'
      if (requiresAnchoredSource && sources.length === 0) problems.push(`${where}: label ${label} requires at least one anchored source`)
      if (label === '外部补充' && sources.length === 0) problems.push(`${where}: label 外部补充 requires a source or url`)
      for (const s of sources) {
        if (!s || typeof s !== 'object') { problems.push(`${where}: source entry must be an object`); continue }
        const externalUrl = typeof s.url === 'string' && /^https?:\/\//i.test(s.url)
        if (label === '外部补充' && externalUrl) continue
        const ref = typeof s.source === 'string' ? s.source : ''
        const known = manifest.byId.has(ref) || manifest.byPath.has(ref)
        if (!known) problems.push(`${where}: unknown source reference "${ref}"`)
        if (typeof s.anchor !== 'string' || !s.anchor.trim()) problems.push(`${where}: source "${ref || '?'}" needs a non-empty anchor`)
      }
    }
    return {
      ok: problems.length === 0,
      detail: problems.length === 0
        ? `${items.length} claim(s) valid; labels: ${Object.entries(counts).map(([k, v]) => `${k}=${v}`).join(', ')}`
        : `${problems.length} problem(s): ${problems.slice(0, 8).join('; ')}${problems.length > 8 ? ' …' : ''}`,
      claims: items.length,
      counts,
      problems: problems.slice(0, 20),
    }
  }
}

function checkJsonGate(workspace, runDir, req, check) {
  return async () => {
    if (typeof check.file !== 'string') return { ok: false, detail: 'check misconfigured: file is required' }
    let value
    try { value = JSON.parse(await fs.readFile(safeResolve(runDir, check.file), 'utf8')) } catch (err) {
      return { ok: false, detail: `cannot parse ${check.file}: ${err.message}` }
    }
    const problems = []
    for (const [dotted, expected] of Object.entries(check.equals || {})) {
      const actual = readPath(value, dotted)
      if (JSON.stringify(actual) !== JSON.stringify(expected)) problems.push(`${dotted} must equal ${JSON.stringify(expected)} (got ${JSON.stringify(actual)})`)
    }
    for (const dotted of check.nonEmpty || []) {
      const actual = readPath(value, dotted)
      if (typeof actual !== 'string' || actual.trim() === '') problems.push(`${dotted} must be a non-empty string`)
    }
    for (const dotted of check.emptyArray || []) {
      const actual = readPath(value, dotted)
      if (!Array.isArray(actual) || actual.length !== 0) problems.push(`${dotted} must be an empty array`)
    }
    return { ok: problems.length === 0, detail: problems.length === 0 ? `${check.file} satisfies gate` : problems.join('; '), problems }
  }
}

function checkForbidden(workspace, runDir, req, check) {
  return async () => {
    if (typeof check.file !== 'string') return { ok: false, detail: 'check misconfigured: file is required' }
    const file = check.file.replaceAll('{{deliverableFile}}', req.deliverable.file)
    let text
    try { text = await fs.readFile(safeResolve(runDir, file), 'utf8') } catch { return { ok: false, detail: `missing file: ${file}` } }
    const patterns = check.patterns !== undefined ? check.patterns : req.rules.forbiddenPatterns
    const hits = []
    const lines = text.split(/\r?\n/)
    for (const pattern of patterns || []) {
      if (typeof pattern !== 'string' || pattern === '') continue
      const needle = pattern.toLowerCase()
      const lineNo = lines.findIndex(l => l.toLowerCase().includes(needle))
      if (lineNo >= 0) hits.push(`${pattern} @ line ${lineNo + 1}`)
    }
    return { ok: hits.length === 0, detail: hits.length === 0 ? 'no forbidden patterns found' : `forbidden patterns found: ${hits.join('; ')}`, hits }
  }
}

function checkFileMinBytes(workspace, runDir, req, check) {
  return async () => {
    if (typeof check.file !== 'string') return { ok: false, detail: 'check misconfigured: file is required' }
    const file = check.file.replaceAll('{{deliverableFile}}', req.deliverable.file)
    let stat
    try { stat = await fs.stat(safeResolve(runDir, file)) } catch { return { ok: false, detail: `missing file: ${file}` } }
    if (!stat.isFile()) return { ok: false, detail: `${file} is not a regular file` }
    const min = check.requirementField ? readPath(req, check.requirementField) : (check.min !== undefined ? check.min : 1)
    const ok = stat.size >= min
    return { ok, detail: `${file}: ${stat.size} bytes (minimum ${min})`, bytes: stat.size }
  }
}

function checkManifestIntegrity(workspace, runDir, req) {
  return async () => {
    let entries
    try { entries = await readManifest(runDir) } catch (err) { return { ok: false, detail: `cannot read manifest: ${err.message}` } }
    const frozen = new Map(entries.map(e => [e.path, e]))
    const current = await listFilesRecursive(safeResolve(workspace, req.sourcesDir))
    const problems = []
    const currentPaths = new Set()
    for (const abs of current) {
      const rel = toPosix(path.relative(workspace, abs))
      currentPaths.add(rel)
      const entry = frozen.get(rel)
      if (!entry) { problems.push(`unregistered new source: ${rel}`); continue }
      const hash = await sha256File(abs)
      if (hash !== entry.sha256) problems.push(`modified source: ${rel}`)
    }
    for (const rel of frozen.keys()) if (!currentPaths.has(rel)) problems.push(`removed source: ${rel}`)
    if (problems.length === 0) {
      for (const entry of entries) {
        if (typeof entry.id !== 'string' || !/^S\d{3,}$/.test(entry.id) || typeof entry.sha256 !== 'string' || typeof entry.bytes !== 'number') {
          problems.push(`invalid manifest entry for ${String(entry.path)}`)
        }
      }
    }
    return {
      ok: problems.length === 0,
      detail: problems.length === 0 ? `${entries.length} source file(s) match the frozen manifest` : problems.slice(0, 8).join('; '),
      problems: problems.slice(0, 20),
    }
  }
}

/** Run all checks declared by a stage, plus the implicit manifest-integrity check. */
async function evaluateChecks(workspace, runDir, req, state, stage) {
  const checks = Array.isArray(stage.checks) ? [...stage.checks] : []
  const hasManifestCheck = checks.some(c => c.type === 'manifest-integrity')
  if (!hasManifestCheck) checks.push({ type: 'manifest-integrity' })
  const results = []
  for (const check of checks) {
    let fn
    switch (check.type) {
      case 'min-chars': fn = checkMinChars(workspace, runDir, req, check); break
      case 'required-sections': fn = checkRequiredSections(workspace, runDir, req, check); break
      case 'citations': fn = checkCitations(workspace, runDir, req, state, check); break
      case 'claims-valid': fn = checkClaims(workspace, runDir, req, state); break
      case 'json-gate': fn = checkJsonGate(workspace, runDir, req, check); break
      case 'forbidden-patterns': fn = checkForbidden(workspace, runDir, req, check); break
      case 'file-min-bytes': fn = checkFileMinBytes(workspace, runDir, req, check); break
      case 'manifest-integrity': fn = checkManifestIntegrity(workspace, runDir, req); break
      default:
        results.push({ type: String(check.type), ok: false, detail: `unsupported check type: ${String(check.type)}` })
        continue
    }
    try {
      const result = await fn()
      results.push({ type: check.type, file: check.file, ...result })
    } catch (err) {
      results.push({ type: check.type, file: check.file, ok: false, detail: `check threw: ${err.message}` })
    }
  }
  return results
}

async function writeVerification(workspace, runDir, state, def, req, runId) {
  const manifestFile = path.join(runDir, '00_intake', 'manifest.jsonl')
  const report = {
    schema: 'materials-workflow/verification@1',
    runId,
    workflow: { id: def.id, version: def.version, title: def.title },
    requirement: { id: req.id, title: req.title, mode: req.mode, operations: req.operations, deliverable: req.deliverable },
    createdAt: state.createdAt,
    completedAt: nowIso(),
    manifestSha256: await sha256File(manifestFile),
    deliverable: state.deliverable,
    stages: state.stages.map(s => ({
      id: s.id,
      kind: s.kind,
      status: s.status,
      attempts: s.attempts,
      startedAt: s.startedAt,
      completedAt: s.completedAt,
      artifacts: s.artifacts,
      checks: s.lastChecks.map(c => ({ type: c.type, file: c.file, ok: c.ok, detail: c.detail })),
      summary: s.lastSummary,
    })),
    approvals: state.approvalRecords,
  }
  const metaFile = path.join(runDir, '.workflow', 'VERIFICATION.json')
  await writeJsonAtomic(metaFile, report)
  const visibleFile = path.join(runDir, '50_final', 'VERIFICATION.json')
  await fs.mkdir(path.dirname(visibleFile), { recursive: true })
  await writeJsonAtomic(visibleFile, report)
  return { metaFile, visibleFile }
}

async function collectArtifacts(runDir, files) {
  const out = []
  for (const rel of files) {
    const abs = safeResolve(runDir, rel)
    let stat
    try { stat = await fs.stat(abs) } catch { throw new Error(`required artifact is missing: ${rel}`) }
    if (!stat.isFile()) throw new Error(`required artifact is not a regular file: ${rel}`)
    if (stat.size === 0) throw new Error(`required artifact is empty: ${rel}`)
    out.push({ path: rel, bytes: stat.size, sha256: await sha256File(abs) })
  }
  return out
}

/**
 * Submit the current work stage. The stage advances only when the artifacts
 * exist and every gate passes; otherwise it stays current and records failures.
 */
export async function submitStage(workspace, args) {
  const runId = await resolveRunId(workspace, args.run)
  if (!runId) throw new Error('no active run found; call materials_start first')
  const { state, definition, requirement, runDir } = await loadRun(workspace, runId)
  if (state.status === 'completed') throw new Error(`run ${runId} is already completed`)
  const current = state.stages[state.currentStageIndex]
  if (!current) throw new Error(`run ${runId} has no current stage`)
  if (current.kind === 'approval') {
    throw new Error(`stage "${current.id}" is an approval stage; call materials_approve instead of materials_submit`)
  }
  if (current.kind !== 'work') throw new Error(`stage "${current.id}" (${current.kind}) cannot be submitted`)
  if (args.stage !== undefined && args.stage !== current.id) {
    throw new Error(`stage mismatch: current stage is "${current.id}", got "${args.stage}"`)
  }
  if (typeof args.summary !== 'string' || args.summary.trim() === '') {
    throw new Error('summary must be a non-empty string describing what this stage produced')
  }
  const stageDef = definition.stages.find(s => s.id === current.id) || definition.stages[state.currentStageIndex]
  const declared = artifactList(definition, requirement, stageDef)
  let artifacts
  try {
    artifacts = await collectArtifacts(runDir, declared)
  } catch (err) {
    current.attempts += 1
    current.lastChecks = [{ type: 'required-artifacts', ok: false, detail: err.message }]
    current.lastSummary = args.summary.trim()
    await saveState(runDir, state)
    await appendEvent(runDir, { type: 'stage/failed', runId, stageId: current.id, reason: err.message })
    return { ok: false, state, view: describeState(workspace, state, definition, requirement) }
  }
  const checks = await evaluateChecks(workspace, runDir, requirement, state, stageDef)
  current.attempts += 1
  current.lastSummary = args.summary.trim()
  current.lastChecks = checks
  const failed = checks.filter(c => !c.ok)
  if (failed.length > 0) {
    await saveState(runDir, state)
    await appendEvent(runDir, { type: 'stage/failed', runId, stageId: current.id, attempt: current.attempts, failed: failed.map(f => ({ type: f.type, detail: f.detail })) })
    return { ok: false, state, view: describeState(workspace, state, definition, requirement) }
  }
  current.status = 'done'
  current.completedAt = nowIso()
  current.artifacts = artifacts
  await appendEvent(runDir, { type: 'stage/completed', runId, stageId: current.id, attempt: current.attempts, artifacts })
  state.currentStageIndex += 1
  if (state.currentStageIndex >= state.stages.length) {
    state.status = 'completed'
    const finalArtifact = artifacts.find(a => a.path === requirement.deliverable.file)
    state.deliverable = finalArtifact ? { ...finalArtifact, format: requirement.deliverable.format } : null
    await writeVerification(workspace, runDir, state, definition, requirement, runId)
    await appendEvent(runDir, { type: 'run/completed', runId, deliverable: state.deliverable })
  } else {
    const next = state.stages[state.currentStageIndex]
    next.status = 'current'
    next.startedAt = next.startedAt || nowIso()
  }
  await saveState(runDir, state)
  return { ok: true, state, view: describeState(workspace, state, definition, requirement) }
}

/**
 * Approval stage: ask the supplied human-answer function and record its
 * decision. A rejection keeps the run at the approval stage.
 */
export async function approveStage(workspace, args, ask) {
  const runId = await resolveRunId(workspace, args.run)
  if (!runId) throw new Error('no active run found')
  const { state, definition, requirement, runDir } = await loadRun(workspace, runId)
  if (state.status === 'completed') throw new Error(`run ${runId} is already completed`)
  const current = state.stages[state.currentStageIndex]
  if (!current) throw new Error(`run ${runId} has no current stage`)
  if (current.kind !== 'approval') {
    throw new Error(`stage "${current.id}" is not an approval stage; use materials_submit for work stages`)
  }
  const stageDef = definition.stages.find(s => s.id === current.id) || definition.stages[state.currentStageIndex]
  const contextFiles = (stageDef.contextArtifacts || []).map(f => String(f).replaceAll('{{deliverableFile}}', requirement.deliverable.file))
  const question = stageDef.question || `Approve run ${runId} at stage ${current.id}?`
  if (typeof ask !== 'function') throw new Error('no human approval channel is available')
  const result = await ask({
    header: stageDef.title || 'Workflow approval',
    question: `${question}\n\nRun: ${runId}\nReview files (under runs/${runId}/): ${contextFiles.join(', ') || '—'}`,
    options: [
      { label: 'Approve and continue', description: 'Accept the current artifacts and advance the workflow.' },
      { label: 'Reject and revise', description: 'Keep the run at this approval stage for revision.' },
    ],
    contextFiles,
  })
  const decision = result && result.decision === 'approve' ? 'approve' : 'reject'
  const note = result && typeof result.note === 'string' ? result.note : ''
  current.attempts += 1
  state.approvalRecords.push({ stageId: current.id, decision, note, at: nowIso() })
  if (decision === 'approve') {
    current.lastChecks = [{ type: 'human-approval', ok: true, detail: note || 'approved by human' }]
    current.status = 'done'
    current.completedAt = nowIso()
    await appendEvent(runDir, { type: 'approval/approved', runId, stageId: current.id, note })
    state.currentStageIndex += 1
    if (state.currentStageIndex >= state.stages.length) {
      state.status = 'completed'
      await writeVerification(workspace, runDir, state, definition, requirement, runId)
      await appendEvent(runDir, { type: 'run/completed', runId, deliverable: state.deliverable })
    } else {
      const next = state.stages[state.currentStageIndex]
      next.status = 'current'
      next.startedAt = next.startedAt || nowIso()
    }
    await saveState(runDir, state)
    return { ok: true, state, decision, note, view: describeState(workspace, state, definition, requirement) }
  }
  current.lastChecks = [{ type: 'human-approval', ok: false, detail: note || 'rejected by human — revise and resubmit for approval' }]
  await saveState(runDir, state)
  await appendEvent(runDir, { type: 'approval/rejected', runId, stageId: current.id, note })
  return { ok: false, state, decision, note, view: describeState(workspace, state, definition, requirement) }
}

/** Build the model- and human-readable status view for one run. */
export function describeState(workspace, state, definition, requirement) {
  const completed = state.status === 'completed'
  const current = completed ? null : state.stages[state.currentStageIndex]
  const currentDef = current ? (definition.stages.find(s => s.id === current.id) || definition.stages[state.currentStageIndex]) : null
  const runDirRel = `runs/${state.runId}`
  const operatorLines = requirement.operations.map(op => {
    const desc = definition.operators && definition.operators[op] ? ` — ${definition.operators[op]}` : ''
    return `  - ${op}${desc}`
  })
  const base = {
    runId: state.runId,
    status: state.status,
    runDir: runDirRel,
    workflow: { id: definition.id, version: definition.version, title: definition.title, description: definition.description || '' },
    requirement: {
      id: requirement.id,
      title: requirement.title,
      audience: requirement.audience,
      language: requirement.language,
      mode: requirement.mode,
      operations: requirement.operations,
      deliverable: requirement.deliverable,
      sourcesDir: requirement.sourcesDir,
    },
    progress: state.stages.map(s => ({ id: s.id, title: s.title, kind: s.kind, status: s.status, attempts: s.attempts })),
  }
  if (completed) {
    return {
      ...base,
      deliverable: state.deliverable,
      verification: [`${runDirRel}/50_final/VERIFICATION.json`, `${runDirRel}/.workflow/VERIFICATION.json`],
      next: null,
    }
  }
  const artifacts = currentDef ? artifactList(definition, requirement, currentDef) : []
  const checks = currentDef && Array.isArray(currentDef.checks) ? currentDef.checks.map(c => c.type) : []
  let instructions = currentDef && typeof currentDef.instructions === 'string'
    ? currentDef.instructions.replaceAll('{{deliverableFile}}', requirement.deliverable.file)
    : ''
  const context = [
    `Mode: ${requirement.mode}. Selected operations (do not perform operations outside this list):`,
    ...operatorLines,
    `Provenance labels for every substantive claim: ${PROVENANCE_LABELS.join(' / ')}.`,
    requirement.mode === 'faithful'
      ? 'Faithful mode: external sources and unsupported expansion are forbidden; keep gaps visible.'
      : requirement.mode === 'synthesize'
        ? 'Synthesize mode: cross-source induction is allowed but must cite all contributing anchors; external search is forbidden.'
        : 'Expand mode: external material is allowed only when labelled 外部补充 with a URL and access date.',
    `Deliverable: format=${requirement.deliverable.format}; file=${runDirRel}/${requirement.deliverable.file}; minChars=${requirement.deliverable.minChars}`,
    requirement.deliverable.structure.length > 0
      ? `Required sections (each name must appear in the draft): ${requirement.deliverable.structure.join(' | ')}`
      : 'No fixed section list was requested; derive one from the requirement.',
    `Source manifest: ${runDirRel}/00_intake/manifest.jsonl (cite ids as [S001 · anchor]).`,
    `Work inside ${runDirRel}/. Required artifacts are relative to that run directory.`,
  ]
  if (current.kind === 'approval') {
    instructions = instructions || 'This stage requires explicit human approval. Call materials_approve; the tool asks the human directly.'
  } else {
    instructions = instructions || 'Produce the required artifacts, then call materials_submit.'
  }
  const next = current.kind === 'approval'
    ? { tool: 'materials_approve', args: { run: state.runId } }
    : { tool: 'materials_submit', args: { run: state.runId, stage: current.id, summary: '<one-line summary>' } }
  const failedChecks = (current.lastChecks || []).filter(c => !c.ok)
  return {
    ...base,
    currentStage: {
      id: current.id,
      title: current.title,
      kind: current.kind,
      attempts: current.attempts,
      instructions,
      context,
      artifacts,
      checks,
      question: currentDef && currentDef.question ? currentDef.question : undefined,
      contextArtifacts: currentDef && currentDef.contextArtifacts ? currentDef.contextArtifacts : [],
    },
    lastFailure: failedChecks.length > 0 ? { failedChecks } : null,
    next,
  }
}

/** Render a status view into compact text for the model. */
export function renderView(view) {
  if (!view) return 'No status available.'
  const lines = []
  lines.push(`Run ${view.runId} — ${view.status}`)
  lines.push(`Workflow: ${view.workflow.title || view.workflow.id}@${view.workflow.version}`)
  lines.push(`Requirement: ${view.requirement.id} — ${view.requirement.title}`)
  lines.push(`Progress: ${view.progress.map(p => `${p.id}:${p.status}`).join(' → ')}`)
  if (view.status === 'completed') {
    lines.push(`Deliverable: ${view.runDir}/${view.deliverable.file} (sha256 ${view.deliverable.sha256}, ${view.deliverable.bytes} bytes)`)
    lines.push(`Verification: ${view.verification.map(v => `${v}`).join(' , ')}`)
    lines.push('Run completed. Present the deliverable to the user.')
    return lines.join('\n')
  }
  lines.push('')
  lines.push(`Current stage: ${view.currentStage.id} (${view.currentStage.kind}) — ${view.currentStage.title}; attempts=${view.currentStage.attempts}`)
  lines.push(`Required artifacts (relative to ${view.runDir}/): ${view.currentStage.artifacts.join(', ') || '—'}`)
  lines.push(`Checks: ${view.currentStage.checks.join(', ') || '—'} (manifest-integrity always applies)`)
  lines.push('Context:')
  for (const c of view.currentStage.context) lines.push(c.startsWith('  ') ? c : `- ${c}`)
  lines.push('Instructions:')
  lines.push(view.currentStage.instructions)
  if (view.lastFailure) {
    lines.push('')
    lines.push('Last attempt failed these checks — fix and resubmit:')
    for (const f of view.lastFailure.failedChecks) lines.push(`- [${f.type}] ${f.detail}`)
  }
  lines.push('')
  lines.push(`Next: call ${view.next.tool} with ${JSON.stringify(view.next.args)}`)
  return lines.join('\n')
}

/** Render the run list. */
export function renderRunList(runs) {
  if (!runs || runs.length === 0) return 'No workflow runs exist in this workspace yet. Call materials_start with a requirement file to create one.'
  return runs.map(r => `${r.runId} | ${r.status} | ${r.workflow} | stage ${r.currentStage || '—'} | ${r.progress} | ${r.title}`).join('\n')
}
