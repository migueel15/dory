import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Copy } from "@phosphor-icons/react";
import { checkVegaSpec } from "../lib/visual-blocks";
import { useTheme } from "../theme";
import { copyText } from "./ui";

// Keep in sync with palettes in internal/htmlrender/htmlrender.go.
const PALETTES = {
  light: {
    background: "#ffffff",
    foreground: "#0f172a",
    muted: "#64748b",
    card: "#f8fafc",
    border: "#e2e8f0",
    accent: "#5e6ad2",
    accentForeground: "#ffffff",
    charts: ["#5e6ad2", "#0ea5e9", "#10b981", "#f59e0b", "#ef4444", "#a855f7"],
  },
  dark: {
    background: "#0f0f11",
    foreground: "#e6e6e8",
    muted: "#9898a2",
    card: "#17171a",
    border: "#2a2a30",
    accent: "#5e6ad2",
    accentForeground: "#ffffff",
    charts: ["#7c85e0", "#38bdf8", "#34d399", "#fbbf24", "#f87171", "#c084fc"],
  },
} as const;

const FONT_SANS = '"Adwaita Sans", Inter, system-ui, sans-serif';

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

function VisualFrame({ code, children }: { code: string; children: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (await copyText(code)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };
  return (
    <div className="group relative my-4 max-w-full rounded-xl border border-slate-200/80 bg-slate-50/40 p-4 shadow-xs dark:border-border/80 dark:bg-surface/60">
      {children}
      <button
        type="button"
        onClick={copy}
        aria-label={copied ? "Copiado" : "Copiar fuente"}
        title={copied ? "Copiado" : "Copiar fuente"}
        className="absolute right-2.5 top-2.5 grid size-7 place-items-center rounded-md border border-slate-200 bg-white/85 text-slate-500 opacity-100 transition-opacity hover:text-slate-900 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100 dark:border-border dark:bg-surface/85 dark:text-muted dark:hover:text-white"
      >
        {copied ? <Check weight="regular" aria-hidden="true" className="size-4" /> : <Copy weight="regular" aria-hidden="true" className="size-4" />}
      </button>
    </div>
  );
}

function VisualError({ message, fallback }: { message: string; fallback: ReactNode }) {
  return (
    <div className="my-4">
      {fallback}
      <p className="mt-1.5 text-xs text-amber-700 dark:text-amber-400">
        No se pudo dibujar el gráfico: {message}
      </p>
    </div>
  );
}

let mermaidSeq = 0;
let lastMermaidDark: boolean | undefined;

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
  const debounced = useDebounced(code, 250, !streaming);
  const [svg, setSvg] = useState<string>();
  const [error, setError] = useState<string>();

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

        if (lastMermaidDark !== dark) {
          const p = dark ? PALETTES.dark : PALETTES.light;
          const nodeFill = dark ? "#1f1f25" : "#ffffff";
          const nodeFillAlt = dark ? "#1a1a20" : "#f1f5f9";
          const nodeBorder = dark ? "#32323c" : "#cbd5e1";
          const surface = dark ? "#17171a" : "#f8fafc";
          const line = dark ? "#6b6b78" : "#94a3b8";
          const c = p.charts;
          mermaid.initialize({
            startOnLoad: false,
            securityLevel: "strict",
            theme: "base",
            fontFamily: FONT_SANS,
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
              fontFamily: FONT_SANS,
              fontSize: "13px",
              // Gantt
              gridColor: dark ? "#2a2a32" : "#e2e8f0",
              sectionBkgColor: surface,
              altSectionBkgColor: dark ? "#1c1c21" : "#f1f5f9",
              sectionBkgColor2: dark ? "#1c1c21" : "#f1f5f9",
              taskBkgColor: dark ? "#2a2e4d" : "#e0e7ff",
              taskBorderColor: c[0],
              taskTextColor: p.foreground,
              taskTextOutsideColor: p.foreground,
              taskTextDarkColor: p.foreground,
              activeTaskBkgColor: c[0],
              activeTaskBorderColor: c[0],
              doneTaskBkgColor: dark ? "#1f2937" : "#e2e8f0",
              doneTaskBorderColor: nodeBorder,
              todayLineColor: c[3],
              // Timeline & Mindmap scale colors
              cScale0: dark ? "#252842" : "#eef2ff",
              cScale1: dark ? "#19303d" : "#e0f2fe",
              cScale2: dark ? "#17332b" : "#d1fae5",
              cScale3: dark ? "#362b19" : "#fef3c7",
              cScale4: dark ? "#381f24" : "#fee2e2",
              cScale5: dark ? "#2e223d" : "#f3e8ff",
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
              pieSectionTextColor: "#ffffff",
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
          lastMermaidDark = dark;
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
  }, [debounced, dark, streaming]);

  if (error && !streaming) return <VisualError message={error} fallback={fallback} />;
  if (!svg) return <DrawingPlaceholder label="Generando diagrama…" />;
  return (
    <VisualFrame code={code}>
      <div
        className="max-w-full overflow-x-auto [&_svg]:mx-auto [&_svg]:max-w-full"
        dangerouslySetInnerHTML={{ __html: svg }}
      />
    </VisualFrame>
  );
}

const blockedLoader = {
  load: () => Promise.reject(new Error("External URLs are blocked")),
  http: () => Promise.reject(new Error("External URLs are blocked")),
  file: () => Promise.reject(new Error("External files are blocked")),
  sanitize: () => Promise.reject(new Error("External URLs are blocked")),
};

function vegaConfig(dark: boolean) {
  const p = dark ? PALETTES.dark : PALETTES.light;
  return {
    background: "transparent",
    font: FONT_SANS,
    range: {
      category: [...p.charts],
      ordinal: [...p.charts],
    },
    mark: { color: p.charts[0] },
    title: { color: p.foreground, subtitleColor: p.muted },
    axis: {
      domainColor: p.border,
      gridColor: p.border,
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
    view: { stroke: p.border },
  };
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
  const debounced = useDebounced(code, 250, !streaming);
  const hostRef = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string>();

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
          config: vegaConfig(dark) as never,
          loader: blockedLoader as never,
        });
        if (cancelled) {
          result.view.finalize();
          return;
        }
        finalize = () => result.view.finalize();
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
  }, [debounced, dark, streaming]);

  const showError = Boolean(error && !streaming);
  return (
    <>
      {showError && <VisualError message={error!} fallback={fallback} />}
      {!ready && !showError && <DrawingPlaceholder label="Generando gráfico…" />}
      <div className={ready && !showError ? "" : "hidden"}>
        <VisualFrame code={code}>
          <div
            ref={hostRef}
            className="w-full overflow-x-auto [&_.vega-bindings]:mt-3 [&_.vega-bindings]:flex [&_.vega-bindings]:flex-wrap [&_.vega-bindings]:gap-3 [&_.vega-bindings]:border-t [&_.vega-bindings]:border-slate-200/70 [&_.vega-bindings]:pt-3 [&_.vega-bindings]:text-xs [&_.vega-bindings]:text-slate-600 dark:[&_.vega-bindings]:border-border/70 dark:[&_.vega-bindings]:text-muted [&_.vega-bind]:flex [&_.vega-bind]:items-center [&_.vega-bind]:gap-2 [&_.vega-bind_input[type=range]]:accent-accent [&_.vega-bind_select]:rounded-md [&_.vega-bind_select]:border [&_.vega-bind_select]:border-slate-200 [&_.vega-bind_select]:bg-white [&_.vega-bind_select]:px-2 [&_.vega-bind_select]:py-1 dark:[&_.vega-bind_select]:border-border dark:[&_.vega-bind_select]:bg-canvas dark:[&_.vega-bind_select]:text-white"
          />
        </VisualFrame>
      </div>
    </>
  );
}
