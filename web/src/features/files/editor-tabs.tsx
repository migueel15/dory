import { X } from "@phosphor-icons/react";
import type { OpenFile } from "../../lib/files/buffers";
import { baseName } from "../../lib/files/tree";

type EditorTabsProps = {
  tabs: string[];
  active: string | null;
  files: Record<string, OpenFile>;
  onSelect: (path: string) => void;
  onPin: (path: string) => void;
  onClose: (path: string) => void;
};

export function EditorTabs({
  tabs,
  active,
  files,
  onSelect,
  onPin,
  onClose,
}: EditorTabsProps) {
  if (tabs.length === 0) return null;

  return (
    <div className="flex items-center overflow-x-auto border-b border-slate-200 bg-slate-50/70 dark:border-border-subtle dark:bg-surface/60">
      {tabs.map((path) => {
        const f = files[path];
        const isActive = path === active;
        const removed = f?.disk?.removed;
        return (
          <div
            key={path}
            role="tab"
            aria-selected={isActive}
            title={path}
            onClick={() => onSelect(path)}
            onDoubleClick={() => onPin(path)}
            onMouseDown={(e) => {
              if (e.button === 1) {
                e.preventDefault();
                onClose(path);
              }
            }}
            className={`group flex max-w-[180px] shrink-0 cursor-pointer items-center gap-1.5 border-r border-slate-200 px-2.5 py-1.5 text-xs transition-colors dark:border-border-subtle ${
              isActive
                ? "bg-white text-slate-900 dark:bg-base dark:text-text-primary"
                : "text-slate-500 hover:bg-slate-100/80 dark:text-muted dark:hover:bg-raised/60"
            }`}
          >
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
              className="grid size-4 shrink-0 place-items-center rounded hover:bg-slate-200 dark:hover:bg-raised"
            >
              {f?.dirty ? (
                <>
                  <span className="size-1.5 rounded-full bg-amber-500 group-hover:hidden" />
                  <X className="hidden size-3 group-hover:block" />
                </>
              ) : (
                <X className="size-3 opacity-60 group-hover:opacity-100" />
              )}
            </button>
          </div>
        );
      })}
    </div>
  );
}
