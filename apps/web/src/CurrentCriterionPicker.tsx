/**
 * 选择当前交付验收标准。
 * 从同一交付快照分页选择验收标准，展示完整原文与版本依据；仅返回选择，不修改验收标准本身。
 * EN: Selects the current delivery acceptance criterion. Selects criteria through pages of one delivery snapshot with full text and version evidence; it returns a choice without editing the criteria.
 */
import { EmptyState } from './EmptyState';
import { Pagination } from './Pagination';
import { ErrorBlock } from './ErrorBlock';
import { observeReadingOverflow } from './useOverflowFocusable';
import { useEffect, useId, useState } from 'react';
import type { DeliveryCriterion, DeliveryReview } from '../../../packages/contracts/src/workflow';
import { useSurfaceClient } from './SurfaceClientContext';
import './review-note-linking.css';
import './current-criterion-picker.css';

/**
 * 在固定交付快照中分页选择当前验收项，可选 null 表示整体备注。
 * 翻页同时核对运行、根修订、指纹及偏移；版本变化后保留原选择，但禁止用旧候选页继续选择。
 * EN: Page through criteria within one frozen delivery snapshot; null may represent a general note. Validate run, root revision, fingerprint, and offset on each page. After a version change keep the previous choice but prohibit further choices from an obsolete page.
 */
export function CurrentCriterionPicker({
  initial,
  selected,
  select,
  disabled = false,
  overall = false,
}: {
  initial: DeliveryReview;
  selected: number | null | undefined;
  select: (criterion: DeliveryCriterion | null) => void;
  disabled?: boolean;
  overall?: boolean;
}) {
  const { api } = useSurfaceClient();
  const group = useId();
  const [page, setPage] = useState(initial),
    [offset, setOffset] = useState(initial.criteriaPage.offset);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [retry, setRetry] = useState(0);
  useEffect(() => {
    /**
     * 首屏复用传入快照；翻页按根版本读取，并核对指纹后才更新选择列表。
     * EN: Reuse the supplied first-page snapshot. Later pages read by root revision and update candidates only after fingerprint validation.
     */
    const controller = new AbortController();
    if (offset === initial.criteriaPage.offset && !retry) {
      setPage(initial);
      setBusy(false);
      setError('');
      return;
    }
    setBusy(true);
    setError('');
    void api<DeliveryReview>(
      `/runs/${initial.runId}/delivery?criteriaOffset=${offset}&expectedRootRevision=${initial.rootRevision}`,
      undefined,
      undefined,
      controller.signal,
    )
      .then((next) => {
        if (controller.signal.aborted) return;
        if (
          next.runId !== initial.runId ||
          next.fingerprint !== initial.fingerprint ||
          next.rootRevision !== initial.rootRevision ||
          next.criteriaPage.offset !== offset
        )
          throw Error('交付版本已变化，请重新读取后选择；草稿保持不变。');
        setPage(next);
      })
      .catch((issue) => {
        if (!controller.signal.aborted) setError(issue instanceof Error ? issue.message : '验收项读取失败。');
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [api, initial, offset, retry]);
  return (
    <fieldset className="criterion-picker current-criterion-picker" disabled={disabled || busy}>
      <legend>手动选择当前验收项</legend>
      <p className="current-criterion-selection">
        当前草稿选择：
        {selected === undefined
          ? '尚未选择'
          : selected === null
            ? '整体备注（不关联单项）'
            : `第 ${selected + 1} 项${page.criteria.some((item) => item.index === selected) ? '' : '（不在本页）'}`}
      </p>
      {overall && (
        <label className="workflow-note-choice current-criterion-overall" data-selected={selected === null}>
          <input type="radio" name={group} checked={selected === null} onChange={() => select(null)} />
          <span>整体备注（不关联单项）</span>
        </label>
      )}
      {page.criteria.map((item) => (
        <section className="criterion-picker-option" data-selected={selected === item.index} key={item.index}>
          <label className="workflow-note-choice">
            <input
              type="radio"
              name={group}
              checked={selected === item.index}
              disabled={!!error}
              onChange={() => select(item)}
            />
            <span>第 {item.index + 1} 项</span>
            {selected === item.index && <small className="current-criterion-chosen">已选择</small>}
          </label>
          <p
            className="workflow-prose review-link-reading"
            role="region"
            aria-label={`当前第 ${item.index + 1} 项标准全文`}
            ref={observeReadingOverflow}
          >
            {item.text}
          </p>
        </section>
      ))}
      {!page.criteria.length && (
        <EmptyState
          title={<>{page.criteriaPage.total ? '本页没有验收项。' : '当前交付没有单项验收标准。'}</>}
        />
      )}
      <Pagination
        label="当前验收项分页"
        summary={
          <>
            <span className="workflow-pagination-summary">
              已读{' '}
              {page.criteria.length
                ? `${page.criteriaPage.offset + 1}–${page.criteriaPage.offset + page.criteria.length}`
                : '0'}{' '}
              / {page.criteriaPage.total} 项
            </span>
          </>
        }
      >
        <div className="workflow-pagination-actions">
          <button
            type="button"
            className="secondary"
            disabled={!page.criteriaPage.offset || !!error}
            onClick={() => setOffset(Math.max(0, page.criteriaPage.offset - page.criteriaPage.limit))}
          >
            上一页标准
          </button>
          <button
            type="button"
            className="secondary"
            disabled={!page.criteriaPage.hasMore || !!error}
            onClick={() => setOffset(page.criteriaPage.nextOffset!)}
          >
            下一页标准
          </button>
        </div>
      </Pagination>
      {busy && <p>正在读取验收项…</p>}
      {error && (
        <ErrorBlock
          structured
          title="读取问题"
          detail={
            <>
              <p className="current-criterion-retained">当前仍显示上次已读标准，单项选择暂不可用。</p>{' '}
              <p
                className="review-link-reading"
                role="region"
                aria-label="当前标准读取问题全文"
                ref={observeReadingOverflow}
              >
                {error}
              </p>
            </>
          }
          actions={
            <>
              <button type="button" className="secondary" onClick={() => setRetry((n) => n + 1)}>
                重试这一页
              </button>
            </>
          }
          announcement="alert"
        />
      )}
    </fieldset>
  );
}
