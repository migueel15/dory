import { useMemo } from "react";
import { useMesh, useNode } from "../../api/queries/hooks";

export type Environment = { id: string; name: string; icon?: string; os?: string; state: string };

// useEnvironments lists this node and its peers, to name them in a message.
export function useEnvironments(): Environment[] {
  const node = useNode({ staleTime: 60_000 }).data?.node;
  const peers = useMesh({ staleTime: 30_000 }).data?.peers;
  return useMemo(() => [
    ...(node ? [{ id: node.id, name: node.name, icon: node.icon, os: node.os, state: "este nodo" }] : []),
    ...(peers ?? []).filter((p) => !p.revoked).map((p) => ({
      id: p.id, name: p.name, icon: p.info.node?.icon, os: p.info.node?.os,
      state: p.disabled ? "desactivado" : p.connected ? "conectado" : "desconectado",
    })),
  ], [node, peers]);
}
