/**
 * 只读项目交付质量，以分页任务和有限证据给出可复核的观测结果。
 * EN: Read-only project delivery quality, based on a paged run sample and bounded evidence.
 */
import { gunzipSync } from 'node:zlib';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError, Status } from '../../../packages/contracts/src/index.js';
import type {
  ProjectQualityAgentGroup,
  ProjectQualityCost,
  ProjectQualityEvidence,
  ProjectQualityMetrics,
  ProjectQualityReport,
  ProjectQualityReviewDecision,
  ProjectQualityReviewGroup,
  ProjectQualityRun,
} from '../../../packages/contracts/src/project-quality.js';
import type { Store } from '../../../packages/storage/src/index.js';
import { runProjectId, runProjectKnown } from './project-ownership.js';
import { readSignal, statements } from './read-support.js';

const querySchema = z
  .object({ before: z.string().uuid().optional(), limit: z.coerce.number().int().min(1).max(50).default(20) })
  .strict();
const minimumRateSamples = 3;
const agentGroups = ['1', '2', '3', '4', '5', '6', '7', '8', '9+', 'unknown'] as const;
const reviewGroups = ['enabled', 'disabled', 'unknown'] as const;
const supportedCurrency = z.enum(['USD', 'CNY']);
const runKind =
  "CASE WHEN json_valid(r.data) THEN COALESCE(json_extract(r.data,'$.readModel.kind'),json_extract(r.data,'$.kind')) END";
const ownership = `CASE WHEN ${runProjectKnown('r.data')} THEN ${runProjectId('r.data')} ELSE '' END`;
const selected = 'WITH selected(id) AS (SELECT value FROM json_each(?))';
const eventLimit = 512;
const attemptLimit = 192;
const reviewLimit = 64;
const smallEvidenceLimit = 64;
const ledgerLimit = 256;
const toolLimit = 256;
const bodyLimit = 256 * 1024;
const detailLimit = 32 * 1024;
const yieldRead = () => new Promise<void>((resolve) => setImmediate(resolve));

type Fields = Record<string, unknown>;
type Body = { data: string | null; content: Uint8Array | null };
type Scoped = { runId: string };
type RunRow = Body & { id: string; revision: number; issue: number };
type RootRow = Body & Scoped & { id: string; revision: number };
type ReviewRow = Scoped & {
  id: string;
  decision: string;
  reviewedAt: string;
  fingerprint: string;
  origin: string;
};
type EventRow = Scoped & { seq: number; type: string; taskId: string | null; occurredAt: string };
type AttemptRow = Scoped & { taskId: string | null; matchedTaskId: string | null; issue: number };
type CostRow = Scoped & { id: string; revision: number; data: string | null; issue: number };
type ActionRow = Body & Scoped;
type ToolRow = Scoped & { name: string | null; status: string | null; issue: number };
type FollowupRow = Scoped & { sameProjectTask: number };

const object = (value: unknown): Fields | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : undefined;
const str = (value: unknown) => (typeof value === 'string' && value ? value : null);
const date = (value: unknown) => {
  const text = str(value);
  return text &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(text) &&
    Number.isFinite(Date.parse(text))
    ? text
    : null;
};
const elapsed = (start: string | null, end: string | null) =>
  start && end && Date.parse(end) >= Date.parse(start) ? Date.parse(end) - Date.parse(start) : null;

/**
 * 仅解压样本必要的运行/根任务和动作字段，旧格式正文无完整投影时仍可读取。
 * EN: Expands only necessary sampled run/root/action records, including legacy inline bodies.
 */
function boundedBody(row: Body, expandedLimit: number): Fields | undefined {
  try {
    const raw = row.content
      ? gunzipSync(row.content, { maxOutputLength: expandedLimit }).toString('utf8')
      : row.data;
    return raw && raw.length <= expandedLimit ? object(JSON.parse(raw)) : undefined;
  } catch {
    return;
  }
}

function internalJson(raw: string | null): Fields | undefined {
  try {
    return raw ? object(JSON.parse(raw)) : undefined;
  } catch {
    return;
  }
}

