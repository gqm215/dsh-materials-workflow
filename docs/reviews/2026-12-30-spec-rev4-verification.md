# v0.2 规格 rev4 针对性 diff 核对

- **审查人**：reviewer（独立审查员）
- **日期**：2026-12-30
- **复核对象**：`docs/specs/v0.2.md`（rev4，478,115 bytes，mtime 2026-12-30 01:38:38）、`docs/adr/0006-command-and-nl-entry.md`、`docs/adr/0008-concurrency-persistence-lock-journal.md`、`docs/TRACEABILITY.md`
- **对照**：[docs/reviews/2026-12-30-spec-rev3-verification.md](2026-12-30-spec-rev3-verification.md) 的 RB-1…RB-4、MF-1…MF-7
- **范围**：只做针对性 diff 核对（未全量重审）；未改任何其他文件；未 commit/push
- **最终结论**：**PASS**（初次核对为 CONDITIONAL；R4-1…R4-5 已由 lead 修复并经本轮复核关闭，见文末 §4「追加核对」）

## 初次核对结论（R4 修复前）：CONDITIONAL（历史）

RB-1…RB-4 的**设计/协议残留已全部关闭**；MF-1…MF-7 的实质项已修。初次核对时仍剩 **5 处文档/测试清单级不一致**（R4-1…R4-5，详见 §2），当时不能立即合并 PR-00。**这 5 项现已全部修复并复核，最终结论以文末 §4 的 PASS 为准。**

---

## 1. RB-1…RB-4 核对（均通过）

| 项 | 状态 | rev4 证据 |
|---|---|---|
| **RB-1 L2 从 A 推导** | **通过** | §5.6.2 第 3 步（line 1531–1540）：明确"均在**完整权威文本 A** 上判定，不从句内 quote 推导"；L1 quote 仅证据定位；L2 在 A 上全文本扫描计算 `derived`，候选==derived 且与 quote 归属一致；否定/转折词表（不要 / 不是 / 别 / 无需 / 取消 / 改为 / 改成 / 而非 / 不用 / 不需要 / 排除 / 避免）在命中前 12 字符/短句窗口检查；A 中多值或"先 A 再 B/A 或 B/A 改成 B"→ `pendingQuestions`（conflict/ambiguous），不得 started；示例覆盖"不要 PDF，改成 Word"与"不要原汁原味，要综合"。ADR-0006 line 18 已同步为"由完整权威文本 A 推出，不是从句内 quote 推导"。A8 已补入 **Q-13**（line 2845，与 A1/A2/A3/A4/A5/A6/A9/A10 并列）与 **G9**（line 2859，A1/A2/A3/A5/A8/A9 探针），并明确 A8 不可得→纯 NL 仅 preview/needs_input、需用户书面接受或 Requirement change。 |
| **RB-2 单一发布事务** | **通过（T8 标签小修）** | §5.9.2（lines 1636–1645）已重写：final approve 发布前置成立 → 一个 `publishCommit`（approvalRecord + approval done + publish done + completed + outcome 同一 newState，rev+1，无中间 publish state、无第二次 journal）；前置不成立 → 仅普通 approve 提交（rev+1，current=publish，lastChecks 失败，ok:false），之后 `materials_submit(stage='publish')` 成功再 +1（共 +2）；recovery 的单独 approve 事务只用于该失败窗口。T9/T10 同步；**TEST-STORE-13、TEST-GATE-07、TEST-PROOF-05 均加入 RB-2 revision 断言**（成功 +1 无中间 state；失败降级总 +2；不重复批准）。仅 T8 的"从→到"标签仍误写（见 §2 R4-2）。 |
| **RB-3 revision/cancel 残留** | **通过** | §3.8 line 1007 已改为"board.revision 只推进 `state.dataRevisions.board`，不推进 `state.revision`"；§3.6 line 844 已删 `cancel`、给出 publish 成功 +1 / 失败降级 +2 口径；§6.2.2 line 1006 改为"不得有 `failed` 未解决（v0.2 无 cancelled 任务状态）"；§2.1 line 308 `bin/materials.mjs` 不再含 cancel/reopen；§2.2 line 377 `src/run/` 无 `cancel.js`；现存的 `cancel` 字样均为"v0.2 无 run cancel/C-05 说明"或 `cancelled` 仅 v1 迁移归档，属正确说明。 |
| **RB-4 OCR 不豁免** | **通过** | §7.7 第 8 条（line 2247）已改为"发布前必须安装 `chi_sim`/`chi_tra` 并真实中文 OCR E2E…未满足不发布；不接受按缺口披露流程演示；用户书面豁免须走 Requirement change"；与 Q-07（line 2833）、G6（line 2850）一致。 |

