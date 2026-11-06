/**
 * 检查启动构建输入并执行所需的构建命令。
 * EN: Fingerprint launch-build inputs and run the required local build commands.
 *
 * 基于源码与配置指纹判断构建是否可复用，构建过程集中管理输出和失败；启动器只接受完成核验的构建结果。
 * EN: Use source/configuration fingerprints to determine build reuse and manage build output and failures; launch accepts only validated build results.
 */
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  realpathSync,
  readFileSync,
  mkdirSync,
  writeFileSync,
  renameSync,
  rmSync,
} from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import tree from './build-tree.cjs';
import cache from './launch-cache.cjs';
import fileHash from '../apps/desktop/file-hash.cjs';

/**
 * 优先使用当前 Node 自带的 Corepack；失败时向启动流程传递明确错误。
 * EN: Prefer Corepack bundled with the current Node runtime; propagate failed commands as explicit
 * launcher errors.
 */
function pnpm(root, command) {
  const corepack = path.join(
    path.dirname(process.execPath),
    'node_modules',
    'corepack',
    'dist',
    'corepack.js',
  );
  const result = existsSync(corepack)
    ? spawnSync(process.execPath, [corepack, 'pnpm', ...command.split(' ')], {
        cwd: root,
        stdio: 'inherit',
        windowsHide: true,
        env: { ...process.env, COREPACK_ENABLE_DOWNLOAD_PROMPT: '0' },
      })
    : process.platform === 'win32'
      ? spawnSync(process.env.COMSPEC || 'cmd.exe', ['/d', '/s', '/c', `pnpm ${command}`], {
          cwd: root,
          stdio: 'inherit',
          windowsHide: true,
        })
      : spawnSync('pnpm', command.split(' '), { cwd: root, stdio: 'inherit' });
  if (result.error || result.status !== 0)
    throw result.error || new Error(`pnpm ${command} 失败，请查看启动日志`);
}
/**
 * 从项目本地依赖的 package.json 解析可执行入口，避免依赖全局命令版本。
 * EN: Resolve a binary from the project local package.json instead of depending on a global command
 * version.
 */
