/** 旧文件引用按当前数据目录解析；删除对话的日志只在数据库提交后回收。
 * EN: Resolve legacy files within the store and reclaim deleted runs' logs only after commit. */
import { lstatSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { AppError } from '../../contracts/src/index.js';
import { plainStoragePath } from './file-objects.js';

export const legacyStreamPattern = /^logs[\\/][a-f0-9-]+\.stream\.jsonl$/;
const cleanupPrefix = 'legacy-stream-cleanup:v1:';

export function existingLegacyFile(directory: string, ref: string, pattern: RegExp) {
  if (typeof ref !== 'string' || !pattern.test(ref)) throw new AppError('INVALID_OBJECT', '旧文件引用无效');
  const filename = path.join(directory, ...ref.split(/[\\/]/));
  if (!lstatSync(filename, { throwIfNoEntry: false })) return;
  const stat = plainStoragePath(filename);
  return { filename, identity: [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':') };
}

export function queueStreamCleanup(db: DatabaseSync, directory: string, refs: Set<string>) {
  if (!refs.size) return false;
  const insert = db.prepare('INSERT OR REPLACE INTO storage_meta(key,value) VALUES(?,?)');
  let queued = false;
  for (const ref of refs) {
    // 旧请求也可能带有非日志引用；它们没有文件删除权限。
    // EN: A non-log pointer in an old request grants no file deletion authority.
    if (!legacyStreamPattern.test(ref)) continue;
    const file = existingLegacyFile(directory, ref, legacyStreamPattern);
    if (!file) continue;
    insert.run(cleanupPrefix + ref.replaceAll('\\', '/'), file.identity);
    queued = true;
  }
  return queued;
}

/** 在新的写事务中核对仍存活的请求和文件身份。中断后按同一登记重试。
 * EN: Recheck surviving requests and file identity in a fresh write transaction. Replay after interruption. */
export function cleanCommittedStreams(
  db: DatabaseSync,
  directory: string,
  expand: (body: Uint8Array) => any,
) {
  const pending = db
    .prepare('SELECT key,value FROM storage_meta WHERE key GLOB ?')
    .all(cleanupPrefix + '*') as {
    key: string;
    value: string;
  }[];
  if (!pending.length) return;
  const removable = new Set(pending.map(({ key }) => key.slice(cleanupPrefix.length)));
  // 旧记录缺少投影，直接修订的记录带有失效标记。这两类须读取权威正文。
  // EN: Use authoritative bodies for missing or invalidated projections.
  for (const row of db
    .prepare(
      `SELECT json_extract(r.data,'$.partialStreamRef') ref,
        CASE WHEN json_type(r.data,'$.partialStreamRef') IS NULL OR d.record_id IS NOT NULL THEN r.content END body
        FROM requests r LEFT JOIN request_log_pointer_dirty_v1 d ON d.record_id=r.id
        WHERE json_type(r.data,'$.partialStreamRef') IS NOT 'null' OR d.record_id IS NOT NULL`,
    )
    .iterate() as Iterable<{ ref: unknown; body: Uint8Array | null }>) {
    const ref = row.body ? expand(row.body)?.manifest?.partialStreamRef : row.ref;
    if (typeof ref === 'string') removable.delete(ref.replaceAll('\\', '/'));
    if (!removable.size) break;
  }
  const forget = db.prepare('DELETE FROM storage_meta WHERE key=?');
  for (const { key, value } of pending) {
    const ref = key.slice(cleanupPrefix.length);
    if (removable.has(ref)) {
      const file = existingLegacyFile(directory, ref, legacyStreamPattern);
      if (file?.identity === value) unlinkSync(file.filename);
    }
    forget.run(key);
  }
}
