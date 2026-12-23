# Windows 便携包与离线验收

## 安装和升级

在 [GitHub Releases](https://github.com/lyts825/Elysia/releases) 获取已发布的 Windows x64 便携包。检查 ZIP 的 SHA-256 与同版 `.zip.sha256` 一致，完整解压到新目录，运行 `Verify-Elysia.cmd` 核对内容，再打开 `Elysia.exe`。升级前关闭旧版。应用数据沿用[配置的数据目录](usage.md#存储停止与备份)。

## 验收和打包

准备 Windows x64、Node.js 24.15.0、pnpm 11.25.0、Git 和当前源码对应的离线验收材料。用于 Windows 发行的验收方案摘要由 `scripts/windows-release-plan.json` 固定。验收材料保存在本地，打包器要求本次源码的通过报告。

```powershell
pnpm install --frozen-lockfile
pnpm verify:local --bundle .local-qa/acceptance-current --output .local-qa/release-check
node scripts/verification.mjs check-windows --bundle .local-qa/acceptance-current --report .local-qa/release-check/verification.json
pnpm package:windows --verification-bundle .local-qa/acceptance-current --verification-report .local-qa/release-check/verification.json
```

验收报告目录每次须使用新路径。离线验收使用隔离数据目录和模拟响应，涉及跨盘操作的用例需要两个可写卷。它覆盖本机运行、恢复和界面流程。真实模型质量、服务商计费和 Docker 实机行为需独立验收。

打包使用本机 Node 二进制，并从 `assets/distribution/` 读取同一版本的许可证。默认在 `.elysia-runtime/releases/` 生成程序目录、ZIP 和 `.zip.sha256`。准备 Release 时附上 ZIP 和摘要文件，保留第三方许可证和分发清单。

## 解压和检查便携包

本版用 .NET 按已核验的文件清单写入 ZIP，文件名使用 UTF-8。验收机上的 Windows `tar.exe` 3.8.9 无法完整处理含 `☃` 的文件路径。遇到路径被跳过的提示时，请保留原 ZIP，在 ZIP 所在目录打开 PowerShell，选择一个不存在的目标目录，执行以下命令。

```powershell
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = (Resolve-Path -LiteralPath '.\Elysia-1.34.0-win-x64.zip').Path
$target = Join-Path (Get-Location).Path '便携版 1.34.0'
if (Test-Path -LiteralPath $target) { throw '请选择新的解压目录' }
[IO.Compression.ZipFile]::ExtractToDirectory($zip, $target)
& (Join-Path $target 'Elysia-1.34.0-win-x64\Verify-Elysia.cmd')
```
