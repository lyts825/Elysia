/**
 * 管理维护操作的存储快照、锁和恢复安装。
 * 支持离线备份验证、升级发布与中断安装恢复，只处理可核验普通目录和已支持 schema；未知文件及未来格式不能猜测覆盖。
 * EN: Manages maintenance snapshots, locks, and restoration installation. Supports offline backup validation, upgrade publication and interrupted-install recovery for verified directories/supported schemas, preserving unknown/future data.
 */
import {
  Store,
  acquireLock,
  hash,
  now,
  stable,
  STORAGE_SCHEMA_VERSION,
  STORAGE_MIN_READER_VERSION,
} from '../../../packages/storage/src/index.js';
import {
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  closeSync,
  constants,
  copyFileSync,
  openSync,
  readSync,
  renameSync,
  readdirSync,
  rmSync,
  lstatSync,
  statSync,
  realpathSync,
  unlinkSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { validateDeliveryArchiveObjects } from '../../../packages/storage/src/delivery-archive-integrity.js';

export type Surface = 'native' | 'terminal';
export type Selection = Surface | 'all';
export const BACKUP_RESOURCE_INTEGRITY = 'sha256-tree-v1';
export const BACKUP_SNAPSHOT_INTEGRITY = 'sha256-standalone-v1';
export type DataFormat = { name: 'elysia-sqlite'; version: number; minimumReaderVersion: string };
export type SurfaceBackup = {
  path: string;
  schemaVersion: number;
  dataFormat?: DataFormat;
  includes: string[];
  resourcesSha256?: string;
  snapshotSha256?: string;
};
export type BackupMetadata = {
  appVersion: string;
  backupFormatVersion: 1;
  resourceIntegrity?: typeof BACKUP_RESOURCE_INTEGRITY;
  snapshotIntegrity?: typeof BACKUP_SNAPSHOT_INTEGRITY;
  schemaVersion: number;
  createdAt: string;
  includes: string[];
  workspacesRetainedAt: string;
  surface: Selection;
  surfaces: Partial<Record<Surface, SurfaceBackup>>;
};
const v1InstallFiles = ['state.db', 'state.db-wal', 'state.db-shm', 'objects', 'logs'];
export const fileNames = [...v1InstallFiles, 'state.db-journal'];
/**
 * 判断存储版本是否为当前可处理的整数范围；未知未来版本不能进入维护升级。
 * EN: Checks the integer range supported by this build; unknown future schemas cannot enter maintenance upgrades.
 */
export const supportedSchema = (version: unknown): version is number =>
  Number.isInteger(version) && Number(version) >= 1 && Number(version) <= STORAGE_SCHEMA_VERSION;
/**
 * 根据 schema 版本声明文件格式及最低读取器版本，用于备份兼容性描述而不修改数据。
 * EN: Describes data format and minimum reader version from schema version without modifying data.
 */
export const dataFormat = (version: number): DataFormat => ({
  name: 'elysia-sqlite',
  version,
  minimumReaderVersion:
    version >= 12
      ? STORAGE_MIN_READER_VERSION
      : version === 11
        ? '1.25.0'
        : version === 10
          ? '1.21.0'
          : version === 9
            ? '1.20.0'
            : version === 8
              ? '1.10.0'
              : version === 7
                ? '1.9.0'
                : version === 6
                  ? '1.0.0-preview.6'
                  : version === 5
                    ? '1.0.0-preview.1'
                    : version === 4
                      ? '0.25.0-preview.1'
                      : '0.24.0-preview.1',
});
/**
 * 核对备份声明的数据格式和最低读取版本；旧备份按兼容规则处理。
 * EN: Checks backup format and minimum reader declarations, applying compatibility rules to legacy backups.
 */
export function validateDataFormat(entry: SurfaceBackup, required: boolean) {
  if (!entry.dataFormat) {
    if (required || entry.schemaVersion >= 4) throw new Error('备份缺少数据格式及最低读取版本');
    return;
  }
  const expected = dataFormat(entry.schemaVersion);
  if (
    entry.dataFormat.name !== expected.name ||
    entry.dataFormat.version !== expected.version ||
    entry.dataFormat.minimumReaderVersion !== expected.minimumReaderVersion
  )
    throw new Error('备份数据格式或最低读取版本不相容');
}
/**
 * 用相对路径判断目标是否位于根目录内，allowRoot 控制是否允许根目录本身。
 * EN: Checks containment with relative paths; allowRoot controls whether the root itself is accepted.
 */
export function isWithin(root: string, candidate: string, allowRoot = false) {
  const relative = path.relative(root, candidate);
  return (
    (allowRoot || Boolean(relative)) &&
    relative !== '..' &&
    !relative.startsWith('..' + path.sep) &&
    !path.isAbsolute(relative)
  );
}

/**
 * 解析已存在的真实路径；尚不存在的部分从最近的现有祖先逐层还原。
 * EN: Resolves existing real paths and rebuilds missing suffixes from the nearest existing ancestor.
 */
export function canonicalDestination(destination: string): string {
  if (existsSync(destination)) return realpathSync(destination);
  const parent = path.dirname(destination);
  if (parent === destination) return destination;
  return path.join(canonicalDestination(parent), path.basename(destination));
}

/**
 * 原生入口使用根目录，终端入口使用独立子目录；备份恢复均以此映射避免混用数据库。
 * EN: Maps native data to the root and terminal data to its own subdirectory, preventing backup/restore database mixing.
 */
export function surfaceDirectory(root: string, surface: Surface) {
  return surface === 'native' ? root : path.join(root, 'surfaces', 'terminal');
}

/**
 * 要求维护路径为真实目录；链接或特殊文件立即失败。
 * EN: Requires a real maintenance directory and rejects symlinks/special files.
 */
export function assertDirectory(directory: string) {
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new Error('维护目录不能是链接或特殊文件：' + directory);
}

/**
 * 验证入口目录和数据库是普通文件，并拒绝两个入口通过硬链接指向同一个数据库。
 * EN: Validates regular surface directories/databases and rejects both surfaces pointing to the same hard-linked database.
 */
export function assertSurfacePath(root: string, surface: Surface) {
  if (surface === 'terminal') {
    for (const item of [path.join(root, 'surfaces'), surfaceDirectory(root, surface)])
      if (existsSync(item)) assertDirectory(item);
  }
  const file = path.join(surfaceDirectory(root, surface), 'state.db');
  if (existsSync(file) && (!lstatSync(file).isFile() || lstatSync(file).isSymbolicLink()))
    throw new Error('入口数据库不能是链接或特殊文件');
  const nativeFile = path.join(root, 'state.db'),
    terminalFile = path.join(surfaceDirectory(root, 'terminal'), 'state.db');
  if (existsSync(nativeFile) && existsSync(terminalFile)) {
    const native = statSync(nativeFile, { bigint: true }),
      terminal = statSync(terminalFile, { bigint: true });
    if (native.dev === terminal.dev && native.ino === terminal.ino)
      throw new Error('两个入口不能共用同一个数据库文件');
  }
}

/**
 * 使用 SQLite backup 捕获已提交 WAL 页面，随后转换为独立 DELETE 日志模式数据库。 校验 schema 和完整性只作用于副本；expectedVersion 用于防止备份元数据与实际库版本不符。
 * EN: Uses SQLite backup to capture committed WAL pages, then converts the copy to standalone DELETE journal mode. Schema/integrity checks affect only the copy; expectedVersion prevents declared and actual schema mismatch.
 */
export async function snapshotDatabase(source: string, target: string, expectedVersion?: number) {
  checkDatabaseFiles(source, false);
  /**
   * SQLite备份包含已提交WAL页，不升级或改变来源数据库。
   * EN: SQLite backup includes committed WAL pages without upgrading or changing its source.
   */
  const database = new DatabaseSync(source, { readOnly: true });
  try {
    await backup(database, target);
  } finally {
    database.close();
  }
  const snapshot = new DatabaseSync(target);
  try {
    const mode = snapshot.prepare('PRAGMA journal_mode=DELETE').get() as any;
    if (mode.journal_mode !== 'delete') throw new Error('无法生成独立备份数据库');
  } finally {
    snapshot.close();
  }
  return validateStandaloneDatabase(target, expectedVersion);
}

function checkDatabaseFiles(filename: string, standalone: boolean) {
  if (!lstatSync(filename).isFile()) throw new Error('数据库不能是链接或特殊文件');
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const companion = lstatSync(filename + suffix, { throwIfNoEntry: false });
    if (!companion) continue;
    if (standalone) throw new Error('已绑定的独立数据库备份含有额外的 SQLite 文件：' + filename + suffix);
    if (!companion.isFile()) throw new Error('数据库日志不能是链接或特殊文件：' + filename + suffix);
  }
}

