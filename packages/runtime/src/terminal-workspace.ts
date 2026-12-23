import { execFileSync } from 'node:child_process';
import { internalGitArgs } from '../../tools/src/internal-git.js';
import { internalGitProtection } from '../../tools/src/git-policy.js';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  AppError,
  invariant,
  type Operation,
  type Project,
  type Run,
  type Task,
} from '../../contracts/src/index.js';
import { hash, id, stable } from '../../storage/src/index.js';
import { cleanEnv } from '../../tools/src/index.js';
import { contained, workspaceManifest, workspaceManifestSync } from './terminal-workspace-manifest.js';
import type { Store } from '../../storage/src/index.js';

/**
 * 无 Git 基线任务首次执行前复制项目资料到独占 staging，核对源/副本清单后才替换空工作区。 building/ready 标记区分中断与完成；已有内容或未知中断标记必须人工处理，不能覆盖成半份快照。
 * EN: Before the first run without a Git baseline, copies project inputs into exclusive staging and compares source and copy manifests before replacing the empty workspace. Building and ready markers distinguish interruption from completion; existing content or unknown crash markers require manual handling rather than accepting a partial snapshot.
 */
export async function prepareInitialSnapshot(store: Store, task: Task, signal: AbortSignal) {
  if (
    task.baseline ||
    store
      .all<Operation>('tool_operations', task.runId)
      .some((operation) => operation.taskId === task.id && operation.name === 'terminal_agent')
  )
    return;
  invariant(task.workspace, 'WORKSPACE_MISSING', '任务工作区不存在');
  const state = path.join(store.directory, 'terminal-preparation');
  await fs.mkdir(state, { recursive: true, mode: 0o700 });
  invariant(
    !(await fs.lstat(state)).isSymbolicLink() &&
      contained(await fs.realpath(store.directory), await fs.realpath(state)),
    'TERMINAL_STATE_SCOPE',
    '终端准备目录超出应用数据范围',
  );
  const marker = path.join(state, task.id + '.json');
  let prepared: { status: string } | undefined;
  try {
    prepared = JSON.parse(await fs.readFile(marker, 'utf8'));
  } catch (error: any) {
    if (error.code !== 'ENOENT')
      throw new AppError('TERMINAL_SNAPSHOT_INCOMPLETE', '上次初始资料快照未完成，请重新创建任务');
  }
  if (prepared) {
    invariant(
      prepared.status === 'ready',
      'TERMINAL_SNAPSHOT_INCOMPLETE',
      '上次初始资料快照未完成，请重新创建任务；不会使用部分资料',
    );
    return;
  }
  invariant(
    (await fs.readdir(task.workspace)).length === 0,
    'TERMINAL_SNAPSHOT_INCOMPLETE',
    '任务目录已有内容，无法覆盖初始快照；请保留文件并重新创建任务',
  );
  const run = store.require<Run>('runs', task.runId),
    project = store.require<Project>('projects', run.projectId!);
  const source = await fs.realpath(project.workspaceRoot),
    workspace = await fs.realpath(task.workspace),
    storage = await fs.realpath(store.directory);
  invariant(
    contained(storage, workspace) && !contained(source, workspace),
    'TERMINAL_SNAPSHOT_SCOPE',
    '任务目录与项目来源重叠，无法创建安全快照',
  );
  const staging = path.join(path.dirname(workspace), `.terminal-initial-${task.id}-${id()}`);
  invariant(contained(storage, staging), 'TERMINAL_SNAPSHOT_SCOPE', '快照准备目录超出本应用数据范围');
  await fs.writeFile(marker, stable({ status: 'building', staging }), { mode: 0o600 });
  await fs.mkdir(staging, { mode: 0o700 });
  let published = false;
  try {
    const initial = await workspaceManifest(source, signal);
    for (const file of initial.files) {
      signal.throwIfAborted();
      const sourceFile = path.join(source, file.path),
        target = path.join(staging, file.path);
      invariant(
        contained(source, await fs.realpath(sourceFile)) && contained(staging, target),
        'TERMINAL_SNAPSHOT_SCOPE',
        '快照文件超出项目目录',
      );
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.copyFile(sourceFile, target);
    }
    const copied = await workspaceManifest(staging, signal),
      currentSource = await workspaceManifest(source, signal);
    invariant(
      stable(initial) === stable(copied) && stable(initial) === stable(currentSource),
      'TERMINAL_SNAPSHOT_CHANGED',
      '复制期间项目资料发生变化，请等待保存完成后重试',
    );
    signal.throwIfAborted();
    invariant(
      (await fs.readdir(workspace)).length === 0,
      'TERMINAL_SNAPSHOT_CHANGED',
      '准备期间任务目录已变化，请保留文件并重新创建任务',
    );
    await fs.rmdir(workspace);
    await fs.rename(staging, workspace);
    published = true;
    await fs.writeFile(marker, stable({ status: 'ready', manifest: initial }), { mode: 0o600 });
  } finally {
    if (!published) {
      await fs.rm(staging, { recursive: true, force: true });
      /**
       * 正常取消或复制失败会保留未修改的空工作区。 崩溃标记继续可见，不能把部分副本当成完整快照接受。
       * EN: A normal cancelled/failed copy leaves the untouched empty workspace. Crash markers remain visible instead of accepting a partial snapshot.
       */
      try {
        if ((await fs.readdir(workspace)).length === 0) await fs.rm(marker, { force: true });
      } catch {}
    }
  }
}

