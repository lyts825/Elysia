import {
  ASYNC_RESIDENT_LIMIT,
  ASYNC_QUEUE_BATCH,
  ASYNC_TOOL_LIMIT,
  type NativeStage,
} from '../../contracts/src/async-scheduling.js';
/**
 * 调度运行任务并协调执行限制。
 * 按 hold、并发和准备状态领取任务并登记真实宿主工作；提交状态与停止进程分开，显式继续才解除本地停止，WAITING 不证明进程退出。
 * EN: Schedules run tasks and coordinates execution limits. Admits tasks by holds/concurrency/readiness and tracks real host work; state commits differ from process shutdown, explicit continuation clears stops and WAITING does not prove process exit.
 */
import type { Store } from '../../storage/src/index.js';
import type { Kernel } from '../../kernel/src/index.js';
import {
  AppError,
  effectiveContextWindowTokens,
  type Agent,
  type Task,
  type Run,
  type Attempt,
  type Project,
} from '../../contracts/src/index.js';
import { stable } from '../../contracts/src/identity.js';
import type {
  ExecutorRuntimeSnapshot,
  RuntimeQueueEntry,
  RuntimeQueueReason,
} from '../../contracts/src/terminal-runtime.js';
import type { RunStopCurrentResult } from '../../contracts/src/run-reads.js';
import { ExecutionPlugins, type ExecutionAdmission } from './execution-plugins.js';
import { ExecutionAdmissions } from './execution-admission.js';
import {
  accountQuotaBlocks,
  AdaptiveCapacity,
  MAX_RESIDENT_BYTES,
  preferDownstream,
} from './adaptive-capacity.js';
import { assertExecutionFields } from '../../storage/src/execution-recovery.js';
import type { SchedulingAccountUsage } from '../../storage/src/async-scheduling.js';

// SQLite 连接和查询错误没有单条业务记录归属，继续向上传递。
const isDatabaseError = (error: unknown) =>
  String((error as NodeJS.ErrnoException)?.code).startsWith('ERR_SQLITE');

interface DispatchCandidate {
  task: Task;
  run: Run;
  agent: Agent;
  admission?: ExecutionAdmission;
  asynchronous: boolean;
  stage: NativeStage;
  bytes: number;
  dependenciesReady: boolean;
  priority: number;
}

interface ActiveExecution {
  controller: AbortController;
  promise: Promise<void>;
  account: string;
  runId: string;
  bytes?: number;
  nativeModel?: boolean;
  nativeTool?: boolean;
  asynchronous?: boolean;
}

type OccupiedTask = { taskId: string; runId: string; account: string | null };

interface DispatchCapacity {
  occupied: Map<string, OccupiedTask>;
  residentsByRun: Map<string, number>;
  residents: number;
  residentBytes: number;
  models: number;
  tools: number;
  toolsByRun: Map<string, number>;
  hasBackground: boolean;
  accounts: Map<string, SchedulingAccountUsage & { pending: number }>;
}

