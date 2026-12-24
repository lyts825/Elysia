# Elysia

Elysia 是在本机管理多 Agent 协作的桌面应用。你可以从文件夹创建项目、分配任务、查看执行状态，以及在交付工作台核验和导出文件。

## Windows 便携包

从 [GitHub Releases](https://github.com/lyts825/Elysia/releases) 下载与版本对应的 Windows x64 ZIP 和 SHA-256 文件。核对 ZIP 摘要，完整解压，运行 **Verify-Elysia.cmd**，再打开 **Elysia.exe**。

升级前先退出旧版，再将新包解压到另一个目录。数据默认在 **%LOCALAPPDATA%/Elysia**，也可通过 **ELYSIA_DATA_DIR** 设置。请在升级前备份数据目录。

## 从源码启动

准备 Node.js 24.15.0 至 24.x 和 pnpm 11。

```powershell
pnpm install --frozen-lockfile
pnpm start
```

Windows 源码用户也可以运行 [Start-Elysia.vbs](scripts/Start-Elysia.vbs)。需要查看终端输出时，打开 [Start-Elysia.cmd](scripts/Start-Elysia.cmd)。已有源码快捷方式可以用 [create-shortcut.ps1](scripts/create-shortcut.ps1) 更新。

在「模型与设置」连接模型，或在「Agent 终端 → 终端管理」配置 CLI。打开本机文件夹，填写目标和交付项，即可开始任务。任务产物在交付工作台核验和导出。

## 本地开发

Electron 启动桌面应用，React 提供工作台，本机 API 管理任务调度和恢复。SQLite 保存任务状态。内置提示词和技能由应用按任务读取。

```sh
pnpm typecheck
pnpm build
```

持有与源码对应的离线验收包时，可以运行 **pnpm verify:local --bundle <包目录> --output <新报告目录>**。

项目源码使用 [MIT 许可证](LICENSE)。
