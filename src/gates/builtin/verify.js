/**
 * Verification / task-board gates (spec §6.4.1, §6.7.3, §6.2.1):
 *   verification-complete, tasks-complete, plan-board.
 *
 * `verification-complete` recomputes subjects and rubric thresholds; report
 * semantics stay model-attested, structure/coverage/hash binding are
 * engine-verified.
 */

import path from 'node:path';
import { readJsonIfExists } from '../../fsx.js';
import { readBoard, listVerifyTasks } from '../../run/board-lite.js';
import { computeVerifySubject } from '../../run/verify-subject.js';
import {
  openBlockingOrMajor,
  readVerificationReport,
  validateReportShape,
  validateRubricReport,
} from '../../run/verify.js';
import { deepEqual } from '../../run/util.js';
import {
  claimsInfo,
  fail,
  failure,
  keyClaimIds,
  ok,
  readJsonSafe,
  traceabilityFinalInfo,
} from './helpers.js';

export async function verificationComplete(ctx, params = {}) {
  const board = await readBoard(ctx.runDir, { runId: ctx.state.runId });
  const vt = listVerifyTasks(board);
  const scopeBase = {
    examined: 0,
    tasks: vt.length,
    done: 0,
    blocking: 0,
    major: 0,
    domainsCovered: [],
    keyClaims: 0,
    acceptance: 0,
    rubric: null,
  };
  if (vt.length === 0) {
    return fail(scopeBase, [failure('NO_VERIFY_TASKS', 'verify 阶段没有物化任何 VT 任务，无法通过独立验证闸门')]);
  }
  const failures = [];
  const reports = new Map();
  let done = 0;
  let openBlocking = 0;
  let openMajor = 0;
  const staleTaskIds = [];
  const keyIds = await keyClaimIds(ctx);
  for (const task of vt) {
    if (task.status !== 'done') {
      failures.push(failure('TASK_NOT_DONE', `验证任务 ${task.id} 尚未完成（status=${task.status}）`, { ref: task.id }));
      continue;
    }
    done += 1;
    // eslint-disable-next-line no-await-in-loop -- small fixed VT list
    const report = await readVerificationReport(ctx.runDir, task.id);
    if (!report || typeof report !== 'object') {
      failures.push(failure('VERIFY_REPORT_MISSING', `验证任务 ${task.id} 标为 done 但没有可读报告（恢复应重开该任务）`, { ref: task.id }));
      continue;
    }
    reports.set(task.id, report);
    const shape = validateReportShape(report, {
      task,
      runId: ctx.state.runId,
      requirement: ctx.requirement,
      actorSessionId: report.verifier?.sessionId,
      keyClaims: keyIds,
    });
    for (const e of shape.errors) failures.push(failure(e.code ?? 'VERIFY_REPORT_INVALID', `${task.id}: ${e.message}`, e.ref ? { ref: e.ref } : undefined));
    // subject binding: boardRevision pinned to claim-time value
    const override = task.subject?.boardRevision ?? task.result?.subjects?.boardRevision ?? board.revision;
    // eslint-disable-next-line no-await-in-loop
    const current = await computeVerifySubject({ runDir: ctx.runDir, requirement: ctx.requirement, state: ctx.state, board, boardRevisionOverride: override });
    if (!report.subjects || !deepEqual(report.subjects, current)) {
      staleTaskIds.push(task.id);
      failures.push(failure('VERIFY_SUBJECT_STALE', `验证任务 ${task.id} 的报告 subjects 与当前引擎重算值不一致（需重开并重新验证）`, { ref: task.id }));
    }
    if (report.verdict !== 'pass') failures.push(failure('VERIFY_VERDICT_FAILED', `验证任务 ${task.id} verdict=${String(report.verdict)}（必须为 pass）`, { ref: task.id }));
    for (const f of openBlockingOrMajor(report)) {
      if (f.severity === 'blocking') openBlocking += 1;
      else openMajor += 1;
      failures.push(failure('VERIFY_OPEN_FINDING', `验证任务 ${task.id} 存在 open ${f.severity} finding：${f.issue ?? f.id ?? ''}`, { ref: task.id }));
    }
  }
  // Critical domains covered by a passing done task.
  const criticalDomains = ctx.workflow?.verification?.criticalDomains ?? [];
  const domainsCovered = [];
  for (const domain of criticalDomains) {
    const covering = vt.find((t) => t.status === 'done' && (t.covers ?? []).includes(domain) && reports.get(t.id)?.verdict === 'pass' && (reports.get(t.id)?.domains ?? []).includes(domain));
    if (covering) domainsCovered.push(domain);
    else failures.push(failure('VERIFY_DOMAIN_UNCOVERED', `关键领域 ${domain} 未被任何通过的 done 验证任务覆盖`, { ref: domain }));
  }
  // Key claims: every key claim has a confirmed verdict somewhere.
  for (const id of keyIds) {
    const verdicts = [];
    for (const report of reports.values()) {
      for (const kc of report.keyClaims ?? []) if (kc && kc.claimId === id) verdicts.push(kc.verdict);
    }
    if (verdicts.length === 0) failures.push(failure('VERIFY_KEY_CLAIM_UNCOVERED', `关键结论 ${id} 没有任何验证报告 verdict`, { ref: id }));
    else if (verdicts.some((v) => v !== 'confirmed')) failures.push(failure('VERIFY_KEY_CLAIM_NOT_CONFIRMED', `关键结论 ${id} 存在非 confirmed 的 verdict：${verdicts.join(',')}`, { ref: id }));
  }
  // Acceptance vs final traceability.
  const trace = await traceabilityFinalInfo(ctx);
  const traceRows = new Map((trace.doc?.rows ?? []).filter((r) => r && typeof r.id === 'string').map((r) => [r.id, r]));
  const acceptanceIds = (ctx.requirement.acceptance ?? []).map((a) => a.id);
  for (const id of acceptanceIds) {
    const row = traceRows.get(id);
    if (!row) {
      failures.push(failure('ACCEPTANCE_STATUS_CONFLICT', `验收项 ${id} 在 50_final/traceability.json 中没有对应行`, { ref: id }));
      continue;
    }
    const verdicts = [];
    for (const report of reports.values()) {
      for (const a of report.acceptance ?? []) if (a && a.id === id) verdicts.push(a.verdict);
    }
    if (verdicts.length === 0) {
      failures.push(failure('VERIFY_ACCEPTANCE_UNCOVERED', `验收项 ${id} 没有验证报告 verdict`, { ref: id }));
      continue;
    }
    const status = row.status;
    if (status === 'met' && !verdicts.includes('met')) failures.push(failure('ACCEPTANCE_STATUS_CONFLICT', `验收项 ${id} 追踪矩阵为 met，但验证结论为 ${verdicts.join(',')}`, { ref: id }));
    if (status === 'partial' && !verdicts.includes('partial')) failures.push(failure('ACCEPTANCE_STATUS_CONFLICT', `验收项 ${id} 追踪矩阵为 partial，但验证结论为 ${verdicts.join(',')}`, { ref: id }));
    if (status === 'unmet' && !verdicts.includes('unmet')) failures.push(failure('ACCEPTANCE_STATUS_CONFLICT', `验收项 ${id} 追踪矩阵为 unmet，但验证结论为 ${verdicts.join(',')}`, { ref: id }));
    if (!['met', 'partial', 'unmet'].includes(status)) failures.push(failure('ACCEPTANCE_STATUS_CONFLICT', `验收项 ${id} 追踪矩阵状态非法：${String(status)}`, { ref: id }));
  }
  // Rubric: only when the run snapshot has an effective rubric.
  const rubric = await readJsonIfExists(path.join(ctx.runDir, '.workflow', 'rubric.json')).catch(() => null);
  let rubricInfo = null;
  if (rubric && typeof rubric === 'object') {
    const rubricReport = [...reports.values()].find((r) => r.rubric && typeof r.rubric === 'object') ?? null;
    const check = validateRubricReport(rubricReport, rubric, { openBlockingMajor: openBlocking + openMajor });
    for (const issue of check.issues) failures.push(failure(issue.code ?? 'RUBRIC_THRESHOLD_FAILED', issue.message, issue.ref ? { ref: issue.ref } : undefined));
    rubricInfo = check.computed;
  }
  const scope = {
    examined: Math.max(1, vt.length + keyIds.length + acceptanceIds.length + (rubric ? 1 : 0)),
    tasks: vt.length,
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
    rubric: rubricInfo,
    staleTaskIds,
    reports: [...reports.keys()],
  };
  if (failures.length > 0) return fail(scope, failures, { sample: failures.slice(0, 10) });
  return ok(scope, { reports: Object.fromEntries([...reports.entries()].map(([id, r]) => [id, r.verifier?.sessionId ?? null])), staleTaskIds: [] });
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
  const curIdx = ctx.state.currentStageIndex;
  const stageOrder = (ctx.workflow?.stages ?? []).map((s) => s.id);
  const curStageId = ctx.stage.id;
  const curDefIdx = stageOrder.indexOf(curStageId);
  const tasks = (board.tasks ?? []).filter((t) => t.kind !== 'verify');
  const producerTasks = tasks.filter((t) => {
    if (t.role !== 'producer') return false;
    const idx = stageOrder.indexOf(t.stageId);
    // "stageId 晚于当前阶段"
    if (idx === -1) return false;
    if (idx > curDefIdx) return true;
    // A plan task may itself be bound to the current plan stage.
    return t.stageId === curStageId && String(t.kind) === 'custom';
  });
  const failures = [];
  if (producerTasks.length === 0) failures.push(failure('PLAN_BOARD_EMPTY', '计划阶段没有任何 role:producer 且 stageId 晚于当前阶段的任务（至少 1 个）'));
  const scopeHash = board.scopeHash || '';
  if (!/^[0-9a-f]{64}$/.test(scopeHash)) failures.push(failure('PLAN_BOARD_SCOPE_HASH', 'board.scopeHash 为空或非法'));
  for (const t of tasks) {
    if (!t || typeof t.id !== 'string') { failures.push(failure('PLAN_BOARD_INVALID_TASK', '任务缺少 id')); continue; }
    if (!['pending', 'ready', 'claimed', 'done', 'failed'].includes(t.status)) failures.push(failure('PLAN_BOARD_INVALID_TASK', `任务 ${t.id} 状态非法：${String(t.status)}`, { ref: t.id }));
    if (!['extract', 'analyze', 'write', 'review', 'custom'].includes(t.kind)) failures.push(failure('PLAN_BOARD_INVALID_TASK', `任务 ${t.id} 类型非法：${String(t.kind)}`, { ref: t.id }));
    if (!stageOrder.includes(t.stageId)) failures.push(failure('PLAN_BOARD_INVALID_TASK', `任务 ${t.id} 指向未知阶段：${String(t.stageId)}`, { ref: t.id }));
  }
  const scope = { examined: tasks.length, tasks: producerTasks.length, totalTasks: tasks.length, scopeHash };
  if (failures.length > 0) return fail(scope, failures, { sample: failures.slice(0, 10) });
  return ok(scope, { scopeHash, taskIds: producerTasks.map((t) => t.id) });
}
