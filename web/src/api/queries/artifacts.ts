import { useQuery } from "@tanstack/react-query";
import type { ArtifactFilter } from "../artifacts";
import { api } from "../client";
import { qk } from "./keys";

export const useArtifacts = (filter: ArtifactFilter) =>
  useQuery({ queryKey: qk.artifacts(filter), queryFn: () => api.artifacts.list(filter), placeholderData: (previous) => previous });
export const useThreadArtifacts = (thread: string) =>
  useQuery({ queryKey: qk.artifacts("thread", thread), queryFn: () => api.artifacts.ofThread(thread) });
export const useArtifactThreads = (id: string) =>
  useQuery({ queryKey: qk.artifacts("threads", id), queryFn: () => api.artifacts.threads(id) });
export const useArtifact = (id: string) =>
  useQuery({ queryKey: qk.artifact(id), queryFn: () => api.artifacts.get(id) });