## 2. MF-1…MF-7 核对与剩余项

| 项 | 状态 | 说明 |
|---|---|---|
| MF-1 占位符 | **通过** | `@@` 匹配数 = 0（原 `@@ROW:6.3.1`、`@@SECTION:E@`×2 已删） |
| MF-2 重复/拼写/TLA-06 映射/§11.7 | **基本通过** | §6.4.1 的 `final-map-valid`/`key-claim-locations` 已各只 1 行（1895/1896）；`finalMapShar256` 拼写已修；TLA-06 行不再提 `neg-accept-stale-approval`（2225）；TRACEABILITY 已补 TLA-06 映射（§8 行、§10 行、REQ-VERIFY-06/REQ-GATE-04/REQ-GATE-06；脚本命中 5 处）；TRACE 99 条独立 REQ 行、全部 specified、引用的 TEST 均在规格中（0 虚构）；§11.7 已加 rev3/rev4 变更注（line 2869） |
| MF-3 fencing 口径 | **规格通过；ADR 需 1 行同步** | 规格 §4.3.3 line 1161 已改为"不宣称已有独立 fencing token，也不宣称能防外部破坏；人工误删锁目录等不在保证内"；**ADR-0008 line 38（Consequences）仍写"人工误删锁目录时靠 revision CAS 防丢更新（STALE_STATE）"**，与同文件 line 22（"边界（MF-3，如实陈述，不宣称已有 fencing）"）矛盾，须删/改 |
| MF-4 excerpt/section | **通过** | §9.7.2 line 2518：`excerpt` 归一化长度 **≥16 字符**写死；`section` 必须是侧车可见文本或最终追踪 `final.location` 中实际存在的标题；验证者抽样 ≥ `max(5, ceil(25% × keyClaims))`，且明确未抽样项的语义正确性非 engine-verified（line 2519）；TEST-LEDGER-07 对应更新（截查行 2671） |
| MF-5 Q-01 promptParameterized | **通过（PR-02 落盘）** | §8.4 line 2339：`prompt` 逐字 + `promptParameterized`（把示例绝对路径替换为 `{{workDir}}`，运行时用需求 `directories.work` 替换）；Q-01 原文哈希仍为 `2119bad7…b69f`（已验证）；`presets/open-book.yaml` 当前仍不存在（`presets/` 目录未建），PR-02 落盘并按同口径记录 `promptParameterizedSha256`；README 须说明示例路径非默认目录。 |
| MF-6 `--yes` 唤醒提示 | **通过** | §5.5 line 1492 增加"唤醒成功但未启动（MF-6）"：命令结果统一为"已提交启动请求（requestId）；若运行未出现，请重发同一命令或使用 `/materials status` 查看"；handler 返回 success 但不声称 run 已创建；请求保留、重发幂等；TEST-CMD-06 已含 `followup` 成功但 agent 未调 start 的恢复性场景（rev4 前已加） |
| MF-7 A8/示例/编号 | **基本通过** | A8 已入 Q-13/G9；§5.6.3 第 2 行是否已补"预设 sources 默认与 grounded NL 不同→冲突"未逐字确认，但 §5.6.2 步骤 5 与 line 1537 已明确该冲突规则，示例缺一行不影响语义；Q-13 编号沿用，可接受 |

### 仍必须修（5 项，全部小修）

- **R4-1（PR-00 合并前）头部版本仍是 rev3**：lines 3–4 写"**rev3** 已纳入…"、`版本：rev3`，line 11 标题为"变更摘要（rev3…）"；`rev4` 仅出现在 line 27 第 13 条末尾与 line 2869 注释。请改：状态/版本为 **rev4**；变更摘要改为 rev3→rev4 或增一节"rev4（RB/MF 收尾）"；§11.8 标题/表补 rev4 关闭结论（或在 §11.8 下加一行 rev4 指针）；ADR-0006/0008 标题中的"rev3"也应改为 rev4（内容已是 rev4 的 RB-1/RB-2/MF-3）。
- **R4-2 T8 过渡表"从→到"错误**：§6.1.1 line 1721 写 `awaiting-final → publishing（单一事务，RB-2）`，但同格正文是"不产生中间 publish state…completed +1"。改为 `awaiting-final → completed（正常，单一 publishCommit）`，失败降级另列 `awaiting-final → publishing`（或 T8a/T8b 拆分，与 T10 对应）；TLA-05 的 StageMachine 状态名以修正后为准。
- **R4-3 TEST-NL-03 缺否定/多值对抗用例**：rev4 摘要（line 27）写"TEST-NL-03 增反例"，但 line 2607 的 TEST-NL-03 仍只有"真 quote+错值（原汁原味→synthesize；整理一下→faithful）/quote 不在权威文本/结构验收片段/model answers"；**没有** "不要 PDF，改成 Word"（quote=PDF、候选 pdf）与 "不要原汁原味，要综合"（quote=原汁原味、候选 faithful）、"做 A 或 B"多值。请加进 TEST-NL-03（或新 TEST-NL-11）：断言 `pendingQuestions` 为 `conflict`/`ambiguous`、不 `started`；否则 RB-1 规则无测试载体。
- **R4-4 ADR-0008 line 38 旧 fencing 口径**："人工误删锁目录时靠 revision CAS 防丢更新（STALE_STATE）"须删除或改为"人工误删/外部破坏不在保证内；无独立 fencing token"（与 line 22 及规格 §4.3.3 line 1161 一致）；同时 ADR-0006/0008 标题"rev3"与内容版本同步。
- **R4-5 §5.6.2 重复标题**：line 1541 的空"4. **权威回答（user_answer）**："与 line 1543 的完整条目重复，删 line 1541（或删空行版）。

