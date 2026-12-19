import { useState } from "react";
import { X } from "@phosphor-icons/react";
import type { OpenFile } from "../../lib/files/buffers";
import { baseName } from "../../lib/files/tree";

export const FILE_DRAG_TYPE = "text/x-dory-file";

type EditorTabsProps = {
  tabs: string[];
  active: string | null;
  split?: string | null;
  files: Record<string, OpenFile>;
  onSelect: (path: string) => void;
  onPin: (path: string) => void;
  onClose: (path: string) => void;
  onReorder?: (path: string, toIndex: number) => void;
};

export function EditorTabs({
  tabs,
  active,
  split,
  files,
  onSelect,
  onPin,
  onClose,
  onReorder,
}: EditorTabsProps) {
  const [draggingPath, setDraggingPath] = useState<string | null>(null);
  const [dropIndicator, setDropIndicator] = useState<{
    index: number;
    side: "before" | "after";
  } | null>(null);

  if (tabs.length === 0) return null;

  return (
    <div className="flex items-center overflow-x-auto border-b border-slate-200 bg-slate-50/70 dark:border-border dark:bg-surface">
      {tabs.map((path, idx) => {
        const f = files[path];
        const isActive = path === active;
        const removed = f?.disk?.removed;
        const indicatorSide = dropIndicator?.index === idx ? dropIndicator.side : null;
        return (
          <div
            key={path}
            role="tab"
            aria-selected={isActive}
            draggable
            title={path}
            onClick={() => onSelect(path)}
            onDoubleClick={() => onPin(path)}
            onDragStart={(e) => {
              e.dataTransfer.setData(FILE_DRAG_TYPE, path);
              e.dataTransfer.effectAllowed = "move";
              setDraggingPath(path);
            }}
            onDragEnd={() => {
              setDraggingPath(null);
              setDropIndicator(null);
            }}
            onDragOver={(e) => {
              // Reordering never bubbles to the split-drop handler.
              e.preventDefault();
              e.stopPropagation();
              e.dataTransfer.dropEffect = "move";
              const rect = e.currentTarget.getBoundingClientRect();
              setDropIndicator({
                index: idx,
                side: e.clientX < rect.left + rect.width / 2 ? "before" : "after",
              });
            }}
            onDrop={(e) => {
              e.preventDefault();
              e.stopPropagation();
              const draggedPath = e.dataTransfer.getData(FILE_DRAG_TYPE) || draggingPath;
              const rect = e.currentTarget.getBoundingClientRect();
              const side = dropIndicator?.index === idx
                ? dropIndicator.side
                : e.clientX < rect.left + rect.width / 2
                  ? "before"
                  : "after";

              if (draggedPath && draggedPath !== path && onReorder) {
                const destination = idx + (side === "after" ? 1 : 0);
                const fromIndex = tabs.indexOf(draggedPath);
                const toIndex = fromIndex !== -1 && fromIndex < destination
                  ? destination - 1
                  : destination;
                onReorder(draggedPath, toIndex);
              }
              setDropIndicator(null);
            }}
            onMouseDown={(e) => {
              if (e.button === 1) {
                e.preventDefault();
                onClose(path);
              }
            }}
            className={`group relative flex max-w-[180px] shrink-0 cursor-pointer items-center gap-1.5 border-r border-slate-200 px-2.5 py-1.5 text-xs transition-colors dark:border-border ${
              isActive
                ? "bg-white text-slate-900 dark:bg-canvas dark:text-text"
                : "text-slate-500 hover:bg-slate-100/80 dark:text-muted dark:hover:bg-raised/60"
            }`}
          >
            {indicatorSide && (
              <span
                aria-hidden="true"
                className={`pointer-events-none absolute inset-y-0 z-10 w-0.5 bg-accent ${
                  indicatorSide === "before" ? "left-0" : "right-0"
                }`}
              />
            )}
            {split === path && (
              <span
                aria-label="Pestaña dividida"
                title="Pestaña dividida"
                className="size-1.5 shrink-0 rounded-full bg-accent"
              />
            )}
            <span
              className={`truncate ${f?.preview ? "italic" : ""} ${
                removed ? "line-through opacity-60" : ""
              }`}
            >
              {baseName(path)}
            </span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onClose(path);
              }}
              aria-label={`Cerrar ${baseName(path)}`}
              className="grid size-4 shrink-0 place-items-center opacity-60 hover:opacity-100"
            >
              {f?.dirty ? (
                <>
                  <span className="size-1.5 rounded-full bg-amber-500 group-hover:hidden" />
                  <X weight="regular" className="hidden size-3 group-hover:block" />
                </>
              ) : (
                <X weight="regular" className="size-3" />
              )}
            </button>
          </div>
        );
      })}
    </div>
  );
}
