# DSH Host 能力与工具链侦察笔记（v0.2 实现依据）

- **状态**：已核实（2026-12-30，只读调研；未修改 profile、未安装包、未改实现代码）
- **目标宿主**：DSH Desktop `0.4.0-rc.1`（Electron 44.11.5 / 内嵌 Node `v24.22.3`）
- **用途**：`docs/specs/v0.2.md` 与 task-4/5/7 的实现依据；每条结论给出包名、文件、行号或可复现实测输出。
- **标记约定**：**[已核实]** = 本机实测或源码直接确证；**[源码推断]** = 由源码/官方文档高置信推出但未在 Desktop 实机跑通；**[需实测]** = 必须装包或人机交互验证；**[外部]** = 来自官方仓库/网页，非本机实测。

## 取证位置

| 名称 | 路径 |
|---|---|
| DSH 包根 `%DSH_INSTALL%` | `C:\Users\Geqim\AppData\Local\Programs\DeepSeek Harness\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh` |
| 同作用域包（下文写 `dsh-xxx/...`） | `app.asar\dsh\node_modules\@deepseek-ai\dsh-xxx\...`（asar 内虚拟路径；普通 PowerShell `Test-Path` 看不到，须用 Host `read` 工具或 `ELECTRON_RUN_AS_NODE=1` + Electron 可执行文件的 asar-aware `fs` 读取） |
| Desktop profile `%DSH_PROFILE_DIR%` | `C:\Users\Geqim\.dsh\profiles\desktop`（只读查看） |
| 仓库根 | `D:\AI_Lab\dsh\plugins\dsh-materials-workflow` |
| 参考文档 | `@deepseek-ai/dsh-agent-preset/skills/dsh-doc/references/`（`plugin-development.md` 等已由 lead 读过，本文只补充引用 `practices.md` 的相关条目） |

> 复现提示：`ELECTRON_RUN_AS_NODE=1 "…\DeepSeek Harness.exe" script.cjs` 可当 Node 24 使用并读取 asar 内文件；系统 `node` 是 v24.16.0，不能直接读 asar 虚拟路径。TLA 相关临时实验在 WSL 的 `/tmp` 进行，未落仓库。

---

## 0. 结论速览

| # | 问题 | 结论 | 置信 |
|---|---|---|---|
| 1 | 全局斜杠命令 | `ctx.inject(['commands'], s => s.commands.register({name, description, input:{hint}, handler}))`；handler 是**单对象** `{commandId, agent, rawInput, attachments, signal}`，可 async；返回 `{kind:'success', text?}` / `{kind:'error', text}`；不产生模型消息（只写 log-only `command/run`/`command/done`） | 已核实 |
| 1b | 如何让 agent 开始工作 | handler 内 `agent.followup(userMsg)`（下一轮，独立 turn）或 `agent.steer(userMsg)`（下一步；空闲即开 turn）；`/plan` 用 steer，`/goal` 附件与 goal 轮次驱动用 followup；`inject` 不唤醒 | 已核实 |
| 2 | 动态 agent-scoped 命令 | 支持：`agent.ctx` 是带 Agent scope 的 Cordis ctx，`agent.ctx.inject(['commands'], s => s.commands.register(...))` 即只对该 agent 生效并遮蔽全局同名；建议在 `agent/created` 中注册，已有 agent 用 `ctx.agents.list()` 补；需自行处理查重、子代理跳过、插件卸载清理 | 源码确证 + 官方模式旁证；Desktop 实机待实测 |
| 3 | 当前工作区目录 | `ctx.get('workingDirectory')?.get(agent.session)`（同步已提交目录）；写操作前 `await wd.ensure(agent, signal)`；`agent.session.header.cwd` 是**原始**项目目录；`wd.host(session)` 非空表示工具调用在远端执行主机 → 本地引擎应拒绝 | 已核实 |
| 4 | 子代理统一主模型 | 默认继承父 `agent.model.current()` + maxTokens；仓库 `cordis.patch.yml:66-72` 目前 `modelSelection: true` 是反例，应改 `false` 并去掉 `agentOptions.provider/model`、不设 Host `defaultModel`；`modelDiscovery` 可一并关闭 | 已核实 |
| 5 | TLA+/TLC | Windows 仅 JRE 1.8.0_511，不满足 TLA+ v1.8.0 的 Java 11+；WSL Ubuntu-26.04 有 OpenJDK 25.0.5.1。实测下载 tla2tools.jar v1.8.0（sha256 `660e7b33…6766c8`）并用 Java 25 跑通 TLC（4 states，exit 0） | 已核实（TLC 可跑）；JRE8 不可用为官方要求+版本推断 |
| 6 | `yaml` 依赖 | `yaml@2.9.1`（Node ≥14.6、ISC、CJS、686 KB unpacked）可作唯一新依赖；**profile 里 hoist 的 yaml 2.9.0 对 `link:` 插件不可见**（实测 `ERR_MODULE_NOT_FOUND`），须在插件目录 `npm install` 自己的 node_modules | 已核实 |
| 7 | 跨进程文件锁/原子写 | 官方参考实现 `dsh-atomic-write`：`wx` 锁 + `<pid>\n` 记录 + `ESRCH` 探活 + takeover claim + 同目录随机 `.tmp` + rename（Windows 瞬时错误重试）；无 fsync。建议用 Node 内置 fs 复刻（≈100–150 行），锁只包状态读改写 | 已核实 |
| 8 | `ctx.tools.guard` | 仍适用，全局同步 deny-only 守卫，`exec.name/arguments/agent` 可读；**当前只拦 `write`/`edit`，`apply_patch` 等可绕过**，应补 | 已核实 |
| 9 | 其他 | 提示词可经 `systemPrompt.section()` / `agent.inject()`；`agent/created` 是 serial+await、异常会使创建失败、source 有 startup/resume/clear/compact；raw `ToolDefinition` 仍受支持，输出 schema 仅支持子集；`defineTool` 非必需 | 已核实 |

---

## 1. 斜杠命令（`@deepseek-ai/dsh-commands`）

### 1.1 注册 API

**结论 [已核实]**：命令以插件上下文注册，推荐用可选注入子上下文保持插件在无 commands 的 profile（headless/ACP）里仍可加载：

```js
ctx.inject(['commands'], (scope) => {
  scope.commands.register({
    name: 'materials',                     // /^[a-z][a-z0-9_-]*$/，不含斜杠
    description: '…',                      // 非空字符串，用于发现 UI
    input: { hint: '<preset> [--flag value] [--yes] [自然语言…]' }, // hint 非空；可选 attachments: true
    // recordInput: true,                  // 默认 true：command/run.args 记录 rawInput
    async handler({ commandId, agent, rawInput, attachments, signal }) { … },
  })
})
```

依据：

- `dsh-commands/src/index.ts:285-292` `register(definition)`；文档注释 "Human-command registry. Plain-context definitions are global; definitions registered through a command-injected child of an agent context shadow globals for that agent."（`:258-262`）。
- 名称/描述/输入校验：`dsh-commands/src/index.ts:32`（`COMMAND_NAME = /^[a-z][a-z0-9_-]*$/u`）、`:179-225`（description 非空、handler 必须是函数、`input.hint` 非空；`input.attachments` 若给出必须是 boolean；未知字段不校验但会被裁掉）。
- `dsh-plan-mode/src/index.ts:244-291` 是标准的可选注入写法：`ctx.inject(['commands'], (commandCtx) => { commandCtx.commands.register({...}) })`；同包还有 `dsh-permission-presets/src/index.ts:269-270`、`dsh-timeline/src/command.ts:15-20`（`ctx.inject(['commands'], scope => scope.effect(() => scope.commands.register(...)))`）。
- `definitionId` 可选（branded 字符串，供 Client 做稳定身份）；不填也能工作。`recordInput: false` 可避免把 payload 重复写入 `command/run.args`。
- 同名重复只在**同一层**报错：`dsh-commands/src/index.ts:101-105` 的报错信息甚至直接提示 "for a per-agent variant, mount a command-injected plugin under that agent's `agent.ctx`"。全局与 agent-scoped 同名是允许的（后者遮蔽前者）。

**插件依赖声明提示**：当前 `index.js` 的 `inject = ['tools']`。**不要把 `commands` 加进顶层静态 `inject`**，否则在未组合 commands 的 profile 里插件直接不激活；用 `ctx.inject(['commands'], ...)` 可选挂载（`practices.md:20`："Put optional services in `inject` or `ctx.inject([...], ...)` so the plugin stays inactive in profiles without them instead of throwing."）。`ctx.get('commands')` 可无注入探测服务是否可用（`cordis/src/reflect.ts:296-306`：`get(name)` 不要求 inject，返回 active 实现或 `undefined`）。

### 1.2 handler 入参与 `rawInput`

**结论 [已核实]**：

- handler 只接收**一个对象**（`CommandInvocation`），不是位置参数：`{ commandId, agent, rawInput, attachments, signal }`（`dsh-commands/src/index.ts:40-58`；调用点 `:421`）。`commandId` 是本实例递增、带随机 token 的 `cmd-xxxxxxxx-N`（`:445-449`）。
- `rawInput`：**注册命令名之后、逐字保留的文本，包含分隔空白**。`parseCommand` 用 `/^\/([a-z][a-z0-9_-]*)(?=$|[\t\n\r ])/u` 匹配，`rawInput = line.slice(match[0].length)`（`dsh-commands/src/index.ts:125-132`）。因此：
  - `/materials` → `""`
  - `/materials  --yes 帮我…` → `"  --yes 帮我…"`（前导空格保留）
  - `rawInput.trim()` 可去掉命令名后的分隔空白；**但自然语言提示词部分不要再做全局 trim/规范化**，以满足"遇到第一个非 flag token 起剩余整段原样作为提示词"（`docs/REQUIREMENTS-v0.2.md:54-55`）。
- `attachments`：只有 `input.attachments === true` 才允许携带；否则 `execute` 在 handler 之前返回 `{kind:'error', text:'/x does not accept attachments'}`（`src/index.ts:389-420`）。`/plan` 声明了 `attachments: true`（`dsh-plan-mode/src/index.ts:250`）。本包命令建议不声明 attachments（用户若附图会被 composer 拒绝）；如要支持，需自己把 `attachments` 并进 steer/followup 消息（见 `dsh-plan-mode/src/index.ts:275-281`）。
- `signal`：本次 UI 请求的 `AbortSignal`。registry 用 `withAbort` 把 handler 的 Promise 与 signal 竞速（`src/index.ts:154-176`）；abort 后不再等待 handler，但**不会强制停止 handler 已产生的副作用**，长操作必须自己检查 `signal`/`throwIfAborted()`（README `:68-70`、`:144`）。
- `agent` 就是接收该命令的活 Agent。命令由 UI 以 `sessionId` 发起，Host 侧 typert 桥按 `agentId` 解析为该 session 的 Agent（`dsh-commands/src/index.ts:314-320,360-366`；`dsh-client-ui-commands/src/client/service.ts:72,335`）。

### 1.3 返回值、async、错误

**结论 [已核实]**：

- handler **可以 async**：`handler: (invocation) => CommandResult | Promise<CommandResult>`（`dsh-commands/src/index.ts:77`）。registry 会 `await withAbort(Promise.resolve(output), signal)`（`:424-425`）。`dsh-timeline/src/command.ts:23` 是 async handler 的现成例子。
- 返回：
  - `{ kind: 'success', text?: string, sourceEventSeq?: SessionSeq }`（`dsh-commands/src/types.ts:33-41`；`sourceEventSeq` 用于指向已有权威事件，本包用不到）
  - `{ kind: 'error', text: string }`，`text` 必须非空（`src/index.ts:249-254`；`normalizeResult` 校验）。
- 校验失败（非对象、未知 kind、error.text 为空）会抛 `TypeError`，走下面"抛错"路径。
- **handler 内 try/catch 后返回 `{kind:'error'}` 是首选**：registry 会记录 `command/done kind:error` 并把该结果返回 UI；UI 在 transcript 里渲染错误文本（`index.ts:379-388`；`dsh-client-ui-commands/src/client/service.ts:335-345`）。带附件的提交若结果是 error，composer 保留草稿与附件（`service.ts:339-343`）。
- **让异常冒出 handler**：registry 调 `settleThrown` 写 `command/done kind:error` 后**重新抛出**（`src/index.ts:423-443`）；`@Remote execute` 随之失败，客户端抛 `command.execute failed: …`（`service.ts:336`）。UI 可能只显示通用错误，且失去你精心写的中文提示；因此做用户可读的错误请自行 catch。
- 取消：`signal` 已 abort 时 `execute` 会在调用 handler 前抛 `abortError`（`src/index.ts:371`）；handler 内抛的 Error 被 `settleThrown` 渲染为 `error.message`。

### 1.4 命令不会创建模型消息（但会进 session log）

**结论 [已核实]**：

- `execute` 只追加两条 **log-only、非 surface** 的 session 事件：`command/run`（`{commandId, name, args?, source:{kind:'user'}}`，在 handler 前）和 `command/done`（`{commandId, kind, text?, sourceEventSeq?}`，在结算后）。不会开 turn、不会成为模型输入（`dsh-commands/src/index.ts:332-388,451-467`；`types.ts:93-118` 注明 "Log-only (never model surface)"；README `:126-134`："The registry itself submits nothing… CommandResult text is not submitted as a user message."）。
- **注意**：`args` 默认把 `rawInput` 写进 session 日志（`recordInput: false` 可关）；这是持久化日志，不是模型上下文。用户输入的命令文本本身可能很长或含隐私；如需避免，设 `recordInput: false` 并在自己的 run 记录中保存解析结果。
- 命令的 `success.text` 由 UI 直接渲染在会话的 command 流程节点；不消耗模型 token（README `:128-134`）。

### 1.5 在 handler 中显式让 agent 开始工作（关键）

`agent` 暴露的驱动方法（`dsh-agent/src/runtime-types.ts:269-314`，实现 `dsh-agent-loop/src/agent.ts:168-192`）：

| 方法 | 入队目标 | 是否唤醒 | 语义（README `dsh-agent/README.md:64`、源码 JSDoc） |
|---|---|---|---|
| `agent.followup(msg)` | `next-turn` | 是 | 排队一条普通后续**轮次**提示并唤醒；该消息成为自己 turn 的唯一普通消息（`agent.ts:177-179` → `send(input,'next-turn',true)`） |
| `agent.steer(msg)` | `next-step` | 是 | 提交**下一步**输入并唤醒；空闲 driver 直接开 turn；运行中在下一个 step 边界消费（`agent.ts:181-183`） |
| `agent.inject(msg)` | `next-step` | **否** | 只加模型可见上下文；有运行中 driver 时在最近后续 step 边界被领取；空闲时一直 pending，直到 followup/steer 唤醒（`agent.ts:185-187`） |
| `agent.wake()` | — | 是（消费已有 inbox） | 不新增消息，仅唤醒 driver 消费 pending inbox（`agent.ts:189-192`） |
| `agent.send(msg, target, wakeup)` | 指定 | 可选 | 上述三者的底层（`agent.ts:168-175`） |

