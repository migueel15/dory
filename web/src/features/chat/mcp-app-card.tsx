import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { AppWindow, ArrowsInSimple, ArrowsOutSimple, CornersOut, ShieldWarning, X } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import type { Message } from "../../api/client";
import { terminalFontStack, uiFontStack, useTerminalFont, useUiFont } from "../../lib/fonts";
import { paletteColor } from "../../lib/palette";
import { hasWindowClose } from "../../lib/window-close";
import { useTheme } from "../../theme";
import { createMcpAppHost, mcpAppRef, type McpAppDisplayMode, type McpAppHost } from "./mcp-app-bridge";

export { mcpAppRef };

type ConnectorToolMeta = {
  name: string;
  ui_visibility?: string[];
  annotations?: {
    title?: string;
    read_only_hint?: boolean;
    destructive_hint?: boolean;
    idempotent_hint?: boolean;
  };
};

type PendingConfirmation = {
  tool: string;
  args: Record<string, unknown>;
  destructive: boolean;
  resolve: (approved: boolean) => void;
};

const MIN_HEIGHT = 120;
const DEFAULT_HEIGHT = 220;
const MAX_INLINE_HEIGHT = 2000;
const HEIGHT_CACHE_KEY = "dory:mcp-app-heights";
const HEIGHT_CACHE_LIMIT = 200;

const heightCache = new Map<string, number>();
let heightCacheLoaded = false;

function loadHeightCache() {
  if (heightCacheLoaded) return;
  heightCacheLoaded = true;
  try {
    const raw = localStorage.getItem(HEIGHT_CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === "number" && Number.isFinite(v) && v >= 0) {
          heightCache.set(k, v);
        }
      }
    }
  } catch {
    // Ignore storage errors (private mode, quota, etc.).
  }
}

function readCachedHeight(key?: string): number | undefined {
  if (!key) return undefined;
  loadHeightCache();
  return heightCache.get(key);
}

function writeCachedHeight(key: string | undefined, value: number) {
  if (!key) return;
  loadHeightCache();
  heightCache.delete(key);
  heightCache.set(key, value);
  while (heightCache.size > HEIGHT_CACHE_LIMIT) {
    const oldest = heightCache.keys().next().value;
    if (oldest === undefined) break;
    heightCache.delete(oldest);
  }
  try {
    localStorage.setItem(HEIGHT_CACHE_KEY, JSON.stringify(Object.fromEntries(heightCache)));
  } catch {
    // Ignore storage errors.
  }
}

function stripPrefix(namespaced: string): string {
  const idx = namespaced.indexOf("__");
  return idx >= 0 ? namespaced.slice(idx + 2) : namespaced;
}

// The colors and fonts of Dory under the names of the MCP Apps standard.
const themeVariables = () => ({
  "--color-background-primary": paletteColor("--dory-visual-page"),
  "--color-background-secondary": paletteColor("--dory-visual-surface"),
  "--color-text-primary": paletteColor("--dory-visual-text"),
  "--color-text-secondary": paletteColor("--dory-visual-muted"),
  "--color-border-primary": paletteColor("--dory-visual-border"),
  "--font-sans": uiFontStack(),
  "--font-mono": terminalFontStack(),
});

function parseToolInput(raw?: string, toolName?: string): unknown {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw);
    // Deferred tool_call wraps the real tool arguments as { name, arguments }.
    if (
      toolName === "tool_call" &&
      parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      "arguments" in parsed
    ) {
      return (parsed as Record<string, unknown>).arguments;
    }
    return parsed;
  } catch {
    return undefined;
  }
}

type ViewMode = "inline" | "docked" | "fullscreen";

type DockRect = { top: number; left: number; width: number; height: number };

