# v0.2 运行层独立审查：PR-03 runtime / gates / evidence 与 storage、formal 修复（HEAD 2ea6d21）

- **审查人**：reviewer（独立审查员）
- **日期**：2026-12-30
- **基线**：`feat/v0.2-core` @ **2ea6d21**（= `661b1ef` + 仅 `package-lock.json` 的 release 提交）；审查的是**已提交内容**。审查期间工作树出现未提交 WIP（`M src/api.js`、`M src/run/verify.js`，未跟踪 `src/board/`、`src/ledger/`、`src/migrate/`、`bin/`、`harness/`、`scripts/harness-*`、`tests/unit/def-helpers.mjs`），**均未纳入**；行号与结论按 HEAD。
- **范围**：`src/run/**`、`src/gates/**`、`src/evidence/**`、`src/api.js`、`src/schema/state.js`、`tests/unit/{gate,runtime}-*`，以及前轮 BL-1…BL-4 的存储修复（`502f741`）与 formal 修订（`85aecba`）。`src/requirement/**`、`src/extract/**`、`src/render/**` 已提交但按任务边界只审“是否接线”；ledger/board 的未提交 WIP 不审。
- **对照**：`docs/specs/v0.2.md` rev4（§4.3–4.4、§5.9–5.10、§6.1–6.7、§7.5.4、§8）、ADR-0005/0007/0008/0009、`docs/reviews/2026-12-30-core-foundation-review.md`。
- **写入范围**：仅本文件；未改实现/规格/ADR；未 commit/push。

## 结论：**存在 blocking；不能把 PR-03 标为“已验证运行层”**

- **前轮 BL-2（锁 stale-observation）与 BL-3（events 尾行）已真正关闭**（见 §4）。
- **前轮 BL-4 的 RB-2 主验收点已关闭**：`publishCommit` 真实存在；`approve(final)` 成功路径是**单一 newState / 单一 journal / 单 revision +1**；失败降级为 approve-only +1，`submit(publish)` 重试成功再 +1（总 +2）；无 journal orphan 可 roll-forward/隔离；这些都有一等测试与真实子进程故障注入。**但“发布/恢复整体已验证”不成立**：`waived/none` 自动发布分支有 BL-6 的恢复/幂等缺陷。
- **前轮 BL-1 未关闭**：干净 HEAD 的 `npm test` 因未跟踪 `tests/unit/def-helpers.mjs` 有 3 个 suite 加载失败；CI 也没有 `npm ci`。
- **本轮新增 10 项 blocking**：验证报告可被改写/阈值可被下调/过时验证与 clean 仍发布/自由文本被当批准/waived 发布恢复缺陷/revise 后证据自相矛盾/gate 引擎不可关闭检查不完整/多项领域检查 fail-open/faithful 内置流程必失败。详见 §2。

**方法**：工作树全量 `node --test "tests/unit/*.test.mjs"` → 325 tests / **324 pass / 1 skip**（skip 为 `fmt-05` 的 `MATERIALS_REAL_TOOLS` 探针，预期）；但该绿灯依赖未跟踪文件。规范基线以 `git archive HEAD` 干净导出为准：干净副本中 def-01/02/03 **加载失败**（`ERR_MODULE_NOT_FOUND`），5 个 runtime 套件 43/43 pass。另在干净 HEAD 导出上重跑 5 个对抗探针（脚本见文末 §6），结果见各条。`node scripts/formal.mjs` 重跑 exit 0（2 正/3 负，见 §4）。`npm run definitions:validate` → 3 workflows / 7 presets / 7 rubrics / 9 commands，templates present=19 missing=0，1 条 `DEF_LEGACY_V1` warning，OK。

---

## 1. 总表

| 编号 | 级别 | 发现 | 归属 | 必须修 |
|---|---|---|---|---|
| BL-1 | **Blocking** | 干净 HEAD `npm test` 红：已提交 def 测试 import 未跟踪 `tests/unit/def-helpers.mjs`；CI 的 test/definitions job 无 `npm ci`（干净 runner 无 `yaml`） | 工程/CI | 是 |
| BL-2 | **Blocking** | `verification-complete` 不绑定报告字节/会话：verify 提交 `revise` 后被改写为 `pass` 可 `submit(verify)` 通过并 `approve(final)` 完成 | runtime/verify+gate | 是 |
| BL-3 | **Blocking** | rubric 阈值可被验证者报告下调（1/5 分、阈值 1/0 也能过）；证据把自报 weightedAverage 标成“引擎重算” | runtime/verify+evidence | 是 |
| BL-4 | **Blocking** | verify+clean 通过后替换候选/侧车，`approve(final)`/publish 不重验：内部标记进入交付物、旧 clean 结果仍被展示、证据 verify 仍绿 | runtime/approve+publish | 是 |
| BL-5 | **Blocking** | 自由文本“同意/批准/通过/确认/yes”被当 approve 并记 `optionId=approve`（卡片选项只有 `approve/批准并继续`、`reject/驳回并修改`） | runtime/approve | 是 |
| BL-6 | **Blocking** | `waived/none` 的 submit 自动发布是两事务：崩在两次提交之间后同 `requestId` 重放返回 `ok:true` 但 run 未完成；无 journal 恢复对任意 dest 标 completed | runtime/submit+recover | 是 |
| BL-7 | **Blocking** | 合法 `revise(deliverable.file)` 后证据仍按旧 requirement 构建：`evidence verify` exit 3，`status` 却报 evidence fresh | runtime/revise+evidence | 是 |
| BL-8 | **Blocking** | gate 引擎“不可关闭检查”不完整且可被声明覆盖：缺 `extraction-integrity`/`coverage-complete`；声明 `html-single-file` 可替换引擎对候选的扫描 | gates 引擎 | 是 |
| BL-9 | **Blocking** | 领域检查多项 fail-open（关键结论漏 acceptance 引用、缺提取块跳过锚点/引文、coverage refs 不校验、traceability 洗白、conflicts 胜者不校验、clean 只扫侧车/HTML 绕过、outline 0 页通过等） | gates（PR-04/07/08/09 收口） | 是（见 §2.9 口径） |
| BL-10 | **Blocking** | `faithful-reconstruct` 在 write/render 必失败（草稿路径写死 `30_draft/draft.md`、`image-placement` 固定失败）；真实内置流程在 `plan` 因 `materials_task` 未实现而卡住，T2–T9 只在 fake workflow 验证 | gates+PR-05/09 接线 | 是（修 bug + 收窄宣称） |
| NB-* | 非阻断 | 见 §3（runtime 生命周期边界、evidence 浅校验/报告过度宣称、gates 其余部分实现、formal 负对照与文档、VT 两写、集成未接线） | — | 按 PR 收口 |

---

## 2. Blocking 详情

### BL-1（前轮 BL-1 未关闭）干净 HEAD 的测试与 CI 不可用

- **证据**：`tests/unit/def-01-schema.test.mjs:35`、`def-02-registry.test.mjs:21`、`def-03-builtins.test.mjs:18` 均 `import ... from './def-helpers.mjs'`；`git ls-files tests/unit/def-helpers.mjs` 为空，`git cat-file -e HEAD:tests/unit/def-helpers.mjs` 失败；`git archive HEAD` 干净导出中 `node --test tests/unit/def-01-schema.test.mjs` → `ERR_MODULE_NOT_FOUND`，三个 suite 均失败（本机复现）。独立子审查在干净导出跑完整 `npm test`：**309 pass / 3 fail / 1 skip**（3 个 fail 即上述模块加载失败）；工作树因为存在未跟踪 helper 才全绿。
- **CI**：`.github/workflows/ci.yml` 的 `test-linux`（20-25）、`test-windows`（31-36）、`definitions`（57-62）均无 `npm ci`/`npm install`；`src/definitions/parse.js:13` 静态 `import ... from 'yaml'`。在不在用户 home 祖先路径下的干净副本中 `node scripts/validate-definitions.mjs` 报 `ERR_MODULE_NOT_FOUND: Cannot find package 'yaml'`。即修好 helper 后这三个 job 仍会在干净 runner 上失败。
- **必须修**：提交 `tests/unit/def-helpers.mjs`（经审查）或消除该 import；CI 的 test/definitions job 增加 `npm ci`；合并前用 `git archive HEAD` 干净导出跑 `npm test` 留证。

