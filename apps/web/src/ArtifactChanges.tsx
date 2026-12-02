/**
 * 展示交付产物的变更及相关操作。
 * 以运行、复核和交付指纹隔离差异分页，串联元数据、文件预览及修订入口；实际交付记录和读取权限由服务端提供。
 * EN: Displays changes to delivered artifacts and the related actions. Scopes difference pagination by run, review, and delivery fingerprint and connects metadata, file preview, and revision controls; the server supplies delivery records and read authority.
 */
import { ErrorBlock } from './ErrorBlock';
import { Pagination } from './Pagination';
import { observeReadingOverflow } from './useOverflowFocusable';
import { useEffect, useRef, useState } from 'react';
import type {
  DeliveryArtifactChangePage,
  DeliveryArtifactMetadata,
} from '../../../packages/contracts/src/workflow';
import { useSurfaceClient } from './SurfaceClientContext';
import { ApiError } from './api';
import { DeliveryChanges } from './DeliveryChanges';
import { ArtifactRevisionEditor } from './ArtifactRevisionDraft';
import { deferredPanel } from './DeferredPanel';
import { DeliveryReadProgress, prepareDeliveryRead, type DeliveryWarmProgress } from './DeliveryReadProgress';
import './artifact-changes.css';

const FilePreview = deferredPanel(
  () => import('./ArtifactFilePreview').then((m) => m.ArtifactFilePreview),
  '产物预览',
);
type Props = {
  runId: string;
  reviewId: string;
  fingerprint: string | null;
  reload: () => void;
  reading?: boolean;
};
/**
 * 按运行、复核与交付指纹创建独立差异分页实例；任一身份变化会卸载旧状态，避免把上一版比较带入当前交付。
 * EN: Creates an isolated paginated comparison for the run, review, and delivery fingerprint; changing any identity remounts it so the previous comparison state cannot carry over.
 */
export function ArtifactChanges(props: Props) {
  /**
   * 运行、复核或交付指纹变化时重建分页状态，避免显示上一版差异。
   * EN: Rebuild pagination when the run, review, or delivery fingerprint changes so an older comparison is never shown as current.
   */
  return <ArtifactChangePages key={`${props.runId}:${props.reviewId}:${props.fingerprint}`} {...props} />;
}
/**
 * 展示冻结元数据；null 表示该侧无产物，不尝试从名称或其他版本推断内容。
 * EN: Displays frozen metadata. A null side means no artifact exists there; content is not inferred from a name or another version.
 */
function Metadata({ label, value }: { label: string; value: DeliveryArtifactMetadata | null }) {
  return (
    <section className="artifact-version" aria-label={`${label}产物元数据`}>
      <h5>{label}</h5>
      {value ? (
        <>
          <p
            className="workflow-prose artifact-change-reading"
            role="region"
            aria-label={`${label}产物完整名称`}
            ref={observeReadingOverflow}
          >
            {value.name}
          </p>
          <dl className="artifact-version-facts">
            <div>
              <dt>版本</dt>
              <dd>v{value.version}</dd>
            </div>
            <div>
              <dt>格式</dt>
              <dd>{value.mediaType}</dd>
            </div>
            <div>
              <dt>结构证据</dt>
              <dd>{value.verified ? '结构证据已核验' : '未核验'}</dd>
            </div>
            <div>
              <dt>摘要</dt>
              <dd>
                <code>{value.hash.slice(0, 12)}</code>
              </dd>
            </div>
          </dl>
          <details>
            <summary>完整产物标识</summary>
            <div
              className="artifact-change-reading artifact-identifiers"
              role="region"
              aria-label={`${label}完整产物标识`}
              ref={observeReadingOverflow}
            >
              产物 {value.id}
              <br />
              任务 {value.taskId}
              <br />
              SHA256 {value.hash}
            </div>
          </details>
        </>
      ) : (
        <p className="field-help">无此产物</p>
      )}
    </section>
  );
}
/**
 * 展开后才准备并读取差异页，分页绑定同一复核和当前交付指纹。
 * 409 或不可读冲突会保留已读页并锁定动作，要求重新读取整体交付以建立新的比较基线。
 * EN: Prepare and read difference pages only after expansion, binding pagination to one review and the current delivery fingerprint. On a 409 or unreadable conflict, retain loaded pages and lock actions until the whole delivery is reread to establish a new baseline.
 */
