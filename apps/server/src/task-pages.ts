/**
 * 读取大型运行的一页任务及依赖、阻塞和限流的小型投影。
 * EN: Reads one page of a large run with compact dependency, recovery and rate-wait projections.
 */
import { AppError, Status, type Run, type Task } from '../../../packages/contracts/src/index.js';
import {
  TASK_PAGE_LIMIT,
  type TaskPage,
  type TaskPageAnchor,
  type TaskPageDependencyState,
  type TaskPageSummary,
} from '../../../packages/contracts/src/task-pages.js';
import type { Store } from '../../../packages/storage/src/index.js';
import { StatementCache } from '../../../packages/storage/src/statement-cache.js';
import type { RunReads } from './run-reads.js';

const MAX_ANCESTORS = 128;
const MAX_LEGACY_READS = 240;
const MAX_LEGACY_ANCHORS = 128;
const MAX_ANCHORS = 512;
const MAX_GRAPH_NODES = 1024;
const MAX_GRAPH_EDGES = 4096;
const MAX_GRAPH_DEPTH = 128;
const MAX_LIMIT_LABELS = 32;

type Cursor = { after?: string; around?: string };
type TaskRow = {
  id: string;
  contractVersion: number | null;
  status: string | null;
  waitReason: string | null;
  title: string | null;
  pageVersion: number | null;
};
type EdgeRow = { taskId: string; dependencyId: string | null };

const statusNames = new Set<string>(Status.options);
const statementCaches = new WeakMap<Store, StatementCache>();
function statements(store: Store) {
  let cache = statementCaches.get(store);
  if (!cache) {
    cache = new StatementCache(store.db);
    statementCaches.set(store, cache);
  }
  return cache;
}

const taskIssue = (alias: string) =>
  `EXISTS (SELECT 1 FROM projection_read_issues_v1 WHERE table_name='tasks' AND record_id=${alias}.id)`;
const statusField = (alias: string) =>
  `COALESCE(json_extract(${alias}.data,'$.status'),json_extract(${alias}.data,'$.readModel.status'))`;

export function assertTaskPageTarget(store: Store, runId: string, id: string | undefined) {
  if (id && !statements(store).prepare('SELECT 1 FROM tasks WHERE run_id=? AND id=?').get(runId, id))
    throw new AppError('TASK_NOT_FOUND', '当前运行中未找到该任务', false, null, 404);
}

/**
 * 按稳定 ID 排列页面，定位时直接找到目标所属页。分页包含不可读和历史任务的位置。
 * EN: Pages in stable ID order and locates the page containing a target directly, retaining positions
 * for unreadable and historical tasks.
 */
function pageIds(store: Store, runId: string, { after, around }: Cursor) {
  const offsetId = (offset: number) =>
    statements(store)
      .prepare('SELECT id FROM tasks WHERE run_id=? ORDER BY id LIMIT 1 OFFSET ?')
      .get(runId, offset)?.id as string | undefined;
  if (around) {
    assertTaskPageTarget(store, runId, around);
    const before = Number(
      statements(store).prepare('SELECT COUNT(*) n FROM tasks WHERE run_id=? AND id<?').get(runId, around)?.n,
    );
    const start = Math.floor(before / TASK_PAGE_LIMIT) * TASK_PAGE_LIMIT;
    after = start ? offsetId(start - 1) : undefined;
  }
  const ids = statements(store)
    .prepare('SELECT id FROM tasks WHERE run_id=? AND id>? ORDER BY id LIMIT ?')
    .all(runId, after ?? '', TASK_PAGE_LIMIT + 1)
    .map((row) => String(row.id));
  const previousCursor = after
    ? ((statements(store)
        .prepare('SELECT id FROM tasks WHERE run_id=? AND id<=? ORDER BY id DESC LIMIT 1 OFFSET ?')
        .get(runId, after, TASK_PAGE_LIMIT)?.id as string | undefined) ?? null)
    : null;
  return {
    ids: ids.slice(0, TASK_PAGE_LIMIT),
    after: after ?? null,
    previousCursor,
    nextCursor: ids.length > TASK_PAGE_LIMIT ? ids[TASK_PAGE_LIMIT - 1] : null,
    targetId: around ?? null,
  };
}

