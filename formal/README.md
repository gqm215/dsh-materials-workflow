# formal/ — TLA+ 规约与 TLC 模型检验（v0.2）

对应 `docs/specs/v0.2.md` §7.6（REQ-VERIFY-05/06）、§4.3/§4.4、§6.1、ADR-0008 与发布门槛 **G3**。
本目录是形式化腿的**唯一**实现：**2 个正式规约 + 3 个负对照**，全部由 `scripts/formal.mjs` 实际调用 TLC 模型检验，结果写入 `formal/out/summary.json`（生成物不入库）。

- 状态（2026-12-30，BL-2 同步后）：**已实跑通过** — 2 正对照通过、3 负对照按预期失败（违反预期不变量），`summary.json` 的 `ok=true`。ConcurrentCommit 已纳入 storage-core 的 **takeover claim 串行化 + claim 下重读当前 owner + stale observation 放弃 + 陈旧 claim 不自动打破 + lease lost 可观察**（`src/lock.js`，review BL-2）；`neg-ttl-breaks-live` 的安全违例即 BL-2 的过期观察反例。
- 不是定理证明：TLC 做有限有界模型检验；不主张活性（liveness）；「审批来自真人」等是宿主/环境假设，**不被证明**（见 §6）。

---

## 1. 文件清单

| 文件 | 作用 |
|---|---|
| `StageMachine.tla` / `StageMachine.cfg` | 正式规约 1：阶段机、确定性闸门、两段确认/审批绑定、reconfirm、reject/reopen、单一 `publishCommit` 正常路径与失败降级 approve-only + retry、来源冻结。正对照 cfg 列出全部 30 个不变量（TLA-01/02/03/06/07）。 |
| `ConcurrentCommit.tla` / `ConcurrentCommit.cfg` | 正式规约 2：锁目录协议（含 **takeover claim + claim 下重读 + 过期观察放弃 + lease lost**）、快照读 + 锁内重读 + revision CAS、journal 崩溃恢复、单一 publish 事务、orphan 恢复、幂等重试。正对照 cfg 列出全部 **22 个不变量**（TLA-04/05）。 |
| `neg/neg-skip-gate.cfg` | 负对照 1：`Bug="skip-gate"`（StageMachine）→ 预期违反 TLA-02。 |
| `neg/neg-no-cas.cfg` | 负对照 2：`Bug="no-cas"`（ConcurrentCommit）→ 预期违反 TLA-04（双推/丢更新）。 |
| `neg/neg-ttl-breaks-live.cfg` | 负对照 3：`Bug="ttl-breaks-live"`（ConcurrentCommit）→ 不持 claim、不在 claim 下重读即抢占/旧 TTL 破活锁（BL-2 stale-observation 反例）→ 预期违反 TLA-04 `LockMutualExclusion`。 |
| `expectations.json` | 每个对照的预期结果：正对照 `outcome:"pass"`；负对照 `outcome:"fail"` + 可接受的被违反不变量列表 `invariants[]` + `bug`/`tlaId`。`scripts/formal.mjs` 与 release-gate 读取它。 |
| `toolchain.lock.json` | 工具链锁：tla2tools v1.8.0、jar SHA-256、下载 URL、缓存位置、Java ≥ 11、TLC 参数、WSL 发行版策略、产物策略。 |
| `wsl-fetch-tla2tools.sh` | 在 WSL/Linux 内下载并校验 jar（GitHub release 直链优先；失败回退 nightly 镜像，但仅接受同一 SHA-256）。由 `scripts/formal.mjs` 调用。 |
| `out/`（生成物，`out/.gitignore` 忽略） | `summary.json`、`<id>.log`（完整 TLC 输出）；发布时作为证据复制/保存，**不入库**；jar 也不入库。 |
| `../scripts/formal.mjs` | 运行器：探测 Java/WSL、获取并校验 jar、依次运行 5 个 cfg、解析 TLC 输出（不只看退出码）、写日志与 `summary.json`、打印摘要。 |

> 规格 §7.6.2 早期草案提到的 `formal/run-tlc.mjs`/`fetch-tla2tools.mjs` 已合并为 `scripts/formal.mjs` + `formal/wsl-fetch-tla2tools.sh`；行为（WSL 默认发行版、`TLA_WSL_DISTRO`、持久缓存、SHA、`-noGenerateSpecTE -cleanup -workers 2 -metadir` 仓库外、`summary.json`）完全按 §7.6.2 实现。

---

## 2. 运行方法

```powershell
# 全量：2 正 + 3 负；约 40–50 秒（本机 WSL 实测；ConcurrentCommit 正对照 ~20–28 s）
node scripts/formal.mjs
# 开发时只跑某项（写 partial=true 的 summary；release-gate 必须要求 partial=false）
node scripts/formal.mjs --only=neg-no-cas
```

- 退出码：`0` 全部符合预期；`1` 有对照不符合预期；`2` 工具链/下载/校验失败（仍写 `ok:false` 的 `summary.json`）。
- **Java 选择**：`TLA_JAVA_HOME`（或 PATH 上 `java`）≥ 11 时本机直跑；否则 Windows 走 WSL（默认发行版，或 `TLA_WSL_DISTRO`；启动前 `wsl -l -q` 校验，**不硬编码 `Ubuntu`/`-d Ubuntu`**）。本机 Windows PATH 仅 JRE 1.8.0_511，因此自动走 WSL。
- **WSL 实测环境**：默认发行版 `Ubuntu-26.04`，OpenJDK `25.0.5.1`（`openjdk version "25.0.5.1" 2026-11-17`）。
- **jar 缓存**：WSL 内 `~/.cache/tla2tools/tla2tools-v1.8.0.jar`（持久；**不写 `/tmp`**、不入库）。覆盖：`TLA2TOOLS_JAR`（jar 路径）、`TLA_CACHE_DIR`（缓存目录）、`TLA2TOOLS_URL` / `TLA2TOOLS_MIRROR_URL`（URL）。**SHA-256 不符即失败，不静默**：
  `660e7b331afbf57249801377f8352d12d953c838bf94e1dedd6b4c42bc6766c8`（tla2tools v1.8.0 "The Clarke"，4,515,185 bytes）。
- **下载策略**：主 URL = GitHub v1.8.0 release 直链 `https://github.com/tlaplus/tlaplus/releases/download/v1.8.0/tla2tools.jar`，重试 3 次；仍失败才回退 `https://nightly.tlapl.us/dist/tla2tools.jar`（3 次），**仅当 SHA-256 等于 pin 才接受**。可信锚点是 SHA 而不是 URL；2026-12-30 两者为同一构建（`docs/research/dsh-host-notes.md` §5.2）。实测本机到 GitHub 直链很慢：先超时、重试后成功下载并通过 SHA 校验；镜像回退未实际用到（其脚本路径同样校验 SHA）。
- **TLC 调用**（每个 cfg 一次，独立 `-metadir` 临时目录在仓库外 `~/.cache/tla2tools/meta/run.XXXXXX`，运行后删除）：  
  `java -cp <jar> tlc2.TLC -workers 2 -noGenerateSpecTE -cleanup -metadir <tmp> -config <cfg> <tla>`  
  `-workers` 可用 `TLA_WORKERS` 覆盖（默认 2）；单 cfg 超时 `TLA_TIMEOUT_MS`（默认 300000ms）。`CHECK_DEADLOCK FALSE` 写在 cfg 中：模型存在合法终止/卡死状态（completed、tamper 后无法推进、崩溃后等待人工），**只主张安全性，不主张无死锁/活性**。
- **TLC 实测版本**：`TLC2 Version 2026.12.27.014309 (rev: 52a6ba2)`（tla2tools 1.8.0 内置；TLC 版本号格式与旧版 2.x 不同，`summary.json` 记录原始串）。
- **输出**：`formal/out/summary.json`、`formal/out/StageMachine.log`、`formal/out/ConcurrentCommit.log`、`formal/out/neg-skip-gate.log`、`formal/out/neg-no-cas.log`、`formal/out/neg-ttl-breaks-live.log`。
- **判定（不只看退出码）**：
  - 正对照：`exit code == 0` **且**日志含 `No error has been found` **且**没有 invariant violation / parse error / 超时 → `status:"passed"`；否则 `failed`。
  - 负对照：`exit code != 0` **且**日志匹配 `Error: Invariant <Name> is violated` **且** `<Name>` ∈ `expectations.json` 该负对照的 `invariants[]` → `status:"failed-as-expected"`；若 TLC 干净通过 → `unexpected-pass`；若 parse error/超时/违反了别的不变量 → `unexpected-failure`。任一不符 → `ok=false`、退出 1。
