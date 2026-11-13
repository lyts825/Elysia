# 验收包与本地交付

v1.26.17 的 Windows 打包入口要求使用本版完整离线验收的通过报告。源码中的 `scripts/windows-release-plan.json` 记录了认可的验收计划摘要。普通专项包可以独立运行。当前版本的验证结果见 [项目状态与验收](EXECUTION.md)。

## 复验 v1.26.17 Windows 交付

在 Windows x64 上准备 v1.26.17 源码、Node.js 24.15.0、pnpm 11 和 Git 2.55。将本版验收包解压到 `.local-qa/acceptance-v1.26.17`，在源码根目录执行以下命令。报告目录须为新目录。

```powershell
pnpm install --frozen-lockfile
pnpm verify:local --bundle .local-qa/acceptance-v1.26.17 --output .local-qa/windows-recheck-v1.26.17
node scripts/verification.mjs check-windows --bundle .local-qa/acceptance-v1.26.17 --report .local-qa/windows-recheck-v1.26.17/verification.json
```

本版保留上一版 52 个入口，新增页面编码、锚点导航与后台命令启动三个入口，共 55 个入口、87 份材料。连同前后端类型检查和生产构建，完整验收共 59 项。包规格为 `.local-tests/windows-release-v12617.json`。

页面专项使用真实本地 HTTP 服务，核对手选编码、独立子资源、流错误和原始字节读取。导航专项使用隐藏 Electron 中的实际组件，仅延迟真实定位响应，核对后续阅读操作的归属。后台作业专项覆盖 legacy 与 async，以及实际暂停、取消和恢复门禁。外网、真实模型、Docker 和桌面物理交互的既有验收缺口保留。

## 复验 v1.26.16 Windows 交付

在 Windows x64 上准备 v1.26.16 源码、Node.js 24.15.0、pnpm 11 和 Git 2.55。将本版验收包解压到 `.local-qa/acceptance-v1.26.16`，在源码根目录执行以下命令。报告目录须为新目录。

```powershell
pnpm install --frozen-lockfile
pnpm verify:local --bundle .local-qa/acceptance-v1.26.16 --output .local-qa/windows-recheck-v1.26.16
node scripts/verification.mjs check-windows --bundle .local-qa/acceptance-v1.26.16 --report .local-qa/windows-recheck-v1.26.16/verification.json
```

本版保留上一版 49 个入口的覆盖范围，升级工作区准备与 hooks 材料，新增外部驱动、三方合并边界和终端同步 Git 保护三个入口，共 52 个入口、82 份材料。连同前后端类型检查和生产构建，完整验收共 56 项。包规格为 `.local-tests/windows-release-v12616.json`。

专项使用隔离 Git 仓库和真实工具链，验证外部脚本没有执行、预检拒绝前的文件与索引保持、执行阶段失败后的冲突核验、单向过滤器和未使用配置兼容，以及内建编码与合并。准备中断材料包含真实暂停窗口，并单独构造旧版过滤器失败后的残片来验证升级恢复；不把新策略的提前拒绝称为部分检出。终端专项只运行生产同步 Git 查询，不代表执行过真实 Docker 或供应商。跨盘条件和本地材料管理沿用下一节说明。

## 复验 v1.26.15 Windows 交付

在 Windows x64 上准备 v1.26.15 源码、Node.js 24.15.0、pnpm 11 和 Git。将本版验收包解压到 `.local-qa/acceptance-v1.26.15`，在源码根目录运行以下命令。报告目录须为新目录。

```powershell
pnpm install --frozen-lockfile
pnpm verify:local --bundle .local-qa/acceptance-v1.26.15 --output .local-qa/windows-recheck-v1.26.15
node scripts/verification.mjs check-windows --bundle .local-qa/acceptance-v1.26.15 --report .local-qa/windows-recheck-v1.26.15/verification.json
```