export interface SchedulerServices {
  /**
   * 当前入口的运行归属检查，必须在驱动解析前生效。
   * EN: Checks whether the current surface owns the run before resolving a driver.
   */
  acceptRun(run: Run): boolean;
  /**
   * 执行一轮步骤；Promise 收束前该任务持续占用活动名额。
   * EN: Executes one step; the task occupies an active slot until its promise settles.
   */
  step(task: Task, signal: AbortSignal): Promise<void>;
  cancelProcesses(taskIds?: Set<string>): Promise<void>;
  disposeTools(): Promise<void>;
  backgroundWork?(): OccupiedTask[];
  maintainBackgroundWork?(): Promise<void>;
}
export interface RunControl {
  rateLimitResumeAt(task: Task): number | undefined;
  waitAtRateLimit(task: Task, rateLimit: NonNullable<Task['rateLimit']>): void;
  waitAtLimit(task: Task, code: string, message: string): void;
}
export class ExecutionScheduler implements RunControl {
  /**
   * active 是当前进程的在途执行事实，持久任务状态不能替代它判断是否还会产生副作用。
   * EN: active records actual in-flight work in this process; persistent task status alone cannot prove that side effects have stopped.
   */
  readonly active = new Map<string, ActiveExecution>();
  private timer?: ReturnType<typeof setInterval>;
  private stopped = false;
  private locallyStopped = new Set<string>();
  private stoppingRuns = new Map<string, number>();
  private ticking?: Promise<void>;
  private runtimeRevision = 0;
  private tickAgain = false;
  private pendingTick?: ReturnType<typeof setImmediate>;
  private runtimeLast = '';
  private readonly dispatchOrder = new Map<string, number>();
  private dispatchSequence = 0;
  private nativeDispatches = 0;
  private nativeAtLastLegacy = 0;
  private legacyTurn?: string;
  private memoryTurn?: string;
  private readonly adaptive = new AdaptiveCapacity();
  private capacityController = new AbortController();
  private readonly admissions = new ExecutionAdmissions();
  private closing?: Promise<void>;
  /**
   * 只读报告关闭Promise是否已建立，供直接步骤入口拒绝新的执行。
   * EN: Reports whether shutdown has begun so direct-step entry points can reject new execution.
   */
  get isClosing() {
    return !!this.closing;
  }
  /**
   * 绑定内核、固定通道和宿主回调，并设置统一准入协调器；资源和执行事实保持独立。
   * EN: Binds kernel, fixed channels, and host callbacks and establishes admission coordination while keeping resource ownership and execution facts separate.
   */
  constructor(
    readonly kernel: Kernel<Store>,
    readonly executionPlugins: ExecutionPlugins,
    private readonly services: SchedulerServices,
  ) {}
  /**
   * 启动定时调度；重复启动不创建第二个计时器。
   * EN: Starts periodic scheduling; repeated starts do not create another timer.
   */
  start() {
    if (this.closing) throw new AppError('EXECUTOR_DISPOSED', '执行器已释放');
    if (this.timer && !this.stopped) return;
    this.stopped = false;
    if (this.capacityController.signal.aborted) this.capacityController = new AbortController();
    this.timer = setInterval(() => void this.tick(), 300);
    void this.tick();
  }
  /**
   * 仅请求新一轮调度，不直接将指定运行改为 READY；状态变更由调用方先完成。
   * EN: Requests a new scheduling round without changing a run to READY; callers must commit state transitions first.
   */
  resume(_runId: string) {
    void this.tick();
  }
  /**
   * 同时检查进程内停止集合和持久暂停记录，使重启后停止意图仍有效。
   * EN: Checks both local stop state and durable holds so a stop remains effective after restart.
   */
  isLocallyStopped(runId: string) {
    return this.locallyStopped.has(runId) || !!this.kernel.store.getExecutionHold(runId);
  }
  /**
   * 只有显式授权且记录可读的启动或恢复才能解除此暂停。
   * EN: Only an explicitly authorized, readable start/resume may release this hold.
   */
  releaseLocalStop(runId: string) {
    if (this.stoppingRuns.has(runId))
      throw new AppError('STOP_IN_PROGRESS', '停止尚未完成，请稍后再显式恢复', true, null, 409);
    this.kernel.store.recovery.release(runId);
    this.locallyStopped.delete(runId);
  }
  /**
   * 先保存持久停止标记，再取消当前执行与相关进程。 interrupted 仅在所有停止动作成功时为真；部分失败仍保留调度暂停。
   * EN: Persists the durable stop before cancelling execution and related processes. interrupted is true only when every stop succeeds; partial failure still retains the scheduling hold.
   */
  async stopCurrent(runId: string): Promise<RunStopCurrentResult> {
    /**
     * 先持久化：写入失败不能确认已停止，也不能先中止现有工作。
     * EN: Persist first: a failed write must never acknowledge a durable stop or abort work.
     */
    this.kernel.store.recovery.hold(runId, 'user_stop');
    this.locallyStopped.add(runId);
    this.stoppingRuns.set(runId, (this.stoppingRuns.get(runId) ?? 0) + 1);
    try {
      const active = [...this.active.entries()].filter(([, value]) => value.runId === runId);
      for (const [, value] of active) value.controller.abort();
      const stopped = await Promise.allSettled([
        Promise.resolve().then(() => this.executionPlugins.interrupt(runId)),
        Promise.resolve().then(() => {
          const rows = this.kernel.store.db.prepare('SELECT id FROM tasks WHERE run_id=?').all(runId) as {
            id: string;
          }[];
          return this.services.cancelProcesses(
            new Set([...rows.map((row) => row.id), ...active.map(([key]) => key)]),
          );
        }),
        ...active.map(([, value]) => value.promise),
      ]);
      const interrupted = stopped.every((result) => result.status === 'fulfilled');
      // 停止信号本身不能证明工作已收束。仅在宿主确认退出后复用重启恢复逻辑，
      // 把失去执行者的任务和尝试转成可核验、可显式恢复的状态。持久停止仍然生效。
      if (
        interrupted &&
        (active.length ||
          this.kernel.store.recovery.candidates('tasks', ['RUNNING', 'VERIFYING'], runId).length ||
          this.kernel.store.recovery.candidates('requests', ['RESERVED'], runId).length) &&
        !this.services.backgroundWork?.().some((entry) => entry.runId === runId)
      ) {
        this.kernel.store.recovery.apply<Run>('runs', runId, (run) => {
          if (run.execution?.kind !== 'docker-agent') this.kernel.recover(runId);
        });
      }
      return {
        runId,
        interrupted,
        schedulingPaused: true,
        persistentPauseRecorded: true,
        localExecutionStopped: true,
        replayed: false,
        message: interrupted
          ? '本机当前执行已停止，持久停止已保存，重启后仍禁止后续调度。检查结果并修复记录后需显式恢复。'
          : '持久停止已保存，重启后仍禁止后续调度；部分当前执行未能确认停止，请核验结果或再次尝试停止。',
      };
    } finally {
      const remaining = this.stoppingRuns.get(runId)! - 1;
      if (remaining) this.stoppingRuns.set(runId, remaining);
      else this.stoppingRuns.delete(runId);
    }
  }
  /**
   * 本轮批读可执行候选。入口归属和暂停检查先于通道解析。
   * EN: Read runnable candidates in batches, checking surface ownership and holds before resolving channels.
   */
  private loadCandidates(ids: readonly string[], blocked?: Set<string>): DispatchCandidate[] {
    const store = this.kernel.store;
    // 诊断快照只跳过坏记录。真正派发时用权威归属复核坏行，持久暂停所属运行。
    const batch = <T>(table: 'tasks' | 'agents' | 'runs', keys: readonly string[]) =>
      store.getMany<T>(table, keys, {
        validate: (row, value) => assertExecutionFields(table, row.id, row, value),
        onReadFailure: (key, error) => {
          if (isDatabaseError(error)) throw error;
          if (blocked) store.recovery.apply(table, key, () => {}, true);
        },
      });
    const tasks = batch<Task>('tasks', ids);
    const runIds = [...new Set([...tasks.values()].map((task) => task.runId))];
    const runs = batch<Run>('runs', runIds);
    const projects = store.getMany<Project>(
      'projects',
      [...new Set([...runs.values()].flatMap((run) => (run.projectId ? [run.projectId] : [])))],
      {
        validate: (row, project) => {
          if (project.id !== row.id || project.revision !== row.revision)
            throw new Error('项目记录归属不一致');
        },
        onReadFailure: (projectId, error) => {
          if (isDatabaseError(error)) throw error;
          if (blocked)
            for (const run of runs.values())
              if (run.projectId === projectId) {
                store.recovery.hold(run.id, 'recovery_unreadable');
                blocked.add(run.id);
              }
        },
      },
    );
    const holds = store.getExecutionHolds(runIds);
    const available = new Map(
      [...runs].filter(
        ([key, run]) =>
          this.services.acceptRun(run) &&
          !this.locallyStopped.has(key) &&
          !holds.has(key) &&
          !blocked?.has(key) &&
          !run.archived &&
          ['READY', 'RUNNING'].includes(run.status) &&
          (!run.projectId || projects.get(run.projectId)?.archived === false),
      ),
    );
    const ready = ids.flatMap((key) => {
      const task = tasks.get(key);
      if (!task || task.status !== 'READY' || this.active.has(key)) return [];
      const run = available.get(task.runId);
      return run ? [{ task, run }] : [];
    });
    const agents = batch<Agent>('agents', [...new Set(ready.map(({ task }) => task.agentId))]);
    const missingAgentRuns = new Set<string>();
    for (const { task, run } of ready) {
      const agent = agents.get(task.agentId);
      if (agent && agent.taskId === task.id && agent.runId === run.id) continue;
      missingAgentRuns.add(run.id);
      if (blocked) {
        blocked.add(run.id);
        store.recovery.apply('tasks', task.id, () => {}, true);
      }
    }
    const details = new Map(
      store.scheduling.candidateDetails(ready.map(({ task }) => task.id)).map((item) => [item.taskId, item]),
    );
    const candidates = ready.flatMap(({ task, run }) => {
      const agent = agents.get(task.agentId);
      const detail = details.get(task.id);
      if (!agent || !detail || missingAgentRuns.has(run.id)) return [];
      const stage = detail.stage;
      const asynchronous = run.limits.scheduling === 'async' && run.execution?.kind !== 'docker-agent';
      return [
        {
          task,
          run,
          agent,
          stage,
          asynchronous,
          admission: this.executionPlugins.forRun(run).admission,
          priority: asynchronous ? detail.downstreamPriority : 0,
          dependenciesReady: detail.dependenciesReady,
          bytes:
            stage === 'model'
              ? (effectiveContextWindowTokens(agent) + agent.providerBinding.outputLimit) * 16 + 1024 * 1024
              : 256 * 1024,
        },
      ];
    });
    return candidates.sort(
      (left, right) =>
        (this.dispatchOrder.get(left.task.id) ?? 0) - (this.dispatchOrder.get(right.task.id) ?? 0),
    );
  }

