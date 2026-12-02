/**
 * 展示工作区首页。
 * 汇总工作区入口、项目和会话操作并展示当前模型选择，使用父组件传入目录和动作；不创建第二套项目状态源。
 * EN: Displays the workspace home composer. Composes workspace entry points, projects, conversations, and current model choices using parent-provided catalogs/actions without creating a second project state source.
 */
import { observeReadingOverflow } from './useOverflowFocusable';
import { Notice } from './Notice';
import type { AgentTerminalProfile, Project } from '../../../packages/contracts/src/index';
import { useEffect, useId, type ReactNode } from 'react';
import type { SelectableProvider } from './ModelPicker';
import type { ModelChoice } from './ModelPicker';
import { ComposerModelPicker } from './ComposerModelPicker';
import { Icon } from './Icon';
import { BrandGlyph } from './Brand';
import './home.css';
import './workspace-home.css';

/**
 * 首页输入区只展示父级持有的草稿、模型/终端模板和上下文就绪状态。
 * 独立对话可直接开始，项目任务由父级打开创建设置；终端没有项目时先引导选择项目。
 * 按钮与 Ctrl/Cmd+Enter 共用就绪门禁，输入法合成期间不触发快捷提交。
 * EN: Show parent-owned draft/model/terminal/context readiness. Chat starts directly; project tasks open parent setup. Terminal without a project asks for project selection. Button and Ctrl/Cmd+Enter share readiness gates, and IME composition never submits.
 */
