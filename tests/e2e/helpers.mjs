/**
 * Shared helpers for the real built-in definition E2E tests (task-32).
 *
 * These tests drive the PUBLIC engine API with the real bundle workflows /
 * presets / templates / rubrics loaded from disk. Nothing here pre-writes
 * candidates or bypasses render/gates: the engine performs extraction,
 * enumeration, rendering (Phase 0), verification gates and publishing.
 */

import path from 'node:path';
import os from 'node:os';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, stat } from 'node:fs/promises';
import {
  startRun,
  getRunStatus,
  submitStage,
  approveStage,
  verifyAction,
  ledgerAction,
  taskAction,
  verifyEvidence,
} from '../../src/api.js';
import { hashFile } from '../../src/fsx.js';

export const OWNER = 'e2e-owner-0001';
export const VERIFIER = 'e2e-verifier-0001';
export const REVIEWER = 'e2e-reviewer-0001';
export const ownerActor = { sessionId: OWNER, agentKind: 'main', source: 'tool' };
export const verifierActor = { sessionId: VERIFIER, agentKind: 'worker', source: 'tool' };
export const reviewerActor = { sessionId: REVIEWER, agentKind: 'worker', source: 'tool' };

/** Fixed-option human answer (same labels the DSH approve tool offers). */
export const approveAnswer = async () => ({ decision: 'approve', optionId: 'approve', rawAnswer: '批准并继续', note: 'e2e approve' });

export async function makeWorkspace(prefix = 'mw-e2e-') {
  const ws = await mkdtemp(path.join(os.tmpdir(), prefix));
  await mkdir(path.join(ws, 'sources'), { recursive: true });
  return ws;
}

export async function cleanupWorkspace(ws) {
  if (!ws) return;
  await rm(ws, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 }).catch(() => {});
}

export function runDirOf(ws, runId, workDir = '_dsh') {
  return path.join(ws, workDir, 'runs', runId);
}

export async function readJson(file) {
  return JSON.parse(await readFile(file, 'utf8'));
}

export async function readJsonl(file) {
  const text = await readFile(file, 'utf8');
  return text.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => JSON.parse(l));
}

export async function writeAt(base, rel, content) {
  const abs = path.join(base, ...rel.split('/'));
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, content, 'utf8');
  return abs;
}

export function nonWsLen(text) {
  return String(text).replace(/\s/g, '').length;
}

/** Deterministic, substantive-looking Chinese filler paragraphs (no forbidden tool/label tokens). */
const FILLER = [
  '理解这一部分时，应先回到原文确认概念的定义、适用范围与前提条件，再结合例题逐步检查推理过程是否完整。',
  '复习时要区分原文事实、跨源归纳与模型推断，遇到不一致的表述应回到来源锚点逐条核对，避免把推测写成结论。',
  '答题时先写出关键定义，再说明理由与推导步骤，最后用一句话点明结论，这样既便于阅卷也便于考场快速检索。',
  '整理知识体系时可以用对照表把相近概念并列比较，标明共同点、差异点与常见混淆情形，形成便于查找的索引。',
  '遇到需要展开说明的要点，可以按照概念、依据、例子、边界四个层次组织段落，使读者能够由浅入深地把握内容。',
  '检查答案时不要只看最终结果，还要复核每一步的依据是否充分、符号是否一致、单位与取值是否合理。',
  '对于容易出错的地方，建议单列一节说明错误成因、典型表现与纠正方法，并配一道自测题检验是否真正掌握。',
  '在开卷场景中，目录与速查表应当覆盖全部核心概念与常用公式，并给出清晰的定位线索，减少临场翻找时间。',
];

/** Build filler paragraphs until at least `minChars` non-whitespace characters. */
export function fillerParagraphs(seed, minChars) {
  const out = [];
  let total = 0;
  let i = 0;
  while (total < minChars) {
    const a = FILLER[i % FILLER.length];
    const b = FILLER[(i + 2) % FILLER.length];
    const p = `${seed}要点${i + 1}：${a}${b}`;
    out.push(p);
    total += nonWsLen(p);
    i += 1;
  }
  return out;
}

export function sourceMarkdown(headings, claimTexts = [], extraParagraphs = []) {
  const parts = [];
  for (let i = 0; i < headings.length; i += 1) {
    const h = headings[i];
    parts.push(`# ${h}`);
    const claim = claimTexts[i] ?? '';
    parts.push(`${claim}本节围绕「${h}」整理核心内容，所有结论均以来源原文为依据，便于后续核对与引用。`);
  }
  for (const p of extraParagraphs) parts.push(p);
  return `${parts.join('\n\n')}\n`;
}

