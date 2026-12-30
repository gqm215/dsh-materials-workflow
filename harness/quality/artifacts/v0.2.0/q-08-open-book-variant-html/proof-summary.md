# 证明摘要（proof-summary）— q-08-open-book-variant-html

> 本摘要由 `harness/quality/generate-artifacts.mjs` 从本次真实运行冻结的机器数据整理：`evidence/<runId>/*.json`、`_dsh/runs/<runId>/50_final/final-map.json`、`render.json`、`traceability.json`、`.workflow/requirement.json`、`20_corpus/claims.jsonl`、`ledger/coverage.json`。不含手写结论，也不含 G5 质量评分（模型评审与人工盲评另填）。

## 0. 运行身份

| 项 | 值 |
|---|---|
| caseId | `q-08-open-book-variant-html` |
| title | 应用密码学开卷资料（选择与判断专项） |
| runId | `open-book-20261230-0377` |
| preset / workflow | open-book@0.2.0 / review-guide@0.2.0 |
| mode / format | synthesize / html（deliverable.html） |
| citationPolicy / externalLinks | none / allow |
| depth / granularity | standard / detailed |
| minChars / minBytes | 3000 去空白字符 / 4096 字节 |
| commit | `c4f9b83b22f130b440896cebe52b359a4382a48c` |
| generatedAt（证据构建时间） | 2026-12-30T07:26:24.537Z |
| humanApproval（证据记录） | `none`（见下方审批说明） |

### 审批记录（真实记录，如实披露 test-double）

| 审批 | 阶段 | gate | 决定 | decidedBy | via | 主体哈希 |
|---|---|---|---|---|---|---|
| APR-0001 | confirm-requirement | requirement | approve | human | test-double | `7f3aec915950557b…` |
| APR-0002 | confirm-plan | plan | approve | human | test-double | `8b61c90d562b0212…` |
| APR-0003 | approval | final | approve | human | test-double | `2824803926d91aa9…` |

> All gate approvals were supplied by the E2E test-double (approveAnswer -> actor.via="test-double"). They are NOT real human signoffs; the evidence report records humanApproval=none.

## 1. 交付物与归档绑定

- 发布路径：`deliverables/open-book-20261230-0377/deliverable.html`（12388 字节，html），sha256 = `711677a82bf6d3e68be65efe20c25d16b525bcc82f238e21083d94f95faf7c5c`
- 归档副本：`harness/quality/artifacts/v0.2.0/q-08-open-book-variant-html/artifact.html`，sha256 = `711677a82bf6d3e68be65efe20c25d16b525bcc82f238e21083d94f95faf7c5c`
- 候选与交付物字节一致（engine-verified）：candidateMatchesDeliverable = true
- 渲染：adapter=builtin-html；tool=builtin-html；writer=engine；draftSha256=`7388ab78af66c16ec86bcc5a1bd317300822c78c5e34842fa50e40e47b0c2854`
- candidate sha256 = `711677a82bf6d3e68be65efe20c25d16b525bcc82f238e21083d94f95faf7c5c`；render.json finalMap.sha256 = `db27463ae1c737c9be26b60a8c20c5544d777773dffc24e50c5bb9ca467f9be6`

## 2. 来源清单与哈希（engine-verified）

- manifest sha256：声明 `aca79c5b57f69dcefa8d9e622db390ff5ae25c6e294e252745634f9002982e5d` / 实际 `aca79c5b57f69dcefa8d9e622db390ff5ae25c6e294e252745634f9002982e5d`；extraction index sha256：`b3599dc04081b2f2a64b5ccf46cef5be0dd23509978bca918ad1e4feba165830`
- authority：order=[S001]，rule=earlier-wins

| 来源 | 路径 | 字节 | sha256 | extractor | status | blocks | images |
|---|---|---|---|---|---|---|---|
| S001 | `sources/01-crypto-openbook.md` | 5707 | `706495cc96d72521454fe0dfafa32b9df7cec20e52f18603aba4710f2f195fec` | builtin-text | ok | 24 | 0 |

## 3. 覆盖账本与缺口

- 统计：total=12，used=10，cited=0，pending=0，uncertain=0，failed=0，excluded=2，covered=10
- 缺口：open=0，accepted=0，resolved=0
- 缺口明细：无（0 条）。

