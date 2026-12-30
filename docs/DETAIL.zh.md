# 资料工坊（Materials Workflow）v0.2

把收集来的粗素材整理成「某一份需求对应的成果文档」，并让整个过程**可控制、可验证、可追溯**。它不是一个提示词：阶段状态机、产物哈希、覆盖账本、任务板、独立验证、证明包和人工审批都由 DSH Host 插件里的代码负责；模型只做需求抽取、写作、评审等语义工作。

> **0.2.0 状态（2026-12-30）**：核心实现与**真实工具 E2E** 已完成（发布机实测：真实中文 OCR `chi_sim`、LibreOffice DOCX、`xelatex` 中文 PDF、`pdftotext`；`tests/e2e` 10/10 通过、0 跳过；G6/G7/G8 有真实证据）；状态仍为 implemented / verification pending。尚未发布 npm，发布门禁未通过：仍缺真实质量 rubric 评测（模型评审 + 人工盲评签字，G5）、干净 profile 的 DSH Desktop 安装冒烟与真实交互探针（G9；当前仅完成源码静态探针与本地自测）以及 G11–G13 签署记录；G12 独立审查的当前结论为 **FAIL**（待修复后复审）。最终验证结果以合并前进度/CI 与 `npm run release:gate` 为准。安装与完整的限制说明以仓库 [README.md](../README.md) 为准；本文是 v0.2 的用法与边界说明，取代 v0.1 的同名文档。

## 它包含什么

- **Host 插件**（`index.js`）：向 DSH 注册 **9 个工具**、一个 **best-effort 文件写守卫**、可选斜杠命令（`/materials` + 内置命令 + 工作区/用户自定义命令），并在 `materials_approve` 内通过宿主 `userQuestions` 向真人提问。
- **引擎**（`src/`，纯 Node ESM）：需求准入、目录契约、状态机与 CAS/幂等、文件锁与恢复、闸门、任务板、覆盖账本、独立验证协议、证明包、迁移、提取/渲染与 clean。业务逻辑不依赖 DSH 包。
- **三个内置流程**：`general-refine`、`faithful-reconstruct`、`review-guide`；**七个内置预设**：`digest-card`、`research-report`、`expand-brief`、`custom-template`、`ppt2book`、`review-handbook`、`open-book`（定义在 `workflows/`、`presets/`）。
- **质量 rubric**：`rubrics/base-v1.yaml`（7 维：structure、completeness、accuracy、language、accessibility、clarity、lookup）+ 各预设 `rubricOverrides`（权重/阈值/说明）；有效 rubric 由引擎合成并快照。
- **CLI**（`bin/materials.mjs`）：只读的 `runs`/`status`/`verify`/`claim`/`evidence verify`，以及 `migrate`、`definitions validate`。
- **专用 agent 预设** `materials`（显示名「资料工坊」）：带文件、PowerShell/Bash、子代理、提问、Office/文档等工具；子代理统一继承主会话模型（`modelSelection:false`）。
- **文档与元数据**：`locale/*.json`、`docs/DETAIL*.md`、`docs/MIGRATION-0.1-to-0.2.md`、`icon.svg`。需求示例不再以手写 JSON 形式提供：需求单由引擎生成，见下文「需求单」。

## 安装与升级

- 需要 Node.js ≥ 24、DSH 0.4.x（基线以 0.4.0-rc.1 为准；真实桌面安装冒烟仍是发布前待完成项）。
- 当前开发版：在包目录 `npm install --omit=dev`（安装 `yaml`），再用 `plugin_manager` 的 `install_bundle` 指向包目录绝对路径，或在 Web **Plugins → Add plugin** 选择本地目录。安装后 `list_plugins` 应出现 `materials-workflow` 与 `preset-materials`。
- **npm 发布尚未完成**；发布后才可按 DSH 的插件安装方式安装 `dsh-materials-workflow@0.2.0`。不要把它当成已可从 npm 安装的包。
- 从 0.1.0 升级：旧 `runs/` 只读保留，显式迁移用 `node bin/materials.mjs migrate [--dry-run]`；完整步骤、语义、回滚与限制见 [MIGRATION-0.1-to-0.2.md](MIGRATION-0.1-to-0.2.md)。

