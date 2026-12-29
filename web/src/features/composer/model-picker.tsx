import { memo, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { CaretDown, Check, MagnifyingGlass, Star } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, type FavoriteModel } from "../../api/client";
import { useFavoriteModels } from "../../api/queries/hooks";
import { qk } from "../../api/queries/keys";
import { claudeModelName } from "../../components/model-label";
import { ProviderIcon } from "./launch-picker";
import { useCommand, useShortcuts } from "../../components/shortcuts";
import { Sheet } from "../../components/sheet";
import { composerMenuRow } from "./composer-menu";
import { useMobile } from "../../lib/use-mobile";
import { formatChord } from "./dictation-shortcut";

export type MenuOption = { value: string; label: string; group?: string; modelId?: string; icon?: React.ReactNode };

// Chip is a compact dropdown for the composer toolbar; the menu opens upwards.
// The trigger styles of every selector: a compact chip, a bordered pill
// (phones) and inline text (a name inside a sentence). The menu is the same.
const chipStyles = {
  row: composerMenuRow,
  chip: "inline-flex h-8 max-w-[11rem] items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-text-secondary dark:hover:bg-raised dark:hover:text-white",
  pill: "inline-flex h-8 max-w-[14rem] items-center gap-1.5 rounded-full border border-slate-200 px-3 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-100 dark:border-border dark:text-text-secondary dark:hover:bg-raised",
  text: "inline-flex max-w-full items-center gap-1 font-semibold underline decoration-slate-300 decoration-2 underline-offset-4 dark:decoration-border",
};

export function Chip({ value, options, onChange, title, icon, below = false, align = "left", prefix, shortcutBranch = false, variant = "chip", placeholder }: { variant?: "chip" | "pill" | "text" | "row"; placeholder?: string; value: string; options: MenuOption[]; onChange: (v: string) => void; title: string; icon?: React.ReactNode; below?: boolean; align?: "left" | "right"; prefix?: string; shortcutBranch?: boolean }) {
  const [open, setOpen] = useState(false);
  const getShortcut = useShortcuts();
  const box = useOutside(open, () => setOpen(false));
  const current = options.find((o) => o.value === value);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLUListElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number; right: "auto"; bottom: "auto"; marginTop: 0; marginBottom: 0; maxHeight?: number }>();
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const filtered = options.filter((o) => o.label.toLowerCase().includes(query.toLowerCase()));
  const mobile = useMobile();
  const close = () => { setOpen(false); setQuery(""); trigger.current?.focus(); };
  useCommand("branch", () => { if (!trigger.current?.getClientRects().length) return false; setQuery(""); setHighlight(0); setOpen(true); }, shortcutBranch);
  // The desktop menu is clamped inside the viewport horizontally and flipped
  // to the other side when the preferred one has no room.
  useLayoutEffect(() => {
    const boxEl = box.current;
    const list = menu.current;
    if (!open || mobile || !boxEl || !list) return;
    const placeMenu = () => {
      const a = trigger.current?.getBoundingClientRect();
      const b = boxEl.getBoundingClientRect();
      const t = list.getBoundingClientRect();
      if (!a) return;
      const m = 8, gap = 8;
      const preferred = align === "right" ? a.right - t.width : a.left;
      const left = Math.min(Math.max(m, preferred), window.innerWidth - t.width - m);
      const fitsBelow = t.height + gap <= window.innerHeight - a.bottom - m;
      const fitsAbove = t.height + gap <= a.top - m;
      const belowSide = below ? fitsBelow || !fitsAbove : !fitsAbove && fitsBelow;
      const top = belowSide ? a.bottom + gap - b.top : a.top - gap - t.height - b.top;
      const maxHeight = Math.max(0, Math.floor(belowSide ? window.innerHeight - a.bottom - gap - m : a.top - gap - m));
      setPlace({ left: Math.round(left - b.left), top: Math.round(top), right: "auto", bottom: "auto", marginTop: 0, marginBottom: 0, maxHeight: Math.min(288, maxHeight) });
    };
    placeMenu();
    window.addEventListener("resize", placeMenu);
    window.addEventListener("scroll", placeMenu, true);
    return () => {
      window.removeEventListener("resize", placeMenu);
      window.removeEventListener("scroll", placeMenu, true);
    };
  }, [open, mobile, align, below]);
  return (
    <div ref={box} onKeyDown={(e) => { if (open && e.key === "Escape") { e.stopPropagation(); close(); } }} className={variant === "text" ? "relative inline-block" : variant === "row" ? "relative [&>button>svg:first-child]:size-5" : "relative"}>
      <button ref={trigger} type="button" title={shortcutBranch ? `${title} (${formatChord(getShortcut("branch"))})` : title} aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen(!open)}
        className={chipStyles[variant]}>
        {variant !== "text" && (current?.icon ?? icon)}<span className={variant === "row" ? "min-w-0 flex-1 truncate" : "truncate"}>{prefix && `${prefix} `}{!value && placeholder ? placeholder : current?.label ?? value}</span><Icon icon={CaretDown} className="size-3 shrink-0 opacity-60" />
      </button>
      {open && (mobile ? <Sheet title={title} onClose={close}>
        <ul role="listbox" className="space-y-0.5">
          {shortcutBranch && <li><input autoFocus aria-label="Buscar rama" value={query} onChange={(e) => { setQuery(e.target.value); setHighlight(0); }} onKeyDown={(e) => {
            if (e.key === "Escape") { e.stopPropagation(); close(); }
            else if (e.key === "ArrowDown") { e.preventDefault(); setHighlight((i) => Math.min(i + 1, filtered.length - 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setHighlight((i) => Math.max(i - 1, 0)); }
            else if (e.key === "Enter" && filtered[highlight]) { e.preventDefault(); onChange(filtered[highlight].value); close(); }
          }} className="w-full rounded bg-transparent px-2 py-1.5 text-sm outline-none focus:ring-2 focus:ring-blue-500" /></li>}
          {filtered.map((o, i) => (
            <li key={o.value}>
              <button type="button" role="option" aria-selected={o.value === value} onClick={() => { onChange(o.value); close(); }}
                className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm max-sm:min-h-11 max-sm:px-3 max-sm:text-base hover:bg-slate-100 dark:hover:bg-raised aria-selected:bg-blue-50 aria-selected:font-medium aria-selected:text-blue-900 aria-pressed:bg-blue-50 aria-pressed:font-medium aria-pressed:text-blue-900 dark:aria-selected:bg-accent-subtle dark:aria-selected:text-white dark:aria-pressed:bg-accent-subtle dark:aria-pressed:text-white ${shortcutBranch && i === highlight ? "bg-slate-100 dark:bg-raised" : ""}`}>
                {o.icon}<span className="min-w-0 flex-1 truncate">{o.label}</span>{o.value === value && <Icon icon={Check} className="size-3.5" />}
              </button>
            </li>
          ))}
        </ul>
      </Sheet> : (
        <ul ref={menu} role="listbox" style={place} className={`absolute ${align === "right" ? "right-0" : "left-0"} z-20 max-h-72 min-w-[12rem] max-w-[min(24rem,calc(100vw-2rem))] overflow-y-auto rounded-xl border border-slate-200 bg-white p-1 shadow-lg dark:border-border dark:bg-surface ${below ? "top-full mt-2" : "bottom-full mb-2"}`}>
          {shortcutBranch && <li><input autoFocus aria-label="Buscar rama" value={query} onChange={(e) => { setQuery(e.target.value); setHighlight(0); }} onKeyDown={(e) => {
            if (e.key === "Escape") { e.stopPropagation(); close(); }
            else if (e.key === "ArrowDown") { e.preventDefault(); setHighlight((i) => Math.min(i + 1, filtered.length - 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setHighlight((i) => Math.max(i - 1, 0)); }
            else if (e.key === "Enter" && filtered[highlight]) { e.preventDefault(); onChange(filtered[highlight].value); close(); }
          }} className="w-full rounded bg-transparent px-2 py-1.5 text-sm outline-none focus:ring-2 focus:ring-blue-500" /></li>}
          {filtered.map((o, i) => (
            <li key={o.value}>
              <button type="button" role="option" aria-selected={o.value === value} onClick={() => { onChange(o.value); close(); }}
                className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-slate-100 dark:hover:bg-raised aria-selected:bg-blue-50 aria-selected:font-medium aria-selected:text-blue-900 aria-pressed:bg-blue-50 aria-pressed:font-medium aria-pressed:text-blue-900 dark:aria-selected:bg-accent-subtle dark:aria-selected:text-white dark:aria-pressed:bg-accent-subtle dark:aria-pressed:text-white ${shortcutBranch && i === highlight ? "bg-slate-100 dark:bg-raised" : ""}`}>
                {o.icon}<span className="min-w-0 flex-1 truncate">{o.label}</span>{o.value === value && <Icon icon={Check} className="size-3.5" />}
              </button>
            </li>
          ))}
        </ul>
      ))}
    </div>
  );
}

