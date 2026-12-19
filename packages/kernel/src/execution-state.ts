/**
 * 统一任务中断、核验和重启恢复规则。宿主确认执行已经停止，内核才修正持久状态。
 * EN: Shared interruption, reconciliation and recovery transitions. The host must drain work first.
 */
import type { Kernel } from './index.js';
import {
  invariant,
  type Agent,
  type Attempt,
  type Operation,
  type RequestRecord,
  type Run,
  type Task,
} from '../../contracts/src/index.js';

/** 限流和提问只挂起协调代理。已授权分支要能提交结果并闭合工具调用。 */
export function branchMayContinue(kernel: Kernel, run: Run, reason: string) {
  return (
    run.limits.scheduling === 'async' &&
    run.execution?.kind !== 'docker-agent' &&
    (reason === 'rate_limit' || reason === 'user') &&
    kernel.store.scheduling.countChildren(run.rootTaskId, run.contract.version) > 0
  );
}

/** 整个运行的停止恢复、消息应用共用同一核验边界。仅消息可排除仍有宿主管理的后台作业。 */
export function runNeedsVerification(kernel: Kernel, runId: string, allowActiveBackgroundJob = false) {
  const { store } = kernel;
  return (
    store.stateCandidates<RequestRecord>('requests', ['RESERVED', 'UNKNOWN'], { runId }).length > 0 ||
    store
      .stateCandidates<Operation>('tool_operations', ['INTENT', 'UNCERTAIN'], { runId })
      .some((operation) => !(allowActiveBackgroundJob && kernel.backgroundJobs?.isActiveOperation(operation)))
  );
}

export function restartableTask(task: Task) {
  return (
    task.status === 'FAILED' ||
    task.status === 'CANCELLED' ||
    (task.status === 'WAITING' &&
      [
        'paused',
        'interrupted',
        'limit',
        'rate_limit',
        'subscription_limit',
        'terminal_unavailable',
        'no_progress',
      ].includes(task.waitReason ?? ''))
  );
}

/**
 * 有在途/未知请求或未完成/未知操作时，恢复必须先经过核验边界。
 *
 * EN: Active/unknown requests and unfinished/unknown operations force recovery through the reconciliation boundary first.
 */
export function taskNeedsVerification(kernel: Kernel, task: Task, allowActiveBackgroundJob = false) {
  const unsettledRequest = (['RESERVED', 'UNKNOWN'] as const).some(
    (status) => kernel.store.requestLedger({ runId: task.runId, taskId: task.id, status }).length > 0,
  );
  if (unsettledRequest) return true;
  return kernel.store.scheduling.operationIds(task.id, { pending: true }).some((key) => {
    const operation = kernel.store.require<Operation>('tool_operations', key);
    return (
      operation.runId === task.runId &&
      operation.taskId === task.id &&
      (operation.status === 'INTENT' || operation.status === 'UNCERTAIN') &&
      !(allowActiveBackgroundJob && kernel.backgroundJobs?.isActiveOperation(operation))
    );
  });
}

/** 同一任务的请求和工具必须全部核验。暂停、停止、旧约定和终态均不被回执唤醒。 */
export function resolveVerification(kernel: Kernel, runId: string, taskId: string) {
  const { store } = kernel;
  const task = store.require<Task>('tasks', taskId);
  const run = store.require<Run>('runs', runId);
  invariant(task.runId === runId, 'DECISION_SCOPE', '核验目标不属于当前任务');
  if (
    task.status !== 'WAITING' ||
    task.waitReason !== 'verification' ||
    task.contractVersion !== run.contract.version ||
    ['DONE', 'FAILED', 'CANCELLED'].includes(run.status) ||
    taskNeedsVerification(kernel, task)
  )
    return;
  // 系统关停可以只暂停整项运行。子任务核验完毕后应就绪，仍须等到整项运行恢复才能被认领。
  // 用户主动暂停的任务已在上面按 waitReason 排除，持久停止则必须保留到显式恢复。
  const stopped = !!store.getExecutionHold(run.id) || (task.id === run.rootTaskId && run.reason === 'paused');
  const status = stopped ? 'WAITING' : 'READY';
  const reason = stopped ? 'paused' : undefined;
  kernel.updateTask(task, status, { waitReason: reason });
  if (task.id === run.rootTaskId && run.status === 'WAITING' && run.reason === 'verification')
    kernel.updateRun(run, { status, reason });
}

/** 在所有执行句柄退出后收束未完成的任务，保留原阶段、消息和预算。 */
export function interruptTask(kernel: Kernel, task: Task, run: Run) {
  if (!['RUNNING', 'VERIFYING'].includes(task.status)) return;
  const pending = kernel.store.hasUncertainOperation(task.runId, task.id);
  const reason = pending ? 'verification' : 'interrupted';
  kernel.updateTask(task, 'WAITING', { waitReason: reason, waitingFor: [] });
  if (task.id === run.rootTaskId && ['READY', 'RUNNING'].includes(run.status))
    kernel.updateRun(run, { status: 'WAITING', reason });
  kernel.event(task.runId, 'decision.required', { taskId: task.id, reason }, task.id);
}

/**
 * 恢复持久记录中的执行状态；对不确定结果保留后续核验要求。
 *
 * EN: Recovers execution state from durable records while retaining reconciliation requirements for uncertain outcomes.
 */
export function recoverExecution(kernel: Kernel, runId?: string) {
  kernel.store.scheduling.recover(runId);
  const recovery = kernel.store.recovery;
  for (const key of recovery.candidates('requests', ['RESERVED'], runId))
    recovery.apply<RequestRecord>('requests', key, (request) => {
      if (request.status === 'RESERVED') kernel.settle(request.id, null, '服务中断，用量待核验');
    });
  for (const key of recovery.candidates('tool_operations', ['INTENT'], runId))
    recovery.apply<Operation>('tool_operations', key, (op) => {
      if (op.status !== 'INTENT') return;
      kernel.store.put('tool_operations', { ...op, status: 'UNCERTAIN' });
      kernel.event(
        op.runId,
        'decision.required',
        { operationId: op.id, reason: '副作用结果待核验' },
        op.taskId,
      );
    });
  for (const key of recovery.candidates('tasks', ['READY', 'RUNNING', 'VERIFYING', 'WAITING'], runId))
    recovery.apply<Task>('tasks', key, (task) => {
      const run = recovery.read<Run>('runs', task.runId);
      const agent = recovery.read<Agent>('agents', task.agentId);
      invariant(
        agent.runId === task.runId && agent.taskId === task.id,
        'RECOVERY_SCOPE',
        '恢复记录归属不一致',
      );
      interruptTask(kernel, task, run);
    });
  for (const key of recovery.candidates('attempts', ['ACTIVE'], runId))
    recovery.apply<Attempt>('attempts', key, (attempt) => {
      if (attempt.status === 'ACTIVE')
        kernel.store.put('attempts', { ...attempt, status: 'WAITING', lease: null });
    });
  for (const key of recovery.candidates('runs', ['READY', 'RUNNING', 'WAITING'], runId))
    recovery.apply<Run>('runs', key, (run) => {
      const root = recovery.read<Task>('tasks', run.rootTaskId);
      invariant(root.runId === run.id, 'RECOVERY_SCOPE', '恢复记录归属不一致');
      if (
        run.status === 'WAITING' &&
        run.reason === 'rate_limit' &&
        root.status === 'WAITING' &&
        root.waitReason === 'paused'
      )
        kernel.updateRun(run, { reason: 'paused' });
      if (run.status === 'RUNNING') kernel.updateRun(run, { status: 'WAITING', reason: 'interrupted' });
    });
}