- **`summary.json`（schemaVersion 1，供 `release-gate` 解析）** 关键字段：
  - `ok`（bool）、`partial`（bool；`--only` 时为 true）、`counts.{positive,positivePassed,negative,negativeFailedAsExpected}`；
  - `tool.{tla2toolsVersion, jarSha256, jarSha256Expected, jarPath, tlcVersion, javaVersion, workers, execution:{mode,wslDistro,platform,node}}`；
  - `positive[]` / `negative[]`：每项 `{id, kind, tla, cfg, bug?, tlaId?, expected, expectedInvariants?, status, exitCode, timedOut, statesGenerated, distinctStates, statesLeftOnQueue, depth, violatedInvariant, errorLine, durationMs, log}`。  
  **G3 通过条件**：`ok === true && partial === false && counts.positivePassed === 2 && counts.negativeFailedAsExpected === 3`（且每项 `status` 分别为 `passed` / `failed-as-expected`）。只跑 TLC 冒烟不算通过；`release-gate` 还应保存 `formal/out/*.log`；CI 托管 TLC 后续再加（§7.6.2/§7.7）。

---

## 3. 本次真实运行结果（2026-12-30）

命令：`node scripts/formal.mjs`（Windows Node v24.16.0 → WSL 默认发行版 `Ubuntu-26.04`；OpenJDK 25.0.5.1；jar `/home/godfather/.cache/tla2tools/tla2tools-v1.8.0.jar`，SHA-256 = pin；TLC `2026.12.27.014309 (rev 52a6ba2)`；`-workers 2`）。

| 对照 | 规约 / cfg | 预期 | 实际 exit | states generated / distinct | depth | 被违反不变量 | 判定 | 耗时 |
|---|---|---|---|---|---|---|---|---|
| 正 `StageMachine` | `StageMachine.tla` / `StageMachine.cfg` | pass | 0 | 211,147 / 82,110 | 25 | —（`No error has been found`） | passed | ~4–10 s |
| 正 `ConcurrentCommit` | `ConcurrentCommit.tla` / `ConcurrentCommit.cfg` | pass | 0 | 1,936,672 / 718,560 | 49 | —（`No error has been found`） | passed | ~17–28 s |
| 负 `neg-skip-gate` | `StageMachine.tla` / `neg/neg-skip-gate.cfg` | fail → TLA-02 | 12 | 35 / 33 | 5 | `TLA02_GateBeforeAdvance` | failed-as-expected | ~2–3 s |
| 负 `neg-no-cas` | `ConcurrentCommit.tla` / `neg/neg-no-cas.cfg` | fail → TLA-04 | 12 | 1,365 / 585 | 10 | `TLA04_AtMostOneCommitPerRevision` | failed-as-expected | ~2–3 s |
| 负 `neg-ttl-breaks-live` | `ConcurrentCommit.tla` / `neg/neg-ttl-breaks-live.cfg` | fail → TLA-04 | 12 | 6,792 / 2,531 | 14 | `TLA04_LockMutualExclusion` | failed-as-expected | ~2–3 s |

`summary.json`（本次，BL-2 同步后）：`ok=true`、`partial=false`、`counts={positive:2,positivePassed:2,negative:3,negativeFailedAsExpected:3}`、`tool.jarSha256=660e7b33…6766c8`、`tool.tlcVersion="2026.12.27.014309 (rev 52a6ba2)"`、`tool.javaVersion="openjdk version \"25.0.5.1\" 2026-11-17"`、`tool.execution.mode="wsl"`、`wslDistro="default"`。完整内容见 `formal/out/summary.json`（生成物）。常量：StageMachine `N=7, MaxRev=12`；ConcurrentCommit `Writers=3, Stages=2, MaxRev=6, NumReqs=1`。

> 复跑说明：正对照的状态数/depth 是确定的（同一 jar/常量下）；负对照一旦发现首个违例即停止，`-workers 2` 下并行搜索顺序会使 `states generated/distinct` 有小幅波动（例如 `neg-skip-gate` 多次运行在 33–38 distinct 之间、`neg-ttl-breaks-live` 在 2,169–2,531 distinct 之间），但 `exit 12`、被违反的不变量和 depth 稳定（`neg-ttl-breaks-live` 恒为 `TLA04_LockMutualExclusion`、depth 14）。另以 `TLA_WSL_DISTRO=Ubuntu-26.04` 完整跑过一次（旧版模型），同样 `ok=true`（`tool.execution.wslDistro="Ubuntu-26.04"`）；默认发行版路径（不传 `-d`）与显式发行版路径均已实测。

真实 TLC 输出关键行（摘自 `formal/out/*.log`）：

```text
# StageMachine.log
Model checking completed. No error has been found.
211147 states generated, 82110 distinct states found, 0 states left on queue.
The depth of the complete state graph search is 25.
# ConcurrentCommit.log
Model checking completed. No error has been found.
1936672 states generated, 718560 distinct states found, 0 states left on queue.
The depth of the complete state graph search is 49.
# neg-skip-gate.log
Error: Invariant TLA02_GateBeforeAdvance is violated.
35 states generated, 33 distinct states found, 17 states left on queue.
# neg-no-cas.log
Error: Invariant TLA04_AtMostOneCommitPerRevision is violated.
1365 states generated, 585 distinct states found, 225 states left on queue.
# neg-ttl-breaks-live.log
Error: Invariant TLA04_LockMutualExclusion is violated.
6792 states generated, 2531 distinct states found, 711 states left on queue.
```

说明：TLC 在正对照末尾打印的 “Estimates of the probability that TLC did not check all reachable states because two distinct states had the same fingerprint …” 是 TLC 对指纹碰撞概率的常规估计，不是提前停止；本次正对照估计值约为 StageMachine `5.7E-10`/`2.5E-10`、ConcurrentCommit `4.7E-8`/`1.0E-8`，两次均 `states left on queue = 0`（状态图完整探索）。

**可达性 sanity 检查**（开发期一次性反例检查，不在正式套件内；用临时不变量“某事件尚未发生”作反例，TLC 报其被违反即证明该事件可达）：

- `NotCompleted`（`runState /= "completed"` / `status /= "completed"`）在两个正模型均被违反：StageMachine 16,433 generated / 8,515 distinct；BL-2 同步后的 ConcurrentCommit 26,464 / 10,175（depth 18）→ **completed 可达**，TLA-03/TLA-05 完成态不变量不是空真。
- BL-2 新机制在正模型中的可达性（`Writers=3, Stages=2, MaxRev=6`）：`NotAbandoned`（`lastTakeover.kind /= "abandoned"`）被违反（4,920 / 1,804，depth 13）→ **过期观察下 `AbandonTakeover` 确实发生**；`NotRenamed` 被违反（843 / 376，depth 9）→ claim 下重读后 `TakeoverCommit` 确实发生；`NoStuckClaim` 被违反（863 / 386，depth 9）→ claim holder 崩溃留下陈旧 claim 的状态可达。`TLA04_AbandonOnStaleObservation` / `TLA04_TakeoverOnlyObservedDeadToken` / `TLA04_StaleClaimNotBroken` 因此非空真。
- 租约丢失可观察性：在 `Bug="ttl-breaks-live"` 下用 `NoLeaseLost`（`∀w: ¬leaseLost[w]`）作反例，被违反（9,372 / 3,506，depth 15）→ 不安全抢占后旧持有者 `DetectLeaseLost` 触发。
- 开发中不变量/可达性检查确实抓到过建模缺陷：`confirmReq' = confirmReq \/ …` 的优先级导致未约束；requirement-only reconfirm 后 `planSubj` 合法变化导致旧不变量误报；`PublishWriteState` 未要求先 seal 被 `TLA05_UncommittedArtifactsNotRecorded` 抓住；BL-2 同步时 `AbandonTakeover` 的 `UNCHANGED` 误列 `lastTakeover` 使该动作不可达（被 `NotAbandoned` 可达性检查发现并修复，否则 `TLA04_AbandonOnStaleObservation` 会空真）。说明不变量有实际约束力，不是恒真检查。

---

## 4. 模型与抽象

### 4.1 `StageMachine.tla`（TLA-01/02/03/06/07）

**阶段序列（N=7，线性、每个阶段一次一个 current）**：

| idx | 阶段（模型名） | kind | 说明 |
|---|---|---|---|
| 1 | ConfirmRequirement | approval / gate `requirement` | approve → 记录并前进；reject → **stay**（阶段仍 current） |
| 2 | Plan | work | 需确定性 gate 通过才能 Submit 前进 |
| 3 | ConfirmPlan | approval / gate `plan` | approve → 前进；reject → **reopen 到 Plan（2）** |
| 4 | Render | render | 确定性 gate；前进时选择新的 `candidateHash`（C0/C1） |
| 5 | Verify | verify | 确定性 gate；通过后进入最终审批 |
| 6 | ApproveFinal | approval / gate `final` | approve 且发布前置成立 → **直接 completed（+1，单一 `publishCommit`）**；approve 但前置不成立 → **approve-only 降级（+1，current=publish，active）**；reject → **reopen 到 Render（4）** |
| 7 | Publish | publish | 只在降级后 current；`RetryPublish` 成功 → completed（再 +1），失败 → 记录失败（再 +1，仍 current） |

