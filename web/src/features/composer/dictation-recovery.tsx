import type { DictationRecord } from "./dictation-records";
import { clock, stateLabel } from "./dictation-records";
import { dictations } from "./dictation-store";

const action = "rounded-md px-2 py-1 text-xs font-medium hover:bg-amber-100 dark:hover:bg-amber-500/20";

// DictationRecovery shows, next to its box, each dictation that could not end:
// the audio is saved, so it can be tried again.
export function DictationRecovery({ dictation }: { dictation: { unsettled: DictationRecord[]; recover: (record: DictationRecord) => void } }) {
  if (!dictation.unsettled.length) return null;
  return (
    <ul aria-label="Dictados sin terminar" className="mx-2 mb-2 space-y-1">
      {dictation.unsettled.map((record) => (
        <li key={record.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-sm text-amber-950 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-100">
          <span className="min-w-0 flex-1 basis-48">
            Dictado de {clock(record.duration ?? 0)}: {record.error || stateLabel(record)}
          </span>
          <span className="flex items-center gap-1">
            <button type="button" className={action} onClick={() => dictations.recorder(record.id)?.retry(record.id)}>Reintentar</button>
            {record.text?.trim() && <button type="button" className={action} onClick={() => dictation.recover(record)}>Pasar al borrador</button>}
            <button type="button" className={action} onClick={() => dictations.recorder(record.id)?.remove(record.id)}>Descartar</button>
          </span>
        </li>
      ))}
    </ul>
  );
}
