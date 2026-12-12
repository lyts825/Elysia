/**
 * 提供上下文编译、快照和技能加载的公共入口。
 * 公开入口协调快照、纯编译和对象持久化，历史回查必须证明引用属于当前代理。
 *
 * EN: Exposes context compilation, snapshot capture, and skill-loading entry points.
 * Coordinates capture, pure compilation, and persistence; history recall must prove agent-owned references.
 */
import { AppError, type Task, type Agent, type Message } from '../../contracts/src/index.js';
import { Store, stable } from '../../storage/src/index.js';

export { compactHistory, headTail, COMPACTION_ALGORITHM } from './compaction.js';
export { listSkills, loadSkill, SKILL_CATALOG_VERSION } from './skills.js';
export type { SkillSummary, LoadedSkill } from './skills.js';
import type { CompiledContext, ToolDefinition } from '../../contracts/src/model.js';

export { validatePairs } from '../../contracts/src/model.js';
export type { CompiledContext, ToolDefinition } from '../../contracts/src/model.js';
export { collectContextSnapshot, type ContextSourceSnapshot } from './snapshot.js';
export { compileContextSnapshot, type ContextCompilation } from './compiler.js';
import { collectContextSnapshot } from './snapshot.js';
import { compileContextSnapshot } from './compiler.js';
import { hash } from '../../contracts/src/identity.js';
import { textBoundary } from './compaction.js';
import { readHandoffHeader } from './input-projection.js';
/**
 * 一次采集并编译，然后在事务中保存引用对象；超预算时保留原始对象并报告限制。
 *
 * EN: Captures and compiles once, then saves referenced objects transactionally; over-budget failures retain originals and report the limit.
 */
export function compileContext(store: Store, task: Task, definitions: ToolDefinition[]): CompiledContext {
  const result = compileContextSnapshot(collectContextSnapshot(store, task, definitions));
  store.tx(() => {
    for (const object of result.objects) store.object(object);
  });
  if (result.blocked)
    throw new AppError(
      'CONTEXT_LIMIT',
      '上下文超过已分配窗口；请增大窗口或缩小不可裁剪的资料，原始历史已保留。',
      false,
      { contextMetrics: result.context.manifest.contextWindow },
    );
  return result.context;
}
/** 统计完整或匹配位置之前的 Unicode 码点。 EN: Count code points up to the optional match offset. */
function pointCount(text: string, end = text.length) {
  let count = 0;
  for (let i = 0; i < end; count++) i += text.codePointAt(i)! > 0xffff ? 2 : 1;
  return count;
}

type RecallMessage = Pick<Message, 'role' | 'text' | 'callId'> & {
  id?: string;
  calls?: { id?: string; name: string; arguments: string }[];
};

/**
 * 原会话公开交接只携带公开正文及工具名称/参数；不可带入私有重放数据。
 * EN: Public cross-model handoffs contain public text and tool names/arguments only; private replay data stays behind.
 */
function recallPublicHandoff(store: Store, reference: string): RecallMessage[] {
  const entries: unknown = JSON.parse(store.readObject(reference).toString('utf8'));
  if (!Array.isArray(entries)) throw new AppError('CONTEXT_REFERENCE_DENIED', '模型交接原文格式无效');
  return entries.map((entry) => {
    if (!entry || !['user', 'assistant', 'tool'].includes(entry.role) || typeof entry.text !== 'string')
      throw new AppError('CONTEXT_REFERENCE_DENIED', '模型交接消息格式无效');
    const calls = Array.isArray(entry.toolCalls)
      ? entry.toolCalls.map((call: { name?: unknown; arguments?: unknown } | null) => {
          if (typeof call?.name !== 'string' || typeof call.arguments !== 'string')
            throw new AppError('CONTEXT_REFERENCE_DENIED', '模型交接工具调用格式无效');
          return { name: call.name, arguments: call.arguments };
        })
      : undefined;
    return { role: entry.role, text: entry.text, calls };
  });
}

