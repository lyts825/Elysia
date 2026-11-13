/**
 * 管理项目交付包的临时作业。仅使用能证明归属的普通目录、标记和文件。
 * EN: Manage temporary delivery jobs using verified ordinary directories, markers and files.
 */
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  promises as fs,
  lstatSync,
  realpathSync,
  mkdtempSync,
  writeFileSync,
  openSync,
  fstatSync,
  closeSync,
  unlinkSync,
  rmdirSync,
  type BigIntStats,
} from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { AppError } from '../../../packages/contracts/src/index.js';
import { hash } from '../../../packages/storage/src/index.js';

const rootSchema = z
  .object({
    version: z.literal(1),
    service: z.literal('elysia-project-delivery-bundle'),
    storeHash: z.string().regex(/^[a-f0-9]{64}$/),
    owner: z.string().uuid(),
  })
  .strict();
const markerSchema = rootSchema
  .extend({
    jobId: z.string().uuid(),
    instanceId: z.string().uuid(),
    pid: z.number().int().positive(),
    projectId: z.string().uuid(),
    manifestId: z.string().uuid(),
    manifestHash: z.string().regex(/^[a-f0-9]{64}$/),
    sessionHash: z.string().regex(/^[a-f0-9]{64}$/),
    directoryId: z
      .string()
      .regex(/^\d+:\d+$/)
      .optional(),
  })
  .strict();
type Marker = z.infer<typeof markerSchema>;
type Owner = z.infer<typeof rootSchema>;
type Entry = { file: string; directory: boolean; id: string };
type OwnedRoot = { entry: Entry; record: Entry; owner: Owner };
type LiveJob = { record: Entry; zip?: Entry; proof?: Entry };
const zipOwnerSchema = z
  .object({
    owner: z.string().uuid(),
    jobId: z.string().uuid(),
    instanceId: z.string().uuid(),
    directoryId: z.string().regex(/^\d+:\d+$/),
    markerId: z.string().regex(/^\d+:\d+$/),
    zipId: z.string().regex(/^\d+:\d+$/),
  })
  .strict();
const fallbackPrefix = '.delivery-bundle-jobs-v2-';
const buildingPrefix = '.delivery-bundle-building-';
const run = promisify(execFile);
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const overflowName = new RegExp(
  '^' + fallbackPrefix.replaceAll('.', '\\.') + '(' + uuid + ')-[A-Za-z0-9]{6}$',
);
const jobName = new RegExp('^job-(' + uuid + ')-(' + uuid + ')(?:-([A-Za-z0-9]{6}))?$');
const fixedRoots = 8,
  storeScanLimit = 128,
  jobScanLimit = 256;
const samePath = (a: string, b: string) =>
  process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
const fileId = (stat: BigIntStats) => stat.dev + ':' + stat.ino;
const unavailable = () =>
  new AppError(
    'PROJECT_BUNDLE_STORAGE',
    '文件包临时目录无法安全使用，请重试或重新启动本机服务',
    true,
    null,
    503,
  );

function temporaryDirectory(parent: string, prefix: string) {
  // Windows 的 mkdtemp 需要扩展路径处理长目录；后续归属核对继续使用原物理路径格式。
  // EN: Windows mkdtemp needs an extended path for long names; retain the canonical parent for ownership checks.
  const created = mkdtempSync(path.toNamespacedPath(path.join(parent, prefix)));
  return path.join(parent, path.basename(created));
}

async function snapshot(file: string, directory: boolean): Promise<Entry> {
  const stat = await fs.lstat(file, { bigint: true });
  if (
    !(directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1n) ||
    !samePath(await fs.realpath(file), file)
  )
    throw unavailable();
  return { file, directory, id: fileId(stat) };
}

/** 紧靠命名空间变更再次核对所有祖先、文件标识和链接数。
 * EN: Recheck the pinned ancestors, file identity and link count immediately before namespace mutations.
 */
