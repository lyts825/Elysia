/**
 * 保存交付审阅基线、快照与变更历史。
 * 将历史复核绑定内容哈希和当时交付基线，分别比较合同、结果与产物；缺失或坏基线显示未知，不能显示为零变化。
 * EN: Stores delivery-review baselines, snapshots, and change history. Binds reviews to content hashes/baselines and compares contract/result/artifacts separately; missing or invalid baselines mean unknown rather than zero changes.
 */
import { AppError, type Run, type Task } from '../../../packages/contracts/src/index.js';
import { z } from 'zod';
import type {
  DeliveryArtifactChange,
  DeliveryArtifactChangePage,
  DeliveryArtifactMetadata,
  DeliveryChangeSummary,
  DeliveryReviewHistory,
  DeliveryReviewHistoryDetail,
  DeliveryReviewHistoryItem,
  DeliveryUserReview,
} from '../../../packages/contracts/src/workflow.js';
import { hash, id, stable, type Store } from '../../../packages/storage/src/index.js';
import { deliveryArtifactMetadata, deliveryFingerprintFromArtifacts } from './delivery-fingerprint.js';
import { cachedDeliveryRead } from './delivery-read-cache.js';
import { equalDeliveryArtifactMetadata } from '../../../packages/storage/src/artifact-delivery-metadata.js';

/**
 * 只保存比较所需摘要与产物语义字段；它不是旧文件内容的永久备份。
 * EN: Stores only comparison summaries and semantic artifact metadata, not permanent copies of old file bytes.
 */
export type DeliveryBaseline = {
  version: 1;
  fingerprint: string;
  rootTaskId: string;
  status: string;
  deliverablesHash: string;
  deliverablesCount: number;
  criteriaHash: string;
  criteriaCount: number;
  resultHash: string;
  artifacts: DeliveryArtifactMetadata[];
};
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const baselineSchema = z.object({
  version: z.literal(1),
  fingerprint: digest,
  rootTaskId: z.string().min(1),
  status: z.string().min(1),
  deliverablesHash: digest,
  deliverablesCount: z.number().int().nonnegative(),
  criteriaHash: digest,
  criteriaCount: z.number().int().nonnegative(),
  resultHash: digest,
  artifacts: z
    .array(
      z.object({
        id: z.string().min(1),
        taskId: z.string().min(1),
        name: z.string(),
        version: z.number().int().nonnegative(),
        hash: digest,
        mediaType: z.string(),
        verified: z.boolean(),
      }),
    )
    .refine((items) => new Set(items.map((artifact) => artifact.id)).size === items.length),
});
/**
 * 比较元数据可能来自旧版或损坏记录，不能据此猜测比较结果。
 * EN: Stored comparison metadata may come from older or damaged records; never infer a comparison from it.
 */
function readBaseline(raw: string): DeliveryBaseline | undefined {
  try {
    const parsed = baselineSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return;
  }
}
type HistoryRow = {
  id: string;
  decision: DeliveryUserReview['decision'];
  reviewed_at: string;
  fingerprint: string;
  note_preview: string;
  criteria_notes_count: number;
  origin: DeliveryReviewHistoryItem['origin'];
  baseline_available: number;
};
const itemColumns =
  'id,decision,reviewed_at,fingerprint,note_preview,criteria_notes_count,origin,baseline_json IS NOT NULL AS baseline_available';
/**
 * 将历史索引行转为公开小型视图，转换布尔字段且不加载完整复核正文。
 * EN: Maps a history index row to a small public view, converting booleans without loading full reviews.
 */
const item = (row: HistoryRow): DeliveryReviewHistoryItem => ({
  id: row.id,
  decision: row.decision,
  reviewedAt: row.reviewed_at,
  fingerprint: row.fingerprint,
  notePreview: row.note_preview,
  criteriaNotesCount: row.criteria_notes_count,
  origin: row.origin,
  baselineAvailable: !!row.baseline_available,
});
/**
 * 排除 reviewId 后计算复核内容哈希，使相同正文的身份不依赖记录 ID。
 * EN: Hashes review content without reviewId so content identity does not depend on record ID.
 */
