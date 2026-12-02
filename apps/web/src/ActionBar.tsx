import type { ComponentProps, ReactNode } from 'react';

/** 保留原按钮的 DOM 顺序、表单归属和提交类型。EN: Preserve native form ownership, button type and DOM order. */
export function ActionBar({
  secondary,
  primary,
  danger,
  sticky = false,
  children,
  className = '',
  ...props
}: ComponentProps<'footer'> & {
  secondary?: ReactNode;
  primary?: ReactNode;
  danger?: ReactNode;
  sticky?: boolean;
}) {
  return (
    <footer {...props} className={'action-bar ' + className} data-sticky={sticky || undefined}>
      {secondary}
      {children}
      {primary}
      {danger}
    </footer>
  );
}
