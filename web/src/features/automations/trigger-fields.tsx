// "Cuándo": what fires the rule.
import { Trash } from "@phosphor-icons/react";
import { useMemo, useState } from "react";
import type { Filter, Schedule, Trigger } from "../../api/automations";
import { repoName } from "../../api/client";
import { useGithubOverview } from "../../api/queries/github";
import { useRepositories } from "../../api/queries/hooks";
import { useRelay } from "../../api/queries/relay";
import { Icon } from "../../components/icon";
import { Button, csv, iconButton, Input, Label, Segmented, Select } from "../../components/ui";
import { Check, fromLocal, muted, NumberField, Picker, toggle, toLocal } from "./fields";
import { EVENT_GROUPS, hasCI, OPERATORS, RESULT_LABELS, scheduleText } from "./summary";

type Props = { value: Trigger; onChange: (t: Trigger) => void };
type Suggestion = { value: string; label: string };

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

// SuggestInput shows matching suggestions as soon as the user starts typing.
function SuggestInput({ label, value, placeholder, suggestions, onChange }: {
  label: string;
  value: string;
  placeholder?: string;
  suggestions: Suggestion[];
  onChange: (v: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const query = value.trim().toLowerCase();
  const matches = useMemo(() => {
    if (!query) return [];
    return suggestions.filter((s) => s.value.toLowerCase().includes(query) || s.label.toLowerCase().includes(query)).slice(0, 6);
  }, [query, suggestions]);
  return (
    <div className="relative">
      <Label text={label}>
        <Input
          value={value}
          placeholder={placeholder}
          autoComplete="off"
          spellCheck={false}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 120)}
          onChange={(e) => { onChange(e.target.value); setOpen(true); }}
        />
      </Label>
      {open && matches.length > 0 && (
        <ul className="absolute z-20 mt-1 max-h-44 w-full overflow-y-auto rounded-lg border border-slate-200 bg-white py-1 shadow-lg dark:border-border dark:bg-surface">
          {matches.map((m) => (
            <li key={m.value}>
              <button
                type="button"
                className="w-full truncate px-3 py-1.5 text-left text-xs text-slate-900 hover:bg-slate-100 dark:text-text dark:hover:bg-raised"
                onMouseDown={(e) => { e.preventDefault(); onChange(m.value); setOpen(false); }}
              >
                {m.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// A comma separated list with suggestions for the token currently being typed.
function ListField({ label, value, suggestions, onChange }: {
  label: string;
  value?: string[];
  suggestions: Suggestion[];
  onChange: (v: string[] | undefined) => void;
}) {
  const [text, setText] = useState(value?.join(", ") ?? "");
  const [open, setOpen] = useState(false);
  const parts = text.split(",");
  const token = (parts[parts.length - 1] ?? "").trim().toLowerCase();
  const already = new Set(parts.slice(0, -1).map((p) => p.trim().toLowerCase()));
  const matches = useMemo(() => {
    if (!token) return [];
    return suggestions.filter((s) => !already.has(s.value.toLowerCase()) && s.value.toLowerCase().includes(token)).slice(0, 6);
  }, [token, suggestions, text]);

  const apply = (next: string) => {
    setText(next);
    const l = csv(next);
    onChange(l.length ? l : undefined);
  };
  const pick = (v: string) => {
    const head = parts.slice(0, -1).map((p) => p.trim()).filter(Boolean);
    apply([...head, v].join(", ") + ", ");
    setOpen(false);
  };
  return (
    <div className="relative">
      <Label text={label}>
        <Input
          value={text}
          autoComplete="off"
          spellCheck={false}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 120)}
          onChange={(e) => { apply(e.target.value); setOpen(true); }}
        />
      </Label>
      {open && matches.length > 0 && (
        <ul className="absolute z-20 mt-1 max-h-44 w-full overflow-y-auto rounded-lg border border-slate-200 bg-white py-1 shadow-lg dark:border-border dark:bg-surface">
          {matches.map((m) => (
            <li key={m.value}>
              <button
                type="button"
                className="w-full truncate px-3 py-1.5 text-left text-xs text-slate-900 hover:bg-slate-100 dark:text-text dark:hover:bg-raised"
                onMouseDown={(e) => { e.preventDefault(); pick(m.value); }}
              >
                {m.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const DETAIL_CI = ["workflow.finished", "job.finished", "check.finished", "status.changed"];

const MODE_OPTIONS = [
  ["ci", "CI"],
  ["review", "Revisiones"],
  ["custom", "Avanzado"],
] as const;

const CI_RESULT_OPTIONS = [
  ["", "Cualquier resultado"],
  ["failure", "Si falla"],
  ["success", "Si termina bien"],
] as const;

function Github({ value, onChange }: Props) {
  const repositories = useRepositories().data ?? [];
  const overview = useGithubOverview().data;
  const known = [...new Set(repositories.map((r) => repoName(r.remote_url).toLowerCase()).filter((r) => /^[^/\s:]+\/[^/\s]+$/.test(r)))];
  const currentRepo = (value.repo ?? "").toLowerCase();
  const [customRepo, setCustomRepo] = useState(() => !!currentRepo && !known.includes(currentRepo));
  const isOnlyCI = value.types?.length === 1 && value.types[0] === "ci.finished";
  const isReview = value.types?.length === 2 && value.types.includes("review.submitted") && value.types.includes("comment.created");
  const [mode, setMode] = useState<"ci" | "review" | "custom">(() => (isOnlyCI || !value.types?.length ? "ci" : isReview ? "review" : "custom"));
  const [prText, setPrText] = useState(() => (value.number ? String(value.number) : ""));
  const [filtersOpen, setFiltersOpen] = useState(() => !!(value.number || value.branch || value.workflow || value.labels?.length || value.actors?.length));
  const set = (patch: Partial<Trigger>) => onChange({ ...value, ...patch });

  // Build live filter suggestions from loaded GitHub PRs and issues.
  const { prSuggestions, branchSuggestions, labelSuggestions, authorSuggestions } = useMemo(() => {
    const pulls = (overview?.pulls ?? []).filter((p) => !currentRepo || p.repo.toLowerCase() === currentRepo);
    const issues = (overview?.issues ?? []).filter((i) => !currentRepo || i.repo.toLowerCase() === currentRepo);
    const prs: Suggestion[] = pulls.map((p) => ({ value: String(p.number), label: `#${p.number} · ${p.title}` }));
    const branches = [...new Set(pulls.flatMap((p) => [p.head_ref, p.base_ref]).filter(Boolean))]
      .sort().map((b) => ({ value: b, label: b }));
    const labels = [...new Set([...pulls.flatMap((p) => p.labels ?? []), ...issues.flatMap((i) => i.labels ?? [])].filter(Boolean))]
      .sort().map((l) => ({ value: l, label: l }));
    const authors = [...new Set([...pulls.map((p) => p.author), ...issues.map((i) => i.author)].filter(Boolean))]
      .sort().map((a) => ({ value: a, label: `@${a}` }));
    return { prSuggestions: prs, branchSuggestions: branches, labelSuggestions: labels, authorSuggestions: authors };
  }, [overview, currentRepo]);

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

  const hasSummaryCI = !!value.types?.includes("ci.finished");
  const hasDetailCI = !!value.types?.some((t) => DETAIL_CI.includes(t));
  const showCIResult = hasCI(value);
  const ciResult = value.results?.find((r) => r === "failure" || r === "success") ?? "";
  const reviewAll = ["approved", "changes_requested", "commented"] as const;
  const reviewResults = value.types?.includes("review.submitted") ? reviewAll : [];
  const selectedReviews = (value.results ?? []).filter((r) => (reviewAll as readonly string[]).includes(r));
  const toggleReview = (r: string, on: boolean) => {
    const rest = (value.results ?? []).filter((x) => !(reviewAll as readonly string[]).includes(x));
    const current = selectedReviews.length ? selectedReviews : [...reviewAll];
    const nextReviews = toggle(current, r, on);
    // All checked means "any" (no filter); keep at least one checked.
    if (nextReviews.length === 0) return;
    const merged = nextReviews.length === reviewAll.length ? rest : [...rest, ...nextReviews];
    set({ results: merged.length ? merged : undefined });
  };
  const setCIResult = (v: string) => {
    const rest = (value.results ?? []).filter((r) => r !== "failure" && r !== "success");
    const next = v ? [...rest, v] : rest;
    set({ results: next.length ? next : undefined });
  };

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
                {g.events.map(([id, label]) => {
                  const checked = !!value.types?.includes(id);
                  const incompatible = !checked && ((id === "ci.finished" && hasDetailCI) || (DETAIL_CI.includes(id) && hasSummaryCI));
                  const reason = incompatible
                    ? id === "ci.finished"
                      ? "Incompatible con eventos detallados de CI ya marcados"
                      : "Ya cubierto por «Termina la CI»"
                    : undefined;
                  return (
                    <Check key={id} checked={checked} disabled={incompatible} title={reason}
                      onChange={(on) => set({ types: toggle(value.types, id, on), results: undefined })}>
                      {label}
                    </Check>
                  );
                })}
              </div>
            </fieldset>
          ))}
        </div>
      )}

      {showCIResult && (
        <div className="space-y-1.5">
          <span className="block text-sm text-slate-600 dark:text-text-secondary">Resultado de la CI</span>
          <Segmented
            label="Resultado de la CI"
            value={ciResult as "" | "failure" | "success"}
            options={CI_RESULT_OPTIONS}
            onChange={setCIResult}
          />
        </div>
      )}

      {reviewResults.length > 0 && (
        <fieldset className="space-y-1.5">
          <legend className="text-sm text-slate-600 dark:text-text-secondary">Tipo de revisión</legend>
          <div className="flex flex-wrap gap-x-4">
            {reviewResults.map((r) => (
              <Check key={r} checked={selectedReviews.length === 0 || selectedReviews.includes(r)} onChange={(on) => toggleReview(r, on)}>
                {RESULT_LABELS[r]}
              </Check>
            ))}
          </div>
        </fieldset>
      )}

      <details open={filtersOpen} onToggle={(e) => setFiltersOpen(e.currentTarget.open)} className="rounded-lg border border-slate-200 px-3 py-2 dark:border-border">
        <summary className="cursor-pointer text-xs font-medium text-slate-600 dark:text-text-secondary">
          Filtros opcionales (PR, rama, workflow, etiquetas, autores)
        </summary>
        <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
          <SuggestInput
            label="Número de PR"
            value={prText}
            placeholder="Ej. 714"
            suggestions={prSuggestions}
            onChange={(v) => {
              setPrText(v);
              const n = Number(v.replace(/^#/, "").trim());
              set({ number: Number.isInteger(n) && n > 0 ? n : undefined });
            }}
          />
          <SuggestInput
            label="Rama"
            value={value.branch ?? ""}
            placeholder="Ej. main"
            suggestions={branchSuggestions}
            onChange={(v) => set({ branch: v || undefined })}
          />
          <Label text="Workflow"><Input value={value.workflow ?? ""} autoComplete="off" onChange={(e) => set({ workflow: e.target.value || undefined })} /></Label>
          <ListField label="Etiquetas" value={value.labels} suggestions={labelSuggestions} onChange={(labels) => set({ labels })} />
          <ListField label="Autores" value={value.actors} suggestions={authorSuggestions} onChange={(actors) => set({ actors })} />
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
        Añadir filtro
      </Button>
    </div>
  );
}

const REPEAT_MODES = [
  ["repeat", "Repetir"],
  ["once", "Una vez"],
] as const;

type Unit = "minutes" | "hours" | "days" | "weeks" | "months";

const UNIT_OPTIONS: { value: Unit; label: string }[] = [
  { value: "minutes", label: "minutos" },
  { value: "hours", label: "horas" },
  { value: "days", label: "días" },
  { value: "weeks", label: "semanas" },
  { value: "months", label: "meses" },
];

const DAY_PILLS: [number, string, string][] = [
  [1, "L", "Lunes"],
  [2, "M", "Martes"],
  [3, "X", "Miércoles"],
  [4, "J", "Jueves"],
  [5, "V", "Viernes"],
  [6, "S", "Sábado"],
  [0, "D", "Domingo"],
];

function detectUnit(s: Schedule): { unit: Unit; count: number } {
  if (s.every_minutes) {
    if (s.every_minutes % 60 === 0) return { unit: "hours", count: s.every_minutes / 60 };
    return { unit: "minutes", count: s.every_minutes };
  }
  if (s.month_day) return { unit: "months", count: s.interval || 1 };
  if (s.weekdays?.length) return { unit: "weeks", count: s.interval || 1 };
  return { unit: "days", count: s.interval || 1 };
}

function When({ value, onChange }: { value: Schedule; onChange: (s: Schedule) => void }) {
  const isOnce = value.at !== undefined;
  const timezone = value.timezone || zone();
  const { unit, count } = detectUnit(value);
  const time = value.daily || "09:00";

  const setMode = (m: "repeat" | "once") => {
    if (m === "once") onChange({ at: "", timezone });
    else onChange({ daily: "09:00", timezone });
  };

  const applyUnit = (nextUnit: Unit, nextCount: number) => {
    const n = Math.max(1, nextCount || 1);
    if (nextUnit === "minutes") onChange({ every_minutes: Math.max(5, n), timezone });
    else if (nextUnit === "hours") onChange({ every_minutes: n * 60, timezone });
    else if (nextUnit === "days") onChange({ daily: time, interval: n > 1 ? n : undefined, timezone });
    else if (nextUnit === "weeks") {
      const days = value.weekdays?.length ? value.weekdays : [1];
      onChange({ daily: time, weekdays: days, interval: n > 1 ? n : undefined, timezone });
    } else {
      onChange({ daily: time, month_day: value.month_day || 1, interval: n > 1 ? n : undefined, timezone });
    }
  };

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <span className="block text-sm text-slate-600 dark:text-text-secondary">Tipo</span>
        <Segmented label="Tipo de horario" value={isOnce ? "once" : "repeat"} options={REPEAT_MODES} onChange={setMode} />
      </div>

      {isOnce ? (
        <Label text="Fecha y hora">
          <Input type="datetime-local" required value={toLocal(value.at ?? undefined)} onChange={(e) => onChange({ at: fromLocal(e.target.value) ?? "", timezone })} />
        </Label>
      ) : (
        <>
          <div className="space-y-1.5">
            <span className="block text-sm text-slate-600 dark:text-text-secondary">Cada</span>
            <div className="flex items-center gap-2">
              <Input
                type="number"
                min={unit === "minutes" ? 5 : 1}
                max={unit === "minutes" ? 525600 : 365}
                step={1}
                inputMode="numeric"
                aria-label="Intervalo"
                className="!w-24 shrink-0 text-center tabular-nums"
                value={count}
                onChange={(e) => applyUnit(unit, Number(e.target.value))}
              />
              <Select
                ariaLabel="Unidad"
                className="min-w-0 flex-1"
                value={unit}
                options={UNIT_OPTIONS}
                onChange={(u) => applyUnit(u as Unit, u === "minutes" ? Math.max(5, count) : 1)}
              />
            </div>
          </div>

          {unit === "weeks" && (
            <div className="space-y-1.5">
              <span className="block text-sm text-slate-600 dark:text-text-secondary">Días de la semana</span>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Días de la semana">
                {DAY_PILLS.map(([d, short, full]) => {
                  const active = (value.weekdays ?? []).includes(d);
                  return (
                    <button
                      key={d}
                      type="button"
                      title={full}
                      aria-label={full}
                      aria-pressed={active}
                      onClick={() => {
                        const next = toggle(value.weekdays, d, !active);
                        if (next.length === 0) return;
                        onChange({ ...value, weekdays: next });
                      }}
                      className={`grid size-9 place-items-center rounded-full text-xs font-medium sm:size-8 ${
                        active
                          ? "bg-accent text-white"
                          : "border border-slate-300 text-slate-700 hover:bg-slate-100 dark:border-border-strong dark:text-text-secondary dark:hover:bg-raised"
                      }`}
                    >
                      {short}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {unit === "months" && (
            <NumberField
              label="Día del mes (1–31)"
              min={1}
              value={value.month_day ?? 1}
              onChange={(d) => onChange({ ...value, month_day: Math.min(31, Math.max(1, d ?? 1)) })}
            />
          )}

          {(unit === "days" || unit === "weeks" || unit === "months") && (
            <Label text={`Hora (${timezone})`}>
              <Input type="time" required value={time} onChange={(e) => onChange({ ...value, daily: e.target.value })} />
            </Label>
          )}
        </>
      )}

      <p className="rounded-md bg-slate-100 px-3 py-2 text-xs text-slate-700 dark:bg-raised dark:text-text-secondary">
        {scheduleText(value)}
      </p>
    </div>
  );
}