  /**
   * 只汇总一次活动事实和账号账本；每次派发同步登记占用，避免同轮多次使用同一容量。
   * EN: Snapshot active work and account ledgers once per pass; record admissions synchronously to avoid double use.
   */
  private dispatchCapacity(
    candidates: readonly DispatchCandidate[],
    background: readonly OccupiedTask[],
  ): DispatchCapacity {
    const occupied = new Map(background.map((entry) => [entry.taskId, entry]));
    const modelIds: string[] = [];
    const modelsByAccount = new Map<string, number>();
    const residentsByRun = new Map<string, number>();
    let residentBytes = 0;
    const toolsByRun = new Map<string, number>();
    let tools = 0;
    for (const [key, work] of this.active) {
      occupied.set(key, { taskId: key, runId: work.runId, account: work.account });
      residentsByRun.set(work.runId, (residentsByRun.get(work.runId) ?? 0) + 1);
      residentBytes += work.bytes ?? 0;
      if (work.nativeTool) {
        tools++;
        toolsByRun.set(work.runId, (toolsByRun.get(work.runId) ?? 0) + 1);
      }
      if (work.nativeModel) {
        modelIds.push(key);
        modelsByAccount.set(work.account, (modelsByAccount.get(work.account) ?? 0) + 1);
      }
    }
    const accounts = new Set<string>();
    for (const candidate of candidates)
      if (candidate.asynchronous && candidate.stage === 'model')
        accounts.add(candidate.agent.providerBinding.account);
    const usage = this.kernel.store.scheduling.accountUsage([...accounts], modelIds, Date.now() - 60000);
    const projected = new Map(
      usage.map((row) => [
        row.account,
        { ...row, pending: Math.max(0, (modelsByAccount.get(row.account) ?? 0) - row.activeReservations) },
      ]),
    );
    return {
      occupied,
      residentsByRun,
      residentBytes,
      residents: this.active.size,
      models: modelIds.length,
      tools,
      toolsByRun,
      hasBackground: background.length > 0,
      accounts: projected,
    };
  }

