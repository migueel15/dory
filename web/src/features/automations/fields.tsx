// Small controls shared by the parts of the automation form.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Input, Label, Select, type Option } from "../../components/ui";

// FloatingMenu renders a dropdown in document.body anchored to triggerRef so it
// is never clipped by scrollable modal bodies.
export function FloatingMenu({ anchorRef, open, onClose, className = "", children }: {
  anchorRef: RefObject<HTMLElement | null>;
  open: boolean;
  onClose: () => void;
  className?: string;
  children: ReactNode;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; width: number } | null>(null);

  useLayoutEffect(() => {
    if (!open || !anchorRef.current) return;
    const update = () => {
      const r = anchorRef.current?.getBoundingClientRect();
      if (!r) return;
      const spaceBelow = window.innerHeight - r.bottom;
      const top = spaceBelow < 220 && r.top > spaceBelow ? Math.max(8, r.top - 220) : r.bottom + 4;
      setPos({ top, left: r.left, width: r.width });
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open, anchorRef]);

  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => {
      const t = e.target as Node;
      if (anchorRef.current?.contains(t) || menuRef.current?.contains(t)) return;
      onClose();
    };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", down);
      document.removeEventListener("keydown", key);
    };
  }, [open, anchorRef, onClose]);

  if (!open || !pos) return null;
  return createPortal(
    <div
      ref={menuRef}
      style={{ position: "fixed", top: pos.top, left: pos.left, width: pos.width, zIndex: 9999 }}
      className={`rounded-lg border border-slate-200 bg-white shadow-lg dark:border-border dark:bg-surface ${className}`}
    >
      {children}
    </div>,
    document.body,
  );
}

export const muted = "text-xs text-slate-500 dark:text-muted";

export const Picker = ({ label, value, onChange, options, disabled }: { label: string; value: string; onChange: (v: string) => void; options: Option[]; disabled?: boolean }) => (
  <div className="min-w-0 space-y-1 text-sm">
    <span className="text-slate-600 dark:text-text-secondary">{label}</span>
    <Select ariaLabel={label} value={value} onChange={onChange} options={options} disabled={disabled} />
  </div>
);

export const Check = ({ checked, onChange, disabled, title, children }: {
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  title?: string;
  children: ReactNode;
}) => (
  <label title={title} className={`flex min-h-11 items-center gap-2 text-sm sm:min-h-0 ${disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer"}`}>
    <input type="checkbox" className="size-4 shrink-0 accent-accent" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    <span className="min-w-0">{children}</span>
  </label>
);

export const NumberField = ({ label, value, onChange, min = 0 }: { label: string; value?: number; onChange: (v: number | undefined) => void; min?: number }) => (
  <Label text={label}>
    <Input type="number" min={min} step={1} inputMode="numeric" value={value ?? ""} onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))} />
  </Label>
);

// datetime-local works in local time; the API takes RFC 3339.
export const toLocal = (iso?: string) => {
  if (!iso) return "";
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
export const fromLocal = (v: string) => (v ? new Date(v).toISOString() : undefined);

export const toggle = <T,>(list: T[] | undefined, item: T, on: boolean) =>
  on ? [...(list ?? []), item] : (list ?? []).filter((x) => x !== item);
