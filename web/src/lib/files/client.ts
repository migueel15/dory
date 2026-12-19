import { del, get, post, put } from "../../api/http";
import type {
  FsEntry,
  FsFile,
  FsOriginal,
  FsSearchResult,
  FsStatusResult,
} from "../../api/types.gen";
import type { FilesScope } from "./scope";
import { scopeBase } from "./scope";

const enc = encodeURIComponent;

export type SearchParams = {
  q: string;
  regex?: boolean;
  caseSensitive?: boolean;
  word?: boolean;
  include?: string;
  ignored?: boolean;
};

export function makeFilesClient(scope: FilesScope) {
  const base = scopeBase(scope);
  return {
    list: (path = "", signal?: AbortSignal) =>
      get<FsEntry[]>(`${base}/tree?path=${enc(path)}`, signal),

    read: (path: string, signal?: AbortSignal) =>
      get<FsFile>(`${base}/file?path=${enc(path)}`, signal),

    write: (path: string, content: string, expectedVersion: string) =>
      put<FsFile>(`${base}/file`, {
        path,
        content,
        expected_version: expectedVersion,
      }),

    create: (path: string, kind: "file" | "dir") =>
      post<FsEntry>(`${base}/entries`, { path, kind }),

    move: (from: string, to: string) =>
      post<FsEntry>(`${base}/move`, { from, to }),

    remove: (path: string) =>
      del<void>(`${base}/entries?path=${enc(path)}`),

    status: (signal?: AbortSignal) =>
      get<FsStatusResult>(`${base}/status`, signal),

    original: (path: string, originalBase?: string, signal?: AbortSignal) =>
      get<FsOriginal>(
        `${base}/original?path=${enc(path)}${originalBase ? `&base=${enc(originalBase)}` : ""}`,
        signal,
      ),

    search: (params: SearchParams, signal?: AbortSignal) => {
      const qs = new URLSearchParams({ q: params.q });
      if (params.regex) qs.set("regex", "1");
      if (params.caseSensitive) qs.set("case", "1");
      if (params.word) qs.set("word", "1");
      if (params.include) qs.set("include", params.include);
      if (params.ignored) qs.set("ignored", "1");
      return get<FsSearchResult>(`${base}/search?${qs.toString()}`, signal);
    },

    eventsUrl: `/api${base}/events`,
  };
}

export type FilesClient = ReturnType<typeof makeFilesClient>;
