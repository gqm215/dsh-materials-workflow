/**
 * Atomic run start (spec §4.4.3, §4.5, §6.1.1 T1).
 *
 *   1. pure validation / requirement materialization / req-id allocation
 *   2. build staging `_dsh/runs/.tmp-<reqId>-<token>/`: snapshots, manifest
 *      (slow hashing outside locks), requirement card, board, state (rev 1)
 *   3. under `_dsh/.start.lock`: recheck idempotency + four occupancy places,
 *      rename(staging -> run dir), write requirements/<id>.json, write start
 *      idempotency index
 *   4. build initial evidence (best-effort; recovery restores)
 *
 * Start idempotency: same key + same candidate hash => same run
 * (`replayed:true`); same key + different candidate => IDEMPOTENCY_KEY_REUSED.
 */

import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import {
  fault,
  hashText,
  jsonText,
  pathExists,
  readJsonIfExists,
  renameWithRetry,
  writeFileAtomic,
  writeJsonAtomic,
} from '../fsx.js';
import { withStartLock } from '../lock.js';
import { MaterialsError } from '../errors.js';
import {
  allocateReqId,
  findReqIdOccupancy,
  isValidReqId,
  slugify,
} from '../ids.js';
import { nowIso } from '../time.js';
import { loadDefinitions } from '../definitions/registry.js';
import { createInitialState } from '../schema/state.js';
import {
  expandedDirectoryValues,
  normalizeRelDir,
  resolveDirectories,
  resolveWorkspace,
  runLayout,
} from './paths.js';
import {
  materializeRequirement,
  renderRequirementCard,
  startCandidateHash,
} from './requirement.js';
import { buildManifestEntries, enumerateSources, manifestText } from './sources.js';
import { emptyBoard, materializeVerifyTasks, writeBoard } from './board-lite.js';
import { buildStatusView } from './status.js';
import { buildEvidenceForState } from '../evidence/build.js';
import { writeVerifyBriefings } from './verify.js';
import { hashCanonical, isPlainObject } from './util.js';
import { RUN_PATHS } from '../constants.js';
import { assertLeaseOwned } from './guards.js';
import { snapshotRunTemplate, runToolchainPreflight, extractBuiltinSources, enumerateRunUnits } from './intake-pipeline.js';
import { emptyGaps } from '../ledger/gaps.js';

function reqError(code, message, details) {
  return new MaterialsError(code, { message, ...(details ? { details } : {}) });
}

async function resolveDefinitionInputs(workspace, input, opts) {
  const ws = resolveWorkspace(workspace);
  let defs = input.definitions ?? input.defs ?? opts.definitions ?? null;
  const wfIn = isPlainObject(input.definition) ? input.definition : (isPlainObject(input.workflow) ? input.workflow : null);
  const presetIn = isPlainObject(input.preset) ? input.preset : null;
  let workflowId = input.workflowId ?? (typeof input.workflow === 'string' ? input.workflow : null) ?? wfIn?.id ?? null;
  let presetId = input.presetId ?? presetIn?.id ?? input.requirement?.preset ?? input.candidate?.preset ?? null;
  const reqSrc = input.requirement ?? input.candidate;
  if (!isPlainObject(reqSrc)) throw reqError('INVALID_CANDIDATE', 'startRun 需要 requirement 或 candidate 对象');
  const needDefs = !wfIn || (!presetIn && presetId !== null) || (!presetIn && presetId === null);
  if (needDefs && !defs) {
    defs = await loadDefinitions(ws, { ...(opts.homeDir ? { homeDir: opts.homeDir } : {}) });
  }
  let preset = presetIn;
  let workflow = wfIn;
  if (!workflow && defs) {
    const wid = workflowId ?? preset?.workflow ?? null;
    if (wid && defs.workflows?.[wid]) workflow = defs.workflows[wid];
  }
  if (!workflow && defs && !workflowId && presetId && defs.presets?.[presetId]) {
    const p = defs.presets[presetId];
    if (p?.workflow && defs.workflows?.[p.workflow]) workflow = defs.workflows[p.workflow];
  }
  if (!preset && presetId && defs) {
    if (defs.presets?.[presetId]) preset = defs.presets[presetId];
    else if (wfIn || workflow) throw reqError('UNKNOWN_PRESET', `未知预设：${presetId}`);
  }
  if (!preset && !presetId && workflow?.defaultPreset && defs?.presets?.[workflow.defaultPreset]) {
    preset = defs.presets[workflow.defaultPreset];
    presetId = workflow.defaultPreset;
  }
  if (!preset) {
    preset = { id: presetId ?? 'inline', version: '0.0.0', title: workflow?.title ?? workflow?.id ?? 'inline', defaults: {} };
    presetId = preset.id;
  }
  if (!workflow) throw reqError('INVALID_ARGUMENT', `无法解析 workflow（workflowId=${String(workflowId ?? preset.workflow ?? '?')}）；请提供 definition 或已加载的 definitions`);
  if (!Array.isArray(workflow.stages) || workflow.stages.length < 2) {
    throw reqError('DEF_INVALID_SEQUENCE', 'workflow.stages 至少需要 intake + 1 个阶段');
  }
  const resolvedPresetId = preset.id ?? presetId;
  const resolvedWorkflowId = workflow.id ?? workflowId;
  if (!resolvedWorkflowId) throw reqError('DEF_INVALID_SEQUENCE', 'workflow 缺少 id');
  return { defs, workflow, preset, workflowId: resolvedWorkflowId, presetId: resolvedPresetId };
}

