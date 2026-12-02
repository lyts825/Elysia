import type { ReactNode } from 'react';

type PageAction = { label: string; onActivate: () => void; disabled?: boolean };
/** 数量口径、游标和重试都归列表所有。EN: The list owns count scope, cursor and retries. */
export function Pagination({
  label,
  summary,
  previous,
  next,
  extra,
  busy = false,
  children,
}: {
  label: string;
  summary?: ReactNode;
  previous?: PageAction;
  next?: PageAction;
  extra?: ReactNode;
  busy?: boolean;
  children?: ReactNode;
}) {
  return (
    <nav className="ui-pagination" aria-label={label} aria-busy={busy || undefined}>
      {summary != null && <div className="page-summary">{summary}</div>}
      <div className="page-actions">
        {[previous, next].map(
          (action, index) =>
            action && (
              <button
                type="button"
                className="secondary"
                key={index}
                disabled={busy || action.disabled}
                onClick={action.onActivate}
              >
                {action.label}
              </button>
            ),
        )}
        {children}
        {extra}
      </div>
    </nav>
  );
}
