# 证明摘要（proof-summary）— q-05-custom-template-faithful-md

> 本摘要由 `harness/quality/generate-artifacts.mjs` 从本次真实运行冻结的机器数据整理：`evidence/<runId>/*.json`、`_dsh/runs/<runId>/50_final/final-map.json`、`render.json`、`traceability.json`、`.workflow/requirement.json`、`20_corpus/claims.jsonl`、`ledger/coverage.json`。不含手写结论，也不含 G5 质量评分（模型评审与人工盲评另填）。

## 0. 运行身份

| 项 | 值 |
|---|---|
| caseId | `q-05-custom-template-faithful-md` |
| title | 信息熵与信道容量通用整理 |
| runId | `custom-template-20261230-4bbb` |
| preset / workflow | custom-template@0.2.0 / general-refine@0.2.0 |
| mode / format | faithful / md（deliverable.md） |
| citationPolicy / externalLinks | references / forbid |
| depth / granularity | standard / standard |
| minChars / minBytes | 800 去空白字符 / 512 字节 |
| commit | `c4f9b83b22f130b440896cebe52b359a4382a48c` |
| generatedAt（证据构建时间） | 2026-12-30T07:25:51.386Z |
| humanApproval（证据记录） | `none`（见下方审批说明） |

### 审批记录（真实记录，如实披露 test-double）

| 审批 | 阶段 | gate | 决定 | decidedBy | via | 主体哈希 |
|---|---|---|---|---|---|---|
| APR-0001 | confirm-requirement | requirement | approve | human | test-double | `ab66444d763a0cf3…` |
| APR-0002 | confirm-plan | plan | approve | human | test-double | `51612b1d72bbdcac…` |
| APR-0003 | approval | final | approve | human | test-double | `9caa2edb1b7a1162…` |

> All gate approvals were supplied by the E2E test-double (approveAnswer -> actor.via="test-double"). They are NOT real human signoffs; the evidence report records humanApproval=none.

## 1. 交付物与归档绑定

- 发布路径：`deliverables/custom-template-20261230-4bbb/deliverable.md`（3545 字节，md），sha256 = `5bff5f41c292c4ec8e2a5f88f4335fa4d977428427f70026126195f1b0a451e3`
- 归档副本：`harness/quality/artifacts/v0.2.0/q-05-custom-template-faithful-md/artifact.md`，sha256 = `5bff5f41c292c4ec8e2a5f88f4335fa4d977428427f70026126195f1b0a451e3`
- 候选与交付物字节一致（engine-verified）：candidateMatchesDeliverable = true
- 渲染：adapter=builtin-md；tool=builtin-md；writer=engine；draftSha256=`902f69ae7e40ecd490e54c8899d171f091201aed826a1c107a5b05ea37c7710f`
- candidate sha256 = `5bff5f41c292c4ec8e2a5f88f4335fa4d977428427f70026126195f1b0a451e3`；render.json finalMap.sha256 = `b74fddfba5689b319c906e6bffb6ec5d86a3eaed5a6d2435ece982436a687051`

## 2. 来源清单与哈希（engine-verified）

- manifest sha256：声明 `64069711e97359081ae2981c1847abe61e65bb62649ea3e2e02da0311773b415` / 实际 `64069711e97359081ae2981c1847abe61e65bb62649ea3e2e02da0311773b415`；extraction index sha256：`4b8b9bdb9b9bb98581102935a75279af2bbb69e076823a672b8adb795c707ad9`
- authority：order=[S001, S002]，rule=earlier-wins

| 来源 | 路径 | 字节 | sha256 | extractor | status | blocks | images |
|---|---|---|---|---|---|---|---|
| S001 | `sources/01-entropy-basics.md` | 1293 | `77e48d8d992d2ee4ccfb3390cee2aec4dffefa27b237b200bdceafa401cfaa04` | builtin-text | ok | 7 | 0 |
| S002 | `sources/02-channel-coding.md` | 1381 | `eb5de7b2e7052be5b41052ba6d6acac9cfb47ce45eaa71534470927582b5e54b` | builtin-text | ok | 9 | 0 |

## 3. 覆盖账本与缺口

