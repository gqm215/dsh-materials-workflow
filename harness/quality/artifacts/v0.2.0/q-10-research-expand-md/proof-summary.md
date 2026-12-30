# 证明摘要（proof-summary）— q-10-research-expand-md

> 本摘要由 `harness/quality/generate-artifacts.mjs` 从本次真实运行冻结的机器数据整理：`evidence/<runId>/*.json`、`_dsh/runs/<runId>/50_final/final-map.json`、`render.json`、`traceability.json`、`.workflow/requirement.json`、`20_corpus/claims.jsonl`、`ledger/coverage.json`。不含手写结论，也不含 G5 质量评分（模型评审与人工盲评另填）。

## 0. 运行身份

| 项 | 值 |
|---|---|
| caseId | `q-10-research-expand-md` |
| title | 企业级检索增强生成（RAG）落地调研报告（拓展版） |
| runId | `research-report-20261230-d19e` |
| preset / workflow | research-report@0.2.0 / general-refine@0.2.0 |
| mode / format | expand / md（deliverable.md） |
| citationPolicy / externalLinks | references / forbid |
| depth / granularity | deep / detailed |
| minChars / minBytes | 4000 去空白字符 / 4096 字节 |
| commit | `c4f9b83b22f130b440896cebe52b359a4382a48c` |
| generatedAt（证据构建时间） | 2026-12-30T07:26:47.187Z |
| humanApproval（证据记录） | `none`（见下方审批说明） |

### 审批记录（真实记录，如实披露 test-double）

| 审批 | 阶段 | gate | 决定 | decidedBy | via | 主体哈希 |
|---|---|---|---|---|---|---|
| APR-0001 | confirm-requirement | requirement | approve | human | test-double | `5328617c66fef8d6…` |
| APR-0002 | confirm-plan | plan | approve | human | test-double | `72040377adae3b8b…` |
| APR-0003 | approval | final | approve | human | test-double | `1e06fd3686d37ef1…` |

> All gate approvals were supplied by the E2E test-double (approveAnswer -> actor.via="test-double"). They are NOT real human signoffs; the evidence report records humanApproval=none.

## 1. 交付物与归档绑定

- 发布路径：`deliverables/research-report-20261230-d19e/deliverable.md`（15971 字节，md），sha256 = `629710afa9757e72738d3276df06e84891f8ff943520a5a701a2a45c49794e37`
- 归档副本：`harness/quality/artifacts/v0.2.0/q-10-research-expand-md/artifact.md`，sha256 = `629710afa9757e72738d3276df06e84891f8ff943520a5a701a2a45c49794e37`
- 候选与交付物字节一致（engine-verified）：candidateMatchesDeliverable = true
- 渲染：adapter=builtin-md；tool=builtin-md；writer=engine；draftSha256=`a887f8614324771b24d608426682dc8847a3fad46552959668e5a6676e4af4e7`
- candidate sha256 = `629710afa9757e72738d3276df06e84891f8ff943520a5a701a2a45c49794e37`；render.json finalMap.sha256 = `1331740d7eafc4840d85a515abe8964c8bd7db0adbc2d722f10f65ac4078316f`

## 2. 来源清单与哈希（engine-verified）

- manifest sha256：声明 `af7b109fdc723773356abc5a23b7b4cb8d056f2ae60867049c03efece207d026` / 实际 `af7b109fdc723773356abc5a23b7b4cb8d056f2ae60867049c03efece207d026`；extraction index sha256：`923f31f7ea2ddbe459409e8ccc93b3220f5e29b6ea6ce138296aef00a5cd1527`
- authority：order=[S001, S002, S003]，rule=earlier-wins

