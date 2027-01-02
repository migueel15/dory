import { displaySource } from "./html-source";
import { ArrowClockwise, Code, Play, WarningCircle, X } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { Compartment, EditorState } from "@codemirror/state";
import { languages } from "@codemirror/language-data";
import { EditorView, lineNumbers } from "@codemirror/view";
import { useEffect, useRef, useState, type WheelEvent as ReactWheelEvent } from "react";
import { api, type Artifact } from "../../api/client";
import { ErrorText, Notice, iconButton } from "../../components/ui";
import type { NormalizedRect } from "../../lib/zone-capture";
import { ArtifactAppComments, type AppPlace } from "./artifact-comments";
import { AppMarks, CodeMarks } from "./artifact-app-marks";
import { ArtifactSidePill } from "./artifact-side-pill";
import captureScript from "./app-capture.js?raw";
import marksScript from "./app-marks.js?raw";
import { useTerminalFont, useUiFont } from "../../lib/fonts";
import { useFoldedTools } from "../thread/panel-bar";
import { ArtifactHeader, type ArtifactViewProps } from "./artifact-header";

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
            "&": { height: "100%", fontSize: "12.5px" },
            ".cm-scroller": { fontFamily: "var(--font-mono)", overflow: "auto", padding: "8px 0" },
            ".cm-gutters": { backgroundColor: "transparent", borderRight: "1px solid color-mix(in srgb, currentColor 15%, transparent)", color: "color-mix(in srgb, currentColor 70%, transparent)" },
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

// ArtifactApp renders an `app` (React TSX) artifact inside a sandboxed
// iframe with a read-only CodeMirror code view, runtime error banner, and the
// window.dory.storage postMessage bridge.
export function ArtifactApp({ a, id, threadId, lead, actions, titled, more, top, boxed }: ArtifactViewProps & { a: Artifact }) {
  const folded = useFoldedTools(top);
  const dark = useIsDark();
  const sans = useUiFont();
  const mono = useTerminalFont();
  const [view, setView] = useState<"preview" | "code">("preview");
  const [reloadKey, setReloadKey] = useState(0);
  const [runtimeErr, setRuntimeErr] = useState<AppRuntimeError | null>(null);
  const [rendered, setRendered] = useState<{ key: string; html: string } | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const inspectSeq = useRef(0);
  const inspectPending = useRef(new Map<number, (summary: string) => void>());

  // Fetch the rendered HTML with session credentials, then mount it in a
  // sandboxed srcDoc iframe with <base href> so /api/artifact-libs/* resolves.
  useEffect(() => {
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
        const base = `<base href="${window.location.origin}/"><style>:root:root{--font-sans:${sans};--font-mono:${mono}}</style>`;
        // A function: the script may hold "$&", special in a replacement text.
        setRendered({ key: nextKey, html: html.replace(/^<!doctype html>/i, () => `<!doctype html>${base}<script>${captureScript}</script><script>${marksScript}</script>`) });
      })
      .catch((err) => {
        if (!cancelled) setLoadErr(err instanceof Error ? err.message : String(err));
      });
    return () => { cancelled = true; };
  }, [id, a.revision, dark, reloadKey, sans, mono]);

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

  // ask sends a request to the scripts Dory adds to the preview, and gives their
  // answer, or null when it does not come.
  const ask = (name: "Capture" | "Mark", ms: number, data?: object) => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return Promise.resolve(null);
    return new Promise<MessageEvent["data"] | null>((resolve) => {
      const reqId = ++inspectSeq.current;
      const done = (answer: MessageEvent["data"] | null) => {
        window.clearTimeout(timer);
        window.removeEventListener("message", onMessage);
        resolve(answer);
      };
      const onMessage = ({ source, data: answer }: MessageEvent) => {
        if (source === win && answer?.[`dory${name}Res`] === reqId) done(answer);
      };
      const timer = window.setTimeout(() => done(null), ms);
      window.addEventListener("message", onMessage);
      win.postMessage({ ...data, [`dory${name}Req`]: reqId }, "*");
    });
  };
  // The picture of the preview as it is now, or null when it cannot be drawn.
  const capture = async (): Promise<Blob | null> => {
    const answer = await ask("Capture", 8000);
    return answer?.image instanceof Blob ? answer.image : null;
  };
  const markAt = async (rect: NormalizedRect): Promise<AppPlace | null> => {
    const mark = (await ask("Mark", 400, { rect }))?.mark;
    return Array.isArray(mark?.path) && mark.rect ? mark : null;
  };
  const scroll = (e: ReactWheelEvent) => {
    const step = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
    const by = { left: e.deltaX * step, top: e.deltaY * step };
    if (view === "code") return stageRef.current?.querySelector(".cm-scroller")?.scrollBy(by);
    const box = iframeRef.current?.getBoundingClientRect();
    if (box) iframeRef.current?.contentWindow?.postMessage({ doryScroll: { x: e.clientX - box.left, y: e.clientY - box.top, ...by } }, "*");
  };

  const reload = { label: "Recargar", icon: <Icon icon={ArrowClockwise} className="size-4" />, run: () => setReloadKey((k) => k + 1) };
  const changeView = {
    label: view === "preview" ? "Ver código" : "Ver vista previa",
    icon: <Icon icon={view === "preview" ? Code : Play} className="size-4" />,
    run: () => setView(view === "preview" ? "code" : "preview"),
  };
  const tools = view === "preview" ? [reload, changeView] : [changeView];
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <ArtifactHeader a={a} lead={lead} actions={actions} titled={titled} top={top}
        more={folded ? [...tools, ...(more ?? [])] : undefined}
        tools={!folded && tools.map(({ label, icon, run }) => (
          <button key={label} type="button" className={iconButton} title={label} aria-label={label} onClick={run}>{icon}</button>
        ))} />
      {runtimeErr && view === "preview" && (
        <div className="flex shrink-0 items-start gap-2 border-b border-danger-border bg-danger-subtle px-3 py-2 text-xs text-danger-text">
          <Icon icon={WarningCircle} className="mt-0.5 size-4 shrink-0 text-danger-text" />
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
        <ArtifactAppComments key={view} artifact={a} stage={stageRef}
          preview={view === "preview" ? { inspect: inspectRect, capture, mark: markAt } : undefined} onScroll={scroll} />
        {!a.archived_at && (view === "preview"
          ? <AppMarks artifact={a.id} frame={iframeRef} />
          : <CodeMarks artifact={a.id} code={a.body} stage={stageRef} />)}
        {!boxed && threadId && !a.archived_at && <ArtifactSidePill />}
      </div>
    </div>
  );
}
