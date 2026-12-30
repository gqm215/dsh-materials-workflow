# dsh-materials-workflow

[![CI](https://github.com/gqm215/dsh-materials-workflow/actions/workflows/ci.yml/badge.svg)](https://github.com/gqm215/dsh-materials-workflow/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

DSH 插件 bundle：**资料工坊（Materials Workflow）**。把收集来的粗素材按需求整理成可验证的成果文档；来源冻结、阶段闸门、覆盖账本、独立验证、人工审批和证明包由 Host 插件代码强制执行，而不是依赖一段 Skill 提示词。

> **版本状态（2026-12-30）**：0.2.0 核心实现与**真实工具 E2E** 已完成（发布机实测：真实中文 OCR `chi_sim`、LibreOffice DOCX、`xelatex` 中文 PDF、`pdftotext`；`tests/e2e` 10/10 通过、0 跳过；G6/G7/G8 有真实证据），状态仍为 **implemented / verification pending**。**尚未发布到 npm**，发布门禁尚未通过：仍缺真实质量 rubric 评测（模型评审 + 人工盲评签字，G5）、干净 profile 的 DSH Desktop 安装冒烟与真实交互探针（G9；当前仅完成源码静态探针与本地自测）、以及 G11–G13 的签署记录；G12 独立审查的当前结论为 **FAIL**（待修复后复审）。当前请从仓库或本地 bundle 安装。最终验证结果以合并前进度/CI 与 `npm run release:gate` 为准；发布记录与门槛见 [docs/ROADMAP.md](docs/ROADMAP.md)。

## 它做什么

一次运行围绕一个需求（`<req-id>`）展开：

1. 你通过 `/preset` 命令、`/materials <preset|workflow>` 或自然语言提出需求；引擎用规则判断字段是否齐全、是否接地、有无冲突，**高置信才创建运行**。
2. 启动后先过**需求确认门**，再过**计划确认门**（WBS、验证方案、预算、缺口策略）；之后自动推进到下一道人工门或阻塞。
3. 各阶段由引擎校验产物与账本；渲染完成后由**独立验证者**（全新子代理会话、角色/会话隔离）逐项核验，最后经**最终人工审批**才能发布。
4. 发布是单一事务：候选成稿原子写入 `deliverables/<req-id>/`，同时把机器证据与人读报告封存到 `evidence/<req-id>/`；内部标记、缺口与未达成验收只留在证据与完成披露里。

内置 **3 套流程、7 个预设、7 个算子、9 个工具**，另有 9 个内置斜杠命令与 `/materials` 兜底。

## 安装

要求：Node.js **≥ 24**；DSH **0.4.x**（基线以 0.4.0-rc.1 为准，真实桌面安装冒烟仍属发布前待完成项，见 [docs/ROADMAP.md](docs/ROADMAP.md)）。运行时唯一第三方依赖是 `yaml`。

### 当前开发版：本地 bundle

1. 在包目录安装依赖（本地目录安装/link 时必须有 `node_modules`）：

   ```powershell
   cd D:\AI_Lab\dsh\plugins\dsh-materials-workflow
   npm install --omit=dev
   ```

2. 在 DSH 里用 `plugin_manager` 的 `install_bundle` 指向包目录绝对路径：

   ```text
   D:\AI_Lab\dsh\plugins\dsh-materials-workflow
   ```

   或在 Web 的 **Plugins → Add plugin** 选择本地目录。

3. 安装后 `list_plugins` 应能看到 `materials-workflow` 与 `preset-materials`；新开会话可在预设菜单选择 **资料工坊**（id `materials`）。

### npm 安装（发布之后）

**0.2.0 目前尚未发布到 npm，不要把它当作已可安装的包。** 发布完成后，可按 DSH 的插件安装方式从 npm 安装（例如通过 `plugin_manager` 的 `install_bundle` 指定包名/版本，或在 DSH 支持的 profile/项目目录中执行 `npm install dsh-materials-workflow@0.2.0`；具体以所用 DSH 版本为准）。升级步骤与数据兼容见 [docs/MIGRATION-0.1-to-0.2.md](docs/MIGRATION-0.1-to-0.2.md)。

## 快速上手

### 1. 准备素材

在工作区放 `sources/`（默认来源目录）。正式输入包括 md/txt、DOCX、PPTX、PDF、HTML 网页存档、图片与扫描件（OCR）。XLSX/CSV、音频、视频不是正式输入。

### 2. 用命令发起

在已选 **资料工坊** 预设的会话里直接输入（其它预设也可用这 9 个工具）：

```text
/open-book --yes
/ppt2book --sources slides --yes
/digest-card --sources sources --yes
/research-report --sources sources --format docx --yes
/expand-brief --sources sources --yes
/general-refine --mode faithful --ops understand,organize,digest --format md --structure 要点,来源 --accept 覆盖要点,来源可查 --sources sources --yes
/materials ppt2book --sources slides --yes
```

> 以上是语法示例，未在真实 DSH 会话中逐条执行；是否需要 `--format`、工具链是否满足，以实际预览/工具返回为准。`/research-report --format docx` 走 Office，预检要求 `office` 为 `present`。

命令表：

| 命令 | 解析为 | 说明 |
|---|---|---|
| `/materials <preset\|workflow> [flags] [NL]` | 兜底入口：preset id 或 workflow id（用其默认预设） | 唯一带位置参数的命令；任何工作区/用户自定义定义都可用它 |
| `/general-refine` | workflow `general-refine` → preset `custom-template` | 通用资料整理（自定义模板） |
| `/digest-card` | preset `digest-card` | 严格摘要卡 |
| `/research-report` | preset `research-report` | 调研/尽调报告 |
| `/expand-brief` | preset `expand-brief` | 拓展简报 |
| `/faithful-reconstruct` | workflow `faithful-reconstruct` → preset `ppt2book` | PPT→教材 |
| `/ppt2book` | preset `ppt2book` | PPT→教材（默认预设） |
| `/review-guide` | workflow `review-guide` → preset `review-handbook` | 复习/讲解 |
| `/review-handbook` | preset `review-handbook` | 复习手册/讲解 |
| `/open-book` | preset `open-book` | 开卷资料（参数化） |

命令名是英文小写标识（预设的中文名如「开卷资料」是显示名，不是命令）。裸 `/materials`、`/materials --help`、`/xxx --help` 返回帮助；自定义命令名取自工作区/用户定义，DSH 系统命令与内置保留名不可占用。

常用 flags：

| Flag / `--set` | 作用 |
|---|---|
| `--mode faithful\|synthesize\|expand` | 模式；`expand`/「外部补充」仅 expand 模式 |
| `--ops understand,organize,induce,refine,expand,digest,explain` | 七算子非空子集（受流程可用算子限制） |
| `--format md\|docx\|pptx\|pdf\|html` | 输出格式（受预设允许格式限制） |
| `--structure 章节1,章节2` | 交付物结构（`S#`）；与 `--set toc` 同时给出且不同会报冲突 |
| `--sources sources,slides` | 来源目录（工作区内相对路径，互斥校验） |
| `--accept 标准1,标准2` | 验收标准（`A#`），覆盖预设默认 |
| `--audience X`、`--language zh-CN`、`--min-chars N` | 受众、语言、最少字符数 |
| `--set reqId=<id>`、`--set template=<name>` | 保留键：指定运行 id（须空闲）、模板名 |
| `--set depth=…`、`--set granularity=…` | 各内置预设通用参数：`overview/standard/deep`、`brief/standard/detailed` |
| `--set citationPolicy=references\|none`、`--set externalLinks=forbid\|allow` | 自定义模板可用；引用策略与正文外链策略 |
| `--set imageMode=original\|redraw` | `ppt2book`：默认保留原图；转绘默认关闭、需外部提供方 |
| `--set questionTypes=choice,fill,judge,short-answer`、`--set toc=…`、`--set workDir=…`、`--set deliverablesDir=…`、`--set evidenceDir=…` | `open-book`：题型、目录、工作/交付/证据目录 |
| `--yes` | **只表示同意创建运行**，不跳过需求/计划/最终确认门；不带 `--yes` 时只校验并回显需求单预览 |
| `--help`、`--` | 帮助；`--` 终止 flag 解析，其后全部按自然语言原文 |

列表用逗号分隔（`\,` 表示字面逗号）；引号与 `\` 转义按规格 §5.2 处理。未知/重复 flag、重复 `--set` 键、缺值、非法枚举/整数都会报错并给出合法值。

**`--yes` 与预览**：

- 不带 `--yes`、纯 flags：只返回需求单预览，**不写任何文件、不创建运行、不唤醒模型**。
- 带 `--yes`：命令处理器先写 `_dsh/.intake/<requestId>.json` 再唤醒 agent；运行由 `materials_start` 幂等创建（重复同一命令返回原 run，不重复建 run）。
- 带自然语言（NL）时，无论是否 `--yes`，都要由引擎的规则判定是否可启动；不可启动时返回 `preview`/`needs_input` 与待确认问题，**不创建运行**。
- 纯 flags 但关键字段缺失/非法（例如 `/general-refine` 未给 `--mode/--ops/--structure/--accept`）会直接报错，不启动。

### 3. 自然语言发起

直接在会话里说需求，例如「用资料工坊把 `sources/` 里的资料整理成一份严格摘要卡，忠实原文」。模型只负责抽取候选字段并调用 `materials_start`；**是否启动由引擎规则决定**，不读取模型自报的置信度。

- 关键字段：`mode`、`operations`、`deliverable.format`、`deliverable.structure`（`ppt2book` 可由幻灯片自动生成）、来源范围、`acceptance`。
- 关键字段必须来自显式 flag、预设默认、权威用户回答，或**已接地**的自然语言：
  - quote 必须是本次工具调用前最近一条真实用户消息（命令路径为命令原文 `nlPrompt`）的子串；
  - 字段值必须能由完整权威话语按确定性词表/格式规则推出（如「原汁原味」→ `faithful`、「做成 PDF」→ `pdf`、路径 token → 来源、引号/「目录/验收标准/要求」片段 → 结构/验收）；
  - 否定/转折/多值（「不要 PDF，改成 Word」「先做 A 再做 B」）会判为冲突或歧义，转为待确认。
- 有缺失、冲突、未知枚举、歧义或硬阻断时：返回 `needs_input` + `pendingQuestions`（不创建 run）；模型把问题转述给用户，拿到权威回答后再次调用 `materials_start`。
- 读不到权威用户消息（如无会话日志的宿主）时：纯 NL 只能 `preview`/`needs_input`，**不能启动**；此时请改用 `/materials … --yes` 命令路径。
- 纯 NL 高置信启动后同样立刻进入**需求确认门**，不会跳过人工确认。

### 4. 确认门与推进

启动后引擎返回需求单卡与下一步（`materials_approve`）。内置流程有三道人工门：

1. **需求确认门**：确认字段、来源标签、默认值/假设、来源清单、验收与预检告警；
2. **计划确认门**：确认 WBS/任务板、验证方案、预算与缺口策略；
3. **最终确认门**：对**渲染后的候选成品**（路径/哈希、追踪矩阵、缺口、独立验证与 clean 结论）批准或驳回。

`materials_approve` 通过宿主 `userQuestions` 向真人提问，只接受固定选项的精确 id/label 映射；自由文本只作备注，不会变成批准。模型不能传 `decision`/`answer`，也不能自己宣布批准。拒绝按流程 `onReject` 停留或重开（例如最终门驳回到 `draft`）；关键需求修订或新增不在已确认 `acceptKinds` 内的 major/blocking 缺口会触发**重确认**（`materials_approve(gate=change)`）。

模型在下一道人工门或阻塞前应连续执行：`materials_status` 看阶段说明与 `nextActions` → 产出声明产物 → `materials_submit({run?, stage, expectedRevision, summary})` → 审批门用 `materials_approve`。

## 三套流程、七个预设、七个算子

### 流程

| 流程 | 命令 | 阶段（固定顺序） | 绑定预设 |
|---|---|---|---|
| `general-refine` 通用资料整理 | `/general-refine`、`/materials general-refine` | `intake → confirm-requirement → extract → corpus → plan → confirm-plan → draft → render → verify → approval(final) → publish` | `digest-card`、`research-report`、`expand-brief`、`custom-template` |
| `faithful-reconstruct` PPT/讲义 → 教材 | `/faithful-reconstruct`、`/ppt2book`、`/materials faithful-reconstruct` | `intake → confirm-requirement → extract-outline → plan → confirm-plan → write → render → verify → approval(final) → publish` | `ppt2book` |
| `review-guide` 复习/开卷资料 | `/review-guide`、`/review-handbook`、`/open-book`、`/materials review-guide` | 与 `general-refine` 相同（`draft` 阶段、`review-guide` 单元与 rubric） | `review-handbook`、`open-book` |

`intake`、`confirm-requirement`、`confirm-plan`、`render`、`verify`、`approval`、`publish` 等阶段由引擎承载；`work` 阶段由模型按 briefing 产出产物。

### 预设

| preset id | 中文名 | 命令 | 流程 | 默认 mode / format | 要点 |
|---|---|---|---|---|---|
| `digest-card` | 严格摘要卡 | `/digest-card` | general-refine | `faithful` / `md` | 只压缩不新增事实；`references` 引用策略；structure：核心结论、关键要点、依据与来源、适用边界与待确认 |
| `research-report` | 调研/尽调报告 | `/research-report` | general-refine | `synthesize` / `docx` | 允许 `expand`；`docx`/`pdf` 走 Office，预检要求 `office` present |
| `expand-brief` | 拓展简报 | `/expand-brief` | general-refine | `expand` / `md` | 唯一允许 `expand` 算子/外部补充的默认预设；外部补充须 URL + 访问日期 |
| `custom-template` | 通用自定义模板 | `/general-refine`（无独立预设命令） | general-refine | **无默认 mode/ops** / `md` | mode、ops、structure、acceptance 必须由 flag/权威回答/已接地 NL 给出；`--set citationPolicy/externalLinks` |
| `ppt2book` | PPT→教材 | `/ppt2book` | faithful-reconstruct | `faithful` / `pdf` | 至少一个 `.pptx`；按页重建教材；默认原图放置与 `xelatex` 编译 PDF；`--format md` 为无 TeX 退路；`imageMode` 默认 `original` |
| `review-handbook` | 复习手册/讲解 | `/review-handbook` | review-guide | `synthesize` / `md` | 分层讲解、例题、易错点、自测；`citationPolicy: none` |
| `open-book` | 开卷资料 | `/open-book` | review-guide | `synthesize` / `html` | 默认单文件离线 HTML；参数 `questionTypes`、`toc`、`workDir`/`deliverablesDir`/`evidenceDir`；`externalLinks: allow` 仅限「延伸阅读」普通 URL；`docx`/`pdf` 走 Office；不支持 `pptx` |

**open-book 提示词归档说明**：用户提供的原始提示词已**逐字**归档在 `presets/open-book.yaml` 的 `prompt`（`promptSha256=2119bad7…b69f`）。运行时使用 `promptParameterized`，只把原提示词中的示例工作目录替换为占位符 `{{workDir}}`，再按需求替换（默认 `_dsh`）。**原提示词里的 `D:\…\复习\_dsh` 只是用户本机示例路径，不是默认目录**；需要别的工作目录时用 `--set workDir=<相对路径>`。`toc` 与 `--structure` 等价，同时给出且不一致时报 `CONFLICTING_FIELDS`。

### 七个算子（固定内置）

| 算子 | 中文 | 职责 | 边界 |
|---|---|---|---|
| `understand` | 理解 | 澄清受众/目标/范围/术语/验收，产出 brief/大纲 | 全模式 |
| `organize` | 整理 | 去重、分类、索引、时间线、锚点 | 全模式 |
| `induce` | 归纳 | 跨源提炼主题/规律/结论 | 全模式；`跨源归纳` 至少 2 个独立来源 |
| `refine` | 完善 | 统一口径、结构、表达 | 不引入源外事实 |
| `expand` | 拓展 | 补充关联知识、应用、反例、前沿 | **仅 expand 模式**；外部补充须 URL |
| `digest` | 总结 | 摘要、要点卡、一页纸 | 只压缩不新增事实 |
| `explain` | 讲解 | 分层讲解、例题、类比、易错点、自测 | 构造示例/模型推断须标注 |

v0.2 不做数据化算子注册表；流程只选择/排序内置算子。

## 九个工具

所有工具返回 `{ok, code?, message?, hint?, text, structured?}` 风格的结果与中文 `text`；`run` 省略规则见各工具说明。**任何参数都不能指定 actor/owner/session**，身份来自宿主执行上下文。

| 工具 | 作用 | 关键参数 |
|---|---|---|
| `materials_start` | 校验/预览候选需求；命令路径按 `.intake` 请求、纯 NL 按权威话语做规则准入；高置信才创建运行；返回需求单卡与下一步 | `commandRequestId?`、`candidate?`、`provenance?`、`answers?`、`source?` |
| `materials_status` | 只读查看运行：revision、`dataRevisions`、派生状态、当前阶段 briefing、`lastChecks`、`nextActions`、缺口/验证/证据状态；无 run 时列 runs（含 v1 legacy/unreadable） | `run?`、`detail?` |
| `materials_submit` | 提交当前工作/渲染/验证阶段（`publish` 仅重试发布）；校验产物、哈希、闸门与来源完整性；全部通过才推进 | `run?`、`stage`（必填）、`expectedRevision`（必填）、`summary`（必填）、`requestId?` |
| `materials_approve` | 审批/确认/重确认；向真人提问并记录固定选项；final 批准走单一发布事务；驳回按 `onReject` | `run?`、`stage?`、`expectedRevision`（必填）、`requestId?` |
| `materials_revise` | 修订需求字段；写旧快照与 `changeRecords`；关键字段修订触发重确认；不得新增来源或改目录 | `run?`、`expectedRevision`、`changes`、`reason`、`requestId?` |
| `materials_resume` | 单次所有权交接：非 owner/非 producer/非 verifier 且该 run 从未 resume 时调用；旧 owner 之后只读；completed/cancelled 仅返回只读简报 | `run`（必填）、`expectedRevision?` |
| `materials_task` | 持久任务板：`create/reopen` 仅 owner（plan 阶段或已批准 change 重确认后、进入 verify 前）；`claim/heartbeat/complete/fail/release`；verifier 不可调用 | `run?`、`action`、`tasks?`、`taskId?`、`summary?`、`result?`、`leaseMs?` |
| `materials_ledger` | 覆盖账本/主张/缺口/冲突/追踪矩阵：`summary`、`next`、`trace-get`、`check` 只读；`enumerate`、`mark`、`mark-bulk`、`gap-add`、`gap-resolve`、`gap-accept`、`conflict-resolve`、`conflict-sync`、`authority-sync` 写入（记 actor 入 producers）；只推进 `dataRevisions.coverage` | `run?`、`action`、`unitId`、`state`、`refs`、`gapId`、`conflictId` 等 |
| `materials_verify` | 独立验证：`next`/`status` 只读；`claim`/`submit` 仅非 owner、非 producer 的独立会话；`run` 必填，报告经参数提交 | `run`（必填）、`action`、`taskId?`、`report?` |

角色由引擎按 `actor.sessionId` 强制：verifier 对同 run 的生产写（task/ledger/revise/submit/approve）一律拒绝；owner 不能认领验证任务；验证报告绑定候选 subject 哈希，产物变化后旧报告失效并重开验证任务。

## 目录结构

```text
<工作区>/
  sources/                              # 来源（启动时冻结；运行期间不得改/增/删）
  requirements/<req-id>.json            # 引擎写出的有效需求单（+ 运行快照，字节一致）
  deliverables/<req-id>/<file>          # 最终交付物，只放成稿
  evidence/<req-id>/                    # 证明包：manifest.json、report.md/html、各类 JSON
  .dsh/materials/                       # 工作区自定义定义（workflows/ presets/ rubrics/ templates/）
  _dsh/                                 # 默认引擎工作目录（可用 --set workDir 改）
    runs/<req-id>/
      .workflow/                        # state.json、requirement/definition/preset/rubric 快照、request.json、events.jsonl 等
      00_intake/                        # manifest.jsonl、requirement-card.md、toolchain.json
      extraction/                       # 提取索引、blocks、normalized、images
      10_brief/ 15_outline/ 20_corpus/ 25_plan/ 30_draft/ 40_verify/ 50_final/
      ledger/ board/ units/             # 覆盖账本、任务板、单元清单
    templates/                          # 自定义模板覆盖
    .intake/                            # 命令请求/幂等索引
    migrations/                         # 迁移报告（v1 → v2）
  runs/<id>/                            # v0.1 旧运行：只读保留，v0.2 不修改
```

- 运行 id 与需求 id 相同（`<req-id>`，形如 `open-book-20261230-a1b2`，可用 `--set reqId=<id>` 指定空闲 id）。同需求重跑分配新 req-id，不覆盖旧结果。
- 每次运行启动时写入 `requirements/<req-id>.json` 与 `.workflow/requirement.json`，并快照流程定义、预设、rubric、模板与启动请求；之后升级插件不影响进行中的运行。
- 自定义定义搜索优先级：工作区 `.dsh/materials/` > 用户 `~/.dsh/materials/` > bundle 内置；内置 workflow/preset/rubric id 与内置命令名保留，不可被同名覆盖；自定义请用新 id/新命令名。定义是 YAML（主）或 JSON，**不允许任意 JS**。
- V1 的 `workflows/materials.json` 与 `engine.js` 在 v0.2 已移除；旧定义不加载，仅随 v1 run 快照保留。

## 提取、渲染与最终产物

- **内置确定性提取**：md/txt、DOCX、PPTX（仅 Node 内置模块，带块/页/行锚点与提取状态）。PDF、HTML、OCR、图片由现有 DSH 技能/工具（`pdf`、`markitdown`、`office`、`tesseract` 等）提取，按契约写入 `extraction/<S###>/` 并由阶段校验登记。
- **提取失败/低质/存疑**：继续运行但标 `failed/uncertain`、关联缺口，不得当作已处理；状态只进内部与证明报告，不进成稿。
- **渲染**：md/html 由引擎内置确定性渲染（HTML 单文件、离线、无 script/外链资源）；docx/pptx/pdf 走 DSH Office 工具/技能；`faithful-reconstruct` 的 PDF 由引擎调用 `xelatex` 编译（`--format md` 可走内置 Markdown 退路）。
- **最终产物干净**：草稿可用内部标记 `[[mw:src/S001#slide.3]]`、`[[mw:claim/C001]]`；渲染时确定性转为正常引用（`references`）或删除（`none`）。clean 闸门扫描渲染后成品（md 直读、docx/pptx 解包、pdf 侧车、html 可见文本，LaTeX 另扫 `.tex`），禁止内部标记、旧锚点、`claims.jsonl`、`materials_*` 工具名、内部标签/状态语法等；`citationPolicy: none` 的成稿不得有引用痕迹，`open-book` 仅在「延伸阅读」允许普通 http(s) URL。
- **工具链预检**：启动/预览时写入 `00_intake/toolchain.json`，硬阻断项不创建运行。

### 预检与前置工具

| 能力 | 缺失/未就绪时 | 级别 |
|---|---|---|
| `xelatex` + `ctex`/`xeCJK` + 中文冒烟（`ppt2book` 默认 `pdf`） | 启动阻断并提示 `--format md` 退路 | 硬阻断（该格式） |
| Office 工具面（`docx`/`pptx`/`pdf` 的 Office 路线） | 预检 `office !== 'present'` 时启动阻断，提示 `--format md/html` | 硬阻断（这些格式） |
| `tesseract` + 中文语言包 `chi_sim`/`chi_tra` | 启动不阻断；OCR 来源标 `failed/uncertain` + 缺口；**但发布门禁要求真实中文 OCR E2E，不接受缺口流程替代** | 运行时警告 / 发布阻断 |
| `pdftotext` | 运行时警告（faithful 回退 tex 侧车）；**发布门禁要求默认路径真实冒烟** | 运行时警告 / 发布阻断 |

**当前发布环境未完成项（如实记录）**：本机 Tesseract 仅有 `eng`/`osd`，**没有 `chi_sim`**；无 LibreOffice/soffice，DSH Office 工具面未实测；`pdftotext` 可执行存在（随 TeX Live 2026），但默认路径真实冒烟未完成；`xelatex` + `ctex` 存在但真实中文编译未完成 E2E；DSH 0.4.0-rc.1 干净 profile 安装冒烟、真实三流程 E2E 均未完成。以上均为发布阻断项，详见 [docs/ROADMAP.md](docs/ROADMAP.md) 与规格 §9.6/§11.6。TeX/Tesseract/Office 运行时**不随 bundle 分发**。

## 证明包与复核

- `evidence/<req-id>/` 包含 `manifest.json`、`report.md`、`report.html` 以及需求追踪矩阵、覆盖账本、主张-来源映射、冲突/权威台账、缺口、检查、验证、审批、任务板、命令、产物、可复跑条目等 JSON；每条证据带 provenance 分类（`engine-verified` / `model-attested` / `human-attested` / `workflow-declared`）。
- 完成时 `materials_status`/`materials_submit` 的完成披露会列出：交付物路径与 sha256、证明报告路径、`acceptanceMet`、未达成验收、open/accepted 缺口、`humanApproval`、独立验证摘要与已知限制。
- 复跑与复核使用 CLI（只读，不修改运行）：

```text
node bin/materials.mjs runs [list] [--json] [--workspace <dir>]
node bin/materials.mjs status --run <runId> [--json] [--workspace <dir>]
node bin/materials.mjs verify --run <runId> [--gate <VG-id>] [--workspace <dir>]
node bin/materials.mjs claim --run <runId> --claim <C-id> [--workspace <dir>]
node bin/materials.mjs evidence verify --run <runId> [--deep] [--json] [--workspace <dir>]
node bin/materials.mjs migrate [--run <id>] [--dry-run] [--json] [--workspace <dir>]
node bin/materials.mjs definitions validate [--json] [--workspace <dir>]
```

`evidence verify` 默认浅校验（清单/哈希/报告重生成等），`--deep` 才复跑 claim/gate 复现（validator 复跑当前未实现，报告中显示为未执行/跳过，不得当作已复跑；legacy 归档跳过深复跑）；发布门禁用 `--deep`。`migrate` 非破坏、幂等，详见 [docs/MIGRATION-0.1-to-0.2.md](docs/MIGRATION-0.1-to-0.2.md)。CLI 没有 `run cancel`/`run reopen`/`evidence build --force`。退出码与细节见 `node bin/materials.mjs --help`。

## 关键限制与安全边界

- **文件守卫是 best-effort，不是安全边界**：`ctx.tools.guard` 拦截 `write`/`edit`/`apply_patch`/`str_replace_editor` 对受保护路径（`.workflow/**`、`00_intake`/`units`/`board`/`ledger`、`evidence/**`、`requirements/**`、`deliverables/**`、运行中的 `sources/`、`50_final` 引擎文件等）的写入；**shell/PowerShell/Bash、PTC `run_code`、MCP 工具、Office/技能内部、命令处理器不在守卫内**。权威保护是**提交时重算哈希、闸门复核与 `evidence verify`**；来源改动可被发现，但被 shell 直接改写的状态文件无法完全阻止，因此不要把 shell 权限交给不可信执行者。
- **审批需要真人在交互式会话中回答**：无 `userQuestions` 通道或无 owning agent 时 `materials_approve` 返回 `APPROVAL_CHANNEL_UNAVAILABLE` 且状态不变；纯无人值守运行会停在审批门。审批是宿主环境假设，不是密码学身份证明。
- **独立验证是角色/会话隔离**（同模型不同会话、非 owner/非 producer），不是进程或代码隔离；`independenceNote` 与报告如实标注，不宣称绝对独立。引擎重算哈希/确定性闸门/clean；语义判断属模型评审，叠加最终人工审批与质量 rubric 小样本评测（待运行）。
- **素材按可信输入处理**：哈希、文件守卫、审批等完整性机制保留；**不承诺防御恶意素材、提示词注入或宏**。
- **零遥测**：插件不收集、不上报使用数据，不新开监听端口、无独立服务/UI/自定义 Client 视图、不注册用户级技能。只有用户/技能自身调用的 web/MCP/CLI 才会访问外部，并记录到证据。
- **范围裁剪**：无 `reference-review` 流程；XLSX/CSV/音频/视频不是正式输入；不输出 XLSX；不做通用 BPM、双实现/双路生产、强制变异校准、数据化算子注册表、按角色模型路由（所有角色统一主会话模型）。
- **v0.1 数据**：`runs/` 只读保留；迁移是显式 `materials migrate`（非自动、非破坏、幂等）；迁移产物是只读历史归档，不重新验证；v1 `xlsx`/`txt` 交付物不发布、只归档。详见迁移说明。
- **open-book 原提示词示例路径**：`D:\…\复习\_dsh` 只是原文示例，不是默认目录；默认 `_dsh`，可用 `--set workDir` 覆盖，运行时只替换 `{{workDir}}`。
- **当前发布状态**：0.2.0 已实现核心代码但**尚未发布 npm**；发布门禁尚未通过，质量评测、真实 OCR/Office/pdftotext、三流程真实 E2E 与干净 profile 安装冒烟未完成。不要将 CI 绿或单测绿当作发布就绪。

## 开发与验证

在包目录运行：

```powershell
npm install                 # 安装 yaml（唯一运行时依赖）与开发依赖
npm test                    # node --test tests/unit/*.test.mjs（无网络；外部工具用假可执行/替身）
npm run definitions:validate # 3 流程 / 7 预设 / rubrics / 模板 / 命令校验
npm run formal              # TLA+ 规约 + TLC（WSL/JDK + tla2tools 1.8.0；写 formal/out）
npm run harness:nl          # 回放 NL 评测（replay 为合成回放，不是真实模型质量证据）
npm run harness:quality     # 质量 rubric 评测（需真实模型评审 + 人工盲评/签署）
npm run harness:tests       # 记录当前测试结果到 harness/results
npm run harness:freeze      # 冻结基线（维护者）
npm run release:gate        # 发布门禁（G1–G13；任一未过不发布）
```

- 真实工具 E2E 需设置 `MATERIALS_REAL_TOOLS=1` 并具备 `xelatex`/`pdftotext`/`tesseract` 中文语言包/DSH Office 工具；被跳过的真实工具测试**不算通过**，发布门禁要求零跳过。
- **当前验证状态**：核心实现已完成，处于 **verification pending**；入库的 `harness/results/v0.2.0/release-gate.json` 快照未通过（质量 rubric、证明包样例、打包等项未过；三流程 E2E、迁移记录、安装冒烟、文档/审查/边界记录为 pending），该快照之后工作树仍有更新，**最终结果以合并前实际重跑 `release:gate` 与合并前进度/CI 为准**。真实模型质量评测与人工评分、真实中文 OCR（`chi_sim`）、Office/pdftotext 默认路径、三流程真实 E2E、干净 DSH profile 安装冒烟均未完成；npm 尚未发布。
- 验证环境与各门禁命令见 [docs/ROADMAP.md](docs/ROADMAP.md)、[docs/ENGINEERING-PROCESS.md](docs/ENGINEERING-PROCESS.md) 与规格 §10/§11.6。

## 工程治理

- [贡献与流程](CONTRIBUTING.md)
- [工程过程与系统工程约定](docs/ENGINEERING-PROCESS.md)
- [v0.2 需求基线（已确认）](docs/REQUIREMENTS-v0.2.md)
- [v0.2 技术规格（rev4，仓库内）](docs/specs/v0.2.md)
- [Roadmap 与发布门禁状态](docs/ROADMAP.md)
- [架构决策记录（ADR）](docs/adr/README.md)
- [需求追溯表](docs/TRACEABILITY.md)
- [迁移说明 0.1 → 0.2](docs/MIGRATION-0.1-to-0.2.md)
- [安全策略](SECURITY.md)
- [Changelog](CHANGELOG.md)
- [详细说明（中文）](docs/DETAIL.zh.md) · [English detail](docs/DETAIL.md)