| 来源 | 路径 | 字节 | sha256 | extractor | status | blocks | images |
|---|---|---|---|---|---|---|---|
| S001 | `sources/01-industry-report.md` | 1725 | `17ebfd8d02b081e1e867bcec86a285c1340c69d882c8e914e3039df62a96d324` | builtin-text | ok | 9 | 0 |
| S002 | `sources/02-vendor-whitepaper.md` | 1581 | `f40c9102da15bd2271031b9182a48b691ec1d826a76849ad91fe2f3de99806df` | builtin-text | ok | 8 | 0 |
| S003 | `sources/03-practitioner-interviews.md` | 1602 | `b944c89f1cb40b56b1b0770bb29ce2c2fb80e9d2f21ea26bbcfc5c0e8e99f437` | builtin-text | ok | 7 | 0 |

## 3. 覆盖账本与缺口

- 统计：total=9，used=9，cited=0，pending=0，uncertain=0，failed=0，excluded=0，covered=9
- 缺口：open=0，accepted=0，resolved=0
- 缺口明细：无（0 条）。

| 单元 | 类型 | 标签 | 来源/锚点 | 状态 | 引用/排除理由 |
|---|---|---|---|---|---|
| SRC-001 | file | 01-industry-report.md | S001 | used | refs: C001 |
| SRC-002 | file | 02-vendor-whitepaper.md | S002 | used | refs: C001 |
| SRC-003 | file | 03-practitioner-interviews.md | S003 | used | refs: C001 |
| SEC-001 | section | 企业检索增强生成采用现状 | S001#L1-L1 | used | refs: C001 |
| SEC-002 | section | 成本结构与组织投入 | S001#L11-L11 | used | refs: C001 |
| SEC-003 | section | 检索增强生成的技术架构 | S002#L1-L1 | used | refs: C001 |
| SEC-004 | section | 效果评估与运维 | S002#L9-L9 | used | refs: C001 |
| SEC-005 | section | 一线访谈：收益、障碍与风险 | S003#L1-L1 | used | refs: C001 |
| SEC-006 | section | 给实施团队的建议 | S003#L11-L11 | used | refs: C001 |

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
| C001 | confirmed@VT-001 | S001#L5-L5 |
| C002 | confirmed@VT-001 | S001#L5-L5, S001#L7-L7, S002#L11-L11 |
| C003 | confirmed@VT-001 | S003#L3-L3 |
| C004 | confirmed@VT-001 | S001#L3-L3 |
| C005 | confirmed@VT-001 | S001#L3-L3 |
| C006 | confirmed@VT-001 | S001#L9-L9 |
| C007 | confirmed@VT-001 | S003#L3-L3 |
| C008 | confirmed@VT-001 | S001#L13-L13 |
| C009 | confirmed@VT-001 | S002#L5-L5 |
| C010 | confirmed@VT-001 | S002#L7-L7, S003#L5-L5 |
| C011 | confirmed@VT-001 | undefined#undefined |
| C012 | confirmed@VT-001 | undefined#undefined |
| C013 | confirmed@VT-001 | undefined#undefined |
| C014 | confirmed@VT-001 | S002#L11-L11 |
| C015 | confirmed@VT-001 | S003#L7-L7 |
| C016 | confirmed@VT-001 | S002#L11-L11 |
| C017 | confirmed@VT-001 | S001#L15-L15 |
| C018 | confirmed@VT-001 | undefined#undefined |
| C019 | confirmed@VT-001 | undefined#undefined |
| C020 | confirmed@VT-001 | S003#L9-L9 |
| C021 | confirmed@VT-001 | S003#L13-L13, S002#L13-L13 |

验收核验（验证者报告，model-attested）：

| 验收 | 结论 | 证据说明 |
|---|---|---|
| A1 | met@VT-001 | 最终追踪矩阵 A1 为 met；候选成稿对应章节可定位 |
| A2 | met@VT-001 | 最终追踪矩阵 A2 为 met；候选成稿对应章节可定位 |
| A3 | met@VT-001 | 最终追踪矩阵 A3 为 met；候选成稿对应章节可定位 |
| A4 | met@VT-001 | 最终追踪矩阵 A4 为 met；候选成稿对应章节可定位 |
| A5 | met@VT-001 | 最终追踪矩阵 A5 为 met；候选成稿对应章节可定位 |

### 引擎 rubric 重算（E2E 验证占位，非 G5 质量评分）

