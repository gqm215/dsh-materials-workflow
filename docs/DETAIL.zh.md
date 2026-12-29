# 资料工坊（Materials Workflow）

把收集来的粗素材整理成「某一份需求对应的成果文档」，并且让整个过程**可控制、可验证、可追溯**。它不是一段提示词：阶段状态机、产物哈希、闸门校验、证据账本和人工审批都由 Host 插件里的代码负责，Skill 只是可选说明。

## 它包含什么

- **Host 插件**：注册 `materials_start` / `materials_status` / `materials_submit` / `materials_approve` 四个工具，并注册一条文件工具守卫。
- **内置工作流定义** `materials-refine@1.0.0`：入库 → 理解 → 整理 → 规划 → 起草 → 独立评审 → 人工审批 → 交付。
- **专用 agent 预设** `materials`（显示名 Materials Workflow）：带文件、PowerShell/Bash、子代理、提问、Office 工具等，适合资料整理会话。
- **需求模板**：`templates/requirements/` 下的最小示例与课程手册示例。

## 开始使用

1. 在一个工作区里放入素材，例如 `sources/` 下的 PDF、DOCX、PPTX、Markdown 或网页存档。
2. 写一份需求 JSON，例如 `requirements/REQ-001.json`：

```json
{
  "id": "REQ-001",
  "title": "一页纸要点摘要",
  "audience": "项目组内部",
  "language": "zh-CN",
  "mode": "faithful",
  "operations": ["understand", "organize", "digest"],
  "sourcesDir": "sources",
  "deliverable": {
    "format": "md",
    "file": "50_final/deliverable.md",
    "structure": ["要点", "来源"],
    "minChars": 400
  }
}
```

3. 在选用了 **Materials Workflow** 预设的会话里直接说：  
   「用资料工坊把 `sources/` 按 `requirements/REQ-001.json` 整理成交付物」。  
   模型会先调用 `materials_start`，随后每个阶段按工具返回的阶段说明产出文件，并用 `materials_submit` 提交。没有选该预设的普通会话也能用这四个工具。

## 四个工具

| 工具 | 作用 |
|---|---|
| `materials_start {requirement, runId?}` | 校验需求；把 `sourcesDir` 下每个真实文件计算 SHA-256 写入 `00_intake/manifest.jsonl`；快照需求与工作流定义；创建运行并进入第一个工作阶段。 |
| `materials_status {run?}` | 返回当前阶段、必须产出的文件、阶段说明、上次失败闸门与下一步该调用的工具。不带 run 时选最近更新的活动运行。 |
| `materials_submit {run?, stage?, summary}` | 提交当前工作阶段。引擎检查声明产物存在且非空、计算哈希、运行全部校验（并始终复核来源未被改动）。全部通过才推进；否则停留在当前阶段并返回失败项。 |
| `materials_approve {run?}` | 只在审批阶段可用。工具通过宿主的提问通道直接询问真人，记录批准/驳回与备注；驳回则停留在审批阶段。 |

模型不需要（也不应该）手写 `runs/<id>/.workflow/` 下的状态文件。

## 阶段与闸门

| 阶段 | 产物（相对 `runs/<runId>/`） | 引擎校验 |
|---|---|---|
| `intake`（引擎自动） | `00_intake/manifest.jsonl` | 来源存在、哈希冻结、条目字段合法 |
| `understand` | `10_brief/brief.md` | 最少 180 个非空白字符；阶段说明要求覆盖受众/范围/算子/验收标准/待确认问题，关键歧义先用 `ask_user_question` |
| `organize` | `20_corpus/claims.jsonl`、`20_corpus/taxonomy.md` | 每行陈述字段合法、id 唯一、标签合法；`原文事实`/`跨源归纳` 必须有已登记来源 + 非空锚点；`外部补充` 必须带 URL（仅 expand 模式）或来源；`模型推断` 可无来源但必须标注；分类说明最少 150 字 |
| `plan` | `25_plan/plan.md` | 最少 150 字；阶段说明要求把每条验收标准映射到章节/算子 |
| `draft` | `30_draft/draft.md` | 字符数达需求的 `minChars`；`structure` 中每个名称都出现在正文；至少一个 `[S001 …]` 形式的引用且引用 id 必须已登记；无禁止模式（提示词/工具泄漏） |
| `review` | `40_review/report.json` | `verdict` 必须为 `pass`、`reviewer` 非空、`blockingDefects` 为空数组；阶段说明要求用全新子代理做独立评审 |
| `approval` | 无产物 | 必须由 `materials_approve` 发起真人提问并获批准 |
| `finalize` | 需求指定的最终文件（默认 `50_final/deliverable.<ext>`）、`50_final/VERIFY.md` | 最终文件存在且不小于 `minBytes`；`VERIFY.md` 最少 80 字；最终文件无禁止模式；完成后自动写 `50_final/VERIFICATION.json` 与 `.workflow/VERIFICATION.json` |

