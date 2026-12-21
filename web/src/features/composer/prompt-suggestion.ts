import { useSyncExternalStore } from "react";

interface SuggestionEntry {
  runId: string;
  text: string;
}

const suggestions = new Map<string, SuggestionEntry>();
const dismissed = new Set<string>();
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function dismissKey(threadId: string, runId: string) {
  return `${threadId}\u0000${runId}`;
}

export function setPromptSuggestion(threadId: string, runId: string, text: string) {
  const trimmed = text.trim();
  if (!trimmed) {
    if (!suggestions.has(threadId)) return;
    suggestions.delete(threadId);
    notify();
    return;
  }
  const prev = suggestions.get(threadId);
  if (prev && prev.runId === runId && prev.text === trimmed) return;
  suggestions.set(threadId, { runId, text: trimmed });
  notify();
}

export function usePromptSuggestion(threadId: string, busy: boolean): {
  suggestion: string | null;
  dismiss: () => void;
} {
  const entry = useSyncExternalStore(
    subscribe,
    () => suggestions.get(threadId),
    () => undefined,
  );
  const visible =
    !busy && entry && entry.text && !dismissed.has(dismissKey(threadId, entry.runId))
      ? entry.text
      : null;
  return {
    suggestion: visible,
    dismiss: () => {
      if (!entry) return;
      dismissed.add(dismissKey(threadId, entry.runId));
      notify();
    },
  };
}
