import { useMemo } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api } from "../client";
import { useThreadArtifacts } from "./artifacts";
import { useBoard } from "./hooks";
import { qk } from "./keys";
import { useThreadsAttention } from "./threads";
import {
  collectDoryRefs,
  EMPTY_DORY_REFS,
  missingDoryRefs,
  type DoryRefsIndex,
  type DoryTaskInfo,
} from "../../lib/dory-refs";

const batchSize = 100;

const chunks = (ids: string[]): string[][] => {
  const out: string[][] = [];
  for (let i = 0; i < ids.length; i += batchSize) out.push(ids.slice(i, i + batchSize));
  return out;
};

// resolveMissing asks GET /api/refs once per batch of up to 100 ids per type.
// Normal chats have one request at most; larger sets still stay batched.
async function resolveMissing(q: { threads: string[]; artifacts: string[]; tasks: string[] }, signal: AbortSignal) {
  const t = chunks(q.threads);
  const a = chunks(q.artifacts);
  const k = chunks(q.tasks);
  const out = { threads: [], artifacts: [], tasks: [] } as Awaited<ReturnType<typeof api.refs>>;
  for (let i = 0; i < Math.max(t.length, a.length, k.length, 1); i++) {
    const res = await api.refs({ threads: t[i] ?? [], artifacts: a[i] ?? [], tasks: k[i] ?? [] }, signal);
    out.threads.push(...res.threads);
    out.artifacts.push(...res.artifacts);
    out.tasks.push(...res.tasks);
  }
  return out;
}

// useDoryRefs resolves the entities referenced in the chat without N+1
// requests: local thread, artifact and task caches come first, and only the
// missing dory:// ids travel together to GET /api/refs.
export function useDoryRefs(threadId: string | undefined, texts: readonly string[] = []): DoryRefsIndex {
  const refs = useMemo(() => collectDoryRefs(texts), [texts]);
  const threads = useThreadsAttention({ staleTime: 60_000, retry: false }).data;
  const artifacts = useThreadArtifacts(threadId ?? "", !!threadId).data;
  const board = useBoard("", { enabled: false, staleTime: Infinity }).data;

  const base = useMemo<DoryRefsIndex>(() => ({
    threads: new Map((threads ?? []).map((t) => [t.id, {
      id: t.id, title: t.title, status: t.status, archived: !!t.archived_at, side_of: t.side_of, parent_id: t.parent_id,
    }])),
    artifacts: new Map((artifacts ?? []).map((a) => [a.id, {
      id: a.id, title: a.title, kind: a.kind, archived: !!a.archived_at,
    }])),
    tasks: new Map<string, DoryTaskInfo>((board?.cards ?? []).map((c) => [c.id, {
      id: c.id, title: c.title, stage: c.stage, column: c.column, archived: !!c.archived_at,
    }])),
  }), [threads, artifacts, board]);

  const missing = useMemo(() => missingDoryRefs(refs, {
    threads: new Set(base.threads.keys()),
    artifacts: new Set(base.artifacts.keys()),
    tasks: new Set(base.tasks.keys()),
  }), [refs, base]);
  const needed = missing.threads.length + missing.artifacts.length + missing.tasks.length > 0;
  const batch = useQuery({
    queryKey: qk.refs(missing.threads, missing.artifacts, missing.tasks),
    queryFn: ({ signal }) => resolveMissing(missing, signal),
    enabled: needed,
    staleTime: 30_000,
    retry: false,
    placeholderData: keepPreviousData,
  });

  return useMemo(() => {
    if (!batch.data) return base;
    const allThreads = new Map(base.threads);
    for (const t of batch.data.threads) {
      allThreads.set(t.id, {
        id: t.id, title: t.title, status: t.status, archived: t.archived, side_of: t.side_of, parent_id: t.parent_id,
      });
    }
    const allArtifacts = new Map(base.artifacts);
    for (const a of batch.data.artifacts) {
      allArtifacts.set(a.id, { id: a.id, title: a.title, kind: a.kind, archived: a.archived });
    }
    const allTasks = new Map(base.tasks);
    for (const t of batch.data.tasks) {
      allTasks.set(t.id, { id: t.id, title: t.title, stage: t.stage, archived: t.archived });
    }
    return { threads: allThreads, artifacts: allArtifacts, tasks: allTasks };
  }, [base, batch.data]);
}

export { EMPTY_DORY_REFS };
