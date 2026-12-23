import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import {
  type ScanOptions,
  cancelled,
  pause,
  fail,
  secure,
  tree,
  secureAsync,
  namesAsync,
  treeAsync,
} from './terminal-maintenance-files.js';
import path from 'node:path';
import { type Run, type Task, type Operation } from '../../../packages/contracts/src/index.js';
import { TerminalMaintenanceOverview } from '../../../packages/contracts/src/terminal-maintenance.js';
import { hash, now, stable, SERVICE_GUARD_FILE } from '../../../packages/storage/src/index.js';
import {
  TerminalSessionRecordSchema,
  TerminalStateOwnerSchema,
  type TerminalSessionRecord,
} from '../../../packages/runtime/src/terminal-session.js';
import type { TerminalMaintenanceDependencies } from './terminal-maintenance.js';
import type { Store } from '../../../packages/storage/src/index.js';

export const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export const sessionKey = 'terminal-session:';

export class TerminalInventory {
  constructor(
    private readonly store: Store,
    private readonly dependencies: Pick<TerminalMaintenanceDependencies, 'isActive'>,
    private readonly owner: string,
    private readonly pendingCleanup: () => TerminalMaintenanceOverview['pendingCleanup'],
  ) {}

  /**
   * 当前连接的变化计数用于异步预览前后比较，补充关键实体 revision 的一致性检查。
   * EN: Captures the current connection's change counter before/after asynchronous previews as an additional consistency check alongside entity revisions.
   */
  databaseChange() {
    return (this.store.db.prepare('SELECT total_changes() AS count').get() as { count: number }).count;
  }
  /**
   * 仅读取引用核验所需的投影字段，以稳定 ID 游标分批遍历，避免解压全部业务正文。
   * EN: Reads only reference-check projection fields with stable ID paging rather than decompressing every business body.
   */
  private referenceRows(table: 'runs' | 'tasks' | 'tool_operations', after = '', limit?: number) {
    return this.store.db
      .prepare(
        `SELECT id,revision,run_id,data FROM ${table} WHERE id>? ORDER BY id${limit ? ' LIMIT ' + limit : ''}`,
      )
      .all(after) as { id: string; revision: number; run_id: string | null; data: string }[];
  }
  /**
   * 兼容旧投影；旧工具操作缺少 taskId 时才回查权威正文，不把缺失字段当成无引用。
   * EN: Supports legacy projections by loading authoritative tool operations only when taskId is missing; absent fields do not imply no reference.
   */
  private reference(
    table: 'runs' | 'tasks' | 'tool_operations',
    row: { id: string; revision: number; run_id: string | null; data: string },
  ) {
    const value = JSON.parse(row.data),
      read = value.readModel ?? value;
    const legacy =
      table === 'tool_operations' && !read.taskId ? this.store.get<Operation>(table, row.id) : undefined;
    return {
      id: row.id,
      revision: row.revision,
      runId: row.run_id ?? value.runId,
      taskId: read.taskId ?? legacy?.taskId,
      status: read.status ?? value.status ?? legacy?.status,
    };
  }
  /**
   * 将有界投影行映射成当前引用摘要，供同步最终应用阶段核对，不展开无关正文。
   * EN: Maps bounded projection rows to reference summaries for synchronous final-apply checks without unrelated body expansion.
   */
  references(table: 'runs' | 'tasks' | 'tool_operations') {
    return this.referenceRows(table).map((row) => this.reference(table, row));
  }
  /**
   * 分批让出事件循环读取引用；调用方还需在扫描前后核对数据库变化，分页本身不是一致快照。
   * EN: Reads references in yielding batches; callers still compare database changes because paging itself is not a consistent snapshot.
   */
  private async referencesAsync(table: 'runs' | 'tasks' | 'tool_operations', options: ScanOptions) {
    const values: ReturnType<TerminalInventory['reference']>[] = [];
    let cursor = '';
    while (true) {
      await pause(options);
      const rows = this.referenceRows(table, cursor, 128);
      if (!rows.length) break;
      for (const row of rows) values.push(this.reference(table, row));
      cursor = rows.at(-1)!.id;
    }
    return values;
  }
  /**
   * 应用清理前的同步存活引用核验。只有会话/任务/操作全部缺失且 owner 明确停止的受管残留 才进入 cleanup；未知元数据、HOME 或链接一律列入 preserved，不以未找到引用草率删除。
   * EN: Synchronously rechecks live references before apply. Only owned, stopped residues with no session/task/operation enter cleanup; unknown metadata, HOME and links are preserved instead of deleted from absent references alone.
   */
  inventory() {
    const runs = this.references('runs'),
      tasks = this.references('tasks'),
      operations = this.references('tool_operations');
    const rows = this.store.db
      .prepare("SELECT key,value FROM storage_meta WHERE key LIKE 'terminal-session:%' ORDER BY key")
      .all() as { key: string; value: string }[];
    const records: { key: string; record: TerminalSessionRecord }[] = [];
    const preserved: { path: string; reason: string }[] = [];
    const cleanup: string[] = [];
    for (const row of rows) {
      try {
        const record = TerminalSessionRecordSchema.parse(JSON.parse(row.value));
        if (row.key !== sessionKey + record.taskId) throw Error();
        records.push({ key: row.key, record });
      } catch {
        preserved.push({ path: row.key, reason: '未知或不完整的会话元数据，保留' });
      }
    }
    const sessions = records.map(({ key, record }) => {
      const run = this.store.get<Run>('runs', record.runId),
        task = this.store.get<Task>('tasks', record.taskId),
        refs = operations.filter(
          (o) =>
            o.id === record.homeOperationId ||
            o.id === record.lastOperationId ||
            o.taskId === record.taskId ||
            o.runId === record.runId,
        );
      const orphan = !run && !task && !refs.length && !record.pending;
      if (orphan) cleanup.push(key);
      let bytes = 0;
      try {
        bytes = tree(
          secure(this.store.directory, 'terminal-state/' + record.homeOperationId + '/home'),
        ).bytes;
      } catch {
        preserved.push({
          path: 'terminal-state/' + record.homeOperationId + '/home',
          reason: '缺失、链接或未知HOME；不删除',
        });
      }
      const eligible =
        !!run &&
        run.execution?.kind === 'docker-agent' &&
        run.execution.profile.agent === 'codex' &&
        run.status === 'WAITING' &&
        run.reason === 'terminal_review' &&
        !!task &&
        task.status === 'WAITING' &&
        record.ready &&
        !!record.state &&
        !record.pending &&
        !refs.some((o) => ['INTENT', 'UNCERTAIN'].includes(o.status)) &&
        !this.dependencies.isActive(run.id);
      return {
        taskId: record.taskId,
        runId: run?.id ?? null,
        homeOperationId: record.homeOperationId,
        bytes,
        protected: !orphan,
        reason: orphan
          ? '任务及操作引用均已不存在，可清理孤立元数据'
          : eligible
            ? '停止的可靠 Codex 会话；保留状态与冻结镜像'
            : '存活、未确认或无法证明一致的会话，保留',
        backupEligible: eligible,
      };
    });
    const groups: { id: string; label: string; bytes: number; files: number }[] = [],
      fingerprints: unknown[] = [];
    for (const [name, label] of [
      ['objects', '消息与对象'],
      ['logs', '终端与事件日志'],
      ['workspaces', '任务工作区'],
      ['terminal-state', 'CLI 会话 HOME'],
      ['terminal-preparation', '准备状态'],
      ['maintenance', '维护快照'],
    ] as const) {
      try {
        const source = secure(this.store.directory, name, true),
          manifest = tree(source);
        groups.push({ id: name, label, bytes: manifest.bytes, files: manifest.files.length });
        fingerprints.push([name, manifest.files]);
      } catch {
        groups.push({ id: name, label, bytes: 0, files: 0 });
        preserved.push({ path: name, reason: '链接、过大或未知目录，保留；占用未计入' });
        fingerprints.push([name, 'preserved']);
      }
    }
    let databaseBytes = 0;
    for (const name of ['state.db', 'state.db-wal', 'state.db-shm'])
      if (
        fs.existsSync(path.join(this.store.directory, name)) &&
        !fs.lstatSync(path.join(this.store.directory, name)).isSymbolicLink()
      )
        databaseBytes += fs.statSync(path.join(this.store.directory, name)).size;
    groups.push({ id: 'database', label: '数据库', bytes: databaseBytes, files: 1 });
    const known = new Set([
      'objects',
      'logs',
      'workspaces',
      'terminal-state',
      'terminal-preparation',
      'maintenance',
      'state.db',
      'state.db-wal',
      'state.db-shm',
      'credentials',
      'service.lock',
      SERVICE_GUARD_FILE,
      'backups',
    ]);
    for (const name of fs.readdirSync(this.store.directory))
      if (!known.has(name)) preserved.push({ path: name, reason: '非清理范围，保留' });
    if (fs.existsSync(path.join(this.store.directory, 'terminal-state'))) {
      try {
        for (const name of fs.readdirSync(secure(this.store.directory, 'terminal-state'))) {
          try {
            if (!UUID.test(name)) {
              preserved.push({ path: 'terminal-state/' + name, reason: '未知状态目录，保留' });
              continue;
            }
            if (
              operations.some((o) => o.id === name) ||
              records.some((r) => r.record.homeOperationId === name || r.record.lastOperationId === name)
            )
              continue;
            const directory = secure(this.store.directory, 'terminal-state/' + name),
              marker = path.join(directory, 'owner.json');
            if (!fs.existsSync(marker) || fs.lstatSync(marker).isSymbolicLink()) {
              preserved.push({ path: 'terminal-state/' + name, reason: '没有本应用归属标记，保留 HOME' });
              continue;
            }
            secure(this.store.directory, 'terminal-state/' + name + '/owner.json');
            const markerStat = fs.lstatSync(marker);
            if (!markerStat.isFile() || markerStat.size > 16384) {
              preserved.push({ path: 'terminal-state/' + name, reason: '归属标记无法确认，保留' });
              continue;
            }
            const owner = TerminalStateOwnerSchema.parse(JSON.parse(fs.readFileSync(marker, 'utf8')));
            if (
              owner.owner !== this.owner ||
              owner.operationId !== name ||
              !owner.stopped ||
              !UUID.test(owner.runId) ||
              !UUID.test(owner.taskId) ||
              runs.some((r) => r.id === owner.runId) ||
              tasks.some((t) => t.id === owner.taskId) ||
              operations.some(
                (o) => o.runId === owner.runId || o.taskId === owner.taskId || o.id === owner.homeOperationId,
              ) ||
              records.some(
                (r) =>
                  r.record.runId === owner.runId ||
                  r.record.taskId === owner.taskId ||
                  r.record.homeOperationId === owner.homeOperationId,
              ) ||
              this.dependencies.isActive()
            ) {
              preserved.push({
                path: 'terminal-state/' + name,
                reason: '归属、停止证明或存活引用不满足清理条件，保留',
              });
              continue;
            }
            const names = fs.readdirSync(directory);
            const emptyHome =
              !names.includes('home') ||
              fs.readdirSync(secure(this.store.directory, 'terminal-state/' + name + '/home')).length === 0;
            if (names.every((n) => ['owner.json', 'home', 'environment'].includes(n)) && emptyHome)
              cleanup.push('terminal-state/' + name);
            else {
              if (
                names.includes('environment') &&
                fs.lstatSync(secure(this.store.directory, 'terminal-state/' + name + '/environment')).isFile()
              )
                cleanup.push('terminal-state/' + name + '/environment');
              preserved.push({
                path: 'terminal-state/' + name,
                reason: 'HOME或其他未知文件保留，只可清理已证明孤立的临时环境文件',
              });
            }
          } catch {
            preserved.push({
              path: 'terminal-state/' + name,
              reason: '此状态目录含链接、损坏或未知归属，保留',
            });
          }
        }
      } catch {
        preserved.push({ path: 'terminal-state', reason: '归属扫描失败，未知状态全部保留' });
      }
    }
    const cleanupProof = cleanup
      .filter((ref) => !ref.startsWith(sessionKey))
      .map((ref) => {
        const filename = secure(this.store.directory, ref),
          stat = fs.lstatSync(filename);
        return [
          ref,
          stat.isDirectory()
            ? tree(filename).files
            : [{ path: '@file', bytes: stat.size, hash: `${stat.mtimeMs}:${stat.ctimeMs}` }],
        ];
      });
    const revision = hash(
      stable({
        rows,
        runs: runs.map((r) => [r.id, r.revision]),
        tasks: tasks.map((t) => [t.id, t.revision]),
        operations: operations.map((o) => [o.id, o.revision]),
        fingerprints,
        cleanupProof,
        cleanup,
      }),
    );
    return {
      cleanup,
      overview: {
        revision,
        checkedAt: now(),
        groups,
        sessions,
        preserved,
        totalBytes: groups.reduce((n, g) => n + g.bytes, 0),
      },
    };
  }
  /**
   * 可取消的维护占用扫描；分批读取引用并记录各组覆盖率，扫描期间引用变化会使预览失效。
   * EN: Scans occupancy with cancellation, batched references and group coverage; changing references invalidate the preview.
   */
  async inventoryAsync(options: ScanOptions = {}) {
    const change = this.databaseChange();
    options.progress?.({ phase: 'references' });
    const runs = await this.referencesAsync('runs', options),
      tasks = await this.referencesAsync('tasks', options),
      operations = await this.referencesAsync('tool_operations', options);
    const rows = this.store.db
      .prepare("SELECT key,value FROM storage_meta WHERE key LIKE 'terminal-session:%' ORDER BY key")
      .all() as { key: string; value: string }[];
    const records: { key: string; record: TerminalSessionRecord }[] = [];
    const preserved: { path: string; reason: string }[] = [];
    const cleanup: string[] = [];
    for (const row of rows) {
      await pause(options);
      try {
        const record = TerminalSessionRecordSchema.parse(JSON.parse(row.value));
        if (row.key !== sessionKey + record.taskId) throw Error();
        records.push({ key: row.key, record });
      } catch {
        cancelled(options);
        preserved.push({ path: row.key, reason: '未知或不完整的会话元数据，保留' });
      }
    }
    const sessions: TerminalMaintenanceOverview['sessions'] = [];
    options.progress?.({ phase: 'sessions' });
    for (const { key, record } of records) {
      await pause(options);
      const run = this.store.get<Run>('runs', record.runId),
        task = this.store.get<Task>('tasks', record.taskId),
        refs = operations.filter(
          (o) =>
            o.id === record.homeOperationId ||
            o.id === record.lastOperationId ||
            o.taskId === record.taskId ||
            o.runId === record.runId,
        );
      const orphan = !run && !task && !refs.length && !record.pending;
      if (orphan) cleanup.push(key);
      let bytes = 0,
        coverage: 'complete' | 'partial' | 'unknown' = 'unknown';
      try {
        const measured = await treeAsync(
          await secureAsync(
            this.store.directory,
            'terminal-state/' + record.homeOperationId + '/home',
            options,
          ),
          { ...options, partial: true },
        );
        bytes = measured.bytes;
        coverage = measured.coverage;
      } catch {
        cancelled(options);
        preserved.push({
          path: 'terminal-state/' + record.homeOperationId + '/home',
          reason: '缺失、链接或未知HOME；不删除',
        });
      }
      const eligible =
        !!run &&
        run.execution?.kind === 'docker-agent' &&
        run.execution.profile.agent === 'codex' &&
        run.status === 'WAITING' &&
        run.reason === 'terminal_review' &&
        !!task &&
        task.status === 'WAITING' &&
        record.ready &&
        !!record.state &&
        !record.pending &&
        !refs.some((o) => ['INTENT', 'UNCERTAIN'].includes(o.status)) &&
        !this.dependencies.isActive(run.id);
      sessions.push({
        coverage,
        taskId: record.taskId,
        runId: run?.id ?? null,
        homeOperationId: record.homeOperationId,
        bytes,
        protected: !orphan,
        reason: orphan
          ? '任务及操作引用均已不存在，可清理孤立元数据'
          : eligible
            ? '停止的可靠 Codex 会话；保留状态与冻结镜像'
            : '存活、未确认或无法证明一致的会话，保留',
        backupEligible: eligible,
      });
    }
    const groups: TerminalMaintenanceOverview['groups'] = [],
      fingerprints: unknown[] = [];
    options.progress?.({ phase: 'storage' });
    for (const [name, label] of [
      ['objects', '消息与对象'],
      ['logs', '终端与事件日志'],
      ['workspaces', '任务工作区'],
      ['terminal-state', 'CLI 会话 HOME'],
      ['terminal-preparation', '准备状态'],
      ['maintenance', '维护快照'],
    ] as const) {
      try {
        const source = await secureAsync(this.store.directory, name, options, true),
          manifest = await treeAsync(source, { ...options, partial: true });
        groups.push({
          id: name,
          label,
          bytes: manifest.bytes,
          files: manifest.files.length,
          coverage: manifest.coverage,
          measurementReason: manifest.reason,
        });
        fingerprints.push([name, manifest.coverage === 'complete' ? manifest.files : 'preserved']);
        if (manifest.coverage !== 'complete') preserved.push({ path: name, reason: manifest.reason! });
      } catch {
        cancelled(options);
        cancelled(options);
        groups.push({
          id: name,
          label,
          bytes: 0,
          files: 0,
          coverage: 'unknown',
          measurementReason: '占用未计入',
        });
        preserved.push({ path: name, reason: '链接、过大或未知目录，保留；占用未计入' });
        fingerprints.push([name, 'preserved']);
      }
      options.progress?.({ groupsCompleted: 1 });
      await pause(options);
    }
    let databaseBytes = 0;
    for (const name of ['state.db', 'state.db-wal', 'state.db-shm'])
      if (
        fs.existsSync(path.join(this.store.directory, name)) &&
        !fs.lstatSync(path.join(this.store.directory, name)).isSymbolicLink()
      )
        databaseBytes += fs.statSync(path.join(this.store.directory, name)).size;
    groups.push({ id: 'database', label: '数据库', bytes: databaseBytes, files: 1, coverage: 'complete' });
    groups.push({
      id: 'credentials',
      label: '凭据库',
      bytes: 0,
      files: 0,
      coverage: 'unknown',
      measurementReason: '保留且不读取；占用未计入',
    });
    const known = new Set([
      'objects',
      'logs',
      'workspaces',
      'terminal-state',
      'terminal-preparation',
      'maintenance',
      'state.db',
      'state.db-wal',
      'state.db-shm',
      'credentials',
      'service.lock',
      SERVICE_GUARD_FILE,
      'backups',
    ]);
    for (const name of await namesAsync(this.store.directory, options))
      if (!known.has(name)) preserved.push({ path: name, reason: '非清理范围，保留' });
    if (fs.existsSync(path.join(this.store.directory, 'terminal-state'))) {
      try {
        options.progress?.({ phase: 'ownership' });
        for (const name of await namesAsync(
          await secureAsync(this.store.directory, 'terminal-state', options),
          options,
        )) {
          await pause(options);
          try {
            if (!UUID.test(name)) {
              preserved.push({ path: 'terminal-state/' + name, reason: '未知状态目录，保留' });
              continue;
            }
            if (
              operations.some((o) => o.id === name) ||
              records.some((r) => r.record.homeOperationId === name || r.record.lastOperationId === name)
            )
              continue;
            const directory = await secureAsync(this.store.directory, 'terminal-state/' + name, options),
              marker = path.join(directory, 'owner.json');
            if (!fs.existsSync(marker) || fs.lstatSync(marker).isSymbolicLink()) {
              preserved.push({ path: 'terminal-state/' + name, reason: '没有本应用归属标记，保留 HOME' });
              continue;
            }
            secure(this.store.directory, 'terminal-state/' + name + '/owner.json');
            const markerStat = fs.lstatSync(marker);
            if (!markerStat.isFile() || markerStat.size > 16384) {
              preserved.push({ path: 'terminal-state/' + name, reason: '归属标记无法确认，保留' });
              continue;
            }
            const owner = TerminalStateOwnerSchema.parse(JSON.parse(await fsp.readFile(marker, 'utf8')));
            if (
              owner.owner !== this.owner ||
              owner.operationId !== name ||
              !owner.stopped ||
              !UUID.test(owner.runId) ||
              !UUID.test(owner.taskId) ||
              runs.some((r) => r.id === owner.runId) ||
              tasks.some((t) => t.id === owner.taskId) ||
              operations.some(
                (o) => o.runId === owner.runId || o.taskId === owner.taskId || o.id === owner.homeOperationId,
              ) ||
              records.some(
                (r) =>
                  r.record.runId === owner.runId ||
                  r.record.taskId === owner.taskId ||
                  r.record.homeOperationId === owner.homeOperationId,
              ) ||
              this.dependencies.isActive()
            ) {
              preserved.push({
                path: 'terminal-state/' + name,
                reason: '归属、停止证明或存活引用不满足清理条件，保留',
              });
              continue;
            }
            const names = await namesAsync(directory, options);
            const emptyHome =
              !names.includes('home') ||
              (
                await fsp.readdir(
                  await secureAsync(this.store.directory, 'terminal-state/' + name + '/home', options),
                )
              ).length === 0;
            if (names.every((n) => ['owner.json', 'home', 'environment'].includes(n)) && emptyHome)
              cleanup.push('terminal-state/' + name);
            else {
              if (
                names.includes('environment') &&
                fs.lstatSync(secure(this.store.directory, 'terminal-state/' + name + '/environment')).isFile()
              )
                cleanup.push('terminal-state/' + name + '/environment');
              preserved.push({
                path: 'terminal-state/' + name,
                reason: 'HOME或其他未知文件保留，只可清理已证明孤立的临时环境文件',
              });
            }
          } catch {
            cancelled(options);
            preserved.push({
              path: 'terminal-state/' + name,
              reason: '此状态目录含链接、损坏或未知归属，保留',
            });
          }
        }
      } catch {
        cancelled(options);
        preserved.push({ path: 'terminal-state', reason: '归属扫描失败，未知状态全部保留' });
      }
    }
    try {
      const quarantine = await secureAsync(this.store.directory, 'maintenance/cleanup', options, true),
        knownPending = new Set(this.pendingCleanup().map((entry) => entry.id));
      for (const name of await namesAsync(quarantine, options))
        if (!knownPending.has(name))
          preserved.push({
            path: 'maintenance/cleanup/' + name,
            reason: '无有效暂存清理记录，内容未知，保留',
          });
    } catch (error) {
      cancelled(options);
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        preserved.push({ path: 'maintenance/cleanup', reason: '暂存范围无法确认，保留' });
    }
    cancelled(options);
    if (change !== this.databaseChange())
      fail('扫描期间数据或引用发生变化，请重新扫描', 'TERMINAL_MAINTENANCE_STALE');
    options.progress?.({ phase: 'verification' });
    const cleanupProof: unknown[] = [];
    for (const ref of cleanup.filter((value) => !value.startsWith(sessionKey))) {
      const filename = await secureAsync(this.store.directory, ref, options),
        stat = await fsp.lstat(filename);
      cleanupProof.push([
        ref,
        stat.isDirectory()
          ? (await treeAsync(filename, options)).files
          : [{ path: '@file', bytes: stat.size, hash: `${stat.mtimeMs}:${stat.ctimeMs}` }],
      ]);
    }
    cancelled(options);
    if (change !== this.databaseChange())
      fail('扫描期间数据或引用变化，请重新扫描', 'TERMINAL_MAINTENANCE_STALE');
    const revision = hash(
      stable({
        rows,
        runs: runs.map((r) => [r.id, r.revision]),
        tasks: tasks.map((t) => [t.id, t.revision]),
        operations: operations.map((o) => [o.id, o.revision]),
        fingerprints,
        cleanupProof,
        cleanup,
      }),
    );
    return {
      cleanup,
      overview: {
        revision,
        checkedAt: now(),
        groups,
        coverage: groups.every((g) => g.coverage === 'complete')
          ? 'complete'
          : groups.some((g) => g.coverage !== 'unknown')
            ? 'partial'
            : 'unknown',
        pendingCleanup: this.pendingCleanup(),
        sessions,
        preserved,
        totalBytes: groups.reduce((n, g) => n + g.bytes, 0),
      },
    };
  }
}
