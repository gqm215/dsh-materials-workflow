/**
 * Deterministic human-readable proof reports (spec §7.5.3, §7.7).
 * Both report.md and report.html are generated from the same machine model;
 * no model/human/script statement is ever labelled engine-verified.
 *
 * Three distinct things are always labelled separately for rubric (BL-3):
 *   1. report self-reported values (model-attested, never trusted as engine);
 *   2. engine recomputed values (weightedAverage/minScore/thresholds);
 *   3. threshold source (`engine-rubric-snapshot`).
 * `evidence verify` is shallow: §9 states explicitly that no claim/gate was
 * re-executed (NB-E1).
 */

const PROVENANCE_LABEL = Object.freeze({
  'engine-verified': 'engine-verified（引擎重算）',
  'model-attested': 'model-attested（模型声明）',
  'human-attested': 'human-attested（人工声明）',
  'workflow-declared': 'workflow-declared（工作区脚本声明）',
});

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function bindingLabel(binding) {
  if (binding === 'ok') return 'ok';
  if (binding && typeof binding === 'object') return binding.code ?? JSON.stringify(binding);
  return String(binding ?? '?');
}

function renderRubric(out, rb) {
  out.push('- rubric：');
  if (!rb) {
    out.push('  - 未记录 rubric 信息（无引擎快照/未应用）。');
    return;
  }
  if (rb.applicable === true) {
    out.push(`  - 引擎快照：id=${rb.rubricId ?? rb.id ?? '?'}，version=${rb.rubricVersion ?? rb.version ?? '?'}，snapshotSha256=\`${rb.rubricSnapshotSha256 ?? '?'}\`；required=${rb.required === true}；applicable=true；recomputed=${rb.recomputed === true}`);
    out.push(`  - 阈值来源 thresholdSource=\`${rb.thresholdSource ?? '?'}\`（引擎 rubric 快照；报告提供的阈值不采信）：minDimension=${rb.thresholds?.minDimension ?? '?'}，weightedAverage=${rb.thresholds?.weightedAverage ?? '?'}，blockingFindings=${rb.thresholds?.blockingFindings ?? '?'}，requireAllDimensions=${rb.thresholds?.requireAllDimensions ?? '?'}`);
    out.push(`  - **引擎重算（engine-recomputed, engine-verified）**：weightedAverage=${rb.weightedAverage ?? '?'}，minScore=${rb.minScore ?? '?'}，openBlocking=${rb.openBlocking ?? '?'}，verdict=${rb.verdict ?? '?'}，enginePass=${rb.enginePass === true}`);
    out.push(`  - **报告自报（model-attested，未采信为引擎值）**：reportedWeightedAverage=${rb.reportedWeightedAverage ?? '?'}，reportedScores=${JSON.stringify(rb.reportedScores ?? {})}，reportedThresholds=${rb.reportedThresholds === null || rb.reportedThresholds === undefined ? '（未提供）' : JSON.stringify(rb.reportedThresholds)}，reportedVerdict=${rb.reportedVerdict ?? '?'}`);
    out.push(`  - 维度分（scores，model-attested；引擎只校验整数/量程，不重评）：${JSON.stringify(rb.scores ?? {})}`);
    out.push(`  - provenance：${rb.provenance ?? '?'}`);
  } else {
    out.push(`  - **未应用 rubric**（applicable=false；required=${rb.required === true}；recomputed=false）：未重算 weightedAverage/阈值，不得把报告自报值当作引擎重算值。`);
    out.push(`  - 说明：${rb.note ?? '无引擎 rubric 快照'}`);
    if (rb.rubricSnapshotSha256) out.push(`  - snapshotSha256=\`${rb.rubricSnapshotSha256}\``);
  }
  const issues = Array.isArray(rb.issues) ? rb.issues : [];
  if (issues.length === 0) out.push('  - rubric issues：（无）');
  else {
    out.push(`  - rubric issues（${issues.length}）：`);
    for (const i of issues) out.push(`    - [${i.code ?? '?'}] ${String(i.message ?? '').slice(0, 200)}`);
  }
}

/**
 * @param {object} model - `{manifest, requirement, traceRows, gaps, claims, coverage, verification, approvals, checks, artifacts, board, commands, reproductions, summary}`
 */
