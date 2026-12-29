/**
 * Deterministic human-readable proof reports (spec §7.5.3).
 * Both report.md and report.html are generated from the same machine model;
 * no model/human/script statement is ever labelled engine-verified.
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

function bullets(lines) {
  if (!lines || lines.length === 0) return ['- （无）'];
  return lines.map((l) => `- ${l}`);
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
  out.push(`- clean：${summary.cleanSummary}`);
  out.push(`- 未经人工审批/等待审批/进行中 的警示以头部为准；未达成验收不计为通过。`);
  out.push('');

  out.push('## 2. 交付物');
  out.push('');
  if (manifest.deliverable) {
    out.push(`- 发布路径：${manifest.deliverable.path}（${manifest.deliverable.bytes} 字节，${manifest.deliverable.format}）`);
    out.push(`- sha256：\`${manifest.deliverable.sha256}\``);
  } else {
    out.push('- 尚未发布（deliverables/ 仅在 publish 成功后出现）；deliverables/ 与 evidence/ 严格分离。');
  }
  if (manifest.candidate) out.push(`- 审批候选：50_final/candidate/${manifest.candidate.file}，sha256 \`${manifest.candidate.sha256}\`（${artifacts?.candidateMatches === true ? '与交付物字节一致' : artifacts?.candidateMatches === false ? '与交付物不一致/未发布' : '未发布'}）`);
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
  out.push('');

  out.push('## 5. 独立验证');
  out.push('');
  out.push(`- 任务：${verification?.stats?.done ?? 0}/${verification?.stats?.total ?? 0} done；criticalDomains：${(verification?.criticalDomains ?? []).join(', ') || '（无）'}`);
  out.push(`- 独立性： producers=[${(verification?.independence?.producerSessionIds ?? []).join(', ')}]；verifiers=[${(verification?.independence?.verifierSessionIds ?? []).join(', ')}]；disjoint=${verification?.independence?.disjoint === true}（角色/会话独立，不是进程/代码隔离）`);
  out.push(`- modelInheritance：${verification?.modelInheritance ?? 'configured-not-verified'}`);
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
  out.push('');
  out.push('> 验证结论、语义支持判断为 model-attested（会话/任务绑定）；结构、覆盖、阈值重算、subject 绑定与独立性校验为 engine-verified；语义正确性不由引擎证明。');
  out.push('');

  out.push('## 6. 覆盖账本');
  out.push('');
  if (coverage && coverage.units) {
    out.push(`- total=${coverage.stats?.total ?? coverage.units.length}；covered=${coverage.stats?.covered ?? 0}（used+cited）；pending=${coverage.stats?.pending ?? '?'}；failed=${coverage.stats?.failed ?? 0}；uncertain=${coverage.stats?.uncertain ?? 0}；excluded=${coverage.stats?.excluded ?? 0}`);
  } else {
    out.push('- 无覆盖账本快照。');
  }
  out.push('');

  out.push('## 7. 主张与来源');
  out.push('');
  out.push(`- 主张总数 ${claims?.stats?.total ?? 0}；关键结论 ${claims?.stats?.key ?? 0}；单源关键结论：${(claims?.stats?.singleSource ?? []).join(', ') || '（无）'}`);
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

  out.push('## 9. 复跑');
  out.push('');
  out.push(`- 复跑条目 ${reproductions?.reproductions?.length ?? 0} 条（明细见 reproductions.json）；默认 \`evidence verify\` 为浅校验，\`--deep\` 重跑 claim/gate。`);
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
  out.push(`- 已知局限：Windows 断电恢复为 best-effort；独立验证为同模型不同会话（非进程隔离）；PDF 侧车/Office 解包依赖工具链；未抽样关键结论的语义定位不由引擎判定。`);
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
