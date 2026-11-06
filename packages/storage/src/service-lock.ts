/** 服务和维护命令共用同一目录锁。SQLite 管理进程生存期，兼容的 JSON 文件供停止命令定位实例。
 * EN: SQLite owns the lifetime lock; the compatible JSON marker identifies the instance for stop requests. */
import { DatabaseSync } from 'node:sqlite';
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { AppError } from '../../contracts/src/index.js';
import { id, now, stable } from '../../contracts/src/identity.js';
import { publishExclusive } from './file-objects.js';

export const SERVICE_GUARD_FILE = '.service-guard.sqlite';
// 调用方丢弃释放函数也不能让 GC 提前释放进程锁。
// EN: Dropping the release callback must not let garbage collection unlock a live owner.
const heldGuards = new Set<DatabaseSync>();
const uncertain = (file: string) =>
  new AppError('LOCK_UNCERTAIN', '服务控制文件无法核验，请保留并检查：' + file);
const busy = () => new AppError('SERVICE_RUNNING', '数据目录已被其他服务或维护命令锁定');

function controlRoot(directory: string) {
  if (!lstatSync(directory).isDirectory()) throw uncertain(directory);
  return realpathSync(directory);
}

function acquireGuard(root: string) {
  const file = path.join(root, SERVICE_GUARD_FILE);
  try {
    closeSync(openSync(file, 'wx', 0o600));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  const stat = lstatSync(file, { bigint: true });
  if (
    !stat.isFile() ||
    stat.size !== 0n ||
    stat.nlink !== 1n ||
    ['-journal', '-wal', '-shm'].some((suffix) => lstatSync(file + suffix, { throwIfNoEntry: false }))
  )
    throw uncertain(file);
  const guard = new DatabaseSync(file);
  try {
    // 永不写表或删除此文件。所有实例在同一文件上争用操作系统锁，崩溃后由操作系统释放。
    // EN: Never write tables or unlink this inode. All contenders lock the same file until close or process death.
    guard.exec('PRAGMA journal_mode=MEMORY; BEGIN EXCLUSIVE');
    const held = lstatSync(file, { bigint: true });
    if (
      !held.isFile() ||
      held.dev !== stat.dev ||
      held.ino !== stat.ino ||
      held.size !== 0n ||
      held.nlink !== 1n
    )
      throw uncertain(file);
    return { guard, identity: held.ino === 0n ? undefined : `${held.dev}:${held.ino}` };
  } catch (error) {
    guard.close();
    const code = (error as { errcode?: number }).errcode;
    if (code !== undefined && [5, 6].includes(code & 0xff)) throw busy(); // SQLITE_BUSY / SQLITE_LOCKED
    throw error;
  }
}

function controlRecord(
  file: string,
  singleLink = false,
): { token: string; pid?: unknown; guardIdentity?: unknown } | undefined {
  const before = lstatSync(file, { throwIfNoEntry: false });
  if (!before) return;
  if (!before.isFile() || before.size > 16384 || (singleLink && before.nlink !== 1)) throw uncertain(file);
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  try {
    const opened = fstatSync(fd);
    if (
      !opened.isFile() ||
      opened.dev !== before.dev ||
      opened.ino !== before.ino ||
      opened.size !== before.size ||
      (singleLink && opened.nlink !== 1)
    )
      throw uncertain(file);
    const bytes = Buffer.allocUnsafe(opened.size);
    for (let offset = 0; offset < bytes.length; ) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!count) throw uncertain(file);
      offset += count;
    }
    const finished = fstatSync(fd);
    if (finished.size !== opened.size || finished.mtimeMs !== opened.mtimeMs) throw uncertain(file);
    let record;
    try {
      record = JSON.parse(bytes.toString('utf8'));
    } catch {
      throw uncertain(file);
    }
    if (typeof record?.token !== 'string' || !record.token) throw uncertain(file);
    return record;
  } finally {
    closeSync(fd);
  }
}

function owner(file: string) {
  const record = controlRecord(file);
  if (!record) return;
  if (
    typeof record.pid !== 'number' ||
    !Number.isSafeInteger(record.pid) ||
    record.pid <= 0 ||
    record.pid > 0x7fffffff
  )
    throw uncertain(file);
  return { pid: record.pid, token: record.token, guardIdentity: record.guardIdentity };
}

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw new AppError('LOCK_UNCERTAIN', '无法核验服务进程：' + pid);
  }
}

function publishRecord(file: string, record: object, replace: boolean) {
  const temporary = file + '.' + id() + '.tmp';
  const fd = openSync(temporary, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, stable(record));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (replace) renameSync(temporary, file);
    else publishExclusive(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export function acquireLock(directory: string) {
  mkdirSync(directory, { recursive: true });
  const root = controlRoot(directory),
    file = path.join(root, 'service.lock'),
    token = id();
  const { guard, identity } = acquireGuard(root);
  try {
    const previous = owner(file);
    if (previous) {
      // 持有同一文件的排他锁足以确认新版旧记录已失效。历史 PID 锁仍按原进程存活性核验。
      // EN: Ownership of this same guard proves a bound marker is stale, even if its PID was reused.
      if ((!identity || previous.guardIdentity !== identity) && alive(previous.pid))
        throw new AppError('SERVICE_RUNNING', `数据目录已被进程 ${previous.pid} 锁定`);
      rmSync(file, { force: true });
    }
    publishRecord(
      file,
      { pid: process.pid, token, startedAt: now(), ...(identity && { guardIdentity: identity }) },
      false,
    );
  } catch (error) {
    guard.close();
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw busy();
    throw error;
  }
  let released = false;
  heldGuards.add(guard);
  return Object.assign(
    () => {
      if (released) return;
      try {
        if (owner(file)?.token === token) rmSync(file, { force: true });
      } finally {
        guard.close();
        heldGuards.delete(guard);
        released = true;
      }
    },
    { token },
  );
}

export function requestServiceStop(directory: string) {
  if (!lstatSync(directory, { throwIfNoEntry: false })) throw new Error('未找到正在运行的 Elysia 服务');
  const root = controlRoot(directory),
    record = owner(path.join(root, 'service.lock'));
  if (!record) throw new Error('未找到正在运行的 Elysia 服务');
  if (!alive(record.pid)) throw new Error('服务锁已过期，请先核验进程');
  const file = path.join(root, 'stop.request');
  if (controlRecord(file, true)?.token !== record.token)
    publishRecord(file, { requestedAt: now(), token: record.token }, true);
}

/** 领取一个已识别的请求后再核对实际内容。并发发布的新请求保留在原路径。
 * EN: Claim a recognized request before consuming it. A concurrent publication remains at the original path. */
export function consumeStopRequest(directory: string, token: string) {
  const file = path.join(directory, 'stop.request');
  if (!controlRecord(file, true)) return false;
  const claimed = file + '.' + id() + '.claimed';
  try {
    renameSync(file, claimed);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
  const record = controlRecord(claimed, true);
  rmSync(claimed, { force: true });
  return record?.token === token;
}