export function renderReportMd(model) {
  const { manifest, requirement, traceRows, gaps, claims, verification, approvals, checks, artifacts, board, commands, reproductions, summary, coverage } = model;
  const out = [];
  const warn = [];
  if (manifest.humanApproval !== 'approved' && manifest.status === 'complete') warn.push('未经人工审批');
  if (manifest.humanApproval === 'pending-approval') warn.push('等待最终人工审批');
  if (manifest.status === 'in-progress') warn.push('进行中，非最终证明');
  if (manifest.status === 'legacy') warn.push('v0.1 归档，未经 v0.2 验证');
  out.push(`# 证明报告：${manifest.reqId}`);
  out.push('');
  if (warn.length > 0) out.push(`> **警示**：${warn.join('；')}`);
  out.push(`- runId：${manifest.runId}`);
  out.push(`- 流程 / 预设：${manifest.workflow?.id ?? '?'}@${manifest.workflow?.version ?? '?'} / ${manifest.preset?.id ?? '?'}@${manifest.preset?.version ?? '?'}`);
  out.push(`- 生成时间：${manifest.generatedAt}；证据状态：**${manifest.status}**；generatedFromRevision：${manifest.generatedFromRevision}`);
  out.push(`- 数据版本：coverage=${manifest.dataRevisions?.coverage ?? 0}，board=${manifest.dataRevisions?.board ?? 0}`);
  out.push(`- humanApproval：**${manifest.humanApproval}**`);
  out.push(`- 生成器：dsh-materials-workflow ${manifest.tool?.version ?? '0.2.0'}（${manifest.node ?? ''}）`);
  out.push('');

  out.push('## 1. 结论摘要');
  out.push('');
  out.push(`- 验收：met=${manifest.acceptance?.met ?? 0}，partial=${manifest.acceptance?.partial ?? 0}，unmet=${manifest.acceptance?.unmet ?? 0}；acceptanceMet=**${manifest.acceptance?.metAll === true}**`);
  out.push(`- 缺口：open=${manifest.gaps?.open ?? 0}，accepted=${manifest.gaps?.accepted ?? 0}，resolved=${manifest.gaps?.resolved ?? 0}`);
  out.push(`- 独立验证：${summary.verificationSummary}`);
  out.push(`- rubric：${summary.rubricSummary}`);
  out.push(`- clean（当前候选/侧车复扫，engine-verified）：${summary.cleanSummary}`);
  out.push('- 未经人工审批/等待审批/进行中 的警示以头部为准；未达成验收不计为通过。');
  out.push('');

  out.push('## 2. 交付物');
  out.push('');
  if (manifest.deliverable) {
    out.push(`- 发布路径：${manifest.deliverable.path}（${manifest.deliverable.bytes} 字节，${manifest.deliverable.format}）`);
    out.push(`- sha256：\`${manifest.deliverable.sha256}\``);
  } else {
    out.push('- 尚未发布（deliverables/ 仅在 publish 成功后出现）；deliverables/ 与 evidence/ 严格分离。');
  }
  const candidateMatch = artifacts?.candidateMatchesDeliverable;
  if (manifest.candidate) {
    out.push(`- 审批候选：50_final/candidate/${manifest.candidate.file}，sha256 \`${manifest.candidate.sha256}\`（${candidateMatch === true ? '与交付物字节一致' : candidateMatch === false ? '与交付物字节不一致' : '尚未发布/无交付物可比对'}）`);
  }
  if (artifacts?.clean) {
    out.push(`- clean 复扫（engine-verified，当前候选字节+侧车）：ok=${artifacts.clean.ok === true}；cleanDigest=\`${artifacts.clean.cleanDigest ?? '?'}\`；hits=${artifacts.clean.hits ?? 0}${artifacts.clean.hitRules?.length ? `（${artifacts.clean.hitRules.join(', ')}）` : ''}；policy=${artifacts.clean.policy ?? '?'}；externalLinks=${artifacts.clean.externalLinks ?? '?'}；adapter=${artifacts.clean.adapter ?? '?'}；failures=${artifacts.clean.failures?.length ?? 0}`);
    if (Array.isArray(artifacts.clean.failures) && artifacts.clean.failures.length > 0) {
      for (const f of artifacts.clean.failures.slice(0, 8)) out.push(`  - clean failure：[${f.code ?? '?'}] ${String(f.detail ?? '').slice(0, 160)}`);
    }
  }
  out.push('- `deliverables/` 与 `evidence/` 严格分离；候选与交付物字节一致性由 engine-verified 哈希比对（`artifacts.json.candidateMatchesDeliverable`）。');
  out.push('');

  out.push('## 3. 验收与追踪');
  out.push('');
  out.push('| 行 | 类型 | 状态 | 最终位置 | 证据 |');
  out.push('|---|---|---|---|---|');
  const rows = Array.isArray(traceRows) ? traceRows : [];
  if (rows.length === 0) out.push('| （无追踪行） | — | — | — | — |');
  for (const row of rows) {
    const loc = row.final?.location ?? row.location ?? '';
    const ev = (Array.isArray(row.evidence) ? row.evidence : []).map((e) => `${e.type ?? '?'}:${e.ref ?? '?'}`).join(', ');
    const mark = row.status === 'met' ? 'met' : `${row.status}${row.gapId ? `（${row.gapId}）` : ''}`;
    out.push(`| ${row.id ?? '?'} | ${row.kind ?? '?'} | ${mark} | ${String(loc).replace(/\|/g, '\\|')} | ${ev.replace(/\|/g, '\\|')} |`);
  }
  out.push('');
  out.push('> 行映射文本与证据由生产者/验证者提供（model-attested）；位置可定位性与引用存在性由引擎重算（engine-verified）；未达成的验收不计为通过。');
  out.push('');

  out.push('## 4. 缺口与影响');
  out.push('');
  const gapList = Array.isArray(gaps?.gaps) ? gaps.gaps : [];
  if (gapList.length === 0) out.push('- 无记录的缺口。');
  else {
    out.push('| id | severity | kind | status | 影响验收 | 说明 |');
    out.push('|---|---|---|---|---|---|');
    for (const g of gapList) {
      out.push(`| ${g.id ?? g.gapId ?? '?'} | ${g.severity ?? '?'} | ${g.kind ?? '?'} | ${g.status ?? '?'} | ${Array.isArray(g.acceptanceIds) ? g.acceptanceIds.join(',') : (g.acceptanceId ?? '')} | ${String(g.description ?? g.reason ?? g.text ?? '').replace(/\|/g, '\\|').slice(0, 160)} |`);
    }
  }
  out.push('');
  out.push('> 缺口由引擎派生/校验（engine-verified）；解决说明为 model-attested。');
  out.push('- 未验证项/限制：独立验证为同模型不同会话（非进程隔离），rubric 为 LLM 评审，语义支持为 model-attested，浅校验不重跑 claim/gate；完整局限见 §11。');
  out.push('');

  out.push('## 5. 独立验证');
  out.push('');
  out.push(`- 任务：${verification?.stats?.done ?? 0}/${verification?.stats?.total ?? 0} done；criticalDomains：${(verification?.criticalDomains ?? []).join(', ') || '（无）'}；verdict（派生，model-attested）=**${verification?.verdict ?? '?'}**`);
  out.push(`- 发现（严格规则：仅 open|resolved；accepted/closed 不隐藏 blocking/major）：open blocking=${verification?.openBlocking ?? 0}，open major=${verification?.openMajor ?? 0}，open blocking/major=${verification?.openBlockingMajor ?? 0}，非法状态 finding=${Array.isArray(verification?.invalidStatuses) ? verification.invalidStatuses.length : 0}`);
  const taskList = Array.isArray(verification?.tasks) ? verification.tasks : [];
  if (taskList.length > 0) {
    out.push('');
    out.push('| 任务 | taskDef | 角色 | covers | 状态 | board 会话 | 报告会话 | verdict | binding | reportSha 一致 | tampered |');
    out.push('|---|---|---|---|---|---|---|---|---|---|---|');
    for (const t of taskList) {
      out.push(`| ${t.id ?? '?'} | ${t.taskDefId ?? '?'} | ${t.role ?? '?'} | ${(Array.isArray(t.covers) ? t.covers : []).join(',') || '（无）'} | ${t.status ?? '?'} | ${t.boardSessionId ?? t.claimSessionId ?? '（无）'} | ${t.reportSessionId ?? '（无）'} | ${t.reportVerdict ?? t.verdict ?? '—'} | ${bindingLabel(t.binding)} | ${t.reportShaMismatch === true ? '不一致' : '一致'} | ${t.tampered === true ? 'true' : 'false'} |`);
    }
  }
  out.push(`- 报告字节绑定：reportSha256（磁盘实际）/boardReportSha256（提交记录）逐任务列于 verification.json；任一不一致/缺失 → binding 非 ok、tampered 标记；报告由验证者提交（model-attested），字节/会话/verdict/subject 绑定为 engine-verified。`);
  const kcs = Array.isArray(verification?.keyClaims) ? verification.keyClaims : [];
  if (kcs.length > 0) {
    out.push('');
    out.push('| 关键结论 | 结论 |');
    out.push('|---|---|');
    for (const kc of kcs) out.push(`| ${kc.claimId ?? '?'} | ${(kc.verdicts ?? []).map((v) => `${v.verdict}${v.taskId ? `@${v.taskId}` : ''}`).join(', ') || '（无 verdict）'} |`);
    out.push('');
  }
  const findings = Array.isArray(verification?.findings) ? verification.findings : [];
  out.push(`- 发现（${findings.length}）：`);
  if (findings.length === 0) out.push('  - （无）');
  for (const f of findings) out.push(`  - [${f.severity}/${f.status ?? 'open'}] ${f.taskId ?? ''} ${f.id ?? ''}：${String(f.issue ?? '').slice(0, 160)}`);
  const invalid = Array.isArray(verification?.invalidStatuses) ? verification.invalidStatuses : [];
  if (invalid.length > 0) {
    out.push(`- 非法 finding 状态（${invalid.length}）：`);
    for (const i of invalid) out.push(`  - task=${i.taskId ?? '?'} id=${i.id ?? '?'} status=${String(i.status)}（仅允许 open|resolved；不隐藏 blocking/major）`);
  }
  out.push('');
  renderRubric(out, verification?.rubric);
  out.push('');
  const ind = verification?.independence ?? {};
  out.push(`- 独立性：producers=[${(ind.producerSessionIds ?? []).join(', ')}]；verifiers=[${(ind.verifierSessionIds ?? []).join(', ')}]；disjoint=${ind.disjoint === true}；verifierOnly=${ind.verifierOnly === true}`);
  out.push(`  - sessionsByRole：producer=[${(ind.sessionsByRole?.producer ?? []).join(', ')}]；verifier=[${(ind.sessionsByRole?.verifier ?? []).join(', ')}]；reviewer=[${(ind.sessionsByRole?.reviewer ?? []).join(', ')}]`);
  out.push(`  - reusedSessionIds=[${(ind.reusedSessionIds ?? []).join(', ')}]；same-session 多角色/多 VT 的复用已列于此，不构成独立验证。`);
  const verifiedBy = Array.isArray(ind.verifiedBy) ? ind.verifiedBy : [];
  out.push(`  - verifiedBy：${verifiedBy.length === 0 ? '（无）' : verifiedBy.map((v) => `${v.taskId ?? '?'}:${v.role ?? '?'}@${v.sessionId ?? '无会话'}`).join('；')}`);
  out.push(`  - 说明：${ind.note ?? 'role/session independence, not process isolation'}`);
  out.push(`  - 边界：${ind.verifierOnlyNote ?? ''}`);
  out.push(`- modelInheritance：${verification?.modelInheritance ?? 'configured-not-verified'}；${verification?.modelInheritanceNote ?? ''}`);
  out.push(`- 人工复核：humanReview=${verification?.humanReview ?? '?'}（${verification?.humanReviewNote ?? ''}）`);
  const records = Array.isArray(approvals?.records) ? approvals.records : [];
  if (records.length === 0) out.push('  - 审批记录：（无）');
  for (const r of records) {
    out.push(`  - 审批 ${r.id ?? '?'}：gate=${r.gate ?? '?'}，decision=${r.decision ?? '?'}，decidedBy=${r.decidedBy ?? '?'}，via=${r.actor?.via ?? '?'}，session=${r.actor?.sessionId ?? '?'}，subjectHash=${String(r.subjectHash ?? '').slice(0, 16)}…（human-attested 仅限 decidedBy=human 且 via=userQuestions；policy 为 workflow-declared，test-double 不算人工批准）`);
  }
  const confirmations = approvals?.confirmations ?? {};
  out.push(`  - confirmations：${Object.keys(confirmations ?? {}).length === 0 ? '（无）' : Object.entries(confirmations).map(([k, v]) => `${k}=${v?.status ?? '?'}`).join('，')}；humanApproval=${approvals?.humanApproval ?? manifest.humanApproval}`);
  out.push('');
  out.push('> 验证结论、语义支持判断为 model-attested（会话/任务绑定）；报告字节/会话/verdict/subject 结构绑定、finding 状态枚举、rubric 阈值/加权均分重算为 engine-verified；语义正确性不由引擎证明。');
  out.push('');

  out.push('## 6. 覆盖账本');
  out.push('');
  if (coverage && coverage.units) {
    out.push(`- total=${coverage.stats?.total ?? coverage.units.length}；covered=${coverage.stats?.covered ?? 0}（used+cited）；pending=${coverage.stats?.pending ?? '?'}；failed=${coverage.stats?.failed ?? 0}；uncertain=${coverage.stats?.uncertain ?? 0}；excluded=${coverage.stats?.excluded ?? 0}`);
  } else {
    out.push('- 无覆盖账本快照。');
  }
  if (taskList.length > 0) {
    out.push(`- 验证任务覆盖/角色（VT→covers，任务结构/状态为 engine-verified；结论为 model-attested）：${taskList.map((t) => `${t.id}[${t.role ?? '?'}:${(Array.isArray(t.covers) ? t.covers : []).join('+') || '无'}]`).join('；')}`);
  }
  out.push('');

  out.push('## 7. 主张与来源');
  out.push('');
  out.push(`- 主张总数 ${claims?.stats?.total ?? 0}；关键结论 ${claims?.stats?.key ?? 0}（key:true ∪ 验收证据引用 = ${Array.isArray(claims?.stats?.keyClaimIds) ? claims.stats.keyClaimIds.length : 0}）；单源关键结论：${(claims?.stats?.singleSource ?? []).join(', ') || '（无）'}`);
  const authorityOrder = Array.isArray(model.authority?.order) ? model.authority.order.join(' > ') : (typeof model.authority?.order === 'string' ? model.authority.order : '');
  out.push(`- 权威顺序：${authorityOrder || '（未声明）'}；rule=${model.authority?.rule ?? '?'}`);
  out.push(`- 冲突：${model.conflicts?.stats?.total ?? 0} 条（resolved=${model.conflicts?.stats?.resolved ?? 0}，open=${model.conflicts?.stats?.open ?? 0}）`);
  out.push('');
  out.push('> 主张文本/标签/来源由生产者填写（model-attested）；锚点存在、quote 匹配、单源/模式规则由引擎校验（engine-verified）。');
  out.push('');

  out.push('## 8. 工具与命令证据');
  out.push('');
  out.push(`- 校验器运行：${commands?.validators?.length ?? 0} 条；渲染：${commands?.render?.length ?? 0} 条；预检工具：${Object.keys(commands?.preflight?.tools ?? {}).length} 项`);
  out.push('- 工具链/渲染命令证据为 engine-verified；工作区校验器的 scope/verdict 为 workflow-declared。');
  out.push('');

  out.push('## 9. 复跑（仅浅校验；未重跑 claim/gate）');
  out.push('');
  const repRows = Array.isArray(reproductions?.entries) ? reproductions.entries : (Array.isArray(reproductions?.rows) ? reproductions.rows : []);
  out.push('- **浅校验（shallow）声明**：本证明包仅由 `evidence verify` 做浅校验（manifest/哈希/报告由机器 JSON 重生成/state/requirements/deliverables/board/approval subjects/clean 复扫）；**不重跑**任何 claim/gate 或外部校验器，也不重新执行验证结论。');
  out.push(`- 复跑条目 ${repRows.length} 条（mode=${reproductions?.mode ?? 'shallow'}；executedByShallowVerify=false；明细见 reproductions.json）。这些条目仅为可复跑对象索引，不代表已执行或结果一致；深复跑（deep replay）是独立入口，当前未执行/未由本报告声称。`);
  if (Array.isArray(reproductions?.knownDrift)) out.push(`- 已知漂移：${reproductions.knownDrift.join('; ') || '（无）'}`);
  out.push('');

  out.push('## 10. 证据索引');
  out.push('');
  out.push('| 文件 | 字节 | sha256 | provenance |');
  out.push('|---|---|---|---|');
  for (const f of manifest.evidenceFiles ?? []) {
    out.push(`| ${f.path} | ${f.bytes} | \`${f.sha256}\` | ${PROVENANCE_LABEL[f.provenance] ?? f.provenance} |`);
  }
  out.push('');
  out.push('> provenance 为文件级最保守标签：`coverage.json`、`gaps.json`、`requirement-trace.json` 含模型填写内容，整文件标 `model-attested`；`verification.json` 的结论/语义为 model-attested（结构绑定/阈值重算子字段为 engine-verified）；`approvals.json` 为 human-attested；`checks.json`/`sources.json`/`board.json`/`commands.json`/`artifacts.json`/`reproductions.json`/`report.*` 为 engine-verified。');
  out.push('');

  out.push('## 11. 已知局限（§7.7）');
  out.push('');
  out.push('- **同模型不同会话**：独立验证是「同模型不同子代理会话」的角色/会话独立，不是进程/代码隔离，可能相关出错；同模型/不同会话是已声明边界，不是新 spawn 的证明。');
  out.push('- **会话复用**：同一 session 可认领多个角色/VT（见 `reusedSessionIds`/`sessionRoles`）；空 verifier 列表时 `disjoint=false`（不适用），不得解读为独立验证已完成。');
  out.push('- **模型声明**：验证结论/语义支持、claims 文本与标签、rubric 维度分、coverage/gaps/requirement-trace 中的模型填写内容均为 model-attested；引擎只做哈希/结构/阈值重算/锚点比对。rubric 是 LLM 评审（+人工复核）的概率性判断，不宣称客观真值。');
  out.push('- **浅校验边界**：`evidence verify` 为浅校验，不重跑 claim/gate/工作区校验器/验证结论；深复跑属独立入口，当前未执行。');
  out.push('- **审批假设**：`humanApproval=approved` 仅来自 `decidedBy=human && actor.via=userQuestions` 的 final 批准记录，是宿主问答通道的信任假设；引擎/报告不证明对方是人。');
  out.push('- **同主机假设与持久化**：证据、state、deliverables 假定同一主机/文件系统；Windows 断电恢复为 best-effort；fsync/rename 持久性为环境假设。');
  out.push('- **工具链依赖**：PDF 侧车/Office 解包/中文 OCR（chi_sim/chi_tra）依赖本机工具链；HTML 单文件检查只做引用扫描；未抽样关键结论的语义定位不由引擎判定。');
  out.push('- 工作区校验器 scope 由脚本声明，引擎只验结构；shell 绕过 guard 只能由提交/证据复核检测，不能阻止。');
  out.push('');
  out.push('<!-- generated by dsh-materials-workflow evidence/report.js; deterministic from machine JSON; do not edit by hand -->');
  out.push('');
  return out.join('\n');
}

