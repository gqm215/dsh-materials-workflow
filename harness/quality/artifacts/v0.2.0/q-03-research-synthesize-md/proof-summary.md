# 证明摘要（proof-summary）— q-03-research-synthesize-md

> 本摘要由 `harness/quality/generate-artifacts.mjs` 从本次真实运行冻结的机器数据整理：`evidence/<runId>/*.json`、`_dsh/runs/<runId>/50_final/final-map.json`、`render.json`、`traceability.json`、`.workflow/requirement.json`、`20_corpus/claims.jsonl`、`ledger/coverage.json`。不含手写结论，也不含 G5 质量评分（模型评审与人工盲评另填）。

## 0. 运行身份

| 项 | 值 |
|---|---|
| caseId | `q-03-research-synthesize-md` |
| title | 企业级检索增强生成（RAG）落地调研报告 |
| runId | `research-report-20261230-f5ec` |
| preset / workflow | research-report@0.2.0 / general-refine@0.2.0 |
| mode / format | synthesize / md（deliverable.md） |
| citationPolicy / externalLinks | references / forbid |
| depth / granularity | deep / detailed |
| minChars / minBytes | 4000 去空白字符 / 4096 字节 |
| commit | `c4f9b83b22f130b440896cebe52b359a4382a48c` |
| generatedAt（证据构建时间） | 2026-12-30T07:25:24.128Z |
| humanApproval（证据记录） | `none`（见下方审批说明） |

### 审批记录（真实记录，如实披露 test-double）

| 审批 | 阶段 | gate | 决定 | decidedBy | via | 主体哈希 |
|---|---|---|---|---|---|---|
| APR-0001 | confirm-requirement | requirement | approve | human | test-double | `712d27fcd4adfc90…` |
| APR-0002 | confirm-plan | plan | approve | human | test-double | `1f150e888159a587…` |
| APR-0003 | approval | final | approve | human | test-double | `531b6ae5298977aa…` |

> All gate approvals were supplied by the E2E test-double (approveAnswer -> actor.via="test-double"). They are NOT real human signoffs; the evidence report records humanApproval=none.

## 1. 交付物与归档绑定

- 发布路径：`deliverables/research-report-20261230-f5ec/deliverable.md`（13598 字节，md），sha256 = `9eec11d9f3ac5d6878842b18136c6538d55c2e1a4d3ac465d55cbc2cf1ff176a`
- 归档副本：`harness/quality/artifacts/v0.2.0/q-03-research-synthesize-md/artifact.md`，sha256 = `9eec11d9f3ac5d6878842b18136c6538d55c2e1a4d3ac465d55cbc2cf1ff176a`
- 候选与交付物字节一致（engine-verified）：candidateMatchesDeliverable = true
- 渲染：adapter=builtin-md；tool=builtin-md；writer=engine；draftSha256=`a58090aacb4b5e9fa5c9f689ee1c05257e5484607ac5f2d48bb759e37380f5d6`
- candidate sha256 = `9eec11d9f3ac5d6878842b18136c6538d55c2e1a4d3ac465d55cbc2cf1ff176a`；render.json finalMap.sha256 = `abe24ad5952626b9739481ab6f8a8051d1a84fb246e0fc51ae15aa11bcd93906`

## 2. 来源清单与哈希（engine-verified）

- manifest sha256：声明 `079edb3d3c74904bbaef243d4df118c5c7d0f6be9b205b6695c794e6536cff31` / 实际 `079edb3d3c74904bbaef243d4df118c5c7d0f6be9b205b6695c794e6536cff31`；extraction index sha256：`ff276bc5a9d666d45de695515aa5ac51893299a575d4e81407bf57aaa960ddd7`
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
| C011 | confirmed@VT-001 | S002#L11-L11 |
| C012 | confirmed@VT-001 | S003#L7-L7 |
| C013 | confirmed@VT-001 | S002#L11-L11 |
| C014 | confirmed@VT-001 | S001#L15-L15 |
| C015 | confirmed@VT-001 | S003#L9-L9 |
| C016 | confirmed@VT-001 | S003#L13-L13, S002#L13-L13 |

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
| A4 | 风险、不确定性与来源缺口明确披露 | met | ## 风险与不确定性 | claim:C013 |
| A5 | 结论与建议回应验收标准，引用编号与参考文献一致 | met | ## 结论与建议 | claim:C016 |

结构行（S#）：

