import { CaretDown } from "@phosphor-icons/react";
import { type ReactNode, useState } from "react";
import { Icon } from "../../components/icon";

type Props = {
  title: string;
  count: number;
  icon: ReactNode;
  defaultOpen?: boolean;
  action?: (reveal: () => void) => ReactNode;
  children: ReactNode;
};

export function DetailSection({ title, count, icon, defaultOpen = false, action, children }: Props) {
  const [expanded, setExpanded] = useState(defaultOpen);
  return (
    <div className="px-2.5 py-1">
      <div className="flex items-center gap-1">
        <button type="button" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-1.5 py-1.5 text-left text-xs text-slate-600 transition-colors hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-raised">
          <Icon icon={CaretDown} className={`size-3.5 shrink-0 text-slate-400 transition-transform duration-200 dark:text-muted ${expanded ? "" : "-rotate-90"}`} />
          <span className="flex-1 truncate font-medium">{title}</span>
          {icon}
          <span className="tabular-nums text-slate-500 dark:text-muted">{count}</span>
        </button>
        {action?.(() => setExpanded(true))}
      </div>
      <div inert={!expanded} className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${expanded ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}>
        <div className="overflow-hidden">{children}</div>
      </div>
    </div>
  );
}
