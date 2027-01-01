import { createContext, useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent, type MouseEvent as ReactMouseEvent } from "react";
import { useAnchor } from "../../lib/anchor";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ProjectIcon } from "../../components/project-icon";
import { IconChoices } from "../../components/project-icon-picker";
import { Button, Input, Modal } from "../../components/ui";
import { Archive, ArrowUp, ArrowDown, ArrowsDownUp, FolderMinus, Folders, PushPin, PushPinSlash, SlidersHorizontal, TextT, Trash, ListDashes, Check, DotsThree, Plus } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { useListMouseDrag, type ListTarget } from "./list-mouse-drag";
import { captureDrop, currentDrop, endDrop, fly, lift, release } from "./drag-flight";
import { post } from "../../api/http";
import { useProjects } from "../../api/queries/hooks";
import { qk } from "../../api/queries/keys";
import { askConfirm, askConfirmWithOption } from "../../components/confirm";
import { ContextMenu, type ContextAction } from "../../components/context-menu";
import { suppressTitleAnimation } from "../../components/animated-title";

export type Group = { pinned?: boolean; icon?: string; id: string; name: string; thread_ids: string[]; archived: boolean; color: string; collapsed?: boolean };
type Action = { icon?: string; confirmed_ids?: string[]; remove_worktrees?: boolean; color?: string; target_id?: string; action: string; group_id?: string; thread_id?: string; name?: string };
const key = qk.threadGroups();
const send = (body: Action) => post<Group[]>("/thread-groups", body);
export const assignThreadToGroup = (groupId: string, threadId: string) =>
  send({ action: "assign", group_id: groupId, thread_id: threadId });
export const useThreadGroups = () => useQuery({ queryKey: key, queryFn: () => send({ action: "list" }) });
export const GroupMenu = createContext<(id: string) => ContextAction[]>(() => []);

// Name, stored value and tint. The hex is only the identifier saved on the
// server; the color drawn is the tint of index.css, which follows the theme.
const colors = [
  ["Azul", "#3b82f6", "blue"],
  ["Celeste", "#0ea5e9", "sky"],
  ["Turquesa", "#14b8a6", "teal"],
  ["Esmeralda", "#10b981", "emerald"],
  ["Lima", "#84cc16", "lime"],
  ["Amarillo", "#eab308", "yellow"],
  ["Ámbar", "#f59e0b", "amber"],
  ["Naranja", "#f97316", "orange"],
  ["Rojo", "#ef4444", "red"],
  ["Rosa", "#ec4899", "pink"],
  ["Fucsia", "#d946ef", "fuchsia"],
  ["Violeta", "#8b5cf6", "violet"],
] as const;

export function groupColor(color: string) {
  const preset = colors.find(([, value]) => value === color);
  return preset ? `var(--dory-tint-${preset[2]})` : color;
}

const legacyIcons: Record<string, string> = {
  list: "ListDashes", folder: "Folder", shuffle: "Shuffle", hammer: "Hammer",
  chart: "ChartLine", fire: "Fire", code: "Code", bug: "Bug", rocket: "Rocket",
  star: "Star", book: "Book", chat: "ChatCircle",
};

function groupLook({ icon, name }: Group) {
  const legacy = legacyIcons[icon || "list"];
  return { name, icon: legacy ? `ph:${legacy}` : icon === "auto" ? "" : icon || "", color: "" };
}

export function GroupIcon({ group, className = "size-4" }: { group: Group; className?: string }) {
  if (!group.icon || group.icon === "list") return <Icon icon={ListDashes} className={className + " shrink-0"} />;
  return <ProjectIcon project={groupLook(group)} className={className} />;
}

function GroupColors({ color, choose }: { color: string; choose: (value: string) => void }) {
  return <div role="group" aria-label="Color del grupo" className="flex flex-wrap items-center justify-between gap-y-1 py-1.5">
    {colors.map(([name, value]) => (
      <button key={value} type="button" title={name} aria-label={name} aria-pressed={color === value}
        className="grid size-7 shrink-0 place-items-center rounded-full hover:bg-slate-100 dark:hover:bg-raised" onClick={() => choose(value)}>
        <span className="grid size-5 place-items-center rounded-full text-white dark:text-canvas" style={{ backgroundColor: groupColor(value) }}>
          {color === value && <Icon icon={Check} className="size-3.5" />}
        </span>
      </button>
    ))}
    <label title="Color personalizado" className="relative grid size-7 place-items-center text-slate-600 dark:text-text-secondary has-[:focus-visible]:outline"
      onClick={e => e.stopPropagation()}>
      <Icon icon={Plus} className="size-4" />
      <input type="color" value={color} onChange={e => choose(e.target.value)} aria-label="Color personalizado"
        className="absolute inset-0 size-full cursor-pointer opacity-0" />
    </label>
  </div>;
}

// assign puts a thread in a group, before another one or at the end, and drops
// the group it leaves empty.
function assign(groups: Group[], id: string, group: string, targetID?: string): Group[] {
  return groups.flatMap(g => {
    const ids = g.thread_ids.filter(member => member !== id);
    if (g.id === group) {
      const at = targetID ? ids.indexOf(targetID) : -1;
      ids.splice(at < 0 ? ids.length : at, 0, id);
    }
    return g.thread_ids.length && !ids.length ? [] : [{ ...g, thread_ids: ids }];
  });
}

