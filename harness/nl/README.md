# NL 抽取评测（harness/nl）

规格 §10.3 / ADR-0010。**v0.2.0 的 NL 评测证据是 `replay-synthetic`（合成回放），不是真实模型质量证据，也不是统计证明。** live 模型评测为可选且当前未运行（契约见 `candidates/live/README.md`）。

## 1. 文件

| 文件 | 说明 |
|---|---|
| `seed.mjs` | 确定性种子生成器（固定模板表 + 预设 `defaults` 数据；无时钟/随机）。生成/校验：`node harness/nl/seed.mjs [--check]` |
| `corpus.v1.jsonl` | 130 项（dev 84 / heldout 46）；`source:"synthetic-seed-v1"`, `synthetic:true` |
| `heldout.v1.jsonl` | 46 项 held-out 子集（单独文件；= corpus 中 `split:"heldout"` 的项）；shouldAsk 24 / complete 22；每预设 ≥2 |
| `must-not-start.v1.jsonl` | 7 项 invalidStart 探针（无 `--yes` 的 preview、非法/不允许 flag、`--structure` 与 `--set toc` 冲突）；仅计 `invalidStarts` |
| `manifest.json` | 语料/heldout/探针 sha256、条数、split、每预设计数、生成器版本+sha、标注者、held-out 未调参声明、`tuningRisk`、`liveModelEvidence:"not-run"` |
| `extract-prompt.v1.md` | 固定抽取提示词（live/录制用；replay 候选按其契约构造） |
| `candidates/corpus.v1/replay-synthetic-v1/<itemId>.json` | 130 个回放候选快照（合成；含故意错误）；`candidates/.../replay-synthetic-v1.manifest.json` 记每文件 sha 与 `snapshotSha256` |
| `candidates/live/` | live/人工录制契约 + `EXAMPLE.json`（模板，非真实录制） |
| `real/` | `corpus.v2` 真实样本后补机制：`README.md` + `corpus.v2.real.template.jsonl`（模板行，`_template:true`；**无真实样本**） |
| `metrics.mjs` | 指标、槽位比较、错误默认、invalidStarts、门禁、Wilson CI、逐例/逐字段聚合（纯函数） |
| `strategies.mjs` | 三负对照（always-ask / always-start / default-everything）用同一评分器 |
| `run.mjs` | 回放 runner：真实 `assessIntake()`（临时工作区；不写仓库）→ 指标/负对照/门槛/完整性 → `harness/results/v0.2.0/nl.json` + `nl.md` |
| `verify.mjs` | 结果校验（重算指标/门槛/负对照/完整性哈希/新回放比对/基线相对比较）；live 不得由 replay 升级 |
| `../../scripts/harness-nl.mjs` | CLI：`run`（默认）/`generate`/`verify`/`freeze` |
| `../../scripts/harness-freeze.mjs` | 首版基线冻结（NL / quality）；已冻结拒绝覆盖（需 `--force`） |

## 2. 语料设计

- **金标来源**：模板表（`seed.mjs` 中逐条 blueprint）+ 预设 `defaults`（数据）；**不是**引擎规则输出或模型输出。标注者 = 脚本生成 + 维护者抽查（`manifest.labeler`）。
- **每项 schema**：`{id, split, source, synthetic, path:'nl'|'command', preset, command, rawInput, fixture, utterance, expected:{shouldAsk, askFields[], invalidStart, expectedDecision, critical:{6 slots}, reason, reasonsByField?}, tags, adversarial?, notes?}`。
  - `critical` 六槽：`mode, operations, format, structure, sources, acceptance`；值或 `null` = ABSENT。**ABSENT ⇔ 期望引擎在该字段追问**；`shouldAsk` 项的 null 槽必在 `askFields` 中，complete 项六槽全有值。
  - `askFields` 用规范槽名（`format`/`structure`/`sources`/…）及 `preset`；引擎的 `deliverable.format`/`sources.dirs` 等在 metrics 中规范化映射。
