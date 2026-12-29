# v0.2 规格 rev3 复核：B-01…B-11 关闭验证

- **审查人**：reviewer（独立审查员）
- **日期**：2026-12-30
- **复核对象**：`docs/specs/v0.2.md` **rev3**（468,512 bytes / 2,978 行）、`docs/adr/0006-command-and-nl-entry.md`、`docs/adr/0008-concurrency-persistence-lock-journal.md`、`docs/TRACEABILITY.md`、`presets/open-book.yaml` 的归档声明
- **对照**：[docs/reviews/2026-12-30-spec-review.md](2026-12-30-spec-review.md) 的 B-01…B-11、N 项与 Q 结论
- **写入范围**：仅本文件；未改规格/ADR/实现/TRACEABILITY；未 commit/push
- **方法**：只查关闭点与残留：逐条读 B-01…B-11 对应新章节、ADR-0006/0008 全文、TRACEABILITY 计数与引用、`wsl -l -q`、open-book prompt 哈希、REQ/TEST/TLA 交叉引用脚本核对
- **未验证**：真实 DSH Desktop 探针（A1…A10）、真实 TLA 正式运行、真实 OCR/Office/LaTeX（仍属实现/发布门禁）；本轮为规格层复核

## 结论：**CONDITIONAL（有条件通过）**

rev3 是**真正的协议级修复**：B-02/B-04/B-05/B-06/B-07/B-08 的核心设计已关闭；B-01 的权威话语 + 两层接地、B-03 的单一发布事务、B-09 的 2 规约/3 负对照、B-10 的默认 html + OCR 门禁、B-11 的裁剪均已落成可实现的契约。**不再有需要重做设计的大洞**。

但不能按"全关闭 / PASS"放行：仍有 **3 个阻断性残留（RB-1…RB-3，均为局部协议/文字一致性，修改量小）**，外加若干必须在批准/实现前清理的文档缺陷（MF）。修完 RB-1…RB-3 + MF-1…MF-5 后，规格可进入实现，无需再来一轮全量 rev4 审查——由我做一次针对性 diff 核对即可。**若 RB-1/RB-2 不修，则不能进入 PR-06/PR-03 的对应实现。**

---

## 1. B-01…B-11 逐项复核

