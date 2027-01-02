import { useEffect, useLayoutEffect, useRef, useState, type ReactNode,type RefObject } from "react";
import { useAnchor, type Anchor } from "../lib/anchor";
import { createPortal } from "react-dom";
import { popupRow } from "./ui";

export type ContextAction = { label: string; title?: string; icon?: ReactNode; run?: () => void; content?: ReactNode; children?: ContextAction[]; disabled?: boolean; danger?: boolean; separated?: boolean };

type SubState = { label: string; actions: ContextAction[]; anchor: DOMRect };

function inRect(p: { x: number; y: number }, r: DOMRect) {
  return p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom;
}

function pointInTriangle(p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }, c: { x: number; y: number }) {
  const sign = (p1: { x: number; y: number }, p2: { x: number; y: number }, p3: { x: number; y: number }) =>
    (p1.x - p3.x) * (p2.y - p3.y) - (p2.x - p3.x) * (p1.y - p3.y);
  const d1 = sign(p, a, b), d2 = sign(p, b, c), d3 = sign(p, c, a);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

// inSafeZone reports whether pointer p is inside the trigger item, the flyout
// submenu, or the diagonal corridor connecting them (no timers needed).
function inSafeZone(p: { x: number; y: number }, anchor: DOMRect, sub: DOMRect) {
  if (inRect(p, anchor) || inRect(p, sub)) return true;
  const onRight = sub.left >= anchor.right;
  const ax = onRight ? anchor.left : anchor.right;
  const sx = onRight ? sub.left : sub.right;
  const aTop = { x: ax, y: anchor.top };
  const aBot = { x: ax, y: anchor.bottom };
  const sTop = { x: sx, y: sub.top };
  const sBot = { x: sx, y: sub.bottom };
  return pointInTriangle(p, aTop, sTop, sBot) || pointInTriangle(p, aTop, aBot, sBot);
}

// It opens where the pointer is (x, y) or, with anchor, from a control.
// within is the open modal window it belongs to, if any.
// size "lg" gives the rows the measures of the sidebar sections (40 px, 24 px icons).
export function ContextMenu({ x = 0, y = 0, actions, onClose, label = "Acciones del item", submenuLabel, size = "sm", anchor, within }: { x?: number; y?: number; actions: ContextAction[]; onClose: () => void; label?: string; submenuLabel?: string; size?: "sm" | "lg"; anchor?: { to: RefObject<HTMLElement | null>; at: Anchor; gap?: number; nudge?: number }; within?: Element }) {
  const ref = useRef<HTMLDivElement>(null);
  const subRef = useRef<HTMLDivElement>(null);
  const [sub, setSub] = useState<SubState | null>(null);
  const anchored = !!anchor;
  useAnchor({ open: anchored, trigger: () => anchor?.to.current ?? null, panel: ref, at: anchor?.at ?? "bottom-right", gap: anchor?.gap, nudge: anchor?.nudge });
  useLayoutEffect(() => {
    const node = ref.current!;
    const previous = document.activeElement as HTMLElement | null;
    if (!anchored) {
      const rect = node.getBoundingClientRect();
      node.style.left = `${Math.max(4, Math.min(x, window.innerWidth - rect.width - 4))}px`;
      node.style.top = `${Math.max(4, Math.min(y, window.innerHeight - rect.height - 4))}px`;
    }
    node.focus({ preventScroll: true });
    const outside = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!node.contains(target) && !subRef.current?.contains(target)) onClose();
    };
    // Close when what the menu was opened from scrolls away, not when some
    // other box scrolls (a chat following a reply scrolls all the time).
    const close = (e: Event) => {
      const t = e.target;
      if (e.type === "resize" || t === document || !(t instanceof Node) || !previous || t.contains(previous)) onClose();
    };
    document.addEventListener("pointerdown", outside);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
      if (node.contains(document.activeElement) || subRef.current?.contains(document.activeElement)) previous?.focus();
    };
  }, [x, y, anchored, onClose]);

  useLayoutEffect(() => {
    if (!sub || !subRef.current) return;
    const el = subRef.current;
    const rect = el.getBoundingClientRect();
    const fitsRight = sub.anchor.right + 4 + rect.width <= window.innerWidth - 4;
    const left = fitsRight ? sub.anchor.right + 4 : Math.max(4, sub.anchor.left - rect.width - 4);
    const top = Math.max(4, Math.min(sub.anchor.top - 4, window.innerHeight - rect.height - 4));
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }, [sub]);

  useEffect(() => {
    if (!sub) return;
    const onMove = (e: PointerEvent) => {
      if (!subRef.current) return;
      if (!inSafeZone({ x: e.clientX, y: e.clientY }, sub.anchor, subRef.current.getBoundingClientRect())) {
        setSub(null);
      }
    };
    window.addEventListener("pointermove", onMove);
    return () => window.removeEventListener("pointermove", onMove);
  }, [sub]);

  const large = size === "lg";
  // It may hang from a dark window, and open under the finger that held the file:
  // it has its own text colour, and Android must not select its text.
  const panelClass = `popup ${large ? "w-52" : "w-64"} fixed z-[100] max-h-[calc(100vh-8px)] max-w-[calc(100vw-8px)] overflow-auto p-1 text-sm text-slate-900 select-none dark:text-text`;
  const itemClass = (action: ContextAction, active = false) =>
    `${large ? "flex h-10 w-full items-center gap-1 rounded-lg pr-3 text-left text-sm font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-900 focus-visible:text-slate-900 dark:text-muted dark:hover:bg-raised dark:hover:text-text dark:focus-visible:text-text" : popupRow} focus-visible:bg-slate-100 focus-visible:outline-none disabled:cursor-not-allowed dark:focus-visible:bg-raised ${active ? "bg-slate-100 dark:bg-raised" : ""} ${action.danger ? "text-danger-text" : ""}`;

  const openSub = (action: ContextAction, el: HTMLElement) => {
    if (!action.children || action.disabled) return;
    setSub({ label: action.label, actions: action.children, anchor: el.getBoundingClientRect() });
  };

  return createPortal(<>
    <div ref={ref} role="menu" tabIndex={-1} aria-label={label}
      style={anchored ? undefined : { left: x, top: y }} className={`${panelClass} outline-none`}
      onContextMenu={(e) => e.preventDefault()} onKeyDown={(e) => {
        const nodes = Array.from(ref.current!.querySelectorAll<HTMLElement>('[role="menuitem"]'));
        const index = nodes.indexOf(document.activeElement as HTMLElement);
        if (["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) {
          e.preventDefault();
          nodes[e.key === "Home" ? 0 : e.key === "End" ? nodes.length - 1 : (index + (e.key === "ArrowDown" ? 1 : -1) + nodes.length) % nodes.length]?.focus();
        } else if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); onClose(); }
        else if (e.key === "ArrowRight" && actions[index]?.children && !actions[index].disabled) {
          e.preventDefault();
          openSub(actions[index], nodes[index]);
          requestAnimationFrame(() => subRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus());
        }
      }}>
      {actions.map((action) => <div key={action.label} title={action.title} className={action.separated ? "mt-1 border-t border-slate-200 pt-1 dark:border-border" : undefined}>
        {action.content ? <div onClick={onClose}>{action.content}</div> : <button role="menuitem" aria-haspopup={action.children ? "menu" : undefined} aria-expanded={action.children ? sub?.label === action.label : undefined}
          disabled={action.disabled} className={itemClass(action, sub?.label === action.label)}
          onMouseEnter={(e) => { if (action.children && !action.disabled) openSub(action, e.currentTarget); }}
          onClick={(e) => { if (action.disabled) return; if (action.children) openSub(action, e.currentTarget); else { onClose(); action.run?.(); } }}>
          {action.icon && <span aria-hidden="true" className={`grid shrink-0 place-items-center ${large ? "size-10" : "size-4 opacity-70"}`}>{action.icon}</span>}
          <span className="min-w-0 flex-1 truncate">{action.label}</span>
          {action.children && <span aria-hidden="true" className="opacity-60">›</span>}
        </button>}
      </div>)}
    </div>
    {sub && <div ref={subRef} role="menu" aria-label={submenuLabel || sub.label}
      style={{ left: sub.anchor.right + 4, top: sub.anchor.top - 4 }} className={panelClass}
      onContextMenu={(e) => e.preventDefault()} onKeyDown={(e) => {
        const nodes = Array.from(subRef.current!.querySelectorAll<HTMLElement>('[role="menuitem"]'));
        const index = nodes.indexOf(document.activeElement as HTMLElement);
        if (["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) {
          e.preventDefault();
          nodes[e.key === "Home" ? 0 : e.key === "End" ? nodes.length - 1 : (index + (e.key === "ArrowDown" ? 1 : -1) + nodes.length) % nodes.length]?.focus();
        } else if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); onClose(); }
        else if (e.key === "ArrowLeft") {
          e.preventDefault();
          const parentIdx = actions.findIndex((a) => a.label === sub.label);
          setSub(null);
          if (parentIdx >= 0) ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]')[parentIdx]?.focus();
        }
      }}>
      {sub.actions.map((action, index) => <div key={index + ":" + action.label} className={action.separated ? "mt-1 border-t border-slate-200 pt-1 dark:border-border" : undefined}>
        {action.content ? <div onClick={onClose}>{action.content}</div> : <button role="menuitem"
          disabled={action.disabled} className={itemClass(action)}
          onClick={() => { onClose(); action.run?.(); }}>
          {action.icon && <span aria-hidden="true" className="grid size-4 shrink-0 place-items-center opacity-70">{action.icon}</span>}
          <span className="min-w-0 flex-1 truncate">{action.label}</span>
        </button>}
      </div>)}
    </div>}
  </>, within ?? document.body);
}