/**
 * Start a run.
 *
 * @param {string} workspace
 * @param {object} input - `{requirement|candidate, definition?/workflow?, preset?, definitions?, reqId?, idempotencyKey?, source?, commandRequestId?, ...}`
 * @param {{sessionId:string, agentKind?:string, source?:string}} actor
 * @param {{clock?:()=>Date, random?:()=>number, homeDir?:string, lockOptions?:object}} opts
 */
export async function startRun(workspace, input = {}, actor = {}, opts = {}) {
  const ws = resolveWorkspace(workspace);
  const clock = opts.clock;
  const random = opts.random ?? Math.random;
  const now = nowIso(clock);
  if (!actor || typeof actor.sessionId !== 'string' || actor.sessionId.length === 0) {
    throw reqError('ACTOR_UNAVAILABLE', 'startRun 需要宿主注入的 actor.sessionId');
  }
  const { defs, workflow, preset } = await resolveDefinitionInputs(ws, input, opts);
  const reqInput = isPlainObject(input.requirement) ? input.requirement : null;
  const candidateInput = isPlainObject(input.candidate) ? input.candidate : null;
  const source = input.source ?? input.startRequest?.source ?? 'tool';
  const idempotencyKey = input.idempotencyKey ?? input.startRequest?.idempotencyKey ?? null;
  const commandRequestId = input.commandRequestId ?? input.startRequest?.commandRequestId ?? null;
  const explicitId = input.reqId ?? input.runId ?? (reqInput?.id && reqInput.id !== '<req-id>' ? reqInput.id : null);
  if (explicitId !== null && explicitId !== undefined && !isValidReqId(explicitId)) {
    throw reqError('INVALID_ARGUMENT', `reqId 不符合格式 ^[a-z0-9][a-z0-9-]{2,47}$：${String(explicitId)}`);
  }
  // Directory patterns for occupancy + work dir for idempotency index.
  const dirsIn = reqInput?.directories ?? candidateInput?.directories ?? preset?.defaults?.directories ?? workflow?.directories ?? {};
  const baseDirs = expandedDirectoryValues({ directories: dirsIn }, '<req-id>');
  const workRel = baseDirs.work;
  const indexDir = path.join(ws, workRel, '.intake', 'idempotency');
  const keyHash = idempotencyKey ? hashCanonical({ key: idempotencyKey }) : null;
  const indexFile = keyHash ? path.join(indexDir, `${keyHash}.json`) : null;

  // Candidate digest: materialize with a placeholder id so auto-allocation does
  // not change the hash. Title fallback is neutralized the same way.
  const hashReq = materializeRequirement({ workspace: ws, reqId: '<req-id>', requirement: reqInput, candidate: candidateInput, workflow, preset, now });
  const candidateHash = startCandidateHash({ ...hashReq, title: hashReq.title === '<req-id>' ? '' : hashReq.title });

  const replayStart = async (existing) => {
    const { loadRunForRead } = await import('./resolve.js');
    const rec = await loadRunForRead(ws, existing.runId, { validate: null });
    if (rec.v1) throw reqError('RUN_UNREADABLE', `幂等索引指向 v1 run：${existing.runId}`);
    const view = await buildStatusView({ workspace: ws, runDir: rec.runDir, state: rec.state, requirement: rec.requirement, layout: rec.layout, clock });
    return {
      ok: true,
      status: 'started',
      started: true,
      replayed: true,
      runId: existing.runId,
      requirement: rec.requirement,
      requirementCard: rec.requirement ? renderRequirementCard(rec.requirement) : null,
      next: view.next,
      view,
      revision: rec.state.revision,
      text: `启动幂等重放：返回已有 run ${existing.runId}（revision=${rec.state.revision}，未新建 run）`,
    };
  };

  // Idempotent replay before any allocation / staging work.
  if (indexFile) {
    const existing = await readJsonIfExists(indexFile).catch(() => null);
    if (existing && typeof existing.runId === 'string') {
      if (existing.candidateHash !== candidateHash) {
        throw reqError('IDEMPOTENCY_KEY_REUSED', `启动幂等键 ${idempotencyKey} 已用于不同候选（run ${existing.runId}）；要新建运行请使用新的命令/请求或 --set reqId=<新 id>`, { key: idempotencyKey, existingRunId: existing.runId });
      }
      return replayStart(existing);
    }
  }

  const occFor = async (id) => {
    const dirs = expandedDirectoryValues({ directories: dirsIn }, id);
    return findReqIdOccupancy(id, { workspace: ws, workDir: dirs.work, deliverablesDir: dirs.deliverables, evidenceDir: dirs.evidence });
  };

  const maxAttempts = explicitId ? 1 : 16;
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let reqId;
    if (explicitId) {
      reqId = explicitId;
    } else {
      // eslint-disable-next-line no-await-in-loop -- sequential collision probing is intentional
      reqId = await allocateReqId({
        slug: slugify(preset.id ?? workflow.id ?? 'run'),
        clock,
        random,
        maxAttempts: 8,
        isTaken: async (id) => (await occFor(id)).taken,
      });
    }
    // eslint-disable-next-line no-await-in-loop
    const occ = await occFor(reqId);
    if (occ.taken) {
      lastError = reqError('REQ_ID_TAKEN', `req-id 已被占用：${reqId}（新运行请换新 reqId 或省略该键；继续旧运行请用 materials_status/materials_resume）`, { reqId, existing: occ.existing });
      continue;
    }
    let stagingDir = null;
    try {
      // ---- materialize requirement + layout (validates directories) ----
      // eslint-disable-next-line no-await-in-loop
      const requirement = materializeRequirement({ workspace: ws, reqId, requirement: reqInput, candidate: candidateInput, workflow, preset, now });
      // eslint-disable-next-line no-await-in-loop
      const layout = runLayout(ws, requirement, reqId);
      // ---- sources + manifest (slow hashing, outside every lock) ----
      // eslint-disable-next-line no-await-in-loop
      const sources = await enumerateSources(ws, requirement, { hash: true });
      if (sources.files.length === 0) {
        throw reqError('NO_SOURCES', `来源目录下没有可读文件（来源目录：${(requirement.sources?.dirs ?? []).join(', ')}）；请检查 sources.dirs`, { dirs: requirement.sources?.dirs ?? [], missingDirs: sources.missingDirs });
      }
      const manifestEntries = buildManifestEntries(sources.files, now);
      const manifestStr = manifestText(manifestEntries);
      const manifestSha = hashText(manifestStr);
      const requirementText = jsonText(requirement);
      const requirementSha = hashText(requirementText);
      const definitionText = jsonText(workflow);
      const definitionSha = hashText(definitionText);
      const presetText = jsonText(preset);
      const presetSha = hashText(presetText);
      const rubric = input.rubric ?? (preset.rubric && defs?.effectiveRubrics?.[preset.rubric] ? defs.effectiveRubrics[preset.rubric] : null);
      const rubricText = rubric ? jsonText(rubric) : 'null\n';
      const rubricSha = rubric ? hashText(rubricText) : null;
      const request = {
        schemaVersion: 2,
        kind: 'materials-workflow/start-request',
        idempotencyKey,
        source,
        commandRequestId,
        invocation: input.invocation ?? null,
        flags: input.flags ?? null,
        nlPrompt: input.nlPrompt ?? null,
        userUtterance: input.userUtterance ?? null,
        answers: input.answers ?? null,
        candidate: candidateInput,
        provenance: input.provenance ?? requirement.provenance ?? null,
        evidence: input.evidence ?? null,
        decidedAt: now,
        decision: { status: 'started', authority: input.authority ?? 'none', reqId, candidateHash },
      };
      const requestText = jsonText(request);
      const requestSha = hashText(requestText);

      stagingDir = path.join(layout.runsDir, `.tmp-${reqId}-${randomUUID().slice(0, 8)}`);
      // eslint-disable-next-line no-await-in-loop
      await mkdir(stagingDir, { recursive: true });
      for (const dir of ['.workflow', '00_intake', 'extraction', 'units', 'ledger', 'board', '10_brief', '15_outline', '20_corpus', '25_plan', '30_draft', '40_verify', '50_final']) {
        // eslint-disable-next-line no-await-in-loop
        await mkdir(path.join(stagingDir, dir), { recursive: true });
      }
      // Manifest must exist before unit enumeration (enumerators read it from the run dir).
      // eslint-disable-next-line no-await-in-loop
      await writeFileAtomic(path.join(stagingDir, '00_intake', 'manifest.jsonl'), manifestStr);
      if (sources.skipped.length > 0) {
        // eslint-disable-next-line no-await-in-loop
        await writeFileAtomic(path.join(stagingDir, '00_intake', 'skipped.jsonl'), sources.skipped.map((s) => JSON.stringify(s)).join('\n') + '\n');
      }
      // ---- intake pipeline (staging; slow operations outside every lock) ----
      // 1) template resolution + snapshot into `.workflow/templates/`
      // eslint-disable-next-line no-await-in-loop
      const templateRes = await snapshotRunTemplate({ workspace: ws, runDir: stagingDir, requirement, preset, workflow });
      const templatesSnapshot = templateRes.sha256;
      // 2) real toolchain preflight; blocking results abort start (TOOLCHAIN_MISSING)
      // eslint-disable-next-line no-await-in-loop
      const toolchain = await runToolchainPreflight({
        runDir: stagingDir,
        requirement,
        workflow,
        workflowId: workflow.id,
        preset,
        presetId: preset.id,
        now,
        ...(opts.preflight ?? {}),
      });
      // 3) built-in deterministic extraction (md/txt/docx/pptx) into extraction/
      // eslint-disable-next-line no-await-in-loop
      const extraction = await extractBuiltinSources({ runDir: stagingDir, sources, manifestEntries, now });
      // 4) initial unit enumeration for workflow.units (coverage units start as pending)
      // eslint-disable-next-line no-await-in-loop
      const unitRes = await enumerateRunUnits({ runDir: stagingDir, runId: reqId, workflow, requirement, preset, manifestEntries, now });
      // eslint-disable-next-line no-await-in-loop
      await writeFileAtomic(path.join(stagingDir, 'ledger', 'gaps.json'), jsonText(emptyGaps(reqId, now)));
      const state = createInitialState({
        runId: reqId,
        requirementId: reqId,
        workflow: { id: workflow.id, version: workflow.version ?? '0.0.0', sha256: definitionSha },
        preset: { id: preset.id, version: preset.version ?? '0.0.0', sha256: presetSha },
        hashes: {
          definition: definitionSha,
          preset: presetSha,
          rubric: rubricSha,
          requirement: requirementSha,
          manifest: manifestSha,
          request: requestSha,
          templatesSnapshot,
        },
        stages: workflow.stages,
        ownerSessionId: actor.sessionId,
        startRequest: { idempotencyKey, source, ...(commandRequestId ? { commandRequestId } : {}), requestFile: '.workflow/request.json' },
        budget: { ...requirement.budget, startedAt: now, softExceeded: false },
        now,
      });
      state.dataRevisions = { ...state.dataRevisions, coverage: unitRes.coverageRevision ?? 0 };
      state.stages[0].artifacts = [{ path: '00_intake/manifest.jsonl', bytes: Buffer.byteLength(manifestStr, 'utf8'), sha256: manifestSha }];
      state.stages[0].lastSummary = `registered ${manifestEntries.length} source file(s)`;
      // Snapshots + request + state (staging only; atomic visibility at rename).
      // eslint-disable-next-line no-await-in-loop
      await writeFileAtomic(path.join(stagingDir, '.workflow', 'definition.json'), definitionText);
      // eslint-disable-next-line no-await-in-loop
      await writeFileAtomic(path.join(stagingDir, '.workflow', 'preset.json'), presetText);
      // eslint-disable-next-line no-await-in-loop
      await writeFileAtomic(path.join(stagingDir, '.workflow', 'rubric.json'), rubricText);
      // eslint-disable-next-line no-await-in-loop
      await writeFileAtomic(path.join(stagingDir, '.workflow', 'requirement.json'), requirementText);
      // eslint-disable-next-line no-await-in-loop
      await writeFileAtomic(path.join(stagingDir, '.workflow', 'request.json'), requestText);
      // eslint-disable-next-line no-await-in-loop
      await writeFileAtomic(path.join(stagingDir, '00_intake', 'manifest.jsonl'), manifestStr);
      if (sources.skipped.length > 0) {
        // eslint-disable-next-line no-await-in-loop
        await writeFileAtomic(path.join(stagingDir, '00_intake', 'skipped.jsonl'), sources.skipped.map((s) => JSON.stringify(s)).join('\n') + '\n');
      }
      // eslint-disable-next-line no-await-in-loop
      await writeFileAtomic(path.join(stagingDir, '00_intake', 'requirement-card.md'), `${renderRequirementCard(requirement)}\n`);
      // eslint-disable-next-line no-await-in-loop
      const emptyB = emptyBoard(reqId, now);
      // eslint-disable-next-line no-await-in-loop
      await writeBoard(stagingDir, emptyB, { now, bump: false });
      // If the first current stage is verify (unusual custom flow), materialize VT now.
      if (state.stages[state.currentStageIndex]?.kind === 'verify') {
        // eslint-disable-next-line no-await-in-loop
        const mat = await materializeVerifyTasks({ runDir: stagingDir, runId: reqId, workflow, now });
        state.dataRevisions.board = mat.board.revision ?? 0;
        if (mat.added.length > 0) {
          // eslint-disable-next-line no-await-in-loop
          await writeVerifyBriefings({ runDir: stagingDir, state, workflow, requirement, board: mat.board });
        }
      }
      const startEvents = [
        { at: now, type: 'run/started', runId: reqId, revision: 1, source, ownerSessionId: actor.sessionId, requirementId: reqId },
        { at: now, type: 'intake/completed', runId: reqId, revision: 1, sources: manifestEntries.length, manifestSha256: manifestSha },
        { at: now, type: 'extraction/completed', runId: reqId, revision: 1, registered: extraction.registered.length, pending: extraction.pending.length },
        ...(unitRes.changed ? [{ at: now, type: 'ledger/enumerated', runId: reqId, revision: 1, coverageRevision: unitRes.coverageRevision, units: unitRes.unitCount, added: unitRes.added }] : []),
      ];
      // eslint-disable-next-line no-await-in-loop
      await writeFileAtomic(path.join(stagingDir, '.workflow', 'events.jsonl'), startEvents.map((e) => JSON.stringify(e)).join('\n') + '\n');
      // eslint-disable-next-line no-await-in-loop
      await writeFileAtomic(path.join(stagingDir, '.workflow', 'state.json'), jsonText(state));
      fault('after-start-staging', { target: 'start' });

      // ---- atomic visibility under the short global start lock ----
      // eslint-disable-next-line no-await-in-loop
      const commitResult = await withStartLock(layout.workDir, async (lease) => {
        if (indexFile) {
          const existing = await readJsonIfExists(indexFile).catch(() => null);
          if (existing && typeof existing.runId === 'string') {
            if (existing.candidateHash !== candidateHash) {
              throw reqError('IDEMPOTENCY_KEY_REUSED', `启动幂等键 ${idempotencyKey} 已用于不同候选（run ${existing.runId}）`, { key: idempotencyKey, existingRunId: existing.runId });
            }
            return { replay: existing };
          }
        }
        const occNow = await occFor(reqId);
        if (occNow.taken) {
          throw reqError('REQ_ID_TAKEN', `req-id 已被占用：${reqId}（新运行请换新 reqId 或省略该键；继续旧运行请用 materials_status/materials_resume）`, { reqId, existing: occNow.existing });
        }
        // BL-2/BL-3: never make the run visible under a lock we already lost.
        await assertLeaseOwned(lease);
        fault('before-start-rename', { target: 'start' });
        // Windows may report a transient EPERM/EACCES for a freshly created
        // directory; renameWithRetry retries those. A real existing target is
        // detected by EEXIST/ENOTEMPTY or by checking the path afterwards.
        if (await pathExists(layout.runDir)) {
          throw reqError('REQ_ID_TAKEN', `req-id 已被占用：${reqId}（rename 前发现目标存在）`, { reqId });
        }
        try {
          await renameWithRetry(stagingDir, layout.runDir, { retries: 8 });
        } catch (err) {
          if (err && ['EEXIST', 'ENOTEMPTY'].includes(err.code)) {
            throw reqError('REQ_ID_TAKEN', `req-id 已被占用：${reqId}（rename 阶段发现目标存在）`, { reqId });
          }
          if (err && ['EPERM', 'EACCES', 'EBUSY'].includes(err.code) && (await pathExists(layout.runDir))) {
            throw reqError('REQ_ID_TAKEN', `req-id 已被占用：${reqId}（rename 阶段发现目标存在）`, { reqId });
          }
          throw err;
        }
        fault('after-start-rename', { target: 'start' });
        // requirements/<id>.json is byte-identical to the snapshot.
        await assertLeaseOwned(lease);
        await mkdir(layout.requirementsDir, { recursive: true });
        await writeFileAtomic(layout.requirementFile, requirementText);
        fault('after-requirements-write', { target: 'start' });
        if (indexFile) {
          await mkdir(indexDir, { recursive: true });
          await writeJsonAtomic(indexFile, { key: idempotencyKey, runId: reqId, candidateHash, at: now });
        }
        return { committed: true };
      }, { purpose: 'start', clock, ...(opts.lockOptions ?? {}) });

      if (commitResult.replay) {
        // Another process committed the same idempotency key first: discard our staging.
        // eslint-disable-next-line no-await-in-loop
        await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
        // eslint-disable-next-line no-await-in-loop
        return replayStart(commitResult.replay);
      }

      // ---- initial evidence (best-effort; recovery restores) ----
      let evidenceWarning = null;
      try {
        // eslint-disable-next-line no-await-in-loop
        await buildEvidenceForState({ workspace: ws, runDir: layout.runDir, layout, state, requirement, seal: false, clock });
      } catch (err) {
        evidenceWarning = `初始证据构建失败（恢复会补建）：${err?.message ?? String(err)}`;
      }
      // eslint-disable-next-line no-await-in-loop
      const view = await buildStatusView({ workspace: ws, runDir: layout.runDir, state, requirement, workflow, preset, layout, clock });
      return {
        ok: true,
        status: 'started',
        started: true,
        replayed: false,
        runId: reqId,
        requirement,
        requirementCard: renderRequirementCard(requirement),
        manifest: manifestEntries,
        next: view.next,
        view,
        revision: 1,
        ...(evidenceWarning ? { evidenceWarning } : {}),
        text: `已启动 run ${reqId}（revision=1）；当前阶段 ${view.currentStage?.id}；下一步 ${view.next?.tool ?? '（无）'}`,
      };
    } catch (err) {
      if (stagingDir) {
        // eslint-disable-next-line no-await-in-loop
        await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
        // If rename already happened, failure is post-commit; do not delete the run.
      }
      if (err?.code === 'REQ_ID_TAKEN' && !explicitId && attempt < maxAttempts) {
        lastError = err;
        continue;
      }
      throw err;
    }
  }
  throw lastError ?? reqError('REQ_ID_TAKEN', '无法分配空闲 req-id');
}