function validateStandaloneDatabase(filename: string, expectedVersion?: number) {
  const validation = new DatabaseSync(filename, { readOnly: true });
  try {
    if (validation.prepare('PRAGMA journal_mode').get()?.journal_mode !== 'delete')
      throw new Error('备份数据库不是独立的 DELETE 模式快照');
    const version = Number((validation.prepare('PRAGMA user_version').get() as any).user_version);
    if (!supportedSchema(version)) throw new Error('备份 schema 不相容');
    if (expectedVersion !== undefined && version !== expectedVersion)
      throw new Error('备份版本与元数据不一致');
    const integrity = validation.prepare('PRAGMA integrity_check').all() as any[];
    if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok')
      throw new Error('备份数据库完整性检查失败');
    return version;
  } finally {
    validation.close();
  }
}

function fileDigest(file: string, buffer: Buffer = Buffer.allocUnsafe(64 * 1024)) {
  const digest = createHash('sha256');
  const descriptor = openSync(file, 'r');
  try {
    let length: number;
    while ((length = readSync(descriptor, buffer, 0, buffer.length, null)) > 0)
      digest.update(buffer.subarray(0, length));
    return digest.digest('hex');
  } finally {
    closeSync(descriptor);
  }
}

/**
 * 复制普通文件并核对复制前后的字节。返回按名称、类型和内容计算的目录摘要。
 * EN: Copy ordinary files, verify their bytes and return a tree digest over names, types and contents.
 */