- rubric：rubric-research-v1@1.0.0；阈值来源=engine-rubric-snapshot；阈值={"minDimension":3,"weightedAverage":3.8,"blockingFindings":0,"requireAllDimensions":true}
- 验证会话自报维度分（model-attested，E2E test-double 占位）：{"structure":5,"completeness":5,"accuracy":5,"language":5,"accessibility":5,"clarity":5,"lookup":5}
- 引擎重算（engine-verified）：weightedAverage=5，minScore=5，openBlocking=0，verdict=pass，enginePass=true，recomputed=true
- 报告自报 weightedAverage=5（未采信为引擎值）；issues=[]
- provenance：engine-verified (weightedAverage/thresholds recomputed from engine rubric snapshot); dimension scores are model-attested

> 重要：以上 5/5 维度分是 `runIndependentVerification`（E2E helper）填写的固定占位值，仅用于让 engine 的 rubric 重算链运转；它们**不是**本评测（G5）的模型评审分或人工分。G5 的 7 维分数由独立评审会话与真人盲评另行填写。

> Independent verification was executed by E2E helper verifier/reviewer sessions (non-owner, test-double actors) with model-attested pass reports. The rubric 5/5 dimension scores are E2E placeholders and are NOT the G5 judge/human scores.

## 6. 验收结论（acceptanceMet）

- 由 requirement-trace.json / manifest 记录：met=12，partial=0，unmet=0；**acceptanceMet=true**

| 验收行 | 要求 | 状态 | 最终位置 | 证据 |
|---|---|---|---|---|
| A1 | 执行摘要给出核心发现、结论与关键建议 | met | ## 执行摘要 | claim:C001 |
| A2 | 调研方法、范围与来源边界清晰，发现可追溯至来源锚点 | met | ## 调研方法 | claim:C006 |
| A3 | 关键结论均有来源依据，跨源归纳至少 2 个独立来源 | met | ## 发现与分析 | claim:C010 |
| A4 | 风险、不确定性与来源缺口明确披露 | met | ## 风险与不确定性 | claim:C016 |
| A5 | 结论与建议回应验收标准，引用编号与参考文献一致 | met | ## 结论与建议 | claim:C021 |

结构行（S#）：

| 结构行 | 章节 | 状态 | 最终位置 | 证据 |
|---|---|---|---|---|
| S1 | 执行摘要 | met | ## 执行摘要 | claim:C001 |
| S2 | 背景与范围 | met | ## 背景与范围 | claim:C004 |
| S3 | 调研方法 | met | ## 调研方法 | claim:C006 |
| S4 | 发现与分析 | met | ## 发现与分析 | claim:C010 |
| S5 | 风险与不确定性 | met | ## 风险与不确定性 | claim:C016 |
| S6 | 结论与建议 | met | ## 结论与建议 | claim:C021 |
| S7 | 参考文献 | met | ## 参考文献 | claim:C021 |

## 7. 主张、final-map 与引用摘要

- claims：total=22，key=21；byLabel={"原文事实":13,"跨源归纳":3,"外部补充":5,"模型推断":1}；keyClaimIds=[C001, C002, C003, C004, C005, C006, C007, C008, C009, C010, C011, C012, C013, C014, C015, C016, C017, C018, C019, C020, C021]；singleSource=[C001, C003, C004, C005, C006, C007, C008, C009, C014, C015, C016, C017, C020]

