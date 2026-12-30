# 证明摘要（proof-summary）— q-04-expand-brief-expand-md

> 本摘要由 `harness/quality/generate-artifacts.mjs` 从本次真实运行冻结的机器数据整理：`evidence/<runId>/*.json`、`_dsh/runs/<runId>/50_final/final-map.json`、`render.json`、`traceability.json`、`.workflow/requirement.json`、`20_corpus/claims.jsonl`、`ledger/coverage.json`。不含手写结论，也不含 G5 质量评分（模型评审与人工盲评另填）。

## 0. 运行身份

| 项 | 值 |
|---|---|
| caseId | `q-04-expand-brief-expand-md` |
| title | 检索增强生成（RAG）技术拓展简报 |
| runId | `expand-brief-20261230-27c8` |
| preset / workflow | expand-brief@0.2.0 / general-refine@0.2.0 |
| mode / format | expand / md（deliverable.md） |
| citationPolicy / externalLinks | references / forbid |
| depth / granularity | standard / standard |
| minChars / minBytes | 1500 去空白字符 / 1024 字节 |
| commit | `c4f9b83b22f130b440896cebe52b359a4382a48c` |
| generatedAt（证据构建时间） | 2026-12-30T07:25:36.562Z |
| humanApproval（证据记录） | `none`（见下方审批说明） |

### 审批记录（真实记录，如实披露 test-double）

| 审批 | 阶段 | gate | 决定 | decidedBy | via | 主体哈希 |
|---|---|---|---|---|---|---|
| APR-0001 | confirm-requirement | requirement | approve | human | test-double | `4b69f925f251adeb…` |
| APR-0002 | confirm-plan | plan | approve | human | test-double | `fa56968f52ac76bc…` |
| APR-0003 | approval | final | approve | human | test-double | `6bd7972701dfaf43…` |

> All gate approvals were supplied by the E2E test-double (approveAnswer -> actor.via="test-double"). They are NOT real human signoffs; the evidence report records humanApproval=none.

## 1. 交付物与归档绑定

- 发布路径：`deliverables/expand-brief-20261230-27c8/deliverable.md`（7143 字节，md），sha256 = `2fa297dc16109b420e61b299c9c4bd09e7bdb9e7b24f29ce16d9cc3a87c10446`
- 归档副本：`harness/quality/artifacts/v0.2.0/q-04-expand-brief-expand-md/artifact.md`，sha256 = `2fa297dc16109b420e61b299c9c4bd09e7bdb9e7b24f29ce16d9cc3a87c10446`
- 候选与交付物字节一致（engine-verified）：candidateMatchesDeliverable = true
- 渲染：adapter=builtin-md；tool=builtin-md；writer=engine；draftSha256=`b09a50b30539b625e7b4441eabc5170a6601830bdde594ce918b4ec36cd65c5e`
- candidate sha256 = `2fa297dc16109b420e61b299c9c4bd09e7bdb9e7b24f29ce16d9cc3a87c10446`；render.json finalMap.sha256 = `2444370e822aeaba895e586c2a4a3c5ab34f2515fb2a24dabd22765cf79269f6`

## 2. 来源清单与哈希（engine-verified）

- manifest sha256：声明 `a7ad2fbff43cb30b0a3507bd9a2028d998c3161ddc1e337a6d5ea3ee22acb853` / 实际 `a7ad2fbff43cb30b0a3507bd9a2028d998c3161ddc1e337a6d5ea3ee22acb853`；extraction index sha256：`c5d76d3320186bc20b5ab9fc2570ec15a45e14c64b621833fadf55dea8210795`
- authority：order=[S001, S002]，rule=earlier-wins

| 来源 | 路径 | 字节 | sha256 | extractor | status | blocks | images |
|---|---|---|---|---|---|---|---|
| S001 | `sources/01-rag-foundations.md` | 1656 | `d0a55063da96b5489705d425ea3639de966ef0b56fae9c058a816d2138e3baf4` | builtin-text | ok | 7 | 0 |
| S002 | `sources/02-rag-practice.md` | 1516 | `58eebfe8893f855c9a67c6ed81976f3485132556933d41abe5ce490a67305ef0` | builtin-text | ok | 7 | 0 |

