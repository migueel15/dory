// Small controls shared by the parts of the automation form.
import type { ReactNode } from "react";
import { Input, Label, Select, type Option } from "../../components/ui";

export const muted = "text-xs text-slate-500 dark:text-muted";

export const Picker = ({ label, value, onChange, options, disabled }: { label: string; value: string; onChange: (v: string) => void; options: Option[]; disabled?: boolean }) => (
  <div className="min-w-0 space-y-1 text-sm">
    <span className="text-slate-600 dark:text-text-secondary">{label}</span>
    <Select ariaLabel={label} value={value} onChange={onChange} options={options} disabled={disabled} />
  </div>
);

export const Check = ({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode }) => (
  <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm sm:min-h-0">
    <input type="checkbox" className="size-4 shrink-0" checked={checked} onChange={(e) => onChange(e.target.checked)} />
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
