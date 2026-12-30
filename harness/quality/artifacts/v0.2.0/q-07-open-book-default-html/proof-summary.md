# 证明摘要（proof-summary）— q-07-open-book-default-html

> 本摘要由 `harness/quality/generate-artifacts.mjs` 从本次真实运行冻结的机器数据整理：`evidence/<runId>/*.json`、`_dsh/runs/<runId>/50_final/final-map.json`、`render.json`、`traceability.json`、`.workflow/requirement.json`、`20_corpus/claims.jsonl`、`ledger/coverage.json`。不含手写结论，也不含 G5 质量评分（模型评审与人工盲评另填）。

## 0. 运行身份

| 项 | 值 |
|---|---|
| caseId | `q-07-open-book-default-html` |
| title | 应用密码学开卷资料（全题型） |
| runId | `open-book-20261230-f463` |
| preset / workflow | open-book@0.2.0 / review-guide@0.2.0 |
| mode / format | synthesize / html（deliverable.html） |
| citationPolicy / externalLinks | none / allow |
| depth / granularity | standard / detailed |
| minChars / minBytes | 3000 去空白字符 / 4096 字节 |
| commit | `c4f9b83b22f130b440896cebe52b359a4382a48c` |
| generatedAt（证据构建时间） | 2026-12-30T07:26:14.025Z |
| humanApproval（证据记录） | `none`（见下方审批说明） |

### 审批记录（真实记录，如实披露 test-double）

| 审批 | 阶段 | gate | 决定 | decidedBy | via | 主体哈希 |
|---|---|---|---|---|---|---|
| APR-0001 | confirm-requirement | requirement | approve | human | test-double | `d93b5401f4e3446f…` |
| APR-0002 | confirm-plan | plan | approve | human | test-double | `f2e68118b19b8647…` |
| APR-0003 | approval | final | approve | human | test-double | `eeb3a98cafe92b99…` |

> All gate approvals were supplied by the E2E test-double (approveAnswer -> actor.via="test-double"). They are NOT real human signoffs; the evidence report records humanApproval=none.

## 1. 交付物与归档绑定

- 发布路径：`deliverables/open-book-20261230-f463/deliverable.html`（13453 字节，html），sha256 = `6f5edefee4db2cc79075703886c4688802548582ddf60c957cb52d8931aa4dcd`
- 归档副本：`harness/quality/artifacts/v0.2.0/q-07-open-book-default-html/artifact.html`，sha256 = `6f5edefee4db2cc79075703886c4688802548582ddf60c957cb52d8931aa4dcd`
- 候选与交付物字节一致（engine-verified）：candidateMatchesDeliverable = true
- 渲染：adapter=builtin-html；tool=builtin-html；writer=engine；draftSha256=`37f16af91e9afac5ab3f0382c89ed36ff6aef0b37f34877a2d6abb4829878b4c`
- candidate sha256 = `6f5edefee4db2cc79075703886c4688802548582ddf60c957cb52d8931aa4dcd`；render.json finalMap.sha256 = `7984ff50d96824727a71646afbffb2d24e250194fb38acad820cc3c9e8a2d08c`

## 2. 来源清单与哈希（engine-verified）

- manifest sha256：声明 `970a28657152d384dcd7e62ca2c048068e6e7cc3327d93af24e4938fe7599f84` / 实际 `970a28657152d384dcd7e62ca2c048068e6e7cc3327d93af24e4938fe7599f84`；extraction index sha256：`70d9a35c3aff8da7dd2b730af3233d8de8c85876f39245680a04b4094baf1519`
- authority：order=[S001]，rule=earlier-wins

| 来源 | 路径 | 字节 | sha256 | extractor | status | blocks | images |
|---|---|---|---|---|---|---|---|
| S001 | `sources/01-crypto-openbook.md` | 5707 | `706495cc96d72521454fe0dfafa32b9df7cec20e52f18603aba4710f2f195fec` | builtin-text | ok | 24 | 0 |

## 3. 覆盖账本与缺口