  private queueReason(candidate: DispatchCandidate, capacity: DispatchCapacity): RuntimeQueueReason {
    const { task, run, asynchronous, stage, bytes, admission } = candidate;
    const binding = candidate.agent.providerBinding;
    const self = capacity.occupied.has(task.id) ? 1 : 0;
    if (capacity.residents >= ASYNC_RESIDENT_LIMIT || (!asynchronous && capacity.occupied.size - self >= 4))
      return 'global-concurrency';
    const occupied = asynchronous
      ? []
      : [...capacity.occupied.values()].filter((entry) => entry.taskId !== task.id);
    const runResidents = asynchronous
      ? (capacity.residentsByRun.get(run.id) ?? 0)
      : occupied.filter((entry) => entry.runId === run.id).length;
    if (runResidents >= run.limits.concurrency) return 'run-concurrency';
    if (!candidate.dependenciesReady) return 'dependencies';
    const preparation = this.admissions.reason(admission);
    if (preparation) return preparation;
    const unavailable = admission?.unavailable(run);
    if (unavailable) return unavailable;
    if (asynchronous) {
      if (
        capacity.residentBytes + bytes > MAX_RESIDENT_BYTES ||
        (capacity.residents > 0 && capacity.residentBytes + bytes > this.adaptive.memoryLimit)
      )
        return 'resident-memory';
      // 异步工具阶段每次只运行一个调用。仍有后台作业时保留读取和取消入口，由网关逐项判定。
      // EN: One call per async tool stage. With background jobs, let the gateway preserve read/cancel access.
      if (
        stage === 'tools' &&
        !capacity.hasBackground &&
        (capacity.tools >= ASYNC_TOOL_LIMIT ||
          (capacity.toolsByRun.get(run.id) ?? 0) >= run.limits.toolConcurrency)
      )
        return 'tool-concurrency';
      if (stage === 'model') {
        const account = capacity.accounts.get(binding.account);
        if (account) {
          if (account.reserved + account.pending >= binding.concurrency) return 'account-concurrency';
          if (accountQuotaBlocks(binding, account, account.pending)) return 'account-rate-limit';
        }
        if (capacity.models >= this.adaptive.modelLimit) return 'global-concurrency';
      }
    } else if (
      occupied.filter((entry) => entry.account === null || entry.account === binding.account).length >=
      binding.concurrency
    )
      return 'account-concurrency';
    return admission?.reason(task, run) ?? 'ready';
  }

  /**
   * 原生持续占用时为可准入的旧模式候选让位，等待已有槽位释放。
   * EN: Yield to eligible legacy work under sustained native occupancy while admitted work drains.
   */
  private updateLegacyTurn(
    candidates: readonly DispatchCandidate[],
    capacity: DispatchCapacity,
    background: readonly OccupiedTask[],
  ) {
    if (this.nativeDispatches - this.nativeAtLastLegacy < 4) return;
    const legacy = candidates.filter(({ asynchronous }) => !asynchronous);
    if (!legacy.length) {
      this.legacyTurn = undefined;
      return;
    }
    const occupied = new Map(background.map((entry) => [entry.taskId, entry]));
    for (const [taskId, entry] of capacity.occupied)
      if (this.active.get(taskId)?.asynchronous !== true) occupied.set(taskId, entry);
    const afterDrain = { ...capacity, occupied, residents: occupied.size };
    this.legacyTurn = legacy.find(
      (candidate) => this.queueReason(candidate, afterDrain) === 'ready',
    )?.task.id;
  }

