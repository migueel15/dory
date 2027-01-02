import { Check } from "@phosphor-icons/react";
import type { ComponentProps, ReactNode } from "react";
import { Icon } from "../../components/icon";

// The list the + of the phone box opens, with the measures of the Claude app:
// 220 px wide and 48 px rows, each with its icon and its name. On a desktop it
// has the measures of any other pop-up.
export const composerMenu = "popup absolute bottom-full left-2.5 z-40 mb-1 max-h-[calc(100dvh-14rem)] w-[13.75rem] origin-bottom-left max-sm:animate-[extras-in_160ms_ease-out] overflow-y-auto overscroll-contain rounded-[1.75rem] p-1.5 max-sm:motion-reduce:animate-none sm:fixed sm:max-h-96 sm:w-60 sm:rounded-xl sm:p-1";
export const composerMenuRow = "flex h-12 w-full shrink-0 items-center gap-2 rounded-[1.375rem] px-3 text-left text-base text-slate-900 active:bg-slate-100 disabled:opacity-40 sm:h-8 sm:rounded-lg sm:px-2 sm:text-sm sm:enabled:hover:bg-slate-100 dark:text-text dark:active:bg-white/10 dark:sm:enabled:hover:bg-raised";

export function ComposerMenuItem({ icon, label, checked, onClick, disabled }: {
  icon: ComponentProps<typeof Icon>["icon"];
  label: string;
  // checked makes the row a switch and shows its state.
  checked?: boolean;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button type="button" aria-pressed={checked} disabled={disabled} onClick={onClick} className={composerMenuRow}>
      <Icon icon={icon} aria-hidden="true" className="size-5 shrink-0 sm:size-4" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {checked && <Icon icon={Check} aria-hidden="true" className="size-4 shrink-0" />}
    </button>
  );
}

// ComposerMenuSection is a group of rows, apart from the one above it.
export function ComposerMenuSection({ children }: { children: ReactNode }) {
  return <div className="not-first:before:mx-3 not-first:before:my-1.5 sm:not-first:before:mx-2 sm:not-first:before:my-1 not-first:before:block not-first:before:h-px not-first:before:bg-slate-200 not-first:before:content-[''] empty:hidden dark:not-first:before:bg-border-strong">{children}</div>;
}
