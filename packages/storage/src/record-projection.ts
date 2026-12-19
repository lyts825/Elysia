/** 生成 SQLite 检索、调度与账本使用的紧凑投影。所有写入和旧行刷新沿用同一字段定义。 */
import type { RequestRecord, Task } from '../../contracts/src/index.js';
import type { RequestLedgerRow, Table } from '../../contracts/src/persistence.js';
import { hash, stable } from '../../contracts/src/identity.js';
import { completedReasoning } from '../../contracts/src/reasoning.js';
import { serializeDeliveryArtifactMetadata } from './artifact-delivery-metadata.js';
export type ConversationMessageLinks = {
  requestId?: string;
  callId?: string;
  calls?: { id: string }[];
};
/**
 * 抽取会话配对所需的标识，不将工具参数和完整回复复制到查询投影。
 * EN: Extract conversation-pairing identifiers without copying tool arguments or full replies into
 * query projections.
 */
export function conversationLinks(message: ConversationMessageLinks): ConversationMessageLinks {
  return {
    ...(message.requestId ? { requestId: message.requestId } : {}),
    ...(message.callId ? { callId: message.callId } : {}),
    ...(message.calls?.length ? { calls: message.calls.map((call) => ({ id: call.id })) } : {}),
  };
}
/**
 * 从权威请求记录生成轻量账本。预算、账号调度和用量统计只需这些字段，
 * 因此查询时无需解压模型输入清单或流式正文；缺少用量时明确保存 null。
 * EN: Build a lightweight ledger from the authoritative request. Budget, account scheduling, and
 * usage reads use these fields without expanding input manifests or stream text. Store null
 * explicitly when usage is unavailable.
 */
function ledgerProjection(entity: RequestRecord): RequestLedgerRow {
  return {
    id: entity.id,
    revision: entity.revision,
    runId: entity.runId,
    taskId: entity.taskId,
    attemptId: entity.attemptId,
    logicalId: entity.logicalId,
    providerId: entity.providerId,
    purpose: entity.purpose,
    status: entity.status,
    startedAt: entity.startedAt,
    reservedTokens: entity.reservedTokens,
    reservedCost: entity.reservedCost,
    account: entity.providerBinding?.account,
    priceCurrency: entity.providerBinding?.prices?.currency,
    providerKind: entity.providerBinding?.kind,
    authMode: entity.providerBinding ? (entity.providerBinding.authMode ?? 'apiKey') : undefined,
    model: entity.providerBinding?.model,
    providerLabel: entity.providerBinding?.label,
    usage: entity.usage
      ? {
          inputTotal: entity.usage.inputTotal,
          outputTotal: entity.usage.outputTotal,
          cost: entity.usage.cost,
          cacheRead: entity.usage.cacheRead,
          ttftMs: entity.usage.ttftMs,
        }
      : null,
  };
}
/**
 * 兼容旧任务 result.resumeAt；显式存在新版 rateLimit 字段时不再读取旧字段。
 * EN: Support legacy result.resumeAt only when the newer rateLimit field is absent.
 */
function rateResumeAt(task: Task) {
  const value =
    task.rateLimit === undefined
      ? (task.result as { resumeAt?: unknown } | undefined)?.resumeAt
      : task.rateLimit?.resumeAt;
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}
/**
 * 为实体生成可用 SQLite JSON 索引读取的投影，完整实体仍以压缩正文为准。
 * 各类版本标记供读取器识别缺失投影；交付语义哈希只覆盖影响交付判断的字段，
 * 使无关字段变化不必重建整个交付视图。
 * EN: Generate SQLite JSON-indexable entity projections while retaining the compressed body as
 * authoritative. Version markers reveal missing projections. Delivery semantic hashes cover only
 * fields affecting delivery decisions, avoiding full view rebuilds for unrelated changes.
 */
