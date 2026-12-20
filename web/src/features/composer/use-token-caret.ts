import { useRef } from "react";
import type { TokenRange } from "./token-text";

// useTokenCaret makes each token of a text box behave as one character.
export function useTokenCaret(area: React.RefObject<HTMLTextAreaElement | null>, text: string, ranges: TokenRange[], setText: (text: string) => void) {
  // A selection never splits a token: an edge inside one grows to cover it,
  // and a caret inside one jumps past it in the direction it was moving.
  const lastCaret = useRef(0);
  const snapSelection = () => {
    const el = area.current;
    if (!el) return;
    const { selectionStart: s0, selectionEnd: e0, selectionDirection: dir } = el;
    let a = s0, b = e0;
    for (const r of ranges) {
      if (s0 === e0) {
        if (s0 > r.start && s0 < r.end) {
          const prev = lastCaret.current;
          a = b = prev <= r.start ? r.end : prev >= r.end ? r.start : s0 - r.start < r.end - s0 ? r.start : r.end;
        }
      } else {
        if (a > r.start && a < r.end) a = r.start;
        if (b > r.start && b < r.end) b = r.end;
      }
    }
    if (a !== s0 || b !== e0) el.setSelectionRange(a, b, dir ?? undefined);
    lastCaret.current = a === b ? a : dir === "backward" ? a : b;
  };
  // A token deletes as a whole: Backspace at its end or inside, Delete at its start or inside.
  const deleteToken = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget;
    if ((e.key !== "Backspace" && e.key !== "Delete") || el.selectionStart !== el.selectionEnd) return false;
    const at = el.selectionStart;
    const word = e.ctrlKey || e.altKey || e.metaKey;
    const reach = (r: { start: number; end: number }) => e.key === "Backspace"
      ? (at > r.start && at <= r.end) || (word && at > r.end && !text.slice(r.end, at).trim())
      : (at >= r.start && at < r.end) || (word && at < r.start && !text.slice(at, r.start).trim());
    const hit = ranges.find(reach);
    if (!hit) return false;
    e.preventDefault();
    const from = e.key === "Backspace" ? hit.start : Math.min(at, hit.start);
    const to = e.key === "Backspace" ? Math.max(at, hit.end) : hit.end;
    setText(text.slice(0, from) + text.slice(to));
    requestAnimationFrame(() => el.setSelectionRange(from, from));
    return true;
  };
  return { snapSelection, deleteToken };
}