export async function startBuiltin(ws, { presetId, title, format = null, extraRequirement = {} } = {}) {
  const requirement = { title, sources: { dirs: ['sources'] }, ...extraRequirement };
  if (format) requirement.deliverable = { ...(requirement.deliverable ?? {}), format };
  return startRun(ws, { presetId, requirement }, ownerActor, {});
}

export async function status(ws, runId) {
  return getRunStatus(ws, { run: runId });
}

export async function approve(ws, runId, stage) {
  const st = await status(ws, runId);
  return approveStage(ws, { run: runId, stage, expectedRevision: st.revision }, approveAnswer, ownerActor, {});
}

export async function submit(ws, runId, stage, summary) {
  const st = await status(ws, runId);
  return submitStage(ws, { run: runId, stage, expectedRevision: st.revision, summary }, ownerActor, {});
}

export function failText(res) {
  return JSON.stringify({ code: res?.code, text: res?.text, failedChecks: res?.failedChecks?.map((c) => ({ type: c.type, detail: c.detail, failures: c.failures })) }, null, 1).slice(0, 3000);
}

export async function mustSubmit(ws, runId, stage, summary) {
  const res = await submit(ws, runId, stage, summary);
  if (!res.ok) throw new Error(`submit(${stage}) failed: ${failText(res)}`);
  return res;
}

export async function mustApprove(ws, runId, stage) {
  const res = await approve(ws, runId, stage);
  if (!res.ok) throw new Error(`approve(${stage}) failed: ${failText(res)}`);
  return res;
}

/** Locate an extraction block whose text contains `phrase` (anchor is whatever the extractor emitted). */
export async function findBlock(runDir, sourceId, phrase) {
  const blocks = await readJsonl(path.join(runDir, 'extraction', sourceId, 'blocks.jsonl'));
  const block = blocks.find((b) => typeof b.text === 'string' && b.text.includes(phrase));
  if (!block) throw new Error(`no extraction block contains phrase: ${phrase}`);
  return block;
}

/**
 * Write the agent-owned corpus artifacts (claims/conflicts/taxonomy) for the
 * corpus stage. Claims are anchored to REAL extraction blocks and quotes are
 * the real block text (validated by claims-sources later).
 */
export async function writeCorpus(runDir, { claims, taxonomySeed }) {
  const claimsText = claims.map((c) => JSON.stringify(c)).join('\n') + '\n';
  await writeAt(runDir, '20_corpus/claims.jsonl', claimsText);
  // Empty JSONL (single newline): non-empty artifact but zero conflicts; the
  // workflow declares conflicts-adjudicated allowEmpty:true.
  await writeAt(runDir, '20_corpus/conflicts.jsonl', '\n');
  const taxonomy = `# 语料分类与索引\n\n${fillerParagraphs(taxonomySeed, 220).join('\n\n')}\n`;
  await writeAt(runDir, '20_corpus/taxonomy.md', taxonomy);
}

/** Create the plan-stage WBS producer task (owner) and complete it once the draft exists. */
export async function createProducerTask(ws, runId, { stageId, artifact, title = '撰写正文草稿' }) {
  const res = await taskAction(ws, {
    run: runId,
    action: 'create',
    tasks: [{
      kind: 'write',
      role: 'producer',
      title,
      description: '按计划与来源映射撰写草稿并同步追踪矩阵',
      stageId,
      outputContract: { artifacts: [artifact], minChars: 100 },
    }],
  }, ownerActor, {});
  if (!res.ok) throw new Error(`task create failed: ${JSON.stringify(res).slice(0, 800)}`);
  return res.created?.[0]?.id ?? res.taskIds?.[0];
}

export async function completeProducerTask(ws, runId, taskId, summary = '草稿与追踪矩阵已完成') {
  const claim = await taskAction(ws, { run: runId, action: 'claim', taskId }, ownerActor, {});
  if (!claim.ok) throw new Error(`task claim failed: ${JSON.stringify(claim).slice(0, 800)}`);
  const done = await taskAction(ws, { run: runId, action: 'complete', taskId, summary }, ownerActor, {});
  if (!done.ok) throw new Error(`task complete failed: ${JSON.stringify(done).slice(0, 800)}`);
  return done;
}

/** Mark every enumerated coverage unit used with a real claim ref (owner action). */
export async function markAllUnitsUsed(ws, runId, runDir, claimId = 'C001') {
  const coverage = await readJson(path.join(runDir, 'ledger', 'coverage.json'));
  const marks = coverage.units.map((u) => ({
    unitId: u.unitId,
    state: 'used',
    reason: `在草稿与来源映射中使用（${u.type}）`,
    refs: [{ claimId }],
  }));
  const res = await ledgerAction(ws, { run: runId, action: 'mark-bulk', marks }, ownerActor, {});
  if (!res.ok) throw new Error(`mark-bulk failed: ${JSON.stringify(res).slice(0, 800)}`);
  return res;
}

