import type { ComponentProps, ReactNode } from 'react';

/** 原生展开事件归最近的 details 所有。EN: Only the owning disclosure handles nested toggle events. */
export function Disclosure({
  summary,
  summaryProps,
  children,
  onToggle,
  ...props
}: Omit<ComponentProps<'details'>, 'children'> & {
  summary: ReactNode;
  summaryProps?: ComponentProps<'summary'>;
  children: ReactNode;
}) {
  return (
    <details
      {...props}
      onToggle={(event) => {
        if (event.target === event.currentTarget) onToggle?.(event);
      }}
    >
      <summary {...summaryProps}>{summary}</summary>
      {children}
    </details>
  );
}
