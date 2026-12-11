import type { InputSettings } from "../../api/types.gen.js";

export const emptyInput: InputSettings = { shortcuts: {}, dictation: { model: "" } };

type Chords = InputSettings["shortcuts"];
type Dictation = InputSettings["dictation"];

const isChords = (value: unknown): value is Chords =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isDictation = (value: unknown): value is Dictation =>
  typeof value === "object" && value !== null && typeof (value as { model?: unknown }).model === "string";

// normalizeInput guarantees the shape the interface destructures: shortcuts is
// always an object (never null) and dictation always has a model string. When a
// field is absent, the optional fallback keeps the value already chosen, so an
// optimistic patch never erases the rest of the node's choices.
export function normalizeInput(input: InputSettings | null | undefined, fallback?: InputSettings | null): InputSettings {
  const shortcuts = isChords(input?.shortcuts) ? input!.shortcuts : isChords(fallback?.shortcuts) ? fallback!.shortcuts : {};
  const dictation = isDictation(input?.dictation) ? input!.dictation : isDictation(fallback?.dictation) ? fallback!.dictation : emptyInput.dictation;
  return { shortcuts, dictation: { model: dictation.model } };
}

// normalizeNodeSettings only touches an input that exists: a node that never
// saved its input keeps it absent, which is what the first-use migration reads.
export function normalizeNodeSettings<T extends { input?: InputSettings | null }>(settings: T): T {
  return !settings.input ? settings : { ...settings, input: normalizeInput(settings.input) };
}
