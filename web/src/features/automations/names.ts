import { useProjects } from "../../api/queries/hooks";
import { useRelay } from "../../api/queries/relay";
import { useThreadList } from "../../api/queries/threads";
import type { Names } from "./summary";

// useNames resolves the ids a rule mentions.
export function useNames(): Names {
  const threads = useThreadList("all").data;
  const projects = useProjects().data;
  const webhooks = useRelay().data?.webhooks;
  return {
    thread: (id) => threads?.find((t) => t.id === id)?.title,
    project: (id) => projects?.find((p) => p.id === id)?.name,
    webhook: (id) => webhooks?.find((w) => w.id === id)?.name,
  };
}