## 开始使用

1. 在工作区放入来源，例如 `sources/`（默认来源目录）下的 md/txt、DOCX、PPTX、PDF、HTML 网页存档、图片或扫描件。
2. 在选用了 **资料工坊** 预设的会话里用内置命令，例如：

```text
/open-book --yes
/ppt2book --sources slides --yes
/digest-card --sources sources --yes
/general-refine --mode faithful --ops understand,organize,digest --format md --structure 要点,来源 --accept 覆盖要点,来源可查 --sources sources --yes
```

（以上为语法示例，未在真实 DSH 会话中逐条执行；是否需要额外 flags 与工具链是否满足以实际预览/返回为准。）

3. 或直接用自然语言描述需求，例如「用资料工坊把 `sources/` 里的资料整理成一份严格摘要卡」。模型抽取候选并调用 `materials_start`；引擎按规则判定是否高置信。高置信则创建运行并立刻进入**需求确认门**；否则返回 `needs_input` 与待确认问题，不创建运行。

所有工具也在其它预设中可用（它们不按预设限制）；命令是可选的，无命令面的宿主仍能加载工具。

## 命令与 flags

`/materials <preset|workflow> [flags] [NL]` 是兜底入口；9 个内置保留命令：`/general-refine`、`/digest-card`、`/research-report`、`/expand-brief`、`/faithful-reconstruct`、`/ppt2book`、`/review-guide`、`/review-handbook`、`/open-book`。命令名是英文小写标识；中文名（如「开卷资料」）是显示名。裸 `/materials`、`/materials --help`、`/xxx --help` 输出帮助。

语法：命令名后只解析开头的 `--flag value` / `--set key=value`；遇到第一个非 flag token（或 `--`）起，剩余整段原文（含空白/换行）作为自然语言提示词。

- 关键 flags：`--mode faithful|synthesize|expand`、`--ops a,b`、`--format md|docx|pptx|pdf|html`、`--structure a,b`、`--sources a,b`、`--accept a,b`。
- 常用可选：`--audience`、`--language`、`--min-chars`。
- 控制：`--yes`、`--set`、`--help`、`--`。列表按未转义逗号切分（`\,` 表示字面逗号）。
- `--set`：保留键 `reqId`、`template`；预设参数如 `depth`、`granularity`、`citationPolicy`、`externalLinks`（custom-template）、`imageMode`（ppt2book）、`questionTypes`、`toc`、`workDir`、`deliverablesDir`、`evidenceDir`（open-book）。
- 未知/重复 flag、重复 `--set` 键、缺值、非法枚举/整数都会报错并列出合法值。
- **`--yes` 只表示同意创建运行**，不跳过需求/计划/最终确认门或重确认；不带 `--yes` 只校验并回显需求单预览，不写工作区。带 NL 时引擎仍按规则判定是否高置信；不满足时只返回预览/待确认，不创建运行。
- 命令处理器不直接建 run：`--yes` 写 `_dsh/.intake/<requestId>.json` 并唤醒 agent，由 `materials_start({commandRequestId})` 幂等创建；重复同一命令返回原 run。唤醒失败不创建 run，也不改运行状态。

### 自然语言准入（规则，不靠模型自报）

- 关键字段：`mode`、`operations`、`deliverable.format`、`deliverable.structure`（`ppt2book` 可由幻灯片自动生成）、来源范围、`acceptance`。
- 关键字段必须来自 flag、预设默认、权威用户回答，或**已接地**的自然语言：
  - 模型给的 quote 必须是 Host 注入的权威用户话语（本次工具调用前最近一条真实 user 消息；命令路径为 `nlPrompt`）的子串；
  - 字段值必须能由完整权威话语按确定性词表/格式规则推出：`mode`/`operations`/`format` 词表、`sources` 路径 token、`structure`/`acceptance` 的引号或「目录/章节/结构/验收标准/要求…」片段、纯 NL 时 `preset` 的 id/命令/标题字面出现；
  - 否定/转折/多值（「不要 PDF，改成 Word」「A 或 B」）判为冲突/歧义，转待确认。
