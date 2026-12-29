# v0.2 基线独立审查报告

- **审查人**：reviewer（本项目长期独立审查员）
- **日期**：2026-12-30
- **审查对象**：`docs/REQUIREMENTS-v0.2.md`、`docs/ENGINEERING-PROCESS.md`、`docs/ROADMAP.md`、`docs/TRACEABILITY.md`、`docs/adr/0001-0004`、`CONTRIBUTING.md`、v0.1.0 实现（`index.js`、`engine.js`、`workflows/materials.json`、`tests/engine.test.mjs`、`cordis.patch.yml`、`package.json`）与 `.github/` 配置
- **基线**：分支 `spec/v0.2`，HEAD `1c0723b`（工作树干净，无 tag；`origin` 指向 GitHub）
- **写入范围**：仅本文件。未修改实现代码、需求/ADR/治理文件，未 commit/push
- **未审/未验证**：本轮开始时 `docs/specs/v0.2.md` 尚不存在；审查期间（01:04）其他代理写入了 `docs/specs/v0.2.md`（review candidate，未跟踪），**未纳入本轮实质审查**，留待下一轮按本文清单单独审查；未运行 TLC（`formal/` 不存在）；未验证 GitHub 远端 CI 实际运行结果与分支保护；未做真实 DSH 会话内端到端运行；Office/PDF/OCR 只探测了本机可执行文件，未做真实转换
- **级别定义**：**S0** = 进入实现前必须在规格中定案，否则不可测/会返工；**S1** = 对应模块实现前必须定案，或发布前必须闭环；**S2** = 规格应明确、可实现中迭代；**S3** = 文档/治理漂移

---

## 0. 结论与最重要 10 条

**结论**：方向与治理骨架合理；v0.1.0 是一个自洽的小原型（6 个测试全绿），但 v0.2 不是对它的增量扩展，而是状态机、目录、证据、入口、并发模型的重构。需求基线本身尚未达到"可规格化"程度：**启动/确认、命令/NL、独立验证、证明包、目录与历史保留、并发/崩溃**六处是 S0 级空白或互相矛盾。规格必须先把这些写成状态机、schema、信任边界和验收测试，再进入编码；否则 v0.2 的 TLA+、Harness 与证明包都会变成无法判定真伪的纸质承诺。

| # | 级别 | 发现 | 最低必须动作 |
|---|---|---|---|
| 1 | S0 | **启动、确认门与审批时序互相冲突且未定义**：§3.1 要 `--yes` 才启动，§3.2 高置信 NL 直接启动，§10 复杂流程要求"需求单 + 执行计划"两段确认；v0.1.0 只有末尾一次审批且发生在渲染前（R-01） | 规格给出 run 生命周期状态机与转移表、确认/审批记录 schema、"渲染候选→检查→审批→发布"顺序、`--yes` 与 NL 路径的等价规则 |
| 2 | S0 | **命令/NL 在 DSH 0.4.0-rc.1 上没有可行架构**：斜杠命令 handler 在 UI 命令面直接执行、不产生模型消息，而 NL 抽取/追问必须经模型；flag↔字段契约、`--accept`、`--set`、转义、优先级、追问规则全缺（R-02） | 定两条路径（确定性 flag 预览 vs 模型抽取预览/启动）的时序与责任层；EBNF、字段映射表、规则判定决策表、追问输出结构 |
| 3 | S0 | **独立验证与证明体系会自证**：v0.1.0 的 review 报告由生产者写入、`reviewer` 只是自由字符串；`VERIFY.md`/claims 是自报；`apply_patch` 可绕过文件守卫、manifest 不受保护（R-03、G-04、V-02） | 独立验证任务由引擎建账、绑定独立会话、报告写入者受限；证据区分"引擎复核 / 模型声明 / 人工"；守卫覆盖所有写工具并明说"可检测非可阻止" |
| 4 | S0 | **覆盖账本、RTM、验收标准、关键结论、证明包没有可计算 schema**：v0.1.0 claims 只查"anchor 非空"，不验证锚点存在或引文匹配；验收标准在 v0.1.0 根本没有字段（R-04） | 先出 schema 与一个填满的样例证明包；定义"关键结论""可复跑验证命令""未达成验收"，并为每个状态写对抗性测试 |
| 5 | S0 | **目录契约与 run/req 身份冲突**：v0.1.0 的交付物和 `VERIFICATION.json` 都在 `runs/<id>/50_final/`；v0.2 按 `req-id` 建 `deliverables/`、`evidence/`，同一需求重跑会覆盖，违反"历史永不自动删除"；`requirements/<req-id>.json` 同时是用户输入（0.1.0）和引擎产物（R-05、G-01） | 定 runId/reqId/版本与重跑政策；工作/最终/证明/source 目录互斥校验；迁移与只读策略；输入需求与有效需求分的归属 |
| 6 | S0 | **并发/幂等/崩溃语义完全未实现、契约也不完整**：无锁、读改写会丢更新、事件先于状态提交、无 fsync、`startRun` 先查后建、无幂等键；§8.4 的"其余返回状态已变化"没有错误契约（R-06、V-05） | 先定锁/CAS、崩溃模型（进程崩溃 vs 断电）、提交顺序、幂等键与错误码；多进程测试 + TLA+ 对同一协议建模并做负对照 |
| 7 | S1 | **Harness 阈值与质量 rubric 不可操作**：指标分母/标注/样本量/基线全未定义；没有"误问率/过度追问"指标，"总是追问"可刷满召回；质量 rubric 没有任何发布阈值；v0.2 首版无相对基线（R-07、V-04） | 指标表（公式/分母/数据集/仲裁）、防刷分指标、rubric 项/量表/阈值/评分者、样本量与基线策略、可本地运行的打分脚本 |
| 8 | S1 | **TLA+ 目前不可运行，且容易空泛通过**：`formal/` 不存在；本机 PATH 上只有 Java 8、未找到 `tla2tools*.jar`；若只建模顺序状态机，"唯一活动阶段"是恒真（R-10、V-01） | 固定 TLC/JDK 版本与校验方式；模型纳入并发提交、多步提交、崩溃与审批假设；不变量↔实现↔测试映射；缺锁即失败的负对照 |
| 9 | S1 | **工具链与预检没有阻断/降级定义**：本机 Tesseract 只有 `eng`/`osd`（**无 `chi_sim`**）、有 `xelatex`+`ctex`/`xeCJK`、PATH 无 LibreOffice；转绘能力来源未说明；HTML"单文件自包含"未定义（R-11、W-04） | 按流程/格式的能力矩阵与真能力预检（最小中文编译、OCR 语言包、转换冒烟）；缺失时启动阻断还是带缺口降级；单文件 HTML 判定标准 |
| 10 | S1 | **干净最终产物与可追溯、审批时序未闭环**：v0.1.0 测试明确断言最终 MD 含 `[S001 · p.1]`；v0.2 要按预设去标记但又要求 claim→final 映射；二进制产物需解包/提取文本检查；"失败/存疑"子串会误伤正文（R-12、W-05） | 预设级引用/干净策略矩阵；内部标记语法与渲染剥离规则；对渲染后产物做检查；final 位置映射写入证据；确定审批在发布前还是发布后 |

其余高优先但未列入前 10：模式×算子×provenance 规则未定义且 v0.1.0 闸门未按模式检查（R-08）；任务板/子代理角色/1000+ 长任务（R-09）；工作区定义覆盖内置流程可绕过人工审批（R-13）；YAML 解析与零依赖/锁依赖的 ADR（R-14）；preset 的 `modelSelection: true` 与"统一主会话模型"冲突（G-05）。

---

## 1. 已核实事实与审查边界

### 1.1 仓库与基线

- `node --test tests/engine.test.mjs`：**6/6 通过**（2026-12-30 本机，Node v24.16.0）。这只证明 v0.1.0 的既有行为，不覆盖任何 v0.2 要求。
- 本轮开始时 `docs/specs/` 仅 `README.md`；审查期间出现未跟踪的 `docs/specs/v0.2.md`（review candidate，未纳入本轮审查）；`formal/`、`harness/`、`presets/`、`evidence/`、`docs/reviews/`（本轮新建）在 v0.1.0 中不存在。
- `npm pack --dry-run --json`：25 个文件、约 42.9 KB；`files: ["docs"]` 会把 `docs/reviews/`、未来 `docs/specs/` 一并打包；`formal/`、`harness/`、`presets/` 不在当前 `files` 中，新增时必须显式加入（或明确不发）。
- 远端 `origin` 已存在，已有 `origin/main` 与 PR #1 合并记录；但基线 §14 写"远程仓库后续再建（先本地独立 git）"、ROADMAP "remote repository setup beyond this GitHub repo" 为 out of scope，`package.json` 与 README badge 已指向 GitHub——文档漂移，见 R-15。
- 无 tag；`CHANGELOG` 只有 `0.1.0` 与 Unreleased。

### 1.2 DSH 0.4.0-rc.1 运行时事实（本轮读取已安装包文档/源码说明）

1. **运行时版本**：`cordis_inspect` `Runtime.getVersion` → `0.4.0-rc.1`。
2. **斜杠命令不是模型调用**：`@deepseek-ai/dsh-commands` README 明确：`ctx.commands.register()` 注册的 handler 在 UI 命令面直接对 agent 执行，**不创建模型消息**；命令名限小写字母/数字/`_`/`-`，`rawInput` 由命令自己解析；命令生产者若需要模型做事，必须显式向 agent 提交消息（如 plan mode 的 `/plan [message]`）。这直接决定 R-02 的架构，也说明"不带 `--yes` 只回显预览、带 `--yes` 创建运行"不可能由纯 handler 同步完成 NL 抽取。
3. **`apply_patch` 默认存在，当前守卫不覆盖**：`@deepseek-ai/dsh-tool-fs` README：`write`/`edit`/`apply_patch` 等工具；`applyPatch` 默认取 `edit` 的值（未禁用即注册），`apply_patch` 参数是 `input` 文本（不是 `file_path`）。`cordis.patch.yml:35-36` 挂载 `@deepseek-ai/dsh-tool-fs` 且未改配置；`index.js:74-92` 的守卫只匹配 `exec.name === 'write' || exec.name === 'edit'`，且只从 `exec.arguments.file_path ?? filePath ?? path` 取路径。因此 **`apply_patch` 可写 `.workflow/state.json` 或 `sources/` 而不被拦截**（静态可证）。另：`runs/<id>/00_intake/manifest.jsonl` 既不叫 `.workflow` 也不在 `sources/` 下，**`write`/`edit` 本来就能改它**。
4. **子代理可选模型路由**：`@deepseek-ai/dsh-tool-subagent` README：`modelSelection: true` 暴露可选 `provider`/`model`/`reasoning_effort`，`modelDiscovery: true` 注册 `list_subagent_models`。v0.1.0 `cordis.patch.yml:66-72` 两者均为 `true`，与需求 §5.3 "所有角色与子代理统一使用主会话模型，不做按角色模型路由"冲突（见 G-05）。
5. **子代理并发上限由宿主配置决定**：已安装 0.4.0-rc.1 的 `dsh-tool-subagent` README guidance 写"所有子代理并发上限为 8"（并说明提示词随当前 limit 变化）；但本会话运行时系统提示的并发上限为 128。需求默认 4–8；规格不得写死某个数字，必须以实测 Host/团队配置为准（R-09）。若上限为 8 而默认取 8，验证/互审任务没有余量，需要预留或降低默认。
6. `dsh-tools.guard` 是单调同步守卫，只能拦截模型**工具调用**；shell（`tool-pwsh`/`tool-bash`）不在其内（`SECURITY.md:27` 已承认）。`dsh-tool-document` 的转换产物是临时文件，需要 shell 复制，故 Office 渲染路径天然依赖 shell。

### 1.3 本机工具链事实（仅 PATH/文件探测）

| 能力 | 结果 |
|---|---|
| Node | v24.16.0 |
| Java | `java version "1.8.0_511"`（PATH 上只有 Java 8）；在 `D:\AI_Lab` 深度 4 内未找到 `tla2tools*.jar` |
| Tesseract | 已安装；`tesseract --list-langs` → 仅 `eng`、`osd`（**没有 `chi_sim`/`chi_tra`**） |
| LaTeX | `xelatex` 存在；`kpsewhich ctex.sty`、`xeCJK.sty` 命中（TeX Live 2026） |
| LibreOffice | PATH 上无 `libreoffice`/`soffice`；DSH Office Kit 是否可用**未实测** |
| Python / Pandoc / Git | 存在（pandoc 可用于诊断，不应成为未声明运行时依赖） |

结论：中文优先产品若依赖扫描件 OCR，本机当前**不具备中文 OCR 语言包**；LaTeX 中文编译的宏包层面具备，字体与真实编译未测；TLC 当前**不可运行**（见 V-01）。

### 1.4 未验证边界

- 未在 DSH 会话中安装/激活当前包做端到端验证；未验证 preset 中 `tool-document` 在目标 profile 是否能触发 Office skill；未验证 GitHub Actions 实际执行、分支保护、仓库标签。
- 未运行 TLC，未生成任何 TLA+ 证据；未运行 Harness（不存在）。
- 未审 `docs/specs/v0.2.md` 与 v0.2 实现：本轮开始时两者均不存在；审查结束前规格以 review candidate 出现，未纳入本轮。后续审查将以本文清单为输入。

---

## 2. 需求基线审查（R）

### R-01 启动、确认门与审批时序（S0）

**冲突/含糊**

- §3.1：不带 `--yes` 只校验并回显需求单预览；带 `--yes` 才创建运行并启动。
- §3.2：NL 路径满足"高置信度"则"直接启动并展示需求单"——没有 `--yes` 的位置。
- §10：复杂流程两段确认（确认需求单 → 确认执行计划）；简单流程可合并；确认执行计划后自动连续执行到下一道必须人工的门或阻塞；只有范围、关键参数或重大缺口变化才重新确认。
- §10 又说"内置流程全部包含最终人工审批"，但**没有说"最终审批"是在渲染最终产物之前还是之后**。v0.1.0 的 `approval` 在 `finalize` 之前（`workflows/materials.json:85-103`），人批准的是 `30_draft/draft.md`，不是最终 docx/pdf；渲染可能引入版式/字体/截断问题，批准草稿不等于批准交付物。
- v0.1.0 只有 approval 一个 gate，没有"需求单确认"与"执行计划确认"；`state` 里也没有确认记录，只有 `approvalRecords`（`engine.js:273-286`）。

**必须决定/验收**

1. 定义 run 生命周期状态（建议：`preview` → `awaiting-requirement-confirmation` → `awaiting-plan-confirmation` → `active` → `awaiting-approval` → `publishing` → `completed`，加 `rejected/cancelled/blocked`），并给出**转移表**：触发者（用户命令 / 模型工具 / 引擎 / 子代理）、守卫条件、写入文件、事件。
2. 定义"确认"的记录 schema：`gateId`、阶段、被确认产物路径与 sha256、确认人（宿主问答通道 id / 会话）、原始回答、时间、问题文本；"确认"必须由真人问答通道产生，不能由模型自写。
3. 明确 `--yes` 只跳过"是否创建运行"这一步，**不能跳过**复杂流程的需求单/计划确认；NL 高置信路径若直接启动，它属于"简单流程一次确认"的哪种？需求单展示是"确认"还是"通知"？必须二选一，不能既"直接启动"又"确认需求单"。
4. 明确 `/xxx`（无 `--yes`）预览时是否创建 run、是否写 `requirements/`、预览是否入证据；`--yes` 与 NL 路径的等价状态。
5. 明确 `process → finalize` 顺序：建议 **渲染到工作区暂存目录 → 确定性检查/干净检查 → 独立验证 → 人工审批（看**渲染后候选**）→ 原子发布到 `deliverables/` → 清理/哈希复核**。若保留"先审批草稿后渲染"，必须说明渲染后谁复核、失败如何退回、审批记录绑定的是哪个哈希。
6. "重大缺口/范围/关键参数变化"的再确认触发要可计算：哪些由引擎检测（新增来源、关键字段变更、覆盖率低于阈值、预算超限、关键工具失败），哪些由模型声明；模型声明的只能记为"建议/声明"，不能作为免确认依据。
7. 每个内置流程/预设声明：确认几段、是否合并、最终审批位置、免审批是否允许；`--yes` 的适用范围。TLA+ 属性覆盖确认后推进。