| 项 | 状态 | 复核依据 | 残留 |
|---|---|---|---|
| **B-01 NL 接地** | **部分关闭（RB-1）** | §3.2.2、§5.6.1–5.6.4、§5.7、§2.1 A8、ADR-0006 已改为：Host 注入权威 utterance/answers；模型 `userUtterance`/`answers[].quote` 不参与高置信；L1 quote⊆A + L2 字段词表/片段推导；无权威文本纯 NL 永不 `started`；模型 confidence/conflicts 不读；冲突由引擎算；TEST-NL-01/03/04/06 含"真 quote+错值/伪造 answers/无权威话语"反例 | **① L2 从 quote 计算 derived，而非从权威文本 A 计算**（见 RB-1）；② A8 成为 NL 直启的承重项但仍是 `[DSH-CONFIRM]`，且 Q-13 的探针清单与 G9 都**漏列 A8**（仅 PR-06 列出） |
| **B-02 revision** | **已关闭（有一处残留文字，RB-3）** | §3.6/§3.7.1 line 897/§4.3.4/§6.2.2/§6.5/I7/I11 已统一：ledger/board/verify 只推 `dataRevisions.{coverage,board}`，不推 `state.revision`；§3.7.1 的"一起提交？"已删除；TEST-STORE-10/12、TEST-GATE-08 覆盖 | §3.8 line 1008 仍写 "`board.revision` … 与 `state.revision` 一起在同一 run 锁内推进"；§3.6 line 844 仍把 `cancel` 列入 revision 推进；§6.2.2 line 1007 仍写 `failed/cancelled`；文档/源码清单仍留 `bin … cancel`、`src/run/cancel.js`（RB-3） |
| **B-03 发布事务** | **协议已关闭；规格文字仍自相矛盾（RB-2）** | §4.4.2 重写为单一 `publishCommit`：一个 journal、一个 state 提交点；证据基于 `newState.revision` 封存；恢复表覆盖 journal/rename/evidence/state 各窗口，`dest` 哈希正确必须 roll-forward、仅哈希不符才隔离；ADR-0008 同步（含发布前置不成立时"仅做普通 approve 提交"的降级） | **§5.9.2 line 1635 与 T8/T9/T10 仍写"先 commit（rev+1，current=publish）→ 立即 publishAttempt（独立事务）"**，与 §4.4.2/ADR-0008 的"批准 + completed 同一 newState/同一 revision"冲突（见 RB-2） |
| **B-04 锁协议** | **已关闭（有一处过度声明，MF-3）** | §4.3.3 改为 `mkdir` 锁目录 + `owner.json` 原子写 + grace 2000ms；**仅同机 hostname + ESRCH 可接管**；心跳仅诊断、TTL 不破活锁；grace 后无合法 owner 也不破；release/takeover 均 rename 到唯一 quarantine 并复核 token；不再"校验后按原路径 unlink"；TEST-STORE-14 覆盖活锁停滞/半写/竞态/EPERM/异主机；`neg-ttl-breaks-live` 入 TLA-04；ADR-0008 重写一致 | "即使锁被外部误删/人工删除，旧持有者提交因 revision 已推进而失败" 不成立：锁失效后两写者可各自读同一 rev、各自写 rev+1，后写覆盖先写；无原子条件写。锁协议本身已不误破活锁，故非阻断；删掉该宣称或加真正提交前锁 token 校验/条件写（MF-3） |
| **B-05 final-map** | **已关闭（有 2 个残余风险，MF-4）** | §9.7.2 唯一协议：md/html 引擎写；latex/office 由 agent 在 render 阶段**必填**写（覆盖全部 key claims + 全部 A#），`candidateSha256` 绑定候选、`excerpt` 是侧车归一化子串、`section` 与最终追踪一致；`final-locations` 与"≥16/前40字符"草稿规则全部删除；`final-map-valid`/`key-claim-locations` 确定性校验 + 验证者抽样≥max(3,20%)；guard 放行仅 render+对应 adapter | ① `excerpt` 只要求"非空"子串，无最小长度/信息量下限，1 个字的 excerpt 也能过确定性检查；② 非抽样关键结论的 `section`/语义正确性仍靠 model-attested；对 key claim 的 `section` 仅"非空且与追踪一致"，若该 claim 不在验收行中无独立锚定。建议加 `excerpt` 归一化最小长度（如 ≥12–16 字符）与 `section` 存在性校验（MF-4） |
| **B-06 render.json/guard** | **已关闭（清理项，MF-2）** | §2.6 保护路径按阶段+adapter 精确放行：`render.json` 恒引擎写；office 仅 render 阶段可写 `candidate/**`、`render-notes.json`、`final-map.json`；latex 可写 `build/**`、`final-map.json`、可选 notes；md/html 全引擎；`guard-consistency` 已删；§9.4.1 归属口径与 §3.9 一致；TEST-FMT-06/07 加"agent 写 render.json 被拒" | §6.4.1 中 `final-map-valid`/`key-claim-locations` **各重复两行**（lines 1889–1892）；`render-record-valid` 输出字段拼写 `finalMapShar256`（line 1885） |
| **B-07 角色闭合** | **已关闭** | §6.2.1：`create/reopen` 仅 owner，且仅 plan 阶段或已批准 change 后、verify 前；worker 只 claim/heartbeat/complete/fail/release；任何写板/账本即入 `producerSessionIds`；§6.7.1：`materials_verify claim` 即入 `verifierSessionIds`；verifier 对 task/ledger/revise/submit/approve 一律 `VERIFIER_IS_PRODUCER`；owner 不得 claim VT；`materials_task` 创建 verify 被禁；TEST-BOARD-07/TEST-VERIFY-05 覆盖 | 无阻断残留；仅需确认 §3.6 的 `producerSessionIds` 定义与 §6.2.1/§6.7.1 一致（当前一致） |
| **B-08 A2/幂等** | **已关闭（一个运行依赖需接受）** | A2 的"仅返回文本"降级删除；完整四字段 `followup`（源码已核实，剩 Desktop E2E 探针）；所有 `--yes`（含纯 flags）handler 写 `.intake/<requestId>.json`（`requestId = sha256(owner · command · canonical(flags) · nlPrompt??'')`）并唤醒，**handler 不建 run**；`materials_start({commandRequestId})` 幂等创建/重放；唤醒失败 → error、不建 run；replay 同 requestId 返回原 run；要重跑改 flag 或 `--set reqId`；TEST-CMD-06/10 覆盖 | 运行的创建现在**依赖 agent 真的调用 `materials_start`**；若模型收到唤醒后不调用，用户只看到"已唤醒"、无 run（请求文件保留，可重发同命令）。需在命令结果/README 明确"启动中，若未开始请重发同命令或查 /materials status"，并加一个"唤醒成功但未调用 start"的可恢复性验收（非阻断） |
| **B-09 TLA/WSL** | **规格已关闭；正式运行仍为发布阻断（如实声明）** | §7.6 仅 `StageMachine.tla` + `ConcurrentCommit.tla`；3 负对照 `neg-skip-gate`/`neg-no-cas`/`neg-ttl-breaks-live`；`TaskBoard.tla` 删除；TLA-01…07；run 脚本不硬编码 `-d Ubuntu`，默认发行版或 `TLA_WSL_DISTRO`，启动前 `wsl -l -q` 校验；jar 持久缓存 `~/.cache/tla2tools` + 固定 SHA；`summary.json` 由 release-gate 解析正过+负失败；§7.7/§11.5 如实声明"当前尚无 formal/ 实现，发布前必跑" | TLA-06 行仍提"可替换为 `neg-accept-stale-approval` 之外的第三负对照"——该负对照已删，应删该括注；`TLA-06` 在 TRACEABILITY 中**没有 REQ 行映射**（见 §2）；正式运行未做属发布前置，不是规格缺陷 |
| **B-10 发布门禁** | **已关闭（一处旧文案，RB-4）** | §8.4/§8.6：open-book 默认 `html`；docx/pdf 需 `office:'present'` 否则启动阻断；`research-report` 等 docx/pdf 同规则；§9.6 能力矩阵；§11.5 Q-07 锁定：发布前真实中文 OCR E2E（`chi_sim`/`chi_tra`）+ Office/pdftotext 默认路径真实冒烟，不接受缺口替代；§11.6 G6 要求 REAL_TOOLS 零跳过；TEST-WF-04/05、TEST-FMT-10 更新 | **§7.7 已知局限第 8 条仍写"…或按缺口披露流程演示"**（line 2243），与 Q-07/G6 直接冲突，必须删除/改为"发布前必须真实安装并 E2E；否则不发布"（RB-4） |
| **B-11 裁剪** | **已关闭（清理项）** | §11.2 的 C-01…C-10 全部落地：TLA 2+3；无 plan 后 scopeHash reconfirm（仅两类触发，§5.9.3）；`materials_task create/reopen` owner-only；`materials_resume` 单次交接；CLI 只保留 verify/claim/evidence verify/migrate/runs/definitions；rubric base+overrides；工作区动态命令尽力而为（A1 不阻塞发布，`/materials <id>` 保证）；open-book html；evidence 默认浅/`--deep`；质量小样本非统计证明；§11.2 明示被裁项不得悄悄恢复 | 残留 `bin … cancel`、`src/run/cancel.js`、§3.6 `cancel` 在 revision 列表、§6.2.2 `failed/cancelled` 等旧文案（RB-3/MF） |

