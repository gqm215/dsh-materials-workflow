# 质量 rubric 评测（harness/quality）

规格 §10.4 / ADR-0010 / Q-05。**当前没有 `harness/results/v0.2.0/quality.json`，也没有冻结质量基线**：模型评审与人工盲评是必须真实发生的输入，脚本不生成、不补全、不伪造分数或签名。`release-gate` G5 因此为 **fail**（缺失质量结果）。

## 1. 文件

| 文件 | 说明 |
|---|---|
| `cases.v1.json` | 10 个固定用例：7 预设 + open-book 2 变体（默认 toc/全题型 vs 自定义 toc/choice+judge）+ faithful 教材（ppt2book）；每例 `{id, preset, workflow, params, fixture, sources, expectedFormat, expectedStructure, rubric:{id, dimensions, weights, weightedThreshold}, notes}`。权重/阈值与 `presets/*.yaml` 的 `rubricOverrides` 一致（TEST-HARN-03 对照 `loadDefinitions` 校验） |
| `judge-prompt.v1.md` | 固定模型评审提示词（7 维 1–5 锚点、blocking 定义、负对照规则、输出 JSON schema）。评审结果记录 `promptId:"judge-prompt.v1"` + 本文 sha256 |
| `scoring.mjs` | 纯函数：权重/分数校验、加权重算、单例 pass、model-human 分差/仲裁、整套结果确定性校验、聚合 |
| `run.mjs` | 从真实 `--judge` + `--human` 输入组装结果（引擎重算 weighted/effective/gates/verdict）；不发明分数；`verify` 前会二次校验 |
| `verify.mjs` | 确定性校验 CLI（`--result`）；release-gate G5 复用同一 `verifyQualityResult` |
| `templates/judge-result.template.json` | 模型评审输入模板（**非结果**）：`judge` 元数据 + 顶层 `artifacts`/`results`/`negControls` |
| `templates/human-review.template.json` | 人工盲评表/抽样记录模板（**非结果**）：`reviewers`/`samples`/`arbitration`/`signoff` |
| `templates/quality-result.template.json` | 结果占位模板（**非结果**，`verdict:"incomplete"`，无分数）；`verify` 必拒绝 |
| `neg/boilerplate/artifact.md` + `manifest.json` | 通用套话/模板空壳负对照（`artifactSha256` 已记录；`neg-boilerplate` 必须不通过 rubric） |
| `artifacts/v0.2.0/<case>/` | 真实交付物 + 证明摘要归档位置（**当前为空/未生成**；需 E2E 流水线产出） |
| `../../harness/baselines/quality.v0.2.0.json` | 首版冻结基线（**尚未冻结**；需通过结果 + 人工签字后 `harness-freeze --quality`） |

## 2. 评测协议（不可全自动的部分）

1. **产出**：用当前流水线对 10 个用例生成实际交付物 + 证明摘要，归档到 `harness/quality/artifacts/v0.2.0/<case>/`（或由评测运行器重新生成并记录 commit/模型/提示词）。评测对象是**交付物 + 证明摘要**（候选成稿、final-map、claims/台账/覆盖/缺口、独立验证、验收结论、clean 检查），不是参考文本。research-report/ppt2book 用例用 md（真实 Office/LaTeX 由 G6 覆盖）。
2. **模型评审**：独立会话（`independent:true`, `producer:false`），不得是生产者；固定模型/参数；按 `judge-prompt.v1.md` 对每例 7 维 1–5 整数打分 + `blockingFindings`；对 `neg-boilerplate` 同样打分；记录模型/版本/参数/promptId+sha256/sessionId/completedAt/artifacts 哈希。**禁止**手改候选/分数；模型不可用时按提示词人工录制并记录 `recordedBy`/模型/时间。
3. **人工盲评**：≥30% 用例且 ≥3 例（10 例 → ≥3；8 例 → ≥3）；先盲评（`blind:true`，不看模型分）；分层覆盖三类流程（`general-refine` / `faithful-reconstruct` / `review-guide`，3 例时每类至少 1 例）；每例 7 维整数分 + findings；记录 reviewer（`maintainer`/`independent-reviewer`）与 `scoredAt`；`signoff` 由真人填写。
4. **分差**：任一维度 `|模型-人工| > 1` → 必须在 `arbitration[]` 记录 `{caseId, dimension|all, reason, resolvedBy, resolvedAt, resolution?}`，否则失败。**模型-人工均分差**（人工抽样用例的逐维绝对差均值）`> 0.5` → 触发校准且不得直接过门（`modelHumanMeanAbsDiff` gate 失败；`calibration` 记录备注）。
5. **裁决分**：人工评过的用例**以人工分为准**（同时保留模型分与逐维分差 `dimensionGaps`）；其余用模型分。有效分计算 `weightedAverage = Σ(分×权重)/Σ权重`（引擎按用例 rubric 权重重算）。
6. **单例 pass**：各维 ≥3（任何维 ≤2 即单例失败；全局 `minObservedDimension ≥ 3` 门禁 = 无一例任何维 ≤2）、`weightedAverage ≥ rubric.weightedThreshold`（digest/open-book 4.0；research/expand/custom/review/textbook 3.8）、该例未解决 blocking 发现 = 0。
7. **负对照**：`neg-boilerplate` 用 thresholds 中固定 base 权重计算；必须**不通过** rubric（加权 <3.0 或 pass=false）；若它 pass=true 且加权 ≥3.0 → `boilerplateControlFailed=false` → 门禁失败。

