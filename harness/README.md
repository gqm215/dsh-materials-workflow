# Harness 总览（NL 评测 / 质量 rubric / 基线与发布门禁）

本目录实现规格 §10（REQ-HARN-01…06）与 ADR-0010，并提供 `scripts/release-gate.mjs` 的发布门禁聚合。**所有证据都标注证据等级；合成/回放结果不冒充真实模型质量，人工/审查记录不由脚本伪造。**

## 目录

| 路径 | 内容 |
|---|---|
| `harness/nl/` | NL 抽取语料（合成种子 v1 + held-out + must-not-start 探针）、回放候选快照、指标/负对照/runner/verifier、live 契约、真实样本后补机制。见 [nl/README.md](nl/README.md) |
| `harness/quality/` | 质量 rubric 用例（10 例）、模型评审提示词、judge/human 模板与结果组装/校验器、套话负对照。见 [quality/README.md](quality/README.md) |
| `harness/thresholds.v0.2.0.json` | v0.2.0 程序性发布阈值（Q-05 暂定；变更走 Requirement change/ADR + 新基线） |
| `harness/baselines/` | 首版冻结基线（`nl.v0.2.0.json` 已冻结；`quality.v0.2.0.json` 未冻结，需真实评分+签字）。见 [baselines/README.md](baselines/README.md) |
| `harness/results/v0.2.0/` | 运行证据：`nl.json`/`nl.md`、`tests.json`、`definitions.json`、`formal.json`、`release-gate.json` 等（真实运行产物；未产生的证据不占位） |
| `harness/nl/README.md`、`harness/quality/README.md` | 口径、命令、待填人工项、偏差/限制 |

## 命令（本地可跑、无网络）

> 本次任务不修改 `package.json`（写范围限制）；以下 package 脚本建议由发布整合者加入，命令体本身已可直接运行。
> 建议：
> `"harness:nl": "node scripts/harness-nl.mjs"`、
> `"harness:quality": "node scripts/harness-quality.mjs"`、
> `"harness:tests": "node scripts/harness-tests.mjs"`、
> `"harness:freeze": "node scripts/harness-freeze.mjs"`、
> `"release:gate": "node scripts/release-gate.mjs"`。

```powershell
# NL：重生成语料（确定性；--check 只校验 checked-in 文件是否最新）
node harness/nl/seed.mjs            # 或 node scripts/harness-nl.mjs generate [--check]
# NL：确定性回放评测（REPLAY/SYNTHETIC 证据）→ harness/results/v0.2.0/nl.json + nl.md
node scripts/harness-nl.mjs --candidates replay
# NL：校验已存结果（重算指标+门槛+负对照+完整性哈希+新回放比对+冻结基线）
node scripts/harness-nl.mjs verify
# NL：冻结首版基线（只在结果通过校验且 verdict=pass 时；已冻结需 --force）
node scripts/harness-freeze.mjs --nl [--force]

# 质量 rubric：校验（要求真实 judge+human+签字的结果；模板/缺人工/低分/负对照通过都会失败）
node scripts/harness-quality.mjs verify --result harness/results/v0.2.0/quality.json
# 质量 rubric：从真实 judge/human 输入组装结果（不发明分数）
node scripts/harness-quality.mjs run --judge <judge.json> --human <human.json> [--out <file>]
# 质量 rubric：冻结基线（需结果通过校验 + 人工签字）
node scripts/harness-freeze.mjs --quality [--force]

# 确定性测试证据（运行 npm test，解析 TAP/spec 输出）→ harness/results/v0.2.0/tests.json
node scripts/harness-tests.mjs

# 发布门禁聚合 G1–G13 → harness/results/v0.2.0/release-gate.json；任一 fail/pending → 退出非零
node scripts/release-gate.mjs
```

测试：`node --test "tests/unit/harn-*.test.mjs"`（26 个 harn 测试；TEST-HARN-01…04 + 基线/门禁注入）。

## 证据等级（防混淆）

