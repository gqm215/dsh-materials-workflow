# 证明摘要（proof-summary）— q-09-ppt2book-faithful-md

> 本摘要由 `harness/quality/generate-artifacts.mjs` 从本次真实运行冻结的机器数据整理：`evidence/<runId>/*.json`、`_dsh/runs/<runId>/50_final/final-map.json`、`render.json`、`traceability.json`、`.workflow/requirement.json`、`20_corpus/claims.jsonl`、`ledger/coverage.json`。不含手写结论，也不含 G5 质量评分（模型评审与人工盲评另填）。

## 0. 运行身份

| 项 | 值 |
|---|---|
| caseId | `q-09-ppt2book-faithful-md` |
| title | 信息安全导论：从密码学到访问控制 |
| runId | `ppt2book-20261230-5f27` |
| preset / workflow | ppt2book@0.2.0 / faithful-reconstruct@0.2.0 |
| mode / format | faithful / md（deliverable.md） |
| citationPolicy / externalLinks | none / forbid |
| depth / granularity | standard / detailed |
| minChars / minBytes | 3000 去空白字符 / 4096 字节 |
| commit | `c4f9b83b22f130b440896cebe52b359a4382a48c` |
| generatedAt（证据构建时间） | 2026-12-30T07:35:09.261Z |
| humanApproval（证据记录） | `none`（见下方审批说明） |

### 审批记录（真实记录，如实披露 test-double）

| 审批 | 阶段 | gate | 决定 | decidedBy | via | 主体哈希 |
|---|---|---|---|---|---|---|
| APR-0001 | confirm-requirement | requirement | approve | human | test-double | `4e367e9e5848a1a7…` |
| APR-0002 | confirm-plan | plan | approve | human | test-double | `28b97312d5a14f13…` |
| APR-0003 | approval | final | approve | human | test-double | `fcdbdb35da09230c…` |

> All gate approvals were supplied by the E2E test-double (approveAnswer -> actor.via="test-double"). They are NOT real human signoffs; the evidence report records humanApproval=none.

## 1. 交付物与归档绑定

- 发布路径：`deliverables/ppt2book-20261230-5f27/deliverable.md`（10572 字节，md），sha256 = `dab6dbe71b68329e8f1396057bfce463d59a3188c150f75ccd4a0fb8a2c6a81a`
- 归档副本：`harness/quality/artifacts/v0.2.0/q-09-ppt2book-faithful-md/artifact.md`，sha256 = `dab6dbe71b68329e8f1396057bfce463d59a3188c150f75ccd4a0fb8a2c6a81a`
- 候选与交付物字节一致（engine-verified）：candidateMatchesDeliverable = true
- 渲染：adapter=builtin-md；tool=builtin-md；writer=engine；draftSha256=`6da9aaebdb7bdaf86afdc1d11e6c9bd3c232dd307682f78dc08b3be500759e46`
- candidate sha256 = `dab6dbe71b68329e8f1396057bfce463d59a3188c150f75ccd4a0fb8a2c6a81a`；render.json finalMap.sha256 = `b241337e3d0dd5a292e21811c7790a6c4f230b78cef3facd056604e5dfe98438`

## 2. 来源清单与哈希（engine-verified）

- manifest sha256：声明 `f20ba5d7e8c61f083d6e9941b891eaf843cbf7b5e1bb5c1cb9c5f8a726bea71a` / 实际 `f20ba5d7e8c61f083d6e9941b891eaf843cbf7b5e1bb5c1cb9c5f8a726bea71a`；extraction index sha256：`dbe3bc80e8402228a29776fc49e6c2d584cecd3c4bbe4c6ad7807da820848b40`
- authority：order=[S001]，rule=earlier-wins

| 来源 | 路径 | 字节 | sha256 | extractor | status | blocks | images |
|---|---|---|---|---|---|---|---|
| S001 | `sources/deck.pptx` | 5313 | `420f7b3ebf2f48dd2972780fd158c0878369dab69fdb3104518733d49d691314` | builtin-pptx | ok | 9 | 3 |

## 3. 覆盖账本与缺口

- 统计：total=7，used=7，cited=0，pending=0，uncertain=0，failed=0，excluded=0，covered=7
- 缺口：open=0，accepted=0，resolved=0
- 缺口明细：无（0 条）。

