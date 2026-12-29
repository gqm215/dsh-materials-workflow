# v0.2 基础层独立审查：PR-01 存储、PR-02 定义、形式化（HEAD b63ff2d）

- **审查人**：reviewer（独立审查员）
- **日期**：2026-12-30
- **分支/基线**：`feat/v0.2-core` @ **b63ff2d**；工作树有未跟踪 WIP（`src/run`、`src/gates`、`src/extract`、`src/render`、`src/requirement`、`src/evidence`、`src/schema/requirement.js`、部分 `tests/unit/fmt-*`、`def-helpers.mjs`），**均未纳入本轮审查**；只审 HEAD 中已提交的 `src/{constants,errors,ids,time,fsx,lock,journal}.js`、`src/schema/{common,constants,preset,rubric,shared,state,workflow}.js`、`src/definitions/*`、`workflows/*.yaml`、`presets/*.yaml`、`rubrics/*.yaml`、`tests/unit/store-*`、`tests/unit/def-*`、`formal/*`、`scripts/formal.mjs`
- **对照**：`docs/specs/v0.2.md` rev4 §3.2–3.5、§4.3–4.4、§7.6、§8、§11.2、§11.6；ADR-0007、ADR-0008；`docs/reviews/2026-12-30-spec-rev4-verification.md` 的 B-03/B-04/B-05/B-06/B-09、MF-3、MF-5
- **写入范围**：仅本文件；未改实现/规格/ADR；未 commit/push
- **范围边界**：未审查 WIP 运行层（`src/run` 等）；因此 B-03 的 `publishCommit` 编排、RB-2 的 approve+publish 单一事务断言、RB-3 的 ledger/board 不推 `state.revision` 运行层实现，**本轮不能确认**，见 BL-4/NB-1

## 结论：**存在 blocking，当前不应把 PR-01/PR-02 标为"已验证基础层"**

**3 个实现/工程 blocking + 1 个范围/证据 blocking（BL-1…BL-4）**；形式化本身**真实可跑、非假通过**（本轮重跑确认），但覆盖范围**不是 T1–T16 全覆盖**、RB-3 未入模，且 TLA 的 `Takeover` 比实现更强（BL-2）。

| 编号 | 级别 | 发现 | 归属 |
|---|---|---|---|
| BL-1 | **Blocking** | 新测试/门禁未接入：`npm test` 仍只跑旧 `tests/engine.test.mjs`（6 个），CI 只跑它和旧 `node --check`；71 个新测试只有手工命令能跑；`definitions:validate`/`formal` 的 npm scripts 也不存在 | PR-01/PR-02 验收证据 |
| BL-2 | **Blocking** | 锁接管存在 **stale-observation TOCTOU**：等待者基于旧观察去 rename 时可能把新持有者的锁目录移入 quarantine；restore 失败时新持有者失去锁但仍继续临界区，互斥可被破坏；TLA 的 `Takeover` 是原子检查，未建模此窗口；测试未覆盖 | PR-01 `lock.js` + 形式化 |
| BL-3 | **Blocking** | `events.jsonl` 末尾半行/损坏会让 `recover()` 永久失败：`appendEventsIdempotent` 读取全文件严格 parse，`recover` 补事件时抛 `INVALID_JSON`，journal 留驻 → 后续写被 `JOURNAL_EXISTS` 阻断；无修复/容错路径、无测试 | PR-01 `journal.js`/`fsx.js` |
| BL-4 | **Blocking（B-03 关闭证据）** | HEAD 无 `publishCommit`；`commit` 明确拒绝 publish kind；`recover` 对无 journal 只调用 `onNoJournal` 钩子；TEST-STORE-13 只验证恢复原语与钩子，未验证"批准+completed 同一 newState/单 revision"与无 journal orphan roll-forward | PR-01 范围 + PR-03 必须补齐 |

