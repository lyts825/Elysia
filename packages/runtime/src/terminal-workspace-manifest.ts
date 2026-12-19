/** 创建终端工作区快照与同步复核共用的清单、文件范围和大小限制。 */
import { createHash } from 'node:crypto';
import {
  closeSync,
  createReadStream,
  lstatSync,
  openSync,
  readSync,
  readdirSync,
  promises as fs,
} from 'node:fs';
import path from 'node:path';
import { invariant } from '../../contracts/src/index.js';

const excludedDirectories = new Set([
  '.git',
  'node_modules',
  '.elysia-runtime',
  '.local-qa',
  '.local-tests',
  '.tmp',
  '.cache',
  '__pycache__',
]);
/**
 * 排除本地.env凭据文件，但保留可作为项目说明的.env.example模板。
 * EN: Excludes local .env credential files while retaining .env.example templates as project inputs.
 */
const excludedFile = (name: string) =>
  name === '.env' || (name.startsWith('.env.') && name !== '.env.example');
const SNAPSHOT_FILES = 5000,
  SNAPSHOT_BYTES = 256 * 1024 * 1024;
type ManifestFile = { path: string; size: number; hash: string };
type WorkspaceManifest = {
  version: 1;
  excludedDirectories: string[];
  excludesLocalEnvironment: true;
  files: ManifestFile[];
};
/**
 * 按英文路径序形成稳定文件清单，并记录排除规则，供复制前后和验收阶段复核同一业务字节集合。
 * EN: Builds a stable path-sorted manifest with exclusion rules, allowing copies and acceptance to verify the same set of business bytes.
 */
const manifest = (files: ManifestFile[]): WorkspaceManifest => ({
  version: 1,
  excludedDirectories: [...excludedDirectories].sort(),
  excludesLocalEnvironment: true,
  files: files.sort((a, b) => a.path.localeCompare(b.path, 'en')),
});
/**
 * 以相对路径判断目录包含关系，拒绝绝对回退或父目录逃逸，不依赖容易误判的字符串前缀。
 * EN: Checks containment using relative paths, rejecting absolute fallbacks and parent traversal rather than relying on ambiguous string prefixes.
 */
export const contained = (root: string, filename: string) => {
  const relative = path.relative(root, filename);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
};
/**
 * 对业务文件生成稳定摘要清单，排除凭据和内部目录并拒绝符号链接。 读取前后比较文件身份和时间，变化时拒绝生成证据；清单总量受文件数和字节上限约束。
 * EN: Builds a stable digest manifest of business files, excluding credentials and internal directories and rejecting symlinks. File identity and timestamps are compared around reads; detected changes reject evidence. File count and total bytes are bounded.
 */
