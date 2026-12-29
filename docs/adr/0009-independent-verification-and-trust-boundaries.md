# ADR-0009: 独立验证协议与信任边界（扩展 ADR-0004）

- Status: Accepted
- Date: 2026-12-30
- Note: Accepted by lead in PR-00 (2026-12-30) per spec v0.2.0 rev4.

## Context

ADR-0004 已定三条腿、独立验证者角色与 TLA+。v0.2 需把其落成可审计协议：验证任务如何物化/认领/提交、报告绑定什么、证据如何区分引擎验证与声明、哪些只是 best-effort 或环境假设。用户明确不要双实现/双路生产。

## Decision

- **物化与派发**：进入 `verify` 按定义 `verification.tasks` 物化 `VT-001…`；owner 从 `materials_status.verification.pending` 用 `subagent` **spawn** 全新子代理（不得 fork，不得用生产者子代理）。briefing 在 `40_verify/verifications/<VT>.briefing.md`，含只读路径清单、检查清单、报告 schema 与禁改声明。验证者先 `materials_verify action:'claim'`，再 `action:'submit'` 提交报告（只接受工具参数，引擎写 `40_verify/verifications/`，写文件不算提交），之后 owner `materials_submit(stage:'verify')` 聚合。
- **角色与隔离**：owner 恒在 producers；`producerSessionIds ∩ verifierSessionIds = ∅`；验证者身份 = `exec.agent.session.id`，引擎校验 actor ≠ owner、actor ∉ producers、claim 会话 == submit 会话且租约有效；VT claim/submit 不推进 state.revision；owner 不可 claim/submit VT。验证者可看全过程，但不得写生产产物/账本/任务板/证据（工具角色限制 + guard + 提交哈希）。独立 = **不同子代理会话 + 角色分离 + 证据绑定**，不是进程/代码隔离，也不是不同模型。
- **绑定与重验**：报告 `verification-report@2` 的 `subjects` 绑定 `candidateSha256/draftSha256/claimsSha256/sidecarSha256/traceabilitySha256/finalMapSha256/coverageRevision/boardRevision`；verify 闸门以引擎当前重算值比对，失配 → `VERIFY_SUBJECT_STALE`，过期 VT 重开 `ready`，需派发新会话重验，旧报告归档；open 的 blocking/major、关键结论 `contradicted/insufficient`、验收与追踪矩阵不一致、`scope.checked=0`（`VACUOUS_VERIFICATION`）均使 `verdict` 不能为 pass。报告正文（语义判断、rubric 分）为 `model-attested`；引擎只验证结构、覆盖完整性、subject 绑定、会话隔离，并重算 rubric 加权与阈值。
- **证据 provenance 四类**：`engine-verified`（引擎重算的文件存在/哈希/state/覆盖终态/clean 扫描/复跑哈希）；`model-attested`（抽取、claims 内容、rubric 评分、验证者结论）；`human-attested`（经 `userQuestions` 的审批、人工裁定）；`workflow-declared`（工作区校验器 scope/verdict）。任何文档、报告、证据不得把前者写成后者；`report.md` 由同一 JSON 确定性生成并逐项标注。
- **信任边界**：`ctx.tools.guard` 是 best-effort 防误操作/防提示词误导，**不是安全边界**；权威是提交时重算哈希 + 闸门复核 + 证明包校验。guard 覆盖 write/edit/apply_patch（解析 patch 目标路径）等写工具；`pwsh`/`bash`/terminal/MCP/命令 handler 不覆盖；命令 handler 的路径包含/越界校验在引擎内完成。shell 可绕过，但会被 manifest、提取索引、候选/交付物哈希暴露为闸门失败或证据不一致（tamper-evident，不承诺阻止）；来源清单在 start 冻结，每次提交重算 `manifest-integrity`。
- **环境假设与局限**：审批只能由落盘且绑定 subject 哈希的 approve 记录推进；「回答来自真人」是 Host `userQuestions` 通道的信任假设，TLA 不证明对方是人，`policy:'auto'` 永不计人工批准；同模型不同会话可能相关出错，关键项另有 100% 确定性检查兜底；工作区校验器 scope 由脚本声明。v0.2 不做双实现，也不做强制缺陷注入校准。

## Consequences

- 独立性可审计（`verification.json` 记录 `producerSessionIds/verifierSessionIds/disjoint`、`modelInheritance`），验证报告不可由生产者文件冒充。
- 修改生产产物自动使旧验证失效并要求重验，成本上升但结论可追溯。
- 必须如实披露：guard 可被 shell 绕过、模型评审非真值、真人通道是假设、TLA 仅覆盖有界模型。
- 可验证：TEST-VERIFY-01…10、TEST-BOARD-04/05、TEST-GATE-03/07、TEST-STORE-08、TLA-06/08/09。

## Alternatives considered

- 验证者用不同模型/供应商或 fork 继承上下文：违反统一主模型并破坏角色独立，拒绝。
- 允许验证者直接写报告文件或绕过工具：可伪造且无会话绑定，拒绝。
- 让引擎判定语义支持，或声称验证是进程隔离：超出能力，拒绝。
- 双实现/双路生产：用户与 ADR-0004 已拒绝。
