/**
 * 展示项目文件及相关预览。
 * 按任务目录和文件版本组织HTML、Markdown、源码与差异视图，支持分页定位、检查点和有界自动重试；正文仅在完整读取身份匹配时显示。
 * EN: Displays workspace files and related previews. Organizes HTML, Markdown, source, and diff views by task directory/file revision with paged location, checkpoints, and bounded automatic retry; content displays only for a matching complete read identity.
 */
import { ErrorBlock } from './ErrorBlock';
import { EmptyState } from './EmptyState';
import { observeReadingOverflow } from './useOverflowFocusable';
import { SegmentedTabs } from './SegmentedTabs';
import { Notice } from './Notice';
import { ReadingRegion } from './ReadingRegion';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from './api';
import { useSurfaceClient, useSurfaceRoot } from './SurfaceClientContext';
import type { Agent, Artifact, Message, Operation, Task } from '../../../packages/contracts/src/index';
import type {
  PreviewEntry,
  PreviewFile,
  PreviewResourceIssue,
  PreviewSnapshot,
} from '../../../packages/contracts/src/preview';
import { Icon } from './Icon';
import { textFileEncodings, type TextFileEncoding } from '../../../packages/contracts/src/files';
import { MarkdownDocument } from './MarkdownDocument';
import { FilePageControls, formatFileBytes } from './FilePageControls';
import { MotionContent, usePresenceMotion } from './Motion';
import './preview.css';
import { SourceText } from './FileContentView';
import {
  forgetReadingCheckpoint,
  readingCheckpoint,
  saveReadingCheckpoint,
  useReadingScroll,
  type ReadingPosition,
} from './ReadingCheckpoint';
import type { FileLocation } from '../../../packages/contracts/src/file-location';

/**
 * 状态标签只负责显示，文件读取、分页和检查点分别由下方逻辑管理。
 * EN: Status labels only display state; reading, paging, and checkpoints are handled separately below.
 */
const labels: Record<string, string> = {
  READY: '就绪',
  RUNNING: '执行中',
  WAITING: '等待',
  VERIFYING: '待验收',
  DONE: '已完成',
  FAILED: '失败',
  CANCELLED: '已取消',
  DRAFT: '待开始',
};
const resourceReasons: Record<PreviewResourceIssue['reason'], string> = {
  missing: '文件不存在',
  'too-large': '资源超过预览上限',
  unreadable: '文件无法读取',
  restricted: '路径不允许预览',
  'not-file': '路径不是文件',
};
/**
 * 外部文件定位请求；requestId 区分重复打开同一路径和锚点的独立操作。
 * EN: An external file navigation request uses requestId to distinguish repeated independent opens of the same path and anchor.
 */
export interface PreviewFileTarget {
  taskId: string;
  path: string;
  anchor?: string;
  requestId: string;
}
type Props = {
  embedded?: boolean;
  runId: string;
  tasks: Task[];
  agents: Agent[];
  messages: Message[];
  operations: Operation[];
  artifacts: Artifact[];
  streaming: Record<string, string>;
  selectedTaskId: string;
  fileTarget?: PreviewFileTarget;
  selectTask: (id: string) => void;
  close: () => void;
};
/**
 * 展示一个任务工作区的文件、源码和实时执行资料。目录快照与文件正文分别读取，文件选择、
 * 编码、分页及滚动位置按运行/任务/文件身份保存；只在文件版本匹配时恢复阅读位置。
 * embedded 模式由外层 Dock 管理面板动画，其余读取与权限规则保持一致。
 * EN: Display workspace files, source, and live execution data. Read directory snapshots and bodies separately; save selection, encoding, pages, and position by run/task/file identity and restore only matching versions. embedded delegates animation to Dock while retaining reading/permission rules.
 */