### R-02 命令解析、NL 判定与字段契约（S0）

**冲突/含糊**

- 正式 flag 列表缺 `--yes`（它只出现在正文），`--accept` 的取值结构未定义；`--ops`/`--sources`/`--structure` 都是逗号列表，但 section 名、来源路径、验收标准里出现逗号、空格、引号、`--` 时如何转义？`--set key=value` 的 key 空间、嵌套/点路径、类型（数组/布尔/数字）未定义。
- flag 与需求 JSON 字段（`operations`、`sourcesDir`、`deliverable.format`、`deliverable.structure`、`minChars`…）的映射表缺失；验收标准在 v0.1.0 需求 schema 里**没有对应字段**（`engine.js:126-137` 只有 `audience/language/mode/operations/sourcesDir/deliverable/rules`）。
- 优先级未定：显式 flag vs 预设 vs NL 抽取 vs 默认值；预设与 flag 冲突、`--set` 覆盖预设、同一字段重复 flag 是报错还是后者胜？
- 命令名空间未定：`/general-refine`（流程）与 `/general-refine`（预设）同名怎么选？`/review-guide` 是流程还是预设？`/materials <preset>` 的首 token 不是 flag，与"命令名后只解析开头 flag"的语法冲突。自定义命令与内置命令重名、两条定义声明同一命令名时的行为未定。DSH 命令名只允许小写字母/数字/`_`/`-`，不能用中文；需求"预设名以中文为主"与此不冲突，但要写明。
- NL 判定："高置信度用规则判定，不用模型自报数值"没有算法。什么叫"关键字段在用户话语中明确出现"？用户说"原汁原味"对应 `faithful`，"做成教材"对应结构？`operations`、`depth`、`granularity` 用户几乎不会逐字说；`sourcesDir` 通常只是"这些资料"；验收标准常是整段话。规则若是"字面出现"，几乎必然追问；若允许同义映射，映射表必须进规格与预设。另有否定、歧义指代、多候选值、多个预设都匹配、用户改口等情况。
- 追问召回阈值（R-07）需要"该追问"的金标，而"该追问"由这套规则定义；两者必须一起设计，不能用同一模型输出既做规则又做金标。

**DSH 约束（见 1.2）**：`/xxx` 的 handler 在命令面执行，**不产生模型消息**；纯 handler 只能做确定性解析/校验/建运行/回显，做不了 NL 语义抽取与追问。可行架构必须明确，例如：

- 路径 A（显式 flag / `--set`）：命令 handler 解析、按预设补全可确定字段 → 生成需求单预览（命令结果）→ 带 `--yes` 时原子创建 run 并提交首阶段消息给 agent；缺关键字段直接报错不启动。
- 路径 B（自然语言）：handler 将"命令名 + 原始输入 + 是否 `--yes`"转成一条发给 agent 的受控消息；由 agent 调 `materials_preview`/`materials_start` 工具，引擎做**规则校验**（而非信任模型 confidence），不合格则输出结构化追问（`ask_user_question` 或工具结果），不创建 run；`--yes` 也必须由引擎核验（不能只靠模型口头声明）。
- 需要决定：预览可见性（命令结果 vs 工具结果 vs 工作区文件）；`--yes` 在 NL 路径中如何持久化并让引擎校验；模型是否可以在无 `--yes` 时自行创建 run（需求 §3.2 又说可以，需与 R-01 合并定案）；命令是否 agent-scoped（只在素材预设内可见）还是全局；命令 handler 与 `materials_start` 的重复校验如何避免分叉。

**必须决定/验收**：命令 EBNF（含引号/转义/列表/空值/重复/未知/`--` 终止）；flag↔JSON↔来源↔默认值映射表；`--set` 命名空间与 schema；字段来源优先级；追问的结构化 schema（字段、原因、候选值、可否跳过、是否阻断）；`--accept` 的结构化验收 schema（见 R-04）；命令/预设/流程命名与冲突规则；两条路径的时序图与错误码；配套表驱动测试（合法/非法/边界/中文/Windows 路径）。

### R-03 独立验证、自证与信任边界（S0）

**问题**

- §8.1："模型独立验证角色：验证任务按需派发，使用独立子代理会话；可看到全过程；验证任务与生产任务分离并记录。" §8.2：关键结论/覆盖/引用/来源一致性"100% 确定性检查 + 独立模型验证"。
- §8.1 的"按需派发"与 §8.2 的"关键结论 100% 加独立模型验证"存在张力：对关键项是**强制**还是**按需**？需定义触发规则（例如：所有 `critical` claim、所有被验收标准引用的产物、所有未覆盖单元、所有缺口均强制；其余抽样）。
- v0.1.0 的实现是**自证**：
  - `review` 是普通 work 阶段，阶段说明要求模型"委派一个全新的独立评审子代理"，但**评审报告由生产者自己写入** `40_review/report.json`（`workflows/materials.json:82`）；引擎只检查 `verdict=pass`、`reviewer` 非空、`blockingDefects=[]`（`engine.js:500-522` 的 `json-gate`）。`reviewer` 是任意非空字符串，测试里直接写 `"independent-reviewer"` 即可通过（`tests/engine.test.mjs:129-134`）。
  - `50_final/VERIFY.md` 由生产者写（`workflows/materials.json:102`），只检查字数 ≥80；`VERIFICATION.json` 是引擎对 `lastChecks` 的摘要，不是独立证明。
  - `claims.jsonl` 的 `anchor` 只校验非空（`engine.js:478-486`），不校验锚点存在、页码/段落是否有效、`text` 是否真的出现在来源中。
  - 文件守卫只覆盖 `write`/`edit`（`index.js:74-92`）：`apply_patch` 可写 `.workflow` 与 `sources/`；`runs/<id>/00_intake/manifest.jsonl` 可被 `write`/`edit` 直接改；shell 更是完全绕过（`SECURITY.md:27`）。因此"代码强制/不可手工改写"的对外表述目前是**不准确**的。
- ADR-0004 已诚实写明"Model independence is role/session independence, not process/code isolation"；需求 §8.3 又把"审批仅经真人记录生效"列为拟检验性质。需要把"可证明/可强制"与"依赖宿主/流程假设"分开，不能把角色说明当成机制。

**必须决定/验收**

1. 建立引擎中介的验证任务：`kind=verify` 任务记录 `producerSessionId`、`verifierSessionId`、被验证产物哈希、验证范围（claim/unit/acceptance 项清单）、报告写入者（只能是该任务的 claimer）、完成时间与结果；生产者会话不能写入验证报告，也不能完成验证任务。
2. 独立会话身份以什么为准（`exec.agent` 的 session id / agent 名 / 实例 id）？必须稳定、可写入证据、重启后可核对；若同一模型不同会话不算独立，规范要明确写"同模型不同会话"的局限。
3. 验证范围与结论 schema：每个关键项 `pass/fail/uncertain/not-checked` + 证据；不允许"零问题"无范围通过；未检查项必须显式 `not-checked`，关键项不得 `not-checked` 通过。
4. 生产者不能自写验证结论；引擎在 submit/complete 时重算：哈希、manifest、覆盖终止状态、干净检查、证据索引；模型写的声明只作为 `attestation` 记录，不升级为 `engine-verified`。
5. 守卫范围：覆盖 preset 实际可用的所有变更工具（至少 `write`、`edit`、`apply_patch`；若启用 `str-replace-editor`/其他，同样覆盖），从 patch 文本解析目标路径；保护 `.workflow/`、`_dsh/` 内引擎文件、manifest、任务板、账本、证据、发布中的 `deliverables/`、`requirements/` 有效需求；明确 shell 绕过与"提交时复核"的边界，在 README/DETAIL/SECURITY 统一改口径为"best-effort guard + submit-time verification"。
6. 业务/语义验证（rubric、结构、教学效果）依赖独立模型 + 抽样人工；人工复核的样本量、记录、未达成项处理要可计算（R-07）。"可看到全过程"要定义验证者能读哪些文件、不能改哪些文件。

### R-04 覆盖账本、RTM、验收标准、主张-来源与证明包（S0）

**问题**：§7、§11 只给了"要有"的清单，没有 schema、归属、判定规则或通过条件；这些对象彼此依赖（没有结构化验收就无法算"未达成"，没有"关键结论"定义就无法做 100% 验证）。v0.1.0 只有 `manifest.jsonl`、`claims.jsonl`、`VERIFY.md`、`VERIFICATION.json`，不满足其中任何一项。

**必须定义的对象**

| 对象 | 必须写清的内容 | 最低验收 |
|---|---|---|
| 源单元与覆盖账本 | 每种输入类型如何枚举单元（pptx slide、docx 段落、pdf 页/文本块、图片、OCR 页、HTML 块…）；稳定 ID；提取状态；状态集与合法转移；`excluded` 必须 `reason`（谁批准/为什么）；`failed/uncertain` 不得算已处理；重新提取如何更新；"已用"与"已引用"的区别 | 单元清单生成器/提取器来源与版本；每个单元终态；完备性闸门（无 pending/silent omission）；缺一页/漏一图会被测试抓住 |
| 需求追踪矩阵 RTM | 用户需求条目如何枚举、冻结、编号；每条映射到产物位置（文件+标题/行/偏移）与证据；状态 `met/partial/unmet`；未达成如何记录与在对话总结呈现 | 每条需求有映射；未达成项在证明包与完成输出可见；测试注入未达成项 |
| 验收标准 | 结构化验收项：`id`、原文、类型（确定性/ rubric/人工）、目标产物、验证器、是否必需、状态；与需求文档、RTM、闸门的关系 | `--accept` 直接映射到此；引擎能判断每条是否达成；不得靠散文"已满足"通过 |
| 主张-来源映射 | "关键结论"的定义；`claim` 字段（id、text、label、sources、anchor、可复核引文、哈希、关键标记、最终位置）；锚点如何解析（页码/段落/字符区间）；确定性检查只能证明"引文确实出现在来源该位置"（需归一化规则），不能证明语义蕴含；语义由独立验证 | 假锚点/空锚点/文本不存在/改来源后不匹配均失败；最终产物去标记后仍能映射到 final 位置 |
| 冲突/主次台账 | 来源矛盾、权威顺序、裁定人/规则、结果、是否影响验收；"单源"标记只内部；如何进入/不进入成稿 | 冲突必入账；未裁定的冲突不能静默消失；有样例 |
| 证明包 | 目录内文件清单与 schema 版本；机器 JSON + 人读报告；证据索引（每文件 sha256）；每类证据的 provenance（engine/model/human）；工具与命令证据（命令、退出码、版本、输入输出哈希）；缺口清单；未达成验收；产物哈希；每条关键结论的可复跑验证命令与样本 | 机器数据是源、人读报告由机器数据生成（反向自证禁止）；空包/缺哈希/无范围报表被拒；样例包逐项可复跑 |

**"可复跑的验证命令"必须具体**：对"原文事实"类结论，可定义 `node scripts/verify-claim.mjs <run> <claim>` 解析 anchor → 在来源中定位引文（规范化空白/标点/OCR 容错规则）→ 输出匹配区间与 sha256；对语义/归纳类，确定性部分只能验证"引文存在 + 锚点合法 + 来源哈希匹配 + 结论位于最终位置"，并明确标注"语义支持由独立验证者标记为 pass/fail"。否则"每条关键结论可复跑验证"是空话。

**规模**：1000+ 单元、20–200 文件、<500MB；要给出账本/任务板更新的复杂度与实测（不能每提交一个单元重写整份大 JSON 并重算全部哈希；至少给出基准或设计论证）。

### R-05 目录契约、run/req 身份、历史保留与迁移（S0）

**冲突/含糊**

- §2.2 默认：工作 `_dsh/`、最终 `deliverables/<req-id>/`、证明 `evidence/<req-id>/`；§2.3 "历史运行记录永不自动删除"；§2.1 `requirements/<req-id>.json` 是有效需求单；§3.3 有效需求单写入 `requirements/<req-id>.json`。
- 同一 `req-id` 第二次运行：`deliverables/<req-id>/`、`evidence/<req-id>/`、`requirements/<req-id>.json` 是否被覆盖？v0.1.0 的 `chooseRunId` 会生成 `REQ-001-2`，但交付物仍在 run 目录下；v0.2 改成按 req-id 聚合后，**覆盖即删除历史**，与"永不自动删除"直接冲突。需要决定：交付/证明路径含 runId？含 `req-id@version`？同 req 重跑新版本目录并保留旧版？还是禁止同 req 重跑？
- `requirements/<req-id>.json` 的归属冲突：v0.1.0 README/DETAIL 教用户把模板复制到 `requirements/REQ-001.json` 编辑（`README.md:33`、`DETAIL.zh.md:15`）；v0.2 把它当"有效需求单"由引擎写入。用户手写的输入若被引擎覆盖，是数据丢失；若引擎不覆盖，又该把有效需求写哪？建议方案之一：`requirements/` 归引擎（有效需求，带 `schemaVersion`、字段来源、输入哈希），用户原始输入放 `requests/` 或由命令/工具生成；或明确"同路径视为输入，引擎在确认时原子更新并保留原文件备份/差异"，两者都必须有迁移测试。
- "每个需求/预设可声明自己的工作目录、最终目录与证据目录"：自定义目录的合法范围、是否必须位于 workspace 内、能否互嵌/与 `sourcesDir` 重叠、绝对路径/符号链接/大小写（Windows）/尾斜杠如何处理？最终目录"只放交付物"由谁检查、何时检查（完成时 + 发布时）？
- `sourcesDir` 可与 `_dsh/`、`deliverables/`、`evidence/` 重叠：v0.1.0 只检查相对路径且不含 `..`（`engine.js:99-101`），若 `sourcesDir: "."` 或包含 `runs/`，manifest 会包含运行自身产物，后续提交因 manifest-integrity 失败或自指；必须显式拒绝。`sourcesDir` 包含 `requirements/`、`deliverables/` 同理。
- `.dsh/materials/`（定义搜索）与 `_dsh/`（工作目录）名称相近、语义不同；`~/.dsh/materials/` 与本机 DSH profile 目录同名。要在规格里画清楚"三个 DSH 目录各放什么"，避免用户/实现混淆。
- v0.1.0 的 `deliverable.file` 必须位于 `50_final/`（`engine.js:106-111`），与 v0.2 的最终目录模型冲突；`50_final/VERIFY.md`、`50_final/VERIFICATION.json` 位于交付目录中，违反"最终目录只放交付物、证明独立"（`workflows/materials.json:96-100`、`engine.js:643-648`）。
- §4 "确认执行计划"包含 WBS/预算；这些计划产物、任务板、账本都在 `_dsh/`；需定义 `_dsh/` 下每个 run 的子布局、锁/临时文件、清理检查、是否隐藏（`_dsh` 不是点目录）。