现成先例（都已核对源码）：

1. **`/plan [message]`（steer）**：`dsh-plan-mode/src/index.ts:251-289`。先 `this.set(agent, true)` 选择 plan mode；若 `rawInput.trim()` 或附件非空，则
   ```ts
   agent.steer(createUserMessage({
     content: [...attachments, ...(message === '' ? [] : [{ type: 'text', text: message }])],
     source: { kind: 'user' },
   }))
   ```
   （`:273-282`），然后返回 `{kind:'success', text:'Plan mode on…'}`。附件和消息一起作为下一步 user 输入。
2. **`/goal` 的附件（followup）**：`dsh-command-goal/src/index.ts:118-124` 在 handler 内调用 `invocation.agent.followup(createUserMessage({ content:[...attachments, {type:'text',text:'Reference attachments…'}], source:{kind:'user'} }))`。注意 `/goal <objective>` 本身只写 goal 状态与直接文本；真正驱动轮次的是 `dsh-goal-round-driver`，它在 goal/change + agent idle 时 `agent.followup(createUserMessage({content, source:{kind:'goal',...}}))`（`dsh-goal-round-driver/src/index.ts:190-208`）。
3. **`/timeline … --continue`**：命令 handler 不直接唤醒，而是调用 storage；续跑通知由其领域逻辑 `agent.followup(notice)`（`dsh-timeline/src/storage.ts:156`）。

**`UserMessage` 必须完整**：[已核实] `createUserMessage(input)` 实际生成 `{...input, role:'user', id: randomUUID()}` 并 `deepFreeze(structuredClone(...))`（`dsh-llm/src/message.ts:246-278`）。session 的消息事件校验要求 `id` 非空、`role` 正确、`source.kind` 非空字符串、`content` 为数组（`dsh-session/src/validation.ts:290-316`）。**不要照抄 README `dsh-agent/README.md:67-74` 里省略 `id`/`role` 的简写**；若不引入 `@deepseek-ai/dsh-llm`，请自行构造等价对象：

```js
import { randomUUID } from 'node:crypto'
const userMessage = {
  id: randomUUID(),                              // 可作 MessageId
  role: 'user',
  content: [{ type: 'text', text: promptText }],
  source: { kind: 'user' },                      // 或自定义 kind（见下）；最稳妥是 'user'
}
agent.followup(userMessage)                      // 或 agent.steer(userMessage)
```

- `createUserMessage` 不是运行时硬依赖：`agent.followup/steer` 只要求 message 具备上述字段；`source.kind` 校验仅要求非空字符串。`/goal` 就用自定义 `source.kind: 'goal'`（`dsh-goal-round-driver/src/index.ts:192-195`），并在类型层扩展 `MessageSourceMap`（`dsh-plan-mode/src/index.ts:25-29` 同样做法）。普通 JS 插件运行时可不扩展类型；若希望 UI 以普通用户消息呈现并使用 `{kind:'user'}`，与 `/plan` 保持一致最稳。
- 写入路径：`followup/steer` → `send` → `ReactLoopInbox.splice` 追加 `agent/inbox/spliced`（`dsh-agent-loop/src/inbox.ts:260-317`）；被领取后 `preStep` 交给 `agent/pre-step` 并最终 `session.append('user/message', message, {surfaceOp:'append'})`（`dsh-agent-loop/src/agent.ts:291-317,450-460`）。因此消息是持久化、可见、可重放的普通用户消息（模型会看到它，计入 token）。
- 如果命令是**纯预览/报错/只写工作区文件**：**不要**调 steer/followup/inject；handler 返回 success/error 即可，零模型消息、零 token。只有 `--yes` 确认启动且所有校验、落盘、锁都成功后才唤醒。
- 顺序/失败：先完成全部校验、幂等检查和原子落盘，再 `followup/steer`；若先唤醒后返回 error，消息已经排队、turn 仍会启动。`followup/steer` 本身是同步入队 + 唤醒（`send` 内 `wakeDriver`）；队列写入失败会同步抛异常（`inbox.splice` → `session.append` 可能抛），应 catch 并返回 error（此时落盘已成功，可提示"运行已创建；再次发送 /materials start <runId> 或普通消息即可继续"，避免误报失败）。
- `steer` vs `followup` 的选择：
  - `/wf --yes` 希望"确认后开始执行"，**推荐 `followup`**：它保证该消息独占一个新的 turn，不会插进当前正在运行的 turn 的下一步；goal 驱动采用同样选择。
  - `/plan [message]` 的语义是"带着这条输入进入下一步"，所以用 `steer`。若你的命令在 agent 运行中也要立即注入当前 turn，才用 `steer`。
  - 若想禁止运行中启动：可像 `dsh-timeline/src/command.ts:33-37` 检查 `agent.status !== 'idle'` 返回 error（`status` 只有 `idle`/`running`，`dsh-agent/src/runtime-types.ts:235-236`；`agent.ts:154-156`）。`running` 期间含 post-turn 检查点，不一定是模型正在生成。
- 唤醒后的提示词：命令的 `success.text` 模型看不到；所以 `followup/steer` 的 `promptText` 必须自包含：runId、当前阶段、下一步应调用哪个工具/遵守哪些闸门、不要手改哪些文件。示例："已创建 materials run `<runId>`（当前阶段 `intake`）。请调用 `materials_status` 获取阶段简报，产出声明产物并调用 `materials_submit`；不要编辑 `.workflow/` 状态，不要跳过闸门。"这样即使模型没看到命令输出也能继续。

**建议的最小 handler 结构（伪代码）**：

```js
async handler({ agent, rawInput, signal, commandId }) {
  try {
    const wd = ctx.get('workingDirectory')
    const cwd = wd ? await wd.ensure(agent, signal) : agent.session.header.cwd
    if (!cwd) return { kind: 'error', text: '无法解析当前工作区目录。' }
    const parsed = parseArgs(rawInput.trimStart())          // flags 前缀 + 剩余原文
    if (!parsed.ok) return { kind: 'error', text: parsed.error }
    if (parsed.help) return { kind: 'success', text: helpText }
    if (!parsed.yes) {
      // 只校验 + 回显需求单预览：不写 run、不唤醒
      const preview = await previewRequirement(cwd, parsed, signal)
      return preview.ok ? { kind: 'success', text: preview.text } : { kind: 'error', text: preview.error }
    }
    // 带锁 + 原子写创建运行；幂等键可用 commandId（或用户 --request-id）
    const started = await createRunIdempotent(cwd, parsed, { commandId, signal })
    if (!started.ok) return { kind: 'error', text: started.error }
    const promptText = `已创建 materials run …`
    agent.followup({
      id: randomUUID(), role: 'user',
      content: [{ type: 'text', text: promptText }],
      source: { kind: 'user' },
    })
    return { kind: 'success', text: `运行 ${started.runId} 已启动。\n${promptText}` }
  } catch (error) {
    return { kind: 'error', text: error instanceof Error ? error.message : String(error) }
  }
}
```

> 幂等说明：`commandId` 每次 UI 提交都会新生成（`mintCommandId`，`dsh-commands/src/index.ts:445-449`），不能当作跨重试的客户端请求 id；若需要"同一请求只启动一次"，用可选的显式 `--request-id`（或需求单内容哈希）做幂等键，并在锁内查已记录键。TLA 模型应把"同一 requestId 重复提交"与"不同请求并发、先到者生效"分别建模。

**命令在哪些宿主可用**：只有交互式适配器（CLI/Web/Desktop）组合了命令 UI 与 Remote 入口；README 明确 "UI-less demos and ACP automation do not provide this command surface"（`dsh-commands/README.md:12,28`）。本机 Desktop profile 组合了 `dsh-commands`（`dsh-base/cordis.patch.yml:363-364`）与 `dsh-client-ui-commands`（`dsh-web-app` 中）；**headless/ACP 下命令不可用**。因此 v0.2 的核心能力仍必须可由模型工具/自然语言路径完成；命令只是交互快捷方式，不是唯一入口。

---

## 2. 动态命令：工作区自定义 workflow 的命令名

### 2.1 机制（[已核实] 源码）

- `CommandRuntime` 用 `ScopedLayers`（`dsh-commands/src/index.ts:264-267`）保存全局层与按 `ScopeKey` 分的 scoped 层；`register` 调 `this.layers.effect(this.ctx, …)`（`:285-292`），`effect` 用 `scopeOf(ctx)` 决定层（`dsh-scope/src/store.ts:226-266`）。`scopeOf(ctx)` 读取 `kScope` 符号，沿原型链继承（`dsh-scope/src/index.ts:17-18,137-156`）。
- `Agent.ctx` 正是该 Agent 的 scoped context：`AgentLoop` 构造时 `this.scope = createScope(loopCtx, this); this.ctx = this.scope.ctx`（`dsh-agent-loop/src/agent.ts:146-147`）；scope key 就是 Agent 实例本身。`agent.ctx` 的注释："Agent-scoped context; its contributions are agent-local, unwind on disposal, and reject registration afterward."（`dsh-agent/src/runtime-types.ts:237-238`）。
- `list(agent)`/`execute(agent, …)` 用 `layers.merge(agent, …)`：先全局层，再沿 scope 链叠加（越近越后、覆盖同名）；`find` 同理（`dsh-commands/src/index.ts:314-330,470-472`；`dsh-scope/src/store.ts:208-217`）。README `:54-56`："A command-producing plugin mounted beneath an agent's own context declares its `commands` injection and registers an exact agent-scoped command, which shadows the global definition of the same name for that agent only."
- 子上下文归属：Cordis `Fiber` 用 `parent.extend({fiber})` 创建子 ctx（`cordis/src/fiber.ts:276`），`extend` 走 `Object.create(...)` 原型继承（`cordis/src/context.ts:112-120`），所以 `agent.ctx.inject([...], scope => …)` 的回调 ctx 仍继承 `kScope = agent`；其 `scope.commands.register(...)` 落入 agent 层。服务方法通过 traceable proxy 把 `this.ctx` 重绑到调用点 ctx（`cordis/src/service.ts:45-60`；`cordis/src/utils.ts:43-46,173-180`）。
- 现成旁证：`dsh-file-reference-local/src/index.ts:77-90` 在 `agent/created` 监听器内执行 `agent.ctx.inject(['systemPrompt'], scope => scope.systemPrompt.section(...))`，并对已有 agent `ctx.agents.list()` 补装（`:111-112`）、在 `agent/disposed` 清理（`:113-117`）。`practices.md:18-20` 也明确："Register per-agent behavior on `agent.ctx`, obtained in an `agent/created` listener, so it is removed when that agent is disposed… unloading the plugin does not dispose `agent.ctx` registrations by itself."（因此还要在插件卸载时 dispose 自己保存的 fiber。）

### 2.2 推荐实现形态（[源码推断]，需 Desktop 实测）

```js
// apply(ctx) 内；插件顶层 inject 仍只保留 ['tools']（可选 commands 不阻塞加载）
ctx.inject(['agents', 'commands'], (scope) => {
  const installed = new Map() // Agent -> Fiber
  const log = (msg, err) => ctx.logger?.warn?.(`materials-workflow: ${msg}`, err)

  // 1) 全局兜底：/materials <preset|workflow> …
  scope.effect(() => scope.commands.register({
    name: 'materials',
    description: '资料整理工作流：预览/启动/查询/审批/重载工作区命令',
    input: { hint: '<preset> [--mode …] [--yes] [自然语言…]' },
    handler: (inv) => handleMaterialsCommand(ctx, inv),
  }), 'materials-workflow: /materials')

  // 2) 按 agent 注册工作区里声明的命令名
  const install = (agent) => {
    if (installed.has(agent)) return
    if (agent.session.header.origin === 'subagent') return        // 子代理不需要斜杠命令
    const wd = ctx.get('workingDirectory')
    const cwd = wd?.get(agent.session) ?? agent.session.header.cwd
    if (!cwd) return
    let defs
    try { defs = discoverWorkspaceCommandDefinitions(cwd) } catch (e) { log('discover', e); return }
    if (defs.length === 0) return
    const fiber = agent.ctx.inject(['commands'], (cmdScope) => {
      try {
        const taken = new Set(cmdScope.commands.list(agent).map(c => c.name))
        taken.add('materials')
        for (const def of defs) {
          if (!/^[a-z][a-z0-9_-]*$/.test(def.name)) { log(`skip invalid command ${def.name}`); continue }
          if (taken.has(def.name)) { log(`skip command ${def.name}: already registered in this agent`); continue }
          taken.add(def.name)
          cmdScope.effect(() => cmdScope.commands.register({
            name: def.name,
            description: def.description,
            input: { hint: def.hint },
            // handler 应重新按 def.workflowId 从磁盘加载定义；磁盘已变化/不合法则返回 error 提示 /materials reload
            handler: (inv) => handleWorkflowCommand(ctx, inv, def),
          }), `materials-workflow: command ${def.name}`)
        }
      } catch (e) { log('register agent commands', e) }
    })
    installed.set(agent, fiber)
    fiber.then?.(undefined, (e) => log('install agent commands failed', e)) // 防止未处理拒绝
  }
  const uninstall = (agent) => {
    const fiber = installed.get(agent)
    if (!fiber) return
    installed.delete(agent)
    void Promise.resolve(fiber.dispose?.()).catch((e) => log('dispose agent commands', e))
  }

  for (const agent of scope.agents.list()) install(agent)      // 插件加载前已存在的 agent
  scope.on('agent/created', ({ agent }) => { install(agent) }) // 新/恢复/清空/压缩后的 agent
  scope.on('agent/disposed', ({ agent }) => { uninstall(agent) })
  scope.effect(() => () => { for (const a of [...installed.keys()]) uninstall(a) }, 'materials-workflow: agent commands')
})
```

要点与风险：

