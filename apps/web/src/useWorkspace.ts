import React, { useCallback, useEffect } from 'react';
import { ApiError } from './api';
import {
  SurfaceTerminalSettings,
  type TerminalControlOverview,
  type TerminalProjectPreferences,
} from '../../../packages/contracts/src/index';
import { readTerminalCommunicationDraft } from '../../../packages/contracts/src/terminal-communication';
import {
  inspectReplyReceipt,
  matchesReplyReceipt,
  readReplyReceipt,
  replyReceiptPayload,
  type ReplyReceipt,
} from './ReplyReceipt';
import { taskCenterDestination, type TaskCenterTarget } from './TaskCenterNavigation';
import type { RecordPage, RunListItem } from '../../../packages/contracts/src/run-reads';
import type {
  Run,
  Project,
  ProjectSpace,
  Artifact,
  Operation,
  ContextSnapshot,
} from '../../../packages/contracts/src/index';
import { projectBoardKey, writeProjectBoardDraft } from './ProjectBoardDraft';
import { type SessionTarget, type SessionUpdateResult } from './SessionSidebar';
import { newDraftKey, runSetupDraftKey } from './WorkbenchCache';
import { markStartupStage } from './StartupDiagnostics';
import {
  earlierMessages,
  retainedRuns,
  runHistoryPageSize,
  runHistoryWindowLimit,
  messageHistoryPageSize,
  messageHistoryWindowLimit,
} from './HistoryWindow';
import type { ReasoningDelta } from '../../../packages/contracts/src/reasoning';
import { bindReadingCheckpointScope } from './ReadingCheckpoint';
import { conversationMessages, isInboxUserMessage } from './MessageTimeline';
import {
  navigationKey,
  readNavigation,
  resolveNavigation,
  writeNavigation,
  type NavigationState,
} from './NavigationState';
import { detailReadReason, type RunDetail as Detail } from './DetailReadState';
import { type Provider, type ReadSource, readIssueFor } from './workspace-types';
import { useWorkspaceState } from './useWorkspaceState';
import type { WorkspaceProps } from './workspace-types';