**必须决定/验收**：路径解析与约束（workspace-relative、禁止绝对/`..`、规范化、Windows 大小写、symlink 策略）；互斥/包含矩阵；同 req 多 run 的路径与保留策略；`requirements/` 所有权；发布/清理检查；`_dsh/` 布局；迁移矩阵（见 §3.2）；对所有非法路径组合的测试。

### R-06 并发、锁、幂等、崩溃一致性（S0）

**§8.4 的承诺**：同一 run 跨进程文件锁串行化；同阶段并发提交先通过者生效，其余返回"状态已变化"；状态原子写入；崩溃后以最后提交状态为准，未入账产物重新校验。

**需求未定义的部分**

- 锁的语义：锁文件位置/命名/获取顺序；超时、重试、公平性；持锁期间是否执行慢操作（哈希 500MB、渲染、编译、子代理工作）；崩溃遗留锁如何判定过期（PID 复用、主机名、心跳）；Windows 上删除/重命名的差异；是否跨多 run/任务板/迁移加锁；锁依赖从哪来（Node 无内置跨进程 `flock`；可用 `open('wx')` 锁文件，但需要过期与崩溃恢复设计）——这涉及 CONTRIBUTING "零第三方依赖优先/新增依赖须 ADR"。
- "先通过者生效"：以锁获取顺序还是提交成功顺序？A 拿锁校验失败后 B 成功，返回什么？A 重试看到新状态应得什么错误码/文本？是否所有冲突都返回统一 `STALE_STATE`？
- 幂等：模型调用超时后重试 `materials_submit`，如何区分"上次已提交成功"与"新一次提交"？需要 `requestId`/`attemptId` 或基于 `(run, stage, expectedVersion, artifactHashes)` 的幂等键；`--yes` 启动也需幂等（重复命令不能产生 `-2` 或覆盖）。
- 崩溃模型："崩溃"是进程被杀，还是断电/内核崩溃？当前 `writeJsonAtomic`（`engine.js:52-57`）只有临时文件 + rename，**无 fsync 文件/目录**；断电模型下 rename 可能先于数据落盘，不能承诺"最后原子提交"。需要明确假设（进程崩溃 vs 持久化断电），并据此决定 fsync/目录同步/ Journal。
- 提交顺序：v0.1.0 成功路径先 `appendEvent(stage/completed)` 再 `saveState`（`engine.js:708-724`），失败路径先 `saveState` 再 `appendEvent`（`engine.js:703-706`）；崩溃可能产生"有完成事件、无完成状态"或反向。需定义 state 为唯一权威、events 为派生审计，或两阶段提交/恢复对账；证据（VERIFICATION）与 state 的先后关系同理（`writeVerification` 在 `saveState` 前，`engine.js:717-724`）。
- 产物与状态的原子性：产物先写、校验、记录哈希、再提交状态；崩溃后"未入账产物重新校验"要具体：重算哈希、重新过闸、重新跑独立验证还是仅重算哈希？未入账的最终交付物能否被发布？发布到 `deliverables/` 的原子性（临时目录/重命名）与崩溃恢复。
- 启动：`chooseRunId` 先 `pathExists` 再返回（`engine.js:184-198`），并发 start 可选中同一 runId；`startRun` 先建目录/写快照/哈希 500MB，最后才写 state（`engine.js:266-309`）；崩溃/并发留下半初始化目录，后续 `chooseRunId` 将其视为已占用，且无 state 不被 `listRuns` 识别；应原子分配 run 目录并在最后可见化。
- 审批与提交并发：`materials_approve` 与 `materials_submit` 同时到达；审批期间状态被改；审批者拿到的 context 哈希与提交时不一致。

**必须验收**（测试矩阵见 V-05）：多进程并发 start/submit/approve/task claim；同阶段并发恰一个成功、其余得到明确的状态已变化错误且无副作用；重试幂等；故障注入在临时写/rename/fsync/事件/证据/发布各点，恢复后状态为最后提交或可安全重放；锁崩溃后可恢复；Windows + Linux 各跑一遍；TLA+ 对同一协议建模（V-01）。

### R-07 Harness 阈值与质量 rubric（S1）

**§12.2 的四个阈值没有可操作定义**：

- "关键字段准确率 ≥95%"：单个字段还是字段槽位合并？当系统正确地"不抽取而追问"时算正确吗？分母是否只算金标有明确值的槽位？是否按字段分列（mode/operations/format/structure/sources/accept）？
- "该追问时追问的召回率 ≥95%"：金标"该追问"的判定规则与标注者；系统追问后用户回答再启动是否算该轮召回；一次追问里命中多个缺失字段算一次还是多次；**没有"误问率/过度追问率"或平均追问轮次上限** → 系统可以"总是追问"拿到 100% 召回，同时关键字段准确率也高（因为答案来自用户）。必须加防刷分指标与自动启动率/一次通过率。
- "错误默认率 ≤1%"：分母是什么？关键字段按 §3.3 不允许静默默认，若严格执行则关键字段"错误默认率"恒为 0，指标应改为衡量"把用户未指定的字段误判为默认/把用户指定值误判为默认"，或覆盖非关键字段默认值；必须写清。
- "非法启动 = 0"：什么是非法启动（缺关键字段/非法枚举/未确认/无 `--yes`/未知预设/重复冲突/未通过规则校验）？如何埋点（每次 start 尝试记录结构化事件）？"0"是确定性闸门（规则测试全过 + 埋点审计 0 条）还是抽样统计（零观测不等于零概率，需给样本量/置信说明）？
- 样本量：若用"零失败"证明单侧 95% 置信下界 ≥95%，至少需要 **59 个有效样本全对**；要把"错误默认率 ≤1%"以零失败证明到单侧 95% 置信，需要约 **299 个有效样本全错为 0**。当前基线没有 n、置信区间、标注者、仲裁、随机种子或数据集版本。可以按点估计考核，但必须明说，不能既无统计设计又声称门槛。
- **质量 rubric 评测没有阈值**：§12.1 第 3 类只说要"rubric 评测与回归基线（模型/人工评分）"；§12.2 只给了 NL 与确定性/形式化阈值，**没有交付质量分数的通过线**。评分项（结构/准确/全面/语言/深入浅出/易查）、量表（1–5 的锚点描述）、权重、每预设门槛、由谁评、评几个样本、分歧如何处理、基线与相对退化如何算，全部缺失。
- **相对基线**：v0.2 首版没有上一版 Harness 基线。需定义"相对"的参照：冻结种子基线（seed baseline）还是上一发布；若无，首版只设绝对门槛并冻结基线供后续比较。数据/代码/模型/提示词任一变化都会让分数漂移，需记录评测时的模型路由与版本（与"统一主会话模型"相关）。
- **数据与防污染**：种子语料如何生成、多大、标注者是谁、是否与开发提示词/规则表隔离；真实话语后续补充如何合入；评测集哈希与版本；是否允许调参后复用同一评测集；至少保留 held-out 子集或记录过拟合风险。评测脚本要本地可跑、输出机器可读报告（含阈值判定与退出码）；结果版本化、可复现。

**验收**：规格中一张指标表（名称/公式/分母/金标/样本量/阈值/统计口径/数据版本/命令/输出路径）；一张 rubric 表（id/描述/量表锚点/权重/阈值/评分者）；一份评测运行报告模板；防刷分负例（always-ask 策略不通过）；"非法启动"埋点与审计。没有这些，§12 的发布门槛无法判定。

### R-08 模式×算子×provenance×多源/示例规则（S1）

- §3.3 只列 `mode` 三个枚举，**没有定义 faithful / synthesize / expand 各自允许什么**；§5.3 讲多源三角验证与权威顺序；§9.1 定义"来源标签"为内部标记；§5.1 的算子说明在 v0.1.0 的 `workflows/materials.json:7-15`，但那是实现，不是基线。
- v0.1.0 的内部不一致：`normalizeRequirement` 默认 `mode=faithful`、默认 operations 含 `induce`（跨源归纳）（`engine.js:88-92`）；`describeState` 说 faithful 禁止外部来源/无依据扩展、synthesize 允许跨源归纳、expand 才允许外部补充（`engine.js:824-831`）；但 `checkClaims` **不读取 mode**，`跨源归纳` 与 `外部补充`（带 URL）在 faithful 下也通过（`engine.js:451-498`）。`expand` 算子与 mode 的约束在 `normalizeRequirement:96` 有检查，但来源标签没有对应约束。
- `explain` 算子说明要求"构造的示例须标注为示例"，但 provenance 枚举只有 4 个，没有"示例"标签；示例/例题答案如何标注、是否算"模型推断"，没有规则；教材/复习/开卷的最终成稿要求无引用痕迹，示例与自测答案的来源追溯如何在证据中保留，也未定义。
- "关键事实优先多源三角验证；只有单源支持的必须明确标「单源」（仅内部）；冲突必进台账"——`单源` 在 claims schema/账本中的表示、是否影响验收、是否阻止成稿，未定义。"主次/权威顺序由流程、预设或需求单显式声明"——与 `--set`/字段的来源、冲突时默认顺序、人工裁定接口未定义。

**必须决定**：一张矩阵（mode × 可用算子 × 允许的 provenance 标签 × 来源类型 × 是否允许外部 URL/检索 × 最终呈现规则），并在 `claims-valid` 与 draft/final 闸门按需求实例执行；"示例"的标注方式；单源标记与冲突台账字段；多源覆盖的最低要求（哪些结论必须 ≥2 源、无法满足时如何入缺口）；测试覆盖每个格子与 v0.1.0 旧需求的迁移默认值。

### R-09 任务板、子代理角色、1000+ 长任务与断点续跑（S1）

- §7/§5.1：持久任务板存工作区、与运行状态同源；工作分解为 DAG/工作包；子代理认领、互审、独立验证任务入账；默认 4–8 并发；1000+ 单元可恢复。
- 需求没有定义：任务状态机（pending/ready/claimed/in_progress/blocked/review/done/failed/cancelled…）、owner 身份、claim 原子性、租约/心跳/超时回收、依赖与重试、失败原因、互审/验证任务的生成者、非 owner 能否完成/释放、任务与阶段/产物/单元/验收项的关联、崩溃后 in_progress 任务如何恢复（重排还是保留 claim）。"断点续跑"是否跨会话恢复模型上下文，还是只恢复工作区状态与任务板？"允许跨会话断点续跑"与"存工作区文件、DSH 存储只放会话临时状态"意味着模型需从文件重建上下文；需定义恢复入口/工具（`materials_resume`? 仍用 `materials_status`?）。
- 子代理如何拿到任务板工具？当前产物只有 4 个工具，预设下子代理是否有 `materials_*` 工具、能否调用 `materials_approve`、能否 `materials_submit`？需要角色/权限：生产者（主会话）、工人（子代理）、验证者（独立会话）、审批者（真人）。子代理身份如何映射到 owner（`exec.agent` 的 session id 是否在 spawn/恢复/重启后稳定）？否则"子代理认领"不可审计、可被生产者代写。
- 并发上限：实际子代理并发上限由 Host/团队配置决定（安装版 README guidance 写 8，本会话系统提示写 128，二者不一致，必须实测）。若上限为 8 而需求默认取 8，则无验证者/主会话余量；配置上限、验证者预留、任务板认领超时都要定义，且不得写死数字。预算字段（§6.5/§4"预算"）与自动连续执行的停止条件也需定义（时间、token、子代理数、重试次数；超预算时是暂停待确认还是失败）。
- 性能：1000+ 任务/单元的 claim/complete 更新不能每次全量重写并重哈希，需要布局选择（单 JSON + 增量/分片/每任务文件）与基准；否则 4–8 子代理会在文件锁上串行化。
- 验收：并发 claim 同一任务恰一成功；非 owner 完成被拒；验证任务不能由生产者认领/完成；租约过期回收；崩溃恢复把 in_progress 任务标回 ready/需复核；1000 任务基准；跨会话恢复 E2E。

### R-10 TLA+ 不变量与形式化边界（S1）

§8.3 的"拟检验性质"需要改写为可形式化的精确定义，否则无法写规约：

| 原文 | 问题 | 建议定义（供规格参考） |
|---|---|---|
| 唯一活动阶段 | 若实现只有一个 `currentStageIndex`，在 TLA+ 里是恒真；只有对并发提交者的本地副本+提交协议建模才有意义 | 任意已提交状态中，`current` 阶段恰一个；两个并发提交不能各自推进到不同的下一阶段 |
| 不过闸门不推进 | 要定义"闸门通过"包括哪些动作（artifact 哈希、checks、manifest 完整性、干净检查、验证任务完成） | 阶段推进动作的前置条件 = 全部必需检查结果为 pass 且产物哈希已入状态；任何失败路径不改变 `currentStageIndex` |
| 来源清单冻结 | "清单冻结"还是"来源文件不变"？当前实现是 tamper-evident（每次提交重算），不是 preventive | manifest 的路径→哈希集合在 start 后不可变；环境可修改源文件，但下一次提交不得推进（检测属性） |
| 完成必有交付物与证据 | 需定义"证据完整"的最低集合（哈希、证明包索引、必需验证项）与"交付物存在"的校验时点 | completed ⇒ deliverable 存在且哈希匹配 ∧ 证明包完整 ∧ 必需验收项均非 unmet（或明确记录未达成） |
| 并发提交先通过者生效、不双推 | 需对实现协议建模（锁/CAS、读-校验-提交），并固定"通过"的定义 | 对同一 `(run, version)` 的两个提交，至多一个提交成功；失败者观察到新版本并返回 `STALE_STATE`；无丢失更新；attempts 单调 |
| 崩溃后状态保持最后原子提交 | 需定义崩溃模型与"原子提交"边界；如果规约把提交当成单步原子动作，则该性质是假设不是证明 | 将写入协议建模为多步（写临时、flush、rename、事件、证据）；崩溃可发生在任意步；恢复后状态等于最后已提交状态，临时/未提交产物不被视为已入账，重放安全 |
| 审批仅经真人记录生效 | TLA+ 无法证明"是人"；只能证明审批阶段只能由记录在案的审批动作推进，且真人属性是宿主/流程假设 | 审批推进前存在与该阶段/产物哈希绑定的 `approval` 记录；`materials_submit` 不能推进审批阶段；`approval` 仅由宿主的问答通道产生（环境假设，写入威胁模型，不宣称形式化证明） |

另外：TLA+ 的抽象应覆盖"锁获取/释放"或"版本 CAS"具体协议，否则并发性质是空的；1000+ 单元对模型状态空间无影响（应把单元数抽象为有限常量，或先证明控制面不变量与单元数无关）；崩溃/时钟不依赖 wall-clock 排序；审批、验证者、迁移脚本也要纳入或显式排除并说明。要求：`formal/` 下每个不变量对应规格 REQ、实现位置、测试、TLC 配置；附一个**负对照**（例如去掉锁/去掉版本校验/跳过 gate 的变体必须产生反例），证明模型不是恒真；固定 TLC/JDK 版本与运行脚本，输出可复现证据（见 V-01）。

### R-11 工具链、预检、渲染与降级（S1）

