import { stable } from '../../contracts/src/identity.js';
import { AppError, type Run, type Message } from '../../contracts/src/index.js';
import { SearchWork, searchCancelled } from './search-work.js';
import { projectionReads } from './projection-reads.js';
import type { Store } from './index.js';

export class HistorySearch {
  private readonly searchWork = new SearchWork();

  constructor(private readonly store: Store) {}

  /**
   * 建立可重建的文本索引、待更新队列和范围版本号。触发器只登记变化，
   * 不在业务写入中解压正文；范围版本用于发现搜索扫描过程中发生的并发更新。
   * EN: Create rebuildable text indexes, update queues, and scope revisions. Triggers only register
   * changes instead of expanding bodies during business writes. Scope revisions detect concurrent
   * changes during search scans.
   */
  historySearchSchema() {
    this.store.db.exec(`
      CREATE TABLE IF NOT EXISTS history_search_v1(
        kind TEXT NOT NULL,record_id TEXT NOT NULL,run_id TEXT NOT NULL,
        revision INTEGER NOT NULL,normalized TEXT NOT NULL,
        PRIMARY KEY(kind,record_id)
      );
      CREATE INDEX IF NOT EXISTS history_search_run ON history_search_v1(kind,run_id);
      CREATE TABLE IF NOT EXISTS history_search_pending_v2(
        kind TEXT NOT NULL,record_id TEXT NOT NULL,run_id TEXT NOT NULL,
        PRIMARY KEY(kind,record_id)
      );
      CREATE INDEX IF NOT EXISTS history_search_pending_scope ON history_search_pending_v2(kind,run_id);
      CREATE TABLE IF NOT EXISTS history_search_epochs_v2(
        kind TEXT NOT NULL,scope TEXT NOT NULL,revision INTEGER NOT NULL,
        PRIMARY KEY(kind,scope)
      );
    `);
    for (const table of ['runs', 'messages'] as const) {
      const kind = table === 'runs' ? 'run' : 'message';
      const scope = table === 'runs' ? "'global'" : 'NEW.run_id';
      const oldScope = table === 'runs' ? "'global'" : 'OLD.run_id';
      const enqueue = `INSERT INTO history_search_pending_v2(kind,record_id,run_id)
        VALUES('${kind}',NEW.id,${table === 'runs' ? 'NEW.id' : 'NEW.run_id'})
        ON CONFLICT(kind,record_id) DO UPDATE SET run_id=excluded.run_id;
        INSERT INTO history_search_epochs_v2(kind,scope,revision) VALUES('${kind}',${scope},1)
        ON CONFLICT(kind,scope) DO UPDATE SET revision=revision+1;`;
      this.store.db.exec(`
        CREATE TRIGGER IF NOT EXISTS history_search_${table}_update AFTER UPDATE ON ${table}
        WHEN NEW.revision IS NOT OLD.revision OR NEW.content IS NOT OLD.content
          OR (NEW.content IS NULL AND NEW.data IS NOT OLD.data)
        BEGIN DELETE FROM history_search_v1 WHERE kind='${kind}' AND record_id=NEW.id; END;
        CREATE TRIGGER IF NOT EXISTS history_search_${table}_delete AFTER DELETE ON ${table}
        BEGIN DELETE FROM history_search_v1 WHERE kind='${kind}' AND record_id=OLD.id; END;
        CREATE TRIGGER IF NOT EXISTS history_search_${table}_queue_insert AFTER INSERT ON ${table}
        BEGIN ${enqueue} END;
        CREATE TRIGGER IF NOT EXISTS history_search_${table}_queue_update AFTER UPDATE ON ${table}
        WHEN NEW.revision IS NOT OLD.revision OR NEW.content IS NOT OLD.content
          OR (NEW.content IS NULL AND NEW.data IS NOT OLD.data)
        BEGIN ${enqueue}
          ${table === 'messages' ? `INSERT INTO history_search_epochs_v2(kind,scope,revision) SELECT 'message',OLD.run_id,1 WHERE OLD.run_id IS NOT NEW.run_id ON CONFLICT(kind,scope) DO UPDATE SET revision=revision+1;` : ''}
        END;
        CREATE TRIGGER IF NOT EXISTS history_search_${table}_queue_delete AFTER DELETE ON ${table}
        BEGIN DELETE FROM history_search_pending_v2 WHERE kind='${kind}' AND record_id=OLD.id;
          INSERT INTO history_search_epochs_v2(kind,scope,revision) VALUES('${kind}',${oldScope},1)
          ON CONFLICT(kind,scope) DO UPDATE SET revision=revision+1;
          ${table === 'runs' ? "DELETE FROM history_search_epochs_v2 WHERE kind='message' AND scope=OLD.id; DELETE FROM storage_meta WHERE key IN ('history-search-bootstrap:message:'||OLD.id,'history-search-progress:message:'||OLD.id);" : ''}
        END;
      `);
    }
  }
  /**
   * 为仍保持相同 revision 的实体写入小写搜索文本；旧快照不能覆盖新版索引。
   * 成功写入后才移除待处理队列项，让竞争更新仍有机会触发下一轮索引。
   * EN: Index lowercase text only if the entity still has the same revision, preventing stale
   * snapshots from overwriting newer indexes. Remove its queued entry only after a successful write so
   * concurrent updates can trigger another indexing pass.
   */
  historySearchProjection(table: 'runs' | 'messages', entity: Run | Message) {
    const isRun = table === 'runs';
    const text = isRun ? `${(entity as Run).title} ${(entity as Run).objective}` : (entity as Message).text;
    const result = this.store.db
      .prepare(
        `
      INSERT INTO history_search_v1(kind,record_id,run_id,revision,normalized)
      SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM ${table} WHERE id=? AND revision=?)
      ON CONFLICT(kind,record_id) DO UPDATE SET
        run_id=excluded.run_id,revision=excluded.revision,normalized=excluded.normalized
    `,
      )
      .run(
        isRun ? 'run' : 'message',
        entity.id,
        isRun ? entity.id : entity.runId!,
        entity.revision,
        text.toLocaleLowerCase(),
        entity.id,
        entity.revision,
      );
    if (result.changes)
      this.store.db
        .prepare('DELETE FROM history_search_pending_v2 WHERE kind=? AND record_id=?')
        .run(isRun ? 'run' : 'message', entity.id);
  }
  /**
   * 显式搜索时才补齐旧数据索引，每批 32 条并让出事件循环；相同范围共享在途工作。
   * 初次扫描持久保存 rowid 进度，取消后可续扫；随后清空变化队列，返回稳定时的范围版本。
   * EN: Populate legacy indexes only for explicit searches, in yielding batches of 32; share in-flight
   * work for the same scope. Persist initial rowid progress so cancelled scans can resume, then drain
   * updates and return a stable scope revision.
   */
  async ensureHistorySearch(kind: 'run' | 'message', runId?: string, signal?: AbortSignal): Promise<number> {
    const table = kind === 'run' ? 'runs' : 'messages';
    const reads = kind === 'run' ? projectionReads(this.store) : undefined;
    return this.searchWork.run(
      `warm:${kind}:${runId ?? 'global'}`,
      async (workSignal) => {
        const marker = `history-search-bootstrap:${kind}:${runId ?? 'global'}`;
        const progress = `history-search-progress:${kind}:${runId ?? 'global'}`;
        if (!this.store.db.prepare('SELECT 1 FROM storage_meta WHERE key=?').get(marker)) {
          let position = Number(
            (
              this.store.db.prepare('SELECT value FROM storage_meta WHERE key=?').get(progress) as
                | { value: string }
                | undefined
            )?.value ?? 0,
          );
          for (;;) {
            searchCancelled(workSignal);
            const rows = this.store.db
              .prepare(
                `SELECT e.id,e.rowid position,s.record_id indexed_id FROM ${table} e
            LEFT JOIN history_search_v1 s ON s.kind=? AND s.record_id=e.id AND s.revision=e.revision
            WHERE e.rowid>? ${runId ? 'AND e.run_id=?' : ''} ORDER BY e.rowid LIMIT 32`,
              )
              .all(kind, position, ...(runId ? [runId] : [])) as {
              id: string;
              position: number;
              indexed_id: string | null;
            }[];
            if (!rows.length) break;
            for (const row of rows)
              if (!row.indexed_id) {
                const entity = reads
                  ? reads.read<Run>('runs', row.id)
                  : this.store.get<Message>('messages', row.id);
                if (entity) {
                  this.historySearchProjection(table, entity);
                  this.store.refreshReadProjection(table, entity);
                }
              }
            position = rows.at(-1)!.position;
            this.store.db
              .prepare('INSERT OR REPLACE INTO storage_meta(key,value) VALUES(?,?)')
              .run(progress, String(position));
            await new Promise<void>((resolve) => setImmediate(resolve));
          }
          this.store.tx(() => {
            this.store.db
              .prepare('INSERT OR REPLACE INTO storage_meta(key,value) VALUES(?,?)')
              .run(marker, '1');
            this.store.db.prepare('DELETE FROM storage_meta WHERE key=?').run(progress);
          });
        }
        // 初次扫描结束后继续消化触发器登记的更新，避免把旧索引误报为就绪。
        // EN: After bootstrap scanning, consume trigger-enqueued updates instead of declaring an outdated
        // index ready.
        for (;;) {
          searchCancelled(workSignal);
          const pending = this.store.db
            .prepare(
              `SELECT record_id id FROM history_search_pending_v2 WHERE kind=? ${runId ? 'AND run_id=?' : ''} LIMIT 32`,
            )
            .all(kind, ...(runId ? [runId] : [])) as { id: string }[];
          if (!pending.length) {
            const ready = this.store.tx(() =>
              this.store.db
                .prepare(
                  `SELECT 1 FROM history_search_pending_v2 WHERE kind=? ${runId ? 'AND run_id=?' : ''} LIMIT 1`,
                )
                .get(kind, ...(runId ? [runId] : []))
                ? undefined
                : this.historySearchEpoch(kind, runId),
            );
            if (ready !== undefined) return ready;
            continue;
          }
          for (const row of pending) {
            const entity = reads
              ? reads.read<Run>('runs', row.id)
              : this.store.get<Message>('messages', row.id);
            if (entity) this.historySearchProjection(table, entity);
            else
              this.store.db
                .prepare('DELETE FROM history_search_pending_v2 WHERE kind=? AND record_id=?')
                .run(kind, row.id);
          }
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
      },
      signal,
    );
  }
  /**
   * 读取运行列表或单个会话的搜索版本；尚无变更记录的范围使用 0。
   * EN: Read the search revision for the run list or one conversation; a scope without recorded
   * changes starts at zero.
   */
  private historySearchEpoch(kind: 'run' | 'message', runId?: string) {
    return Number(
      (
        this.store.db
          .prepare('SELECT revision FROM history_search_epochs_v2 WHERE kind=? AND scope=?')
          .get(kind, runId ?? 'global') as { revision: number } | undefined
      )?.revision ?? 0,
    );
  }
  /**
   * 对已规范化的查询执行字面子串搜索，倒序扫描并只保留一页 ID 和用户指定的匹配 ID。
   * before 是同一范围中的真实记录标识；扫描前后核对范围版本，变化时最多重试三轮。
   * total 独立统计全部匹配项，不以当前页长度代替；持续变化则明确返回可重试冲突。
   * EN: Perform literal substring search on normalized text in reverse order, retaining only one page
   * of IDs plus requested included matches. before must be a real ID in the same scope. Check the
   * scope revision around scans and retry at most three times. Count total matches independently of
   * page size, and report a retryable conflict if changes persist.
   */
  async historySearch(
    kind: 'run' | 'message',
    query: {
      search: string;
      limit: number;
      before?: string;
      runId?: string;
      archived?: boolean;
      included?: string[];
    },
    signal?: AbortSignal,
  ) {
    return this.searchWork.run(
      `search:${kind}:${stable(query)}`,
      async (workSignal) => {
        const table = kind === 'run' ? 'runs' : 'messages';
        for (let attempt = 0; attempt < 3; attempt++) {
          const epoch = await this.store.ensureHistorySearch(kind, query.runId, workSignal);
          searchCancelled(workSignal);
          if (epoch !== this.historySearchEpoch(kind, query.runId)) continue;
          const cursor = query.before
            ? (this.store.db
                .prepare(
                  `SELECT rowid position FROM ${table} WHERE id=? ${query.runId ? 'AND run_id=?' : ''}`,
                )
                .get(query.before, ...(query.runId ? [query.runId] : [])) as { position: number } | undefined)
            : undefined;
          if (query.before && !cursor)
            throw new AppError(
              kind === 'run' ? 'RECORD_CURSOR_MISSING' : 'MESSAGE_CURSOR_MISSING',
              '搜索位置已失效，请重新搜索',
              false,
              null,
              409,
            );
          const included = new Set(query.included ?? []),
            matchedIncluded: string[] = [],
            ids: string[] = [];
          let total = 0,
            position = Number.MAX_SAFE_INTEGER,
            changed = false;
          for (;;) {
            searchCancelled(workSignal);
            const rows = this.store.db
              .prepare(
                `SELECT e.id,e.rowid position,instr(s.normalized,?) matched,
            ${kind === 'run' ? "COALESCE(json_extract(e.data,'$.readModel.archived'),json_extract(e.data,'$.archived'),0)" : '0'} archived
            FROM ${table} e JOIN history_search_v1 s ON s.kind=? AND s.record_id=e.id AND s.revision=e.revision
            WHERE e.rowid<? ${query.runId ? 'AND e.run_id=?' : ''} ORDER BY e.rowid DESC LIMIT 32`,
              )
              .all(query.search, kind, position, ...(query.runId ? [query.runId] : [])) as {
              id: string;
              position: number;
              matched: number;
              archived: number;
            }[];
            for (const row of rows)
              if (row.matched) {
                if (included.has(row.id)) matchedIncluded.push(row.id);
                if (query.archived === undefined || Boolean(row.archived) === query.archived) {
                  total++;
                  if ((!cursor || row.position < cursor.position) && ids.length <= query.limit)
                    ids.push(row.id);
                }
              }
            if (!rows.length) break;
            position = rows.at(-1)!.position;
            await new Promise<void>((resolve) => setImmediate(resolve));
            if (epoch !== this.historySearchEpoch(kind, query.runId)) {
              changed = true;
              break;
            }
          }
          if (changed || epoch !== this.historySearchEpoch(kind, query.runId)) continue;
          const hasMore = ids.length > query.limit;
          ids.splice(query.limit);
          return { ids, total, matchedIncluded, hasMore, nextBefore: hasMore ? (ids.at(-1) ?? null) : null };
        }
        throw new AppError('SEARCH_CHANGED', '搜索期间记录持续更新，请重试', true, null, 409);
      },
      signal,
    );
  }

  close() {
    this.searchWork.close();
  }
}
