import { terminalResourceRequirement, type ContextProjection } from '../../../packages/contracts/src/index';
import type { RunDetail } from './DetailReadState';
import { manageUsage } from './desktop';
import { EmptyState } from './EmptyState';
import { EmptyArtwork } from './Brand';
import { RecordHistory } from './RecordHistory';
import { deferredPanel } from './DeferredPanel';

const ContextOverview = deferredPanel(
  () => import('./ContextWindow').then((module) => module.ContextOverview),
  '上下文',
);

/**
 * 呈现运行的可观测用量。优先使用服务端完整汇总，旧数据回退到当前请求列表；
 * 未知费用、缺失缓存指标与终端未观测用量明确保留为未知，不以零代替。
 * EN: Show observable usage, preferring complete server summary and falling back to visible requests for legacy data. Keep unknown cost/cache/terminal measurement unknown instead of zero.
 */
export function UsagePanel({
  detail,
  totalTokens,
  configureContext,
  summaryLoading,
  loadSummary,
}: {
  detail: RunDetail;
  totalTokens: number;
  configureContext: (projection: ContextProjection) => void;
  summaryLoading: boolean;
  loadSummary: () => void;
}) {
  if (detail.run.execution?.kind === 'docker-agent') {
    const resources = terminalResourceRequirement(detail.run.execution.profile.resourcePreset);
    return (
      <div className="terminal-activity">
        <h3>Docker Agent 执行</h3>
        <p>
          {detail.run.execution.profile.label} · {detail.run.execution.profile.image}
        </p>
        <p className="field-help">
          外部 Agent 管理模型请求与用量，Elysia 未观测其 Token 与费用。请结合终端日志及服务商用量复核。
        </p>
        <p className="field-help">
          最长 {detail.run.limits.maxMinutes} 分钟 · 容器 {resources.cpus} CPU / {resources.memoryMiB / 1024}{' '}
          GiB 内存
        </p>
      </div>
    );
  }
  if (detail.summaryDeferred)
    return (
      <div className="info-note">
        <p>详细用量与上下文按需读取。</p>
        <button className="secondary" disabled={summaryLoading} onClick={loadSummary}>
          {summaryLoading ? '正在读取…' : '读取完整统计'}
        </button>
      </div>
    );
  const settled = detail.requests.filter((r) => r.status === 'SETTLED'),
    unknown = detail.requests.filter((r) => r.status === 'UNKNOWN');
  /**
   * 当前列表只在每条已结算记录都有费用值时展示合计；服务端汇总可覆盖分页限制。
   * EN: Sum visible records only when all settled records have cost; full server summary can span pagination.
   */
  const totalCostKnown = settled.length && settled.every((r) => r.usage?.cost !== null);
  const costs = settled.reduce((sum, r) => sum + (r.usage?.cost || 0), 0);
  const summary = detail.usageSummary;
  const requestCount = summary?.requestCount ?? detail.requests.length;
  const providerMetrics =
    summary?.providers ??
    [...new Set(detail.requests.map((r) => r.providerId))].map((providerId) => {
      const rows = detail.requests.filter((r) => r.providerId === providerId && r.usage);
      const ttft = rows.flatMap((r) => (typeof r.usage?.ttftMs === 'number' ? [r.usage.ttftMs] : []));
      return {
        providerId,
        input: rows.reduce((s, r) => s + (r.usage?.inputTotal ?? 0), 0),
        cacheRead:
          rows.length && rows.every((r) => typeof r.usage?.cacheRead === 'number')
            ? rows.reduce((s, r) => s + (r.usage?.cacheRead ?? 0), 0)
            : null,
        ttftMs: ttft.length ? ttft.reduce((a, b) => a + b, 0) / ttft.length : null,
      };
    });
  return (
    <>
      <ContextOverview
        contexts={detail.contexts || []}
        titleFor={(projection) =>
          detail.tasks.find((task) => task.id === projection.taskId)?.spec.title || '当前代理'
        }
        configure={configureContext}
      />
      <div className="panel-heading">
        <h3>调用与预算</h3>
        <span>按 requestId 去重</span>
      </div>
      <div className="metric-grid">
        <div>
          <span>模型请求</span>
          <strong>
            {requestCount}
            <small> / {detail.run.contract.budget.maxRequests}</small>
          </strong>
        </div>
        <div>
          <span>实际 Token</span>
          <strong>{totalTokens.toLocaleString()}</strong>
        </div>
        <div>
          <span>已知成本</span>
          <strong>
            {(summary?.costKnown ?? totalCostKnown) ? (summary?.cost ?? costs).toFixed(4) : '—'}
          </strong>
        </div>
        <div>
          <span>待核验调用</span>
          <strong>{summary?.unknownCount ?? unknown.length}</strong>
        </div>
      </div>
      {summary?.readCoverage && !summary.readCoverage.complete && (
        <p className="field-error" role="status">
          {summary.readCoverage.unavailable}{' '}
          条请求用量暂不可读取。请求总数包含这些记录，Token、厂商指标仅含可读取部分，完整成本未知。
        </p>
      )}
      <div className="budget-bar">
        <i
          style={{
            transform: `scaleX(${Math.min(1, requestCount / detail.run.contract.budget.maxRequests)})`,
          }}
        />
      </div>
      <div className="panel-heading">
        <h3>厂商缓存观测</h3>
      </div>
      {providerMetrics.map(({ providerId, input, cacheRead: cache, ttftMs }) => {
        const cacheKnown = cache !== null;
        return (
          <div className="cache-card" key={providerId}>
            <div>
              <strong>{providerId}</strong>
              <span>{cacheKnown && input ? Math.round((cache! / input) * 100) + '% 命中' : '待观测'}</span>
            </div>
            <p>
              读取 {cacheKnown ? cache!.toLocaleString() : '—'} / 输入 {input.toLocaleString()} Token
            </p>
            <small>平均首字 {ttftMs === null ? '—' : Math.round(ttftMs) + ' ms'}</small>
          </div>
        );
      })}
      {!requestCount && (
        <EmptyState
          artwork={<EmptyArtwork kind="workspace" />}
          title="等待真实调用"
          description="使用供应商返回的用量，缺失指标显示为未知。"
        />
      )}
      <div className="info-note">
        资料快照复用、厂商 Prompt 缓存和会话续接分别记录。未返回用量的请求保留预算预留；成本需要有效价格配置。
      </div>
      {(summary?.unknownCount ?? unknown.length) > 0 && (
        <p className="info-note">
          部分模型调用尚未确认实际用量。请结合服务商记录核对下方请求清单；预算预留仍保留，打开此页不会恢复执行。
        </p>
      )}
      {detail.agents.some((a) => ['chatgpt', 'codex'].includes(a.providerBinding.authMode || '')) && (
        <div className="info-note">
          此任务使用 ChatGPT 订阅；API 单价不适用于订阅调用。
          <button className="text-button" onClick={manageUsage}>
            管理 ChatGPT 用量
          </button>
        </div>
      )}
      <div className="panel-heading">
        <h3>请求清单</h3>
      </div>
      {detail.recordsLimited ? (
        <RecordHistory
          runId={detail.run.id}
          kind="requests"
          label="请求清单"
          version={detail.recordVersions?.requests ?? detail.run.revision}
          total={requestCount}
        />
      ) : (
        detail.requests.map((r) => (
          <details className="request-detail" key={r.id}>
            <summary>
              <span>{r.providerBinding.model}</span>
              <small>{r.status}</small>
            </summary>
            <pre>
              {JSON.stringify(
                { requestId: r.id, manifest: r.manifest, usage: r.usage, error: r.error },
                null,
                2,
              )}
            </pre>
          </details>
        ))
      )}
    </>
  );
}
