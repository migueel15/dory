import { apiError, del, get, post, put } from "../../api/http";
import type {
  FsEntry,
  FsFile,
  FsOriginal,
  FsSearchResult,
  FsStatusResult,
} from "../../api/types.gen";

const enc = encodeURIComponent;

export type SearchParams = {
  q: string;
  regex?: boolean;
  caseSensitive?: boolean;
  word?: boolean;
  include?: string;
  ignored?: boolean;
};

export const filesApi = {
  list: (threadId: string, path = "", signal?: AbortSignal) =>
    get<FsEntry[]>(`/threads/${enc(threadId)}/fs/tree?path=${enc(path)}`, signal),

  read: (threadId: string, path: string, signal?: AbortSignal) =>
    get<FsFile>(`/threads/${enc(threadId)}/fs/file?path=${enc(path)}`, signal),

  // pdf brings a PDF of the node of the thread as a file named like it.
  pdf: async (threadId: string, path: string): Promise<File> => {
    const res = await fetch(`/api/threads/${enc(threadId)}/fs/pdf?path=${enc(path)}`, { credentials: "include" });
    if (!res.ok) throw await apiError(res);
    return new File([await res.blob()], path.split("/").pop() || "documento.pdf", { type: "application/pdf" });
  },

  write: (threadId: string, path: string, content: string, expectedVersion: string) =>
    put<FsFile>(`/threads/${enc(threadId)}/fs/file`, {
      path,
      content,
      expected_version: expectedVersion,
    }),

  create: (threadId: string, path: string, kind: "file" | "dir") =>
    post<FsEntry>(`/threads/${enc(threadId)}/fs/entries`, { path, kind }),

  move: (threadId: string, from: string, to: string) =>
    post<FsEntry>(`/threads/${enc(threadId)}/fs/move`, { from, to }),

  remove: (threadId: string, path: string) =>
    del<void>(`/threads/${enc(threadId)}/fs/entries?path=${enc(path)}`),

  status: (threadId: string, signal?: AbortSignal) =>
    get<FsStatusResult>(`/threads/${enc(threadId)}/fs/status`, signal),

  original: (threadId: string, path: string, base?: string, signal?: AbortSignal) =>
    get<FsOriginal>(
      `/threads/${enc(threadId)}/fs/original?path=${enc(path)}${base ? `&base=${enc(base)}` : ""}`,
      signal,
    ),

  search: (threadId: string, params: SearchParams, signal?: AbortSignal) => {
    const qs = new URLSearchParams({ q: params.q });
    if (params.regex) qs.set("regex", "1");
    if (params.caseSensitive) qs.set("case", "1");
    if (params.word) qs.set("word", "1");
    if (params.include) qs.set("include", params.include);
    if (params.ignored) qs.set("ignored", "1");
    return get<FsSearchResult>(`/threads/${enc(threadId)}/fs/search?${qs.toString()}`, signal);
  },

  eventsUrl: (threadId: string) => `/api/threads/${enc(threadId)}/fs/events`,
};
