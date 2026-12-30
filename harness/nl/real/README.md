# 真实样本后补机制（corpus.v2，尚未收录任何真实样本）

v0.2.0 的 NL 评测语料是**合成种子**（`corpus.v1.jsonl`，`source: "synthetic-seed-v1"`）。真实用户话语样本按规格 §10.3.1 在**后续版本** `corpus.v2.jsonl` 追加；v1 与 v2 并存，发布门槛使用 manifest 指定的当前版本（v0.2.0 用 v1）。

本目录当前只有模板与说明，**不包含真实样本**；`corpus.v2.real.template.jsonl` 的每一行都带 `_template: true`，不得当作真实语料计入指标。

## 收录要求（每条 `source: "real"`）

| 字段 | 含义 | 必填 |
|---|---|---|
| `id` | 全局唯一（`nl-r0001` 等），不得与 v1 冲突 | 是 |
| `split` | `dev` 或 `heldout`；held-out 不参与规则/提示词/示例调参，且不因看过结果而移动 | 是 |
| `source` | 固定 `"real"` | 是 |
| `utterance` | 用户真实话语；可按规则匿名化（人名/机构/路径/URL/密钥），不得改变意图与关键字段 | 是 |
| `expected` | 与 v1 相同：`shouldAsk`、`askFields`、`invalidStart`、`expectedDecision`、`critical`（值或 null）、`reason` | 是 |
| `consent` | 授权记录：`{basis: "user-consent"\|"internal-authorized"\|"public-dataset", ref: "<记录/工单/许可证>", obtainedAt: "<ISO>"}` | 是 |
| `anonymized` | `{method: "manual-redaction"\|"automated+review", reviewer: "<id>", reviewedAt: "<ISO>"}` | 是 |
| `annotator` | 标注者标识（不得是引擎规则代码本身）；`<id>` | 是 |
| `arbitration` | 标注分歧时的仲裁记录 `{by, at, note}`（无分歧可省略） | 否（有分歧时必填） |
| `notes` | 来源背景/边界说明 | 否 |

## 流程

1. 采集：用户授权（`consent`）→ 按规则匿名化（`anonymized`：人工或自动+复核；去除直接标识符，保留字段语义）。
2. 标注：人工按权威话语给出的**固定金标**（不是模型输出、不是规则输出）；`annotator` 记录标注者。
3. 仲裁：标注不一致或与规则冲突时记录 `arbitration`；不得为了让引擎过门而改金标。
4. 切分：保持 held-out ≥30% 且 shouldAsk/complete 均衡；held-out 段不得用于调规则/提示词/候选构造；如需调参只用 dev。
5. 版本化：`corpus.v2.jsonl` + 新 `manifest.json`（文件 sha256、条数、split、标注者、`tuningRisk`）；`heldout.v2.jsonl` 单独文件；候选抽取快照放 `candidates/corpus.v2/<modelId>/`，live/录制候选按 `candidates/live/README.md` 记录模型、版本、时间、操作者。
6. 门槛：当前发布版本仍用 manifest 指定的版本；换版本须走 Requirement change/ADR + 新基线（`harness/baselines/nl.v0.2.0.json` 冻结后不得修改）。

## 禁止事项

- 不得把合成/回放结果写成 `source: "real"`；不得伪造 `consent`/`anonymized`/`annotator`。
- 不得把真实样本的 held-out 用于规则/提示词调参；不得在看过 held-out 结果后改金标。
- 不得提交含个人隐私/密钥/未授权内容的样本；不得省略授权与匿名化记录。
- 真实样本评测结果同样受 §10.3 口径与负对照约束；v0.2 的小样本结论不作为统计证明。
