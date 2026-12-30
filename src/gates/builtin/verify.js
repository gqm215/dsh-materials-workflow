/**
 * Verification / task-board gates (spec §6.4.1, §6.7.3, §6.2.1):
 *   verification-complete, tasks-complete, plan-board.
 *
 * verification-complete (BL-2/BL-3/BL-4/BL-9):
 *   - every VT declared in workflow.verification.tasks must be materialized and done;
 *   - report bytes are bound to the claim session's submitted record:
 *     sha256(reportFile) === task.result.reportSha256,
 *     report.verdict === task.result.verdict,
 *     report.verifier.sessionId === task.result.by.sessionId; report.subjects
 *     must equal the engine recomputation for the CURRENT candidate bytes;
 *     anything else is tampered/stale and the VT is reopened by the caller;
 *   - findings: status ∈ {open, resolved}; `accepted`/`closed` never hide a
 *     blocking/major finding (strict open = status !== 'resolved');
 *   - rubric: thresholds ONLY from the engine rubric snapshot (report-supplied
 *     thresholds are rejected as RUBRIC_THRESHOLD_TAMPERED; weightedAverage is
 *     recomputed and self-reported values are not trusted — see rubric-eval.js);
 *   - key claims = key:true ∪ acceptance-evidence claims; acceptance verdicts
 *     must agree with the final traceability matrix.
 */

import path from 'node:path';
import { readJsonIfExists } from '../../fsx.js';
import { readBoard, listVerifyTasks } from '../../run/board-lite.js';
import { computeKeyClaimIds } from '../../run/key-claims.js';
import {
  verifyFreshness,
  missingVerifyTasks,
  openBlockingOrMajorStrict,
  invalidFindingStatuses,
} from '../../run/verify-freshness.js';
import { validateReportShape } from '../../run/verify.js';
import { loadRubricContext, evaluateRubric } from '../rubric-eval.js';
import {
  claimsInfo,
  fail,
  failure,
  ok,
  readJsonSafe,
  traceabilityFinalInfo,
} from './helpers.js';

async function readReport(runDir, taskId) {
  return readJsonIfExists(path.join(path.resolve(runDir), '40_verify', 'verifications', `${taskId}.json`)).catch(() => null);
}

