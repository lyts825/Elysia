/** 只读核对尚未登记的 Git 工作区，避免把中断检出的残片当作已准备完成。
 * EN: Inspect an unregistered Git worktree without changing files or its index before adopting it. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { AppError } from '../../contracts/src/index.js';
import { internalGitArgs } from './internal-git.js';
import { protectInternalGit } from './git-policy.js';
import type { Processes } from './processes.js';

const samePath = (left: string, right: string) => {
  const normalize = (value: string) => {
    const absolute = path.resolve(value);
    return process.platform === 'win32' ? absolute.toLowerCase() : absolute;
  };
  return normalize(left) === normalize(right);
};

/** 已登记的工作区允许正常修改；此检查仅用于创建完成但任务记录尚未落库的恢复窗口。
 * EN: Registered worktrees may be dirty. Only inspect the recovery window before workspace persistence. */
export async function assertPreparedWorktree(
  processes: Pick<Processes, 'run' | 'runBytes'>,
  taskId: string,
  source: string,
  directory: string,
  baseline: string,
  signal?: AbortSignal,
): Promise<void> {
  const incomplete = (reason: string): never => {
    throw new AppError(
      'WORKSPACE_PREPARATION_INCOMPLETE',
      `工作区准备未完成或归属无法确认，现有文件已保留：${directory}。${reason}；请核对目录与 Git 状态后重试。`,
    );
  };
  const git = async (cwd: string, args: string[], limit = 65536) => {
    signal?.throwIfAborted();
    const result = await processes.run(
      taskId,
      'git',
      internalGitArgs([
        '--no-optional-locks',
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.untrackedCache=false',
        '-c',
        'core.ignorestat=false',
        '-c',
        'core.trustctime=true',
        ...args,
      ]),
      cwd,
      60000,
      limit,
      signal,
    );
    signal?.throwIfAborted();
    if (result.exitCode !== 0 || result.timedOut || result.truncated) incomplete('无法完整核对 Git 工作区');
    return result.stdout;
  };
  try {
    signal?.throwIfAborted();
    if (
      !(await fs.lstat(directory)).isDirectory() ||
      !(await fs.lstat(path.join(directory, '.git'))).isFile()
    )
      incomplete('目标不是完整的独立 Git 工作区');
    const expectedRoot = await fs.realpath(directory);
    const sourceCommon = (
      await git(source, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
    ).trim();
    const identity = (
      await git(directory, [
        'rev-parse',
        '--path-format=absolute',
        '--show-toplevel',
        '--git-common-dir',
        '--git-path',
        'index',
        '--absolute-git-dir',
        'HEAD',
      ])
    )
      .trimEnd()
      .split(/\r?\n/);
    if (
      identity.length !== 5 ||
      !samePath(await fs.realpath(identity[0]), expectedRoot) ||
      !samePath(await fs.realpath(identity[1]), await fs.realpath(sourceCommon)) ||
      identity[4] !== baseline
    )
      incomplete('工作区所属仓库、目录或基线不匹配');
    const backlink = (await fs.readFile(path.join(identity[3], 'gitdir'), 'utf8')).trim();
    if (
      !samePath(
        await fs.realpath(path.resolve(identity[3], backlink)),
        await fs.realpath(path.join(directory, '.git')),
      )
    )
      incomplete('工作区索引属于另一个目录');
    if (!(await fs.lstat(identity[2])).isFile()) incomplete('工作区索引未完成');
    try {
      await fs.lstat(identity[2] + '.lock');
      incomplete('工作区索引仍有未结算的锁文件');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    // 不信任跳过检查的索引标志；只读状态检查也不得运行 fsmonitor 或写回统计缓存。
    // EN: Reject index flags that skip worktree checks; status must neither run fsmonitor nor persist stat refreshes.
    const tracked = await git(directory, ['ls-files', '-v', '-z'], 2 * 1024 * 1024);
    if (tracked.split('\0').some((entry) => entry && !entry.startsWith('H ')))
      incomplete('索引包含跳过工作区检查的标志或未合并记录');
    const protection = await protectInternalGit(processes, taskId, directory, { kind: 'clean', signal });
    if (
      await git(directory, [
        ...protection,
        'status',
        '--porcelain=v1',
        '--untracked-files=all',
        '--ignore-submodules=none',
      ])
    )
      incomplete('检出不完整，或目录包含尚未确认的修改与文件');
    signal?.throwIfAborted();
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof AppError) throw error;
    incomplete('无法读取完整的工作区身份或索引');
  }
}
