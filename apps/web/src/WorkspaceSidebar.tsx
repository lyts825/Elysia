import { VERSION } from '../../../packages/contracts/src/index';
import { Icon } from './Icon';
import { SessionSidebar } from './SessionSidebar';
import { WorkbenchSaveStatus } from './WorkbenchPersistence';
import { runHistoryPageSize, runHistoryWindowLimit } from './HistoryWindow';
import type { WorkspaceModel } from './useWorkspace';

type Props = {
  workspace: Pick<
    WorkspaceModel,
    | 'localSurface'
    | 'terminalSurface'
    | 'modalOpen'
    | 'ready'
    | 'error'
    | 'readIssues'
    | 'busy'
    | 'projects'
    | 'spaces'
    | 'runs'
    | 'modal'
    | 'cacheState'
    | 'setTaskCenterState'
    | 'runListPage'
    | 'runListReadCoverage'
    | 'projectCounts'
    | 'runListQuery'
    | 'setRunListQuery'
    | 'runListBusy'
    | 'runListPosition'
    | 'runWindowCount'
    | 'cache'
    | 'spaceId'
    | 'projectId'
    | 'runId'
    | 'project'
    | 'narrowLayout'
    | 'navigationOpen'
    | 'setNavigationOpen'
    | 'setModal'
    | 'sidebarRef'
    | 'navigationDrawerOpen'
    | 'detailsOverlayOpen'
    | 'openPersistence'
    | 'navigate'
    | 'changeRunList'
    | 'selectRun'
    | 'newRun'
    | 'selectProject'
    | 'createConversation'
    | 'updateSession'
  >;
  surfaceSwitcher: React.ReactNode;
};