function taskRows(store: Store, runId: string, ids: readonly string[]): TaskRow[] {
  return statements(store)
    .prepare(
      `
    SELECT t.id, w.contract_version contractVersion,
      CASE WHEN NOT ${taskIssue('t')} THEN COALESCE(w.status, json_extract(t.data,'$.readModel.status'), json_extract(t.data,'$.status')) END status,
      CASE WHEN NOT ${taskIssue('t')} THEN COALESCE(w.wait_reason, json_extract(t.data,'$.readModel.waitReason'), json_extract(t.data,'$.waitReason')) END waitReason,
      CASE WHEN NOT ${taskIssue('t')} THEN SUBSTR(COALESCE(
        CASE WHEN json_type(t.data,'$.readModel.title')='text' THEN json_extract(t.data,'$.readModel.title') END,
        CASE WHEN json_type(t.data,'$.spec.title')='text' THEN json_extract(t.data,'$.spec.title') END),1,240) END title,
      json_extract(t.data,'$.readModel.taskPageVersion') pageVersion
    FROM json_each(?) j JOIN tasks t ON t.id=j.value AND t.run_id=?
    LEFT JOIN async_work_v1 w ON w.task_id=t.id AND w.run_id=t.run_id`,
    )
    .all(JSON.stringify(ids), runId) as TaskRow[];
}

function readEdges(store: Store, runId: string, ids: string[], limit: number) {
  return statements(store)
    .prepare(
      `
    SELECT e.task_id taskId, target.id dependencyId
    FROM json_each(?) j JOIN task_edges e ON e.task_id=j.value
    LEFT JOIN tasks target ON target.id=e.dependency_id AND target.run_id=?
    ORDER BY j.key, e.dependency_id LIMIT ?`,
    )
    .all(JSON.stringify(ids), runId, limit) as EdgeRow[];
}

/**
 * 只展开从本页可达的依赖元数据，限制节点、边和展开轮数；不完整、异运行、旧约定与循环均保留未知层级。
 * EN: Expands only dependency metadata reachable from the page with node, edge and round limits.
 * Incomplete, foreign, stale and cyclic paths remain unranked.
 */
function pagePhases(
  store: Store,
  runId: string,
  shown: Task[],
  directEdges: EdgeRow[],
  directComplete: boolean,
) {
  const nodes = new Map<string, TaskRow>();
  const expanded = new Map<string, EdgeRow[]>();
  let frontier = shown.map((task) => task.id);
  let edgeBudget = MAX_GRAPH_EDGES;
  for (let depth = 0; frontier.length && depth < MAX_GRAPH_DEPTH && edgeBudget >= 0; depth++) {
    const ids = frontier.slice(0, MAX_GRAPH_NODES - nodes.size);
    if (!ids.length) break;
    for (const row of taskRows(store, runId, ids)) nodes.set(row.id, row);
    const edges = depth === 0 ? directEdges : readEdges(store, runId, ids, edgeBudget + 1);
    if ((depth === 0 && !directComplete) || edges.length > edgeBudget) break;
    for (const id of ids) expanded.set(id, []);
    const targets = new Set<string>();
    for (const edge of edges) {
      expanded.get(edge.taskId)?.push(edge);
      if (edge.dependencyId && !nodes.has(edge.dependencyId)) targets.add(edge.dependencyId);
    }
    edgeBudget -= edges.length;
    frontier = [...targets];
  }
  const ranks = new Map<string, number | null>();
  const visiting = new Set<string>();
  const phaseOf = (id: string): number | null => {
    if (ranks.has(id)) return ranks.get(id)!;
    const source = nodes.get(id);
    const edges = expanded.get(id);
    if (
      !source?.status ||
      !statusNames.has(source.status) ||
      !source.contractVersion ||
      !edges ||
      visiting.has(id)
    )
      return null;
    visiting.add(id);
    let phase: number | null = 1;
    for (const edge of edges) {
      const target = edge.dependencyId && nodes.get(edge.dependencyId);
      const dependency =
        target && target.contractVersion === source.contractVersion ? phaseOf(target.id) : null;
      if (dependency === null) {
        phase = null;
        break;
      }
      phase = Math.max(phase, dependency + 1);
    }
    visiting.delete(id);
    ranks.set(id, phase);
    return phase;
  };
  return Object.fromEntries(shown.map((task) => [task.id, phaseOf(task.id)]));
}

