import { useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Icon } from './Icon';

type Item = {
  id: string;
  label: string;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  reason?: string;
};
/** 原生弹层负责外部点击，键盘关闭后从触发器继续导航。EN: Native light dismiss with explicit menu navigation and focus restoration. */
export function OverflowMenu({
  label,
  items,
  returnFocusRef,
}: {
  label: string;
  items: Item[];
  returnFocusRef?: RefObject<HTMLButtonElement | null>;
}) {
  const localTrigger = useRef<HTMLButtonElement>(null);
  const trigger = returnFocusRef ?? localTrigger;
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  function close(restore = true) {
    menu.current?.hidePopover();
    if (restore) trigger.current?.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    if (!open || !menu.current || !trigger.current) return;
    const node = menu.current;
    function place() {
      const anchor = trigger.current?.getBoundingClientRect();
      if (!anchor) return;
      node.style.left =
        Math.max(8, Math.min(anchor.right - node.offsetWidth, innerWidth - node.offsetWidth - 8)) + 'px';
      node.style.top = Math.max(8, Math.min(anchor.bottom + 4, innerHeight - node.offsetHeight - 8)) + 'px';
    }
    place();
    node.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, trigger]);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="quiet-button"
        popoverTarget={id}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={id}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            menu.current?.showPopover();
          }
        }}
      >
        <Icon name="more" size={16} />
        {label}
      </button>
      <div
        id={id}
        popover="auto"
        ref={menu}
        role="menu"
        aria-label={label}
        className="overflow-menu"
        onToggle={(event) => setOpen(event.newState === 'open')}
        onKeyDown={(event) => {
          if (event.key === 'Escape' || event.key === 'Tab') {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
            }
            close();
            return;
          }
          const buttons = Array.from(
            event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
          );
          const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
          const target = {
            ArrowDown: (index + 1) % buttons.length,
            ArrowUp: (index - 1 + buttons.length) % buttons.length,
            Home: 0,
            End: buttons.length - 1,
          }[event.key];
          if (target !== undefined) {
            event.preventDefault();
            buttons[target]?.focus();
          }
        }}
      >
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            role="menuitem"
            tabIndex={-1}
            aria-disabled={item.disabled || undefined}
            className={'quiet-button' + (item.danger ? ' danger' : '')}
            onClick={() => {
              if (!item.disabled) {
                close();
                item.onSelect();
              }
            }}
          >
            {item.label}
            {item.disabled && item.reason && <small>{item.reason}</small>}
          </button>
        ))}
      </div>
    </>
  );
}
