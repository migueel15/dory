import { useEffect, useRef, useState, type ReactNode } from "react";
import { checkVegaSpec } from "../lib/visual-blocks";
import { useTheme } from "../theme";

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

function DrawingPlaceholder() {
  return (
    <div className="my-3 flex min-h-24 items-center justify-center rounded-lg border border-slate-200/80 bg-slate-50/70 px-4 py-6 text-xs text-slate-500 dark:border-border dark:bg-surface/50 dark:text-muted">
      Dibujando…
    </div>
  );
}

function VisualError({ message, fallback }: { message: string; fallback: ReactNode }) {
  return (
    <div className="my-3">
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
          mermaid.initialize({
            startOnLoad: false,
            securityLevel: "strict",
            theme: "base",
            fontFamily: FONT_SANS,
            themeVariables: {
              darkMode: dark,
              background: p.background,
              primaryColor: p.card,
              primaryTextColor: p.foreground,
              primaryBorderColor: p.border,
              lineColor: p.muted,
              secondaryColor: p.card,
              tertiaryColor: p.card,
              textColor: p.foreground,
              mainBkg: p.card,
              nodeBorder: p.border,
              clusterBkg: p.card,
              clusterBorder: p.border,
              titleColor: p.foreground,
              edgeLabelBackground: p.background,
              fontFamily: FONT_SANS,
            },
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
  if (!svg) return <DrawingPlaceholder />;
  return (
    <div
      className="my-3 max-w-full overflow-x-auto rounded-lg border border-slate-200/80 bg-white/50 p-3 dark:border-border dark:bg-surface/40 [&_svg]:mx-auto [&_svg]:max-w-full"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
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

  if (error && !streaming) return <VisualError message={error} fallback={fallback} />;
  return (
    <div className="my-3 max-w-full overflow-x-auto">
      {!ready && <DrawingPlaceholder />}
      <div
        ref={hostRef}
        className={
          ready
            ? "w-full rounded-lg border border-slate-200/80 bg-white/50 p-3 dark:border-border dark:bg-surface/40 [&_.vega-bindings]:mt-2 [&_.vega-bindings]:flex [&_.vega-bindings]:flex-wrap [&_.vega-bindings]:gap-3 [&_.vega-bindings]:text-xs [&_.vega-bindings]:text-slate-600 dark:[&_.vega-bindings]:text-muted [&_.vega-bind]:flex [&_.vega-bind]:items-center [&_.vega-bind]:gap-2"
            : "hidden"
        }
      />
    </div>
  );
}
