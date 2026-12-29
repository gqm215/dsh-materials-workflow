# v0.2 规格独立审查报告（rev2）

- **审查人**：reviewer（本项目长期独立审查员）
- **日期**：2026-12-30
- **审查对象**：`docs/specs/v0.2.md`（rev2，review candidate，428,888 bytes / 2,873 行）、`docs/research/dsh-host-notes.md`（785 行）
- **对照基线**：[docs/reviews/2026-12-30-baseline-review.md](2026-12-30-baseline-review.md) 的 R-01…R-15、G、V、W 与三份审查清单；`docs/REQUIREMENTS-v0.2.md`、`docs/ENGINEERING-PROCESS.md`、ADR-0001…0004
- **写入范围**：仅本文件。未修改规格、实现、需求、ADR、治理文件；未 commit/push
- **审查方式**：全文结构与关键章节精读（§1–§12、附录 A/B）、对 DSH 事实逐条对照 `dsh-host-notes.md` 与已安装 0.4.0-rc.1 包、对规格做 REQ/TEST/TLA 计数与交叉引用抽查；本机复测 WSL 发行版列表、工具链与仓库状态
- **并发变更说明**：审查期间（约 01:22）其他代理已写入 `docs/adr/0005…0010`（状态 Proposed）并更新 `docs/adr/README.md`、`docs/TRACEABILITY.md` 仍为 TBD；本报告已抽查 ADR-0005/0006/0008，凡 ADR 与规格同源的问题（B-01/B-04）须一并修改；ADR 全文未逐一审查
- **未验证**：未在 DSH 实机安装/运行（当前实现仍是 v0.1.0）；未运行 TLC（`formal/` 尚不存在）；`A1…A10` 中除调研笔记已核实项外未复测

**结论**：rev2 是一次实质性回应，不是文字补丁。**设计层大部分 S0/S1 已真正关闭**（确认门/审批顺序、目录与身份、账本/RTM/证明包、Harness 口径、守卫口径、内置保留名、独立验证任务化、TLA 性质清单）。但规格**尚不能按现状批准为 0.2.0 实现基线**：有 **9 项阻断性设计/一致性问题（B-01…B-09）**，另有 **2 项发布门禁可信度问题（B-10/B-11）**；同时规格已达到 **99 个 REQ、112 个 TEST、9 个 TLA 不变量、9 个工具、3 流程/7 预设/7 rubric、14 个 PR、约 45 个源码模块**，按现有范围与"一次成型"要求，**实现风险过高，必须在 PR-01 前删减/分期**（见 §4）。建议结论：**有条件通过（Conditional）——修完 B-01…B-09、确认 Q-01/Q-02/Q-05/Q-07 的默认决定、并按 §4 冻结裁剪清单后，再批准规格进入实现**。

---

## 1. 计数与总体判断

| 项 | 数量/事实 |
|---|---|
| 规格体量 | 428,888 bytes、2,873 行 |
| REQ 条目 | 99 个（`REQ-PROD/STORE/CMD/NL/DEF/WF/FMT/LEDGER/BOARD/VERIFY/CLEAN/GATE/PROOF/HARN/REL/MIG-*`） |
| TEST 条目 | 112 个（STORE 12、CMD 10、NL 10、DEF 8、WF 8、FMT 10、CLEAN 6、LEDGER 11、BOARD 6、VERIFY 10、GATE 7、PROOF 5、HARN 4、MIG 5） |
| 形式化 | TLA-01…TLA-09；3 个规约模块（StageMachine、ConcurrentCommit、TaskBoard）；7 个负对照配置 |
| 工具/入口 | 9 个工具；`/materials` + 9 个内置命令 + 工作区动态 agent-scoped 命令 |
| 流程/预设/rubric | 3 workflow、7 preset、7 rubric、22 类内置检查（§6.4.1 表） |
| 实施切片 | PR-00…PR-14（14 个 PR） |
| 本机 WSL 实测（本轮） | 发行版为 `Ubuntu-26.04`（默认，Stopped）、`Ubuntu-22.04`、`kali-linux`；**没有名为 `Ubuntu` 的发行版** |

**评分（对照基线）**：R-01、R-04、R-05、R-07、R-08、R-13、R-14 在设计层已关闭；R-02、R-06、R-10、R-12 未关闭（阻断）；R-03、R-09 部分关闭（角色漏洞）；R-11 条件关闭（Q-07）；R-15 部分（TRACEABILITY/ADR/打包口径）。G-01…G-08 的设计差距已覆盖，G-09 打包口径仍有矛盾；V-01 仍未执行；V-02…V-06 的机制基本到位，但测试矩阵缺若干关键反例（§3）。详细逐项状态见 §2。

---

## 2. 阻断项（Blocking，必须修改后才能批准规格）

### B-01｜NL 高置信规则并没有真正接地，仍主要依赖模型自报（阻断 R-02/R-03）

- **规格落点**：§3.2.2（`provenance` 仅要求 `evidence.quote` 是用户文本子串）、§5.6.1–5.6.2（`userUtterance`、`answers[].quote` 均由模型传入；`conflicts` 是模型可选提供；规则只检查"quote 是权威 utterance 子串"）、§5.6.3 第 2 行（用户说"用 slides 里的课件"，模型给 `sources:["slides"]`，quote 命中即"可启动"）、§2.1 A8（Host 未必能读取最后一条 user 消息，v0.2 不依赖）。**ADR-0006** 已同步写入同一规则（"NL 证据 quote 须是权威话语子串…纯 NL 以用户话语为同意"），需一并修。
- **问题**：
  1. 规则只验证"quote 出现在 utterance 中"，**不验证字段值由 quote 蕴含**。模型对任意关键字段（`mode`、`operations`、`format`、`sources`、`structure`、`acceptance`）填任意值，只要附一个真实子串 quote 即可通过"高置信"；这与基线 §3.2"所有关键字段在用户话语中明确出现"和"高置信度用规则判定，不用模型自报数值"不符。TEST-NL-03 只测"quote 不存在/不在 utterance"，测不到"quote 存在但值错"。
  2. **纯 NL 路径没有权威用户文本**：`userUtterance` 与 `answers[].quote` 都是模型填的；模型可以同时编造话语、quote、字段和"用户回答"，引擎无从校验。`source:'nl'` 的"用户以自然语言提出即视为同意创建"因此建立在模型自证上；命令路径有 `.intake/<commandRequestId>.json` 的 `nlPrompt` 权威文本，是唯一真正接地的路径，但值蕴含仍未验证。
  3. `conflicts`/歧义由模型"可提供"；模型不报，引擎不查（§5.6.2 第 5 步）。"歧义指代"落入模型自觉，与"规则判定"矛盾。
- **必须修改**：
  - 对可枚举/可机检字段（`mode`、`operations`、`format`、`sources`、`deliverable.structure`/`toc`：若来自 flag/预设/直接引用则不需 NL）定义**确定性取值规则**：值必须由 quote 经白名单同义词/字面 token/路径 token 推出（例如 `mode` 同义词表、format 关键词表、sources 必须是 quote 中出现的目录名/路径或明确指向的预设默认），不能由模型自由给出；`structure`/`acceptance` 若无法由 quote 推出，则视为模型候选，必须由 `user_answer` 或 flag/预设提供，否则追问（不得直接"高置信"启动）。
  - 提供/接入**权威用户文本**：命令路径用 request 文件；纯 NL 路径要么通过 Host 读取真实最后一条 user 消息（A8 提升为必需或明确降级），要么明确"纯 NL 的高置信启动基于模型自述，只允许进入需求确认门、不得视为已满足 NL 高置信规则"，并在 Harness 里单独报告。
  - `user_answer` 不得以模型提供的 `answers[].quote` 自证：要么由用户经 `ask_user_question` 的宿主持久化记录交叉校验，要么降级为模型声明（不计入高置信，不满足关键字段）。
  - 增加对抗性测试：错误枚举 + 无关 quote；正确 quote + 错值；模型伪造 `answers`；模型不提供 `conflicts` 的歧义话语；必须 `needs_input`/不启动，而不是 `started`。
  - **影响**：`criticalFieldAccuracy`、`askWhenNeededRecall`、`invalidStarts` 的语义都取决于此；不做，Harness 的"金标/规则/候选分离"仍挡不住规则层的弱通过。

### B-02｜账本/任务板是否推进控制面 revision，规格自相矛盾（阻断 R-06）

