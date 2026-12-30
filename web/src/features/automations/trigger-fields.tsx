// "Cuándo": what fires the rule.
import { Plus, Trash } from "@phosphor-icons/react";
import { useState } from "react";
import type { Filter, Schedule, Trigger } from "../../api/automations";
import { repoName } from "../../api/client";
import { useRepositories } from "../../api/queries/hooks";
import { useRelay } from "../../api/queries/relay";
import { Icon } from "../../components/icon";
import { Button, csv, iconButton, Input, Label, Segmented } from "../../components/ui";
import { Check, fromLocal, muted, NumberField, Picker, toggle, toLocal } from "./fields";
import { EVENT_GROUPS, OPERATORS, RESULT_LABELS, WEEKDAYS } from "./summary";

type Props = { value: Trigger; onChange: (t: Trigger) => void };

const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

const SOURCE_OPTIONS = [
  ["github", "GitHub"],
  ["webhook", "Webhook"],
  ["schedule", "Horario"],
] as const;

export function TriggerFields({ value, onChange }: Props) {
  const source = (s: Trigger["source"]) => {
    if (s === value.source) return;
    onChange(
      s === "schedule"
        ? { source: s, schedule: { daily: "09:00", timezone: zone() } }
        : s === "github"
          ? { source: s, types: ["ci.finished"] }
          : { source: s },
    );
  };
  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <span className="block text-sm text-slate-600 dark:text-text-secondary">¿Qué dispara esta automatización?</span>
        <Segmented label="Origen" value={value.source} options={SOURCE_OPTIONS} onChange={source} />
      </div>
      {value.source === "github" && <Github value={value} onChange={onChange} />}
      {value.source === "webhook" && <Webhook value={value} onChange={onChange} />}
      {value.source === "schedule" && <When value={value.schedule ?? {}} onChange={(schedule) => onChange({ ...value, schedule })} />}
    </div>
  );
}

// A comma separated list keeps its own text so typing a comma is not undone.
function ListField({ label, value, onChange }: { label: string; value?: string[]; onChange: (v: string[] | undefined) => void }) {
  const [text, setText] = useState(value?.join(", ") ?? "");
  return (
    <Label text={label}>
      <Input value={text} autoComplete="off" spellCheck={false} onChange={(e) => { setText(e.target.value); const l = csv(e.target.value); onChange(l.length ? l : undefined); }} />
    </Label>
  );
}

const DETAIL_CI = ["workflow.finished", "job.finished", "check.finished", "status.changed"];

const MODE_OPTIONS = [
  ["ci", "CI"],
  ["review", "Revisiones"],
  ["custom", "Avanzado"],
] as const;

