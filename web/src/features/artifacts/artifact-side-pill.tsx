import { ChatCircle } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { Icon } from "../../components/icon";
import { useArtifactActions } from "./artifact-actions";

// ArtifactSidePill floats over an artifact open beside its chat: the comment
// mode and what its kind adds. Messages are written in the chat; where the
// artifact covers it there is a box instead (ArtifactComposer).
export function ArtifactSidePill({ above, children, align = "center" }: { above?: ReactNode; children?: ReactNode; align?: "center" | "right" }) {
  const { active, setActive } = useArtifactActions();
  const label = active ? "Dejar de comentar" : "Comentar una zona";
  return (
    <div className={`pill-in pointer-events-none absolute z-30 flex flex-col gap-2 ${align === "right" ? "bottom-2.5 right-3 items-end pl-3" : "inset-x-0 bottom-3 items-center px-3"}`}>
      {above}
      <div className="pointer-events-auto relative flex items-center gap-1 rounded-full border border-slate-200/90 bg-white/95 px-1.5 py-1 shadow-lg shadow-slate-900/10 backdrop-blur-sm dark:border-border-strong dark:bg-surface/95 dark:shadow-black/50">
        <button type="button" aria-pressed={active} onClick={() => setActive(!active)} title={label} aria-label={label}
          className={`inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition ${active ? "bg-accent-subtle text-accent-text" : "text-slate-600 hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-raised dark:hover:text-text"}`}>
          <Icon icon={ChatCircle} weight={active ? "fill" : "regular"} className="size-4" />
          <span>Comentar</span>
        </button>
        {children && <div className="h-4 w-px bg-slate-200 dark:bg-border-strong" />}
        {children}
      </div>
    </div>
  );
}