- 有缺失、冲突、未知枚举、歧义或硬阻断 → `needs_input` + `pendingQuestions`；模型须把问题转述给用户，得到权威回答后再调用 `materials_start`。
- 读不到权威用户话语时，纯 NL 只能 `preview`/`needs_input`，不能启动；请改用 `/materials … --yes` 命令路径。
- 模型自报的 confidence/conflicts、`userUtterance`、`answers[].quote` 不参与判定（`answers[].value` 也要对照 Host 的权威回答文本才采信）。

## 三套流程

| 流程 | 命令 | 阶段（固定顺序） | 预设 |
|---|---|---|---|
| `general-refine` 通用资料整理 | `/general-refine`、`/materials general-refine` | `intake → confirm-requirement → extract → corpus → plan → confirm-plan → draft → render → verify → approval(final) → publish` | `digest-card`、`research-report`、`expand-brief`、`custom-template` |
| `faithful-reconstruct` PPT/讲义→教材 | `/faithful-reconstruct`、`/ppt2book`、`/materials faithful-reconstruct` | `intake → confirm-requirement → extract-outline → plan → confirm-plan → write → render → verify → approval(final) → publish` | `ppt2book` |
| `review-guide` 复习/开卷资料 | `/review-guide`、`/review-handbook`、`/open-book`、`/materials review-guide` | 与 `general-refine` 相同（`draft`、`review-guide` 单元/规则） | `review-handbook`、`open-book` |

- `intake`：来源冻结（`00_intake/manifest.jsonl`，路径/字节/SHA-256）、内置提取（md/txt、DOCX、PPTX）、单元枚举、工具链预检（`00_intake/toolchain.json`）；这些在启动时由引擎完成。
- `confirm-requirement`：需求确认门（`gate: requirement`，真人）；驳回默认 `stay`（用 `materials_revise` 改需求后再批）。
- `extract` / `extract-outline`：需求简报 + 技能提取（PDF/HTML/OCR 等，按契约写入 `extraction/`）与大纲（faithful 为 `15_outline/outline.json`）。
- `corpus`：`20_corpus/claims.jsonl`、`conflicts.jsonl`、`taxonomy.md`；主张标签/锚点/引文/多源/模式规则由闸门校验。
- `plan`：`25_plan/plan.md` + 通过 `materials_task` 建 WBS；`confirm-plan` 为计划确认门（驳回重开到 `plan`）。
- `draft` / `write`：正文草稿（faithful 为 `30_draft/textbook.md`）、追踪矩阵、主张/冲突、faithful 另有 `image-map.json`；校验 `minChars`、结构、内部标记合法性、覆盖、任务完成等。
- `render`：md/html 由引擎确定性渲染；docx/pptx/pdf 走 Office；faithful PDF 由引擎调用 `xelatex` 编译；校验 render 记录、final-map、关键结论位置、clean、引用策略、HTML 单文件、最终追踪矩阵。
- `verify`：独立验证（`materials_verify`）；引擎聚合 `40_verify/report.json`；验证对象是**渲染后的候选成品**。
- `approval`：最终确认门（`gate: final`），展示渲染后候选的路径/哈希、追踪矩阵、缺口、未达成验收、独立验证与 clean 结论；驳回重开到 `draft`/`write`，历史批准保留。
- `publish`：唯一发布事务——候选原子复制到 `deliverables/<req-id>/`，清理检查与哈希复核，证据封存到 `evidence/<req-id>/`，状态置 `completed`。`materials_submit` 不能推进最终审批/发布；`materials_approve(gate=final)` 成功即发布。

## 七个预设

