# Elysia 当前状态与验收

## 当前迭代

2026-11-13，v1.26.16 → v1.26.17，基线为 `bd3be7d`，工作区起点干净。本轮已完成 HTML 页面编码、迟到定位覆盖阅读操作，以及后台命令漏启动三项修复。独立完整验收 59 项、实际便携检查 6 项通过，已完成本地程序与版本标签交付。数据库沿用 schema12，最低读取版本为 1.26.0。

## 范围与验收

| 优先级 | 事项 | 状态 | 负责人及验收依据 |
| --- | --- | --- | --- |
| P1 | HTML 手选编码与流错误传递 | 已完成 | 服务端代理；11 组真实 HTTP 回归在完整包中通过。 |
| P1 | 迟到定位响应与阅读操作归属 | 已完成 | 界面代理；实际组件 8 组、37 个案例在完整包中通过。 |
| P1 | 后台命令在等待子任务时启动 | 已完成 | 运行代理；6 组在完整包中通过，暂停、取消及未知状态门禁保持。 |
| P1 | 项目计划任务与运行恢复审视 | 已完成 | 主代理；当前服务组成下 7 组通过，未确认产品缺陷。 |
| P2 | 独立整包验收与本地交付 | 已完成 | 主代理；59 项完整验收、6 项便携检查与 ZIP 逐文件核对通过，本地标签已建立。 |

上一轮终端签名字节审计因自动内容检查中止，仍无缺陷结论，不恢复或变相重试。此前被自动审批拒绝删除的目录继续保留，包括 `.local-qa/release-repro-v12616-kFZytl`；本轮不再尝试清理这些路径。

## v1.26.17 审视证据

HTML 源码按手选 GB18030 正常读取，但页面地址丢失编码，真实 HTTP 返回替代字符。超过首段检查范围的非法字节也会静默替换并完成响应。3 组基线证据为 `.local-qa/preview-encoding-audit-v12617-YdHEcn/result.json`。修复将主文档编码传入页面资源，并对改写流严格解码；独立 CSS 等资源保留自身编码，原始下载与 Range 保留原始字节。

严格解码还暴露了流交接窗口：路径复核尚未完成时，短坏文件已发出未处理错误，原始证据为 `.local-qa/preview-handoff-before-v12617-EVIvIC/uncaught.json`。现提前观察流错误，并在路径复核后向 HTTP 层传递失败。最终 11 组、41 次真实本地 HTTP 请求通过，报告为 `.local-qa/preview-encoding-v12617-n6lLzc/result.json`。短坏资源返回 `400 FILE_ENCODING`；长坏尾部在已发出 200 后中断，未完成响应，不能把状态码单独当作读取成功。文件句柄和客户端均已关闭，外网、凭据、模型与命令执行计数为 0。

真实组件中，锚点定位响应迟到会覆盖用户刚选择的下一页；切文件后旧请求虽取消，定位等待提示仍可能残留。2 组原始证据为 `.local-qa/preview-navigation-audit-v12617-hDstXs/result.json`。夹具只延迟已经完成的真实定位响应，不替换响应内容。修复将结果、错误和等待状态绑定当前定位请求，后续明确阅读操作撤销旧意图。

独立复核另确认过期检查点提示会遮住新的定位结果，失败证据为 `.local-qa/preview-navigation-v12617-ztjQNL/result.json`。当前定位完成时清除旧文件提示，后续 Markdown 渲染提示仍可显示。最终 8 组、37 个真实组件案例通过，报告为 `.local-qa/preview-navigation-v12617-yyFC6s/result.json`；覆盖迟到成功及真实错误、正常与继续定位、旧检查点、任务切换和卸载。原 34 案例报告及失败现场均保留。

