import { createHash } from 'node:crypto';
import { closeSync, lstatSync, openSync, readSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { invariant, type Operation } from '../../contracts/src/index.js';
import { stable } from '../../storage/src/index.js';
import { type TerminalSessionRecord } from './terminal-session.js';
import { contained } from './terminal-workspace-manifest.js';
import type { Store } from '../../storage/src/index.js';

/**
 * 核对 HOME 所属操作及实际目录链；需要续接时还必须通过 sessionSeal 与已保存私有状态匹配。
 * EN: Checks private HOME ownership and its real directory chain; continuation additionally requires the session seal to match persisted private state.
 */
export function sessionHome(store: Store, record: TerminalSessionRecord, requireSession = false) {
  const source = store.require<Operation>('tool_operations', record.homeOperationId);
  invariant(
    source.runId === record.runId && source.taskId === record.taskId && source.name === 'terminal_agent',
    'TERMINAL_SESSION_SCOPE',
    '会话目录不属于当前任务',
  );
  const root = path.resolve(store.directory, 'terminal-state'),
    folder = path.join(root, record.homeOperationId),
    home = path.join(folder, 'home');
  for (const item of [root, folder, home])
    invariant(
      !lstatSync(item).isSymbolicLink() && contained(realpathSync(store.directory), realpathSync(item)),
      'TERMINAL_SESSION_SCOPE',
      '会话目录出现链接或超出应用数据范围',
    );
  if (requireSession) {
    invariant(
      record.ready && record.state,
      'TERMINAL_SESSION_MISSING',
      '当前任务没有可靠的会话一致性记录；可开启新会话',
    );
    invariant(
      stable(sessionSeal(store, record)) === stable(record.state),
      'TERMINAL_SESSION_CHANGED',
      '会话文件与任务记录不一致，可能曾恢复备份或被修改；请开启新会话',
    );
  }
  return home;
}

/**
 * 有界扫描 HOME/.codex/sessions，要求 sessionId 唯一命中一个普通 JSONL 后仅保存路径和摘要。 私有 CLI 正文不进入业务数据库或公开日志；多命中、链接和异常层级均拒绝续接。
 * EN: Scans HOME/.codex/sessions within bounds and requires exactly one regular JSONL match for sessionId, saving only path and digest. Private CLI text never enters the business database or public log; duplicate matches, symlinks, and unexpected depth reject continuation.
 */
export function sessionSeal(store: Store, record: TerminalSessionRecord) {
  invariant(
    typeof record.sessionId === 'string' &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(record.sessionId),
    'TERMINAL_SESSION_MISSING',
    '当前任务没有可靠的 Codex 会话标识',
  );
  const home = sessionHome(store, record),
    codex = path.join(home, '.codex'),
    sessions = path.join(codex, 'sessions');
  for (const item of [codex, sessions])
    invariant(
      !lstatSync(item).isSymbolicLink() && contained(realpathSync(home), realpathSync(item)),
      'TERMINAL_SESSION_SCOPE',
      'Codex 会话目录无效',
    );
  let count = 0;
  const matches: string[] = [];
  /**
   * 在私有会话目录限定深度内查找普通JSONL，拒绝链接及不合规目录链，并收集唯一sessionId候选。
   * EN: Searches regular JSONL files within the private-session depth limit, rejecting links and invalid directory chains while collecting a unique sessionId candidate.
   */
  const visit = (directory: string, depth: number) => {
    invariant(depth <= 5, 'TERMINAL_SESSION_SCOPE', 'Codex 会话目录层级异常');
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      invariant(++count <= 4000, 'TERMINAL_SESSION_SCOPE', 'Codex 会话文件过多，请创建新会话');
      const filename = path.join(directory, entry.name),
        stat = lstatSync(filename);
      invariant(
        !stat.isSymbolicLink() && contained(realpathSync(home), realpathSync(filename)),
        'TERMINAL_SESSION_SCOPE',
        'Codex 会话文件包含链接',
      );
      if (stat.isDirectory()) visit(filename, depth + 1);
      else if (
        stat.isFile() &&
        stat.size > 0 &&
        entry.name.endsWith('.jsonl') &&
        entry.name.includes(record.sessionId!)
      )
        matches.push(filename);
    }
  };
  visit(sessions, 0);
  invariant(matches.length === 1, 'TERMINAL_SESSION_MISSING', '未找到唯一的 Codex 会话文件；请开启新会话');
  const filename = matches[0];
  return {
    path: path.relative(home, filename).split(path.sep).join('/'),
    hash: rolloutHash(filename),
  };
}

/**
 * 分块计算最多 64 MiB 的私有会话摘要，并核对读取前后大小、时间和文件身份。
 * EN: Hashes a private session in chunks up to 64 MiB and checks size, timestamps, and file identity before and after reading.
 */
export function rolloutHash(filename: string) {
  const before = lstatSync(filename),
    descriptor = openSync(filename, 'r'),
    digest = createHash('sha256'),
    buffer = Buffer.allocUnsafe(65536);
  try {
    invariant(
      before.isFile() && !before.isSymbolicLink() && before.size <= 64 * 1024 * 1024,
      'TERMINAL_SESSION_LIMIT',
      '会话文件超出续接上限；请开启新会话',
    );
    let length: number,
      bytes = 0;
    while ((length = readSync(descriptor, buffer, 0, buffer.length, null)) > 0) {
      bytes += length;
      invariant(bytes <= 64 * 1024 * 1024, 'TERMINAL_SESSION_LIMIT', '会话文件超出续接上限；请开启新会话');
      digest.update(buffer.subarray(0, length));
    }
  } finally {
    closeSync(descriptor);
  }
  const after = lstatSync(filename);
  invariant(
    before.size === after.size &&
      before.mtimeMs === after.mtimeMs &&
      before.ctimeMs === after.ctimeMs &&
      before.ino === after.ino,
    'TERMINAL_SESSION_CHANGED',
    '会话文件正在变化，请稍后重试',
  );
  return digest.digest('hex');
}