| 等级 | 含义 | 当前产物 |
|---|---|---|
| `replay-synthetic` | 候选由 `seed.mjs` 确定性生成（含故意错误）；由真实 `assessIntake()` 规则在临时工作区判定。**不是真实模型输出，不能作为模型质量证据** | `harness/results/v0.2.0/nl.json`（`mode:"replay"`、`notModelQualityEvidence:true`、`liveModelEvidence:"not-run"`） |
| `live-model` | 真实模型/人工录制候选或人工盲评 + 模型评审 + 签字；带模型/版本/时间/操作者/提示词哈希 | **未产生**（live NL 可选；质量 G5 必须） |
| 人工/审查记录 | 真实执行后由负责人/审查员签署的 `records/g*.json` | **未产生**（G6/G7/G9/G11/G12/G13 pending） |

`release-gate` 永远不把 replay 标成 live：`--require-live` 时 replay 直接使 G4 失败；默认按 §11.6 G4 接受 replay 作为 NL 回放证据，并在 `release-gate.json` 记录 `evidenceClass:"replay-synthetic"`、`liveModelRun:false`、`liveModelEvidence:"not-run"`。

## 当前真实状态（2026-12-30，工作树；非发布候选）

`harness/results/v0.2.0/release-gate.json` 由真实运行产生：**overall = fail**（`pass=4 fail=3 pending=6`，退出码 1）。

| 门 | 状态 | 证据/原因 |
|---|---|---|
| G1 定义 | pass | `definitions.json`：3 流程/7 预设/8 rubric/模板齐全；open-book prompt sha = `2119bad7…b69f` |
| G2 确定性测试 | pass | `tests.json`：`npm test` 383 tests / 382 pass / 0 fail / 1 skipped；`head` 与当前 HEAD 一致（跳过项名称未解析，`realToolSkipped=[]`；真实工具零跳过仍由 G6 记录约束） |
| G3 形式化 | pass | `formal.json`：2 正过 + 3 负失败且违反 `TLA02_GateBeforeAdvance` / `TLA04_AtMostOneCommitPerRevision` / `TLA04_LockMutualExclusion` |
| G4 NL 评测 | pass（**replay-synthetic**） | held-out N=46（shouldAsk 24 / complete 22，276 槽）：critical=100%、recall=100%、wrongDefault=0、invalidStarts=0、overAsk=0、autoStart=100%；三负对照全部按预期失败；相对冻结基线通过；`liveModelEvidence:"not-run"` |
| G5 质量 rubric | **fail** | 缺 `quality.json`：需真实模型评审 + 人工盲评（≥3 例、三类流程）+ 人工签署 + 套话负对照失败；**脚本不生成假结果** |
| G6 三流程 E2E | pending | 缺 `records/g6.json`：真实 LaTeX PDF/pdftotext/Office/中文 OCR、REAL_TOOLS 零跳过 |
| G7 迁移 | pending | 缺 `records/g7.json` |
| G8 证明包 | **fail** | 缺 `proof-samples.json`；且 `bin/materials.mjs` 尚不存在（evidence verify --deep 不可用） |
| G9 安装冒烟 | pending | 缺 `records/g9.json`（A1/A2/A3/A5/A8/A9/A10 探针、Office 工具面） |
| G10 打包 | **fail** | 当前 `package.json` 的 `files` 仍是旧白名单（含 `engine.js`、`cordis.patch.yml`、整目录 `docs`），且包内缺 `bin/`、`CHANGELOG.md` 语义条目、`docs/MIGRATION-0.1-to-0.2.md`；需发布整合者按 §12.1/Q-11 更新 `package.json`（不在本任务写范围） |
| G11 文档/治理 | pending | 缺 `records/g11.json` |
| G12 独立审查 | pending | 缺 `records/g12.json` |
| G13 边界 | pending | 缺 `records/g13.json` |

> 上表中的 G1–G4 是真实证据；G4 的 100% 是**合成回放**下的规则一致性，不是真实模型抽取质量，也不是统计证明（held-out 46 项；Wilson CI 见 `nl.md`）。G5/G6/G7/G8/G9/G10/G11/G12/G13 未满足 → 不得发布。

## 人工/发布待办（脚本无法替代）

