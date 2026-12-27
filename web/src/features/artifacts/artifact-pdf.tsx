import {
  ArrowsHorizontal,
  ArrowUp,
  CaretDown,
  CaretLeft,
  CaretRight,
  CaretUp,
  ChatCircle,
  CircleNotch,
  FilePdf,
  MagnifyingGlass,
  MagnifyingGlassMinus,
  MagnifyingGlassPlus,
  PencilSimple,
  SidebarSimple,
  Sparkle,
  TextAa,
  X,
} from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { useQueryClient } from "@tanstack/react-query";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api } from "../../api/client";
import { useArtifact } from "../../api/queries/artifacts";
import { useCall } from "../../api/queries/hooks";
import { qk } from "../../api/queries/keys";
import { ErrorText, iconButton } from "../../components/ui";
import { ZoneCommentLayer, type ZoneCommentSubmission } from "../../components/zone-comment";
import { mobileSendButton } from "../composer/mobile-composer";
import { useMobile } from "../../lib/use-mobile";
import { DictationMic } from "../composer/dictation-ui";
import { useLocalDictation } from "../composer/local-dictation";
import { events, useEmitter } from "../../lib/store";
import { hasWindowClose } from "../../lib/window-close";
import { captureImageZone, type NormalizedRect } from "../../lib/zone-capture";
import { submitZoneComment } from "../chat/zone-comment-submit";
import { formatPdfPageContext, loadPdfJs, openPdfDocument, parsePdfPageBody, renderPdfPageToPng } from "./pdf-utils";

export type ArtifactPdfProps = {
  id: string;
  threadId?: string;
  lead?: ReactNode;
  actions?: ReactNode;
  top?: boolean;
  bottom?: string;
  initialPage?: number;
  onPageChange?: (page: number, visiblePages: number[]) => void;
};

export function ArtifactPdf({
  id,
  threadId,
  lead,
  actions,
  top,
  bottom,
  initialPage = 1,
  onPageChange,
}: ArtifactPdfProps) {
  const qc = useQueryClient();
  const artifact = useArtifact(id);
  const a = artifact.data;

  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [loadingPdf, setLoadingPdf] = useState(true);
  const [offline, setOffline] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);

  const zoomPrefKey = top ? "dory:pdf-zoom:full" : "dory:pdf-zoom:panel";
  const initialZoomPref = useMemo(() => {
    try {
      const raw = localStorage.getItem(zoomPrefKey);
      if (raw) {
        const parsed = JSON.parse(raw) as { mode?: "fit-width" | "custom"; zoom?: number };
        if (parsed.mode === "fit-width") return { mode: "fit-width" as const, zoom: 1 };
        if (parsed.mode === "custom" && typeof parsed.zoom === "number" && parsed.zoom >= 0.4 && parsed.zoom <= 2.5) {
          return { mode: "custom" as const, zoom: parsed.zoom };
        }
      }
    } catch {
      // ignore storage errors
    }
    return top ? { mode: "custom" as const, zoom: 1.75 } : { mode: "fit-width" as const, zoom: 1 };
  }, [zoomPrefKey, top]);

  const [page, setPage] = useState(initialPage);
  const [visiblePages, setVisiblePages] = useState<number[]>([initialPage]);
  const [zoomMode, setZoomMode] = useState<"fit-width" | "custom">(initialZoomPref.mode);
  const [customZoom, setCustomZoom] = useState(initialZoomPref.zoom);

  useEffect(() => {
    try {
      localStorage.setItem(zoomPrefKey, JSON.stringify({ mode: zoomMode, zoom: customZoom }));
    } catch {
      // ignore
    }
  }, [zoomPrefKey, zoomMode, customZoom]);
  const [containerWidth, setContainerWidth] = useState(0);
  const [basePageWidth, setBasePageWidth] = useState(595);
  const [showThumbs, setShowThumbs] = useState(false);
  const [showText, setShowText] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [matchIdx, setMatchIdx] = useState(0);
  const [zoneMode, setZoneMode] = useState(false);
  const [quickMenu, setQuickMenu] = useState(false);
  const [msgOpen, setMsgOpen] = useState(false);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [renaming, setRenaming] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const rename = useCall((title: string) => api.artifacts.rename(id, title), {
    onSuccess: () => {
      setRenaming(false);
      return qc.invalidateQueries({ queryKey: qk.artifacts() });
    },
  });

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

  const zoom = useMemo(() => {
    if (zoomMode === "fit-width" && containerWidth > 4 && basePageWidth > 0) {
      const fitted = (containerWidth - 2) / basePageWidth;
      return Math.max(0.4, Math.min(2.5, Math.floor(fitted * 1000) / 1000));
    }
    return customZoom;
  }, [zoomMode, containerWidth, basePageWidth, customZoom]);

