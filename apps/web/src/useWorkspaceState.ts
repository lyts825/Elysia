import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSurfaceClient } from './SurfaceClientContext';
import { SurfaceModals } from './SurfaceModals';
import {
  ProjectPlanNavigationGuard,
  type ProjectPlanNavigationLifecycle,
  type PendingProjectPlanLeave,
} from './ProjectPlanNavigation';
import {
  minimumContextWindowTokens,
  SurfaceTerminalSettings,
  type TerminalControlOverview,
  type TerminalProjectPreferences,
} from '../../../packages/contracts/src/index';
import { inspectReplyReceipt } from './ReplyReceipt';
import { type TaskCenterTarget } from './TaskCenterNavigation';
import type { RecordPage, RunListItem } from '../../../packages/contracts/src/run-reads';
import type {
  Task,
  Project,
  ProjectSpace,
  Operation,
  ContextPolicy,
  ContextSnapshot,
} from '../../../packages/contracts/src/index';
import { WorkbenchCache, newDraftKey, runSetupDraftKey, createWorkbenchSnapshot } from './WorkbenchCache';
import { ConversationHistoryState } from './ConversationHistoryState';
import type { HistoryAnchor } from './HistoryScroll';
import type { TaskCenterState } from './TaskCenter';
import { runHistoryPageSize } from './HistoryWindow';
import { WorkbenchListSync } from './WorkbenchListSync';
import { RunStream, type LiveReasoning } from './RunStream';
import { type ReasoningReadings } from './ReasoningView';
import { ReadCoordinator } from './ReadCoordinator';
import { conversationMessages } from './MessageTimeline';
import { conversationIndex } from './ConversationIndex';
import { initialNavigation, writeNavigation, type NavigationState } from './NavigationState';
import { defaultChoice, type ModelChoice } from './ModelPicker';
import { modelSwitchReason, taskResumeReason } from './ModelSwitchGuards';
import { useContextPreview } from './useContextPreview';
import { validContextPolicy } from './ContextPolicyEditor';
import { currentQuestions, currentQuestionsReadNotice, getRunFeedback, hasRunRateWait } from './RunFeedback';
import { detailReadReason, type RunDetail as Detail } from './DetailReadState';
import { usePositionMotion } from './Motion';
import { useDrawerFocus, useViewportMatch } from './ResponsiveLayout';
import {
  type Provider,
  emptyProviders,
  type HistoryPosition,
  type ArtifactView,
  type ReadSource,
  type ReadIssue,
} from './workspace-types';
import type { WorkspaceProps } from './workspace-types';

