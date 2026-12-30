/**
 * Read-only replay entry points (spec §2.3, §7.4, §7.5.4; TEST-PROOF-04):
 *   - recheck(workspace, runId, gateId?) — recompute deterministic gates and
 *     compare with committed state checks (exit 0 pass / 1 fail / 2 unreadable
 *     / 3 drift);
 *   - reproduceClaim(workspace, runId, claimId) — re-resolve a claim's anchors
 *     and quotes (semantic support is NOT proven here);
 *   - deepVerifyEvidence(workspace, runId, base) — shallow result + re-run all
 *     claim/gate reproductions for `evidence verify --deep`.
 *
 * Nothing here writes run/evidence state.
 */

import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { readJsonIfExists, hashText } from '../fsx.js';
import { MaterialsError } from '../errors.js';
import { nowIso } from '../time.js';
import { resolveWorkspace } from '../run/paths.js';
import { loadRunForRead } from '../run/resolve.js';
import { validateState } from '../schema/state.js';
import { RUN_PATHS } from '../constants.js';
import { isPlainObject } from '../run/util.js';
import { evaluateChecks } from '../gates/evaluate.js';
import { publishIntegrity, cleanupCheck } from '../gates/builtin/publish.js';
import { reproduceClaimData, computeKeyClaims } from './claims.js';

async function loadForReplay(workspace, runId) {
  const ws = resolveWorkspace(workspace);
  const rec = await loadRunForRead(ws, runId, { validate: null });
  if (rec.v1) {
    throw new MaterialsError('LEGACY_RUN_READ_ONLY', { message: `v1 run ${runId} 只读；请先 materials migrate --run ${runId}` });
  }
  const check = validateState(rec.state, { mode: 'read' });
  if (!check.ok) {
    throw new MaterialsError('RUN_UNREADABLE', { message: `运行状态不满足 v2 契约：${runId}`, details: { runId, errors: check.errors } });
  }
  let workflow = await readJsonIfExists(path.join(rec.runDir, RUN_PATHS.definitionSnapshot)).catch(() => null);
  let preset = await readJsonIfExists(path.join(rec.runDir, RUN_PATHS.presetSnapshot)).catch(() => null);
  if (!workflow) {
    // Legacy archived runs may not have a v2 definition snapshot; synthesis is
    // only used for the "no checks" fallback.
    workflow = { id: 'unknown', version: '0.0.0', stages: [] };
  }
  if (!preset) preset = { id: 'unknown', version: '0.0.0' };
  return { ws, rec, state: rec.state, runDir: rec.runDir, requirement: rec.requirement, layout: rec.layout, workflow, preset };
}

function stageIdFromGate(gateId, state) {
  if (typeof gateId !== 'string' || gateId.length === 0) return { stageId: null, checkId: null };
  const m = /^VG-(.+)-(\d+)$/.exec(gateId);
  if (m) {
    const stageId = m[1];
    if ((state.stages ?? []).some((s) => s.id === stageId)) return { stageId, checkId: gateId };
  }
  if ((state.stages ?? []).some((s) => s.id === gateId)) return { stageId: gateId, checkId: null };
  return { stageId: null, checkId: null };
}

function chooseStage({ state, workflow, gateId }) {
  const parsed = stageIdFromGate(gateId, state);
  if (parsed.stageId) return { stage: state.stages.find((s) => s.id === parsed.stageId), focusCheckId: parsed.checkId };
  if (typeof gateId === 'string' && gateId.length > 0) {
    // A check type or check id in a recorded stage?
    for (const st of state.stages ?? []) {
      const found = (st.lastChecks ?? []).find((c) => c.checkId === gateId || c.type === gateId);
      if (found) return { stage: st, focusCheckId: found.checkId };
    }
    throw new MaterialsError('INVALID_ARGUMENT', { message: `找不到 gate：${gateId}（应为 VG-<stage>-<nn>、阶段 id 或已记录的检查类型）` });
  }
  const cur = state.stages?.[state.currentStageIndex];
  if (cur && ['work', 'render', 'verify'].includes(cur.kind)) return { stage: cur, focusCheckId: null };
  // Completed runs (currentStageIndex == stages.length) or approval/publish: use
  // the last stage that has recorded checks.
  for (let i = (state.stages?.length ?? 0) - 1; i >= 0; i -= 1) {
    if ((state.stages[i].lastChecks ?? []).length > 0) return { stage: state.stages[i], focusCheckId: null };
  }
  return { stage: cur ?? null, focusCheckId: null };
}

