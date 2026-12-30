# 从 0.1.0 升级到 0.2.0

本文适用于从 `dsh-materials-workflow` 0.1.0 升级到 0.2.0 的用户与维护者。0.2.0 把资料工坊从「一个流程定义 + 四个工具」扩展为「三套流程 + 七个预设 + 九个工具 + 命令/NL 入口 + 覆盖账本/任务板/独立验证 + 独立证明包」，并对工作区目录与状态 schema 做了不兼容调整；**旧的 0.1.0 运行不会被自动删除，也不会被改写**。

> **版本状态（2026-12-30）**：0.2.0 核心实现已完成，处于 **implemented / verification pending**；**尚未发布到 npm**，发布门禁尚未通过（真实质量评测、真实中文 OCR、Office/pdftotext 与三流程真实 E2E 等未完成）。在正式发布前请从仓库/本地 bundle 安装 0.2.0。最终验证结果以合并前进度/CI 与 `npm run release:gate` 为准。本文描述的是 0.2.0 代码实现的迁移语义；迁移与兼容的发布门禁记录（G7 等）仍待签署。

## 1. 先看结论

- **必须做的**：备份工作区 → 安装 0.2.0 → 用 `migrate --dry-run` 预览 → 正式 `migrate`（仅当你想把旧运行带入 v2 只读归档）→ 验证。不迁移也能继续读旧运行（只读），旧数据不会丢。
- **不会自动发生的**：自动迁移、自动删除 `runs/`、把旧运行改写为可继续推进的 v2 运行、重新验证 v1 历史证据。
- **不兼容点**：`engine.js` 模块 API 移除、工具入参与数量变化、需求单改为引擎生成、`runs/` 改为 `_dsh/runs/`、交付物移到 `deliverables/`、证据改为 `evidence/` 证明包、草稿引用语法变化。详见 §2。
- **回滚**：保留 0.1.0 安装与 `runs/` 原文即可回退；v0.2 的 `_dsh/`、`deliverables/`、`evidence/` 不会被自动清理。

## 2. 变更摘要

### 2.1 目录与数据归属

| 项 | 0.1.0 | 0.2.0 |
|---|---|---|
| 运行目录 | `runs/<runId>/`（`runId` 可与需求 id 不同） | `_dsh/runs/<req-id>/`（默认工作目录 `_dsh/`；`runId == req-id`；可用 `--set workDir` 覆盖工作目录） |
| 最终交付物 | `runs/<id>/50_final/deliverable.*`，与 VERIFY/VERIFICATION 混在一起 | `deliverables/<req-id>/<file>`，只放成稿；`50_final/` 仅运行内暂存与候选 |
| 证据 | `50_final/VERIFICATION.json` + 模型写 `VERIFY.md` | 独立 `evidence/<req-id>/` 证明包：`manifest.json`、机器 JSON、确定性生成的 `report.md`/`report.html`；`VERIFY.md` 废弃 |
| 需求单 | 用户手写 `requirements/REQ-xxx.json`，作为 `materials_start` 入参 | 引擎写 `requirements/<req-id>.json`（有效需求单，含 `schemaVersion:2`、`provenance`、`acceptance`、`directories`、`budget` 等）并快照到 `_dsh/runs/<req-id>/.workflow/requirement.json`（与工作区需求单字节一致）；已存在的需求文件永不被覆盖 |
| 命令/请求审计 | 无 | `_dsh/.intake/<requestId>.json`、`_dsh/.intake/idempotency/` |
| 迁移报告 | 无 | `_dsh/migrations/<ts>-<targetId>.json` 与 `_dsh/runs/<targetId>/migration.json` |
| 旧运行 | `runs/` | `runs/` 原样保留、只读兼容；v2 不修改其中任何文件 |

补充：

