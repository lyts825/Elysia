/**
 * 按需浏览本项目的交付质量证据和分组比较。
 * EN: On-demand project delivery quality evidence and cohort comparison.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type {
  ProjectQualityAgentGroup,
  ProjectQualityCost,
  ProjectQualityEvidence,
  ProjectQualityMetrics,
  ProjectQualityReport,
  ProjectQualityReviewGroup,
  ProjectQualityRun,
} from '../../../packages/contracts/src/project-quality';
import { Disclosure } from './Disclosure';
import { EmptyState } from './EmptyState';
import { ErrorBlock } from './ErrorBlock';
import { Pagination } from './Pagination';
import { runStatusLabels } from './StatusBadge';
import { useSurfaceClient } from './SurfaceClientContext';
import './project-quality.css';

type Props = { projectId: string; openRun: (id: string) => void };
type CursorTrail = readonly string[];
type QualityPage = { report: ProjectQualityReport; trail: CursorTrail };
type QualityRead =
  | { status: 'loading'; trail: CursorTrail }
  | { status: 'failed'; trail: CursorTrail; message: string }
  | { status: 'ready' };

/** 展开时才读取，收起或切换项目立即中止。EN: Read only when expanded and cancel on close or project change. */
export function ProjectQuality({ projectId, openRun }: Props) {
  const [open, setOpen] = useState(false);
  return (
    <Disclosure
      className="project-quality"
      summary={<h3 className="project-quality-title">交付质量评估</h3>}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      {open && <QualityReader key={projectId} projectId={projectId} openRun={openRun} />}
    </Disclosure>
  );
}

/** 只使用已确认的分页位置。EN: Advance the visible page only after it is successfully read. */
function QualityReader({ projectId, openRun }: Props) {
  const { api } = useSurfaceClient();
  const currentRead = useRef<AbortController | undefined>(undefined);
  const [page, setPage] = useState<QualityPage>();
  const [read, setRead] = useState<QualityRead>({ status: 'loading', trail: [] });
  const request = useCallback(
    (trail: CursorTrail) => {
      currentRead.current?.abort();
      const controller = new AbortController();
      currentRead.current = controller;
      const isCurrent = () => currentRead.current === controller && !controller.signal.aborted;
      const before = trail.at(-1);
      const query = before ? '?before=' + encodeURIComponent(before) : '';
      setRead({ status: 'loading', trail });
      void api<ProjectQualityReport>(
        '/projects/' + encodeURIComponent(projectId) + '/quality' + query,
        undefined,
        undefined,
        controller.signal,
      )
        .then((report) => {
          if (!isCurrent()) return;
          if (report.projectId !== projectId || report.page.before !== (before ?? null)) {
            throw Error('返回的评估范围与当前请求不符，请刷新。');
          }
          setPage({ report, trail });
          setRead({ status: 'ready' });
        })
        .catch((issue: unknown) => {
          if (isCurrent()) {
            setRead({
              status: 'failed',
              trail,
              message: issue instanceof Error ? issue.message : '项目交付质量评估读取失败。',
            });
          }
        });
    },
    [api, projectId],
  );
  useEffect(() => {
    request([]);
    return () => currentRead.current?.abort();
  }, [request]);
  const loading = read.status === 'loading';
  return (
    <div className="project-quality-body">
      <div className="project-quality-toolbar">
        <p className="field-help">
          基于已记录的任务执行和评审证据。对比仅覆盖同一页样本，组间差异为描述性结果。
        </p>
        <button
          type="button"
          className="secondary"
          aria-disabled={loading}
          onClick={() => !loading && request([])}
        >
          刷新评估
        </button>
      </div>
      <div role="status" className="project-quality-status">
        {loading && <p>正在读取第 {read.trail.length + 1} 页评估…</p>}
        {read.status === 'ready' && page && (
          <p className="project-quality-announcement">
            已读取第 {page.trail.length + 1} 页评估，本页 {page.report.runs.length} 条任务。
          </p>
        )}
      </div>
      {read.status === 'failed' && (
        <ErrorBlock
          title={`第 ${read.trail.length + 1} 页评估读取失败`}
          detail={read.message}
          onRetry={() => request(read.trail)}
          retryLabel="重试读取评估"
          announcement="alert"
        />
      )}
      {page && (
        <>
          {read.status !== 'ready' && (
            <p className="field-help">下方仍显示上次成功读取的第 {page.trail.length + 1} 页。</p>
          )}
          <Pagination
            label="交付质量评估分页"
            busy={loading}
            summary={
              <p className="field-help">
                第 {page.trail.length + 1} 页 · 本页 {page.report.runs.length} 条任务
              </p>
            }
            previous={{
              label: '上一页评估',
              disabled: !page.trail.length,
              onActivate: () => request(page.trail.slice(0, -1)),
            }}
            next={{
              label: '下一页评估',
              disabled: !page.report.page.hasMore || !page.report.page.nextBefore,
              onActivate: () => {
                const next = page.report.page.nextBefore;
                if (next) request([...page.trail, next]);
              },
            }}
          />
          <QualityResults report={page.report} openRun={openRun} />
        </>
      )}
    </div>
  );
}

