import { CaretDown } from "@phosphor-icons/react";
import { createContext, type ReactNode, useContext, useState } from "react";
import { Icon } from "../../components/icon";
import { focusRingInset } from "../../components/ui";

// Whether the section around a list is unfolded: folded rows are not visible.
const SectionOpen = createContext(true);

export function DetailExpansion({ expanded, children }: { expanded: boolean; children: ReactNode }) {
  return (
    <div inert={!expanded} className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none ${expanded ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}>
      <div className="overflow-hidden">{children}</div>
    </div>
  );
}

type Props = {
  title: string;
  count: number;
  icon?: ReactNode;
  defaultOpen?: boolean;
  // touch makes the controls as tall as a finger needs on phones.
  touch?: boolean;
  children: ReactNode;
};

export function DetailSection({ title, count, icon, defaultOpen = false, touch = false, children }: Props) {
  const [expanded, setExpanded] = useState(defaultOpen);
  return (
    <div className="px-2.5 py-1">
      <button type="button" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}
        className={`flex w-full items-center gap-2 rounded-lg px-1.5 py-1.5 text-left text-xs text-slate-600 hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-raised ${focusRingInset} ${touch ? "max-sm:min-h-11" : ""}`}>
        <span className="flex-1 truncate font-medium">{title}</span>
        {icon}
        <span className="tabular-nums text-slate-500 dark:text-muted">{count}</span>
        <Icon icon={CaretDown} className={`size-3.5 shrink-0 text-slate-500 transition-transform duration-200 motion-reduce:transition-none dark:text-muted ${expanded ? "" : "-rotate-90"}`} />
      </button>
      <SectionOpen.Provider value={expanded}><DetailExpansion expanded={expanded}>{children}</DetailExpansion></SectionOpen.Provider>
    </div>
  );
}

type ListProps<T> = {
  items: T[];
  limit: number;
  touch?: boolean;
  renderRow: (item: T, visible: boolean) => ReactNode;
};

export function DetailList<T>({ items, limit, touch = false, renderRow }: ListProps<T>) {
  const [expanded, setExpanded] = useState(false);
  const open = useContext(SectionOpen);
  const remaining = items.length - limit;
  return <>
    {items.slice(0, limit).map(item => renderRow(item, open))}
    {remaining > 0 && <>
      <DetailExpansion expanded={expanded}>
        {items.slice(limit).map(item => renderRow(item, open && expanded))}
      </DetailExpansion>
      <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
        className={`ml-[1.625rem] flex w-[calc(100%-1.625rem)] items-center gap-2 rounded-lg px-1.5 py-1.5 text-xs text-slate-500 hover:bg-slate-100 dark:text-muted dark:hover:bg-raised ${focusRingInset} ${touch ? "max-sm:min-h-11" : ""}`}>
        <span>{expanded ? "Mostrar menos" : "Mostrar"}</span>
        {!expanded && <span className="tabular-nums">+{remaining}</span>}
        <Icon icon={CaretDown} className={`ml-auto size-3.5 transition-transform duration-200 motion-reduce:transition-none ${expanded ? "rotate-180" : ""}`} />
      </button>
    </>}
  </>;
}
