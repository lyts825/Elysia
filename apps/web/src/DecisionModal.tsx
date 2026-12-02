import { useState } from 'react';
import type { Operation } from '../../../packages/contracts/src/index';
import { ActionBar } from './ActionBar';
import { Modal } from './Modal';

/**
 * 收集未知副作用的人工核验结论与证据说明。可选结果必须先通过 JSON 解析；
 * disabledReason 来自外层当前运行状态，核验记录本身不会在此组件中被改写。
 * EN: Collect human verification/outcome/evidence for unknown effects. Parse optional result JSON first; outer run state supplies disabledReason. This form does not itself rewrite verification records.
 */
export function DecisionModal({
  operation,
  close,
  submit,
  busy,
  disabledReason,
}: {
  operation: Operation;
  close: () => void;
  submit: (body: any) => void;
  busy: boolean;
  disabledReason: string;
}) {
  const [outcome, setOutcome] = useState('confirmed'),
    [processStopped, setProcessStopped] = useState(false),
    [note, setNote] = useState(''),
    [result, setResult] = useState(''),
    [parseError, setParseError] = useState('');
  return (
    <Modal title="核验副作用结果" subtitle="请先检查本机文件或进程证据，再提交决定" close={close} busy={busy}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (busy || disabledReason || (operation.name === 'job_execution' && !processStopped)) return;
          try {
            const parsed = result.trim() ? JSON.parse(result) : undefined;
            setParseError('');
            submit({
              operationId: operation.id,
              outcome,
              note,
              result: parsed,
              ...(operation.name === 'job_execution' ? { processStopped } : {}),
            });
          } catch {
            setParseError('结果需要是合法 JSON');
          }
        }}
      >
        <div className="form-body">
          {disabledReason && <p className="field-help">{disabledReason}</p>}
          <pre>{JSON.stringify(operation.evidence || operation.args, null, 2)}</pre>
          {operation.name === 'job_execution' && (
            <label className="checkbox-label">
              <input
                type="checkbox"
                required
                checked={processStopped}
                disabled={busy || !!disabledReason}
                onChange={(event) => setProcessStopped(event.target.checked)}
              />
              已核验命令及其子进程停止，并在证据说明中记录依据。停止不代表副作用已撤销。
            </label>
          )}
          <label>
            核验结论
            <select
              disabled={busy || !!disabledReason}
              value={outcome}
              onChange={(e) => setOutcome(e.target.value)}
            >
              <option value="confirmed">确认已应用</option>
              <option value="not_applied">确认未应用 / 失败</option>
            </select>
          </label>
          <label>
            证据说明
            <textarea
              required
              minLength={operation.name === 'job_execution' ? 5 : 1}
              maxLength={operation.name === 'job_execution' ? 2000 : undefined}
              disabled={busy || !!disabledReason}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          <label>
            工具结果 JSON（可选）
            <textarea
              disabled={busy || !!disabledReason}
              className="code-input"
              placeholder="留空时使用证据说明作为核验结果"
              value={result}
              onChange={(e) => setResult(e.target.value)}
            />
          </label>
          {parseError && <p role="alert">{parseError}</p>}
        </div>
        <ActionBar className="modal-footer">
          <button type="button" className="secondary" disabled={busy} onClick={close}>
            返回
          </button>
          <button className="primary" disabled={busy || !!disabledReason}>
            提交决定
          </button>
        </ActionBar>
      </form>
    </Modal>
  );
}