export function useOutside(open: boolean, close: () => void) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    // Sheets live on document.body: a tap inside one is not outside.
    const onDown = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node) && !(e.target as Element).closest?.("[data-sheet]")) close(); };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  return box;
}

export type ModelOption = MenuOption & { provider: string };
export type ModelProvider = { id: string; name: string; disabled?: boolean };

const FAVORITES_TAB = "__favorites__";

// ModelPicker filters the active provider's catalog and shows the selected model's reasoning levels.
export const ModelPicker = memo(function ModelPicker({ keepComposerFocus = false, onDismissMention, models, providers, selected, effort, effortsOf, onChange, modelId = selected, reportedEffort, onSelectClose, compact = false, iconOnly = false, align = "left" }: { keepComposerFocus?: boolean; onDismissMention?: () => void; models: ModelOption[]; providers: ModelProvider[]; selected: string; effort: string; effortsOf: (value: string) => { values: string[]; initial: string } | undefined; onChange: (value: string, effort: string) => void; modelId?: string; reportedEffort?: string; onSelectClose?: () => void; compact?: boolean; iconOnly?: boolean; align?: "left" | "right" }) {
  const mentioning = !!onDismissMention;
  const [open, setOpen] = useState(mentioning);
  const getShortcut = useShortcuts();
  const qc = useQueryClient();
  const { data: favorites = [] } = useFavoriteModels();
  const saveFavorites = useMutation({
    mutationFn: api.setFavoriteModels,
    onMutate: (next) => {
      const previous = qc.getQueryData<FavoriteModel[]>(qk.favoriteModels());
      qc.setQueryData(qk.favoriteModels(), next);
      void qc.cancelQueries({ queryKey: qk.favoriteModels() });
      return { previous };
    },
    onError: (_err, _next, ctx) => {
      if (ctx?.previous !== undefined) qc.setQueryData(qk.favoriteModels(), ctx.previous);
    },
    onSuccess: (saved) => {
      qc.setQueryData(qk.favoriteModels(), saved);
    },
  });
  const [focus, setFocus] = useState(selected);
  const [provider, setProvider] = useState(() => models.find((m) => m.value === selected)?.provider ?? "");
  const [search, setSearch] = useState("");
  // A mention opens on its model; the list starts at its place among the provider's.
  const placeOf = (value: string) => {
    const owner = models.find((m) => m.value === value)?.provider;
    return Math.max(0, models.filter((m) => m.provider === owner).findIndex((m) => m.value === value));
  };
  const [navigationIndex, setNavigationIndex] = useState<number>(() => (mentioning ? placeOf(selected) : 0));
  const [activeColumn, setActiveColumn] = useState<"providers" | "models" | "efforts">("models");
  const [effortIndex, setEffortIndex] = useState<number>(0);
  const [drag, setDrag] = useState<{ fromIndex: number; overIndex: number; originX: number; originY: number; dx: number; dy: number; width: number; rowHeight: number; dropping: boolean } | null>(null);
  const suppressClick = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<{ above: boolean; maxHeight: number }>();
  const gap = 8;
  const modelList = useRef<HTMLUListElement>(null);
  const effortList = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const listId = useId();
  const box = useOutside(open, () => { setOpen(false); onDismissMention?.(); });
  useLayoutEffect(() => {
    const button = mentioning ? box.current : trigger.current;
    const menu = panel.current;
    if (!open) return;
    if (compact) {
      modelList.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
      return;
    }
    if (!button || !menu) return;

    const viewport = window.visualViewport;
    const place = () => {
      const anchor = button.getBoundingClientRect();
      const viewportTop = viewport?.offsetTop ?? 0;
      const viewportBottom = viewportTop + (viewport?.height ?? window.innerHeight);
      const aboveSpace = anchor.top - viewportTop - 2 * gap;
      const belowSpace = viewportBottom - anchor.bottom - 2 * gap;
      const menuHeight = menu.scrollHeight + (menu.offsetHeight - menu.clientHeight);
      const above = menuHeight <= aboveSpace || (menuHeight > belowSpace && aboveSpace > belowSpace);
      const maxHeight = Math.max(0, Math.floor(above ? aboveSpace : belowSpace));
      setPlacement((previous) => previous?.above === above && previous.maxHeight === maxHeight ? previous : { above, maxHeight });
    };
    place();
    const resize = new ResizeObserver(place);
    resize.observe(menu);
    resize.observe(button);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    viewport?.addEventListener("resize", place);
    viewport?.addEventListener("scroll", place);
    return () => {
      resize.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      viewport?.removeEventListener("resize", place);
      viewport?.removeEventListener("scroll", place);
    };
  }, [open, mentioning, box, compact]);
  const current = models.find((m) => m.value === selected);
  const activeProvider = providers.find((item) => item.id === provider && !item.disabled) ?? providers.find((item) => !item.disabled);
  const enabledProviders = new Set(providers.filter((item) => !item.disabled).map((item) => item.id));
  const providerNames = new Map(providers.map((item) => [item.id, item.name]));
  const optionModelId = (model: ModelOption) => model.modelId ?? model.value;
  const favoriteOrder = new Map(favorites.map((fav, index) => [JSON.stringify([fav.provider, fav.model]), index]));
  const isFavorite = (model: ModelOption) => favoriteOrder.has(JSON.stringify([model.provider, optionModelId(model)]));
  const toggleFavorite = (model: ModelOption) => {
    const id = optionModelId(model);
    const exists = favorites.some((fav) => fav.provider === model.provider && fav.model === id);
    const next = exists
      ? favorites.filter((fav) => !(fav.provider === model.provider && fav.model === id))
      : [...favorites, { provider: model.provider, model: id }];
    saveFavorites.mutate(next);
  };
  const reorderFavoriteIndex = (fromVisibleIndex: number, toVisibleIndex: number) => {
    if (fromVisibleIndex === toVisibleIndex) return;
    const fromModel = favoriteModels[fromVisibleIndex];
    const toModel = favoriteModels[toVisibleIndex];
    if (!fromModel || !toModel) return;
    const fromIndex = favorites.findIndex((f) => f.provider === fromModel.provider && f.model === optionModelId(fromModel));
    const toIndex = favorites.findIndex((f) => f.provider === toModel.provider && f.model === optionModelId(toModel));
    if (fromIndex === -1 || toIndex === -1 || fromIndex === toIndex) return;
    const next = [...favorites];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved);
    saveFavorites.mutate(next);
  };
  const startReorder = (e: React.PointerEvent<HTMLLIElement>, index: number) => {
    if (!canReorder || drag?.dropping || e.button !== 0 || (e.target as Element).closest("[data-favorite-toggle]")) return;
    const startX = e.clientX;
    const startY = e.clientY;
    const rect = e.currentTarget.getBoundingClientRect();
    const rowHeight = rect.height || 32;
    const count = favoriteModels.length;
    let active = false;
    let latestOver = index;
    const onMove = (ev: PointerEvent) => {
      const deltaX = ev.clientX - startX;
      const deltaY = ev.clientY - startY;
      if (!active && Math.hypot(deltaX, deltaY) < 4) return;
      if (!active) {
        active = true;
        suppressClick.current = true;
      }
      latestOver = Math.max(0, Math.min(count - 1, index + Math.round(deltaY / rowHeight)));
      setDrag({ fromIndex: index, overIndex: latestOver, originX: rect.left, originY: rect.top, dx: deltaX, dy: deltaY, width: rect.width, rowHeight, dropping: false });
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (active) {
        const targetDy = (latestOver - index) * rowHeight;
        setDrag({ fromIndex: index, overIndex: latestOver, originX: rect.left, originY: rect.top, dx: 0, dy: targetDy, width: rect.width, rowHeight, dropping: true });
        window.setTimeout(() => {
          if (latestOver !== index) reorderFavoriteIndex(index, latestOver);
          setDrag(null);
          suppressClick.current = false;
        }, 180);
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };
  const favoriteModels = favorites
    .map((fav) => models.find((model) => enabledProviders.has(model.provider) && model.provider === fav.provider && optionModelId(model) === fav.model))
    .filter((model): model is ModelOption => !!model);
  const showingFavorites = provider === FAVORITES_TAB;
  const query = search.trim().toLowerCase();
  const canReorder = showingFavorites && !query && favoriteModels.length > 1;
  const visibleModels = query
    ? models
        .filter((model) =>
          enabledProviders.has(model.provider) &&
          [model.label, model.modelId ?? model.value, providerNames.get(model.provider) ?? model.provider].some((name) => name.toLowerCase().includes(query)),
        )
        .sort((a, b) => {
          const orderA = favoriteOrder.get(JSON.stringify([a.provider, optionModelId(a)]));
          const orderB = favoriteOrder.get(JSON.stringify([b.provider, optionModelId(b)]));
          if (orderA !== undefined && orderB !== undefined) return orderA - orderB;
          if (orderA !== undefined) return -1;
          if (orderB !== undefined) return 1;
          return 0;
        })
    : showingFavorites
      ? favoriteModels
      : models.filter((model) => model.provider === activeProvider?.id);
  const highlightedIndex = visibleModels.length ? Math.min(navigationIndex, visibleModels.length - 1) : undefined;
  const highlightedModel = highlightedIndex === undefined ? undefined : visibleModels[highlightedIndex];
  const effectiveFocus = highlightedModel?.value ?? focus;
  const efforts = effectiveFocus && visibleModels.some((model) => model.value === effectiveFocus) ? effortsOf(effectiveFocus) : undefined;
  const activeEffortValue = efforts ? (effectiveFocus === selected && effort ? effort : efforts.initial) : undefined;
  const providerTabs = [FAVORITES_TAB, ...providers.filter((p) => !p.disabled).map((p) => p.id)];
  const currentTabId = showingFavorites ? FAVORITES_TAB : (activeProvider?.id ?? FAVORITES_TAB);

  const selectTab = (tabId: string) => {
    setProvider(tabId);
    setSearch("");
    setNavigationIndex(0);
    if (modelList.current) modelList.current.scrollTop = 0;
  };

  const handlePanelKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape") {
      e.stopPropagation();
      close();
      return;
    }
    const input = searchInput.current;
    const inSearch = document.activeElement === input;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      if (inSearch && search.length > 0 && input) {
        const atStart = input.selectionStart === 0 && input.selectionEnd === 0;
        const atEnd = input.selectionStart === search.length && input.selectionEnd === search.length;
        if ((e.key === "ArrowLeft" && !atStart) || (e.key === "ArrowRight" && !atEnd)) return;
      }
      e.preventDefault();
      if (e.key === "ArrowLeft") {
        if (activeColumn === "efforts") setActiveColumn("models");
        else if (activeColumn === "models") setActiveColumn("providers");
      } else {
        if (activeColumn === "providers") setActiveColumn("models");
        else if (activeColumn === "models" && efforts?.values.length) {
          const idx = Math.max(0, efforts.values.indexOf(activeEffortValue ?? ""));
          setEffortIndex(idx);
          setActiveColumn("efforts");
        }
      }
      return;
    }
    const down = e.key === "ArrowDown" || (e.key === "Tab" && !e.shiftKey);
    const up = e.key === "ArrowUp" || (e.key === "Tab" && e.shiftKey);
    if (down || up) {
      e.preventDefault();
      const step = down ? 1 : -1;
      if (activeColumn === "providers") {
        if (!providerTabs.length) return;
        const idx = Math.max(0, providerTabs.indexOf(currentTabId));
        const next = Math.max(0, Math.min(providerTabs.length - 1, idx + step));
        selectTab(providerTabs[next]);
        return;
      }
      if (activeColumn === "efforts" && efforts?.values.length) {
        const next = Math.max(0, Math.min(efforts.values.length - 1, effortIndex + step));
        setEffortIndex(next);
        return;
      }
      if (!visibleModels.length) return;
      const cur = highlightedIndex ?? 0;
      const next = Math.max(0, Math.min(visibleModels.length - 1, cur + step));
      setNavigationIndex(next);
      setFocus(visibleModels[next].value);
      modelList.current?.children.item(next)?.scrollIntoView({ block: "nearest" });
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (activeColumn === "providers") {
        setActiveColumn("models");
        return;
      }
      if (activeColumn === "efforts" && efforts?.values[effortIndex] && effectiveFocus) {
        onChange(effectiveFocus, efforts.values[effortIndex]);
        close(true);
        return;
      }
      if (highlightedModel) {
        if (e.shiftKey && efforts?.values.length) {
          const idx = Math.max(0, efforts.values.indexOf(activeEffortValue ?? ""));
          setEffortIndex(idx);
          setActiveColumn("efforts");
        } else {
          pickModel(highlightedModel.value, "close");
        }
      }
    }
  };

  const close = (confirmed = false) => {
    setOpen(false);
    if (onDismissMention) { onDismissMention(); return; }
    if (confirmed && onSelectClose) {
      if (!touch) onSelectClose();
    } else {
      trigger.current?.focus();
    }
  };
  const toggle = () => {
    if (open) {
      close();
      return;
    }
    const nextProvider = favoriteModels.length > 0 ? FAVORITES_TAB : (current?.provider ?? activeProvider?.id ?? "");
    const nextList = nextProvider === FAVORITES_TAB ? favoriteModels : models.filter((m) => m.provider === nextProvider);
    const selectedIndex = nextList.findIndex((m) => m.value === selected);
    const initialIndex = selectedIndex >= 0 ? selectedIndex : 0;
    setProvider(nextProvider);
    setFocus(nextList[initialIndex]?.value ?? selected);
    setSearch("");
    setNavigationIndex(initialIndex);
    setActiveColumn("models");
    setEffortIndex(0);
    setOpen(true);
  };
  useCommand("model", () => {
    if (!trigger.current?.getClientRects().length) return false;
    // Only the chat in use answers; outside all of them, the main one.
    const scope = trigger.current.closest("[data-chat-scope]");
    const used = document.activeElement?.closest("[data-chat-scope]");
    if (used ? used !== scope : trigger.current.closest("aside")) return false;
    toggle();
  }, !onDismissMention);
  useEffect(() => {
    if (!open || keepComposerFocus) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
      const input = searchInput.current;
      if (!input || document.activeElement === input) return;
      if (e.key.length === 1) {
        e.preventDefault();
        input.focus();
        setSearch((prev) => prev + e.key);
        setNavigationIndex(0);
        setActiveColumn("models");
        if (modelList.current) modelList.current.scrollTop = 0;
      } else if (e.key === "Backspace") {
        e.preventDefault();
        input.focus();
        setSearch((prev) => prev.slice(0, -1));
        setNavigationIndex(0);
        setActiveColumn("models");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, keepComposerFocus]);
  const claude = claudeModelName(modelId);
  const modelLabel = claude ||
    (modelId === (current?.modelId ?? selected) ? current?.label : undefined) ||
    (modelId && modelId !== "default" ? modelId : "Seleccionar modelo");
  const effortLabel = effort || reportedEffort;
  // On touch screens the search waits for a tap, so the keyboard does not cover the list.
  const touch = window.matchMedia("(pointer: coarse)").matches;
  const settingsLabel = effortLabel ? `${modelLabel} · ${effortLabel}` : modelLabel;
  useLayoutEffect(() => {
    if (!mentioning || !focus) return;
    modelList.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
    if (keepComposerFocus && focus === selected) return;
    const active = effortList.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
    (active ?? effortList.current?.querySelector("button") ?? modelList.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]'))?.focus();
  }, [focus, mentioning, keepComposerFocus, selected]);

  // pickModel applies the model at once; its reasoning levels stay at hand.
  const pickModel = (value: string, mode: "stay" | "close" | "focusEfforts" = "stay") => {
    const picked = models.find((m) => m.value === value);
    if (picked && !showingFavorites) setProvider(picked.provider);
    const e = effortsOf(value);
    setFocus(value);
    const targetList =
      mentioning && e
        ? showingFavorites
          ? favoriteModels
          : models.filter((m) => m.provider === (picked?.provider ?? activeProvider?.id))
        : visibleModels;
    const nextIndex = targetList.findIndex((m) => m.value === value);
    setNavigationIndex(nextIndex >= 0 ? nextIndex : 0);
    setActiveColumn("models");
    if (mentioning && e) {
      setSearch("");
      // A model found by searching from the favorites may not be one of them.
      if (picked && nextIndex < 0) {
        setProvider(picked.provider);
        setNavigationIndex(placeOf(value));
      }
    }
    onChange(value, value === selected && effort ? effort : e?.initial ?? "");
    if (!e || mode === "close") {
      close(true);
      return;
    }
    if (mode === "focusEfforts") {
      requestAnimationFrame(() => {
        const activeBtn = effortList.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
        (activeBtn ?? effortList.current?.querySelector<HTMLButtonElement>("button"))?.focus();
      });
    }
  };
  const row = "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-slate-100 dark:hover:bg-raised aria-selected:bg-blue-50 aria-selected:font-medium aria-selected:text-blue-900 aria-pressed:bg-blue-50 aria-pressed:font-medium aria-pressed:text-blue-900 dark:aria-selected:bg-accent-subtle dark:aria-selected:text-white dark:aria-pressed:bg-accent-subtle dark:aria-pressed:text-white";
  return (
    <div ref={box} className="relative flex">
      <button ref={trigger} type="button" title={`${settingsLabel}${claude ? ` (${modelId})` : ""} · ${formatChord(getShortcut("model"))}`} aria-label={`Modelo y razonamiento: ${settingsLabel}`} aria-haspopup="dialog" aria-expanded={open} onClick={toggle}
        className={onDismissMention ? "hidden" : compact ? "grid size-9 place-items-center rounded-full bg-slate-100 text-slate-600 dark:bg-raised dark:text-text-secondary [&_svg]:size-6" : iconOnly ? "grid size-9 shrink-0 place-items-center rounded-full text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-text-secondary dark:hover:bg-raised dark:hover:text-white [&_svg]:size-5" : "inline-flex h-8 max-w-[20rem] items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-text-secondary dark:hover:bg-raised dark:hover:text-white"}>
        {compact || iconOnly ? current?.icon ?? <Icon icon={CaretDown} className="size-4" /> : <>{current?.icon}<span className="truncate text-slate-900 dark:text-white">{modelLabel}</span>
        {effortLabel && <span className="shrink-0 text-slate-500 dark:text-muted">· {effortLabel}</span>}<Icon icon={CaretDown} className="size-3 shrink-0 opacity-60" /></>}
      </button>
      {open && (compact ? (
        <Sheet spacious title="Modelo y razonamiento" onClose={() => close()}>
        <div onKeyDown={handlePanelKeyDown} className="grid h-full grid-rows-[auto_minmax(9rem,1fr)_auto] gap-3 px-2">
          <div className="flex min-h-12 items-center gap-3 rounded-2xl bg-slate-100 px-4 dark:bg-raised">
            <Icon icon={MagnifyingGlass} className="size-5 shrink-0 text-slate-500 dark:text-muted" />
            <input ref={searchInput} autoFocus={!touch && !keepComposerFocus} type="search" role="combobox" aria-expanded={open} aria-controls={listId} aria-autocomplete="list"
              aria-activedescendant={highlightedModel ? `${listId}-${highlightedIndex}` : undefined}
              value={search} placeholder="Buscar modelos…" aria-label="Buscar modelos"
              onChange={(e) => {
                setSearch(e.currentTarget.value);
                setNavigationIndex(0);
                setActiveColumn("models");
                if (modelList.current) modelList.current.scrollTop = 0;
              }}
              className="min-w-0 flex-1 appearance-none border-0 bg-transparent py-2.5 text-base outline-none! focus-visible:outline-none!" />
          </div>
          <div className="grid min-h-0 grid-cols-[3.5rem_minmax(0,1fr)] gap-2">
            <ul aria-label="Proveedores" className="overflow-y-auto overscroll-contain rounded-2xl bg-slate-100 p-1 dark:bg-raised">
              <li>
                <button type="button" aria-pressed={!query && showingFavorites} aria-label="Favoritos" title="Favoritos"
                  onClick={() => {
                    selectTab(FAVORITES_TAB);
                    setActiveColumn("models");
                  }}
                  className={`grid size-12 place-items-center rounded-xl aria-pressed:bg-slate-200 dark:aria-pressed:bg-border-strong ${activeColumn === "providers" && !query && showingFavorites ? "ring-1 ring-inset ring-slate-500 dark:ring-accent-text" : ""}`}>
                  <Icon icon={Star} weight={!query && showingFavorites ? "fill" : "regular"} className={`size-6 ${!query && showingFavorites ? "text-amber-500 dark:text-amber-400" : "text-slate-600 dark:text-text-secondary"}`} />
                </button>
              </li>
              <li role="separator" className="my-1 border-t border-slate-200 dark:border-border-strong" />
              {providers.map((item) => (
                <li key={item.id}>
                  <button type="button" disabled={item.disabled} aria-pressed={!query && !showingFavorites && activeProvider?.id === item.id} aria-label={item.name}
                    title={item.disabled ? "Espera a que termine el turno para cambiar de proveedor" : item.name}
                    onClick={() => {
                      selectTab(item.id);
                      setActiveColumn("models");
                    }}
                    className={`grid size-12 place-items-center rounded-xl disabled:opacity-50 aria-pressed:bg-slate-200 dark:aria-pressed:bg-border-strong [&>span]:size-6 [&_svg]:size-6 ${activeColumn === "providers" && !query && !showingFavorites && activeProvider?.id === item.id ? "ring-1 ring-inset ring-slate-500 dark:ring-accent-text" : ""}`}>
                    <ProviderIcon driver={item.id} />
                  </button>
                </li>
              ))}
            </ul>
            <ul ref={modelList} id={listId} role="listbox" aria-label="Modelos" className="min-w-0 overflow-y-auto overscroll-contain rounded-2xl bg-slate-100 p-1 dark:bg-raised">
              {visibleModels.map((model, index) => {
                const starred = isFavorite(model);
                const isSelected = model.value === (mentioning ? focus : selected);
                const isDragging = drag?.fromIndex === index;
                let shiftY = 0;
                if (drag && !isDragging) {
                  if (drag.fromIndex < drag.overIndex && index > drag.fromIndex && index <= drag.overIndex) shiftY = -drag.rowHeight;
                  else if (drag.fromIndex > drag.overIndex && index >= drag.overIndex && index < drag.fromIndex) shiftY = drag.rowHeight;
                }
                const itemStyle = drag
                  ? isDragging
                    ? undefined
                    : { transform: `translate3d(0, ${shiftY}px, 0)`, transition: "transform 160ms cubic-bezier(0.2, 0, 0, 1)" }
                  : undefined;
                return (
                  <li key={model.value} role="presentation"
                    onPointerDown={(e) => startReorder(e, index)}
                    style={itemStyle}
                    className={`relative flex items-center rounded-xl select-none ${canReorder ? "cursor-grab" : ""} ${isDragging ? "opacity-0" : ""} ${!isDragging && isSelected ? "bg-white font-medium dark:bg-surface" : !isDragging && !drag ? "active:bg-slate-200 dark:active:bg-white/10" : ""} ${activeColumn === "models" && model === highlightedModel ? "ring-1 ring-inset ring-slate-500 dark:ring-accent-text" : ""}`}>
                    <button id={`${listId}-${index}`} type="button" role="option" onClick={() => { if (!suppressClick.current) pickModel(model.value); }} title={model.label}
                      aria-selected={isSelected}
                      className="flex h-14 min-w-0 flex-1 items-center gap-2 rounded-xl pl-2 text-left text-base [&>span>svg]:size-5">
                      {model.icon}<span className="line-clamp-2 min-w-0 flex-1 leading-5 [overflow-wrap:anywhere]">{model.label}</span>
                      {isSelected && <Icon icon={Check} className="size-5 shrink-0" />}
                    </button>
                    <button type="button" data-favorite-toggle onClick={() => toggleFavorite(model)}
                      title={starred ? "Quitar de favoritos" : "Añadir a favoritos"}
                      aria-label={starred ? `Quitar ${model.label} de favoritos` : `Añadir ${model.label} a favoritos`}
                      aria-pressed={starred}
                      className={`grid size-11 shrink-0 place-items-center rounded-xl ${starred ? "text-amber-500" : "text-slate-500 dark:text-muted"}`}>
                      <Icon icon={Star} weight={starred ? "fill" : "regular"} className="size-5" />
                    </button>
                  </li>
                );
              })}
              {!visibleModels.length && <li role="presentation" className="px-3 py-4 text-base text-slate-500 dark:text-muted">{search.trim() ? "Sin resultados" : showingFavorites ? "Sin modelos favoritos" : "Sin modelos disponibles"}</li>}
            </ul>
          </div>
          {efforts && (
            <div ref={effortList} role="group" aria-label="Razonamiento" className={`gap-2 ${efforts.values.length === 4 ? "grid grid-cols-2" : "flex flex-wrap"}`}>
              <h3 className="col-span-full w-full px-1 text-base font-semibold">Razonamiento</h3>
              {efforts.values.map((level, idx) => {
                const active = level === activeEffortValue;
                return (
                  <button key={level} type="button" aria-pressed={active} onClick={() => { onChange(effectiveFocus, level); close(true); }}
                    className={`flex min-h-12 min-w-0 flex-auto items-center justify-center gap-2 rounded-2xl bg-slate-100 px-3 text-base aria-pressed:bg-slate-200 aria-pressed:font-medium dark:bg-raised dark:aria-pressed:bg-border-strong ${activeColumn === "efforts" && idx === effortIndex ? "ring-1 ring-inset ring-slate-500 dark:ring-accent-text" : ""}`}>
                    <span className="min-w-0 [overflow-wrap:anywhere]">{level}</span>{active && <Icon icon={Check} className="size-5 shrink-0" />}
                  </button>
                );
              })}
            </div>
          )}
        </div>
        </Sheet>
      ) : (
        <div ref={panel} role="dialog" aria-label="Modelo y razonamiento"
          onKeyDown={handlePanelKeyDown}
          style={{
            [placement?.above === false ? "top" : "bottom"]: `calc(100% + ${gap}px)`,
            maxHeight: placement?.maxHeight,
          }}
          className={`absolute z-20 overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-lg dark:border-border dark:bg-surface ${compact ? "right-0 w-[calc(100vw-1.5rem)]" : `${align === "right" ? "right-0" : "left-0"} w-[min(36rem,calc(100vw-4.5rem))]`}`}>
          <div className="flex items-center gap-2 border-b border-slate-200 px-3 dark:border-border">
            <Icon icon={MagnifyingGlass} className="size-4 shrink-0 text-slate-500 dark:text-muted" />
            <input ref={searchInput} autoFocus={!touch && !keepComposerFocus} type="search" role="combobox" aria-expanded={open} aria-controls={listId} aria-autocomplete="list"
              aria-activedescendant={highlightedModel ? `${listId}-${highlightedIndex}` : undefined}
              value={search} placeholder="Buscar modelos…" aria-label="Buscar modelos"
              onChange={(e) => {
                setSearch(e.currentTarget.value);
                setNavigationIndex(0);
                setActiveColumn("models");
                if (modelList.current) modelList.current.scrollTop = 0;
              }}
              className="min-w-0 flex-1 appearance-none border-0 bg-transparent py-2.5 text-sm outline-none! focus-visible:outline-none!" />
          </div>
          <div className="grid grid-cols-[3rem_minmax(0,1fr)] sm:grid-cols-[3rem_minmax(0,1fr)_7rem]">
            <ul aria-label="Proveedores" className="row-span-2 h-56 space-y-px overflow-y-auto border-r border-slate-200 p-1 dark:border-border sm:row-span-1">
              <li>
                <button type="button" aria-pressed={!query && showingFavorites} aria-label="Favoritos" title="Favoritos"
                  onClick={() => {
                    selectTab(FAVORITES_TAB);
                    setActiveColumn("models");
                  }}
                  className={`grid size-10 place-items-center rounded-lg text-base hover:bg-slate-100 aria-pressed:bg-slate-200 dark:hover:bg-raised dark:aria-pressed:bg-raised ${activeColumn === "providers" && !query && showingFavorites ? "ring-1 ring-inset ring-slate-500 dark:ring-accent-text" : ""}`}>
                  <Icon icon={Star} weight={!query && showingFavorites ? "fill" : "regular"} className={`size-5 ${!query && showingFavorites ? "text-amber-500 dark:text-amber-400" : "text-slate-600 dark:text-text-secondary"}`} />
                </button>
              </li>
              <li role="separator" className="my-1 border-t border-slate-200 dark:border-border" />
              {providers.map((item) => (
                <li key={item.id}>
                  <button type="button" disabled={item.disabled} aria-pressed={!query && !showingFavorites && activeProvider?.id === item.id} aria-label={item.name}
                    title={item.disabled ? "Espera a que termine el turno para cambiar de proveedor" : item.name}
                    onClick={() => {
                      selectTab(item.id);
                      setActiveColumn("models");
                    }}
                    className={`grid size-10 place-items-center rounded-lg text-base hover:bg-slate-100 disabled:opacity-50 aria-pressed:bg-slate-200 dark:hover:bg-raised dark:aria-pressed:bg-raised ${activeColumn === "providers" && !query && !showingFavorites && activeProvider?.id === item.id ? "ring-1 ring-inset ring-slate-500 dark:ring-accent-text" : ""}`}>
                    <ProviderIcon driver={item.id} />
                  </button>
                </li>
              ))}
            </ul>
            <ul ref={modelList} id={listId} role="listbox" aria-label="Modelos" className="h-44 min-w-0 overflow-y-auto p-1 sm:h-56">
              {visibleModels.map((model, index) => {
                const starred = isFavorite(model);
                const isSelected = model.value === (mentioning ? focus : selected);
                const isDragging = drag?.fromIndex === index;
                let shiftY = 0;
                if (drag && !isDragging) {
                  if (drag.fromIndex < drag.overIndex && index > drag.fromIndex && index <= drag.overIndex) shiftY = -drag.rowHeight;
                  else if (drag.fromIndex > drag.overIndex && index >= drag.overIndex && index < drag.fromIndex) shiftY = drag.rowHeight;
                }
                const itemStyle = drag
                  ? isDragging
                    ? undefined
                    : { transform: `translate3d(0, ${shiftY}px, 0)`, transition: "transform 160ms cubic-bezier(0.2, 0, 0, 1)" }
                  : undefined;
                return (
                  <li key={model.value} role="presentation"
                    onPointerDown={(e) => startReorder(e, index)}
                    style={itemStyle}
                    className={`group relative flex items-center rounded-lg select-none ${canReorder ? "cursor-grab" : ""} ${isDragging ? "opacity-0" : ""} ${!isDragging && isSelected ? "bg-blue-50 font-medium text-blue-900 dark:bg-accent-subtle dark:text-white" : !isDragging && !drag ? "hover:bg-slate-100 dark:hover:bg-raised" : ""} ${activeColumn === "models" && model === highlightedModel ? "ring-1 ring-inset ring-slate-500 dark:ring-accent-text" : ""}`}>
                    <button id={`${listId}-${index}`} type="button" role="option" onClick={() => { if (!suppressClick.current) pickModel(model.value); }} title={model.label}
                      aria-selected={isSelected}
                      className="flex min-w-0 flex-1 items-center gap-2 rounded-lg py-1.5 pl-2 pr-1 text-left text-sm">
                      {model.icon}<span className="min-w-0 flex-1 truncate">{model.label}</span>
                      {isSelected && <Icon icon={Check} className="size-3.5 shrink-0" />}
                    </button>
                    <button type="button" data-favorite-toggle onClick={() => toggleFavorite(model)}
                      title={starred ? "Quitar de favoritos" : "Añadir a favoritos"}
                      aria-label={starred ? `Quitar ${model.label} de favoritos` : `Añadir ${model.label} a favoritos`}
                      aria-pressed={starred}
                      className={`mr-1 grid size-6 shrink-0 place-items-center rounded ${starred ? "text-amber-500 opacity-100 hover:text-amber-600 dark:text-amber-400 dark:hover:text-amber-300" : "text-slate-400 opacity-0 hover:text-amber-500 group-hover:opacity-100 focus-visible:opacity-100 dark:text-muted dark:hover:text-amber-400 [@media(pointer:coarse)]:opacity-60"}`}>
                      <Icon icon={Star} weight={starred ? "fill" : "regular"} className="size-3.5" />
                    </button>
                  </li>
                );
              })}
              {!visibleModels.length && <li role="presentation" className="px-2 py-1.5 text-sm text-slate-500 dark:text-muted">{search.trim() ? "Sin resultados" : showingFavorites ? "Sin modelos favoritos" : "Sin modelos disponibles"}</li>}
            </ul>
            {efforts && (
              <div ref={effortList} aria-label="Razonamiento"
                className="flex flex-wrap gap-1 border-t border-slate-200 p-1 dark:border-border sm:block sm:h-56 sm:overflow-y-auto sm:border-l sm:border-t-0">
                {efforts.values.map((level, idx) => {
                  const active = level === activeEffortValue;
                  return (
                    <button key={level} type="button" aria-pressed={active} onClick={() => { onChange(effectiveFocus, level); close(true); }}
                      className={`${row} !w-auto outline-none! focus-visible:outline-none! sm:!w-full ${activeColumn === "efforts" && idx === effortIndex ? "ring-1 ring-inset ring-slate-500 dark:ring-accent-text" : ""}`}>
                      <span className="min-w-0 flex-1 truncate">{level}</span>{active && <Icon icon={Check} className="size-3.5 shrink-0" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      ))}
      {drag && favoriteModels[drag.fromIndex] && (
        <div aria-hidden="true"
          style={{
            position: "fixed",
            left: drag.originX,
            top: drag.originY,
            width: drag.width,
            transform: `translate3d(${drag.dx}px, ${drag.dy}px, 0)`,
            transition: drag.dropping ? "transform 180ms cubic-bezier(0.2, 0.9, 0.3, 1), box-shadow 180ms ease" : undefined,
          }}
          className={`pointer-events-none z-50 flex items-center rounded-lg bg-white py-1.5 pl-2 pr-1 text-sm ring-1 ring-slate-200 dark:bg-raised dark:ring-border ${drag.dropping ? "shadow-none" : "shadow-lg"}`}>
          <span className="flex min-w-0 flex-1 items-center gap-2">
            {favoriteModels[drag.fromIndex].icon}
            <span className="min-w-0 flex-1 truncate">{favoriteModels[drag.fromIndex].label}</span>
          </span>
          <span className="mr-1 grid size-6 shrink-0 place-items-center text-amber-500 dark:text-amber-400">
            <Icon icon={Star} weight="fill" className="size-3.5" />
          </span>
        </div>
      )}
    </div>
  );
});