### 非阻断备注

- Q-01 的 `prompt` 仍逐字保留 `D:\网络空间安全…` 本机路径（并按设计记入 `promptParameterization.originalExamplePath`），会随 `presets/` 进入 npm；`promptParameterized` 已把运行时路径替换为 `{{workDir}}`。这是用户提供原文的归档取舍，不阻塞；PR-02 README 注明"原文示例路径、非默认目录"即可。
- `§11.8` 仍是 rev3 表；rev4 收尾目前只在 line 27 第 13 条，建议在合并前补一条 rev4 关闭摘要（与 §11.8 不冲突）。
- 本次未复核 ADR-0005/0007/0009/0010 全文（不在本任务 diff 范围）；lead 接受 ADR 前可让架构师确认它们与 rev4 的 T8/RB-2 文字不冲突。

## 3. 最终判定与合并条件

**当前：CONDITIONAL。** 没有需要重开设计或改协议的项；RB-1/L2-from-A、RB-2 单一发布事务、RB-3、RB-4、MF-1/2/4/5/6 实质均通过。修完 **R4-1…R4-5**（均为文本/测试清单；预计 ≤15 分钟）后即为 **PASS**。

**PR-00 合并前必须完成**：
1. R4-1（版本标签 rev4 + 摘要/ADR 标题 + §11.8 指针）；
2. R4-2（T8 从→到改 completed）；
3. R4-3（TEST-NL-03 加否定/多值对抗例）；
4. R4-4（ADR-0008 Consequences 删旧 fencing 句；ADR 标题 rev4）；
5. R4-5（删重复"4. 权威回答"）。

完成后把 diff 发我，我做一次 5 分钟针对性确认并给出 **PASS**；随后可接受 ADR-0005…0010 并合并 PR-00。实现侧的前置门不变（A8 与 A3 同级发布阻断、PR-03 的 TEST-STORE-13/14、PR-06 的 A8 真实探针、PR-14 的 TLA 2 正 + 3 负实跑、真实中文 OCR/Office/pdftotext E2E、`release-gate` 解析 `summary.json` 与 `--deep`）。

## 4. 追加核对（R4-1…R4-5 修复后）：**PASS**

**核对时间**：2026-12-30（lead 完成 5 项修改后）；对象：`docs/specs/v0.2.md` 478,115 bytes / mtime 01:38:38、ADR-0006（9,300 bytes）、ADR-0008（11,967 bytes），mtime 01:38:44。