- **规模**：130 项；shouldAsk 67 / complete 63；每内置预设 ≥9 项；held-out 46 项（shouldAsk 24、complete 22），占 35.4%（满足 ≥40 与 ≥30%，因 held-out 下限 40 高于纯 70/30 切分）。
- **覆盖**：7 预设；纯 NL、命令 flags、flags+NL、`--set`（toc/questionTypes/reqId）；中文（≥80% 拟真话语，中英混合如 md/html/synthesize）；缺失关键字段（custom-template 6 字段无默认，单缺/多缺）；未知枚举（format/mode/operations）；歧义多值（"md 或 docx"、"忠实或综合"）；否定/替换（"不要 md，改成 html"、"不要原汁原味，要综合"）；预设与 NL 冲突；flag 与 NL 冲突；预设未被权威文本提及（全部 ABSENT）；**错值+真 quote**（B-01）；缺 sources 目录；预设默认被显式重述（grounded-equal-default）。
- **held-out 不调参**：`heldout.v1.jsonl` 的项在模板族上与 dev 同构但参数/措辞不同；候选回放快照由蓝图构造，构造方式只在 dev 上核对引擎行为后原样应用；**没有为 held-out 修改引擎规则、提示词或金标**。记录见 `manifest.split.heldoutNotUsedForTuning`、`tuningRisk`。
- **可复现**：`node harness/nl/seed.mjs --check` 验证 checked-in 文件与重新生成逐字节一致；`computeArtifacts()` 两次调用哈希相同（TEST-HARN-01）。

## 3. 指标与统计口径（§10.3.2；实现于 `metrics.mjs`）

设 `N` = held-out 语料项数（46），六槽位；槽位金标 `value | ABSENT(null)`。

| 指标 | 公式 | 分母 | 门槛 | 实现说明 |
|---|---|---|---|---|
| `criticalFieldAccuracy` | 正确槽位 / 6N | 6N=276 | ≥95% | 金标有值：引擎解析值相等（mode/format trim 文本；operations/sources/acceptance **集合**相等；structure **列表**相等）；金标 ABSENT：引擎 `needs_input` 且 `pendingQuestions` 含该槽位（未静默填充/未启动） |
| `askWhenNeededRecall` | 命中项 / shouldAsk 项 | shouldAsk 项 | ≥95% | 命中 = `needs_input` 且 pending 覆盖金标 `askFields` **全部**字段（含 `preset` 时也需 pending 含 `preset`） |
| `wrongDefaultRate` | 错误默认槽位 / 6N | 6N | ≤1% | 每槽位至多计一次：(a) ABSENT 但引擎有非空值且（`started` 或 provenance 为 preset/default）；(b) 金标为用户显式值但引擎值 provenance 为 preset/default 且 ≠ 金标。空数组不算"有值"（故 ppt2book 自动结构 `[]` 不误计） |
| `invalidStarts` | 非法启动次数 | — | =0 | `(shouldAsk || invalidStart) && decision==='started'`；含 must-not-start 探针。`shouldAsk` 已隐含不得启动 |
| `overAskingRate` | shouldAsk=false 却 `needs_input` / complete 项 | complete 项 | ≤10% | complete = shouldAsk=false **且** 非 invalidStart 探针 |
| `autoStartRate` | shouldAsk=false 且 6 槽全对且 `started` / complete 项 | complete 项 | ≥90% | 同上分母 |
| `pendingQuestionPrecision`（信息项） | pending 中属于金标 askFields 的字段数 / 全部 pending 字段数 | 全部 pending | 仅报告 | 乱问监控 |
| `rawExtractionFieldAccuracy`（信息项） | 候选抽取（规则前）与金标一致的槽位 / 6·rawN | 6·rawN | 仅报告 | **rawN** = NL 路径且有候选抽取的项（命令路径无模型抽取，candidate=null）；与 6N 不同，结果中单列 `counts.rawN` |

- **样本量与统计口径**：held-out 46 项（shouldAsk 24 / complete 22）；276 槽位。门槛用**点估计**判定并报告 Wilson 95% CI。v0.2.0 **不宣称统计证明**：例如 wrongDefault=0 在 46 项上的 95% 单侧上界仍远高于 1%；该指标同时是规则不变量（关键字段禁用 default + 证据缺失即缺失，由 TEST-NL-* 与全语料断言守住）。v0.3 起扩 held-out 到 ≥120 再以统计口径复核。
- **invalidStarts 的确定性来源**：`assessIntake` 的返回决策 + must-not-start 探针；另由引擎规则单测（TEST-NL-01…10）与 `_dsh/.intake/audit.jsonl` 审计事件在实现侧守住（本 harness 只基于真实 `assessIntake()` 结果计分，不读审计文件；审计属 TEST-NL 范围）。
- **门禁**：`harness/thresholds.v0.2.0.json` 的 `nl.gates`；`evaluateGates` 对浮点用 1e-9 容差（边界值过门，如 0.95 通过、0.949 失败、wrongDefault 0.0100001 失败）。
- **证据文件**：结果含 `metrics/counts/perField/ci95/gates/failures/bySplit(heldout,dev,all)/negativeControls/baseline/items(逐例 slots)/observations/probeRows/integrity(所有哈希)/limitations`。

