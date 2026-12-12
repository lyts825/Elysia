/**
 * 在同卷暂存 Windows 程序、ZIP 和摘要，允许多个发布者安全接续同一份已核验内容。
 * EN: Stage a Windows release on the output volume and resume the same verified publication across processes.
 */
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const require = createRequire(import.meta.url);
const { sha256File } = require('../apps/desktop/file-hash.cjs');
const { verifyDistribution } = require('../apps/desktop/packaged.cjs');
const { treeEntries } = require('./build-tree.cjs');
const hashPattern = /^[a-f0-9]{64}$/;
const tokenPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const entry = (file) => fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
const fileId = (stat) => stat.dev + '/' + stat.ino;
const receiptLimit = 8192;
const powershell = () => path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
const zipVerifier = fileURLToPath(new URL('./verify-windows-archive.ps1', import.meta.url));

function plain(file, directory = false) {
  const stat = entry(file);
  if (!stat || !(directory ? stat.isDirectory() : stat.isFile()) || fs.realpathSync(file) !== file)
    throw new Error('发行路径不是预期的普通文件或目录：' + file);
  return stat;
}

function smallFile(file, limit, privateFile = false) {
  const stat = plain(file);
  if (stat.size > BigInt(limit) || (privateFile && stat.nlink !== 1n))
    throw new Error('发行记录超限或与其他文件共享：' + file);
  const fd = fs.openSync(file, 'r');
  try {
    if (fileId(fs.fstatSync(fd, { bigint: true })) !== fileId(stat))
      throw new Error('发行文件在读取时发生了替换：' + file);
    const buffer = Buffer.alloc(limit + 1);
    let count = 0;
    while (count < buffer.length) {
      const n = fs.readSync(fd, buffer, count, buffer.length - count, null);
      if (!n) break;
      count += n;
    }
    if (count > limit) throw new Error('发行记录超限：' + file);
    return buffer.subarray(0, count);
  } finally {
    fs.closeSync(fd);
  }
}

