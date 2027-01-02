import {
  ArrowsHorizontal,
  ArrowUp,
  CaretDown,
  CaretLeft,
  CaretRight,
  CaretUp,
  ChatCircle,
  CircleNotch,
  MagnifyingGlass,
  MagnifyingGlassMinus,
  MagnifyingGlassPlus,
  PencilSimple,
  SidebarSimple,
  Sparkle,
  TextAa,
  X,
} from "@phosphor-icons/react";
import { useAnchor } from "../../lib/anchor";
import { Icon } from "../../components/icon";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, type Artifact } from "../../api/client";
import { ErrorText, iconButton, popupRow } from "../../components/ui";
import { ZoneCommentLayer } from "../../components/zone-comment";
import { mobileSendButton } from "../composer/mobile-composer";
import { useMobile } from "../../lib/use-mobile";
import { useSettled } from "../../lib/use-settled";
import { DictationMic } from "../composer/dictation-ui";
import { useLocalDictation } from "../composer/local-dictation";
import { events, useEmitter } from "../../lib/store";
import { paletteColor } from "../../lib/palette";
import { captureImageZone, type NormalizedRect } from "../../lib/zone-capture";
import { useFoldedTools } from "../thread/panel-bar";
import { PANEL_MOVE_MS } from "../thread/panel-state";
import { ArtifactHeader, floatingRoom, type ArtifactViewProps } from "./artifact-header";
import { useArtifactActions } from "./artifact-actions";
import { formatPdfPageContext, loadPdfJs, openPdfDocument, parsePdfPageBody, renderPdfPageToPng } from "./pdf-utils";

export type ArtifactPdfProps = ArtifactViewProps & {
  a?: Artifact;
  initialPage?: number;
  onPageChange?: (page: number, visiblePages: number[]) => void;
  // A file shown without being an artifact: its own header, and no extracted text.
  file?: Blob;
  header?: ReactNode;
};

const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5];

type ZoomPref = { mode: "fit-width" | "custom"; zoom: number };
// On phones the panel is as wide as the full screen, so both share a zoom.
type ZoomMode = "full" | "panel" | "phone";
const zoomKey = (mode: ZoomMode) => `dory:pdf-zoom:${mode}`;
function readZoom(mode: ZoomMode): ZoomPref {
  try {
    const saved = JSON.parse(localStorage.getItem(zoomKey(mode)) ?? "null") as Partial<ZoomPref> | null;
    if (saved?.mode === "fit-width") return { mode: "fit-width", zoom: 1 };
    if (saved?.mode === "custom" && typeof saved.zoom === "number" && saved.zoom >= 0.4 && saved.zoom <= 2.5) return { mode: "custom", zoom: saved.zoom };
  } catch {
    // ignore storage errors
  }
  return mode === "full" ? { mode: "custom", zoom: 1.75 } : { mode: "fit-width", zoom: 1 };
}