function guard(...entries: Entry[]) {
  for (const { file, directory, id } of entries) {
    const stat = lstatSync(file, { bigint: true });
    if (
      fileId(stat) !== id ||
      !(directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1n) ||
      !samePath(realpathSync(file), file)
    )
      throw unavailable();
  }
}

function writeRecord(file: string, value: object, ...parents: Entry[]) {
  guard(...parents);
  const fd = openSync(file, 'wx', 0o600);
  try {
    const record: Entry = { file, directory: false, id: fileId(fstatSync(fd, { bigint: true })) };
    guard(...parents, record);
    writeFileSync(fd, JSON.stringify(value));
    guard(...parents, record);
    return record;
  } finally {
    closeSync(fd);
  }
}

async function json(file: string) {
  const record = await snapshot(file, false);
  const handle = await fs.open(file, 'r');
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile() || fileId(stat) !== record.id || stat.nlink !== 1n || stat.size > 8192n)
      throw unavailable();
    const buffer = Buffer.alloc(8193);
    let used = 0;
    while (used < buffer.length) {
      const { bytesRead } = await handle.read(buffer, used, buffer.length - used);
      if (!bytesRead) break;
      used += bytesRead;
    }
    if (used > 8192) throw unavailable();
    guard(record);
    return { record, value: JSON.parse(buffer.toString('utf8', 0, used)) };
  } finally {
    await handle.close();
  }
}

// 提前关闭目录流；遇到无界的陌生内容不分配整份目录清单。
// EN: Close the directory cursor at the budget instead of materializing arbitrary directory contents.
async function* children(directory: string, limit: number) {
  const cursor = await fs.opendir(directory, { bufferSize: 16 });
  try {
    for (let count = 0; count < limit; count++) {
      const entry = await cursor.read();
      if (!entry) break;
      yield entry;
    }
  } finally {
    await cursor.close();
  }
}

export class BundleJobStorage {
  readonly instanceId = randomUUID();
  readonly ready: Promise<void>;
  private store!: Entry;
  private root!: OwnedRoot;
  private canPublishDirectory = process.platform === 'win32' && Boolean(process.env.SystemRoot);
  constructor(private storeDirectory: string) {
    this.ready = this.initialize();
    void this.ready.catch(() => {});
  }

  private async readRoot(
    directory: string,
    storeHash: string,
    ownerId?: string,
  ): Promise<OwnedRoot | undefined> {
    try {
      guard(this.store);
      const entry = await snapshot(directory, true);
      const { record, value } = await json(path.join(directory, 'owner.json'));
      const owner = rootSchema.parse(value);
      guard(this.store, entry, record);
      if (owner.storeHash === storeHash && (!ownerId || owner.owner === ownerId))
        return { entry, record, owner };
    } catch {
      /* 缺失、替换、共享或未登记的根保留原样。 */
    }
  }

  private signature(directory: string) {
    return hash('elysia-delivery-root-v2\0' + this.store.file + '\0' + path.basename(directory));
  }

  /** 全部标记先写入操作系统独占分配的私有目录。固定目标永远不补写 owner。 */
  private async privateRoot(prefix: string, targetHash?: string) {
    guard(this.store);
    const ownerId = randomUUID();
    const directory = temporaryDirectory(this.store.file, prefix + ownerId + '-');
    const entry: Entry = {
      file: directory,
      directory: true,
      id: fileId(lstatSync(directory, { bigint: true })),
    };
    guard(this.store, entry);
    for await (const _ of children(directory, 1)) throw unavailable();
    guard(this.store, entry);
    const storeHash = targetHash ?? this.signature(directory);
    const owner: Owner = { version: 1, service: 'elysia-project-delivery-bundle', storeHash, owner: ownerId };
    const record = writeRecord(path.join(directory, 'owner.json'), owner, this.store, entry);
    guard(this.store, entry);
    const verified = await this.readRoot(directory, storeHash, ownerId);
    if (!verified || verified.entry.id !== entry.id || verified.record.id !== record.id) throw unavailable();
    return verified;
  }

