# ADR-0008: 并发、持久化、锁与 journal（rev4：锁目录协议、revision 分层、单一发布事务与 fencing 边界）

- Status: Accepted
- Date: 2026-12-30
- Note: Accepted by lead in PR-00 (2026-12-30) per spec v0.2.0 rev4; **rev4** 同步规格审查 B-02/B-03/B-04/B-09、RB-2、MF-3 与 C-01。

## Context

同一 run 会被多个 DSH 会话、子代理与进程并发访问；须保证「一个 revision 至多一个提交生效、不双推、崩溃后可恢复、证据与状态一致」，且只用 Node 内置、不引第三方锁库，并可在 Windows 与 POSIX 验证。rev2 的锁协议允许按心跳/TTL 破活锁、先 open 后写记录的空窗、校验后 unlink 的释放竞态；账本/任务板是否推进控制面 revision 自相矛盾；发布路径出现两次 journal/state 写入，恢复可能把有效发布判失败。审查 B-02/B-03/B-04 要求协议级修正。

## Decision

- **原子写**：`writeFileAtomic` 复刻并注明 DSH 自带 `dsh-atomic-write` 协议（同目录随机 tmp+`rename`+Windows EPERM/EACCES/EBUSY 重试），并增加 `fsync`（文件；POSIX 目录 best-effort；Windows 无目录 fsync）。**承诺级别**：仅 rename = 进程崩溃后原子可见、不半写；fsync 额外保证的才是掉电持久（POSIX；Windows 掉电 best-effort 并披露）。所有 state/账本/任务板/需求/证据/候选均经此写入。
- **控制面 revision 与数据 revision 分层（B-02）**：
  - `state.revision` 只由控制面提交 +1：start、submit（成功/失败尝试）、approve（批准/驳回）、reopen、revise、reconfirm 设置/清除、publish、resume 接管。`expectedRevision` 只针对控制面。
  - `ledger/coverage`、`gaps`、`board`、验证者 VT 提交、证据重建**只推进 `dataRevisions.{coverage,board}` 与各自文件 revision，绝不推进 `state.revision`**；owner 的提交/审批不因子代理高频 task/ledger 写而 `STALE_STATE`。`state` 记录最近一次提交时观察到的 `dataRevisions` 供恢复/证据对账。
- **跨进程锁 = 原子锁目录协议（B-04）**：
  - 形态：`fs.mkdir(lockDir)` 原子创建（EEXIST=已被持有/初始化中）+ 目录内 `owner.json`（token/pid/hostname/acquiredAt/purpose，原子写）+ 仅诊断用的 `heartbeat`。路径 `<run>/.workflow/lock/`、`_dsh/.start.lock/`、`_dsh/.migrate.lock/`；锁顺序 start/migrate（外）→ run（内），禁止反向/嵌套两把 run 锁。
  - 等待者读 `owner.json`：缺失/空/半写在 **grace（2000ms）内轮询等待，绝不立即破锁**；grace 后仍无合法 owner → 不自动破锁（不能证明 PID 已死），等 `LOCK_TIMEOUT` + 人工处理提示。
  - **仅当 hostname 相同且 `process.kill(pid,0)` 抛 `ESRCH`（可证明进程不存在）才允许接管**；`EPERM` 视为存活；**心跳/TTL 过期不构成破锁依据**（活进程被同步阻塞/GC 停顿时不得被破锁）；跨主机/网络盘/不同 PID namespace 不支持，不自动接管。
  - 接管/释放均通过 **rename 锁目录到唯一 quarantine 名**竞争（只有一个成功）；读取 quarantine 内 owner 校验 token：接管时 token 必须等于观察到的已死 owner（不等则尽量原样放回并重试）；释放时 token 必须等于自己（不等则回滚/放弃并 `LOCK_LOST`）。**绝不在校验 token 后按原路径直接 unlink**（避免误删新持有者锁）。
  - **边界（MF-3，如实陈述，不宣称已有 fencing）**：锁是协作式互斥，仅在「同机、同 PID namespace、同 hostname、正常协作路径」保证互斥；人工误删锁目录、外部强改文件、跨主机/网络盘、PID 复用**不在保证内**。提交前锁内重读 + `state.revision` CAS 只在「单写者锁被正常遵守」的前提下工作；若锁被外部破坏，两个写者可能各自通过 token 复核，协议正确性依赖「锁不被外部破坏 + 同机 PID 探活」环境假设，须在 README/威胁模型如实陈述；**不宣称已有独立 fencing token**。`LOCK_TIMEOUT`/`LOCK_LOST` 暴露异常。
  - 临界区只放短元数据事务；大文件哈希、提取、渲染/编译、校验器、`askHuman`、子代理工作均在锁外。`LOCK_TIMEOUT` 带 `lockPath`、owner、`hbAgeMs` 与人工处理建议。