| 单元 | 类型 | 标签 | 来源/锚点 | 状态 | 引用/排除理由 |
|---|---|---|---|---|---|
| SRC-001 | file | 01-crypto-openbook.md | S001 | used | refs: C001 |
| SEC-001 | section | 密码学基本目标与威胁模型 | S001#L1-L1 | used | refs: C001 |
| SEC-002 | section | 对称密码：分组密码与流密码 | S001#L7-L7 | used | refs: C001 |
| SEC-003 | section | 公钥密码：RSA 与椭圆曲线 | S001#L15-L15 | used | refs: C001 |
| SEC-004 | section | 哈希函数、MAC 与数字签名 | S001#L23-L23 | used | refs: C001 |
| SEC-005 | section | 密钥交换与公钥基础设施 | S001#L31-L31 | used | refs: C001 |
| SEC-006 | section | 典型题型与答题要点 | S001#L37-L37 | used | refs: C001 |
| Q-001 | question | 选择题 1：下列关于 AES 的说法正确的是（ ）。A. AES 是非对称密码算… | S001#L39-L39 | used | refs: C001 |
| Q-002 | question | 填空题 1：分组密码的 ____ 模式对相同明文块产生相同密文块，容易泄露明文结… | S001#L41-L41 | excluded | excluded: out-of-scope（authority=rule） |
| Q-003 | question | 判断题 1：HMAC 可以提供不可否认性。答案：错误。解析：HMAC 使用双方共… | S001#L43-L43 | used | refs: C001 |
| Q-004 | question | 简答题 1：简述为什么实际协议常采用“公钥密码 + 对称密码”的混合加密。答案要… | S001#L45-L45 | excluded | excluded: out-of-scope（authority=rule） |
| Q-005 | question | 选择题 2：RSA 的安全性主要基于以下哪个困难问题？（ ）A. 离散对数问题 … | S001#L47-L47 | used | refs: C001 |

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
| C002 | confirmed@VT-001 | S001#L9-L9 |
| C003 | confirmed@VT-001 | S001#L11-L11 |
| C004 | confirmed@VT-001 | S001#L17-L17 |
| C005 | confirmed@VT-001 | S001#L19-L19 |
| C006 | confirmed@VT-001 | S001#L25-L25 |
| C007 | confirmed@VT-001 | S001#L27-L27 |
| C008 | confirmed@VT-001 | S001#L29-L29 |
| C009 | confirmed@VT-001 | S001#L21-L21 |
| C010 | confirmed@VT-001 | S001#L39-L39 |
| C011 | confirmed@VT-001 | S001#L43-L43 |
| C012 | confirmed@VT-001 | S001#L39-L39 |
| C013 | confirmed@VT-001 | S001#L47-L47 |
| C014 | confirmed@VT-001 | S001#L43-L43 |
| C015 | confirmed@VT-001 | S001#L39-L39 |
| C016 | confirmed@VT-001 | S001#L27-L27 |

验收核验（验证者报告，model-attested）：

| 验收 | 结论 | 证据说明 |
|---|---|---|
| A1 | met@VT-001 | 最终追踪矩阵 A1 为 met；候选成稿对应章节可定位 |
| A2 | met@VT-001 | 最终追踪矩阵 A2 为 met；候选成稿对应章节可定位 |
| A3 | met@VT-001 | 最终追踪矩阵 A3 为 met；候选成稿对应章节可定位 |
| A4 | met@VT-001 | 最终追踪矩阵 A4 为 met；候选成稿对应章节可定位 |

### 引擎 rubric 重算（E2E 验证占位，非 G5 质量评分）

- rubric：rubric-openbook-v1@1.0.0；阈值来源=engine-rubric-snapshot；阈值={"minDimension":3,"weightedAverage":4,"blockingFindings":0,"requireAllDimensions":true}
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
| A1 | 按 questionTypes 覆盖全部题型并给出答题模板 | met | ## 分题型答题模板 | claim:C010 |
| A2 | 目录/速查可快速定位全部核心概念与公式（易查性） | met | ## 知识地图与目录 | claim:C001 |
| A3 | 例题与自测题附答案和解析且正确 | met | ## 典型例题与解析 | claim:C012 |
| A4 | 严格按目录结构组织，无内部标记与引用痕迹 | met | ## 开卷自测与答案 | claim:C015 |