function packageCommand(root, packageName, binary, args) {
  const require = createRequire(path.join(root, 'package.json'));
  const manifestPath = require.resolve(packageName + '/package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const entry = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.[binary];
  if (!entry) throw new Error(`本地依赖缺少 ${binary} 入口，请重新安装锁定依赖`);
  const result = spawnSync(process.execPath, [path.resolve(path.dirname(manifestPath), entry), ...args], {
    cwd: root,
    stdio: 'inherit',
    windowsHide: true,
  });
  if (result.error || result.status !== 0)
    throw result.error || new Error(`${binary} 构建失败，请查看启动日志`);
}

/**
 * 按稳定目录顺序计算构建输入摘要，并保存将随构建发布的提示词和技能原文。
 * EN: Fingerprint inputs in stable directory order and capture exact prompt/skill bytes to publish
 * with this build.
 */
export function captureBuildInputs(root) {
  const fingerprint = createHash('sha256').update('elysia-build-inputs-v2\n');
  const resources = new Map();
  const roots = [
    'apps',
    'assets',
    'packages',
    'prompts',
    'scripts',
    'skills',
    'package.json',
    'pnpm-lock.yaml',
    'tsconfig.server.json',
  ];
  for (const name of [
    'pnpm-workspace.yaml',
    '.npmrc',
    '.pnpmfile.cjs',
    'tsconfig.json',
    'Start-Elysia.cmd',
    'Start-Elysia.vbs',
  ])
    if (lstatSync(path.join(root, name), { throwIfNoEntry: false })) roots.push(name);
  const generated = (name) =>
    /^(?:apps|packages)\/[^/]+\/node_modules$/.test(name) ||
    /^(?:apps\/(?:server|web)|packages\/[^/]+)\/dist$/.test(name);
  for (const { relative, filename, stat } of tree.treeEntries(root, roots, generated)) {
    let hash = null;
    if (stat.isFile()) {
      if (/^(prompts|skills)\//.test(relative)) {
        const bytes = readFileSync(filename);
        resources.set(relative, bytes);
        hash = createHash('sha256').update(bytes).digest('hex');
      } else hash = fileHash.sha256File(filename);
    }
    tree.record(fingerprint, relative, hash);
  }
  return { digest: fingerprint.digest('hex'), resources };
}

/**
 * 校验锁定依赖后按输入摘要复用或构建缓存。新构建先写入独立临时目录，
 * 核对源文件未变化和资源哈希后再原子发布；不完整的既有缓存不会被覆盖。
 * mark 接收启动阶段，commands 可由调用方注入构建命令。
 * EN: After checking locked dependencies, reuse or build a digest-keyed cache. Build into a unique
 * stage, verify unchanged inputs and resource hashes, then publish atomically. Never overwrite an
 * incomplete existing cache. mark receives startup stages; commands allows host injection of build
 * runners.
 */
export function buildLaunch(root, mark = () => {}, commands = { pnpm, packageCommand }) {
  root = realpathSync(root);
  const installedLock = path.join(root, 'node_modules/.pnpm/lock.yaml');
  const dependenciesMatch = () =>
    existsSync(installedLock) &&
    readFileSync(installedLock).equals(readFileSync(path.join(root, 'pnpm-lock.yaml')));
  if (!dependenciesMatch()) {
    commands.pnpm(root, 'install --frozen-lockfile');
    if (!dependenciesMatch()) throw new Error('安装后本地依赖仍与锁文件不一致，请检查 pnpm 安装结果');
  }
  mark('dependencies-ready');
  const { digest: sourceDigest, resources } = captureBuildInputs(root);
  const digest = createHash('sha256')
    .update(JSON.stringify([sourceDigest, process.version, process.platform, process.arch]))
    .digest('hex');
  mark('fingerprint-ready');
  const runtime = path.join(root, '.elysia-runtime');
  const builds = path.join(runtime, 'builds');
  for (const directory of [runtime, builds]) {
    mkdirSync(directory, { recursive: true });
    const stat = lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw new Error('启动缓存目录不能是链接或特殊文件：' + directory);
  }
  const destination = path.join(builds, digest);
  const resourceHashes = Object.fromEntries(
    [...resources].map(([name, bytes]) => [name, createHash('sha256').update(bytes).digest('hex')]),
  );
  const unchanged = () => {
    if (captureBuildInputs(root).digest !== sourceDigest || !dependenciesMatch())
      throw new Error('构建期间源文件或依赖已变化，请重试启动');
  };
  const acceptExisting = () => {
    if (!lstatSync(destination, { throwIfNoEntry: false })) return false;
    try {
      cache.readBuild(destination, digest, resourceHashes);
      return true;
    } catch (error) {
      throw new Error('启动构建缓存不完整，请保留日志并核验：' + destination + '（' + error.message + '）', {
        cause: error,
      });
    }
  };
  let mode = 'cached';
  if (acceptExisting()) unchanged();
  else {
    mode = 'rebuilt';
    const stage = path.join(builds, '.building-' + randomUUID());
    mkdirSync(stage);
    try {
      // 发布与本次指纹完全相同的资源字节，即使之后工作区内容发生变化。
      // EN: Publish the exact resource bytes included in this fingerprint, even if the checkout changes
      // afterwards.
      mkdirSync(path.join(stage, 'resources'));
      for (const [name, bytes] of resources) {
        const target = path.join(stage, 'resources', name);
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, bytes);
      }
      commands.packageCommand(root, 'typescript', 'tsc', [
        '-p',
        'tsconfig.server.json',
        '--outDir',
        path.join(stage, 'server'),
      ]);
      commands.packageCommand(root, 'vite', 'vite', [
        'build',
        '--config',
        'apps/web/vite.config.ts',
        '--outDir',
        path.join(stage, 'web'),
      ]);
      writeFileSync(
        path.join(stage, 'build.json'),
        JSON.stringify({
          formatVersion: 3,
          leaseProtocol: 1,
          digest,
          createdAt: new Date().toISOString(),
          resources: resourceHashes,
          outputDigest: tree.outputDigest(stage, resourceHashes),
        }),
        { flag: 'wx' },
      );
      cache.readBuild(stage, digest, resourceHashes);
      unchanged();
      for (let attempt = 0; ; attempt++) {
        if (acceptExisting()) break;
        try {
          renameSync(stage, destination);
          break;
        } catch (error) {
          if (acceptExisting()) break;
          // Windows扫描程序可能短暂占用新文件，因此有限重试重命名，但绝不替换已有构建。
          // EN: Windows scanners may briefly hold new files, so retry rename within bounds without ever
          // replacing an existing build.
          if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= 5) throw error;
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 * 2 ** attempt);
        }
      }
    } finally {
      // 只清理本次尚未发布的临时stage，已发布构建可能仍被窗口使用。
      // EN: Only this invocation unpublished stage is disposable; published builds may still serve live
      // windows.
      if (existsSync(stage) && realpathSync(stage) === stage && path.dirname(stage) === builds)
        rmSync(stage, { recursive: true, force: true });
    }
  }
  mark('build-ready');
  return {
    mode,
    directory: destination,
    server: path.join(destination, 'server/apps/server/src/index.js'),
    web: path.join(destination, 'web'),
    resources: path.join(destination, 'resources'),
  };
}
