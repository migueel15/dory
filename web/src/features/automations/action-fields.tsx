// "Qué hacer": one action of the rule.
import { ArrowDown, ArrowUp, X } from "@phosphor-icons/react";
import type { Action, NewThreadSpec } from "../../api/automations";
import { useProjects } from "../../api/queries/hooks";
import { useThreadList } from "../../api/queries/threads";
import { Icon } from "../../components/icon";
import { iconButton, Input, Label, Segmented, Textarea } from "../../components/ui";
import { explicitModels, findModel, modelEffort, modelId } from "../../effort";
import { useEnvironments } from "../composer/environments";
import { useProviders } from "../composer/launch-picker";
import { Check, muted, Picker } from "./fields";

const KIND_OPTIONS = [
  ["notify", "Avisarme"],
  ["thread", "Continuar hilo"],
  ["new_thread", "Nuevo hilo"],
] as const;

const RESULT_OPTIONS = [
  ["", "Siempre"],
  ["failure", "Si falla"],
  ["success", "Si termina bien"],
] as const;

export function ActionFields({ value, onChange, threadId, conditional }: { value: Action; onChange: (a: Action) => void; threadId?: string; conditional: boolean }) {
  const threads = useThreadList("all").data ?? [];
  const set = (patch: Partial<Action>) => onChange({ ...value, ...patch });
  const result = !value.results?.length ? "" : value.results.join(",");
  const customResult = result && result !== "failure" && result !== "success";
  const threadOptions = threads.filter((t) => !t.archived_at && t.id !== threadId).map((t) => ({ value: t.id, label: t.title || "Hilo" }));
  if (threadId) threadOptions.unshift({ value: threadId, label: "Este hilo" });
  const kind = (k: Action["kind"]) => set({
    kind: k,
    thread_id: k === "thread" ? threadId : undefined,
    new_thread: k === "new_thread" ? { runtime_mode: "approval-required", worktree: true } : undefined,
  });
  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <span className="block text-sm text-slate-600 dark:text-text-secondary">Acción</span>
        <Segmented label="Acción" value={value.kind} options={KIND_OPTIONS} onChange={kind} />
      </div>
      {conditional && !customResult && (
        <div className="space-y-1.5">
          <span className="block text-sm text-slate-600 dark:text-text-secondary">Cuándo actuar</span>
          <Segmented label="Cuándo actuar" value={result as "" | "failure" | "success"} options={RESULT_OPTIONS} onChange={(v) => set({ results: v ? [v] : undefined })} />
        </div>
      )}
      {value.kind === "thread" && <Picker label="Hilo" value={value.thread_id ?? ""} onChange={(thread_id) => set({ thread_id })} options={threadOptions} />}
      {value.kind === "new_thread" && <NewThreadFields value={value.new_thread ?? {}} onChange={(new_thread) => set({ new_thread })} />}
      <Label text={value.kind === "notify" ? "Texto del aviso (opcional)" : "Instrucciones para el agente"}>
        <Textarea rows={3} required={value.kind !== "notify"} value={value.instructions ?? ""} onChange={(e) => set({ instructions: e.target.value || undefined })} />
      </Label>
      <Check checked={!!value.finish} onChange={(finish) => set({ finish: finish || undefined })}>Finalizar la automatización después</Check>
    </div>
  );
}

function NewThreadFields({ value, onChange }: { value: NewThreadSpec; onChange: (v: NewThreadSpec) => void }) {
  const projects = useProjects().data ?? [];
  const environments = useEnvironments();
  const nodes = value.nodes ?? [];
  // Models come from the preferred node; this one while none is chosen.
  const first = nodes[0] && nodes[0] !== environments[0]?.id ? nodes[0] : "local";
  const providers = (useProviders(first).data ?? []).map((p) => ({ ...p, models: explicitModels(p.models) })).filter((p) => p.models.length);
  const provider = providers.find((p) => p.id === value.provider);
  const model = provider && findModel(provider.models, value.model ?? "");
  const set = (patch: Partial<NewThreadSpec>) => onChange({ ...value, ...patch });
  const selected = value.provider ? JSON.stringify([value.provider, value.model]) : "";
  const models = providers.flatMap((p) => p.models.map((m) => ({ value: JSON.stringify([p.id, modelId(m)]), label: m.name, group: p.name })));
  if (selected && !models.some((m) => m.value === selected)) models.push({ value: selected, label: value.model ?? selected, group: value.provider! });
  const pickModel = (v: string) => {
    if (!v) return set({ provider: undefined, model: undefined, effort: undefined });
    const [id, m] = JSON.parse(v) as [string, string];
    const found = findModel(providers.find((p) => p.id === id)?.models ?? [], m);
    set({ provider: id, model: m, effort: found ? modelEffort(id, found) || undefined : undefined });
  };
  const hasExtra = !!(value.title || value.runtime_mode === "full-access" || nodes.length > 0 || value.effort);
  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <Picker label="Proyecto" value={value.project_id ?? ""} onChange={(v) => set({ project_id: v || undefined })}
          options={[{ value: "", label: "Sin proyecto" }, ...projects.map((p) => ({ value: p.id, label: p.name }))]} />
        <Picker label="Modelo" value={selected} onChange={pickModel} options={[{ value: "", label: "Por defecto" }, ...models]} />
      </div>
      <details open={hasExtra} className="rounded-lg border border-slate-200 px-3 py-2 dark:border-border">
        <summary className="cursor-pointer text-xs font-medium text-slate-600 dark:text-text-secondary">
          Opciones del hilo (permisos, título, worktree, nodos)
        </summary>
        <div className="mt-2.5 space-y-3">
          <div className="grid gap-2 sm:grid-cols-2">
            {!!model?.efforts?.length && <Picker label="Razonamiento" value={value.effort ?? ""} onChange={(effort) => set({ effort })} options={model.efforts.map((e) => ({ value: e, label: e }))} />}
            <Picker label="Permisos" value={value.runtime_mode ?? "approval-required"} onChange={(runtime_mode) => set({ runtime_mode })}
              options={[{ value: "approval-required", label: "Pide aprobación" }, { value: "full-access", label: "Acceso total" }]} />
          </div>
          <p className={muted}>El agente actuará sin que estés delante.{value.runtime_mode === "full-access" ? " Con acceso total no pedirá permiso para nada." : " Si pide permiso, esperará tu respuesta."}</p>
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