## 3. 覆盖账本与缺口

- 统计：total=6，used=6，cited=0，pending=0，uncertain=0，failed=0，excluded=0，covered=6
- 缺口：open=0，accepted=0，resolved=0
- 缺口明细：无（0 条）。

| 单元 | 类型 | 标签 | 来源/锚点 | 状态 | 引用/排除理由 |
|---|---|---|---|---|---|
| SRC-001 | file | 01-rag-foundations.md | S001 | used | refs: C001 |
| SRC-002 | file | 02-rag-practice.md | S002 | used | refs: C001 |
| SEC-001 | section | 检索增强生成的基本思想 | S001#L1-L1 | used | refs: C001 |
| SEC-002 | section | 核心概念与典型流程 | S001#L7-L7 | used | refs: C001 |
| SEC-003 | section | 应用场景与实践案例 | S002#L1-L1 | used | refs: C001 |
| SEC-004 | section | 局限、风险与前沿争议 | S002#L9-L9 | used | refs: C001 |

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
| C002 | confirmed@VT-001 | S001#L5-L5, S002#L5-L5 |
| C003 | confirmed@VT-001 | S001#L9-L9 |
| C004 | confirmed@VT-001 | S001#L13-L13 |
| C005 | confirmed@VT-001 | S001#L11-L11 |
| C006 | confirmed@VT-001 | undefined#undefined |
| C007 | confirmed@VT-001 | undefined#undefined |
| C008 | confirmed@VT-001 | undefined#undefined |
| C009 | confirmed@VT-001 | S002#L5-L5 |
| C010 | confirmed@VT-001 | S002#L7-L7 |
| C012 | confirmed@VT-001 | S002#L11-L11 |
| C013 | confirmed@VT-001 | undefined#undefined |
| C014 | confirmed@VT-001 | undefined#undefined |
| C015 | confirmed@VT-001 | S001#L5-L5, S002#L13-L13 |
| C016 | confirmed@VT-001 | undefined#undefined |

验收核验（验证者报告，model-attested）：

| 验收 | 结论 | 证据说明 |
|---|---|---|
| A1 | met@VT-001 | 最终追踪矩阵 A1 为 met；候选成稿对应章节可定位 |
| A2 | met@VT-001 | 最终追踪矩阵 A2 为 met；候选成稿对应章节可定位 |
| A3 | met@VT-001 | 最终追踪矩阵 A3 为 met；候选成稿对应章节可定位 |
| A4 | met@VT-001 | 最终追踪矩阵 A4 为 met；候选成稿对应章节可定位 |

### 引擎 rubric 重算（E2E 验证占位，非 G5 质量评分）

- rubric：rubric-expand-v1@1.0.0；阈值来源=engine-rubric-snapshot；阈值={"minDimension":3,"weightedAverage":3.8,"blockingFindings":0,"requireAllDimensions":true}
- 验证会话自报维度分（model-attested，E2E test-double 占位）：{"structure":5,"completeness":5,"accuracy":5,"language":5,"accessibility":5,"clarity":5,"lookup":5}
- 引擎重算（engine-verified）：weightedAverage=5，minScore=5，openBlocking=0，verdict=pass，enginePass=true，recomputed=true
- 报告自报 weightedAverage=5（未采信为引擎值）；issues=[]
- provenance：engine-verified (weightedAverage/thresholds recomputed from engine rubric snapshot); dimension scores are model-attested

> 重要：以上 5/5 维度分是 `runIndependentVerification`（E2E helper）填写的固定占位值，仅用于让 engine 的 rubric 重算链运转；它们**不是**本评测（G5）的模型评审分或人工分。G5 的 7 维分数由独立评审会话与真人盲评另行填写。

> Independent verification was executed by E2E helper verifier/reviewer sessions (non-owner, test-double actors) with model-attested pass reports. The rubric 5/5 dimension scores are E2E placeholders and are NOT the G5 judge/human scores.

