import { useEffect, useRef, useState } from "react";
import { ArrowsOutSimple } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import type { Message } from "../../api/client";
import { useTerminalFont, useUiFont } from "../../lib/fonts";
import { useTheme } from "../../theme";
import { VisualLightbox } from "../../components/visual-lightbox";

// HtmlCard shows the page of a render_html call. The page is a file of the
// thread's node; the message only carries its reference, and the frame loads
// it sandboxed (opaque origin, scripts on), so it cannot reach Dory.

type Ref = { attachment_id: string; title: string; height: number };

// htmlRef finds the reference in the tool's result, whatever wraps it: plain
// JSON, an MCP result, a code-mode script output, or JSON escaped as a string
// inside any of those. Any tool whose result carries one counts as a page.
export function htmlRef(m: Message): Ref | undefined {
  if (m.role !== "tool") return undefined;
  const sources = [m.text, m.detail, m.title, m.tool?.command].filter(
    (s): s is string => typeof s === "string" && s.includes("html_render"),
  );
  if (!sources.length) return undefined;
  const valid = (r: any): Ref | undefined => typeof r?.attachment_id === "string" && /^[\w-]+$/.test(r.attachment_id) ? r : undefined;
  const walk = (v: any, depth: number): Ref | undefined => {
    if (depth > 8 || v == null) return undefined;
    if (typeof v === "string") {
      if (!v.includes("html_render")) return undefined;
      // The JSON may follow a header ("Script completed…"): try each start.
      const end = Math.max(v.lastIndexOf("}"), v.lastIndexOf("]"));
      for (let at = 0; at < end; at++) {
        if (v[at] !== "{" && v[at] !== "[") continue;
        let parsed: unknown;
        try { parsed = JSON.parse(v.slice(at, end + 1)); } catch { continue; }
        const r = walk(parsed, depth + 1);
        if (r) return r;
      }
      return undefined;
    }
    if (Array.isArray(v)) { for (const x of v) { const r = walk(x, depth + 1); if (r) return r; } return undefined; }
    if (typeof v === "object") {
      const r = valid(v.html_render);
      if (r) return r;
      for (const x of Object.values(v)) { const f = walk(x, depth + 1); if (f) return f; }
    }
    return undefined;
  };
  for (const s of sources) {
    const r = walk(s, 0);
    if (r) return r;
  }
  return undefined;
}

const MIN = 80, MAX = 20000;

export function HtmlCard({ m, threadId }: { m: Message; threadId: string }) {
  const [dark] = useTheme();
  const frame = useRef<HTMLIFrameElement>(null);
  const ref = htmlRef(m);
  const [height, setHeight] = useState(() => Math.min(2000, Math.max(MIN, ref?.height || 240)));
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (e.source === frame.current?.contentWindow && typeof e.data?.doryHtml === "number") setHeight(Math.min(MAX, Math.max(MIN, Math.ceil(e.data.doryHtml))));
    };
    window.addEventListener("message", on);
    return () => window.removeEventListener("message", on);
  }, []);
  // The page reads the fonts from the hash, so changing them does not reload it.
  const fonts = new URLSearchParams({ "dory-sans": useUiFont(), "dory-mono": useTerminalFont() });
  if (!ref || !threadId) return null;
  const src = `/api/threads/${threadId}/renders/${ref.attachment_id}?theme=${dark ? "dark" : "light"}#${fonts}`;
  return (
    <figure className="group my-1">
      <div className="mb-1 flex items-center justify-between gap-2">
        <figcaption className="min-w-0 truncate text-[0.8125rem] text-slate-500 dark:text-muted">{ref.title}</figcaption>
        <button
          type="button"
          onClick={() => setExpanded(true)}
          aria-label={`Ampliar ${ref.title}`}
          title="Ampliar"
          className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-slate-900 dark:text-muted dark:hover:bg-raised dark:hover:text-white"
        >
          <Icon icon={ArrowsOutSimple} className="size-3.5" />
          <span>Ampliar</span>
        </button>
      </div>
      <iframe ref={frame} title={ref.title} sandbox="allow-scripts allow-popups" loading="lazy"
        src={src}
        className="block w-full border-0" style={{ height }} />
      <VisualLightbox
        open={expanded}
        onClose={() => setExpanded(false)}
        title={ref.title || undefined}
        zoomable={false}
      >
        <iframe
          title={ref.title}
          sandbox="allow-scripts allow-popups"
          src={src}
          className="h-full w-full flex-1 border-0"
        />
      </VisualLightbox>
    </figure>
  );
}
