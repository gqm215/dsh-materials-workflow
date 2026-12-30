# 证明摘要（proof-summary）— q-06-review-handbook-synthesize-md

> 本摘要由 `harness/quality/generate-artifacts.mjs` 从本次真实运行冻结的机器数据整理：`evidence/<runId>/*.json`、`_dsh/runs/<runId>/50_final/final-map.json`、`render.json`、`traceability.json`、`.workflow/requirement.json`、`20_corpus/claims.jsonl`、`ledger/coverage.json`。不含手写结论，也不含 G5 质量评分（模型评审与人工盲评另填）。

## 0. 运行身份

| 项 | 值 |
|---|---|
| caseId | `q-06-review-handbook-synthesize-md` |
| title | 条件概率与贝叶斯公式复习手册 |
| runId | `review-handbook-20261230-c7d7` |
| preset / workflow | review-handbook@0.2.0 / review-guide@0.2.0 |
| mode / format | synthesize / md（deliverable.md） |
| citationPolicy / externalLinks | none / forbid |
| depth / granularity | deep / detailed |
| minChars / minBytes | 3000 去空白字符 / 2048 字节 |
| commit | `c4f9b83b22f130b440896cebe52b359a4382a48c` |
| generatedAt（证据构建时间） | 2026-12-30T07:26:02.632Z |
| humanApproval（证据记录） | `none`（见下方审批说明） |

### 审批记录（真实记录，如实披露 test-double）

| 审批 | 阶段 | gate | 决定 | decidedBy | via | 主体哈希 |
|---|---|---|---|---|---|---|
| APR-0001 | confirm-requirement | requirement | approve | human | test-double | `a046e91553251a57…` |
| APR-0002 | confirm-plan | plan | approve | human | test-double | `bc03125e0c5368de…` |
| APR-0003 | approval | final | approve | human | test-double | `95a781ff75dae168…` |

> All gate approvals were supplied by the E2E test-double (approveAnswer -> actor.via="test-double"). They are NOT real human signoffs; the evidence report records humanApproval=none.

## 1. 交付物与归档绑定

- 发布路径：`deliverables/review-handbook-20261230-c7d7/deliverable.md`（9743 字节，md），sha256 = `773f708579456b8135570a6f9cd3dbe7e525746749d9693f12c88e1df5f7fc29`
- 归档副本：`harness/quality/artifacts/v0.2.0/q-06-review-handbook-synthesize-md/artifact.md`，sha256 = `773f708579456b8135570a6f9cd3dbe7e525746749d9693f12c88e1df5f7fc29`
- 候选与交付物字节一致（engine-verified）：candidateMatchesDeliverable = true
- 渲染：adapter=builtin-md；tool=builtin-md；writer=engine；draftSha256=`18b8c13f2b2496b4299dcd6ca7bd83dc485125f0109d4c11b99271b314f89f42`
- candidate sha256 = `773f708579456b8135570a6f9cd3dbe7e525746749d9693f12c88e1df5f7fc29`；render.json finalMap.sha256 = `ca720332756ee7f5f14e8289194670923b15da4bb4ada3187a59782516e7bc36`

## 2. 来源清单与哈希（engine-verified）

- manifest sha256：声明 `c5b31c0d24217e5d972d46e4bee9413018e18375e3308ea1047d8cb53c6b1fe0` / 实际 `c5b31c0d24217e5d972d46e4bee9413018e18375e3308ea1047d8cb53c6b1fe0`；extraction index sha256：`55869952ed910d39e1d79db7736fa0681cace44f2be5f4f924123887391146b6`
- authority：order=[S001]，rule=earlier-wins

| 来源 | 路径 | 字节 | sha256 | extractor | status | blocks | images |
|---|---|---|---|---|---|---|---|
| S001 | `sources/01-probability-review.md` | 2882 | `cf06a5715ff48d1666be06729db2d86e6082f862b8755ea34a9b2b2b597f2edc` | builtin-text | ok | 14 | 0 |

## 3. 覆盖账本与缺口

- 统计：total=10，used=10，cited=0，pending=0，uncertain=0，failed=0，excluded=0，covered=10
- 缺口：open=0，accepted=0，resolved=0
- 缺口明细：无（0 条）。