## 6. 验收结论（acceptanceMet）

- 由 requirement-trace.json / manifest 记录：met=10，partial=0，unmet=0；**acceptanceMet=true**

| 验收行 | 要求 | 状态 | 最终位置 | 证据 |
|---|---|---|---|---|
| A1 | 主题概览与核心概念基于来源，准确清晰 | met | ## 主题概览 | claim:C001 |
| A2 | 拓展知识、应用与案例标注「外部补充」并附 URL 与 accessedAt | met | ## 拓展知识 | claim:C006 |
| A3 | 前沿与争议区分来源事实与模型推断/示例 | met | ## 前沿与争议 | claim:C012 |
| A4 | 延伸阅读列出可核验的外部资料链接 | met | ## 延伸阅读 | claim:C016 |

结构行（S#）：

| 结构行 | 章节 | 状态 | 最终位置 | 证据 |
|---|---|---|---|---|
| S1 | 主题概览 | met | ## 主题概览 | claim:C001 |
| S2 | 核心概念 | met | ## 核心概念 | claim:C003 |
| S3 | 拓展知识 | met | ## 拓展知识 | claim:C006 |
| S4 | 应用与案例 | met | ## 应用与案例 | claim:C009 |
| S5 | 前沿与争议 | met | ## 前沿与争议 | claim:C012 |
| S6 | 延伸阅读 | met | ## 延伸阅读 | claim:C016 |

## 7. 主张、final-map 与引用摘要

- claims：total=16，key=15；byLabel={"原文事实":7,"跨源归纳":2,"外部补充":6,"模型推断":1}；keyClaimIds=[C001, C002, C003, C004, C005, C006, C007, C008, C009, C010, C012, C013, C014, C015, C016]；singleSource=[C001, C003, C004, C005, C009, C010, C012]

| 主张 | 标签 | key | 文本（截断） | 来源/外部补充 |
|---|---|---|---|---|
| C001 | 原文事实 | true | 检索增强生成（RAG）先从外部知识库检索相关片段，再与问题一并输入生成模型。 | S001#L3-L3 |
| C002 | 跨源归纳 | true | RAG 通过外部索引更新知识，适合频繁变化且需要出处的场景；知识库更新频率与文档质量直接影响使用效果。 | S001#L5-L5；S002#L5-L5 |
| C003 | 原文事实 | true | RAG 系统通常包含知识库、检索器、重排器、生成器与评估器五个部分。 | S001#L9-L9 |
| C004 | 原文事实 | true | 切块粒度、嵌入模型与索引更新策略是影响召回质量的关键参数。 | S001#L13-L13 |
| C005 | 原文事实 | true | 一个典型的处理流程是：解析文档、清洗与切块、建立向量与关键词索引、理解并改写查询、召回候选片段、重排与筛选、组装上下文、生成回答、输出引用并… | S001#L11-L11 |
| C006 | 外部补充 | true | RAG 由 Lewis 等人于 2020 年系统提出，将参数化记忆与非参数化检索结合，用于知识密集型自然语言处理任务。 | 外部补充 url=https://arxiv.org/abs/2005.11401 accessedAt=2026-12-30 title=Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks |
| C007 | 外部补充 | true | Self-RAG 让模型通过反思标记自主决定是否检索，并评估检索内容的相关性与支撑性。 | 外部补充 url=https://arxiv.org/abs/2310.11511 accessedAt=2026-12-30 title=Self-RAG: Learning to Retrieve, Generate, and Critique through Self-Reflection |
| C008 | 外部补充 | true | 上下文检索为每个文本块补充简要上下文后再建立索引，以减少切块造成的语义丢失。 | 外部补充 url=https://www.anthropic.com/news/contextual-retrieval accessedAt=2026-12-30 title=Introducing Contextual Retrieval |
| C009 | 原文事实 | true | 某客服团队把产品手册与历史工单整理为知识库后，高频问题的首轮解决率有所提升，长尾问题仍依赖人工。 | S002#L5-L5 |
| C010 | 原文事实 | true | 某研发团队把接口文档、设计文档与故障复盘接入检索系统，帮助新成员定位历史上如何处理某个报错。 | S002#L7-L7 |
| C011 | 模型推断 | false | 对多数企业而言，先从高频、答案稳定且可检索的场景试点，比一次性重构全部知识库更稳妥（整理者推断）。 | — |
| C012 | 原文事实 | true | RAG 的失败模式主要有四类：没有检索到正确片段、片段相关但上下文不足、模型忽略检索内容、以及引用缺失或不可核验。 | S002#L11-L11 |
| C013 | 外部补充 | true | 长上下文模型并不必然取代检索；相关研究表明，模型对上下文中部信息的利用会下降，检索与重排仍有价值。 | 外部补充 url=https://arxiv.org/abs/2307.03172 accessedAt=2026-12-30 title=Lost in the Middle: How Language Models Use Long Contexts |
| C014 | 外部补充 | true | GraphRAG 通过实体图谱支持全局性与多跳问题，是对朴素向量检索的补充。 | 外部补充 url=https://arxiv.org/abs/2404.16130 accessedAt=2026-12-30 title=From Local to Global: A Graph RAG Approach to Query-Focused Summarization |
| C015 | 跨源归纳 | true | 关于 RAG 的定位存在两种看法：一种视其为短期工程补丁，另一种视其为长期基础设施；两种看法都承认检索质量与知识治理是基础工作。 | S001#L5-L5；S002#L13-L13 |
| C016 | 外部补充 | true | NIST AI 风险管理框架以治理、映射、度量与管理四项职能组织 AI 风险管理，可作为 RAG 上线前风险梳理的参考。 | 外部补充 url=https://www.nist.gov/itl/ai-risk-management-framework accessedAt=2026-12-30 title=NIST AI Risk Management Framework |