- **控制面 CAS 与幂等**：控制面写必须带 `expectedRevision`；锁内重读不符 → `STALE_STATE`（不写状态/事件、不增 attempts、不记录幂等）；`stage` 不符 → `STAGE_MISMATCH`。每 revision 至多一个提交生效；失败尝试也 +1 revision；并发者重新 status 后重试。可选 `requestId` 幂等：`.workflow/idempotency.json` 存最近 100 条，同键同 kind/stage/`subjectDigest` 返回原结果（`replayed:true`），不同则 `IDEMPOTENCY_KEY_REUSED`；`STALE_STATE` 不记录。
- **两阶段提交**：阶段 A（锁外）慢检查/校验器/哈希/来源 `statSignature`；阶段 B（锁内）`recoverRun` 后重读 state、重算产物/来源/外部输入哈希、用最新 board/coverage/claims 重评闸门。`ARTIFACT_CHANGED_DURING_SUBMIT`/`MANIFEST_TAMPERED`/`EXTERNAL_INPUT_CHANGED` 失败重试；`manifest-integrity` 每次提交隐式执行。render 阶段顺序写死为 `Phase 0（builtin/latex 渲染或编译）→ Phase A（哈希/外部/clean）→ Phase B（锁内重算提交）`；office-* 无 Phase 0。
- **journal 与 commit（单 journal、单 state 写入点）**：普通提交顺序 = 写 `journal.json`（fsync）→ 写 `state.json`（唯一提交点，fsync）→ 按 `txId` 幂等追加 events → 重建证据（`generatedFromRevision = newState.revision`）→ 写幂等记录 → 删 journal。journal 前崩溃=旧状态；journal 后 state 前=roll-back（删 journal/临时，未入账产物不被引用）；state 后=roll-forward 补派生数据。`recoverRun` 在每次入锁、status 发现异常、publish 前执行。
- **单一发布事务（B-03）**：发布不调用通用 `commit`，只用 `publishCommit`：`清点/校验批准 subject 与候选（不匹配→APPROVAL_SUBJECT_MISMATCH，不写）→ 准备 tmp → 写 journal（kind:'publish'，含完整 newState、publish:{dest,tmp,files}、events）→ rename(tmp→dest)（dest 必须不存在；EEXIST→PUBLISH_TARGET_EXISTS，不覆盖）→ cleanupCheck+逐哈希 → 构建并封存证据（基于 newState；generatedFromRevision = newState.revision；status:'complete'）→ 写 state（completed, rev+1；唯一提交点）→ events → 幂等 → 删 journal`。任何时刻 `.workflow/journal.json` 至多一份、payload 自包含；不存在第二次 journal/第二次 state 写。
  - `materials_approve` 在 `gate:'final'` 批准：锁外问人 → 锁内复核 revision/subjects → 若发布前置不成立（目标已存在/候选哈希或 subject 不符/候选缺失/clean 未过）则只做一次普通 approve 提交（记录批准，current=publish，lastChecks 失败，不发布）；否则执行单一 `publishCommit`（批准记录与 completed 同在一个 newState/一个 revision；成功 +1）；发布前置不成立时只做一次普通 approve 提交（rev+1，current=publish，lastChecks 失败，返回 ok:false），之后 `materials_submit(stage='publish')` 重试成功再 +1 到 completed（总 +2）；recovery 的单独 approve 事务仅用于该失败窗口（RB-2）。
  - **发布恢复**：journal.publish 且 dest 存在哈希==files → **roll-forward**（无论 state 是否已写：幂等重算封存证据，写 state（若未写），补 events，删 journal；**不得把有效发布判失败**）；dest 不存在 → roll-back（删 tmp/journal；保留批准，候选不变时 `materials_submit(stage:'publish')` 重试）；dest 存在但哈希/文件集合不符 → 移入 `50_final/publish-failed/`（不删除）、不 completed、记失败；无 journal 但 dest 存在且哈希==已批准候选、state 未 completed → roll-forward；无 journal dest 不符且 state 未 completed → 隔离；state 已 completed 而 dest 缺失/不符 → 不自动改文件/不标失败，记 `publish/drift-detected`，`evidence verify` 报错，发布记录不得声称通过；证据 `generatedFromRevision != state.revision` → 重建（completed 时封存）。
