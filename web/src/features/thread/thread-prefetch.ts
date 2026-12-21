export const PREFETCH_DELAY_MS = 120;

export interface ThreadPrefetchDeps<T = unknown> {
  prefetch: (id: string) => void | Promise<unknown>;
  setTimer?: (fn: () => void, ms: number) => T;
  clearTimer?: (handle: T) => void;
  delayMs?: number;
}

export interface ThreadPrefetcher {
  setActive: (id: string | undefined) => void;
  enter: (id: string, pointerType?: string) => void;
  leave: (id?: string) => void;
  focus: (id: string) => void;
  dispose: () => void;
}

// createThreadPrefetcher debounces hover prefetches across the thread list so
// only one timer is ever pending and quick passes send no requests.
export function createThreadPrefetcher<T = ReturnType<typeof setTimeout>>({
  prefetch,
  setTimer = (fn, ms) => setTimeout(fn, ms) as T,
  clearTimer = (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  delayMs = PREFETCH_DELAY_MS,
}: ThreadPrefetchDeps<T>): ThreadPrefetcher {
  let activeId: string | undefined;
  let pendingId: string | undefined;
  let timer: T | undefined;

  const cancel = (id?: string) => {
    if (timer === undefined) return;
    if (id !== undefined && id !== pendingId) return;
    clearTimer(timer);
    timer = undefined;
    pendingId = undefined;
  };

  const run = (id: string) => {
    try {
      const result = prefetch(id);
      if (result && typeof result.catch === "function") {
        result.catch(() => {});
      }
    } catch {
      // Prefetch failures stay silent.
    }
  };

  return {
    setActive(id) {
      activeId = id;
      if (id !== undefined) cancel(id);
    },
    enter(id, pointerType) {
      if (pointerType === "touch") return;
      if (!id || id === activeId) {
        cancel();
        return;
      }
      cancel();
      pendingId = id;
      timer = setTimer(() => {
        timer = undefined;
        pendingId = undefined;
        if (id !== activeId) run(id);
      }, delayMs);
    },
    leave(id) {
      cancel(id);
    },
    focus(id) {
      cancel();
      if (!id || id === activeId) return;
      run(id);
    },
    dispose() {
      cancel();
    },
  };
}
