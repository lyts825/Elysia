/**
 * 内部 Git 操作禁用目录 hooks、内部事件的配置式 hooks 和 fsmonitor，
 * 并在 Windows 启用长路径处理；不修改仓库或用户配置。
 * 显式授权命令不使用此入口；会转换文件的操作还须核对外部驱动，不能静默跳过转换。
 * EN: Disable directory hooks, configured hooks for internal events and fsmonitor, enabling Windows
 * long paths with command-local settings.
 * Explicit commands do not use this helper. File conversion also requires external-driver checks.
 */
export function internalGitArgs(args: string[]) {
  return [
    '-c',
    'core.hooksPath=/dev/null',
    '-c',
    'hook.reference-transaction.enabled=false',
    '-c',
    'hook.post-index-change.enabled=false',
    '-c',
    'hook.post-checkout.enabled=false',
    '-c',
    'core.fsmonitor=false',
    ...(process.platform === 'win32' ? ['-c', 'core.longpaths=true'] : []),
    ...args,
  ];
}
