/**
 * 展示项目请求和用量信息。
 * 按同一快照版本浏览请求明细和聚合用量，费用按币种分组并保留未知状态；不把浏览器汇总当作计费结算写入。
 * EN: Displays project request and usage accounting. Browses request detail and usage aggregates under one snapshot version, separating currencies and unknown costs without writing browser summaries as billing settlements.
 */
import { Pagination } from './Pagination';
import { ProjectQuality } from './ProjectQuality';
import { observeReadingOverflow } from './useOverflowFocusable';
import { useEffect, useId, useRef, useState } from 'react';
import type { ProjectUsageSummary, ProjectUsageTotals } from '../../../packages/contracts/src/project-usage';
import { useSurfaceClient } from './SurfaceClientContext';
import './project-usage.css';
import './project-usage-details.css';

/**
 * 按币种分别展示已知费用，并显示未知或未结算计数，避免把不同币种相加或把未知视作零。
 * EN: Shows known costs separately by currency and retains unknown/unsettled counts rather than summing currencies or treating unknown cost as zero.
 */
function Costs({ value }: { value: ProjectUsageTotals }) {
  /**
   * 分币种展示已知费用，同时保留费用未知或未结算的计数。
   * EN: Separate known cost by currency and retain unknown/unsettled counts.
   */
  return (
    <>
      {value.costs.length ? (
        value.costs.map((fee) => (
          <span key={fee.currency}>
            {fee.currency}{' '}
            {fee.amount.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 6 })}（
            {fee.requestCount} 次）
          </span>
        ))
      ) : (
        <span>暂无已知费用</span>
      )}
      {!value.costComplete && <small>费用不完整 · {value.costUnknownCount} 次未结算或费用未知</small>}
    </>
  );
}
/**
 * 展示请求状态、token和费用汇总；compact仅调整布局，费用仍由Costs保留币种与未知状态。
 * EN: Displays request-state, token, and cost totals; compact changes layout only, while Costs preserves currency and unknown-cost distinctions.
 */
function Totals({ value, compact = false }: { value: ProjectUsageTotals; compact?: boolean }) {
  return (
    <dl className={'project-usage-totals' + (compact ? ' project-usage-breakdown' : '')}>
      <div>
        <dt>请求次数</dt>
        <dd>
          {value.requestCount.toLocaleString()}
          <small>可读请求记录 {value.readableCount.toLocaleString()} 条</small>
          <small>
            已结算 {value.statuses.settled} · 预留 {value.statuses.reserved} · 结果未知{' '}
            {value.statuses.unknown} · 已释放 {value.statuses.released}
          </small>
        </dd>
      </div>
      <div>
        <dt>已报告 Token</dt>
        <dd>
          {(value.inputTokens + value.outputTokens).toLocaleString()}
          <small>
            输入 {value.inputTokens.toLocaleString()} · 输出 {value.outputTokens.toLocaleString()}
          </small>
          {!value.tokenComplete && <small>用量不完整 · {value.tokenUnknownCount} 次未结算或用量缺失</small>}
        </dd>
      </div>
      <div>
        <dt>已知费用估算</dt>
        <dd>
          <Costs value={value} />
        </dd>
      </div>
      {value.unavailableCount > 0 && (
        <div>
          <dt>读取缺口</dt>
          <dd>{value.unavailableCount} 次请求无法读取</dd>
        </div>
      )}
    </dl>
  );
}
/**
 * 按项目汇总请求、Token 和分币种已知费用。分页带 expectedVersion，使不同统计快照
 * 不能混在同一翻页过程；失败或取消保留上一成功页及其游标，刷新从新快照首页开始。
 * EN: Page usage with expectedVersion so statistics snapshots cannot mix. Failure/cancel retains last successful page/cursor; refresh starts a new snapshot from page one.
 */