- `requirements/` 归引擎所有：只存放 v0.2 有效需求单；目录里已有的 v0.1 手写需求文件或其它文件不被覆盖/删除；新 req-id 分配时避开 `runs/`、`requirements/`、`deliverables/`、`evidence/` 中已被占用的名字。
- `.dsh/materials/`（工作区自定义工作流/预设/rubric/模板定义）与 `~/.dsh/materials/`（用户定义）是另一个概念，不要与 `_dsh/`（运行工作目录）或 `requirements/` 混淆。
- 完成检查要求 `deliverables/<req-id>/` 只含交付物；缺口、未达成验收、证明报告都在 `evidence/<req-id>/`，不进入成稿。

### 2.2 运行状态 schema：v1 → v2

v1 的 `runs/<id>/.workflow/state.json` 是 `schemaVersion: 1` 的阶段机状态；v2 的 `_dsh/runs/<req-id>/.workflow/state.json` 是 `schemaVersion: 2` 的控制面文档，主要新增/变化：

- 标识：`kind`、`runId`、`requirementId`（`runId == requirementId`）、`workflow`/`preset` 对象与快照。
- 版本与并发：`revision`（控制面 CAS）、`dataRevisions`（`coverage` / `board` / `evidence` 等数据面单独计数；账本/任务板/证据写入不推进 `state.revision`）、`hashes`（需求/清单/模板/rubric 等哈希）、`budget`。
- 确认与审批：`confirmations`（requirement/plan/final 的 `pending/confirmed/invalidated/waived`）、`reconfirm`（关键修订/重大缺口触发的重确认）、`changeRecords`、`approvalRecords`（含 `APR-*`、`subjects`/`subjectHash`、`via`、`rawAnswer`）。
- 生命周期：`ownerSessionId`、`ownershipHistory`、`actors`、`migratedFrom`、`outcome`、`startRequest`；`status` 为运行状态，`currentStageIndex` + `stages[]` 仍为固定顺序阶段。
- 阶段与产物：v2 的阶段为 `intake`、`confirm-requirement`、`extract`/`extract-outline`、`corpus`、`plan`、`confirm-plan`、`draft`/`write`、`render`、`verify`、`approval`、`publish`（具体随流程而定）；v1 的 `understand/organize/review/finalize` 等阶段名不再使用。
- 快照：`.workflow/` 下除 `state.json` 外，还有 `requirement.json`、`definition.json`、`preset.json`、`rubric.json`、`request.json`、`events.jsonl`、`idempotency.json`、锁目录等。

**不要手工编辑 `.workflow/**` 或其它引擎文件**。模型/用户只通过工具与 CLI 操作；提交时引擎会重算哈希并复核闸门与证据，手工改动会被发现（但 shell 写入无法被文件守卫完全阻止，见 §6）。

### 2.3 工具参数与行为变化

| 0.1.0 | 0.2.0 |
|---|---|
| 4 个工具：`materials_start`、`materials_status`、`materials_submit`、`materials_approve` | 9 个工具：增加 `materials_revise`、`materials_resume`、`materials_task`、`materials_ledger`、`materials_verify` |
| `materials_start {requirement, runId?}`：直接接收需求 JSON 并创建运行 | 改为入口准入：`materials_start {commandRequestId?, candidate?, provenance?, answers?, source?}`；命令路径由 `.intake/<requestId>.json` 驱动，纯 NL 由 Host 注入的权威用户话语 + 规则判定；高置信才创建运行，否则 `preview`/`needs_input`；需求单由引擎生成，不再手写传入 |
| `materials_status {run?}` | `materials_status {run?, detail?}`：返回 `revision`、`dataRevisions`、派生状态、当前阶段 briefing、`lastChecks`、`nextActions`、缺口/验证/证据状态；无活跃 run 时列全部 run（含 v1 legacy/unreadable） |
| `materials_submit {run?, stage?, summary}`（`stage` 可选） | `materials_submit {run?, stage, expectedRevision, summary, requestId?}`：`stage` 与 `expectedRevision` 必填；`publish` 阶段只用于重试引擎发布；CAS 不一致返回 `STALE_STATE` 且无副作用 |
| `materials_approve {run?}` | `materials_approve {run?, stage?, expectedRevision, requestId?}`：`expectedRevision` 必填；经宿主 `userQuestions` 向真人提问，仅按固定选项精确 id/label 判定；驳回按 `onReject` 停留/重开；`final` 批准只有一个发布事务；参数不含 `decision`/`answer` |
| 无 | `materials_revise`：需求修订（写旧快照与 `changeRecords`，关键字段触发重确认；不得新增来源/改目录） |
| 无 | `materials_resume`：单次所有权交接（旧 owner 永久只读；`run` 必填） |
| 无 | `materials_task`：持久任务板（DAG、认领/租约/心跳、产出契约、`plan` 阶段 owner 建/改 WBS；verifier 不可用） |
| 无 | `materials_ledger`：覆盖账本、主张、缺口、冲突、追踪矩阵（只推进 `dataRevisions.coverage`） |
| 无 | `materials_verify`：独立验证（`run` 必填；非 owner/非 producer 的会话认领并提交结构化报告；verifier 不可做生产写） |

