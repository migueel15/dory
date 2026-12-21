import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type Message } from "../../api/client";
import { qk } from "../../api/queries/keys";
import {
  MissingMessageError,
  applyDetailMessages,
  chunkIds,
  covers,
  detailThreadId,
  rememberWhole,
  trimmedIds,
  validateFetchedMessages,
} from "./message-detail-logic";

// Last known whole message per ID so a refetch that brings a trimmed copy back
// does not blank an already-open row while the detail loads.
const wholeCache = new Map<string, Message>();

export function useMessageDetail(messages: Message[], enabled: boolean) {
  const qc = useQueryClient();
  const ids = useMemo(() => trimmedIds(messages), [messages]);
  const threadId = useMemo(() => detailThreadId(messages), [messages]);
  const needFetch = enabled && ids.length > 0 && !!threadId;

  // Record any whole messages seen so they can act as placeholders later.
  for (const m of messages) rememberWhole(wholeCache, m);

  const query = useQuery({
    queryKey: ["thread-messages", threadId, ...ids],
    enabled: needFetch,
    staleTime: Infinity,
    // Ids that are gone stay gone: only a failed request is worth repeating.
    retry: (n, e) => !(e instanceof MissingMessageError) && n < 2,
    queryFn: async () => {
      const chunks = chunkIds(ids);
      const all: Message[] = [];
      for (const chunk of chunks) {
        const part = await api.threadMessages(threadId, chunk);
        all.push(...part);
      }
      const byId = validateFetchedMessages(ids, all);
      for (const msg of byId.values()) rememberWhole(wholeCache, msg);
      return byId;
    },
  });

  const invalidatedRef = useRef<string>("");
  useEffect(() => {
    if (!(query.error instanceof MissingMessageError) || !threadId) return;
    const key = `${threadId}:${ids.join(",")}`;
    if (invalidatedRef.current === key) return;
    invalidatedRef.current = key;
    void qc.invalidateQueries({ queryKey: qk.thread(threadId) });
  }, [query.error, threadId, ids, qc]);

  const resolved = useMemo(
    () => applyDetailMessages(messages, query.data, wholeCache),
    [messages, query.data],
  );

  const loading = needFetch && query.isLoading && !covers(wholeCache, ids);
  const error = needFetch ? query.error : null;

  return { messages: resolved, loading, error, refetch: query.refetch };
}

export function MessageDetail({
  messages,
  enabled,
  children,
}: {
  messages: Message[];
  enabled: boolean;
  children: (resolved: Message[]) => ReactNode;
}) {
  const { messages: resolved, loading, error, refetch } = useMessageDetail(messages, enabled);
  if (loading) {
    return <p className="text-xs text-slate-500 dark:text-muted">Cargando…</p>;
  }
  if (error) {
    return (
      <div className="flex items-center gap-2 text-xs text-red-600 dark:text-red-400">
        <span>{error instanceof Error ? error.message : "No se pudo cargar el detalle."}</span>
        <button
          type="button"
          onClick={() => void refetch()}
          className="rounded border border-red-300 px-1.5 py-0.5 font-medium hover:bg-red-50 dark:border-red-800 dark:hover:bg-red-950/40"
        >
          Reintentar
        </button>
      </div>
    );
  }
  return <>{children(resolved)}</>;
}
