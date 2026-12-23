import { SurfaceSwitcher } from './SurfaceSwitcher';
import { Icon } from './Icon';
import { WorkspaceHome } from './WorkspaceHome';
import { StartupTransition } from './StartupTransition';
import { contextPolicyLabel } from './ContextLabel';
import { useWorkspace } from './useWorkspace';
import type { WorkspaceProps } from './workspace-types';
import { WorkspaceSidebar } from './WorkspaceSidebar';
import { WorkspaceContent } from './WorkspaceContent';
import { WorkspaceDialogs } from './WorkspaceDialogs';

/**
 * 一个原生或终端入口的完整工作台。客户端由 Context 固定，导航、草稿、分页与流状态
 * 均属于该入口；外层 Activity 隐藏入口时保留 React 状态，读取 effect 会停止并在返回后恢复。
 * 服务端实体通过请求序号和导航 epoch 防止迟到覆盖，草稿则通过 WorkbenchCache 独立持久化。
 * EN: Own one native or terminal workbench under a Context-fixed client. Navigation/drafts/pages/streams stay surface-local. Activity retains hidden React state while effects stop and resume. Request sequence/navigation epoch reject late entity snapshots; WorkbenchCache persists drafts independently.
 */
export function Workspace(props: WorkspaceProps) {
  const workspace = useWorkspace(props);
  const {
    terminalSurface,
    ready,
    readIssues,
    retrying,
    busy,
    providerCatalog,
    sessionInitializing,
    providers,
    cache,
    draft,
    setDraft,
    homeModel,
    changeHomeModel,
    updateHomeModelReady,
    homeModelValid,
    profileSelectionKey,
    projectPreferences,
    terminalProfiles,
    terminalProfile,
    homeContext,
    homeContextValid,
    readSource,
    readIssue,
    project,
    setNavigationOpen,
    setModal,
    sidebarCollapsed,
    navigationDrawerOpen,
    connect,
    startConversation,
    switchSurface,
  } = workspace;
  const surfaceSwitcher = (
    <SurfaceSwitcher disabled={busy || sessionInitializing} switching={false} change={switchSurface} />
  );
  if (!ready)
    return (
      <StartupTransition>
        <div className="surface-loading-switcher">{surfaceSwitcher}</div>
        {readIssue && <p role="alert">{readIssue.message}</p>}
        {readIssue?.retryable && (
          <button
            className="secondary"
            aria-label="重试连接"
            disabled={retrying}
            aria-busy={retrying}
            onClick={() => void connect(true, readSource, readIssue.runId)}
          >
            <Icon name="refresh" size={16} />
            {retrying ? '正在重试…' : '重试连接'}
          </button>
        )}
        {readIssue && (
          <div className="auth-help">
            {readIssue.retryable ? (
              '确认本机服务正在运行后，再重试连接。'
            ) : (
              <>
                请双击 <code>Start-Elysia.vbs</code> 重新打开 Elysia。
                <br />
                重新启动服务可获取新的链接。
              </>
            )}
          </div>
        )}
      </StartupTransition>
    );
  /**
   * 首页输入器作为独立对话首页或项目工作台的自由输入区复用，草稿键仍按项目区分。
   * EN: Reuse home composer for chat home/project free input while keeping draft keys project-specific.
   */
  const workspaceHome = (
    <WorkspaceHome
      embedded={!!project && !terminalSurface}
      project={project}
      providers={providers}
      providerReadState={readIssues.configuration ? 'error' : providerCatalog ? 'ready' : 'loading'}
      modelChoice={homeModel}
      changeModel={changeHomeModel}
      modelReady={
        terminalSurface
          ? !!terminalProfile && (!project || !!projectPreferences)
          : !!project || homeModelValid
      }
      setModelReady={updateHomeModelReady}
      contextReady={!!project || homeContextValid}
      contextControl={
        <button
          type="button"
          className="context-meter"
          disabled={busy}
          onClick={() => setModal('new-context')}
          title={contextPolicyLabel(homeContext)}
        >
          窗口 {homeContext.mode === 'manual' ? '手动' : '托管'}
        </button>
      }
      draft={draft}
      setDraft={setDraft}
      busy={busy}
      openSettings={() => setModal('settings')}
      start={startConversation}
      terminal={terminalSurface}
      terminalProfiles={terminalProfiles}
      terminalProfileId={terminalProfile?.id}
      changeTerminalProfile={(id) => cache.set(profileSelectionKey, id)}
      openProject={() => setModal('project')}
    />
  );
  return (
    <div
      className={
        'app-shell' +
        (sidebarCollapsed ? ' sidebar-collapsed' : '') +
        (navigationDrawerOpen ? ' navigation-open' : '')
      }
    >
      {navigationDrawerOpen && (
        <div className="navigation-backdrop" onClick={() => setNavigationOpen(false)} aria-hidden="true" />
      )}
      <WorkspaceSidebar workspace={workspace} surfaceSwitcher={surfaceSwitcher} />
      <WorkspaceContent workspace={workspace} workspaceHome={workspaceHome} />
      <WorkspaceDialogs workspace={workspace} />
    </div>
  );
}