| 单元 | 类型 | 标签 | 来源/锚点 | 状态 | 引用/排除理由 |
|---|---|---|---|---|---|
| SRC-001 | file | 01-probability-review.md | S001 | used | refs: C001 |
| SEC-001 | section | 条件概率与乘法公式 | S001#L1-L1 | used | refs: C001 |
| SEC-002 | section | 全概率公式与贝叶斯公式 | S001#L7-L7 | used | refs: C001 |
| SEC-003 | section | 例题 | S001#L13-L13 | used | refs: C001 |
| SEC-004 | section | 易错点 | S001#L21-L21 | used | refs: C001 |
| SEC-005 | section | 自测题 | S001#L27-L27 | used | refs: C001 |
| Q-001 | question | 例题 1：某工厂甲、乙两条生产线分别生产 60% 与 40% 的产品，次品率分别… | S001#L15-L16 | used | refs: C001 |
| Q-002 | question | 例题 2：某疾病在人群中的患病率为 1%，检测的灵敏度为 95%，特异度为 90… | S001#L18-L19 | used | refs: C001 |
| Q-003 | question | 简答题 1：设 P(A)=0.4，P(B)=0.5，P(A|B)=0.6，求 P… | S001#L29-L30 | used | refs: C001 |
| Q-004 | question | 简答题 2：某产品由三台机器生产，产量占比为 50%、30%、20%，次品率分别… | S001#L32-L33 | used | refs: C001 |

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
| C002 | confirmed@VT-001 | S001#L9-L9, S001#L11-L11 |
| C003 | confirmed@VT-001 | S001#L3-L3 |
| C004 | confirmed@VT-001 | S001#L5-L5 |
| C005 | confirmed@VT-001 | S001#L9-L9 |
| C006 | confirmed@VT-001 | S001#L11-L11 |
| C007 | confirmed@VT-001 | S001#L15-L16 |
| C008 | confirmed@VT-001 | S001#L18-L19 |
| C009 | confirmed@VT-001 | S001#L23-L25 |
| C010 | confirmed@VT-001 | S001#L23-L25 |
| C011 | confirmed@VT-001 | S001#L29-L30 |
| C012 | confirmed@VT-001 | S001#L32-L33 |

验收核验（验证者报告，model-attested）：

| 验收 | 结论 | 证据说明 |
|---|---|---|
| A1 | met@VT-001 | 最终追踪矩阵 A1 为 met；候选成稿对应章节可定位 |
| A2 | met@VT-001 | 最终追踪矩阵 A2 为 met；候选成稿对应章节可定位 |
| A3 | met@VT-001 | 最终追踪矩阵 A3 为 met；候选成稿对应章节可定位 |
| A4 | met@VT-001 | 最终追踪矩阵 A4 为 met；候选成稿对应章节可定位 |
| A5 | met@VT-001 | 最终追踪矩阵 A5 为 met；候选成稿对应章节可定位 |

### 引擎 rubric 重算（E2E 验证占位，非 G5 质量评分）

- rubric：rubric-review-v1@1.0.0；阈值来源=engine-rubric-snapshot；阈值={"minDimension":3,"weightedAverage":3.8,"blockingFindings":0,"requireAllDimensions":true}
- 验证会话自报维度分（model-attested，E2E test-double 占位）：{"structure":5,"completeness":5,"accuracy":5,"language":5,"accessibility":5,"clarity":5,"lookup":5}
- 引擎重算（engine-verified）：weightedAverage=5，minScore=5，openBlocking=0，verdict=pass，enginePass=true，recomputed=true
- 报告自报 weightedAverage=5（未采信为引擎值）；issues=[]
- provenance：engine-verified (weightedAverage/thresholds recomputed from engine rubric snapshot); dimension scores are model-attested

> 重要：以上 5/5 维度分是 `runIndependentVerification`（E2E helper）填写的固定占位值，仅用于让 engine 的 rubric 重算链运转；它们**不是**本评测（G5）的模型评审分或人工分。G5 的 7 维分数由独立评审会话与真人盲评另行填写。

> Independent verification was executed by E2E helper verifier/reviewer sessions (non-owner, test-double actors) with model-attested pass reports. The rubric 5/5 dimension scores are E2E placeholders and are NOT the G5 judge/human scores.

## 6. 验收结论（acceptanceMet）

- 由 requirement-trace.json / manifest 记录：met=11，partial=0，unmet=0；**acceptanceMet=true**