| 结构行 | 章节 | 状态 | 最终位置 | 证据 |
|---|---|---|---|---|
| S1 | 执行摘要 | met | ## 执行摘要 | claim:C001 |
| S2 | 背景与范围 | met | ## 背景与范围 | claim:C004 |
| S3 | 调研方法 | met | ## 调研方法 | claim:C006 |
| S4 | 发现与分析 | met | ## 发现与分析 | claim:C010 |
| S5 | 风险与不确定性 | met | ## 风险与不确定性 | claim:C013 |
| S6 | 结论与建议 | met | ## 结论与建议 | claim:C016 |
| S7 | 参考文献 | met | ## 参考文献 | claim:C016 |

## 7. 主张、final-map 与引用摘要

- claims：total=17，key=16；byLabel={"原文事实":13,"跨源归纳":3,"模型推断":1}；keyClaimIds=[C001, C002, C003, C004, C005, C006, C007, C008, C009, C010, C011, C012, C013, C014, C015, C016]；singleSource=[C001, C003, C004, C005, C006, C007, C008, C009, C011, C012, C013, C014, C015]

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
| C011 | 原文事实 | true | 离线评估常用召回率、上下文相关性、答案忠实性与答案正确性四类指标。 | S002#L11-L11 |
| C012 | 原文事实 | true | 受访者最担心的是权限越界与敏感信息泄露，其次是引用不可核验、供应商锁定以及过度依赖单一模型。 | S003#L7-L7 |
| C013 | 原文事实 | true | 离线指标与线上满意度之间常常只存在弱相关，因此必须建立线上反馈闭环。 | S002#L11-L11 |
| C014 | 原文事实 | true | 数据治理成本容易被低估，文档格式混乱、版本重复与权限边界不清会显著增加切块、索引与评测工作量。 | S001#L15-L15 |
| C015 | 原文事实 | true | 对于长上下文模型与检索的关系，受访者看法不一，更稳妥的做法是先明确任务需要多大的上下文，再决定检索深度。 | S003#L9-L9 |
| C016 | 跨源归纳 | true | 落地路径应从单一高价值场景起步，把预算优先投向评测集、权限治理与知识运营，而不是单纯的模型选型。 | S003#L13-L13；S002#L13-L13 |
| C017 | 模型推断 | false | 对计划在明年启动试点的企业，建议先用 4 至 6 周建立包含 100 至 200 条问题的评测集，再决定是否扩大范围（整理者推断，非样本数据… | — |

- final-map：writer=engine；adapter=builtin-md；claims=17 条；acceptance=5 条；citations=15 条；candidate=deliverable.md@9eec11d9f3ac…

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
| C011 | ## 发现与分析 | 36 | 离线评估常用召回率、上下文相关性、答案忠实性与答案正确性四类指标。[3] |
| C012 | ## 发现与分析 | 38 | 受访者最担心的是权限越界与敏感信息泄露,其次是引用不可核验、供应商锁定以及过度依赖单一模型。[11] |
| C013 | ## 风险与不确定性 | 47 | 离线指标与线上满意度之间常常只存在弱相关,因此必须建立线上反馈闭环。[3] |
| C014 | ## 风险与不确定性 | 48 | 数据治理成本容易被低估,文档格式混乱、版本重复与权限边界不清会显著增加切块、索引与评测工作量。[12] |
| C015 | ## 风险与不确定性 | 50 | 对于长上下文模型与检索的关系,受访者看法不一,更稳妥的做法是先明确任务需要多大的上下文,再决定检索深度。[13] |
| C016 | ## 结论与建议 | 59 | 落地路径应从单一高价值场景起步,把预算优先投向评测集、权限治理与知识运营,而不是单纯的模型选型。[14][15] |
| C017 | ## 结论与建议 | 60 | 对计划在明年启动试点的企业,建议先用 4 至 6 周建立包含 100 至 200 条问题的评测集,再决定是否扩大范围(整理者推断,非样本数据… |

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

## 8. clean 检查（engine-verified，当前候选/侧车复扫）

- clean.ok=true；hits=0；hitRules=[]；cleanDigest=`d0483ec941aa763d8ba6717eb2390bb85b6639ce8f00d841eab94fe8014d1c2e`
- policy=references；externalLinks=forbid；adapter=builtin-md；candidateMatchesDeliverable=true
- candidate sha256=`9eec11d9f3ac5d6878842b18136c6538d55c2e1a4d3ac465d55cbc2cf1ff176a`；deliverable sha256=`9eec11d9f3ac5d6878842b18136c6538d55c2e1a4d3ac465d55cbc2cf1ff176a`；sidecar sha256=`9eec11d9f3ac5d6878842b18136c6538d55c2e1a4d3ac465d55cbc2cf1ff176a`
- 范围：scanned=md；chars=5207；citations=20；references=15；dangling=[]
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
- 深校验（deep replay，重跑 key claims 与 gate 复现）：PASS；deepSkipped=false；deepChecked={"claims":16,"gates":52,"validators":0,"skipped":[]}；issues=[]