- §6.2："OCR 依赖 Tesseract 等外部二进制；LaTeX/PDF 编译依赖环境 xelatex 等，启动时预检并报告缺失，不随 bundle 分发 TeX 发行版。" 但"报告缺失"后是**阻断启动**还是**带缺口继续**？`faithful-reconstruct` 的最终格式是 PDF 且"以 LaTeX 编译"（§6.4），缺 xelatex 时不能完成；应在确认/启动前失败，而不是跑到 finalize 才炸。OCR 缺语言包/低质时按 §6.2 标"质量不足/提取存疑"继续并列缺口；但如果某关键页/图只有 OCR 可得，验收应记为未达成。
- §6.4："输出：Markdown、DOCX、PPTX、PDF、HTML；md/html 内置确定性生成；docx/pptx/pdf 走 DSH Office 工具或技能；HTML 单文件自包含；faithful-reconstruct 的 PDF 以 LaTeX 编译。" 需明确：`pdf` 的默认渲染器是 Office 还是 LaTeX？Office 工具链（`dsh-tool-document` 需要 Office skill/Office kit）在目标 DSH 0.4.x 上并非必然可用；工具只产出临时文件、由 shell 复制（见 1.2），这条路径与"工具守卫"和"证据"如何配合？`document_convert` 的临时文件哈希如何入证据？转换后的最终文件由谁写进暂存/交付目录？
- "HTML 单文件自包含"没有定义：是否内联全部 CSS/JS/图片/字体？是否允许外链（CDN/图片 URL/远程字体）？是否允许 `<script>`？离线打开是否必须完整？大小上限？用什么工具验证（无外部请求、无缺失资源）？开卷资料若用 HTML，考场离线可查是核心体验，必须给出可检查的定义与测试。
- 预检不能只 `--version` 探测：要实际验证最小中文 `xelatex` 编译（含所需字体/宏包）、`tesseract --list-langs` 含所需语言、Office 转换冒烟（docx/pptx→pdf）、PDF 文本层提取、HTML 自包含检查；记录工具版本/路径/哈希到证据。本机事实：Tesseract 只有 `eng/osd`，无 `chi_sim`；xelatex/ctex 有；PATH 无 LibreOffice；Java 8；Office Kit 未测。这些必须进规格的能力矩阵和发布前测试环境说明。
- 性能/预算：2 小时目标、<500MB、20–200 文件；什么条件下测（机器规格/源类型/并发）、超时后行为（暂停/继续/缺口）、跨会话续跑入口；"不作硬超时强杀"意味着不能自动杀，但要有预算告警与用户可取消。1000+ 单元与 4–8 子代理的吞吐目标没有验收指标。
- 转绘（§6.3）：默认保留原图；启用时"高质量转绘"的能力来源是什么（DSH 当前工具/模型是否有图像生成/编辑能力？）未说明；转绘件需保留原图对照、标注并校验映射位置——"映射位置"如何验证（人工/图像匹配/占位检查）？如果无可用转绘能力，应默认关闭并记为后续，而不是做不可验证的"高质量"。

### R-12 最终产物干净 vs 可追溯（S1）

- §9.2：最终产物不带内部状态标签、来源等级标签、claim id 或机器锚点；调研/尽调报告保留正常引用与参考文献；教材/复习/开卷默认不带引用痕迹；草稿可留内部锚点，最终渲染时转成正常成稿或移除。
- §9.3：缺口/未达成验收只在证明报告与对话总结中呈现；成稿不写"存疑/失败"字样。
- §11：每条关键结论附可复跑验证命令、输入输出哈希与样本；证明目录独立于最终目录。
- §6.4/§7：最终目录只放交付物；证明目录独立。
- 冲突/风险：
  1. **v0.1.0 相反**：draft 必须含 `[S001 · p.3]`（`materials.json:56-67`），final 也允许/测试断言含 `[S001 · p.1]`（`tests/engine.test.mjs:163-168`）；`VERIFY.md` 与 `VERIFICATION.json` 在 `50_final/`。v0.2 必须改，且不能只是"再加一条 forbidden pattern"。
  2. "不带任何内部标记"与"调研报告保留正常引用"并不矛盾，但要求**预设级引用策略**：`citationMode: none | normal` + 允许的引用样式（作者-年份/脚注/编号）；内部锚点语法（如 `[S001 · p.3]`、`[[claim:C001]]`）必须从最终稿完全消失，而正常引用（如 `[1]`、`（作者，年份）`）可出现。若检查器只按 `\[S\d+\]` 判断，可能漏掉 `{{C001}}`、`来源：S001`、`原文事实`、`模型推断`、`单源`、`提取失败` 等变体；若一刀切禁 `失败`/`存疑`，又会误伤正文（如"失败案例分析"）。
  3. **渲染后检查**：md/txt 可直接文本扫描；docx/pptx/pdf 必须解包/提取文本（docx 的 `word/document.xml`、pptx 的 `ppt/slides/*.xml`、pdf 文本层/页图；扫描 PDF 可能无文本层）再检查；`HTML` 要检查可见文本与内联资源。v0.1.0 的 `checkForbidden` 以 UTF-8 读最终文件（`engine.js:524-541`），对二进制产物基本无效，必须换实现。
  4. **traceability 不能随标记一起丢**：去掉锚点后，证据里的 claim 需要记录它在最终成稿中的位置（文件 + 段落/标题/字符偏移或文本指纹），且该映射在渲染后复核；否则"每条关键结论可追溯"只对草稿成立。渲染器应支持确定性标记剥离（比如 draft 用内部标记，渲染时按规则转为正常引用或删除），而不是靠模型自由改写。
  5. **"缺口不上成稿"与"成稿干净"**：无法解决的缺口导致验收项未达成时，成稿仍要干净，但**不能静默**——证明包与完成输出必须显式列出；同时成稿不能因未达成而写"存疑/失败"或内部说明。`renderView` 完成态目前只有"Run completed. Present the deliverable."（`engine.js:875-878`），没有缺口/未达成摘要；v0.2 完成工具输出必须带证明包路径、缺口、未达成验收，否则"对话总结告知"依赖模型自觉、不可验收。
  6. **normal citations 的"正常"由谁判定**：调研报告引用需与 claim-source 映射一致（来源真实、可定位）；教材/复习/开卷若误带引用也算干净失败还是允许？按预设开关。

**必须决定/验收**：预设级输出干净策略矩阵（引用模式/允许标记/禁止标记/检查器）；内部标记语法与剥离规则；对渲染后产物的检查方法与测试（含二进制、无文本层 PDF、HTML 自包含）；draft 位置 ↔ final 位置映射写入证据；成稿内不得出现内部状态字样（按语法而非普通词子串判定）；未达成验收在完成输出和证明包中可见；保留调研报告正常引用的合法样例与反例。

### R-13 工作区定义、校验器与内置覆盖/免审批（S1）

- §4：搜索优先级 工作区 `.dsh/materials/` > 用户 `~/.dsh/materials/` > bundle 内置；流程定义可声明工作区命令校验器（脚本+参数，退出码判定，记录输出摘要）；自定义流程可显式声明免审批，但证据中标记"未经人工审批"。
- **覆盖漏洞**：若工作区定义可以覆盖内置流程名/命令名（`general-refine`、`/ppt2book`、`/review-guide`…）并声明免审批，用户以为在跑内置流程，实际跳过了人工审批；"内置流程全部包含人工审批"就被名字绕过。必须二选一并写入规格与测试：
  - 内置 ID/命令名保留，工作区同名定义拒绝加载（推荐）；或
  - 允许覆盖但强制继承内置的 approval/gate 下限（免审批只能在自定义新名称上声明），且证据记录定义来源、文件哈希、`approvalPolicy`、是否免审批。
- **校验器信任**：工作区校验器是用户可写的本地代码，运行它等于执行本地代码——这是有意的扩展能力，不是安全边界。需求 §4 说"以退出码判定，记录输出摘要"，而 §8.1.3 又要求"要求声明覆盖范围并附证据；不允许空泛『零问题』通过"。仅退出码+空输出无法区分"全面通过"与"脚本什么都没做"。规格需定义：校验器必须输出结构化 JSON（`scope`、`checked`/`skipped` 计数、`sample`、`findings`、`coverage`），引擎校验 JSON 形状与 scope 非空，失败/缺失/超时/无法解析一律阻断；覆盖声明写入证据并标明"由工作区脚本声明，引擎不证明其充分性"；超时/输出上限/工作目录/环境变量/参数替换/解释器（node/pwsh/bash？跨平台）/退出码语义；内置不变量（manifest、clean、approval floor、evidence）不可被自定义校验器关闭。
- **定义加载失败**：坏 YAML、未知字段、未知 check/算子、重复 id、缺失 stages、首阶段非 intake、末阶段无 deliverable、approval 作为最后阶段（v0.1.0 会在完成渲染时崩溃，见 G-06）——必须 fail-closed 且启动前报错；同名多来源覆盖要记录实际生效来源；未定义/未知枚举不得静默跳过。
- 校验器/定义来源与哈希要进运行快照与证明包，保证"当时用的哪份定义"可复现；工作区自定义目录（work/final/evidence）与内置安全边界的关系（R-05）。
- 运行期定义变更：快照冻结；升级后旧 run 用快照；`_dsh/` 中定义/预设快照的哈希进证据。

### R-14 YAML/定义 schema、搜索优先级与依赖决策（S2）

- §4 "数据化 YAML（JSON 也接受），定义中不允许任意 JS"。Node 没有内置 YAML 解析器；当前 `package.json` 无依赖、CONTRIBUTING 说"零第三方依赖优先；新增依赖必须在 PR 说明并记录 ADR"。需要尽早决定：引入安全的 YAML 解析依赖（并评估许可证/供应链/包大小）还是实现受限 YAML 子集（风险：锚点/别名、多文档、标签、重复键、类型推断、块标量、Unicode 等与通用 YAML 的差异）；使用哪个加载器、是否禁用自定义 tag（**绝不能复用 Cordis loader 的 `!!js` 能力**去解析工作区定义）；解析上限（大小/深度/别名炸弹）；重复键默认报错。
- 必须给出 workflows/presets 的正式 schema：字段、必填/可选、版本、默认值、未知字段处理、校验时机（加载 vs 启动）、版本兼容与迁移；`operators` 是"选择/排序"还是 v0.1.0 的"描述映射"；preset 如何引用 workflow、如何声明命令名/字段默认值/目录/引用策略/rubric/审批策略/预算；`/materials <preset>` 与直接命令的解析；工作区/用户/bundle 三级的覆盖/合并规则（整份替换还是字段合并？定义 id 以哪个为准？）；同名 workflow/preset/命令冲突；缺失 bundle 内置目录时行为；工作区定义文件被删除后 run 快照仍可继续。
- v0.1.0 的 `workflows/materials.json` schema（stages[].kind 仅 intake/work/approval、固定 checks、operators 描述、单 approval、无 presets、无 YAML）与 v0.2 定义不兼容，需要迁移/保留策略；是否继续支持 JSON 旧定义（只读/转换/拒绝）要明确。
- 依赖与打包：新增运行时依赖要进 `package.json`、`files`、许可证说明；TLC/Harness 可以只做 dev 工具（不随包安装），但要固定获取与校验方式；`engines.dsh` 目前缺失（基线要求声明 0.4.x）；preset 的显示名、命令、`skills/`（最多一个仅供模型加载的说明技能）是否打包。

### R-15 治理与文档漂移（S3）

- 远程仓库：§14 写"远程仓库后续再建（先本地独立 git）"、ROADMAP 把 remote setup 列为 out of scope，但仓库已配置 `origin`、已有 PR #1、README/package 已写 GitHub URL；应更新描述或调整路线图，避免"发布动作（GitHub Release）"与"out of scope"打架。
- 预设/流程命名：需求 §5.2 把 `general-refine`、`review-guide`、`faithful-reconstruct` 同时列为流程与预设；示例 `/review-guide` 是流程还是预设？命令名与 preset 名的解析需在 R-02 定案。v0.1.0 预设显示名是英文 "Materials Workflow"，与"预设名以中文为主"不一致。
- `SECURITY.md` 只列 `0.1.x`，v0.2 发布前更新；`CHANGELOG`、`README`、`DETAIL`、`TRACEABILITY` 在发布时需同步；`docs/specs/README.md` 要求的六项内容可作为 spec 审查清单的基线。
- `.github` CI 只有 `test(linux)`/`test(windows)`/`manifest`；未跑 TLC/Harness（符合 §14"CI 后续再加"），但 `ENGINEERING-PROCESS` 把 TLC/Harness 写进 PR/DoD，需明确"本地必须跑、证据进 PR/发布记录"，并防止后续 CI 绿被误读为发布就绪。
- `CONTRIBUTING` 要求 TDD 先红后绿，但 squash 合并后历史看不到红；PR 模板应要求贴失败测试名/输出或保留红-绿提交证据；单人自审情况下，至少由长期独立审查员对规格、关键 PR、发布各留一次审查记录（不改治理文件也可先在 PR 中执行）。

---

## 3. 现有 v0.1.0 与 v0.2 的差距、兼容与迁移风险（G）

### 3.1 差距总览

| v0.2 要求 | v0.1.0 现状 | 差距 |
|---|---|---|
| 数据化 YAML/JSON 流程与预设；工作区/用户/bundle 搜索；工作区校验器 | 仅内置 `workflows/materials.json`（JSON）；无 presets；无 YAML；无自定义校验器；无 schema 校验 | 全新模块；v0.1.0 JSON schema 不兼容 |
| 命令 `/xxx` 与 `/materials`；flag 解析；NL 规则抽取；需求单物化 | 无命令；仅 4 个工具；需求 JSON 由用户手写/模型传路径；无字段来源/默认值/假设 | 全新模块，且受 DSH 命令面约束（R-02） |
| 覆盖账本、RTM、claim-source、冲突台账、验收标准 | 仅 `00_intake/manifest.jsonl` + `claims.jsonl`（非覆盖账本）；无 RTM/冲突/验收字段 | 数据模型缺失 |
| 持久任务板、DAG、互审、独立验证任务 | 无 | 全新模块 |
| 目录契约 `_dsh/`、`deliverables/`、`evidence/`；清理检查 | `runs/<runId>/00..50_*`；交付物与 `VERIFY.md`/`VERIFICATION.json` 在 `50_final/` | 布局冲突，见 3.2 |
| 三套流程 + 预设（摘要卡/尽调/拓展/模板/复习/开卷/PPT→教材） | 一个 `materials-refine` 流程；无预设 | 流程/预设/命令全缺 |
| 提取/渲染分离：md/txt/docx/pptx 确定性；PDF/HTML/OCR 走技能；md/html 内置生成；docx/pptx/pdf 走 Office；单文件 HTML；LaTeX；模板覆盖；预检 | 无提取器、无渲染器、无模板覆盖、无预检；`FORMAT_EXT` 含 `xlsx`，无 `html`；docx/pptx/pdf 靠阶段说明让模型自己想办法 | 渲染/工具链全新；预检缺失 |
| 三条腿验证：确定性闸门、独立验证角色、TLA+/TLC | 只做内置闸门 + 说明文字要求评审子代理；无独立验证任务/证据；无 `formal/` | TLA+ 全新；独立验证需机制化 |
| 证明包 `evidence/<req-id>/`：机器 JSON + 人读报告 + RTM/账本/冲突/工具证据/哈希/可复跑命令 | `50_final/VERIFICATION.json` + `.workflow/VERIFICATION.json`（stage/lastChecks 摘要）+ 生产者 `VERIFY.md` | 内容与位置均不满足 |
| 最终产物干净（无内部标记/状态；按预设允许正常引用） | draft 与 final 都要求/允许 `[S001 · p.1]`；`VERIFY.md` 在交付目录；`forbidden-patterns` 只挡 3 个工具名 | 规则相反，需重构 |
| 确认门（需求单/计划）与自动连续执行 | 只有末尾一次 approval；执行由模型逐阶段驱动 | 状态机需重写 |
| 并发/锁/幂等/崩溃恢复 | 无锁、无版本、无幂等键、无 fsync；`events` 与 `state` 顺序不一致 | 核心重构 |
| Harness 三类评测与阈值 | 无 | 全新 |
| 0.1.0 数据可读/迁移 | `schemaVersion: 1`，无迁移/版本分派 | 见 3.2 |