export function ProjectUsage({ projectId, openRun }: { projectId: string; openRun: (id: string) => void }) {
  const { api } = useSurfaceClient();
  const identity = useId();
  type Position = { before: string; version: string; trail: string[] };
  /**
   * 创建不带游标和快照版本的首页位置，首次读取后再建立统一分页基线。
   * EN: Creates a first-page position without a cursor or snapshot version, allowing the first read to establish pagination baseline.
   */
  const firstPage = (): Position => ({ before: '', version: '', trail: [] });
  const [display, setDisplay] = useState<{ value: ProjectUsageSummary; position: Position }>();
  const [intent, setIntent] = useState<{ projectId: string; position: Position; attempt: number }>();
  const [read, setRead] = useState<{ status: 'loading' | 'ready' | 'cancelled' | 'failed'; error: string }>({
    status: 'loading',
    error: '',
  });
  const currentRead = useRef<AbortController | undefined>(undefined);
  const visible = display?.value.projectId === projectId ? display : undefined;
  const value = visible?.value;
  const position = visible?.position ?? firstPage();
  const loading = read.status === 'loading';
  const error = read.error;
  useEffect(() => {
    const controller = new AbortController();
    currentRead.current = controller;
    const target = intent?.projectId === projectId ? intent.position : firstPage();
    /**
     * 核对用量请求仍是当前控制器且未中断，阻止旧页回执改变当前账目。
     * EN: Checks that the usage request is current and un-aborted, preventing obsolete page responses from changing the displayed accounting data.
     */
    const active = () => currentRead.current === controller && !controller.signal.aborted;
    setRead({ status: 'loading', error: '' });
    const query = target.before
      ? '?before=' +
        encodeURIComponent(target.before) +
        '&expectedVersion=' +
        encodeURIComponent(target.version)
      : '';
    void api<ProjectUsageSummary>(
      `/projects/${projectId}/usage` + query,
      undefined,
      undefined,
      controller.signal,
    )
      .then((result) => {
        if (!active()) return;
        if (result.projectId !== projectId || (result.page.before ?? '') !== target.before)
          throw Error('返回的统计不属于当前项目或页面，请刷新。');
        /**
         * 仅成功响应推进显示页与导航轨迹。
         * EN: Only a successful response advances the displayed page and its navigation history.
         */
        setDisplay({ value: result, position: { ...target, version: result.version } });
        setRead({ status: 'ready', error: '' });
      })
      .catch((issue) => {
        if (active())
          setRead({
            status: 'failed',
            error: issue instanceof Error ? issue.message : '项目用量读取失败，请刷新。',
          });
      });
    return () => {
      controller.abort();
      if (currentRead.current === controller) currentRead.current = undefined;
    };
  }, [api, projectId, intent]);
  /**
   * 取消旧读取并发布新分页意图，递增尝试号支持同一页显式重试。
   * EN: Cancels the previous read and publishes a new page intent, incrementing its attempt to support explicit retries of the same page.
   */
  const request = (target: Position) => {
    currentRead.current?.abort();
    setIntent((previous) => ({ projectId, position: target, attempt: (previous?.attempt ?? 0) + 1 }));
  };
  /**
   * 停止当前用量读取并标记取消；保留原意图和已读页，避免修改依赖立即重新发起请求。
   * EN: Stops the active usage read and marks it cancelled, preserving intent and the loaded page so dependency changes do not immediately restart it.
   */
  const cancel = () => {
    currentRead.current?.abort();
    currentRead.current = undefined;
    /**
     * 保留意图供显式重试，此处修改会重启取消的读取。
     * EN: Keep the intent for an explicit retry; changing it here would restart the cancelled read.
     */
    setRead({ status: 'cancelled', error: '' });
  };
  return (
    <section className="project-usage" aria-label="项目用量总览">
      <div className="project-section-heading">
        <div>
          <h2>项目用量</h2>
          <p>按请求当时的模型与连接汇总，包含项目内全部任务及对话。</p>
        </div>
        <button type="button" className="secondary" disabled={loading} onClick={() => request(firstPage())}>
          刷新项目用量
        </button>
      </div>
      <p className="field-help">
        请求重试分别计数。Token
        是已报告部分，未知值不会记作零消耗；费用按请求用量和当时单价估算，只累计已结算且币种明确的记录。USD 与
        CNY 分别展示，订阅未知成本保持未知。
      </p>
      <ProjectQuality projectId={projectId} openRun={openRun} />
      {loading && (
        <div className="project-usage-read-state">
          <p>正在读取项目用量…</p>
          <button type="button" className="secondary" onClick={cancel}>
            取消本次读取
          </button>
        </div>
      )}
      {read.status === 'cancelled' && (
        <p role="status">
          本次项目用量读取已取消。{value ? '已读结果和当前页面保留。' : '尚无已读结果。'}可明确重试或刷新。
        </p>
      )}
      {error && (
        <p
          className="field-error project-usage-reading"
          role="alert"
          ref={observeReadingOverflow}
          aria-label="项目用量读取失败全文"
        >
          {error}
        </p>
      )}
      {(read.status === 'cancelled' || read.status === 'failed') && (
        <button
          type="button"
          className="secondary"
          onClick={() => request(intent?.projectId === projectId ? intent.position : firstPage())}
        >
          重试本次读取
        </button>
      )}
      {value && (
        <>
          {read.status !== 'ready' && (
            <p className="field-help project-usage-previous">
              下方为上次读取结果，仍显示第 {position.trail.length + 1} 页；当前统计尚未重新确认。
            </p>
          )}
          <dl className="project-usage-meta" aria-label="已读项目用量范围">
            <div>
              <dt>项目任务/对话</dt>
              <dd>{value.runCount}</dd>
            </div>
            <div>
              <dt>已读任务明细</dt>
              <dd>
                第 {position.trail.length + 1} 页 · 本页 {value.runs.length} 条
              </dd>
            </div>
            <div>
              <dt>统计生成时间</dt>
              <dd>{new Date(value.generatedAt).toLocaleString()}</dd>
            </div>
          </dl>
          <details className="project-usage-version">
            <summary>统计版本与项目标识</summary>
            <dl
              className="project-usage-identity project-usage-reading"
              ref={observeReadingOverflow}
              role="region"
              aria-label="项目用量完整统计版本与标识"
            >
              <div>
                <dt>项目标识</dt>
                <dd>{value.projectId}</dd>
              </div>
              <div>
                <dt>统计版本</dt>
                <dd>{value.version}</dd>
              </div>
            </dl>
          </details>
          {!value.readCoverage.complete && (
            <p className="field-error">部分记录或项目归属无法读取，汇总不完整。可读部分仍单独保留。</p>
          )}
          {value.unassignedRunCount > 0 && (
            <p className="field-help">
              另有 {value.unassignedRunCount} 条任务记录无法确定项目归属，未分配到此项目。
            </p>
          )}
          <Totals value={value.totals} />
          <h3>请求当时的连接与模型 · {value.connections.length} 项</h3>
          {!value.connections.length && (
            <p>{value.totals.requestCount ? '本次统计没有可展示的连接汇总。' : '此项目尚无请求记录。'}</p>
          )}
          <div className="project-usage-connections">
            {value.connections.map((connection, i) => (
              <article key={i}>
                <div className="project-usage-connection-heading">
                  <h4>连接 {i + 1}</h4>
                  <span>
                    {connection.source === 'subscription'
                      ? '订阅连接'
                      : connection.source === 'api'
                        ? 'API 连接'
                        : '连接类型未知'}
                  </span>
                </div>
                <dl
                  className="project-usage-identity project-usage-reading"
                  ref={observeReadingOverflow}
                  role="region"
                  aria-label={`第 ${i + 1} 项连接完整名称与模型`}
                >
                  <div>
                    <dt>连接名称</dt>
                    <dd>{connection.label}</dd>
                  </div>
                  <div>
                    <dt>模型</dt>
                    <dd>{connection.model || '模型未知'}</dd>
                  </div>
                  <div>
                    <dt>连接标识</dt>
                    <dd>{connection.providerId}</dd>
                  </div>
                  {connection.account && (
                    <div>
                      <dt>账号</dt>
                      <dd>{connection.account}</dd>
                    </div>
                  )}
                </dl>
                <details className="project-usage-connection-totals">
                  <summary>{connection.requestCount} 次请求 · 查看 Token 与费用明细</summary>
                  <Totals value={connection} compact />
                </details>
              </article>
            ))}
          </div>
          <h3>任务明细 · 本页 {value.runs.length} 条</h3>
          {!value.runs.length && <p>{value.runCount ? '本页没有任务明细。' : '当前统计没有项目任务。'}</p>}
          {value.runs.map((run, i) => (
            <article className="project-usage-run" key={run.runId}>
              <div className="project-section-heading">
                <h4
                  id={`${identity}-run-${i}`}
                  className="project-usage-reading"
                  ref={observeReadingOverflow}
                  aria-label={`本页第 ${i + 1} 条任务完整名称`}
                >
                  {run.title}
                </h4>
                {run.archived && <span className="project-usage-archived">已归档</span>}
                <button
                  type="button"
                  className="secondary"
                  aria-describedby={`${identity}-run-${i}`}
                  onClick={() => openRun(run.runId)}
                >
                  查看任务
                </button>
              </div>
              <p>
                {run.requestCount} 次请求 · 已报告 {(run.inputTokens + run.outputTokens).toLocaleString()}{' '}
                Token{!run.tokenComplete && '（不完整）'}
              </p>
              <div className="project-usage-fees">
                <Costs value={run} />
              </div>
              {run.unavailableCount > 0 && (
                <p className="field-error">{run.unavailableCount} 次请求无法读取</p>
              )}
              <details className="project-usage-run-totals">
                <summary>查看此任务完整结算与用量</summary>
                <Totals value={run} compact />
              </details>
            </article>
          ))}
          <Pagination
            label="项目用量任务分页"
            summary={
              <>
                <p className="field-help">
                  第 {position.trail.length + 1} 页 · 本页 {value.runs.length} 条
                  {value.page.hasMore ? ' · 还有更多任务' : ' · 已到最后一页'}
                </p>
              </>
            }
          >
            <button
              type="button"
              className="secondary"
              disabled={loading || !position.trail.length}
              onClick={() => {
                request({
                  before: position.trail.at(-1) || '',
                  version: position.version,
                  trail: position.trail.slice(0, -1),
                });
              }}
            >
              上一页任务
            </button>
            <button
              type="button"
              className="secondary"
              disabled={loading || !!error || !value.page.hasMore}
              onClick={() => {
                request({
                  version: value.version,
                  trail: [...position.trail, position.before],
                  before: value.page.nextBefore || '',
                });
              }}
            >
              下一页任务
            </button>
          </Pagination>
        </>
      )}
    </section>
  );
}
