# 证明报告：digest-card-20261230-68a4

> **警示**：未经人工审批
- runId：digest-card-20261230-68a4
- 流程 / 预设：general-refine@0.2.0 / digest-card@0.2.0
- 生成时间：2026-12-30T03:35:37.888Z；证据状态：**complete**；generatedFromRevision：10
- 数据版本：coverage=2，board=8
- humanApproval：**none**
- 生成器：dsh-materials-workflow 0.2.0（v24.16.0）

## 1. 结论摘要

- 验收：met=8，partial=0，unmet=0；acceptanceMet=**true**
- 缺口：open=0，accepted=0，resolved=0
- 独立验证：VT done 2/2；open blocking/major（严格规则）=0；invalid finding status=0；结论为 model-attested（结构绑定 engine-verified）
- rubric：引擎重算 weightedAverage=5（thresholdSource=engine-rubric-snapshot）；报告自报 reportedWeightedAverage=5（model-attested，未采信为引擎值）；scores 为 model-attested
- clean（当前候选/侧车复扫，engine-verified）：pass（当前候选/侧车复扫；hits=0；cleanDigest=f2cece551207f9d83aacc2907cd32b9d7a617d949a85eb42af612fbbd19e19f0；engine-verified）
- 未经人工审批/等待审批/进行中 的警示以头部为准；未达成验收不计为通过。

## 2. 交付物

- 发布路径：deliverables/digest-card-20261230-68a4/deliverable.md（2263 字节，md）
- sha256：`94f76601934050c11e2fb203862cda5b63d4c1b439e857bfc13f9e87c4c752c2`
- 审批候选：50_final/candidate/deliverable.md，sha256 `94f76601934050c11e2fb203862cda5b63d4c1b439e857bfc13f9e87c4c752c2`（与交付物字节一致）
- clean 复扫（engine-verified，当前候选字节+侧车）：ok=true；cleanDigest=`f2cece551207f9d83aacc2907cd32b9d7a617d949a85eb42af612fbbd19e19f0`；hits=0；policy=references；externalLinks=forbid；adapter=builtin-md；failures=0
- `deliverables/` 与 `evidence/` 严格分离；候选与交付物字节一致性由 engine-verified 哈希比对（`artifacts.json.candidateMatchesDeliverable`）。

## 3. 验收与追踪

| 行 | 类型 | 状态 | 最终位置 | 证据 |
|---|---|---|---|---|
| A1 | acceptance | met | ## 核心结论 | claim:C001 |
| A2 | acceptance | met | ## 关键要点 | claim:C002 |
| A3 | acceptance | met | ## 依据与来源 | claim:C003 |
| A4 | acceptance | met | ## 适用边界与待确认 | claim:C004 |
| S1 | structure | met | ## 核心结论 | claim:C001 |
| S2 | structure | met | ## 关键要点 | claim:C002 |
| S3 | structure | met | ## 依据与来源 | claim:C003 |
| S4 | structure | met | ## 适用边界与待确认 | claim:C004 |

> 行映射文本与证据由生产者/验证者提供（model-attested）；位置可定位性与引用存在性由引擎重算（engine-verified）；未达成的验收不计为通过。

## 4. 缺口与影响

- 无记录的缺口。

> 缺口由引擎派生/校验（engine-verified）；解决说明为 model-attested。
- 未验证项/限制：独立验证为同模型不同会话（非进程隔离），rubric 为 LLM 评审，语义支持为 model-attested，浅校验不重跑 claim/gate；完整局限见 §11。

## 5. 独立验证

- 任务：2/2 done；criticalDomains：claims, coverage, traceability, citations, clean-deliverable, source-integrity；verdict（派生，model-attested）=**pass**
- 发现（严格规则：仅 open|resolved；accepted/closed 不隐藏 blocking/major）：open blocking=0，open major=0，open blocking/major=0，非法状态 finding=0

