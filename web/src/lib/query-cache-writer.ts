import type { PersistedClient } from "@tanstack/react-query-persist-client";

export interface CacheStorage {
  put: (value: string, isCurrent: () => boolean) => Promise<boolean>;
  delete: () => Promise<void>;
}

export interface CacheWriterOptions {
  storage: CacheStorage;
  intervalMs?: number;
}

export function clientSignature(c: PersistedClient): string {
  const queries = c.clientState.queries;
  const parts = new Array<string>(queries.length);
  for (let i = 0; i < queries.length; i++) {
    const q = queries[i];
    parts[i] = `${q.queryHash}:${q.state.dataUpdatedAt}`;
  }
  parts.sort();
  return `${c.buster}\0${parts.join("\0")}`;
}

export function createCacheWriter({ storage, intervalMs = 10_000 }: CacheWriterOptions) {
  let pending: { client: PersistedClient; sig: string } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let writtenSig: string | undefined;
  let generation = 0;
  let chain: Promise<unknown> = Promise.resolve();

  const enqueue = <T>(op: () => Promise<T>): Promise<T> => {
    const next = chain.then(op, op);
    chain = next.then(() => {}, () => {});
    return next;
  };

  const cancelTimer = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  const write = () => {
    cancelTimer();
    const item = pending;
    pending = undefined;
    if (!item) return Promise.resolve();
    const gen = generation;
    return enqueue(async () => {
      if (gen !== generation) return;
      try {
        const wrote = await storage.put(JSON.stringify(item.client), () => gen === generation);
        if (wrote && gen === generation) writtenSig = item.sig;
      } catch {
        // Keep writtenSig unchanged so the next event retries.
      }
    });
  };

  const persistClient = (c: PersistedClient) => {
    const sig = clientSignature(c);
    if (sig === writtenSig) {
      cancelTimer();
      pending = undefined;
      return;
    }
    pending = { client: c, sig };
    timer ??= setTimeout(() => { void write(); }, intervalMs);
  };

  const flush = () => {
    if (!pending) return Promise.resolve();
    return write();
  };

  const removeClient = () => {
    generation++;
    cancelTimer();
    pending = undefined;
    writtenSig = undefined;
    return enqueue(() => storage.delete()).then(() => {}, () => {});
  };

  return { persistClient, flush, removeClient };
}
