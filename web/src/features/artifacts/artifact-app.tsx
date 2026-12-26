import { displaySource } from "./html-source";
import { ArrowClockwise, ChatCircle, Code, Play, WarningCircle, X } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { Compartment, EditorState } from "@codemirror/state";
import { languages } from "@codemirror/language-data";
import { EditorView, lineNumbers } from "@codemirror/view";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { api } from "../../api/client";
import { useArtifact } from "../../api/queries/artifacts";
import { ErrorText, Notice, iconButton, uuid } from "../../components/ui";
import { ZoneCommentBox } from "../../components/zone-comment";
import { addDraftQuote } from "../../lib/draft-quotes";
import { hasWindowClose } from "../../lib/window-close";
import {
  ArtifactSidePill,
  artifactRefLine,
  artifactSidePillButton,
  artifactSidePillIdle,
} from "./artifact-side-pill";

type AppRuntimeError = {
  message: string;
  stack?: string;
};

function useIsDark(): boolean {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  useEffect(() => {
    const obs = new MutationObserver(() => {
      setDark(document.documentElement.classList.contains("dark"));
    });
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => obs.disconnect();
  }, []);
  return dark;
}

function ReadOnlyCode({ code }: { code: string }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const langComp = useRef(new Compartment());

  useEffect(() => {
    if (!hostRef.current) return;
    const view = new EditorView({
      parent: hostRef.current,
      state: EditorState.create({
        doc: code,
        extensions: [
          lineNumbers(),
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
          EditorView.lineWrapping,
          langComp.current.of([]),
          EditorView.theme({
            "&": { height: "100%", fontSize: "12.5px", fontFamily: "var(--font-mono, ui-monospace, monospace)" },
            ".cm-scroller": { overflow: "auto", padding: "8px 0" },
            ".cm-gutters": { backgroundColor: "transparent", borderRight: "1px solid var(--border, #2a2a30)", color: "var(--muted, #9898a2)" },
          }),
        ],
      }),
    });
    viewRef.current = view;
    const desc = languages.find((l) => l.name.toLowerCase() === "tsx") ??
      languages.find((l) => l.alias.includes("tsx"));
    if (desc) {
      void desc.load().then((support) => {
        if (viewRef.current === view) {
          view.dispatch({ effects: langComp.current.reconfigure(support) });
        }
      });
    }
    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const cur = view.state.doc.toString();
    if (cur !== code) {
      view.dispatch({ changes: { from: 0, to: cur.length, insert: code } });
    }
  }, [code]);

  return <div ref={hostRef} className="h-full w-full overflow-hidden bg-white dark:bg-canvas" />;
}

const SPEECH_CURSOR =
  `url("data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M12 3C7.03 3 3 6.58 3 11c0 1.84.7 3.53 1.88 4.88L3.5 20.5l4.98-1.32A10.1 10.1 0 0 0 12 19c4.97 0 9-3.58 9-8s-4.03-8-9-8Z" fill="#7c3aed" stroke="#ffffff" stroke-width="1.75" stroke-linejoin="round"/></svg>`,
  )}") 4 20, crosshair`;

