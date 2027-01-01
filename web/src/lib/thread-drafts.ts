import { useSyncExternalStore } from "react";
import type { Attachment } from "../api/client";
import type { DraftQuote } from "../features/chat/quote-selection";
import { readAnswers, type AnswerDrafts } from "../features/chat/answer-drafts";
import type { Tokens } from "../features/composer/token-text";
import { storage, storageKeys } from "./storage";

export const DRAFT_VERSION = 1;
const DRAFT_PREFIX = storageKeys.threadDraft("");

export type ThreadDraft = {
  v: typeof DRAFT_VERSION;
  text: string;
  tokens: Tokens;
  quotes: DraftQuote[];
  files: Attachment[];
  // answers are the half-written ones to the pending questions.
  answers: AnswerDrafts | null;
  updated_at: number;
};

type DraftFields = Pick<ThreadDraft, "text" | "tokens" | "quotes" | "files" | "answers">;

const isEmpty = (d: DraftFields) => !d.text.trim() && d.quotes.length === 0 && d.files.length === 0 && !d.answers;

const readTokens = (raw: unknown): Tokens => (raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Tokens) : {});

function parseDraft(raw: unknown): ThreadDraft | null {
  if (!raw || typeof raw !== "object") return null;
  const d = raw as Partial<ThreadDraft>;
  if (d.v !== DRAFT_VERSION) return null;
  const text = typeof d.text === "string" ? d.text : "";
  const tokens = readTokens(d.tokens);
  const quotes = Array.isArray(d.quotes) ? (d.quotes as DraftQuote[]) : [];
  const files = Array.isArray(d.files) ? (d.files as Attachment[]) : [];
  const updated_at = typeof d.updated_at === "number" && Number.isFinite(d.updated_at) ? d.updated_at : 0;
  const draft: ThreadDraft = { v: DRAFT_VERSION, text, tokens, quotes, files, answers: readAnswers(d.answers), updated_at };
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
    answers: patch.answers !== undefined ? patch.answers : current?.answers ?? null,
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
  // Typing only refreshes the timestamp of a draft that already exists; notifying
  // would re-render the whole thread list on every pause while writing.
  if (!current || current.quotes !== next.quotes) emit();
}

// clearSentMessage empties the message of a draft and keeps its answers.
export function clearSentMessage(threadId: string) {
  saveThreadDraft(threadId, { text: "", tokens: {}, quotes: [], files: [] });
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

// --- New-thread (general composer) draft ---

export type NewThreadMode = "checkout" | "worktree" | "existing";

type SerializedDraftFile = { name: string; mime: string; dataUrl: string };

export type NewThreadDraft = {
  v: typeof DRAFT_VERSION;
  text: string;
  tokens: Tokens;
  files: File[];
  project: string;
  node: string;
  provider: string;
  model: string;
  effort: string;
  mode?: NewThreadMode;
  base: string;
  existing: string;
  plan: boolean;
  updated_at: number;
};

export type NewThreadDraftFields = Omit<NewThreadDraft, "v" | "updated_at">;

const isNewThreadDraftEmpty = (d: Pick<NewThreadDraft, "text" | "files">) => !d.text.trim() && d.files.length === 0;

function dataUrlToFile(item: SerializedDraftFile): File | null {
  try {
    const comma = item.dataUrl.indexOf(",");
    if (comma < 0) return null;
    const bin = atob(item.dataUrl.slice(comma + 1));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new File([bytes], item.name || "archivo", { type: item.mime || "application/octet-stream" });
  } catch {
    return null;
  }
}

const MAX_PERSISTED_FILES_BYTES = 2 * 1024 * 1024;
const fileDataUrlCache = new WeakMap<File, string>();

function readFileAsDataUrl(file: File): Promise<string | null> {
  const cached = fileDataUrlCache.get(file);
  if (cached) return Promise.resolve(cached);
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : null;
      if (result) fileDataUrlCache.set(file, result);
      resolve(result);
    };
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
}

function parseNewThreadDraft(raw: unknown): NewThreadDraft | null {
  if (!raw || typeof raw !== "object") return null;
  const d = raw as Record<string, unknown>;
  if (d.v !== DRAFT_VERSION) return null;
  const text = typeof d.text === "string" ? d.text : "";
  const rawFiles = Array.isArray(d.files) ? (d.files as SerializedDraftFile[]) : [];
  const files = rawFiles.flatMap((f) => {
    if (!f || typeof f !== "object" || typeof f.dataUrl !== "string") return [];
    const file = dataUrlToFile(f);
    if (file) fileDataUrlCache.set(file, f.dataUrl);
    return file ? [file] : [];
  });
  const mode = d.mode === "checkout" || d.mode === "worktree" || d.mode === "existing" ? d.mode : undefined;
  const draft: NewThreadDraft = {
    v: DRAFT_VERSION,
    text,
    tokens: readTokens(d.tokens),
    files,
    project: typeof d.project === "string" ? d.project : "",
    node: typeof d.node === "string" ? d.node : "local",
    provider: typeof d.provider === "string" ? d.provider : "",
    model: typeof d.model === "string" ? d.model : "",
    effort: typeof d.effort === "string" ? d.effort : "",
    mode,
    base: typeof d.base === "string" ? d.base : "",
    existing: typeof d.existing === "string" ? d.existing : "",
    plan: d.plan === true,
    updated_at: typeof d.updated_at === "number" && Number.isFinite(d.updated_at) ? d.updated_at : 0,
  };
  return isNewThreadDraftEmpty(draft) ? null : draft;
}