export function copyDirectory(source: string, target: string, objectTree = false): string {
  const buffer = Buffer.allocUnsafe(64 * 1024);
  function copy(fromDirectory: string, toDirectory: string): string {
    assertDirectory(fromDirectory);
    mkdirSync(toDirectory, { recursive: true });
    assertDirectory(toDirectory);
    const tree = createHash('sha256');
    const names = readdirSync(fromDirectory).sort();
    for (const name of names) {
      const from = path.join(fromDirectory, name),
        to = path.join(toDirectory, name);
      const stat = lstatSync(from);
      if (stat.isSymbolicLink()) throw new Error('备份对象和日志不能包含链接：' + from);
      let digest: string;
      if (stat.isDirectory()) digest = copy(from, to);
      else if (stat.isFile()) {
        digest = fileDigest(from, buffer);
        if (
          objectTree &&
          /^[a-f0-9]{2}[\\/][a-f0-9]{64}$/.test(path.relative(source, from)) &&
          digest !== name
        )
          throw new Error('备份对象内容与引用摘要不一致：' + from);
        copyFileSync(from, to, constants.COPYFILE_EXCL);
        if (fileDigest(to, buffer) !== digest || fileDigest(from, buffer) !== digest)
          throw new Error('备份文件发生变化：' + from);
      } else throw new Error('备份对象和日志不能包含特殊文件：' + from);
      // 按名称排序，分别编码文件与目录，空文件和空目录也有不同的树条目。
      // EN: Sort by name and encode the type so an empty file and directory have distinct tree entries.
      tree.update(JSON.stringify([name, stat.isDirectory() ? 'directory' : 'file', digest]) + '\n');
    }
    for (const directory of [fromDirectory, toDirectory]) {
      const actual = readdirSync(directory).sort();
      if (actual.length !== names.length || actual.some((name, i) => name !== names[i]))
        throw new Error('备份目录内容发生变化：' + directory);
    }
    return tree.digest('hex');
  }
  return copy(source, target);
}

