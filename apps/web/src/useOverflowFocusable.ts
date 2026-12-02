import { useCallback, useLayoutEffect, type RefObject } from 'react';

/** 仅让实际溢出的阅读区进入 Tab 顺序。尺寸变化和字体载入不会移动焦点。
 * EN: Make a reader tabbable only while it overflows, without moving focus on resize or font load. */
export function observeReadingOverflow(node: HTMLElement | null, programmatic = false) {
  if (!node) return;
  let frame = 0;
  const measure = () => {
    frame = 0;
    const overflowing =
      node.getClientRects().length > 0 &&
      (node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1);
    if (overflowing) node.tabIndex = 0;
    else if (programmatic) node.tabIndex = -1;
    else node.removeAttribute('tabindex');
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(measure);
  };
  const resize = new ResizeObserver(schedule);
  resize.observe(node);
  const changes = new MutationObserver(schedule);
  changes.observe(node, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['class', 'style', 'hidden', 'open', 'src'],
  });
  node.addEventListener('load', schedule, true);
  document.fonts.addEventListener('loadingdone', schedule);
  measure();
  return () => {
    cancelAnimationFrame(frame);
    resize.disconnect();
    changes.disconnect();
    node.removeEventListener('load', schedule, true);
    document.fonts.removeEventListener('loadingdone', schedule);
  };
}

/** 供需要保留原有 ref 的宿主使用。 EN: Keep existing imperative focus and scroll refs intact. */
export function useOverflowFocusable(ref: RefObject<HTMLElement | null>, contentKey?: unknown) {
  useLayoutEffect(() => observeReadingOverflow(ref.current, true), [ref, contentKey]);
}

/** 同一元素同时保留既有定位 ref 和阅读停靠。EN: Preserve the host's focus/scroll ref while measuring the mounted reader. */
export function useReadingRef<T extends HTMLElement>(ref: RefObject<T | null>) {
  return useCallback(
    (node: T | null) => {
      ref.current = node;
      if (!node) return;
      const cleanup = observeReadingOverflow(node, true);
      return () => {
        cleanup?.();
        if (ref.current === node) ref.current = null;
      };
    },
    [ref],
  );
}
