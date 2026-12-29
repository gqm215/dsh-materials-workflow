# ADR-0010: Harness 指标、基线与发布门槛

- Status: Accepted
- Date: 2026-12-30
- Note: Accepted by lead in PR-00 (2026-12-30) per spec v0.2.0 rev4.

## Context

NL 准入与交付质量不能靠主观「看起来不错」判定；需要可复算、可复现、本地可跑、能防刷分的指标与冻结基线，并作为发布阻断门。v0.2.0 是首版，没有历史基线，held-out 规模有限。

## Decision

- **NL 评测口径**：版本化语料 `harness/nl/corpus.v1.jsonl`（≥120 项：shouldAsk/complete 各 ≥60、每内置预设 ≥6、覆盖命令/纯 NL、冲突、未知枚举、缺字段、多候选），约 70/30 切分；held-out 不参与规则/提示词调参；金标由模板参数给定，规则不含金标，候选来自固定提示词模型输出或版本化回放快照（三者分离）。held-out ≥40（shouldAsk ≥20、complete ≥20）。分母固定为 held-out 项数 `N`，6 个关键槽位 `mode/operations/format/structure/sources/acceptance`，金标 `value|ABSENT`。
- **指标与门槛**（点估计判定，报告 Wilson 95% CI）：`criticalFieldAccuracy = 正确槽位/(6N) ≥95%`（金标值匹配，或金标 ABSENT 且 `needs_input` 的 `pendingQuestions` 含该字段）；`askWhenNeededRecall = 命中/shouldAsk ≥95%`（`needs_input` 且 pendingQuestions 覆盖金标 `askFields`）；`wrongDefaultRate = 错误默认槽位/(6N) ≤1%`（ABSENT 却启动出值、用户显式值被误归 preset/default、ABSENT 被判成 preset 值），同时作为规则不变量（关键字段禁用 default）用确定性测试守住；`invalidStarts = 0`（规则断言 + 全语料断言 + `_dsh/.intake/audit.jsonl` 审计，确定性而非抽样）；`overAskingRate = shouldAsk=false 却 needs_input / complete ≤10%`（防「总是追问」）；`autoStartRate = complete 且 6 槽全对且直接启动 / complete ≥90%`；信息项 `pendingQuestionPrecision`、`rawExtractionFieldAccuracy`。
- **防刷分对照**：`always-ask`（必失败 overAsking/autoStart）、`always-start`（必失败 askRecall/invalidStarts）、`default-everything`（必失败 wrongDefault/invalidStarts）；任一平凡策略能过门即门槛设计失败，阻断发布。
- **质量 rubric 评测**：`harness/quality/cases.v1.json` ≥8 例，覆盖 7 预设 + open-book 变体 + faithful 教材；评实际交付物+证明摘要。模型评审（独立会话、非生产者、固定 `judge-prompt.v1.md`）+ 人工盲评 ≥30%（≥3 例、三类流程分层）；任一分维分差 >1 → 仲裁；均分差 >0.5 → 校准且不得直接过门。7 维 1–5，引擎按权重算加权；`pass` = 各维 ≥3、加权 ≥ rubric 阈值、无未解决 blocking；人工评过的用例以人工分为准。
- **质量门槛**：绝对——`passRate ≥ 0.80`、`meanWeighted ≥ 3.8`、人工抽样 `passRate ≥ 0.80`、无维度 ≤2、未解决 blocking = 0、套话/模板空壳负对照不通过（<3.0 或 pass=false）。相对——首版冻结 `harness/baselines/quality.v0.2.0.json`；后续 `passRate ≥ baseline`、`meanWeighted ≥ baseline − 0.1`；更严变更走 Requirement change/ADR。
- **冻结与版本化**：语料/提示词/用例/阈值/基线/结果均带版本与哈希；在 **release candidate** 上跑 NL replay（及 live，若可用）+ 质量评测，过绝对门槛后冻结 `harness/baselines/{nl,quality}.v0.2.0.json`；打 tag 后不得改基线。阈值在 `harness/thresholds.v0.2.0.json`；结果含 commit/模型/版本/日期，存 `harness/results/v0.2.0/`；`release:gate` 校验结果与当前语料/提示词/用例哈希一致，不一致须重跑。
- **本地可跑与发布**：`npm run harness:nl -- --candidates replay --corpus v1`、`npm run harness:quality -- verify --result …`、`npm run formal`、`npm run release:gate` 均在本地完成；CI 只跑确定性回放/结果校验，CI 绿 ≠ 发布就绪。`release:gate` 汇总 G1–G13，绝对+相对门槛、三负对照、人工签署任一未过即非零退出、不发布、不产生「部分成功」记录。

## Consequences

- 指标可复算、可对账；刷分策略被负对照显式阻断；冻结基线使回归可比较。
- v0.2 明确不宣称统计证明（40 项 held-out、点估计 + CI），v0.3 扩到 ≥120 再以统计口径复核。
- 模型/人工评分不可全自动，质量评测是「流程+记录」，确定性部分在 `verify.mjs`；发布需 release candidate 重跑与人工签署。
- 可验证：HARN-NL-01、HARN-QUALITY-01、TEST-HARN-01…04、`release:gate` G4/G5。

## Alternatives considered

- 用模型自报置信度或单一准确率：可被刷分且不可复现，拒绝。
- 在 held-out 上调参，或只看绝对门槛不冻结基线：过拟合/无法回归，拒绝。
- 只设总分不设分维度下限：允许「平均达标但单项崩坏」，拒绝。
- 依赖托管 CI 作为发布判据：与本地可复跑、离线要求冲突，拒绝。
