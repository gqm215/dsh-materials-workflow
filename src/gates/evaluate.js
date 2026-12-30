/**
 * Gate evaluation (spec §6.4.2): implicit manifest-integrity -> stage checks ->
 * implicit required-artifacts -> engine-enforced stage checks. Fail-closed:
 * unknown types, thrown checks and vacuous scopes all fail with structured
 * results; nothing is silently swallowed.
 *
 * `evaluateChecks` is pure with respect to the run state: it reads files but
 * never writes state or artifacts.
 */

import { readBoard } from '../run/board-lite.js';
import { hashText } from '../fsx.js';
import { isMaterialsError } from '../errors.js';
import { nowIso } from '../time.js';
import { getCheck } from './registry.js';
import './builtin/index.js';
import { engineEnforcedTypesForStage } from './catalog.js';
import { resolveDeclaredArtifacts, observeArtifacts } from '../run/artifacts.js';
import { isPlainObject } from '../run/util.js';

const CHECK_KIND = 'materials-workflow/check';
const EVIDENCE_LIMIT = 4096;

function truncateEvidence(evidence) {
  if (evidence === undefined || evidence === null) return undefined;
  let text;
  try {
    text = JSON.stringify(evidence);
  } catch {
    return { truncated: true, error: 'evidence not serializable' };
  }
  if (text === undefined) return undefined;
  if (Buffer.byteLength(text, 'utf8') <= EVIDENCE_LIMIT) return evidence;
  return {
    truncated: true,
    sha256: hashText(text),
    bytes: Buffer.byteLength(text, 'utf8'),
    preview: text.slice(0, 512),
  };
}

function normalizeFailures(result, type, detail) {
  const out = [];
  if (result && Array.isArray(result.failures)) {
    for (const f of result.failures) {
      if (typeof f === 'string') out.push({ code: 'CHECK_FAILED', message: f });
      else if (isPlainObject(f)) out.push({ ...f, code: f.code ?? 'CHECK_FAILED', message: f.message ?? detail ?? type });
    }
  }
  return out;
}

/**
 * Build the ordered check plan for a stage: implicit manifest-integrity,
 * declared stage checks, implicit required-artifacts, engine-enforced checks
 * (deduplicated by type — declared placement wins for ordering).
 */
export function buildCheckPlan({ stage, stageDef, workflow, requirement }) {
  const declared = Array.isArray(stageDef?.checks) ? stageDef.checks : [];
  const items = [];
  items.push({ type: 'manifest-integrity', params: {}, implicit: true, engine: true });
  for (const check of declared) {
    if (!isPlainObject(check) || typeof check.type !== 'string' || check.type.length === 0) {
      // fail-closed: malformed declared check entries are never silently skipped
      items.push({ type: 'invalid-check-entry', params: {}, implicit: false, engine: false, invalid: true });
      continue;
    }
    items.push({ type: check.type, params: check, implicit: false, engine: false });
  }
  items.push({ type: 'required-artifacts', params: {}, implicit: true, engine: true });
  // BL-8: engine-enforced checks are ALWAYS appended with normalized targets
  // (params: {} → candidate / canonical files / full context). A declared check
  // of the same type is evaluated too, but can never replace or weaken these.
  const enforced = engineEnforcedTypesForStage(stage?.kind, { workflow, requirement, stageId: stage?.id ?? null });
  const seenEnforced = new Set();
  for (const type of enforced) {
    if (seenEnforced.has(type)) continue;
    seenEnforced.add(type);
    items.push({ type, params: {}, implicit: false, engine: true });
  }
  return items;
}

/**
 * Evaluate all checks for a stage submission.
 *
 * @param {object} input
 * @param {string} input.workspace
 * @param {string} input.runDir
 * @param {object} input.state
 * @param {object} input.stage      state stage record (has id/kind)
 * @param {object} input.stageDef   workflow stage definition
 * @param {object} input.requirement
 * @param {object} input.workflow
 * @param {object} [input.preset]
 * @param {object} [input.layout]
 * @param {object[]} [input.artifacts] observation list from observeArtifacts
 * @param {object} [input.artifactObs] map path -> observation
 * @param {() => Date} [input.clock]
 * @returns {Promise<{ok:boolean, results:object[], failedChecks:object[]}>}
 */