function copyResources(source: string, target: string, expected?: SurfaceBackup) {
  const logs = path.join(source, 'logs');
  const hasLogs = Boolean(lstatSync(logs, { throwIfNoEntry: false }));
  if (!hasLogs && expected?.includes.includes('logs'))
    throw new Error('备份声明包含 logs，但日志目录缺失：' + source);
  if (!hasLogs && lstatSync(path.join(target, 'logs'), { throwIfNoEntry: false }))
    throw new Error('备份目标包含额外的日志目录');
  const objects = copyDirectory(path.join(source, 'objects'), path.join(target, 'objects'), true);
  const logsDigest = hasLogs ? copyDirectory(logs, path.join(target, 'logs')) : null;
  const resourcesSha256 = hash(stable({ objects, logs: logsDigest }));
  if (expected?.resourcesSha256 !== undefined && resourcesSha256 !== expected.resourcesSha256)
    throw new Error('备份对象或日志与清单摘要不一致：' + source);
  return { includes: hasLogs ? ['state.db', 'objects', 'logs'] : ['state.db', 'objects'], resourcesSha256 };
}

function snapshotDigest(filename: string, resourcesSha256: string) {
  return hash(stable({ database: fileDigest(filename), resources: resourcesSha256 }));
}

const validDigest = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

/** 已绑定的文件是由备份程序生成的独立数据库。先核对实际复制的字节，再允许 SQLite 打开副本。
 * EN: A bound backup contains a standalone database. Verify the installed bytes before SQLite opens the copy. */
export function copyBoundSurface(source: string, target: string, expected: SurfaceBackup) {
  if (!expected.snapshotSha256 || !expected.resourcesSha256)
    throw new Error('备份缺少数据库与资源的快照摘要');
  assertDirectory(source);
  mkdirSync(target, { recursive: true });
  assertDirectory(target);
  const from = path.join(source, 'state.db'),
    to = path.join(target, 'state.db');
  checkDatabaseFiles(from, true);
  copyFileSync(from, to, constants.COPYFILE_EXCL);
  const resources = copyResources(source, target, expected);
  checkDatabaseFiles(from, true);
  checkDatabaseFiles(to, true);
  if (snapshotDigest(to, resources.resourcesSha256) !== expected.snapshotSha256)
    throw new Error('备份数据库与资源不属于清单记录的同一快照：' + source);
  return resources;
}

/**
 * 将单入口数据库、对象和日志准备到目标目录。migrate 只升级准备副本，随后再次快照为 独立数据库，并验证交付归档引用；所有入口准备完成前不改写当前运行数据。
 * EN: Prepares one surface's database, objects, and logs in a destination. migrate upgrades only the prepared copy, then resnapshots a standalone database and validates delivery references. Live data is untouched until every surface is prepared.
 */
export async function prepareSurface(
  source: string,
  target: string,
  expected?: number | SurfaceBackup,
  migrate = false,
) {
  const database = path.join(target, 'state.db');
  const entry = typeof expected === 'object' ? expected : undefined;
  let schemaVersion: number, resources: ReturnType<typeof copyResources>;
  if (entry?.snapshotSha256 !== undefined) {
    resources = copyBoundSurface(source, target, entry);
    schemaVersion = validateStandaloneDatabase(database, entry.schemaVersion);
  } else {
    assertDirectory(source);
    mkdirSync(target, { recursive: true });
    assertDirectory(target);
    schemaVersion = await snapshotDatabase(
      path.join(source, 'state.db'),
      database,
      typeof expected === 'number' ? expected : entry?.schemaVersion,
    );
    resources = copyResources(source, target, entry);
  }
  if (migrate) {
    /**
     * 只迁移及验证准备副本，第二入口损坏不能改变第一入口。
     * EN: Migrate and validate only the prepared copy; a bad second surface cannot alter the first.
     */
    const store = new Store(target);
    try {
      const integrity = store.db.prepare('PRAGMA integrity_check').all() as any[];
      if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok')
        throw new Error('恢复数据库完整性检查失败');
    } finally {
      store.close();
    }
    const standalone = path.join(target, 'prepared.db');
    schemaVersion = await snapshotDatabase(path.join(target, 'state.db'), standalone, STORAGE_SCHEMA_VERSION);
    for (const name of ['state.db', 'state.db-wal', 'state.db-shm'])
      rmSync(path.join(target, name), { force: true });
    renameSync(standalone, path.join(target, 'state.db'));
  }
  const archiveValidation = new DatabaseSync(path.join(target, 'state.db'), { readOnly: true });
  try {
    validateDeliveryArchiveObjects(archiveValidation, target);
  } finally {
    archiveValidation.close();
  }
  const result = { schemaVersion, dataFormat: dataFormat(schemaVersion), includes: resources.includes };
  // 迁移会改写数据库和资源。只有原样导出的备份才声明可用于下一次恢复的摘要。
  // EN: Migration can rewrite the database and resources. Publish bindings only for unmodified snapshots.
  return migrate
    ? result
    : {
        ...result,
        resourcesSha256: resources.resourcesSha256,
        snapshotSha256: entry?.snapshotSha256 ?? snapshotDigest(database, resources.resourcesSha256),
      };
}

