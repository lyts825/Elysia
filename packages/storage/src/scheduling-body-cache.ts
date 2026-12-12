/**
 * 只复用最近解压的调度正文。每次读取仍查询 SQLite 并比较完整压缩字节。
 * EN: Reuse recently inflated scheduling bodies only after fetching and comparing the full SQLite bytes.
 */
import { gunzipSync } from 'node:zlib';

const MAX_ENTRIES = 512;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_ENTRY_BYTES = 128 * 1024;

type Body = { compressed: Uint8Array; text: string; bytes: number };

export class SchedulingBodyCache {
  private readonly recent = new Map<string, Body>();
  private bytes = 0;
  private readonly previous = new Map<string, ReadonlySet<string>>();

  accepts(table: string) {
    return (
      table === 'runs' ||
      table === 'tasks' ||
      table === 'agents' ||
      table === 'projects' ||
      table === 'attempts'
    );
  }

  // 同一张表连续两个小批次都选中时才缓存正文，单次扫描不挤出热点。
  // EN: Admit only IDs recurring across adjacent small batches of this table. One-off scans skip the body cache.
  beginBatch(table: string, keys: ReadonlySet<string>) {
    if (!this.accepts(table) || keys.size > 128) return;
    const prior = this.previous.get(table);
    for (const key of keys) if (typeof key !== 'string' || key.length > 128) return;
    this.previous.set(table, keys);
    return prior;
  }

  read(key: string, compressed: Uint8Array) {
    const previous = this.recent.get(key);
    if (previous) {
      this.recent.delete(key);
      if (Buffer.compare(previous.compressed, compressed) === 0) {
        this.recent.set(key, previous);
        // 每次返回独立对象，保留当前读取路径的兼容转换和修订覆盖语义。
        // EN: Parse a fresh object so caller mutations, hydration and revision overrides remain isolated.
        return JSON.parse(previous.text);
      }
      this.bytes -= previous.bytes;
    }
    const text = gunzipSync(compressed).toString('utf8');
    const value = JSON.parse(text);
    const bytes = compressed.byteLength + (text.length + key.length) * 2;
    if (bytes <= MAX_ENTRY_BYTES) {
      while (this.recent.size >= MAX_ENTRIES || this.bytes + bytes > MAX_BYTES) {
        const first = this.recent.keys().next().value!;
        this.bytes -= this.recent.get(first)!.bytes;
        this.recent.delete(first);
      }
      // 仅接收 get 和 getMany 独占的 SQLite 返回值，不持有外部传入的可变行。
      // EN: Only private SQLite result buffers owned by get and getMany enter this cache.
      this.recent.set(key, { compressed, text, bytes });
      this.bytes += bytes;
    }
    return value;
  }

  clear() {
    this.recent.clear();
    this.previous.clear();
    this.bytes = 0;
  }
}