export function WorkspaceHome({
  embedded = false,
  project,
  providers,
  providerReadState = 'ready',
  modelChoice,
  changeModel,
  modelReady,
  setModelReady,
  contextControl,
  contextReady,
  draft,
  setDraft,
  busy,
  openSettings,
  start,
  terminal = false,
  terminalProfiles = [],
  terminalProfileId = '',
  changeTerminalProfile,
  openProject,
}: {
  embedded?: boolean;
  project?: Project;
  providers: SelectableProvider[];
  providerReadState?: 'loading' | 'ready' | 'error';
  modelChoice: ModelChoice;
  changeModel: (choice: ModelChoice) => void;
  modelReady: boolean;
  setModelReady: (ready: boolean) => void;
  contextControl: ReactNode;
  contextReady: boolean;
  draft: string;
  setDraft: (value: string) => void;
  busy: boolean;
  openSettings: () => void;
  start: () => void;
  terminal?: boolean;
  terminalProfiles?: AgentTerminalProfile[];
  terminalProfileId?: string;
  changeTerminalProfile?: (id: string) => void;
  openProject?: () => void;
}) {
  const connected = providers.some((p) => p.keyConfigured && p.checkedRevision === p.revision);
  const selectedTerminal = terminalProfiles.find((profile) => profile.id === terminalProfileId);
  const selectedProvider = providers.find((provider) => provider.id === modelChoice.providerId);
  const id = useId();
  useEffect(() => {
    if (!terminal && !connected) setModelReady(false);
  }, [terminal, connected, setModelReady]);
  const connectionLabel =
    providerReadState === 'ready'
      ? '未连接模型'
      : providerReadState === 'loading'
        ? '正在读取模型连接…'
        : '模型连接读取失败';
  const sendReason = project?.archived
    ? '此项目已归档'
    : busy
      ? '正在处理当前操作…'
      : !modelReady
        ? !terminal && !connected
          ? connectionLabel
          : '模型尚未就绪'
        : !contextReady
          ? '请调整上下文窗口'
          : !draft.trim()
            ? '输入内容后可发送'
            : '';
  return (
    <div className={embedded ? 'workspace-home' : 'welcome workspace-home'}>
      <div className={embedded ? 'home-embedded-content' : 'welcome-content'}>
        {!embedded && (
          <header className="home-heading">
            <div className="home-identity" aria-hidden="true">
              <BrandGlyph size={24} />
            </div>
            <h1>{project ? '新建任务' : terminal ? 'Agent 终端' : '新建对话'}</h1>
            <p>
              {project
                ? '在当前项目中，把想法变成成果。'
                : terminal
                  ? '选择项目，在 Docker 中运行所选 Agent CLI。'
                  : '从一个想法开始，一起把它完成。'}
            </p>
            {project && (
              <p
                className="home-project-reading"
                role="region"
                aria-label="当前项目完整名称"
                ref={observeReadingOverflow}
              >
                {project.name}
              </p>
            )}
          </header>
        )}
        {(project?.archived || (!terminal && (!connected || !modelReady || !contextReady))) && (
          <Notice
            tone={project?.archived || (!terminal && !contextReady) ? 'warning' : 'info'}
            title={
              project?.archived
                ? '此项目已归档，当前无法创建任务。'
                : !connected
                  ? providerReadState === 'ready'
                    ? '连接模型后即可开始。'
                    : connectionLabel
                  : !modelReady
                    ? '当前模型未就绪。请检查所选型号和连接。'
                    : '窗口分配超出所选模型的范围。请调整上下文窗口。'
            }
            actions={
              !terminal &&
              !connected &&
              providerReadState === 'ready' && (
                <button type="button" className="primary" disabled={busy} onClick={openSettings}>
                  连接模型
                  <Icon name="arrow" size={14} />
                </button>
              )
            }
          >
            {project?.archived && !terminal && !connected && <p>{connectionLabel}</p>}
            {project?.archived && !terminal && connected && !modelReady && (
              <p>当前模型未就绪。请检查所选型号和连接。</p>
            )}
            {!terminal && !contextReady && (project?.archived || !connected || !modelReady) && (
              <p>窗口分配超出所选模型的范围。请调整上下文窗口。</p>
            )}
          </Notice>
        )}
        {terminal && !project ? (
          <div className="terminal-start-empty">
            <button type="button" className="primary" disabled={busy} onClick={openProject}>
              <Icon name="folder" size={16} /> 打开项目
            </button>
            <button type="button" className="secondary" disabled={busy} onClick={openSettings}>
              终端管理
            </button>
          </div>
        ) : (
          <section className="composer" aria-label={project ? '创建项目任务' : '创建独立对话'}>
            <label className="home-draft-label" htmlFor={`${id}-draft`}>
              {project ? '任务目标' : '对话内容'}
            </label>
            <textarea
              id={`${id}-draft`}
              rows={2}
              aria-label={project ? '任务目标' : '对话内容'}
              placeholder={project ? '描述你要完成的任务…' : '有什么想聊的？'}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (
                  (e.ctrlKey || e.metaKey) &&
                  e.key === 'Enter' &&
                  !e.nativeEvent.isComposing &&
                  draft.trim() &&
                  !busy &&
                  modelReady &&
                  contextReady &&
                  !project?.archived
                ) {
                  e.preventDefault();
                  start();
                }
              }}
            />
            <div className="composer-bottom">
              <div className="composer-options">
                {terminal ? (
                  <>
                    <label className="terminal-template-select">
                      <select
                        aria-label="Agent 终端模板"
                        value={terminalProfileId}
                        disabled={busy || !terminalProfiles.length}
                        onChange={(event) => changeTerminalProfile?.(event.target.value)}
                      >
                        {!terminalProfiles.length && <option value="">正在读取终端模板…</option>}
                        {terminalProfiles.map((profile) => (
                          <option key={profile.id} value={profile.id}>
                            {profile.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label="终端管理"
                      disabled={busy}
                      onClick={openSettings}
                    >
                      <Icon name="settings" size={16} />
                    </button>
                  </>
                ) : (
                  <>
                    {connected ? (
                      <ComposerModelPicker
                        providers={providers}
                        value={modelChoice}
                        change={changeModel}
                        ready={setModelReady}
                        disabled={busy}
                        settings={openSettings}
                      />
                    ) : (
                      <button
                        type="button"
                        className="composer-model composer-picker-trigger"
                        aria-label={connectionLabel + '，打开模型与连接设置'}
                        aria-haspopup="dialog"
                        disabled={busy}
                        onClick={openSettings}
                      >
                        <Icon name="spark" size={16} />
                        <span>{connectionLabel}</span>
                      </button>
                    )}
                    {contextControl}
                  </>
                )}
              </div>
              <div className="composer-actions">
                {sendReason && (
                  <small className="composer-reason" id={id + '-send-reason'}>
                    {sendReason}
                  </small>
                )}
                <span className="composer-shortcut" aria-hidden="true">
                  <kbd>Ctrl</kbd> + <kbd>Enter</kbd>
                </span>
                <button
                  className={!terminal && !connected ? 'secondary' : 'primary'}
                  aria-keyshortcuts="Control+Enter Meta+Enter"
                  aria-label={`${project ? '继续' : '发送'} · Ctrl 或 Command 加 Enter`}
                  aria-describedby={sendReason ? id + '-send-reason' : undefined}
                  disabled={!draft.trim() || busy || !modelReady || !contextReady || !!project?.archived}
                  onClick={start}
                  title={`${project ? '继续' : '发送'} · Ctrl + Enter`}
                >
                  {project ? '继续' : '发送'}
                  <Icon name={project ? 'arrow' : 'send'} size={16} />
                </button>
              </div>
            </div>
            {terminal && selectedTerminal && (
              <p
                className="home-terminal-template"
                role="region"
                aria-label="当前终端模板完整名称"
                ref={observeReadingOverflow}
              >
                当前模板：{selectedTerminal.label}
              </p>
            )}
          </section>
        )}
        {!terminal && connected && (
          <details className="home-current-model">
            <summary>
              <Icon name="chevron" size={14} />
              当前模型完整信息
            </summary>
            <dl
              className="home-model-reading"
              role="region"
              aria-label="当前模型连接与型号"
              ref={observeReadingOverflow}
            >
              <div>
                <dt>连接名称</dt>
                <dd>{selectedProvider?.label || '未选择模型连接'}</dd>
              </div>
              <div>
                <dt>连接标识</dt>
                <dd>{modelChoice.providerId || '未选择'}</dd>
              </div>
              <div>
                <dt>模型</dt>
                <dd>{modelChoice.model || selectedProvider?.model || '未指定'}</dd>
              </div>
            </dl>
          </details>
        )}
      </div>
    </div>
  );
}