export async function verificationComplete(ctx, params = {}) {
  const runDir = path.resolve(ctx.runDir);
  const board = await readBoard(runDir, { runId: ctx.state.runId });
  const vt = listVerifyTasks(board);
  const failures = [];
  const fail = (code, message, extra = {}) => failures.push(failure(code, message, extra));
  const scopeBase = {
    examined: 0, tasks: vt.length, expectedTasks: (ctx.workflow?.verification?.tasks ?? []).length,
    done: 0, blocking: 0, major: 0, domainsCovered: [], keyClaims: 0, acceptance: 0, rubric: null,
  };
  if (vt.length === 0) {
    return failCheck(scopeBase, [failure('NO_VERIFY_TASKS', 'verify 阶段没有物化任何 VT 任务，无法通过独立验证闸门')]);
  }
  // (1) every configured verification task must be materialized (no shrinking the board).
  const missing = missingVerifyTasks({ workflow: ctx.workflow, board });
  for (const m of missing.missing) fail('VERIFY_TASK_MISSING', m.message, { ref: m.taskDefId });

  // (2) binding: report bytes / session / verdict / subject vs current candidate.
  const freshness = await verifyFreshness({ runDir, state: ctx.state, requirement: ctx.requirement, board });
  for (const issue of freshness.issues) fail(issue.code, issue.message, { ref: issue.taskId, taskId: issue.taskId });
  const staleTaskIds = new Set([...freshness.staleTaskIds, ...freshness.tamperedTaskIds]);

  const keyIds = await computeKeyClaimIds({ runDir });
  const reports = new Map();
  let done = 0;
  let openBlocking = 0;
  let openMajor = 0;
  for (const task of vt) {
    if (task.status !== 'done') {
      fail('TASK_NOT_DONE', `验证任务 ${task.id} 尚未完成（status=${task.status}）`, { ref: task.id });
      continue;
    }
    done += 1;
    // eslint-disable-next-line no-await-in-loop -- small fixed VT list
    const report = await readReport(runDir, task.id);
    if (!report || typeof report !== 'object') {
      // freshness already reported VERIFY_REPORT_TAMPERED; keep a specific marker.
      fail('VERIFY_REPORT_TAMPERED', `验证任务 ${task.id} 标为 done 但没有可读报告（恢复应重开该任务）`, { ref: task.id });
      staleTaskIds.add(task.id);
      continue;
    }
    reports.set(task.id, report);
    const boardSession = task.result?.by?.sessionId ?? null;
    // shape: actor session comes from the BOARD claim record, never from the report itself
    const shape = validateReportShape(report, {
      task,
      runId: ctx.state.runId,
      requirement: ctx.requirement,
      actorSessionId: boardSession,
      keyClaims: keyIds,
    });
    for (const e of shape.errors) fail(e.code ?? 'VERIFY_REPORT_INVALID', `${task.id}: ${e.message}`, e.ref ? { ref: e.ref } : {});
    // strict finding status enum (open|resolved only); accepted/closed never hide blocking/major
    for (const bad of invalidFindingStatuses(report)) {
      fail('VERIFY_FINDING_STATUS_INVALID', `验证任务 ${task.id} 的 finding ${String(bad.id ?? '?')} 状态非法：${String(bad.status)}（只允许 open|resolved；accepted/closed 不得隐藏发现）`, { ref: task.id });
    }
    // board verdict must be pass and agree with the report (freshness checks the report hash/session/verdict binding)
    if (report.verdict !== 'pass') fail('VERIFY_VERDICT_FAILED', `验证任务 ${task.id} verdict=${String(report.verdict)}（必须为 pass）`, { ref: task.id });
    if (task.result?.verdict !== undefined && task.result.verdict !== 'pass') fail('VERIFY_VERDICT_FAILED', `验证任务 ${task.id} 提交时记录的 verdict=${String(task.result.verdict)}（必须为 pass）`, { ref: task.id });
    for (const f of openBlockingOrMajorStrict(report)) {
      if (f.severity === 'blocking') openBlocking += 1;
      else openMajor += 1;
      fail('VERIFY_OPEN_FINDING', `验证任务 ${task.id} 存在 open ${f.severity} finding：${f.issue ?? f.id ?? ''}`, { ref: task.id });
    }
  }
  // (3) critical domains covered by a passing done task.
  const criticalDomains = ctx.workflow?.verification?.criticalDomains ?? [];
  const domainsCovered = [];
  for (const domain of criticalDomains) {
    const covering = vt.find((t) => t.status === 'done' && (t.covers ?? []).includes(domain) && reports.get(t.id)?.verdict === 'pass' && (reports.get(t.id)?.domains ?? []).includes(domain));
    if (covering) domainsCovered.push(domain);
    else fail('VERIFY_DOMAIN_UNCOVERED', `关键领域 ${domain} 未被任何通过的 done 验证任务覆盖`, { ref: domain });
  }
  // (4) key claims: key:true ∪ acceptance-referenced claims must each be confirmed.
  for (const id of keyIds) {
    const verdicts = [];
    for (const report of reports.values()) {
      for (const kc of report.keyClaims ?? []) if (kc && kc.claimId === id) verdicts.push(kc.verdict);
    }
    if (verdicts.length === 0) fail('VERIFY_KEY_CLAIM_UNCOVERED', `关键结论 ${id} 没有任何验证报告 verdict`, { ref: id });
    else if (verdicts.some((v) => v !== 'confirmed')) fail('VERIFY_KEY_CLAIM_NOT_CONFIRMED', `关键结论 ${id} 存在非 confirmed 的 verdict：${verdicts.join(',')}`, { ref: id });
  }
  // (5) acceptance vs final traceability matrix.
  const trace = await traceabilityFinalInfo(ctx);
  const traceRows = new Map((trace.doc?.rows ?? []).filter((r) => r && typeof r.id === 'string').map((r) => [r.id, r]));
  const acceptanceIds = (ctx.requirement.acceptance ?? []).map((a) => a.id);
  for (const id of acceptanceIds) {
    const row = traceRows.get(id);
    if (!row) {
      fail('ACCEPTANCE_STATUS_CONFLICT', `验收项 ${id} 在 50_final/traceability.json 中没有对应行`, { ref: id });
      continue;
    }
    const verdicts = [];
    for (const report of reports.values()) {
      for (const a of report.acceptance ?? []) if (a && a.id === id) verdicts.push(a.verdict);
    }
    if (verdicts.length === 0) {
      fail('VERIFY_ACCEPTANCE_UNCOVERED', `验收项 ${id} 没有验证报告 verdict`, { ref: id });
      continue;
    }
    const status = row.status;
    if (status === 'met' && !verdicts.includes('met')) fail('ACCEPTANCE_STATUS_CONFLICT', `验收项 ${id} 追踪矩阵为 met，但验证结论为 ${verdicts.join(',')}`, { ref: id });
    if (status === 'partial' && !verdicts.includes('partial')) fail('ACCEPTANCE_STATUS_CONFLICT', `验收项 ${id} 追踪矩阵为 partial，但验证结论为 ${verdicts.join(',')}`, { ref: id });
    if (status === 'unmet' && !verdicts.includes('unmet')) fail('ACCEPTANCE_STATUS_CONFLICT', `验收项 ${id} 追踪矩阵为 unmet，但验证结论为 ${verdicts.join(',')}`, { ref: id });
    if (!['met', 'partial', 'unmet'].includes(status)) fail('ACCEPTANCE_STATUS_CONFLICT', `验收项 ${id} 追踪矩阵状态非法：${String(status)}`, { ref: id });
  }
  // (6) rubric: engine snapshot thresholds only (BL-3); report thresholds rejected.
  const rubricCtx = await loadRubricContext({ runDir, state: ctx.state, workflow: ctx.workflow, preset: ctx.preset });
  for (const issue of rubricCtx.issues) fail(issue.code, issue.message);
  let rubricComputed = null;
  const rubricRelevant = rubricCtx.required || reports.size > 0 && [...reports.values()].some((r) => r.rubric && typeof r.rubric === 'object');
  if (rubricRelevant && rubricCtx.rubric) {
    const ev = evaluateRubric({ rubric: rubricCtx.rubric, reports: [...reports.values()], openBlockingMajor: openBlocking + openMajor, required: rubricCtx.required });
    for (const issue of ev.issues) fail(issue.code, issue.message);
    rubricComputed = ev.computed;
  } else if (rubricCtx.required && !rubricCtx.rubric) {
    // loadRubricContext already added RUBRIC_SNAPSHOT_MISSING
    rubricComputed = null;
  }

  const scope = {
    examined: Math.max(1, vt.length + keyIds.length + acceptanceIds.length + (rubricRelevant ? 1 : 0)),
    tasks: vt.length,
    expectedTasks: (ctx.workflow?.verification?.tasks ?? []).length,
    done,
    blocking: openBlocking,
    major: openMajor,
    domainsCovered,
    keyClaims: keyIds.length,
    keyClaimsConfirmed: keyIds.filter((id) => {
      const vs = [];
      for (const report of reports.values()) for (const kc of report.keyClaims ?? []) if (kc?.claimId === id) vs.push(kc.verdict);
      return vs.length > 0 && vs.every((v) => v === 'confirmed');
    }).length,
    acceptance: acceptanceIds.length,
    rubric: rubricComputed,
    rubricApplied: Boolean(rubricRelevant && rubricCtx.rubric),
    rubricSnapshotSha256: rubricCtx.rubricSha256 ?? null,
    staleTaskIds: [...staleTaskIds],
    tamperedTaskIds: freshness.tamperedTaskIds,
    reportBinding: freshness.tasks,
    reports: [...reports.keys()],
  };
  if (failures.length > 0) {
    const failed = failCheck(scope, failures);
    failed.scope.staleTaskIds = [...staleTaskIds];
    return failed;
  }
  return ok(scope, { reports: Object.fromEntries([...reports.entries()].map(([id, r]) => [id, r.verifier?.sessionId ?? null])), staleTaskIds: [], rubric: rubricComputed });
}