/**
 * 按批次聚合已选 UUID；被复制或跨运行的证据不能用于另一个交付。
 * EN: Groups a batch by selected UUID; copied or unrelated evidence cannot count for another delivery.
 */
function group<T extends Scoped>(rows: T[]) {
  const values = new Map<string, T[]>();
  for (const row of rows) {
    const list = values.get(row.runId);
    if (list) list.push(row);
    else values.set(row.runId, [row]);
  }
  return (runId: string) => values.get(runId) ?? [];
}

/**
 * 每个子查询沿运行外键索引取有界记录。S+1 用于揭示截断，正文列只在调用者显式需要时读取。
 * EN: Each subquery follows the indexed run foreign key and reads at most its cap plus one to reveal truncation.
 */
const boundedRows = (table: string, alias: string, cap: number) =>
  `FROM selected s CROSS JOIN ${table} ${alias} ON ${alias}.rowid IN (
    SELECT rowid FROM ${table} WHERE run_id=s.id ORDER BY rowid LIMIT ${cap + 1})`;
const issue = (table: string, alias: string) =>
  `EXISTS(SELECT 1 FROM projection_read_issues_v1 p WHERE p.table_name='${table}' AND p.record_id=${alias}.id)`;
const jsonField = (alias: string, name: string) =>
  `CASE WHEN json_valid(${alias}.data) THEN json_extract(${alias}.data,'$.${name}') END`;
const compactBody = (alias: string, limit: number) =>
  `CASE WHEN length(${alias}.data)<=${limit} THEN ${alias}.data END data,
   CASE WHEN length(${alias}.content)<=${limit} THEN ${alias}.content END content`;

/**
 * 费用沿用冻结请求账本的版本、归属和已结算规则，过旧/坏记录不从正文预热。
 * EN: Cost follows frozen request ledgers, revision, ownership and settlement rules without warming old bodies.
 */
function readCost(rows: CostRow[]): ProjectQualityCost {
  const result: ProjectQualityCost = {
    estimated: [],
    requestCount: Math.min(rows.length, ledgerLimit),
    unknownRequests: 0,
    unreadableRequests: 0,
    incompleteRuns: rows.length > ledgerLimit ? 1 : 0,
  };
  for (const row of rows.slice(0, ledgerLimit)) {
    const data = internalJson(row.data);
    const ledger = object(data?.requestLedger);
    if (
      row.issue ||
      data?.requestLedgerVersion !== 2 ||
      data.revision !== row.revision ||
      ledger?.id !== row.id ||
      ledger?.runId !== row.runId ||
      typeof ledger.revision !== 'number' ||
      !Number.isSafeInteger(ledger.revision) ||
      ledger.revision < 0 ||
      ledger.revision > row.revision ||
      !['RESERVED', 'SETTLED', 'UNKNOWN', 'RELEASED'].includes(String(ledger.status)) ||
      !str(ledger.providerId)
    ) {
      result.unreadableRequests++;
      result.unknownRequests++;
      continue;
    }
    const currency = supportedCurrency.safeParse(ledger.priceCurrency);
    const cost = object(ledger.usage)?.cost;
    if (
      ledger.status !== 'SETTLED' ||
      !currency.success ||
      typeof cost !== 'number' ||
      !Number.isFinite(cost) ||
      cost < 0
    ) {
      result.unknownRequests++;
      continue;
    }
    let estimate = result.estimated.find((item) => item.currency === currency.data);
    if (!estimate) {
      estimate = { currency: currency.data, amount: 0, requestCount: 0 };
      result.estimated.push(estimate);
    }
    if (!Number.isFinite(estimate.amount + cost)) {
      result.unknownRequests++;
      continue;
    }
    estimate.amount += cost;
    estimate.requestCount++;
  }
  if (result.unknownRequests) result.incompleteRuns = 1;
  return result;
}

const reviewDecision = (value: unknown): ProjectQualityReviewDecision | null =>
  value === 'accepted' || value === 'changes_requested' ? value : null;
const fingerprint = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

/**
 * 使用有序复核快照；旧快照或无法核对当前头部时，保留观察到的采纳并将首评和首次采纳时间留空。
 * EN: Uses ordered review snapshots; legacy copies or an inconsistent head preserve observed acceptance without claiming the first decision or acceptance time.
 */
