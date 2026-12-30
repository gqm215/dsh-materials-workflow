# 证明报告（v0.1 迁移归档）：req-v1-001

> **警示**：v0.1 迁移归档：未经 v0.2 独立验证，无覆盖账本/RTM/claims 校验；仅为历史记录

- runId：req-v1-001（源 v0.1 run：REQ-V1-001）
- 流程 / 预设：materials-refine@1.0.0 / legacy-v1@0.1.0（v0.1 快照）
- 生成时间：2026-12-30T05:03:10.391Z；证据状态：**legacy**；generatedFromRevision：1
- humanApproval：**approved**（由 v0.1 approvalRecords 映射，无 v0.2 subjectHash 绑定）
- 本归档仅保留 v0.1 历史记录；**未经 v0.2 独立验证、覆盖账本、RTM、claims 校验与 clean 闸门**，不得当作 v0.2 已核实交付物。

## 1. 交付物

- 归档发布路径：deliverables/req-v1-001/deliverable.md（77 字节，md）
- sha256：`99c0d46555c2427dc016a485fce0628e5a0da2135b808625dbb95c54acc89911`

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

- legacy/state.v1.json（2647 字节，sha256 `d57bb091bba5b0d9baaae936547b7381bd15f26232ccfb69484927c3e552e330`）
- legacy/requirement.v1.json（477 字节，sha256 `515815f6b22a5226e026f68ef6e6fbf29a52da31fc85c0a882a87670dc036939`）
- legacy/definition.v1.json（760 字节，sha256 `c434ca1ad58d19abb553f48841cd23b5d13a92c93b37a439aa0e809adb2177a8`）
- legacy/VERIFICATION.json（266 字节，sha256 `170a2e0ff4e21578a5265f184b854b0fc1b923d0bfd7fb7337c60eec4e95217c`）
- legacy/VERIFY.md（85 字节，sha256 `50bfb7b60e5f306a80529b9525d625005b446590d3ffd36795ce6ed7d3cf68ff`）

## 6. 复跑与限制

- 本归档不支持 v0.2 复跑/重验；`evidence verify --deep` 对 legacy 归档跳过复跑（仅校验哈希/清单/交付物一致性）。
- 语义结论来自 v0.1 历史记录，未知且不可核实；v1 `runs/` 原目录保持不变。
