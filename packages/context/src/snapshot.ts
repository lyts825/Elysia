/**
 * 收集编译模型上下文所需的运行、任务和资源快照。
 * 一次采集可变外部状态后深复制给纯编译器，保留实际加载版本和撤销事实。
 *
 * EN: Captures run, task, and resource state needed for model-context compilation.
 * Captures mutable external state once, then copies it into pure compilation while retaining loaded revisions and withdrawals.
 */
import { readFileSync } from 'node:fs';
import { builtinResourcePath } from './resources.js';
import {
  AppError,
  effectiveContextWindowTokens,
  peerReviewReservedSlots,
  type Task,
  type Run,
  type Agent,
  type Snapshot,
  type Project,
  type Operation,
} from '../../contracts/src/index.js';
import { ASYNC_RESIDENT_LIMIT } from '../../contracts/src/async-scheduling.js';
import type { Store } from '../../storage/src/index.js';
import { isBinaryFile } from '../../contracts/src/files.js';
import { listSkills, loadSkill, SKILL_CATALOG_VERSION, type LoadedSkill } from './skills.js';

import { scopedLocalItems, listLocalMemories } from './local-library.js';
import { listProjectMemories } from './project-intelligence.js';
import { readTaskWorkingState } from './working-state.js';
import { peerReviewCandidate } from './peer-review.js';
import { dependencyPreview } from './dependencies.js';

import type { ToolDefinition } from '../../contracts/src/model.js';

/** 目录只返回一页；完整产物正文仍通过受权限约束的读取工具获取。 */
export function contextArtifactPage(store: Store, task: Task, after?: string, limit = 32) {
  const run = store.require<Run>('runs', task.runId);
  if (run.kind !== 'task' || !run.contract.permissionProfile.read)
    return { items: [], total: 0, nextCursor: null };
  const extraIds = [
    ...(peerReviewCandidate(run, task)
      ?.evidence.filter((e) => e.type === 'artifact')
      .map((e) => e.ref) ?? []),
    ...(run.source?.bundleArtifactId ? [run.source.bundleArtifactId] : []),
    ...(run.source?.artifacts.map((a) => a.importedId) ?? []),
  ];
  return store.scheduling.artifactPage(run.id, task.id, extraIds, after, limit);
}

/**
 * 复用一次批读，同时保留缺失记录原有的错误。
 * EN: Hydrate a group once while retaining the normal missing-record error.
 */
function loadRequired<T>(
  store: Store,
  table: 'tasks' | 'agents' | 'tool_operations' | 'snapshots',
  ids: string[],
) {
  const rows = store.getMany<T>(table, ids);
  return ids.map((id) => rows.get(id) ?? store.require<T>(table, id));
}

/**
 * 只给有计划或委派工具的执行者提供本次请求前的余量。每层预算含已预留请求。
 * 账号并发是该模型的配置上限。实际派发及请求仍由调度器和内核核准。
 * EN: Share pre-request headroom only with planners and delegators. Each ancestor includes
 * reservations. The account cap is configured for this model. Admission is still authoritative.
 */
