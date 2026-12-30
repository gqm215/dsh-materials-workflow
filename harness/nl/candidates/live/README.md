# Live / 人工录制候选接口契约（尚未运行任何 live 模型评测）

`harness/nl/candidates/corpus.v1/replay-synthetic-v1/` 是**合成回放快照**（由 `seed.mjs` 确定性生成，含故意错误），**不是真实模型输出**。live 模型评测在 v0.2.0 为**可选**（§10.3 / §11.6 G4 的命令是 `--candidates replay`）；若提供，必须遵守本契约并标注 `evidenceClass: "live-model"`，不得与 replay 混用或冒充。

## 方式 A：live 调用（DSH headless/SDK，A10）

1. 使用固定抽取提示词 `harness/nl/extract-prompt.v1.md`（记录 `prompt.id` + `promptSha256`）。
2. 非交互调用固定模型/参数（记录 `model.id`、`modelVersion`、`params`、`provider`）；每个语料项单独请求，输入为权威话语（及命令路径的 flags），**不把金标/引擎规则/候选示例**放进提示词。
3. 将模型原始响应与元数据落盘为 `harness/nl/candidates/corpus.v1/<modelId>/<itemId>.json`，格式见 `EXAMPLE.json`（`_template` 删除、`synthetic:false`、`source:"live"`，`live: {provider, model, modelVersion, params, sessionId, recordedAt, operator, promptSha256, transcriptSha256}`）。
4. 生成候选清单 `candidates/corpus.v1/<modelId>.manifest.json`（含每文件 sha256、`snapshotSha256`、`evidenceClass:"live-model"`）。
5. 运行评测（当前 `run.mjs --candidates replay` 只实现 replay；live 结果由独立录制/评测流程生成后用 `harness/nl/verify.mjs` 校验）。结果必须带 `mode:"live"`、`evidenceClass:"live-model"`、`synthetic:false`、`live.{recordedBy,recordedAt,model,promptSha256}`；release-gate 会要求 `--require-live` 才把 live 作为必须项，默认 replay 结果只按 replay 证据对待。

## 方式 B：人工按提示词录制（A10 不可用时）

- 操作者按 `extract-prompt.v1.md` 将模型/自己的抽取结果**原样**录制为候选 JSON；`live.recordedBy` 记录操作者，`live.recordedAt` 记录时间，`live.model` 记录实际模型/版本（人工录制需注明 `recordedBy` 与 `method:"manual-recording"`）。
- **禁止手改候选或事后补写候选以让指标过门**；候选快照 hash 入 manifest，录制后不可改。人工录制的候选同样是 `live-model` 证据，须与金标分离；若无法真实调用模型，应在发布证据中如实声明「live 未运行，仅有 replay-synthetic」，不得声称真实模型质量。

## 校验要点（verify 对 live 结果）

- `mode === "live"`、`evidenceClass === "live-model"`、`synthetic === false`、`model.provider !== "none"`、`live.{recordedBy,recordedAt,model,promptSha256}` 非空。
- 语料/提示词/阈值/候选 hash 与当前文件一致（不一致须重跑）；指标/负对照/门槛与 replay 同一套校验；`evidenceClass` 不可被升级。
- 发布门槛 G4 的命令与证据在 v0.2.0 使用 replay；`--require-live` 时才要求 live。replay 结果在报告/门禁中始终标注为 replay-synthetic，**不当作 live 模型质量证据**。

`EXAMPLE.json` 仅为模板（`_template: true`），不是真实录制；不得计入评测。