## 11. 证据文件哈希（evidenceFiles，来自 manifest.json）

| 文件 | 字节 | sha256 | provenance |
|---|---|---|---|
| requirement-trace.json | 5545 | `79ce22bec272f51cc55f040679fe3ec3e83e2a2ed656657f20724677d505fac7` | model-attested |
| coverage.json | 7452 | `1264dfcf64f13eb1998f48da2bd7a0b5b4b34c149920faf5f3374dd7293f639a` | model-attested |
| claims.json | 9592 | `7b1a6b39b709e77c1fc4806ea8eb3c9e7dfae0435d0ed0133ffbb58c78965739` | model-attested |
| sources.json | 4981 | `6b29bcae185674ef5ff573f426d60c1ee064c3d0a2da4350c223111473f9f378` | engine-verified |
| conflicts.json | 326 | `b721f3df529c3b3df1687062240dafe2d3ffff407265154bc0fec6726a545cb3` | model-attested |
| gaps.json | 365 | `6048c3a5128ab793ae938aeb143d8b42ba97118b0dc04d7f75e3fd5d00c87baa` | model-attested |
| checks.json | 122567 | `bbce2115c51bf3706680344db7b17c5dd1a5c48c9fab9b24f87370d7f39d0283` | engine-verified |
| verification.json | 16106 | `0cebeb2767108649606e2e1cfc95307b0120e437611ed803d0066d070a98a78a` | model-attested |
| approvals.json | 4926 | `3ea61b896d17254a6d062733942145b061d1aa7ac608903b450e6c194c2c71cd` | human-attested |
| board.json | 11472 | `dfdfc7a3e1dff1de4193ad0ae02471c35d02bffc86e375809cb687a85e4f2f70` | engine-verified |
| commands.json | 2505 | `d7135645ebf0c12396225788a6b2c653672f57879fc1238a55dbd61a3213a94a` | engine-verified |
| artifacts.json | 2965 | `c87bcc12589f19865c0fa69d1ce58444084012af9c4e3ed718aba9d09f6e1db7` | engine-verified |
| reproductions.json | 72117 | `680eb40648b61ea3f6565974ab9b4755070d8e97cda5480d635aa49f494b104a` | engine-verified |
| report.md | 12302 | `406e93fc19782e58c36b4f82c381940e142f2ec3bd6b1f8b6da6f7f7ce0a5f00` | engine-verified |
| report.html | 15229 | `44d028cfda6e1474cc6bf1ef2f2b2bf62d4082600eefdfca9f23b99b7a9a64c3` | engine-verified |

## 12. 如实声明与局限

- **审批**：三个确认门（requirement/plan/final）均由 E2E test-double 的固定回答通过（`actor.via=test-double`）；证据报告记录 `humanApproval=none`。它们不是真人签字，也不代表人工批准。
- **独立验证**：VT 由非 owner 的 E2E verifier/reviewer 会话认领并提交（`e2e-verifier-0001` / `e2e-reviewer-0001`），报告内容为 E2E helper 生成的固定 pass 报告（model-attested）；这是同进程内的角色/会话分离，不是独立模型评审，也不是进程隔离。
- **rubric 重算**：上方 rubric 的维度分 5/5 为 E2E 占位值，仅用于验证引擎重算与阈值链；G5 的模型评审与人工盲评尚未发生，本摘要不包含其分数。
- **外部补充**（仅 expand 用例 q-04/q-10）：引擎 Phase 0 当前不从 requirement 读取 `extraReferences`，因此外部补充以 claims 的 `{url, accessedAt, title}` 来源登记，并在 draft 的 `## 参考文献` 中写入 `[n] 标题（URL，访问日期：YYYY-MM-DD）` 条目；Phase 0 保留并重编号这些条目，在 `final-map.citations` 中映射为 `extra:true`（标题即整条参考文献文本），而非 `external:true` 类型。外部 URL 与日期为真实可核验资料，正文不直接出现 URL（externalLinks=forbid），通过 `[n]` 指向文末条目。
- **验证语义边界**：claims 文本/标签、验证结论、rubric 维度分、acceptance 行映射为 model-attested；锚点/引文匹配、覆盖率、追踪定位、final-map 结构、引用映射、clean 扫描、哈希绑定由引擎重算（engine-verified）。引擎不证明语义正确性。
- **来源夹具**：来源为本次评测在临时工作区构造的中文合成材料（q-09 为真实可解析的 .pptx），不是真实出版物；引用其内容时按“来源材料”对待。外部补充为真实公开 URL（arXiv、Anthropic 工程博客、NIST、EUR-Lex），日期为固定 `accessedAt=2026-12-30`。
