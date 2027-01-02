// A quote keeps the text of the blocks it took (paragraphs of a document,
// lines of code), so its frame finds them again after the text changes.
export type BlockMark = { at: number; of: number; texts: string[] };

export const markBlocks = (texts: string[], { start, end }: { start: number; end: number }): BlockMark =>
  ({ at: start, of: texts.length, texts: texts.slice(start, end + 1) });

// findBlocks gives where the marked blocks are now: the closest place that
// keeps at least half of them, or null when they are gone.
export function findBlocks(texts: string[], { at, of, texts: marked }: BlockMark): { start: number; end: number } | null {
  const range = (start: number) => ({ start, end: Math.min(start + marked.length, texts.length) - 1 });
  const written = marked.filter((t) => t.trim()).length;
  let start = -1, most = 0;
  for (let i = 0; i <= Math.max(0, texts.length - marked.length); i++) {
    const same = marked.filter((t, k) => t.trim() && texts[i + k] === t).length;
    if (same > most || (same > 0 && same === most && Math.abs(i - at) < Math.abs(start - at))) { start = i; most = same; }
  }
  if (most > 0 && most * 2 >= written) return range(start);
  // Rewritten in place, or without text, like an image: it has not moved.
  return of === texts.length && at < of ? range(at) : null;
}