export async function evaluateChecks({
  workspace,
  runDir,
  state,
  stage,
  stageDef = null,
  requirement,
  workflow = null,
  preset = null,
  layout = null,
  artifacts = null,
  artifactObs = null,
  clock,
  extra = {},
}) {
  const now = nowIso(clock);
  const def = stageDef ?? (workflow?.stages ?? []).find((s) => s.id === stage.id) ?? {};
  const declaredArtifacts = resolveDeclaredArtifacts(def, requirement);
  let obs = artifactObs;
  let list = artifacts;
  if (!obs || !list) {
    const observed = await observeArtifacts(runDir, declaredArtifacts);
    obs = obs ?? observed.obs;
    list = list ?? observed.list;
  }
  const board = await readBoard(runDir, { runId: state.runId });
  const ctx = {
    workspace,
    runDir,
    state,
    stage,
    stageDef: def,
    requirement,
    workflow,
    preset,
    layout,
    declaredArtifacts,
    artifactObs: obs,
    artifacts: list,
    board,
    now,
    ...extra,
  };
  const plan = buildCheckPlan({ stage, stageDef: def, workflow, requirement });
  const results = [];
  let seq = 0;
  for (const item of plan) {
    seq += 1;
    const checkId = `VG-${stage.id}-${String(seq).padStart(2, '0')}`;
    const started = Date.now();
    const fn = getCheck(item.type);
    let raw;
    let thrown = null;
    if (item.invalid) {
      raw = {
        ok: false,
        code: 'CHECK_CONFIG_ERROR',
        detail: 'stage.checks 中存在非对象或缺少 type 的非法声明条目（配置错误=fail-closed）',
        scope: { examined: 0, emptyReason: 'invalid declared check entry' },
        failures: [{ code: 'CHECK_CONFIG_ERROR', message: 'stage.checks 中存在非对象或缺少 type 的非法声明条目' }],
      };
    } else if (typeof fn !== 'function') {
      raw = {
        ok: false,
        code: 'CHECK_NOT_IMPLEMENTED',
        detail: `检查类型 ${item.type} 未注册/未实现（fail-closed，绝不通过）`,
        scope: { examined: 0, emptyReason: `unknown check type ${item.type}` },
        failures: [{ code: 'CHECK_NOT_IMPLEMENTED', message: `检查类型 ${item.type} 未注册/未实现` }],
      };
    } else {
      try {
        raw = await fn(ctx, item.params ?? {});
      } catch (err) {
        thrown = err;
      }
    }
    let ok;
    let scope;
    let evidence;
    let failures;
    let detail;
    let sample;
    let allowEmpty = item.params?.allowEmpty === true;
    if (thrown) {
      const code = isMaterialsError(thrown)
        ? (thrown.code === 'CHECK_CONFIG_ERROR' ? 'CHECK_CONFIG_ERROR' : 'CHECK_THREW')
        : 'CHECK_THREW';
      ok = false;
      scope = { examined: 0, error: thrown?.message ?? String(thrown) };
      evidence = { error: { name: thrown?.name ?? 'Error', message: thrown?.message ?? String(thrown), code: thrown?.code ?? null } };
      failures = [{ code, message: thrown?.message ?? String(thrown) }];
      detail = thrown?.message ?? String(thrown);
    } else if (!isPlainObject(raw)) {
      ok = false;
      scope = { examined: 0, error: 'check returned non-object' };
      failures = [{ code: 'CHECK_THREW', message: `检查 ${item.type} 返回值不是对象` }];
      detail = failures[0].message;
    } else {
      ok = raw.ok === true;
      scope = isPlainObject(raw.scope) ? raw.scope : { examined: 0, error: 'missing scope' };
      if (!isPlainObject(raw.scope)) failures = [{ code: 'CHECK_THREW', message: `检查 ${item.type} 未返回 scope 对象` }];
      else failures = normalizeFailures(raw, item.type, raw.detail);
      if (!isPlainObject(raw.scope)) ok = false;
      evidence = raw.evidence;
      detail = raw.detail;
      sample = raw.sample;
      if (raw.allowEmpty === true) allowEmpty = true;
      if (raw.code) failures = failures.length > 0 ? failures : [{ code: raw.code, message: raw.detail ?? raw.code }];
      // A check returning failures while claiming ok:true is inconsistent → fail.
      if (ok && failures.length > 0) {
        ok = false;
        if (!detail) detail = failures.map((f) => f.message).join('; ');
      }
    }
    // Vacuous-check rule (§6.4.1): examined===0 fails unless allowEmpty:true AND emptyReason.
    if (ok && scope.examined === 0) {
      const emptyReason = typeof scope.emptyReason === 'string' ? scope.emptyReason.trim() : '';
      if (!(allowEmpty && emptyReason.length > 0)) {
        ok = false;
        failures.push({
          code: 'VACUOUS_CHECK',
          message: `检查 ${item.type} 的 scope.examined=0 且未以 allowEmpty:true + emptyReason 显式声明（禁止空泛通过）`,
        });
        detail = detail ? `${detail}；VACUOUS_CHECK` : 'VACUOUS_CHECK：检查范围为空';
      }
    }
    if (!ok && failures.length === 0) {
      failures.push({ code: 'CHECK_FAILED', message: detail ?? `检查 ${item.type} 未通过` });
    }
    if (!ok && !detail) detail = failures.map((f) => f.message).join('; ');
    const provenance = item.type === 'command' ? 'workflow-declared' : 'engine-verified';
    const result = {
      schemaVersion: 2,
      kind: CHECK_KIND,
      checkId,
      stageId: stage.id,
      type: item.type,
      ok: Boolean(ok),
      detail: detail ?? (ok ? 'ok' : 'failed'),
      scope,
      ...(truncateEvidence(evidence) !== undefined ? { evidence: truncateEvidence(evidence) } : {}),
      ...(sample !== undefined ? { sample } : {}),
      ...(failures.length > 0 ? { failures } : {}),
      provenance,
      ...(item.implicit ? { implicit: true } : {}),
      ...(item.engine ? { engine: true } : {}),
      at: now,
      durationMs: Math.max(0, Date.now() - started),
    };
    results.push(result);
  }
  const failedChecks = results.filter((r) => !r.ok);
  return { ok: failedChecks.length === 0, results, failedChecks };
}

export default evaluateChecks;
