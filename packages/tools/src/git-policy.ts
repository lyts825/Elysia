/** 内部 Git 不继承项目外部驱动的执行权限，也不能把未转换内容当成完整文件。
 * EN: Internal Git neither inherits permission to run project drivers nor treats skipped conversion as complete content. */
import { lstatSync } from 'node:fs';
import path from 'node:path';
import { AppError } from '../../contracts/src/index.js';
import { internalGitArgs } from './internal-git.js';
import type { Processes } from './processes.js';

type Kind = 'checkout' | 'clean' | 'apply';
export type InternalGitProtectionOptions = {
  kind: Kind;
  tree?: string;
  paths?: string[];
};
export type InternalGitPolicyQuery = { args: string[]; limit: number; allowNoMatch?: boolean };
const outputLimit = 4 * 1024 * 1024;
const configLimit = 256 * 1024;
const reservedAttributes = new Set(['set', 'unset', 'unspecified']);
const rejected = (reason: string): never => {
  throw new AppError('GIT_DRIVER_POLICY', '无法安全核对内部 Git 外部驱动：' + reason);
};
const text = (bytes: Buffer) => {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return rejected('配置或文件名不是有效 UTF-8');
  }
};
const records = (bytes: Buffer) => {
  const value = text(bytes);
  if (!value) return [];
  if (!value.endsWith('\0')) rejected('机器输出不完整');
  return value.slice(0, -1).split('\0');
};
function display(value: string) {
  return JSON.stringify(value.length > 180 ? value.slice(0, 180) + '…' : value);
}
function external(kind: '过滤器' | '合并驱动', driver: string, file: string): never {
  throw new AppError(
    'GIT_EXTERNAL_DRIVER',
    `内部 Git 操作需要外部${kind} ${display(driver)}（${display(file)}），已停止；不会执行项目命令或跳过文件转换。当前没有内部驱动的独立授权通道，请在受信任环境生成完整文件的无该转换依赖的工作副本后重新注册项目。`,
  );
}
type Driver = { clean?: string; smudge?: string; process?: string };
function config(bytes: Buffer, kind: Kind) {
  const filters = new Map<string, Driver>(),
    merges = new Map<string, string>();
  let defaultMerge: string | undefined;
  for (const record of records(bytes)) {
    const at = record.indexOf('\n');
    if (at < 1) rejected('配置记录格式无法识别');
    const key = record.slice(0, at),
      value = record.slice(at + 1);
    const filter = /^filter\.([\s\S]+)\.(clean|smudge|process)$/.exec(key);
    const merge = /^merge\.([\s\S]+)\.driver$/.exec(key);
    if (filter) {
      const previous = filters.get(filter[1]) || {};
      previous[filter[2] as keyof Driver] = value;
      filters.set(filter[1], previous);
    } else if (merge) merges.set(merge[1], value);
    else if (key === 'merge.default') defaultMerge = value;
    else rejected('配置记录无法识别');
  }
  const activeFilters = new Set<string>(),
    overrides: string[] = [];
  for (const [name, driver] of filters) {
    // -c uses its first '=' to separate key/value. Do not construct an ambiguous override.
    if (/[=\r\n]/.test(name)) rejected('过滤器名称不能安全表示为命令级配置');
    const active =
      !!driver.process || (kind !== 'checkout' && !!driver.clean) || (kind !== 'clean' && !!driver.smudge);
    if (active) activeFilters.add(name);
    for (const field of ['clean', 'smudge', 'process']) overrides.push('-c', `filter.${name}.${field}=`);
    if (active) overrides.push('-c', `filter.${name}.required=true`);
  }
  if (kind === 'apply')
    for (const [name, command] of merges) {
      if (!command) continue;
      if (/[=\r\n]/.test(name)) rejected('合并驱动名称不能安全表示为命令级配置');
      // A fixed shell built-in fails without launching a configured command or silently choosing ours.
      overrides.push('-c', `merge.${name}.driver=exit 1`);
    }
  if (overrides.join('\0').length > 16000) rejected('驱动配置超过命令级保护上限');
  return { activeFilters, merges, defaultMerge, overrides };
}
function filePath(cwd: string, name: string) {
  const filename = path.resolve(cwd, name),
    relative = path.relative(cwd, filename);
  if (
    !name ||
    path.isAbsolute(name) ||
    relative === '..' ||
    relative.startsWith('..' + path.sep) ||
    path.isAbsolute(relative)
  )
    rejected('Git 返回了工作区外的文件名');
  return filename;
}
function regularFile(cwd: string, name: string) {
  try {
    return lstatSync(filePath(cwd, name)).isFile();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    return rejected('无法核对文件类型');
  }
}
/** 同步与异步宿主共用查询序列；查询不执行外部驱动，失败/截断必须由驱动宿主拒绝。
 * EN: Share the same query sequence between sync and async hosts; hosts must reject failed or truncated queries. */
