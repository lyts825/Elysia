import { SegmentedTabs } from './SegmentedTabs';
import { observeReadingOverflow } from './useOverflowFocusable';
import { Pagination } from './Pagination';
import { StatusBadge, statusTone, runStatusLabels } from './StatusBadge';
import { OverflowMenu } from './OverflowMenu';
import { Notice, NoticeStack } from './Notice';
import React from 'react';
import {
  readTerminalCommunicationDraft,
  readTerminalResolutionDraft,
} from '../../../packages/contracts/src/terminal-communication';
import { readContinuationDraft } from './ContinuationDraft';
import type { Run } from '../../../packages/contracts/src/index';
import { Icon } from './Icon';
import { projectBoardKey } from './ProjectBoardDraft';
import { WorkbenchSaveStatus } from './WorkbenchPersistence';
import { ConversationScroll } from './ConversationScroll';
import { messageHistoryPageSize, messageHistoryWindowLimit } from './HistoryWindow';
import { ToolActivity } from './ToolActivity';
import { ReasoningView } from './ReasoningView';
import { isInboxUserMessage } from './MessageTimeline';
import { conversationCallKey } from './ConversationIndex';
import { modelTaskCanContinue } from './ModelSwitchGuards';
import { ComposerModelControl } from './ComposerModelControl';
import { PlanAlignmentLoader } from './PlanAlignmentLoader';
import { archiveFeedback } from './RunFeedback';
import { DetailReadNotice } from './DetailReadNotice';
import type { RunStopCurrentResult } from '../../../packages/contracts/src/run-reads';
import { MotionContent, Presence } from './Motion';
import {
  UsagePanel,
  SourceSummary,
  RunRevisionLinks,
  DeliveryStatusCard,
  PreviewPanel,
  PreviewDock,
  MarkdownDocument,
  TerminalRecovery,
  TerminalContinuation,
  TerminalCommunication,
  NativeInboxReceipts,
  BackgroundJobs,
  RunArtifactsPanel,
  TerminalRuntimePanel,
  ProjectWorkbench,
  ConversationSearch,
  RunParticipants,
} from './WorkspacePanels';
import type { WorkspaceModel } from './useWorkspace';

type Props = {
  workspace: Pick<
    WorkspaceModel,
    | 'api'
    | 'mutation'
    | 'localSurface'
    | 'terminalSurface'
    | 'modalOpen'
    | 'ready'
    | 'error'
    | 'setError'
    | 'readIssues'
    | 'retrying'
    | 'busy'
    | 'detail'
    | 'tab'
    | 'setTab'
    | 'previewOpen'
    | 'setPreviewOpen'
    | 'previewTaskId'
    | 'setPreviewTaskId'
    | 'artifactView'
    | 'setArtifactView'
    | 'streaming'
    | 'setStreaming'
    | 'providers'
    | 'agentPaging'
    | 'streamingReasoning'
    | 'setStreamingReasoning'
    | 'cacheState'
    | 'historyPosition'
    | 'historyLoading'
    | 'historySegment'
    | 'initialHistoryAnchor'
    | 'conversationSearchOpen'
    | 'setConversationSearchOpen'
    | 'lastAttentionCount'
    | 'setTaskCenterState'
    | 'conversationHistory'
    | 'summaryLoading'
    | 'previewFileTarget'
    | 'messageIndex'
    | 'visibleMessages'
    | 'logContexts'
    | 'previewFileLinks'
    | 'cache'
    | 'runId'
    | 'readSource'
    | 'readIssue'
    | 'project'
    | 'isChat'
    | 'archived'
    | 'legacyTerminal'
    | 'detailReadOnlyReason'
    | 'runReadOnly'
    | 'retryingDetailRun'
    | 'feedbackTime'
    | 'feedback'
    | 'questions'
    | 'questionNotice'
    | 'resumeTask'
    | 'taskDetailRefs'
    | 'pendingTaskFocus'
    | 'resumeTaskReason'
    | 'planRef'
    | 'questionRef'
    | 'runStatusRef'
    | 'terminalReviewRef'
    | 'terminalRecoveryRefs'
    | 'replyRef'
    | 'setAssignmentDrafts'
    | 'assignmentKey'
    | 'assignments'
    | 'assignmentReady'
    | 'setAssignmentReady'
    | 'rootAgent'
    | 'liveContext'
    | 'rootModelReason'
    | 'verificationDisabledReason'
    | 'decisionDisabledReason'
    | 'proposedChoice'
    | 'narrowLayout'
    | 'compactLayout'
    | 'navigationOpen'
    | 'setNavigationOpen'
    | 'setDetailsCollapsed'
    | 'setDetailsDrawerOpen'
    | 'setModal'
    | 'detailsRef'
    | 'sidebarCollapsed'
    | 'navigationDrawerOpen'
    | 'showDraftWarning'
    | 'detailsVisible'
    | 'detailsOverlayOpen'
    | 'mainMotion'
    | 'activeRunId'
    | 'runStream'
    | 'reasoningReadings'
    | 'streamRun'
    | 'connection'
    | 'navigation'
    | 'navigationEpoch'
    | 'workbenchNavigation'
    | 'projectLeaveGuard'
    | 'openPersistence'
    | 'replyKey'
    | 'reply'
    | 'replyDisabledReason'
    | 'replyHintId'
    | 'setReplyIntents'
    | 'replyIntentKey'
    | 'replyReceiptStatus'
    | 'replyReceiptRead'
    | 'cachedReplyReceipt'
    | 'pendingReplyReceipt'
    | 'replyIntent'
    | 'markReplyChanged'
    | 'canChooseReplyIntent'
    | 'clearReadIssue'
    | 'changeAgentPage'
    | 'changeHistory'
    | 'loadDetailedSummary'
    | 'retryDetailRecords'
    | 'openContext'
    | 'connect'
    | 'act'
    | 'sendReply'
    | 'reconcileReply'
    | 'selectRun'
    | 'openVerification'
    | 'openTaskCenterTarget'
    | 'openResourceOwner'
    | 'feedbackAction'
    | 'focusPendingTask'
    | 'openTaskDetails'
    | 'selectProject'
    | 'totalTokens'
    | 'runAction'
    | 'openArtifact'
  >;
  workspaceHome: React.ReactNode;
};