- 统计：total=7，used=7，cited=0，pending=0，uncertain=0，failed=0，excluded=0，covered=7
- 缺口：open=0，accepted=0，resolved=0
- 缺口明细：无（0 条）。

| 单元 | 类型 | 标签 | 来源/锚点 | 状态 | 引用/排除理由 |
|---|---|---|---|---|---|
| SRC-001 | file | 01-entropy-basics.md | S001 | used | refs: C001 |
| SRC-002 | file | 02-channel-coding.md | S002 | used | refs: C001 |
| SEC-001 | section | 信息熵的定义 | S001#L1-L1 | used | refs: C001 |
| SEC-002 | section | 熵的性质与例子 | S001#L7-L7 | used | refs: C001 |
| SEC-003 | section | 信道容量 | S002#L1-L1 | used | refs: C001 |
| SEC-004 | section | 信源编码与信道编码 | S002#L7-L7 | used | refs: C001 |
| SEC-005 | section | 信息论的意义与边界 | S002#L13-L13 | used | refs: C001 |

## 4. 未决冲突

- 冲突统计：total=0，resolved=0，open=0
- 未决冲突：无（conflicts.jsonl 为空，无来源表述冲突需要裁决）。

## 5. 独立验证结论（非 owner 会话；E2E test-double 验证者）

- 总体 verdict（派生）：**pass**；open blocking=0，open major=0，open blocking/major=0；findings=0
- 独立性：producer=[e2e-owner-0001]；verifier/reviewer=[e2e-verifier-0001, e2e-reviewer-0001]；disjoint=true；reusedSessionIds=[]

| VT | 任务 | 角色 | covers | 状态 | claim/session | 报告会话 | verdict | binding | tampered |
|---|---|---|---|---|---|---|---|---|---|
| VT-001 | critical-audit | verifier | claims, coverage, traceability, citations, clean-deliverable, source-integrity | done | e2e-verifier-0001 | e2e-verifier-0001 | pass | ok | false |
| VT-002 | rubric-review | reviewer | rubric | done | e2e-reviewer-0001 | e2e-reviewer-0001 | pass | ok | false |

关键结论核验（验证者报告，model-attested）：

| 关键结论 | 结论 | 锚点 |
|---|---|---|
| C001 | confirmed@VT-001 | S001#L3-L3 |
| C002 | confirmed@VT-001 | S002#L3-L3 |
| C003 | confirmed@VT-001 | S001#L9-L9 |
| C004 | confirmed@VT-001 | S002#L5-L5 |
| C005 | confirmed@VT-001 | S001#L11-L11 |
| C006 | confirmed@VT-001 | S001#L3-L3, S002#L3-L3 |
| C007 | confirmed@VT-001 | S002#L15-L15 |

验收核验（验证者报告，model-attested）：

| 验收 | 结论 | 证据说明 |
|---|---|---|
| A1 | met@VT-001 | 最终追踪矩阵 A1 为 met；候选成稿对应章节可定位 |
| A2 | met@VT-001 | 最终追踪矩阵 A2 为 met；候选成稿对应章节可定位 |

### 引擎 rubric 重算（E2E 验证占位，非 G5 质量评分）

- rubric：rubric-standard-v1@1.0.0；阈值来源=engine-rubric-snapshot；阈值={"minDimension":3,"weightedAverage":3.8,"blockingFindings":0,"requireAllDimensions":true}
- 验证会话自报维度分（model-attested，E2E test-double 占位）：{"structure":5,"completeness":5,"accuracy":5,"language":5,"accessibility":5,"clarity":5,"lookup":5}
- 引擎重算（engine-verified）：weightedAverage=5，minScore=5，openBlocking=0，verdict=pass，enginePass=true，recomputed=true
- 报告自报 weightedAverage=5（未采信为引擎值）；issues=[]
- provenance：engine-verified (weightedAverage/thresholds recomputed from engine rubric snapshot); dimension scores are model-attested

> 重要：以上 5/5 维度分是 `runIndependentVerification`（E2E helper）填写的固定占位值，仅用于让 engine 的 rubric 重算链运转；它们**不是**本评测（G5）的模型评审分或人工分。G5 的 7 维分数由独立评审会话与真人盲评另行填写。

