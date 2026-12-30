/**
 * Publish/cleanup gates (spec §4.4.2, §4.7, §6.4.1):
 *   publish-integrity, cleanup-check.
 */

import path from 'node:path';
import { readdir } from 'node:fs/promises';
import { hashFile, listFiles, pathExists, readJsonIfExists } from '../../fsx.js';
import { candidateInfo, fail, failure, ok } from './helpers.js';

function finalApprovalRecords(state) {
  return (state.approvalRecords ?? []).filter((r) => r && r.gate === 'final' && r.decision === 'approve');
}

/**
 * publish-integrity: the publish transaction's invariants — approved subject
 * matches the current candidate; completed state's deliverable hash equals the
 * approved candidate hash; target exists only for completed runs.
 */
export async function publishIntegrity(ctx) {
  const state = ctx.state;
  const req = ctx.requirement;
  const cand = await candidateInfo(ctx);
  const approvals = finalApprovalRecords(state);
  const approval = approvals.length > 0 ? approvals[approvals.length - 1] : null;
  const failures = [];
  const expectedFile = req.deliverable.file;
  const subject = approval?.subjects ?? {};
  if (!approval) failures.push(failure('APPROVAL_REQUIRED', 'publish 需要一条 gate:final 的 approve 记录（或免审批流程的 waived policy 记录）'));
  else {
    if (subject.deliverableFile !== expectedFile) failures.push(failure('APPROVAL_SUBJECT_MISMATCH', `批准 subject 的 deliverableFile=${String(subject.deliverableFile)} 与当前 ${expectedFile} 不一致`));
    if (subject.candidateSha256 !== cand.sha256) failures.push(failure('APPROVAL_SUBJECT_MISMATCH', '批准 subject 的 candidateSha256 与当前候选哈希不一致（候选在批准后被改）'));
  }
  const layout = ctx.layout;
  let deliverable = null;
  if (layout?.deliverablesDir) {
    const file = path.join(layout.deliverablesDir, expectedFile);
    try {
      const { stat } = await import('node:fs/promises');
      const st = await stat(file);
      if (st.isFile()) {
        deliverable = { file, bytes: st.size, sha256: await hashFile(file) };
      }
    } catch {
      deliverable = null;
    }
  }
  if (state.status === 'completed') {
    if (!state.deliverable) failures.push(failure('PUBLISH_INTEGRITY', 'completed 但 state.deliverable 为空'));
    else {
      if (state.deliverable.file !== expectedFile) failures.push(failure('PUBLISH_INTEGRITY', 'state.deliverable.file 与需求交付物文件名不一致'));
      if (state.deliverable.sha256 !== cand.sha256) failures.push(failure('PUBLISH_INTEGRITY', 'state.deliverable.sha256 与候选哈希不一致'));
      if (deliverable && deliverable.sha256 !== state.deliverable.sha256) failures.push(failure('DELIVERABLE_DRIFT', 'deliverables/ 下的交付物哈希与 state.deliverable 不一致'));
      if (!deliverable) failures.push(failure('DELIVERABLE_DRIFT', 'completed 但 deliverables/ 下找不到交付物'));
    }
    if (state.outcome?.deliverableSha256 !== state.deliverable?.sha256) failures.push(failure('PUBLISH_INTEGRITY', 'outcome.deliverableSha256 与 state.deliverable.sha256 不一致'));
    if (state.outcome?.candidateSha256 !== cand.sha256) failures.push(failure('PUBLISH_INTEGRITY', 'outcome.candidateSha256 与当前候选哈希不一致'));
  } else if (!layout) {
    failures.push(failure('PUBLISH_INTEGRITY', '缺少 layout，无法检查发布目标'));
  }
  const scope = {
    examined: 1,
    completed: state.status === 'completed',
    candidateSha256: cand.sha256,
    deliverableSha256: deliverable?.sha256 ?? null,
    approvalHash: approval?.subjectHash ?? null,
    outcomeDeliverableSha256: state.outcome?.deliverableSha256 ?? null,
    humanApproval: state.outcome?.humanApproval ?? null,
  };
  if (failures.length > 0) return fail(scope, failures, { sample: failures.slice(0, 10) });
  return ok(scope, { approvalSubjectHash: approval?.subjectHash ?? null, candidateSha256: cand.sha256 });
}