export function useNamedGroups(onBulk: (ids: string[]) => void, onNewThread?: (groupId: string, projectId: string) => void) {
  const qc = useQueryClient();
  const projects = useProjects();
  const [renaming, edit] = useState<string | null>(null);
  const query = useThreadGroups();
  // Keep the latest click visible while earlier writes and live updates arrive.
  type Visibility = { id: string; collapsed: boolean };
  const [pending, setPending] = useState<Record<string, Visibility>>({});
  const visibility = useMutation({
    scope: { id: "thread-group-visibility" },
    mutationFn: ({ id, collapsed }: Visibility) => send({ group_id: id, action: collapsed ? "collapse" : "expand" }),
    onSettled: async (_, __, change) => {
      await qc.invalidateQueries({ queryKey: key });
      setPending(current => {
        if (current[change.id] !== change) return current;
        const next = { ...current };
        delete next[change.id];
        return next;
      });
    },
  });
  const isOpen = useCallback((group: Group) =>
    !(pending[group.id]?.collapsed ?? group.collapsed ?? group.archived), [pending]);
  function toggleGroup(event: ReactMouseEvent, group: Group) {
    // Only explicit clicks (including keyboard activation) change shared state.
    event.preventDefault();
    const change = { id: group.id, collapsed: isOpen(group) };
    setPending(current => ({ ...current, [group.id]: change }));
    visibility.mutate(change);
  }
  // Commit the preview order in the same render that removes the transforms.
  // Query observers can receive the cache update a frame after the drop.
  const [dropOrder, setDropOrder] = useState<{ previous: Group[]; next: Group[] } | null>(null);
  const [pendingOrder, setPendingOrder] = useState<Group[] | null>(null);
  const [leaving, setLeaving] = useState<Record<string, string>>({});
  const [sessionOrder, setSessionOrder] = useState<Record<string, string[]>>({});
  const displayedOrder = useRef<Record<string, string[]>>({});
  const setDisplayedOrder = useCallback((group: string, ids: string[]) => {
    displayedOrder.current[group] = ids;
  }, []);
  const mutation = useMutation({
    mutationFn: send,
    onMutate: input => {
      if (input.action === "move") {
        return qc.cancelQueries({ queryKey: key });
      }
      if ((input.action === "rename" || input.action === "edit") && input.group_id) {
        qc.setQueryData<Group[]>(key, old => old?.map(g => g.id !== input.group_id ? g : {
          ...g,
          ...(input.name ? { name: input.name } : {}),
          ...(input.icon !== undefined ? { icon: input.icon } : {}),
          ...(input.color ? { color: input.color } : {}),
        }));
        return;
      }
      if (input.action === "assign" && input.thread_id && input.group_id) {
        const { thread_id, group_id, target_id } = input;
        qc.setQueryData<Group[]>(key, old => old && assign(old, thread_id, group_id, target_id));
        return;
      }
    },
    onSuccess: (groups, input) => {
      const previous = qc.getQueryData<Group[]>(key);
      const next = qc.setQueryData<Group[]>(key, groups);
      if ((input.action === "move" || input.action === "remove" || input.action === "pair") && previous && next) setDropOrder({ previous, next });
      if (input.action === "pair") landPair();
      if (input.confirmed_ids) onBulk(input.confirmed_ids);
    },
    onSettled: (_, __, input) => {
      if (input.action === "move" || input.action === "assign") setPendingOrder(null);
      // Still in the air: the new group could not be created.
      if (input.action === "pair" && paired.current) {
        const { id, ghost } = paired.current;
        paired.current = null;
        captureDrop(id);
        sendHome(id, ghost);
        clearDrag();
      }
      if (input.action === "remove" && input.thread_id) {
        const id = input.thread_id;
        setLeaving(current => {
          if (current[id] !== input.group_id) return current;
          const next = { ...current };
          delete next[id];
          return next;
        });
      }
      void qc.invalidateQueries({ queryKey: key });
      if (input.confirmed_ids) {
        void qc.invalidateQueries({ queryKey: qk.threads() });
        void qc.invalidateQueries({ queryKey: qk.threads("archived") });
      }
    },
  });
  const displayed = dropOrder && query.data === dropOrder.previous ? dropOrder.next : query.data;
  const reorder = useCallback((group: string, fromID: string, toID: string) => {
    const base = displayedOrder.current[group]
      ?? qc.getQueryData<Group[]>(key)?.find(g => g.id === group)?.thread_ids;
    if (!base) return;
    const ids = [...base];
    const from = ids.indexOf(fromID), to = ids.indexOf(toID);
    if (from < 0 || to < 0) return;
    ids.splice(to, 0, ...ids.splice(from, 1));
    displayedOrder.current[group] = ids;
    setSessionOrder(current => ({ ...current, [group]: ids }));
  }, [qc]);
  const placeInSession = useCallback((group: string, threadID: string, targetID?: string, previousGroup?: string) => {
    setSessionOrder(current => {
      const next = { ...current };
      if (previousGroup && next[previousGroup]) {
        next[previousGroup] = next[previousGroup].filter(id => id !== threadID);
      }
      const base = (displayedOrder.current[group] ?? next[group] ?? []).filter(id => id !== threadID);
      const at = targetID ? base.indexOf(targetID) : -1;
      base.splice(at < 0 ? base.length : at, 0, threadID);
      displayedOrder.current[group] = base;
      next[group] = base;
      return next;
    });
  }, []);
  const removeFromSession = useCallback((group: string, threadID: string) => {
    setSessionOrder(current => {
      if (!current[group]) return current;
      return { ...current, [group]: current[group].filter(id => id !== threadID) };
    });
  }, []);
  const groups = useMemo(() => {
    const active = pendingOrder ?? (displayed ?? []).filter(g => !g.archived);
    if (!Object.keys(leaving).length) return active;
    return active.flatMap(group => {
      const ids = group.thread_ids.filter(id => leaving[id] !== group.id);
      if (ids.length === group.thread_ids.length) return [group];
      return ids.length ? [{ ...group, thread_ids: ids }] : [];
    });
  }, [displayed, pendingOrder, leaving]);
  const [moving, setMoving] = useState<{ id: string; to: number; height: number } | null>(null);
  const draggedDetails = useRef<HTMLDetailsElement | null>(null);
  // What is in the hand: a copy of the card, its width, where it is held and the last point.
  const hand = useRef<{ card: HTMLElement; width: number; x: number; y: number; at: { clientX: number; clientY: number } } | null>(null);
  function take(card: HTMLElement | null, point: { clientX: number; clientY: number }) {
    if (!card) { hand.current = null; return; }
    const rect = card.getBoundingClientRect();
    hand.current = { card: card.cloneNode(true) as HTMLElement, width: rect.width, x: point.clientX - rect.left, y: point.clientY - rect.top, at: point };
  }
  // letGo leaves the card where the hand is, and remembers the list as it is seen now.
  function letGo(id: string, point = hand.current?.at) {
    const held = hand.current;
    hand.current = null;
    captureDrop(id);
    return held && point ? release(held.card, { left: point.clientX - held.x, top: point.clientY - held.y, width: held.width }) : null;
  }
  // Cards in the air that land with the next render, once their new place exists.
  type Landing = { id: string; ghost: HTMLElement | null; group?: boolean };
  const landings = useRef<Landing[]>([]);
  // A new group is created by the server: its preview and its card wait for it.
  const paired = useRef<{ id: string; target: string; ghost: HTMLElement | null } | null>(null);
  function cancelGroupDrag() {
    if (!moving) return;
    landings.current = [{ id: moving.id, ghost: letGo(moving.id), group: true }];
    setMoving(null);
  }
  useLayoutEffect(() => {
    const details = draggedDetails.current;
    if (moving || !details) return;
    draggedDetails.current = null;
    if (!details.open) return;
    details.open = false;
    // Establish the collapsed layout after React moves the keyed row.
    // A quick drop may still have a closing transition in progress.
    details.setAttribute("data-reset-collapse", "");
    void details.offsetHeight;
    details.removeAttribute("data-reset-collapse");
    details.open = true;
  }, [moving]);
  useLayoutEffect(() => {
    const landing = landings.current;
    landings.current = [];
    const bounds = groupList.current?.closest<HTMLElement>(".overflow-y-auto")?.getBoundingClientRect();
    for (const { id, ghost, group } of landing) {
      if (!ghost) continue;
      const row = document.querySelector<HTMLElement>(group ? `[data-thread-group="${CSS.escape(id)}"]` : `[data-thread-group] li[data-group-thread="${CSS.escape(id)}"]`);
      const details = row?.closest("details");
      const folded = !group && (!details?.open || row?.inert);
      const place = group ? row?.querySelector<HTMLElement>("summary") : folded ? details?.querySelector<HTMLElement>("summary") : row?.querySelector<HTMLElement>("[data-thread-card]");
      if (place && bounds) fly(ghost, place.getBoundingClientRect(), bounds, folded ? null : place, !!folded);
      else ghost.remove();
    }
    // The lists read it in this same commit.
    if (currentDrop() && !paired.current) queueMicrotask(endDrop);
  });
  function startGroup(header: HTMLElement, id: string, index: number, point: { clientX: number; clientY: number }) {
    take(header, point);
    draggedDetails.current = header.closest("details");
    setMoving({ id, to: index, height: header.offsetHeight });
  }
  function groupHandle(id: string, index: number) {
    return {
      draggable: !mutation.isPending && !renaming,
      onDragStart(event: ReactDragEvent<HTMLElement>) {
        event.stopPropagation();
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("application/x-dory-group", id);
        const header = event.currentTarget;
        const rect = header.getBoundingClientRect();
        // Keep the label on the pointer even when the source becomes transparent.
        const ghost = header.cloneNode(true) as HTMLElement;
        ghost.setAttribute("aria-hidden", "true");
        Object.assign(ghost.style, {
          position: "fixed", pointerEvents: "none", width: `${rect.width}px`,
          left: `${rect.left}px`, top: `${rect.top}px`,
        });
        document.body.appendChild(ghost);
        event.dataTransfer.setDragImage(ghost, event.clientX - rect.left, event.clientY - rect.top);
        requestAnimationFrame(() => ghost.remove());
        startGroup(header, id, index, { clientX: event.clientX, clientY: event.clientY });
      },
      onDragEnd: cancelGroupDrag,
    };
  }
  const from = groups.findIndex(g => g.id === moving?.id);
  function groupStyle(index: number) {
    if (!moving || from < 0) return;
    if (index === from) return { opacity: 0, pointerEvents: "none" as const };
    let shift = 0;
    if (index > from && index <= moving.to) shift = -moving.height;
    else if (index < from && index >= moving.to) shift = moving.height;
    return { transform: `translateY(${shift}px)` };
  }
  const groupList = useRef<HTMLDivElement>(null);
  function groupDestination(clientY: number) {
    const list = groupList.current;
    if (!list || from < 0) return from;
    // Measure layout positions, unaffected by the animated transforms.
    const y = clientY - list.getBoundingClientRect().top;
    let to = from;
    for (const row of list.querySelectorAll<HTMLElement>(":scope > [data-thread-group]")) {
      const index = Number(row.dataset.groupIndex);
      if (!!groups[index]?.pinned !== !!groups[from].pinned) continue;
      const middle = row.offsetTop + row.offsetHeight / 2;
      if (index < from && y < middle) {
        to = Math.min(to, index);
      } else if (index > from && y > middle) {
        to = index;
      }
    }
    return to;
  }
  function hoverGroup({ clientX, clientY }: { clientX: number; clientY: number }) {
    if (hand.current) hand.current.at = { clientX, clientY };
    const to = groupDestination(clientY);
    if (moving && to >= 0 && moving.to !== to) setMoving({ ...moving, to });
  }
  function dropGroup({ clientX, clientY }: { clientX: number; clientY: number }) {
    if (!moving) return;
    const to = groupDestination(clientY);
    landings.current = [{ id: moving.id, ghost: letGo(moving.id, { clientX, clientY }), group: true }];
    setMoving(null);
    const target = groups[to];
    if (!target || from < 0 || from === to) return;
    // Keep the drop position through the expansion, even if a stale list arrives.
    const active = [...groups];
    active.splice(to, 0, ...active.splice(from, 1));
    setPendingOrder(active);
    mutation.mutate({ action: "move", group_id: moving.id, target_id: target.id });
  }
  const groupDrag = {
    onDragOver(event: ReactDragEvent<HTMLDivElement>) {
      if (!moving) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      hoverGroup(event);
    },
    onDrop(event: ReactDragEvent) {
      if (!moving) return;
      event.preventDefault();
      dropGroup(event);
    },
  };
  const membership = useMemo(() => new Map(groups.flatMap(g => g.thread_ids.map(id => [id, g.id] as const))), [groups]);
  const [returning, setReturning] = useState<{ id: string; ghost: HTMLElement } | null>(null);
  const closeAnimation = useRef<Animation | null>(null);
  // Only animate actual returns from a group, not rows mounted while scrolling.
  const previousMembers = useRef(membership);
  useLayoutEffect(() => {
    const previous = previousMembers.current;
    previousMembers.current = membership;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    for (const id of previous.keys()) {
      if (membership.has(id) || returning?.id === id) continue;
      const row = document.querySelector<HTMLElement>(`[data-loose-thread][data-group-thread="${CSS.escape(id)}"]`);
      if (!row) continue;
      row.animate([
        { height: "0px", paddingBottom: "0px", overflow: "hidden" },
        { height: `${row.offsetHeight}px`, paddingBottom: getComputedStyle(row).paddingBottom, overflow: "hidden" },
      ], { duration: 180, easing: "cubic-bezier(0.2, 0, 0, 1)" });
    }
  }, [membership, returning]);
  const menu = (thread_id: string): ContextAction[] => {
    const current = membership.get(thread_id);
    return groups.length ? [{ label: "Grupo", icon: <Icon icon={Folders} />, separated: true, children: [
      ...groups.map(g => ({
        label: g.name, icon: current === g.id ? <Icon icon={Check} /> : <GroupIcon group={g} />, disabled: current === g.id,
        run: () => mutation.mutate({ action: "assign", group_id: g.id, thread_id }),
      })),
      ...(current ? [{ label: "Quitar del grupo", icon: <Icon icon={FolderMinus} />, separated: true,
        run: () => mutation.mutate({ action: "remove", group_id: current, thread_id }) }] : []),
    ] }] : [];
  };
  const rename = (g: Group) => (
    <div className="absolute top-0 left-9 right-1 flex h-9 items-center text-sm">
      <input autoFocus aria-label="Nuevo nombre del grupo" defaultValue={g.name}
        onFocus={e => e.currentTarget.select()}
        onBlur={e => {
          const name = e.currentTarget.value.trim();
          edit(null);
          if (name && name !== g.name) {
            suppressTitleAnimation(g.id, name);
            mutation.mutate({ action: "rename", group_id: g.id, name });
          }
        }}
        onKeyDown={e => {
          e.stopPropagation();
          if (e.nativeEvent.isComposing || (e.key !== "Enter" && e.key !== "Escape")) return;
          e.preventDefault();
          if (e.key === "Escape") e.currentTarget.value = g.name;
          e.currentTarget.blur();
        }}
        className="h-7 min-w-0 flex-1 border-b border-current bg-transparent font-medium text-[color:var(--group-color)] !outline-none" />
    </div>
  );
  const [popup, setPopup] = useState<{ id: string; x: number; y: number } | null>(null);
  const openGroupMenu = (id: string, event: ReactMouseEvent) => {
    event.preventDefault();
    setPopup({ id, x: event.clientX, y: event.clientY });
  };
  async function bulk(g: Group, action: "archive_all" | "delete_all") {
    const count = g.thread_ids.length;
    const members = count === 1 ? "1 hilo" : `${count} hilos`;
    const scope = `el grupo «${g.name}» junto con ${members} y sus subagentes`;
    const warning = "Se incluyen los hilos ocultos por filtros y se detendrán los turnos en marcha.";
    let removeWorktrees = false;
    if (action === "delete_all") {
      const confirmed = await askConfirmWithOption(
        `¿Eliminar permanentemente ${scope} de todos los nodos? ${warning} Esta acción no se puede deshacer.`,
        "Eliminar también sus worktrees y cambios locales", "Eliminar todo", false,
      );
      if (!confirmed) return;
      removeWorktrees = confirmed.checked;
    } else if (!await askConfirm(`¿Archivar ${scope}? ${warning} Se conservarán los worktrees.`, "Archivar todo")) {
      return;
    }
    mutation.mutate({ action, group_id: g.id, confirmed_ids: g.thread_ids, remove_worktrees: removeWorktrees });
  }
  const [draft, setDraft] = useState<Group | null>(null);
  const pickerId = useId();
  const picker = useRef<HTMLDivElement>(null);
  const iconButton = useRef<HTMLButtonElement>(null);
  const [choosingIcon, setChoosingIcon] = useState(false);
  useAnchor({ open: choosingIcon, trigger: iconButton, panel: picker, at: "bottom-right" });
  const closeEditor = () => {
    if (picker.current?.matches(":popover-open")) {
      picker.current.hidePopover();
      return;
    }
    setDraft(null);
    setChoosingIcon(false);
  };
  const editor = draft && <Modal title={draft.id ? "Editar grupo" : "Nuevo grupo"} onClose={closeEditor}>
    <form id="edit-group" className="flex items-center gap-3" onSubmit={e => {
      e.preventDefault();
      picker.current?.hidePopover();
      setChoosingIcon(false);
      const name = draft.name.trim();
      if (!name || mutation.isPending) return;
      if (draft.id) suppressTitleAnimation(draft.id, name);
      mutation.mutate({ ...(draft.id ? { action: "edit", group_id: draft.id } : { action: "create" }), name, icon: draft.icon, color: draft.color },
        { onSuccess: () => setDraft(current => current === draft ? null : current) });
    }}>
      <button type="button" aria-label="Cambiar icono" title="Cambiar icono" ref={iconButton} popoverTarget={pickerId}
        className="grid size-10 shrink-0 place-items-center rounded-lg border border-slate-200 hover:border-slate-400 dark:border-border dark:hover:border-muted"
        style={{ color: groupColor(draft.color) }}>
        <GroupIcon group={draft} className="size-6" />
      </button>
      <Input autoFocus required aria-label="Nombre del grupo" placeholder="Nombre del grupo" className="min-w-0 flex-1"
        value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} />
    </form>
    <div id={pickerId} ref={picker} popover="auto" role="dialog" aria-label="Icono del grupo"
      className="popup fixed m-0 max-h-[calc(100dvh-1rem)] w-80 max-w-[calc(100vw-1rem)] space-y-2 overflow-auto overscroll-contain p-2.5"
      style={{ color: groupColor(draft.color) }}
      onBeforeToggle={e => setChoosingIcon(e.newState === "open")}>
      {choosingIcon && <IconChoices shown={groupLook(draft)} disabled={mutation.isPending} pick={icon => {
        setDraft({ ...draft, icon: icon || "auto" });
        picker.current?.hidePopover();
      }} />}
    </div>
    <div className="space-y-4 text-sm">
      <fieldset>
        <legend>Color</legend>
        <GroupColors color={draft.color} choose={color => setDraft({ ...draft, color })} />
      </fieldset>
      {mutation.isError && <p role="alert" className="text-danger-text">{mutation.error.message}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={closeEditor}>Cancelar</Button>
        <Button type="submit" form="edit-group" disabled={!draft.name.trim() || mutation.isPending}>{draft.id ? "Guardar" : "Crear"}</Button>
      </div>
    </div>
  </Modal>;
  const controls = (g: Group, index: number) => {
    const run = (action: string) => mutation.mutate({ action, group_id: g.id });
    return <>
      <button title="Acciones del grupo" aria-label={`Acciones de ${g.name}`} className="rounded p-1 text-slate-500 dark:text-muted hover:bg-slate-100 dark:hover:bg-raised"
        onClick={e => openGroupMenu(g.id, e)} onContextMenu={e => openGroupMenu(g.id, e)}><Icon icon={DotsThree} className="size-5" /></button>
      {popup?.id === g.id && <ContextMenu x={popup.x} y={popup.y} label="Acciones del grupo" onClose={() => setPopup(null)} actions={[
        ...(onNewThread ? [{
          label: "Nuevo hilo",
          icon: <Icon icon={Plus} />,
          children: [
            { label: "Sin proyecto", icon: <ProjectIcon />, run: () => onNewThread(g.id, "") },
            ...(projects.data ?? []).map(p => ({
              label: p.name,
              icon: <ProjectIcon project={p} className="size-4" />,
              run: () => onNewThread(g.id, p.id),
            })),
          ],
        }] : []),
        { label: "Renombrar grupo", icon: <Icon icon={TextT} />, separated: !!onNewThread, run: () => edit(g.id) },
        { label: g.pinned ? "Desfijar grupo" : "Fijar grupo", icon: g.pinned ? <Icon icon={PushPinSlash} /> : <Icon icon={PushPin} />,
          disabled: mutation.isPending, run: () => run(g.pinned ? "unpin" : "pin") },
        { label: "Editar grupo", icon: <Icon icon={SlidersHorizontal} />, run: () => setDraft(g) },
        { label: "Mover grupo", icon: <Icon icon={ArrowsDownUp} />, disabled: mutation.isPending, children: [
          { label: "Subir grupo", icon: <Icon icon={ArrowUp} />, disabled: !index || !!groups[index-1].pinned !== !!g.pinned, run: () => run("up") },
          { label: "Bajar grupo", icon: <Icon icon={ArrowDown} />, disabled: index === groups.length - 1 || !!groups[index+1].pinned !== !!g.pinned, run: () => run("down") },
        ] },
        { label: "Desagrupar", icon: <Icon icon={FolderMinus} />, separated: true, disabled: mutation.isPending, run: async () => {
          if (await askConfirm(`¿Deshacer «${g.name}»? Se eliminará el grupo y se conservarán todos sus hilos sin agrupar.`, "Deshacer grupo")) run("delete");
        } },
        { label: "Archivar todo", icon: <Icon icon={Archive} />, disabled: !g.thread_ids.length || mutation.isPending, run: () => void bulk(g, "archive_all") },
        { label: "Eliminar todo", icon: <Icon icon={Trash} />, danger: true, disabled: mutation.isPending, run: () => void bulk(g, "delete_all") },
      ]} />}
    </>;
  };
  const [height, setHeight] = useState(0);
  const [outside, setOutside] = useState(false);
  const [slot, setSlot] = useState("");
  const [source, setSource] = useState("");
  const [over, setOver] = useState("");
  const origin = membership.get(source);
  const { mutate } = mutation;
  const dragTitle = useRef("");
  // sendHome takes a card back to the group it is in, or to the loose threads.
  function sendHome(id: string, ghost: HTMLElement | null, leavesGroup = false) {
    if (membership.has(id) && !leavesGroup) { landings.current = [{ id, ghost }]; return; }
    closeAnimation.current?.cancel();
    if (ghost) setReturning({ id, ghost });
  }
  function clearDrag() {
    setSlot("");
    setOver("");
    setSource("");
  }
  // landPair puts both cards in the group the server has just created.
  function landPair() {
    const pair = paired.current;
    if (!pair) return;
    paired.current = null;
    captureDrop(pair.id);
    const card = document.querySelector<HTMLElement>(`[data-loose-thread][data-group-thread="${CSS.escape(pair.target)}"] [data-thread-card]`);
    landings.current = [
      { id: pair.target, ghost: card && lift(card, card.getBoundingClientRect(), "1") },
      { id: pair.id, ghost: pair.ghost },
    ];
    clearDrag();
  }
  function startThread(row: HTMLElement, id: string, point: { clientX: number; clientY: number }) {
    setReturning(null);
    dragTitle.current = row.dataset.threadTitle ?? "";
    // Keep a copy even if virtualization unmounts the source during the drag.
    take(row.querySelector<HTMLElement>("[data-thread-card]"), point);
    closeAnimation.current = null;
    const measured = row.getBoundingClientRect().height;
    setHeight(measured);
    if (row.hasAttribute("data-loose-thread") && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      closeAnimation.current = row.animate([
        { height: `${measured}px`, paddingBottom: getComputedStyle(row).paddingBottom },
        { height: "0px", paddingBottom: "0px" },
      ], { duration: 200, easing: "cubic-bezier(0.2, 0, 0, 1)" });
    }
    setOutside(false);
    setSource(id);
  }
  const mouseThread = useRef<{
    hover: (e: ListTarget) => void; drop: (e: ListTarget) => void; finish: () => void;
  } | null>(null);
  const onPointerDown = useListMouseDrag({
    start(handle, point) {
      if (handle.matches("summary")) {
        const group = handle.closest<HTMLElement>("[data-thread-group]")!;
        startGroup(handle, group.dataset.threadGroup!, Number(group.dataset.groupIndex), point);
        return;
      }
      const row = handle.closest<HTMLElement>("[data-group-thread]")!;
      startThread(row, row.dataset.groupThread!, point);
    },
    hover(point) {
      if (moving) hoverGroup(point);
      else mouseThread.current?.hover(point);
    },
    drop(point) {
      if (moving) dropGroup(point);
      else mouseThread.current?.drop(point);
    },
    cancel() {
      if (moving) cancelGroupDrag();
      else mouseThread.current?.finish();
    },
  });
  const drag = {
    // While a new group is being created, its two cards are not in any list yet.
    onPointerDown: (e: Parameters<typeof onPointerDown>[0]) => { if (!paired.current) onPointerDown(e); },
    ...groupDrag,
    onDragStart(e: ReactDragEvent) {
      if (paired.current) { e.preventDefault(); return; }
      const row = (e.target as Element).closest<HTMLElement>("[data-group-thread]");
      const id = row?.dataset.groupThread;
      if (!id) return;
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("application/x-dory-thread", id);
      e.dataTransfer.setData("application/x-dory-thread-title", row.dataset.threadTitle ?? "");
      // Chromium captures the drag image after React has hidden the source.
      // Keep a separate, visible card until that capture finishes.
      const card = row.querySelector<HTMLElement>("[data-thread-card]");
      if (card) {
        const rect = card.getBoundingClientRect();
        const ghost = card.cloneNode(true) as HTMLElement;
        ghost.setAttribute("aria-hidden", "true");
        ghost.className = "contrast-aaa fixed pointer-events-none z-50 rounded-lg bg-white dark:bg-raised";
        Object.assign(ghost.style, {
          left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`,
        });
        document.body.appendChild(ghost);
        e.dataTransfer.setDragImage(ghost, e.clientX - rect.left, e.clientY - rect.top);
        requestAnimationFrame(() => ghost.remove());
      }
      startThread(row, id, { clientX: e.clientX, clientY: e.clientY });
    },
  };
  // The listeners of a drag outlive the render that installed them.
  const actions = useRef({ letGo, sendHome, groups });
  useLayoutEffect(() => { actions.current = { letGo, sendHome, groups }; });
  useLayoutEffect(() => {
    if (!source) return;
    let dropped = false;
    let pending = "";
    let ready = "";
    let timer: number | undefined;
    let dropComposer: HTMLElement | null = null;
    function clearComposer() {
      if (dropComposer) {
        dropComposer.removeAttribute("data-thread-drop-over");
        dropComposer = null;
      }
    }
    function reset() {
      window.clearTimeout(timer);
      pending = ready = "";
      setSlot("");
      setOver("");
    }
    function finish() {
      if (paired.current) return;
      clearComposer();
      if (!dropped) actions.current.sendHome(source, actions.current.letGo(source));
      hand.current = null;
      reset();
      setSource("");
    }
    function target(node: EventTarget | null) {
      const el = node instanceof Element ? node : null;
      const thread = el?.closest<HTMLElement>("[data-group-thread]")?.dataset.groupThread;
      const group = el?.closest<HTMLElement>("[data-thread-group]")?.dataset.threadGroup;
      const id = group ?? (thread === source ? "" : thread ?? "");
      return { id, thread, group };
    }
    function insertion(e: DragEvent | ListTarget) {
      const row = (e.target as Element).closest<HTMLElement>("[data-group-thread]");
      if (!row) return "";
      const rect = row.getBoundingClientRect();
      return e.clientY < rect.top + rect.height / 2
        ? row.dataset.groupThread ?? ""
        : row.nextElementSibling?.getAttribute("data-group-thread") ?? "";
    }
    function hover(e: DragEvent | ListTarget) {
      if (paired.current) return;
      if (hand.current) hand.current.at = { clientX: e.clientX, clientY: e.clientY };
      const composer = (e.target instanceof Element ? e.target : null)?.closest<HTMLElement>("[data-composer-drop]") ?? null;
      if (composer !== dropComposer) {
        clearComposer();
        if (composer) {
          composer.setAttribute("data-thread-drop-over", "true");
          dropComposer = composer;
        }
      }
      if ("dataTransfer" in e) {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = composer ? "copy" : "move";
      }
      if (composer) {
        reset();
        setOutside(false);
        composer.dispatchEvent(new CustomEvent("dory-thread-drag-over", { detail: { clientX: e.clientX, clientY: e.clientY } }));
        return;
      }
      const { id, group, thread } = target(e.target);
      setOutside(!!origin && group !== origin);
      if (group) {
        if (pending !== group) reset();
        pending = group;
        if (group !== origin) setOver(group);
        setSlot(group === origin ? thread ?? source : insertion(e));
        return;
      }
      if (pending === id) return;
      reset();
      if (!id) return;
      pending = id;
      timer = window.setTimeout(() => {
        ready = id;
        setOver(id);
      }, 650);
    }
    function leave(e: DragEvent) {
      if (paired.current) return;
      if (target(e.relatedTarget).id !== pending) reset();
      if (origin && !e.relatedTarget) setOutside(true);
    }
    function drop(e: DragEvent | ListTarget) {
      if (paired.current) return;
      dropped = true;
      if ("dataTransfer" in e) {
        e.preventDefault();
        e.stopPropagation();
      }
      const composer = (e.target instanceof Element ? e.target : null)?.closest<HTMLElement>("[data-composer-drop]") ?? null;
      if (composer) {
        closeAnimation.current?.cancel();
        composer.dispatchEvent(new CustomEvent("dory-thread-drop", { detail: { id: source, title: dragTitle.current, clientX: e.clientX, clientY: e.clientY } }));
        finish();
        return;
      }
      const { id, thread, group } = target(e.target);
      const targetID = group && group !== origin ? insertion(e) || undefined : undefined;
      const ghost = actions.current.letGo(source, { clientX: e.clientX, clientY: e.clientY });
      if (group) {
        landings.current = [{ id: source, ghost }];
        if (group !== origin) {
          placeInSession(group, source, targetID, origin);
          // The thread changes list in the same render that clears the preview.
          setPendingOrder(assign(actions.current.groups, source, group, targetID));
          mutate({ action: "assign", group_id: group, thread_id: source, target_id: targetID });
        } else if (thread && thread !== source) {
          // On downward moves React keeps the preceding siblings mounted.
          // End their preview transitions before swapping transforms for layout.
          const list = (e.target as Element).closest<HTMLElement>("[data-thread-group]");
          if (list) {
            list.removeAttribute("data-sorting");
            void list.offsetHeight;
          }
          finish();
          reorder(group, source, thread);
          return;
        }
      } else if (thread && ready && ready === id) {
        window.clearTimeout(timer);
        paired.current = { id: source, target: thread, ghost };
        mutate({ action: "pair", thread_id: source, target_id: thread });
        return;
      } else {
        actions.current.sendHome(source, ghost, true);
        if (origin) {
          // Remove the row in the same render that clears the drag preview.
          // Keep the cached membership intact for rollback on failure.
          removeFromSession(origin, source);
          setLeaving(current => ({ ...current, [source]: origin }));
          mutate({ action: "remove", group_id: origin, thread_id: source });
        }
      }
      finish();
    }
    mouseThread.current = { hover, drop, finish };
    // Capture outside the list too. A cancelled drag ends without a drop.
    window.addEventListener("dragover", hover, true);
    window.addEventListener("dragleave", leave, true);
    window.addEventListener("drop", drop, true);
    window.addEventListener("dragend", finish, true);
    return () => {
      window.clearTimeout(timer);
      mouseThread.current = null;
      window.removeEventListener("dragover", hover, true);
      window.removeEventListener("dragleave", leave, true);
      window.removeEventListener("drop", drop, true);
      window.removeEventListener("dragend", finish, true);
    };
  }, [source, origin, mutate, reorder, placeInSession, removeFromSession]);
  // Keep the drop targets stationary while the rows slide into the preview order.
  const previewGroup = (group: string, ids: string[]) => {
    const internal = origin === group;
    const incoming = over === group;
    const remaining = internal ? ids.filter(id => id !== source) : ids;
    const from = internal ? ids.indexOf(source) : -1;
    const to = internal && !outside ? ids.indexOf(slot || source) : incoming ? ids.indexOf(slot) : -1;
    return {
      count: internal && outside ? remaining.length : ids.length,
      rows: ids.map((id, index) => {
        const hidden = internal && id === source;
        const close = from >= 0 && index > from && !outside;
        const open = to >= 0 && index - Number(from >= 0 && index > from) >= to;
        const shift = (Number(open) - Number(close)) * height;
        return {
          hidden,
          collapsed: hidden && outside,
          last: remaining.at(-1) === id,
          shift,
          style: hidden ? { opacity: 0 } : !shift ? {} : { transform: `translate3d(0, ${shift}px, 0)` },
        };
      }),
    };
  };
  const indicator = (id: string) => {
    const active = over === id;
    const tone = "var(--dory-tint-blue)";

    return (
      <>
        <span aria-hidden={!active} data-active={active} style={{ color: tone }}
          className="thread-group-target pointer-events-none flex items-center gap-2 overflow-hidden pl-3 pr-2 text-sm font-medium">
          <Icon icon={ListDashes} className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate">Nuevo grupo</span>
          <span className="shrink-0 text-xs font-normal tabular-nums text-slate-500 dark:text-muted">2</span>
        </span>
        <span aria-hidden className="thread-group-outline pointer-events-none absolute left-5 top-9 z-10 w-3.5 text-slate-300 dark:text-border-strong">
          <svg width="14" height="24" fill="none" stroke="currentColor">
            <path d="M.5 0 V10.5 Q.5 18.5 8.5 18.5 H14" />
          </svg>
        </span>
      </>
    );
  };
  const unpinGroup = (id: string) => mutation.mutate({ action: "unpin", group_id: id });
  const archived = (query.data ?? []).filter(g => g.archived && g.thread_ids.length);
  const archivedIDs = new Set(archived.flatMap(g => g.thread_ids));
  // A group without id is a new one: the editor creates it on submit.
  const newGroup = () => { mutation.reset(); setDraft({ id: "", name: "", icon: "auto", color: colors[0][1], thread_ids: [], archived: false }); };
  return { editor, newGroup, moving, menuGroup: popup?.id, isOpen, toggleGroup, unpinGroup, groupHandle, groupList, groupStyle, drag, returning, setReturning, height, source, origin, previewGroup, over, indicator, archived, archivedIDs, groups, membership, menu, error: query.error ?? mutation.error ?? visibility.error, controls, openGroupMenu, renaming, rename, sessionOrder, setDisplayedOrder };
}
