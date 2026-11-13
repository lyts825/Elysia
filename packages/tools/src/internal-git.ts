/**
 * 内部 Git 操作用命令级设置跳过项目 hooks，并在 Windows 启用长路径处理；不修改仓库或用户配置。
 * 显式授权的命令执行不使用此入口；过滤器等其他 Git 机制不在此函数的范围内。
 * EN: Skip project hooks and enable Windows long-path handling using command-local configuration.
 * Explicitly authorized commands do not use this helper; other Git mechanisms such as filters
 * are outside its scope.
 */
export function internalGitArgs(args: string[]) {
  return [
    '-c',
    'core.hooksPath=/dev/null',
    ...(process.platform === 'win32' ? ['-c', 'core.longpaths=true'] : []),
    ...args,
  ];
}