- 折叠/抽象：内置流程的 `intake/extract/corpus/draft` 工作阶段折叠进 `plan`/`render` 段（审批门、顺序、重开与发布语义不受影响）；final reject 重开到 render 段（对应规格“重开 draft..publish、重新生成 50_final”）；`requirement` reject 的 stay、`plan`/`final` reject 的 reopen 保留。
- **不建模**：`policy:'auto'`/无人工 final 的 waived 发布路径（三套内置流程都含人工 final 门；自定义免审批发布由确定性测试覆盖，见 §6）；精确的 `onReject` 目标名 `draft` 与 `plan` 内部工作步骤。
- 变量：`runState`、`current`、`stageStatus`、`gatesPassed`、`revision`、`reqSubj`/`planSubj`/`candidateHash`/`approvedFinalHash`、`reqApproved`/`planApproved`/`finalApproved`/`changeApprovedAt`、`confirmReq`/`confirmPlan`/`reconfirm`、`pendingQuestion`、`evidenceRev`/`evidenceSealed`、`deliverableHash`、`acceptanceRecorded`、`publishCommits`、`lastCommit`（提交监视器，记录 kind/from/to/revision/gate/decision/askedHash/askedRevision/subjectAtCommit/gateOK/reconfirmBefore/reconfirmAfter/approvalsAdded/candidateAtCommit）、`tampered`/`tamperCurrent`/`tamperDone`、`reconfirmCurrent`/`reconfirmDone`（ghost）。`MaxRev=12` 限定 revision 上界（所有提交动作 `revision < MaxRev`）。
- **动作**：`PassGate(i)`（work/render/verify 的确定性检查通过）、`Submit(np,nc)`（work/render/verify 的 `materials_submit`；失败记录/成功推进）、`Revise(r)`（关键需求字段修订；触发 reconfirm）、`GapMajor`（新增未接受的 major/blocking 缺口 → reconfirm plan）、`AskApproval`（锁内构建问题：记录 gate/stage/askedHash/askedRevision，**不改 revision、不写记录**）、`ApproveStale`（回答期间 revision/subject/阶段/重确认姿态变化 → 丢问题、不记录、不推进、不改 revision）、`ApproveChange(dec)`、`ApproveRequirement(dec)`、`ApprovePlan(dec)`、`ApproveFinal(dec, pr)`、`RetryPublish`、`TamperSource`（环境改来源/manifest）、`ChangeCandidate`（环境在审批期间改候选）。
- **审批两段式（TLA-06）**：`AskApproval` 在锁内把 `askedHash`（提问时 subject 的抽象哈希）与 `askedRevision` 记入问题；锁外等待人类回答（`dec` 是环境非确定选择）；`Approve*` 提交前重新校验 `askedRevision = revision`、当前阶段/重确认姿态、`askedHash = SubjectOf(stage)`。任一不符只能走 `ApproveStale`：**不写 approve 记录、不推进、不增 revision**。`ChangeCandidate` 使 approved final 问题失效；`Revise`/`GapMajor` 改变 revision（并使旧问题失效）。
- **T8/T8a/T9/T10 的编码**（`lastCommit` 监视器 + 不变量）：
  - 正常（`publish-normal`）：`fromCurrent=FinalIdx(6) → toCurrent=PublishIdx(7)=completed`、`fromRevision+1=toRevision=revision`、`approvalsAdded=1`；`current` 在 completed 时为 `PublishIdx`（不引入“中间 publish state”）；`evidenceSealed=TRUE` 且 `evidenceRev=revision`；`deliverableHash=candidateHash=approvedFinalHash`；`publishCommits=1`。
  - 降级（`approve-only`）：`from=6 → to=7`、`revision+1`、`runState=active`、`deliverableHash="none"`、`publishCommits=0`、`approvalsAdded=1`、`approvedFinalHash=candidateAtCommit`。
  - 重试成功（`publish-retry`）：`from=to=PublishIdx`、`revision+1`、`runState=completed`、`approvalsAdded=0`、`questionHash="none"`；不重复记录批准。
  - 重试失败（`publish-retry-fail`）：`from=to=PublishIdx`、`revision+1`、仍 active、未发布、`approvalsAdded=0`。
  - 因此正常路径**一个** state 提交（+1）；失败降级路径**两次**提交（approve-only + retry，总 +2）；任何时刻只有一个 publish 事务。`TLA03_SinglePublishTransaction` 在 completed 时断言 last commit 必为 `publish-normal` 或 `publish-retry`，且 `fromRevision+1=revision → toRevision`、`evidenceRev=revision`、`publishCommits=1`。
- **失败尝试也消耗 revision**：`Submit` 在 gate 未过、或来源被改（`tampered`）时提交 `submit-fail`（`revision+1`、`evidenceRev=revision+1`、`sealed=FALSE`、不改 `current`/`stageStatus`/`gatesPassed`）；只有成功推进才改 `current` 且 `toCurrent=fromCurrent+1`。
- **来源冻结（TLA-01）**：`TamperSource` 记录篡改时的 `tamperCurrent`/`tamperDone`；此后 `Submit` 只能记录 `submit-fail`，`RetryPublish` 只能记录保留批准上的失败，`AskApproval`/`Revise`/`GapMajor`/`PassGate`/`ChangeCandidate` 被禁用，`Approve*` 要求 `~tampered`；不变量 `TLA01_ManifestFrozen`：`tampered ⇒ runState="active" ∧ current=tamperCurrent ∧ DoneStages=tamperDone`。冻结清单自身是不可变参照（没有动作修改它）；篡改后的来源在模型中没有恢复路径。
- **reconfirm（TLA-07）**：`Revise` 时若 `confirmReq` 为真：`reconfirm := reconfirm ∪ {"requirement"} ∪ (confirmPlan ? {"plan"} : {})`，`confirmReq/confirmPlan` 失效；`GapMajor` 在 `confirmPlan` 为真时 `reconfirm := reconfirm ∪ {"plan"}`；`reconfirm ≠ {}` 时：`Submit` 不启用、`Approve*` 仅允许 gate=`change`、`RetryPublish` 不启用，`ChangeCandidate`/`AskApproval(change)` 仍可发生；`Approve(change, approve)` 清空 `reconfirm` 并把 `reconfirm` 覆盖的 confirmation 置回真：`confirmReq' = confirmReq ∨ "requirement" ∈ reconfirm`、`confirmPlan' = confirmPlan ∨ "plan" ∈ reconfirm`；`Approve(change, reject)` 保持 `reconfirm` 不变（`TLA07_ChangeRejectKeepsReconfirm`）。
- **ghost 监视器说明**：`lastCommit` 记录最近一次提交的“前/后”信息（当前状态里保存）；不变量用 `lastCommit.kind ⇒ …` 表述动作级安全性质。`reconfirmCurrent`/`reconfirmDone` 是 reconfirm 置位时的阶段快照，用来表达“reconfirm 期间阶段/完成集合不变化”。`tamperCurrent`/`tamperDone` 同理。它们是规范级历史变量，不是实现状态文件字段；实现对应物是 `state.revision` CAS + 单事务提交 + 事件审计（由确定性测试核对）。

### 4.2 `ConcurrentCommit.tla`（TLA-04/05）

> **BL-2 同步（storage-core 的 `src/lock.js` takeover claim 协议）**：旧版 `Takeover(w)` 在同一个原子动作里检查 `¬alive[lockOwner]` 并直接接管，未建模“观察到死 owner → rename 前锁已被清掉并被新持有者 N 取得”的过期观察窗口，比实现更强。现模型按实现拆成 **观察 → 原子 claim → claim 下重读当前 owner → 仅当仍是所观察到的死 token 才 rename-quarantine，否则放弃**，并加入“陈旧 claim 不自动打破”与“lease lost 可观察”。`Writers=3` 使 BL-2 窗口（死持有者 A、新持有者 N、慢的过期观察者 C）真正可达；`TLA04_AbandonOnStaleObservation` / `TLA04_TakeoverOnlyObservedDeadToken` / `TLA04_StaleClaimNotBroken` 均有实际可达性（§3）。

**阶段 1 — 并发写者（`Writers=3`）、锁目录协议、takeover claim 与 revision CAS**（`Stages=2`：`stage` 成功推进次数上界；`MaxRev=6`；`NumReqs=1`）：