### BL-2 `verification-complete` 不绑定报告字节/会话 → 报告改写可把 `revise` 变 `pass` 并完成发布

- **位置**：`src/gates/builtin/verify.js:55-90`（只 `readVerificationReport` 磁盘文件；`validateReportShape(..., actorSessionId: report.verifier?.sessionId)` 是自证，72-75 行）；`src/run/verify.js:536-542`（提交时 board 写 `task.result = {reportSha256, verdict, by.sessionId}`）；`src/run/verify.js:49-55`（`openBlockingOrMajor` 把 `accepted/closed` 当非 open）。
- **干净 HEAD 探针（实测）**：VERIFIER 提交 `verdict:'revise'` + 1 条 open major → owner `submit(verify)` 正确失败（`VERIFY_VERDICT_FAILED`，rev 7，仍 verify）；随后把 `40_verify/verifications/VT-001.json` 改成 `verdict:'pass'`、`findings:[]`、`verifier.sessionId:'ses-forged-0001'`，再次 `submit(verify)` → **ok（rev 8，进入 approval）**；`approve(final)` → **ok / completed（rev 9）**。此时 board 的 `VT-001.result` 仍是 `verdict:"revise"`、`by:"ses-verifier-0001"`、`reportSha256` ≠ 实际文件哈希；聚合 `report.json` 却写 `verdict:"pass"`、`claimSessionId:null`、新 report sha。`verifyEvidence` 仍绿。
- **影响**：I10“报告只由 claim 会话提交且 subject 匹配”与 ADR-0009“提交时重算哈希 + 闸门复核”在 gate 处失效；任何可写 run 目录的 actor（guard 可被 shell 绕过）都能把未通过验证改成通过且不触发重验。
- **必须修**：`verificationComplete` 强制 `hashFile(reportFile) === task.result.reportSha256`、`report.verdict === task.result.verdict`、`report.verifier.sessionId === task.result.by.sessionId`；不符 fail（如 `VERIFY_REPORT_TAMPERED`）并重开 VT；`validateReportShape` 的 `actorSessionId` 取 `task.result.by.sessionId` 而非报告自报；补“改写报告/伪造 session/改 finding/revise→pass”测试。证据 `buildEvidence`/`verifyEvidence` 用同口径。

### BL-3 rubric 阈值可被报告下调 + 证据把自报值标成“引擎重算”

- **位置**：`src/run/verify.js:188-201`（先取 `rubric.thresholds`，再用 `report.rubric.thresholds` 覆盖 `minDimension/weightedAverage/blockingFindings/requireAllDimensions`）、`:218-227`（重算与判定）；`src/gates/builtin/verify.js:132-140`（`verification-complete` 调 `validateRubricReport`）；`src/run/verify.js:302-315`（aggregate 直接存自报 `rubric`）；`src/evidence/build.js:209`（`rubric: aggregate?.rubric ?? ...`）、`:498`（`rubricSummary ...（引擎重算）`）；`src/evidence/report.js:54,119`（报告“rubric：weightedAverage=…（引擎重算）”）。
- **干净 HEAD 实测**：rubric `thresholds={minDimension:4,weightedAverage:4,blockingFindings:0,requireAllDimensions:true}`，报告 `scores:{accuracy:1}`、`weightedAverage:5`、`thresholds:{minDimension:1,weightedAverage:0,blockingFindings:99,requireAllDimensions:0}`、`verdict:'pass'`：不带报告阈值 → `ok:false`（`RUBRIC_THRESHOLD_FAILED×2` + `RUBRIC_VERDICT_CONTRADICTION`）；带报告阈值 → **`ok:true`**，`computed.thresholds` 即报告给的宽松值，重算均分 1.0。子审查端到端：该报告可 `submit(verify)` 通过并进入 approval。HEAD 测试中 `validateRubricReport|RUBRIC_` 零覆盖。
- **影响**：验证者可单方面降低验收门槛（§6.7.2/§6.7.3 要求阈值只来自 rubric、重算不信自报）；报告/证据把自报加权分呈现为 engine-verified 重算值，违反 §7.5.2/§7.5.3/ADR-0009 provenance。
- **必须修**：阈值只取引擎 rubric 快照（`.workflow/rubric.json`），忽略/拒绝报告 `thresholds`（建议 `RUBRIC_THRESHOLD_TAMPERED`）；证据的 `verification.rubric` 取 gate `scope.rubric` 的重算值（含真实 thresholds、`reportedWeightedAverage`）或在 build 时按 rubric 重算；报告分别显示“自报 vs 引擎重算 vs rubric 阈值”，重算标注只用于真实重算值；补 rubric 正反测试（含 `TEST-VERIFY-09` 的阈值用例）。

### BL-4 verify/clean 通过后替换候选，final 审批与 publish 不重验

- **位置**：`src/run/approve.js:506-567`（final 直接 `publishCommit`）；`src/run/publish.js:66-75,83-133,122-123`（`cleanPassed` 只读 state 里 render 阶段历史 `lastChecks`；publish 前置只比对 `approval.subjects` 与当前文件，而 `approval.subjects` 是提问时按当前文件重算的，因此跟随新候选）；`src/run/subjects.js:81-97`（finalSubjects 不含 clean 结果）；`src/run/verify-subject.js:29-52`。
- **干净 HEAD 探针（实测）**：`driveToFinalApproval`（VT done/pass、render clean 通过、state 在 approval，rev 7）→ 将 `50_final/candidate/deliverable.md` 与 `50_final/deliverable.txt` 改成含 `[[mw:claim/C001]]` 的文本 → `approveFinal` → **ok / completed（rev 8）**；`deliverables/<id>/deliverable.md` 含内部标记；聚合报告 `tasks[0].subjects.candidateSha256=f38f5f…` 仍是旧候选，实际交付 sha `be0f8a…`；render 的 clean `lastChecks` 仍 `ok:true`；`verifyEvidence` ok/0 issues。
- **影响**：直接违反 ADR-0009“修改生产产物自动使旧验证失效并要求重验”与 §6.1.3“final 绑定渲染后候选”；形成“验证的字节 ≠ 发布的字节”，clean 门被绕过，final 卡以旧 clean 结果误导审批人（I5/审批对象绑定不成立）。T8 测试只覆盖“提问期间 subject 变化 → SUBJECT_CHANGED_DURING_APPROVAL”，不覆盖 verify/clean 之后的替换。
- **必须修**：final 审批前（或 publish 前）对当前候选/侧车重算全部 VT subject（必要时直接重跑 `verification-complete`）并**重新执行** `clean-deliverable`（扫描当前候选真实字节）；stale → `VERIFY_SUBJECT_STALE`/`CLEAN_DELIVERABLE_FAILED` 并重开 VT；把 clean 结果（含 candidate/sidecar sha）纳入 `finalSubjects` 或在 publish 前置重扫；补“verify 后替换候选”“替换后 clean 失败”测试。

### BL-5 自由文本“同意/批准/通过/确认/yes”被当批准