/** Build the draft traceability matrix: A# rows (acceptance) + S# rows (structure). */
export function buildTraceRows({ acceptance, sections, acceptanceClaim, structureIds = null, artifact = '30_draft/draft.md' }) {
  const rows = [];
  acceptance.forEach((a, i) => {
    const claimId = acceptanceClaim[i] ?? `C${String(i + 1).padStart(3, '0')}`;
    const sec = sections.find((s) => s.claimId === claimId) ?? sections[0];
    rows.push({
      id: a.id,
      kind: 'acceptance',
      text: a.text,
      artifact,
      location: `## ${sec.heading}`,
      evidence: [{ type: 'claim', ref: claimId }],
      status: 'met',
    });
  });
  const ids = structureIds ?? sections.map((s) => s.id);
  ids.forEach((sid, i) => {
    const sec = sections[i];
    if (!sec) return;
    rows.push({
      id: sid,
      kind: 'structure',
      text: sec.heading,
      artifact,
      location: `## ${sec.heading}`,
      evidence: [{ type: 'claim', ref: sec.claimId }],
      status: 'met',
    });
  });
  return rows;
}

/**
 * Claim + submit independently-verified reports for every materialized VT.
 * - critical-audit (role from board): covers the six domains with key-claim
 *   confirmations, acceptance verdicts and non-vacuous scope counters.
 * - rubric-review (role from board): scores every engine-rubric dimension 5/5,
 *   reports the engine-recomputed weightedAverage and verdict=pass.
 * Reports are bound to the claim-time subject returned by the engine.
 */
