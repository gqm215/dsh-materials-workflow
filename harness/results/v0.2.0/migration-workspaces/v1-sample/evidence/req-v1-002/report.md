# 证明报告（v0.1 迁移归档）：req-v1-002

> **警示**：v0.1 迁移归档：未经 v0.2 独立验证，无覆盖账本/RTM/claims 校验；仅为历史记录

- runId：req-v1-002（源 v0.1 run：REQ-V1-002）
- 流程 / 预设：materials-refine@1.0.0 / legacy-v1@0.1.0（v0.1 快照）
- 生成时间：2026-12-30T05:03:10.391Z；证据状态：**legacy**；generatedFromRevision：1
- humanApproval：**approved**（由 v0.1 approvalRecords 映射，无 v0.2 subjectHash 绑定）
- 本归档仅保留 v0.1 历史记录；**未经 v0.2 独立验证、覆盖账本、RTM、claims 校验与 clean 闸门**，不得当作 v0.2 已核实交付物。

## 1. 交付物

- 未发布交付物（v1 未完成、交付物缺失或格式不受 v0.2 支持；详见迁移报告 unsupported 项）。

### 未发布/不支持项

- DELIVERABLE_FORMAT_UNSUPPORTED：v1 交付物格式 xlsx 不受 v0.2 支持（支持 md/docx/pptx/pdf/html）；仅归档不发布

## 2. v0.1 阶段与检查（历史）

| 阶段 | kind | 状态 | attempts | 摘要 |
|---|---|---|---|---|
| intake | builtin-intake | done | 1 | registered 1 source file(s) |
| understand | work | done | 1 | ok |
| plan | work | done | 1 | ok |
| draft | work | done | 1 | ok |
| approval | approval | done | 1 | approved |
| finalize | work | done | 1 | ok |

## 3. v0.1 审批记录（历史，human-attested 无 subject 绑定）

- APR-0001：stage=approval gate=final decision=approve at=2026-12-29T10:20:00.000Z note=v1 审批通过

## 4. v0.2 校验状态

- 覆盖账本：未执行（legacy 归档无 units/coverage）。
- 追踪矩阵 / final-map / clean / 独立验证 / rubric：未执行（v0.1 无对应产物）。
- 结论为 `legacy`，不是 `engine-verified` 的 v0.2 合规证明；原 v0.1 `VERIFICATION.json`/`VERIFY.md` 原样保存在 `legacy/`。

## 5. 原始文件（legacy/）

- legacy/state.v1.json（2645 字节，sha256 `4b74013b1f3d4b97aa9e6971095ceb463a23782b9a6ac0fdd484810e18bd60da`）
- legacy/requirement.v1.json（475 字节，sha256 `c4213ce505c36e22ffbf04a1b9b904969833bd671f35d12abb6cdd8dc161ae19`）
- legacy/definition.v1.json（760 字节，sha256 `c434ca1ad58d19abb553f48841cd23b5d13a92c93b37a439aa0e809adb2177a8`）

## 6. 复跑与限制

- 本归档不支持 v0.2 复跑/重验；`evidence verify --deep` 对 legacy 归档跳过复跑（仅校验哈希/清单/交付物一致性）。
- 语义结论来自 v0.1 历史记录，未知且不可核实；v1 `runs/` 原目录保持不变。
