import { CaretRight } from "@phosphor-icons/react";
import type { ComponentProps, ReactNode } from "react";
import { Icon } from "./icon";

// Rows of the phone's "Más" panel: an icon, a name and, at the end, its state.
export const menuRow = "flex min-h-12 w-full items-center gap-3 px-4 text-left text-base text-slate-900 active:bg-slate-200 disabled:opacity-50 dark:text-text dark:active:bg-white/10 [&.active]:font-semibold";

export function MenuRowContent({ icon, label, value, arrow }: { icon: ComponentProps<typeof Icon>["icon"]; label: string; value?: ReactNode; arrow?: boolean }) {
  return (
    <>
      <Icon icon={icon} className="size-5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {value != null && <span className="max-w-[50%] shrink-0 truncate text-sm text-slate-500 dark:text-muted">{value}</span>}
      {arrow && <Icon icon={CaretRight} className="size-4 shrink-0 text-slate-400 dark:text-muted" aria-hidden="true" />}
    </>
  );
}

export function MenuRow({ icon, label, value, arrow, ...button }: ComponentProps<typeof MenuRowContent> & Omit<ComponentProps<"button">, "value">) {
  return <button type="button" {...button} className={menuRow}><MenuRowContent icon={icon} label={label} value={value} arrow={arrow} /></button>;
}

// MenuGroup is a card of related rows.
export function MenuGroup({ children }: { children: ReactNode }) {
  return <div className="overflow-hidden rounded-2xl bg-slate-100 empty:hidden dark:bg-raised">{children}</div>;
}