- 写者：`ReadSnapshot(w)`（锁外快照，`stage < Stages ∧ rev < MaxRev`）→ `AcquireStart(w)`（`mkdir(lockDir)` 成功、`owner.json` 正在写：`lockOwner=w`、`ownerRecord="half"`、`wInHalf={w}`、`lockToken'=lockToken+1`（新 token）、清 `observed[w]`、`leaseLost[w]=FALSE`）→ `AcquireFinish(w)`（写入完成并进入临界区：`inCS=inCS∪{w}`、`ownerRecord="valid"`）→ `Commit(w)` → `Release(w)`（释放：`inCS` 移除、`lockOwner=0`、`ownerRecord="none"`、`snapshot/outcome` 复位，可重新读取）。
- **观察** `ObserveOwner(w)`：有快照的等待者在 grace 等待中读到**合法且可证明死亡**的 owner 记录（`ownerRecord="valid" ∧ lockOwner≠0 ∧ lockOwner≠w ∧ ¬alive[lockOwner]`），记住 `observed[w]={token: lockToken, owner: lockOwner}`。该观察之后可能**过期**：别的等待者清掉死锁后，新持有者 N 取得了锁（token 改变、alive）。
- **原子 claim** `Claim(w)`：`claimHolder` 是单值，`Claim` 仅当 `claimHolder=0` 时启用（抽象 `mkdir <lockDir>.takeover`；`EEXIST = claim-busy` → 退避、无状态改变）。只有 claim holder 能 rename；正常获取锁**不**需要 claim（新持有者 N 可在慢等待者仍持过期观察/claim 时取得空闲锁——这正是 BL-2 窗口）。
- **claim 下重读并接管** `TakeoverCommit(w)`：仅当 `claimHolder=w` 且重读**当前** owner 仍满足 `TakeoverRereadMatches(w)`（合法记录、与 `observed[w]` 同 token、同 owner、仍死亡）时才 rename-quarantine：`lockOwner=0`、`ownerRecord="none"`、释放 claim。ghost `lastTakeover` 记录决策时看到的 observed/current token、owner、是否 valid、是否 alive、是否持 claim。
- **过期观察则放弃** `AbandonTakeover(w)`：claim 持有者重读发现当前 owner **存活 / 已变化（token 不同）/ 半写 / 缺失**（即 `¬TakeoverRereadMatches(w)`）→ **不 rename**、仅释放 claim 并清 `observed[w]`。因此新持有者 N 的锁不会被慢的过期观察者移走。`TLA04_AbandonOnStaleObservation` 断言“abandoned 时当前状态确实不满足接管条件”；`TLA04_TakeoverOnlyClaimHolder`/`TLA04_TakeoverOnlyObservedDeadToken` 断言“renamed 只发生在持 claim 且仍是所观察死 token 时”。
- **陈旧 claim 不自动打破**：`Crash(w)` 若 `claimHolder=w`，`claimHolder` 保持为 w 且 `stuckClaim'=w`（ghost）；没有任何动作能在持有者死亡后清 claim/重新 claim（`Claim` 要求 `claimHolder=0`，`TakeoverCommit`/`AbandonTakeover` 要求 `alive[w]`）。`TLA04_StaleClaimNotBroken`：`stuckClaim≠0 ⇒ claimHolder=stuckClaim ∧ ¬alive[stuckClaim]`。正常获取空闲锁不需要 claim，不会因陈旧 claim 阻塞；死锁 + 陈旧 claim 只能 `LOCK_TIMEOUT`/人工删除（与 `src/lock.js` 一致，安全优先于可用）。
- **lease lost 可观察**：`DetectLeaseLost(w)` 在 `w∈inCS` 但 `¬(lockOwner=w ∧ ownerRecord="valid")` 时置 `leaseLost[w]=TRUE`（心跳/`assertOwned` 发现 token 丢失）；`Commit`/`Release` 要求 `OwnsLock(w) == lockOwner=w ∧ ownerRecord="valid" ∧ ¬leaseLost[w]`（提交前 `assertOwned`）；失去租约的写者只能 `AbandonCS(w)` 退出临界区、不能写。`TLA04_InCSNotLost`（正模型 CS 中不丢租约）与 `TLA04_LeaseLossObservable`（`leaseLost[w] ⇒ ¬(lockOwner=w ∧ ownerRecord="valid")`）。正模型中 `leaseLost` 永不置真（安全侧）；负对照下 `DetectLeaseLost` 可触发（可达性检查 `NoLeaseLost` 被违反）。
- `Crash(w)`：进程停在任意状态；若在 CS 则移出 `inCS`，若持锁则锁记录保留（valid 或 half）；dead valid owner 只能经 claim 协议接管；dead half 锁卡住（`ObserveOwner`/`TakeoverRereadMatches` 要求 valid）；dead claim holder 使 claim 卡住（安全侧）。
- `Commit(w)`：每次持锁/快照至多一次尝试（`outcome[w]="none"`），且要求 `OwnsLock(w)`。正确路径：`rev = SnapRev(w) ∧ stage < Stages` 才写（`rev'=rev+1`、`stage'=stage+1`、`commitLog += [writer, baseRev=rev, newRev=rev+1, advanced=TRUE, fenced=TRUE]`、`outcome="committed"`）；否则只 `outcome="stale"`，**不写任何状态**。`CommitFenced` 校验日志中 `fenced=TRUE`。
- 负对照 `Bug="no-cas"`：忽略 `rev = SnapRev(w)` 条件，直接按快照写 `rev'=SnapRev(w)+1`、`stage'=SnapStage(w)+1`、`fenced=FALSE` 并追加日志 → 旧快照覆盖新状态，两条提交可从同一 `baseRev` 生效。锁/claim 协议保持正确。
- 负对照 `Bug="ttl-breaks-live"`：`UnsafeStaleTakeover(w)` 恢复旧的不安全接管——等待者凭（可能过期的）死亡观察，**不持 claim、不在 claim 下重读当前 owner**，直接 rename/抢占**当前**锁目录并写入自己的 owner 记录、进入临界区；仅在“当前 owner 已不是所观察的死 token”（存活/变化/半写/缺失，`¬TakeoverRereadMatches(w)`）时启用。它可移走新持有者 N（存活、在 CS）的锁；N 仍在 `inCS`，抢占者也被加入 → 双持有/互斥破坏。这既抽象了旧 TTL/heartbeat 凭过期信息破活锁的语义，**也正是 BL-2 的 stale-observation TOCTOU 反例**（trace 见 §6）。

**阶段 2 — 引擎单写者事务（仅当 `Quiescent == stage=Stages ∧ lockOwner=0 ∧ inCS={} ∧ wInHalf={} ∧ claimHolder=0`）**：

- 普通提交：`BeginCommit(rq)`（写 journal：`present=TRUE, kind="commit", targetRev=rev+1, newStage=stage, newApproval=approval, reqId`）→ `WriteCommitState`（**唯一提交点**：`rev=targetRev`、`stage=newStage`、`approval=newApproval`，追加 `commitLog[advanced=FALSE, fenced=TRUE]`）→ `FinishCommit`（`evidenceRev=rev`、`sealed=FALSE`、`idem[rq]="done"`、删 journal）。`RecoverCommit`：`rev < targetRev` → rollback 删 journal（状态不变）；`rev ≥ targetRev` → roll-forward（state 权威；`evidenceRev=rev`、`sealed=FALSE`、补 `idem`、删 journal）。
- 发布事务（单一 `publishCommit`）：`PublishBegin(mode)`（`mode="normal"` 要求 `~approval`；`"retry"` 要求 `approval`；`tmp="ready"`）→ `PublishJournal(rq)`（`kind="publish", targetRev=rev+1, newStage=stage, newApproval=TRUE`）→ `PublishRename(ok)`（`tmp→dest`：`dest="valid"` 或 `"bad"`；`destEverValid` 只在 valid 时置真）→ `PublishSeal`（`evidenceRev=targetRev`、`sealed=TRUE`，**先于 state 写**）→ `PublishWriteState`（要求 `dest="valid" ∧ sealed ∧ evidenceRev=targetRev`；**唯一提交点**：`rev=targetRev`、`stage=newStage`、`approval=TRUE`、`status="completed"`、追加 `publishLog[writer=0, reqId, targetRev]`）→ `PublishFinish`（要求 `dest="valid" ∧ rev=targetRev ∧ sealed ∧ evidenceRev=targetRev`；补 `idem`、删 journal）。整个发布只有一个 journal、一个 state 提交点、一条 `publishLog`。
- 发布恢复：
  - `RecoverPublishForward`（`kind="publish" ∧ dest="valid"`）：无论 state 是否已写，**roll-forward**：seal 到 `targetRev`；若 `rev < targetRev` 则写 state（completed、approval、publishLog+1）；补 `idem`；删 journal；`tmp="none"`。**不把有效发布判失败**。
  - `RecoverPublishRollback`（`kind="publish" ∧ dest≠"valid"`）：bad dest 被隔离（`dest→"absent"`、`quarantineSeen'=TRUE`，**不删除、不完成**）；`dest="absent"` 同理删 tmp/journal；若 `approval=FALSE`（normal 模式）则做**一次** approve-only 提交（`rev=targetRev`、`approval=TRUE`、`status="active"`、`evidenceRev=targetRev`、`sealed=FALSE`、`commitLog += [advanced=FALSE, baseRev=rev, newRev=targetRev]`）；若 `approval=TRUE`（retry 模式）则 **revision 不变**、保留已有批准。之后可由 `PublishBegin("retry")` 重试（总 +2 或 +1）。
  - `LoseJournal`（仅 publish journal 丢失/损坏）→ `orphan=TRUE`；`RecoverOrphanValid`（无 journal、`dest="valid"`、未 completed）→ roll-forward（`rev+1`、completed、`evidenceRev=rev`、sealed、publishLog+1）；`RecoverOrphanNoPublish`（无 journal、dest absent/bad）→ 隔离 bad、不完成、必要时一次 approve-only 提交。