function recallSource(store: Store, task: Task, reference: string): RecallMessage[] {
  const agent = store.require<Agent>('agents', task.agentId);
  if (agent.runId !== task.runId || agent.taskId !== task.id)
    throw new AppError('CONTEXT_REFERENCE_DENIED', '上下文原文归属不匹配');

  const direct = /^message:([a-f0-9-]{36}):([a-f0-9]{64})$/.exec(reference);
  if (direct) {
    /**
     * 从当前会话证明归属。限制可读消息类型，并核对原文摘要。
     * EN: Proves ownership from the current session and checks the original digest for receipt/handoff references.
     */
    const message = store.sessionRecallMessage(task.runId, agent.sessionId, direct[1]);
    if (
      !message ||
      hash(stable(message.text)) !== direct[2] ||
      (message.role !== 'tool' && !readHandoffHeader(message))
    )
      throw new AppError('CONTEXT_REFERENCE_DENIED', '消息原文引用不属于当前会话');
    return [message];
  }

  /**
   * 对象本身的内容哈希不等于读取授权；必须先证明它被当前代理的请求或上下文事件引用。
   *
   * EN: An object hash is not read authorization; first prove that this agent request or context event references it.
   */
  // 交接和压缩记录各自证明归属。一条损坏的会话首消息不能否决另一份已核实的原文。
  // EN: Handoffs and compaction prove ownership independently. A damaged first message cannot invalidate a verified original.
  let handoffError: unknown;
  if (/^sqlite:[a-f0-9]{64}$/.test(reference)) {
    let first: Message | undefined;
    try {
      first = store.sessionRecallMessage(task.runId, agent.sessionId);
    } catch (error) {
      handoffError = error;
    }
    if (first && readHandoffHeader(first)?.reference === reference)
      return recallPublicHandoff(store, reference);
  }
  if (!store.ownsContextReference(task.runId, task.id, agent.id, reference))
    throw handoffError ?? new AppError('CONTEXT_REFERENCE_DENIED', '只能回查当前代理的上下文原文引用');
  const captured = JSON.parse(store.readObject(reference).toString('utf8'));
  if (
    captured.runId !== task.runId ||
    captured.taskId !== task.id ||
    captured.agentId !== agent.id ||
    !Array.isArray(captured.messages)
  )
    throw new AppError('CONTEXT_REFERENCE_DENIED', '上下文原文归属不匹配');
  return captured.messages as Message[];
}

/**
 * 从有归属凭据的原文读取历史资料，回查不会改变当前授权。
 * EN: Reads historical data from authenticated original sources; recall does not change current authorization.
 */
export function recallContext(
  store: Store,
  task: Task,
  input: {
    reference: string;
    offset?: number;
    limit?: number;
    query?: string;
    textOffset?: number;
    part?: 'text' | 'calls';
  },
) {
  const messages = recallSource(store, task, input.reference);
  const offset = input.offset ?? 0;
  const limit = input.limit ?? 5;
  if (
    !Number.isInteger(offset) ||
    offset < 0 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 10 ||
    (input.part !== undefined && input.part !== 'text' && input.part !== 'calls') ||
    (input.textOffset !== undefined && (!Number.isInteger(input.textOffset) || input.textOffset < 0))
  )
    throw new AppError('CONTEXT_RECALL_RANGE', '上下文回查范围无效');
  /**
   * 消息分页与正文分页分开：offset 是匹配消息序号，textOffset 是选中消息的 Unicode 码点偏移。
   *
   * EN: Message paging and text paging are separate: offset selects matched messages while textOffset is a Unicode code-point offset within the selected message.
   */
  const matches = messages
    .map((message, index) => ({ message, index }))
    .filter(
      ({ message }) =>
        !input.query ||
        message.text.includes(input.query) ||
        stable(message.calls ?? []).includes(input.query),
    );
  const selected = matches.slice(offset, offset + limit);
  return {
    reference: input.reference,
    trust: 'historical-data',
    total: matches.length,
    offset,
    nextOffset: offset + selected.length < matches.length ? offset + selected.length : null,
    messages: selected.map(({ message, index }) => {
      /**
       * 查询只命中工具参数时默认展示 calls，避免返回不含匹配内容的正文页。
       *
       * EN: If a query matches only tool arguments, defaults to calls instead of returning a text page without the match.
       */
      const part = input.part ?? (input.query && !message.text.includes(input.query) ? 'calls' : 'text');
      const content = part === 'calls' ? stable(message.calls ?? []) : message.text;
      const totalChars = pointCount(content);
      const matchOffset =
        input.query && input.textOffset === undefined
          ? pointCount(content, Math.max(0, content.indexOf(input.query)))
          : 0;
      const textOffset = input.textOffset ?? Math.max(0, matchOffset - 512);
      const start = textBoundary(content, textOffset);
      const end = textBoundary(content, 6000, start);
      const nextTextOffset = end < content.length ? textOffset + 6000 : null;
      return {
        index,
        id: message.id,
        role: message.role,
        callId: message.callId,
        calls: message.calls?.map(({ id, name }) => ({ id, name })),
        part,
        textOffset,
        totalChars,
        nextTextOffset,
        text: content.slice(start, end),
        truncated: textOffset > 0 || nextTextOffset !== null,
      };
    }),
  };
}
export { requestDifference } from './request-difference.js';
