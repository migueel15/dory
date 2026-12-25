// Create or edit a rule: when, what to do and limits.
import { Plus } from "@phosphor-icons/react";
import { useRef, useState, type FormEvent } from "react";
import { automationsApi, type Action, type Automation, type AutomationInput, type Limits } from "../../api/automations";
import { useAutomationAction } from "../../api/queries/automations";
import { useRelay } from "../../api/queries/relay";
import { askConfirm } from "../../components/confirm";
import { Icon } from "../../components/icon";
import { Button, ErrorText, Input, Label, Modal } from "../../components/ui";
import { events } from "../../lib/store";
import { useEnvironments } from "../composer/environments";
import { ActionFields } from "./action-fields";
import { fromLocal, muted, NumberField, Picker, toLocal } from "./fields";
import { useNames } from "./names";
import { hasCI, summary } from "./summary";
import { TriggerFields } from "./trigger-fields";

export type FormThread = { id: string; node_id: string };

const blank = (thread?: FormThread): AutomationInput => ({
  name: "",
  thread_id: thread?.id,
  node_id: thread?.node_id,
  trigger: { source: "github", types: ["ci.finished"] },
  actions: [thread ? { kind: "thread", thread_id: thread.id } : { kind: "notify" }],
  limits: {},
});

const editable = (a: Automation): AutomationInput => ({
  name: a.name, thread_id: a.thread_id, node_id: a.node_id, trigger: a.trigger, actions: a.actions, limits: a.limits ?? {},
});