后台命令返回已接收后，异步工作区准备可能晚于 `join_tasks`。任务进入等待子任务状态后，旧启动检查拒绝命令，作业进入未知状态并继续占用槽位。legacy 与 async 的真实执行证据分别为 `.local-qa/background-start-wait-audit-v12617-P8t259/result.json` 和 `.local-qa/background-start-wait-audit-v12617-pOKpDU/result.json`。修复仅补充任务等待原因 `children`，运行级门禁、暂停和取消规则保持。

后台启动 6 组回归通过，证据为 `.local-qa/background-start-wait-v12617-YkxuTU/result.json`。legacy 与 async 的四组正向场景各启动一次真实本地命令；async 暂停和取消窗口均未启动命令，保留未知副作用核验，真实恢复动作返回 `BACKGROUND_JOB_UNSETTLED`。每组请求与结果投递均只有一次，工具调用和结果完整配对。旧夹具 `OA15vr` 把暂停后的任务等待原因误写为 `paused`，保留该失败记录，未计入通过数。

项目计划任务在当前服务组成下 7 组通过，报告为 `.local-qa/project-schedules-audit-v12617-iM8Xqo/result.json`。覆盖重复时段、创建回滚、配置变化、恢复、授权和真实 HTTP 范围检查，未修改正式调度代码。历史夹具直接创建 Kernel，因缺少当前能力组合而失败；该结果记录在 `.local-qa/project-schedules-v1100-cnIuOu/audit-setup-failure.json`，不计为产品缺陷。

## v1.26.17 本地验收与交付

本版包含 87 份材料、55 个入口，连同类型检查和生产构建共 59 项。上一版的 80 份业务材料字节不变，门禁和规格更新，新增编码、定位和后台启动三个入口。材料核对记录为 `.local-qa/release-materials-v1.26.17.json`。

验收包为 `.local-qa/acceptance-v1.26.17` 及同名 ZIP。ZIP 的 88 个文件逐项核对通过，大小 504,701 字节，SHA-256 为 `7862330c37b4b7b8f910ed0ee5e345151e489f0cdfc940f0618c705da10f46b3`；证明为 `.local-qa/acceptance-archive-v1.26.17.json`。

独立源码副本首次导入材料后，59 项完整验收与 Windows 发行门禁通过，进程正常退出。报告为 `.local-qa/release-report-v1.26.17/verification.json`，源码输入摘要为 `fb3dafa071f2ffad49904f9b1eafe262b4ee8bb96716b18ec97d8969bdafe7d6`。九个相关入口的 94 组明细保存在 `.local-qa/release-specific-v1.26.17.json`，原始报告另存于 `.local-qa/release-details-v1.26.17/`，内容摘要逐项一致。

Windows 程序从干净源码提交 `6aff234` 制作，本地版本标签为 `v1.26.17`。后续交付记录仅改文档，构建输入摘要保持不变。程序包为 `.elysia-runtime/releases/Elysia-1.26.17-win-x64.zip`，大小 201,994,404 字节，SHA-256 为 `349fa23dd350794c8651d2c5680586606dfea4e11a9cb1d0a559590d714584f2`。ZIP 的 4,183 个文件逐项核对，包内校验器通过；证明为 `.local-qa/archive-verification-v1.26.17.json`。

实际包内 Node 与 Electron 完成 6 项检查：包内生产依赖解析、不依赖系统 Node/pnpm、隐藏启动就绪、重复启动复用、安全退出并保留数据，以及运行后全文件校验。报告为 `.local-qa/windows-portable-v1.26.17.json`。程序未签名、未推送远端或对外发布；真实供应商、Docker 和桌面物理交互缺口保留。

成功验收的临时源码副本与便携运行目录已清理，9 份原始专项报告已另存并核对摘要。原始失败现场、跨盘证据和此前被拒绝清理的目录保留，旧清理未重试；测试材料未纳入 Git。清理记录为 `.local-qa/release-cleanup-v1.26.17.json`。

## v1.26.16 审视证据