**已确认做对的部分**：PR-01 的原子写（tmp+fsync+rename+Windows 重试）、`mkdir` 锁目录+grace+仅 ESRCH 接管+quarantine 释放/takeover 竞争（同代场景）、journal 单 journal/roll-back/roll-forward、publish 恢复表、锁层多进程测试；PR-02 的 YAML 安全解析（禁 tag/alias/merge/重复键/深度/大小）、严格 schema、内置 id/命令保留、工作区>用户>bundle 不回落、3 流程/7 预设/7 派生 rubric+base-v1、9 命令、open-book 默认 html 与 prompt/parameterized 哈希；形式化 2 正+3 负真实 TLC 通过。详见 §2–§4。

---

## 1. 本轮实际执行的验证

| 验证 | 结果 |
|---|---|
| `node --test tests/unit/store-*.test.mjs tests/unit/def-*.test.mjs` | **71/71 pass**（store 50 + def 21），约 8.3s |
| `npm test` | **6/6 pass——只运行旧 `tests/engine.test.mjs`**；新 71 个测试未被执行（见 BL-1） |
| `node scripts/formal.mjs` | **exit 0**，真实走 WSL 默认发行版 + JDK 25 + TLC 1.8.0；正对照 2/2 pass，负对照 3/3 按预期失败（详见 §3） |
| `loadDefinitions(process.cwd())` | 3 workflows、7 presets、7 rubrics + base-v1、9 commands；`ok=true`，**19 个 `TEMPLATE_MISSING` warning**（0 error） |
| open-book prompt 校验 | `promptSha256=2119bad7…b69f`、`promptParameterizedSha256=f1a09a86…360c` 均与本地重算一致；`promptParameterized` 含 `{{workDir}}`；默认 `html`，formats `[html,md,docx,pdf]` |

未执行：真实 DSH Desktop 探针（A1…A10）——WIP 运行层尚未提交；未审 `src/run` 等未跟踪文件。

---

## 2. Blocking 详细

### BL-1 新测试/门禁没有接入 `npm test`/CI/脚本（PR-01、PR-02 必须修）

- **证据**：
  - `git show HEAD:package.json`：`"scripts": { "test": "node --test tests/engine.test.mjs" }`；没有 `definitions:validate`、`formal`、`release:gate`。
  - `.github/workflows/ci.yml`：`test-linux`/`test-windows` 只跑 `npm test`；`manifest` 只 `node --check index.js engine.js tests/engine.test.mjs` + 旧 JSON 清单，既不检查 `src/**` 新文件，也不跑 `tests/unit/store-*`/`def-*`。
  - 本轮实测 `npm test` = 6 个旧测试（v0.1 `engine.js`）；手工 `node --test tests/unit/store-*.test.mjs tests/unit/def-*.test.mjs` = 71 个通过。CI 绿**完全不能证明** PR-01/PR-02 的代码通过测试。
  - PR-02 退出条件（§11.2）要求 `npm run definitions:validate` 绿，但该命令/脚本不存在；G3 要求 `npm run formal`，该 npm script 也不存在（当前只能 `node scripts/formal.mjs`）。
- **要求**：
  1. 在合并 PR-01/PR-02 前更新 `package.json`：`test` 至少 `node --test tests/unit/`（如 WIP 文件会干扰，可先显式列已提交测试；PR-01/02 的提交应先带自己的测试入口）；加 `definitions:validate`（可先由 `scripts/validate-definitions.mjs` 或 `node --test tests/unit/def-*` 提供）与 `formal`（`node scripts/formal.mjs`）。
  2. 更新 `.github/workflows/ci.yml`：`manifest` 对 `src/`、`scripts/` 全部已提交 JS 做 `node --check`，JSON/YAML 解析覆盖 `workflows/presets/rubrics`；两个平台运行 `npm test`（必须实际包含新测试）；`npm pack --dry-run`/模板检查可后置，但新测试不可漏。
  3. CI 不跑 TLC 是既定路线（本地门禁），但 `npm test` 必须覆盖 PR-01/02 的确定性测试；否则 PR 证据不成立。

### BL-2 锁接管 stale-observation TOCTOU：可能把**新持有者**的锁移入 quarantine，互斥可被破坏（PR-01 `lock.js`）

