import { createContext, useEffect, useState, type DragEvent as ReactDragEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, ArrowDown, ArrowUp, Folders, PencilSimple, Plus, Trash } from "@phosphor-icons/react";
import { post } from "../../api/http";
import { qk } from "../../api/queries/keys";
import { askConfirm } from "../../components/confirm";
import type { ContextAction } from "../../components/context-menu";
import { ErrorText } from "../../components/ui";

type Group = { id: string; name: string; thread_ids: string[]; archived: boolean };
type Action = { target_id?: string; action: string; group_id?: string; thread_id?: string; name?: string };
const key = ["thread-groups"];
const send = (body: Action) => post<Group[]>("/thread-groups", body);
export const GroupMenu = createContext<(id: string) => ContextAction[]>(() => []);

export function useNamedGroups() {
  const qc = useQueryClient();
  const [editing, edit] = useState<Group | "new" | null>(null);
  const query = useQuery({ queryKey: key, queryFn: () => send({ action: "list" }), refetchInterval: 10000 });
  const mutation = useMutation({
    mutationFn: send,
    onSuccess: (groups, input) => {
      qc.setQueryData(key, groups);
      if (input.name) edit(null);
    },
    onSettled: (_, __, input) => {
      void qc.invalidateQueries({ queryKey: key });
      if (input.action === "archive") void qc.invalidateQueries({ queryKey: qk.threads() });
    },
  });
  const groups = (query.data ?? []).filter(g => !g.archived);
  const membership = new Map(groups.flatMap(g => g.thread_ids.map(id => [id, g.id] as const)));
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
    {editing && <form key={editing === "new" ? "new" : editing.id} className="flex gap-2 p-2 text-sm"
      onSubmit={e => {
        e.preventDefault();
        const name = String(new FormData(e.currentTarget).get("name")).trim();
        if (name) mutation.mutate(editing === "new" ? { action: "create", name } : { action: "rename", group_id: editing.id, name });
      }}>
      <input autoFocus required name="name" aria-label="Nombre del grupo" placeholder="Nombre del grupo"
        defaultValue={editing === "new" ? "" : editing.name} onKeyDown={e => { if (e.key === "Escape") edit(null); }}
        className="min-w-0 flex-1 rounded border border-slate-400 bg-transparent px-2" />
      <button disabled={mutation.isPending}>Guardar</button>
      <button type="button" onClick={() => edit(null)}>Cancelar</button>
    </form>}
  </>;
  const create = <button title="Nuevo grupo de hilos" aria-label="Nuevo grupo de hilos" onClick={() => edit("new")}
    className="flex items-center rounded-lg px-1 py-2 text-xs hover:bg-slate-100 dark:hover:bg-raised"><Plus /> Grupo</button>;
  const controls = (g: Group, index: number) => {
    const run = (action: string) => mutation.mutate({ action, group_id: g.id });
    return <div className="flex shrink-0 text-base [&>button]:p-1 [&>button:disabled]:opacity-30">
      <button title="Subir grupo" disabled={!index} onClick={() => run("up")}><ArrowUp /></button>
      <button title="Bajar grupo" disabled={index === groups.length - 1} onClick={() => run("down")}><ArrowDown /></button>
      <button title="Renombrar grupo" onClick={() => edit(g)}><PencilSimple /></button>
      <button title="Eliminar grupo" disabled={mutation.isPending} onClick={async () => {
        if (await askConfirm(`¿Eliminar «${g.name}»? Sus hilos se conservarán sin agrupar.`, "Eliminar grupo")) run("delete");
      }}><Trash /></button>
      <button title="Archivar grupo" disabled={mutation.isPending} onClick={async () => {
        if (await askConfirm(`¿Archivar «${g.name}» con todos sus hilos y subagentes, incluidos los ocultos por filtros? Los turnos en marcha quedarán pendientes.`, "Archivar grupo")) run("archive");
      }}><Archive /></button>
    </div>;
  };
  const [source, setSource] = useState("");
  const [over, setOver] = useState("");
  const origin = membership.get(source);
  const { mutate } = mutation;
  const drag = {
    onDragStart(e: ReactDragEvent) {
      const row = (e.target as Element).closest<HTMLElement>("[data-group-thread]");
      const id = row?.dataset.groupThread;
      if (!id) return;
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("application/x-dory-thread", id);
      setSource(id);
    },
  };
  useEffect(() => {
    if (!source) return;
    let pending = "";
    let ready = "";
    let timer: number | undefined;
    function reset() {
      window.clearTimeout(timer);
      pending = ready = "";
      setOver("");
    }
    function finish() {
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
    function hover(e: DragEvent) {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      const { id, group } = target(e.target);
      if (pending === id) return;
      reset();
      if (!id) return;
      pending = id;
      if (group) {
        if (group !== origin) setOver(group);
        return;
      }
      timer = window.setTimeout(() => {
        ready = id;
        setOver(id);
      }, 650);
    }
    function leave(e: DragEvent) {
      if (target(e.relatedTarget).id !== pending) reset();
    }
    function drop(e: DragEvent) {
      e.preventDefault();
      e.stopPropagation();
      const { id, thread, group } = target(e.target);
      if (group) {
        if (group !== origin) mutate({ action: "assign", group_id: group, thread_id: source });
      } else if (thread && ready && ready === id) {
        mutate({ action: "pair", thread_id: source, target_id: thread });
      } else if (origin) {
        mutate({ action: "remove", group_id: origin, thread_id: source });
      }
      finish();
    }
    // Capture outside the list too. A cancelled drag ends without a drop.
    window.addEventListener("dragover", hover, true);
    window.addEventListener("dragleave", leave, true);
    window.addEventListener("drop", drop, true);
    window.addEventListener("dragend", finish, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("dragover", hover, true);
      window.removeEventListener("dragleave", leave, true);
      window.removeEventListener("drop", drop, true);
      window.removeEventListener("dragend", finish, true);
    };
  }, [source, origin, mutate]);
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
  return { drag, over, indicator, archived, archivedIDs, groups, membership, menu, editor, create, controls };
}
