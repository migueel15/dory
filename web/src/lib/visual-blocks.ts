export type VisualKind = "mermaid" | "vega-lite";

// visualKind identifies fenced code blocks that Dory renders as inline visuals.
export function visualKind(lang?: string): VisualKind | undefined {
  if (!lang) return undefined;
  const norm = lang.trim().toLowerCase();
  if (norm === "mermaid") return "mermaid";
  if (norm === "vega-lite" || norm === "vegalite") return "vega-lite";
  return undefined;
}

export type VegaSpecCheck =
  | { ok: true; spec: Record<string, unknown> }
  | { ok: false; error: string };

function hasUrlKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasUrlKey);
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k.toLowerCase() === "url") return true;
      if (hasUrlKey(v)) return true;
    }
  }
  return false;
}

// checkVegaSpec parses a Vega-Lite JSON specification and rejects any external
// URL reference (data.url, lookup.from.data.url, image marks, etc.).
export function checkVegaSpec(text: string): VegaSpecCheck {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return { ok: false, error: `JSON inválido: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "La especificación de Vega-Lite debe ser un objeto JSON." };
  }
  if (hasUrlKey(parsed)) {
    return { ok: false, error: "No se permiten URLs externas en gráficos Vega-Lite; usa datos inline en data.values." };
  }
  return { ok: true, spec: parsed as Record<string, unknown> };
}