| 主张 | 标签 | key | 文本（截断） | 来源/外部补充 |
|---|---|---|---|---|
| C001 | 原文事实 | true | 在已开展大模型应用的企业中，约 61% 将检索增强生成（RAG）列为优先试点方向。 | S001#L5-L5 |
| C002 | 跨源归纳 | true | 企业采用 RAG 的首要动因是知识更新频繁与需要给出处，而项目能否从试点扩展，主要受数据治理、权限与评估体系制约。 | S001#L5-L5；S001#L7-L7；S002#L11-L11 |
| C003 | 原文事实 | true | 多数受访者认为，RAG 能降低“凭空编造”的概率，但不能消除错误。 | S003#L3-L3 |
| C004 | 原文事实 | true | 本报告基于 2025 年至 2026 年间对 42 家企业的访谈与问卷整理，样本覆盖金融、制造、互联网与专业服务四个行业。 | S001#L3-L3 |
| C005 | 原文事实 | true | 报告中的比例数据仅代表本次样本，不代表全行业总体。 | S001#L3-L3 |
| C006 | 原文事实 | true | 收益最明确的场景是高频、答案相对稳定的内部知识与客服问答；开放式写作、跨部门复杂决策等场景的收益不稳定，往往需要人工复核。 | S001#L9-L9 |
| C007 | 原文事实 | true | 本报告访谈了 12 位负责 RAG 项目的技术负责人与知识运营人员。 | S003#L3-L3 |
| C008 | 原文事实 | true | 样本企业的首年成本大致由四部分构成：检索与向量基础设施约占 25%，模型推理与调用约占 30%，数据清洗、切块与标注约占 30%，运维、监控… | S001#L13-L13 |
| C009 | 原文事实 | true | 切块策略直接影响召回质量，固定长度切块容易切断语义，按标题或段落切块可保留结构信息。 | S002#L5-L5 |
| C010 | 跨源归纳 | true | 检索召回、重排与生成共同决定答案质量：混合检索与重排提升片段相关性，权限过滤与来源回溯决定系统能否真正上线。 | S002#L7-L7；S003#L5-L5 |
| C011 | 外部补充 | true | RAG 由 Lewis 等人于 2020 年系统提出，将参数化记忆与非参数化检索结合，用于知识密集型自然语言处理任务。 | 外部补充 url=https://arxiv.org/abs/2005.11401 accessedAt=2026-12-30 title=Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks |
| C012 | 外部补充 | true | Self-RAG 让模型通过反思标记自主决定是否检索，并评估检索内容的相关性与支撑性。 | 外部补充 url=https://arxiv.org/abs/2310.11511 accessedAt=2026-12-30 title=Self-RAG: Learning to Retrieve, Generate, and Critique through Self-Reflection |
| C013 | 外部补充 | true | 上下文检索为每个文本块补充简要上下文后再建立索引，并结合 BM25 与重排来降低检索失败率。 | 外部补充 url=https://www.anthropic.com/news/contextual-retrieval accessedAt=2026-12-30 title=Introducing Contextual Retrieval |
| C014 | 原文事实 | true | 离线评估常用召回率、上下文相关性、答案忠实性与答案正确性四类指标。 | S002#L11-L11 |
| C015 | 原文事实 | true | 受访者最担心的是权限越界与敏感信息泄露，其次是引用不可核验、供应商锁定以及过度依赖单一模型。 | S003#L7-L7 |
| C016 | 原文事实 | true | 离线指标与线上满意度之间常常只存在弱相关，因此必须建立线上反馈闭环。 | S002#L11-L11 |
| C017 | 原文事实 | true | 数据治理成本容易被低估，文档格式混乱、版本重复与权限边界不清会显著增加切块、索引与评测工作量。 | S001#L15-L15 |
| C018 | 外部补充 | true | NIST AI 风险管理框架以治理、映射、度量与管理四项职能组织 AI 风险管理，强调持续监测与人工监督。 | 外部补充 url=https://www.nist.gov/itl/ai-risk-management-framework accessedAt=2026-12-30 title=NIST AI Risk Management Framework |
| C019 | 外部补充 | true | 欧盟《人工智能法案》于 2024 年正式生效，并按风险等级分阶段适用，对通用目的 AI 模型与高风险系统分别设定透明度与合规义务。 | 外部补充 url=https://eur-lex.europa.eu/eli/reg/2024/1689/oj accessedAt=2026-12-30 title=Regulation (EU) 2024/1689 (Artificial Intelligence Act) |
| C020 | 原文事实 | true | 对于长上下文模型与检索的关系，受访者看法不一，更稳妥的做法是先明确任务需要多大的上下文，再决定检索深度。 | S003#L9-L9 |
| C021 | 跨源归纳 | true | 落地路径应从单一高价值场景起步，把预算优先投向评测集、权限治理与知识运营，而不是单纯的模型选型。 | S003#L13-L13；S002#L13-L13 |
| C022 | 模型推断 | false | 对计划在明年启动试点的企业，建议先用 4 至 6 周建立包含 100 至 200 条问题的评测集，再决定是否扩大范围（整理者推断，非样本数据… | — |