const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5];

  const stepZoom = (dir: 1 | -1) => {
    const eps = 0.005;
    let next: number;
    if (dir > 0) {
      next = ZOOM_STEPS.find((s) => s > zoom + eps) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]!;
    } else {
      next = [...ZOOM_STEPS].reverse().find((s) => s < zoom - eps) ?? ZOOM_STEPS[0]!;
    }
    setCustomZoom(next);
    setZoomMode("custom");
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
        const res = await fetch(api.artifacts.pdfUrl(id), { credentials: "include" });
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
  }, [id]);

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

  // Broadcast live page and zoneMode so the composer stays in sync (including fullscreen)
  useEffect(() => {
    events.pdfState.emit({ artifact: id, page, visiblePages, zoneMode });
  }, [id, page, visiblePages, zoneMode]);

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
    if (ev.action === "zone") setZoneMode((v) => !v);
    else if (ev.action === "explain") void runExplainPage();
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

  const handleZoneSubmit = useCallback(async (submission: ZoneCommentSubmission) => {
    if (!threadId) return;
    await submitZoneComment(threadId, submission);
    setZoneMode(false);
  }, [threadId]);

  const currentPageText = pageTexts.get(page) ?? "";
  const pageNumbers = useMemo(() => Array.from({ length: totalPages }, (_, i) => i + 1), [totalPages]);

  const isNearVisible = (p: number) => visiblePages.some((v) => Math.abs(v - p) <= 2);

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-slate-50 dark:bg-canvas">
      {/* Row 1: Title & panel actions */}
      <div className={`flex items-center gap-1.5 border-b border-slate-200/70 bg-white px-2 py-1.5 dark:border-border/70 dark:bg-surface ${top && hasWindowClose ? "pr-12" : ""}`}>
        {lead}
        <Icon icon={FilePdf} className="size-4 shrink-0 text-red-500" />
        {renaming ? (
          <form
            className="min-w-0 flex-1"
            onSubmit={(e) => {
              e.preventDefault();
              if (titleDraft.trim()) rename.mutate(titleDraft.trim());
            }}
          >
            <input
              autoFocus
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={() => setRenaming(false)}
              className="w-full rounded border border-slate-300 bg-transparent px-1.5 py-0.5 text-sm font-medium focus:outline-none dark:border-border"
            />
          </form>
        ) : (
          <button
            type="button"
            onClick={() => {
              if (!a) return;
              setTitleDraft(a.title);
              setRenaming(true);
            }}
            className="min-w-0 flex-1 truncate text-left text-sm font-medium hover:underline"
            title={a?.title}
          >
            {a?.title ?? "Cargando…"}
          </button>
        )}
        <div className="flex shrink-0 items-center gap-0.5">{actions}</div>
      </div>

      {/* Row 2: Chrome/Firefox-style PDF controls */}
      <div className="flex flex-wrap items-center justify-between gap-1 border-b border-slate-200 bg-slate-50/90 px-2 py-1 dark:border-border dark:bg-surface/80">
        {/* Left: Thumbnails + Page nav */}
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            className={`${iconButton} ${showThumbs ? "bg-slate-200/80 dark:bg-raised" : ""}`}
            title="Miniaturas"
            aria-label="Miniaturas"
            aria-pressed={showThumbs}
            onClick={() => setShowThumbs((v) => !v)}
          >
            <Icon icon={SidebarSimple} className="size-4" />
          </button>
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
                ? "font-medium text-blue-600 dark:text-blue-400"
                : "text-slate-700 hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-raised"
            }`}
            title={zoomMode === "fit-width" ? "Ajustado al ancho (clic para 100%)" : "Ajustar al ancho del panel"}
            onClick={() => {
              if (zoomMode === "fit-width") {
                setCustomZoom(1);
                setZoomMode("custom");
              } else {
                setZoomMode("fit-width");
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
          <button
            type="button"
            className={`grid size-7 place-items-center rounded transition ${
              zoomMode === "fit-width"
                ? "bg-blue-50 text-blue-600 dark:bg-blue-950/50 dark:text-blue-400"
                : "text-slate-600 hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-raised"
            }`}
            title="Ajustar al ancho"
            aria-label="Ajustar al ancho"
            aria-pressed={zoomMode === "fit-width"}
            onClick={() => setZoomMode("fit-width")}
          >
            <Icon icon={ArrowsHorizontal} className="size-3.5" />
          </button>
        </div>

        {/* Right: Search & Text */}
        <div className="flex items-center gap-0.5">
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
        </div>
      </div>

      {/* Search bar */}
      {showSearch && (
        <div className="flex items-center gap-2 border-b border-slate-200 bg-white px-3 py-1.5 text-xs dark:border-border dark:bg-surface">
          <Icon icon={MagnifyingGlass} className="size-3.5 shrink-0 text-slate-400" />
          <input
            autoFocus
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

      {(actionError || pdfError || artifact.error) && (
        <div className="px-3 py-1.5">
          <ErrorText error={actionError ?? pdfError ?? artifact.error} />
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

        <div ref={scrollRef} className={`min-w-0 flex-1 overflow-y-auto ${zoomMode === "fit-width" ? "overflow-x-hidden py-3" : "p-4"} ${bottom ?? (!top && threadId ? "pb-16" : "")}`}>
          {loadingPdf && (
            <div className="flex h-40 items-center justify-center gap-2 text-sm text-slate-500 dark:text-muted">
              <Icon icon={CircleNotch} className="size-4 animate-spin" />
              Cargando PDF…
            </div>
          )}

          {offline && (
            <div className="mx-auto my-8 max-w-md rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
              <p className="font-medium">PDF no disponible sin conexión</p>
              <p className="mt-1 text-xs opacity-80">
                El binario no está en este nodo y ningún nodo conectado lo tiene disponible ahora. El texto extraído sigue disponible en «Aa Texto» y para el agente.
              </p>
            </div>
          )}

          {doc && (
            <div className="mx-auto flex flex-col items-center gap-4">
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
            className={`w-72 shrink-0 overflow-y-auto border-l border-slate-200 bg-white p-3 text-sm dark:border-border dark:bg-surface lg:w-80 ${bottom ?? ""}`}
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
        {!top && threadId && doc && (
          <div className="pointer-events-none absolute inset-x-0 bottom-4 z-30 flex flex-col items-center gap-2 px-3">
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
                onClick={() => setZoneMode((v) => !v)}
                title={zoneMode ? "Salir de comentar zona" : "Comentar una zona del PDF"}
                aria-label={zoneMode ? "Salir de comentar zona" : "Comentar una zona del PDF"}
                aria-pressed={zoneMode}
                className={`inline-flex size-7 items-center justify-center rounded-full transition ${
                  zoneMode
                    ? "bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300"
                    : "text-slate-600 hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-raised dark:hover:text-text"
                }`}
              >
                <Icon icon={ChatCircle} weight={zoneMode ? "fill" : "regular"} className="size-4" />
              </button>
              <div className="h-4 w-px bg-slate-200 dark:bg-border-strong" />
              <button
                type="button"
                disabled={actionBusy !== null}
                onClick={() => { setQuickMenu((v) => !v); setMsgOpen(false); }}
                className="inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-blue-600 transition hover:bg-blue-50 disabled:opacity-50 dark:text-blue-400 dark:hover:bg-blue-500/15"
              >
                {actionBusy && actionBusy !== "message" ? <Icon icon={CircleNotch} className="size-3.5 animate-spin" /> : <Icon icon={Sparkle} className="size-3.5" />}
                <span>Preguntar</span>
              </button>
              {quickMenu && (
                <div className="absolute bottom-full right-0 z-30 mb-2 w-48 rounded-xl border border-slate-200 bg-white py-1 text-xs shadow-xl dark:border-border-strong dark:bg-surface dark:shadow-black/50">
                  <button type="button" onClick={runExplainPage} className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-slate-700 hover:bg-slate-100 dark:text-text dark:hover:bg-raised">
                    Explicar página {page}
                  </button>
                  <button type="button" onClick={runSummarizePage} className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-slate-700 hover:bg-slate-100 dark:text-text dark:hover:bg-raised">
                    Resumir página {page}
                  </button>
                  <button type="button" onClick={runSummarizeDoc} className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-slate-700 hover:bg-slate-100 dark:text-text dark:hover:bg-raised">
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
          <mark key={i} className="rounded bg-amber-200 px-0.5 text-slate-900 dark:bg-amber-500/40 dark:text-text">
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
  render: boolean;
  artifactId?: string;
  artifactTitle?: string;
  searchQuery?: string;
  disableTextSelect?: boolean;
  onCanvas: (pageNum: number, c: HTMLCanvasElement | null) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState<{ w: number; h: number }>({ w: 595 * scale, h: 842 * scale });
  const [spans, setSpans] = useState<TextSpan[]>([]);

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
        const vp = page.getViewport({ scale });
        setSize({ w: vp.width, h: vp.height });
        const canvas = canvasRef.current;
        if (!canvas) return;
        const hiVp = page.getViewport({ scale: scale * dpr });
        canvas.width = Math.ceil(hiVp.width);
        canvas.height = Math.ceil(hiVp.height);
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        renderTask = page.render({ canvasContext: ctx, canvas, viewport: hiVp });
        await renderTask.promise;
        if (cancelled) return;
        const tc = await page.getTextContent();
        if (cancelled) return;
        const next: TextSpan[] = [];
        for (const item of tc.items) {
          if (!("str" in item) || !item.str) continue;
          const tx = pdfjs.Util.transform(vp.transform, item.transform);
          const fontSize = Math.hypot(tx[0]!, tx[1]!) || Math.hypot(tx[2]!, tx[3]!) || 12;
          const left = tx[4]!;
          const top = tx[5]! - fontSize;
          const width = item.width ? item.width * scale : 0;
          next.push({ str: item.str, left, top, fontSize, width });
        }
        setSpans(next);
      } catch {
        // Cancelled or destroyed
      }
    })();

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [doc, pageNum, scale, render]);

  return (
    <div className="relative" style={{ width: size.w, height: size.h }}>
      <canvas
        ref={canvasRef}
        style={{ width: size.w, height: size.h }}
        className="block rounded bg-white shadow-sm ring-1 ring-slate-200 dark:ring-border"
      />
      {!disableTextSelect && spans.length > 0 && (
        <div
          className="absolute inset-0 overflow-hidden select-text"
          data-artifact-id={artifactId}
          data-artifact-title={artifactTitle}
          data-artifact-page={pageNum}
        >
          {spans.map((s, i) => {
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
                className={`selection:bg-blue-500/30 ${hit ? "rounded-xs bg-amber-300/60" : ""}`}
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
        ctx.fillStyle = "#ffffff";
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
          ? "bg-blue-50 ring-2 ring-blue-500 dark:bg-blue-950/40"
          : matched
            ? "bg-amber-50 ring-1 ring-amber-400 dark:bg-amber-950/30"
            : "hover:bg-slate-200/70 dark:hover:bg-raised"
      }`}
    >
      <canvas ref={canvasRef} className="max-w-full rounded bg-white shadow-xs" />
      <span className="text-[11px] tabular-nums text-slate-600 dark:text-text-secondary">{pageNum}</span>
    </button>
  );
}
