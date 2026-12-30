# 证明摘要（proof-summary）— q-01-digest-faithful-md

> 本摘要由 `harness/quality/generate-artifacts.mjs` 从本次真实运行冻结的机器数据整理：`evidence/<runId>/*.json`、`_dsh/runs/<runId>/50_final/final-map.json`、`render.json`、`traceability.json`、`.workflow/requirement.json`、`20_corpus/claims.jsonl`、`ledger/coverage.json`。不含手写结论，也不含 G5 质量评分（模型评审与人工盲评另填）。

## 0. 运行身份

| 项 | 值 |
|---|---|
| caseId | `q-01-digest-faithful-md` |
| title | 信息熵与信道容量摘要卡（faithful） |
| runId | `digest-card-20261230-92a8` |
| preset / workflow | digest-card@0.2.0 / general-refine@0.2.0 |
| mode / format | faithful / md（deliverable.md） |
| citationPolicy / externalLinks | references / forbid |
| depth / granularity | overview / brief |
| minChars / minBytes | 600 去空白字符 / 512 字节 |
| commit | `c4f9b83b22f130b440896cebe52b359a4382a48c` |
| generatedAt（证据构建时间） | 2026-12-30T07:25:01.186Z |
| humanApproval（证据记录） | `none`（见下方审批说明） |

### 审批记录（真实记录，如实披露 test-double）

| 审批 | 阶段 | gate | 决定 | decidedBy | via | 主体哈希 |
|---|---|---|---|---|---|---|
| APR-0001 | confirm-requirement | requirement | approve | human | test-double | `f0f811460abd7cb5…` |
| APR-0002 | confirm-plan | plan | approve | human | test-double | `0edd5c5423cb222b…` |
| APR-0003 | approval | final | approve | human | test-double | `d4b61a48ee2539bf…` |

> All gate approvals were supplied by the E2E test-double (approveAnswer -> actor.via="test-double"). They are NOT real human signoffs; the evidence report records humanApproval=none.

## 1. 交付物与归档绑定

- 发布路径：`deliverables/digest-card-20261230-92a8/deliverable.md`（2953 字节，md），sha256 = `dcdda8ac54d603887057a8833f867163cd9be550923c2a6d31d5addcfc75291a`
- 归档副本：`harness/quality/artifacts/v0.2.0/q-01-digest-faithful-md/artifact.md`，sha256 = `dcdda8ac54d603887057a8833f867163cd9be550923c2a6d31d5addcfc75291a`
- 候选与交付物字节一致（engine-verified）：candidateMatchesDeliverable = true
- 渲染：adapter=builtin-md；tool=builtin-md；writer=engine；draftSha256=`622143fae87c4fc8a2db09cac89ac25f74f64bdf4b0d61baaa50dff4183c80b5`
- candidate sha256 = `dcdda8ac54d603887057a8833f867163cd9be550923c2a6d31d5addcfc75291a`；render.json finalMap.sha256 = `aa41ca3cdd83eef89d7c1c42cf8186e13384d8f85ac7d40eab13f123b52090ea`

## 2. 来源清单与哈希（engine-verified）

- manifest sha256：声明 `f9bc208f9898655d2bfbea7583bc6dc0a51a88c7863f3434db66955883090425` / 实际 `f9bc208f9898655d2bfbea7583bc6dc0a51a88c7863f3434db66955883090425`；extraction index sha256：`2f21ff25b3137e969d6cee487d431a1e7bad3c0445403830cddc6f03632c0c0d`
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
| C002 | confirmed@VT-001 | S001#L3-L3, S002#L3-L3 |
| C003 | confirmed@VT-001 | S002#L3-L3 |
| C004 | confirmed@VT-001 | S001#L9-L9 |
| C005 | confirmed@VT-001 | S002#L5-L5 |
| C006 | confirmed@VT-001 | S002#L9-L9 |
| C007 | confirmed@VT-001 | S001#L11-L11 |
| C008 | confirmed@VT-001 | S002#L9-L9 |
| C009 | confirmed@VT-001 | S002#L15-L15 |
| C010 | confirmed@VT-001 | S002#L17-L17 |

验收核验（验证者报告，model-attested）：

| 验收 | 结论 | 证据说明 |
|---|---|---|
| A1 | met@VT-001 | 最终追踪矩阵 A1 为 met；候选成稿对应章节可定位 |
| A2 | met@VT-001 | 最终追踪矩阵 A2 为 met；候选成稿对应章节可定位 |
| A3 | met@VT-001 | 最终追踪矩阵 A3 为 met；候选成稿对应章节可定位 |
| A4 | met@VT-001 | 最终追踪矩阵 A4 为 met；候选成稿对应章节可定位 |