---

## 2. ADR-0006/0008 与 TRACEABILITY 核对

### ADR-0006（rev3）

- 与规格 §5.4–§5.7/§3.2.2 基本一致：handler 不建 run、稳定 requestId、`followup` 完整四字段、权威话语 Host 注入、无权威不直启、两层接地、模型 `userUtterance`/`answers[].quote` 不采信、C-07 动态命令尽力而为、统一主模型。
- **同一处需同步 RB-1**：ADR 也写"L2 字段值由 **quote** 按词表推出"；修规格时应改为"由权威文本 A 推出（quote 仅作证据定位）"或等价规则，否则 ADR 与规格一起保留漏洞。
- ADR 明确"若 A8 不可得，纯 NL 仅预览/追问（命令路径不受影响），README/报告说明"——这是诚实的降级，但需在验收上明确：若 A8 失败，基线 §3.2"NL 高置信直接启动"仅在命令路径成立，属功能缺口，必须走 Requirement change 或用户接受；不能只列为"探针项"（见 RB-1）。

### ADR-0008（rev3）

- 与规格 §4.3.3（mkdir 锁、ESRCH、grace、quarantine）、§4.4.2（单一 publishCommit + dest 缺失/不符恢复 + 无 journal dest 正确 roll-forward + state completed 后 drift 不改文件）一致；并明确了规格 §5.9.2 缺失的分支：**发布前置不成立时只做一次普通 approve 提交（current=publish），否则批准 + completed 同一 newState/revision**。这正是 RB-2 应采用的文字。
- 保留两处需与规格同步修：
  1. "fencing…即使锁被外部误删/人工删除，旧持有者提交因 revision 已变而 `STALE_STATE`" 与规格同源过度声明（MF-3）；锁失效后两写者都从同一 rev 计算 `rev+1`，后写覆盖先写——只能靠真正条件写/提交前 token+revision 复核，当前未定义。
  2. 普通提交 step 顺序/证据重建与 §4.4 一致；发布"state 写前封存证据、state 写后不重建"依赖单一事务 + roll-forward，已写清。

