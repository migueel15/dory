import type { ReactNode } from "react";

// PAGE_HEIGHT is the height of a view that fills the frame of the app and
// scrolls inside: the window without the frame margins on desktop, without the
// top and tab bars on phones.
const PAGE_HEIGHT = "h-[calc(100dvh_-_3rem_-_1px_-_var(--tabbar))] sm:h-[calc(100dvh_-_1rem_-_2px)]";

// ListDetail is the page for content that is read: the list on the left and
// the selected item on the right, each with its own scroll. Phones show one at
// a time: the item when `open`, the list otherwise. `embedded` fills the
// container (a settings section) instead of the window.
export function ListDetail({ title, count, actions, filters, list, children, open, folded, embedded }: {
  title: string; count?: number; actions?: ReactNode; filters?: ReactNode; list: ReactNode; children: ReactNode; open: boolean; folded?: boolean; embedded?: boolean;
}) {
  return (
    <div className={`flex min-h-0 overflow-hidden ${embedded ? "h-full" : PAGE_HEIGHT}`}>
      <aside aria-label={title} className={`min-h-0 w-full shrink-0 flex-col border-slate-200 dark:border-border sm:w-[min(22.5rem,42%)] sm:border-r ${open ? "hidden" : "flex"} ${folded ? "sm:hidden" : "sm:flex"}`}>
        <div className="flex h-14 shrink-0 items-center gap-1 pl-4 pr-2">
          <h1 className="truncate text-xl font-bold">{title}</h1>
          {count !== undefined && <span className="ml-1 text-sm tabular-nums text-slate-500 dark:text-muted">{count}</span>}
          <div className="ml-auto flex shrink-0 items-center gap-1">{actions}</div>
        </div>
        {filters && <div role="search" className="shrink-0 space-y-2 px-4 pb-3">{filters}</div>}
        <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto overscroll-contain px-2 pb-2">{list}</div>
      </aside>
      <section className={`relative min-h-0 min-w-0 flex-1 flex-col ${open ? "flex" : "hidden sm:flex"}`}>{children}</section>
    </div>
  );
}

// listRow is a row of the list, a link or a button; mark the selected one.
export const listRow = (selected: boolean) =>
  `block w-full min-w-0 rounded-lg px-2.5 py-2 text-left ${selected ? "bg-slate-200/70 dark:bg-raised" : "hover:bg-slate-100 dark:hover:bg-raised/60"}`;

// ListRowText is the two lines of a row: name and date, then its data.
export const ListRowText = ({ icon, title, date, meta }: { icon?: ReactNode; title: string; date?: ReactNode; meta: ReactNode }) => (
  <span className="flex min-w-0 gap-2.5">
    {icon && <span className="mt-0.5 shrink-0 text-slate-500 dark:text-muted">{icon}</span>}
    <span className="min-w-0 flex-1">
      <span className="flex items-baseline gap-2">
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{title}</span>
        {date && <span className="shrink-0 text-xs tabular-nums text-slate-500 dark:text-muted">{date}</span>}
      </span>
      <span className="mt-0.5 block truncate text-xs text-slate-500 dark:text-muted">{meta}</span>
    </span>
  </span>
);

// DetailEmpty fills the right side when there is nothing to show.
export const DetailEmpty = ({ children }: { children: ReactNode }) => (
  <div className="grid flex-1 place-items-center p-6 text-center text-sm text-slate-500 dark:text-muted">{children}</div>
);