1. **`agent/created` 语义**：`AgentRegistry.announce` 以 `ctx.serial(entry.carrier, 'agent/created', …)` 逐个**await** 监听器；任一监听器抛错会使创建失败（`dsh-agent/src/index.ts:515-537`；`runtime-types.ts:320-334` 注明 "A throw or rejection fails creation and skips later listeners"）。监听器要快、不要在外部 `await` 长时间操作；可选命令注入**不要无条件 `await`**——`commands` 服务缺失时 `agent.ctx.inject(['commands'], …)` 的回调与 fiber 可能一直不 resolve（headless/ACP）。更稳的是在外层 `ctx.inject(['agents','commands'], …)` 已确保 commands 活跃后再装，或先 `ctx.get('commands')` 判空直接跳过。`agent/created` 的 `source` 是 `'startup' | 'resume' | 'clear' | 'compact'`（`runtime-types.ts:187`），不要把它当"新会话首次启动"；子代理创建也会触发（`agent.session.header.origin === 'subagent'`，见 `dsh-tool-agent-team/src/index.ts:85`、`dsh-subagent/src/child-agent.ts:105-121`）。
2. **预设/Agent 创建顺序**：`AgentLoop` 在 `agents.announce`（发 `agent/created`）之前先 `await setup(agentCtx, agent)`，preset 在此挂载（`dsh-agent-loop/src/index.ts:380-388`；`dsh-api-session-controller/src/agent.ts:263-276` 的 `setup` 调 `presets.mount`）。因此 agent/created 时 preset 的命令通常已注册；但其它同样在 agent/created 里注册命令的插件监听顺序不确定，查重只是 best-effort。**同名全局命令 + agent-scoped 是合法遮蔽**，所以必须在注册前用 `commands.list(agent)` 查重并避免遮蔽 `/plan`、`/compact`、`/goal`、`/timeline`、`/export`、`/feedback`、`/materials` 等宿主/本包命令。
3. **预设切换**：空白 Session 切 preset 时可能**不重建 Agent、也不发 `agent/created`**（plan-mode 专门监听 `session/event` 的 `agent-preset/selected` 再 `ctx.agents.get(session.id)` 处理：`dsh-plan-mode/src/index.ts:236-242`；Client 也在此事件 `resetSession`：`dsh-client-ui-commands/src/client/service.ts:90-93`）。因此工作区命令**不要按 preset 过滤**，否则切到 materials 预设后命令不会补上；若确要过滤，需在 `agent-preset/selected` 上同步安装/卸载。推荐：只要工作区存在 `.dsh/materials/` 定义，就给所有（非 subagent）agent 注册；`/materials` 始终全局可用。
4. **UI 刷新**：`commands.register` 后 `notifyChange()` 触发 `commands/change`（`dsh-commands/src/index.ts:474-489`）；Client `ctx.remote.$on('commands/change', () => this.directory.invalidateAll())`（`dsh-client-ui-commands/src/client/service.ts:89`），目录按 session 失效后重拉 `commands.list`。因此动态注册/注销应反映到 `/` 菜单；**需实测**（特别确认从 agent scope 子 fiber 注册触发的 `commands/change` 被 Remote 广播到 Client；Client 监听本身已核实）。
5. **清理**：`commands.register` 的 disposer 属于注册时上下文（`this.ctx.effect`）；`agent.ctx` 子 fiber 会随 agent scope 释放，但插件卸载不自动释放 agent.ctx 上的注册（`practices.md:8,19`）。上例保存 fiber 并在 `agent/disposed` 与插件 effect 清理；`fiber.dispose()` 是异步的，`void Promise.resolve(...).catch(...)`。
6. **命令名映射**：workflow 声明名必须满足 `[a-z][a-z0-9_-]*`，且不能与保留名冲突。若 YAML 里写的是 `Review Guide`/`ppt→book` 等，加载时生成稳定 slug（如小写、非 `[a-z0-9_-]` 转 `-`、首字符非字母加前缀、截断），并校验全局唯一；保留原 `command` 字段作为权威显示名，slug 仅作命令名。冲突时按搜索优先级（工作区 > 用户 > bundle）首选者生效并给出诊断（`/materials doctor` 或 `/materials list` 显示被遮蔽项）。
7. **定义变更**：agent/created 时读一次磁盘仅用于发现命令名；handler 执行时应**重新加载**定义（校验 YAML、版本、命令名是否仍匹配）；若文件被删除/改名/改名冲突，返回 error 并提示 `/materials reload`（或自动重装）。`/materials reload` 全局命令可重建每个 agent 的 agent-scoped 命令集（先 dispose 旧 fiber 再 install；注意 `agent.ctx` 在 disposed 后注册会拒绝——只对 `ctx.agents.list()` 里仍存活的 agent 操作）。不要监听文件系统 watcher 做热重载（收益低、易抖）。
8. **不要让 handler 闭包持有过期定义**：若把 `def` 捕获在 handler 里，文件更新后命令行为与目录不一致；可以在 handler 里按 `def.name` 在磁盘上重新 resolve 同命令名定义，以磁盘为准，若解析不到则 error。
9. **工作区命令的可见性**：agent-scoped 命令仅对**该 agent** 可见；其他 session 在同一工作区会各自在创建时注册。不同工作区的命令互不影响。子代理没有命令 UI（Client 对 subagent address 返回 `[]`：`dsh-client-ui-commands/src/client/service.ts:63`），跳过安装可省开销。
10. **替代方案（若实测冒烟失败）**：固定全局命令 `/materials <workflow|preset> …` 兜底 + 工作区定义只在 `/materials` 的参数补全/帮助里出现（`input.hint` 可静态提示常用名）。这不会让 `/review-guide` 直接可用，但保证功能完整、零动态注册风险。也可在 bundle 的 `materials` preset 里挂一个专用命令插件（preset 插件挂在 agent scope 下，天然 agent-scoped；`dsh-commands/README.md:54-56`），但该插件不能直接拿到 Agent 对象与当前 cwd 闭包，还是需要配合 host 插件或 `agent/created`，不更简单。

### 2.3 待实测清单（第 2 节）

- [需实测] Desktop 打开新会话（materials preset）时，`.dsh/materials/workflows/*.yaml` 声明的新命令是否出现在 `/` 菜单；输入 `/review-guide …` 是否派发到 handler 且 `rawInput` 正确。
- [需实测] `agent/created` 中通过 `agent.ctx.inject(['commands'], …)` 注册的 `commands/change` 是否触发 Client 目录刷新（首次目录加载若已包含则无需刷新；新增/重载场景必须验证）。
- [需实测] 恢复已有会话（resume）与空白会话切 preset 到 materials 后的命令可见性；重复 agent/created 不重复注册（`installed` Map 防重）。
- [需实测] 工作区删除命令后 `/materials reload` 能撤销（fiber.dispose 生效）并刷新菜单。

---

## 3. 工作区目录解析与会话标识

### 3.1 API（`@deepseek-ai/dsh-working-directory`）

- 服务名 `workingDirectory`，`ctx.workingDirectory` 类型声明见 `dsh-working-directory/src/index.ts:50-52`；base 组合在 `dsh-base/cordis.patch.yml:190-195`。
- **`workingDirectory.get(session): string`**：同步、无文件 I/O；返回"最后一次 Host 移动后的目录；没有移动时是原始项目目录；都没有时是部署默认目录"。实现是 projection `stateOf(session) ?? defaultDirectory`（`dsh-working-directory/src/index.ts:171-180`，projection 注册见 `:139-149`；`init: header => header.cwd ?? null`，`workspace-root/change` 会更新）。**命令 handler 可同步用**。
- **`workingDirectory.ensure(agent, signal?): Promise<string>`**：验证当前目录存在；不存在则恢复原始项目（`agent.session.header.cwd ?? defaultDirectory`），并在 projection 为空时追加 `workspace-root/change`；可能 `agent.inject(...)` 发目录变更通知；失败抛 `WorkingDirectoryError`（`WORKING_DIRECTORY_UNAVAILABLE` 等）。**命令 handler 是 async 的，可在真正写文件前 `await ensure(agent, signal)`**（`index.ts:193-227`；`agent.ctx.fiber.assertActive()` 在 :210/:314，已 dispose 的 agent 不能调）。
- **`workingDirectory.host(session)`**：返回 `{id, cwd}`（非本地执行主机），本地主机时为 `undefined`（`index.ts:182-191`）。当 session 的 `workspace-root/change` 选了远端执行主机（如 SSH exec host），工具调用在该主机的目录运行，而 `get()` 仍是本机目录；`dsh-file-reference-local` 会按 host 切换读取（README/实现说明）。**本包若用 Node 本地 fs 直接写工作区，应在 `wd.host(session) !== undefined` 时明确报错**（"materials workflow 目前仅支持本地工作区"），否则会写错机器；除非 v0.2 明确实现 exec host 适配（超出当前范围）。
- **`agent.session.header.cwd`**：会话**原始**项目目录，不随 `workspace-root/change` 改变；`dsh-timeline/src/command.ts:44-48` 用 `agent.session.header.cwd` 作为 `fs.resolve` 的 cwd（解析 checkpoint 路径）。仅当需要"原始项目"语义时用它；当前工作区用 `workingDirectory.get/ensure`。
- **`agent.session.header` 的 `cwd` 在创建/恢复时必填**：`dsh-api-session-controller/src/agent.ts:304-305` 恢复时若 `header.cwd === undefined` 直接 `ApiSessionNotFound`；新会话创建会传 `cwd`。
- **在工具 execute 中**：`exec.agent` 可能为 `undefined`（`dsh-tools/src/contracts.ts:268-269` "The agent on whose behalf the call runs (set by the agent loop)"；plan-mode 对 `exit_plan_mode` 无 agent 时抛 `ToolContextUnavailableError`，`dsh-plan-mode/src/index.ts:315-320`）。有 agent 时与命令 handler 用同一套：`ctx.get('workingDirectory')` + `agent.session`。当前 v0.1 `index.js:38-46` 的 `resolveWorkspace` 已用 `ctx.get('workingDirectory')?.get(exec.agent.session)`，无 agent 时回退 `process.cwd()`——**建议改成抛错或使用显式 session 参数**：`process.cwd()` 是 DSH 宿主进程启动目录，不是会话工作区，可能把状态写到错误位置。
- `ctx.get('workingDirectory')` 不要求注入（`cordis/src/reflect.ts:296-306`；plan-mode 用 `ctx.get('userQuestions')` 同型：`dsh-plan-mode/src/index.ts:327`）。命令 handler 闭包里的 `ctx` 是插件 ctx（不是 agent.ctx）；`ctx.get('workingDirectory')` 返回全局服务；`workingDirectory.get(agent.session)` 读该 session 的 projection，Agent 参数只是 session 载体。也可以用 `agent.ctx.get('workingDirectory')`，但插件 ctx 已足够。
- **命令 handler 是否可 async 获取**：是。handler 可 async；`ensure` 返回 Promise，内部串行化同一 session 的目录操作并受 `signal` 控制（`index.ts:204-227,364-378`）。注意它会 append `workspace-root/change` 与可能的通知（副作用），纯只读/预览路径可只用 `get`，写操作再用 `ensure`。
- **会话稳定标识**：`agent.session.id` 与 `agent.id` 相同（`dsh-agent-loop/src/agent.ts:135-143` 构造 `id: SessionId` 且 `session` 是该 id；`dsh-agent/src/index.ts:440-442` 校验 `id === agent.session.id`）；类型是 branded `SessionId`（字符串）。命令的 scoped layer key 是 **Agent 实例**（不是 sessionId）；resume 会创建新 Agent 实例（同 SessionId），旧实例/层在 dispose 后消失，因此命令需在每次 `agent/created` 重新安装。remote 调用里 Client 传 sessionId，Host 端按 agent 解析（见 §1.2）。
- **命令 handler 的运行边界**：命令由 UI 直接触发，**不经过工具的 sandbox/permission/pre-execute/guard 管线**；handler 里的 Node `fs` 写不受工具沙箱限制。因此引擎必须在 handler/tool 内自己做工作区包含校验与目录契约（`_dsh/`、`deliverables/`、`evidence/`）和原子写；不能依赖 DSH 沙箱替它守边界。工具侧同理：v0.1 的 engine 用 Node fs 直接写（非 `ctx.fs`/exec host），`ctx.tools.guard` 只约束模型的文件工具调用。

### 3.2 建议 helper

```js
async function resolveWorkspace(ctx, agent, signal) {
  if (!agent) throw new Error('materials-workflow 需要调用它的 agent 会话才能定位工作区。')
  const wd = ctx.get('workingDirectory')
  if (!wd) {
    const cwd = agent.session.header.cwd
    if (!cwd) throw new Error('当前会话没有工作区目录记录。')
    return cwd
  }
  if (typeof wd.host === 'function' && wd.host(agent.session) !== undefined) {
    throw new Error('materials-workflow 目前仅支持本地工作区（当前会话的会话工具运行在远端执行主机）。')
  }
  // 写操作：校验/恢复；失败抛 WorkingDirectoryError，由调用方转成可读错误
  return await wd.ensure(agent, signal)
}
```

只读预览可用 `wd.get(agent.session)`（无 I/O、不产生日志）；不要把 `process.cwd()` 当 fallback 写状态。

---

## 4. 子代理模型：如何保证"所有角色与子代理统一使用主会话模型"

### 4.1 继承与覆盖链（[已核实] 源码）

1. **默认继承**：`dsh-subagent/src/child-agent.ts:66-91` `resolveChildAgentOptions(parent, requested, childDepth)`：
   ```ts
   const selection = parent.model.current()
   const { maxTokens } = parent.options
   const resolved = { ...selection, ...(maxTokens !== undefined ? { maxTokens } : {}), ...requested, subagentDepth: childDepth }
   // 若 provider/model 变了且 requested.reasoningEffort 未给，则删除继承的 effort
   ```
   `manager.ts:390` 在本地子代理启动时调用它；`initialModel = requireInitialModel(agentOptions)`（`:391`）并持久化 `model/selection`（`:1063`）。`parent.model.current()` 是"pending choice → 最新 request 的 choice → live agent.options"（`dsh-agent/README.md:51-58`）。因此**默认子代理 = 父会话当前模型（含 reasoning effort）+ 父 maxTokens**。
2. **工具层覆盖**（`dsh-tool-subagent/src/index.ts`）：
   - `config.agentOptions`：可配 `provider`、`model`、`reasoningEffort`、`maxTokens`（`README.md:45-54`；`src/index.ts:59-...` 有 schema/校验）。
   - `config.modelSelection === true`：向模型暴露可选 `provider`/`model`/`reasoning_effort` 参数（`src/index.ts:251-265`）；调用带这些字段时 `requestedAgentOptions` 校验并叠加（`src/model-selection.ts:126-151`）。schema 中 `provider/model` 描述为"Set it with `model` only when the task requires a specific model."（`src/index.ts:251-265`）。
   - `config.modelSelection` 默认 `false`（`src/index.ts:88` `z.boolean().default(false)`；README `:49`）；不带时调用里的 route 字段会被 `requestedAgentOptions` 以 `MODEL_SELECTION_DISABLED` 拒绝（`model-selection.ts:133-136`）。
   - `config.modelDiscovery` 默认 false；`true` 时额外注册 `list_subagent_models`（`src/index.ts:189`；README `:50,77`）。
   - Host `subagentModelSelection.defaultModel`：**仅当工具 `modelSelection === true`、provider 无 `agentRouteDefaults`、且工具未配 `agentOptions.provider/model` 时**，替换无路由字段调用的父继承（`src/index.ts:191-200,287-310`；README `:79`；`model-selection-settings.ts:22-70`）。`defaultRoute()` 本身不检查 `enabled`，但工具只在 `modelSelectionEnabled` 为真时读它（`:196`），所以 `modelSelection:false` 时 Host 的 `defaultModel` 被完全忽略。
   - Provider `agentRouteDefaults`：`spawn` 未定义（`dsh-subagent-spawn-in-process/src/index.ts:19-45` 只有 capabilities/name/inheritsParentContext/continuable）；`fork` 也未查到定义。spawn 的 `capabilities = {agentOptions:true, agentPreset:true, depthLimit:true}`，`inheritsParentContext=false`，`continuable=true`。