  private async newRoot(directory: string, storeHash: string, kind: 'v1' | 'v2') {
    guard(this.store);
    if (!this.canPublishDirectory || lstatSync(directory, { throwIfNoEntry: false })) return;
    const stage = await this.privateRoot(buildingPrefix + kind + '-', storeHash);
    try {
      guard(this.store, stage.entry, stage.record);
      for await (const leaf of children(stage.entry.file, 2))
        if (leaf.name !== 'owner.json') throw unavailable();
      guard(this.store, stage.entry, stage.record);
      const powershell = path.join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe');
      // Directory.Move 拒绝已有目标（包括空目录与普通文件）。不支持时直接使用私有唯一根。
      // EN: Two-argument Directory.Move never replaces an existing target. Other hosts use a private root directly.
      await run(
        powershell,
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          "$ErrorActionPreference='Stop';[IO.Directory]::Move($env:ELYSIA_JOB_FROM,$env:ELYSIA_JOB_TO)",
        ],
        {
          env: { ...process.env, ELYSIA_JOB_FROM: stage.entry.file, ELYSIA_JOB_TO: directory },
          windowsHide: true,
          timeout: 3000,
          maxBuffer: 16384,
        },
      );
      const published = await this.readRoot(directory, storeHash, stage.owner.owner);
      if (!published || published.entry.id !== stage.entry.id || published.record.id !== stage.record.id)
        throw unavailable();
      return published;
    } catch {
      guard(this.store);
      if (!lstatSync(directory, { throwIfNoEntry: false })) this.canPublishDirectory = false;
    } finally {
      if (lstatSync(stage.entry.file, { throwIfNoEntry: false })) {
        guard(this.store, stage.entry, stage.record);
        for await (const leaf of children(stage.entry.file, 2))
          if (leaf.name !== 'owner.json') throw unavailable();
        guard(this.store, stage.entry, stage.record);
        unlinkSync(stage.record.file);
        guard(this.store, stage.entry);
        rmdirSync(stage.entry.file);
      }
    }
  }

  private async legacyRoot(storeHash: string) {
    const directory = path.join(this.store.file, '.delivery-bundle-jobs-v1');
    const created = await this.newRoot(directory, storeHash, 'v1').catch(() => undefined);
    if (created) return created;
    try {
      await snapshot(directory, true);
    } catch {
      return;
    }
    // 给占得 v1 的并发旧实例一个短窗口完成标记；本实例始终不补写既有目录。
    for (let attempt = 0; attempt < 10; attempt++) {
      const root = await this.readRoot(directory, storeHash);
      if (root) return root;
      if (attempt < 9) await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  private async fallbackRoots() {
    const roots: OwnedRoot[] = [],
      fixed: string[] = [];
    // 备用标记还绑定具体命名空间，复制其他槽或其他数据目录的标记不能取得归属。
    for (let slot = 0; slot < fixedRoots; slot++) {
      const directory = path.join(this.store.file, fallbackPrefix + slot);
      fixed.push(directory);
      const root = await this.readRoot(directory, this.signature(directory));
      if (root) roots.push(root);
    }
    if (roots.length) return roots;
    // 固定槽全被占用时，只检查有限个直属条目；任何数量的未知旧根都不能耗尽 UUID 退路。
    // EN: Inspect bounded direct entries. Occupied or incomplete slots cannot exhaust the unique-root fallback.
    guard(this.store);
    for await (const entry of children(this.store.file, storeScanLimit)) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const match = overflowName.exec(entry.name);
      if (!match) continue;
      const directory = path.join(this.store.file, entry.name);
      const root = await this.readRoot(directory, this.signature(directory), match[1]);
      if (root) roots.push(root);
    }
    if (roots.length) return roots;
    for (const directory of fixed) {
      const expected = this.signature(directory);
      const root =
        (await this.newRoot(directory, expected, 'v2').catch(() => undefined)) ??
        (await this.readRoot(directory, expected));
      if (root) return [root];
    }
    return [await this.privateRoot(fallbackPrefix)];
  }

  private async initialize() {
    try {
      // Store 通常传入其已解析的物理路径。拒绝调用方的父级被重定向到另一个数据目录。
      this.store = await snapshot(path.resolve(this.storeDirectory), true);
      const legacy = await this.legacyRoot(hash(this.store.file));
      const roots = legacy ? [legacy] : await this.fallbackRoots();
      let remaining = jobScanLimit;
      for (const root of roots) {
        try {
          guard(this.store, root.entry, root.record);
          if (remaining > 0) remaining -= await this.recover(root, remaining);
          this.root ??= root;
        } catch {
          /* 其他同时变动的根不影响已核验的根。 */
        }
      }
      if (!this.root) throw unavailable();
    } catch {
      throw unavailable();
    }
  }

  /** 确认可用根的原始目录/标记仍在原处，只有已退出 PID 的已登记作业才进入清理。
   * EN: Visit bounded entries and reclaim only proven jobs whose process is gone.
   */
  private async recover(root: OwnedRoot, limit: number) {
    let count = 0;
    for await (const dirent of children(root.entry.file, limit)) {
      count++;
      if (!dirent.isDirectory() || !jobName.test(dirent.name)) continue;
      try {
        const directory = path.join(root.entry.file, dirent.name);
        const job = await this.owned(root, directory);
        try {
          process.kill(job.marker.pid, 0);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ESRCH')
            await this.remove(root, directory, job.marker, job.entry, job.record);
        }
      } catch {
        /* 未知、链接、PID 复用、权限错误及活跃作业全部保留。 */
      }
    }
    return count;
  }

  private async rootValid(root: OwnedRoot) {
    guard(this.store, root.entry, root.record);
    const { record, value } = await json(root.record.file);
    if (
      record.id !== root.record.id ||
      JSON.stringify(rootSchema.parse(value)) !== JSON.stringify(root.owner)
    )
      throw unavailable();
    guard(this.store, root.entry, root.record);
  }

  private async owned(root: OwnedRoot, directory: string) {
    await this.rootValid(root);
    if (!samePath(path.dirname(path.resolve(directory)), root.entry.file)) throw unavailable();
    const entry = await snapshot(directory, true);
    const { record, value } = await json(path.join(directory, 'job.json'));
    const marker = markerSchema.parse(value);
    const name = jobName.exec(path.basename(directory));
    if (
      marker.owner !== root.owner.owner ||
      marker.storeHash !== root.owner.storeHash ||
      name?.[1] !== marker.jobId ||
      name[2] !== marker.instanceId ||
      (name[3] ? marker.directoryId !== entry.id : marker.directoryId !== undefined)
    )
      throw unavailable();
    let zip: Entry | undefined, proof: Entry | undefined, zipId: string | undefined;
    for await (const leaf of children(directory, 4)) {
      if (leaf.name === 'job.json') continue;
      if (leaf.name === 'zip-owner.json') {
        const certificate = await json(path.join(directory, leaf.name));
        const value = zipOwnerSchema.parse(certificate.value);
        if (
          value.owner !== marker.owner ||
          value.jobId !== marker.jobId ||
          value.instanceId !== marker.instanceId ||
          value.directoryId !== entry.id ||
          value.markerId !== record.id
        )
          throw unavailable();
        proof = certificate.record;
        zipId = value.zipId;
        continue;
      }
      if (leaf.name !== 'delivery.zip') throw unavailable();
      zip = await snapshot(path.join(directory, leaf.name), false);
    }
    // 旧作业缺少 ZIP 的独占创建凭证；保留同名内容，不从现有路径倒推归属。
    if (zip && zip.id !== zipId) throw unavailable();
    guard(this.store, root.entry, root.record, entry, record);
    return { entry, record, marker, zip, proof };
  }

  private async remove(
    root: OwnedRoot,
    directory: string,
    expected: Marker,
    original: Entry,
    originalRecord: Entry,
    live?: LiveJob,
  ) {
    const job = await this.owned(root, directory);
    if (
      job.entry.id !== original.id ||
      job.record.id !== originalRecord.id ||
      (Object.keys(job.marker) as (keyof Marker)[]).some((key) => job.marker[key] !== expected[key])
    )
      throw unavailable();
    if (live && ((job.zip && job.zip.id !== live.zip?.id) || job.proof?.id !== live.proof?.id))
      throw unavailable();
    // 只删除本次再次打开并确认过的两个普通文件；同步复核和删除之间不让出事件循环。
    // EN: Recheck the pinned path chain for each mutation; perform no asynchronous work between proof and unlink.
    const parents = [this.store, root.entry, root.record, job.entry];
    if (job.zip) {
      guard(...parents, job.record, job.proof!, job.zip);
      unlinkSync(job.zip.file);
    }
    if (job.proof) {
      guard(...parents, job.record, job.proof);
      unlinkSync(job.proof.file);
    }
    guard(...parents, job.record);
    unlinkSync(job.record.file);
    guard(...parents);
    rmdirSync(directory);
  }

  private async openZip(root: OwnedRoot, original: Entry, live: LiveJob, marker: Marker) {
    const record = live.record;
    await this.rootValid(root);
    guard(this.store, root.entry, root.record, original, record);
    const file = path.join(original.file, 'delivery.zip'),
      certificate = path.join(original.file, 'zip-owner.json');
    if (lstatSync(certificate, { throwIfNoEntry: false })) throw unavailable();
    const handle = await fs.open(file, 'wx+', 0o600);
    try {
      const stat = await handle.stat({ bigint: true });
      if (!stat.isFile() || stat.ino === 0n || stat.nlink !== 1n) throw unavailable();
      const zip: Entry = { file, directory: false, id: fileId(stat) };
      guard(this.store, root.entry, root.record, original, record, zip);
      const proof = writeRecord(
        certificate,
        {
          owner: marker.owner,
          jobId: marker.jobId,
          instanceId: marker.instanceId,
          directoryId: original.id,
          markerId: record.id,
          zipId: zip.id,
        },
        this.store,
        root.entry,
        root.record,
        original,
        record,
        zip,
      );
      guard(this.store, root.entry, root.record, original, record, zip, proof);
      live.zip = zip;
      live.proof = proof;
      return handle;
    } catch (error) {
      await handle.close();
      throw error;
    }
  }

  async create(binding: Pick<Marker, 'jobId' | 'projectId' | 'manifestId' | 'manifestHash' | 'sessionHash'>) {
    await this.ready;
    const root = this.root;
    await this.rootValid(root);
    const marker = markerSchema.parse({
      ...root.owner,
      ...binding,
      instanceId: this.instanceId,
      pid: process.pid,
    });
    guard(this.store, root.entry, root.record);
    const directory = temporaryDirectory(
      root.entry.file,
      'job-' + marker.jobId + '-' + marker.instanceId + '-',
    );
    const original: Entry = {
      file: directory,
      directory: true,
      id: fileId(lstatSync(directory, { bigint: true })),
    };
    guard(this.store, root.entry, root.record, original);
    marker.directoryId = original.id;
    const markerFile = path.join(directory, 'job.json');
    const live: LiveJob = {
      record: writeRecord(markerFile, marker, this.store, root.entry, root.record, original),
    };
    guard(this.store, root.entry, root.record, original);
    return {
      filename: path.join(directory, 'delivery.zip'),
      openZip: () => this.openZip(root, original, live, marker),
      dispose: () => this.remove(root, directory, marker, original, live.record, live),
    };
  }
}
