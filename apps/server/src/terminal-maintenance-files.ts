/** 扫描与复核终端备份文件，统一处理文件范围、取消和读写前后的身份核对。 */
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { setImmediate as turn } from 'node:timers/promises';
import path from 'node:path';
import { AppError } from '../../../packages/contracts/src/index.js';
import type { TerminalMaintenanceScan } from '../../../packages/contracts/src/terminal-maintenance.js';
import { hash } from '../../../packages/storage/src/index.js';
import type { TerminalMaintenanceSnapshot } from '../../../packages/runtime/src/terminal-session.js';

export type ScanOptions = {
  /**
   * 正在显示该扫描的任务标识；删除资格检查据此排除扫描对自己的占用。
   * EN: Identifies the job displaying this scan so deletion checks can exclude the scan's own occupancy.
   */
  scanId?: string;
  signal?: AbortSignal;
  progress?: (patch: Partial<TerminalMaintenanceScan>) => void;
};
/**
 * 检查扫描取消并抛维护专用冲突错误，使取消不会降级成可应用的部分预览。
 * EN: Checks scan cancellation and throws a maintenance conflict so cancellation cannot become an applicable partial preview.
 */
export function cancelled(options: ScanOptions) {
  if (options.signal?.aborted)
    throw new AppError('TERMINAL_MAINTENANCE_CANCELLED', '维护扫描已取消', false, null, 409);
}
/**
 * 长目录遍历定期让出事件循环；让出前后都检查取消，避免取消后继续哈希下一批文件。
 * EN: Long traversals yield periodically and check cancellation before/after each yield so cancelled scans do not hash another batch.
 */
export async function pause(options: ScanOptions) {
  cancelled(options);
  await turn();
  cancelled(options);
}
export const secretName =
  /^(?:\.env(?:\..*)?|\.npmrc|\.netrc|\.git-credentials|auth\.json|credentials(?:\.json)?|api-keys\.bin|environment|config\.toml)$/i;
/**
 * 识别认证、环境及内部 CLI/Git 路径段，备份工作区时将这些内容排除。
 * EN: Identifies authentication/environment/internal CLI/Git path segments excluded from workspace backups.
 */
const excludedName = (name: string) =>
  secretName.test(name) || ['.git', '.codex', '.dsh', 'credentials'].includes(name.toLowerCase());
/**
 * 逐段应用敏感路径规则，避免嵌套认证文件绕过快照过滤。
 * EN: Applies sensitive-name rules to every segment so nested credentials cannot bypass snapshot filtering.
 */
export const excludedPath = (value: string) => value.split(/[\\/]/).some(excludedName);
/**
 * 抛出标准维护范围冲突，允许具体核验提供更精确代码。
 * EN: Throws a standard maintenance-scope conflict with optional branch-specific code.
 */
export function fail(message: string, code = 'TERMINAL_MAINTENANCE_SCOPE'): never {
  throw new AppError(code, message, false, null, 409);
}
export type FileEntry = { path: string; bytes: number; hash: string };
/**
 * 只检查规范化后的词法包含关系；文件系统链接检查由 secure/secureAsync 另行完成。
 * EN: Checks normalized lexical containment only; secure/secureAsync separately validate filesystem links.
 */
function within(root: string, candidate: string, allowRoot = false) {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return (
    (allowRoot || !!relative) &&
    relative !== '..' &&
    !relative.startsWith('..' + path.sep) &&
    !path.isAbsolute(relative)
  );
}
/**
 * 逐个解析现有路径段；Windows junction 不能仅靠词法包含关系判断。
 * EN: Resolve each existing component separately: lexical containment alone is insufficient on Windows junctions.
 */
export function secure(root: string, relative: string, allowMissing = false) {
  if (path.isAbsolute(relative) || relative.includes(':') || /[\0\r\n]/.test(relative))
    fail('维护路径必须是数据目录中的相对路径');
  const rootStat = fs.lstatSync(root);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) fail('维护根目录不能是链接或特殊文件');
  const base = fs.realpathSync(root),
    target = path.resolve(base, relative);
  if (!within(base, target)) fail('维护路径越界');
  let current = base;
  for (const part of path.relative(base, target).split(path.sep)) {
    current = path.join(current, part);
    if (!fs.existsSync(current)) {
      if (allowMissing) continue;
      fail('维护文件已变化，请重新生成计划');
    }
    const stat = fs.lstatSync(current);
    if (stat.isSymbolicLink() || (stat.isFile() && stat.nlink > 1) || !within(base, fs.realpathSync(current)))
      fail('维护路径包含链接或重定向，已保留未知文件');
  }
  return target;
}
/**
 * 同步获取目录清单，供最终应用阶段再次核对。限制深度、项目数和总大小，并拒绝链接。 hashes=true 读取真实摘要；否则以时间戳作为低成本变化签名，不能用作内容完整性证据。
 * EN: Synchronously inventories for final apply checks with depth/count/size limits and no links. hashes=true reads actual digests; timestamps are lower-cost change signatures, not content-integrity evidence.
 */