- final-map：writer=engine；adapter=builtin-md；claims=22 条；acceptance=5 条；citations=20 条；candidate=deliverable.md@629710afa975…

| 关键结论位置 | section | 段落 | excerpt（截断） |
|---|---|---|---|
| C001 | ## 执行摘要 | 5 | 在已开展大模型应用的企业中,约 61% 将检索增强生成(RAG)列为优先试点方向。[1] |
| C002 | ## 执行摘要 | 6 | 企业采用 RAG 的首要动因是知识更新频繁与需要给出处,而项目能否从试点扩展,主要受数据治理、权限与评估体系制约。[1][2][3] |
| C003 | ## 执行摘要 | 7 | 多数受访者认为,RAG 能降低“凭空编造”的概率,但不能消除错误。[4] |
| C004 | ## 背景与范围 | 13 | 本报告基于 2025 年至 2026 年间对 42 家企业的访谈与问卷整理,样本覆盖金融、制造、互联网与专业服务四个行业。[5] |
| C005 | ## 背景与范围 | 14 | 报告中的比例数据仅代表本次样本,不代表全行业总体。[5] |
| C006 | ## 调研方法 | 22 | 收益最明确的场景是高频、答案相对稳定的内部知识与客服问答;开放式写作、跨部门复杂决策等场景的收益不稳定,往往需要人工复核。[6] |
| C007 | ## 调研方法 | 23 | 本报告访谈了 12 位负责 RAG 项目的技术负责人与知识运营人员。[4] |
| C008 | ## 发现与分析 | 31 | 样本企业的首年成本大致由四部分构成:检索与向量基础设施约占 25%,模型推理与调用约占 30%,数据清洗、切块与标注约占 30%,运维、监控… |
| C009 | ## 发现与分析 | 33 | 切块策略直接影响召回质量,固定长度切块容易切断语义,按标题或段落切块可保留结构信息。[8] |
| C010 | ## 发现与分析 | 35 | 检索召回、重排与生成共同决定答案质量:混合检索与重排提升片段相关性,权限过滤与来源回溯决定系统能否真正上线。[9][10] |
| C014 | ## 发现与分析 | 36 | 离线评估常用召回率、上下文相关性、答案忠实性与答案正确性四类指标。[3] |
| C015 | ## 发现与分析 | 38 | 受访者最担心的是权限越界与敏感信息泄露,其次是引用不可核验、供应商锁定以及过度依赖单一模型。[11] |
| C011 | ## 发现与分析 | 41 | RAG 由 Lewis 等人于 2020 年系统提出,将参数化记忆与非参数化检索结合,用于知识密集型自然语言处理任务。(外部补充,见[16]… |
| C012 | ## 发现与分析 | 42 | Self-RAG 让模型通过反思标记自主决定是否检索,并评估检索内容的相关性与支撑性。(外部补充,见[17]) |
| C013 | ## 发现与分析 | 43 | 上下文检索为每个文本块补充简要上下文后再建立索引,并结合 BM25 与重排来降低检索失败率。(外部补充,见[18]) |
| C016 | ## 风险与不确定性 | 52 | 离线指标与线上满意度之间常常只存在弱相关,因此必须建立线上反馈闭环。[3] |
| C017 | ## 风险与不确定性 | 53 | 数据治理成本容易被低估,文档格式混乱、版本重复与权限边界不清会显著增加切块、索引与评测工作量。[12] |
| C020 | ## 风险与不确定性 | 55 | 对于长上下文模型与检索的关系,受访者看法不一,更稳妥的做法是先明确任务需要多大的上下文,再决定检索深度。[13] |
| C018 | ## 风险与不确定性 | 58 | NIST AI 风险管理框架以治理、映射、度量与管理四项职能组织 AI 风险管理,强调持续监测与人工监督。(外部补充,见[19]) |
| C019 | ## 风险与不确定性 | 59 | 欧盟《人工智能法案》于 2024 年正式生效,并按风险等级分阶段适用,对通用目的 AI 模型与高风险系统分别设定透明度与合规义务。(外部补充… |
| C021 | ## 结论与建议 | 67 | 落地路径应从单一高价值场景起步,把预算优先投向评测集、权限治理与知识运营,而不是单纯的模型选型。[14][15] |
| C022 | ## 结论与建议 | 68 | 对计划在明年启动试点的企业,建议先用 4 至 6 周建立包含 100 至 200 条问题的评测集,再决定是否扩大范围(整理者推断,非样本数据… |