/**
 * Recompute deterministic gates for a stage (pure; never writes).
 * Returns `{ok, drift, exitCode, runId, stageId, gateId, results, comparisons, checkedAt}`.
 */
export async function recheck(workspace, runId, gateId = null, opts = {}) {
  const env = await loadForReplay(workspace, runId);
  const { ws, state, runDir, requirement, layout, workflow, preset } = env;
  const chosen = chooseStage({ state, workflow, gateId });
  if (!chosen.stage) {
    throw new MaterialsError('INVALID_ARGUMENT', { message: `run ${runId} 没有可复跑的阶段` });
  }
  const stageDef = (workflow.stages ?? []).find((s) => s.id === chosen.stage.id) ?? { id: chosen.stage.id, kind: chosen.stage.kind, artifacts: [], checks: [] };
  const recorded = new Map((chosen.stage.lastChecks ?? []).map((c) => [c.checkId, c]));
  let results;
  if (chosen.stage.kind === 'builtin-publish') {
    // Publish-stage checks are the engine's publish gates (publish-integrity,
    // cleanup-check), not the generic work-stage plan (manifest/required-
    // artifacts). Re-running the generic plan here made every deep evidence
    // verification of a completed, published run drift on VG-publish-01/02.
    const at = nowIso(opts.clock);
    const pubCtx = {
      workspace: ws,
      runDir,
      state,
      stage: chosen.stage,
      stageDef,
      requirement,
      workflow,
      preset,
      layout,
      clock: opts.clock,
      now: at,
    };
    const pi = await publishIntegrity(pubCtx);
    const cc = await cleanupCheck(pubCtx);
    const toResult = (seq, type, raw) => ({
      schemaVersion: 2,
      kind: 'materials-workflow/check',
      checkId: `VG-publish-${String(seq).padStart(2, '0')}`,
      stageId: chosen.stage.id,
      type,
      ok: raw?.ok === true,
      detail: raw?.detail ?? (raw?.ok === true ? 'ok' : 'failed'),
      scope: isPlainObject(raw?.scope) ? raw.scope : {},
      ...(Array.isArray(raw?.failures) && raw.failures.length > 0 ? { failures: raw.failures } : {}),
      provenance: 'engine-verified',
      at,
      durationMs: 0,
    });
    results = [toResult(1, 'publish-integrity', pi), toResult(2, 'cleanup-check', cc)];
  } else {
    const ev = await evaluateChecks({
      workspace: ws,
      runDir,
      state,
      stage: chosen.stage,
      stageDef,
      requirement,
      workflow,
      preset,
      layout,
      clock: opts.clock,
    });
    results = ev.results;
  }
  if (chosen.focusCheckId) {
    const focus = results.find((r) => r.checkId === chosen.focusCheckId || r.type === chosen.focusCheckId);
    if (!focus) {
      throw new MaterialsError('INVALID_ARGUMENT', { message: `阶段 ${chosen.stage.id} 没有检查 ${chosen.focusCheckId}` });
    }
    results = [focus];
  }
  const comparisons = [];
  let drift = false;
  for (const r of results) {
    const rec = recorded.get(r.checkId) ?? (chosen.focusCheckId ? null : (chosen.stage.lastChecks ?? []).find((c) => c.type === r.type));
    const entry = {
      checkId: r.checkId,
      type: r.type,
      ok: r.ok,
      recorded: rec ? { checkId: rec.checkId, ok: rec.ok, type: rec.type } : null,
      drift: false,
      reason: null,
    };
    if (rec) {
      if (rec.type && rec.type !== r.type) { entry.drift = true; entry.reason = 'check-type-changed'; }
      else if (rec.ok === true && r.ok === false) { entry.drift = true; entry.reason = 'recorded-pass-now-fails'; }
      else if (rec.ok === false && r.ok === true) { entry.reason = 'recorded-fail-now-passes'; }
    }
    if (entry.drift) drift = true;
    comparisons.push(entry);
  }
  const ok = results.every((r) => r.ok === true);
  const exitCode = drift ? 3 : ok ? 0 : 1;
  const checkedAt = nowIso(opts.clock);
  const inputs = [];
  for (const rel of ['00_intake/manifest.jsonl', '20_corpus/claims.jsonl', '30_draft/draft.md', '30_draft/traceability.json', '50_final/traceability.json', '50_final/final-map.json', '50_final/render.json']) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const bytes = await readFile(path.join(runDir, ...rel.split('/')));
      inputs.push({ path: rel, sha256: hashText(bytes) });
    } catch { /* optional input */ }
  }
  return {
    ok,
    drift,
    exitCode,
    runId,
    stageId: chosen.stage.id,
    gateId: chosen.focusCheckId ?? gateId ?? null,
    results,
    comparisons,
    checkedAt,
    reproduce: {
      argv: ['node', 'bin/materials.mjs', 'verify', '--workspace', ws, '--run', runId, ...(gateId ? ['--gate', gateId] : [])],
      cwd: ws,
      inputs,
      mode: 'read-only; does not modify state/evidence',
    },
  };
}