- 所有工具的身份（owner/producer/verifier）来自宿主执行上下文，**不能由模型/参数指定**；`run` 省略时取当前会话为 owner 的最近 active run（`materials_verify` 必须显式传 `run`）。
- 输出统一为 `{ok, code?, message?, hint?, details?, text, structured?}`；中文 `text` 供模型/用户阅读，`structured` 为 JSON 投影。
- 完整工具表与角色规则见 [docs/DETAIL.zh.md](DETAIL.zh.md) 与规格 §5.10。

### 2.4 命令与自然语言入口

- 新增 `/materials <preset|workflow> [flags] [NL]` 兜底，以及 9 个内置保留命令：`/general-refine`、`/digest-card`、`/research-report`、`/expand-brief`、`/faithful-reconstruct`、`/ppt2book`、`/review-guide`、`/review-handbook`、`/open-book`。预设中文名是显示名，不是命令名。
- 语法：`/xxx [--flag value …] [--set key=value …] [--] 自然语言…`。命令名之后只解析开头的 flags；遇到第一个非 flag token（或 `--`）起，剩余整段原文作为 NL。
- 正式 flags：`--mode`、`--ops`、`--format`、`--structure`、`--sources`、`--accept`、`--audience`、`--language`、`--min-chars`、`--yes`、`--set`、`--help`、`--`。列表按逗号切分（`\,` 转义字面逗号）；未知/重复 flag、重复 `--set` 键、缺值、非法枚举/整数均报错。
- `--yes` 只表示同意**创建运行**，不跳过需求确认门、计划确认门、最终审批或重确认；不带 `--yes` 只校验并回显需求单预览（不写工作区）。带 NL 时即使有 `--yes` 也要由引擎规则判定是否高置信，不满足则 `needs_input`/`preview`，不创建运行。
- 命令处理器不直接创建 run：`--yes` 写 `_dsh/.intake/<requestId>.json` 并以完整用户消息唤醒 agent，由 `materials_start({commandRequestId})` 幂等创建/重放；重复同一命令返回原 run。唤醒失败不创建 run。
- 纯自然语言（不是命令）：模型只抽取 `candidate`/`provenance`，是否启动由引擎规则决定；`userUtterance`/`answers[].quote` 不再由模型自证，引擎从 Host 会话日志读取最近一条真实用户消息（命令路径为 `nlPrompt`）。读不到权威话语时纯 NL 只能 `preview`/`needs_input`，不能启动；此时请用命令路径或带 `--yes` 的命令。
- 旧版读取 `requirements/REQ-xxx.json` 作为入参的方式在 0.2.0 不再是启动入口；旧需求文件本身保留不动，只随对应 v1 运行快照/迁移读取。
- 命令帮助：裸 `/materials`、`/materials --help`、`/xxx --help`；定义诊断用 `node bin/materials.mjs definitions validate`（或 `/materials --help`）。

### 2.5 预设与工作流：统一的数据化模型