| 任务 | taskDef | 角色 | covers | 状态 | board 会话 | 报告会话 | verdict | binding | reportSha 一致 | tampered |
|---|---|---|---|---|---|---|---|---|---|---|
| VT-001 | critical-audit | verifier | claims,coverage,traceability,citations,clean-deliverable,source-integrity | done | e2e-verifier-0001 | e2e-verifier-0001 | pass | ok | 一致 | false |
| VT-002 | rubric-review | reviewer | rubric | done | e2e-reviewer-0001 | e2e-reviewer-0001 | pass | ok | 一致 | false |
- 报告字节绑定：reportSha256（磁盘实际）/boardReportSha256（提交记录）逐任务列于 verification.json；任一不一致/缺失 → binding 非 ok、tampered 标记；报告由验证者提交（model-attested），字节/会话/verdict/subject 绑定为 engine-verified。

| 关键结论 | 结论 |
|---|---|
| C001 | confirmed@VT-001 |
| C002 | confirmed@VT-001 |
| C003 | confirmed@VT-001 |
| C004 | confirmed@VT-001 |

- 发现（0）：
  - （无）

- rubric：
  - 引擎快照：id=rubric-digest-v1，version=1.0.0，snapshotSha256=`3f9a8d62996427aa47c8605e26f9b343f97f7a361ba97db70b4ade45ed542c9e`；required=true；applicable=true；recomputed=true
  - 阈值来源 thresholdSource=`engine-rubric-snapshot`（引擎 rubric 快照；报告提供的阈值不采信）：minDimension=3，weightedAverage=4，blockingFindings=0，requireAllDimensions=true
  - **引擎重算（engine-recomputed, engine-verified）**：weightedAverage=5，minScore=5，openBlocking=0，verdict=pass，enginePass=true
  - **报告自报（model-attested，未采信为引擎值）**：reportedWeightedAverage=5，reportedScores={"structure":5,"completeness":5,"accuracy":5,"language":5,"accessibility":5,"clarity":5,"lookup":5}，reportedThresholds=（未提供），reportedVerdict=pass
  - 维度分（scores，model-attested；引擎只校验整数/量程，不重评）：{"structure":5,"completeness":5,"accuracy":5,"language":5,"accessibility":5,"clarity":5,"lookup":5}
  - provenance：engine-verified (weightedAverage/thresholds recomputed from engine rubric snapshot); dimension scores are model-attested
  - rubric issues：（无）

- 独立性：producers=[e2e-owner-0001]；verifiers=[e2e-verifier-0001, e2e-reviewer-0001]；disjoint=true；verifierOnly=true
  - sessionsByRole：producer=[e2e-owner-0001]；verifier=[e2e-verifier-0001]；reviewer=[e2e-reviewer-0001]
  - reusedSessionIds=[]；same-session 多角色/多 VT 的复用已列于此，不构成独立验证。
  - verifiedBy：VT-001:verifier@e2e-verifier-0001；VT-002:reviewer@e2e-reviewer-0001
  - 说明：role/session independence, not process isolation；同模型不同会话不等于新 spawn；空 verifier 列表时 disjoint=false
  - 边界：verifier 会话与 producer/reviewer 角色不重叠且无复用
- modelInheritance：configured-not-verified；子代理模型继承由 DSH 派发时决定；运行期无法证明，标 configured-not-verified（见 §2.4）。同模型/不同会话是已声明边界，不是 fresh spawn 的证明
- 人工复核：humanReview=final-approval（人工复核记录见 approvals（human-attested）；policy/auto/test-double 不算人工批准）
  - 审批 APR-0001：gate=requirement，decision=approve，decidedBy=human，via=test-double，session=e2e-owner-0001，subjectHash=e2c4a8af844fd49d…（human-attested 仅限 decidedBy=human 且 via=userQuestions；policy 为 workflow-declared，test-double 不算人工批准）
  - 审批 APR-0002：gate=plan，decision=approve，decidedBy=human，via=test-double，session=e2e-owner-0001，subjectHash=851d722a3f5fcbd9…（human-attested 仅限 decidedBy=human 且 via=userQuestions；policy 为 workflow-declared，test-double 不算人工批准）
  - 审批 APR-0003：gate=final，decision=approve，decidedBy=human，via=test-double，session=e2e-owner-0001，subjectHash=f8c8b30fb2131ebd…（human-attested 仅限 decidedBy=human 且 via=userQuestions；policy 为 workflow-declared，test-double 不算人工批准）
  - confirmations：requirement=confirmed，plan=confirmed，final=confirmed；humanApproval=none