- **位置**：`src/run/approve.js:53-67`（`APPROVE_WORDS` 含 `批准/同意/通过/确认/confirm/yes/批准并继续执行`；`matchOption` 命中即 `approve`）、`:78-139`（`parseHumanAnswer`）、`:371-386`（`optionId` 写成 `approve`）；`src/run/cards.js:29-34` 固定选项只有 `{id:'approve', label:'批准并继续'}`、`{id:'reject', label:'驳回并修改'}`。
- **干净 HEAD 实测**：`parseHumanAnswer('同意'/'批准'/'通过'/'确认'/'yes')` 全部 `decision=approve, optionId=approve`；`{selected:[], custom:'同意'}` 也 approve；`'批准并继续'`/`'驳回并修改'` 正确。既有单测只覆盖 `'我觉得可以批准'`（reject）等，TEST-GATE-01 用 `rawAnswer:'同意'` 但 `makeAskHuman` 预设 `decision:'approve'`，未走关键词映射。
- **影响**：违反 §5.9.2“以固定选项的精确 id/label 映射为准；自由文本仅作 note（无选项匹配时保守 reject 或 HUMAN_ANSWER_INVALID）”“v0.1 的 /approve|批准|同意|通过/ 必须废弃”；审计中 `optionId:'approve'` 无法区分真实选项与关键词命中。
- **必须修**：`matchOption` 只接受固定 option id（`approve`/`reject`）或精确 label（`批准并继续`/`驳回并修改`）；删除关键词表；其余非空自由文本保守 `reject`（保留 note）或返回 `HUMAN_ANSWER_INVALID`；补 `'同意','批准','通过','确认','yes','同意。',{selected:[],custom:'同意'}` 负例；把 TEST-GATE-01 的 `'同意'` 改为选项 label。

### BL-6 `waived/none` 自动发布的崩溃窗口与无 journal 恢复缺陷

- **位置**：`src/run/submit.js:357-397`（`autoPublish` 先做 submit 的普通 commit（+1，`idemRecord` 在 361 行已写 `ok:true, revision, autoPublish:true`），随后 `publishCommit`（+1））；`src/run/recover.js:257-293`（无 journal 待发布：`expectedSha = approval?.subjects?.candidateSha256 ?? null`，waived 时 approval 为空 → null）；`src/run/submit.js:375` 与 `src/journal.js` 的 publish 分支。
- **干净 HEAD 探针 A（崩溃窗口）**：no-approval workflow，`writeRenderFixture`，`MATERIALS_TEST_FAULT=before-journal-remove` 子进程 `submit(render, requestId=req-auto-1)` → exit 137；state `rev:2 active@publish`、stage journal 留存、dest 不存在。`recoverRun` → `roll-forward`；state 仍 `rev:2 active@publish, deliverable=null`。用**同一 requestId** 重发原 `submit(render)` → `{ok:true, revision:2, replayed:true, stage:'render', autoPublish:true}`（无 `view/text/status`），run 仍 `active@publish`、未完成。根因：第一次 commit 的幂等记录先写了 `ok:true`，`finalizeIdempotency` 只在发布成功后覆盖；崩溃后重放命中“假成功”，且无 journal 恢复对 waived 待发布不做自动完成。
- **干净 HEAD 探针 B（无 journal，错误 dest）**：同流程先以 `before-journal-remove` 崩溃并 recover 到 `active@publish`；手工把任意错误内容写入 `deliverables/<runId>/deliverable.md`；`recoverRun` → `findings:['publish-roll-forward-no-journal']`、`status:completed`，`deliverable.sha256` 即错误内容哈希、`humanApproval:'none'`；未与 `50_final/candidate/<file>` 比对。对照：approved 流程 `expectedSha` 有值会隔离（测试覆盖）。
- **影响**：waived/none 流程幂等重试返回伪成功；无 journal 恢复把任意字节当已发布交付物。是“发布/恢复整体已验证”的阻断，也是 `submit` 自动发布分支（approve 路径因 `preparedState` 单事务无此窗口）与 approved 路径的覆盖不对称。
- **必须修**：二选一——(a) `waived/none` 也走**单次** `publishCommit`（用 `preparedState` 携带 submit 的推进，像 approve 的 preparedState 路径，一次 +1）；或 (b) 保留两事务但把“待发布”显式记录，重放时若 state 仍 `active@publish` 且本请求 `autoPublish` 未完成则继续发布，不得返回旧 `ok:true`；无 journal 的待发布在无 approval 时以 `50_final/candidate/<file>` 的 sha 为期望哈希（不匹配则隔离）。新增崩溃/重放/错误 dest 的故障注入测试（waived、policy:auto、no-approval 三种）。

### BL-7 `revise(deliverable.file)` 后证据按旧 requirement 构建 → 自检失败而 status 报 fresh

- **位置**：`src/run/revise.js:118`（`evidenceHooks({..., requirement, ...})` 在打补丁前用旧 `requirement` 构造）；`:166`（`next.hashes.requirement` 已是新需求）；`:232`（commit 用旧 hooks 重建证据）；`src/run/evidence-hooks.js:9-14`；`src/evidence/build.js:247-275,433-466`（candidate/artifacts/manifest 用该 requirement）；`build.js:552-578`（`evidenceStatusFor` 只看 revision）。
- **干净 HEAD 探针（实测）**：`driveToFinalApproval`（rev 7）→ `reviseRequirement({changes:{deliverable:{file:'renamed.md'}}})` → `ok, rev 8, requirementRevision 2`；`status.evidence.stale=false`（rev 8、in-progress）；随即 `verifyEvidence` → `ok:false`（`report.md/html: regenerated-report-mismatch`、`manifest.json: report.{md,html}-manifest-hash-disagrees-with-regenerated`）。显式 `buildEvidence` 后恢复。
- **影响**：任何改变 `deliverable.file` 等进入证据字段的合法修订，在修订提交后证据即与 state 不一致；发布前复核会被误判为篡改（exit 3），`status` 却称证据新鲜。违反 §4.4“每次提交按 newState 重建证据”与 §7.5.1。
- **必须修**：在 `nextReq` 物化后用新需求构造 hooks（或 hook 内按 `.workflow/requirement.json`/闭包取当前需求）；确认其余事务传的是当前需求；补 `revise(deliverable.file) → verifyEvidence ok` 测试并断言 `manifest.candidate`/report 反映新需求。

### BL-8 gate 引擎：不可关闭检查不完整且可被声明覆盖

- **位置**：`src/gates/catalog.js:67-72`（`engineEnforcedTypesForStage` 仅 verify→`verification-complete`、render→8 项）；`src/gates/evaluate.js:58-78`（`:67 declaredTypes.has(type)` 跳过引擎版本；`:70-75` 按 format/hasImageUnits 条件追加）。对照 spec §6.4.1“引擎不可关闭的内建检查：`manifest-integrity`、`required-artifacts`、`extraction-integrity`、`clean-deliverable`、`verification-complete`、`coverage-complete`（声明 units 时）、`approval` 门下限、`publish-integrity`/`cleanup-check`；定义里写 checks 不会替换这些隐式检查”。
- **证据**：`extraction-integrity` 从未自动运行（也不在任何内置 YAML）；`coverage-complete` 只在 YAML 声明时运行，work 阶段不会自动追加；声明同名检查可覆盖引擎版本——子审查复现：render 阶段声明 `checks:[{type:'html-single-file',file:'decoy.html'}]` 时计划里只有该声明项，**没有引擎对候选的 html-single-file**；声明还可带 `allowEmpty:true` 弱化 `key-claim-locations` 等；`outline-valid`/`image-placement` 等同理。`workflow.units` 声明的 work 阶段只有 `manifest-integrity`/`required-artifacts`。
- **必须修**：`engineEnforcedTypesForStage`/plan 按 workflow 动态加入 `extraction-integrity`、`coverage-complete`（声明 units 时）；引擎强制检查始终追加到**规范化目标**（候选、已声明 artifacts），声明只能追加/排序、不能替换；拒绝用声明参数覆盖引擎检查目标；补 plan 级与对抗测试。

### BL-9 领域检查多项 fail-open（规格要求的失败输入仍通过）

