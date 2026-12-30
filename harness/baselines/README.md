# 基线（首版冻结策略，§10.5 / ADR-0010）

## 当前状态

| 文件 | 状态 | 说明 |
|---|---|---|
| `nl.v0.2.0.json` | **已冻结**（2026-12-30，工作树） | 源结果 `harness/results/v0.2.0/nl.json`，`sourceResult.sha256=367d9e29a4e7faab949cc86cc4f872035e9b862de1828decac00d484f9871f08`；证据等级 `replay-synthetic`（不是真实模型质量证明） |
| `quality.v0.2.0.json` | **未冻结** | 需真实模型评审 + 人工盲评（≥3 例/三类流程）+ 人工签署的合格结果；通过绝对门槛后运行 `node scripts/harness-freeze.mjs --quality` |

## 冻结规则

- **NL**：`node scripts/harness-freeze.mjs --nl`。只接受 `verifyNlResult` 通过（当前语料/提示词/候选/阈值哈希一致、绝对门槛通过、三负对照按预期失败、新回放一致）且 `verdict=pass` 的 replay 结果。冻结后记录六项指标、counts、CI、负对照、相对规则、`sourceResult.sha256`、语料/提示词/候选/阈值哈希。已存在的冻结基线**不会静默覆盖**；需要 `--force`（在发布候选上重跑后重冻；走评审记录）。
- **质量**：`node scripts/harness-freeze.mjs --quality`。只接受 `verifyQualityResult` 通过 + `verdict=pass` + `human.signoff` 完整的结果；记录 `passRate/meanWeighted/perDimension/caseCount/humanSampleCount/humanSampleRate/tolerance(0.1)/sourceResult.sha256/signoff`。基线是**指标快照**，不是结果文件、不含 verdict。
- **在发布候选 commit 上**：重跑 `harness-tests`、`harness-nl`、质量评测；若结果文件重新生成（`generatedAt/commit` 变化 → sha 变化），必须 `--force` 重新冻结 NL（及 quality）基线，使 `sourceResult.sha256` 与结果一致。打 tag 后**不得修改**基线；阈值/基线变更走 Requirement change + ADR + CHANGELOG。

## 相对门槛

- NL（`thresholds.v0.2.0.json.nl.relative`）：`criticalFieldAccuracy`、`askWhenNeededRecall`、`autoStartRate` **≥ 基线**；`wrongDefaultRate`、`overAskingRate`、`invalidStarts` **≤ 基线**。绝对门槛仍同时生效。
- 质量：`passRate ≥ baseline.passRate`；`meanWeighted ≥ baseline.meanWeighted − 0.1`（评审噪声容差）。绝对门槛仍同时生效。
- `release-gate` G4/G5 另要求：基线 `status:'frozen'` 且 `sourceResult.sha256 === 当前结果文件 sha256`；基线缺失 → `pending`（不是 pass）；不一致 → `fail`。

## 重新冻结示例（发布候选）

```powershell
node scripts/harness-tests.mjs
node scripts/harness-nl.mjs --candidates replay
node scripts/harness-freeze.mjs --nl --force
# 质量（真实评审+人工签字后）：
node scripts/harness-quality.mjs verify --result harness/results/v0.2.0/quality.json
node scripts/harness-freeze.mjs --quality --force
node scripts/release-gate.mjs
```

基线改动/漂移不得通过改阈值或改金标规避；须记录原因、评审与 CHANGELOG。
