// Hooks of the automations and the followed repositories.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { automationsApi } from "../automations";
import { qk } from "./keys";

export const useAutomations = (thread = "") =>
  useQuery({
    queryKey: qk.automations(thread),
    queryFn: () => automationsApi.list(thread).then((r) => r.automations ?? []),
    refetchInterval: 30_000,
  });

export const useAutomationRuns = (id: string) =>
  useQuery({
    queryKey: qk.automationRuns(id),
    queryFn: () => automationsApi.runs(id).then((r) => r.runs ?? []),
    refetchInterval: 15_000,
  });

export const useSignalRepos = () =>
  useQuery({ queryKey: qk.signalRepos(), queryFn: () => automationsApi.repos().then((r) => r.repos ?? []), refetchInterval: 30_000 });

// useAutomationAction runs a call and refreshes what it may have changed.
// gcTime 0: connecting a repository returns a secret that must not be cached.
export function useAutomationAction<V = void, D = unknown>(fn: (v: V) => Promise<D>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    gcTime: 0,
    onSettled: () => {
      for (const queryKey of [qk.automations(), qk.automationRuns(), qk.signalRepos(), qk.relay()]) void qc.invalidateQueries({ queryKey });
    },
  });
}
