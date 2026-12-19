import type { EditorState } from "@codemirror/state";

// Per-file EditorState mementos (document + selection + undo history),
// keyed by scope + path. Kept in this tiny module (type-only import) so
// FilesPanel can purge entries without pulling CodeMirror into its chunk.
// Entries survive view remounts while switching tabs; the panel purges an
// entry when its tab closes, so reopening starts from disk cleanly.
const cache = new Map<string, EditorState>();

export function purgeEditorState(id: string) {
  cache.delete(id);
}

export function takeEditorState(id: string): EditorState | undefined {
  return cache.get(id);
}

export function storeEditorState(id: string, state: EditorState) {
  cache.delete(id);
  cache.set(id, state);
  while (cache.size > 50) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}