- 幂等（`NumReqs=1`）：`idem[rq]="done"` 后才允许 `Replay(rq)`；`Replay` 只置观测 ghost `replaySeen`，**不改 `rev`/日志**；`BeginCommit`/`PublishJournal` 要求 `rq=0 ∨ idem[rq]="none"`；`FinishCommit`/`PublishFinish`/roll-forward 在状态写之后补 `idem`。`TLA05_IdempotentRetryNoDoubleEffect`：每个 `rq` 在 `commitLog`+`publishLog` 中出现至多一次；`idem[rq]="done"` 或 `rq ∈ replaySeen` ⇒ 恰好一次。
- **不建模（ConcurrentCommit 内）**：写者提交的 `requestId`（`Commit` 的 reqId 固定 0；幂等只对引擎事务 `rq=1` 建模）；“失败尝试消耗 revision”（ConcurrentCommit 的提交都是成功推进或 approve-only；该语义由 StageMachine 的 `submit-fail`/`publish-retry-fail` 与 `TEST-STORE-04` 覆盖）；commit journal 丢失（只建模 publish journal 丢失）；写者与引擎事务并发（阶段 2 在写者静止后开始；控制面并发由阶段 1 的 CAS 覆盖）；`claim.json` 内容/token 校验、claim 释放的 rename+token 复读、Windows rename 幻影成功重检、`breakStaleLock` 公开 API、`LOCK_TIMEOUT` 诊断字段（由 storage-core 的确定性测试 `TEST-STORE-14` 覆盖）；真实 PID/hostname/TTL（`alive` 抽象存活、token 为抽象 Nat、claim 只建模单值 `claimHolder`/`stuckClaim`）。

---

## 5. 不变量清单（TLA-01…07 ↔ 名称 ↔ 含义 ↔ 规格/测试）

> 正对照 cfg 逐条 `INVARIANT` 列出（不用聚合宏，便于 TLC 报告具体名字）。负对照 cfg 只列目标不变量（见 §6）。`TLA-04`/`TLA-05` 同时对应规格 §7.6 表与 §4.3/4.4；确定性测试见 §7.6 表（`TEST-STORE-01…06/10/13/14`、`TEST-GATE-03/05/07/08`、`TEST-PROOF-05/13` 等）。

### TLA-01（StageMachine）
| 不变量 | 含义 |
|---|---|
| `TLA01_UniqueCurrent` | active ⇒ 恰一个 current，前全 done、后全 pending；completed ⇒ `current=PublishIdx`、无 current、全 done。 |
| `TLA01_CurrentMonotonic` | 提交前后 `toCurrent ≤ fromCurrent+1`；仅 `approve-reject-reopen` 使 `toCurrent < fromCurrent`；其余 `toCurrent ≥ fromCurrent`。 |
| `TLA01_ManifestFrozen` | 来源/manifest 被环境改动后（`tampered`），`runState` 仍 active、`current`/done 集合保持在篡改时快照（不再推进/完成）。 |
| `TLA01_RevisionAdvancesPerCommit` | 每次提交 `toRevision = fromRevision+1`。 |
| `TLA01_CompletedIsTerminal` | completed 时 last commit 只能是 `publish-normal`/`publish-retry`（完成不可再被其他提交覆盖）。 |

### TLA-02（StageMachine）
| 不变量 | 含义 |
|---|---|
| `TLA02_GateBeforeAdvance` | `submit-advance` 提交时 `gateOK=TRUE`（确定性 gate 已通过）。**neg-skip-gate 违反此条**。 |
| `TLA02_DoneWorkStagesPassedGate` | 所有 done 的 work/render/verify 阶段都在 `gatesPassed` 中（当前状态可检的 gate 结果；**neg-skip-gate 亦违反**）。 |
| `TLA02_NoSkipForward` | 推进类提交（`submit-advance`/`approve-advance`/`publish-normal`/`approve-only`）`toCurrent = fromCurrent+1`；`publish-retry` `to=from`。 |
| `TLA02_FailureKeepsCurrent` | `submit-fail`/`publish-retry-fail`/`approve-reject-stay`/`change-reject` ⇒ `toCurrent=fromCurrent` 且仍 active。 |
| `TLA02_Ordering` | verify done ⇒ render done；final done ⇒ verify done；completed ⇒ final done ∧ approvedFinalHash≠none；publish done ⇒ completed；completed ⇒ last commit ∈ {publish-normal, publish-retry}。 |
| `TLA02_DegradeKeepsPublishCurrent` | `approve-only` ⇒ 6→7、`revision=from+1`、`approvalsAdded=1`、active、未发布、`publishCommits=0`、`approvedFinalHash=candidateAtCommit`、`evidenceRev=revision`。 |
| `TLA02_RetryFailureStaysPublish` | `publish-retry-fail` ⇒ 7→7、`revision=from+1`、active、未发布、`approvalsAdded=0`。 |

### TLA-03（StageMachine）
| 不变量 | 含义 |
|---|---|
| `TLA03_CompletedDeliverableEvidence` | completed ⇒ `deliverableHash=candidateHash=approvedFinalHash ∈ finalApproved`、`evidenceSealed`、`evidenceRev=revision`、`acceptanceRecorded`、publish done。 |
| `TLA03_DeliverableOnlyWhenCompleted` | 有交付物 ⇔ completed（发布前 `deliverables/` 不存在/未记录）。 |
| `TLA03_PublishCommitExactlyOnce` | `publishCommits = (completed ? 1 : 0)`。 |
| `TLA03_SinglePublishTransaction` | completed ⇒ last commit ∈ {publish-normal, publish-retry}、`toRevision=revision`、`fromRevision+1=revision`、`toCurrent=PublishIdx`、`evidenceRev=revision`；`publish-normal` 必自 FinalIdx 且 `approvalsAdded=1`、gate=final、decision=approve；`publish-retry` 必自 PublishIdx 且 `approvalsAdded=0`。 |
| `TLA03_RetryDoesNotRepeatApproval` | `publish-retry` ⇒ from=to=PublishIdx、`approvalsAdded=0`、`revision=from+1`、`questionHash="none"`、`questionRevision=0`（复用旧批准，不追加批准记录）。 |

### TLA-04（ConcurrentCommit）
| 不变量 | 含义 |
|---|---|
| `TLA04_LockMutualExclusion` | `|inCS| ≤ 1`（同一时刻至多一个写者在临界区）。**neg-ttl-breaks-live 违反此条**。 |
| `TLA04_InCSOwnsLock` | `w ∈ inCS ⇒ lockOwner=w`。**neg-ttl-breaks-live 亦违反**。 |
| `TLA04_InCSAliveValid` | `w ∈ inCS ⇒ alive[w] ∧ ownerRecord="valid"`。 |
| `TLA04_InCSNotLost` | `w ∈ inCS ⇒ ¬leaseLost[w]`（正模型：在临界区中的写者不会丢失租约；负对照中旧持有者被抢后 `DetectLeaseLost` 置真）。 |
| `TLA04_LeaseLossObservable` | `leaseLost[w] ⇒ ¬(lockOwner=w ∧ ownerRecord="valid")`（租约丢失只在确实不再拥有锁时被标记；`DetectLeaseLost`/心跳/`assertOwned` 可观察）。 |
| `TLA04_TakeoverOnlyClaimHolder` | 最近一次 `lastTakeover.kind="renamed"` 时 `claimHeld=TRUE`（只有 claim 持有者在 claim 下执行 rename；正常获得者不持 claim 也能拿空闲锁）。 |
| `TLA04_TakeoverOnlyObservedDeadToken` | `lastTakeover.kind="renamed"` ⇒ 决策时当前记录 `currentRecord="valid"`、`currentToken=observedToken`、`currentOwner=observedOwner`、`currentAlive=FALSE`（**claim 下重读仍是所观察到的死 token 才 rename**）。 |
| `TLA04_AbandonOnStaleObservation` | `lastTakeover.kind="abandoned"` ⇒ 决策时当前状态**不**满足接管条件（存活 / token 变化 / 半写 / 缺失；**过期观察 → 放弃、不 rename**）。配合上一条覆盖 BL-2 的两种分支。 |
| `TLA04_StaleClaimNotBroken` | `stuckClaim≠0 ⇒ claimHolder=stuckClaim ∧ ¬alive[stuckClaim]`（claim holder 崩溃后 claim 保持、不被任何动作自动打破/重新 claim）。 |
| `TLA04_NoUnsafeTakeover` | `lastTakeover.kind≠"unsafe-stale"`（正模型中不存在不经 claim/重读的抢占；仅 `Bug="ttl-breaks-live"` 启用 `UnsafeStaleTakeover`）。 |
| `TLA04_CommitFenced` | `commitLog` 中每条提交的 `fenced=TRUE`（提交时锁 token 仍属己且 revision 匹配；no-cas bug 下为 FALSE）。 |
| `TLA04_AtMostOneCommitPerRevision` | 每个 `baseRev` 在 `commitLog` 中至多出现一次（同 base 至多一个提交生效）。**neg-no-cas 违反此条**。 |
| `TLA04_NoDoubleAdvance` | `stage = |{commitLog entries with advanced=TRUE}|`（不会双推/丢更新）。**neg-no-cas 亦违反**。 |
| `TLA04_StaleWriterRejected` | 写者 `outcome="stale"` ⇒ `snapshot.present ∧ snapshot.rev < rev` 且该写者没有从该快照 base 提交过（旧 revision 不改状态且被拒）。 |