| preset id | 中文名 | 命令 | 流程 | 默认 mode / format | 说明 |
|---|---|---|---|---|---|
| `digest-card` | 严格摘要卡 | `/digest-card` | general-refine | faithful / md | 只压缩不新增事实；`citationPolicy: references`；结构含核心结论、关键要点、依据与来源、适用边界与待确认 |
| `research-report` | 调研/尽调报告 | `/research-report` | general-refine | synthesize / docx | 允许 `expand`；`docx`/`pdf` 走 Office，需预检 `office` present；`references` |
| `expand-brief` | 拓展简报 | `/expand-brief` | general-refine | expand / md | 允许外部补充（`外部补充` 须 URL + 访问日期）；`references` |
| `custom-template` | 通用自定义模板 | `/general-refine`（无独立预设命令） | general-refine | 无默认 mode/ops / md | `mode`、`ops`、`structure`、`acceptance` 必须显式给出；`--set citationPolicy/externalLinks` 可调 |
| `ppt2book` | PPT→教材 | `/ppt2book` | faithful-reconstruct | faithful / pdf | 至少一个 `.pptx`；幻灯片/图片单元；默认原图放置；`xelatex` 编译 PDF；`--format md` 为无 TeX 退路；`imageMode` 默认 `original`（`redraw` 默认关闭，需外部提供方且如实记录） |
| `review-handbook` | 复习手册/讲解 | `/review-handbook` | review-guide | synthesize / md | 学习目标、知识地图、核心概念、例题讲解、易错点、自测题；`citationPolicy: none` |
| `open-book` | 开卷资料 | `/open-book` | review-guide | synthesize / html | 默认单文件离线 HTML（无 script/外链资源）；`formats: html/md/docx/pdf`（docx/pdf 走 Office，预检要求 office present；不支持 pptx）；参数 `questionTypes`、`toc`、`workDir`、`deliverablesDir`、`evidenceDir`；`citationPolicy: none`、`externalLinks: allow`（仅「延伸阅读」普通 http(s) URL，不计引用） |

**open-book 用户提示词**：原始提示词逐字归档在 `presets/open-book.yaml` 的 `prompt`（`promptSha256=2119bad7…b69f`）；`promptParameterized` 只把原提示词中的示例工作目录替换为 `{{workDir}}`，运行时再按需求目录替换。**原提示词中的 `D:\…\复习\_dsh` 只是用户本机示例，不是默认目录**；默认工作目录仍是 `_dsh`，用 `--set workDir=<相对路径>` 修改。`toc` 与 `--structure` 等价，同时给出且不一致会报 `CONFLICTING_FIELDS`。

### 七个算子

`understand`（理解）、`organize`（整理）、`induce`（归纳）、`refine`（完善）、`expand`（拓展）、`digest`（总结）、`explain`（讲解）。定义只选择/排序内置算子；`expand` 仅 `expand` 模式可用；`faithful-reconstruct` 可用 `[understand, organize, induce, refine]`，默认不含 `induce`（可显式 `--ops` 选入）；`review-guide` 可用 `[understand, organize, induce, digest, explain, refine]`，不允许 `expand`。

## 需求单

- 需求单由引擎在启动时生成：有效需求单写入 `requirements/<req-id>.json`，运行快照写入 `_dsh/runs/<req-id>/.workflow/requirement.json`，两者字节一致；同时快照流程定义、预设、rubric、模板与启动请求。
- `schemaVersion: 2`，`kind: materials-workflow/requirement`；字段包括 `id`、`title`、`workflow`、`preset`、`mode`、`operations`、`sources`、`deliverable`（`format`/`file`/`structure`/`minChars`/`minBytes`/`citationPolicy`）、`acceptance`（`A#` + 文本 + 验证方式）、`audience`、`language`、`depth`、`granularity`、`parameters`、`authority`、`directories`、`budget`、`template`、`rules`、`provenance`（每个字段的来源与证据）、`assumptions`、`revision`、时间戳等。
- **不要再手写 v1 需求 JSON 作为启动入参**：0.2.0 的入口是命令 flags / 权威 NL / 工具 `candidate`，需求字段校验、默认值、来源标注与冲突判定由引擎完成。旧 `requirements/*.json` 保留不动、不被覆盖；v1 需求只随 v1 运行快照/迁移读取。
- 完整 schema 见仓库 `docs/specs/v0.2.md` §3.2（不随 npm 包分发）；`templates/requirements/README.md` 说明示例已移除。运行 `preview` 或需求确认门时会展示需求单卡（字段、来源、默认值、假设、验收、预检告警）。

## 工具（9 个）