function ArtifactChangePages({ runId, reviewId, fingerprint, reload, reading = false }: Props) {
  const { api } = useSurfaceClient();
  const [open, setOpen] = useState(false),
    [offset, setOffset] = useState(0),
    [retry, setRetry] = useState(0);
  const [value, setValue] = useState<DeliveryArtifactChangePage>();
  const [loading, setLoading] = useState(false),
    [error, setError] = useState(''),
    [conflict, setConflict] = useState(false);
  const [preview, setPreview] = useState<string>();
  const previewTrigger = useRef<HTMLButtonElement | null>(null);
  const [progress, setProgress] = useState<DeliveryWarmProgress>();
  const readRequest = useRef<AbortController | null>(null);
  /**
   * 展开、指纹、分页或重试变化时先预热再读取冻结差异；响应校验运行/复核/页边界，清理取消整条读取链，旧请求不回写。
   * EN: On expansion, fingerprint, page, or retry changes, warm artifacts before reading frozen differences. Validate run/review/page bounds; cleanup aborts the read chain and blocks obsolete updates.
   */
  useEffect(() => {
    if (!open || !fingerprint || reading) {
      setLoading(false);
      setProgress(undefined);
      return;
    }
    const controller = new AbortController();
    readRequest.current = controller;
    setLoading(true);
    setProgress(undefined);
    setError('');
    setPreview(undefined);
    const query = new URLSearchParams({ expectedCurrentFingerprint: fingerprint, offset: String(offset) });
    void prepareDeliveryRead(api, { kind: 'run', id: runId }, controller.signal, setProgress)
      .then(() =>
        api<DeliveryArtifactChangePage>(
          `/runs/${runId}/delivery/reviews/${reviewId}/artifact-changes?${query}`,
          undefined,
          undefined,
          controller.signal,
        ),
      )
      .then((next) => {
        if (controller.signal.aborted) return;
        /**
         * 即使 HTTP 成功也验证页身份与边界，防止服务端版本变化后拼接不同快照。
         * EN: Validate page identity and bounds even after HTTP success so pages from different snapshots cannot be concatenated.
         */
        if (
          next.runId !== runId ||
          next.reviewId !== reviewId ||
          next.currentFingerprint !== fingerprint ||
          (next.page && (next.page.offset !== offset || next.page.limit !== 20)) ||
          next.items.length > 20
        )
          throw new ApiError('比较记录已变化，请重新读取复核后查看。', 'http', 409, 'DELIVERY_CHANGED');
        setValue(next);
        setConflict(false);
      })
      .catch((issue) => {
        if (controller.signal.aborted) return;
        setError(issue instanceof Error ? issue.message : '产物变化读取失败。');
        if (issue instanceof ApiError && (issue.status === 409 || issue.code === 'DELIVERY_UNREADABLE'))
          setConflict(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
          setProgress(undefined);
        }
      });
    return () => controller.abort();
  }, [api, runId, reviewId, fingerprint, offset, retry, open, reading]);
  const blocked = loading || reading || conflict;
  return (
    <details
      className="workflow-source artifact-changes"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>产物变化明细</summary>
      {open && (
        <>
          <p className="field-help">
            比较复核时与本次读取时的产物元数据。当前预览可能已更新，不代表旧版本正文仍可读取。
          </p>
          {!fingerprint && (
            <p className="field-help">当前交付不可读，暂时无法列出产物变化。原复核内容仍保留。</p>
          )}
          {reading && <p>正在重新读取复核…</p>}
          {loading && (
            <DeliveryReadProgress
              label="产物变化"
              progress={progress}
              cancel={() => {
                readRequest.current?.abort();
                setLoading(false);
                setProgress(undefined);
                setError('本次产物变化读取已取消，已读页面保留。可重试这一页。');
              }}
            />
          )}
          {error && (
            <ErrorBlock
              structured
              title="读取问题"
              detail={
                <>
                  <p
                    className="artifact-change-reading"
                    role="region"
                    aria-label="产物变化读取问题全文"
                    ref={observeReadingOverflow}
                  >
                    {error}
                  </p>{' '}
                  {value && <p>已读页面保留，尚未合并新的结果。</p>}
                </>
              }
              actions={
                <>
                  <button
                    type="button"
                    className="text-button"
                    disabled={loading || reading}
                    onClick={conflict ? reload : () => setRetry((n) => n + 1)}
                  >
                    {conflict ? '重新读取复核与交付' : '重试读取这一页'}
                  </button>
                </>
              }
              announcement="alert"
            />
          )}
          {value && !value.page && <DeliveryChanges value={value.changeSummary} />}
          {value?.page && (
            <>
              <p>
                {conflict ? '先前已读' : '已读取'} {value.items.length ? value.page.offset + 1 : 0}–
                {value.items.length ? value.page.offset + value.items.length : 0} / 共 {value.page.total}{' '}
                项产物变化
              </p>
              {!value.page.total && <p className="field-help">这份复核之后没有产物元数据变化。</p>}
              {value.items.map((item) => (
                <section className="workflow-artifact-change" key={item.artifactId}>
                  <h4>{{ added: '新增产物', removed: '移除产物', changed: '产物已变化' }[item.kind]}</h4>
                  <p
                    className="artifact-change-reading artifact-change-name"
                    role="region"
                    aria-label="变化产物完整名称"
                    ref={observeReadingOverflow}
                  >
                    {item.after?.name ?? item.before?.name ?? item.artifactId}
                  </p>
                  <div className="artifact-change-versions">
                    <Metadata label="复核时" value={item.before} />
                    <Metadata label="本次读取时" value={item.after} />
                  </div>
                  {item.currentArtifactId ? (
                    <button
                      type="button"
                      className="text-button"
                      disabled={blocked}
                      aria-expanded={preview === item.currentArtifactId}
                      onClick={(event) => {
                        previewTrigger.current = event.currentTarget;
                        setPreview(item.currentArtifactId!);
                      }}
                    >
                      预览当前产物
                    </button>
                  ) : (
                    <p className="field-help">此产物已从当前交付移除；仅保留历史元数据，不提供旧文件正文。</p>
                  )}
                  {fingerprint && (
                    <ArtifactRevisionEditor
                      runId={runId}
                      reviewId={reviewId}
                      fingerprint={fingerprint}
                      item={item}
                      disabled={blocked}
                    />
                  )}
                  {preview && preview === item.currentArtifactId && !conflict && (
                    <section className="workflow-preview" aria-label="变化产物当前预览">
                      <button
                        type="button"
                        className="text-button"
                        onClick={() => {
                          setPreview(undefined);
                          previewTrigger.current?.focus();
                        }}
                      >
                        收起当前预览
                      </button>
                      <FilePreview
                        key={preview}
                        id={preview}
                        checkpointKey={runId}
                        resolveLogContext={false}
                      />
                    </section>
                  )}
                </section>
              ))}
              <Pagination
                label="产物变化翻页"
                summary={
                  <>
                    <span className="workflow-pagination-summary">
                      第 {Math.floor(value.page.offset / 20) + 1} 页 · 本页 {value.items.length} 项
                    </span>
                  </>
                }
              >
                <div className="workflow-pagination-actions">
                  <button
                    type="button"
                    className="secondary"
                    disabled={blocked || !value.page.offset}
                    onClick={() => setOffset(Math.max(0, value.page!.offset - 20))}
                  >
                    上一页产物变化
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={blocked || !value.page.hasMore}
                    onClick={() => setOffset(value.page!.nextOffset!)}
                  >
                    下一页产物变化
                  </button>
                </div>
              </Pagination>
            </>
          )}
        </>
      )}
    </details>
  );
}
