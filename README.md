# dsh-materials-workflow

[![CI](https://github.com/gqm215/dsh-materials-workflow/actions/workflows/ci.yml/badge.svg)](https://github.com/gqm215/dsh-materials-workflow/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

DSH 插件 bundle：**资料工坊**。把收集来的粗素材整理成按需求定制的成果文档，阶段推进、产物校验和证据留痕由 Host 插件代码强制执行，而不是依赖一段 Skill 提示词。

## 组成

| 文件/目录 | 作用 |
|---|---|
| `index.js` | Host 插件：注册 4 个工具、文件守卫；入口导出 `apply`、`inject = ['tools']` |
| `engine.js` | 纯 Node 运行引擎：需求校验、来源清单、状态机、闸门、验证报告；无第三方依赖 |
| `workflows/materials.json` | 内置工作流定义 `materials-refine@1.0.0` |
| `cordis.patch.yml` | bundle 补丁：插入 Host 插件行 `materials-workflow` 与预设 `preset-materials` |
| `templates/requirements/` | 可直接复制的需求 JSON |
| `locale/`、`docs/DETAIL*.md`、`icon.svg` | 插件管理页展示信息与使用说明 |
| `tests/` | `node --test tests/engine.test.mjs` 测试 |

## 安装

在 DSH 中调用 `plugin_manager` 的 `install_bundle`，目标为包目录绝对路径：

```
D:\AI_Lab\dsh\plugins\dsh-materials-workflow
```

或在 Web 的 **Plugins → Add plugin** 选择本地目录。安装后 `list_plugins` 应看到 `materials-workflow` 与 `preset-materials` 两行处于激活状态；新开会话可在预设菜单选 **Materials Workflow**。

## 快速使用

1. 工作区放 `sources/` 素材。
2. 复制 `templates/requirements/minimal.json` 到 `requirements/REQ-001.json` 并按需修改（格式、结构、字符数、模式、算子等）。
3. 在会话里说：「用资料工坊按 `requirements/REQ-001.json` 整理 `sources/`。」

模型调用 `materials_start` 后，工具会返回当前阶段的完整说明与必须产出的文件；完成后调用 `materials_submit`，全部门禁通过才会推进；评审通过后进入审批阶段，`materials_approve` 会直接向用户提问；最终文件与 `VERIFICATION.json` 写入 `runs/<runId>/50_final/`。

完整说明见 [docs/DETAIL.zh.md](docs/DETAIL.zh.md)。核心边界：

- 终端工具不受文件守卫约束；来源完整性仍可被哈希复核发现，但不要给不可信执行者 shell 权限。
- 独立评审的独立性由阶段说明约束，引擎校验报告字段。
- 审批必须有人工回答者，纯无人值守运行会停在审批阶段。
- 0.1.0 内置一个工作流定义，需求与算子可调；暂无独立 Web 面板。

## 开发

```powershell
node --test tests/engine.test.mjs
```

改动插件文件后，可按 DSH 文档调用 `plugin_manager.set_plugin`（enabled: true）触发重载，并在新会话验证。

## 工程治理

- [贡献与流程](CONTRIBUTING.md)
- [工程过程与系统工程约定](docs/ENGINEERING-PROCESS.md)
- [v0.2 需求基线（已确认）](docs/REQUIREMENTS-v0.2.md)
- [Roadmap](docs/ROADMAP.md)
- [架构决策记录（ADR）](docs/adr/README.md)
- [需求追溯表](docs/TRACEABILITY.md)
- [Changelog](CHANGELOG.md)
