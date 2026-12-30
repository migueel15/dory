// "Qué hacer": one action of the rule.
import { ArrowDown, ArrowUp, CaretDown, Check as CheckIcon, X } from "@phosphor-icons/react";
import { useMemo, useRef, useState } from "react";
import type { Action, NewThreadSpec } from "../../api/automations";
import { useProjects } from "../../api/queries/hooks";
import { useThreadList } from "../../api/queries/threads";
import { Icon } from "../../components/icon";
import { ProjectIcon } from "../../components/project-icon";
import { iconButton, Input, Label, SearchInput, Segmented, Textarea } from "../../components/ui";
import { explicitModels, findModel, modelEffort, modelId } from "../../effort";
import { useEnvironments } from "../composer/environments";
import { useProviders } from "../composer/launch-picker";
import { ModelPicker, type ModelOption, type ModelProvider } from "../composer/model-picker";
import { Check, FloatingMenu, muted, Picker } from "./fields";

const KIND_OPTIONS = [
  ["notify", "Avisarme"],
  ["thread", "Continuar hilo"],
  ["new_thread", "Nuevo hilo"],
] as const;

const CONTEXT_OPTIONS = [
  ["keep", "Continuar conversación"],
  ["fresh", "Sesión nueva cada vez"],
] as const;

export function ActionFields({ value, onChange, threadId }: { value: Action; onChange: (a: Action) => void; threadId?: string }) {
  const set = (patch: Partial<Action>) => onChange({ ...value, ...patch });
  const kind = (k: Action["kind"]) => set({
    kind: k,
    thread_id: k === "thread" ? threadId : undefined,
    fresh_session: k === "thread" ? value.fresh_session : undefined,
    new_thread: k === "new_thread" ? { runtime_mode: "full-access", worktree: true } : undefined,
  });
  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <span className="block text-sm text-slate-600 dark:text-text-secondary">Acción</span>
        <Segmented label="Acción" value={value.kind} options={KIND_OPTIONS} onChange={kind} />
      </div>
      {value.kind === "thread" && (
        <>
          <ThreadPicker value={value.thread_id ?? ""} threadId={threadId} onChange={(thread_id) => set({ thread_id })} />
          <div className="space-y-1.5">
            <span className="block text-sm text-slate-600 dark:text-text-secondary">Contexto del hilo</span>
            <Segmented
              label="Contexto del hilo"
              value={value.fresh_session ? "fresh" : "keep"}
              options={CONTEXT_OPTIONS}
              onChange={(v) => set({ fresh_session: v === "fresh" || undefined })}
            />
          </div>
        </>
      )}
      {value.kind === "new_thread" && <NewThreadFields value={value.new_thread ?? {}} onChange={(new_thread) => set({ new_thread })} />}
      <Label text={value.kind === "notify" ? "Texto del aviso (opcional)" : "Instrucciones para el agente"}>
        <Textarea rows={3} required={value.kind !== "notify"} value={value.instructions ?? ""} onChange={(e) => set({ instructions: e.target.value || undefined })} />
      </Label>
      <Check checked={!!value.finish} onChange={(finish) => set({ finish: finish || undefined })}>Finalizar la automatización después</Check>
    </div>
  );
}

