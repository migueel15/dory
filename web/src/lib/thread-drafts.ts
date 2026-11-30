import { useSyncExternalStore } from "react";
import type { Attachment } from "../api/client";
import type { DraftQuote } from "../features/chat/quote-selection";
import type { Tokens } from "../features/composer/composer-tokens";
import { storage, storageKeys } from "./storage";

export const DRAFT_VERSION = 1;
const DRAFT_PREFIX = storageKeys.threadDraft("");

export type ThreadDraft = {
  v: typeof DRAFT_VERSION;
  text: string;
  tokens: Tokens;
  quotes: DraftQuote[];
  files: Attachment[];
  updated_at: number;
};

type DraftFields = Pick<ThreadDraft, "text" | "tokens" | "quotes" | "files">;

const isEmpty = (d: DraftFields) => !d.text.trim() && d.quotes.length === 0 && d.files.length === 0;

function parseDraft(raw: unknown): ThreadDraft | null {
  if (!raw || typeof raw !== "object") return null;
  const d = raw as Partial<ThreadDraft>;
  if (d.v !== DRAFT_VERSION) return null;
  const text = typeof d.text === "string" ? d.text : "";
  const tokens = d.tokens && typeof d.tokens === "object" && !Array.isArray(d.tokens) ? (d.tokens as Tokens) : {};
  const quotes = Array.isArray(d.quotes) ? (d.quotes as DraftQuote[]) : [];
  const files = Array.isArray(d.files) ? (d.files as Attachment[]) : [];
  const updated_at = typeof d.updated_at === "number" && Number.isFinite(d.updated_at) ? d.updated_at : 0;
  const draft: ThreadDraft = { v: DRAFT_VERSION, text, tokens, quotes, files, updated_at };
  return isEmpty(draft) ? null : draft;
}

const listeners = new Set<() => void>();
const clearListeners = new Set<(threadId: string) => void>();
const emit = () => { listeners.forEach((l) => l()); };

// In-memory cache of drafts and index (threadId -> updated_at) for useSyncExternalStore.
const cache = new Map<string, ThreadDraft>();
let indexSnapshot: ReadonlyMap<string, number> = new Map();

function loadAllFromStorage() {
  cache.clear();
  const nextIndex = new Map<string, number>();
  for (const key of storage.keys(DRAFT_PREFIX)) {
    const threadId = key.slice(DRAFT_PREFIX.length);
    if (!threadId) continue;
    const parsed = parseDraft(storage.getJSON<unknown>(key, null));
    if (parsed) {
      cache.set(threadId, parsed);
      nextIndex.set(threadId, parsed.updated_at);
    } else {
      storage.remove(key);
    }
  }
  indexSnapshot = nextIndex;
}

loadAllFromStorage();

function rebuildIndex() {
  const next = new Map<string, number>();
  for (const [id, d] of cache) next.set(id, d.updated_at);
  indexSnapshot = next;
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key !== null && !e.key.startsWith(DRAFT_PREFIX)) return;
    if (e.key === null) {
      loadAllFromStorage();
      emit();
      return;
    }
    const threadId = e.key.slice(DRAFT_PREFIX.length);
    if (!threadId) return;
    const parsed = parseDraft(storage.getJSON<unknown>(e.key, null));
    if (parsed) {
      cache.set(threadId, parsed);
    } else {
      const had = cache.delete(threadId);
      if (had) clearListeners.forEach((l) => l(threadId));
    }
    rebuildIndex();
    emit();
  });
}

export function getThreadDraft(threadId: string): ThreadDraft | null {
  return cache.get(threadId) ?? null;
}

export function saveThreadDraft(threadId: string, patch: Partial<DraftFields>) {
  const current = cache.get(threadId);
  const next: ThreadDraft = {
    v: DRAFT_VERSION,
    text: patch.text ?? current?.text ?? "",
    tokens: patch.tokens ?? current?.tokens ?? {},
    quotes: patch.quotes ?? current?.quotes ?? [],
    files: patch.files ?? current?.files ?? [],
    updated_at: Date.now(),
  };
  if (isEmpty(next)) {
    if (cache.delete(threadId)) {
      storage.remove(storageKeys.threadDraft(threadId));
      rebuildIndex();
      emit();
    }
    return;
  }
  cache.set(threadId, next);
  storage.setJSON(storageKeys.threadDraft(threadId), next);
  rebuildIndex();
  emit();
}

export function clearThreadDraft(threadId: string) {
  const had = cache.delete(threadId);
  storage.remove(storageKeys.threadDraft(threadId));
  if (had) {
    rebuildIndex();
    emit();
  }
  clearListeners.forEach((l) => l(threadId));
}

export function subscribeThreadDrafts(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function onThreadDraftCleared(listener: (threadId: string) => void) {
  clearListeners.add(listener);
  return () => { clearListeners.delete(listener); };
}

export function useThreadDrafts(): ReadonlyMap<string, number> {
  return useSyncExternalStore(subscribeThreadDrafts, () => indexSnapshot);
}
