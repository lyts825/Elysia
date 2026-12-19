/**
 * 处理运行反馈的数据和状态。
 * 从运行状态、当前问题和速率等待记录推导可用反馈及恢复提示，区分读取不足和执行暂停；不自行恢复运行。
 * EN: Derives run feedback and available next actions. Derives feedback/resume notices from run state, current questions, and rate waits, distinguishing incomplete reads from paused execution without resuming runs itself.
 */
import type { Event, Operation, RequestRecord, Run, Task } from '../../../packages/contracts/src/index';
import type { CurrentQuestion, RunCurrentQuestions } from '../../../packages/contracts/src/run-reads';
import type { TaskPageSummary } from '../../../packages/contracts/src/task-pages';
import { detailReadReason, type DetailReadState } from './DetailReadState';
import { getTaskReadIndex, type DependencyReadiness } from './TaskReadIndex';

type FeedbackDetail = DetailReadState & {
  run: Run;
  tasks: Task[];
  operations: Operation[];
  requests?: RequestRecord[];
  unknownRequestCount?: number;
  events: Event[];
  currentQuestions?: RunCurrentQuestions;
  edges?: { taskId: string; dependencyId: string }[];
};
export type RunFeedback = {
  text: string;
  displayStatus?: 'WAITING';
  action?:
    | 'usage'
    | 'artifacts'
    | 'plan'
    | 'reply'
    | 'questions'
    | 'archive'
    | 'limits'
    | 'settings'
    | 'new'
    | 'tasks';
  control?: 'pause' | 'resume' | 'retry';
  resumeTaskId?: string;
  blockedTaskId?: string;
  limit?: {
    code: string;
    message: string;
    explanation: string;
    recheck: boolean;
    tasks: { id: string; title: string; code: string; message: string }[];
  };
};
const limitCodes =
  /^(?:TIME_BUDGET|STEP_LIMIT|REQUEST_BUDGET|TOKEN_BUDGET|COST_BUDGET|CONTEXT_LIMIT|ACCOUNT_TOKEN_LIMIT)$/;

type QuestionDetail = Pick<FeedbackDetail, 'tasks' | 'events' | 'currentQuestions' | 'taskPage'> & {
  run?: Run;
};
/**
 * 判断运行是否已结束、取消或由终端执行器托管；这些状态不再显示活动原生运行的问题覆盖提示。
 * EN: Detects completed, cancelled, or terminal-executor runs, which no longer need active native-run question-coverage warnings.
 */
const questionsInactive = (detail: Pick<QuestionDetail, 'run'>) =>
  !!detail.run &&
  (['DONE', 'CANCELLED'].includes(detail.run.status) || detail.run.execution?.kind === 'docker-agent');

/**
 * 仅为活动原生运行返回问题覆盖不足文案；空字符串表示没有需要额外展示的读取提示。
 * EN: Return question-coverage warnings for active native runs only; empty text means no extra read notice.
 */
export function currentQuestionsReadNotice(detail: Pick<QuestionDetail, 'run' | 'currentQuestions'>) {
  /**
   * 仅活动运行显示覆盖不足提示；截断与读取故障使用不同文案。
   * EN: Only active runs show incomplete coverage; distinguish limit truncation from read failures.
   */
  if (questionsInactive(detail) || detail.currentQuestions?.coverage.complete !== false) return '';
  return detail.currentQuestions.coverage.limited
    ? '部分待答问题超出单次核对范围，暂无法完整确认；已有输入和任务状态保持。'
    : '部分待答问题记录暂时无法读取，可重试读取；已有输入和任务状态保持。';
}

/**
 * 当前问题投影覆盖整次运行，本页已读状态可核对已回答的问题。
 * 旧服务端使用反向事件读取，遇到离开等待状态的记录即停止。
 * EN: The current-question projection covers the run. Visible task states can confirm that a question has already been answered. Legacy event reads stop when the task leaves its waiting state.
 */
