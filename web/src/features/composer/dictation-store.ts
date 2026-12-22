import { useSyncExternalStore } from "react";
import { createEmitter, events } from "../../lib/store";
import { clearNewThreadDraft, getNewThreadDraft, getThreadDraft, saveNewThreadDraft, saveThreadDraft } from "../../lib/thread-drafts";
import { expired, isRecording, isWorking, placeDictation, type DictationOutbound, type DictationRecord } from "./dictation-records";
import { playDictationSound } from "./dictation-sound";

// Every dictation of the last 24 hours, whoever records it. They belong to the
// page, not to a box: a box shows the one of its target while it is mounted,
// and a finished text whose box is gone goes to its saved draft (ADR-063).

export type DictationDetails = Pick<DictationRecord, "target" | "url" | "title" | "draft"> & { outbound?: DictationOutbound };

export type Recorder = {
  finish: (id: string) => void;
  send: (id: string, details: DictationDetails) => void;
  cancel: (id: string) => void;
  pause: (id: string, paused: boolean) => void;
  consume: (id: string) => void;
  retry: (id: string) => void;
  remove: (id: string) => void;
};

type Entry = { record: DictationRecord; recorder: Recorder; partial: string; at: number };

const entries = new Map<string, Entry>();
const claims = new Map<string, (record: DictationRecord) => void>();
const changed = createEmitter();
export const dictationLevel = createEmitter<Float32Array | number>();

let snapshot: DictationRecord[] = [];

function notify() {
  snapshot = [...entries.values()].map((entry) => entry.record).sort((a, b) => b.created - a.created);
  changed.emit();
  events.dictationActivityChanged.emit();
}

const claimOf = (record: DictationRecord) => claims.get(record.id) ?? (record.target ? claims.get(record.target) : undefined);

export const threadTarget = (id: string) => `thread:${id}`;
export const homeTarget = "home";

// placeInDraft leaves a finished dictation in the saved draft of a box that is
// not on screen; a sent one takes away the draft it was part of.
function placeInDraft(record: DictationRecord) {
  const sent = record.state === "sent";
  const thread = record.target?.startsWith("thread:") ? record.target.slice("thread:".length) : undefined;
  if (thread) {
    const draft = getThreadDraft(thread);
    if (!sent) saveThreadDraft(thread, { text: placeDictation(draft?.text ?? "", record).text });
    else if (draft && draft.text === (record.draft?.source ?? "")) {
      saveThreadDraft(thread, { text: "", tokens: {}, files: [], quotes: draft.quotes.filter((quote) => !record.draft?.quotes?.includes(quote.id)) });
    }
  } else if (record.target === homeTarget) {
    const draft = getNewThreadDraft();
    if (!sent) saveNewThreadDraft({ text: placeDictation(draft?.text ?? "", record).text });
    else if (draft && draft.text === (record.draft?.source ?? "")) clearNewThreadDraft();
  }
}

function settle(entry: Entry) {
  const { record, recorder } = entry;
  if (record.consumed || record.volatile || (record.state !== "done" && record.state !== "sent")) return;
  const claim = claimOf(record);
  if (!claim && !record.target) return; // only the history has it
  entry.record = { ...record, consumed: true };
  if (claim) claim(entry.record);
  else if (record.state === "sent" || record.text?.trim()) placeInDraft(record);
  recorder.consume(record.id);
}

export const dictations = {
  get: (id: string) => entries.get(id)?.record,
  partial: (id: string) => entries.get(id)?.partial ?? "",
  list: () => snapshot,
  recorder: (id: string) => entries.get(id)?.recorder,

  apply(record: DictationRecord, recorder: Recorder) {
    if (expired(record.created, Date.now()) && !isRecording(record)) { dictations.forget(record.id); return; }
    const previous = entries.get(record.id);
    // The answer to consume may arrive after an older state.
    const consumed = record.consumed || previous?.record.consumed;
    const entry: Entry = { record: consumed ? { ...record, consumed } : record, recorder, partial: previous?.partial ?? "", at: performance.now() };
    entries.set(record.id, entry);
    if (previous?.record.state === "starting" && record.state === "recording") void playDictationSound("start");
    if (previous && previous.record.state !== "starting" && isRecording(previous.record) && !isRecording(record)) void playDictationSound("stop");
    settle(entry);
    notify();
  },

  setPartial(id: string, partial: string) {
    const entry = entries.get(id);
    if (!entry || entry.partial === partial) return;
    entry.partial = partial;
    changed.emit();
  },

  forget(id: string) {
    if (entries.delete(id)) notify();
  },

  // elapsed is how long it has been recording, also between two updates.
  elapsed(id: string) {
    const entry = entries.get(id);
    if (!entry) return 0;
    const running = entry.record.state === "recording" && !entry.record.silenced;
    return (entry.record.duration ?? 0) + (running ? performance.now() - entry.at : 0);
  },

  // claim makes a mounted box receive the text of its target or of one dictation.
  claim(key: string, receive: (record: DictationRecord) => void) {
    claims.set(key, receive);
    for (const entry of entries.values()) if (entry.record.id === key || entry.record.target === key) settle(entry);
    notify();
    return () => {
      if (claims.get(key) !== receive) return;
      claims.delete(key);
      notify();
    };
  },

  isClaimed: (record: DictationRecord) => !!claimOf(record),
  recording: () => snapshot.find(isRecording),
  // busy also covers the text a box on screen is still waiting for.
  busy: () => snapshot.some((record) => isRecording(record) || (isWorking(record) && !!claimOf(record))),
};

export const subscribeDictations = (listener: () => void) => changed.on(listener);

export const useDictations = () => useSyncExternalStore(subscribeDictations, dictations.list);

// useDictationPartial is the live text of a dictation.
export const useDictationPartial = (id?: string) => useSyncExternalStore(subscribeDictations, () => (id ? dictations.partial(id) : ""));
