import { CaretRight, Folder, FolderOpen } from "@phosphor-icons/react";
import { Icon } from "./icon";

// FolderSummary is the row of a folder in a tree of nested <details>. Its arrow
// and icon follow the <details> it belongs to: a plain group-open would also
// match any open folder above it.
export function FolderSummary({ name, label = name, className = "" }: { name: string; label?: string; className?: string }) {
  return (
    <summary title={name} className={`group/folder flex cursor-pointer list-none items-center gap-1 rounded px-1 py-0.5 text-xs font-medium hover:bg-slate-100 dark:hover:bg-raised [&::-webkit-details-marker]:hidden ${className}`}>
      <Icon icon={CaretRight} aria-hidden="true" className="size-3 shrink-0 text-slate-400 transition-transform group-[[open]>&]/folder:rotate-90 motion-reduce:transition-none dark:text-muted" />
      <Icon icon={Folder} aria-hidden="true" className="size-4 shrink-0 text-slate-400 group-[[open]>&]/folder:hidden dark:text-muted" />
      <Icon icon={FolderOpen} aria-hidden="true" className="hidden size-4 shrink-0 text-slate-400 group-[[open]>&]/folder:block dark:text-muted" />
      <span className="min-w-0 truncate">{label}</span>
    </summary>
  );
}
