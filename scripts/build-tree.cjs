/**
 * 对源码和启动成品使用同一套路径排序和记录边界。
 * EN: Use the same path ordering and record boundaries for source and launch artifacts.
 */
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { sha256File } = require('../apps/desktop/file-hash.cjs');

function* treeEntries(root, names, skip) {
  for (const relative of names.sort()) {
    if (skip?.(relative)) continue;
    const filename = path.join(root, relative);
    const stat = fs.lstatSync(filename);
    if ((!stat.isFile() && !stat.isDirectory()) || stat.isSymbolicLink())
      throw new Error('构建目录含链接或特殊文件：' + relative);
    yield { relative, filename, stat };
    if (stat.isDirectory())
      yield* treeEntries(
        root,
        fs.readdirSync(filename).map((name) => relative + '/' + name),
        skip,
      );
  }
}

// null 标识目录；文件内容先取固定长度摘要。JSON 转义文件名，换行只分隔完整记录。
// EN: null marks directories. Hash file bytes separately and escape names before delimiting records.
function record(hash, relative, digest) {
  hash.update(JSON.stringify([relative, digest]) + '\n');
}

function outputDigest(directory, resources) {
  const root = fs.lstatSync(directory);
  if (!root.isDirectory() || root.isSymbolicLink()) throw new Error('构建根目录不能是链接或特殊文件');
  if (!resources || typeof resources !== 'object' || Array.isArray(resources))
    throw new Error('构建资源清单无效');
  const expectedFiles = new Map(Object.entries(resources));
  const expectedDirs = new Set(['resources']);
  for (const [name, digest] of expectedFiles) {
    const parts = name.split('/');
    if (
      parts.length < 2 ||
      !['prompts', 'skills'].includes(parts[0]) ||
      parts.some((part) => !part || part === '.' || part === '..' || part.includes('\\')) ||
      typeof digest !== 'string' ||
      !/^[a-f0-9]{64}$/.test(digest)
    )
      throw new Error('构建资源清单路径或摘要无效：' + name);
    let parent = 'resources';
    for (const part of parts.slice(0, -1)) {
      parent += '/' + part;
      expectedDirs.add(parent);
    }
  }
  const roots = ['resources', 'server', 'web'];
  if (fs.readdirSync(directory).some((name) => name !== 'build.json' && !roots.includes(name)))
    throw new Error('构建根目录含未登记条目');
  const required = new Set(['web/index.html', 'server/apps/server/src/index.js']);
  const hash = createHash('sha256').update('elysia-build-outputs-v1\n');
  for (const { relative, filename, stat } of treeEntries(directory, roots)) {
    if (stat.isFile() && stat.nlink !== 1) throw new Error('构建成品含共享文件：' + relative);
    const digest = stat.isFile() ? sha256File(filename) : null;
    record(hash, relative, digest);
    if (digest) required.delete(relative);
    if (relative === 'resources' || relative.startsWith('resources/')) {
      if (stat.isDirectory() && expectedDirs.has(relative)) continue;
      const name = relative.slice('resources/'.length);
      if (!digest || expectedFiles.get(name) !== digest) throw new Error('构建资源不匹配：' + relative);
      expectedFiles.delete(name);
    }
  }
  if (required.size || expectedFiles.size) throw new Error('启动构建缺少服务、页面入口或运行资源');
  return hash.digest('hex');
}

module.exports = { treeEntries, record, outputDigest };
