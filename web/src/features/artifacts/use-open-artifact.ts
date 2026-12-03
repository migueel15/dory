import { useEffect,useRef } from "react";
import { useThreadArtifacts } from "../../api/queries/artifacts";
import type { SidePanelState } from "../thread/side-panel";

const TAB = "artifacts";

// useOpenArtifactOnAgentEdit brings the artifacts tab to the front when the
// agent creates or changes an artifact linked to the thread, as with the plan.
export function useOpenArtifactOnAgentEdit(threadId: string, panel: SidePanelState) {
  const list = useThreadArtifacts(threadId).data;
  const seen = useRef<{ thread: string; revisions: Map<string, number> }>(undefined);
  useEffect(() => {
    if (!list) return;
    const before = seen.current?.thread === threadId ? seen.current.revisions : undefined;
    seen.current = { thread: threadId, revisions: new Map(list.map((a) => [a.id, a.revision])) };
    if (!before) return;
    const changed = list.find((a) => a.author === "agent" && a.revision > (before.get(a.id) ?? 0));
    if (!changed || panel.meta[TAB]?.full || (panel.open && panel.active === TAB && panel.meta[TAB]?.artifact === changed.id)) return;
    panel.show(TAB, { artifact: changed.id });
  }, [list]); // eslint-disable-line react-hooks/exhaustive-deps
}