- **证据（实现）**：
  - `src/lock.js:603-627`：等待者先在 grace 中读取 `owner`（旧持有者 A），随后 `pidLiveness(owner.pid)==='dead'` 后调用 `tryClaimDeadLock(lockPath, owner,...)`；读取 owner 与 rename 之间没有原子性。
  - `src/lock.js:271-350`：`tryClaimDeadLock` 直接 `rename(lockDir, quarantine)`；之后才读 `q/owner.json` 并比较 token。若 qOwner ≠ observedOwner，它尝试 `rename(q, lockDir)` 放回；**若原路径已被另一个新持有者 O 占用，restore 失败，代码只记 diagnostic，N 的锁目录留在 quarantine**。`acquireLock` 的该次调用返回失败并继续等待/超时。
  - `src/lock.js:458-472`：新持有者 N 的心跳定时器读到 `lease.lockDir/owner.json` token 不匹配时，只停止定时器并 `onDiagnostic`，**不设置 `lease.lost`、不通知调用方、不中止临界区**；`heartbeat()` 手动调用才会抛 `LOCK_LOST`。使用 `withRunLock` 的业务回调不会自动感知。
- **反例时序（全在正常协作路径，无需外部破坏）**：
  1. A 持锁后死亡；等待者 B、C 都读到 owner=A 且 PID 已死。
  2. B 先清掉 A 的锁；随后 N 取得锁（N 在 `lockDir` 写 owner=N 并进入临界区）。
  3. 慢一步的 C 仍按"observedOwner=A"执行 `tryClaimDeadLock`：`rename(lockDir→qC)` 实际移走的是 **N 的锁**；读 qC 得 owner=N ≠ A。
  4. C 尝试把 qC 放回 `lockDir`；若此时 O 已取得锁（`lockDir` 存在），restore 失败；C 保留 qC 并继续；N 的锁在 qC 不在 lockDir，N 心跳只停表不报错，N 继续或完成临界区；O 在 lockDir 上进入临界区 → **N 与 O 同时持锁**（或 N 的写与 O 的写交错）。即使 O 没抢到、restore 成功，N 的锁也被短暂移走，违反"活锁不被移走"。
- **为什么 TLA 没抓到**：`formal/ConcurrentCommit.tla:218-233` 的 `Takeover(w)` 在**同一个原子动作**里要求 `~alive[lockOwner]` 并把锁交给 w；它没有建模"观察到 dead owner 后、rename 前锁已被清零并被新持有者取得"的过期观察。README §4.2 的 `Takeover(w)` 描述同样是原子检查；因此正对照的 `TLA04_LockMutualExclusion` 证明的是这个更强/更简单的协议，不是 `lock.js` 的 check-then-rename。`neg-ttl-breaks-live` 也不能抓到该窗口。
- **测试缺口**：`tests/unit/store-lock.test.mjs` 的 TEST-STORE-14 覆盖"多个 breakStaleLock 并发只有一个成功 quarantine""release 与 takeover 竞态（同一已死 owner 的锁）"；没有"慢等待者 observed A → 新 owner N 取得 → 慢等待者 rename N 的锁 → restore 失败"的用例。
- **要求（三选一，建议 1）**：
  1. **协议修复**：把接管串行化并让新持有者参与。例如引入原子 `takeover` claim 目录（先 `mkdir(lockDir.takeover)`，成功者才可重读 owner 并 rename；新持有者在 `mkdir(lockDir)` 前/后检查 takeover claim，存在则退避；takeover 结束后再确认）；或给锁目录引入 generation/token，新持有者在进入临界区前与提交前校验锁目录仍是自己的（fencing），并把 `tryClaimDeadLock` 改为"只在重读 owner token 与 observed 相同且 PID 仍死"时才 rename（仍须与 claim 协议配合消除 TOCTOU）。
  2. 若 v0.2 不想实现上述协议：**取消自动接管**（`acquireLock`/`breakStaleLock` 遇到死锁只 `LOCK_TIMEOUT` + 人工删锁，不自动 rename），把"仅同机 ESRCH 接管"降级为人工；或明确文档化为"自动接管仅在同代锁且无并发新持有者时成立"，但必须删除"不会误伤活锁/互斥保证"的绝对表述。
  3. 若坚持当前协议：必须在 `tryClaimDeadLock` 的 qOwner 不匹配（restore 失败）时让**新持有者 N 可感知并终止临界区**（如 heartbeat 失败置 `lease.lost`/终止信号；withRunLock 在回调前后/回调内检查 token），且接受短暂锁被移走；并加 TLA 过期观察模型 + 负重对照/确定性竞态测试（可在 `rename` 注入点强制该时序）。当前实现没有让 N 感知（心跳只是停表）。