function reviewEvidence(
  rows: ReviewRow[],
  data: Fields | undefined,
  run: Fields | undefined,
  start: string | null,
  created: string | null,
  surface: ProjectQualityRun['surface'],
  historyAvailable: boolean,
): { value: ProjectQualityRun['review']; changes: number } {
  const latest = object(run ? run.deliveryReview : data?.deliveryReview);
  const knownProjection = data?.deliveryProjectionVersion === 1;
  const validCurrentInfo = !!(
    latest &&
    reviewDecision(latest.decision) &&
    date(latest.reviewedAt) &&
    (!created || Date.parse(latest.reviewedAt as string) >= Date.parse(created)) &&
    fingerprint(latest.fingerprint)
  );
  const evidence = rows.slice(0, reviewLimit);
  const valid = evidence.filter(
    (row) =>
      reviewDecision(row.decision) &&
      date(row.reviewedAt) &&
      (!created || Date.parse(row.reviewedAt) >= Date.parse(created)) &&
      fingerprint(row.fingerprint) &&
      (row.origin === 'saved' || row.origin === 'legacy_snapshot'),
  );
  const head = valid.at(-1);
  const ordered = valid.every(
    (row, i) => i === 0 || Date.parse(row.reviewedAt) >= Date.parse(valid[i - 1].reviewedAt),
  );
  const matchingHead = head
    ? validCurrentInfo &&
      !!latest &&
      head.decision === latest.decision &&
      head.reviewedAt === latest.reviewedAt &&
      head.fingerprint === latest.fingerprint
    : knownProjection && data?.deliveryReview === null;
  const complete =
    surface === 'native' &&
    !!run &&
    historyAvailable &&
    ordered &&
    knownProjection &&
    matchingHead &&
    rows.length <= reviewLimit &&
    valid.length === evidence.length &&
    valid.every((row) => row.origin === 'saved');
  const first = complete ? valid[0] : undefined;
  const accepted = valid.find((row) => row.decision === 'accepted');
  const acceptedObserved = !!accepted || (validCurrentInfo && latest?.decision === 'accepted');
  const firstAcceptedAt = complete ? (accepted?.reviewedAt ?? null) : null;
  const changes =
    valid.filter((row) => row.decision === 'changes_requested').length +
    Number(
      validCurrentInfo &&
        latest?.decision === 'changes_requested' &&
        !matchingHead &&
        rows.length <= reviewLimit,
    );
  return {
    value: {
      coverage: complete ? 'complete' : valid.length || validCurrentInfo ? 'partial' : 'unavailable',
      firstDecision: first ? reviewDecision(first.decision)! : complete ? 'unreviewed' : 'unknown',
      firstReviewId: first?.id ?? null,
      acceptedObserved,
      firstAcceptedAt,
      firstAcceptanceMs: elapsed(start, firstAcceptedAt),
    },
    changes,
  };
}

function addCost(result: ProjectQualityCost, cost: ProjectQualityCost) {
  result.requestCount += cost.requestCount;
  result.unknownRequests += cost.unknownRequests;
  result.unreadableRequests += cost.unreadableRequests;
  result.incompleteRuns += cost.incompleteRuns;
  for (const item of cost.estimated) {
    let estimate = result.estimated.find(({ currency }) => currency === item.currency);
    if (!estimate) {
      estimate = { currency: item.currency, amount: 0, requestCount: 0 };
      result.estimated.push(estimate);
    }
    if (!Number.isFinite(estimate.amount + item.amount)) {
      result.unknownRequests += item.requestCount;
      if (!cost.incompleteRuns) result.incompleteRuns++;
      continue;
    }
    estimate.amount += item.amount;
    estimate.requestCount += item.requestCount;
  }
}

function median(values: number[]) {
  if (!values.length) return null;
  values.sort((a, b) => a - b);
  const center = Math.floor(values.length / 2);
  return values.length % 2 ? values[center] : (values[center - 1] + values[center]) / 2;
}

