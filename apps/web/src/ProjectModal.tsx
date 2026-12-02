import { useEffect, useRef, useState } from 'react';
import type { Project, ProjectSpace } from '../../../packages/contracts/src/index';
import { ActionBar } from './ActionBar';
import { Icon } from './Icon';
import { Modal } from './Modal';
import { useSurfaceClient } from './SurfaceClientContext';

/**
 * 新建项目先检查本机目录，再允许提交规范化路径和 Git 基线。目录选择器与检查请求
 * 使用同一递增序号互斥，关闭或卸载时取消；自动名称只在用户尚未编辑名称时填写。
 * EN: Check local directory before project creation and submit normalized path/Git baseline. Chooser/check share sequence, cancel/invalidate on close/unmount, and auto-name only while name untouched.
 */
export function ProjectModal({
  spaces,
  projects,
  initialSpaceId,
  close,
  busy,
  submit,
}: {
  spaces: ProjectSpace[];
  projects: Project[];
  initialSpaceId: string;
  close: () => void;
  busy: boolean;
  submit: (body: any) => void;
}) {
  const { api } = useSurfaceClient();
  const [name, setName] = useState(''),
    [root, setRoot] = useState(''),
    [baseline, setBaseline] = useState('HEAD'),
    [spaceId, setSpaceId] = useState(initialSpaceId);
  const [folder, setFolder] = useState<any>(),
    [inspecting, setInspecting] = useState(false),
    [choosing, setChoosing] = useState(false),
    [error, setError] = useState('');
  const mounted = useRef(true),
    readSequence = useRef(0),
    inspection = useRef<{ sequence: number; controller: AbortController } | null>(null),
    chooser = useRef<number | null>(null),
    nameEdited = useRef(false),
    creating = useRef(busy);
  creating.current = busy;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      readSequence.current++;
      inspection.current?.controller.abort();
      inspection.current = null;
      chooser.current = null;
    };
  }, []);
  /**
   * 同时失效原生选择器结果和可取消的目录检查，防止关闭后回填表单。
   * EN: Invalidate both native chooser and cancellable directory checks to prevent post-close form updates.
   */
  const cancelRead = () => {
    readSequence.current++;
    inspection.current?.controller.abort();
    inspection.current = null;
    chooser.current = null;
    setInspecting(false);
    setChoosing(false);
    setError('');
  };
  /**
   * 项目创建中保持弹窗；其余情况下先取消在途目录读取再关闭，阻止迟到结果更新已关闭界面。
   * EN: Keep the dialog open during project creation; otherwise cancel in-flight directory reading before closing to prevent late UI updates.
   */
  const closeProject = () => {
    if (creating.current) return;
    cancelRead();
    close();
  };
  const existing = projects.find(
    (item) =>
      item.spaceId === spaceId && item.workspaceRoot.toLowerCase() === folder?.workspaceRoot?.toLowerCase(),
  );
  /**
   * 检查服务器实际可用的工作区根路径；只发布当前序号的结果，失败保留错误供用户处理。
   * EN: Check server-usable root and publish only current-sequence results; preserve errors for correction.
   */
  const inspect = async (directory: string) => {
    if (creating.current || inspection.current || chooser.current !== null || !mounted.current) return;
    const sequence = ++readSequence.current,
      controller = new AbortController();
    inspection.current = { sequence, controller };
    /**
     * 同时核对组件存活、读取取消信号和请求序号，仅接收当前目录读取结果。
     * EN: Accept directory results only while mounted, not aborted, and still associated with the current read sequence.
     */
    const current = () => mounted.current && !controller.signal.aborted && readSequence.current === sequence;
    setInspecting(true);
    setError('');
    setFolder(undefined);
    try {
      const info = await api('/projects/inspect', { workspaceRoot: directory }, 'POST', controller.signal);
      if (!current()) return;
      setRoot(info.workspaceRoot);
      if (!nameEdited.current) setName(info.name.slice(0, 80));
      setBaseline('HEAD');
      setFolder(info);
    } catch (e) {
      if (current()) setError((e as Error).message);
    } finally {
      if (inspection.current?.sequence === sequence) {
        inspection.current = null;
        if (mounted.current) setInspecting(false);
      }
    }
  };
  /**
   * 原生目录选择不能被 AbortController 取消，故用序号和 mounted 双重检查丢弃迟到结果。
   * EN: Native chooser is not abortable, so sequence and mounted checks discard late results.
   */
  const chooseFolder = async () => {
    if (creating.current || inspection.current || chooser.current !== null || !window.elysia) return;
    const sequence = ++readSequence.current;
    chooser.current = sequence;
    setChoosing(true);
    setError('');
    try {
      const directory = await window.elysia.chooseDirectory();
      if (!mounted.current || readSequence.current !== sequence || creating.current) return;
      chooser.current = null;
      setChoosing(false);
      if (directory) {
        setRoot(directory);
        await inspect(directory);
      }
    } catch (e) {
      if (mounted.current && readSequence.current === sequence) setError((e as Error).message);
    } finally {
      if (chooser.current === sequence) {
        chooser.current = null;
        if (mounted.current) setChoosing(false);
      }
    }
  };
  return (
    <Modal
      title="新建项目"
      subtitle="选择资料目录与所属项目空间，再在项目下新建任务"
      close={closeProject}
      busy={busy}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (
            creating.current ||
            inspecting ||
            choosing ||
            inspection.current ||
            chooser.current !== null ||
            !folder ||
            !name.trim()
          )
            return;
          submit({ name, workspaceRoot: root, spaceId, ...(folder?.gitAvailable ? { baseline } : {}) });
        }}
      >
        <div className="form-body">
          <label>
            所属项目空间
            <select
              aria-label="新项目所属空间"
              value={spaceId}
              disabled={busy}
              onChange={(e) => setSpaceId(e.target.value)}
            >
              {spaces.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="folder-picker"
            disabled={busy || inspecting || choosing || !window.elysia}
            onClick={() => void chooseFolder()}
          >
            <Icon name="folder" size={25} />
            <strong>选择本机文件夹</strong>
            <span>代码仓库、文档或资料目录</span>
          </button>
          {!window.elysia && (
            <p className="field-help">命令行模式可填写下方路径；桌面入口支持系统文件夹选择。</p>
          )}
          <label>
            文件夹路径
            <div className="folder-path-row">
              <input
                required
                value={root}
                disabled={busy || choosing}
                onChange={(e) => {
                  cancelRead();
                  setRoot(e.target.value);
                  setFolder(undefined);
                }}
                placeholder="D:\项目或资料目录"
              />
              <button
                type="button"
                className="secondary"
                disabled={busy || inspecting || choosing || !root.trim()}
                onClick={() => void inspect(root)}
              >
                读取目录
              </button>
            </div>
          </label>
          {choosing && <p>正在选择文件夹…</p>}
          {inspecting && (
            <p>
              正在读取文件夹…{' '}
              <button type="button" className="text-button" disabled={busy} onClick={cancelRead}>
                取消读取
              </button>
            </p>
          )}
          {error && (
            <p className="inline-warning" role="alert">
              {error}
            </p>
          )}
          {folder && (
            <div className="folder-inspection">
              <strong>
                {existing
                  ? existing.archived
                    ? '该空间中已有归档项目，可打开后恢复'
                    : '当前空间中已有此项目，点击下方按钮即可打开'
                  : folder.gitAvailable
                    ? '已识别 Git 项目'
                    : '已识别本机文件夹'}
              </strong>
              <p className="field-help">
                {folder.gitAvailable
                  ? '根据 Git 基线创建任务目录，保留主目录中的未提交改动。'
                  : folder.gitRoot
                    ? '当前目录是仓库子目录或还没有提交；代理可读取资料，并在独立任务目录生成结果。'
                    : '代理可读取此目录中的资料，并在独立任务目录生成结果。'}
              </p>
              <div className="folder-entries">
                {folder.entries.map((e: any) => (
                  <span key={e.name}>
                    {e.directory ? '▸ ' : ''}
                    {e.name}
                  </span>
                ))}
              </div>
            </div>
          )}
          <label>
            项目名称
            <input
              required
              value={name}
              disabled={busy}
              onChange={(e) => {
                nameEdited.current = true;
                setName(e.target.value);
              }}
              placeholder="例如：我的研究项目"
            />
          </label>
          {folder?.gitAvailable && (
            <label>
              Git 基线
              <input
                required
                value={baseline}
                disabled={busy}
                onChange={(e) => setBaseline(e.target.value)}
              />
              <span className="field-help">解析并保存具体 commit，不复制主目录的未提交改动。</span>
            </label>
          )}
        </div>
        <ActionBar className="modal-footer">
          <button type="button" className="secondary" disabled={busy} onClick={closeProject}>
            取消
          </button>
          <button className="primary" disabled={busy || inspecting || choosing || !folder || !name.trim()}>
            {existing ? '打开已有项目' : '打开文件夹作为项目'}
            <Icon name="arrow" size={15} />
          </button>
        </ActionBar>
      </form>
    </Modal>
  );
}
