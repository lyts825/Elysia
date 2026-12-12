import { performance } from 'node:perf_hooks';
import { ASYNC_RESIDENT_LIMIT } from '../../contracts/src/async-scheduling.js';
import type { Agent } from '../../contracts/src/index.js';
import type { SchedulingAccountUsage } from '../../storage/src/async-scheduling.js';

const MiB = 1024 * 1024;
const SAMPLE_MS = 300;
export const MAX_RESIDENT_BYTES = 512 * MiB;

/**
 * 老化配额与关键依赖共用原候选窗口，每四次成功派发至少一次先从轮转队列选择。
 * EN: Share the candidate window between priority and rotation, reserving every fourth successful dispatch for rotation.
 */
export function preferDownstream(dispatched: number) {
  return dispatched % 4 !== 3;
}

/**
 * 先使用硬下界拒绝明确无额度的请求；均值只限制并发探测，始终允许首个可行请求由精确账本判断。
 * EN: Reject only provably exhausted quota; average usage limits concurrent probes, with the first viable request left to the exact ledger checks.
 */
export function accountQuotaBlocks(
  binding: Agent['providerBinding'],
  usage: Pick<SchedulingAccountUsage, 'requests' | 'tokens'>,
  pending: number,
) {
  const availableTokens = binding.tpm - usage.tokens;
  // 永远无法满足的绑定交由模型请求层记录现有硬限制诊断。
  // EN: An intrinsically impossible binding still reaches the model layer's hard-limit diagnosis.
  if (binding.outputLimit > binding.tpm) return false;
  if (usage.requests + pending >= binding.rpm || availableTokens < binding.outputLimit) return true;
  if (!pending) return false;
  const average = usage.requests ? usage.tokens / usage.requests : 0;
  const expected = Math.max(average, binding.outputLimit);
  return pending >= Math.max(1, Math.floor(availableTokens / expected));
}

/**
 * 只调整后续派发。持续空闲且槽位有需求时逐步增加，事件循环忙或可用内存低时收缩。
 * EN: Tune future dispatch only. Grow gradually under demand when the host is idle; shrink under CPU or memory pressure.
 */
export function nextModelLimit(
  limit: number,
  utilization: number,
  availableBytes: number,
  saturated: boolean,
) {
  if (utilization >= 0.8 || (availableBytes > 0 && availableBytes < 128 * MiB))
    return Math.max(1, Math.floor(limit / 2));
  if (saturated && utilization <= 0.5) return Math.min(ASYNC_RESIDENT_LIMIT, limit + 1);
  return limit;
}

const residentLimit = (availableBytes: number) =>
  availableBytes > 0 ? Math.min(MAX_RESIDENT_BYTES, availableBytes / 4) : MAX_RESIDENT_BYTES;

export class AdaptiveCapacity {
  private last?: ReturnType<typeof performance.eventLoopUtilization>;
  private lastSample = 0;
  private saturated = false;
  modelLimit = ASYNC_RESIDENT_LIMIT;
  memoryLimit = residentLimit(process.availableMemory());

  observe(now = performance.now()) {
    if (this.last && now - this.lastSample < SAMPLE_MS) return;
    const current = performance.eventLoopUtilization();
    // 从首次派发开始计算 CPU 差值，装配和恢复的开销不影响初始容量。
    // EN: Measure CPU from the first dispatch so setup and recovery do not lower initial capacity.
    const utilization = this.last ? performance.eventLoopUtilization(current, this.last).utilization : 0;
    const available = process.availableMemory();
    this.modelLimit = nextModelLimit(this.modelLimit, utilization, available, this.saturated);
    this.memoryLimit = residentLimit(available);
    this.last = current;
    this.lastSample = now;
    this.saturated = false;
  }

  limitReached() {
    this.saturated = true;
  }
}