| 验收行 | 要求 | 状态 | 最终位置 | 证据 |
|---|---|---|---|---|
| A1 | 学习目标与知识地图清晰，章节结构完整 | met | ## 学习目标 | claim:C001 |
| A2 | 核心概念准确、分层讲解深入浅出 | met | ## 核心概念 | claim:C003 |
| A3 | 例题讲解含步骤与易错点分析，答案正确可复核 | met | ## 例题讲解 | claim:C007 |
| A4 | 自测题附答案与解析，覆盖核心考点 | met | ## 自测题 | claim:C011 |
| A5 | 成稿无内部标记与引用痕迹 | met | ## 易错点 | claim:C009 |

结构行（S#）：

| 结构行 | 章节 | 状态 | 最终位置 | 证据 |
|---|---|---|---|---|
| S1 | 学习目标 | met | ## 学习目标 | claim:C001 |
| S2 | 知识地图 | met | ## 知识地图 | claim:C002 |
| S3 | 核心概念 | met | ## 核心概念 | claim:C003 |
| S4 | 例题讲解 | met | ## 例题讲解 | claim:C007 |
| S5 | 易错点 | met | ## 易错点 | claim:C009 |
| S6 | 自测题 | met | ## 自测题 | claim:C011 |

## 7. 主张、final-map 与引用摘要

- claims：total=13，key=12；byLabel={"原文事实":12,"模型推断":1}；keyClaimIds=[C001, C002, C003, C004, C005, C006, C007, C008, C009, C010, C011, C012]；singleSource=[C001, C003, C004, C005, C006, C007, C008, C009, C010, C011, C012]

| 主张 | 标签 | key | 文本（截断） | 来源/外部补充 |
|---|---|---|---|---|
| C001 | 原文事实 | true | 条件概率把样本空间限制在事件 B 内，贝叶斯公式用于由结果反推原因。 | S001#L3-L3 |
| C002 | 原文事实 | true | 全概率公式按原因分类讨论，贝叶斯公式则把由因求果的计算反过来用于由果溯因。 | S001#L9-L9；S001#L11-L11 |
| C003 | 原文事实 | true | 在事件 B 已发生的条件下，事件 A 的条件概率定义为 P(A|B)=P(AB)/P(B)，其中 P(B)>0。 | S001#L3-L3 |
| C004 | 原文事实 | true | 乘法公式为 P(AB)=P(B)P(A|B)=P(A)P(B|A)。 | S001#L5-L5 |
| C005 | 原文事实 | true | 设 B1, B2, …, Bn 构成样本空间的一个划分，则全概率公式为 P(A)=Σ P(Bi)P(A|Bi)。 | S001#L9-L9 |
| C006 | 原文事实 | true | 贝叶斯公式为 P(Bj|A)=P(Bj)P(A|Bj)/Σ P(Bi)P(A|Bi)。 | S001#L11-L11 |
| C007 | 原文事实 | true | 例题 1 中，任取一件产品是次品的概率为 0.032，已知是次品时来自乙线的概率为 0.625。 | S001#L15-L16 |
| C008 | 原文事实 | true | 例题 2 中，检测结果为阳性者真正患病的概率约为 8.76%。 | S001#L18-L19 |
| C009 | 原文事实 | true | P(A|B) 与 P(B|A) 的分母不同，不能直接互换，必须通过贝叶斯公式转换。 | S001#L23-L25 |
| C010 | 原文事实 | true | 使用全概率公式时，划分必须完整且事件两两互斥，否则会重复计算或遗漏。 | S001#L23-L25 |
| C011 | 原文事实 | true | 自测题 1：已知 P(A)=0.4，P(B)=0.5，P(A|B)=0.6，则 P(AB)=0.3，P(A∪B)=0.6。 | S001#L29-L30 |
| C012 | 原文事实 | true | 自测题 2：三台机器产量占比 50%、30%、20%，次品率 1%、2%、3%，任取一件为次品的概率为 0.017，是次品时来自第三台机器的… | S001#L32-L33 |
| C013 | 模型推断 | false | 复习建议：先独立完成两道例题，再对照解析检查每一步分母与条件，最后用自测题限时检验（整理者建议）。 | — |