/**
 * 解析备份封装并核对入口目录和最低读取格式；旧版根备份只认作原生入口，不猜测终端数据。
 * EN: Parses the backup envelope and checks surface directories and minimum format. A legacy root backup is native only; terminal data is not guessed.
 */
export function backupSurfaces(source: string): Partial<Record<Surface, SurfaceBackup>> {
  const filename = path.join(source, 'backup.json');
  const stat = lstatSync(filename);
  if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error('备份清单须为不超过 1 MiB 的普通文件');
  const metadata = JSON.parse(readFileSync(filename, 'utf8'));
  if (!supportedSchema(metadata.schemaVersion)) throw new Error('备份 schema 不相容');
  const modern = metadata.backupFormatVersion !== undefined;
  if (
    modern &&
    (metadata.backupFormatVersion !== 1 ||
      typeof metadata.appVersion !== 'string' ||
      !metadata.appVersion.trim())
  )
    throw new Error('备份封装格式或应用版本无效');
  if (!modern && metadata.schemaVersion >= 4) throw new Error('备份缺少封装格式与应用版本');
  if (metadata.resourceIntegrity !== undefined && metadata.resourceIntegrity !== BACKUP_RESOURCE_INTEGRITY)
    throw new Error('备份资源摘要格式不相容');
  if (
    metadata.snapshotIntegrity !== undefined &&
    (!modern ||
      metadata.snapshotIntegrity !== BACKUP_SNAPSHOT_INTEGRITY ||
      metadata.resourceIntegrity !== BACKUP_RESOURCE_INTEGRITY)
  )
    throw new Error('备份数据库快照摘要格式不相容');
  /**
   * 旧备份仅含原生根目录，不按文件名推断终端备份。
   * EN: Legacy backups have only the native root. Never infer a terminal backup from its filename.
   */
  if (!modern && metadata.surface === undefined && metadata.surfaces === undefined) {
    if (metadata.resourceIntegrity !== undefined) throw new Error('备份缺少入口资源摘要');
    const includes = metadata.includes ?? ['state.db', 'objects'];
    if (!Array.isArray(includes)) throw new Error('备份入口元数据不一致');
    return { native: { path: '.', schemaVersion: metadata.schemaVersion, includes } };
  }
  if (!['native', 'terminal', 'all'].includes(metadata.surface) || !metadata.surfaces)
    throw new Error('备份入口元数据无效');
  const selected: Partial<Record<Surface, SurfaceBackup>> = {};
  for (const [name, value] of Object.entries(metadata.surfaces)) {
    if (!['native', 'terminal'].includes(name)) throw new Error('备份包含未知入口');
    const entry = value as SurfaceBackup;
    const expectedPath = metadata.surface === 'all' && name === 'terminal' ? 'surfaces/terminal' : '.';
    if (
      !entry ||
      entry.path !== expectedPath ||
      !supportedSchema(entry.schemaVersion) ||
      !Array.isArray(entry.includes) ||
      !entry.includes.includes('state.db') ||
      !entry.includes.includes('objects') ||
      ((metadata.resourceIntegrity !== undefined ||
        entry.resourcesSha256 !== undefined ||
        entry.snapshotSha256 !== undefined) &&
        !validDigest(entry.resourcesSha256)) ||
      ((metadata.snapshotIntegrity !== undefined || entry.snapshotSha256 !== undefined) &&
        !validDigest(entry.snapshotSha256)) ||
      (metadata.surface !== 'all' && name !== metadata.surface)
    )
      throw new Error('备份入口元数据不一致');
    validateDataFormat(entry, modern);
    selected[name as Surface] = entry;
  }
  const primary = metadata.surface === 'terminal' ? selected.terminal : selected.native;
  if (!primary || primary.schemaVersion !== metadata.schemaVersion) throw new Error('备份入口不完整');
  return selected;
}