/**
 * 使用当前合同的任务索引汇总状态。历史任务仍可查看，但不能决定当前运行是否等待或能自动重试。
 * EN: Summarizes state from the active contract's task index. Historical tasks remain readable
 * without driving current waits or automatic retry.
 */
function runSummary(
  store: Store,
  run: Run,
  taskIds: string[],
  label: (id: string) => string | null,
  legacy: (id: string) => Task | undefined,
): TaskPageSummary {
  const db = statements(store);
  const scope = `FROM async_work_v1 w JOIN tasks t ON t.id=w.task_id AND t.run_id=w.run_id
    WHERE w.run_id=? AND w.contract_version=? AND NOT ${taskIssue('t')}`;
  const args = [run.id, run.contract.version] as const;
  const statuses = db
    .prepare(
      `SELECT w.status,w.wait_reason reason,COUNT(*) n ${scope}
    GROUP BY w.status,w.wait_reason`,
    )
    .all(...args) as { status: Status; reason: string | null; n: number }[];
  const statusCounts: TaskPageSummary['statusCounts'] = {};
  const waitingCounts: TaskPageSummary['waitingCounts'] = Object.create(null);
  let validStatuses = true;
  for (const { status, reason, n } of statuses) {
    if (!statusNames.has(status)) {
      validStatuses = false;
      continue;
    }
    statusCounts[status] = (statusCounts[status] ?? 0) + n;
    if (status === 'WAITING' && reason) waitingCounts[reason] = (waitingCounts[reason] ?? 0) + n;
  }
  const hasRecovery = statuses.some(
    ({ reason }) => reason === 'dependency_failed' || reason === 'no_progress',
  );
  const ref = (id: unknown) => (typeof id === 'string' ? { id, title: label(id) } : null);
  const first = (condition: string) =>
    db.prepare(`SELECT t.id ${scope} AND ${condition} ORDER BY t.rowid LIMIT 1`).get(...args)?.id;
  const dependency = waitingCounts.dependency_failed
    ? db
        .prepare(
          `SELECT t.id,
      COALESCE(json_extract(t.data,'$.readModel.dependencyNeedsDecision'),w.needs_decision)=1 hasCauses
    ${scope} AND w.status='WAITING' AND w.wait_reason='dependency_failed' ORDER BY t.rowid LIMIT 1`,
        )
        .get(...args)
    : undefined;
  let stale = dependency
    ? first(`w.status='WAITING' AND w.wait_reason='dependency_failed'
    AND (json_extract(t.data,'$.readModel.staleDependency')=1 OR EXISTS (
      SELECT 1 FROM json_each(t.data,'$.dependencyBlock.causes')
      WHERE CASE WHEN type='object' THEN json_extract(value,'$.reason') END='stale_contract'
    ))`)
    : undefined;
  let completeLegacy = true;
  if (dependency && !stale) {
    const candidates = db
      .prepare(
        `SELECT t.id ${scope} AND w.status='WAITING'
      AND w.wait_reason='dependency_failed' AND w.needs_decision=1
      AND json_extract(t.data,'$.readModel.taskPageVersion') IS NULL ORDER BY t.rowid LIMIT ?`,
      )
      .all(...args, TASK_PAGE_LIMIT + 1);
    stale = candidates.slice(0, TASK_PAGE_LIMIT).find(({ id }) => {
      const causes = legacy(String(id))?.dependencyBlock?.causes;
      return Array.isArray(causes) && causes.some((cause) => cause?.reason === 'stale_contract');
    })?.id;
    completeLegacy = Boolean(stale) || candidates.length <= TASK_PAGE_LIMIT;
  }
  const dependencyRef = ref(dependency?.id);
  const limitRows = waitingCounts.limit
    ? db
        .prepare(
          `SELECT t.id ${scope} AND w.status='WAITING' AND w.wait_reason='limit'
    ORDER BY t.rowid LIMIT ?`,
        )
        .all(...args, MAX_LIMIT_LABELS)
    : [];
  const limitTasks = limitRows.map(({ id }) => ref(id)!);
  const hasResumeTime =
    "typeof(resumeAt) IN ('integer','real') AND resumeAt>0 AND resumeAt<=1.7976931348623157e308";
  const rateTable = `WITH rate AS (
    SELECT t.id,w.status,
      COALESCE(json_extract(t.data,'$.readModel.rateResumeAt'), CASE
        WHEN w.ready_at>0 THEN w.ready_at
        WHEN json_type(t.data,'$.rateLimit') IS NULL AND json_type(t.data,'$.result.resumeAt') IN ('integer','real')
        THEN json_extract(t.data,'$.result.resumeAt') END) resumeAt,
      json_extract(t.data,'$.readModel.rateSource') source,
      json_extract(t.data,'$.readModel.taskPageVersion') pageVersion
    ${scope} AND ((w.status='WAITING' AND w.wait_reason='rate_limit') OR (?=1 AND t.id=? AND w.status='READY'))
  ), dependency AS (
    SELECT rate.id, target.id targetId, w.contract_version contractVersion, w.status,
      ${taskIssue('target')} unreadable
    FROM rate JOIN task_edges edge ON edge.task_id=rate.id
    LEFT JOIN tasks target ON target.id=edge.dependency_id AND target.run_id=?
    LEFT JOIN async_work_v1 w ON w.task_id=target.id AND w.run_id=target.run_id
    WHERE ${hasResumeTime}
  ), readiness AS (
    SELECT id,
      MAX(targetId IS NULL OR contractVersion IS NOT ? OR unreadable) hasUnknown,
      MAX(status IS NOT 'DONE') hasPending FROM dependency GROUP BY id
  )`;
  const rateArgs = [
    ...args,
    Number(run.status === 'WAITING' && run.reason === 'rate_limit'),
    run.rootTaskId,
    ...args,
  ] as const;
  const hasRateWait = Boolean(waitingCounts.rate_limit) || rateArgs[2] === 1;
  const rateCounts = hasRateWait
    ? (db
        .prepare(
          `${rateTable}
    SELECT COUNT(*) total, COUNT(*) FILTER(WHERE status='WAITING') waiting, COUNT(*) FILTER(WHERE ${hasResumeTime}) timed,
      COUNT(*) FILTER(WHERE rate.id=? AND ${hasResumeTime}) rootTimed,
      COUNT(*) FILTER(WHERE readiness.hasUnknown) unknownDependencies
    FROM rate LEFT JOIN readiness ON readiness.id=rate.id`,
        )
        .get(...rateArgs, run.rootTaskId) as {
        total: number;
        waiting: number;
        timed: number;
        rootTimed: number;
        unknownDependencies: number;
      })
    : { total: 0, waiting: 0, timed: 0, rootTimed: 0, unknownDependencies: 0 };
  const nextRate = rateCounts.timed
    ? (db
        .prepare(
          `${rateTable}
    SELECT rate.id,resumeAt,source,pageVersion FROM rate LEFT JOIN readiness ON readiness.id=rate.id
    WHERE ${hasResumeTime} AND NOT COALESCE(readiness.hasUnknown OR readiness.hasPending,0)
    ORDER BY resumeAt,rate.id LIMIT 1`,
        )
        .get(...rateArgs) as
        | {
            id: string;
            resumeAt: number;
            source: NonNullable<Task['rateLimit']>['source'];
            pageVersion: number | null;
          }
        | undefined)
    : undefined;

  const operations = db
    .prepare(
      `
    SELECT COUNT(*) FILTER(WHERE ${statusField('op')}='UNCERTAIN') uncertain,
      COUNT(*) FILTER(WHERE ${statusField('op')}='UNCERTAIN' AND (w.status IS NULL OR w.status NOT IN ('DONE','CANCELLED'))) uncertainActive,
      COUNT(*) FILTER(WHERE ${statusField('op')}='INTENT') intent
    FROM tool_operations op LEFT JOIN async_work_v1 w ON w.run_id=op.run_id AND
      w.task_id=COALESCE(json_extract(op.data,'$.readModel.taskId'),json_extract(op.data,'$.taskId'))
    WHERE op.run_id=? AND ${statusField('op')} IN ('UNCERTAIN','INTENT')`,
    )
    .get(run.id) as TaskPageSummary['operations'];
  const requestTask = "COALESCE(json_extract(r.data,'$.readModel.taskId'),json_extract(r.data,'$.taskId'))";
  const requestCounts = db
    .prepare(
      `
    SELECT COUNT(*) FILTER(WHERE ${statusField('r')}='UNKNOWN') unknown,
      COUNT(*) FILTER(WHERE ${statusField('r')}='RESERVED') reserved,
      json_group_array(DISTINCT ${requestTask}) FILTER (WHERE ${statusField('r')}='UNKNOWN'
        AND ${requestTask} IN (SELECT value FROM json_each(?))) taskIds
    FROM requests r WHERE r.run_id=? AND ${statusField('r')} IN ('UNKNOWN','RESERVED')
  `,
    )
    .get(JSON.stringify(taskIds), run.id) as { unknown: number; reserved: number; taskIds: string };
  const missingTask = db
    .prepare(
      `SELECT 1 FROM tasks t LEFT JOIN async_work_v1 w ON w.task_id=t.id AND w.run_id=t.run_id
    WHERE t.run_id=? AND (w.contract_version IS NULL OR ${taskIssue('t')}) LIMIT 1`,
    )
    .get(run.id);
  return {
    complete: validStatuses && completeLegacy && !missingTask,
    statusCounts,
    waitingCounts,
    blocked: {
      local: ref(hasRecovery ? first("w.wait_reason IN ('dependency_failed','no_progress')") : undefined),
      stale: ref(stale),
      noProgress: ref(
        waitingCounts.no_progress ? first("w.status='WAITING' AND w.wait_reason='no_progress'") : undefined,
      ),
      dependency: dependencyRef ? { ...dependencyRef, hasCauses: dependency?.hasCauses === 1 } : null,
    },
    limits: { total: waitingCounts.limit ?? 0, tasks: limitTasks },
    rate: {
      ...rateCounts,
      rootTimed: Boolean(rateCounts.rootTimed),
      next: nextRate
        ? {
            id: nextRate.id,
            title: label(nextRate.id),
            resumeAt: nextRate.resumeAt,
            source:
              nextRate.source ??
              (nextRate.pageVersion === null ? legacy(nextRate.id)?.rateLimit?.source : undefined),
          }
        : null,
    },
    operations: { ...operations },
    requests: {
      unknown: requestCounts.unknown,
      reserved: requestCounts.reserved,
      unknownTaskIds: JSON.parse(requestCounts.taskIds),
    },
  };
}

