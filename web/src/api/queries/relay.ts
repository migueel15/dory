// Hooks of the personal relay.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { relayApi, type RelayView } from "../relay";
import { qk } from "./keys";

// While the setup runs or the socket connects the view is polled, in case an
// event is missed; otherwise the counters refresh slowly.
export const useRelay = () =>
  useQuery({
    queryKey: qk.relay(),
    queryFn: relayApi.view,
    refetchInterval: (q) => {
      const v = q.state.data as RelayView | undefined;
      const busy = (v?.setup && v.setup.state !== "done" && v.setup.state !== "failed") || v?.status === "connecting";
      return busy ? 2_000 : 15_000;
    },
  });

export const useRelayEvents = (webhook: string) =>
  useQuery({ queryKey: qk.relayEvents(webhook), queryFn: () => relayApi.events(webhook), refetchInterval: 15_000 });

// useRelayAction runs a relay call and refreshes the view and the history.
// gcTime 0: a result that carries a secret must not stay in the cache.
export function useRelayAction<V = void, D = unknown>(fn: (v: V) => Promise<D>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    gcTime: 0,
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: qk.relay() });
      void qc.invalidateQueries({ queryKey: qk.relayEvents() });
    },
  });
}