/**
 * 验收准备/提交之间的同步变化签名；Git 同时覆盖暂存、未暂存及未跟踪文件，非 Git 使用完整清单。
 * EN: Computes a synchronous change signature between acceptance preparation and commit. Git covers staged, unstaged, and untracked files; non-Git workspaces use the complete manifest.
 */
export function computeWorkspaceSignature(task: Task, evidenceHash?: string) {
  invariant(task.workspace, 'WORKSPACE_MISSING', '任务工作区不存在');
  if (task.baseline) {
    // Keep the driver checks synchronous with the acceptance transaction.
    const queries = internalGitProtection(task.workspace, { kind: 'clean' });
    let next = queries.next();
    while (!next.done) {
      const query = next.value;
      let bytes: Buffer;
      try {
        bytes = execFileSync(
          'git',
          internalGitArgs(['--no-optional-locks', '-C', task.workspace, ...query.args]),
          { env: cleanEnv(), windowsHide: true, timeout: 10000, maxBuffer: query.limit },
        );
      } catch (error) {
        const failed = error as { status?: number; signal?: string; code?: string; stdout?: Buffer };
        if (
          query.allowNoMatch &&
          failed.status === 1 &&
          !failed.signal &&
          !failed.code &&
          Buffer.isBuffer(failed.stdout) &&
          failed.stdout.length === 0
        ) {
          bytes = failed.stdout;
        } else {
          throw new AppError('GIT_DRIVER_POLICY', '无法安全核对工作区的 Git 外部驱动，请检查 Git 后重试');
        }
      }
      next = queries.next(bytes);
    }
    const protection = next.value;
    /**
     * 同步运行有界Git状态读取，拒绝非零退出或截断结果，避免生成缺少文件变化的工作区签名。
     * EN: Runs bounded synchronous Git reads, rejecting nonzero exits or truncation so workspace signatures cannot omit changes.
     */
    const readGit = (args: string[]) => {
      try {
        return execFileSync(
          'git',
          internalGitArgs([...protection, '--no-optional-locks', '-C', task.workspace!, ...args]),
          {
            env: cleanEnv(),
            windowsHide: true,
            timeout: 10000,
            maxBuffer: 300000,
          },
        ).toString('utf8');
      } catch {
        throw new AppError('TERMINAL_WORKSPACE_CHECK', '无法读取工作区差异，请检查 Git 后重试');
      }
    };
    const staged = readGit(['diff', '--no-ext-diff', '--no-textconv', '--cached', task.baseline, '--binary']);
    const unstaged = readGit(['diff', '--no-ext-diff', '--no-textconv', '--binary']);
    const untracked = readGit(['ls-files', '--others', '--exclude-standard', '-z']);
    invariant(
      !evidenceHash || (hash(staged) === evidenceHash && !unstaged && !untracked),
      'TERMINAL_WORKSPACE_CHANGED',
      '工作区已变化，当前文件与验收差异不一致，请重新核验',
    );
    return hash(stable([staged, unstaged, untracked]));
  }
  try {
    const actual = hash(stable(workspaceManifestSync(task.workspace)));
    invariant(
      !evidenceHash || actual === evidenceHash,
      'TERMINAL_WORKSPACE_CHANGED',
      '工作区文件已变化，当前内容与验收清单不一致，请重新核验',
    );
    return actual;
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError('TERMINAL_WORKSPACE_CHECK', '工作区正在变化，请等待文件写入完成后重试');
  }
}