export function McpAppCard({ m, threadId }: { m: Message; threadId?: string }) {
  const [dark] = useTheme();
  const sans = useUiFont();
  const mono = useTerminalFont();
  const ref = mcpAppRef(m);
  const figureRef = useRef<HTMLElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const hostRef = useRef<McpAppHost | null>(null);
  const toolsRef = useRef<Map<string, ConnectorToolMeta>>(new Map());
  const toolsReadyRef = useRef<Promise<void>>(Promise.resolve());

  const cacheKey = ref?.attachment_id || m.id;
  const cachedHeight = readCachedHeight(cacheKey);
  const [height, setHeight] = useState(cachedHeight && cachedHeight > 0 ? cachedHeight : DEFAULT_HEIGHT);
  const [visible, setVisible] = useState(cachedHeight !== 0);
  const [painted, setPainted] = useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>("inline");
  const sizeReportedRef = useRef(false);
  const sizeTimerRef = useRef<number | undefined>(undefined);
  const [dockRect, setDockRect] = useState<DockRect | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirmation | null>(null);
  const snapshotRef = useRef<{ input?: unknown; result?: unknown } | null>(null);
  const viewModeRef = useRef<ViewMode>(viewMode);
  viewModeRef.current = viewMode;
  const darkRef = useRef(dark);
  darkRef.current = dark;

  const expanded = viewMode !== "inline";

  // Load exact tool input/result snapshot saved by Dory's gateway (provider-agnostic).
  useEffect(() => {
    if (!ref?.attachment_id || !threadId) return;
    let active = true;
    fetch(`/api/threads/${encodeURIComponent(threadId)}/attachments/${encodeURIComponent(ref.attachment_id)}`, {
      credentials: "same-origin",
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!active || !data || typeof data !== "object") return;
        snapshotRef.current = { input: data.input, result: data.result };
        hostRef.current?.setToolData(data.input, data.result);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [ref?.attachment_id, threadId]);

  // Load connector tool metadata once so we know readOnlyHint / destructiveHint.
  useEffect(() => {
    if (!ref) return;
    let active = true;
    const load = fetch(`/api/connectors/${encodeURIComponent(ref.connector_id)}/tools`, { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!active || !Array.isArray(data?.tools)) return;
        const map = new Map<string, ConnectorToolMeta>();
        for (const t of data.tools as ConnectorToolMeta[]) {
          map.set(t.name, t);
          map.set(stripPrefix(t.name), t);
        }
        toolsRef.current = map;
      })
      .catch(() => {});
    toolsReadyRef.current = load;
    return () => {
      active = false;
    };
  }, [ref?.connector_id]);

  const requestConfirmation = useCallback(
    (tool: string, args: Record<string, unknown>, destructive: boolean) =>
      new Promise<boolean>((resolve) => {
        setPendingConfirm({ tool, args, destructive, resolve });
      }),
    [],
  );

  const buildHostContext = useCallback(() => {
    const mode: McpAppDisplayMode = viewModeRef.current === "inline" ? "inline" : "fullscreen";
    const isDark = darkRef.current;
    const body = bodyRef.current;
    const frame = frameRef.current;
    return {
      theme: (isDark ? "dark" : "light") as "dark" | "light",
      displayMode: mode,
      availableDisplayModes: ["inline", "fullscreen"] as McpAppDisplayMode[],
      containerDimensions:
        mode === "fullscreen"
          ? {
              width: body?.clientWidth || window.innerWidth,
              height: body?.clientHeight || Math.max(320, window.innerHeight - 64),
            }
          : { width: frame?.clientWidth || 640, maxHeight: MAX_INLINE_HEIGHT },
      platform: "web" as const,
      locale: navigator.language,
      styles: { variables: themeVariables() },
    };
  }, []);

  // Moving an iframe in the page reloads it, so the expanded app stays in its
  // message and follows a box: docked, the thread's visible scroller, above the
  // composer; in full screen, the whole section beside the sidebar. The side panel
  // holds its fixed children, so there the app fills the panel and measures from it.
  useLayoutEffect(() => {
    if (viewMode === "inline") {
      setDockRect(null);
      return;
    }
    const panel = figureRef.current?.closest<HTMLElement>("[data-contained]");
    const scroller = viewMode === "fullscreen" && panel ? panel : figureRef.current?.closest<HTMLElement>(viewMode === "docked" ? "[data-scroller]" : '[data-area="main"]');
    if (!scroller) {
      setViewMode("fullscreen");
      return;
    }
    const update = () => {
      const r = scroller.getBoundingClientRect();
      const from = panel?.getBoundingClientRect() ?? { top: 0, left: 0 };
      setDockRect({ top: r.top + scroller.clientTop - from.top, left: r.left + scroller.clientLeft - from.left, width: scroller.clientWidth, height: scroller.clientHeight });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(scroller);
    window.addEventListener("resize", update);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [viewMode]);

  // Close expanded mode on Escape, and close docked mode when clicking outside.
  useEffect(() => {
    if (!expanded) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setViewMode("inline");
    };
    window.addEventListener("keydown", onKeyDown);
    if (viewMode !== "docked") {
      return () => window.removeEventListener("keydown", onKeyDown);
    }
    const onPointerDown = (e: PointerEvent) => {
      if (cardRef.current && !cardRef.current.contains(e.target as Node)) {
        setViewMode("inline");
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [expanded, viewMode]);

  useEffect(() => {
    if (!ref) return;
    const host = createMcpAppHost({
      post: (msg) => frameRef.current?.contentWindow?.postMessage(msg, "*"),
      hostContext: buildHostContext,
      toolInput: snapshotRef.current?.input ?? parseToolInput(m.tool?.input, m.tool?.tool),
      toolResult: snapshotRef.current?.result ?? (m.text ? { content: [{ type: "text", text: m.text }] } : undefined),
      onSizeChanged: ({ height: h }) => {
        if (viewModeRef.current !== "inline") return;
        if (typeof h === "number" && Number.isFinite(h)) {
          sizeReportedRef.current = true;
          if (sizeTimerRef.current !== undefined) window.clearTimeout(sizeTimerRef.current);
          sizeTimerRef.current = window.setTimeout(() => {
            sizeTimerRef.current = undefined;
            if (h <= 0) {
              writeCachedHeight(cacheKey, 0);
              setVisible(false);
              setPainted(false);
            } else {
              const clamped = Math.min(MAX_INLINE_HEIGHT, Math.max(MIN_HEIGHT, Math.ceil(h)));
              writeCachedHeight(cacheKey, clamped);
              setHeight(clamped);
              setVisible(true);
              setPainted(true);
            }
          }, 80);
        }
      },
      onRequestDisplayMode: (mode) => {
        setViewMode(mode === "fullscreen" ? "docked" : "inline");
        return mode;
      },
      onOpenLink: (url) => {
        window.open(url, "_blank", "noopener,noreferrer");
      },
      onReadResource: async (uri) => {
        const res = await fetch(
          `/api/connectors/${encodeURIComponent(ref.connector_id)}/ui-resource?uri=${encodeURIComponent(uri)}`,
          { credentials: "same-origin" },
        );
        if (!res.ok) throw new Error(`No se pudo leer el recurso (${res.status})`);
        const text = await res.text();
        return { contents: [{ uri, mimeType: res.headers.get("content-type") || "text/html", text }] };
      },
      onCallTool: async (name, args) => {
        await toolsReadyRef.current;
        const meta = toolsRef.current.get(name) ?? toolsRef.current.get(stripPrefix(name));
        if (meta?.ui_visibility && meta.ui_visibility.length > 0 && !meta.ui_visibility.includes("app")) {
          throw new Error(`La herramienta ${name} no está permitida desde la interfaz`);
        }
        const readOnly = meta?.annotations?.read_only_hint === true;
        const destructive = meta?.annotations?.destructive_hint === true;
        const appOnly =
          Array.isArray(meta?.ui_visibility) &&
          meta.ui_visibility.length === 1 &&
          meta.ui_visibility[0] === "app";
        if (!readOnly && !(appOnly && !destructive)) {
          const approved = await requestConfirmation(name, args, destructive);
          if (!approved) throw new Error("Acción cancelada por el usuario");
        }
        const res = await fetch(`/api/connectors/${encodeURIComponent(ref.connector_id)}/call`, {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tool: name, arguments: args }),
        });
        if (!res.ok) {
          const errText = await res.text().catch(() => "");
          throw new Error(errText || `Error del conector (${res.status})`);
        }
        return res.json();
      },
    });
    hostRef.current = host;

    const onMessage = (e: MessageEvent) => {
      const target = frameRef.current?.contentWindow;
      if (!target || e.source !== target) return;
      host.receive(e.data);
    };
    window.addEventListener("message", onMessage);
    // Fallback for apps that never emit ui/notifications/size-changed.
    const fallbackTimer =
      cachedHeight === 0
        ? undefined
        : window.setTimeout(() => {
            if (!sizeReportedRef.current) {
              setVisible(true);
              setPainted(true);
            }
          }, 1500);
    return () => {
      if (fallbackTimer !== undefined) window.clearTimeout(fallbackTimer);
      if (sizeTimerRef.current !== undefined) {
        window.clearTimeout(sizeTimerRef.current);
        sizeTimerRef.current = undefined;
      }
      window.removeEventListener("message", onMessage);
      host.teardown();
      hostRef.current = null;
    };
  }, [ref?.connector_id, ref?.resource_uri, cacheKey, cachedHeight, buildHostContext, requestConfirmation, m.text, m.tool?.input]);

  // Notify the app whenever theme, display mode, or expanded container size changes.
  useEffect(() => {
    const id = requestAnimationFrame(() => hostRef.current?.updateHostContext());
    return () => cancelAnimationFrame(id);
  }, [dark, sans, mono, viewMode, dockRect?.width, dockRect?.height]);

  useEffect(() => {
    if (!expanded || !bodyRef.current) return;
    const ro = new ResizeObserver(() => hostRef.current?.updateHostContext());
    ro.observe(bodyRef.current);
    return () => ro.disconnect();
  }, [expanded]);

  if (!ref) return null;
  const src = `/api/connectors/${encodeURIComponent(ref.connector_id)}/ui-resource?uri=${encodeURIComponent(ref.resource_uri)}`;

  const confirmBanner = pendingConfirm ? (
    <div className="mb-2 rounded-lg border border-warning-border bg-warning-subtle p-3 text-xs text-warning-text">
      <div className="flex items-start gap-2">
        <Icon icon={ShieldWarning} className="mt-0.5 size-4 shrink-0 text-warning-text" />
        <div className="min-w-0 flex-1 space-y-1.5">
          <p className="font-medium">
            {pendingConfirm.destructive ? "Acción destructiva: " : "Confirmar acción: "}
            <code className="font-mono">{pendingConfirm.tool}</code>
          </p>
          {Object.keys(pendingConfirm.args).length > 0 && (
            <pre className="max-h-32 overflow-auto rounded bg-white/70 p-2 font-mono text-[11px] text-slate-800 dark:bg-black/30 dark:text-text">
              {JSON.stringify(pendingConfirm.args, null, 2)}
            </pre>
          )}
          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => {
                pendingConfirm.resolve(true);
                setPendingConfirm(null);
              }}
              className="rounded-md bg-warning px-2.5 py-1 text-xs font-medium text-white hover:bg-warning"
            >
              Confirmar
            </button>
            <button
              type="button"
              onClick={() => {
                pendingConfirm.resolve(false);
                setPendingConfirm(null);
              }}
              className="rounded-md border border-warning-border px-2.5 py-1 text-xs font-medium hover:bg-warning/15"
            >
              Cancelar
            </button>
          </div>
        </div>
      </div>
    </div>
  ) : null;

  const expandedStyle =
    viewMode === "docked" && dockRect
      ? {
          top: dockRect.top + 8,
          left: dockRect.left + 8,
          width: Math.max(240, dockRect.width - 16),
          height: Math.max(240, dockRect.height - 16),
        }
      : viewMode === "fullscreen" && dockRect
        ? ({
            "--box-top": `${dockRect.top}px`,
            "--box-left": `${dockRect.left}px`,
            "--box-width": `${dockRect.width}px`,
            "--box-height": `${dockRect.height}px`,
          } as CSSProperties)
        : undefined;

  return (
    <figure
      ref={figureRef}
      aria-hidden={!visible && !expanded ? true : undefined}
      className={!visible && !expanded ? "pointer-events-none h-0 overflow-hidden" : "group my-1.5"}
      style={expanded ? { height: height + 54 } : undefined}
    >
      <div
        ref={cardRef}
        style={expandedStyle}
        className={
          viewMode === "fullscreen"
            ? "fixed z-[35] flex flex-col overflow-hidden bg-white max-sm:safe-area max-sm:inset-0 sm:left-[var(--box-left)] sm:top-[var(--box-top)] sm:h-[var(--box-height)] sm:w-[var(--box-width)] sm:rounded-lg dark:bg-surface"
            : viewMode === "docked"
              ? "fixed z-30 flex flex-col overflow-hidden rounded-xl border border-slate-200/80 bg-white shadow-xl dark:border-border dark:bg-surface"
              : `relative overflow-hidden rounded-xl border transition-colors duration-150 ${
                  painted
                    ? "border-slate-200/80 bg-white dark:border-border dark:bg-surface"
                    : "shimmer-box border-slate-200/80 bg-slate-50/70 dark:border-border/80 dark:bg-surface/60"
                }`
        }
      >
        {expanded && (
          <div className={`flex shrink-0 items-center justify-between gap-2 border-b border-slate-200/70 px-3 py-1.5 dark:border-border/80 ${viewMode === "fullscreen" && hasWindowClose ? "sm:pr-28" : ""}`}>
            <figcaption className="flex min-w-0 items-center gap-1.5 text-[0.8125rem] font-medium text-slate-600 dark:text-text-secondary">
              <Icon icon={AppWindow} className="size-3.5 shrink-0 text-accent dark:text-accent-text" />
              <span className="truncate">{ref.title}</span>
            </figcaption>
            <div className="flex shrink-0 items-center gap-1">
              {viewMode === "docked" && (
                <button
                  type="button"
                  onClick={() => setViewMode("fullscreen")}
                  aria-label="Pantalla completa"
                  title="Pantalla completa"
                  className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-slate-900 dark:text-muted dark:hover:bg-raised dark:hover:text-white"
                >
                  <Icon icon={CornersOut} className="size-3.5" />
                  <span>Pantalla completa</span>
                </button>
              )}
              {viewMode === "fullscreen" && (
                <button
                  type="button"
                  onClick={() => setViewMode("docked")}
                  aria-label="Acoplar al hilo"
                  title="Acoplar al hilo"
                  className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-slate-900 dark:text-muted dark:hover:bg-raised dark:hover:text-white"
                >
                  <Icon icon={ArrowsInSimple} className="size-3.5" />
                  <span>Acoplar</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setViewMode("inline")}
                aria-label="Cerrar vista ampliada"
                title="Cerrar (Esc)"
                className="inline-flex shrink-0 items-center rounded-md p-1 text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-slate-900 dark:text-muted dark:hover:bg-raised dark:hover:text-white"
              >
                <Icon icon={X} className="size-3.5" />
              </button>
            </div>
          </div>
        )}
        {!expanded && (
          <div className="pointer-events-none absolute bottom-2 right-2 z-10 flex items-center gap-1 opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100">
            <button
              type="button"
              onClick={() => setViewMode("docked")}
              aria-label={`Ampliar ${ref.title}`}
              title="Ampliar"
              className="pointer-events-auto inline-flex items-center gap-1 rounded-md border border-slate-200/80 bg-white/90 px-2 py-1 text-xs font-medium text-slate-700 shadow-sm backdrop-blur-sm transition-colors hover:bg-white hover:text-slate-950 dark:border-border dark:bg-surface/90 dark:text-text-secondary dark:hover:bg-raised dark:hover:text-white"
            >
              <Icon icon={ArrowsOutSimple} className="size-3.5" />
              <span>Ampliar</span>
            </button>
          </div>
        )}
        <div ref={bodyRef} className={expanded ? "flex min-h-0 flex-1 flex-col" : ""}>
          {confirmBanner && <div className="px-3 pt-2">{confirmBanner}</div>}
          <iframe
            ref={frameRef}
            title={ref.title}
            sandbox="allow-scripts allow-forms allow-popups"
            loading="lazy"
            src={src}
            className={
              expanded
                ? "block h-full w-full flex-1 border-0"
                : `block w-full border-0 transition-[height,opacity] duration-200 ease-out ${painted ? "opacity-100" : "opacity-0"}`
            }
            style={expanded ? undefined : { height }}
          />
        </div>
      </div>
    </figure>
  );
}