### 3.2 迁移矩阵（必须逐项定案并写测试）

| 对象 | v0.1.0 | v0.2 目标/风险 | 必须决定 |
|---|---|---|---|
| `runs/` 目录 | `runs/<runId>/00_intake…50_final`、`.workflow/` | 新默认 `_dsh/` + `deliverables/<req-id>/` + `evidence/<req-id>/`；ADR-0002 称 `runs/` 被取代 | 旧 run 只读、原样保留？自动迁移还是显式 `migrate`？迁移后继续推进还是仅导出？旧 run 的交付物如何映射到新目录而不复制/覆盖？ |
| 状态 schema | `schemaVersion: 1`；`currentStageIndex`、`stages[].{status,attempts,lastChecks,lastSummary,artifacts}`、`approvalRecords`、`deliverable`；`loadRun` 不校验/不迁移 | v0.2 需确认记录、验证任务、账本指针、证据索引、版本/幂等字段；旧字段语义变化 | 版本分派与拒绝未知版本；v1→v2 迁移脚本/幂等/崩溃恢复；是否保留 `runs/` 只读；旧 state 被 v0.2 读取时绝不能按新语义解释；旧 run 能否继续提交（定义快照是 v0.1.0 的 `materials-refine`，新引擎可能不支持其 checks/阶段） |
| 需求 schema | `id/title/audience/language/mode/operations/sourcesDir/deliverable{format,file,structure,minChars,minBytes}/rules{forbiddenPatterns}`；缺省会自动补默认值 | v0.2 关键字段不得静默默认；需字段来源/默认值/假设；`acceptance`、`depth/granularity`、`citationMode` 等新字段；`deliverable.file` 从 `50_final/` 改为最终目录；新增 `html`、移除 `xlsx` | 旧需求文件（缺字段）兼容策略：拒绝并提示迁移，还是 legacy 模式下补默认并标 `source=default`；`xlsx` 旧需求如何处置；`requirements/<req-id>.json` 覆盖问题（R-05） |
| 工具 API | `materials_start {requirement,runId?}`、`materials_status {run?}`、`materials_submit {run?,stage?,summary}`、`materials_approve {run?}`；`host:'independent'`；全局可见；无角色限制 | 需 preview/start/confirm/plan/task/ledger/verify 等工具或子命令；命令入口；角色/权限；返回文本与结构化输出 | 旧工具是否保留（兼容别名/版本化）？返回值/错误码变化如何迁移？`materials_start` 是否要求 `--yes`/确认记录？哪些工具允许子代理/验证者调用？ |
| 文件守卫 | 仅 `write`/`edit`；`.workflow` 段 + `sources/`；`runs/` 存在才生效；`apply_patch`/manifest/其他文件不受保护 | v0.2 需保护 `_dsh` 引擎文件、manifest、任务板、账本、证据、有效需求、交付发布区；覆盖所有写工具 | 守卫范围与实现（patch 路径解析）；"guard 只做 best-effort、提交时复核为权威"的口径；`__tests__` 对 `apply_patch`/shell 绕过行为的验收；旧 `runs/` 存在时新工作区的守卫如何触发 |
| 预设 | 单个 `preset-materials`（id `materials`，显示名英文 "Materials Workflow"）；`tool-subagent` 允许 `modelSelection/modelDiscovery`；`tool-document` 已挂 | 至少 3 个流程对应预设 + 开卷等；命令绑定；统一主会话模型；中文显示名；角色/工具差异（工人/验证者/审批者） | 旧 preset id `materials` 保留还是迁移；`modelSelection: false`（或证明不违背）；子代理预设/工具白名单；`commands` 注入在无命令面的宿主中如何降级；preset 名称/说明/详情多语言 |
| 工作流定义 | JSON，`kind` 为 `builtin-intake` / `work` / `approval`；`operators` 为描述映射；固定 check 类型；单个审批；无 presets | YAML 优先 + JSON；新 schema（preset、命令、目录、引用策略、rubric、预算、校验器、单元类型、审批策略）；schema 校验 | 旧 `materials.json` 是否转换/保留只读；旧 run 快照与新定义引擎不兼容的处理；内置定义 id/命令保留规则（R-13） |
| 输出格式 | `md/docx/pptx/xlsx/pdf/txt`；无 html；无渲染器 | `md/docx/pptx/pdf/html`；faithful PDF 用 LaTeX；HTML 单文件；移除 xlsx | 旧 `xlsx` 需求迁移/拒绝；`txt` 是否继续；渲染器选择与证据；`50_final/` 路径迁移 |
| 包内容/发布 | `files` 含 `index.js, engine.js, cordis.patch.yml, workflows, templates, locale, docs, icon.svg, README.md`；`version 0.1.0`；无 `engines.dsh`；有 GitHub URL | 0.2.0；DSH 0.4.x；新增 `formal/`、`harness/`、`presets/`、可能 `skills/`、`scripts/`；文档/审查是否随包发布 | `files` 更新（至少 `presets`/`skills`/`scripts` 若运行时需要；`formal`/`harness` 是否只进源码仓库而不进 npm）；`engines.dsh` 写法；是否把 `docs/reviews` 随包发布；npm 上 0.1.0 是否存在及弃用说明 |
| 旧证据/导出 | `50_final/VERIFICATION.json`（schema `materials-workflow/verification@1`） | 新证明包 schema；旧证据可读/导出 | 旧 `VERIFICATION.json` 保留只读；新证明包不得覆盖旧证据；哈希校验规则 |

### 3.3 v0.1.0 实现缺陷与差距（G）

**G-01 目录/产物/证据布局**：见 R-05、3.2。`normalizeRequirement` 强制 `deliverable.file` 以 `50_final/` 开头（`engine.js:106-111`）；`finalize` 把 `VERIFY.md` 与目标文件放同一 `50_final/`（`materials.json:96-100`）；`writeVerification` 把 `VERIFICATION.json` 写进 `50_final/`（`engine.js:643-648`）。与"最终目录只放交付物、证明独立"直接冲突。

**G-02 状态/证据 schema 与历史**：
- `schemaVersion: 1` 仅写不校验；`loadRun` 直接 `JSON.parse`（`engine.js:316-334`），没有版本分派/迁移路径。
- 每阶段只保留 `lastChecks`（`engine.js:698-707`），失败尝试的完整结果被覆盖；`events.jsonl` 只记部分摘要（失败时只记 `type/detail`，成功时记 artifacts），无法重建完整审计；不满足"失败要显形、验证结果结构化记录"。
- `VERIFICATION.json`（`engine.js:619-649`）只有阶段状态、lastChecks 摘要、approvals、manifest 哈希、交付物哈希；无 RTM/覆盖/claim-source/冲突/缺口/可复跑命令/工具证据/样本；人读 `VERIFY.md` 是模型自由文本，不是由机器证据生成。
- 成功路径先 appendEvent 再 saveState（`engine.js:708-724`），失败路径相反（`engine.js:703-706`）；审批路径先事件后状态（`engine.js:759-774`）——崩溃后事件/状态可背离。
- 完成态 `renderView` 不呈现缺口/未达成验收（`engine.js:875-878`）；`state.deliverable` 只在 finalize 产物匹配时设置（`engine.js:715-716`）。
- 若自定义流程把审批放在最后阶段：`approveStage` 在完成时不设置 `state.deliverable`（`engine.js:765-768`），随后 `renderView` 读 `view.deliverable.file` 抛 TypeError（`engine.js:876`）。数据驱动流程必须校验"末阶段产物含 deliverable"等结构约束。
- `startRun` 在检查首阶段 kind 之前就创建 run 目录并写快照（`engine.js:266-294`），失败留下无 state 的半个 run，`chooseRunId` 后续视为占用；`listRuns` 忽略无 state 目录（`engine.js:370-372`）。

**G-03 工具 API 与角色**：4 个工具全部 `host:'independent'`、全局注册、无角色/调用者限制（`index.js:94-223`）。`materials_start` 只接受需求文件路径（无内联需求/预览/确认）；`materials_approve` 用 `ask_user_question` 的 `userQuestions.ask`（`index.js:192-217`），依赖宿主有该服务；`materials_submit` 接受任意会话调用。v0.2 需要 preview/confirm/plan/tasks/ledger/verify 等工具或子命令、角色权限、结构化输出与错误码、兼容层。当前 `materials_status` 不传 run 时用 `updatedAt` 字符串排序取最新 active（`engine.js:350-390`、`index.js:48-51`），同时间戳/多 active run 选择不确定。

**G-04 文件守卫**：
- 只拦 `write`/`edit`（`index.js:75`），`apply_patch` 绕过；`dsh-tool-fs` 默认注册 `apply_patch`（安装版 README）；`apply_patch` 的 `input` 不被当前路径提取逻辑识别（`index.js:76-79`）。
- manifest（`runs/<id>/00_intake/manifest.jsonl`）不由 `.workflow` 或 `sources/` 规则保护——`write`/`edit` 可直接改，随后 `manifest-integrity` 以被改过的 manifest 为准（`engine.js:556-586`），来源篡改可被"改清单"洗白（若同时能用 shell/apply_patch 改 sources）。
- `hasWorkflowRuns` 只看 `runs/<id>/.workflow/state.json`（`index.js:54-64`）；`_dsh/` 布局后失效；run 尚未写 state 时也不保护。
- 守卫是 Host 级、跨会话：同一工作区其他无关会话的 `write`/`edit` 也被拒绝（可能符合冻结意图，但需在规格/文档中说明是工作区级冻结而非仅素材会话）。
- 建议：保留"提交时复核"为权威，并明确"守卫仅降低误操作/被提示词误导，不是安全边界"；覆盖所有写工具与引擎文件；测试 `apply_patch`、`delete`（若非 write/edit 路径）、shell 绕过的已知限制。

**G-05 preset 配置**：
- `tool-subagent` 的 `modelSelection: true`、`modelDiscovery: true`（`cordis.patch.yml:66-72`）暴露子代理可选 `provider/model/reasoning_effort` 并注册 `list_subagent_models`，与 §5.3"所有角色与子代理统一使用主会话模型，不做按角色模型路由"冲突；应默认 `false`（或说明仅用于显式禁用/记录）。
- 预设名 `Materials Workflow` 英文，与"预设名以中文为主"不符；v0.2 需多个预设（含开卷），现有 preset 只有通用 materials。
- preset 没有 `commands` 注入/服务依赖；在无命令面的宿主（headless/ACP）加载时需优雅降级，不能因缺 `commands` 服务导致整个插件不激活（需把命令注册做成可选注入/独立插件行并测试）。
- 子代理并发上限由 Host 配置决定（安装版 README 写 8，本会话系统提示写 128，需实测；无论哪个值，都要为验证者/互审预留并写进规格）；`tool-subagent-control` 的 `interrupt: false`、`maxDepth` 默认 1 等配置对任务板/验证角色是否足够需验证；preset 内 `tool-document` 需要 Office skill 激活才有文档工具（安装版 README），不能假定渲染必然可用。

**G-06 流程定义/预设 schema**：
- v0.1.0 只有一个硬编码结构：`kind: builtin-intake|work|approval`，`operators` 是描述对象而非"算子选择"，`checks` 固定枚举，单一 `approval` 阶段，`approval` 位置固定在 finalize 之前；无 preset、无 YAML、无命令名、无目录声明、无引用策略、无 rubric、无预算、无单元类型、无任务板/账本规则、无工作区校验器。
- 完全没有定义 schema 校验：`startRun` 只检查 `stages` 非空且首阶段 `kind=builtin-intake`（`engine.js:258-294`）；重复 stage id、未知 kind、缺少 finalize/deliverable、无 checks、末阶段无交付物、check 配置错误均可能在运行时才以奇怪方式失败或死锁。`evaluateChecks` 对未知 check 类型 fail（好），但 `min-chars` 的 `min` 缺失/非整数时 `ok = true`（`engine.js:404-409` 的 `Number.isInteger(min) ? ... : true`）——**配置错误会空泛通过**；`required-sections` 是大小写不敏感子串匹配（`engine.js:422-435`），正文提到标题词就算满足，不验证标题层级/顺序；`checkRequiredSections` 在 `sections` 未定义时 `sections.length` 可能抛错（被 `evaluateChecks` 捕获为 check threw，仍失败，但信息差）。
- `checkForbidden` 用 UTF-8 读二进制最终文件（`engine.js:524-541`），且默认模式只有 3 个字符串（`engine.js:16`），不含 `materials_status`/`materials_approve`；不检测 `[S001 · …]`、claim id、标签、状态词、`示例` 等内部标记。
- `checkClaims` 不读 mode（R-08）；anchor 只查非空（`engine.js:478-486`）；`checkCitations` 只认 `[S\d{3,}`（`engine.js:443`），不校验页码/引文；`required-sections` 与 `forbidden-patterns` 不足以支撑"结构严整/内容准确/干净"的验收，必须有预设级 rubric + 独立验证 + 证明包，而不是加几个子串闸门。

**G-07 闸门与引擎正确性**：
- `normalizeRequirement` 静默默认关键字段（`mode`, `operations`, `sourcesDir`, `deliverable.format/structure/minChars/minBytes`；`engine.js:88-119`），与 §3.3 "关键字段…抽取器不得静默默认"冲突；旧需求迁移需处理。
- `xlsx` 仍在 `FORMAT_EXT`（`engine.js:15`），`html` 不在；`deliverable.file` 必须在 `50_final/`；`file` 未在 Windows 上校验反斜杠 `..`（`file.split('/')`，`engine.js:107`），虽然 `safeResolve` 最终会拒绝越界，但显式校验应统一规范化后再判。
- `materials_submit` 无幂等/锁/版本校验：并发两个提交可同时通过并各自 `saveState`，后写覆盖先写，二者都可能返回 `ok:true`（丢更新/attempts 丢失），违反 §8.4；没有"状态已变化"错误契约。
- `approveStage` 接收任意 `ask` 回调（单测可注入 fake，这是可测试性优点，但生产证据不能把它当"真人"证明）；`index.js` 用正则 `/approve|批准|同意|通过/` 与 `/reject|revise|驳回|修改|不同意|不通过/` 解析自由文本 + 选项（`index.js:208-216`）：同时出现两类词（如"同意，但需要修改"）会判 reject；自定义回答里含"批准"可能误判；`approvalRecords` 只存 `{stageId, decision, note, at}`（`engine.js:758`），不存提问 id、选项/原文、回答者、所属会话、产物哈希——不满足审批证据与"仅经真人记录生效"的可审计性。
- `materials_status` 不带 run 无 active 时返回 `renderRunList` 空文本（`index.js:143-145`），尚可；`listRuns` 对损坏目录静默忽略（`engine.js:370-372`），旧数据/损坏数据可能"消失"而不是报错——需要显式"不可读运行"列表/迁移提示。
- `renderView` 完成态只有 "Present the deliverable"（`engine.js:875-878`），无缺口/未达成/证明包提示；`VERIFY.md` 是模型自由文本，无法保证它真的列出缺口。