function aggregate(runs: ProjectQualityRun[]): ProjectQualityMetrics {
  let executionCompleted = 0;
  let independentReviewRuns = 0;
  let reviewRounds = 0;
  let reviewRoundSamples = 0;
  let acceptedFirst = 0;
  let otherFirst = 0;
  let unreviewed = 0;
  let unknown = 0;
  let accepted = 0;
  const executionTimes: number[] = [];
  const acceptanceTimes: number[] = [];
  const cost = readCost([]);
  const intervention = {
    runs: 0,
    actions: 0,
    reworkRuns: 0,
    unknownRuns: 0,
    reviewChangeRequests: 0,
    userMessages: 0,
    reconciliations: 0,
    revisionFollowups: 0,
    replanRequests: 0,
  };
  const tools = { observedCalls: 0, repeatedToolNameCalls: 0, incompleteRuns: 0 };
  for (const run of runs) {
    executionCompleted += Number(run.status === 'DONE');
    if (run.execution.reviewRounds !== null) {
      reviewRoundSamples++;
      reviewRounds += run.execution.reviewRounds;
      independentReviewRuns += Number(run.execution.reviewRounds > 0);
    }
    if (run.execution.elapsedMs !== null) executionTimes.push(run.execution.elapsedMs);
    if (run.review.firstDecision === 'accepted') acceptedFirst++;
    else if (run.review.firstDecision === 'changes_requested') otherFirst++;
    else if (run.review.firstDecision === 'unreviewed') unreviewed++;
    else unknown++;
    accepted += Number(run.review.acceptedObserved);
    if (run.review.firstAcceptanceMs !== null) acceptanceTimes.push(run.review.firstAcceptanceMs);
    addCost(cost, run.cost);
    const item = run.intervention;
    const actions = item.reviewChangeRequests + item.userMessages + item.reconciliations;
    intervention.runs += Number(actions > 0);
    intervention.actions += actions;
    intervention.reworkRuns += Number(item.reviewChangeRequests > 0 || item.replanRequests > 0);
    intervention.unknownRuns += Number(item.coverage !== 'complete');
    intervention.reviewChangeRequests += item.reviewChangeRequests;
    intervention.userMessages += item.userMessages;
    intervention.reconciliations += item.reconciliations;
    intervention.revisionFollowups += item.revisionFollowups;
    intervention.replanRequests += item.replanRequests;
    tools.observedCalls += run.tools.observedCalls;
    tools.repeatedToolNameCalls += run.tools.repeatedToolNameCalls;
    tools.incompleteRuns += Number(run.tools.coverage !== 'complete');
  }
  const reviewed = acceptedFirst + otherFirst;
  return {
    runs: runs.length,
    executionCompleted,
    executionTimeSamples: executionTimes.length,
    medianExecutionMs: median(executionTimes),
    independentReviewRuns,
    reviewRounds,
    reviewRoundSamples,
    review: {
      acceptedFirst,
      otherFirst,
      unreviewed,
      unknown,
      reviewed,
      accepted,
      firstAcceptanceRate: reviewed >= minimumRateSamples ? acceptedFirst / reviewed : null,
      acceptanceTimeSamples: acceptanceTimes.length,
      medianAcceptanceMs: median(acceptanceTimes),
    },
    cost,
    intervention,
    tools,
  };
}

function agentGroup(run: ProjectQualityRun): ProjectQualityAgentGroup {
  const count = run.execution.startedAgents;
  if (run.execution.agentEvidence !== 'complete' || !count) return 'unknown';
  return count >= 9 ? '9+' : agentGroups[count - 1];
}

/**
 * 单个短读事务绑定批次证据到同一数据库视图，批次之间释放快照以便取消。
 * EN: Each short read transaction pins one batch; snapshots are released between cancellation checks.
 */
function readBatch<T>(store: Store, consume: () => T): T {
  if (store.db.isTransaction) return consume();
  store.db.exec('BEGIN');
  try {
    return consume();
  } finally {
    store.db.exec('ROLLBACK');
  }
}

/**
 * 批量读取样本的有界证据，不展开事件、账本和工具正文。
 * EN: Reads bounded sample evidence in batches without expanding events, ledgers, or tools.
 */