export function projection(table: Table, entity: any) {
  const readModel =
    table === 'runs'
      ? {
          id: entity.id,
          revision: entity.revision,
          title: entity.title,
          objective: entity.objective.slice(0, 240),
          kind: entity.kind,
          projectId: entity.projectId,
          rootTaskId: entity.rootTaskId,
          status: entity.status,
          reason: entity.reason,
          archived: entity.archived,
          createdAt: entity.createdAt,
          ...(entity.execution?.kind === 'docker-agent' ? { execution: { kind: 'docker-agent' } } : {}),
        }
      : table === 'tasks'
        ? {
            status: entity.status,
            waitReason: entity.waitReason,
            parentTaskId: entity.parentTaskId,
            waitingFor: entity.waitingFor,
            dependencyNeedsDecision:
              entity.waitReason === 'dependency_failed'
                ? entity.dependencyBlock?.causes.length !== 0
                : undefined,
            rateResumeAt: rateResumeAt(entity),
            taskPageVersion: 1,
            title: typeof entity.spec?.title === 'string' ? entity.spec.title.slice(0, 240) : undefined,
            staleDependency:
              Array.isArray(entity.dependencyBlock?.causes) &&
              entity.dependencyBlock.causes.some(
                (cause: { reason?: string } | null) => cause?.reason === 'stale_contract',
              ),
            rateSource: entity.rateLimit?.source,
          }
        : table === 'tool_operations'
          ? { taskId: entity.taskId, toolCallId: entity.toolCallId, name: entity.name, status: entity.status }
          : table === 'requests'
            ? {
                taskId: entity.taskId,
                status: entity.status,
                providerId: entity.providerId,
                usage: entity.usage
                  ? {
                      inputTotal: entity.usage.inputTotal,
                      outputTotal: entity.usage.outputTotal,
                      cost: entity.usage.cost,
                      cacheRead: entity.usage.cacheRead,
                      ttftMs: entity.usage.ttftMs,
                    }
                  : null,
              }
            : undefined;
  return stable({
    id: entity.id,
    runId: entity.runId,
    revision: entity.revision,
    ...(['runs', 'tasks', 'requests', 'tool_operations', 'inbox'].includes(table)
      ? { status: entity.status }
      : {}),
    ...(table === 'tasks'
      ? {
          schedulerVersion: 1,
          deliverySemanticHash: hash(
            stable({
              id: entity.id,
              status: entity.status,
              deliverables: entity.spec?.deliverables,
              acceptanceCriteria: entity.spec?.acceptanceCriteria,
              result: entity.result ?? null,
            }),
          ),
        }
      : {}),
    ...(table === 'artifacts'
      ? {
          deliverySemanticHash: hash(serializeDeliveryArtifactMetadata(entity)),
        }
      : {}),
    ...(table === 'runs' ? { archived: entity.archived } : {}),
    ...(table === 'runs' ? { sourceRunId: entity.source?.runId } : {}),
    ...(table === 'runs'
      ? {
          deliveryProjectionVersion: 1,
          deliveryReview: entity.deliveryReview
            ? {
                decision: entity.deliveryReview.decision,
                fingerprint: entity.deliveryReview.fingerprint,
                reviewedAt: entity.deliveryReview.reviewedAt,
              }
            : null,
        }
      : {}),
    ...(table === 'requests'
      ? {
          requestLedgerVersion: 2,
          requestLedger: ledgerProjection(entity),
          partialStreamRef:
            typeof entity.manifest?.partialStreamRef === 'string' ? entity.manifest.partialStreamRef : null,
        }
      : {}),
    ...(table === 'attempts' ? { taskId: entity.taskId, status: entity.status } : {}),
    ...(table === 'messages'
      ? {
          sessionId: entity.sessionId,
          ordinal: entity.ordinal,
          role: entity.role,
          reasoningDisplay: completedReasoning(entity.reasoningContent) ?? null,
          conversationLinks: conversationLinks(entity),
        }
      : {}),
    ...(readModel ? { readModelVersion: 1, readModel } : {}),
  });
}
