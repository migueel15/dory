import { useRef, useState } from "react";
import { Copy, X, XCircle, XSquare } from "@phosphor-icons/react";
import { ContextMenu } from "../../components/context-menu";
import { FileIcon } from "../../components/file-icon";
import { Icon } from "../../components/icon";
import type { OpenFile } from "../../lib/files/buffers";
import { baseName } from "../../lib/files/tree";

type EditorTabsProps = {
  tabs: string[];
  active: string | null;
  files: Record<string, OpenFile>;
  onSelect: (path: string) => void;
  onPin: (path: string) => void;
  onClose: (path: string) => void;
  onCloseOthers?: (path: string) => void;
  onCloseAll?: () => void;
  onReorder?: (fromPath: string, toPath: string) => void;
};

export function EditorTabs({
  tabs,
  active,
  files,
  onSelect,
  onPin,
  onClose,
  onCloseOthers,
  onCloseAll,
  onReorder,
}: EditorTabsProps) {
  const [menu, setMenu] = useState<{ x: number; y: number; path: string } | null>(null);
  const [drag, setDrag] = useState<{ tab: string; fromIndex: number; overIndex: number; offset: number; shift: number } | null>(null);
  const dragRef = useRef<{
    tab: string;
    fromIndex: number;
    overIndex: number;
    startX: number;
    grabOffset: number;
    tabWidth: number;
    tabOffsetLeft: number;
    shift: number;
    slots: { key: string; offsetLeft: number; width: number }[];
    active: boolean;
  } | null>(null);
  const suppressClickRef = useRef(false);
  const containerRef = useRef<HTMLDivElement>(null);

  if (tabs.length === 0) return null;

  const startTabDrag = (path: string, e: React.PointerEvent<HTMLDivElement>) => {
    if (!onReorder || e.button !== 0) return;
    if ((e.target as HTMLElement).closest("[data-close-tab]")) return;
    const container = containerRef.current;
    if (!container) return;
    const fromIndex = tabs.indexOf(path);
    if (fromIndex === -1) return;
    const slots = tabs.map((key) => {
      const el = container.querySelector<HTMLElement>(`[data-tab-key="${CSS.escape(key)}"]`);
      return { key, offsetLeft: el?.offsetLeft ?? 0, width: el?.offsetWidth ?? 0 };
    });
    const gap = slots.length > 1 ? Math.max(0, slots[1].offsetLeft - (slots[0].offsetLeft + slots[0].width)) : 0;
    const rect = e.currentTarget.getBoundingClientRect();
    dragRef.current = {
      tab: path,
      fromIndex,
      overIndex: fromIndex,
      startX: e.clientX,
      grabOffset: e.clientX - rect.left,
      tabWidth: rect.width,
      tabOffsetLeft: e.currentTarget.offsetLeft,
      shift: rect.width + gap,
      slots,
      active: false,
    };

    const onMove = (ev: PointerEvent) => {
      const d = dragRef.current;
      const cont = containerRef.current;
      if (!d || !cont) return;
      if (!d.active) {
        if (Math.abs(ev.clientX - d.startX) < 4) return;
        d.active = true;
        suppressClickRef.current = true;
        window.getSelection()?.removeAllRanges();
      }
      const containerRect = cont.getBoundingClientRect();
      const layoutLeft = containerRect.left - cont.scrollLeft + d.tabOffsetLeft;
      const visualLeft = Math.min(
        Math.max(ev.clientX - d.grabOffset, containerRect.left),
        Math.max(containerRect.left, containerRect.right - d.tabWidth),
      );
      const offset = visualLeft - layoutLeft;
      const visualRight = visualLeft + d.tabWidth;
      let overIndex = d.fromIndex;
      for (let i = 0; i < d.slots.length; i++) {
        if (i === d.fromIndex) continue;
        const slotMid = containerRect.left - cont.scrollLeft + d.slots[i].offsetLeft + d.slots[i].width / 2;
        if (i > d.fromIndex && visualRight > slotMid) overIndex = Math.max(overIndex, i);
        else if (i < d.fromIndex && visualLeft < slotMid) overIndex = Math.min(overIndex, i);
      }
      d.overIndex = overIndex;
      setDrag({ tab: d.tab, fromIndex: d.fromIndex, overIndex, offset, shift: d.shift });
    };

    const onUp = () => {
      const d = dragRef.current;
      dragRef.current = null;
      setDrag(null);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (d?.active) {
        if (d.overIndex !== d.fromIndex) {
          const targetKey = d.slots[d.overIndex]?.key;
          if (targetKey) onReorder(d.tab, targetKey);
        }
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 0);
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  return (
    <div
      ref={containerRef}
      className="relative flex items-center overflow-x-auto border-b border-slate-200 bg-slate-50/70 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden dark:border-border dark:bg-surface"
    >
      {tabs.map((path, index) => {
        const f = files[path];
        const isActive = path === active;
        const removed = f?.disk?.removed;
        const isDragged = drag?.tab === path;
        let tx = 0;
        if (drag) {
          if (isDragged) tx = drag.offset;
          else if (drag.overIndex > drag.fromIndex && index > drag.fromIndex && index <= drag.overIndex) tx = -drag.shift;
          else if (drag.overIndex < drag.fromIndex && index < drag.fromIndex && index >= drag.overIndex) tx = drag.shift;
        }
        return (
          <div
            key={path}
            data-tab-key={path}
            role="tab"
            aria-selected={isActive}
            title={path}
            onPointerDown={(e) => startTabDrag(path, e)}
            onClickCapture={(e) => {
              if (suppressClickRef.current) {
                e.stopPropagation();
                e.preventDefault();
                suppressClickRef.current = false;
              }
            }}
            onClick={() => onSelect(path)}
            onDoubleClick={() => onPin(path)}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu({ x: e.clientX, y: e.clientY, path });
            }}
            onMouseDown={(e) => {
              if (e.button === 1) e.preventDefault();
            }}
            onAuxClick={(e) => {
              if (e.button === 1) {
                e.preventDefault();
                onClose(path);
              }
            }}
            style={drag ? { transform: `translateX(${tx}px)` } : undefined}
            className={`group relative flex max-w-[190px] shrink-0 select-none items-center gap-1.5 border-r border-slate-200 px-2.5 py-1.5 text-xs dark:border-border ${
              isDragged
                ? "z-10 cursor-grabbing shadow-sm"
                : drag
                  ? "cursor-pointer transition-transform duration-[180ms] ease-[cubic-bezier(0.22,1,0.36,1)]"
                  : "cursor-pointer transition-colors"
            } ${
              isActive
                ? "bg-white text-slate-900 before:absolute before:inset-x-0 before:top-0 before:h-[2px] before:bg-accent-mark dark:bg-canvas dark:text-text"
                : "text-slate-500 hover:bg-slate-100/80 dark:text-muted dark:hover:bg-raised/60"
            }`}
          >
            <FileIcon path={path} className="size-3.5" />
            <span
              className={`truncate ${f?.preview ? "italic" : ""} ${
                removed ? "line-through opacity-60" : ""
              }`}
            >
              {baseName(path)}
            </span>
            <button
              type="button"
              data-close-tab
              onClick={(e) => {
                e.stopPropagation();
                onClose(path);
              }}
              aria-label={`Cerrar ${baseName(path)}`}
              className="grid size-4 shrink-0 place-items-center rounded opacity-60 hover:bg-slate-200/70 hover:opacity-100 dark:hover:bg-raised"
            >
              {f?.dirty ? (
                <>
                  <span className="size-1.5 rounded-full bg-warning group-hover:hidden" />
                  <Icon icon={X} className="hidden size-3 group-hover:block" />
                </>
              ) : (
                <Icon icon={X} className="size-3" />
              )}
            </button>
          </div>
        );
      })}

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label="Acciones de pestaña"
          onClose={() => setMenu(null)}
          actions={[
            { label: "Cerrar", icon: <Icon icon={X} className="size-4" />, run: () => onClose(menu.path) },
            ...(onCloseOthers && tabs.length > 1
              ? [{ label: "Cerrar otras", icon: <Icon icon={XCircle} className="size-4" />, run: () => onCloseOthers(menu.path) }]
              : []),
            ...(onCloseAll
              ? [{ label: "Cerrar todas", icon: <Icon icon={XSquare} className="size-4" />, run: () => onCloseAll() }]
              : []),
            {
              label: "Copiar ruta",
              icon: <Icon icon={Copy} className="size-4" />,
              separated: true,
              run: () => void navigator.clipboard?.writeText(menu.path),
            },
          ]}
        />
      )}
    </div>
  );
}