export async function workspaceManifest(directory: string, signal: AbortSignal): Promise<WorkspaceManifest> {
  const root = await fs.realpath(directory),
    files: ManifestFile[] = [];
  let bytes = 0,
    entries = 0;
  /**
   * 异步递归核验工作区目录和普通文件，按上限读取并计算摘要；链接、特殊文件或读取期间变化会拒绝清单。
   * EN: Asynchronously traverses workspace directories and regular files, hashing within bounds; symlinks, special files, or detected read-time changes reject the manifest.
   */
  const visit = async (folder: string) => {
    for (const entry of (await fs.readdir(folder, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name, 'en'),
    )) {
      signal.throwIfAborted();
      if (excludedDirectories.has(entry.name) || excludedFile(entry.name)) continue;
      invariant(++entries <= 10000, 'TERMINAL_SNAPSHOT_LIMIT', '初始资料或工作区目录过多，请缩小项目范围');
      const filename = path.join(folder, entry.name),
        before = await fs.lstat(filename);
      invariant(
        !before.isSymbolicLink() && contained(root, await fs.realpath(filename)),
        'TERMINAL_SNAPSHOT_LINK',
        'Agent 终端快照不支持符号链接，请移除链接或使用 API 执行',
      );
      if (before.isDirectory()) {
        await visit(filename);
        continue;
      }
      invariant(before.isFile(), 'TERMINAL_SNAPSHOT_FILE', 'Agent 终端快照仅支持普通文件和目录');
      bytes += before.size;
      invariant(
        files.length < SNAPSHOT_FILES && bytes <= SNAPSHOT_BYTES,
        'TERMINAL_SNAPSHOT_LIMIT',
        'Agent 终端资料上限为 5000 文件、256 MiB，请缩小项目范围',
      );
      const digest = createHash('sha256');
      for await (const chunk of createReadStream(filename, { highWaterMark: 65536, signal }))
        digest.update(chunk);
      const after = await fs.lstat(filename);
      invariant(
        before.size === after.size &&
          before.mtimeMs === after.mtimeMs &&
          before.ctimeMs === after.ctimeMs &&
          before.ino === after.ino,
        'TERMINAL_SNAPSHOT_CHANGED',
        '项目文件正在变化，请等待保存完成后重试',
      );
      files.push({
        path: path.relative(root, filename).split(path.sep).join('/'),
        size: before.size,
        hash: digest.digest('hex'),
      });
    }
  };
  await visit(root);
  return manifest(files);
}
/**
 * 同步验收阶段的文件清单核验，复用异步快照的忽略项/上限，保证最终事务内再次确认字节。
 * EN: Synchronously verifies the file manifest during acceptance using the same exclusions and limits as asynchronous snapshots, checking bytes again inside the final transaction.
 */
export function workspaceManifestSync(directory: string): WorkspaceManifest {
  const files: ManifestFile[] = [];
  let bytes = 0,
    entries = 0;
  /**
   * 同步执行验收所需的完整清单遍历，以相同排除规则和大小上限在最终事务中再次核对工作区。
   * EN: Performs the complete synchronous acceptance scan with the same exclusions and size limits, rechecking the workspace inside the final transaction.
   */
  const visit = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name, 'en'),
    )) {
      if (excludedDirectories.has(entry.name) || excludedFile(entry.name)) continue;
      invariant(++entries <= 10000, 'TERMINAL_SNAPSHOT_LIMIT', '工作区目录过多，请缩小项目范围');
      const filename = path.join(folder, entry.name),
        before = lstatSync(filename);
      invariant(!before.isSymbolicLink(), 'TERMINAL_SNAPSHOT_LINK', '验收工作区包含符号链接，请使用实际文件');
      if (before.isDirectory()) {
        visit(filename);
        continue;
      }
      invariant(before.isFile(), 'TERMINAL_SNAPSHOT_FILE', '验收工作区包含非普通文件');
      bytes += before.size;
      invariant(
        files.length < SNAPSHOT_FILES && bytes <= SNAPSHOT_BYTES,
        'TERMINAL_SNAPSHOT_LIMIT',
        'Agent 终端资料上限为 5000 文件、256 MiB，请缩小项目范围',
      );
      const descriptor = openSync(filename, 'r'),
        digest = createHash('sha256'),
        buffer = Buffer.allocUnsafe(65536);
      try {
        let length: number;
        while ((length = readSync(descriptor, buffer, 0, buffer.length, null)) > 0)
          digest.update(buffer.subarray(0, length));
      } finally {
        closeSync(descriptor);
      }
      const after = lstatSync(filename);
      invariant(
        before.size === after.size &&
          before.mtimeMs === after.mtimeMs &&
          before.ctimeMs === after.ctimeMs &&
          before.ino === after.ino,
        'TERMINAL_SNAPSHOT_CHANGED',
        '工作区正在变化，请等待保存完成后重试',
      );
      files.push({
        path: path.relative(directory, filename).split(path.sep).join('/'),
        size: before.size,
        hash: digest.digest('hex'),
      });
    }
  };
  visit(directory);
  return manifest(files);
}