### TRACEABILITY

- **REQ 覆盖属实**：脚本核对 `docs/TRACEABILITY.md` 有 **99 条独立 REQ 行**（无缺、无重、无多余），全部状态 `specified`；按域计数 7+9+6+6+7+8+9+7+5+7+4+7+4+6+4+3 = 99；引用的 TEST id 全部存在于规格 §10.2（0 个虚构）。基线 15 节 → REQ 区域的汇总表也在。
- **两处需修（MF-2）**：
  1. `TLA-06`（ApprovalOnlyByRecordedApprove / ApprovalBoundToSubject）在 TRACE 中**没有映射到任何 REQ 行**（只在头部说明里出现"TLA-03/06"）；REQ-GATE-04/06、REQ-VERIFY-06 的 TLA 列未含 TLA-06。`TLA-04` 仅在 `TLA-03/04/05` 范围内出现（可接受但建议拆开）。
  2. 头部说明正确写了"TLA-08/09 no longer exist"，全表无 TLA-08 的映射误用；**但** TLA-06 的覆盖缺口意味着"形式化↔需求"链不完整，不能只以"99 REQ 齐"声称追溯完整。
- 结论：**99 REQ 覆盖属实**；TRACE 不是"只有数量对"——可执行测试引用真实；补 TLA-06 映射即可。

---

## 3. 剩余阻断项（必须在规格批准/对应 PR 前修）

### RB-1（B-01 残留，阻断 PR-06）：L2 仍由模型可选的 quote 计算，而非权威话语 A

- **证据**：§5.6.2 第 3 步（line 1534）："引擎按字段规则从 **quote** 计算 `derived`；仅当候选值 == derived 时才算 `nl` 已接地"；`mode/operations/format` 词表均从 quote 推导；§3.2.2/ADR-0006 同。
- **反例**：权威话语 A = "用 slides 的课件做成教材，**不要 PDF，改成 Word**"；模型取 `quote:"PDF"`（L1 通过）、候选 `format:"pdf"`，L2 从 quote 得 `pdf`，与 `/ppt2book` 预设 `pdf` 一致、无冲突 → `started`，而用户明确要 Word。`mode` 同理："不要原汁原味，要综合归纳" 取 quote "原汁原味" 可推出 faithful。**模型通过选择 quote 窗口把否定/转折/并列的其他取值排除在推导之外**，与 rev2 的"模型选证据"本质相同，只是把字段值换成 quote 内的词。
- **修复（最小）**：
  1. `mode/operations/format` 的 derived 改为**从完整权威文本 A（归一化后）计算**；若 A 中命中多个不同值、或命中值附近存在否定词（不要/不是/别/无需/取消/改为/而非…）/转折，判 `ambiguous` 或 `conflict` → `needs_input`，不得用 quote 子集推导。`quote` 只保留 L1 证据定位作用（可要求 quote 与 derived(A) 一致）。
  2. `sources`/`preset`/`structure`/`acceptance` 已在 A 上计算，保持；`structure/acceptance` 的"关键词后片段"若存在多个片段/否定，也按 ambiguous 处理（当前仅"每项是片段子串"）。
  3. 新增 TEST-NL-03 反例：「不要 PDF，改成 Word」+ 候选 pdf + quote "PDF"；「不要原汁原味，要综合」+ 候选 faithful + quote "原汁原味"；「先做 A 再做 B」类多值；全部必须 `needs_input`/`ambiguous`，不得 `started`。同步改 ADR-0006。
