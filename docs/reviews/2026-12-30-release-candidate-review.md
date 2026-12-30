# v0.2.0 发布前独立审查（release-candidate）：HEAD 095a45c

- **审查人**：reviewer（独立审查员）
- **日期**：2026-12-30
- **候选**：`feat/v0.2-core` @ **095a45c**（= `81a7e46` 集成 + `095a45c` LaTeX Phase 0 / G8 样例 / scripts；`81a7e46` 之上还有 `ead3f49`、`68d9b74`、`8bfc1e4`、`8913c2a`、`e0abfae`、`f90d474`、`246e5b0`、`ad384d2`、`48c1ea6`、`63c7e40` 等）。审查时工作树**干净**；`095a45c` 远端已推送，PR #10 `OPEN`。
- **CI 现状（`gh pr checks 10`，以该命令为准）**：`test (linux)` pass、`test (windows)` pass、`definitions` pass、`formal` pass、`manifest` pass；`mergeStateStatus: CLEAN`。**CI 绿只覆盖单测/定义/TLC/语法，不等于发布门禁通过**（见 RC-B2/RC-B3）。
- **审查期间的 WIP**：本报告结论严格基于已提交 `095a45c`。审查收尾时工作树再次出现未提交 WIP（`M src/run/render-phase0.js` +131 行、`M tests/e2e/{flows,builtin-flows}.test.mjs`、`M harness/results/v0.2.0/{definitions,formal}.json`、未跟踪 `harness/proof/migrate-sample.mjs`、`harness/results/v0.2.0/migration-sample.json`、`migration-workspaces/`、`records/g7.json`、`tests/e2e/fixtures/` 等）——**均未纳入本报告**；若其随后提交为新的 HEAD，相关项（尤其 LaTeX/Office 扩展、G7 记录、E2E 门禁）需重新核验并在新 commit 上重跑 release-gate。
- **方法**：只读审查 + 临时目录对抗探针/副本；未修改实现/规格/ADR；未 commit。子审查在 `81a7e46` 期间并行工作，`095a45c` 的增量由主审独立复核。仓库根运行 `node scripts/release-gate.mjs --out <temp>`（不覆盖 tracked 结果）给出最终门禁；`tests/e2e` 的 LaTeX PDF 用例在 `095a45c` 上单独复跑通过（1 pass / 0 skip / 133s 编译+流程；整文件 164s）。
- **对照**：`docs/specs/v0.2.md` rev4、ADR-0005…0010、`docs/reviews/2026-12-30-runtime-review.md`（BL-2…BL-10）、`SECURITY.md`。

## 结论：**FAIL（当前候选不可发布）**

> **delta 复审更新（2026-12-30，HEAD `3ffb02c`）：结论更新为 CONDITIONAL。** 本节的 FAIL 结论及 RC-B1…RC-B6 详细发现**保留为针对 `095a45c` 的历史记录**。lead 随后提交 `a57bdc0`、`8dfebfd`、`3ffb02c`；经 [2026-12-30-release-candidate-delta-review.md](2026-12-30-release-candidate-delta-review.md) 复审：RC-B1、RC-B4、RC-B5 关闭，RC-B6 核心关闭（残余 fail-opens 降级为已接受 major），G6/G7/G8/G10 证据就绪，reviewer 签署 G12（release-candidate 审查项 `conditional`）与 G13。delta 自身无新增 blocking，但**当前仍不可发布**：G5 仍 fail（无真实质量评审）、G9 仍 pending（无真实 Desktop 安装冒烟）、G2 仍 fail（`3ffb02c` 提交的 `tests.json` 是 `head=8dfebfd` 的失败运行：473 tests / 470 pass / 3 fail，且 stale）、CI 在 `8dfebfd` 两个 test job 仍 fail、`3ffb02c` 未推送、release gate 仍 **FAIL**（签 G12/G13 后仍剩 G2/G5/G9）。未关闭 major 风险、发布条件与签署见 delta 报告第 5–7 节；在这些条件（最终绿色 tests.json、G5、G9、CI 绿、release-gate 全 pass、G8 重采、文档更正）满足前不得发布。**本节以下内容为 `095a45c` 时点的原始记录。**

核心运行层修复是真实有效的：**BL-2、BL-3、BL-4、BL-5、BL-6、BL-7 的原始阻断场景均已关闭**，BL-10 已关闭（含真实 LaTeX PDF Phase 0；我本机复跑通过），BL-8 的“引擎强制检查不可被声明替换”机制关闭，BL-9 的多数反例被强校验器关闭。**但候选仍不能发布**：

1. **已提交代码中的阻断缺陷**：迁移归档并非只读——对被拒写操作先执行 recovery，实测把 legacy 证明包 16 个文件原地改写（`legacy`→`complete`）、追加 events，随后 `evidence verify` exit 3（RC-B1，实测）。
2. **发布门禁本身 FAIL**：仓库根实测 `release gate: FAIL (pass=5 fail=3 pending=5); exit=1`——G2 证据过期（tests.json head=81a7e46 ≠ 095a45c）、G5 缺真实质量结果、G10 打包白名单与 `cordis.patch.yml` 自相矛盾；G6/G9/G11/G12/G13 仍 pending（RC-B2，实测）。
3. **新 E2E 没有接入任何自动化门禁**：`npm test`/CI/G2 只跑 `tests/unit`；8 个 E2E 用例（含真实 LaTeX PDF）只有手工 `npm run test:e2e` 能跑，G6 只是人工签字记录（RC-B3，实测）。
4. **运行层仍有多处 major/阻断**：Phase 0 锁外写无 revision 守卫（LaTeX 编译把窗口放大）；verify 失败后部分错误码不重开 VT 导致 run 卡死；BL-8/BL-9 尚有实测残余 fail-open（HTML 未加引号外链绕过、traceability 草稿洗白、coverage 缩编、authority 快照不一致、多 rubric 只评最后一份等）。
5. 缺真实证据：G5 质量评审、G6 真实中文 OCR/Office/pdftotext/LaTeX 三流程记录、G9 干净 DSH profile/真实 Desktop/真实 `userQuestions` 审批、G7/G11/G12/G13 签署记录；G8 样例为 test-double（`humanApproval:none`，诚实但非人工审批），且 deep 时长对 180s 门禁超时敏感。

---

## 1. 阻断项（Blocking）

### RC-B1【blocking，实测】迁移归档并非只读：被拒的写操作先改写 legacy 证明包

- **位置**：`src/run/submit.js`、`approve.js`、`revise.js`、`resume.js` 的 legacy 拒绝只判 `rec.v1`（`schemaVersion:1`），而迁移归档是 `schemaVersion:2 + legacy:true`；它们在持锁后先调用 `recoverRunLocked`，随后才做 owner/active 校验。`src/run/recover.js` 的 no-journal reconcile 中，legacy manifest `status:'legacy'` 被 `evidenceStatusFor` 判 `stale:true, reasons:['not-sealed']`（`src/evidence/build.js`），满足 `state.status==='completed'` 后走 `buildEvidenceForState(..., seal:true)` 原地重封存。
- **实测**：对同一迁移归档（`req-v1-001`）分别调用 `submit`、`approve`、`revise`、`resume`、`verify claim`，每一次都在返回拒绝错误（或 `resume` 的只读简报）**之前**已发生：
  - 新增 `_dsh/runs/req-v1-001/.workflow/events.jsonl`；
  - `evidence/req-v1-001/` 下 **16 个文件全部改写**（`*` 全部 changed，包括 `manifest.json`、`report.md/html`、`approvals.json` 等），manifest `{status:'legacy'}` → `{status:'complete', legacy:false}`，报告顶部“v0.1 迁移归档”警示被替换；
  - 之后 `evidence verify` → `ok:false, exitCode:3`（`humanApproval-disagrees-with-state`、`legacy/*` 变成 unexpected file 等）。