- 0.1.0 的 `workflows/materials.json`（`materials-refine@1.0.0`）与 `engine.js` 在 0.2.0 **已删除**，v1 定义不加载；旧运行若需要定义快照，只随迁移归档保留。
- 0.2.0 用 YAML（主）/JSON（接受）数据定义：`workflows/*.yaml`（3 个：`general-refine`、`faithful-reconstruct`、`review-guide`）、`presets/*.yaml`（7 个：`digest-card`、`research-report`、`expand-brief`、`custom-template`、`ppt2book`、`review-handbook`、`open-book`）、`rubrics/base-v1.yaml` + 预设 `rubricOverrides`、`templates/*`。定义中不允许任意 JS。
- 预设统一绑定 workflow、默认值（mode/ops/format/structure/minChars/…）、`parameters`（供 `--set`）、模板、rubric、`externalLinks` 等；命令名由定义声明。
- 搜索优先级：工作区 `.dsh/materials/` > 用户 `~/.dsh/materials/` > bundle 内置；同 `(kind,id)` 高层整体覆盖低层（无深合并）。**内置 workflow/preset/rubric id 与内置命令名保留**，自定义定义不得同名覆盖（用新 id/新命令名）；无效定义不回退。
- agent 预设行（`preset-materials`）显示名改为中文「资料工坊」，`modelSelection:false`（所有角色与子代理统一继承主会话模型，不做按角色模型路由）。
- open-book 预设归档了用户原始提示词（`prompt` 逐字，`promptSha256=2119bad7…b69f`）与参数化版本（`promptParameterized`）；**原提示词中的 `D:\…\复习\_dsh` 只是用户本机示例路径，不是默认目录**；运行时 `{{workDir}}` 替换为需求工作目录（默认 `_dsh`，`--set workDir=…` 可改）。

### 2.6 草稿引用、证据与 clean 口径

- 草稿引用语法：v1 的 `[S001 · p.3]` **不再合法**；v2 草稿使用 `[[mw:src/S001#slide.3]]`、`[[mw:claim/C001]]`。最终渲染时 `references` 转成正常 `[n]` 引用与参考文献，`none` 则删除；候选/成稿中不得残留任何 `[[mw:…]]`（`.tex` 也不例外）。
- clean 闸门扫描**渲染后的成品**：md 直读、html 可见文本+资源、docx/pptx 解包文本、pdf 侧车；faithful-reconstruct 另扫 `.tex` 源。禁止内部状态/等级标签、旧锚点、`claims.jsonl`、`materials_*` 工具名、claim id 等（按语法，不做普通词一刀切）。
- 缺口、未达成验收、提取失败/低质只在内部账本、`evidence/` 与完成披露中呈现；成稿保持干净。v1 的 `VERIFY.md`/`VERIFICATION.json` 不再生成。

### 2.7 守卫口径

- v0.2 的 `ctx.tools.guard` 仍是 **best-effort 写守卫**，拦截 `write`、`edit`、`apply_patch`、`str_replace_editor` 对受保护路径的写入（`.workflow/**`、`00_intake`/`units`/`board`/`ledger`、`evidence/**`、`requirements/**`、`deliverables/**`、运行中的 `sources/`、`50_final` 引擎文件等；`render` 阶段按适配器放行特定候选/构建/映射文件）。它**不覆盖** shell/PowerShell/Bash、PTC `run_code`、MCP 工具、Office/技能内部与命令处理器。
- 权威保护是**提交时重算哈希 + 闸门 + 证据复核**：来源清单在启动时冻结，后续改/增/删来源会被 `manifest-integrity` 发现并使提交失败；发布前重新核对候选哈希；`evidence verify` 可复核证明包完整性。被 shell 直接改写的状态文件无法完全防止，详见 [SECURITY.md](../SECURITY.md)。

## 3. 升级步骤