**G-08 测试与 CI 缺口**：
- 6 个测试仅覆盖：需求校验、空源、单条 happy path（含闸门失败/驳回/审批/完成证据）、源篡改、claims 校验、定义快照；全部单进程、单 run、固定内置定义、无并发/锁/幂等/崩溃/迁移/YAML/命令/NL/账本/任务板/验证角色/渲染/二进制干净检查/Windows 路径差异测试。
- 无 `apply_patch` 守卫测试；无 `manifest` 篡改测试（只测 sources 变更）；无 `approval` 最后阶段崩溃测试；无 `sourcesDir` 与工作目录重叠测试。
- CI `manifest` 步骤只 `node --check` 三文件 + JSON.parse 六个 JSON（`.github/workflows/ci.yml:46-50`），不校验 `cordis.patch.yml`、workflow schema、模板引用、文档链接、YAML（尚无）、不跑 TLC/Harness（按规划后续）。`npm pack --dry-run` 未进 CI；`files` 漂移不会被发现。
- 本机只验证了 Node 测试通过；Windows CI 是否真实运行未验证。TDD 先红后绿在 squash 历史中不可核验，需 PR 证据。

**G-09 打包/发布/兼容**：
- `package.json:27-37` 的 `files` 未含 `formal/`、`harness/`、`presets/`、`scripts/`、`skills/`；是否随 npm 发布需决定（`formal`/`harness` 可只放仓库，但发布验证脚本若运行时需要就必须进包；若只仓库，发布证据引用 commit + 外部工具）。`docs` 全量入包，会把 `docs/reviews`、未来 `docs/specs` 一起发布（可接受则写明；不希望则改 `files`）。
- 无 `engines.dsh`（需求要求声明支持 DSH 0.4.x）；version 需升 0.2.0；`CHANGELOG`、README、DETAIL（中英）、SECURITY、locale 在发布时同步；`package.json` repository/homepage/bugs 与实际远端一致。
- `templates/requirements/course-handbook.json` 使用 `docx` + `50_final/`，v0.2 需更新模板/示例；README/DETAIL 的用法、目录图、工具表、限制说明全部要随 v0.2 重写。
- 旧 v0.1.0 已发布到 npm 的话需保留/弃用说明；无 tag 与 GitHub Release；发布前打 tag `v0.2.0`。

---

## 4. 验证体系风险（V）

### V-01 TLA+ 是否可实际运行、是否非空泛（S1）

**现状**：`formal/` 不存在；本机 PATH 上 Java 只有 1.8.0_511；`D:\AI_Lab` 深度 4 内未找到 `tla2tools*.jar`；CI 不跑 TLC（规划如此）。因此"本地 TLC 可复现、发布前必过"目前**没有可执行路径**。

**必须落地的可执行方案**：

1. `formal/` 包含：`*.tla` 规约、`.cfg` 模型配置、`README`（模型边界、假设、不变量↔REQ↔实现↔测试映射、如何运行）、`run-tlc` 脚本（Windows/Linux 皆可）、固定版本的 `tla2tools.jar` 获取方式与 SHA-256、JDK 版本要求（现行 TLA+ 工具链版本通常要求 Java 11+；若坚持 Java 8，要固定兼容的旧版 TLC 并验证；不得只写"用 TLC 跑"）。
2. 模型必须覆盖**实现协议**，不是抽象口号：并发提交者读取/校验/提交、锁或版本/CAS、失败的返回、状态与事件/证据写入顺序、崩溃点、恢复/重放、审批动作、发布。建议至少两个模块：`StageState`（单线程阶段/确认/审批/完成）与 `ConcurrentCommit`（两个提交者与锁/版本、崩溃）。对 R-10 表中每条不变量给 TLC 配置。
3. **非空泛**：
   - 做负对照：去掉锁/去掉版本校验/跳过 gate/让失败提交也推进，模型必须出现反例并保留运行记录。只有"正模型通过 + 负模型失败"才能说明性质有约束力。
   - 不要把"唯一活动阶段"建立在单一顺序变量上就宣称证明了并发；并发性质必须让两个提交者各自持有旧版本并试图提交。
   - "审批仅经真人"是环境假设；把"HumanApproval 动作只由宿主问答通道产生"写成假设并在证明/威胁模型中声明，TLA+ 只证明"无审批记录/非审批动作不能推进审批阶段"。
   - "来源清单冻结"分成清单不可变 + 环境可改源文件但提交被检测拒绝；不要把"来源永不改变"当成引擎能阻止的事实。
   - "崩溃后保持最后原子提交"须把写协议拆成多步（临时写、flush、rename、状态提交、事件/证据），崩溃可插入任意步；若把提交建模成单原子动作则性质是假设。明确崩溃模型是进程崩溃还是断电（若承诺断电，需要 fsync/目录同步/恢复测试，当前实现没有）。
4. 可复现证据：TLC 运行输出（工具版本、`java -version`、命令、退出码、状态数/深度、性质结果）保存到 `docs/reviews/` 或发布证据目录（或 CI artifact），PR/发布记录引用；发布前由独立审查员复核。
5. 1000+ 单元不应扩大模型状态空间：单元/任务/账本可抽象为"有界集合上的谓词"，或先证明控制面与单元数量无关；在 README 写明抽象函数与边界。规模性质由性能/压力测试而非 TLC 证明。

### V-02 验证证据如何避免自证/空泛通过（S1）

- 证据分层，任何人读报告必须显示每一类：
  1. `engine-verified`：引擎在提交/完成时重算的事实（文件存在/哈希、manifest 完整性、阶段闸门、覆盖终态、干净扫描、schema 校验、必需验证任务存在）。
  2. `model-attested`：模型/子代理声明（claims、冲突裁定、rubric 评分、对语义支持的判断、验证者结论）；必须带 `sessionId`/`taskId`/`model`/`at`，且不能被渲染成"引擎已验证"。
  3. `human-attested`：真人审批/确认/裁定；记录宿主问答通道的问题 id、回答原文、会话/用户标识（在隐私允许范围）、时间、绑定的产物哈希。
  4. `workflow-declared`：工作区脚本/校验器的输出与覆盖声明；标明脚本路径、哈希、退出码、输出；引擎只验证输出结构，不证明脚本充分性。
- 反自证规则：生产者不能写/覆盖验证报告、不能 finish 验证任务、不能改 manifest/账本/证据（守卫 + 提交时重算）；验证报告必须引用被验证产物的哈希与范围；"零问题"必须伴随 `checked` 数量、范围、样本、检查方法；未检查项必须列出；无法检查时结论是 `uncertain/not-checked` 而不是 `pass`。
- 抽样人工复核：样本量、抽样方法（随机/分层：高风险 claim/未覆盖/失败单元/新预设）、复核记录、分歧处理写入规格；rubric 的模型评分要记录 judge 身份/提示词版本/评分分布，不能只留一个总分。
- 反例 fixture：假锚点、空锚点、只写"pass"的 review、内容不足/二进制内藏标记、漏一页/漏一图、伪造覆盖账本、`apply_patch` 改 state、`sourcesDir` 重叠、并发丢更新——都必须有测试证明会被拒/被标缺口。
- "可复跑"：保存命令、工作目录、输入/输出哈希、退出码、样本；只给一行"已验证"不算证据；脚本/夹具必须随仓库版本化；对模型语义判断不宣称"可复跑"，只宣称"可复核（记录推理/引用）"。

### V-03 脚本校验器的信任边界（S1）

- 内置引擎检查（manifest、clean、approval floor、evidence、schema）是"引擎可信"；工作区校验器是"用户本地代码"，执行它们是有意能力，不能标成引擎已验证。规格必须列出哪些检查不可被自定义关闭。
- 仅退出码 + "输出摘要"不足以防空泛通过（R-13）：要求校验器输出结构化 JSON（`scope`、`checked`/`skipped` 数量、`findings`、`sample`、`verdict`），引擎校验结构；空/缺字段/非 JSON/超时/异常退出 → 阻断；`skipped>0` 必须列出原因并进入缺口；`verdict=pass` 但 `checked=0` → 拒绝。覆盖声明（globs/单元集合/基准清单）与输出实际计数一致性可检查的部分要检查。
- 执行细节：超时、stdout/stderr 上限、环境（PATH/编码/工作目录）、解释器与参数（不得隐式 shell；Windows 引号/路径）、编码（UTF-8）、项目根、不可信素材不能进入脚本参数（防注入）、脚本路径必须位于 workspace 且经声明；结果哈希入证据。
- 测试：返回 0 的假校验器（空输出、`{"verdict":"pass","checked":0}`、结果含未检查但声称全过）必须不能通过；超时/非零/乱码/大输出被正确处理；工作区校验器覆盖/关闭内置闸门的尝试必须被拒绝；校验器与引擎在同一次提交中仲裁规则（内置失败优先）。

### V-04 Harness 评测的执行与防刷分（S1）

- 评测代码/语料/基线目录与版本：`harness/`（或规格指定位置）；数据集 manifest（文件名/sha256/数量/语言/来源）；标注 schema（每条的 key fields、gold value、是否应追问及原因、是否非法启动）；标注者与仲裁；held-out；禁止把同一批样本既用于调规则又当发布金标（或明确记录风险）。
- 运行脚本：固定模型路由/参数/提示词版本/工具版本（记录到报告），逐条记录抽取输出、引擎规则判定、是否追问、最终启动；按 §12.2 公式汇总；输出 JSON + 人读报告 + 退出码；能对任意提交重跑；基线文件版本化；相对门槛 = 相对冻结基线（若无则首版只设绝对并冻结）。
- 防刷分：always-ask 策略、always-start 策略、总是默认某字段、只对训练集过拟合都要有对照结果；至少一个"过度追问/误问"上限或自动启动率下限；"非法启动=0"既在规则单测中作为确定性断言，也在评测运行中对每次 start 埋点审计。
- 质量 rubric：每预设的 rubric 项与 1–5 锚点（举例：结构对应/覆盖完整/事实准确/来源忠实/语言规范/可查性）；评分者（独立模型 + 人工抽样）；每项门槛与总分门槛；样本量、置信/分歧处理；基线；评分可复现（提示词/模型版本/随机性）；人工样本记录。没有阈值就不构成"发布门槛"。
- 报告须是发布证据的一部分（版本化、可本地跑）；阈值/基线变化必须走 Requirement change/变更记录，不能实现里悄悄改。

### V-05 并发/锁/崩溃/恢复测试矩阵（S1）

必须用**真实多进程**（子进程/worker）而非仅同进程 Promise 测试；Windows 与 Linux 都跑；使用故障注入（测试专用 hook/子进程被杀）覆盖以下场景：

| 类别 | 必测场景 | 期望 |
|---|---|---|
| 启动 | 两进程同时 `start` 同 req/同显式 runId；崩溃在 intake 哈希中/快照后/state 写入前；重复启动命令 | 恰一个 run 生效；另一个得明确冲突错误；无半 run 被当作有效 run；重复请求幂等或明确失败，不产生意外 `-2` |
| 同阶段并发提交 | 两进程同时 submit 同一 stage（都通过闸门/一成一败/产物不同）；一个带 `stage` 参数、一个不带；两进程分别提交相邻阶段 | 恰一个提交成功；其余返回稳定 `STALE_STATE`/"状态已变化"且不写状态/事件；不双推、不丢 attempt、不把失败者错误当成功 |
| 幂等 | 成功提交后重复同一请求（模拟响应丢失）；失败重试；审批重复提交；重复 claim/complete | 不重复推进/不重复入账；返回上次结果或明确"已完成"；attempts 不虚增 |
| 审批并发 | approve 与 submit 并发；approve 与 approve 并发；approval 期间状态变更（产物哈希变）；审批后崩溃在 state 写入前 | 审批只对绑定哈希的产物生效；旧审批不可用于新产物；并发审批恰一个记录/无重复推进；崩溃后要么已审批（记录在案）要么未审批（可重试），不出现"已推进无记录" |
| 任务板并发 | 4–8 子代理同时 claim 同一任务/不同任务；非 owner complete；lease 过期后他人 claim；崩溃时 in_progress；验证任务被生产者 claim | 恰一 claim 成功；非 owner 被拒；过期按规则回收且不丢已写产物；验证任务角色隔离；不出现双完成 |
| 崩溃点 | 每个写步骤之间注入进程退出：临时文件写一半、rename 前/后、fsync 前/后、state rename 后、event append 前/后、evidence 写前/后、发布到 deliverables 前/后、迁移脚本各步 | 重启后 `materials_status` 可读且等于最后已提交状态（或在明确恢复协议下前进）；状态/事件/证据无矛盾；临时/未提交产物需重新校验；不出现 `deliverable` 有而证据无（或反之）；锁可恢复 |
| 存储边界 | 盘满/只读/权限拒绝/文件被占用（Windows）/rename 跨卷/长路径/Unicode | 失败有明确错误，不留坏状态；回滚/重试安全 |
| 迁移 | 并发旧 run 读取与迁移；迁移中断后重跑；迁移时旧版仍在写（0.1.0 进程） | 幂等；旧数据不丢；不并发写同一目标；版本分派正确 |
| 读侧 | 多进程同时 `status`；一个进程读取时另一进程提交；损坏/未知 schemaVersion 的 run | 读取不阻塞长任务；读到一致快照（前后版本之一，不撕裂）；损坏/未知版本显式报错，不静默忽略 |

实现建议：锁只覆盖短暂的元数据事务（读-校验-提交），不要把大文件哈希/渲染/子代理工作放在锁内；如需长任务状态，用任务板 lease + 阶段级锁；锁顺序固定（run → 任务板/账本）避免死锁；提交前重新校验产物哈希（防止锁外被改）。TLA+ 模型与上述子集一一对应，测试命名带 `TEST-CONC-*`/`TEST-CRASH-*` 便于追溯。

### V-06 证明包与哈希/证据完整性（S1)

- 证明包自身要可校验：文件索引（相对路径、sha256、bytes、生成者/角色、schema 版本）、入口 `evidence.json`；证据文件全部在 `evidence/<req-id>/`，不混入 `deliverables/`；人读报告由机器 JSON 渲染（脚本生成，模板固定），不能反过来由模型写报告再"补充"机器 JSON。
- 引擎在完成时与**发布到 `deliverables/` 时**重算交付物哈希，与 state/证据比对；发布后若不一致（被改/崩溃），状态不得标 completed 或必须显式标记；交付物应尽量只读/哈希可复核（不承诺防恶意，但防 silent drift）。
- 证据索引中区分"引擎生成"（引擎可直接重算）与"模型/人工/工作区脚本生成"（attestation）；模型生成的文件在打包时记录哈希，防止事后替换而不留痕；关键证据（claims、验证报告、冲突台账）需带生成会话/任务 id。
- 隐私/体积：证据会包含来源摘录、样本、路径；避免写入密钥/无关个人信息；500MB 素材的样本策略与证据大小上限；零遥测；证据默认留在工作区（不自动上传）。
- 证明包测试：缺一文件/哈希不符/索引与文件不一致/人读报告与机器数据不一致/证据在最终目录/旧证据被覆盖——都应被检查或由发布脚本拒绝。

---

## 5. 三套流程、开卷预设与工具链（W）

### W-01 general-refine（S1）