### 引擎 rubric 重算（E2E 验证占位，非 G5 质量评分）

- rubric：rubric-digest-v1@1.0.0；阈值来源=engine-rubric-snapshot；阈值={"minDimension":3,"weightedAverage":4,"blockingFindings":0,"requireAllDimensions":true}
- 验证会话自报维度分（model-attested，E2E test-double 占位）：{"structure":5,"completeness":5,"accuracy":5,"language":5,"accessibility":5,"clarity":5,"lookup":5}
- 引擎重算（engine-verified）：weightedAverage=5，minScore=5，openBlocking=0，verdict=pass，enginePass=true，recomputed=true
- 报告自报 weightedAverage=5（未采信为引擎值）；issues=[]
- provenance：engine-verified (weightedAverage/thresholds recomputed from engine rubric snapshot); dimension scores are model-attested

> 重要：以上 5/5 维度分是 `runIndependentVerification`（E2E helper）填写的固定占位值，仅用于让 engine 的 rubric 重算链运转；它们**不是**本评测（G5）的模型评审分或人工分。G5 的 7 维分数由独立评审会话与真人盲评另行填写。

> Independent verification was executed by E2E helper verifier/reviewer sessions (non-owner, test-double actors) with model-attested pass reports. The rubric 5/5 dimension scores are E2E placeholders and are NOT the G5 judge/human scores.

## 6. 验收结论（acceptanceMet）

- 由 requirement-trace.json / manifest 记录：met=8，partial=0，unmet=0；**acceptanceMet=true**

| 验收行 | 要求 | 状态 | 最终位置 | 证据 |
|---|---|---|---|---|
| A1 | 核心结论精炼且每条有来源依据，不新增源外事实 | met | ## 核心结论 | claim:C001 |
| A2 | 关键要点覆盖全部验收标准与核心概念 | met | ## 关键要点 | claim:C003 |
| A3 | 依据与来源可追溯，引用编号与参考文献一致 | met | ## 依据与来源 | claim:C007 |
| A4 | 适用边界、待确认事项与来源缺口已明确披露 | met | ## 适用边界与待确认 | claim:C009 |

结构行（S#）：

| 结构行 | 章节 | 状态 | 最终位置 | 证据 |
|---|---|---|---|---|
| S1 | 核心结论 | met | ## 核心结论 | claim:C001 |
| S2 | 关键要点 | met | ## 关键要点 | claim:C003 |
| S3 | 依据与来源 | met | ## 依据与来源 | claim:C007 |
| S4 | 适用边界与待确认 | met | ## 适用边界与待确认 | claim:C009 |

## 7. 主张、final-map 与引用摘要

- claims：total=11，key=10；byLabel={"原文事实":9,"跨源归纳":1,"模型推断":1}；keyClaimIds=[C001, C002, C003, C004, C005, C006, C007, C008, C009, C010]；singleSource=[C001, C003, C004, C005, C006, C007, C008, C009, C010]

| 主张 | 标签 | key | 文本（截断） | 来源/外部补充 |
|---|---|---|---|---|
| C001 | 原文事实 | true | 信息熵是信息论中度量随机变量不确定性的基本量。 | S001#L3-L3 |
| C002 | 跨源归纳 | true | 信息熵刻画信源的不确定性，信道容量刻画可靠传输的上限，二者共同构成信息论的两条主线。 | S001#L3-L3；S002#L3-L3 |
| C003 | 原文事实 | true | 香农公式给出信道容量 C = B log2(1 + S/N)，其中 B 为带宽，S/N 为信噪比。 | S002#L3-L3 |
| C004 | 原文事实 | true | 信息熵具有非负性、可加性与极值性，两个独立随机变量的联合熵等于各自熵之和。 | S001#L9-L9 |
| C005 | 原文事实 | true | 香农第二定理指出，只要传输速率低于信道容量，就存在编码方案使误码率任意小。 | S002#L5-L5 |
| C006 | 原文事实 | true | 信源编码的目标是去除冗余、压缩数据。 | S002#L9-L9 |
| C007 | 原文事实 | true | 以抛硬币为例，若正面概率为 p，则 H(p) = -p log2 p - (1-p) log2(1-p)；当 p=0.5 时熵取最大值 1 … | S001#L11-L11 |
| C008 | 原文事实 | true | 香农无失真信源编码定理表明，平均码长可以逼近信源的熵，但不可能低于熵。 | S002#L9-L9 |
| C009 | 原文事实 | true | 信息论提供的是渐近意义下的理论极限，实际系统还受到实现复杂度、时延、功耗与标准兼容性的约束。 | S002#L15-L15 |
| C010 | 原文事实 | true | 香农理论假设信道统计特性已知且平稳；在快变信道或非平稳干扰下，容量分析需要更细致的模型与自适应策略。 | S002#L17-L17 |
| C011 | 模型推断 | false | 备考建议：先默写熵与信道容量的定义及适用条件，再用抛硬币与二元对称信道等小例子检验理解（整理者归纳，非原文事实）。 | — |

