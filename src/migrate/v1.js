/**
 * v0.1 → v0.2 compatibility & non-destructive migration (spec §4.9,
 * TEST-MIG-01…05).
 *
 * - v1 runs (`runs/<id>/.workflow/state.json` with `schemaVersion:1`) are
 *   read-only; runtime write actions (submit/approve/revise/resume/verify)
 *   already throw `LEGACY_RUN_READ_ONLY`, and board/ledger do the same.
 * - `migrateRuns(workspace, {run?, dryRun?})` copies each v1 run into
 *   `_dsh/runs/<target>/` as a read-only v2 archive, publishes supported
 *   deliverables, writes a legacy requirement + legacy proof pack, and never
 *   modifies `runs/`. Idempotent, interrupt-safe (staging + resume), conflict
 *   reporting, unknown fields reported (raw files preserved byte-for-byte).
 * - Legacy proof packs (`manifest.status:'legacy'`) carry the mandatory
 *   "v0.1 迁移归档" warning; `verifyLegacyEvidence` validates them by hash
 *   without pretending they received v0.2 verification.
 */

import path from 'node:path';
import { readFile, readdir, rm, stat } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import {
  readJsonIfExists,
  writeJsonAtomic,
  writeFileAtomic,
  hashFile,
  hashText,
  pathExists,
  jsonText,
} from '../fsx.js';
import { MaterialsError } from '../errors.js';
import { nowIso } from '../time.js';
import { withMigrateLock } from '../lock.js';
import { isV1State } from '../schema/state.js';
import { isValidReqId, findReqIdOccupancy, formatApprovalId } from '../ids.js';
import { resolveWorkspace } from '../run/paths.js';
import { defaultRunDir, defaultRunsDir, layoutForRun } from '../run/paths.js';
import { RUN_PATHS, RUN_STAGING_PREFIX } from '../constants.js';
import { normalizeText, isPlainObject } from '../run/util.js';
import { renderReportHtml } from '../evidence/report.js';

export const MIGRATION_KIND = 'materials-workflow/migration';
export const MIGRATION_REPORT_KIND = 'materials-workflow/migration-report';
export const LEGACY_EVIDENCE_STATUS = 'legacy';
export const SUPPORTED_DELIVERABLE_FORMATS = Object.freeze(['md', 'docx', 'pptx', 'pdf', 'html']);
export const LEGACY_WARNING = 'v0.1 迁移归档：未经 v0.2 独立验证，无覆盖账本/RTM/claims 校验；仅为历史记录';
export const SRC_RUNS_DIR = 'runs';

export const V1_STATE_KEYS = Object.freeze(['schemaVersion', 'runId', 'workflowId', 'workflowVersion', 'requirementId', 'createdAt', 'updatedAt', 'status', 'currentStageIndex', 'stages', 'deliverable', 'approvalRecords', 'version']);
export const V1_REQUIREMENT_KEYS = Object.freeze(['schemaVersion', 'id', 'title', 'audience', 'language', 'mode', 'operations', 'sourcesDir', 'deliverable', 'rules']);
export const V1_DEFINITION_KEYS = Object.freeze(['schemaVersion', 'id', 'version', 'title', 'description', 'stages', 'commands']);
export const V1_STAGE_KEYS = Object.freeze(['id', 'kind', 'title', 'status', 'attempts', 'startedAt', 'completedAt', 'artifacts', 'lastChecks', 'lastSummary', 'instructions', 'gate', 'policy', 'confirms', 'onReject', 'question', 'contextArtifacts', 'artifacts']);

const LEGACY_TEMPLATE_FILES = Object.freeze([
  'requirement-trace.json',
  'coverage.json',
  'claims.json',
  'sources.json',
  'conflicts.json',
  'gaps.json',
  'checks.json',
  'verification.json',
  'approvals.json',
  'board.json',
  'commands.json',
  'artifacts.json',
  'reproductions.json',
]);

function err(code, message, details) {
  return new MaterialsError(code, { message, ...(details ? { details } : {}) });
}

/* -------------------------------------------------------------------------- */
/* v1 reading helpers                                                          */
/* -------------------------------------------------------------------------- */

export function v1RunDir(workspace, runId) {
  return path.join(resolveWorkspace(workspace), SRC_RUNS_DIR, runId);
}

/**
 * Read-only v1 view (same shape as runtime `buildV1View`). Used as an API
 * fallback when a v1 run lives only under `runs/<id>/` (legacy layout) —
 * `findRunDir` resolves `_dsh/runs` and configured run roots, not `runs/`.
 * Returns null when the id is not a v1 run.
 */
export async function readV1View(workspace, runId) {
  if (typeof runId !== 'string' || runId.length === 0) return null;
  const ws = resolveWorkspace(workspace);
  const runDir = v1RunDir(ws, runId);
  let state = null;
  try {
    state = JSON.parse(await readFile(path.join(runDir, RUN_PATHS.state), 'utf8'));
  } catch {
    return null;
  }
  if (!isV1State(state)) return null;
  return {
    ok: true,
    legacy: true,
    readOnly: true,
    migrationHint: `materials migrate --run ${runId}`,
    runId,
    schemaVersion: 1,
    status: state?.status ?? 'unknown',
    stages: Array.isArray(state?.stages) ? state.stages : [],
    currentStage: state?.currentStage ?? state?.currentStageId ?? null,
    approvalRecords: Array.isArray(state?.approvalRecords) ? state.approvalRecords : [],
    deliverable: state?.deliverable ?? null,
    runDir,
    text: `v1 run ${runId}：只读视图（不按 v2 语义解释）；写操作请先 materials migrate --run ${runId}`,
  };
}

/** Scan `runs/` for v1 runs (unreadable directories are reported, never hidden). */
export async function scanV1Runs(workspace, { run = null } = {}) {
  const ws = resolveWorkspace(workspace);
  const base = path.join(ws, SRC_RUNS_DIR);
  let entries = [];
  try {
    entries = await readdir(base, { withFileTypes: true });
  } catch {
    entries = [];
  }
  const out = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    if (run && entry.name !== run) continue;
    const runDir = path.join(base, entry.name);
    const stateFile = path.join(runDir, RUN_PATHS.state);
    let state = null;
    let stateText = null;
    let error = null;
    try {
      stateText = await readFile(stateFile, 'utf8');
      state = JSON.parse(stateText);
    } catch (e) {
      error = e?.code === 'ENOENT' ? 'state-missing' : `state-unreadable:${e?.message ?? String(e)}`;
    }
    if (error === 'state-missing') {
      // A non-run directory under runs/ is not a v1 run candidate.
      if (!(await pathExists(path.join(runDir, '00_intake')))) continue;
      out.push({ runId: entry.name, runDir, stateFile, v1: false, unreadable: true, issue: error, state: null, stateText: null });
      continue;
    }
    if (error) {
      out.push({ runId: entry.name, runDir, stateFile, v1: false, unreadable: true, issue: error, state: null, stateText: null });
      continue;
    }
    if (!isV1State(state)) {
      out.push({ runId: entry.name, runDir, stateFile, v1: false, unreadable: false, issue: null, state, stateText });
      continue;
    }
    out.push({ runId: entry.name, runDir, stateFile, v1: true, unreadable: false, issue: null, state, stateText });
  }
  out.sort((a, b) => String(a.runId).localeCompare(String(b.runId)));
  return out;
}