> 以下命令中的 `<包目录>` 指 0.2.0 包所在目录（如 `D:\AI_Lab\dsh\plugins\dsh-materials-workflow`），`<工作区>` 指你的资料工作区。`bin/materials.mjs` 是 Node 脚本；`package.json` 未声明全局 `materials` 可执行命令，因此统一用 `node <包目录>\bin\materials.mjs …` 调用（在包目录内可简写为 `node bin/materials.mjs …`）。

### 步骤 0：准备

- 需要 Node.js ≥ 24、DSH 0.4.x（以 0.4.0-rc.1 为基线；真实桌面安装冒烟仍是发布前待完成项）。
- **停止使用 0.1.0 对要迁移的工作区写入**（不要同时让旧会话继续跑该工作区的 run）；迁移以开始时的 v1 快照为准。
- 记录当前 0.1.0 插件版本/安装位置与工作区路径。

### 步骤 1：备份

至少备份以下内容（可以整目录复制到工作区之外）：

```powershell
$ws = "D:\path\to\your-workspace"
$backup = "D:\path\to\backup-$(Get-Date -Format yyyyMMdd-HHmm)"
New-Item -ItemType Directory -Force -Path $backup | Out-Null
Copy-Item -Recurse "$ws\runs" "$backup\runs" -ErrorAction SilentlyContinue
Copy-Item -Recurse "$ws\requirements" "$backup\requirements" -ErrorAction SilentlyContinue
Copy-Item -Recurse "$ws\sources" "$backup\sources" -ErrorAction SilentlyContinue
```

不要删除或改写旧 `runs/`；如果工作区里已有 `_dsh/`、`deliverables/`、`evidence/`，一并备份。另存 0.1.0 的安装包/插件目录，便于回滚（§8）。

### 步骤 2：安装 0.2.0

- **当前开发版（本地 bundle）**：
  1. 在包目录安装运行时依赖：`cd <包目录>; npm install --omit=dev`（唯一第三方依赖 `yaml`）。
  2. 在 DSH 中用 `plugin_manager` 的 `install_bundle` 安装本地包目录绝对路径；或在 Web 的 **Plugins → Add plugin** 选择本地目录。
  3. 安装后确认 `list_plugins` 中出现 `materials-workflow` 与 `preset-materials`；新开会话可选 **资料工坊** 预设。
- **npm 安装**：0.2.0 当前**尚未发布 npm**；发布完成后按所用 DSH 版本支持的方式安装 `dsh-materials-workflow@0.2.0`（例如通过 `plugin_manager` 指定包名/版本）。不要在未发布时尝试 `npm install dsh-materials-workflow@0.2.0` 并期望成功。

### 步骤 3：预检（不写任何文件）

```powershell
node <包目录>\bin\materials.mjs migrate --dry-run --workspace <工作区>
# 机器可读：
node <包目录>\bin\materials.mjs migrate --dry-run --json --workspace <工作区>
```

先看 `runs` 列表中旧运行是否被识别为 `LEGACY(v1,只读)`，再看 dry-run 报告：

- `PLAN …`：将被迁移到的目标 id（通常就是原 run id；不合法或已被占用时用 `<sanitized>-legacy`）。
- `SKIP …`：此前已迁移且完整，本次跳过。
- `CONFLICT …` / `UNREADABLE …`：目标 id 被占用/源不可读，退出码 2；不会覆盖任何既有数据。
- dry-run **不写任何文件**：不获取迁移锁、不创建 `_dsh/`、不发布交付物、不改 `runs/`。

检查计划中的 `unsupported`（例如 `DELIVERABLE_FORMAT_UNSUPPORTED`、`DELIVERABLE_MISSING`、`DELIVERABLE_OUTSIDE_50_FINAL`、`DELIVERABLE_EMPTY`）：这些项会让 v1 交付物**只归档、不发布**，属于预期语义，不是失败。

### 步骤 4：正式迁移（显式、非自动）

