/**
 * 展示任务及其依赖关系。
 *
 * EN: Displays tasks and their dependencies.
 *
 * 本模块按已读取的任务及依赖边绘制运行结构，单独呈现未接受的计划；层级算法服务于可视化，数据不完整或依赖成环时不声称已完成业务校验。
 * EN: Renders run structure from read tasks/edges and shows unaccepted plans separately. Ranking serves visualization and does not claim domain validation for incomplete or cyclic graphs.
 */
import { observeReadingOverflow } from './useOverflowFocusable';
import { StatusBadge, statusTone, runStatusLabels } from './StatusBadge';
import { useId } from 'react';
import type { Run, Task } from '../../../packages/contracts/src/index';
import { Icon } from './Icon';
import type { DetailReadState } from './DetailReadState';
import { getTaskReadIndex } from './TaskReadIndex';
import './task-graph.css';

export type TaskGraphDetail = DetailReadState & {
  run: Pick<
    Run,
    | 'plan'
    | 'planMode'
    | 'execution'
    | 'authorized'
    | 'acceptedPlanVersion'
    | 'status'
    | 'archived'
    | 'reason'
  >;
  tasks: Pick<Task, 'id' | 'parentTaskId' | 'spec' | 'status' | 'phase' | 'waitReason'>[];
  edges: { taskId: string; dependencyId: string }[];
};
/**
 * 将任务状态转成展示文案，对依赖失败和无进展等待补充原因；只读输入，不修改任务状态。
 * EN: Converts task status to a label, distinguishing dependency failure and no-progress waits without changing the task.
 */
const taskStatus = (task: TaskGraphDetail['tasks'][number]) =>
  task.status === 'WAITING' && task.waitReason === 'dependency_failed'
    ? '依赖阻塞'
    : task.status === 'WAITING' && task.waitReason === 'no_progress'
      ? '重复错误暂停'
      : runStatusLabels[task.status] || task.status;

/**
 * 根据已读任务和依赖边绘制分层状态图，未接受计划以候选计划单独提示，不伪造已创建子任务。
 * 任务读取不完整时明确降低图的完整性声明；selectTask 只定位现有任务，不执行状态操作。
 *
 * EN: Layers actual tasks/dependency edges while showing unaccepted plans separately, without inventing created children. Incomplete reads limit completeness claims; selectTask locates existing tasks only.
 */
