import { CaptureUpdateAction,Excalidraw,MainMenu,exportToBlob,getCommonBounds,getSceneVersion,newElementWith,reconcileElements,restoreElements,sceneCoordsToViewportCoords } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { RemoteExcalidrawElement } from "@excalidraw/excalidraw/data/reconcile";
import type { AppState,ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { useEffect,useMemo,useRef,useState } from "react";
import { api,type Artifact } from "../../api/client";
import { ApiError } from "../../api/http";
import { events,pendingWhiteboardView,useEmitter } from "../../lib/store";
import type { PixelRect } from "../../lib/zone-capture";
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
  // onSelection tells the ids of the selected elements when they change.
  onSelection?: (ids: string[]) => void;
  // onTools hands over the captures the surrounding view sends to the chat.
  onTools?: (tools: WhiteboardTools) => void;
};

// WhiteboardTools captures the board as images for a message: a PNG of the
// selection (or the whole board), or a zone (crop, context and where the crop
// sits in the context) for a comment on the selection.
export type WhiteboardTools = {
  snapshot: () => Promise<{ png: Blob; ids: string[] } | null>;
  zone: () => Promise<{ crop: Blob; context: Blob; rect: { x: number; y: number; w: number; h: number }; ids: string[] } | null>;
  // pick waits for the user to select elements (dragging a box or clicking
  // them) and gives where the selection is on screen when the pointer lifts.
  // It returns the way to stop waiting.
  pick: (onPicked: (anchor: DOMRect) => void) => () => void;
  // place gives where some elements are over the canvas, or null when they are
  // gone; watch tells when that may have changed, and returns how to stop.
  place: (ids: string[]) => PixelRect | null;
  watch: (onMove: () => void) => () => void;
};

// A save waits for a pause: each one travels whole to every node.
const DELAY = 1500;
// The PNG an agent can look at is made once the board settles.
const PREVIEW_DELAY = 4000;

// The canvas is transparent, so the board shows Dory's own background; the
// PNG for agents gets white instead. Boards saved with Excalidraw's white
// default read as transparent.
const DEFAULT_BG = "transparent";
// Saved inside the board, so it is a value and not a variable of the palette.
const EXPORT_BG = "#ffffff";

// recenterBoundText aligns bound text inside its container after
// restoreElements recalculates wrapped dimensions (which updates width/height
// but leaves the original x/y intact).
const recenterBoundText = (els: readonly OrderedExcalidrawElement[]): readonly OrderedExcalidrawElement[] => {
  const byId = new Map<string, OrderedExcalidrawElement>();
  for (const el of els) byId.set(el.id, el);
  return els.map((el) => {
    if (el.type !== "text" || !el.containerId || el.isDeleted) return el;
    const c = byId.get(el.containerId);
    if (!c || c.isDeleted) return el;
    let x = el.x;
    let y = el.y;
    if (c.type === "arrow" || c.type === "line") {
      if (c.points.length < 2) return el;
      const mid = c.points[Math.floor(c.points.length / 2)];
      const prev = c.points.length === 2 ? c.points[0] : mid;
      const cx = c.x + (prev[0] + mid[0]) / 2;
      const cy = c.y + (prev[1] + mid[1]) / 2;
      x = cx - el.width / 2;
      y = cy - el.height / 2;
    } else {
      x = el.textAlign === "left" ? c.x + 5 : el.textAlign === "right" ? c.x + c.width - el.width - 5 : c.x + (c.width - el.width) / 2;
      y = el.verticalAlign === "top" ? c.y + 5 : el.verticalAlign === "bottom" ? c.y + c.height - el.height - 5 : c.y + (c.height - el.height) / 2;
    }
    if (Math.abs(el.x - x) <= 1 && Math.abs(el.y - y) <= 1) return el;
    return { ...el, x, y };
  });
};

const restore = (body: string) => {
  const board = parseBoard(body);
  const bg = board.appState.viewBackgroundColor;
  if (!bg || bg.toLowerCase() === EXPORT_BG) board.appState.viewBackgroundColor = DEFAULT_BG;
  const elements = recenterBoundText(restoreElements(board.elements as never, null, { refreshDimensions: true, repairBindings: true }));
  return { ...board, elements };
};

// fingerprint changes with every element edit and with the background.
const fingerprint = (els: readonly OrderedExcalidrawElement[], bg: string) => `${getSceneVersion(els)}:${bg}`;

const bgForExport = (bg: string) => (bg === DEFAULT_BG ? EXPORT_BG : bg);