- final-map：writer=engine；adapter=builtin-md；claims=16 条；acceptance=4 条；citations=15 条；candidate=deliverable.md@2fa297dc1610…

| 关键结论位置 | section | 段落 | excerpt（截断） |
|---|---|---|---|
| C001 | ## 主题概览 | 5 | 检索增强生成(RAG)先从外部知识库检索相关片段,再与问题一并输入生成模型。[1] |
| C002 | ## 主题概览 | 6 | RAG 通过外部索引更新知识,适合频繁变化且需要出处的场景;知识库更新频率与文档质量直接影响使用效果。[2][3] |
| C003 | ## 核心概念 | 10 | RAG 系统通常包含知识库、检索器、重排器、生成器与评估器五个部分。[4] |
| C004 | ## 核心概念 | 11 | 切块粒度、嵌入模型与索引更新策略是影响召回质量的关键参数。[5] |
| C005 | ## 核心概念 | 12 | 一个典型的处理流程是:解析文档、清洗与切块、建立向量与关键词索引、理解并改写查询、召回候选片段、重排与筛选、组装上下文、生成回答、输出引用并… |
| C006 | ## 拓展知识 | 17 | RAG 由 Lewis 等人于 2020 年系统提出,将参数化记忆与非参数化检索结合,用于知识密集型自然语言处理任务。(外部补充,见[10]… |
| C007 | ## 拓展知识 | 18 | Self-RAG 让模型通过反思标记自主决定是否检索,并评估检索内容的相关性与支撑性。(外部补充,见[11]) |
| C009 | ## 应用与案例 | 21 | 某客服团队把产品手册与历史工单整理为知识库后,高频问题的首轮解决率有所提升,长尾问题仍依赖人工。[3] |
| C010 | ## 应用与案例 | 22 | 某研发团队把接口文档、设计文档与故障复盘接入检索系统,帮助新成员定位历史上如何处理某个报错。[7] |
| C008 | ## 应用与案例 | 24 | 上下文检索为每个文本块补充简要上下文后再建立索引,以减少切块造成的语义丢失。(外部补充,见[12]) |
| C011 | ## 应用与案例 | 25 | 对多数企业而言,先从高频、答案稳定且可检索的场景试点,比一次性重构全部知识库更稳妥(整理者推断)。 |
| C012 | ## 前沿与争议 | 29 | RAG 的失败模式主要有四类:没有检索到正确片段、片段相关但上下文不足、模型忽略检索内容、以及引用缺失或不可核验。[8] |
| C013 | ## 前沿与争议 | 30 | 长上下文模型并不必然取代检索;相关研究表明,模型对上下文中部信息的利用会下降,检索与重排仍有价值。(外部补充,见[13]) |
| C014 | ## 前沿与争议 | 31 | GraphRAG 通过实体图谱支持全局性与多跳问题,是对朴素向量检索的补充。(外部补充,见[14]) |
| C015 | ## 前沿与争议 | 32 | 关于 RAG 的定位存在两种看法:一种视其为短期工程补丁,另一种视其为长期基础设施;两种看法都承认检索质量与知识治理是基础工作。[2][9] |
| C016 | ## 延伸阅读 | 37 | NIST AI 风险管理框架以治理、映射、度量与管理四项职能组织 AI 风险管理,可作为 RAG 上线前风险梳理的参考。(外部补充,见[15… |

