import { ArrowClockwise, Code, Play, WarningCircle, X } from "@phosphor-icons/react";
import { Compartment, EditorState } from "@codemirror/state";
import { languages } from "@codemirror/language-data";
import { EditorView, lineNumbers } from "@codemirror/view";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "../../api/client";
import { useArtifact } from "../../api/queries/artifacts";
import { ErrorText, Notice, iconButton } from "../../components/ui";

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

// ArtifactApp renders an `app` (React TSX) or `html` artifact inside a sandboxed
// iframe with a read-only CodeMirror code view, runtime error banner, and the
// window.dory.storage postMessage bridge.
export function ArtifactApp({ id, lead, actions, top }: { id: string; lead?: ReactNode; actions?: ReactNode; top?: boolean }) {
  const artifact = useArtifact(id);
  const dark = useIsDark();
  const [view, setView] = useState<"preview" | "code">("preview");
  const [reloadKey, setReloadKey] = useState(0);
  const [runtimeErr, setRuntimeErr] = useState<AppRuntimeError | null>(null);
  const [srcDoc, setSrcDoc] = useState<string | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);

  const a = artifact.data;

  // Fetch the rendered HTML with session credentials, then mount it in a
  // sandboxed srcDoc iframe with <base href> so /api/artifact-libs/* resolves.
  useEffect(() => {
    if (!a) return;
    let cancelled = false;
    setRuntimeErr(null);
    setLoadErr(null);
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
        setSrcDoc(html.replace(/^<!doctype html>/i, `<!doctype html>${base}`));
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

  const frameKey = `${id}-${a.revision}-${dark ? "dark" : "light"}-${reloadKey}`;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className={`flex shrink-0 items-center gap-1.5 border-b border-slate-200 px-3 py-2 dark:border-border ${top ? "bg-white dark:bg-surface" : ""}`}>
        {lead}
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{a.title}</h2>
        <button
          type="button"
          className={iconButton}
          title={view === "preview" ? "Ver código" : "Ver vista previa"}
          aria-label={view === "preview" ? "Ver código" : "Ver vista previa"}
          onClick={() => setView(view === "preview" ? "code" : "preview")}
        >
          {view === "preview" ? <Code className="size-4" /> : <Play className="size-4" />}
        </button>
        {view === "preview" && (
          <button
            type="button"
            className={iconButton}
            title="Recargar"
            aria-label="Recargar"
            onClick={() => setReloadKey((k) => k + 1)}
          >
            <ArrowClockwise className="size-4" />
          </button>
        )}
        {actions}
      </div>
      {runtimeErr && view === "preview" && (
        <div className="flex shrink-0 items-start gap-2 border-b border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200">
          <WarningCircle className="mt-0.5 size-4 shrink-0 text-red-500" />
          <div className="min-w-0 flex-1">
            <div className="font-medium">{runtimeErr.message}</div>
            {runtimeErr.stack && (
              <pre className="mt-1 max-h-28 overflow-auto whitespace-pre-wrap font-mono text-[11px] opacity-80">{runtimeErr.stack}</pre>
            )}
          </div>
          <button type="button" onClick={() => setRuntimeErr(null)} className="shrink-0 opacity-70 hover:opacity-100" aria-label="Cerrar error">
            <X className="size-3.5" />
          </button>
        </div>
      )}
      <div className="relative min-h-0 flex-1">
        {view === "code" ? (
          <ReadOnlyCode code={a.body} />
        ) : loadErr ? (
          <div className="p-4"><ErrorText error={loadErr} /></div>
        ) : srcDoc == null ? (
          <Notice loading />
        ) : (
          <iframe
            ref={iframeRef}
            key={frameKey}
            srcDoc={srcDoc}
            title={a.title}
            sandbox="allow-scripts allow-popups"
            className="h-full w-full border-0 bg-transparent"
          />
        )}
      </div>
    </div>
  );
}