- **A8 承重项**：A8 仍是 §2.1 表中 `[DSH-CONFIRM]`；纯 NL 直启完全依赖它。把 **A8 加入 Q-13 的探针清单与 §11.6 G9**（与 A3 同级的发布阻断；当前 Q-13 列 A1/A2/A3/A4/A5/A6/A9/A10，G9 列 A1/A2/A3/A5/A9，均漏 A8）。若 A8 无法实现：纯 NL 只能 preview/needs_input，基线 §3.2"NL 高置信直接启动"只剩命令路径——必须在发布前取得用户对 Requirement change 的豁免，不得只降级不声明。PR-06 退出条件保留 A8 探针。

### RB-2（B-03 残留，阻断 PR-03）：§5.9.2 与 T8/T9/T10 仍是"两次事务"，与单一发布事务冲突

- **证据**：
  - §4.4.2（lines 1204–1216）：`publishAttempt(preState, preApprovalRecord)` 在**一个** `newState` 里 `applyApprove`（若本次为 approve final）+ publish + `status='completed'`，一次 `state` 写入（`rev+1`）；ADR-0008 明确"否则执行单一 `publishCommit`（批准记录与 completed 同在一个 newState/一个 revision）"。
  - 但 §5.9.2 line 1635 仍写："若下一阶段为 builtin-publish → **commit（rev+1，stage=approval done, current=publish）后立即 publishAttempt（§4.4.2，独立事务）**"；T8 仍写"state 提交（rev+1，current=publish）；随后 publishAttempt（rev+1 至 completed）"；T9/T10 仍以"publishing"为中间态。这会使批准+发布成功消耗 **2 个 revision（R+1、R+2）** 并产生中间 state（current=publish），与单一事务的 **1 个 revision（R+1）** 不一致；TEST-STORE-13/TEST-GATE-07 的预期会分裂，TLA-05 的 `PublishRollForward`/state 步数也对不上。
  - 另：ADR-0008 的降级分支"发布前置不成立 → 只做一次普通 approve 提交（记录批准，current=publish，lastChecks 失败）"在 §5.9.2/T8 没有对应文字；§4.4.2 恢复表引用了"若本次是 approve 且批准尚未写入 state，则按 §5.9.2 将批准记录单独提交为 approve 事务"，但 §5.9.2 本身没有描述这个分支。
- **修复（最小，直接采用 ADR-0008 表述）**：
  1. §5.9.2 第 3 步改为：最终门 approve 时，锁内复核 revision/subjects 后：若发布前置成立 → 调 `publishCommit`（批准记录 + completed 同一 newState/同一 revision；成功返回 completed；若发布中失败按 §4.4.2 隔离/回滚并保留批准——按恢复表处理）；若发布前置不成立（目标已存在/候选哈希或 subject 不符/候选缺失/clean 未过）→ **只做一次普通 approve 提交**（记录批准、current=publish、lastChecks 记失败、不发布），再返回 `ok:false`，之后 `materials_submit(stage:'publish')` 重试。
  2. T8/T9/T10 改成与上述一致：正常路径 `awaiting-final → completed`（rev+1，无中间 state）；降级/失败路径 `awaiting-final → publishing`（approve-only，rev+1），`publishing → completed`（publishCommit，rev+1）。`publishing` 派生状态仅在"批准已记录但发布未完成/重试"时出现。
  3. 明确 `materials_approve` 返回值：成功发布时 `decision:'approve'` 且 `completed`；发布前置失败时 `ok:false` + 批准已存 + 可重试；recovery 的"单独 approve 事务"也只用于这些失败窗口。
  4. TEST-STORE-13/TEST-PROOF-05/TEST-GATE-07 增加 revision 计数断言：approve+发布成功 = 恰好 +1；失败降级 = +2（approve-only + 重试 publish）；TLA-05 覆盖同一状态机。

