import { useSyncExternalStore } from "react";

// Dictation on the phone (ADR-049): the Android app transcribes with ML Kit and
// sends each event back through window.__doryDictation. Older apps lack these
// methods, and then the node keeps transcribing.
type DeviceBridge = {
  dictationCheck(): void;
  dictationStart(id: string): void;
  dictationStop(id: string): void;
  dictationCancel(id: string): void;
};

export type DeviceDictationEvent =
  | { id?: string; type: "availability"; available: boolean }
  | { id: string; type: "downloading" | "recording" | "finishing" }
  | { id: string; type: "partial" | "final"; text: string }
  | { id: string; type: "level"; level: number }
  | { id: string; type: "error"; code: string; message?: string };

declare global {
  interface Window {
    __doryCapture?: (data: string) => void;
    DoryAndroid?: Partial<DeviceBridge> & { capture?: () => void; showNodes?: () => void; connectorAuth?: (url: string) => boolean };
    __doryDictation?: (event: DeviceDictationEvent) => void;
  }
}

const bridge = (): DeviceBridge | undefined => {
  const native = window.DoryAndroid;
  return typeof native?.dictationStart === "function" ? (native as DeviceBridge) : undefined;
};

export const deviceDictationName = "el móvil";

let available = false;
let checked = false;
const watchers = new Set<() => void>();
const listeners = new Set<(event: DeviceDictationEvent) => void>();

window.__doryDictation = (event) => {
  if (event.type === "availability") {
    available = event.available;
    watchers.forEach((notify) => notify());
    return;
  }
  listeners.forEach((listener) => listener(event));
};

function subscribe(notify: () => void) {
  watchers.add(notify);
  if (!checked) {
    checked = true;
    bridge()?.dictationCheck();
  }
  return () => { watchers.delete(notify); };
}

/** useDeviceDictation reports whether this phone transcribes the dictation itself. */
export function useDeviceDictation() {
  return useSyncExternalStore(subscribe, () => available && !!bridge());
}

export function onDeviceDictation(listener: (event: DeviceDictationEvent) => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const deviceDictation = {
  start: (id: string) => bridge()?.dictationStart(id),
  stop: (id: string) => bridge()?.dictationStop(id),
  cancel: (id: string) => bridge()?.dictationCancel(id),
};