export function useWorkspaceState(registerCache: WorkspaceProps['registerCache']) {
  const client = useSurfaceClient();
  const { api, apiUrl, mutation, initializeSession, surface: localSurface } = client;
  /**
   * 客户端固定绑定原生或终端入口，所有后续读取和写入沿用该入口。
   * EN: The client is permanently bound to native or terminal; later reads/writes keep that scope.
   */
  const terminalSurface = localSurface === 'terminal';
  const modalOpen = !!React.useContext(SurfaceModals)?.layers.length;
  const [ready, setReady] = useState(false),
    [error, setError] = useState(''),
    [readIssues, setReadIssues] = useState<Partial<Record<ReadSource, ReadIssue>>>({}),
    [retrying, setRetrying] = useState(false),
    [busy, setBusy] = useState(false),
    [projects, setProjects] = useState<Project[]>([]),
    [spaces, setSpaces] = useState<ProjectSpace[]>([]),
    [runs, setRuns] = useState<RunListItem[]>([]),
    [providerCatalog, setProviders] = useState<Provider[]>(),
    [terminalSettings, setTerminalSettings] = useState<SurfaceTerminalSettings | null>(null),
    [terminalControl, setTerminalControl] = useState<TerminalControlOverview | null>(null),
    [terminalPreferences, setTerminalPreferences] = useState<{
      projectId: string;
      value: TerminalProjectPreferences;
    } | null>(null),
    [sessionInitializing, setSessionInitializing] = useState(true),
    [detail, setDetail] = useState<Detail | null>(null),
    [tab, setTab] = useState('tasks'),
    [previewOpen, setPreviewOpen] = useState(false),
    [previewTaskId, setPreviewTaskId] = useState(''),
    [modalInstance, setModalInstance] = useState({ route: '', epoch: 0 }),
    [artifactView, setArtifactView] = useState<ArtifactView | null>(null),
    [streaming, setStreaming] = useState<Record<string, string>>({});
  const modal = modalInstance.route;
  const providers = providerCatalog ?? emptyProviders;
  const agentPagePosition = useRef<{ runId: string; after: string; around?: string }>({
    runId: '',
    after: '',
  });
  const [agentPaging, setAgentPaging] = useState(false);
  const [streamingReasoning, setStreamingReasoning] = useState<Record<string, LiveReasoning>>({});
  const [cacheState, setCacheState] = useState(createWorkbenchSnapshot);
  const [settingsTarget, setSettingsTarget] = useState<{
    providerId?: string;
    connectionId?: string;
    profileId?: string;
    terminalTab?: 'apps' | 'connections' | 'project' | 'templates';
  }>();
  const [cachePanelOpen, setCachePanelOpen] = useState(false);
  const [cacheFormEpoch, setCacheFormEpoch] = useState(0);
  const cacheStateRef = useRef(cacheState);
  cacheStateRef.current = cacheState;
  const modalCurrent = useRef(modal);
  modalCurrent.current = modal;
  /**
   * 分页位置使用 ref 同步更新，historyPending 只在详情读取成功后提交可见位置；失败可回滚。
   * EN: Update pagination refs synchronously; historyPending commits visible position only after successful detail read and supports rollback.
   */
  const historyPosition = useRef<HistoryPosition>({
    /**
     * 保存分页游标和跳转轨迹；读取失败时可恢复原位置。
     * EN: Retain cursors/navigation trail for restoration after failed reads.
     */
    runId: '',
    before: '',
    trail: [],
  });
  const [historyLoading, setHistoryLoading] = useState(false);
  const historyMoving = useRef(false);
  const historyAppend = useRef(false);
  const historyPending = useRef<
    | {
        target: HistoryPosition;
        prior: HistoryPosition;
        priorAppend: boolean;
        reposition: boolean;
      }
    | undefined
  >(undefined);
  const [historySegment, setHistorySegment] = useState(0);
  const [initialHistoryAnchor, setInitialHistoryAnchor] = useState<HistoryAnchor>();
  const [conversationSearchOpen, setConversationSearchOpen] = useState(false);
  const [lastAttentionCount, setLastAttentionCount] = useState<number | null>(null);
  const [taskCenterState, setTaskCenterState] = useState<TaskCenterState>({
    filter: 'attention',
    before: '',
    trail: [],
  });
  const [conversationHistory] = useState(() => new ConversationHistoryState(client));
  const startupMeasured = useRef({ lists: false, messages: false });
  useEffect(() => () => conversationHistory.flush(), [conversationHistory]);
  const fullDetailRequested = useRef(false);
  const summaryDemand = useRef(false);
  const streamCursor = useRef({ runId: '', cursor: 0 });
  const [summaryLoading, setSummaryLoading] = useState(false);
  const detailSnapshot = useRef(detail);
  detailSnapshot.current = detail;
  const [runListPage, setRunListPage] = useState<RecordPage>({
    total: 0,
    limit: runHistoryPageSize,
    before: null,
    hasMore: false,
    nextBefore: null,
  });
  const [runListReadCoverage, setRunListReadCoverage] = useState<{
    complete: boolean;
    unavailable: number;
  }>();
  const [projectCounts, setProjectCounts] = useState<Record<string, number>>();
  const [runListQuery, setRunListQuery] = useState('');
  const [runListArchive, setRunListArchive] = useState<boolean | undefined>(undefined);
  const [runListBusy, setRunListBusy] = useState(false);
  const runListPosition = useRef({
    before: '',
    trail: [] as string[],
    query: '',
    archived: undefined as boolean | undefined,
  });
  const runListMoving = useRef(false);
  const runListWindow = useRef({ filter: '', before: '', rows: [] as RunListItem[] });
  const runListAppend = useRef(false);
  const [runWindowCount, setRunWindowCount] = useState(0);
  const runListFullSummary = useRef(false);
  const lastListFilter = useRef({ query: '', archived: undefined as boolean | undefined });
  const [previewFileTarget, setPreviewFileTarget] = useState<{
    taskId: string;
    path: string;
    anchor?: string;
    requestId: string;
  }>();
  /**
   * 将消息、请求和工具操作先建立配对索引，再隐藏已并入模型回复的独立工具回执。
   * EN: Index messages/requests/operations first, then hide receipts embedded into model replies.
   */
  const messageIndex = useMemo(
    () => conversationIndex(detail),
    [detail?.messages, detail?.requests, detail?.agents, detail?.tasks, detail?.operations],
  );
  const visibleMessages = useMemo(
    () =>
      conversationMessages(detail?.messages || []).filter(
        (message) => message.role !== 'tool' || !messageIndex.boundResponses.has(message.id),
      ),
    [detail?.messages, messageIndex],
  );
  /**
   * 终端日志产物的运行归属只在具备读取权限时传给预览，避免跨任务链接扩大访问范围。
   * EN: Provide terminal-log run identity to preview only with read eligibility, avoiding cross-task permission expansion.
   */
  const logContexts = useMemo(
    () =>
      Object.fromEntries(
        !detail?.run.contract.permissionProfile.read
          ? []
          : (detail?.operations || []).flatMap((operation) => {
              const result = operation.result as { transcriptArtifactId?: string } | undefined;
              return operation.name === 'terminal_agent' && result?.transcriptArtifactId
                ? [[result.transcriptArtifactId, { runId: operation.runId, taskId: operation.taskId }]]
                : [];
            }),
      ),
    [detail?.operations, detail?.run.contract.permissionProfile.read],
  );
  /**
   * 将文件链接拆成路径与锚点；每次生成新请求 ID，使重复点击同一链接也能重新定位。
   * EN: Split links into path/anchor and create fresh request ID so repeated clicks can locate again.
   */
  const openPreviewFile = useCallback((taskId: string, target: string) => {
    const hash = target.indexOf('#');
    const path = hash < 0 ? target : target.slice(0, hash);
    if (!path) return;
    setPreviewTaskId(taskId);
    setPreviewFileTarget({
      taskId,
      path,
      anchor: hash < 0 ? undefined : target.slice(hash + 1),
      requestId: crypto.randomUUID(),
    });
    setArtifactView(null);
    setPreviewOpen(true);
  }, []);
  const previewFileLinks = useMemo(
    () =>
      new Map(
        (detail?.tasks || []).map((task) => [task.id, (path: string) => openPreviewFile(task.id, path)]),
      ),
    [detail?.tasks, openPreviewFile],
  );
  const [cache] = useState(() => {
    const instance = new WorkbenchCache(setCacheState, client);
    registerCache(localSurface, instance, conversationHistory);
    return instance;
  });
  const [selection, setSelection] = useState(initialNavigation);
  const { spaceId, projectId, runId } = selection;
  const draftKey = newDraftKey(projectId);
  const draft =
    typeof cacheState.entries[draftKey]?.value === 'string'
      ? (cacheState.entries[draftKey].value as string)
      : '';
  /** 实际输入和入口退出使派生新建失效；普通重渲染不改变代次。
   * EN: Typing and surface exit retire derived creation; ordinary rerenders keep the generation. */
  const draftChanges = useRef(0);
  React.useLayoutEffect(
    () => () => {
      draftChanges.current++;
    },
    [],
  );
  /**
   * 首次编辑即固定当前导航，避免异步恢复的上次选择覆盖用户正在输入的新草稿。
   * EN: First editing fixes current navigation so late restored selection cannot replace a new draft.
   */
  const setDraft = (value: string) => {
    if (cache.get(draftKey) !== value) draftChanges.current++;
    if (!navigationInitialized.current) {
      navigationInitialized.current = true;
      savedNavigation.current = undefined;
      navigationEpoch.current++;
      writeNavigation(navigationStorageKey.current, navigation.current);
    }
    cache.set(draftKey, value);
  };
  const [homeModels, setHomeModels] = useState<Record<string, ModelChoice>>({});
  const homeModel = homeModels[draftKey] || defaultChoice(providers);
  const homeProvider = providers.find((provider) => provider.id === homeModel.providerId);
  /**
   * 型号和连接修订共同构成校验身份；连接更新后不能沿用旧选择的“已就绪”结果。
   * EN: Model plus connection revision form validation identity; updates invalidate old ready status.
   */
  const homeModelKey = JSON.stringify([
    draftKey,
    homeModel.providerId,
    homeModel.model,
    homeModel.reasoningEffort,
    homeProvider?.revision,
    homeProvider?.checkedRevision,
    homeProvider?.keyConfigured,
  ]);
  const [homeModelReady, setHomeModelReady] = useState({ key: '', valid: false });
  /**
   * 按当前输入草稿键保存首页模型选择，切换项目后保留各自配置而不互相覆盖。
   * EN: Save the home model choice under the current draft key so project-specific selections remain independent.
   */
  const changeHomeModel = (choice: ModelChoice) =>
    setHomeModels((previous) => ({ ...previous, [draftKey]: choice }));
  const updateHomeModelReady = useCallback(
    (valid: boolean) =>
      setHomeModelReady((previous) =>
        previous.key === homeModelKey && previous.valid === valid ? previous : { key: homeModelKey, valid },
      ),
    [homeModelKey],
  );
  const homeModelValid = homeModelReady.key === homeModelKey && homeModelReady.valid;
  const profileSelectionKey = `settings:selected-terminal-profile:${projectId || 'home'}`;
  const terminalProfileId = cacheState.entries[profileSelectionKey]?.value;
  const projectPreferences = terminalPreferences?.projectId === projectId ? terminalPreferences.value : null;
  const terminalProfiles =
    terminalSettings?.profiles.filter(
      (profile) =>
        !terminalControl ||
        terminalControl.apps.entries.some((entry) => entry.id === profile.agent && entry.visible),
    ) || [];
  /**
   * 选择优先级为当前草稿、项目默认、全局默认、默认应用、首个可见配置。
   * EN: Choice priority is current draft, project defaults, global defaults, default app, then first visible profile.
   */
  const chosenTerminalProfile =
    terminalProfiles.find((profile) => profile.id === terminalProfileId) ||
    terminalProfiles.find((profile) => profile.id === projectPreferences?.defaultProfileId) ||
    terminalProfiles.find((profile) => profile.id === terminalSettings?.defaultProfileId) ||
    terminalProfiles.find((profile) => profile.agent === terminalControl?.apps.defaultAppId) ||
    terminalProfiles[0];
  const inheritedConnection = terminalControl?.connections.find(
    (connection) => connection.id === projectPreferences?.connectionId,
  );
  /**
   * 项目继承连接只有协议与所选终端应用兼容时才覆盖配置本身的连接。
   * EN: Inherited project connection overrides profile connection only when protocol matches selected terminal app.
   */
  const compatibleProjectConnection =
    inheritedConnection &&
    terminalControl?.catalog
      .find((entry) => entry.id === chosenTerminalProfile?.agent)
      ?.protocols.includes(inheritedConnection.protocol);
  const terminalProfile = chosenTerminalProfile
    ? {
        ...chosenTerminalProfile,
        ...(compatibleProjectConnection ? { connectionId: inheritedConnection!.id } : {}),
      }
    : undefined;
  const [homeContexts, setHomeContexts] = useState<Record<string, ContextPolicy>>({});
  const homeContext = homeContexts[draftKey] || { mode: 'managed' as const };
  const homeContextValid = validContextPolicy(
    homeContext,
    homeProvider ? minimumContextWindowTokens(homeProvider) : 4096,
    homeProvider?.contextLimit || 4096,
  );
  const readSource: ReadSource | undefined =
    readIssues.detail?.runId === runId
      ? 'detail'
      : readIssues.lists
        ? 'lists'
        : readIssues.configuration
          ? 'configuration'
          : readIssues.session
            ? 'session'
            : undefined;
  const readIssue = readSource ? readIssues[readSource] : undefined;
  const project = projects.find((p) => p.id === projectId);
  const runSetupKey = runSetupDraftKey(projectId);
  const isChat = detail?.run.kind === 'chat';
  const archived = !!detail?.run.archived || !!project?.archived;
  const legacyTerminal = !terminalSurface && detail?.run.execution?.kind === 'docker-agent';
  const detailReadOnlyReason = detailReadReason(detail);
  const runReadOnly = archived || legacyTerminal || !!detailReadOnlyReason;
  const [retryingDetailRun, setRetryingDetailRun] = useState('');
  const detailRetryRun = useRef('');
  const [feedbackTime, setFeedbackTime] = useState(Date.now);
  const hasRateWait = !!detail && !archived && hasRunRateWait(detail);
  useEffect(() => {
    if (!hasRateWait || archived) return;
    setFeedbackTime(Date.now());
    const timer = window.setInterval(() => setFeedbackTime(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [runId, hasRateWait, archived]);
  const feedback = detail
    ? getRunFeedback(detail, archived, hasRateWait ? feedbackTime : Date.now())
    : undefined;
  const questions = detail && !terminalSurface && !legacyTerminal ? currentQuestions(detail) : [];
  const questionNotice =
    detail && !terminalSurface && !legacyTerminal ? currentQuestionsReadNotice(detail) : '';
  const resumeTask = detail?.tasks.find((task) => task.id === feedback?.resumeTaskId);
  const taskDetailRefs = useRef(new Map<string, HTMLDivElement>());
  const pendingTaskFocus = useRef<{ runId: string; taskId: string; epoch: number } | undefined>(undefined);
  const resumeTaskReason = legacyTerminal
    ? '旧终端记录仅供查看。'
    : detail && resumeTask
      ? taskResumeReason(detail, archived, resumeTask.id)
      : '';
  const planRef = useRef<HTMLDivElement>(null);
  const questionRef = useRef<HTMLDivElement>(null);
  const runStatusRef = useRef<HTMLDivElement>(null);
  const terminalReviewRef = useRef<HTMLDivElement>(null);
  const terminalRecoveryRefs = useRef(new Map<string, HTMLDivElement>());
  const [taskCenterTarget, setTaskCenterTarget] = useState<{
    id: string;
    category: TaskCenterTarget;
    epoch: number;
    afterRequest: number;
  }>();
  const notificationSequence = useRef(0);
  const replyRef = useRef<HTMLTextAreaElement>(null);
  const [assignmentDrafts, setAssignmentDrafts] = useState<
    Record<string, Record<string, ModelChoice & { contextPolicy?: ContextPolicy }>>
  >({});
  const assignmentKey = detail?.run.plan ? `${detail.run.id}:${detail.run.plan.version}` : '';
  const assignments = assignmentDrafts[assignmentKey] || {};
  const [assignmentReady, setAssignmentReady] = useState<Record<string, boolean>>({});
  const decisionOperation = modal.startsWith('decision:')
    ? detail?.operations.find((operation) => operation.id === modal.slice(9))
    : undefined;
  const switchAgent = modal.startsWith('model:')
    ? detail?.agents.find((agent) => agent.id === modal.slice(6))
    : undefined;
  const switchTask = detail?.tasks.find((task) => task.id === switchAgent?.taskId);
  const rootAgent = detail?.agents.find((agent) => agent.taskId === detail.run.rootTaskId);
  const liveContext = useContextPreview(
    client,
    runId,
    rootAgent,
    ready && !!detail && !detailReadOnlyReason && detail.run.execution?.kind !== 'docker-agent',
  );
  const [contextSnapshot, setContextSnapshot] = useState<ContextSnapshot>();
  const [contextReading, setContextReading] = useState(false);
  const contextReadController = useRef<AbortController | undefined>(undefined);
  const contextReadAgent = modal.startsWith('context:')
    ? contextSnapshot?.runId === runId
      ? contextSnapshot.agents.find((item) => item.agentId === modal.slice(8))
      : undefined
    : undefined;
  /**
   * 上下文设置是读取时快照；运行或代理版本前进后仍可查看，但不可按旧快照直接保存。
   * EN: Context settings are a read-time snapshot; newer run/agent revisions may be viewed but not saved through the old snapshot.
   */
  const contextReadStale =
    !!contextReadAgent &&
    !!contextSnapshot &&
    !!detail &&
    (detail.run.revision > contextSnapshot.runRevision ||
      (detail.agents.find((agent) => agent.id === contextReadAgent.agentId)?.revision || 0) >
        contextReadAgent.agentRevision);
  const contextAgent =
    contextReadAgent && (contextReadStale || detailReadOnlyReason)
      ? {
          ...contextReadAgent,
          safeToConfigure: false,
          configureReason: detailReadOnlyReason || '会话已更新，请重新读取上下文设置。',
        }
      : contextReadAgent;
  useEffect(() => () => contextReadController.current?.abort(), [runId]);
  useEffect(() => {
    if (!modal.startsWith('context:')) contextReadController.current?.abort();
  }, [modal]);
  const rootModelReason = legacyTerminal
    ? '旧终端记录仅供查看。'
    : detail && rootAgent
      ? modelSwitchReason(detail, archived, rootAgent.taskId)
      : '模型正在准备中。';
  /**
   * 汇总副作用核验的只读原因；只有未结束、未归档且仍 UNCERTAIN 的操作可提交。
   * EN: Collect verification read-only reasons; submit only for non-ended/non-archived runs with an operation still UNCERTAIN.
   */
  const verificationDisabledReason =
    detailReadOnlyReason ||
    (legacyTerminal
      ? '旧终端记录仅供查看，请在 Agent 终端入口创建新任务。'
      : archived
        ? '请先恢复归档记录，再提交核验决定。'
        : ['DONE', 'CANCELLED'].includes(detail?.run.status || '')
          ? '任务已结束，核验记录仅供查看。'
          : '');
  const decisionDisabledReason = (operation: Operation) => {
    if (verificationDisabledReason) return verificationDisabledReason;
    if (
      ['DONE', 'CANCELLED'].includes(detail?.tasks.find((task) => task.id === operation.taskId)?.status || '')
    )
      return '任务已结束，核验记录仅供查看。';
    if (operation.status !== 'UNCERTAIN') return '该操作已完成核验，无需重复提交。';
    return '';
  };
  /**
   * 以可用连接默认值填充计划建议，保留计划明确指定的型号和推理强度。
   * EN: Fill plan suggestions with usable connection defaults while retaining explicit model/effort choices.
   */
  const proposedChoice = (task: Task['spec']): ModelChoice & { contextPolicy?: ContextPolicy } => {
    const fallback = defaultChoice(providers, task.providerId);
    return {
      ...fallback,
      model: task.model ?? fallback.model,
      reasoningEffort: task.reasoningEffort ?? fallback.reasoningEffort,
    };
  };
  const narrowLayout = useViewportMatch('(max-width: 760px)');
  const compactLayout = useViewportMatch('(max-width: 1180px)');
  const [navigationOpen, setNavigationOpen] = useState(false);
  const [detailsCollapsed, setDetailsCollapsed] = useState(false);
  const [detailsDrawerOpen, setDetailsDrawerOpen] = useState(false);
  const closeDrawers = useCallback(() => {
    setNavigationOpen(false);
    setDetailsDrawerOpen(false);
  }, []);
  /**
   * 新打开的弹窗使用独立表单实例，退出动画仍可保留旧实例。同一路由内更新目标保留正在编辑的表单。
   */
  const setModal = (value: string, target?: typeof settingsTarget) => {
    closeDrawers();
    setSettingsTarget(target);
    setModalInstance((current) => {
      if (current.route === value) return current;
      return { route: value, epoch: value ? current.epoch + 1 : current.epoch };
    });
  };
  const sidebarRef = useRef<HTMLElement>(null);
  const detailsRef = useRef<HTMLElement>(null);
  const sidebarCollapsed = !narrowLayout && cacheState.entries['collapsed:sidebar']?.value === true;
  const navigationDrawerOpen = narrowLayout && navigationOpen;
  const showDraftWarning =
    (sidebarCollapsed || (narrowLayout && !navigationOpen)) &&
    (cacheState.status === 'error' ||
      (cacheState.pendingKeys.length > 0 && cacheState.recovery.status === 'memory-only'));
  const detailsVisible =
    !!runId && !!detail && !previewOpen && (compactLayout ? detailsDrawerOpen : !detailsCollapsed);
  const detailsOverlayOpen = compactLayout && detailsVisible;
  summaryDemand.current = detailsVisible && ['agents', 'artifacts', 'usage'].includes(tab);
  useDrawerFocus(sidebarRef, navigationDrawerOpen, () => setNavigationOpen(false));
  useDrawerFocus(detailsRef, detailsOverlayOpen, () => setDetailsDrawerOpen(false));
  useEffect(() => {
    setNavigationOpen(false);
    setDetailsDrawerOpen(false);
  }, [narrowLayout, compactLayout, runId]);
  const mainMotion = usePositionMotion<HTMLElement>();
  const activeRunId = useRef('');
  const heldNavigation = useRef<{ runId: string; operationId: string; epoch: number } | undefined>(undefined);
  const detailRequest = useRef(0);
  const detailLoadedRequest = useRef(0);
  const runStream = useRef(new RunStream());
  const reasoningReadings = useRef<ReasoningReadings>(new Map());
  const streamRun = useRef('');
  const [connection, setConnection] = useState('connecting');
  const actionPending = useRef(false);
  const navigation = useRef(initialNavigation);
  const navigationEpoch = useRef(0);
  const navigationStorageKey = useRef<string | undefined>(undefined);
  const savedNavigation = useRef<NavigationState | undefined>(undefined);
  const navigationInitialized = useRef(false);
  const workbenchNavigation = useRef<ProjectPlanNavigationLifecycle | null>(null);
  const [pendingProjectLeave, setPendingProjectLeave] = useState<PendingProjectPlanLeave | null>(null);
  const [projectLeaveGuard] = useState(
    () =>
      new ProjectPlanNavigationGuard(
        () => ({ ...navigation.current, epoch: navigationEpoch.current }),
        () => workbenchNavigation.current,
        (pending) => {
          if (pending) closeDrawers();
          setPendingProjectLeave(pending);
        },
      ),
  );
  /**
   * 取消待确认的项目离开流程并打开草稿保存面板，让用户先处理未保存内容。
   * EN: Cancel pending project-leave confirmation and open draft persistence so unsaved content can be handled first.
   */
  const openPersistence = () => {
    closeDrawers();
    projectLeaveGuard.cancel();
    setCachePanelOpen(true);
  };
  const listRequest = useRef(0);
  const listReads = useRef(new ReadCoordinator());
  const [listSync] = useState(() => new WorkbenchListSync());
  const detailReads = useRef(new ReadCoordinator());
  const configurationReads = useRef(new ReadCoordinator());
  const configurationRequest = useRef(0);
  const configurationAt = useRef(0);
  const listData = useRef({
    projects: [] as Project[],
    spaces: [] as ProjectSpace[],
    runs: [] as RunListItem[],
    projectsRead: false,
    spacesRead: false,
  });
  useEffect(
    () => () => {
      listReads.current.stop();
      detailReads.current.stop();
      configurationReads.current.stop();
    },
    [],
  );
  const listedEntities = useRef({ projects: new Set<string>(), runs: new Set<string>() });
  const sessionReady = useRef(false);
  const connectPending = useRef(false);
  const sessionRequest = useRef(0);
  const replyKey = `draft:run:${runId}`;
  const reply =
    typeof cacheState.entries[replyKey]?.value === 'string'
      ? (cacheState.entries[replyKey].value as string)
      : '';
  const replyDisabledReason = busy
    ? '正在提交…'
    : legacyTerminal
      ? '旧终端记录 · 只读'
      : archived
        ? '已归档，保留全部对话记录'
        : detailReadOnlyReason
          ? detailReadOnlyReason + ' 输入草稿保留。'
          : detail && ['DONE', 'CANCELLED'].includes(detail.run.status)
            ? '任务已结束，不能补充需求'
            : !reply.trim()
              ? '输入内容后可发送'
              : '';
  const replyHintId = localSurface + '-reply-hint';
  /**
   * 新的重规划选择属于此运行与入口，只有匹配的未知发送
   * EN: Fresh replan choices belong to this run and surface. Only a matching unknown
   */
  /**
   * 回执才可在重新打开后恢复，以重试同一命令。
   * EN: send receipt may restore one after reopening, to retry that exact command.
   */
  const [replyIntents, setReplyIntents] = useState<Map<string, { value: 'continue' | 'replan' }>>(
    () => new Map(),
  );
  const replyIntentKey = `${localSurface}:${runId}`;
  const replyChanges = useRef(new Map<string, number>());
  const receiptChanges = useRef(new Map<string, number>());
  const [replyReceiptStatus, setReplyReceiptStatus] = useState(new Map<string, string>());
  const replyReceiptKey = `draft:terminal-send:${runId}`;
  const replyReceiptRead = !terminalSurface
    ? inspectReplyReceipt(cacheState.entries[replyReceiptKey]?.value, runId)
    : { status: 'empty' as const };
  const cachedReplyReceipt = replyReceiptRead.status === 'ready' ? replyReceiptRead.receipt : null;
  const pendingReplyReceipt =
    cachedReplyReceipt?.targetRunId === runId &&
    !cachedReplyReceipt.outcome &&
    cachedReplyReceipt.text === reply &&
    (receiptChanges.current.get(cachedReplyReceipt.commandId) ?? 0) ===
      (replyChanges.current.get(replyIntentKey) ?? 0)
      ? cachedReplyReceipt
      : null;
  /**
   * 未知发送恢复时仅对同一命令恢复原始意图，
   * EN: Restoring an unknown send restores its original intent only for the same
   */
  /**
   * 新草稿仍默认继续。
   * EN: command. A fresh draft still defaults to continue.
   */
  const replyIntent = replyIntents.get(replyIntentKey)?.value ?? pendingReplyReceipt?.intent ?? 'continue';
  /**
   * 递增当前回复意图的编辑计数，异步提交可据此判断发送期间是否出现新输入。
   * EN: Increment the reply-intent change counter so asynchronous submission can detect edits made while sending.
   */
  const markReplyChanged = () =>
    replyChanges.current.set(replyIntentKey, (replyChanges.current.get(replyIntentKey) ?? 0) + 1);
  const canChooseReplyIntent =
    !terminalSurface &&
    detail?.run.kind === 'task' &&
    detail.run.execution?.kind !== 'docker-agent' &&
    detail.run.planMode !== false &&
    !!(detail.run.plan || detail.run.authorized);
  useEffect(() => {
    /**
     * 在页面生命周期事件中请求缓存立即刷出待保存项，复用缓存自身的串行和版本保护。
     * EN: Request a cache flush from page lifecycle events, retaining its serialization and revision protections.
     */
    const flush = () => void cache.flush();
    /**
     * 页面进入隐藏状态时触发最后一次保存，缩小切后台后编辑尚未同步的窗口。
     * EN: Flush pending edits when the document becomes hidden to reduce unsynchronized work on backgrounding.
     */
    const hidden = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', hidden);
      /**
       * Activity 隐藏工作区但不卸载状态，保持草稿
       * EN: Activity hides a workspace without unmounting its state. Keep draft
       */
      /**
       * 持久化工作，仅外层最终销毁时停止缓存。
       * EN: persistence alive; only the outer host stops caches on actual teardown.
       */
      void cache.flush();
    };
  }, [cache]);
  const closeArtifact = useCallback(() => {
    setArtifactView(null);
  }, []);
  return {
    client,
    api,
    apiUrl,
    mutation,
    initializeSession,
    localSurface,
    terminalSurface,
    modalOpen,
    ready,
    setReady,
    error,
    setError,
    readIssues,
    setReadIssues,
    retrying,
    setRetrying,
    busy,
    setBusy,
    projects,
    setProjects,
    spaces,
    setSpaces,
    runs,
    setRuns,
    providerCatalog,
    setProviders,
    terminalSettings,
    setTerminalSettings,
    terminalControl,
    setTerminalControl,
    setTerminalPreferences,
    sessionInitializing,
    setSessionInitializing,
    detail,
    setDetail,
    tab,
    setTab,
    previewOpen,
    setPreviewOpen,
    previewTaskId,
    setPreviewTaskId,
    modalInstance,
    artifactView,
    setArtifactView,
    streaming,
    setStreaming,
    modal,
    providers,
    agentPagePosition,
    agentPaging,
    setAgentPaging,
    streamingReasoning,
    setStreamingReasoning,
    cacheState,
    settingsTarget,
    cachePanelOpen,
    setCachePanelOpen,
    cacheFormEpoch,
    setCacheFormEpoch,
    cacheStateRef,
    modalCurrent,
    historyPosition,
    historyLoading,
    setHistoryLoading,
    historyMoving,
    historyAppend,
    historyPending,
    historySegment,
    setHistorySegment,
    initialHistoryAnchor,
    setInitialHistoryAnchor,
    conversationSearchOpen,
    setConversationSearchOpen,
    lastAttentionCount,
    setLastAttentionCount,
    taskCenterState,
    setTaskCenterState,
    conversationHistory,
    startupMeasured,
    fullDetailRequested,
    summaryDemand,
    streamCursor,
    summaryLoading,
    setSummaryLoading,
    detailSnapshot,
    runListPage,
    setRunListPage,
    runListReadCoverage,
    setRunListReadCoverage,
    projectCounts,
    setProjectCounts,
    runListQuery,
    setRunListQuery,
    runListArchive,
    setRunListArchive,
    runListBusy,
    setRunListBusy,
    runListPosition,
    runListMoving,
    runListWindow,
    runListAppend,
    runWindowCount,
    setRunWindowCount,
    runListFullSummary,
    lastListFilter,
    previewFileTarget,
    setPreviewFileTarget,
    messageIndex,
    visibleMessages,
    logContexts,
    openPreviewFile,
    previewFileLinks,
    cache,
    setSelection,
    spaceId,
    projectId,
    runId,
    draftKey,
    draft,
    draftChanges,
    setDraft,
    homeModel,
    homeProvider,
    changeHomeModel,
    updateHomeModelReady,
    homeModelValid,
    profileSelectionKey,
    projectPreferences,
    terminalProfiles,
    terminalProfile,
    setHomeContexts,
    homeContext,
    homeContextValid,
    readSource,
    readIssue,
    project,
    runSetupKey,
    isChat,
    archived,
    legacyTerminal,
    detailReadOnlyReason,
    runReadOnly,
    retryingDetailRun,
    setRetryingDetailRun,
    detailRetryRun,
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
    taskCenterTarget,
    setTaskCenterTarget,
    notificationSequence,
    replyRef,
    setAssignmentDrafts,
    assignmentKey,
    assignments,
    assignmentReady,
    setAssignmentReady,
    decisionOperation,
    switchAgent,
    switchTask,
    rootAgent,
    liveContext,
    contextSnapshot,
    setContextSnapshot,
    contextReading,
    setContextReading,
    contextReadController,
    contextAgent,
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
    sidebarRef,
    detailsRef,
    sidebarCollapsed,
    navigationDrawerOpen,
    showDraftWarning,
    detailsVisible,
    detailsOverlayOpen,
    mainMotion,
    activeRunId,
    heldNavigation,
    detailRequest,
    detailLoadedRequest,
    runStream,
    reasoningReadings,
    streamRun,
    connection,
    setConnection,
    actionPending,
    navigation,
    navigationEpoch,
    navigationStorageKey,
    savedNavigation,
    navigationInitialized,
    workbenchNavigation,
    pendingProjectLeave,
    projectLeaveGuard,
    openPersistence,
    listRequest,
    listReads,
    listSync,
    detailReads,
    configurationReads,
    configurationRequest,
    configurationAt,
    listData,
    listedEntities,
    sessionReady,
    connectPending,
    sessionRequest,
    replyKey,
    reply,
    replyDisabledReason,
    replyHintId,
    replyIntents,
    setReplyIntents,
    replyIntentKey,
    replyChanges,
    receiptChanges,
    replyReceiptStatus,
    setReplyReceiptStatus,
    replyReceiptKey,
    replyReceiptRead,
    cachedReplyReceipt,
    pendingReplyReceipt,
    replyIntent,
    markReplyChanged,
    canChooseReplyIntent,
    closeArtifact,
  };
}