以下均为已提交 HEAD 的 gates 实现；独立子审查用临时夹具复现（标 `[复现]`），本次复核了关键代码行。**口径**：这些检查的“完整实现”分别归 PR-04（claims/conflicts/coverage/traceability）、PR-07（verify）、PR-08（extract）、PR-09（render/clean）。若 lead 决定 PR-03 只交付求值框架+基础检查，则本组必须在后续 PR 全部收口，且 **PR-03 的结论不得写“gates/内置流程已验证/通过 E2E”**；在修复前它们会作为内置 general-refine/review-guide 的生效闸门放行不合规内容。

| 子项 | 位置 | 反例（实测） |
|---|---|---|
| 关键结论漏 acceptance 引用 | `gates/builtin/helpers.js:172-176`（只 `key:true`，注释自认升级属 PR-04）；消费点 `claims.js:184`、`text.js:257-264`、`render.js:178,222-224,303-307`、`gates/builtin/verify.js:54,100-107`；`run/verify.js:254,505`、`evidence/build.js:179,286,365` 同口径 | claims `C001{key:false}`，traceability 的 A1 证据引用 C001 → `keyClaimIds()=[]`；`src/render/final-map.js:91-106` 的 `deriveKeyClaims` 已按 §6.3.1 含 acceptance 引用，两套口径漂移 |
| 锚点/引文可缺 | `claims.js:39-51,103-105,137-151`（缺 `extraction/<S>/blocks.jsonl` 时跳过 anchor/quote；无 quote 也过）；`text.js:212-250`（`internal-markers-valid` 从不查锚点，只用 manifest source id）；`run/util.js:64-74`（未去零宽字符） | 无 blocks + `anchor:'bogus-anchor'` + 无 quote → `claims-sources ok:true`；`[[mw:src/S001#bogus-anchor]]` → `internal-markers-valid ok:true`；`外部补充` 空 sources 也过 |
| coverage refs/gap 不校验 | `claims.js:324-415`（:330 allowGaps 默认 true；:363-370 refs 只查非空；:371-372 gap 只查 id 存在） | `used refs:[{claimId:'C999-DOES-NOT-EXIST'}]`、`cited refs:[{artifact:'no/such/file.md',location:'## nope'}]` → `ok:true`；failed 关联 `{severity:'minor',status:'resolved'}` gap → `ok:true` |
| traceability 可“洗白” | `claims.js:428-443`（`refsValid` 忽略 `type:'check'` 与未知 type；`claimsKnown=false` 时不校验 claim）；`:507-543`（final 不比较草稿状态、met 可带 gapId、partial/unmet 不查 gap 归属/状态、final.location 仅 met 时校验）；`:562-606`（草稿缺失时跳过 id 集合比较） | 草稿 `A1: partial+gapId`，final `A1: met+gapId` → `traceability-final ok:true`；met 行 evidence `{type:'check',ref:'VG-does-not-exist'}` → `traceability-valid ok:true` |
| conflicts 裁定不校验 | `claims.js:208-274`（:256 仅 rule/human/authority-order，无 merge；:259-262 authority-order 只查 winner 在序中；:247-249 claimIds 不查存在；:264-266 open 只查 gapId 存在；:271 gapsCreated 恒 0） | 权威序 `['S001','S002']` earlier-wins，conflict `winner:'S002'` 且无 claimIds/topic/description/sources → `ok:true`；`claimIds:['C999']` → ok；open 指向 minor/resolved gap → ok；合法 `by:'merge'` → 被拒 |
| verification-complete 绑定与 finding 状态 | `gates/builtin/verify.js:31-161`（见 BL-2）；`run/verify.js:49-55`（accepted/closed 当非 open，finding.status 无枚举校验）；不与 `workflow.verification.tasks` 比对应有数量；rubric 仅当快照非 null 才校验且不比对 `state.hashes.rubric` | 报告 session 改成 `ses-attacker-9999`、reportSha 不符 → `ok:true`；blocking finding 标 `status:'accepted'` → `ok:true`、`scope.blocking=0`；定义 2 个 VT 而 board 仅 1 个 → ok；声明 rubric 而快照 null → ok |
| clean 只扫侧车 / HTML 绕过 | `text.js:313-330`（docx/pptx `candidateInfo` 不读候选文本，sidecar 存在只扫 `50_final/deliverable.txt`，scope 写 `scanned:'docx-xml'` 名不副实）、`:444-455`（`external-img` 要求引号）、`:324`（tex 路径写死 `50_final/build/textbook.tex`）；`helpers.js:99-110`；HEAD 已有 `src/render/clean.js:395,529` 与 `src/render/html.js:306` 的更强校验器但未复用 | docx 候选含 `[[mw:claim/C001]]`、侧车干净 → `clean-deliverable ok:true, scanned:'docx-xml'`；md/html 可把标记藏在候选、让干净侧车掩盖；`<img src=http://evil/x.png>` 与 `<img src=//cdn/y.png>` → `html-single-file ok:true` |
| extraction 仅查 index 行 | `artifacts.js:114-170`（只查每源有 row 且 status 合法；不查 extractor/meta/blocks/哈希/失败映射）、`:172-211`（integrity 只遍历 row.files/hashes，从不自动运行）；HEAD `src/extract/contract.js:817,908` 已更强但未接线 | `S001` + `{"sourceId":"S001","status":"ok"}`（无 files/hashes/extractor/blocks/meta）→ `extraction-complete ok:true` |
| outline 0 页通过 | `render.js:351-397`（`units/units.jsonl` 缺失/无 slide 行 → `slidesTotal=0` 仍可过；unplaced 只查形状；slideNos 任意整数；HEAD 无任何代码写 `units/units.jsonl`） | 无 units + sections `[{S1,slideNos:[1]},{S2,slideNos:[2]}]` + `unplaced:[{unitId:'SL-999',reason:'随便'}]` → `outline-valid ok:true`（`scope.slidesTotal=0`） |

- **共同根因/修复方向**：`src/gates/builtin` 另写了一套弱实现，未复用 HEAD 已提交且更强的 `src/extract/contract.js`、`src/render/{clean,html,final-map,record}.js` 校验器；建议直接委托，或按 PR-04/07/08/09 的完整校验器替换并补反例测试（以 `code+scope` 断言，不只看 `ok:false`）。`claims-sources` 的 quote 必填性在规格 §6.3.1 与 §3.7.3 措辞有张力，需先定口径。

### BL-10 `faithful-reconstruct` 必失败 + 真实内置流程未验证

- **位置**：`src/gates/builtin/claims.js:463,468`（草稿路径/行 artifact 写死 `30_draft/draft.md`）；`src/gates/builtin/render.js:88-89`（只哈希 `30_draft/draft.md`）；`src/run/verify-subject.js:46`、`src/evidence/build.js:269`、`src/render/record.js:506-507` 同类假设；`workflows/faithful-reconstruct.yaml:165-168,186-189,200-216`（草稿 `30_draft/textbook.md`；write/render 声明 `image-placement`）；`gates/builtin/index.js:75,89`、`render.js:399-409`（`image-placement` 固定 `CHECK_NOT_IMPLEMENTED`）；`catalog.js:70`、`evaluate.js:70-75`（faithful 的 image 单元触发引擎追加）。另：真实 `plan` 阶段的 `plan-board` 要求 ≥1 个 producer 任务，而 HEAD `api.js:102-108` 的 `taskAction`/`ledgerAction` 为 `NOT_IMPLEMENTED`，无任何创建任务路径。
- **影响**：faithful-reconstruct / ppt2book 在 write/render 必失败（`TRACE_ARTIFACT`、缺 `30_draft/draft.md`、`image-placement`）；真实 general-refine/review-guide 也会在 `plan` 因无任务而失败。`runtime-definitions.test.mjs` 只有 3 个测试（digest-card 启动、requirement 审批进 extract、extract fail-closed），**真实内置流程的 T2–T9 全部未通过**；T1–T14 只在 `fakeWorkflow/fakePreset` + `writeRenderFixture/verifyPass` 手写文件上验证。
- **必须修**：草稿/产物路径按 `stageDef.artifacts` 或需求/格式解析，`slide-outline` 时 `S#` 取 `15_outline/outline.json` sections；同步 verify-subject/evidence/render record；PR-09 实现 `image-placement`；PR-05 实现任务板接线；补 faithful 与内置 general-refine/review-guide 的 T2–T9 测试。**在修复前，任何“内置流程/三流程 E2E 通过、T1–T14 已验收”的表述都不成立**。

