import { memo, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { CaretDown, Check, MagnifyingGlass, Star } from "@phosphor-icons/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, type FavoriteModel } from "../../api/client";
import { useFavoriteModels } from "../../api/queries/hooks";
import { qk } from "../../api/queries/keys";
import { claudeModelName } from "../../components/model-label";
import { ProviderIcon } from "./launch-picker";
import { useCommand, useShortcuts } from "../../components/shortcuts";
import { Sheet } from "../../components/sheet";
import { useMobile } from "../../lib/use-mobile";
import { formatChord } from "./dictation-shortcut";

export type MenuOption = { value: string; label: string; group?: string; modelId?: string; icon?: React.ReactNode };

// Chip is a compact dropdown for the composer toolbar; the menu opens upwards.
// The trigger styles of every selector: a compact chip, a bordered pill
// (phones) and inline text (a name inside a sentence). The menu is the same.
const chipStyles = {
  chip: "inline-flex h-8 max-w-[11rem] items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-text-secondary dark:hover:bg-raised dark:hover:text-white",
  pill: "inline-flex h-8 max-w-[14rem] items-center gap-1.5 rounded-full border border-slate-200 px-3 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-100 dark:border-border dark:text-text-secondary dark:hover:bg-raised",
  text: "inline-flex max-w-full items-center gap-1 font-semibold underline decoration-slate-300 decoration-2 underline-offset-4 dark:decoration-border",
};

export function Chip({ value, options, onChange, title, icon, below = false, align = "left", prefix, shortcutBranch = false, variant = "chip", placeholder }: { variant?: "chip" | "pill" | "text"; placeholder?: string; value: string; options: MenuOption[]; onChange: (v: string) => void; title: string; icon?: React.ReactNode; below?: boolean; align?: "left" | "right"; prefix?: string; shortcutBranch?: boolean }) {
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
    <div ref={box} onKeyDown={(e) => { if (open && e.key === "Escape") { e.stopPropagation(); close(); } }} className={variant === "text" ? "relative inline-block" : "relative"}>
      <button ref={trigger} type="button" title={shortcutBranch ? `${title} (${formatChord(getShortcut("branch"))})` : title} aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen(!open)}
        className={chipStyles[variant]}>
        {variant !== "text" && (current?.icon ?? icon)}<span className="truncate">{prefix && `${prefix} `}{!value && placeholder ? placeholder : current?.label ?? value}</span><CaretDown weight="regular" className="size-3 shrink-0 opacity-60" />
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
                {o.icon}<span className="min-w-0 flex-1 truncate">{o.label}</span>{o.value === value && <Check weight="regular" className="size-3.5" />}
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
                {o.icon}<span className="min-w-0 flex-1 truncate">{o.label}</span>{o.value === value && <Check weight="regular" className="size-3.5" />}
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
    onMutate: async (next) => {
      await qc.cancelQueries({ queryKey: qk.favoriteModels() });
      const previous = qc.getQueryData<FavoriteModel[]>(qk.favoriteModels());
      qc.setQueryData(qk.favoriteModels(), next);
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
  const [navigationIndex, setNavigationIndex] = useState<number>();
  const [draggingValue, setDraggingValue] = useState<string | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<{ above: boolean; maxHeight: number }>();
  const gap = 8;
  const modelList = useRef<HTMLUListElement>(null);
  const effortList = useRef<HTMLDivElement>(null);
  const listId = useId();
  const box = useOutside(open, () => { setOpen(false); onDismissMention?.(); });
  useLayoutEffect(() => {
    const button = mentioning ? box.current : trigger.current;
    const menu = panel.current;
    if (!open || !button || !menu) return;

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
  }, [open, mentioning, box]);
  const current = models.find((m) => m.value === selected);
  const activeProvider = providers.find((item) => item.id === provider && !item.disabled) ?? providers.find((item) => !item.disabled);
  const enabledProviders = new Set(providers.filter((item) => !item.disabled).map((item) => item.id));
  const providerNames = new Map(providers.map((item) => [item.id, item.name]));
  const optionModelId = (model: ModelOption) => model.modelId ?? model.value;
  const favoriteKeys = new Set(favorites.map((fav) => JSON.stringify([fav.provider, fav.model])));
  const isFavorite = (model: ModelOption) => favoriteKeys.has(JSON.stringify([model.provider, optionModelId(model)]));
  const toggleFavorite = (model: ModelOption) => {
    const id = optionModelId(model);
    const exists = favorites.some((fav) => fav.provider === model.provider && fav.model === id);
    const next = exists
      ? favorites.filter((fav) => !(fav.provider === model.provider && fav.model === id))
      : [...favorites, { provider: model.provider, model: id }];
    saveFavorites.mutate(next);
  };
  const reorderFavoriteToSlot = (fromValue: string, slotIndex: number) => {
    const fromVisibleIndex = favoriteModels.findIndex((m) => m.value === fromValue);
    if (fromVisibleIndex === -1 || slotIndex === fromVisibleIndex || slotIndex === fromVisibleIndex + 1) return;
    const fromModel = favoriteModels[fromVisibleIndex];
    const fromId = optionModelId(fromModel);
    const fromIndex = favorites.findIndex((f) => f.provider === fromModel.provider && f.model === fromId);
    if (fromIndex === -1) return;
    let insertAt: number;
    if (slotIndex >= favoriteModels.length) {
      const lastModel = favoriteModels[favoriteModels.length - 1];
      const lastIndex = favorites.findIndex((f) => f.provider === lastModel.provider && f.model === optionModelId(lastModel));
      insertAt = lastIndex === -1 ? favorites.length : lastIndex + 1;
    } else {
      const targetModel = favoriteModels[slotIndex];
      const targetIndex = favorites.findIndex((f) => f.provider === targetModel.provider && f.model === optionModelId(targetModel));
      if (targetIndex === -1) return;
      insertAt = targetIndex;
    }
    const next = [...favorites];
    const [moved] = next.splice(fromIndex, 1);
    if (fromIndex < insertAt) insertAt -= 1;
    if (insertAt === fromIndex) return;
    next.splice(insertAt, 0, moved);
    saveFavorites.mutate(next);
  };
  const favoriteModels = favorites
    .map((fav) => models.find((model) => enabledProviders.has(model.provider) && model.provider === fav.provider && optionModelId(model) === fav.model))
    .filter((model): model is ModelOption => !!model);
  const showingFavorites = provider === FAVORITES_TAB;
  const query = search.trim().toLowerCase();
  const canReorder = showingFavorites && !query && favoriteModels.length > 1;
  const visibleModels = query
    ? models.filter((model) =>
        enabledProviders.has(model.provider) &&
        [model.label, model.modelId ?? model.value, providerNames.get(model.provider) ?? model.provider].some((name) => name.toLowerCase().includes(query)),
      )
    : showingFavorites
      ? favoriteModels
      : models.filter((model) => model.provider === activeProvider?.id);
  const highlightedIndex = navigationIndex ?? (query ? 0 : undefined);
  const highlightedModel = highlightedIndex === undefined ? undefined : visibleModels[highlightedIndex];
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
    setProvider(favoriteModels.length > 0 ? FAVORITES_TAB : (current?.provider ?? activeProvider?.id ?? ""));
    setFocus(selected);
    setSearch("");
    setNavigationIndex(undefined);
    setOpen(true);
  };
  useCommand("model", () => { if (!trigger.current?.getClientRects().length) return false; toggle(); }, !onDismissMention);
  const claude = claudeModelName(modelId);
  const modelLabel = claude ||
    (modelId === (current?.modelId ?? selected) ? current?.label : undefined) ||
    (modelId && modelId !== "default" ? modelId : "Seleccionar modelo");
  const effortLabel = effort || reportedEffort;
  // On touch screens the search waits for a tap, so the keyboard does not cover the list.
  const touch = window.matchMedia("(pointer: coarse)").matches;
  const settingsLabel = effortLabel ? `${modelLabel} · ${effortLabel}` : modelLabel;
  const efforts = visibleModels.some((model) => model.value === focus) ? effortsOf(focus) : undefined;
  useLayoutEffect(() => {
    if (!mentioning || !focus) return;
    modelList.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
    if (keepComposerFocus && focus === selected) return;
    const active = effortList.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
    (active ?? effortList.current?.querySelector("button") ?? modelList.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]'))?.focus();
  }, [focus, mentioning, keepComposerFocus, selected]);

  const pickModel = (value: string, mode: "stay" | "close" | "focusEfforts" = "stay") => {
    const picked = models.find((m) => m.value === value);
    if (picked && !showingFavorites) setProvider(picked.provider);
    const e = effortsOf(value);
    setFocus(value);
    if (mentioning && e) {
      setSearch("");
      setNavigationIndex(undefined);
      return;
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
        className={onDismissMention ? "hidden" : compact ? "grid size-9 place-items-center rounded-full bg-slate-100 text-slate-600 dark:bg-raised dark:text-text-secondary [&_svg]:size-5" : iconOnly ? "grid size-9 shrink-0 place-items-center rounded-full text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-text-secondary dark:hover:bg-raised dark:hover:text-white [&_svg]:size-5" : "inline-flex h-8 max-w-[20rem] items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-text-secondary dark:hover:bg-raised dark:hover:text-white"}>
        {compact || iconOnly ? current?.icon ?? <CaretDown weight="regular" className="size-4" /> : <>{current?.icon}<span className="truncate text-slate-900 dark:text-white">{modelLabel}</span>
        {effortLabel && <span className="shrink-0 text-slate-500 dark:text-muted">· {effortLabel}</span>}<CaretDown weight="regular" className="size-3 shrink-0 opacity-60" /></>}
      </button>
      {open && (compact ? (
        <Sheet title="Modelo y razonamiento" onClose={() => close()}>
        <div ref={panel} role="dialog" aria-label="Modelo y razonamiento"
          onKeyDown={(e) => { if (e.key === "Escape" && !e.nativeEvent.isComposing) { e.stopPropagation(); close(); } }}
          className="w-full">
          <div className="flex items-center gap-2 border-b border-slate-200 px-3 dark:border-border">
            <MagnifyingGlass weight="regular" className="size-4 shrink-0 text-slate-500 dark:text-muted" />
            <input autoFocus={!touch && !keepComposerFocus} type="search" role="combobox" aria-expanded={open} aria-controls={listId} aria-autocomplete="list"
              aria-activedescendant={highlightedModel ? `${listId}-${highlightedIndex}` : undefined}
              value={search} placeholder="Buscar modelos…" aria-label="Buscar modelos"
              onChange={(e) => {
                setSearch(e.currentTarget.value);
                setNavigationIndex(undefined);
                if (modelList.current) modelList.current.scrollTop = 0;
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (highlightedModel) pickModel(highlightedModel.value, e.shiftKey ? "focusEfforts" : "close");
                  return;
                }
                if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
                e.preventDefault();
                if (!visibleModels.length) return;
                const lastIndex = visibleModels.length - 1;
                const down = e.key === "ArrowDown";
                const next = highlightedModel && highlightedIndex !== undefined
                  ? Math.max(0, Math.min(lastIndex, highlightedIndex + (down ? 1 : -1)))
                  : down ? 0 : lastIndex;
                setNavigationIndex(next);
                modelList.current?.children.item(next)?.scrollIntoView({ block: "nearest" });
              }}
              className="min-w-0 flex-1 appearance-none border-0 bg-transparent py-2.5 text-sm outline-none! focus-visible:outline-none!" />
          </div>
          <div className="grid grid-cols-[3rem_minmax(0,1fr)] sm:grid-cols-[3rem_minmax(0,1fr)_7rem]">
            <ul aria-label="Proveedores" className="row-span-2 max-h-64 overflow-y-auto border-r border-slate-200 p-1 dark:border-border sm:row-span-1">
              <li>
                <button type="button" aria-pressed={!query && showingFavorites} aria-label="Favoritos" title="Favoritos"
                  onClick={() => {
                    setProvider(FAVORITES_TAB);
                    setSearch("");
                    setNavigationIndex(undefined);
                    if (modelList.current) modelList.current.scrollTop = 0;
                  }}
                  className="grid size-10 place-items-center rounded-lg text-base hover:bg-slate-100 aria-pressed:bg-slate-200 dark:hover:bg-raised dark:aria-pressed:bg-raised">
                  <Star weight={!query && showingFavorites ? "fill" : "regular"} className={`size-5 ${!query && showingFavorites ? "text-amber-500 dark:text-amber-400" : "text-slate-600 dark:text-text-secondary"}`} />
                </button>
              </li>
              <li role="separator" className="my-1 border-t border-slate-200 dark:border-border" />
              {providers.map((item) => (
                <li key={item.id}>
                  <button type="button" disabled={item.disabled} aria-pressed={!query && !showingFavorites && activeProvider?.id === item.id} aria-label={item.name}
                    title={item.disabled ? "Espera a que termine el turno para cambiar de proveedor" : item.name}
                    onClick={() => {
                      setProvider(item.id);
                      setSearch("");
                      setNavigationIndex(undefined);
                      if (modelList.current) modelList.current.scrollTop = 0;
                    }}
                    className="grid size-10 place-items-center rounded-lg text-base hover:bg-slate-100 disabled:opacity-50 aria-pressed:bg-slate-200 dark:hover:bg-raised dark:aria-pressed:bg-raised">
                    <ProviderIcon driver={item.id} />
                  </button>
                </li>
              ))}
            </ul>
            <ul ref={modelList} id={listId} role="listbox" aria-label="Modelos" className="max-h-44 min-w-0 overflow-y-auto p-1 sm:max-h-64">
              {visibleModels.map((model, index) => {
                const starred = isFavorite(model);
                const isSelected = model.value === (mentioning ? focus : selected);
                const isDragging = draggingValue === model.value;
                const draggedIndex = draggingValue ? visibleModels.findIndex((m) => m.value === draggingValue) : -1;
                const showLineBefore = dropIndex === index && draggedIndex !== -1 && dropIndex !== draggedIndex && dropIndex !== draggedIndex + 1;
                const showLineAfter = index === visibleModels.length - 1 && dropIndex === visibleModels.length && draggedIndex !== -1 && dropIndex !== draggedIndex + 1;
                return (
                  <li key={model.value} role="presentation"
                    draggable={canReorder}
                    onDragStart={(e) => {
                      if (!canReorder) return;
                      setDraggingValue(model.value);
                      setDropIndex(null);
                      e.dataTransfer.effectAllowed = "move";
                      e.dataTransfer.setData("text/plain", model.value);
                    }}
                    onDragOver={(e) => {
                      if (!canReorder || !draggingValue) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                      const rect = e.currentTarget.getBoundingClientRect();
                      const nextSlot = e.clientY < rect.top + rect.height / 2 ? index : index + 1;
                      if (dropIndex !== nextSlot) setDropIndex(nextSlot);
                    }}
                    onDrop={(e) => {
                      if (!canReorder || !draggingValue) return;
                      e.preventDefault();
                      if (dropIndex !== null) reorderFavoriteToSlot(draggingValue, dropIndex);
                      setDraggingValue(null);
                      setDropIndex(null);
                    }}
                    onDragEnd={() => {
                      if (draggingValue && dropIndex !== null) {
                        reorderFavoriteToSlot(draggingValue, dropIndex);
                      }
                      setDraggingValue(null);
                      setDropIndex(null);
                    }}
                    className={`group relative flex items-center rounded-lg ${canReorder ? "cursor-grab active:cursor-grabbing" : ""} ${isDragging ? "opacity-40" : ""} ${isSelected ? "bg-blue-50 font-medium text-blue-900 dark:bg-accent-subtle dark:text-white" : "hover:bg-slate-100 dark:hover:bg-raised"} ${model === highlightedModel ? "ring-1 ring-inset ring-slate-500 dark:ring-accent-text" : ""}`}>
                    {showLineBefore && <span aria-hidden="true" className="pointer-events-none absolute inset-x-1 -top-px z-10 h-0.5 rounded-full bg-blue-500 dark:bg-accent-text" />}
                    {showLineAfter && <span aria-hidden="true" className="pointer-events-none absolute inset-x-1 -bottom-px z-10 h-0.5 rounded-full bg-blue-500 dark:bg-accent-text" />}
                    <button id={`${listId}-${index}`} type="button" role="option" onClick={() => pickModel(model.value)} title={model.label}
                      aria-selected={isSelected}
                      className="flex min-w-0 flex-1 items-center gap-2 rounded-lg py-1.5 pl-2 pr-1 text-left text-sm">
                      {model.icon}<span className="min-w-0 flex-1 truncate">{model.label}</span>
                      {isSelected && <Check weight="thin" className="size-3.5 shrink-0" />}
                    </button>
                    <button type="button" onClick={() => toggleFavorite(model)}
                      title={starred ? "Quitar de favoritos" : "Añadir a favoritos"}
                      aria-label={starred ? `Quitar ${model.label} de favoritos` : `Añadir ${model.label} a favoritos`}
                      aria-pressed={starred}
                      className={`mr-1 grid size-6 shrink-0 place-items-center rounded ${starred ? "text-amber-500 opacity-100 hover:text-amber-600 dark:text-amber-400 dark:hover:text-amber-300" : "text-slate-400 opacity-0 hover:text-amber-500 group-hover:opacity-100 focus-visible:opacity-100 dark:text-muted dark:hover:text-amber-400 [@media(pointer:coarse)]:opacity-60"}`}>
                      <Star weight={starred ? "fill" : "regular"} className="size-3.5" />
                    </button>
                  </li>
                );
              })}
              {!visibleModels.length && <li role="presentation" className="px-2 py-1.5 text-sm text-slate-500 dark:text-muted">{search.trim() ? "Sin resultados" : showingFavorites ? "Sin modelos favoritos" : "Sin modelos disponibles"}</li>}
            </ul>
            {efforts && (
              <div ref={effortList} aria-label="Razonamiento"
                onKeyDown={(e) => {
                  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
                  e.preventDefault();
                  const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button"));
                  const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
                  if (index === -1 || !buttons.length) return;
                  const next = Math.max(0, Math.min(buttons.length - 1, index + (e.key === "ArrowDown" ? 1 : -1)));
                  buttons[next]?.focus();
                }}
                className="flex flex-wrap gap-1 border-t border-slate-200 p-1 dark:border-border sm:block sm:max-h-64 sm:overflow-y-auto sm:border-l sm:border-t-0">
                {efforts.values.map((level) => {
                  const active = level === (focus === selected ? effort : efforts.initial);
                  return (
                    <button key={level} type="button" aria-pressed={active} onClick={() => { onChange(focus, level); close(true); }}
                      className={`${row} !w-auto outline-none! focus-visible:outline-none! focus:bg-slate-100 focus:ring-1 focus:ring-inset focus:ring-slate-500 dark:focus:bg-raised dark:focus:ring-accent-text sm:!w-full`}>
                      <span className="min-w-0 flex-1 truncate">{level}</span>{active && <Check weight="thin" className="size-3.5 shrink-0" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
        </Sheet>
      ) : (
        <div ref={panel} role="dialog" aria-label="Modelo y razonamiento"
          onKeyDown={(e) => { if (e.key === "Escape" && !e.nativeEvent.isComposing) { e.stopPropagation(); close(); } }}
          style={{
            [placement?.above === false ? "top" : "bottom"]: `calc(100% + ${gap}px)`,
            maxHeight: placement?.maxHeight,
          }}
          className={`absolute z-20 overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-lg dark:border-border dark:bg-surface ${compact ? "right-0 w-[calc(100vw-1.5rem)]" : `${align === "right" ? "right-0" : "left-0"} w-[min(36rem,calc(100vw-4.5rem))]`}`}>
          <div className="flex items-center gap-2 border-b border-slate-200 px-3 dark:border-border">
            <MagnifyingGlass weight="regular" className="size-4 shrink-0 text-slate-500 dark:text-muted" />
            <input autoFocus={!touch && !keepComposerFocus} type="search" role="combobox" aria-expanded={open} aria-controls={listId} aria-autocomplete="list"
              aria-activedescendant={highlightedModel ? `${listId}-${highlightedIndex}` : undefined}
              value={search} placeholder="Buscar modelos…" aria-label="Buscar modelos"
              onChange={(e) => {
                setSearch(e.currentTarget.value);
                setNavigationIndex(undefined);
                if (modelList.current) modelList.current.scrollTop = 0;
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (highlightedModel) pickModel(highlightedModel.value, e.shiftKey ? "focusEfforts" : "close");
                  return;
                }
                if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
                e.preventDefault();
                if (!visibleModels.length) return;
                const lastIndex = visibleModels.length - 1;
                const down = e.key === "ArrowDown";
                const next = highlightedModel && highlightedIndex !== undefined
                  ? Math.max(0, Math.min(lastIndex, highlightedIndex + (down ? 1 : -1)))
                  : down ? 0 : lastIndex;
                setNavigationIndex(next);
                modelList.current?.children.item(next)?.scrollIntoView({ block: "nearest" });
              }}
              className="min-w-0 flex-1 appearance-none border-0 bg-transparent py-2.5 text-sm outline-none! focus-visible:outline-none!" />
          </div>
          <div className="grid grid-cols-[3rem_minmax(0,1fr)] sm:grid-cols-[3rem_minmax(0,1fr)_7rem]">
            <ul aria-label="Proveedores" className="row-span-2 max-h-64 overflow-y-auto border-r border-slate-200 p-1 dark:border-border sm:row-span-1">
              <li>
                <button type="button" aria-pressed={!query && showingFavorites} aria-label="Favoritos" title="Favoritos"
                  onClick={() => {
                    setProvider(FAVORITES_TAB);
                    setSearch("");
                    setNavigationIndex(undefined);
                    if (modelList.current) modelList.current.scrollTop = 0;
                  }}
                  className="grid size-10 place-items-center rounded-lg text-base hover:bg-slate-100 aria-pressed:bg-slate-200 dark:hover:bg-raised dark:aria-pressed:bg-raised">
                  <Star weight={!query && showingFavorites ? "fill" : "regular"} className={`size-5 ${!query && showingFavorites ? "text-amber-500 dark:text-amber-400" : "text-slate-600 dark:text-text-secondary"}`} />
                </button>
              </li>
              <li role="separator" className="my-1 border-t border-slate-200 dark:border-border" />
              {providers.map((item) => (
                <li key={item.id}>
                  <button type="button" disabled={item.disabled} aria-pressed={!query && !showingFavorites && activeProvider?.id === item.id} aria-label={item.name}
                    title={item.disabled ? "Espera a que termine el turno para cambiar de proveedor" : item.name}
                    onClick={() => {
                      setProvider(item.id);
                      setSearch("");
                      setNavigationIndex(undefined);
                      if (modelList.current) modelList.current.scrollTop = 0;
                    }}
                    className="grid size-10 place-items-center rounded-lg text-base hover:bg-slate-100 disabled:opacity-50 aria-pressed:bg-slate-200 dark:hover:bg-raised dark:aria-pressed:bg-raised">
                    <ProviderIcon driver={item.id} />
                  </button>
                </li>
              ))}
            </ul>
            <ul ref={modelList} id={listId} role="listbox" aria-label="Modelos" className="max-h-44 min-w-0 overflow-y-auto p-1 sm:max-h-64">
              {visibleModels.map((model, index) => {
                const starred = isFavorite(model);
                const isSelected = model.value === (mentioning ? focus : selected);
                const isDragging = draggingValue === model.value;
                const draggedIndex = draggingValue ? visibleModels.findIndex((m) => m.value === draggingValue) : -1;
                const showLineBefore = dropIndex === index && draggedIndex !== -1 && dropIndex !== draggedIndex && dropIndex !== draggedIndex + 1;
                const showLineAfter = index === visibleModels.length - 1 && dropIndex === visibleModels.length && draggedIndex !== -1 && dropIndex !== draggedIndex + 1;
                return (
                  <li key={model.value} role="presentation"
                    draggable={canReorder}
                    onDragStart={(e) => {
                      if (!canReorder) return;
                      setDraggingValue(model.value);
                      setDropIndex(null);
                      e.dataTransfer.effectAllowed = "move";
                      e.dataTransfer.setData("text/plain", model.value);
                    }}
                    onDragOver={(e) => {
                      if (!canReorder || !draggingValue) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                      const rect = e.currentTarget.getBoundingClientRect();
                      const nextSlot = e.clientY < rect.top + rect.height / 2 ? index : index + 1;
                      if (dropIndex !== nextSlot) setDropIndex(nextSlot);
                    }}
                    onDrop={(e) => {
                      if (!canReorder || !draggingValue) return;
                      e.preventDefault();
                      if (dropIndex !== null) reorderFavoriteToSlot(draggingValue, dropIndex);
                      setDraggingValue(null);
                      setDropIndex(null);
                    }}
                    onDragEnd={() => {
                      if (draggingValue && dropIndex !== null) {
                        reorderFavoriteToSlot(draggingValue, dropIndex);
                      }
                      setDraggingValue(null);
                      setDropIndex(null);
                    }}
                    className={`group relative flex items-center rounded-lg ${canReorder ? "cursor-grab active:cursor-grabbing" : ""} ${isDragging ? "opacity-40" : ""} ${isSelected ? "bg-blue-50 font-medium text-blue-900 dark:bg-accent-subtle dark:text-white" : "hover:bg-slate-100 dark:hover:bg-raised"} ${model === highlightedModel ? "ring-1 ring-inset ring-slate-500 dark:ring-accent-text" : ""}`}>
                    {showLineBefore && <span aria-hidden="true" className="pointer-events-none absolute inset-x-1 -top-px z-10 h-0.5 rounded-full bg-blue-500 dark:bg-accent-text" />}
                    {showLineAfter && <span aria-hidden="true" className="pointer-events-none absolute inset-x-1 -bottom-px z-10 h-0.5 rounded-full bg-blue-500 dark:bg-accent-text" />}
                    <button id={`${listId}-${index}`} type="button" role="option" onClick={() => pickModel(model.value)} title={model.label}
                      aria-selected={isSelected}
                      className="flex min-w-0 flex-1 items-center gap-2 rounded-lg py-1.5 pl-2 pr-1 text-left text-sm">
                      {model.icon}<span className="min-w-0 flex-1 truncate">{model.label}</span>
                      {isSelected && <Check weight="thin" className="size-3.5 shrink-0" />}
                    </button>
                    <button type="button" onClick={() => toggleFavorite(model)}
                      title={starred ? "Quitar de favoritos" : "Añadir a favoritos"}
                      aria-label={starred ? `Quitar ${model.label} de favoritos` : `Añadir ${model.label} a favoritos`}
                      aria-pressed={starred}
                      className={`mr-1 grid size-6 shrink-0 place-items-center rounded ${starred ? "text-amber-500 opacity-100 hover:text-amber-600 dark:text-amber-400 dark:hover:text-amber-300" : "text-slate-400 opacity-0 hover:text-amber-500 group-hover:opacity-100 focus-visible:opacity-100 dark:text-muted dark:hover:text-amber-400 [@media(pointer:coarse)]:opacity-60"}`}>
                      <Star weight={starred ? "fill" : "regular"} className="size-3.5" />
                    </button>
                  </li>
                );
              })}
              {!visibleModels.length && <li role="presentation" className="px-2 py-1.5 text-sm text-slate-500 dark:text-muted">{search.trim() ? "Sin resultados" : showingFavorites ? "Sin modelos favoritos" : "Sin modelos disponibles"}</li>}
            </ul>
            {efforts && (
              <div ref={effortList} aria-label="Razonamiento"
                onKeyDown={(e) => {
                  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
                  e.preventDefault();
                  const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button"));
                  const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
                  if (index === -1 || !buttons.length) return;
                  const next = Math.max(0, Math.min(buttons.length - 1, index + (e.key === "ArrowDown" ? 1 : -1)));
                  buttons[next]?.focus();
                }}
                className="flex flex-wrap gap-1 border-t border-slate-200 p-1 dark:border-border sm:block sm:max-h-64 sm:overflow-y-auto sm:border-l sm:border-t-0">
                {efforts.values.map((level) => {
                  const active = level === (focus === selected ? effort : efforts.initial);
                  return (
                    <button key={level} type="button" aria-pressed={active} onClick={() => { onChange(focus, level); close(true); }}
                      className={`${row} !w-auto outline-none! focus-visible:outline-none! focus:bg-slate-100 focus:ring-1 focus:ring-inset focus:ring-slate-500 dark:focus:bg-raised dark:focus:ring-accent-text sm:!w-full`}>
                      <span className="min-w-0 flex-1 truncate">{level}</span>{active && <Check weight="thin" className="size-3.5 shrink-0" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
});