- 内置预设：严格摘要卡、调研/尽调报告、拓展简报、通用自定义模板（§5.2）。需要一张预设矩阵：id/名称/适用 mode/operations/默认 format/structure/audience/language/minChars/引用策略（调研报告 normal citations，其余 none）/rubric/预期长度/校验器/确认门数量。没有矩阵就无法验收"四类预设都可用"。
- "通用自定义模板"的语义：用户自带模板（docx/pptx/md？）时如何声明结构、如何验证占位符/章节、模板覆盖规则（§6.4 工作区 `templates/` 同名覆盖）与安全（模板可含宏/外部链接？按可信输入处理，但干净/HTML 自包含仍需定义）。
- 严格摘要卡：极短产物下 `minChars`/结构与"全面"的张力；摘要卡是否允许引用；rubric 评分标准。
- 验收夹具：小规模 md/txt 来源 → 每个预设的期望结构/引用/证据；对调研报告检查正常引用保留且 claim-source 对应；对摘要卡检查强制长度与"不新增事实"（faithful 模式 + 独立验证）。
- 通用流程是"共享原语的最小样板"：它必须覆盖所有算子与所有 provenance 标签的合法组合；如果它用不到覆盖账本/任务板，至少要有可选启用路径与测试，否则其他流程会各自发明。

### W-02 faithful-reconstruct（S1）