function delegationCapacity(store: Store, run: Run, task: Task, agent: Agent, tools: ToolDefinition[]) {
  if (
    run.kind !== 'task' ||
    task.spec.role === 'reviewer' ||
    !tools.some(({ name }) => ['propose_plan', 'spawn_task', 'spawn_tasks'].includes(name))
  )
    return;

  const reserved = peerReviewReservedSlots(run);
  const depth = Math.max(0, run.limits.maxDepth - task.depth);
  const slots =
    depth === 0
      ? 0
      : run.limits.maxAgents === null
        ? null
        : Math.max(0, run.limits.maxAgents - store.scheduling.countAgents(run.id) - reserved);
  let requests = Infinity,
    tokens = Infinity,
    cost = Infinity;
  const currency = agent.providerBinding.prices?.currency;
  let priced = !!currency;
  const seen = new Set<string>();
  let current = task;
  for (;;) {
    if (current.runId !== run.id || seen.has(current.id))
      throw new AppError('TASK_ANCESTRY', '任务的上级关系无效');
    seen.add(current.id);
    const budget = current.spec.budget ?? run.contract.budget;
    const used = store.scheduling.budget(current.id);
    requests = Math.min(requests, budget.maxRequests - used.requests);
    tokens = Math.min(tokens, budget.maxTokens - used.tokens);
    if (budget.maxCost !== null) {
      priced &&= used.currencies.every((value) => value === currency);
      cost = Math.min(cost, budget.maxCost - used.cost);
    }
    if (!current.parentTaskId) break;
    current = store.require<Task>('tasks', current.parentTaskId);
  }
  return {
    remainingDepth: depth,
    availableAgentSlots: slots,
    reservedReviewerSlots: reserved,
    runConcurrency: Math.min(
      run.limits.concurrency,
      run.limits.scheduling === 'async' ? ASYNC_RESIDENT_LIMIT : 4,
    ),
    currentModelAccountConcurrency: agent.providerBinding.concurrency,
    remainingBeforeRequest: {
      requests: Math.max(0, requests),
      tokens: Math.max(0, tokens),
      cost: !Number.isFinite(cost) ? undefined : priced ? { currency, amount: Math.max(0, cost) } : 'unknown',
    },
  };
}

/**
 * 一次捕获外部状态，编译器不接收数据库或文件系统句柄。
 * 汇集本次编译所需的任务、代理、历史与资源，让后续纯编译不访问存储或文件系统。
 *
 * EN: Capture external state once. The compiler receives no database or filesystem handles.
 * Collects tasks, agents, history, and resources so subsequent pure compilation needs no storage or filesystem access.
 */