### TLA-05（ConcurrentCommit）
| 不变量 | 含义 |
|---|---|
| `TLA05_CrashKeepsLastCommit` | 有 journal 时 `rev ∈ {targetRev-1, targetRev}`（state 要么还是旧提交，要么已是 journal 目标；恢复只 rollback 或 roll-forward）。 |
| `TLA05_RevisionAccounting` | `rev = 1 + |commitLog| + |publishLog|`（每次 state 写入恰好计一次；重放不增 revision）。 |
| `TLA05_PublishRollForward` | `dest="valid" ∧ 无 journal ∧ ~orphan ⇒ completed ∧ approval ∧ |publishLog|=1`（有效发布不会被判失败/丢弃）。 |
| `TLA05_ValidPublishNotDiscarded` | 一旦 `dest` 变为 valid（`destEverValid`），`dest` 永远是 valid（恢复不会把它移走/判失败）。 |
| `TLA05_SinglePublishStateWrite` | `|publishLog| = (completed ? 1 : 0)`（单一发布 state 写入）。 |
| `TLA05_UncommittedArtifactsNotRecorded` | completed ⇒ `dest="valid" ∧ approval ∧ sealed ∧ evidenceRev=rev ∧ |publishLog|=1`；`dest≠"valid"` ⇒ 仍 active（未提交产物不被记为完成，失败/回滚不标 completed）。 |
| `TLA05_EvidenceConsistent` | completed ⇒ `sealed ∧ evidenceRev=rev`；`evidenceRev ≤ rev+1`；`sealed ⇒ evidenceRev ≥ rev`（发布 seal 先于 state 写，state 写后证据与 revision 对齐）。 |
| `TLA05_IdempotentRetryNoDoubleEffect` | 每个 requestId 至多一个生效日志条目；`idem[rq]="done"` 或 `rq ∈ replaySeen` ⇒ 恰好一个（重试/重放不双推、不增 revision）。 |

### TLA-06（StageMachine）
| 不变量 | 含义 |
|---|---|
| `TLA06_ApprovalOnlyByRecordedApprove` | requirement done ⇒ `reqApproved≠{}`；plan done ⇒ `planApproved≠{}`；final done ⇒ `finalApproved≠{} ∧ approvedFinalHash∈finalApproved`。 |
| `TLA06_ConfirmationsBoundToApproval` | `confirmReq` 必须由 requirement 同意记录（`reqSubj ∈ reqApproved`）或绑定该 `reqSubj` 的 change 同意（`changeApprovedAt[1]=reqSubj`）支撑；`confirmPlan` 由 plan 同意记录或当前 `(reqSubj, planSubj)` 的 change 同意支撑；确认有效 ⇒ 对应阶段 done。 |
| `TLA06_ApprovalCommitBoundToSubjectRevision` | `approve-advance`/`change-approve`/`publish-normal`/`approve-only` 提交：`questionRevision = fromRevision` 且 `questionHash = subjectAtCommit`（回答必须针对当前 revision 与当前 subject）。 |
| `TLA06_ApprovedSubjectRecorded` | 批准提交记录的 `subjectAtCommit` 已进入对应批准集合（req/plan/final `finalApproved`、change `changeApprovedAt`；publish/approve-only 使 `approvedFinalHash=subjectAtCommit∈finalApproved`）。 |
| `TLA06_SubmitCannotAdvanceApproval` | `submit-advance` 的 fromCurrent 只能是 work/render/verify 阶段（Submit 不能推进 approval/publish）。 |
| `TLA06_FinalApprovalState` | `approvedFinalHash≠"none" ⇒ ∈ finalApproved`；final done ⇒ `approvedFinalHash≠"none"`；completed ⇒ `approvedFinalHash=candidateHash`。 |

### TLA-07（StageMachine）
| 不变量 | 含义 |
|---|---|
| `TLA07_ReconfirmBlocksAdvance` | `reconfirm≠{}` ⇒ active、`current=reconfirmCurrent`、done 集合=`reconfirmDone`（重确认期间无任何阶段推进/完成集合变化）。 |
| `TLA07_ReconfirmClearedOnlyByApprove` | `reconfirmBefore≠{} ∧ reconfirmAfter={}` ⇒ last commit 必为 `change-approve` 且 decision=approve。 |
| `TLA07_ChangeRejectKeepsReconfirm` | `change-reject` ⇒ `to=from`、`reconfirmAfter=reconfirmBefore=reconfirm` 且非空（拒绝保持 reconfirm）。 |
| `TLA07_ChangeApproveClears` | `change-approve` ⇒ `reconfirm={}`、`reconfirmBefore≠{}`、`to=from`、decision=approve、subjectAtCommit=`<<reqSubj,planSubj>>`、且 reconfirmBefore 覆盖的 confirmation 已置真。 |
| `TLA07_RejectStaysOrReopens` | requirement reject ⇒ stay（1→1、active、无 reconfirm）；reopen 必为 `ConfirmPlan(3)→Plan(2)` 或 `Final(6)→Render(4)`、`to<from`、active、`current=to`、`DoneStages=1..to-1`、`stageStatus[to]="current"`、无 reconfirm；final reopen 使 `approvedFinalHash="none"`；plan reopen 使 `confirmPlan=FALSE`。 |
| `TLA07_ReopenResetsSuffix` | reopen 后 `to+1..N` 全部 pending。 |
| `TLA07_RejectRecordedInLastCommit` | 所有 reject 类提交的 `decision="reject"`（批准/驳回记录由 `*Approved` 集合与 lastCommit 建模；见 §6 边界）。 |

**对应规格/实现**：TLA-01 ↔ I1/I2/I6、§6.1.2、§4.6；TLA-02 ↔ I2/I3、§6.1.2、§6.4、§4.4.1；TLA-03 ↔ I5、§4.4.2、§6.1.1；TLA-04 ↔ I7、§4.3.3、§4.3.4、§4.4.1；TLA-05 ↔ I8/I11、§4.4、§4.4.2；TLA-06 ↔ I9、§5.9.2、§6.1.1；TLA-07 ↔ I4、§5.9.3、§6.1.3。需求条目：REQ-VERIFY-05/06、REQ-STORE-07/08、REQ-GATE-01…07、REQ-PROOF-01/03。

---

## 6. 负对照（3 个；`formal/neg/` + `expectations.json`）