- 统计：total=12，used=12，cited=0，pending=0，uncertain=0，failed=0，excluded=0，covered=12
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
| Q-002 | question | 填空题 1：分组密码的 ____ 模式对相同明文块产生相同密文块，容易泄露明文结… | S001#L41-L41 | used | refs: C001 |
| Q-003 | question | 判断题 1：HMAC 可以提供不可否认性。答案：错误。解析：HMAC 使用双方共… | S001#L43-L43 | used | refs: C001 |
| Q-004 | question | 简答题 1：简述为什么实际协议常采用“公钥密码 + 对称密码”的混合加密。答案要… | S001#L45-L45 | used | refs: C001 |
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
| C001 | confirmed@VT-001 | S001#L5-L5 |
| C002 | confirmed@VT-001 | S001#L3-L3 |
| C003 | confirmed@VT-001 | S001#L9-L9 |
| C004 | confirmed@VT-001 | S001#L11-L11 |
| C005 | confirmed@VT-001 | S001#L17-L17 |
| C006 | confirmed@VT-001 | S001#L19-L19 |
| C007 | confirmed@VT-001 | S001#L25-L25 |
| C008 | confirmed@VT-001 | S001#L27-L27 |
| C009 | confirmed@VT-001 | S001#L29-L29 |
| C010 | confirmed@VT-001 | S001#L33-L33 |
| C011 | confirmed@VT-001 | S001#L21-L21 |
| C012 | confirmed@VT-001 | S001#L39-L39 |
| C013 | confirmed@VT-001 | S001#L41-L41 |
| C014 | confirmed@VT-001 | S001#L43-L43 |
| C015 | confirmed@VT-001 | S001#L45-L45 |
| C016 | confirmed@VT-001 | S001#L39-L39 |
| C017 | confirmed@VT-001 | S001#L41-L41 |
| C018 | confirmed@VT-001 | S001#L43-L43 |
| C019 | confirmed@VT-001 | S001#L45-L45 |
| C020 | confirmed@VT-001 | S001#L13-L13 |
| C021 | confirmed@VT-001 | S001#L17-L17 |
| C022 | confirmed@VT-001 | S001#L45-L45 |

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

- 由 requirement-trace.json / manifest 记录：met=11，partial=0，unmet=0；**acceptanceMet=true**

| 验收行 | 要求 | 状态 | 最终位置 | 证据 |
|---|---|---|---|---|
| A1 | 按 questionTypes 覆盖全部题型并给出答题模板 | met | ## 分题型答题模板 | claim:C012 |
| A2 | 目录/速查可快速定位全部核心概念与公式（易查性） | met | ## 核心概念与公式速查 | claim:C003 |
| A3 | 例题与自测题附答案和解析且正确 | met | ## 典型例题与解析 | claim:C016 |
| A4 | 严格按目录结构组织，无内部标记与引用痕迹 | met | ## 开卷使用说明与检索策略 | claim:C001 |

结构行（S#）：

| 结构行 | 章节 | 状态 | 最终位置 | 证据 |
|---|---|---|---|---|
| S1 | 开卷使用说明与检索策略 | met | ## 开卷使用说明与检索策略 | claim:C001 |
| S2 | 知识地图与目录 | met | ## 知识地图与目录 | claim:C002 |
| S3 | 核心概念与公式速查 | met | ## 核心概念与公式速查 | claim:C003 |
| S4 | 分题型答题模板 | met | ## 分题型答题模板 | claim:C012 |
| S5 | 典型例题与解析 | met | ## 典型例题与解析 | claim:C016 |
| S6 | 易错点与辨析 | met | ## 易错点与辨析 | claim:C020 |
| S7 | 开卷自测与答案 | met | ## 开卷自测与答案 | claim:C022 |

## 7. 主张、final-map 与引用摘要

- claims：total=23，key=22；byLabel={"原文事实":22,"模型推断":1}；keyClaimIds=[C001, C002, C003, C004, C005, C006, C007, C008, C009, C010, C011, C012, C013, C014, C015, C016, C017, C018, C019, C020, C021, C022]；singleSource=[C001, C002, C003, C004, C005, C006, C007, C008, C009, C010, C011, C012, C013, C014, C015, C016, C017, C018, C019, C020, C021, C022]