export function* internalGitProtection(
  cwd: string,
  options: InternalGitProtectionOptions,
): Generator<InternalGitPolicyQuery, string[], Buffer> {
  const configured = yield {
    args: [
      'config',
      '--includes',
      '--null',
      '--get-regexp',
      '^(filter\..*\.(clean|smudge|process)|merge\..*\.driver|merge\.default)$',
    ],
    limit: configLimit,
    allowNoMatch: true,
  };
  const policy = config(configured, options.kind);
  if (!policy.activeFilters.size && (options.kind !== 'apply' || ![...policy.merges.values()].some(Boolean)))
    return policy.overrides;
  let names: string[];
  if (options.paths) names = [...new Set(options.paths)];
  else if (options.kind === 'checkout') {
    if (!options.tree) rejected('检出缺少冻结基线');
    const tree = yield { args: ['ls-tree', '-r', '-z', options.tree!], limit: outputLimit };
    names = records(tree).flatMap((record) => {
      const match = /^(\d{6}) (\S+) [0-9a-f]+\t([\s\S]+)$/.exec(record);
      if (!match) return rejected('无法识别冻结树记录');
      return match[1] === '100644' || match[1] === '100755' ? [match[3]] : [];
    });
  } else {
    const tracked = yield { args: ['ls-files', '--stage', '-z'], limit: outputLimit };
    names = records(tracked).flatMap((record) => {
      const match = /^(\d{6}) [0-9a-f]+ [0-3]\t([\s\S]+)$/.exec(record);
      if (!match) return rejected('无法识别索引记录');
      return match[1] === '100644' || match[1] === '100755' ? [match[2]] : [];
    });
    const others = yield { args: ['ls-files', '--others', '--exclude-standard', '-z'], limit: outputLimit };
    names.push(...records(others));
    names = [...new Set(names)];
  }
  if (names.length > 50000) rejected('待核对文件超过上限');
  names = names.filter((name) => {
    filePath(cwd, name);
    return options.kind === 'clean' ? regularFile(cwd, name) : true;
  });
  const attributes = options.kind === 'apply' ? ['filter', 'merge'] : ['filter'];
  function inspect(bytes: Buffer) {
    const values = records(bytes);
    if (values.length % 3) rejected('属性查询输出不完整');
    for (let i = 0; i < values.length; i += 3) {
      const [name, attribute, value] = values.slice(i, i + 3);
      if (attribute === 'filter') {
        // Git prints boolean states and same-named string values identically. The execution-level
        // required/empty-command guard lets Git distinguish them without rejecting unbound attributes.
        if (!reservedAttributes.has(value) && policy.activeFilters.has(value))
          external('过滤器', value, name);
      } else if (attribute === 'merge') {
        const driver = value === 'unspecified' ? policy.defaultMerge : value;
        if (driver && !reservedAttributes.has(value) && policy.merges.get(driver))
          external('合并驱动', driver, name);
        if (value === 'unspecified' && driver && policy.merges.get(driver))
          external('合并驱动', driver, name);
      } else rejected('无法识别属性查询结果');
    }
  }
  for (let start = 0; start < names.length; ) {
    const batch: string[] = [];
    let size = 0;
    while (start < names.length && size + names[start].length < 6000) {
      const name = names[start++];
      batch.push(name);
      size += name.length + 1;
    }
    if (!batch.length) rejected('单个文件名超过检查上限');
    const values = yield {
      args: [
        'check-attr',
        '-z',
        ...(options.tree ? ['--source=' + options.tree] : []),
        ...attributes,
        '--',
        ...batch,
      ],
      limit: outputLimit,
    };
    inspect(values);
    if (options.kind === 'apply') {
      const cached = yield {
        args: ['check-attr', '-z', '--cached', ...attributes, '--', ...batch],
        limit: outputLimit,
      };
      inspect(cached);
    }
  }
  return policy.overrides;
}
/** 执行有界只读预检并返回本次命令的驱动保护参数；不修改任何 Git 配置。
 * EN: Run bounded read-only checks and return per-command driver protection without changing Git configuration. */
export async function protectInternalGit(
  processes: Pick<Processes, 'runBytes'>,
  taskId: string,
  cwd: string,
  options: InternalGitProtectionOptions & { signal?: AbortSignal },
) {
  const queries = internalGitProtection(cwd, options);
  let next = queries.next();
  while (!next.done) {
    options.signal?.throwIfAborted();
    const query = next.value;
    const result = await processes.runBytes(
      taskId,
      'git',
      internalGitArgs(['--no-optional-locks', ...query.args]),
      cwd,
      10000,
      query.limit,
      options.signal,
    );
    options.signal?.throwIfAborted();
    if (
      result.timedOut ||
      result.truncated ||
      (result.exitCode !== 0 && !(query.allowNoMatch && result.exitCode === 1))
    )
      rejected(
        query.args.some((arg) => arg.startsWith('--source='))
          ? '属性查询失败；冻结基线检查需要支持 check-attr --source 的 Git（已验证 Git 2.55）'
          : '配置、属性或文件列表查询失败或超限',
      );
    next = queries.next(result.stdout);
  }
  return next.value;
}