// FLAT_PRESSURE is the pressure of every stroke. Excalidraw draws a freehand
// stroke at about 1.4 times its size with a pressure of 0.5; at 0.05 it is half
// of that, so the pencil stays fine at every stroke width. 0.5 itself would be
// taken for a mouse and thinned by speed.
const FLAT_PRESSURE = 0.05;

// useFlatPressure makes every stroke even, also while it is being drawn: as
// long as a board is open, every pointer event reports the same pressure. It
// patches the getter rather than each event, so no listener order, coalesced
// or synthetic event escapes it. Excalidraw has no option of its own.
function useFlatPressure() {
  useEffect(() => {
    const original = Object.getOwnPropertyDescriptor(PointerEvent.prototype, "pressure");
    if (!original?.configurable) return;
    Object.defineProperty(PointerEvent.prototype, "pressure", { ...original, get: () => FLAT_PRESSURE });
    return () => { Object.defineProperty(PointerEvent.prototype, "pressure", original); };
  }, []);
}

// withPressure finds finished freehand strokes that still carry pressure (drawn
// elsewhere or before the events were flattened).
const withPressure = (els: readonly OrderedExcalidrawElement[]) =>
  els.some((el) => el.type === "freedraw" && !el.isDeleted && (el.simulatePressure || el.pressures.some((p) => p !== FLAT_PRESSURE)));

// flatten gives those strokes an even pressure, as a new version of each.
const flatten = (els: readonly OrderedExcalidrawElement[]) =>
  els.map((el) => el.type === "freedraw" && !el.isDeleted && (el.simulatePressure || el.pressures.some((p) => p !== FLAT_PRESSURE))
    ? newElementWith(el, { simulatePressure: false, pressures: el.points.map(() => FLAT_PRESSURE) })
    : el);