function failCheck(scope, failures) {
  return { ok: false, scope, failures, detail: failures.map((f) => f.message).join('; ') };
}

export async function tasksComplete(ctx, params = {}) {
  const board = await readBoard(ctx.runDir, { runId: ctx.state.runId });
  const stageDef = (ctx.workflow?.stages ?? []).find((s) => s.id === ctx.stage.id) ?? {};
  const policy = stageDef.taskPolicy ?? {};
  const required = policy.required === true;
  const minTasks = Number.isInteger(policy.minTasks) ? policy.minTasks : 1;
  const tasks = (board.tasks ?? []).filter((t) => t.kind !== 'verify' && t.stageId === ctx.stage.id);
  const done = tasks.filter((t) => t.status === 'done').length;
  const failed = tasks.filter((t) => t.status === 'failed').length;
  const failures = [];
  for (const t of tasks) {
    if (t.status === 'failed') failures.push(failure('TASK_FAILED', `任务 ${t.id} 处于 failed（v0.2 无 cancelled；需 owner reopen 或修复）`, { ref: t.id }));
    else if (t.status !== 'done') failures.push(failure('TASK_NOT_DONE', `任务 ${t.id} 未完成（status=${t.status}）`, { ref: t.id }));
  }
  if (required) {
    if (tasks.length === 0) failures.push(failure('TASKS_REQUIRED_EMPTY', `阶段 ${ctx.stage.id} 要求至少 ${minTasks} 个任务（实际 0）`));
    if (tasks.length < minTasks) failures.push(failure('TASKS_TOO_FEW', `阶段 ${ctx.stage.id} 任务数 ${tasks.length} < minTasks=${minTasks}`));
    if (Array.isArray(policy.kinds)) {
      for (const kind of policy.kinds) {
        if (!tasks.some((t) => t.kind === kind || (t.coversTaskDefId ?? t.taskDefId) === kind)) {
          failures.push(failure('TASKS_KIND_MISSING', `阶段 ${ctx.stage.id} 缺少声明类型任务：${kind}`, { ref: kind }));
        }
      }
    }
  }
  const scope = { examined: tasks.length, tasks: tasks.length, done, failed, required };
  if (tasks.length === 0 && !required) {
    if (params.allowEmpty === true) return ok({ ...scope, emptyReason: params.emptyReason ?? 'allowEmpty:true（本阶段无任务）' }, undefined, { allowEmpty: true });
    return fail(scope, [failure('VACUOUS_CHECK', `阶段 ${ctx.stage.id} 没有关联任务（tasks-complete 不得空泛通过；需显式 allowEmpty+理由）`)]);
  }
  if (failures.length > 0) return fail(scope, failures, { sample: failures.slice(0, 10) });
  return ok(scope, { tasks: tasks.map((t) => ({ id: t.id, status: t.status, result: t.result?.summary ? 'model-attested' : null })) });
}