// ThreadPicker lets the user search and pick a thread without scrolling a huge flat dropdown.
function ThreadPicker({ value, threadId, onChange }: { value: string; threadId?: string; onChange: (id: string) => void }) {
  const threads = useThreadList("all").data ?? [];
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const anchorRef = useRef<HTMLButtonElement>(null);
  const options = useMemo(() => {
    const list = threads.filter((t) => !t.archived_at && t.id !== threadId).map((t) => ({ id: t.id, title: t.title || "Hilo sin título" }));
    if (threadId) list.unshift({ id: threadId, title: "Este hilo" });
    return list;
  }, [threads, threadId]);
  const selected = options.find((o) => o.id === value);
  const q = query.trim().toLowerCase();
  const filtered = useMemo(() => (q ? options.filter((o) => o.title.toLowerCase().includes(q)) : options).slice(0, 30), [options, q]);

  return (
    <div className="space-y-1">
      <span className="block text-sm text-slate-600 dark:text-text-secondary">Hilo</span>
      <button
        ref={anchorRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex min-h-11 w-full items-center justify-between gap-2 rounded-md border border-slate-300 bg-white px-3 text-left text-sm text-slate-900 hover:bg-slate-50 dark:border-border-strong dark:bg-surface dark:text-text dark:hover:bg-raised sm:min-h-8"
      >
        <span className={`truncate ${selected ? "" : "text-slate-500 dark:text-muted"}`}>{selected ? selected.title : "Elegir hilo…"}</span>
        <Icon icon={CaretDown} aria-hidden="true" className="size-4 shrink-0 text-slate-500 dark:text-muted" />
      </button>
      <FloatingMenu anchorRef={anchorRef} open={open} onClose={() => setOpen(false)} className="p-2">
        <SearchInput
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Buscar hilo…"
          aria-label="Buscar hilo"
        />
        <ul className="mt-1.5 max-h-48 overflow-y-auto">
          {filtered.length === 0 ? (
            <li className="px-2 py-2 text-xs text-slate-500 dark:text-muted">Sin resultados.</li>
          ) : (
            filtered.map((o) => {
              const active = o.id === value;
              return (
                <li key={o.id}>
                  <button
                    type="button"
                    onClick={() => { onChange(o.id); setOpen(false); setQuery(""); }}
                    className={`flex min-h-9 w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-sm sm:min-h-8 ${
                      active
                        ? "bg-blue-50 font-medium text-blue-900 dark:bg-accent-subtle dark:text-white"
                        : "text-slate-900 hover:bg-slate-100 dark:text-text dark:hover:bg-raised"
                    }`}
                  >
                    <span className="truncate">{o.title}</span>
                    {active && <Icon icon={CheckIcon} aria-hidden="true" className="size-4 shrink-0" />}
                  </button>
                </li>
              );
            })
          )}
        </ul>
      </FloatingMenu>
    </div>
  );
}

// ProjectPicker shows each project with its Dory ProjectIcon.
function ProjectPicker({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const projects = useProjects().data ?? [];
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const selected = projects.find((p) => p.id === value);
  return (
    <div className="space-y-1">
      <span className="block text-sm text-slate-600 dark:text-text-secondary">Proyecto</span>
      <button
        ref={anchorRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex min-h-11 w-full items-center justify-between gap-2 rounded-md border border-slate-300 bg-white px-3 text-left text-sm text-slate-900 hover:bg-slate-50 dark:border-border-strong dark:bg-surface dark:text-text dark:hover:bg-raised sm:min-h-8"
      >
        <span className="flex min-w-0 items-center gap-2">
          {selected && <ProjectIcon project={selected} />}
          <span className="truncate">{selected ? selected.name : "Sin proyecto"}</span>
        </span>
        <Icon icon={CaretDown} aria-hidden="true" className="size-4 shrink-0 text-slate-500 dark:text-muted" />
      </button>
      <FloatingMenu anchorRef={anchorRef} open={open} onClose={() => setOpen(false)} className="p-1">
        <ul className="max-h-52 overflow-y-auto">
          <li>
            <button
              type="button"
              onClick={() => { onChange(""); setOpen(false); }}
              className={`flex min-h-9 w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-sm sm:min-h-8 ${
                !value
                  ? "bg-blue-50 font-medium text-blue-900 dark:bg-accent-subtle dark:text-white"
                  : "text-slate-900 hover:bg-slate-100 dark:text-text dark:hover:bg-raised"
              }`}
            >
              <span>Sin proyecto</span>
              {!value && <Icon icon={CheckIcon} aria-hidden="true" className="size-4 shrink-0" />}
            </button>
          </li>
          {projects.map((p) => {
            const active = p.id === value;
            return (
              <li key={p.id}>
                <button
                  type="button"
                  onClick={() => { onChange(p.id); setOpen(false); }}
                  className={`flex min-h-9 w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-sm sm:min-h-8 ${
                    active
                      ? "bg-blue-50 font-medium text-blue-900 dark:bg-accent-subtle dark:text-white"
                      : "text-slate-900 hover:bg-slate-100 dark:text-text dark:hover:bg-raised"
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <ProjectIcon project={p} />
                    <span className="truncate">{p.name}</span>
                  </span>
                  {active && <Icon icon={CheckIcon} aria-hidden="true" className="size-4 shrink-0" />}
                </button>
              </li>
            );
          })}
        </ul>
      </FloatingMenu>
    </div>
  );
}

function NewThreadFields({ value, onChange }: { value: NewThreadSpec; onChange: (v: NewThreadSpec) => void }) {
  const environments = useEnvironments();
  const nodes = value.nodes ?? [];
  // Models come from the preferred node; this one while none is chosen.
  const first = nodes[0] && nodes[0] !== environments[0]?.id ? nodes[0] : "local";
  const providers = (useProviders(first).data ?? []).map((p) => ({ ...p, models: explicitModels(p.models) })).filter((p) => p.models.length);
  const set = (patch: Partial<NewThreadSpec>) => onChange({ ...value, ...patch });

  const pickerProviders: ModelProvider[] = providers.map((p) => ({ id: p.id, name: p.name }));
  const modelOptions: ModelOption[] = providers.flatMap((p) =>
    p.models.map((m) => ({
      value: `${p.id}:${modelId(m)}`,
      label: m.name,
      provider: p.id,
      providerName: p.name,
    })),
  );
  const selected = value.provider && value.model ? `${value.provider}:${value.model}` : "";
  const effortsOf = (val: string) => {
    const idx = val.indexOf(":");
    if (idx < 0) return undefined;
    const pid = val.slice(0, idx);
    const mid = val.slice(idx + 1);
    const p = providers.find((x) => x.id === pid);
    const m = p && findModel(p.models, mid);
    if (!m?.efforts?.length) return undefined;
    return { values: m.efforts, initial: modelEffort(pid, m) || m.efforts[0] };
  };
  const pickModel = (val: string, effort: string) => {
    const idx = val.indexOf(":");
    if (idx < 0) return set({ provider: undefined, model: undefined, effort: undefined });
    set({ provider: val.slice(0, idx), model: val.slice(idx + 1), effort: effort || undefined });
  };

  const hasExtra = !!(value.title || value.runtime_mode === "approval-required" || nodes.length > 0);
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <ProjectPicker value={value.project_id ?? ""} onChange={(v) => set({ project_id: v || undefined })} />
        <div className="space-y-1">
          <span className="block text-sm text-slate-600 dark:text-text-secondary">Modelo y razonamiento</span>
          <ModelPicker
            models={modelOptions}
            providers={pickerProviders}
            selected={selected}
            effort={value.effort ?? ""}
            effortsOf={effortsOf}
            onChange={pickModel}
          />
        </div>
      </div>
      <details open={hasExtra} className="rounded-lg border border-slate-200 px-3 py-2 dark:border-border">
        <summary className="cursor-pointer text-xs font-medium text-slate-600 dark:text-text-secondary">
          Opciones del hilo (permisos, título, worktree, nodos)
        </summary>
        <div className="mt-2.5 space-y-3">
          <Picker label="Permisos" value={value.runtime_mode ?? "full-access"} onChange={(runtime_mode) => set({ runtime_mode })}
            options={[{ value: "full-access", label: "Acceso total" }, { value: "approval-required", label: "Pide aprobación" }]} />
          <p className={muted}>El agente actuará sin que estés delante.{(value.runtime_mode ?? "full-access") === "full-access" ? " Con acceso total no pedirá permiso para nada." : " Si pide permiso, esperará tu respuesta."}</p>
          <Label text="Título (opcional)"><Input value={value.title ?? ""} onChange={(e) => set({ title: e.target.value || undefined })} /></Label>
          <Check checked={value.worktree ?? false} onChange={(worktree) => set({ worktree })}>Usar un worktree nuevo</Check>
          <NodeOrder value={nodes} onChange={(n) => set({ nodes: n.length ? n : undefined })} />
        </div>
      </details>
    </div>
  );
}

// NodeOrder reorders with plain buttons, so it works with keyboard and touch.
function NodeOrder({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const environments = useEnvironments();
  const name = (id: string) => environments.find((e) => e.id === id)?.name ?? id.slice(0, 8);
  const move = (i: number, by: number) => {
    const next = [...value];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    onChange(next);
  };
  const button = (label: string, icon: typeof X, disabled: boolean, run: () => void) => (
    // aria-disabled keeps the focus on the button when the row reaches an end.
    <button type="button" className={`${iconButton} min-h-11 min-w-11 sm:min-h-8 sm:min-w-8 ${disabled ? "opacity-40" : ""}`} aria-label={label} title={label} aria-disabled={disabled} onClick={() => { if (!disabled) run(); }}>
      <Icon icon={icon} aria-hidden="true" className="size-4" />
    </button>
  );
  const rest = environments.filter((e) => !value.includes(e.id));
  return (
    <div className="space-y-1">
      <p className="text-sm text-slate-600 dark:text-text-secondary">Nodos, en orden de preferencia</p>
      <p className={muted}>Se usa el primero conectado.</p>
      <ol>
        {value.map((id, i) => (
          <li key={id} className="flex items-center gap-1 text-sm">
            <span className="min-w-0 flex-1 truncate">{i + 1}. {name(id)}</span>
            {button(`Subir ${name(id)}`, ArrowUp, i === 0, () => move(i, -1))}
            {button(`Bajar ${name(id)}`, ArrowDown, i === value.length - 1, () => move(i, 1))}
            {button(`Quitar ${name(id)}`, X, false, () => onChange(value.filter((n) => n !== id)))}
          </li>
        ))}
      </ol>
      {rest.length > 0 && <Picker label="Añadir nodo" value="" onChange={(id) => onChange([...value, id])} options={rest.map((e) => ({ value: e.id, label: e.name }))} />}
    </div>
  );
}