function readEvidence(
  store: Store,
  ids: string[],
  projectId: string,
  historyAvailable: boolean,
  unreadable: { count: number },
): ProjectQualityRun[] {
  const db = statements(store);
  const selection = JSON.stringify(ids);
  // 先按本批 ID 查找，再核验项目归属，避免每批重新遍历整个项目。
  // EN: Drive the join from this batch of IDs so ownership checks never walk the whole project per batch.
  const runs = db
    .prepare(
      selected +
        ` SELECT r.id,r.revision,${issue('runs', 'r')} issue,${compactBody('r', bodyLimit)}
      FROM selected s CROSS JOIN runs r ON r.id=s.id WHERE ${ownership}=? AND ${runKind} IS NOT 'chat'`,
    )
    .all(selection, projectId) as RunRow[];
  if (runs.length !== ids.length)
    throw new AppError('PROJECT_QUALITY_CHANGED', '项目任务范围已变化，请刷新首屏', false, null, 409);
  const runMap = new Map(runs.map((row) => [row.id, row]));

  const roots = group(
    db
      .prepare(
        selected +
          ` SELECT r.id runId,t.id,t.revision,${compactBody('t', detailLimit)}
      FROM selected s JOIN runs r ON r.id=s.id
      JOIN tasks t ON t.id=COALESCE(${jsonField('r', 'readModel.rootTaskId')},${jsonField('r', 'rootTaskId')})
      WHERE t.run_id=s.id AND NOT ${issue('tasks', 't')}`,
      )
      .all(selection) as RootRow[],
  );
  const reviews = group(
    historyAvailable
      ? (db
          .prepare(
            selected +
              ` SELECT h.run_id runId,h.id,h.decision,h.reviewed_at reviewedAt,h.fingerprint,h.origin
      ${boundedRows('delivery_review_history_v1', 'h', reviewLimit)} ORDER BY h.rowid`,
          )
          .all(selection) as ReviewRow[])
      : [],
  );
  const events = group(
    db
      .prepare(
        selected +
          ` SELECT e.run_id runId,e.seq,e.type,e.task_id taskId,e.occurred_at occurredAt
      FROM selected s CROSS JOIN events e ON e.rowid IN (
        SELECT rowid FROM events WHERE run_id=s.id ORDER BY seq LIMIT ${eventLimit + 1}
      ) ORDER BY e.seq`,
      )
      .all(selection) as EventRow[],
  );
  const projectedTask = jsonField('a', 'taskId');
  const attempts = group(
    db
      .prepare(
        selected +
          ` SELECT a.run_id runId,${projectedTask} taskId,t.id matchedTaskId,${issue('attempts', 'a')} issue
      ${boundedRows('attempts', 'a', attemptLimit)}
      LEFT JOIN tasks t ON t.id=${projectedTask} AND t.run_id=a.run_id AND NOT ${issue('tasks', 't')}`,
      )
      .all(selection) as AttemptRow[],
  );

  const dirtyAvailable = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='project_usage_dirty_v1'")
    .get();
  const dirty = dirtyAvailable
    ? ' OR EXISTS(SELECT 1 FROM project_usage_dirty_v1 d WHERE d.record_id=q.id)'
    : '';
  const costs = group(
    db
      .prepare(
        selected +
          ` SELECT q.run_id runId,q.id,q.revision,
      CASE WHEN length(q.data)<=${detailLimit} THEN q.data END data,(${issue('requests', 'q')}${dirty}) issue
      ${boundedRows('requests', 'q', ledgerLimit)} ORDER BY q.rowid`,
      )
      .all(selection) as CostRow[],
  );
  const inbox = group(
    db
      .prepare(
        selected +
          ` SELECT i.run_id runId,${compactBody('i', detailLimit)}
      ${boundedRows('inbox', 'i', smallEvidenceLimit)} ORDER BY i.rowid`,
      )
      .all(selection) as ActionRow[],
  );
  const decisions = group(
    db
      .prepare(
        selected +
          ` SELECT d.run_id runId,${compactBody('d', detailLimit)}
      ${boundedRows('decisions', 'd', smallEvidenceLimit)} ORDER BY d.rowid`,
      )
      .all(selection) as ActionRow[],
  );
  const operations = group(
    db
      .prepare(
        selected +
          ` SELECT o.run_id runId,COALESCE(${jsonField('o', 'readModel.name')},${jsonField('o', 'name')}) name,
      COALESCE(${jsonField('o', 'readModel.status')},${jsonField('o', 'status')}) status,${issue('tool_operations', 'o')} issue
      ${boundedRows('tool_operations', 'o', toolLimit)} ORDER BY o.rowid`,
      )
      .all(selection) as ToolRow[],
  );
  const followups = group(
    db
      .prepare(
        selected +
          ` SELECT s.id runId,(${ownership}=? AND ${runKind}='task') sameProjectTask
      FROM selected s CROSS JOIN runs r ON r.rowid IN (
        SELECT rowid FROM runs WHERE json_extract(data,'$.sourceRunId')=s.id ORDER BY rowid LIMIT ${smallEvidenceLimit + 1}
      ) ORDER BY r.rowid`,
      )
      .all(selection, projectId) as FollowupRow[],
  );

  return ids.map((id) => {
    const row = runMap.get(id)!;
    const data = internalJson(row.data);
    const model = object(data?.readModel);
    const body = boundedBody(row, bodyLimit);
    const run =
      !row.issue && body?.id === id && body.projectId === projectId && body.kind === 'task'
        ? body
        : undefined;
    const status = Status.safeParse(
      run?.status ?? (data?.revision === row.revision ? (model?.status ?? data?.status) : null),
    );
    const createdAt = date(model?.createdAt ?? data?.createdAt ?? run?.createdAt);
    const executionKind = object(run?.execution)?.kind;
    const surface = run
      ? executionKind === 'docker-agent'
        ? 'terminal'
        : executionKind === 'native' || run.execution === undefined
          ? 'native'
          : 'unknown'
      : object(model?.execution)?.kind === 'docker-agent'
        ? 'terminal'
        : 'unknown';
    if (!run || !status.success) unreadable.count++;

    const rootId = str(model?.rootTaskId ?? data?.rootTaskId ?? run?.rootTaskId);
    const rootRow = roots(id)[0];
    const root = rootRow ? boundedBody(rootRow, detailLimit) : undefined;
    const rootVerified = root && root.id === rootId && root.runId === id && root.status === 'DONE';
    const candidateCompletion =
      status.success && status.data === 'DONE' && rootVerified ? date(object(root.result)?.verifiedAt) : null;
    const completedAt =
      candidateCompletion && (!createdAt || Date.parse(candidateCompletion) >= Date.parse(createdAt))
        ? candidateCompletion
        : null;

    const eventRows = events(id);
    const startType =
      surface === 'native' ? 'agent.started' : surface === 'terminal' ? 'terminal.started' : null;
    const firstIndex =
      rootId && startType
        ? eventRows.findIndex((event) => event.taskId === rootId && event.type === startType)
        : -1;
    const prefix = eventRows.slice(0, firstIndex + 1);
    const candidateStart =
      firstIndex >= 0 && prefix.every((event, index) => event.seq === index + 1)
        ? date(eventRows[firstIndex].occurredAt)
        : null;
    const startedAt =
      candidateStart && (!createdAt || Date.parse(candidateStart) >= Date.parse(createdAt))
        ? candidateStart
        : null;

    const attemptRows = attempts(id);
    const startedTasks = new Set(
      attemptRows
        .slice(0, attemptLimit)
        .flatMap((attempt) =>
          !attempt.issue && attempt.taskId && attempt.taskId === attempt.matchedTaskId
            ? [attempt.taskId]
            : [],
        ),
    );
    const agentEvidence: ProjectQualityEvidence =
      !run || !rootId || !startedTasks.size
        ? 'unavailable'
        : attemptRows.length > attemptLimit ||
            attemptRows.some(
              (attempt) => attempt.issue || !attempt.taskId || attempt.taskId !== attempt.matchedTaskId,
            ) ||
            eventRows.some(
              (event) => event.type === startType && (!event.taskId || !startedTasks.has(event.taskId)),
            ) ||
            !startedTasks.has(rootId)
          ? 'partial'
          : 'complete';
    const contract = object(run?.contract);
    const peerState = object(run?.peerReview);
    const independentReview: ProjectQualityReviewGroup =
      surface !== 'native' || !contract
        ? 'unknown'
        : object(contract.peerReview) && Array.isArray(peerState?.bindings) && peerState.bindings.length > 0
          ? 'enabled'
          : contract.peerReview === undefined && run?.peerReview === undefined
            ? 'disabled'
            : 'unknown';
    const reviewerIds = peerState?.reviewerTaskIds;
    const startedReviewers =
      independentReview === 'disabled'
        ? 0
        : Array.isArray(reviewerIds) && reviewerIds.every((reviewerId) => typeof reviewerId === 'string')
          ? new Set(reviewerIds.filter((reviewerId) => startedTasks.has(reviewerId))).size
          : null;

    const review = reviewEvidence(
      reviews(id),
      row.issue ? undefined : data,
      run,
      startedAt,
      createdAt,
      surface,
      historyAvailable,
    );
    return {
      runId: id,
      title: str(model?.title ?? data?.title)?.slice(0, 240) ?? null,
      status: !row.issue && status.success ? status.data : null,
      createdAt,
      archived:
        typeof (model?.archived ?? data?.archived) === 'boolean'
          ? ((model?.archived ?? data?.archived) as boolean)
          : null,
      surface,
      execution: {
        startedAt,
        completedAt,
        elapsedMs: elapsed(startedAt, completedAt),
        startedAgents: startedTasks.size || null,
        startedReviewers,
        agentEvidence,
        independentReview,
        reviewRounds: Array.isArray(peerState?.rounds)
          ? peerState.rounds.length
          : independentReview === 'disabled'
            ? 0
            : null,
      },
      review: review.value,
      cost: readCost(costs(id)),
      intervention: readActions(inbox(id), decisions(id), followups(id), review, surface),
      tools: readTools(operations(id), surface),
    };
  });
}