3. **调用点**：`execute` 里 `parentSelection = parent.model.current()`（`src/index.ts:294`）；`requiresRoutePreflight` 只在显式路由、配置了 `agentOptions` 的 LLM 字段或 Host `defaultModel` 存在时为真（`:295-298`）；最终 `request` 仅在 `requestedChildAgentOptions !== undefined` 时携带 `agentOptions`（`:334-340`）。当 `modelSelection:false` 且无 `config.agentOptions` 时，`requestedAgentOptions(undefined, {}, false, …)` 直接返回 `undefined`（`model-selection.ts:133`），于是 `spec.agentOptions` 为 undefined，完全走父继承。
4. **当前部署事实**：
   - base 默认 `tool-subagent` 未设 `modelSelection`（即 false）：`dsh-base/cordis.patch.yml:433-446`（fork 同样无）。
   - 但 **Web/Desktop 的标准预设显式开启**：`dsh-web-app/presets/standard.patch.yml:88-103`、`ptc.patch.yml:88-104`、`cordis.patch.yml:84-104` 中 `tool-subagent` 为 `modelSelection: true, modelDiscovery: true`；`tool-subagent-fork` 无。
   - Host 设置服务在 Web/Desktop 组合中加载：`dsh-web-app/cordis.patch.yml:63-67`（`'@deepseek-ai/dsh-tool-subagent/model-selection-settings'`）；默认 `enabled: false, allowedModels: [], defaultModel: undefined`（`dsh-tool-subagent/src/model-selection-settings.ts:34-38`）。Desktop profile 的 `cordis.patch.yml` **没有**配置 `subagentModelSelection`（已读全文 225 行）。
   - **本仓库** `cordis.patch.yml:66-72` 的 materials 预设当前写着 `modelSelection: true`、`modelDiscovery: true` → 这使模型可以按角色/任务选模型，且暴露 `list_subagent_models`；与需求 §5.3 "所有角色与子代理统一使用主会话模型，不做按角色模型路由"（`REQUIREMENTS-v0.2.md:127`）冲突。**必须改**。
5. **Agent Team / 其他子代理入口**：`dsh-tool-agent-team` 的 teammate 就是 subagent（`src/index.ts:24-32` 注释 "Team reused subagent creation"；`dsh-agent-team` 管理共享任务板，无模型路由字段）；`dsh-tool-subagent-control` 的 `send_message`/`wait` 等无模型参数。子代理模型选择的人类 UI 控制 API `selectModel`（`dsh-subagent/src/control.ts:23-27`、`manager.ts:707+`）不是模型工具暴露的；不影响"模型不能自选路由"的结论，但人类仍可经 UI 改某个子代理模型——若需求要求绝对统一，需要在规格/运维层面说明（v0.2 不提供 UI，故默认路径无此操作）。

### 4.2 强制统一主会话模型的推荐配置

目标：所有由本 workflow 派生的角色/子代理（含嵌套）在启动时都拿到主会话当时的模型与 effort。

1. **materials 预设的 `tool-subagent`**（`cordis.patch.yml:66-72`）：
   ```yaml
   - id: tool-subagent
     name: '@deepseek-ai/dsh-tool-subagent'
     config:
       provider: spawn
       toolName: subagent
       modelSelection: false      # 或删掉该行（默认 false）
       modelDiscovery: false      # 或删掉该行（默认 false）
       # 不写 agentOptions.provider / agentOptions.model / agentOptions.reasoningEffort
       # 不写 agentPreset / allowedAgentPresets（避免切到开了 modelSelection 的子预设）
   ```
   （`tool-subagent-fork` 若需要可加但默认无 modelSelection；`tool-subagent-control` 不变。`modelDiscovery: false` 同时避免 `list_subagent_models` 这个会诱导模型按模型挑任务的工具进入 schema。）
2. **不要配置 `subagentModelSelection.defaultModel`**（Desktop profile 当前未配；本包也不应通过 bundle 去覆盖用户的 Host 设置）。若用户的 profile 自己配了 `defaultModel`/`enabled: true`，只要材料预设的 tool 是 `modelSelection:false`，该 tool 就不读默认路由/授权列表（`src/index.ts:195-200,289-293`）；不过用户其他预设里的子代理不在本包控制范围。
3. **子代理预设**：不设置 `agentPreset` 时，子代理继承父的当前预设 revision（`dsh-subagent/src/child-agent.ts:105-121` 的 `childSessionMeta`：`agentPreset = selectedPreset ?? parent.ctx.get('agentPresets')?.composedPreset(parent.ctx)`），因此孙代也继承同一 materials 预设的 `modelSelection:false` 配置。若将来为某个角色单独设 `agentPreset`，必须确保那个预设里的所有 `tool-subagent` 实例也不会放开模型选择，否则"孙代理"可另选模型（父会话模型在子代理里继续被继承，但模型可显式传 route）。
4. **说明与约束**：
   - 子代理的模型在**创建时**从父 `model.current()` 捕获；之后父会话切换模型不会追溯改变已存在的子代理（除非人类经控制 API `selectModel`）。若"统一"要求一个 run 内全程一致，建议在规格里写明"以主会话在派发时的当前模型为准"；或者在 run 启动时记录 `provider/model/reasoningEffort` 到 run 元数据并在 `/materials status`/证据中展示；避免 run 中途切换模型产生混合模型证据（这是规格/产品决策，不是 DSH API 强制）。
   - `maxTokens` 也随父继承（`child-agent.ts:81-84`），effort 也随父继承（同 route 时）；`provider/model` 变化且未显式给 effort 时会清掉继承的 effort（`:88-89`）——在本配置下不发生路由变化。
   - `maxDepth` 与并发：工具 `maxDepth` 缺省读 Host `subagent.maxDepth`（README `:54,64`；Desktop profile 配了 `maxDepth: 2, maxActiveSubagents: 128`：`%DSH_PROFILE_DIR%\cordis.patch.yml:216-220`）。材料预设未设 `maxDepth`，因此上限是宿主设置 2 层；需求期望"默认 4–8 个子代理并发、1000+ 单元"——并发由编排器自己控制同时派发数（host 总上限 128），不要把 host 上限当业务预算。
   - 运行时验证方式（装包后）：在 materials 预设会话里让模型调用 `subagent`，检查子会话 `AgentOptions`/`model/selection` 与父一致；或临时把 Host 设置 `enabled:true, allowedModels:[另一路由]`、确认 `subagent` schema 无 `provider/model` 字段且显式传参报 `MODEL_SELECTION_DISABLED`（`model-selection.ts:133-136`）。

### 4.3 风险/开放问题

- [需实测] Web/Desktop 的"预设切换"是否允许 materials 会话沿用标准预设的 subagent 工具？本包通过独立 `materials` 预设挂自己的 `tool-subagent`；若用户不在 materials 预设而直接用默认预设，则模型仍可用标准预设里 `modelSelection:true` 的 `subagent`。若要求"本插件所在工作区即统一"，需在规格中限定"materials 预设内"或由 Host 管理设置强制关闭；bundle 无法可靠改写其他预设的 config（patch 可 id-target 覆盖但会影响用户全局预设，需谨慎，属部署策略）。
- [需实测] Host `subagent-model-selection-settings` 服务若被用户启用并配置其他 `allowedModels`，在 materials 预设 `modelSelection:false` 下是否完全无影响（源码路径应忽略；实测确认无其他面暴露模型选择，如 UI 子代理面板可改模型）。
- 需求说"所有角色与子代理统一使用主会话模型，不做按角色模型路由"：本包**不定义按角色的模型字段**；roles 只是 prompt/任务分配；模型继承由 DSH 默认保证。建议在规格中明确"chat 模型的显式 `provider/model` 参数不提供给模型（modelSelection:false），并隐藏 `list_subagent_models`"。

---

## 5. TLA+ 工具链（本机实测与落地方案）

### 5.1 本机现状（[已核实] 2026-12-30）

| 项 | 结果 |
|---|---|
| PATH `java` | `C:\Program Files (x86)\Common Files\Oracle\Java\java8path\java.exe`；`java -version` = **1.8.0_511**（`C:\Program Files (x86)\Java\jre1.8.0_511`，仅 JRE，无 javac；`JAVA_HOME` 未设） |
| PATH `tlc`/`tla2tools`/`apalache` | 无 |
| 搜索 `D:\Tools`、`D:\AI_Lab`、`D:\Software_Files`、`D:\SecTools`、`D:\Lab`、`D:\tmp`、`D:\work` 等（深度 5） | 未发现 `tla2tools*.jar`、`tlc*.jar`、`apalache*.jar`、`tlc.bat` |
| WSL 默认 Ubuntu-26.04 | `/usr/bin/java` = **OpenJDK 25.0.5.1**（2026-11-17） |
| 其他 WSL | Ubuntu-22.04 无 java；kali-linux 有 OpenJDK 25.0.3 |
| Windows Node/npm/pnpm | `node v24.16.0`、`npm 11.13.0`、`pnpm 11.24.0` |
| DSH 内嵌 Node | Electron-as-node `v24.22.3`（Electron 44.11.5） |
| tla2tools | 本机原本没有；调研中下载到 WSL `/tmp` 做冒烟（随后 WSL 重启 `/tmp` 被清空，见下） |

### 5.2 下载源与版本（[已核实] 网络可达性）

- TLA+ 最新 release（GitHub API `repos/tlaplus/tlaplus/releases/latest`）：**v1.8.0 "The Clarke"**，published `2026-12-27T01:50:02Z`；asset `tla2tools.jar` size **4,515,185**，GitHub API 给出的 `digest`：`sha256:660e7b331afbf57249801377f8352d12d953c838bf94e1dedd6b4c42bc6766c8`。
- `https://nightly.tlapl.us/dist/tla2tools.jar`：Windows `Invoke-WebRequest -Method Head` → **200**，`Content-Length: 4515185`；WSL `curl -sIL` → 200。
- GitHub 直链 `https://github.com/tlaplus/tlaplus/releases/latest/download/tla2tools.jar`：Windows `HEAD` 20s 超时（本机到 GitHub release 慢/不稳）；**WSL curl 到 v1.8.0 直链**：302 → `release-assets.githubusercontent.com` → 200，`content-length: 4515185`（可达，但耗时长）。
- npm registry 可达；`api.github.com` 可达。
- 实测 nightly jar 的 sha256 = `660e7b331afbf57249801377f8352d12d953c838bf94e1dedd6b4c42bc6766c8`，与 v1.8.0 release asset digest 一致（两者当前同一构建）。**脚本应固定版本/SHA-256 并校验**，不要盲信 nightly 漂移。
- **TLA+ 官方 README（[外部]，https://github.com/tlaplus/tlaplus）**："The TLA⁺ tools require Java 11+ to run."；搜索到的第三方 pin 记录显示 1.8.0 jar 由 Temurin 17 构建。→ **Windows 的 JRE 8 不能运行 v1.8.0**（未在 JRE8 上直接执行：jar 已被 WSL 清理；结论基于官方要求 + class 文件版本推断，标 [外部]/[推断]）。若要 Windows 原生运行，需另装 JDK/JRE 17+（如 Temurin 17 zip 解压到 `D:\Tools\`，脚本用 `TLA_JAVA_HOME`/`JAVA_HOME` 指定）。
- **Apalache**：未安装；本次未验证其 GitHub 可达性；建议 v0.2 只依赖 TLC（Apalache 需要 Java 17+、额外下载 ~100MB 级，收益低）。

### 5.3 实测冒烟（[已核实]）

在 WSL Ubuntu-26.04（默认）执行（当时 `/tmp/tla2tools.jar` 为 4,515,185 bytes）：

```bash
# 下载（耗时数分钟；本机到 nightly 约几十 KB/s；可重试/断点续传）
curl -sL -C - -o /tmp/tla2tools.jar https://nightly.tlapl.us/dist/tla2tools.jar
sha256sum /tmp/tla2tools.jar   # 660e7b331afbf57249801377f8352d12d953c838bf94e1dedd6b4c42bc6766c8

# 最小规约
cat > /tmp/tla-smoke/Hello.tla <<'EOF'
---- MODULE Hello ----
EXTENDS Naturals
VARIABLE x
Init == x = 0
Next == x < 3 /\ x' = x + 1
Spec == Init /\ [][Next]_x
Inv == x >= 0
====
EOF
cat > /tmp/tla-smoke/Hello.cfg <<'EOF'
SPECIFICATION Spec
INVARIANT Inv
EOF
java -cp /tmp/tla2tools.jar tlc2.TLC -workers 2 -config Hello.cfg Hello.tla
```

输出要点：`4 states generated, 4 distinct states found, 0 states left on queue. The depth of the complete state graph search is 4.`，exit 0。失败教训：初始规约忘了 `EXTENDS Naturals`，`>=`/`+` 解析失败（TLA+ 算术在 Naturals 模块）——正式规约记得 `EXTENDS Naturals`（或 `Integers` 等）。

**重要环境坑 [已核实]**：下载并跑通 TLC 后约 1 分钟，WSL 内 `/tmp/tla2tools.jar` 与 `/tmp/tla-smoke` 消失（同时观察到 WSL 的 `systemd-private-*` 目录时间更新，符合 WSL 实例重启/`/tmp` 为临时卷的行为）；**Unix `/tmp` 不是持久缓存**。**脚本必须把 jar 放在持久目录**：如 `~/.cache/tla2tools/tla2tools.jar`（WSL `$HOME`）、或仓库 `formal/tools/tla2tools.jar`（`.gitignore` 排除）；不要把 jar 提交进仓库（4.5 MB；按需下载 + SHA 校验）。`-metadir` 也放持久/独立目录（或每次临时目录），避免把状态文件混进仓库；`-noGenerateSpecTE` 避免生成 `*_TTrace_*.tla`（实测默认会生成一个 trace exploration spec 文件）；`-cleanup` 清理状态目录。