export async function planBoard(ctx, params = {}) {
  const board = await readBoard(ctx.runDir, { runId: ctx.state.runId });
  const stageOrder = (ctx.workflow?.stages ?? []).map((s) => s.id);
  const curDefIdx = stageOrder.indexOf(ctx.stage.id);
  const tasks = (board.tasks ?? []).filter((t) => t.kind !== 'verify');
  // §6.2.1: WBS tasks must target stages LATER than the plan stage (current).
  const producerTasks = tasks.filter((t) => t.role === 'producer' && stageOrder.indexOf(t.stageId) > curDefIdx && stageOrder.indexOf(t.stageId) !== -1);
  const failures = [];
  if (producerTasks.length === 0) failures.push(failure('PLAN_BOARD_EMPTY', '计划阶段没有任何 role:producer 且 stageId 晚于当前阶段的任务（至少 1 个）'));
  const scopeHash = board.scopeHash || '';
  if (!/^[0-9a-f]{64}$/.test(scopeHash)) failures.push(failure('PLAN_BOARD_SCOPE_HASH', 'board.scopeHash 为空或非法'));
  for (const t of tasks) {
    if (!t || typeof t.id !== 'string') { failures.push(failure('PLAN_BOARD_INVALID_TASK', '任务缺少 id')); continue; }
    if (!['pending', 'ready', 'claimed', 'done', 'failed'].includes(t.status)) failures.push(failure('PLAN_BOARD_INVALID_TASK', `任务 ${t.id} 状态非法：${String(t.status)}`, { ref: t.id }));
    if (!['extract', 'analyze', 'write', 'review', 'custom'].includes(t.kind)) failures.push(failure('PLAN_BOARD_INVALID_TASK', `任务 ${t.id} 类型非法：${String(t.kind)}`, { ref: t.id }));
    if (!stageOrder.includes(t.stageId)) failures.push(failure('PLAN_BOARD_INVALID_TASK', `任务 ${t.id} 指向未知阶段：${String(t.stageId)}`, { ref: t.id }));
    else if (stageOrder.indexOf(t.stageId) <= curDefIdx) failures.push(failure('PLAN_BOARD_INVALID_TASK', `任务 ${t.id} 指向当前/已过去阶段 ${t.stageId}（必须晚于计划阶段）`, { ref: t.id }));
  }
  const scope = { examined: tasks.length, tasks: producerTasks.length, totalTasks: tasks.length, scopeHash };
  if (failures.length > 0) return fail(scope, failures, { sample: failures.slice(0, 10) });
  return ok(scope, { scopeHash, taskIds: producerTasks.map((t) => t.id) });
}
