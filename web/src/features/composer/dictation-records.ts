// A dictation as the page sees it, whoever records it: the Android app or this
// browser (ADR-063). This module has no DOM or storage, so it is easy to test.

export type DictationDraft = { source: string; start: number; end: number; quotes?: string[] };

// The request that sends the message; body.text is before + speech + after.
// The body names the message or thread, so repeating it never sends it twice.
export type DictationOutbound = { path: string; url: string; body: Record<string, unknown>; before: string; after: string };

export type DictationState = "starting" | "recording" | "paused" | "recorded" | "transcribing" | "sending" | "done" | "sent" | "failed" | "cancelled";

export type DictationRecord = {
  id: string;
  created: number;
  state: DictationState;
  // duration in ms, as of the last change.
  duration?: number;
  text?: string;
  error?: string;
  // target is the box the text belongs to; without it, it only stays in the history.
  target?: string;
  url?: string;
  title?: string;
  draft?: DictationDraft;
  send?: boolean;
  consumed?: boolean;
  // silenced: another app has the microphone.
  silenced?: boolean;
  progress?: number;
  // wait: the phone goes on by itself when the app is on screen or the network is back.
  wait?: "foreground" | "network";
  // volatile: nothing was recorded, only its error matters.
  volatile?: boolean;
};

export const keepMs = 24 * 60 * 60 * 1000;
export const expired = (created: number, now: number) => now - created >= keepMs;

const live: DictationState[] = ["starting", "recording", "paused"];
export const isRecording = (r?: DictationRecord) => !!r && live.includes(r.state);
export const isWorking = (r?: DictationRecord) =>
  !!r && !r.wait && (r.state === "recorded" || r.state === "transcribing" || r.state === "sending");
export const isActive = (r?: DictationRecord) => isRecording(r) || isWorking(r);

export function insertDictation(draft: DictationDraft, spoken: string) {
  const text = spoken.trim();
  if (!text) return { text: draft.source, cursor: draft.start };
  const before = draft.source.slice(0, draft.start);
  const after = draft.source.slice(draft.end);
  const left = before && !/\s$/.test(before) ? " " : "";
  const right = after && !/^[\s.,!?;:)}\]]/.test(after) ? " " : "";
  const inserted = before + left + text;
  return { text: inserted + right + after, cursor: inserted.length };
}

// placeDictation puts the text of a finished dictation in what its box holds
// now: where the cursor was, or at the end when the box changed meanwhile.
export function placeDictation(current: string, record: Pick<DictationRecord, "draft" | "text">) {
  const spoken = record.text ?? "";
  if (record.draft && record.draft.source === current) return insertDictation(record.draft, spoken);
  return insertDictation({ source: current, start: current.length, end: current.length }, spoken);
}

const mark = "\uE000";

// splitMessage renders the message with a mark in the place of the speech and
// returns what goes around it, for whoever sends it once there is text.
export function splitMessage(draft: DictationDraft, render: (text: string) => string) {
  const [before, ...after] = render(insertDictation(draft, mark).text).split(mark);
  return { before, after: after.join("") };
}

export const joinMessage = (outbound: Pick<DictationOutbound, "before" | "after">, spoken: string) =>
  (outbound.before + spoken.trim() + outbound.after).trim();

// pieceEnd cuts long audio in pieces a model takes whole: where the first
// piece ends, at the quietest moment of its last `search` samples.
export function pieceEnd(samples: Int16Array, maximum: number, search: number, frame = 1600) {
  if (samples.length <= maximum) return samples.length;
  let best = maximum, lowest = Infinity;
  for (let start = Math.max(0, maximum - search); start + frame <= maximum; start += frame) {
    let energy = 0;
    for (let i = start; i < start + frame; i++) energy += samples[i] * samples[i];
    if (energy < lowest) { lowest = energy; best = start + frame / 2; }
  }
  return best;
}

export function stateLabel(r: DictationRecord): string {
  if (r.wait === "network") return "Esperando conexión para enviarse";
  if (r.wait === "foreground") return "Pendiente de transcribir";
  switch (r.state) {
    case "starting": return "Preparando";
    case "recording": return r.silenced ? "En espera: otra app usa el micrófono" : "Dictando";
    case "paused": return "En pausa";
    case "recorded": case "transcribing": return r.progress ? `Transcribiendo ${r.progress} %` : "Transcribiendo";
    case "sending": return "Enviando";
    case "sent": return "Enviado";
    case "failed": return "Sin terminar";
    case "cancelled": return "Cancelado";
    default: return "Transcrito";
  }
}

export function clock(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
