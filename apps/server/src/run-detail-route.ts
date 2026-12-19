/** 读取运行详情。消息和任务分别分页，执行摘要使用整个运行的统计结果。 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  AppError,
  invariant,
  type Agent,
  type Artifact,
  type ContextSnapshot,
  type Message,
  type Run,
} from '../../../packages/contracts/src/index.js';
import { reasoningMessagePreview } from '../../../packages/contracts/src/reasoning.js';
import { TASK_PAGE_LIMIT } from '../../../packages/contracts/src/task-pages.js';
import type { Store } from '../../../packages/storage/src/index.js';
import type { Kernel } from '../../../packages/kernel/src/index.js';
import type { NativeExecutor } from '../../../packages/runtime/src/index.js';
import type { DockerAgentService } from '../../../packages/runtime/src/docker-agent.js';
import type { WorkbenchSurface } from './surfaces.js';
import { readTaskPage, assertTaskPageTarget } from './task-pages.js';
import type { RunReads } from './run-reads.js';

export function registerRunDetail(
  app: FastifyInstance,
  {
    kernel,
    executor,
    terminal,
    runReads,
    contextBoundaries,
    surface,
  }: {
    kernel: Kernel<Store>;
    executor: NativeExecutor;
    terminal: DockerAgentService;
    runReads: RunReads;
    contextBoundaries: (snapshot: ContextSnapshot) => ContextSnapshot;
    surface?: WorkbenchSurface;
  },
) {
  const { store } = kernel;
  const executionReadOnlyReason = '部分执行记录暂时无法读取，当前仅供查看。修复后请重试读取。';
  app.get<{ Params: { id: string } }>('/api/runs/:id', async (request) => {
    const eventCursor = Number(
      (
        store.db
          .prepare('SELECT COALESCE(MAX(seq),0) n FROM events WHERE run_id=?')
          .get(request.params.id) as { n: number }
      ).n,
    );
    let run = store.require<Run>('runs', request.params.id);
    const query = z
      .object({
        messageLimit: z.coerce.number().int().min(40).max(240).optional(),
        beforeMessage: z.string().uuid().optional(),
        aroundMessage: z.string().uuid().optional(),
        retainedMessages: z.string().max(8880).optional(),
        taskAfter: z.string().uuid().optional(),
        aroundTask: z.string().uuid().optional(),
        view: z.literal('conversation').optional(),
        summary: z.literal('deferred').optional(),
        retryProjections: z.enum(['true', 'false']).optional(),
      })
      .strict()
      .parse(request.query);
    if (query.retryProjections === 'true') {
      await runReads.retry(run.id);
      run = store.require<Run>('runs', request.params.id);
    }
    invariant(
      !(query.beforeMessage || query.aroundMessage) || query.messageLimit !== undefined,
      'MESSAGE_CURSOR_LIMIT',
      '历史分页须指定消息数量',
    );
    invariant(
      !query.aroundMessage || !query.beforeMessage,
      'MESSAGE_CURSOR_MODE',
      '目标定位与历史分页不能同时使用',
    );
    invariant(
      !query.summary || (query.view === 'conversation' && query.messageLimit !== undefined),
      'CONVERSATION_SUMMARY_LIMIT',
      '延后统计须使用分页对话视图',
    );
    invariant(
      !query.retainedMessages || (query.view === 'conversation' && query.messageLimit !== undefined),
      'CONVERSATION_LINK_LIMIT',
      '消息关联读取须使用分页对话视图',
    );
    invariant(
      !query.aroundTask || (query.view === 'conversation' && !query.taskAfter),
      'TASK_CURSOR_MODE',
      '定位任务须使用对话视图，不能同时指定任务分页位置',
    );
    const retainedMessages = query.retainedMessages
      ? z.array(z.string().uuid()).max(240).parse(query.retainedMessages.split(','))
      : [];
    const history =
      query.messageLimit === undefined
        ? { messages: store.all<Message>('messages', run.id) }
        : query.aroundMessage
          ? store.messageAroundPage<Message>(run.id, query.messageLimit, query.aroundMessage)
          : store.messagePage<Message>(run.id, query.messageLimit, query.beforeMessage);
    const totalAgents =
      query.view === 'conversation' && run.limits.scheduling === 'async'
        ? store.scheduling.countAgents(run.id)
        : 0;
    const page =
      totalAgents > TASK_PAGE_LIMIT
        ? readTaskPage(store, runReads, run, totalAgents, {
            after: query.taskAfter,
            around: query.aroundTask,
          })
        : undefined;
    if (!page && query.aroundTask) assertTaskPageTarget(store, run.id, query.aroundTask);
    const records =
      query.view === 'conversation'
        ? { tasks: page?.tasks ?? runReads.tasks(run.id) }
        : runReads.executionRecords(run.id);
    const currentQuestions = runReads.currentQuestions(
      run,
      page ? undefined : records.tasks,
      page?.knownTasks,
    );
    const selectedAgents =
      page &&
      store.getMany<Agent>(
        'agents',
        records.tasks.map((task) => task.agentId),
      );
    const agents = selectedAgents
      ? records.tasks.map((task) => {
          const agent = selectedAgents.get(task.agentId);
          if (!agent || agent.runId !== run.id || agent.taskId !== task.id)
            throw new AppError('NOT_FOUND', '找不到当前任务对应的代理', false, null, 404);
          return agent;
        })
      : store.all<Agent>('agents', run.id);
    const conversation =
      query.view === 'conversation'
        ? runReads.conversation(
            run,
            [...history.messages, ...store.messageConversationLinks(run.id, retainedMessages)],
            query.summary === 'deferred',
          )
        : undefined;
    let scope: 'all' | 'selected' = conversation ? 'selected' : 'all';
    let contexts: ContextSnapshot['agents'] = [];
    if (surface !== 'terminal' && query.summary !== 'deferred' && !runReads.hasUnavailable(run.id)) {
      try {
        contexts = contextBoundaries(kernel.contextForAgents(run, agents, records.tasks)).agents;
      } catch (error) {
        /**
         * 旧版上下文计算可能访问当前消息页之外更早的正文。
         * EN: Legacy context calculation may reach an older body outside this message page.
         */
        runReads.executionRecords(run.id);
        scope = 'all';
        if (!runReads.hasUnavailable(run.id)) throw error;
      }
    }
    const readCoverage = runReads.readCoverage(run.id);
    const unavailable = !readCoverage.complete;
    /**
     * 首次用量投影后，上下文展开仍可能发现更早的损坏请求。
     * EN: Context expansion can discover an older damaged request after the first usage projection.
     */
    if (conversation && 'usageSummary' in conversation && unavailable)
      conversation.usageSummary = runReads.usage(run.id);
    return {
      run,
      eventCursor,
      ...(surface === 'terminal' && !unavailable
        ? {
            terminalRuntime: {
              executor: executor.runtimeSnapshot(run.id),
              terminal: terminal.runtimeSnapshot(run.id),
            },
          }
        : {}),
      readOnly: unavailable || (surface === 'native' && run.execution?.kind === 'docker-agent'),
      localExecutionStopped: executor.isLocallyStopped(run.id),
      executionHold: store.getExecutionHold(run.id),
      readOnlyReason: unavailable
        ? executionReadOnlyReason
        : surface === 'native' && run.execution?.kind === 'docker-agent'
          ? '旧版终端任务保留为只读历史，请在 Agent 终端入口创建独立任务'
          : null,
      tasks: records.tasks,
      taskPage: page?.taskPage,
      currentQuestions,
      agents,
      contexts,
      ...history,
      messages: history.messages.map(reasoningMessagePreview),
      ...(conversation
        ? conversation
        : {
            artifacts: store.all<Artifact>('artifacts', run.id),
            snapshots: store.all('snapshots', run.id),
            requests:
              'requests' in records ? records.requests.map((record) => runReads.requestPreview(record)) : [],
            operations: 'operations' in records ? records.operations : [],
            decisions: store.all('decisions', run.id),
          }),
      readCoverage,
      detailCoverage: runReads.detailCoverage(run.id, scope, page ? 'selected' : 'all'),
      ...runReads.eventPreview(run.id),
      edges:
        page?.edges ??
        store.db
          .prepare(
            'SELECT task_id taskId,dependency_id dependencyId FROM task_edges WHERE task_id IN (SELECT id FROM tasks WHERE run_id=?)',
          )
          .all(run.id),
    };
  });
}
