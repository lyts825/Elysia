import { useState, type ReactNode } from 'react';
import { MotionTabs } from './Motion';

/** 方向键仅移动焦点，Enter 或空格沿用原有选择操作。EN: Arrows move focus; native activation performs the existing selection. */
export function SegmentedTabs<K extends string>({
  label,
  mode = 'pressed',
  items,
  value,
  onChange,
  keyboard = 'roving',
  className = '',
}: {
  label: string;
  mode?: 'pressed' | 'tabs';
  items: { id: K; label: ReactNode; disabled?: boolean; tabId?: string; panelId?: string }[];
  value: K;
  onChange: (key: K) => void;
  keyboard?: 'existing' | 'roving';
  className?: string;
}) {
  const [focused, setFocused] = useState<K | null>(null);
  const roving = keyboard === 'roving';
  const enabled = items.filter((item) => !item.disabled);
  const tabStop =
    enabled.find((item) => item.id === focused) ?? enabled.find((item) => item.id === value) ?? enabled[0];
  return (
    <MotionTabs
      className={'segmented-tabs ' + className}
      label={label}
      value={value}
      role={mode === 'tabs' ? 'tablist' : undefined}
    >
      {items.map((item) => (
        <button
          key={item.id}
          id={item.tabId}
          type="button"
          disabled={item.disabled}
          className={item.id === value ? 'active' : ''}
          role={mode === 'tabs' ? 'tab' : undefined}
          aria-selected={mode === 'tabs' ? item.id === value : undefined}
          aria-pressed={mode === 'pressed' ? item.id === value : undefined}
          aria-controls={item.panelId}
          tabIndex={roving ? (item === tabStop ? 0 : -1) : undefined}
          onFocus={() => {
            if (roving) setFocused(item.id);
          }}
          onBlur={(event) => {
            if (!event.currentTarget.parentElement?.contains(event.relatedTarget as Node)) setFocused(null);
          }}
          onKeyDown={(event) => {
            if (!roving || event.nativeEvent.isComposing) return;
            const buttons = Array.from(
              event.currentTarget.parentElement!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
            );
            const i = buttons.indexOf(event.currentTarget);
            const target = {
              ArrowRight: (i + 1) % buttons.length,
              ArrowLeft: (i - 1 + buttons.length) % buttons.length,
              Home: 0,
              End: buttons.length - 1,
            }[event.key];
            if (target !== undefined) {
              event.preventDefault();
              buttons[target]?.focus();
            }
          }}
          onClick={() => onChange(item.id)}
        >
          {item.label}
        </button>
      ))}
    </MotionTabs>
  );
}