export function WorkspaceSidebar({ workspace, surfaceSwitcher }: Props) {
  const {
    localSurface,
    terminalSurface,
    modalOpen,
    ready,
    error,
    readIssues,
    busy,
    projects,
    spaces,
    runs,
    modal,
    cacheState,
    setTaskCenterState,
    runListPage,
    runListReadCoverage,
    projectCounts,
    runListQuery,
    setRunListQuery,
    runListBusy,
    runListPosition,
    runWindowCount,
    cache,
    spaceId,
    projectId,
    runId,
    project,
    narrowLayout,
    navigationOpen,
    setNavigationOpen,
    setModal,
    sidebarRef,
    navigationDrawerOpen,
    detailsOverlayOpen,
    openPersistence,
    navigate,
    changeRunList,
    selectRun,
    newRun,
    selectProject,
    createConversation,
    updateSession,
  } = workspace;
  return (
    <aside
      className="sidebar"
      id={localSurface + '-session-navigation'}
      ref={sidebarRef}
      role={navigationDrawerOpen ? 'dialog' : undefined}
      aria-modal={navigationDrawerOpen || undefined}
      aria-label="项目与会话导航"
      inert={modalOpen || (narrowLayout && !navigationOpen) || detailsOverlayOpen}
      tabIndex={navigationDrawerOpen ? -1 : undefined}
    >
      <div className="brand surface-brand">
        {surfaceSwitcher}
        {narrowLayout && (
          <button
            className="icon-button mobile-nav-close"
            data-drawer-close
            onClick={() => setNavigationOpen(false)}
            aria-label="关闭会话导航"
            title="关闭会话导航 · Esc"
          >
            <Icon name="close" size={18} />
          </button>
        )}
      </div>
      <button
        className="new-task"
        onClick={() => (terminalSurface ? (project ? newRun() : setModal('project')) : selectProject(''))}
        title={terminalSurface ? '新建终端任务' : '新建独立对话'}
        aria-label={terminalSurface ? '新建终端任务' : '新建独立对话'}
      >
        <Icon name="plus" />
        <span>{terminalSurface ? '新建终端任务' : '新建独立对话'}</span>
      </button>
      <div className="space-selector">
        <label htmlFor={localSurface + '-sidebar-space'}>项目空间</label>
        <div>
          <select
            id={localSurface + '-sidebar-space'}
            value={spaceId}
            onChange={(e) => {
              navigate({ spaceId: e.target.value, projectId: '', runId: '' }, true, {
                label: '所选项目空间',
              });
            }}
          >
            {spaces.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <button
            className="icon-button"
            title="管理平级项目空间"
            aria-label="管理平级项目空间"
            onClick={() => setModal('manage:spaces')}
          >
            <Icon name="settings" size={15} />
          </button>
        </div>
      </div>
      <SessionSidebar
        projects={projects}
        spaces={spaces}
        runs={runs}
        listPage={runListPage}
        listTrail={runListPosition.current.trail.length > 0}
        listBusy={runListBusy}
        listDynamic
        listError={readIssues.lists?.message}
        listReadCoverage={runListReadCoverage}
        inspectUnreadable={() => {
          setTaskCenterState({ filter: 'unavailable', before: '', trail: [] });
          setModal('task-center');
        }}
        listWindowLimited={runWindowCount + runHistoryPageSize > runHistoryWindowLimit}
        listQuery={runListQuery}
        changeListQuery={setRunListQuery}
        listNavigate={(direction) => void changeRunList(direction)}
        projectCounts={projectCounts}
        spaceId={spaceId}
        projectId={projectId}
        runId={runId}
        entries={cacheState.entries}
        busy={busy}
        error={error}
        setValue={(key, value) => cache.set(key, value)}
        selectProject={selectProject}
        selectRun={selectRun}
        create={createConversation}
        files={(target) => {
          selectProject(target.id, () => setModal('project-files'));
        }}
        manage={(tab) => setModal(tab === 'new-project' ? 'project' : `manage:${tab}`)}
        update={updateSession}
      />
      <div className="sidebar-bottom">
        <button
          className="nav-item"
          onClick={() => setModal('manage:archive')}
          title="项目、对话与归档"
          aria-label="项目、对话与归档"
          aria-haspopup="dialog"
          aria-expanded={modal.startsWith('manage:')}
        >
          <Icon name="history" />
          <span>项目与归档</span>
        </button>
        <button
          className="nav-item"
          onClick={() => setModal('settings')}
          aria-label={terminalSurface ? '终端管理' : '模型与设置'}
          title={terminalSurface ? '终端管理' : '模型与设置'}
          aria-haspopup="dialog"
          aria-expanded={modal === 'settings'}
        >
          <Icon name="settings" />
          <span>{terminalSurface ? '终端管理' : '模型与设置'}</span>
        </button>
        <details className="sidebar-tools">
          <summary title="工具与偏好" aria-label="工具与偏好">
            <Icon name="more" />
            <span>工具与偏好</span>
            <Icon name="chevron" size={14} />
          </summary>
          {!terminalSurface && (
            <button
              className="nav-item"
              onClick={() => setModal('local-agents')}
              title="Skills、记忆与 MCP"
              aria-label="Skills、记忆与 MCP"
              aria-haspopup="dialog"
              aria-expanded={modal === 'local-agents'}
            >
              <Icon name="tree" />
              <span>本机能力</span>
            </button>
          )}
          <button
            className="nav-item"
            onClick={() => setModal('appearance')}
            title="外观与启动"
            aria-label="外观与启动"
            aria-haspopup="dialog"
            aria-expanded={modal === 'appearance'}
          >
            <Icon name="spark" />
            <span>外观与启动</span>
          </button>
          <button
            type="button"
            className="nav-item"
            disabled={!ready}
            title="首次使用检查"
            aria-label="首次使用检查"
            aria-haspopup="dialog"
            aria-expanded={modal === 'readiness'}
            onClick={() => setModal('readiness')}
          >
            <Icon name="check" />
            <span>首次使用检查</span>
          </button>
        </details>
        <WorkbenchSaveStatus snapshot={cacheState} open={openPersistence} />
        <div className="local-indicator">
          <i />
          本机连接<span>v{VERSION}</span>
        </div>
      </div>
    </aside>
  );
}
