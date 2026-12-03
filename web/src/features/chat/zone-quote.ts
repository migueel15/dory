// A zone quote references a rectangular region of a visual view (browser now,
// visual artifacts later). It goes to the agent as plain text alongside two
// image attachments (crop + annotated context) and is recognised again by the
// chat to render a compact card with the crop thumbnail.
//
// Example:
//   Sobre una zona del navegador «Ejemplo» (https://example.com) [x .14–.39, y .33–.66]:
//
//   **Respuesta a la cita**
//
//   ¿qué es esto?

import type { NormalizedRect } from "../../lib/zone-capture.js";

export type ZoneQuoteData = {
  source: string;
  label: string;
  detail?: string;
  rect: NormalizedRect;
};

export const ZONE_CROP_FILENAME = "zona-recorte.jpg";
export const ZONE_CONTEXT_FILENAME = "zona-contexto.jpg";

export function isZoneAttachmentName(name?: string): boolean {
  return name === ZONE_CROP_FILENAME || name === ZONE_CONTEXT_FILENAME;
}

function fmtCoord(v: number): string {
  const clamped = Math.max(0, Math.min(1, v));
  const fixed = clamped.toFixed(2);
  return fixed.startsWith("0.") ? fixed.slice(1) : fixed;
}

function parseCoord(raw: string): number {
  const n = Number(raw);
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0;
}

const ZONE_QUOTE_HEADER =
  /^Sobre una zona (?:del |de )([^«]+?) «([^»]+)»(?: \(([^)]+)\))? \[x (\.\d{2}|1\.00)–(\.\d{2}|1\.00), y (\.\d{2}|1\.00)–(\.\d{2}|1\.00)\]:$/;

export function formatZoneQuote({
  source,
  label,
  detail,
  rect,
  reply,
}: {
  source: string;
  label: string;
  detail?: string;
  rect: NormalizedRect;
  reply?: string;
}): string {
  const safeSource = (source.trim() || "vista").replaceAll("«", "‹").replaceAll("»", "›");
  const prep = safeSource.toLowerCase() === "navegador" ? "del" : "de";
  const safeLabel = (label.trim() || "Sin título").replaceAll("»", "›");
  const safeDetail = detail?.trim().replaceAll(")", "）");
  const x1 = fmtCoord(rect.x);
  const x2 = fmtCoord(rect.x + rect.w);
  const y1 = fmtCoord(rect.y);
  const y2 = fmtCoord(rect.y + rect.h);
  const detailPart = safeDetail ? ` (${safeDetail})` : "";
  const head = `Sobre una zona ${prep} ${safeSource} «${safeLabel}»${detailPart} [x ${x1}–${x2}, y ${y1}–${y2}]:`;
  return reply?.trim() ? `${head}\n\n**Respuesta a la cita**\n\n${reply.trim()}` : head;
}

// readZoneQuote reads a zone quote header at lines[i].
export function readZoneQuote(lines: string[], i: number): { ref: ZoneQuoteData; last: number } | undefined {
  const m = ZONE_QUOTE_HEADER.exec(lines[i] ?? "");
  if (!m) return undefined;
  const x1 = parseCoord(m[4]);
  const x2 = parseCoord(m[5]);
  const y1 = parseCoord(m[6]);
  const y2 = parseCoord(m[7]);
  return {
    ref: {
      source: m[1],
      label: m[2],
      detail: m[3] || undefined,
      rect: {
        x: Math.min(x1, x2),
        y: Math.min(y1, y2),
        w: Math.abs(x2 - x1),
        h: Math.abs(y2 - y1),
      },
    },
    last: i,
  };
}