export function ArtifactPdf({
  a,
  id,
  threadId,
  lead,
  actions,
  titled,
  more,
  top,
  boxed,
  initialPage = 1,
  onPageChange,
  file,
  header,
}: ArtifactPdfProps) {
  const folded = useFoldedTools(top);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [loadingPdf, setLoadingPdf] = useState(true);
  const [offline, setOffline] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);

  const [page, setPage] = useState(initialPage);
  const [visiblePages, setVisiblePages] = useState<number[]>([initialPage]);
  // The panel and the full screen remember a zoom each.
  const mode: ZoomMode = useMobile() ? "phone" : top ? "full" : "panel";
  const [zooms, setZooms] = useState(() => ({ full: readZoom("full"), panel: readZoom("panel"), phone: readZoom("phone") }));
  const { mode: zoomMode, zoom: customZoom } = zooms[mode];
  const setZoom = (next: ZoomPref) => {
    setZooms((all) => ({ ...all, [mode]: next }));
    try { localStorage.setItem(zoomKey(mode), JSON.stringify(next)); } catch { /* per-viewer only */ }
  };
  const [containerWidth, setContainerWidth] = useState(0);
  const [basePageWidth, setBasePageWidth] = useState(595);
  const [showThumbs, setShowThumbs] = useState(false);
  const [showText, setShowText] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [matchIdx, setMatchIdx] = useState(0);
  const { active: zoneMode, setActive: setZoneMode, zone: handleZoneSubmit } = useArtifactActions();
  const [quickMenu, setQuickMenu] = useState(false);
  const quickButton = useRef<HTMLButtonElement>(null);
  const quickPanel = useRef<HTMLDivElement>(null);
  useAnchor({ open: quickMenu, trigger: quickButton, panel: quickPanel, at: "top-left", gap: 8 });
  const [msgOpen, setMsgOpen] = useState(false);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const pageRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const canvasRefs = useRef<Map<number, HTMLCanvasElement>>(new Map());
  const onPageChangeRef = useRef(onPageChange);
  onPageChangeRef.current = onPageChange;

  // Stable canvas registration callback so memoized pages don't re-register.
  const handleCanvas = useCallback((pageNum: number, c: HTMLCanvasElement | null) => {
    if (c) canvasRefs.current.set(pageNum, c);
    else canvasRefs.current.delete(pageNum);
  }, []);

  const lastPageRef = useRef(initialPage);
  const lastVisibleKeyRef = useRef(String(initialPage));
  const lastPersistPageRef = useRef(initialPage);
  const lastPersistVisibleKeyRef = useRef(String(initialPage));
  const pageChangeTimer = useRef<number | null>(null);

  // Debounced persistence of the current page and visible pages.
  const emitPageChange = useCallback((nextPage: number, vis: number[]) => {
    if (pageChangeTimer.current !== null) window.clearTimeout(pageChangeTimer.current);
    pageChangeTimer.current = window.setTimeout(() => {
      pageChangeTimer.current = null;
      onPageChangeRef.current?.(nextPage, vis);
    }, 300);
  }, []);

  useEffect(() => () => {
    if (pageChangeTimer.current !== null) window.clearTimeout(pageChangeTimer.current);
  }, []);

  // Deduplicate page/visible updates before touching state or persistence.
  const commitPage = useCallback((nextPage: number, vis: number[]) => {
    const visKey = vis.join(",");
    if (nextPage !== lastPageRef.current) {
      lastPageRef.current = nextPage;
      setPage(nextPage);
    }
    if (visKey !== lastVisibleKeyRef.current) {
      lastVisibleKeyRef.current = visKey;
      setVisiblePages(vis);
    }
    if (nextPage !== lastPersistPageRef.current || visKey !== lastPersistVisibleKeyRef.current) {
      lastPersistPageRef.current = nextPage;
      lastPersistVisibleKeyRef.current = visKey;
      emitPageChange(nextPage, vis);
    }
  }, [emitPageChange]);

  const metaPages = useMemo(() => {
    const m = a?.metadata as { pages?: number } | undefined;
    return typeof m?.pages === "number" ? m.pages : 0;
  }, [a?.metadata]);
  const totalPages = doc?.numPages ?? metaPages;

  // Measure natural width of page 1 for fit-to-width scaling
  useEffect(() => {
    if (!doc) return;
    let cancelled = false;
    void doc.getPage(1).then((p) => {
      if (!cancelled) setBasePageWidth(p.getViewport({ scale: 1 }).width || 595);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [doc]);

  // Track scroll container width with ResizeObserver so fit-to-width adapts live
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => setContainerWidth(el.clientWidth);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // While the panel grows or shrinks the pages go straight to the size they will
  // have, at the same pace; without a width known from before they follow it.
  const resizing = useSettled(mode, PANEL_MOVE_MS) !== mode;
  const widths = useRef<Partial<Record<ZoomMode, number>>>({});
  useEffect(() => { if (!resizing && containerWidth > 4) widths.current[mode] = containerWidth; }, [resizing, mode, containerWidth]);
  const fitWidth = (resizing && widths.current[mode]) || containerWidth;
  const easing = resizing && (zoomMode === "custom" || !!widths.current[mode]);
  const zoom = useMemo(() => {
    if (zoomMode === "fit-width" && fitWidth > 4 && basePageWidth > 0) {
      const fitted = (fitWidth - 2) / basePageWidth;
      return Math.max(0.4, Math.min(2.5, Math.floor(fitted * 1000) / 1000));
    }
    return customZoom;
  }, [zoomMode, fitWidth, basePageWidth, customZoom]);

  // The line at the top of the view stays there while the pages change size.
  const shownMode = useRef(mode);
  useLayoutEffect(() => {
    const view = scrollRef.current;
    if (!view || shownMode.current === mode) return;
    shownMode.current = mode;
    const top = view.getBoundingClientRect().top;
    const el = [...pageRefs.current.entries()].sort(([a], [b]) => a - b).map(([, el]) => el).find((el) => el.getBoundingClientRect().bottom > top);
    if (!el) return;
    const box = el.getBoundingClientRect();
    const part = (top - box.top) / box.height;
    const until = performance.now() + PANEL_MOVE_MS;
    let frame = 0;
    const keep = () => {
      const now = el.getBoundingClientRect();
      view.scrollTop += now.top + part * now.height - view.getBoundingClientRect().top;
      if (performance.now() < until) frame = requestAnimationFrame(keep);
    };
    keep();
    return () => cancelAnimationFrame(frame);
  }, [mode]);

  const stepZoom = (dir: 1 | -1) => {
    const eps = 0.005;
    let next: number;
    if (dir > 0) {
      next = ZOOM_STEPS.find((s) => s > zoom + eps) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]!;
    } else {
      next = [...ZOOM_STEPS].reverse().find((s) => s < zoom - eps) ?? ZOOM_STEPS[0]!;
    }
    setZoom({ mode: "custom", zoom: next });
  };

  const pageTexts = useMemo(() => parsePdfPageBody(a?.body ?? ""), [a?.body]);

  // Load PDF binary from backend
  useEffect(() => {
    let cancelled = false;
    let loaded: PDFDocumentProxy | null = null;
    setLoadingPdf(true);
    setOffline(false);
    setPdfError(null);
    setDoc(null);

    (async () => {
      try {
        const res = file ? new Response(file) : await fetch(api.artifacts.pdfUrl(id), { credentials: "include" });
        if (res.status === 404) {
          if (!cancelled) {
            setOffline(true);
            setLoadingPdf(false);
          }
          return;
        }
        if (!res.ok) {
          throw new Error(`Error cargando PDF (${res.status})`);
        }
        const buf = await res.arrayBuffer();
        if (cancelled) return;
        loaded = await openPdfDocument(buf);
        if (cancelled) {
          void (loaded as { destroy?: () => Promise<void> }).destroy?.();
          return;
        }
        setDoc(loaded);
        setLoadingPdf(false);
      } catch (err) {
        if (!cancelled) {
          setPdfError(err instanceof Error ? err.message : String(err));
          setLoadingPdf(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      if (loaded) void (loaded as { destroy?: () => Promise<void> }).destroy?.();
    };
  }, [id, file]);

  // Jump to a specific 1-based page
  const goToPage = useCallback((target: number) => {
    const clamped = Math.max(1, Math.min(totalPages || target, target));
    commitPage(clamped, [clamped]);
    const el = pageRefs.current.get(clamped);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [totalPages, commitPage]);

  // Listen for live pdfGoto events (from MCP artifact_pdf_goto or chat "p. N" links)
  useEmitter(events.pdfGoto, (ev) => {
    if (ev.artifact && ev.artifact !== id) return;
    if (ev.thread && threadId && ev.thread !== threadId) return;
    goToPage(ev.page);
  });

  // Track visible pages via IntersectionObserver
  useEffect(() => {
    const root = scrollRef.current;
    if (!root || !totalPages) return;
    const ratios = new Map<number, number>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const p = Number((e.target as HTMLElement).dataset.pdfPage);
          if (!p) continue;
          if (e.isIntersecting) ratios.set(p, e.intersectionRatio);
          else ratios.delete(p);
        }
        if (ratios.size === 0) return;
        const vis = [...ratios.keys()].sort((x, y) => x - y);
        let best = vis[0]!;
        let bestR = -1;
        for (const [p, r] of ratios) {
          if (r > bestR) {
            bestR = r;
            best = p;
          }
        }
        commitPage(best, vis);
      },
      { root, threshold: [0.1, 0.35, 0.6, 0.9] },
    );
    for (const el of pageRefs.current.values()) io.observe(el);
    return () => io.disconnect();
  }, [doc, totalPages, showThumbs, showText, commitPage]);

  // Search matches across pages (case & diacritics insensitive)
  const norm = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const searchMatches = useMemo(() => {
    const q = norm(searchQuery.trim());
    if (!q) return [] as number[];
    const pages: number[] = [];
    for (let p = 1; p <= totalPages; p++) {
      const txt = norm(pageTexts.get(p) ?? "");
      if (txt.includes(q)) pages.push(p);
    }
    return pages;
  }, [searchQuery, pageTexts, totalPages]);

  useEffect(() => {
    setMatchIdx(0);
    if (searchMatches.length > 0) goToPage(searchMatches[0]!);
  }, [searchQuery]); // eslint-disable-line react-hooks/exhaustive-deps

  const stepMatch = (delta: number) => {
    if (searchMatches.length === 0) return;
    const next = (matchIdx + delta + searchMatches.length) % searchMatches.length;
    setMatchIdx(next);
    goToPage(searchMatches[next]!);
  };

  // Quick actions
  const runExplainPage = async () => {
    if (!threadId || !a) return;
    setQuickMenu(false);
    setActionBusy("explain");
    setActionError(null);
    try {
      const fileIds: string[] = [];
      if (doc) {
        const png = await renderPdfPageToPng(doc, page, 1.5);
        const uploaded = await api.upload(threadId, png);
        fileIds.push(uploaded.id);
      }
      const ctx = formatPdfPageContext({ id: a.id, title: a.title, page, visiblePages });
      await api.send(threadId, `${ctx}\n\nExplícame esta página.`, fileIds);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setActionBusy(null);
    }
  };

  const runSummarizePage = async () => {
    if (!threadId || !a) return;
    setQuickMenu(false);
    setActionBusy("summarize-page");
    setActionError(null);
    try {
      const ctx = formatPdfPageContext({ id: a.id, title: a.title, page, visiblePages });
      await api.send(threadId, `${ctx}\n\nResume esta página.`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setActionBusy(null);
    }
  };

  const runSummarizeDoc = async () => {
    if (!threadId || !a) return;
    setQuickMenu(false);
    setActionBusy("summarize-doc");
    setActionError(null);
    try {
      await api.send(threadId, `Sobre el artefacto «${a.title}» (id: ${a.id}, pdf): resume el documento completo.`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setActionBusy(null);
    }
  };

  // Keep the composer in sync with the visible pages.
  useEffect(() => {
    events.pdfState.emit({ artifact: id, page, visiblePages });
  }, [id, page, visiblePages]);

  const sendPdfMessage = async (rawBody: string) => {
    const body = rawBody.trim();
    if (!threadId || !a || !body) return;
    setActionBusy("message");
    setActionError(null);
    try {
      const ctx = formatPdfPageContext({ id: a.id, title: a.title, page, visiblePages });
      await api.send(threadId, `${ctx}\n\n${body}`);
      setMsgOpen(false);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setActionBusy(null);
    }
  };

  // Listen for actions triggered from the composer toolbar
  useEmitter(events.pdfAction, (ev) => {
    if (ev.artifact !== id) return;
    if (ev.action === "explain") void runExplainPage();
    else if (ev.action === "summarize-page") void runSummarizePage();
    else if (ev.action === "summarize-doc") void runSummarizeDoc();
  });

  // Zone comment capture on the current page canvas
  const captureZone = useCallback(async (rect: NormalizedRect) => {
    if (!doc || !a) throw new Error("PDF no cargado");
    const pngFile = await renderPdfPageToPng(doc, page, 2);
    const url = URL.createObjectURL(pngFile);
    try {
      const { crop, context } = await captureImageZone(url, rect);
      return {
        crop,
        context,
        meta: {
          source: `pdf:${a.id}`,
          label: `${a.title} · p. ${page}`,
          detail: `Sobre el artefacto «${a.title}» (id: ${a.id}, pdf): página ${page}`,
        },
      };
    } finally {
      URL.revokeObjectURL(url);
    }
  }, [doc, a, page]);

  const currentPageText = pageTexts.get(page) ?? "";
  const pageNumbers = useMemo(() => Array.from({ length: totalPages }, (_, i) => i + 1), [totalPages]);

  const isNearVisible = (p: number) => visiblePages.some((v) => Math.abs(v - p) <= 2);

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-slate-50 dark:bg-canvas">
      {header ?? <ArtifactHeader a={a} lead={lead} actions={actions} titled={titled} top={top}
        more={folded ? [
          { label: showSearch ? "Cerrar búsqueda" : "Buscar en el PDF", icon: <Icon icon={MagnifyingGlass} className="size-4" />, run: () => setShowSearch(!showSearch) },
          { label: showThumbs ? "Ocultar miniaturas" : "Ver miniaturas", icon: <Icon icon={SidebarSimple} className="size-4" />, run: () => setShowThumbs(!showThumbs) },
          { label: showText ? "Ocultar texto extraído" : "Ver texto extraído", icon: <Icon icon={TextAa} className="size-4" />, run: () => setShowText(!showText) },
          { label: "Ajustar al ancho", icon: <Icon icon={ArrowsHorizontal} className="size-4" />, run: () => setZoom({ mode: "fit-width", zoom: customZoom }) },
          ...(more ?? []),
        ] : undefined} />}

      {/* In full screen and on phones only page navigation and zoom stay in the toolbar. */}
      <div className={`flex flex-wrap items-center gap-1 border-b border-slate-200 bg-slate-50/90 px-2 py-1 dark:border-border dark:bg-surface/80 ${folded ? "justify-center sm:gap-3 max-sm:[&_button]:h-11 max-sm:[&_button]:min-w-10" : "justify-between"}`}>
        {/* Left: Thumbnails + Page nav */}
        <div className="flex items-center gap-0.5">
          {!folded && <button
            type="button"
            className={`${iconButton} ${showThumbs ? "bg-slate-200/80 dark:bg-raised" : ""}`}
            title="Miniaturas"
            aria-label="Miniaturas"
            aria-pressed={showThumbs}
            onClick={() => setShowThumbs((v) => !v)}
          >
            <Icon icon={SidebarSimple} className="size-4" />
          </button>}
          <div className="flex items-center rounded-md bg-white/80 px-0.5 ring-1 ring-slate-200/80 dark:bg-canvas/60 dark:ring-border">
            <button
              type="button"
              className="grid size-7 place-items-center rounded text-slate-600 hover:bg-slate-100 disabled:opacity-40 dark:text-text-secondary dark:hover:bg-raised"
              title="Página anterior"
              aria-label="Página anterior"
              disabled={page <= 1}
              onClick={() => goToPage(page - 1)}
            >
              <Icon icon={CaretLeft} className="size-3.5" />
            </button>
            <span className="px-1.5 text-xs tabular-nums text-slate-700 dark:text-text-secondary">
              {totalPages > 0 ? `${page} / ${totalPages}` : "—"}
            </span>
            <button
              type="button"
              className="grid size-7 place-items-center rounded text-slate-600 hover:bg-slate-100 disabled:opacity-40 dark:text-text-secondary dark:hover:bg-raised"
              title="Página siguiente"
              aria-label="Página siguiente"
              disabled={totalPages === 0 || page >= totalPages}
              onClick={() => goToPage(page + 1)}
            >
              <Icon icon={CaretRight} className="size-3.5" />
            </button>
          </div>
        </div>

        {/* Center: Zoom & Fit-to-width */}
        <div className="flex items-center gap-0.5 rounded-md bg-white/80 px-0.5 ring-1 ring-slate-200/80 dark:bg-canvas/60 dark:ring-border">
          <button
            type="button"
            className="grid size-7 place-items-center rounded text-slate-600 hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-raised"
            title="Alejar"
            aria-label="Alejar"
            onClick={() => stepZoom(-1)}
          >
            <Icon icon={MagnifyingGlassMinus} className="size-3.5" />
          </button>
          <button
            type="button"
            className={`h-7 rounded px-1.5 text-xs tabular-nums transition ${
              zoomMode === "fit-width"
                ? "font-medium text-accent-text"
                : "text-slate-700 hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-raised"
            }`}
            title={zoomMode === "fit-width" ? "Ajustado al ancho (clic para 100%)" : "Ajustar al ancho del panel"}
            onClick={() => {
              if (zoomMode === "fit-width") {
                setZoom({ mode: "custom", zoom: 1 });
              } else {
                setZoom({ mode: "fit-width", zoom: customZoom });
              }
            }}
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            className="grid size-7 place-items-center rounded text-slate-600 hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-raised"
            title="Acercar"
            aria-label="Acercar"
            onClick={() => stepZoom(1)}
          >
            <Icon icon={MagnifyingGlassPlus} className="size-3.5" />
          </button>
          {!folded && <button
            type="button"
            className={`grid size-7 place-items-center rounded transition ${
              zoomMode === "fit-width"
                ? "bg-accent-subtle text-accent-text"
                : "text-slate-600 hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-raised"
            }`}
            title="Ajustar al ancho"
            aria-label="Ajustar al ancho"
            aria-pressed={zoomMode === "fit-width"}
            onClick={() => setZoom({ mode: "fit-width", zoom: customZoom })}
          >
            <Icon icon={ArrowsHorizontal} className="size-3.5" />
          </button>}
        </div>

        {/* Right: Search & Text */}
        {!folded && !file && <div className="flex items-center gap-0.5">
          <button
            type="button"
            className={`${iconButton} ${showSearch ? "bg-slate-200/80 dark:bg-raised" : ""}`}
            title="Buscar en el PDF"
            aria-label="Buscar en el PDF"
            aria-pressed={showSearch}
            onClick={() => setShowSearch((v) => !v)}
          >
            <Icon icon={MagnifyingGlass} className="size-4" />
          </button>

          <button
            type="button"
            className={`${iconButton} ${showText ? "bg-slate-200/80 text-slate-900 dark:bg-raised dark:text-white" : ""}`}
            title="Ver texto extraído junto a la página"
            aria-label="Ver texto extraído"
            aria-pressed={showText}
            onClick={() => setShowText((v) => !v)}
          >
            <Icon icon={TextAa} className="size-4" />
          </button>
        </div>}
      </div>

      {/* Search bar */}
      {showSearch && (
        <div className="flex items-center gap-2 border-b border-slate-200 bg-white px-3 py-1.5 text-xs dark:border-border dark:bg-surface">
          <Icon icon={MagnifyingGlass} className="size-3.5 shrink-0 text-slate-400 dark:text-muted" />
          <input
            autoFocus
            data-keyboard="static"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") stepMatch(e.shiftKey ? -1 : 1);
              if (e.key === "Escape") setShowSearch(false);
            }}
            placeholder="Buscar texto en el PDF…"
            className="min-w-0 flex-1 bg-transparent focus:outline-none"
          />
          {searchQuery.trim() && (
            <span className="shrink-0 tabular-nums text-slate-500 dark:text-muted">
              {searchMatches.length > 0 ? `${matchIdx + 1} / ${searchMatches.length} págs.` : "0 coincidencias"}
            </span>
          )}
          <button type="button" className={iconButton} onClick={() => stepMatch(-1)} disabled={searchMatches.length === 0} aria-label="Anterior">
            <Icon icon={CaretUp} className="size-3.5" />
          </button>
          <button type="button" className={iconButton} onClick={() => stepMatch(1)} disabled={searchMatches.length === 0} aria-label="Siguiente">
            <Icon icon={CaretDown} className="size-3.5" />
          </button>
          <button type="button" className={iconButton} onClick={() => { setShowSearch(false); setSearchQuery(""); }} aria-label="Cerrar búsqueda">
            <Icon icon={X} className="size-3.5" />
          </button>
        </div>
      )}

      {(actionError || pdfError) && (
        <div className="px-3 py-1.5">
          <ErrorText error={actionError ?? pdfError} />
        </div>
      )}

      {/* Main content: optional thumbnails + pages + optional text split */}
      <div className="flex min-h-0 flex-1">
        {showThumbs && doc && (
          <div className="w-28 shrink-0 overflow-y-auto border-r border-slate-200 bg-slate-100/70 p-2 space-y-2 dark:border-border dark:bg-surface/60">
            {pageNumbers.map((p) => (
              <PdfThumb
                key={p}
                doc={doc}
                pageNum={p}
                active={p === page}
                matched={searchMatches.includes(p)}
                onClick={() => goToPage(p)}
              />
            ))}
          </div>
        )}

        <div ref={scrollRef} className={`min-w-0 flex-1 overflow-y-auto ${zoomMode === "fit-width" ? "overflow-x-hidden py-3" : "p-4"} ${boxed ? floatingRoom : threadId ? "pb-16" : ""}`}>
          {loadingPdf && (
            <div className="flex h-40 items-center justify-center gap-2 text-sm text-slate-500 dark:text-muted">
              <Icon icon={CircleNotch} className="size-4 animate-spin" />
              Cargando PDF…
            </div>
          )}

          {offline && (
            <div className="mx-auto my-8 max-w-md rounded-xl border border-warning-border bg-warning-subtle p-4 text-sm text-warning-text">
              <p className="font-medium">PDF no disponible sin conexión</p>
              <p className="mt-1 text-xs opacity-80">
                El binario no está en este nodo y ningún nodo conectado lo tiene disponible ahora. El texto extraído sigue disponible en «Aa Texto» y para el agente.
              </p>
            </div>
          )}

          {doc && (
            <div className="flex w-max min-w-full flex-col items-center gap-4">
              {pageNumbers.map((p) => (
                <div
                  key={p}
                  data-pdf-page={p}
                  ref={(el) => {
                    if (el) pageRefs.current.set(p, el);
                    else pageRefs.current.delete(p);
                  }}
                  className="relative"
                >
                  <PdfPageCanvas
                    doc={doc}
                    pageNum={p}
                    scale={zoom}
                    easing={easing}
                    render={isNearVisible(p)}
                    artifactId={a?.id}
                    artifactTitle={a?.title}
                    searchQuery={searchQuery}
                    disableTextSelect={zoneMode}
                    onCanvas={handleCanvas}
                  />
                  {/* Interactive zone selection layer on the active page */}
                  {zoneMode && p === page && (
                    <ZoneCommentLayer
                      active={zoneMode}
                      sourceLabel={`PDF · p. ${page}`}
                      onCancel={() => setZoneMode(false)}
                      capture={captureZone}
                      onSubmit={handleZoneSubmit}
                    />
                  )}
                  <div className="mt-1 text-center text-[11px] text-slate-400 dark:text-muted">
                    Página {p}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Split text view ("Aa Texto") */}
        {showText && (
          <div
            className={`w-72 shrink-0 overflow-y-auto border-l border-slate-200 bg-white p-3 text-sm dark:border-border dark:bg-surface lg:w-80 ${boxed ? floatingRoom : ""}`}
            data-artifact-id={a?.id}
            data-artifact-title={a?.title}
            data-artifact-page={page}
          >
            <div className="mb-2 flex items-center justify-between text-xs font-medium text-slate-500 dark:text-muted">
              <span>Texto · página {page}</span>
              {!currentPageText && (
                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] dark:bg-raised">
                  sin texto (escaneada)
                </span>
              )}
            </div>
            {currentPageText ? (
              <div className="whitespace-pre-wrap leading-relaxed text-slate-800 dark:text-text">
                <HighlightedText text={currentPageText} query={searchQuery} />
              </div>
            ) : (
              <p className="text-xs italic text-slate-400 dark:text-muted">
                Esta página no contiene texto seleccionable (página escaneada o solo imagen).
              </p>
            )}
          </div>
        )}
        {/* Floating bottom pill in side-panel mode for Message + Zone Comment + Quick Ask */}
        {!boxed && threadId && doc && (
          <div className="pill-in pointer-events-none absolute inset-x-0 bottom-4 z-30 flex flex-col items-center gap-2 px-3">
            {msgOpen && (
              <PdfQuickMessageBox
                page={page}
                busy={actionBusy === "message"}
                onSend={sendPdfMessage}
                onClose={() => setMsgOpen(false)}
              />
            )}
            <div className="pointer-events-auto relative flex items-center gap-1 rounded-full border border-slate-200/90 bg-white/95 px-1.5 py-1 shadow-lg shadow-slate-900/10 backdrop-blur-sm dark:border-border-strong dark:bg-surface/95 dark:shadow-black/50">
              <button
                type="button"
                onClick={() => { setMsgOpen((v) => !v); setQuickMenu(false); }}
                title={`Escribir mensaje sobre p. ${page}`}
                aria-label={`Escribir mensaje sobre p. ${page}`}
                aria-pressed={msgOpen}
                className={`inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition ${
                  msgOpen
                    ? "bg-slate-200/90 text-slate-900 dark:bg-raised dark:text-text"
                    : "text-slate-600 hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-raised dark:hover:text-text"
                }`}
              >
                <Icon icon={PencilSimple} className="size-3.5" />
                <span>Mensaje</span>
              </button>
              <div className="h-4 w-px bg-slate-200 dark:bg-border-strong" />
              <button
                type="button"
                onClick={() => setZoneMode(!zoneMode)}
                title={zoneMode ? "Salir de comentar zona" : "Comentar una zona del PDF"}
                aria-label={zoneMode ? "Salir de comentar zona" : "Comentar una zona del PDF"}
                aria-pressed={zoneMode}
                className={`inline-flex size-7 items-center justify-center rounded-full transition ${
                  zoneMode
                    ? "bg-accent-subtle text-accent-text"
                    : "text-slate-600 hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-raised dark:hover:text-text"
                }`}
              >
                <Icon icon={ChatCircle} weight={zoneMode ? "fill" : "regular"} className="size-4" />
              </button>
              <div className="h-4 w-px bg-slate-200 dark:bg-border-strong" />
              <button
                ref={quickButton}
                type="button"
                disabled={actionBusy !== null}
                onClick={() => { setQuickMenu((v) => !v); setMsgOpen(false); }}
                className="inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-accent-text transition hover:bg-accent-subtle disabled:opacity-50"
              >
                {actionBusy && actionBusy !== "message" ? <Icon icon={CircleNotch} className="size-3.5 animate-spin" /> : <Icon icon={Sparkle} className="size-3.5" />}
                <span>Preguntar</span>
              </button>
              {quickMenu && (
                <div ref={quickPanel} className="popup fixed z-30 w-52 p-1">
                  <button type="button" onClick={runExplainPage} className={popupRow}>
                    Explicar página {page}
                  </button>
                  <button type="button" onClick={runSummarizePage} className={popupRow}>
                    Resumir página {page}
                  </button>
                  <button type="button" onClick={runSummarizeDoc} className={popupRow}>
                    Resumir documento
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// PdfQuickMessageBox is the small floating box of the side panel that sends
// one message about what is open; placeholder names it (a page, a board).
export function PdfQuickMessageBox({
  page,
  placeholder,
  busy,
  onSend,
  onClose,
}: {
  page?: number;
  placeholder?: string;
  busy: boolean;
  onSend: (text: string) => Promise<void>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState("");
  const mobile = useMobile();
  const formRef = useRef<HTMLFormElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (formRef.current && !formRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [onClose]);
  const submit = () => {
    if (draft.trim() && !busy) void onSend(draft);
  };
  const dictation = useLocalDictation(draft, setDraft, area, { onEnter: submit });

  return (
    <form
      ref={formRef}
      onSubmit={(e) => {
        e.preventDefault();
        if (dictation.active) {
          dictation.finishAndSubmit((t) => { if (t.trim() && !busy) void onSend(t); });
          return;
        }
        submit();
      }}
      className="pointer-events-auto flex w-full max-w-sm items-center gap-1 rounded-2xl max-sm:items-end max-sm:gap-3 max-sm:rounded-[1.75rem] max-sm:p-[9px] max-sm:pl-4 border border-slate-200/90 bg-white/95 py-1.5 pl-3 pr-1.5 shadow-xl shadow-slate-900/10 backdrop-blur-sm dark:border-border-strong dark:bg-surface/95 dark:shadow-black/50"
    >
      <textarea
        ref={area}
        autoFocus
        rows={1}
        data-panel-focus
        value={dictation.value}
        readOnly={dictation.active}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          } else if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            if (dictation.active) dictation.finishAndSubmit((t) => { if (t.trim() && !busy) void onSend(t); });
            else submit();
          }
        }}
        placeholder={dictation.active ? "Escuchando…" : placeholder ?? `Mensaje sobre p. ${page}…`}
        className="min-w-0 flex-1 resize-none border-0 bg-transparent py-1 text-xs leading-5 max-sm:py-1.5 max-sm:text-[1.0625rem] max-sm:leading-6 text-slate-900 placeholder:text-slate-400 !outline-none focus:ring-0 dark:text-text dark:placeholder:text-muted"
      />
      <DictationMic round="phone" dictation={dictation} disabled={busy} />
      <button
        type="submit"
        disabled={(!draft.trim() && !dictation.active) || busy}
        aria-label={placeholder ? "Enviar mensaje" : "Enviar mensaje sobre esta página"}
        className={mobile ? mobileSendButton : iconButton}
      >
        {busy ? <Icon icon={CircleNotch} className="size-4 animate-spin" /> : <Icon icon={ArrowUp} className="size-4" />}
      </button>
    </form>
  );
}

function HighlightedText({ text, query }: { text: string; query: string }) {
  const q = query.trim();
  if (!q) return <>{text}</>;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts = text.split(new RegExp(`(${escaped})`, "gi"));
  return (
    <>
      {parts.map((part, i) =>
        part.toLowerCase() === q.toLowerCase() ? (
          <mark key={i} className="rounded bg-warning-subtle px-0.5 text-slate-900 dark:text-text">
            {part}
          </mark>
        ) : (
          <span key={i}>{part}</span>
        ),
      )}
    </>
  );
}

type TextSpan = { str: string; left: number; top: number; fontSize: number; width: number };

const PdfPageCanvas = memo(function PdfPageCanvas({
  doc,
  pageNum,
  scale,
  easing,
  render,
  artifactId,
  artifactTitle,
  searchQuery,
  disableTextSelect,
  onCanvas,
}: {
  doc: PDFDocumentProxy;
  pageNum: number;
  scale: number;
  // The size changes at the pace of the panel.
  easing: boolean;
  render: boolean;
  artifactId?: string;
  artifactTitle?: string;
  searchQuery?: string;
  disableTextSelect?: boolean;
  onCanvas: (pageNum: number, c: HTMLCanvasElement | null) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // At scale 1. The page takes a new scale at once by stretching what it has
  // drawn, and draws it again once the scale stops changing.
  const [size, setSize] = useState({ w: 595, h: 842 });
  const drawScale = useSettled(scale, easing ? PANEL_MOVE_MS : 80);
  const [text, setText] = useState<{ scale: number; spans: TextSpan[] }>({ scale, spans: [] });

  useEffect(() => {
    onCanvas(pageNum, canvasRef.current);
    return () => onCanvas(pageNum, null);
  }, [onCanvas, pageNum]);

  useEffect(() => {
    if (!render) return;
    let cancelled = false;
    let renderTask: { cancel: () => void; promise: Promise<void> } | null = null;

    (async () => {
      try {
        const [pdfjs, page] = await Promise.all([loadPdfJs(), doc.getPage(pageNum)]);
        if (cancelled) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const vp = page.getViewport({ scale: drawScale });
        setSize({ w: vp.width / drawScale, h: vp.height / drawScale });
        const hiVp = page.getViewport({ scale: drawScale * dpr });
        // It is drawn apart, so the page never goes blank in between.
        const next = document.createElement("canvas");
        next.width = Math.ceil(hiVp.width);
        next.height = Math.ceil(hiVp.height);
        const ctx = next.getContext("2d");
        if (!ctx) return;
        ctx.fillStyle = paletteColor("--color-white");
        ctx.fillRect(0, 0, next.width, next.height);
        renderTask = page.render({ canvasContext: ctx, canvas: next, viewport: hiVp });
        await renderTask.promise;
        const canvas = canvasRef.current;
        if (cancelled || !canvas) return;
        canvas.width = next.width;
        canvas.height = next.height;
        canvas.getContext("2d")?.drawImage(next, 0, 0);
        next.width = next.height = 0;
        const tc = await page.getTextContent();
        if (cancelled) return;
        const spans: TextSpan[] = [];
        for (const item of tc.items) {
          if (!("str" in item) || !item.str) continue;
          const tx = pdfjs.Util.transform(vp.transform, item.transform);
          const fontSize = Math.hypot(tx[0]!, tx[1]!) || Math.hypot(tx[2]!, tx[3]!) || 12;
          const left = tx[4]!;
          const top = tx[5]! - fontSize;
          const width = item.width ? item.width * drawScale : 0;
          spans.push({ str: item.str, left, top, fontSize, width });
        }
        setText({ scale: drawScale, spans });
      } catch {
        // Cancelled or destroyed
      }
    })();

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [doc, pageNum, drawScale, render]);

  return (
    <div className={`relative ${easing ? "transition-[width,height] duration-[260ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none" : ""}`} style={{ width: size.w * scale, height: size.h * scale }}>
      <canvas
        ref={canvasRef}
        className="block size-full rounded bg-white shadow-sm ring-1 ring-slate-200 dark:ring-border"
      />
      {!disableTextSelect && !easing && text.spans.length > 0 && (
        <div
          className="absolute left-0 top-0 origin-top-left overflow-hidden select-text"
          style={{ width: size.w * text.scale, height: size.h * text.scale, transform: text.scale === scale ? undefined : `scale(${scale / text.scale})` }}
          data-artifact-id={artifactId}
          data-artifact-title={artifactTitle}
          data-artifact-page={pageNum}
        >
          {text.spans.map((s, i) => {
            const q = searchQuery?.trim();
            const hit = !!q && s.str.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().includes(q.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase());
            return (
              <span
                key={i}
                style={{
                  position: "absolute",
                  left: s.left,
                  top: s.top,
                  fontSize: s.fontSize,
                  lineHeight: 1,
                  whiteSpace: "pre",
                  color: "transparent",
                  width: s.width > 0 ? s.width : undefined,
                }}
                className={`selection:bg-accent-mark/30 ${hit ? "rounded-xs bg-mark" : ""}`}
              >
                {s.str}
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
});

function PdfThumb({
  doc,
  pageNum,
  active,
  matched,
  onClick,
}: {
  doc: PDFDocumentProxy;
  pageNum: number;
  active: boolean;
  matched: boolean;
  onClick: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let cancelled = false;
    let task: { cancel: () => void; promise: Promise<void> } | null = null;
    (async () => {
      try {
        const page = await doc.getPage(pageNum);
        if (cancelled) return;
        const vp = page.getViewport({ scale: 0.18 });
        const canvas = canvasRef.current;
        if (!canvas) return;
        canvas.width = Math.ceil(vp.width);
        canvas.height = Math.ceil(vp.height);
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.fillStyle = paletteColor("--color-white");
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        task = page.render({ canvasContext: ctx, canvas, viewport: vp });
        await task.promise;
      } catch {
        // ignore
      }
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [doc, pageNum]);

  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full flex-col items-center gap-1 rounded-md p-1 transition ${
        active
          ? "bg-accent-subtle ring-2 ring-accent-mark"
          : matched
            ? "bg-warning-subtle ring-1 ring-warning-border"
            : "hover:bg-slate-200/70 dark:hover:bg-raised"
      }`}
    >
      <canvas ref={canvasRef} className="max-w-full rounded bg-white shadow-xs" />
      <span className="text-[11px] tabular-nums text-slate-600 dark:text-text-secondary">{pageNum}</span>
    </button>
  );
}
