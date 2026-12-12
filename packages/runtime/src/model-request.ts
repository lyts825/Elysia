import type { WorkLease } from '../../contracts/src/async-scheduling.js';
/**
 * 执行模型请求并发布上下文运行指标。
 * 管理编译、预算预留、流式投影、结算和结果保存，核对活动身份并隔离可选推理缓存失败；未知用量保守保留，不凭空释放。
 * EN: Executes model requests and publishes context runtime metrics. Owns compilation/reservation/streaming/settlement/persistence with activity checks and optional reasoning-cache isolation; unknown usage remains conservatively accounted.
 */
import type { Store } from '../../storage/src/index.js';
import type { Kernel } from '../../kernel/src/index.js';
import {
  ContextRuntimeMetrics,
  type Agent,
  type Task,
  type Run,
  type Attempt,
  type RequestRecord,
} from '../../contracts/src/index.js';
import { id, stable } from '../../contracts/src/identity.js';
import {
  ProviderError,
  type ProviderAdapter,
  type ProviderEvent,
  type CompiledContext,
} from '../../contracts/src/model.js';
import type { ReasoningDelta } from '../../contracts/src/reasoning.js';
import { requestDifference } from '../../context/src/request-difference.js';
import type { RunControl } from './scheduler.js';
import { delay } from './async.js';