---

## 3. Non-blocking（按 PR 收口；含必须修的诚实性/正确性项）

### 3.1 Runtime 生命周期

| ID | 发现 | 证据 | 建议 |
|---|---|---|---|
| NB-R1 | verify 完成后修订 `acceptance` → reconfirm 通过后 verify **卡死**：VT 不重开、subject 不含 requirement.acceptance，`submit(verify)` 持续 `ACCEPTANCE_STATUS_CONFLICT`，owner 无引擎路径重验 | `revise.js:160-186`、`approve.js:472-504`、`verify-subject.js:29-52`、`submit.js:294-303`；子审查复现 | reconfirm 通过且 affects 含 requirement 时重开 VT；或把 acceptance/需求哈希纳入 verify subject；失败时重开受影响 VT；补测试 |
| NB-R2 | `reopenState` 对无对应 gate / 合并确认的流程误清 requirement/plan 确认（`reqIdx===-1` 恒清） | `stage-plan.js:98-113`；复现：custom 单 gate `confirms:['requirement','plan']` + final reject reopen draft → 两者 invalidated | 记录 confirmation 来源 gate index，仅 `targetIdx <= 来源 gate` 时失效；补 merged/custom reopen 测试 |
| NB-R3 | final 批准后（approve-only@publish）再关键 revise → change 通过后沿用旧 final 批准发布；completed 时 `confirmations.final=invalidated` 而 `humanApproval=approved` | `revise.js:167-186`、`approve.js:472-504`、`submit.js:121-137`、`publish.js:173-181,220-302`、`recover.js:66-79`；子审查复现 | final 批准后禁止 critical revise，或要求重新 final approve；`validateState`/invariants 增 completed 的 confirmation/approval 一致性；补测试 |
| NB-R4 | 自定义 `directories.work` 支持不一致：`listRuns` 忽略、嵌套 work 目录 `status` 报 `RUN_UNREADABLE`；预设/命令支持 `--set workDir` | `status.js:295-296`、`resolve.js:19-53`；复现：`work:'work'` → listRuns count=0；`work:'nested/work'` → RUN_UNREADABLE | 从 requirements/索引枚举 work dir；`findRunDir` 支持嵌套/按 requirement；补测试 |
| NB-R5 | `submit/approve/revise` 省略 `run` 也默认选“最近 active run”，超出 §5.10 允许范围（仅 status/task/ledger） | `submit.js:180`、`approve.js:263`、`revise.js:95`（`allowOmit:true`）、`resolve.js:45-76`；复现 | 与 lead 对齐；按 §5.10 则缺 run → `RUN_REQUIRED`；补多 active run 测试 |
| NB-R6 | 公开 `recoverRun`/`recoverIfNeeded` 不持 run 锁、不 `assertOwned`（`getRunStatus` 自己有锁） | `api.js:91-100`、`recover.js:473-481` | 包 `withRunLock+assertLeaseOwned` 或降为内部 helper；补并发测试 |
| NB-R7 | stage 记录无 `gate`，`nextFor/nextActions` 用 `cur.gate` → reason 显示 `gate=undefined`，需求门不提示 `materials_revise` | `schema/state.js:118-134`、`status.js:54,99,144` | 从 workflow stageDef 取 gate；补 status 断言 |
| NB-R8 | `askHuman.via` 缺省为 `userQuestions`：未显式标 via 的回调会计为人工批准 | `approve.js:370-386`；`publish.js:230`、`recover.js:73`、`evidence/build.js:104` 据此判 `approved` | 缺省/未知 via 不计人工（`none`）；host 仅对真实 `userQuestions` 设 via；补测试（与 A8 边界一致） |
| NB-R9 | T11 的“新增 major/blocking 缺口”触发 reconfirm 未实现（`gap-add` 不存在）；`reconfirm:'never'` 只 invalidate confirmations 不更新确认 | `api.js:102-108`、`revise.js:160-186` | PR-04 落地 gap-add 时接判定并测试；明确 never 模式语义 |
| NB-R10 | VT claim/submit 先 `writeBoard` 后 `writeState`（无 journal）：中间崩溃令 `state.dataRevisions.board` 落后 `board.revision`、claim 时 `verifierSessionIds` 未记；`recover` 不校正（下次 verify 写动作自愈） | `run/verify.js:457-465,543-550`、`board-lite.js:78-86`、`recover.js` reconcileNoJournal | 属 RB-3 数据写；PR-05 完整 board 时统一事务/对账；补崩溃测试 |
| NB-R11 | commit 前不做 `validateState`/`assertValidState`；无 `gatesPassed` 字段（门结果靠构造与测试）；completed+invalidated 也能落盘 | `schema/state.js:521-584`、`src/journal.js` writeState、`status.js:281,316` | commit 前校验（或测试用 `checkStateInvariants`）；把 completed 一致性规则进 schema |
| NB-R12 | 部分测试断言偏弱：恒真/自比较/过宽 OR（`runtime-lifecycle.test.mjs:377` `... || true`；`:59` 后半覆盖前半；`runtime-failures.test.mjs:335` 自己比自己；`:350` 接受 4 种错误；`runtime-verify.test.mjs:170` 两种皆可）；`makeAskHuman` 直接返回 `decision`，绕过真实答案形态→`parseHumanAnswer`（仅单测覆盖解析）；T5 verify 失败→重开→归档→重验闭环无生命周期测试；TEST-GATE-04“non-owner 不提问”未断言 asked 不增 | 见左；`runtime-fixtures.mjs:192-200` | 收紧断言到固定 code/字段；加 T5 闭环、真实答案形态、多 VT/多域、并发 approve/revise/resume 用例 |
| NB-R13 | `revise` 只检查 `sources.dirs` 不增，`include/exclude` 放宽可在 revise 被接受（+1），下次 submit 才以 `MANIFEST_TAMPERED` 失败 | `revise.js:65-75`；`gates/builtin/artifacts.js` manifestIntegrity 用当前 sources 枚举对比冻结清单 | revise 时按冻结清单校验 include/exclude 不扩大（或明确文档化晚失败）；补测试 |
| NB-R14 | `waived/none` 的 submit 自动发布 revision 为 +2（submit +1、publish +1），未见测试断言；approve 合并门路径用 preparedState 为 +1；规格对 waived submit 未给唯一口径 | `submit.js:357-397`、`approve.js:606-619`；TEST-GATE-02 未断言 delta | 与规格/测试固定口径（建议 +2 并写明，或统一单事务 +1） |

### 3.2 证据（含浅校验边界与报告过度宣称）