/**
 * 只移除数据目录的 .maintenance-* 直属临时目录，防止计算错误扩大递归删除范围。
 * EN: Removes only direct .maintenance-* temporary children of the data directory, containing recursive cleanup scope.
 */
export function removeStage(stage: string, directory: string) {
  if (
    path.dirname(path.resolve(stage)) !== path.resolve(directory) ||
    !path.basename(stage).startsWith('.maintenance-')
  )
    throw new Error('维护暂存路径越界');
  rmSync(stage, { recursive: true, force: true });
}

type InstallJournal = {
  version: 1 | 2;
  phase: 'installing' | 'committed';
  stage: string;
  archive: string;
  surfaces: Surface[];
  originals: Record<string, boolean>;
};
const journalName = '.maintenance-install.json';

export function discardPreparedStage(stage: string, directory: string) {
  if (!lstatSync(path.join(directory, journalName), { throwIfNoEntry: false }) && existsSync(stage))
    removeStage(stage, directory);
}

const directoryItem = (name: string) => name === 'objects' || name === 'logs';

function hasInstallItem(directory: string, name: string) {
  const file = path.join(directory, name);
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return false;
  if (directoryItem(name) ? !stat.isDirectory() : !stat.isFile())
    throw new Error('安装数据项包含链接或文件类型不符：' + file);
  return true;
}