```powershell
# 迁移工作区内所有 v1 run：
node <包目录>\bin\materials.mjs migrate --workspace <工作区>
# 只迁移某个 run：
node <包目录>\bin\materials.mjs migrate --run <v1-run-id> --workspace <工作区>
# 也可加 --json 输出完整报告
```

退出码：`0` 成功（含跳过/部分项 unsupported）；`2` 存在冲突或不可读（其余可迁移项仍会按报告处理，冲突项不覆盖）。迁移是**非破坏、幂等、可中断重跑**的：中途失败后重跑同一命令即可；已完整迁移的目标会跳过；staging 孤儿会被清理；若目标 run 已迁移但源 v1 state 哈希发生变化，会记为 `MIGRATION_SOURCE_CHANGED` 冲突而不是覆盖，请人工审查。

迁移会为每个 v1 run：

1. 在 `_dsh/runs/<targetId>/` 建立只读 v2 归档（`state.schemaVersion:2`、`readOnly:true`、`ownerSessionId:null`、`migratedFrom:{runId,stateSha256,requirementSha256,legacyPath,migratedAt}`；保留原 v1 阶段快照、`legacy-state.v1.json`、`legacy-verification.json`、需求/定义快照）。已完成的 v1 run 映射为 `status:'completed'`（交付物保留记录）；未完成的映射为 `status:'cancelled'`、`cancelReason:'migrated-from-v1'`，**不能继续推进**。
2. 若 v1 已完成、交付物格式属 `md/docx/pptx/pdf/html`、位于 `50_final/` 下、非空且 `deliverables/<targetId>/` 空闲：把它复制到 `deliverables/<targetId>/<basename>`；否则不发布，并在迁移报告与 legacy 证据中说明（v1 `xlsx`/`txt` 仅归档）。
3. 写 `requirements/<targetId>.json`（v2 **legacy 需求**：`migrated:true`、`acceptance:[]`，不能用于启动新 run；命名避开已有文件，不覆盖）。
4. 写 `evidence/<targetId>/` legacy 证明包：`manifest.json` 的 `status:'legacy'`，`report.md` 顶部有醒目声明 **「v0.1 迁移归档：未经 v0.2 独立验证，无覆盖账本/RTM/claims 校验；仅为历史记录」**；旧 `VERIFICATION.json` 放进 `evidence/<targetId>/legacy/`（不覆盖）。`humanApproval` 取 v1 审批记录或 `none`，`acceptance: []`，`verification.legacy: true`。
5. 写迁移报告 `_dsh/migrations/<ts>-<targetId>.json` 与 `_dsh/runs/<targetId>/migration.json`；`unsupported`/`unknownFields` 逐项列出。未知字段保留在原始副本中，不静默丢弃。

`runs/` 下的 v1 文件在迁移前后**逐字节不变**。

### 步骤 5：验证

```powershell
# 1) 查看 v2 与 legacy/unreadable 运行（只读）
node <包目录>\bin\materials.mjs runs --workspace <工作区>
# 2) 查看某个 run（v1 仍显示只读视图；v2 归档显示已迁移状态）
node <包目录>\bin\materials.mjs status --run <runId> --workspace <工作区>
# 3) 校验 legacy 证明包（浅校验；按哈希核对归档文件）
node <包目录>\bin\materials.mjs evidence verify --run <targetId> --workspace <工作区>
# 4) 定义与模板有效
node <包目录>\bin\materials.mjs definitions validate --workspace <工作区>
```

- `evidence verify` 对 legacy 归档按哈希校验清单/报告，校验失败退出码 3；`--deep` 对 legacy 归档**跳过 claim/gate 复跑**（输出带 `deep-skipped(legacy)`），因为 v1 没有 v2 的账本/主张校验数据。这不代表归档经过了 v0.2 独立验证。
- 迁移后的归档用于**查阅历史**，不是可继续执行的 v2 运行；新工作请用 0.2.0 的命令/NL 发起新 run（新 req-id）。
- 未迁移的 v1 run 仍可只读：`runs`/`status` 可看，写操作（`materials_submit`/`approve`/`revise`/`task`/`ledger`/`verify` 等）会被拒绝（`LEGACY_RUN_READ_ONLY`）并提示迁移。