内部 Git 在 exec=false、规划阶段，以及冻结 Docker 命令后端的任务中，仍可在宿主执行 clean/smudge/process 与 fsmonitor。真实隔离复现 5 组通过，原始报告为 `.local-qa/git-autoexec-audit-v12616-T0LJ5A/result.json`。自定义合并驱动器另有 2 组真实父子集成证据，报告为 `.local-qa/git-merge-driver-audit-v12616-QsSJE7/result.json`；显式命令后端未被调用。原文件和配置保持，外网及真实模型未调用。

目录 hooks 限制不能阻止配置式 hooks，基线复现在 `.local-qa/git-config-hooks-audit-v12616-402RiE/result.json`。内部命令补充 reference-transaction、post-index-change 与 post-checkout 事件开关；升级材料保留原有四组断言，并确认显式授权 exec 仍执行原 hooks。候选检查及最终完整包中的 4 组均通过，最终明细见本版专项汇总。

内部操作在实际工作区读取有效配置、冻结基线或当前文件属性，按转换方向拒绝外部驱动，并设置命令级后备限制；不修改配置、不静默跳过转换。条件配置对照证明源仓库判断不能代替目标工作区：所有平台统一先登记空工作区，再核对目标配置并检出基线；既有目录继续只核验。外部驱动没有独立授权入口，任务 exec 权限也不作为隐式放行依据。

终端同步适配专项 6 组通过，证据为 `.local-qa/git-terminal-policy-v12616-LGPhr3/result.json`；原签名计算与同步验收边界保持，本项只验证本地 Git 保护，不代表真实 Docker 执行。工作区准备回归升级后 10 组通过，证据为 `.local-qa/workspace-preparation-v12616-SCzsSV/result.json`；分别验证真实暂停窗口、当前过滤器预拒绝和直接 Git 构造的旧版失败检出残片，其余恢复断言保留。旧 v15 材料不改写。

冻结后的过滤器专项 21 组通过，报告为 `.local-qa/git-autoexec-v12616-SGoeJ3/result.json`，覆盖单向过滤器、内建编码、冻结属性、全局与条件配置、预览，以及补丁新增属性。合并专项前 20 组通过，报告为 `.local-qa/git-merge-driver-v12616-niYud3/result.json`；三个保留名称的字面驱动及裸属性另有一组 6 场景通过，报告为 `.local-qa/git-merge-driver-v12616-aBtMo9/result.json`。Git 执行阶段才能区分的属性，以及仅父目录配置使新属性生效的情况，明确保留冲突索引并进入核验，不宣称没有副作用。正常预检拒绝则保持双方文件、索引与配置。

签名审计的首个材料因“文本 diff OID 应为 40 位”的错误前提断言失败，不能作为产品缺陷证据；暂存后的真实补丁对照仍不同。现场为 `.local-qa/terminal-signature-audit-v12616-Ydc4xu/` 与 `.local-qa/terminal-signature-prefix-v12616-ICnx4N/`。后续分支被自动内容检查中断，未重试，未生成或运行 not_applied 复现；两项进程均已退出，无已知存活夹具进程。

## v1.26.16 本地验收与交付

本版验收包含 82 份材料、52 个入口，连同类型检查和生产构建共 56 项。上一版 75 份材料原样保留，准备恢复与 hooks 材料升级，并新增外部驱动、合并驱动和终端同步保护三个入口。包为 `.local-qa/acceptance-v1.26.16` 及同名 ZIP；ZIP 的 83 个文件逐项核对通过，大小 479649 字节，SHA-256 为 `eb2c9d3de1071d3cdd41df8a2a9a3eba95d2ffebd993f2628f22fb123fa27832`。归档证明为 `.local-qa/acceptance-archive-v1.26.16.json`。

独立源码副本首次导入本版材料后，56 项完整验收与 Windows 发行门禁通过。报告为 `.local-qa/release-report-v1.26.16/verification.json`，源码输入摘要为 `db088fa5451b60b549658361c0376a53ea65031268cf8f71b3074164257c9561`。六个直接相关入口的 69 组明细保存在 `.local-qa/release-specific-v1.26.16.json`，包括两项真实 D/C 跨盘场景。终端专项仍只验证本地 Git 查询，真实 Docker、供应商和桌面物理交互缺口保留。