export async function runIndependentVerification(ws, runId, runDir) {
  const board = await readJson(path.join(runDir, 'board', 'board.json'));
  const requirement = await readJson(path.join(runDir, '.workflow', 'requirement.json'));
  const rubric = await readJson(path.join(runDir, '.workflow', 'rubric.json'));
  const claims = await readJsonl(path.join(runDir, '20_corpus', 'claims.jsonl'));
  const trace = await readJson(path.join(runDir, '50_final', 'traceability.json'));
  const coverage = await readJson(path.join(runDir, 'ledger', 'coverage.json'));
  const manifest = await readJsonl(path.join(runDir, '00_intake', 'manifest.jsonl'));
  const workflow = await readJson(path.join(runDir, '.workflow', 'definition.json'));
  const keyIds = claims.filter((c) => c.key === true).map((c) => c.id).sort();
  const accIds = requirement.acceptance.map((a) => a.id);
  const vts = board.tasks.filter((t) => t.kind === 'verify');
  const results = [];
  for (const vt of vts) {
    const def = (workflow.verification?.tasks ?? []).find((d) => d.id === (vt.taskDefId ?? vt.coversTaskDefId)) ?? { id: vt.taskDefId, covers: vt.covers ?? ['rubric'] };
    const isRubric = (vt.covers ?? def.covers ?? []).includes('rubric') || vt.role === 'reviewer';
    const actor = isRubric ? reviewerActor : verifierActor;
    // eslint-disable-next-line no-await-in-loop -- sequential claim/submit for deterministic board revision
    const claim = await verifyAction(ws, { run: runId, action: 'claim', taskId: vt.id }, actor, {});
    if (!claim.ok) throw new Error(`verify claim ${vt.id} failed: ${JSON.stringify(claim).slice(0, 800)}`);
    let report;
    if (isRubric) {
      const dims = (rubric.dimensions ?? []).map((d) => (typeof d === 'string' ? d : d.id));
      const scores = Object.fromEntries(dims.map((d) => [d, 5]));
      report = {
        schemaVersion: 2,
        kind: 'materials-workflow/verification-report',
        runId,
        taskId: vt.id,
        taskDefId: def.id,
        role: vt.role,
        verifier: { sessionId: actor.sessionId, agentKind: 'worker' },
        domains: [...new Set([...(vt.covers ?? []), 'rubric'])],
        verdict: 'pass',
        independent: true,
        independenceNote: '独立验证会话（非 owner/非生产者）；同模型不同会话，非进程隔离',
        subjects: claim.subject,
        scope: {
          method: '逐维阅读渲染后候选成稿并评分；加权均分由引擎按 rubric 快照重算',
          checked: { rubric: dims.length, scores: dims.length },
          sample: { dimensions: dims.length },
          skipped: [],
          notChecked: [],
        },
        keyClaims: [],
        acceptance: [],
        singleSourceKeyClaims: [],
        inferenceKeyClaims: [],
        findings: [],
        rubric: { rubricId: rubric.id, scores, weightedAverage: 5, verdict: 'pass' },
        limitations: ['维度评分为模型自评（model-attested），引擎只重算加权均分与阈值'],
        reproduce: [],
        createdAt: new Date().toISOString(),
      };
    } else {
      const checked = {
        claims: keyIds.length,
        keyClaims: keyIds.length,
        coverage: coverage.units.length,
        units: coverage.units.length,
        traceability: trace.rows.length,
        acceptance: accIds.length,
        citations: 1,
        citationVerdicts: 1,
        'clean-deliverable': 1,
        cleanVerdict: 1,
        clean: 1,
        'source-integrity': 1,
        files: manifest.length,
        hashes: manifest.length,
        sources: manifest.length,
      };
      report = {
        schemaVersion: 2,
        kind: 'materials-workflow/verification-report',
        runId,
        taskId: vt.id,
        taskDefId: def.id,
        role: vt.role,
        verifier: { sessionId: actor.sessionId, agentKind: 'worker' },
        domains: [...new Set(vt.covers ?? def.covers ?? [])],
        verdict: 'pass',
        independent: true,
        independenceNote: '独立验证会话（非 owner/非生产者）；同模型不同会话，非进程隔离',
        subjects: claim.subject,
        scope: {
          method: '读取冻结来源、提取块、claims、覆盖账本、追踪矩阵、渲染候选与侧车并逐项复核',
          checked,
          sample: { keyClaims: 'all', acceptance: 'all', units: 'all' },
          skipped: [],
          notChecked: [],
        },
        keyClaims: keyIds.map((id) => ({
          claimId: id,
          verdict: 'confirmed',
          basis: 'source',
          anchors: (claims.find((c) => c.id === id)?.sources ?? []).map((s) => `${s.source}#${s.anchor}`),
          note: '引文与锚点一致，标签与模式相符',
        })),
        acceptance: accIds.map((id) => ({ id, verdict: 'met', evidence: `最终追踪矩阵 ${id} 为 met；候选成稿对应章节可定位` })),
        singleSourceKeyClaims: [],
        inferenceKeyClaims: [],
        findings: [],
        rubric: null,
        limitations: ['语义正确性与成稿质量由独立验证者判断（模型自证），引擎只做结构与阈值重算'],
        reproduce: [],
        createdAt: new Date().toISOString(),
      };
    }
    // eslint-disable-next-line no-await-in-loop -- sequential claim/submit
    const submitted = await verifyAction(ws, { run: runId, action: 'submit', taskId: vt.id, report }, actor, {});
    if (!submitted.ok) throw new Error(`verify submit ${vt.id} failed: ${JSON.stringify(submitted).slice(0, 1200)}`);
    results.push({ taskId: vt.id, role: vt.role, reportSha256: submitted.reportSha256 });
  }
  return results;
}

/** Assert the run is completed, deliverables/<id> is clean, and evidence verifies. */
export async function assertPublished(ws, runId, { deliverableFile = 'deliverable.md', evidence = 'shallow' } = {}) {
  const st = await status(ws, runId);
  if (st.status !== 'completed') throw new Error(`run ${runId} not completed: status=${st.status} stage=${st.currentStage?.id} derived=${st.derivedState}`);
  const dir = path.join(ws, 'deliverables', runId);
  const names = (await readdir(dir)).sort();
  if (JSON.stringify(names) !== JSON.stringify([deliverableFile])) throw new Error(`deliverables/${runId} not clean: ${names.join(', ')}`);
  const delivered = path.join(dir, deliverableFile);
  const runDir = runDirOf(ws, runId);
  const cand = path.join(runDir, '50_final', 'candidate', deliverableFile);
  if ((await hashFile(delivered)) !== (await hashFile(cand))) throw new Error('delivered file hash != candidate hash');
  const ev = await verifyEvidence(ws, runId);
  if (!ev.ok) throw new Error(`evidence verify failed: ${JSON.stringify(ev.issues ?? ev).slice(0, 1200)}`);
  let deep = null;
  if (evidence === 'deep') {
    deep = await verifyEvidence(ws, runId, { deep: true });
    if (!deep.ok) throw new Error(`deep evidence verify failed: ${JSON.stringify(deep.issues ?? deep).slice(0, 1500)}`);
  }
  return { st, delivered, deliveredSha256: await hashFile(delivered), evidence: ev, deep };
}

export { path, stat, readFile, writeFile, mkdir, readdir, hashFile, verifyEvidence };