| 工具 | 谁可调用 | 作用 |
|---|---|---|
| `materials_start` | 任何会话（创建者成为 owner） | 预览/准入候选需求；命令路径按 `.intake` 请求、纯 NL 按权威话语；高置信才创建运行；返回需求单卡与下一步 |
| `materials_status` | 任何会话（只读） | 查看当前/指定 run：revision、`dataRevisions`、派生状态、阶段 briefing、`lastChecks`、`nextActions`、缺口/验证/证据；无活跃 run 时列 runs |
| `materials_submit` | 仅 owner | 提交当前阶段；`stage`、`expectedRevision`、`summary` 必填；闸门通过才推进；`publish` 仅重试发布 |
| `materials_approve` | 仅 owner，经真人通道 | 需求/计划/最终确认与重确认（`gate=change`）；固定选项精确映射；`final` 批准走单一发布事务；驳回按 `onReject` 停留/重开 |
| `materials_revise` | 仅 owner | 修订需求字段并写旧快照/`changeRecords`；关键字段修订触发重确认；不得新增来源或改目录 |
| `materials_resume` | 满足条件的非 owner/非 producer/非 verifier | 单次所有权交接；旧 owner 永久只读；`run` 必填；completed/cancelled 仅只读简报 |
| `materials_task` | owner / producer worker；verifier 拒绝 | 任务板：`create/reopen`（仅 owner、`plan` 或已批准 change 重确认后、verify 前）、`claim/heartbeat/complete/fail/release/status` |
| `materials_ledger` | owner / producer worker；verifier 拒绝 | 覆盖账本、主张、缺口、冲突、追踪矩阵：`summary/next/trace-get/check` 只读，`enumerate/mark/mark-bulk/gap-add/gap-resolve/gap-accept/conflict-resolve/conflict-sync/authority-sync` 写入 |
| `materials_verify` | `next/status` 任何会话；`claim/submit` 仅非 owner、非 producer 的独立会话 | 独立验证：认领 `VT-*`、提交结构化报告；`run` 必填；`claim` 成功即记为 verifier，之后不得写生产面 |

- 身份（owner/producer/verifier）来自宿主执行上下文，不能由参数指定。`run` 省略时对 `materials_status`/`materials_task`/`materials_ledger`/`materials_submit`/`materials_approve`/`materials_revise` 取「当前会话为 owner 的最近 active run」，否则 `NO_ACTIVE_RUN`；`materials_verify` 必须显式传 `run`。
- 参数由每个工具严格校验（未知键/类型/范围 → `{ok:false, code, message, hint?, details?, text}`）；`materials_approve` 的参数不含 `decision`/`answer`，模型只能发起真人提问。
- 角色约束由引擎强制（`NOT_RUN_OWNER`、`NOT_A_VERIFIER`、`VERIFIER_IS_PRODUCER`、`NOT_A_PRODUCER`、`TASK_BOARD_LOCKED`、`RUN_REQUIRED` 等）；verifier 对同 run 的 task/ledger/revise/submit/approve 一律拒绝。

## 确认门、重确认与审批

- 内置流程三道门：**需求确认**（需求单全字段/来源/默认值/假设/验收/来源清单/目录/预检告警）→ **计划确认**（WBS、验证方案、预算、缺口策略）→ **最终确认**（渲染后候选、追踪矩阵、缺口、未达成验收、独立验证、clean 结论；批准绑定候选/侧车/最终追踪/final-map/验证报告的 subjectHash）。
- 只有**人类 reject** 能按 `onReject` 重开（需求门 `stay`；计划门回到 `plan`；最终门回到 `draft`/`write`）；重开不删除历史批准/事件。
- 关键字段修订（`mode/operations/deliverable.format/structure/citationPolicy/acceptance/sources/authority/directories` 等）或新增不在已确认 `acceptKinds` 内的 `major/blocking` 缺口 → `reconfirm`；`materials_submit` 返回 `RECONFIRM_REQUIRED`，须由 `materials_approve(gate=change)` 通过；final 批准后 critical revise 会被拒绝（`INVALID_RUN_TRANSITION`）。
- 审批通道：`ctx.get('userQuestions')` 缺失、无 owning agent 或宿主取消/超时 → 不记录/状态不变（`APPROVAL_CHANNEL_UNAVAILABLE`/`HUMAN_ANSWER_EMPTY`）；自由文本仅作备注，不会被当作批准。
- **审批是宿主环境假设**：需要交互式会话中可回答的真人；纯无人值守运行会停在审批门。证据中 `humanApproval` 如实为 `approved/waived/none`，`--yes` 与 NL 高置信都不会跳过人工门。

