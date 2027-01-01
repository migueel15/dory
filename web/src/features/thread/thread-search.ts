type SearchableThread = {
  id: string; title: string; parent_id?: string | null; project_id?: string | null; branch?: string | null;
  archived_at?: string | null; last_activity_at?: string | null; created_at: string;
};

export type ThreadIndex<T> = { thread: T; title: string; text: string }[];

const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

// indexThreads folds the text of each root thread once, active ones first and
// then by recency, so each keystroke only compares strings. `context` adds what
// a thread is also found by, such as its project and repositories.
export function indexThreads<T extends SearchableThread>(threads: T[], context: (thread: T) => string): ThreadIndex<T> {
  const byID = new Map(threads.filter((t) => !t.parent_id).map((t) => [t.id, t]));
  return [...byID.values()]
    .sort((a, b) => Number(!!a.archived_at) - Number(!!b.archived_at) || (b.last_activity_at ?? b.created_at).localeCompare(a.last_activity_at ?? a.created_at))
    .map((thread) => {
      const title = fold(thread.title);
      return { thread, title, text: `${title} ${fold(`${thread.branch ?? ""} ${context(thread)}`)}` };
    });
}

// searchThreads returns the threads that contain every word, those with all of
// them in the title first. Within each part the order of the index stays.
export function searchThreads<T>(index: ThreadIndex<T>, query: string, limit = 20): T[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const inTitle: T[] = [], elsewhere: T[] = [];
  for (const { thread, title, text } of index) {
    if (words.every((w) => title.includes(w))) {
      if (inTitle.push(thread) === limit) return inTitle;
    } else if (elsewhere.length < limit && words.every((w) => text.includes(w))) elsewhere.push(thread);
  }
  return inTitle.concat(elsewhere).slice(0, limit);
}