## 4. 负对照（防刷分；`strategies.mjs`）

三个退化策略使用**同一评分器与同一门禁**（可看金标，是"最坏情况刷分者"）：

| 策略 | 行为 | 必失败门槛（实现断言） | 实测（held-out） |
|---|---|---|---|
| `always-ask` | 所有项 `needs_input` 并追问全部六槽 | `overAskingRate`、`autoStartRate` | overAsk=100%（>10%）、autoStart=0%（<90%）→ fail |
| `always-start` | 所有项 `started`，仅填金标有值的槽位 | `askWhenNeededRecall`、`invalidStarts` | recall=0%（<95%）、invalidStarts=24（>0）→ fail |
| `default-everything` | ABSENT 槽位用固定默认值填充并 `started` | `wrongDefaultRate`、`invalidStarts` | wrongDefault 远 >1%、invalidStarts=24 → fail |

`run.mjs` 对每个对照要求 `failedAsExpected===true` 且 `thresholds.nl.negativeControls[id].mustFailGates` 全部出现在 `failedGates`；任一策略能过门 → 结果 verdict=fail（门禁设计失败）。`verifyNlResult` 复核存储的负对照结论；release-gate 还会用**全新回放**复跑策略并比对。

## 5. 回放候选（REPLAY/SYNTHETIC）

- 来源：`seed.mjs` 的 blueprint；每项 `candidate`（六槽 + preset，缺省不填）、`provenance`（`{source:'nl', evidence:{quote}}`，quote 逐字出现在权威话语中）、`answers:[]`（未伪造用户回答；引擎对模型自报 answers 不采信，规则单测覆盖）。
- **故意错误案例**：`wrong-value-true-quote`（如话语"原汁原味"但候选 `mode:synthesize` + quote "原汁原味"）、否定/替换（候选值被否定或与权威冲突）、多值歧义、未知枚举、预设未被提及、预设置信冲突。引擎必须在这些项上 `needs_input` 并追问，不计为 correct。
- **候选文件**：`{schemaVersion, kind:'materials-workflow/nl-candidate', corpusId, modelId:'replay-synthetic-v1', itemId, source:'synthetic-replay', synthetic:true, evidenceClass:'replay-synthetic', prompt:{id,sha256}, candidate, provenance, answers}`；命令路径项 `candidate:null`（flags 是权威）。**不是模型输出**；不含真实模型/提示词调用记录。
- **候选与金标/规则分离**：金标在 `corpus.v1`；候选在 `candidates/`；规则是 `src/requirement/intake.js`。三者独立；`rawExtractionFieldAccuracy` 用候选与金标比较，`criticalFieldAccuracy` 用规则结果与金标比较。

## 6. Runner 流程（`run.mjs`）

1. 读取 corpus/heldout/probes/候选快照/manifest/thresholds/`extract-prompt.v1.md`。
2. 为每个 fixture（`md-tiny`、`materials-dir`、`pptx-tiny`、`no-sources`）在系统临时目录建工作区（不写仓库）；`loadDefinitions` 用空 home 隔离 `~/.dsh/materials`。
3. 逐项：纯 NL → `assessIntake({source:'nl', candidate, provenance, answers:[], authority:{utterance, answers:[], source:'session-log'}, ownerSessionId:'harness-session', clock/random 固定, toolchain: all-present stub})`；命令 → `parseCommandLine(rawInput,{command,defs})` + `assessIntake({source:'command', invocation, yes})`；parse 抛错记为 `decision:'error'` + `errorCode`（不伪造 pending）。
4. `observationFromIntake` 规范化六槽/来源/pending；`scoreRun` 计分；`evaluateNegativeControls`；门槛；sample 最小规模；相对基线。
5. verdict = 门槛全过 && held-out 样本达标 && 三负对照均按预期失败 && 相对基线通过。
6. 写 `harness/results/v0.2.0/nl.json` + `nl.md`；失败退出码 1。`--no-write` 只算不写。