证据汇总辅助脚本曾因旧 hooks 报告没有总状态字段退出，完整验收本身已通过；随后核对其四组结果、入口退出码与源码哈希完成汇总，没有改写原报告或重跑测试。经过与当前源码的再次绑定核对，明细已保存，过程证据为 `.local-qa/release-evidence-collection-v1.26.16.json`。

自动审批拒绝清理成功验收后的临时源码副本，返回 `blocked by policy`，因此保留 `.local-qa/release-repro-v12616-kFZytl`，不换方法重试；其依赖目录链接已正常解除。跨盘诊断材料、原始复现与失败现场继续保留；测试材料均未纳入 Git。清理状态见 `.local-qa/release-cleanup-v1.26.16.json`，此前被拒绝的清理未再次尝试。

Windows 程序包从干净源码提交 `bdebbc2` 制作，本地版本标签为 `v1.26.16`。后续交付记录只更新文档，构建输入摘要保持不变。包为 `.elysia-runtime/releases/Elysia-1.26.16-win-x64.zip`，大小 201994015 字节，SHA-256 为 `ef904ee921f770ddd89f3d30bd21d3eb50dd2f609ad2581b7b3c0f22a66d9c2e`。ZIP 的 4183 个文件逐项核对，包内校验器通过；证明为 `.local-qa/archive-verification-v1.26.16.json`。

实际包内 Node 与 Electron 完成 6 项检查：生产依赖在包内解析、不依赖系统 Node/pnpm、隐藏启动就绪、重复启动复用、安全退出并保留数据、运行后全文件核对。报告为 `.local-qa/windows-portable-v1.26.16.json`。成功便携运行临时目录已清理，程序目录无新增运行文件；此前被拒清理的源码副本继续保留，清理状态仍为部分完成。程序未签名、未推送远端或对外发布。

## v1.26.15 复现与修复证据

