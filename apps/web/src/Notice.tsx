import type { ReactNode } from 'react';
import { Icon } from './Icon';

/** 将提示依据与操作分开，后台读取由宿主选择静默反馈。EN: Separate evidence from actions and let background reads stay quiet. */
export function Notice({
  tone = 'info',
  title,
  children,
  actions,
  collapsible = false,
  role,
  className = '',
}: {
  tone?: 'info' | 'warning' | 'danger' | 'success';
  title: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  collapsible?: boolean;
  role?: 'none' | 'status' | 'alert';
  className?: string;
}) {
  const announcement = role === 'none' ? undefined : (role ?? (tone === 'danger' ? 'alert' : undefined));
  return (
    <div className={'ui-notice ' + className} data-tone={tone}>
      <Icon name={tone === 'success' ? 'check' : tone === 'danger' ? 'close' : 'file'} size={16} />
      <div className="notice-content" role={announcement}>
        {collapsible && children ? (
          <details>
            <summary>{title}</summary>
            {children}
          </details>
        ) : (
          <>
            <strong>{title}</strong>
            {children}
          </>
        )}
      </div>
      {actions && <div className="notice-actions">{actions}</div>}
    </div>
  );
}

/** 多条全局错误共享一处展开入口。EN: Group simultaneous global notices under one named disclosure. */
export function NoticeStack({
  grouped,
  count,
  children,
}: {
  grouped: boolean;
  count: number;
  children: ReactNode;
}) {
  return grouped ? (
    <details className="notice-stack">
      <summary>{count} 条提示 · 操作或连接异常</summary>
      {children}
    </details>
  ) : (
    <>{children}</>
  );
}