export function currentQuestions(detail: QuestionDetail): CurrentQuestion[] {
  /**
   * 新服务端的当前问题投影优先；旧服务端才从最近事件向前查找。
   * EN: Prefer server current-question projection; only old servers fall back to recent events.
   */
  if (questionsInactive(detail)) return [];
  const waiting = detail.tasks.filter(
    (item) =>
      item.status === 'WAITING' &&
      item.waitReason === 'user' &&
      (!detail.run || item.runId === detail.run.id),
  );
  /**
   * 显式空投影关闭旧问题，只有缺少此字段的旧服务端
   * EN: An explicit empty projection closes older questions. Only older servers
   */
  /**
   * 使用近期事件兼容路径。
   * EN: without this field use the recent-event compatibility path.
   */
  if (detail.currentQuestions !== undefined) {
    const taskIds = new Set(waiting.map((task) => task.id));
    const pageIds = detail.taskPage && new Set(detail.tasks.map((task) => task.id));
    return [...detail.currentQuestions.items]
      .filter((question) => taskIds.has(question.taskId) || (pageIds && !pageIds.has(question.taskId)))
      .sort((a, b) => a.seq - b.seq);
  }
  const questions: CurrentQuestion[] = [];
  for (const task of waiting) {
    for (let index = detail.events.length - 1; index >= 0; index--) {
      const event = detail.events[index];
      const payload = event.payload as {
        status?: string;
        waitReason?: string;
        taskId?: string;
        questions?: unknown;
      } | null;
      if (
        event.type === 'task.updated' &&
        event.taskId === task.id &&
        (payload?.status !== 'WAITING' || payload.waitReason !== 'user')
      )
        break;
      if (event.type !== 'decision.required' || (event.taskId || payload?.taskId) !== task.id) continue;
      const values = Array.isArray(payload?.questions)
        ? payload.questions.filter((value): value is string => typeof value === 'string' && !!value.trim())
        : [];
      if (!values.length) continue;
      questions.push({
        eventId: event.eventId,
        taskId: task.id,
        title: task.spec.role === 'coordinator' ? '总代理' : task.spec.title,
        questions: values,
        seq: event.seq,
      });
      break;
    }
  }
  return questions.sort((a, b) => a.seq - b.seq);
}

/**
 * 解析可信的正数恢复时间；明确出现新版 rateLimit 字段时不回退 result 中的旧值。
 * EN: Parse a valid positive resume time; explicit new rateLimit prevents fallback to stale result values.
 */
type RateRecord = Pick<Task, 'rateLimit' | 'result'>;