## 3. 输入/结果 schema

**judge 输入（`--judge`）** 见 `templates/judge-result.template.json`：顶层 `judge{model, modelVersion, params, promptId, promptSha256, independent, producer, sessionId, completedAt}`、`artifacts{caseId: {artifactSha256, proofSummarySha256, path}, 'neg-boilerplate': {...}}`、`results[{caseId, scores{7 维}, blockingFindings[], evidence{artifactSha256, proofSummarySha256}, notes?}]`、`negControls.boilerplate{caseId:'neg-boilerplate', scores, blockingFindings[], notes?}`。

**human 输入（`--human`）** 见 `templates/human-review.template.json`：`reviewers[{id,name,role,signedAt}]`、`samples[{caseId, reviewer, blind:true, scoredAt, scores, blockingFindings[]}]`、`arbitration[]`、`signoff{signedBy, signedAt, statement}`、`calibration?`。

**结果（`harness/results/v0.2.0/quality.json`，由 `run.mjs` 生成）** 顶层：
`schemaVersion, kind:'materials-workflow/quality-result', harness, version, generatedAt, commit, node, casesId, casesSha256, thresholdsSha256, judge{...,results[]}, artifacts, human{...}, negControls{boilerplate}, baseline{status,checked,comparisons,tolerance}, reportAnnotations{smallSample,nonStatistical,proceduralThreshold,text}, limitations[], aggregate{caseCount,passCount,passRate,meanWeighted,humanSampleCount,humanSampleRate,humanPassCount,humanPassRate,minObservedDimension,maxDimensionAtMost2Count,unresolvedBlocking,modelHumanMeanAbsDiff,modelHumanMeanSignedDiff,disagreementCells,arbitrationRequired,calibrationRequired,boilerplateWeighted,boilerplatePass,boilerplateControlFailed,baselineStatus}, caseResults[{caseId,preset,workflow,effectiveSource,effectiveScores,modelScores,humanScores,humanReviewer,dimensionGaps,weightedAverage,weightedThreshold,minScore,dimensionsAtMost2,unresolvedBlocking,weightedPass,dimensionsPass,blockingPass,pass}], gates[], verdict:'pass'|'fail', failures[]`。

## 4. 确定性校验（`verify.mjs` / `verifyQualityResult`）

必须全部满足（任一不满足 → 非零/失败）：

- 用例：≥8、id 唯一、7 预设齐全、三流程齐全、每例 7 维权重合法（正数、和=1）、`weightedThreshold` 存在；`casesSha256` 与当前 `cases.v1.json` 一致；`thresholdsSha256` 一致。
- judge：模型/版本/promptId+sha256（=当前 `judge-prompt.v1.md`）/`independent:true`/`producer:false`/sessionId/completedAt；每例恰一份分数；7 维 1–5 整数；blockingFindings severity 合法且 description 非空；`evidence` 哈希与 `artifacts` 一致；`artifacts` 每例 64-hex artifact/proof 哈希（评审绑定实际产物）。
- human：reviewers 合法（role/signedAt）；样本数 ≥max(3, ceil(30%×例数))；每例盲评（blind=true）；reviewer 在册；7 维 1–5 整数；scoredAt；抽样覆盖三类流程；`signoff.signedBy/signedAt/statement` 非空。
- 分差/仲裁：任一维 |差|>1 必须有完整仲裁记录；均分差 ≤0.5；`arbitrationRequired=0`。
- 负对照：boilerplate 7 维分数合法、`caseId:'neg-boilerplate'`、artifact 哈希 = 当前 `neg/boilerplate/manifest.json`；必须不通过 rubric。
- 重算：`weightedAverage`、effective 分数（人工优先）、每例 `pass`、`passRate`、`meanWeighted`、`humanSampleRate/PassRate`、`minObservedDimension`、`unresolvedBlocking`、`modelHumanMeanAbsDiff`、`arbitrationRequired`、boilerplate、各 gate、基线与 verdict 全部由引擎重算；**存储的 `aggregate`/`caseResults`/`verdict` 与重算不一致即失败**（自报加权/通过率不被采信）。
- 相对基线（提供冻结基线时）：`passRate ≥ baseline.passRate`；`meanWeighted ≥ baseline.meanWeighted − 0.1`（容差）；违者 `baseline:*` gate 失败。
- 报告标注：`reportAnnotations.{smallSample,nonStatistical,proceduralThreshold}` 均 true；`limitations` ≥3 且含「非统计证明/程序性门槛/小样本」声明；`caseResults` 必须附逐例分数与分差。