结构行（S#）：

| 结构行 | 章节 | 状态 | 最终位置 | 证据 |
|---|---|---|---|---|
| S1 | 知识地图与目录 | met | ## 知识地图与目录 | claim:C001 |
| S2 | 分题型答题模板 | met | ## 分题型答题模板 | claim:C010 |
| S3 | 典型例题与解析 | met | ## 典型例题与解析 | claim:C012 |
| S4 | 开卷自测与答案 | met | ## 开卷自测与答案 | claim:C015 |

## 7. 主张、final-map 与引用摘要

- claims：total=17，key=16；byLabel={"原文事实":16,"模型推断":1}；keyClaimIds=[C001, C002, C003, C004, C005, C006, C007, C008, C009, C010, C011, C012, C013, C014, C015, C016]；singleSource=[C001, C002, C003, C004, C005, C006, C007, C008, C009, C010, C011, C012, C013, C014, C015, C016]

| 主张 | 标签 | key | 文本（截断） | 来源/外部补充 |
|---|---|---|---|---|
| C001 | 原文事实 | true | 密码学的基本目标包括机密性、完整性、身份认证与不可否认性。 | S001#L3-L3 |
| C002 | 原文事实 | true | AES 支持 128、192 与 256 位密钥，是目前广泛使用的分组密码标准。 | S001#L9-L9 |
| C003 | 原文事实 | true | ECB 模式对相同明文块产生相同密文块，会泄露明文结构，不应单独使用。 | S001#L11-L11 |
| C004 | 原文事实 | true | RSA 的安全性基于大整数分解困难问题，加密为 c ≡ m^e (mod n)，解密为 m ≡ c^d (mod n)。 | S001#L17-L17 |
| C005 | 原文事实 | true | 在相同安全强度下，ECC 的密钥长度与计算开销通常小于 RSA。 | S001#L19-L19 |
| C006 | 原文事实 | true | MD5 与 SHA-1 已因碰撞攻击不适合安全用途。 | S001#L25-L25 |
| C007 | 原文事实 | true | MAC 不能提供不可否认性，因为双方共享同一密钥。 | S001#L27-L27 |
| C008 | 原文事实 | true | 数字签名使用私钥生成签名、公钥验证签名，可提供完整性、身份认证与不可否认性。 | S001#L29-L29 |
| C009 | 原文事实 | true | 实际协议常采用混合加密：用公钥密码协商或封装对称会话密钥，再用对称密码加密大量数据。 | S001#L21-L21 |
| C010 | 原文事实 | true | 选择题 1 的正确答案是 B：AES 是对称分组密码，支持 128、192、256 位密钥，ECB 模式会泄露相同明文块的结构。 | S001#L39-L39 |
| C011 | 原文事实 | true | 判断题 1 的答案是错误：HMAC 使用双方共享密钥，任何一方都能生成标签，因此不能提供不可否认性。 | S001#L43-L43 |
| C012 | 原文事实 | true | 例题：下列关于 AES 的说法正确的是（ B ）。AES 是对称分组密码，支持 128、192、256 位密钥；ECB 模式会泄露相同明文块… | S001#L39-L39 |
| C013 | 原文事实 | true | 例题：RSA 的安全性主要基于大整数分解问题（ B ）。 | S001#L47-L47 |
| C014 | 原文事实 | true | 例题：HMAC 不能提供不可否认性，因为双方共享同一密钥，任何一方都能生成标签。 | S001#L43-L43 |
| C015 | 原文事实 | true | 自测选择题：AES 是对称分组密码，ECB 模式会泄露相同明文块的结构，不宜单独使用。 | S001#L39-L39 |
| C016 | 原文事实 | true | 自测判断题：MAC 使用共享密钥，不能提供不可否认性。 | S001#L27-L27 |
| C017 | 模型推断 | false | 开卷答题建议：选择题先排除绝对化选项，判断题先找方向混淆（整理者建议）。 | — |

- final-map：writer=engine；adapter=builtin-html；claims=17 条；acceptance=4 条；citations=0 条；candidate=deliverable.html@711677a82bf6…