/**
 * 原生用户补充和人工核验分开计数，来源谱系只证明关联。
 * EN: Counts explicit user messages and reconciliations separately; revision links establish lineage.
 */
function readActions(
  inbox: ActionRow[],
  decisions: ActionRow[],
  followups: FollowupRow[],
  review: ReturnType<typeof reviewEvidence>,
  surface: ProjectQualityRun['surface'],
): ProjectQualityRun['intervention'] {
  let userMessages = 0;
  let replanRequests = 0;
  let reconciliations = 0;
  let incomplete =
    surface !== 'native' ||
    review.value.coverage !== 'complete' ||
    [inbox, decisions, followups].some((rows) => rows.length > smallEvidenceLimit);
  for (const row of inbox.slice(0, smallEvidenceLimit)) {
    const value = boundedBody(row, detailLimit);
    if (!value || value.runId !== row.runId || !Object.hasOwn(value, 'createdAt')) incomplete = true;
    else if (!value.source && value.direction !== 'outgoing') {
      userMessages++;
      if (value.intent === 'replan' && value.status === 'APPLIED') replanRequests++;
    }
  }
  for (const row of decisions.slice(0, smallEvidenceLimit)) {
    const value = boundedBody(row, detailLimit);
    if (!value || value.runId !== row.runId || !str(value.source)) incomplete = true;
    else if (value.source === 'user') reconciliations++;
  }
  return {
    reviewChangeRequests: review.changes,
    userMessages,
    reconciliations,
    revisionFollowups: followups.slice(0, smallEvidenceLimit).filter((row) => row.sameProjectTask === 1)
      .length,
    replanRequests,
    coverage: incomplete ? 'partial' : 'complete',
  };
}