本版保留上一版的 46 个入口，新增深路径工作区、准备中断恢复和 Git hooks 三个入口，共 49 个入口、79 份材料。连同前后端类型检查和生产构建，完整验收共 53 项。包规格为 `.local-tests/windows-release-v12615.json`。

跨盘用例将数据目录放在系统临时目录。复验跨盘行为时，源码与系统临时目录须位于不同卷，并核对专项报告中的 `crossVolume` 为 true；同卷运行不能作为跨盘证据。

新增材料使用真实 Git、工具网关、预览服务或运行调度，核对文件字节、工作区归属和模型请求是否发生。数据库写入故障用例是在完整检出后注入写入失败，不代表操作系统崩溃。Git hooks 用例同时验证显式授权命令仍保留原配置。默认入口自行创建夹具，不依赖旧 QA 目录或 Git 历史；真实模型调用仍未覆盖。

## 复验 v1.26.14 Windows 交付

在 Windows x64 上准备 v1.26.14 源码、Node.js 24.15.0 和 pnpm 11。将本版验收包解压到 `.local-qa/acceptance-v1.26.14`，在源码根目录运行以下命令。报告目录须为新目录。

```powershell
pnpm install --frozen-lockfile
pnpm verify:local --bundle .local-qa/acceptance-v1.26.14 --output .local-qa/windows-recheck-v1.26.14
node scripts/verification.mjs check-windows --bundle .local-qa/acceptance-v1.26.14 --report .local-qa/windows-recheck-v1.26.14/verification.json
```

本版保留上一版的 44 个入口，将集成回归升级为包含原有 5 组的 15 组检查，另增旧合同恢复和模型错误正文两个入口，共 46 个入口、76 份材料。连同前后端类型检查和生产构建，完整验收共 50 项。包规格为 `.local-tests/windows-release-v12614.json`。

集成材料使用真实 Git、工具网关和进程；恢复材料使用真实重规划与调度，并直接调用共享界面门禁；错误正文材料使用合成流及本地 HTTP。默认入口不依赖旧 QA 目录或旧验收包，真实供应商调用仍未覆盖。

## 复验 v1.26.13 Windows 交付

在 Windows x64 上准备 v1.26.13 源码、Node.js 24.15.0 和 pnpm 11。将本版验收包解压到 `.local-qa/acceptance-v1.26.13`，在源码根目录运行以下命令。报告目录须为新目录。

```powershell
pnpm install --frozen-lockfile
pnpm verify:local --bundle .local-qa/acceptance-v1.26.13 --output .local-qa/windows-recheck-v1.26.13
node scripts/verification.mjs check-windows --bundle .local-qa/acceptance-v1.26.13 --report .local-qa/windows-recheck-v1.26.13/verification.json
```

本版保留上一版的 40 个入口，新增任务完成门禁、原始差异集成、命令输出和侧栏派生草稿，共 44 个入口、74 份材料。连同前后端类型检查和生产构建，完整验收共 48 项。包规格为 `.local-tests/windows-release-v12613.json`。

新增回归使用隔离数据、真实工具或应用组件。任务完成用例核对新要求的应用与计划授权；集成用例核对实际文件字节、冲突和权限；命令输出用例检查分块编码与中断；侧栏用例检查草稿保存和迟到响应。默认入口不依赖历史 QA 目录。

导出作业入口沿用原有 11 组断言，准备阶段强杀前先确认 ZIP 归属凭证完整，再核对重启回收；新增凭证写入前强杀的保留用例，共 12 组。本版使用 `.local-tests/project-bundle-jobs-v12613.ts`，旧材料和首轮失败现场保留。

## 复验 v1.26.12 Windows 交付

在 Windows x64 上准备 v1.26.12 源码、Node.js 24.15.0 和 pnpm 11。将本版验收包解压到 `.local-qa/acceptance-v1.26.12`，在源码根目录运行以下命令。报告目录须为新目录。