> Independent verification was executed by E2E helper verifier/reviewer sessions (non-owner, test-double actors) with model-attested pass reports. The rubric 5/5 dimension scores are E2E placeholders and are NOT the G5 judge/human scores.

## 6. 验收结论（acceptanceMet）

- 由 requirement-trace.json / manifest 记录：met=5，partial=0，unmet=0；**acceptanceMet=true**

| 验收行 | 要求 | 状态 | 最终位置 | 证据 |
|---|---|---|---|---|
| A1 | 覆盖核心结论 | met | ## 第一部分 概述 | claim:C001 |
| A2 | 结论有来源依据 | met | ## 第三部分 结论 | claim:C006 |

结构行（S#）：

| 结构行 | 章节 | 状态 | 最终位置 | 证据 |
|---|---|---|---|---|
| S1 | 第一部分 概述 | met | ## 第一部分 概述 | claim:C001 |
| S2 | 第二部分 分析 | met | ## 第二部分 分析 | claim:C003 |
| S3 | 第三部分 结论 | met | ## 第三部分 结论 | claim:C006 |

## 7. 主张、final-map 与引用摘要

- claims：total=8，key=7；byLabel={"原文事实":6,"跨源归纳":1,"模型推断":1}；keyClaimIds=[C001, C002, C003, C004, C005, C006, C007]；singleSource=[C001, C002, C003, C004, C005, C007]

| 主张 | 标签 | key | 文本（截断） | 来源/外部补充 |
|---|---|---|---|---|
| C001 | 原文事实 | true | 信息熵是信息论中度量随机变量不确定性的基本量，定义为 H(X) = -Σ p(x) log2 p(x)。 | S001#L3-L3 |
| C002 | 原文事实 | true | 信道容量 C 是在给定信道条件下能够可靠传输信息的最大速率，由香农公式 C = B log2(1 + S/N) 给出。 | S002#L3-L3 |
| C003 | 原文事实 | true | 信息熵具有非负性、可加性与极值性，均匀分布的熵达到最大值 log2 n，确定性变量的熵为 0。 | S001#L9-L9 |
| C004 | 原文事实 | true | 香农第二定理指出，只要传输速率低于信道容量，就存在编码方案使误码率任意小。 | S002#L5-L5 |
| C005 | 原文事实 | true | 抛硬币例子中，正面概率 p=0.5 时熵取最大值 1 比特，p=0 或 p=1 时熵为 0。 | S001#L11-L11 |
| C006 | 跨源归纳 | true | 综合两份讲义，信源侧的熵与信道侧的容量构成信息论的两条主线：前者度量不确定性，后者给出可靠传输的理论上限。 | S001#L3-L3；S002#L3-L3 |
| C007 | 原文事实 | true | 信息论提供的是渐近意义下的理论极限，实际系统还受到实现复杂度、时延、功耗与标准兼容性的约束。 | S002#L15-L15 |
| C008 | 模型推断 | false | 整理者提示：若用于课程复习，可把“定义—性质—定理—边界”作为每一节的固定检查清单（整理者归纳，非原文事实）。 | — |

- final-map：writer=engine；adapter=builtin-md；claims=8 条；acceptance=2 条；citations=6 条；candidate=deliverable.md@5bff5f41c292…

| 关键结论位置 | section | 段落 | excerpt（截断） |
|---|---|---|---|
| C001 | ## 第一部分 概述 | 6 | 信息熵是信息论中度量随机变量不确定性的基本量,定义为 H(X) = -Σ p(x) log2 p(x)。[1] |
| C002 | ## 第一部分 概述 | 7 | 信道容量 C 是在给定信道条件下能够可靠传输信息的最大速率,由香农公式 C = B log2(1 + S/N) 给出。[2] |
| C003 | ## 第二部分 分析 | 11 | 信息熵具有非负性、可加性与极值性,均匀分布的熵达到最大值 log2 n,确定性变量的熵为 0。[3] |
| C004 | ## 第二部分 分析 | 12 | 香农第二定理指出,只要传输速率低于信道容量,就存在编码方案使误码率任意小。[4] |
| C005 | ## 第二部分 分析 | 13 | 抛硬币例子中,正面概率 p=0.5 时熵取最大值 1 比特,p=0 或 p=1 时熵为 0。[5] |
| C006 | ## 第三部分 结论 | 18 | 综合两份讲义,信源侧的熵与信道侧的容量构成信息论的两条主线:前者度量不确定性,后者给出可靠传输的理论上限。[1][2] |
| C007 | ## 第三部分 结论 | 19 | 信息论提供的是渐近意义下的理论极限,实际系统还受到实现复杂度、时延、功耗与标准兼容性的约束。[6] |
| C008 | ## 第三部分 结论 | 21 | 整理者提示:若用于课程复习,可把“定义—性质—定理—边界”作为每一节的固定检查清单(整理者归纳,非原文事实)。 |