function Github({ value, onChange }: Props) {
  const repositories = useRepositories().data ?? [];
  const known = [...new Set(repositories.map((r) => repoName(r.remote_url).toLowerCase()).filter((r) => /^[^/\s:]+\/[^/\s]+$/.test(r)))];
  const currentRepo = (value.repo ?? "").toLowerCase();
  const [customRepo, setCustomRepo] = useState(() => !!currentRepo && !known.includes(currentRepo));
  const isOnlyCI = value.types?.length === 1 && value.types[0] === "ci.finished";
  const isReview = value.types?.length === 2 && value.types.includes("review.submitted") && value.types.includes("comment.created");
  const [mode, setMode] = useState<"ci" | "review" | "custom">(() => (isOnlyCI || !value.types?.length ? "ci" : isReview ? "review" : "custom"));
  const set = (patch: Partial<Trigger>) => onChange({ ...value, ...patch });

  const pickMode = (next: "ci" | "review" | "custom") => {
    setMode(next);
    if (next === "ci") set({ types: ["ci.finished"], results: undefined });
    else if (next === "review") set({ types: ["review.submitted", "comment.created"], results: undefined });
  };

  const pickRepo = (v: string) => {
    if (v === "__custom__") { setCustomRepo(true); return; }
    setCustomRepo(false);
    set({ repo: v || undefined });
  };

  const hasDuplicateCI = !!value.types?.includes("ci.finished") && !!value.types?.some((t) => DETAIL_CI.includes(t));
  const reviewResults = value.types?.includes("review.submitted") ? ["approved", "changes_requested", "commented"] : [];
  const hasAdvanced = !!(value.number || value.branch || value.workflow || value.labels?.length || value.actors?.length);

  return (
    <div className="space-y-3">
      {known.length > 0 && !customRepo ? (
        <Picker label="Repositorio" value={currentRepo} onChange={pickRepo}
          options={[{ value: "", label: "Cualquiera" }, ...known.map((r) => ({ value: r, label: r })), { value: "__custom__", label: "Otro repositorio…" }]} />
      ) : (
        <Label text="Repositorio">
          <Input value={value.repo ?? ""} placeholder="propietario/repositorio" autoComplete="off" spellCheck={false}
            onChange={(e) => set({ repo: e.target.value || undefined })} />
        </Label>
      )}

      <div className="space-y-1.5">
        <span className="block text-sm text-slate-600 dark:text-text-secondary">Qué observar</span>
        <Segmented label="Qué observar" value={mode} options={MODE_OPTIONS} onChange={pickMode} />
      </div>

      {mode === "custom" && (
        <div className="space-y-3 rounded-lg border border-slate-200 p-3 dark:border-border">
          {EVENT_GROUPS.map((g) => (
            <fieldset key={g.title}>
              <legend className={muted}>{g.title}</legend>
              <div className="grid gap-x-3 gap-y-1 sm:grid-cols-2">
                {g.events.map(([id, label]) => (
                  <Check key={id} checked={!!value.types?.includes(id)} onChange={(on) => set({ types: toggle(value.types, id, on), results: undefined })}>{label}</Check>
                ))}
              </div>
            </fieldset>
          ))}
          {hasDuplicateCI && (
            <p role="alert" className="rounded-md bg-amber-50 p-2 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
              Marcar «Termina la CI» junto con workflows, jobs o checks puede disparar varias veces por la misma CI.
            </p>
          )}
        </div>
      )}

      {reviewResults.length > 0 && (
        <fieldset>
          <legend className={muted}>Tipo de revisión (sin marcar, cualquiera)</legend>
          <div className="mt-1 flex flex-wrap gap-x-4">
            {reviewResults.map((r) => (
              <Check key={r} checked={!!value.results?.includes(r)} onChange={(on) => { const next = toggle(value.results, r, on); set({ results: next.length ? next : undefined }); }}>{RESULT_LABELS[r]}</Check>
            ))}
          </div>
        </fieldset>
      )}

      <details open={hasAdvanced} className="rounded-lg border border-slate-200 px-3 py-2 dark:border-border">
        <summary className="cursor-pointer text-xs font-medium text-slate-600 dark:text-text-secondary">
          Filtros opcionales (PR, rama, workflow, etiquetas, autores)
        </summary>
        <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
          <NumberField label="Número de PR" min={1} value={value.number} onChange={(number) => set({ number })} />
          <Label text="Rama"><Input value={value.branch ?? ""} autoComplete="off" spellCheck={false} onChange={(e) => set({ branch: e.target.value || undefined })} /></Label>
          <Label text="Workflow"><Input value={value.workflow ?? ""} autoComplete="off" onChange={(e) => set({ workflow: e.target.value || undefined })} /></Label>
          <ListField label="Etiquetas" value={value.labels} onChange={(labels) => set({ labels })} />
          <ListField label="Autores" value={value.actors} onChange={(actors) => set({ actors })} />
        </div>
      </details>
    </div>
  );
}

// typed reads numbers and booleans as such, so they compare with JSON values.
const typed = (text: string): unknown => (text === "true" ? true : text === "false" ? false : /^-?(0|[1-9]\d*)(\.\d+)?$/.test(text) ? Number(text) : text);