每次提交都会附加运行内置的 `manifest-integrity` 检查：当前 `sourcesDir` 的文件集合与哈希必须与入库清单一致；新增、删除或改动来源都会让提交失败。

## 需求字段

| 字段 | 说明 |
|---|---|
| `id` | 必填，`[A-Za-z0-9][A-Za-z0-9._-]{1,60}` |
| `title` | 必填 |
| `audience` / `language` | 可选，进入每阶段的上下文 |
| `mode` | `faithful`（默认，仅忠于来源）｜`synthesize`（允许跨源归纳）｜`expand`（允许外部补充） |
| `operations` | 从 `understand`、`organize`、`induce`、`refine`、`expand`、`digest`、`explain` 中选择；`expand` 算子只能用于 `expand` 模式。默认 `understand, organize, induce, digest, explain` |
| `sourcesDir` | 默认 `sources`，必须是工作区内相对路径 |
| `deliverable.format` | `md`（默认）｜`docx`｜`pptx`｜`xlsx`｜`pdf`｜`txt` |
| `deliverable.file` | 默认 `50_final/deliverable.<ext>`，必须以 `50_final/` 开头且扩展名与格式一致 |
| `deliverable.structure` | 可选字符串数组；起草阶段要求每个名称都出现在正文 |
| `deliverable.minChars` | 草稿最少非空白字符数，默认 600 |
| `deliverable.minBytes` | 最终文件最小字节数，默认 64 |
| `rules.forbiddenPatterns` | 可选字符串数组，覆盖默认的提示词泄漏模式 |

## 产物布局

```
<工作区>/
  sources/                              # 冻结输入，原样保留
  requirements/<name>.json              # 需求
  runs/<runId>/
    00_intake/manifest.jsonl            # 引擎生成：id、path、bytes、sha256
    10_brief/brief.md
    20_corpus/claims.jsonl
    20_corpus/taxonomy.md
    25_plan/plan.md
    30_draft/draft.md
    40_review/report.json
    50_final/…
    .workflow/state.json                # 引擎所有：阶段、尝试、产物哈希、检查结果
    .workflow/events.jsonl              # 追加式审计时间线
    .workflow/requirement.json          # 启动时快照
    .workflow/definition.json           # 启动时快照
    .workflow/VERIFICATION.json         # 完成时的机器可验证据
```

`claims.jsonl` 每行示例：

```json
{"id":"C001","text":"……","label":"原文事实","sources":[{"source":"S001","anchor":"p.12"}]}
```

## 可靠性边界

**由代码保证**

- 阶段只能按定义顺序推进；没有产物或闸门失败时状态不会前进。
- `sourcesDir` 在运行开始时冻结；每次提交重算哈希，篡改/新增/删除可被发现。
- 需求与流程定义的快照随运行保存，之后升级插件不影响进行中的运行。
- `write` / `edit` 文件工具不能写任何路径含 `.workflow` 的引擎文件；工作区已存在运行时也不能写默认 `sources/` 目录（守卫为 Host 级，覆盖本 profile 的所有会话）。
- 审批阶段直接调用宿主提问通道，把真人的选择记入账本；不会由模型自行宣布批准。

**不保证 / 已知限制**

- 终端工具（PowerShell/Bash）不受文件守卫限制，可以绕过写入 `.workflow` 或 `sources/`。来源改动会被哈希复核发现，但状态文件被手工改动无法完全阻止；不要把 shell 权限交给不可信的模型/用户。
- 独立评审依赖阶段说明约束模型去用全新子代理，引擎只能检查 `report.json` 的字段，无法证明评审进程的独立性。
- 审批需要交互式会话里有可回答的用户；在无人值守运行中到达审批阶段会失败或等待，这是有意设计。
- 不内置文档格式转换：docx/pptx/xlsx/pdf 的渲染由模型调用 DSH 的 Office 工具、技能或脚本完成。
- 0.1.0 只内置 `materials-refine` 一个工作流定义；需求与 `operations` 可选可调，新增流程需扩展 `workflows/` 与插件代码。配置与需求使用 JSON，不使用 YAML。
- 本版为 Host 工具 + 预设 + 文档，没有独立的 Web 管理页面。

## 开发与验证

在包目录运行 `node --test tests/engine.test.mjs`。测试只依赖 Node 内置模块，使用临时工作区驱动完整流程。安装到 profile 后可在新会话里用 `materials_start` 试运行 `templates/requirements/minimal.json`。
