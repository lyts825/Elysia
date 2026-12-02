import type { ReactNode } from 'react';
import { Notice } from './Notice';
import { ReadingRegion } from './ReadingRegion';

/** 重试位于错误全文外。EN: Keep retry outside the full error reader. */
export function ErrorBlock({ title, detail, onRetry, retryLabel = '重试', busy = false, announcement = 'none' }: {
  title: string; detail: ReactNode; onRetry?: () => void; retryLabel?: string; busy?: boolean; announcement?: 'none' | 'alert';
}) {
  return <Notice tone="danger" title={title} role={announcement} actions={onRetry &&
    <button type="button" className="secondary" disabled={busy} onClick={onRetry}>{busy ? '正在重试…' : retryLabel}</button>}>
    <ReadingRegion label={title + '全文'}>{detail}</ReadingRegion>
  </Notice>;
}