> 验证结论、语义支持判断为 model-attested（会话/任务绑定）；报告字节/会话/verdict/subject 结构绑定、finding 状态枚举、rubric 阈值/加权均分重算为 engine-verified；语义正确性不由引擎证明。

## 6. 覆盖账本

- total=5；covered=5（used+cited）；pending=0；failed=0；uncertain=0；excluded=0
- 验证任务覆盖/角色（VT→covers，任务结构/状态为 engine-verified；结论为 model-attested）：VT-001[verifier:claims+coverage+traceability+citations+clean-deliverable+source-integrity]；VT-002[reviewer:rubric]

## 7. 主张与来源

- 主张总数 4；关键结论 4（key:true ∪ 验收证据引用 = 4）；单源关键结论：C001, C002, C003, C004
- 权威顺序：S001；rule=earlier-wins
- 冲突：0 条（resolved=0，open=0）

> 主张文本/标签/来源由生产者填写（model-attested）；锚点存在、quote 匹配、单源/模式规则由引擎校验（engine-verified）。

## 8. 工具与命令证据

- 校验器运行：0 条；渲染：1 条；预检工具：4 项
- 工具链/渲染命令证据为 engine-verified；工作区校验器的 scope/verdict 为 workflow-declared。

## 9. 复跑（仅浅校验；未重跑 claim/gate）

- **浅校验（shallow）声明**：本证明包仅由 `evidence verify` 做浅校验（manifest/哈希/报告由机器 JSON 重生成/state/requirements/deliverables/board/approval subjects/clean 复扫）；**不重跑**任何 claim/gate 或外部校验器，也不重新执行验证结论。
- 复跑条目 56 条（mode=shallow；executedByShallowVerify=false；明细见 reproductions.json）。这些条目仅为可复跑对象索引，不代表已执行或结果一致；深复跑（deep replay）是独立入口，当前未执行/未由本报告声称。
- 已知漂移：（无）

## 10. 证据索引

| 文件 | 字节 | sha256 | provenance |
|---|---|---|---|

> provenance 为文件级最保守标签：`coverage.json`、`gaps.json`、`requirement-trace.json` 含模型填写内容，整文件标 `model-attested`；`verification.json` 的结论/语义为 model-attested（结构绑定/阈值重算子字段为 engine-verified）；`approvals.json` 为 human-attested；`checks.json`/`sources.json`/`board.json`/`commands.json`/`artifacts.json`/`reproductions.json`/`report.*` 为 engine-verified。

## 11. 已知局限（§7.7）

- **同模型不同会话**：独立验证是「同模型不同子代理会话」的角色/会话独立，不是进程/代码隔离，可能相关出错；同模型/不同会话是已声明边界，不是新 spawn 的证明。
- **会话复用**：同一 session 可认领多个角色/VT（见 `reusedSessionIds`/`sessionRoles`）；空 verifier 列表时 `disjoint=false`（不适用），不得解读为独立验证已完成。
- **模型声明**：验证结论/语义支持、claims 文本与标签、rubric 维度分、coverage/gaps/requirement-trace 中的模型填写内容均为 model-attested；引擎只做哈希/结构/阈值重算/锚点比对。rubric 是 LLM 评审（+人工复核）的概率性判断，不宣称客观真值。
- **浅校验边界**：`evidence verify` 为浅校验，不重跑 claim/gate/工作区校验器/验证结论；深复跑属独立入口，当前未执行。
- **审批假设**：`humanApproval=approved` 仅来自 `decidedBy=human && actor.via=userQuestions` 的 final 批准记录，是宿主问答通道的信任假设；引擎/报告不证明对方是人。
- **同主机假设与持久化**：证据、state、deliverables 假定同一主机/文件系统；Windows 断电恢复为 best-effort；fsync/rename 持久性为环境假设。
- **工具链依赖**：PDF 侧车/Office 解包/中文 OCR（chi_sim/chi_tra）依赖本机工具链；HTML 单文件检查只做引用扫描；未抽样关键结论的语义定位不由引擎判定。
- 工作区校验器 scope 由脚本声明，引擎只验结构；shell 绕过 guard 只能由提交/证据复核检测，不能阻止。

<!-- generated by dsh-materials-workflow evidence/report.js; deterministic from machine JSON; do not edit by hand -->