1. **G5**：在真实流水线产出交付物 + 证明摘要 → 独立评审模型按 `harness/quality/judge-prompt.v1.md` 打分（记录模型/版本/提示词哈希/会话）→ 人工盲评 ≥30%（≥3 例，覆盖三类流程）→ 填 `judge.json`/`human.json` → `harness-quality run` → `harness-quality verify` → `harness-freeze --quality`。分差 >1 记仲裁；模型-人工均分差 >0.5 触发校准（不得直接过门）。
2. **G6/G7/G9/G11/G12/G13**：真实执行并填写 `harness/results/v0.2.0/records/*.json`（schema 见各 gate 校验逻辑/`quality/README` 与 release-gate 输出错误提示），由负责人/审查员签署。`records/` 目录可参照 `harness/results/v0.2.0/records/README.md`。
3. **G8**：待 `bin/materials.mjs` 可用后，采集真实发布样例，运行 `evidence verify` 浅 + `--deep`，写 `proof-samples.json`。
4. **G10**：按 §12.1/Q-11 更新 `package.json` `files` 白名单与包内容；注意 `cordis.patch.yml` 不在规格白名单内（若运行时必须随包，需走规格/ADR 决定，release-gate 会按规格报 unexpected）。
5. **NL live（可选）**：按 `harness/nl/candidates/live/README.md` 录制真实模型候选；`--require-live` 时 G4 只认 `live-model`。当前仅 replay-synthetic。
6. 发布候选 commit 上：重跑 `harness-tests`、`harness-nl`、质量评测；若结果重新生成，NL 基线需 `harness-freeze --nl --force` 重新冻结（基线绑定结果文件 sha256；tag 后不得改）。

## 与规格的偏差/口径说明（重要）

- **必须-不启动探针单独成文件**：`must-not-start.v1.jsonl`（7 项：无 `--yes` 的 preview、非法 flag/mode、`--structure` 与 `--set toc` 冲突）只计入 `invalidStarts`，不进入 `criticalFieldAccuracy` / `overAsk` / `autoStart` 分母；`complete` 分母 = `shouldAsk=false` 且非 `invalidStart` 的项。否则拒绝启动会被误算成「误问/未自动启动」。详见 `nl/README.md`。
- **命令路径冲突**：`assessIntake()` 在「命令路径且无 NL 文本」时对 pending 返回 `error`（而非 `needs_input`）；因此所有「需要追问」的冲突用例都带 NL 文本（或为纯 NL），无 NL 的冲突/非法 flag 归入 must-not-start 探针。这是引擎既有行为，harness 未改引擎。
- **held-out 比例**：130 项中 held-out 46（35.4%），因 held-out 最低 40 项约束高于 30%；dev 84（64.6%）。
- **NL replay 不注入真实工具链**：replay 注入 all-present `toolchain` stub 以隔离抽取/规则判定；toolchain 预检由 TEST-FMT-10 / G6 覆盖。ppt2book 默认 pdf 因此在 replay 中可 `started`。
- **`rawExtractionFieldAccuracy`**：信息项；分母为 NL 路径有候选抽取的项（命令路径无模型抽取，候选为 `null`），报告 `rawN`，与 6N 不同。
- **质量用例**：research-report 用 md、ppt2book 用 md（真实 Office/LaTeX 路径由 G6 覆盖），避免质量 harness 依赖本机工具链；10 例覆盖 7 预设 + open-book 2 变体 + faithful 教材。
- **G2 跳过项**：`tests.json` 记录 `totals.skipped=1`（测试名未解析；非真实工具跳过，`realToolSkipped=[]`）；G6 记录还需确认 REAL_TOOLS 零跳过。
- **基线**：`nl.v0.2.0.json` 在**当前工作树**（HEAD `2ea6d21` + 未提交 harness 变更）上冻结，源结果 `nl.json` sha256 绑定；严格按 §10.5 应在发布候选 commit 上重跑并 `--force` 重冻。质量基线未冻结。
- 未修改 `src/**`、`package.json`、`docs/**`、`workflows/**`、`presets/**`、`rubrics/**`；未 `git commit`/`push`。