// ArtifactApp renders an `app` (React TSX) artifact inside a sandboxed
// iframe with a read-only CodeMirror code view, runtime error banner, and the
// window.dory.storage postMessage bridge.
export function ArtifactApp({ id, threadId, lead, actions, top }: { id: string; threadId?: string; lead?: ReactNode; actions?: ReactNode; top?: boolean }) {
  const artifact = useArtifact(id);
  const dark = useIsDark();
  const [view, setView] = useState<"preview" | "code">("preview");
  const [reloadKey, setReloadKey] = useState(0);
  const [runtimeErr, setRuntimeErr] = useState<AppRuntimeError | null>(null);
  const [rendered, setRendered] = useState<{ key: string; html: string } | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [commentMode, setCommentMode] = useState(false);
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [selection, setSelection] = useState<{ rect: { x: number; y: number; w: number; h: number }; anchor: DOMRect; summary: string } | null>(null);
  const [commentBusy, setCommentBusy] = useState(false);
  const [commentErr, setCommentErr] = useState<unknown>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const inspectSeq = useRef(0);
  const inspectPending = useRef(new Map<number, (summary: string) => void>());

  const a = artifact.data;

  // Fetch the rendered HTML with session credentials, then mount it in a
  // sandboxed srcDoc iframe with <base href> so /api/artifact-libs/* resolves.
  useEffect(() => {
    if (!a) return;
    let cancelled = false;
    setRuntimeErr(null);
    setLoadErr(null);
    const nextKey = `${id}-${a.revision}-${dark ? "dark" : "light"}-${reloadKey}`;
    const url = `${api.artifacts.renderUrl(id, dark ? "dark" : "light")}&r=${a.revision}&v=${reloadKey}`;
    fetch(url, { credentials: "include" })
      .then(async (res) => {
        const text = await res.text();
        if (!res.ok) throw new Error(text || `HTTP ${res.status}`);
        return text;
      })
      .then((html) => {
        if (cancelled) return;
        const base = `<base href="${window.location.origin}/">`;
        setRendered({ key: nextKey, html: html.replace(/^<!doctype html>/i, `<!doctype html>${base}`) });
      })
      .catch((err) => {
        if (!cancelled) setLoadErr(err instanceof Error ? err.message : String(err));
      });
    return () => { cancelled = true; };
  }, [id, a?.revision, dark, reloadKey]);

  // Listen for runtime errors and storage RPC requests from this iframe.
  useEffect(() => {
    const onMessage = async (e: MessageEvent) => {
      if (!iframeRef.current || e.source !== iframeRef.current.contentWindow) return;
      const d = e.data;
      if (!d || typeof d !== "object") return;
      if (typeof d.doryInspectRes === "number") {
        const resolve = inspectPending.current.get(d.doryInspectRes);
        if (resolve) {
          inspectPending.current.delete(d.doryInspectRes);
          resolve(typeof d.summary === "string" ? d.summary : "");
        }
        return;
      }
      if (d.doryAppError) {
        setRuntimeErr({
          message: String(d.doryAppError.message ?? "Error en ejecución"),
          stack: d.doryAppError.stack ? String(d.doryAppError.stack) : undefined,
        });
        return;
      }
      if (typeof d.doryStorageReq === "number") {
        const reqId = d.doryStorageReq as number;
        const reply = (ok: boolean, value?: unknown, error?: string) => {
          iframeRef.current?.contentWindow?.postMessage({ doryStorageRes: reqId, ok, value, error }, "*");
        };
        try {
          switch (d.op) {
            case "get": {
              const res = await api.artifacts.dataGet(id, String(d.key ?? ""));
              reply(true, res.value);
              break;
            }
            case "set": {
              await api.artifacts.dataSet(id, String(d.key ?? ""), String(d.value ?? ""));
              reply(true, true);
              break;
            }
            case "delete": {
              await api.artifacts.dataDelete(id, String(d.key ?? ""));
              reply(true, true);
              break;
            }
            case "list": {
              const keys = await api.artifacts.dataList(id);
              reply(true, keys);
              break;
            }
            default:
              reply(false, undefined, `unknown storage op: ${String(d.op)}`);
          }
        } catch (err) {
          reply(false, undefined, err instanceof Error ? err.message : String(err));
        }
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [id]);

  if (artifact.isPending) return <Notice loading />;
  if (artifact.error || !a) return <div className="p-4"><ErrorText error={artifact.error ?? "No se pudo cargar el artefacto."} /></div>;

  const inspectRect = (rect: { x: number; y: number; w: number; h: number }): Promise<string> => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return Promise.resolve("");
    return new Promise((resolve) => {
      const reqId = ++inspectSeq.current;
      const timer = window.setTimeout(() => {
        inspectPending.current.delete(reqId);
        resolve("");
      }, 400);
      inspectPending.current.set(reqId, (summary) => {
        window.clearTimeout(timer);
        resolve(summary);
      });
      win.postMessage({ doryInspectRect: rect, reqId }, "*");
    });
  };

  const stopComment = () => {
    setCommentMode(false);
    setDrag(null);
    setSelection(null);
    setCommentErr(null);
  };

  const onOverlayDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !stageRef.current) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const box = stageRef.current.getBoundingClientRect();
    const x = Math.max(0, Math.min(box.width, e.clientX - box.left));
    const y = Math.max(0, Math.min(box.height, e.clientY - box.top));
    setSelection(null);
    setCommentErr(null);
    setDrag({ x0: x, y0: y, x1: x, y1: y });
  };

  const onOverlayMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag || !stageRef.current) return;
    const box = stageRef.current.getBoundingClientRect();
    const x = Math.max(0, Math.min(box.width, e.clientX - box.left));
    const y = Math.max(0, Math.min(box.height, e.clientY - box.top));
    setDrag((d) => (d ? { ...d, x1: x, y1: y } : null));
  };

  const onOverlayUp = async () => {
    if (!drag || !stageRef.current) return;
    const box = stageRef.current.getBoundingClientRect();
    const left = Math.min(drag.x0, drag.x1);
    const topPx = Math.min(drag.y0, drag.y1);
    const width = Math.abs(drag.x1 - drag.x0);
    const height = Math.abs(drag.y1 - drag.y0);
    setDrag(null);
    if (width < 16 || height < 16 || box.width <= 0 || box.height <= 0) return;
    const norm = {
      x: left / box.width,
      y: topPx / box.height,
      w: width / box.width,
      h: height / box.height,
    };
    const anchor = new DOMRect(box.left + left, box.top + topPx, width, height);
    const summary = await inspectRect(norm);
    setSelection({ rect: norm, anchor, summary });
  };

  const submitZone = async (mode: "send" | "add", text: string) => {
    if (!threadId || !selection) return;
    const body = text.trim();
    if (!body) return;
    setCommentBusy(true);
    setCommentErr(null);
    try {
      const detail = selection.summary
        ? `zona seleccionada (${selection.summary})`
        : `zona seleccionada (${Math.round(selection.rect.x * 100)}%, ${Math.round(selection.rect.y * 100)}%)`;
      const ref = artifactRefLine(a, detail);
      if (mode === "add") {
        addDraftQuote(threadId, {
          id: uuid(),
          text: selection.summary || `${a.title} · zona seleccionada`,
          reply: body,
          artifact: { id: a.id, title: a.title },
        });
      } else {
        await api.send(threadId, `${ref}\n\n${body}`);
      }
      stopComment();
    } catch (err) {
      setCommentErr(err);
    } finally {
      setCommentBusy(false);
    }
  };

  const selBox = drag
    ? {
        left: Math.min(drag.x0, drag.x1),
        top: Math.min(drag.y0, drag.y1),
        width: Math.abs(drag.x1 - drag.x0),
        height: Math.abs(drag.y1 - drag.y0),
      }
    : null;

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <div className={`flex shrink-0 items-center gap-1.5 border-b border-slate-200 px-3 py-2 dark:border-border ${top ? "bg-white dark:bg-surface" : ""} ${top ? "sm:min-h-14" : ""} ${top && hasWindowClose ? "sm:pr-28" : ""}`}>
        {lead}
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{a.title}</h2>
        <button
          type="button"
          className={iconButton}
          title={view === "preview" ? "Ver código" : "Ver vista previa"}
          aria-label={view === "preview" ? "Ver código" : "Ver vista previa"}
          onClick={() => setView(view === "preview" ? "code" : "preview")}
        >
          {view === "preview" ? <Icon icon={Code} className="size-4" /> : <Icon icon={Play} className="size-4" />}
        </button>
        {view === "preview" && (
          <button
            type="button"
            className={iconButton}
            title="Recargar"
            aria-label="Recargar"
            onClick={() => setReloadKey((k) => k + 1)}
          >
            <Icon icon={ArrowClockwise} className="size-4" />
          </button>
        )}
        {actions}
      </div>
      {runtimeErr && view === "preview" && (
        <div className="flex shrink-0 items-start gap-2 border-b border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200">
          <Icon icon={WarningCircle} className="mt-0.5 size-4 shrink-0 text-red-500" />
          <div className="min-w-0 flex-1">
            <div className="font-medium">{runtimeErr.message}</div>
            {runtimeErr.stack && (
              <pre className="mt-1 max-h-28 overflow-auto whitespace-pre-wrap font-mono text-[11px] opacity-80">{runtimeErr.stack}</pre>
            )}
          </div>
          <button type="button" onClick={() => setRuntimeErr(null)} className="shrink-0 opacity-70 hover:opacity-100" aria-label="Cerrar error">
            <Icon icon={X} className="size-3.5" />
          </button>
        </div>
      )}
      <div ref={stageRef} className="relative min-h-0 flex-1">
        {view === "code" ? (
          <ReadOnlyCode code={displaySource(a.body)} />
        ) : loadErr ? (
          <div className="p-4"><ErrorText error={loadErr} /></div>
        ) : rendered == null ? (
          <Notice loading />
        ) : (
          <iframe
            ref={iframeRef}
            key={rendered.key}
            srcDoc={rendered.html}
            title={a.title}
            sandbox="allow-scripts allow-popups"
            className="absolute inset-0 h-full w-full border-0 bg-transparent"
          />
        )}
        {commentMode && view === "preview" && (
          <div
            onPointerDown={onOverlayDown}
            onPointerMove={onOverlayMove}
            onPointerUp={() => void onOverlayUp()}
            style={{ cursor: SPEECH_CURSOR }}
            className="absolute inset-0 z-20 select-none bg-slate-900/5 dark:bg-black/10"
          >
            {selBox && selBox.width > 2 && selBox.height > 2 && (
              <div
                style={{ left: selBox.left, top: selBox.top, width: selBox.width, height: selBox.height }}
                className="pointer-events-none absolute rounded border-2 border-violet-500 bg-violet-500/15"
              />
            )}
          </div>
        )}
        {selection && (
          <ZoneCommentBox
            anchor={selection.anchor}
            busy={commentBusy}
            error={commentErr}
            contextLine={selection.summary ? `${a.title} · ${selection.summary}` : `${a.title} · zona seleccionada`}
            onSend={(t) => void submitZone("send", t)}
            onAdd={(t) => void submitZone("add", t)}
            onCancel={() => setSelection(null)}
          />
        )}
        {!top && threadId && (
          <ArtifactSidePill
            threadId={threadId}
            artifact={a}
            placeholder="Mensaje sobre esta app…"
            messageTitle="Escribir un mensaje sobre esta app"
            onOpenMessage={stopComment}
            above={
              commentMode && !selection ? (
                <p className="pointer-events-auto rounded-full bg-slate-900/90 px-3 py-1 text-xs text-white dark:bg-raised dark:text-text">
                  Arrastra sobre la zona que quieres comentar
                </p>
              ) : null
            }
            actions={
              <button
                type="button"
                aria-pressed={commentMode}
                onClick={() => (commentMode ? stopComment() : setCommentMode(true))}
                title={commentMode ? "Dejar de comentar" : "Comentar una zona de la app"}
                className={`${artifactSidePillButton} ${commentMode ? "bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300" : artifactSidePillIdle}`}
              >
                <Icon icon={ChatCircle} weight={commentMode ? "fill" : "regular"} className="size-4" />
                <span>Comentar</span>
              </button>
            }
          />
        )}
      </div>
    </div>
  );
}