- **影响**：直接违反 §4.9.2“迁移产物只读历史归档、v1 归档不重验”与 `8bfc1e4` 提交意图；用户只是打开/尝试写归档就永久破坏其证明包。
- **必须修**：在进入锁与 `recoverRunLocked` **之前**，以 `state.legacy===true || state.readOnly===true` 为唯一判据，在 `submit/approve/revise/resume/verify`（写与 claim/submit）、`task`/`ledger` 写、`recoverRun` 统一拒绝 `LEGACY_RUN_READ_ONLY`；`recoverRunLocked`/`reconcileNoJournal` 对 legacy archive 完全 no-op（含 events/evidence/requirements）；`getRunStatus`/`verify next|status` 返回明确只读 legacy 视图。补“拒绝调用后全工作区（含 evidence/**、events、state）字节不变”回归测试。
- **关联**：A-2 legacy status 永久误报 `evidence.stale:true/not-sealed`（`status.js` 跳过 reconcile 后 `buildStatusView` 仍用 `evidenceStatusFor`）；A-3 legacy 拒绝行为不一致（`submit/approve/revise` 返回 `NOT_RUN_OWNER`，`resume` 返回 `ok:true`，`verify next/status` 返回 `ok:true`；`task/ledger` 的拒绝在 Windows 上依赖大小写不敏感的 `runs/<原始大小写>` 偶然命中，Linux 推断会放行到 recover）；A-4 legacy 校验明显弱于 v2（可删 `hashes/actors/budget/changeRecords/confirmations`、伪造 `approvalRecords=[{anything:true}]`、completed 但 stage pending、`outcome.deliverableSha256` 缺失/非 hex、stage kind 非法等均 `ok:true`；普通 v2 只在被注入 `legacy:true`+`readOnly:true`+`migratedFrom` 时才命中，正常 active v2 不命中）；A-5 `migrate` 重跑对“已迁移但证据损坏”直接 `skipped`，不校验 `verifyLegacyEvidence`。这些应随 RC-B1 一并修/收口。

### RC-B2【blocking，实测】发布门禁 FAIL，且提交的证据与候选 commit 不一致

- **仓库根实测**（`node scripts/release-gate.mjs --out <temp>`，HEAD 095a45c）：`release gate: FAIL (pass=5 fail=3 pending=5); exit=1`。
  - **PASS**：G1 定义、G3 形式化（2 正 3 负 summary）、G4 NL replay+基线、G7 迁移、G8 证明包（本次 deep 在 180s 内完成；对负载敏感，证据审查中多次 180s 超时致 G8 fail）。
  - **FAIL G2**：`test evidence stale: head=81a7e46 current=095a45c（重跑 node scripts/harness-tests.mjs）`——`harness/results/v0.2.0/tests.json` 是 `81a7e46` 上生成的 470 pass/0 skip 证据，不是 `095a45c` 的；`release-gate.json` 已提交快照更旧（commit 63c7e40 时代，G2/G4 pass 与现状不符，G8/G10 fail 原因也已过时）。
  - **FAIL G5**：缺 `harness/results/v0.2.0/quality.json`（真实模型评审 + 人工盲评 + 签字不能由脚本生成）。
  - **FAIL G10**：`unexpected files in package (not in §12.1/Q-11 whitelist): cordis.patch.yml`。`package.json` 的 `dsh.bundle.patch: ./cordis.patch.yml` 与 `files` 都必须包含它（DSH bundle 必需），但 spec §4.1/§12.1 白名单与 `scripts/release-gate.mjs` 的 `PACK_ALLOWED_*` 均不含它——**规格/门禁与包需求自相矛盾**，必须走 spec/ADR/CHANGELOG 变更将 `cordis.patch.yml` 纳入白名单并同步门禁，或改为不随包（会破坏 bundle，不建议），然后重跑 G10。
  - **PENDING**：G6（三流程真实 E2E 记录）、G9（干净 DSH profile 安装/真实 Desktop 探针）、G11（文档/治理）、G12（独立审查记录——含本报告）、G13（边界审计）。
- **证据版本一致性**：`G8` 样例 provenance `commit: 81a7e46`（`harness/results/v0.2.0/proof-samples.json`），非 `095a45c`；`harness/proof/collect.mjs` 真实执行（见 §5），但应在最终候选 commit 上重新采集。工作树此前出现的 `harness/proof/**`、`tests.json`、`render-phase0.js` 等 WIP 已在 `095a45c` 提交（工作树已干净），但 `tests.json` 的 `head` 未更新到 `095a45c`。
- **必须修**：在最终候选 commit 上重跑 `npm run harness:tests`（记录 `MATERIALS_REAL_TOOLS` 环境、真实 skip 清单与 head）、重跑 `npm run harness:proof`、补齐 `quality.json` 与 G6/G9/G11/G12/G13 真实记录、解决 `cordis.patch.yml` 白名单；重跑 `npm run release:gate` 至 exit 0 后再发布。注意 G8 的 180s deep 超时（基础样例单跑 142.7s、并发实测 228.7s，子审查多次超时）应优化性能或提高 collector/G8 超时。

### RC-B3【blocking（发布流程），实测】`tests/e2e` 未接入任何自动化门禁

- `package.json` 的 `test` 仍只跑 `tests/unit/*.test.mjs`；`095a45c` 新增的 `test:e2e` 未被 CI、`harness-tests`、G2 调用。`.github/workflows/ci.yml` 的 linux/windows job 仅 `npm ci && npm test`。
- `scripts/harness-tests.mjs` 默认 `--command "npm test"`；G2 只读 `tests.json`；`release-gate` 的 G6 仅校验人工签字 `records/g6.json` 的布尔与 fixtures 列表，**不运行 `tests/e2e`，也不核对其产物**。
- `git grep 'tests/e2e'`（除自身）无 CI/脚本/门禁引用。CI 绿 = 470 个单测绿，**不包含 8 个 E2E**（general-refine/digest-card、review-guide/review-handbook、review-guide/open-book、faithful md、faithful LaTeX PDF、intake-extraction×3）。
- **必须修**：把 `npm run test:e2e` 接入 CI（独立 job，Linux 无 xelatex 时按 `latexSkip` 跳过并如实记录）与 `harness-tests`/G2 证据（记录 e2e tests/pass/fail/skip 与真实环境）；G6 记录至少绑定实际运行产物/commit；修正 spec 中仍写 `tests/fixtures/e2e/` 的旧路径。

### RC-B4【blocking，代码推断】Phase 0 锁外写入 `50_final/**` 且写前不复查 revision/stage（LaTeX 放大窗口）

- `submit.js` 预锁阶段通过后释放锁；**锁外**调用 `runRenderPhase0`（`81a7e46` 的 md/html；`095a45c` 的 latex-pdf 真实 xelatex 编译 2 passes + pdftotext，耗时数秒到数十秒），写 `50_final/candidate/<file>`、`deliverable.txt`、`traceability.json`、`final-map.json`（md/html）/`render.json`；之后才重新拿锁并 `throwStale`。Phase 0 写文件前没有 revision/stage 校验，也不持锁。
- **后果（可推演）**：A、B 两个重叠的 `submit(render)`（同 revision）或一次在 Phase 0 被长时间暂停的调用：B 先提交进入 verify，慢的 A 完成编译后把旧草稿/旧 tex 的候选、侧车、trace、render.json 写到同一路径，再拿锁才因 STALE_STATE 失败，但**文件已覆盖**。verify 阶段不重跑 `render-record-valid`；`finalSubjects`（`subjects.js`）不含 `draftSha256`/`render.json`；`checkPublishPreconditions` 不重跑 render 检查；VT subject 绑定的是“当前磁盘候选+草稿”。结果可能是：候选与 `render.json` 记录的 draftSha/版本不一致、或与 agent `final-map` 的候选哈希不一致，却能经 VT（当前字节）与最终审批发布；只有 `evidence verify --deep` 重放 `render-record-valid` 才能发现 drift。LaTeX 下候选是编译产物、`final-map` 是 agent 写并被 Phase 0 记录 sha 的——A 覆盖后 final-map 与候选的绑定只会在 render 阶段 gate 重算，后续阶段不重验。
- **其他 Phase 0 问题（minor，实测/代码）**：草稿读取与 `hashFile` 是两次读（TOCTOU：记录新草稿哈希而候选用旧内容渲染）；Phase 0 在读取/校验 trace 之前先写 candidate+sidecar，失败时残留半成品（实测缺 `30_draft/traceability.json` 时抛 `TRACEABILITY_INVALID` 但 candidate/sidecar 已写；下次 submit 会覆盖，不推进）；`artifact-stability` 只覆盖声明产物（md/html render 仅 `{{candidate}}`），sidecar/trace/final-map/render.json 不在其内；失败 try 不清理。
- **必须修（发布前）**：把 md/html 的 Phase 0 放进 run 锁内；LaTeX 编译改为“临时目录生成 → 拿锁 CAS 校验 revision/stage → promote”，或至少在写每个 50_final 文件前复查 revision/stage 并在 stale 时不写；把 `draftSha256`/`render.json` 摘要纳入 final approval subject，或在 approve/publish 前重跑 `render-record-valid`；草稿一次读取同一 buffer 求哈希；失败清理临时产物；补并发/延迟注入测试。
- **LaTeX 分支专项结论（重点）**：**未发现伪造编译/绕过 gate 的路径**——候选只在 `compileLatex` 真实成功（exit 0 且 PDF 非空）后写出；失败抛 `LATEX_COMPILE_FAILED` 且不写新候选；`render.json` 记录真实 `xelatex` argv/exitCode/buildLog/pdf hash；agent `final-map` 的 `candidate.sha256` 由 `final-map-valid` gate 与真实候选比对；`template.tex` 由 `prepareLatexBuild` 在编译前用启动模板快照覆盖，故 `clean` 排除 `template.tex` 安全（其内容恒为引擎模板；`textbook.tex` 与侧车仍扫描）。实测 openout 只能写 `-output-directory`（`50_final/build`）内文件，`openout_any=p` 拒绝 `..`/绝对路径/子目录 escape；`shell_escape=p`（restricted）。**残余风险**：未显式传 `-no-shell-escape`；`openin_any=a` 允许编译读取任意本机可读文件并排入 PDF（模型本身有读工具，SECURITY 声明材料/模型信任边界与 shell 绕过；建议仍加 `-no-shell-escape` 并在 SECURITY/G13 明确 LaTeX 编译的文件读取能力）；`collectTexSources` 仅扫 `50_final/build` 顶层非 template 的 `.tex`（不递归；有 pdftotext 时侧车覆盖渲染内容，pdftotext 缺失回退 tex-source 时子目录 `\input` 内容不在扫描内——环境有 pdftotext，G6 要求真实 pdftotext）；`runDir` 作为 xelatex cwd 虽被 openout 限制，仍建议编译 cwd 移到 build 临时目录。

### RC-B5【blocking（可用性），实测】verify gate 失败后部分错误码不重开 VT → run 卡死在 verify

- `submit(verify)` 失败只在命中 `REOPEN_CODES`（`VERIFY_SUBJECT_STALE/REPORT_TAMPERED/SESSION_MISMATCH/VERDICT_FAILED/OPEN_FINDING/FINDING_STATUS_INVALID/REPORT_INVALID`）时重开 VT（`src/run/submit.js`）。`RUBRIC_THRESHOLD_FAILED/RUBRIC_NOT_PASSED/RUBRIC_MISSING/RUBRIC_*`、`ACCEPTANCE_STATUS_CONFLICT`、`VERIFY_KEY_CLAIM_UNCOVERED`、`VERIFY_ACCEPTANCE_UNCOVERED`、`VERIFY_DOMAIN_UNCOVERED` 不在列；`verifyAction claim` 对 done 返回 `TASK_NOT_CLAIMABLE`，`materials_task` 不处理 VT。
- **实测**：rubric 评分 1（阈值 3/4）、报告顶层 pass → 报告被收下、`submit(verify)` 失败 `RUBRIC_THRESHOLD_FAILED/RUBRIC_NOT_PASSED` → VT 仍 `done/attempts:1`，再次 claim `TASK_NOT_CLAIMABLE`，再次 submit 同错；`status.nextActions` 仍是无效的 `materials_submit`。acceptance 报告 `[met,partial]` 与 trace=met 类似（`ACCEPTANCE_STATUS_CONFLICT`）；自定义 task 只 covers citations 时 `VERIFY_KEY_CLAIM_UNCOVERED` 同样卡死。唯一引擎内绕路是 `revise(acceptance)`→reconfirm→`approve(change)`（实测可重开 VT），非常规且不适用 rubric 失败。
- **影响**：验证者提交了“submit 期通过、gate 期被拒”的报告（rubric 不达标是正常可达失败）后，run 无法重新验证/完成；不是权限绕过，是 T5 生命周期不闭合。
- **必须修**：把所有“改报告可修复”的 verify gate 失败码纳入重开（或把这些一致性检查前移到 `verifyAction submit` 拒绝但保持 claimed/可重交），并补 T5 全码闭环测试（rubric 低分、acceptance 冲突、key claim 未覆盖、domain 未覆盖）。

### RC-B6【blocking（BL-8/BL-9 未全部关闭）】gates 残余 fail-open（子审查实测）

上一轮 BL-8/BL-9 为 blocking；本轮多数子项已由强校验器关闭（见 §4），但下列仍实测/可推演通过，不能称“BL-8/BL-9 关闭”：

| 子项 | 证据（实测/代码） |
|---|---|
| **gate 快照未与 state.hashes 对账**（BL-8 残余） | `submit.js` 从可变 `.workflow/definition.json`/`requirement.json`/`preset.json` 构造 gate ctx，不校验 `state.hashes.definition/preset/requirement`（仅 `evidence/verify.js` 事后校验）。改 definition 删 `units` → `extraction-integrity`/`coverage-complete`/`image-placement` 不再追加；改 format 取消 `html-single-file`；删声明检查（outline-valid/image-placement draft 等）。代码推断；若 `.workflow` 视为引擎独占写面则降为 defense-in-depth，但 shell/越权写入场景下是 fail-open。 |
| **HTML 未加引号外链绕过 clean** | `src/render/clean.js` 仅匹配带引号 `href="http…"`；`evaluateClean` 对 `<a href=https://evil…>`、`<a href = https://evil…>` 返回 `ok:true`（`externalLinks=forbid`），`htmlSingleFile ok:true`；无模板快照的 custom 流程走 agent 候选路径可触发（内置引擎渲染拒绝原始 HTML，不触发）。**实测**。 |
| **traceability 仍可“洗白”** | 把 `30_draft/traceability.json` 改为 met（`render-phase0` 把状态抄进 final）→ `traceability-final` 通过；删 `30_draft/traceability.json` → 比较被跳过、仅 A 行 final trace 通过（实测）。 |
| **coverage 账本缩编/重复 unitId** | `units/units.jsonl` 2 个 file unit、`coverage.json` 仅 1 个合法 used → `coverage-complete ok:true`；重复 unitId（一 used 一 failed+gap）也 ok；gate 不读 `units.jsonl` 对账、不查 unitId 唯一（实测）。 |
| **authority 快照可与解析结果不一致** | `authority.json` 只校验形状，不与 `resolveAuthorityOrder(requirement/preset/workflow)` 比对；requirement 序 S002>S001、快照伪造 S001>S002（origin=requirement）→ `authority-valid ok:true`，authority-order 冲突 winner=S001 被接受；快照漏 S002 也 ok（实测）。 |
| **多 rubric 报告只评最后一份** | `gates/rubric-eval.js` 取 `withRubric[withRubric.length-1]`；两份 rubric 任务第一份 fail、第二份 pass → `submit(verify)` ok 进入 approval（实测）。内置仅 1 个 rubric 任务；自定义多 rubric 可绕。 |
| **verify 接受冲突验收结论** | trace=met、报告 acceptance `[met,partial]` → 通过（`gates/builtin/verify.js` 只要求 `includes` 匹配，不要求一一对应/一致（实测））。 |
| **outline 只在前置阶段检查** | `outline-valid` 仅在 faithful `extract-outline` 声明，render 不声明也不在引擎强制集；删 `15_outline/outline.json` 后 `structureIds=[]`，`traceability-final` 仅 A 行 ok（实测）。 |
| **conflicts 不在 draft+render 双检** | spec §6.6.2 要求 conflicts-adjudicated 在 draft+render 检查；实际 general-refine 仅 corpus、faithful 仅 write，render 均无；通过后改写 `20_corpus/conflicts.jsonl` 无后续 gate 复查（实测）。 |

- **必须修**：逐项补强（快照哈希对账；HTML href 正则覆盖无引号/实体；traceability draft 矩阵纳入 state/绑定或 final 不得比草稿更乐观的持久化依据；coverage 对照 units.jsonl 与 unitId 唯一；authority 从 requirement/preset 重算比对；遍历所有 rubric 报告或要求恰一份；acceptance verdict 要求与 trace 一一对应且无冲突；outline-valid 加入 render 或引擎强制；conflicts 在 draft+render 双检），并各补对抗测试。若发布坚持保留这些缺口，至少必须在 SPEC/CHANGELOG/发布说明中降级“BL-8/BL-9 已验证”的宣称——但上一轮已将其列为发布阻断，建议修完再发。

---

## 2. Major 风险与必须修项

| 编号 | 发现 | 证据（实测/代码） | 建议 |
|---|---|---|---|
| RC-M1 | **rubric 选择/展示偏差**：① `start.js` 用 `defs.effectiveRubrics[preset.rubric]`，忽略自定义预设的 `preset.rubricOverrides`（实测：自定义 overrides 期望 4.5/minDim4/accuracy.35/lookup0，实际快照 3.8/minDim3/.20/.15）；② preset 无 `rubric` 而依赖 `workflow.verification.rubric`（validate 视合法）→ 快照 `null` → verify `RUBRIC_SNAPSHOT_MISSING` 合法配置不可验证（实测）；③ plan 门 subject/card 用 `workflow.verification.rubric ?? … ?? preset.rubric`，4/7 内置预设显示错误 rubric（digest-card/expand-brief/research-report 显示 standard，open-book 显示 review；实际 verify 用 preset 有效 rubric，digest 更严 4.0，未放松但误导审批；`verificationPlanHash` 绑定错误 id）；④ 旧 `run/verify.js:196-242 validateRubricReport` 仍可被报告阈值覆盖（无调用者，死代码陷阱）；⑤ aggregate `report.json.rubric` 为自报值（evidence 才重算）；⑥ `--set imageMode=redraw` 时 plan 卡仍可能显示 original（subjects/cards 用 workflow/ledger/preset，忽略 requirement.parameters）。 | 主审探针 + gates 子审查实测；`start.js`、`subjects.js`、`cards.js`、`run/verify.js`、`rubric-eval.js` | 快照取 `defs.presetRubrics[preset.id]`/`effectiveRubricForPreset`（含 workflow 默认与 overrides）；plan subject/card 用 preset 有效 rubric；删除或委托旧 `validateRubricReport`；aggregate 用引擎重算；plan 卡 imageMode 取 requirement.parameters；补自定义 preset/rubric 与多报告测试。内置 7 预设因各自 `rubric-*.yaml` 已重复写入 overrides 而恰好正确，属巧合非机制正确。 |
| RC-M2 | **无 final 审批门（waived/no-approval）流程 deep verify 失败**：`gates/builtin/publish.js` 的 `publishIntegrity` 要求 `approvalRecords` 中存在 `gate:final` 的 approve；但 no-approval 自定义流程自动发布时 `buildPublishedNewState` 记录 `publish-integrity ok:true`，无 final 记录 → `verifyEvidence(--deep)` 报 `deep-gate-recorded-pass-now-fails:VG-publish-01`，`recheck publish` drift exit 3（实测，runtime `noApprovalWorkflow`）。 | integration 子审查实测（pristine 81a7e46）；`gates/builtin/publish.js`、`replay.js` | `publishIntegrity` 接受“无 final 门且 `humanApproval:'none'`、approvalRecords 为空”的 completed/waived 发布，或记录显式 `waivedBy:'no-final-gate'`；补 no-approval deep verify 测试。 |
| RC-M3 | **journal publish roll-forward 不重验当前候选/clean**（NF-C）：`approve-final` 在 `after-publish-rename` 崩溃（journal 在、dest 在、state 仍 active）后篡改候选+侧车 → `recoverRun` roll-forward 直接写 `journal.newState` completed + 封存证据，不重跑 `verifyFreshness`/`evaluateClean`。结果：published 字节仍是已验证旧字节（不含标记），但当前 candidate 已脏、`status.evidence` 报 complete/stale=false、`verifyEvidence` exit 3（10 issues：candidate vs state.deliverable、VT stale、approval subject candidate/sidecar/cleanDigest、CLEAN_DELIVERABLE_MISMATCH）。**另**：G8 collector 调用的公共 `api.recoverRun` 不持 run 锁（NB-R6 未修），崩溃子进程的 lock 目录原样留在已提交 proof-workspace（`.workflow/lock/{owner.json,heartbeat}`），即在无锁下执行恢复；只读 verify 不受影响，但公共恢复入口并发安全与锁清理仍是缺口。 | hardening 子审查实测（p2/4f）；`journal.js:753-792`、`recover.js` 无 journal 路径已做复核；`api.js` recoverRun、`git ls-tree HEAD` proof-workspace lock 文件 | roll-forward 前像无 journal 路径一样重跑 clean+verifyFreshness（失败则隔离 dest/不写 completed）；`recoverRun` 包 `withRunLock+assertOwned` 或降为内部；补 after-publish-rename 后篡改的故障注入测试；清理/重采 proof workspace。 |
| RC-M4 | **证据 deep/复跑能力与声明不符、锚点缺口**：① `reproductions.json` 仅 `kind/id/gateId/anchors/ok/note`，缺 §7.4 的 `command.argv/cwd/inputs[{path,sha256}]/output{sha256,sample}`、`RP-*`、validator 行；deep 对 claim 只判“仍可复现”，因无 `output.sha256` 从不做输出哈希比较；② `commands.validators` 恒空（command runner 未实现），deep 将 validator 记入 skipped 但**不置失败**——跳过仍 exit 0；`README`/`DETAIL` 仍称“`--deep` 全量复跑 claim/gate/validator”；③ 浅校验不按 manifest 重算来源文件字节（实测改 `sources/lecture.md` 后 shallow PASS；deep 才 12 项 gate drift）；改 `extraction/S001/blocks.jsonl` 同理（shallow PASS/deep 3）；④ 改 `50_final/render.json` 的 tool 元数据后 `buildEvidence`，**shallow+deep 均 PASS**（X01；`commands.json.render[0].tool` 变 forged；证据未锚定 render.json/toolchain 摘要）；⑤ `sealedAt` 未锚定（T05/T06b：改时间戳/重建沿用 2020 年仍 exit 0）；⑥ deep 性能：base 142.7s、并发 228.7–…，G8 180s 超时敏感；⑦ `cleanOk` 不在 approval subject 比对 keys；无 final 审批记录流程 vtDigest 兜底缺失（T08 仅在有 final 记录时被挡）。 | evidence 子审查实测 T01–T20/X01–X03、`verify.js`、`build.js`、`replay.js`、`report.js` | 按 §7.4 产出复跑 schema 并在 deep 比较 claim `output.sha256`；validator 真实复跑或明确不声称且 skipped 不得静默 exit 0；浅校验重算来源字节与 extraction 锚点；把 `render.json`/`toolchain.json` 关键字段纳入 state/subject 锚点或降级为 `tool-attested`；`sealedAt` 锚定 state/events；deep 按 stage 聚合复跑（避免 52 次整阶段重算）；修 G8/collector 超时；收窄 README/DETAIL 宣称（“重跑 claim 复现+确定性 gate；validator/完整 inputs/output 复跑为后续”）；补 `tests/unit/proof-*` 真负例。 |
| RC-M5 | **DSH 九工具绕过 `api.js` legacy 兼容层**：`src/dsh/tools.js` 直接从 `src/run/index.js` import；对 v1 `runs/` 布局，`core.getRunStatus`/`submitStage`/`verifyAction` 返回 `RUN_UNREADABLE`，而 `api.js` 正确返回 v1 只读视图/`LEGACY_RUN_READ_ONLY`（实测）。`materials_status/submit/approve/revise/resume/verify` 对 v1 run 会得到 `RUN_UNREADABLE` 无迁移提示，违反 §4.9.1。 | migration 子审查实测 repro5；`tools.js:34-43`、`api.js:97-151` | tools 统一经 `api.js`，或把 legacy guard/v1 fallback 下沉 core；补 DSH 工具对 v1 布局测试。 |
| RC-M6 | **信任边界需明确**：① `conflict-resolve` 的 `by:'human'` 只检查 `humanConfirmed:true`+note+owner session；模型是 owner，可自填（spec 自身即以此字段为机制，但“claude 不能伪造”并不成立），随后 evidence 标 `human-attested`；② `extraction/index.jsonl` 未纳入 `state.hashes`；能写 run 目录者/绕过 guard 的 shell 可重写内置 `blocks.jsonl`+`meta.json`+index 行（自洽哈希），全部 gate 与 deep 仍通过；guard 允许写 `extraction/<S>/**`（仅禁 index），内置 `S001` 可被 shell 改写；③ BL-2 的 board 锚点无认证：同改报告+`board.json` 的 `result.verdict/reportSha256/history` → `submit(verify)` 通过、`approve(final)` completed、`verifyEvidence` exit 0（实测 NF-A）；同改候选+board+… 的 shell 级全量重写是文档化“guard 非安全边界”的固有边界；④ LaTeX 编译以进程权限读任意本机文件（`openin_any=a`），未传 `-no-shell-escape`。 | hardening 子审查 NF-A；integration 子审查 extraction 分析；migration C-1；SECURITY.md 已声明 guard best-effort/shell 绕过/材料信任，但未点名 board/report 共改与 LaTeX 读文件 | 发布说明/G13 明确威胁模型：run 目录/引擎文件由受信引擎独占写，guard 仅防误操作/提示词误导，shell 可绕；若要纳入“可写 run 目录 actor”，需给 board/state 加认证锚点（如 HMAC/外部摘要）或把 task.result 摘要写入不可写证据并复核。冲突 `by:'human'` 建议走 `userQuestions`/approval 通道或降级 `owner-attested`；extraction 摘要纳入 state/hashes 或收紧 guard 对内置 `extraction/S00x/**` 的写；LaTeX 加 `-no-shell-escape` 并考虑编译沙箱/临时 cwd。 |
| RC-M7 | **迁移次级缺陷**：A-2 legacy status 误报 stale；A-3 拒绝行为不一致/Linux 大小写推断；A-4 legacy 校验弱；A-5 migrate 重跑 skipped 不校验损坏证据；A-6 测试缺口（TEST-MIG-01 只测 v1 runs/；TEST-MIG-04 无真实 staging/rename 故障注入；迁移归档无写拒绝/字节不变测试）。 | migration 子审查实测 repro2/3/4/5、val.mjs | 随 RC-B1 统一 legacy 只读；`evidenceStatusFor` legacy 非 stale；legacy 校验收紧并条件加 `readOnly`+`migratedFrom`；migrate skip 前 verify；补双侧测试与故障注入。 |
| RC-M8 | **文档/证据不一致（发布前必须统一）**：`ROADMAP` 把未实现的“workspace command validators”列为已落地（`src/gates/builtin/index.js` 固定 `CHECK_NOT_IMPLEMENTED`）；`harness/README.md` 仍写 383 tests/382 pass/1 skip、G8 缺 bin、G10 旧描述；`CHANGELOG`/`SECURITY`/`README` 验证状态仍以 63c7e40 快照为准（顶部已如实写 verification pending）；`docs/TRACEABILITY` 仍全 specified（诚实）；`docs/reviews` 缺 release-candidate 记录（本报告补齐）；`src/api.js` 头部仍写 PR-06a/intake 未实现（过期）。`README.md:260`/`DETAIL:175` 的 deep validator 宣称见 RC-M4。 | migration D-2/D-5、evidence 子审查、gates C-2 | 在最终候选 commit 统一更新 README/ROADMAP/harness README/CHANGELOG/SECURITY/TRACEABILITY；`command` 校验器要么实现（含真实 E2E/超时/报告篡改）要么明确移出交付并降级；`api.js` 过期说明修正（见 RC-M10）。 |
| RC-M9 | **测试稳定性/覆盖**：`TEST-BOARD-06`（1000 任务 2s 预算）、`TEST-STORE-14`（lease 心跳错误码/多进程接管）在高负载并发下多次间歇失败（主审 `npm test` 466/3 fail/1 skip；子审查 467/2 fail、468/1 fail；CI 两平台通过；独立重跑 store-lock 17/17 通过）——疑似时序/负载敏感，非已证实回归但需发布前空闲环境复跑或降低墙钟依赖；旧弱断言仍在（`runtime-lifecycle.test.mjs:377` `|| true`、`runtime-failures.test.mjs:335` 自比较、`:350` 四选一 OR；`makeAskHuman` 直接返回 decision 绕过答案形态）；`internal-markers-valid` 无行为测试；T5 闭环无全码测试；证据专项 `tests/unit/proof-*` 不存在；G2 skip 名称解析曾漏计（旧 383 tests 快照 `skipped=1` 但 `realToolSkipped=[]` 仍 G2 pass）；`harness-tests` 不记录 `MATERIALS_REAL_TOOLS` 环境；提交的 `tests.json` 470 pass/0 skip 与默认 `npm test` 的 1 skip（REAL_TOOLS 探针）不一致，需说明/记录。 | 主审测试运行 + 子审查；`harness-tests.mjs`、`release-gate.mjs:118-140`、`fmt-05-toolchain.test.mjs:342-345` | 固定计时测试预算/减少墙钟依赖或在发布机空闲复跑；G2 强制 `skipped===0` 或 skip 白名单 + 记录环境；修 TAP skip 正则；补弱断言/证据/G2 测试。 |
| RC-M10 | **公共 API §2.3 不一致**：`api.js` 的 `previewFromInvocation`、`startFromCommand`、`assessIntake`、`parseCommandLine` 仍 `NOT_IMPLEMENTED`，但前三个已在 `src/requirement/{flags,intake}.js` 实现（DSH 工具直接 import 内部模块）；§2.3 契约“tools/CLI/harness import ONLY this module”不成立；`src/run/verify.js` 旧 `validateRubricReport` 死代码仍可覆盖阈值。 | migration C-3、gates 4.5 | 从实现模块 re-export 或明确改契约并同步 spec；实现/移除 `startFromCommand`；删除/委托旧 `validateRubricReport`。 |

---

## 3. 前轮 BL-2…BL-10 关闭核验

| 前轮项 | 本轮判定 | 关键证据（代码 + 实测） |
|---|---|---|
| BL-1（干净 HEAD 测试/CI） | **基本关闭（证据仍需重跑）** | `63c7e40` 已提交 `tests/unit/def-helpers.mjs`；CI 三个 job 已加 `npm ci`；CI 两平台 pass。但 095a45c 的 `tests.json` head 仍是 81a7e46 → G2 stale（RC-B2），且 E2E 不在 CI（RC-B3）。 |
| BL-2（验证报告字节/会话绑定） | **关闭（原场景）；残余 NF-A** | `verify-freshness.js` 比对 report sha/verdict/session/subjects；`verification-complete` 用 board `by.sessionId`、strict finding、missingVerifyTasks；改报告字节/verdict/伪造会话/accepted finding 均被拒并重开 VT（子审查 p1 实测）。**残余**：board 无认证，同改报告+board 可过（RC-M6，文档化威胁模型边界）。 |
| BL-3（rubric 阈值覆盖+证据 provenance） | **关闭（主路径）** | `gates/rubric-eval.js` 阈值只取引擎快照、报告降阈值 → `RUBRIC_THRESHOLD_TAMPERED`；自报与重算分离；证据 `weightedAverage=1/reported=5`、报告“报告自报（未采信）”（子审查 T11 实测）；死代码 `validateRubricReport` 残余（RC-M1）；自定义 preset rubric 选择偏差（RC-M1）。 |
| BL-4（过时 verify/clean 仍发布） | **关闭（原场景）；残余 NF-C/NF-D** | `assertFinalGateFresh`（问前+记前两次）重算 verifyFreshness+clean；finalSubjects 含 cleanDigest/cleanOk/vtDigest/vtCount；publish 前置重算 subjects+重跑 clean+verifyFreshness；替换候选/侧车（带标记或干净不同字节）、approve-only 后篡改重试均被拒/重开 VT（子审查 p2 4a–4e 实测）。残余：journal roll-forward 不重验（RC-M3）；`assertFinalGateFresh` 回滚用 `writeState` 不重建证据、写前无 lease 复检（拒绝后立即 verifyEvidence exit 3，下一次 status 重建；实测 NF-D）；`cleanOk` 未在 approval subject keys。 |
| BL-5（自由文本关键词批准） | **关闭** | `matchOption` 只认 `approve/reject/批准并继续/驳回并修改`；`同意/批准/通过/确认/yes` 全部 reject、optionId=null；`approved` 仅 `via:'userQuestions'`；`via` 缺省/未知 → `test-double` → `humanApproval:'none'`（主审 node 调用 + 子审查 p1/p4 实测）；DSH 适配器只按固定 label 映射（dsh-approval 7 项 pass）。 |
| BL-6（waived/none 自动发布恢复） | **关闭（主场景）；残余 NF-F** | 自动发布改单次 publishCommit（preparedState，+1）；before-journal-remove/after-publish-rename 崩溃后 recover 到 completed、同 requestId 重放 ok:true completed；before-publish-rename roll-back → 同 requestId 返回 `ok:false PUBLISH_FAILED`（不伪成功）、重试 +1 总 +2；无 journal 错误 dest 隔离（期望哈希回退当前候选）、clean/verify stale 则 `publish-roll-forward-blocked` 不 completed（子审查 p3/p6 + 主审旧探针复跑实测）。残余 NF-F：无 verify 阶段的 final 审批流程（schema 禁止，测试替身）重试永远缺 report → 只影响非法定义；`cleanPassed` 死代码。 |
| BL-7（revise 后证据） | **关闭** | 修订后用 `nextReq` 构造 evidence hooks；`revise(deliverable.file)` → verifyEvidence ok/exit 0、status fresh、manifest/report 新文件（子审查 p4 + 主审旧探针复跑实测）。 |
| BL-8（引擎不可关闭检查） | **部分关闭** | 追加+不可替换机制已实现并实测（declared 同名只多一次求值；malformed 声明 fail；units→extraction-integrity/coverage-complete 强制）；**残余**：gate 快照未与 state.hashes 对账（RC-B6 第 1 行）。 |
| BL-9（领域检查 fail-open） | **部分关闭** | 已关闭：关键结论含 acceptance 引用；claims anchor/quote；internal-markers 查锚点（无行为测试）；coverage refs/gap；clean docx/pptx 真候选；extraction 委托；outline 0 页/unplaced 检查；image-placement；conflicts 字段/权威序直接校验；verify 绑定/任务数/finding 状态；traceability 更乐观/met+gapId/unknown claim。**仍开**：HTML 未加引号外链、traceability 草稿洗白/删草稿、coverage 缩编/重复 unitId、authority 快照不一致、多 rubric 只评最后、verify 验收冲突、outline 删除绕过、conflicts 无 render 双检（RC-B6）。 |
| BL-10（faithful/真实内置流程） | **关闭（md/html + LaTeX；Office 未实现）** | 草稿路径按 stageDef/outline/format（`resolveDraftRel`）；slide-outline S# 取 outline；image-placement 真实实现与测试；materials_task/ledger 已接线；4 条 md/html 真实 E2E 全过（子审查 pristine 实测 + 主审 81a7e46 全跑 7/7）；**LaTeX PDF 真实 E2E 在 095a45c 上本机复跑通过**（1 pass/0 skip/133s，真实 xelatex 2 passes、pdftotext 侧车、PDF 头、agent final-map 绑定候选哈希、非 owner VT、发布、evidence verify）。Office（docx/pptx/pdf-office）仍 agent-authored 路径、无真实 Office E2E。 |

---

## 4. 新集成（81a7e46 + 095a45c）专项

### 4.1 `tests/e2e` 真实性（结论：真实，非预写/伪造；但覆盖有限且不在门禁）

- **只用公开 API**：`startRun/approveStage/submitStage/verifyAction/ledgerAction/taskAction/verifyEvidence`；无直接改 state/board、无写 `40_verify/report.json`、无预写 candidate/sidecar/final-map/traceability/render.json（`writeRenderFixture` 未出现在 tests/e2e）；claims 来自真实提取块（`findBlock` 取 anchor + 真实 block text）；VT 由非 owner 的 verifier/reviewer 会话 claim/submit；approve 走 `approveStage`；publish/evidence 真实。
- **逐流程**：general-refine+digest-card（md，含 `evidence:'deep'`）、review-guide+review-handbook（md/none）、review-guide+open-book（默认 html，externalLinks=allow 外链保留、单文件无 script）、faithful-reconstruct+ppt2book（md 退路 + 真实 pptx 提取 file/slide/image 单元 + image-placement 过）均真实从 start 到 publish/evidence；**新增 faithful LaTeX PDF**（`095a45c`）真实 xelatex 编译、pdftotext、agent final-map、发布 PDF、evidence verify——主审复跑 pass。`intake-extraction` 3 用例真实（txt/docx/pptx 提取到 index/meta/blocks/normalized/slides、units 枚举、模板快照、toolchain 真实探测；docx 在 office 不可用时 TOOLCHAIN_MISSING 阻断且无残留）。
- **不足**：只覆盖 4 个预设（其余 3 预设无 E2E）且仅 md/html/pdf 引擎路径；无 Office 真实 E2E；全部 happy path（无 reject→reopen/revise/reconfirm/gap/篡改/失败门/并发/崩溃恢复/OCR）；`runIndependentVerification` 为测试代码自评 5/5 并构造报告（经真实 verifyAction，但语义自证）；`approveAnswer` 是 test-double 且未设 via（按设计记 test-double → `humanApproval:none`? 注：e2e helper 未设 via，故 `askHuman.via` 缺省 → 代码现缺省记 `test-double`，`humanApproval:none`——e2e 的 `humanApproval` 实际为 none；发布/审批结构真、人工批准假）；`markAllUnitsUsed` 用单一 `C001` 标记所有单元（覆盖“used”语义弱化：refs 合法但非逐单元真实使用）；`conflicts.jsonl` 恒空；无 `MATERIALS_REAL_TOOLS` 分支（除 LaTeX skip 由 xelatex 探针决定）。
- **结论**：E2E 是真实引擎/闸门集成测试（非 fixture 伪造），足以证明 4 条内置 md/html 流程 + LaTeX PDF 可走通；**不能**替代真实 OCR/Office/质量/Desktop，也不能宣称“三流程全部预设 E2E”。

### 4.2 `intake-pipeline.js`（提取/枚举/预检/模板 hooks）

- 启动时 staging 内真实执行：模板快照（写入 `.workflow/templates`，sha 进 `state.hashes.templatesSnapshot`）、真实 toolchain 预检（blocking 抛 `TOOLCHAIN_MISSING` 并清 staging）、内置提取 md/txt/docx/pptx、按 `workflow.units` 初枚举（coverage 全 pending、authority 快照）、gaps 空文档。慢操作在锁外/staging，rename 原子可见。正面。
- **extract hook**：仅 `submit(extract/extract-outline)` 锁内、gates 前调用；`syncSkillExtractions` 遍历冻结 manifest、固定 `extraction/<S>/meta.json|blocks.jsonl` 路径、跳过已知与内置 kind（不能覆盖内置索引行/已有数据）；`registerSkillExtraction` 校验 meta/extractor/blocks/slides/图片哈希、counts、kind/extractor 对应。**skill 提取（pdf/html/image/unsupported）是 agent 写文件 → 模型自证内容**（结构/哈希校验但不证明与源内容一致）；无 E2E；内置提取的 index 行摘要未锚定 state（能写 run 目录/绕过 guard 者可自洽伪造，见 RC-M6）。**小问题**：hook 中 `writeUnitsInventory`/`writeCoverage` 已落盘而 `syncAuthority` 抛错时，state `dataRevisions.coverage` 未更新（`hookError` 记录、失败提交；下次 ledger 自愈）；`enumerateRunUnits` 在 unchanged 时不重写 `units.jsonl`（镜像被删不自愈，覆盖门读 coverage）；`resolveImageRef` 对技能提取图片 `images/../../x` 未做收敛（只读哈希，不写）。
- `units.js` 的 `extOf` 去前导点修正正确（此前 `extensions:[pptx]` 永不匹配；faithful slide/image 单元依赖）；`reconcileUnits` 复用/消失逻辑未回归。`replay.js` publish 分支修复方向正确（publish-integrity+cleanup-check 对齐 VG-publish-01/02，4 条内置流程 deep 通过），但 waived/no-approval 流程仍失败（RC-M2）。

### 4.3 `render-phase0.js` / `clean-eval.js`（含 095a45c LaTeX）

- md/html：引擎从草稿+模板快照确定性渲染 candidate/sidecar/engine final-map/final trace/render.json；无模板快照的自定义流程跳过 Phase 0 走 agent 候选（不伪造）；哈希互相绑定；E2E 无预写候选。**Phase 0 锁外/无 revision 守卫见 RC-B4**；草稿双读 TOCTOU、失败残留、未声明引擎产物不在 stability 见 RC-B4。
- **LaTeX（095a45c）**：`prepareLatexBuild` 把启动模板快照复制到 `50_final/build/template.tex` 并复制/校验 image-map 资产到 `build/assets`；`compileLatex` 真实 `xelatex -interaction=nonstopmode -halt-on-error -output-directory 50_final/build textbook.tex` 两遍，记录 argv/exitCode/buildLog/sha；只有成功且 PDF 非空才写 candidate；`pdftotext` 真侧车（`pdf-text`），失败回退 `tex-source`；`final-map.json` 必须由 agent 写入且 `candidate.sha256` 绑定真实候选（`final-map-valid` gate 复核；E2E 首轮缺 final-map 失败、候选保留、第二轮绑定后通过）；`template.tex` 排除安全（编译前被引擎覆盖；`textbook.tex` 与侧车仍扫描；我实测 TeX openout 仅能写 `-output-directory` 内，`50_final/pwn`/`.workflow/pwn` 均被拒，cwd 普通文件也落 output dir）。**无 gate 绕过/伪造编译发现**；残余见 RC-B4/RC-M6（`-no-shell-escape`、openin 读本机文件、tex 非递归、cwd）。
- `clean-eval` 对 docx/pptx 真候选+侧车双扫；tex 双扫；HTML 原始资源扫描（带引号 href）——但 `clean.js` 对未加引号 `<a href>` 的 externalLinks=forbid 漏检（RC-B6；仅 custom 无模板 agent 候选可达）。

### 4.4 G8 proof sample（095a45c）

- `harness/proof/collect.mjs` 真实跑 general-refine+digest-card 完整 E2E → final approve 子进程注入 `after-publish-rename` → 退出 137（真实子进程）→ `recoverRun` roll-forward（`publish-state-written,publish-roll-forward`，rev 9→10，+1）→ completed → 真实 CLI `evidence verify`（shallow）+ `--deep`（exit 0）→ 在 `.tamper-copy` 上追加交付物段落 → verify exit 3（篡改检出）→ 写入 `proof-samples.json`。
- **诚实性**：sample `humanApproval:'none'`、`approvalChannel:'test-double (no .via:userQuestions; NOT a human approval)'`、note 明确“非人工审批样本”；`approve-child.mjs` 的 askHuman 无 via → 引擎记 test-double，不冒充人工；`reproductionsComplete` 仅校验 rows>0/knownDrift 空/deep=0（未校验 §7.4 schema——见 RC-M4）；`reportFromMachineData`/`deliverablesClean`/`publishRecovery` 由真实文件/命令推导，合理。**不构成人工审批/真实 Desktop 证据**；且 commit 记录为 81a7e46、非最终候选 095a45c，应在最终候选重采。
- **样例工作区残留**：已提交 proof-workspace 含 `.workflow/lock/{owner.json,heartbeat}`（崩溃子进程锁；因 collector 用不持锁的 `api.recoverRun` 而未清理，见 RC-M3/NB-R6）；G8 只做只读 verify，不受影响，但作为发布样例应清理或在持锁恢复后重采。
- `package.json` 新增 `test:e2e`、`harness:proof`（好），但未接入 CI/G2（RC-B3）。

---

## 5. 迁移修复 8bfc1e4 与 DSH/guard 抽查

- **8bfc1e4 的意图与实现**：`state.legacy===true` 走 `validateLegacyArchiveState`；`status.js` 对 `legacy/readOnly` 跳过 reconcile。**普通 v2 state 不会命中 legacy 分支**（正常 active v2 即使加 `legacy:true` 也因 status/deliverable 被拒；无正常写路径产生 legacy:true，仅 migrate）。但：
  - **RC-B1**：只保护了 status，没有保护写入口调用的 `recoverRunLocked`，实测 legacy 证据被重写；**legacy 归档实际并非只读**。
  - **A-2**：合法归档 status 永久 `evidence.stale:true, not-sealed`（`buildStatusView` 仍用 `evidenceStatusFor`），可能诱导用户“修复”而触发 RC-B1。
  - **A-3**：拒绝行为不一致（submit/approve/revise → `NOT_RUN_OWNER`，resume → `ok:true`，verify next/status → `ok:true`，verify claim 先改证据再 `RUN_NOT_ACTIVE`；task/ledger 在 Windows 靠 `runs/<原大小写>` 命中 v1 目录，Linux 推断不命中 → fail-open 到 recover）。
  - **A-4**：legacy 校验弱（缺 hashes/actors/budget/changeRecords/confirmations、approvalRecords 任意对象、completed 但 stage pending、outcome sha 缺失/非 hex、stage kind 非法均通过）；正常 v2 completed 若注入 `legacy:true`+`readOnly:true`+`migratedFrom` 也走弱校验（非正常路径可达，但 `readOnly` 在 read 模式是容忍的未知字段）。
  - **A-5**：migrate 重跑 `skipped` 前不 verify 证据；已损坏归档被静默 skipped。
  - 测试缺口 A-6（见 RC-M7）。
- **DSH 九工具/命令/guard**：`materials_start/status/submit/approve/revise/resume/task/ledger/verify` 9 个 raw ToolDefinition 注册（`TOOL_NAMES`）；参数 schema 与 §5.10 基本一致（approve 无 decision/answer；verify 必填 run；resume 必填 run；submit/approve/revise 允许省略 run 解析 owner 最近 active——§5.10 首段与表格措辞不一致，需文档统一）；`via` 只由适配器设 `userQuestions`；A8 authority 仅从 Host session 事件构建，无真实用户消息则纯 NL preview/needs_input；guard 覆盖 write/edit/apply_patch/str_replace_editor，保护 `.workflow/**`、`00_intake/units/board/ledger`、`40_verify/**`、`evidence/**`、`requirements/**`、`deliverables/**`、活跃 `sources/**`、`extraction/index.jsonl`、engine-owned `50_final`（latex build/**+final-map+render-notes 放行；office candidate 放行）；guard 明确 best-effort、shell/PTC/MCP 不覆盖；`readonly` v1 旧保护已移除（新 guard 覆盖 v2 与旧 runs/）。
  - **B-1（major）**：tools 绕过 `api.js` legacy 层 → v1 `runs/` 经 DSH 工具返回 `RUN_UNREADABLE` 而非只读视图/`LEGACY_RUN_READ_ONLY`。
  - **B-3（major）**：**全部 DSH 行为测试是 fake ctx/fake session/fake userQuestions**（`tests/unit/dsh-helpers.mjs` 明言“No real DSH host is started here”）；`scripts/probe-dsh.mjs` 仅 asar 源码静态确认 A1/A2/A3/A4/A5/A7/A8/GUARD-TOOLS + 本地纯函数自测，且自述 NOT a Desktop E2E；A9/A10 未覆盖；仓库无真实 Desktop 探针记录/安装记录。A8 的 Host 读取真实 user 消息、真实 `userQuestions` 审批/取消、真实 `agent/created` 动态命令、真实 followup 唤醒、子代理 session id/模型继承均未在真实 Desktop 验证（G9 pending）。
  - **B-4（minor）**：`approve` 在 Phase 1 先追加审批卡再检查/调用 askHuman；无 `userQuestions` 时卡已追加（state 不变，文件已变）。
  - **conflict human / extraction / board 共改**：见 RC-M6。

---

## 6. 已通过 / 正面确认

1. **运行层 BL-2…BL-7 原始阻断关闭**（见 §3）：报告篡改/阈值下调/候选替换/自由文本/waived 崩溃/revise 证据均有实现+实测+强断言测试（`runtime-hardening.test.mjs` 21 项为主，精确 code/state/文件/哈希断言，非空转；`runtime-*` 定向 91 tests 全过）。
2. **真实 E2E（md/html + LaTeX PDF）**：4 条内置流程从 start 到 publish/evidence 真实走通（81a7e46）；LaTeX PDF 真实编译/发布在 095a45c 上本机复跑通过（133s）；E2E 无预写候选、无伪造提取、非 owner VT 真实 claim/submit、无跳过 gate；deep evidence 在 digest-card 内通过，其他 3 条 md/html 由子审查补跑 deep 通过（另 no-approval 例外见 RC-M2）。
3. **LaTeX Phase 0 无 gate 绕过/无伪造编译**：真实 xelatex、真实 argv/exitCode/buildLog、候选哈希与 agent final-map 由门绑定、失败不产新候选、`template.tex` 排除安全（编译前覆盖、openout 局限 build 目录）。剩余为 RC-B4 并发窗口与 RC-M6 读文件/`-no-shell-escape` 加固。
4. **G8 样例诚实**：真实 E2E + 真实崩溃注入 + recovery roll-forward + 真实 CLI shallow/deep + 篡改检出；`humanApproval:none`/test-double 如实标注，不冒充人工；package 新增 `test:e2e`/`harness:proof`。
5. **证据层**：BL-3 证据口径关闭；manifest/state、board reportSha、approval subjects、clean、缺件/多件/自洽伪造（改证据+manifest、改 per-task 报告、改 claims、改 approval evidence、改 report 等 T01–T20/X02–X03）绝大多数被浅校验/深校验检出；`--deep`/`reproduceClaim`/`recheck` 真实可执行（T19 篡改引文 → `deep-claim-reproduction-failed`；T09/T10 来源/提取块篡改 → deep gate drift）；报告已去除“--deep 存在”的旧虚假宣称并如实写浅校验边界/局限/自报 vs 重算；`checks.json.attempts` 含 publish/失败；报告 candidate “与交付物字节一致”；sealedAt 重建幂等（T18）；exitCode 统一。
6. **gates 强校验器**：claims 关键结论口径、anchor/quote、coverage refs/gap、clean docx/pptx、extraction 委托、outline 0 页、image-placement、conflicts 字段/权威序、verify 绑定/finding 状态、引擎强制追加+不可声明替换、faithful 草稿/image/slide-outline、materials_task/ledger 接线——均真实实现并经测试/探针验证；评测框架 fail-closed（未知/抛错/空 scope/畸形声明）可靠。
7. **文档诚实**：README 顶部/ROADMAP/CHANGELOG/SECURITY/DETAIL 均明确 `implemented / verification pending`、未发布 npm、发布门禁未过、真实 OCR/Office/质量/Desktop 未完成；没有把 CI 绿说成发布就绪；G8 样例/报告不冒充人工。
8. **CI**：5/5 pass（linux/windows/definitions/formal/manifest），mergeState CLEAN；definitions 模板 19/0、formal 2 正 3 负真实（CI formal pass；G3 pass）。

---

## 7. 缺真实证据 / 不可宣称（发布阻断）

| 门禁/能力 | 现状 | 缺什么 |
|---|---|---|
| **G5 质量** | FAIL（缺 `quality.json`） | 真实模型评审 + 人工盲评（≥3 例、三流程、抽样≥30%）+ 签字；当前仅工具/模板/负对照/基线。 |
| **G6 三流程真实 E2E** | pending（无 `records/g6.json`） | 真实中文 OCR（`chi_sim`/`chi_tra`；当前仅 eng/osd）、Office 默认路径 docx/pptx/pdf、`pdftotext` 默认路径冒烟、`xelatex` 中文 LaTeX PDF（本机已跑通一条 E2E，但 G6 还需三流程/四预设/缺口/驳回/重验/REAL_TOOLS 零跳过并签署）；general-refine 四预设中 research-report(docx) 未跑；**Office（docx/pptx/pdf）引擎 render 仍未实现（agent-authored）**。 |
| **G9 安装冒烟/真实 Desktop** | pending（无 `records/g9.json`） | 干净 DSH 0.4.0-rc.1 profile 安装、工具/命令/preset 可见、真实 `/ppt2book --yes` 唤醒/幂等、纯 NL、真实 `userQuestions` 审批/驳回、A1/A2/A3/A5/A8/A9/A10 真机探针、Office 工具面、零遥测/无端口；仓库无真实桌面会话/安装记录。 |
| **G7 迁移** | 自动 G7 pass，但无签署记录 | 真实迁移报告样例/签署；且迁移归档只读问题（RC-B1）必须先修。 |
| **G8 证明包** | 本机 PASS（committed sample；deep 180s 内），但样例 commit=81a7e46、deep 超时敏感 | 在 095a45c/最终候选重采；修 deep 性能/超时；§7.4 复跑 schema/validator 未实现（RC-M4）；非人工审批（诚实但 G9 需真人工）。 |
| **G11/G12/G13** | pending | 文档/治理签署；独立审查记录（本报告 + 规格/关键 PR 记录）；边界审计（无服务/端口/遥测/--yes 不跳门/保留 id/审批真人假设/被裁项）。 |
| **真实 OCR/Office** | 未做 | README 已如实写缺失；不得宣称完成。 |
| **Live NL** | 未跑 | G4 为 replay-synthetic；不是 live 模型抽取质量。 |
| **真实人工审批** | 未做 | 所有 E2E/G8 审批为 in-process test double；`humanApproval` 在 E2E 为 none（`via` 缺省按 test-double）；仅 DSH 单元 fake 测试。 |

---

## 8. 必须修清单与建议顺序（发布前）

1. **RC-B1**：全入口 legacy 归档只读（拒绝先于 lock/recover；recover 对 legacy no-op）；修 A-2/A-3/A-4/A-5；回归“拒绝后字节不变”。
2. **RC-B2/RC-B3**：在最终候选 commit 上重跑并提交 `harness:tests`（含 `MATERIALS_REAL_TOOLS`、e2e 纳入）/`harness:proof`；补 G5/G6/G9/G11/G12/G13 真实证据或明确不发布；解决 `cordis.patch.yml` 白名单（spec+gate）；`npm run release:gate` 至 exit 0；把 `test:e2e` 接入 CI 与 G2/G6 证据。
3. **RC-B5**：verify gate 的 report-fixable 错误码纳入 VT 重开（或前移到 verify submit 拒绝）；补 T5 全码闭环。
4. **RC-B4**：Phase 0 进锁或临时目录+CAS promote；final/publish 复跑 render-record-valid 或把 draft/render 摘要纳入 subject；一次读草稿求哈希；失败清理；补并发/延迟注入测试（含 LaTeX）。
5. **RC-B6**：逐项关闭 gates 残余 fail-open 并补对抗测试（HTML href、traceability 草稿、coverage 缩编、authority 快照、多 rubric、验收冲突、outline 删除、conflicts 双检、gate 快照哈希对账）。
6. **RC-M1/RC-M2/RC-M3**：rubric 选择/展示修正（presetRubrics、plan 卡、多报告、删旧函数）；publishIntegrity waived/no-approval；journal roll-forward 前重验。
7. **RC-M4/RC-M8**：复跑 schema/validator/来源浅校验/render 工具锚定/sealedAt；收窄 README/DETAIL/ROADMAP 过度宣称；统一证据快照与文档到最终候选。
8. **RC-M5/RC-M6/RC-M10**：DSH 经 api.js；明确威胁模型（run 目录/board 共改/extraction/LaTeX 读文件）；`-no-shell-escape`；conflict human 走 userQuestions 或降级标签；api.js 接线；command validator 实现或诚实降级。
9. **RC-M7/RC-M9**：迁移次级修复与测试；稳定计时敏感测试；G2 skip 检测/环境记录；补证据/G2/弱断言测试。

**一句话**：运行层与证据层修复质量明显提升、核心攻击/篡改场景已关闭、4 条 md/html + LaTeX PDF 真实 E2E 可跑通且 G8 样例诚实；但**迁移只读缺陷（实测）、发布门禁 FAIL、E2E 未入门禁、Phase 0 并发写、verify 死路与 gates 残余 fail-open** 使其当前不可发布——结论 **FAIL**，需按上述修复并在最终候选 commit 上重跑全部门禁后再评估。

---

### 复现材料（仓库外临时目录/脚本）

- 主审：`D:\AI_Lab\dsh\agents\tmp-rc-rubric-selection.mjs`（rubric overrides/fallback）；旧探针 `tmp-task26-*.mjs` 在 81a7e46 上复跑；`%TEMP%\rc-gate-repo-*.json`（仓库根 release-gate 输出）；`%TEMP%\rc-full-tests.log`（81a7e46 unit+e2e 477 tests）；`%TEMP%\rc-npm-test.log`（高负载 npm test 3 fail）。
- 子审查临时目录：`%TEMP%\mw-review-probes\`（hardening p1–p10）、`%TEMP%\mw-gates-audit\`、`%TEMP%\mw-ev-review\`、`%TEMP%\mw-audit-mig\`（migration repro/val）、`%TEMP%\mw-audit-gate-*`、`%TEMP%\mw-81a7e46-pristine\`。
- 本轮只写本文件；未改实现/规格/ADR；未 commit/push。

<!-- END-OF-REVIEW -->
