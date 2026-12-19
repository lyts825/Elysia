import type { Artifact, Operation } from '../../../packages/contracts/src/index';
import { Icon } from './Icon';
import { EmptyArtwork } from './Brand';
import { EmptyState } from './EmptyState';
import { RecordHistory } from './RecordHistory';
import type { RunDetail } from './DetailReadState';

/** 版本化交付与副作用核验共用运行的读取范围。完整记录仍按需分页读取。 */
export function RunArtifactsPanel({
  detail,
  busy,
  openArtifact,
  openVerification,
  decisionDisabledReason,
  openDelivery,
}: {
  detail: RunDetail;
  busy: boolean;
  openArtifact: (artifact: Artifact) => void;
  openVerification: (operation: Operation, runId: string) => void;
  decisionDisabledReason: (operation: Operation) => string;
  openDelivery?: () => void;
}) {
  const pending = detail.operations.filter((o) => o.status === 'UNCERTAIN');
  return (
    <>
      <div className="panel-heading">
        <h3>版本化产物</h3>
        <span>
          {detail.summaryDeferred || detail.recordCounts?.artifacts == null
            ? `已读 ${detail.artifacts.length} 个`
            : `共 ${detail.recordCounts.artifacts} 个`}
        </span>
      </div>
      {openDelivery && (
        <button className="quiet-button" onClick={openDelivery}>
          查看交付与验收
        </button>
      )}
      {detail.artifacts.map((a) => (
        <button className="artifact-card" key={a.id} onClick={() => void openArtifact(a)}>
          <span className="artifact-icon">
            <Icon name={a.name.endsWith('.diff') ? 'code' : 'file'} size={21} />
          </span>
          <div>
            <strong>{a.name}</strong>
            <p>
              v{a.version} · {a.verified ? '证据已核验' : '待验收'}
            </p>
            <small className="artifact-checksum">SHA-256 {a.hash}</small>
          </div>
          <Icon name="arrow" size={14} />
        </button>
      ))}
      {!detail.artifacts.length && (
        <EmptyState
          artwork={<EmptyArtwork kind="delivery" />}
          title="产物将在这里交付"
          description="报告、附件和 Git diff 会保留版本与来源。"
        />
      )}
      {detail.recordsLimited && !detail.summaryDeferred && (
        <RecordHistory
          runId={detail.run.id}
          kind="artifacts"
          label="全部产物"
          version={detail.recordVersions?.artifacts ?? detail.run.revision}
          total={detail.recordCounts?.artifacts}
          render={(artifact: Artifact) => (
            <button className="secondary" type="button" onClick={() => openArtifact(artifact)}>
              {artifact.name} · v{artifact.version}
            </button>
          )}
        />
      )}
      <div className="panel-heading">
        <h3>待核验操作</h3>
      </div>
      {pending.map((o) => (
        <div className="decision-card" key={o.id}>
          <strong>{o.name}</strong>
          <p>{o.error || '操作 intent 已记录，结果未确定。请核验本机证据。'}</p>
          <pre>{JSON.stringify(o.evidence || o.args, null, 2)}</pre>
          {decisionDisabledReason(o) && <p className="field-help">{decisionDisabledReason(o)}</p>}
          <button
            className="secondary"
            disabled={busy || !!decisionDisabledReason(o)}
            onClick={() => openVerification(o, detail.run.id)}
          >
            提交核验决定
          </button>
        </div>
      ))}
      {!pending.length && (
        <p className="muted small">
          {detail.detailCoverage?.operations.complete === false
            ? '操作记录不完整，无法判断是否还有待核验副作用。'
            : '当前没有待核验副作用'}
        </p>
      )}
      {detail.recordsLimited && !detail.summaryDeferred && (
        <RecordHistory
          runId={detail.run.id}
          kind="operations"
          label="全部操作记录"
          version={detail.recordVersions?.operations ?? detail.run.revision}
          total={detail.recordCounts?.operations}
        />
      )}
    </>
  );
}
