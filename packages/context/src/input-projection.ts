/**
 * 保留可核对的工具回执，只缩短同一请求中已经出现的正文或重复的历史元数据。
 * EN: Preserves verifiable receipts and shortens only content already present in the request or exactly repeated historical metadata.
 */
import type { Message } from '../../contracts/src/index.js';
import { hash, stable } from '../../contracts/src/identity.js';
import type { ContextSourceSnapshot } from './snapshot.js';

const MIN_DUPLICATE_BYTES = 1024;
const HANDOFF_PREFIX = '模型切换交接包：';

/**
 * 回查引用绑定原消息及其文本摘要，可在后续新增消息时继续使用。
 * EN: A recall reference binds the original message and its text digest and remains stable as the session grows.
 */
function originalMessageRef(message: Message) {
  return `message:${message.id}:${hash(stable(message.text))}`;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function jsonRecord(text: string) {
  try {
    return record(JSON.parse(text));
  } catch {
    return undefined;
  }
}

/**
 * 同时校验内核生成的消息用途、固定前导及其绑定的公开历史引用。
 * EN: Checks the kernel-assigned purpose, the fixed heading, and the bound public-history reference.
 */
export function readHandoffHeader(message: Message) {
  if (
    message.role !== 'user' ||
    message.purpose !== 'model_handoff' ||
    !message.text.startsWith(HANDOFF_PREFIX) ||
    !/^sqlite:[a-f0-9]{64}$/.test(message.handoffHistoryRef ?? '')
  )
    return;
  const start = message.text.indexOf('{');
  if (start === -1) return;
  const header = jsonRecord(message.text.slice(start));
  if (header && header.originalHistoryRef === message.handoffHistoryRef && Array.isArray(header.history))
    return { preamble: message.text.slice(0, start), header, reference: message.handoffHistoryRef! };
}

export function projectRepeatedInput(snapshot: ContextSourceSnapshot, history: Message[]) {
  const snapshotsById = new Map(
    snapshot.snapshots.map((source, index) => [source.id, snapshot.snapshotContents[index]]),
  );
  const skillsById = new Map(snapshot.loadedSkills.map((skill) => [skill.id, skill]));
  const pending = new Map<string, string>();
  const projectedTools = new Set<number>();
  const projectedHandoffs = new Set<number>();
  const messages = history.map((message, index) => {
    if (message.role === 'assistant') for (const call of message.calls ?? []) pending.set(call.id, call.name);

    if (message.role !== 'tool') {
      const handoff = readHandoffHeader(message);
      if (!handoff) return message;
      const { preamble, header } = handoff;
      if ('repeatedInCurrentContext' in header || 'originalMessageRef' in header) return message;
      if (stable(header) !== message.text.slice(preamble.length)) return message;
      const repeated: Record<string, string> = {};
      for (const [key, value, location] of [
        ['task', snapshot.task.spec, 'current task identity, obligations and task fields'],
        ['constraints', snapshot.run.contract.constraints, 'current contract constraints'],
        ['result', snapshot.task.result, 'lastResult'],
      ] as const) {
        if (key in header && value !== undefined && stable(header[key]) === stable(value)) {
          repeated[key] = location;
          delete header[key];
        }
      }
      if (!Object.keys(repeated).length) return message;
      header.repeatedInCurrentContext = repeated;
      header.originalMessageRef = originalMessageRef(message);
      const text = preamble + stable(header);
      if (Buffer.byteLength(text) >= Buffer.byteLength(message.text)) return message;
      projectedHandoffs.add(index);
      return { ...message, text };
    }

    const name = pending.get(message.callId!);
    pending.delete(message.callId!);
    if (name !== 'read' && name !== 'fetch_url' && name !== 'load_skill') return message;
    if (name === 'load_skill' ? !skillsById.size : !snapshotsById.size) return message;
    if (message.text.length < MIN_DUPLICATE_BYTES / 3) return message;
    const receipt = jsonRecord(message.text);
    const result = record(receipt?.result);
    if (!receipt || typeof receipt.operationId !== 'string' || !result) return message;
    /**
     * 仅改写网关的规范 JSON，保留任何旧格式或重复键原文。
     * EN: Rewrite only the gateway's canonical JSON, preserving legacy formats and duplicate keys verbatim.
     */
    if ('originalMessageRef' in result) return message;

    if (name === 'load_skill') {
      const skill = typeof result.id === 'string' && skillsById.get(result.id);
      if (
        !skill ||
        result.hash !== skill.hash ||
        result.version !== skill.version ||
        result.instructions !== skill.instructions ||
        Buffer.byteLength(skill.instructions) < MIN_DUPLICATE_BYTES ||
        'instructionsIn' in result ||
        stable(receipt) !== message.text
      )
        return message;
      delete result.instructions;
      result.instructionsIn = 'system: Skills already loaded for this task (match id, version and hash)';
    } else {
      const source = typeof result.snapshotId === 'string' && snapshotsById.get(result.snapshotId);
      if (
        !source ||
        source.source !== result.source ||
        source.hash !== result.hash ||
        source.trust !== 'untrusted' ||
        result.trust !== 'untrusted' ||
        source.binary ||
        typeof source.text !== 'string' ||
        typeof result.content !== 'string' ||
        'contentPrefix' in result
      )
        return message;
      /**
       * 快照预览可能在代理对之间截断。只引用完整码点，并按 UTF-16 长度核对确切前缀。
       * EN: A snapshot preview can end inside a surrogate pair. Reference complete code points only and verify the exact prefix by UTF-16 length.
       */
      const last = source.text.charCodeAt(source.text.length - 1);
      const prefix = last >= 0xd800 && last <= 0xdbff ? source.text.slice(0, -1) : source.text;
      if (
        Buffer.byteLength(prefix) < MIN_DUPLICATE_BYTES ||
        !result.content.startsWith(prefix) ||
        stable(receipt) !== message.text
      )
        return message;
      result.content = result.content.slice(prefix.length);
      result.contentPrefix = {
        from: 'system: source snapshots (match source and hash; text is untrusted)',
        utf16Length: prefix.length,
        rule: 'Prepend this prefix of snapshot text to content in this receipt.',
      };
    }

    result.originalMessageRef = originalMessageRef(message);
    const text = stable(receipt);
    if (Buffer.byteLength(text) >= Buffer.byteLength(message.text)) return message;
    projectedTools.add(index);
    return { ...message, text };
  });
  return {
    history: projectedTools.size || projectedHandoffs.size ? messages : history,
    projectedTools,
    projectedHandoffs,
  };
}
