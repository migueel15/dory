import { del, get, patch, post, put } from "./http";
import type { Artifact, ArtifactDiff, ArtifactLink, ArtifactSummary, ArtifactVersionSummary, Thread } from "./types.gen";

export type ArtifactFilter = { project_id?: string; scope?: "project" | "general"; kind?: string; q?: string; archived?: boolean };
export type NewArtifact = { kind?: string; title: string; body?: string; project_id?: string | null; thread_id?: string; metadata?: Record<string, unknown> };
export type PdfMetadata = { blob?: string; size?: number; file_name?: string; pages?: number };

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
    versions: (id: string) => get<ArtifactVersionSummary[]>(`/artifacts/${id}/versions`),
    diff: (id: string, opts?: { from?: number; to?: number }) => {
      const p = new URLSearchParams();
      if (opts?.from !== undefined) p.set("from", String(opts.from));
      if (opts?.to !== undefined) p.set("to", String(opts.to));
      return get<ArtifactDiff>(`/artifacts/${id}/versions/diff${p.size ? `?${p}` : ""}`);
    },
    ofThread: (thread: string) => get<ArtifactSummary[]>(`/threads/${thread}/artifacts`),
    link: (thread: string, artifact: string) => post<ArtifactLink>(`/threads/${thread}/artifacts`, { artifact_id: artifact }),
    unlink: (thread: string, artifact: string) => del(`/threads/${thread}/artifacts/${artifact}`),
    uploadPdf: async (file: File): Promise<{ blob: string; size: number }> => {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch("/api/artifacts/pdf/upload", { method: "POST", body: form, credentials: "include" });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(text || `Error subiendo PDF (${res.status})`);
      }
      return res.json() as Promise<{ blob: string; size: number }>;
    },
    pdfUrl: (id: string) => `/api/artifacts/${encodeURIComponent(id)}/pdf`,
    renderUrl: (id: string, theme: "dark" | "light") => `/api/artifacts/${encodeURIComponent(id)}/render?theme=${theme}`,
    dataList: (id: string) => get<string[]>(`/artifacts/${encodeURIComponent(id)}/data`),
    dataGet: (id: string, key: string) => get<{ key: string; value: string | null }>(`/artifacts/${encodeURIComponent(id)}/data/${encodeURIComponent(key)}`),
    dataSet: (id: string, key: string, value: string) => put<{ key: string; value: string }>(`/artifacts/${encodeURIComponent(id)}/data/${encodeURIComponent(key)}`, { value }),
    dataDelete: (id: string, key: string) => del(`/artifacts/${encodeURIComponent(id)}/data/${encodeURIComponent(key)}`),
  },
};
