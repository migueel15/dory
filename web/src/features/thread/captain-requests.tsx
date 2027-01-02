import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Check, WarningCircle } from "@phosphor-icons/react";
import { api } from "../../api/client";
import type { CaptainCrewRequest } from "../../api/types.gen";
import { qk } from "../../api/queries/keys";
import { Icon } from "../../components/icon";
import { showToast } from "../../components/notices";
import { Badge, Button, ErrorText, Input } from "../../components/ui";
import { showSideTab } from "./side-panel";

export function CaptainRequests({ captainId, requests }: { captainId: string; requests: CaptainCrewRequest[] }) {
  if (!requests.length) return null;
  return (
    <div className="mx-auto w-full max-w-[55.2rem] space-y-2 px-2 pb-2 sm:px-6 max-sm:max-h-[40dvh] max-sm:overflow-y-auto">
      {requests.map((item) => (
        <CaptainRequestCard key={`${item.thread_id}:${item.request.id}`} captainId={captainId} item={item} />
      ))}
    </div>
  );
}

function CaptainRequestCard({ captainId, item }: { captainId: string; item: CaptainCrewRequest }) {
  const qc = useQueryClient();
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const isSecret = item.request.kind === "secret" && !!item.request.secret;
  const secret = item.request.secret;
  const questions = item.request.questions ?? [];

  const [secretValues, setSecretValues] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<Record<number, string[]>>({});
  const [freeText, setFreeText] = useState<Record<number, string>>({});

  const onSuccess = () => {
    qc.invalidateQueries({ queryKey: qk.threadCaptain(captainId) });
    qc.invalidateQueries({ queryKey: qk.thread(item.thread_id) });
    qc.invalidateQueries({ queryKey: qk.threads() });
    showToast({ title: "Respuesta enviada al hilo" });
  };

  const submitSecret = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api.answerSecret(item.thread_id, item.request.id, { values: secretValues });
      onSuccess();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };

  const declineSecret = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api.answerSecret(item.thread_id, item.request.id, { decline: true });
      onSuccess();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };

  const toggleOption = (qi: number, label: string, multi?: boolean) => {
    setSelected((prev) => {
      const cur = prev[qi] ?? [];
      if (multi) {
        return { ...prev, [qi]: cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label] };
      }
      return { ...prev, [qi]: cur.includes(label) ? [] : [label] };
    });
  };

  const submitQuestions = async () => {
    setBusy(true);
    setErr(null);
    try {
      const answers = questions.map((_, qi) => {
        const picked = selected[qi] ?? [];
        const free = (freeText[qi] ?? "").trim();
        return free ? [...picked, free] : picked;
      });
      await api.answer(item.thread_id, item.request.id, answers);
      onSuccess();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };

  const cancelQuestions = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api.answer(item.thread_id, item.request.id, [], [], true);
      onSuccess();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-xl border border-warning-border bg-white p-3 dark:bg-surface">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Icon icon={WarningCircle} weight="fill" className="size-4 shrink-0 text-warning-text" />
          <span className="truncate text-xs font-medium text-slate-700 dark:text-text-secondary">
            {item.thread_title || "Hilo de tripulación"}
          </span>
        </div>
        <button
          type="button"
          onClick={() => showSideTab(captainId, item.thread_id)}
          className="shrink-0 rounded-md px-2 py-0.5 text-xs text-slate-500 hover:bg-slate-100 hover:text-slate-900 max-sm:min-h-11 dark:text-muted dark:hover:bg-raised dark:hover:text-text"
        >
          Abrir hilo
        </button>
      </div>

      {isSecret && secret ? (
        <div className="space-y-2.5">
          <div>
            <p className="text-sm font-medium text-slate-900 dark:text-text">{secret.label}</p>
            {secret.reason && <p className="text-xs text-slate-500 dark:text-muted">{secret.reason}</p>}
            {secret.url && (
              <a
                href={secret.url}
                target="_blank"
                rel="noreferrer"
                className="text-xs text-accent-text underline"
              >
                {secret.url}
              </a>
            )}
          </div>
          {secret.fields?.length ? (
            <div className="space-y-2">
              {secret.fields.map((f) => (
                <label key={f.name} className="block space-y-1">
                  <span className="text-xs font-medium text-slate-600 dark:text-text-secondary">{f.label}</span>
                  <Input
                    type={f.secret === false ? "text" : "password"}
                    name={f.name}
                    placeholder={f.placeholder}
                    value={secretValues[f.name] ?? ""}
                    onChange={(e) => setSecretValues((prev) => ({ ...prev, [f.name]: e.target.value }))}
                  />
                </label>
              ))}
            </div>
          ) : (
            <Input
              type="password"
              name="value"
              placeholder={secret.placeholder}
              value={secretValues.value ?? ""}
              onChange={(e) => setSecretValues({ value: e.target.value })}
            />
          )}
          <ErrorText error={err} />
          <div className="flex items-center gap-2">
            <Button onClick={() => void submitSecret()} disabled={busy}>Enviar</Button>
            <Button variant="bare" onClick={() => void declineSecret()} disabled={busy}>Rechazar</Button>
          </div>
        </div>
      ) : questions.length > 0 ? (
        <div className="space-y-3">
          {questions.map((q, qi) => (
            <div key={qi} className="space-y-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {q.header && <Badge>{q.header}</Badge>}
                <p className="text-sm font-medium text-slate-900 dark:text-text">{q.question}</p>
              </div>
              {q.options?.length ? (
                <div className="flex flex-wrap gap-1.5">
                  {q.options.map((opt) => {
                    const active = (selected[qi] ?? []).includes(opt.label);
                    return (
                      <button
                        key={opt.label}
                        type="button"
                        onClick={() => toggleOption(qi, opt.label, q.multi_select)}
                        className={`inline-flex h-9 max-sm:min-h-11 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium ${
                          active
                            ? "border-transparent bg-accent-subtle text-accent-text dark:text-white"
                            : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-border dark:bg-surface dark:text-text-secondary dark:hover:bg-raised"
                        }`}
                      >
                        {active && <Icon icon={Check} className="size-3.5 shrink-0" />}
                        <span>{opt.label}</span>
                      </button>
                    );
                  })}
                </div>
              ) : null}
              <Input
                type="text"
                placeholder="Respuesta libre (opcional)"
                value={freeText[qi] ?? ""}
                onChange={(e) => setFreeText((prev) => ({ ...prev, [qi]: e.target.value }))}
              />
            </div>
          ))}
          <ErrorText error={err} />
          <div className="flex items-center gap-2">
            <Button onClick={() => void submitQuestions()} disabled={busy}>Responder</Button>
            <Button variant="bare" onClick={() => void cancelQuestions()} disabled={busy}>Cancelar</Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