- **验收**：新增测试复现上述时序（至少断言 N 的锁不被移走，或 N 被标记 LOST 且 O 不与 N 同时在 CS）；TLA 若保留"接管安全"结论，必须把 stale observation 纳入 `Takeover` 或显式作为假设并说明实现如何满足；README/ADR 的保证范围同步。

### BL-3 `events.jsonl` 末尾半行/损坏会使崩溃恢复永久卡死（PR-01 `journal.js`/`fsx.js`）

- **证据**：
  - `src/fsx.js:330-352`：`readJsonl` 对任意无法 parse 的行抛 `INVALID_JSON`（包括**最后一行**半行）。
  - `src/journal.js:323-342`：`appendEventsIdempotent` 每次先 `readJsonl(eventsFile)`；任何坏行直接抛 `INVALID_JSON`，不修复、不截断、不忽略尾部。
  - `src/journal.js:766`（普通提交 roll-forward）与 `:665`（publish roll-forward）都会调用 `appendEventsIdempotent`；若 state 已提交、journal 仍在、events 是半行（崩溃在 append 中，或 ENOSPC/IO 错误造成部分写；`appendJsonl` 是追加写，不是原子替换），`recover()` 抛 `INVALID_JSON`，`removeJournal` 永不执行；后续任何 `commit` 在 `beginJournal` 处因 journal 存在报 `JOURNAL_EXISTS`，run **无法恢复/无法继续**，只能人工改文件。
  - `tests/unit/store-journal.test.mjs` 的 TEST-STORE-06（line ~944）**明确断言** corrupt events → `appendEventsIdempotent` 抛 `INVALID_JSON` 且不重写；没有"尾部半行 + journal roll-forward"的恢复测试；`TEST-STORE-03` 的故障点也不覆盖 events 半写。
- **要求**：
  1. 对 `events.jsonl` 采用可恢复语义：允许**末尾**一个不完整/非法行（记录 `run/recovered` finding 后截断/隔离该尾行，或将坏行保留到 `events.corrupt` 后继续）；**中间行**损坏仍 fail-closed（或同样隔离并显式记录，不静默）。
  2. 或把 events 追加改为原子替换（读旧文件+追加文本→临时文件→rename），或每个 tx 写入独立事件段文件再由索引汇总；无论哪种，`recover()` 必须在半写尾部上仍能补 events/证据并删 journal。
  3. 新增故障注入：`after-events-partial`（写半行 events 后崩溃/抛错）→ 恢复成功、journal 删除、证据/状态一致、坏尾行被记录/保留；中间行损坏仍报错。
  4. 同步更新 TEST-STORE-06 的"events 损坏不吞错"：区分"中间损坏 fail-closed"与"尾部半写可恢复"，不能让测试把不可恢复行为固化。

### BL-4 B-03 的 publish 单一事务/无 journal orphan 在 HEAD 没有完整落地与验证（阻断"B-03 已关闭"的结论；PR-03 必须补齐）

- **证据**：
  - `src/journal.js:406-408`：`commit` 明确拒绝 `kind:'publish'`（要求走 `publishCommit`）；`git grep -n "publishCommit" HEAD -- src scripts` 只命中注释/错误文本，**无实现**。`formal` 的 `PublishBegin/…` 只是模型。
  - `src/journal.js:622-627`：`recover` 在无 journal 时只调用 `handlers.onNoJournal` 后返回 `action:'none'`；没有内置无 journal orphan roll-forward/隔离逻辑；`tests/unit/store-journal.test.mjs` 中"无 journal 时 onNoJournal 钩子"的用例只断言钩子被调用。规范的"无 journal、dest 哈希==已批准候选、state 未 completed → roll-forward；dest 不符 → 隔离"在 HEAD 没有可执行实现。
  - `TEST-STORE-13` 的提交用例用合成 journal + 注入 handlers 验证 `recover` 的分支；它们没有验证：`materials_approve(final)` 成功路径是否**一个 newState/一个 revision**、批准记录与 completed 是否同一提交、无第二次 journal、以及 `materials_submit(stage='publish')` 重试的 revision 计数（+1 或 +2）。这些是 B-03/RB-2 的实际验收点。