## 4. v1 只读兼容与迁移语义（细节）

- **只读识别**：`runs/<id>/.workflow/state.json` 且 `schemaVersion === 1` → `legacy:true`；`runs`/`status` 合并列出 v2 与 v1；无法读取的目录列为 `unreadable` 并带原因。v1 不按 v2 语义解释。
- **写保护**：v1 运行上的所有写操作被拒绝且不产生副作用；v1 的 `VERIFY.md`、`VERIFICATION.json`、交付物、需求快照保持在 `runs/<id>/` 原位。
- **非破坏**：`migrate` 不删除、不改写 `runs/`；不覆盖已有 `_dsh/runs/<target>`、`requirements/<target>.json`、`deliverables/<target>/`、`evidence/<target>/`；目标冲突时报告 `MIGRATION_CONFLICT`，继续处理其它 run。
- **幂等与中断恢复**：已迁移且校验完整 → skip；迁移在 staging（`_dsh/runs/.tmp-migrate-*`）中进行后原子改名；中断后重跑可继续/清理孤儿；源 state 哈希变化 → 冲突报告而非覆盖。`_dsh/.migrate.lock` 串行化迁移。
- **不支持项逐项报告**：不支持的交付物格式（xlsx/txt/未知）、交付物缺失/为空/不在 `50_final`、v1 state/需求/定义不可读、未知字段等都会出现在报告与 legacy 证据中；不会删除字段或悄悄丢弃。
- **xlsx/txt 仅归档**：v0.2 输出格式只有 `md/docx/pptx/pdf/html`；v1 `xlsx`/`txt` 交付物不会复制到 `deliverables/`，只在 `_dsh/runs/<target>/` 归档并记 `deliverableNotPublished` / `DELIVERABLE_FORMAT_UNSUPPORTED`。非 completed 的 v1 run 没有可发布交付物，不发布。
- **不自动迁移**：升级后旧 run 仍按只读 legacy 展示；只有显式 `migrate` 才创建 v2 归档。
- **v1 自定义 `forbiddenPatterns` 等字段**：保留在 v1 归档的 `legacy-state.v1.json`/需求快照中；v2 legacy 需求不是可执行需求单，不参与 v2 clean 闸门；报告如实标注未重验。
- **不重新验证**：legacy 证明包只做哈希完整性校验，不声称通过 v0.2 独立验证、覆盖账本、RTM 或 claims 校验。

## 5. 保留旧运行与导出旧证据

- 旧运行：`runs/<id>/` 原样保留；迁移后 `_dsh/runs/<targetId>/` 有只读归档副本；`evidence/<targetId>/` 有 legacy 证明包；`deliverables/<targetId>/` 仅在支持格式且可发布时有交付物副本。三处并存，不互相覆盖。
- 导出：直接复制 `runs/<id>/50_final/` 下的旧交付物与 `VERIFICATION.json`/`VERIFY.md` 即可；迁移后也可用 `evidence/<targetId>/report.md|report.html` 作为人读归档说明（顶部带「v0.1 迁移归档」声明）。
- 旧 `requirements/*.json` 不删除、不改写；它们不是 v2 有效需求单，`requirements/` 中与 v2 同名的文件不会被覆盖。

## 6. 已知限制与未完成项

**迁移/兼容本身的限制**