## 工作区布局

```text
<工作区>/
  sources/                              # 来源（启动冻结；运行中改/增/删会被提交时哈希复核发现）
  requirements/<req-id>.json            # 引擎写出的有效需求单（v2）
  deliverables/<req-id>/<file>          # 最终交付物（只放成稿）
  evidence/<req-id>/                    # 独立证明包
    manifest.json                       # 证据清单/哈希/generatedFromRevision/dataRevisions/sealedAt
    report.md / report.html             # 由机器数据确定性生成的人读报告
    requirement-trace.json coverage.json claims.json sources.json conflicts.json gaps.json
    checks.json verification.json approvals.json board.json commands.json artifacts.json reproductions.json
  .dsh/materials/                       # 工作区自定义 workflows/ presets/ rubrics/ templates/
  _dsh/                                 # 默认引擎工作目录
    runs/<req-id>/
      .workflow/                        # state.json、requirement.json、definition.json、preset.json、
                                        # rubric.json、request.json、events.jsonl、idempotency.json、模板快照、锁…
      00_intake/                        # manifest.jsonl、requirement-card.md、toolchain.json
      extraction/                       # index.jsonl、<S###>/{meta.json,blocks.jsonl,normalized.md,images/}
      10_brief/ 15_outline/ 20_corpus/ 25_plan/ 30_draft/ 40_verify/ 50_final/
      ledger/ board/ units/             # 覆盖账本/缺口/冲突/权威、任务板、单元清单
    templates/                          # 工作区模板覆盖
    .intake/                            # 命令请求与幂等索引
    migrations/                         # v1→v2 迁移报告
  runs/<id>/                            # v0.1 旧运行：只读保留，不被 v0.2 修改
```

- 自定义定义搜索：工作区 `.dsh/materials/` > 用户 `~/.dsh/materials/` > bundle；内置 id 与命令名保留，不能同名覆盖；定义是 YAML（主）/JSON（接受），不允许任意 JS；无效定义不回退。
- 运行 id 即需求 id；同需求重跑用新 req-id（或 `--set reqId=<空闲 id>`），历史永不覆盖/自动删除。
- 目录契约：`sources.dirs` 不得与工作/交付/证据/`requirements/`/`.dsh/materials` 重叠或包含；工作、交付、证据三者互斥；`deliverables/` 只含交付物；完成时做清理检查。

## 证据、验证与复跑

- **确定性闸门**：每个检查声明 scope 与结构化证据；检查项为 0 默认失败（除显式允许空）；来源清单、提取索引、render 记录、final-map、clean、引用策略、追踪矩阵、任务完成等由引擎重算/校验。
- **覆盖账本**：流程声明 `file`/`section`/`slide`/`image`/`question` 单元与枚举规则；单元状态 `pending → used/cited/uncertain/failed/excluded`；`excluded` 需白名单理由与裁定者；`failed/uncertain` 不计已覆盖且必须关联缺口；只经 `materials_ledger` 修改，只推进 `dataRevisions.coverage`。
- **任务板**：持久 DAG（创建/认领/租约/心跳/完成/失败/释放/重开）；`outputContract` 校验产物；任何写动作立即把 actor 记入 `producerSessionIds`；计划确认后结构变更被锁（`TASK_BOARD_LOCKED`）；验证任务 `VT-*` 由引擎在 `verify` 阶段物化，只可经 `materials_verify` 认领/提交。
- **独立验证**：非 owner、非 producer 的独立子代理会话（同模型不同会话，**角色/会话隔离，不是进程隔离**）逐项给出 `pass/fail/uncertain/not-checked`、scope 与样本；关键项不得以 `not-checked` 通过；报告与 subject 哈希/任务/会话绑定，产物改变后旧报告失效并重开 VT；最终审批时人工复核。语义/位置判断属模型评审（`model-attested`），确定性哈希/覆盖/clean 由引擎重算。
- **证明包**：`evidence/<req-id>/` 每类证据带 provenance（`engine-verified`/`model-attested`/`human-attested`/`workflow-declared`）；`manifest.json` 覆盖全部证据文件哈希；完成披露（工具/CLI）列出交付物+sha256、报告路径、`acceptanceMet`、未达成验收、缺口、`humanApproval` 与验证摘要，不只说「completed」。
- **复跑**：`node bin/materials.mjs verify --run <id>`（重算确定性闸门，只读）与 `claim --run <id> --claim <C-id>`（锚点/引文/来源哈希/模式规则）；`evidence verify [--deep]` 浅校验/深复跑 claim+gate（validator 复跑当前未实现，报告中标注未执行；legacy 归档跳过深复跑）。`materials_verify` 的语义支持判断不由引擎证明。