| 关键结论位置 | section | 段落 | excerpt（截断） |
|---|---|---|---|
| C001 | ## 知识地图与目录 | 8 | 密码学的基本目标包括机密性、完整性、身份认证与不可否认性。 |
| C002 | ## 知识地图与目录 | 12 | AES 支持 128、192 与 256 位密钥,是目前广泛使用的分组密码标准。 |
| C003 | ## 知识地图与目录 | 13 | ECB 模式对相同明文块产生相同密文块,会泄露明文结构,不应单独使用。 |
| C004 | ## 知识地图与目录 | 14 | RSA 的安全性基于大整数分解困难问题,加密为 c ≡ m^e (mod n),解密为 m ≡ c^d (mod n)。 |
| C005 | ## 知识地图与目录 | 15 | 在相同安全强度下,ECC 的密钥长度与计算开销通常小于 RSA。 |
| C006 | ## 知识地图与目录 | 16 | MD5 与 SHA-1 已因碰撞攻击不适合安全用途。 |
| C007 | ## 知识地图与目录 | 17 | MAC 不能提供不可否认性,因为双方共享同一密钥。 |
| C008 | ## 知识地图与目录 | 18 | 数字签名使用私钥生成签名、公钥验证签名,可提供完整性、身份认证与不可否认性。 |
| C009 | ## 知识地图与目录 | 19 | 实际协议常采用混合加密:用公钥密码协商或封装对称会话密钥,再用对称密码加密大量数据。 |
| C017 | ## 知识地图与目录 | 22 | 开卷答题建议:选择题先排除绝对化选项,判断题先找方向混淆(整理者建议)。 |
| C010 | ## 分题型答题模板 | 27 | 选择题 1 的正确答案是 B:AES 是对称分组密码,支持 128、192、256 位密钥,ECB 模式会泄露相同明文块的结构。 |
| C011 | ## 分题型答题模板 | 28 | 判断题 1 的答案是错误:HMAC 使用双方共享密钥,任何一方都能生成标签,因此不能提供不可否认性。 |
| C012 | ## 典型例题与解析 | 32 | 例题:下列关于 AES 的说法正确的是(B)。AES 是对称分组密码,支持 128、192、256 位密钥;ECB 模式会泄露相同明文块的结… |
| C013 | ## 典型例题与解析 | 35 | 例题:RSA 的安全性主要基于大整数分解问题(B)。 |
| C014 | ## 典型例题与解析 | 38 | 例题:HMAC 不能提供不可否认性,因为双方共享同一密钥,任何一方都能生成标签。 |
| C015 | ## 开卷自测与答案 | 49 | 自测选择题:AES 是对称分组密码,ECB 模式会泄露相同明文块的结构,不宜单独使用。 |
| C016 | ## 开卷自测与答案 | 50 | 自测判断题:MAC 使用共享密钥,不能提供不可否认性。 |

- 引用映射：无（citationPolicy=none 或未使用来源引用标记）。

## 8. clean 检查（engine-verified，当前候选/侧车复扫）

- clean.ok=true；hits=0；hitRules=[]；cleanDigest=`17531264931fde5568bc551f1c40cf709fe2bfd69bf488800989fd4ba5a3c3c9`
- policy=none；externalLinks=allow；adapter=builtin-html；candidateMatchesDeliverable=true
- candidate sha256=`711677a82bf6d3e68be65efe20c25d16b525bcc82f238e21083d94f95faf7c5c`；deliverable sha256=`711677a82bf6d3e68be65efe20c25d16b525bcc82f238e21083d94f95faf7c5c`；sidecar sha256=`66960804c46a4de3dbb776305608b5d985552343851f05c83a64e4e1184a10cb`
- 范围：scanned=html；chars=3627；citations=0；references=0；dangling=[]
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
| render | render | done | 1 | passed | 17/17 |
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
- 深校验（deep replay，重跑 key claims 与 gate 复现）：PASS；deepSkipped=false；deepChecked={"claims":16,"gates":53,"validators":0,"skipped":[]}；issues=[]

## 11. 证据文件哈希（evidenceFiles，来自 manifest.json）