- **证据**：
  - §3.6（line 835）："`revision` 只在成功的控制面提交时 +1：start、submit、approve…；**任务板/覆盖账本/验证者提交/证据重建不推进 `revision`**…`expectedRevision` 只针对控制面"。
  - §4.3.4（line 1148）：控制面写调用必须带 `expectedRevision`；`resources` 只由控制面写；§6.1.4 I11（line 1733）："任务板/账本不推进控制面 revision"。
  - §3.7.1（line 888）："每次 `ledgerAction mark`…`revision` +1（**state.revision 与 coverage.revision 一起提交？为简化：coverage 有自身 revision，每次 ledger 操作也推进 run `revision` 并在同一锁内写 state + coverage**；崩溃恢复以 state.revision 为提交点）"。
  - §6.2.2（line 1768）claim 只 `board.revision+1`、写 board；§6.5（line 1895）"证据不因单次 mark 重建"。
- **后果**：若按 §3.7.1，子代理高频 ledger/task 操作会推进 `state.revision`，持有旧 `expectedRevision` 的 owner 提交/审批全部 `STALE_STATE`，并且与 I7/I11、§4.3.4 的"不推进"冲突；若按 §3.6，§3.7.1 的 parenthetical 就是错误规范。两种实现会各自通过不同测试，TLA-04/05/07 对应的模型也不一致。
- **必须修改**：删除"一起提交？为简化…"这段未决文字，**唯一规定**：控制面 `state.revision` 仅由 §3.6 列出的动作推进；ledger/board 只推进 `dataRevisions.{coverage,board}`，且所有 ledger/board 写与 `expectedRevision` 无关；`state.revision` 中只记录最近观察到的 `dataRevisions.evidence`。同步修正 §3.7.1、§6.5、§6.2.2、I7/I11、TEST-STORE-10/12 与 TLA-04/05。若确实要让 mark 推进 revision，则必须反向重写 §3.6/§4.3.4/§6.5 并接受 owner 提交 CAS 风暴——不建议。

### B-03｜发布事务的 journal、证据封存与 revision 对不上，崩溃恢复可把已正确发布的目录判为失败（阻断 R-06/R-10）

- **证据**：§4.4.2（lines 1223–1234）`publishAttempt` 先写 `journal {kind:'publish', targetRevision: state.revision+1, dest, files}` → `rename(tmp,dest)` → cleanup → `evidence build + seal` → `state...completed` → **`commit(state, events=...)`**。而 §4.4（lines 1165–1174）的 `commit` 本身会再次 `writeFileAtomic(.workflow/journal.json, journal)` 并 `state.revision = state.revision+1`，再 `rebuildEvidenceIfNeeded(newState)`。
- **问题**：
  1. **两次 journal 覆盖**：`commit` 第二次写 journal 时会覆盖/替换第一次的 publish journal（payload 不同：`files/dest` vs `newState/events`）。若在第二次 journal 写后、state 写前崩溃：恢复逻辑（§4.4 第 1 步）看到 `state.revision < journal.targetRevision` → **roll-back，删 journal**；之后"无 journal 但 dest 存在且 state 未 completed"（§4.4.2 第 4 条）→ **把已验证哈希一致的 dest 移入 `publish-failed/`**。这是一个"已批准、已 rename、哈希正确"的发布被恢复逻辑判为失败/隔离的错误路径。
  2. **封存证据的 `generatedFromRevision`**：`evidence build + seal` 在 `commit(state)` 递增 revision **之前**执行；若 manifest 记录 `generatedFromRevision = state.revision`（旧值），随后 state 变为 `rev+1`，`evidence verify`（§7.5.4 第 1 条）会因 `generatedFromRevision` 与 state 不一致而失败；若 `commit` 再重建证据，则 `sealedAt/status:'complete'` 的封存语义被二次写入，未定义。
  3. **TLA-05 声称覆盖 publish**，但上述顺序尚未被任何测试/TLA 配置覆盖；TEST-PROOF-05 只测"rename 后崩溃 → 校验哈希后 roll-forward"，测不到"第二次 journal 后、state 前"的窗口。
- **必须修改**：
  - 统一为**一个**发布事务：要么 `publishAttempt` 自己完成 state 写入/inc（不走通用 `commit` 的二次 journal），要么把 `commit` 扩展为接受"先写证据后写 state"的 publish 变体；任何时刻 `.workflow/journal.json` 只有一份、payload 自包含 `dest/files/state`。
  - 明确顺序并写进 TLA-05：`清点候选 → 写 journal → rename → 清理/哈希 → 计算并封存证据（基于最终 revision）→ 写 state（completed, rev+1）→ events → 删 journal`；or `写 state → 证据 → 封存` 的可恢复版本；无论哪种，`evidence verify` 时 `generatedFromRevision == final state.revision`。
  - 恢复规则覆盖所有崩溃点：特别加"第二次 journal 后/state 前"、`dest` 已存在且哈希正确但 state 未 completed 时**先回滚证据再 roll-forward**，不得直接移 `publish-failed/`；如果 `dest` 哈希不符才隔离。
  - 新增 TEST-PROOF-05 变体（故障注入点包含 `after-publish-journal2`、`before-publish-state`），以及 `TLA-05` 的发布动作建模。

### B-04｜跨进程锁协议在三个窗口不能保证互斥（阻断 R-06；直接推翻"同阶段并发恰一成功"）

- **证据**：§4.3.3（lines 1119–1140）：
  - `isStale`（1134–1137）："同机 PID 不存在 → true；否则 `last = max(heartbeatAt, mtime(lock), mtime(hb))`；`now-last > holder.ttlMs` → true"。**即同机活进程心跳超过 TTL 也会被当作 stale**。若持锁者事件循环被同步大 JSON/GC/长检查阻塞 >30s，心跳不更新，另一个进程 `rename(lock, stale)` 破锁并进入临界区；原持锁者恢复后继续写自己的 `newState`（它已在锁内读过旧 revision），出现**双写/丢更新**。这也直接违背 `docs/research/dsh-host-notes.md` §7.2 的建议（"时间戳/心跳不能替代 PID 探活：只看锁文件年龄会误删被暂停/长任务 hold 的活锁"）。
  - `acquire`（1122–1123）：`open(lock,'wx')` 成功后才 `write {token,…}`。并发读者在 **open 与 write 之间**读到空/半写文件；1127 规定"解析失败视为损坏锁：保留 `.corrupt.<ts>` 后按过期处理"，会把一个刚创建、尚未写完记录的**活锁**改名并破掉，第二个写者随即成功，双方都认为持锁。
  - `release`（1140）：读 lock 校验 token 后 `unlink(lockFile)`；在"校验 token"与"unlink"之间锁可被破、被新持有者重建，旧持有者会**删掉新持有者的锁**；且它没有对 `state` 写做 fencing 校验。
  - **ADR-0008** 也写"同机死 PID 或心跳/TTL 过期判陈旧，先原子改名再破锁"，与本条同源；修规格时必须同步修 ADR-0008，否则实现会按 ADR 的旧协议走。
- **后果**：TLA-04/05、TEST-STORE-01/02 只能证明/测试"无竞争或进程已死"的情况；"活锁被 TTL 破""半写锁被破""release 误删新锁"都会导致互斥失效，且这些场景没有被列为测试/TLA 负对照。TEST-STORE-02 只测"A 被杀后 TTL 后 B 破锁成功；同机 PID 不存在立即破锁"，**没有测"活进程心跳停滞不得破锁"**。
- **必须修改**（协议级）：
  1. 同机且 PID 存活 → **不得按 TTL 破锁**（只能等待 `LOCK_TIMEOUT` + 可操作诊断；由人工确认后删锁）；TTL 只用于跨主机/无法探活的情形，而 v0.2 已声明不支持跨主机/网络盘，可直接取消"活 PID 的 TTL 破锁"。
  2. 锁记录写入改为原子可见：在锁目录先写唯一临时文件再 `link/rename` 成 `<lock>`（`O_EXCL` 语义），或 `open('wx')` 后写一个固定的短记录并让读取端对"空/不完整"做**短暂重试/等待**而不是立即按损坏破锁；崩溃留下的半写锁要按 PID 死亡/年龄保守处理，不能与并发创建混淆。
  3. 释放与提交加 **fencing**：每次获取生成单调递增的 `fence`（或复用 `state.revision` 作为 CAS），提交前在锁内验证 `lock.token === myToken` 且 state 版本未变；`release` 用"重命名到带 token 的路径再删除"或"校验 token 后 unlink 前持锁"的方案，避免误删新锁。提交路径只有锁内重读 + 版本校验后才写。
  4. TLA-04 增加破坏者动作：`BreakLiveLock`、`AcquireBetweenOpenAndWrite`、`ReleaseAfterReacquire`；**负对照**至少加一个 `neg-ttl-breaks-live.cfg`，正模型必须证明这些动作不破坏互斥；TEST-STORE-02 增加"活持有者心跳停滞 > TTL 仍不被破锁，后者超时"及"半写锁不得被误破"。
  5. 若坚持"TTL 破活锁"以保可用性，则必须引入 fencing token + 提交时拒绝旧 token，且把 `lock` 从"互斥保证"降级为"性能优化"，在规格中明确；当前没有 fencing，不能保留该语义。

