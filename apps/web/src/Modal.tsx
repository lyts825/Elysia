/**
 * 提供通用弹窗及其错误提示上下文。
 * 统一入口内弹窗的焦点捕获、Escape/Tab处理、滚动锁定及错误提示作用域；仅最上层弹窗响应键盘。
 * EN: Provides shared modal layout and error context. Centralizes surface-local modal focus, Escape/Tab handling, scroll locking, and error-feedback scope, allowing only the top modal to handle keys.
 */
import { ErrorBlock } from './ErrorBlock';
import { observeReadingOverflow } from './useOverflowFocusable';
import { useSurfaceRoot } from './SurfaceClientContext';
import { createContext, useContext, useLayoutEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { canFocus, ParentModal, SurfaceModals } from './SurfaceModals';
import { Icon } from './Icon';
import { usePresenceMotion } from './Motion';

export const ModalErrorContext = createContext('');

/**
 * 通用模态容器：在当前入口内隔离背景交互，顶层弹窗拥有 Tab 环和 Esc 行为。
 * busy 阻止背景点击和 Esc 关闭；退出动画开始时将交互与焦点交给新的栈顶。
 * 最新 close/busy 保存在 ref 中，使长期键盘监听不捕获过期回调。
 * EN: Portal outside the inert workspace and hand focus to the new top layer at exit start.
 */
export function Modal({
  title,
  subtitle,
  close,
  children,
  wide = false,
  className = '',
  busy = false,
}: {
  title: string;
  subtitle?: string;
  close: () => void;
  children: ReactNode;
  wide?: boolean;
  className?: string;
  busy?: boolean;
}) {
  const surfaceRoot = useSurfaceRoot();
  const ref = useRef<HTMLElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const present = usePresenceMotion(ref, 'dialog');
  usePresenceMotion(overlay, 'scrim');
  const closeRef = useRef(close);
  const busyRef = useRef(busy);
  const titleId = useId();
  const stack = useContext(SurfaceModals);
  const parent = useContext(ParentModal);
  const register = stack?.register;
  const layer = stack?.layers.findIndex((item) => item.id === titleId) ?? 0;
  const top = present && (!stack || stack.layers.at(-1)?.id === titleId);
  const lastFocus = useRef<HTMLElement | null>(null);
  const descriptionId = useId();
  const error = useContext(ModalErrorContext);
  const errorRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (present && error) errorRef.current?.scrollIntoView({ block: 'nearest' });
  }, [error, present]);
  closeRef.current = close;
  busyRef.current = busy;
  useLayoutEffect(() => {
    if (present) return register?.(titleId, parent);
  }, [present, register, titleId, parent]);
  useLayoutEffect(() => {
    if (!top) return;
    const dialog = ref.current!;
    const scope = surfaceRoot?.current ?? document;
    for (const popup of scope.querySelectorAll<HTMLElement>(':popover-open')) {
      if (!dialog.contains(popup)) popup.hidePopover();
    }
    if (!dialog.contains(document.activeElement)) {
      const target = canFocus(lastFocus.current) ? lastFocus.current : dialog;
      target.focus({ preventScroll: true });
    }
    /**
     * 只让当前入口最上层弹窗响应键盘：非输入法组合状态下处理Escape，并将Tab焦点循环限制在可操作控件内。
     * EN: Lets only the top dialog in the current surface handle keys: Escape closes outside IME composition, and Tab cycles through usable controls inside the dialog.
     */
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || dialog.closest('[inert], [hidden]')) return;
      if (event.key === 'Escape' && !event.isComposing) {
        event.preventDefault();
        if (!busyRef.current) closeRef.current();
      }
      if (event.key !== 'Tab') return;
      /**
       * 仅顶层弹窗处理键盘导航，Tab 循环在可见且可操作的控件之间。
       * EN: Only the top modal handles keys; cycle Tab among visible, usable controls.
       */
      const elements = [
        ...dialog.querySelectorAll<HTMLElement>(
          'button, input, select, textarea, a[href], summary, [tabindex="0"]',
        ),
      ].filter(
        (node) =>
          node.tabIndex >= 0 &&
          !node.matches(':disabled, [hidden]') &&
          !node.closest('[inert]') &&
          node.getClientRects().length,
      );
      const first = elements[0],
        last = elements.at(-1);
      if (!first) {
        event.preventDefault();
        dialog.focus();
      } else if (!dialog.contains(document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? last! : first).focus();
      } else if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
        event.preventDefault();
        last!.focus();
      } else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialog)) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', keydown);
    return () => document.removeEventListener('keydown', keydown);
  }, [top, surfaceRoot]);
  const content = (
    <div
      ref={overlay}
      className="overlay"
      data-leaving={!present || undefined}
      inert={!top}
      style={layer ? { zIndex: `calc(var(--z-modal) + ${layer})` } : undefined}
      onMouseDown={(event) => {
        if (top && event.target === event.currentTarget && !busy) {
          event.preventDefault();
          close();
        }
      }}
    >
      <section
        ref={ref}
        className={`modal ${wide ? 'wide' : ''} ${className}`}
        role={top ? 'dialog' : undefined}
        aria-modal={top || undefined}
        onFocusCapture={(event) => {
          if (event.currentTarget.contains(event.target)) lastFocus.current = event.target;
        }}
        aria-labelledby={titleId}
        aria-describedby={subtitle ? descriptionId : undefined}
        tabIndex={-1}
      >
        <header>
          <div>
            <h2 id={titleId}>{title}</h2>
            {subtitle && (
              <p
                ref={observeReadingOverflow}
                className="modal-description"
                id={descriptionId}
                title={subtitle}
                role="region"
                aria-label="窗口完整说明"
              >
                {subtitle}
              </p>
            )}
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={close}
            disabled={busy}
            aria-label="关闭"
            title="关闭 · Esc"
          >
            <Icon name="close" />
          </button>
        </header>
        <ParentModal.Provider value={titleId}>{children}</ParentModal.Provider>
        {error && (
          <div ref={errorRef} className="modal-action-error">
            <ErrorBlock title="操作失败" detail={error} announcement="alert" />
          </div>
        )}
      </section>
    </div>
  );
  return surfaceRoot?.current ? createPortal(content, surfaceRoot.current) : content;
}