```powershell
pnpm install --frozen-lockfile
pnpm verify:local --bundle .local-qa/acceptance-v1.26.12 --output .local-qa/windows-recheck-v1.26.12
node scripts/verification.mjs check-windows --bundle .local-qa/acceptance-v1.26.12 --report .local-qa/windows-recheck-v1.26.12/verification.json
```

本版保留上一版的 38 个入口，新增恢复会话和连接响应归属，共 40 个入口、69 份材料。连同前后端类型检查和生产构建，完整验收共 44 项。包规格为 `.local-tests/windows-release-v12612.json`。

恢复用例检查已应用补充、已接受计划、子任务和累计预算。工具副作用已完成而回执写入失败时，恢复工具和收尾阶段仅补回执，不重复执行。连接用例覆盖正常退出、失败重试、来源切换、重复额度查询和迟到轮询。两组入口均可随包导入，不依赖历史 QA 目录。

## 复验 v1.26.11 Windows 交付

在 Windows x64 上准备 v1.26.11 源码、Node.js 24.15.0 和 pnpm 11。将本版验收包解压到 `.local-qa/acceptance-v1.26.11`，在源码根目录运行以下命令。报告目录须为新目录。

```powershell
pnpm install --frozen-lockfile
pnpm verify:local --bundle .local-qa/acceptance-v1.26.11 --output .local-qa/windows-recheck-v1.26.11
node scripts/verification.mjs check-windows --bundle .local-qa/acceptance-v1.26.11 --report .local-qa/windows-recheck-v1.26.11/verification.json
```

本版保留原有的 32 个测试入口，新增运行控制、限流中断恢复、导出目录恢复、导出作业、保存包内容核对和跨项目计划保存，共 38 个入口、65 份材料。每个入口都有自己的日志和超时限制。完整包规格为 `.local-tests/windows-release-v12611.json`。

本版包使用带 `--bundle` 的入口，不附带未被上述测试调用的历史 `.local-tests/verify.ts` 包装文件。旧版本的本地原件和验收包仍保留；无参数命令需要另行取得与历史复验匹配的材料。

## 复验 v1.26.10 Windows 交付

历史验收包为 `.local-qa/acceptance-v1.26.10` 及同名 ZIP，原报告为 `.local-qa/release-report-v1.26.10/verification.json`。使用标签 `v1.26.10` 的源码、Windows x64、Node.js 24.15.0 和锁定依赖运行以下命令。报告目录须为新目录。

```powershell
pnpm install --frozen-lockfile
pnpm verify:local --bundle .local-qa/acceptance-v1.26.10 --output .local-qa/windows-recheck-v1.26.10
node scripts/verification.mjs check-windows --bundle .local-qa/acceptance-v1.26.10 --report .local-qa/windows-recheck-v1.26.10/verification.json
```

该版完整包包含 32 个入口和 57 份材料，便携程序为 `.elysia-runtime/releases/Elysia-1.26.10-win-x64.zip`。

## 复验 v1.26.9 Windows 交付

历史验收包为 `.local-qa/acceptance-v1.26.9` 及同名 ZIP，原报告为 `.local-qa/release-report-v1.26.9/verification.json`。使用标签 `v1.26.9` 的源码、Windows x64、Node.js 24.15.0 和锁定依赖。换机后将验收包解压到上述目录，运行以下命令。报告目录须为新目录。

```powershell
pnpm verify:local --bundle .local-qa/acceptance-v1.26.9 --output .local-qa/windows-recheck-v1.26.9
node scripts/verification.mjs check-windows --bundle .local-qa/acceptance-v1.26.9 --report .local-qa/windows-recheck-v1.26.9/verification.json
```

完整离线包包含 29 个入口和 53 个材料文件，覆盖核心工作流、桌面诊断、异步调度、存储、启动缓存和发行检查。`check-windows` 要求 Windows x64 环境及 `windows-release` 范围的通过报告。`pnpm verify:check` 同时支持 `focused` 范围的专项报告。对照 v1.26.8 原始源码，也可以使用通用检查复核该版已有的专项报告。真实供应商调用、Docker 容器及桌面物理交互的验收状态单独记录。