| 引用编号 | 类型 | 来源/锚点或标题 | URL / accessedAt |
|---|---|---|---|
| [1] | source | S001#L3-L3 | — |
| [2] | source | S002#L3-L3 | — |
| [3] | source | S001#L9-L9 | — |
| [4] | source | S002#L5-L5 | — |
| [5] | source | S001#L11-L11 | — |
| [6] | source | S002#L15-L15 | — |

## 8. clean 检查（engine-verified，当前候选/侧车复扫）

- clean.ok=true；hits=0；hitRules=[]；cleanDigest=`c4ba47778964f183442cc668dd6b48e7d00093204f1fc3e51c131d7e12c1c837`
- policy=references；externalLinks=forbid；adapter=builtin-md；candidateMatchesDeliverable=true
- candidate sha256=`5bff5f41c292c4ec8e2a5f88f4335fa4d977428427f70026126195f1b0a451e3`；deliverable sha256=`5bff5f41c292c4ec8e2a5f88f4335fa4d977428427f70026126195f1b0a451e3`；sidecar sha256=`5bff5f41c292c4ec8e2a5f88f4335fa4d977428427f70026126195f1b0a451e3`
- 范围：scanned=md；chars=1469；citations=8；references=6；dangling=[]
- failures=[]

## 9. 阶段与检查链（engine-verified 检查结果）

| 阶段 | 类型 | 状态 | 尝试 | 结果 | 通过/失败的检查 |
|---|---|---|---|---|---|
| intake | builtin-intake | done | 1 | passed | 0/0 |
| confirm-requirement | approval | done | 1 | passed | 0/0 |
| extract | work | done | 1 | passed | 5/5 |
| corpus | work | done | 1 | passed | 7/7 |
| plan | work | done | 1 | passed | 5/5 |
| confirm-plan | approval | done | 1 | passed | 0/0 |
| draft | work | done | 1 | passed | 11/11 |
| render | render | done | 1 | passed | 16/16 |
| verify | verify | done | 1 | passed | 6/6 |
| approval | approval | done | 1 | passed | 0/0 |
| publish | builtin-publish | done | 1 | passed | 2/2 |

WBS / 验证任务板：

| 任务 | kind | role | 标题 | 状态 | taskDef | 会话 |
|---|---|---|---|---|---|---|
| T-0001 | write | producer | 撰写正文草稿 | done | — | e2e-owner-0001 |
| VT-001 | verify | verifier | 关键结论与来源一致性审计 | done | critical-audit | e2e-verifier-0001 |
| VT-002 | verify | reviewer | 成稿质量 rubric 评审 | done | rubric-review | e2e-reviewer-0001 |

## 10. evidence verify 结果

- 浅校验（shallow）：PASS；issues=[]
- 深校验（deep replay，重跑 key claims 与 gate 复现）：PASS；deepSkipped=false；deepChecked={"claims":7,"gates":52,"validators":0,"skipped":[]}；issues=[]

## 11. 证据文件哈希（evidenceFiles，来自 manifest.json）

