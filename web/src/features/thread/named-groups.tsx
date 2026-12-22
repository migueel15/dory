import { createContext, useCallback, useLayoutEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent, type MouseEvent as ReactMouseEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, DotsThree, Folders, Plus, X } from "@phosphor-icons/react";
import { useListMouseDrag, type ListTarget } from "./list-mouse-drag";
import { post } from "../../api/http";
import { qk } from "../../api/queries/keys";
import { askConfirm } from "../../components/confirm";
import { ContextMenu, type ContextAction } from "../../components/context-menu";
import { ErrorText } from "../../components/ui";

type Group = { id: string; name: string; thread_ids: string[]; archived: boolean };
type Action = { target_id?: string; action: string; group_id?: string; thread_id?: string; name?: string };
const key = qk.threadGroups();
const send = (body: Action) => post<Group[]>("/thread-groups", body);
export const GroupMenu = createContext<(id: string) => ContextAction[]>(() => []);

export function useNamedGroups() {
  const qc = useQueryClient();
  const [editing, edit] = useState<Group | "new" | null>(null);
  const query = useQuery({ queryKey: key, queryFn: () => send({ action: "list" }) });
  // Commit the preview order in the same render that removes the transforms.
  // Query observers can receive the cache update a frame after the drop.
  const [dropOrder, setDropOrder] = useState<{ previous: Group[]; next: Group[] } | null>(null);
  const [pendingOrder, setPendingOrder] = useState<Group[] | null>(null);
  const mutation = useMutation({
    mutationFn: send,
    onMutate: input => {
      if (input.action === "move") {
        return qc.cancelQueries({ queryKey: key });
      }
      if (input.action === "assign" && input.thread_id) {
        const id = input.thread_id;
        qc.setQueryData<Group[]>(key, old => old?.map(g => {
          const ids = g.thread_ids.filter(member => member !== id);
          if (g.id === input.group_id) {
            const at = input.target_id ? ids.indexOf(input.target_id) : -1;
            ids.splice(at < 0 ? ids.length : at, 0, id);
          }
          return { ...g, thread_ids: ids, archived: g.archived || (!!g.thread_ids.length && !ids.length) };
        }));
        return;
      }
    },
    onSuccess: (groups, input) => {
      const previous = qc.getQueryData<Group[]>(key);
      const next = qc.setQueryData<Group[]>(key, groups);
      if (input.action === "move" && previous && next) setDropOrder({ previous, next });
      if (input.name) edit(null);
    },
    onSettled: (_, __, input) => {
      if (input.action === "move") setPendingOrder(null);
      void qc.invalidateQueries({ queryKey: key });
      if (input.action === "archive") void qc.invalidateQueries({ queryKey: qk.threads() });
    },
  });
  const displayed = dropOrder && query.data === dropOrder.previous ? dropOrder.next : query.data;
  const reorder = useCallback((group: string, fromID: string, toID: string) => {
    const previous = qc.getQueryData<Group[]>(key);
    if (!previous) return;
    const next = qc.setQueryData<Group[]>(key, previous.map(g => {
      if (g.id !== group) return g;
      const ids = [...g.thread_ids];
      const from = ids.indexOf(fromID), to = ids.indexOf(toID);
      if (from < 0 || to < 0) return g;
      ids.splice(to, 0, ...ids.splice(from, 1));
      return { ...g, thread_ids: ids };
    }));
    if (next) setDropOrder({ previous, next });
  }, [qc]);
  const groups = useMemo(() => pendingOrder ?? (displayed ?? []).filter(g => !g.archived), [displayed, pendingOrder]);
  const [moving, setMoving] = useState<{ id: string; to: number; height: number } | null>(null);
  const expanded = useRef<HTMLDetailsElement | null>(null);
  function finishGroupDrag() {
    setMoving(null);
  }
  useLayoutEffect(() => {
    const details = expanded.current;
    if (moving || !details) return;
    expanded.current = null;
    // Establish the collapsed layout after React moves the keyed row.
    // A quick drop may still have a closing transition in progress.
    details.setAttribute("data-reset-collapse", "");
    void details.offsetHeight;
    details.removeAttribute("data-reset-collapse");
    details.open = true;
  }, [moving]);
  function startGroup(header: HTMLElement, id: string, index: number) {
    const details = header.closest("details")!;
    expanded.current = details.open ? details : null;
    details.open = false;
    setMoving({ id, to: index, height: header.offsetHeight });
  }
  function groupHandle(id: string, index: number) {
    return {
      draggable: !mutation.isPending && !editing,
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
        startGroup(header, id, index);
      },
      onDragEnd: finishGroupDrag,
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
      const middle = row.offsetTop + row.offsetHeight / 2;
      if (index < from && y < middle) {
        to = Math.min(to, index);
      } else if (index > from && y > middle) {
        to = index;
      }
    }
    return to;
  }
  function hoverGroup(clientY: number) {
    const to = groupDestination(clientY);
    if (moving && to >= 0 && moving.to !== to) setMoving({ ...moving, to });
  }
  function dropGroup(clientY: number) {
    if (!moving) return;
    const to = groupDestination(clientY);
    finishGroupDrag();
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
      hoverGroup(event.clientY);
    },
    onDrop(event: ReactDragEvent) {
      if (!moving) return;
      event.preventDefault();
      dropGroup(event.clientY);
    },
  };
  const membership = useMemo(() => new Map(groups.flatMap(g => g.thread_ids.map(id => [id, g.id] as const))), [groups]);
  const grip = useRef({ x: 0, y: 0 });
  const [returning, setReturning] = useState<{ id: string; left: number; top: number } | null>(null);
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
    return groups.length ? [{ label: "Grupo", children: [
      ...groups.map(g => ({
        label: (current === g.id ? "✓ " : "") + g.name, disabled: current === g.id,
        run: () => mutation.mutate({ action: "assign", group_id: g.id, thread_id }),
      })),
      ...(current ? [{ label: "Quitar del grupo", separated: true,
        run: () => mutation.mutate({ action: "remove", group_id: current, thread_id }) }] : []),
    ] }] : [];
  };
  const editor = <>
    <ErrorText error={query.error ?? mutation.error} />
    {editing === "new" && <form className="flex gap-2 p-2 text-sm"
      onSubmit={e => {
        e.preventDefault();
        const name = String(new FormData(e.currentTarget).get("name")).trim();
        if (name) mutation.mutate({ action: "create", name });
      }}>
      <input autoFocus required name="name" aria-label="Nombre del grupo" placeholder="Nombre del grupo"
        onKeyDown={e => { if (e.key === "Escape") edit(null); }}
        className="min-w-0 flex-1 rounded border border-slate-400 bg-transparent px-2" />
      <button disabled={mutation.isPending}>Guardar</button>
      <button type="button" onClick={() => edit(null)}>Cancelar</button>
    </form>}
  </>;
  const renaming = editing && editing !== "new" ? editing.id : null;
  const rename = (g: Group) => (
    <form className="absolute top-0 left-14 right-1 flex h-9 items-center gap-1 text-sm"
      onKeyDown={e => {
        e.stopPropagation();
        if (e.key === "Escape" && !mutation.isPending) edit(null);
      }}
      onSubmit={e => {
        e.preventDefault();
        const name = String(new FormData(e.currentTarget).get("name")).trim();
        if (!name || mutation.isPending) return;
        if (name === g.name) edit(null);
        else mutation.mutate({ action: "rename", group_id: g.id, name });
      }}>
      <input autoFocus required pattern=".*\S.*" name="name" aria-label="Nuevo nombre del grupo"
        defaultValue={g.name} onFocus={e => e.currentTarget.select()}
        className="h-7 min-w-0 flex-1 border-b border-teal-600 bg-transparent font-medium text-teal-700 !outline-none selection:bg-teal-200 dark:border-teal-400 dark:text-teal-300 dark:selection:bg-teal-800" />
      <button type="submit" disabled={mutation.isPending} title="Guardar (Intro)" aria-label="Guardar nombre"
        className="grid size-7 shrink-0 place-items-center rounded text-teal-700 hover:bg-slate-100 dark:text-teal-300 dark:hover:bg-raised"><Check weight="regular" className="size-4" /></button>
      <button type="button" disabled={mutation.isPending} onClick={() => edit(null)} title="Cancelar (Esc)" aria-label="Cancelar cambio de nombre"
        className="grid size-7 shrink-0 place-items-center rounded text-slate-500 hover:bg-slate-100 dark:text-muted dark:hover:bg-raised"><X weight="regular" className="size-4" /></button>
    </form>
  );
  const create = <button title="Nuevo grupo de hilos" aria-label="Nuevo grupo de hilos" onClick={() => edit("new")}
    className="flex items-center rounded-lg px-1 py-2 text-xs hover:bg-slate-100 dark:hover:bg-raised"><Plus /> Grupo</button>;
  const [popup, setPopup] = useState<{ id: string; x: number; y: number } | null>(null);
  const openGroupMenu = (id: string, event: ReactMouseEvent) => {
    event.preventDefault();
    setPopup({ id, x: event.clientX, y: event.clientY });
  };
  const controls = (g: Group, index: number) => {
    const run = (action: string) => mutation.mutate({ action, group_id: g.id });
    return <>
      <button title="Acciones del grupo" aria-label={`Acciones de ${g.name}`} className="rounded p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-raised"
        onClick={e => openGroupMenu(g.id, e)} onContextMenu={e => openGroupMenu(g.id, e)}><DotsThree weight="bold" className="size-5" /></button>
      {popup?.id === g.id && <ContextMenu x={popup.x} y={popup.y} label="Acciones del grupo" onClose={() => setPopup(null)} actions={[
        { label: "Renombrar grupo", run: () => edit(g) },
        { label: "Subir grupo", disabled: !index, run: () => run("up") },
        { label: "Bajar grupo", disabled: index === groups.length - 1, run: () => run("down") },
        { label: "Archivar grupo", separated: true, disabled: mutation.isPending, run: async () => {
          if (await askConfirm(`¿Archivar «${g.name}» con todos sus hilos y subagentes, incluidos los ocultos por filtros? Los turnos en marcha quedarán pendientes.`, "Archivar grupo")) run("archive");
        } },
        { label: "Eliminar grupo", danger: true, disabled: mutation.isPending, run: async () => {
          if (await askConfirm(`¿Eliminar «${g.name}»? Sus hilos se conservarán sin agrupar.`, "Eliminar grupo")) run("delete");
        } },
      ]} />}
    </>;
  };
  const [height, setHeight] = useState(0);
  const landing = useRef<{ id: string; group: string; y: number } | null>(null);
  useLayoutEffect(() => {
    const point = landing.current;
    if (!point) return;
    landing.current = null;
    const row = document.querySelector<HTMLElement>(`[data-thread-group="${CSS.escape(point.group)}"] [data-group-thread="${CSS.escape(point.id)}"] .group-member`);
    if (!row || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const rect = row.getBoundingClientRect();
    const dy = point.y - rect.top - rect.height / 2;
    row.animate([{ transform: `translateY(${dy}px)` }, { transform: "translateY(0)" }],
      { duration: 180, easing: "cubic-bezier(0.2, 0.9, 0.3, 1)" });
  }, [displayed]);
  const [outside, setOutside] = useState(false);
  const [slot, setSlot] = useState("");
  const [source, setSource] = useState("");
  const [over, setOver] = useState("");
  const origin = membership.get(source);
  const { mutate } = mutation;
  function startThread(row: HTMLElement, id: string) {
    setReturning(null);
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
        startGroup(handle, group.dataset.threadGroup!, Number(group.dataset.groupIndex));
        return;
      }
      const row = handle.closest<HTMLElement>("[data-group-thread]")!;
      const rect = (handle.querySelector("[data-thread-card]") ?? handle).getBoundingClientRect();
      grip.current = { x: point.clientX - rect.left, y: point.clientY - rect.top };
      startThread(row, row.dataset.groupThread!);
    },
    hover(point) {
      if (moving) hoverGroup(point.clientY);
      else mouseThread.current?.hover(point);
    },
    drop(point) {
      if (moving) dropGroup(point.clientY);
      else mouseThread.current?.drop(point);
    },
    cancel() {
      if (moving) finishGroupDrag();
      else mouseThread.current?.finish();
    },
  });
  const drag = {
    onPointerDown,
    ...groupDrag,
    onDragStart(e: ReactDragEvent) {
      const row = (e.target as Element).closest<HTMLElement>("[data-group-thread]");
      const id = row?.dataset.groupThread;
      if (!id) return;
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("application/x-dory-thread", id);
      // Chromium captures the drag image after React has hidden the source.
      // Keep a separate, visible card until that capture finishes.
      const card = row.querySelector<HTMLElement>("[data-thread-card]");
      if (card) {
        const rect = card.getBoundingClientRect();
        const ghost = card.cloneNode(true) as HTMLElement;
        ghost.setAttribute("aria-hidden", "true");
        ghost.className = "fixed pointer-events-none z-50 rounded-lg bg-white dark:bg-raised";
        Object.assign(ghost.style, {
          left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`,
        });
        document.body.appendChild(ghost);
        const x = e.clientX - rect.left, y = e.clientY - rect.top;
        grip.current = { x, y };
        e.dataTransfer.setDragImage(ghost, x, y);
        requestAnimationFrame(() => ghost.remove());
      }
      startThread(row, id);
    },
  };
  useLayoutEffect(() => {
    if (!source) return;
    let dropped = false;
    let pending = "";
    let ready = "";
    let timer: number | undefined;
    function reset() {
      window.clearTimeout(timer);
      pending = ready = "";
      setSlot("");
      setOver("");
    }
    function finish() {
      if (!dropped) closeAnimation.current?.reverse();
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
      if ("dataTransfer" in e) {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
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
      if (target(e.relatedTarget).id !== pending) reset();
      if (origin && !e.relatedTarget) setOutside(true);
    }
    function drop(e: DragEvent | ListTarget) {
      dropped = true;
      if ("dataTransfer" in e) {
        e.preventDefault();
        e.stopPropagation();
      }
      const { id, thread, group } = target(e.target);
      if (group) {
        if (group !== origin) {
          landing.current = { id: source, group, y: e.clientY };
          mutate({ action: "assign", group_id: group, thread_id: source, target_id: insertion(e) || undefined });
        } else if (thread && thread !== source) {
          landing.current = { id: source, group, y: e.clientY };
          // On downward moves React keeps the preceding siblings mounted.
          // End their preview transitions before swapping transforms for layout.
          const list = (e.target as Element).closest<HTMLElement>("[data-thread-group]");
          if (list) {
            list.removeAttribute("data-sorting");
            void list.offsetHeight;
          }
          finish();
          reorder(group, source, thread);
          mutate({ action: "reorder", group_id: group, thread_id: source, target_id: thread });
          return;
        }
      } else if (thread && ready && ready === id) {
        mutate({ action: "pair", thread_id: source, target_id: thread });
      } else {
        closeAnimation.current?.cancel();
        setReturning({ id: source, left: e.clientX - grip.current.x, top: e.clientY - grip.current.y });
        if (origin) mutate({ action: "remove", group_id: origin, thread_id: source });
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
  }, [source, origin, mutate, reorder]);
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

    return (
      <>
        <span aria-hidden={!active} data-active={active} className="thread-group-target pointer-events-none flex items-center gap-1.5 overflow-hidden rounded-t-lg bg-blue-50 px-2.5 text-xs font-medium text-blue-700 dark:bg-slate-900 dark:text-blue-300">
          <Folders className="size-4 shrink-0" />
          <span className="truncate">Nuevo grupo</span>
        </span>
        <span aria-hidden className="thread-group-outline pointer-events-none absolute inset-0 z-20 rounded-lg border-2 border-blue-500 bg-blue-500/10" />
      </>
    );
  };
  const archived = (query.data ?? []).filter(g => g.archived);
  const archivedIDs = new Set(archived.flatMap(g => g.thread_ids));
  return { moving, groupHandle, groupList, groupStyle, drag, returning, setReturning, height, source, origin, previewGroup, over, indicator, archived, archivedIDs, groups, membership, menu, editor, create, controls, openGroupMenu, renaming, rename };
}
