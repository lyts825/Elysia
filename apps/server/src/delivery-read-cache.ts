/**
 * 缓存单个运行的交付只读快照；同一 Store 内所有运行共享容量。
 * EN: Caches per-run delivery snapshots within a shared per-Store capacity.
 */
import type { Store } from '../../../packages/storage/src/index.js';

type Entry = { epoch: string; value: unknown; bytes: number };
type Cache = { epoch: (runId: string) => string | undefined; entries: Map<string, Entry>; bytes: number };
const caches = new WeakMap<Store, Cache>();
const maximumBytes = 16 * 1024 * 1024;

export function initializeDeliveryReadCache(store: Store) {
  store.tx(() => {
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS delivery_read_epochs_v2(
        run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE ON UPDATE CASCADE,
        token TEXT NOT NULL
      );
    `);
    for (const table of [
      'runs',
      'tasks',
      'artifacts',
      'artifact_delivery_metadata_v1',
      'delivery_review_history_v1',
    ]) {
      const owner = (row: 'OLD' | 'NEW') => {
        if (table === 'runs') return `${row}.id`;
        if (table === 'artifact_delivery_metadata_v1')
          return `(SELECT run_id FROM artifacts WHERE id=${row}.id)`;
        return `${row}.run_id`;
      };
      for (const operation of ['INSERT', 'UPDATE', 'DELETE']) {
        const name = `delivery_read_cache_${table}_${operation.toLowerCase()}`;
        store.db.exec(`DROP TRIGGER IF EXISTS ${name}`);
        // 删除运行时外键级联清理令牌；产物删除或迁移由权威行自身的触发器覆盖。
        // EN: Run deletion cascades the token. Artifact row triggers cover deleted or moved metadata owners.
        if (table === 'runs' && operation === 'DELETE') continue;
        const owners =
          operation === 'UPDATE'
            ? [owner('OLD'), owner('NEW')]
            : [owner(operation === 'INSERT' ? 'NEW' : 'OLD')];
        store.db.exec(`
          CREATE TRIGGER IF NOT EXISTS ${name}_v2 AFTER ${operation} ON ${table} BEGIN
            INSERT INTO delivery_read_epochs_v2(run_id,token)
            SELECT id,lower(hex(randomblob(16))) FROM runs WHERE id IN (${owners.join(',')})
            ON CONFLICT(run_id) DO UPDATE SET token=excluded.token;
          END;
        `);
      }
    }
    store.db.exec("DELETE FROM storage_meta WHERE key='delivery-read-cache:epoch:v1'");
  });
  // 旧库中尚未写过的运行共享初始值；不存在的运行没有可缓存的快照。
  // EN: Existing runs begin at an implicit generation until their first write, missing runs have no snapshot.
  const query = store.db.prepare(`SELECT COALESCE(e.token,'initial') token FROM runs r
    LEFT JOIN delivery_read_epochs_v2 e ON e.run_id=r.id WHERE r.id=?`);
  caches.set(store, {
    epoch: (runId) => query.get(runId)?.token as string | undefined,
    entries: new Map(),
    bytes: 0,
  });
}

export function cachedDeliveryRead<T>(store: Store, runId: string, key: string, read: () => T): T {
  const cache = caches.get(store);
  if (!cache) return read();
  const before = cache.epoch(runId);
  if (!before) return read();
  const cacheKey = runId + ':' + key;
  const found = cache.entries.get(cacheKey);
  if (found) {
    cache.entries.delete(cacheKey);
    if (found.epoch === before) {
      cache.entries.set(cacheKey, found);
      return found.value as T;
    }
    cache.bytes -= found.bytes;
  }
  const value = read();
  // 回填可能写入当前运行；只缓存读前、读后令牌一致的结果。
  // EN: Backfill can write this run. Cache only if the token stayed stable through the read.
  if (cache.epoch(runId) !== before) return value;
  const bytes = Buffer.byteLength(JSON.stringify(value));
  if (bytes > maximumBytes) return value;
  while (cache.entries.size >= 4 || cache.bytes + bytes > maximumBytes) {
    const oldest = cache.entries.keys().next().value!;
    cache.bytes -= cache.entries.get(oldest)!.bytes;
    cache.entries.delete(oldest);
  }
  cache.entries.set(cacheKey, { epoch: before, value, bytes });
  cache.bytes += bytes;
  return value;
}