| 主张 | 标签 | key | 文本（截断） | 来源/外部补充 |
|---|---|---|---|---|
| C001 | 原文事实 | true | 分析密码系统时需要明确威胁模型：攻击者能窃听哪些信道、能否主动篡改、能否获取明文与密文的样本、计算能力如何。 | S001#L5-L5 |
| C002 | 原文事实 | true | 密码学的基本目标包括机密性、完整性、身份认证与不可否认性。 | S001#L3-L3 |
| C003 | 原文事实 | true | AES 支持 128、192 与 256 位密钥，是目前广泛使用的分组密码标准。 | S001#L9-L9 |
| C004 | 原文事实 | true | ECB 模式对相同明文块产生相同密文块，会泄露明文结构，不应单独使用。 | S001#L11-L11 |
| C005 | 原文事实 | true | RSA 的安全性基于大整数分解困难问题，加密为 c ≡ m^e (mod n)，解密为 m ≡ c^d (mod n)。 | S001#L17-L17 |
| C006 | 原文事实 | true | 在相同安全强度下，ECC 的密钥长度与计算开销通常小于 RSA。 | S001#L19-L19 |
| C007 | 原文事实 | true | MD5 与 SHA-1 已因碰撞攻击不适合安全用途。 | S001#L25-L25 |
| C008 | 原文事实 | true | MAC 不能提供不可否认性，因为双方共享同一密钥。 | S001#L27-L27 |
| C009 | 原文事实 | true | 数字签名使用私钥生成签名、公钥验证签名，可提供完整性、身份认证与不可否认性。 | S001#L29-L29 |
| C010 | 原文事实 | true | 原始 DH 不提供身份认证，容易受到中间人攻击，实际使用需要结合签名或预共享密钥进行认证。 | S001#L33-L33 |
| C011 | 原文事实 | true | 实际协议常采用混合加密：用公钥密码协商或封装对称会话密钥，再用对称密码加密大量数据。 | S001#L21-L21 |
| C012 | 原文事实 | true | 选择题 1 的正确答案是 B：AES 是对称分组密码，支持 128、192、256 位密钥，ECB 模式会泄露相同明文块的结构。 | S001#L39-L39 |
| C013 | 原文事实 | true | 填空题 1 的答案是 ECB：ECB 模式对相同明文块产生相同密文块，不使用链接或随机化。 | S001#L41-L41 |
| C014 | 原文事实 | true | 判断题 1 的答案是错误：HMAC 使用双方共享密钥，任何一方都能生成标签，因此不能提供不可否认性。 | S001#L43-L43 |
| C015 | 原文事实 | true | 简答题 1 的答案要点是：公钥密码便于密钥分发但速度较慢，对称密码速度快、适合加密大量数据，因此用公钥密码协商或封装会话密钥。 | S001#L45-L45 |
| C016 | 原文事实 | true | 例题：下列关于 AES 的说法正确的是（ B ）。AES 是对称分组密码，支持 128、192、256 位密钥；ECB 模式会泄露相同明文块… | S001#L39-L39 |
| C017 | 原文事实 | true | 例题：分组密码的 ECB 模式对相同明文块产生相同密文块，容易泄露明文结构。 | S001#L41-L41 |
| C018 | 原文事实 | true | 例题：HMAC 不能提供不可否认性，因为双方共享同一密钥，任何一方都能生成标签。 | S001#L43-L43 |
| C019 | 原文事实 | true | 例题：混合加密用公钥密码协商或封装会话密钥，再用对称密码加密数据，兼顾安全性与效率。 | S001#L45-L45 |
| C020 | 原文事实 | true | 使用流密码时必须保证同一密钥下随机数（nonce）不重复，否则可导致密钥流复用与明文泄露。 | S001#L13-L13 |
| C021 | 原文事实 | true | RSA 实际使用中需要填充方案（如 OAEP）避免确定性加密带来的风险。 | S001#L17-L17 |
| C022 | 原文事实 | true | 用公钥密码协商或封装会话密钥，再用对称密码加密数据，兼顾安全性与效率。 | S001#L45-L45 |
| C023 | 模型推断 | false | 开卷答题建议：先写定义与公式，再列关键步骤，最后写结论与易错点提醒（整理者建议）。 | — |

- final-map：writer=engine；adapter=builtin-html；claims=23 条；acceptance=4 条；citations=0 条；candidate=deliverable.html@6f5edefee4db…