### 5.4 TLC 选项（来自 `tlc2.TLC -help`，[已核实]）

- `-config file`：配置（默认 `SPEC.cfg`）
- `-workers num`：worker 数（`-workers 2` 实测可用；`auto` 在部分版本支持，保守用数字或脚本可配）
- `-cleanup`：结束后清理状态文件
- `-noGenerateSpecTE`：不生成 trace exploration spec（否则 cwd 出现 `*_TTrace_*.tla`）
- `-metadir path`：状态/元数据目录
- `-deadlock`：**禁用**死锁检查（"if specified DO NOT CHECK FOR DEADLOCK"）。TLC 默认把死锁当错误；若规约存在合法终止状态（无后继），需在 cfg 设 `CHECK_DEADLOCK FALSE` 或传 `-deadlock`，否则失败。
- `-coverage minutes`、`-dump format file`、`-dumpTrace format file`：可用于证据导出（可选）。
- 退出码：不变量/属性违反或解析失败为非 0（脚本用 `set -e` 传递）；成功以摘要文本 + exit 0 判定。**建议脚本同时捕获 stdout/stderr 到 `formal/results/…` 或临时文件并 grep 关键摘要**（TLC 错误摘要含 `Error:`、`Invariant … is violated`）。

### 5.5 建议的脚本设计（task-7 实现参考，不在此落地）

目标：Windows 与 Linux 都能复现；不提交 jar；固定 SHA；优先用本机 Java ≥ 11，否则用 WSL 或 `TLA_JAVA_HOME`；离线可复用缓存。

**`formal/run-tlc.sh`（WSL/Linux）**：
```bash
#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/.." && pwd)"
JAR="${TLA2TOOLS_JAR:-$HOME/.cache/tla2tools/tla2tools.jar}"
SHA="660e7b331afbf57249801377f8352d12d953c838bf94e1dedd6b4c42bc6766c8"
URL="${TLA2TOOLS_URL:-https://github.com/tlaplus/tlaplus/releases/download/v1.8.0/tla2tools.jar}"
if [[ ! -f "$JAR" ]]; then
  mkdir -p "$(dirname "$JAR")"
  curl -fL --retry 3 --max-time 600 -o "$JAR.part" "$URL" && mv "$JAR.part" "$JAR"
fi
echo "$SHA  $JAR" | sha256sum -c -            # 校验固定版本
java -version 2>&1 | head -1                  # 需 >= 11；不在脚本里解析也行，直接让 TLC 报错
spec="${1:-MaterialsWorkflow}"; shift || true
metadir="${TLC_METADIR:-$HOME/.cache/tla2tools/meta/$spec}"
mkdir -p "$metadir"
cd "$here"
exec java -cp "$JAR" tlc2.TLC -workers "${TLC_WORKERS:-2}" -cleanup -noGenerateSpecTE \
  -metadir "$metadir" -config "$here/$spec.cfg" "$here/$spec.tla" "$@"
```
（若规约有意终止，cfg 写 `CHECK_DEADLOCK FALSE`，不要全局加 `-deadlock` 以免掩盖真正的意外死锁。）

**`formal/run-tlc.ps1`（Windows）**：
1. 定位 jar：`$env:TLA2TOOLS_JAR` → `$env:USERPROFILE\.cache\tla2tools\tla2tools.jar` → `formal\tools\tla2tools.jar`；不存在则用 `curl.exe -fL --retry 3 -o ...` 下载 v1.8.0 直链并校验 `Get-FileHash -Algorithm SHA256` 等于固定值。
2. 选 Java：若 `$env:TLA_JAVA_HOME\bin\java.exe` 存在用它；否则对 PATH `java` 跑 `java -version` 解析主版本（`1.8.x` → 8，`25.x` → 25）；main < 11 时：
   - 若 `wsl.exe -d Ubuntu-26.04 -- java -version` 可用，则把仓库路径转 WSL 路径（`wsl.exe wslpath -a <here>`）并调用 `wsl.exe -d Ubuntu-26.04 -- bash <wslpath>/formal/run-tlc.sh <spec>`；jar 放 WSL 的 `~/.cache`（在 WSL 内下载/校验），`-metadir` 也放 WSL 本地盘（避免 `/mnt/d` 9p 慢）。
   - 否则报清晰错误：`需要 Java 11+ 或 WSL；可安装 Temurin JRE 17 并设置 TLA_JAVA_HOME`。
3. 若 `java` ≥ 11 在 Windows 本机运行，直接 `& $java -cp $jar tlc2.TLC ...`，exit code 原样返回。
4. 可选：`-Dfile.encoding=UTF-8` 避免中文输出乱码（TLA 规约/注释建议纯 ASCII，降低 Windows 编码风险）。

**CI（后续）**：`actions/setup-java@v4` + Temurin 17；缓存 `~/.cache/tla2tools`；运行 `bash formal/run-tlc.sh <Spec>`；固定 jar SHA。当前需求只要求本地脚本可复现，CI 后续再加（`REQUIREMENTS-v0.2.md:182,194,271`；`ROADMAP.md:22,29`）。

**建议脚本接口**：`formal/run-tlc.sh [SpecName]`（默认跑全部，如 `run-all.sh` 遍历 `formal/specs/*.cfg`）；输出机器可读结果（`formal/results/<spec>.json`：spec、jar sha、java version、exit code、states、distinct、depth、pass）供证明包/发布门禁引用。TLC 的 `-dump`/`-coverage` 可按需，不必一开始就复杂。

### 5.6 给 TLA 规约/建模的接口约束（来自本次 API 事实）

- 状态机/并发/崩溃/审批/幂等语义由引擎实现（文件锁 + 原子 rename + CAS + 落盘顺序），TLA 建模应对应这些原子动作；不要把 DSH 的 session/命令日志当作状态源（引擎状态在工作区文件：`_dsh/`、`run/.workflow/state.json`、证据等）。命令 `--yes` 唤醒前必须先落盘完成——模型层面对应"创建 run 的原子事务完成后，才允许派发 worker"。
- "并发提交先通过者生效"对应：锁内读 version/stage → 校验 → 原子写并递增 version；后者看到 version/stage 已变 → 返回 `STATE_CHANGED`，不写。TLC 可建 N 个提交者 + 锁/版本；"无锁"负对照应能出现双推/覆盖（验证模型确实能抓 bug）。
- "崩溃后状态保持最后原子提交"：在 TLA 中把提交建模为原子的 `state' = new; version' = version+1`；可在负对照把写拆成"partial"暴露。注意 DSH 参考原子写不 fsync，严格崩溃持久性需引擎自己 `fsync` 或声明"原子可见性，不保证掉电后仍保留最后一次提交"；规格/证据必须诚实（见 §7.4）。
- "审批仅经真人记录生效"：可将审批记录建模为外部输入 action，只有带有效 approval token/记录（由 `materials_approve` 的 userQuestions 回答写入）才允许 transition；命令 handler 的 `--yes` 不是审批（审批阶段仍必须真人提问）。TLC 的审批 action 不应允许模型/worker 直接触发。

---

## 6. `yaml` 依赖可行性

### 6.1 运行时与版本（[已核实]）

- PATH：`node v24.16.0`、`npm 11.13.0`、`pnpm 11.24.0`；`npm view` 可用（registry 配置指向 npmmirror，registry.npmmirror.com 可达）。
- DSH 运行插件的 Host Node 是 Electron 内嵌 `v24.22.3`；`@deepseek-ai/dsh` 的 `engines` 为 `^24.22.3 || >=26.13.1`（`dsh/package.json:190-192`）。插件 `yaml` 在 Node 24 上完全兼容。
- `yaml` 最新：**2.9.1**（`npm view yaml version`）；`engines: {node: ">= 14.6"}`；`license: ISC`；`type: commonjs`；`main: ./dist/index.js`；`exports` 有 `node`/`browser` 条件；`dist.unpackedSize ≈ 686 KB`。它同时支持 ESM `import { parse, parseDocument } from 'yaml'`（CJS 互操作）。也可锁 `^2.9.1`；`2.9.0` 在 profile 已存在但不要依赖它。
- 现有仓库：`package.json` 无 `dependencies`；`.gitignore` 已含 `node_modules/`、`*.log`；当前仓库没有 `package-lock.json`。`engines` 未声明（可加 `"engines": {"node": ">=20"}` 或与 DSH 对齐；非必须）。

### 6.2 关键坑：`link:` 插件的依赖解析（[已核实] 本机实验）

- Desktop profile `package.json`：`"dsh-materials-workflow": "link:D:/AI_Lab/dsh/plugins/dsh-materials-workflow"`（`%DSH_PROFILE_DIR%\package.json:13`）；`%DSH_PROFILE_DIR%\node_modules\dsh-materials-workflow` 是指向仓库的 **Junction**。
- `%DSH_PROFILE_DIR%\node_modules\yaml` 已存在（2.9.0，hoisted 的传递依赖）。
- 但 Node 从插件真实路径解析依赖：在 `D:\AI_Lab\dsh\plugins\dsh-materials-workflow` 下执行 `node --input-type=module -e "await import('yaml')"` → **`ERR_MODULE_NOT_FOUND: Cannot find package 'yaml' imported from D:\AI_Lab\dsh\plugins\dsh-materials-workflow`**；从 `%DSH_PROFILE_DIR%` 下执行则成功解析到 2.9.0。仓库目录当前没有 `node_modules`、没有 lockfile。
- 因此：**只加 `dependencies` 不装本地 node_modules，在 `link:` 开发模式下 `import 'yaml'` 会失败**。发布 npm 包后由 profile 的 pnpm/npm 安装依赖时才自动装到 profile store；但本地 `link:` 不会替被链接目录安装依赖。
- 另：DSH 自身依赖 `js-yaml`（`dsh/package.json:97`），但那是 DSH 的依赖，不是本插件的；不能从插件 import `js-yaml`（不在插件 node_modules 且不是包自身依赖）。

### 6.3 建议

1. `package.json` 增加 `"dependencies": { "yaml": "^2.9.1" }`；不要加其他运行时依赖（TLA 工具链不随包分发；锁/原子写用 Node 内置；`@deepseek-ai/*` 不加入依赖）。
2. 本地开发/测试：在插件目录执行 `npm install`（生成 `node_modules/` 与 `package-lock.json`）；`node_modules/` 已被 `.gitignore` 忽略，**不要提交**；`package-lock.json` 建议提交以固定传递依赖（`yaml` 无运行时依赖，体积小）；"不要把安装结果写进 repo"——本次调研未执行安装、未改 package.json。
3. 发布：`npm pack --dry-run` 确认打包不含 `node_modules`（`files` 白名单里没有 `node_modules`，npm 自动排除）；`dependencies` 会写进 tarball 的 manifest，安装时自动拉取。package `files` 目前包含 `index.js, engine.js, cordis.patch.yml, workflows, templates, locale, docs, icon.svg, README.md`；新增 `src/`、`formal/`、`presets/`、`rubrics/`、`scripts/` 时记得按发布需要更新 `files`（`formal/` 的 TLA 规约/脚本是仓库资产，是否随 npm 包分发由发布规格决定；至少 `formal/` 应保留在 git 仓库用于本地复现）。
4. 解析建议：`import { parseDocument } from 'yaml'`（带 `prettyErrors`、重复 key 检测；`parseDocument(text, { uniqueKeys: true })` 默认即检测重复 key；需要 YAML merge key `<<` 时显式 `merge: true`）。JSON 是 YAML 1.2 子集，`yaml` 可直接解析 `.json`（仍建议按扩展名分流/显式错误信息）。解析后必须做自有 schema 校验：白名单字段、类型、枚举、命令名校验、禁止未知操作符字段/任意 JS；不要把 YAML 解析结果直接当可执行配置。`yaml` 支持锚点/别名与自定义 tag，如要禁止可用 `parseDocument(..., { customTags: [], merge: false })` 并按需拒绝 alias；文档里写明"定义文件不接受任意 JS/tag"。
5. 失败降级：若 `yaml` 未安装（旧安装/未装依赖），`import` 会在插件加载时失败导致整个插件不加载——发布时确保 `dependencies` 正确；本地测试脚本可在缺依赖时给出明确提示（错误消息包含 `yaml`）。是否改为动态 `import('yaml')` 降级支持仅 JSON 由实现决定；v0.2 要求 YAML 主路径，直接静态依赖即可。

---

## 7. 文件锁与原子写（跨进程、崩溃恢复）

### 7.1 官方参考实现：`@deepseek-ai/dsh-atomic-write`（[已核实] 源码，v0.4.0-rc.1）

本机 DSH 自己就用一套很克制、经过测试的协议；建议**复刻其协议**（不运行时 import 宿主包）：

- **原子写** `writeFileAtomic(filename, content, {mode})`（`dsh-atomic-write/src/index.ts:75-90`）：
  1. `mkdir(dirname, {recursive:true, mode?})`；
  2. 同目录随机临时文件 `${filename}.${randomBytes(6).hex}.tmp`，`writeFile(temp, content, {mode, flag:'wx'})`；
  3. `rename(temp, filename)`；Windows 上对 `EACCES`/`EBUSY`/`EPERM` 瞬时错误做有界指数退避重试（初值 20 ms，上限 200 ms，最多 8 次；`:14-39`）；
  4. 任何失败 `rm(temp, {force:true})` 后重抛。读者不需要锁，永远看到旧或新完整内容。
  - `mode` 必填（`0o600`/`0o644` 由调用方决定；DSH 习惯 `0o600`）；`wx` 防止跟随临时路径上的符号链接；同目录保证 rename 同文件系统；rename 会替换目标符号链接本身而不是写穿。
  - **不做 fsync**（`:80-81` TODO；README `:12,124`："Atomic, not durable — no fsync of the file or its directory, so after a crash the rename may be observed unwound."）。
