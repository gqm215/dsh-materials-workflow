# NL intake harness — replay / replay-synthetic (v0.2.0)

> **证据等级：REPLAY/SYNTHETIC。** 候选回放快照由 `harness/nl/seed.mjs` 确定性生成，不是真实模型输出；本结果**不能**作为真实模型抽取质量证据。live 模型评测未运行。

- verdict: **PASS**
- generatedAt: 2026-12-29T18:45:34.978Z
- commit: 2ea6d2125603c67f734d7d0aa9837c28f5e1cd50 / node v24.16.0
- corpus: corpus.v1 (130 items; held-out 46); candidates: replay-synthetic-v1 (synthetic replay)
- corpusSha256: `be725476670dcfb8e03791f85718eb08c0a7cedae20ae6c0e21ec1d27beda896`; promptSha256: `ace6db79900bc11fd2012a97f146ba0b948b4a490722790d6bf5865f5c2bfeb2`; candidateSnapshotSha256: `86b29f354075828c42e71523830215c915f90de90a596395b45bfa5c6462edc0`

## 门槛（held-out 为主口径）

| 指标 | 观测（held-out） | 门槛 | 判定 |
|---|---|---|---|
| criticalFieldAccuracy | 100.00% | ≥95% | PASS |
| askWhenNeededRecall | 100.00% | ≥95% | PASS |
| wrongDefaultRate | 0.00% | ≤1% | PASS |
| invalidStarts | 0 | =0 | PASS |
| overAskingRate | 0.00% | ≤10% | PASS |
| autoStartRate | 100.00% | ≥90% | PASS |

- sample: N=46, slots=276, shouldAsk=24, complete=22, mustNotStartProbes=3
- CI95: criticalFieldAccuracy [98.6%, 100.0%]; askWhenNeededRecall [86.2%, 100.0%]; autoStartRate [85.1%, 100.0%]; wrongDefaultRate [0.0%, 1.4%]
- 信息项: pendingQuestionPrecision=100.00%; rawExtractionFieldAccuracy=40.63% (rawN=32, NL-path only)

## 逐字段分项

| 槽位 | 正确/总数 | 准确率 | wrongDefault 槽位 |
|---|---|---|---|
| mode | 46/46 | 100.00% | 0 |
| operations | 46/46 | 100.00% | 0 |
| format | 46/46 | 100.00% | 0 |
| structure | 46/46 | 100.00% | 0 |
| sources | 46/46 | 100.00% | 0 |
| acceptance | 46/46 | 100.00% | 0 |

## 负对照（同一评分器；必须全部失败）

| 策略 | 失败的门槛 | 判定 |
|---|---|---|
| always-ask | overAskingRate, autoStartRate | FAIL (as expected) |
| always-start | criticalFieldAccuracy, askWhenNeededRecall, invalidStarts | FAIL (as expected) |
| default-everything | criticalFieldAccuracy, askWhenNeededRecall, wrongDefaultRate, invalidStarts | FAIL (as expected) |

全负对照按预期失败: **true**

## 基线

- not-frozen（首版基线尚未冻结；见 harness/baselines/README.md）

## 口径与限制

- REPLAY/SYNTHETIC：候选回放快照由 seed 模板确定性生成，含故意错误（真引文错值等）；不是真实模型抽取输出，不能作为模型质量证据。
- 小样本 + 点估计（程序性门槛，非统计证明）：held-out 46 项（276 槽位）；报告 Wilson 95% CI；v0.2.0 不宣称统计证明（§10.3.2）。
- invalidStarts=0 由确定性规则单测（TEST-NL-*）+ 全语料断言 + 审计事件共同守住，不是概率抽样结论。
- rawExtractionFieldAccuracy 为信息项；分母为 NL 路径有候选抽取的项（命令路径无模型抽取，不计入 rawN），与 6N 不同，已单列。
- 命令路径无模型抽取：命令项由 flags/--set 决定，候选回放快照中 candidate=null。
- toolchain/preflight 不在 NL 评测范围：replay 注入 all-present stub 以隔离抽取；预检由 TEST-FMT-10 / G6 覆盖。
- held-out 不参与规则/提示词调参；候选构造在 dev 上校验后原样用于 held-out（合成回放构造，不是引擎规则调参）。

逐例结果见同目录 `nl.json` 的 `items`/`observations`/`probeRows`。