  /**
   * 旧模式保留原派发位次；原生候选在自己的位次内选择有下游影响的步骤，定期让位给轮转队首。
   * EN: Preserve legacy positions. Prioritize downstream impact within native positions and regularly yield to rotation.
   */
  private visitCandidates(
    candidates: readonly DispatchCandidate[],
    visit: (candidate: DispatchCandidate, rotationTurn?: boolean) => boolean,
  ) {
    const fifo = candidates.filter((candidate) => candidate.asynchronous);
    const priority = [...fifo].sort((left, right) => right.priority - left.priority);
    const seen = new Set<string>();
    let nextFifo = 0;
    let nextPriority = 0;
    let nativeDispatches = this.nativeDispatches;
    for (const candidate of candidates) {
      if (!candidate.asynchronous) {
        visit(candidate);
        continue;
      }
      const preferPriority = preferDownstream(nativeDispatches);
      while (preferPriority ? nextPriority < priority.length : nextFifo < fifo.length) {
        const next = preferPriority ? priority[nextPriority++]! : fifo[nextFifo++]!;
        if (seen.has(next.task.id)) continue;
        seen.add(next.task.id);
        if (!visit(next, !preferPriority)) continue;
        nativeDispatches++;
        break;
      }
    }
  }
  /**
   * 返回队列和活动任务快照；可按运行过滤，revision 随整体状态变化递增。
   * EN: Returns queue and active-task snapshots, optionally scoped to a run; revision advances when snapshot content changes.
   */
  runtimeSnapshot(runId?: string): ExecutorRuntimeSnapshot {
    const queue: RuntimeQueueEntry[] = [];
    const background = this.services.backgroundWork?.() ?? [];
    const candidates = this.loadCandidates(this.kernel.store.scheduling.candidates(ASYNC_QUEUE_BATCH, runId));
    const capacity = this.dispatchCapacity(candidates, background);
    this.visitCandidates(candidates, (candidate) => {
      const { task, run } = candidate;
      const reason = this.queueReason(candidate, capacity);
      queue.push({
        runId: run.id,
        taskId: task.id,
        position: queue.length + 1,
        reason:
          candidate.asynchronous && reason === 'ready'
            ? this.legacyTurn
              ? 'global-concurrency'
              : this.memoryTurn && this.memoryTurn !== task.id
                ? 'resident-memory'
                : reason
            : reason,
        ...this.executionPlugins.forRun(run).queueMetadata?.(run),
      });
      return true;
    });
    const occupied = [...capacity.occupied.values()];
    const activeTaskIds = [...capacity.occupied.keys()];
    const queuedTotal = this.kernel.store.scheduling.countReady(runId);
    const serialized = stable({ queue, activeTaskIds, queuedTotal });
    if (serialized !== this.runtimeLast) {
      this.runtimeLast = serialized;
      this.runtimeRevision++;
    }
    return {
      revision: this.runtimeRevision,
      queuedTotal,
      queueTruncated: queuedTotal > queue.length,
      residentLimit: ASYNC_RESIDENT_LIMIT,
      queue: queue.filter((entry) => !runId || entry.runId === runId),
      activeTaskIds: activeTaskIds.filter(
        (key) => !runId || occupied.find((entry) => entry.taskId === key)?.runId === runId,
      ),
    };
  }
  /**
   * 中断运行，或只中断指定任务及其后代，并等待进程取消完成。
   * EN: Interrupts a run or a selected task and its descendants, waiting for process cancellation to finish.
   */
  async interrupt(runId: string, taskId?: string) {
    const tasks = taskId
      ? new Set(this.kernel.descendants(this.kernel.store.require<Task>('tasks', taskId)).map((t) => t.id))
      : undefined;
    const active = [...this.active.entries()].filter(
      ([key, value]) => value.runId === runId && (!tasks || tasks.has(key)),
    );
    for (const [, value] of active) value.controller.abort();
    const stopped = await Promise.allSettled([
      Promise.resolve().then(() => this.executionPlugins.interrupt(runId, taskId)),
      Promise.resolve().then(() =>
        this.services.cancelProcesses(
          tasks ?? new Set(this.kernel.store.all<Task>('tasks', runId).map((t) => t.id)),
        ),
      ),
      Promise.allSettled(active.map(([, value]) => value.promise)),
    ]);
    const error = stopped.find((result) => result.status === 'rejected');
    if (error?.status === 'rejected') throw error.reason;
  }
  /**
   * 停止新调度并共享关闭过程，重复调用返回同一 Promise。
   * EN: Stops new scheduling and shares one shutdown process; repeated calls return the same promise.
   */
  dispose(): Promise<void> {
    if (this.closing) return this.closing;
    this.stopped = true;
    this.capacityController.abort();
    if (this.timer) clearInterval(this.timer);
    this.clearPendingTick();
    return (this.closing = Promise.resolve().then(() => this.close()));
  }
  /**
   * 先保存可调度运行的暂停，再取消在途工作、等待准备阶段收束，最后释放驱动和工具。 每个阶段收集异常而非遇首错退出，确保某条损坏记录不会跳过其他进程的停止。
   * EN: Persists pauses for schedulable runs, cancels active work, drains preparation, then releases drivers and tools. Each stage collects errors instead of exiting on the first failure, so one corrupt record cannot skip stopping other processes.
   */
  private async close() {
    const errors: unknown[] = [];
    /**
     * 等待一组关闭动作全部结束，把各失败加入错误集合而不提前跳过其他资源清理。
     * EN: Waits for every shutdown action in a group and records each failure without skipping other cleanup.
     */
    const settle = async (work: Promise<unknown>[]) => {
      for (const result of await Promise.allSettled(work))
        if (result.status === 'rejected') errors.push(result.reason);
    };
    try {
      for (const run of this.kernel.store.stateCandidates<Run>('runs', ['READY', 'RUNNING'], {
        excludeRunIds: [...this.locallyStopped],
        excludeExecutionHolds: true,
      })) {
        try {
          if (this.services.acceptRun(run) && ['READY', 'RUNNING'].includes(run.status))
            this.kernel.action(run.id, 'pause');
        } catch (error) {
          errors.push(error);
        }
      }
    } catch (error) {
      errors.push(error);
    }
    const active = [...this.active.values()];
    /**
     * 即使较慢准入检查仍在收束，也要立即观察任务失败。
     * EN: Observe task failures immediately, even while a slower admission check is still draining.
     */
    const draining = settle(active.map((value) => value.promise));
    for (const value of active) value.controller.abort();
    /**
     * 关闭开始时准入过程可能仍在使用驱动，须先等待调度器收束。
     * EN: Admission can still be using a driver while shutdown begins. Drain the scheduler first.
     */
    await settle([
      this.ticking ?? Promise.resolve(),
      Promise.resolve().then(() => this.services.cancelProcesses()),
    ]);
    await settle([Promise.resolve().then(() => this.executionPlugins.dispose()), draining]);
    await settle([Promise.resolve().then(() => this.services.disposeTools())]);
    if (errors.length) throw new AggregateError(errors, '执行器退出未完全成功');
  }
  private clearPendingTick() {
    if (this.pendingTick) clearImmediate(this.pendingTick);
    this.pendingTick = undefined;
  }
  // 同一轮事件循环中完成的步骤只触发一次补位，显式操作仍可立即调度。
  // EN: Coalesce completed steps until the next check phase. Explicit controls still dispatch immediately.
  private requestTick() {
    if (this.stopped || this.pendingTick) return;
    if (this.ticking) {
      this.tickAgain = true;
      return;
    }
    this.pendingTick = setImmediate(() => {
      this.pendingTick = undefined;
      void this.tick();
    });
  }
  /**
   * 合并重叠的调度请求；一轮完成后允许下一轮重新读取状态。
   * EN: Coalesces overlapping scheduling requests; a completed round allows the next round to reread state.
   */
  tick(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    this.clearPendingTick();
    if (this.ticking) {
      this.tickAgain = true;
      return this.ticking;
    }
    return (this.ticking ??= Promise.resolve()
      .then(() => this.schedule())
      .finally(() => {
        this.ticking = undefined;
        if (this.tickAgain && !this.stopped) {
          this.tickAgain = false;
          this.requestTick();
        }
      }));
  }
  /**
   * 处理待应用消息、限流恢复及时间预算，再并发准备本轮通道。 不需要准备资源的候选可立即派发；每个资源域就绪后再次检查候选。
   * EN: Applies pending messages, rate-limit recovery, and time budgets, then prepares channels concurrently. Resource-free candidates may dispatch immediately; each prepared domain triggers another candidate check.
   */
  private async schedule() {
    if (this.stopped) return;
    try {
      await this.services.maintainBackgroundWork?.();
      if (this.stopped) return;
      this.adaptive.observe();
      const blocked = new Set<string>();
      const isolate = (runId: string, error: unknown) => {
        if (isDatabaseError(error)) throw error;
        blocked.add(runId);
        // 维护阶段也可能读到损坏的依赖或待办。只对能复核的损坏登记持久暂停。
        try {
          this.kernel.store.recovery.assertReadable(runId);
        } catch (failure) {
          if (failure instanceof AppError && failure.code === 'RECOVERY_UNREADABLE') return;
          throw failure;
        }
        console.error('运行维护失败：', runId, error instanceof Error ? error.message : error);
      };
      for (let run of this.kernel.store
        .schedulerRunCandidates(Date.now(), [...this.locallyStopped], isolate)
        .filter(
          (r) => this.services.acceptRun(r) && !r.archived && !['DONE', 'CANCELLED'].includes(r.status),
        )) {
        if (this.isLocallyStopped(run.id)) continue;
        try {
          if (run.projectId) {
            try {
              if (this.kernel.store.require<Project>('projects', run.projectId).archived) continue;
            } catch (error) {
              if (isDatabaseError(error)) throw error;
              this.kernel.store.recovery.hold(run.id, 'recovery_unreadable');
              blocked.add(run.id);
              continue;
            }
          }
          if (
            this.kernel.store.hasPendingInbox(run.id) &&
            ![...this.active.values()].some((a) => a.runId === run.id)
          ) {
            /**
             * 先应用安全的项目反馈，再检查保持累计的时间预算。
             * EN: Apply safe project feedback before checking its unchanged cumulative time budget.
             */
            this.kernel.applyInbox(run.id);
            run = this.kernel.store.require<Run>('runs', run.id);
          }
          this.resumeRateLimited(run.id);
          run = this.kernel.store.require<Run>('runs', run.id);
          if (
            run.startedAt &&
            Date.now() - run.startedAt >= run.limits.maxMinutes * 60000 &&
            ['READY', 'RUNNING'].includes(run.status)
          ) {
            for (const t of this.kernel.store
              .stateCandidates<Task>('tasks', ['READY', 'RUNNING'], { runId: run.id })
              .filter((t) => ['READY', 'RUNNING'].includes(t.status)))
              this.waitAtLimit(t, 'TIME_BUDGET', '运行时间达到上限');
            await this.interrupt(run.id);
          }
        } catch (error) {
          isolate(run.id, error);
        }
      }
      const reservedTurns = [this.legacyTurn, this.memoryTurn].filter((id): id is string => !!id);
      const ids = this.kernel.store.tx(() =>
        this.kernel.store.scheduling.candidates(ASYNC_QUEUE_BATCH - reservedTurns.length, undefined, true),
      );
      for (const turn of reservedTurns) if (!ids.includes(turn)) ids.unshift(turn);
      const candidates = new Set(ids);
      for (const taskId of this.dispatchOrder.keys())
        if (!candidates.has(taskId) && !this.active.has(taskId)) this.dispatchOrder.delete(taskId);
      const background = this.services.backgroundWork?.() ?? [];
      const initial = this.loadCandidates(ids, blocked);
      const admissions = new Set<ExecutionAdmission>();
      for (const { admission } of initial) if (admission) admissions.add(admission);
      const dispatched = new Set<string>();
      if (!admissions.size) {
        this.dispatchReady(initial, background, dispatched);
        return;
      }
      /**
       * 所有准备完成回调共用本轮 dispatched；同一候选不能被多个就绪回调重复启动。
       * EN: All preparation callbacks share dispatched for this round, so multiple ready callbacks cannot launch the same candidate twice.
       */
      const dispatch = () => {
        const currentBackground = this.services.backgroundWork?.() ?? [];
        const current = this.loadCandidates(
          ids.filter((key) => !dispatched.has(key)),
          blocked,
        );
        this.dispatchReady(current, currentBackground, dispatched);
      };
      const preparing = this.admissions.prepare(
        admissions,
        this.capacityController.signal,
        dispatch,
        (error) => console.error('执行环境检查失败：', error instanceof Error ? error.message : error),
      );
      /**
       * 无需资源的任务立即启动；每个就绪通道按原候选顺序再检查一次。
       * EN: Resource-free tasks start now; each prepared channel gets another pass in candidate order.
       */
      const results = await Promise.allSettled([preparing, Promise.resolve().then(dispatch)]);
      const errors = results.filter((result) => result.status === 'rejected');
      if (errors.length)
        throw new AggregateError(
          errors.map((result) => result.reason),
          '执行通道派发失败',
        );
    } catch (error) {
      console.error('调度错误：', error instanceof Error ? error.message : error);
    }
  }
  /**
   * 派发前重新读取任务与运行状态，预约通道资源，并在步骤结束后释放。
   * EN: Rereads task and run state before dispatch, reserves channel resources, and releases them after the step.
   */
  private dispatchReady(
    candidates: readonly DispatchCandidate[],
    background: readonly OccupiedTask[],
    dispatched: Set<string>,
  ) {
    if (this.stopped) return;
    const capacity = this.dispatchCapacity(candidates, background);
    this.updateLegacyTurn(candidates, capacity, background);
    if (this.memoryTurn) {
      const head = candidates.find(({ task }) => task.id === this.memoryTurn);
      const reason = head && this.queueReason(head, capacity);
      if (reason !== 'ready' && reason !== 'resident-memory') this.memoryTurn = undefined;
    }
    this.visitCandidates(candidates, (candidate, rotationTurn) => {
      if (this.stopped) return false;
      const { task, run, agent, admission, stage, asynchronous, bytes } = candidate;
      if (
        dispatched.has(task.id) ||
        this.active.has(task.id) ||
        (asynchronous && (this.legacyTurn || (this.memoryTurn && this.memoryTurn !== task.id)))
      )
        return false;
      const reason = this.queueReason(candidate, capacity);
      const nativeModel = asynchronous && stage === 'model';
      if (reason !== 'ready') {
        if (nativeModel && reason === 'account-rate-limit') {
          const usage = capacity.accounts.get(agent.providerBinding.account);
          if (usage) this.deferExhaustedAccount(candidate, usage);
        }
        // 轮转队首仅因驻留内存受阻时允许它等到现有任务释放，避免反复由轻量任务补位。
        // EN: Let a rotation head blocked solely by resident memory wait for admitted work to drain.
        if (
          rotationTurn &&
          reason === 'resident-memory' &&
          bytes <= MAX_RESIDENT_BYTES &&
          this.queueReason(candidate, { ...capacity, residentBytes: 0, residents: 0 }) === 'ready'
        )
          this.memoryTurn = task.id;
        if (
          nativeModel &&
          reason === 'global-concurrency' &&
          this.active.size < ASYNC_RESIDENT_LIMIT &&
          capacity.models >= this.adaptive.modelLimit
        )
          this.adaptive.limitReached();
        return false;
      }
      if (this.isLocallyStopped(run.id)) return false;
      if (admission && !admission.acquire(task, run)) {
        if (this.legacyTurn === task.id) this.legacyTurn = undefined;
        if (this.memoryTurn === task.id) this.memoryTurn = undefined;
        return false;
      }
      const controller = new AbortController();
      const account = agent.providerBinding.account;
      dispatched.add(task.id);
      if (this.memoryTurn === task.id) this.memoryTurn = undefined;
      this.dispatchOrder.set(task.id, ++this.dispatchSequence);
      if (asynchronous) this.nativeDispatches++;
      else {
        this.nativeAtLastLegacy = this.nativeDispatches;
        this.legacyTurn = undefined;
      }
      const promise = Promise.resolve()
        .then(() => {
          if (!controller.signal.aborted) return this.services.step(task, controller.signal);
        })
        .catch((error) => this.fail(task, error))
        .finally(() => {
          this.active.delete(task.id);
          admission?.release(task.id);
          this.requestTick();
        });
      this.active.set(task.id, {
        controller,
        promise,
        account,
        runId: task.runId,
        bytes,
        nativeModel,
        nativeTool: asynchronous && stage === 'tools',
        asynchronous,
      });
      capacity.residents++;
      capacity.occupied.set(task.id, { taskId: task.id, runId: task.runId, account });
      capacity.residentsByRun.set(run.id, (capacity.residentsByRun.get(run.id) ?? 0) + 1);
      capacity.residentBytes += bytes;
      if (asynchronous && stage === 'tools') {
        capacity.tools++;
        capacity.toolsByRun.set(run.id, (capacity.toolsByRun.get(run.id) ?? 0) + 1);
      }
      if (nativeModel) {
        capacity.models++;
        const usage = capacity.accounts.get(account);
        if (usage) usage.pending++;
      }
      return true;
    });
  }
  /**
   * 只有已入账的额度不足才记录倒计时。仍在途的 Token 可能在结算时释放，
   * 预计用量只影响本轮派发。最近的分钟窗口变化后再核实，不创建请求或消耗重试次数。
   * EN: Persist only a known deficit. Reservations may shrink at settlement, and projected
   * usage only affects this pass. Recheck at the first expiry without consuming a request or retry.
   */
  private deferExhaustedAccount({ task, run, agent }: DispatchCandidate, usage: SchedulingAccountUsage) {
    const binding = agent.providerBinding;
    const resumeAt = usage.nextExpiry;
    if (
      !resumeAt ||
      resumeAt <= Date.now() ||
      (usage.requests < binding.rpm &&
        (usage.reserved > 0 || usage.tokens + binding.outputLimit <= binding.tpm))
    )
      return;
    const store = this.kernel.store;
    store.tx(() => {
      if (this.isLocallyStopped(run.id)) return;
      const current = store.get<Task>('tasks', task.id);
      const latest = store.get<Run>('runs', run.id);
      if (
        !current ||
        current.status !== 'READY' ||
        current.revision !== task.revision ||
        !latest ||
        latest.archived ||
        !['READY', 'RUNNING'].includes(latest.status) ||
        current.contractVersion !== latest.contract.version ||
        store.scheduling.stage(task.id) !== 'model'
      )
        return;
      this.kernel.waitAtRateLimit(current, {
        ...current.rateLimit,
        resumeAt,
        source: 'account',
      });
    });
  }
  /**
   * 优先读取结构化限流信息；旧记录仅在没有新字段时使用 result.resumeAt。
   * EN: Prefers structured rate-limit state; legacy result.resumeAt is used only when the new field is absent.
   */
  rateLimitResumeAt(task: Task) {
    const legacy =
      task.result && typeof task.result === 'object'
        ? (task.result as { resumeAt?: unknown }).resumeAt
        : undefined;
    const value = task.rateLimit === undefined ? legacy : task.rateLimit?.resumeAt;
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
  }
  /**
   * 先将已到期的限流等待任务转为 READY，再协调依赖并决定是否恢复运行；真正派发仍核对依赖。
   * 本地停止或归档运行不在这里恢复，未到期任务保留冷却状态。
   * EN: Release expired rate-limit task waits into READY, then reconcile dependencies and decide
   * whether the run can resume; actual dispatch still checks dependencies. Locally stopped or
   * archived runs are not resumed here, and future task cooldowns remain intact.
   */
  private resumeRateLimited(runId: string) {
    if (this.isLocallyStopped(runId)) return;
    this.kernel.store.tx(() => {
      const store = this.kernel.store;
      let run = store.require<Run>('runs', runId);
      if (run.archived || (run.projectId && store.require<Project>('projects', run.projectId).archived))
        return;
      if (
        ['READY', 'RUNNING'].includes(run.status) ||
        (run.status === 'WAITING' && run.reason === 'rate_limit')
      )
        for (const task of store.stateCandidates<Task>('tasks', ['WAITING'], {
          runId: run.id,
          waitReasons: ['rate_limit'],
          resumeBefore: Date.now(),
          limit: ASYNC_QUEUE_BATCH,
        })) {
          const resumeAt = this.rateLimitResumeAt(task);
          if (resumeAt === undefined || resumeAt > Date.now() || this.active.has(task.id)) continue;
          if (task.status === 'WAITING' && task.waitReason === 'rate_limit')
            this.kernel.updateTask(task, 'READY', { waitReason: undefined });
        }
      /**
       * 选择到期可执行分支前先协调依赖，使本轮恢复的依赖能够及时生效， 同时不唤醒仍处于未来冷却期的无关任务。
       * EN: Reconcile dependencies before selecting an expired runnable branch, so a recovered dependency resumes it in this tick without reviving an unrelated future cooldown.
       */
      this.kernel.wakeChildren(run.id);
      run = store.require<Run>('runs', runId);
      if (
        run.status === 'WAITING' &&
        run.reason === 'rate_limit' &&
        store
          .stateCandidates<Task>('tasks', ['READY'], { runId: run.id, resumeBefore: Date.now() })
          .some((task) => {
            const resumeAt = this.rateLimitResumeAt(task);
            return (
              task.status === 'READY' &&
              resumeAt !== undefined &&
              resumeAt <= Date.now() &&
              !this.active.has(task.id) &&
              this.kernel
                .dependencies(task)
                .every((key) => store.require<Task>('tasks', key).status === 'DONE')
            );
          })
      )
        this.kernel.updateRun(run, { status: 'READY', reason: undefined });
    });
  }
  /**
   * 仅对仍在 RUNNING 的任务写限流等待，避免迟到请求覆盖用户暂停或取消。
   * EN: Writes rate-limit waiting only for tasks still RUNNING, preventing late responses from overwriting user pauses or cancellations.
   */
  waitAtRateLimit(task: Task, rateLimit: NonNullable<Task['rateLimit']>) {
    this.kernel.store.tx(() => {
      const current = this.kernel.store.require<Task>('tasks', task.id);
      if (current.status !== 'RUNNING') return;
      this.kernel.waitAtRateLimit(current, rateLimit);
    });
  }
  /**
   * 累计预算等硬限制转为 limit 等待并记录事件；重复的同类等待不反复推进版本。
   * EN: Converts cumulative hard limits into a limit wait and records events; repeated identical waits do not keep advancing revisions.
   */
  waitAtLimit(task: Task, code: string, message: string) {
    this.kernel.store.tx(() => {
      const current = this.kernel.store.require<Task>('tasks', task.id);
      if (current.status === 'WAITING' && current.waitReason === 'limit') return;
      this.kernel.wait(current, 'limit');
      this.kernel.event(current.runId, 'limit.reached', { taskId: current.id, code, message }, current.id);
    });
  }
  /**
   * 步骤异常按语义分类：订阅额度/预算进入可解释等待，其余标记任务与活动尝试失败。 已等待、完成或取消的任务不再覆盖，避免异常回调破坏用户刚提交的状态。
   * EN: Classifies step failures: subscription and budget limits become explanatory waits; other failures mark the task and active attempt failed. Tasks already waiting, completed, or cancelled are not overwritten, protecting concurrent user changes.
   */
  fail(task: Task, error: unknown) {
    if (error instanceof AppError && ['STALE_EXECUTION', 'EXECUTION_OWNED'].includes(error.code)) return;
    const store = this.kernel.store;
    const current = store.require<Task>('tasks', task.id);
    if (['WAITING', 'CANCELLED', 'DONE'].includes(current.status)) return;
    const e = error instanceof Error ? error : new Error(String(error));
    store.tx(() => {
      if (e instanceof AppError && e.code === 'CHATGPT_USAGE_LIMIT')
        this.kernel.wait(current, 'subscription_limit');
      else if (
        e instanceof AppError &&
        (/BUDGET|CONTEXT_LIMIT|TIME_BUDGET/.test(e.code) || e.code === 'ACCOUNT_TOKEN_LIMIT')
      )
        this.waitAtLimit(current, e.code, e.message);
      else {
        this.kernel.updateTask(current, 'FAILED', {
          result: { error: e.message, code: e instanceof AppError ? e.code : 'EXECUTOR_ERROR' },
        });
        const attemptId = store.scheduling.attemptIds(task.id, ['ACTIVE'])[0];
        const a = attemptId ? store.require<Attempt>('attempts', attemptId) : undefined;
        if (a) store.put('attempts', { ...a, status: 'FAILED', lease: null, error: e.message });
        const run = store.require<Run>('runs', task.runId);
        if (task.id === run.rootTaskId) this.kernel.updateRun(run, { status: 'FAILED', reason: e.message });
      }
      this.kernel.event(
        task.runId,
        'error',
        { code: e instanceof AppError ? e.code : 'EXECUTOR_ERROR', message: e.message },
        task.id,
      );
    });
  }
}