- **要求**：PR-03 实现 `publishCommit`/`onNoJournal`（或在 `journal.js` 提供内置 orphan 处理）时，必须同时提交并跑通：
  - 正常 final approve：同一 newState + `revision+1`、无中间 publish state、一次 journal/一次 state 写、`generatedFromRevision==revision`；
  - 发布前置失败：仅普通 approve 提交（`rev+1`，current=publish），重试 `materials_submit(stage='publish')` 成功再 `+1`（总 +2），不重复批准；
  - 无 journal + dest 正确/错误、journal 丢失 orphan 两种路径的端到端测试（不是只测钩子）；
  - 这些进入 TEST-GATE-07/TEST-STORE-13/TEST-PROOF-05 的真实实现测试。
- **说明**：这不是说 PR-01 的 journal 原语有错——原语的 rollback/roll-forward 分支本身通过；是说**在 HEAD 不能把 B-03 标为已关闭/已验证**，以及 PR-01 的 TEST-STORE-13 名称覆盖了本应由 PR-03 完成的端到端断言。

---

## 3. 形式化审查：真实 TLC 结果与覆盖边界

### 3.1 真实运行（本轮重跑，不是只读 summary）

`node scripts/formal.mjs` → **exit 0**；WSL 默认发行版（`Ubuntu-26.04`，非硬编码 `Ubuntu`）；JDK 25.0.5.1；jar SHA-256 `660e7b33…6766c8`（pin 校验）；TLC `2026.12.27.014309 (rev 52a6ba2)`：

| 对照 | 预期 | 实际 | 生成/去重状态 | 深度 | 被违反不变量 |
|---|---|---|---|---|---|
| StageMachine（正） | pass | exit 0 / `No error has been found` | 211,147 / 82,110 | 25 | — |
| ConcurrentCommit（正） | pass | exit 0 / `No error has been found` | 9,999 / 3,961 | 27 | — |
| neg-skip-gate | fail→TLA-02 | exit 12 | 35 / 33 | 5 | `TLA02_GateBeforeAdvance` |
| neg-no-cas | fail→TLA-04 | exit 12 | 201 / 113 | 10 | `TLA04_AtMostOneCommitPerRevision` |
| neg-ttl-breaks-live | fail→TLA-04 | exit 12 | 49 / 31 | 6 | `TLA04_LockMutualExclusion` |

- 正对照 cfg 逐条列 30/15 个不变量（不是聚合宏），负对照只列目标不变量；`scripts/formal.mjs:372-384` 正对照要求 exit 0 + `No error` + 无违规；负对照要求 exit≠0 + 违规名在 `expectations.json` 目标集合，否则 `unexpected-pass`/`unexpected-failure`；不是只看退出码。**不是假通过/空转**：负对照确实被注入 Bug（`Bug="skip-gate"`/`"no-cas"`/`"ttl-breaks-live"`）并产生预期反例；正对照状态空间真实（82k/10k）。
- 环境边界：正对照是有限有界（N=7/MaxRev=12；Writers=2/Stages=2/MaxRev=6/NumReqs=1）；不证活性；不证"审批来自真人"；不建模断电、任务板、waived、TTL 数值等；README §7 声明合理。

### 3.2 覆盖：**不是 T1–T16/RB-1…RB-3 全覆盖**