| 引用编号 | 类型 | 来源/锚点或标题 | URL / accessedAt |
|---|---|---|---|
| [1] | source | S001#L3-L3 | — |
| [2] | source | S001#L5-L5 | — |
| [3] | source | S002#L5-L5 | — |
| [4] | source | S001#L9-L9 | — |
| [5] | source | S001#L13-L13 | — |
| [6] | source | S001#L11-L11 | — |
| [7] | source | S002#L7-L7 | — |
| [8] | source | S002#L11-L11 | — |
| [9] | source | S002#L13-L13 | — |
| [10] | extra(manual) | Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks（https://arxiv.o… | — |
| [11] | extra(manual) | Self-RAG: Learning to Retrieve, Generate, and Critique through Self-Reflection（h… | — |
| [12] | extra(manual) | Introducing Contextual Retrieval（https://www.anthropic.com/news/contextual-retri… | — |
| [13] | extra(manual) | Lost in the Middle: How Language Models Use Long Contexts（https://arxiv.org/abs/… | — |
| [14] | extra(manual) | From Local to Global: A Graph RAG Approach to Query-Focused Summarization（https:… | — |
| [15] | extra(manual) | NIST AI Risk Management Framework（https://www.nist.gov/itl/ai-risk-management-fr… | — |

## 8. clean 检查（engine-verified，当前候选/侧车复扫）

- clean.ok=true；hits=0；hitRules=[]；cleanDigest=`9ff1aa4a69a3b8db6bcbed1a30dcb1ade7e596591599b2a85052c6739a1cb8f7`
- policy=references；externalLinks=forbid；adapter=builtin-md；candidateMatchesDeliverable=true
- candidate sha256=`2fa297dc16109b420e61b299c9c4bd09e7bdb9e7b24f29ce16d9cc3a87c10446`；deliverable sha256=`2fa297dc16109b420e61b299c9c4bd09e7bdb9e7b24f29ce16d9cc3a87c10446`；sidecar sha256=`2fa297dc16109b420e61b299c9c4bd09e7bdb9e7b24f29ce16d9cc3a87c10446`
- 范围：scanned=md；chars=3296；citations=23；references=15；dangling=[]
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
- 深校验（deep replay，重跑 key claims 与 gate 复现）：PASS；deepSkipped=false；deepChecked={"claims":15,"gates":52,"validators":0,"skipped":[]}；issues=[]

## 11. 证据文件哈希（evidenceFiles，来自 manifest.json）

