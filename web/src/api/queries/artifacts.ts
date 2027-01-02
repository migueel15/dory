import { useQuery } from "@tanstack/react-query";
import type { ArtifactFilter } from "../artifacts";
import { api } from "../client";
import { qk } from "./keys";

export const useArtifacts = (filter: ArtifactFilter, enabled = true) =>
  useQuery({ queryKey: qk.artifacts(filter), queryFn: () => api.artifacts.list(filter), placeholderData: (previous) => previous, enabled });
// usableIn tells the artifacts a thread of a project can use: its own and the general ones.
export const usableIn = (projectId: string | null) => (a: { project_id: string | null }) => !a.project_id || !projectId || a.project_id === projectId;
export const useThreadArtifacts = (thread: string, enabled = true) =>
  useQuery({ queryKey: qk.artifacts("thread", thread), queryFn: () => api.artifacts.ofThread(thread), enabled });
export const useArtifactThreads = (id: string) =>
  useQuery({ queryKey: qk.artifacts("threads", id), queryFn: () => api.artifacts.threads(id) });
export const useArtifact = (id: string) =>
  useQuery({ queryKey: qk.artifact(id), queryFn: () => api.artifacts.get(id) });
export const useArtifactVersions = (id: string, enabled = true) =>
  useQuery({ queryKey: qk.artifacts("versions", id), queryFn: () => api.artifacts.versions(id), enabled });
export const useArtifactDiff = (id: string, opts?: { from?: number; to?: number }, enabled = true) =>
  useQuery({ queryKey: qk.artifacts("diff", `${id}:${opts?.from ?? "prev"}:${opts?.to ?? "latest"}`), queryFn: () => api.artifacts.diff(id, opts), enabled });