/**
 * 同名已收口工具调用只代表复用工具名，不读取参数或文件路径。
 * EN: Repeated finalized tool names indicate name reuse without reading arguments or paths.
 */
function readTools(rows: ToolRow[], surface: ProjectQualityRun['surface']): ProjectQualityRun['tools'] {
  if (surface !== 'native') return { observedCalls: 0, repeatedToolNameCalls: 0, coverage: 'unavailable' };
  const names = new Set<string>();
  let observedCalls = 0;
  let incomplete = rows.length > toolLimit;
  for (const row of rows.slice(0, toolLimit)) {
    if (row.issue || !row.name || (row.status !== 'DONE' && row.status !== 'FAILED')) incomplete = true;
    else {
      names.add(row.name);
      observedCalls++;
    }
  }
  return {
    observedCalls,
    repeatedToolNameCalls: observedCalls - names.size,
    coverage: incomplete ? 'partial' : 'complete',
  };
}

export async function projectQuality(
  store: Store,
  projectId: string,
  query: z.output<typeof querySchema>,
  signal?: AbortSignal,
): Promise<ProjectQualityReport> {
  const db = statements(store);
  signal?.throwIfAborted();

  const { ids, historyAvailable, globalUnknownCount } = readBatch(store, () => {
    if (!db.prepare('SELECT id FROM projects WHERE id=?').get(projectId))
      throw new AppError('NOT_FOUND', '项目不存在', false, null, 404);
    const before = query.before;
    if (
      before &&
      !db
        .prepare(`SELECT r.id FROM runs r WHERE r.id=? AND ${ownership}=? AND ${runKind} IS NOT 'chat'`)
        .get(before, projectId)
    )
      throw new AppError('PAGE_CURSOR', '项目质量分页位置已失效，请刷新首屏', false, null, 409);

    // 与任务中心共享范围表达式索引。以 UUID 分页，不将随机标识误作日期顺序。
    // EN: Shares the task-center ownership expression index. UUID ordering is stable but carries no time meaning.
    const ids = db
      .prepare(
        `SELECT r.id FROM runs r WHERE ${ownership}=? AND ${runKind} IS NOT 'chat'
       ${before ? 'AND r.id<?' : ''} ORDER BY r.id DESC LIMIT ?`,
      )
      .all(projectId, ...(before ? [before] : []), query.limit + 1) as { id: string }[];
    const historyAvailable = !!db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='delivery_review_history_v1'")
      .get();
    const unknown = db
      .prepare(`SELECT COUNT(*) count FROM (SELECT r.id FROM runs r WHERE ${ownership}='' LIMIT 1001)`)
      .get() as { count: number };
    return { ids, historyAvailable, globalUnknownCount: unknown.count > 1000 ? null : unknown.count };
  });

  const runs: ProjectQualityRun[] = [];
  const unreadable = { count: 0 };
  const sampled = ids.slice(0, query.limit);
  for (let offset = 0; offset < sampled.length; offset += 4) {
    await yieldRead();
    signal?.throwIfAborted();
    const ids = sampled.slice(offset, offset + 4).map(({ id }) => id);
    runs.push(...readBatch(store, () => readEvidence(store, ids, projectId, historyAvailable, unreadable)));
  }
  signal?.throwIfAborted();
  const hasMore = ids.length > query.limit;
  return {
    projectId,
    generatedAt: new Date().toISOString(),
    page: {
      limit: query.limit,
      before: query.before ?? null,
      hasMore,
      nextBefore: hasMore ? ids[query.limit - 1].id : null,
    },
    coverage: {
      historyIncomplete: runs.filter(
        (run) => run.surface !== 'terminal' && run.review.coverage !== 'complete',
      ).length,
      unreadableRuns: unreadable.count,
      agentCountUnknown: runs.filter((run) => agentGroup(run) === 'unknown').length,
      independentReviewUnknown: runs.filter((run) => run.execution.independentReview === 'unknown').length,
      unassignedRuns: globalUnknownCount,
      minimumRateSamples,
    },
    overall: aggregate(runs),
    byAgentCount: agentGroups.map((key) => ({
      key,
      metrics: aggregate(runs.filter((run) => agentGroup(run) === key)),
    })),
    byIndependentReview: reviewGroups.map((key) => ({
      key,
      metrics: aggregate(runs.filter((run) => run.execution.independentReview === key)),
    })),
    runs,
  };
}

export function registerProjectQuality(app: FastifyInstance, store: Store) {
  app.get<{ Params: { id: string } }>('/api/projects/:id/quality', async (request, reply) => {
    const id = z.string().uuid().parse(request.params.id);
    const query = querySchema.parse(request.query);
    const cancellation = readSignal(request, reply);
    reply.header('Cache-Control', 'no-store');
    try {
      return await projectQuality(store, id, query, cancellation.signal);
    } finally {
      cancellation.detach();
    }
  });
}
