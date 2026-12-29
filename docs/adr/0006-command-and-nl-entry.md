# ADR-0006: 命令与自然语言入口（rev4：权威话语接地、否定/多值处理与幂等唤醒）

- Status: Accepted
- Date: 2026-12-30
- Note: Accepted by lead in PR-00 (2026-12-30) per spec v0.2.0 rev4; **rev4** 同步规格审查 B-01/B-08、RB-1、MF-6 与 C-07。

## Context

入口有两条：斜杠命令（确定性、可零 token）与自然语言（模型抽取）。必须明确谁解析、谁判定「能否启动」、谁负责唤醒，并防止模型伪造用户同意或绕过 `--yes`。v0.1 依赖模型自报置信度与正则审批，不可靠。rev2 的 NL 规则仍让模型自传 `userUtterance`/`answers[].quote`，只校验 quote 是「模型自称的用户文本」子串而不校验字段值可由 quote 推出，且允许 `followup` 失败时静默降级——审查 B-01/B-08 指出这未真正接地。

## Decision

- **两路径共用 `materials_start`，但权威用户文本由 Host 注入（B-01）**：
  - 命令路径：handler 按 EBNF 解析前缀 flags/`--set`（首个非 flag token 起整段为 NL），**不直接创建 run**；写 `_dsh/.intake/<requestId>.json`（`flags`/`yes`/`nlPrompt` 为权威；`requestId = sha256(ownerSessionId|command|canonical(flags)|nlPrompt??'')` 为稳定幂等键），再 `agent.followup(完整四字段 UserMessage)` 唤醒；模型凭 `commandRequestId` 调 `materials_start`。纯 flags + `--yes` 同样写请求并唤醒；引擎在 `materials_start` 内**不做 NL 抽取**，按 flags+预设+预检确定性创建/重放 run。
  - 纯 NL 路径：模型直接调 `materials_start({source:'nl', candidate, provenance})`；**Host 适配器从 DSH 会话日志取本次工具调用前最近一条真实 user 消息文本**（跳过带 `<!--materials:wake-->` 的合成唤醒消息）作为 `authoritativeUtterance` 注入引擎。模型传入的 `userUtterance`、`answers[].quote` **一律不作为高置信依据**（仅记 `modelSaid`）。
  - **无权威文本（headless/API/测试替身）→ 纯 NL 不得直接启动**：只返回 `preview`/`needs_input`（`authority:'unavailable'`）；命令路径用 `nlPrompt` 权威，不受影响；pure flags 路径不依赖权威消息。
