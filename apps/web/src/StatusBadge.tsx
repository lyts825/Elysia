import { Icon } from './Icon';

export type StatusTone = 'accent' | 'neutral' | 'success' | 'warning' | 'danger';
const tones: Record<string, StatusTone> = {
  READY: 'accent',
  RUNNING: 'accent',
  WAITING: 'warning',
  VERIFYING: 'warning',
  DONE: 'success',
  FAILED: 'danger',
};
export const statusTone = (status: string): StatusTone => tones[status] ?? 'neutral';
export const runStatusLabels: Record<string, string> = {
  DRAFT: '待开始',
  READY: '就绪',
  RUNNING: '执行中',
  WAITING: '等待',
  VERIFYING: '待验收',
  DONE: '已完成',
  FAILED: '失败',
  CANCELLED: '已取消',
};

/** 宿主提供状态含义与已知生成信号。EN: Keep state labels and actual generation separate from the color mapping. */
export function StatusBadge({
  tone,
  label,
  size = 'sm',
  live = false,
  generating = false,
}: {
  tone: StatusTone;
  label: string;
  size?: 'sm' | 'md';
  live?: boolean;
  generating?: boolean;
}) {
  return (
    <span className="status-badge" data-tone={tone} data-size={size} role={live ? 'status' : undefined}>
      {tone === 'success' || tone === 'danger' ? (
        <Icon name={tone === 'success' ? 'check' : 'close'} size={12} />
      ) : (
        <i aria-hidden="true" data-generating={generating || undefined} />
      )}
      {label}
    </span>
  );
}