### RB-3（B-02 残留，阻断实现前清理）：§3.8 line 1008 仍写"board.revision 与 state.revision 一起推进"

- **证据**：§3.8 line 1008："`history` 追加审计；`board.revision` 每次任务变更 +1；**与 `state.revision` 一起在同一 run 锁内推进**（§4.4）"；与 §3.6 line 844、§6.2.2 line 1806、I7/I11 矛盾（后者明确不推 state.revision）。
- 同批残留：§3.6 line 844 仍把 `cancel` 列入 `state.revision` 推进（C-05 已删）；§6.2.2 line 1007 仍写 `failed/cancelled`（任务状态已删 cancelled）；§2.1 line 308 `bin/materials.mjs … cancel`；§2.2 line 377 `cancel.js`。这些是"C-05/N-15 已删"与旧文案并存；实现者若照 §3.8/§3.6 写会做出与 I7/I11 相反的行为。
- **修复**：line 1008 改为"`board.revision` 每次任务变更 +1，只推进 `state.dataRevisions.board`，不推进 `state.revision`"；删 844 的 `cancel`、1007 的 `cancelled`、bin/cancel.js 残留（若保留 `status:'cancelled'` 仅用于 v1 迁移，注明不可由 v0.2 产生）。无需设计改动。

### RB-4（B-10 残留，阻断发布语义一致性）：§7.7 第 8 条仍允许"按缺口披露流程演示"替代真实中文 OCR

- **证据**：§7.7 line 2243："本机当前缺中文 OCR 语言包…中文扫描件路径在发布前必须安装 `chi_sim`/`chi_tra` **或按缺口披露流程演示**"；与 §11.5 Q-07（"必须真实中文 OCR E2E…不接受缺口流程替代"）、§11.6 G6（"REAL_TOOLS 零跳过"）、§9.6 冲突。
- **修复**：删除"或按缺口披露流程演示"，改为"发布前必须安装语言包并完成真实中文 OCR E2E；未满足不发布；如用户书面豁免，走 Requirement change 并在证据/报告披露"；同步 §7.7 其余 OCR 表述与 README（实现时）。

**结论**：RB-1、RB-2 是真正的阻断（一个 NL 健全性、一个状态机/修订数一致性）；RB-3、RB-4 是短文字修复。四项合计修改量约 1 小时，不需要重做设计或重写章节。

---

## 4. 非阻断必须修项（MF，批准/实现前清理）

