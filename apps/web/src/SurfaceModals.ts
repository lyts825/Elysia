import {
  createContext,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';

type Layer = { id: string; parent: string | null };
type ModalStack = {
  layers: Layer[];
  register: (id: string, parent: string | null) => () => void;
};

export const SurfaceModals = createContext<ModalStack | null>(null);
export const ParentModal = createContext<string | null>(null);

export function canFocus(node: HTMLElement | null): node is HTMLElement {
  return (
    !!node?.isConnected &&
    !node.closest('[inert], [hidden]') &&
    !node.matches(':disabled') &&
    node.checkVisibility({ visibilityProperty: true })
  );
}

/** 折叠的 details 会保留子控件的布局框。每次按键只使用此刻可聚焦、可进入 Tab 序的控件。 */
export function trapTab(event: KeyboardEvent, panel: HTMLElement) {
  if (event.key !== 'Tab') return;
  const stops = Array.from(
    panel.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href], summary, [tabindex="0"]'),
  ).filter((node) => node.tabIndex >= 0 && canFocus(node));
  const first = stops[0],
    last = stops.at(-1);
  const active = document.activeElement;
  if (first && panel.contains(active) && active !== panel && active !== (event.shiftKey ? first : last))
    return;
  event.preventDefault();
  ((event.shiftKey ? last : first) ?? panel).focus();
}

/** Keep the opener across lazy dialog replacements and Activity hide/reveal cycles. */
export function useSurfaceModals(root: RefObject<HTMLElement | null>, active: boolean) {
  const [layers, setLayers] = useState<Layer[]>([]);
  const origin = useRef<{ node: HTMLElement; panels: Set<string> } | null>(null);
  const hadModal = useRef(false);
  const rememberFocus = (node: HTMLElement) => {
    if (node.closest('.overlay') || !root.current?.contains(node)) return;
    const panels = new Set<string>();
    for (let panel = node.parentElement; panel && panel !== root.current; panel = panel.parentElement) {
      if (panel.id) panels.add(panel.id);
    }
    origin.current = { node, panels };
  };
  const register = useCallback((id: string, parent: string | null) => {
    setLayers((old) => {
      // Layout effects for an already-open nested dialog reconnect child-first.
      const child = old.findIndex((layer) => layer.parent === id);
      return old.toSpliced(child < 0 ? old.length : child, 0, { id, parent });
    });
    return () => setLayers((old) => old.filter((layer) => layer.id !== id));
  }, []);
  useLayoutEffect(() => {
    const closed = hadModal.current && !layers.length;
    hadModal.current = !!layers.length;
    const surface = root.current;
    if (!closed || !active || !surface) return;
    const current = document.activeElement as HTMLElement | null;
    if (canFocus(current) && surface.contains(current)) return;
    const previous = origin.current;
    if (previous && canFocus(previous.node)) {
      previous.node.focus({ preventScroll: true });
      return;
    }
    const buttons = Array.from(surface.querySelectorAll<HTMLButtonElement>('button[aria-controls]'));
    const opener = buttons.find(
      (button) =>
        canFocus(button) &&
        button
          .getAttribute('aria-controls')
          ?.split(/\s+/)
          .some((id) => previous?.panels.has(id)),
    );
    const fallback =
      opener ??
      buttons.find((button) => button.matches('.sidebar-toggle, .surface-trigger') && canFocus(button));
    fallback?.focus({ preventScroll: true });
  }, [active, layers, root]);
  const stack = useMemo(() => ({ layers, register }), [layers, register]);
  return { stack, rememberFocus };
}