export function tree(root: string, options: { filterSecrets?: boolean; hashes?: boolean } = {}) {
  const files: FileEntry[] = [],
    excluded: string[] = [];
  let count = 0,
    bytes = 0;
  if (!fs.existsSync(root)) return { files, excluded, bytes };
  if (fs.lstatSync(root).isSymbolicLink() || !fs.lstatSync(root).isDirectory())
    fail('维护源目录不能是链接或特殊文件');
  /**
   * 同步递归构造最终文件清单，限制深度、项数及总字节，拒绝链接并可计算真实摘要；摘要读取前后比较时间/大小，变化即拒绝。
   * EN: Synchronously builds final inventories with depth/count/byte caps, link rejection and optional real hashes, rejecting detected before/after time/size changes.
   */
  function visit(directory: string, depth: number) {
    if (depth > 24) fail('维护目录层级过深');
    for (const name of fs.readdirSync(directory).sort()) {
      if (++count > 20000) fail('本次维护文件超过 20000 个，请先缩小工作区');
      const filename = path.join(directory, name),
        relative = path.relative(root, filename).split(path.sep).join('/'),
        stat = fs.lstatSync(filename);
      if (options.filterSecrets && excludedName(name)) {
        excluded.push(relative);
        continue;
      }
      if (
        stat.isSymbolicLink() ||
        (stat.isFile() && stat.nlink > 1) ||
        !within(root, fs.realpathSync(filename))
      )
        fail('维护目录含链接，无法保证一致快照');
      if (stat.isDirectory()) visit(filename, depth + 1);
      else if (stat.isFile()) {
        bytes += stat.size;
        if (bytes > 512 * 1024 * 1024) fail('本次快照超过 512 MiB，请缩小工作区');
        let digest = '';
        if (options.hashes) {
          digest = hash(fs.readFileSync(filename));
          const after = fs.lstatSync(filename);
          if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs)
            fail('文件正在变化，请重新生成计划');
        } else digest = `${stat.mtimeMs}:${stat.ctimeMs}`;
        files.push({ path: relative, bytes: stat.size, hash: digest });
      } else fail('维护目录含特殊文件，已保留');
    }
  }
  visit(root, 0);
  return { files, excluded, bytes };
}
/**
 * 可取消的路径核验；逐级拒绝链接与硬链接，允许缺失仅用于即将创建的目标尾部。
 * EN: Cancellable path validation rejects links/hard links component by component; missing tails are allowed only for targets about to be created.
 */