/** Deterministic HTML from the same markdown source (escaped, no external resources). */
export function renderReportHtml(markdown, { title = '证明报告' } = {}) {
  const lines = String(markdown ?? '').split('\n');
  const body = [];
  let inCode = false;
  for (const line of lines) {
    if (line.startsWith('```')) {
      inCode = !inCode;
      body.push(inCode ? '<pre><code>' : '</code></pre>');
      continue;
    }
    if (inCode) {
      body.push(`${esc(line)}\n`);
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      const level = h[1].length;
      body.push(`<h${level}>${esc(h[2])}</h${level}>`);
    } else if (/^\s*[-*]\s+/.test(line)) {
      body.push(`<p class="li">${esc(line.replace(/^\s*[-*]\s+/, '• '))}</p>`);
    } else if (/^\s*\|/.test(line)) {
      body.push(`<p class="tbl">${esc(line)}</p>`);
    } else if (/^>\s?/.test(line)) {
      body.push(`<blockquote>${esc(line.replace(/^>\s?/, ''))}</blockquote>`);
    } else if (line.trim() === '') {
      body.push('');
    } else {
      body.push(`<p>${esc(line)}</p>`);
    }
  }
  return [
    '<!doctype html>',
    '<html lang="zh-CN">',
    '<head>',
    '<meta charset="utf-8">',
    `<title>${esc(title)}</title>`,
    '<style>body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;max-width:980px;margin:2rem auto;padding:0 1rem;line-height:1.6;color:#1f2328}h1,h2,h3{line-height:1.25}blockquote{border-left:4px solid #d0d7de;margin:1rem 0;padding:.25rem 1rem;color:#57606a}.li{margin:.2rem 0 .2rem 1rem}.tbl{font-family:ui-monospace,Consolas,monospace;font-size:.85em;margin:.1rem 0;white-space:pre-wrap}code{background:#f6f8fa;padding:.1em .3em;border-radius:4px}</style>',
    '</head>',
    '<body>',
    body.join('\n'),
    '</body>',
    '</html>',
    '',
  ].join('\n');
}