/**
 * Re-run a single claim's anchors/quotes and return the deterministic output
 * with `outputDigest` (sha256) for deep evidence comparison.
 */
export async function reproduceClaim(workspace, runId, claimId, opts = {}) {
  const ws = resolveWorkspace(workspace);
  const rec = await loadRunForRead(ws, runId, { validate: null });
  if (rec.v1) throw new MaterialsError('LEGACY_RUN_READ_ONLY', { message: `v1 run ${runId} 只读；请先 materials migrate --run ${runId}` });
  const check = validateState(rec.state, { mode: 'read' });
  if (!check.ok) throw new MaterialsError('RUN_UNREADABLE', { message: `运行状态不满足 v2 契约：${runId}`, details: { runId, errors: check.errors } });
  if (typeof claimId !== 'string' || claimId.length === 0) {
    throw new MaterialsError('INVALID_ARGUMENT', { message: 'claim 需要 --claim <C-id>' });
  }
  const res = await reproduceClaimData({ runDir: rec.runDir, requirement: rec.requirement, claimId });
  const exitCode = res.ok ? 0 : res.missing ? 2 : 1;
  return {
    ok: res.ok,
    exitCode,
    runId,
    claimId,
    output: res.output,
    sha256: res.sha256,
    sample: res.sample ?? [],
    failures: res.failures ?? [],
    semanticSupport: 'not-proven-by-engine',
    checkedAt: nowIso(opts.clock),
  };
}

/**
 * Deep evidence verification (§7.5.4, C-09/N-14): takes the shallow result and
 * re-runs every claim/gate reproduction recorded in the proof pack. Any
 * mismatch is reported as an issue (exit 3). Legacy archives skip deep re-runs
 * (v0.2 does not re-verify v1 runs).
 */