### B-05｜`final-map`/关键结论最终位置的方案仍是未定稿的草稿文本（阻断 R-12/R-04）

- **证据**：§9.7.2 line 2441 起出现"**那 `final-map` 如何定位关键结论？…方案：… 不可靠。让我采用：… 这可行。**"等自问自答与备选方案（"或由生产者/验证者提供？需要确定性"、"更简单统一规则"）。line 2443 还给出两套互相冲突的规则（"保持草稿段落文本"vs"由 agent 写 final-locations"；"取最长公共可定位前缀（≥16 字符或整段）"vs"前 40 个归一化字符"；"找不到则要求 agent 提供"vs"`key-claim-locations` 失败"）。line 2444 又写 `final-locations.json` 是可选、agent 写，`key-claim-locations` "引擎自动或 final-locations"。
- **后果**：clean/可追溯是规格核心；实现者无法从这段确定：① md/html 的关键结论如何映射；② LaTeX/Office 中 agent 是否必须保留文本指纹；③ `final-locations.json` 是必需还是可选、谁在什么阶段写、guard 是否允许写（§2.6 放行清单未列它）；④ 段落被改写时是失败还是允许补定位；⑤ 测试 TEST-LEDGER-07/`KEY_CLAIM_LOCATION_MISSING` 到底断言什么。也会造成"为了过 `key-claim-locations`，引擎/agent 各自发明映射"。
- **必须修改**：把 line 2441–2444 重写为**唯一确定性协议**（建议）：
  - 定义 `claim-final-map` 的输入：`30_draft/draft.md` 中 `[[mw:claim/C]]` 所在源段落 → 去除所有 `[[mw:…]]` 后的归一化文本指纹；渲染器（md/html/LaTeX）在渲染前记录该指纹、在候选 sidecar（`deliverable.txt` 或 `.tex` 去命令文本）中按**最长公共归一化子串/前 N 字符**查找；命中则写 `final:{section, paragraphIndex, paragraphSha256, excerpt}`；不命中视为 `KEY_CLAIM_LOCATION_MISSING`。
  - LaTeX/Office 的 agent 契约：**必须**在候选可见文本中保留每个关键结论所在段落的归一化指纹（至少 K 个字符，K 固定如 24），或**必须**在 render 阶段写 `final-locations.json`（列为必需产物或明确可选及回退规则）；两者只能选一种主路径，另一为显式可选补充，不得"或/不可靠/让我采用"。
  - `final-locations.json` 若保留：加入 §2.6 放行清单、§3.9 所有者表、§9.4 render 阶段时序和 clean/evidence 校验；其 `excerpt` 必须是 sidecar 归一化子串、claim 必须存在、每个关键结论恰好一条；缺失时失败。
  - 明确 clean 扫描对 `.tex` 注释的处理（现有 `%` 注释方案要么采用要么删除；不能同时说"`.tex` 不得出现任何 `[[mw:…]]`"又说"注释里放 `% [[mw:claim/C001]]`"）。
  - 测试：md/html/LaTeX/Office 各至少一个"段落在渲染后被改写/标点变化/换行变化"的正反例；`key-claim-locations` 的失败路径必须可复现。

### B-06｜`render.json` 的写入者与候选文件的守卫规则自相矛盾（阻断实现与 clean/证据链）

