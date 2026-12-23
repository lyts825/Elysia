# Elysia

Elysia 是在本机管理多 Agent 协作的桌面应用。你可以为代码、资料和办公产物建立项目，把任务分给原生代理或 CLI 代理，在同一工作台跟踪执行、核验结果和导出交付物。

[GitHub Releases](https://github.com/lyts825/Elysia/releases) · [快速开始](#快速开始) · [使用指南](docs/usage.md) · [更新记录](CHANGELOG.md)

> 界面截图待补充，计划展示项目任务、代理执行状态和交付工作台。

## 快速开始

有 Windows x64 便携包时，从 [GitHub Releases](https://github.com/lyts825/Elysia/releases) 下载 `Elysia-<版本>-win-x64.zip` 和对应的 `.zip.sha256`，核对摘要，完整解压后运行 `Elysia.exe`。解压和升级步骤见[发行指南](docs/RELEASE.md)。

从源码启动需要 Node.js `>=24.15.0 <25` 和 pnpm 11。

```powershell
pnpm install --frozen-lockfile
pnpm start
```

Windows 源码入口也可双击 [`Start-Elysia.vbs`](Start-Elysia.vbs)，或用 [`Start-Elysia.cmd`](Start-Elysia.cmd) 查看终端输出。开发模式用 `pnpm dev`。

1. 在 **模型与设置** 中连接原生模型，或在 **Agent 终端 → 终端管理** 中配置 CLI。
2. 打开本机文件夹作为项目，填写目标、范围和交付项，再创建任务。也可直接开始独立对话。
3. 在任务中心查看回答、核验和暂停状态，在交付工作台复核证据并导出文件。

## 架构

| 路径 | 职责 |
| --- | --- |
| `apps/desktop` | Electron 桌面启动和本地服务监督 |
| `apps/web` | React 原生工作台、CLI 终端工作台和交付界面 |
| `apps/server` | 本机 API、任务调度与运行恢复 |
| `packages` | 领域契约、任务内核、SQLite 存储、模型适配和运行时 |
| `prompts`、`skills` | 随任务加载的内置提示词和技能 |

原生入口接入 OpenAI Responses 和 DeepSeek Chat。终端入口管理 CLI 会话，配置与运行条件见 [Agent 终端指南](docs/AGENT_TERMINALS.md)。数据库沿用格式 13，最低读取版本为 1.30.0。默认数据目录为 `%LOCALAPPDATA%/Elysia`，可用 `ELYSIA_DATA_DIR` 设置。[存储、停止与备份](docs/usage.md#存储停止与备份)

## 开发与文档

```powershell
pnpm typecheck
pnpm build
```

- [使用指南](docs/usage.md)涵盖模型连接、任务恢复、预览、备份和升级。
- [架构与内置插件](docs/PLUGINS.md)说明运行时扩展和工具边界。
- [Agent 终端](docs/AGENT_TERMINALS.md)和[接入说明](docs/AGENT_INTEGRATIONS.md)涵盖 CLI、Docker、Antigravity 和 Claude Code。
- [发行指南](docs/RELEASE.md)包含便携包验证、离线验收和打包命令。
- [界面规范](docs/UI_DESIGN.md)和[品牌资产](docs/BRAND.md)供界面开发使用。

项目源码采用 [MIT 许可证](LICENSE)。便携包随附上游组件的许可证。