function Webhook({ value, onChange }: Props) {
  const relay = useRelay();
  const hooks = (relay.data?.webhooks ?? []).filter((h) => h.kind === "generic");
  const filters = value.filters ?? [];
  const set = (next: Filter[]) => onChange({ ...value, filters: next.length ? next : undefined });
  const patch = (i: number, p: Partial<Filter>) => set(filters.map((f, j) => (j === i ? { ...f, ...p } : f)));
  return (
    <div className="space-y-3">
      <Picker label="Webhook externo" value={value.webhook_id ?? ""} onChange={(webhook_id) => onChange({ ...value, webhook_id })}
        options={hooks.map((h) => ({ value: h.id, label: h.name }))} />
      {relay.data && hooks.length === 0 && <p className={muted}>No hay webhooks externos. Créalos en Ajustes → Relay.</p>}
      {filters.map((f, i) => (
        <div key={i} className="flex items-end gap-2">
          <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-3">
            <Label text="Campo"><Input required value={f.path} placeholder="data.estado" autoComplete="off" spellCheck={false} onChange={(e) => patch(i, { path: e.target.value })} /></Label>
            <Picker label="Operador" value={f.op} onChange={(op) => patch(i, { op: op as Filter["op"], value: op === "exists" ? undefined : f.value })} options={OPERATORS} />
            {f.op !== "exists" && <Label text="Valor"><Input value={f.value === undefined ? "" : String(f.value)} autoComplete="off" onChange={(e) => patch(i, { value: typed(e.target.value) })} /></Label>}
          </div>
          <button type="button" className={iconButton} aria-label={`Quitar filtro ${i + 1}`} title="Quitar filtro" onClick={() => set(filters.filter((_, j) => j !== i))}>
            <Icon icon={Trash} aria-hidden="true" className="size-4" />
          </button>
        </div>
      ))}
      <Button type="button" variant="ghost" className="sm:h-8" onClick={() => set([...filters, { path: "", op: "eq", value: "" }])}>
        <Icon icon={Plus} aria-hidden="true" className="size-3.5" />Añadir filtro
      </Button>
    </div>
  );
}

const FREQ_OPTIONS = [
  ["daily", "Diario"],
  ["every", "Cada N min"],
  ["at", "Una vez"],
] as const;

function When({ value, onChange }: { value: Schedule; onChange: (s: Schedule) => void }) {
  const form = value.at !== undefined ? "at" : value.every_minutes !== undefined ? "every" : "daily";
  const timezone = value.timezone || zone();
  const pick = (v: "daily" | "every" | "at") => onChange(v === "at" ? { at: "", timezone } : v === "every" ? { every_minutes: 60, timezone } : { daily: "09:00", timezone });
  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <span className="block text-sm text-slate-600 dark:text-text-secondary">Frecuencia</span>
        <Segmented label="Frecuencia" value={form} options={FREQ_OPTIONS} onChange={pick} />
      </div>
      {form === "at" && <Label text="Fecha y hora"><Input type="datetime-local" required value={toLocal(value.at ?? undefined)} onChange={(e) => onChange({ ...value, at: fromLocal(e.target.value) ?? "" })} /></Label>}
      {form === "every" && <NumberField label="Minutos" min={1} value={value.every_minutes || undefined} onChange={(v) => onChange({ ...value, every_minutes: v ?? 0 })} />}
      {form === "daily" && (
        <>
          <Label text={`Hora (${timezone})`}><Input type="time" required value={value.daily ?? ""} onChange={(e) => onChange({ ...value, daily: e.target.value })} /></Label>
          <fieldset>
            <legend className={muted}>Días (sin marcar, todos)</legend>
            <div className="mt-1 flex flex-wrap gap-x-4">
              {[1, 2, 3, 4, 5, 6, 0].map((d) => (
                <Check key={d} checked={!!value.weekdays?.includes(d)} onChange={(on) => onChange({ ...value, weekdays: toggle(value.weekdays, d, on) })}>{WEEKDAYS[d]}</Check>
              ))}
            </div>
          </fieldset>
        </>
      )}
    </div>
  );
}
