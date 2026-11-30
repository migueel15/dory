import { useSyncExternalStore } from "react";
import type { DraftQuote } from "../features/chat/quote-selection";
import { getThreadDraft, saveThreadDraft, subscribeThreadDrafts } from "./thread-drafts";

// The quotes waiting in each thread's message box: pieces of the chat and
// references to code from its diff. They are stored as part of the thread's
// persisted draft so they survive navigation and reloads.
const empty: DraftQuote[] = [];

export function addDraftQuote(threadId: string, quote: DraftQuote) {
  const current = getThreadDraft(threadId)?.quotes ?? empty;
  saveThreadDraft(threadId, { quotes: [...current, quote] });
}

export function removeDraftQuotes(threadId: string, ids: string[]) {
  if (!ids.length) return;
  const current = getThreadDraft(threadId)?.quotes ?? empty;
  const next = current.filter((q) => !ids.includes(q.id));
  if (next.length !== current.length) saveThreadDraft(threadId, { quotes: next });
}

export function useDraftQuotes(threadId: string): DraftQuote[] {
  return useSyncExternalStore(subscribeThreadDrafts, () => getThreadDraft(threadId)?.quotes ?? empty);
}