const reviewGroupLabels: Record<ProjectQualityReviewGroup, string> = {
  enabled: '已配置独立评审',
  disabled: '未配置独立评审',
  unknown: '独立评审配置未知',
};
const decisionLabels: Record<ProjectQualityRun['review']['firstDecision'], string> = {
  accepted: '首评采纳',
  changes_requested: '首评要求修改',
  unreviewed: '未评',
  unknown: '首评结果未知',
};
const evidenceLabels: Record<ProjectQualityEvidence, string> = {
  complete: '完整',
  partial: '部分可查',
  unavailable: '不可查',
};
const qualityNumber = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
const qualityPercent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 });
const qualityCost = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 8 });

/** 用本页同一分组口径呈现结果。EN: Present comparisons using a single grouping dimension for the current page. */
function QualityResults({ report, openRun }: { report: ProjectQualityReport; openRun: Props['openRun'] }) {
  const identity = useId();
  const [dimension, setDimension] = useState<'agents' | 'review'>('agents');
  const [runGroup, setRunGroup] = useState('');
  const { coverage } = report;
  const cohorts =
    dimension === 'agents'
      ? report.byAgentCount.map(({ key, metrics }) => ({ key, label: agentGroupLabel(key), metrics }))
      : report.byIndependentReview.map(({ key, metrics }) => ({
          key,
          label: reviewGroupLabels[key],
          metrics,
        }));
  const observed = cohorts.filter(({ metrics }) => metrics.runs > 0);
  const knownGroups = observed.filter(({ key }) => key !== 'unknown').length;
  const filterGroups = cohorts.filter(({ key, metrics }) => metrics.runs > 0 || key === runGroup);
  const visibleRuns = report.runs.filter(
    (run) =>
      !runGroup ||
      (dimension === 'agents' ? agentGroup(run.execution) : run.execution.independentReview) === runGroup,
  );
  const gaps: string[] = [];
  if (coverage.historyIncomplete) gaps.push(`${coverage.historyIncomplete} 条人工评审历史不完整`);
  if (coverage.unreadableRuns) gaps.push(`${coverage.unreadableRuns} 条任务记录无法完整读取`);
  if (coverage.agentCountUnknown) gaps.push(`${coverage.agentCountUnknown} 条任务的代理规模未知`);
  if (coverage.independentReviewUnknown) {
    gaps.push(`${coverage.independentReviewUnknown} 条任务的独立评审配置未知`);
  }
  if (coverage.unassignedRuns == null) gaps.push('本机归属未知的任务总数不可确定');
  else if (coverage.unassignedRuns) gaps.push(`本机另有 ${coverage.unassignedRuns} 条任务的项目归属未知`);
  return (
    <>
      <p className="field-help">生成于 {new Date(report.generatedAt).toLocaleString('zh-CN')}</p>
      {gaps.length > 0 && <p className="project-quality-coverage">证据缺口 · {gaps.join('；')}</p>}
      {report.runs.length ? (
        <>
          <section className="project-quality-section" aria-labelledby={`${identity}-summary`}>
            <h4 id={`${identity}-summary`}>本页总览</h4>
            <MetricGrid value={report.overall} minimumRateSamples={coverage.minimumRateSamples} />
          </section>
          <section className="project-quality-section" aria-labelledby={`${identity}-compare`}>
            <div className="project-quality-toolbar">
              <h4 id={`${identity}-compare`}>分组比较</h4>
              <label className="project-quality-field">
                比较维度
                <select
                  value={dimension}
                  onChange={(event) => {
                    setDimension(event.target.value === 'review' ? 'review' : 'agents');
                    setRunGroup('');
                  }}
                >
                  <option value="agents">实际代理规模</option>
                  <option value="review">独立评审配置</option>
                </select>
              </label>
            </div>
            {knownGroups < 2 && <p className="field-help">本页的已知分组少于两组，暂无法对照。</p>}
            <div className="project-quality-cohorts">
              {observed.map(({ key, label, metrics }) => (
                <article className="project-quality-cohort" key={key}>
                  <h5>
                    {label} <small>{metrics.runs} 条任务</small>
                  </h5>
                  <MetricGrid value={metrics} minimumRateSamples={coverage.minimumRateSamples} />
                </article>
              ))}
            </div>
          </section>
          <Disclosure
            className="project-quality-evidence"
            summary={`核对任务证据 · 本页 ${report.runs.length} 条`}
          >
            <div className="project-quality-toolbar">
              <label className="project-quality-field">
                筛选任务分组
                <select value={runGroup} onChange={(event) => setRunGroup(event.target.value)}>
                  <option value="">本页全部任务</option>
                  {filterGroups.map(({ key, label, metrics }) => (
                    <option key={key} value={key}>
                      {label} · {metrics.runs} 条
                    </option>
                  ))}
                </select>
              </label>
              <p className="field-help" role="status">
                显示 {visibleRuns.length} 条任务证据
              </p>
            </div>
            {visibleRuns.length ? (
              visibleRuns.map((run) => <RunEvidence key={run.runId} value={run} openRun={openRun} />)
            ) : (
              <EmptyState title="本页没有符合筛选的任务证据" />
            )}
          </Disclosure>
          <Disclosure className="project-quality-method" summary="指标口径">
            <ul>
              <li>
                首评采纳率以首个可确定的人工评审为准。未评和首评未知的任务另计，每组至少需要{' '}
                {coverage.minimumRateSamples} 份首评。
              </li>
              <li>
                代理规模包含实际启动的根、分工及评审代理。同一任务的重试合并计数。独立评审按任务当时的配置分组，实际轮次见任务证据。
              </li>
              <li>
                从根任务最早有记录的开始时间分别计至执行完成和首次人工采纳。耗时中位数仅使用起止时间明确的样本。
              </li>
              <li>按币种累计可估算费用。同名额外调用按同一任务内已结束的工具调用统计。</li>
              <li>历史样本的任务难度和配置可能不同，组间差异无法单独归因于代理规模或独立评审。</li>
            </ul>
          </Disclosure>
        </>
      ) : (
        <EmptyState
          title={coverage.unreadableRuns ? '本页没有可读取的质量评估样本' : '本页没有可评估的任务样本'}
          description="评估基于已记录的执行和评审活动。"
        />
      )}
    </>
  );
}