| ID | 问题 | 位置 | 修复 |
|---|---|---|---|
| MF-1 | **模板占位符残留在正文**：`@@ROW:6.3.1`（1 处）、`@@SECTION:E@`（2 处） | lines 898、1496、1681 | 直接删除；加一个"禁止 `@@` 占位符"的文档检查脚本（否则会进入实现/审查视线） |
| MF-2 | 文档一致性小缺陷 | ① §6.4.1 `final-map-valid`/`key-claim-locations` 各重复两行（1889–1892）；② `render-record-valid` 的 `finalMapShar256` 拼写（1885）；③ TLA-06 行提到已删除的 `neg-accept-stale-approval`（2221）；④ TRACEABILITY 无 TLA-06 映射（§2）；⑤ §11.7 R-12 行仍提 `final-locations`（历史对照可保留但标注"rev3 已删"） | 去重、改拼写、删旧负对照括注、给 REQ-GATE-04/06/VERIFY-06 的 TRACE 行补 TLA-06、历史对照加注 |
| MF-3 | B-04 "锁被外部误删仍靠 revision CAS 防丢更新"过度声明 | §4.3.3 line 1162、ADR-0008 fencing 段/Consequences | 二选一：① 删该句，只保留"人工误删/外部破坏不在保证内"；② 在 `commit` 写入前增加"重新校验锁 token + 重读 state.revision"的条件写（注意仍有 check→rename 窗口，需承认非原子）；不得宣称当前已有 fencing |
| MF-4 | B-05 agent 写的 `final-map.excerpt` 可极短，确定性校验过弱 | §9.7.2/§6.4.1（`excerpt` 仅"非空子串"） | 加 `excerpt` 归一化最小长度（建议 ≥12 或 ≥16 字符）与 `section` 必须是侧车/追踪中存在的标题；非抽样 key claim 的语义/位置准确性仍由验证者抽样负责，报告如实标 model-attested；或把验证者抽样下限提高到 max(5, 25%) |
| MF-5 | Q-01 声明"已归档于 `presets/open-book.yaml`"，但仓库当前无 `presets/` 目录；且 prompt 原文含用户本机绝对路径 `D:\网络空间安全…`（将随 `presets/` 进入 npm 包，违反 CONTRIBUTING"不提交本机绝对路径"） | §8.4 lines 2318–2332；`presets/` 不存在；prompt 哈希 `2119bad7…b69f` 已对规格内文验证一致 | ① 文案改为"原文已在规格 §8.4 逐字归档并校验哈希；`presets/open-book.yaml` 在 PR-02 落盘"，Q-01 的发布关闭以 PR-02 文件+哈希为准；② 决定并记录： shipped preset 的 `prompt` 是否保留该示例绝对路径；建议在 preset 中保留逐字 `prompt` 的同时用 `promptParameterized`/说明明确该路径是示例（或改用相对于 `directories.work` 的占位符），并在 README 说明；不要静默把 `D:\…` 当默认目录。哈希口径与修改版同步记录 |
| MF-6 | B-08 运行依赖：所有 `--yes` 现在依赖 agent 调 `materials_start`；若模型不调用，命令成功但无 run | §5.4/§5.5 语义本身可接受（handler 返回"已唤醒"而非"已创建"） | 在命令结果文本中明确"已提交启动请求；若运行未出现，请重发同命令或 `/materials status`"；TEST-CMD-06 增加"followup 成功但 agent 未调 start"的恢复性场景；README 说明 |
| MF-7 | 其他 Q/N 小项 | A8 漏列（见 RB-1）；§3.2.2 "预设提供 sources 默认 vs 接地 NL sources 不同 → 冲突"与 §5.6.3 第 2 行示例只列 preset 未列 sources 冲突（建议示例补全）；§3.6 `ownershipHistory` 注释仍列 `start` / `resume`（可保留）；`Q-13` 编号与旧 Q-01…Q-12 并存；§11.7 旧基线对照仍含 rev2 时 `final-locations`/TLA-08 文字（历史对照，加"rev3 已变更"注即可） | 随 RB-1/MF-2 一并修；示例补"若预设 sources 默认与 NL grounded 不同 → 同时冲突" |

---

## 5. Q 决定与实现前置条件

- **Q-01**：原文已由 lead 提供并逐字在规格 §8.4；本次复核 SHA-256（UTF-8、LF、trim+末尾 LF）与 `2119bad7…b69f` 一致；`presets/open-book.yaml` 尚未落盘（`presets/` 不存在），由 PR-02 负责并复核哈希；注意 MF-5 的本机路径与"逐字保留"取舍。**接受为规格关闭，PR-02 为落地门。**
- **Q-02**：open-book 默认 `html`，docx/pdf 需 `office:'present'` 否则启动阻断；与 B-10/C-08 一致；`research-report` 等 docx/pdf 同规则。**接受。**
- **Q-03/Q-04/Q-05/Q-06/Q-07/Q-08/Q-09/Q-10/Q-11/Q-12**：与审查建议一致（A3 发布阻断、A8 需补入探针清单、Q-05 小样本非统计证明、Q-06 正式运行、Q-07 真实 OCR/Office 零跳过、Q-08 redraw 关、Q-09 发布 PR 修正、Q-10 新 req-id、Q-11 白名单不含 docs 整目录/ADR/specs/reviews/harness/formal/tests/scripts、Q-12 长期只读）。**均接受。**
- **Q-13**：现有清单漏 A8，且把 A1/A2/A3/A4/A5/A6/A9/A10 都列为"不阻塞规格批准"；其中 **A8 是 B-01 的承重项**，请将 A8 与 A3 并列为"发布阻断探针"（A8 不成立→纯 NL 不自动启动；需用户书面接受或 Requirement change），其余按 PR 退出条件处理。

