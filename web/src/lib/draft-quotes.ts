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

// editDraftQuote changes what the user says about a quote.
export function editDraftQuote(threadId: string, id: string, reply: string) {
  const current = getThreadDraft(threadId)?.quotes ?? empty;
  saveThreadDraft(threadId, { quotes: current.map((q) => (q.id === id ? { ...q, reply } : q)) });
}

export function useDraftQuotes(threadId: string): DraftQuote[] {
  return useSyncExternalStore(subscribeThreadDrafts, () => getThreadDraft(threadId)?.quotes ?? empty);
}
