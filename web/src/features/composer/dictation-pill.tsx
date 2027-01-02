import { useEffect, useRef } from "react";
import { useRouter } from "@tanstack/react-router";
import { Check, CircleNotch, Pause, Play } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { restoreBrowserDictations } from "./browser-dictation";
import { syncDeviceDictations } from "./device-dictation";
import { isActive, isRecording, stateLabel, type DictationRecord } from "./dictation-records";
import { dictationLevel, dictations, useDictations } from "./dictation-store";
import { DictationMeter, DictationTimer } from "./dictation-ui";
import { createDictationMeter } from "./local-dictation";

declare global {
  interface Window {
    // The Android app opens a page from a notification without reloading.
    __doryOpen?: (path: string) => void;
  }
}

// DictationHost keeps the dictations of the page alive whatever is on screen:
// it recovers the ones left half done and shows the one whose box is not here.
export function DictationHost() {
  const router = useRouter();
  useEffect(() => {
    const offBrowser = restoreBrowserDictations();
    const offDevice = syncDeviceDictations();
    window.__doryOpen = (path) => router.history.push(path);
    return () => { offBrowser(); offDevice(); delete window.__doryOpen; };
  }, [router]);
  const record = useDictations().find((r) => isActive(r) && r.state !== "starting" && !dictations.isClaimed(r));
  return record ? <DictationPill record={record} onOpen={() => { if (record.url) router.history.push(record.url); }} /> : null;
}

const button = "grid size-8 shrink-0 place-items-center rounded-full hover:bg-white/15";

function DictationPill({ record, onOpen }: { record: DictationRecord; onOpen: () => void }) {
  const meter = useRef<HTMLSpanElement>(null);
  const recording = isRecording(record);
  const paused = record.state === "paused";
  useEffect(() => {
    const update = createDictationMeter(meter);
    return dictationLevel.on((samples) => update(samples, performance.now() / 1000));
  }, []);
  const recorder = dictations.recorder(record.id);
  return (
    <div role="status" aria-label="Dictado en marcha"
      className="on-dark fixed left-1/2 top-[calc(4rem_+_var(--safe-top))] z-40 flex max-w-[calc(100vw-1.5rem)] -translate-x-1/2 items-center gap-1 rounded-full bg-slate-900 py-1 pl-1 pr-1.5 text-sm text-white shadow-lg sm:top-[calc(1rem_+_var(--safe-top))] dark:border dark:border-border-strong dark:bg-raised">
      <button type="button" onClick={onOpen} title="Volver al dictado" className="flex h-8 min-w-0 items-center gap-2 rounded-full px-2.5 hover:bg-white/15">
        {recording
          ? <span className={paused || record.silenced ? "opacity-40" : "text-danger-text"}><DictationMeter meter={meter} /></span>
          : <Icon icon={CircleNotch} aria-hidden="true" className="size-4 shrink-0 animate-spin" />}
        {recording && <DictationTimer id={record.id} />}
        <span className="truncate">{recording && !paused && !record.silenced && record.title ? record.title : stateLabel(record)}</span>
      </button>
      {recording && (
        <>
          <button type="button" className={button} aria-label={paused ? "Reanudar dictado" : "Pausar dictado"} title={paused ? "Reanudar" : "Pausar"} onClick={() => recorder?.pause(record.id, !paused)}>
            <Icon icon={paused ? Play : Pause} aria-hidden="true" className="size-4" />
          </button>
          <button type="button" className={button} aria-label="Terminar dictado" title="Terminar y dejar el texto en el borrador" onClick={() => recorder?.finish(record.id)}>
            <Icon icon={Check} aria-hidden="true" className="size-4" />
          </button>
        </>
      )}
    </div>
  );
}