function exclusiveMove(source, target, directory) {
  // Windows 上 Node 的 rename 可以替换普通文件。双参数 .NET Move 让内核拒绝已有目标。
  // EN: The two-argument .NET moves refuse an existing target; Node rename may replace regular files.
  const method = directory ? 'Directory' : 'File';
  const command =
    "$ErrorActionPreference='Stop'\n[IO." + method + ']::Move($env:ELYSIA_MOVE_FROM,$env:ELYSIA_MOVE_TO)';
  const result = spawnSync(powershell(), ['-NoProfile', '-NonInteractive', '-Command', command], {
    env: { ...process.env, ELYSIA_MOVE_FROM: source, ELYSIA_MOVE_TO: target },
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.error || result.status !== 0)
    throw result.error || new Error('发行移动失败：' + result.stderr.trim());
}

function trustedProgram(directory, identity, trustedFiles, archive) {
  const app = path.join(directory, 'resources/app');
  plain(directory, true);
  plain(path.join(directory, 'resources'), true);
  plain(app, true);
  const file = path.join(app, 'distribution.json');
  plain(file);
  // 校验器来自当前源码；恢复目录只作为数据读取。
  // EN: The workspace verifier reads a recovered program strictly as data.
  const manifest = verifyDistribution(app, true);
  const fields = [
    'version',
    'platform',
    'arch',
    'nodeVersion',
    'electronVersion',
    'lockHash',
    'buildDigest',
    'sourceCommit',
    'sourceTreeDirty',
  ];
  const verification = manifest.verification;
  if (
    fields.some((key) => manifest[key] !== identity[key]) ||
    !Array.isArray(manifest.dependencies) ||
    verification?.version !== identity.version ||
    verification?.status !== 'passed' ||
    verification?.scope !== 'windows-release' ||
    ['sourceDigest', 'manifestHash', 'planDigest'].some((key) => verification[key] !== identity[key]) ||
    [...trustedFiles].some(([relative, sha256]) => manifest.files[relative]?.sha256 !== sha256)
  )
    throw new Error('程序分发清单与当前源码、运行时或已通过的 Windows 验收身份不匹配');
  const bytes = smallFile(file, 4 * 1024 * 1024);
  if (!isDeepStrictEqual(JSON.parse(bytes), manifest)) throw new Error('发行清单在核验期间发生变化');
  const sha256 = digest(bytes);
  let archivePlan;
  if (archive) {
    const directories = [''];
    for (const { relative, stat } of treeEntries(directory, fs.readdirSync(directory)))
      if (stat.isDirectory()) directories.push(relative);
    const files = Object.entries(manifest.files).map(([relative, value]) => ({
      path: relative,
      bytes: value.bytes,
      sha256: value.sha256,
    }));
    files.push({ path: 'resources/app/distribution.json', bytes: bytes.length, sha256 });
    archivePlan = JSON.stringify({ directories, files });
  }
  return { manifest, sha256, archivePlan };
}

function archiveCommand(args) {
  const tar = path.join(process.env.SystemRoot, 'System32/tar.exe');
  const result = spawnSync(tar, args, { windowsHide: true });
  if (result.error || result.status !== 0)
    throw result.error || new Error('发行归档失败：' + result.stderr.toString().trim());
}

function verifyArchive(file, name, plan) {
  const result = spawnSync(powershell(), ['-NoProfile', '-NonInteractive', '-File', zipVerifier], {
    env: { ...process.env, ELYSIA_ZIP_FILE: file, ELYSIA_ZIP_ROOT: name },
    input: plan,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.error || result.status !== 0)
    throw result.error || new Error('ZIP 内容与已核验程序不匹配：' + result.stderr.trim());
}

// 同一收据中的每项只能位于私有来源或公开目标之一；二者同时存在时绝不按内容认领。
function partRoot(journal, output, leaf) {
  const source = path.join(journal, leaf),
    target = path.join(output, leaf);
  if (entry(target)) {
    if (entry(source)) throw new Error('分发目标已存在，拒绝覆盖：' + target);
    return output;
  }
  if (entry(source)) return journal;
  if (entry(target)) return output; // Another publisher moved it between our two observations.
  throw new Error('发行记录指向的产物缺失：' + leaf);
}

function verifyPartAtCurrentPath(journal, output, leaf, inspect) {
  const location = partRoot(journal, output, leaf);
  try {
    return inspect(path.join(location, leaf));
  } catch (error) {
    if (location !== journal || partRoot(journal, output, leaf) !== output) throw error;
    return inspect(path.join(output, leaf));
  }
}

export function publishWindows({ output, archive, identity, trustedFiles, buildProgram, recheck }) {
  if (process.platform !== 'win32' || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(identity.version))
    throw new Error('Windows 发行平台或版本无效');
  fs.mkdirSync(output, { recursive: true });
  output = fs.realpathSync(output);
  const name = 'Elysia-' + identity.version + '-win-x64';
  const zip = name + '.zip',
    checksum = zip + '.sha256';
  const all = [zip, checksum, name],
    parts = archive ? all : [name];
  const journal = path.join(output, '.publish-' + name);
  const ownerFile = 'owner.txt',
    recordFile = 'publication.json';
  const identityHash = digest(
    JSON.stringify([identity, [...trustedFiles].sort(([a], [b]) => a.localeCompare(b, 'en'))]),
  );
  const allowed = new Set([ownerFile, recordFile, ...parts]);

  function finish(privateProof) {
    plain(journal, true);
    const token = smallFile(path.join(journal, ownerFile), 36, true).toString();
    const record = JSON.parse(smallFile(path.join(journal, recordFile), receiptLimit, true).toString('utf8'));
    if (
      !tokenPattern.test(token) ||
      record?.format !== 1 ||
      record.token !== token ||
      record.name !== name ||
      record.archive !== archive ||
      record.identity !== identityHash ||
      !record.parts ||
      Object.keys(record.parts).length !== parts.length ||
      fs.readdirSync(journal).some((leaf) => !allowed.has(leaf))
    )
      throw new Error('发行记录不属于当前版本、模式或已核验输入：' + journal);
    for (const leaf of parts) {
      const item = record.parts[leaf];
      if (
        !item ||
        !/^\d{1,32}\/\d{1,32}$/.test(item.id) ||
        !Number.isSafeInteger(item.bytes) ||
        item.bytes < 0 ||
        !hashPattern.test(item.sha256)
      )
        throw new Error('发行记录条目无效：' + leaf);
    }
    if (!archive && [zip, checksum].some((leaf) => entry(path.join(output, leaf))))
      throw new Error('分发目标已存在，拒绝覆盖：' + output);
    let program;
    for (const leaf of archive ? [name, zip, checksum] : [name]) {
      verifyPartAtCurrentPath(journal, output, leaf, (file) => {
        const item = record.parts[leaf],
          stat = plain(file, leaf === name);
        if (fileId(stat) !== item.id || (leaf !== name && Number(stat.size) !== item.bytes))
          throw new Error('发行文件身份或大小发生变化：' + leaf);
        let actual;
        if (leaf === name) {
          program = trustedProgram(file, identity, trustedFiles, archive);
          actual = program.sha256;
        } else if (leaf === zip) {
          actual = sha256File(file);
          if (
            privateProof?.token !== token ||
            privateProof.zip !== actual ||
            privateProof.plan !== digest(program.archivePlan)
          )
            verifyArchive(file, name, program.archivePlan);
        } else {
          const bytes = smallFile(file, 512);
          if (bytes.toString() !== record.parts[zip].sha256 + '  ' + zip + '\n')
            throw new Error('ZIP 校验文件与归档不匹配');
          actual = digest(bytes);
        }
        if (actual !== item.sha256) throw new Error('发行文件摘要发生变化：' + leaf);
      });
    }
    recheck();
    // 程序目录是最后一步。在此之前已移动的文件可由同一命令识别并继续。
    for (const leaf of parts) {
      if (partRoot(journal, output, leaf) === output) continue;
      plain(journal, true);
      const target = path.join(output, leaf);
      try {
        exclusiveMove(path.join(journal, leaf), target, leaf === name);
      } catch (error) {
        if (partRoot(journal, output, leaf) !== output) throw error;
      }
      if (fileId(plain(target, leaf === name)) !== record.parts[leaf].id)
        throw new Error('发行提交后文件身份不匹配：' + leaf);
    }
    return {
      directory: path.join(output, name),
      zip: archive ? path.join(output, zip) : null,
      manifest: program.manifest,
    };
  }

  if (entry(journal)) return finish();
  for (const leaf of all) {
    if (!entry(path.join(output, leaf))) continue;
    if (entry(journal)) return finish();
    throw new Error('分发目标已存在，拒绝覆盖：' + path.join(output, leaf));
  }

  const token = randomUUID(),
    stage = path.join(output, '.building-' + token);
  fs.mkdirSync(stage);
  const stageId = fileId(plain(stage, true));
  fs.writeFileSync(path.join(stage, ownerFile), token, { flag: 'wx' });
  try {
    const program = path.join(stage, name);
    fs.mkdirSync(program);
    buildProgram(program);
    const verified = trustedProgram(program, identity, trustedFiles, archive);
    const specs = { [name]: { id: fileId(plain(program, true)), bytes: 0, sha256: verified.sha256 } };
    let privateProof;
    if (archive) {
      const file = path.join(stage, zip);
      // Windows 默认代码页会把部分文件名写成问号。明确写入 UTF-8 名称及 ZIP 编码标记。
      // EN: Write UTF-8 names and the ZIP language flag so the Windows code page cannot replace characters.
      archiveCommand(['-a', '-cf', file, '-C', stage, '--options', 'zip:hdrcharset=UTF-8', name]);
      const sum = sha256File(file);
      verifyArchive(file, name, verified.archivePlan);
      if (sha256File(file) !== sum) throw new Error('ZIP 在核验期间发生变化');
      const bytes = Buffer.from(sum + '  ' + zip + '\n');
      privateProof = { token, zip: sum, plan: digest(verified.archivePlan) };
      fs.writeFileSync(path.join(stage, checksum), bytes, { flag: 'wx' });
      for (const [leaf, sha256] of [
        [zip, sum],
        [checksum, digest(bytes)],
      ]) {
        const stat = plain(path.join(stage, leaf));
        specs[leaf] = { id: fileId(stat), bytes: Number(stat.size), sha256 };
      }
    }
    const record = { format: 1, token, name, archive, identity: identityHash, parts: specs };
    const bytes = Buffer.from(JSON.stringify(record));
    if (bytes.length > receiptLimit) throw new Error('发行记录超限');
    fs.writeFileSync(path.join(stage, recordFile), bytes, { flag: 'wx' });
    if (
      fileId(plain(stage, true)) !== stageId ||
      path.dirname(stage) !== output ||
      fs.realpathSync(output) !== output
    )
      throw new Error('发行暂存目录身份发生变化');
    try {
      exclusiveMove(stage, journal, true);
    } catch (error) {
      if (!entry(journal)) throw error;
    }
    return finish(privateProof);
  } finally {
    if (entry(stage)) {
      if (
        path.dirname(stage) !== output ||
        fs.realpathSync(output) !== output ||
        fileId(plain(stage, true)) !== stageId ||
        smallFile(path.join(stage, ownerFile), 36, true).toString() !== token ||
        fs.readdirSync(stage).some((leaf) => !allowed.has(leaf))
      )
        throw new Error('拒绝清理未知发行暂存目录：' + stage);
      // 拒绝链接和特殊条目，递归清理只限本次独占创建且身份仍匹配的目录。
      for (const _entry of treeEntries(stage, fs.readdirSync(stage))) {
      }
      fs.rmSync(stage, { recursive: true, force: false });
    }
  }
}
