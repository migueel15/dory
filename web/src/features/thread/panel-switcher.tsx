import { useCallback, useRef, useState, type ReactNode } from "react";
import { CaretDown, Check, Plus, X } from "@phosphor-icons/react";
import { ContextMenu } from "../../components/context-menu";
import { Icon } from "../../components/icon";
import { popupOption } from "../../components/ui";
import { DirtyFilesDot, KindRow, PANEL_KINDS, TAB_KINDS, Unseen, kindOf, type SidePanelState, type TabKind } from "./side-panel";

// What the thread says about the tabs of its panel, the same in the row of tabs
// and in the switcher: the name and icon of the ones that are not just their kind.
// onPick takes over opening a kind that needs more than a tab, and onCloseTab
// ends what a tab was running before it goes.
export type PanelTabs = { available: TabKind[]; onPick?: (kind: TabKind) => boolean; onCloseTab?: (tab: string) => void; tabLabel?: (tab: string) => ReactNode; tabIcon?: (tab: string) => ReactNode; hints?: Partial<Record<TabKind, string>> };

// PanelSwitcher takes the place of the row of tabs in full screen and on phones:
// one button with the icon and name of the tab in front, that lists the open
// ones, each with its X, and, at the end, the way to open another.
export function PanelSwitcher({ panel, threadId, available, onPick, onCloseTab, tabLabel, tabIcon, hints }: PanelTabs & { panel: SidePanelState; threadId: string }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const current = panel.full ?? panel.active;
  const name = (k: string) => tabLabel?.(k) ?? panel.label(k);
  const icon = (k: string) => tabIcon?.(k) ?? TAB_KINDS[kindOf(k)].icon;
  const pick = (kind: TabKind) => { close(); if (!onPick?.(kind)) panel.show(kind, undefined, true); };
  const closeName = (k: string) => { const n = name(k); return `Cerrar ${typeof n === "string" ? n : panel.label(k)}`; };
  return (
    <>
      <button ref={trigger} type="button" title="Pestañas abiertas" aria-haspopup="menu" aria-expanded={open}
        onPointerDown={(e) => { if (open) e.stopPropagation(); }} onClick={() => setOpen(!open)}
        className="flex h-8 min-w-0 items-center gap-2 rounded-md px-2 text-sm font-semibold text-slate-900 hover:bg-slate-100 aria-expanded:bg-slate-100 max-sm:h-11 dark:text-text dark:hover:bg-raised dark:aria-expanded:bg-raised">
        {current && icon(current)}
        <span className="min-w-0 max-w-[32rem] truncate">{current ? name(current) : "Pestañas"}</span>
        <Icon icon={CaretDown} className="size-3.5 shrink-0 text-slate-500 dark:text-muted" />
      </button>
      {open && <ContextMenu anchor={{ to: trigger, at: "bottom-right" }} label="Pestañas abiertas" submenuLabel="Abrir una pestaña" onClose={close}
        actions={[
          ...panel.tabs.map((k) => ({
            label: k,
            content: (
              <div className="relative">
              <button type="button" role="menuitem" aria-current={k === current || undefined} onClick={() => panel.bring(k)}
                className={`${popupOption(k === current)} pr-11 sm:pr-9 focus-visible:outline-none ${k === current ? "" : "focus-visible:bg-slate-100 dark:focus-visible:bg-raised"}`}>
                {icon(k)}
                <span className="min-w-0 flex-1 truncate">{name(k)}</span>
                {kindOf(k) === "terminal" && <Unseen threadId={threadId} tab={k} />}
                {kindOf(k) === "files" && <DirtyFilesDot threadId={threadId} />}
                {k === current && <Icon icon={Check} className="size-4" />}
              </button>
              {/* The menu stays, to close several; it goes with the last one. */}
              <button type="button" role="menuitem" aria-label={closeName(k)} title="Cerrar"
                onClick={(e) => { if (panel.tabs.length > 1) e.stopPropagation(); onCloseTab?.(k); panel.close(k); }}
                className="absolute inset-y-0 right-0 grid w-11 place-items-center rounded-lg text-slate-500 hover:text-slate-900 focus-visible:bg-slate-200 focus-visible:outline-none sm:w-8 dark:text-muted dark:hover:text-white dark:focus-visible:bg-hover"><Icon icon={X} className="size-3.5" /></button>
              </div>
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