本地程序包位于 `.elysia-runtime/releases/Elysia-1.26.9-win-x64.zip`。用同目录下的 `.zip.sha256` 核对下载或复制后的 ZIP，完整解压后运行 `Verify-Elysia.cmd` 检查包内文件，再启动 `Elysia.exe`。

## 复验 v1.26.8 构建修复

历史材料为 `.local-qa/build-acceptance-v1.26.8` 目录及同名 ZIP。换机时，将 ZIP 解压到同名目录，在标签 `v1.26.8` 的源码根目录安装锁定依赖后运行以下命令。使用 Windows x64、Node.js 24.15.0 和一个新的报告目录。

```powershell
pnpm verify:local --bundle .local-qa/build-acceptance-v1.26.8 --output .local-qa/build-recheck-v1.26.8
pnpm verify:check --bundle .local-qa/build-acceptance-v1.26.8 --report .local-qa/build-recheck-v1.26.8/verification.json
```

包内有 11 组构建检查和 2 组验收工具检查。用例包括真实编译、并发启动、缓存成品损坏，以及源码变化后拒绝旧报告。工作区配置、应用模块配置、分发许可证和 Windows 启动脚本均计入源码摘要。

## 复验 v1.26.7 存储修复

历史包 `.local-qa/storage-acceptance-v1.26.7` 及同名 ZIP 对应标签 `v1.26.7`。复验该版本时，将 ZIP 解压到同名目录，在 v1.26.7 源码根目录运行下列命令。报告须写入新目录。验收包使用 Windows x64、Node.js 24.15.0 和该版本的锁定依赖。

```powershell
pnpm verify:local --bundle .local-qa/storage-acceptance-v1.26.7 --output .local-qa/storage-recheck-v1.26.7
pnpm verify:check --bundle .local-qa/storage-acceptance-v1.26.7 --report .local-qa/storage-recheck-v1.26.7/verification.json
```

包内含 5 个入口，共 47 组存储检查。运行器还会执行前后端类型检查和生产构建。

## 取得并运行验收包

从 v1.24.0 起，验收材料可独立打包。正式仓库保存运行器和交付检查，测试脚本、合成数据和报告保留在被忽略的本地目录。新检出目录需要同时取得对应版本的验收包；仅有 Git 源码无法运行包内用例。

本轮复验还需要 Git。按本页开头的命令取得新报告后，也可以使用通用入口核对报告。该入口同时接受 `focused` 和 `windows-release` 两类报告。

```powershell
pnpm verify:check --bundle .local-qa/acceptance-v1.26.17 --report .local-qa/windows-recheck-v1.26.17/verification.json
```

包必须匹配当前应用版本、构建输入摘要、锁文件、Node 精确版本、操作系统和 CPU 架构。运行器先校验清单和各文件的 SHA-256。若 `.local-tests/` 中的同名文件内容不同，运行器保留原件并退出。

报告和验收包可以使用已有的父目录，但 `--output` 指定的最后一级目录必须由本次命令独占创建。多个进程争用同一路径时，只有先建成目录的进程可以写入。运行器取得报告目录后才把缺失的材料复制到 `.local-tests/`。此后若命令准备或执行失败，可查看 `verification.json` 中的错误，修复原因后用新的报告目录重试。

每次验收依次执行前后端类型检查、前后端生产构建及包内全部入口。非零退出、启动失败或超时均记为失败，后续入口不再执行。报告保留已执行项及各自日志；缺少任一必需项不能通过交付检查。验收结束时再次核对构建输入和材料，避免验证过程中内容改变。

可用 `node scripts/verification.mjs inspect --bundle 包目录` 只读核对清单。运行器也支持 `--root 源码目录`，用于对另一份干净源码副本复验。无参数的 `pnpm verify:local` 保留历史 `.local-tests/verify.ts` 入口；该入口没有生成交付报告，不能直接用于打包放行。

