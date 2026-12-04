import { CaptureUpdateAction,Excalidraw,exportToBlob,getSceneVersion,reconcileElements,restoreElements } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { RemoteExcalidrawElement } from "@excalidraw/excalidraw/data/reconcile";
import type { AppState,ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { PenNib } from "@phosphor-icons/react";
import { useEffect,useMemo,useRef,useState } from "react";
import { api,type Artifact } from "../../api/client";
import { ApiError } from "../../api/http";
import { storage,storageKeys } from "../../lib/storage";
import { events,pendingWhiteboardView,useEmitter } from "../../lib/store";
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
// The PNG an agent can look at is made once the board settles.
const PREVIEW_DELAY = 4000;

// Excalidraw's own default, so an untouched board does not look changed.
const DEFAULT_BG = "#ffffff";

const restore = (body: string) => {
  const board = parseBoard(body);
  board.appState.viewBackgroundColor ??= DEFAULT_BG;
  return { ...board, elements: restoreElements(board.elements as never, null, { refreshDimensions: true, repairBindings: true }) };
};

// fingerprint changes with every element edit and with the background.
const fingerprint = (els: readonly OrderedExcalidrawElement[], bg: string) => `${getSceneVersion(els)}:${bg}`;

// FLAT_PRESSURE is what a stroke gets without pen pressure: not 0.5, which
// Excalidraw takes for a mouse and thins by speed, so the width stays even.
const FLAT_PRESSURE = 0.51;

// usePenPressure is the per-browser choice of drawing with the pen's pressure.
// Off, every pointer event of the page reports the same pressure while a board
// is open: Excalidraw reads it from the events and has no option of its own.
function usePenPressure() {
  const [on, setOn] = useState(() => storage.get(storageKeys.whiteboardPressure) !== "off");
  useEffect(() => {
    if (on) return;
    const flatten = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") Object.defineProperty(e, "pressure", { value: FLAT_PRESSURE });
    };
    window.addEventListener("pointerdown", flatten, true);
    window.addEventListener("pointermove", flatten, true);
    return () => {
      window.removeEventListener("pointerdown", flatten, true);
      window.removeEventListener("pointermove", flatten, true);
    };
  }, [on]);
  const toggle = () => setOn((v) => { storage.set(storageKeys.whiteboardPressure, v ? "off" : "on"); return !v; });
  return [on, toggle] as const;
}

// WhiteboardCanvas is the Excalidraw editor of one board. It saves on a pause
// against the revision it last merged; a newer revision (from the agent or
// another node) is merged per element, the higher version winning, so neither
// side loses its changes.
export default function WhiteboardCanvas({ a, dark, readOnly, onState, onSaved, onError, onApi }: CanvasProps) {
  const ex = useRef<ExcalidrawImperativeAPI | null>(null);
  const [pressure, togglePressure] = usePenPressure();
  const base = useRef(a.revision);
  const initial = useMemo(() => restore(a.body), []); // eslint-disable-line react-hooks/exhaustive-deps
  const saved = useRef(fingerprint(initial.elements, String(initial.appState.viewBackgroundColor ?? "")));
  const timer = useRef<number | undefined>(undefined);
  const busy = useRef(false);
  const again = useRef(false);
  const previewTimer = useRef<number | undefined>(undefined);

  // preview uploads a PNG of the board at the revision it last merged or saved.
  const preview = () => {
    window.clearTimeout(previewTimer.current);
    previewTimer.current = window.setTimeout(async () => {
      const e = ex.current;
      if (!e) return;
      const elements = e.getSceneElements();
      if (!elements.length) return;
      try {
        const png = await exportToBlob({ elements, files: e.getFiles(), mimeType: "image/png", exportPadding: 24,
          appState: { exportBackground: true, viewBackgroundColor: e.getAppState().viewBackgroundColor, exportWithDarkMode: false } });
        await fetch(`/api/artifacts/${a.id}/preview?revision=${base.current}`, { method: "PUT", body: png, credentials: "include", headers: { "Content-Type": "image/png" } });
      } catch { /* the preview is a convenience for agents */ }
    }, PREVIEW_DELAY);
  };

  // view shows the elements an agent points at, or the whole board.
  const view = (ids: string[]) => {
    const e = ex.current;
    if (!e) return;
    pendingWhiteboardView.delete(a.id);
    const all = e.getSceneElements();
    const picked = ids.length ? all.filter((el) => ids.includes(el.id)) : all;
    if (!picked.length) return;
    if (ids.length) e.updateScene({ appState: { selectedElementIds: Object.fromEntries(picked.map((el) => [el.id, true])) }, captureUpdate: CaptureUpdateAction.NEVER });
    e.scrollToContent(picked, { fitToViewport: true, viewportZoomFactor: 0.8, animate: true });
  };
  useEmitter(events.whiteboardView, (ev) => { if (ev.artifact === a.id) view(ev.ids); });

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
    preview();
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
      preview();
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
  useEffect(() => () => {
    window.clearTimeout(previewTimer.current);
    if (current()?.print !== saved.current) void save();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const onChange = (els: readonly OrderedExcalidrawElement[], state: AppState) => {
    if (readOnly || fingerprint(els, state.viewBackgroundColor) === saved.current) return;
    onState("dirty");
    schedule();
  };

  return (
    <div className="absolute inset-0">
      <Excalidraw
        excalidrawAPI={(e) => {
          ex.current = e;
          onApi?.(e);
          const pending = pendingWhiteboardView.get(a.id);
          if (pending) window.setTimeout(() => view(pending), 100);
          else preview();
        }}
        initialData={{ elements: initial.elements, appState: { ...initial.appState, theme: dark ? "dark" : "light" }, scrollToContent: true }}
        theme={dark ? "dark" : "light"}
        viewModeEnabled={readOnly}
        langCode="es-ES"
        onChange={onChange}
        renderTopRightUI={() => (
          <button type="button" onClick={togglePressure} aria-pressed={pressure}
            title={pressure ? "Presión del lápiz activada: el trazo varía con la presión" : "Presión del lápiz desactivada: trazo de grosor uniforme"}
            aria-label="Presión del lápiz"
            className={`grid size-9 place-items-center rounded-lg ${pressure ? "bg-[var(--color-primary-light)] text-[var(--color-primary)]" : "text-[var(--icon-fill-color)] hover:bg-[var(--button-hover-bg)]"}`}>
            <PenNib className="size-4" weight={pressure ? "fill" : "regular"} />
          </button>
        )}
        UIOptions={{ canvasActions: { loadScene: false, saveToActiveFile: false, toggleTheme: null }, tools: { image: false } }}
      />
    </div>
  );
}
