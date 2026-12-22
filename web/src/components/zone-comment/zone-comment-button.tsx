import { ChatCircle } from "@phosphor-icons/react";
import { Icon } from "../icon";

export type ZoneCommentButtonProps = {
  active: boolean;
  disabled?: boolean;
  onToggle: () => void;
  title?: string;
  className?: string;
};

// ZoneCommentButton toggles zone-selection mode in any visual panel toolbar.
export function ZoneCommentButton({
  active,
  disabled,
  onToggle,
  title,
  className,
}: ZoneCommentButtonProps) {
  const label = title ?? (active ? "Salir de comentar zona (Esc)" : "Comentar una zona");
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onToggle}
      aria-pressed={active}
      aria-label={label}
      title={label}
      className={[
        "grid size-7 shrink-0 place-items-center rounded-md outline-none transition-colors focus-visible:outline-none disabled:opacity-40",
        active
          ? "bg-violet-100 text-violet-800 dark:bg-violet-900/40 dark:text-violet-200"
          : "text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-muted dark:hover:bg-raised dark:hover:text-white",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <Icon icon={ChatCircle} weight={active ? "fill" : "regular"} className="size-3.5" aria-hidden="true" />
    </button>
  );
}
