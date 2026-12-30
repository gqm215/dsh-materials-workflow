/**
 * Quality-evaluation artifact content (G5, harness/quality).
 *
 * This module contains ONLY the subject-matter fixtures and the producer-side
 * content plan for the 10 fixed cases in cases.v1.json. It does not fabricate
 * candidates or scores: generate-artifacts.mjs drives the real engine pipeline
 * (start -> gates -> render Phase 0 -> independent verify -> final approve ->
 * publish -> evidence verify) and derives anchors/claims from real extraction
 * blocks. Claims here are symbolic (`key`) and only become C### after the
 * generator resolves them against the frozen sources.
 *
 * External supplements (expand cases only) carry real https URLs with an
 * accessedAt date; they are labelled `外部补充` in claims and rendered as a
 * manual bibliography entries in the draft's `## 参考文献` section (the engine
 * Phase 0 keeps/renumbers existing reference entries and maps them 1:1 in
 * final-map.citations).
 */

const EXT_ACCESSED_AT = '2026-12-30';

export const EXTERNAL_REFS = Object.freeze({
  rag: { url: 'https://arxiv.org/abs/2005.11401', accessedAt: EXT_ACCESSED_AT, title: 'Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks' },
  selfrag: { url: 'https://arxiv.org/abs/2310.11511', accessedAt: EXT_ACCESSED_AT, title: 'Self-RAG: Learning to Retrieve, Generate, and Critique through Self-Reflection' },
  contextual: { url: 'https://www.anthropic.com/news/contextual-retrieval', accessedAt: EXT_ACCESSED_AT, title: 'Introducing Contextual Retrieval' },
  longcontext: { url: 'https://arxiv.org/abs/2307.03172', accessedAt: EXT_ACCESSED_AT, title: 'Lost in the Middle: How Language Models Use Long Contexts' },
  graphrag: { url: 'https://arxiv.org/abs/2404.16130', accessedAt: EXT_ACCESSED_AT, title: 'From Local to Global: A Graph RAG Approach to Query-Focused Summarization' },
  nist: { url: 'https://www.nist.gov/itl/ai-risk-management-framework', accessedAt: EXT_ACCESSED_AT, title: 'NIST AI Risk Management Framework' },
  euaiact: { url: 'https://eur-lex.europa.eu/eli/reg/2024/1689/oj', accessedAt: EXT_ACCESSED_AT, title: 'Regulation (EU) 2024/1689 (Artificial Intelligence Act)' },
});

/* -------------------------------------------------------------------------- */
/* Fixture: sources-md-tiny (q-01 / q-02 / q-05)                              */
/* -------------------------------------------------------------------------- */

const ENTROPY_BASICS = `# 信息熵的定义

信息熵是信息论中度量随机变量不确定性的基本量。设离散随机变量 X 的取值集合为 {x1, ..., xn}，概率分布为 p(x)，则信息熵定义为 H(X) = -Σ p(x) log2 p(x)，单位为比特。熵越小，说明随机变量的取值越确定；熵越大，说明不确定性越高。

对于均匀分布，n 个等概率取值的熵达到最大值 log2 n；对于确定性变量，熵为 0。这一性质使信息熵成为衡量平均不确定性的自然尺度。

# 熵的性质与例子

信息熵具有非负性、可加性与极值性。两个独立随机变量的联合熵等于各自熵之和，即 H(X,Y)=H(X)+H(Y)。当两个变量不独立时，联合熵与条件熵满足链式法则 H(X,Y)=H(X)+H(Y|X)。

以抛硬币为例，若正面概率为 p，则 H(p) = -p log2 p - (1-p) log2(1-p)。当 p=0.5 时熵取最大值 1 比特；当 p=0 或 p=1 时熵为 0。这一例子常用于说明“不确定性最大”与“结果最不可预测”是同一件事。

相对熵（KL 散度）用于衡量两个概率分布之间的差异，交叉熵常作为分类任务的损失函数。它们与信息熵共享同一套概率语言，但含义不同：熵衡量单一分布的不确定性，KL 散度衡量两个分布的偏离程度。
`;

const CHANNEL_CODING = `# 信道容量

信道容量 C 是在给定信道条件下能够可靠传输信息的最大速率，由香农公式给出：C = B log2(1 + S/N)，其中 B 为带宽，S/N 为信噪比。该公式说明带宽与信噪比共同决定信道的理论上限。

香农第二定理指出，只要传输速率低于信道容量，就存在编码方案使误码率任意小；反之，若速率超过容量，则不可能实现可靠传输。这为现代通信系统的设计提供了理论边界。

# 信源编码与信道编码

信源编码的目标是去除冗余、压缩数据。香农无失真信源编码定理表明，平均码长可以逼近信源的熵，但不可能低于熵。霍夫曼编码与算术编码是常见的实现方式。

信道编码的目标是增加受控冗余以纠正传输错误。分组码与卷积码通过增加校验位提高可靠性；在相同码率下，编码方案的选择需要在纠错能力、时延与复杂度之间权衡。

# 信息论的意义与边界

信息论提供的是渐近意义下的理论极限，实际系统还受到实现复杂度、时延、功耗与标准兼容性的约束。因此，不能把信道容量公式直接当作工程系统的实际吞吐量。

此外，香农理论假设信道统计特性已知且平稳；在快变信道或非平稳干扰下，容量分析需要更细致的模型与自适应策略。
`;

/* -------------------------------------------------------------------------- */
/* Fixture: sources-research (q-03 / q-10)                                    */
/* -------------------------------------------------------------------------- */

const RESEARCH_INDUSTRY = `# 企业检索增强生成采用现状

本报告基于 2025 年至 2026 年间对 42 家企业的访谈与问卷整理，样本覆盖金融、制造、互联网与专业服务四个行业。报告中的比例数据仅代表本次样本，不代表全行业总体。

在已开展大模型应用的企业中，约 61% 将检索增强生成（RAG）列为优先试点方向。选择 RAG 的主要原因依次是：知识更新频繁（74%）、需要给出处（68%）、希望复用现有文档资产（57%）、降低微调成本（49%）。

从投入产出看，受访企业普遍在 3 至 6 个月内完成首个试点上线，但只有约三分之一的企业在一年内扩展到两个以上业务线。扩展较慢的企业通常受限于文档权限治理、标注评估体系缺失与业务部门参与不足。

报告观察到，收益最明确的场景是高频、答案相对稳定的内部知识与客服问答；开放式写作、跨部门复杂决策等场景的收益不稳定，往往需要人工复核。

# 成本结构与组织投入

样本企业的首年成本大致由四部分构成：检索与向量基础设施约占 25%，模型推理与调用约占 30%，数据清洗、切块与标注约占 30%，运维、监控与安全合规约占 15%。

多数受访者认为，数据治理成本容易被低估。文档格式混乱、版本重复、权限边界不清，会显著增加切块、索引与评测工作量。若没有业务专家参与定义“好答案”，项目很容易停留在演示阶段。

组织方面，试点通常由业务部门提出需求、技术团队负责实现、知识与合规团队负责审核。跨部门协作顺畅的企业，上线周期平均缩短约两个月。
`;

const RESEARCH_VENDOR = `# 检索增强生成的技术架构

检索增强生成（RAG）把信息检索与语言生成组合为一条流水线：文档解析与清洗、切块、向量化与索引、查询理解与改写、召回与重排、上下文组装、生成与引用、质量评估。各环节的质量会逐级传递。

切块策略直接影响召回质量。固定长度切块实现简单，但容易切断语义；按标题或段落切块可保留结构信息。实践中常把二者结合，并为每个文本块补充标题路径、来源与更新时间等元数据。

向量检索擅长语义相似，关键词检索（如 BM25）擅长精确术语与编号；混合检索结合二者通常比单一方式稳定。重排模型对候选片段做二次打分，有助于把真正相关的片段放在上下文前部。

# 效果评估与运维

离线评估常用召回率、上下文相关性、答案忠实性与答案正确性四类指标。上线后还需观察首轮解决率、转人工率、用户满意度与引用可核验率。离线指标与线上满意度之间常常只存在弱相关，因此必须建立线上反馈闭环。

运维方面，索引需要随文档更新重建；过期文档与重复文档会造成错误回答。建议为知识库设置负责人、更新频率与抽检机制，并对高风险场景保留人工复核。

成本方面，向量库、嵌入调用、生成调用与重排调用分别计费；其中生成与重排的调用量随检索片段数量增长。控制上下文长度、缓存高频查询与分级调用模型是常见的降本手段。
`;

const RESEARCH_INTERVIEWS = `# 一线访谈：收益、障碍与风险

我们访谈了 12 位负责 RAG 项目的技术负责人与知识运营人员。多数受访者认为，RAG 能降低“凭空编造”的概率，但不能消除错误：检索不到、检索到过期内容或模型忽略上下文，都会导致答非所问。

受访者反复提到三类障碍：第一是权限，员工只能看到自己有权访问的文档，检索层必须在召回前完成权限过滤；第二是评估，缺少标准答案使团队难以证明改进有效；第三是知识运营，文档不更新，系统就不可信。

在风险方面，受访者最担心的是权限越界与敏感信息泄露，其次是引用不可核验、供应商锁定以及过度依赖单一模型。多位受访者建议把“引用可点击、可回溯到原文”作为上线前的硬性验收项。

对于长上下文模型与检索的关系，受访者看法不一。一部分团队认为长上下文会减少对检索的依赖；另一部分团队指出，长上下文成本高、定位困难，检索与重排仍是知识密集型应用的基础设施。更稳妥的做法是先明确任务需要多大的上下文，再决定检索深度。

# 给实施团队的建议

受访者建议从单一高价值场景起步，建立小规模评测集，再逐步扩展。项目启动前应明确知识边界、权限规则、人工复核流程与成功指标；上线后持续监控引用缺失率与人工转接率。超过一半的受访者表示，如果重新开始，会把更多预算投入到评测集与知识运营，而不是模型选型。
`;

/* -------------------------------------------------------------------------- */
/* Fixture: sources-expand (q-04)                                             */
/* -------------------------------------------------------------------------- */

const RAG_FOUNDATIONS = `# 检索增强生成的基本思想

检索增强生成（RAG）是一种把信息检索与文本生成结合起来的方法。系统先从外部知识库中检索与问题相关的片段，再把这些片段与用户问题一并交给生成模型，让模型在给定材料范围内作答。这样做可以降低模型对参数化记忆的依赖，并让回答更容易追溯到来源。

与微调相比，RAG 不更新模型参数，而是通过更新外部索引来更新知识。微调适合注入稳定的任务风格与能力，RAG 适合频繁变化、需要引用出处的事实性知识；在实际项目中，两者常常组合使用：微调负责格式与语气，RAG 负责事实与来源。

# 核心概念与典型流程

RAG 系统通常包含五个部分：知识库、检索器、重排器、生成器与评估器。知识库负责文档的切块、向量化与索引；检索器负责从索引中召回候选片段；重排器对候选片段做二次排序；生成器基于证据作答；评估器检查答案的忠实性、相关性与可追溯性。

一个典型的处理流程是：解析文档、清洗与切块、建立向量与关键词索引、理解并改写查询、召回候选片段、重排与筛选、组装上下文、生成回答、输出引用并记录评估结果。流程中的每一步都会影响最终答案的质量。

切块粒度、嵌入模型与索引更新策略是影响召回质量的关键参数。切块过大容易混入无关内容，切块过小则可能丢失上下文；按标题与段落切块，并为每个片段补充来源、更新时间等元数据，通常比固定长度切块更可控。
`;

const RAG_PRACTICE = `# 应用场景与实践案例

RAG 已被用于企业客服、法务合规问答、研发文档助手与医疗知识检索等场景。高频、答案相对稳定、且知识有明确来源的问题最适合优先落地；开放式创作与需要跨部门权衡的复杂决策，则往往需要人工复核。

某客服团队把产品手册与历史工单整理为知识库后，高频问题的首轮解决率有所提升，但长尾问题仍依赖人工。该团队的复盘指出，知识库更新频率与文档质量比模型参数更直接影响使用体验。

某研发团队把接口文档、设计文档与故障复盘接入检索系统，帮助新成员定位“某个报错历史上如何处理”。他们发现，给片段补充标题路径与更新时间，可以明显减少检索到过期内容的情况。

# 局限、风险与前沿争议

RAG 的失败模式主要有四类：没有检索到正确片段、片段相关但上下文不足、模型忽略检索内容、以及引用缺失或不可核验。知识库中的过期文档、重复文档与权限边界不清，会进一步放大这些风险。

关于前沿方向，业界在讨论长上下文模型是否会取代检索、如何评估检索与生成各自的贡献、以及多模态检索、Agentic RAG 与 GraphRAG 等新形态。一种观点把 RAG 看作短期的工程补丁，另一种观点则把它看作知识密集型系统的长期基础设施；两种观点都承认，检索质量与知识治理是绕不开的基础工作。
`;

/* -------------------------------------------------------------------------- */
/* Fixture: sources-review (q-06)                                             */
/* -------------------------------------------------------------------------- */

const PROBABILITY_REVIEW = `# 条件概率与乘法公式

在事件 B 已发生的条件下，事件 A 的条件概率定义为 P(A|B)=P(AB)/P(B)，其中 P(B)>0。条件概率把样本空间限制在 B 内，因此它不是把 P(A) 简单按比例放大，也不是 P(A) 与 P(B) 的比值。

由条件概率立即得到乘法公式：P(AB)=P(B)P(A|B)=P(A)P(B|A)。乘法公式用于把联合概率分解为“先发生一个事件、再在条件下发生另一个事件”的两步计算。

# 全概率公式与贝叶斯公式

设 B1, B2, …, Bn 构成样本空间的一个划分（两两互斥且并为全集），且每个 P(Bi)>0，则对任意事件 A 有全概率公式 P(A)=Σ P(Bi)P(A|Bi)。全概率公式的核心是“按原因分类讨论”。

贝叶斯公式为 P(Bj|A)=P(Bj)P(A|Bj)/Σ P(Bi)P(A|Bi)。它把“由因求果”的全概率计算反过来用于“由果溯因”，在医学检测、质量抽检与垃圾邮件过滤中都有典型应用。

# 例题

例题 1：某工厂甲、乙两条生产线分别生产 60% 与 40% 的产品，次品率分别为 2% 与 5%。任取一件产品，求它是次品的概率；若已知是次品，求它来自乙线的概率。
解：设 B1 表示甲线生产，B2 表示乙线生产，A 表示取到次品。则 P(B1)=0.6，P(B2)=0.4，P(A|B1)=0.02，P(A|B2)=0.05。由全概率公式 P(A)=0.6×0.02+0.4×0.05=0.012+0.020=0.032。由贝叶斯公式 P(B2|A)=0.4×0.05/0.032=0.020/0.032=0.625。所以次品概率为 3.2%，已知是次品时来自乙线的概率为 62.5%。

例题 2：某疾病在人群中的患病率为 1%，检测的灵敏度为 95%，特异度为 90%。某人检测结果为阳性，求其真正患病的概率。
解：设 D 表示患病，T 表示检测阳性。P(D)=0.01，P(T|D)=0.95，P(T|D̄)=1-0.90=0.10。由贝叶斯公式 P(D|T)=0.01×0.95/(0.01×0.95+0.99×0.10)=0.0095/(0.0095+0.099)=0.0095/0.1085≈0.0876，即约 8.76%。这说明即使检测为阳性，患病概率仍可能较低，原因是患病率很低。

# 易错点

常见错误一：把 P(A|B) 与 P(B|A) 混淆。两者分母不同，不能直接互换，必须通过贝叶斯公式转换。
常见错误二：使用全概率公式时划分不完整或事件之间不互斥，导致重复计算或遗漏。
常见错误三：把“特异度”误当作 P(患病|阳性)，混淆了 P(阴性|未患病) 与 P(未患病|阴性) 的含义。

# 自测题

简答题 1：设 P(A)=0.4，P(B)=0.5，P(A|B)=0.6，求 P(AB) 与 P(A∪B)。
答案：P(AB)=P(B)P(A|B)=0.5×0.6=0.3；P(A∪B)=P(A)+P(B)-P(AB)=0.4+0.5-0.3=0.6。

简答题 2：某产品由三台机器生产，产量占比为 50%、30%、20%，次品率分别为 1%、2%、3%。求任取一件为次品的概率；若为次品，它来自第三台机器的概率。
答案：P(A)=0.5×0.01+0.3×0.02+0.2×0.03=0.005+0.006+0.006=0.017；P(B3|A)=0.2×0.03/0.017=0.006/0.017≈0.3529。
`;

/* -------------------------------------------------------------------------- */
/* Fixture: sources-openbook (q-07 / q-08)                                    */
/* -------------------------------------------------------------------------- */

