/**
 * 管理工作区及其选择。
 * EN: Manages spaces, projects, runs, and selection.
 *
 * 管理空间、项目及会话的改名、归属、归档和删除，使用已读修订提交。输入保留在本地，服务端冲突触发重新核对；永久删除项目还包含保存包集合确认。
 * EN: Manage names, ownership, archives, and deletion using loaded revisions. Keep input locally and require renewed review on conflicts; project deletion also verifies the saved-package set.
 */
import { observeReadingOverflow } from './useOverflowFocusable';
import { Pagination } from './Pagination';
import { EmptyState } from './EmptyState';
import { ErrorBlock } from './ErrorBlock';
import { Notice } from './Notice';
import { ActionBar } from './ActionBar';
import { useEffect, useId, useRef, useState } from 'react';
import type { Project, ProjectSpace, RunListItem, RecordPage } from '../../../packages/contracts/src/index';
import { ApiError } from './api';
import { useSurfaceClient } from './SurfaceClientContext';
import { Modal } from './Modal';
import { Icon } from './Icon';
import { ProjectArchiveDeleteNotice, type ProjectArchiveDeleteConsent } from './ProjectDeliveryArchive';
import './workspace-manager.css';

/**
 * 绘制管理操作的完整归属和已读修订信息，供确认前核对实体身份。
 * EN: Render complete ownership and loaded revision details so users can verify entity identity before management actions.
 */
