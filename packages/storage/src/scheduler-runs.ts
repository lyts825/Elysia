import { assertExecutionFields } from './execution-recovery.js';
import type { Run } from '../../contracts/src/index.js';
import type { Store } from './index.js';

/**
 * 找出需要调度维护的运行：包括活动任务、待处理收件箱、已结束子任务和到期限流等。
 * 先排除持久暂停、归档和调用方已处理的运行，再还原正文；SQL 只筛选候选，
 * 不在这里改变任务状态或启动执行，以免扫描闲置历史产生副作用。
 * EN: Select runs requiring scheduler maintenance, including active tasks, pending inbox items,
 * finished children, or expired rate waits. Exclude durable holds, archives, and caller-excluded
 * runs before expanding bodies. SQL only selects candidates; this scan neither changes task status
 * nor starts execution.
 */
export function readSchedulerRuns(
  store: Store,
  at: number,
  excludeRunIds: readonly string[],
  onReadFailure?: (runId: string, error: unknown) => void,
): Run[] {
  /**
   * 为固定查询别名生成兼容新旧投影的状态SQL表达式。
   * EN: Build a state SQL expression supporting old and current projections for a fixed query alias.
   */
  const status = (alias: string) =>
    `COALESCE(json_extract(${alias}.data,'$.status'),json_extract(${alias}.data,'$.readModel.status'))`;
  const reason =
    "COALESCE(json_extract(t.data,'$.readModel.waitReason'),json_extract(t.data,'$.waitReason'))";
  const waitingFor =
    "COALESCE(json_extract(t.data,'$.readModel.waitingFor'),json_extract(t.data,'$.waitingFor'))";
  /**
   * 识别失败、取消或需人工决定的等待状态，供调度维护挑选阻塞来源。
   * EN: Identify failed, cancelled, or decision-requiring waits when selecting blocked scheduler work.
   */
  const needsDecision = (alias: string) =>
    `(${status(alias)} IN ('FAILED','CANCELLED') OR (${status(alias)}='WAITING' AND
        (COALESCE(json_extract(${alias}.data,'$.readModel.waitReason'),json_extract(${alias}.data,'$.waitReason'))='no_progress' OR
          (COALESCE(json_extract(${alias}.data,'$.readModel.waitReason'),json_extract(${alias}.data,'$.waitReason'))='dependency_failed' AND
            json_extract(${alias}.data,'$.readModel.dependencyNeedsDecision') IS NOT 0))))`;
  const rows = store.db
    .prepare(
      `SELECT r.id,r.revision,json_extract(r.data,'$.readModelVersion') projection_version FROM runs r WHERE
        NOT EXISTS(SELECT 1 FROM execution_holds_v1 h WHERE h.run_id=r.id) AND
        COALESCE(json_extract(r.data,'$.archived'),json_extract(r.data,'$.readModel.archived'),0)=0
        AND (${status('r')} IS NULL OR (${status('r')} NOT IN ('DONE','CANCELLED') AND (
          (${status('r')} IN ('READY','RUNNING') AND EXISTS(SELECT 1 FROM tasks t WHERE t.run_id=r.id
            AND (${status('t')} IS NULL OR ${status('t')} IN ('READY','RUNNING','VERIFYING'))))
          OR EXISTS(SELECT 1 FROM inbox i WHERE i.run_id=r.id AND (json_extract(i.data,'$.status') IS NULL OR json_extract(i.data,'$.status')='PENDING'))
          OR EXISTS(SELECT 1 FROM tasks t JOIN task_edges e ON e.task_id=t.id JOIN tasks d ON d.id=e.dependency_id
            WHERE t.run_id=r.id AND ${status('t')}='READY' AND ${needsDecision('d')})
          OR EXISTS(SELECT 1 FROM tasks t WHERE t.run_id=r.id AND (
            ${status('t')} IS NULL OR (${status('t')}='WAITING' AND (
              (${reason}='children' AND (json_extract(t.data,'$.schedulerVersion') IS NOT 1 OR
                EXISTS(SELECT 1 FROM json_each(${waitingFor}) w JOIN tasks c ON c.id=w.value WHERE ${needsDecision('c')}) OR
                NOT EXISTS(SELECT 1 FROM json_each(${waitingFor}) w LEFT JOIN tasks c ON c.id=w.value
                  WHERE c.id IS NULL OR ${status('c')} IS NULL OR ${status('c')} NOT IN ('DONE','FAILED','CANCELLED'))))
              OR (${reason}='dependency_failed' AND NOT EXISTS(
                SELECT 1 FROM task_edges e LEFT JOIN tasks d ON d.id=e.dependency_id
                WHERE e.task_id=t.id AND (d.id IS NULL OR ${status('d')} IS NULL OR ${status('d')}<>'DONE')))
              OR (${reason}='rate_limit' AND (json_extract(t.data,'$.schedulerVersion') IS NOT 1
                OR json_extract(t.data,'$.readModel.rateResumeAt')<=?))
              OR (${reason} IS NULL AND json_extract(t.data,'$.schedulerVersion') IS NOT 1)
            )) OR (${status('t')}='READY' AND (
              json_extract(t.data,'$.readModel.rateResumeAt')<=? OR
              (json_extract(t.data,'$.schedulerVersion') IS NOT 1 AND
                COALESCE(json_extract(r.data,'$.readModel.reason'),json_extract(r.data,'$.reason'))='rate_limit')
            ))
          ))
        ))) ${excludeRunIds.length ? 'AND r.id NOT IN (SELECT value FROM json_each(?))' : ''} ORDER BY r.rowid`,
    )
    .all(at, at, ...(excludeRunIds.length ? [JSON.stringify(excludeRunIds)] : [])) as {
    id: string;
    revision: number;
    projection_version: number | null;
  }[];
  return rows.flatMap(({ id: key, revision, projection_version }) => {
    let run: Run | undefined;
    try {
      run = store.get<Run>('runs', key);
      if (run) assertExecutionFields('runs', key, { revision, run_id: null }, run);
    } catch (error) {
      if (!onReadFailure) throw error;
      onReadFailure(key, error);
      return [];
    }
    if (!run) return [];
    if (projection_version !== 1) store.refreshReadProjection('runs', run);
    return !run.archived && !['DONE', 'CANCELLED'].includes(run.status) ? [run] : [];
  });
}
