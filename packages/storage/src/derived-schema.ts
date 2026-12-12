/**
 * 仅在定义变化时原子替换内部触发器或视图。重复启动不会使其他连接的预编译语句失效。
 * EN: Replace changed internal triggers and views atomically. Reopening the same schema leaves prepared statements valid.
 */
import type { DatabaseSync } from 'node:sqlite';

export function schemaInstaller(db: DatabaseSync, type: 'trigger' | 'view') {
  const kind = type === 'trigger' ? 'TRIGGER' : 'VIEW';
  const lookup = db.prepare('SELECT sql FROM sqlite_schema WHERE type=? AND name=?');
  return (name: string, body: string) => {
    // 名称和 SQL 只能来自固定的内部定义。持有写事务时再核对，避免并发启动之间留下空窗。
    // EN: Use internal literals only. Compare under the write transaction so concurrent starts leave no gap.
    if (!db.isTransaction || !/^[a-z][a-z0-9_]*$/.test(name))
      throw new Error('更新内部触发器或视图需要有效名称和事务');
    const sql = `CREATE ${kind} ${name} ${body.trim()}`;
    const previous = lookup.get(type, name);
    if (previous?.sql === sql) return false;
    if (previous) db.exec(`DROP ${kind} ${name}`);
    db.exec(sql);
    return true;
  };
}