function ManagementOrigin({ label, values }: { label: string; values: [string, string | number][] }) {
  /**
   * 管理操作前展示实体归属和版本，便于用户确认操作目标。
   * EN: Show entity ownership/revision before actions for target confirmation.
   */
  return (
    <details className="workspace-manager-origin">
      <summary>完整归属与版本</summary>
      <dl className="workspace-manager-reading" role="region" ref={observeReadingOverflow} aria-label={label}>
        {values.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

/**
 * 管理平级空间、项目、运行及归档记录。可编辑名称和移动目标仅是本地草稿，动作提交
 * 携带列表中已读修订；项目永久删除还需核对保存包集合，避免删除确认漏掉新保存内容。
 * 列表可由外层服务端分页搜索驱动，未提供该能力时才在当前已读记录上本地过滤。
 * EN: Names/move targets are local drafts; send loaded revisions for management actions. Permanent project deletion verifies saved-package set to catch later archives. Use server paged search when provided; only otherwise filter currently loaded records locally.
 */
export function WorkspaceManager({
  spaces,
  projects,
  runs,
  initial = 'projects',
  close,
  updated,
  selectRun,
  projectsRead = true,
  spacesRead = true,
  listFilter,
  listError,
  listReadCoverage,
  listPage,
  listTrail,
  listBusy,
  listQuery,
  changeListQuery,
  listNavigate,
  projectCounts,
  changeListArchive,
}: {
  spaces: ProjectSpace[];
  projects: Project[];
  runs: RunListItem[];
  initial?: string;
  close: () => void;
  updated: (deleted?: {
    kind: 'project' | 'run' | 'space';
    id: string;
    runIds?: string[];
  }) => Promise<void | boolean>;
  selectRun: (run: RunListItem) => void;
  projectsRead?: boolean;
  spacesRead?: boolean;
  listFilter?: string;
  listError?: string;
  listReadCoverage?: { complete: boolean; unavailable: number };
  listPage?: RecordPage;
  listTrail?: boolean;
  listBusy?: boolean;
  listQuery?: string;
  changeListQuery?: (value: string) => void;
  listNavigate?: (direction: 'older' | 'newer' | 'latest') => void;
  projectCounts?: Record<string, number>;
  changeListArchive?: (archived: boolean) => void;
}) {
  const { mutation, surface } = useSurfaceClient();
  const [tab, setTab] = useState(initial),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [name, setName] = useState(''),
    [search, setSearch] = useState(''),
    [edits, setEdits] = useState<Record<string, string>>({}),
    [targets, setTargets] = useState<Record<string, string>>({}),
    [confirmation, setConfirmation] = useState<{
      title: string;
      description: string;
      projectId?: string;
      action: (expectedArchiveSetHash?: string) => Promise<void>;
    } | null>(null);
  const [archiveConsent, setArchiveConsent] = useState<ProjectArchiveDeleteConsent>();
  const actionPending = useRef(false);
  const tabId = useId();
  const tabsRef = useRef<HTMLDivElement>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const confirmationRef = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!error) return;
    errorRef.current?.focus({ preventScroll: true });
    errorRef.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);
  useEffect(() => {
    if (!confirmation) return;
    confirmationRef.current?.focus({ preventScroll: true });
    confirmationRef.current?.scrollIntoView({ block: 'nearest' });
  }, [confirmation]);
  useEffect(() => {
    changeListArchive?.(tab === 'archive');
  }, [tab, changeListArchive]);
  const searchValue = changeListQuery ? listQuery || '' : search;
  /**
   * 读取项目会话数；尚未提供计数时保持 undefined，让界面区分未知与确认为零。
   * EN: Read the project run count, preserving undefined when counts are unavailable so the UI distinguishes unknown from zero.
   */
  const projectCount = (id: string) => (projectCounts ? (projectCounts[id] ?? 0) : undefined);
  /**
   * 串行执行管理动作，成功关闭确认区；版本冲突刷新列表但不自动重试。
   * 原生项目删除的保存包确认保留在当前流程内，要求用户重新核对集合后再提交。
   * EN: Serialize actions and close confirmation on success. Version conflicts refresh without auto-retry. Keep archive-set deletion confirmation in this flow for renewed review.
   */
  const perform = async (action: () => Promise<void>) => {
    if (actionPending.current) return;
    actionPending.current = true;
    setBusy(true);
    setError('');
    try {
      await action();
      setConfirmation(null);
    } catch (e) {
      if (e instanceof ApiError && e.kind === 'http' && e.status === 409 && e.code === 'REVISION_CONFLICT') {
        if (!confirmation?.projectId || surface !== 'native') setConfirmation(null);
        const conflict = '记录已更新，本次操作未执行。请核对列表后重新操作。';
        setError(conflict);
        try {
          if ((await updated()) === false)
            setError(conflict + '列表读取失败，请关闭此窗口，刷新会话列表后重新操作。');
        } catch (readError) {
          setError(
            conflict +
              '列表读取失败：' +
              (readError as Error).message +
              ' 请关闭此窗口，刷新会话列表后重新操作。',
          );
        }
      } else setError((e as Error).message);
    } finally {
      actionPending.current = false;
      setBusy(false);
    }
  };
  /**
   * 按当前项目版本更新，父组件负责重新协调列表与选中项。
   * EN: Update using current project revision; parent reconciles list/selection.
   */
  const updateProject = (p: Project, changes: Record<string, unknown>) =>
    perform(async () => {
      await mutation('/projects/' + p.id, { expectedRevision: p.revision, ...changes }, 'PATCH');
      await updated();
    });
  /**
   * 运行修改使用同一版本检查；服务端拒绝后保留输入供核对。
   * EN: Run edits use the same revision checks; preserve input after server rejection.
   */
  const updateRun = (r: RunListItem, changes: Record<string, unknown>) =>
    perform(async () => {
      await mutation('/runs/' + r.id, { expectedRevision: r.revision, ...changes }, 'PATCH');
      await updated();
    });
  const archived = tab === 'archive';
  const showProjects = tab === 'projects' || archived;
  const showRuns = tab === 'runs' || archived;
  const query = searchValue.trim();
  const runsCurrent = listFilter === undefined || listFilter === JSON.stringify([query, archived]);
  const filteredProjects = showProjects
    ? projects.filter((p) => p.archived === archived && p.name.toLowerCase().includes(query.toLowerCase()))
    : [];
  const filteredRuns =
    showRuns && runsCurrent
      ? runs.filter(
          (r) =>
            r.archived === archived &&
            r.matchesQuery !== false &&
            (!!changeListQuery || `${r.title} ${r.objective}`.toLowerCase().includes(query.toLowerCase())),
        )
      : [];
  const awaitingList = (showProjects && !projectsRead) || (showRuns && (!runsCurrent || listBusy));
  const incompleteRuns = showRuns && runsCurrent && listReadCoverage && !listReadCoverage.complete;
  const showPagination =
    showRuns &&
    runsCurrent &&
    listPage &&
    listNavigate &&
    (listTrail || listPage.before || listPage.nextBefore);
  const scope = archived ? '已归档的项目或对话' : showProjects ? '项目' : '对话';
  /**
   * 绘制项目资料目录、归属、改名和空间选择，并提供归档/删除入口。删除动作携带已读版本及保存包核对信息。
   * EN: Render project directory, ownership, rename and space controls, plus archive/delete actions carrying loaded revision and archive-set verification.
   */
  const projectRow = (p: Project) => (
    <div className="management-row" key={p.id}>
      <div className="management-info">
        <strong>
          <Icon name="folder" size={15} />
          {p.name}
        </strong>
        <small
          className="workspace-manager-reading"
          role="region"
          ref={observeReadingOverflow}
          aria-label={`${p.name}完整资料目录`}
        >
          {p.workspaceRoot}
        </small>
        <span>
          {projectCount(p.id) ?? '—'} 个对话 ·{' '}
          {spaces.find((s) => s.id === p.spaceId)?.name || '未读取到所属空间名称'}
        </span>
        <ManagementOrigin
          label={`${p.name}完整项目归属`}
          values={[
            ['项目标识', p.id],
            ['已读版本', p.revision],
            ['所属空间', spaces.find((s) => s.id === p.spaceId)?.name || '未读取到所属空间名称'],
            ['空间标识', p.spaceId],
          ]}
        />
      </div>
      <div className="management-fields">
        <input
          aria-label={p.name + '的新名称'}
          maxLength={80}
          value={edits[p.id] ?? p.name}
          onChange={(e) => setEdits({ ...edits, [p.id]: e.target.value })}
          disabled={busy}
        />
        <button
          className="secondary"
          disabled={busy || !(edits[p.id] || '').trim() || edits[p.id] === p.name}
          onClick={() => void updateProject(p, { name: edits[p.id].trim() })}
        >
          改名
        </button>
        <select
          aria-label={p.name + '所属空间'}
          value={p.spaceId}
          disabled={busy}
          onChange={(e) => void updateProject(p, { spaceId: e.target.value })}
        >
          {spaces.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </div>
      <div className="management-actions">
        <button
          className="quiet-button"
          disabled={busy}
          onClick={() => void updateProject(p, { archived: !p.archived })}
        >
          {p.archived ? '恢复项目' : '归档项目'}
        </button>
        <button
          className="quiet-button danger"
          disabled={busy}
          onClick={() => {
            setArchiveConsent(undefined);
            setConfirmation({
              title: `删除项目「${p.name}」？`,
              description: `将永久删除此项目及其${projectCount(p.id) == null ? '关联对话' : ` ${projectCount(p.id)} 个对话`}、执行和产物登记数据，无法恢复。${surface === 'native' ? '项目交付计划、冻结清单和已保存文件包也会删除，请先导出需要保留的内容。' : ''}原始资料目录 ${p.workspaceRoot} 保留。`,
              projectId: surface === 'native' ? p.id : undefined,
              /**
               * 删除已确认项目时要求原生界面的保存包集合摘要，再携带项目修订提交；成功后把已删除会话标识交给父组件清理导航。
               * EN: Require an archive-set digest for native project deletion, submit the loaded revision, and return deleted run IDs for parent navigation cleanup.
               */
              action: async (expectedArchiveSetHash) => {
                if (surface === 'native' && !expectedArchiveSetHash)
                  throw Error('请先读取已保存文件包，并明确确认需要保留或放弃的内容。');
                const result = await mutation<{ deletedRunIds: string[] }>(
                  '/projects/' + p.id,
                  {
                    expectedRevision: p.revision,
                    ...(expectedArchiveSetHash ? { expectedArchiveSetHash } : {}),
                  },
                  'DELETE',
                );
                await updated({ kind: 'project', id: p.id, runIds: result.deletedRunIds });
              },
            });
          }}
        >
          删除项目
        </button>
      </div>
    </div>
  );
  /**
   * 绘制会话完整目标、归属和时间，提供改名、打开、归档及永久删除入口。管理操作使用列表中的已读修订。
   * EN: Render run objective, ownership, and time with rename, open, archive, and delete controls using the loaded list revision.
   */
  const runRow = (r: RunListItem) => (
    <div className="management-row" key={r.id}>
      <div className="management-info">
        <strong>
          <Icon name={r.kind === 'chat' ? 'chat' : 'tree'} size={15} />
          {r.title || r.objective}
        </strong>
        <span>
          {r.kind === 'chat'
            ? '独立对话 · 不绑定项目'
            : `项目：${projects.find((p) => p.id === r.projectId)?.name || '未知'}`}{' '}
          · {new Date(r.createdAt).toLocaleDateString('zh-CN')}
        </span>
        {r.kind === 'task' && projects.find((p) => p.id === r.projectId)?.archived && (
          <small>所属项目已归档，恢复项目后可继续任务。</small>
        )}
        <ManagementOrigin
          label={`${r.title || r.objective}完整对话记录`}
          values={[
            ['对话标识', r.id],
            ['已读版本', r.revision],
            ['完整目标', r.objective],
            ['项目标识', r.kind === 'chat' ? '独立对话，不绑定项目' : r.projectId || '未记录'],
            ['创建时间原值', r.createdAt],
          ]}
        />
      </div>
      <div className="management-fields">
        <input
          aria-label={'对话 ' + (r.title || r.objective) + '的新名称'}
          maxLength={160}
          disabled={busy}
          value={edits[r.id] ?? r.title ?? r.objective}
          onChange={(e) => setEdits({ ...edits, [r.id]: e.target.value })}
        />
        <button
          className="secondary"
          disabled={busy || !(edits[r.id] || '').trim() || edits[r.id] === r.title}
          onClick={() => void updateRun(r, { title: edits[r.id].trim() })}
        >
          改名
        </button>
      </div>
      <div className="management-actions">
        <button
          className="quiet-button"
          disabled={busy}
          onClick={() => {
            selectRun(r);
            close();
          }}
        >
          打开
        </button>
        <button
          className="quiet-button"
          disabled={busy}
          onClick={() => void updateRun(r, { archived: !r.archived })}
        >
          {r.archived ? '恢复对话' : '归档对话'}
        </button>
        <button
          className="quiet-button danger"
          disabled={busy}
          onClick={() =>
            setConfirmation({
              title: `删除对话「${r.title || r.objective}」？`,
              description:
                '将永久删除这段对话及其任务、消息、调用和产物登记数据，无法恢复。项目的原始资料目录保留。',
              /**
               * 以当前已读修订删除会话，成功后通知父组件协调已删除会话的选中状态和缓存。
               * EN: Delete a run using its loaded revision and notify the parent to reconcile selection and cache after success.
               */
              action: async () => {
                await mutation('/runs/' + r.id, { expectedRevision: r.revision }, 'DELETE');
                await updated({ kind: 'run', id: r.id });
              },
            })
          }
        >
          删除对话
        </button>
      </div>
    </div>
  );
  return (
    <Modal
      title="管理工作空间"
      subtitle="平级项目空间、项目归属和对话归档"
      close={close}
      wide
      busy={busy}
      className="workspace-manager-modal"
    >
      <div
        className="management-tabs"
        role="tablist"
        aria-label="管理类型"
        ref={tabsRef}
        onKeyDown={(event) => {
          const direction = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
          if (!direction && event.key !== 'Home' && event.key !== 'End') return;
          const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
          const current = tabs.indexOf(event.target as HTMLButtonElement);
          if (current < 0 || busy) return;
          event.preventDefault();
          const next =
            event.key === 'Home'
              ? 0
              : event.key === 'End'
                ? tabs.length - 1
                : (current + direction + tabs.length) % tabs.length;
          tabs[next]?.focus();
          tabs[next]?.click();
        }}
      >
        {[
          ['projects', '项目'],
          ['runs', '对话'],
          ['spaces', '项目空间'],
          ['archive', '归档'],
        ].map(([key, title]) => (
          <button
            role="tab"
            aria-selected={tab === key}
            id={`${tabId}-${key}`}
            aria-controls={`${tabId}-panel`}
            tabIndex={tab === key ? 0 : -1}
            className={tab === key ? 'active' : ''}
            key={key}
            disabled={busy}
            onClick={() => {
              setTab(key);
              changeListArchive?.(key === 'archive');
              setConfirmation(null);
              if (changeListQuery) changeListQuery('');
              else setSearch('');
            }}
          >
            {title}
          </button>
        ))}
      </div>
      <div
        className="form-body management-body"
        role="tabpanel"
        id={`${tabId}-panel`}
        aria-labelledby={`${tabId}-${tab}`}
      >
        {listError && (
          <ErrorBlock
            title="工作空间列表读取失败"
            detail={listError}
            retryLabel="重新读取列表"
            busy={busy || listBusy}
            onRetry={() =>
              void perform(async () => {
                await updated();
              })
            }
          />
        )}
        {error && (
          <p
            className="management-error"
            role="alert"
            aria-label="工作空间操作问题全文"
            ref={errorRef}
            tabIndex={-1}
          >
            {error}
          </p>
        )}
        {confirmation ? (
          <div className="delete-confirmation" role="alert" ref={confirmationRef} tabIndex={-1}>
            <h3>{confirmation.title}</h3>
            <p>{confirmation.description}</p>
            {confirmation.projectId && (
              <ProjectArchiveDeleteNotice
                key={confirmation.projectId}
                projectId={confirmation.projectId}
                disabled={busy}
                onConsent={setArchiveConsent}
              />
            )}
            <div className="management-confirm-actions">
              <button
                className="secondary"
                disabled={busy}
                onClick={() => {
                  setConfirmation(null);
                  tabsRef.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus();
                }}
              >
                保留
              </button>
              <button
                className="primary danger-confirm"
                disabled={
                  busy || (!!confirmation.projectId && archiveConsent?.projectId !== confirmation.projectId)
                }
                onClick={() =>
                  void perform(() =>
                    confirmation.action(
                      confirmation.projectId && archiveConsent?.projectId === confirmation.projectId
                        ? archiveConsent.setHash
                        : undefined,
                    ),
                  )
                }
              >
                {confirmation.title.startsWith('合并') ? '确认合并' : '确认永久删除'}
              </button>
            </div>
          </div>
        ) : (
          <>
            {tab !== 'spaces' && (
              <div className="workspace-manager-search">
                <label>
                  筛选项目或对话
                  <input
                    ref={searchInput}
                    type="search"
                    aria-label="搜索项目或对话"
                    maxLength={200}
                    placeholder="搜索名称或目标…"
                    value={searchValue}
                    onChange={(e) =>
                      changeListQuery ? changeListQuery(e.target.value) : setSearch(e.target.value)
                    }
                  />
                </label>
                {searchValue && (
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => {
                      if (changeListQuery) changeListQuery('');
                      else setSearch('');
                      searchInput.current?.focus();
                    }}
                  >
                    清除筛选
                  </button>
                )}
              </div>
            )}
            {tab === 'spaces' ? (
              <>
                {spaces.length > 0 ? (
                  <p className="workspace-manager-scope">
                    当前已读 {spaces.length} 个项目空间，各空间的项目数仅统计当前已读项目。
                  </p>
                ) : (
                  !listError && <EmptyState title={spacesRead ? '暂无项目空间' : '项目空间列表尚未读取'} />
                )}
                <form
                  className="new-space-row"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void perform(async () => {
                      await mutation('/spaces', { name: name.trim() });
                      setName('');
                      await updated();
                    });
                  }}
                >
                  <input
                    aria-label="新空间名称"
                    placeholder="例如：研究、工作、个人"
                    value={name}
                    maxLength={80}
                    onChange={(e) => setName(e.target.value)}
                    disabled={busy}
                  />
                  <button className="primary" disabled={busy || !name.trim()}>
                    <Icon name="plus" size={15} />
                    新建平级空间
                  </button>
                </form>
                {spaces.map((s) => (
                  <div key={s.id} className="management-row">
                    <div className="management-info">
                      <strong>
                        <Icon name="grid" size={15} />
                        {s.name}
                      </strong>
                      <span>
                        {projectsRead
                          ? `${projects.filter((p) => p.spaceId === s.id).length} 个已读项目`
                          : '项目列表尚未读取'}
                        {s.protected ? ' · 初始空间，保留固定入口' : ' · 平级空间'}
                      </span>
                      <ManagementOrigin
                        label={`${s.name}完整空间记录`}
                        values={[
                          ['空间标识', s.id],
                          ['已读版本', s.revision],
                        ]}
                      />
                    </div>
                    {s.protected ? (
                      <p className="field-help">
                        初始空间不可改名、删除或作为合并来源，可接收其他空间的项目。
                      </p>
                    ) : (
                      <>
                        <div className="management-fields">
                          <input
                            aria-label={s.name + '的新名称'}
                            maxLength={80}
                            value={edits[s.id] ?? s.name}
                            disabled={busy}
                            onChange={(e) => setEdits({ ...edits, [s.id]: e.target.value })}
                          />
                          <button
                            className="secondary"
                            disabled={busy || !(edits[s.id] || '').trim() || edits[s.id] === s.name}
                            onClick={() =>
                              void perform(async () => {
                                await mutation(
                                  '/spaces/' + s.id,
                                  { expectedRevision: s.revision, name: edits[s.id].trim() },
                                  'PATCH',
                                );
                                await updated();
                              })
                            }
                          >
                            改名
                          </button>
                        </div>
                        <div className="management-fields">
                          <select
                            aria-label={s.name + '合并到的空间'}
                            value={targets[s.id] || spaces.find((other) => other.protected)?.id || ''}
                            disabled={busy}
                            onChange={(e) => setTargets({ ...targets, [s.id]: e.target.value })}
                          >
                            {spaces
                              .filter((other) => other.id !== s.id)
                              .map((other) => (
                                <option key={other.id} value={other.id}>
                                  {other.name}
                                </option>
                              ))}
                          </select>
                          <p
                            className="workspace-manager-target workspace-manager-reading"
                            role="region"
                            ref={observeReadingOverflow}
                            aria-label={`${s.name}完整合并目标空间`}
                          >
                            合并目标：
                            {spaces.find(
                              (other) =>
                                other.id ===
                                (targets[s.id] || spaces.find((item) => item.protected)?.id || ''),
                            )?.name || '尚未读取目标空间名称'}
                          </p>
                          <button
                            className="secondary"
                            disabled={busy}
                            onClick={() => {
                              const targetId =
                                targets[s.id] || spaces.find((other) => other.protected)?.id || '';
                              const target = spaces.find((other) => other.id === targetId);
                              setConfirmation({
                                title: `合并「${s.name}」到「${target?.name}」？`,
                                description:
                                  '项目与对话都会保留，移入目标空间；来源空间将删除，无法恢复原空间划分。',
                                /**
                                 * 将来源空间按已读修订合并到选定目标；成功后通知父组件处理来源空间消失后的导航。
                                 * EN: Merge a source space into the chosen destination with revision checking, then reconcile navigation for the removed source space.
                                 */
                                action: async () => {
                                  await mutation('/spaces/' + s.id + '/merge', {
                                    expectedRevision: s.revision,
                                    targetId,
                                  });
                                  await updated({ kind: 'space', id: s.id });
                                },
                              });
                            }}
                          >
                            合并空间
                          </button>
                          <button
                            className="quiet-button danger"
                            disabled={busy}
                            onClick={() =>
                              setConfirmation({
                                title: `删除空间「${s.name}」？`,
                                description:
                                  '其中项目将移到初始空间，项目和对话数据保留。此空间划分将永久删除。',
                                /**
                                 * 按已读修订删除空间，由服务端迁移其项目；成功后通知父组件刷新空间选择与相关列表。
                                 * EN: Delete a space with its loaded revision, let the server relocate its projects, and refresh space selection and related lists on success.
                                 */
                                action: async () => {
                                  await mutation(
                                    '/spaces/' + s.id,
                                    { expectedRevision: s.revision },
                                    'DELETE',
                                  );
                                  await updated({ kind: 'space', id: s.id });
                                },
                              })
                            }
                          >
                            删除空间
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                ))}
              </>
            ) : (
              <>
                {awaitingList && !listError && (
                  <p className="workspace-manager-scope">正在读取当前范围的列表…</p>
                )}
                {incompleteRuns && (
                  <Notice tone="warning" title="对话列表可能不完整" role="none">
                    {listReadCoverage.unavailable} 个对话暂不可读取。
                  </Notice>
                )}
                {!filteredProjects.length &&
                  !filteredRuns.length &&
                  !awaitingList &&
                  !listError &&
                  !incompleteRuns && (
                    <EmptyState
                      title={
                        showRuns && listPage && listPage.total > 0
                          ? '当前已读页中没有符合条件的记录'
                          : query
                            ? `没有符合筛选条件的${scope}`
                            : `暂无${scope}`
                      }
                    />
                  )}
                {filteredProjects.length > 0 && (
                  <>
                    <h3>
                      {archived ? '已归档项目' : '项目'} · {filteredProjects.length} 项
                    </h3>
                    {filteredProjects.map(projectRow)}
                  </>
                )}
                {filteredRuns.length > 0 && (
                  <>
                    <h3>
                      {archived ? '已归档对话' : '对话'} · 已读 {filteredRuns.length} 个
                    </h3>
                    {filteredRuns.map(runRow)}
                  </>
                )}
                {showPagination && (
                  <Pagination label="管理对话分页" summary={`当前筛选范围共 ${listPage.total} 个可读对话`}>
                    <button disabled={busy || listBusy || !listTrail} onClick={() => listNavigate('newer')}>
                      更新会话
                    </button>
                    <button
                      disabled={busy || listBusy || !listPage.nextBefore}
                      onClick={() => listNavigate('older')}
                    >
                      更早会话
                    </button>
                    {listPage.before && (
                      <button disabled={busy || listBusy} onClick={() => listNavigate('latest')}>
                        返回最新
                      </button>
                    )}
                  </Pagination>
                )}
              </>
            )}
          </>
        )}
      </div>
      <ActionBar className="modal-footer">
        <button className="primary" disabled={busy} onClick={close}>
          完成
        </button>
      </ActionBar>
    </Modal>
  );
}
