import { DownloadSimple } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { canDownload, download } from "../../lib/file-actions";

// MediaDownload floats over the top right corner of an image or a video of the
// agent. It shows up with the mouse over it or with the keyboard; its parent
// is the "group/media" it belongs to. Without a mouse it is always there, unless
// touch offers another way (className).
export function MediaDownload({ url, name, label, className = "" }: { url: string; name: string; label: string; className?: string }) {
  if (!canDownload()) return null;
  return (
    <button type="button" onClick={() => void download({ url, name })} title={label} aria-label={label}
      className={`popup absolute right-2 top-2 grid size-9 place-items-center text-slate-600 transition-opacity hover:bg-slate-100 hover:text-slate-900 focus-visible:opacity-100 dark:text-text-secondary dark:hover:bg-raised dark:hover:text-text [@media(hover:none)]:size-11 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/media:opacity-100 [@media(hover:hover)]:focus-visible:opacity-100 ${className}`}>
      <Icon icon={DownloadSimple} className="size-5" />
    </button>
  );
}