| 项 | 模型覆盖 | 说明 |
|---|---|---|
| T1 启动（staging/rename/需求物化） | **未建模** | `StageMachine` 从 rev1、current=ConfirmRequirement 的 Init 开始（`Init ==` lines 150-155）；start 锁/原子可见化无模型，靠 TEST-STORE-05（WIP/锁层部分） |
| T2/T3 submit 成功/失败 | 覆盖 | `Submit` 失败记录 + 成功推进；失败消耗 revision |
| T4/T5 verify/VT 重开 | **仅抽象为通用 gate 阶段** | `Submit` 对 WorkIdx（含 Verify）用同一 gate 逻辑；VT 物化/重开/完成检查未建模 |
| T6/T7/T8/T8a/T9/T10 | **覆盖（核心）** | `ApproveRequirement/Plan/Final`、`RetryPublish`、`ApproveStale`；T8 正常 `awaiting-final→completed` 单事务 +1、T8a approve-only + retry +2；TLA-03/05/06 有对应不变量；RB-2 覆盖 |
| T11/T12/T13 reconfirm/revise | 覆盖 | `Revise`/`GapMajor`/`ApproveChange`；TLA-07 |
| T14 resume 所有权交接 | **未建模** | 无 `Resume` 动作/所有权变量 |
| T15 deleted cancel | n/a | 规格已删 |
| T16 migrate | **未建模** | 无迁移模型 |
| RB-3 ledger/board 只推 dataRevisions、不推 state.revision | **未建模** | `ConcurrentCommit` 只建模写者 CAS 的 `rev/stage`，无 `dataRevisions`/board/ledger 变量；`StageMachine` 也没有数据写动作。`TEST-STORE-10` 只是 4 进程写账本文件的锁层测试，未断言 `state.revision` 不变；需 PR-03/04 run 层测试 |
| B-04 锁协议 | 基本覆盖（当前协议） | `AcquireStart/Finish`（half 可见）、`Takeover` 仅 valid+dead、`Release` token；`neg-ttl-breaks-live`；**不含 BL-2 的过期观察** |
| B-03 发布 | 覆盖模型层 | `PublishBegin/Journal/Rename/Seal/WriteState/Finish`、`RecoverPublishForward/Rollback`、`LoseJournal/RecoverOrphan*`；**实现层 BL-4** |
| MF-3 外部破坏 | 不建模 | README 明确不宣称；符合边界 |

**要求**：在 `formal/README.md` 的"未建模/边界"（§7）补上 **T1 启动、T14 resume、T16 migrate、T4/T5 VT 重开、RB-3 dataRevisions**，不要把这份模型表述为"覆盖 T1–T16"；发布/追踪表（`docs/TRACEABILITY.md`）也不要把这些 REQ 的唯一证据指向 TLA。RB-3 与 T14 由 run 层确定性测试（PR-03/04）覆盖；T1 start 的原子性由存储/锁测试 + PR-03 测试覆盖。BL-2 的过期观察要纳入模型（或写成明确假设并说明实现如何满足）。

### 3.3 其它形式化小项（非阻断）

- 正对照判定可再严：`scripts/formal.mjs:374` 只看 exit 0 + `No error`，不要求 `statesLeftOnQueue===0`/`statesGenerated>0`；当前真实运行满足，但一个退化的 1 状态模型也可能通过，建议加 `statesLeftOnQueue === 0 && statesGenerated > 0`（负对照也要求非空反例）。
- README §3 的负对照状态数（209/115）与本轮（201/113）不同，README 已说明 workers 并行导致波动；`summary.json` 是已忽略生成物，发布时需把实际日志归档（G3 要求）；本轮重跑覆盖了原 out，属预期。
- `TLA-06` 行不再引用已删除的 `neg-accept-stale-approval`（已修）；`expectations.json` 与 cfg 的 3 负对照一致。
- TLC 工具链：WSL 默认发行版/`TLA_WSL_DISTRO` 已按要求；本机 Windows JRE8 自动走 WSL；Linux/JDK≥11 路径未实测（README 已如实说明）。

---

## 4. 非阻断必须修/说明项