| 引用编号 | 类型 | 来源/锚点或标题 | URL / accessedAt |
|---|---|---|---|
| [1] | source | S001#L5-L5 | — |
| [2] | source | S001#L7-L7 | — |
| [3] | source | S002#L11-L11 | — |
| [4] | source | S003#L3-L3 | — |
| [5] | source | S001#L3-L3 | — |
| [6] | source | S001#L9-L9 | — |
| [7] | source | S001#L13-L13 | — |
| [8] | source | S002#L5-L5 | — |
| [9] | source | S002#L7-L7 | — |
| [10] | source | S003#L5-L5 | — |
| [11] | source | S003#L7-L7 | — |
| [12] | source | S001#L15-L15 | — |
| [13] | source | S003#L9-L9 | — |
| [14] | source | S003#L13-L13 | — |
| [15] | source | S002#L13-L13 | — |
| [16] | extra(manual) | Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks（https://arxiv.o… | — |
| [17] | extra(manual) | Self-RAG: Learning to Retrieve, Generate, and Critique through Self-Reflection（h… | — |
| [18] | extra(manual) | Introducing Contextual Retrieval（https://www.anthropic.com/news/contextual-retri… | — |
| [19] | extra(manual) | NIST AI Risk Management Framework（https://www.nist.gov/itl/ai-risk-management-fr… | — |
| [20] | extra(manual) | Regulation (EU) 2024/1689 (Artificial Intelligence Act)（https://eur-lex.europa.e… | — |

## 8. clean 检查（engine-verified，当前候选/侧车复扫）

- clean.ok=true；hits=0；hitRules=[]；cleanDigest=`73fd74b52a5a103ebacc4e35b76822e55d235af3d08de1e161d13d69616d1b16`
- policy=references；externalLinks=forbid；adapter=builtin-md；candidateMatchesDeliverable=true
- candidate sha256=`629710afa9757e72738d3276df06e84891f8ff943520a5a701a2a45c49794e37`；deliverable sha256=`629710afa9757e72738d3276df06e84891f8ff943520a5a701a2a45c49794e37`；sidecar sha256=`629710afa9757e72738d3276df06e84891f8ff943520a5a701a2a45c49794e37`
- 范围：scanned=md；chars=6438；citations=25；references=20；dangling=[]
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
- 深校验（deep replay，重跑 key claims 与 gate 复现）：PASS；deepSkipped=false；deepChecked={"claims":21,"gates":52,"validators":0,"skipped":[]}；issues=[]

## 11. 证据文件哈希（evidenceFiles，来自 manifest.json）