- v1 归档是只读历史记录：不能继续推进、不能重跑 v2 闸门、不产生 v2 覆盖账本/RTM/claims 校验；legacy 证据未经过 v0.2 独立验证。
- v1 `xlsx`/`txt` 交付物不发布到 `deliverables/`；只归档并在报告中披露。
- 迁移期间若 v1 进程继续写同一工作区，归档以复制时的快照为准（报告记录源 state 哈希与迁移时间），不保证与并发旧写入一致；请在迁移前停止旧使用。
- 未知/新增字段不会进入可执行 v2 语义，只保留在原始副本并在报告中列出；若需要继续使用，请人工迁移到 v2 需求/定义。
- 旧版需求 `deliverable.file` 若不在 `50_final/` 下、或交付物为空/缺失，不会发布，只归档。
- 0.2.0 不提供 `run cancel`/`run reopen`/`evidence build --force`；不要期待旧运行被「恢复执行」。
- 迁移报告/归档的目标 id 可能与原 run id 不同（原 id 不合法或已被占用时加 `-legacy` 后缀）；请以报告中的 `targetId` 为准。

**发布级未完成门禁（截至 2026-12-30，详见 [ROADMAP.md](ROADMAP.md)）**

- 0.2.0 **未发布 npm**；发布门禁尚未通过；`harness/results/v0.2.0/release-gate.json` 的入库快照未通过，且其后工作树仍有更新，**最终以合并前重跑 `release:gate` 为准**。
- 真实模型驱动的质量 rubric 评测与人工评分/签署未完成（当前没有可用的 `quality.json`）。
- 真实中文 OCR E2E（`chi_sim`/`chi_tra`）未完成；当前环境记录缺失 `chi_sim`；真实 Office 默认路径、`pdftotext` 冒烟与三流程真实 E2E 未完成。
- 干净 DSH 0.4.0-rc.1 profile 的安装冒烟（工具/命令/预设/审批/驳回/发布 + A1–A10 探针）未完成；迁移手工记录（G7）待签署；证明包样例 `evidence verify --deep`（G8）与打包白名单校验（G10）待重跑确认。
- 因此本文的迁移语义虽已实现并有确定性测试（`tests/unit/mig-*`），其**发布门禁证据仍为 pending**；不要将单测通过表述为发布已验证。

## 7. 回滚

- **为什么可以回滚**：v0.2 不删除、不改写 `runs/`；v0.2 新增的 `_dsh/`、`deliverables/`、`evidence/`、`requirements/<req-id>.json` 都是新增数据，不覆盖旧需求文件。
- **回滚步骤**：
  1. 停止 0.2.0 会话；保留 0.2.0 的 `_dsh/`、`deliverables/`、`evidence/`、`requirements/`（不要删除，便于后续恢复/审查）。
  2. 卸载/禁用 0.2.0 的 bundle（`plugin_manager` 移除或禁用 `materials-workflow` / `preset-materials`），重新安装/启用 0.1.0（本地旧包或 0.1.0 npm 版本，若仍可用）。
  3. 0.1.0 继续读取原 `runs/` 与旧 `requirements/`；v2 归档不影响它。
- **注意**：0.1.0 不能读取 `_dsh/runs/` 下的 v2 运行，也不会把迁移后的交付物当成自己的运行；回滚后若要继续旧工作，使用原 `runs/`。迁移报告可保留在 `_dsh/migrations/` 供人工处理；不要自动删除任何用户数据。
- 迁移失败时：`runs/` 与已完成的 `_dsh/runs/<target>/` 都保留；按报告人工处理冲突/不支持项，不自动清理。
- 若发现严重问题：npm 发布后可按发布流程弃用/撤回 0.2.0 并恢复 0.1.0 安装说明；v2 证据/交付物不受影响（历史保留）。当前尚未发布 npm。

## 8. 相关文档

- [README.md](../README.md)：安装、命令、预设、工具、限制、开发验证命令
- [docs/DETAIL.zh.md](DETAIL.zh.md) / [docs/DETAIL.md](DETAIL.md)：v0.2 用法与边界
- [docs/ROADMAP.md](ROADMAP.md)：发布门禁与当前验证状态
- [docs/TRACEABILITY.md](TRACEABILITY.md)：99 条 REQ 的实现证据与验证状态分层
- [docs/specs/v0.2.md](specs/v0.2.md) §4.9 / §11.3 / §12：迁移与发布规格（仓库内）
- [SECURITY.md](../SECURITY.md)：支持版本、守卫与信任边界