| 负对照 | 注入的缺陷（仅由 `Bug` 常量控制） | 预期被违反的不变量 | 本次实际（TLC） | 为什么失败 |
|---|---|---|---|---|
| `neg-skip-gate` | `StageMachine.tla`：`Submit` 的 gate 条件改为 `(current ∈ gatesPassed) ∨ (Bug="skip-gate")`，即忽略确定性 gate；`reconfirm`/审批/来源冻结/失败路径均保持正确。 | `TLA02_GateBeforeAdvance`、`TLA02_DoneWorkStagesPassedGate` | exit 12；`Error: Invariant TLA02_GateBeforeAdvance is violated.`；35 generated / 33 distinct；depth 5 | 反例：`AskApproval → ApproveRequirement("approve") → Submit("P0","C0")`（未 `PassGate(2)`）：`current` 2→3、`gatesPassed={}`、`lastCommit.kind="submit-advance"`、`gateOK=FALSE`、`stageStatus[2]="done"`。阶段在 gate 未过时推进 → 违反 TLA-02（`DoneWorkStagesPassedGate` 同时为假）。 |
| `neg-no-cas` | `ConcurrentCommit.tla`：`Commit` 的 `Bug="no-cas"` 分支跳过 `rev = SnapRev(w)` 条件，直接按快照写 `rev'=SnapRev(w)+1`、`stage'=SnapStage(w)+1`、`fenced=FALSE`。锁/takeover claim 协议保持正确。 | `TLA04_AtMostOneCommitPerRevision`、`TLA04_NoDoubleAdvance` | exit 12；`Error: Invariant TLA04_AtMostOneCommitPerRevision is violated.`；1,365 / 585；depth 10 | 反例：W1、W2 都读到 `rev=1` 快照；W1 `AcquireStart→AcquireFinish→Commit→Release` 提交（`rev=2`、`stage=1`）；W2 随后取得锁，**仍用旧快照 rev=1** 提交（no-cas 不重读/不检查）：`rev=2`、`stage=1` 被再次写入；`commitLog` 两条 `baseRev=1 → newRev=2` → 同一 base 两个提交生效（丢更新）；`stage=1` 而 advanced 记录 2 条（`NoDoubleAdvance` 也失败）。 |
| `neg-ttl-breaks-live` | `ConcurrentCommit.tla`：`Bug="ttl-breaks-live"` 启用 `UnsafeStaleTakeover(w)`（旧 TTL/过期观察的不安全接管）：凭（可能过期的）死亡观察，**不持 claim、不在 claim 下重读当前 owner**，直接抢占当前锁目录、写自己的 owner 记录并进入临界区；仅在当前 owner 已非所观察死 token 时启用。正模型的 Observe/Claim/TakeoverCommit/Abandon 保持可用。 | `TLA04_LockMutualExclusion`、`TLA04_InCSOwnsLock`、`TLA04_InCSAliveValid` | exit 12；`Error: Invariant TLA04_LockMutualExclusion is violated.`；6,792 / 2,531；depth 14 | **BL-2 反例**（trace 摘自 `neg-ttl-breaks-live.log`）：W2 `AcquireStart→AcquireFinish` 后 `Crash(2)` → 留下 dead-valid owner W2（token 1）。W1、W3 均 `ObserveOwner` 观察到死 W2（token 1）。W1 `Claim(1)` → `TakeoverCommit(1)`（claim 下重读仍是 W2 死 token 1 → rename-quarantine）→ `AcquireStart(1)`→`AcquireFinish(1)`：W1 成为新持有者 N（`lockOwner=1`、`lockToken=2`、`alive[1]=TRUE`，在 CS）。W3 仍持**过期观察**（`observedToken=1, observedOwner=2`），执行 `UnsafeStaleTakeover(3)`：不持 claim（`claimHeld=FALSE`）、未重读（当前 `currentToken=2≠1`、`currentOwner=1`、`currentAlive=TRUE`），直接抢占 → `lockOwner=3`、`lockToken=3`、`inCS={1,3}`、`ownerRecord="valid"`、`alive=(TRUE,FALSE,TRUE)` → **`TLA04_LockMutualExclusion` 违反**（活持有者 W1 的锁被过期观察者移走，两个写者同时在临界区；`InCSOwnsLock` 对 W1 也为假）。`lastTakeover` 记录：`kind="unsafe-stale", by=3, observedToken=1, currentToken=2, currentOwner=1, currentAlive=TRUE, claimHeld=FALSE`。 |

**负对照配置是“定向”的**：每个 `neg/*.cfg` 只列出目标不变量（避免负对照因其他不变量先被检查而报出非目标名称）；`expectations.json` 列出可接受的目标不变量集合；脚本要求 TLC **非 0 退出且日志中被违反的不变量属于该集合**。若负对照干净通过（`exit 0` + `No error`）→ `unexpected-pass`；若发生 parse error/超时/违反其他不变量 → `unexpected-failure`；两者都会使 `ok=false`、`scripts/formal.mjs` 退出 1。本次三个负对照均以 exit 12（TLC 对不变量违例的退出码）失败，且实际被违反的不变量都在预期集合内。

未设独立负对照的正不变量（审批/发布未批准、reconfirmation、publish 崩溃窗口等）由正模型 + 确定性测试覆盖（§7.6 表：`TEST-GATE-03/07/08`、`TEST-PROOF-05`、`TEST-STORE-13/14`）；若删除/放宽这些正不变量，须补负对照（§7.6）。

---

## 7. 环境假设与威胁模型（**不证明**，按规格 §7.6/§7.7/§4.3.3 如实声明）

1. **「approve 来自真人」是宿主假设**。`Approve*` 的 `dec` 是 TLA 环境非确定选择，代表宿主 `userQuestions` 通道返回的真人回答。TLA **不证明**回答者是人，也不验证通道实现；它证明的是：approval 阶段只能由与阶段/subject 哈希/revision 绑定的已记录 approve 动作推进，`Submit` 不能推进 approval/publish，`reconfirm` 只能由 change approve 清除。模型/worker 伪造回答、Host 被攻陷不在威胁模型内（§7.7 第 1 条）。
2. **锁是协作式互斥，不宣称已有独立 fencing，也不防外部破坏**（ADR-0008 MF-3）。模型把 PID 存活抽象为 `alive[w]`（`ESRCH` 可证明死亡）、claim 抽象为单值 `claimHolder`（原子 `mkdir` 只有一个成功者）、token 抽象为递增 Nat、`owner.json` 的“写入中/合法”抽象为 `"half"`/`"valid"`；`lease lost` 抽象为 `DetectLeaseLost` 置 `leaseLost[w]` + `Commit/Release` 要求 `OwnsLock`。不建模跨主机/网络盘/PID 复用/人工删锁/外部改文件、`claim.json` 内容校验/释放细节、Windows rename 幻影成功重检（由 `TEST-STORE-14` 等确定性测试覆盖）。若锁/claim 被外部删除，revision CAS 仍会拒绝基于旧 rev 的提交，但模型不宣称此时仍保持互斥（§4.3.3 如实边界）。
3. **存储/崩溃模型**：rename 原子可见；进程崩溃 = 停在任意步骤后执行恢复动作。不建模真实断电/内核崩溃；fsync/目录持久性、已提交状态在崩溃后持久作为存储假设（POSIX 依赖 fsync，Windows 断电 best-effort，§4.3.2/§7.7）。`events.jsonl` 审计日志不建模（可落后、按 txId 幂等，非真值）。
4. **发布前置**：`pr` 是一个环境布尔，抽象“目标不存在、clean 检查通过、候选/侧车/追踪/映射/报告哈希与批准 subject 一致、IO 成功”等全部前置的整体；`candidateHash` 抽象最终 subject 的全部字段（candidate/sidecar/traceability/final-map/verification report/gapsDigest）同时变化；验收的 met/partial/unmet 具体内容不建模（只断言 completed 时 `acceptanceRecorded` 且最终批准哈希与交付物一致）。各字段分别变化/gapsDigest 的细粒度绑定由 `TEST-GATE-05/06`、`TEST-PROOF-*` 覆盖。
5. **有界模型检验**：StageMachine `N=7, MaxRev=12`；ConcurrentCommit `Writers=3, Stages=2, MaxRev=6, NumReqs=1`（`Writers=3` 是让 BL-2 的“死持有者 A + 新持有者 N + 慢的过期观察者 C”窗口可达的最小值）。TLC 穷尽这些界限内的所有可达状态；不是定理证明、不是对任意规模/任意阶段的归纳证明；1000+ 单元/任务规模由性能基准 `TEST-STORE-11`/`TEST-BOARD-06` 负责（§7.7 第 5 条）。
6. **未建模/边界**：
   - **T1 启动**未建模：StageMachine 的 `Init` 直接是 rev=1、current=ConfirmRequirement、reqSubj/planSubj/candidateHash 初值；`materials_start` 的 staging（`_dsh/runs/.tmp-*`）、`rename(staging→run)` 原子可见化、`requirements/<req-id>.json` 物化、启动幂等索引、`_dsh/.start.lock`、孤儿 staging 清理均无模型，由 `TEST-STORE-05` 与 PR-03 测试覆盖（本 TLA 不覆盖 T1）。
   - **T4/T5（VT 物化/重开）** 抽象：verify 阶段在模型里只是带确定性 gate 的 work 阶段；进入 verify 时物化 `VT-*` 任务、claim/报告/subject 过期重开、`40_verify/report.json` 聚合、`verification-complete` 只以“gate 通过/失败”表达；由 `TEST-VERIFY-*`/`TEST-BOARD-*` 等确定性测试覆盖（任务板/独立验证不属 TLA 范围）。
   - **T14 resume / 所有权交接** 未建模：`materials_resume` 单次交接、`ownershipHistory`、旧 owner 只读、非 owner/非 producer/非 verifier 限制；由 run 层确定性测试覆盖（PR-03/04）。
   - **T16 migrate** 未建模：v1→v2 归档迁移、幂等/中断重跑、旧证据并存；由迁移确定性测试 `TEST-MIG-*` 覆盖。
   - **RB-3 dataRevisions / board / ledger** 未建模：ConcurrentCommit 只有 `rev/stage` 与 `commitLog/publishLog`，没有 `dataRevisions.{coverage,board}`、`board.json`、`coverage.json`、`claims` 变量；StageMachine 也没有数据写动作。因此“ledger/board/verify 提交只推进 `dataRevisions`、不推进 `state.revision`、不使 owner 的 `expectedRevision` 失效”**不由本 TLA 证明**；由 PR-03/04 的 run 层确定性测试（`TEST-STORE-10` 等）覆盖。发布/追踪表不应把这些 REQ 的唯一证据指向 TLA。
   - 任务板认领/租约/验证者角色、独立验证（`TEST-BOARD-02/03/05/07`、`TEST-VERIFY-05` 覆盖；**无 `TaskBoard.tla`**，按 C-01/§7.6）。
   - `waived`/无人工 final 的发布路径（三内置流程均有人工 final；自定义免审批发布由确定性测试覆盖）。
   - final 审批之后（`approve-only` 降级状态 `current=publish` 之后）的 `revise`/`gap-add` 再次触发 reconfirm 的交互：模型限制 `Revise` 在 `current ≤ FinalIdx`、`GapMajor` 在 `current ≤ FinalIdx ∧ confirmPlan`；`approve-only` 之后假设无 subject 变更，retry 时要求 `candidateHash = approvedFinalHash`，否则只能记失败。该边缘由 `TEST-GATE-08` 等确定性测试覆盖。
   - 外部篡改已完成交付物/证据（drift detection、`EVIDENCE_TAMPERED`/`DELIVERABLE_DRIFT`、`evidence verify --deep`）不在 TLA 范围（`TEST-PROOF-*`）。
   - journal 丢失只建模 publish（`LoseJournal`）；commit journal 丢失等价 rollback，未单列动作。`events` 幂等/补写不建模。
   - 写者提交不带 `requestId`（幂等只对引擎事务 `rq=1` 建模）；“失败尝试也消耗 revision” 在 StageMachine 的 `submit-fail`/`publish-retry-fail` 建模，ConcurrentCommit 不另建失败提交。
   - 审批/驳回记录以单调集合（`reqApproved`/`planApproved`/`finalApproved`/`changeApprovedAt`）+ `lastCommit` 建模，而非完整 `approvalRecords` 序列；reject 记录不单独成集合（由 `lastCommit.decision="reject"` 与 reopen 行为表达）；“旧批准保留” 由集合只增不减、reopen 不修改集合的结构保证（`TEST-GATE-03` 验证）。
   - 不建模 wall-clock/心跳/TTL 数值；TTL 只作为负对照的语义名；不主张活性/公平性/终止（只做安全性）。