- **崩溃模型**：C1 进程崩溃/被杀 = rename 原子可见 + journal 完整覆盖，确定可恢复；测试用子进程在注入点 `process.exit(137)`（含 publish 各窗口：`after-publish-journal`、`after-publish-rename`、`after-publish-evidence`、`before-publish-state`、`after-publish-state`、`before-journal-remove`）。C2 断电/内核崩溃 = POSIX 依赖 `fsync(file)+rename+fsync(dir)`；Windows 仅 `FlushFileBuffers`，目录持久性 best-effort，不做真实断电测试；TLA 把已提交状态持久作为存储假设并披露。
- **形式化（B-09/C-01）**：仅 `StageMachine.tla` + `ConcurrentCommit.tla` 两个正式规约；负对照 3 个：`neg-skip-gate`（TLA-02）、`neg-no-cas`（TLA-04）、`neg-ttl-breaks-live`（TLA-04 锁互斥）；原 `TaskBoard.tla`/TLA-08 由确定性测试覆盖，TLA-09 并入 TLA-03/06。`run-tlc.mjs` 不硬编码 WSL 发行版（默认发行版或 `TLA_WSL_DISTRO`），jar 用持久缓存 `~/.cache/tla2tools/`（或 `TLA_CACHE_DIR`/`TLA2TOOLS_JAR`），固定 v1.8.0 + sha256 `660e7b331afbf57249801377f8352d12d953c838bf94e1dedd6b4c42bc6766c8`；`release-gate` 解析 `formal/out/summary.json`（正过 + 负失败且违反预期不变量），不仅看退出码。
- **证据**：`manifest.generatedFromRevision`/`dataRevisions`/`sealedAt`；普通提交在 state 后按新 revision 重建；publish 在 state 写前按最终 revision 封存，但只经单一事务与恢复 roll-forward 保证一致；`evidence verify` 默认浅校验、`--deep` 全量复跑（发布门禁用 `--deep`）。

## Consequences

- 多进程/多会话并发下不双推、不丢 attempts；账本/任务板高频写不造成 owner CAS 风暴；崩溃与发布失败可确定恢复、历史不丢；有效发布不会因恢复逻辑被误判失败。
- 持锁时间短；代价是慢检查在锁外、结果须哈希绑定，变化即失败重试。
- 锁不跨主机/网络盘；活锁被长时间阻塞时他人只能超时等待（可用性让位于安全性；靠短临界区避免）；人工误删或外部破坏锁目录**不在保证内**，不宣称 revision CAS 能防止此场景下的丢更新（协议正确性依赖锁不被外部破坏的环境假设）。
- Windows 断电一致性有明确缺口并披露；v0.2 无 `run cancel`/`run reopen`（C-05），审批后候选被外部改动无法在 run 内恢复，需新 req-id 重跑。
- 可验证：`TEST-STORE-01/02/03/05/06/10/12/13/14`、`TEST-PROOF-05`、`TEST-GATE-03/07/08`；TLA-01…07 正模型 + 3 负对照。

## Alternatives considered

- 引第三方锁库（如 proper-lockfile）：依赖预算（仅 yaml）与可控性，拒绝。
- `open('wx')` 单文件锁 + 心跳/TTL 破锁（rev2 方案）：空窗读半写、TTL 破活锁、校验后 unlink 竞态；拒绝（B-04）。
- 仅进程内互斥或仅乐观 CAS：不能跨进程、check-and-write 非原子（锁目录 + CAS 双保险），拒绝。
- 无 journal 只靠原子 rename：无法恢复事件/证据/幂等与 publish，拒绝。
- 发布先 `commit` 再二次写 journal/state（rev2 方案）：恢复会把有效发布判失败，证据 revision 错位；拒绝（B-03）。
- 让 ledger/board 写推进 `state.revision`：子代理高频操作造成 owner 提交 CAS 风暴，与 I7/I11 冲突；拒绝（B-02）。
- 保留第三个 TLA 模块 `TaskBoard.tla` 与 7 个负对照：范围过大、与基线「阶段状态机 + 并发/幂等/崩溃」不符；收缩为 2 规约 + 3 负对照，任务板/角色由确定性多进程测试覆盖（C-01）。
- 整阶段持锁（含渲染/校验器/问人）：长时间阻塞、易被误破锁，拒绝。
