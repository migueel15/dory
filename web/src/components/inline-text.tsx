import { PencilSimple } from "@phosphor-icons/react";
import { useState } from "react";
import { Icon } from "./icon";
import { ErrorText,Input } from "./ui";

// InlineText shows a short text with a pencil that turns it into a field.
// Enter or leaving the field saves, Escape discards. A failed save keeps it open.
export function InlineText({ value, label, onSave, className = "" }: { value: string; label: string; onSave: (v: string) => Promise<unknown>; className?: string }) {
  const [draft, setDraft] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>();
  const close = () => { setDraft(undefined); setError(undefined); };
  const save = async () => {
    const next = draft?.trim();
    if (saving || next === undefined) return;
    if (!next || next === value) { close(); return; }
    setSaving(true);
    try { await onSave(next); close(); } catch (e) { setError(e); } finally { setSaving(false); }
  };
  if (draft === undefined) return (
    <div className="flex min-w-0 items-center gap-1">
      <span className={`truncate ${className}`}>{value}</span>
      <button type="button" title={label} aria-label={label} onClick={() => setDraft(value)}
        className="grid size-7 shrink-0 place-items-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900 max-sm:size-11 dark:text-muted dark:hover:bg-raised dark:hover:text-white">
        <Icon icon={PencilSimple} className="size-4" />
      </button>
    </div>
  );
  return (
    <div>
      <Input autoFocus aria-label={label} className={className} value={draft} readOnly={saving} onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setDraft(e.target.value)} onBlur={() => void save()}
        onKeyDown={(e) => { if (e.nativeEvent.isComposing) return; if (e.key === "Enter") { e.preventDefault(); void save(); } else if (e.key === "Escape") { e.stopPropagation(); close(); } }} />
      <ErrorText error={error} />
    </div>
  );
}
