const norm = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const BOUNDARY = /[\s/_.:-]/;

// fuzzyScore scores how well query matches target as a subsequence (case- and
// accent-insensitive). Returns null when query is not a subsequence of target.
export function fuzzyScore(query: string, target: string): number | null {
  const q = norm(query.trim());
  if (!q) return 0;
  const t = norm(target);
  if (!t || q.length > t.length) return null;

  let qi = 0;
  let score = 0;
  let streak = 0;
  let first = -1;

  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] === q[qi]) {
      if (first === -1) first = ti;
      streak++;
      score += 10 + streak * 4;
      if (ti === 0) score += 20;
      else if (BOUNDARY.test(t[ti - 1])) score += 14;
      qi++;
    } else {
      streak = 0;
    }
  }
  if (qi < q.length) return null;
  if (t.startsWith(q)) score += 30;
  else if (t.includes(q)) score += 15;
  // Prefer earlier matches and shorter targets on ties.
  return score - first * 0.5 - (t.length - q.length) * 0.1;
}

// fuzzyFilter filters and sorts items by best fuzzyScore across fields.
// Earlier fields in the tuple get a small bonus over later ones (e.g. name over description).
export function fuzzyFilter<T>(items: T[], query: string, fields: (item: T) => (string | undefined)[]): T[] {
  const q = query.trim();
  if (!q) return items;
  const scored: { item: T; score: number }[] = [];
  for (const item of items) {
    let best: number | null = null;
    const list = fields(item);
    for (let i = 0; i < list.length; i++) {
      const f = list[i];
      if (!f) continue;
      const s = fuzzyScore(q, f);
      if (s === null) continue;
      const weighted = s - i * 8;
      if (best === null || weighted > best) best = weighted;
    }
    if (best !== null) scored.push({ item, score: best });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.map((s) => s.item);
}