| 关键结论位置 | section | 段落 | excerpt（截断） |
|---|---|---|---|
| C001 | ## 开卷使用说明与检索策略 | 16 | 分析密码系统时需要明确威胁模型:攻击者能窃听哪些信道、能否主动篡改、能否获取明文与密文的样本、计算能力如何。 |
| C023 | ## 开卷使用说明与检索策略 | 17 | 开卷答题建议:先写定义与公式,再列关键步骤,最后写结论与易错点提醒(整理者建议)。 |
| C002 | ## 知识地图与目录 | 19 | 密码学的基本目标包括机密性、完整性、身份认证与不可否认性。 |
| C003 | ## 核心概念与公式速查 | 23 | AES 支持 128、192 与 256 位密钥,是目前广泛使用的分组密码标准。 |
| C004 | ## 核心概念与公式速查 | 24 | ECB 模式对相同明文块产生相同密文块,会泄露明文结构,不应单独使用。 |
| C005 | ## 核心概念与公式速查 | 25 | RSA 的安全性基于大整数分解困难问题,加密为 c ≡ m^e (mod n),解密为 m ≡ c^d (mod n)。 |
| C006 | ## 核心概念与公式速查 | 26 | 在相同安全强度下,ECC 的密钥长度与计算开销通常小于 RSA。 |
| C007 | ## 核心概念与公式速查 | 28 | MD5 与 SHA-1 已因碰撞攻击不适合安全用途。 |
| C008 | ## 核心概念与公式速查 | 29 | MAC 不能提供不可否认性,因为双方共享同一密钥。 |
| C009 | ## 核心概念与公式速查 | 30 | 数字签名使用私钥生成签名、公钥验证签名,可提供完整性、身份认证与不可否认性。 |
| C010 | ## 核心概念与公式速查 | 32 | 原始 DH 不提供身份认证,容易受到中间人攻击,实际使用需要结合签名或预共享密钥进行认证。 |
| C011 | ## 核心概念与公式速查 | 33 | 实际协议常采用混合加密:用公钥密码协商或封装对称会话密钥,再用对称密码加密大量数据。 |
| C012 | ## 分题型答题模板 | 40 | 选择题 1 的正确答案是 B:AES 是对称分组密码,支持 128、192、256 位密钥,ECB 模式会泄露相同明文块的结构。 |
| C013 | ## 分题型答题模板 | 41 | 填空题 1 的答案是 ECB:ECB 模式对相同明文块产生相同密文块,不使用链接或随机化。 |
| C014 | ## 分题型答题模板 | 42 | 判断题 1 的答案是错误:HMAC 使用双方共享密钥,任何一方都能生成标签,因此不能提供不可否认性。 |
| C015 | ## 分题型答题模板 | 43 | 简答题 1 的答案要点是:公钥密码便于密钥分发但速度较慢,对称密码速度快、适合加密大量数据,因此用公钥密码协商或封装会话密钥。 |
| C016 | ## 典型例题与解析 | 46 | 例题:下列关于 AES 的说法正确的是(B)。AES 是对称分组密码,支持 128、192、256 位密钥;ECB 模式会泄露相同明文块的结… |
| C017 | ## 典型例题与解析 | 49 | 例题:分组密码的 ECB 模式对相同明文块产生相同密文块,容易泄露明文结构。 |
| C018 | ## 典型例题与解析 | 52 | 例题:HMAC 不能提供不可否认性,因为双方共享同一密钥,任何一方都能生成标签。 |
| C019 | ## 典型例题与解析 | 55 | 例题:混合加密用公钥密码协商或封装会话密钥,再用对称密码加密数据,兼顾安全性与效率。 |
| C020 | ## 易错点与辨析 | 58 | 使用流密码时必须保证同一密钥下随机数(nonce)不重复,否则可导致密钥流复用与明文泄露。 |
| C021 | ## 易错点与辨析 | 59 | RSA 实际使用中需要填充方案(如 OAEP)避免确定性加密带来的风险。 |
| C022 | ## 开卷自测与答案 | 55 | 例题:混合加密用公钥密码协商或封装会话密钥,再用对称密码加密数据,兼顾安全性与效率。 |

- 引用映射：无（citationPolicy=none 或未使用来源引用标记）。

## 8. clean 检查（engine-verified，当前候选/侧车复扫）

- clean.ok=true；hits=0；hitRules=[]；cleanDigest=`9ab2e71af1f9fefc7dbe1477b5817bf45f8a758db89a649933cd3bad010f7f15`
- policy=none；externalLinks=allow；adapter=builtin-html；candidateMatchesDeliverable=true
- candidate sha256=`6f5edefee4db2cc79075703886c4688802548582ddf60c957cb52d8931aa4dcd`；deliverable sha256=`6f5edefee4db2cc79075703886c4688802548582ddf60c957cb52d8931aa4dcd`；sidecar sha256=`2c6a4066965b1e20cc4dcc9f274807953647b40e8c8ee61c89c7342a53ae83b1`
- 范围：scanned=html；chars=3862；citations=0；references=0；dangling=[]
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
- 深校验（deep replay，重跑 key claims 与 gate 复现）：PASS；deepSkipped=false；deepChecked={"claims":22,"gates":53,"validators":0,"skipped":[]}；issues=[]

## 11. 证据文件哈希（evidenceFiles，来自 manifest.json）

