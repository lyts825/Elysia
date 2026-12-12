/**
 * 提供工作台列表的轻量版本探测。SQLite 触发器与源写入一起提交，覆盖其他连接和维护工具的修改。
 * EN: Provides lightweight workbench list version checks. SQLite triggers commit with source writes,
 * covering changes from other connections and maintenance tools.
 */
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { AppError } from '../../../packages/contracts/src/index.js';
import type { Store } from '../../../packages/storage/src/index.js';

const versionsTable = 'workbench_list_versions_v1';
const listTables = [
  ['projects', 'projects'],
  ['runs', 'runs'],
  ['spaces', 'project_spaces'],
] as const;
type Versions = Record<(typeof listTables)[number][0], string>;
type Trigger = {
  table: string;
  resource: keyof Versions;
  insert?: string;
  update: string;
  delete?: string;
};

/**
 * 在一个事务中安装可重建的版本表及固定触发器，保持现有数据库格式版本。
 * EN: Installs the rebuildable version table and fixed triggers in one transaction without changing
 * the existing database format version.
 */
function openVersions(store: Store) {
  const db = store.db;
  const triggers: Trigger[] = listTables.map(([resource, table]) => ({
    table,
    resource,
    update: `NEW.revision IS NOT OLD.revision OR NEW.rowid IS NOT OLD.rowid OR
      NEW.id IS NOT OLD.id OR NEW.run_id IS NOT OLD.run_id OR NEW.data IS NOT OLD.data OR
      NEW.content IS NOT OLD.content`,
  }));
  triggers.push(
    {
      table: 'projection_read_issues_v1',
      resource: 'runs',
      insert: "NEW.table_name='runs'",
      update: `(NEW.table_name='runs' OR OLD.table_name='runs') AND
        (NEW.table_name IS NOT OLD.table_name OR NEW.record_id IS NOT OLD.record_id)`,
      delete: "OLD.table_name='runs'",
    },
    {
      table: 'history_search_v1',
      resource: 'runs',
      insert: "NEW.kind='run'",
      update: `(NEW.kind='run' OR OLD.kind='run') AND
        (NEW.kind IS NOT OLD.kind OR NEW.record_id IS NOT OLD.record_id OR
         NEW.revision IS NOT OLD.revision OR NEW.normalized IS NOT OLD.normalized)`,
      delete: "OLD.kind='run'",
    },
  );
  store.tx(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS ${versionsTable}(
      id INTEGER PRIMARY KEY CHECK(id=1), projects BLOB NOT NULL, runs BLOB NOT NULL, spaces BLOB NOT NULL);
      INSERT OR IGNORE INTO ${versionsTable} VALUES(1, randomblob(16), randomblob(16), randomblob(16));`);
    for (const trigger of triggers) {
      for (const action of ['insert', 'update', 'delete'] as const) {
        const condition = trigger[action];
        db.exec(`CREATE TRIGGER IF NOT EXISTS workbench_list_v1_${trigger.table}_${action}
          AFTER ${action} ON ${trigger.table}${condition ? ` WHEN ${condition}` : ''}
          BEGIN UPDATE ${versionsTable} SET ${trigger.resource}=randomblob(16) WHERE id=1; END;`);
      }
    }
  });
  const statement = db.prepare(`SELECT hex(projects) projects, hex(runs) runs, hex(spaces) spaces
    FROM ${versionsTable} WHERE id=1`);
  return { db, database: randomUUID(), statement };
}

/**
 * 在读取列表之前获取同一快照的版本。每个服务实例及其数据库连接使用独立标识；
 * 安装或读取失败时返回可重试错误，客户端可直接读取原列表。
 * EN: Returns versions from one snapshot before list reads. Each server instance and database
 * connection uses an independent identity. Setup or read errors let clients fall back to list reads.
 */
export function registerWorkbenchSync(app: FastifyInstance, store: Store) {
  let active: ReturnType<typeof openVersions> | undefined;
  app.get('/api/workbench/versions', () => {
    try {
      if (active?.db !== store.db) active = openVersions(store);
      const versions = active.statement.get() as Versions | undefined;
      if (!versions) throw new Error('工作台列表版本缺失');
      return { database: active.database, ...versions };
    } catch {
      active = undefined;
      throw new AppError('WORKBENCH_VERSIONS_UNAVAILABLE', '工作台列表版本暂不可用', true, null, 503);
    }
  });
}