| 单元 | 类型 | 标签 | 来源/锚点 | 状态 | 引用/排除理由 |
|---|---|---|---|---|---|
| SRC-001 | file | deck.pptx | S001 | used | refs: C001 |
| SL-001 | slide | 第 1 章 课程导论 | S001#slide.1 | used | refs: C001 |
| SL-002 | slide | 第 2 章 核心方法 | S001#slide.2 | used | refs: C001 |
| SL-003 | slide | 第 3 章 实践与总结 | S001#slide.3 | used | refs: C001 |
| IMG-001 | image | CIA 三要素关系示意图 | S001#slide.1.img.1 | used | refs: C001 |
| IMG-002 | image | 对称密码与公钥密码的密钥使用方式对比图 | S001#slide.2.img.1 | used | refs: C001 |
| IMG-003 | image | 混合加密与访问控制实践流程图 | S001#slide.3.img.1 | used | refs: C001 |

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
| C001 | confirmed@VT-001 | S001#slide.1 |
| C002 | confirmed@VT-001 | S001#slide.1 |
| C003 | confirmed@VT-001 | S001#slide.2 |
| C004 | confirmed@VT-001 | S001#slide.2 |
| C005 | confirmed@VT-001 | S001#slide.2 |
| C006 | confirmed@VT-001 | S001#slide.3 |
| C007 | confirmed@VT-001 | S001#slide.3 |
| C008 | confirmed@VT-001 | S001#slide.3 |

验收核验（验证者报告，model-attested）：

| 验收 | 结论 | 证据说明 |
|---|---|---|
| A1 | met@VT-001 | 最终追踪矩阵 A1 为 met；候选成稿对应章节可定位 |
| A2 | met@VT-001 | 最终追踪矩阵 A2 为 met；候选成稿对应章节可定位 |
| A3 | met@VT-001 | 最终追踪矩阵 A3 为 met；候选成稿对应章节可定位 |
| A4 | met@VT-001 | 最终追踪矩阵 A4 为 met；候选成稿对应章节可定位 |

### 引擎 rubric 重算（E2E 验证占位，非 G5 质量评分）

- rubric：rubric-textbook-v1@1.0.0；阈值来源=engine-rubric-snapshot；阈值={"minDimension":3,"weightedAverage":3.8,"blockingFindings":0,"requireAllDimensions":true}
- 验证会话自报维度分（model-attested，E2E test-double 占位）：{"structure":5,"completeness":5,"accuracy":5,"language":5,"accessibility":5,"clarity":5,"lookup":5}
- 引擎重算（engine-verified）：weightedAverage=5，minScore=5，openBlocking=0，verdict=pass，enginePass=true，recomputed=true
- 报告自报 weightedAverage=5（未采信为引擎值）；issues=[]
- provenance：engine-verified (weightedAverage/thresholds recomputed from engine rubric snapshot); dimension scores are model-attested

> 重要：以上 5/5 维度分是 `runIndependentVerification`（E2E helper）填写的固定占位值，仅用于让 engine 的 rubric 重算链运转；它们**不是**本评测（G5）的模型评审分或人工分。G5 的 7 维分数由独立评审会话与真人盲评另行填写。

> Independent verification was executed by E2E helper verifier/reviewer sessions (non-owner, test-double actors) with model-attested pass reports. The rubric 5/5 dimension scores are E2E placeholders and are NOT the G5 judge/human scores.

## 6. 验收结论（acceptanceMet）

- 由 requirement-trace.json / manifest 记录：met=7，partial=0，unmet=0；**acceptanceMet=true**

| 验收行 | 要求 | 状态 | 最终位置 | 证据 |
|---|---|---|---|---|
| A1 | 教材章节与幻灯片结构一一对应，每张幻灯片有归属或列入缺口 | met | ## 第 1 章 课程导论 | claim:C001 |
| A2 | 原文内容忠实重建，无源外事实、无内部标记与引用痕迹 | met | ## 第 2 章 核心方法 | claim:C003 |
| A3 | 图片全部按 imageMode 放置并与原幻灯片对应，原图保留对照 | met | ## 第 1 章 课程导论 | claim:C001 |
| A4 | 成稿满足最小长度/字节要求，PDF 文本层可读 | met | ## 第 3 章 实践与总结 | claim:C006 |

结构行（S#）：

| 结构行 | 章节 | 状态 | 最终位置 | 证据 |
|---|---|---|---|---|
| S1 | 第 1 章 课程导论 | met | ## 第 1 章 课程导论 | claim:C001 |
| S2 | 第 2 章 核心方法 | met | ## 第 2 章 核心方法 | claim:C003 |
| S3 | 第 3 章 实践与总结 | met | ## 第 3 章 实践与总结 | claim:C006 |