export async function secureAsync(
  root: string,
  relative: string,
  options: ScanOptions,
  allowMissing = false,
) {
  cancelled(options);
  if (path.isAbsolute(relative) || relative.includes(':') || /[\0\r\n]/.test(relative))
    fail('维护路径必须是数据目录中的相对路径');
  const stat = await fsp.lstat(root);
  if (!stat.isDirectory() || stat.isSymbolicLink()) fail('维护根目录不能是链接或特殊文件');
  const base = await fsp.realpath(root),
    target = path.resolve(base, relative);
  if (!within(base, target)) fail('维护路径越界');
  let current = base;
  for (const part of path.relative(base, target).split(path.sep)) {
    cancelled(options);
    current = path.join(current, part);
    let info: fs.Stats;
    try {
      info = await fsp.lstat(current);
    } catch (error) {
      if (allowMissing && (error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    if (
      info.isSymbolicLink() ||
      (info.isFile() && info.nlink > 1) ||
      !within(base, await fsp.realpath(current))
    )
      fail('维护路径包含链接或重定向，已保留未知文件');
  }
  return target;
}
/**
 * 分块计算普通文件摘要并报告实际处理字节。打开后核对 inode、设备号和硬链接数， 读取结束再比大小、修改时间和状态变化时间；检测到这些变化时拒绝生成本次计划。
 * EN: Hashes regular files in chunks and reports processed bytes. Rechecks inode/device/link count after open and size/mtime/ctime after reading; detected changes reject this plan.
 */
export async function hashFileAsync(filename: string, options: ScanOptions) {
  cancelled(options);
  const before = await fsp.lstat(filename);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink > 1 || before.size > 512 * 1024 * 1024)
    fail('快照文件不是有界普通文件');
  const handle = await fsp.open(filename, 'r');
  try {
    const opened = await handle.stat();
    if (opened.ino !== before.ino || opened.dev !== before.dev || opened.nlink > 1)
      fail('维护文件在打开时变化');
    const digest = createHash('sha256'),
      buffer = Buffer.allocUnsafe(256 * 1024);
    let offset = 0;
    while (offset < before.size) {
      cancelled(options);
      const chunk = await handle.read(buffer, 0, Math.min(buffer.length, before.size - offset), offset);
      if (!chunk.bytesRead) fail('维护文件正在变化');
      digest.update(buffer.subarray(0, chunk.bytesRead));
      offset += chunk.bytesRead;
      options.progress?.({ bytesProcessed: chunk.bytesRead });
      await pause(options);
    }
    const after = await fsp.lstat(filename),
      end = await handle.stat();
    if (
      after.isSymbolicLink() ||
      after.nlink > 1 ||
      after.ino !== before.ino ||
      after.dev !== before.dev ||
      after.size !== before.size ||
      after.mtimeMs !== before.mtimeMs ||
      after.ctimeMs !== before.ctimeMs ||
      end.size !== before.size ||
      end.mtimeMs !== before.mtimeMs ||
      end.ctimeMs !== before.ctimeMs
    )
      fail('文件正在变化，请重新生成计划');
    cancelled(options);
    return digest.digest('hex');
  } finally {
    await handle.close();
  }
}
/**
 * 有界读取并排序目录项；每 32 项让出执行权，防止大型目录使取消请求长时间无响应。
 * EN: Reads/sorts bounded directory entries and yields every 32 entries to keep cancellation responsive.
 */
export async function namesAsync(directory: string, options: ScanOptions) {
  const handle = await fsp.opendir(directory),
    names: string[] = [];
  try {
    while (true) {
      cancelled(options);
      const entry = await handle.read();
      if (!entry) break;
      names.push(entry.name);
      if (names.length > 20000) fail('单目录超过 20000 项，超出占用未计入');
      if (names.length % 32 === 0) await pause(options);
    }
  } finally {
    await handle.close();
  }
  return names.sort();
}
/**
 * 扫描预览使用的异步目录读取。partial=true 时保留已确认部分并标记覆盖率， 只有完整扫描才能被后续操作当成完整清单；取消始终向上传递，不降级为部分成功。
 * EN: Asynchronous preview inventory can retain verified partial coverage only when requested; only complete scans are full inventories. Cancellation always propagates instead of becoming partial success.
 */
export async function treeAsync(
  root: string,
  options: ScanOptions & { filterSecrets?: boolean; hashes?: boolean; partial?: boolean } = {},
) {
  const files: FileEntry[] = [],
    excluded: string[] = [];
  let count = 0,
    bytes = 0,
    coverage: 'complete' | 'partial' | 'unknown' = 'complete';
  /**
   * 在允许部分扫描时把覆盖率降为 partial 或 unknown，保留已核验内容但不授予完整删除依据。
   * EN: Degrades permitted partial scans to partial/unknown coverage, retaining verified content without granting complete deletion evidence.
   */
  function preserve() {
    coverage = files.length ? 'partial' : 'unknown';
  }
  /**
   * 可取消地递归构造预览清单并上报处理量；敏感路径排除，遇到未知内容按 partial 选项保留缺口或失败，取消始终继续上抛。
   * EN: Builds preview inventories recursively with cancellation/progress, excluding sensitive paths and retaining gaps or failing per partial policy; cancellation always propagates.
   */
  async function visit(directory: string, depth: number): Promise<void> {
    if (depth > 24) fail('维护目录层级过深');
    for (const name of await namesAsync(directory, options)) {
      await pause(options);
      if (++count > 20000) fail('本次维护文件超过 20000 个，请先缩小工作区');
      const filename = path.join(directory, name),
        relative = path.relative(root, filename).split(path.sep).join('/');
      if (options.filterSecrets && excludedName(name)) {
        excluded.push(relative);
        continue;
      }
      try {
        const stat = await fsp.lstat(filename);
        if (
          stat.isSymbolicLink() ||
          (stat.isFile() && stat.nlink > 1) ||
          !within(root, await fsp.realpath(filename))
        )
          fail('维护目录含链接，保留未知内容');
        if (stat.isDirectory()) await visit(filename, depth + 1);
        else if (stat.isFile()) {
          if (bytes + stat.size > 512 * 1024 * 1024) fail('本次维护超过 512 MiB，超出部分未计入');
          const digest = options.hashes
            ? await hashFileAsync(filename, options)
            : `${stat.mtimeMs}:${stat.ctimeMs}`;
          bytes += stat.size;
          files.push({ path: relative, bytes: stat.size, hash: digest });
          options.progress?.({ filesVisited: 1 });
        } else fail('维护目录含特殊文件，保留');
      } catch (error) {
        cancelled(options);
        if (!options.partial) throw error;
        preserve();
      }
    }
  }
  try {
    const stat = await fsp.lstat(root);
    if (!stat.isDirectory() || stat.isSymbolicLink()) fail('维护源目录不能是链接或特殊文件');
    await visit(root, 0);
  } catch (error) {
    cancelled(options);
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      if (!options.partial) throw error;
      preserve();
    }
  }
  if (coverage !== 'complete' && files.length) coverage = 'partial';
  return {
    files,
    excluded,
    bytes,
    coverage,
    reason: coverage === 'complete' ? undefined : '链接、权限、变化或扫描上限导致部分占用未计入',
  };
}
/**
 * 安全定位并异步哈希当前 rollout，返回路径/大小/摘要；确实不存在返回 null，其他读取错误不能当缺失。
 * EN: Safely locates and asynchronously hashes current rollout into path/size/digest; ENOENT returns null while other errors remain failures.
 */
export async function currentRolloutAsync(
  snapshot: TerminalMaintenanceSnapshot,
  options: ScanOptions,
): Promise<FileEntry | null> {
  const filename = await secureAsync(snapshot.home, snapshot.rollout.relativePath, options, true);
  try {
    const stat = await fsp.lstat(filename);
    return {
      path: snapshot.rollout.relativePath,
      bytes: stat.size,
      hash: await hashFileAsync(filename, options),
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}
/**
 * 提取可续接身份：绑定同任务、最新操作、冻结镜像、权限与 CLI 会话状态，而非只绑定文件名。
 * EN: Extracts continuation identity bound to task, latest operation, frozen image, permissions and CLI session state rather than filename alone.
 */
export function checkpoint(snapshot: TerminalMaintenanceSnapshot) {
  return {
    runId: snapshot.run.id,
    taskId: snapshot.task.id,
    operationId: snapshot.operation.id,
    imageId: snapshot.imageId,
    profileHash: snapshot.record.profileHash,
    authorityHash: snapshot.record.authorityHash,
    homeOperationId: snapshot.record.homeOperationId,
    lastOperationId: snapshot.record.lastOperationId,
    sessionId: snapshot.record.sessionId,
    state: snapshot.record.state,
  };
}
/**
 * 同步核对当前 rollout 为有界普通文件并比较摘要读取前后版本；缺失返回 null，变化拒绝维护。
 * EN: Synchronously validates bounded regular rollout and before/after hash-read version; absent returns null and detected change blocks maintenance.
 */
export function currentRollout(snapshot: TerminalMaintenanceSnapshot): FileEntry | null {
  const filename = secure(snapshot.home, snapshot.rollout.relativePath, true);
  if (!fs.existsSync(filename)) return null;
  const before = fs.lstatSync(filename);
  if (!before.isFile() || before.size > 512 * 1024 * 1024) fail('会话文件不是可维护的普通文件');
  const digest = hash(fs.readFileSync(filename)),
    after = fs.lstatSync(filename);
  if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs)
    fail('会话文件正在变化');
  return { path: snapshot.rollout.relativePath, bytes: before.size, hash: digest };
}
/**
 * 复制前核对源摘要，复制后同时复核目标和源；不能静默接受复制期间变化的业务文件。
 * EN: Checks source digest before copy and both destination/source afterward so changing business files are not silently accepted.
 */
export function copyFileChecked(sourceRoot: string, destinationRoot: string, entry: FileEntry) {
  const source = secure(sourceRoot, entry.path),
    destination = secure(destinationRoot, entry.path, true);
  if (!fs.lstatSync(source).isFile() || hash(fs.readFileSync(source)) !== entry.hash)
    fail('快照源文件已变化，请重新生成计划');
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(source, destination);
  if (hash(fs.readFileSync(destination)) !== entry.hash || hash(fs.readFileSync(source)) !== entry.hash)
    fail('快照复制时源文件变化');
}
