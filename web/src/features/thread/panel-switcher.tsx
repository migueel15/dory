import { useCallback, useRef, useState, type ReactNode } from "react";
import { CaretDown, Check, Plus, SquaresFour } from "@phosphor-icons/react";
import { ContextMenu } from "../../components/context-menu";
import { Icon } from "../../components/icon";
import { popupOption } from "../../components/ui";
import { DirtyFilesDot, KindRow, PANEL_KINDS, TAB_KINDS, Unseen, kindOf, type SidePanelState, type TabKind } from "./side-panel";

// What the thread says about the tabs of its panel, the same in the row of tabs
// and in the switcher. onPick takes over opening a kind that needs more than a tab.
export type PanelTabs = { available: TabKind[]; onPick?: (kind: TabKind) => boolean; tabLabel?: (tab: string) => ReactNode; hints?: Partial<Record<TabKind, string>> };

// PanelSwitcher takes the place of the row of tabs in full screen: one button
// with the open tabs and, at the end, the way to open another. With an artifact
// in full screen the button has no name, as its title is right beside it.
export function PanelSwitcher({ panel, threadId, available, onPick, tabLabel, hints }: PanelTabs & { panel: SidePanelState; threadId: string }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const current = panel.full ? "artifacts" : panel.active;
  const name = (k: string) => tabLabel?.(k) ?? panel.label(k);
  const pick = (kind: TabKind) => { close(); if (!onPick?.(kind)) panel.show(kind, undefined, true); };
  return (
    <>
      <button ref={trigger} type="button" title="Pestañas abiertas" aria-label="Pestañas abiertas" aria-haspopup="menu" aria-expanded={open}
        onPointerDown={(e) => { if (open) e.stopPropagation(); }} onClick={() => setOpen(!open)}
        className="flex h-8 min-w-0 shrink-0 items-center gap-1.5 rounded-md px-2 text-sm font-medium text-slate-600 hover:bg-slate-100 aria-expanded:bg-slate-100 max-sm:h-11 dark:text-text-secondary dark:hover:bg-raised dark:aria-expanded:bg-raised">
        <Icon icon={SquaresFour} className="size-4" />
        {!panel.full && current && <span className="max-w-[16rem] truncate">{name(current)}</span>}
        <Icon icon={CaretDown} className="size-3.5" />
      </button>
      {open && <ContextMenu anchor={{ to: trigger, at: "bottom-right" }} label="Pestañas abiertas" submenuLabel="Abrir una pestaña" onClose={close}
        actions={[
          ...panel.tabs.map((k) => ({
            label: k,
            content: (
              <button type="button" role="menuitem" aria-current={k === current || undefined} onClick={() => panel.bring(k)}
                className={`${popupOption(k === current)} focus-visible:outline-none ${k === current ? "" : "focus-visible:bg-slate-100 dark:focus-visible:bg-raised"}`}>
                {TAB_KINDS[kindOf(k)].icon}
                <span className="min-w-0 flex-1 truncate">{name(k)}</span>
                {kindOf(k) === "terminal" && <Unseen threadId={threadId} tab={k} />}
                {kindOf(k) === "files" && <DirtyFilesDot threadId={threadId} />}
                {k === current && <Icon icon={Check} className="size-4" />}
              </button>
            ),
          })),
          {
            label: "Abrir una pestaña", icon: <Icon icon={Plus} className="size-4" />, separated: panel.tabs.length > 0,
            children: PANEL_KINDS.map((k) => ({ label: TAB_KINDS[k].label, content: <KindRow kind={k} enabled={available.includes(k)} hint={hints?.[k]} onPick={() => pick(k)} menu /> })),
          },
        ]} />}
    </>
  );
}