### 6.1 幻灯片大纲与图片归属（faithful-reconstruct / imageMode）

| 大纲章节 | 标题 | slideNos | sourceRefs |
|---|---|---|---|
| S1 | 第 1 章 课程导论 | 1 | S001#slide.1, S001#slide.1.img.1 |
| S2 | 第 2 章 核心方法 | 2 | S001#slide.2, S001#slide.2.img.1 |
| S3 | 第 3 章 实践与总结 | 3 | S001#slide.3, S001#slide.3.img.1 |
- unplaced：[]

| 图片单元 | slideNo | imageIndex | 章节/顺序 | mode | asset path | asset sha256 | original sha256 | 注释 |
|---|---|---|---|---|---|---|---|---|
| IMG-001 | 1 | 0 | S1/0 | original | `extraction/S001/images/73cb5546.png` | `73cb55462d50366d…` | `73cb55462d50366d…` | CIA 三要素关系示意图（第 1 页原图） |
| IMG-002 | 2 | 0 | S2/0 | original | `extraction/S001/images/51275794.png` | `51275794cc9b2bf6…` | `51275794cc9b2bf6…` | 对称密码与公钥密码的密钥使用方式对比图（第 2 页原图） |
| IMG-003 | 3 | 0 | S3/0 | original | `extraction/S001/images/5c2e4bbf.png` | `5c2e4bbf22e49145…` | `5c2e4bbf22e49145…` | 混合加密与访问控制实践流程图（第 3 页原图） |
- image-map unplaced：[]；每图 asset.sha256 == original.sha256 = true

## 7. 主张、final-map 与引用摘要

- claims：total=8，key=8；byLabel={"原文事实":8}；keyClaimIds=[C001, C002, C003, C004, C005, C006, C007, C008]；singleSource=[C001, C002, C003, C004, C005, C006, C007, C008]

| 主张 | 标签 | key | 文本（截断） | 来源/外部补充 |
|---|---|---|---|---|
| C001 | 原文事实 | true | 信息安全的核心目标是保护信息的机密性、完整性与可用性，通常概括为 CIA 三要素。 | S001#slide.1 |
| C002 | 原文事实 | true | 安全设计应遵循最小权限、纵深防御与默认安全等原则，把安全贯穿于系统全生命周期。 | S001#slide.1 |
| C003 | 原文事实 | true | 对称密码使用同一密钥完成加密与解密，AES 是当前广泛使用的分组密码标准，支持 128、192 与 256 位密钥。 | S001#slide.2 |
| C004 | 原文事实 | true | RSA 基于大整数分解困难问题，椭圆曲线密码基于椭圆曲线离散对数困难问题。 | S001#slide.2 |
| C005 | 原文事实 | true | 密码学哈希函数用于完整性校验与签名，要求抗原像、抗第二原像与抗碰撞；HMAC 使用共享密钥提供消息认证。 | S001#slide.2 |
| C006 | 原文事实 | true | 实际协议通常采用混合加密：用公钥密码协商或封装对称会话密钥，再用对称密码加密数据，兼顾密钥分发与性能。 | S001#slide.3 |
| C007 | 原文事实 | true | 身份认证与访问控制共同决定“谁可以做什么”；访问控制模型包括自主访问控制、强制访问控制与基于角色的访问控制。 | S001#slide.3 |
| C008 | 原文事实 | true | 安全实践需要持续更新与审计：及时修补漏洞、管理密钥与证书、记录关键操作日志，并定期开展风险评估与应急演练。 | S001#slide.3 |

- final-map：writer=engine；adapter=builtin-md；claims=8 条；acceptance=4 条；citations=0 条；candidate=deliverable.md@dab6dbe71b68…

