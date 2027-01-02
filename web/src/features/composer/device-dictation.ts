import { useSyncExternalStore } from "react";
import type { DictationRecord } from "./dictation-records";
import { sendDictation, sendErrors } from "./dictation-send";
import { dictationLevel, dictations, type DictationDetails, type Recorder } from "./dictation-store";

// Android records, chooses where to transcribe (ADR-072), keeps each
// dictation for up to 24 hours and sends each change back
// through window.__doryDictation. Older apps only have the first methods: then
// this page keeps the state, and leaving it loses the dictation as before.
type DeviceBridge = {
  dictationCheck(): void;
  dictationStart(id: string): void;
  dictationStop(id: string): void;
  dictationCancel(id: string): void;
};
type DurableBridge = DeviceBridge & {
  dictationBegin(id: string, details: string): void;
  dictationDetails(id: string, details: string): void;
  dictationSend(id: string): void;
  dictationPause(id: string, paused: boolean): void;
  dictationSync(): void;
  dictationConsume(id: string): void;
  dictationRetry(id: string): void;
  dictationDelete(id: string): void;
};

export type DeviceDictationEvent =
  | { id?: string; type: "availability"; available: boolean }
  | { id?: string; type: "records"; records: DictationRecord[] }
  | { id?: string; type: "record"; record: DictationRecord }
  | { id: string; type: "deleted" | "downloading" | "recording" | "finishing" }
  | { id: string; type: "partial" | "final"; text: string }
  | { id: string; type: "level"; level: number }
  | { id: string; type: "error"; code: string; message?: string };

declare global {
  interface Window {
    __doryCapture?: (data: string) => void;
    DoryAndroid?: Partial<DurableBridge> & { capture?: () => void; showNodes?: () => void; pageTheme?: (dark: boolean) => void; connectorAuth?: (url: string) => boolean; takeFile?: (use: "save" | "share" | "copy") => void };
    __doryDictation?: (event: DeviceDictationEvent) => void;
  }
}

const bridge = (): DeviceBridge | undefined => {
  const native = window.DoryAndroid;
  return typeof native?.dictationStart === "function" ? (native as DeviceBridge) : undefined;
};
const durable = (): DurableBridge | undefined => {
  const native = window.DoryAndroid;
  return typeof native?.dictationBegin === "function" ? (native as DurableBridge) : undefined;
};

export const deviceDictationName = "Dory para Android";

// Do not open the browser microphone while a persistent recorder is
// answering. Older apps can still decline and fall back to the browser.
let available: boolean | undefined;
let checked = false;
const watchers = new Set<() => void>();
const mine = new Set<string>();
// Only for older apps: what the phone does not keep.
const pending = new Map<string, DictationDetails>();

const recorder: Recorder = {
  finish: (id) => bridge()?.dictationStop(id),
  send(id, details) {
    const native = durable();
    if (native) {
      native.dictationDetails(id, JSON.stringify(details));
      native.dictationSend(id);
      return;
    }
    pending.set(id, details);
    change(id, { send: true });
    bridge()?.dictationStop(id);
  },
  cancel: (id) => bridge()?.dictationCancel(id),
  pause: (id, paused) => durable()?.dictationPause(id, paused),
  consume: (id) => durable()?.dictationConsume(id),
  retry: (id) => durable()?.dictationRetry(id),
  remove(id) {
    if (!durable() || dictations.get(id)?.volatile) apply.forget(id);
    else durable()?.dictationDelete(id);
  },
};

const apply = {
  record(record: DictationRecord) { mine.add(record.id); dictations.apply(record, recorder); },
  forget(id: string) { mine.delete(id); pending.delete(id); dictations.forget(id); },
};

function change(id: string, patch: Partial<DictationRecord>) {
  const record = dictations.get(id);
  if (record) apply.record({ ...record, duration: dictations.elapsed(id), ...patch });
}

window.__doryDictation = (event) => {
  switch (event.type) {
    case "availability":
      available = event.available;
      watchers.forEach((notify) => notify());
      return;
    case "records": {
      const kept = new Set(event.records.map((record) => record.id));
      for (const id of [...mine]) if (!kept.has(id) && dictations.get(id)?.state !== "starting") apply.forget(id);
      event.records.forEach(apply.record);
      return;
    }
    case "record": apply.record(event.record); return;
    case "deleted": apply.forget(event.id); return;
    case "level": dictationLevel.emit(event.level); return;
    case "partial": dictations.setPartial(event.id, event.text); return;
    case "error": {
      const record = dictations.get(event.id);
      // Once there is audio, the record itself says how it ended.
      if (!record || (durable() && record.state !== "starting")) return;
      if (event.code === "cancelled") apply.forget(event.id);
      else change(event.id, { state: "failed", volatile: true, error: event.message ?? "Falló el dictado en el móvil." });
      return;
    }
  }
  if (durable()) return;
  if (event.type === "recording") change(event.id, { state: "recording", duration: 0 });
  else if (event.type === "finishing") change(event.id, { state: "transcribing" });
  else if (event.type === "final") void finished(event.id, event.text);
};

async function finished(id: string, text: string) {
  const outbound = dictations.get(id)?.send ? pending.get(id)?.outbound : undefined;
  if (!outbound) { change(id, { state: "done", text }); return; }
  change(id, { state: "sending", text });
  const result = await sendDictation(outbound, text);
  if (result === "sent") change(id, { state: "sent" });
  else change(id, { state: "done", send: false, error: result === "empty" ? undefined : sendErrors[result] });
}

function subscribe(notify: () => void) {
  watchers.add(notify);
  if (!checked) {
    checked = true;
    bridge()?.dictationCheck();
  }
  return () => { watchers.delete(notify); };
}

/** useDeviceDictation reports whether Android owns the recording. */
export function useDeviceDictation() {
  return useSyncExternalStore(subscribe, () => (available ?? !!durable()) && !!bridge());
}

// syncDeviceDictations asks the phone for its dictations: when the page loads
// and when it comes back to the screen, since it may have missed changes.
export function syncDeviceDictations() {
  const sync = () => { if (document.visibilityState === "visible") durable()?.dictationSync(); };
  sync();
  document.addEventListener("visibilitychange", sync);
  return () => document.removeEventListener("visibilitychange", sync);
}

export const deviceDictation = {
  start(id: string, details: DictationDetails) {
    const { outbound: _, ...shown } = details;
    apply.record({ id, created: Date.now(), state: "starting", ...shown });
    const native = durable();
    if (native) native.dictationBegin(id, JSON.stringify(details));
    else bridge()?.dictationStart(id);
  },
  // details keeps what the notification's Enviar would send up to date.
  details: (id: string, details: DictationDetails) => { if (mine.has(id)) durable()?.dictationDetails(id, JSON.stringify(details)); },
};