export function WorkspaceContent({ workspace, workspaceHome }: Props) {
  const {
    api,
    mutation,
    localSurface,
    terminalSurface,
    modalOpen,
    ready,
    error,
    setError,
    readIssues,
    retrying,
    busy,
    detail,
    tab,
    setTab,
    previewOpen,
    setPreviewOpen,
    previewTaskId,
    setPreviewTaskId,
    artifactView,
    setArtifactView,
    streaming,
    setStreaming,
    providers,
    agentPaging,
    streamingReasoning,
    setStreamingReasoning,
    cacheState,
    historyPosition,
    historyLoading,
    historySegment,
    initialHistoryAnchor,
    conversationSearchOpen,
    setConversationSearchOpen,
    lastAttentionCount,
    setTaskCenterState,
    conversationHistory,
    summaryLoading,
    previewFileTarget,
    messageIndex,
    visibleMessages,
    logContexts,
    previewFileLinks,
    cache,
    runId,
    readSource,
    readIssue,
    project,
    isChat,
    archived,
    legacyTerminal,
    detailReadOnlyReason,
    runReadOnly,
    retryingDetailRun,
    feedbackTime,
    feedback,
    questions,
    questionNotice,
    resumeTask,
    taskDetailRefs,
    pendingTaskFocus,
    resumeTaskReason,
    planRef,
    questionRef,
    runStatusRef,
    terminalReviewRef,
    terminalRecoveryRefs,
    replyRef,
    setAssignmentDrafts,
    assignmentKey,
    assignments,
    assignmentReady,
    setAssignmentReady,
    rootAgent,
    liveContext,
    rootModelReason,
    verificationDisabledReason,
    decisionDisabledReason,
    proposedChoice,
    narrowLayout,
    compactLayout,
    navigationOpen,
    setNavigationOpen,
    setDetailsCollapsed,
    setDetailsDrawerOpen,
    setModal,
    detailsRef,
    sidebarCollapsed,
    navigationDrawerOpen,
    showDraftWarning,
    detailsVisible,
    detailsOverlayOpen,
    mainMotion,
    activeRunId,
    runStream,
    reasoningReadings,
    streamRun,
    connection,
    navigation,
    navigationEpoch,
    workbenchNavigation,
    projectLeaveGuard,
    openPersistence,
    replyKey,
    reply,
    replyDisabledReason,
    replyHintId,
    setReplyIntents,
    replyIntentKey,
    replyReceiptStatus,
    replyReceiptRead,
    cachedReplyReceipt,
    pendingReplyReceipt,
    replyIntent,
    markReplyChanged,
    canChooseReplyIntent,
    clearReadIssue,
    changeAgentPage,
    changeHistory,
    loadDetailedSummary,
    retryDetailRecords,
    openContext,
    connect,
    act,
    sendReply,
    reconcileReply,
    selectRun,
    openVerification,
    openTaskCenterTarget,
    openResourceOwner,
    feedbackAction,
    focusPendingTask,
    openTaskDetails,
    selectProject,
    totalTokens,
    runAction,
    openArtifact,
  } = workspace;
  return (
    <main className="main" ref={mainMotion.ref} inert={modalOpen || navigationDrawerOpen}>
      <header className="topbar" inert={detailsOverlayOpen}>
        <div className="breadcrumb">
          <button
            className="icon-button sidebar-toggle"
            onClick={() =>
              narrowLayout
                ? setNavigationOpen(true)
                : mainMotion.change(() => cache.set('collapsed:sidebar', !sidebarCollapsed))
            }
            aria-label={narrowLayout ? '打开会话导航' : sidebarCollapsed ? '展开侧栏' : '收起侧栏'}
            aria-expanded={narrowLayout ? navigationOpen : !sidebarCollapsed}
            aria-controls={localSurface + '-session-navigation'}
            title={narrowLayout ? '打开会话导航' : sidebarCollapsed ? '展开侧栏' : '收起侧栏'}
          >
            <Icon name="panel" />
            {narrowLayout && <span>会话</span>}
          </button>
          <Icon name="folder" size={16} />
          {project && !terminalSurface ? (
            <button
              type="button"
              className="breadcrumb-project quiet-button"
              title="返回项目交付工作台"
              onClick={() => selectProject(project.id)}
            >
              {project.name}
            </button>
          ) : (
            <span
              className="breadcrumb-project"
              title={project?.name || (terminalSurface ? 'Agent 终端' : '独立对话')}
            >
              {project?.name || (terminalSurface ? 'Agent 终端' : '独立对话')}
            </span>
          )}
          <span className="slash">/</span>
          <strong title={detail?.run.objective}>
            {detail
              ? detail.run.title || detail.run.objective
              : project
                ? terminalSurface
                  ? '新建任务'
                  : '交付工作台'
                : terminalSurface
                  ? '选择项目'
                  : '新建对话'}
          </strong>
        </div>
        <div className="topbar-right">
          <button
            className="icon-button"
            aria-label="任务中心"
            title="任务中心"
            aria-describedby={
              ready && lastAttentionCount !== null ? localSurface + '-attention-count' : undefined
            }
            disabled={!ready}
            onClick={() => setModal('task-center')}
          >
            <Icon name="grid" size={17} />
            <span>任务中心</span>
            {ready && lastAttentionCount !== null && (
              <small className="last-attention-count" id={localSurface + '-attention-count'}>
                上次待办 {lastAttentionCount}
              </small>
            )}
          </button>
          <button
            type="button"
            className="local-chip port-chip quiet-button"
            popoverTarget={localSurface + '-location'}
            aria-label="本机地址与完整名称"
          >
            <Icon name="lock" size={12} />
            本机
          </button>
          <div popover="auto" id={localSurface + '-location'} className="location-info">
            <strong>当前位置</strong>
            {project && <p>项目 · {project.name}</p>}
            {detail && (
              <>
                <p>任务 · {detail.run.title || detail.run.objective}</p>
                {detail.run.title && <p>目标 · {detail.run.objective}</p>}
              </>
            )}
            <p>本机地址 · {location.origin}</p>
          </div>
          <button
            className="icon-button"
            onClick={() => void connect(true)}
            title="刷新"
            aria-label="刷新会话"
            disabled={retrying || busy}
            aria-busy={retrying}
          >
            <Icon name="refresh" size={16} />
            {retrying && <span>刷新中…</span>}
          </button>
        </div>
      </header>
      {showDraftWarning && !detailsOverlayOpen && (
        <WorkbenchSaveStatus snapshot={cacheState} open={openPersistence} />
      )}
      {(error || readIssue) && (
        <NoticeStack grouped={!!error && !!readIssue} count={Number(!!error) + Number(!!readIssue)}>
          {error && (
            <Notice
              tone="danger"
              title="操作失败"
              actions={
                <button className="icon-button" onClick={() => setError('')} aria-label="关闭错误">
                  <Icon name="close" size={16} />
                </button>
              }
            >
              {error}
            </Notice>
          )}
          {readIssue && (
            <Notice
              tone="warning"
              title="连接读取异常"
              role="none"
              actions={
                <>
                  {readIssue.retryable && (
                    <button
                      className="secondary"
                      aria-label="重试连接"
                      disabled={retrying || busy}
                      aria-busy={retrying}
                      onClick={() => void connect(true, readSource, readIssue.runId)}
                    >
                      <Icon name="refresh" size={16} />
                      {retrying ? '正在重试…' : '重试连接'}
                    </button>
                  )}
                  <button
                    className="icon-button"
                    onClick={() => readSource && clearReadIssue(readSource)}
                    aria-label="关闭连接错误"
                  >
                    <Icon name="close" size={16} />
                  </button>
                </>
              }
            >
              {readIssue.message}
              {readIssue.reopen && ' 请双击 Start-Elysia.vbs 重新打开 Elysia。'}
            </Notice>
          )}
        </NoticeStack>
      )}
      {!runId ? (
        project && !terminalSurface ? (
          <ProjectWorkbench
            key={project.id}
            project={project}
            cache={cache}
            navigationLifecycle={workbenchNavigation}
            raw={cacheState.entries[projectBoardKey(project.id)]?.value}
            draftIssue={cacheState.issues.find((issue) => issue.key === projectBoardKey(project.id))}
            openPersistence={openPersistence}
            freeComposer={workspaceHome}
            launch={() => setModal('project-item-run')}
            openTaskCenter={() => {
              setTaskCenterState((value) => ({ ...value, projectId: project.id, before: '', trail: [] }));
              setModal('task-center');
            }}
            openRun={async (id, review) => {
              const epoch = navigationEpoch.current,
                intent = projectLeaveGuard.begin();
              try {
                const target = await api<Run>('/runs/' + id + '/header');
                if (
                  epoch !== navigationEpoch.current ||
                  !projectLeaveGuard.current(intent) ||
                  navigation.current.runId ||
                  navigation.current.projectId !== project.id
                )
                  return;
                selectRun(target, {
                  intent,
                  /**
                   * 进入目标会话后按需打开任务复核入口，等待导航成功再定位任务。
                   * EN: Open task review when requested after navigating successfully to the owning run.
                   */
                  after: () => {
                    if (review) openTaskCenterTarget(id, 'review');
                  },
                });
              } catch (issue) {
                if (projectLeaveGuard.current(intent)) throw issue;
              }
            }}
          />
        ) : (
          workspaceHome
        )
      ) : detail ? (
        <>
          <div
            className="run-toolbar"
            inert={detailsOverlayOpen}
            ref={runStatusRef}
            tabIndex={-1}
            aria-label="执行状态"
          >
            <div className="run-status">
              <StatusBadge
                generating={
                  detail.run.status === 'RUNNING' &&
                  streamRun.current === detail.run.id &&
                  (Object.keys(streaming).length > 0 || Object.keys(streamingReasoning).length > 0)
                }
                tone={statusTone(feedback?.displayStatus || detail.run.status)}
                label={
                  runStatusLabels[feedback?.displayStatus || detail.run.status] ||
                  feedback?.displayStatus ||
                  detail.run.status
                }
              />
              <span className="run-reason" title={feedback?.text}>
                {feedback?.text}
              </span>
              {connection !== 'connected' && (
                <span className="connection-status" role="status">
                  {connection === 'reconnecting' ? '实时连接中断，正在重连…' : '正在连接实时更新…'}
                </span>
              )}
              {feedback?.action && !legacyTerminal && (
                <button className="primary run-next-action" disabled={busy} onClick={feedbackAction}>
                  <Icon
                    name={
                      feedback.action === 'limits' ? 'chart' : feedback.action === 'new' ? 'plus' : 'arrow'
                    }
                    size={14}
                  />
                  {
                    {
                      usage: '核验请求用量',
                      artifacts: detail.run.status === 'DONE' ? '查看产物' : '查看待核验操作',
                      plan: '查看计划',
                      reply: '补充回答',
                      questions: '查看问题',
                      archive: '查看归档',
                      limits: '查看限制',
                      settings: '管理模型用量',
                      tasks: '查看阻塞分支',
                      new: isChat ? '新建独立对话' : '新建任务',
                    }[feedback.action]
                  }
                </button>
              )}
            </div>
            <div className="run-controls">
              {resumeTask && modelTaskCanContinue(resumeTask) && (
                <button
                  className="secondary"
                  disabled={
                    busy || !!resumeTaskReason || (!detail.run.authorized && resumeTask.phase !== 'planning')
                  }
                  title={resumeTaskReason || '按已有授权继续总代理，累计预算保持'}
                  onClick={() => void runAction('resume_task', resumeTask.id)}
                >
                  <Icon name="play" size={14} />
                  继续总代理
                </button>
              )}
              {feedback?.control === 'pause' ? (
                <button
                  className="secondary"
                  disabled={busy || runReadOnly}
                  onClick={() => void runAction('pause')}
                >
                  <Icon name="pause" size={14} />
                  {detail.run.status === 'WAITING' && detail.run.reason === 'rate_limit'
                    ? '暂停自动重试'
                    : '暂停'}
                </button>
              ) : (
                (feedback?.control === 'resume' || feedback?.control === 'retry') && (
                  <button
                    className="secondary"
                    disabled={busy || runReadOnly}
                    title={feedback.control === 'retry' ? '按已有授权重试，累计预算保持' : undefined}
                    onClick={() => void runAction('resume')}
                  >
                    <Icon name="play" size={14} />
                    {detail.localExecutionStopped
                      ? '恢复本机调度'
                      : feedback.control === 'retry'
                        ? '重试'
                        : '恢复'}
                  </button>
                )
              )}
              <button
                className="quiet-button"
                aria-expanded={conversationSearchOpen}
                onClick={() => setConversationSearchOpen((value) => !value)}
              >
                <Icon name="search" size={14} />
                搜索正文
              </button>
              <button
                className="quiet-button details-toggle"
                aria-expanded={detailsVisible}
                aria-pressed={detailsVisible}
                aria-controls={localSurface + '-run-details'}
                onClick={() => {
                  setPreviewOpen(false);
                  if (compactLayout) setDetailsDrawerOpen(!detailsVisible);
                  else setDetailsCollapsed(detailsVisible);
                  if (
                    !detailsVisible &&
                    detail.summaryDeferred &&
                    ['agents', 'artifacts', 'usage'].includes(tab)
                  )
                    void loadDetailedSummary();
                }}
              >
                <Icon name="panel" size={14} />
                {detailsVisible ? '收起详情' : isChat ? '模型与用量' : '任务详情'}
              </button>
              <button
                className="quiet-button preview-toggle"
                aria-pressed={previewOpen}
                aria-expanded={previewOpen}
                aria-controls={localSurface + '-run-preview'}
                onClick={() => setPreviewOpen(!previewOpen)}
              >
                <Icon name="panel" size={14} />
                {previewOpen ? '收起预览' : '打开预览'}
              </button>
              <OverflowMenu
                label="更多"
                items={[
                  { id: 'manage', label: '管理对话', onSelect: () => setModal('manage:runs') },
                  ...(!isChat
                    ? [{ id: 'contract', label: '任务约定', onSelect: () => setModal('contract') }]
                    : []),
                  ...(isChat && !terminalSurface && !archived
                    ? [
                        {
                          id: 'handoff',
                          label: '在项目中执行',
                          disabled: busy,
                          reason: '请等待当前操作完成',
                          onSelect: () => setModal('handoff'),
                        },
                      ]
                    : []),
                  ...(feedback?.limit && feedback.action !== 'limits'
                    ? [
                        {
                          id: 'limits',
                          label: '查看限制',
                          disabled: busy,
                          reason: '请等待当前操作完成',
                          onSelect: () => setModal('limits'),
                        },
                      ]
                    : []),
                ]}
              />
              {!['DONE', 'CANCELLED'].includes(detail.run.status) && (
                <button
                  className="quiet-button danger"
                  disabled={busy || runReadOnly}
                  onClick={() => void runAction('cancel')}
                >
                  <Icon name="stop" size={14} />
                  取消
                </button>
              )}
            </div>
          </div>
          <DetailReadNotice
            key={detail.run.id}
            detail={detail}
            busy={busy || retryingDetailRun === detail.run.id}
            retry={() => void retryDetailRecords()}
            retryPreview={() => void retryDetailRecords(false)}
            finished={['DONE', 'CANCELLED'].includes(detail.run.status)}
            clearHold={
              !archived &&
              !legacyTerminal &&
              ['DONE', 'CANCELLED'].includes(detail.run.status) &&
              detail.localExecutionStopped
                ? () => runAction('resume')
                : undefined
            }
            stop={
              !archived && !legacyTerminal && !['DONE', 'CANCELLED'].includes(detail.run.status)
                ? async () => {
                    let result: RunStopCurrentResult | undefined;
                    await act(async () => {
                      result = await mutation<RunStopCurrentResult>('/runs/' + detail.run.id + '/actions', {
                        action: 'stop_current',
                        expectedRevision: detail.run.revision,
                      });
                    });
                    if (!result) throw new Error('停止请求未确认，请检查提示后重试。');
                    return result;
                  }
                : undefined
            }
          />
          <div
            key={detail.run.id}
            className={'run-layout' + (previewOpen ? ' preview-open' : '') + (isChat ? ' chat-layout' : '')}
          >
            <section className="conversation" inert={detailsOverlayOpen}>
              {conversationSearchOpen && (
                <React.Suspense fallback={<p className="field-help">正在载入搜索…</p>}>
                  <ConversationSearch
                    embedded
                    onClose={() => setConversationSearchOpen(false)}
                    runId={detail.run.id}
                    disabled={historyLoading}
                    activeMessageId={historyPosition.current.around}
                    onSelect={(messageId) => changeHistory('', [], messageId)}
                  />
                </React.Suspense>
              )}
              <ConversationScroll
                positionKey={detail.run.id + ':' + historySegment}
                startAtLatest={
                  !detail.messagePage?.before && !detail.messagePage?.hasNewer && !initialHistoryAnchor
                }
                initialAnchor={initialHistoryAnchor}
                onCheckpoint={(reading) =>
                  conversationHistory.set(detail.run.id, {
                    ...reading,
                    following:
                      reading.following && !detail.messagePage?.before && !detail.messagePage?.hasNewer,
                    before: detail.messagePage?.before,
                    around: detail.messagePage?.anchorMessageId,
                  })
                }
                onReturnLatest={() => void changeHistory('', [])}
                olderCursor={
                  detail.messages.length + messageHistoryPageSize <= messageHistoryWindowLimit
                    ? detail.messagePage?.nextBefore
                    : undefined
                }
                olderLoading={historyLoading}
                olderError={
                  readIssues.detail?.runId === detail.run.id ? readIssues.detail.message : undefined
                }
                onLoadOlder={() =>
                  detail.messagePage?.nextBefore &&
                  void changeHistory(detail.messagePage.nextBefore, [
                    ...historyPosition.current.trail,
                    historyPosition.current.before,
                  ])
                }
              >
                {(detail.messagePage?.hasMore ||
                  detail.messagePage?.before ||
                  detail.messagePage?.hasNewer) && (
                  <Pagination
                    label="对话历史分页"
                    summary={
                      <>
                        <span>
                          {historyLoading
                            ? '读取历史…'
                            : detail.messagePage?.before || detail.messagePage?.hasNewer
                              ? `已加载 ${detail.messages.length} 条历史${detail.messages.length + messageHistoryPageSize > messageHistoryWindowLimit ? ' · 继续将切换历史段落' : ''}`
                              : '最近消息'}
                        </span>
                      </>
                    }
                  >
                    <button
                      className="secondary"
                      disabled={historyLoading || !detail.messagePage?.nextBefore}
                      onClick={() =>
                        void changeHistory(detail.messagePage!.nextBefore!, [
                          ...historyPosition.current.trail,
                          historyPosition.current.before,
                        ])
                      }
                    >
                      {detail.messages.length + messageHistoryPageSize > messageHistoryWindowLimit
                        ? '继续更早消息'
                        : '更早消息'}
                    </button>
                    {(detail.messagePage?.before || detail.messagePage?.hasNewer) && (
                      <>
                        <button
                          className="secondary"
                          disabled={historyLoading}
                          onClick={() => {
                            const trail = [...historyPosition.current.trail];
                            void changeHistory(trail.pop() || '', trail);
                          }}
                        >
                          更新消息
                        </button>
                        <button
                          className="text-button"
                          disabled={historyLoading}
                          onClick={() => void changeHistory('', [])}
                        >
                          返回最新
                        </button>
                      </>
                    )}
                  </Pagination>
                )}
                {legacyTerminal && (
                  <div className="system-note">
                    <Icon name="history" size={14} />
                    <span>旧终端记录 · 只读。新任务请切换到 Agent 终端。</span>
                  </div>
                )}
                {!isChat && (
                  <div className="user-message">
                    <div className="message-avatar user">你</div>
                    <div>
                      <span className="message-label">
                        {isChat ? '独立对话 · 你' : `任务目标 · ${project?.name || '项目'}`}
                      </span>
                      <p>{detail.run.objective}</p>
                    </div>
                  </div>
                )}
                {archived && (
                  <div className="system-note archive-note">
                    <Icon name="history" size={14} />
                    <span>{archiveFeedback(detail.run, !!project?.archived)}</span>
                    <button className="text-button" onClick={() => setModal('manage:archive')}>
                      查看归档
                    </button>
                  </div>
                )}
                {detail.run.source && <SourceSummary source={detail.run.source} />}
                {!terminalSurface && !legacyTerminal && (
                  <RunRevisionLinks
                    key={`revisions:${detail.run.id}`}
                    runId={detail.run.id}
                    openRun={selectRun}
                  />
                )}
                {!isChat && (
                  <div className="system-note">
                    <Icon name="lock" size={14} />
                    <span>
                      授权：读取{detail.run.contract.permissionProfile.write ? ' · 指定目录写入' : ''}
                      {detail.run.contract.permissionProfile.exec ? ' · 命令执行' : ''} ·{' '}
                      {detail.run.contract.permissionProfile.urls.length} 个网页来源。
                      {detail.run.planMode === false
                        ? '在创建时授权范围内执行。'
                        : !detail.run.acceptedPlanVersion && '计划接受后开始执行。'}
                      {detail.run.execution?.kind === 'docker-agent' &&
                        ` Docker · ${detail.run.execution.profile.label}`}
                    </span>
                  </div>
                )}
                {visibleMessages.map((m) => {
                  if (m.purpose === 'runtime_notice')
                    return (
                      <div className="system-note model-handoff" key={m.id} data-history-anchor={m.id}>
                        <Icon name="history" size={14} />
                        <details>
                          <summary>运行提醒</summary>
                          <pre>{m.text}</pre>
                        </details>
                      </div>
                    );
                  if (m.purpose === 'model_handoff')
                    return (
                      <div className="system-note model-handoff" key={m.id} data-history-anchor={m.id}>
                        <Icon name="history" size={14} />
                        <details>
                          <summary>模型已切换，已保留对话交接</summary>
                          <pre>{m.text}</pre>
                        </details>
                      </div>
                    );
                  const request = messageIndex.requests.get(m.requestId || '');
                  const agent =
                    messageIndex.sessions.get(m.sessionId) || messageIndex.agents.get(request?.taskId || '');
                  const task = messageIndex.tasks.get(agent?.taskId || '');
                  return (
                    <div className={'message ' + m.role} key={m.id} data-history-anchor={m.id}>
                      <div className={'message-avatar ' + m.role}>
                        {m.role === 'user' ? (
                          '你'
                        ) : m.role === 'tool' ? (
                          <Icon name="code" size={17} />
                        ) : (
                          <Icon name={task?.spec.role === 'coordinator' ? 'spark' : 'tree'} size={17} />
                        )}
                      </div>
                      <div className="message-body">
                        <div className="message-label">
                          {m.role === 'tool'
                            ? '工具返回'
                            : m.role === 'user'
                              ? isChat || isInboxUserMessage(m)
                                ? '你'
                                : '用户 / 交接'
                              : task?.spec.role === 'coordinator'
                                ? isChat
                                  ? '助手'
                                  : '总代理'
                                : task?.parentTaskId
                                  ? '子代理 · ' + (task.spec.title || '未命名')
                                  : task?.spec.title || '代理'}
                          <small>
                            {m.role === 'assistant'
                              ? request?.providerBinding.model || agent?.providerBinding.model
                              : ''}
                          </small>
                        </div>
                        {!terminalSurface &&
                        m.role === 'assistant' &&
                        (m.reasoning?.characters || m.reasoning?.readUnavailable) ? (
                          <ReasoningView
                            runId={detail.run.id}
                            messageId={m.id}
                            requestId={m.requestId}
                            reasoning={m.reasoning}
                            readings={reasoningReadings.current}
                          />
                        ) : null}
                        {m.text &&
                          (m.role === 'tool' ? (
                            <details open={initialHistoryAnchor?.id === m.id || undefined}>
                              <summary>查看结果</summary>
                              <pre>{m.text}</pre>
                            </details>
                          ) : m.role === 'assistant' ? (
                            <MarkdownDocument
                              text={m.text}
                              onLocalLink={
                                task && detail.run.contract.permissionProfile.read
                                  ? previewFileLinks.get(task.id)
                                  : undefined
                              }
                            />
                          ) : (
                            <p>{m.text}</p>
                          ))}
                        {!!m.calls?.length && (
                          <section className="tool-process" aria-label="工具调用与操作过程">
                            <div className="tool-process-heading">
                              <span>操作过程</span>
                              <small>本轮 {m.calls.length} 项工具调用</small>
                            </div>
                            <ol className="tool-process-calls" aria-label="按请求顺序列出的工具调用">
                              {m.calls.map((c, index) => (
                                <li key={`${c.id}:${index}`}>
                                  <ToolActivity
                                    invocationLabel={`调用 ${index + 1}`}
                                    call={c}
                                    operation={messageIndex.operations.get(conversationCallKey(m.id, c.id))}
                                    toolResponse={messageIndex.responses.get(conversationCallKey(m.id, c.id))}
                                    focused={
                                      !!initialHistoryAnchor?.id &&
                                      initialHistoryAnchor.id ===
                                        messageIndex.responses.get(conversationCallKey(m.id, c.id))?.id
                                    }
                                    taskStatus={task?.status}
                                  />
                                </li>
                              ))}
                            </ol>
                          </section>
                        )}
                      </div>
                    </div>
                  );
                })}
                {(streamRun.current === detail.run.id
                  ? [...new Set([...Object.keys(streaming), ...Object.keys(streamingReasoning)])]
                  : []
                )
                  .filter(
                    (taskId) =>
                      (streaming[taskId] || streamingReasoning[taskId]) &&
                      !detail.messagePage?.before &&
                      !detail.messages.some(
                        (message) =>
                          message.requestId && message.requestId === streamingReasoning[taskId]?.requestId,
                      ),
                  )
                  .map((taskId) => (
                    <div className="message assistant" key={taskId}>
                      <div className="message-avatar assistant">
                        <Icon name="spark" size={17} />
                      </div>
                      <div className="message-body">
                        <div className="message-label">
                          {streaming[taskId] ? '正在生成回答' : '正在思考'}
                          <span className="typing-dot" />
                        </div>
                        {!terminalSurface && streamingReasoning[taskId] && (
                          <ReasoningView
                            runId={detail.run.id}
                            requestId={streamingReasoning[taskId].requestId}
                            reasoning={streamingReasoning[taskId]}
                            liveText={streamingReasoning[taskId].text}
                            readings={reasoningReadings.current}
                            onPage={(text, offset) => {
                              if (activeRunId.current !== detail.run.id) return;
                              runStream.current.seedReasoning(
                                taskId,
                                streamingReasoning[taskId].requestId,
                                text,
                                offset,
                              );
                              setStreaming(runStream.current.texts());
                              setStreamingReasoning(runStream.current.reasonings());
                            }}
                          />
                        )}
                        {streaming[taskId] && (
                          <MarkdownDocument
                            text={streaming[taskId]}
                            onLocalLink={
                              detail.run.contract.permissionProfile.read
                                ? previewFileLinks.get(taskId)
                                : undefined
                            }
                          />
                        )}
                      </div>
                    </div>
                  ))}
                {!terminalSurface &&
                  detail.requests
                    .filter(
                      (request) =>
                        !detail.messagePage?.before &&
                        request.reasoning?.status === 'interrupted' &&
                        (request.reasoning.characters || request.reasoning.readUnavailable) &&
                        !detail.messages.some((message) => message.requestId === request.id),
                    )
                    .map((request) => (
                      <div
                        className="message"
                        key={`reasoning:${request.id}`}
                        data-reasoning-request={request.id}
                      >
                        <div className="message-avatar assistant">
                          <Icon name="history" size={17} />
                        </div>
                        <div className="message-body">
                          <div className="message-label">
                            已中断的思考 · {messageIndex.tasks.get(request.taskId)?.spec.title || '模型请求'}
                          </div>
                          <ReasoningView
                            runId={detail.run.id}
                            requestId={request.id}
                            reasoning={request.reasoning!}
                            readings={reasoningReadings.current}
                          />
                        </div>
                      </div>
                    ))}
                {detail.tasks
                  .filter(
                    (t) =>
                      t.status === 'RUNNING' &&
                      !streaming[t.id] &&
                      !streamingReasoning[t.id] &&
                      !detail.messagePage?.before,
                  )
                  .map((t) => (
                    <div className="message assistant pending-response" key={'pending:' + t.id}>
                      <div className="message-avatar assistant">
                        <Icon name="spark" size={17} />
                      </div>
                      <div className="message-body">
                        <div className="message-label">
                          {isChat ? '助手' : t.spec.title}
                          <span className="typing-dot" />
                        </div>
                        <p>
                          {detail.operations.some((o) => o.taskId === t.id && o.status === 'INTENT')
                            ? '正在执行工具，结果会自动更新…'
                            : detail.detailCoverage?.operations.complete === false
                              ? '部分操作记录无法读取，正在等待可用进度…'
                              : '正在等待模型响应…'}
                        </p>
                      </div>
                    </div>
                  ))}
                {questionNotice && (
                  <div className="question-card" ref={questionRef} tabIndex={-1}>
                    <p role="status">{questionNotice}</p>
                    <button
                      type="button"
                      className="text-button"
                      disabled={retryingDetailRun === runId}
                      onClick={() => void retryDetailRecords(false)}
                    >
                      {retryingDetailRun === runId
                        ? '正在核对问题…'
                        : detail.currentQuestions?.coverage.limited
                          ? '重新核对问题'
                          : '重试读取问题'}
                    </button>
                  </div>
                )}
                {questions.map((question, index) => (
                  <div
                    className="question-card"
                    key={question.eventId}
                    id={`${localSurface}-question-${question.taskId}`}
                    ref={!questionNotice && index === 0 ? questionRef : undefined}
                    tabIndex={-1}
                  >
                    <span className="eyebrow">需要你的输入 · {question.title}</span>
                    {question.questions.map((q, i) => (
                      <p key={i}>
                        {i + 1}. {q}
                      </p>
                    ))}
                  </div>
                ))}
                {detail.run.plan && (
                  <PlanAlignmentLoader
                    key={`plan:${detail.run.id}`}
                    anchorRef={planRef}
                    detail={detail}
                    providers={providers}
                    assignments={assignments}
                    assignmentReady={assignmentReady}
                    proposedChoice={proposedChoice}
                    busy={busy || !!detailReadOnlyReason}
                    archived={archived || legacyTerminal}
                    readOnlyReason={detailReadOnlyReason}
                    changeAssignment={(key, choice) =>
                      setAssignmentDrafts((old) => ({
                        ...old,
                        [assignmentKey]: { ...old[assignmentKey], [key]: choice },
                      }))
                    }
                    readyAssignment={(key, valid) =>
                      setAssignmentReady((old) => (old[key] === valid ? old : { ...old, [key]: valid }))
                    }
                    accept={() =>
                      !runReadOnly &&
                      void act(() =>
                        mutation('/runs/' + runId + '/plan/accept', {
                          expectedRevision: detail.run.revision,
                          version: detail.run.plan!.version,
                          assignments: detail.run
                            .plan!.tasks.filter(
                              (task) =>
                                !Object.hasOwn(detail.run.planRouting ?? {}, task.key) ||
                                Object.hasOwn(assignments, task.key),
                            )
                            .map((task) => ({
                              key: task.key,
                              ...(Object.hasOwn(assignments, task.key)
                                ? assignments[task.key]
                                : proposedChoice(task)),
                            })),
                        }),
                      )
                    }
                  />
                )}
                {detail.run.execution?.kind === 'docker-agent' && detail.run.reason === 'terminal_review' && (
                  <div
                    className="delivery-card"
                    ref={terminalReviewRef}
                    tabIndex={-1}
                    aria-label="终端交付验收"
                  >
                    <Icon name="terminal" size={24} />
                    <div>
                      <h3>Agent 终端已结束，等待验收</h3>
                      <p>在右侧查看终端记录和文件差异，确认交付符合约定后验收。</p>
                      <button
                        type="button"
                        className="text-button"
                        onClick={() => {
                          const operation = detail.operations
                            .filter((item) => item.name === 'terminal_agent')
                            .at(-1);
                          const transcriptId = (operation?.result as any)?.transcriptArtifactId;
                          const artifact =
                            detail.artifacts.find((item) => item.id === transcriptId) ?? detail.artifacts[0];
                          if (artifact) openArtifact(artifact);
                          else setPreviewOpen(true);
                        }}
                      >
                        查看日志与差异
                      </button>
                      <button
                        type="button"
                        className="primary"
                        disabled={busy || runReadOnly}
                        onClick={() =>
                          void act(() =>
                            mutation('/runs/' + detail.run.id + '/terminal/accept', {
                              expectedRevision: detail.run.revision,
                            }),
                          )
                        }
                      >
                        确认交付并验收
                      </button>
                      {!runReadOnly && (
                        <TerminalContinuation
                          key={detail.run.id}
                          run={detail.run}
                          messageRevision={Math.max(
                            0,
                            ...detail.events
                              .filter((event) =>
                                [
                                  'inbox.received',
                                  'terminal.inbox_applied',
                                  'terminal.message_resolved',
                                ].includes(event.type),
                              )
                              .map((event) => event.seq),
                          )}
                          disabled={busy}
                          act={act}
                          draft={readContinuationDraft(
                            cacheState.entries[`draft:terminal-continuation:${detail.run.id}`]?.value,
                          )}
                          changeDraft={(value) =>
                            cache.set(`draft:terminal-continuation:${detail.run.id}`, JSON.stringify(value))
                          }
                          submitted={(sent) => {
                            const key = `draft:terminal-continuation:${detail.run.id}`;
                            const current = readContinuationDraft(cache.get(key));
                            if (
                              JSON.stringify(current) ===
                              JSON.stringify(readContinuationDraft(JSON.stringify(sent)))
                            )
                              cache.set(key, JSON.stringify({ mode: current.mode, text: '', inboxIds: [] }));
                          }}
                        />
                      )}
                    </div>
                  </div>
                )}
                {detail.run.execution?.kind === 'docker-agent' && (
                  <div className="terminal-activity">
                    <h4>Docker 终端 · {detail.run.execution.profile.label}</h4>
                    {detail.events.some((event) => event.type === 'terminal.output') && (
                      <pre role="log" aria-label="终端公开输出">
                        {detail.events
                          .filter((event) => event.type === 'terminal.output')
                          .map((event) => String(event.payload?.text ?? ''))
                          .join('')
                          .slice(-16000)}
                      </pre>
                    )}
                    {!!detail.tasks.find((task) => task.id === detail.run.rootTaskId)?.result && (
                      <p className="field-help">
                        {String(
                          (detail.tasks.find((task) => task.id === detail.run.rootTaskId)?.result as any)
                            ?.terminal?.message ?? '',
                        )}
                      </p>
                    )}
                    <p className="field-help">
                      完整记录保存为产物，可在右侧预览。中断时保留工作目录，通过核验入口决定验收或暂停后手动恢复。
                    </p>
                  </div>
                )}
                {terminalSurface && detail.run.execution?.kind === 'docker-agent' && (
                  <TerminalCommunication
                    key={detail.run.id}
                    run={detail.run}
                    messageRevision={Math.max(
                      0,
                      ...detail.events
                        .filter((event) =>
                          ['inbox.received', 'terminal.inbox_applied', 'terminal.message_resolved'].includes(
                            event.type,
                          ),
                        )
                        .map((event) => event.seq),
                    )}
                    disabled={busy || runReadOnly}
                    draft={readTerminalCommunicationDraft(
                      cacheState.entries[`draft:terminal-communication:${detail.run.id}`]?.value,
                    )}
                    changeDraft={(value) =>
                      cache.set(`draft:terminal-communication:${detail.run.id}`, JSON.stringify(value))
                    }
                    resolutionDraft={readTerminalResolutionDraft(
                      cacheState.entries[`draft:terminal-resolution:${detail.run.id}`]?.value,
                    )}
                    changeResolutionDraft={(value) =>
                      cache.set(
                        `draft:terminal-resolution:${detail.run.id}`,
                        value ? JSON.stringify(value) : '',
                      )
                    }
                    resolutionSubmitted={(sent) => {
                      const key = `draft:terminal-resolution:${detail.run.id}`;
                      if (
                        JSON.stringify(readTerminalResolutionDraft(cache.get(key))) ===
                        JSON.stringify(readTerminalResolutionDraft(JSON.stringify(sent)))
                      )
                        cache.set(key, '');
                    }}
                    submitted={(sent) => {
                      const key = `draft:terminal-communication:${detail.run.id}`;
                      if (
                        JSON.stringify(readTerminalCommunicationDraft(cache.get(key))) ===
                        JSON.stringify(readTerminalCommunicationDraft(JSON.stringify(sent)))
                      )
                        cache.set(key, JSON.stringify({ targetRunId: sent.targetRunId, text: '' }));
                    }}
                    onNavigate={(target) => void openResourceOwner(target)}
                  />
                )}
                {detail.terminalRuntime && (
                  <TerminalRuntimePanel
                    snapshot={detail.terminalRuntime}
                    tasks={detail.tasks}
                    onNavigate={(runId, operationId) => void openResourceOwner(runId, operationId)}
                  />
                )}
                {detail.run.execution?.kind === 'docker-agent' &&
                  detail.run.reason === 'terminal_verification' &&
                  detail.operations
                    .filter(
                      (operation) => operation.name === 'terminal_agent' && operation.status === 'UNCERTAIN',
                    )
                    .map((operation) => (
                      <div
                        key={operation.id}
                        ref={(element) => {
                          if (element) terminalRecoveryRefs.current.set(operation.id, element);
                          else terminalRecoveryRefs.current.delete(operation.id);
                        }}
                        tabIndex={-1}
                        aria-label="终端操作核验"
                      >
                        <TerminalRecovery
                          disabled={busy || runReadOnly}
                          note={
                            typeof cacheState.entries[
                              `draft:terminal-recovery:${detail.run.id}:${operation.id}`
                            ]?.value === 'string'
                              ? (cacheState.entries[
                                  `draft:terminal-recovery:${detail.run.id}:${operation.id}`
                                ].value as string)
                              : ''
                          }
                          changeNote={(note) =>
                            cache.set(`draft:terminal-recovery:${detail.run.id}:${operation.id}`, note)
                          }
                          submit={(outcome, note) =>
                            void act(async () => {
                              const key = `draft:terminal-recovery:${detail.run.id}:${operation.id}`;
                              const sent = cache.get(key);
                              await mutation('/runs/' + detail.run.id + '/terminal/verify', {
                                expectedRevision: detail.run.revision,
                                operationId: operation.id,
                                outcome,
                                note,
                              });
                              if (cache.get(key) === sent) cache.set(key, '');
                            })
                          }
                        />
                      </div>
                    ))}
                {!isChat &&
                  detail.run.status === 'DONE' &&
                  (!terminalSurface && !legacyTerminal ? (
                    <DeliveryStatusCard
                      key={`delivery:${detail.run.id}`}
                      runId={detail.run.id}
                      version={`${detail.run.revision}:${detail.tasks.find((task) => task.id === detail.run.rootTaskId)?.revision}:${detail.recordVersions?.artifacts}`}
                      open={() => setModal('delivery')}
                    />
                  ) : (
                    <div className="delivery-card">
                      <Icon name="check" size={24} />
                      <div>
                        <h3>交付已通过证据核验</h3>
                        <p>查看右侧产物和差异，复核内容是否符合你的目标。</p>
                        {!terminalSurface && !legacyTerminal && (
                          <button className="text-button" onClick={() => setModal('delivery')}>
                            逐项查看交付与验收
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
              </ConversationScroll>
              {!terminalSurface && (
                <div
                  className="conversation-status-strip"
                  ref={observeReadingOverflow}
                  role="region"
                  aria-label="补充消息与后台作业"
                >
                  <NativeInboxReceipts key={runId} runId={detail.run.id} />
                  <BackgroundJobs
                    key={`jobs:${runId}`}
                    runId={detail.run.id}
                    revision={detail.run.revision}
                    disabledReason={
                      detailReadOnlyReason ||
                      (archived || ['DONE', 'CANCELLED'].includes(detail.run.status)
                        ? '已结束或归档的运行仅供查看'
                        : '')
                    }
                    verify={(operationId) => void openResourceOwner(detail.run.id, operationId)}
                  />
                  {(archived || ['DONE', 'CANCELLED'].includes(detail.run.status)) &&
                    ((cachedReplyReceipt?.targetRunId === runId && cachedReplyReceipt) ||
                      replyReceiptRead.status === 'unreadable' ||
                      replyReceiptStatus.get(replyIntentKey)) && (
                      <div className="system-note reply-receipt-notice">
                        <Icon name="history" size={14} />
                        <div>
                          <p role="status">
                            {replyReceiptRead.status === 'unreadable'
                              ? replyReceiptRead.message
                              : cachedReplyReceipt?.outcome === 'not-sent'
                                ? '上次补充未提交，原文已保留，当前草稿未替换。'
                                : replyReceiptStatus.get(replyIntentKey) ||
                                  '上次发送结果待核对。仅重试原命令以读取结果，不创建新的补充请求。'}
                          </p>
                          {cachedReplyReceipt?.targetRunId === runId && (
                            <>
                              <details>
                                <summary>查看发送原文</summary>
                                <pre>{cachedReplyReceipt.text}</pre>
                              </details>
                              {!cachedReplyReceipt.outcome && (
                                <button
                                  className="secondary"
                                  type="button"
                                  disabled={busy}
                                  onClick={reconcileReply}
                                >
                                  {busy ? '正在核对…' : '核对上次发送结果'}
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </div>
                    )}
                </div>
              )}
              {['DONE', 'CANCELLED'].includes(detail.run.status) ? (
                <div className="conversation-ended">
                  <Icon name={detail.run.status === 'DONE' ? 'check' : 'stop'} size={18} />
                  <span>
                    {isChat
                      ? '本次对话已结束'
                      : detail.run.status === 'DONE'
                        ? '本次任务已完成'
                        : '本次任务已取消'}
                  </span>
                  <button
                    className="secondary"
                    onClick={() => {
                      if (isChat) {
                        selectProject('');
                        return;
                      }
                      setPreviewOpen(false);
                      setTab('artifacts');
                      setDetailsCollapsed(false);
                      setDetailsDrawerOpen(true);
                      void loadDetailedSummary();
                    }}
                  >
                    {isChat ? '新建独立对话' : '查看产物'}
                    <Icon name="arrow" size={14} />
                  </button>
                  {!isChat &&
                    !terminalSurface &&
                    !legacyTerminal &&
                    !archived &&
                    detail.run.status === 'DONE' && (
                      <button className="primary" disabled={busy} onClick={() => setModal('handoff')}>
                        提出修改
                      </button>
                    )}
                </div>
              ) : (
                <form
                  className="reply-box"
                  onSubmit={(e) => {
                    e.preventDefault();
                    sendReply();
                  }}
                >
                  <textarea
                    ref={replyRef}
                    aria-label="回复或补充需求"
                    aria-describedby={replyHintId}
                    maxLength={20000}
                    value={reply}
                    onChange={(e) => {
                      markReplyChanged();
                      cache.set(replyKey, e.target.value);
                    }}
                    onKeyDown={(e) => {
                      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        sendReply();
                      }
                    }}
                    placeholder={
                      detailReadOnlyReason
                        ? '执行记录暂不可读，输入仍可保留为草稿'
                        : legacyTerminal
                          ? '旧终端记录仅供查看'
                          : archived
                            ? '恢复归档后可继续对话'
                            : isChat
                              ? '继续对话…'
                              : '回答问题，或补充需求…'
                    }
                    disabled={archived || legacyTerminal || ['DONE', 'CANCELLED'].includes(detail.run.status)}
                  />
                  {canChooseReplyIntent &&
                    !runReadOnly &&
                    !['DONE', 'CANCELLED'].includes(detail.run.status) && (
                      <div className="reply-intent">
                        <label>
                          本次补充
                          <select
                            aria-label="补充处理方式"
                            aria-describedby={`reply-intent-help-${localSurface}`}
                            value={replyIntent}
                            onChange={(e) => {
                              markReplyChanged();
                              const value = e.target.value === 'replan' ? 'replan' : 'continue';
                              setReplyIntents((current) => new Map(current).set(replyIntentKey, { value }));
                            }}
                          >
                            <option value="continue">按原约定继续</option>
                            <option value="replan">重新规划</option>
                          </select>
                        </label>
                        <p className="field-help" id={`reply-intent-help-${localSurface}`}>
                          {replyIntent === 'replan'
                            ? '发送后旧计划将失效，未完成子任务会取消；重新规划后需再次接受计划。'
                            : detail.run.authorized
                              ? '在原约定内补充，不重复确认计划；保留授权、子任务和累计预算。暂停或待核验的任务仍需在对应入口处理。'
                              : '补充说明后继续核对约定与计划，执行前仍需接受计划；权限和累计预算不变。'}
                        </p>
                      </div>
                    )}
                  {!isChat &&
                    !canChooseReplyIntent &&
                    !runReadOnly &&
                    !['DONE', 'CANCELLED'].includes(detail.run.status) &&
                    (detail.run.authorized || detail.run.plan) && (
                      <p className="field-help reply-guidance">
                        {detail.run.execution?.kind === 'docker-agent'
                          ? '补充需求进入待处理队列。运行中不会打断 CLI；正常结束后在“补充需求并继续”中选择消息。暂停和中断须先恢复或核验。'
                          : '补充消息会在安全边界送入当前任务；权限和累计预算保持。'}
                      </p>
                    )}
                  {pendingReplyReceipt && (
                    <p className="field-help reply-guidance" role="status">
                      {busy
                        ? '正在核对本次发送结果…'
                        : `上次${pendingReplyReceipt.intent === 'replan' ? '重新规划' : '补充'}发送结果待核对；重试沿用原请求，修改正文或处理方式将发送新请求。`}
                    </p>
                  )}
                  <div>
                    <div className="reply-model-controls">
                      <ComposerModelControl
                        key={runId}
                        modelLabel={
                          detail.run.execution?.kind === 'docker-agent'
                            ? detail.run.execution.profile.agent.toUpperCase()
                            : rootAgent?.providerBinding.model || '模型准备中…'
                        }
                        providerLabel={rootAgent?.providerBinding.label}
                        reasoningEffort={rootAgent?.providerBinding.reasoningEffort}
                        modelDisabledReason={
                          detail.run.execution?.kind === 'docker-agent'
                            ? '此任务使用冻结的终端模板。'
                            : rootModelReason
                        }
                        onOpenModel={
                          rootAgent && detail.run.execution?.kind !== 'docker-agent'
                            ? () => setModal('model:' + rootAgent.id)
                            : undefined
                        }
                        projection={detailReadOnlyReason ? undefined : liveContext.projection}
                        contextLoading={liveContext.loading}
                        contextError={detailReadOnlyReason || liveContext.error}
                        onRequestContext={() => void liveContext.request()}
                        onOpenContext={() => rootAgent && void openContext(rootAgent.id)}
                        contextDisabled={
                          !!detailReadOnlyReason ||
                          !rootAgent ||
                          detail.run.execution?.kind === 'docker-agent'
                        }
                      />
                      <span className="reply-hint" id={replyHintId}>
                        {replyDisabledReason || (
                          <>
                            <span className="reply-shortcut">Ctrl / ⌘ + Enter 发送 · </span>
                            {isChat
                              ? '独立会话自动保存'
                              : detail.run.execution?.kind === 'docker-agent'
                                ? '消息状态见终端通信'
                                : '补充需求在安全边界应用'}
                          </>
                        )}
                      </span>
                    </div>
                    <button
                      className="send-button"
                      aria-label="发送补充需求 · Ctrl 或 Command 加 Enter"
                      aria-keyshortcuts="Control+Enter Meta+Enter"
                      aria-describedby={replyHintId}
                      title="发送补充需求 · Ctrl + Enter"
                      disabled={!!replyDisabledReason}
                    >
                      <Icon name="send" size={17} />
                    </button>
                  </div>
                </form>
              )}
            </section>
            <Presence>
              {previewOpen && (
                <PreviewDock
                  key={runId}
                  workspaceRequestId={previewFileTarget?.requestId}
                  logContexts={logContexts}
                  allowLogContextLookup={detail.run.contract.permissionProfile.read}
                  workspaceAvailable={detail.run.contract.permissionProfile.read}
                  artifacts={
                    artifactView?.runId === runId &&
                    !detail.artifacts.some((item) => item.id === artifactView.id)
                      ? [artifactView, ...detail.artifacts]
                      : detail.artifacts
                  }
                  checkpointKey={detail.run.id}
                  selectedArtifactId={artifactView?.runId === runId ? artifactView.id : undefined}
                  selectArtifact={setArtifactView}
                  close={() => setPreviewOpen(false)}
                >
                  <PreviewPanel
                    embedded
                    fileTarget={previewFileTarget}
                    runId={runId}
                    tasks={detail.tasks}
                    agents={detail.agents}
                    messages={detail.messages}
                    operations={detail.operations}
                    artifacts={detail.artifacts}
                    streaming={streaming}
                    selectedTaskId={previewTaskId}
                    selectTask={setPreviewTaskId}
                    close={() => setPreviewOpen(false)}
                  />
                </PreviewDock>
              )}
            </Presence>
            {detailsOverlayOpen && (
              <div
                className="details-backdrop"
                onClick={() => setDetailsDrawerOpen(false)}
                aria-hidden="true"
              />
            )}
            {detailsVisible && (
              <aside
                className={'details-panel' + (compactLayout ? ' details-drawer' : '')}
                id={localSurface + '-run-details'}
                ref={detailsRef}
                role={detailsOverlayOpen ? 'dialog' : undefined}
                aria-modal={detailsOverlayOpen || undefined}
                aria-label={isChat ? '模型与用量' : '任务详情'}
                tabIndex={detailsOverlayOpen ? -1 : undefined}
              >
                <div className="details-heading">
                  <div>
                    <strong>{isChat ? '模型与用量' : '任务详情'}</strong>
                    <small>{detail.run.title || detail.run.objective}</small>
                  </div>
                  <button
                    className="icon-button"
                    data-drawer-close
                    aria-label="收起详情"
                    title="收起详情"
                    onClick={() => (compactLayout ? setDetailsDrawerOpen(false) : setDetailsCollapsed(true))}
                  >
                    <Icon name="close" size={17} />
                  </button>
                </div>
                <SegmentedTabs
                  className="detail-tabs"
                  label={isChat ? '模型与用量' : '任务详情'}
                  value={tab}
                  items={(isChat
                    ? [
                        { key: 'agents', icon: 'chat', title: '模型' },
                        { key: 'usage', icon: 'chart', title: '用量' },
                      ]
                    : [
                        { key: 'tasks', icon: 'grid', title: '任务' },
                        { key: 'agents', icon: 'tree', title: '代理' },
                        { key: 'artifacts', icon: 'file', title: '产物' },
                        { key: 'usage', icon: 'chart', title: '用量' },
                      ]
                  ).map((t) => ({
                    id: t.key,
                    label: (
                      <>
                        <Icon name={t.icon} size={15} />
                        {t.title}
                      </>
                    ),
                  }))}
                  onChange={(key) => {
                    if (key !== 'tasks') pendingTaskFocus.current = undefined;
                    setTab(key);
                    if (['agents', 'artifacts', 'usage'].includes(key) && detail.summaryDeferred)
                      void loadDetailedSummary();
                  }}
                />
                <MotionContent className="detail-content" motionKey={tab}>
                  {(tab === 'tasks' || tab === 'agents') && (
                    <RunParticipants
                      detail={detail}
                      tab={tab}
                      archived={archived}
                      legacyTerminal={legacyTerminal}
                      runReadOnly={runReadOnly}
                      busy={busy}
                      summaryLoading={summaryLoading}
                      agentPaging={agentPaging}
                      changeAgentPage={changeAgentPage}
                      feedbackTime={feedbackTime}
                      openTaskDetails={openTaskDetails}
                      registerTask={(id, element) => {
                        if (!element) taskDetailRefs.current.delete(id);
                        else {
                          taskDetailRefs.current.set(id, element);
                          focusPendingTask(id, element);
                        }
                      }}
                      openContext={openContext}
                      switchModel={(id) => setModal('model:' + id)}
                      resume={(id) => void runAction('resume_task', id)}
                      preview={(id) => {
                        setArtifactView(null);
                        setPreviewTaskId(id);
                        setPreviewOpen(true);
                      }}
                    />
                  )}
                  {tab === 'artifacts' && (
                    <RunArtifactsPanel
                      detail={detail}
                      busy={busy}
                      openArtifact={openArtifact}
                      openVerification={openVerification}
                      decisionDisabledReason={decisionDisabledReason}
                      openDelivery={
                        !terminalSurface && !legacyTerminal && !isChat
                          ? () => setModal('delivery')
                          : undefined
                      }
                    />
                  )}
                  {tab === 'usage' && (
                    <UsagePanel
                      detail={detail}
                      totalTokens={totalTokens}
                      verification={{
                        busy,
                        disabledReason: verificationDisabledReason,
                        submit: (body) =>
                          act(() =>
                            mutation('/runs/' + detail.run.id + '/decisions', {
                              ...body,
                              expectedRevision: detail.run.revision,
                            }),
                          ),
                      }}
                      summaryLoading={summaryLoading}
                      loadSummary={() => void loadDetailedSummary()}
                      configureContext={(projection) => setModal('context:' + projection.agentId)}
                    />
                  )}
                </MotionContent>
                <div className="panel-bottom">
                  <Icon name="history" size={13} />
                  任务记录自动保存在本机
                </div>
              </aside>
            )}
          </div>
        </>
      ) : (
        <div className="loading">正在读取任务…</div>
      )}
    </main>
  );
}
