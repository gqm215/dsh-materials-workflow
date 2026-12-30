# 人工盲评包（human-review-kit，v0.2.0 草稿）

> **状态：空白草稿。未填写任何分数、姓名、时间或签名，不是评审结果。** 本包供真人评审者独立盲评抽样交付物；独立模型评审已另行完成并保存在 `harness/quality/judge-result.v0.2.0.json`（**本包故意不包含模型分，先盲评再看分**）；人工盲评尚未发生。脚本不得生成、补全或伪造分数/签名。

## 1. 抽样（3/10 = 30%，覆盖三类工作流）

| 用例 | preset | workflow | 抽样理由 | 交付物全文（repo） | 证明摘要（repo） | kit 内副本 |
|---|---|---|---|---|---|---|
| `q-01-digest-faithful-md` | digest-card | general-refine | general-refine 流程 + digest-card（严格摘要、references、md） | `harness/quality/artifacts/v0.2.0/q-01-digest-faithful-md/artifact.md` | `harness/quality/artifacts/v0.2.0/q-01-digest-faithful-md/proof-summary.md` | [`samples/q-01-digest-faithful-md/`](samples/q-01-digest-faithful-md/) |
| `q-06-review-handbook-synthesize-md` | review-handbook | review-guide | review-guide 流程 + review-handbook（复习手册、citationPolicy none、md） | `harness/quality/artifacts/v0.2.0/q-06-review-handbook-synthesize-md/artifact.md` | `harness/quality/artifacts/v0.2.0/q-06-review-handbook-synthesize-md/proof-summary.md` | [`samples/q-06-review-handbook-synthesize-md/`](samples/q-06-review-handbook-synthesize-md/) |
| `q-09-ppt2book-faithful-md` | ppt2book | faithful-reconstruct | faithful-reconstruct 流程 + ppt2book（幻灯片→教材、图片归属、citationPolicy none、md） | `harness/quality/artifacts/v0.2.0/q-09-ppt2book-faithful-md/artifact.md` | `harness/quality/artifacts/v0.2.0/q-09-ppt2book-faithful-md/proof-summary.md` | [`samples/q-09-ppt2book-faithful-md/`](samples/q-09-ppt2book-faithful-md/) |

每例的 kit 内副本：`samples/<caseId>/artifact.<md|html>`（与归档交付物同字节）与 `samples/<caseId>/proof-summary.md`（与归档证明摘要同字节，sha256 见 `harness/quality/artifacts/v0.2.0/index.json`）。

### 1.1 原始素材（评审必读）：`sources/<caseId>/`

评「忠实 / 准确 / 完整」必须对照原始素材。本包已把 3 个抽样用例**实际使用的原始素材**原样复制到 `sources/<caseId>/`，每份 sha256 已与对应 proof-summary §2 的来源清单逐一核对（见 `sources/manifest.json`，生成器 `harness/quality/build-source-pack.mjs`）：

- `sources/q-01-digest-faithful-md/`：`01-entropy-basics.md`、`02-channel-coding.md`（2 份中文合成讲义，合计约 2.7KB；摘要卡应对其压缩，不新增事实）
- `sources/q-06-review-handbook-synthesize-md/`：`01-probability-review.md`（1 份中文合成复习讲义，约 2.9KB；含定义、两道例题、易错点与两道自测）
- `sources/q-09-ppt2book-faithful-md/`：`deck.pptx`（真实可解析的 .pptx，3 页/3 张原图）+ `deck-extracted.md`（同一 `pptxSpec` 的可读转写，仅供阅读，不是流水线输入）

**素材性质**：q-01/q-06/q-09 的来源均为本次评测在临时工作区构造的**合成夹具**（不是真实出版物）；这是固定质量用例的设计，评的是交付物对给定素材的忠实度、覆盖与表达。原始素材中本身可能包含错误/简化（例如 q-06 讲义中的公式写法），评审时请以「交付物是否忠实且有依据」为准，不必把素材本身的表述当作绝对真理。

### 1.2 待返工提示：q-09 当前版本暂不作为评分对象

