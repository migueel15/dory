// The side panel of a thread as plain data: its tabs and how much room they take.
export type TabKind = "reference" | "diff" | "plan" | "artifacts" | "files" | "device" | "browser" | "terminal" | "side";
// A tab is a kind ("diff", "plan") or, for the kinds that allow several,
// "kind:<id>"; per-tab data (a custom name, the chosen device) lives in meta.
// full is an artifact in full screen, and back says it was opened from Artefactos.
export type TabMeta = { name?: string; serial?: string; floating?: boolean; terminal?: string; artifact?: string; full?: boolean; back?: boolean; page?: number; visiblePages?: number[] };
export type PanelState = { open: boolean; expanded?: boolean; tabs: string[]; active: string | null; meta: Record<string, TabMeta> };

// fullArtifact is the artifact in full screen, if any. It stays there when the
// agent opens another tab, which waits behind it.
export const fullArtifact = (s: PanelState) => (s.meta.artifacts?.full && s.tabs.includes("artifacts") ? s.meta.artifacts.artifact : undefined);

const withFull = (s: PanelState, full: boolean): PanelState => (s.meta.artifacts ? { ...s, meta: { ...s.meta, artifacts: { ...s.meta.artifacts, full } } } : s);

// settle keeps a single full screen: an expanded panel with an artifact in
// front is that artifact in full screen, never a wider panel.
export function settle(s: PanelState): PanelState {
  if (!s.open) return s;
  if (fullArtifact(s)) return s.expanded ? s : { ...s, expanded: true };
  return s.expanded && s.active === "artifacts" && s.meta.artifacts?.artifact ? withFull(s, true) : s;
}

// front brings a tab the user asked for, adding it if needed. In full screen it
// takes the place of what was there.
export function front(s: PanelState, tab: string, meta?: TabMeta, expanded = !!s.expanded || !!fullArtifact(s)): PanelState {
  const rest = withFull(s, false);
  return settle({
    ...rest, open: true, expanded, active: tab,
    tabs: s.tabs.includes(tab) ? s.tabs : [...s.tabs, tab],
    meta: meta ? { ...rest.meta, [tab]: meta } : rest.meta,
  });
}

// toggleExpanded goes in and out of full screen; out of an artifact it is back in the panel.
export function toggleExpanded(s: PanelState): PanelState {
  if (fullArtifact(s)) {
    const { back: _, ...artifacts } = s.meta.artifacts!;
    return { ...s, open: true, expanded: false, active: "artifacts", meta: { ...s.meta, artifacts: { ...artifacts, full: false } } };
  }
  return settle({ ...s, expanded: s.open && !s.expanded });
}

// toggleOpen opens the panel, or closes it with whatever it had in full screen.
export function toggleOpen(s: PanelState): PanelState {
  return s.open || fullArtifact(s) ? { ...withFull(s, false), open: false, expanded: false } : { ...s, open: true };
}