验收包包含可执行脚本，应由维护者提供并核对。摘要用于检测内容变化，不证明发布者身份。运行器设置 `ELYSIA_VERIFICATION_OFFLINE=1` 供脚本识别，但不提供网络沙箱；本轮包内夹具自行拒绝外网或注入合成服务，真实模型调用未执行。

## 制作验收包

维护者在 `.local-tests/` 内保存包规格。以下命令用于首次创建本版验收包。已有同名包时，选择另一个新目录，以便保留原件。

```powershell
pnpm verify:bundle --spec .local-tests/windows-release-v12617.json --output .local-qa/acceptance-v1.26.17
```

规格为 JSON 对象，包含以下字段：

| 字段                 | 含义与约束                                                                                                              |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `files`              | 1 至 512 个文件路径，包括入口及其辅助材料。全部位于 `.local-tests/`，扩展名限定为 `ts`、`tsx`、`mjs`、`cjs` 或 `json`。 |
| `suites`             | 1 至 64 个入口，按数组顺序执行。每项含 `id`、`entry`、`timeoutMs`，可选 `args`。                                        |
| `suites[].id`        | 小写字母开头，可含数字和连字符，最多 64 字符。标识不能重复，也不能占用四个类型检查与构建步骤的名称。                    |
| `suites[].entry`     | 必须在 `files` 中，且为可执行脚本。TypeScript 入口通过本地 `tsx` 运行。                                                 |
| `suites[].timeoutMs` | 1,000 至 600,000 毫秒。Windows 超时会结束本次检查的子进程树。                                                           |
| `suites[].args`      | 最多 16 个字符串参数，每项最多 1,000 字符；直接传给进程，不经过 Shell 拼接。                                            |

包内文件总量上限为 64 MiB。制作与读取均拒绝路径越界、链接及大小写重复的文件名。构建输入或脚本变化后需要生成新包、重新验收；不能修改旧报告冒充新结果。保留原始失败报告和仍有用途的复验材料。

制作和检查验收包时，输出中的 `planDigest` 绑定每份材料的相对路径、长度和内容摘要，也绑定各入口的顺序、名称、脚本、参数与超时。维护者调整完整清单时，先核对材料和入口差异，再将确认的摘要写入对应源码的 `scripts/windows-release-plan.json`。策略文件也计入源码摘要，因此更新后需要为新源码重新制包并执行全部入口。运行器根据包的实际内容和源码策略判定 `scope`。

## Windows 打包与中断重试

本版完整报告通过 `check-windows` 后，可在同一源码目录运行打包命令。

```powershell
pnpm package:windows --verification-bundle .local-qa/acceptance-v1.26.17 --verification-report .local-qa/windows-recheck-v1.26.17/verification.json
```

命令在构建前检查报告，在包内文件校验结束后再次核对同一份清单。材料缺失、内容变化、版本不符、检查失败或只有专项报告时，打包会中止。便携包的 `resources/app/distribution.json` 记录验收范围、材料计划摘要、清单摘要、源码摘要和验收时间，可与本地报告逐项对应。

默认输出父目录为 `.elysia-runtime/releases/`。归档模式生成 `Elysia-1.26.17-win-x64/` 程序目录、同名 ZIP 和 `.zip.sha256` 校验文件。需要单独生成程序目录时，可使用 `--no-archive` 并指定另一输出路径。

请将 `.publish-<程序名>/` 收据和同目录的交付产物一起保留。本版收据目录名为 `.publish-Elysia-1.26.17-win-x64/`。发布中断后，使用同一源码、运行环境、验收输入、归档模式和 `--output` 路径重跑原命令。已有收据时，打包器会核对记录中的产物，继续发布尚未就位的部分。遇到不属于本次发布的同名目标时，保留原件，改用另一个输出目录。

通过本地交付检查只说明包内列出的检查成功。真实模型质量、供应商费用与缓存、Docker 执行、安装升级、签名和公开发布仍按各自条件验收。本地报告不是签名证明，本地打包也不发布到外部平台。
