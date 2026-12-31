// Create or edit a rule: guided 3-step flow (when, what to do, review).
import { Trash } from "@phosphor-icons/react";
import { useRef, useState, type FormEvent } from "react";
import { automationsApi, type Action, type Automation, type AutomationInput, type Limits } from "../../api/automations";
import { useAutomationAction } from "../../api/queries/automations";
import { useRelay } from "../../api/queries/relay";
import { askConfirm } from "../../components/confirm";
import { Icon } from "../../components/icon";
import { Button, ErrorText, iconButton, Input, Label, Modal } from "../../components/ui";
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

const STEPS = [
  { id: 0, label: "Cuándo" },
  { id: 1, label: "Qué hacer" },
  { id: 2, label: "Revisar" },
] as const;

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
  const [step, setStep] = useState<0 | 1 | 2>(0);
  const [problem, setProblem] = useState("");
  const names = useNames();
  const environments = useEnvironments();
  const relay = useRelay();
  const asking = useRef(false);
  const threadId = draft.thread_id;
  const node = draft.node_id || environments[0]?.id || "";
  const conditional = hasCI(draft.trigger);
  const actions = draft.actions.map((a) => {
    const next = conditional ? a : { ...a, results: undefined };
    if (next.new_thread?.worktree && !next.new_thread.project_id) {
      return { ...next, new_thread: { ...next.new_thread, worktree: false } };
    }
    return next;
  });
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

  const validateStep = (target: 0 | 1): string => {
    if (target === 0) {
      const t = draft.trigger;
      if (t.source === "github" && !t.types?.length) return "Marca al menos un evento de GitHub.";
      if (t.source === "webhook" && !t.webhook_id) return "Elige un webhook externo.";
      if (t.source === "schedule") {
        const s = t.schedule ?? {};
        if (s.at !== undefined && !s.at) return "Indica la fecha y hora.";
        if (s.every_minutes !== undefined && !(s.every_minutes > 0)) return "Indica cada cuántos minutos.";
        if (s.at === undefined && s.every_minutes === undefined && !s.daily) return "Indica la hora.";
      }
      return "";
    }
    if (actions.some((a) => a.kind === "thread" && !a.thread_id)) return "Elige el hilo que debe continuar.";
    if (actions.some((a) => a.kind !== "notify" && !a.instructions?.trim())) return "Escribe las instrucciones para el agente.";
    return "";
  };

  const goTo = (next: 0 | 1 | 2) => {
    if (next > step) {
      for (let s = step; s < next; s++) {
        const err = validateStep(s as 0 | 1);
        if (err) { setProblem(err); return; }
      }
    }
    setProblem("");
    setStep(next);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (step < 2) {
      goTo((step + 1) as 1 | 2);
      return;
    }
    const err = validateStep(0) || validateStep(1);
    setProblem(err);
    if (err || save.isPending) return;
    save.mutate({ ...draft, actions, node_id: node, name: draft.name.trim() || text.slice(0, 120) }, { onSuccess: onClose });
  };

  const hasLimits = !!(draft.limits.max_runs || draft.limits.expires_at || draft.limits.cooldown_seconds || draft.limits.group_seconds || draft.limits.wait_hours);
  const title = automation ? (threadId ? "Editar suscripción" : "Editar automatización") : threadId ? "Nueva suscripción" : "Nueva automatización";

  return (
    <Modal title={title} onClose={() => void close()} wide>
      <form onSubmit={submit} className="flex flex-col">
        <nav aria-label="Pasos" className="flex flex-wrap items-center gap-1.5 border-b border-slate-200 pb-3 dark:border-border sm:gap-2">
          {STEPS.map((s, idx) => {
            const active = step === s.id;
            const done = step > s.id;
            return (
              <div key={s.id} className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => goTo(s.id)}
                  aria-current={active ? "step" : undefined}
                  className={`flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium ${
                    active
                      ? "bg-blue-50 text-blue-900 dark:bg-accent-subtle dark:text-white"
                      : done
                        ? "text-slate-700 hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-raised"
                        : "text-slate-500 hover:bg-slate-100 dark:text-muted dark:hover:bg-raised"
                  }`}
                >
                  <span className={`grid size-4 place-items-center rounded-full text-[0.6875rem] ${
                    active
                      ? "bg-accent text-white"
                      : done
                        ? "bg-emerald-500/20 text-emerald-700 dark:text-emerald-300"
                        : "bg-slate-200 text-slate-600 dark:bg-raised dark:text-muted"
                  }`}>
                    {done ? "✓" : s.id + 1}
                  </span>
                  {s.label}
                </button>
                {idx < STEPS.length - 1 && <span aria-hidden="true" className="text-slate-300 dark:text-border-strong">/</span>}
              </div>
            );
          })}
        </nav>

        <div className="h-[24rem] overflow-y-auto py-4 pr-0.5 sm:h-[25rem]">
        {step === 0 && (
          <div className="space-y-4">
            <TriggerFields value={draft.trigger} onChange={(trigger) => { setProblem(""); setDraft((d) => ({ ...d, trigger })); }} />
            {relay.data && !relay.data.configured && draft.trigger.source !== "schedule" && (
              <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
                Sin relay, GitHub funciona por sondeo y los webhooks externos no llegan.{" "}
                <button type="button" className="font-medium underline" onClick={() => { onClose(); events.openSettings.emit("relay"); }}>Ajustes → Relay</button>
              </p>
            )}
          </div>
        )}

        {step === 1 && (
          <div className="space-y-3">
            {draft.actions.map((a, i) => (
              <div key={keys[i]} className="space-y-3 rounded-lg border border-slate-200 p-3 dark:border-border">
                {draft.actions.length > 1 && (
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-slate-500 dark:text-muted">Acción {i + 1}</span>
                    <button
                      type="button"
                      className={iconButton}
                      aria-label={`Quitar acción ${i + 1}`}
                      title="Quitar acción"
                      onClick={() => {
                        setDraft({ ...draft, actions: draft.actions.filter((_, j) => j !== i) });
                        setKeys(keys.filter((_, j) => j !== i));
                      }}
                    >
                      <Icon icon={Trash} aria-hidden="true" className="size-4" />
                    </button>
                  </div>
                )}
                <ActionFields node={node} value={a} onChange={(next) => { setProblem(""); setAction(i, next); }} threadId={threadId} />
              </div>
            ))}
            <Button
              type="button"
              variant="ghost"
              className="sm:h-8"
              onClick={() => {
                setDraft({ ...draft, actions: [...draft.actions, { kind: "notify" }] });
                setKeys([...keys, Math.max(-1, ...keys) + 1]);
              }}
            >
              Añadir otra acción
            </Button>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-4">
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-3 dark:border-border dark:bg-raised/50">
              <p className="text-xs font-medium text-slate-500 dark:text-muted">Resumen</p>
              <p className="mt-1 break-words text-sm text-slate-900 dark:text-text">{text}</p>
            </div>

            <Label text="Nombre (opcional)">
              <Input
                autoFocus
                value={draft.name}
                placeholder={text.slice(0, 80)}
                autoComplete="off"
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </Label>

            <details open={hasLimits} className="rounded-lg border border-slate-200 px-3.5 py-2.5 dark:border-border">
              <summary className="cursor-pointer text-xs font-medium text-slate-600 dark:text-text-secondary">
                Opciones avanzadas (nodo y límites)
              </summary>
              <div className="mt-3 space-y-3">
                <div className="space-y-1">
                  <Picker label="Nodo que evalúa" value={node} disabled={!!threadId} onChange={(node_id) => setDraft({ ...draft, node_id })}
                    options={environments.some((e) => e.id === node) || !node
                      ? environments.map((e) => ({ value: e.id, label: e.name }))
                      : [{ value: node, label: automation?.node_name ?? node.slice(0, 8) }, ...environments.map((e) => ({ value: e.id, label: e.name }))]} />
                  <p className={muted}>{threadId ? "Es el nodo del hilo. " : ""}Tiene que estar encendido para que la regla actúe.</p>
                </div>
                <div className="grid gap-2.5 sm:grid-cols-2">
                  <NumberField label="Máximo de ejecuciones" value={draft.limits.max_runs} onChange={(max_runs) => limit({ max_runs })} />
                  <Label text="Caduca"><Input type="datetime-local" value={toLocal(draft.limits.expires_at ?? undefined)} onChange={(e) => limit({ expires_at: fromLocal(e.target.value) })} /></Label>
                  <NumberField label="Espera entre ejecuciones (s)" value={draft.limits.cooldown_seconds} onChange={(cooldown_seconds) => limit({ cooldown_seconds })} />
                  <NumberField label="Agrupar eventos durante (s)" value={draft.limits.group_seconds} onChange={(group_seconds) => limit({ group_seconds })} />
                  <NumberField label="Esperar un destino (h, 24 por defecto)" value={draft.limits.wait_hours} onChange={(wait_hours) => limit({ wait_hours })} />
                </div>
              </div>
            </details>
          </div>
        )}

        {problem && <p role="alert" className="mt-3 text-sm text-red-600 dark:text-red-400">{problem}</p>}
        <ErrorText error={save.error} />
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-slate-200 pt-3 dark:border-border">
          <div>
            {step > 0 && (
              <Button type="button" variant="ghost" className="sm:h-8" onClick={() => goTo((step - 1) as 0 | 1)}>
                Atrás
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button type="button" variant="bare" className="sm:h-8" onClick={() => void close()}>Cancelar</Button>
            {step < 2 ? (
              <Button type="submit" className="sm:h-8">Siguiente</Button>
            ) : (
              <Button type="submit" className="sm:h-8" disabled={save.isPending}>
                {save.isPending ? "Guardando…" : automation ? "Guardar cambios" : "Crear automatización"}
              </Button>
            )}
          </div>
        </div>
      </form>
    </Modal>
  );
}