## 5. 门槛（`harness/thresholds.v0.2.0.json.quality`）

绝对：`passRate ≥ 0.80`（10 例 → ≥8；8 例 → ≥7）；`meanWeighted ≥ 3.8`；人工抽样 `humanPassRate ≥ 0.80`；`minObservedDimension ≥ 3`（**任何用例任何维度 ≤2 即失败**）；`unresolvedBlocking = 0`；`humanSampleRate ≥ 0.30`；`humanSampleCount ≥ 3`；`modelHumanMeanAbsDiff ≤ 0.5`；`arbitrationRequired = 0`；`boilerplateControlFailed = true`。
相对（首版）：绝对门槛通过 + 人工签署后冻结 `quality.v0.2.0.json`；之后按上述相对规则比较。
**声明**：小样本（10 用例，人工 ≥3 例）/程序性门槛/**非统计证明**；报告附逐例分数、分差与（可选）CI/分差汇总，不宣称统计证明（Q-05 / N-09）。

## 6. 基线

- 尚未冻结（无结果）。冻结命令：`node scripts/harness-freeze.mjs --quality`；只接受 `verify` 通过且 `verdict=pass`、带人工签署的结果；拒绝覆盖已有基线（需 `--force`）。基线记录 `passRate/meanWeighted/perDimension/tolerance(0.1)/sourceResult.sha256/signoff`，不是"结果文件"。
- `release-gate` G5 要求基线 `status:'frozen'` 且 `sourceResult.sha256` 与当前 `quality.json` 一致；否则 pending/fail。

## 7. 命令

```powershell
# 1) 真实评审/盲评完成后：
node scripts/harness-quality.mjs run --judge <judge.json> --human <human.json> --out harness/results/v0.2.0/quality.json
# 2) 校验（可单独跑；release-gate 复用同一逻辑）：
node scripts/harness-quality.mjs verify --result harness/results/v0.2.0/quality.json
# 3) 冻结：
node scripts/harness-freeze.mjs --quality
# 4) 或直接：
node harness/quality/run.mjs --judge ... --human ...
node harness/quality/verify.mjs --result ...
```
`verify.mjs` 对模板/缺人工/低分/缺维度/blocking/负对照通过/签名缺失/哈希过期一律非零退出。

## 8. 当前状态与待办

- `harness/results/v0.2.0/quality.json`：**不存在**（独立模型评审已完成；待真人盲评+签字后由 `run.mjs` 组装）。
- `harness/baselines/quality.v0.2.0.json`：**不存在**（待通过结果后冻结）。
- `harness/quality/artifacts/v0.2.0/`：**已生成 10/10**（真实流水线全链路 + shallow/deep evidence verify 通过；`index.json`、`GAPS.md`；生成器 `generate-artifacts.mjs`，单人复核可用约 2 分钟重建）。q-09 因 md 渲染器不支持图片语法，正文以文字披露图片归属并将 3 张原图归档于 `assets/`，proof-summary 第 12 节如实说明；首轮模型评审的 blocking 已记录为 resolved，复评通过。
- 独立模型评审输入：`harness/quality/judge-result.v0.2.0.json`（模型 `deepseek-v4-flash`，独立子代理会话 `5f6aabd9-…`，`independent:true, producer:false`；10 例模型分 + `neg-boilerplate` 2.15 不通过；q-09 复评 4.50）。**这不是人工分**。
- 人工盲评包：`harness/quality/human-review-kit/`（推荐 q-01/q-06/q-09；`human-review.v0.2.0.blank.json` 分数/姓名/时间/签名全空；等待真人填写）。
- 模板/示例仅作填写指引；**不是结果**；`verify` 拒绝模板（TEST-HARN-03）。
- 测试：`tests/unit/harn-04-quality.test.mjs` 覆盖合格/低分/blocking/人工比例不足/未分层/缺维度/越界/缺签名/未盲评/非独立/哈希过期/缺 artifact/缺证据哈希/passRate/仲裁/均分差/套话负对照/基线冻结与容差/存储矛盾/CLI 模板拒绝。
- 偏差：G5 的「人工一致」用逐维均分差 ≤0.5 + >1 仲裁表达；代码评审而非人工逐项复核全部产物由 G6/G9 与审查记录承担。已知产物质量观察（供人工复核，不代填）：q-03/q-10 有少量推断未标注（accuracy=3、major）；q-06 延伸思考中间式笔误（accuracy=3、major）；q-08 自测区两条无题干残句（major）；q-02 参考文献合并在同一 `<p>`；q-07 模板答案顺序/一处 excerpt 定位错配；q-09 md 不内嵌位图（已披露）。
