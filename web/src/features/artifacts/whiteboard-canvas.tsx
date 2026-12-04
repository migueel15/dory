import { CaptureUpdateAction,Excalidraw,getSceneVersion,reconcileElements,restoreElements } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { RemoteExcalidrawElement } from "@excalidraw/excalidraw/data/reconcile";
import type { AppState,ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { useEffect,useMemo,useRef } from "react";
import { api,type Artifact } from "../../api/client";
import { ApiError } from "../../api/http";
import type { SyncState } from "../../components/doc-editor";
import { parseBoard,serializeBoard } from "./whiteboard-board";

export type CanvasProps = {
  a: Artifact;
  dark: boolean;
  readOnly: boolean;
  onState: (s: SyncState) => void;
  onSaved: (a: Artifact) => void;
  onError: (e: unknown) => void;
  onApi?: (api: ExcalidrawImperativeAPI | null) => void;
};

// A save waits for a pause: each one travels whole to every node.
const DELAY = 1500;

const restore = (body: string) => {
  const board = parseBoard(body);
  return { ...board, elements: restoreElements(board.elements as never, null, { refreshDimensions: true, repairBindings: true }) };
};

// fingerprint changes with every element edit and with the background.
const fingerprint = (els: readonly OrderedExcalidrawElement[], bg: string) => `${getSceneVersion(els)}:${bg}`;

// WhiteboardCanvas is the Excalidraw editor of one board. It saves on a pause
// against the revision it last merged; a newer revision (from the agent or
// another node) is merged per element, the higher version winning, so neither
// side loses its changes.
export default function WhiteboardCanvas({ a, dark, readOnly, onState, onSaved, onError, onApi }: CanvasProps) {
  const ex = useRef<ExcalidrawImperativeAPI | null>(null);
  const base = useRef(a.revision);
  const initial = useMemo(() => restore(a.body), []); // eslint-disable-line react-hooks/exhaustive-deps
  const saved = useRef(fingerprint(initial.elements, String(initial.appState.viewBackgroundColor ?? "")));
  const timer = useRef<number | undefined>(undefined);
  const busy = useRef(false);
  const again = useRef(false);

  const current = () => {
    const e = ex.current;
    if (!e) return null;
    const els = e.getSceneElementsIncludingDeleted();
    const state = e.getAppState();
    return { els, state, print: fingerprint(els, state.viewBackgroundColor) };
  };

  const merge = (remote: Artifact) => {
    const e = ex.current;
    if (!e || remote.revision <= base.current) return;
    const board = restore(remote.body);
    const merged = reconcileElements(e.getSceneElementsIncludingDeleted(), board.elements as unknown as RemoteExcalidrawElement[], e.getAppState());
    const bg = typeof board.appState.viewBackgroundColor === "string" ? board.appState.viewBackgroundColor : e.getAppState().viewBackgroundColor;
    e.updateScene({ elements: merged, appState: { viewBackgroundColor: bg }, captureUpdate: CaptureUpdateAction.NEVER });
    base.current = remote.revision;
    saved.current = fingerprint(board.elements, bg);
    // Local changes the remote did not have are saved on top of it.
    if (fingerprint(merged, bg) !== saved.current) schedule();
  };

  const save = async () => {
    window.clearTimeout(timer.current);
    if (readOnly) return;
    if (busy.current) { again.current = true; return; }
    const now = current();
    if (!now || now.print === saved.current) { onState("saved"); return; }
    busy.current = true;
    onState("saving");
    try {
      const next = await api.artifacts.save(a.id, serializeBoard(now.els, now.state), base.current);
      base.current = next.revision;
      saved.current = now.print;
      onSaved(next);
      onState(current()?.print === saved.current ? "saved" : "dirty");
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        try { merge(await api.artifacts.get(a.id)); again.current = true; } catch (e2) { onError(e2); }
      } else {
        onState("dirty");
        onError(err);
      }
    } finally {
      busy.current = false;
      if (again.current) { again.current = false; schedule(); }
    }
  };

  const schedule = () => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void save(), DELAY);
  };

  // A newer stored revision arrives through the query (live events).
  useEffect(() => { merge(a); }, [a.revision]); // eslint-disable-line react-hooks/exhaustive-deps

  // Leaving with unsaved changes saves them at once.
  useEffect(() => () => { if (current()?.print !== saved.current) void save(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const onChange = (els: readonly OrderedExcalidrawElement[], state: AppState) => {
    if (readOnly || fingerprint(els, state.viewBackgroundColor) === saved.current) return;
    onState("dirty");
    schedule();
  };

  return (
    <div className="absolute inset-0">
      <Excalidraw
        excalidrawAPI={(e) => { ex.current = e; onApi?.(e); }}
        initialData={{ elements: initial.elements, appState: { ...initial.appState, theme: dark ? "dark" : "light" }, scrollToContent: true }}
        theme={dark ? "dark" : "light"}
        viewModeEnabled={readOnly}
        langCode="es-ES"
        onChange={onChange}
        UIOptions={{ canvasActions: { loadScene: false, saveToActiveFile: false, toggleTheme: null }, tools: { image: false } }}
      />
    </div>
  );
}
