import { ArrowLeft,Trash } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { Link,useNavigate } from "@tanstack/react-router";
import { useEffect,useRef,useState,type ReactNode } from "react";
import { api } from "../../api/client";
import { useArtifact } from "../../api/queries/artifacts";
import { useCall } from "../../api/queries/hooks";
import { qk } from "../../api/queries/keys";
import type { ContextAction } from "../../components/context-menu";
import { Icon } from "../../components/icon";
import { ErrorText,iconButton } from "../../components/ui";
import { usePanelCovers } from "../../lib/use-mobile";
import { useSettled } from "../../lib/use-settled";
import { PANEL_MOVE_MS } from "../thread/panel-state";
import { useFoldedTools } from "../thread/panel-bar";
import { showArtifactTab } from "../thread/side-panel";
import { ArtifactActionScope,useArtifactActions } from "./artifact-actions";
import { ArtifactBody } from "./artifact-body";
import type { ArtifactPdfProps } from "./artifact-pdf";
import { FloatingBox,FloatingComposer } from "./floating-composer";
import type { ActivePdfContext } from "./pdf-page-chip";
import { useActivePdfContext } from "./pdf-page-chip";
import type { TargetBox } from "./artifact-target";

// useGoToThread opens a thread with the artifact in full screen.
export function useGoToThread(id: string) {
  const navigate = useNavigate();
  return (threadId: string) => {
    showArtifactTab(threadId, id, { back: true }, true);
    void navigate({ to: "/threads/$threadId", params: { threadId } });
  };
}

// ArtifactScreen is the view of an artifact wherever it opens: in Artefactos, in
// the side panel of a thread and in its full screen. Header, menu, pill and box
// live here; each place only says what differs: the thread it writes to
// (threadId, or starter, the box that begins one), what the panel adds and
// where its buttons lead. It fills its container, which sets its size.
export function ArtifactScreen({ id, kind, threadId, full, closed = false, titled, error, starter, target, onSent, onList, onLeave, onArchived, more = [], panelActions = [], initialPage, onPageChange }: {
  id: string;
  kind?: string;
  threadId?: string;
  full: boolean;
  // The panel keeps its view mounted when it closes, but the box would be a second one for the thread.
  closed?: boolean;
  titled?: boolean;
  error?: unknown;
  starter?: (pdf: ActivePdfContext | null) => ReactNode;
  // Where the message goes, when it can be chosen.
  target?: (box: TargetBox) => ReactNode;
  onSent?: () => void;
  // The list to go back to; without it, Artefactos.
  onList?: () => void;
  // Esc in full screen, where there is a panel to go back to.
  onLeave?: () => void;
  onArchived?: () => void;
  // Added to the menu in full screen, and the actions of the panel.
  more?: ContextAction[];
  panelActions?: ContextAction[];
} & Pick<ArtifactPdfProps, "initialPage" | "onPageChange">) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const folded = useFoldedTools(full);
  const a = useArtifact(id).data;
  const pdf = useActivePdfContext(a, initialPage);
  const live = !!a && !a.archived_at;
  // In a narrow window the panel covers the chat too, so it has the same box.
  const covers = usePanelCovers();
  const boxed = full || (covers && !!threadId);
  const gone = useSettled(closed, PANEL_MOVE_MS) && closed;
  // The box only opens out of the pill when the view was in the panel before.
  const [startedFull] = useState(full);
  const [moved, setMoved] = useState(false);
  if (!moved && full !== startedFull) setMoved(true);
  const archive = useCall(() => api.artifacts.archive(id), {
    onSuccess: async () => {
      onArchived?.();
      await qc.invalidateQueries({ queryKey: qk.artifacts() });
      await navigate({ to: "/artifacts" });
    },
  });
  const arrow = { className: `${iconButton} max-sm:size-11`, children: <Icon icon={ArrowLeft} className="size-4" /> };
  const lead = onList
    ? <button type="button" title="Artefactos del hilo" aria-label="Artefactos del hilo" onClick={onList} {...arrow} />
    : <Link to="/artifacts" title="Artefactos" aria-label="Artefactos" {...arrow} />;
  const inFull: ContextAction[] = [
    ...more,
    ...(live ? [{
      label: "Enviar a la papelera", icon: <Icon icon={Trash} className="size-4" />, danger: true, separated: titled || more.length > 0,
      disabled: archive.isPending, run: () => archive.mutate(undefined),
    }] : []),
  ];
  const actions = !full && !folded && panelActions.map(({ label, icon, run }) => <button key={label} type="button" className={iconButton} title={label} aria-label={label} onClick={run}>{icon}</button>);
  const box = threadId ? a && <FloatingComposer key={threadId} threadId={threadId} artifact={a} pdf={pdf} target={target} onSent={onSent} /> : starter?.(pdf);
  return (
    <ArtifactActionScope threadId={threadId}>
      <div data-artifact-screen={full || undefined} className="relative flex h-full min-h-0 flex-col">
        {full && onLeave && <LeaveOnEscape onLeave={onLeave} />}
        <ErrorText error={archive.error ?? error} />
        <div className="min-h-0 flex-1">
          <ArtifactBody id={id} kind={kind} threadId={threadId} top={full} boxed={boxed} titled={titled} lead={lead} actions={actions}
            more={full ? inFull : folded ? panelActions : undefined} initialPage={initialPage} onPageChange={onPageChange} />
        </div>
        {boxed && !gone && live && box && <FloatingBox grow={moved && !covers}>{box}</FloatingBox>}
      </div>
    </ArtifactActionScope>
  );
}

// LeaveOnEscape goes back to the panel with Esc, unless the key is for something
// open over the artifact, a comment under way or a field being written in.
function LeaveOnEscape({ onLeave }: { onLeave: () => void }) {
  const { active } = useArtifactActions();
  const leave = useRef(onLeave);
  useEffect(() => { leave.current = onLeave; });
  useEffect(() => {
    if (active) return;
    // It looks before anything else handles the key, while what it closes is still there.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || !(e.target instanceof Element)) return;
      if (e.target !== document.body && !e.target.closest("[data-artifact-screen]")) return;
      if (e.target.closest('input, textarea, select, [contenteditable="true"], .excalidraw')) return;
      const over = document.querySelectorAll('.popup, dialog[open], [aria-modal="true"], [data-answer-open]');
      if (![...over].some((el) => el.getClientRects().length)) leave.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [active]);
  return null;
}