export function PreviewPanel({
  embedded = false,
  runId,
  tasks,
  agents,
  messages,
  operations,
  artifacts,
  streaming,
  selectedTaskId,
  fileTarget,
  selectTask,
  close,
}: Props) {
  const client = useSurfaceClient(),
    { api, surface } = client;
  const selectionKey = JSON.stringify(['preview-selection', runId]);
  const preferenceKey = JSON.stringify(['preview-preferences', runId]);
  const savedPreferences = readingCheckpoint<{ view: string; auto: boolean; viewport: string }>(
    client,
    preferenceKey,
  );
  const surfaceRoot = useSurfaceRoot();
  const panel = useRef<HTMLElement>(null);
  const present = usePresenceMotion(panel, 'panel');
  const task = tasks.find((t) => t.id === selectedTaskId) || tasks[0];
  const taskId = task?.id || '',
    agent = agents.find((a) => a.taskId === taskId);
  /**
   * 首次有任务列表时恢复上次选中任务；明确传入的文件定位请求优先，不被旧偏好覆盖。
   * EN: Restore the prior task once the task list arrives; explicit file navigation takes priority over saved preferences.
   */
  const restoredTask = useRef(false);
  useEffect(() => {
    if (restoredTask.current || !tasks.length) return;
    restoredTask.current = true;
    const savedTask = readingCheckpoint<{ taskId: string }>(client, selectionKey + ':task');
    if (
      !fileTarget &&
      savedTask &&
      tasks.some((item) => item.id === savedTask.taskId) &&
      savedTask.taskId !== taskId
    )
      selectTask(savedTask.taskId);
  }, [client, selectionKey, tasks, fileTarget, taskId, selectTask]);
  useEffect(() => {
    if (taskId) saveReadingCheckpoint(client, selectionKey + ':task', { taskId });
  }, [client, selectionKey, taskId]);
  const [snapshot, setSnapshot] = useState<(PreviewSnapshot & { runId: string }) | null>(null);
  const [filesByTask, setFilesByTask] = useState<Record<string, string>>(
    () => readingCheckpoint<Record<string, string>>(client, selectionKey) || {},
  );
  const handledTarget = useRef(
    readingCheckpoint<{ requestId: string }>(client, selectionKey + ':target')?.requestId || '',
  );
  const [content, setContent] = useState<
    | (PreviewFile & {
        context: string;
        selectionContext: string;
        requestedOffset: number;
        requestedEncoding: TextFileEncoding;
      })
    | null
  >(null);
  const [readPosition, setReadPosition] = useState<{
    scope: string;
    offset: number;
    history: number[];
    version?: string;
    encoding: TextFileEncoding;
  }>({ scope: '', offset: 0, history: [], encoding: 'auto' });
  const [fileNotice, setFileNotice] = useState('');
  const [pendingAnchor, setPendingAnchor] = useState<{
    taskId: string;
    path: string;
    anchor: string;
    requestId: string;
  } | null>(null);
  const [htmlPermission, setHtmlPermission] = useState('');
  const [view, setView] = useState(savedPreferences?.view || 'page'),
    [auto, setAuto] = useState(savedPreferences?.auto ?? true),
    [refresh, setRefresh] = useState(0);
  const [filter, setFilter] = useState(''),
    [snapshotError, setSnapshotError] = useState(''),
    [fileError, setFileError] = useState(''),
    [updated, setUpdated] = useState('');
  const filterInput = useRef<HTMLInputElement>(null);
  const [viewport, setViewport] = useState(savedPreferences?.viewport || 'desktop'),
    [wide, setWide] = useState(false);
  const [loading, setLoading] = useState(false);
  const [fileRetryCount, setFileRetryCount] = useState(0),
    [fileRetryPending, setFileRetryPending] = useState(false);
  const autoRef = useRef(auto);
  autoRef.current = auto;
  const fileRetries = useRef<{ cancel: () => void; resume: () => void } | null>(null);
  const selected = filesByTask[taskId] || '';
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const current = snapshot?.runId === runId && snapshot.taskId === taskId ? snapshot : null;
  const [unlistedEntry, setUnlistedEntry] = useState<{
    key: string;
    value?: PreviewEntry;
    error?: string;
    pending: boolean;
  } | null>(null);
  const entryLoad = useRef<{
    key: string;
    controller: AbortController;
    promise: Promise<void>;
  } | null>(null);
  const entryKey = JSON.stringify([runId, taskId, selected, current?.workspace, current?.baseline]);
  const listedEntry = current?.files.find((file) => file.path === selected);
  const currentUnlistedEntry = unlistedEntry?.key === entryKey ? unlistedEntry : null;
  const selectedEntry = listedEntry || currentUnlistedEntry?.value;
  /**
   * 单独核对未出现在有界目录列表中的文件。相同身份共享在途读取，切换文件取消旧请求；
   * 结果还需匹配 selectedRef，防止慢请求把其他文件的元信息发布到当前选择。
   * EN: Separately resolve files absent from bounded directory listing. Share identical reads and cancel on file change; require selectedRef identity before publishing late metadata.
   */
  const readEntry = useCallback(
    (next: PreviewSnapshot, name: string) => {
      if (!next.workspace || !name || next.taskId !== taskId) return Promise.resolve();
      const key = JSON.stringify([runId, taskId, name, next.workspace, next.baseline]);
      if (entryLoad.current?.key === key && !entryLoad.current.controller.signal.aborted)
        return entryLoad.current.promise;
      entryLoad.current?.controller.abort();
      const request = { key, controller: new AbortController(), promise: Promise.resolve() };
      entryLoad.current = request;
      setUnlistedEntry((old) => (old?.key === key ? { ...old, pending: true } : { key, pending: true }));
      request.promise = api<PreviewEntry>(
        `/runs/${runId}/tasks/${taskId}/preview/entry?` + new URLSearchParams({ path: name }),
        undefined,
        undefined,
        request.controller.signal,
      )
        .then((value) => {
          if (!request.controller.signal.aborted && selectedRef.current === name)
            setUnlistedEntry({ key, value, pending: false });
        })
        .catch((issue) => {
          if (!request.controller.signal.aborted && selectedRef.current === name)
            setUnlistedEntry({
              key,
              error: issue instanceof Error ? issue.message : '无法核对文件',
              pending: false,
            });
        })
        .finally(() => {
          if (entryLoad.current === request) entryLoad.current = null;
        });
      return request.promise;
    },
    [api, runId, taskId],
  );
  useEffect(() => {
    if (current && selected && !listedEntry) void readEntry(current, selected);
    return () => entryLoad.current?.controller.abort();
  }, [readEntry, selected, listedEntry?.path, current?.workspace, current?.baseline]);
  const resourceIssues = selectedEntry?.renderIssues?.slice(0, 10) || [];
  const resourceIssueCount = selectedEntry?.renderIssueCount ?? selectedEntry?.renderIssues?.length ?? 0;
  const context = JSON.stringify([
    runId,
    taskId,
    selected,
    current?.workspace,
    current?.baseline,
    current?.renderBase,
  ]);
  /**
   * 元信息版本决定旧检查点是否可复用；正文分页的 version 还会由服务端进一步核对。
   * EN: Metadata version controls checkpoint reuse; the server additionally validates body-page version.
   */
  const selectedVersion = JSON.stringify(
    selectedEntry ? [selectedEntry.size, selectedEntry.modifiedAt, selectedEntry.change] : null,
  );
  const checkpointKey = JSON.stringify([
    'workspace-file',
    runId,
    taskId,
    selected,
    current?.workspace,
    current?.baseline,
  ]);
  const savedPosition = selectedEntry ? readingCheckpoint<ReadingPosition>(client, checkpointKey) : undefined;
  const obsoletePosition = !!savedPosition && savedPosition.revision !== selectedVersion;
  const readScope = JSON.stringify([context, selectedVersion]);
  const position =
    readPosition.scope === readScope
      ? readPosition
      : savedPosition && !obsoletePosition
        ? { ...savedPosition, scope: readScope, encoding: savedPosition.encoding as TextFileEncoding }
        : { scope: readScope, offset: 0, history: [], encoding: 'auto' as TextFileEncoding };
  if (selectedEntry && readPosition.scope !== readScope) setReadPosition(position);
  const readKey = JSON.stringify([readScope, position.offset, position.encoding]);
  const pageLimit = /\.(md|markdown)$/i.test(selected) ? 64 * 1024 : 256 * 1024;
  const [location, setLocation] = useState<(FileLocation & { requestId: string; scope: string }) | null>(
    null,
  );
  const [locationCursor, setLocationCursor] = useState('');
  const [locationStatus, setLocationStatus] = useState<{
    key: string;
    busy: boolean;
    notice?: string;
  } | null>(null);
  const locationRequest = useRef<AbortController | null>(null);
  const locationScope = useRef('');
  const locationKey =
    pendingAnchor?.taskId === taskId && pendingAnchor.path === selected && selectedEntry && current?.workspace
      ? JSON.stringify([pendingAnchor.requestId, readScope, position.encoding, locationCursor])
      : '';
  const currentLocationStatus = locationStatus?.key === locationKey ? locationStatus : null;
  const locating = !!currentLocationStatus?.busy;
  const readingNotice = fileNotice || currentLocationStatus?.notice;
  const completedLocation = useRef('');
  const restoredFileView = useRef('');
  /**
   * 后续明确阅读操作立即撤销定位意图，结果、错误和等待状态都不能越过该边界。
   * EN: A later explicit reading action immediately retires the location intent, including its result, error, and pending status.
   */
  const cancelLocation = useCallback(() => {
    locationRequest.current?.abort();
    locationRequest.current = null;
    locationScope.current = '';
    setPendingAnchor(null);
    setLocation(null);
    setLocationCursor('');
    setLocationStatus(null);
    setFileNotice('');
  }, []);
  const refreshPreview = () => {
    cancelLocation();
    setRefresh((value) => value + 1);
  };
  useEffect(() => {
    saveReadingCheckpoint(client, selectionKey, Object.fromEntries(Object.entries(filesByTask).slice(-64)));
  }, [client, selectionKey, filesByTask]);
  useEffect(() => {
    saveReadingCheckpoint(client, preferenceKey, { view, auto, viewport });
  }, [client, preferenceKey, view, auto, viewport]);
  useEffect(() => {
    if (!selectedEntry) return;
    if (obsoletePosition) {
      forgetReadingCheckpoint(client, checkpointKey);
      setFileNotice('文件已更新，已回到开头重新读取。');
    }
    if (restoredFileView.current !== checkpointKey) {
      restoredFileView.current = checkpointKey;
      if (savedPosition?.view && !obsoletePosition) setView(savedPosition.view);
    }
  }, [checkpointKey, selectedVersion]);
  /**
   * 转到字节页并保留最多 128 个返回位置，继续使用当前正文的稳定版本。
   * EN: Navigate to a byte page, retaining at most 128 return positions against the current stable body version.
   */
  const moveTo = (
    offset: number,
    history = [...position.history, content?.page?.offset ?? position.offset],
  ) => {
    cancelLocation();
    setReadPosition({
      ...position,
      offset,
      history: history.slice(-128),
      version: content?.page?.version || position.version,
    });
    setFileNotice('');
  };
  /**
   * 选择文件时清除旧定位和大 HTML 许可；有锚点时创建独立定位意图。
   * EN: Selecting a file clears old location/large-HTML permission; an anchor creates a distinct navigation intent.
   */
  const chooseFile = useCallback(
    (path: string, anchor = '') => {
      cancelLocation();
      selectedRef.current = path;
      setFilesByTask((old) => ({ ...old, [taskId]: path }));
      setPendingAnchor(anchor ? { taskId, path, anchor, requestId: crypto.randomUUID() } : null);
      setLocation(null);
      setLocationCursor('');
      setFileNotice('');
      setHtmlPermission('');
    },
    [taskId, cancelLocation],
  );
  /**
   * Markdown 等内容中的本地链接在预览内选择文件，路径与锚点分开交由定位接口处理。
   * EN: Local document links select a preview file; path and anchor go separately to the location API.
   */
  const followLocalLink = useCallback(
    (path: string) => {
      const hash = path.indexOf('#');
      const filePath = hash < 0 ? path : path.slice(0, hash);
      if (filePath) {
        setFilter('');
        chooseFile(filePath, hash < 0 ? '' : path.slice(hash + 1));
      }
    },
    [chooseFile],
  );
  const notifyAnchorMissing = useCallback(() => {
    setFileNotice('链接标题在当前片段无法渲染，可切换源码查看。');
  }, []);
  const permissionContext = useRef(context);
  useEffect(() => {
    if (permissionContext.current === context) return;
    permissionContext.current = context;
    setHtmlPermission('');
  }, [context]);
  const previewScope = JSON.stringify([runId, taskId]);
  const resetScope = useRef(previewScope);
  useEffect(() => {
    if (resetScope.current === previewScope) return;
    resetScope.current = previewScope;
    cancelLocation();
    setSnapshot(null);
    setContent(null);
    setSnapshotError('');
    setFileError('');
    setUpdated('');
    setFileNotice('');
  }, [previewScope, cancelLocation]);
  useEffect(() => {
    if (!fileTarget || fileTarget.taskId !== taskId || handledTarget.current === fileTarget.requestId) return;
    handledTarget.current = fileTarget.requestId;
    saveReadingCheckpoint(client, selectionKey + ':target', { requestId: fileTarget.requestId });
    chooseFile(fileTarget.path, fileTarget.anchor);
    setFilter('');
    setView('page');
    setFileNotice('');
    setRefresh((value) => value + 1);
  }, [fileTarget?.requestId, taskId, runId, chooseFile]);
  /**
   * 将标题或行号锚点解析为服务端分页偏移。扫描可能分批返回 cursor，只有当前定位身份
   * 的结果可改变页面；文件变化时保留明确提示，要求重新打开链接。
   * EN: Resolve heading/line anchors to server byte pages. Continue batched scans via cursor; only current location identity may change pages. File changes require reopening the link rather than guessing its new position.
   */
  useEffect(() => {
    if (!pendingAnchor) return;
    if (locationScope.current && locationScope.current !== readScope) {
      cancelLocation();
      setFileNotice('文件已变化，请重新打开链接定位。');
      return;
    }
    if (!locationKey || completedLocation.current === locationKey) return;
    const key = locationKey;
    locationScope.current = readScope;
    const controller = new AbortController();
    locationRequest.current = controller;
    const active = () => locationRequest.current === controller && !controller.signal.aborted;
    setLocationStatus({ key, busy: true });
    const query = new URLSearchParams({
      path: selected,
      anchor: pendingAnchor.anchor,
      encoding: position.encoding,
    });
    if (position.version) query.set('version', position.version);
    if (locationCursor) query.set('cursor', locationCursor);
    void api<FileLocation>(
      `/runs/${runId}/tasks/${taskId}/preview/locate?` + query,
      undefined,
      undefined,
      controller.signal,
    )
      .then((next) => {
        if (!active()) return;
        setFileNotice('');
        completedLocation.current = key;
        setLocation({ ...next, scope: readScope, requestId: pendingAnchor.requestId });
        let notice: string;
        if (next.status === 'found' && next.offset !== undefined) {
          setReadPosition({
            ...position,
            offset: next.offset,
            history:
              position.offset === next.offset
                ? position.history
                : [...position.history, position.offset].slice(-128),
            version: next.version,
          });
          setView(next.anchor ? 'page' : 'source');
          notice = next.anchor
            ? '已定位标题。'
            : `已定位第 ${next.line}${next.endLine !== next.line ? `–${next.endLine}` : ''} 行。`;
        } else if (next.status === 'missing') notice = '链接目标未找到：' + pendingAnchor.anchor;
        else notice = `已扫描 ${formatFileBytes(next.scannedUntil)}，可继续定位。`;
        setLocationStatus({ key, busy: false, notice });
      })
      .catch((issue) => {
        if (!active()) return;
        setFileNotice('');
        completedLocation.current = key;
        setLocation(null);
        setLocationStatus({
          key,
          busy: false,
          notice:
            issue instanceof ApiError && issue.code === 'FILE_CHANGED'
              ? '文件已变化，请重新打开链接定位。'
              : `链接定位失败：${issue instanceof Error ? issue.message : '请重试'}`,
        });
      })
      .finally(() => {
        if (active()) locationRequest.current = null;
      });
    return () => {
      controller.abort();
      if (locationRequest.current === controller) {
        locationRequest.current = null;
        setLocationStatus((old) => (old?.key === key ? { ...old, busy: false } : old));
      }
    };
  }, [locationKey, readScope, cancelLocation]);
  /**
   * 目录快照按任务轮询；自动模式使用完成后定时，避免慢读取叠加并发请求。
   * EN: Poll directory snapshots per task and schedule after completion to avoid overlapping slow reads.
   */
  useEffect(() => {
    if (!taskId) return;
    const controller = new AbortController();
    let disposed = false,
      timer: ReturnType<typeof setTimeout>;
    /**
     * 读取当前任务目录快照，仅在有效代次回写；保留相同快照对象、首次选择合适入口，并在完成后定时轮询以避免请求重叠。
     * EN: Reads the task directory snapshot and publishes only for the live generation. It retains equal snapshot objects, chooses an initial entry, and schedules polling after completion to prevent overlap.
     */
    const poll = async () => {
      try {
        const next = await api<PreviewSnapshot>(
          `/runs/${runId}/tasks/${taskId}/preview${selectedRef.current ? '?path=' + encodeURIComponent(selectedRef.current) : ''}`,
          undefined,
          undefined,
          controller.signal,
        );
        if (disposed) return;
        setSnapshot((old) =>
          old?.runId === runId &&
          old.taskId === taskId &&
          old.revision === next.revision &&
          old.renderBase === next.renderBase &&
          old.workspace === next.workspace &&
          old.baseline === next.baseline &&
          old.truncated === next.truncated
            ? old
            : { ...next, runId },
        );
        setFilesByTask((old) => {
          if (old[taskId]) return old;
          const first =
            next.files.find((f) => f.change !== 'D' && /(?:dist|build|out)\/index\.html?$/.test(f.path)) ||
            next.files.find((f) => f.change !== 'D' && /(^|\/)index\.html?$/.test(f.path)) ||
            next.files.find((f) => f.change !== 'D' && /\.(html?|md|markdown)$/i.test(f.path)) ||
            next.files[0];
          return { ...old, [taskId]: first?.path || '' };
        });
        const name = selectedRef.current;
        if (name && !next.files.some((file) => file.path === name)) await readEntry(next, name);
        if (disposed) return;
        setUpdated(new Date().toLocaleTimeString('zh-CN', { hour12: false }));
        setSnapshotError('');
      } catch (e) {
        if (!disposed) setSnapshotError((e as Error).message);
      } finally {
        if (!disposed && auto) timer = setTimeout(poll, 1500);
      }
    };
    void poll();
    return () => {
      disposed = true;
      controller.abort();
      clearTimeout(timer);
    };
  }, [runId, taskId, auto, refresh, readEntry]);
  /**
   * 正文读取只依赖完整 readKey 和手动刷新计数。新页先丢弃不匹配正文；自动模式最多
   * 尝试三次且不并发。FILE_CHANGED 使旧检查点失效，并从第一页重新取得新版本。
   * EN: Read bodies by complete readKey and manual refresh sequence. Discard mismatches first; automatic mode tries at most three times serially. FILE_CHANGED invalidates old checkpoints and rereads version from page one.
   */
  useEffect(() => {
    setContent((old) =>
      old?.selectionContext === context &&
      old.requestedOffset === position.offset &&
      old.requestedEncoding === position.encoding
        ? old
        : null,
    );
    setFileError('');
    setFileRetryCount(0);
    setFileRetryPending(false);
    setLoading(false);
    if (!selected || !current?.workspace || !selectedEntry) {
      setContent(null);
      return;
    }
    const controller = new AbortController();
    let disposed = false,
      attempts = 0,
      inFlight = false,
      failed = false,
      timer: ReturnType<typeof setTimeout> | undefined;
    /**
     * 停止尚未执行的正文重试计时并清除界面等待标志；当前请求的取消由所属控制器负责。
     * EN: Stops a queued body-retry timer and clears its waiting indicator; the owning controller cancels any active request.
     */
    const cancel = () => {
      clearTimeout(timer);
      timer = undefined;
      if (!disposed) setFileRetryPending(false);
    };
    /**
     * 仅在自动模式、上次失败且未达三次尝试上限时延迟重试；已有计时器或请求时跳过，避免并发。
     * EN: Schedules a delayed retry only in automatic mode after failure and below the three-attempt cap; skips an existing timer or request to prevent concurrency.
     */
    const resume = () => {
      if (disposed || !autoRef.current || timer || inFlight || !failed || attempts >= 3) return;
      setFileRetryPending(true);
      timer = setTimeout(() => {
        timer = undefined;
        if (disposed || !autoRef.current) return;
        setFileRetryPending(false);
        void read();
      }, 1000);
    };
    /**
     * 读取选中文件的指定版本、编码和偏移页；旧代次不回写，FILE_CHANGED清除检查点并回到第一页，其他失败按策略重试。
     * EN: Reads the selected file page by version, encoding, and offset. Obsolete generations do not publish; FILE_CHANGED clears its checkpoint and restarts at page one, while other failures use the retry policy.
     */
    const read = async () => {
      if (disposed || inFlight) return;
      inFlight = true;
      failed = false;
      attempts++;
      setFileRetryCount(attempts - 1);
      setLoading(true);
      try {
        const result = await api<PreviewFile>(
          `/runs/${runId}/tasks/${taskId}/preview/file?` +
            new URLSearchParams({
              path: selected,
              offset: String(position.offset),
              limit: String(pageLimit),
              encoding: position.encoding,
              ...(position.version ? { version: position.version } : {}),
            }),
          undefined,
          undefined,
          controller.signal,
        );
        if (!disposed) {
          setContent({
            ...result,
            context: readKey,
            selectionContext: context,
            requestedOffset: position.offset,
            requestedEncoding: position.encoding,
          });
          setFileError('');
        }
      } catch (e) {
        if (!disposed) {
          if (e instanceof ApiError && e.code === 'FILE_CHANGED') {
            cancelLocation();
            forgetReadingCheckpoint(client, checkpointKey);
            setReadPosition({ ...position, offset: 0, history: [], version: undefined });
            setContent(null);
            setFileNotice('文件已更新，已回到开头重新读取。');
            setRefresh((n) => n + 1);
            return;
          }
          failed = true;
          setFileError((e as Error).message);
        }
      } finally {
        inFlight = false;
        if (!disposed) {
          setLoading(false);
          resume();
        }
      }
    };
    const controls = { cancel, resume };
    fileRetries.current = controls;
    void read();
    return () => {
      disposed = true;
      controller.abort();
      cancel();
      if (fileRetries.current === controls) fileRetries.current = null;
    };
  }, [readKey, refresh]);
  useEffect(() => {
    if (auto) fileRetries.current?.resume();
    else fileRetries.current?.cancel();
  }, [auto]);
  const pickerFiles =
    selectedEntry && !listedEntry
      ? [selectedEntry, ...(current?.files || [])].slice(0, 1500)
      : current?.files || [];
  const visible = pickerFiles.filter((f) => f.path.toLowerCase().includes(filter.toLowerCase()));
  const selectedIndex = visible.findIndex((file) => file.path === selected);
  /**
   * 目录、文件、请求页和编码全部吻合才显示正文，避免短暂展示上一个选择的内容。
   * EN: Show a body only when directory, file, requested page, and encoding all match, avoiding a flash of the prior selection.
   */
  const selectedFile =
    selectedEntry &&
    content?.selectionContext === context &&
    content.path === selected &&
    content.requestedOffset === position.offset &&
    content.requestedEncoding === position.encoding
      ? content
      : null;
  useEffect(() => {
    if (selectedEntry && selectedFile && !loading)
      saveReadingCheckpoint(client, checkpointKey, {
        revision: selectedVersion,
        offset: position.offset,
        history: position.history.slice(-128),
        encoding: position.encoding,
        version: selectedFile.page?.version || position.version,
        view,
      });
  }, [
    client,
    checkpointKey,
    selectedVersion,
    selectedFile,
    loading,
    position.offset,
    position.encoding,
    view,
  ]);
  const scroll = useReadingScroll(
    client,
    JSON.stringify([
      checkpointKey,
      selectedVersion,
      selectedFile?.page?.version,
      view,
      position.offset,
      position.encoding,
      'scroll',
    ]),
    !!selectedFile && !loading,
  );
  /**
   * 高亮位置必须与当前正文页的 scope、版本及偏移一致，否则不复用旧定位结果。
   * EN: Reuse a highlight only for the current page scope, version, and offset.
   */
  const located =
    location?.status === 'found' &&
    location.scope === readScope &&
    location.version === selectedFile?.page?.version &&
    location.offset === selectedFile?.page?.offset
      ? location
      : null;
  /**
   * 构建源码正文视图，传入行定位和由文件版本、分页版本及视图组成的阅读键，隔离不同正文的阅读位置。
   * EN: Builds the source view with line location and a reading key including file revision, page revision, and view, isolating reading positions for distinct content.
   */
  const sourceText = (text: string) => (
    <SourceText
      text={text}
      line={!located?.anchor ? located?.line : undefined}
      endLine={located?.endLine}
      requestId={located?.requestId}
      checkpointKey={JSON.stringify([
        checkpointKey,
        selectedVersion,
        selectedFile?.page?.version,
        view,
        position.offset,
        position.encoding,
      ])}
    />
  );
  const resourceUrl =
    selectedFile?.resourceUrl ||
    (current?.renderBase && selected
      ? current.renderBase + selected.split('/').map(encodeURIComponent).join('/')
      : '');
  const markdownBase = current?.renderBase
    ? current.renderBase +
      selected.split('/').slice(0, -1).map(encodeURIComponent).join('/') +
      (selected.includes('/') ? '/' : '')
    : null;
  /**
   * 超过 8 MiB 的 HTML 需要本次文件版本的显式许可，许可不会跨版本或跨文件继承。
   * EN: HTML above 8 MiB requires permission for this specific file version, never inherited across files or versions.
   */
  const htmlPermissionKey = JSON.stringify([context, selectedVersion, selectedFile?.page?.version]);
  const htmlBytes = Math.max(selectedEntry?.size || 0, selectedFile?.page?.totalBytes || 0);
  const largeHtmlBlocked =
    selectedFile?.kind === 'html' && htmlBytes > 8 * 1024 * 1024 && htmlPermission !== htmlPermissionKey;
  const liveMessages = messages.filter((m) => m.sessionId === agent?.sessionId && m.role !== 'tool');
  const agentOperations = operations
    .filter((o) => o.taskId === taskId)
    .slice(-30)
    .reverse();
  const agentArtifacts = artifacts.filter((artifact) => artifact.taskId === taskId);
  const taskError =
    task?.status === 'FAILED' && task.result && typeof task.result === 'object' && 'error' in task.result
      ? typeof task.result.error === 'string'
        ? task.result.error
        : ''
      : '';
  return (
    <aside
      ref={embedded ? undefined : panel}
      className={'preview-panel' + (embedded ? ' preview-embedded' : wide ? ' preview-expanded' : '')}
      aria-label="代理工作预览"
      data-leaving={!present || undefined}
      inert={!present}
    >
      {!embedded && (
        <header className="preview-heading">
          <div>
            <span className="preview-glyph">
              <Icon name="panel" size={19} />
            </span>
            <strong>预览</strong>
            <span className="preview-label">{tasks.length} 个代理</span>
          </div>
          <div>
            <button
              className="icon-button"
              onClick={() => setWide(!wide)}
              aria-label={wide ? '收起预览' : '展开预览'}
            >
              <Icon name={wide ? 'collapse' : 'expand'} size={17} />
            </button>
            <button
              className="icon-button"
              onClick={() => {
                surfaceRoot?.current
                  ?.querySelector<HTMLElement>('.preview-toggle')
                  ?.focus({ preventScroll: true });
                close();
              }}
              aria-label="关闭预览"
            >
              <Icon name="close" size={18} />
            </button>
          </div>
        </header>
      )}
      <div className="preview-agent-picker">
        <label htmlFor={surface + '-preview-agent'}>代理</label>
        <select
          id={surface + '-preview-agent'}
          value={taskId}
          onChange={(e) => {
            cancelLocation();
            selectTask(e.target.value);
          }}
        >
          {tasks.map((t) => (
            <option key={t.id} value={t.id}>
              {'　'.repeat(t.depth)}
              {t.spec.role === 'coordinator' ? '总代理' : t.spec.title} · {labels[t.status]}
            </option>
          ))}
        </select>
        <span className={'status-dot ' + (task?.status.toLowerCase() || '')} />
      </div>
      <div className="preview-agent-info">
        <span>{agent?.providerBinding.model || task?.spec.providerId}</span>
        <strong>{labels[task?.status || '']}</strong>
      </div>
      <details className="preview-selection-info">
        <summary>当前代理与文件完整信息</summary>
        <dl>
          <div>
            <dt>任务</dt>
            <dd>{task?.spec.title || '尚无任务'}</dd>
          </div>
          <div>
            <dt>模型</dt>
            <dd>{agent?.providerBinding.model || '尚未读取模型绑定'}</dd>
          </div>
          <div>
            <dt>文件</dt>
            <dd>{selected || '尚未选择文件'}</dd>
          </div>
        </dl>
      </details>
      <SegmentedTabs
        className="preview-tabs"
        label="预览视图"
        value={view}
        items={(
          [
            ['page', '文档'],
            ['source', '源码'],
            ['diff', '变更'],
            ['activity', '动态'],
          ] as const
        ).map(([id, label]) => ({
          id,
          label: (
            <>
              <Icon name={{ page: 'panel', source: 'file', diff: 'code', activity: 'tree' }[id]} size={14} />
              {label}
              {id === 'diff' && (
                <small>{current ? current.files.filter((f) => f.change).length : '未知'}</small>
              )}
            </>
          ),
        }))}
        onChange={(key) => {
          cancelLocation();
          if (key === 'diff' && position.offset > 0) moveTo(0, []);
          setView(key);
        }}
      />
      <div className="preview-tools">
        <label>
          <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
          自动更新
        </label>
        <span className="preview-timestamp">
          {loading && selectedFile ? '正在更新当前文件…' : updated ? `${updated} 已同步` : '正在连接…'}
        </span>
        <button onClick={refreshPreview} aria-label="刷新预览">
          <Icon name="refresh" size={16} />
        </button>
      </div>
      {snapshotError && (
        <ErrorBlock
          structured
          title="读取问题"
          detail={
            <>
              <span role="region" aria-label="工作区同步失败详情" ref={observeReadingOverflow}>
                工作区同步失败：{snapshotError}
              </span>
            </>
          }
          actions={
            <>
              <button className="quiet-button" onClick={refreshPreview}>
                重试
              </button>
            </>
          }
          announcement="alert"
        />
      )}
      {fileError && (
        <ErrorBlock
          structured
          title="读取问题"
          detail={
            <>
              <span role="region" aria-label="预览文件读取失败详情" ref={observeReadingOverflow}>
                文件读取失败：{fileError}
                <small>
                  {fileRetryPending && auto
                    ? `将自动重试（${fileRetryCount + 1}/2）…`
                    : loading
                      ? `正在重试（${fileRetryCount}/2）…`
                      : fileRetryCount >= 2
                        ? '自动重试 2 次仍未成功，请手动重试。'
                        : '自动更新已关闭，请手动重试。'}
                </small>
              </span>
            </>
          }
          actions={
            <>
              <button className="quiet-button" disabled={loading} onClick={refreshPreview}>
                重试
              </button>
            </>
          }
          announcement="alert"
        />
      )}
      {locating && <p className="preview-format-note">正在定位链接…</p>}
      {location?.status === 'continue' && location.scope === readScope && (
        <div className="preview-format-note">
          <button
            className="secondary"
            disabled={locating}
            onClick={() => setLocationCursor(location.cursor || '')}
          >
            继续定位
          </button>
        </div>
      )}
      {readingNotice && <Notice title={<>{readingNotice}</>} role="status" />}
      {view === 'page' && selectedFile?.kind === 'html' && resourceIssueCount > 0 && (
        <Notice
          tone="warning"
          collapsible
          title="页面资源加载不完整，部分内容可能无法显示或交互。"
          actions={
            <button className="quiet-button" disabled={loading} onClick={refreshPreview}>
              刷新页面
            </button>
          }
        >
          <ReadingRegion label="页面资源加载问题详情">
            {resourceIssues.map((issue, index) => (
              <small key={issue.path || index}>
                {issue.path || '受限资源路径'}：{resourceReasons[issue.reason]}
              </small>
            ))}
            {resourceIssueCount > resourceIssues.length && (
              <small>另有 {resourceIssueCount - resourceIssues.length} 项资源未加载。</small>
            )}
            <small>修复本地文件后可刷新页面；开启自动更新时会检查文件变化。</small>
          </ReadingRegion>
        </Notice>
      )}
      {view === 'activity' ? (
        <MotionContent className="preview-activity" motionKey={`${taskId}:activity:${wide}`}>
          <h3>{task?.spec.title}</h3>
          <p className="preview-objective">{task?.spec.objective}</p>
          {task?.waitReason && <div className="preview-wait">等待原因：{task.waitReason}</div>}
          {taskError && (
            <div className="preview-task-error" role="alert">
              <strong>执行失败</strong>
              <p>{taskError}</p>
            </div>
          )}
          {streaming[taskId] && (
            <article className="preview-stream">
              <small>
                <i />
                正在生成
              </small>
              <p>{streaming[taskId]}</p>
            </article>
          )}
          <h4>
            会话记录{' '}
            <span>
              {liveMessages.length > 12
                ? `最近 12 / 已读 ${liveMessages.length} 条`
                : `${liveMessages.length} 条已读记录`}
            </span>
          </h4>
          {liveMessages
            .slice(-12)
            .reverse()
            .map((m) => (
              <article key={m.id}>
                <small>
                  {m.role === 'user' ? '用户 / 交接' : '代理'} · #{m.ordinal}
                </small>
                <p>{m.text || m.calls?.map((c) => c.name).join(' · ')}</p>
              </article>
            ))}
          {!liveMessages.length && <p className="preview-muted">此代理还没有会话记录。</p>}
          <h4>
            工具操作 <span>最近 {agentOperations.length} 条 · 最多 30 条</span>
          </h4>
          {agentOperations.map((o) => (
            <details key={o.id}>
              <summary>
                <code>{o.name}</code>
                <span className={'op-status ' + o.status.toLowerCase()}>{o.status}</span>
              </summary>
              <pre role="region" aria-label={`${o.name} 操作完整输入与结果`}>
                {JSON.stringify({ arguments: o.args, result: o.result, error: o.error }, null, 2)}
              </pre>
            </details>
          ))}
          {!agentOperations.length && <p className="preview-muted">当前代理尚无已读工具操作。</p>}
          <h4>
            产物 <span>当前代理 {agentArtifacts.length} 项</span>
          </h4>
          {agentArtifacts.map((a) => (
            <div className="preview-artifact" key={a.id}>
              <span>
                <Icon name="file" size={15} /> {a.name}
              </span>
              <small>
                v{a.version} · {a.verified ? '已核验' : '待核验'}
              </small>
            </div>
          ))}
          {!agentArtifacts.length && <p className="preview-muted">当前代理尚无已读产物。</p>}
        </MotionContent>
      ) : (
        <>
          <div className="preview-file-bar">
            <label className="preview-file-search">
              <Icon name="search" size={14} />
              <input
                ref={filterInput}
                aria-label="筛选预览文件"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="搜索文件…"
              />
            </label>
            <select
              aria-label="预览文件"
              value={visible.some((f) => f.path === selected) ? selected : ''}
              onChange={(e) => chooseFile(e.target.value)}
            >
              <option value="" disabled>
                {visible.length ? '选择文件' : '暂无文件'}
              </option>
              {visible.map((f) => (
                <option key={f.path} value={f.path}>
                  {f.change ? f.change + ' · ' : ''}
                  {f.path}
                </option>
              ))}
            </select>
            <div className="preview-file-step">
              <button
                aria-label="上一个文件"
                disabled={selectedIndex <= 0}
                onClick={() => chooseFile(visible[selectedIndex - 1].path)}
              >
                <Icon name="chevron" size={13} />
              </button>
              <button
                aria-label="下一个文件"
                disabled={selectedIndex < 0 || selectedIndex >= visible.length - 1}
                onClick={() => chooseFile(visible[selectedIndex + 1].path)}
              >
                <Icon name="chevron" size={13} />
              </button>
            </div>
          </div>
          {filter.trim() && !visible.length && (
            <EmptyState
              title={<>没有匹配的文件。{selected ? '当前文件预览仍保留。' : ''}</>}
              action={
                <>
                  <button
                    className="text-button"
                    onClick={() => {
                      setFilter('');
                      filterInput.current?.focus();
                    }}
                  >
                    清除筛选
                  </button>
                </>
              }
            />
          )}
          {selectedEntry && (
            <div className="preview-file-meta">
              <span title={selected}>
                <Icon name="file" size={13} />
                <code>{selected}</code>
              </span>
              <small>{formatFileBytes(selectedEntry.size)}</small>
              {(!selectedFile || selectedFile.text !== null) && (
                <select
                  aria-label="预览文本编码"
                  value={position.encoding}
                  disabled={loading}
                  onChange={(event) => {
                    cancelLocation();
                    setReadPosition({
                      ...position,
                      encoding: event.target.value as TextFileEncoding,
                      offset: 0,
                      history: [],
                      version: undefined,
                    });
                    setFileNotice('');
                  }}
                >
                  {textFileEncodings.map((name) => (
                    <option key={name} value={name}>
                      {name === 'auto'
                        ? selectedFile?.encoding
                          ? `自动 · ${selectedFile.encoding.toUpperCase()}`
                          : '自动'
                        : name.toUpperCase()}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}
          {current?.truncated && (
            <p className="preview-limit">文件列表最多展示 1,500 项；部分目录或文件不可读取。</p>
          )}
          {selectedEntry?.renderTruncated && (
            <p className="preview-limit">页面引用的本地资源超过 1,500 项，部分资源更新需手动刷新。</p>
          )}
          {view !== 'diff' &&
            selectedFile?.page?.paged &&
            !(view === 'page' && selectedFile.kind === 'html' && !largeHtmlBlocked) && (
              <FilePageControls
                page={selectedFile.page}
                loading={loading}
                hasPrevious={position.offset > 0}
                previous={() => moveTo(position.history.at(-1) ?? 0, position.history.slice(0, -1))}
                next={() => selectedFile.page?.nextOffset !== null && moveTo(selectedFile.page!.nextOffset!)}
                jump={moveTo}
                restart={() => moveTo(0, [])}
              />
            )}
          {selectedFile?.page?.paged && view === 'page' && selectedFile.kind === 'markdown' && (
            <div className="preview-format-note">
              仅渲染当前页片段。跨页代码块、表格或公式可能不完整。
              <button
                className="quiet-button"
                onClick={() => {
                  cancelLocation();
                  setView('source');
                }}
              >
                查看源码
              </button>
            </div>
          )}
          <MotionContent
            className="preview-canvas"
            elementRef={scroll.ref}
            onScroll={scroll.onScroll}
            motionKey={`${taskId}:${view}:${wide}:${position.offset}:${position.encoding}`}
          >
            {!current?.workspace ? (
              <PreviewEmpty
                title="代理工作区尚未就绪"
                text="代理开始执行后，将在这里展示其文件、差异和页面。现在可查看“代理动态”。"
              />
            ) : !selected ? (
              <PreviewEmpty
                title="等待第一个文件"
                text="代理创建文件后会自动显示，也可以切换到其他代理查看进展。"
              />
            ) : !selectedEntry ? (
              currentUnlistedEntry?.error ? (
                <PreviewEmpty title="无法读取所选文件" text={currentUnlistedEntry.error} />
              ) : (
                <div className="preview-loading">正在核对文件…</div>
              )
            ) : loading && !selectedFile ? (
              <div className="preview-loading">正在读取文件…</div>
            ) : selectedFile ? (
              view === 'diff' ? (
                <div className="preview-diff">
                  {selectedFile.diff ? (
                    <pre>
                      {selectedFile.diff.split('\n').map((line, i) => (
                        <div
                          key={i}
                          className={
                            line.startsWith('+')
                              ? 'addition'
                              : line.startsWith('-')
                                ? 'deletion'
                                : line.startsWith('@@')
                                  ? 'hunk'
                                  : ''
                          }
                        >
                          <span>{line || ' '}</span>
                        </div>
                      ))}
                    </pre>
                  ) : (
                    <PreviewEmpty
                      title={selectedFile.diffTruncated ? '大文件差异未完整生成' : '此文件没有文本差异'}
                      text={
                        selectedFile.diffTruncated
                          ? '可通过源码分页检查文件，或在项目目录中查看完整差异。'
                          : selectedFile.kind === 'image' || selectedFile.kind === 'binary'
                            ? '二进制文件请通过文档视图检查。'
                            : '文件与任务基线一致。'
                      }
                    />
                  )}
                  {selectedFile.diffTruncated && (
                    <p className="preview-limit">
                      {selectedFile.diff
                        ? '仅显示部分差异，最多 1 MiB 或 12,000 行。可通过源码分页继续查看文件。'
                        : '大文件跳过自动生成完整差异，以保持预览可用。'}
                    </p>
                  )}
                </div>
              ) : view === 'source' ? (
                selectedFile.text !== null ? (
                  sourceText(selectedFile.text)
                ) : (
                  <PreviewEmpty
                    title={selectedFile.deleted ? '文件已删除' : '二进制文件'}
                    text="切换到变更或文档视图查看。"
                  />
                )
              ) : selectedFile.deleted ? (
                <PreviewEmpty title="文件已删除" text="切换到“变更”查看删除内容。" />
              ) : selectedFile.kind === 'html' && largeHtmlBlocked ? (
                <>
                  <div className="preview-format-note">
                    此 HTML 为 {formatFileBytes(htmlBytes)}，默认按片段显示源码。加载页面会读取整份文档。
                    <button
                      className="quiet-button"
                      onClick={() => {
                        cancelLocation();
                        setHtmlPermission(htmlPermissionKey);
                      }}
                    >
                      加载页面
                    </button>
                  </div>
                  {sourceText(selectedFile.text || '')}
                </>
              ) : selectedFile.kind === 'html' ? (
                <div className={'preview-page ' + viewport}>
                  {/(?:src|href)\s*=\s*["'][^"']+\.(?:tsx?|jsx)(?:\?[^"']*)?["']/i.test(
                    selectedFile.text || '',
                  ) && (
                    <div className="preview-format-note">
                      此入口引用未编译的源码。请先构建项目，再选择 dist、build 或 out 中的 HTML 入口。
                    </div>
                  )}
                  <div className="preview-address">
                    <span title={selected}>◉ {selected}</span>
                    <div>
                      <button
                        className={viewport === 'desktop' ? 'active' : ''}
                        aria-pressed={viewport === 'desktop'}
                        onClick={() => setViewport('desktop')}
                      >
                        桌面
                      </button>
                      <button
                        className={viewport === 'mobile' ? 'active' : ''}
                        aria-pressed={viewport === 'mobile'}
                        onClick={() => setViewport('mobile')}
                      >
                        手机
                      </button>
                    </div>
                  </div>
                  <iframe
                    title={`${task?.spec.title} · ${selected}`}
                    sandbox="allow-scripts"
                    referrerPolicy="no-referrer"
                    key={JSON.stringify([
                      runId,
                      taskId,
                      selected,
                      selectedFile.hash,
                      selectedFile.renderUrl || resourceUrl,
                      selectedEntry?.renderRevision || 0,
                      refresh,
                    ])}
                    src={selectedFile.renderUrl || resourceUrl}
                  />
                </div>
              ) : selectedFile.kind === 'markdown' ? (
                <MarkdownDocument
                  className="preview-markdown"
                  text={selectedFile.text || ''}
                  sourcePath={selected}
                  resourceBase={markdownBase}
                  anchor={located?.anchor}
                  anchorRequestId={located?.requestId}
                  anchorHeadingLine={located?.anchor ? 1 : undefined}
                  onAnchorMissing={notifyAnchorMissing}
                  onLocalLink={followLocalLink}
                />
              ) : selectedFile.kind === 'image' ? (
                <div className="preview-image">
                  <img
                    src={
                      resourceUrl +
                      (resourceUrl.includes('?') ? '&' : '?') +
                      'v=' +
                      encodeURIComponent(selectedFile.hash || String(selectedEntry?.modifiedAt || ''))
                    }
                    alt={selected}
                  />
                </div>
              ) : (
                <>
                  <div className="preview-format-note">
                    {selectedFile.kind === 'binary'
                      ? '此格式支持文件查看，暂不提供渲染。'
                      : '此文件以源代码显示；选择 HTML、Markdown 或图片可查看渲染结果。'}
                  </div>
                  {sourceText(selectedFile.text || '')}
                </>
              )
            ) : (
              <PreviewEmpty
                title="无法读取当前文件"
                text={
                  loading || fileRetryPending
                    ? '文件可能正在被写入，正在尝试重新读取。'
                    : '请点击上方“重试”或选择其他文件。'
                }
              />
            )}
          </MotionContent>
        </>
      )}
      <footer className="preview-footer">
        <span title={current?.workspace || ''}>
          {current?.workspace ? '⌑ ' + current.workspace : '独立工作区'}
        </span>
        <small>{current?.baseline ? '基线 ' + current.baseline.slice(0, 8) : '任务文件'}</small>
      </footer>
    </aside>
  );
}
/**
 * 统一展示预览空状态的文件图标、标题和说明，不发起文件读取。
 * EN: Renders a consistent preview empty state with file icon, title, and explanation without initiating a file read.
 */
function PreviewEmpty({ title, text }: { title: string; text: string }) {
  return <EmptyState title={title} description={text} art="delivery" />;
}