/** Read-only v1 view expansion used by migration planning/reporting. */
export async function readV1Snapshot(runDir) {
  const readMaybe = async (rel) => {
    try {
      return await readFile(path.join(runDir, ...rel.split('/')), 'utf8');
    } catch {
      return null;
    }
  };
  const stateText = await readMaybe(RUN_PATHS.state);
  const reqText = await readMaybe('00_intake/../.workflow/requirement.json');
  const defText = await readMaybe('.workflow/definition.json');
  const manifestText = await readMaybe('00_intake/manifest.jsonl');
  return { stateText, requirementText: reqText, definitionText: defText, manifestText };
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                     */
/* -------------------------------------------------------------------------- */

function tsSlug(iso) {
  return String(iso).replace(/[:.]/g, '-');
}

function shortHash(text, len = 6) {
  return hashText(String(text ?? '')).slice(0, len);
}

/** Sanitize a v1 run id into a legal req-id (lowercase, [a-z0-9-], 3..48). */
export function sanitizeRunId(raw) {
  let s = String(raw ?? '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '');
  if (s.length === 0) s = 'v1-run';
  if (s.length < 3) s = `v1-${s}`;
  if (s.length > 48) s = s.slice(0, 48).replace(/-+$/g, '');
  if (!isValidReqId(s)) s = `v1-${s}`.slice(0, 48).replace(/-+$/g, '');
  return s;
}

function occupancyOpts(ws) {
  return { workspace: ws };
}

/**
 * Choose a free target id: original id if legal+free, else sanitized, else
 * `<sanitized>-legacy`. A target run whose `migratedFrom.runId` matches the
 * source is treated as ours (skip/resume) rather than an occupancy conflict.
 */
export async function chooseTargetId({ ws, sourceRunId, sourceStateSha }) {
  const candidates = [];
  if (isValidReqId(sourceRunId)) candidates.push(sourceRunId);
  const base = sanitizeRunId(sourceRunId);
  if (!candidates.includes(base)) candidates.push(base);
  const legacy = `${base.slice(0, 41).replace(/-+$/g, '')}-legacy`;
  if (!candidates.includes(legacy)) candidates.push(legacy);
  for (const cand of candidates) {
    const runDir = defaultRunDir(ws, cand);
    let state = null;
    try {
      state = await readJsonIfExists(path.join(runDir, RUN_PATHS.state));
    } catch {
      state = null;
    }
    if (state && state.migratedFrom && state.migratedFrom.runId === sourceRunId) {
      return { targetId: cand, existing: true, sameSourceState: state.migratedFrom.stateSha256 === sourceStateSha, candidate: 'ours' };
    }
    const occ = await findReqIdOccupancy(cand, occupancyOpts(ws));
    if (occ.taken) continue;
    return { targetId: cand, existing: false, sameSourceState: null, candidate: 'free' };
  }
  return { targetId: null, existing: false, sameSourceState: null, candidate: 'conflict' };
}

function unknownKeys(value, known) {
  if (!isPlainObject(value)) return [];
  return Object.keys(value).filter((k) => !known.includes(k));
}

/* -------------------------------------------------------------------------- */
/* Mapping v1 → v2 legacy archive                                              */
/* -------------------------------------------------------------------------- */

function mapStages(v1state) {
  const stages = Array.isArray(v1state.stages) ? v1state.stages : [];
  return stages.map((s) => ({
    id: typeof s?.id === 'string' ? s.id : 'stage',
    kind: ['builtin-intake', 'work', 'approval', 'verify', 'render', 'builtin-publish'].includes(s?.kind) ? s.kind : 'work',
    title: typeof s?.title === 'string' ? s.title : (typeof s?.id === 'string' ? s.id : 'stage'),
    status: s?.status === 'done' ? 'done' : 'pending',
    attempts: Number.isInteger(s?.attempts) ? s.attempts : 0,
    startedAt: typeof s?.startedAt === 'string' ? s.startedAt : null,
    completedAt: typeof s?.completedAt === 'string' ? s.completedAt : null,
    artifacts: Array.isArray(s?.artifacts) ? s.artifacts : [],
    lastChecks: Array.isArray(s?.lastChecks) ? s.lastChecks : [],
    lastSummary: typeof s?.lastSummary === 'string' ? s.lastSummary : null,
    lastOutcome: null,
  }));
}

function mapApprovalRecords(v1state, v1def, now) {
  const defStages = new Map((v1def?.stages ?? []).map((s) => [s?.id, s]));
  const records = Array.isArray(v1state.approvalRecords) ? v1state.approvalRecords : [];
  const out = [];
  let seq = 0;
  for (const r of records) {
    if (!r || typeof r !== 'object') continue;
    seq += 1;
    const stageDef = defStages.get(r.stageId) ?? {};
    const gate = ['requirement', 'plan', 'final', 'custom', 'change'].includes(stageDef.gate)
      ? stageDef.gate
      : (r.stageId === 'approval' || stageDef.kind === 'approval' ? 'final' : 'custom');
    out.push({
      id: formatApprovalId(seq),
      stageId: typeof r.stageId === 'string' ? r.stageId : 'approval',
      gate,
      confirms: Array.isArray(stageDef.confirms) ? stageDef.confirms : [gate === 'custom' ? 'custom' : gate],
      decision: r.decision === 'reject' ? 'reject' : 'approve',
      decidedBy: 'human',
      actor: { sessionId: null, via: 'legacy' },
      question: typeof stageDef.question === 'string' ? stageDef.question : '',
      rawAnswer: typeof r.note === 'string' ? r.note : '',
      note: typeof r.note === 'string' ? r.note : '',
      at: typeof r.at === 'string' ? r.at : now,
      subjectHash: null,
      legacy: true,
    });
  }
  return out;
}

function buildLegacyRequirement({ targetId, v1req, sourceRunId, sourceReqSha, now }) {
  const deliverable = isPlainObject(v1req?.deliverable) ? v1req.deliverable : {};
  const format = deliverable.format ?? 'md';
  const file = typeof deliverable.file === 'string' ? path.basename(deliverable.file) : `deliverable.${format}`;
  return {
    schemaVersion: 2,
    kind: 'materials-workflow/requirement',
    id: targetId,
    title: typeof v1req?.title === 'string' && v1req.title.trim() ? v1req.title : targetId,
    mode: ['faithful', 'synthesize', 'expand'].includes(v1req?.mode) ? v1req.mode : 'faithful',
    operations: Array.isArray(v1req?.operations) ? [...v1req.operations] : ['understand', 'organize', 'digest'],
    deliverable: {
      format: typeof format === 'string' ? format : 'md',
      file,
      structure: Array.isArray(deliverable.structure) ? [...deliverable.structure] : [],
      minChars: Number.isInteger(deliverable.minChars) ? deliverable.minChars : 0,
      minBytes: Number.isInteger(deliverable.minBytes) ? deliverable.minBytes : 0,
      citationPolicy: 'none',
    },
    sources: { dirs: [typeof v1req?.sourcesDir === 'string' && v1req.sourcesDir ? v1req.sourcesDir : 'sources'] },
    acceptance: [],
    audience: typeof v1req?.audience === 'string' ? v1req.audience : '',
    language: typeof v1req?.language === 'string' && v1req.language ? v1req.language : 'zh-CN',
    depth: 'standard',
    granularity: 'standard',
    rules: isPlainObject(v1req?.rules) ? v1req.rules : { forbiddenPatterns: [] },
    migrated: true,
    legacy: {
      fromRunId: sourceRunId,
      sourceRequirementId: typeof v1req?.id === 'string' ? v1req.id : null,
      sourceRequirementSha256: sourceReqSha,
      note: 'v0.1 迁移归档需求；不可用于启动新 run（acceptance 为空、无 provenance）',
    },
    provenance: { legacy: 'v0.1-migrated' },
    revision: 1,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Build the v2 read-only legacy state (pure). `deliverable` is the published
 * deliverable record or null; `humanApproval` ∈ approved|none; `outcome` fields
 * are filled only for completed runs.
 */
export function buildLegacyState({
  targetId,
  sourceRunId,
  v1state,
  v1req,
  v1def,
  hashes,
  migratedAt,
  deliverable = null,
  humanApproval = 'none',
  sourceStateSha256,
  sourceRequirementSha256,
  sourceDefinitionSha256,
  now = null,
}) {
  const completed = v1state?.status === 'completed';
  const stages = mapStages(v1state);
  const firstNonDone = stages.findIndex((s) => s.status !== 'done');
  const currentStageIndex = completed ? stages.length : (firstNonDone === -1 ? stages.length : firstNonDone);
  const approvalRecords = mapApprovalRecords(v1state, v1def, migratedAt);
  const v1Deliverable = isPlainObject(v1state?.deliverable) ? v1state.deliverable : null;
  const outcome = completed
    ? {
      acceptanceMet: false,
      acceptance: { met: 0, partial: 0, unmet: 0 },
      gaps: 0,
      humanApproval,
      evidenceDir: `evidence/${targetId}`,
      verifiedAt: migratedAt,
      candidateSha256: deliverable?.sha256 ?? null,
      deliverableSha256: deliverable?.sha256 ?? null,
      acceptedGapIds: [],
      legacy: true,
    }
    : null;
  return {
    schemaVersion: 2,
    kind: 'materials-workflow/run',
    runId: targetId,
    requirementId: targetId,
    workflow: {
      id: typeof v1def?.id === 'string' ? v1def.id : (typeof v1state?.workflowId === 'string' ? v1state.workflowId : 'materials-v1'),
      version: typeof v1def?.version === 'string' ? v1def.version : (typeof v1state?.workflowVersion === 'string' ? v1state.workflowVersion : '1.0.0'),
      sha256: hashes?.definition ?? null,
    },
    preset: { id: 'legacy-v1', version: '0.1.0', sha256: null },
    hashes: {
      definition: hashes?.definition ?? null,
      preset: null,
      rubric: null,
      requirement: hashes?.requirement ?? null,
      manifest: hashes?.manifest ?? null,
      request: null,
      templatesSnapshot: null,
    },
    status: completed ? 'completed' : 'cancelled',
    revision: 1,
    createdAt: typeof v1state?.createdAt === 'string' ? v1state.createdAt : migratedAt,
    updatedAt: migratedAt,
    completedAt: completed ? (typeof v1state?.updatedAt === 'string' ? v1state.updatedAt : migratedAt) : null,
    currentStageIndex,
    stages,
    deliverable,
    approvalRecords,
    confirmations: {
      requirement: { status: 'pending' },
      plan: { status: 'pending' },
      final: { status: 'pending' },
    },
    reconfirm: null,
    changeRecords: [],
    ownerSessionId: null,
    ownershipHistory: [],
    actors: { producerSessionIds: [], verifierSessionIds: [] },
    budget: { maxWallMs: 0, maxSubagents: 0, startedAt: null, softExceeded: false },
    outcome,
    dataRevisions: { coverage: 0, board: 0, evidence: 0 },
    startRequest: null,
    migratedFrom: {
      runId: sourceRunId,
      stateSha256: sourceStateSha256,
      requirementSha256: sourceRequirementSha256,
      definitionSha256: sourceDefinitionSha256 ?? null,
      legacyPath: `${SRC_RUNS_DIR}/${sourceRunId}`,
      migratedAt,
      v1Status: v1state?.status ?? null,
      v1Deliverable: v1Deliverable ? { path: v1Deliverable.path ?? null, format: v1Deliverable.format ?? null, sha256: v1Deliverable.sha256 ?? null } : null,
    },
    legacy: true,
    readOnly: true,
    ...(completed ? { cancelReason: null } : { cancelReason: 'migrated-from-v1' }),
  };
}

/* -------------------------------------------------------------------------- */
/* Legacy proof pack                                                           */
/* -------------------------------------------------------------------------- */

function legacyReportMarkdown({ targetId, sourceRunId, state, v1state, v1def, legacyFiles, deliverable, unsupported, generatedAt }) {
  const lines = [];
  lines.push(`# 证明报告（v0.1 迁移归档）：${targetId}`);
  lines.push('');
  lines.push(`> **警示**：${LEGACY_WARNING}`);
  lines.push('');
  lines.push(`- runId：${targetId}（源 v0.1 run：${sourceRunId}）`);
  lines.push(`- 流程 / 预设：${state.workflow?.id ?? '?'}@${state.workflow?.version ?? '?'} / legacy-v1@0.1.0（v0.1 快照）`);
  lines.push(`- 生成时间：${generatedAt}；证据状态：**legacy**；generatedFromRevision：${state.revision}`);
  lines.push(`- humanApproval：**${state.outcome?.humanApproval ?? 'none'}**（由 v0.1 approvalRecords 映射，无 v0.2 subjectHash 绑定）`);
  lines.push('- 本归档仅保留 v0.1 历史记录；**未经 v0.2 独立验证、覆盖账本、RTM、claims 校验与 clean 闸门**，不得当作 v0.2 已核实交付物。');
  lines.push('');
  lines.push('## 1. 交付物');
  lines.push('');
  if (deliverable) {
    lines.push(`- 归档发布路径：deliverables/${targetId}/${deliverable.file}（${deliverable.bytes} 字节，${deliverable.format}）`);
    lines.push(`- sha256：\`${deliverable.sha256}\``);
  } else {
    lines.push('- 未发布交付物（v1 未完成、交付物缺失或格式不受 v0.2 支持；详见迁移报告 unsupported 项）。');
  }
  if (unsupported.length > 0) {
    lines.push('');
    lines.push('### 未发布/不支持项');
    lines.push('');
    for (const u of unsupported) lines.push(`- ${u.code}：${u.detail}`);
  }
  lines.push('');
  lines.push('## 2. v0.1 阶段与检查（历史）');
  lines.push('');
  lines.push('| 阶段 | kind | 状态 | attempts | 摘要 |');
  lines.push('|---|---|---|---|---|');
  for (const s of state.stages ?? []) lines.push(`| ${s.id} | ${s.kind} | ${s.status} | ${s.attempts ?? 0} | ${String(s.lastSummary ?? '').replace(/\|/g, '\\|')} |`);
  lines.push('');
  lines.push('## 3. v0.1 审批记录（历史，human-attested 无 subject 绑定）');
  lines.push('');
  if ((state.approvalRecords ?? []).length === 0) lines.push('- （无）');
  for (const a of state.approvalRecords ?? []) lines.push(`- ${a.id}：stage=${a.stageId} gate=${a.gate} decision=${a.decision} at=${a.at} note=${a.note || '（无）'}`);
  lines.push('');
  lines.push('## 4. v0.2 校验状态');
  lines.push('');
  lines.push('- 覆盖账本：未执行（legacy 归档无 units/coverage）。');
  lines.push('- 追踪矩阵 / final-map / clean / 独立验证 / rubric：未执行（v0.1 无对应产物）。');
  lines.push('- 结论为 `legacy`，不是 `engine-verified` 的 v0.2 合规证明；原 v0.1 `VERIFICATION.json`/`VERIFY.md` 原样保存在 `legacy/`。');
  lines.push('');
  lines.push('## 5. 原始文件（legacy/）');
  lines.push('');
  if (legacyFiles.length === 0) lines.push('- （无）');
  for (const f of legacyFiles) lines.push(`- legacy/${f.path}（${f.bytes} 字节，sha256 \`${f.sha256}\`）`);
  lines.push('');
  lines.push('## 6. 复跑与限制');
  lines.push('');
  lines.push('- 本归档不支持 v0.2 复跑/重验；`evidence verify --deep` 对 legacy 归档跳过复跑（仅校验哈希/清单/交付物一致性）。');
  lines.push('- 语义结论来自 v0.1 历史记录，未知且不可核实；v1 `runs/` 原目录保持不变。');
  lines.push('');
  return lines.join('\n');
}

/** Build the legacy proof pack in memory: `{files:[{path,text,bytes,sha256,provenance}], manifest}`. */
export function buildLegacyEvidence({
  targetId,
  sourceRunId,
  state,
  requirement,
  v1state,
  v1def,
  manifestEntries,
  legacyFiles = [],
  unsupported = [],
  generatedAt,
}) {
  const deliverable = state.deliverable ?? null;
  const humanApproval = state.outcome?.humanApproval ?? 'none';
  const files = [];
  const addJson = (name, value, provenance) => {
    const text = jsonText(value);
    files.push({ path: name, text, bytes: Buffer.byteLength(text, 'utf8'), sha256: hashText(text), provenance });
  };
  const approvalRecords = state.approvalRecords ?? [];
  addJson('requirement-trace.json', {
    schemaVersion: 2, kind: 'materials-workflow/requirement-trace', runId: targetId, legacy: true,
    source: null, isFinal: false,
    acceptance: { met: 0, partial: 0, unmet: 0, total: 0, metAll: false },
    rows: [],
    note: 'v0.1 迁移归档：无 v0.2 RTM/acceptance；不主张任何验收已满足。',
    provenance: { rowTextAndEvidence: 'not-applicable (legacy)', locationsAndRefs: 'not-applicable (legacy)' },
  }, 'legacy-archive');
  addJson('coverage.json', {
    schemaVersion: 2, kind: 'materials-workflow/coverage', runId: targetId, legacy: true,
    revision: 0, unitTypes: {}, units: [],
    stats: { total: 0, pending: 0, used: 0, cited: 0, uncertain: 0, failed: 0, excluded: 0, covered: 0 },
    note: 'v0.1 迁移归档：v0.1 无覆盖账本，未枚举单元；不代表已覆盖。',
  }, 'legacy-archive');
  addJson('claims.json', {
    schemaVersion: 2, kind: 'materials-workflow/claims', runId: targetId, legacy: true,
    claims: [], stats: { total: 0, key: 0, singleSource: [], byLabel: {} },
    note: 'v0.1 迁移归档：无 claims.jsonl；未做锚点/引文校验。',
    provenance: { textAndLabels: 'not-applicable (legacy)', anchorsAndQuotes: 'not-applicable (legacy)' },
  }, 'legacy-archive');
  addJson('sources.json', {
    schemaVersion: 2, kind: 'materials-workflow/sources', runId: targetId, legacy: true,
    manifest: manifestEntries,
    extraction: [], authority: null, skipped: [],
    hashes: { manifest: state.hashes?.manifest ?? null, requirement: state.hashes?.requirement ?? null },
    note: 'v0.1 迁移归档：manifest 原样保留；extraction index 未迁移。',
    provenance: { hashesAndIndex: 'engine-verified (v1 manifest hash copied)', skillExtractionTools: 'not-applicable (legacy)' },
  }, 'legacy-archive');
  addJson('conflicts.json', {
    schemaVersion: 2, kind: 'materials-workflow/conflicts', runId: targetId, legacy: true,
    conflicts: [], stats: { total: 0, resolved: 0, open: 0 },
    note: 'v0.1 迁移归档：无冲突台账；未做冲突裁定校验。',
  }, 'legacy-archive');
  addJson('gaps.json', {
    schemaVersion: 2, kind: 'materials-workflow/gaps', runId: targetId, legacy: true,
    gaps: [], stats: { total: 0, open: 0, accepted: 0, resolved: 0 },
    note: 'v0.1 迁移归档：未建立缺口台账；不主张无缺口。',
  }, 'legacy-archive');
  addJson('checks.json', {
    schemaVersion: 2, kind: 'materials-workflow/checks', runId: targetId, legacy: true,
    stages: (state.stages ?? []).map((s) => ({ stageId: s.id, kind: s.kind, status: s.status, attempts: s.attempts, lastChecks: s.lastChecks ?? [], lastSummary: s.lastSummary ?? null })),
    attempts: [],
    note: 'v0.1 迁移归档：v1 检查结果仅供参考（历史），未由 v0.2 引擎重算。',
    provenance: { legacyChecks: 'legacy-archive', engineRecompute: 'not-performed' },
  }, 'legacy-archive');
  addJson('verification.json', {
    schemaVersion: 2, kind: 'materials-workflow/verification', runId: targetId, legacy: true,
    tasks: [], keyClaims: [], acceptance: [], findings: [], rubric: null,
    independence: { producerSessionIds: [], verifierSessionIds: [], disjoint: true, note: 'v0.1 无独立验证；非 v0.2 验证' },
    modelInheritance: 'configured-not-verified',
    note: 'v0.1 迁移归档：未经 v0.2 独立验证。',
  }, 'legacy-archive');
  addJson('approvals.json', {
    schemaVersion: 2, kind: 'materials-workflow/approvals', runId: targetId, legacy: true,
    humanApproval,
    records: approvalRecords,
    confirmations: state.confirmations ?? null,
    ownershipHistory: [],
    provenance: { legacyApprovals: 'legacy-archive (v0.1 human approvals, no subject binding)', userQuestionsRecords: 'not-applicable (legacy)' },
  }, 'legacy-archive');
  addJson('board.json', {
    schemaVersion: 2, kind: 'materials-workflow/board', runId: targetId, legacy: true,
    revision: 0, scopeHash: null, nextTaskOrdinal: 1, nextVerifyOrdinal: 1, tasks: [], history: [],
    note: 'v0.1 迁移归档：v0.1 无持久任务板。',
  }, 'legacy-archive');
  addJson('commands.json', {
    schemaVersion: 2, kind: 'materials-workflow/commands', runId: targetId, legacy: true,
    preflight: null, validators: [], render: [], extraction: [],
    note: 'v0.1 迁移归档：未记录 v0.2 工具/命令证据。',
    provenance: { argvExitCodeHashes: 'not-applicable (legacy)', validatorScopeAndVerdict: 'not-applicable (legacy)' },
  }, 'legacy-archive');
  addJson('artifacts.json', {
    schemaVersion: 2, kind: 'materials-workflow/artifacts', runId: targetId, legacy: true,
    candidate: null,
    deliverable: deliverable ? { ...deliverable, path: `deliverables/${targetId}/${deliverable.file}` } : null,
    candidateMatchesDeliverable: null,
    sidecarSha256: null, traceabilityFinalSha256: null, finalMapSha256: null, renderSha256: null,
    draftSha256: null, claimsSha256: null, verificationReportSha256: null,
    render: null, hashes: state.hashes ?? {},
    note: 'v0.1 迁移归档：deliverable 为 v1 交付物原样复制（如发布）；candidate/sidecar/final-map 不适用。',
    provenance: 'legacy-archive',
  }, 'legacy-archive');
  addJson('reproductions.json', {
    schemaVersion: 2, kind: 'materials-workflow/reproductions', runId: targetId, legacy: true,
    reproductions: [], knownDrift: [],
    note: 'SEMANTIC_SUPPORT_IS_NOT_PROVEN_BY_ENGINE：legacy 归档不复跑（v0.2 does not re-verify v1 runs）。',
    provenance: 'legacy-archive',
  }, 'legacy-archive');
  const md = legacyReportMarkdown({ targetId, sourceRunId, state, v1state, v1def, legacyFiles, deliverable, unsupported, generatedAt });
  const html = renderReportHtml(md, { title: `证明报告（v0.1 迁移归档）：${targetId}` });
  for (const [name, text] of [['report.md', md], ['report.html', html]]) {
    files.push({ path: name, text, bytes: Buffer.byteLength(text, 'utf8'), sha256: hashText(text), provenance: 'legacy-archive' });
  }
  const manifest = {
    schemaVersion: 2,
    kind: 'materials-workflow/proof-pack',
    reqId: targetId,
    runId: targetId,
    status: LEGACY_EVIDENCE_STATUS,
    generatedAt,
    generatedFromRevision: state.revision,
    dataRevisions: { coverage: 0, board: 0 },
    workflow: { id: state.workflow?.id ?? null, version: state.workflow?.version ?? null, sha256: state.hashes?.definition ?? null, scope: null, path: null },
    preset: { id: 'legacy-v1', version: '0.1.0', sha256: null },
    rubric: null,
    requirementSha256: state.hashes?.requirement ?? null,
    sourcesManifestSha256: state.hashes?.manifest ?? null,
    deliverable: deliverable ? { path: `deliverables/${targetId}/${deliverable.file}`, file: deliverable.file, bytes: deliverable.bytes, sha256: deliverable.sha256, format: deliverable.format } : null,
    candidate: null,
    humanApproval,
    acceptance: { met: 0, partial: 0, unmet: 0, metAll: false },
    gaps: { open: 0, accepted: 0, resolved: 0 },
    evidenceFiles: [],
    tool: { name: 'dsh-materials-workflow', version: '0.2.0' },
    dsh: { version: null },
    node: process.version,
    sealedAt: state.status === 'completed' ? generatedAt : null,
    legacy: {
      sourceRunId,
      legacyPath: `${SRC_RUNS_DIR}/${sourceRunId}`,
      warning: LEGACY_WARNING,
      migratedAt: generatedAt,
      sourceStateSha256: state.migratedFrom?.stateSha256 ?? null,
      sourceRequirementSha256: state.migratedFrom?.requirementSha256 ?? null,
      unsupported: unsupported.map((u) => ({ code: u.code, detail: u.detail })),
      files: legacyFiles.map((f) => ({ path: `legacy/${f.path}`, bytes: f.bytes, sha256: f.sha256 })),
      notPerformed: ['coverage', 'rtm', 'claims-sources', 'conflicts-adjudicated', 'clean-deliverable', 'independent-verification', 'rubric', 'tla'],
    },
    migration: { sourceRunId, targetId, migratedAt: generatedAt, toolVersion: '0.2.0' },
  };
  // Legacy copies are included in evidenceFiles (manifest last, covering all).
  for (const lf of legacyFiles) {
    files.push({ path: `legacy/${lf.path}`, text: lf.text, bytes: lf.bytes, sha256: lf.sha256, provenance: 'legacy-archive (byte-for-byte v0.1 copy)' });
  }
  manifest.evidenceFiles = files.map((f) => ({ path: f.path, bytes: f.bytes, sha256: f.sha256, provenance: f.provenance }));
  return { files, manifest, manifestText: jsonText(manifest), reportMd: md, reportHtml: html };
}

/* -------------------------------------------------------------------------- */
/* Migration execution                                                         */
/* -------------------------------------------------------------------------- */

async function collectLegacyFiles(runDir, v1state, rawReq, rawDef) {
  const out = [];
  const tryAdd = async (name, rels) => {
    for (const rel of rels) {
      try {
        // eslint-disable-next-line no-await-in-loop
        const buf = await readFile(path.join(runDir, ...rel.split('/')));
        out.push({ path: name, text: buf.toString('utf8'), bytes: buf.length, sha256: hashText(buf) });
        return true;
      } catch { /* try next candidate */ }
    }
    return false;
  };
  if (v1state) await tryAdd('state.v1.json', [RUN_PATHS.state]);
  if (rawReq !== null) {
    const bytes = Buffer.from(rawReq, 'utf8');
    out.push({ path: 'requirement.v1.json', text: rawReq, bytes: bytes.length, sha256: hashText(bytes) });
  }
  if (rawDef !== null) {
    const bytes = Buffer.from(rawDef, 'utf8');
    out.push({ path: 'definition.v1.json', text: rawDef, bytes: bytes.length, sha256: hashText(bytes) });
  }
  await tryAdd('VERIFICATION.json', ['.workflow/VERIFICATION.json', '50_final/VERIFICATION.json']);
  await tryAdd('VERIFY.md', ['50_final/VERIFY.md', 'VERIFY.md']);
  return out;
}

async function readIfExists(abs) {
  try {
    return await readFile(abs, 'utf8');
  } catch {
    return null;
  }
}

async function buildPlan({ ws, entry, now }) {
  const { runId, runDir, state: v1state, stateText } = entry;
  if (!v1state) {
    return { status: 'unreadable', sourceRunId: runId, targetId: null, issue: { code: 'RUN_UNREADABLE', message: `v1 state 无法读取：${entry.issue ?? 'unknown'}` } };
  }
  const rawReqText = await readIfExists(path.join(runDir, '.workflow', 'requirement.json'));
  const rawDefText = await readIfExists(path.join(runDir, '.workflow', 'definition.json'));
  const manifestText = await readIfExists(path.join(runDir, '00_intake', 'manifest.jsonl'));
  let v1req = null;
  let v1def = null;
  const issues = [];
  try { v1req = rawReqText ? JSON.parse(rawReqText) : null; } catch { issues.push({ code: 'REQUIREMENT_UNREADABLE', message: 'v1 requirement.json 无法解析；以空需求映射' }); }
  try { v1def = rawDefText ? JSON.parse(rawDefText) : null; } catch { issues.push({ code: 'DEFINITION_UNREADABLE', message: 'v1 definition.json 无法解析；以空定义映射' }); }
  const stateSha = hashText(stateText ?? '');
  const target = await chooseTargetId({ ws, sourceRunId: runId, sourceStateSha: stateSha });
  if (!target.targetId) {
    return { status: 'conflict', sourceRunId: runId, targetId: null, issues: [{ code: 'MIGRATION_CONFLICT', message: `目标 id 均被占用，不覆盖既有 run/requirements/deliverables/evidence：${runId}` }], sourceStateSha256: stateSha };
  }
  const targetId = target.targetId;
  const v1Deliverable = isPlainObject(v1state.deliverable) ? v1state.deliverable : null;
  const fmt = typeof v1Deliverable?.format === 'string' ? v1Deliverable.format : null;
  const unsupported = [];
  let deliverableSource = null;
  let willPublish = false;
  if (v1state.status === 'completed') {
    if (!v1Deliverable || typeof v1Deliverable.path !== 'string') {
      unsupported.push({ code: 'DELIVERABLE_MISSING', detail: 'v1 completed run 没有交付物记录；不发布交付物' });
    } else if (!SUPPORTED_DELIVERABLE_FORMATS.includes(fmt)) {
      unsupported.push({ code: 'DELIVERABLE_FORMAT_UNSUPPORTED', detail: `v1 交付物格式 ${String(fmt)} 不受 v0.2 支持（支持 md/docx/pptx/pdf/html）；仅归档不发布` });
    } else if (!v1Deliverable.path.replace(/\\/g, '/').startsWith('50_final/')) {
      unsupported.push({ code: 'DELIVERABLE_OUTSIDE_50_FINAL', detail: `v1 deliverable.file=${v1Deliverable.path} 不在 50_final/ 下；仅归档不发布` });
    } else {
      const abs = path.join(runDir, ...v1Deliverable.path.replace(/\\/g, '/').split('/'));
      try {
        // eslint-disable-next-line no-await-in-loop
        const st = await stat(abs);
        if (st.isFile() && st.size > 0) {
          // eslint-disable-next-line no-await-in-loop
          const sha = await hashFile(abs);
          deliverableSource = { abs, basename: path.basename(v1Deliverable.path.replace(/\\/g, '/')), bytes: st.size, sha256: sha, format: fmt };
          willPublish = true;
        } else {
          unsupported.push({ code: 'DELIVERABLE_EMPTY', detail: `v1 交付物为空或不是普通文件：${v1Deliverable.path}；不发布` });
        }
      } catch {
        unsupported.push({ code: 'DELIVERABLE_MISSING', detail: `v1 交付物文件不存在：${v1Deliverable.path}；不发布` });
      }
    }
  }
  const unknownFields = [];
  const stUnk = unknownKeys(v1state, V1_STATE_KEYS);
  if (stUnk.length > 0) unknownFields.push({ file: 'runs/<id>/.workflow/state.json', fields: stUnk });
  if (v1req) { const r = unknownKeys(v1req, V1_REQUIREMENT_KEYS); if (r.length > 0) unknownFields.push({ file: 'runs/<id>/.workflow/requirement.json', fields: r }); }
  if (v1def) { const d = unknownKeys(v1def, V1_DEFINITION_KEYS); if (d.length > 0) unknownFields.push({ file: 'runs/<id>/.workflow/definition.json', fields: d }); }
  return {
    status: 'planned',
    sourceRunId: runId,
    targetId,
    targetExisting: target.existing,
    sameSourceState: target.sameSourceState,
    sourceStateSha256: stateSha,
    sourceRequirementSha256: rawReqText !== null ? hashText(rawReqText) : null,
    sourceDefinitionSha256: rawDefText !== null ? hashText(rawDefText) : null,
    deliverableSource,
    willPublish,
    deliverableNotPublished: !willPublish && v1state.status === 'completed' ? (unsupported[0]?.code ?? 'not-published') : null,
    unsupported,
    unknownFields,
    issues,
    v1state,
    v1req: v1req ?? {},
    v1def: v1def ?? {},
    rawReqText,
    rawDefText,
    manifestText,
    manifestEntries: manifestText ? manifestText.split('\n').filter((l) => l.trim()).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : [],
    legacyFiles: await collectLegacyFiles(runDir, v1state, rawReqText, rawDefText),
    now,
  };
}

async function fileShaOrNull(abs) {
  try {
    return await hashFile(abs);
  } catch {
    return null;
  }
}

/** Check whether a migrated target is complete (for idempotent skip/resume). */
async function targetStatus({ ws, plan, now }) {
  const targetId = plan.targetId;
  const targetRunDir = defaultRunDir(ws, targetId);
  const stateFile = path.join(targetRunDir, RUN_PATHS.state);
  let state = null;
  try { state = await readJsonIfExists(stateFile); } catch { state = null; }
  if (!state) return { ours: false, complete: false };
  if (!(state.migratedFrom && state.migratedFrom.runId === plan.sourceRunId)) return { ours: false, complete: false };
  if (state.migratedFrom.stateSha256 !== plan.sourceStateSha256) return { ours: true, changed: true, complete: false };
  const checks = {};
  checks.requirements = (await fileShaOrNull(path.join(ws, 'requirements', `${targetId}.json`))) === state.hashes?.requirement;
  checks.snapshot = (await fileShaOrNull(path.join(targetRunDir, RUN_PATHS.requirementSnapshot))) === state.hashes?.requirement;
  checks.evidence = Boolean((await fileShaOrNull(path.join(ws, 'evidence', targetId, 'manifest.json'))) && state.hashes?.definition);
  if (state.status === 'completed' && state.deliverable) {
    const dir = path.join(ws, 'deliverables', targetId);
    let files = [];
    try { files = (await readdir(dir)).filter((n) => !n.startsWith('.')); } catch { files = []; }
    checks.deliverables = files.length === 1 && files[0] === state.deliverable.file && (await fileShaOrNull(path.join(dir, state.deliverable.file))) === state.deliverable.sha256;
  } else checks.deliverables = true;
  checks.migration = await pathExists(path.join(targetRunDir, 'migration.json'));
  return { ours: true, changed: false, complete: Object.values(checks).every(Boolean), checks, targetRunDir };
}

async function writeLegacyTarget({ ws, plan, now }) {
  const targetId = plan.targetId;
  const targetRunDir = defaultRunDir(ws, targetId);
  const stagingDir = path.join(defaultRunsDir(ws), `.tmp-migrate-${targetId}-${randomBytes(4).toString('hex')}`);
  const v1state = plan.v1state;
  const v1req = plan.v1req;
  const v1def = plan.v1def;
  const requirement = buildLegacyRequirement({ targetId, v1req, sourceRunId: plan.sourceRunId, sourceReqSha: plan.sourceRequirementSha256, now });
  const requirementText = jsonText(requirement);
  const requirementSha = hashText(requirementText);
  // Definition snapshot: v1 definition raw + legacy marker (raw copy kept too).
  const definitionSnapshot = { ...(isPlainObject(v1def) ? v1def : {}), legacy: true, legacySourceRunId: plan.sourceRunId };
  const definitionText = jsonText(definitionSnapshot);
  const definitionSha = hashText(definitionText);
  const manifestSha = plan.manifestText !== null ? hashText(plan.manifestText) : null;
  const deliverableSource = plan.deliverableSource;
  const deliverable = deliverableSource
    ? { file: deliverableSource.basename, path: `deliverables/${targetId}/${deliverableSource.basename}`, bytes: deliverableSource.bytes, sha256: deliverableSource.sha256, format: deliverableSource.format }
    : null;
  const humanApproval = v1state.status === 'completed'
    ? (Array.isArray(v1state.approvalRecords) && v1state.approvalRecords.some((r) => r && r.decision === 'approve') ? 'approved' : 'none')
    : 'none';
  const state = buildLegacyState({
    targetId, sourceRunId: plan.sourceRunId, v1state, v1req, v1def,
    hashes: { requirement: requirementSha, definition: definitionSha, manifest: manifestSha },
    migratedAt: now,
    deliverable,
    humanApproval,
    sourceStateSha256: plan.sourceStateSha256,
    sourceRequirementSha256: plan.sourceRequirementSha256,
    sourceDefinitionSha256: plan.sourceDefinitionSha256,
    now,
  });
  const migrationInfo = {
    schemaVersion: 2,
    kind: MIGRATION_KIND,
    runId: targetId,
    sourceRunId: plan.sourceRunId,
    stateSha256: plan.sourceStateSha256,
    requirementSha256: plan.sourceRequirementSha256,
    definitionSha256: plan.sourceDefinitionSha256,
    migratedAt: now,
    deliverablePublished: Boolean(deliverable),
    deliverableNotPublished: deliverable ? null : plan.deliverableNotPublished,
    unsupported: plan.unsupported,
    unknownFields: plan.unknownFields,
    legacyFiles: plan.legacyFiles.map((f) => ({ path: `legacy/${f.path}`, bytes: f.bytes, sha256: f.sha256 })),
  };

  // ---- 1) staging run dir ----
  const wfDir = path.join(stagingDir, '.workflow');
  await writeFileAtomic(path.join(wfDir, 'state.json'), jsonText(state));
  await writeFileAtomic(path.join(wfDir, 'definition.json'), definitionText);
  await writeFileAtomic(path.join(wfDir, 'requirement.json'), requirementText);
  for (const lf of plan.legacyFiles) {
    // eslint-disable-next-line no-await-in-loop
    await writeFileAtomic(path.join(wfDir, `legacy-${lf.path}`), lf.text);
  }
  await writeFileAtomic(path.join(stagingDir, 'migration.json'), jsonText(migrationInfo));
  // ---- 2) rename staging → target (atomic) ----
  await rm(targetRunDir, { recursive: true, force: true });
  await (await import('node:fs/promises')).rename(stagingDir, targetRunDir);

  // ---- 3) deliverables (only supported + completed; single file) ----
  const deliverablesDir = path.join(ws, 'deliverables', targetId);
  if (deliverable && deliverableSource) {
    await rm(deliverablesDir, { recursive: true, force: true });
    await writeFileAtomic(path.join(deliverablesDir, deliverable.file), await readFile(deliverableSource.abs));
  } else {
    // Never create deliverables/ for unpublished/legacy runs; if a stale dir
    // exists from an interrupted previous attempt, remove only when target is ours.
    if (await pathExists(deliverablesDir)) await rm(deliverablesDir, { recursive: true, force: true });
  }
  // ---- 4) requirements/<target>.json (legacy, non-startable) ----
  await writeJsonAtomic(path.join(ws, 'requirements', `${targetId}.json`), requirement);
  // ---- 5) legacy evidence pack (manifest last) ----
  const evidenceDir = path.join(ws, 'evidence', targetId);
  const built = buildLegacyEvidence({
    targetId, sourceRunId: plan.sourceRunId, state, requirement,
    v1state, v1def, manifestEntries: plan.manifestEntries,
    legacyFiles: plan.legacyFiles, unsupported: plan.unsupported, generatedAt: now,
  });
  await rm(evidenceDir, { recursive: true, force: true });
  for (const f of built.files) {
    // eslint-disable-next-line no-await-in-loop
    await writeFileAtomic(path.join(evidenceDir, ...f.path.split('/')), f.text);
  }
  await writeFileAtomic(path.join(evidenceDir, 'manifest.json'), built.manifestText);
  return { state, requirement, deliverable, built, evidenceDir, targetRunDir };
}

/**
 * Migrate v1 runs into read-only v2 legacy archives (§4.9.2).
 * Never modifies `runs/`; never overwrites an existing non-migration target.
 *
 * @param {string} workspace
 * @param {{run?: string, dryRun?: boolean, clock?: () => Date}} [opts]
 * @returns {Promise<object>} migration report
 */
export async function migrateRuns(workspace, opts = {}) {
  if (!isPlainObject(opts)) throw err('INVALID_ARGUMENT', 'migrateRuns 的 opts 必须是对象');
  const dryRun = opts.dryRun === true;
  const runFilter = typeof opts.run === 'string' && opts.run.length > 0 ? opts.run : null;
  const ws = resolveWorkspace(workspace);
  const clock = opts.clock;
  const now = nowIso(clock);
  const workDir = path.join(ws, '_dsh');

  const execute = async () => {
    const entries = await scanV1Runs(ws, { run: runFilter });
    const report = {
      schemaVersion: 2,
      kind: MIGRATION_REPORT_KIND,
      generatedAt: now,
      dryRun,
      workspace: ws,
      v1SourceDir: SRC_RUNS_DIR,
      runs: [],
      summary: { migrated: 0, resumed: 0, skipped: 0, planned: 0, conflicts: 0, unreadable: 0, unsupported: 0, unknownFieldFiles: 0 },
      issues: [],
    };
    // Clean orphan staging dirs from interrupted migrations (only our prefix).
    if (!dryRun) {
      try {
        const runsDir = defaultRunsDir(ws);
        const dirs = await readdir(runsDir, { withFileTypes: true });
        for (const d of dirs) {
          if (d.isDirectory() && d.name.startsWith('.tmp-migrate-')) {
            // eslint-disable-next-line no-await-in-loop
            await rm(path.join(runsDir, d.name), { recursive: true, force: true });
            report.issues.push({ code: 'STAGING_ORPHAN_CLEANED', detail: d.name });
          }
        }
      } catch { /* no runs dir yet */ }
    }
    for (const entry of entries) {
      if (!entry.v1) {
        if (entry.unreadable) {
          report.runs.push({ sourceRunId: entry.runId, status: 'unreadable', issue: { code: 'RUN_UNREADABLE', message: entry.issue } });
          report.summary.unreadable += 1;
        }
        continue;
      }
      let plan;
      try {
        // eslint-disable-next-line no-await-in-loop
        plan = await buildPlan({ ws, entry, now });
      } catch (e) {
        report.runs.push({ sourceRunId: entry.runId, status: 'unreadable', issue: { code: 'MIGRATION_FAILED', message: e?.message ?? String(e) } });
        report.summary.unreadable += 1;
        continue;
      }
      if (plan.status === 'unreadable') {
        report.runs.push({ sourceRunId: plan.sourceRunId, status: 'unreadable', issue: plan.issue });
        report.summary.unreadable += 1;
        continue;
      }
      if (plan.status === 'conflict') {
        report.runs.push({ sourceRunId: plan.sourceRunId, targetId: null, status: 'conflict', issues: plan.issues, sourceStateSha256: plan.sourceStateSha256 });
        report.summary.conflicts += 1;
        for (const i of plan.issues) report.issues.push({ sourceRunId: plan.sourceRunId, ...i });
        continue;
      }
      const baseRow = {
        sourceRunId: plan.sourceRunId,
        targetId: plan.targetId,
        sourceStateSha256: plan.sourceStateSha256,
        sourceRequirementSha256: plan.sourceRequirementSha256,
        deliverablePublished: false,
        deliverableNotPublished: plan.deliverableNotPublished,
        unsupported: plan.unsupported,
        unknownFields: plan.unknownFields,
        issues: plan.issues,
      };
      if (plan.unsupported.length > 0) report.summary.unsupported += 1;
      if (plan.unknownFields.length > 0) report.summary.unknownFieldFiles += plan.unknownFields.length;
      if (dryRun) {
        const existing = plan.targetExisting ? await targetStatus({ ws, plan, now }) : null;
        report.runs.push({ ...baseRow, status: 'planned', targetExisting: plan.targetExisting, wouldResume: Boolean(existing && existing.ours && !existing.complete), wouldSkip: Boolean(existing && existing.ours && existing.complete), deliverablePublished: Boolean(plan.deliverableSource) });
        report.summary.planned += 1;
        continue;
      }
      if (plan.targetExisting) {
        // eslint-disable-next-line no-await-in-loop
        const existing = await targetStatus({ ws, plan, now });
        // eslint-disable-next-line no-await-in-loop
        const state = await readJsonIfExists(path.join(defaultRunDir(ws, plan.targetId), RUN_PATHS.state)).catch(() => null);
        if (existing.ours && existing.changed) {
          const row = { ...baseRow, status: 'conflict', issues: [...plan.issues, { code: 'MIGRATION_SOURCE_CHANGED', message: '目标 run 已由本源迁移，但源 v1 state 哈希已变化（不覆盖既有迁移）；请人工审查' }] };
          report.runs.push(row);
          report.summary.conflicts += 1;
          report.issues.push({ sourceRunId: plan.sourceRunId, code: 'MIGRATION_SOURCE_CHANGED' });
          continue;
        }
        if (existing.ours && existing.complete) {
          // An "already migrated" target is only skipped after its legacy
          // proof pack verifies; corrupt evidence must surface as a conflict
          // (never silently skip a broken archive).
          // eslint-disable-next-line no-await-in-loop
          const targetRunDir = defaultRunDir(ws, plan.targetId);
          // eslint-disable-next-line no-await-in-loop
          const targetReq = await readJsonIfExists(path.join(targetRunDir, RUN_PATHS.requirementSnapshot)).catch(() => null);
          // eslint-disable-next-line no-await-in-loop
          const targetLayout = await layoutForRun(ws, plan.targetId, { requirement: targetReq ?? undefined });
          // eslint-disable-next-line no-await-in-loop
          const evCheck = await verifyLegacyEvidence({ workspace: ws, runId: plan.targetId, state, runDir: targetRunDir, layout: targetLayout, requirement: targetReq });
          if (!evCheck.ok) {
            const issues = [...plan.issues, { code: 'MIGRATION_TARGET_EVIDENCE_CORRUPT', message: `既有迁移归档证据校验失败：${(evCheck.issues ?? []).slice(0, 3).map((i) => `${i.file}:${i.reason}`).join('; ')}` }];
            report.runs.push({ ...baseRow, status: 'conflict', issues });
            report.summary.conflicts += 1;
            report.issues.push({ sourceRunId: plan.sourceRunId, code: 'MIGRATION_TARGET_EVIDENCE_CORRUPT' });
            continue;
          }
          report.runs.push({ ...baseRow, status: 'skipped', reason: 'already-migrated', deliverablePublished: Boolean(state?.deliverable), targetStateStatus: state?.status ?? null });
          report.summary.skipped += 1;
          continue;
        }
      }
      // ---- real write / resume ----
      // eslint-disable-next-line no-await-in-loop
      const written = await writeLegacyTarget({ ws, plan, now });
      const migrationReport = { ...report, kind: MIGRATION_REPORT_KIND, ...baseRow, sourceRunId: plan.sourceRunId, targetId: plan.targetId, status: 'migrated', deliverablePublished: Boolean(written.deliverable), targetStateStatus: written.state.status, evidenceFiles: written.built.files.length, migratedAt: now };
      const reportFile = path.join(workDir, 'migrations', `${tsSlug(now)}-${plan.targetId}.json`);
      // eslint-disable-next-line no-await-in-loop
      await writeJsonAtomic(reportFile, migrationReport);
      // eslint-disable-next-line no-await-in-loop
      await writeJsonAtomic(path.join(written.targetRunDir, 'migration.json'), { ...migrationInfoFrom(plan, written, now), reportPath: reportFile.replace(ws + path.sep, '').replace(/\\/g, '/') });
      report.runs.push({ ...baseRow, status: plan.targetExisting ? 'resumed' : 'migrated', deliverablePublished: Boolean(written.deliverable), targetStateStatus: written.state.status, evidenceFiles: written.built.files.length, reportPath: reportFile.replace(ws + path.sep, '').replace(/\\/g, '/') });
      if (plan.targetExisting) report.summary.resumed += 1;
      else report.summary.migrated += 1;
    }
    return report;
  };

  // dryRun performs no writes at all (not even the migrate lock).
  if (dryRun) return execute();
  return withMigrateLock(workDir, execute, { purpose: 'migrate', clock });
}

function migrationInfoFrom(plan, written, now) {
  return {
    schemaVersion: 2,
    kind: MIGRATION_KIND,
    runId: plan.targetId,
    sourceRunId: plan.sourceRunId,
    stateSha256: plan.sourceStateSha256,
    requirementSha256: plan.sourceRequirementSha256,
    definitionSha256: plan.sourceDefinitionSha256,
    migratedAt: now,
    deliverablePublished: Boolean(written.deliverable),
    deliverableNotPublished: written.deliverable ? null : plan.deliverableNotPublished,
    unsupported: plan.unsupported,
    unknownFields: plan.unknownFields,
    legacyFiles: plan.legacyFiles.map((f) => ({ path: `legacy/${f.path}`, bytes: f.bytes, sha256: f.sha256 })),
  };
}

/* -------------------------------------------------------------------------- */
/* Legacy proof-pack verification                                              */
/* -------------------------------------------------------------------------- */

/**
 * Verify a migrated legacy proof pack (legacy rules; §7.5.4/C-09):
 * manifest schema/kind/reqId/status, evidenceFiles cover all files with
 * matching hashes/bytes, report.md contains the required legacy warning (when
 * the pack is still in `legacy` form), state/requirements alignment, and
 * deliverables consistency. `--deep` re-runs are skipped for legacy archives.
 * Also tolerates a runtime-resealed pack (manifest.status:'complete' after a
 * `materials_status` reconcile) as long as hashes/state/deliverables align.
 */
export async function verifyLegacyEvidence({ workspace, runId, state, runDir, layout, requirement = null }) {
  const ws = resolveWorkspace(workspace);
  const issues = [];
  const push = (file, reason, expectedSha256 = null, actualSha256 = null) => issues.push({ file, reason, expectedSha256, actualSha256 });
  const evidenceDir = layout?.evidenceDir ?? path.join(ws, 'evidence', runId);
  let manifest = null;
  try { manifest = JSON.parse(await readFile(path.join(evidenceDir, 'manifest.json'), 'utf8')); } catch { manifest = null; }
  if (!isPlainObject(manifest)) {
    return { ok: false, legacy: true, issues: [{ file: 'manifest.json', reason: 'missing-or-unreadable', expectedSha256: null, actualSha256: null }], status: null, evidenceDir, exitCode: 3, checkedAt: nowIso() };
  }
  if (manifest.schemaVersion !== 2) push('manifest.json', 'schemaVersion-not-2');
  if (manifest.kind !== 'materials-workflow/proof-pack') push('manifest.json', 'kind-invalid');
  if (manifest.reqId !== runId || manifest.runId !== runId) push('manifest.json', 'run-identity-mismatch');
  if (!['legacy', 'complete'].includes(manifest.status)) push('manifest.json', `status(${manifest.status})-not-legacy-or-resealed`);
  if (typeof manifest.generatedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(manifest.generatedAt)) push('manifest.json', 'generatedAt-invalid');
  // state alignment
  if (!state) push('state.json', 'state-missing');
  else {
    if (manifest.generatedFromRevision !== state.revision) push('manifest.json', `generatedFromRevision(${manifest.generatedFromRevision}) != state.revision(${state.revision})`);
    if ((manifest.dataRevisions?.coverage ?? 0) !== (state.dataRevisions?.coverage ?? 0)) push('manifest.json', 'dataRevisions.coverage-mismatch');
    if ((manifest.dataRevisions?.board ?? 0) !== (state.dataRevisions?.board ?? 0)) push('manifest.json', 'dataRevisions.board-mismatch');
    if (manifest.humanApproval !== (state.outcome?.humanApproval ?? 'none')) push('manifest.json', 'humanApproval-disagrees-with-state');
    if (manifest.requirementSha256 !== state.hashes?.requirement) push('manifest.json', 'requirementSha256-mismatch', state.hashes?.requirement ?? null, manifest.requirementSha256 ?? null);
  }
  // coverage of all files (except manifest itself)
  let actual = [];
  try {
    const listFilesRec = async (dir, prefix = '') => {
      const out = [];
      let entries = [];
      try { entries = await readdir(dir, { withFileTypes: true }); } catch { return out; }
      for (const e of entries) {
        const rel = prefix ? `${prefix}/${e.name}` : e.name;
        if (e.isDirectory()) {
          // eslint-disable-next-line no-await-in-loop
          out.push(...(await listFilesRec(path.join(dir, e.name), rel)));
        } else if (e.isFile()) out.push(rel);
      }
      return out;
    };
    actual = await listFilesRec(evidenceDir);
  } catch { actual = []; }
  const actualFiles = actual.filter((rel) => rel !== 'manifest.json');
  const declared = new Map((Array.isArray(manifest.evidenceFiles) ? manifest.evidenceFiles : []).map((e) => [String(e?.path), e]));
  const actualSet = new Set(actualFiles);
  for (const rel of actualFiles) {
    const entry = declared.get(rel);
    if (!entry) { push(rel, 'unexpected-file-not-in-manifest', null, await fileShaOrNull(path.join(evidenceDir, ...rel.split('/')))); continue; }
    // eslint-disable-next-line no-await-in-loop
    const sha = await fileShaOrNull(path.join(evidenceDir, ...rel.split('/')));
    if (sha !== entry.sha256) push(rel, 'sha256-mismatch', entry.sha256 ?? null, sha);
    if (Number.isInteger(entry.bytes)) {
      // eslint-disable-next-line no-await-in-loop
      const info = await stat(path.join(evidenceDir, ...rel.split('/'))).catch(() => null);
      if (!info || info.size !== entry.bytes) push(rel, 'bytes-mismatch', String(entry.bytes), info ? String(info.size) : null);
    }
  }
  for (const rel of declared.keys()) {
    if (rel === 'manifest.json') continue;
    if (!actualSet.has(rel)) push(rel, 'declared-file-missing', declared.get(rel)?.sha256 ?? null, null);
  }
  for (const required of [...LEGACY_TEMPLATE_FILES, 'report.md', 'report.html']) {
    if (!actualSet.has(required)) push(required, 'required-evidence-file-missing');
  }
  // legacy warning + original v1 copies
  let reportMd = '';
  try { reportMd = await readFile(path.join(evidenceDir, 'report.md'), 'utf8'); } catch { /* missing */ }
  if (manifest.status === 'legacy' && !reportMd.includes(LEGACY_WARNING)) push('report.md', 'legacy-warning-missing');
  if (manifest.status === 'complete' && !reportMd.includes('警示')) push('report.md', 'warning-missing');
  for (const rel of ['legacy/VERIFICATION.json', 'legacy/state.v1.json']) {
    const listed = declared.has(rel);
    if (manifest.status === 'legacy' && !listed) {
      // Only required when the v1 source actually had such a file; state is always present.
      if (rel === 'legacy/state.v1.json') push(rel, 'legacy-source-copy-missing');
    }
  }
  // requirement hash chain
  if (!state || typeof state.hashes?.requirement !== 'string') push('state.hashes.requirement', 'missing');
  else {
    const reqFileSha = await fileShaOrNull(path.join(ws, 'requirements', `${runId}.json`));
    if (reqFileSha === null) push(`requirements/${runId}.json`, 'missing', state.hashes.requirement, null);
    else if (reqFileSha !== state.hashes.requirement) push(`requirements/${runId}.json`, 'sha256-mismatch-with-state', state.hashes.requirement, reqFileSha);
    const snapSha = await fileShaOrNull(path.join(runDir, RUN_PATHS.requirementSnapshot));
    if (snapSha === null) push('.workflow/requirement.json', 'missing', state.hashes.requirement, null);
    else if (snapSha !== state.hashes.requirement) push('.workflow/requirement.json', 'snapshot-sha256-mismatch-with-state', state.hashes.requirement, snapSha);
  }
  // deliverables
  const delivDir = path.join(ws, 'deliverables', runId);
  let delivFiles = [];
  try {
    delivFiles = (await readdir(delivDir, { withFileTypes: true })).filter((e) => !e.name.startsWith('.')).map((e) => e.name);
  } catch { delivFiles = []; }
  if (state?.deliverable) {
    if (delivFiles.length !== 1 || delivFiles[0] !== state.deliverable.file) {
      push(`deliverables/${runId}/`, `file-set-mismatch:[${delivFiles.join(',')}]expected:[${state.deliverable.file}]`);
    }
    const sha = await fileShaOrNull(path.join(delivDir, state.deliverable.file));
    if (sha !== state.deliverable.sha256) push(`deliverables/${runId}/${state.deliverable.file}`, 'sha256-mismatch-with-state', state.deliverable.sha256 ?? null, sha);
    if (manifest.deliverable?.sha256 !== state.deliverable.sha256) push('manifest.json', 'deliverable-sha256-mismatch', state.deliverable.sha256 ?? null, manifest.deliverable?.sha256 ?? null);
    if (manifest.status === 'legacy') {
      if (manifest.deliverable?.path !== `deliverables/${runId}/${state.deliverable.file}`) push('manifest.json', 'deliverable-path-mismatch');
    }
  } else if (delivFiles.length > 0) {
    push(`deliverables/${runId}/`, 'deliverables-present-without-published-deliverable');
  }
  const ok = issues.length === 0;
  return {
    ok,
    legacy: true,
    issues,
    status: manifest.status ?? null,
    humanApproval: manifest.humanApproval ?? null,
    generatedFromRevision: manifest.generatedFromRevision ?? null,
    sealedAt: manifest.sealedAt ?? null,
    evidenceDir,
    checkedAt: nowIso(),
    runId,
    exitCode: ok ? 0 : 3,
    legacyRules: 'v0.2 does not re-verify v1 runs; verified manifest/file hashes, legacy warning, state/requirements/deliverables alignment only',
  };
}

export default { migrateRuns, scanV1Runs, verifyLegacyEvidence, buildLegacyState, buildLegacyEvidence, sanitizeRunId, chooseTargetId };