export async function deepVerifyEvidence(workspace, runId, base, opts = {}) {
  const ws = resolveWorkspace(workspace);
  let rec;
  try {
    rec = await loadRunForRead(ws, runId, { validate: null });
  } catch {
    rec = null;
  }
  const legacy = Boolean(rec && !rec.v1 && (rec.state?.migratedFrom || rec.state?.readOnly === true || rec.state?.legacy === true));
  const issues = [...(base?.issues ?? [])];
  if (legacy) {
    return { ...base, deep: true, deepSkipped: true, deepReason: 'legacy-archive-not-reverified', issues, ok: issues.length === 0, exitCode: issues.length === 0 ? 0 : 3 };
  }
  if (!rec || rec.v1) {
    issues.push({ file: 'state.json', reason: 'deep-unreadable-run', expectedSha256: null, actualSha256: null });
    return { ...base, deep: true, ok: false, exitCode: 3, issues };
  }
  let evidenceDir = rec.layout?.evidenceDir ?? path.join(ws, 'evidence', runId);
  let reproductions = null;
  try {
    reproductions = JSON.parse(await readFile(path.join(evidenceDir, 'reproductions.json'), 'utf8'));
  } catch {
    reproductions = null;
  }
  if (!isPlainObject(reproductions) || !Array.isArray(reproductions.reproductions)) {
    issues.push({ file: 'reproductions.json', reason: 'deep-missing-reproductions', expectedSha256: null, actualSha256: null });
    return { ...base, deep: true, ok: false, exitCode: 3, issues };
  }
  const entries = reproductions.reproductions;
  let claimChecked = 0;
  let gateChecked = 0;
  const skipped = [];
  // Key claims are always re-run even if reproductions.json lacks an entry.
  let keyClaimIds = [];
  try {
    keyClaimIds = await computeKeyClaims(rec.runDir);
  } catch {
    keyClaimIds = [];
  }
  const claimEntries = new Map();
  for (const rep of entries) {
    if (rep?.kind === 'claim' && typeof (rep.claimId ?? rep.subject) === 'string') claimEntries.set(rep.claimId ?? rep.subject, rep);
  }
  for (const id of keyClaimIds) if (!claimEntries.has(id)) claimEntries.set(id, { kind: 'claim', claimId: id, command: `node bin/materials.mjs claim --run ${runId} --claim ${id}` });
  for (const [claimId, rep] of claimEntries) {
    // eslint-disable-next-line no-await-in-loop
    const res = await reproduceClaim(ws, runId, claimId, opts);
    claimChecked += 1;
    if (!res.ok) {
      issues.push({ file: 'reproductions.json', reason: `deep-claim-reproduction-failed:${claimId}`, expectedSha256: null, actualSha256: res.sha256 ?? null });
      continue;
    }
    const expected = rep?.output?.sha256 ?? rep?.outputDigest ?? null;
    if (typeof expected === 'string' && expected !== res.sha256) {
      issues.push({ file: 'reproductions.json', reason: `deep-claim-digest-mismatch:${claimId}`, expectedSha256: expected, actualSha256: res.sha256 });
    }
  }
  for (const rep of entries) {
    if (rep?.kind !== 'gate') continue;
    const gateId = rep.gateId ?? rep.subject ?? null;
    if (typeof gateId !== 'string' || gateId.length === 0) { skipped.push('gate-without-id'); continue; }
    if (rep.stageId && !(rec.state.stages ?? []).some((s) => s.id === rep.stageId)) {
      skipped.push(`gate-stage-missing:${rep.stageId}`);
      continue;
    }
    let res;
    try {
      // eslint-disable-next-line no-await-in-loop
      res = await recheck(ws, runId, gateId, opts);
    } catch (e) {
      issues.push({ file: 'checks.json', reason: `deep-gate-reproduction-failed:${gateId}:${e?.code ?? e?.message ?? 'error'}`, expectedSha256: null, actualSha256: null });
      continue;
    }
    gateChecked += 1;
    if (!res.ok || res.drift) {
      issues.push({ file: 'checks.json', reason: `deep-gate-mismatch:${gateId}:${res.drift ? 'drift' : 'fail'}`, expectedSha256: null, actualSha256: null });
    }
    if (rep.ok === true && res.ok !== true) {
      issues.push({ file: 'checks.json', reason: `deep-gate-recorded-pass-now-fails:${gateId}`, expectedSha256: null, actualSha256: null });
    }
  }
  for (const rep of entries) {
    if (rep?.kind === 'validator') skipped.push(`validator-not-rerun:${rep.subject ?? rep.gateId ?? '?'}`);
  }
  const ok = issues.length === 0 && (base?.ok !== false);
  return {
    ...base,
    deep: true,
    deepSkipped: false,
    deep: true,
    deepChecked: { claims: claimChecked, gates: gateChecked, validators: 0, skipped },
    issues,
    ok,
    exitCode: ok ? 0 : 3,
  };
}

export default { recheck, reproduceClaim, deepVerifyEvidence };