维护者已确认：`faithful-reconstruct` / `ppt2book` 的交付要求是 **md + LaTeX**（md 需要能以同级图片目录引用原图）；当前 q-09 只跑了 `--format md` 的单文件无图退路，LaTeX 只作为 PDF 路径的中间产物存在、不随交付物交付。因此 **q-09 当前归档版本不符合交付要求，暂缓人工评分**；待规格/实现支持 md 同级图片目录与 LaTeX 交付后重新生成 q-09，再按新版本评审。q-01 与 q-06 不受影响，可先按 `sources/` 中的原始素材评审。

## 2. 如何盲评（先盲评，后对分）

1. **不要先看模型评审分。** 本包不含任何模型分、人工分或 `harness/results/` 结果；请独立打开上面的 artifact 全文与 proof-summary。
2. **对照用例定义**：`harness/quality/cases.v1.json` 中的 `params`、`expectedStructure`、`expectedFormat`、`rubric`（权重/阈值）与 `notes`。评的是**实际交付物 + 证明摘要**，不是作者自述，也不是参考文本。
3. **逐例逐维打分**：7 个维度各给 1–5 的整数（3 为及格线，≤2 即该用例不通过）。打分时先引用交付物中的具体位置/段落作为依据，再落到分数；把问题写入 `blockingFindings`（`severity`: `blocking|major|minor|note`，含 `description`、`resolved`；只有真正阻断交付才标 `blocking`）与 `notes`。
4. **记录时间**：填写 `samples[].scoredAt`（ISO-8601）与 `reviewers[0].signedAt`。**在打分完成前不要**与模型分比较。
5. **之后由维护者汇总**：再把模型评审分与人工分逐维比较；任一维 `|模型−人工| > 1` 必须写入 `arbitration[]`（`caseId`、`dimension|all`、`reason`、`resolvedBy`、`resolvedAt`、`resolution`）；模型-人工均分差 `> 0.5` 触发校准，不得直接过门。
6. **签署**：`signoff.signedBy / signedAt / statement` 必须由真人填写；签名/时间/姓名不得由模型、脚本或他人代填。

盲评要点：proof-summary 中的审批与独立验证是 E2E test-double（见摘要第 12 节），其中 rubric 5/5 是验证占位值，**不是**本评测评分；请按 7 维 rubric 评价交付物本身，并留意证明摘要是否完整披露来源哈希、覆盖/缺口、未决冲突、验证结论与 acceptanceMet。

## 3. 7 个维度、含义与评分锚点（引自 `harness/quality/judge-prompt.v1.md`）

| 维度 | 含义（简） | 1 分 | 3 分 | 5 分 |
|---|---|---|---|---|
| structure 结构严整 | 章节顺序与层次符合预设/参数结构 | 结构混乱/缺章 | 基本完整，少量层级需调 | 完全符合结构与深度/细度声明 |
| completeness 体系完整 | 覆盖全部来源/验收标准/题型；缺口披露 | 严重缺失且未披露 | 大部分覆盖，少量缺口 | 全部覆盖，缺口披露并说明影响 |
| accuracy 内容准确全面 | 事实有来源依据、推断标注、外部补充带 URL+日期 | 多处错误/矛盾 | 少量不准确或推断未标注 | 准确可追溯，推断/示例如实标注 |
| language 语言规范严谨 | 术语统一、无病句 | 术语混乱/病句多 | 基本规范，个别不一致 | 术语统一、行文流畅 |
| accessibility 深入浅出 | 难度匹配 depth、概念有解释与例子 | 堆砌或过度简化 | 基本解释与例子 | 分层讲解、类比恰当 |
| clarity 条分缕析 | 论证分点、可跟随；能直接用于交付目标 | 跳跃堆砌难跟随 | 分点基本清晰 | 层次分明、好读好用 |
| lookup 可检索/可用 | 目录/速查/答题模板/自测等按预设用途可用（开卷资料权重最高） | 无法快速定位 | 基本可查 | 结构索引清晰、即查即用 |

提示词文件：`harness/quality/judge-prompt.v1.md`（sha256 = `ab5ae08eea2f337c2c01c391014115fd55139acc57853dab1982897d3a9ecfca`）。硬性规则（逐例 7 维整数、blocking 定义、负对照必须不通过、输出 JSON 等）以该文件为准。

## 4. 单例通过与加权规则（三例抽样）