| ID | 问题 | 证据 | 建议 |
|---|---|---|---|
| NB-1 | `src/schema/state.js`（584 行）已随 PR-02 提交，但没有已提交测试引用它（`git grep` 只在自身/无关 fsx 测试出现） | `src/schema/state.js:521-578`；`tests/unit/def-*` 未 import；store 测试不覆盖 | PR-03 使用 state schema 前补 `validateState` 正反/迁移测试；或把 `state.js` 明确划入 PR-03 范围并在 PR-02 说明暂未测试 |
| NB-2 | 19 个 `TEMPLATE_MISSING` 仅是 **warning**；`loadDefinitions().ok === true`，`validateDefinitions`/`definitions:validate` 在模板全缺时也绿 | `registry.js:383-386,421-422`；`checkTemplateRefs`: `strict = requireTemplates===true || (… && delivered)`，全部缺失时 `delivered=false`；`tests/unit/def-03-builtins.test.mjs:225-270` 明确接受 warning | PR-06 交付模板；`release-gate` G1/CI 必须要求 `defs.templates.missing.length===0`（或 `requireTemplates:true`），否则"definitions validate 绿"不能证明模板就绪；TEST-DEF-08 最终应去掉"允许 missing"分支 |
| NB-3 | `workflows/materials.json`（v1）仍在 HEAD，loader 用特判警告跳过 | `git ls-tree HEAD workflows`；`registry.js:152-166`；`git show HEAD:workflows/materials.json` 存在；`package.json files` 包含 `workflows` | 在打包前移除旧文件并删特判（PR-02/PR-12）；否则 npm 包会带 v1 workflow，loader 每次产生 `DEF_LEGACY_V1` warning |
| NB-4 | open-book 预设的 `prompt`（逐字）及 `promptParameterization.originalExamplePath` 仍包含用户本机路径 `D:\网络空间安全…`，随 `presets/` 进入 npm 包 | `presets/open-book.yaml`；加载结果 `prompt` 含 `D:\…`、`promptParameterized` 含 `{{workDir}}`；规格 rev4 MF-5 要求双形态 | `promptParameterized` 用于运行时已正确；README/PR 说明原路径仅为 Q-01 归档示例、不是默认目录；如不希望 npm 包出现本机路径，考虑不打包 `originalExamplePath`/仅保留哈希（需同步 Q-01 决定） |
| NB-5 | `parse.js` 只对 YAML 检查重复键；JSON 重复键未检测（注释自认） | `src/definitions/parse.js:3-8,95-100`；`JSON.parse` 静默 last-wins | 若"严格定义"也覆盖 JSON，可加 JSON 重复键检测或文档明确 JSON 不做；低风险（当前内置均 YAML） |
| NB-6 | 定义层 `workflows/*.yaml` 的 `render` checks 不含 `html-single-file`；由引擎阶段内建按格式追加（§6.4.2） | 三个 workflow YAML；`tests/unit/def-03-builtins.test.mjs:138,166,194` 期望列表无它 | PR-09 实现 render 阶段内建时按 `format==='html'` 自动追加 `html-single-file`，并在 TEST-FMT-06/TEST-DEF-08 的最终形态核对，避免依赖 YAML 遗漏 |
| NB-7 | 旧 `package.json` 的 `version:0.1.0`、`files`（含 `docs`/旧文件）、缺 `engines.dsh` | `git show HEAD:package.json` | 属发布 PR 范围（PR-12/14），但注意与 Q-11 白名单/`formal`/`harness` 不随包保持一致 |
| NB-8 | 形式化正对照判定可更严（`statesLeftOnQueue`/`statesGenerated`） | `scripts/formal.mjs:374` | 建议加 `statesLeftOnQueue===0 && statesGenerated>0`，避免退化模型"通过"；当前真实结果满足 |
| NB-9 | `open-book` 的 `prompt`/`promptParameterized` 哈希测试通过；`presets/` 仅在 PR-02 落盘，测试已断言；模板仍缺 | 本轮重算哈希一致；`tests/unit/def-03` 包含 MF-5 用例 | 无需修；保留证据 |
| NB-10 | 旧 `src/engine.js`/`index.js` 仍为 v0.1，`npm test` 跑的旧测试将在 PR-12 删除后失效 | HEAD `package.json`、`git ls-tree` | 与 BL-1 一起修：删除/替换旧脚本前先让新测试入口生效；避免中间提交 CI 红 |