| 项 | 结果 | 复核证据 |
|---|---|---|
| R4-1 版本/摘要/ADR 标题 | **已关闭** | 规格 lines 3–4：状态与版本均为 **rev4**；line 11 新增"变更摘要（rev4 收尾，回应 R4-1…R4-5）"；`rev4` 共 6 处（含 §11.8/附注）；ADR-0006 标题"rev4：权威话语接地、否定/多值处理与幂等唤醒"、Note 改 rev4；ADR-0008 标题"rev4：锁目录协议、revision 分层、单一发布事务与 fencing 边界"、Note 改 rev4 |
| R4-2 T8 标签 | **已关闭** | line 1723 `T8` 为 `awaiting-final → completed`（正常，单一 `publishCommit`），正文明确无中间 publish state、rev 仅 +1；line 1724 新增 `T8a` 为 `awaiting-final → publishing`（失败降级；approve-only，rev+1，ok:false，重试 publish 再 +1，总 +2），与 §5.9.2/T9/T10/TEST-STORE-13/GATE-07/PROOF-05 一致 |
| R4-3 TEST-NL-03 否定/多值 | **已关闭** | line 2610 的 TEST-NL-03 已加入：权威文本「不要 PDF，改成 Word」+候选 format=pdf+quote「PDF」→ `pendingQuestions`(conflict)、不 `started`；「不要原汁原味，要综合」+候选 mode=faithful+quote「原汁原味」→ conflict、不 `started`；「做 A 或 B」→ ambiguous、不 `started`；并保留原有真 quote+错值/弱证据/模型 answers 反例 |
| R4-4 ADR-0008 fencing | **已关闭** | ADR-0008 line 38 已改为"人工误删或外部破坏锁目录**不在保证内**，不宣称 revision CAS 能防止此场景下的丢更新（协议正确性依赖锁不被外部破坏的环境假设）"；与 line 22、规格 §4.3.3 line 1161 一致 |
| R4-5 重复标题 | **已关闭** | §5.6.2 现仅 line 1543 一条完整"4. **权威回答（user_answer）**"；原 line 1541 空重复标题已删除 |

**回归扫描**：`@@` 占位符 = 0；`finalMapShar` 拼写 = 0；`final-map-valid`/`key-claim-locations` 各 1 行；TLA-06 行不含旧负对照名；`§11.7` 历史对照带 rev3/rev4 变更注；规格中 `TLA-08/09` 无引用；TRACEABILITY 仍为 99 条独立 REQ 行、全部 `specified`、TEST 引用全部存在于规格（0 虚构）；TRACE 的 TLA-06 映射仍在（§8/§10 汇总行、REQ-VERIFY-06/REQ-GATE-04/REQ-GATE-06）；`presets/` 仍不存在（Q-01 的 `promptParameterized` 落盘在 PR-02，属预期）。

**最终判定：PASS。** 规格 rev4、ADR-0006/0008、TRACEABILITY 可作为 v0.2.0 实现与验证基线；**可接受 ADR-0005…0010 为 Accepted，并提交/合并 PR-00**。

**进入实现后的必须前置门（不因 PASS 而取消）**：
- A8 与 A3 同为发布阻断：PR-06 前实测 Host 能否读取本次工具调用前最近真实 user 消息并注入 `authority`；若不可得，纯 NL 只能 preview/needs_input，须用户书面接受或 Requirement change；A3 不成立则独立验证发布阻断。
- PR-01/PR-03 必须实现 B-02/B-03/B-04 修正协议：TEST-STORE-13/14、TEST-GATE-07、TEST-PROOF-05、2 个 TLA 正对照 + 3 个负对照（`neg-skip-gate`/`neg-no-cas`/`neg-ttl-breaks-live`）实跑。
- PR-06/07/09 的 A1/A2/A4/A8、A3、A9 真实 Desktop 探针；PR-11/PR-14 前 `presets/open-book.yaml`（`prompt` + `promptParameterized` + 哈希）、真实中文 OCR（`chi_sim`/`chi_tra`）+ Office + pdftotext E2E、REAL_TOOLS 零跳过。
- 发布前 `release-gate` 解析 `formal/out/summary.json`、`evidence verify --deep`、G6/G9 记录与人工签署；未过不发布。

## 附：核对证据（初次核对 + 追加核对）

- 初次核对（rev4 01:36:44）：`docs/specs/v0.2.md` 476,693 bytes；TRACE 99 行/全部 specified；TEST 引用 0 虚构；TLA-06 映射 5 处；`@@`=0、`finalMapShar`=0；当时发现 R4-1…R4-5（版本仍 rev3、T8 标签、TEST-NL-03 缺例、ADR-0008 line 38 旧句、重复标题）。
- 追加核对（rev4 01:38:38/01:38:44）：`docs/specs/v0.2.md` 478,115 bytes；R4-1…R4-5 全部关闭（证据见 §4）；`rev4` 6 处；`@@`=0、`finalMapShar`=0；T8/T8a 与 §5.9.2/T9/T10 一致；TEST-NL-03 含否定/多值三例；ADR-0006/0008 标题与 Note 为 rev4，ADR-0008 Consequences 已改边界口径；TRACEABILITY 未被本轮修改（mtime 01:36:44，99 REQ、全 specified、0 虚构 TEST）。
- `presets/` 当前不存在（Q-01 文件落地待 PR-02）；规格内 prompt 哈希 `2119bad7…b69f` 已复算一致。
- 本轮只更新本文件；未改规格/ADR/TRACEABILITY/实现；未 commit/push。

<!-- END-OF-REVIEW -->
