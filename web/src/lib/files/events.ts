import type { FsEvent } from "../../api/types.gen";
import { filesApi } from "./client";

export type FileEventsCallbacks = {
  onEvent: (ev: FsEvent) => void;
  onFallback?: (active: boolean) => void;
};

/**
 * EventSource client for /api/threads/{id}/fs/events with exponential backoff.
 */
export class FileEventsClient {
  private es: EventSource | null = null;
  private timer: number | null = null;
  private closed = false;
  private delay = 1000;

  constructor(
    private readonly threadId: string,
    private readonly cb: FileEventsCallbacks,
  ) {
    this.connect();
  }

  private connect() {
    if (this.closed) return;
    const url = filesApi.eventsUrl(this.threadId);
    const es = new EventSource(url, { withCredentials: true });
    this.es = es;

    es.addEventListener("hello", () => {
      this.delay = 1000;
      this.cb.onFallback?.(false);
    });

    es.addEventListener("fs", (e: MessageEvent) => {
      try {
        const ev = JSON.parse(e.data) as FsEvent;
        if (ev.type === "overflow") {
          this.cb.onFallback?.(true);
        }
        this.cb.onEvent(ev);
      } catch {
        // ignore malformed frames
      }
    });

    es.onerror = () => {
      es.close();
      if (this.es === es) this.es = null;
      if (this.closed) return;
      this.cb.onFallback?.(true);
      this.timer = window.setTimeout(() => {
        this.timer = null;
        this.connect();
      }, this.delay);
      this.delay = Math.min(this.delay * 2, 15000);
    };
  }

  close() {
    this.closed = true;
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
    this.es?.close();
    this.es = null;
  }
}
