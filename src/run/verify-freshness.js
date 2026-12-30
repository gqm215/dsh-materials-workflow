/**
 * Verification binding / freshness (BL-2, BL-4, §6.7.3).
 *
 * A done VT is only trustworthy when the on-disk report still matches what the
 * claiming verifier submitted (board `task.result`):
 *   - sha256(reportFile) === task.result.reportSha256
 *   - report.verdict === task.result.verdict
 *   - report.verifier.sessionId === task.result.by.sessionId
 *   - report.subjects deep-equals the engine-recomputed current subject
 *     (candidate/sidecar/draft/claims/traceability/final-map hashes)
 * Any mismatch is surfaced as a stale/tampered task; callers reopen the VT
 * (claim cleared, old report archived) instead of trusting the disk file.
 *
 * Finding status (spec §6.7.2): only `open`/`resolved`. `accepted`/`closed`
 * never hide a blocking/major finding.
 */

import path from 'node:path';
import { hashFile, readJsonIfExists } from '../fsx.js';
import { readBoard, listVerifyTasks, verifyReportFile } from './board-lite.js';
import { computeVerifySubject } from './verify-subject.js';
import { deepEqual, isPlainObject } from './util.js';

export const FINDING_STATUSES = Object.freeze(['open', 'resolved']);

/** Strict: anything other than `resolved` is still open. */
export function isOpenFinding(f) {
  return (f?.status ?? 'open') !== 'resolved';
}

export function openBlockingOrMajorStrict(reportOrFindings) {
  const findings = Array.isArray(reportOrFindings) ? reportOrFindings : (reportOrFindings?.findings ?? []);
  return findings.filter((f) => (f?.severity === 'blocking' || f?.severity === 'major') && isOpenFinding(f));
}

export function invalidFindingStatuses(reportOrFindings) {
  const findings = Array.isArray(reportOrFindings) ? reportOrFindings : (reportOrFindings?.findings ?? []);
  return findings.filter((f) => f && !FINDING_STATUSES.includes(f.status ?? 'open')).map((f) => ({ id: f.id ?? null, status: f.status }));
}

async function shaOrNull(file) {
  try {
    return await hashFile(file);
  } catch {
    return null;
  }
}

/**
 * Recompute the binding of every done VT against the current candidate bytes.
 * @returns {Promise<{ok:boolean, issues:object[], staleTaskIds:string[], tamperedTaskIds:string[], tasks:object[]}>}
 */
export async function verifyFreshness({ runDir, state, requirement = null, board = null }) {
  const dir = path.resolve(runDir);
  const b = board ?? (await readBoard(dir, { runId: state?.runId }));
  const tasks = listVerifyTasks(b);
  const issues = [];
  const staleTaskIds = [];
  const tamperedTaskIds = [];
  const taskInfo = [];
  for (const task of tasks) {
    if (task.status !== 'done') {
      taskInfo.push({ id: task.id, status: task.status, reportSha256: null, boardReportSha256: task.result?.reportSha256 ?? null, binding: 'not-done' });
      continue;
    }
    const file = verifyReportFile(dir, task.id);
    // eslint-disable-next-line no-await-in-loop -- small VT list
    const actualSha = await shaOrNull(file);
    // eslint-disable-next-line no-await-in-loop -- small VT list
    const report = await readJsonIfExists(file).catch(() => null);
    const result = isPlainObject(task.result) ? task.result : null;
    const info = {
      id: task.id,
      status: task.status,
      reportSha256: actualSha,
      boardReportSha256: result?.reportSha256 ?? null,
      boardVerdict: result?.verdict ?? null,
      reportVerdict: report?.verdict ?? null,
      boardSessionId: result?.by?.sessionId ?? null,
      reportSessionId: report?.verifier?.sessionId ?? null,
      subjectMatches: false,
      binding: 'pending',
    };
    if (!report || typeof report !== 'object') {
      issues.push({ taskId: task.id, code: 'VERIFY_REPORT_TAMPERED', message: `验证任务 ${task.id} 标为 done 但报告文件缺失/不可解析（${actualSha ? 'unreadable' : 'missing'}）` });
      tamperedTaskIds.push(task.id);
      info.binding = 'report-missing';
      taskInfo.push(info);
      continue;
    }
    let ok = true;
    if (!result) {
      issues.push({ taskId: task.id, code: 'VERIFY_REPORT_TAMPERED', message: `验证任务 ${task.id} 缺少 board result（无法绑定报告字节/会话）` });
      tamperedTaskIds.push(task.id);
      ok = false;
    } else {
      if (!result.reportSha256 || actualSha !== result.reportSha256) {
        issues.push({ taskId: task.id, code: 'VERIFY_REPORT_TAMPERED', message: `验证报告字节与提交记录不一致：board reportSha256=${String(result.reportSha256)}，实际文件 sha256=${String(actualSha)}（报告在提交后被改写）` });
        tamperedTaskIds.push(task.id);
        ok = false;
      }
      if (result.verdict !== report.verdict) {
        issues.push({ taskId: task.id, code: 'VERIFY_REPORT_TAMPERED', message: `验证报告 verdict=${String(report.verdict)} 与提交时记录的 ${String(result.verdict)} 不一致（报告被改写）` });
        tamperedTaskIds.push(task.id);
        ok = false;
      }
      if (result.by?.sessionId !== report.verifier?.sessionId) {
        issues.push({ taskId: task.id, code: 'VERIFY_SESSION_MISMATCH', message: `验证报告 verifier.sessionId=${String(report.verifier?.sessionId)} 与 claim 提交会话 ${String(result.by?.sessionId)} 不一致（不得伪造/代交）` });
        tamperedTaskIds.push(task.id);
        ok = false;
      }
    }
    // subject must equal the engine recomputation for the CURRENT bytes
    const override = task.subject?.boardRevision ?? task.result?.subjects?.boardRevision ?? b.revision ?? 0;
    // eslint-disable-next-line no-await-in-loop -- small VT list
    const current = await computeVerifySubject({ runDir: dir, requirement, state, board: b, boardRevisionOverride: override });
    info.currentSubject = current;
    if (!isPlainObject(report.subjects) || !deepEqual(report.subjects, current)) {
      issues.push({ taskId: task.id, code: 'VERIFY_SUBJECT_STALE', message: `验证任务 ${task.id} 的报告 subjects 与当前候选/侧车/草稿/claims/追踪/final-map 重算值不一致（验证后被改动，需重开并重验）` });
      if (!staleTaskIds.includes(task.id)) staleTaskIds.push(task.id);
      ok = false;
    } else {
      info.subjectMatches = true;
    }
    info.binding = ok ? 'ok' : 'stale-or-tampered';
    taskInfo.push(info);
  }
  return { ok: issues.length === 0, issues, staleTaskIds, tamperedTaskIds, tasks: taskInfo };
}

/** Expected VT tasks from `workflow.verification.tasks` vs materialized board tasks. */
export function missingVerifyTasks({ workflow, board }) {
  const defs = workflow?.verification?.tasks ?? [];
  const vts = listVerifyTasks(board);
  const missing = [];
  for (const def of defs) {
    const found = vts.find((t) => (t.taskDefId ?? t.coversTaskDefId) === def.id);
    if (!found) missing.push({ taskDefId: def.id, code: 'VERIFY_TASK_MISSING', message: `workflow.verification.tasks 声明的验证任务 ${def.id} 未物化到 board（VT 缺失）` });
  }
  return { missing, tasks: vts, expected: defs };
}

export { shaOrNull };
