/** 代理和任务共用分页与恢复入口。根据当前详情、只读原因和运行授权显示可用动作。 */
import type { RunDetail } from './DetailReadState';
import { StatusBadge, statusTone, runStatusLabels } from './StatusBadge';
import { modelSwitchReason, modelTaskCanContinue, taskResumeReason } from './ModelSwitchGuards';
import { getTaskReadIndex, taskProgress } from './TaskReadIndex';
import { rateWaitText } from './RunFeedback';
import { agentOrder } from './agentOrder';
import { Icon } from './Icon';
import { Pagination } from './Pagination';
import { ToolReviewPanel } from './ToolReviewPanel';
import { deferredPanel } from './DeferredPanel';
const TaskGraph = deferredPanel(() => import('./TaskGraph').then((m) => m.TaskGraph), '任务图');
const PeerReviewPanel = deferredPanel(
  () => import('./PeerReviewPanel').then((m) => m.PeerReviewPanel),
  '模型评审',
);
const TaskRecovery = deferredPanel(() => import('./TaskRecovery').then((m) => m.TaskRecovery), '分支恢复');
const ContextMeter = deferredPanel(() => import('./ContextWindow').then((m) => m.ContextMeter), '上下文');
const reasons: Record<string, string> = {
  subscription_limit: 'ChatGPT 订阅额度受限，请在模型设置中管理用量',
  plan: '等待接受计划',
  user: '等待你的回答',
  children: '等待子任务',
  paused: '已暂停',
  interrupted: '服务中断，等待恢复',
  verification: '请求或操作待核验',
  limit: '达到运行上限',
  peer_review_limit: '评审轮次已用完，查看意见并新建任务继续',
  rate_limit: '等待账号额度',
  background_job: '后台命令执行中',
  dependency_failed: '依赖受阻，请查看来源分支',
  no_progress: '相同工具错误重复发生，已暂停此代理',
};

