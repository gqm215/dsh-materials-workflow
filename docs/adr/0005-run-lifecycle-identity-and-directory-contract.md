# ADR-0005: 运行生命周期、身份与目录契约（修订 ADR-0002）

- Status: Accepted
- Date: 2026-12-30
- Note: Accepted by lead in PR-00 (2026-12-30) per spec v0.2.0 rev4.

## Context

v0.1 在渲染预览上审批，`runs/<id>/` 布局未区分候选、交付物与证明包，也没有 req-id 驱动的永不覆盖约束。v0.2 要求人批准的正是最终发布的字节，且历史永不覆盖。本 ADR 细化 ADR-0002 的目录与身份契约。

## Decision

- **固定顺序**：内置流程 `intake → confirm-requirement → … → render → verify → approval(final) → publish`；含这些阶段的自定义流程保持 `render → verify → approval(final) → publish` 相对顺序，`publish` 恒为最后。阶段只 +1 前进；唯一回退是人工 reject（final 门重开到 draft、plan 门重开到 plan、requirement 门 stay）或 CLI reopen。
- **门与重确认**：内置流程为 human 三段门（需求、计划、最终），简单流程可合并需求+计划。`--yes` 与 NL 高置信只决定是否创建 run，不跳任何门。需求关键字段修订、计划确认后 `board.scopeHash` 变化、未接受类型的 major/blocking 缺口、验收变 unmet/partial、工具链缺失触发 `reconfirm`；期间 `materials_submit` 返回 `RECONFIRM_REQUIRED`，仅 `materials_approve(gate=change)` 可清。
- **身份**：`runId == req-id`，一次运行一个唯一 id；自动 id 须同时空闲于 `_dsh/runs/<id>/`、`requirements/<id>.json`、`deliverables/<id>/`、`evidence/<id>/`，任一占用即 `REQ_ID_TAKEN`。「同需求重跑 = 新运行 = 新 req-id」，旧需求/交付物/证据永不被覆盖。
- **目录契约（修订 ADR-0002）**：`requirements/<req-id>.json` 为有效需求；`_dsh/runs/<run-id>/.workflow/` 存控制面；`_dsh/runs/<run-id>/50_final/candidate/<deliverable.file>` 是审批对象；`deliverables/<req-id>/` 仅由引擎在 publish 原子写入；`evidence/<req-id>/` 为独立证明包。发布时 `cleanupCheck` 校验 `deliverables/` 文件集合与哈希恰为预期交付物。
- **审批对象**：`approval(final)` 的 `subjectHash = sha256(canonicalJson(subjects))`，绑定 `candidateSha256/deliverableFile/sidecarSha256/traceabilityFinalSha256/finalMapSha256/verificationReportSha256/gapsDigest` 等。仅 owner 经 Host `userQuestions` 向真人提问；提问前后锁内重算 subject，变化则 `SUBJECT_CHANGED_DURING_APPROVAL`，不记录不推进。`policy:'auto'` 记 `waived`，永不计人工批准。final 批准提交后同调用执行 `publishAttempt`；失败保留批准，用 `materials_submit(stage:'publish')` 重试。

## Consequences

- 审批语义等于「批准确切字节」；候选被改则批准失效，`deliverables/` 不可能先于批准出现。
- 每次重跑产生新目录，占用增加但历史与证明永久可查；发布失败不丢批准。
- 可验证：转移表 T1–T16、不变量 I1–I9、TLA-01/02/03/06/07/09、TEST-GATE-*、TEST-PROOF-05。

## Alternatives considered

- 渲染前审批、发布时再生成候选：批准对象与交付字节不一致，拒绝。
- 同 req-id 覆盖发布或加版本子目录：破坏历史永不覆盖，拒绝。
- 把 awaiting/blocked 存入 state：派生状态更易不一致，拒绝。
