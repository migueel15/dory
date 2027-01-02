import { useQueries } from "@tanstack/react-query";
import { api } from "../../api/client";
import { useThreadArtifacts } from "../../api/queries/artifacts";
import { qk } from "../../api/queries/keys";
import { ArtifactIcon } from "../../components/artifact-kind";
import { artifactOf } from "../thread/panel-state";

// useArtifactTabs gives the tab of each open artifact its title and the icon of
// its kind. The list of the thread has them all but the ones not linked to it.
export function useArtifactTabs(threadId: string, tabs: string[]) {
  const ids = tabs.flatMap((k) => artifactOf(k) ?? []);
  const linked = useThreadArtifacts(threadId, ids.length > 0);
  const missing = linked.isFetched ? ids.filter((id) => !linked.data?.some((a) => a.id === id)) : [];
  const others = useQueries({ queries: missing.map((id) => ({ queryKey: qk.artifact(id), queryFn: () => api.artifacts.get(id) })) });
  return (tab: string) => {
    const id = artifactOf(tab);
    if (!id) return undefined;
    const a = linked.data?.find((a) => a.id === id) ?? others.find((q) => q.data?.id === id)?.data;
    return { label: a ? a.title || "Sin título" : "Artefacto", icon: <ArtifactIcon kind={a?.kind} /> };
  };
}