const CRYPTO_OPENBOOK = `# 密码学基本目标与威胁模型

密码学的基本目标包括机密性、完整性、身份认证与不可否认性。机密性保证未授权者无法读取消息，完整性保证消息未被篡改，身份认证确认通信方身份，不可否认性防止发送方事后否认行为。

分析密码系统时需要明确威胁模型：攻击者能窃听哪些信道、能否主动篡改、能否获取明文与密文的样本、计算能力如何。常见假设包括唯密文攻击、已知明文攻击、选择明文攻击与选择密文攻击；不同假设对应不同的安全性要求。

# 对称密码：分组密码与流密码

对称密码使用同一密钥进行加密与解密。分组密码把明文分成固定长度的块，在密钥控制下进行多轮替换与置换，常见算法有 DES、AES 与 SM4。DES 的有效密钥长度只有 56 位，已不适合新系统；AES 支持 128、192 与 256 位密钥，是目前广泛使用的分组密码标准。

分组密码的工作模式决定如何把多个分组连接起来。ECB 模式对相同明文块产生相同密文块，会泄露明文结构，不应单独使用；CBC 模式通过初始化向量与链接避免相同块直接暴露，但需要正确管理 IV；CTR 模式把分组密码转为流密码，便于并行处理；GCM 在 CTR 基础上提供认证，属于认证加密模式。

流密码用密钥流与明文逐位或逐字节异或。RC4 因密钥流偏差已被废弃；现代系统更多使用基于分组密码的 CTR/GCM 模式或专用流密码。使用流密码时必须保证同一密钥下随机数（nonce）不重复，否则可导致密钥流复用与明文泄露。

# 公钥密码：RSA 与椭圆曲线

公钥密码使用一对密钥：公钥公开用于加密或验签，私钥保密用于解密或签名。RSA 的安全性基于大整数分解困难问题：选取两个大素数 p 与 q，计算 n=pq，公开 (n,e)，保密 d，使得 ed ≡ 1 (mod φ(n))。加密为 c ≡ m^e (mod n)，解密为 m ≡ c^d (mod n)。实际使用中需要填充方案（如 OAEP）避免确定性加密带来的风险。

椭圆曲线密码（ECC）基于椭圆曲线离散对数困难问题。在相同安全强度下，ECC 的密钥长度与计算开销通常小于 RSA，例如 256 位左右的 ECC 密钥可提供与 3072 位 RSA 相近的安全强度。ECC 广泛用于数字签名（ECDSA、EdDSA）与密钥交换（ECDH）。

公钥密码的计算速度通常慢于对称密码，因此实际协议常采用混合加密：用公钥密码协商或封装对称会话密钥，再用对称密码加密大量数据。

# 哈希函数、MAC 与数字签名

密码学哈希函数把任意长度输入映射为固定长度摘要，要求抗原像、抗第二原像与抗碰撞。常见哈希算法有 SHA-256、SHA-3 等；MD5 与 SHA-1 已因碰撞攻击不适合安全用途。哈希函数可用于完整性校验、口令存储与数字签名，但口令存储必须加盐并使用慢哈希（如 Argon2、bcrypt、PBKDF2）。

消息认证码（MAC）使用共享密钥为消息生成认证标签，保证完整性与来源认证。HMAC 是常见的 MAC 构造；MAC 不能提供不可否认性，因为双方共享同一密钥。

数字签名使用私钥生成签名、公钥验证签名，可提供完整性、身份认证与不可否认性。签名通常先对消息哈希再签名；验证者需使用可信公钥，并注意证书链与吊销状态。签名算法示例包括 RSA-PSS、ECDSA 与 Ed25519。

# 密钥交换与公钥基础设施

Diffie-Hellman 密钥交换允许通信双方在不安全信道上协商共享秘密：双方各自选择私钥并交换公钥，利用离散对数困难性使窃听者难以计算共享秘密。原始 DH 不提供身份认证，容易受到中间人攻击；实际使用需要结合签名或预共享密钥进行认证，或使用 ECDHE 实现前向安全。

公钥基础设施（PKI）通过证书颁发机构（CA）把身份与公钥绑定。证书包含主体、公钥、有效期与 CA 签名；验证时需要检查签名、有效期、用途与吊销状态（CRL 或 OCSP）。私钥保护是 PKI 安全的关键，私钥泄露会导致身份冒充。

# 典型题型与答题要点

选择题 1：下列关于 AES 的说法正确的是（ ）。A. AES 是非对称密码算法 B. AES 支持 128、192、256 位密钥 C. AES 的 ECB 模式适合直接加密长消息 D. AES 的密钥长度固定为 64 位。答案：B。解析：AES 是对称分组密码；ECB 模式会泄露相同明文块的结构，不宜单独使用；AES 密钥长度为 128、192 或 256 位。

填空题 1：分组密码的 ____ 模式对相同明文块产生相同密文块，容易泄露明文结构。答案：ECB。解析：ECB 模式不使用链接或随机化，相同输入映射为相同输出。

判断题 1：HMAC 可以提供不可否认性。答案：错误。解析：HMAC 使用双方共享密钥，任何一方都能生成标签，因此不能证明消息由特定一方发出；不可否认性需要数字签名。

简答题 1：简述为什么实际协议常采用“公钥密码 + 对称密码”的混合加密。答案要点：公钥密码便于密钥分发但速度较慢；对称密码速度快、适合加密大量数据；因此用公钥密码协商或封装会话密钥，再用对称密码加密数据，兼顾安全性与效率。

选择题 2：RSA 的安全性主要基于以下哪个困难问题？（ ）A. 离散对数问题 B. 大整数分解问题 C. 格上最短向量问题 D. 哈希碰撞问题。答案：B。解析：RSA 基于大整数分解困难问题；椭圆曲线密码基于椭圆曲线离散对数问题。
`;

/* -------------------------------------------------------------------------- */
/* Per-case content plan                                                      */
/* -------------------------------------------------------------------------- */

const entropyTinySources = [
  { name: '01-entropy-basics.md', content: ENTROPY_BASICS },
  { name: '02-channel-coding.md', content: CHANNEL_CODING },
];
const researchSources = [
  { name: '01-industry-report.md', content: RESEARCH_INDUSTRY },
  { name: '02-vendor-whitepaper.md', content: RESEARCH_VENDOR },
  { name: '03-practitioner-interviews.md', content: RESEARCH_INTERVIEWS },
];
const ragExpandSources = [
  { name: '01-rag-foundations.md', content: RAG_FOUNDATIONS },
  { name: '02-rag-practice.md', content: RAG_PRACTICE },
];

/**
 * Extra analytical prose appended to the research-report cases (q-03/q-10) by
 * the generator, keyed by section heading. Kept separate so the two cases share
 * the same base body while q-10 adds external supplements on top.
 */
const RESEARCH_EXTRA = {
  '执行摘要': [
    '方法上，本报告不把供应商白皮书中的性能宣称当作独立证据，而是与行业样本和一线访谈交叉核对；凡是只有单一来源支持且无法交叉验证的数字，均在正文中标注来源与样本范围。',
    '适用读者与决策点：本报告服务于“是否启动试点、如何设定试点范围、如何判断是否扩面”三类决策。对于已经上线 RAG 的团队，可重点阅读发现与分析、风险与不确定性两章，并用结论与建议中的清单做自检。',
  ],
  '背景与范围': [
    'RAG 之所以在 2025 至 2026 年成为企业试点热点，与两条现实约束有关：一是通用大模型的训练知识存在时效边界，企业文档中的产品、流程与政策频繁更新；二是审计与合规要求回答能够给出处。RAG 通过外部检索把“知识更新”与“模型更新”解耦，因此在知识密集型场景中更容易被业务部门接受。',
    '本报告不讨论模型预训练、微调算法细节与算力采购，也不对具体供应商产品做推荐或排名。报告中的“企业”指员工规模在 500 人以上、已开展至少一个生成式 AI 试点的组织。',
    '时间范围：样本访谈集中在 2025 年下半年至 2026 年上半年。由于生成式 AI 工具与价格变化较快，报告中的成本比例只适用于样本企业当期的项目结构，不应直接套用于其他年份或不同规模的组织。',
    '术语约定：本报告中的“知识库”指经整理、可用于检索的企业文档集合；“评测集”指带标准答案或评分要点的问题集合；“首轮解决率”指用户首次提问后无需转人工即可解决的比例。不同企业的统计口径可能不同，引用时需注意。',
  ],
  '调研方法': [
    '编码流程：首先把三份材料拆分为“样本数据”“技术做法”“评估指标”“组织与风险”“实施建议”五类标签；随后由两名整理者独立编码，对标签不一致的段落进行复核；最后按“来源事实—跨源归纳—整理者推断”三种证据强度分层撰写。',
    '交叉核对规则：同一结论若有两个及以上独立来源支持，写作跨源归纳并列出全部来源锚点；若只有单一来源，则按原文事实呈现并保留其样本范围；若来源之间表述不一致，不强行合并，而是在风险与不确定性中披露差异。',
    '方法局限：本次材料的获取以桌面研究和访谈汇总为主，没有进行随机抽样调查，也没有对供应商白皮书中的性能数据进行独立复现。因此，报告更适合用于形成问题清单与试点假设，而不是作为采购决策的唯一依据。',
    '为保证可追溯性，正文中每个事实性结论都映射到具体来源与段落锚点；跨源归纳同时列出两个以上来源；整理者推断单独标注，不与来源事实混写。',
    '访谈提纲围绕五个问题展开：当前知识来源与更新频率；已尝试的技术方案与效果；如何评估答案质量；权限与合规如何处理；如果重新开始会改变什么。问卷部分收集企业规模、行业、试点阶段与成本构成，用于与访谈内容交叉核对。',
  ],
  '发现与分析': [
    '从试点周期看，3 至 6 个月完成首个上线是样本中的常见节奏，但“上线”不等于“可扩展”。访谈显示，试点阶段往往由少数核心成员手工维护知识库与评测集，一旦要扩展到更多业务线，权限模型、知识负责人和评测流程就成为瓶颈。',
    '成本结构还揭示了一个容易被忽略的事实：数据清洗、切块与标注约占首年成本的 30%，与模型推理调用相当。若企业已有较规范的文档管理与元数据体系，这部分投入可以下降；反之，文档散落在个人网盘、版本混乱时，治理成本会明显上升。',
    '在技术链路上，混合检索与重排是提升召回质量的常见做法，但材料并未给出“某一种方案普遍优于其他方案”的结论。更稳妥的做法是先建立评测集，再针对自身语料比较关键词检索、向量检索与混合检索的召回表现。',
    '评估方面，离线四类指标能够描述检索与生成的不同侧面，但离线与线上的相关性偏弱。访谈中多位负责人建议同时观察首轮解决率、转人工率与引用可核验率，并把用户反馈纳入知识库更新闭环。',
    '组织因素方面，跨部门协作顺畅的企业上线周期平均缩短约两个月。这里的关键不是组织形式本身，而是是否有明确的业务 Owner、知识负责人和合规审核人：缺少任何一方，项目都容易在演示之后停滞。',
    '把三份材料对照后可以看到一个共同点：企业最容易高估模型带来的直接收益，而低估权限、评估与知识运营的长期投入。这个判断贯穿成本结构、访谈障碍与实施建议，也是本报告后续风险章节的主线。',
  ],
  '风险与不确定性': [
    '对上述风险，样本中的缓解做法包括：在召回前做权限过滤、对高风险问题强制人工复核、为每条答案保留原文出处与更新时间、对供应商依赖设置退出与迁移预案。这些做法多数来自一线经验，尚未形成统一标准。',
    '不确定性提示：行业报告与访谈中的收益数据多由企业自报，统计口径不一致；供应商白皮书侧重技术可行性，可能低估数据治理与组织成本。读者在引用本报告结论时，应保留“样本范围”与“来源类型”两个限定。',
    '未决问题：长上下文模型的能力提升会如何改变检索的投入比例？多模态知识（图片、表格、音视频）的检索评估应如何设计？这些问题在现有材料中没有一致答案，建议作为后续跟踪议题。',
    '对读者而言，最需要警惕的不是某个单点风险，而是“演示成功—盲目扩面—信任受损”的连锁反应。建议在每个阶段设置退出条件：若引用可核验率或人工复核质量达不到预设门槛，应暂停扩面并先修复知识库与评测流程。',
  ],
  '结论与建议': [
    '分阶段路线建议：第一阶段（约 4 至 6 周）选定一个高频场景，整理文档与权限规则，建立 100 至 200 条问题的评测集并试运行；第二阶段（约 2 至 3 个月）补齐引用可核验、人工复核与知识更新机制，评估是否达到扩面门槛；第三阶段再考虑多业务线接入与供应商可替换性。',
    '成功指标建议：除答案质量外，还应关注引用可核验率、首轮解决率、转人工率、知识库更新时间与人工复核占比。对高风险场景，宁可牺牲一部分自动率，也要保证答案可追溯。',
    '决策提醒：本报告的证据强度有限，结论与建议用于形成试点假设与检查清单，不构成采购或投资建议。若企业所处行业有额外的监管与合规要求，应在试点前邀请法务与合规团队参与评审。',
    '如果只能记住一句话：RAG 的成败更多取决于知识治理与评估体系，而不是模型选型；先把可核验、可评估、可维护三件事做好，再谈规模扩张。',
  ],
};

