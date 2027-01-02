import { get } from "./http";
import type { RefsResponse } from "./types.gen";

export type RefsQuery = { threads?: string[]; artifacts?: string[]; tasks?: string[] };

export const refsApi = {
  refs: (q: RefsQuery, signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (q.threads?.length) params.set("threads", q.threads.join(","));
    if (q.artifacts?.length) params.set("artifacts", q.artifacts.join(","));
    if (q.tasks?.length) params.set("tasks", q.tasks.join(","));
    return get<RefsResponse>(`/refs${params.size ? `?${params}` : ""}`, signal);
  },
};