| ID | 发现 | 证据 | 建议 |
|---|---|---|---|
| NB-E1（高优先） | 生成报告写死“`--deep` 重跑 claim/gate”，但 deep/CLI/复跑未实现；`reproductions.json` 无 §7.4 的 inputs/output.sha256，命令指向不存在的 `bin/materials.mjs` | `evidence/report.js:149`；`evidence/verify.js:2,11-12,224-231`；`api.js:117-121`；全仓 `--deep` 仅此一处；无 `bin/` | deep 属 PR-10；在实现前**删除 `--deep`/可复跑暗示**，改为明确披露“浅校验、未重跑 claim/gate”；按 §7.4 产出复跑条目或暂不声称 |
| NB-E2 | 浅校验边界：只校验 manifest 自洽+哈希+report 重生成+requirements 链+deliverables；**不**比对 manifest 的 workflow/preset/rubric/sourcesManifest/candidate/sealedAt 与 state，不比对 board per-task report 哈希 / approval subjects / 来源文件哈希；同步改证据文件+manifest 或对 completed run 改 per-task 报告后调 `buildEvidence` 重封存均可 `ok:true` | `evidence/verify.js:55-168,179-208`；`verify.js:128-137`；`evidence/build.js:552-596`；子审查探针 A/B/C/H | 规格 §7.5.4 的浅校验不要求重跑 claim/gate；但应把可廉价比对的锚点（evidence manifest 关键字段 vs state、`sourcesManifestSha256`、board `reportSha256`、approval subjects、复跑 schema）纳入浅校验；deep 归 PR-10 并补 TEST-PROOF-04；负例仅一条 deliverable drift，补证据文件/manifest per-task 报告篡改测试 |
| NB-E3 | `checks.json.attempts` 缺最后一次 publish（及失败历史）：publish 先封存证据、后 `recordCheckAttempts`；commit 重建证据也先于追加 attempt | `evidence/build.js:228-243`；`run/publish.js:550,564-573`；`run/submit.js:313-317,366-370`；探针：封存 attempts 19 行 vs checks-history 21 行（publish 2 行缺） | 调整顺序或把本次尝试纳入 evidence；补断言（含失败尝试） |
| NB-E4 | 完成态报告仍写“审批候选…（未发布）”：`report.js` 读 `artifacts.candidateMatches`，实际字段 `candidateMatchesDeliverable` | `evidence/report.js:67`；`evidence/build.js:264` | 改用正确字段；完成态断言报告写“与交付物字节一致” |
| NB-E5 | `buildEvidence` 对 completed run 反复重封存：`sealedAt`/报告哈希每次变、无锁、无事件 | `evidence/build.js:403-408,524-535,580-596`；探针 sealedAt 三次递增 | 保留首次 sealedAt 或重设并记事件；锁内重读 state；补幂等测试 |
| NB-E6 | `verification.json` tasks 缺 `reportSha256`；`generatedAt` 是证据生成时间；finding status 未限定；role 会话复用/空 verifier 时 `disjoint=true` 未披露（同一 session 可 claim verifier+reviewer 两个 VT） | `evidence/build.js:187-225,408-409`；`run/verify.js:276-297`；探针 3/4；`run/verify.js:375-385` | 补 `reportSha256`；限定 finding.status（open/resolved）；记录 sessionsByRole/reusedSessionIds；空 verifier 标不适用；报告不得写“角色独立”过度表述，并写入 §7.7 局限 |
| NB-E7 | 报告 §5–§9 内容未达 §7.5.3 固定章节要求（缺 per-task 角色/覆盖/会话、rubric 自报 vs 重算、humanReview；§7.7 局限未进报告/README）；provenance 把混合模型产出（coverage/gaps/requirement-trace）整文件标 `engine-verified` | `evidence/report.js:101-161`；`evidence/build.js:28-44`；README 仍 v0.1 | PR-10 补齐报告章节与局限；混合文件用最保守整文件标签或子字段标注 |
| NB-E8 | `verifyEvidence` 缺 manifest 快速路径不返回 `exitCode`；`evidence-bytes` 非整数静默跳过 | `evidence/verify.js:48-50,113,220` | 统一返回结构（exitCode 3/2）；非法 bytes 记 issue；issue 增机器可读 code（EVIDENCE_TAMPERED/INCOMPLETE） |
| NB-E9 | 证据/guard/CLI 未接线：无 `bin/`、无 v0.2 工具，`index.js` 仍只保护 `.workflow` 与旧 `runs/`（不保护 evidence/requirements/deliverables/board/ledger）；`commands.validators=[]` | `index.js:22,54-92,95-178`；`api.js:100-121` | PR-06/10 接线时纳入验收；接线前对外不得暗示这些能力；guard 至少覆盖 evidence/requirements/deliverables 并补测试 |

### 3.3 Gates 其余（非 fail-open 阻断项）

- **占位/未完成**：`command` 固定失败（`gates/builtin/index.js:48-60,89`，PR-09 前不可用，fail-closed 正确）；`render-record-valid` 的模板“启动快照”是占位常数（`start.js:232` `templatesSnapshot=hashCanonical({files:[]})`），未校验 `render-notes.json`/模板 path/name（`render.js:90-124`；HEAD `src/render/record.js:195,489` 已更强）；`final-map-valid` 允许 `adapter` 缺失（`render.js:199`）；`authority-valid` origin 白名单 `manifest` vs 规格 `manifest-default`/`supplemented`（`claims.js:308-314`）；`citation-policy`/clean 的 references/none 规则弱于 §9.7.3（`text.js:283-294,399-435`）；`forbidden-patterns` 允许空模式条目（`text.js:189-193`）。
- **语义待定**：`tasks-complete` 空范围在 `required=false` 时也失败（`gates/builtin/verify.js:189-192`）；`plan-board` 允许当前阶段 custom 任务（`:210-211`）；`allowNoKeyClaims` 在 triangulation 可过但 render/internal-markers 的空范围规则可能拒（`claims.js:198-203` vs `render.js:303-307`、`text.js:261-275`）。
- **接线/死代码**：`gates/builtin/publish.js` 两个 gate 函数未被 `run/publish.js` 调用；publish 记录的 `publish-integrity`/`cleanup-check` 是 `run/publish.js:271-274` 合成的 `ok:true`；`cleanup-check` 的 evidence 哈希/需求哈希一致性不在 publish 前置中执行（证据封存另一步）。建议真实调用或移除注册/合成项，避免 `lastChecks` 的 `ok:true` 被误读为实际运行。
- **evaluator 小口**：`stageDef.checks` 中非对象/type 非字符串被 `continue` 静默跳过（`evaluate.js:59-64`）；check 返回 `{ok:true, failures:[...]}` 时 evaluator 保持 ok（`:188-197`）。内置 check 不这样返回、定义加载期会拒非法项，风险低；建议收紧。
- **测试**：`gate-*.test.mjs` 仅 13 测试；缺行为测试的检查见 BL-9；多数负例断言了具体 code/scope（可信）；`gate-render` 的 clean 用例同时改 sidecar 与 candidate，无法发现“只扫侧车”；render fixture 的 `template.sha256` 直接等于占位快照。

### 3.4 存储修复、formal 与工程

- **前轮 BL-2 关闭（协作式同代写者威胁模型内）**：`src/lock.js` 新增原子 takeover claim（`lock.js:508-523` `mkdir(<lockDir>.takeover)`；`claim.json`）+ claim 下单次重读（`:546-592`：当前 owner 存在、token==observed、同 hostname、pid dead，否则放弃）+ 仅 claim 持有者 rename（`:599-611`）+ quarantine 校验/恢复（`:613-658`）+ claim 释放仅 token 匹配（`:394-452`）；陈旧/空 claim 绝不自动打破（`:27-30`、`:1138-1155`，超时 hint 给出人工删除路径）；`heartbeat`/`assertOwned`/定时器 token mismatch 均置 `lease.lost` 并抛 `LOCK_LOST`（`:241-251,864-979`）；`withLock` 回调后复查（`:1385-1418`）。`assertLeaseOwned` 已接 runtime 提交点（approve/publish/submit/revise/resume/verify/start/status 共 40+ 处，如 `publish.js:518,522,548,553` 紧邻 writeState）。测试：`store-lock.test.mjs:618`（stale observation 慢等待者 C 在 N 合法取得锁后放弃、不移动 N 锁）、`:685`（claim 下 owner 变化/半写/alive 放弃）、`:784`（陈旧 claim 不自动打破）、`:893`（lease lost）、`:1003`（3 进程并发接管恰一持有）、`:1037`（8 进程 claim 串行）、`:1085`（release/takeover 竞态）均通过。
  - 残余（非阻断）：claim 持有者崩溃/claim 清理失败会阻塞后续接管，需人工删 `<lockDir>.takeover`（safety over availability；超时 hint 已有，建议补测试与公开排障说明）；重读→rename 之间被**外部/旧版本**删锁并让 N 取得的理论窗口（协作式威胁模型外，`lock.js:61-67` 已声明；如扩展威胁模型需新持有者检查 claim 或 generation/fencing）。