export const ARTIFACT_CASES = Object.freeze({
  /* ------------------------------------------------------------------ q-01 */
  'q-01-digest-faithful-md': {
    title: '信息熵与信道容量摘要卡（faithful）',
    presetId: 'digest-card',
    format: 'md',
    extraRequirement: { mode: 'faithful', operations: ['understand', 'organize', 'induce', 'digest'] },
    fixture: 'sources-md-tiny',
    sources: entropyTinySources,
    briefNote: '受众为复习信息论基础的学习者。任务是把两份课程讲义压缩为一页式严格摘要卡，只压缩不新增事实，关键结论必须给出引用编号并可在文末参考文献中定位。',
    taxonomyNote: '语料按“信源不确定性—信道可靠传输—理论边界”三条线索分类：S001 覆盖信息熵的定义、性质与抛硬币例子；S002 覆盖信道容量、信源编码、信道编码与信息论边界。',
    planNote: '执行计划：按四个章节组织摘要卡。核心结论给出熵与信道容量的主线；关键要点压缩定义、公式与定理；依据与来源保留可核对的例子与定理；适用边界与待确认披露渐近极限、平稳假设与备考建议。',
    claims: [
      { id: 'entropy-def', label: '原文事实', key: true, text: '信息熵是信息论中度量随机变量不确定性的基本量。', refs: [{ file: '01-entropy-basics.md', phrase: '信息熵是信息论中度量随机变量不确定性的基本量。' }] },
      { id: 'two-mainlines', label: '跨源归纳', key: true, text: '信息熵刻画信源的不确定性，信道容量刻画可靠传输的上限，二者共同构成信息论的两条主线。', refs: [{ file: '01-entropy-basics.md', phrase: '信息熵是信息论中度量随机变量不确定性的基本量。' }, { file: '02-channel-coding.md', phrase: '信道容量 C 是在给定信道条件下能够可靠传输信息的最大速率' }] },
      { id: 'shannon-formula', label: '原文事实', key: true, text: '香农公式给出信道容量 C = B log2(1 + S/N)，其中 B 为带宽，S/N 为信噪比。', refs: [{ file: '02-channel-coding.md', phrase: 'C = B log2(1 + S/N)' }] },
      { id: 'entropy-properties', label: '原文事实', key: true, text: '信息熵具有非负性、可加性与极值性，两个独立随机变量的联合熵等于各自熵之和。', refs: [{ file: '01-entropy-basics.md', phrase: '信息熵具有非负性、可加性与极值性。' }] },
      { id: 'shannon-second', label: '原文事实', key: true, text: '香农第二定理指出，只要传输速率低于信道容量，就存在编码方案使误码率任意小。', refs: [{ file: '02-channel-coding.md', phrase: '香农第二定理指出，只要传输速率低于信道容量，就存在编码方案使误码率任意小' }] },
      { id: 'source-coding-goal', label: '原文事实', key: true, text: '信源编码的目标是去除冗余、压缩数据。', refs: [{ file: '02-channel-coding.md', phrase: '信源编码的目标是去除冗余、压缩数据。' }] },
      { id: 'coin-example', label: '原文事实', key: true, text: '以抛硬币为例，若正面概率为 p，则 H(p) = -p log2 p - (1-p) log2(1-p)；当 p=0.5 时熵取最大值 1 比特。', refs: [{ file: '01-entropy-basics.md', phrase: '以抛硬币为例，若正面概率为 p，则 H(p) = -p log2 p - (1-p) log2(1-p)。' }] },
      { id: 'lossless-theorem', label: '原文事实', key: true, text: '香农无失真信源编码定理表明，平均码长可以逼近信源的熵，但不可能低于熵。', refs: [{ file: '02-channel-coding.md', phrase: '香农无失真信源编码定理表明，平均码长可以逼近信源的熵，但不可能低于熵。' }] },
      { id: 'asymptotic-limit', label: '原文事实', key: true, text: '信息论提供的是渐近意义下的理论极限，实际系统还受到实现复杂度、时延、功耗与标准兼容性的约束。', refs: [{ file: '02-channel-coding.md', phrase: '信息论提供的是渐近意义下的理论极限，实际系统还受到实现复杂度、时延、功耗与标准兼容性的约束。' }] },
      { id: 'stationary-assumption', label: '原文事实', key: true, text: '香农理论假设信道统计特性已知且平稳；在快变信道或非平稳干扰下，容量分析需要更细致的模型与自适应策略。', refs: [{ file: '02-channel-coding.md', phrase: '香农理论假设信道统计特性已知且平稳' }] },
      { id: 'study-advice', label: '模型推断', key: false, text: '备考建议：先默写熵与信道容量的定义及适用条件，再用抛硬币与二元对称信道等小例子检验理解（整理者归纳，非原文事实）。', refs: [] },
    ],
    sections: [
      {
        heading: '核心结论', trace: 'entropy-def',
        blocks: [
          { claim: 'entropy-def' },
          { claim: 'two-mainlines' },
          { text: '本卡把两份讲义的要点压缩为一页，适合复习时先看结论、再按引用编号回查原文；所有事实性表述均以来源原文为依据。' },
        ],
      },
      {
        heading: '关键要点', trace: 'shannon-formula',
        blocks: [
          { claim: 'shannon-formula' },
          { claim: 'entropy-properties' },
          { claim: 'shannon-second' },
          { claim: 'source-coding-goal' },
          { text: '从对应关系看，熵回答“信源有多不确定”，信道容量回答“最多能可靠传多快”；前者描述信源，后者描述信道，两者共同构成信息论的度量框架。' },
        ],
      },
      {
        heading: '依据与来源', trace: 'coin-example',
        blocks: [
          { text: '本卡的事实性结论来自两份课程讲义：第一份讲信息熵的定义、性质与抛硬币例子，第二份讲信道容量、信源编码与信道编码。以下两条可复核的依据分别给出一个具体例子与一条编码定理。' },
          { claim: 'coin-example' },
          { claim: 'lossless-theorem' },
          { text: '正文中的方括号编号与文末参考文献一一对应：同一段落锚点只占一个编号，读者可按编号回到原文核对定义、公式与例题。' },
        ],
      },
      {
        heading: '适用边界与待确认', trace: 'asymptotic-limit',
        blocks: [
          { claim: 'asymptotic-limit' },
          { claim: 'stationary-assumption' },
          { text: '待确认事项：本摘要只覆盖两份讲义的内容，未纳入其他教材对信道编码的讨论；若后续补充讲义，应重新核对参考文献编号与对应结论。' },
          { claim: 'study-advice' },
        ],
      },
    ],
    acceptanceClaim: ['entropy-def', 'shannon-formula', 'coin-example', 'asymptotic-limit'],
    referencesHeading: true,
    externalRefs: [],
  },

  /* ------------------------------------------------------------------ q-02 */
  'q-02-digest-synthesize-html': {
    title: '信息熵与信道容量摘要卡（synthesize）',
    presetId: 'digest-card',
    format: 'html',
    extraRequirement: { mode: 'synthesize', operations: ['understand', 'organize', 'induce', 'digest'] },
    fixture: 'sources-md-tiny',
    sources: entropyTinySources,
    briefNote: '受众为需要快速建立整体框架的学习者。任务是对两份讲义做跨源归纳，输出单文件离线 HTML 摘要卡；跨源归纳至少引用两个独立来源，最终成稿为单文件、无脚本、无外链资源。',
    taxonomyNote: '语料按“定义—性质—信道公式—编码定理—边界”分类：S001 提供熵的定义与性质，S002 提供信道容量与编码定理；两份来源在“不确定性度量与可靠传输上限”这一主线上互相补充。',
    planNote: '执行计划：四个章节的 HTML 摘要卡。核心结论提出跨源主线；关键要点并列熵与信道容量的关键公式与定理；依据与来源给出可核对的概念区分与编码定理；适用边界披露渐近极限与平稳假设。',
    claims: [
      { id: 'entropy-def', label: '原文事实', key: true, text: '信息熵是信息论中度量随机变量不确定性的基本量。', refs: [{ file: '01-entropy-basics.md', phrase: '信息熵是信息论中度量随机变量不确定性的基本量。' }] },
      { id: 'synthesis-mainline', label: '跨源归纳', key: true, text: '把两份讲义放在一起看：信源侧用熵度量不确定性，信道侧用容量给出可靠传输的上限，二者共同回答了“信息如何被度量、又如何能可靠传输”。', refs: [{ file: '01-entropy-basics.md', phrase: '信息熵是信息论中度量随机变量不确定性的基本量。' }, { file: '02-channel-coding.md', phrase: '信道容量 C 是在给定信道条件下能够可靠传输信息的最大速率' }] },
      { id: 'shannon-formula', label: '原文事实', key: true, text: '香农公式给出信道容量 C = B log2(1 + S/N)，其中 B 为带宽，S/N 为信噪比。', refs: [{ file: '02-channel-coding.md', phrase: 'C = B log2(1 + S/N)' }] },
      { id: 'entropy-properties', label: '原文事实', key: true, text: '信息熵具有非负性、可加性与极值性；均匀分布的熵达到最大值 log2 n，确定性变量的熵为 0。', refs: [{ file: '01-entropy-basics.md', phrase: '信息熵具有非负性、可加性与极值性。' }] },
      { id: 'shannon-second', label: '原文事实', key: true, text: '香农第二定理指出，只要传输速率低于信道容量，就存在编码方案使误码率任意小。', refs: [{ file: '02-channel-coding.md', phrase: '香农第二定理指出，只要传输速率低于信道容量，就存在编码方案使误码率任意小' }] },
      { id: 'coin-example', label: '原文事实', key: true, text: '抛硬币例子中，正面概率 p=0.5 时熵取最大值 1 比特；p=0 或 p=1 时熵为 0。', refs: [{ file: '01-entropy-basics.md', phrase: '当 p=0.5 时熵取最大值 1 比特；当 p=0 或 p=1 时熵为 0。' }] },
      { id: 'channel-coding', label: '原文事实', key: true, text: '信道编码通过增加受控冗余来纠正传输错误，分组码与卷积码通过增加校验位提高可靠性。', refs: [{ file: '02-channel-coding.md', phrase: '信道编码的目标是增加受控冗余以纠正传输错误。' }] },
      { id: 'kl-crossentropy', label: '原文事实', key: true, text: '相对熵（KL 散度）衡量两个概率分布的差异，交叉熵常作为分类任务的损失函数；二者与信息熵共享概率语言但含义不同。', refs: [{ file: '01-entropy-basics.md', phrase: '相对熵（KL 散度）用于衡量两个概率分布之间的差异，交叉熵常作为分类任务的损失函数。' }] },
      { id: 'lossless-theorem', label: '原文事实', key: true, text: '香农无失真信源编码定理表明，平均码长可以逼近信源的熵，但不可能低于熵。', refs: [{ file: '02-channel-coding.md', phrase: '香农无失真信源编码定理表明，平均码长可以逼近信源的熵，但不可能低于熵。' }] },
      { id: 'asymptotic-limit', label: '原文事实', key: true, text: '信息论提供的是渐近意义下的理论极限，实际系统还受到实现复杂度、时延、功耗与标准兼容性的约束。', refs: [{ file: '02-channel-coding.md', phrase: '信息论提供的是渐近意义下的理论极限，实际系统还受到实现复杂度、时延、功耗与标准兼容性的约束。' }] },
      { id: 'stationary-assumption', label: '原文事实', key: true, text: '香农理论假设信道统计特性已知且平稳；在快变信道或非平稳干扰下，容量分析需要更细致的模型与自适应策略。', refs: [{ file: '02-channel-coding.md', phrase: '香农理论假设信道统计特性已知且平稳' }] },
      { id: 'synthesis-note', label: '模型推断', key: false, text: '跨源对照的阅读顺序建议为：先读信源熵，再读信道容量，最后用编码定理把两者连接起来（整理者归纳，非原文事实）。', refs: [] },
    ],
    sections: [
      {
        heading: '核心结论', trace: 'entropy-def',
        blocks: [
          { claim: 'entropy-def' },
          { claim: 'synthesis-mainline' },
          { text: '本卡在忠实压缩的基础上做跨源归纳：不是简单摘抄单份讲义，而是把信源的不确定性与信道的可靠传输上限放在同一条逻辑链上理解。' },
        ],
      },
      {
        heading: '关键要点', trace: 'shannon-formula',
        blocks: [
          { claim: 'shannon-formula' },
          { claim: 'entropy-properties' },
          { claim: 'shannon-second' },
          { claim: 'coin-example' },
          { claim: 'channel-coding' },
          { text: '对比来看：熵衡量单一分布的不确定性，信道容量给出可靠传输的最大速率；前者是度量，后者是边界，实际编码方案则是在边界之内逼近极限。' },
        ],
      },
      {
        heading: '依据与来源', trace: 'kl-crossentropy',
        blocks: [
          { text: '本卡的两个来源分别覆盖信源与信道：一份讲信息熵、熵的性质与抛硬币例子，另一份讲信道容量、信源编码与信道编码。以下两条依据用于区分易混概念并给出编码定理。' },
          { claim: 'kl-crossentropy' },
          { claim: 'lossless-theorem' },
          { text: '引用编号按正文首次出现的顺序排列，与文末参考文献一一对应；单份来源内部的段落锚点相同则共用同一编号。' },
        ],
      },
      {
        heading: '适用边界与待确认', trace: 'asymptotic-limit',
        blocks: [
          { claim: 'asymptotic-limit' },
          { claim: 'stationary-assumption' },
          { text: '待确认事项：本卡只综合两份讲义，未覆盖多用户信道与网络信息论；若后续加入新来源，需要重新做跨源核对并更新引用编号。' },
          { claim: 'synthesis-note' },
        ],
      },
    ],
    acceptanceClaim: ['entropy-def', 'shannon-formula', 'kl-crossentropy', 'asymptotic-limit'],
    referencesHeading: true,
    externalRefs: [],
  },

  /* ------------------------------------------------------------------ q-03 */
  'q-03-research-synthesize-md': {
    title: '企业级检索增强生成（RAG）落地调研报告',
    presetId: 'research-report',
    format: 'md',
    extraRequirement: { mode: 'synthesize', operations: ['understand', 'organize', 'induce', 'refine', 'digest', 'explain'] },
    fixture: 'sources-research',
    sources: researchSources,
    extraParagraphs: RESEARCH_EXTRA,
    briefNote: '受众为企业数字化负责人与知识管理团队。任务是基于行业报告、供应商白皮书与一线访谈三份材料，输出一份可追溯的调研/尽调报告；关键结论要有来源依据，跨源归纳至少两个独立来源，风险与来源缺口明确披露。',
    taxonomyNote: '语料按“采用现状—成本结构—技术架构—评估运维—访谈障碍与风险—实施建议”分类，S001 提供样本与成本数据，S002 提供技术架构与评估方法，S003 提供一线访谈中的障碍、风险与建议。',
    planNote: '执行计划：按执行摘要、背景与范围、调研方法、发现与分析、风险与不确定性、结论与建议、参考文献七章组织。发现与分析按成本、技术链路、评估体系、组织风险四条线展开；来源缺口单列于风险章；所有结论标注来源锚点，整理者推断与事实分开。',
    claims: [
      { id: 'adoption-61', label: '原文事实', key: true, text: '在已开展大模型应用的企业中，约 61% 将检索增强生成（RAG）列为优先试点方向。', refs: [{ file: '01-industry-report.md', phrase: '在已开展大模型应用的企业中，约 61% 将检索增强生成（RAG）列为优先试点方向。' }] },
      { id: 'drivers-and-constraints', label: '跨源归纳', key: true, text: '企业采用 RAG 的首要动因是知识更新频繁与需要给出处，而项目能否从试点扩展，主要受数据治理、权限与评估体系制约。', refs: [{ file: '01-industry-report.md', phrase: '选择 RAG 的主要原因依次是：知识更新频繁（74%）、需要给出处（68%）、希望复用现有文档资产（57%）、降低微调成本（49%）。' }, { file: '01-industry-report.md', phrase: '扩展较慢的企业通常受限于文档权限治理、标注评估体系缺失与业务部门参与不足。' }, { file: '02-vendor-whitepaper.md', phrase: '离线指标与线上满意度之间常常只存在弱相关，因此必须建立线上反馈闭环。' }] },
      { id: 'feasible-not-perfect', label: '原文事实', key: true, text: '多数受访者认为，RAG 能降低“凭空编造”的概率，但不能消除错误。', refs: [{ file: '03-practitioner-interviews.md', phrase: '多数受访者认为，RAG 能降低“凭空编造”的概率，但不能消除错误' }] },
      { id: 'sample-scope', label: '原文事实', key: true, text: '本报告基于 2025 年至 2026 年间对 42 家企业的访谈与问卷整理，样本覆盖金融、制造、互联网与专业服务四个行业。', refs: [{ file: '01-industry-report.md', phrase: '本报告基于 2025 年至 2026 年间对 42 家企业的访谈与问卷整理，样本覆盖金融、制造、互联网与专业服务四个行业。' }] },
      { id: 'sample-limit', label: '原文事实', key: true, text: '报告中的比例数据仅代表本次样本，不代表全行业总体。', refs: [{ file: '01-industry-report.md', phrase: '报告中的比例数据仅代表本次样本，不代表全行业总体。' }] },
      { id: 'best-scenario', label: '原文事实', key: true, text: '收益最明确的场景是高频、答案相对稳定的内部知识与客服问答；开放式写作、跨部门复杂决策等场景的收益不稳定，往往需要人工复核。', refs: [{ file: '01-industry-report.md', phrase: '报告观察到，收益最明确的场景是高频、答案相对稳定的内部知识与客服问答；开放式写作、跨部门复杂决策等场景的收益不稳定，往往需要人工复核。' }] },
      { id: 'interviews-12', label: '原文事实', key: true, text: '本报告访谈了 12 位负责 RAG 项目的技术负责人与知识运营人员。', refs: [{ file: '03-practitioner-interviews.md', phrase: '我们访谈了 12 位负责 RAG 项目的技术负责人与知识运营人员。' }] },
      { id: 'cost-structure', label: '原文事实', key: true, text: '样本企业的首年成本大致由四部分构成：检索与向量基础设施约占 25%，模型推理与调用约占 30%，数据清洗、切块与标注约占 30%，运维、监控与安全合规约占 15%。', refs: [{ file: '01-industry-report.md', phrase: '样本企业的首年成本大致由四部分构成：检索与向量基础设施约占 25%，模型推理与调用约占 30%，数据清洗、切块与标注约占 30%，运维、监控与安全合规约占 15%。' }] },
      { id: 'chunking', label: '原文事实', key: true, text: '切块策略直接影响召回质量，固定长度切块容易切断语义，按标题或段落切块可保留结构信息。', refs: [{ file: '02-vendor-whitepaper.md', phrase: '切块策略直接影响召回质量。' }] },
      { id: 'retrieval-and-permission', label: '跨源归纳', key: true, text: '检索召回、重排与生成共同决定答案质量：混合检索与重排提升片段相关性，权限过滤与来源回溯决定系统能否真正上线。', refs: [{ file: '02-vendor-whitepaper.md', phrase: '向量检索擅长语义相似，关键词检索（如 BM25）擅长精确术语与编号；混合检索结合二者通常比单一方式稳定。' }, { file: '03-practitioner-interviews.md', phrase: '第一是权限，员工只能看到自己有权访问的文档，检索层必须在召回前完成权限过滤' }] },
      { id: 'offline-metrics', label: '原文事实', key: true, text: '离线评估常用召回率、上下文相关性、答案忠实性与答案正确性四类指标。', refs: [{ file: '02-vendor-whitepaper.md', phrase: '离线评估常用召回率、上下文相关性、答案忠实性与答案正确性四类指标。' }] },
      { id: 'top-risks', label: '原文事实', key: true, text: '受访者最担心的是权限越界与敏感信息泄露，其次是引用不可核验、供应商锁定以及过度依赖单一模型。', refs: [{ file: '03-practitioner-interviews.md', phrase: '在风险方面，受访者最担心的是权限越界与敏感信息泄露，其次是引用不可核验、供应商锁定以及过度依赖单一模型。' }] },
      { id: 'offline-online-gap', label: '原文事实', key: true, text: '离线指标与线上满意度之间常常只存在弱相关，因此必须建立线上反馈闭环。', refs: [{ file: '02-vendor-whitepaper.md', phrase: '离线指标与线上满意度之间常常只存在弱相关，因此必须建立线上反馈闭环。' }] },
      { id: 'governance-underestimated', label: '原文事实', key: true, text: '数据治理成本容易被低估，文档格式混乱、版本重复与权限边界不清会显著增加切块、索引与评测工作量。', refs: [{ file: '01-industry-report.md', phrase: '数据治理成本容易被低估' }] },
      { id: 'long-context-debate', label: '原文事实', key: true, text: '对于长上下文模型与检索的关系，受访者看法不一，更稳妥的做法是先明确任务需要多大的上下文，再决定检索深度。', refs: [{ file: '03-practitioner-interviews.md', phrase: '对于长上下文模型与检索的关系，受访者看法不一。' }] },
      { id: 'path-recommendation', label: '跨源归纳', key: true, text: '落地路径应从单一高价值场景起步，把预算优先投向评测集、权限治理与知识运营，而不是单纯的模型选型。', refs: [{ file: '03-practitioner-interviews.md', phrase: '受访者建议从单一高价值场景起步，建立小规模评测集，再逐步扩展。' }, { file: '02-vendor-whitepaper.md', phrase: '建议为知识库设置负责人、更新频率与抽检机制，并对高风险场景保留人工复核。' }] },
      { id: 'pilot-inference', label: '模型推断', key: false, text: '对计划在明年启动试点的企业，建议先用 4 至 6 周建立包含 100 至 200 条问题的评测集，再决定是否扩大范围（整理者推断，非样本数据）。', refs: [] },
    ],
    sections: [
      {
        heading: '执行摘要', trace: 'adoption-61',
        blocks: [
          { claim: 'adoption-61' },
          { claim: 'drivers-and-constraints' },
          { claim: 'feasible-not-perfect' },
          { text: '基于上述发现，本报告建议企业把 RAG 当作一项需要持续运营的知识基础设施，而不是一次性的模型采购。试点阶段应以可核验的引用与明确的成功指标为前提，再讨论扩面。' },
        ],
      },
      {
        heading: '背景与范围', trace: 'sample-scope',
        blocks: [
          { text: '本报告关注企业内部知识问答与客服支持场景中的检索增强生成应用，不涉及纯生成式营销文案或代码生成等场景。调研范围覆盖金融、制造、互联网与专业服务四个行业的大中型企业。' },
          { claim: 'sample-scope' },
          { claim: 'sample-limit' },
          { text: '报告把结论分为事实性发现与整理者推断两类：带来源锚点的表述来自样本报告、供应商白皮书与访谈记录；涉及趋势判断与实施建议的内容会明确标注为整理者推断。' },
        ],
      },
      {
        heading: '调研方法', trace: 'best-scenario',
        blocks: [
          { text: '本报告采用三种材料交叉印证：行业问卷与访谈汇总、供应商技术白皮书、以及一线项目负责人的半结构化访谈。材料整理时先按主题编码，再对同一主题下不同来源的表述做对照，冲突处保留原样并在风险部分披露。' },
          { claim: 'best-scenario' },
          { claim: 'interviews-12' },
          { text: '样本存在三点局限：样本量有限、企业自报收益缺少统一口径、供应商材料可能带有立场。因此报告中的数字仅用于描述本次样本，不作为行业统计推断。' },
        ],
      },
      {
        heading: '发现与分析', trace: 'retrieval-and-permission',
        blocks: [
          { claim: 'cost-structure' },
          { text: '从成本结构可以看到，数据治理与模型调用合计占据首年成本的大头。这意味着 RAG 的投入并不只是一次模型接入，而是持续的知识工程与评测投入。' },
          { claim: 'chunking' },
          { text: '在技术链路上，文档解析、切块、向量化、召回、重排与生成环环相扣。任何一个环节质量不足，都会在最终答案中放大为答非所问或引用缺失。' },
          { claim: 'retrieval-and-permission' },
          { claim: 'offline-metrics' },
          { text: '评估体系是试点能否扩展的分水岭。多位受访者表示，缺少标准答案使团队难以证明每次改动是否真的带来提升；而只看离线指标又容易高估效果。' },
          { claim: 'top-risks' },
          { text: '与模型选型相比，权限、评估与知识运营更像是决定项目生死的“慢变量”。它们不一定带来演示阶段的惊艳效果，却决定了系统上线后能否被信任。' },
        ],
      },
      {
        heading: '风险与不确定性', trace: 'offline-online-gap',
        blocks: [
          { claim: 'offline-online-gap' },
          { claim: 'governance-underestimated' },
          { text: '此外，供应商锁定与单一模型依赖也是被反复提及的风险。若检索、生成与评测都绑定在同一家供应商，迁移成本与议价空间都会受到影响。' },
          { claim: 'long-context-debate' },
          { text: '需要说明的是，本报告未获得企业级泄露事件或事故的量化数据，关于安全风险的判断主要来自受访者主观评估；来源缺口包括缺少跨行业统一口径的收益数据、缺少长期运维成本的跟踪数据。' },
        ],
      },
      {
        heading: '结论与建议', trace: 'path-recommendation',
        blocks: [
          { text: '综合三类材料，我们给出以下建议：' },
          { text: '1. 从单一高价值场景起步，先明确知识边界、权限规则与成功指标，再逐步扩展业务线。\n2. 把评测集与知识运营作为独立预算项，而不是项目附属工作；上线前建立引用可核验与人工复核机制。\n3. 在技术选型上优先采用混合检索与重排，并保留模型与向量库的可替换性。' },
          { claim: 'path-recommendation' },
          { claim: 'pilot-inference' },
          { text: '以上建议中，前两条有访谈与报告材料支撑；关于评测集规模的数字属于整理者推断，需结合企业实际情况调整。' },
        ],
      },
      { heading: '参考文献', trace: 'path-recommendation', blocks: [] },
    ],
    acceptanceClaim: ['adoption-61', 'best-scenario', 'retrieval-and-permission', 'offline-online-gap', 'path-recommendation'],
    referencesHeading: true,
    externalRefs: [],
  },

  /* ------------------------------------------------------------------ q-04 */
  'q-04-expand-brief-expand-md': {
    title: '检索增强生成（RAG）技术拓展简报',
    presetId: 'expand-brief',
    format: 'md',
    extraRequirement: { mode: 'expand', operations: ['understand', 'organize', 'expand', 'digest', 'explain'] },
    fixture: 'sources-expand',
    sources: ragExpandSources,
    briefNote: '受众为准备引入 RAG 的技术负责人。任务是以两份来源材料为基础做拓展简报：主题概览与核心概念必须基于来源；拓展知识、应用与案例、前沿与争议、延伸阅读中的外部资料必须标注「外部补充」并附 URL 与 accessedAt，不得把外部资料伪装成来源事实。',
    taxonomyNote: '语料按“基本思想—核心概念—实践案例—局限与前沿”分类：S001 覆盖 RAG 定义、与微调的对比、组件与流程；S002 覆盖应用场景、案例、失败模式与前沿争议。外部补充单列一组，与来源事实分开标注。',
    planNote: '执行计划：按主题概览、核心概念、拓展知识、应用与案例、前沿与争议、延伸阅读六章组织。来源事实用来源标记，外部补充用「外部补充」标签并在文末参考文献给出 URL 与访问日期；模型推断单独标注。',
    claims: [
      { id: 'rag-def', label: '原文事实', key: true, text: '检索增强生成（RAG）先从外部知识库检索相关片段，再与问题一并输入生成模型。', refs: [{ file: '01-rag-foundations.md', phrase: '检索增强生成（RAG）是一种把信息检索与文本生成结合起来的方法。' }] },
      { id: 'rag-vs-ft', label: '跨源归纳', key: true, text: 'RAG 通过外部索引更新知识，适合频繁变化且需要出处的场景；知识库更新频率与文档质量直接影响使用效果。', refs: [{ file: '01-rag-foundations.md', phrase: 'RAG 适合频繁变化、需要引用出处的事实性知识' }, { file: '02-rag-practice.md', phrase: '知识库更新频率与文档质量比模型参数更直接影响使用体验。' }] },
      { id: 'rag-components', label: '原文事实', key: true, text: 'RAG 系统通常包含知识库、检索器、重排器、生成器与评估器五个部分。', refs: [{ file: '01-rag-foundations.md', phrase: 'RAG 系统通常包含五个部分：知识库、检索器、重排器、生成器与评估器。' }] },
      { id: 'rag-chunk', label: '原文事实', key: true, text: '切块粒度、嵌入模型与索引更新策略是影响召回质量的关键参数。', refs: [{ file: '01-rag-foundations.md', phrase: '切块粒度、嵌入模型与索引更新策略是影响召回质量的关键参数。' }] },
      { id: 'rag-pipeline', label: '原文事实', key: true, text: '一个典型的处理流程是：解析文档、清洗与切块、建立向量与关键词索引、理解并改写查询、召回候选片段、重排与筛选、组装上下文、生成回答、输出引用并记录评估结果。', refs: [{ file: '01-rag-foundations.md', phrase: '一个典型的处理流程是：解析文档、清洗与切块、建立向量与关键词索引、理解并改写查询、召回候选片段、重排与筛选、组装上下文、生成回答、输出引用并记录评估结果。' }] },
      { id: 'ext-rag-paper', label: '外部补充', key: true, text: 'RAG 由 Lewis 等人于 2020 年系统提出，将参数化记忆与非参数化检索结合，用于知识密集型自然语言处理任务。', extRef: 'rag' },
      { id: 'ext-selfrag', label: '外部补充', key: true, text: 'Self-RAG 让模型通过反思标记自主决定是否检索，并评估检索内容的相关性与支撑性。', extRef: 'selfrag' },
      { id: 'ext-contextual', label: '外部补充', key: true, text: '上下文检索为每个文本块补充简要上下文后再建立索引，以减少切块造成的语义丢失。', extRef: 'contextual' },
      { id: 'rag-customer', label: '原文事实', key: true, text: '某客服团队把产品手册与历史工单整理为知识库后，高频问题的首轮解决率有所提升，长尾问题仍依赖人工。', refs: [{ file: '02-rag-practice.md', phrase: '某客服团队把产品手册与历史工单整理为知识库后，高频问题的首轮解决率有所提升，但长尾问题仍依赖人工。' }] },
      { id: 'rag-rd', label: '原文事实', key: true, text: '某研发团队把接口文档、设计文档与故障复盘接入检索系统，帮助新成员定位历史上如何处理某个报错。', refs: [{ file: '02-rag-practice.md', phrase: '某研发团队把接口文档、设计文档与故障复盘接入检索系统，帮助新成员定位“某个报错历史上如何处理”。' }] },
      { id: 'rag-fit', label: '模型推断', key: false, text: '对多数企业而言，先从高频、答案稳定且可检索的场景试点，比一次性重构全部知识库更稳妥（整理者推断）。', refs: [] },
      { id: 'rag-failures', label: '原文事实', key: true, text: 'RAG 的失败模式主要有四类：没有检索到正确片段、片段相关但上下文不足、模型忽略检索内容、以及引用缺失或不可核验。', refs: [{ file: '02-rag-practice.md', phrase: 'RAG 的失败模式主要有四类：没有检索到正确片段、片段相关但上下文不足、模型忽略检索内容、以及引用缺失或不可核验。' }] },
      { id: 'ext-longctx', label: '外部补充', key: true, text: '长上下文模型并不必然取代检索；相关研究表明，模型对上下文中部信息的利用会下降，检索与重排仍有价值。', extRef: 'longcontext' },
      { id: 'ext-graphrag', label: '外部补充', key: true, text: 'GraphRAG 通过实体图谱支持全局性与多跳问题，是对朴素向量检索的补充。', extRef: 'graphrag' },
      { id: 'rag-debate', label: '跨源归纳', key: true, text: '关于 RAG 的定位存在两种看法：一种视其为短期工程补丁，另一种视其为长期基础设施；两种看法都承认检索质量与知识治理是基础工作。', refs: [{ file: '01-rag-foundations.md', phrase: 'RAG 不更新模型参数，而是通过更新外部索引来更新知识。' }, { file: '02-rag-practice.md', phrase: '一种观点把 RAG 看作短期的工程补丁，另一种观点则把它看作知识密集型系统的长期基础设施；两种观点都承认，检索质量与知识治理是绕不开的基础工作。' }] },
      { id: 'ext-nist', label: '外部补充', key: true, text: 'NIST AI 风险管理框架以治理、映射、度量与管理四项职能组织 AI 风险管理，可作为 RAG 上线前风险梳理的参考。', extRef: 'nist' },
    ],
    sections: [
      {
        heading: '主题概览', trace: 'rag-def',
        blocks: [
          { claim: 'rag-def' },
          { claim: 'rag-vs-ft' },
          { text: '本简报以两份 RAG 材料为基础，面向准备落地 RAG 的技术负责人：前两章只整理来源事实，第三章起明确区分来源事实、外部补充与整理者推断，便于读者判断每条说法的证据强度。' },
          { text: '阅读提示：来源事实段落的引用编号对应两份本地材料及其段落锚点；标有「外部补充」的段落来自公开论文或工程博客，与本地来源分开呈现；标有“整理者推断”的段落是编写者的判断，不应当作来源结论引用。' },
        ],
      },
      {
        heading: '核心概念', trace: 'rag-components',
        blocks: [
          { claim: 'rag-components' },
          { claim: 'rag-chunk' },
          { claim: 'rag-pipeline' },
          { text: '把组件与流程合起来看，RAG 的工程质量取决于两个循环：一是索引循环（文档更新→切块→重建索引），二是问答循环（查询→召回→重排→生成→评估）。索引循环决定知识是否新鲜，问答循环决定答案是否可靠。' },
          { text: '一个常见的误解是把 RAG 等同于“向量数据库 + 大模型”。从上面的组件与流程可以看出，检索器、重排器与评估器同样重要：召回阶段漏掉正确片段，后续生成再强也无法补救；评估器缺失，则无法判断改动是否真的有效。' },
        ],
      },
      {
        heading: '拓展知识', trace: 'ext-rag-paper',
        blocks: [
          { text: '以下两条为来源材料之外的外部补充，用于补足 RAG 的方法源流与检索优化思路；每条均标注「外部补充」并在文末参考文献给出 URL 与访问日期，不应与来源事实混读。' },
          { claim: 'ext-rag-paper' },
          { claim: 'ext-selfrag' },
          { text: '从方法演进看，RAG 从“检索后拼接上下文”逐步发展为“检索时机与检索结果都可由模型自我评估”，再到工程上通过上下文补全提升召回质量；这些方向共同指向一个结论：检索环节本身值得单独投入。' },
        ],
      },
      {
        heading: '应用与案例', trace: 'rag-customer',
        blocks: [
          { claim: 'rag-customer' },
          { claim: 'rag-rd' },
          { text: '以下一条为工程实践方面的外部补充：' },
          { claim: 'ext-contextual' },
          { claim: 'rag-fit' },
          { text: '两个案例的共同点是：知识有明确来源、问答高频且答案相对稳定。反过来，开放式创作与跨部门复杂决策缺少稳定答案，收益更依赖人工复核，不适合作为首个试点场景。' },
          { text: '从案例中还可以提炼出两条可操作的经验：第一，先把文档按标题与段落整理好，再谈切块与索引；第二，给每个片段保留来源与更新时间，方便在回答中给出可核验的出处。这两条都属于知识治理工作，而非模型调参。' },
        ],
      },
      {
        heading: '前沿与争议', trace: 'rag-failures',
        blocks: [
          { claim: 'rag-failures' },
          { claim: 'ext-longctx' },
          { claim: 'ext-graphrag' },
          { claim: 'rag-debate' },
          { text: '整理者推断：长上下文与 RAG 并非二选一，更现实的做法是按任务所需上下文规模选择检索深度，并在高风险场景保留人工复核（整理者判断，非来源事实）。' },
          { text: '争议焦点可以归纳为三问：检索是否总是必要？检索质量与生成质量如何分别评估？知识治理应该由谁负责？现有材料对这三问都没有唯一答案，因此本简报把相关说法标注为观点而非事实，并建议读者结合自身任务规模做小范围验证。' },
        ],
      },
      {
        heading: '延伸阅读', trace: 'ext-nist',
        blocks: [
          { text: '延伸阅读清单（编号对应文末参考文献）：{{EXT:1}} RAG 原始论文；{{EXT:2}} Self-RAG；{{EXT:3}} 上下文检索工程博客；{{EXT:4}} 长上下文研究；{{EXT:5}} GraphRAG；{{EXT:6}} NIST AI 风险管理框架。' },
          { claim: 'ext-nist' },
          { text: '阅读建议：先读原始论文建立问题意识，再读 Self-RAG 与 GraphRAG 了解两条演进路线，最后结合上下文检索与风险框架思考落地约束。外部资料观点不代表来源材料立场。' },
        ],
      },
    ],
    acceptanceClaim: ['rag-def', 'ext-rag-paper', 'rag-failures', 'ext-nist'],
    referencesHeading: true,
    externalRefs: ['rag', 'selfrag', 'contextual', 'longcontext', 'graphrag', 'nist'],
  },

  /* ------------------------------------------------------------------ q-05 */
  'q-05-custom-template-faithful-md': {
    title: '信息熵与信道容量通用整理',
    presetId: 'custom-template',
    format: 'md',
    extraRequirement: {
      mode: 'faithful',
      operations: ['understand', 'organize'],
      structure: ['第一部分 概述', '第二部分 分析', '第三部分 结论'],
      acceptance: ['覆盖核心结论', '结论有来源依据'],
    },
    fixture: 'sources-md-tiny',
    sources: entropyTinySources,
    briefNote: '受众为需要按自定义模板归档学习笔记的读者。任务是用 custom-template 预设与自定义的三段式结构、两条验收标准，忠实整理两份讲义；结构与验收来自显式参数而非预设默认值。',
    taxonomyNote: '语料按“概述—分析—结论”三段式归类：概述收录熵与信道容量的定义；分析收录熵的性质、香农第二定理与抛硬币例子；结论以跨源归纳收束到“度量与边界”两条主线。',
    planNote: '执行计划：按用户自定义的“第一部分 概述、第二部分 分析、第三部分 结论”三章撰写；不新增预设默认结构。引用策略为 references，结论必须给出可定位的来源引用。',
    claims: [
      { id: 'entropy-def', label: '原文事实', key: true, text: '信息熵是信息论中度量随机变量不确定性的基本量，定义为 H(X) = -Σ p(x) log2 p(x)。', refs: [{ file: '01-entropy-basics.md', phrase: '信息熵是信息论中度量随机变量不确定性的基本量。' }] },
      { id: 'capacity-def', label: '原文事实', key: true, text: '信道容量 C 是在给定信道条件下能够可靠传输信息的最大速率，由香农公式 C = B log2(1 + S/N) 给出。', refs: [{ file: '02-channel-coding.md', phrase: '信道容量 C 是在给定信道条件下能够可靠传输信息的最大速率' }] },
      { id: 'entropy-properties', label: '原文事实', key: true, text: '信息熵具有非负性、可加性与极值性，均匀分布的熵达到最大值 log2 n，确定性变量的熵为 0。', refs: [{ file: '01-entropy-basics.md', phrase: '信息熵具有非负性、可加性与极值性。' }] },
      { id: 'shannon-second', label: '原文事实', key: true, text: '香农第二定理指出，只要传输速率低于信道容量，就存在编码方案使误码率任意小。', refs: [{ file: '02-channel-coding.md', phrase: '香农第二定理指出，只要传输速率低于信道容量，就存在编码方案使误码率任意小' }] },
      { id: 'coin-example', label: '原文事实', key: true, text: '抛硬币例子中，正面概率 p=0.5 时熵取最大值 1 比特，p=0 或 p=1 时熵为 0。', refs: [{ file: '01-entropy-basics.md', phrase: '当 p=0.5 时熵取最大值 1 比特；当 p=0 或 p=1 时熵为 0。' }] },
      { id: 'two-mainlines', label: '跨源归纳', key: true, text: '综合两份讲义，信源侧的熵与信道侧的容量构成信息论的两条主线：前者度量不确定性，后者给出可靠传输的理论上限。', refs: [{ file: '01-entropy-basics.md', phrase: '信息熵是信息论中度量随机变量不确定性的基本量。' }, { file: '02-channel-coding.md', phrase: '信道容量 C 是在给定信道条件下能够可靠传输信息的最大速率' }] },
      { id: 'boundary', label: '原文事实', key: true, text: '信息论提供的是渐近意义下的理论极限，实际系统还受到实现复杂度、时延、功耗与标准兼容性的约束。', refs: [{ file: '02-channel-coding.md', phrase: '信息论提供的是渐近意义下的理论极限，实际系统还受到实现复杂度、时延、功耗与标准兼容性的约束。' }] },
      { id: 'note', label: '模型推断', key: false, text: '整理者提示：若用于课程复习，可把“定义—性质—定理—边界”作为每一节的固定检查清单（整理者归纳，非原文事实）。', refs: [] },
    ],
    sections: [
      {
        heading: '第一部分 概述', trace: 'entropy-def',
        blocks: [
          { text: '本篇按自定义模板整理两份信息论讲义，只做忠实压缩与结构化，不引入源外事实。' },
          { claim: 'entropy-def' },
          { claim: 'capacity-def' },
          { text: '两份讲义分别回答两个问题：信源的平均不确定性如何度量，以及信道在给定条件下最多能可靠传输多快。' },
          { text: '之所以把这两部分放在同一份整理中，是因为它们共享同一套概率语言：熵由概率分布定义，信道容量则在给定信噪比与带宽的条件下由香农公式给出。把定义放在概述部分，可以为后文分析熵的性质与编码定理建立统一记号。' },
        ],
      },
      {
        heading: '第二部分 分析', trace: 'entropy-properties',
        blocks: [
          { claim: 'entropy-properties' },
          { claim: 'shannon-second' },
          { claim: 'coin-example' },
          { text: '从熵的性质可以看到，不确定性随分布均匀程度上升；从香农第二定理可以看到，只要速率低于容量，可靠传输就可以逼近。抛硬币例子把这两个抽象概念落到一个可手算的分布上。' },
          { text: '进一步分析：熵的可加性说明独立信源联合的不确定性等于各自不确定性之和；而信道容量给出的是可靠传输的速率上限，并不是某一具体编码方案的实际码率。二者一个描述“信源有多难压缩”，一个描述“信道有多能传”，在分析时不应混用。' },
          { text: '抛硬币例子还提示了一个易错点：熵的最大值出现在均匀分布，而不是出现在某个极端概率处；当 p=0 或 p=1 时结果是确定的，熵反而为 0。理解这一点有助于在计算题中快速检查结果是否落在合理区间。' },
        ],
      },
      {
        heading: '第三部分 结论', trace: 'two-mainlines',
        blocks: [
          { claim: 'two-mainlines' },
          { claim: 'boundary' },
          { text: '结论：熵是信源侧的度量，容量是信道侧的边界；两者共同构成信息论的骨架。应用时应把公式当作理论极限，而不是工程系统的实际吞吐量。' },
          { claim: 'note' },
          { text: '使用建议：复习时可先写出 H(X) 的定义与单位，再写出香农公式并注明各符号含义，最后用一句话说明“极限不等于工程吞吐量”。本整理不替代原讲义中的推导与习题，若要深入掌握编码定理，仍需回到原文完成计算练习。' },
        ],
      },
    ],
    acceptanceClaim: ['entropy-def', 'two-mainlines'],
    referencesHeading: true,
    externalRefs: [],
  },

  /* ------------------------------------------------------------------ q-06 */
  'q-06-review-handbook-synthesize-md': {
    title: '条件概率与贝叶斯公式复习手册',
    presetId: 'review-handbook',
    format: 'md',
    extraRequirement: { mode: 'synthesize', operations: ['understand', 'organize', 'induce', 'refine', 'digest', 'explain'] },
    fixture: 'sources-review',
    sources: [{ name: '01-probability-review.md', content: PROBABILITY_REVIEW }],
    briefNote: '受众为准备概率论考试的学习者。任务是把条件概率、全概率公式与贝叶斯公式整理成复习手册：学习目标、知识地图、核心概念、例题讲解、易错点、自测题齐备；citationPolicy=none，成稿不得残留引用编号、锚点或内部标记。',
    taxonomyNote: '语料按“条件概率—乘法公式—全概率公式—贝叶斯公式—例题—易错点—自测题”分类；question 单元覆盖例题 1、例题 2 与两道简答题，全部在成稿中得到讲解或自测覆盖。',
    planNote: '执行计划：按六章组织复习手册。核心概念给出四个公式及其适用条件；例题章完整复现两道例题的解题步骤与答案；易错点章对照常见混淆；自测题附答案与解析。citationPolicy=none，正文不保留引用痕迹。',
    claims: [
      { id: 'learning-goal', label: '原文事实', key: true, text: '条件概率把样本空间限制在事件 B 内，贝叶斯公式用于由结果反推原因。', refs: [{ file: '01-probability-review.md', phrase: '条件概率把样本空间限制在 B 内' }] },
      { id: 'knowledge-map', label: '原文事实', key: true, text: '全概率公式按原因分类讨论，贝叶斯公式则把由因求果的计算反过来用于由果溯因。', refs: [{ file: '01-probability-review.md', phrase: '全概率公式的核心是“按原因分类讨论”。' }, { file: '01-probability-review.md', phrase: '它把“由因求果”的全概率计算反过来用于“由果溯因”' }] },
      { id: 'conditional-def', label: '原文事实', key: true, text: '在事件 B 已发生的条件下，事件 A 的条件概率定义为 P(A|B)=P(AB)/P(B)，其中 P(B)>0。', refs: [{ file: '01-probability-review.md', phrase: '在事件 B 已发生的条件下，事件 A 的条件概率定义为 P(A|B)=P(AB)/P(B)，其中 P(B)>0。' }] },
      { id: 'multiplication', label: '原文事实', key: true, text: '乘法公式为 P(AB)=P(B)P(A|B)=P(A)P(B|A)。', refs: [{ file: '01-probability-review.md', phrase: 'P(AB)=P(B)P(A|B)=P(A)P(B|A)' }] },
      { id: 'total-probability', label: '原文事实', key: true, text: '设 B1, B2, …, Bn 构成样本空间的一个划分，则全概率公式为 P(A)=Σ P(Bi)P(A|Bi)。', refs: [{ file: '01-probability-review.md', phrase: '则对任意事件 A 有全概率公式 P(A)=Σ P(Bi)P(A|Bi)' }] },
      { id: 'bayes', label: '原文事实', key: true, text: '贝叶斯公式为 P(Bj|A)=P(Bj)P(A|Bj)/Σ P(Bi)P(A|Bi)。', refs: [{ file: '01-probability-review.md', phrase: '贝叶斯公式为 P(Bj|A)=P(Bj)P(A|Bj)/Σ P(Bi)P(A|Bi)。' }] },
      { id: 'example1', label: '原文事实', key: true, text: '例题 1 中，任取一件产品是次品的概率为 0.032，已知是次品时来自乙线的概率为 0.625。', refs: [{ file: '01-probability-review.md', phrase: '由全概率公式 P(A)=0.6×0.02+0.4×0.05=0.012+0.020=0.032。' }] },
      { id: 'example2', label: '原文事实', key: true, text: '例题 2 中，检测结果为阳性者真正患病的概率约为 8.76%。', refs: [{ file: '01-probability-review.md', phrase: '由贝叶斯公式 P(D|T)=0.01×0.95/(0.01×0.95+0.99×0.10)=0.0095/(0.0095+0.099)=0.0095/0.1085≈0.0876，即约 8.76%。' }] },
      { id: 'pitfall-one', label: '原文事实', key: true, text: 'P(A|B) 与 P(B|A) 的分母不同，不能直接互换，必须通过贝叶斯公式转换。', refs: [{ file: '01-probability-review.md', phrase: '两者分母不同，不能直接互换，必须通过贝叶斯公式转换。' }] },
      { id: 'pitfall-two', label: '原文事实', key: true, text: '使用全概率公式时，划分必须完整且事件两两互斥，否则会重复计算或遗漏。', refs: [{ file: '01-probability-review.md', phrase: '常见错误二：使用全概率公式时划分不完整或事件之间不互斥，导致重复计算或遗漏。' }] },
      { id: 'selftest1', label: '原文事实', key: true, text: '自测题 1：已知 P(A)=0.4，P(B)=0.5，P(A|B)=0.6，则 P(AB)=0.3，P(A∪B)=0.6。', refs: [{ file: '01-probability-review.md', phrase: '答案：P(AB)=P(B)P(A|B)=0.5×0.6=0.3；P(A∪B)=P(A)+P(B)-P(AB)=0.4+0.5-0.3=0.6。' }] },
      { id: 'selftest2', label: '原文事实', key: true, text: '自测题 2：三台机器产量占比 50%、30%、20%，次品率 1%、2%、3%，任取一件为次品的概率为 0.017，是次品时来自第三台机器的概率约为 0.3529。', refs: [{ file: '01-probability-review.md', phrase: '答案：P(A)=0.5×0.01+0.3×0.02+0.2×0.03=0.005+0.006+0.006=0.017；P(B3|A)=0.2×0.03/0.017=0.006/0.017≈0.3529。' }] },
      { id: 'study-tip', label: '模型推断', key: false, text: '复习建议：先独立完成两道例题，再对照解析检查每一步分母与条件，最后用自测题限时检验（整理者建议）。', refs: [] },
    ],
    sections: [
      {
        heading: '学习目标', trace: 'learning-goal',
        blocks: [
          { text: '学完本手册，你应当能够：' },
          { text: '1. 写出条件概率、乘法公式、全概率公式与贝叶斯公式，并说明每个公式的适用条件。\n2. 对“由因求果”和“由果溯因”两类问题选择合适的公式，独立完成计算。\n3. 识别条件方向混淆、划分不完整、特异度误用等常见错误，并能解释答案的实际含义。' },
          { claim: 'learning-goal' },
          { claim: 'study-tip' },
          { text: '本手册对应的常见考试题型包括：条件概率与乘法公式的直接计算、全概率公式的加权求和、贝叶斯公式的反向推断，以及结合实际背景（如检测、抽检）的解释题。阅读顺序建议为：先看知识地图把握公式关系，再读核心概念记牢条件，随后独立做例题，最后用自测题检查掌握程度。' },
        ],
      },
      {
        heading: '知识地图', trace: 'knowledge-map',
        blocks: [
          { claim: 'knowledge-map' },
          { text: '四类公式的关系可以这样记：条件概率是定义，乘法公式由定义直接变形得到；全概率公式把样本空间按原因划分后求加权和；贝叶斯公式则在全概率公式的基础上交换条件方向。' },
          { text: '一条主线：条件概率 → 乘法公式 → 全概率公式 → 贝叶斯公式。例题与自测题都沿这条主线设计，先判断“已知什么、要求什么”，再选公式。' },
          { text: '把这条主线放到解题流程里：第一步，明确事件与已知概率；第二步，判断能否直接代入条件概率或乘法公式；第三步，若问题包含多个互斥原因，用全概率公式求总概率；第四步，若题目给出结果反推原因，用贝叶斯公式。' },
          { text: '与前后章节的联系：本章依赖前一章的概率公理与加法公式，也为后续的随机变量、期望与条件期望提供语言。因此，若对“事件”“样本空间”“互斥”等基本概念不熟，应先回到前一章补足。' },
        ],
      },
      {
        heading: '核心概念', trace: 'conditional-def',
        blocks: [
          { claim: 'conditional-def' },
          { text: '条件概率的关键是“限制样本空间”。计算 P(A|B) 时，把 B 当作新的全集，分母是 P(B) 而不是 1；这也是它与 P(A) 的区别所在。' },
          { claim: 'multiplication' },
          { claim: 'total-probability' },
          { text: '全概率公式的使用前提是划分：B1, …, Bn 两两互斥且并为全集，每个 P(Bi)>0。做题时先检查这两条，再代入加权求和。' },
          { claim: 'bayes' },
          { text: '贝叶斯公式的分子是“某原因下出现结果”的联合概率，分母是所有原因下出现该结果的总概率。分母通常先用全概率公式算出，因此两个公式经常连用。' },
          { text: '推导思路（帮助记忆）：由乘法公式，P(Bj A)=P(Bj)P(A|Bj) 与 P(A)=Σ P(Bi)P(A|Bi) 同时成立。把 P(Bj|A) 按条件概率定义写成 P(Bj A)/P(A)，分子用乘法公式替换，分母用全概率公式替换，就得到贝叶斯公式。' },
          { text: '使用条件清单：使用条件概率前检查 P(B)>0；使用全概率公式前检查划分“两两互斥且并为全集”；使用贝叶斯公式前检查各原因的先验概率与条件概率是否齐全。把这三条检查写在草稿上，可以避免大部分公式适用错误。' },
        ],
      },
      {
        heading: '例题讲解', trace: 'example1',
        blocks: [
          { text: '例题 1（全概率公式 + 贝叶斯公式）：甲、乙两条生产线分别生产 60% 与 40% 的产品，次品率分别为 2% 与 5%。任取一件产品，求它是次品的概率；若已知是次品，求它来自乙线的概率。' },
          { text: '解题步骤：第一步设事件，B1 表示甲线生产，B2 表示乙线生产，A 表示取到次品；第二步写出已知概率 P(B1)=0.6，P(B2)=0.4，P(A|B1)=0.02，P(A|B2)=0.05；第三步用全概率公式求 P(A)；第四步用贝叶斯公式求 P(B2|A)。' },
          { claim: 'example1' },
          { text: '结果解读：次品率为 3.2%。虽然乙线只生产 40% 的产品，但在“已发现是次品”的条件下，它来自乙线的概率达到 62.5%，因为乙线的次品率更高。这正是贝叶斯公式“由果溯因”的作用。' },
          { text: '易错提醒：本题中甲线产量占比更高，但次品条件下乙线的后验概率更高。原因在于贝叶斯公式同时考虑先验概率与似然：乙线的似然 0.05 是甲线 0.02 的 2.5 倍，抵消了先验产量占比的差距。不要把“产量占比”直接当作“次品来源占比”。' },
          { text: '检验方法：把各原因的后验概率相加，应等于 1。本题中 P(B1|A)=0.6×0.02/0.032=0.012/0.032=0.375，与 P(B2|A)=0.625 相加正好为 1，说明计算自洽。' },
          { text: '例题 2（贝叶斯公式与基率）：某疾病患病率为 1%，检测灵敏度为 95%，特异度为 90%。某人检测为阳性，求其真正患病的概率。' },
          { text: '解题步骤：设 D 表示患病，T 表示检测阳性。先由特异度得到 P(T|D̄)=1-0.90=0.10，再用贝叶斯公式：分子为 0.01×0.95=0.0095，分母为 0.0095+0.99×0.10=0.1085，得到约 0.0876。' },
          { claim: 'example2' },
          { text: '结果解读：检测虽为阳性，真正患病的概率仍只有约 8.76%，原因是人群中患病率很低。这说明解释检测结果时必须同时考虑灵敏度、特异度与基率。' },
          { text: '易错提醒：特异度是“未患病者检测为阴性的概率”，不是“检测阴性者未患病的概率”，更不是“检测阳性者患病的概率”。本题中 P(T|D̄)=1-0.90=0.10 是假阳性率，是分母中占主导的一项。' },
          { text: '延伸思考：若把患病率提高到 10% 而保持灵敏度、特异度不变，重新计算可得 P(D|T)=0.1×0.95/(0.1×0.95+0.9×0.10)=0.0095/0.0995≈0.513，阳性后的患病概率显著上升。这说明基率对后验概率的影响很大。' },
        ],
      },
      {
        heading: '易错点', trace: 'pitfall-one',
        blocks: [
          { claim: 'pitfall-one' },
          { text: '记忆方法：P(A|B) 的分母是 B 的概率，P(B|A) 的分母是 A 的概率；两者一般不相等。若已知 P(B|A) 而要求 P(A|B)，应使用贝叶斯公式，并先确认 P(A)、P(B) 等基率。' },
          { claim: 'pitfall-two' },
          { text: '典型表现：把“甲、乙、丙至少发生一个”误当作划分，或把有重叠的事件直接相加。做题时应在草稿上写明划分事件并检查“两两互斥、并为全集”。' },
          { text: '第三类易错点是混淆条件方向：特异度是 P(阴性|未患病)，不是 P(未患病|阴性)；灵敏度是 P(阳性|患病)，不是 P(患病|阳性)。把这两个条件方向写清楚，可以避免大部分解释性错误。' },
          { text: '第四类易错点是把联合概率与条件概率混写：P(AB) 表示 A 与 B 同时发生，取值不会超过 P(A) 或 P(B)；P(A|B) 表示在 B 已发生的范围内 A 发生的比例，可以大于 P(A)。计算前先分清题目问的是“同时发生”还是“在……条件下”。' },
          { text: '第五类易错点是数字代入不完整：用全概率公式时漏掉某一原因项，或用贝叶斯公式时把分母写成单个联合概率。检查办法是看分母是否等于全概率公式的结果，以及后验概率之和是否为 1。' },
        ],
      },
      {
        heading: '自测题', trace: 'selftest1',
        blocks: [
          { text: '自测题 1：设 P(A)=0.4，P(B)=0.5，P(A|B)=0.6，求 P(AB) 与 P(A∪B)。' },
          { claim: 'selftest1' },
          { text: '解析：先用乘法公式求交集，再用加法公式求并集；注意 P(A∪B)=P(A)+P(B)-P(AB)。' },
          { text: '自测题 2：某产品由三台机器生产，产量占比为 50%、30%、20%，次品率分别为 1%、2%、3%。求任取一件为次品的概率；若为次品，它来自第三台机器的概率。' },
          { claim: 'selftest2' },
          { text: '解析：划分 B1、B2、B3 对应三台机器，A 表示取到次品。先用全概率公式得到 P(A)=0.017，再用贝叶斯公式求 P(B3|A)。注意第三台机器产量占比最小，但次品率最高。' },
          { text: '自测题 3（口头检验）：用自己的话说明“为什么检测阳性不等于患病概率高”。能够同时提到灵敏度、特异度与患病率（基率）三点，即说明概念掌握到位。' },
          { text: '自测题 4：设 P(A)=0.5，P(B)=0.4，P(A|B)=0.3，求 P(B|A) 与 P(A∪B)。' },
          { text: '答案与解析：由乘法公式 P(AB)=P(B)P(A|B)=0.4×0.3=0.12；由条件概率定义 P(B|A)=P(AB)/P(A)=0.12/0.5=0.24；由加法公式 P(A∪B)=P(A)+P(B)-P(AB)=0.5+0.4-0.12=0.78。本题检查条件方向与交集计算。' },
          { text: '自测题 5：甲、乙两个盒子分别有 3 红 2 白与 2 红 3 白共 10 个球。随机选一个盒子，再从中任取一球，求取到红球的概率；若取到红球，它来自甲盒的概率是多少？' },
          { text: '答案与解析：设 B1、B2 表示选中甲盒、乙盒，P(B1)=P(B2)=0.5；A 表示取到红球，P(A|B1)=3/5，P(A|B2)=2/5。由全概率公式 P(A)=0.5×0.6+0.5×0.4=0.5；由贝叶斯公式 P(B1|A)=0.5×0.6/0.5=0.6。结果说明红球来自甲盒的概率与其红球比例一致。' },
        ],
      },
    ],
    acceptanceClaim: ['learning-goal', 'conditional-def', 'example1', 'selftest1', 'pitfall-one'],
    referencesHeading: false,
    externalRefs: [],
  },

  /* ------------------------------------------------------------------ q-07 */
  'q-07-open-book-default-html': {
    title: '应用密码学开卷资料（全题型）',
    presetId: 'open-book',
    format: 'html',
    extraRequirement: {
      mode: 'synthesize',
      operations: ['understand', 'organize', 'induce', 'refine', 'digest', 'explain'],
      structure: ['开卷使用说明与检索策略', '知识地图与目录', '核心概念与公式速查', '分题型答题模板', '典型例题与解析', '易错点与辨析', '开卷自测与答案'],
      parameters: {
        questionTypes: ['choice', 'fill', 'judge', 'short-answer'],
        toc: ['开卷使用说明与检索策略', '知识地图与目录', '核心概念与公式速查', '分题型答题模板', '典型例题与解析', '易错点与辨析', '开卷自测与答案'],
      },
      directories: { work: '_dsh' },
    },
    fixture: 'sources-openbook',
    sources: [{ name: '01-crypto-openbook.md', content: CRYPTO_OPENBOOK }],
    briefNote: '受众为开卷考试考生。任务是把应用密码学笔记整理为七章开卷资料：覆盖选择、填空、判断、简答四类题型的答题模板与例题，核心概念与公式集中速查；html 单文件、离线、无脚本；citationPolicy=none，正文无引用痕迹。',
    taxonomyNote: '语料按“基本目标与威胁模型—对称密码—公钥密码—哈希/MAC/签名—密钥交换与 PKI—题型与答题要点”分类；question 单元覆盖选择 2 题、填空 1 题、判断 1 题、简答 1 题。',
    planNote: '执行计划：严格按七章 toc 组织 html 开卷资料。知识地图与目录给出检索路径；核心概念与公式速查把定义、公式与性质集中呈现；分题型答题模板覆盖 choice/fill/judge/short-answer 全部四类；典型例题与解析、易错点辨析、开卷自测与答案依次展开。',
    claims: [
      { id: 'threat-model', label: '原文事实', key: true, text: '分析密码系统时需要明确威胁模型：攻击者能窃听哪些信道、能否主动篡改、能否获取明文与密文的样本、计算能力如何。', refs: [{ file: '01-crypto-openbook.md', phrase: '分析密码系统时需要明确威胁模型：攻击者能窃听哪些信道、能否主动篡改、能否获取明文与密文的样本、计算能力如何。' }] },
      { id: 'crypto-goals', label: '原文事实', key: true, text: '密码学的基本目标包括机密性、完整性、身份认证与不可否认性。', refs: [{ file: '01-crypto-openbook.md', phrase: '密码学的基本目标包括机密性、完整性、身份认证与不可否认性。' }] },
      { id: 'aes', label: '原文事实', key: true, text: 'AES 支持 128、192 与 256 位密钥，是目前广泛使用的分组密码标准。', refs: [{ file: '01-crypto-openbook.md', phrase: 'AES 支持 128、192 与 256 位密钥，是目前广泛使用的分组密码标准。' }] },
      { id: 'ecb', label: '原文事实', key: true, text: 'ECB 模式对相同明文块产生相同密文块，会泄露明文结构，不应单独使用。', refs: [{ file: '01-crypto-openbook.md', phrase: 'ECB 模式对相同明文块产生相同密文块，会泄露明文结构，不应单独使用；' }] },
      { id: 'rsa', label: '原文事实', key: true, text: 'RSA 的安全性基于大整数分解困难问题，加密为 c ≡ m^e (mod n)，解密为 m ≡ c^d (mod n)。', refs: [{ file: '01-crypto-openbook.md', phrase: 'RSA 的安全性基于大整数分解困难问题：' }] },
      { id: 'ecc', label: '原文事实', key: true, text: '在相同安全强度下，ECC 的密钥长度与计算开销通常小于 RSA。', refs: [{ file: '01-crypto-openbook.md', phrase: '在相同安全强度下，ECC 的密钥长度与计算开销通常小于 RSA' }] },
      { id: 'hash', label: '原文事实', key: true, text: 'MD5 与 SHA-1 已因碰撞攻击不适合安全用途。', refs: [{ file: '01-crypto-openbook.md', phrase: 'MD5 与 SHA-1 已因碰撞攻击不适合安全用途。' }] },
      { id: 'mac', label: '原文事实', key: true, text: 'MAC 不能提供不可否认性，因为双方共享同一密钥。', refs: [{ file: '01-crypto-openbook.md', phrase: 'MAC 不能提供不可否认性，因为双方共享同一密钥。' }] },
      { id: 'signature', label: '原文事实', key: true, text: '数字签名使用私钥生成签名、公钥验证签名，可提供完整性、身份认证与不可否认性。', refs: [{ file: '01-crypto-openbook.md', phrase: '数字签名使用私钥生成签名、公钥验证签名，可提供完整性、身份认证与不可否认性。' }] },
      { id: 'dh', label: '原文事实', key: true, text: '原始 DH 不提供身份认证，容易受到中间人攻击，实际使用需要结合签名或预共享密钥进行认证。', refs: [{ file: '01-crypto-openbook.md', phrase: '原始 DH 不提供身份认证，容易受到中间人攻击' }] },
      { id: 'hybrid', label: '原文事实', key: true, text: '实际协议常采用混合加密：用公钥密码协商或封装对称会话密钥，再用对称密码加密大量数据。', refs: [{ file: '01-crypto-openbook.md', phrase: '用公钥密码协商或封装对称会话密钥，再用对称密码加密大量数据' }] },
      { id: 'choice-template', label: '原文事实', key: true, text: '选择题 1 的正确答案是 B：AES 是对称分组密码，支持 128、192、256 位密钥，ECB 模式会泄露相同明文块的结构。', refs: [{ file: '01-crypto-openbook.md', phrase: '答案：B。解析：AES 是对称分组密码；ECB 模式会泄露相同明文块的结构' }] },
      { id: 'fill-template', label: '原文事实', key: true, text: '填空题 1 的答案是 ECB：ECB 模式对相同明文块产生相同密文块，不使用链接或随机化。', refs: [{ file: '01-crypto-openbook.md', phrase: '答案：ECB。解析：ECB 模式不使用链接或随机化，相同输入映射为相同输出。' }] },
      { id: 'judge-template', label: '原文事实', key: true, text: '判断题 1 的答案是错误：HMAC 使用双方共享密钥，任何一方都能生成标签，因此不能提供不可否认性。', refs: [{ file: '01-crypto-openbook.md', phrase: '答案：错误。解析：HMAC 使用双方共享密钥，任何一方都能生成标签' }] },
      { id: 'short-template', label: '原文事实', key: true, text: '简答题 1 的答案要点是：公钥密码便于密钥分发但速度较慢，对称密码速度快、适合加密大量数据，因此用公钥密码协商或封装会话密钥。', refs: [{ file: '01-crypto-openbook.md', phrase: '答案要点：公钥密码便于密钥分发但速度较慢；对称密码速度快、适合加密大量数据' }] },
      { id: 'example-choice1', label: '原文事实', key: true, text: '例题：下列关于 AES 的说法正确的是（ B ）。AES 是对称分组密码，支持 128、192、256 位密钥；ECB 模式会泄露相同明文块的结构，不宜单独使用。', refs: [{ file: '01-crypto-openbook.md', phrase: '答案：B。解析：AES 是对称分组密码' }] },
      { id: 'example-fill', label: '原文事实', key: true, text: '例题：分组密码的 ECB 模式对相同明文块产生相同密文块，容易泄露明文结构。', refs: [{ file: '01-crypto-openbook.md', phrase: '答案：ECB。解析：ECB 模式不使用链接或随机化，相同输入映射为相同输出。' }] },
      { id: 'example-judge', label: '原文事实', key: true, text: '例题：HMAC 不能提供不可否认性，因为双方共享同一密钥，任何一方都能生成标签。', refs: [{ file: '01-crypto-openbook.md', phrase: '答案：错误。解析：HMAC 使用双方共享密钥' }] },
      { id: 'example-short', label: '原文事实', key: true, text: '例题：混合加密用公钥密码协商或封装会话密钥，再用对称密码加密数据，兼顾安全性与效率。', refs: [{ file: '01-crypto-openbook.md', phrase: '因此用公钥密码协商或封装会话密钥，再用对称密码加密数据，兼顾安全性与效率。' }] },
      { id: 'pitfall-nonce', label: '原文事实', key: true, text: '使用流密码时必须保证同一密钥下随机数（nonce）不重复，否则可导致密钥流复用与明文泄露。', refs: [{ file: '01-crypto-openbook.md', phrase: '使用流密码时必须保证同一密钥下随机数（nonce）不重复，否则可导致密钥流复用与明文泄露。' }] },
      { id: 'pitfall-fill', label: '原文事实', key: true, text: 'RSA 实际使用中需要填充方案（如 OAEP）避免确定性加密带来的风险。', refs: [{ file: '01-crypto-openbook.md', phrase: '实际使用中需要填充方案（如 OAEP）避免确定性加密带来的风险。' }] },
      { id: 'selftest-short', label: '原文事实', key: true, text: '用公钥密码协商或封装会话密钥，再用对称密码加密数据，兼顾安全性与效率。', refs: [{ file: '01-crypto-openbook.md', phrase: '因此用公钥密码协商或封装会话密钥，再用对称密码加密数据，兼顾安全性与效率。' }] },
      { id: 'exam-tip', label: '模型推断', key: false, text: '开卷答题建议：先写定义与公式，再列关键步骤，最后写结论与易错点提醒（整理者建议）。', refs: [] },
    ],
    sections: [
      {
        heading: '开卷使用说明与检索策略', trace: 'threat-model',
        blocks: [
          { text: '本资料按七章组织，覆盖选择、填空、判断、简答四类题型。开卷使用时建议按以下顺序检索：' },
          { text: '1. 先查目录与知识地图，确认题目属于哪个主题；\n2. 再到“核心概念与公式速查”抄录定义与公式；\n3. 按题型查“分题型答题模板”组织答案结构；\n4. 最后对照“易错点与辨析”检查方向混淆与前提条件。' },
          { claim: 'threat-model' },
          { claim: 'exam-tip' },
        ],
      },
      {
        heading: '知识地图与目录', trace: 'crypto-goals',
        blocks: [
          { claim: 'crypto-goals' },
          { text: '知识地图：本资料分为五条主线——① 基本目标与威胁模型；② 对称密码（AES、工作模式、流密码）；③ 公钥密码（RSA、ECC、混合加密）；④ 哈希、MAC 与数字签名；⑤ 密钥交换与 PKI。章节与主线对应关系如下：开卷使用说明→检索策略；知识地图与目录→主线总览；核心概念与公式速查→①②③④⑤的定义与公式；分题型答题模板→四类题型；典型例题与解析→例题；易错点与辨析→高频混淆；开卷自测与答案→自测。' },
          { text: '延伸阅读：NIST 后量子密码项目主页（https://csrc.nist.gov/projects/post-quantum-cryptography）汇总了后量子标准与迁移指南，可在掌握经典公钥密码后继续阅读。' },
        ],
      },
      {
        heading: '核心概念与公式速查', trace: 'aes',
        blocks: [
          { claim: 'aes' },
          { claim: 'ecb' },
          { claim: 'rsa' },
          { claim: 'ecc' },
          { text: '速查表（对称密码）：DES 有效密钥 56 位，已不适合新系统；AES 密钥 128/192/256 位；CBC 需要正确管理 IV；CTR 可并行；GCM 提供认证，属于认证加密模式。流密码必须保证同一密钥下 nonce 不重复。' },
          { claim: 'hash' },
          { claim: 'mac' },
          { claim: 'signature' },
          { text: '速查表（公钥与协议）：RSA 基于大整数分解，加密 c ≡ m^e (mod n)、解密 m ≡ c^d (mod n)，实际使用需 OAEP 等填充；ECC 基于椭圆曲线离散对数，相同安全强度下密钥更短；签名算法示例包括 RSA-PSS、ECDSA 与 Ed25519；口令存储应加盐并使用 Argon2、bcrypt 或 PBKDF2 等慢哈希。' },
          { claim: 'dh' },
          { claim: 'hybrid' },
        ],
      },
      {
        heading: '分题型答题模板', trace: 'choice-template',
        blocks: [
          { text: '本资料覆盖的四类题型及答题模板如下：' },
          { text: '【选择题模板】① 圈出题干关键词，定位考点；② 逐项判断，先用定义排除明显错误项；③ 对剩余选项比较前提条件（如“可否单独使用”“是否提供不可否认性”）；④ 写下选项字母并保留一句依据。常见陷阱：把对称/非对称、MAC/签名、加密/签名混用。' },
          { text: '【填空题模板】① 先写术语全称或标准缩写；② 核对“模式/算法/属性”是否与题干匹配；③ 若为协议或模式名称，写标准写法（如 ECB、CBC、GCM、OAEP）。' },
          { text: '【判断题模板】① 先找绝对化词（“一定”“所有”“可以任意”）；② 检查条件方向是否被偷换；③ 用定义或反例说明理由，例如“HMAC 使用共享密钥，不能提供不可否认性”。' },
          { text: '【简答题模板】① 下定义/点明结论；② 分 2–3 条给理由或步骤；③ 用一句话收束到题目场景（如“兼顾安全性与效率”）。' },
          { claim: 'choice-template' },
          { claim: 'fill-template' },
          { claim: 'judge-template' },
          { claim: 'short-template' },
        ],
      },
      {
        heading: '典型例题与解析', trace: 'example-choice1',
        blocks: [
          { text: '【选择题例题】下列关于 AES 的说法正确的是（ ）。A. AES 是非对称密码算法 B. AES 支持 128、192、256 位密钥 C. AES 的 ECB 模式适合直接加密长消息 D. AES 的密钥长度固定为 64 位。' },
          { claim: 'example-choice1' },
          { text: '解法：A 错误，AES 是对称分组密码；B 正确，AES 支持三种密钥长度；C 错误，ECB 对相同明文块产生相同密文块，会泄露结构；D 错误，AES 密钥长度不是固定的 64 位。故选 B。' },
          { text: '【填空题例题】分组密码的 ____ 模式对相同明文块产生相同密文块，容易泄露明文结构。' },
          { claim: 'example-fill' },
          { text: '解法：抓住“相同明文块产生相同密文块”这一特征，对应 ECB 模式；解析中可补充“不使用链接或随机化，相同输入映射为相同输出”。' },
          { text: '【判断题例题】HMAC 可以提供不可否认性。' },
          { claim: 'example-judge' },
          { text: '解法：看到“不可否认性”先想“是否使用私钥签名”。HMAC 使用双方共享密钥，任何一方都能生成标签，因此不能证明消息由特定一方发出；不可否认性需要数字签名。故判断为错误。' },
          { text: '【简答题例题】简述为什么实际协议常采用“公钥密码 + 对称密码”的混合加密。' },
          { claim: 'example-short' },
          { text: '解法：按模板分三点作答——公钥密码便于密钥分发但速度较慢；对称密码速度快、适合加密大量数据；两者结合即用公钥密码协商或封装会话密钥，再用对称密码加密数据，兼顾安全性与效率。' },
        ],
      },
      {
        heading: '易错点与辨析', trace: 'pitfall-nonce',
        blocks: [
          { claim: 'pitfall-nonce' },
          { claim: 'pitfall-fill' },
          { text: '辨析 1：对称密码 vs 公钥密码。对称密码加解密同一密钥，速度快，适合数据加密；公钥密码公钥公开、私钥保密，适合密钥分发与签名。题目问“AES 是否非对称”时应立即否定。' },
          { text: '辨析 2：MAC vs 数字签名。MAC 使用共享密钥，提供完整性与来源认证但不能不可否认；数字签名使用私钥，提供完整性、身份认证与不可否认性。判断题中的“HMAC 可不可否认”是高频错点。' },
          { text: '辨析 3：加密 vs 签名。RSA 既可以用于加密也可以用于签名，但用途不同：加密用公钥、解密用私钥；签名用私钥生成、公钥验证。答题时先看题目问的是机密性还是不可否认性。' },
          { text: '辨析 4：ECB vs CBC/GCM。ECB 对相同明文块产生相同密文块，泄露结构；CBC 需要正确管理 IV；GCM 在 CTR 基础上提供认证。问“哪种模式适合直接加密长消息”时应排除 ECB。' },
        ],
      },
      {
        heading: '开卷自测与答案', trace: 'selftest-short',
        blocks: [
          { text: '自测题 1（选择）：RSA 的安全性主要基于以下哪个困难问题？（ ）A. 离散对数问题 B. 大整数分解问题 C. 格上最短向量问题 D. 哈希碰撞问题。答案：B。解析：RSA 基于大整数分解困难问题；椭圆曲线密码基于椭圆曲线离散对数问题。' },
          { text: '自测题 2（选择）：分组密码的 ECB 模式的主要问题是（ ）。A. 无法解密 B. 相同明文块产生相同密文块 C. 不能用于 AES D. 必须使用公钥。答案：B。解析：ECB 不使用链接或随机化，相同明文块映射为相同密文块，会泄露明文结构。' },
          { text: '自测题 3（填空）：使用流密码时，同一密钥下 ____ 不得重复，否则可能导致密钥流复用。答案：随机数（nonce）。解析：nonce 重复会使密钥流复用，进而泄露明文。' },
          { text: '自测题 4（判断）：MAC 可以提供不可否认性。答案：错误。解析：MAC 使用共享密钥，双方都能生成标签，不能证明消息由特定一方发出；不可否认性需要数字签名。' },
          { text: '自测题 5（简答）：简述混合加密的基本做法与理由。' },
          { claim: 'selftest-short' },
          { text: '答案要点：先用公钥密码协商或封装对称会话密钥，再用对称密码加密数据。理由是公钥密码便于密钥分发但速度较慢，对称密码速度快、适合加密大量数据，两者结合可兼顾安全性与效率。' },
        ],
      },
    ],
    acceptanceClaim: ['choice-template', 'aes', 'example-choice1', 'threat-model'],
    referencesHeading: false,
    externalRefs: [],
  },

  /* ------------------------------------------------------------------ q-08 */
  'q-08-open-book-variant-html': {
    title: '应用密码学开卷资料（选择与判断专项）',
    presetId: 'open-book',
    format: 'html',
    extraRequirement: {
      mode: 'synthesize',
      operations: ['understand', 'organize', 'induce', 'refine', 'digest', 'explain'],
      structure: ['知识地图与目录', '分题型答题模板', '典型例题与解析', '开卷自测与答案'],
      parameters: {
        questionTypes: ['choice', 'judge'],
        toc: ['知识地图与目录', '分题型答题模板', '典型例题与解析', '开卷自测与答案'],
      },
      directories: { work: '_dsh' },
    },
    fixture: 'sources-openbook',
    sources: [{ name: '01-crypto-openbook.md', content: CRYPTO_OPENBOOK }],
    briefNote: '受众为开卷考试考生，本变体为“选择 + 判断”专项。任务：只按四章 toc 组织 html 开卷资料，分题型模板与例题只覆盖 choice 与 judge 两类；不得沿用默认七章或填空/简答模板。citationPolicy=none，正文无引用痕迹。',
    taxonomyNote: '语料按“基本目标—对称密码—公钥密码—哈希/MAC/签名—密钥交换”分类。本变体 scope 仅 choice 与 judge：源材料中的 fill、short-answer question 单元标记为 out-of-scope（excluded），不纳入成稿；choice 与 judge 单元全部覆盖。',
    planNote: '执行计划：按四章 toc 组织：知识地图与目录、分题型答题模板（仅选择题与判断题）、典型例题与解析（仅选择与判断）、开卷自测与答案（仅选择与判断）。目录、模板与例题均不出现填空/简答题型。',
    claims: [
      { id: 'crypto-goals', label: '原文事实', key: true, text: '密码学的基本目标包括机密性、完整性、身份认证与不可否认性。', refs: [{ file: '01-crypto-openbook.md', phrase: '密码学的基本目标包括机密性、完整性、身份认证与不可否认性。' }] },
      { id: 'aes', label: '原文事实', key: true, text: 'AES 支持 128、192 与 256 位密钥，是目前广泛使用的分组密码标准。', refs: [{ file: '01-crypto-openbook.md', phrase: 'AES 支持 128、192 与 256 位密钥，是目前广泛使用的分组密码标准。' }] },
      { id: 'ecb', label: '原文事实', key: true, text: 'ECB 模式对相同明文块产生相同密文块，会泄露明文结构，不应单独使用。', refs: [{ file: '01-crypto-openbook.md', phrase: 'ECB 模式对相同明文块产生相同密文块，会泄露明文结构，不应单独使用；' }] },
      { id: 'rsa', label: '原文事实', key: true, text: 'RSA 的安全性基于大整数分解困难问题，加密为 c ≡ m^e (mod n)，解密为 m ≡ c^d (mod n)。', refs: [{ file: '01-crypto-openbook.md', phrase: 'RSA 的安全性基于大整数分解困难问题：' }] },
      { id: 'ecc', label: '原文事实', key: true, text: '在相同安全强度下，ECC 的密钥长度与计算开销通常小于 RSA。', refs: [{ file: '01-crypto-openbook.md', phrase: '在相同安全强度下，ECC 的密钥长度与计算开销通常小于 RSA' }] },
      { id: 'hash', label: '原文事实', key: true, text: 'MD5 与 SHA-1 已因碰撞攻击不适合安全用途。', refs: [{ file: '01-crypto-openbook.md', phrase: 'MD5 与 SHA-1 已因碰撞攻击不适合安全用途。' }] },
      { id: 'mac', label: '原文事实', key: true, text: 'MAC 不能提供不可否认性，因为双方共享同一密钥。', refs: [{ file: '01-crypto-openbook.md', phrase: 'MAC 不能提供不可否认性，因为双方共享同一密钥。' }] },
      { id: 'signature', label: '原文事实', key: true, text: '数字签名使用私钥生成签名、公钥验证签名，可提供完整性、身份认证与不可否认性。', refs: [{ file: '01-crypto-openbook.md', phrase: '数字签名使用私钥生成签名、公钥验证签名，可提供完整性、身份认证与不可否认性。' }] },
      { id: 'hybrid', label: '原文事实', key: true, text: '实际协议常采用混合加密：用公钥密码协商或封装对称会话密钥，再用对称密码加密大量数据。', refs: [{ file: '01-crypto-openbook.md', phrase: '用公钥密码协商或封装对称会话密钥，再用对称密码加密大量数据' }] },
      { id: 'choice-template', label: '原文事实', key: true, text: '选择题 1 的正确答案是 B：AES 是对称分组密码，支持 128、192、256 位密钥，ECB 模式会泄露相同明文块的结构。', refs: [{ file: '01-crypto-openbook.md', phrase: '答案：B。解析：AES 是对称分组密码；ECB 模式会泄露相同明文块的结构' }] },
      { id: 'judge-template', label: '原文事实', key: true, text: '判断题 1 的答案是错误：HMAC 使用双方共享密钥，任何一方都能生成标签，因此不能提供不可否认性。', refs: [{ file: '01-crypto-openbook.md', phrase: '答案：错误。解析：HMAC 使用双方共享密钥，任何一方都能生成标签' }] },
      { id: 'example-choice1', label: '原文事实', key: true, text: '例题：下列关于 AES 的说法正确的是（ B ）。AES 是对称分组密码，支持 128、192、256 位密钥；ECB 模式会泄露相同明文块的结构，不宜单独使用。', refs: [{ file: '01-crypto-openbook.md', phrase: '答案：B。解析：AES 是对称分组密码' }] },
      { id: 'example-choice2', label: '原文事实', key: true, text: '例题：RSA 的安全性主要基于大整数分解问题（ B ）。', refs: [{ file: '01-crypto-openbook.md', phrase: '答案：B。解析：RSA 基于大整数分解困难问题' }] },
      { id: 'example-judge', label: '原文事实', key: true, text: '例题：HMAC 不能提供不可否认性，因为双方共享同一密钥，任何一方都能生成标签。', refs: [{ file: '01-crypto-openbook.md', phrase: '答案：错误。解析：HMAC 使用双方共享密钥' }] },
      { id: 'selftest-choice', label: '原文事实', key: true, text: '自测选择题：AES 是对称分组密码，ECB 模式会泄露相同明文块的结构，不宜单独使用。', refs: [{ file: '01-crypto-openbook.md', phrase: 'AES 是对称分组密码；ECB 模式会泄露相同明文块的结构，不宜单独使用' }] },
      { id: 'selftest-judge', label: '原文事实', key: true, text: '自测判断题：MAC 使用共享密钥，不能提供不可否认性。', refs: [{ file: '01-crypto-openbook.md', phrase: 'MAC 不能提供不可否认性，因为双方共享同一密钥。' }] },
      { id: 'exam-tip', label: '模型推断', key: false, text: '开卷答题建议：选择题先排除绝对化选项，判断题先找方向混淆（整理者建议）。', refs: [] },
    ],
    sections: [
      {
        heading: '知识地图与目录', trace: 'crypto-goals',
        blocks: [
          { claim: 'crypto-goals' },
          { text: '本变体为“选择 + 判断”专项，只覆盖两类题型；目录共四章：知识地图与目录、分题型答题模板、典型例题与解析、开卷自测与答案。' },
          { text: '知识地图：① 基本目标与威胁模型；② 对称密码（AES、ECB/CBC/GCM、流密码 nonce）；③ 公钥密码（RSA、ECC、混合加密）；④ 哈希、MAC 与数字签名；⑤ 密钥交换与 PKI。选择题常考“算法归属/模式特征/困难问题”，判断题常考“MAC 与签名、加密与签名、ECB 与 CBC”的方向与属性混淆。' },
          { text: '核心概念速查（选择题高频）：' },
          { claim: 'aes' },
          { claim: 'ecb' },
          { claim: 'rsa' },
          { claim: 'ecc' },
          { claim: 'hash' },
          { claim: 'mac' },
          { claim: 'signature' },
          { claim: 'hybrid' },
          { text: '速查对照：DES 有效密钥 56 位，已不适合新系统；CBC 需要正确管理 IV；CTR 可并行；GCM 在 CTR 基础上提供认证；流密码必须保证同一密钥下 nonce 不重复。MAC 使用共享密钥，不能提供不可否认性；数字签名使用私钥，可提供不可否认性。' },
          { text: '延伸阅读：NIST 后量子密码项目主页（https://csrc.nist.gov/projects/post-quantum-cryptography）汇总了后量子标准与迁移指南，可在掌握经典公钥密码后继续阅读。' },
          { claim: 'exam-tip' },
        ],
      },
      {
        heading: '分题型答题模板', trace: 'choice-template',
        blocks: [
          { text: '本变体只覆盖选择题与判断题两类题型；填空题与简答题模板不在本变体范围内。' },
          { text: '【选择题模板】① 圈出题干关键词，定位考点；② 逐项判断，先用定义排除明显错误项；③ 对剩余选项比较前提条件（如“可否单独使用”“是否提供不可否认性”）；④ 写下选项字母并保留一句依据。常见陷阱：把对称/非对称、MAC/签名、加密/签名混用。' },
          { text: '【判断题模板】① 先找绝对化词（“一定”“所有”“可以任意”）；② 检查条件方向是否被偷换；③ 用定义或反例说明理由，例如“HMAC 使用共享密钥，不能提供不可否认性”。' },
          { claim: 'choice-template' },
          { claim: 'judge-template' },
          { text: '选择题干扰项设计通常有三类：偷换算法类别（把 AES 说成非对称）、偷换模式特性（把 ECB 说成适合长消息）、偷换困难问题（把 RSA 说成基于离散对数）。判断题则常把“MAC”与“数字签名”互换，或把“加密”与“签名”的密钥方向写反。答题时先判断题目考的是哪一类混淆，再回到定义。' },
        ],
      },
      {
        heading: '典型例题与解析', trace: 'example-choice1',
        blocks: [
          { text: '【选择题例题 1】下列关于 AES 的说法正确的是（ ）。A. AES 是非对称密码算法 B. AES 支持 128、192、256 位密钥 C. AES 的 ECB 模式适合直接加密长消息 D. AES 的密钥长度固定为 64 位。' },
          { claim: 'example-choice1' },
          { text: '解法：A 错误，AES 是对称分组密码；B 正确；C 错误，ECB 对相同明文块产生相同密文块，会泄露结构；D 错误，AES 密钥长度不是固定的 64 位。故选 B。' },
          { text: '【选择题例题 2】RSA 的安全性主要基于以下哪个困难问题？（ ）A. 离散对数问题 B. 大整数分解问题 C. 格上最短向量问题 D. 哈希碰撞问题。' },
          { claim: 'example-choice2' },
          { text: '解法：RSA 基于大整数分解困难问题；椭圆曲线密码基于椭圆曲线离散对数困难问题。故选 B。' },
          { text: '【判断题例题】HMAC 可以提供不可否认性。' },
          { claim: 'example-judge' },
          { text: '解法：HMAC 使用双方共享密钥，任何一方都能生成标签，不能证明消息由特定一方发出；不可否认性需要数字签名。故判断为错误。' },
          { text: '【选择题例题 3】在相同安全强度下，与 RSA 相比，椭圆曲线密码（ECC）的典型特点是（ ）。A. 密钥更长但速度更快 B. 密钥更短且计算开销通常更小 C. 不依赖困难问题 D. 只能用于加密不能用于签名。' },
          { text: '解法：ECC 基于椭圆曲线离散对数困难问题，在相同安全强度下密钥长度与计算开销通常小于 RSA，并可用于 ECDSA、EdDSA 等签名与 ECDH 密钥交换。故选 B。' },
          { text: '【判断题例题 2】ECB 模式对相同明文块产生相同密文块，容易泄露明文结构。' },
          { text: '解法：正确。ECB 不使用链接或随机化，相同输入映射为相同输出，因此适合作为“识别错误说法”的反例；但实际加密长消息时不应单独使用 ECB。' },
        ],
      },
      {
        heading: '开卷自测与答案', trace: 'selftest-choice',
        blocks: [
          { text: '自测题 1（选择）：RSA 的安全性主要基于以下哪个困难问题？（ ）A. 离散对数问题 B. 大整数分解问题 C. 格上最短向量问题 D. 哈希碰撞问题。答案：B。解析：RSA 基于大整数分解困难问题；椭圆曲线密码基于椭圆曲线离散对数问题。' },
          { text: '自测题 2（选择）：分组密码的 ECB 模式的主要问题是（ ）。A. 无法解密 B. 相同明文块产生相同密文块 C. 不能用于 AES D. 必须使用公钥。答案：B。解析：ECB 不使用链接或随机化，相同明文块映射为相同密文块，会泄露明文结构。' },
          { text: '自测题 3（判断）：MAC 可以提供不可否认性。答案：错误。解析：MAC 使用共享密钥，双方都能生成标签，不能证明消息由特定一方发出；不可否认性需要数字签名。' },
          { text: '自测题 4（判断）：ECB 模式对相同明文块产生相同密文块，容易泄露明文结构。答案：正确。解析：ECB 不使用链接或随机化，相同输入映射为相同输出。' },
          { claim: 'selftest-choice' },
          { claim: 'selftest-judge' },
          { text: '自测复盘：选择题若不确定，先用“对称/非对称”“共享密钥/公私钥”“是否提供不可否认性”三条判据排除；判断题看到“可提供不可否认性”先检查是否使用私钥签名。' },
          { text: '自测题 5（选择）：下列哪一项属于认证加密模式？（ ）A. ECB B. CBC C. GCM D. DES。答案：C。解析：GCM 在 CTR 基础上提供认证，属于认证加密模式；ECB、CBC 本身不提供认证，DES 是分组密码算法而非工作模式。' },
          { text: '自测题 6（判断）：在相同安全强度下，ECC 的密钥长度通常比 RSA 更长。答案：错误。解析：在相同安全强度下，ECC 的密钥长度与计算开销通常小于 RSA，例如约 256 位 ECC 密钥可提供与约 3072 位 RSA 相近的安全强度。' },
          { text: '自测题 7（选择）：下列关于 MAC 与数字签名的说法正确的是（ ）。A. 两者都能提供不可否认性 B. MAC 使用共享密钥，不能提供不可否认性 C. 数字签名使用公钥生成签名 D. MAC 必须使用公钥验证。答案：B。解析：MAC 使用共享密钥，双方都能生成标签，不能提供不可否认性；数字签名使用私钥生成、公钥验证；MAC 使用共享密钥验证。' },
          { text: '自测题 8（判断）：RSA 的实际使用需要填充方案（如 OAEP）来避免确定性加密带来的风险。答案：正确。解析：确定性 RSA 加密对相同明文产生相同密文，容易受到选择明文等攻击，实际使用需要 OAEP 等填充方案。' },
          { text: '自测题 9（选择）：使用流密码时，同一密钥下必须保证下列哪一项不重复？（ ）A. 明文长度 B. 随机数（nonce） C. 密文长度 D. 哈希摘要。答案：B。解析：同一密钥下 nonce 重复会导致密钥流复用，进而泄露明文。' },
        ],
      },
    ],
    acceptanceClaim: ['choice-template', 'crypto-goals', 'example-choice1', 'selftest-choice'],
    referencesHeading: false,
    externalRefs: [],
    coverageExclusions: { question: ['填空题', '简答题'] },
  },

  /* ------------------------------------------------------------------ q-09 */
  'q-09-ppt2book-faithful-md': {
    title: '信息安全导论：从密码学到访问控制',
    presetId: 'ppt2book',
    format: 'md',
    extraRequirement: {
      mode: 'faithful',
      operations: ['understand', 'organize', 'refine'],
      parameters: { imageMode: 'original' },
    },
    fixture: 'sources-pptx',
    sources: [], // generated as a real .pptx by the generator
    pptx: true,
    briefNote: '受众为信息安全入门课程的学习者。任务是把三张幻灯片忠实重建为三章 Markdown 教材：章节与幻灯片一一对应，每张幻灯片有归属，三张原图全部按 imageMode=original 放置并保留原图对照；citationPolicy=none，成稿无引用痕迹。',
    taxonomyNote: '语料按幻灯片逐页归类：slide 1 对应第 1 章课程导论（CIA 三要素、威胁模型、安全设计原则与配图）；slide 2 对应第 2 章核心方法（对称密码、公钥密码、哈希与 HMAC 与配图）；slide 3 对应第 3 章实践与总结（混合加密、访问控制、持续审计与配图）。',
    planNote: '执行计划：按 15_outline/outline.json 的三章大纲逐页重建：第 1 章课程导论对应 slide 1，第 2 章核心方法对应 slide 2，第 3 章实践与总结对应 slide 3；每章配一张原图（image-map 记录 slideNo 与 imageIndex），正文只复述幻灯片已有内容，不引入源外事实。',
    claims: [
      { id: 'cia', label: '原文事实', key: true, text: '信息安全的核心目标是保护信息的机密性、完整性与可用性，通常概括为 CIA 三要素。', refs: [{ file: 'deck.pptx', phrase: '信息安全的核心目标是保护信息的机密性、完整性与可用性，通常概括为 CIA 三要素。' }] },
      { id: 'design-principles', label: '原文事实', key: true, text: '安全设计应遵循最小权限、纵深防御与默认安全等原则，把安全贯穿于系统全生命周期。', refs: [{ file: 'deck.pptx', phrase: '安全设计应遵循最小权限、纵深防御与默认安全等原则，把安全贯穿于系统全生命周期。' }] },
      { id: 'symmetric', label: '原文事实', key: true, text: '对称密码使用同一密钥完成加密与解密，AES 是当前广泛使用的分组密码标准，支持 128、192 与 256 位密钥。', refs: [{ file: 'deck.pptx', phrase: '对称密码使用同一密钥完成加密与解密，AES 是当前广泛使用的分组密码标准，支持 128、192 与 256 位密钥。' }] },
      { id: 'asymmetric', label: '原文事实', key: true, text: 'RSA 基于大整数分解困难问题，椭圆曲线密码基于椭圆曲线离散对数困难问题。', refs: [{ file: 'deck.pptx', phrase: 'RSA 基于大整数分解困难问题，椭圆曲线密码基于椭圆曲线离散对数困难问题。' }] },
      { id: 'hash-mac', label: '原文事实', key: true, text: '密码学哈希函数用于完整性校验与签名，要求抗原像、抗第二原像与抗碰撞；HMAC 使用共享密钥提供消息认证。', refs: [{ file: 'deck.pptx', phrase: '密码学哈希函数用于完整性校验与签名，要求抗原像、抗第二原像与抗碰撞；HMAC 使用共享密钥提供消息认证。' }] },
      { id: 'hybrid', label: '原文事实', key: true, text: '实际协议通常采用混合加密：用公钥密码协商或封装对称会话密钥，再用对称密码加密数据，兼顾密钥分发与性能。', refs: [{ file: 'deck.pptx', phrase: '实际协议通常采用混合加密：用公钥密码协商或封装对称会话密钥，再用对称密码加密数据，兼顾密钥分发与性能。' }] },
      { id: 'access-control', label: '原文事实', key: true, text: '身份认证与访问控制共同决定“谁可以做什么”；访问控制模型包括自主访问控制、强制访问控制与基于角色的访问控制。', refs: [{ file: 'deck.pptx', phrase: '身份认证与访问控制共同决定“谁可以做什么”；访问控制模型包括自主访问控制、强制访问控制与基于角色的访问控制。' }] },
      { id: 'audit', label: '原文事实', key: true, text: '安全实践需要持续更新与审计：及时修补漏洞、管理密钥与证书、记录关键操作日志，并定期开展风险评估与应急演练。', refs: [{ file: 'deck.pptx', phrase: '安全实践需要持续更新与审计：及时修补漏洞、管理密钥与证书、记录关键操作日志，并定期开展风险评估与应急演练。' }] },
    ],
    sections: [], // faithful flow builds the draft/outline/image-map separately
    pptxSpec: {
      deckFile: 'deck.pptx',
      slides: [
        {
          heading: '第 1 章 课程导论',
          title: '第 1 章 课程导论',
          body: [
            '信息安全的核心目标是保护信息的机密性、完整性与可用性，通常概括为 CIA 三要素。',
            '威胁模型用于描述攻击者的能力、目标与入口：常见威胁包括窃听、篡改、重放、冒充与拒绝服务。',
            '安全设计应遵循最小权限、纵深防御与默认安全等原则，把安全贯穿于系统全生命周期。',
          ],
          image: { file: 'slide1.png', descr: 'CIA 三要素关系示意图', alt: 'CIA 三要素关系示意图' },
          annotation: 'CIA 三要素关系示意图（第 1 页原图）',
        },
        {
          heading: '第 2 章 核心方法',
          title: '第 2 章 核心方法',
          body: [
            '对称密码使用同一密钥完成加密与解密，AES 是当前广泛使用的分组密码标准，支持 128、192 与 256 位密钥。',
            '公钥密码使用公钥加密或验签、私钥解密或签名；RSA 基于大整数分解困难问题，椭圆曲线密码基于椭圆曲线离散对数困难问题。',
            '密码学哈希函数用于完整性校验与签名，要求抗原像、抗第二原像与抗碰撞；HMAC 使用共享密钥提供消息认证。',
          ],
          image: { file: 'slide2.png', descr: '对称密码与公钥密码的密钥使用方式对比图', alt: '对称密码与公钥密码的密钥使用方式对比图' },
          annotation: '对称密码与公钥密码的密钥使用方式对比图（第 2 页原图）',
        },
        {
          heading: '第 3 章 实践与总结',
          title: '第 3 章 实践与总结',
          body: [
            '实际协议通常采用混合加密：用公钥密码协商或封装对称会话密钥，再用对称密码加密数据，兼顾密钥分发与性能。',
            '身份认证与访问控制共同决定“谁可以做什么”；访问控制模型包括自主访问控制、强制访问控制与基于角色的访问控制。',
            '安全实践需要持续更新与审计：及时修补漏洞、管理密钥与证书、记录关键操作日志，并定期开展风险评估与应急演练。',
          ],
          image: { file: 'slide3.png', descr: '混合加密与访问控制实践流程图', alt: '混合加密与访问控制实践流程图' },
          annotation: '混合加密与访问控制实践流程图（第 3 页原图）',
        },
      ],
      traceKeys: ['cia', 'symmetric', 'hybrid'],
      chapters: [
        {
          heading: '第 1 章 课程导论', trace: 'cia',
          blocks: [
            { text: '本章是课程的开篇，先回答“信息安全要保护什么、面对什么样的对手、应当遵循哪些设计原则”三个问题，为后续学习密码学方法与访问控制机制建立共同语言。' },
            { text: '信息安全并不是单一技术，而是一组围绕信息资产展开的目标与措施。课堂首先用 CIA 三要素概括这些目标，并给出每个目标的含义与相互关系。' },
            { claim: 'cia' },
            { text: '围绕上述目标，课程引入威胁模型：在分析任何安全方案之前，先说明攻击者能窃听哪些信道、能否主动篡改、能否获取明文与密文样本以及具备怎样的计算能力。常见威胁包括窃听、篡改、重放、冒充与拒绝服务；只有把威胁说清楚，后面的防护措施才有评价标准。' },
            { text: '对上述常见威胁可以作直观理解：窃听是攻击者被动获取通信内容；篡改是攻击者修改传输中的数据；重放是把截获的消息再次发送以冒充新的请求；冒充是攻击者伪装成合法通信方；拒绝服务是让合法用户无法正常使用系统。它们分别对应机密性、完整性、真实性与可用性等不同目标，因此防护手段也不同。' },
            { text: '在明确了目标与威胁之后，课程给出设计原则。安全不是上线前补做的一道检查，而是需要贯穿需求、设计、实现、运维与退役的全生命周期；最小权限、纵深防御与默认安全是贯穿全课程的三条基本原则。' },
            { claim: 'design-principles' },
            { text: '最小权限要求每个主体只拥有完成其任务所必需的权限；纵深防御强调不依赖单一防护措施，而是在多个层次设置相互补充的控制；默认安全要求系统在初始状态下就处于安全配置，而不是依赖用户手动加固。三者共同把“安全”从单点产品转变为系统性的设计约束。' },
            { text: '把 CIA 三要素放到具体场景中更容易理解：例如，加密保护的是消息内容不被未授权者读懂，对应机密性；校验和或数字签名用于发现数据是否被改动，对应完整性；备份、冗余与访问控制保证授权用户在需要时能够使用系统，对应可用性。三者的侧重点不同，但缺一不可。' },
            { text: '本章配图（CIA 三要素关系示意图）用于帮助理解机密性、完整性与可用性三者之间的关系：它们既相互支撑，也可能相互制约，安全设计需要在三者之间做取舍。' },
          ],
        },
        {
          heading: '第 2 章 核心方法', trace: 'symmetric',
          blocks: [
            { text: '本章进入密码学方法：先讲对称密码，再讲公钥密码，最后讲哈希函数与消息认证码。三条线索分别回答“如何用共享密钥保密”“如何用公私钥对解决密钥分发与签名”“如何检测篡改与认证消息来源”。' },
            { claim: 'symmetric' },
            { text: '对称密码的加解密使用同一密钥，因而通信双方必须事先共享密钥或通过安全信道协商密钥。课程以 AES 为例说明分组密码的基本参数：密钥长度决定安全强度，分组长度与工作模式决定如何加密长消息；因此选择对称密码时不能只看算法名称，还要看密钥长度与工作模式是否匹配应用场景。' },
            { text: '对称密码的优点是速度快、适合加密大量数据；难点在于密钥分发：通信双方如何在不安全的信道上获得同一把密钥。密钥数量也随参与方增加而快速增长，因此大规模系统通常需要结合公钥密码或密钥管理设施来解决密钥分发问题。' },
            { text: '公钥密码则使用一对密钥：公钥可以公开，用于加密或验证签名；私钥必须保密，用于解密或生成签名。课程指出，RSA 的安全性建立在大整数分解困难问题之上，椭圆曲线密码则建立在椭圆曲线离散对数困难问题之上；两者都依赖计算困难性，而不是信息论意义上的绝对保密。' },
            { claim: 'asymmetric' },
            { text: '哈希函数把任意长度输入映射为固定长度摘要，并要求抗原像、抗第二原像与抗碰撞。课程强调，哈希函数可用于完整性校验与签名，但“哈希不等于加密”：哈希不可逆，不能用来恢复明文；同时，用于口令存储的哈希必须加盐并使用慢哈希，而不能直接使用快速摘要算法。' },
            { claim: 'hash-mac' },
            { text: '消息认证码（MAC）与哈希函数不同：它使用共享密钥为消息生成认证标签，因而既能检测篡改，也能认证消息来源。课程特别提醒，MAC 的共享密钥由双方持有，不能提供不可否认性；需要不可否认性时应使用数字签名。' },
            { text: '理解哈希的三个抗性要求可以这样记：抗原像性保证由摘要难以反推原文；抗第二原像性保证给定原文后难以找到另一条具有相同摘要的消息；抗碰撞性保证难以找到任意两条摘要相同的不同消息。数字签名先对消息做哈希再签名，正是利用哈希把长消息压缩为固定长度摘要。' },
            { text: '以一次安全通信为例：发送方先对消息计算摘要并用私钥生成签名，接收方用公钥验证签名以确认来源与完整性；若还需要保密，则用对称密钥加密消息本身，而对称密钥通过公钥密码协商或封装。这样，哈希、签名、对称加密与公钥密码各自承担不同职责，又相互配合。' },
            { text: '本章配图（对称密码与公钥密码的密钥使用方式对比图）把两种体制的密钥方向并列呈现：对称密码加解密同一密钥，公钥密码则用公钥加密或验签、私钥解密或签名。' },
          ],
        },
        {
          heading: '第 3 章 实践与总结', trace: 'hybrid',
          blocks: [
            { text: '本章把前两章的方法放回真实系统：实际协议很少单独使用一种密码体制，而是把对称密码、公钥密码、哈希与签名组合起来；同时，密码学只是安全的一部分，身份认证、访问控制与持续审计共同构成完整的安全实践。' },
            { claim: 'hybrid' },
            { text: '采用混合加密的原因在于性能与密钥分发的平衡：公钥密码便于分发密钥但计算较慢，对称密码速度快、适合加密大量数据。因此协议通常先用公钥密码协商或封装对称会话密钥，再用对称密码加密数据，从而兼顾密钥分发与性能。' },
            { text: '可以把混合加密的过程概括为三步：第一步，用公钥密码协商或封装一个临时对称会话密钥；第二步，用该会话密钥加密实际业务数据；第三步，会话结束后销毁临时密钥。这样既避免为每个通信方预先分发对称密钥，也避免了用公钥密码直接加密大量数据带来的性能开销。' },
            { text: '在身份与权限方面，课程指出身份认证与访问控制共同决定“谁可以做什么”。认证解决“你是谁”，访问控制解决“你能访问什么、能做什么操作”；常见访问控制模型包括自主访问控制、强制访问控制与基于角色的访问控制，不同模型的适用场景与取舍不同。' },
            { claim: 'access-control' },
            { text: '三种访问控制模型的侧重点不同：自主访问控制由资源所有者决定授权，灵活但难以统一约束；强制访问控制由系统按安全标签强制实施，约束强但管理成本高；基于角色的访问控制把权限分配给角色、再把角色分配给用户，便于组织内批量授权与审计。实际系统常把多种模型组合使用。' },
            { text: '最后，安全实践不是一次性交付。课程强调需要持续更新与审计：及时修补漏洞、管理密钥与证书、记录关键操作日志，并定期开展风险评估与应急演练。只有把更新、审计与演练制度化，前面章节的技术措施才能长期有效。' },
            { claim: 'audit' },
            { text: '把本章内容串起来看，一个完整的安全实践闭环包括：识别资产与威胁，选择密码学与访问控制措施，部署认证与授权，持续记录与审计，定期评估并修订。混合加密解决数据在传输与存储中的保护问题，身份认证与访问控制解决“谁可以做什么”，持续审计则保证措施在运行期内不失效。' },
            { text: '复习本章时，可以沿着“保护什么—用什么保护—谁来使用—如何持续验证”四个问题回顾：保护什么对应 CIA 三要素与威胁模型；用什么保护对应对称密码、公钥密码、哈希、MAC 与数字签名；谁来使用对应身份认证与访问控制；如何持续验证对应更新、日志、风险评估与应急演练。' },
            { text: '本章配图（混合加密与访问控制实践流程图）把混合加密、身份认证与访问控制、持续审计串成一条实践路径，便于在复习时按流程回顾各章要点。' },
          ],
        },
      ],
    },
    acceptanceClaim: ['cia', 'symmetric', 'cia', 'hybrid'],
    referencesHeading: false,
    externalRefs: [],
  },

  /* ------------------------------------------------------------------ q-10 */
  'q-10-research-expand-md': {
    title: '企业级检索增强生成（RAG）落地调研报告（拓展版）',
    presetId: 'research-report',
    format: 'md',
    extraRequirement: { mode: 'expand', operations: ['understand', 'organize', 'induce', 'refine', 'expand', 'digest', 'explain'] },
    fixture: 'sources-research',
    sources: researchSources,
    extraParagraphs: RESEARCH_EXTRA,
    briefNote: '受众为企业数字化负责人与知识管理团队。任务是在 q-03 调研报告基础上以 expand 模式拓展：来源事实仍以三份材料为依据；新增的外部资料必须标注「外部补充」并附 URL 与 accessedAt；不得把外部资料伪装成来源事实，跨源归纳仍需至少两个独立来源。',
    taxonomyNote: '语料按“采用现状—成本结构—技术架构—评估运维—访谈障碍与风险—实施建议”分类；外部补充（RAG 原始论文、Self-RAG、上下文检索、NIST AI RMF、欧盟 AI 法案）单列一组，与来源事实分开标注。',
    planNote: '执行计划：沿用 q-03 的七章结构；在发现与分析、风险与不确定性中补充外部资料，每条外部补充标注「外部补充」并在文末参考文献给出 URL 与访问日期；来源事实、外部补充与整理者推断三种证据强度分开呈现。',
    claims: [
      { id: 'adoption-61', label: '原文事实', key: true, text: '在已开展大模型应用的企业中，约 61% 将检索增强生成（RAG）列为优先试点方向。', refs: [{ file: '01-industry-report.md', phrase: '在已开展大模型应用的企业中，约 61% 将检索增强生成（RAG）列为优先试点方向。' }] },
      { id: 'drivers-and-constraints', label: '跨源归纳', key: true, text: '企业采用 RAG 的首要动因是知识更新频繁与需要给出处，而项目能否从试点扩展，主要受数据治理、权限与评估体系制约。', refs: [{ file: '01-industry-report.md', phrase: '选择 RAG 的主要原因依次是：知识更新频繁（74%）、需要给出处（68%）、希望复用现有文档资产（57%）、降低微调成本（49%）。' }, { file: '01-industry-report.md', phrase: '扩展较慢的企业通常受限于文档权限治理、标注评估体系缺失与业务部门参与不足。' }, { file: '02-vendor-whitepaper.md', phrase: '离线指标与线上满意度之间常常只存在弱相关，因此必须建立线上反馈闭环。' }] },
      { id: 'feasible-not-perfect', label: '原文事实', key: true, text: '多数受访者认为，RAG 能降低“凭空编造”的概率，但不能消除错误。', refs: [{ file: '03-practitioner-interviews.md', phrase: '多数受访者认为，RAG 能降低“凭空编造”的概率，但不能消除错误' }] },
      { id: 'sample-scope', label: '原文事实', key: true, text: '本报告基于 2025 年至 2026 年间对 42 家企业的访谈与问卷整理，样本覆盖金融、制造、互联网与专业服务四个行业。', refs: [{ file: '01-industry-report.md', phrase: '本报告基于 2025 年至 2026 年间对 42 家企业的访谈与问卷整理，样本覆盖金融、制造、互联网与专业服务四个行业。' }] },
      { id: 'sample-limit', label: '原文事实', key: true, text: '报告中的比例数据仅代表本次样本，不代表全行业总体。', refs: [{ file: '01-industry-report.md', phrase: '报告中的比例数据仅代表本次样本，不代表全行业总体。' }] },
      { id: 'best-scenario', label: '原文事实', key: true, text: '收益最明确的场景是高频、答案相对稳定的内部知识与客服问答；开放式写作、跨部门复杂决策等场景的收益不稳定，往往需要人工复核。', refs: [{ file: '01-industry-report.md', phrase: '报告观察到，收益最明确的场景是高频、答案相对稳定的内部知识与客服问答；开放式写作、跨部门复杂决策等场景的收益不稳定，往往需要人工复核。' }] },
      { id: 'interviews-12', label: '原文事实', key: true, text: '本报告访谈了 12 位负责 RAG 项目的技术负责人与知识运营人员。', refs: [{ file: '03-practitioner-interviews.md', phrase: '我们访谈了 12 位负责 RAG 项目的技术负责人与知识运营人员。' }] },
      { id: 'cost-structure', label: '原文事实', key: true, text: '样本企业的首年成本大致由四部分构成：检索与向量基础设施约占 25%，模型推理与调用约占 30%，数据清洗、切块与标注约占 30%，运维、监控与安全合规约占 15%。', refs: [{ file: '01-industry-report.md', phrase: '样本企业的首年成本大致由四部分构成：检索与向量基础设施约占 25%，模型推理与调用约占 30%，数据清洗、切块与标注约占 30%，运维、监控与安全合规约占 15%。' }] },
      { id: 'chunking', label: '原文事实', key: true, text: '切块策略直接影响召回质量，固定长度切块容易切断语义，按标题或段落切块可保留结构信息。', refs: [{ file: '02-vendor-whitepaper.md', phrase: '切块策略直接影响召回质量。' }] },
      { id: 'retrieval-and-permission', label: '跨源归纳', key: true, text: '检索召回、重排与生成共同决定答案质量：混合检索与重排提升片段相关性，权限过滤与来源回溯决定系统能否真正上线。', refs: [{ file: '02-vendor-whitepaper.md', phrase: '向量检索擅长语义相似，关键词检索（如 BM25）擅长精确术语与编号；混合检索结合二者通常比单一方式稳定。' }, { file: '03-practitioner-interviews.md', phrase: '第一是权限，员工只能看到自己有权访问的文档，检索层必须在召回前完成权限过滤' }] },
      { id: 'ext-rag-paper', label: '外部补充', key: true, text: 'RAG 由 Lewis 等人于 2020 年系统提出，将参数化记忆与非参数化检索结合，用于知识密集型自然语言处理任务。', extRef: 'rag' },
      { id: 'ext-selfrag', label: '外部补充', key: true, text: 'Self-RAG 让模型通过反思标记自主决定是否检索，并评估检索内容的相关性与支撑性。', extRef: 'selfrag' },
      { id: 'ext-contextual', label: '外部补充', key: true, text: '上下文检索为每个文本块补充简要上下文后再建立索引，并结合 BM25 与重排来降低检索失败率。', extRef: 'contextual' },
      { id: 'offline-metrics', label: '原文事实', key: true, text: '离线评估常用召回率、上下文相关性、答案忠实性与答案正确性四类指标。', refs: [{ file: '02-vendor-whitepaper.md', phrase: '离线评估常用召回率、上下文相关性、答案忠实性与答案正确性四类指标。' }] },
      { id: 'top-risks', label: '原文事实', key: true, text: '受访者最担心的是权限越界与敏感信息泄露，其次是引用不可核验、供应商锁定以及过度依赖单一模型。', refs: [{ file: '03-practitioner-interviews.md', phrase: '在风险方面，受访者最担心的是权限越界与敏感信息泄露，其次是引用不可核验、供应商锁定以及过度依赖单一模型。' }] },
      { id: 'offline-online-gap', label: '原文事实', key: true, text: '离线指标与线上满意度之间常常只存在弱相关，因此必须建立线上反馈闭环。', refs: [{ file: '02-vendor-whitepaper.md', phrase: '离线指标与线上满意度之间常常只存在弱相关，因此必须建立线上反馈闭环。' }] },
      { id: 'governance-underestimated', label: '原文事实', key: true, text: '数据治理成本容易被低估，文档格式混乱、版本重复与权限边界不清会显著增加切块、索引与评测工作量。', refs: [{ file: '01-industry-report.md', phrase: '数据治理成本容易被低估' }] },
      { id: 'ext-nist', label: '外部补充', key: true, text: 'NIST AI 风险管理框架以治理、映射、度量与管理四项职能组织 AI 风险管理，强调持续监测与人工监督。', extRef: 'nist' },
      { id: 'ext-euaiact', label: '外部补充', key: true, text: '欧盟《人工智能法案》于 2024 年正式生效，并按风险等级分阶段适用，对通用目的 AI 模型与高风险系统分别设定透明度与合规义务。', extRef: 'euaiact' },
      { id: 'long-context-debate', label: '原文事实', key: true, text: '对于长上下文模型与检索的关系，受访者看法不一，更稳妥的做法是先明确任务需要多大的上下文，再决定检索深度。', refs: [{ file: '03-practitioner-interviews.md', phrase: '对于长上下文模型与检索的关系，受访者看法不一。' }] },
      { id: 'path-recommendation', label: '跨源归纳', key: true, text: '落地路径应从单一高价值场景起步，把预算优先投向评测集、权限治理与知识运营，而不是单纯的模型选型。', refs: [{ file: '03-practitioner-interviews.md', phrase: '受访者建议从单一高价值场景起步，建立小规模评测集，再逐步扩展。' }, { file: '02-vendor-whitepaper.md', phrase: '建议为知识库设置负责人、更新频率与抽检机制，并对高风险场景保留人工复核。' }] },
      { id: 'pilot-inference', label: '模型推断', key: false, text: '对计划在明年启动试点的企业，建议先用 4 至 6 周建立包含 100 至 200 条问题的评测集，再决定是否扩大范围（整理者推断，非样本数据）。', refs: [] },
    ],
    sections: [
      {
        heading: '执行摘要', trace: 'adoption-61',
        blocks: [
          { claim: 'adoption-61' },
          { claim: 'drivers-and-constraints' },
          { claim: 'feasible-not-perfect' },
          { text: '基于上述发现，本报告建议企业把 RAG 当作一项需要持续运营的知识基础设施，而不是一次性的模型采购。试点阶段应以可核验的引用与明确的成功指标为前提，再讨论扩面。' },
        ],
      },
      {
        heading: '背景与范围', trace: 'sample-scope',
        blocks: [
          { text: '本报告关注企业内部知识问答与客服支持场景中的检索增强生成应用，不涉及纯生成式营销文案或代码生成等场景。调研范围覆盖金融、制造、互联网与专业服务四个行业的大中型企业。' },
          { claim: 'sample-scope' },
          { claim: 'sample-limit' },
          { text: '报告把结论分为事实性发现、外部补充与整理者推断三类：带来源锚点的表述来自样本报告、供应商白皮书与访谈记录；外部资料单独标注「外部补充」并附 URL 与访问日期；涉及趋势判断与实施建议的内容会明确标注为整理者推断。' },
        ],
      },
      {
        heading: '调研方法', trace: 'best-scenario',
        blocks: [
          { text: '本报告采用三种材料交叉印证：行业问卷与访谈汇总、供应商技术白皮书、以及一线项目负责人的半结构化访谈。材料整理时先按主题编码，再对同一主题下不同来源的表述做对照，冲突处保留原样并在风险部分披露。' },
          { claim: 'best-scenario' },
          { claim: 'interviews-12' },
          { text: '样本存在三点局限：样本量有限、企业自报收益缺少统一口径、供应商材料可能带有立场。因此报告中的数字仅用于描述本次样本，不作为行业统计推断。' },
        ],
      },
      {
        heading: '发现与分析', trace: 'retrieval-and-permission',
        blocks: [
          { claim: 'cost-structure' },
          { text: '从成本结构可以看到，数据治理与模型调用合计占据首年成本的大头。这意味着 RAG 的投入并不只是一次模型接入，而是持续的知识工程与评测投入。' },
          { claim: 'chunking' },
          { text: '在技术链路上，文档解析、切块、向量化、召回、重排与生成环环相扣。任何一个环节质量不足，都会在最终答案中放大为答非所问或引用缺失。' },
          { claim: 'retrieval-and-permission' },
          { claim: 'offline-metrics' },
          { text: '评估体系是试点能否扩展的分水岭。多位受访者表示，缺少标准答案使团队难以证明每次改动是否真的带来提升；而只看离线指标又容易高估效果。' },
          { claim: 'top-risks' },
          { text: '与模型选型相比，权限、评估与知识运营更像是决定项目生死的“慢变量”。它们不一定带来演示阶段的惊艳效果，却决定了系统上线后能否被信任。' },
          { text: '以下三条外部补充用于补足方法源流与检索优化思路，均标注「外部补充」并在文末参考文献给出 URL 与访问日期，不应与来源事实混读。' },
          { claim: 'ext-rag-paper' },
          { claim: 'ext-selfrag' },
          { claim: 'ext-contextual' },
          { text: '从方法演进看，RAG 从“检索后拼接上下文”逐步发展到“检索时机与检索结果都可由模型自我评估”，再到工程上通过上下文补全提升召回质量；这些方向共同指向一个结论：检索环节本身值得单独投入。该段为整理者归纳，非样本数据。' },
        ],
      },
      {
        heading: '风险与不确定性', trace: 'offline-online-gap',
        blocks: [
          { claim: 'offline-online-gap' },
          { claim: 'governance-underestimated' },
          { text: '此外，供应商锁定与单一模型依赖也是被反复提及的风险。若检索、生成与评测都绑定在同一家供应商，迁移成本与议价空间都会受到影响。' },
          { claim: 'long-context-debate' },
          { text: '需要说明的是，本报告未获得企业级泄露事件或事故的量化数据，关于安全风险的判断主要来自受访者主观评估；来源缺口包括缺少跨行业统一口径的收益数据、缺少长期运维成本的跟踪数据。' },
          { text: '以下两条外部补充从治理与合规角度补充风险视角，属于外部资料而非本次样本结论。' },
          { claim: 'ext-nist' },
          { claim: 'ext-euaiact' },
        ],
      },
      {
        heading: '结论与建议', trace: 'path-recommendation',
        blocks: [
          { text: '综合三类材料，我们给出以下建议：' },
          { text: '1. 从单一高价值场景起步，先明确知识边界、权限规则与成功指标，再逐步扩展业务线。\n2. 把评测集与知识运营作为独立预算项，而不是项目附属工作；上线前建立引用可核验与人工复核机制。\n3. 在技术选型上优先采用混合检索与重排，并保留模型与向量库的可替换性。' },
          { claim: 'path-recommendation' },
          { claim: 'pilot-inference' },
          { text: '以上建议中，前两条有访谈与报告材料支撑；关于评测集规模的数字属于整理者推断，需结合企业实际情况调整。外部补充中的治理框架与合规要求仅作为风险梳理参考，具体适用仍需结合企业所在地与业务场景确认。' },
        ],
      },
      { heading: '参考文献', trace: 'path-recommendation', blocks: [] },
    ],
    acceptanceClaim: ['adoption-61', 'best-scenario', 'retrieval-and-permission', 'offline-online-gap', 'path-recommendation'],
    referencesHeading: true,
    externalRefs: ['rag', 'selfrag', 'contextual', 'nist', 'euaiact'],
  },
});

export { ENTROPY_BASICS, CHANNEL_CODING, RESEARCH_INDUSTRY, RESEARCH_VENDOR, RESEARCH_INTERVIEWS, RAG_FOUNDATIONS, RAG_PRACTICE, PROBABILITY_REVIEW, CRYPTO_OPENBOOK };
