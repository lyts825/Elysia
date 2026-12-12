/**
 * 同一次详情读取共用任务和依赖索引。分页摘要仅提供定位与状态，不替代任务正文。
 * EN: Share task/dependency indexes within a detail snapshot. Page references supply location and status, without replacing task bodies.
 */
import type { Run, Task } from '../../../packages/contracts/src/index';
import type { TaskPageAnchor, TaskPageDependencyState } from '../../../packages/contracts/src/task-pages';
import type { DetailReadState } from './DetailReadState';

type TaskReadDetail = DetailReadState & {
  tasks: readonly (Pick<Task, 'id' | 'spec' | 'status'> & Partial<Pick<Task, 'contractVersion'>>)[];
  edges?: readonly { taskId: string; dependencyId: string }[];
};

export type DependencyReadiness = TaskPageDependencyState;

type TaskReference = Pick<TaskPageAnchor, 'id' | 'title' | 'status'> & {
  contractVersion?: number | null;
  onPage: boolean;
};

type TaskReadIndex = {
  anchor: (reference: string) => TaskReference | undefined;
  dependencies: (taskId: string) => { reference: string; task?: TaskReference }[];
  dependencyReadiness: (taskId: string) => DependencyReadiness;
  phase: (taskId: string) => number | null;
};

const indexes = new WeakMap<TaskReadDetail, TaskReadIndex>();

export function getTaskReadIndex(detail: TaskReadDetail): TaskReadIndex {
  const cached = indexes.get(detail);
  if (cached) return cached;

  const page = detail.taskPage;
  const onPage = new Map<string, TaskReference>();
  const byKey = new Map<string, TaskReference>();
  const offPage = new Map<string, TaskReference>();
  for (const task of detail.tasks) {
    const item = {
      id: task.id,
      title: task.spec.title,
      status: task.status,
      contractVersion: task.contractVersion,
      onPage: true,
    };
    onPage.set(task.id, item);
    if (!byKey.has(task.spec.key)) byKey.set(task.spec.key, item);
  }
  for (const item of Object.values(page?.dependencies ?? {})) {
    offPage.set(item.id, { ...item, onPage: false });
  }
  const anchor = (reference: string) => onPage.get(reference) ?? offPage.get(reference);
  const outgoing = new Map<string, { taskId: string; dependencyId: string }[]>();
  for (const edge of detail.edges ?? []) {
    const current = outgoing.get(edge.taskId);
    if (current) current.push(edge);
    else outgoing.set(edge.taskId, [edge]);
  }
  const dependencies = (taskId: string) =>
    (outgoing.get(taskId) ?? []).map(({ dependencyId }) => ({
      reference: dependencyId,
      task: anchor(dependencyId) ?? (!page ? byKey.get(dependencyId) : undefined),
    }));

  const phases = new Map<string, number | null>();
  const visiting = new Set<string>();
  const incomplete = detail.detailCoverage?.tasks.complete === false;
  const phase = (taskId: string): number | null => {
    if (!onPage.has(taskId) || incomplete) return null;
    if (page) return page.phases?.[taskId] ?? null;
    const known = phases.get(taskId);
    if (known !== undefined) return known;
    if (visiting.has(taskId)) return null;
    visiting.add(taskId);
    let longest = 1;
    for (const dependency of dependencies(taskId)) {
      const depth =
        dependency.task && dependency.task.contractVersion === onPage.get(taskId)?.contractVersion
          ? phase(dependency.task.id)
          : null;
      if (depth === null) {
        longest = 0;
        break;
      }
      longest = Math.max(longest, depth + 1);
    }
    visiting.delete(taskId);
    const result = longest || null;
    phases.set(taskId, result);
    return result;
  };

  const index: TaskReadIndex = {
    anchor,
    dependencies,
    dependencyReadiness(taskId) {
      if (!onPage.has(taskId) || incomplete) return 'unknown';
      const projected = page?.dependencyStates?.[taskId];
      if (projected) return projected;
      if (page && (!detail.edges || page.edgesComplete === false)) return 'unknown';
      const refs = dependencies(taskId);
      const version = onPage.get(taskId)?.contractVersion;
      if (refs.some(({ task }) => !task?.status || task.contractVersion !== version)) return 'unknown';
      return refs.every(({ task }) => task?.status === 'DONE') ? 'ready' : 'waiting';
    },
    phase,
  };
  indexes.set(detail, index);
  return index;
}

/**
 * 仅在当前约定的全局摘要覆盖完整时展示整次运行的完成数。
 * EN: Show run-wide progress when the summary covers the current contract in full.
 */
export function taskProgress(detail: TaskReadDetail & { run?: Pick<Run, 'limits' | 'contract'> }): string {
  const { tasks, taskPage, detailCoverage } = detail;
  if (detailCoverage?.tasks.complete === false) return `已读 ${tasks.length} 条 · 完整进度未知`;
  const summary = taskPage?.summary;
  if (summary && summary.complete !== false) {
    const total = Object.values(summary.statusCounts).reduce((count, value) => count + value, 0);
    return `当前约定 ${summary.statusCounts.DONE ?? 0}/${total} 完成`;
  }
  const current =
    !taskPage && detail.run?.limits?.scheduling === 'async'
      ? tasks.filter((task) => task.contractVersion === detail.run!.contract.version)
      : tasks;
  const done = current.filter((task) => task.status === 'DONE').length;
  if (taskPage) return `本页 ${done}/${tasks.length} 完成 · 整体进度未知`;
  return `${current.length !== tasks.length ? '当前约定 ' : ''}${done}/${current.length} 完成`;
}