## 提取、渲染与 clean

- **内置确定性提取**：md/txt（行区间锚点）、DOCX（OOXML 解包，`para.*`/`tbl.*`/`img.*`，拒绝 DTD/外部实体）、PPTX（页/文本/表格/图片/备注，`slide.N` 等锚点）；只产出 `ok/partial/failed`。PDF/HTML/OCR/图片由现有 DSH 技能/工具提取并按契约登记（`extractor` 记录工具与哈希）；未登记 = 未提取。
- **提取质量**：`partial`/`low_quality`/`doubtful`/`failed` 记入内部清单与缺口；受影响单元不得 `used/cited`（或按规则标 `uncertain`）；不把未提取/低质来源当已处理；可在修复后重新登记。
- **渲染适配器**：`builtin-md`、`builtin-html`（引擎确定性渲染，写候选/侧车/`render.json`/`final-map.json`）、`latex-pdf`（agent 写 `50_final/build/textbook.tex` 与 `final-map.json`，引擎复制模板/资产并调用 `xelatex`、写 `render.json`/侧车）、`office-docx`/`office-pptx`/`office-pdf`（agent 经 DSH Office 工具/技能写候选、`render-notes.json`、`final-map.json`；引擎校验并写 `render.json`/侧车）。`50_final/render.json` 永远由引擎生成。
- **模板**：内置默认模板 + 工作区 `<work>/templates/` 同名覆盖；启动时快照，运行期改动不影响本 run；模板变量白名单（`{{title}}`、`{{content}}`、`{{toc}}` 等），未知变量/违规报错；HTML 强制无 script/外链资源，模板按可信输入处理。
- **clean**：草稿内部标记 `[[mw:src/S001#slide.3]]`、`[[mw:claim/C001]]`；最终候选不得残留任何 `[[mw:…]]`（含 `.tex`）。`references` 转为 `[n]` + 参考文献；`none` 全部删除且不得有 `[n]`/参考文献节/来源锚点/来源文件名列表；`open-book` 仅「延伸阅读」普通 URL 允许。扫描对象为渲染后产物；无法得到文本（侧车空/提取失败）→ 失败。
- **预检**：`xelatex`+`ctex`/`xeCJK`+中文冒烟（`faithful-reconstruct` 的 PDF）与 Office 路线（`docx/pptx/pdf`）是**硬阻断**；`tesseract` 中文语言包、`pdftotext` 缺失是运行时警告 + 缺口，但**发布门禁要求真实中文 OCR E2E（`chi_sim`/`chi_tra`）与 Office/pdftotext 默认路径真实冒烟，不接受缺口流程替代**。当前发布环境：Tesseract 缺 `chi_sim`、无 LibreOffice/soffice、DSH Office 未实测、`pdftotext` 可执行存在（随 TeX Live 2026）但默认路径真实冒烟未完成、真实中文 LaTeX/三流程 E2E 未完成——详见 [ROADMAP.md](ROADMAP.md) 与规格 §9.6。

## 边界与已知限制

