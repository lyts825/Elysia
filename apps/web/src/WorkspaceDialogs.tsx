import { ActionBar } from './ActionBar';
import React, { Activity } from 'react';
import type { Run, Project } from '../../../packages/contracts/src/index';
import { Modal, ModalErrorContext } from './Modal';
import { projectBoardKey, readProjectBoardDraft, writeProjectBoardDraft } from './ProjectBoardDraft';
import { WorkbenchPersistence, workbenchEntryLabel } from './WorkbenchPersistence';
import { modelSwitchReason, taskResumeReason } from './ModelSwitchGuards';
import { Presence } from './Motion';
import {
  ProjectModal,
  DecisionModal,
  RunModal,
  RunHandoff,
  DeliveryReview,
  ProjectFiles,
  ProviderSettings,
  TerminalControlCenter,
  StartupSettings,
  LocalAgentSettings,
  ProjectItemSetup,
  WorkspaceManager,
  TaskCenter,
  ModelSwitchModal,
  ContextWindowModal,
  NewContextWindowModal,
  ReadinessPanel,
  ContractModal,
} from './WorkspacePanels';
import type { WorkspaceModel } from './useWorkspace';

type Props = {
  workspace: Pick<
    WorkspaceModel,
    | 'api'
    | 'mutation'
    | 'terminalSurface'
    | 'error'
    | 'readIssues'
    | 'retrying'
    | 'busy'
    | 'setBusy'
    | 'projects'
    | 'spaces'
    | 'runs'
    | 'terminalSettings'
    | 'setTerminalSettings'
    | 'terminalControl'
    | 'setTerminalControl'
    | 'setTerminalPreferences'
    | 'detail'
    | 'setDetail'
    | 'modalInstance'
    | 'modal'
    | 'providers'
    | 'cacheState'
    | 'settingsTarget'
    | 'cachePanelOpen'
    | 'setCachePanelOpen'
    | 'cacheFormEpoch'
    | 'setCacheFormEpoch'
    | 'modalCurrent'
    | 'setLastAttentionCount'
    | 'taskCenterState'
    | 'setTaskCenterState'
    | 'runListPage'
    | 'runListReadCoverage'
    | 'projectCounts'
    | 'runListQuery'
    | 'setRunListQuery'
    | 'setRunListArchive'
    | 'runListBusy'
    | 'runListPosition'
    | 'runListWindow'
    | 'openPreviewFile'
    | 'cache'
    | 'spaceId'
    | 'projectId'
    | 'runId'
    | 'draftKey'
    | 'draft'
    | 'homeModel'
    | 'homeProvider'
    | 'profileSelectionKey'
    | 'projectPreferences'
    | 'terminalProfile'
    | 'setHomeContexts'
    | 'homeContext'
    | 'readIssue'
    | 'project'
    | 'runSetupKey'
    | 'isChat'
    | 'archived'
    | 'legacyTerminal'
    | 'runReadOnly'
    | 'feedback'
    | 'decisionOperation'
    | 'switchAgent'
    | 'switchTask'
    | 'contextSnapshot'
    | 'contextReading'
    | 'contextAgent'
    | 'decisionDisabledReason'
    | 'setModal'
    | 'actionPending'
    | 'navigationEpoch'
    | 'pendingProjectLeave'
    | 'projectLeaveGuard'
    | 'openPersistence'
    | 'listData'
    | 'navigate'
    | 'refresh'
    | 'changeRunList'
    | 'openContext'
    | 'connect'
    | 'act'
    | 'submitAfterProjectLeave'
    | 'selectRun'
    | 'openTaskCenterTarget'
    | 'startFromRun'
    | 'managed'
  >;
};