/** cleanup-check (§4.7): deliverables clean, evidence manifest self-consistent, requirement hash matches. */
export async function cleanupCheck(ctx) {
  const state = ctx.state;
  const req = ctx.requirement;
  const layout = ctx.layout;
  if (!layout) {
    return fail({ examined: 0, deliverables: [], evidence: [], ok: false }, [failure('CHECK_CONFIG_ERROR', 'cleanup-check 需要 layout（deliverables/evidence/requirements 路径）')], { code: 'CHECK_CONFIG_ERROR' });
  }
  const failures = [];
  const expectedFile = state.deliverable?.file ?? req.deliverable.file;
  const deliverables = [];
  for (const bad of [expectedFile]) {
    if (bad.startsWith('.') || bad.includes('/') || bad.includes('\\') || bad.endsWith('.tmp')) {
      failures.push(failure('CLEANUP_CHECK', `交付物文件名非法：${bad}`));
    }
  }
  try {
    const listed = await listFiles(layout.deliverablesDir, { recursive: true, allowMissing: true });
    for (const rel of listed) deliverables.push(rel);
  } catch {
    /* missing dir handled below */
  }
  for (const rel of deliverables) {
    if (rel !== expectedFile) failures.push(failure('CLEANUP_CHECK', `deliverables 目录含多余文件/子目录：${rel}`));
    if (rel.startsWith('.') || rel.endsWith('.tmp') || /(^|\/)(\.workflow|VERIFY)/.test(rel)) failures.push(failure('CLEANUP_CHECK', `deliverables 目录含禁止文件：${rel}`));
  }
  let deliverableSha = null;
  let deliverableBytes = null;
  if (deliverables.includes(expectedFile)) {
    const file = path.join(layout.deliverablesDir, expectedFile);
    deliverableSha = await hashFile(file);
    const { stat } = await import('node:fs/promises');
    deliverableBytes = (await stat(file)).size;
  } else {
    failures.push(failure('CLEANUP_CHECK', `deliverables/${path.basename(layout.deliverablesDir)}/ 缺少交付物 ${expectedFile}`));
  }
  if (state.status === 'completed') {
    if (!state.deliverable) failures.push(failure('CLEANUP_CHECK', 'completed 但 state.deliverable 为空'));
    else {
      if (deliverableSha !== state.deliverable.sha256) failures.push(failure('CLEANUP_CHECK', '交付物哈希与 state.deliverable.sha256 不一致'));
      if (deliverableBytes !== state.deliverable.bytes) failures.push(failure('CLEANUP_CHECK', '交付物字节数与 state.deliverable.bytes 不一致'));
    }
  }
  // evidence manifest coverage
  const evidenceDir = layout.evidenceDir;
  const manifestFile = path.join(evidenceDir, 'manifest.json');
  const manifest = await readJsonIfExists(manifestFile).catch(() => undefined);
  const evidenceFiles = [];
  if (!manifest || typeof manifest !== 'object') {
    failures.push(failure('CLEANUP_CHECK', 'evidence manifest.json 缺失或无法解析'));
  } else {
    const declared = new Map((Array.isArray(manifest.evidenceFiles) ? manifest.evidenceFiles : []).map((e) => [e.path, e]));
    let actual = [];
    try {
      actual = await listFiles(evidenceDir, { recursive: true, allowMissing: true });
    } catch {
      actual = [];
    }
    for (const rel of actual) {
      if (rel === 'manifest.json') continue;
      evidenceFiles.push(rel);
      if (!declared.has(rel)) {
        failures.push(failure('CLEANUP_CHECK', `evidence 目录含清单外文件：${rel}`));
        continue;
      }
      const entry = declared.get(rel);
      // eslint-disable-next-line no-await-in-loop
      const sha = await hashFile(path.join(evidenceDir, ...rel.split('/')));
      if (sha !== entry.sha256) failures.push(failure('CLEANUP_CHECK', `证据文件哈希不符：${rel}`));
    }
    for (const rel of declared.keys()) {
      if (!actual.includes(rel) && rel !== 'manifest.json') failures.push(failure('CLEANUP_CHECK', `证据清单声明但文件缺失：${rel}`));
    }
    if (manifest.status !== (state.status === 'completed' ? 'complete' : 'in-progress')) {
      failures.push(failure('CLEANUP_CHECK', `证据状态 ${String(manifest.status)} 与 run 状态 ${state.status} 不一致`));
    }
    if (state.status === 'completed' && (manifest.generatedFromRevision !== state.revision || !manifest.sealedAt)) {
      failures.push(failure('CLEANUP_CHECK', 'completed 但证据未封存到最终 revision'));
    }
  }
  // requirement hash
  const reqFile = layout.requirementFile;
  let reqSha = null;
  try {
    reqSha = await hashFile(reqFile);
  } catch {
    reqSha = null;
  }
  if (reqSha === null) failures.push(failure('CLEANUP_CHECK', `requirements/<id>.json 缺失：${reqFile}`));
  else if (reqSha !== state.hashes.requirement) failures.push(failure('CLEANUP_CHECK', 'requirements/<id>.json 哈希与 state.hashes.requirement 不一致'));
  // evidence/ and deliverables/ must not overlap
  const evidenceNorm = path.resolve(evidenceDir);
  const deliverNorm = path.resolve(layout.deliverablesDir);
  if (evidenceNorm === deliverNorm || evidenceNorm.startsWith(deliverNorm + path.sep) || deliverNorm.startsWith(evidenceNorm + path.sep)) {
    failures.push(failure('CLEANUP_CHECK', 'evidence/ 与 deliverables/ 目录重叠'));
  }
  const scope = {
    examined: 1 + deliverables.length + evidenceFiles.length,
    deliverables,
    evidence: evidenceFiles,
    deliverableSha256: deliverableSha,
    deliverableBytes,
    requirementSha256: reqSha,
    evidenceStatus: manifest?.status ?? null,
    evidenceGeneratedFromRevision: manifest?.generatedFromRevision ?? null,
    sealed: Boolean(manifest?.sealedAt),
  };
  if (failures.length > 0) return fail(scope, failures, { sample: failures.slice(0, 10) });
  return ok(scope, { deliverableSha256: deliverableSha, requirementSha256: reqSha, evidenceStatus: manifest.status });
}