const reviewHash = ({ reviewId: _reviewId, ...review }: DeliveryUserReview) => hash(stable(review));

/**
 * 权威复核快照独立于大型run.updated事件和二进制对象保留。
 * EN: Authoritative review snapshots, independent of large run.updated events and binary object retention.
 */
export function initializeDeliveryReviewHistory(store: Store) {
  store.db.exec(`
    CREATE TABLE IF NOT EXISTS delivery_review_history_v1(
      id TEXT PRIMARY KEY,run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      review_hash TEXT NOT NULL,decision TEXT NOT NULL,reviewed_at TEXT NOT NULL,fingerprint TEXT NOT NULL,
      note_preview TEXT NOT NULL,criteria_notes_count INTEGER NOT NULL,origin TEXT NOT NULL,
      review_json TEXT NOT NULL CHECK(json_valid(review_json)),
      baseline_json TEXT CHECK(baseline_json IS NULL OR json_valid(baseline_json))
    );
    CREATE INDEX IF NOT EXISTS delivery_review_history_run ON delivery_review_history_v1(run_id);
  `);
}
/**
 * 捕获交付指纹及产物元数据，作为后续复核和差异比较的基线。
 * EN: Captures delivery fingerprints and artifact metadata as the baseline for later reviews and comparisons.
 */
export function captureDeliveryBaseline(
  store: Store,
  run: Run,
  root: Task,
  artifacts?: DeliveryArtifactMetadata[],
): DeliveryBaseline {
  /**
   * 从同一运行、根任务和产物元数据构造完整交付基线，分别绑定合同、结果和产物摘要供后续变化比较。
   * EN: Captures a baseline from one run/root/artifact view, separately hashing contract, result and artifacts for later change comparison.
   */
  const capture = (): DeliveryBaseline => {
    const metadata = artifacts ?? deliveryArtifactMetadata(store, run.id);
    return {
      version: 1,
      fingerprint: deliveryFingerprintFromArtifacts(run, root, metadata),
      rootTaskId: root.id,
      status: root.status,
      deliverablesHash: hash(stable(root.spec.deliverables)),
      deliverablesCount: root.spec.deliverables.length,
      criteriaHash: hash(stable(root.spec.acceptanceCriteria)),
      criteriaCount: root.spec.acceptanceCriteria.length,
      resultHash: hash(stable(root.result ?? null)),
      artifacts: metadata,
    };
  };
  return artifacts
    ? capture()
    : cachedDeliveryRead(store, run.id, `baseline:${root.id}:${root.revision}`, capture);
}
/**
 * 将用户复核及其基线写入历史，保留记录来源。
 * EN: Writes a user review and its baseline to history while retaining record provenance.
 */