export function rateResumeAt(task: RateRecord): number | null {
  /**
   * 兼容旧任务的 result.resumeAt，同时优先使用明确的速率限制记录。
   * EN: Prefer explicit rate-limit records while supporting legacy result.resumeAt.
   */
  const value =
    task.rateLimit === undefined
      ? (task.result as { resumeAt?: unknown } | null)?.resumeAt
      : task.rateLimit?.resumeAt;
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * 把限流来源、恢复时间、自动执行资格及依赖状态组合为展示文本。
 * now 由外层计时器传入；本函数只计算提示，不负责计时或安排真正重试。
 * EN: Combine rate source/time, automatic eligibility, and dependencies into display text. Outer timer supplies now; this function neither schedules nor performs retry.
 */
export function rateWaitText(
  task: RateRecord,
  automatic: boolean,
  now = Date.now(),
  dependenciesReady: DependencyReadiness | boolean = 'ready',
): string {
  /**
   * 暂停或依赖未就绪时不承诺自动重试；倒计时只用于展示。
   * EN: Paused or blocked dependencies do not promise automatic retry; countdown is presentation only.
   */
  const resumeAt = rateResumeAt(task);
  const providerWait = task.rateLimit?.source === 'provider';
  const label = providerWait ? '模型服务暂时受限' : '账号速率受限';
  if (!automatic) return `${providerWait ? '等待模型服务重试' : '等待账号额度'}，运行恢复后再检查`;
  if (dependenciesReady === 'unknown') return '前置任务状态暂不可确认，请重试读取后检查';
  if (!dependenciesReady || dependenciesReady === 'waiting') return '等待前置任务完成，再按记录时间重新检查';
  if (resumeAt === null) return `${label}，未记录重试时间`;
  const seconds = Math.max(0, Math.ceil((resumeAt - now) / 1000));
  if (!seconds) return '等待时间已到，待重新调度';
  const duration = seconds >= 60 ? `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒` : `${seconds} 秒`;
  return `${label}，约 ${duration}后自动重试`;
}

/**
 * 仅未分页的详情从本地完整任务集合归纳全局状态。
 * EN: Only unpaged details derive run-wide state from their complete task collection.
 */
function summarizeUnpagedTasks(detail: FeedbackDetail): TaskPageSummary {
  const { run, tasks, requests, operations } = detail;
  const index = getTaskReadIndex(detail);
  const statusCounts: TaskPageSummary['statusCounts'] = {};
  const waitingCounts: TaskPageSummary['waitingCounts'] = Object.create(null);
  const blocked: TaskPageSummary['blocked'] = {
    local: null,
    stale: null,
    noProgress: null,
    dependency: null,
  };
  const limits: TaskPageSummary['limits'] = { total: 0, tasks: [] };
  const rate: TaskPageSummary['rate'] = {
    total: 0,
    waiting: 0,
    timed: 0,
    rootTimed: false,
    next: null,
    unknownDependencies: 0,
  };
  for (const task of tasks) {
    if (run.limits?.scheduling === 'async' && task.contractVersion !== run.contract.version) continue;
    const reference = { id: task.id, title: task.spec.title };
    statusCounts[task.status] = (statusCounts[task.status] ?? 0) + 1;
    const waiting = task.status === 'WAITING';
    if (task.waitReason === 'dependency_failed' || task.waitReason === 'no_progress')
      blocked.local ??= reference;
    if (waiting && task.waitReason) {
      waitingCounts[task.waitReason] = (waitingCounts[task.waitReason] ?? 0) + 1;
      if (task.waitReason === 'limit') {
        limits.tasks.push(reference);
        limits.total++;
      }
      if (task.waitReason === 'no_progress') blocked.noProgress ??= reference;
      if (task.waitReason === 'dependency_failed') {
        const causes = task.dependencyBlock?.causes ?? [];
        blocked.dependency ??= { ...reference, hasCauses: !!causes.length };
        if (causes.some((cause) => cause.reason === 'stale_contract')) blocked.stale ??= reference;
      }
    }
    const rateWaiting = waiting && task.waitReason === 'rate_limit';
    const isRoot = task.id === run.rootTaskId;
    if (rateWaiting) rate.waiting++;
    const resumeAt = rateResumeAt(task);
    if (isRoot && (rateWaiting || task.status === 'READY')) rate.rootTimed = resumeAt !== null;
    const rootWait =
      isRoot && task.status === 'READY' && run.status === 'WAITING' && run.reason === 'rate_limit';
    if (!rateWaiting && !rootWait) continue;
    rate.total++;
    if (resumeAt === null) continue;
    rate.timed++;
    const readiness = index.dependencyReadiness(task.id);
    if (readiness === 'unknown') rate.unknownDependencies++;
    if (readiness === 'ready' && (!rate.next || resumeAt < rate.next.resumeAt))
      rate.next = { ...reference, resumeAt, source: task.rateLimit?.source };
  }
  const operationCounts = { uncertain: 0, uncertainActive: 0, intent: 0 };
  for (const operation of operations) {
    if (operation.status === 'INTENT') operationCounts.intent++;
    if (operation.status !== 'UNCERTAIN') continue;
    operationCounts.uncertain++;
    if (!['DONE', 'CANCELLED'].includes(index.anchor(operation.taskId)?.status ?? ''))
      operationCounts.uncertainActive++;
  }
  return {
    complete: true,
    statusCounts,
    waitingCounts,
    blocked,
    limits,
    rate,
    operations: operationCounts,
    requests: {
      unknownTaskIds: [],
      unknown:
        detail.unknownRequestCount ?? requests?.filter((record) => record.status === 'UNKNOWN').length ?? 0,
      reserved: requests?.filter((record) => record.status === 'RESERVED').length ?? 0,
    },
  };
}

/**
 * 运行级倒计时始终使用整次运行的限流状态。
 * EN: Run-level countdowns use rate waits from the whole run.
 */
export function hasRunRateWait(detail: Pick<FeedbackDetail, 'run' | 'tasks' | 'taskPage'>) {
  const { run, taskPage, tasks } = detail;
  if (run.reason === 'rate_limit') return true;
  if (!['READY', 'RUNNING'].includes(run.status)) return false;
  return taskPage?.summary
    ? !!taskPage.summary.rate.waiting
    : tasks.some(
        (task) =>
          task.status === 'WAITING' &&
          task.waitReason === 'rate_limit' &&
          (run.limits?.scheduling !== 'async' || task.contractVersion === run.contract.version),
      );
}

/**
 * 将运行、任务、请求和操作记录归纳为一个优先级明确的状态提示与可用动作。
 * 读取不完整、归档和终态先处理；副作用核验、预算、依赖和用户问题再决定动作。
 * control/action 是界面建议，实际恢复或重试仍必须由服务端核验，不能据此绕过预算。
 * EN: Prioritize run/task/request/operation feedback. Incomplete reads/archive/terminal states come first, followed by uncertain effects, budgets, dependencies, and questions. control/action suggest UI only; server revalidates resume/retry and budgets.
 */
export function getRunFeedback(detail: FeedbackDetail, archived: boolean, now = Date.now()): RunFeedback {
  /**
   * 详情不完整和归档状态优先，其余状态再决定可展示的操作与原因。
   * EN: Handle incomplete detail and archive first, then determine actions/reasons.
   */
  if (detailReadReason(detail))
    return { text: '部分执行记录无法读取；请查看读取提示并重试，运行状态保持原记录' };
  const { run, tasks, events, taskPage } = detail;
  const noun = run.kind === 'chat' ? '独立对话' : '任务';
  const terminal = run.status === 'DONE' || run.status === 'CANCELLED';
  if (archived)
    return {
      text: terminal ? `已归档，恢复后可查看记录；继续工作请新建${noun}` : '已归档，恢复归档后可继续',
      action: 'archive',
    };
  if (run.status === 'CANCELLED') return { text: `已取消，记录保留；继续工作可新建${noun}`, action: 'new' };
  if (run.status === 'DONE') return { text: '交付已完成，可查看产物与验证记录', action: 'artifacts' };
  const summary = taskPage ? taskPage.summary : summarizeUnpagedTasks(detail);
  if (!summary || summary.complete === false)
    return { text: '全量任务状态暂不可确认，可重试读取并查看本页任务', action: 'tasks' };
  const { statusCounts, waitingCounts, blocked, limits, rate, requests, operations } = summary;
  const root = tasks.find((task) => task.id === run.rootTaskId);
  const running = !!((statusCounts.READY ?? 0) + (statusCounts.RUNNING ?? 0));
  const active = running || !!statusCounts.VERIFYING;
  const pauseAllowed = ['READY', 'RUNNING'].includes(run.status);
  const blockedTask = blocked.stale ?? blocked.noProgress ?? blocked.dependency;
  const unverified = !!(requests.unknown || operations.uncertainActive);
  if (run.reason === 'peer_review_limit' || waitingCounts.peer_review_limit)
    return { text: '评审轮次已用完，查看意见并新建任务继续；恢复不会重置轮次', action: 'tasks' };
  if (detail.localExecutionStopped || detail.executionHold) {
    if (requests.unknown || operations.uncertain)
      return {
        text: '本机调度已停止；请先核验未确定的请求或操作，再恢复执行',
        action: operations.uncertain ? 'artifacts' : 'usage',
      };
    if (run.reason === 'plan') return { text: '本机调度已停止；请先核对待接受的计划', action: 'plan' };
    if (blocked.local)
      return {
        text: '本机调度已停止。恢复后将按已有授权继续可恢复的分支，累计预算保持。',
        control: 'resume',
        action: 'tasks',
        blockedTaskId: blocked.local.title ? blocked.local.id : undefined,
      };
    return { text: '本机调度已停止，记录已可读取；明确恢复后才继续，累计预算保持', control: 'resume' };
  }

  const uncertain = operations.uncertainActive;
  if (run.reason === 'limit' || limits.total) {
    const expired = !!run.startedAt && now - run.startedAt >= run.limits.maxMinutes * 60000;
    const targets = limits.total ? limits.tasks : root ? [{ id: root.id, title: root.spec.title }] : [];
    const total = limits.total || targets.length;
    const partialLimits = total > targets.length || targets.some((target) => !target.title);
    const currentLimits = targets.map((task) => {
      /**
       * 仅关联当前这次 limit 等待期间的限制事件，不能把上次已解除的错误套到现状态。
       * EN: Associate limits with the current waiting period, never an already-cleared earlier error.
       */
      let waitingFrom = -1;
      for (let index = events.length - 1; index >= 0; index--) {
        const item = events[index];
        if (item.type !== 'task.updated' || item.taskId !== task.id) continue;
        const state = item.payload as Partial<Task> | null;
        if (state?.status !== 'WAITING' || state.waitReason !== 'limit') {
          if (waitingFrom < 0) waitingFrom = index + 1;
          break;
        }
        waitingFrom = index;
      }
      const event = [...events].reverse().find((item) => {
        const payload = item.payload as { taskId?: string; code?: string } | null;
        const inCurrentWait =
          waitingFrom < 0 ? item.type === 'limit.reached' : events.indexOf(item) >= waitingFrom;
        return (
          inCurrentWait &&
          (item.type === 'limit.reached' || item.type === 'error') &&
          (item.taskId || payload?.taskId) === task.id &&
          typeof payload?.code === 'string' &&
          limitCodes.test(payload.code)
        );
      });
      const payload = event?.payload as { code: string; message?: string } | undefined;
      const code = payload?.code || (expired ? 'TIME_BUDGET' : 'UNKNOWN_LIMIT');
      const message =
        typeof payload?.message === 'string' && payload.message
          ? payload.message
          : expired
            ? '运行时间达到上限'
            : '已达到运行上限，具体原因未记录';
      return { id: task.id, title: task.title ?? '任务记录暂不可读', code, message };
    });
    const singleLimit = total === 1 ? currentLimits[0] : undefined;
    const code = singleLimit?.code ?? (total > 1 ? 'MULTIPLE_LIMITS' : 'UNKNOWN_LIMIT');
    const message = singleLimit?.message ?? (total > 1 ? `${total} 个任务达到运行上限` : '已达到运行上限');
    const unknownLimit = !!taskPage && currentLimits.some((item) => item.code === 'UNKNOWN_LIMIT');
    const chatTime = !partialLimits && run.kind === 'chat' && code === 'TIME_BUDGET';
    /**
     * 聊天单轮计时可重开；累计步骤/请求等硬上限不会因点击恢复而重置。
     * EN: Chat round timing may restart; cumulative steps/requests and hard limits do not reset on resume.
     */
    const hard =
      (expired && run.kind !== 'chat') ||
      currentLimits.some(
        (item) =>
          item.code === 'STEP_LIMIT' ||
          item.code === 'REQUEST_BUDGET' ||
          item.code === 'ACCOUNT_TOKEN_LIMIT' ||
          (item.code === 'TIME_BUDGET' && run.kind !== 'chat'),
      );
    const explanation = chatTime
      ? '恢复会重新开始本轮聊天计时；请求次数、Token 和费用预算仍累计，原有步骤上限也保留。'
      : currentLimits.some((item) => item.code === 'ACCOUNT_TOKEN_LIMIT')
        ? '单次请求所需 Token 超过账号每分钟上限，等待不会解除。请减少资料，或在模型设置中调整额度后新建任务。'
        : hard
          ? '直接恢复不会重置累计时间、步骤或请求次数。可保留当前记录，新建任务并重新确认范围与预算。'
          : partialLimits || unknownLimit
            ? '部分上限原因暂不可确认，请核对各任务的限制记录后重试。'
            : '恢复前请核对实际用量、资料范围与模型上下文；重新检查不会增加已授权预算，上限未解除时仍会等待。';
    return {
      text: uncertain
        ? `${uncertain} 项副作用待核验；${message}`
        : requests.unknown
          ? `${requests.unknown} 项请求待核验。${message}`
          : message,
      action: uncertain ? 'artifacts' : requests.unknown ? 'usage' : 'limits',
      control: chatTime && !unverified ? 'resume' : pauseAllowed && running ? 'pause' : undefined,
      limit: {
        code,
        message,
        explanation,
        recheck: !hard && !partialLimits && !unknownLimit && !unverified,
        tasks: currentLimits,
      },
    };
  }
  const rootRateWait = run.status === 'WAITING' && run.reason === 'rate_limit';
  const unknownRateTasks = rate.total - rate.timed;
  const rateText =
    rootRateWait && !rate.rootTimed
      ? '主任务未记录有效重试时间，请检查后手动恢复'
      : rate.next
        ? `${rate.total > 1 ? `${rate.total} 个任务等待；` : ''}${rateWaitText({ rateLimit: { resumeAt: rate.next.resumeAt, source: rate.next.source } }, true, now)}` +
          (unknownRateTasks ? `；${unknownRateTasks} 个任务未记录重试时间，可暂停后恢复重新检查` : '')
        : rate.unknownDependencies
          ? '前置任务状态暂不可确认，请重试读取后检查'
          : rate.timed
            ? '等待前置任务完成，再按记录时间重新检查'
            : '未记录有效重试时间，可暂停后恢复重新检查';
  const control = pauseAllowed
    ? 'pause'
    : blockedTask || unverified
      ? undefined
      : run.status === 'FAILED'
        ? 'retry'
        : run.status === 'WAITING' &&
            ['paused', 'interrupted', 'rate_limit', 'subscription_limit', 'terminal_unavailable'].includes(
              run.reason || '',
            )
          ? run.reason === 'rate_limit' && rate.rootTimed
            ? 'pause'
            : 'resume'
          : undefined;
  /**
   * 已发生但结果未知的副作用优先要求用户核验，不能被普通暂停或失败文案掩盖。
   * EN: Uncertain effects take priority over ordinary pause/failure text and require verification.
   */
  if (uncertain)
    return {
      text: `${run.reason === 'paused' ? '已暂停；' : ''}${uncertain} 项副作用待核验，请检查本机证据`,
      action: 'artifacts',
      control,
    };
  if (requests.unknown)
    return { text: `${requests.unknown} 项请求待核验，请对照服务商用量记录`, action: 'usage', control };
  if (blockedTask) {
    const { stale, noProgress, dependency } = blocked;
    const activeNote = active ? '，其他分支仍在推进' : '';
    return {
      text: stale
        ? '前置分支属于旧版任务约定，请在当前约定下重新规划依赖'
        : noProgress
          ? `相同工具错误重复发生，${noProgress.title || '代理'} 已暂停；请检查后局部继续${activeNote}`
          : dependency?.hasCauses
            ? `依赖受阻，请查看来源分支${activeNote}`
            : '依赖恢复中，等待完成；无需恢复父任务',
      displayStatus: active ? undefined : 'WAITING',
      action: 'tasks',
      blockedTaskId: blockedTask.title ? blockedTask.id : undefined,
      control: active && pauseAllowed ? 'pause' : undefined,
    };
  }
  if (run.status === 'FAILED')
    return { text: run.reason ? `执行失败：${run.reason}` : '执行失败，可按已有授权重试', control };
  const priorityWait =
    rate.waiting ||
    waitingCounts.verification ||
    requests.unknown ||
    (run.status === 'WAITING' &&
      ['plan', 'verification', 'rate_limit', 'subscription_limit'].includes(run.reason || ''));
  /**
   * 仅在没有更高优先级阻塞时突出待答问题；其他代理仍活动时不把整个运行误显示为停住。
   * EN: Emphasize questions only without higher-priority blockers; active peer agents prevent mislabeling the entire run as stopped.
   */
  if (run.kind === 'task' && waitingCounts.user && !priorityWait) {
    const agentsActive = active || !!(requests.reserved || operations.intent);
    const rootPaused = root?.status === 'WAITING' && root.waitReason === 'paused';
    return {
      text: `${agentsActive ? '部分代理等待回答' : '等待你的回答'}${rootPaused ? '；总代理已暂停' : ''}`,
      displayStatus: agentsActive ? undefined : 'WAITING',
      action: currentQuestions(detail).length || currentQuestionsReadNotice(detail) ? 'questions' : 'reply',
      control: agentsActive ? control : undefined,
      resumeTaskId: rootPaused ? root.id : undefined,
    };
  }
  if (run.status === 'WAITING') {
    switch (run.reason) {
      case 'terminal_review':
        return { text: '终端已结束，请审阅日志和差异后验收', action: 'artifacts' };
      case 'terminal_unavailable':
        return { text: 'Docker、镜像或终端环境未就绪，修复后可继续', control };
      case 'terminal_verification':
        return { text: '终端执行已中断，请检查日志与文件后填写核验说明；不会自动重跑', action: 'artifacts' };
      case 'plan':
        return { text: '等待接受计划，请核对分工、型号与验收项', action: 'plan' };
      case 'user':
        return {
          text: run.kind === 'chat' ? '等待下一条消息' : '等待你的回答，可在下方补充说明',
          action: 'reply',
        };
      case 'verification':
        if (
          (taskPage || detail.unknownRequestCount === 0) &&
          !requests.reserved &&
          !operations.intent &&
          !operations.uncertain
        )
          return { text: '已无待核验记录，检查后可恢复执行', control: 'resume' };
        return { text: '副作用待核验，请检查本机证据', action: 'artifacts' };
      case 'paused':
        return { text: '已暂停，检查点与记录已保留', control };
      case 'interrupted':
        return { text: '服务中断，检查记录后可恢复', control };
      case 'subscription_limit':
        return { text: 'ChatGPT 订阅额度受限，请在模型设置中核对用量', action: 'settings', control };
      case 'rate_limit':
        return { text: rateText, control };
      case 'children':
        return { text: '等待子任务交付，随后集成与验收' };
    }
  }
  return {
    text:
      rate.waiting && pauseAllowed
        ? rateText
        : root?.status === 'WAITING' && root.waitReason === 'children'
          ? '子代理按依赖推进，总代理等待交付后集成'
          : run.reason || '进度与结果自动保存',
    control,
  };
}

/**
 * 区分终结记录、新任务入口与项目级归档限制，给出解除当前归档影响所需的操作。
 * EN: Distinguish ended records, new-task actions, and project archive boundaries when explaining recovery.
 */
export function archiveFeedback(run: Run, projectArchived: boolean): string {
  if (run.status === 'DONE' || run.status === 'CANCELLED')
    return `记录已归档。恢复后可查看记录；继续工作请新建${run.kind === 'chat' ? '独立对话' : '任务'}。`;
  return projectArchived ? '所属项目已归档，恢复项目后可继续。' : '对话已归档，恢复后可继续。';
}
