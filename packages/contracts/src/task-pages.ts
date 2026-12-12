/**
 * 定义任务分页及跨页恢复所需的小型只读投影。
 * EN: Defines task pages and compact projections for recovery across pages.
 */
import type { Status, Task } from './index.js';

export const TASK_PAGE_LIMIT = 64;

export type TaskPageReference = { id: string; title: string | null };
export type TaskPageAnchor = TaskPageReference & {
  status: Status | null;
  waitReason: string | null;
  contractVersion: number | null;
};
export type TaskPageDependencyState = 'ready' | 'waiting' | 'unknown';
export type TaskPageSummary = {
  complete: boolean;
  statusCounts: Partial<Record<Status, number>>;
  waitingCounts: Record<string, number>;
  blocked: {
    local: TaskPageReference | null;
    stale: TaskPageReference | null;
    noProgress: TaskPageReference | null;
    dependency: (TaskPageReference & { hasCauses: boolean }) | null;
  };
  limits: { total: number; tasks: TaskPageReference[] };
  rate: {
    total: number;
    waiting: number;
    timed: number;
    unknownDependencies: number;
    rootTimed: boolean;
    next: (TaskPageReference & { resumeAt: number; source: NonNullable<Task['rateLimit']>['source'] }) | null;
  };
  operations: { uncertain: number; uncertainActive: number; intent: number };
  requests: { unknown: number; reserved: number; unknownTaskIds: string[] };
};

export type TaskPage = {
  total: number;
  limit: number;
  after: string | null;
  previousCursor: string | null;
  nextCursor: string | null;
  targetId: string | null;
  edgesComplete: boolean;
  /**
   * 页外直接依赖和恢复路径使用实际任务的 ID；不可确认的投影值为 null。
   * EN: Off-page direct dependencies and recovery paths use persisted task IDs; unknown projected values are null.
   */
  dependencies: Record<string, TaskPageAnchor>;
  dependencyStates: Record<string, TaskPageDependencyState>;
  /** 依赖层级从 1 开始。超出读取范围或依赖异常时为 null。 EN: Ranks start at 1; unavailable or invalid chains are null. */
  phases: Record<string, number | null>;
  summary: TaskPageSummary;
};
