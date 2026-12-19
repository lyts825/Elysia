import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  invariant,
  UsageSchema,
  type Run,
  type Task,
  type Operation,
  type RequestRecord,
  type Project,
} from '../../../packages/contracts/src/index.js';
import { id, now } from '../../../packages/contracts/src/identity.js';
import { resolveVerification } from '../../../packages/kernel/src/execution-state.js';
import type { Kernel } from '../../../packages/kernel/src/index.js';
import type { NativeExecutor } from '../../../packages/runtime/src/index.js';
import type { Store } from '../../../packages/storage/src/index.js';

/** 命令只写入一次核验证据。请求和操作共用同一任务唤醒条件。 */
export function registerRunDecisions(
  app: FastifyInstance,
  kernel: Kernel<Store>,
  executor: NativeExecutor,
  executionCommand: <T>(runId: string, body: unknown, route: string, work: () => T) => T,
  revision: (body: { expectedRevision: number }, run: Run) => void,
  assertMutable: (runId: string, projectId: Project['id'] | null) => void,
) {
  const { store } = kernel;
  /**
   * 这里只处理原生工具和请求的人工核验；容器停止及文件证据必须走终端专用核验入口。
   * EN: Handles manual verification of native tools/requests only; container shutdown and file evidence require terminal-specific verification.
   */
  app.post<{ Params: { id: string } }>('/api/runs/:id/decisions', async (request) => {
    const body = z
      .object({
        commandId: z.string().uuid(),
        expectedRevision: z.number().int(),
        operationId: z.string().optional(),
        requestId: z.string().optional(),
        outcome: z.enum(['confirmed', 'not_applied']),
        result: z.unknown().optional(),
        usage: UsageSchema.optional(),
        note: z.string().min(1),
        processStopped: z.boolean().optional(),
      })
      .parse(request.body);
    return executionCommand(request.params.id, body, request.url, () => {
      const run = store.require<Run>('runs', request.params.id);
      revision(body, run);
      assertMutable(run.id, run.projectId);
      invariant(
        !run.archived &&
          !['DONE', 'CANCELLED'].includes(run.status) &&
          (!run.projectId || !store.require<Project>('projects', run.projectId).archived),
        'INVALID_STATE',
        '请先恢复归档记录；已结束的对话不能修改核验结果',
      );
      invariant(body.operationId || body.requestId, 'DECISION_TARGET', '需要具体操作或请求引用');
      const affected = new Set<string>();
      if (body.operationId) {
        let op = store.require<Operation>('tool_operations', body.operationId);
        invariant(
          op.name !== 'terminal_agent',
          'TERMINAL_VERIFICATION_ROUTE',
          '请使用终端专用核验入口处理容器与文件副作用',
        );
        const task = store.require<Task>('tasks', op.taskId);
        invariant(
          op.runId === run.id && op.status === 'UNCERTAIN',
          'DECISION_SCOPE',
          '操作不属于当前待核验集合',
        );
        invariant(
          !['DONE', 'CANCELLED'].includes(task.status),
          'INVALID_STATE',
          '已结束的任务不能修改核验结果',
        );
        if (op.name === 'job_execution') {
          const job = executor.gateway.backgroundJobs.findByOperation(run.id, op.id);
          invariant(job, 'JOB_NOT_FOUND', '后台作业证据缺失，不能放行');
          if (!job.stopConfirmed) {
            invariant(body.processStopped === true, 'JOB_STOP_EVIDENCE', '请先核验进程已停止，再确认副作用');
            executor.gateway.backgroundJobs.confirmStopped(run.id, job.id, body.note);
            op = store.require<Operation>('tool_operations', op.id);
          }
        }
        const updated = store.put('tool_operations', {
          ...op,
          status: body.outcome === 'confirmed' ? 'DONE' : 'FAILED',
          result: body.result ?? { note: body.note, userVerified: true },
          error: body.outcome === 'confirmed' ? undefined : body.note,
        });
        affected.add(task.id);
        kernel.event(run.id, 'tool.completed', updated, task.id);
      }
      if (body.requestId) {
        const r = store.require<RequestRecord>('requests', body.requestId);
        invariant(r.runId === run.id && r.status === 'UNKNOWN', 'DECISION_SCOPE', '请求不属于待核验集合');
        invariant(
          body.usage &&
            Number.isSafeInteger(body.usage.inputTotal) &&
            Number.isSafeInteger(body.usage.outputTotal),
          'USAGE_REQUIRED',
          '用量核验需实际 usage',
        );
        invariant(body.note.trim().length > 0, 'USAGE_EVIDENCE', '请填写实际用量的核验依据');
        kernel.settle(r.id, body.usage, r.error);
        affected.add(r.taskId);
      }
      const decision = store.put('decisions', {
        id: id(),
        revision: 0,
        runId: run.id,
        ...body,
        source: 'user',
        createdAt: now(),
      });
      for (const taskId of affected) resolveVerification(kernel, run.id, taskId);
      return decision;
    });
  });
}
