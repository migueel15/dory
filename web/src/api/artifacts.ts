import { del, get, patch, post, put } from "./http";
import type { Artifact, ArtifactLink, ArtifactSummary, Thread } from "./types.gen";

export type ArtifactFilter = { project_id?: string; scope?: "project" | "general"; kind?: string; q?: string; archived?: boolean };
export type NewArtifact = { kind?: string; title: string; body?: string; project_id?: string | null; thread_id?: string };

const query = (f: ArtifactFilter) => {
  const p = new URLSearchParams(Object.entries(f).filter(([, v]) => v).map(([k, v]) => [k, String(v)]));
  return p.size ? `?${p}` : "";
};

export const artifactsApi = {
  artifacts: {
    list: (f: ArtifactFilter = {}) => get<ArtifactSummary[]>(`/artifacts${query(f)}`),
    get: (id: string) => get<Artifact>(`/artifacts/${id}`),
    create: (body: NewArtifact) => post<Artifact>("/artifacts", body),
    rename: (id: string, title: string) => patch<Artifact>(`/artifacts/${id}`, { title }),
    save: (id: string, body: string, revision: number) => put<Artifact>(`/artifacts/${id}/body`, { body, revision }),
    archive: (id: string) => del(`/artifacts/${id}`),
    restore: (id: string) => post<Artifact>(`/artifacts/${id}/restore`),
    threads: (id: string) => get<Thread[]>(`/artifacts/${id}/threads`),
    ofThread: (thread: string) => get<ArtifactSummary[]>(`/threads/${thread}/artifacts`),
    link: (thread: string, artifact: string) => post<ArtifactLink>(`/threads/${thread}/artifacts`, { artifact_id: artifact }),
    unlink: (thread: string, artifact: string) => del(`/threads/${thread}/artifacts/${artifact}`),
  },
};