export interface ModelRequestServices {
  /**
   * 由代理创建时的冻结绑定选择适配器，不能读取当前默认模型代替它。
   * EN: Selects the adapter from the binding frozen when the agent was created, never from a current default model.
   */
  adapterFactory(agent: Agent): ProviderAdapter;
  /**
   * 接收已经持久提交的正文片段；offset 是该请求的 UTF-16 字符偏移。
   * EN: Receives text only after persistence commits; offset is the request's UTF-16 character offset.
   */
  onDelta(runId: string, taskId: string, text: string, requestId: string, offset: number): void;
  onReasoningDelta(value: ReasoningDelta): void;
}
export class ModelRequestRunner {
  /**
   * 注入内核、运行控制和供应商/增量回调，避免请求服务自行拥有调度或模型默认选择。
   * EN: Injects kernel, run control, and provider/delta callbacks so the request service does not own scheduling or default model selection.
   */
  constructor(
    readonly kernel: Kernel<Store>,
    private readonly control: RunControl,
    private readonly services: ModelRequestServices,
  ) {}
  /**
   * 更新上下文指标；提供请求 ID 时，同时保存到该请求清单并发布事件。
   * EN: Updates context metrics; with a request ID, also saves them to the request manifest and publishes an event.
   */
  publishContext(task: Task, attempt: Attempt, metrics: ContextRuntimeMetrics, recordId?: string) {
    const current = { ...metrics, updatedAt: new Date().toISOString() };
    this.kernel.store.tx(() => {
      if (recordId) {
        const record = this.kernel.store.requestMetadata(recordId);
        this.kernel.store.put('requests', {
          ...record,
          manifest: { ...record.manifest, contextWindow: current },
        });
      }
      this.kernel.event(task.runId, 'context.updated', current, task.id, attempt.id);
    });
    return current;
  }
  /**
   * 执行一次逻辑模型请求，检查账号并发和分钟额度并最多尝试三次。 流式正文先持久化再通知界面；成功后在事务中结算用量并追加助手消息。 限流需要延后调度时返回 undefined，调用方不得将其视为完成响应。
   * EN: Executes one logical request with account concurrency and minute quotas, trying at most three times. Stream text is persisted before display; success settles usage and appends the assistant message atomically. Returns undefined when scheduling must wait for a rate limit, not a completed response.
   */
  async run(
    task: Task,
    attempt: Attempt,
    agent: Agent,
    context: CompiledContext,
    metrics: ContextRuntimeMetrics,
    signal: AbortSignal,
    lease?: WorkLease,
  ) {
    const store = this.kernel.store;
    const run = store.require<Run>('runs', task.runId);
    const config = agent.providerBinding,
      cooldown = task.rateLimit;
    const adapter = this.services.adapterFactory(agent),
      request = adapter.compile(context);
    const previous = store.latestTaskRequest(run.id, task.id, false);
    context.manifest.difference = requestDifference(previous?.manifest, context.manifest);
    /**
     * 恢复限流等待时沿用逻辑请求 ID，并以账本记录防止重启后重置重试次数。
     * EN: Reuse the logical request ID after a rate-limit wait and consult the ledger so a restart cannot reset retry counts.
     */
    const retryHistory = cooldown?.logicalId
      ? store.requestLedger({ runId: run.id, logicalId: cooldown.logicalId, attemptId: attempt.id })
      : [];
    const continuation =
      cooldown?.logicalId &&
      Number.isInteger(cooldown.retry) &&
      cooldown.retry! >= 0 &&
      cooldown.retry! <= 2 &&
      (cooldown.retry === 0 || retryHistory.length > 0);
    const logicalId = continuation ? cooldown!.logicalId! : id();
    const firstRetry = continuation ? Math.max(cooldown!.retry!, retryHistory.length) : 0;
    if (firstRetry >= 3)
      throw new ProviderError(
        'REQUEST_RETRY_LIMIT',
        '该次模型请求已达到 3 次尝试上限，请检查用量和已有响应后再重试。',
        400,
      );
    let complete: Extract<ProviderEvent, { type: 'completed' }> | null = null;
    let successfulRequestId: string | null = null;
    for (let retry = firstRetry; retry <= 2; retry++) {
      signal.throwIfAborted();
      const since = Date.now() - 60000;
      const [usage] = store.scheduling.accountUsage([config.account], [], since);
      if (usage.reserved >= config.concurrency) {
        this.control.waitAtRateLimit(task, {
          resumeAt: Date.now() + 1000,
          source: 'account',
          logicalId,
          retry,
        });
        return;
      }
      /**
       * 用最近一分钟的已结算或预留用量计算 RPM/TPM，缺失用量按预留值计入。
       * EN: Compute RPM and TPM from settled or reserved usage in the last minute; missing receipts retain their reserved amounts.
       */
      const requestTokens = context.estimatedTokens + config.outputLimit;
      if (requestTokens > config.tpm) {
        this.control.waitAtLimit(
          task,
          'ACCOUNT_TOKEN_LIMIT',
          '单次请求所需 Token 超过账号每分钟上限，请减少资料，或在模型设置中调整额度后新建任务。',
        );
        return;
      }
      if (usage.requests >= config.rpm || usage.tokens + requestTokens > config.tpm) {
        // 仅需计算精确恢复时间时再展开逐笔用量。
        // EN: Only expand individual entries if a precise resumption time is needed.
        const accountRequests = store.requestLedger({ account: config.account, since });
        let remainingRequests = accountRequests.length;
        let remainingTokens = accountRequests.reduce(
          (sum, r) => sum + (r.usage?.inputTotal ?? r.reservedTokens) + (r.usage?.outputTotal ?? 0),
          0,
        );
        let resumeAt = Date.now() + 60000;
        for (const record of [...accountRequests].sort((a, b) => a.startedAt - b.startedAt)) {
          remainingRequests--;
          remainingTokens -=
            (record.usage?.inputTotal ?? record.reservedTokens) + (record.usage?.outputTotal ?? 0);
          if (remainingRequests < config.rpm && remainingTokens + requestTokens <= config.tpm) {
            resumeAt = Math.max(Date.now() + 1, record.startedAt + 60000);
            break;
          }
        }
        this.control.waitAtRateLimit(task, { resumeAt, source: 'account', logicalId, retry });
        return;
      }
      // 预留、空流和请求身份一起提交，再允许适配器发出请求。
      // EN: Commit the reservation, stream and request identity together before any provider I/O.
      const record = store.tx(() => {
        const reserved = this.kernel.reserve(
          task,
          attempt,
          config,
          context.manifest,
          context.estimatedTokens,
          logicalId,
        );
        store.startRequestStream(reserved.id);
        return reserved;
      });
      let partial = '';
      let reasoningOffset = 0,
        reasoningCacheFailed = false;
      let lastContextUpdate = 0;
      metrics = {
        ...metrics,
        phase: 'compiled',
        streamingOutputTokens: 0,
        observedInputTokens: null,
        observedOutputTokens: null,
      };
      if (retry > firstRetry) metrics = this.publishContext(task, attempt, metrics, record.id);
      try {
        for await (const event of adapter.stream(request, signal)) {
          if (event.type === 'delta') {
            store.appendRequestText(record.id, event.text, partial.length);
            partial += event.text;
            this.services.onDelta(run.id, task.id, event.text, record.id, partial.length - event.text.length);
            /**
             * 持久快照节流写入；文本字节只是估计，不是分词器用量回执。
             * EN: Throttle persisted snapshots; text bytes are estimates, not tokenizer receipts.
             */
            if (Date.now() - lastContextUpdate >= 500) {
              metrics = this.publishContext(
                task,
                attempt,
                {
                  ...metrics,
                  phase: 'streaming',
                  streamingOutputTokens:
                    Buffer.byteLength(partial, 'utf8') * (config.authMode === 'codex' ? 2 : 1),
                },
                record.id,
              );
              lastContextUpdate = Date.now();
            }
          } else if (event.type === 'reasoning_delta') {
            if (!reasoningCacheFailed) {
              try {
                const saved = store.appendRequestReasoning(
                  record.id,
                  event.text,
                  reasoningOffset,
                  event.kind,
                );
                if (saved.text)
                  this.services.onReasoningDelta({
                    runId: run.id,
                    taskId: task.id,
                    requestId: record.id,
                    kind: event.kind,
                    ...saved,
                  });
              } catch {
                /**
                 * 可选的展示缓存不能改变模型输出、用量或工具执行。
                 * EN: Optional display caching cannot change model output, usage or tool execution.
                 */
                reasoningCacheFailed = true;
              }
            }
            reasoningOffset += event.text.length;
          } else complete = event;
        }
        if (!complete) throw new ProviderError('STREAM_INTERRUPTED', '模型未产生完成响应', 0);
        successfulRequestId = record.id;
        break;
      } catch (error) {
        const rejected =
          /**
           * 只有服务端明确在开始响应前拒绝的 4xx 才可按未执行释放，其他异常可能已产生用量。
           * EN: Only an explicit pre-response 4xx rejection can release a request as unexecuted; other failures may already have consumed usage.
           */
          error instanceof ProviderError &&
          !error.responseStarted &&
          error.status >= 400 &&
          error.status < 500;
        /**
         * 中断后保留已有正文引用；不把部分文本误认作完整助手回复。
         * EN: Retain partial-text references after interruption; partial text is not a complete assistant response.
         */
        if (partial) {
          const object = store.object(
            stable({ requestId: record.id, partialText: partial, completed: false }),
          );
          store.put('requests', {
            ...store.require<RequestRecord>('requests', record.id),
            manifest: {
              ...store.require<RequestRecord>('requests', record.id).manifest,
              partialText: null,
              interruptedRef: object.objectRef,
            },
          });
        } else {
          const current = store.requestMetadata(record.id);
          store.put('requests', { ...current, manifest: { ...current.manifest, partialText: null } });
        }
        if (error instanceof ProviderError && error.details) {
          const current = store.require<RequestRecord>('requests', record.id);
          store.put('requests', {
            ...current,
            manifest: { ...current.manifest, providerError: error.details },
          });
        }
        /**
         * 失败响应仍可能包含完整、经过校验的供应商用量回执。
         * EN: A failed response can still include a complete, validated provider usage receipt.
         */
        this.kernel.settle(
          record.id,
          error instanceof ProviderError ? (error.usage ?? null) : null,
          error instanceof Error ? error.message : String(error),
          rejected,
        );
        if (lease && (signal.aborted || !store.scheduling.owns(lease) || store.getExecutionHold(task.runId)))
          return;
        const usage = error instanceof ProviderError ? error.usage : null;
        metrics = this.publishContext(
          task,
          attempt,
          {
            ...metrics,
            phase: 'settled',
            streamingOutputTokens: Buffer.byteLength(partial, 'utf8') * (config.authMode === 'codex' ? 2 : 1),
            observedInputTokens: usage?.inputTotal ?? null,
            observedOutputTokens: usage?.outputTotal ?? null,
          },
          record.id,
        );
        if (signal.aborted) throw error;
        if (lease && store.require<RequestRecord>('requests', record.id).status === 'UNKNOWN') {
          this.kernel.wait(store.require<Task>('tasks', task.id), 'verification');
          return;
        }
        if (!(error instanceof ProviderError) || !error.retryable || retry === 2) throw error;
        /**
         * 短等待在本步内退避；超过一分钟交还调度器，避免长期占用执行槽。
         * EN: Back off briefly inside the step; waits longer than one minute return to the scheduler instead of holding an execution slot.
         */
        const wait = Math.max(error.retryAfterMs, 1000 * 2 ** retry);
        if (lease || wait > 60000) {
          this.control.waitAtRateLimit(task, {
            resumeAt: Date.now() + wait,
            source: 'provider',
            logicalId,
            retry: retry + 1,
          });
          return;
        }
        await delay(wait, signal);
      }
    }
    if (!complete) return;
    const completed = complete;
    /**
     * 用量结算、助手消息、步骤计数和流指针清理同事务提交，避免完成消息与账本各写一半。
     * EN: Commit usage settlement, assistant message, step count, and stream-pointer cleanup in one transaction, avoiding half-written completion state.
     */
    const assistantMessage = store.tx(() => {
      this.kernel.settle(successfulRequestId!, completed.usage);
      if (
        lease &&
        (signal.aborted ||
          !store.scheduling.owns(lease) ||
          store.getExecutionHold(task.runId) ||
          store.require<Task>('tasks', task.id).status !== 'RUNNING' ||
          !['READY', 'RUNNING'].includes(store.require<Run>('runs', task.runId).status))
      ) {
        const record = store.require<RequestRecord>('requests', successfulRequestId!);
        const saved = store.object(
          stable({ text: completed.text, calls: completed.calls, usage: completed.usage }),
        );
        store.put('requests', {
          ...record,
          manifest: {
            ...record.manifest,
            lateResponseRef: saved.objectRef,
            partialText: null,
            partialStreamRef: null,
          },
        });
        return undefined;
      }
      metrics = this.publishContext(
        task,
        attempt,
        {
          ...metrics,
          phase: 'settled',
          streamingOutputTokens:
            Buffer.byteLength(completed.text, 'utf8') * (config.authMode === 'codex' ? 2 : 1),
          observedInputTokens: completed.usage?.inputTotal ?? null,
          observedOutputTokens: completed.usage?.outputTotal ?? null,
        },
        successfulRequestId!,
      );
      const message = this.kernel.appendMessage(task, 'assistant', completed.text, {
        requestId: successfulRequestId!,
        calls: completed.calls,
        native: completed.native,
        reasoningContent: completed.reasoningContent,
        providerKind: config.kind,
      });
      if (lease) store.scheduling.advance(lease, completed.calls.length ? 'tools' : 'finish', message.id);
      const current = store.require<Task>('tasks', task.id);
      if (current.rateLimit) store.put('tasks', { ...current, rateLimit: undefined });
      attempt = store.put('attempts', {
        ...store.require<Attempt>('attempts', attempt.id),
        steps: attempt.steps + 1,
      });
      this.kernel.checkpoint(attempt.id);
      const record = store.require<RequestRecord>('requests', successfulRequestId!);
      store.put('requests', {
        ...record,
        manifest: { ...record.manifest, partialStreamRef: null, partialText: null },
      });
      return message;
    });
    if (!assistantMessage) return;
    if (typeof completed.reasoningContent === 'string') {
      try {
        store.completeRequestReasoning(successfulRequestId!, completed.reasoningContent);
      } catch {
        /**
         * 权威消息仍支持显式读取完整历史。
         * EN: The canonical Message still supports explicit historical reads.
         */
      }
    }
    return { message: assistantMessage, attempt, completed };
  }
}