- **跨进程写锁** `withFileLock(filename, operation, {waitMs?, signal?})`（`:252-287`）：
  - 锁文件 = `<filename>.lock`；`await writeFile(lockPath, `${process.pid}\n`, {mode:0o600, flag:'wx'})` 原子创建（`wx` 在本地 NTFS/ext4 是原子的独占创建）。
  - 争用识别：`EEXIST` → 争用；`EPERM` 时用 `lstat(lockPath)` 复核存在才算争用（Windows 独占创建可能报 EPERM）；Windows 上对一次未证实的 EPERM 重试一次（`:93-104,267-272`）。
  - 退避：20 ms 起、×2、上限 200 ms；默认 `waitMs = 2000`；超时抛 `FileLockError`（`FILE_LOCK_TIMEOUT`，带 `lockPath`）（`:180-225,258-280`）。
  - **持有者死亡接管**（`:106-173`）：读锁记录，仅当严格匹配 `/^\d+\n$/`、PID 合法（>0, ≤0x7fffffff）、不是自己、且 `process.kill(pid, 0)` 抛 `ESRCH`（确认不存在）时，创建 claim 文件 `<lockPath>.takeover-<sha256(record).slice(0,16)>`（`wx`），在 claim 保护下**重读锁记录仍相同、PID 仍不存在**，才 `rm(lockPath)`，最后 `rm(claim)` 并立即重试。`EPERM`（进程存在但别的用户）不接管；记录不完整/空不接管；PID 被活进程复用的锁不接管（只能超时，操作者人工确认后删锁）。
  - 释放：`finally { await rm(lockPath, {force:true}) }`（仅在成功获取后）。
  - 明确限制（README `:57-63,124-128`）：锁父目录必须存在；PID 探活只在**同一主机、同一 PID 命名空间**成立——跨主机共享网络盘（SMB/NFS）或跨容器共享卷不支持；进程在持锁时崩溃留下锁文件，下一次写者接管；记录空/不完整或 PID 复用则永久卡住，需要人工删锁；持锁进程若再启动别的写者，需自己收尾/让后继能找到它们。
- 本机 profile/插件中**没有** `proper-lockfile` 或类似依赖（已搜全部 `@deepseek-ai/*` 的 dependencies 与源码：只有 `dsh-atomic-write` 与 session persistence 的 flock/semaphore 实现；`dsh-atomic-write` 的 package.json `dependencies` 为空，README 自述"depends only on dsh-error"，源码 import 了 `HarnessError`，但运行时随宿主解析，不构成插件依赖）。`proper-lockfile` 不是必需；若引入反而多依赖且其锁策略基于 mtime/heartbeat，未必比 PID 探活适合"同机多进程"。

### 7.2 推荐协议（engine 内实现，Node 内置模块）

**文件布局建议**：每次 run 目录 `runs/<runId>/`（或 v0.2 `_dsh/runs/<runId>/`）；状态 `.workflow/state.json`；锁 `.workflow/state.json.lock`；提交/审批等写操作都在 `withFileLock(statePath, ...)` 内完成"读 → 校验/幂等/CAS → 原子写"。运行创建的唯一性用 `mkdir(runDir)`（EEXIST 即已存在）或锁 `<runsDir>/.create.lock` 保护 id 分配；不要用"先检查存在再 mkdir"的非原子序列。

**锁记录**：建议保持 `<pid>\n` 单行（与 DSH 一致，接管判定简单可靠），可选额外诊断写日志而非锁文件；若要加主机名/时间/随机 token，必须同步调整 `holderExited` 的解析与 takeover 的相等比较（并确保旧记录兼容），否则会破坏接管安全性。时间戳/心跳**不能替代** PID 探活：只看"锁文件年龄"会误删被暂停/长任务 hold 的活锁。

**关键边界**：
- 锁只在**状态读改写**的短事务内持有；不要跨模型调用、子代理运行、文件提取/渲染长任务持锁（DSH `withFileLock` 文档也强调 `waitMs` 要按操作时长设置：`:198-206`）。长任务完成后再取锁提交结果。
- 锁只串行化"写者"；读者无锁读原子文件即可。若读取跨越多个文件需要一致快照，应在读端校验 version/哈希或同样拿锁短读。
- 同机多进程（多个 DSH 会话/命令 handler/CLI 夹具并发跑同一 run）是目标场景；网络盘/跨主机共享工作区不支持（文档/错误提示）。
- 锁与 rename 的原子性前提：本地文件系统；Windows 的 `rename` 可覆盖已有文件；`wx` 创建是原子的；杀毒/索引器可能造成瞬时 EACCES/EBUSY/EPERM（故重试）。`fsync` 策略见下。
- `process.kill(pid, 0)` 在 Windows 上 Node 可用（libuv 探活）；权限不足时 EPERM 视为"活着"（不接管）。持锁进程中若 PID 被复用且旧锁残留，可能永久等待——提供可读错误 + 人工删锁说明（`/materials doctor` 可报告 stale lock 文件与持有 PID）。

**崩溃恢复**：
- 原子 rename 保证不会读到半写状态；崩溃后残留 `.tmp` 文件 → 在启动/取得锁后清理本 run 目录下符合 `${stateFile}.*.tmp` 的临时文件（或保守记录并清理）；不要误删其他 run。
- 残留 `.lock` → 下一次写者按 PID 探活/claim 接管；若 PID 恰好被复用或记录损坏 → 报 `FILE_LOCK_TIMEOUT` + lockPath + 记录内容；文档给出人工恢复步骤（确认无写入者后删除 lock 与可能的 `.takeover-*` claim）。
- 接管 claim 文件：DSH 的 claim 文件内容也是 `${process.pid}\n`（`:150`）；claim 残留会阻止后续接管（`EEXIST`）。如果持有 claim 的进程也死了，DSH 不做自动回收（README `:126`）。我们可以在取得锁（无 lock 文件）时清理无主 claim；或在超时错误里提示。不要用 age 任意删 claim，除非确认其 PID 已死且与锁记录 hash 对应——按需实现并写测试。
- **fsync/持久性**：DSH 参考实现明确"原子但不持久"（掉电后 rename 可能回退）。需求 §8.4 / §8.3 "崩溃后状态保持最后原子提交"若指**进程崩溃**（非掉电），rename 已足够；若含**掉电/OS 崩溃**，需在写临时文件后 `handle.sync()`（msync/fsync）并在 POSIX 上对父目录 fsync（Windows 不能可靠 fsync 目录）；性能代价（每状态提交一次 fsync）需评估。建议在规格里明确承诺级别：v0.2 先"进程崩溃原子可见 + 最后提交生效"，把掉电持久性列为已知边界/TODO（或在状态文件提交上启用 `fsync` 并记录成本）；TLA 的崩溃模型应对应所承诺级别。**不要把 rename 原子性说成掉电持久性**。
- 与"唯一活动阶段/不过闸门不推进/完成必有交付物与证据/审批仅真人": 锁+原子写+version/CAS+提交记录一起实现；TLA 对每个写动作建模时以"锁内原子状态转移"为单位，并单独建模"锁内读到旧 version → 拒绝"。

### 7.3 为什么不直接依赖 `proper-lockfile` / `@deepseek-ai/dsh-atomic-write`

- 本包目标"唯一新运行时依赖 `yaml`"（task-4 描述也是"不得依赖除 yaml 外的运行时包"）。`dsh-atomic-write` 只在 DSH 的 asar/包树里，profile 的 link 插件不可靠解析；加它作依赖会引入 `@deepseek-ai/*` 版本/重复实例问题（npm 上 latest 是 0.4.0-rc.2，宿主是 0.4.0-rc.1）。
- 该协议代码量小（~150 行有效实现 + 注释），复刻可用 Node 内置 `fs/promises`、`crypto.randomBytes`、`timers/promises`；License 为 MIT（DSH 包；复刻时在文件头注明"protocol adapted from @deepseek-ai/dsh-atomic-write"即可）。
- `proper-lockfile` 基于 `mkdir` 锁目录 + mtime 更新 + stale 时间阈值，跨主机也不可靠，且增加依赖；不选。

### 7.4 建议的接口/测试（实现参考）

- `src/atomic.js`: `writeFileAtomic(filename, string|Uint8Array, {mode=0o600, fsync?})`；`src/lock.js`: `withFileLock(target, fn, {waitMs, signal, poll})`、`FileLockError`、`acquireLock`/`releaseLock`（可选给长事务显式持有，但必须 finally）。
- 测试：两进程/两 worker 并发提交同一 run（胜者唯一、败者 STATE_CHANGED）；持锁进程被 `kill -9` 后另一进程能接管（Windows 用 `taskkill /F` 或子进程自杀模拟）；模拟 PID 复用/记录损坏 → 超时而非误删；`.tmp` 残留清理；rename 瞬时错误重试（可在单测 mock fs 或平台 gate）；锁超时 `waitMs` 与 abort；读无锁。
- 与 TLA 一致性：TLC 验证的原子动作名称/语义与 `src/state.js` 的锁内转换一一对应（文档/证据里列映射表）。

---

## 8. `ctx.tools.guard`（文件工具守卫）

**结论 [已核实]**：

- API 仍有效：`ctx.tools.guard((execution: Readonly<ToolExecution>) => string | {reason, info?} | undefined): () => void`（`dsh-tools/src/contracts.ts:519-535`；`index.ts:577-593`）。它是**同步、单调、deny-only** 守卫，在 `tools/pre-execute` 与审批之后、工具 body 之前运行；返回字符串或 `{reason}` 拒绝，返回 `undefined` 放行（README `:93-95`；`practices.md:10,17`）。没有"允许"结果，顺序无关；不能 await（要异步提问用 `tools/pre-execute` 返回 `ask`）。
- 守卫入参 `ToolExecution` 含 `name`、`arguments`（已解析、深冻结的模型参数）、`agent?`、`callId`、`signal`、`definition`、`host?` 等（`contracts.ts:252-287,321-340`）；`exec.arguments` 是解析后的对象（v0.1 的 `index.js:76-79` 已这样读 `file_path`）。
- 生效范围：全局注册（插件 ctx）的守卫对所有 agent/工具生效；`checkGuards` 依次跑 `guards.global` 再 `guards.chainLayers(exec.agent)`（`dsh-tools/src/index.ts:589-593`）——因此也可以 `agent.ctx.tools.guard(...)` 做 per-agent 守卫（`exec.agent` 为该 agent 的链）；对本包全局守卫读 `exec.agent`/workspace 即可。
- **v0.1 覆盖缺口（重要）**：当前 `index.js:74-92` 只检查 `exec.name === 'write' || exec.name === 'edit'` 并读 `args.file_path`。但 DSH 的 `dsh-tool-fs` 还注册了 **`apply_patch`**（`dsh-tool-fs/src/apply-patch.ts:21-48`，参数 `{ input: string }`，补丁头 `*** Add File:` / `*** Update File:` / `*** Delete File:` / `*** Move to:` 含相对/绝对路径，路径相对 Session 工作目录），以及 `dsh-tool-str-replace-editor` 的 **`str_replace_editor`**（`{command:'view'|'create'|'str_replace'|'insert', path, …}`，写命令时 `path` 为目标；`src/index.ts:384-390,436-470`）。**模型可以用 `apply_patch` 绕开只拦 write/edit 的 guard**。v0.2 应至少：
  - `write`/`edit`：`args.file_path`（`dsh-tool-fs/src/write.ts:67-80`，`edit.ts:79-95`；`file_path` 是模型面参数；可选 `filePath` 兼容为防御）；
  - `apply_patch`：解析 `args.input` 中所有 `*** (Add|Update|Delete) File: <path>` 与 `*** Move to: <path>` 行，逐个按工作区解析后应用同一策略（也要拦 `.workflow/`、`sources/`、`_dsh/` 状态/账本等引擎所有路径）；
  - `str_replace_editor`：`command !== 'view'` 时用 `args.path`；
  - 其他可能的文件写入工具：`dsh-tool-web` 无本地写；`dsh-tool-document`/office 技能、MCP 工具、`run_code`（PTC）、`pwsh`/`bash` 均可写文件——guard 无法穷尽；对它们只能在证据/文档里声明"文件守卫针对内置文件工具 + apply_patch/str_replace_editor，shell/PTC/MCP 不在守卫内，由哈希/冻结清单做篡改可见性检测"（需求 §7 的 source manifest 哈希即是这层）。
