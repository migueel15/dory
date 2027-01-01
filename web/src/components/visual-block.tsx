import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ArrowsOutSimple, Check, Copy } from "@phosphor-icons/react";
import { Icon } from "./icon";
import { useUiFont } from "../lib/fonts";
import { checkVegaSpec } from "../lib/visual-blocks";
import { paletteColor } from "../lib/palette";
import { useTheme } from "../theme";
import { Select, copyText } from "./ui";
import { VisualLightbox } from "./visual-lightbox";

// The colors of diagrams and charts, from index.css, in the current theme.
const visualColors = () => ({
  surface: paletteColor("--dory-visual-surface"),
  fill: paletteColor("--dory-visual-fill"),
  fillAlt: paletteColor("--dory-visual-fill-alt"),
  border: paletteColor("--dory-visual-border"),
  grid: paletteColor("--dory-visual-grid"),
  line: paletteColor("--dory-visual-line"),
  foreground: paletteColor("--dory-visual-text"),
  muted: paletteColor("--dory-visual-muted"),
  charts: ([1, 2, 3, 4, 5, 6] as const).map((n) => paletteColor(`--dory-series-${n}`)),
});

function useDebounced(value: string, delayMs: number, immediate: boolean): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    if (immediate) {
      setDebounced(value);
      return;
    }
    const id = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(id);
  }, [value, delayMs, immediate]);
  return debounced;
}

function DrawingPlaceholder({ label }: { label: string }) {
  return (
    <div
      className="shimmer-box my-4 min-h-[220px] w-full rounded-xl border border-slate-200/80 bg-slate-50/70 dark:border-border/80 dark:bg-surface/60"
      aria-busy="true"
      aria-label={label}
    />
  );
}

