import type { CSSProperties, ReactNode } from 'react';
import { observeReadingOverflow } from './useOverflowFocusable';

/** 有名称的完整正文。EN: A named, overflow-aware reader for complete text. */
export function ReadingRegion({
  label,
  children,
  className = '',
  id,
  maxHeight,
}: {
  label: string;
  children: ReactNode;
  className?: string;
  id?: string;
  maxHeight?: CSSProperties['maxHeight'];
}) {
  return (
    <div
      ref={observeReadingOverflow}
      role="region"
      aria-label={label}
      id={id}
      className={'reading-region ' + className}
      style={maxHeight ? { maxHeight } : undefined}
    >
      {children}
    </div>
  );
}