| 关键结论位置 | section | 段落 | excerpt（截断） |
|---|---|---|---|
| C001 | ## 第 1 章 课程导论 | 7 | 信息安全的核心目标是保护信息的机密性、完整性与可用性,通常概括为 CIA 三要素。 |
| C002 | ## 第 1 章 课程导论 | 11 | 安全设计应遵循最小权限、纵深防御与默认安全等原则,把安全贯穿于系统全生命周期。 |
| C003 | ## 第 2 章 核心方法 | 18 | 对称密码使用同一密钥完成加密与解密,AES 是当前广泛使用的分组密码标准,支持 128、192 与 256 位密钥。 |
| C004 | ## 第 2 章 核心方法 | 22 | RSA 基于大整数分解困难问题,椭圆曲线密码基于椭圆曲线离散对数困难问题。 |
| C005 | ## 第 2 章 核心方法 | 24 | 密码学哈希函数用于完整性校验与签名,要求抗原像、抗第二原像与抗碰撞;HMAC 使用共享密钥提供消息认证。 |
| C006 | ## 第 3 章 实践与总结 | 32 | 实际协议通常采用混合加密:用公钥密码协商或封装对称会话密钥,再用对称密码加密数据,兼顾密钥分发与性能。 |
| C007 | ## 第 3 章 实践与总结 | 36 | 身份认证与访问控制共同决定“谁可以做什么”;访问控制模型包括自主访问控制、强制访问控制与基于角色的访问控制。 |
| C008 | ## 第 3 章 实践与总结 | 39 | 安全实践需要持续更新与审计:及时修补漏洞、管理密钥与证书、记录关键操作日志,并定期开展风险评估与应急演练。 |

- 引用映射：无（citationPolicy=none 或未使用来源引用标记）。

## 8. clean 检查（engine-verified，当前候选/侧车复扫）

- clean.ok=true；hits=0；hitRules=[]；cleanDigest=`e9ed4c52072cda888302cf544321c7ddcd6f46f4a8f0eac84f618de16c8a6a2b`
- policy=none；externalLinks=forbid；adapter=builtin-md；candidateMatchesDeliverable=true
- candidate sha256=`dab6dbe71b68329e8f1396057bfce463d59a3188c150f75ccd4a0fb8a2c6a81a`；deliverable sha256=`dab6dbe71b68329e8f1396057bfce463d59a3188c150f75ccd4a0fb8a2c6a81a`；sidecar sha256=`dab6dbe71b68329e8f1396057bfce463d59a3188c150f75ccd4a0fb8a2c6a81a`
- 范围：scanned=md；chars=3840；citations=0；references=0；dangling=[]
- failures=[]

## 9. 阶段与检查链（engine-verified 检查结果）

| 阶段 | 类型 | 状态 | 尝试 | 结果 | 通过/失败的检查 |
|---|---|---|---|---|---|
| intake | builtin-intake | done | 1 | passed | 0/0 |
| confirm-requirement | approval | done | 1 | passed | 0/0 |
| extract-outline | work | done | 1 | passed | 6/6 |
| plan | work | done | 1 | passed | 5/5 |
| confirm-plan | approval | done | 1 | passed | 0/0 |
| write | work | done | 1 | passed | 14/14 |
| render | render | done | 1 | passed | 18/18 |
| verify | verify | done | 1 | passed | 6/6 |
| approval | approval | done | 1 | passed | 0/0 |
| publish | builtin-publish | done | 1 | passed | 2/2 |

WBS / 验证任务板：

| 任务 | kind | role | 标题 | 状态 | taskDef | 会话 |
|---|---|---|---|---|---|---|
| T-0001 | write | producer | 按幻灯片大纲撰写教材正文 | done | — | e2e-owner-0001 |
| VT-001 | verify | verifier | 幻灯片忠实重建与图文归属审计 | done | critical-audit | e2e-verifier-0001 |
| VT-002 | verify | reviewer | 教材成稿质量 rubric 评审 | done | rubric-review | e2e-reviewer-0001 |

## 10. evidence verify 结果

- 浅校验（shallow）：PASS；issues=[]
- 深校验（deep replay，重跑 key claims 与 gate 复现）：PASS；deepSkipped=false；deepChecked={"claims":8,"gates":51,"validators":0,"skipped":[]}；issues=[]

## 11. 证据文件哈希（evidenceFiles，来自 manifest.json）