function CopySourceButton({ code, className }: { code: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (await copyText(code)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };
  return (
    <button
      type="button"
      onClick={copy}
      aria-label={copied ? "Copiado" : "Copiar fuente"}
      title={copied ? "Copiado" : "Copiar fuente"}
      className={
        className ??
        "grid size-7 place-items-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-text-secondary dark:hover:bg-raised dark:hover:text-white"
      }
    >
      {copied ? (
        <Icon icon={Check} aria-hidden="true" className="size-4" />
      ) : (
        <Icon icon={Copy} aria-hidden="true" className="size-4" />
      )}
    </button>
  );
}

function VisualFrame({
  code,
  onExpand,
  children,
}: {
  code: string;
  onExpand?: () => void;
  children: ReactNode;
}) {
  return (
    <div className="group relative my-4 max-w-full rounded-xl border border-slate-200/80 bg-slate-50/40 p-4 shadow-xs dark:border-border/80 dark:bg-surface/60">
      {children}
      <div className="absolute right-2.5 top-2.5 flex items-center gap-1 opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100">
        {onExpand && (
          <button
            type="button"
            onClick={onExpand}
            aria-label="Ampliar visualización"
            title="Ampliar"
            className="grid size-7 place-items-center rounded-md border border-slate-200 bg-white/85 text-slate-500 transition-colors hover:text-slate-900 dark:border-border dark:bg-surface/85 dark:text-muted dark:hover:text-white"
          >
            <Icon icon={ArrowsOutSimple} aria-hidden="true" className="size-4" />
          </button>
        )}
        <CopySourceButton
          code={code}
          className="grid size-7 place-items-center rounded-md border border-slate-200 bg-white/85 text-slate-500 transition-colors hover:text-slate-900 dark:border-border dark:bg-surface/85 dark:text-muted dark:hover:text-white"
        />
      </div>
    </div>
  );
}

function VisualError({ message, fallback }: { message: string; fallback: ReactNode }) {
  return (
    <div className="my-4">
      {fallback}
      <p className="mt-1.5 text-xs text-warning-text">
        No se pudo dibujar el gráfico: {message}
      </p>
    </div>
  );
}

function prepareLightboxSvg(rawSvg: string): string {
  const container = document.createElement("div");
  container.innerHTML = rawSvg;
  const svg = container.querySelector("svg");
  if (!svg) return rawSvg;

  // Avoid duplicate IDs between the inline diagram and the lightbox copy.
  const id = svg.getAttribute("id");
  if (id) {
    container.innerHTML = rawSvg.split(id).join(`${id}-lightbox`);
  }

  const svg2 = container.querySelector("svg");
  if (!svg2) return container.innerHTML;

  const vb = svg2.getAttribute("viewBox")?.trim().split(/[\s,]+/).map(Number);
  if (!vb || vb.length !== 4 || !(vb[2] > 0 && vb[3] > 0)) {
    const attrW = Number.parseFloat(svg2.getAttribute("width") ?? "");
    const attrH = Number.parseFloat(svg2.getAttribute("height") ?? "");
    if (attrW > 0 && attrH > 0) {
      svg2.setAttribute("viewBox", `0 0 ${attrW} ${attrH}`);
    }
  }

  svg2.setAttribute("width", "100%");
  svg2.setAttribute("height", "100%");
  svg2.setAttribute("preserveAspectRatio", "xMidYMid meet");
  svg2.style.width = "100%";
  svg2.style.height = "100%";
  svg2.style.maxWidth = "100%";
  svg2.style.maxHeight = "100%";
  svg2.style.display = "block";

  return container.innerHTML;
}

// Diagrams that bring their own fonts instead of taking the general one.
const C4_TEXTS = ["person", "system", "system_db", "system_queue", "container", "container_db", "container_queue", "component", "component_db", "component_queue"];
const mermaidFonts = (font: string) => ({
  sequence: { actorFontFamily: font, noteFontFamily: font, messageFontFamily: font },
  journey: { taskFontFamily: font, actorFontFamily: font, noteFontFamily: font, messageFontFamily: font, titleFontFamily: font },
  c4: Object.fromEntries([...C4_TEXTS.flatMap((t) => [t, `external_${t}`]), "boundary", "message"].map((t) => [`${t}FontFamily`, font])),
});

let mermaidSeq = 0;
let lastMermaidTheme: string | undefined;

export function MermaidBlock({
  code,
  streaming,
  fallback,
}: {
  code: string;
  streaming: boolean;
  fallback: ReactNode;
}) {
  const [dark] = useTheme();
  const font = useUiFont();
  const debounced = useDebounced(code, 250, !streaming);
  const [svg, setSvg] = useState<string>();
  const [error, setError] = useState<string>();
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const trimmed = debounced.trim();
    if (!trimmed) {
      if (!streaming) setError("El bloque Mermaid está vacío.");
      return;
    }

    (async () => {
      try {
        const mod = await import("mermaid");
        const mermaid = mod.default;
        if (cancelled) return;

        const theme = `${dark}|${font}`;
        if (lastMermaidTheme !== theme) {
          const p = visualColors();
          const { fill: nodeFill, fillAlt: nodeFillAlt, border: nodeBorder, surface, line } = p;
          const c = p.charts;
          mermaid.initialize({
            startOnLoad: false,
            securityLevel: "strict",
            theme: "base",
            fontFamily: font,
            ...mermaidFonts(font),
            themeVariables: {
              darkMode: dark,
              background: surface,
              primaryColor: nodeFill,
              primaryTextColor: p.foreground,
              primaryBorderColor: nodeBorder,
              lineColor: line,
              secondaryColor: nodeFillAlt,
              tertiaryColor: surface,
              textColor: p.foreground,
              mainBkg: nodeFill,
              nodeBorder,
              clusterBkg: surface,
              clusterBorder: nodeBorder,
              titleColor: p.foreground,
              edgeLabelBackground: surface,
              fontFamily: font,
              fontSize: "13px",
              // Gantt
              gridColor: p.grid,
              sectionBkgColor: surface,
              altSectionBkgColor: nodeFillAlt,
              sectionBkgColor2: nodeFillAlt,
              taskBkgColor: paletteColor("--color-accent-subtle"),
              taskBorderColor: c[0],
              taskTextColor: p.foreground,
              taskTextOutsideColor: p.foreground,
              taskTextDarkColor: p.foreground,
              activeTaskBkgColor: c[0],
              activeTaskBorderColor: c[0],
              doneTaskBkgColor: p.grid,
              doneTaskBorderColor: nodeBorder,
              todayLineColor: c[3],
              // Timeline & Mindmap scale colors
              cScale0: paletteColor("--color-accent-subtle"),
              cScale1: paletteColor("--dory-info-subtle"),
              cScale2: paletteColor("--dory-success-subtle"),
              cScale3: paletteColor("--dory-warning-subtle"),
              cScale4: paletteColor("--dory-danger-subtle"),
              cScale5: paletteColor("--dory-merged-subtle"),
              cScalePeer0: c[0],
              cScalePeer1: c[1],
              cScalePeer2: c[2],
              cScalePeer3: c[3],
              cScalePeer4: c[4],
              cScalePeer5: c[5],
              cScaleLabel0: p.foreground,
              cScaleLabel1: p.foreground,
              cScaleLabel2: p.foreground,
              cScaleLabel3: p.foreground,
              cScaleLabel4: p.foreground,
              cScaleLabel5: p.foreground,
              // ER diagram
              attributeBackgroundColorOdd: nodeFill,
              attributeBackgroundColorEven: nodeFillAlt,
              // Pie chart
              pie1: c[0],
              pie2: c[1],
              pie3: c[2],
              pie4: c[3],
              pie5: c[4],
              pie6: c[5],
              pieTitleTextColor: p.foreground,
              pieSectionTextColor: paletteColor("--color-white"),
              pieLegendTextColor: p.muted,
              pieStrokeColor: surface,
              pieOuterStrokeColor: nodeBorder,
            },
            themeCSS: `
              * {
                filter: none !important;
              }
              .statediagram-state rect.basic, .node rect {
                rx: 8px;
                ry: 8px;
                stroke-width: 1.25px !important;
              }
              .edgeLabel, .edgeLabel p, .edgeLabel span {
                background-color: ${surface} !important;
                color: ${p.muted} !important;
                font-size: 12px !important;
              }
              .edgeLabel rect, .er.relationshipLabelBox {
                fill: ${surface} !important;
                opacity: 1 !important;
              }
              .er.relationshipLabel {
                fill: ${p.muted} !important;
                font-size: 12px !important;
              }
              .er.relationshipLine {
                stroke: ${line} !important;
                stroke-width: 1.25px !important;
              }
              marker circle {
                fill: ${surface} !important;
                stroke: ${line} !important;
                stroke-width: 1.25px !important;
              }
              marker path {
                stroke: ${line} !important;
                stroke-width: 1.25px !important;
              }
              .mindmap-edge {
                stroke: ${line} !important;
                stroke-width: 2px !important;
              }
              .timeline-node rect, .taskWrapper rect, .eventWrapper rect {
                rx: 8px;
                ry: 8px;
              }
              .transition, .flowchart-link {
                stroke-width: 1.25px !important;
              }
            `,
          });
          lastMermaidTheme = theme;
        }

        await mermaid.parse(trimmed);
        if (cancelled) return;

        const id = `dory-mermaid-${++mermaidSeq}`;
        const { svg: rendered } = await mermaid.render(id, trimmed);
        if (cancelled) return;

        setSvg(rendered);
        setError(undefined);
      } catch (err) {
        if (cancelled) return;
        if (!streaming) {
          setSvg(undefined);
          setError(err instanceof Error ? err.message : String(err));
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [debounced, dark, font, streaming]);

  if (error && !streaming) return <VisualError message={error} fallback={fallback} />;
  if (!svg) return <DrawingPlaceholder label="Generando diagrama…" />;
  return (
    <>
      <VisualFrame code={code} onExpand={() => setExpanded(true)}>
        <div
          role="button"
          tabIndex={0}
          aria-label="Ampliar diagrama"
          title="Haz clic para ampliar"
          onClick={() => setExpanded(true)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              setExpanded(true);
            }
          }}
          className="max-w-full cursor-zoom-in overflow-x-auto outline-none focus:outline-none [&_svg]:mx-auto [&_svg]:max-w-full"
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      </VisualFrame>
      <VisualLightbox
        open={expanded}
        onClose={() => setExpanded(false)}
        actions={<CopySourceButton code={code} />}
      >
        <div
          className="flex h-full w-full items-center justify-center"
          dangerouslySetInnerHTML={{ __html: expanded ? prepareLightboxSvg(svg) : "" }}
        />
      </VisualLightbox>
    </>
  );
}

const blockedLoader = {
  load: () => Promise.reject(new Error("External URLs are blocked")),
  http: () => Promise.reject(new Error("External URLs are blocked")),
  file: () => Promise.reject(new Error("External files are blocked")),
  sanitize: () => Promise.reject(new Error("External URLs are blocked")),
};

function vegaConfig(font: string) {
  const p = visualColors();
  return {
    background: "transparent",
    font,
    range: {
      category: p.charts,
      ordinal: p.charts,
    },
    mark: { color: p.charts[0] },
    title: { color: p.foreground, subtitleColor: p.muted },
    axis: {
      domainColor: p.border,
      gridColor: p.grid,
      tickColor: p.border,
      labelColor: p.muted,
      titleColor: p.foreground,
    },
    legend: {
      labelColor: p.muted,
      titleColor: p.foreground,
    },
    header: {
      labelColor: p.muted,
      titleColor: p.foreground,
    },
    view: { stroke: p.grid },
  };
}

type VegaView = {
  signal: (name: string, value?: unknown) => unknown;
  runAsync: () => Promise<unknown>;
  finalize: () => void;
};

type BoundParam =
  | {
      kind: "range";
      name: string;
      label: string;
      min: number;
      max: number;
      step: number;
      value: number;
    }
  | {
      kind: "select";
      name: string;
      label: string;
      options: { value: string; raw: unknown; label: string }[];
      value: string;
    };

const NULL_SENTINEL = "__dory_vega_null__";

function extractBoundParams(spec: Record<string, unknown>, view: VegaView): BoundParam[] | null {
  const rawParams = spec.params;
  if (!Array.isArray(rawParams) || rawParams.length === 0) return [];
  const out: BoundParam[] = [];
  for (const item of rawParams) {
    if (!item || typeof item !== "object") continue;
    const p = item as Record<string, unknown>;
    const bind = p.bind;
    if (!bind || typeof bind !== "object" || Array.isArray(bind)) continue;
    const b = bind as Record<string, unknown>;
    const name = typeof p.name === "string" ? p.name : "";
    if (!name) return null;
    const input = typeof b.input === "string" ? b.input : "";
    const label = (typeof b.name === "string" ? b.name : name).replace(/:\s*$/, "");

    if (input === "range") {
      const min = typeof b.min === "number" ? b.min : 0;
      const max = typeof b.max === "number" ? b.max : 100;
      const step = typeof b.step === "number" ? b.step : 1;
      let cur = typeof p.value === "number" ? p.value : min;
      try {
        const sig = view.signal(name);
        if (typeof sig === "number" && !Number.isNaN(sig)) cur = sig;
      } catch { /* keep default */ }
      out.push({ kind: "range", name, label, min, max, step, value: cur });
    } else if (input === "select" && Array.isArray(b.options)) {
      const labels = Array.isArray(b.labels) ? b.labels : [];
      const options = b.options.map((raw, i) => ({
        value: raw === null ? NULL_SENTINEL : String(raw),
        raw,
        label: labels[i] !== undefined ? String(labels[i]) : raw === null ? "Todas" : String(raw),
      }));
      let curRaw: unknown = p.value !== undefined ? p.value : b.options[0];
      try {
        const sig = view.signal(name);
        if (sig !== undefined) curRaw = sig;
      } catch { /* keep default */ }
      const value = curRaw === null ? NULL_SENTINEL : String(curRaw);
      out.push({ kind: "select", name, label, options, value });
    } else {
      // Unsupported bind input type: fall back to Vega's native bindings.
      return null;
    }
  }
  return out;
}

export function VegaBlock({
  code,
  streaming,
  fallback,
}: {
  code: string;
  streaming: boolean;
  fallback: ReactNode;
}) {
  const [dark] = useTheme();
  const font = useUiFont();
  const debounced = useDebounced(code, 250, !streaming);
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<VegaView | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string>();
  const [controls, setControls] = useState<BoundParam[] | null>([]);
  const [lightboxSvg, setLightboxSvg] = useState<string | null>(null);

  const openLightbox = () => {
    const svgEl = hostRef.current?.querySelector("svg");
    if (svgEl) {
      setLightboxSvg(prepareLightboxSvg(svgEl.outerHTML));
    }
  };

  useEffect(() => {
    let cancelled = false;
    let finalize: (() => void) | undefined;

    const checked = checkVegaSpec(debounced);
    if (!checked.ok) {
      if (!streaming) {
        setReady(false);
        setError(checked.error);
      }
      return;
    }

    const spec = { ...checked.spec };
    const isComposite =
      "hconcat" in spec ||
      "vconcat" in spec ||
      "concat" in spec ||
      "facet" in spec ||
      "repeat" in spec;
    if (spec.width === undefined && !isComposite) {
      spec.width = "container";
    }

    (async () => {
      try {
        const mod = await import("vega-embed");
        const vegaEmbed = mod.default;
        if (cancelled || !hostRef.current) return;

        const result = await vegaEmbed(hostRef.current, spec as never, {
          actions: false,
          renderer: "svg",
          config: vegaConfig(font) as never,
          loader: blockedLoader as never,
        });
        if (cancelled) {
          result.view.finalize();
          return;
        }
        const view = result.view as unknown as VegaView;
        viewRef.current = view;
        finalize = () => {
          viewRef.current = null;
          result.view.finalize();
        };
        setControls(extractBoundParams(spec, view));
        setReady(true);
        setError(undefined);
      } catch (err) {
        if (cancelled) return;
        if (!streaming) {
          setReady(false);
          setError(err instanceof Error ? err.message : String(err));
        }
      }
    })();

    return () => {
      cancelled = true;
      finalize?.();
    };
  }, [debounced, dark, font, streaming]);

  const updateRange = (name: string, next: number) => {
    setControls((prev) =>
      prev ? prev.map((c) => (c.kind === "range" && c.name === name ? { ...c, value: next } : c)) : prev,
    );
    const v = viewRef.current;
    if (v) {
      v.signal(name, next);
      void v.runAsync();
    }
  };

  const updateSelect = (name: string, nextValue: string, raw: unknown) => {
    setControls((prev) =>
      prev ? prev.map((c) => (c.kind === "select" && c.name === name ? { ...c, value: nextValue } : c)) : prev,
    );
    const v = viewRef.current;
    if (v) {
      v.signal(name, raw);
      void v.runAsync();
    }
  };

  const showError = Boolean(error && !streaming);
  const useCustomControls = controls !== null && controls.length > 0;
  return (
    <>
      {showError && <VisualError message={error!} fallback={fallback} />}
      {!ready && !showError && <DrawingPlaceholder label="Generando gráfico…" />}
      <div className={ready && !showError ? "" : "hidden"}>
        <VisualFrame code={code} onExpand={openLightbox}>
          <div
            ref={hostRef}
            onClick={(e) => {
              if ((e.target as HTMLElement).closest(".vega-bindings")) return;
              openLightbox();
            }}
            title="Haz clic para ampliar"
            className={`w-full cursor-zoom-in overflow-x-auto ${useCustomControls ? "[&_.vega-bindings]:hidden" : "[&_.vega-bindings]:mt-3 [&_.vega-bindings]:flex [&_.vega-bindings]:cursor-default [&_.vega-bindings]:flex-wrap [&_.vega-bindings]:gap-4 [&_.vega-bindings]:border-t [&_.vega-bindings]:border-slate-200/70 [&_.vega-bindings]:pt-3 [&_.vega-bindings]:text-xs [&_.vega-bindings]:text-slate-600 dark:[&_.vega-bindings]:border-border/70 dark:[&_.vega-bindings]:text-muted [&_.vega-bind]:flex [&_.vega-bind]:items-center [&_.vega-bind]:gap-2.5"}`}
          />
          {useCustomControls && (
            <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-3 border-t border-slate-200/70 pt-3 text-xs text-slate-600 dark:border-border/70 dark:text-muted">
              {controls.map((c) =>
                c.kind === "range" ? (
                  <label key={c.name} className="flex items-center gap-2.5">
                    <span className="shrink-0 font-medium text-slate-700 dark:text-text-secondary">{c.label}</span>
                    <input
                      type="range"
                      min={c.min}
                      max={c.max}
                      step={c.step}
                      value={c.value}
                      onChange={(e) => updateRange(c.name, Number(e.target.value))}
                      className="ui-range w-32"
                      style={{ "--fill": `${c.max > c.min ? ((c.value - c.min) / (c.max - c.min)) * 100 : 0}%` } as CSSProperties}
                    />
                    <span className="min-w-8 text-right tabular-nums text-slate-500 dark:text-muted">{c.value}</span>
                  </label>
                ) : (
                  <div key={c.name} className="flex items-center gap-2">
                    <span className="shrink-0 font-medium text-slate-700 dark:text-text-secondary">{c.label}</span>
                    <Select
                      value={c.value}
                      onChange={(val) => {
                        const opt = c.options.find((o) => o.value === val);
                        updateSelect(c.name, val, opt ? opt.raw : val);
                      }}
                      options={c.options.map((o) => ({ value: o.value, label: o.label }))}
                      className="h-7 min-w-28 text-xs"
                    />
                  </div>
                ),
              )}
            </div>
          )}
        </VisualFrame>
      </div>
      <VisualLightbox
        open={lightboxSvg !== null}
        onClose={() => setLightboxSvg(null)}
        actions={<CopySourceButton code={code} />}
      >
        {lightboxSvg && (
          <div
            className="flex h-full w-full items-center justify-center"
            dangerouslySetInnerHTML={{ __html: lightboxSvg }}
          />
        )}
      </VisualLightbox>
    </>
  );
}