const newThreadListeners = new Set<() => void>();
const newThreadClearListeners = new Set<() => void>();
const emitNewThread = () => { newThreadListeners.forEach((l) => l()); };

let newThreadDraftCache: NewThreadDraft | null = parseNewThreadDraft(storage.getJSON<unknown>(storageKeys.newThreadDraft, null));
let newThreadPersistSeq = 0;

if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key !== null && e.key !== storageKeys.newThreadDraft) return;
    const prev = newThreadDraftCache;
    newThreadDraftCache = parseNewThreadDraft(storage.getJSON<unknown>(storageKeys.newThreadDraft, null));
    if (prev && !newThreadDraftCache) newThreadClearListeners.forEach((l) => l());
    emitNewThread();
  });
}

function persistNewThreadDraft(draft: NewThreadDraft) {
  const seq = ++newThreadPersistSeq;
  const basePayload = {
    v: draft.v,
    text: draft.text,
    tokens: draft.tokens,
    project: draft.project,
    node: draft.node,
    provider: draft.provider,
    model: draft.model,
    effort: draft.effort,
    mode: draft.mode,
    base: draft.base,
    existing: draft.existing,
    plan: draft.plan,
    updated_at: draft.updated_at,
  };
  // Write immediately with any already-cached file data URLs so pagehide/reload keeps them.
  const immediateFiles: SerializedDraftFile[] = [];
  let immediateBytes = 0;
  let needsAsync = false;
  for (const file of draft.files) {
    const cached = fileDataUrlCache.get(file);
    if (cached) {
      if (immediateBytes + file.size <= MAX_PERSISTED_FILES_BYTES) {
        immediateBytes += file.size;
        immediateFiles.push({ name: file.name, mime: file.type, dataUrl: cached });
      }
    } else if (immediateBytes + file.size <= MAX_PERSISTED_FILES_BYTES) {
      needsAsync = true;
    }
  }
  if (!storage.setJSON(storageKeys.newThreadDraft, { ...basePayload, files: immediateFiles })) {
    storage.setJSON(storageKeys.newThreadDraft, { ...basePayload, files: [] });
  }
  if (!needsAsync) return;
  void Promise.all(draft.files.map(async (file) => ({ file, dataUrl: await readFileAsDataUrl(file) }))).then((results) => {
    if (seq !== newThreadPersistSeq || newThreadDraftCache !== draft) return;
    const serialized: SerializedDraftFile[] = [];
    let totalBytes = 0;
    for (const { file, dataUrl } of results) {
      if (!dataUrl || totalBytes + file.size > MAX_PERSISTED_FILES_BYTES) continue;
      totalBytes += file.size;
      serialized.push({ name: file.name, mime: file.type, dataUrl });
    }
    if (!storage.setJSON(storageKeys.newThreadDraft, { ...basePayload, files: serialized })) {
      storage.setJSON(storageKeys.newThreadDraft, { ...basePayload, files: [] });
    }
  });
}

export function getNewThreadDraft(): NewThreadDraft | null {
  return newThreadDraftCache;
}

export function saveNewThreadDraft(patch: Partial<NewThreadDraftFields>) {
  const current = newThreadDraftCache;
  const next: NewThreadDraft = {
    v: DRAFT_VERSION,
    text: patch.text ?? current?.text ?? "",
    tokens: patch.tokens ?? current?.tokens ?? {},
    files: patch.files ?? current?.files ?? [],
    project: patch.project ?? current?.project ?? "",
    node: patch.node ?? current?.node ?? "local",
    provider: patch.provider ?? current?.provider ?? "",
    model: patch.model ?? current?.model ?? "",
    effort: patch.effort ?? current?.effort ?? "",
    mode: "mode" in patch ? patch.mode : current?.mode,
    base: patch.base ?? current?.base ?? "",
    existing: patch.existing ?? current?.existing ?? "",
    plan: patch.plan ?? current?.plan ?? false,
    updated_at: Date.now(),
  };
  if (isNewThreadDraftEmpty(next)) {
    if (newThreadDraftCache !== null) {
      newThreadDraftCache = null;
      newThreadPersistSeq++;
      storage.remove(storageKeys.newThreadDraft);
      emitNewThread();
    }
    return;
  }
  newThreadDraftCache = next;
  persistNewThreadDraft(next);
  emitNewThread();
}

// joinDraft adds text to a draft without losing what it had.
export const joinDraft = (draft: string, more: string) => (!more ? draft : draft.trim() ? `${draft.trimEnd()}\n\n${more}` : more);

export function clearNewThreadDraft() {
  const had = newThreadDraftCache !== null;
  newThreadDraftCache = null;
  newThreadPersistSeq++;
  storage.remove(storageKeys.newThreadDraft);
  if (had) emitNewThread();
  newThreadClearListeners.forEach((l) => l());
}

export function subscribeNewThreadDraft(listener: () => void) {
  newThreadListeners.add(listener);
  return () => { newThreadListeners.delete(listener); };
}

export function onNewThreadDraftCleared(listener: () => void) {
  newThreadClearListeners.add(listener);
  return () => { newThreadClearListeners.delete(listener); };
}

export function useNewThreadDraft(): NewThreadDraft | null {
  return useSyncExternalStore(subscribeNewThreadDraft, () => newThreadDraftCache);
}