- **守卫 best-effort**：`write`/`edit`/`apply_patch`/`str_replace_editor` 受保护路径写入会被拦截；**shell/PowerShell/Bash、PTC `run_code`、MCP 工具、Office/技能内部、命令处理器不在守卫内**。提交时哈希重算、闸门与 `evidence verify` 是权威；被 shell 直接改写的状态文件无法完全防止。不要把 shell 权限交给不可信执行者。
- **素材按可信输入**：保留哈希、守卫、人工审批等完整性机制；**不承诺防御恶意素材、提示词注入或宏**。
- **独立验证**是角色/会话隔离而非进程隔离；同模型可能相关出错；报告如实标注 `independenceNote`，最终人工审批与质量 rubric 小样本评测（待运行）补充。
- **审批**需要交互式真人；`userQuestions` 是宿主环境假设，不是密码学身份证明。
- **范围**：无独立服务/端口/自定义 Web UI/Client 视图；不注册用户级技能；零遥测；无 `reference-review`；XLSX/CSV/音频/视频不是正式输入、不输出 XLSX；不做通用 BPM、双实现/双路生产、强制变异校准、数据化算子注册表、按角色模型路由。
- **v0.1 兼容**：`runs/` 只读保留；迁移显式、非破坏、幂等；迁移产物是只读历史归档、不重新验证；v1 `xlsx`/`txt` 仅归档不发布。
- **当前发布状态**：0.2.0 未发布 npm；发布门禁未通过；真实质量评测、真实中文 OCR、Office/pdftotext、三流程真实 E2E、干净 profile 安装冒烟等均未完成；CI/单测绿不等于发布就绪。最终以合并前 `release:gate` 与发布记录为准。
- **open-book 示例路径**：原提示词中的 `D:\…\_dsh` 只是原文示例，不是默认目录；默认 `_dsh`，`--set workDir` 可改。

## CLI 与开发验证

```text
node bin/materials.mjs runs [list] [--json] [--workspace <dir>]
node bin/materials.mjs status --run <runId> [--json] [--workspace <dir>]
node bin/materials.mjs verify --run <runId> [--gate <VG-id>] [--workspace <dir>]
node bin/materials.mjs claim --run <runId> --claim <C-id> [--workspace <dir>]
node bin/materials.mjs evidence verify --run <runId> [--deep] [--json] [--workspace <dir>]
node bin/materials.mjs migrate [--run <id>] [--dry-run] [--json] [--workspace <dir>]
node bin/materials.mjs definitions validate [--json] [--workspace <dir>]
```

- 退出码：`runs`/`status`/`migrate` 0 成功、2 用法/不可读/冲突；`verify` 0 全过、1 有检查失败、2 用法/不可读、3 与已提交检查漂移；`claim` 0 通过、1 锚点/引文/来源/模式失败、2 用法/缺失；`evidence verify` 0 通过、3 不匹配/篡改、2 不可读/用法；`definitions validate` 0 有效、1 有错误、2 用法。CLI 无 `run cancel`/`run reopen`/`evidence build --force`。
- 开发命令（包目录）：`npm test`、`npm run definitions:validate`、`npm run formal`、`npm run harness:nl`、`npm run harness:quality`、`npm run harness:tests`、`npm run harness:freeze`、`npm run release:gate`。真实工具 E2E 需 `MATERIALS_REAL_TOOLS=1` 且工具就绪；跳过不算通过。
- 测试只依赖 Node 内置模块并使用临时工作区与假工具替身；`npm test` 不访问网络、不调用真实 TeX/Tesseract/Office/Java。TLA+ 模型在 `formal/`，由 `npm run formal` 通过 WSL/JDK 运行 TLC。
- 当前验证状态：核心实现完成、验证 pending；入库的 `release-gate` 快照未通过，之后工作树仍有更新；**最终以合并前实际重跑 `release:gate` 与合并前进度/CI 为准**。不要将文档中的门禁描述当作已通过。

详细的需求追溯、实现证据与发布门禁见 [TRACEABILITY.md](TRACEABILITY.md)、[ROADMAP.md](ROADMAP.md)；规格与 ADR 在仓库 `docs/specs/`、`docs/adr/`（不随 npm 包分发）。