| 文件 | 字节 | sha256 | provenance |
|---|---|---|---|
| requirement-trace.json | 5359 | `fe6f14f2ab49cd05306314168c038ca10e6d252e21afd0c4558f35e4f7a3c8a8` | model-attested |
| coverage.json | 11106 | `5ccea9f07139432821ce0f43bd5d0bc4d4367ad243ecbace127882a3f1224292` | model-attested |
| claims.json | 10821 | `648f57fcf2182e21711238a25ec2c5463bfa669319b0127c061542245692a80c` | model-attested |
| sources.json | 2326 | `542f6693047090765970a720ec194a79aea5aaacdb24c4738b7d65e06c046928` | engine-verified |
| conflicts.json | 320 | `c38c51bf8479309b41c1f50c57c0efe2ffa3f874ae9f90ae1c262382f278d654` | model-attested |
| gaps.json | 359 | `2468fd97099bfb7e3f281bf8eb5944eba3c21339a2c7db1110563194a0960570` | model-attested |
| checks.json | 121511 | `04dfe16b0764be5c98cf980f979daa577e58ffa650f13c45cf38a1e291d4a430` | engine-verified |
| verification.json | 17897 | `883b0441590b61c915abf5a68ff552096d94330c082adf1e4e7ae4fefa691e6a` | model-attested |
| approvals.json | 4939 | `30eb5af1297a50f871e6f9a48a13dacf30b901bc56a8ae1e0f5380d180853162` | human-attested |
| board.json | 11195 | `78b61a4567f714e4c7afe937313e3087092e94d763ae1f97f86dce7385a1a0dd` | engine-verified |
| commands.json | 2317 | `8541b9c082cfa595559af8debb814b5b5569e90ccb283cb29864ef365812bf08` | engine-verified |
| artifacts.json | 3142 | `0cb58933012ed89b325d4e8f5c5fb165d0c84658a6bf8290345cc56b5c53730c` | engine-verified |
| reproductions.json | 78645 | `03cd8554efb6d9162a37b563f5baac8eb5d42198c71ce89d106a94059bbe696b` | engine-verified |
| report.md | 12527 | `61ce17d8a4436d7658fd174111605771f9394a9b487a2e4d6214f0b561309273` | engine-verified |
| report.html | 15537 | `3eaf24ca071be77fd373e03a3046d497716f1509b2b81d446f1d160be443d0f5` | engine-verified |

## 12. 如实声明与局限

- **审批**：三个确认门（requirement/plan/final）均由 E2E test-double 的固定回答通过（`actor.via=test-double`）；证据报告记录 `humanApproval=none`。它们不是真人签字，也不代表人工批准。
- **独立验证**：VT 由非 owner 的 E2E verifier/reviewer 会话认领并提交（`e2e-verifier-0001` / `e2e-reviewer-0001`），报告内容为 E2E helper 生成的固定 pass 报告（model-attested）；这是同进程内的角色/会话分离，不是独立模型评审，也不是进程隔离。
- **rubric 重算**：上方 rubric 的维度分 5/5 为 E2E 占位值，仅用于验证引擎重算与阈值链；G5 的模型评审与人工盲评尚未发生，本摘要不包含其分数。
- **外部补充**（仅 expand 用例 q-04/q-10）：引擎 Phase 0 当前不从 requirement 读取 `extraReferences`，因此外部补充以 claims 的 `{url, accessedAt, title}` 来源登记，并在 draft 的 `## 参考文献` 中写入 `[n] 标题（URL，访问日期：YYYY-MM-DD）` 条目；Phase 0 保留并重编号这些条目，在 `final-map.citations` 中映射为 `extra:true`（标题即整条参考文献文本），而非 `external:true` 类型。外部 URL 与日期为真实可核验资料，正文不直接出现 URL（externalLinks=forbid），通过 `[n]` 指向文末条目。
- **验证语义边界**：claims 文本/标签、验证结论、rubric 维度分、acceptance 行映射为 model-attested；锚点/引文匹配、覆盖率、追踪定位、final-map 结构、引用映射、clean 扫描、哈希绑定由引擎重算（engine-verified）。引擎不证明语义正确性。
- **来源夹具**：来源为本次评测在临时工作区构造的中文合成材料（q-09 为真实可解析的 .pptx），不是真实出版物；引用其内容时按“来源材料”对待。外部补充为真实公开 URL（arXiv、Anthropic 工程博客、NIST、EUR-Lex），日期为固定 `accessedAt=2026-12-30`。