type Props = {
  detail: RunDetail;
  tab: 'tasks' | 'agents';
  archived: boolean;
  legacyTerminal: boolean;
  runReadOnly: boolean;
  busy: boolean;
  summaryLoading: boolean;
  agentPaging: boolean;
  feedbackTime: number;
  changeAgentPage: (cursor: string) => void;
  openTaskDetails: (taskId?: string) => void;
  registerTask: (id: string, element: HTMLDivElement | null) => void;
  openContext: (agentId: string) => void;
  switchModel: (agentId: string) => void;
  resume: (taskId: string) => void;
  preview: (taskId: string) => void;
};
export function RunParticipants({
  detail,
  tab,
  archived,
  legacyTerminal,
  runReadOnly,
  busy,
  summaryLoading,
  agentPaging,
  feedbackTime,
  changeAgentPage,
  openTaskDetails,
  registerTask,
  openContext,
  switchModel,
  resume,
  preview,
}: Props) {
  const isChat = detail.run.kind === 'chat';
  return (
    <>
      {detail.taskPage && (
        <Pagination
          label="代理分页"
          busy={agentPaging}
          summary={
            <>
              本页 {detail.agents.length} · 共 {detail.taskPage.total} 个代理（含总代理和上级）
            </>
          }
        >
          <button
            className="secondary"
            disabled={agentPaging || !detail.taskPage.after}
            onClick={() => void changeAgentPage(detail.taskPage!.previousCursor ?? '')}
          >
            上一页
          </button>
          <button
            className="secondary"
            disabled={agentPaging || !detail.taskPage.nextCursor}
            onClick={() => void changeAgentPage(detail.taskPage!.nextCursor!)}
          >
            下一页
          </button>
        </Pagination>
      )}
      {tab === 'tasks' && (
        <>
          {detail.run.contract.peerReview && <PeerReviewPanel run={detail.run} />}
          <ToolReviewPanel run={detail.run} events={detail.events} />
          <div className="panel-heading">
            <h3>执行拓扑</h3>
            <span>{taskProgress(detail)}</span>
          </div>
          <TaskGraph detail={detail} archived={archived || legacyTerminal} selectTask={openTaskDetails} />
          <div className="panel-heading">
            <h3>任务列表</h3>
            <span>按任务查看进度与结果</span>
          </div>
          {detail.tasks.map((t) => (
            <div
              className="task-detail"
              key={t.id}
              tabIndex={-1}
              ref={(element) => registerTask(t.id, element)}
            >
              <div>
                <strong>{t.spec.title}</strong>
                <StatusBadge tone={statusTone(t.status)} label={runStatusLabels[t.status] || t.status} />
              </div>
              <p>
                {t.waitReason === 'rate_limit'
                  ? rateWaitText(
                      t,
                      !archived &&
                        (detail.run.limits.scheduling !== 'async' ||
                          t.contractVersion === detail.run.contract.version) &&
                        (['READY', 'RUNNING'].includes(detail.run.status) ||
                          detail.run.reason === 'rate_limit'),
                      feedbackTime,
                      getTaskReadIndex(detail).dependencyReadiness(t.id),
                    )
                  : t.waitReason
                    ? reasons[t.waitReason] || t.waitReason
                    : t.spec.objective}
              </p>
              {t.status === 'FAILED' &&
                typeof t.result === 'object' &&
                t.result !== null &&
                'error' in t.result &&
                typeof t.result.error === 'string' && (
                  <p className="task-failure" role="alert">
                    {t.result.error}
                  </p>
                )}
              {(modelTaskCanContinue(t) || t.waitReason === 'dependency_failed') && (
                <TaskRecovery
                  task={t}
                  detail={detail}
                  archived={runReadOnly}
                  busy={busy}
                  locate={openTaskDetails}
                  resume={(id) => void resume(id)}
                />
              )}
              <small>
                {t.spec.providerId} · 深度 {t.depth}
              </small>
              {t.baseline && <code title={t.baseline}>基线 {t.baseline.slice(0, 10)}</code>}
              <button className="agent-preview-button" onClick={() => preview(t.id)}>
                预览此代理的工作 ↗
              </button>
              {t.workspace && (
                <p className="path-text" title={t.workspace}>
                  {t.workspace}
                </p>
              )}
              {Boolean(t.result) && (
                <details>
                  <summary>查看结果</summary>
                  <pre>{JSON.stringify(t.result, null, 2)}</pre>
                </details>
              )}
            </div>
          ))}
        </>
      )}
      {tab === 'agents' && (
        <>
          <div className="panel-heading">
            <h3>{isChat ? '会话模型' : '代理责任树'}</h3>
            <span>
              {detail.taskPage?.total ?? detail.agents.length}/{detail.run.limits.maxAgents ?? '不限'}
            </span>
          </div>
          {agentOrder(detail.agents).map((a) => {
            const task = detail.tasks.find((t) => t.id === a.taskId);
            const switchReason = legacyTerminal
              ? '旧终端记录仅供查看。'
              : modelSwitchReason(detail, archived, a.taskId);
            const continueReason = legacyTerminal
              ? '旧终端记录仅供查看。'
              : taskResumeReason(detail, archived, a.taskId);
            return (
              <div className="agent-card" key={a.id} style={{ marginLeft: (task?.depth || 0) * 14 }}>
                <div className="agent-avatar">
                  <Icon name={task?.spec.role === 'coordinator' ? 'spark' : 'tree'} size={18} />
                </div>
                <div>
                  <strong>
                    {task?.spec.role === 'coordinator'
                      ? isChat
                        ? '助手'
                        : '总代理'
                      : task?.spec.title ||
                        (detail.detailCoverage?.tasks.complete === false ? '任务记录暂不可读' : '代理')}
                  </strong>
                  <p>
                    {a.providerBinding.label} · {a.providerBinding.model}
                    {a.providerBinding.reasoningEffort ? ` · ${a.providerBinding.reasoningEffort}` : ''}
                  </p>
                  <small>独立会话 {a.sessionId.slice(0, 8)}</small>
                  <ContextMeter
                    projection={detail.contexts?.find((item) => item.agentId === a.id)}
                    disabled={busy || runReadOnly || summaryLoading}
                    open={() => void openContext(a.id)}
                  />
                  <button
                    className="agent-preview-button"
                    disabled={busy || !!switchReason}
                    title={switchReason || '为此代理选择模型'}
                    onClick={() => switchModel(a.id)}
                  >
                    切换模型
                  </button>
                  {task && modelTaskCanContinue(task) && (
                    <button
                      className="agent-preview-button"
                      disabled={
                        busy || !!continueReason || (!detail.run.authorized && task.phase !== 'planning')
                      }
                      onClick={() => void resume(task.id)}
                      title={continueReason || '仅恢复此代理，累计预算保持'}
                    >
                      继续此代理
                    </button>
                  )}
                  {switchReason && <small className="model-switch-help">{switchReason}</small>}
                  {!isChat && (
                    <button className="agent-preview-button" onClick={() => preview(a.taskId)}>
                      查看工作预览 ↗
                    </button>
                  )}
                </div>
                <span className={'status-dot ' + a.status.toLowerCase()} />
              </div>
            );
          })}
          <div className="info-note">
            {isChat
              ? '独立会话不绑定项目；后续回复使用当前会话模型。'
              : '每个实例独立保存会话、工具操作和工作目录。'}
            {detail.run.execution?.kind === 'docker-agent'
              ? 'Docker 终端使用冻结的配置和独立容器。'
              : '账号共享并发与速率额度。'}
          </div>
        </>
      )}
    </>
  );
}