/**
 * 只读取本页、必要祖先和有限的旧投影回退。页外依赖、限流与聚合使用小字段。
 * EN: Reads bodies only for the page, its required ancestors, and bounded legacy fallbacks.
 * Off-page dependencies, rate waits and aggregates use compact fields.
 */
export function readTaskPage(store: Store, reads: RunReads, run: Run, total: number, cursor: Cursor) {
  const { ids, ...page } = pageIds(store, run.id, cursor);
  const owns = statements(store).prepare('SELECT 1 FROM tasks WHERE run_id=? AND id=?');
  const include = new Set(owns.get(run.id, run.rootTaskId) ? [run.rootTaskId, ...ids] : ids);
  const knownTasks = new Map<string, Task | undefined>([...include].map((id) => [id, undefined]));
  for (const task of reads.selectedTasks([...include]))
    if (task.runId === run.id && include.has(task.id)) knownTasks.set(task.id, task);
  const load = (id: string) => {
    if (!knownTasks.has(id)) {
      const task = reads.selectedTasks([id])[0];
      knownTasks.set(id, task?.runId === run.id ? task : undefined);
    }
    return knownTasks.get(id);
  };
  for (const id of include) {
    const task = load(id);
    if (
      task?.parentTaskId &&
      !include.has(task.parentTaskId) &&
      include.size < ids.length + MAX_ANCESTORS + 1 &&
      owns.get(run.id, task.parentTaskId)
    )
      include.add(task.parentTaskId);
  }
  const tasks = [...include].flatMap((id) => {
    const item = knownTasks.get(id);
    return item ? [item] : [];
  });
  const selectedIds = tasks.map((task) => task.id);
  const direct = readEdges(store, run.id, selectedIds, MAX_GRAPH_EDGES + 1);
  const completeDirect = direct.length <= MAX_GRAPH_EDGES;
  const directEdges = direct.slice(0, MAX_GRAPH_EDGES);
  const externalIds = new Set<string>();
  const addAnchor = (id: string | null) => {
    if (id && !include.has(id) && externalIds.size < MAX_ANCHORS) externalIds.add(id);
  };
  for (const edge of directEdges) addAnchor(edge.dependencyId);
  for (const task of tasks) {
    const causes = task.dependencyBlock?.causes;
    if (!Array.isArray(causes)) continue;
    for (const cause of causes) {
      if (!cause) continue;
      addAnchor(cause.taskId);
      if (Array.isArray(cause.chain)) for (const id of cause.chain) addAnchor(id);
    }
  }

  const metadata = new Map(taskRows(store, run.id, [...externalIds]).map((row) => [row.id, row]));
  let legacyReads = 0;
  const legacy = (id: string) => {
    if (knownTasks.has(id)) return knownTasks.get(id);
    if (legacyReads >= MAX_LEGACY_READS) return;
    legacyReads++;
    return load(id);
  };
  const titleOf = (task: Task | undefined) =>
    typeof task?.spec.title === 'string' ? task.spec.title.slice(0, 240) : null;
  const label = (id: string) => {
    if (knownTasks.has(id)) return titleOf(knownTasks.get(id));
    const row = metadata.get(id) ?? taskRows(store, run.id, [id])[0];
    if (!row?.status) return null;
    return row.title ?? (row.pageVersion === null ? titleOf(legacy(id)) : null);
  };
  const dependencies: TaskPage['dependencies'] = Object.create(null);
  let legacyAnchorReads = 0;
  for (const row of metadata.values()) {
    const searchLegacy =
      row.status && row.title === null && row.pageVersion === null && legacyAnchorReads < MAX_LEGACY_ANCHORS;
    if (searchLegacy) legacyAnchorReads++;
    const title = row.title ?? (searchLegacy ? label(row.id) : null);
    const readable = !knownTasks.has(row.id) || Boolean(knownTasks.get(row.id));
    const status = readable && row.status && statusNames.has(row.status) ? (row.status as Status) : null;
    const anchor: TaskPageAnchor = {
      id: row.id,
      title,
      status,
      waitReason: status ? row.waitReason : null,
      contractVersion: row.contractVersion,
    };
    dependencies[row.id] = anchor;
  }
  const summary = runSummary(store, run, selectedIds, label, legacy);

  const dependencyStates = Object.fromEntries(
    statements(store)
      .prepare(
        `
    SELECT source.id, CASE WHEN EXISTS (
      SELECT 1 FROM task_edges e LEFT JOIN tasks target ON target.id=e.dependency_id AND target.run_id=source.run_id
      LEFT JOIN async_work_v1 work ON work.task_id=target.id AND work.run_id=source.run_id
      WHERE e.task_id=source.id AND
        (target.id IS NULL OR work.contract_version IS NULL OR work.contract_version IS NOT current.contract_version OR ${taskIssue('target')})
    ) THEN 'unknown' WHEN EXISTS (
      SELECT 1 FROM task_edges e JOIN async_work_v1 work ON work.task_id=e.dependency_id
      WHERE e.task_id=source.id AND work.status<>'DONE'
    ) THEN 'waiting' ELSE 'ready' END state
    FROM json_each(?) j JOIN tasks source ON source.id=j.value AND source.run_id=?
    LEFT JOIN async_work_v1 current ON current.task_id=source.id AND current.run_id=source.run_id
  `,
      )
      .all(JSON.stringify(selectedIds), run.id)
      .map((row) => [String(row.id), row.state as TaskPageDependencyState]),
  );

  const taskPage: TaskPage = {
    total,
    limit: TASK_PAGE_LIMIT,
    ...page,
    edgesComplete: completeDirect && directEdges.every((edge) => edge.dependencyId !== null),
    dependencies,
    dependencyStates,
    phases: pagePhases(store, run.id, tasks, directEdges, completeDirect),
    summary,
  };
  const edges = directEdges.flatMap(({ taskId, dependencyId }) =>
    dependencyId ? [{ taskId, dependencyId }] : [],
  );
  return { tasks, taskPage, edges, knownTasks };
}