/** 代理数未知时归入未知组。EN: Assign unavailable counts to the unknown cohort. */
function agentGroup(execution: ProjectQualityRun['execution']): ProjectQualityAgentGroup {
  const count = execution.startedAgents;
  if (execution.agentEvidence !== 'complete' || count === null || count < 1) return 'unknown';
  return count > 8 ? '9+' : (String(count) as ProjectQualityAgentGroup);
}

/** 显示分组边界。EN: Give each group its visible sample boundary. */
function agentGroupLabel(key: ProjectQualityAgentGroup) {
  return key === 'unknown' ? '代理规模未知' : key === '9+' ? '9 个及以上代理' : `${key} 个代理`;
}

/** 保留缺失耗时，数值按人可读时间单位显示。EN: Preserve absent durations and use readable units for measured time. */
function duration(value: number | null) {
  if (value === null) return '暂无可计时样本';
  if (value >= 86_400_000) return qualityNumber.format(value / 86_400_000) + ' 天';
  if (value >= 3_600_000) return qualityNumber.format(value / 3_600_000) + ' 小时';
  if (value >= 60_000) return qualityNumber.format(value / 60_000) + ' 分钟';
  if (value >= 1000) return qualityNumber.format(value / 1000) + ' 秒';
  return qualityNumber.format(value) + ' 毫秒';
}