- 需求链：PPT/讲义理解结构 → 标题/文本/结构对应 → 原图截取并放到对应位置 → 可选高质量转绘 → LaTeX PDF。验收必须包括：
  - 结构对应：以 slide 为单元（含隐藏页？备注/讲稿？图表/SmartArt/表格/公式/矢量图？）建立覆盖账本；每页标题/正文/图片有映射；最终 PDF 的章节与 slide 对应；漏一页/漏一图必须失败或列缺口。
  - 原图：提取方式（pptx 内嵌媒体关系、PDF 页面截取？）；图片去重/顺序/位置；可读性（分辨率/压缩）；版权/署名（按可信素材，成稿默认无引用痕迹但要证据记录）；"对应位置"如何验证（占位/图片哈希与 slide 关系、渲染后页面检查）；图文混排的锚定。
  - 转绘：只有启用才做；能力来源（当前 DSH 0.4.0-rc.1 preset 无图像生成工具；需外部 MCP/CLI/技能时，要声明为可选依赖与预算）；保留原图对照、标注；映射位置校验；不可用时保持原图并记为未启用（不得假装已转绘）。
  - LaTeX：文本转义（`& % $ # _ { } ~ ^ \`、中文标点、URL、代码块）；字体/ctex 选项；编译两遍以稳定目录/交叉引用；编译日志入证据（缺字警告、overfull box 是否影响验收）；可复现（TeX 版本、字体、模板、asset 哈希、`SOURCE_DATE_EPOCH` 若需要）；失败处理（标失败/缺口，不回退到假 PDF）；PDF 页数/文本层/图片可检查；页锚点与 claim 的对应（教材默认无引用痕迹，但证据需要 final 位置）。
  - 开箱输入：PPT/PDF 文本层/扫描 OCR/图片，提取质量状态只进内部；低质 OCR 页不得当已处理；中文 OCR 语言包（本机缺 `chi_sim`，见 1.3）。
- 验收夹具：至少一个真实含图/表/中文的 PPTX 小样本（脱敏/可分发）端到端到 PDF；断言每页/每图覆盖、PDF 可打开、页数、关键文本存在、无内部标记、证据完整；LaTeX 编译失败/缺字体/缺图测试；可选转绘开启但工具缺失时的行为测试。

### W-03 review-guide 与开卷预设（S1）

- 需求 §5.2：复习手册/讲解、开卷资料；"用户提供的开卷资料提示词内置为可参数化预设"——需求基线里没有该提示词原文，仓库里也没有；规格必须把用户原始提示词（或用户确认的参数化版本）作为输入记录，否则"内置为用户要求的开卷资料"无法验收。需向用户取得/确认原文并明确参数化映射：题型（选择/填空/判断/简答）、目录、工作与产物目录、目标深度/易查性。
- 参数化：`--set` key 列表/类型/默认值/枚举（题型集合、目录结构、depth/granularity 的取值定义与预设默认）；`depth`（理解/讲解深度）与 `granularity`（细度/展开）是自由文本还是枚举？引擎如何据此校验/评分？如果不参与任何闸门，它们只是提示词变量，需要在规格里说明并做 rubric 检查。
- "便于考场查阅"不可测：需要可操作 rubric（如目录/索引完整、关键概念可定位、题答分离/速查页、字号/排版可读性、单页信息密度、检索关键词）；开卷资料默认无引用痕迹，但易错点/拓展的外部来源要进证据；在最终干净与"体系完整"间取舍。
- 结构与题型：目录、例题（含解析/答案）、易错点、自测（答案单独成节/折叠？PDF 排版）、覆盖所有题型；自测题的答案与解析不得错；生成题目的"示例"标注（R-08）；MathJax/公式在 HTML/PDF 的渲染；中文排版。
- 规模：开卷资料可能 1000+ 单元/多章节；断点续跑必须在此流程上验证（而不是只在 general-refine）；重点考点/覆盖率如何映射到账本单元与验收标准；人工审核样本。
- 输出格式：需求只说复习资料/开卷资料，没有指定默认格式（PDF/HTML/docx?）；"便于考场查阅"可能更适合 PDF/HTML；需预设声明默认与可选；HTML 单文件离线可用（W-04）。
- 验收夹具：一套课程讲义/题库 → 复习手册 + 开卷资料；检查题型覆盖、目录、例题/自测、无内部标记、evidence 中 claim/source 对应；开卷参数改一次（如只保留简答/增加目录层级）验证参数化确实生效；分层讲解/depth/granularity 的 rubric 评分。

### W-04 工具链与渲染验收（S1）

- 能力矩阵（按流程 × 输出/输入）：
  - `faithful-reconstruct` PDF：xelatex（必须）+ ctex/xeCJK/字体 + 图片/表格/公式；缺任一 → 启动前阻断并说明，不得跑到 finalize 才失败。
  - 扫描 PDF/图片 OCR：Tesseract + 语言包（中文必须 `chi_sim`/`chi_tra` 或用户声明语言）；本机目前缺中文包 → 预检应报缺失，安装说明/阻断或"带缺口继续"必须明确；低质 OCR 标"质量不足/提取存疑"进缺口，不当作已处理。
  - PDF 文本层提取：用 DSH 技能/工具；需验证提取器输出锚点（页/段）与中文/表格/双栏质量；提取器版本入证据。
  - DOCX/PPTX/PDF 输出：DSH Office 工具/技能（`dsh-tool-document` 需 Office skill 激活、依赖 Office kit；返回临时文件由 shell 复制）；验证转换后文本/图片/分页；转换失败/缺 kit 的报错行为；证据记录转换器版本/命令/输入输出哈希。若 Office 不可用，是否有备用渲染（md→docx 用库？）需决定；不能静默产出坏文件。
  - HTML：内置确定性生成；单文件自包含定义（内联 CSS/JS/图片/字体，或禁止外链；离线打开无网络请求；无缺失资源；CSP/脚本策略按可信输入）；用浏览器/解析器/正则验证无外部 URL/相对资源缺失；大小上限；中文编码/字体回退；打印/考场查看。
  - md/txt：确定性生成，直接写文件；模板覆盖（工作区 `templates/` 同名覆盖）的查找顺序/哈希/校验；不得用模板执行任意代码（模板是数据还是支持占位符？渲染引擎要定义，不让模板注入指令）。
- 预检要作为启动前阶段并写入证据：工具路径、版本、语言包列表、最小冒烟（中文 xelatex 编译、OCR 语言检查、Office 转换、HTML 自包含检查）；缺失时按流程声明阻断或降级；`faithful-reconstruct` 缺 xelatex 应阻断，OCR 缺语言包可按缺口继续（若验收允许）但必须在确认需求单/计划时告知用户。预检结果影响"执行计划确认"。
- 性能：20–200 文件/<500MB/≤2h；1000+ 单元；测试样本与机器规格记录；缓存策略（提取缓存/哈希缓存/LaTeX 中间文件）不能破坏可复现；不随 bundle 分发 TeX/Tesseract；跨平台（Windows 路径/引号/编码；Linux 字体与包差异）。
- 本机环境事实（1.3）应写入发布前验证记录；目标用户机器可能类似（Windows 中文用户），README 要给安装前置与失败提示（中文）。

### W-05 干净最终产物与可追溯的落地（S1）

- 预设级策略矩阵（引用模式/内部标记语法/允许内容/检查器/渲染器）。内部标记建议统一为不可与正常正文混淆的语法（例如 `[[claim:C001]]`、`[[src:S001#p3]]`、`[[status:failed]]`），渲染器负责：调研报告 → 转成正常引用（编号/脚注）+ 参考文献；教材/复习/开卷 → 删除标记（必要时保留语义完整句）；检查器扫描**渲染后产物**中是否残留任何内部标记。
- "不写「存疑/失败」字样"不能靠禁普通词；应检查内部状态标注语法/上下文（如 `状态：提取失败`、`[未核实]`、`单源`），并在规格中列出禁止集合与合法例外（正文讨论"失败"不算）。同时缺口不能"因为干净而消失"：必须在证明包/完成输出中列明。
- 可追溯映射：draft claim 位置（行/偏移/摘录）→ final 位置（文件 + 标题/段落/文本指纹/偏移）；渲染器剥离标记后要更新映射或提供确定性重定位；验证任务据此检查关键结论在 final 中存在且未被改写歪曲；证据中保存 final 位置与哈希。调研报告的正常引用也要映射到 source/claim。
- 完成顺序：渲染到暂存 → 后渲染检查（文本提取/二进制）→ 独立验证 → 人工审批（看到最终候选、哈希、缺口）→ 原子发布到 `deliverables/<req-id>/` → 最终目录清理检查（只含预期交付物）+ 哈希复核 → 证据封存 → completed；任何一步失败不发布、不标完成。
- 成稿中的正常引用/参考文献（仅调研/尽调按预设）与"无内部标记"的检查要有合法样例与反例；教材/复习/开卷误带引用算干净失败；研究报告缺引用/伪引用算追溯失败。
- 二进制检查实现：docx/pptx 解包 XML 文本（含页眉页脚/备注/批注？），xlsx 不输出，pdf 提取文本层（无文本层时按图像/OCR 或显式说明无法检查），HTML 解析可见文本+资源，md/txt 直读；检查器输出的范围/跳过项入证据。

### W-06 端到端验收场景与夹具（S1）

发布前至少需要以下可重复运行的 E2E（小样本、可分发、脱敏；不要只靠"真实大项目"人工跑）：

1. **general-refine**：md/txt 来源 → 四个内置预设各一次（或至少摘要卡/尽调/拓展/自定义模板），验证结构、引用策略、证据、干净、未达成处理。
2. **faithful-reconstruct**：中文含图/表 PPTX → PDF；验证页/图覆盖、标题文本对应、图片位置、LaTeX 日志、PDF 可读、干净、证据映射；另做缺图/缺字体/编译失败负例。
3. **review-guide / 开卷**：讲义/题库 → 复习手册 + 开卷资料（参数变化两次）；验证题型覆盖、例题/自测答案、目录、可查性 rubric、干净、证据。
4. **规模/恢复**：1000+ 单元（或缩比 + 基准）跨会话断点续跑；4–8 子代理并发认领/互审/验证；中途杀进程后恢复。
5. **迁移**：由 v0.1.0 生成的真实 run 夹具（含完成与未完成、docx/xlsx 需求、自定义 forbiddenPatterns）→ v0.2 读取/迁移/导出；旧证据与新证明包并存。
6. **入口**：`/general-refine`、`/ppt2book`、`/review-guide`、`/materials <preset>` 的无 `--yes`/`--yes`/NL/追问/非法输入；命令在 DSH 0.4.0-rc.1 真实会话中验证（不能只测 handler 单元）。
7. **Harness**：种子语料 + 真实话语；报告阈值判定；always-ask/always-start 对照。
8. **发布包**：`npm pack` 内容、在干净 DSH profile 安装/启用、新会话可见工具/命令/预设、审批交互、零遥测/无新端口检查。

---

## 6. 分阶段实施与审查门建议

### 6.1 阶段划分与出口条件

| 阶段 | 交付 | 出口条件（审查门） |
|---|---|---|
| P0 规格与决策 | `docs/specs/v0.2.md`（可拆 `engine-state.md`/`nl-intake.md`/`evidence.md`/`formal.md`）+ 本文明细对应的 ADR（状态机与确认/审批顺序、命令与 NL 架构、目录/身份/迁移、并发锁/崩溃模型、信任与验证边界、YAML/依赖、覆盖/任务板/证明包 schema） | 规格审查清单全过；R-01..R-06 全部有明确决定；TRACEABILITY 从 TBD 变为 REQ-id + 测试/形式化/Harness 映射；独立审查通过并记录；用户确认 |
| P1 基础契约与存储 | 目录/run-req 身份、schema v2、迁移/只读旧 run、状态机（确认/审批/发布）、锁/CAS/原子写/幂等、guard 覆盖 | 确定性测试（含多进程/崩溃/迁移/apply_patch）红→绿；TLA+ 阶段+并发+崩溃模型通过 + 负对照；迁移夹具通过；R-01/R-05/R-06 关闭 |
| P2 引擎原语 | 覆盖账本、RTM/验收、claim-source/冲突、任务板/角色、证明包、干净检查、工作区校验器、YAML/预设加载 | 每个 schema 有正反 fixture；覆盖不漏页/图；自证 fixture 被拒；证明包样例可复跑；工作区覆盖内置/免审批被拒；R-03/R-04/R-09/R-13/R-14 关闭 |
| P3 入口与 Harness | 命令、flag 解析、NL 规则、预览/追问/启动、种子语料/指标/质量 rubric 基线 | 两条路径 E2E；非法启动=0（规则+埋点）；Harness 指标定义落地 + 阈值运行报告；防刷分对照；R-02/R-07 关闭 |
| P4 三流程与工具链 | general-refine、faithful-reconstruct、review-guide/开卷；预设；提取/渲染；预检；干净产物 | 三流程 E2E 夹具通过；渲染后干净检查通过；缺 xelatex/OCR 语言包/Office 的行为符合规格；开卷参数化验证；R-08/R-11/R-12/W-* 关闭 |
| P5 发布验证 | 完整发布清单、迁移、安装、包内容、文档、证据归档 | 发布前审查清单全过；TLC/Harness/确定性/E2E/迁移/安装全部有可复现证据；独立审查签字；tag/Release/npm 在门禁后执行 |

实施顺序建议：**P1 的并发/崩溃协议与 TLA+ 先于其实现细节**；P2 的 schema 先于流程；P3 的 Harness 指标先于 NL 规则（否则无验收）；P4 的预检先于 faithful-reconstruct；不要先写三套 YAML/流程再补账本与证据。

### 6.2 规格审查清单（`docs/specs/v0.2.md` 合并前）

**追溯与覆盖**

- [ ] 每个 `REQUIREMENTS-v0.2.md` 小节（§1–§15，含细项）都有 REQ-id；TRACEABILITY 无 `TBD`；明确不做项与 §14 一致；变更记录完整
- [ ] 每条 REQ 有可观测验收（输入、动作、成功/失败结果、证据位置）；拒绝"应支持/正确/友好/完整"这类不可测表述
- [ ] `docs/specs/README.md` 六项（范围/追溯、架构与接口契约、正常/失败/并发/恢复与不变量、验证策略、迁移/信任/非目标、开放问题）逐项齐备
- [ ] 所有新增/变更的公共接口（工具、命令、字段、状态文件、目录、环境变量、退出码）都有版本与兼容说明

**状态机、确认与入口**

- [ ] R-01：run 生命周期状态图 + 转移表；确认/审批记录 schema；`--yes` 与 NL 高置信规则；复杂/简单流程确认政策；渲染→审批→发布顺序；再确认触发条件；`approval` 位置与末阶段约束
- [ ] R-02：命令 EBNF（引号/转义/列表/未知/重复/`--` 终止/`--set`/`--yes`）；flag↔JSON↔来源优先级表；`--accept`/验收结构；`/materials <preset>` 特例；命令/流程/预设冲突与保留名；两条入口路径的时序、可见性、错误码；DSH 0.4.0-rc.1 命令面约束的适配说明
- [ ] R-02/R-03：NL 抽取契约（模型候选 + 证据 span）与规则校验算法；高置信/追问决策表；追问问句/选项/跳过/阻断 schema；每个字段来源记录；非关键字段默认规则
- [ ] R-13：工作区/用户/bundle 覆盖规则；内置 ID/命令保留与"免审批"下限；定义来源/哈希入证据；坏定义 fail-closed；工作区校验器输出/覆盖/超时/环境；内置不变量不可关闭

**数据、目录与兼容**

- [ ] R-05：runId/reqId/证据/交付物路径与重跑政策；目录互斥/包含矩阵；`sourcesDir` 重叠拒绝；`requirements/` 所有权；发布与清理检查；`_dsh/` 布局；`.dsh/materials/` 与 `_dsh/` 关系
- [ ] R-04：覆盖账本、RTM、验收项、claim-source、冲突台账、证明包完整 schema；关键结论定义；可复跑验证命令模板；缺口/未达成状态；人读报告由机器数据生成；样例证明包
- [ ] R-09：任务板状态/owner/lease/DAG/互审/验证任务/角色权限/崩溃恢复；子代理身份；并发上限与验证者预留；断点续跑入口；1000+ 单元性能指标
- [ ] R-14：YAML/JSON 子集与安全加载（禁 `!!js`/任意 tag/别名炸弹/重复键）；定义 schema 与校验时机；extensions/算子固定；模板覆盖；依赖 ADR（YAML、锁、渲染）与许可证
- [ ] 迁移矩阵：`runs/`、state v1、需求 schema、工具 API、workflow/预设、输出格式（xlsx/html/txt）、preset id、旧证据；旧 run 只读/迁移/继续的边界；迁移幂等/中断恢复；迁移测试夹具；旧 `requirements/` 文件处理

**验证、形式化与发布**

- [ ] R-06：锁/CAS 协议、锁作用域/顺序/超时/过期/死锁、幂等键、错误码、崩溃模型（进程 vs 断电）、fsync/目录同步、state/events/证据提交顺序、产物重校验、发布原子性；多进程测试矩阵（V-05）
- [ ] R-10/V-01：不变量表（R-10）↔ TLA+ 变量/动作 ↔ 实现 ↔ 测试；环境假设（真人审批、宿主问答、文件系统、时钟）；负对照；TLC/JDK 版本、脚本、证据；审批不由 TLA+ 证明"是人"的声明
- [ ] R-07/V-04：Harness 指标公式/分母/金标/样本量/置信/数据版本/命令/报告；防刷分；质量 rubric 项/量表/阈值/评分者/基线；相对基线首版定义；结果版本化、本地可跑
- [ ] R-03/V-02/V-03：证据分层（engine/model/human/workflow）；自证禁止规则；验证任务/报告写入者；"零问题"结构；抽样人工；校验器信任；反例 fixtures
- [ ] R-11/W-04：能力矩阵、预检项与阻断/降级、LaTeX/OCR/Office/HTML 验收、转绘能力与降级、性能/预算
- [ ] R-12/W-05：预设级引用/干净策略、标记语法与剥离、渲染后检查（含二进制/无文本层 PDF/HTML 自包含）、draft↔final 映射、完成输出含缺口/未达成
- [ ] 发布门槛映射：每个门槛 → 命令 → 退出码 → 证据路径 → owner；TLC/Harness 本地必跑与 CI 的关系；发布前独立审查安排
- [ ] Open questions 全部有 owner/期限/默认决定；无静默假设；R-15 文档漂移在同一 PR 修正

### 6.3 实现 PR 审查清单（每个行为 PR）

**范围与过程**

- [ ] 关联 Issue/REQ-id/ADR；一个 PR 一个目的；未混入无关重构；PR 模板完整（目的/追溯/变更/证据/风险回滚）
- [ ] TDD 证据：先红后绿的测试名与失败输出（或 PR 内红/绿提交）；新增行为有自动化测试；修复有复现测试
- [ ] 文档/CHANGELOG/TRACEABILITY 更新；需求/验收变化先走 Requirement change；无静默范围变更
- [ ] 无密钥/token/个人信息/本机绝对路径/生成物/node_modules；无新端口/遥测/独立服务/UI

**正确性与失败路径**

- [ ] 所有新检查 fail-closed：配置缺失/类型错/未知 check/空产物/超时/解析失败都拒绝，不出现 `min-chars` 那样 `undefined → pass`；`sections` 子串匹配等弱检查是否被结构检查/独立验证覆盖
- [ ] 路径安全：workspace-relative 规范化、`..`/绝对/反斜杠/大小写/符号链接/目录重叠/`sourcesDir` 与工作/最终/证据互斥；Windows/Linux 行为一致
- [ ] 状态机：`materials_submit` 不能推进 approval/publish；`materials_approve` 不能用于非审批；末阶段/自定义流程结构约束；确认记录与产物哈希绑定；完成态必有交付物+证据+缺口输出
- [ ] 守卫：覆盖 `write`/`edit`/`apply_patch`（及实际启用的写工具）；保护 `.workflow`、`_dsh` 引擎文件、manifest、任务板、账本、证据、有效需求、发布区；patch 路径解析测试；明确 shell 绕过并在 README/SECURITY 同步口径
- [ ] 并发/幂等/崩溃：新状态写入是否在锁内、版本检查/CAS、事务边界不含慢操作、重试幂等、错误码 `STALE_STATE`、事件/状态/证据顺序、恢复重放；对应 V-05 测试与 TLA+ 模型更新
- [ ] 证据：新产物有哈希与 provenance 分类；模型/人工声明不升级为引擎验证；证明包索引更新；"零问题"必须有范围/样本；未检查项显式
- [ ] 干净最终产物：策略按预设；渲染后检查；内部标记/状态不泄露；正常引用合法；缺口只入证据/完成输出；`deliverables/` 只放交付物；`VERIFY.md`/`VERIFICATION.json` 不进最终目录
- [ ] 渲染/工具链：预检与降级；模板覆盖与转义；HTML 自包含；二进制提取检查；失败不留坏文件/坏状态
- [ ] 迁移：schema/版本分派；旧 run 只读或迁移；迁移幂等/崩溃；旧需求/格式/preset/工具兼容；旧 fixture 测试
- [ ] 入口：命令/flag/NL 规则与追问 schema 测试；`--yes`/NL 权限；非法输入不启动；`--set`/转义/重复/未知；预览不产生副作用；命令在真实 DSH 0.4.0-rc.1 会话验证（不仅是 handler 单测）
- [ ] 新依赖：有 ADR、许可证/供应链说明、包大小；`files`/`engines.dsh` 更新；`npm pack --dry-run` 复核；TLC/Harness 工具不误入运行时

**验证证据**

- [ ] 测试命令、退出码、输入/输出路径、样本；证据可复现；Linux + Windows 均通过；`node --check`/YAML/JSON/schema 校验；新增测试数量与失败路径
- [ ] 涉及状态机/并发/幂等/崩溃：`formal/` 更新 + TLC 通过 + 负对照（如适用）；PR 附输出摘要与结果文件
- [ ] 涉及 NL/质量：Harness 指标报告、绝对阈值、相对基线、防刷分对照；报告含版本/模型/数据哈希
- [ ] 不把 CI 绿当发布就绪：TLC/Harness 本地证据仍必须齐

### 6.4 发布前审查清单（v0.2.0）

**门禁与证据**

- [ ] TLC：所有 `formal/` 配置通过；负对照失败（证明非空泛）；TLC/JDK 版本、命令、退出码、状态数、运行时长记录；审批"真人"假设声明在案
- [ ] 确定性测试：Linux + Windows 全绿；多进程并发/锁/幂等/崩溃/迁移/守卫绕过/损坏数据；覆盖率目标/未测清单
- [ ] Harness：关键字段准确率、追问召回、误问/过度追问、错误默认率、非法启动数、质量 rubric 分数；绝对阈值 + 相对基线（首版冻结基线）；报告版本化、可本地重跑、数据哈希、模型/提示词版本记录
- [ ] 三流程 E2E + 开卷参数化；迁移 v0.1.0 真实夹具；1000+ 单元/断点续跑/并发验证；安装后真实 DSH 0.4.0-rc.1 会话验证
- [ ] 证明包样例：机器 JSON + 由机器数据生成的人读报告 + 索引哈希 + 缺口/未达成 + 可复跑命令；证明目录独立、最终目录干净；渲染后二进制/HTML 检查通过
- [ ] 反例：假锚点/自写验证/漏页漏图/伪造覆盖/并发双推/apply_patch 改 state/旧证据覆盖/`deliverables` 混入中间物——均被拒或标缺口

**兼容与迁移**

- [ ] 旧 run 只读或迁移路径验证（完整/未完成/旧格式）；旧证据与新证据不覆盖；`requirements/` 所有权；旧需求缺字段/`xlsx` 行为；preset id/名称、工具 API、workflow JSON 兼容
- [ ] `CHANGELOG` 0.2.0、迁移说明、README/DETAIL（中英）、SECURITY 支持版本、locale、模板、示例
- [ ] `REQUIREMENTS`/`ROADMAP`/`TRACEABILITY` 状态更新（verified/released）；所有 REQ 有测试/证据；未实现项显式列入后续（不得默认遗忘）
- [ ] 发布身份：`package.json` 0.2.0、`engines.dsh`、MIT、repository/homepage/bugs 与实际一致；`npm pack --dry-run` 内容审议（docs/reviews 是否随包、formal/harness 是否只仓库、runtime 文件齐全）；无测试/密钥/本机路径/生成物

**安装、回滚与治理**

- [ ] 在干净 DSH 0.4.0-rc.1 profile 安装本地包，激活插件/预设/命令/工具；审批交互、拒绝/重试、无 `userQuestions` 环境的行为；Windows 与 Linux（若声明支持）
- [ ] 零遥测、无新监听端口、无后台服务；shell/权限需求与已知限制在文档中准确表述
- [ ] 回滚方案：保留 0.1.0 兼容读取；npm 撤回/标记流程；旧证据可恢复；发布证据归档位置与哈希
- [ ] 独立审查记录：spec 审查、关键 PR 审查、发布前审查各一份（`docs/reviews/`），列明未解决风险与接受理由
- [ ] 发布动作顺序：合并 PR → tag `v0.2.0` → GitHub Release → npm；门禁失败不得先发后补；发布后按追溯表做覆盖审计

### 6.5 必须尽早决策登记表（按截止点）

| ID | 决策 | 截止 | 关联 |
|---|---|---|---|
| D-01 | run 生命周期、确认/审批/发布顺序；`--yes` 与 NL 高置信语义；再确认触发 | 规格定稿前 | R-01 |
| D-02 | 命令两条路径架构、责任层、预览可见性；DSH 命令面适配与降级 | 规格定稿前 | R-02, G-05 |
| D-03 | 独立验证任务机制、会话身份、报告写入者、证据分层 | 规格定稿前 | R-03, V-02 |
| D-04 | 覆盖/RTM/验收/claim/冲突/证明包 schema 与"关键结论/可复跑命令"定义 | 规格定稿前 | R-04 |
| D-05 | runId/reqId/版本/重跑/历史保留；`requirements/` 所有权；目录互斥 | 规格定稿前 | R-05 |
| D-06 | 锁/CAS 与崩溃模型（进程 vs 断电）、幂等键、状态/事件/证据提交协议 | P1 实现前 | R-06 |
| D-07 | Harness 指标、样本量、rubric 阈值、基线策略、防刷分 | P3 规则/语料前 | R-07 |
| D-08 | 模式×算子×provenance 矩阵与"示例/单源"规则，闸门如何执行 | 规格定稿前 | R-08 |
| D-09 | 任务板/子代理角色/并发上限/断点续跑/预算停止条件 | P2 任务板前 | R-09 |
| D-10 | TLA+ 模型范围、不变量、负对照、TLC/JDK 版本与运行方式 | 规格定稿前 | R-10, V-01 |
| D-11 | 工具链能力矩阵、预检阻断/降级、转绘能力、HTML 自包含定义 | P4 前 | R-11, W-04 |
| D-12 | 干净策略矩阵、标记语法与剥离、渲染后检查、final 映射 | 规格定稿前 | R-12, W-05 |
| D-13 | 内置 ID/命令保留与免审批下限、工作区校验器 trust 与输出 schema、YAML 安全解析/依赖 | 规格定稿前 | R-13, R-14 |
| D-14 | v0.1.0 数据迁移/只读策略、旧需求/工具/预设兼容、包内容与发布范围 | 规格定稿前 | 3.2, G-09 |

---

## 7. 附：本审查用到的关键证据位置

- 需求/治理：`docs/REQUIREMENTS-v0.2.md` §1–§15；`docs/ENGINEERING-PROCESS.md` §2–§8；`docs/ROADMAP.md`；`docs/TRACEABILITY.md`（全部 `TBD/planned`）；`docs/adr/0001`–`0004`；`CONTRIBUTING.md`；`SECURITY.md`。
- v0.1.0：`index.js:54-64,74-92,94-223`；`engine.js:15-17,35-42,52-57,88-137,184-198,257-334,350-390,404-435,437-498,500-586,619-649,668-781,784-897`；`workflows/materials.json:7-15,56-67,69-83,85-103`；`tests/engine.test.mjs`（6 个测试，尤其 123-134、163-168）；`cordis.patch.yml:35-36,66-72`；`package.json:27-37`；`.github/workflows/ci.yml:15-51`；`docs/specs/README.md`。
- DSH 0.4.0-rc.1 安装包：`@deepseek-ai/dsh-commands` README（Use this package / Model Experience）；`@deepseek-ai/dsh-tool-fs` README（工具表、`applyPatch` 默认）；`@deepseek-ai/dsh-tools` README（guard/host）；`@deepseek-ai/dsh-tool-subagent` README（`modelSelection`/`modelDiscovery`/并发上限）；`@deepseek-ai/dsh-tool-document` README（Office skill 激活、临时文件）。
- 本机探测：`node --test tests/engine.test.mjs`（6/6）；`node --version`；`java -version`；`tesseract --list-langs`；`kpsewhich ctex.sty xeCJK.sty`；`Get-Command`（无 libreoffice/soffice）；`git remote -v`/`git log`；`npm pack --dry-run --json`。

> 本轮审查只写本文件；后续对 `docs/specs/v0.2.md`、实现 PR 与发布的审查将逐项对照本文 R/G/V/W 与三份清单，并对未关闭的 S0/S1 项直接标为阻断。
