// The stored body of a whiteboard: an Excalidraw scene without files. The
// server keeps one element per line and drops old deleted ones.
export type Board = { elements: Record<string, unknown>[]; appState: { viewBackgroundColor?: string; gridModeEnabled?: boolean } };

export function parseBoard(body: string): Board {
  if (!body.trim()) return { elements: [], appState: {} };
  const raw = JSON.parse(body) as Partial<Board>;
  return { elements: Array.isArray(raw.elements) ? raw.elements : [], appState: raw.appState ?? {} };
}

export function serializeBoard(elements: readonly object[], state: { viewBackgroundColor: string; gridModeEnabled?: boolean }): string {
  return JSON.stringify({
    type: "excalidraw",
    version: 2,
    elements,
    appState: { viewBackgroundColor: state.viewBackgroundColor, gridModeEnabled: !!state.gridModeEnabled },
  });
}