export function appendDeliveryReview(
  store: Store,
  runId: string,
  review: DeliveryUserReview,
  baseline: DeliveryBaseline | null,
  origin: DeliveryReviewHistoryItem['origin'] = 'saved',
): DeliveryUserReview {
  const snapshot = { ...review, reviewId: review.reviewId ?? id() };
  store.db
    .prepare(
      `INSERT INTO delivery_review_history_v1(
    id,run_id,review_hash,decision,reviewed_at,fingerprint,note_preview,criteria_notes_count,origin,review_json,baseline_json
  ) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      snapshot.reviewId,
      runId,
      reviewHash(snapshot),
      snapshot.decision,
      snapshot.reviewedAt,
      snapshot.fingerprint,
      snapshot.note.slice(0, 400),
      snapshot.criteriaNotes.length,
      origin,
      stable(snapshot),
      baseline ? stable(baseline) : null,
    );
  return snapshot;
}
/**
 * 只迁移当前仍存在的旧复核，不从更早普通事件重建历史。 已有用户复核时确保存在对应的历史快照；没有复核时返回 undefined。
 * EN: Only the currently surviving old review can be imported; earlier ordinary events are not reconstructed. Ensures a historical snapshot exists for the surviving review; no current review returns undefined.
 */
export function ensureCurrentReviewSnapshot(store: Store, run: Run): string | undefined {
  if (!run.deliveryReview) return;
  return store.tx(() => {
    const latest = store.db
      .prepare(
        'SELECT id,review_hash FROM delivery_review_history_v1 WHERE run_id=? ORDER BY rowid DESC LIMIT 1',
      )
      .get(run.id) as { id: string; review_hash: string } | undefined;
    if (latest?.review_hash === reviewHash(run.deliveryReview!)) return latest.id;
    return appendDeliveryReview(
      store,
      run.id,
      { ...run.deliveryReview!, reviewId: id() },
      null,
      'legacy_snapshot',
    ).reviewId;
  });
}
/**
 * 严格限定运行归属，只读校验选择时不导入或修改来源。
 * EN: Read only: strict run ownership; never import or mutate a source while validating a selection.
 */
export function savedReviewSnapshot(
  store: Store,
  runId: string,
  reviewId: string,
): DeliveryUserReview | undefined {
  if (
    !store.db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='delivery_review_history_v1'")
      .get()
  )
    return;
  const row = store.db
    .prepare(
      'SELECT review_json,fingerprint,review_hash FROM delivery_review_history_v1 WHERE run_id=? AND id=?',
    )
    .get(runId, reviewId) as { review_json: string; fingerprint: string; review_hash: string } | undefined;
  if (!row) return;
  try {
    const review = JSON.parse(row.review_json) as DeliveryUserReview;
    if (
      !review ||
      (review.reviewId !== undefined && review.reviewId !== reviewId) ||
      review.fingerprint !== row.fingerprint ||
      reviewHash(review) !== row.review_hash
    )
      throw new Error('Inconsistent review snapshot');
    return review;
  } catch {
    throw new AppError(
      'DELIVERY_REVIEW_UNREADABLE',
      '原复核记录完整性核验失败，请修复记录后重新选择',
      true,
      null,
      422,
    );
  }
}
/**
 * 构造无法证明当前变化的明确 unknown 摘要，保留原因与基线可读性，避免伪造零变化。
 * EN: Builds an explicit unknown-change summary with reason/baseline availability instead of inventing zero changes.
 */
const unknown = (
  reason: 'baseline_missing' | 'baseline_invalid' | 'current_unreadable',
  baseline: 'known' | 'unknown',
): DeliveryChangeSummary => ({
  baseline,
  status: 'unknown',
  reason,
  fields: null,
  artifacts: null,
});
/**
 * 按稳定产物 ID 比较增删改，并核对整体指纹与逐字段差异是否自洽，不一致时返回未知。
 * EN: Compares additions, removals, and changes by stable artifact ID and verifies consistency between whole fingerprints and field differences; inconsistency returns unknown.
 */
function compareBaselines(
  before: DeliveryBaseline,
  current: DeliveryBaseline,
  items?: DeliveryArtifactChange[],
): DeliveryChangeSummary {
  const present = new Map(current.artifacts.map((artifact) => [artifact.id, artifact]));
  const unchanged = before.fingerprint === current.fingerprint;
  const changes = unchanged ? undefined : items;
  let removed = 0,
    changed = 0;
  for (const prior of before.artifacts) {
    const after = present.get(prior.id);
    present.delete(prior.id);
    if (!after) removed++;
    else if (equalDeliveryArtifactMetadata(prior, after)) continue;
    else changed++;
    changes?.push({
      artifactId: prior.id,
      kind: after ? 'changed' : 'removed',
      before: prior,
      after: after ?? null,
      currentArtifactId: after?.id ?? null,
    });
  }
  const fields = {
    root: before.rootTaskId !== current.rootTaskId,
    status: before.status !== current.status,
    deliverables: before.deliverablesHash !== current.deliverablesHash,
    criteria: before.criteriaHash !== current.criteriaHash,
    result: before.resultHash !== current.resultHash,
  };
  const artifacts = { added: present.size, removed, changed };
  if (unchanged && (Object.values(fields).some(Boolean) || Object.values(artifacts).some(Boolean)))
    return unknown('baseline_invalid', 'unknown');
  if (changes) {
    // 历史顺序在前、新增顺序在后，保留同排序权重 ID 的相对位置。
    // EN: Keep history before additions to preserve relative order for collation ties.
    for (const after of present.values())
      changes.push({ artifactId: after.id, kind: 'added', before: null, after, currentArtifactId: after.id });
    changes.sort((a, b) => a.artifactId.localeCompare(b.artifactId, 'en'));
  }
  return { baseline: 'known', status: unchanged ? 'unchanged' : 'changed', fields, artifacts };
}
/**
 * 历史基线缺失、损坏和当前不可读分别返回原因，不能将无法比较视为未变化。
 * EN: Reports missing/corrupt baselines separately from unreadable current delivery; inability to compare is never treated as unchanged.
 */
function reviewComparison(
  store: Store,
  runId: string,
  reviewId: string,
  current: DeliveryBaseline | null,
  items?: DeliveryArtifactChange[],
): DeliveryChangeSummary {
  const row = store.db
    .prepare('SELECT baseline_json,fingerprint FROM delivery_review_history_v1 WHERE run_id=? AND id=?')
    .get(runId, reviewId) as { baseline_json: string | null; fingerprint: string } | undefined;
  if (!row?.baseline_json) return unknown('baseline_missing', 'unknown');
  const before = readBaseline(row.baseline_json);
  if (!before || before.fingerprint !== row.fingerprint) return unknown('baseline_invalid', 'unknown');
  return current ? compareBaselines(before, current, items) : unknown('current_unreadable', 'known');
}
/**
 * 返回某份历史复核相对当前基线的字段级比较摘要。
 * EN: Returns a field-level summary comparing a historical review baseline with current delivery.
 */
export function deliveryChanges(
  store: Store,
  runId: string,
  reviewId: string,
  current: DeliveryBaseline | null,
): DeliveryChangeSummary {
  if (!current) return reviewComparison(store, runId, reviewId, current);
  // 总览与历史详情共享小型摘要；运行内容或历史快照变更后按代际重新核验。
  // EN: Overview and history detail share a compact summary, revalidated after run or history writes.
  return cachedDeliveryRead(store, runId, `change-summary:${reviewId}:${current.fingerprint}`, () =>
    reviewComparison(store, runId, reviewId, current),
  );
}
/**
 * 一页比较绑定一份不可变复核和一个当前交付指纹。
 * EN: A page is pinned to one immutable review and one current delivery fingerprint.
 */
export function deliveryArtifactChanges(
  store: Store,
  run: Run,
  reviewId: string,
  expectedCurrentFingerprint: string,
  offset = 0,
  artifactId?: string,
): DeliveryArtifactChangePage {
  if (
    !store.db
      .prepare('SELECT 1 FROM delivery_review_history_v1 WHERE run_id=? AND id=?')
      .get(run.id, reviewId)
  )
    throw new AppError('NOT_FOUND', '复核历史不存在', false, null, 404);
  let current: DeliveryBaseline;
  try {
    const root = store.get<Task>('tasks', run.rootTaskId);
    if (!root || root.runId !== run.id) throw new Error('Current delivery unavailable');
    current = captureDeliveryBaseline(store, run, root);
  } catch (error) {
    if ((error as { code?: string })?.code === 'ERR_SQLITE_ERROR') throw error;
    throw new AppError('DELIVERY_UNREADABLE', '当前交付暂时无法读取，请修复记录后重试。', true, null, 422);
  }
  if (current.fingerprint !== expectedCurrentFingerprint)
    throw new AppError('DELIVERY_CHANGED', '交付内容已变化，请重新读取后查看产物变更', false, null, 409);
  /**
   * 缓存键同时绑定不可变复核和当前指纹；未知基线返回 page=null，不伪造零差异集合。
   * EN: Cache keys bind both immutable review and current fingerprint; unknown baselines return page=null rather than a fabricated zero-difference set.
   */
  const comparison = cachedDeliveryRead(store, run.id, `changes:${reviewId}:${current.fingerprint}`, () => {
    const items: DeliveryArtifactChange[] = [];
    const summary = reviewComparison(store, run.id, reviewId, current, items);
    return { summary, items };
  });
  const response = {
    runId: run.id,
    reviewId,
    currentFingerprint: current.fingerprint,
    changeSummary: comparison.summary,
  };
  if (comparison.summary.status === 'unknown') return { ...response, items: [], page: null };
  const items = artifactId
    ? comparison.items.filter((item) => item.artifactId === artifactId)
    : comparison.items;
  const total = items.length;
  const hasMore = offset + 20 < total;
  return {
    ...response,
    items: items.slice(offset, offset + 20),
    page: { offset, limit: 20, total, hasMore, nextOffset: hasMore ? offset + 20 : null },
  };
}
/**
 * 保留当前可迁移旧结论后按 rowid 倒序分页，游标必须属于本运行；覆盖字段揭示旧版历史缺口。
 * EN: Preserves a migratable legacy decision before rowid-descending pagination. Cursors must belong to this run; coverage fields disclose legacy-history gaps.
 */
export function deliveryReviewHistory(store: Store, run: Run, before?: string): DeliveryReviewHistory {
  ensureCurrentReviewSnapshot(store, run);
  const limit = 20;
  let position: number | undefined;
  if (before) {
    const cursor = store.db
      .prepare('SELECT rowid position FROM delivery_review_history_v1 WHERE run_id=? AND id=?')
      .get(run.id, before) as { position: number } | undefined;
    if (!cursor) throw new AppError('PAGE_CURSOR', '复核历史位置已失效，请返回首页', false, null, 409);
    position = cursor.position;
  }
  const rows = store.db
    .prepare(
      `SELECT ${itemColumns} FROM delivery_review_history_v1 WHERE run_id=?${position === undefined ? '' : ' AND rowid<?'} ORDER BY rowid DESC LIMIT ?`,
    )
    .all(run.id, ...(position === undefined ? [] : [position]), limit + 1) as HistoryRow[];
  const counts = store.db
    .prepare(
      "SELECT COUNT(*) total,COALESCE(SUM(origin='legacy_snapshot'),0) legacy_count FROM delivery_review_history_v1 WHERE run_id=?",
    )
    .get(run.id) as { total: number; legacy_count: number };
  const selected = rows.slice(0, limit),
    hasMore = rows.length > limit;
  return {
    runId: run.id,
    items: selected.map(item),
    page: {
      limit,
      before: before ?? null,
      total: counts.total,
      hasMore,
      nextBefore: hasMore ? selected.at(-1)!.id : null,
    },
    coverage: {
      sinceVersion: '0.27.0-preview.1',
      possibleGaps: counts.legacy_count > 0,
      legacyCount: counts.legacy_count,
    },
  };
}
/**
 * 读取冻结复核正文并尽力比较当前交付；当前不可读仍保留历史记录，数据库错误不降级吞掉。
 * EN: Reads frozen review bodies and attempts current comparison. Unreadable current delivery retains history, while database errors are not swallowed as degradation.
 */
export function deliveryReviewHistoryDetail(
  store: Store,
  run: Run,
  reviewId: string,
): DeliveryReviewHistoryDetail {
  ensureCurrentReviewSnapshot(store, run);
  const row = store.db
    .prepare(`SELECT ${itemColumns},review_json FROM delivery_review_history_v1 WHERE run_id=? AND id=?`)
    .get(run.id, reviewId) as (HistoryRow & { review_json: string }) | undefined;
  if (!row) throw new AppError('NOT_FOUND', '复核历史不存在', false, null, 404);
  let current: DeliveryBaseline | null = null,
    root: Task | undefined;
  try {
    root = store.get<Task>('tasks', run.rootTaskId);
    if (root?.runId === run.id) current = captureDeliveryBaseline(store, run, root);
  } catch (error) {
    if ((error as { code?: string })?.code === 'ERR_SQLITE_ERROR') throw error;
  }
  return {
    runId: run.id,
    item: item(row),
    review: JSON.parse(row.review_json),
    changeSummary: deliveryChanges(store, run.id, reviewId, current),
    currentFingerprint: current?.fingerprint ?? null,
    runRevision: run.revision,
    rootRevision: root?.revision ?? null,
  };
}