function restoreArchivedFile(original: string, destination: string) {
  // 独占复制，卷支持时采用写时复制。中断后写现场副本不能改到下一次重试的归档原件。
  // EN: Copy without replacement, using copy-on-write where available. Later live writes must never change the archive.
  const stat = lstatSync(original, { bigint: true });
  copyFileSync(original, destination, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
  const installed = lstatSync(destination, { bigint: true });
  if (
    !installed.isFile() ||
    stat.size !== installed.size ||
    (stat.ino !== 0n && stat.ino === installed.ino && stat.dev === installed.dev) ||
    fileDigest(original) !== fileDigest(destination)
  )
    throw new Error('回滚原件发布后核验失败：' + destination);
  unlinkSync(original);
}
/**
 * 先以私有权限写入并刷新临时日志，再重命名发布完整安装日志；失败保留错误供恢复流程处理。
 * EN: Writes and flushes a private temporary journal before renaming it into place, propagating failures for recovery handling.
 */
function saveJournal(directory: string, journal: InstallJournal) {
  const target = path.join(directory, journalName);
  const temporary = path.join(directory, journal.stage, 'install-journal.tmp');
  writeFileSync(temporary, stable(journal), { flag: 'wx', mode: 0o600, flush: true });
  renameSync(temporary, target);
}

/**
 * 启动和维护在全部读取、安装和数据库使用期间始终持有这些锁。
 * EN: Both startup and maintenance hold these locks through all reads, installation and database use.
 */
export function acquireSurfaceLocks(directory: string) {
  const release = acquireLock(directory);
  try {
    assertDirectory(directory);
    assertSurfacePath(directory, 'native');
    assertSurfacePath(directory, 'terminal');
    const releaseTerminal = acquireLock(surfaceDirectory(directory, 'terminal'));
    return Object.assign(
      () => {
        try {
          releaseTerminal();
        } finally {
          release();
        }
      },
      { token: release.token },
    );
  } catch (error) {
    release();
    throw error;
  }
}

/**
 * 依据持久安装日志完成启动恢复。未提交时先按入口保全需要让位的现场文件，再还原归档原件；已提交时保留新数据并清理暂存。记录或文件类型无效时停止恢复。
 * EN: During rollback, preserve displaced items by surface before restoring archived originals. Committed installs keep the new data. Invalid records or file types stop recovery.
 */
export function recoverPreparedInstall(directory: string) {
  const filename = path.join(directory, journalName);
  const stat = lstatSync(filename, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16384)
    throw new Error('维护恢复记录无效；请保留数据并手动核验');
  const journal = JSON.parse(readFileSync(filename, 'utf8')) as InstallJournal;
  if (
    (journal.version !== 1 && journal.version !== 2) ||
    !['installing', 'committed'].includes(journal.phase) ||
    !/^\.maintenance-[a-zA-Z0-9_-]+$/.test(journal.stage) ||
    journal.archive !== 'before-restore-' + journal.stage ||
    !Array.isArray(journal.surfaces) ||
    !journal.surfaces.length ||
    journal.surfaces.length > 2 ||
    new Set(journal.surfaces).size !== journal.surfaces.length ||
    journal.surfaces.some((surface) => !['native', 'terminal'].includes(surface)) ||
    !journal.originals ||
    typeof journal.originals !== 'object'
  )
    throw new Error('维护恢复路径或入口无效');
  const archive = path.join(directory, 'backups', journal.archive);
  assertDirectory(path.join(directory, 'backups'));
  assertDirectory(archive);
  const tracked = journal.version === 1 ? v1InstallFiles : fileNames;
  for (const surface of journal.surfaces) {
    assertSurfacePath(directory, surface);
    assertSurfacePath(archive, surface);
    const live = surfaceDirectory(directory, surface),
      saved = surfaceDirectory(archive, surface);
    // v1 没有归档回滚日志。回滚时留给原数据库；提交后仍有日志则无法确认归属。
    // EN: v1 left rollback journals beside the original DB. Never replay an unowned journal on a committed replacement.
    if (hasInstallItem(live, 'state.db-journal') && journal.phase === 'committed')
      throw new Error('已提交安装仍有来源不明的 SQLite 回滚日志，请保留数据目录并核验');
    for (const name of tracked) {
      const existed = journal.originals[surface + '/' + name];
      if (typeof existed !== 'boolean') throw new Error('维护恢复原始清单不完整');
      const archived = hasInstallItem(saved, name),
        present = hasInstallItem(live, name);
      if (journal.phase === 'installing' && ((archived && !existed) || (existed && !archived && !present)))
        throw new Error('维护恢复原件与清单不一致：' + name);
    }
  }
  /**
   * 安装未提交时用归档回滚；已提交时只清理日志和暂存目录。
   * EN: Rolls back from archives if uncommitted; after commit, only journal and staging cleanup remain.
   */
  if (journal.phase === 'installing') {
    let preserved: string | undefined;
    for (const surface of journal.surfaces) {
      const live = surfaceDirectory(directory, surface),
        saved = surfaceDirectory(archive, surface);
      for (const name of tracked) {
        const archived = hasInstallItem(saved, name);
        if (!archived && journal.originals[surface + '/' + name]) continue;
        const destination = path.join(live, name),
          original = path.join(saved, name);
        // 旧记录只保存原件的存在性。桌面程序可在重启时创建日志，不能删除现场条目。
        // EN: Legacy journals track existence only. A restarting desktop may create new logs here.
        if (hasInstallItem(live, name)) {
          preserved ??= mkdtempSync(path.join(archive, 'rollback-preserved-'));
          const underSurface = surfaceDirectory(preserved, surface);
          assertDirectory(preserved);
          assertSurfacePath(preserved, surface);
          mkdirSync(underSurface, { recursive: true });
          assertDirectory(underSurface);
          const held = path.join(underSurface, name);
          if (lstatSync(held, { throwIfNoEntry: false })) throw new Error('回滚保全目标已存在：' + held);
          renameSync(destination, held);
        }
        if (archived && !directoryItem(name)) restoreArchivedFile(original, destination);
        else if (archived) {
          if (lstatSync(destination, { throwIfNoEntry: false }))
            throw new Error('回滚目录重新出现：' + destination);
          renameSync(original, destination);
        }
      }
    }
    if (readdirSync(archive).some((name) => name.startsWith('rollback-preserved-')))
      console.warn('回滚现场条目按入口保存在原件归档的 rollback-preserved-* 中：' + archive);
  }
  const stage = path.join(directory, journal.stage);
  if (lstatSync(stage, { throwIfNoEntry: false })) {
    assertDirectory(stage);
    removeStage(stage, directory);
  }
  rmSync(filename);
  return journal.phase;
}

/**
 * 在双方入口锁保护下安装已校验的准备副本。先记录原始存在性并 fsync 日志，再归档旧文件 和移动新文件；只有全部替换完成才提交日志。失败尝试恢复原件，失败的回滚留待下次启动。
 * EN: Installs verified prepared copies while holding both surface locks. Persists original existence and fsyncs the journal before archiving/moving files, committing only after all replacements. Failures attempt rollback; failed rollback remains recoverable on startup.
 */
export function installPrepared(directory: string, stage: string, surfaces: Surface[]) {
  if (path.dirname(stage) !== directory || !/^\.maintenance-[a-zA-Z0-9_-]+$/.test(path.basename(stage)))
    throw new Error('维护安装暂存路径越界');
  if (lstatSync(path.join(directory, journalName), { throwIfNoEntry: false }))
    throw new Error('有尚未恢复的维护操作');
  assertDirectory(stage);
  const backupsDirectory = path.join(directory, 'backups');
  const archive = path.join(backupsDirectory, 'before-restore-' + path.basename(stage));
  const originals: Record<string, boolean> = {};
  const preparedLogs = new Set<Surface>();
  for (const surface of surfaces) {
    assertSurfacePath(directory, surface);
    assertSurfacePath(stage, surface);
    const prepared = surfaceDirectory(stage, surface);
    checkDatabaseFiles(path.join(prepared, 'state.db'), true);
    assertDirectory(path.join(prepared, 'objects'));
    if (hasInstallItem(prepared, 'logs')) preparedLogs.add(surface);
    for (const name of fileNames) {
      originals[surface + '/' + name] = hasInstallItem(surfaceDirectory(directory, surface), name);
    }
  }
  mkdirSync(backupsDirectory, { recursive: true });
  assertDirectory(backupsDirectory);
  mkdirSync(archive);
  const journal: InstallJournal = {
    version: 2,
    phase: 'installing',
    stage: path.basename(stage),
    archive: path.basename(archive),
    surfaces,
    originals,
  };
  /**
   * 先持久化恢复日志，再移动任何原文件，保证中断后可恢复。
   * EN: Persist the recovery journal before moving any original file so interruption remains recoverable.
   */
  saveJournal(directory, journal);
  try {
    for (const surface of surfaces) {
      const destination = surfaceDirectory(directory, surface);
      const archived = surfaceDirectory(archive, surface);
      mkdirSync(destination, { recursive: true });
      mkdirSync(archived, { recursive: true });
      for (const name of fileNames)
        if (originals[surface + '/' + name])
          renameSync(path.join(destination, name), path.join(archived, name));
    }
    for (const surface of surfaces) {
      const prepared = surfaceDirectory(stage, surface);
      const destination = surfaceDirectory(directory, surface);
      const names = preparedLogs.has(surface) ? ['state.db', 'objects', 'logs'] : ['state.db', 'objects'];
      for (const name of names) renameSync(path.join(prepared, name), path.join(destination, name));
    }
    writeFileSync(path.join(archive, 'archive.json'), stable({ createdAt: now(), surfaces }), {
      flush: true,
    });
    saveJournal(directory, { ...journal, phase: 'committed' });
    rmSync(path.join(directory, journalName));
    return archive;
  } catch (error) {
    try {
      if (recoverPreparedInstall(directory) === 'committed') return archive;
    } catch (rollbackError) {
      throw new Error('维护恢复尚未收尾；下次启动将重试，请保留原件归档 ' + archive, {
        cause: rollbackError,
      });
    }
    throw error;
  }
}