| 文件 | 字节 | sha256 | provenance |
|---|---|---|---|
| requirement-trace.json | 5545 | `6d617c5db4565a065e7b4f0ed84707538f60698d755f9157b070dbece932a0ae` | model-attested |
| coverage.json | 7452 | `31a183eed3427055224ea4700dadb54ae661341038a6843ad1d01c3b89dcca3a` | model-attested |
| claims.json | 11998 | `8f75ce254e7d76661d7eae76d95e17205c47097c8dd838896a042408eec47ca4` | model-attested |
| sources.json | 4981 | `d616a338c85d892ce435fbe2077e193d516c458d2d8342c03155a95d0d7d9580` | engine-verified |
| conflicts.json | 326 | `f15174b08d16a9f58bc6623cbd2522bc8004a805ae29e7731b0973ff42810a02` | model-attested |
| gaps.json | 365 | `6128abf203a10b4bd80198f3d70af18ec370ed588b42e3ce0ad71e4b6d1b113c` | model-attested |
| checks.json | 122860 | `b8b9da91ec6bdf10ad36f1a267fa289054fd44b76b0264af8c4d7babd534bbad` | engine-verified |
| verification.json | 17921 | `eac6a37924bb6c3ac905f76992de49eeea1e895faaf410fc7b860a51f2e6e323` | model-attested |
| approvals.json | 4926 | `db7aeed04f361d668ef8252e73a245fdc743f26d82758e77010fa2ec3505d95d` | human-attested |
| board.json | 11472 | `4e4f1205c75b124c56d3ef5a52c90e7d4957f8105c7d7cde956497c0f91b3494` | engine-verified |
| commands.json | 2505 | `c3aa76677df7d650ceed5657dbf1b72e048a2a0e16277d4ccbfcfba486eca4e8` | engine-verified |
| artifacts.json | 2965 | `e23442f73fb3af233397b48b36c4887b8e9314872b946677f1d1ee4f06a1a9aa` | engine-verified |
| reproductions.json | 77337 | `e2cfa70efadd36167eb5516fcc86c074ba87dbb2f00fab802644551ce4fdf653` | engine-verified |
| report.md | 12442 | `272b0464bfb147a10f3d7a78292bed24844d933abfd69142963af3e13492e212` | engine-verified |
| report.html | 15464 | `a40213f804314562ddbf07b63670a791bed8f79bafed9df0081dd630adc26159` | engine-verified |

## 12. 如实声明与局限

- **审批**：三个确认门（requirement/plan/final）均由 E2E test-double 的固定回答通过（`actor.via=test-double`）；证据报告记录 `humanApproval=none`。它们不是真人签字，也不代表人工批准。
- **独立验证**：VT 由非 owner 的 E2E verifier/reviewer 会话认领并提交（`e2e-verifier-0001` / `e2e-reviewer-0001`），报告内容为 E2E helper 生成的固定 pass 报告（model-attested）；这是同进程内的角色/会话分离，不是独立模型评审，也不是进程隔离。
- **rubric 重算**：上方 rubric 的维度分 5/5 为 E2E 占位值，仅用于验证引擎重算与阈值链；G5 的模型评审与人工盲评尚未发生，本摘要不包含其分数。
- **外部补充**（仅 expand 用例 q-04/q-10）：引擎 Phase 0 当前不从 requirement 读取 `extraReferences`，因此外部补充以 claims 的 `{url, accessedAt, title}` 来源登记，并在 draft 的 `## 参考文献` 中写入 `[n] 标题（URL，访问日期：YYYY-MM-DD）` 条目；Phase 0 保留并重编号这些条目，在 `final-map.citations` 中映射为 `extra:true`（标题即整条参考文献文本），而非 `external:true` 类型。外部 URL 与日期为真实可核验资料，正文不直接出现 URL（externalLinks=forbid），通过 `[n]` 指向文末条目。
- **验证语义边界**：claims 文本/标签、验证结论、rubric 维度分、acceptance 行映射为 model-attested；锚点/引文匹配、覆盖率、追踪定位、final-map 结构、引用映射、clean 扫描、哈希绑定由引擎重算（engine-verified）。引擎不证明语义正确性。
- **来源夹具**：来源为本次评测在临时工作区构造的中文合成材料（q-09 为真实可解析的 .pptx），不是真实出版物；引用其内容时按“来源材料”对待。外部补充为真实公开 URL（arXiv、Anthropic 工程博客、NIST、EUR-Lex），日期为固定 `accessedAt=2026-12-30`。
