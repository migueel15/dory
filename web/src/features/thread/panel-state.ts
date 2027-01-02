// The side panel of a thread as plain data: its tabs and how much room they take.
export type TabKind = "reference" | "diff" | "plan" | "artifacts" | "files" | "device" | "browser" | "terminal" | "side" | "crew";
// A tab is a kind ("diff", "plan") or, for the kinds that allow several,
// "kind:<id>"; per-tab data (a custom name, the chosen device) lives in meta.
// "artifacts" is the list of the thread and "artifacts:<id>" an open artifact;
// back says it was opened from Artefactos.
export type TabMeta = { name?: string; serial?: string; floating?: boolean; terminal?: string; back?: boolean; page?: number; visiblePages?: number[] };
// full is the tab of the artifact in full screen. It stays there when the agent
// opens another tab, which waits behind it.
export type PanelState = { open: boolean; expanded?: boolean; full?: string; tabs: string[]; active: string | null; meta: Record<string, TabMeta> };

// What the panel takes to change its width, and a little more.
export const PANEL_MOVE_MS = 300;

export const artifactTab = (id: string) => `artifacts:${id}`;
export const artifactOf = (tab?: string | null) => (tab?.startsWith("artifacts:") ? tab.slice("artifacts:".length) : undefined);

// settle keeps a single full screen: an expanded panel with an artifact in
// front is that artifact in full screen, never a wider panel.
export function settle(s: PanelState): PanelState {
  if (s.full && !s.tabs.includes(s.full)) return settle({ ...s, full: undefined });
  if (s.full) return s.open && s.expanded ? s : { ...s, open: true, expanded: true };
  return s.open && s.expanded && artifactOf(s.active) ? { ...s, full: s.active! } : s;
}

// front brings a tab the user asked for, adding it if needed. In full screen it
// takes the place of what was there.
export function front(s: PanelState, tab: string, meta?: TabMeta, expanded = !!s.expanded || !!s.full): PanelState {
  return settle({
    ...s, open: true, expanded, full: undefined, active: tab,
    tabs: s.tabs.includes(tab) ? s.tabs : [...s.tabs, tab],
    meta: meta ? { ...s.meta, [tab]: { ...(artifactOf(tab) && s.meta[tab]), ...meta } } : s.meta,
  });
}

// swap turns a tab into another in the same place: the list into the artifact
// chosen in it, and back. One that was already open is not repeated.
export function swap(s: PanelState, from: string, to: string): PanelState {
  const { [from]: _, ...meta } = s.meta;
  const tabs = s.tabs.includes(to) ? s.tabs.filter((k) => k !== from) : s.tabs.map((k) => (k === from ? to : k));
  return front({ ...s, tabs, meta }, to);
}

// toggleExpanded goes in and out of full screen; out of an artifact it is back in the panel.
export function toggleExpanded(s: PanelState): PanelState {
  if (!s.full) return settle({ ...s, expanded: s.open && !s.expanded });
  const { back: _, ...meta } = s.meta[s.full] ?? {};
  return { ...s, open: true, expanded: false, full: undefined, active: s.full, meta: { ...s.meta, [s.full]: meta } };
}

// toggleOpen opens the panel, or closes it with whatever it had in full screen.
export function toggleOpen(s: PanelState): PanelState {
  return s.open || s.full ? { ...s, open: false, expanded: false, full: undefined } : { ...s, open: true };
}

// upgrade reads a panel saved when it had a single tab for every artifact.
export function upgrade(s: PanelState): PanelState {
  const { artifact, full, ...meta } = (s.meta?.artifacts ?? {}) as TabMeta & { artifact?: string; full?: boolean };
  if (!artifact) return s;
  const tab = artifactTab(artifact);
  const { artifacts: _, ...rest } = s.meta;
  return {
    ...s, full: full ? tab : undefined, active: s.active === "artifacts" ? tab : s.active,
    tabs: s.tabs.map((k) => (k === "artifacts" ? tab : k)), meta: { ...rest, [tab]: meta },
  };
}