export function WorkspaceDialogs({ workspace }: Props) {
  const {
    api,
    mutation,
    terminalSurface,
    error,
    readIssues,
    retrying,
    busy,
    setBusy,
    projects,
    spaces,
    runs,
    terminalSettings,
    setTerminalSettings,
    terminalControl,
    setTerminalControl,
    setTerminalPreferences,
    detail,
    setDetail,
    modalInstance,
    modal,
    providers,
    cacheState,
    settingsTarget,
    cachePanelOpen,
    setCachePanelOpen,
    cacheFormEpoch,
    setCacheFormEpoch,
    modalCurrent,
    setLastAttentionCount,
    taskCenterState,
    setTaskCenterState,
    runListPage,
    runListReadCoverage,
    projectCounts,
    runListQuery,
    setRunListQuery,
    setRunListArchive,
    runListBusy,
    runListPosition,
    runListWindow,
    openPreviewFile,
    cache,
    spaceId,
    projectId,
    runId,
    draftKey,
    draft,
    homeModel,
    homeProvider,
    profileSelectionKey,
    projectPreferences,
    terminalProfile,
    setHomeContexts,
    homeContext,
    readIssue,
    project,
    runSetupKey,
    isChat,
    archived,
    legacyTerminal,
    runReadOnly,
    feedback,
    decisionOperation,
    switchAgent,
    switchTask,
    contextSnapshot,
    contextReading,
    contextAgent,
    decisionDisabledReason,
    setModal,
    actionPending,
    navigationEpoch,
    pendingProjectLeave,
    projectLeaveGuard,
    openPersistence,
    listData,
    navigate,
    refresh,
    changeRunList,
    openContext,
    connect,
    act,
    submitAfterProjectLeave,
    selectRun,
    openTaskCenterTarget,
    startFromRun,
    managed,
  } = workspace;
  return (
    <>
      <Activity mode={pendingProjectLeave || cachePanelOpen ? 'hidden' : 'visible'}>
        <ModalErrorContext.Provider value={modal === 'task-center' ? '' : error || readIssue?.message || ''}>
          {modal === 'delivery' && detail && !terminalSurface && (
            <DeliveryReview
              key={detail.run.id}
              runId={detail.run.id}
              reviewDraft={cacheState.entries[`draft:delivery-review:${detail.run.id}`]?.value}
              changeReviewDraft={(raw) => cache.set(`draft:delivery-review:${detail.run.id}`, raw)}
              handoffDraft={cacheState.entries[`draft:handoff:${detail.run.id}`]?.value}
              changeHandoffDraft={(raw) => cache.set(`draft:handoff:${detail.run.id}`, raw)}
              resolutionDraft={cacheState.entries[`draft:source-resolutions:${detail.run.id}`]?.value}
              changeResolutionDraft={(raw) => cache.set(`draft:source-resolutions:${detail.run.id}`, raw)}
              readOnly={archived}
              updated={(revision) =>
                setDetail((old) =>
                  old?.run.id === detail.run.id ? { ...old, run: { ...old.run, revision } } : old,
                )
              }
              close={() => setModal('')}
              revise={!archived && detail.run.status === 'DONE' ? () => setModal('handoff') : undefined}
              openFile={(taskId, path) => {
                setModal('');
                openPreviewFile(taskId, path);
              }}
            />
          )}
          {modal === 'handoff' && detail && !terminalSurface && (
            <RunHandoff
              run={detail.run}
              projects={projects}
              providers={providers}
              modelChoice={homeModel}
              contextPolicy={homeContext}
              value={cacheState.entries[`draft:handoff:${detail.run.id}`]?.value}
              reviewDraft={cacheState.entries[`draft:delivery-review:${detail.run.id}`]?.value}
              backToReview={
                detail.run.status === 'DONE' && detail.run.kind === 'task'
                  ? () => setModal('delivery')
                  : undefined
              }
              change={(value) => cache.set(`draft:handoff:${detail.run.id}`, value)}
              close={() => setModal('')}
              settings={() => setModal('handoff-settings')}
              busy={busy}
              submit={(body) =>
                void act(async () => {
                  const key = `draft:handoff:${detail.run.id}`;
                  const sent = cache.get(key);
                  const run = await mutation<Run>('/runs', body);
                  if (cache.get(key) === sent) cache.set(key, '');
                  selectRun(run);
                  setModal('');
                })
              }
            />
          )}
          {modal === 'task-center' && (
            <React.Suspense
              fallback={
                <Modal title="任务中心" close={() => setModal('')}>
                  <p className="field-help">正在载入…</p>
                </Modal>
              }
            >
              <TaskCenter
                state={taskCenterState}
                changeState={setTaskCenterState}
                onAttentionRead={setLastAttentionCount}
                projects={projects}
                close={() => setModal('')}
                openRun={async (id, category, signal) => {
                  const epoch = navigationEpoch.current,
                    intent = projectLeaveGuard.begin();
                  try {
                    const target = await api<Run>('/runs/' + id + '/header', undefined, 'GET', signal);
                    if (
                      signal.aborted ||
                      epoch !== navigationEpoch.current ||
                      !projectLeaveGuard.current(intent) ||
                      modalCurrent.current !== 'task-center'
                    )
                      return;
                    selectRun(target, {
                      intent,
                      /**
                       * 进入目标会话后打开指定任务分类并关闭当前弹窗，使定位动作应用到正确会话。
                       * EN: Open the requested task category after reaching its run, then close the current modal.
                       */
                      after: () => {
                        openTaskCenterTarget(id, category);
                        setModal('');
                      },
                    });
                  } catch (issue) {
                    if (!signal.aborted && projectLeaveGuard.current(intent)) throw issue;
                  }
                }}
              />
            </React.Suspense>
          )}
          {modal === 'appearance' && (
            <React.Suspense
              fallback={
                <Modal title="外观与启动" close={() => setModal('')}>
                  <p>正在准备设置…</p>
                </Modal>
              }
            >
              <StartupSettings close={() => setModal('')} />
            </React.Suspense>
          )}
          {modal === 'local-agents' && <LocalAgentSettings close={() => setModal('')} />}
          <Presence>
            {modal ? (
              <React.Fragment key={modalInstance.epoch}>
                {modal === 'readiness' && (
                  <ReadinessPanel
                    projectId={project?.id}
                    close={() => setModal('')}
                    repair={(action) => {
                      if (action.kind === 'models') setModal('settings', { providerId: action.targetId });
                      else if (action.kind === 'new-project') setModal('project');
                      else if (action.kind === 'projects')
                        setModal(
                          projects.find((value) => value.id === action.targetId)?.archived
                            ? 'manage:archive'
                            : 'manage:projects',
                        );
                      else {
                        const targets = {
                          'terminal-apps': 'apps',
                          'terminal-connections': 'connections',
                          'terminal-project': 'project',
                          'terminal-templates': 'templates',
                        } as const;
                        setModal('settings', {
                          terminalTab: targets[action.kind],
                          ...(action.kind === 'terminal-connections'
                            ? { connectionId: action.targetId }
                            : {}),
                          ...(action.kind === 'terminal-templates' ? { profileId: action.targetId } : {}),
                        });
                      }
                    }}
                  />
                )}
                {modal === 'project' && (
                  <ProjectModal
                    spaces={spaces}
                    projects={projects}
                    initialSpaceId={spaceId}
                    close={() => setModal('')}
                    busy={busy}
                    submit={(body) =>
                      submitAfterProjectLeave('新建项目', (intent) =>
                        act(async () => {
                          const p = await mutation<Project>('/projects', body);
                          if (!projectLeaveGuard.current(intent)) return;
                          navigate({ spaceId: p.spaceId, projectId: p.id, runId: '' }, true, {
                            intent,
                            bypass: true,
                            /**
                             * 关联会话导航成功后关闭弹窗，避免离开检查取消时丢失当前操作上下文。
                             * EN: Close the modal after associated run navigation succeeds so cancelled leave checks preserve the current action context.
                             */
                            after: () => setModal(''),
                          });
                        }),
                      )
                    }
                  />
                )}
                {modal === 'project-files' && project && (
                  <Modal
                    title={project.name}
                    subtitle={project.workspaceRoot}
                    close={() => setModal('')}
                    wide
                  >
                    <ProjectFiles projectId={project.id} />
                  </Modal>
                )}
                {modal.startsWith('manage:') && (
                  <WorkspaceManager
                    spaces={spaces}
                    projects={projects}
                    runs={runs}
                    projectsRead={listData.current.projectsRead}
                    spacesRead={listData.current.spacesRead}
                    listFilter={runListWindow.current.filter}
                    listError={readIssues.lists?.message}
                    listReadCoverage={runListReadCoverage}
                    listPage={runListPage}
                    listTrail={runListPosition.current.trail.length > 0}
                    listBusy={runListBusy}
                    listQuery={runListQuery}
                    changeListQuery={setRunListQuery}
                    listNavigate={(direction) => void changeRunList(direction)}
                    projectCounts={projectCounts}
                    changeListArchive={setRunListArchive}
                    initial={modal.slice(7)}
                    close={() => setModal('')}
                    updated={managed}
                    selectRun={selectRun}
                  />
                )}
                {modal === 'project-item-run' && project && !terminalSurface && (
                  <ProjectItemSetup
                    key={project.id}
                    projectId={project.id}
                    projectName={project.name}
                    cache={cache}
                    providers={providers}
                    modelChoice={homeModel}
                    contextPolicy={homeContext}
                    busy={busy}
                    close={() => setModal('')}
                    settings={() => setModal('project-item-run-settings')}
                    submit={(body, sentLaunch) =>
                      submitAfterProjectLeave('从交付项创建任务', (intent) =>
                        act(async () => {
                          const created = await mutation<Run>('/runs', {
                            ...body,
                            objective: sentLaunch.objective,
                            kind: 'task',
                            projectId: project.id,
                            projectDelivery: {
                              itemId: sentLaunch.itemId,
                              expectedRevision: sentLaunch.expectedRevision,
                            },
                          });
                          if (!projectLeaveGuard.current(intent)) return;
                          selectRun(created, {
                            intent,
                            bypass: true,
                            /**
                             * 创建成功后仅清理仍等于已发送 launch 配置的项目草稿；提交期间的新编辑保留，再关闭弹窗。
                             * EN: After creation, clear project launch draft only if it still matches the submitted configuration, preserving edits made during submission before closing the modal.
                             */
                            after: () => {
                              const current = readProjectBoardDraft(cache.get(projectBoardKey(project.id)));
                              if (JSON.stringify(current.launch) === JSON.stringify(sentLaunch))
                                writeProjectBoardDraft(cache, project.id, (value) => ({
                                  ...value,
                                  launch: undefined,
                                }));
                              setModal('');
                            },
                          });
                        }),
                      )
                    }
                  />
                )}
                {modal === 'run' && (!terminalSurface || (project && terminalProfile)) && (
                  <RunModal
                    key={`${runSetupKey}:${cacheFormEpoch}`}
                    cache={cache}
                    draftKey={runSetupKey}
                    persistence={cacheState}
                    openPersistence={openPersistence}
                    objective={draft}
                    kind={project ? 'task' : 'chat'}
                    projectName={project?.name}
                    projectId={project?.id}
                    providers={providers}
                    modelChoice={homeModel}
                    contextPolicy={homeContext}
                    terminalTemplate={terminalProfile}
                    terminalConnections={terminalControl?.connections || []}
                    close={() => {
                      setModal('');
                    }}
                    busy={busy}
                    submit={(body, sentSetup) =>
                      submitAfterProjectLeave('新建任务', (intent) =>
                        act(async () => {
                          const sentObjective = draft;
                          const run = await mutation<Run>('/runs', {
                            ...body,
                            objective: draft,
                            kind: project ? 'task' : 'chat',
                            projectId: projectId || null,
                          });
                          if (!projectLeaveGuard.current(intent)) return;
                          selectRun(run, {
                            intent,
                            bypass: true,
                            /**
                             * 创建成功后逐项比较已发送目标和配置，仅清除未被用户再次编辑的草稿，再关闭弹窗。
                             * EN: After creation, clear objective and setup drafts only when each still matches its submitted value, preserving concurrent typing before closing the modal.
                             */
                            after: () => {
                              if (cache.get(draftKey) === sentObjective) cache.set(draftKey, '');
                              if (cache.get(runSetupKey) === sentSetup) cache.set(runSetupKey, '');
                              setModal('');
                            },
                          });
                        }),
                      )
                    }
                    settings={() => {
                      if (actionPending.current) return;
                      setModal('run-settings');
                    }}
                  />
                )}
                {(modal === 'settings' || modal === 'run-settings') &&
                  terminalSurface &&
                  (terminalSettings ? (
                    <React.Suspense
                      fallback={
                        <Modal title="终端管理" close={() => setModal('')}>
                          <div className="form-body">正在加载终端管理…</div>
                        </Modal>
                      }
                    >
                      <TerminalControlCenter
                        initial={terminalSettings}
                        initialTab={settingsTarget?.terminalTab ?? 'apps'}
                        initialConnectionId={settingsTarget?.connectionId}
                        initialProfileId={settingsTarget?.profileId}
                        project={project}
                        close={() => setModal(modal === 'run-settings' ? 'run' : '')}
                        updated={(settings) => {
                          setTerminalSettings(settings);
                          void refresh();
                        }}
                        controlUpdated={(overview, preferences) => {
                          setTerminalControl(overview);
                          if (preferences && project) {
                            if (projectPreferences && preferences.revision !== projectPreferences.revision)
                              cache.set(profileSelectionKey, '');
                            setTerminalPreferences({ projectId: project.id, value: preferences });
                          }
                        }}
                        activity={(pending) => {
                          actionPending.current = pending;
                          setBusy(pending);
                        }}
                      />
                    </React.Suspense>
                  ) : (
                    <Modal title="终端管理" close={() => setModal('')}>
                      <div className="form-body">
                        {readIssue ? readIssue.message : '正在读取终端模板…'}
                        <button
                          type="button"
                          className="secondary"
                          disabled={retrying}
                          onClick={() => void connect(true)}
                        >
                          重试读取
                        </button>
                      </div>
                    </Modal>
                  ))}
                {(modal === 'settings' ||
                  modal === 'run-settings' ||
                  modal === 'handoff-settings' ||
                  modal === 'project-item-run-settings') &&
                  !terminalSurface && (
                    <React.Suspense
                      fallback={
                        <Modal
                          title="模型与连接"
                          close={() =>
                            setModal(
                              modal === 'run-settings'
                                ? 'run'
                                : modal === 'handoff-settings'
                                  ? 'handoff'
                                  : modal === 'project-item-run-settings'
                                    ? 'project-item-run'
                                    : '',
                            )
                          }
                        >
                          <div className="form-body">正在加载模型设置…</div>
                        </Modal>
                      }
                    >
                      <ProviderSettings
                        providers={providers}
                        initialProviderId={settingsTarget?.providerId}
                        close={() =>
                          setModal(
                            modal === 'run-settings'
                              ? 'run'
                              : modal === 'handoff-settings'
                                ? 'handoff'
                                : modal === 'project-item-run-settings'
                                  ? 'project-item-run'
                                  : '',
                          )
                        }
                        updated={() => refresh(true)}
                      />
                    </React.Suspense>
                  )}
                {modal.startsWith('model:') && detail && switchAgent && switchTask && (
                  <ModelSwitchModal
                    key={detail.run.id + ':' + switchAgent.id}
                    providers={providers}
                    agent={switchAgent}
                    task={switchTask}
                    chat={isChat}
                    busy={busy}
                    disabledReason={
                      legacyTerminal
                        ? '旧终端记录仅供查看。'
                        : modelSwitchReason(detail, archived, switchTask.id)
                    }
                    close={() => setModal('')}
                    resumeDisabledReason={taskResumeReason(detail, archived, switchTask.id)}
                    submit={(choice, switchMode) =>
                      act(async () => {
                        await mutation('/runs/' + detail.run.id + '/actions', {
                          ...choice,
                          action: 'switch_model',
                          switchMode,
                          taskId: switchTask.id,
                          expectedRevision: detail.run.revision,
                        });
                        setModal('');
                      })
                    }
                  />
                )}
                {modal === 'new-context' && (
                  <NewContextWindowModal
                    key={draftKey}
                    policy={homeContext}
                    provider={homeProvider}
                    busy={busy}
                    close={() => setModal('')}
                    submit={(policy) => {
                      setHomeContexts((old) => ({ ...old, [draftKey]: policy }));
                      setModal('');
                    }}
                  />
                )}
                {modal.startsWith('context:') && detail && contextAgent && (
                  <ContextWindowModal
                    key={
                      detail.run.id +
                      ':' +
                      contextAgent.agentId +
                      ':' +
                      contextSnapshot!.runRevision +
                      ':' +
                      contextAgent.agentRevision
                    }
                    projection={contextAgent}
                    runId={detail.run.id}
                    cache={cache}
                    title={
                      detail.tasks.find((task) => task.id === contextAgent.taskId)?.spec.title || '当前会话'
                    }
                    runRevision={contextSnapshot!.runRevision}
                    busy={busy || contextReading}
                    close={() => setModal('')}
                    refresh={() => void openContext(contextAgent.agentId)}
                    submit={(policy, expectedAgentRevision, expectedRevision) =>
                      void act(async () => {
                        await mutation('/runs/' + detail.run.id + '/context', {
                          agentId: contextAgent.agentId,
                          expectedAgentRevision,
                          expectedRevision,
                          policy,
                        });
                        setModal('');
                      })
                    }
                  />
                )}
                {modal.startsWith('context:') && detail && !contextAgent && (
                  <Modal title="上下文设置" close={() => setModal('')}>
                    <p className="field-help">{contextReading ? '正在读取上下文…' : '上下文暂时不可用。'}</p>
                    {!contextReading && (
                      <button className="secondary" onClick={() => void openContext(modal.slice(8))}>
                        重试
                      </button>
                    )}
                  </Modal>
                )}
                {modal === 'contract' && detail && (
                  <ContractModal
                    key={detail.run.id}
                    contract={detail.run.contract}
                    planMode={detail.run.planMode !== false}
                    close={() => setModal('')}
                    busy={busy}
                    disabled={
                      runReadOnly ||
                      ['DONE', 'CANCELLED'].includes(detail.run.status) ||
                      detail.run.execution?.kind === 'docker-agent'
                    }
                    submit={(contract, sameModelReviewConfirmed) =>
                      act(async () => {
                        await mutation('/runs/' + runId + '/messages', {
                          expectedRevision: detail.run.revision,
                          contract,
                          sameModelReviewConfirmed,
                          text:
                            detail.run.planMode === false
                              ? '我已修改任务约定，请按更新后的交付和验收项继续。'
                              : '我已修改任务约定，请根据约定重新提出计划。',
                        });
                        setModal('');
                      })
                    }
                  />
                )}
                {modal === 'limits' && detail && (
                  <Modal
                    title="运行上限与预算"
                    subtitle={feedback?.limit?.message || '当前限制状态已更新'}
                    close={() => setModal('')}
                    busy={busy}
                  >
                    <div className="form-body">
                      <p>{feedback?.limit?.explanation || '请核对当前状态后继续操作。'}</p>
                      {feedback?.limit && (
                        <ul className="limit-tasks">
                          {feedback.limit.tasks.map((task) => (
                            <li key={task.id}>
                              <strong>{task.title}</strong>
                              <span>{task.message}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                      <dl className="limits-summary">
                        <div>
                          <dt>请求次数预算</dt>
                          <dd>{detail.run.contract.budget.maxRequests}</dd>
                        </div>
                        <div>
                          <dt>Token 预算</dt>
                          <dd>{detail.run.contract.budget.maxTokens.toLocaleString()}</dd>
                        </div>
                        <div>
                          <dt>费用预算</dt>
                          <dd>
                            {detail.run.contract.budget.maxCost === null
                              ? '未设置金额上限'
                              : detail.run.contract.budget.maxCost}
                          </dd>
                        </div>
                        <div>
                          <dt>每次尝试最多步骤</dt>
                          <dd>{detail.run.limits.maxSteps}</dd>
                        </div>
                        <div>
                          <dt>{isChat ? '每轮聊天计时上限' : '累计计时上限'}</dt>
                          <dd>{detail.run.limits.maxMinutes} 分钟</dd>
                        </div>
                      </dl>
                      <p className="field-help">新任务保留旧记录，并重新确认需求、模型、权限和预算。</p>
                    </div>
                    <ActionBar className="modal-footer">
                      <button className="secondary" disabled={busy} onClick={() => setModal('')}>
                        返回
                      </button>
                      {feedback?.limit?.recheck && !runReadOnly && (
                        <button
                          className="secondary"
                          disabled={busy}
                          onClick={() =>
                            void act(async () => {
                              await mutation('/runs/' + runId + '/actions', {
                                action: 'resume',
                                expectedRevision: detail.run.revision,
                              });
                              setModal('');
                            })
                          }
                        >
                          {isChat && feedback.limit.code === 'TIME_BUDGET' ? '重新计时并恢复' : '检查后恢复'}
                        </button>
                      )}
                      <button className="primary" disabled={busy} onClick={startFromRun}>
                        {isChat ? '新建独立对话' : '新建任务'}
                      </button>
                    </ActionBar>
                  </Modal>
                )}
                {modal.startsWith('decision:') && detail && decisionOperation && (
                  <DecisionModal
                    operation={decisionOperation}
                    close={() => setModal('')}
                    busy={busy}
                    disabledReason={decisionDisabledReason(decisionOperation)}
                    submit={(body) =>
                      act(async () => {
                        await mutation('/runs/' + runId + '/decisions', {
                          ...body,
                          expectedRevision: detail.run.revision,
                        });
                        setModal('');
                      })
                    }
                  />
                )}
              </React.Fragment>
            ) : null}
          </Presence>
        </ModalErrorContext.Provider>
      </Activity>
      {cachePanelOpen && (
        <WorkbenchPersistence
          cache={cache}
          snapshot={cacheState}
          labelFor={(key) => workbenchEntryLabel(key, projects, runs)}
          onAdoptRemote={(key) => {
            if (key === runSetupKey) setCacheFormEpoch((value) => value + 1);
          }}
          close={() => setCachePanelOpen(false)}
        />
      )}
      {pendingProjectLeave && (
        <Modal title="离开未应用的计划预览" close={() => projectLeaveGuard.cancel()}>
          <div className="form-body">
            <p>将打开：{pendingProjectLeave.label}。</p>
            <p>
              离开会取消正在读取或尚未应用的计划导入预览；当前编辑草稿和导入前原稿仍保留。返回后需重选计划文件。
            </p>
            <div className="project-actions">
              <button type="button" className="secondary" onClick={() => projectLeaveGuard.cancel()}>
                留在当前工作台
              </button>
              <button type="button" className="primary" onClick={() => projectLeaveGuard.confirm()}>
                确认离开 · 保留编辑草稿
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
