/**
 * 展示交付内容读取进度。
 * 为单个读取者创建产物预热订阅，轮询阶段和取消精确jobId；不取消其他窗口的工作，也不替代正式交付读取。
 * EN: Displays delivery read-preparation progress. Creates a reader-owned artifact warm-up subscription, polls stages, and cancels the exact jobId without selecting another window job or replacing the final delivery read.
 */
import { observeReadingOverflow } from './useOverflowFocusable';
import { useId } from 'react';
import { ApiError, type SurfaceClient } from './api';
import './delivery-read-progress.css';

export type DeliveryWarmProgress = {
  jobId: string;
  runId?: string;
  projectId?: string;
  status: 'warming' | 'completed' | 'cancelled' | 'failed';
  scanned: number;
  total: number;
  backfilled: number;
  completedRuns?: number;
  totalRuns?: number;
  unavailableRuns?: number;
  error?: { code: string; message: string };
};
type Target = { kind: 'run' | 'project'; id: string };
/**
 * 按运行或项目目标生成产物预热API路径；后续创建、轮询、取消共用同一资源根。
 * EN: Builds the artifact warm-up API base for a run or project so creation, polling, and cancellation share the same resource scope.
 */
const baseFor = (target: Target) =>
  target.kind === 'run'
    ? `/runs/${target.id}/delivery/artifact-warm`
    : `/projects/${target.id}/delivery/artifact-warm`;

/**
 * 每个读取者持有自己的订阅；取消不会选中其他窗口最新的任务。
 * EN: A reader owns one subscription; cancelling it never selects another window's latest job.
 */
/**
 * 为本读取者创建独立预热订阅，并轮询到完成后才允许正式交付读取。
 * 取消时精确删除自己的 jobId；即使 POST 尚未结束也先等待创建收束，防止误取消其他窗口的工作。
 * EN: Create a separate warm-up subscription for this reader and poll until completion before reading the delivery. Cancel by this exact jobId. Even if POST is still pending, wait for creation to settle so another window's work cannot be cancelled accidentally.
 */
export async function prepareDeliveryRead(
  api: SurfaceClient['api'],
  target: Target,
  signal: AbortSignal,
  update: (progress: DeliveryWarmProgress) => void,
) {
  /**
   * 每个读取者使用独立 jobId；创建请求尚未结束时取消会等待创建收束再删除该任务。
   * EN: Each reader has its own jobId. If creation is still pending, wait for it to settle before deleting that job.
   */
  signal.throwIfAborted();
  const base = baseFor(target),
    jobId = crypto.randomUUID();
  let completed = false,
    cancellation: Promise<unknown> | undefined;
  /**
   * 即使在 POST 期间关闭读取者，也须等待创建结束后再 DELETE。
   * EN: Let creation settle before DELETE, including when the reader closes during POST.
   */
  const creation = api<DeliveryWarmProgress>(base, { jobId }, 'POST', AbortSignal.timeout(15_000));
  /**
   * 把取消请求合并为一个Promise；先等待本次创建收束再删除确定的jobId，清理失败不覆盖原读取结果。
   * EN: Coalesces cancellation into one promise, waiting for this creation to settle before deleting its exact jobId; cleanup failures do not replace the original read outcome.
   */
  const cancel = () => {
    cancellation ??= creation
      .catch(() => undefined)
      .then(() => api(base + '/' + jobId, {}, 'DELETE', AbortSignal.timeout(15_000)).catch(() => undefined));
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    let progress = await creation;
    for (;;) {
      signal.throwIfAborted();
      if (
        progress.jobId !== jobId ||
        (target.kind === 'run' ? progress.runId !== target.id : progress.projectId !== target.id)
      )
        throw Error('读取准备结果不属于当前页面，请重试。');
      update(progress);
      if (progress.status === 'completed') {
        completed = true;
        return;
      }
      if (progress.status !== 'warming')
        throw new ApiError(
          progress.error?.message || '本次读取准备已取消，请重新读取。',
          'http',
          progress.error?.code === 'DELIVERY_CHANGED' ? 409 : 422,
          progress.error?.code,
        );
      await new Promise<void>((resolve, reject) => {
        /**
         * 中断轮询间隔等待：清除计时器并以原信号原因拒绝，使取消不必等待下一次轮询。
         * EN: Interrupts the polling delay by clearing its timer and rejecting with the abort reason, avoiding a wait until the next poll.
         */
        const stop = () => {
          clearTimeout(timer);
          reject(signal.reason);
        };
        const timer = setTimeout(() => {
          signal.removeEventListener('abort', stop);
          resolve();
        }, 200);
        signal.addEventListener('abort', stop, { once: true });
        if (signal.aborted) stop();
      });
      progress = await api<DeliveryWarmProgress>(base + '/' + jobId, undefined, undefined, signal);
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    if (!completed) cancel();
  }
}

/**
 * 展示已处理记录与任务数，取消只影响本次读取准备，不撤销已回填数据或代表交付已验收。
 * EN: Display processed records and tasks. Cancellation stops only this read preparation; it neither rolls back backfilled data nor accepts the delivery.
 */
export function DeliveryReadProgress({
  progress,
  cancel,
  label = '交付读取',
}: {
  progress?: DeliveryWarmProgress;
  cancel: () => void;
  label?: string;
}) {
  const helpId = useId();
  return (
    <div
      className="delivery-read-progress"
      data-state={progress?.status || 'starting'}
      aria-label={label + '准备进度'}
    >
      <h3 className="delivery-read-title" ref={observeReadingOverflow}>
        {label}
      </h3>
      <p className="delivery-read-state" role={progress?.status === 'failed' ? 'alert' : 'status'}>
        {progress?.status === 'warming'
          ? '正在准备读取…'
          : progress?.status === 'completed'
            ? '准备步骤已结束，正在读取内容…'
            : progress?.status === 'failed'
              ? '读取准备未完成，请核对问题后重新读取。'
              : progress?.status === 'cancelled'
                ? '本次读取准备已取消，已处理的记录仍保留。'
                : '正在开始准备读取…'}
      </p>
      {progress && (
        <dl className="delivery-read-counts">
          <div>
            <dt>已处理产物记录</dt>
            <dd>
              {progress.scanned.toLocaleString()} / {progress.total.toLocaleString()} 份
            </dd>
          </div>
          {progress.totalRuns !== undefined && (
            <div>
              <dt>已处理任务</dt>
              <dd>
                {progress.completedRuns ?? 0} / {progress.totalRuns} 个
              </dd>
            </div>
          )}
        </dl>
      )}
      {progress?.status === 'warming' && (
        <progress
          aria-label={label + '已处理产物记录'}
          max={Math.max(1, progress.total)}
          value={Math.min(progress.scanned, progress.total)}
        />
      )}
      {progress?.status === 'failed' && progress.error?.message && (
        <p
          className="delivery-read-error"
          role="region"
          aria-label="交付读取准备错误全文"
          ref={observeReadingOverflow}
        >
          {progress.error.message}
        </p>
      )}
      <p className="field-help" id={helpId}>
        取消只停止本窗口的读取准备。已处理的记录和历史内容保留，不代表交付已经通过验收。
      </p>
      {!!progress?.unavailableRuns && (
        <p className="field-help delivery-read-gap">
          有 {progress.unavailableRuns} 个任务暂不可读，项目状态将保留读取缺口。
        </p>
      )}
      <button type="button" className="secondary" aria-describedby={helpId} onClick={cancel}>
        取消本次读取
      </button>
    </div>
  );
}
