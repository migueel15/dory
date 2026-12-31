// "Qué hacer": one action of the rule.
import { ArrowDown, ArrowUp, CaretDown, Check as CheckIcon, X } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Action, NewThreadSpec } from "../../api/automations";
import { post } from "../../api/http";
import { useProjects } from "../../api/queries/hooks";
import { qk } from "../../api/queries/keys";
import { useProjectBranches, useThreadList } from "../../api/queries/threads";
import { Icon } from "../../components/icon";
import { ProjectIcon } from "../../components/project-icon";
import { Button, iconButton, Input, Label, SearchInput, Segmented, Textarea } from "../../components/ui";
import { explicitModels, findModel, modelEffort, modelId } from "../../effort";
import { useEnvironments } from "../composer/environments";
import { ProviderIcon, useProviders } from "../composer/launch-picker";
import { useThreadGroups } from "../thread/named-groups";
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

const REUSE_NEW = "__new_reuse__";

export function ActionFields({ value, onChange, threadId, node }: { node: string; value: Action; onChange: (a: Action) => void; threadId?: string }) {
  const set = (patch: Partial<Action>) => onChange({ ...value, ...patch, deleted: undefined });
  const isReuseNew = value.kind === "new_thread" && !!value.new_thread?.reuse_thread;
  const uiKind: "notify" | "thread" | "new_thread" = isReuseNew ? "thread" : (value.kind as "notify" | "thread" | "new_thread");

  const pickKind = (k: "notify" | "thread" | "new_thread") => {
    if (k === "notify") {
      set({ kind: "notify", thread_id: undefined, fresh_session: undefined, new_thread: undefined });
    } else if (k === "thread") {
      if (threadId) {
        set({ kind: "thread", thread_id: threadId, new_thread: undefined });
      } else {
        // Default to "create a new thread on first run and reuse it".
        set({
          kind: "new_thread",
          thread_id: undefined,
          new_thread: { runtime_mode: "full-access", worktree: false, reuse_thread: true },
        });
      }
    } else {
      set({
        kind: "new_thread",
        thread_id: undefined,
        fresh_session: undefined,
        new_thread: { ...(value.new_thread ?? {}), runtime_mode: value.new_thread?.runtime_mode ?? "full-access", worktree: value.new_thread?.worktree ?? false, reuse_thread: undefined },
      });
    }
  };

  const pickThread = (id: string) => {
    if (id === REUSE_NEW) {
      set({
        kind: "new_thread",
        thread_id: undefined,
        new_thread: { ...(value.new_thread ?? {}), runtime_mode: value.new_thread?.runtime_mode ?? "full-access", worktree: value.new_thread?.worktree ?? false, reuse_thread: true },
      });
    } else {
      set({ kind: "thread", thread_id: id, new_thread: undefined });
    }
  };

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <span className="block text-sm text-slate-600 dark:text-text-secondary">Acción</span>
        <Segmented label="Acción" value={uiKind} options={threadId ? KIND_OPTIONS.filter(([kind]) => kind !== "new_thread") : KIND_OPTIONS} onChange={pickKind} />
      </div>

      {value.deleted && <p role="alert" className={muted}>El hilo se eliminó. Esta acción se omite. Puedes quitarla o elegir otro destino.</p>}
      {uiKind === "thread" && (
        <>
          {threadId ? <p className={muted}>Esta suscripción continúa su propio hilo.</p> : <ThreadPicker value={isReuseNew ? REUSE_NEW : (value.thread_id ?? "")} onChange={pickThread} />}
          <div className="space-y-1.5">
            <span className="block text-sm text-slate-600 dark:text-text-secondary">Contexto del hilo</span>
            <Segmented
              label="Contexto del hilo"
              value={value.fresh_session ? "fresh" : "keep"}
              options={CONTEXT_OPTIONS}
              onChange={(v) => set({ fresh_session: v === "fresh" || undefined })}
            />
          </div>
          {isReuseNew && (
            <NewThreadFields node={node} value={value.new_thread ?? { reuse_thread: true }} onChange={(nt) => set({ new_thread: { ...nt, reuse_thread: true } })} />
          )}
        </>
      )}

      {uiKind === "new_thread" && (
        <NewThreadFields node={node} value={value.new_thread ?? {}} onChange={(nt) => set({ new_thread: { ...nt, reuse_thread: undefined } })} />
      )}

      {isReuseNew && value.bound_thread_id && <p className={muted}>Cambiar el proyecto, modelo, razonamiento, permisos o worktree creará una conversación nueva en la próxima ejecución. El hilo anterior se conservará.</p>}
      <Label text={uiKind === "notify" ? "Texto del aviso (opcional)" : "Instrucciones para el agente"}>
        <Textarea rows={3} required={uiKind !== "notify"} value={value.instructions ?? ""} onChange={(e) => set({ instructions: e.target.value || undefined })} />
      </Label>
      <Check checked={!!value.finish} onChange={(finish) => set({ finish: finish || undefined })}>Finalizar la automatización después</Check>
    </div>
  );
}