| 文件 | 字节 | sha256 | provenance |
|---|---|---|---|
| requirement-trace.json | 4638 | `368f16bb4530b96e936c8b5e0947bfa24e17cce784764064dd4822a99a4b85f2` | model-attested |
| coverage.json | 5129 | `b2b8a679628338dd7431155c0ff2b610dc1b627223ef84e10cd326f6699676af` | model-attested |
| claims.json | 8671 | `1159f4049286356952f618246d07f65ea38d2640052b65d3bfe05a03c1e3d0b6` | model-attested |
| sources.json | 3637 | `03972bb411b956f65c5c0da9082e2babe0a417d5bffb564ffe772d35806a8388` | engine-verified |
| conflicts.json | 323 | `86c176ad4efbb160ce71ad8d4535ddfc074b90e717b4f06ee6f80c43f978ceca` | model-attested |
| gaps.json | 362 | `aa0ad43d3551d2a47abea69f1d937fb45dbbf7e633652a1d9091fcc529e6212d` | model-attested |
| checks.json | 118464 | `9a4f08b7ae0478cdef35bdb876c3e50e6cf96a6e2e01634d72e0705069c5d2e8` | engine-verified |
| verification.json | 15492 | `505117d1d08e1b2a3e8a461f584e43c6d4f9d6cbde5071be156b71947911f73c` | model-attested |
| approvals.json | 4923 | `d354cf169a48f98beb1d8c6e8334daa1130f8143534753ec3731a4beb2acf8ca` | human-attested |
| board.json | 11467 | `3cd1a303692b7accb831d62285c2586899587c47193a9c2170f6c0d595ce4ef4` | engine-verified |
| commands.json | 2407 | `748a641aa40f2479597b26e1061456d93dddf041de40a4a46de4f3cf5eba2280` | engine-verified |
| artifacts.json | 2956 | `ec27d7cf37183cbdd9439e6a4543aa8d6cc9247f597aa17638be509b1282fc07` | engine-verified |
| reproductions.json | 70485 | `0e7f1be4e0fa2cf734ab3d615cc608858a21e29ed827822eb81e5c321dbc7028` | engine-verified |
| report.md | 12079 | `fa222fa04a4c4e0a1548f343e9e1b2773c0a9690ae92764d14cf951a3df06370` | engine-verified |
| report.html | 14943 | `615b55bace094e1c5b541378de50858fd109f86002233494599854b4126cebf2` | engine-verified |

## 12. 如实声明与局限

- **审批**：三个确认门（requirement/plan/final）均由 E2E test-double 的固定回答通过（`actor.via=test-double`）；证据报告记录 `humanApproval=none`。它们不是真人签字，也不代表人工批准。
- **独立验证**：VT 由非 owner 的 E2E verifier/reviewer 会话认领并提交（`e2e-verifier-0001` / `e2e-reviewer-0001`），报告内容为 E2E helper 生成的固定 pass 报告（model-attested）；这是同进程内的角色/会话分离，不是独立模型评审，也不是进程隔离。
- **rubric 重算**：上方 rubric 的维度分 5/5 为 E2E 占位值，仅用于验证引擎重算与阈值链；G5 的模型评审与人工盲评尚未发生，本摘要不包含其分数。
- **外部补充**（仅 expand 用例 q-04/q-10）：引擎 Phase 0 当前不从 requirement 读取 `extraReferences`，因此外部补充以 claims 的 `{url, accessedAt, title}` 来源登记，并在 draft 的 `## 参考文献` 中写入 `[n] 标题（URL，访问日期：YYYY-MM-DD）` 条目；Phase 0 保留并重编号这些条目，在 `final-map.citations` 中映射为 `extra:true`（标题即整条参考文献文本），而非 `external:true` 类型。外部 URL 与日期为真实可核验资料，正文不直接出现 URL（externalLinks=forbid），通过 `[n]` 指向文末条目。
- **验证语义边界**：claims 文本/标签、验证结论、rubric 维度分、acceptance 行映射为 model-attested；锚点/引文匹配、覆盖率、追踪定位、final-map 结构、引用映射、clean 扫描、哈希绑定由引擎重算（engine-verified）。引擎不证明语义正确性。
- **来源夹具**：来源为本次评测在临时工作区构造的中文合成材料（q-09 为真实可解析的 .pptx），不是真实出版物；引用其内容时按“来源材料”对待。外部补充为真实公开 URL（arXiv、Anthropic 工程博客、NIST、EUR-Lex），日期为固定 `accessedAt=2026-12-30`。