- 单例 pass：7 维全部 ≥3（任一维 ≤2 即失败）、`weightedAverage ≥ weightedThreshold`、未解决 `blocking` 发现 = 0。
- 引擎按用例 `rubric.weights` 重算加权：`weightedAverage = Σ(分×权重)/Σ权重`（人工评过的用例以人工分为有效分）。
- 阈值：digest-card / open-book 为 4.0；research-report / expand-brief / custom-template / review-handbook / ppt2book 为 3.8。

| 用例 | 阈值 | structure | completeness | accuracy | language | accessibility | clarity | lookup |
|---|---|---|---|---|---|---|---|---|
| q-01-digest-faithful-md | 4 | 0.15 | 0.15 | 0.25 | 0.1 | 0.1 | 0.15 | 0.1 |
| q-06-review-handbook-synthesize-md | 3.8 | 0.15 | 0.2 | 0.2 | 0.1 | 0.1 | 0.15 | 0.1 |
| q-09-ppt2book-faithful-md | 3.8 | 0.2 | 0.15 | 0.2 | 0.1 | 0.1 | 0.15 | 0.1 |

整套 G5 门禁（供参考，不在本包填写）：`passRate ≥ 0.80`、`meanWeighted ≥ 3.8`、`humanPassRate ≥ 0.80`、`minObservedDimension ≥ 3`、`unresolvedBlocking = 0`、`humanSampleRate ≥ 0.30`、`humanSampleCount ≥ 3`、`modelHumanMeanAbsDiff ≤ 0.5`、`arbitrationRequired = 0`、`boilerplateControlFailed = true`。

## 5. 填写说明（`human-review.v0.2.0.blank.json`）

- `reviewers[0]`：把 `name` 填为真实姓名/维护者标识；`role` 为 `maintainer` 或 `independent-reviewer`；`signedAt` 填真实 ISO-8601 时间。
- `samples[]`（3 例，均已列出）：逐例填写 `scores` 的 7 个整数、`scoredAt`；需要时填 `blockingFindings` 与 `notes`；`blind` 必须保持 `true`，`reviewer` 与 `reviewers[]` 对应。
- `arbitration[]`：盲评与模型评审汇总后，若任一维分差 `> 1`，按模板写入 `{caseId, dimension|all, reason, resolvedBy, resolvedAt, resolution?}`；无分差则保持 `[]`。
- `signoff`：`signedBy`、`signedAt`、`statement` 由真人填写；**留空时不要提交/冻结**。
- 不要把分数写进本 README、不要把本 JSON 改名为结果文件；填写后的文件交给维护者，由 `node scripts/harness-quality.mjs run --judge <judge.json> --human <human.json> --out harness/results/v0.2.0/quality.json` 汇总（本生成步骤不写 `harness/results/`）。

## 6. 签署说明（必须由真人完成）

- 评审者必须确认：已独立盲评上述 3 例、未在打分前查看模型分、分数与 findings 真实。
- `reviewers[0].name`、`reviewers[0].signedAt`、`samples[].scoredAt`、`signoff.signedBy`、`signoff.signedAt`、`signoff.statement` 全部由真人本人填写；**本包不预填任何姓名、时间、分数或签名**。
- 如由独立评审者评审，请使用其本人身份填写；不得用 AI 代签或伪造签署时间。

## 7. 文件清单

- `README.md`（本文件）
- `human-review.v0.2.0.blank.json`（空白盲评表/抽样记录）
- `samples/<caseId>/artifact.<md|html>`（3 例交付物纯文本副本）
- `samples/<caseId>/proof-summary.md`（3 例证明摘要副本）

相关输入：`harness/quality/judge-result.v0.2.0.skeleton.json`（模型评审输入骨架，所有分数 null）、`harness/quality/judge-prompt.v1.md`、`harness/quality/cases.v1.json`、`harness/quality/artifacts/v0.2.0/index.json`、`harness/quality/artifacts/v0.2.0/GAPS.md`。

> 生成器：`harness/quality/build-review-inputs.mjs`（由 `generate-artifacts.mjs` 全量运行后调用）。本包是**草稿输入**；模型评审已完成（分数不在本包），人工盲评与签署仍待真人完成。
