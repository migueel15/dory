import type { Message } from "../../api/client";

export type Ref = { attachment_id: string; name?: string; title?: string };

// renderRef finds the reference of key in the tool's result, whatever wraps
// it: plain JSON, an MCP result, a code-mode script output, or JSON escaped as
// a string inside any of those. Any tool whose result carries one counts.
export function renderRef(m: Message, key: string): Ref | undefined {
  if (m.role !== "tool") return undefined;
  const sources = [m.text, m.detail, m.title, m.tool?.command].filter(
    (s): s is string => typeof s === "string" && s.includes(key),
  );
  if (!sources.length) return undefined;
  const valid = (r: any): Ref | undefined =>
    typeof r?.attachment_id === "string" && /^[\w-]+$/.test(r.attachment_id) ? r : undefined;
  const walk = (v: any, depth: number): Ref | undefined => {
    if (depth > 8 || v == null) return undefined;
    if (typeof v === "string") {
      if (!v.includes(key)) return undefined;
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
    if (Array.isArray(v)) {
      for (const x of v) { const r = walk(x, depth + 1); if (r) return r; }
      return undefined;
    }
    if (typeof v === "object") {
      const r = valid(v[key]);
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