- **`--yes` 只同意创建 run**，绝不跳过需求/计划/最终审批或重确认。命令路径无 `--yes` 只返回预览、不写工作区（NL 预览仅写 `.intake` 请求，不建 run），之后须重新发送带 `--yes` 的命令。纯 NL 在权威文本存在且高置信时创建 run（用户自然语言提出即视为同意创建），随后立即进入需求确认门；若 NL 文本命中未消费 `yes:false` 请求的 `nlPrompt`，引擎强制只预览。
- **规则化高置信（两层接地，不读模型 confidence/conflicts）**：`assessCandidate` 是纯函数。关键字段须来自 flag/preset/权威回答/已接地 NL；NL/回答须同时满足：L1 `evidence.quote` 非空且是权威文本子串（NFKC+空白折叠）；L2 **字段值由完整权威文本 A（归一化：NFKC/去零宽/空白折叠）按确定性词表/格式规则推出**（不是从句内 quote 推导；quote 仅作 L1 证据定位且须与 derived(A) 一致）——`mode`/`operations`/`format` 用固定中文/英文词表，`sources` 用字面路径 token（须存在），`structure`/`acceptance` 仅当候选项出现在 A 的引号片段或「包含/目录/结构/章节/验收标准/要求」后的明确片段中，纯 NL 的 `preset` 须其 id/command/title 在 A 中字面出现；**A 中同一词表命中多个不同值，或命中值邻近（前 12 字符/所在短句）出现否定/转折/替换词（不要/不是/别/无需/取消/改为/改成/而非/不用/排除/避免）→ `ambiguous`/`conflict` → `needs_input`，不得 `started`**（如「不要 PDF，改成 Word」、 「不要原汁原味，要综合」、「先做 A 再做 B」）。推不出或候选≠推导值 → 该字段记 `model_declared`（不计高置信；关键字段进 `pendingQuestions`）。权威回答同样须由回答文本/选项 label 推出；无权威来源的 `answers` 只记 `model_declared`。冲突由引擎比较 flags/preset/权威回答/推导值计算；模型传入的 `conflicts`/`confidence` 被忽略。无冲突、未知枚举、歧义、硬阻断才 `started`，否则 `needs_input`/`error` 并给 `pendingQuestions`。关键字段绝不由 default/model_declared 填充。
- **权威话语可得性（A8，RB-1）**：纯 NL 直启依赖 Host 读取会话最近真实 user 消息（A8）；A8 不可得时纯 NL 只能 `preview`/`needs_input`，命令/纯 flags 路径不受影响。A8 已列入 Q-13 探针清单与发布门禁 G9（§11.6）；若最终不可得，纯 NL 自动启动只能以用户书面接受或 Requirement change 关闭。
- **命令结果文本与恢复（MF-6）**：`--yes` 唤醒成功但 agent 尚未调用 `materials_start` 时，命令结果统一提示「已提交启动请求（<requestId>）；若运行未出现，请重发同一命令或使用 `/materials status` 查看」；重发命中同一 requestId 再次唤醒并由 `materials_start` 幂等创建唯一 run；README 必须说明。
- **唤醒与失败（B-08）**：完整四字段 `UserMessage`（`{id,role:'user',content,source:{kind:'user'}}`）已由源码确认可被 `followup`/session 校验接受；删除「仅返回文本让用户发消息」降级。唤醒用 `agent.followup`（独占新 turn；不持锁、不调模型）；**`followup` 失败 → handler 返回 `error` 且不创建 run、不改 run 状态、不声称已启动**；已写请求保留可重试（同 requestId 幂等）。唤醒文本自包含（`[materials]` 前缀 + 机读 JSON + `<!--materials:wake-->`），因为模型看不到命令 `success.text`。
- **幂等**：命令路径（含纯 flags 与 NL）幂等键=稳定 `requestId`；同 owner 重复同一命令 → 同一请求/同一 run（`replayed:true`），不重复建 run（要刻意重跑改 flags 或 `--set reqId=<新>`）。纯 NL 幂等键=`sha256(ownerSessionId|authoritativeUtterance|canonical(candidate+answers+answersAuthority)|workflow/preset)`。同键不同候选 → `IDEMPOTENCY_KEY_REUSED`。启动索引 `.intake/idempotency/<keyHash>.json`。
- **动态命令作用域（C-07，尽力而为）**：`/materials` 与 bundle/用户命令全局注册；工作区自定义命令经外层 `ctx.inject(['agents','commands'],…)` 在 `agent/created`、`agent-preset/selected` 尝试 agent 作用域注册并清理；**A1 未实测前不阻塞发布**，始终保证 `/materials <id>` 可用；不得遮蔽 DSH 系统命令、`/materials` 或内置命令；保留名/冲突记 `DEF_COMMAND_RESERVED`/`DEF_COMMAND_COLLISION`。缺 `commands` 服务时插件仍激活、工具可用。
- **handler 边界**：不调用模型、不审批、不直接创建 run、不写 `deliverables/`/账本/任务板；失败返回 `{kind:'error',text}`，成功 `{kind:'success',text}`；不抛异常。`materials_approve` 参数不含 decision/answer，只写真人回答（选项精确映射，禁用纯正则）。
- **统一主模型**：`tool-subagent` 固定 `{modelSelection:false, modelDiscovery:false}`，不向子代理传模型路由参数、不配 `agentOptions`/`agentPreset`；生产/验证用 `subagent`（spawn）不用 fork；证据记 `modelInheritance`（派发时继承；已创建子代理不随父模型切换追溯变化；标准预设/profile 覆盖不在本包保证内）。

## Consequences

- 确定性路径零模型 token；启动决策可单测、可复算、可审计（`.intake`、`request.json`、`audit`）。
- 模型只能抽取并转述问题/组织候选，不能自带批准、不能伪造用户话语或改 flags；NL 的无权威话语环境安全降级为预览/追问（不外推为已启动）。
- 需要 Host 读取会话最近真实 user 消息（A8）；若该能力不可得，纯 NL 仅预览/追问（命令路径不受影响），并在 README/报告说明。
- 可验证：`TEST-CMD-01…10`、`TEST-NL-01…10`（含 B-01 对抗例：真 quote+错值、模型伪造 answers、无权威话语）、`TEST-GATE-*`、`TEST-VERIFY-10`；A1/A2/A4/A5/A6/A8 探针见 `docs/research/dsh-host-notes.md` 与规格 §2.1。

## Alternatives considered

- 信任模型传入的 `userUtterance`/`answers[].quote`（rev2 方案）：模型可自造话语与回答，规则形同虚设；拒绝（B-01）。
- 只校验 quote 是权威文本子串而不校验值可由 quote 推出：模型可用任意真 quote 配任意值；拒绝（B-01）。
- handler 直接建 run 或直接调 `materials_approve`：绕过 actor 记录与单一真人通道，且唤醒失败会留下已建未启动的 run；拒绝。
- `followup` 失败时降级为「仅提示用户发消息」：与 `--yes`「创建并启动」语义冲突；拒绝（B-08）。
- 用模型 confidence 或正则判定高置信/批准：不可复现，拒绝。
- `--yes` 跳过需求门，或预览后由模型口头确认：违反两段确认，拒绝。
- 要求动态 agent 作用域命令作为 v0.2 核心验收：A1 未实测、清理/刷新组合风险高；改为尽力而为 + `/materials <id>` 兜底；拒绝阻塞发布（C-07）。
- 按角色路由模型（`modelSelection:true`）：破坏统一主模型与独立性口径，拒绝。