- final-map：writer=engine；adapter=builtin-md；claims=13 条；acceptance=5 条；citations=0 条；candidate=deliverable.md@773f70857945…

| 关键结论位置 | section | 段落 | excerpt（截断） |
|---|---|---|---|
| C001 | ## 学习目标 | 7 | 条件概率把样本空间限制在事件 B 内,贝叶斯公式用于由结果反推原因。 |
| C013 | ## 学习目标 | 8 | 复习建议:先独立完成两道例题,再对照解析检查每一步分母与条件,最后用自测题限时检验(整理者建议)。 |
| C002 | ## 知识地图 | 11 | 全概率公式按原因分类讨论,贝叶斯公式则把由因求果的计算反过来用于由果溯因。 |
| C003 | ## 核心概念 | 17 | 在事件 B 已发生的条件下,事件 A 的条件概率定义为 P(A|B)=P(AB)/P(B),其中 P(B)>0。 |
| C004 | ## 核心概念 | 19 | 乘法公式为 P(AB)=P(B)P(A|B)=P(A)P(B|A)。 |
| C005 | ## 核心概念 | 20 | 设 B1, B2, ..., Bn 构成样本空间的一个划分,则全概率公式为 P(A)=Σ P(Bi)P(A|Bi)。 |
| C006 | ## 核心概念 | 22 | 贝叶斯公式为 P(Bj|A)=P(Bj)P(A|Bj)/Σ P(Bi)P(A|Bi)。 |
| C007 | ## 例题讲解 | 29 | 例题 1 中,任取一件产品是次品的概率为 0.032,已知是次品时来自乙线的概率为 0.625。 |
| C008 | ## 例题讲解 | 35 | 例题 2 中,检测结果为阳性者真正患病的概率约为 8.76%。 |
| C009 | ## 易错点 | 40 | P(A|B) 与 P(B|A) 的分母不同,不能直接互换,必须通过贝叶斯公式转换。 |
| C010 | ## 易错点 | 42 | 使用全概率公式时,划分必须完整且事件两两互斥,否则会重复计算或遗漏。 |
| C011 | ## 自测题 | 49 | 自测题 1:已知 P(A)=0.4,P(B)=0.5,P(A|B)=0.6,则 P(AB)=0.3,P(A∪B)=0.6。 |
| C012 | ## 自测题 | 52 | 自测题 2:三台机器产量占比 50%、30%、20%,次品率 1%、2%、3%,任取一件为次品的概率为 0.017,是次品时来自第三台机器的… |

- 引用映射：无（citationPolicy=none 或未使用来源引用标记）。

## 8. clean 检查（engine-verified，当前候选/侧车复扫）

- clean.ok=true；hits=0；hitRules=[]；cleanDigest=`cbd9eaf43c35fe9a4ffb55306f54b67e0706bc2b86b61f12eba5a5880e00fcd6`
- policy=none；externalLinks=forbid；adapter=builtin-md；candidateMatchesDeliverable=true
- candidate sha256=`773f708579456b8135570a6f9cd3dbe7e525746749d9693f12c88e1df5f7fc29`；deliverable sha256=`773f708579456b8135570a6f9cd3dbe7e525746749d9693f12c88e1df5f7fc29`；sidecar sha256=`773f708579456b8135570a6f9cd3dbe7e525746749d9693f12c88e1df5f7fc29`
- 范围：scanned=md；chars=4189；citations=0；references=0；dangling=[]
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
| VT-001 | verify | verifier | 复习/开卷资料关键结论与覆盖审计 | done | critical-audit | e2e-verifier-0001 |
| VT-002 | verify | reviewer | 复习/开卷资料质量 rubric 评审 | done | rubric-review | e2e-reviewer-0001 |

## 10. evidence verify 结果

- 浅校验（shallow）：PASS；issues=[]
- 深校验（deep replay，重跑 key claims 与 gate 复现）：PASS；deepSkipped=false；deepChecked={"claims":12,"gates":52,"validators":0,"skipped":[]}；issues=[]

## 11. 证据文件哈希（evidenceFiles，来自 manifest.json）