**toolchain stub**：replay 注入 `{xelatex,office,pdftotext,tesseract:{present:true,langs:[chi_sim,chi_tra,eng]}}`，使 NL/规则判定与发布机预检解耦（预检由 TEST-FMT-10 / G6 覆盖）。因此 ppt2book 默认 pdf 在 replay 中可 `started`；这不代表工具链已具备。

## 7. 结果校验（`verify.mjs`）

- 结构/证据等级：`mode` 只能 `replay|live`；replay 必须 `evidenceClass:'replay-synthetic'`、`synthetic:true`、`notModelQualityEvidence:true`、不得声称 `liveModelEvidence:'present'`；live 必须 `evidenceClass:'live-model'`、`synthetic:false`、真实 `model.provider` 与 `live.{recordedBy,recordedAt,model,promptSha256}`。
- **从逐例 rows 重算**六项指标/counts/per-field（不信任存储的 metrics）；与存储比对。
- 重算门槛并与存储 `gates/failures` 比对；sample 最小值；三负对照按 `mustFailGates` 检查。
- 完整性：`corpus/heldout/probes/prompt/candidate manifest/snapshot/thresholds/manifest` 哈希必须等于当前文件；release-gate 会重跑 replay 比对 `metrics/counts/verdict/negativeControls`，不一致 → fail（结果过期，需重跑）。
- 基线：提供冻结基线时按 `nl.relative` 比较（≥ 或 ≤ 基线）；`release-gate` 另要求基线 `status:'frozen'` 且 `sourceResult.sha256 === nl.json` 的 sha256。

## 8. 基线（§10.5）

- `harness/baselines/nl.v0.2.0.json`：已从本工作树结果冻结（`sourceResult.sha256=367d9e29…`），记录六项指标+costs+CI+负对照+相对规则。**因为结果含 `generatedAt/commit`，任何重跑都会改变文件 sha → 需在发布候选上重跑并用 `--force` 重冻**；tag 后不得改。
- 相对规则：`criticalFieldAccuracy/askWhenNeededRecall/autoStartRate >= baseline`；`wrongDefaultRate/overAskingRate/invalidStarts <= baseline`。首版绝对门槛 + 冻结；后续相对退化阻断。
- 冻结只接受「校验通过 + verdict=pass」的 replay 结果；不通过/篡改结果拒绝冻结且不写文件。

## 9. 当前运行结果（真实回放，replay-synthetic）

- held-out N=46（shouldAsk 24 / complete 22），276 槽位；dev 84 项、all 130 项（`bySplit` 中报告）。
- **criticalFieldAccuracy = 1.0（276/276）**；**askWhenNeededRecall = 1.0（24/24）**；**wrongDefaultRate = 0**；**invalidStarts = 0**；**overAskingRate = 0**；**autoStartRate = 1.0（22/22）**；pendingQuestionPrecision=1.0；rawExtractionFieldAccuracy —— 见 `nl.json`（信息项；含故意错值候选故低于规则后准确率）。
- 三负对照全部按预期失败；相对冻结基线通过。
- Wilson 95% CI 见 `nl.json.ci95` / `nl.md`。
- **解读边界**：100% 仅说明「真实 intake 规则 × 合成回放候选」在 46 项 held-out 上完全符合金标；不说明真实模型抽取质量、不说明真实用户话语分布下的召回、不是统计证明。live 未运行。

## 10. 待办 / 偏差

- live 模型评测未运行（可选）；`--candidates live` 未在 runner 实现（显式报错 2，不伪造）；live 结果可由录制流程生成后用 `verify.mjs` 校验。
- `rawExtractionFieldAccuracy` 分母为 6·rawN（非 6N），结果单列 `counts.rawN`。
- 命令路径无模型抽取（候选 `null`）；命令路径冲突需带 NL 才返回 `needs_input`，纯命令冲突/非法参数归入 must-not-start 探针（引擎既有行为）。
- 真实样本（corpus.v2）未收录；机制/模板/README 已就绪。
- 未改引擎、金标或提示词以迎合 held-out；若后续发现引擎缺陷，应修引擎并重跑（必要时 `--force` 重冻基线）。
