import { ArrowLeft,ChatCircle,Plus,Trash } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { Link,useNavigate } from "@tanstack/react-router";
import { useContext,useEffect,useRef,useState,type ReactNode } from "react";
import { api } from "../../api/client";
import { useArtifact,useArtifactThreads } from "../../api/queries/artifacts";
import { useCall } from "../../api/queries/hooks";
import { qk } from "../../api/queries/keys";
import type { ContextAction } from "../../components/context-menu";
import { Icon } from "../../components/icon";
import { ErrorText,iconButton } from "../../components/ui";
import { useMobile } from "../../lib/use-mobile";
import { PanelBar,useFoldedTools } from "../thread/panel-bar";
import { showArtifactTab } from "../thread/side-panel";
import { ArtifactActionScope,useArtifactActions } from "./artifact-actions";
import { ArtifactBody } from "./artifact-body";
import type { ArtifactPdfProps } from "./artifact-pdf";
import { FloatingBox,FloatingComposer } from "./floating-composer";
import { LinkedThreadsMenu } from "./linked-threads-menu";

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
export function ArtifactScreen({ id, kind, threadId, full, titled, error, starter, onSent, onList, onLeave, onNew, onArchived, more = [], panelActions = [], initialPage, onPageChange }: {
  id: string;
  kind?: string;
  threadId?: string;
  full: boolean;
  titled?: boolean;
  error?: unknown;
  starter?: ReactNode;
  onSent?: () => void;
  // The list to go back to; without it, Artefactos.
  onList?: () => void;
  // Esc in full screen, where there is a panel to go back to.
  onLeave?: () => void;
  onNew: () => void;
  onArchived?: () => void;
  // Added to the menu in full screen, and the actions of the panel.
  more?: ContextAction[];
  panelActions?: ContextAction[];
} & Pick<ArtifactPdfProps, "initialPage" | "onPageChange">) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const goTo = useGoToThread(id);
  const folded = useFoldedTools(full);
  // The single row of the panel on phones has no room for the button of the threads.
  const tight = useMobile() && !!useContext(PanelBar);
  const a = useArtifact(id).data;
  const threads = useArtifactThreads(id).data;
  const live = !!a && !a.archived_at;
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
    ...(tight && threads?.length ? [{
      label: "Hilos vinculados", icon: <Icon icon={ChatCircle} className="size-4" />,
      children: [
        ...threads.map((t) => ({ label: t.title || "Hilo", icon: <Icon icon={ChatCircle} className="size-4" />, run: () => goTo(t.id) })),
        ...(live ? [{ label: "Nuevo hilo", icon: <Icon icon={Plus} className="size-4" />, separated: true, run: onNew }] : []),
      ],
    }] : []),
    ...more,
    ...(live ? [{
      label: "Enviar a la papelera", icon: <Icon icon={Trash} className="size-4" />, danger: true, separated: titled || more.length > 0,
      disabled: archive.isPending, run: () => archive.mutate(undefined),
    }] : []),
  ];
  const actions = full
    ? !tight && !!threads?.length && <LinkedThreadsMenu threads={threads} onSelect={goTo} onNew={live ? onNew : undefined} />
    : !folded && panelActions.map(({ label, icon, run }) => <button key={label} type="button" className={iconButton} title={label} aria-label={label} onClick={run}>{icon}</button>);
  const box = threadId ? a && <FloatingComposer key={threadId} threadId={threadId} artifact={a} onSent={onSent} /> : starter;
  return (
    <ArtifactActionScope threadId={threadId}>
      <div data-artifact-screen={full || undefined} className="relative flex h-full min-h-0 flex-col">
        {full && onLeave && <LeaveOnEscape onLeave={onLeave} />}
        <ErrorText error={archive.error ?? error} />
        <div className="min-h-0 flex-1">
          <ArtifactBody id={id} kind={kind} threadId={threadId} top={full} titled={titled} lead={lead} actions={actions}
            more={full ? inFull : folded ? panelActions : undefined} initialPage={initialPage} onPageChange={onPageChange} />
        </div>
        {full && live && box && <FloatingBox grow={moved}>{box}</FloatingBox>}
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
      const over = document.querySelectorAll('.popup, dialog[open], [aria-modal="true"]');
      if (![...over].some((el) => el.getClientRects().length)) leave.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [active]);
  return null;
}