export function TaskGraph({
  detail,
  archived = false,
  selectTask,
}: {
  detail: TaskGraphDetail;
  archived?: boolean;
  selectTask?: (id: string) => void;
}) {
  const id = useId();
  const tasks = detail.tasks.filter((task) => task.parentTaskId);
  const root = detail.tasks.find((task) => !task.parentTaskId);
  /**
   * 任务覆盖不完整时，界面不能把当前可见分支当作完整依赖图。
   *
   * EN: Incomplete task coverage prevents treating visible branches as a complete dependency graph.
   */
  const incomplete = detail.detailCoverage?.tasks.complete === false;
  const edgesIncomplete = detail.taskPage?.edgesComplete === false;
  const pendingPlan =
    detail.run.plan && (!detail.run.authorized || detail.run.acceptedPlanVersion !== detail.run.plan.version)
      ? detail.run.plan
      : null;
  const readOnly = archived || detail.run.archived;
  const ended = ['DONE', 'CANCELLED'].includes(detail.run.status);
  const awaitingPlan =
    pendingPlan && !readOnly && detail.run.status === 'WAITING' && detail.run.reason === 'plan';
  const taskIndex = getTaskReadIndex(detail);
  const groups = new Map<number | null, typeof tasks>();
  for (const task of tasks) {
    const phase = taskIndex.phase(task.id);
    const group = groups.get(phase);
    if (group) group.push(task);
    else groups.set(phase, [task]);
  }
  const phases = [...groups.keys()].sort((a, b) => (a ?? Infinity) - (b ?? Infinity));
  const rootLabel =
    detail.run.execution?.kind === 'docker-agent'
      ? 'Agent 终端 · 执行与验收'
      : root?.phase === 'planning'
        ? '总代理 · 需求与计划'
        : detail.run.planMode === false
          ? '总代理 · 执行与验收'
          : '总代理 · 集成与验收';
  return (
    <section className="task-graph" aria-label="任务依赖与执行状态">
      <div className="graph-root" title={root ? `${rootLabel} · ${taskStatus(root)}` : rootLabel}>
        <span className="graph-root-label">
          <Icon name="spark" size={15} />
          {rootLabel}
        </span>
        {root && <StatusBadge tone={statusTone(root.status)} label={taskStatus(root)} />}
        {!root && incomplete && <StatusBadge tone="warning" label="记录暂不可读" />}
      </div>
      {incomplete && (
        <p className="field-help">仅显示已读任务。记录不完整，全部依赖关系和已完成数量仍未知。</p>
      )}
      {edgesIncomplete && <p className="field-help">部分依赖关系暂不可读，阶段按已核实记录显示。</p>}
      {pendingPlan && !incomplete && (
        <div className="graph-single">
          {awaitingPlan
            ? pendingPlan.tasks.length
              ? `计划待接受，${pendingPlan.tasks.length} 个子任务尚未创建。`
              : '计划待接受，接受后由总代理执行。'
            : pendingPlan.tasks.length
              ? `计划已保留，${pendingPlan.tasks.length} 个子任务尚未创建。`
              : '计划已保留，尚未接受。'}
        </div>
      )}
      {!tasks.length
        ? !pendingPlan && (
            <div className="graph-single">
              {incomplete
                ? '当前未能读取子任务，不能判断是否存在或已完成。'
                : detail.taskPage
                  ? '本页没有可显示的子任务，请切换到其他页查看。'
                  : readOnly
                    ? '已归档，未创建子任务。'
                    : ended
                      ? '任务已结束，未创建子任务。'
                      : root?.phase === 'planning'
                        ? ['READY', 'RUNNING'].includes(detail.run.status) &&
                          ['READY', 'RUNNING'].includes(root.status)
                          ? '正在制定计划，子任务尚未创建。'
                          : '尚未创建子任务。'
                        : detail.run.execution?.kind === 'docker-agent'
                          ? '内部调度由 Agent 终端管理'
                          : '单 Agent 执行'}
            </div>
          )
        : phases.map((phase) => {
            const label = incomplete ? '已读任务' : phase === null ? '阶段未知' : `阶段 ${phase}`;
            return (
              <section className="graph-level" key={phase ?? 'unknown'} aria-label={label}>
                <h4 className="graph-rank">{label}</h4>
                <ul className="graph-tasks">
                  {groups.get(phase)?.map((task) => {
                    const dependencies = taskIndex.dependencies(task.id);
                    return (
                      <li className="graph-node" key={task.id}>
                        <span className="graph-status" data-status={task.status.toLowerCase()}>
                          <span className={'status-dot ' + task.status.toLowerCase()} aria-hidden="true" />
                          {taskStatus(task)}
                        </span>
                        <p
                          className="graph-task-title"
                          id={`${id}-${task.id}`}
                          role="region"
                          aria-label="任务完整名称"
                          ref={observeReadingOverflow}
                        >
                          {task.spec.title}
                        </p>
                        {dependencies.length > 0 && (
                          <details className="graph-dependencies">
                            <summary>
                              {incomplete || edgesIncomplete ? '已列依赖' : '依赖'} {dependencies.length} 项
                            </summary>
                            <div
                              className="graph-dependency-reading"
                              role="region"
                              aria-label="依赖任务完整名称"
                              ref={observeReadingOverflow}
                            >
                              <ul>
                                {dependencies.map(({ reference, task: dependency }) => (
                                  <li key={reference}>
                                    {!dependency?.title ? (
                                      '依赖记录暂不可读'
                                    ) : selectTask && !dependency.onPage ? (
                                      <button
                                        type="button"
                                        className="text-button graph-dependency-link"
                                        onClick={() => selectTask(dependency.id)}
                                      >
                                        {dependency.title}
                                      </button>
                                    ) : (
                                      dependency.title
                                    )}
                                    {dependency?.title && !dependency.onPage && (
                                      <span className="graph-dependency-site">
                                        {dependency.status
                                          ? `（其他页 · ${runStatusLabels[dependency.status]}）`
                                          : '（其他页 · 状态未知）'}
                                      </span>
                                    )}
                                  </li>
                                ))}
                              </ul>
                            </div>
                          </details>
                        )}
                        {selectTask &&
                          (['FAILED', 'CANCELLED'].includes(task.status) ||
                            ['dependency_failed', 'no_progress'].includes(task.waitReason || '')) && (
                            <button
                              type="button"
                              className="text-button"
                              aria-describedby={`${id}-${task.id}`}
                              onClick={() => selectTask(task.id)}
                            >
                              查看原因与恢复
                            </button>
                          )}
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}
      <small className="graph-caption">
        {incomplete
          ? '修复后重试读取，原任务与运行状态保持不变'
          : edgesIncomplete
            ? '根据已核实的依赖显示任务阶段'
            : awaitingPlan
              ? '接受计划后按依赖顺序创建并执行子任务'
              : pendingPlan
                ? '保留计划供查看，子任务尚未创建'
                : readOnly || ended
                  ? '已保存任务依赖与状态记录'
                  : '任务按依赖顺序推进'}
      </small>
    </section>
  );
}
