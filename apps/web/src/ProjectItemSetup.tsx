/**
 * 配置项目交付项。
 * 将交付项目标和运行设置组合为启动草稿，复用验证和缓存写入；不直接创建或更换该交付项的当前运行。
 * EN: Edits task creation derived from a delivery item. Combines a deliverable objective and run settings into a launch draft with shared validation/cache writes, without directly creating or replacing its current run.
 */
import { observeReadingOverflow } from './useOverflowFocusable';
import { useId, useRef, useState } from 'react';
import type { ContextPolicy } from '../../../packages/contracts/src/index';
import { RunModal } from './RunSetupModal';
import { readRunSetupDraft, writeRunSetupDraft, type RunSetupDraft } from './RunSetupDraft';
import type { SelectableProvider, ModelChoice } from './ModelPicker';
import {
  projectBoardKey,
  readProjectBoardDraft,
  writeProjectBoardDraft,
  type ProjectBoardDraft,
} from './ProjectBoardDraft';
import type { WorkbenchCache } from './WorkbenchCache';
import { Modal } from './Modal';
import './project-item-setup.css';

/**
 * 编辑从交付项派生的创建草稿，初始目标与标准固定于打开时读取的 launch。
 * 每次回写核对缓存中的 launch 仍等于本组件上次保存结果；其他页面修改或移除来源时
 * 保留当前表单并阻止提交。实际创建交给父级，提交体与保存后的 launch 一起传递。
 * EN: Initial objective/criteria come from opening-time launch. Every write compares cached launch to the last persisted value; changes/removal elsewhere preserve current form and block submit. Parent creates from payload and persisted launch together.
 */