| 文件 | 字节 | sha256 | provenance |
|---|---|---|---|
| requirement-trace.json | 2591 | `196a1406f394b9bf511bfe1083ca80efb3a03692c0eeacb6d0b40bc91ce013d1` | model-attested |
| coverage.json | 5865 | `f9b2ee28ef568af2481bbce2c9a2f6b3a3d6560cb62ba0cc47f52f2a0be06b1f` | model-attested |
| claims.json | 4136 | `8afdcdc5661136b02958ae0c9d8a7788f98ef139ca919d7b350c99c1de03af82` | model-attested |
| sources.json | 3642 | `67a2afc09a544dd12d0c0956653f1a7aa76f0ba288ae75fe54cb64e0ecff134e` | engine-verified |
| conflicts.json | 326 | `f263fe338431596ae4d02f85dc6ac20a2186ad9affe791a4e0f32532ff232251` | model-attested |
| gaps.json | 365 | `0387d1fbc3c0845d84b2aa8e7c17228ce41744bb2856c11f2725a5ca793b1a2e` | model-attested |
| checks.json | 117747 | `2c5e48d5b11a52e5e7925f3af941e7b8f568a195433ab48b2ac676af0112c44a` | engine-verified |
| verification.json | 12085 | `30bad7c13c74671024786d6c98810de993ed88c9567042a29540125acb4d36b0` | model-attested |
| approvals.json | 4926 | `4b72dc6ee9ac778ea2ff9f95253bc44d2cab362e982dfb4067d26826a0baf834` | human-attested |
| board.json | 11470 | `aee3a1448250591c5433aa68a2f330b9a2e1533ef0fe8000561a980bde47acc2` | engine-verified |
| commands.json | 2410 | `7b13c8895dda8f7efae74f5b544a54fc0d70ee53fd524b2e8d8f6c90649c849e` | engine-verified |
| artifacts.json | 2960 | `3dc53696f32a0ffb14570d8749b60b3a725631584afb2d88a88b38e2b11c441e` | engine-verified |
| reproductions.json | 61863 | `975fdd17037409e835bce9674aa5c99d0faa68bbcbc1c80ddafd7df1484b207e` | engine-verified |
| report.md | 11603 | `aca251a90783f6e8a292dd8087f1f1b91b18b4b4d9ccdde8dc9db97bbbf68f47` | engine-verified |
| report.html | 14223 | `bc35f9e21f34a67721c0089fdf0eab2139ab3781effe7674899938221a546c6a` | engine-verified |

## 12. 如实声明与局限

- **审批**：三个确认门（requirement/plan/final）均由 E2E test-double 的固定回答通过（`actor.via=test-double`）；证据报告记录 `humanApproval=none`。它们不是真人签字，也不代表人工批准。
- **独立验证**：VT 由非 owner 的 E2E verifier/reviewer 会话认领并提交（`e2e-verifier-0001` / `e2e-reviewer-0001`），报告内容为 E2E helper 生成的固定 pass 报告（model-attested）；这是同进程内的角色/会话分离，不是独立模型评审，也不是进程隔离。
- **rubric 重算**：上方 rubric 的维度分 5/5 为 E2E 占位值，仅用于验证引擎重算与阈值链；G5 的模型评审与人工盲评尚未发生，本摘要不包含其分数。
- **外部补充**（仅 expand 用例 q-04/q-10）：引擎 Phase 0 当前不从 requirement 读取 `extraReferences`，因此外部补充以 claims 的 `{url, accessedAt, title}` 来源登记，并在 draft 的 `## 参考文献` 中写入 `[n] 标题（URL，访问日期：YYYY-MM-DD）` 条目；Phase 0 保留并重编号这些条目，在 `final-map.citations` 中映射为 `extra:true`（标题即整条参考文献文本），而非 `external:true` 类型。外部 URL 与日期为真实可核验资料，正文不直接出现 URL（externalLinks=forbid），通过 `[n]` 指向文末条目。
- **验证语义边界**：claims 文本/标签、验证结论、rubric 维度分、acceptance 行映射为 model-attested；锚点/引文匹配、覆盖率、追踪定位、final-map 结构、引用映射、clean 扫描、哈希绑定由引擎重算（engine-verified）。引擎不证明语义正确性。
- **来源夹具**：来源为本次评测在临时工作区构造的中文合成材料（q-09 为真实可解析的 .pptx），不是真实出版物；引用其内容时按“来源材料”对待。外部补充为真实公开 URL（arXiv、Anthropic 工程博客、NIST、EUR-Lex），日期为固定 `accessedAt=2026-12-30`。
