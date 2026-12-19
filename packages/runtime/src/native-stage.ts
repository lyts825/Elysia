import type { Run, Task } from '../../contracts/src/index.js';
import type { WorkLease } from '../../contracts/src/async-scheduling.js';
import type { Store } from '../../storage/src/index.js';

/** 核验或预算等待阻止下一步派发。已有租约的子任务仍能提交当前响应，不能启动新请求。
 * EN: A coordinator wait blocks new work. An owned child may checkpoint an in-flight result only. */
export function stageAllowed(
  store: Store,
  task: Task,
  lease: WorkLease,
  signal: AbortSignal,
  action: 'start' | 'commit',
) {
  if (signal.aborted || !store.scheduling.owns(lease) || store.getExecutionHold(task.runId)) return false;
  const current = store.require<Task>('tasks', task.id);
  if (current.status !== 'RUNNING') return false;
  const run = store.require<Run>('runs', task.runId);
  if (run.archived || current.contractVersion !== run.contract.version) return false;
  return (
    ['READY', 'RUNNING'].includes(run.status) ||
    (action === 'commit' &&
      current.id !== run.rootTaskId &&
      run.status === 'WAITING' &&
      [
        'verification',
        'user',
        'limit',
        'rate_limit',
        'subscription_limit',
        'no_progress',
        'background_job',
      ].includes(run.reason ?? ''))
  );
}
