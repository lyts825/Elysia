import {
  ContextPolicy,
  ContextRuntimeMetrics,
  minimumContextWindowTokens,
  effectiveContextWindowTokens,
  CONTEXT_SAFETY_TOKENS,
  CONTEXT_MAX_WINDOW_TOKENS,
  CONTEXT_TOKEN_UNIT,
  invariant,
  toolCallsClosed,
  type Run,
  type Task,
  type Agent,
  type ProviderConfig,
  type Project,
  type Operation,
  type ContextProjection,
  type ContextSnapshot,
} from '../../contracts/src/index.js';
import { stable } from '../../contracts/src/identity.js';
import type { Kernel } from './index.js';

export class KernelContext {
  constructor(
    private readonly kernel: Pick<
      Kernel,
      | 'store'
      | 'history'
      | 'permissions'
      | 'updateTask'
      | 'updateRun'
      | 'event'
      | 'contextConfigureReason'
      | 'contextForAgents'
      | 'contextMetrics'
      | 'contextSnapshot'
      | 'validateContextPolicy'
    >,
  ) {}

  /**
   * 只采用与当前代理、会话、窗口和策略一致的最新有效指标。
   *
   * EN: Uses only the latest valid metrics matching the current agent, session, window, and policy.
   */
  contextMetrics(agent: Agent): ContextRuntimeMetrics | null {
    const event = this.kernel.store.latestEvent(agent.runId, agent.taskId, 'context.updated');
    const candidates = [
      event?.payload,
      this.kernel.store.latestTaskRequest(agent.runId, agent.taskId, false)?.manifest.contextWindow,
    ];
    const policy = agent.contextPolicy ?? { mode: 'managed' as const };
    return (
      candidates
        .map((candidate) => ContextRuntimeMetrics.safeParse(candidate))
        .filter((parsed) => parsed.success)
        .map((parsed) => parsed.data!)
        .filter(
          (metrics) =>
            metrics.agentId === agent.id &&
            metrics.taskId === agent.taskId &&
            metrics.sessionId === agent.sessionId &&
            metrics.agentRevision >= (agent.contextPolicyRevision ?? 0) &&
            stable(metrics.policy) === stable(policy) &&
            metrics.windowTokens === effectiveContextWindowTokens(agent) &&
            metrics.providerLimit === agent.providerBinding.contextLimit,
        )
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? null
    );
  }
  /**
   * 请求或操作仍在执行、结果未知或工具配对未结束时，不允许调整窗口。
   *
   * EN: Window changes are disallowed while requests/operations are active, billing is unknown, or tool pairing is incomplete.
   */
  contextConfigureReason(run: Run, task: Task): string | null {
    return this.contextBlock(run, task, this.contextArchived(run));
  }
  private contextArchived(run: Run) {
    return (
      !!run.archived ||
      (!!run.projectId && !!this.kernel.store.require<Project>('projects', run.projectId).archived)
    );
  }
  private contextBlock(run: Run, task: Task, archived: boolean, agent?: Agent): string | null {
    if (archived) return '请先恢复归档的对话或项目';
    if (['DONE', 'CANCELLED'].includes(run.status) || ['DONE', 'CANCELLED'].includes(task.status))
      return '任务已结束，上下文配置仅供查看';
    if (['RUNNING', 'VERIFYING'].includes(task.status)) return '请先暂停代理并等待当前请求和操作结束';
    const requests = this.kernel.store.requestLedger({ runId: run.id, taskId: task.id });
    const operations = this.kernel.store.scheduling
      .operationIds(task.id)
      .map((key) => this.kernel.store.require<Operation>('tool_operations', key));
    if (requests.some((r) => r.status === 'RESERVED') || operations.some((o) => o.status === 'INTENT'))
      return '该代理仍在执行，请等待当前请求和操作结束';
    if (requests.some((r) => r.status === 'UNKNOWN') || operations.some((o) => o.status === 'UNCERTAIN'))
      return '请先核验该代理的请求用量或操作结果';
    const history = agent
      ? this.kernel.store.sessionMessages(run.id, agent.sessionId)
      : this.kernel.history(task);
    if (!toolCallsClosed(history)) return '该代理的工具结果尚未完整返回，请先完成或核验当前操作';
    return null;
  }
  /**
   * 汇总运行内各代理的窗口配置、有效运行指标和可编辑原因，供界面一次读取。
   * 尚无有效指标时用 null 表达未知，不把估算缺失当作零用量。
   *
   * EN: Summarizes agent window policies, valid runtime metrics, and editability for one UI read. Missing valid metrics remain null, not zero usage.
   */
  contextSnapshot(runId: string, agentIds?: string[]): ContextSnapshot {
    const run = this.kernel.store.require<Run>('runs', runId);
    const agents = agentIds
      ? agentIds.map((key) => this.kernel.store.require<Agent>('agents', key))
      : this.kernel.store.all<Agent>('agents', runId);
    return this.kernel.contextForAgents(run, agents);
  }
  /**
   * 在同一次只读请求内复用已核验的记录。修改窗口时仍从库中重新检查授权和执行边界。
   * EN: Reuse validated records within one read. Policy writes still recheck permissions and execution state.
   */
  contextForAgents(run: Run, selected: readonly Agent[], tasks: readonly Task[] = []): ContextSnapshot {
    const byId = new Map(tasks.map((task) => [task.id, task]));
    const archived = this.contextArchived(run);
    const agents: ContextProjection[] = selected.map((agent) => {
      const task = byId.get(agent.taskId) ?? this.kernel.store.require<Task>('tasks', agent.taskId);
      invariant(
        agent.runId === run.id && task.runId === run.id && task.agentId === agent.id,
        'CONTEXT_AGENT_MISMATCH',
        '代理与任务归属不一致，请核对运行记录',
      );
      const metrics = this.kernel.contextMetrics(agent);
      const provider = agent.providerBinding;
      const windowTokens = effectiveContextWindowTokens(agent);
      const inputBudgetTokens = Math.max(0, windowTokens - provider.outputLimit - CONTEXT_SAFETY_TOKENS);
      const estimatedInputTokens = metrics?.estimatedInputTokens ?? null;
      const configureReason = this.contextBlock(run, task, archived, agent);
      return {
        agentId: agent.id,
        taskId: task.id,
        agentRevision: agent.revision,
        parentAgentId: agent.parentAgentId,
        policy: agent.contextPolicy ?? { mode: 'managed' },
        windowTokens,
        providerLimit: provider.contextLimit,
        outputReserveTokens: provider.outputLimit,
        safetyReserveTokens: CONTEXT_SAFETY_TOKENS,
        runtimeReserveTokens: provider.authMode === 'codex' ? 16384 : 0,
        inputBudgetTokens,
        minimumWindowTokens: Math.max(
          minimumContextWindowTokens(provider),
          metrics?.minimumWindowTokens ?? 0,
        ),
        estimatedInputTokens,
        streamingOutputTokens: metrics?.streamingOutputTokens ?? 0,
        observedInputTokens: metrics?.observedInputTokens ?? null,
        observedOutputTokens: metrics?.observedOutputTokens ?? null,
        remainingInputTokens:
          estimatedInputTokens === null ? null : Math.max(0, inputBudgetTokens - estimatedInputTokens),
        usageRatio:
          estimatedInputTokens === null || inputBudgetTokens <= 0
            ? null
            : estimatedInputTokens / inputBudgetTokens,
        compression: metrics?.compression ?? null,
        metrics,
        updatedAt: metrics?.updatedAt ?? null,
        safeToConfigure: configureReason === null,
        configureReason,
        assignedByAgentId: agent.contextAssignedByAgentId ?? null,
      };
    });
    return { runId: run.id, runRevision: run.revision, agents };
  }
  /**
   * 校验窗口策略：窗口不得超过冻结的模型上限，也必须容纳输出、安全预留及 minimum。
   * minimum 来自当前上下文的固定部分；返回规范化策略，不修改代理记录。
   *
   * EN: Validates that the window fits the frozen model ceiling and can hold output, safety, and minimum fixed content. Returns a normalized policy without writing the agent.
   */
  validateContextPolicy(provider: ProviderConfig, raw: unknown, minimum = 0): ContextPolicy {
    const policy = ContextPolicy.parse(raw);
    const window = policy.windowTokens ?? Math.min(provider.contextLimit, CONTEXT_MAX_WINDOW_TOKENS);
    invariant(
      window <= provider.contextLimit,
      'CONTEXT_WINDOW_LIMIT',
      '上下文窗口不能超过所选模型的冻结上限',
    );
    invariant(
      window >= Math.max(minimumContextWindowTokens(provider), minimum),
      'CONTEXT_WINDOW_SMALL',
      `上下文窗口不足以保留固定指令、输出和安全预留，至少需要 ${Math.max(minimumContextWindowTokens(provider), minimum)} tokens`,
    );
    return policy;
  }
  /**
   * 为子代理计算继承窗口。托管窗口允许模型请求调整；手动窗口只能继承或由用户显式覆盖。
   * 父窗口大于子模型容量时先收窄；新继承的手动窗口按整 K 对齐，再执行统一容量校验。
   *
   * EN: Computes an inherited child window. Managed windows may be model-adjusted; manual windows must be inherited or explicitly user-overridden. Narrows to child capacity, aligns newly inherited manual windows to whole K, then validates.
   */
  childContextPolicy(parent: Task, provider: ProviderConfig, requested?: number, override?: ContextPolicy) {
    const parentAgent = this.kernel.store.require<Agent>('agents', parent.agentId);
    const parentWindow = effectiveContextWindowTokens(parentAgent);
    const inherited = Math.min(parentWindow, provider.contextLimit);
    if (override)
      return this.kernel.validateContextPolicy(
        provider,
        override.mode === 'managed' && override.windowTokens === undefined
          ? { ...override, windowTokens: requested ?? inherited }
          : override,
      );
    const mode = parentAgent.contextPolicy?.mode ?? 'managed';
    /**
     * 新继承的手动窗口按整 K 对齐，不改写旧父策略。
     *
     * EN: New manually inherited windows use whole K without rewriting a legacy parent policy.
     */
    const manualInherited =
      mode === 'manual' ? Math.floor(inherited / CONTEXT_TOKEN_UNIT) * CONTEXT_TOKEN_UNIT : inherited;
    invariant(
      mode !== 'manual' || requested === undefined || requested === manualInherited,
      'CONTEXT_MANUAL_LOCKED',
      '上级采用手动窗口，模型不能改写子代理继承的手动窗口；请由用户在计划分配或上下文设置中调整',
    );
    return this.kernel.validateContextPolicy(provider, { mode, windowTokens: requested ?? manualInherited });
  }
  /**
   * 用户调整窗口时在事务中核对运行和代理修订，并要求处于安全检查点。
   *
   * EN: A user window edit checks run/agent revisions in a transaction and requires a safe checkpoint.
   */
  setContextPolicy(
    runId: string,
    agentId: string,
    expectedRunRevision: number,
    expectedAgentRevision: number,
    raw: unknown,
  ) {
    return this.kernel.store.tx(() => {
      const run = this.kernel.store.require<Run>('runs', runId);
      const agent = this.kernel.store.require<Agent>('agents', agentId);
      invariant(
        run.revision === expectedRunRevision && agent.revision === expectedAgentRevision,
        'REVISION_CONFLICT',
        '记录已更新，请刷新后重试',
      );
      invariant(agent.runId === run.id, 'CONTEXT_SCOPE', '上下文配置不属于当前对话');
      const task = this.kernel.store.require<Task>('tasks', agent.taskId);
      const reason = this.kernel.contextConfigureReason(run, task);
      invariant(reason === null, 'CONTEXT_BOUNDARY', reason ?? '上下文窗口只能在安全检查点调整');
      const policy = this.kernel.validateContextPolicy(
        agent.providerBinding,
        raw,
        this.kernel.contextMetrics(agent)?.minimumWindowTokens,
      );
      this.kernel.store.put(
        'agents',
        {
          ...agent,
          contextPolicy: policy,
          contextAssignedByAgentId: undefined,
          contextPolicyRevision: agent.revision + 1,
        },
        agent.revision,
      );
      this.kernel.updateTask(task, task.status);
      this.kernel.updateRun(run, {});
      this.kernel.event(
        run.id,
        'context.policy.updated',
        { agentId, taskId: task.id, policy, source: 'user' },
        task.id,
      );
      return this.kernel.contextSnapshot(run.id);
    });
  }
  /**
   * 运行中的非评审代理只能为直属子代理分配托管窗口，手动窗口由用户调整。
   *
   * EN: A running non-review agent may allocate only managed windows to direct children; users adjust manual windows.
   */
  allocateContext(parent: Task, taskId: string, expectedRevision: number, windowTokens: number) {
    return this.kernel.store.tx(() => {
      parent = this.kernel.store.require<Task>('tasks', parent.id);
      this.kernel.permissions(parent);
      invariant(
        parent.status === 'RUNNING' && parent.phase === 'executing' && parent.spec.role !== 'reviewer',
        'CONTEXT_ALLOCATION_DENIED',
        '当前代理不能为子代理分配上下文',
      );
      const task = this.kernel.store.require<Task>('tasks', taskId);
      const agent = this.kernel.store.require<Agent>('agents', task.agentId);
      const run = this.kernel.store.require<Run>('runs', parent.runId);
      invariant(
        task.runId === parent.runId &&
          task.parentTaskId === parent.id &&
          agent.parentAgentId === parent.agentId,
        'CONTEXT_SCOPE',
        '只能为当前代理的直属子代理分配上下文',
      );
      invariant(task.revision === expectedRevision, 'REVISION_CONFLICT', '子任务已更新，请刷新上下文后重试');
      invariant(
        (agent.contextPolicy?.mode ?? 'managed') === 'managed',
        'CONTEXT_MANUAL_LOCKED',
        '手动窗口只能由用户调整',
      );
      const reason = this.kernel.contextConfigureReason(run, task);
      invariant(reason === null, 'CONTEXT_BOUNDARY', reason ?? '请等待子代理到达安全检查点');
      const policy = this.kernel.validateContextPolicy(
        agent.providerBinding,
        { mode: 'managed', windowTokens },
        this.kernel.contextMetrics(agent)?.minimumWindowTokens,
      );
      this.kernel.store.put(
        'agents',
        {
          ...agent,
          contextPolicy: policy,
          contextAssignedByAgentId: parent.agentId,
          contextPolicyRevision: agent.revision + 1,
        },
        agent.revision,
      );
      const updatedTask = this.kernel.updateTask(task, task.status);
      this.kernel.updateRun(run, {});
      this.kernel.event(
        run.id,
        'context.policy.updated',
        { agentId: agent.id, taskId: task.id, policy, source: 'parent_agent', parentAgentId: parent.agentId },
        task.id,
      );
      return {
        agentId: agent.id,
        taskId: task.id,
        taskRevision: updatedTask.revision,
        policy,
        windowTokens: policy.windowTokens,
      };
    });
  }
}