- **前轮 BL-3 关闭**：`fsx.js:385-467` `parseJsonlTolerantText` 仅容忍 EOF 无换行尾片段与“最后一条非空坏行”；中间损坏仍 `INVALID_JSON`、带物理行号、不改文件；`journal.js:348-384` `repairEventsTail` 先原子备份 `events.corrupt-<stamp>.log` 再原子替换；`appendEventsIdempotent`（`:416-454`）与 `recover`（`:722-736`）在任何追加/分支前修复并加 finding；`readJsonl` 严格语义未变。测试：`store-fsx.test.mjs:569`、`store-journal.test.mjs:946`（中间损坏 fail-closed + 尾行恢复两类分开，旧断言未被改弱）、`:1069`（`after-events-partial` 真实子进程 exit 137 → roll-forward、事件不重复、备份/finding 正确）、`:1252`（中间损坏保留 journal、人工修复后继续）。**未发现破坏旧测试/恢复窗口兼容**。
  - 残余：无换行的**完整合法 JSON 尾行**也会被隔离进 backup（`fsx.js:446-452`，测试固化）；对带 journal 的事务事件会按 txId 重补，但 `run/recovered`、`publish/failed`、verify 数据事件等非 journal 追加若恰在此边界会离开 live 日志（备份仍在）；`appendEventsIdempotent`/`repairEventsTail` 自身不持锁，依赖调用方持 run lock（当前 runtime 均持锁），建议 JSDoc 标注/加断言；`events.corrupt-*` 的运维恢复说明。
- **Formal（85aecba）**：`node scripts/formal.mjs` 重跑 exit 0（WSL 默认 Ubuntu-26.04、Java 25、jar SHA 校验一致、TLC 2026.12.27.014309）：StageMachine 正 pass（211,147/82,110，depth 25，left 0）；ConcurrentCommit 正 pass（1,936,672/718,560，depth 49，left 0）；`neg-skip-gate` exit 12（41/38，depth 5，`TLA02_GateBeforeAdvance`）；`neg-no-cas` exit 12（1,479/628，depth 10，`TLA04_AtMostOneCommitPerRevision`）；`neg-ttl-breaks-live` exit 12（6,175/2,308，depth 14，`TLA04_LockMutualExclusion`）。稳定观测（子审查多次复跑）：`neg-ttl-breaks-live` 的 trace 确为 stale-observation 时序（死 A → N 合法取得 → 旧观察者盲抢），**stale observation 已入模**；正 cfg 22 条不变量（新增 `TakeoverOnlyClaimHolder`/`TakeoverOnlyObservedDeadToken`/`AbandonOnStaleObservation`/`StaleClaimNotBroken`/`NoUnsafeTakeover`/`LeaseLossObservable` 等）；README §7.6 已列 T1、T4/T5、T14、T16、RB-3 未建模，§9.3 明示不是 T1–T16 全覆盖。**判定非假通过**。
  - 残余（非阻断）：负对照仍 3 个，stale observation 复用 `neg-ttl-breaks-live`（其 `UnsafeStaleTakeover` 同时撤销 claim 与重读），**没有独立“持 claim 但不重读/错误比较”“自动打破陈旧 claim”的负对照**；如不补，README 不应把“claim 下重读”单独说成已被负对照验证。NB-8 未落实：`scripts/formal.mjs:374` 正对照未要求 `statesLeftOnQueue===0 && statesGenerated>0`（当前实际满足，建议小改）。README 负对照状态数与实跑有波动（skip-gate 35/33 vs 41/38 等；README 只说明部分波动）——建议标为“某次代表性运行”。CI `formal` job 用 `ubuntu-latest`+Java 17，纯 Linux 路径 README 自述未实测，将首次走该分支，建议实跑/观察。
- **CI/工程（除 BL-1）**：`manifest` job 的 JSON 清单本地通过（6 个文件），但硬编码引用 `workflows/materials.json`（`ci.yml:49`）；该 v1 文件仍在 HEAD（`DEF_LEGACY_V1` warning），按 v0.2 将移除，移除时须同步改清单。`definitions:validate` 默认 `requireTemplates=true`，模板缺失会红（好）；模板 19 个已交付；`workflows/materials.json` 仍被旧 `index.js:22` 读取。
- **集成未接线（不可宣称）**：根 `index.js`/`engine.js` 仍是 v0.1（只 import `./engine.js`、4 个旧工具、guard 只看 `.workflow`/旧 `runs/`）；`src/api.js` 的 `previewFromInvocation/startFromCommand/assessIntake/parseCommandLine` 仍 `NOT_IMPLEMENTED`（尽管 `src/requirement/intake.js`、`materialize.js` 已提交且被 nl-* 测试），`startRun` 用 `src/run/requirement.js` 自己的 `materializeRequirement`——两套物化逻辑有漂移风险；`src/render/**`、`src/extract/**` 未被 runtime 调用（render 阶段测试全靠 `writeRenderFixture` 预写 `50_final/render.json`、`final-map.json`、侧车、候选；引擎不生成这些）；`ledgerAction/taskAction/migrateRuns/recheck/reproduceClaim` 为 `NOT_IMPLEMENTED`；README/CHANGELOG 仍 v0.1；`package.json files` 仍旧；T16 未实现；无 real Host/Desktop 探针、无真实子代理 spawn、无真实 OS 并发 approve/revise/resume。**因此不能宣称：T1 命令/NL 准入完成、T11 gap 触发、内置流程 E2E、T16 迁移、deep 证据、完整 VT/ledger/board、发布门禁。**

---

## 4. 已关闭项与正面确认