**可进入实现的前置条件（按顺序）**：

1. **规格文本修复（本轮后即可，不必等用户）**：RB-1（L2 from A + 否定/多值对抗 + A8 入 Q-13/G9）、RB-2（§5.9.2/T8/T9/T10 对齐单一 publishCommit + 失败 approve-only 分支）、RB-3（§3.8:1008 与 cancel 残留）、RB-4（§7.7 第 8 条 OCR 文案）、MF-1/MF-2/MF-3/MF-4/MF-5/MF-6 的文本项；ADR-0006 同步 RB-1，ADR-0008 同步 MF-3。
2. **lead/审查员**：对上述 diff 做一次针对性核对（不重开全量 rev4）；确认 Q-13 把 A8 列为发布阻断；PR-00 合并（TRACE 回填的 TLA-06 小修一并）。
3. **实现门（不是规格批准门）**：
   - PR-01/PR-03 必须按 B-02/B-03/B-04 修正后的协议实现，TEST-STORE-13/14 + 故障注入 + TLA 正/负对照；
   - PR-06 进入前完成 **A1/A2/A4/A8** 真实 Desktop 探针；A2 已源码确认，补 E2E；A8 失败时不得让纯 NL 进入 `started`；
   - PR-07 前完成 **A3**；PR-09 前完成 **A9**；PR-14 前安装 `chi_sim`/`chi_tra` 并跑真实中文 OCR + Office + pdftotext E2E；`npm run formal` 2 正 + 3 负实跑；
   - 发布前 `release-gate` 必须解析 `formal/out/summary.json`、`--deep` evidence verify、REAL_TOOLS 零跳过；任何一项未过不发布。
4. **A8 若最终不可得**：以 Requirement change 记录"纯 NL 高置信不自动启动，仅命令路径直启"的降级，或取得用户接受；不得以"探针项"身份被发布流程忽略。

**下一轮我可以直接做的**：核对 rev4/修订 diff（RB-1…RB-4 + MF-1…MF-5）后给出最终"通过/仍条件"一句话结论；之后按 PR 逐个复核，优先 PR-01/03/06/07 的关键测试与 ADR 一致性。

---

## 附：本轮核对证据

- rev3 体量：468,512 bytes / 2,978 行；ADR-0005…0010 均 `Proposed`（0006 7,976 bytes、0008 11,203 bytes）；TRACEABILITY 45,055 bytes。
- 脚本核对：规格 REQ 唯一 99；TRACE 独立 REQ 行 99、无缺/无重/无多余、99 行均 `specified`；TRACE 中引用的 TEST id 在规格 §10.2 均存在（0 个虚构）；`§x.y` 交叉引用无悬空（N-01 已修）；规格中 `TLA-08/09` 无引用（TRACE 仅头部说明"已不存在"）；`TLA-06` 未在任何 REQ 行中出现（MF-2）。
- open-book prompt：规格 §8.4 lines 2321–2331 全文（LF、trim、末尾 LF）SHA-256 = `2119bad7b5a61cf79164bc767df3cf96cb0fc70fbadc2a9196f01f647cb3b69f`，与声明一致；`presets/` 当前不存在（`Test-Path presets` = False），Q-01 文件落地在 PR-02。
- 残留字符串扫描：`@@ROW` ×1、`@@SECTION` ×2；`final-locations` 仅历史/已删说明；`guard-consistency` 仅"已删除"说明；`cancel`/`cancel.js`/`bin … cancel` 仍残留（RB-3）；`in_progress` 仅"已删除"说明；§7.7 "按缺口披露流程演示" 仍存在（RB-4）。
- 本机 WSL：`Ubuntu-26.04`（默认）、`Ubuntu-22.04`、`kali-linux`；规格 §7.6.2 已改为默认发行版/`TLA_WSL_DISTRO`，不再硬编码 `Ubuntu`。
- 本轮只新增本文件；未修改任何其他文件。

<!-- END-OF-REVIEW -->
