import { useState, type FormEvent } from 'react';
import type { RequestRecord, Usage } from '../../../packages/contracts/src/index';

export type UsageDecision = {
  requestId: string;
  outcome: 'confirmed';
  usage: Usage;
  note: string;
};

export type UsageVerification = {
  busy: boolean;
  disabledReason: string;
  submit: (decision: UsageDecision) => Promise<boolean>;
};

/** 只提交实测值。预留量不能填入核验表，未观测的缓存和费用保留为空。
 * EN: Reservations never prefill observations. Unreported cache and cost values stay unknown. */
export function RequestReconciliation({
  request,
  verification,
}: {
  request: RequestRecord;
  verification: UsageVerification;
}) {
  const [error, setError] = useState('');
  const { busy, disabledReason, submit } = verification;
  const currency = request.providerBinding?.prices?.currency;
  const previous = request.usage;
  function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || disabledReason || request.status !== 'UNKNOWN') return;
    const data = new FormData(event.currentTarget);
    const input = Number(data.get('input'));
    const output = Number(data.get('output'));
    const cost = data.get('cost');
    const note = String(data.get('note') || '').trim();
    if (!note) return setError('请填写实际用量的核验依据。');
    if (![input, output].every((value) => Number.isSafeInteger(value) && value >= 0))
      return setError('Token 数量应为非负整数。');
    if (cost && (!Number.isFinite(Number(cost)) || Number(cost) < 0))
      return setError('费用应为非负数，未知时请留空。');
    setError('');
    void submit({
      requestId: request.id,
      outcome: 'confirmed',
      note,
      usage: {
        inputTotal: input,
        outputTotal: output,
        cacheRead: previous?.cacheRead ?? null,
        cacheWrite: previous?.cacheWrite ?? null,
        cacheWriteIncludedInInput: previous?.cacheWriteIncludedInInput ?? null,
        uncachedInput: previous?.uncachedInput ?? null,
        reasoning: previous?.reasoning ?? null,
        cost: currency ? (cost ? Number(cost) : null) : (previous?.cost ?? null),
        ttftMs: previous?.ttftMs ?? null,
        rawUsage: previous?.rawUsage ?? null,
      },
    });
  }
  return (
    <details className="decision-card usage-verification">
      <summary>
        核验用量 · {request.providerBinding?.model || request.providerId} · {request.id.slice(0, 8)}
      </summary>
      <p>
        {new Date(request.startedAt).toLocaleString()} ·{' '}
        {request.providerBinding?.label || request.providerId}
      </p>
      <p>
        请求 ID <code>{request.id}</code>
      </p>
      {request.error && <p>{request.error}</p>}
      <p>
        请对照服务商记录填写本次请求的实际用量。核验完成后，符合执行条件的任务会继续。已暂停或已停止的任务仍需手动恢复。
      </p>
      {disabledReason && <p className="field-help">{disabledReason}</p>}
      <form onSubmit={verify}>
        <fieldset disabled={busy || !!disabledReason}>
          <label>
            输入 Token
            <input
              name="input"
              type="number"
              min="0"
              step="1"
              required
              defaultValue={previous?.inputTotal ?? ''}
            />
          </label>
          <label>
            输出 Token
            <input
              name="output"
              type="number"
              min="0"
              step="1"
              required
              defaultValue={previous?.outputTotal ?? ''}
            />
          </label>
          {currency && (
            <label>
              费用（{currency}，未知留空）
              <input name="cost" type="number" min="0" step="any" defaultValue={previous?.cost ?? ''} />
            </label>
          )}
          <label>
            核验依据
            <textarea name="note" required rows={2} placeholder="服务商用量记录的时间或凭据编号" />
          </label>
          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
          <button type="submit" className="secondary">
            提交用量核验
          </button>
        </fieldset>
      </form>
    </details>
  );
}
