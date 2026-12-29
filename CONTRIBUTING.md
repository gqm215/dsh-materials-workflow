# Contributing

本仓库按 [工程过程](docs/ENGINEERING-PROCESS.md) 管理。任何代码或行为变更都必须可追溯到需求、规格、工单与验证证据。

## 基本规则

- `main` 是受保护分支：不允许直接推送，所有变更通过 PR 以 **squash** 合并。
- 先有需求/规格/工单，再写代码；范围或验收标准变化先改需求文档并记录原因。
- 先写失败测试，再实现到绿，再重构（TDD）。测试放在 `tests/`，只依赖 Node 内置模块，除非 ADR 明确引入依赖。
- 运行时保持零第三方依赖优先；新增依赖必须在 PR 中说明并记录 ADR。
- 架构、数据格式、公共接口或安全边界的决策写入 `docs/adr/`，编号递增，一旦接受不重写历史，只能新增 ADR 覆盖。
- 不提交密钥、token、个人数据、本机绝对路径、生成物或 `node_modules/`。
- 每次提交/PR 都更新受影响的文档和 `CHANGELOG.md`。

## 分支与提交

分支命名：

```text
feat/<issue>-<short-slug>
fix/<issue>-<short-slug>
docs/<short-slug>
chore/<short-slug>
spec/<short-slug>
```

提交信息遵循 Conventional Commits：

```text
feat(engine): add coverage ledger gate
fix(command): reject missing critical flags
docs(adr): record workspace file ownership
test(verification): add tamper fixture
chore(ci): require windows tests
```

PR 标题使用同样的格式（squash 后成为 `main` 上的提交信息）。

## 一次变更的流程

1. 在 Issue 中写清需求/问题、验收标准与影响范围；需求变更用 Requirement change 模板。
2. 必要时先写或更新技术规格（`docs/specs/`）与 ADR。
3. 从 `main` 建分支，先添加失败测试或失败夹具，并确认它确实失败。
4. 最小实现让测试通过；不要顺带做无关重构。
5. 更新文档、`CHANGELOG.md`、追溯表 `docs/TRACEABILITY.md`。
6. 开 PR，填写模板并等待 CI（`test (linux)`、`test (windows)`、`manifest`）通过；解决所有讨论。
7. 由维护者合并。**单人维护阶段不要求第二人批准，但必须走 PR 与全部门禁，维护者负责自审。**

## 测试与验证

- 单元/集成测试：`npm test`（`node --test tests/engine.test.mjs`）。
- 语法与清单：`node --check index.js`、`node --check engine.js`，以及 workflow/template/locale JSON 解析。
- 涉及状态机、并发、幂等或崩溃恢复的变更，必须更新 `formal/` 的 TLA+ 规约并跑 TLC；PR 中附运行结果。
- 涉及自然语言抽取或交付质量的变更，必须跑 Harness 评测并对比基线；未达阈值不得合并/发布。
- 验证输出必须可复现：写明命令、退出码、输入与输出位置、样本；不允许以“未发现问题”代替证据。

## 安全

安全报告不要开公开 Issue；按 [SECURITY.md](SECURITY.md) 私下报告。

## 许可证

贡献即表示同意以 MIT License 发布。