---

## 5. 结论与进入下一阶段的建议

**PR-01（存储基础）：当前不能标为"已验证"** — 需修 **BL-1（测试/CI 接入）**、**BL-2（锁接管过期观察 TOCTOU）**、**BL-3（events 半行导致恢复卡死）**；BL-4 的 publishCommit/orphan 端到端留给 PR-03，但必须显式跟踪。修完 BL-1…BL-3 后，PR-01 的 fsx/journal/lock 原语（同代场景）可以通过；`TEST-STORE-13` 的命名/范围建议改为"恢复原语"，端到端 `publishCommit` 用例在 PR-03 使用 TEST-STORE-13 的剩余断言。

**PR-02（定义层）：定义语义本身通过；合并前需 BL-1（新增测试/`definitions:validate` 脚本/CI）**；NB-2（模板 warning→发布严检）、NB-3（旧 materials.json 移除）、NB-4（本机路径说明）在 PR-02/PR-06 收口。3 流程/7 预设/7 派生 rubric+base-v1/9 命令、YAML 安全、保留 id/命令、搜索覆盖、open-book html+prompt 哈希经本轮核对无阻断问题；模板全部缺失是已知后续 PR，不是定义语义错误。

**形式化：真实、非假通过，可作为 G3 一部分；但结论范围必须收窄** — 2 正 + 3 负实跑通过；覆盖 RB-2、T2/T3/T6–T13（含 T8/T8a/T9/T10）和 B-03 模型层；**不覆盖** T1/T14/T16、T4/T5 的 VT 细节、RB-3 的 dataRevisions，且 `Takeover` 未建模 BL-2 的过期观察。修 README 覆盖声明/补 T14/T16/T1 到未建模清单；BL-2 修复后补对应 TLA 动作/负对照或明确假设；`release-gate` 按 `summary.json` 的 `ok && !partial && 2/3` 且保存日志（当前无 release-gate 脚本，属后续 PR）。

**建议复审顺序**：lead 决定 BL-2 的修复方案（协议修复 vs 取消自动接管）→ 修 BL-1/BL-3（小而独立）→ 重跑 71+ 新测试与 `node scripts/formal.mjs` → PR-03 实现 `publishCommit`/无 journal orphan 并跑 RB-2 真实 revision 断言 → 再做 PR-01/02 最终签收。本轮未修改任何实现/规格/ADR；仅新增本文件。

---

## 附：可复现证据

- `git log --oneline -8`：HEAD `b63ff2d feat(formal): …`；`8a73fe8 feat(definitions): …`；`0137919 feat(engine): …`；`9b60bef chore(deps): yaml`；工作树未跟踪 WIP 如题，未纳入。
- `node --test tests/unit/store-*.test.mjs tests/unit/def-*.test.mjs` → `tests 71 / pass 71 / fail 0`。
- `npm test` → `tests 6 / pass 6`（仅 `tests/engine.test.mjs`）。
- `node scripts/formal.mjs` → 见 §3.1；`formal/out/summary.json` 更新为 `ok=true, partial=false, positivePassed=2, negativeFailedAsExpected=3`，tool `jarSha256`/`tlcVersion`/`javaVersion` 已记录。
- `loadDefinitions` → `3 workflows / 7 presets / 7 rubrics / 1 base / 9 commands / 0 errors / 19 TEMPLATE_MISSING warnings`；open-book `format html`、`promptSha256=2119bad7…b69f`、`promptParameterizedSha256=f1a09a86…360c` 本地重算匹配。
- 关键代码：`src/lock.js:271-350,603-627,458-472`；`src/journal.js:323-342,622-627,665,766`；`src/fsx.js:330-352`；`tests/unit/store-journal.test.mjs:944-985`（corrupt events）；`formal/ConcurrentCommit.tla:218-233`；`formal/StageMachine.tla:150-155`；`scripts/formal.mjs:372-384`；`package.json:38-40`；`.github/workflows/ci.yml:24-25,46-50`；`src/definitions/registry.js:152-166,383-386,421-422`；`src/definitions/parse.js:95-130`。

<!-- END-OF-REVIEW -->
