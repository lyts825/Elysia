import type { ReactNode } from 'react';
import { Icon } from './Icon';

/** 空页和筛选无匹配由宿主分别提供结论。EN: The caller distinguishes empty data from an empty filter result. */
export function EmptyState({
  title,
  description,
  action,
  art,
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  art?: 'workspace' | 'delivery';
}) {
  return (
    <div className="empty-state">
      {art && <Icon name={art === 'workspace' ? 'folder' : 'file'} />}
      <strong>{title}</strong>
      {description && <div>{description}</div>}
      {action}
    </div>
  );
}