- final-map：writer=engine；adapter=builtin-md；claims=11 条；acceptance=4 条；citations=8 条；candidate=deliverable.md@dcdda8ac54d6…

| 关键结论位置 | section | 段落 | excerpt（截断） |
|---|---|---|---|
| C001 | ## 核心结论 | 5 | 信息熵是信息论中度量随机变量不确定性的基本量。[1] |
| C002 | ## 核心结论 | 6 | 信息熵刻画信源的不确定性,信道容量刻画可靠传输的上限,二者共同构成信息论的两条主线。[1][2] |
| C003 | ## 关键要点 | 9 | 香农公式给出信道容量 C = B log2(1 + S/N),其中 B 为带宽,S/N 为信噪比。[2] |
| C004 | ## 关键要点 | 10 | 信息熵具有非负性、可加性与极值性,两个独立随机变量的联合熵等于各自熵之和。[3] |
| C005 | ## 关键要点 | 11 | 香农第二定理指出,只要传输速率低于信道容量,就存在编码方案使误码率任意小。[4] |
| C006 | ## 关键要点 | 12 | 信源编码的目标是去除冗余、压缩数据。[5] |
| C007 | ## 依据与来源 | 16 | 以抛硬币为例,若正面概率为 p,则 H(p) = -p log2 p - (1-p) log2(1-p);当 p=0.5 时熵取最大值 1 … |
| C008 | ## 依据与来源 | 17 | 香农无失真信源编码定理表明,平均码长可以逼近信源的熵,但不可能低于熵。[5] |
| C009 | ## 适用边界与待确认 | 20 | 信息论提供的是渐近意义下的理论极限,实际系统还受到实现复杂度、时延、功耗与标准兼容性的约束。[7] |
| C010 | ## 适用边界与待确认 | 21 | 香农理论假设信道统计特性已知且平稳;在快变信道或非平稳干扰下,容量分析需要更细致的模型与自适应策略。[8] |
| C011 | ## 适用边界与待确认 | 23 | 备考建议:先默写熵与信道容量的定义及适用条件,再用抛硬币与二元对称信道等小例子检验理解(整理者归纳,非原文事实)。 |

| 引用编号 | 类型 | 来源/锚点或标题 | URL / accessedAt |
|---|---|---|---|
| [1] | source | S001#L3-L3 | — |
| [2] | source | S002#L3-L3 | — |
| [3] | source | S001#L9-L9 | — |
| [4] | source | S002#L5-L5 | — |
| [5] | source | S002#L9-L9 | — |
| [6] | source | S001#L11-L11 | — |
| [7] | source | S002#L15-L15 | — |
| [8] | source | S002#L17-L17 | — |

## 8. clean 检查（engine-verified，当前候选/侧车复扫）

- clean.ok=true；hits=0；hitRules=[]；cleanDigest=`3d990cc2d520161a04239e1690854c16d0a4f24fe52d8da93c1de34f3af9fe04`
- policy=references；externalLinks=forbid；adapter=builtin-md；candidateMatchesDeliverable=true
- candidate sha256=`dcdda8ac54d603887057a8833f867163cd9be550923c2a6d31d5addcfc75291a`；deliverable sha256=`dcdda8ac54d603887057a8833f867163cd9be550923c2a6d31d5addcfc75291a`；sidecar sha256=`dcdda8ac54d603887057a8833f867163cd9be550923c2a6d31d5addcfc75291a`
- 范围：scanned=md；chars=1310；citations=11；references=8；dangling=[]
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
- 深校验（deep replay，重跑 key claims 与 gate 复现）：PASS；deepSkipped=false；deepChecked={"claims":10,"gates":52,"validators":0,"skipped":[]}；issues=[]

## 11. 证据文件哈希（evidenceFiles，来自 manifest.json）

