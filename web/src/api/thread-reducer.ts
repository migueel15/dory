// Pure reducer of the thread view: folds the events of the thread stream into
// the cached view. No React, no cache: the same input gives the same view.
import type { Message, Queued, ThreadView, TurnModel } from "./types.gen.js";

export type ThreadEvent = { thread_id: string; seq?: number; type: string; item_id?: string; payload?: Record<string, unknown> };

// needsRefetch says whether an event changes more than the view carries
// (requests, settings, rewinds): the view is fetched again after folding it.
export function needsRefetch(e: ThreadEvent): boolean {
  const p = e.payload ?? {};
  switch (e.type) {
    case "marker": return p.kind === "rewind";
    case "settings.reported": return !p.last_turn_model;
    case "request.opened":
    case "request.resolved": return true;
    default: return false;
  }
}

function messageIndex(messages: Message[], id: string): number {
  const last = messages.length - 1;
  if (last >= 0 && messages[last].id === id) return last;
  return messages.findIndex((m) => m.id === id);
}

function putMessage(messages: Message[], index: number, message: Message): Message[] {
  const next = messages.slice();
  next[index < 0 ? next.length : index] = message;
  return next;
}

// reduceEvent folds one durable event (numbered) into the view. Items are
// upserted by id, so replaying an event is harmless; an event at or before
// the view's seq is ignored.
export function reduceEvent(v: ThreadView, e: ThreadEvent): ThreadView {
  if (e.seq && e.seq <= v.seq) return v;
  const next = { ...v };
  const p = (e.payload ?? {}) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  switch (e.type) {
    case "item.started":
    case "item.completed":
    case "marker": {
      if (e.type === "marker" && p.kind === "rewind") break;
      if (!p.id) break;
      const msg = p as unknown as Message;
      const i = messageIndex(v.messages, msg.id);
      next.messages = putMessage(v.messages, i, msg);
      break;
    }
    case "state.changed":
      next.status = p.status as ThreadView["status"];
      next.running = p.status === "working";
      break;
    case "queue.changed":
      next.queue = (p.queue as Queued[] | undefined) ?? [];
      break;
    case "settings.reported":
      if (p.last_turn_model) next.last_turn_model = p.last_turn_model as TurnModel;
      break;
  }
  if (e.seq && e.seq > next.seq) next.seq = e.seq;
  return next;
}

type DeltaPayload = { id: string; role: string; run_id?: string; created_at?: string; text: string; replace?: boolean; end?: number };

// deltaStart is where the fragment's text begins in the whole text, from end
// (its length after the fragment); undefined for an older server.
function deltaStart(p: DeltaPayload): number | undefined {
  if (p.replace) return 0;
  return p.end === undefined ? undefined : p.end - p.text.length;
}

// reduceDelta appends a fragment to the item being written, creating it when
// the client has not seen it yet. Fragments carry no seq: they never move it,
// but end says how long the whole text is after them. A fragment the view
// already holds (sent again on reconnecting) is skipped, and one after a gap
// is left out: the hook reconnects and gets the whole text (see deltaGap).
export function reduceDelta(v: ThreadView, e: ThreadEvent): ThreadView {
  return reduceDeltaWithGap(v, e).view;
}

function locateDelta(v: ThreadView, e: ThreadEvent) {
  const p = (e.payload ?? {}) as DeltaPayload;
  const start = deltaStart(p);
  const i = messageIndex(v.messages, p.id);
  const gap = start !== undefined && start !== 0 && (v.messages[i]?.text.length ?? 0) < start;
  return { p, start, i, gap };
}

export function reduceDeltaWithGap(v: ThreadView, e: ThreadEvent): { view: ThreadView; gap: boolean } {
  const { p, start, i, gap } = locateDelta(v, e);
  if (gap) return { view: v, gap };
  if (i < 0) {
    const msg = { id: p.id, thread_id: v.id, run_id: p.run_id, role: p.role, text: p.text, streaming: true, created_at: p.created_at ?? "" } as Message;
    return { view: { ...v, messages: putMessage(v.messages, i, msg) }, gap };
  }
  const cur = v.messages[i];
  if (start !== undefined && !p.replace && cur.text.length >= p.end!) return { view: v, gap };
  const text = p.replace ? p.text : start === undefined ? cur.text + p.text : cur.text.slice(0, start) + p.text;
  const messages = putMessage(v.messages, i, { ...cur, text, streaming: true });
  return { view: { ...v, messages }, gap };
}

// deltaGap says that text before this fragment is missing from the view: the
// stream lost fragments, or a fetch brought the text the node last stored,
// which lags behind the live one.
export function deltaGap(v: ThreadView, e: ThreadEvent): boolean {
  return locateDelta(v, e).gap;
}

// reduceThread is the entry point: durable events and deltas, by event type.
export function reduceThread(v: ThreadView, e: ThreadEvent, kind: "thread" | "delta" = "thread"): ThreadView {
  return kind === "delta" ? reduceDelta(v, e) : reduceEvent(v, e);
}