export function collectContextSnapshot(store: Store, task: Task, definitions: ToolDefinition[]) {
  const run = store.require<Run>('runs', task.runId),
    agent = store.require<Agent>('agents', task.agentId);
  const snapshots = loadRequired<Snapshot>(
    store,
    'snapshots',
    store.scheduling.snapshotIds(run.id, { taskId: task.id, extraIds: run.plan?.snapshotIds }),
  ).sort((a, b) => a.source.localeCompare(b.source, 'en') || a.version - b.version);
  const skillCatalog = listSkills(store, run);
  const localMemories = listLocalMemories(store, run);
  const localMcp = scopedLocalItems(store, run).filter((item) => item.kind === 'mcp' && item.enabled);
  const projectMemories =
    run.projectId && run.contract.permissionProfile.read
      ? listProjectMemories(store, run.projectId, { activeOnly: true })
      : [];
  /**
   * 已成功加载的技能以当时工具结果为准；撤销/禁用后从内联集合移除并留下撤销标识。
   *
   * EN: Successfully loaded skills use the original tool result; revoked/disabled ones leave the inline set with a withdrawal marker.
   */
  const loadedById = new Map<string, LoadedSkill>();
  const withdrawnSkillIds = new Set<string>();
  for (const op of loadRequired<Operation>(
    store,
    'tool_operations',
    store.scheduling.operationIds(task.id, { name: 'load_skill' }),
  )) {
    if (
      op.taskId !== task.id ||
      op.name !== 'load_skill' ||
      op.status !== 'DONE' ||
      typeof op.args.id !== 'string'
    )
      continue;
    const id = op.args.id;
    if (!skillCatalog.some((skill) => skill.id === id)) {
      withdrawnSkillIds.add(id);
      continue;
    }
    const result = op.result as Partial<LoadedSkill> | null | undefined;
    const captured =
      result &&
      result.id === id &&
      typeof result.name === 'string' &&
      result.name.length > 0 &&
      typeof result.description === 'string' &&
      typeof result.version === 'string' &&
      typeof result.instructions === 'string' &&
      result.instructions.length > 0 &&
      typeof result.hash === 'string' &&
      /^[a-f0-9]{64}$/.test(result.hash);
    /**
     * 压缩及后续文件变化期间保留实际加载的修订。
     * 后续成功的显式重载才替换它；缺少结果的旧操作使用兼容回退。
     *
     * EN: Preserve the actual loaded revision through compaction and subsequent file changes.
     * A later successful explicit reload replaces it; legacy operations without a result fall back.
     */
    loadedById.set(id, captured ? (result as LoadedSkill) : loadSkill(id, store, run));
  }
  const loadedSkills = [...loadedById.values()].sort((a, b) => a.id.localeCompare(b.id, 'en'));
  /**
   * 工作状态损坏时显式记录回退原因，让压缩保留原始要求；其他读取错误仍向上传递。
   *
   * EN: Corrupt working state records an explicit fallback reason so compaction retains original requirements; other read errors still propagate.
   */
  let workingState: ReturnType<typeof readTaskWorkingState> | undefined;
  let workingStateFallback: string | null = null;
  try {
    workingState = readTaskWorkingState(store, run.id, task.id);
  } catch (error) {
    if (!(error instanceof AppError) || error.code !== 'WORKING_STATE_UNREADABLE') throw error;
    workingStateFallback = error.code;
  }

  const prompts = Object.fromEntries(
    ['platform', 'chat', 'workspace', task.peerReview ? 'peer-reviewer' : task.spec.role].map((name) => [
      name,
      readFileSync(builtinResourcePath('prompts', name + '.md'), 'utf8')
        .replace(/\r\n/g, '\n')
        .trim(),
    ]),
  );
  const artifacts = contextArtifactPage(store, task);
  const children = loadRequired<Task>(
    store,
    'tasks',
    store.scheduling.taskIds(run.id, { parentId: task.id, contractVersion: run.contract.version, limit: 32 }),
  ).filter((t) => t.contractVersion === run.contract.version);
  const agents = loadRequired<Agent>(
    store,
    'agents',
    children.map((child) => child.agentId),
  );
  /**
   * 复制后交给纯编译器，避免后续持久对象变更影响本次上下文的确定性。
   *
   * EN: Passes copies to the pure compiler so later durable-object mutation cannot alter this context deterministically.
   */
  return structuredClone({
    run,
    task,
    agent,
    definitions,
    prompts,
    environment: { hostPlatform: process.platform },
    snapshots,
    snapshotContents: snapshots.map((s) => {
      const bytes = store.readObject(s.objectRef),
        binary = isBinaryFile(s.source, bytes);
      return {
        source: s.source,
        hash: s.hash,
        trust: s.trust,
        bytes: bytes.length,
        binary,
        text: binary ? null : bytes.toString('utf8').slice(0, 16000),
      };
    }),
    skillCatalog,
    skillCatalogVersion: SKILL_CATALOG_VERSION,
    localMemories,
    localMcp,
    projectMemories,
    loadedSkills,
    withdrawnSkillIds: [...withdrawnSkillIds],
    workingState,
    workingStateFallback,
    projectDirectory: run.projectId ? store.require<Project>('projects', run.projectId).workspaceRoot : null,
    dependencies: dependencyPreview(store, task),
    accessibleArtifacts: artifacts.items,
    accessibleArtifactsPage: {
      total: artifacts.total,
      nextCursor: artifacts.nextCursor,
      tool: 'list_artifacts',
    },
    childrenPage: {
      total: store.scheduling.countChildren(task.id, run.contract.version),
      limit: 32,
      tool: 'list_children',
    },
    delegation: delegationCapacity(store, run, task, agent, definitions),
    children: children.map((t, index) => {
      const child = agents[index]!;
      return {
        id: t.id,
        key: t.spec.key,
        revision: t.revision,
        agentId: t.agentId,
        status: t.status,
        required: t.spec.required,
        contextPolicy: child.contextPolicy ?? { mode: 'managed' },
        contextWindowTokens: effectiveContextWindowTokens(child),
        contextProviderLimit: child.providerBinding.contextLimit,
      };
    }),
    history: store.sessionMessages(run.id, agent.sessionId),
    capturedAt: new Date().toISOString(),
  });
}
export type ContextSourceSnapshot = ReturnType<typeof collectContextSnapshot>;
