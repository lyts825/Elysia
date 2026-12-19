import { createHash } from 'node:crypto';
import type { AgentTerminalProfile } from '../../contracts/src/index.js';

/**
 * 仅持久化公开文本和粗粒度工具活动，不保留私有思考或供应商原始stderr。 将终端输出解析并投影为可展示的文本。
 * EN: Persist only public text and coarse tool activity, never private thinking or raw vendor stderr. Parses terminal output into displayable public text.
 */
export class TerminalProjection {
  private pending = '';
  private redactionPending = '';
  private output = '';
  private bytes = 0;
  private hasResponseText = false;
  private lastClaudeResponseHash?: string;
  malformed = false;
  failed = false;
  completed = false;
  truncated = false;
  sessionId?: string;
  summary = '';
  /**
   * 冻结协议、公开输出预算、待脱敏值和增量回调；私有字段由协议解析白名单排除。
   * EN: Captures the protocol, public-output budget, redaction values, and delta callback; protocol allowlists exclude private fields.
   */
  constructor(
    private protocol: AgentTerminalProfile['protocol'],
    private limit: number,
    private secrets: string[] = [],
    private onText?: (text: string) => void,
  ) {}
  /**
   * 暂存足够长的尾部以识别跨数据块的敏感值，替换后才发送到展示与持久日志。
   * EN: Retains a sufficiently long tail to recognize secrets split across chunks, then redacts before display and durable logging.
   */
  private append(text: string) {
    this.redactionPending += text;
    for (const secret of this.secrets.filter(Boolean))
      this.redactionPending = this.redactionPending.split(secret).join('[已隐藏]');
    const hold = Math.max(0, ...this.secrets.map((secret) => secret.length - 1));
    const boundary = Math.max(0, this.redactionPending.length - hold);
    this.emit(this.redactionPending.slice(0, boundary));
    this.redactionPending = this.redactionPending.slice(boundary);
  }
  /**
   * 按脱敏后文本的 UTF-8 字节预算截取公开输出，超限标记截断并停止扩充持久展示文本。
   * EN: Clips public output against a UTF-8 budget after redaction; marks truncation and stops growing persisted display text at the limit.
   */
  private emit(text: string) {
    const remaining = Math.max(0, this.limit - this.bytes);
    const data = Buffer.from(text);
    this.bytes += data.length;
    const part = data.subarray(0, remaining).toString('utf8');
    this.output += part;
    this.truncated ||= data.length > remaining;
    if (part) this.onText?.(part);
  }
  /**
   * 文本协议直接投影；结构化协议按行解析，单行超限标记为 malformed 而不猜测内容。
   * EN: Text protocols project directly; structured protocols parse complete lines and mark oversized lines malformed instead of guessing content.
   */
  write(text: string) {
    if (this.protocol === 'text') {
      this.append(text);
      return;
    }
    this.pending += text;
    let newline: number;
    while ((newline = this.pending.indexOf('\n')) >= 0) {
      const line = this.pending.slice(0, newline);
      this.pending = this.pending.slice(newline + 1);
      this.line(line);
    }
    if (Buffer.byteLength(this.pending) > 256000) {
      this.malformed = true;
      this.pending = '';
    }
  }
  /**
   * 仅采纳各协议明确的公开回复和粗粒度工具事件，不把任意 JSON 字段作为助手正文。
   * EN: Accepts only protocol-defined public replies and coarse tool events, never arbitrary JSON fields as assistant text.
   */
  private line(line: string) {
    if (!line.trim()) return;
    if (Buffer.byteLength(line) > 256000) {
      this.malformed = true;
      return;
    }
    let event: any;
    try {
      event = JSON.parse(line);
    } catch {
      this.malformed = true;
      return;
    }
    if (
      !event ||
      typeof event !== 'object' ||
      typeof event[this.protocol === 'antigravity-stream-json' ? 'event' : 'type'] !== 'string'
    ) {
      this.malformed = true;
      return;
    }
    if (this.protocol === 'codex-jsonl') {
      if (event.type === 'thread.started' && typeof event.thread_id === 'string')
        this.sessionId = event.thread_id;
      if (event.type === 'turn.completed') this.completed = true;
      if (['error', 'turn.failed'].includes(event.type)) this.failed = true;
      if (
        event.type === 'item.completed' &&
        event.item?.type === 'agent_message' &&
        typeof event.item.text === 'string'
      ) {
        this.summary = event.item.text;
        this.append(event.item.text);
      } else if (
        event.type === 'item.completed' &&
        ['command_execution', 'file_change', 'mcp_tool_call'].includes(event.item?.type)
      )
        this.append(`[${event.item.type} · ${event.item.status ?? '已记录'}]\n`);
    } else if (this.protocol === 'antigravity-stream-json') {
      if (event.event === 'init' && typeof event.conversation_id === 'string')
        this.sessionId = event.conversation_id;
      if (event.event === 'step_update') {
        const step = event.step_update;
        if (!step || typeof step !== 'object') {
          this.malformed = true;
          return;
        }
        // 仅接收公开回复增量；工具详情、子代理和思考内容不投影。
        // EN: Accept only public response deltas, excluding tool details, subagents and thinking.
        if (step.step_type === 'agent_response' && typeof step.text_delta === 'string') {
          this.hasResponseText ||= !!step.text_delta;
          this.append(step.text_delta);
        } else if (step.step_type === 'tool' && step.state === 'DONE') {
          this.append(
            `[tool · ${typeof step.tool_name === 'string' ? step.tool_name.slice(0, 100) : '已记录'}]\n`,
          );
        }
      }
      if (event.event === 'result') {
        const result = event.result;
        if (!result || typeof result !== 'object' || typeof result.status !== 'string') {
          this.malformed = true;
          return;
        }
        this.completed = result.status === 'SUCCESS';
        this.failed ||= !this.completed;
        if (typeof result.response === 'string') {
          this.summary = result.response;
          if (!this.hasResponseText) this.append(result.response);
        }
      }
    } else if (this.protocol === 'claude-stream-json') {
      if (event.type === 'system' && typeof event.session_id === 'string') this.sessionId = event.session_id;
      if (event.type === 'assistant') {
        if (!Array.isArray(event.message?.content)) {
          this.malformed = true;
          return;
        }
        const response = event.message.content
          .filter((part: any) => part?.type === 'text' && typeof part.text === 'string')
          .map((part: any) => part.text)
          .join('');
        if (response) this.lastClaudeResponseHash = createHash('sha256').update(response).digest('hex');
        for (const part of event.message?.content ?? []) {
          if (part?.type === 'text' && typeof part.text === 'string') {
            this.hasResponseText ||= !!part.text;
            this.append(part.text);
          } else if (part?.type === 'tool_use')
            this.append(`[tool · ${typeof part.name === 'string' ? part.name.slice(0, 100) : '已记录'}]\n`);
        }
      }
      if (event.type === 'result') {
        this.completed = event.subtype === 'success' && event.is_error !== true;
        this.failed ||= !this.completed;
        if (typeof event.result === 'string') {
          this.summary = event.result;
          if (createHash('sha256').update(event.result).digest('hex') !== this.lastClaudeResponseHash)
            this.append(event.result + '\n');
        }
      }
    } else if (this.protocol === 'gemini-stream-json') {
      if (event.type === 'init' && typeof event.session_id === 'string') this.sessionId = event.session_id;
      if (event.type === 'message' && event.role === 'assistant' && typeof event.content === 'string')
        this.append(event.content);
      if (event.type === 'tool_use')
        this.append(
          `[tool · ${typeof event.tool_name === 'string' ? event.tool_name.slice(0, 100) : '已记录'}]\n`,
        );
      if (event.type === 'result') {
        this.completed = event.status === 'success';
        this.failed ||= !this.completed;
        this.summary = this.output + this.redactionPending;
      }
      if (event.type === 'error' && event.severity !== 'warning') this.failed = true;
    } else {
      if (event.type === 'session' && typeof event.sessionId === 'string') this.sessionId = event.sessionId;
      if (event.type === 'text' && typeof event.text === 'string') this.append(event.text);
      if (event.type === 'final' && typeof event.text === 'string') {
        this.completed = true;
        this.summary = event.text;
        this.append(event.text + '\n');
      }
      if (
        event.type === 'error' ||
        (event.type === 'status' && event.phase === 'turn_end' && event.reason !== 'completed')
      )
        this.failed = true;
      if (event.type === 'tool_call')
        this.append(`[tool · ${typeof event.tool === 'string' ? event.tool.slice(0, 100) : '已记录'}]\n`);
    }
  }
  /**
   * 排空最后一行和脱敏缓冲，校验可保存的 sessionId，并限制摘要长度。
   * EN: Drains the final line and redaction tail, validates a persistable session ID, and bounds the summary length.
   */
  finish() {
    if (this.protocol !== 'text' && this.pending.trim()) this.line(this.pending);
    this.pending = '';
    this.emit(this.redactionPending);
    this.redactionPending = '';
    if (this.protocol === 'text') {
      this.completed = !!this.output.trim();
      this.summary = this.output;
    }
    for (const secret of this.secrets.filter(Boolean))
      this.summary = this.summary.split(secret).join('[已隐藏]');
    if (
      this.sessionId &&
      (!/^[A-Za-z0-9_.:-]{1,200}$/.test(this.sessionId) ||
        this.secrets.some((secret) => secret && this.sessionId!.includes(secret)))
    )
      this.sessionId = undefined;
    this.summary = this.summary.slice(0, 8000);
    return this.output;
  }
}