| 文件 | 字节 | sha256 | provenance |
|---|---|---|---|
| requirement-trace.json | 4974 | `64d49c85e4eb436797cb87325dc581ffa10750b25da0ecaa11c57dee033970ee` | model-attested |
| coverage.json | 8866 | `ba12096941cd861876f4bfba85cd288ea64d159fca1a0f0d232388694a957e35` | model-attested |
| claims.json | 6029 | `e5b3aa7caed9a721df9942993a57aaec55fa1794995fda99dbf50d276ff4f20f` | model-attested |
| sources.json | 2338 | `4b9ae60f46ee02faebe2d0647460d54bfd3da3ca72993e240240caa1bd094da5` | engine-verified |
| conflicts.json | 326 | `96dfbbc6f87153521ccd3d819b68887408284a0f0f34e262b9a3d6e82cb60293` | model-attested |
| gaps.json | 365 | `ad888f6d5b9d82dd92585578ee6e7b93d9ea4cd0b8d48bfc886e8add736c9af7` | model-attested |
| checks.json | 117385 | `4d554ffe075376bf2536705fc0ed95d73772a2252977d8966fabfdfbc835ec13` | engine-verified |
| verification.json | 14610 | `d7dc803b86f0200e2f139ed29f6fca1fd8aa8868289accb24db0260a3a1597a1` | model-attested |
| approvals.json | 4943 | `e35a9e785226c1eacaad9c543d5fbc16b0b0dfdf3af8760ae0317912c59f5716` | human-attested |
| board.json | 11191 | `897de3957cdde69b864cee56cea8ffb2c7d357702c01cdb2abb36eb7281aa784` | engine-verified |
| commands.json | 2315 | `c7002d11e4c1a3b52eb7d574999970f5c083f7c6968a0fba732f4ad91cdff5f3` | engine-verified |
| artifacts.json | 2948 | `9cfafc6482fe72ebd0221a7ce29c711a000b40bb1f5fedb70f4c2e25d54beaab` | engine-verified |
| reproductions.json | 67194 | `e214895fc6bd37d813dbe4f846678c72ce491341a688d32cf64ff28f5cd6db66` | engine-verified |
| report.md | 12054 | `446803a3b9dca93b41f542598befaf27f5d9c8a8f42da3c685bdf481af0d8fc0` | engine-verified |
| report.html | 14880 | `46bec638c001a5baeb4fd5a1676884022a737df17ed2b3d631612f69d2d7ce4b` | engine-verified |

## 12. 如实声明与局限

- **审批**：三个确认门（requirement/plan/final）均由 E2E test-double 的固定回答通过（`actor.via=test-double`）；证据报告记录 `humanApproval=none`。它们不是真人签字，也不代表人工批准。
- **独立验证**：VT 由非 owner 的 E2E verifier/reviewer 会话认领并提交（`e2e-verifier-0001` / `e2e-reviewer-0001`），报告内容为 E2E helper 生成的固定 pass 报告（model-attested）；这是同进程内的角色/会话分离，不是独立模型评审，也不是进程隔离。
- **rubric 重算**：上方 rubric 的维度分 5/5 为 E2E 占位值，仅用于验证引擎重算与阈值链；G5 的模型评审与人工盲评尚未发生，本摘要不包含其分数。
- **外部补充**（仅 expand 用例 q-04/q-10）：引擎 Phase 0 当前不从 requirement 读取 `extraReferences`，因此外部补充以 claims 的 `{url, accessedAt, title}` 来源登记，并在 draft 的 `## 参考文献` 中写入 `[n] 标题（URL，访问日期：YYYY-MM-DD）` 条目；Phase 0 保留并重编号这些条目，在 `final-map.citations` 中映射为 `extra:true`（标题即整条参考文献文本），而非 `external:true` 类型。外部 URL 与日期为真实可核验资料，正文不直接出现 URL（externalLinks=forbid），通过 `[n]` 指向文末条目。
- **验证语义边界**：claims 文本/标签、验证结论、rubric 维度分、acceptance 行映射为 model-attested；锚点/引文匹配、覆盖率、追踪定位、final-map 结构、引用映射、clean 扫描、哈希绑定由引擎重算（engine-verified）。引擎不证明语义正确性。
- **来源夹具**：来源为本次评测在临时工作区构造的中文合成材料（q-09 为真实可解析的 .pptx），不是真实出版物；引用其内容时按“来源材料”对待。外部补充为真实公开 URL（arXiv、Anthropic 工程博客、NIST、EUR-Lex），日期为固定 `accessedAt=2026-12-30`。