export function ProjectItemSetup({
  projectId,
  projectName,
  cache,
  providers,
  modelChoice,
  contextPolicy,
  close,
  settings,
  submit,
  busy,
}: {
  projectId: string;
  projectName: string;
  cache: WorkbenchCache;
  providers: SelectableProvider[];
  modelChoice: ModelChoice;
  contextPolicy: ContextPolicy;
  busy: boolean;
  close: () => void;
  settings: () => void;
  submit: (body: Record<string, unknown>, launch: NonNullable<ProjectBoardDraft['launch']>) => void;
}) {
  const headingId = useId(),
    objectiveHelpId = useId();
  const [error, setError] = useState('');
  const first = useRef<
    { launch?: ProjectBoardDraft['launch']; initial?: RunSetupDraft; error?: string } | undefined
  >(undefined);
  if (!first.current) {
    try {
      const launch = readProjectBoardDraft(cache.get(projectBoardKey(projectId))).launch;
      first.current = { launch, initial: readRunSetupDraft(launch?.setupRaw) };
    } catch (issue) {
      first.current = { error: issue instanceof Error ? issue.message : '创建草稿无法读取' };
    }
  }
  const [objective, setObjective] = useState(first.current.launch?.objective || '');
  const launch = first.current.launch;
  const lastSaved = useRef(launch);
  /**
   * 用最新缓存执行比较再写入，规范化读回值作为下一次比较基线。
   * EN: Compare/write newest cache, using normalized read-back as next baseline.
   */
  const saveLaunch = (patch: Partial<NonNullable<ProjectBoardDraft['launch']>>) => {
    const current = readProjectBoardDraft(cache.get(projectBoardKey(projectId))).launch;
    if (!launch || !current || JSON.stringify(current) !== JSON.stringify(lastSaved.current))
      throw Error('创建来源草稿已变化或移除，请返回项目工作台核对。当前表单仍保留。');
    const next = { ...current, ...patch };
    writeProjectBoardDraft(cache, projectId, (value) => ({ ...value, launch: next }));
    /**
     * 比较规范化持久形状，setupRaw 可改变键顺序。
     * EN: Compare normalized persisted shapes: adding setupRaw can change object key order.
     */
    lastSaved.current = readProjectBoardDraft(cache.get(projectBoardKey(projectId))).launch;
    return lastSaved.current;
  };
  /**
   * 序列化运行设置后保存交付项启动草稿；成功返回更新值，验证或持久化失败时发布错误并返回undefined。
   * EN: Serializes run setup and saves the deliverable launch draft, returning the updated value on success or exposing validation/persistence errors and returning undefined.
   */
  const save = (setup: RunSetupDraft): NonNullable<ProjectBoardDraft['launch']> | undefined => {
    try {
      const raw = writeRunSetupDraft(setup);
      const next = saveLaunch({ objective, setupRaw: raw });
      setError('');
      return next;
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : '创建草稿保存失败');
    }
  };
  if (first.current.error || !launch)
    return (
      <Modal title="从交付项创建任务" close={close}>
        <div className="form-body project-item-setup-error">
          <p
            className="field-error project-item-setup-reading"
            role="alert"
            ref={observeReadingOverflow}
            aria-label="交付项创建草稿读取错误全文"
          >
            {first.current.error || '没有可用的交付项创建草稿，请返回项目工作台。'}
          </p>
        </div>
      </Modal>
    );
  return (
    <RunModal
      providers={providers}
      objective={objective}
      kind="task"
      projectId={projectId}
      projectName={projectName}
      initial={first.current.initial}
      initialRequirements={{
        deliverables: launch.deliverables,
        acceptanceCriteria: launch.acceptanceCriteria,
      }}
      modelChoice={modelChoice}
      contextPolicy={contextPolicy}
      close={close}
      busy={busy}
      changed={(setup) => {
        save(setup);
      }}
      submitDisabled={!objective.trim() || !!error}
      beforeForm={
        <section className="project-item-setup" aria-labelledby={headingId}>
          <h3 id={headingId}>从交付项创建</h3>
          <p className="field-help">来源交付项</p>
          <p
            className="project-item-setup-reading project-item-setup-title"
            role="region"
            ref={observeReadingOverflow}
            aria-label="来源交付项完整名称"
          >
            {launch.title}
          </p>
          <dl className="project-item-setup-versions">
            <div>
              <dt>来源项目计划</dt>
              <dd>版本 {launch.expectedRevision}</dd>
            </div>
            <div>
              <dt>来源交付项标准</dt>
              <dd>版本 {launch.itemRevision}</dd>
            </div>
          </dl>
          <p className="field-help">
            核对目标、交付物、权限与预算后明确创建。允许调整本次执行要求；创建只关联为候选，不代表已符合项目标准。
          </p>
          <p className="project-item-setup-state" id={`${objectiveHelpId}-state`}>
            {busy
              ? '正在处理本次任务配置，请等待。'
              : error
                ? '本次表单尚未写回工作台草稿，请核对保存问题后重试。'
                : !objective.trim()
                  ? '目标尚未填写有效内容，暂不可创建任务。'
                  : '目标已填写；仍需核对下方配置并明确创建任务。'}
          </p>
          {first.current.initial && (
            <p className="field-help project-item-setup-restored" role="status">
              已恢复上次保存的创建配置。本次交付物和验收标准采用下方表单中的保留值，可继续编辑；不会自动替换为项目标准。
            </p>
          )}
          <label className="project-item-setup-objective">
            本次任务目标
            <textarea
              value={objective}
              maxLength={20000}
              rows={5}
              aria-describedby={`${objectiveHelpId} ${objectiveHelpId}-state`}
              aria-invalid={!objective.trim() || undefined}
              onChange={(e) => {
                const value = e.target.value;
                setObjective(value);
                try {
                  saveLaunch({ objective: value });
                  setError('');
                } catch (issue) {
                  setError(issue instanceof Error ? issue.message : '目标草稿保存失败');
                }
              }}
            />
          </label>
          <p className="field-help project-item-setup-counter" id={objectiveHelpId}>
            {objective.length} / 20000 字符
            {!objective.trim() && ' · 请填写非空白的任务目标'}
          </p>
          {error && (
            <p
              className="field-error project-item-setup-reading"
              role="alert"
              ref={observeReadingOverflow}
              aria-label="交付项创建草稿保存错误全文"
            >
              {error}
            </p>
          )}
        </section>
      }
      settings={(setup) => {
        if (save(setup)) settings();
      }}
      submit={(body, setup) => {
        const saved = save(setup);
        if (saved) submit(body, saved);
      }}
    />
  );
}