| 文件 | 字节 | sha256 | provenance |
|---|---|---|---|
| requirement-trace.json | 4025 | `d129154d8be3f92bd0597bdccbbad1e4330db3f27fadd83baa312778fbbb6c1e` | model-attested |
| coverage.json | 10968 | `3274ddd022d09a8da896f36544092852119d05eeb05702446dc23a006ced74b4` | model-attested |
| claims.json | 7638 | `6010dd4f3c55694eaacdc3273d479a2d62fec529924d8334014507ccd7ba1a5b` | model-attested |
| sources.json | 2326 | `f4c478f96f37d3f4410bb23611683fa8561c8a2233de26a92d5342def4c9cbc1` | engine-verified |
| conflicts.json | 320 | `8a36173bec6752a96132cf3eb3b877cfc2cf1a922552c161929b2ca4080386cf` | model-attested |
| gaps.json | 359 | `1e53097ed81f8b00ff72d77027531b3ad83f8227b91c943f2efeff3119eadfb8` | model-attested |
| checks.json | 120371 | `b775e2fb8f3850f9f69bb2a4532621727ff778c7240ca59c162bd2252502b200` | engine-verified |
| verification.json | 15763 | `e33668cc0bb1feb607ce999f4c243312ef6d7338f5326248e5e947381166726c` | model-attested |
| approvals.json | 4939 | `5963a9b74895392dd6f6014bf2ce0cd3f7ce5505e70ed403a580e37c4e7f79f1` | human-attested |
| board.json | 11193 | `c66f545cdae2fe612a3dd1dcb8a07ed57d3c2e7b213a218face5aa86ad5aaee6` | engine-verified |
| commands.json | 2317 | `3bab5682751f4cb574636968ab190acb8c96e65ae80a7ade391876d6bcb4b592` | engine-verified |
| artifacts.json | 3142 | `85a92c1c06d304c61d2e2c9aab83c7b5e37a901fcedc6c4af71fd7918323f5dc` | engine-verified |
| reproductions.json | 72261 | `da50c011b390025ab28c9e08b405a22728394120440252c5a1951af7ff8dd763` | engine-verified |
| report.md | 12094 | `e03aecd9c0159d0590a085ba177cdbdbd1682a7f611302b31727027e90e24446` | engine-verified |
| report.html | 14933 | `4dc58aa89fb7a1710ba679e77d6cfcd79801ea3c60b54967726a46960ec1ade6` | engine-verified |

## 12. 如实声明与局限

- **审批**：三个确认门（requirement/plan/final）均由 E2E test-double 的固定回答通过（`actor.via=test-double`）；证据报告记录 `humanApproval=none`。它们不是真人签字，也不代表人工批准。
- **独立验证**：VT 由非 owner 的 E2E verifier/reviewer 会话认领并提交（`e2e-verifier-0001` / `e2e-reviewer-0001`），报告内容为 E2E helper 生成的固定 pass 报告（model-attested）；这是同进程内的角色/会话分离，不是独立模型评审，也不是进程隔离。
- **rubric 重算**：上方 rubric 的维度分 5/5 为 E2E 占位值，仅用于验证引擎重算与阈值链；G5 的模型评审与人工盲评尚未发生，本摘要不包含其分数。
- **外部补充**（仅 expand 用例 q-04/q-10）：引擎 Phase 0 当前不从 requirement 读取 `extraReferences`，因此外部补充以 claims 的 `{url, accessedAt, title}` 来源登记，并在 draft 的 `## 参考文献` 中写入 `[n] 标题（URL，访问日期：YYYY-MM-DD）` 条目；Phase 0 保留并重编号这些条目，在 `final-map.citations` 中映射为 `extra:true`（标题即整条参考文献文本），而非 `external:true` 类型。外部 URL 与日期为真实可核验资料，正文不直接出现 URL（externalLinks=forbid），通过 `[n]` 指向文末条目。
- **验证语义边界**：claims 文本/标签、验证结论、rubric 维度分、acceptance 行映射为 model-attested；锚点/引文匹配、覆盖率、追踪定位、final-map 结构、引用映射、clean 扫描、哈希绑定由引擎重算（engine-verified）。引擎不证明语义正确性。
- **来源夹具**：来源为本次评测在临时工作区构造的中文合成材料（q-09 为真实可解析的 .pptx），不是真实出版物；引用其内容时按“来源材料”对待。外部补充为真实公开 URL（arXiv、Anthropic 工程博客、NIST、EUR-Lex），日期为固定 `accessedAt=2026-12-30`。
