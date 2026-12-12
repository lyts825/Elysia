/**
 * 只在同一入口复用已经成功发布的列表。版本探测必须早于正文读取，读取期间的写入会在下一轮发现。
 * EN: Reuse only published lists within a surface. Probe before fetching so writes racing a read are seen next time.
 */
import type { SurfaceClient } from './api';

type List = 'projects' | 'runs' | 'spaces';
type Versions = Record<List | 'database', string>;
type Confirmed = { database: string; version: string; key: string };

export class WorkbenchListSync {
  private confirmed: Partial<Record<List, Confirmed>> = {};

  async check(api: SurfaceClient['api'], signal: AbortSignal, key: string, force = false) {
    // 老服务或探测失败时直接读原接口。探测有独立的短超时，不让它耗尽整个列表的读取时间。
    // EN: Old servers and failed probes fall back to normal reads. Bound the probe independently of list deadlines.
    const versions = await api<Versions>(
      '/workbench/versions',
      undefined,
      undefined,
      AbortSignal.any([signal, AbortSignal.timeout(2000)]),
    ).catch(() => undefined);
    const needs = (list: List, query = '') => {
      const known = this.confirmed[list];
      if (
        !force &&
        known &&
        known.database === versions?.database &&
        known.version === versions[list] &&
        known.key === query
      )
        return false;
      // 强制重读失败也要重试。旧请求被替换后，不能清除新请求已确认的版本。
      // EN: Retry failed forced reads. A superseded probe cannot evict a newer confirmation.
      if (!signal.aborted) delete this.confirmed[list];
      return true;
    };
    return {
      projects: needs('projects'),
      runs: needs('runs', key),
      spaces: needs('spaces'),
      confirm: (list: List, query = '') => {
        if (signal.aborted || typeof versions?.database !== 'string' || !versions.database) return;
        const version = versions[list];
        if (typeof version === 'string' && version)
          this.confirmed[list] = { database: versions.database, version, key: query };
      },
    };
  }
}