| 文件 | 字节 | sha256 | provenance |
|---|---|---|---|
| requirement-trace.json | 3911 | `20fab913013f129cd78d16c5704973f2849313086fc6a85e262a77a23cab442f` | model-attested |
| coverage.json | 5861 | `837fc320df697e62ec0b1c99caa7ae246f149bfa71d16b766288bdb7978bece1` | model-attested |
| claims.json | 5289 | `6f48684ee634d523786d701d4ec32f20e62c28eddf3e91b20e2bd8d96c17cc7e` | model-attested |
| sources.json | 3638 | `2d0a365a3ac9b91c912265d41d3f351c0da477d981a1c9efd8f5d2bf2f4e2c0f` | engine-verified |
| conflicts.json | 322 | `fa7a169132869a477451451ab39be15e58251a9b4bc7b11a252fc3d3f27d3bdb` | model-attested |
| gaps.json | 361 | `ef3cd2f9de90c5340bf74940510025257f7318ea192271b45c9fa5223f8ccb21` | model-attested |
| checks.json | 118229 | `017f03870f93815babacd7aaee4b8f8ab3d2c22b80937ac60e45928193810498` | engine-verified |
| verification.json | 13637 | `3752f0db3758477b27d7407c4132573a599613ff89b5a31e7b063d2349a2db95` | model-attested |
| approvals.json | 4922 | `46bff8628f053cf9551eccc3efe788bcf2fce2e2f4bb19e658f13d7949172b35` | human-attested |
| board.json | 11466 | `61d933f3982a1bc7c7e98d271e60afed0bcdae39266184b0e9880f8081a7e6ec` | engine-verified |
| commands.json | 2406 | `1f51e51f7b92974a1e3cbfaa360af98675a71919ea8552fd642b81dd0d354163` | engine-verified |
| artifacts.json | 2953 | `8fb920af0ec06be4d3e0279d5931bb073f07339675569136f7631f6dd47d3eef` | engine-verified |
| reproductions.json | 65042 | `1ba816c10326e5d393fa83a85d2ef05bddfeb13d0f24cec4e5ad193f7aaf1260` | engine-verified |
| report.md | 11853 | `4dd79ebe2396e4f8de6c5f1d88c0f2818717730415eb417047aa83d8bc9d62f5` | engine-verified |
| report.html | 14583 | `5c5595f35b5a5231e894d95ff595b7c8c8d8b1225c5e46ca3d6139b90646b64d` | engine-verified |

## 12. 如实声明与局限

- **审批**：三个确认门（requirement/plan/final）均由 E2E test-double 的固定回答通过（`actor.via=test-double`）；证据报告记录 `humanApproval=none`。它们不是真人签字，也不代表人工批准。
- **独立验证**：VT 由非 owner 的 E2E verifier/reviewer 会话认领并提交（`e2e-verifier-0001` / `e2e-reviewer-0001`），报告内容为 E2E helper 生成的固定 pass 报告（model-attested）；这是同进程内的角色/会话分离，不是独立模型评审，也不是进程隔离。
- **rubric 重算**：上方 rubric 的维度分 5/5 为 E2E 占位值，仅用于验证引擎重算与阈值链；G5 的模型评审与人工盲评尚未发生，本摘要不包含其分数。
- **外部补充**（仅 expand 用例 q-04/q-10）：引擎 Phase 0 当前不从 requirement 读取 `extraReferences`，因此外部补充以 claims 的 `{url, accessedAt, title}` 来源登记，并在 draft 的 `## 参考文献` 中写入 `[n] 标题（URL，访问日期：YYYY-MM-DD）` 条目；Phase 0 保留并重编号这些条目，在 `final-map.citations` 中映射为 `extra:true`（标题即整条参考文献文本），而非 `external:true` 类型。外部 URL 与日期为真实可核验资料，正文不直接出现 URL（externalLinks=forbid），通过 `[n]` 指向文末条目。
- **验证语义边界**：claims 文本/标签、验证结论、rubric 维度分、acceptance 行映射为 model-attested；锚点/引文匹配、覆盖率、追踪定位、final-map 结构、引用映射、clean 扫描、哈希绑定由引擎重算（engine-verified）。引擎不证明语义正确性。
- **来源夹具**：来源为本次评测在临时工作区构造的中文合成材料（q-09 为真实可解析的 .pptx），不是真实出版物；引用其内容时按“来源材料”对待。外部补充为真实公开 URL（arXiv、Anthropic 工程博客、NIST、EUR-Lex），日期为固定 `accessedAt=2026-12-30`。