/** 金额按币种显示并贴近费用覆盖情况。EN: Keep currency totals together with their billing coverage. */
function CostEvidence({ value }: { value: ProjectQualityCost }) {
  return (
    <>
      {value.estimated.length ? (
        value.estimated.map(({ currency, amount, requestCount }) => (
          <span key={currency}>
            {currency} {amount > 0 && amount < 0.00000001 ? '< 0.00000001' : qualityCost.format(amount)}（
            {requestCount} 次）
          </span>
        ))
      ) : (
        <span>{value.requestCount || value.incompleteRuns ? '暂无已知费用' : '无请求记录'}</span>
      )}
      {value.incompleteRuns > 0 && (
        <small>
          费用不完整 · {value.incompleteRuns} 条任务
          {value.unknownRequests > 0 && ` · ${value.unknownRequests} 次请求费用未知`}
          {value.unreadableRequests > 0 && ` · ${value.unreadableRequests} 次请求无法读取`}
        </small>
      )}
    </>
  );
}

/** 总览和分组共享口径，计时和采纳均显示分母。EN: Use the same definitions in summary and cohorts and show timing and review sample sizes. */
function MetricGrid({
  value,
  minimumRateSamples,
}: {
  value: ProjectQualityMetrics;
  minimumRateSamples: number;
}) {
  const { review, intervention, tools } = value;
  return (
    <dl className="project-quality-metrics">
      <div>
        <dt>有执行完成证据</dt>
        <dd>
          {value.executionCompleted} / {value.runs} 条
          <small>
            执行耗时中位数 · {duration(value.medianExecutionMs)}（{value.executionTimeSamples} 条）
          </small>
        </dd>
      </div>
      <div>
        <dt>首评采纳率</dt>
        <dd>
          {review.firstAcceptanceRate === null
            ? `样本不足（需 ${minimumRateSamples} 份首评）`
            : qualityPercent.format(review.firstAcceptanceRate)}
          <small>
            {review.acceptedFirst} / {review.reviewed} 份可判定首评采纳 · 要求修改 {review.otherFirst} · 未评{' '}
            {review.unreviewed} · 未知 {review.unknown}
          </small>
        </dd>
      </div>
      <div>
        <dt>人工采纳</dt>
        <dd>
          {review.accepted} 条有采纳记录
          <small>
            首次采纳耗时中位数 · {duration(review.medianAcceptanceMs)}（{review.acceptanceTimeSamples} 条）
          </small>
        </dd>
      </div>
      <div>
        <dt>实际独立评审</dt>
        <dd>
          {value.independentReviewRuns} 条任务有评审轮次记录
          <small>
            共 {value.reviewRounds} 轮 · 有明确轮次的任务 {value.reviewRoundSamples} / {value.runs} 条
          </small>
        </dd>
      </div>
      <div>
        <dt>已知请求费用估算</dt>
        <dd>
          <CostEvidence value={value.cost} />
        </dd>
      </div>
      <div>
        <dt>人工干预与返工</dt>
        <dd>
          {intervention.actions} 次有记录的干预 · {intervention.reworkRuns} 条含返工信号
          <small>
            {intervention.runs} 条任务有干预记录
            {intervention.unknownRuns > 0 && ` · ${intervention.unknownRuns} 条证据不完整`}
          </small>
        </dd>
      </div>
      <div>
        <dt>工具调用</dt>
        <dd>
          {tools.observedCalls} 次已记录 · 同名额外调用 {tools.repeatedToolNameCalls} 次
          {tools.incompleteRuns > 0 && <small>{tools.incompleteRuns} 条任务的工具证据不完整</small>}
        </dd>
      </div>
    </dl>
  );
}

