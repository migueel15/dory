import { useSyncExternalStore } from "react";
import type { SpeechCatalog } from "../../api/queries/dictation";
import { storage } from "../../lib/storage";
import { events } from "../../lib/store";
import { selectedSpeechModel } from "./speech-selection";
import { modelKey,useInputSettingsSync } from "../settings/input-settings";

export { modelsPath,speechKey,useSpeechModels,type SpeechCatalog,type SpeechModel } from "../../api/queries/dictation";
export { selectedSpeechModel } from "./speech-selection";
export const preferenceKey = modelKey;
export type TranscriptStyle = "clean" | "verbatim";
export const transcriptStyleKey = "dory:dictation-style";

export function getTranscriptStyle(): TranscriptStyle {
  try {
    return storage.get(transcriptStyleKey) === "verbatim" ? "verbatim" : "clean";
  } catch {
    return "clean";
  }
}

export function setTranscriptStyle(style: TranscriptStyle) {
  try {
    storage.set(transcriptStyleKey, style);
    events.dictationModelChanged.emit();
  } catch {}
}


export function subscribe(notify: () => void) {
  const off = events.dictationModelChanged.on(notify);
  window.addEventListener("storage", notify);
  return () => { off(); window.removeEventListener("storage", notify); };
}

// pickSpeechModel is gone on purpose: the chosen model is the only one web and
// desktop use. selectedSpeechModel returns undefined when it is not installed.

const readPreference = () => {
  try { return storage.get(preferenceKey); } catch { return null; }
};

// useSpeechPreference is the model id this browser mirrors from the local node.
export function useSpeechPreference() {
  return useSyncExternalStore(subscribe, readPreference);
}

// useSpeechModel is the model of this node, kept in sync with its settings.
export function useSpeechModel(catalog?: SpeechCatalog) {
  useInputSettingsSync();
  return selectedSpeechModel(catalog, useSpeechPreference());
}