1. **RB-2 / B-03 主路径（前轮 BL-4 的核心）关闭**：`src/run/publish.js:441-589` 真实 `publishCommit`：precheck → tmp → journal(publish) → rename → 哈希复核 → evidence seal（`completed.revision`）→ 单次 `writeState(completed)` → events → idempotency → remove journal；`approve(final)` 正常路径同一 `newState` 含 approvalRecord + approval done + publish done + completed + outcome，revision 仅 +1（`tests/unit/runtime-lifecycle.test.mjs` TEST-GATE-07：无中间 publish state、无第二 journal、deliverables 仅交付物、证据封存于最终 revision）；失败降级 approve-only +1、`submit(publish)` 重试成功再 +1（总 +2）、重试失败不重复批准（`runtime-failures.test.mjs` 两测试 + `runtime-recovery.test.mjs:424-478` 两个 roll-back 故障点）。故障注入：`after-publish-rename/after-publish-evidence/before-publish-state/after-publish-state/before-journal-remove` → roll-forward 不判失败；`after-publish-journal/before-publish-rename` → roll-back 后 approve-only +1、保留批准、重试总 +2；无 journal：dest 匹配 → completed（不隔离）、不匹配 → 隔离到 `50_final/publish-failed/`、completed 后漂移只记 `publish/drift-detected` 不改文件。这些是真实子进程 exit 137 + 真实文件/哈希断言，**非空转**。
2. **锁（前轮 BL-2）与 events 尾行（前轮 BL-3）**：见 §3.4，关闭；`assertOwned` 已接 runtime 提交点。
3. **T1–T14 的 fake 流程主路径**：T1 start（staging/4 处占用/并发/幂等/崩溃恢复）、T2/T3（gate 失败保持 current、attempts/lastChecks、manifest 篡改）、T6（requirement/plan/final 审批、合并确认、policy auto、无审批）、T7（stay/reopen、VT 重开归档、records/events 保留）、T8/T8a/T9/T10（单一 publish、失败降级、重试、subject 变化/篡改）、T12/T13（reconfirm 阻断、change approve/reject、revise 允许/禁止字段、旧快照、崩溃回滚）、T14（单次交接、旧 owner 只读、二次接管拒绝、新 owner 继续）均有真实断言；`runtime-recovery` 的 `after-state-write`/`before-journal-remove`/`after-events-partial` 等用真实子进程。**但仅限 fake workflow/fixture；见 BL-10 与 §3.1 的缺口。**
4. **角色闭合（轻量 VT）**：owner/producer 不能 claim（`NOT_A_VERIFIER`/`VERIFIER_IS_PRODUCER`）；claim 即写 `verifierSessionIds`；submit 仅 claim 会话且租约有效；报告会话=提交会话；verifier 的 submit/approve/revise/resume 被拒；state schema 强制 owner∈producers 且两集合不相交；VT claim/submit 只推进 `board.revision` + `state.dataRevisions.board`，不推 `state.revision`（`runtime-verify.test.mjs` 实测：rev0 不变、board 增、`dataRevisions.board==board.revision`）；校验报告结构/关键结论/验收/开放 finding/subject。**边界**：“独立”仅=不同 session id，不能证明是新 spawn 而非 fork/同模型另一会话；这是 ADR-0009 已声明边界，不是实现缺陷；同会话可顶替 verifier+reviewer 且证据未提示（NB-E6）。
5. **求值框架 fail-closed 正确**（framework 层）：未知 type（即使绕过加载期）→ `CHECK_NOT_IMPLEMENTED`+fail；抛错 → `CHECK_THREW`/保留 `CHECK_CONFIG_ERROR`；非对象/缺 scope → fail；`examined===0` 除非 `allowEmpty:true`+非空 `emptyReason` → `VACUOUS_CHECK`；`min-chars` 缺/非整数、未知 `requirementField`、缺文件、空 `json-gate`、空 `required-sections` 等配置错误=fail；`required-artifacts` 空声明在 work 阶段是 `CHECK_CONFIG_ERROR`、verify/publish 允许空并说明；`manifest-integrity` 校验清单哈希/增删改来源并有测试；`checks:[]` 的 work 阶段有 artifact 时仍跑隐式两项（通过），无 artifact 时失败——**未发现“空 checks 被误判通过”**（与 §3.3.2 一致）。
6. **审批 subject 绑定的正常路径**：final 提问期间候选变化 → `SUBJECT_CHANGED_DURING_APPROVAL`（无记录/不推进）；plan/requirement subjects 用文件/board 哈希并在 phase 3 复核；publish 前置校验 approval.subjects 与当前 candidate/sidecar/traceability/final-map/report/gaps 一致；approve-only 后候选被改 → `APPROVAL_SUBJECT_MISMATCH` fail、还原后可重试（TEST-GATE-05）。**缺口是 verify/clean 之后、final 审批前的替换（BL-4）与报告字节/会话（BL-2）。**
7. **evidence 的正面**：证据在每次控制 commit 重建（in-progress，`generatedFromRevision=state.revision`）、publish 封存于最终 revision；TEST-PROOF-01 覆盖布局/哈希/字节/provenance/generatedFromRevision/humanApproval；报告对未审批/等待/进行中如实警示；`waived/none/merged/test-double` 不提升 humanApproval（`approved` 仅 `decidedBy==='human' && actor.via==='userQuestions'`）；报告篡改（只改 report 或 manifest 哈希）会被重生成不一致检出；缺文件/多文件能检出；缺件/落后由 status/recover 重建；完成态 deliverable 漂移只记事件不改文件、verify exit 3（`runtime-recovery.test.mjs:575-600`）；provenance 对 claims/conflicts/verification 用 model-attested、approvals 用 human-attested、checks/artifacts 用 engine-verified，整体方向保守。**限制与过度宣称见 BL-3、NB-E1…E9。**
8. **定义/模板/CI 配置**：`npm run definitions:validate` OK（3/7/7/base-v1/9 commands；templates 19 present/0 missing；仅 v1 legacy warning）；`workflows/*.yaml` 的 3 流程阶段序列与规格一致；open-book 默认 html、双哈希通过（前轮已验证，本轮未重复逐字）；CI 已含 test-linux/test-windows、manifest（`node --check` 覆盖 `src scripts tests`）、definitions、formal。CI 实际未在本地运行（仅等价步骤）；见 BL-1。

---

## 5. 建议的收口顺序

1. **先修工程红灯（BL-1）**：提交/内联 `def-helpers.mjs`；CI test/definitions 加 `npm ci`；用 `git archive HEAD` 干净副本跑 `npm test` 留证。
2. **修运行层四个局部 fail-open（BL-2/BL-3/BL-4/BL-5）**：`verification-complete` 绑定 `task.result`；rubric 阈值只取快照；final/publish 前重算 VT subject + 重跑 clean；审批只接受固定选项 id/label。每项补负例（报告篡改、阈值下调、verify 后替换候选、自由文本关键词）。
3. **修两处事务/一致性（BL-6/BL-7）**：waived/none 自动发布单事务或显式待发布+重放续跑 + 无 journal 以候选哈希为期望；revise 用新需求构建证据 hooks；补对应崩溃/重放/verify 测试。
4. **gates 收口（BL-8/BL-9/BL-10）**：先把引擎不可关闭集合与“声明不能替换”落地；领域检查委托 HEAD 已有的 `extract/contract.js`、`render/clean.js`、`render/html.js`、`render/final-map.js`（或按 PR-04/07/08/09 完整实现）；faithful 草稿路径按定义解析 + PR-09 image-placement；PR-05 任务板接线后跑通真实内置流程；在此之前对外表述收窄。
5. **证据/文档（NB-E*）**：立刻删除 `--deep` 过度宣称；随后按 PR-10 落地 deep、复跑 schema、checks attempts、sealedAt 稳定、report 章节与 §7.7 局限；补 TEST-PROOF-02/03/04 负例。
6. **生命周期边界（NB-R1…R14）**：至少 NB-R1/R2/R3/NB-E6 的语义在 PR-04/05/07 前定稿并加测试；NB-R6/R8 是安全边界，建议尽早修。
7. **formal 小补**：独立 `neg-claim-no-reread`（或 Bug 分支）、NB-8 判定、README 状态数口径；CI Linux TLC 首跑观察。

## 6. 复现材料与声明

- 干净 HEAD 探针（`git archive HEAD` 导出 + 系统临时目录；工作区未改实现）：
  - `tmp-task26-report-tamper.mjs`（BL-2：revise 报告→改写 pass→submit verify→approve final）；
  - `tmp-task26-stale-verify.mjs`（BL-4：verify/clean 后替换候选→approve final 发布含内部标记候选）；
  - `tmp-task26-autopub.mjs`、`tmp-task26-nojournal-waived.mjs`（BL-6：崩溃窗口重放伪成功；无 journal 错误 dest 被 completed）；
  - `tmp-task26-revise-evidence.mjs`（BL-7：revise 后 evidence verify 失败、status fresh）；
  - rubric 阈值与 `parseHumanAnswer` 的 node 直接调用（BL-3/BL-5）。
  脚本存于 `D:\AI_Lab\dsh\agents\tmp-task26-*.mjs`（仓库外，工作树目录），干净导出运行副本在 `%TEMP%\mw-head-probe-*`；未纳入仓库、未 commit。
- 子审查（gates/evidence/storage-fix/lifecycle）在系统临时目录的夹具与探针未写仓库；结论已由本次复核/干净 HEAD 探针交叉验证，个别仅子审查复现的项在正文标注。
- 本轮只写本文件；未改实现/规格/ADR；未 commit/push。

<!-- END-OF-REVIEW -->
