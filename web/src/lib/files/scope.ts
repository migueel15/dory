export type FilesScope = { kind: "thread"; id: string } | { kind: "project"; id: string };

export const threadScope = (id: string): FilesScope => ({ kind: "thread", id });
export const projectScope = (id: string): FilesScope => ({ kind: "project", id });
export const scopeKey = (s: FilesScope): string => `${s.kind}:${s.id}`;
export const scopeBase = (s: FilesScope): string =>
  `/${s.kind === "thread" ? "threads" : "projects"}/${encodeURIComponent(s.id)}/fs`;
