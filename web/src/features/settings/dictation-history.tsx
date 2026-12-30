import { useState } from "react";
import { ArrowCounterClockwise, Check, Copy, Trash } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { copyText, iconButton, Notice, SettingGroup } from "../../components/ui";
import { clock, isActive, stateLabel, type DictationRecord } from "../composer/dictation-records";
import { dictations, useDictations } from "../composer/dictation-store";

const time = (created: number) => new Date(created).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

// DictationHistory lists what was dictated on this device in the last 24
// hours, to copy or transcribe again whatever did not reach its place.
export function DictationHistory() {
  const records = useDictations().filter((record) => !record.volatile);
  const subtitle = <span className="text-xs text-slate-500 dark:text-muted">Últimas 24 horas</span>;

  if (!records.length) {
    return (
      <section aria-labelledby="dictation-history-title" className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h2 id="dictation-history-title" className="text-base font-semibold text-slate-900 dark:text-text">Dictados recientes</h2>
          {subtitle}
        </div>
        <Notice>No hay dictados en las últimas 24 horas.</Notice>
      </section>
    );
  }

  return (
    <SettingGroup title="Dictados recientes" action={subtitle}>
      {records.map((record) => <HistoryRow key={record.id} record={record} />)}
    </SettingGroup>
  );
}

function HistoryRow({ record }: { record: DictationRecord }) {
  const [copied, setCopied] = useState(false);
  const text = record.text?.trim();
  const recorder = dictations.recorder(record.id);
  const retry = record.state === "failed" || record.state === "cancelled" || !!record.wait;
  return (
    <div className="flex items-start justify-between gap-3 px-4 py-3">
      <div className="min-w-0 flex-1">
        <p className="text-xs text-slate-500 dark:text-muted">
          {[time(record.created), clock(record.duration ?? 0), stateLabel(record), record.title].filter(Boolean).join(" · ")}
        </p>
        {text && <p className="mt-0.5 line-clamp-3 whitespace-pre-wrap break-words text-sm text-slate-900 dark:text-text">{text}</p>}
        {record.error && <p className="mt-0.5 text-xs text-danger-text">{record.error}</p>}
      </div>
      {!isActive(record) && (
        <div className="flex shrink-0 items-center gap-1">
          {text && (
            <button
              type="button"
              className={iconButton}
              title={copied ? "Copiado" : "Copiar"}
              aria-label={copied ? "Copiado" : "Copiar texto"}
              onClick={() => { void copyText(text).then((ok) => { if (ok) setCopied(true); }); }}
            >
              <Icon icon={copied ? Check : Copy} className="size-4" aria-hidden="true" />
            </button>
          )}
          {retry && (
            <button
              type="button"
              className={iconButton}
              title="Reintentar"
              aria-label="Reintentar dictado"
              onClick={() => recorder?.retry(record.id)}
            >
              <Icon icon={ArrowCounterClockwise} className="size-4" aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            className={iconButton}
            title="Eliminar"
            aria-label="Eliminar dictado"
            onClick={() => recorder?.remove(record.id)}
          >
            <Icon icon={Trash} className="size-4" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