/** 逐条展现来源和未知状态，原任务提供完整核对入口。EN: Show evidence and unknowns per run with a link back to its full record. */
function RunEvidence({ value, openRun }: { value: ProjectQualityRun; openRun: Props['openRun'] }) {
  const identity = useId();
  const { execution, review, intervention, tools } = value;
  return (
    <Disclosure
      className="project-quality-run"
      summary={<span id={identity}>{value.title || '任务标题不可读取'}</span>}
    >
      <dl className="project-quality-metrics">
        <div>
          <dt>任务标识</dt>
          <dd>
            {value.runId}
            <small>
              {value.surface === 'native'
                ? '原生工作台'
                : value.surface === 'terminal'
                  ? '代理终端'
                  : '执行入口未知'}
              {value.createdAt && ` · 创建于 ${new Date(value.createdAt).toLocaleString('zh-CN')}`}
            </small>
          </dd>
        </div>
        <div>
          <dt>执行状态</dt>
          <dd>
            {value.status ? (runStatusLabels[value.status] ?? value.status) : '未知'}
            {value.archived && ' · 已归档'}
            <small>记录耗时 · {duration(execution.elapsedMs)}</small>
          </dd>
        </div>
        <div>
          <dt>实际代理与独立评审</dt>
          <dd>
            已核对启动代理 {execution.startedAgents ?? '未知'} · 其中评审代理{' '}
            {execution.startedReviewers ?? '未知'}
            <small>
              {reviewGroupLabels[execution.independentReview]} · 评审轮次 {execution.reviewRounds ?? '未知'} ·
              代理证据{evidenceLabels[execution.agentEvidence]}
            </small>
          </dd>
        </div>
        <div>
          <dt>人工评审</dt>
          <dd>
            {decisionLabels[review.firstDecision]} · 历史{evidenceLabels[review.coverage]}
            {review.firstAcceptedAt && (
              <small>首次采纳于 {new Date(review.firstAcceptedAt).toLocaleString('zh-CN')}</small>
            )}
            {!review.firstAcceptedAt && review.acceptedObserved && (
              <small>已有采纳记录，首次采纳时间未知</small>
            )}
            {review.firstAcceptanceMs !== null && (
              <small>首次采纳耗时 · {duration(review.firstAcceptanceMs)}</small>
            )}
          </dd>
        </div>
        <div>
          <dt>已知请求费用估算</dt>
          <dd>
            <CostEvidence value={value.cost} />
          </dd>
        </div>
        <div>
          <dt>人工干预与返工</dt>
          <dd>
            {intervention.coverage === 'unavailable' ? (
              '暂无可核对的干预证据'
            ) : (
              <>
                要求修改 {intervention.reviewChangeRequests} · 人工消息 {intervention.userMessages}（含重规划{' '}
                {intervention.replanRequests}）
                <small>
                  核对 {intervention.reconciliations} · 修订续接 {intervention.revisionFollowups} · 证据
                  {evidenceLabels[intervention.coverage]}
                </small>
              </>
            )}
          </dd>
        </div>
        <div>
          <dt>工具调用</dt>
          <dd>
            {tools.coverage === 'unavailable' ? (
              '暂无可核对的工具证据'
            ) : (
              <>
                {tools.observedCalls} 次已记录 · 同名额外调用 {tools.repeatedToolNameCalls} 次
                <small>工具证据{evidenceLabels[tools.coverage]}</small>
              </>
            )}
          </dd>
        </div>
      </dl>
      <button
        type="button"
        className="secondary"
        aria-describedby={identity}
        onClick={() => openRun(value.runId)}
      >
        查看原任务
      </button>
    </Disclosure>
  );
}