// WhiteboardCanvas is the Excalidraw editor of one board. It saves on a pause
// against the revision it last merged; a newer revision (from the agent or
// another node) is merged per element, the higher version winning, so neither
// side loses its changes.
export default function WhiteboardCanvas({ a, dark, readOnly, onState, onSaved, onError, onApi, onSelection, onTools }: CanvasProps) {
  const ex = useRef<ExcalidrawImperativeAPI | null>(null);
  useFlatPressure();
  const base = useRef(a.revision);
  // baseBody is the stored body at base. Two nodes may save the same revision
  // number at once and the mesh keeps one: a different body at the same
  // revision is a remote change too.
  const baseBody = useRef(a.body);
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
          appState: { exportBackground: true, viewBackgroundColor: bgForExport(e.getAppState().viewBackgroundColor), exportWithDarkMode: false } });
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

  // latest is the scene as of the last onChange. Saves read it rather than the
  // editor: when the board closes, Excalidraw empties its scene before the last
  // save runs, and that empty scene would overwrite the drawing.
  const latest = useRef<{ els: readonly OrderedExcalidrawElement[]; state: { viewBackgroundColor: string; gridModeEnabled?: boolean } }>({
    els: initial.elements,
    state: { viewBackgroundColor: String(initial.appState.viewBackgroundColor ?? DEFAULT_BG), gridModeEnabled: !!initial.appState.gridModeEnabled },
  });

  const current = () => {
    const { els, state } = latest.current;
    return { els, state, print: fingerprint(els, state.viewBackgroundColor) };
  };

  const merge = (remote: Artifact) => {
    const e = ex.current;
    if (!e || remote.revision < base.current || (remote.revision === base.current && remote.body === baseBody.current)) return;
    const board = restore(remote.body);
    const merged = reconcileElements(e.getSceneElementsIncludingDeleted(), board.elements as unknown as RemoteExcalidrawElement[], e.getAppState());
    const bg = typeof board.appState.viewBackgroundColor === "string" ? board.appState.viewBackgroundColor : e.getAppState().viewBackgroundColor;
    e.updateScene({ elements: merged, appState: { viewBackgroundColor: bg }, captureUpdate: CaptureUpdateAction.NEVER });
    latest.current = { els: merged, state: { ...latest.current.state, viewBackgroundColor: bg } };
    base.current = remote.revision;
    baseBody.current = remote.body;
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
      baseBody.current = next.body;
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
  useEffect(() => { merge(a); }, [a.revision, a.body]); // eslint-disable-line react-hooks/exhaustive-deps

  // Re-measure and recenter text once webfonts (e.g. Excalifont) finish
  // loading: the initial restore() runs before the font is ready, so canvas
  // text measurement uses a narrower fallback font and clips edges until the
  // user edits each element.
  useEffect(() => {
    if (!document.fonts) return;
    let alive = true;
    const refreshText = () => {
      const e = ex.current;
      if (!alive || !e) return;
      const cur = e.getSceneElementsIncludingDeleted();
      if (!cur.some((el) => el.type === "text" && !el.isDeleted)) return;
      const next = recenterBoundText(restoreElements(cur as never, null, { refreshDimensions: true, repairBindings: true }));
      const changed = next.some((el, i) => {
        const prev = cur[i];
        return el.type === "text" && prev?.type === "text" && (
          el.text !== prev.text ||
          Math.abs(el.width - prev.width) > 1 ||
          Math.abs(el.height - prev.height) > 1 ||
          Math.abs(el.x - prev.x) > 1 ||
          Math.abs(el.y - prev.y) > 1
        );
      });
      if (!changed) return;
      const wasClean = current().print === saved.current;
      e.updateScene({ elements: next, captureUpdate: CaptureUpdateAction.NEVER });
      latest.current = { ...latest.current, els: next };
      if (wasClean) saved.current = fingerprint(next, latest.current.state.viewBackgroundColor);
    };
    void document.fonts.ready.then(refreshText);
    document.fonts.addEventListener("loadingdone", refreshText);
    return () => { alive = false; document.fonts.removeEventListener("loadingdone", refreshText); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Leaving with unsaved changes saves them at once.
  useEffect(() => () => {
    window.clearTimeout(previewTimer.current);
    if (current()?.print !== saved.current) void save();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const selection = useRef("");
  const selected = () => {
    const e = ex.current;
    if (!e) return { all: [], picked: [] };
    const all = e.getSceneElements();
    const ids = e.getAppState().selectedElementIds;
    // A selected shape takes its label along.
    const picked = all.filter((el) => ids[el.id] || (el.type === "text" && el.containerId && ids[el.containerId]));
    return { all, picked };
  };
  const exportPng = (elements: readonly OrderedExcalidrawElement[], type = "image/png") => {
    const e = ex.current!;
    return exportToBlob({ elements, files: e.getFiles(), mimeType: type, quality: 0.9, exportPadding: 24,
      appState: { exportBackground: true, viewBackgroundColor: bgForExport(e.getAppState().viewBackgroundColor), exportWithDarkMode: false } });
  };
  const tools: WhiteboardTools = {
    snapshot: async () => {
      const { all, picked } = selected();
      const els = picked.length ? picked : all;
      if (!els.length) return null;
      return { png: await exportPng(els), ids: picked.filter((el) => !(el.type === "text" && el.containerId)).map((el) => el.id) };
    },
    zone: async () => {
      const { all, picked } = selected();
      if (!picked.length) return null;
      const [ax1, ay1, ax2, ay2] = getCommonBounds(all);
      const [sx1, sy1, sx2, sy2] = getCommonBounds(picked);
      const w = Math.max(ax2 - ax1, 1), h = Math.max(ay2 - ay1, 1);
      const rect = { x: (sx1 - ax1) / w, y: (sy1 - ay1) / h, w: (sx2 - sx1) / w, h: (sy2 - sy1) / h };
      const [crop, context] = await Promise.all([exportPng(picked, "image/jpeg"), exportPng(all, "image/jpeg")]);
      return { crop, context, rect, ids: picked.filter((el) => !(el.type === "text" && el.containerId)).map((el) => el.id) };
    },
    pick: (onPicked) => {
      const e = ex.current;
      if (!e) return () => {};
      e.setActiveTool({ type: "selection" });
      e.updateScene({ appState: { selectedElementIds: {} }, captureUpdate: CaptureUpdateAction.NEVER });
      let timer = 0;
      const off = e.onPointerUp(() => {
        // The selection settles after the pointer lifts.
        timer = window.setTimeout(() => {
          const { picked } = selected();
          if (!picked.length) return;
          const state = e.getAppState();
          const [x1, y1, x2, y2] = getCommonBounds(picked);
          const a = sceneCoordsToViewportCoords({ sceneX: x1, sceneY: y1 }, state);
          const b = sceneCoordsToViewportCoords({ sceneX: x2, sceneY: y2 }, state);
          onPicked(new DOMRect(a.x, a.y, b.x - a.x, b.y - a.y));
        }, 0);
      });
      return () => { window.clearTimeout(timer); off(); };
    },
    place: (ids) => {
      const e = ex.current;
      const els = e?.getSceneElements().filter((el) => ids.includes(el.id)) ?? [];
      if (!e || !els.length) return null;
      const { scrollX, scrollY, zoom } = e.getAppState();
      const [x1, y1, x2, y2] = getCommonBounds(els);
      const gap = 6;
      return { x: (x1 + scrollX) * zoom.value - gap, y: (y1 + scrollY) * zoom.value - gap, w: (x2 - x1) * zoom.value + gap * 2, h: (y2 - y1) * zoom.value + gap * 2 };
    },
    watch: (onMove) => ex.current?.onChange(onMove) ?? (() => {}),
  };

  // ui mirrors the view toggles the menu shows; Excalidraw keeps the state.
  const [ui, setUi] = useState({ zen: false, grid: !!initial.appState.gridModeEnabled });
  const toggle = (key: "zenModeEnabled" | "gridModeEnabled") => {
    const e = ex.current;
    if (!e) return;
    const { zenModeEnabled, gridModeEnabled } = e.getAppState();
    const appState = { zenModeEnabled, gridModeEnabled, [key]: !e.getAppState()[key] } as Pick<AppState, "zenModeEnabled" | "gridModeEnabled">;
    e.updateScene({ appState, captureUpdate: CaptureUpdateAction.NEVER });
  };

  const onChange = (els: readonly OrderedExcalidrawElement[], state: AppState) => {
    const sel = Object.keys(state.selectedElementIds).filter((k) => state.selectedElementIds[k]).sort().join(",");
    if (sel !== selection.current) { selection.current = sel; onSelection?.(sel ? sel.split(",") : []); }
    if (state.zenModeEnabled !== ui.zen || state.gridModeEnabled !== ui.grid) setUi({ zen: state.zenModeEnabled, grid: state.gridModeEnabled });
    // Deleting keeps tombstones, so an empty list is the editor being reset
    // or torn down, never the user's drawing: it must not replace it.
    if (!els.length && latest.current.els.length) return;
    latest.current = { els, state: { viewBackgroundColor: state.viewBackgroundColor, gridModeEnabled: state.gridModeEnabled } };
    // A stroke is evened out once it ends; this change triggers onChange again.
    if (!readOnly && !state.newElement && withPressure(els)) {
      ex.current?.updateScene({ elements: flatten(els), captureUpdate: CaptureUpdateAction.NEVER });
      return;
    }
    if (readOnly || fingerprint(els, state.viewBackgroundColor) === saved.current) return;
    onState("dirty");
    schedule();
  };

  // Excalidraw draws the laser and eraser trails on a fixed layer in window
  // coordinates; inside the side panel, whose containment makes it the box of
  // fixed elements, that layer starts at the panel instead. Moving it back to
  // the window's corner, when a press starts, puts the trail under the pointer.
  const wrap = useRef<HTMLDivElement>(null);
  const alignTrails = () => {
    const layer = wrap.current?.querySelector<HTMLElement>(".SVGLayer");
    if (!layer) return;
    layer.style.left = layer.style.top = "0px";
    const r = layer.getBoundingClientRect();
    layer.style.left = `${-r.left}px`;
    layer.style.top = `${-r.top}px`;
  };

  return (
    <div ref={wrap} data-no-swipe onPointerDownCapture={alignTrails} className="dory-wb absolute inset-0 touch-none">
      <Excalidraw
        excalidrawAPI={(e) => {
          ex.current = e;
          onApi?.(e);
          onTools?.(tools);
          const pending = pendingWhiteboardView.get(a.id);
          if (pending) window.setTimeout(() => view(pending), 100);
          else preview();
        }}
        initialData={{ elements: initial.elements, appState: { ...initial.appState, theme: dark ? "dark" : "light", currentItemStrokeWidth: 1 }, scrollToContent: true }}
        theme={dark ? "dark" : "light"}
        viewModeEnabled={readOnly}
        langCode="es-ES"
        onChange={onChange}
        UIOptions={{ canvasActions: { loadScene: false, saveToActiveFile: false, toggleTheme: null, changeViewBackgroundColor: false }, tools: { image: false } }}
      >
        <MainMenu>
          <MainMenu.Item onSelect={() => toggle("gridModeEnabled")} shortcut="Ctrl+'">{ui.grid ? "Ocultar cuadrícula" : "Mostrar cuadrícula"}</MainMenu.Item>
          <MainMenu.Separator />
          <MainMenu.DefaultItems.SearchMenu />
          <MainMenu.DefaultItems.SaveAsImage />
          {!readOnly && <MainMenu.DefaultItems.ClearCanvas />}
        </MainMenu>
      </Excalidraw>
    </div>
  );
}
