import React, { Activity, useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import './motion.css';
import {
  localSurface,
  surfaceLocation,
  createSurfaceClient,
  defaultSurfaceClient,
  type SurfaceClient,
} from './api';
import { SurfaceClientContext, SurfaceRootContext } from './SurfaceClientContext';
import { canFocus, SurfaceModals, useSurfaceModals } from './SurfaceModals';
import { WorkbenchCache } from './WorkbenchCache';
import { ConversationHistoryState } from './ConversationHistoryState';
import { TaskNotifications } from './TaskNotifications';
import { markStartupStage } from './StartupDiagnostics';
import { loadStartupPreferences } from './StartupPreferences';
import { Workspace } from './Workspace';

/**
 * 为一个入口提供固定客户端和 DOM 根引用。隐藏入口保留 React 状态并设为 inert，
 * Activity 负责停用其 effect；恢复时仍使用原客户端、草稿缓存和消息阅读状态。
 * EN: Provide fixed client/DOM root per surface. Hidden surface retains state/inert; Activity disables effects. Resume with original client/cache/reading state.
 */
function SurfaceEntry({
  client,
  active,
  focusOnSwitch,
  sessionReady,
  changeSurface,
  registerCache,
  registerSession,
  notificationTarget,
}: {
  client: SurfaceClient;
  active: boolean;
  focusOnSwitch: boolean;
  sessionReady: boolean;
  changeSurface: (surface: 'native' | 'terminal') => void;
  registerCache: (
    surface: 'native' | 'terminal',
    cache: WorkbenchCache,
    reading: ConversationHistoryState,
  ) => void;
  registerSession: (surface: 'native' | 'terminal') => void;
  notificationTarget?: { taskId: string; sequence: number };
}) {
  const root = useRef<HTMLDivElement>(null);
  const { stack, rememberFocus } = useSurfaceModals(root, active);
  React.useLayoutEffect(() => {
    if (!active || !focusOnSwitch || !root.current) return;
    // The startup switcher is replaced when the session becomes ready.
    const buttons = root.current.querySelectorAll<HTMLButtonElement>('.surface-trigger, .sidebar-toggle');
    Array.from(buttons).find(canFocus)?.focus({ preventScroll: true });
  }, [active, focusOnSwitch, sessionReady]);
  return (
    <div
      ref={root}
      data-workspace-surface={client.surface}
      data-surface-active={active}
      hidden={!active}
      inert={!active}
      onFocusCapture={(event) => rememberFocus(event.target)}
    >
      <SurfaceClientContext.Provider value={client}>
        <SurfaceRootContext.Provider value={root}>
          <SurfaceModals.Provider value={stack}>
            <Activity name={client.surface} mode={active ? 'visible' : 'hidden'}>
              <Workspace
                changeSurface={changeSurface}
                registerCache={registerCache}
                registerSession={registerSession}
                notificationTarget={notificationTarget}
              />
            </Activity>
          </SurfaceModals.Provider>
        </SurfaceRootContext.Provider>
      </SurfaceClientContext.Provider>
      <div data-surface-popups="" inert={!!stack.layers.length} />
    </div>
  );
}

/**
 * 管理两个入口的访问集合、客户端和资源生命周期。首次访问才挂载工作台，随后切换
 * 只改变可见性；最终卸载时才停止所有缓存与阅读状态。桌面通知会先切换入口再传递定位目标。
 * EN: Own visited surfaces, clients, and resource lifecycle. Mount on first visit; later switch visibility only. Final unmount stops caches/reading state. Desktop notification switches surface before delivering navigation target.
 */
function SurfaceWorkspaces() {
  /**
   * 每个入口创建独立客户端；已访问入口保持挂载以保留草稿和页面状态。
   * EN: Create independent clients per surface and keep visited workspaces mounted for draft/page retention.
   */
  const [current, setCurrent] = useState({ surface: localSurface, focusOnSwitch: false });
  const [visited, setVisited] = useState(() => new Set([localSurface]));
  const [notificationTarget, setNotificationTarget] = useState<{
    surface: 'native' | 'terminal';
    taskId: string;
    sequence: number;
  }>();
  const [clients] = useState(() => ({
    native: localSurface === 'native' ? defaultSurfaceClient : createSurfaceClient('native'),
    terminal: localSurface === 'terminal' ? defaultSurfaceClient : createSurfaceClient('terminal'),
  }));
  const caches = useRef(new Map<'native' | 'terminal', WorkbenchCache>());
  const histories = useRef(new Map<'native' | 'terminal', ConversationHistoryState>());
  const [sessions, setSessions] = useState(() => new Set<'native' | 'terminal'>());
  const registerSession = useCallback((surface: 'native' | 'terminal') => {
    setSessions((old) => (old.has(surface) ? old : new Set([...old, surface])));
  }, []);
  const registerCache = useCallback(
    (surface: 'native' | 'terminal', cache: WorkbenchCache, reading: ConversationHistoryState) => {
      caches.current.set(surface, cache);
      histories.current.set(surface, reading);
    },
    [],
  );
  useEffect(
    () => () => {
      for (const cache of caches.current.values()) cache.stop();
      for (const reading of histories.current.values()) reading.stop();
    },
    [],
  );
  const changeSurface = useCallback((surface: 'native' | 'terminal', focusOnSwitch = false) => {
    /**
     * 同步地址栏以支持历史导航，再激活对应工作台。
     * EN: Synchronize address bar for history navigation before activating the target workspace.
     */
    history.replaceState(null, '', surfaceLocation(surface));
    setVisited((old) => new Set([...old, surface]));
    setCurrent({ surface, focusOnSwitch });
  }, []);
  useEffect(
    () =>
      window.elysia?.onTaskNotification?.((value) => {
        if (
          !['native', 'terminal'].includes(value.surface) ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.taskId)
        )
          return;
        changeSurface(value.surface);
        setNotificationTarget((old) => ({ ...value, sequence: (old?.sequence || 0) + 1 }));
      }),
    [changeSurface],
  );
  useEffect(() => {
    /**
     * 从地址栏恢复原生或终端界面选择，用于浏览器历史变化后的入口一致性。
     * EN: Restore native or terminal surface selection from the URL to keep the entry view consistent with browser history.
     */
    const restore = () =>
      changeSurface(
        new URLSearchParams(location.search).get('surface') === 'terminal' ? 'terminal' : 'native',
      );
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, [changeSurface]);
  return (
    <>
      {(['native', 'terminal'] as const).map(
        (surface) =>
          visited.has(surface) && (
            <SurfaceEntry
              key={surface}
              client={clients[surface]}
              active={current.surface === surface}
              focusOnSwitch={current.focusOnSwitch}
              sessionReady={sessions.has(surface)}
              changeSurface={(target) => changeSurface(target, true)}
              registerCache={registerCache}
              registerSession={registerSession}
              notificationTarget={notificationTarget?.surface === surface ? notificationTarget : undefined}
            />
          ),
      )}
      {(['native', 'terminal'] as const).map((surface) => (
        <TaskNotifications
          key={'notifications:' + surface}
          client={clients[surface]}
          ready={sessions.size > 0}
        />
      ))}
    </>
  );
}
if (!window.elysia) markStartupStage('web-loaded');
void loadStartupPreferences();
createRoot(document.getElementById('root')!).render(<SurfaceWorkspaces />);