| 文件 | 字节 | sha256 | provenance |
|---|---|---|---|
| requirement-trace.json | 3709 | `144b3f49e7286a5008bd677e78067334b822cf7cfb6f0d47f96933f045c9a007` | model-attested |
| coverage.json | 6082 | `0f1eb754c37496c6eed0ee59c32eba270a0597e1c6539a2f0adbd143cac9a294` | model-attested |
| claims.json | 4650 | `106f59491c940a3355c72dccd15471dbc95dee0268e10696e7881a17514481d6` | model-attested |
| sources.json | 3098 | `d4f759a0990249bee1e606867ea9e48080762d55e786604e924d9ab080250eee` | engine-verified |
| conflicts.json | 319 | `500cfc67104dd1afe7e6bc7c34d7cb9ef0fdb3ff6d17d6f24e89d6f0e2c1863c` | model-attested |
| gaps.json | 358 | `53706d6b6d58d559d73261eebf3497674365de7ffb8d0c36c872c9e9abbe46f2` | model-attested |
| checks.json | 115186 | `4aa71969b6d8f0dcb84b19ddc976038abe02417c49636ad1e09707ac4f26b263` | engine-verified |
| verification.json | 12922 | `d2b4aa95565b2968bd50644f70660cd54497f481d7d9d32774c2b114249c8db8` | model-attested |
| approvals.json | 4952 | `3b9063d7e8e6732331124b66c9459744ffff67fb9247cd4775509416a38b97c4` | human-attested |
| board.json | 11083 | `618bc0a03c0e16da7af954dffbef04cde8e64319e49793f195f0b1280ce8c61d` | engine-verified |
| commands.json | 2292 | `995c87d764c524ff8968b55a10a6f5d893ffeaa7020ee2d92be577da751e05d7` | engine-verified |
| artifacts.json | 2875 | `9a2431a0e0beb7bab45a617dd7c78d37e09ddd8964aa3cbcd78ba06148feaa7f` | engine-verified |
| reproductions.json | 62216 | `bbb7be22f1f4b9ed30bb45f2f35ae5da086f7915db3a5de458a6dd8c6b0bd2d2` | engine-verified |
| report.md | 11763 | `563a272752f326c30a3275c2458ef0651023be5fcbc7fca121244685fb8e9c58` | engine-verified |
| report.html | 14430 | `814cfd6ba17b5976763eb910f72871352c1185dc3c8db964646180a5094593a4` | engine-verified |

## 12. 如实声明与局限

- **审批**：三个确认门（requirement/plan/final）均由 E2E test-double 的固定回答通过（`actor.via=test-double`）；证据报告记录 `humanApproval=none`。它们不是真人签字，也不代表人工批准。
- **独立验证**：VT 由非 owner 的 E2E verifier/reviewer 会话认领并提交（`e2e-verifier-0001` / `e2e-reviewer-0001`），报告内容为 E2E helper 生成的固定 pass 报告（model-attested）；这是同进程内的角色/会话分离，不是独立模型评审，也不是进程隔离。
- **rubric 重算**：上方 rubric 的维度分 5/5 为 E2E 占位值，仅用于验证引擎重算与阈值链；G5 的模型评审与人工盲评尚未发生，本摘要不包含其分数。
- **外部补充**（仅 expand 用例 q-04/q-10）：引擎 Phase 0 当前不从 requirement 读取 `extraReferences`，因此外部补充以 claims 的 `{url, accessedAt, title}` 来源登记，并在 draft 的 `## 参考文献` 中写入 `[n] 标题（URL，访问日期：YYYY-MM-DD）` 条目；Phase 0 保留并重编号这些条目，在 `final-map.citations` 中映射为 `extra:true`（标题即整条参考文献文本），而非 `external:true` 类型。外部 URL 与日期为真实可核验资料，正文不直接出现 URL（externalLinks=forbid），通过 `[n]` 指向文末条目。
- **验证语义边界**：claims 文本/标签、验证结论、rubric 维度分、acceptance 行映射为 model-attested；锚点/引文匹配、覆盖率、追踪定位、final-map 结构、引用映射、clean 扫描、哈希绑定由引擎重算（engine-verified）。引擎不证明语义正确性。
- **来源夹具**：来源为本次评测在临时工作区构造的中文合成材料（q-09 为真实可解析的 .pptx），不是真实出版物；引用其内容时按“来源材料”对待。外部补充为真实公开 URL（arXiv、Anthropic 工程博客、NIST、EUR-Lex），日期为固定 `accessedAt=2026-12-30`。
- **q-09 图片呈现限制（如实披露）**：按用例要求走 `--format md` 内置 Markdown 退路；渲染器明确不支持图片语法/原始 HTML，故 deliverable.md 正文不内嵌位图，仅以文字说明图片归属（第 1/2/3 章 ↔ slide 1/2/3）。3 张原图按 imageMode=original 记录在 image-map（asset.sha256 == original.sha256，全部 placed、unplaced=[]），并归档到 `assets/`（`assets/73cb5546.png` sha256 `73cb55462d50…`；`assets/51275794.png` sha256 `51275794cc9b…`；`assets/5c2e4bbf.png` sha256 `5c2e4bbf22e4…`）。验收 A3 的 met 指图片放置台账与原始资产哈希校验通过，**不表示 deliverable.md 视觉内嵌图片**；PDF/LaTeX 路径由 G6 覆盖。