export function AutomationForm({ automation, initial, thread, onClose }: {
  automation?: Automation;
  initial?: AutomationInput;
  thread?: FormThread; // a new subscription of this thread
  onClose: () => void;
}) {
  const [start] = useState(() => (automation ? editable(automation) : initial ?? blank(thread)));
  const [draft, setDraft] = useState(start);
  // Keys keep each action's own state when another is removed.
  const [keys, setKeys] = useState(() => start.actions.map((_, i) => i));
  const [problem, setProblem] = useState("");
  const names = useNames();
  const environments = useEnvironments();
  const relay = useRelay();
  const asking = useRef(false);
  const threadId = draft.thread_id;
  const node = draft.node_id || environments[0]?.id || "";
  const conditional = hasCI(draft.trigger);
  const actions = draft.actions.map((a) => (conditional ? a : { ...a, results: undefined }));
  const text = summary({ ...draft, actions }, names);
  const save = useAutomationAction((body: AutomationInput) => (automation ? automationsApi.update(automation.id, body) : automationsApi.create(body)));

  // Closing with changes asks first, so Escape does not lose what was written.
  const close = async () => {
    if (asking.current) return;
    if (JSON.stringify(draft) !== JSON.stringify(start)) {
      asking.current = true;
      const ok = await askConfirm("¿Descartar los cambios?", "Descartar");
      asking.current = false;
      if (!ok) return;
    }
    onClose();
  };
  const setAction = (i: number, a: Action) => setDraft((d) => ({ ...d, actions: d.actions.map((x, j) => (j === i ? a : x)) }));
  const limit = (patch: Partial<Limits>) => setDraft((d) => ({ ...d, limits: { ...d.limits, ...patch } }));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const t = draft.trigger;
    const missing = t.source === "github" && !t.types?.length ? "Marca al menos un evento."
      : t.source === "webhook" && !t.webhook_id ? "Elige un webhook."
      : actions.some((a) => a.kind === "thread" && !a.thread_id) ? "Elige el hilo que debe continuar."
      : "";
    setProblem(missing);
    if (missing || save.isPending) return;
    save.mutate({ ...draft, actions, node_id: node, name: draft.name.trim() || text.slice(0, 120) }, { onSuccess: onClose });
  };

  const title = automation ? (threadId ? "Editar suscripción" : "Editar automatización") : threadId ? "Nueva suscripción" : "Nueva automatización";
  const heading = "text-sm font-semibold";
  return (
    <Modal title={title} onClose={() => void close()} wide>
      <form onSubmit={submit} className="space-y-4">
        <Label text="Nombre (opcional)"><Input autoFocus value={draft.name} autoComplete="off" onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></Label>
        <section className="space-y-3">
          <h3 className={heading}>Cuándo</h3>
          <TriggerFields value={draft.trigger} onChange={(trigger) => setDraft((d) => ({ ...d, trigger }))} />
          {relay.data && !relay.data.configured && draft.trigger.source !== "schedule" && (
            <p className="rounded-md bg-amber-50 p-2 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
              Sin relay, GitHub se consulta cada poco y los webhooks genéricos no llegan.{" "}
              <button type="button" className="underline" onClick={() => { onClose(); events.openSettings.emit("relay"); }}>Ajustes → Relay</button>
            </p>
          )}
        </section>
        <section className="space-y-3">
          <h3 className={heading}>Qué hacer</h3>
          {draft.actions.map((a, i) => (
            <div key={keys[i]} className="space-y-2 rounded-lg border border-slate-200 p-3 dark:border-border">
              <ActionFields value={a} onChange={(next) => setAction(i, next)} threadId={threadId} conditional={conditional} />
              {draft.actions.length > 1 && (
                <Button type="button" variant="ghost" onClick={() => {
                  setDraft({ ...draft, actions: draft.actions.filter((_, j) => j !== i) });
                  setKeys(keys.filter((_, j) => j !== i));
                }}>Quitar acción</Button>
              )}
            </div>
          ))}
          <Button type="button" variant="ghost" onClick={() => {
            setDraft({ ...draft, actions: [...draft.actions, { kind: "notify" }] });
            setKeys([...keys, Math.max(-1, ...keys) + 1]);
          }}><Icon icon={Plus} aria-hidden="true" className="size-4" />Añadir acción</Button>
        </section>
        <section className="space-y-1">
          <Picker label="Nodo que evalúa" value={node} disabled={!!threadId} onChange={(node_id) => setDraft({ ...draft, node_id })}
            options={environments.some((e) => e.id === node) || !node
              ? environments.map((e) => ({ value: e.id, label: e.name }))
              : [{ value: node, label: automation?.node_name ?? node.slice(0, 8) }, ...environments.map((e) => ({ value: e.id, label: e.name }))]} />
          <p className={muted}>{threadId ? "Es el nodo del hilo. " : ""}Tiene que estar encendido para que la regla actúe.</p>
        </section>
        <details>
          <summary className={`cursor-pointer py-1 ${heading}`}>Límites</summary>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            <NumberField label="Máximo de ejecuciones" value={draft.limits.max_runs} onChange={(max_runs) => limit({ max_runs })} />
            <Label text="Caduca"><Input type="datetime-local" value={toLocal(draft.limits.expires_at ?? undefined)} onChange={(e) => limit({ expires_at: fromLocal(e.target.value) })} /></Label>
            <NumberField label="Espera entre ejecuciones (s)" value={draft.limits.cooldown_seconds} onChange={(cooldown_seconds) => limit({ cooldown_seconds })} />
            <NumberField label="Agrupar eventos durante (s)" value={draft.limits.group_seconds} onChange={(group_seconds) => limit({ group_seconds })} />
            <NumberField label="Esperar un destino (h, 24 por defecto)" value={draft.limits.wait_hours} onChange={(wait_hours) => limit({ wait_hours })} />
          </div>
        </details>
        <p className="break-words rounded-md bg-slate-100 p-2 text-sm dark:bg-raised">{text}</p>
        {problem && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{problem}</p>}
        <ErrorText error={save.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => void close()}>Cancelar</Button>
          <Button type="submit" disabled={save.isPending}>Guardar</Button>
        </div>
      </form>
    </Modal>
  );
}