真实 Git 与工具网关在 222 字符工作树目标上重现创建失败，证据为 `.local-qa/worktree-depth-v12615-Vb4RJL/`。对照表明，只开启 `core.longpaths` 无法绕过内部显式 `GIT_DIR` 长度检查；相对路径只解决同盘情形。跨盘候选对照保留在 `.local-qa/worktree-cross-v12615-FbXelF/`，机制可对照 [当前 Git for Windows 源码](https://github.com/git-for-windows/git/blob/v2.55.0.windows.5/setup.c#L1082)。

Windows 新工作区先登记，再从目标目录检出基线，只有本次新建成功的目录进入检出；命令级长路径设置不写入用户或仓库配置。既有目录只做恢复核验，不自动重置。深文件预览还曾以 Git 退出码 0 错报文件删除，终端签名查询也失败，证据为 `.local-qa/worktree-depth-v12615-4LuVOJ/`；两处查询现已使用同一命令设置，原取消、时间和输出限制保持。

最终深路径专项 7 组通过，报告为 `.local-qa/worktree-depth-v12615-fBfzbU/result.json`。真实 D/C 跨盘、主仓库与关联工作树、222 字符工作树和 276 字符中文/空格/emoji 文件均覆盖完整工具、字节集成和预览流程。终端组只验证实际生产方法中的本地 Git 签名，不代表执行过 Docker。通过结论不泛化为无限长路径支持。

检出过程中通过真实暂停接口结束准备，旧恢复入口只因存在 `.git` 就把残片交给模型，后续读取基线文件失败。原始证据为 `.local-qa/workspace-interruption-audit-v12615-7EMC2m/`。另一个真实失败用例证明，同仓库复制的 `.git` 指针可能让两个目录共用索引，证据为 `.local-qa/workspace-preparation-v12615-laMlrj/`。

恢复核验检查目录、共同仓库、HEAD、索引、反向目录指针及检出状态，拒绝无法确认的现场并保留文件；已经登记的工作区仍允许正常修改。10 组同次通过，报告为 `.local-qa/workspace-preparation-v12615-c2jJZV/result.json`，包括真实暂停、过滤器失败、异仓/异基线/他人索引、用户文件、跳过检查标记及正常恢复。完成检出后未登记的窗口通过注入数据库写入失败验证，不声称执行过操作系统崩溃测试。

命令执行权限为 false 时，内部准备和差异入口仍触发 `post-checkout`、`post-index-change`。原始证据为 `.local-qa/git-hooks-audit-v12615-NIsuUt/`。内部创建、差异和集成现使用命令级设置跳过 hooks；4 组在最终源码的完整包中再次通过，详细结果与其余新增专项一并保存在 `.local-qa/release-specific-v1.26.15.json`。显式授权的 exec 保持 hook 行为，仓库配置字节不变；过滤器等其他 Git 机制不在本次 hooks 限制范围内。

## v1.26.15 交付

本版包包含 79 份材料、49 个入口，连同类型检查与生产构建共 53 项。上一版的 74 份业务材料原样保留，门禁和规格升级为本版，新增三个入口。包为 `.local-qa/acceptance-v1.26.15` 及同名 ZIP；ZIP 的 80 个文件已逐项核对，证明为 `.local-qa/acceptance-archive-v1.26.15.json`。ZIP 大小 460797 字节，SHA-256 为 `d6894efc24a8e7e70290fa612c8e62b581ff5888cf38f98a07cd5bc3b0d21ae7`。

独立源码副本首次导入本版材料后，53 项完整验收通过，Windows 发行门禁核对通过。报告为 `.local-qa/release-report-v1.26.15/verification.json`，源码输入摘要为 `f39701549af894fc874df7c675b7310855cd88842049d92414e8e27058f2a9c4`。便携程序从干净源码提交 `9d1941a` 制作，后续交付记录仅改文档，构建输入摘要不变；本地版本标签为 `v1.26.15`。

实际包内 Node 与 Electron 完成 6 项检查，包括生产依赖解析、不依赖系统 Node/pnpm、隐藏就绪、重复启动复用、安全退出与运行后全文件校验。报告为 `.local-qa/windows-portable-v1.26.15.json`。

程序包为 `.elysia-runtime/releases/Elysia-1.26.15-win-x64.zip`，大小 201988384 字节，SHA-256 为 `91c47e2e1996c7fd5abfc6189a87167baec29834e6b16570cd85fc467d62c8ad`。ZIP 的 4182 个文件逐项核对，报告为 `.local-qa/archive-verification-v1.26.15.json`；包内校验器也已通过。成功便携启动夹具已清理，程序目录无新增运行文件。程序未签名，未对外发布。

原始复现、候选失败和最终专项证据保留，测试材料没有纳入 Git。成功完整验收的临时源码副本已清理，新增专项 21 组详细结果保存在 `.local-qa/release-specific-v1.26.15.json`。自动审批拒绝清理本次两个跨盘夹具，返回 `blocked by policy`；目录仍保留，不再重试。实际目录及清理状态见 `.local-qa/release-cleanup-v1.26.15.json`。此前自动审批拒绝清理的目录未再次尝试删除，包括 `.local-qa/native-contract-finalization-audit-kaDmiH`；原拒绝仅返回 `blocked by policy`。

下一轮继续审视 Git 自动执行配置与命令授权的边界。真实供应商、Docker 和桌面物理交互的既有验收缺口保留。

## 上一版交付

v1.26.14 的源码提交为 `8f88e35`，交付记录提交为 `7599bda`，本地标签为 `v1.26.14`。完整离线验收 50 项、实际便携检查 6 项通过，ZIP 的 4180 个文件逐项核对。对应报告和验收包保留在 `.local-qa/release-report-v1.26.14/`、`.local-qa/windows-portable-v1.26.14.json`、`.local-qa/archive-verification-v1.26.14.json` 和 `.local-qa/acceptance-v1.26.14` 及同名 ZIP。

程序包为 `.elysia-runtime/releases/Elysia-1.26.14-win-x64.zip`，大小 201984493 字节，SHA-256 为 `9b89e6d326c6222668cdaec83326519d9a043f86956295d86acdc882497acead`。旧深路径失败现场和验收包继续保留，不改写上一版报告。程序未签名、未对外发布。

## 文档与历史

日常使用见 [使用指南](usage.md)，版本变化见 [更新记录](../CHANGELOG.md)，验收包与打包见 [本地交付说明](VERIFICATION.md)。当前状态仅记录本轮结论与仍有效的验收缺口。

历史记录保留在 Git 提交中，可查阅 [v1.26.1 状态与验收](https://github.com/lyts825/Elysia/blob/2ab184d9f0570f3ed22ef76609e526601ed42c25/docs/EXECUTION.md) 和 [截至 v1.23.42 的原始执行记录](https://github.com/lyts825/Elysia/blob/2ab184d9f0570f3ed22ef76609e526601ed42c25/docs/history/execution-through-v1.23.42.md)。历史通过结论仅适用于当时版本，不表示当前版本重新完成验收。原始执行记录的本地文件保留，但不再作为当前源码文件跟踪。

v1.26.10 的完整离线验收报告为 `.local-qa/release-report-v1.26.10/verification.json`，对应源码提交为 `541357b`。上次 GitHub 源码交付见 [v1.26.2 状态与验收](https://github.com/lyts825/Elysia/blob/a7ebdf5da80449e79fe343c91f9f820bd45f2765/docs/EXECUTION.md)。

## 上传范围

保留源码、锁文件、启动与维护脚本、运行资源、提示词、技能和必要文档。依赖、构建输出、环境密钥、运行数据、测试脚本、截图、报告、便携包及临时文件由精确忽略规则排除。验证运行器和第三方许可证是必要工程文件，继续跟踪。

公开仓库为 [lyts825/Elysia](https://github.com/lyts825/Elysia)。v1.26.2 已推送至 `main`。v1.26.17 已完成本地源码、验收材料、便携程序和版本标签交付，未推送远端。

## 未完成的验收与能力边界

最近一次只读检查（2026-11-13）：Docker CLI 29.6.1 可用，Linux 引擎管道仍不存在，服务 `com.docker.service` 为 Stopped。本轮没有启动或修改服务，也未执行真实容器和模型调用。下表其余项目保留历史验收状态。

| 事项                                    | 状态                     | 完成条件与历史依据                                                                                                                                         |
| --------------------------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 原生命令的 Docker 后端                  | 待验收，环境阻塞记录保留 | v1.21.0 已验证引擎不可用时明确失败且不回退本机。引擎可连接并备有测试镜像后，仍须核对目录挂载、只读与网络限制、退出状态、取消和超时、重启后的残留容器清理。 |
| Agent 终端固定镜像与供应商执行          | 待验收，环境阻塞记录保留 | v1.23.0 记录 Docker Linux 引擎管道不存在。就绪后须验证固定 CLI 镜像安装、实际供应商任务、失败与取消，包含新增 Antigravity 和 Claude Code。                 |
| OpenAI Responses API 密钥通道及首次授权 | 待验收                   | v0.24.0 明确未覆盖真实 OpenAI API Key 通道；订阅实测使用已有登录，不能替代首次网页登录或设备码授权验收。                                                   |
| 当前多模型与提示词质量                  | 待验收                   | v1.20.0 交叉评审、v1.21.0 工具审核及 v1.22.x 提示词和技能只完成相应本地协议验证。需在相同模型与任务集上核对真实评分、审核、技能选择和任务质量。            |
| 供应商缓存与成本观测                    | 待验收                   | 补齐重复、分叉、TTL 和失效场景，以及真实账号限制、费用与用量记录。已有短重复命中不能代替完整矩阵，缺失费用不能记为零。                                     |
| 桌面物理交互                            | 待验收                   | 历史物理前台聚焦和系统通知实际展示仍缺完整证据；隐藏 Electron、capturePage 或通知替身仅证明对应渲染与协议行为。                                            |
| 稳定版发布                              | 待验收                   | 在选定发布版本上复核 A1～A10 的适用项，记录真实模型、缓存和当前安装升级结果，处理数据完整性问题。代码提交、本地标签或旧便携包不等于已发布。                |

Antigravity 与 Claude 暂不支持经 Elysia 核验的原会话续接，内部用量仍为未知。终端计划模式及外部 CLI 调用预算沿用 [终端能力说明](AGENT_TERMINALS.md)；存储优化不改变这些能力的状态。真实模型评审也不替代用户的最终语义验收。

另有一项历史数据恢复记录需要保留：v0.6.18 曾记录正式数据库读取错误，离线候选尚未完成语义恢复验收，后续条目仍保留该缺口。本轮未访问正式数据，也没有找到明确关闭该事项的记录，因此只标记为“历史待确认”，不推断当前正式库仍损坏。原始保全及诊断依据为 `.local-qa/production-db-copy-v078-fJIN1B/`。后续处理须先核对实际数据和保全材料，不依据旧文档直接覆盖或恢复数据库。

## 验证入口与验收条件

按改动范围复用最短有效入口。只改文档时核对引用、版本和格式；未改动的业务验证不重复运行。

| 范围             | 入口                                                                                                                                                                     | 使用条件                                                                                                             |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| 类型与构建       | `pnpm typecheck`、`pnpm build`                                                                                                                                           | 代码或构建范围变化时运行；只读历史通过记录不等于本次已执行。                                                         |
| 可携带本地验收   | `pnpm verify:local --bundle 包目录 --output 新报告目录`                                                                                                                  | 导入匹配当前构建输入的材料，运行类型、构建及全部入口；生成交付检查报告。用法见 [验收包与本地交付](VERIFICATION.md)。 |
| 历史本地核心验收 | `pnpm verify:local`                                                                                                                                                      | 调用 `.local-tests/verify.ts`；缺材料时明确失败。无参数入口不生成打包所需报告。                                      |
| 存储优化复验     | `node .local-tests/storage-v12344/run.mjs`                                                                                                                               | 需要本地冻结基线；对照全部表内容、错误语义和 SQL、压缩、插入计数。正文与思考专项入口见同目录。                       |
| 任务中心性能复验 | `node .local-tests/perf-task-center.mjs`                                                                                                                                 | 需要冻结基线及检查脚本；与实际基线对照完整响应、错误、正文摘要和 SQL 计数。                                          |
| 运行列表性能复验 | `node .local-tests/perf-run-list.mjs`                                                                                                                                    | 需要本地基线及检查脚本；保持搜索、旧记录回填、损坏补页、取消和并发语义。                                             |
| 完整发布验收     | 历史文档的 [十一 最小验收集](https://github.com/lyts825/Elysia/blob/2ab184d9f0570f3ed22ef76609e526601ed42c25/docs/history/execution-through-v1.23.42.md#十一-最小验收集) | A1～A10 保留为验收目录，执行时逐项注明当前适用范围与证据，不能沿用早期阶段状态宣称全部通过。                         |

已安装的本地工具可直接通过 `node_modules/.bin` 调用。无需为重复检查重新安装依赖。缺少本地材料时，应恢复相应复验入口或明确记录未执行，不能删减断言后报告通过。

测试脚本、合成数据、报告、截图和冻结基线保留在 `.local-tests/`、`.local-qa/` 等精确忽略目录。历史证据路径相对于项目根目录；新检出目录不保证附带这些材料。清理只处理已确认无用途的具体目标，保留有效失败证据、用户数据和用途未明的文件。