- **证据**：
  - §2.6 line 471："docx/pptx（及走 Office 的 pdf）由 agent 在 render 阶段…**写入候选目录并写 `render.json`**；引擎随后提取侧车并校验 `render.json` 的哈希与候选哈希一致。"
  - §3.9 line 1028：`50_final/render.json` 为"**引擎生成**"；agent 仅可写 `50_final/render-notes.json` 与 `50_final/final-locations.json`。
  - §6.4.1 line 1846：`render-record-valid` 校验 `file:50_final/render.json`，字段含 `adapter`、`tool`、`command`、`exitCode`，由引擎生成；§9.4.1 line 2394：`render-notes.json` 由 agent 写，**引擎生成 `render.json`**。
  - §2.6 保护路径 line 466 把 `50_final/render.json` 列为受保护；line 470 放行又写"`50_final/candidate/**` 中由生产者产出的文件"——candidate/** 同时在"保护"和"放行"清单里。
  - §3.3.1 line 602 说阶段 checks "隐式追加 `manifest-integrity` 与 `guard-consistency`"，但 §6.4.1 内置检查目录**没有 `guard-consistency`**，§6.4.2 也没有求值规则；这是一个未定义检查名。
- **必须修改**：统一为**引擎写 `render.json`；Office 场景 agent 只写候选与 `render-notes.json`；LaTeX agent 写 `build/textbook.tex`**；`render-notes` 的 schema/字段/校验点明确（adapter、tool、exitCode、buildLog、templateUsed），引擎把它合并进 `render.json`。守卫改为**按阶段/格式的精确规则**（例如：`render` 阶段且 adapter 为 `office-*` 时允许写 `50_final/candidate/<file>` 与 `render-notes.json`；其他阶段/其他路径拒绝；`render.json` 永远拒绝 agent 写）。删除或定义 `guard-consistency`（若要做"阶段与守卫一致"的自检，须加入 §6.4.1、给出 scope/失败条件与 TEST）。补测：agent 写 `render.json` 被拒；`render-notes` 缺失/哈希不符失败；`candidate` 在 `render` 阶段之外被拒。

### B-07｜验证者/生产者角色闭合仍有洞：`materials_task create/claim` 可能让验证者改板或被误记为非生产者（阻断 R-03/R-09/I10）

- **证据**：
  - §3.6 line 842：`producerSessionIds` = owner + "凡以 `role:'producer'` 认领/完成任务或以 `materials_ledger` 修改账本的会话"；只在 **claim/complete** 时加入（§6.2.2 line 1767："记录 actor 到 producers（若 role=='producer' 或 owner）"）；**`materials_task create` 不加入 producers**。
  - §5.10 line 1630：`materials_task` 可被"owner 或 worker 子代理"调用；line 1631 `materials_ledger` 可被"owner 或 producer worker"；§6.2.1 line 1748：`materials_task create` 只禁止创建 verify 类型任务，未禁止 verifier 调用。
  - §6.7.1 line 1924：验证者身份校验 actor ≠ owner、actor ∉ producers、claim/session 绑定；§7.3 line 2067 说验证者"**不得**调用 `materials_submit/approve/revise/task create/ledger mark/gap-resolve`"，但工具表与角色校验没有对应拒绝规则；`materials_task create` 的"worker 子代理"如何排除 verifier 未定义。
  - 结果：① 一个尚未 claim VT 的"验证者"子代理可先 `materials_task create` 改 `board`/`scopeHash`（不加入 producers），再 claim VT；② 已 claim VT 的 verifier 仍可 `materials_task claim` 一个 producer 任务（非 owner 子代理被当作 worker），随后进入 producers，`producers ∩ verifiers` 被破坏或验证者身份失效；③ 生产任务 `create` 不记 producer，使 I10 的"producer 集合"与"谁改了 board"不一致，与 TLA-08 的 `VerifierNotProducer` 不对应。
- **必须修改**：
  - 任何**写任务板**的动作（`create`/`claim`/`complete`/`fail`/`release`/`reopen`）都把 actor 记入 `producerSessionIds`（除非是 owner 自己，owner 本就在内）；任何已处于 `verifierSessionIds` 的会话对 `materials_task` 的所有写动作、`materials_ledger`、`materials_revise`、`materials_submit/approve` 一律 `VERIFIER_IS_PRODUCER`/`NOT_A_PRODUCER`。
  - `materials_task create` 仅 owner 可在 plan 阶段/计划修订时调用（或引擎按计划自动生成 WBS）；worker 子代理只允许 claim/heartbeat/complete/fail/release（不能改 DAG/scope）。
  - `materials_verify claim` 时也登记/检查：actor ∉ producers；claim 即写入 `verifierSessionIds`（不必等 submit），并在 submit 时再次校验。
  - TEST-VERIFY-05/BOARD-05 加：verifier 调 `materials_task create/claim` 被拒；worker create 被拒（若采纳 owner-only）；verifier claim VT 后改 board 被拒；producer 集合在 create 后即更新；TLA-08 的 `VerifierNotProducer` 与工具动作对齐。

### B-08｜A2 的降级路径与 `--yes` 启动语义冲突；纯 flags 命令缺少启动幂等键（阻断 R-01/R-02）

- **证据**：
  - §2.1 A2（line 335）：`followup` 不可解析/不可用时，"**仅返回命令结果文本并提示用户发一条消息；功能降级但不得静默**"；`A2` 的完整 UserMessage 路径标注 `[DSH-CONFIRM]`，但 `docs/research/dsh-host-notes.md` §1.5（lines 126–140）已从源码确认：`agent.followup/steer` 只要求 `{id,role,content,source}` 四字段，手构完整对象可被 session 校验接受；`createUserMessage` 只是便利函数。
  - §5.4 line 1442/1444：带 `--yes` 的纯 flags 路径，handler 建 run 后 `followup` 唤醒 agent 调用 `materials_approve`；若 A2 降级为"只提示用户发一条消息"，则 `--yes` 只创建了 run，**没有"启动"**，与 §3.1"带 `--yes` 才创建运行并启动"、REQ-CMD-04/05 的"创建并唤醒"不一致。
  - §5.6.4 line 1534：启动幂等键"命令路径 = `commandRequestId`"；但 §5.4 的纯 flags + `--yes` 路径**不写 `.intake/<commandRequestId>.json`**（无 NL 不产生请求文件），handler 的 `commandId` 每次 UI 提交新生成（调研 §1.5 已核实 `mintCommandId`），不能作跨重试的稳定键；因此重复提交同一条 `/digest-card --yes ...` 会创建第二个 run（或依赖人工 `--set reqId` 冲突才不建），与"启动幂等"目标不符。
- **必须修改**：
  - 将 A2 的源码已核实结论写入规格（"手构完整四字段在 Node 层/ session 校验层成立"），把 `[DSH-CONFIRM]` 范围收窄为"Desktop E2E 验证"；**删除**"只返回文本让用户发消息"这一降级，或改为仅在 E2E 探针失败时阻断命令启动并明确报错（不得声称 `--yes` 已启动）。若必须保留降级，`--yes` 的验收语义要改为"创建 run 并提示继续"，需用户/基线确认。
  - 为纯 flags 命令的 `--yes` 定义稳定幂等键：由 handler 生成并写入 `.intake/<requestId>.json`（或 `.intake/idempotency`），键 = `sha256(ownerSessionId | command | canonical(flags) | nlPrompt?)` 或 `--request-id` 参数；重复提交返回原 run；TEST-CMD-06/10 覆盖。`commandRequestId` 的 `recordInput` 与保留策略一并说明。

### B-09｜TLA+ 仍无可执行证据，工具链脚本硬编码了不存在的 WSL 发行版（阻断 R-10/V-01；发布前必过）

- **证据**：
  - §7.6.2 line 2181–2182 自己承认："**当前尚无正式的 3 个规约/负对照运行**——发布前必须跑通并通过审查"。调研仅做了 4-state `Hello.tla` 冒烟（`dsh-host-notes.md` §5.3）；这不能证明 `StageMachine`/`ConcurrentCommit`/`TaskBoard` 或 7 个负对照可跑。
  - line 2182 落地方式写 `wsl -d Ubuntu -- java -cp /mnt/d/.../tla2tools.jar ...`；本轮 `wsl -l -q` 实测发行版只有 `Ubuntu-26.04`（默认）、`Ubuntu-22.04`、`kali-linux`，**不存在 `Ubuntu`**；同时该行一边说 jar 下载到 `formal/tools/`（Windows 路径），一边示例用 `/mnt/d/...` 的 WSL 路径，且调研明确 WSL `/tmp` 不持久、jar 应放 WSL `~/.cache` 或仓库持久目录；`-metadir` 也建议 WSL 本地盘。
  - 3 个模块 + 7 个负对照（每个需 `Bug` 常量/配置）+ 9 个不变量，工作量显著；B-03/B-04/B-07 的实现协议问题尚未反映进 TLA 模型（`TLA-05` 未覆盖发布二次 journal；`TLA-04` 未覆盖活锁被 TTL 破/半写锁；`TLA-08` 未覆盖 verifier 经 `materials_task` 改板）。
- **必须修改**：
  - `run-tlc.mjs` 不硬编码 `-d Ubuntu`；使用默认 WSL 发行版（不传 `-d`）或 `TLA_WSL_DISTRO` 环境变量，启动前解析 `wsl -l -q` 验证；jar 放 WSL 持久目录（`$HOME/.cache/tla2tools` 或 `formal/tools` 经 `wslpath` 转换后显式校验），`-metadir` 用 WSL 本地盘/持久目录；Windows 直跑走 `TLA_JAVA_HOME`/JDK11+（本机 PATH 是 JRE8，不能直跑）。
  - 先实现并运行**一个**正式模块的最小配置（建议 StageMachine），跑通正/负对照并把日志/结果纳入 PR 证据；再扩展 ConcurrentCommit/TaskBoard；不要以"已实测 TLC 可跑"代替正式规约已通过。
  - 在规格里明确"发布前 `npm run formal` 未通过即阻断"，并把 `formal/out/summary.json` 的判定（正过 + 负失败且违反预期不变量）作为 `release-gate` 的强制输入；不得只检查退出码。
  - 按 §4 的裁剪建议缩减 TLA 范围；若要保留 3 模块/7 负对照，需在 PR-03 前给出各配置的预期反例不变量与运行时间上限。

### B-10｜发布门禁可信度：Q-07 允许"用缺口流程验收"替代真实中文 OCR，Q-02 默认 `docx` 依赖未验证的 Office（阻断发布，不阻断规格设计）

- **证据**：§9.6 Q-07（line 2762）："发布前安装 `chi_sim` 并记录；Office 可用性实测；`pdftotext` 缺失按警告/回退；**扫描件中文 E2E 必须真实跑过或用缺口流程验收**"；本机现状（line 2423）：Tesseract 仅 `eng/osd`、Office kit 未实测、`pdftotext` 未确认；§8.4/§8.6（lines 2278、2309）open-book **默认 `format:docx`**，Q-02 默认 `docx`；§11.6 G6 写"REAL_TOOLS 未跳过"（line 2778），但 §10.1 又允许缺 `chi_sim` 时"真实 OCR 按缺口流程执行"（line 2490）。
- **问题**：
  - 中文扫描件/图片 OCR 是基线正式输入；若发布时只演示"缺口流程"而不真实 OCR，中文 OCR 能力从未被真实端到端验收。
  - open-book 默认 `docx` 走 `office-docx`；Office 未验证时默认路径会在 render 失败（`RENDER_ADAPTER_UNAVAILABLE`），与"开卷资料是基线核心交付"冲突；如果 Q-07 未安装/未实测，发布默认体验不可用。
- **必须修改**：
  - 发布门禁 G6/G9 明确：**至少一个真实中文扫描件 OCR E2E**（安装 `chi_sim`/`chi_tra` 后；或用户书面接受"中文 OCR 不在 0.2.0 承诺范围"的 Requirement change）；"缺口流程"只能作为**额外的负向演示**，不能替代真实能力验收。
  - Q-02：在 Office 实测可用前，open-book 默认改为 `html` 或 `md`（确定性、离线可查）；或在预览/启动时预检 `office` 不可用即阻断默认 `docx` 并提示 `--format html/md`；发布前至少一个真实 Office E2E（docx/pdf）未跳过。两种都需写进 Q-02 的最终决定与 TEST-WF-05。

### B-11｜规格整体范围已超出"一次成型"的可实现/可验证边界，必须按 §4 冻结裁剪清单（阻断排期/可交付性）

- 规格把大量**超出基线**的自加机制堆进 v0.2：9 个工具、99 REQ、112 TEST、9 TLA 不变量/3 模块/7 负对照、22 类检查、7 rubric 文件、14 个 PR、`materials_resume` 所有权可反复接管、`materials_revise`+多源 `reconfirm` 触发、`materials_task` 10 个动作+DAG/租约/重开、发布失败隔离/roll-forward/roll-back、双报告生成、证据全量重算等。单个 PR-03 就同时承担状态机、CAS/journal、确认/审批/重开/重确认、发布、TLA 起步；PR-07/09/11/13 也各自是大型子系统。
- 这不是"再努力一点"的问题：按 112 个测试先红后绿、3 模块 TLA 正负对照、真实 LaTeX/Office/OCR E2E、NL 语料+质量人工评审、迁移夹具、双平台 CI 全部走完，**在当前单人维护 + 代理协作模式下，v0.2 一次成型极可能以删测试/降验证质量换取发布**。必须在 PR-01 前由 lead/用户决定：保留基线必需项、削减/分阶段自加项（见 §4 的 C-01…C-10），并把"v0.2 后 0.3 前"作为明确的后续候选。**不允许**在实现中悄悄删基线项；裁剪只能是：① 删除基线未要求的自加复杂度；② 对基线项提出 Requirement change。

---

## 3. 非阻断但必须修改/澄清项（Non-blocking must-fix）

| ID | 问题 | 位置/证据 | 修改建议 |
|---|---|---|---|
| N-01 | 大量内部交叉引用指向不存在的小节 | REQ-LEDGER-01/02/03 指 `§6.5.1/6.5.2/6.5.3`（实际 §6.5 无子节）；REQ-BOARD-03 指 `§6.2.3/6.2.4`、REQ-BOARD-04 指 `§6.2.5`、REQ-BOARD-05 指 `§6.2.6`（实际 §6.2 为 6.2.1–6.2.4）；REQ-VERIFY-04 指 `§7.3.3`；REQ-PROOF-01 指 `§4.4.5`；REQ-HARN-05 指 `§11.5`（发布门槛在 §11.6）；REQ-REL-04 指 `§12.2`（交付物在 §12.1）；REQ-WF-04 指 `§3.7.4`；REQ-BOARD-02 的验证写 `TLA-06`（应为 TLA-08）；REQ-DEF-03 的 "§3.3.3" 实为 §3.3.3 单元声明之外的算子条目（§8.1） | 统一按实际标题重编；验收前用脚本检查所有 `§x.y.z` 引用与实际标题集合、`REQ→§/TEST/TLA` 引用存在性 |
| N-02 | 打包口径自相矛盾 | Q-11（line 2766）与 §12.1（line 2822）：`docs/reviews`、`docs/specs`、`harness`、`formal` 不随 npm；REQ-REL-04（line 277）却写 `files` 含 `docs/`；§2.2（line 404）`files` 白名单又含 `docs` 整目录（与"docs 不做整目录"冲突） | 统一为：`files` 列 `README.md`、`CHANGELOG.md`、`LICENSE`、`docs/DETAIL*.md`、`docs/MIGRATION-0.1-to-0.2.md`、`docs/adr/*.md`（是否含 ADR 决定）；显式排除 `docs/specs`、`docs/reviews`、`docs/research`、`harness`、`formal`、`tests`、`scripts`（或明确 `scripts` 是否运行时需要）；`npm pack --dry-run` 断言 |
| N-03 | 渲染阶段 Phase A 的事务顺序与 §4.4.1 通用 `submitStage` 不一致 | §4.4.1（lines 1195–1197）先 hash 声明产物；§8.2/§8.3 的 `{{candidate}}` 在 `builtin-*`/`latex-pdf` 情况下由引擎在 render Phase A **才生成**；§9.4.1（line 2392）说 md/html 在 "Phase A 前" 渲染 | 写死 render 阶段顺序：`Phase 0：引擎渲染/编译（builtin + latex-pdf，生成 candidate/侧车/render.json/final-map）→ Phase A：哈希候选与外部检查 → Phase B：锁内重算/提交`；`office-*` 无 Phase 0（候选已由 agent 写）；并在 `submitStage` 伪代码中体现；TEST-FMT-06/07/WF-04 覆盖"candidate 在哈希前尚不存在" |
| N-04 | `deliverable.file` 允许子目录，但清理检查禁止 `deliverables/<req-id>/` 出现子目录 | §3.2.1 line 513 只限制"相对 `deliverables/<req-id>/`、不得含 `..`"；§4.7 line 1274 "不得含…子目录"；§4.4.2 `files=[deliverable.file]` | 二选一：限制 `deliverable.file` 为**单段 basename**（推荐，清理与发布 rename 简单）；或允许嵌套并明确清理检查只看文件集合、允许交付物自带的父目录；补测试 |
| N-05 | `render-record-valid` 的 adapter 枚举与 §8.3/§9.4.1 不一致 | §6.4.1 line 1846 列 `builtin-md` / `builtin-html` / `builtin-latex` / `office-docx` / `office-pptx` / `office-pdf` / `latex-pdf`；§8.3 与 §9.4.1 用 `latex-pdf`；`builtin-latex` 仅此处出现 | 统一一个 adapter 枚举（建议 `builtin-md` / `builtin-html` / `builtin-latex-pdf` / `office-docx` / `office-pptx` / `office-pdf`，或保留 `latex-pdf` 并删 `builtin-latex`）；`render.json`/`render-notes`/tests 同步 |
| N-06 | `materials_verify` 的 `run?` 对非 owner 不可省略，但工具表写"任何会话可读" | §5.10 line 1620 "run 省略时取 owner 为当前会话的最近 active run"；line 1632 `materials_verify` 供非 owner 验证者使用；§6.7.1 `action next` 任何会话可读 | 明确：`materials_verify` 的 `run` 对 verifier 为**必填**（或按 `taskId` 反查唯一 run）；工具描述/错误码 `NO_ACTIVE_RUN` 不误导；`status/next` 无 run 时的行为写清 |
| N-07 | `final-locations.json` 未进 guard 放行/所有者/阶段产物定义 | §9.7.2 line 2444 agent 写；§2.6 放行清单（line 470）无；§3.9 line 1028 有列出（可选）；§3.3.1 render artifacts 不含 | 与 B-05 一并统一：若保留，加入放行清单、render 产物/所有者表、render 记录与测试；若不保留，删除所有提及 |
| N-08 | 测试清单缺少若干关键反例 | 缺：reconfirm 的"重大缺口新增/验收变 unmet/scopeHash 变化"正向触发测试（TEST-BOARD-01 只提 scopeHash；需独立 TEST-GATE-08 或纳入 05）；B-03 的 publish 二次 journal 窗口；B-04 的活锁 TTL/半写锁/release 竞态；B-07 的 verifier 调 task/ledger；`materials_resume` 旧 owner 夺回/接管后旧 owner 写入；`A1/A2/A3/A5/A9` 探针失败时的降级断言；`final-map` 改写/LaTeX 注释路径 | 为每项加 TEST id 并写入 §10.2；TLA 负对照补充或明确确定性测试覆盖 |
| N-09 | 质量评测样本量小、门槛的统计意义有限 | §10.4：8 用例、人工 ≥30%（≥3 例）、passRate ≥0.80（≥7/8）、mean ≥3.8、无维度 ≤2、分差 >0.5 仲裁；`Q-05` 提议 | 作为 v0.2 流程门可接受，但需在结果/报告中写明"小样本、非统计证明、人工抽样仅 3 例"；报告 Wilson/自助 CI 或至少列出逐例分数；后续扩样；阈值变更走 Requirement change（已有）。不要用单次 3.8 mean 宣称质量达标 |
| N-10 | `faithful-reconstruct` 算子列表/`induce` 表述矛盾 | §8.3 line 2244："可用算子：understand, organize, refine（`induce` 允许用于有据的跨页归纳，可选；默认不选）"——列表是否含 `induce` 不明确；§8.6 ppt2book 默认 ops 不含 `induce` | 写成"available `[understand,organize,induce,refine]`；默认 ops `[understand,organize,refine]`"或明确 `induce` 不允许，并校验 `--ops`；同步 `allowedModes`/tests |
| N-11 | `TRACEABILITY.md` 仍全部 `TBD/planned`；ADR-0005…0010 审查期间已以 **Proposed** 落盘（并发写入，尚未 Accepted），其中 ADR-0008 仍写"同机死 PID 或心跳/TTL 过期判陈旧"（与 B-04 同源），ADR-0006 沿用 B-01 的 quote 子串规则 | `docs/TRACEABILITY.md` 20 行、全 TBD；`docs/adr/README.md` 已列 0005–0010 为 Proposed；§11.2 PR-00 要求回填 | 规格批准（PR-00 合并）前回填 TRACEABILITY 至 `specified`（REQ→§/TEST/TLA/HARN）；ADR-0005…0010 在 PR-00 评审并接受前为 Proposed（§12.3/PR-00 允许）；**ADR-0006/0008 必须与 B-01/B-04 的修正同步改**，不能出现"规格修了、ADR 仍写旧协议"；追溯链须一致 |
| N-12 | `Q-05` 质量阈值与 `Q-02` 开卷默认格式、`Q-01` 原提示词、`Q-07` OCR 的确认时点偏晚 | Q-01/Q-02/Q-08 标 PR-11 前；Q-05 PR-13 前；Q-07 发布前；而 PR-11 已依赖预设/格式/原提示词 | 把 Q-01/Q-02/Q-05/Q-07 的确认提前到 **PR-01/PR-02 前**（至少冻结默认决定），否则预设 YAML、E2E、Harness 用例都会返工；Q-01/Q-02 不允许"默认代替用户确认"进入发布 |
| N-13 | 文档类型/金额/URL 等绝对断言在 `none` 策略下过宽 | §9.7.3 line 2451：`citationPolicy:'none'` 禁 `https?://`、`参考文献/参考来源` 标题、来源文件名列表；§9.7.1 把 `review-handbook`/`open-book`/`ppt2book` 设为 none | 基线只要求教材/复习/开卷"默认不带引用痕迹"；"延伸阅读 URL"在复习/开卷中可能是正常内容。建议：none 禁止**引用语法/参考文献节/内部来源标识**，对正文普通 URL 由 rubric/用户预设决定（或明确产品决定"none=零 URL"并写入基线 Q）；至少允许"延伸阅读"作为显式例外并记入证据；避免误伤教材/复习的正当内容 |
| N-14 | `evidence verify` 默认复跑全部 gate + 全部关键 claim，成本高 | §7.5.4 第 4 条；§7.4 `reproduce`；§10.2 TEST-PROOF-04 又把 `--deep` 作为检出入侵手段 | 明确默认 `evidence verify` = manifest/报告重生成/clean/哈希/结构；`--deep` 才重跑 claim/gate/validator，release-gate 用 `--deep`；避免每次证据校验跑几分钟/依赖外部工具；TEST 覆盖两种路径 |
| N-15 | `guard-consistency` 未定义 & `materials_task` `in_progress`/`cancelled` 等可选状态 | 见 B-06；§3.8 line 991 `in_progress` 可选、`cancelled` 无工具可达；§6.2.2 无 cancel action | 删除未用状态或定义转换；`guard-consistency` 定义或删；状态枚举/测试一致 |

---

## 4. 可实现性与范围：必须删减/分期/简化（B-11 的落地清单）

**判断**：规格不是"写得太多"本身有错——它把 v0.2 该定的合同定得很完整；问题是**基线只要求一次成型，没有要求把未来加固项（完整 TLA 任务板、可反复接管的 ownership、发布失败多路径隔离、全量证据复跑、7 份独立 rubric、动态工作区命令）全部塞进 0.2.0**。按当前 112 TEST + 9 TLA + 14 PR，若不允许裁，最可能的结果是"实现赶工、验证降级"，比明确分期更危险。以下 C-01…C-10 按"**建议默认执行**"排序；C-07/C-08 涉及基线解释，需用户/lead 明确批准（Requirement change），其余为删除自加复杂度或实现级简化。

| ID | 建议 | 理由/收益 | 影响/需批准 |
|---|---|---|---|
| C-01 | **TLA 范围收缩**：正式规约只保留 `StageMachine` + `ConcurrentCommit`（合并/删除 `TaskBoard` 独立模块）；TLA-08 的任务板认领/独立性改由确定性多进程测试覆盖；负对照 7→3（`neg-skip-gate`、`neg-no-cas`/`neg-no-lock`、`neg-accept-stale-approval` 或 `neg-publish-unapproved`）；TLA-09 并入 TLA-06/03 | 基线 §8.3 的范围是"阶段状态机不变量 + 并发/幂等/崩溃"；任务板形式化是规格自加；3 个 TLA 模块+7 个 Bug 变体是 PR-03/05/14 的最大不确定性。收缩后仍能证明核心不变量 + 负对照非空泛 | 不改变基线；TLA-08 的测试覆盖由 TEST-BOARD-02/05 + TEST-VERIFY-05 补足；`formal/` 少一个模块 |
| C-02 | **删除"计划确认后 board scopeHash 变化自动 reconfirm"**：计划确认后，`materials_task create/reopen` 仅 owner 可改，且任何新增/删除/改 `covers` 必须走 `materials_revise`（requirement 修订触发重确认），`materials_task` 只保留执行期认领/完成/失败/重开；`scopeHash` 仅作为计划 subject 的一部分，不再单独驱动 reconfirm 决策 | 当前 §5.9.3 的 scope/gap/acceptance 三类自动触发 + board DAG 变更 + TLA-07 组合复杂，测试难以穷尽；把"范围变化"统一收敛到 `materials_revise` 后，重确认触发只剩"关键字段修订 + 新增 major/blocking gap（不在 acceptKinds）"，可实现、可测、符合基线"范围/关键参数/重大缺口" | 不影响基线；需修 §5.9.3 表、§6.2.1、REQ-GATE-02、TEST-BOARD-01、TLA-07；`scopeHash` 仍保留用于计划 subject |
| C-03 | **`materials_task create` 仅 owner 在 plan 阶段调用**（或引擎按 plan 自动生成 WBS）；worker 子代理只 claim/heartbeat/complete/fail/release；`reopen`/范围变更 owner-only；任何任务板写动作都记入 producer；verifier 一律禁止 task/ledger 写 | 直接关闭 B-07 的角色洞，减少 1 个工具动作面（create 的任意子代理调用）；计划门 WBS 仍可由 owner 在 plan 阶段建 | 不改变基线（任务板/DAG/认领保留）；API 动作语义收紧，需在 §5.10/§6.2 明确 |
| C-04 | **`materials_resume` 简化为单次交接**：active run 可由任一"不在 producer/verifier 集合"的会话接管为新 owner；旧 owner 之后只读；去掉"旧 owner 可再 resume 夺回"和 `ownershipHistory` 的反复记录（保留一条接管记录即可）；completed/cancelled 仅返回只读简报 | 基线只要求跨会话断点续跑；反复夺回增加 CAS/角色/测试组合，无产品收益；减少 T14/BOARD-06/STORE 测试 | 不改变基线；小 API 语义变化 |
| C-05 | **CLI 只保留引擎级验证/复跑/迁移所需**：`materials verify`、`claim`、`evidence verify`、`migrate`、`runs list/status`、`definitions validate`；删去/推迟 `materials run cancel`、`materials run reopen`、`materials evidence build --force`；对应人类运维用文档说明（保留的 CLI 足够证据复跑） | 基线说纯 CLI 只作引擎级验证/测试/复跑；`run cancel/reopen` 是产品运维面，非基线；减少状态转换/TLA/测试/文档 | `run cancel/reopen` 不在 v0.2；若需人工终止/重开，先走 Requirement change/后续；T15/§6.1.2 删减 |
| C-06 | **Rubric 文件合并**：1 份基础维度/量表定义 + 每预设的 `overrides`（权重/阈值/额外维度说明），落成 3–4 个 YAML 而非 7 份独立文件；预设到 rubric 的映射保留 | 保留"按预设选择 rubric"的基线语义，减少 7 份内容重复/校准/审阅；质量评测仍覆盖 7 预设 | 不改变基线；实现/PR 文件数减少 |
| C-07 | **工作区动态 agent-scoped 自定义命令改为"尽力而为/默认经 `/materials <id>`"**：内置命令全局静态；工作区自定义命令若 A1 探针通过则 agent-scoped 注册，否则 `/materials <id>` 保证可用并诊断；发布前不把动态注册作为核心验收阻塞 | A1 是 `[DSH-CONFIRM]` 未实测，且 agent.ctx 注册/清理/刷新/跨会话/preload 的组合是命令模块最大不确定性；`/materials` 兜底已能覆盖工作区定义 | **需用户/lead 确认**：基线 §3.1/§4 对"工作区自定义定义也能声明命令名"的解释；若用户要求 v0.2 必须动态自定义命令，则保留 A1 为发布阻断并加 PR 时间 |
| C-08 | **open-book 默认格式改为 `html`（或 `md`）**，`docx` 作为 Office 已验证时的可选；或保留 docx 但在预览/启动时预检 Office 不可用即阻断并提示 `--format html/md` | 当前 Office 未验证，默认 docx 会让核心开卷预设默认路径失败；HTML 单文件离线可查更符合开卷；md 确定性强；`docx` 仍支持 | **需用户确认 Q-02**（基线没规定默认格式；Q-02 是用户建议项）；若用户坚持 docx 默认，必须把 Office 实测作为发布阻断且预检阻断 |
| C-09 | **`evidence verify` 默认浅校验、发布门槛深校验**：默认 = manifest/文件哈希/报告重生成/clean/state/requirements/deliverables 对照；claim/gate/validator 全量复跑放 `--deep`（release-gate 必跑）；`report.html` 保留但可由同一 JSON 生成（可选不发布） | 保持证明包可信（发布时全量），降低日常/CI 时间与外部工具依赖；与调研"证据可复跑"不冲突 | 不改变基线；TEST-PROOF-04 拆浅/深两个断言；文档说明 |
| C-10 | **Harness 质量评测先冻结小样本，不追求统计显著**：8 用例/人工 3 例作为 v0.2 发布门可以，但结果标"程序性门槛/非统计证明"，报告 CI，后续扩样；NL held-out ≥40 已在规格中诚实披露，保留；不新增 live 模型作为发布必经（replay 可复现，live 作为可选） | 质量是模型/人工主观分，成本高；把有限精力放在确定性/独立验证/TLA；与 Q-05 一致 | 不改阈值；确认 Q-05；release-gate 记录人工签署 |

**不建议删的基线项**（任何裁剪只能走 Requirement change）：三套流程、七套预设、命令/NL 两条入口与规则准入、确认门/审批、独立验证与证明包、覆盖账本/任务板、目录契约与 clean、迁移、TLA 核心不变量、Harness 绝对门槛、0.1 兼容。若时间不够，**宁可把自加项推迟到 0.2.x，也不要降低上述基线的验收强度**。

**执行顺序建议**（与 §11.2 的 DAG 一致但更强调门）：
- 先由 lead/用户确认 Q-01/Q-02/Q-05/Q-07 + C-07/C-08，再进入 PR-01；否则预设/命令/格式会返工。
- PR-01/PR-02 先落地 `lock/journal/revision` 与 `yaml/definitions`；**B-02/B-03/B-04 的修正必须在 PR-01/PR-03 前定案**（它们决定所有存储测试/TLA）。
- PR-03 前先跑通 `StageMachine` 最小 TLA 正/负对照；不要等 PR-14 才发现模型不可跑。
- PR-06 前完成 A1/A2/A3 探针（A2 已源码核实，补 Desktop E2E；A1 决定 C-07；A3 决定独立验证是否可发布）。
- PR-11 前确认 Q-01/Q-02（开卷原文与默认格式），否则 E2E 与质量评测无稳定基准。
- PR-13/14 前必须安装 `chi_sim` 或拿到用户对中文 OCR 的书面豁免；Office 实测。

---

## 5. Q-01…Q-12 默认决定评审

| Q | 默认决定 | 评审结论 | 条件/必须修改 |
|---|---|---|---|
| Q-01 开卷提示词原文缺失 | 按 §8.4 参数化预设实现；原文到位后合入，PR-11 前 | **有条件接受（不得作为发布完成）** | 可先按参数化实现；但基线明确"用户提供的提示词内置为可参数化预设"，**发布前必须取得用户原文/确认版并记录版本+哈希**；若原文与参数契约冲突，走 Requirement change；Q-01 未关闭不得宣称满足 §5.2 |
| Q-02 开卷默认格式 | 默认 `docx`，可选 md/docx/pdf/html | **不接受现状** | Office 未验证，默认 docx 会失败（B-10）；改为默认 `html`/`md` 或在预览/启动时阻断默认 docx 并提示；需用户确认（C-08） |
| Q-03 子代理统一主模型/独立身份 | `modelSelection:false`；A3 不成立则发布阻断；A7 无法验证标 `configured-not-verified` | **接受** | A3 探针在 PR-06/07 前完成；A7 证据披露；"人类 UI 可改子代理模型"作为已知限制写入 README/报告；不宣称绝对统一 |
| Q-04 DSH 适配（A1/A2/A4/A5/A6/A9/A10） | 探针先行；降级路径已写 | **有条件接受** | A2 的"仅提示用户发消息"降级与 `--yes` 启动冲突（B-08），须删/改；A1 降级与 C-07 绑定；A4/A5/A6/A9/A10 探针必须作为对应 PR 的退出条件，不得只用 fake ctx 单测替代真实 Desktop 冒烟 |
| Q-05 质量阈值（3.8/80%/维≥3/容差 0.1） | 按 §10.3/§10.4；变更走 Requirement change | **有条件接受（暂定）** | 阈值作为 v0.2 程序性门槛可接受；但 8 用例/人工 3 例样本小，须在报告标"非统计证明/小样本"、给逐例与 CI；`no dimension ≤2` 比 `minDimension 3` 更严，说明两者关系；Q-05 提前到 PR-11 前确认；质量定义/阈值变更走流程 |
| Q-06 TLA 工具链 | 已实测 WSL OpenJDK 25 + tla2tools 1.8.0；固定 SHA；优先 WSL/`TLA_JAVA_HOME`；发布前必跑 | **有条件接受** | 必须修 B-09（`wsl -d Ubuntu` 不存在、jar 路径/持久缓存、无正式运行）；按 C-01 缩范围；`formal` 结果必须在 release-gate 中校验；不接受"冒烟通过=形式化腿通过" |
| Q-07 发布机 OCR/Office/pdftotext | 发布前装 `chi_sim`；Office 实测；`pdftotext` 警告/回退；中文扫描 E2E "真实跑过或用缺口流程验收" | **不接受"缺口流程替代"** | 发布前必须真实中文 OCR E2E（装 `chi_sim`/`chi_tra`）或用户书面 Requirement change 豁免；Office/默认渲染格式至少一个真实 E2E；`pdftotext` 缺失可用 `.tex`/skill 侧车但需真实测试；Q-07 提前锁定 |
| Q-08 `imageMode:redraw` | 默认关闭；仅用户配置外部提供方时启用；否则 `declined`；不内置图像生成 | **接受** | 在计划门/需求卡展示 "redraw 不可用/未配置"；保留原图；证据如实记录；不要把 redraw 作为 faithful 教材验收的必需项（基线说可选） |
| Q-09 基线/路线图漂移 | 发布 PR 修正 §14/ROADMAP（Requirement change） | **接受** | 按 §14 变更流程记录原因/影响；远程已存在是事实；不要顺手改范围；PR-14 前完成 |
| Q-10 同需求重跑 = 新 req-id | 新 req-id，历史永不覆盖；要版本化目录先改基线 | **接受** | 保留历史是正确取舍；在 README/需求卡说明"同内容重跑得到新 id"；`--set reqId` 冲突提示清晰；不与"同 req-id 续跑"混淆（续跑用 status/resume） |
| Q-11 npm 是否含 docs/reviews、docs/specs、harness、formal | 不随 npm；`files` 白名单 | **接受（但先修矛盾）** | 修正 REQ-REL-04/§12.1/§2.2 的 `docs` 口径（N-02）；`formal/`/`harness/` 只在仓库；ADR/DETAIL/MIGRATION 在包内；`npm pack --dry-run` 断言 |
| Q-12 `runs/` 只读兼容期限/自动清理 | 不自动清理、不自动迁移；用户显式迁移；弃用窗口后续 | **接受** | 迁移报告/文档明确；`runs/` 长期保留不删；后续 Roadmap 决策 |

---

## 6. 对照基线的 S0/S1 关闭状态

状态：✅ 关闭（设计层）；◐ 部分关闭/有残留；✗ 未关闭。

| 基线项 | 状态 | 残留/说明 |
|---|---|---|
| R-01 启动/确认/审批时序 | ✅ | `--yes` 只建 run；NL 高置信建 run 后进需求门；`render→verify→approval(final)→publish`；`onReject`/重开/重确认表；仍受 B-08（A2 降级/纯 flags 幂等）与 §5.9 实现复杂度影响；"自动连续执行"依赖模型遵从（§5.9.3 已声明引擎不强制） |
| R-02 命令/NL/字段契约 | ✗ | EBNF/映射/来源/`--set`/`/materials`/双路径/`followup` 均落地；**B-01 NL 规则未接地、B-08 A2 与纯 flags 幂等** |
| R-03 独立验证/自证/守卫 | ◐ | VT/角色/subject/报告 schema/重验/provenance/guard 扩展（apply_patch、str_replace_editor）已到位；**B-07 角色闭合洞**；同模型不同会话局限已如实披露 |
| R-04 账本/RTM/验收/证明包 schema | ✅ | 覆盖账本/迁移表/RTM/验收/claim/conflict/gaps/proof 布局/B 样例/测试齐全；`final-map` 归 B-05；`§6.3.2` 矩阵已执行；B-05 的 final 定位属 R-12 |
| R-05 目录/身份/历史/迁移 | ✅ | `runId==req-id`、新 req-id、`requirements` 归引擎、互斥矩阵、v1 只读+migrate；N-04 的 deliverable 子目录、N-11 TRACEABILITY 仍需修 |
| R-06 并发/锁/CAS/崩溃 | ✗ | 设计完整但 **B-02（revision）、B-03（publish 双 journal/证据 revision）、B-04（锁三窗口）** 未解决；TLA/测试未覆盖这些反例 |
| R-07 Harness/质量门槛 | ✅（条件） | 指标公式/分母/金标/held-out/误问/自动启动/防刷分/质量阈值/基线冻结均已给出，统计口径诚实（点估计、v0.3 扩样）；条件：Q-05 确认、N-09 小样本披露 |
| R-08 模式×算子×provenance/示例/多源 | ✅ | §6.3.2 矩阵、`外部补充` 仅 expand、key claim 规则、示例=模型推断、单源内部标记；faithful 的 `跨源归纳` ≥2 源可接受；N-13 none 策略 URL 过宽另议 |
| R-09 任务板/角色/1000+/续跑 | ◐ | DAG/认领/租约/重开/benchmark/`materials_resume` 已设计；**B-07 角色洞** + C-02/C-03/C-04 可简化；`maxSubagents` 无法强制已如实披露 |
| R-10 TLA+/形式化 | ◐ | 不变量/负对照/环境假设/审批假设/工具链方案完整；**B-09 未执行+WSL 发行版错误**；B-03/B-04 未入模；C-01 建议缩范围 |
| R-11 工具链/预检/渲染/降级 | ✅（条件） | 矩阵/最小中文冒烟硬阻断/OCR 缺包警告+缺口/Office 可判定阻断/HTML 自包含/redraw 默认关；条件：Q-07 不得用缺口替代真实 OCR、Q-02 默认 docx 风险（B-10） |
| R-12 干净 vs 可追溯 | ✗ | 策略矩阵/标记语法/渲染后扫描/禁项语法/缺口披露齐全；**B-05 final-map 未定稿、B-06 render.json/guard 矛盾**；N-13 none URL 过宽 |
| R-13 工作区覆盖/免审批/校验器 | ✅ | 内置 id/命令保留、不可覆盖、自定义新 id 可免审批并标 waived/none、校验器 JSON+scope+trust、内置不可关闭；A1/C-07 是命令实现问题不影响此设计 |
| R-14 YAML/依赖/定义 schema | ✅ | `yaml@2.9.1` 唯一依赖、link: 坑已处理、安全解析/禁 tag/别名炸弹、整体覆盖、v1 不加载；ADR-0007 已 Proposed（N-11） |
| R-15 治理漂移 | ◐ | Q-09/中文 preset 名/SECURITY/CI 绿≠发布就绪已写；`TRACEABILITY` 仍全 TBD；ADR-0005…0010 已 Proposed 但含 B-01/B-04 同源文字（N-11）；打包口径矛盾（N-02） |
| G-01…G-08 v0.1 差距 | ✅（设计） | 目录/状态/工具/guard/预设/定义/闸门/测试设计均覆盖；guard 的 `apply_patch`、manifest 保护、`modelSelection:false` 明确修正；G-09 打包口径见 N-02 |
| V-01 TLA 执行 | ✗ | 同 B-09 |
| V-02 防自证/证据分层 | ◐ | 四类 provenance、VT 会话绑定、报告由引擎写、独立复验、不把 model 当 engine；**B-07 角色洞**；owner 派生 verifier 的"同模型"局限已披露 |
| V-03 脚本校验器信任 | ✅ | 结构化报告/scope/checked/失败/超时/环境最小化/脚本哈希/不可关闭内置；TEST-VERIFY-03/04 反例齐全 |
| V-04 Harness 执行/防刷分 | ✅ | 金标/规则/候选分离、held-out、always-ask/start/default 三负对照、quality 人工抽样/盲评/仲裁、版本化与基线冻结；N-09 样本量 |
| V-05 并发/锁/崩溃/迁移测试矩阵 | ◐ | TEST-STORE-01…12、BOARD/VERIFY/MIG 覆盖广；缺 B-03/B-04 的反例（活锁 TTL、半写锁、release 竞态、publish 第二 journal、evidence revision）；N-08 |
| V-06 证明包/哈希/复核 | ✅（条件） | manifest/索引/机器生成报告/哈希/复跑/篡改测试齐；`evidence verify` 默认全量 vs `--deep` 需定（N-14）；B-03 evidence revision 关联 |
| W-01 general-refine | ✅ | 四预设/阶段/单元/rubric/模板/E2E 夹具；`digest-card` references 与基线"按预设"一致（N-13 备注） |
| W-02 faithful-reconstruct | ✅（条件） | slide/image 单元、outline、image-placement、LaTeX 编译、原图/转绘、缺图/失败负例；`--format md` 退路与 Q-07/Q-08；N-10 算子列表；B-05 LaTeX claim 定位 |
| W-03 review-guide/开卷 | ✅（条件） | 题型/目录/深度/目录参数/E2E 两次参数；Q-01 原提示词、Q-02 默认格式（B-10）、C-08 |
| W-04 工具链/渲染 | ✅（条件） | 能力矩阵/预检/HTML 单文件/LaTeX 细节/Office 契约/本机现状；Q-07 + B-10；`wsl` 不在此模块 |
| W-05 干净/可追溯 | ✗ | 策略矩阵/渲染后扫描/禁项语法/缺口语义已写；B-05/B-06、N-13、N-07 |
| W-06 E2E 夹具 | ✅ | 三流程+跨流程+REAL_TOOLS+宿主冒烟；Q-07 未跳过要求需加强；`A1/A2/A3` 探针在 TEST-WF-06 |

---

## 7. 规格审查结论与下一步

**结论**：rev2 把基线审查的绝大多数 S0/S1 从"空白"推进到了"有状态机、有 schema、有证据分类、有验收测试"的水平，设计质量明显高于 v0.1.0；以下判断不是否定 rev2，而是把它从"可读的完整设计"推进到"可被独立实现和验证的合同"：

1. **必须先修（规格批准前）**：B-01（NL 规则接地）、B-02（revision）、B-03（publish 事务）、B-04（锁）、B-05（final-map 定稿）、B-06（render.json/guard）、B-07（角色闭合）、B-08（A2/纯 flags 幂等）、B-09（TLA 可执行/WSL）；B-10/B-11 通过 Q 决定与裁剪清单在 PR-01 前冻结。
2. **同 PR-00 完成**：N-01 引用修复；N-02 打包；N-11 TRACEABILITY 回填至 `specified`；评审并接受 ADR-0005…0010（Proposed 已落盘），其中 **ADR-0006/0008 必须同步 B-01/B-04 的修正**；R-15 文档修正排期。
3. **必须由用户/lead 决策**：Q-01、Q-02（建议改默认）、Q-05、Q-07（不接受缺口替代）、C-07（动态工作区命令范围）、C-08（开卷默认格式）、C-01/C-02/C-03/C-04（裁剪；不涉基线可自行决定，C-01 可能涉及"TLA 范围"基线解释，建议明示）。
4. **下一轮审查输入**：修改后的 `docs/specs/v0.2.md`（diff 或完整 rev3）+ 对应 ADR/TRACEABILITY；实现阶段我将按本报告 B/N 编号与基线审查的三份清单逐 PR 复核，并优先重跑：`TEST-STORE-01/02/03/12`、`TEST-PROOF-05`、`TEST-VERIFY-05`、`TEST-NL-01/03/04`、`TEST-CMD-06/10`、`TEST-BOARD-05` 及 TLA 正/负对照。

---

## 附：本轮复核证据

- 规格计数：`REQ-[A-Z]+-\d+` 唯一 99；`TEST-[A-Z]+-\d+` 唯一 112；`TLA-\d+` 唯一 9；`workflows` 3、`presets` 7、`rubric-*` 7（§8）。
- 计数/引用抽查依赖 `docs/specs/v0.2.md` 的标题结构：实际 §6.2 只有 6.2.1–6.2.4、§6.5 无子节、§7.3 无子节、§4.4 只到 4.4.4、§11.6 是发布门槛、§12.1 是交付物；与 REQ 表多处引用不一致（N-01）。
- 本机 WSL：`wsl.exe -l -q` → `Ubuntu-26.04`、`Ubuntu-22.04`、`kali-linux`；`wsl.exe -l -v` 默认 `* Ubuntu-26.04`。规格 §7.6.2 的 `wsl -d Ubuntu` 不可直接执行（B-09）。
- 代码/文档行号均以 rev2 的 `docs/specs/v0.2.md` 为准；调研事实以 `docs/research/dsh-host-notes.md`（已核实行号）为准。
- 本轮未修改 `docs/specs/v0.2.md`、`docs/research/dsh-host-notes.md`、实现、需求/ADR/治理文件；只新增本文件。

<!-- END-OF-REVIEW -->