- 参数可能是相对路径（相对于工作区）或绝对路径；当前 `index.js:84-90` 用 `resolveWorkspace`（`wd.get`，无 agent 时回退 `process.cwd()`）再 `path.resolve`。建议：`exec.agent` 缺失时不放行任何带路径的文件写入（或直接拒绝），不要用 `process.cwd()`；路径归一化/大小写（Windows 盘符不区分大小写、`\` 与 `/`、`..`、符号链接）要按平台处理；`normalizePath` 后比较前缀时注意 `path.relative` 或大小写不敏感（Windows）避免 `C:\WS` 与 `c:\ws`、`workspace/../escape` 绕过。
- 建议 deny 列表（按需求）：`.workflow/`（状态/定义/账本/审批记录——引擎所有）、`sources/`（run 开始后冻结；新 run 可另加源）、`_dsh/` 状态/账本/任务板/锁等引擎所有路径、`evidence/` 或 `deliverables/` 的引擎生成物（至少对模型文件工具只读/禁止直接改），以及任何会破坏哈希/审计的路径。允许模型写的是工作产物（由 workflow 定义声明）以及 `requirements/`（若允许用户/模型写候选需求单，需引擎校验后 materialize）。具体以规格为准。
- `guard` 抛异常会怎样？[源码推断] `checkGuards` 直接调用 `guard(exec)`，未捕获；异常应视为拒绝/失败（不要依赖；守卫保持 total，错误返回 reason）。`guard` 返回 `{reason, info}` 可带结构化错误码（`info` 类型 `ToolErrorInfo`），便于结果呈现；保持同步、无副作用、快。

---

## 9. 其他对 v0.2 实现有用的事实

### 9.1 `agent/created` / `session` 事件里注入 prompt 或初始化工作区任务板

- **`agent/created`** payload：`{ agent, source: 'startup'|'resume'|'clear'|'compact', signal? }`（`dsh-agent/src/runtime-types.ts:187,320-334`）；`AgentRegistry.announce` 用 `ctx.serial(entry.carrier, 'agent/created', …)` 且 await（`dsh-agent/src/index.ts:515-537`）；在 `setup(agentCtx, agent)` 与 `agents.enter` 之后、`ready=true` 之前发出（`dsh-agent-loop/src/index.ts:380-388`）。子代理创建也会触发；`source` 不是只有 startup。
- **注入提示/上下文**：
  - 全局系统提示：`ctx.inject(['systemPrompt'], s => s.systemPrompt.section({name, order, text, retirement?}))`。`order` 必须用预定义 `PromptSectionOrderName` 的顺序号；通过 `ctx.systemPrompt.getSectionOrder('PLAN_POLICY'|'TOOL_SUBAGENT'|…)` 取（`dsh-system-prompt/src/index.ts:192-230,581-608`）；`text` 可为字符串或 `(context) => string`；`retirement` 用于该 section 消失时通知 Session；`replacement` 等可选。**建议现有 prompt 能力主要放 preset persona（`cordis.patch.yml:14-20` 的 `dsh-persona`）＋工具描述＋至多一个说明技能**，不要新增全局 systemPrompt section 与宿主争抢；若需要按工作区动态提示，用 per-agent section 或 `agent.inject`。
  - 每 agent 的持久提示：`agent.ctx.inject(['systemPrompt'], scope => scope.systemPrompt.section(...))`（`dsh-file-reference-local/src/index.ts:77-90` 的现成模式：在 `agent/created` 安装、`agent/disposed` 清理、对已有 `agents.list()` 补装）。
  - 每 agent 的一次性/上下文消息：`agent.inject(createUserMessage(...))`——**不唤醒**；只在下一个被接纳的 step 被模型看到；空闲时会一直 pending 直到后续唤醒（`dsh-agent/README.md:64`；`runtime-types.ts:306-314`；`practices.md:18,29`）。适合"在某会话第一次用到 materials 时补一段上下文"，不适合主动启动任务。
  - `agent/pre-step` waterfall 可改写进入 step 的 messages（`dsh-agent/README.md:88,104-106`），但强耦合、顺序敏感，非必要不用。
- **初始化工作区任务板/目录**：
  - 技术上可在 `agent/created` 里读 `workingDirectory.get(agent.session)` 并 `fs.mkdir/write`（`source === 'startup'` 可过滤；但 resume/clear/compact 也会触发）。**不建议**在 `agent/created` 里做磁盘初始化：它会为**每个**新会话/每个子代理/每次恢复写文件（污染用户工作区、拖慢创建、异常会使创建失败；且 `agent/created` 是 await 的），而 `.dsh/materials/` 是否存在本就不该由插件在任意工作区自动创建。推荐**懒初始化**：在第一次 `/materials` 命令、`materials_start` 工具或明确的工作区准备动作中，按需创建 `_dsh/`/run 目录/任务板；`agent/created` 只做内存态注册（命令）与只读发现。
  - 如果确实要"会话启动即注入任务板上下文"：在 `agent/created` 里只 `agent.inject(userMessage)`（不唤醒）提示"如需资料整理可调用 materials_start / 输入 /materials"；不要写盘。
- **任务板位置**：需求要求持久任务板"存工作区文件、与运行状态同源"（`REQUIREMENTS-v0.2.md:175`），所以应放在 run 的 `_dsh/`/`.workflow/` 下由引擎管理，不是 DSH 的 Agent Team 任务板（`dsh-agent-team` 把任务板存在 session/storage，不是工作区文件；两者不混用）。

### 9.2 `ctx.tools.register`、动态工具、输出 schema、`defineTool`

- **raw ToolDefinition 仍受支持**（v0.1 的方式没问题）：`ctx.tools.register(tool)` 只校验 `tool.output` 为 `{schema, render, presentationMeta?}`、`schema` 属于支持的 JSON Schema 子集、`timeoutMs` 为正、名称非保留的 `run_code`（`dsh-tools/src/entries.ts:40-58`；`index.ts:162-191`）。`parameters` 是普通 JSON Schema 对象；当前 `index.js:94-223` 的写法有效。
- **输出 schema**：`schema` 只能使用子集：`type`、`oneOf`、`properties`、`required`、`additionalProperties`（boolean）、`items`、`enum`、`const` + 注解 `description`/`title`/`default`/`examples`；其余关键字（`minLength`、`pattern`、`format`、`minimum`、`anyOf`、`$ref`…）会被 `assertSupportedJsonSchema` 拒绝（`dsh-tools/src/json-schema.ts:70-81,261`；`assertSupportedJsonSchema` 调用于 `entries.ts:48`）。`render(args, value)` 返回 `ContentBlock[]`（当前 `text(...)` 生成 `[{type:'text',text}]` 正确）；返回前 pipeline 会用 `output.schema` 校验 canonical value（`pipeline.ts:655`），不合法会变成工具失败——复杂工具的输出 schema 要保守，业务约束在 execute 内校验。
- **raw ToolDefinition 不会验证输入参数**：`defineTool` 才会在调用前用 DSL 校验并把 args 转成类型（`schema.ts:559-...`；`pipeline.ts` 只校验 output，未校验 input）。当前 `index.js` 仅 `asArgs` 检查对象并手工检查字段；新复杂工具（materials_ledger/materials_task/materials_verify 等）要么在 execute 开头做完整输入校验并返回清晰错误，要么用 `defineTool`。**建议继续 raw 对象**：`defineTool` 来自 `@deepseek-ai/dsh-tools`（npm 上有 0.4.0-rc.2，本地宿主 0.4.0-rc.1），把它加为运行时依赖会引入 DSH 包版本错配/额外依赖树；而 raw 对象 + 自有 `validateArgs()` 足够，并保持"唯一新依赖 yaml"。可以写一个本地的轻量 JSON Schema 校验 helper（~几十行）供所有工具复用，错误用统一中文格式。
- **动态工具**：与命令类似，`ctx.tools.register` 按 `scopeOf(ctx)` 分层；`agent.ctx.inject(['tools'], scope => scope.tools.register(...))` 可做 per-agent 工具（`dsh-tools/src/index.ts:162-191`；`practices.md:17` 推荐用 `ctx.tools.restrict()` 隐藏工具）。本包工具都是全局、不依赖工作区的（materials_*），无需动态工具。若要从工作区 YAML 动态生成"算子工具"，不建议（需求把数据化算子扩展点留到后续；工具 schema 会随工作区变化而变，影响 KV cache/工具目录，且动态工具在 step 之间才生效——`README:85` "registered or replaced while the model responds takes effect in the next step"）。
- **工具参数 schema 与模型体验**：描述写在 `description`/参数描述更利于模型；`guidance` 只为既有工具保留提示（`contracts.ts:29-37,102-107`；README `:64`），新工具不要加 guidance。v0.1 工具描述已较完整，可继续增强中文/英文一致性。
- **`host` 字段**：`host: 'independent'` 用于不依赖执行主机的工具（当前 materials_* 都是本地文件/状态操作，保持 `'independent'`）；DSH 对 `'independent'` 工具在任何 host 选择下都允许调用且不调用 `resolveHost`（`contracts.ts:108-122`）。这意味着当会话工具运行在远端 exec host 时，`materials_*` 仍会执行并要求本地工作区（见 §3.1 的 host 检查）——需要在工具里明确拒绝或说明；也可考虑把 `host: 'bound'` 让 pipeline 拒绝远端调用（但这会把工具绑定到主机语义，需评估；当前 v0.2 本地优先，`independent` + 自身 host 检查即可）。
- **`isConcurrencySafe`**：默认不声明=独占（exclusive），不会与其他工具并发。materials 状态写工具应保持独占（直到引擎支持锁内并发）；只读 `materials_status` 可声明 `isConcurrencySafe: () => true` 以允许并行（可选，需确保无状态副作用）；不声明最安全。命令 handler 不经过工具调度器，多个命令/工具仍可能并发，靠文件锁串行化。
- **超时**：`timeoutMs` 仅在 `dsh-tool-call-timeout-policy` 组合时生效（`contracts.ts:93-100`）；长任务工具不要设短超时；v0.2 允许长流程（≤2h），应依赖取消信号而非硬超时；worker 任务/验证脚本可在引擎内实现自己的超时预算。

### 9.3 审批通道（userQuestions）

- 服务 `userQuestions`（`dsh-user-questions/src/index.ts:95-...`）；base 组合（`dsh-base/cordis.patch.yml:91-92`）；Web/Desktop 有 UI 应答器（`dsh-web-app/cordis.patch.yml:594-595`）。`ctx.get('userQuestions')` 无注入探测；无障碍 UI 时为 `undefined`/无应答者。
- `ask(request)`：`request = { questions: AskUserQuestionItem[], agent: Agent, signal?: AbortSignal, timeoutMs?: number }`（`AskUserQuestionRequest` 类型：`index.ts:43-51`；无 timeout 时无限等待；有 timeout 时超时抛 `UserQuestionError` `ASK_TIMED_OUT`）。返回 `{answers: [{id, selected: string[], custom?: string}]}`（`types.ts:73-87`）。
- 问题项：`{id, question, detail?, header?, options?: [{label, description?}], multiSelect?, intent?}`（`types.ts:55-71`）。`intent` 只是展示意图（`plan-review`/`approval`），不改变协议/答案编码（`types.ts:18-53`）；审批可使用 `intent: {kind:'approval', approve, reject}` 让支持它的 UI 渲染成固定权限卡（不确定是否适合工作流审批；plan-mode 用 `plan-review` 只用于计划批准）。最通用：普通 `options` + 读取 `selected`/`custom`。
- 错误码（`dsh-user-questions/src/index.ts`）：`ASK_ABORTED`（signal 中止：`:70-76`）、`ASK_TIMED_OUT`（`:451`）、`NO_PROVIDER`（无应答者：`:474-477`）、`ASK_CANCELLED`（plan-mode 在 UI 关闭评审面板时捕获：`dsh-plan-mode/src/index.ts:353-362`）、`PROVIDER_ERROR`（`:494-495`）；`UserQuestionError` 有 `.code`（`index.ts:57-62`）。
- plan-mode 的完整用法（`dsh-plan-mode/src/index.ts:327-385`）可作为审批实现模板：`ctx.get('userQuestions')` 为空或无 agent 时抛 `ToolContextUnavailableError`；`await interaction.ask({questions:[...], agent, signal})`；`ASK_CANCELLED` 视为用户收回/取消（不是错误）；校验答案后写状态/返回结果。命令 handler 中若 `userQuestions` 不可用（headless），返回 `{kind:'error', text:'当前宿主没有人工问答通道…'}`；若 `NO_PROVIDER` 同样报错。`v0.1` 的 `materials_approve`（`index.js:189-221`）已走该通道，建议补 `ASK_CANCELLED`/`NO_PROVIDER`/`ASK_ABORTED` 的明确分支，且批准判定不要只靠正则（应基于选项 label 的精确匹配 + 记录原文；当前代码用 `approve|批准…` 正则，可能把自定义文本误判；v0.2 规范审批选项与判定）。
- 审批的**可信边界**：`materials_approve` 只应在工具/命令的真人回答路径写批准记录；模型不能自己调用某个"批准"工具伪造。若保留 `materials_approve` 工具，模型可以调用它发起审批（这是设计），但工具必须只把 `userQuestions.ask` 的返回写入审批记录；不得接受模型参数里的 `decision`/`approved` 字段。命令 `/materials approve <runId>` 也可作为人工入口（同样走 `ask`）。审批记录写工作区（带 runId、stage、问题、选项、原文、时间、approval id），并受锁/原子写保护。
- `userQuestions` 属于会话/agent-scoped 问答；`agent` 必须是活 Agent（`assertLiveRoot`）；命令 handler 的 `agent` 可直接传。

### 9.4 Session 事件与日志

- `practices.md:21`：**不要 append 新 type 的 session 事件**；未注册的 type 在重开时会失败（除非 `ignorable: true`，而 `Session.append()` 不能设置该标记）；`appendPluginRecord` 仅限 DSH 实验包。因此引擎状态/审批/任务板**全部放工作区文件**（需求本身也要求文件为唯一事实源），不要写自定义 session 事件。
- 可利用的既有事件（只读观察）：`session/event` 监听器可观察 `tool/result`、`agent-preset/selected`、`user/message` 等（`dsh-plan-mode/src/index.ts:238-242`；`dsh-timeline/src/index.ts` 等）；`commands/change`、`agent/created`、`agent/disposed`、`agent/status`。不要为了引擎状态订阅并扫描 `session.events`（`practices.md:26`）；本包不需要 session projections。
- 命令生命周期事件 `command/run`/`command/done` 已是已注册类型；不要另造 `materials/*` 事件。
- 空会话切 preset 的 `agent-preset/selected` 在 `session/event` 上可见（`dsh-plan-mode/src/index.ts:238-242`）。若未来需要按工作区刷新命令，可监听该事件重装。

### 9.5 插件激活、profile 与发布相关

- 本插件当前顶层 `inject = ['tools']`，`apply(ctx)` 注册 4 个工具 + guard（`index.js:24-25,70-224`）。profile 通过 `link:` 挂载，且在 bundle 列表里（`%DSH_PROFILE_DIR%\package.json:13,49`）；插件已处于启用状态（因此加命令/依赖后需要重启/刷新 profile 使其生效——不在本次范围）。
- 当前 repo 的 `materials` preset：`@deepseek-ai/dsh-agent-preset`，`id: materials`，plugins 列表包含 persona、progress-updates、agent-instructions、time-context、tool-bash/pwsh（按平台开关）、tool-fs、tool-fs-search、skill-filesystem、tool-skill、compaction（compaction-basic / command-compact / tool-result-pruner）、tool-subagent-control、tool-subagent、tool-ask-user、tool-todo、tool-web、present、tool-document（`cordis.patch.yml:6-87`）。**修改 modelSelection（§4）只动 `tool-subagent` 的 config**；新增命令无需在 preset 里加插件（由 Host 插件全局 + agent.ctx 注册）。若以后要在 preset 里加命令生产插件，可参考 `dsh-commands/README.md:54-56` 与 `dsh-agent-preset-registry/src/index.ts:146-165`（preset 用 `createScope` + `mountPreset`，插件挂在 preset scope，再被 `presets.mount(agentCtx, id)` 挂到 agent scope）。
- `dsh-commands` 在 base 组合（`dsh-base/cordis.patch.yml:363-364`）但命令 UI 在 web/desktop；因此 `inject = ['tools']` 保持不变 + 可选 `ctx.inject(['commands'], …)` 可让插件在 headless 也加载（仅工具）。
- 版本/兼容：DSH `0.4.0-rc.1`（宿主），npm 上 `@deepseek-ai/*` 最新 0.4.0-rc.2；本包 `dsh` 声明应保持 `0.4.x` 并实测 0.4.0-rc.1（`REQUIREMENTS-v0.2.md:16`）。`@deepseek-ai/dsh` 的 engines 是 `^24.22.3 || >=26.13.1`，本插件 `yaml` 要求 Node ≥14.6，无冲突。
- 命令/工具的写入都是"Host 进程内的 Node fs"；DSH 的 workspace-write 沙箱不约束插件代码/命令 handler；只有模型工具调用经过 sandbox/approval/guard。因此引擎自身的路径包含校验是必须的（不仅是安全加固，也是功能正确性：避免相对路径按宿主 cwd 解析）。
- 零遥测：插件不得上报；本地日志/证据只写工作区。DSH 自身有 telemetry 服务，本包不接入。

---

## 10. 对 v0.2 规格/实现的直接建议（按模块）

**命令/入口（task-5）**

1. 全局 `/materials <workflow|preset> …` 在 `ctx.inject(['commands'], …)` 里注册；不把 `commands` 加入顶层 `inject`。
2. 工作区命令在 `agent/created` + 已有 `agents.list()` 中安装，通过 `agent.ctx.inject(['commands'], …)`；跳过 subagent；以 `commands.list(agent)` 查重、保留 `materials`；名称必须合法 slug；保存 fiber 并在 `agent/disposed` 与插件 effect 中清理；不要 await 缺失的可选注入。
3. `rawInput` 解析：先 `trimStart()`；只把开头连续的 `--flag value` / `--set key=value` 解析为 flags；第一个非 flag token 起剩余原文（不要 trim/规范内部空白）作为 prompt。`/materials` 的子命令（`list`、`status`、`reload`、`doctor`、`approve`）与 workflow 命令共用解析器，但保留字优先；未知 flag/缺失值/非法枚举 → error，不启动。
4. `--yes` 成功路径：校验 → 幂等检查 → 锁内单事务落盘 run/需求快照/任务板（原子写）→ 组装含 runId/阶段/下一步工具的自包含提示 → `agent.followup(完整 UserMessage)` → 返回 success。预览/报错/`reload`/`list`/`status` 不唤醒。
5. handler 全部 try/catch 返回 `{kind:'error', text}`；错误信息中文、可操作；长操作检查 `signal`；计算/写盘期间可 `signal.throwIfAborted()`。
6. 审批只经 `userQuestions.ask`（工具 `materials_approve` 与可选 `/materials approve`）；明确 `NO_PROVIDER`/`ASK_CANCELLED`/`ASK_ABORTED`/`ASK_TIMED_OUT`；审批判定用选项值而非自由文本正则；记录问题与答案原文。
7. 命令 handler 与工具共用同一个 engine API（`previewRequirement/createRun/...`），确保 headless 下通过自然语言/工具得到相同结果；命令层只做参数解析、幂等键与唤醒，不复制业务逻辑。

**工作区/路径（task-4/5）**

8. 统一 `resolveWorkspace`：`agent` 必需；`wd.get(session)` 只读；写前 `wd.ensure(agent, signal)`；`wd.host(session) !== undefined` 明确拒绝；去掉 `process.cwd()` fallback（或仅 CLI 夹具显式 `--workspace` 传入）。工具 `exec.agent` 缺失 → 抛 `ToolContextUnavailableError` 等价错误。
9. 所有写操作做工作区包含检查 + 目录契约（`_dsh/` 工作区、`deliverables/<req-id>/`、`evidence/<req-id>/`、`requirements/`）；不要让模型/命令越界写。

**引擎/锁（task-4）**

10. 用 Node 内置实现 `withFileLock`/`writeFileAtomic`（参考 `dsh-atomic-write` 协议与行号）；锁只包状态读改写短事务；创建 run 用 `mkdir` 原子占位；version/CAS 实现"先通过者生效"；幂等键表存 run 状态或单独 `idempotency.json`（锁内）。
11. 崩溃恢复：清理 `.tmp` 残留、PID 探活/claim 接管、超时给出 lockPath+持有者记录+人工恢复说明；明确 fsync/掉电语义并写入规格与证据。
12. TLA+ 模型的原子动作与 `state.js` 的锁内转换一一对应；提供正/负对照（缺锁→双推；跳闸门→不变量失败；崩溃→回退到非最后提交；无审批→不变量失败）；脚本 `formal/run-tlc.*` 按 §5.5；不提交 jar；固定 SHA。

**DSH 集成/子代理（task-5）**

13. `cordis.patch.yml:66-72` 改为 `modelSelection: false`，去掉 `modelDiscovery`（或 false）；不配 `agentOptions.provider/model/reasoningEffort`；不配 `agentPreset/allowedAgentPresets`；规格写明"子代理继承主会话当前模型（含 effort/maxTokens），不提供按角色路由"；验证用例覆盖嵌套子代理。
14. `ctx.tools.guard` 保持全局同步；扩展覆盖 `apply_patch`（解析 `*** … File:` 与 `*** Move to:`）与 `str_replace_editor`（写命令的 `path`），Windows 路径大小写/分隔符归一化；对无 agent 调用拒绝；文档化 shell/PTC/MCP/office 不在守卫内、由冻结清单/哈希做篡改可见性。
15. 新增工具保持 raw ToolDefinition + 本地参数校验；输出 schema 只用支持子集；`host:'independent'` + 自身 host 检查；长任务不设短 timeout、用 signal；写工具不声明 `isConcurrencySafe`。

**依赖/发布（task-4/9）**

16. `package.json` 加 `"dependencies": {"yaml": "^2.9.1"}`；本地 `npm install` 供 link 开发；`package-lock.json` 提交、`node_modules/` 不提交；`files` 按新增目录更新；发布 dry-run 验证 tarball 含依赖声明且无 node_modules。

---

## 11. 不确定 / 需实测清单

**必须装包/人机验证**

- [ ] Desktop 实机：`agent/created` + `agent.ctx.inject(['commands'], …)` 注册的工作区命令出现在 `/` 菜单、可执行、`rawInput` 正确；`commands/change` 刷新；`/materials reload` 撤销/重装；空白会话切到 materials preset 后的可见性。
- [ ] `agent.followup`/`agent.steer` 在命令 handler 中启动模型 turn 的端到端行为（尤其 agent 空闲 vs 运行中；消息 id/role/source 结构；`source.kind:'user'` 在 UI 的呈现）。
- [ ] 命令执行期间 `signal` 取消/页面关闭时，handler 的清理与幂等（被 abort 后已落盘的 run 如何处理）。
- [ ] `commands/change` 从 agent scope 子 fiber 注册时是否广播到所有 Client（源码上 `notifyChange` 走 `ctx.events.dispatch('emit')`，未在 Desktop 实测）。
- [ ] materials 预设 `modelSelection:false` 下：`subagent` schema 无 route 字段；显式传 route 被拒；嵌套子代理/Agent Team 队友都使用主模型；Host 设置 `defaultModel`/`enabled:true` 时仍不生效；UI 子代理面板仍可改模型（人类操作）与需求的边界。
- [ ] 审批：`materials_approve` 在 Desktop 的 userQuestions 呈现/取消/超时；`intent` 是否有必要；工具与命令两种入口只写一次审批。
- [ ] 文件锁跨进程：两个 DSH 进程/CLI 夹具并发提交同一 run；`kill -9` 后接管；Windows 上 rename 重试与 `process.kill(pid,0)` 探活；杀毒/索引器干扰。
- [ ] 命令/工具并行：多个 handler/tool 同时写同一 run；guard 下 `apply_patch` 拦截有效性。
- [ ] 加载含 `yaml` 依赖的 `link:` 插件（本地 `npm install` 后）与发布 tarball 安装后均可 `import 'yaml'`。

**源码已确证但需在实机复核行为**

- [ ] `agent/created` 监听器内 `agent.ctx` 是否始终 active（`fiber.assertActive()`）；resume/compact/clear 时 `origin`/`header.cwd` 的可用性。
- [ ] `workingDirectory.ensure` 在命令 handler 中对已运行中/刚恢复会话的行为（可能 append `workspace-root/change`/inject 通知）；`wd.host()` 在 Desktop 常规会话应为 undefined。
- [ ] `ctx.tools.guard` 对 `apply_patch` 的参数快照（`exec.arguments.input`）读取与 `path.resolve` 的 Windows 大小写问题。
- [ ] `userQuestions.ask` 在无 UI（headless）下的 `NO_PROVIDER`、命令 handler 中 `signal` 与 `ASK_ABORTED` 的对应。

**未验证/外部依赖**

- [ ] TLA+ v1.8.0 在 Windows JRE 8 上确实无法运行（官方要求 Java 11+；未在 JRE8 上直接执行，因 WSL 重启清掉 jar；如需 100% 证据可重新下载后跑一次 `java -cp tla2tools.jar tlc2.TLC -help` 确认 `UnsupportedClassVersionError`）。
- [ ] GitHub release 直链从本机 Windows 下载的稳定性（Windows HEAD 20s 超时；WSL curl 可达但慢；nightly 可达但慢）；正式脚本需 `--retry`、断点续传/较长超时、备选镜像/`npm` 缓存；SHA 校验必经。
- [ ] `yaml@2.9.1` 在 DSH Electron 24.22.3 中的 ESM 互操作（Node 24 上 CJS interop 正常；系统 node 24.16 可测，Electron 24.22 预计一致）。
- [ ] npm 上 `@deepseek-ai/*` 0.4.0-rc.2 与宿主 0.4.0-rc.1 的兼容性（仅说明为何不加依赖；不涉及本包）。

---

## 12. 来源索引（关键包/文件/行）

**dsh-commands**
- `src/index.ts`: 32, 40-58, 61-78, 101-105, 125-132, 154-176, 179-225, 228-256, 258-262, 285-292, 314-330, 332-388, 360-431, 433-443, 445-449, 451-467, 470-472, 474-489
- `src/types.ts`: 19-41, 56-67, 93-119
- `README.md`: 12, 28, 30-56, 62-70, 91-97, 126-134, 143-144

**dsh-plan-mode / dsh-command-goal / dsh-goal-round-driver / dsh-timeline**
- `dsh-plan-mode/src/index.ts`: 25-29, 236-242, 244-291, 315-320, 327-385, 353-362
- `dsh-command-goal/src/index.ts`: 118-124, 191-199
- `dsh-goal-round-driver/src/index.ts`: 190-208
- `dsh-timeline/src/command.ts`: 15-80（尤其 23, 33-37, 38-48）；`dsh-timeline/src/storage.ts`: 156
- `dsh-command-goal/src/index.ts:136-175`（命令 handler 直接返回文本）

**dsh-agent / dsh-agent-loop / cordis / dsh-scope**
- `dsh-agent/src/runtime-types.ts`: 187, 232-238, 269-314, 320-343
- `dsh-agent/src/index.ts`: 207-221, 440-446, 515-537, 544-553
- `dsh-agent/README.md`: 49-58, 62-75, 80-88, 104-106
- `dsh-agent-loop/src/agent.ts`: 135-151, 154-192, 291-317, 450-460
- `dsh-agent-loop/src/inbox.ts`: 260-317；`dsh-agent-loop/src/index.ts`: 368-391
- `dsh-scope/src/index.ts`: 17-18, 137-156；`src/store.ts`: 208-217, 226-266
- `cordis/src/context.ts`: 112-120；`fiber.ts`: 276；`registry.ts`: 300-330；`service.ts`: 45-60；`reflect.ts`: 296-306；`utils.ts`: 43-46, 173-180

**dsh-commands 的 UI 侧**
- `dsh-client-ui-commands/src/client/service.ts`: 61-95（89-93）, 312-345

**dsh-working-directory**
- `src/index.ts`: 50-52, 101-105, 139-164, 171-191, 193-227, 250-263, 364-378
- `dsh-base/cordis.patch.yml`: 91-92, 190-195, 363-364, 567, 574
- `dsh-api-session-controller/src/agent.ts`: 263-276, 304-305

**子代理 / 预设**
- `dsh-tool-subagent/README.md`: 45-54, 58-81, 248-251；`src/index.ts`: 59-71, 88, 159, 191-200, 204-226, 251-265, 280-351；`src/model-selection.ts`: 126-151, 160-175, 198-218；`src/model-selection-settings.ts`: 22-39, 52-70
- `dsh-subagent/src/child-agent.ts`: 66-91, 93-122；`src/manager.ts`: 390-391, 707+, 1063；`src/control.ts`: 23-27
- `dsh-subagent-spawn-in-process/src/index.ts`: 19-45
- `dsh-web-app/presets/standard.patch.yml`: 88-103；`presets/ptc.patch.yml`: 88-104；`dsh-web-app/cordis.patch.yml`: 63-67；`dsh-base/cordis.patch.yml`: 428-446
- `%DSH_PROFILE_DIR%/cordis.patch.yml`: 36-41（默认模型）, 216-220（subagent 设置）；`package.json`: 13, 49
- 仓库 `cordis.patch.yml`: 6-87（尤其 66-72）

**dsh-tools / dsh-tool-fs / dsh-tool-str-replace-editor**
- `dsh-tools/src/contracts.ts`: 18-26, 56-70, 93-107, 252-287, 321-340, 519-535；`src/index.ts`: 162-191, 577-593；`src/entries.ts`: 40-58；`src/json-schema.ts`: 70-81, 261；`src/pipeline.ts`: 655；`src/schema.ts`: 559-...；`README.md`: 32-66, 85, 93-95
- `dsh-tool-fs/src/write.ts`: 66-80；`edit.ts`: 79-95；`apply-patch.ts`: 21-48；`dsh-tool-str-replace-editor/src/index.ts`: 384-390, 432-470
- 仓库 `index.js`: 24-25, 38-46, 70-92, 94-223

**systemPrompt / userQuestions / llm / session**
- `dsh-system-prompt/src/index.ts`: 66-101, 192-230, 581-608
- `dsh-user-questions/src/types.ts`: 11-16, 55-87, 153-168；`src/index.ts`: 43-62, 70-76, 365-368, 444-470, 472-496
- `dsh-llm/src/message.ts`: 232-278
- `dsh-session/src/validation.ts`: 290-316；`src/session.ts`: 129-140

**dsh-atomic-write**
- `src/index.ts`: 14-39, 75-90, 93-104, 106-122, 145-173, 180-225, 252-287
- `README.md`: 12, 28-63, 77-91, 117-127

**dsh-doc 参考**
- `@deepseek-ai/dsh-agent-preset/skills/dsh-doc/references/practices.md`: 8-22, 26-29
- `plugin-development.md`, `host-plugin.md`, `composition-reference.md`, `tool-design.md`：lead 已读，不重复

**TLA+（外部）**
- https://github.com/tlaplus/tlaplus （README："require Java 11+"）；https://github.com/tlaplus/tlaplus/releases/tag/v1.8.0 （v1.8.0 "The Clarke"，asset `tla2tools.jar` 4,515,185，digest `sha256:660e7b33…6766c8`）
- 实测：WSL OpenJDK 25.0.5.1 + nightly jar（sha256 同上）→ TLC 4 states / exit 0；WSL `/tmp` 在重启后清空（提示脚本用持久缓存）
- 本机：`java` 1.8.0_511（Windows）；`node v24.16.0`、`npm 11.13.0`、`pnpm 11.24.0`；DSH Electron-as-node `v24.22.3`

**yaml**
- `npm view yaml@2.9.1`：version 2.9.1、engines node ≥14.6、license ISC、type commonjs、unpackedSize 686297
- 本机解析实验：插件目录（realpath）→ `ERR_MODULE_NOT_FOUND`；`%DSH_PROFILE_DIR%` → yaml 2.9.0；`%DSH_PROFILE_DIR%/node_modules/dsh-materials-workflow` 为 Junction → 仓库
- 仓库 `.gitignore`：`node_modules/`, `*.log`, `.DS_Store`, `Thumbs.db`

---

*本文只读调研；未修改实现代码、未安装依赖、未改 profile、未提交 git。*
