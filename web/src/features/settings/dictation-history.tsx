import { useState } from "react";
import { Button } from "../../components/ui";
import { clock, isActive, stateLabel, type DictationRecord } from "../composer/dictation-records";
import { dictations, useDictations } from "../composer/dictation-store";

const time = (created: number) => new Date(created).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

// DictationHistory lists what was dictated on this device in the last 24
// hours, to copy or transcribe again whatever did not reach its place.
export function DictationHistory() {
  const records = useDictations().filter((record) => !record.volatile);
  return (
    <section aria-labelledby="dictation-history-title" className="space-y-3">
      <h2 id="dictation-history-title" className="text-lg font-semibold">Dictados recientes</h2>
      <p className="text-sm text-slate-600 dark:text-muted">Se guardan solo en este dispositivo y se borran a las 24 horas.</p>
      {!records.length && <p className="text-sm text-slate-500 dark:text-muted">No hay dictados en las últimas 24 horas.</p>}
      {!!records.length && (
        <ul aria-label="Dictados recientes" className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white dark:divide-border dark:border-border dark:bg-surface">
          {records.map((record) => <HistoryRow key={record.id} record={record} />)}
        </ul>
      )}
    </section>
  );
}

function HistoryRow({ record }: { record: DictationRecord }) {
  const [copied, setCopied] = useState(false);
  const text = record.text?.trim();
  const recorder = dictations.recorder(record.id);
  const retry = record.state === "failed" || record.state === "cancelled" || !!record.wait;
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <div className="min-w-0 flex-1 basis-60">
        <p className="text-xs text-slate-500 dark:text-muted">
          {[time(record.created), clock(record.duration ?? 0), stateLabel(record), record.title].filter(Boolean).join(" · ")}
        </p>
        {text && <p className="mt-0.5 line-clamp-3 whitespace-pre-wrap break-words text-sm">{text}</p>}
        {record.error && <p className="mt-0.5 text-xs text-red-600 dark:text-red-400">{record.error}</p>}
      </div>
      {!isActive(record) && (
        <div className="flex items-center gap-1.5">
          {text && <Button type="button" variant="ghost" onClick={() => { void navigator.clipboard.writeText(text).then(() => setCopied(true), () => {}); }}>{copied ? "Copiado" : "Copiar"}</Button>}
          {retry && <Button type="button" variant="ghost" onClick={() => recorder?.retry(record.id)}>Reintentar</Button>}
          <Button type="button" variant="ghost" onClick={() => recorder?.remove(record.id)}>Eliminar</Button>
        </div>
      )}
    </li>
  );
}