export function useWorkspace({
  changeSurface,
  registerCache,
  registerSession,
  notificationTarget,
}: WorkspaceProps) {
  const state = useWorkspaceState(registerCache);
  const {
    client,
    api,
    apiUrl,
    mutation,
    initializeSession,
    localSurface,
    terminalSurface,
    ready,
    setReady,
    setError,
    setReadIssues,
    setRetrying,
    busy,
    setBusy,
    projects,
    setProjects,
    setSpaces,
    runs,
    setRuns,
    setProviders,
    setTerminalSettings,
    setTerminalControl,
    setTerminalPreferences,
    sessionInitializing,
    setSessionInitializing,
    detail,
    setDetail,
    setTab,
    setPreviewOpen,
    setPreviewTaskId,
    modalInstance,
    setArtifactView,
    setStreaming,
    modal,
    agentPagePosition,
    setAgentPaging,
    setStreamingReasoning,
    cacheStateRef,
    modalCurrent,
    historyPosition,
    setHistoryLoading,
    historyMoving,
    historyAppend,
    historyPending,
    setHistorySegment,
    setInitialHistoryAnchor,
    setConversationSearchOpen,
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
    setRunListReadCoverage,
    setProjectCounts,
    runListQuery,
    runListArchive,
    setRunListArchive,
    setRunListBusy,
    runListPosition,
    runListMoving,
    runListWindow,
    runListAppend,
    setRunWindowCount,
    runListFullSummary,
    lastListFilter,
    setPreviewFileTarget,
    cache,
    setSelection,
    projectId,
    runId,
    draftKey,
    draft,
    draftChanges,
    setDraft,
    homeModel,
    homeModelValid,
    projectPreferences,
    terminalProfile,
    homeContext,
    homeContextValid,
    project,
    archived,
    runReadOnly,
    setRetryingDetailRun,
    detailRetryRun,
    feedback,
    taskDetailRefs,
    pendingTaskFocus,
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
    setAssignmentReady,
    liveContext,
    contextSnapshot,
    setContextSnapshot,
    setContextReading,
    contextReadController,
    setNavigationOpen,
    setDetailsCollapsed,
    setDetailsDrawerOpen,
    setModal,
    activeRunId,
    heldNavigation,
    detailRequest,
    detailLoadedRequest,
    runStream,
    streamRun,
    setConnection,
    actionPending,
    navigation,
    navigationEpoch,
    navigationStorageKey,
    savedNavigation,
    navigationInitialized,
    workbenchNavigation,
    projectLeaveGuard,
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
    reply,
    replyIntents,
    setReplyIntents,
    replyIntentKey,
    replyChanges,
    receiptChanges,
    setReplyReceiptStatus,
    replyReceiptKey,
    cachedReplyReceipt,
    pendingReplyReceipt,
    replyIntent,
    canChooseReplyIntent,
    closeArtifact,
  } = state;

  /**
   * 只清除不晚于指定请求的错误，较新请求的失败不能被旧成功结果抹掉。
   * EN: Clear only failures no newer than the specified request; old success cannot erase later failure.
   */
  const clearReadIssue = useCallback((source: ReadSource, request = Infinity) => {
    setReadIssues((old) => {
      if (!old[source] || old[source]!.request > request) return old;
      const next = { ...old };
      delete next[source];
      return next;
    });
  }, []);
  /**
   * 提交已获准的导航。跨运行时重置详情、预览和流游标，并恢复目标会话的阅读锚点；
   * 显式导航递增 epoch，使所有基于旧选择发出的异步动作失效。
   * EN: Commit allowed navigation. Cross-run changes reset detail/preview/stream cursors and restore target reading anchor. Explicit navigation advances epoch to invalidate async actions from prior selection.
   */
  const commitNavigation = useCallback(
    (next: NavigationState, explicit = false) => {
      if (explicit) {
        setNavigationOpen(false);
        navigationEpoch.current++;
        navigationInitialized.current = true;
        savedNavigation.current = undefined;
      }
      if (navigation.current.runId !== next.runId) {
        agentPagePosition.current = { runId: next.runId, after: '' };
        pendingTaskFocus.current = undefined;
        setAgentPaging(false);
        const reading = conversationHistory.get(next.runId);
        const anchor = reading?.following === false ? reading.anchor : undefined;
        historyPosition.current = { runId: next.runId, before: '', trail: [], around: anchor?.id };
        setInitialHistoryAnchor(anchor);
        setConversationSearchOpen(false);
        historyAppend.current = false;
        historyPending.current = undefined;
        historyMoving.current = false;
        fullDetailRequested.current = false;
        streamCursor.current = { runId: next.runId, cursor: 0 };
        setHistoryLoading(false);
        setSummaryLoading(false);
        setHistorySegment(0);
        closeArtifact();
        setDetail(null);
        setPreviewFileTarget(undefined);
        setPreviewOpen(false);
        setReadIssues((old) => {
          if (!old.detail) return old;
          const next = { ...old };
          delete next.detail;
          return next;
        });
      }
      navigation.current = next;
      activeRunId.current = next.runId;
      setSelection(next);
      if (navigationInitialized.current) writeNavigation(navigationStorageKey.current, next);
    },
    [closeArtifact, conversationHistory],
  );
  /**
   * 导航统一经过项目草稿离开门禁。用户显式离开可触发保存/保留确认；列表自动协调选择
   * 则直接提交，并废弃旧项目导航意图，避免恢复结果弹出已失效的离开确认。
   * EN: Route navigation through project-draft leave guards. Explicit departure may require save/preserve confirmation; automatic list reconciliation commits directly and retires old project intents so restoration cannot reopen stale leave dialogs.
   */
  const navigate = useCallback(
    (
      next: NavigationState,
      explicit = false,
      options: {
        intent?: number;
        bypass?: boolean;
        after?: () => void;
        label?: string;
      } = {},
    ) => {
      const current = navigation.current;
      const leaving =
        current.spaceId !== next.spaceId ||
        current.projectId !== next.projectId ||
        current.runId !== next.runId;
      /**
       * 提交已通过离开检查的导航，再执行附带动作；将清理界面等副作用放在真正切换成功之后。
       * EN: Commit navigation after leave checks, then run its continuation so UI cleanup occurs only after an accepted transition.
       */
      const commit = () => {
        commitNavigation(next, explicit);
        options.after?.();
      };
      if (!explicit) {
        if (leaving) {
          projectLeaveGuard.begin();
          workbenchNavigation.current?.discard();
        }
        commit();
        return true;
      }
      return projectLeaveGuard.request(commit, { ...options, leaving });
    },
    [commitNavigation, projectLeaveGuard],
  );
  /**
   * 独立刷新模型或终端配置，普通调用在 60 秒内复用读取时效；force 安排尾随刷新。
   * 各配置并行读取，成功部分及时发布；一个接口失败只产生配置错误，不阻止会话列表使用。
   * EN: Refresh model/terminal configuration independently, reusing ordinary freshness for 60 seconds; force requests a trailing refresh. Parallel reads publish successful parts; one config error does not block session lists.
   */
  const refreshConfiguration = useCallback(
    (force = false) => {
      if (!force && Date.now() - configurationAt.current < 60000) return Promise.resolve(true);
      return configurationReads.current.run(
        'configuration',
        async (signal) => {
          const request = ++configurationRequest.current;
          /**
           * 同时核对取消信号和配置请求序号，阻止前一次配置响应回写当前界面。
           * EN: Check both abort state and configuration request sequence before accepting an asynchronous result.
           */
          const current = () => !signal.aborted && request === configurationRequest.current;
          const result = await Promise.allSettled([
            terminalSurface
              ? Promise.resolve([] as Provider[])
              : api<Provider[]>('/providers', undefined, undefined, signal).then((value) => {
                  if (current()) setProviders(value);
                  return value;
                }),
            terminalSurface
              ? api<SurfaceTerminalSettings>('/terminal/settings', undefined, undefined, signal).then(
                  (value) => {
                    if (current()) setTerminalSettings(value);
                    return value;
                  },
                )
              : Promise.resolve(null),
            terminalSurface
              ? api<TerminalControlOverview>('/terminal/control', undefined, undefined, signal).then(
                  (value) => {
                    if (current()) setTerminalControl(value);
                    return value;
                  },
                )
              : Promise.resolve(null),
          ] as const);
          if (!current()) return false;
          configurationAt.current = Date.now();
          const failure = result.find((entry) => entry.status === 'rejected');
          if (failure?.status === 'rejected')
            setReadIssues((old) => ({ ...old, configuration: readIssueFor(failure.reason, request) }));
          else clearReadIssue('configuration', request);
          return !failure;
        },
        force,
      );
    },
    [terminalSurface, clearReadIssue],
  );
  /**
   * 协调项目、空间和分页会话列表。查询键相同的调用共享请求；保留窗口合并新旧记录，
   * 游标失效时仅在仍属于原导航的情况下回到最新页。显式导航后，迟到列表可更新数据，
   * 但不能再替用户恢复或改变选择。配置读取独立发起，不成为列表成功的前提。
   * EN: Coordinate project/space/paged-run lists with shared reads for equal query keys and bounded retained windows. Reset bad cursor only if still on original navigation. Late lists may update data but cannot restore/change selection after explicit navigation. Config reads are independent of list success.
   */
  const refresh = useCallback(
    async (forceConfiguration = false, trailing = false, forceLists = false) => {
      void refreshConfiguration(forceConfiguration);
      const position = runListPosition.current;
      const epoch = navigationEpoch.current;
      const listQuery = new URLSearchParams({ limit: String(runHistoryPageSize) });
      if (!runListFullSummary.current) listQuery.set('summary', 'deferred');
      const filter = JSON.stringify([position.query, position.archived]);
      if (position.before) listQuery.set('before', position.before);
      if (position.query) listQuery.set('query', position.query);
      if (position.archived !== undefined) listQuery.set('archived', String(position.archived));
      const selected = savedNavigation.current?.runId || navigation.current.runId;
      if (selected) listQuery.set('includeRunId', selected);
      const pinned = Object.entries(cacheStateRef.current.entries)
        .filter(([key, entry]) => key.startsWith('pinned:run:') && entry.value === true)
        .map(([key]) => key.slice('pinned:run:'.length))
        .slice(0, 40);
      if (pinned.length) listQuery.set('pinned', pinned.join(','));
      // 保留窗口放在查询末尾。首次读取或追加成功后，复用键对应已发布的新窗口。
      // EN: Keep retained IDs last. After a first read or append, key reuse to the published window.
      if (
        runListWindow.current.filter === filter &&
        runListWindow.current.rows.length &&
        (runListWindow.current.before === position.before || runListAppend.current)
      )
        listQuery.set('retained', runListWindow.current.rows.map((row) => row.id).join(','));
      const key = listQuery.toString();
      return listReads.current.run(
        key,
        async (signal) => {
          const request = ++listRequest.current;
          const current = () => !signal.aborted && request === listRequest.current;
          const changes = await listSync.check(api, signal, key, forceLists);
          if (!current()) return;
          if (!changes.projects && !changes.runs && !changes.spaces && navigationInitialized.current)
            return true;
          type Listing = {
            runs: RunListItem[];
            included: RunListItem[];
            page: RecordPage;
            projectCounts?: Record<string, number>;
            readCoverage?: { complete: boolean; unavailable: number };
            unavailableIds?: string[];
          };
          /**
           * 读取当前列表页；仅在仍有效的请求遇到已失效的记录游标时清除游标和累积窗口，再从首段重读。其他错误继续上抛，避免把普通失败误判为分页过期。
           * EN: Read the list page; when a still-current request encounters an invalidated cursor, reset cursor and retained window and retry from the beginning. Propagate other errors unchanged.
           */
          const readListing = async () => {
            try {
              return await api<Listing>('/runs?' + listQuery.toString(), undefined, undefined, signal);
            } catch (issue) {
              if (
                !signal.aborted &&
                issue instanceof ApiError &&
                issue.code === 'RECORD_CURSOR_MISSING' &&
                position.before &&
                request === listRequest.current &&
                epoch === navigationEpoch.current &&
                runListPosition.current === position
              ) {
                runListPosition.current = { ...position, before: '', trail: [] };
                runListAppend.current = false;
                runListWindow.current = { filter, before: '', rows: [] };
                listQuery.delete('before');
                listQuery.delete('retained');
                return api<Listing>('/runs?' + listQuery.toString(), undefined, undefined, signal);
              }
              throw issue;
            }
          };
          /**
           * 先发布成功列表；后续其他接口失败时，保留这些已核验的新记录。
           * EN: Publish successful lists before later endpoint errors, retaining verified records.
           */
          const publishListing = (listing: Listing) => {
            if (!current()) return [];
            const window = runListWindow.current;
            const retain =
              window.filter === filter &&
              (window.before === (listing.page.before || '') || runListAppend.current);
            const unavailable = new Set(listing.unavailableIds || []);
            const rows = retainedRuns(
              retain ? window.rows.filter((row) => !unavailable.has(row.id)) : [],
              listing.runs,
              listing.included,
              position.archived,
            );
            runListWindow.current = { filter, before: listing.page.before || '', rows };
            const explicitIds = new Set([selected, ...pinned]);
            const extra = listing.included.filter((run) => explicitIds.has(run.id));
            const runs = [...new Map([...rows, ...extra].map((run) => [run.id, run])).values()];
            setRunListPage(listing.page);
            setRunListReadCoverage(listing.readCoverage);
            setProjectCounts(listing.projectCounts);
            setRunWindowCount(rows.length);
            listData.current.runs = runs;
            setRuns(runs);
            const published = new URLSearchParams(listQuery);
            if (rows.length) published.set('retained', rows.map((row) => row.id).join(','));
            else published.delete('retained');
            changes.confirm('runs', published.toString());
            listedEntities.current.runs = new Set(runs.map((run) => run.id));
            if (!startupMeasured.current.lists) {
              startupMeasured.current.lists = true;
              markStartupStage('lists-ready', { surface: localSurface, status: 'ok' });
            }
            return runs;
          };
          const [projectResult, listingResult, spaceResult] = await Promise.allSettled([
            /**
             * 互不依赖的列表并行读取；部分失败不会丢弃已成功更新的内容。
             * EN: Read independent lists in parallel and retain successful updates after partial failure.
             */
            changes.projects
              ? api<Project[]>('/projects', undefined, undefined, signal).then((value) => {
                  if (current()) {
                    listData.current.projects = value;
                    listData.current.projectsRead = true;
                    setProjects(value);
                    changes.confirm('projects');
                  }
                  return value;
                })
              : listData.current.projects,
            changes.runs ? readListing().then(publishListing) : listData.current.runs,
            changes.spaces
              ? api<ProjectSpace[]>('/spaces', undefined, undefined, signal).then((value) => {
                  if (current()) {
                    listData.current.spaces = value;
                    listData.current.spacesRead = true;
                    setSpaces(value);
                    changes.confirm('spaces');
                  }
                  return value;
                })
              : listData.current.spaces,
          ] as const);
          if (!current()) return;
          const failure = [projectResult, listingResult, spaceResult].find(
            (entry) => entry.status === 'rejected',
          );
          if (!startupMeasured.current.lists) {
            startupMeasured.current.lists = true;
            markStartupStage('lists-ready', { surface: localSurface, status: failure ? 'error' : 'ok' });
          }
          if (failure?.status === 'rejected')
            setReadIssues((old) => ({ ...old, lists: readIssueFor(failure.reason, request) }));
          else clearReadIssue('lists', request);
          if (listingResult.status === 'rejected') return false;
          const r = listingResult.value;
          const p = listData.current.projects,
            s = listData.current.spaces;
          listedEntities.current = {
            projects: new Set(p.map((project) => project.id)),
            runs: new Set(r.map((run) => run.id)),
          };
          if (projectResult.status === 'fulfilled')
            cache.prune(listedEntities.current.projects, listedEntities.current.runs, false);
          /**
           * 只有项目和空间都成功，且期间没有显式导航，才重新协调保存的选择。
           * EN: Reconcile saved selection only after both project/space succeeded and no explicit navigation intervened.
           */
          if (
            epoch !== navigationEpoch.current ||
            projectResult.status === 'rejected' ||
            spaceResult.status === 'rejected'
          )
            return true;
          const restoring = !navigationInitialized.current;
          const next = resolveNavigation(savedNavigation.current || navigation.current, p, r, s, restoring);
          if (!startupMeasured.current.messages && !next.runId) {
            startupMeasured.current.messages = true;
            markStartupStage('messages-ready', { surface: localSurface, status: 'skipped' });
          }
          navigationInitialized.current = true;
          savedNavigation.current = undefined;
          if (restoring && next.runId) {
            const run = r.find((run) => run.id === next.runId)!;
            setPreviewTaskId(run.rootTaskId);
            setTab(run.kind === 'chat' ? 'agents' : 'tasks');
          }
          navigate(next);
          return true;
        },
        trailing || forceConfiguration || forceLists,
      );
    },
    [navigate, clearReadIssue, cache, refreshConfiguration, api, listSync],
  );
  /**
   * 切换会话列表页；较早页可追加到有界窗口，失败时恢复游标和追加方式。
   * EN: Change run-list page; append older pages within bounds, restoring cursor/append mode on failure.
   */
  async function changeRunList(direction: 'older' | 'newer' | 'latest') {
    /**
     * 乐观更新游标；读取失败时恢复原游标和追加方式。
     * EN: Optimistically change cursor, rolling back cursor/append mode on read failure.
     */
    if (runListMoving.current) return;
    const prior = runListPosition.current;
    const priorAppend = runListAppend.current;
    if (direction === 'older' && !runListPage.nextBefore) return;
    if (direction === 'newer' && !prior.trail.length) return;
    const next =
      direction === 'older'
        ? { ...prior, before: runListPage.nextBefore!, trail: [...prior.trail, prior.before] }
        : direction === 'newer'
          ? { ...prior, before: prior.trail.at(-1)!, trail: prior.trail.slice(0, -1) }
          : { ...prior, before: '', trail: [] };
    runListPosition.current = next;
    runListAppend.current =
      direction === 'older' &&
      !runListFullSummary.current &&
      runListWindow.current.rows.length + runHistoryPageSize <= runHistoryWindowLimit;
    runListMoving.current = true;
    setRunListBusy(true);
    try {
      if ((await refresh()) === false && runListPosition.current === next) {
        runListPosition.current = prior;
        runListAppend.current = priorAppend;
      }
    } finally {
      runListMoving.current = false;
      setRunListBusy(false);
    }
  }
  useEffect(() => {
    if (!ready) return;
    const filter = { query: runListQuery.trim(), archived: runListArchive };
    if (filter.query === lastListFilter.current.query && filter.archived === lastListFilter.current.archived)
      return;
    const timer = setTimeout(() => {
      lastListFilter.current = filter;
      runListAppend.current = false;
      runListPosition.current = {
        before: '',
        trail: [],
        query: runListQuery.trim(),
        archived: runListArchive,
      };
      void refresh();
    }, 300);
    return () => clearTimeout(timer);
  }, [runListQuery, runListArchive, ready, refresh]);
  useEffect(() => {
    if (!modal.startsWith('manage:')) setRunListArchive(undefined);
  }, [modal]);
  useEffect(() => {
    const full = modal.startsWith('manage:');
    if (full && !runListFullSummary.current) {
      runListAppend.current = false;
      runListWindow.current = { filter: '', before: '', rows: [] };
    }
    runListFullSummary.current = full;
    if (ready && runListFullSummary.current) void refresh();
  }, [modal, ready, refresh]);
  /**
   * 读取当前运行的会话详情。参数分别控制尾随刷新、完整统计和不可读投影重试。
   * 请求键包含运行、消息窗口与保留消息；只有活动运行和请求序号仍匹配才发布结果。
   * 合并时保留更高修订的运行状态，事件只保留最近 100 条；消息分页失败则回滚待提交位置。
   * EN: Read current run detail with trailing/full-summary/projection-retry controls. Key includes run/message window/retained messages; publish only for current run and request sequence. Keep higher run revision and latest 100 events; roll back pending history position on failure.
   */
  const refreshDetail = useCallback(
    async (trailing = false, forceSummary = false, retryProjections = false) => {
      const wanted = activeRunId.current;
      if (!wanted) return;
      if (!retryProjections && detailRetryRun.current === wanted) return;
      const position = historyPosition.current;
      const before = position.runId === wanted ? position.before : '';
      const around = position.runId === wanted ? position.around : undefined;
      const full = forceSummary || (fullDetailRequested.current && summaryDemand.current);
      const append = historyAppend.current;
      const retained =
        append && detailSnapshot.current?.run.id === wanted
          ? detailSnapshot.current.messages.map((message) => message.id)
          : [];
      const taskPosition = agentPagePosition.current;
      const taskAfter = taskPosition.runId === wanted ? taskPosition.after : '';
      const aroundTask = taskPosition.runId === wanted ? taskPosition.around : undefined;
      return detailReads.current.run(
        `${wanted}:${before}:${around || ''}:${full}:${retained.join(',')}:${retryProjections}:${taskAfter}:${aroundTask || ''}`,
        async (signal) => {
          const request = ++detailRequest.current;
          let result: Detail;
          try {
            let retryUnreadable = retryProjections;
            /**
             * 按锚点或前向游标读取会话消息页，附带需要保留的消息标识；不可读投影仅在本轮首次请求附带重试参数，限制重复恢复。
             * EN: Read conversation messages around an anchor or before a cursor, retaining requested message IDs; attach projection-retry parameters only once per recovery round.
             */
            const read = (cursor: string, anchor?: string) => {
              const retryQuery = retryUnreadable ? '&retryProjections=true' : '';
              retryUnreadable = false;
              return api<Detail>(
                '/runs/' +
                  wanted +
                  `?messageLimit=${messageHistoryPageSize}&view=conversation` +
                  (full ? '' : '&summary=deferred') +
                  (anchor
                    ? '&aroundMessage=' + encodeURIComponent(anchor)
                    : cursor
                      ? '&beforeMessage=' + encodeURIComponent(cursor)
                      : '') +
                  (retained.length ? '&retainedMessages=' + encodeURIComponent(retained.join(',')) : '') +
                  (aroundTask
                    ? '&aroundTask=' + encodeURIComponent(aroundTask)
                    : taskAfter
                      ? '&taskAfter=' + encodeURIComponent(taskAfter)
                      : '') +
                  retryQuery,
                undefined,
                undefined,
                signal,
              );
            };
            try {
              result = await read(before, around);
            } catch (issue) {
              if (
                !signal.aborted &&
                activeRunId.current === wanted &&
                detailRequest.current === request &&
                issue instanceof ApiError &&
                issue.code === 'MESSAGE_CURSOR_MISSING' &&
                (around || before) &&
                !historyPending.current &&
                detailSnapshot.current?.run.id !== wanted
              ) {
                historyPosition.current = { runId: wanted, before: '', trail: [] };
                conversationHistory.remove([wanted]);
                setInitialHistoryAnchor(undefined);
                setError('原阅读位置已失效，已返回最新消息。');
                result = await read('');
              } else throw issue;
            }
          } catch (error) {
            if (!signal.aborted && activeRunId.current === wanted && detailRequest.current === request) {
              const pending = historyPending.current;
              if (pending?.target === position) {
                historyPosition.current = pending.prior;
                historyAppend.current = pending.priorAppend;
                historyPending.current = undefined;
              }
              if (aroundTask && error instanceof ApiError && error.code === 'TASK_NOT_FOUND') {
                setError('要定位的任务已不可用，请刷新后重试。');
                return false;
              }
              setReadIssues((old) => ({ ...old, detail: readIssueFor(error, request, wanted) }));
              return false;
            }
            return;
          }
          if (!signal.aborted && activeRunId.current === wanted && detailRequest.current === request) {
            if (agentPagePosition.current === taskPosition) {
              // 只在定位成功后沿用服务端游标，后续刷新不再重复查找锚点。
              // EN: Reuse the confirmed cursor after a jump, avoiding repeated anchor lookups.
              taskPosition.after = result.taskPage?.after ?? '';
              taskPosition.around = undefined;
              if (aroundTask && !result.tasks.some((task) => task.id === aroundTask)) {
                pendingTaskFocus.current = undefined;
                setError('目标任务记录暂不可读，请检查任务详情。');
              }
            }
            if (!startupMeasured.current.messages) {
              startupMeasured.current.messages = true;
              markStartupStage('messages-ready', { surface: localSurface });
            }
            /**
             * 同一收件消息可能有多份显示投影，阅读锚点应归一到当前可见的消息身份。
             * EN: An inbox message may have multiple projections; normalize reading anchors to the visible message identity.
             */
            if (around) {
              const target = result.messages.find((message) => message.id === around);
              const canonical =
                target &&
                conversationMessages(result.messages).find(
                  (message) =>
                    message.id === around ||
                    (isInboxUserMessage(target) &&
                      isInboxUserMessage(message) &&
                      message.sourceInboxId === target.sourceInboxId &&
                      message.text === target.text),
                );
              if (canonical && canonical.id !== around)
                setInitialHistoryAnchor((old) => old && { ...old, id: canonical.id });
            }
            if (Number.isSafeInteger(result.eventCursor) && result.eventCursor! >= 0)
              streamCursor.current = { runId: wanted, cursor: result.eventCursor! };
            const pending = historyPending.current;
            if (pending?.target === position) {
              historyPending.current = undefined;
              if (pending.reposition) setHistorySegment((value) => value + 1);
            }
            clearReadIssue('detail', request);
            detailLoadedRequest.current = request;
            runStream.current.sync(result.requests);
            setStreaming(runStream.current.texts());
            setStreamingReasoning(runStream.current.reasonings());
            setDetail((old) => {
              if (old?.run.id !== wanted) return result;
              const messages = append ? earlierMessages(result.messages, old.messages) : result.messages;
              const events = [
                ...new Map([...old.events, ...result.events].map((event) => [event.seq, event])).values(),
              ]
                .sort((a, b) => a.seq - b.seq)
                .slice(-100);
              /**
               * SSE 后触发的较早快照不能让运行状态倒退；不可读状态仍采用本次明确诊断。
               * EN: An older post-SSE snapshot cannot roll run state backward; explicit unreadability diagnostics still apply.
               */
              return old.run.revision > result.run.revision
                ? detailReadReason(result)
                  ? { ...result, run: old.run, messages, events }
                  : old.taskPage?.after !== result.taskPage?.after
                    ? { ...result, run: old.run, messages, events }
                    : { ...old, messages, messagePage: result.messagePage, events }
                : { ...result, messages, events };
            });
          }
          return true;
        },
        trailing,
      );
    },
    [clearReadIssue, conversationHistory],
  );
  /**
   * 翻页和按任务定位共用详情读取。读取失败时保留原页，过时的请求不能改变新选择。
   * EN: Share a detail read for page turns and jumps. Preserve the prior page on failure and guard newer selections.
   */
  async function changeAgentPage(after: string, around?: string) {
    if (!detail || activeRunId.current !== detail.run.id) return;
    if (!around) pendingTaskFocus.current = undefined;
    const previous = { runId: detail.run.id, after: detail.taskPage?.after ?? '' };
    const position = { runId: detail.run.id, after, around };
    agentPagePosition.current = position;
    setAgentPaging(true);
    try {
      const ok = await refreshDetail();
      if (ok === false && agentPagePosition.current === position) {
        agentPagePosition.current = previous;
        pendingTaskFocus.current = undefined;
      }
    } finally {
      if (agentPagePosition.current === position || agentPagePosition.current === previous)
        setAgentPaging(false);
    }
  }
  /**
   * 只有详情请求成功后才提交消息窗口的阅读位置。
   * EN: Commit the requested message window only after a successful detail read.
   */
  async function changeHistory(before: string, trail: string[], around?: string) {
    if (historyMoving.current) return;
    const wanted = activeRunId.current;
    const prior = historyPosition.current;
    const priorAppend = historyAppend.current;
    const append =
      !around &&
      !!before &&
      trail.length > prior.trail.length &&
      (detailSnapshot.current?.messages.length || 0) + messageHistoryPageSize <= messageHistoryWindowLimit;
    historyMoving.current = true;
    historyAppend.current = append;
    const target = { runId: wanted, before, trail, around };
    setInitialHistoryAnchor(around ? { id: around, offset: 24 } : undefined);
    historyPosition.current = target;
    historyPending.current = { target, prior, priorAppend, reposition: !append };
    setHistoryLoading(true);
    try {
      return (await refreshDetail()) === true;
    } finally {
      if (activeRunId.current === wanted) {
        historyMoving.current = false;
        setHistoryLoading(false);
      }
    }
  }
  /**
   * 显式加载代理、产物和用量统计，完成时再次确认用户仍停留在原运行。
   * EN: Load complete agents/artifacts/usage explicitly and confirm original run is still selected before publication.
   */
  async function loadDetailedSummary() {
    if (summaryLoading || !activeRunId.current) return false;
    const wanted = activeRunId.current;
    fullDetailRequested.current = true;
    setSummaryLoading(true);
    try {
      return (await refreshDetail(false, true)) === true && activeRunId.current === wanted;
    } finally {
      if (activeRunId.current === wanted) setSummaryLoading(false);
    }
  }
  /**
   * 对不可读投影执行一次显式重试；重试标记防止普通刷新同时绕过该过程。
   * EN: Explicitly retry unreadable projections; retry flag prevents normal refresh bypassing that workflow.
   */
  async function retryDetailRecords(forceSummary = true) {
    const wanted = activeRunId.current;
    if (!wanted || detailRetryRun.current) return;
    detailRetryRun.current = wanted;
    setRetryingDetailRun(wanted);
    try {
      await refreshDetail(false, forceSummary, true);
    } finally {
      detailRetryRun.current = '';
      setRetryingDetailRun('');
    }
  }
  /**
   * 为指定代理读取一致上下文快照。新打开会取消旧读取，结果还需同时匹配运行和弹窗身份；
   * 关闭弹窗或切换运行的清理 effect 会中止请求。
   * EN: Read a consistent agent context snapshot. Cancel old open requests; validate both run and dialog identity. Closing/switching cleanup aborts the read.
   */
  async function openContext(agentId: string) {
    const target = detailSnapshot.current;
    if (!target?.agents.some((agent) => agent.id === agentId)) return;
    contextReadController.current?.abort();
    const controller = new AbortController();
    contextReadController.current = controller;
    if (contextSnapshot?.runId !== target.run.id || modalCurrent.current !== 'context:' + agentId)
      setContextSnapshot(undefined);
    setContextReading(true);
    setModal('context:' + agentId);
    try {
      const snapshot = await api<ContextSnapshot>(
        '/runs/' + target.run.id + '/context',
        undefined,
        undefined,
        controller.signal,
      );
      if (
        !controller.signal.aborted &&
        activeRunId.current === target.run.id &&
        modalCurrent.current === 'context:' + agentId
      )
        setContextSnapshot(snapshot);
    } catch (issue) {
      if (!controller.signal.aborted && activeRunId.current === target.run.id)
        setError(issue instanceof Error ? issue.message : '上下文读取失败，请重试。');
    } finally {
      if (!controller.signal.aborted && activeRunId.current === target.run.id) setContextReading(false);
    }
  }
  /**
   * 初始化入口会话，绑定导航与草稿的认证范围，然后分别加载列表和持久草稿。
   * 已认证时按 source 仅重试相关读取；会话初始化及写操作期间避免重复发起连接流程。
   * EN: Initialize surface session and bind auth scope for navigation/drafts, then load lists and persistent drafts independently. Authenticated retries target their failed source only; prevent duplicate init during session/write activity.
   */
  const connect = useCallback(
    async (retry = false, source?: ReadSource, target?: string) => {
      if (connectPending.current || actionPending.current) return;
      connectPending.current = true;
      if (!sessionReady.current) setSessionInitializing(true);
      setRetrying(true);
      const refreshCurrentDetail = sessionReady.current && !source;
      try {
        if (!sessionReady.current) {
          const request = ++sessionRequest.current;
          let scope: string | undefined;
          try {
            scope = await initializeSession({ retry });
          } catch (error) {
            setReadIssues((old) => ({ ...old, session: readIssueFor(error, request) }));
            return;
          }
          clearReadIssue('session', request);
          bindReadingCheckpointScope(client, scope);
          navigationStorageKey.current = navigationKey(scope, client);
          savedNavigation.current = readNavigation(navigationStorageKey.current);
          cache.bindScope(client.workbenchScope());
          conversationHistory.bindScope(client.workbenchScope());
          markStartupStage('auth-ready', { surface: localSurface });
          /**
           * 认证后的工作台与列表互不依赖。
           * EN: The authenticated workbench and lists do not depend on each other.
           */
          sessionReady.current = true;
          setReady(true);
          registerSession(localSurface);
          /**
           * 认证后工作台即可使用，历史与持久
           * EN: The workbench is usable after authentication. History and persisted
           */
          /**
           * 草稿独立协调并保留加载期间的编辑。
           * EN: drafts reconcile independently, preserving edits made while loading.
           */
          void cache.load().catch(() => {});
          void refresh();
          return;
        }
        if (source === 'detail') {
          if (target === activeRunId.current) await refreshDetail();
        } else if (source === 'configuration') {
          await refreshConfiguration(true);
        } else {
          await refresh(false, retry, retry);
          if (retry && refreshCurrentDetail) await refreshDetail();
        }
      } finally {
        connectPending.current = false;
        setSessionInitializing(false);
        setRetrying(false);
      }
    },
    [
      clearReadIssue,
      refresh,
      refreshDetail,
      refreshConfiguration,
      cache,
      conversationHistory,
      registerSession,
    ],
  );
  useEffect(() => {
    void connect();
  }, [connect]);
  /**
   * 仅按当前项目、运行及待核验操作补读所需草稿，避免一次载入全部历史草稿正文。
   * EN: Read draft bodies only for current project/run/uncertain operations instead of all historical drafts.
   */
  useEffect(() => {
    if (!ready) return;
    const keys = [newDraftKey(projectId), runSetupDraftKey(projectId)];
    if (projectId && !terminalSurface) keys.push(projectBoardKey(projectId));
    if (runId)
      keys.push(
        `draft:run:${runId}`,
        `draft:terminal-continuation:${runId}`,
        `draft:terminal-communication:${runId}`,
        `draft:terminal-resolution:${runId}`,
        `draft:terminal-send:${runId}`,
        `draft:handoff:${runId}`,
        `draft:delivery-review:${runId}`,
        `draft:source-resolutions:${runId}`,
      );
    for (const operation of detail?.operations || [])
      if (operation.status === 'UNCERTAIN') keys.push(`draft:terminal-recovery:${runId}:${operation.id}`);
    void cache.ensureKeys(keys).catch(() => {});
  }, [ready, projectId, runId, detail?.operations, cache]);
  /**
   * 项目默认配置属于当前终端项目；切换项目立即取消旧请求并清除不适用的继承值。
   * EN: Project defaults belong to current terminal project; switching immediately aborts read and clears inapplicable inheritance.
   */
  useEffect(() => {
    if (!terminalSurface || !ready || !projectId) {
      setTerminalPreferences(null);
      return;
    }
    const controller = new AbortController();
    void api<TerminalProjectPreferences>(
      `/terminal/control/projects/${projectId}/preferences`,
      undefined,
      undefined,
      controller.signal,
    )
      .then((value) => {
        if (!controller.signal.aborted) setTerminalPreferences({ projectId, value });
      })
      .catch((issue) => {
        if (!controller.signal.aborted)
          setError(issue instanceof Error ? issue.message : '无法读取项目默认配置');
      });
    return () => controller.abort();
  }, [projectId, ready, terminalSurface, api]);
  useEffect(() => {
    if (!ready) return;
    const timer = setInterval(() => void refresh().catch(() => {}), 5000);
    return () => clearInterval(timer);
  }, [ready, refresh]);
  /**
   * 当前运行的实时同步生命周期：先读取可靠详情取得事件游标，再订阅 SSE。
   * 文本片段按动画帧合并发布，状态事件以短延迟合并详情刷新；存在偏移缺口时回查快照。
   * 清理时关闭事件源、定时器与动画帧，隐藏/切换入口后的旧事件不能继续写入界面。
   * EN: Synchronize current run by reading reliable detail/event cursor before SSE. Batch text per animation frame and coalesce state refreshes with short delay; backfill offset gaps from snapshots. Cleanup closes source/timers/frames so hidden/switched surfaces reject old events.
   */
  useEffect(() => {
    if (streamRun.current !== runId) {
      streamRun.current = runId;
      runStream.current.clear();
      setStreaming({});
      setStreamingReasoning({});
    }
    /**
     * 热返回时保留上次任务视图并与服务端协调；
     * EN: Preserve the last task view on a hot return while reconciling it with the
     */
    /**
     * 切换到其他运行时 navigate 已清空旧状态。
     * EN: server. A different run was already cleared by navigate().
     */
    setDetail((old) => (old?.run.id === runId ? old : null));
    setConnection('connecting');
    if (!ready || !runId) return;
    let source: EventSource | undefined;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let frame: number | null = null;
    /**
     * 把高频流式文本更新合并到单个动画帧，并在卸载后停止发布。文本和推理同时读取同一累积器，减少渲染压力及显示不同步。
     * EN: Coalesce streaming updates into one animation frame and stop publishing after disposal; read text and reasoning from the same accumulator to reduce render load and visual skew.
     */
    const publishStream = () => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        if (!disposed) {
          setStreaming(runStream.current.texts());
          setStreamingReasoning(runStream.current.reasonings());
        }
      });
    };
    let listsDirty = false;
    /**
     * 多个邻近事件共用一次详情读取；会改变侧栏状态的事件再额外刷新列表。
     * EN: Coalesce nearby events into one detail read; refresh lists separately for sidebar-affecting events.
     */
    const reload = (lists = false) => {
      listsDirty ||= lists;
      if (!disposed && !timer)
        timer = setTimeout(() => {
          timer = null;
          void refreshDetail(true).catch(() => {});
          if (listsDirty) void refresh(false, true).catch(() => {});
          listsDirty = false;
        }, 120);
    };
    /**
     * 先成功刷新会话详情，再用已确认游标连接事件流；详情未读成功时延迟重试。连接事件驱动列表、上下文和实时内容更新，所有回调受当前会话及清理状态约束，避免串入旧会话事件。
     * EN: Refresh run details before opening the event stream from its confirmed cursor, retrying later if refresh fails. Stream callbacks coordinate list, context, and live content while honoring active-run identity and disposal.
     */
    const start = async () => {
      const read = await refreshDetail();
      if (disposed || activeRunId.current !== runId) return;
      if (read !== true) {
        timer = setTimeout(() => {
          timer = null;
          void start();
        }, 5000);
        return;
      }
      const cursor = streamCursor.current.runId === runId ? streamCursor.current.cursor : 0;
      source = new EventSource(apiUrl('/runs/' + runId + '/events?after=' + cursor));
      source.addEventListener('open', () => {
        if (disposed) return;
        setConnection('connected');
        reload();
        void liveContext.request();
      });
      source.addEventListener('error', (event) => {
        if (!disposed && !(event instanceof MessageEvent)) setConnection('reconnecting');
      });
      const events = [
        'run.updated',
        'plan.proposed',
        'task.updated',
        'agent.started',
        'message.completed',
        'tool.started',
        'tool.completed',
        'tool.reviewed',
        'decision.required',
        'artifact.created',
        'usage.updated',
        'context.updated',
        'context.policy.updated',
        'terminal.started',
        'terminal.phase',
        'terminal.output',
        'terminal.completed',
        'terminal.failed',
        'terminal.unavailable',
        'terminal.accepted',
        'inbox.received',
        'terminal.message_received',
        'terminal.message_sent',
        'terminal.message_resolved',
        'terminal.inbox_applied',
        'error',
      ];
      for (const event of events)
        source.addEventListener(event, (e) => {
          if (disposed) return;
          if (event === 'context.updated') {
            const data = JSON.parse((e as MessageEvent).data);
            if (data.runId === runId) liveContext.update(data.payload);
            return;
          }
          if (event === 'terminal.output') {
            const data = JSON.parse((e as MessageEvent).data);
            setDetail((old) =>
              old?.run.id === runId
                ? {
                    ...old,
                    events: [...old.events.filter((item) => item.seq !== data.seq), data]
                      .sort((a, b) => a.seq - b.seq)
                      .slice(-100),
                  }
                : old,
            );
            return;
          }
          if (event === 'message.completed') {
            const data = JSON.parse((e as MessageEvent).data);
            if (data.runId !== runId) return;
            runStream.current.complete(data.taskId, data.payload);
            publishStream();
          }
          reload(
            [
              'run.updated',
              'terminal.completed',
              'terminal.failed',
              'terminal.accepted',
              'terminal.unavailable',
            ].includes(event),
          );
        });
      source.addEventListener('message.delta', (e) => {
        if (disposed) return;
        const data = JSON.parse((e as MessageEvent).data);
        if (data.runId !== runId) return;
        if (!runStream.current.delta(data)) reload();
        publishStream();
      });
      source.addEventListener('message.reasoning.delta', (e) => {
        if (disposed || terminalSurface) return;
        const data = JSON.parse((e as MessageEvent).data) as ReasoningDelta;
        if (data.runId !== runId) return;
        if (!runStream.current.reasoningDelta(data)) reload();
        publishStream();
      });
    };
    void start();
    return () => {
      disposed = true;
      source?.close();
      if (timer) clearTimeout(timer);
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [ready, runId, refreshDetail, refresh, liveContext.request, liveContext.update]);
  useEffect(() => {
    setAssignmentReady({});
  }, [assignmentKey]);
  useEffect(() => setError(''), [modalInstance]);
  /**
   * 关闭或替换来源弹窗会废弃尚未完成的导航请求。
   * EN: Closing or replacing a source dialog retires its unfinished navigation request.
   */
  React.useLayoutEffect(() => {
    projectLeaveGuard.begin();
  }, [modalInstance, projectLeaveGuard]);
  /**
   * 串行化用户写操作并统一呈现错误。动作成功后刷新配置、列表与详情；失败不清空草稿，
   * 返回布尔值供调用方决定是否关闭弹窗或重置自身输入。
   * EN: Serialize writes and present errors centrally. After success refresh config/lists/detail; preserve drafts on failure. Return boolean so caller decides whether to close/reset its own form.
   */
  async function act(fn: () => Promise<unknown>) {
    if (actionPending.current) return false;
    actionPending.current = true;
    setBusy(true);
    setError('');
    try {
      await fn();
      await refresh(true);
      await refreshDetail(true);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      actionPending.current = false;
      setBusy(false);
    }
  }
  /**
   * 写操作先取得项目离开意图；需要用户处理草稿时返回 false，获准后才调用 action。
   * EN: Acquire leave intent before project writes; return false while draft needs handling and call action only after approval.
   */
  const submitAfterProjectLeave = (label: string, action: (intent: number) => Promise<boolean>) => {
    const intent = projectLeaveGuard.begin();
    let result: Promise<boolean> | undefined;
    projectLeaveGuard.request(
      () => {
        result = action(intent);
      },
      { intent, label },
    );
    return result ?? Promise.resolve(false);
  };
  /**
   * 项目内先打开任务设置；独立对话直接用当前型号、上下文和无文件/执行权限配置创建运行。
   * 创建完成只清除与发送时相同的原草稿，期间新增输入或导航不会被迟到结果覆盖。
   * EN: Open task settings within projects; create chat directly with current model/context and no file/exec permissions. Clear only original unchanged creation draft; later input/navigation survives late success.
   */
  const startConversation = () => {
    if (terminalSurface && (!project || !terminalProfile || !projectPreferences)) return;
    if (busy || (!project && (!homeModelValid || !homeContextValid)) || !draft.trim() || project?.archived)
      return;
    if (project) {
      setModal('run');
      return;
    }
    const text = draft;
    const key = draftKey;
    const epoch = navigationEpoch.current;
    void act(async () => {
      const run = await mutation<Run>('/runs', {
        ...homeModel,
        contextPolicy: homeContext,
        objective: text,
        kind: 'chat',
        projectId: null,
        inputs: [],
        permissionProfile: { read: false, write: false, exec: false, urls: [], writePaths: [] },
        budget: { maxRequests: 80, maxTokens: 500000, maxCost: null },
        limits: {
          maxDepth: 0,
          maxAgents: 1,
          concurrency: 1,
          toolConcurrency: 4,
          maxSteps: 20,
          maxMinutes: 30,
        },
      });
      if (navigationEpoch.current === epoch) selectRun(run);
      if (cache.get(key) === text) cache.set(key, '');
    });
  };
  /**
   * 发送补充前固定运行版本、文字和继续/重规划意图，并保存带 commandId 的回执。
   * 未确认结果重试沿用同一负载；明确的版本拒绝才允许重新形成请求。
   * 成功清理仅作用于本次未变化的草稿和意图，保护发送期间的新输入。
   * EN: Freeze run revision/text/continue-or-replan intent and persist commandId receipt before supplement. Unknown retries keep exact payload; only definitive version rejection creates new request. Clear only unchanged submitted draft/intent, preserving later typing.
   */
  const sendReply = () => {
    if (
      !detail ||
      detail.run.id !== runId ||
      busy ||
      runReadOnly ||
      !reply.trim() ||
      ['DONE', 'CANCELLED'].includes(detail.run.status)
    )
      return;
    const target = runId;
    const text = reply;
    const revision = detail.run.revision;
    const terminalInput = detail.run.execution?.kind === 'docker-agent';
    const intentKey = replyIntentKey;
    const selectedIntent = replyIntents.get(intentKey);
    const intent = pendingReplyReceipt?.intent ?? (canChooseReplyIntent ? replyIntent : undefined);
    const change = replyChanges.current.get(intentKey) ?? 0;
    void act(async () => {
      const receiptKey = `draft:terminal-send:${target}`;
      if (!terminalInput) {
        /**
         * 替换持久回执前先读取，包括迟到的首次加载。
         * EN: Read before replacing a durable receipt, including a late first load.
         */
        await cache.ensureKey(receiptKey);
        const previousRead = inspectReplyReceipt(cache.get(receiptKey), target);
        if (previousRead.status === 'unreadable') throw new Error(previousRead.message);
        const previous = previousRead.status === 'ready' ? previousRead.receipt : null;
        /**
         * 首次读取可能晚于点击发送，渲染时默认值
         * EN: A first read may finish after send was clicked. The render-time default
         */
        /**
         * 不能替换未修改且尚未确认的保存请求意图。
         * EN: must not replace the intent of an untouched, unresolved stored request.
         */
        const requestedIntent =
          !selectedIntent && change === 0 && previous?.text === text && !previous.outcome
            ? previous.intent
            : intent;
        const receipt: ReplyReceipt =
          matchesReplyReceipt(previous, target, text, requestedIntent) &&
          (receiptChanges.current.get(previous.commandId) ?? 0) === change
            ? previous
            : {
                version: 1,
                targetRunId: target,
                text,
                ...(requestedIntent === undefined ? {} : { intent: requestedIntent }),
                commandId: crypto.randomUUID(),
                expectedRevision: revision,
              };
        const savedReceipt = JSON.stringify(receipt);
        receiptChanges.current.set(receipt.commandId, change);
        cache.set(receiptKey, savedReceipt);
        try {
          await mutation('/runs/' + target + '/messages', replyReceiptPayload(receipt));
        } catch (error) {
          /**
           * 此 CAS 拒绝证明命令没有提交，刷新可形成
           * EN: This CAS rejection proves the command did not commit. Refreshing can
           */
          /**
           * 新请求；传输或5xx失败保留精确负载。
           * EN: create a new request; transport/5xx failures retain the exact payload.
           */
          if (
            error instanceof ApiError &&
            error.kind === 'http' &&
            typeof error.status === 'number' &&
            error.status >= 400 &&
            error.status < 500 &&
            error.code === 'REVISION_CONFLICT' &&
            cache.get(receiptKey) === savedReceipt
          ) {
            cache.set(receiptKey, '');
            if ((replyChanges.current.get(intentKey) ?? 0) === change && receipt.intent)
              setReplyIntents((current) =>
                current.get(intentKey) === selectedIntent
                  ? new Map(current).set(intentKey, { value: receipt.intent! })
                  : current,
              );
          }
          throw error;
        }
        if (cache.get(receiptKey) === savedReceipt) {
          cache.set(receiptKey, '');
          if ((replyChanges.current.get(intentKey) ?? 0) === change) {
            if (cache.get(`draft:run:${target}`) === text) cache.set(`draft:run:${target}`, '');
            setReplyIntents((current) => {
              if (current.get(intentKey) !== selectedIntent) return current;
              const next = new Map(current);
              next.delete(intentKey);
              return next;
            });
          }
        }
        return;
      }
      const previous = readTerminalCommunicationDraft(cache.get(receiptKey));
      const receipt =
        terminalInput &&
        previous.text === text &&
        previous.commandId &&
        previous.expectedRevision !== undefined
          ? previous
          : { targetRunId: target, text, commandId: crypto.randomUUID(), expectedRevision: revision };
      if (terminalInput) cache.set(receiptKey, JSON.stringify(receipt));
      await mutation('/runs/' + target + '/messages', {
        expectedRevision: terminalInput ? receipt.expectedRevision : revision,
        text,
        ...(intent ? { intent } : {}),
        ...(terminalInput ? { commandId: receipt.commandId } : {}),
      });
      if (cache.get(`draft:run:${target}`) === text) cache.set(`draft:run:${target}`, '');
      if (terminalInput && cache.get(receiptKey) === JSON.stringify(receipt)) cache.set(receiptKey, '');
      if (intent)
        setReplyIntents((current) => {
          /**
           * 迟到成功只能清除属于自身且未改变的选择，不能清除
           * EN: A late success may clear only its own unchanged choice, never a
           */
          /**
           * 新选择或其他运行的草稿。
           * EN: newer selection or another run's draft.
           */
          if (current.get(intentKey) !== selectedIntent) return current;
          const next = new Map(current);
          next.delete(intentKey);
          return next;
        });
    });
  };
  /**
   * 使用保存的原始回执核对未知发送。明确未提交时保存 not-sent 与原文；确认已提交时
   * 清除回执但保留当前草稿，不将重试过程当成新的用户补充。
   * EN: Reconcile unknown send with saved original receipt. Definitively uncommitted requests keep not-sent/original text; confirmed commits clear receipt but preserve current draft. Reconciliation is not a new supplement.
   */
  const reconcileReply = () => {
    if (busy || !cachedReplyReceipt || cachedReplyReceipt.outcome || cachedReplyReceipt.targetRunId !== runId)
      return;
    const receipt = cachedReplyReceipt;
    const key = replyReceiptKey;
    const statusKey = replyIntentKey;
    void act(async () => {
      await cache.ensureKey(key);
      const raw = cache.get(key);
      if (JSON.stringify(readReplyReceipt(raw)) !== JSON.stringify(receipt))
        throw new Error('发送回执已变化，请核对当前记录后重试。');
      try {
        await mutation('/runs/' + receipt.targetRunId + '/messages', replyReceiptPayload(receipt));
      } catch (error) {
        if (
          error instanceof ApiError &&
          error.kind === 'http' &&
          typeof error.status === 'number' &&
          error.status >= 400 &&
          error.status < 500 &&
          ['INVALID_STATE', 'REVISION_CONFLICT', 'ARCHIVED'].includes(error.code || '') &&
          cache.get(key) === raw
        ) {
          cache.set(key, JSON.stringify({ ...receipt, outcome: 'not-sent' }));
          const draftKey = `draft:run:${receipt.targetRunId}`;
          if (!cache.get(draftKey)) cache.set(draftKey, receipt.text);
          setReplyReceiptStatus((current) =>
            new Map(current).set(statusKey, '上次补充未提交，原文已保留，当前草稿未替换。'),
          );
          return;
        }
        throw error;
      }
      if (cache.get(key) === raw) {
        cache.set(key, '');
        setReplyReceiptStatus((current) =>
          new Map(current).set(statusKey, '上次发送已确认，未重复提交；当前草稿保留。'),
        );
      }
    });
  };
  /**
   * 通过导航门禁选择运行；提交选择后展开所属项目、清除未读标记并重置详情默认页。
   * EN: Choose runs through navigation guard, then expand project, clear unread flag, and reset detail default page.
   */
  const selectRun = (
    run: RunListItem,
    options: { intent?: number; bypass?: boolean; after?: () => void } = {},
  ) => {
    const owner = projects.find((p) => p.id === run.projectId);
    return navigate(
      {
        spaceId: owner?.spaceId || navigation.current.spaceId,
        projectId: run.projectId || '',
        runId: run.id,
      },
      true,
      {
        ...options,
        label: `任务「${run.title || '未命名'}」`,
        /**
         * 会话导航成功后清除未读、展开所属项目并初始化详情页签，再执行调用方后续动作。
         * EN: After accepted run navigation, clear unread state, expand its project, initialize the detail tab, and invoke the caller continuation.
         */
        after: () => {
          if (cache.get(`unread:run:${run.id}`) === true) cache.set(`unread:run:${run.id}`, false);
          if (run.projectId && cache.get(`collapsed:project:${run.projectId}`) === true)
            cache.set(`collapsed:project:${run.projectId}`, false);
          setPreviewTaskId(run.rootTaskId);
          setPreviewOpen(false);
          setTab(run.kind === 'chat' ? 'agents' : 'tasks');
          options.after?.();
        },
      },
    );
  };
  /**
   * 普通操作打开核验弹窗；终端操作滚动到恢复卡片，动画帧执行前再检查导航身份。
   * EN: Ordinary uncertain operations open dialog; terminal operations scroll to recovery card after frame-time navigation recheck.
   */
  const openVerification = (operation: Operation, ownerRunId: string, epoch = navigationEpoch.current) => {
    if (operation.name !== 'terminal_agent') {
      setModal('decision:' + operation.id);
      return;
    }
    setModal('');
    requestAnimationFrame(() => {
      if (activeRunId.current !== ownerRunId || navigationEpoch.current !== epoch || modalCurrent.current)
        return;
      const recovery = terminalRecoveryRefs.current.get(operation.id);
      if (recovery) {
        recovery.scrollIntoView({ block: 'start' });
        recovery.focus({ preventScroll: true });
      } else replyRef.current?.focus();
    });
  };
  /**
   * 等 DOM 更新后定位待答问题；问题区不存在时退到回复框，旧导航不得夺取焦点。
   * EN: Wait for DOM then focus questions, falling back to reply input; stale navigation cannot take focus.
   */
  const focusQuestions = (ownerRunId = runId, epoch = navigationEpoch.current) => {
    setPreviewOpen(false);
    requestAnimationFrame(() => {
      if (activeRunId.current !== ownerRunId || navigationEpoch.current !== epoch || modalCurrent.current)
        return;
      if (questionRef.current) {
        questionRef.current.scrollIntoView({ block: 'start' });
        questionRef.current.focus({ preventScroll: true });
      } else replyRef.current?.focus();
    });
  };
  /**
   * 任务中心跳转先要求详情读取晚于点击时的请求，避免依据列表旧快照定位操作入口。
   * EN: Task-center navigation requires detail newer than click-time request instead of acting on old list snapshot.
   */
  const openTaskCenterTarget = (id: string, category: TaskCenterTarget) => {
    setTaskCenterTarget({
      id,
      category,
      epoch: navigationEpoch.current,
      afterRequest: detailRequest.current,
    });
    /**
     * 重开当前运行也必须读取晚于列表或头快照的数据。
     * EN: Even reopening the currently selected run must read past the list/header snapshot.
     */
    void refreshDetail(true, true);
  };
  useEffect(() => {
    const target = taskCenterTarget;
    if (!target) return;
    if (target.epoch !== navigationEpoch.current || modalCurrent.current) {
      setTaskCenterTarget(undefined);
      return;
    }
    if (!detail || detail.run.id !== target.id || detailLoadedRequest.current <= target.afterRequest) return;
    const destination = taskCenterDestination(detail, target.category, archived, terminalSurface);
    if (destination.kind === 'summary') {
      void loadDetailedSummary();
      return;
    }
    setTaskCenterTarget(undefined);
    setPreviewOpen(false);
    setDetailsDrawerOpen(false);
    /**
     * 下一动画帧把目标区滚入视野并聚焦；执行前再次检查会话、导航代次和弹窗，避免迟到的焦点跳转干扰新界面。
     * EN: Scroll and focus the target on the next frame only if run, navigation epoch, and modal state still match, preventing late focus jumps.
     */
    const focus = (element: React.RefObject<HTMLDivElement | null>) => {
      requestAnimationFrame(() => {
        if (
          activeRunId.current !== target.id ||
          navigationEpoch.current !== target.epoch ||
          modalCurrent.current
        )
          return;
        element.current?.scrollIntoView({ block: 'start' });
        element.current?.focus({ preventScroll: true });
      });
    };
    switch (destination.kind) {
      case 'operation': {
        const operation = detail.operations.find((item) => item.id === destination.operationId);
        if (operation) openVerification(operation, target.id, target.epoch);
        break;
      }
      case 'review':
        setModal('delivery');
        break;
      case 'terminal-review':
        focus(terminalReviewRef);
        break;
      case 'plan':
        focus(planRef);
        break;
      case 'questions':
      case 'reply':
        focusQuestions(target.id, target.epoch);
        break;
      case 'limits':
      case 'settings':
        setModal(destination.kind);
        break;
      case 'archive':
        setModal('manage:archive');
        break;
      case 'tasks':
        openTaskDetails(destination.taskId);
        break;
      case 'artifacts':
      case 'usage':
        setDetailsCollapsed(false);
        setDetailsDrawerOpen(true);
        setTab(destination.kind);
        void loadDetailedSummary();
        break;
      case 'status':
        focus(runStatusRef);
        break;
    }
  }, [detail, taskCenterTarget]);
  useEffect(() => {
    if (!ready || !notificationTarget || notificationTarget.sequence <= notificationSequence.current) return;
    notificationSequence.current = notificationTarget.sequence;
    const controller = new AbortController(),
      epoch = navigationEpoch.current,
      intent = projectLeaveGuard.begin();
    void api<Run>('/runs/' + notificationTarget.taskId + '/header', undefined, undefined, controller.signal)
      .then((target) => {
        if (
          controller.signal.aborted ||
          navigationEpoch.current !== epoch ||
          !projectLeaveGuard.current(intent)
        )
          return;
        selectRun(target, {
          intent,
          /** 仅在关联导航成功后关闭当前弹窗，保留离开检查取消时的原界面。 EN: Close the modal only after its associated navigation succeeds, preserving the current view when leave checks cancel it. */ after:
            () => setModal(''),
        });
      })
      .catch((issue) => {
        if (!controller.signal.aborted && projectLeaveGuard.current(intent))
          setError(issue instanceof Error ? issue.message : '无法打开通知对应的任务。');
      });
    return () => controller.abort();
  }, [ready, notificationTarget?.sequence, api]);
  /**
   * 从资源跳到所属运行，并在需要时定位未知操作。读取头信息期间保存导航意图；
   * 如果用户已离开，结果被忽略。尚未载入的操作通过 heldNavigation 等待详情到达。
   * EN: Navigate from resource to owner run and optionally uncertain operation. Save intent during header read, ignore if user left, and hold absent-operation navigation until detail arrives.
   */
  const openResourceOwner = async (ownerRunId: string, operationId?: string) => {
    if (actionPending.current) return;
    const epoch = navigationEpoch.current,
      intent = projectLeaveGuard.begin();
    try {
      const target = await api<Run>('/runs/' + ownerRunId + '/header');
      if (epoch !== navigationEpoch.current || !projectLeaveGuard.current(intent)) return;
      selectRun(target, {
        intent,
        /**
         * 导航到产物区后读取完整详情并展开侧栏；不确定操作可立即打开复核，尚未读到的操作则记录导航意图等待详情到达。
         * EN: Open artifacts with full details after navigation; inspect an uncertain operation immediately when loaded, or retain its navigation intent until details arrive.
         */
        after: () => {
          setTab('artifacts');
          fullDetailRequested.current = true;
          void refreshDetail(false, true);
          setDetailsCollapsed(false);
          setDetailsDrawerOpen(true);
          heldNavigation.current = operationId
            ? { runId: ownerRunId, operationId, epoch: navigationEpoch.current }
            : undefined;
          const operation =
            detail?.run.id === ownerRunId
              ? detail.operations.find((row) => row.id === operationId && row.status === 'UNCERTAIN')
              : undefined;
          if (operation) {
            heldNavigation.current = undefined;
            openVerification(operation, ownerRunId);
          }
        },
      });
    } catch (issue) {
      if (projectLeaveGuard.current(intent))
        setError(issue instanceof Error ? issue.message : '无法打开资源所属对话');
    }
  };
  useEffect(() => {
    const target = heldNavigation.current;
    if (!target) return;
    if (target.epoch !== navigationEpoch.current) {
      heldNavigation.current = undefined;
      return;
    }
    if (detail?.run.id !== target.runId) return;
    const operation = detail.operations.find((row) => row.id === target.operationId);
    heldNavigation.current = undefined;
    if (operation?.status === 'UNCERTAIN') openVerification(operation, target.runId, target.epoch);
  }, [detail]);
  /**
   * 通过统一导航进入空会话，可显式传递已处理的离开检查；切换成功后才清除旧详情和预览。
   * EN: Navigate to an empty conversation through the shared leave flow, optionally bypassing already-handled checks; clear old details and preview only after acceptance.
   */
  const newRun = (bypass = false) => {
    navigate({ ...navigation.current, runId: '' }, true, {
      bypass,
      label: '新会话',
      /**
       * 新会话导航确认后清除旧会话详情和预览，避免界面继续显示先前内容。
       * EN: Clear prior run details and preview after new-conversation navigation is accepted.
       */
      after: () => {
        setDetail(null);
        setPreviewOpen(false);
      },
    });
  };
  /**
   * 把当前会话的完整目标放入新输入区，关闭弹窗并发起新会话导航。
   * EN: Copy the current full objective into the new input, close the modal, and initiate new-conversation navigation.
   */
  const startFromRun = () => {
    if (!detail) return;
    setDraft(detail.run.objective);
    setModal('');
    newRun();
  };
  /**
   * 把反馈中声明的动作分派到对应面板、焦点或管理入口；产物请求完整摘要，任务动作携带被阻塞任务标识。
   * EN: Dispatch feedback actions to panels, focus targets, or management views; load full artifact summaries and pass blocked-task IDs to task actions.
   */
  const feedbackAction = () => {
    switch (feedback?.action) {
      case 'usage':
      case 'artifacts':
        setPreviewOpen(false);
        setDetailsCollapsed(false);
        setDetailsDrawerOpen(true);
        setTab(feedback.action);
        void loadDetailedSummary();
        break;
      case 'plan':
        setPreviewOpen(false);
        requestAnimationFrame(() => planRef.current?.scrollIntoView({ block: 'start' }));
        break;
      case 'reply':
        replyRef.current?.focus();
        break;
      case 'questions':
        focusQuestions();
        break;
      case 'archive':
        setModal('manage:archive');
        break;
      case 'settings':
        setModal('settings');
        break;
      case 'limits':
        setModal('limits');
        break;
      case 'tasks':
        openTaskDetails(feedback.blockedTaskId);
        break;
      case 'new':
        startFromRun();
        break;
    }
  };
  /**
   * 任务跳转不需要展开全部用量。目标在页外时向同一运行请求其所在页，挂载后再聚焦。
   * EN: A task jump needs no usage expansion. Resolve off-page targets within the run and focus after mount.
   */
  const focusPendingTask = (taskId: string, element: HTMLDivElement) => {
    const target = pendingTaskFocus.current;
    if (
      target?.taskId !== taskId ||
      target.runId !== activeRunId.current ||
      target.epoch !== navigationEpoch.current ||
      modalCurrent.current
    )
      return;
    pendingTaskFocus.current = undefined;
    element.scrollIntoView({ block: 'start' });
    element.focus({ preventScroll: true });
  };
  const openTaskDetails = (taskId?: string) => {
    if (!detail || detail.run.id !== activeRunId.current) return;
    pendingTaskFocus.current = taskId
      ? { runId: detail.run.id, taskId, epoch: navigationEpoch.current }
      : undefined;
    setPreviewOpen(false);
    setDetailsCollapsed(false);
    setDetailsDrawerOpen(true);
    setTab('tasks');
    if (!taskId) return;
    if (!detail.tasks.some((task) => task.id === taskId)) {
      if (detail.taskPage) void changeAgentPage('', taskId);
      else {
        pendingTaskFocus.current = undefined;
        setError('当前运行中找不到目标任务。');
      }
      return;
    }
    requestAnimationFrame(() => {
      const target = taskDetailRefs.current.get(taskId);
      if (target) focusPendingTask(taskId, target);
    });
  };
  /**
   * 根据项目归属选择空间并清空会话标识，经过统一离开保护后清理旧详情，再调用后续动作。
   * EN: Select the project ownership space and clear run selection through shared leave protection, then reset prior details and run the continuation.
   */
  const selectProject = (
    id: string,
    after?: () => void,
    options: { intent?: number; bypass?: boolean } = {},
  ) => {
    const owner = projects.find((p) => p.id === id);
    return navigate(
      { spaceId: owner?.spaceId || navigation.current.spaceId, projectId: id, runId: '' },
      true,
      {
        ...options,
        label: owner ? `项目「${owner.name}」` : '新建独立对话',
        /**
         * 项目切换成功后清除旧详情及预览，再执行调用方动作，避免在导航被取消时提前清空界面。
         * EN: Reset old details and preview after project navigation succeeds, then run the caller action without clearing UI on cancellation.
         */
        after: () => {
          setDetail(null);
          setPreviewOpen(false);
          after?.();
        },
      },
    );
  };
  /**
   * 在点击新建时固定导航意图和目标草稿。完整目标返回前的新输入、新导航或入口卸载
   * 会使旧结果及错误失效；导航确认通过后再次核对草稿，保留等待期间已经保存的编辑。
   * EN: Capture navigation intent and target draft on create. Typing, navigation and surface teardown retire late results/errors; recheck the draft after leave confirmation to preserve edits saved while waiting.
   */
  const createConversation = async (id: string, loadObjective?: () => Promise<Run>) => {
    if (terminalSurface && !id) return;
    setError('');
    const intent = projectLeaveGuard.begin(),
      epoch = navigationEpoch.current,
      change = draftChanges.current,
      key = newDraftKey(id),
      value = cache.get(key),
      ownsDraft = cache.captureKeyOwner(key, client.workbenchScope());
    const unchanged = () =>
      ownsDraft() && draftChanges.current === change && (!loadObjective || cache.get(key) === value);
    const current = () =>
      projectLeaveGuard.current(intent) && navigationEpoch.current === epoch && unchanged();
    try {
      const full = loadObjective ? await loadObjective() : undefined;
      if (!current() || (full && (full.projectId || '') !== id)) return;
      selectProject(
        id,
        () => {
          if (!unchanged()) return;
          if (full) cache.set(key, full.objective);
          if (id && !terminalSurface) {
            const selectedEpoch = navigationEpoch.current,
              selectedValue = cache.get(key);
            const selected = () =>
              projectLeaveGuard.current(intent) &&
              navigationEpoch.current === selectedEpoch &&
              draftChanges.current === change &&
              ownsDraft() &&
              (!full || cache.get(key) === selectedValue);
            void cache
              .ensureKey(projectBoardKey(id))
              .then(() => {
                if (selected()) writeProjectBoardDraft(cache, id, (draft) => ({ ...draft, freeOpen: true }));
              })
              .catch((issue) => {
                if (selected()) setError(issue instanceof Error ? issue.message : '项目草稿无法读取');
              });
          }
        },
        { intent },
      );
    } catch (issue) {
      if (current()) setError(issue instanceof Error ? issue.message : '无法读取完整目标，请重试。');
    }
  };
  /**
   * 管理操作完成后协调当前选择、阅读位置和关联草稿。删除运行或项目时只清理其明确
   * 所属的缓存键，其余草稿保留；最后重新读取列表并返回读取结果。
   * EN: After management reconcile selection/reading/cache. Delete only keys explicitly owned by removed run/project, preserve others, then reread lists and return result.
   */
  const managed = async (deleted?: { kind: 'project' | 'run' | 'space'; id: string; runIds?: string[] }) => {
    if (deleted) conversationHistory.remove(deleted.kind === 'run' ? [deleted.id] : deleted.runIds || []);
    if (
      (deleted?.kind === 'run' && deleted.id === runId) ||
      (deleted?.kind === 'project' && deleted.id === projectId)
    ) {
      if (deleted.kind === 'project') selectProject('', undefined, { bypass: true });
      else newRun(true);
    } else if (runId) await refreshDetail();
    const refreshed = await refresh(false, true);
    if (deleted?.kind === 'run')
      setAssignmentDrafts((old) =>
        Object.fromEntries(Object.entries(old).filter(([key]) => !key.startsWith(deleted.id + ':'))),
      );
    if (deleted?.kind === 'run')
      cache.remove(
        Object.keys(cacheStateRef.current.entries).filter(
          (key) =>
            [
              `draft:run:${deleted.id}`,
              `pinned:run:${deleted.id}`,
              `unread:run:${deleted.id}`,
              `draft:terminal-continuation:${deleted.id}`,
              `draft:terminal-communication:${deleted.id}`,
              `draft:terminal-send:${deleted.id}`,
              `draft:terminal-resolution:${deleted.id}`,
              `draft:handoff:${deleted.id}`,
              `draft:delivery-review:${deleted.id}`,
              `draft:source-resolutions:${deleted.id}`,
            ].includes(key) ||
            key.startsWith(`draft:terminal-recovery:${deleted.id}:`) ||
            key.startsWith(`draft:working-state:${deleted.id}:`),
        ),
      );
    if (deleted?.kind === 'project') {
      const children = new Set(
        deleted.runIds || runs.filter((run) => run.projectId === deleted.id).map((run) => run.id),
      );
      cache.remove([
        newDraftKey(deleted.id),
        runSetupDraftKey(deleted.id),
        projectBoardKey(deleted.id),
        `draft:project-intelligence:${deleted.id}`,
        `draft:project-schedules:${deleted.id}`,
        `collapsed:project:${deleted.id}`,
        `settings:selected-terminal-profile:${deleted.id}`,
        ...Object.keys(cacheStateRef.current.entries).filter((key) => {
          const match =
            /^(?:(?:draft|pinned|unread):run:|draft:(?:working-state|handoff|delivery-review|source-resolutions):|draft:terminal-(?:continuation|recovery|communication|send|resolution):)([^:]+)(?::[^:]+)?$/.exec(
              key,
            );
          return !!match && children.has(match[1]);
        }),
      ]);
    }
    return refreshed;
  };
  /**
   * 重命名、归档或删除会话/项目时提交用户看到的 expectedRevision。
   * 版本冲突返回独立 conflict 状态并刷新记录，要求重新核对，不能自动重放修改。
   * EN: Send user-seen expectedRevision for rename/archive/delete. Conflicts return separate state and refresh records for review rather than automatically replaying edits.
   */
  const updateSession = async (
    target: SessionTarget,
    changes: Record<string, unknown>,
    remove?: boolean,
  ): Promise<SessionUpdateResult> => {
    if (target.kind === 'run' && !terminalSurface && target.item.execution?.kind === 'docker-agent') {
      setError('旧终端记录仅供查看，请在 Agent 终端入口创建新任务。');
      return false;
    }
    let conflicted = false;
    const succeeded = await act(async () => {
      const current =
        target.kind === 'run'
          ? runs.find((run) => run.id === target.item.id)
          : projects.find((project) => project.id === target.item.id);
      if (!current) throw new Error('记录已被删除，请刷新会话列表。');
      try {
        const result = await mutation<{ deletedRunIds?: string[] }>(
          `/${target.kind === 'run' ? 'runs' : 'projects'}/${current.id}`,
          { ...changes, expectedRevision: target.item.revision },
          remove ? 'DELETE' : 'PATCH',
        );
        if (remove) await managed({ kind: target.kind, id: current.id, runIds: result.deletedRunIds });
      } catch (e) {
        if (
          !(e instanceof ApiError && e.kind === 'http' && e.status === 409 && e.code === 'REVISION_CONFLICT')
        )
          throw e;
        conflicted = true;
        let message = '记录已更新，本次操作未执行。请核对列表后重新操作。';
        try {
          if ((await managed()) === false) message += '列表读取失败，请刷新会话列表后重新操作。';
        } catch (readError) {
          message +=
            '列表读取失败：' +
            (readError instanceof Error ? readError.message : String(readError)) +
            ' 请刷新会话列表后重新操作。';
        }
        throw new Error(message);
      }
    });
    return conflicted ? 'conflict' : succeeded;
  };
  const totalTokens =
    detail?.usageSummary?.totalTokens ??
    detail?.requests.reduce((s, r) => s + (r.usage?.inputTotal ?? 0) + (r.usage?.outputTotal ?? 0), 0) ??
    0;
  /**
   * 运行控制始终带当前运行版本；归档、旧入口或详情不可读时直接拒绝界面操作。
   * EN: Run controls carry current revision and reject archived/legacy-surface/unreadable-detail UI actions.
   */
  const runAction = (action: string, taskId?: string) =>
    runReadOnly
      ? Promise.resolve(false)
      : act(() =>
          mutation('/runs/' + runId + '/actions', { action, taskId, expectedRevision: detail!.run.revision }),
        );
  /**
   * 在空闲且初始化完成时切换原生/终端界面，先请求保存当前缓存，使切换前的输入进入同步流程。
   * EN: Switch native/terminal surfaces only when idle and initialized, requesting a cache flush before changing surfaces.
   */
  const switchSurface = (surface: 'native' | 'terminal') => {
    if (surface === localSurface || actionPending.current || sessionInitializing) return;
    void cache.flush();
    changeSurface(surface);
  };
  /**
   * 仅为当前运行打开产物预览，避免迟到的列表点击在切换会话后展示错属资源。
   * EN: Open artifact preview only for current run so late clicks cannot show resources of another run.
   */
  function openArtifact(a: Artifact) {
    if (a.runId !== activeRunId.current) return;
    setArtifactView(a);
    setDetailsDrawerOpen(false);
    setPreviewOpen(true);
  }
  return {
    api,
    mutation,
    localSurface,
    terminalSurface,
    modalOpen: state.modalOpen,
    ready,
    error: state.error,
    setError,
    readIssues: state.readIssues,
    retrying: state.retrying,
    busy,
    setBusy,
    projects,
    spaces: state.spaces,
    runs,
    providerCatalog: state.providerCatalog,
    terminalSettings: state.terminalSettings,
    setTerminalSettings,
    terminalControl: state.terminalControl,
    setTerminalControl,
    setTerminalPreferences,
    sessionInitializing,
    detail,
    setDetail,
    tab: state.tab,
    setTab,
    previewOpen: state.previewOpen,
    setPreviewOpen,
    previewTaskId: state.previewTaskId,
    setPreviewTaskId,
    modalInstance,
    artifactView: state.artifactView,
    setArtifactView,
    streaming: state.streaming,
    setStreaming,
    modal,
    providers: state.providers,
    agentPaging: state.agentPaging,
    streamingReasoning: state.streamingReasoning,
    setStreamingReasoning,
    cacheState: state.cacheState,
    settingsTarget: state.settingsTarget,
    cachePanelOpen: state.cachePanelOpen,
    setCachePanelOpen: state.setCachePanelOpen,
    cacheFormEpoch: state.cacheFormEpoch,
    setCacheFormEpoch: state.setCacheFormEpoch,
    modalCurrent,
    historyPosition,
    historyLoading: state.historyLoading,
    historySegment: state.historySegment,
    initialHistoryAnchor: state.initialHistoryAnchor,
    conversationSearchOpen: state.conversationSearchOpen,
    setConversationSearchOpen,
    lastAttentionCount: state.lastAttentionCount,
    setLastAttentionCount: state.setLastAttentionCount,
    taskCenterState: state.taskCenterState,
    setTaskCenterState: state.setTaskCenterState,
    conversationHistory,
    summaryLoading,
    runListPage,
    runListReadCoverage: state.runListReadCoverage,
    projectCounts: state.projectCounts,
    runListQuery,
    setRunListQuery: state.setRunListQuery,
    setRunListArchive,
    runListBusy: state.runListBusy,
    runListPosition,
    runListWindow,
    runWindowCount: state.runWindowCount,
    previewFileTarget: state.previewFileTarget,
    messageIndex: state.messageIndex,
    visibleMessages: state.visibleMessages,
    logContexts: state.logContexts,
    openPreviewFile: state.openPreviewFile,
    previewFileLinks: state.previewFileLinks,
    cache,
    spaceId: state.spaceId,
    projectId,
    runId,
    draftKey,
    draft,
    setDraft,
    homeModel,
    homeProvider: state.homeProvider,
    changeHomeModel: state.changeHomeModel,
    updateHomeModelReady: state.updateHomeModelReady,
    homeModelValid,
    profileSelectionKey: state.profileSelectionKey,
    projectPreferences,
    terminalProfiles: state.terminalProfiles,
    terminalProfile,
    setHomeContexts: state.setHomeContexts,
    homeContext,
    homeContextValid,
    readSource: state.readSource,
    readIssue: state.readIssue,
    project,
    runSetupKey: state.runSetupKey,
    isChat: state.isChat,
    archived,
    legacyTerminal: state.legacyTerminal,
    detailReadOnlyReason: state.detailReadOnlyReason,
    runReadOnly,
    retryingDetailRun: state.retryingDetailRun,
    feedbackTime: state.feedbackTime,
    feedback,
    questions: state.questions,
    questionNotice: state.questionNotice,
    resumeTask: state.resumeTask,
    taskDetailRefs,
    pendingTaskFocus,
    resumeTaskReason: state.resumeTaskReason,
    planRef,
    questionRef,
    runStatusRef,
    terminalReviewRef,
    terminalRecoveryRefs,
    replyRef,
    setAssignmentDrafts,
    assignmentKey,
    assignments: state.assignments,
    assignmentReady: state.assignmentReady,
    setAssignmentReady,
    decisionOperation: state.decisionOperation,
    switchAgent: state.switchAgent,
    switchTask: state.switchTask,
    rootAgent: state.rootAgent,
    liveContext,
    contextSnapshot,
    contextReading: state.contextReading,
    contextAgent: state.contextAgent,
    rootModelReason: state.rootModelReason,
    verificationDisabledReason: state.verificationDisabledReason,
    decisionDisabledReason: state.decisionDisabledReason,
    proposedChoice: state.proposedChoice,
    narrowLayout: state.narrowLayout,
    compactLayout: state.compactLayout,
    navigationOpen: state.navigationOpen,
    setNavigationOpen,
    setDetailsCollapsed,
    setDetailsDrawerOpen,
    setModal,
    sidebarRef: state.sidebarRef,
    detailsRef: state.detailsRef,
    sidebarCollapsed: state.sidebarCollapsed,
    navigationDrawerOpen: state.navigationDrawerOpen,
    showDraftWarning: state.showDraftWarning,
    detailsVisible: state.detailsVisible,
    detailsOverlayOpen: state.detailsOverlayOpen,
    mainMotion: state.mainMotion,
    activeRunId,
    runStream,
    reasoningReadings: state.reasoningReadings,
    streamRun,
    connection: state.connection,
    actionPending,
    navigation,
    navigationEpoch,
    workbenchNavigation,
    pendingProjectLeave: state.pendingProjectLeave,
    projectLeaveGuard,
    openPersistence: state.openPersistence,
    listData,
    replyKey: state.replyKey,
    reply,
    replyDisabledReason: state.replyDisabledReason,
    replyHintId: state.replyHintId,
    setReplyIntents,
    replyIntentKey,
    replyReceiptStatus: state.replyReceiptStatus,
    replyReceiptRead: state.replyReceiptRead,
    cachedReplyReceipt,
    pendingReplyReceipt,
    replyIntent,
    markReplyChanged: state.markReplyChanged,
    canChooseReplyIntent,
    clearReadIssue,
    navigate,
    refresh,
    changeRunList,
    changeAgentPage,
    changeHistory,
    loadDetailedSummary,
    retryDetailRecords,
    openContext,
    connect,
    act,
    submitAfterProjectLeave,
    startConversation,
    sendReply,
    reconcileReply,
    selectRun,
    openVerification,
    openTaskCenterTarget,
    openResourceOwner,
    newRun,
    startFromRun,
    feedbackAction,
    focusPendingTask,
    openTaskDetails,
    selectProject,
    createConversation,
    managed,
    updateSession,
    totalTokens,
    runAction,
    switchSurface,
    openArtifact,
  };
}

export type WorkspaceModel = ReturnType<typeof useWorkspace>;
