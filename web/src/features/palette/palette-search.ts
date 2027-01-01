// The search of the command palette over what Dory already has in memory. Text is
// folded once when the index is built, so each keystroke only compares strings.

export type Searchable = { title: string; keywords?: string; number?: number | null };

type Row<T> = { item: T; title: string; words: string; text: string };
export type SearchIndex<T> = Row<T>[];

export const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

export const buildIndex = <T extends Searchable>(items: readonly T[]): SearchIndex<T> =>
  items.map((item) => {
    const title = fold(item.title);
    return { item, title, words: ` ${title.replace(/[^\p{L}\p{N}]+/gu, " ")}`, text: item.keywords ? `${title} ${fold(item.keywords)}` : title };
  });

// The tiers of a match, best first: the title starts with the query, its words
// start with the ones typed, the title contains them, or only the keywords do.
const TIERS = 4;
const NO_MATCH = TIERS;

function tier(row: Row<Searchable>, query: string, words: string[], number: string): number {
  if (number && row.item.number) {
    const own = String(row.item.number);
    if (own === number) return 0;
    if (own.startsWith(number)) return 1;
  }
  // "#12" only means a number.
  if (query.startsWith("#") && number) return NO_MATCH;
  if (row.title.startsWith(query)) return 0;
  if (words.every((w) => row.words.includes(` ${w}`))) return 1;
  if (words.every((w) => row.title.includes(w))) return 2;
  return words.every((w) => row.text.includes(w)) ? 3 : NO_MATCH;
}

// searchIndex returns what contains every word of the query, best match first.
// Within a tier the order of the index stays. best is the tier of the first one.
export function searchIndex<T extends Searchable>(index: SearchIndex<T>, text: string): { items: T[]; best: number } {
  const query = fold(text).trim().replace(/\s+/g, " ");
  if (!query) return { items: [], best: NO_MATCH };
  const words = query.split(" ");
  const number = /^#?(\d+)$/.exec(query)?.[1] ?? "";
  const found: T[][] = Array.from({ length: TIERS }, () => []);
  for (const row of index) {
    const t = tier(row, query, words, number);
    if (t < NO_MATCH) found[t].push(row.item);
  }
  const best = found.findIndex((items) => items.length > 0);
  return { items: found.flat(), best: best < 0 ? NO_MATCH : best };
}