7. **TLC 指纹碰撞**：TLC 使用 128-bit 指纹；正对照日志报告估计遗漏概率约 StageMachine `5.7E-10`/`2.5E-10`、ConcurrentCommit `4.7E-8`/`1.0E-8`，属常规 TLC 估计，不是提前停止（`states left on queue = 0`）。如需消除可加 `-fp 256`（本脚本按规格用默认；未采用）。

---

## 8. 与实现/确定性测试/发布门禁的关系

- **实现对应**：`state.revision` CAS + 锁内重读 + 单事务提交 + journal/恢复（`src/fsx.js`、`src/lock.js`、`src/journal.js`、`src/run/*`、`src/publish*`）按 §4.3/§4.4 与 ADR-0008；锁的 **takeover claim / claim 下重读 / 过期观察放弃 / 陈旧 claim 不自动打破 / lease lost 可观察** 对应 `src/lock.js` 的 `takeoverClaimDir`/`attemptTakeover`/`inspectTakeoverClaim`/`leaseLost`/`assertOwned`（BL-2 修复后的协议，模型 §4.2 与之对齐）；`materials_approve` 两段式/审批绑定/单一 `publishCommit` 与失败降级按 §5.9.2/§6.1.1（T8/T8a/T9/T10）。规约是**控制面协议级**模型，不逐行对应源码（实现细节如字段布局、错误码字符串由契约测试固定）。
- **确定性测试**（§10.2）互补：锁活锁/半写/释放竞态、**takeover claim 竞争 / stale observation / lease lost** 与多进程并发由 storage-core 的 `tests/unit/store-lock.test.mjs`（TEST-STORE-14 等）确定性覆盖；故障注入 `TEST-STORE-03/05/06/13`、`TEST-PROOF-05`；审批/重确认/发布顺序 `TEST-GATE-03/05/07/08`；任务板/独立验证 `TEST-BOARD-*`/`TEST-VERIFY-05`（不属 TLA 范围）。
- **G3**：`node scripts/formal.mjs` → `formal/out/summary.json` + `formal/out/*.log`。`release-gate` 必须解析 `summary.json`（`ok===true ∧ partial===false ∧ counts.positivePassed===2 ∧ counts.negativeFailedAsExpected===3`，并核对每项 `status` 与 `violatedInvariant` 属于 `expectedInvariants`），**不能只看退出码/TLC 可跑**；日志随发布证据保存（如复制到 `harness/results/v0.2.0/formal.json` 与日志归档），供独立审查复核。CI 托管 TLC 后续再加（§7.6.2/§7.7）。
- **jar/out 不入库**：`formal/out/.gitignore` 忽略 `out/` 下全部生成物（仅保留自身）；jar 在 WSL `~/.cache/tla2tools/`（或 `TLA2TOOLS_JAR`/`TLA_CACHE_DIR`），不在仓库/npm 包内。根 `.gitignore` 由根代理统一补充（不修改他人文件；`out/.gitignore` 已确保 `git status` 不出现 summary/log）。

---

## 9. 已知限制与后续

1. 有限有界（StageMachine N=7/MaxRev=12；ConcurrentCommit **Writers=3**、Stages=2、MaxRev=6、NumReqs=1）；不是无限/参数化证明；扩大常量会增大状态空间（BL-2 同步后：StageMachine 正对照 ~4–10 s；ConcurrentCommit 正对照 1,936,672 generated / 718,560 distinct、~17–28 s；全量 ~40–50 s）。`Writers=3` 是最小必需值：2 个写者下 BL-2 的 stale-observation 窗口不可达，`AbandonTakeover` 会退化为不可达动作。
2. 只证安全性，不证活性（不保证最终完成/不饿死/锁一定可得）；不证“审批来自真人”。
3. 模型抽象边界见 §7；未建模项均有对应确定性测试或显式声明（**T1 启动、T4/T5 VT 物化与重开、T14 resume、T16 migrate、RB-3 dataRevisions/board/ledger**、waived、final 后 reconfirm、任务板/独立验证、外部篡改/漂移、断电、commit journal 丢失、写者 requestId、心跳/TTL 数值、claim.json 细节/Windows 幻影 rename 重检）。本模型**不是 T1–T16 全覆盖**；发布/追踪表不应把这些 REQ 的唯一证据指向 TLA。
4. 网络：首次获取 jar 依赖网络（本机 GitHub 直链慢/偶发超时，重试后成功；nightly 镜像仅作同 SHA 回退）；已缓存后离线可跑。CI 托管 TLC 尚未接入（§7.6.2：后续再加）。
5. 运行器在 Windows 上依赖 `wsl.exe`（默认发行版或 `TLA_WSL_DISTRO`）；Linux/CI 需 Java ≥ 11（`TLA_JAVA_HOME`/PATH）——本机未在纯 Linux/本机 JDK≥11 路径实测（Windows PATH 仅 JRE 8，故走 WSL；本机 WSL 内 Java 25 已验证）；`TLA_WSL_DISTRO=Ubuntu-26.04` 路径已用 `--only=neg-no-cas` 实测通过。
6. TLC 版本串 `2026.12.27.014309 (rev 52a6ba2)` 随 jar 固定；`toolchain.lock.json` 记录 jar SHA 为权威 pin。
7. BL-2 同步的建模经验：正模型的可达性检查（临时反例不变量）发现 `AbandonTakeover` 因 `UNCHANGED` 误列 `lastTakeover` 而不可达；已修复并验证 `abandoned`/`renamed`/`stuckClaim`/旧持有者 `leaseLost` 均可触发（§3）。负对照 `neg-ttl-breaks-live` 的反例即 BL-2 时序；确定性竞态测试由 storage-core 的 `store-lock.test.mjs` 覆盖。