// ThreadPicker lets the user pick "create new and reuse" or search existing threads.
function ThreadPicker({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const threads = useThreadList("all").data ?? [];
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const anchorRef = useRef<HTMLButtonElement>(null);
  const options = useMemo(() => {
    const list: { id: string; title: string }[] = [
      { id: REUSE_NEW, title: "Crear hilo nuevo la primera vez y reutilizarlo" },
    ];
    for (const t of threads) {
      if (!t.archived_at) list.push({ id: t.id, title: t.title || "Hilo sin título" });
    }
    return list;
  }, [threads]);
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
          <span className="truncate">{selected ? selected.name : value ? "Proyecto no disponible" : "Sin proyecto"}</span>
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

// PortalModelPicker renders model + reasoning selection in a FloatingMenu so it
// never clips inside the modal, with provider icons and a default selection.
function PortalModelPicker({ providers, providerId, modelVal, effort, onChange }: {
  providers: ReturnType<typeof useProviders>["data"];
  providerId?: string;
  modelVal?: string;
  effort?: string;
  onChange: (provider: string, model: string, effort?: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const anchorRef = useRef<HTMLButtonElement>(null);

  const list = useMemo(() => (providers ?? []).map((p) => ({ ...p, models: explicitModels(p.models) })).filter((p) => p.models.length), [providers]);

  // Pre-select the first available model if none is set yet.
  useEffect(() => {
    if (!providerId && !modelVal && list.length > 0) {
      const p = list[0];
      const m = p.models[0];
      if (m) onChange(p.id, modelId(m), modelEffort(p.id, m) || undefined);
    }
  }, [list, providerId, modelVal]);

  const currentProvider = list.find((p) => p.id === providerId);
  const currentModel = currentProvider && findModel(currentProvider.models, modelVal ?? "");
  const q = query.trim().toLowerCase();

  return (
    <div className="space-y-1">
      <span className="block text-sm text-slate-600 dark:text-text-secondary">Modelo</span>
      <button
        ref={anchorRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex min-h-11 w-full items-center justify-between gap-2 rounded-md border border-slate-300 bg-white px-3 text-left text-sm text-slate-900 hover:bg-slate-50 dark:border-border-strong dark:bg-surface dark:text-text dark:hover:bg-raised sm:min-h-8"
      >
        <span className="flex min-w-0 items-center gap-2">
          {providerId && <ProviderIcon driver={providerId} />}
          <span className="truncate">{currentModel ? currentModel.name : modelVal || "Elegir modelo…"}</span>
          {effort && <span className="shrink-0 text-xs text-slate-500 dark:text-muted">{effort}</span>}
        </span>
        <Icon icon={CaretDown} aria-hidden="true" className="size-4 shrink-0 text-slate-500 dark:text-muted" />
      </button>
      {providers && (providerId || modelVal) && !currentModel && <p role="alert" className={muted}>El proveedor o modelo no está disponible en este nodo. Elige otro.</p>}
      <FloatingMenu anchorRef={anchorRef} open={open} onClose={() => setOpen(false)} className="p-2">
        <SearchInput autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar modelo…" aria-label="Buscar modelo" />
        <div className="mt-1.5 max-h-56 space-y-2 overflow-y-auto">
          {list.map((p) => {
            const models = q ? p.models.filter((m) => m.name.toLowerCase().includes(q) || p.name.toLowerCase().includes(q)) : p.models;
            if (!models.length) return null;
            return (
              <div key={p.id}>
                <div className="px-2 py-1 text-[0.6875rem] font-semibold text-slate-500 dark:text-muted">{p.name}</div>
                {models.map((m) => {
                  const id = modelId(m);
                  const active = p.id === providerId && id === modelVal;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => { onChange(p.id, id, modelEffort(p.id, m) || undefined); if (!m.efforts?.length) setOpen(false); }}
                      className={`flex min-h-9 w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm sm:min-h-8 ${
                        active
                          ? "bg-blue-50 font-medium text-blue-900 dark:bg-accent-subtle dark:text-white"
                          : "text-slate-900 hover:bg-slate-100 dark:text-text dark:hover:bg-raised"
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <ProviderIcon driver={p.id} />
                        <span className="truncate">{m.name}</span>
                      </span>
                      {active && <Icon icon={CheckIcon} aria-hidden="true" className="size-4 shrink-0" />}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
        {!!currentModel?.efforts?.length && providerId && modelVal && (
          <div className="mt-2 border-t border-slate-200 pt-2 dark:border-border">
            <span className="mb-1 block text-xs text-slate-500 dark:text-muted">Razonamiento</span>
            <div className="flex flex-wrap gap-1">
              {currentModel.efforts.map((e) => (
                <button
                  key={e}
                  type="button"
                  onClick={() => { onChange(providerId, modelVal, e); setOpen(false); }}
                  className={`rounded-md px-2 py-1 text-xs font-medium ${
                    effort === e
                      ? "bg-accent text-white"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-raised dark:text-text-secondary"
                  }`}
                >
                  {e}
                </button>
              ))}
            </div>
          </div>
        )}
      </FloatingMenu>
    </div>
  );
}

// GroupPicker lets the user assign the new thread to a thread group or create one.
function GroupPicker({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const qc = useQueryClient();
  const groups = (useThreadGroups().data ?? []).filter((g) => !g.archived);
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState("");
  const [busy, setBusy] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const selected = groups.find((g) => g.id === value);

  const createGroup = async () => {
    const name = creating.trim();
    if (!name || busy) return;
    setBusy(true);
    try {
      const next = await post<{ id: string; name: string }[]>("/thread-groups", { action: "create", name });
      qc.setQueryData(qk.threadGroups(), next);
      const created = next.at(-1);
      if (created) onChange(created.id);
      setCreating("");
      setOpen(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-1">
      <span className="block text-sm text-slate-600 dark:text-text-secondary">Grupo (opcional)</span>
      {value && !selected && <p className={muted}>Si se eliminó o archivó, se recuperará en la próxima ejecución cuando Dory tenga sus datos. Puedes elegir otro grupo.</p>}
      <button
        ref={anchorRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex min-h-11 w-full items-center justify-between gap-2 rounded-md border border-slate-300 bg-white px-3 text-left text-sm text-slate-900 hover:bg-slate-50 dark:border-border-strong dark:bg-surface dark:text-text dark:hover:bg-raised sm:min-h-8"
      >
        <span className={`truncate ${selected ? "" : "text-slate-500 dark:text-muted"}`}>{selected ? selected.name : value ? "Grupo no disponible" : "Sin grupo"}</span>
        <Icon icon={CaretDown} aria-hidden="true" className="size-4 shrink-0 text-slate-500 dark:text-muted" />
      </button>
      <FloatingMenu anchorRef={anchorRef} open={open} onClose={() => setOpen(false)} className="p-2">
        <ul className="max-h-40 overflow-y-auto">
          <li>
            <button
              type="button"
              onClick={() => { onChange(""); setOpen(false); }}
              className={`flex min-h-9 w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-sm sm:min-h-8 ${
                !value ? "bg-blue-50 font-medium text-blue-900 dark:bg-accent-subtle dark:text-white" : "text-slate-900 hover:bg-slate-100 dark:text-text dark:hover:bg-raised"
              }`}
            >
              <span>Sin grupo</span>
              {!value && <Icon icon={CheckIcon} aria-hidden="true" className="size-4 shrink-0" />}
            </button>
          </li>
          {groups.map((g) => {
            const active = g.id === value;
            return (
              <li key={g.id}>
                <button
                  type="button"
                  onClick={() => { onChange(g.id); setOpen(false); }}
                  className={`flex min-h-9 w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-sm sm:min-h-8 ${
                    active ? "bg-blue-50 font-medium text-blue-900 dark:bg-accent-subtle dark:text-white" : "text-slate-900 hover:bg-slate-100 dark:text-text dark:hover:bg-raised"
                  }`}
                >
                  <span className="truncate">{g.name}</span>
                  {active && <Icon icon={CheckIcon} aria-hidden="true" className="size-4 shrink-0" />}
                </button>
              </li>
            );
          })}
        </ul>
        <div className="mt-2 flex items-center gap-1.5 border-t border-slate-200 pt-2 dark:border-border">
          <Input
            value={creating}
            onChange={(e) => setCreating(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void createGroup(); } }}
            placeholder="Nuevo grupo…"
            aria-label="Nombre del nuevo grupo"
            className="sm:h-8"
          />
          <Button type="button" variant="ghost" className="shrink-0 sm:h-8" disabled={!creating.trim() || busy} onClick={() => void createGroup()}>
            Crear
          </Button>
        </div>
      </FloatingMenu>
    </div>
  );
}

function NewThreadFields({ value, onChange, node }: { node: string; value: NewThreadSpec; onChange: (v: NewThreadSpec) => void }) {
  const environments = useEnvironments();
  const nodes = value.nodes ?? [];
  const target = nodes[0] || node;
  const first = target && target !== environments[0]?.id ? target : "local";
  const project = value.project_id;
  const git = useProjectBranches(first, project, { enabled: !!project && value.mode !== "chat", retry: false });
  const canWorktree = !!project && value.mode !== "chat" && git.isSuccess && !!(git.data.current || git.data.branches.length);
  const worktreeHelp = !project ? "Elige un proyecto para usar un worktree."
    : git.isError ? "No se pudo comprobar Git en el nodo elegido."
    : git.isLoading ? "Comprobando Git…" : "Se necesita un repositorio Git con al menos un commit.";
  const providers = useProviders(first).data;
  const set = (patch: Partial<NewThreadSpec>) => onChange({ ...value, ...patch });
  useEffect(() => {
    if (value.worktree && (!project || (git.isSuccess && !canWorktree))) set({ worktree: false });
  }, [project, git.isSuccess, canWorktree, value.worktree]);
  const [extraOpen, setExtraOpen] = useState(() => !!(value.worktree || value.title || value.runtime_mode === "approval-required" || nodes.length > 0));

  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <ProjectPicker value={value.project_id ?? ""} onChange={(v) => set({ project_id: v || undefined, worktree: v === project ? value.worktree : false })} />
        <PortalModelPicker
          providers={providers}
          providerId={value.provider}
          modelVal={value.model}
          effort={value.effort}
          onChange={(provider, model, effort) => set({ provider, model, effort })}
        />
      </div>
      <GroupPicker value={value.group_id ?? ""} onChange={(v) => set({ group_id: v || undefined })} />
      <details open={extraOpen} onToggle={(e) => setExtraOpen(e.currentTarget.open)} className="rounded-lg border border-slate-200 px-3 py-2 dark:border-border">
        <summary className="cursor-pointer text-xs font-medium text-slate-600 dark:text-text-secondary">
          Opciones del hilo (permisos, título, worktree, nodos)
        </summary>
        <div className="mt-2.5 space-y-3">
          <Picker label="Permisos" value={value.runtime_mode ?? "full-access"} onChange={(runtime_mode) => set({ runtime_mode })}
            options={[{ value: "full-access", label: "Acceso total" }, { value: "approval-required", label: "Pide aprobación" }]} />
          <p className={muted}>El agente actuará sin que estés delante.{(value.runtime_mode ?? "full-access") === "full-access" ? " Con acceso total no pedirá permiso para nada." : " Si pide permiso, esperará tu respuesta."}</p>
          <Label text="Título (opcional)"><Input value={value.title ?? ""} onChange={(e) => set({ title: e.target.value || undefined })} /></Label>
          <Check disabled={!canWorktree} checked={canWorktree && !!value.worktree} onChange={(worktree) => set({ worktree })}>Usar un worktree nuevo</Check>
          {!canWorktree && <p className={muted}>{worktreeHelp}</p>}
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
