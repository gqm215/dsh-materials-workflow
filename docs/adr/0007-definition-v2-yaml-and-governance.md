# ADR-0007: 定义 v2、YAML 数据化与治理

- Status: Accepted
- Date: 2026-12-30
- Note: Accepted by lead in PR-00 (2026-12-30) per spec v0.2.0 rev4.

## Context

v0.1 的 `workflows/materials.json` 不便于用户扩展；v0.2 允许工作区/用户用纯数据定义流程、预设与 rubric，同时限制依赖、禁止定义层执行任意代码，并守住内置流程的审批与检查下限。工作区校验器是用户本地代码，需明确信任边界。

## Decision

- **纯数据定义**：`workflows/*.yaml`、`presets/*.yaml`、`rubrics/*.yaml`，`schemaVersion:2`，JSON 亦接受；无任意 JS/表达式/命令插值，严格 schema（未知字段报错，`x-*` 保留），诊断带 file/field，单个无效定义不影响其他定义。
- **唯一新运行时依赖 `yaml@^2.9.1`**，仅 `src/definitions/` 使用，`package-lock.json` 固定；其余全为 Node 内置；新增依赖需新 ADR。安全解析：仅核心 schema，禁 `!!js`/自定义 tag，禁别名炸弹（限制 alias 数、嵌套深度、文件大小），重复键报错（`DEF_PARSE`）；解析失败跳过文件、不静默回退。
- **搜索与覆盖**：工作区 `<workspace>/.dsh/materials/` > 用户 `~/.dsh/materials/` > bundle；按 `(kind,id)` **整体替换**，不做字段深合并；同层同 id 多文件 `DEF_DUPLICATE`；高层无效不回退低层。
- **保留与不可覆盖**：bundle 内置 3 workflow / 7 preset / 7 rubric 的 id、内置命令名、`/materials` 与 DSH 内置命令名保留；工作区/用户声明同名报 `DEF_BUILTIN_ID_RESERVED`/`DEF_COMMAND_RESERVED`，不生效；同名非内置命令工作区胜用户；同作用域两非内置定义声明同一命令 → 不注册并记 `DEF_COMMAND_COLLISION`；自定义只能新增 id/命令。
- **审批下限**：内置流程全部 human，含需求、计划、最终门；自定义免审批仅限「新 id + 省略 approval 或 `policy:'auto'`」，证据必须记 `humanApproval:'waived'|'none'`、`decidedBy:'policy'`，报告顶部与 `outcome` 显著披露「未经人工审批」；工作区定义不能替换内置流程，不能移除或降级内置不可关闭检查与审批门。
- **工作区校验器边界**：声明 `command/args/cwd/timeoutMs/env/scriptFiles`；引擎 `spawn(..., {shell:false})`、最小环境变量、白名单占位符、stdout/stderr ≤1 MiB、超时强杀；脚本须写 `MW_REPORT_PATH` 报告，退出码 0 且报告合法、`verdict:'pass'`、`ok:true`、`scope.checked>0`、`scope.roots` 非空、无 blocking/major 才通过（exit 0 不再等于通过）。`scriptFiles` 必填且哈希入证据；scope/verdict 属 `workflow-declared`，引擎只校验结构与计数，不证明充分性；校验器只追加、不可关内置检查；锁外阶段 A 运行并以脚本/输入哈希绑定，变化则 `EXTERNAL_INPUT_CHANGED`。

## Consequences

- 定义可读、可 diff、可快照，用户无需写 JS 即可扩展；YAML 风险收敛到单一包与显式限制。
- 内置审批与检查下限不可被工作区绕过；免审批仅限新自定义流程且强制披露。
- 校验器是用户本地代码（有意能力，非安全边界），其输出不能冒充 `engine-verified`。
- 可验证：TEST-DEF-01…08、TEST-VERIFY-10、`npm run definitions:validate`。

## Alternatives considered

- 保留 JS 定义或允许钩子：任意代码、不可移植，拒绝。
- 允许覆盖内置 id 或字段深合并：供应链与语义风险，拒绝。
- shell 执行校验器或只看退出码：注入与 `exit 0` 漏洞，拒绝（v0.1 方式废止）。
- 引入 YAML schema 库等更多依赖：违反依赖预算，拒绝。
