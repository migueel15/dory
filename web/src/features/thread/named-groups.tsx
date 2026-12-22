import { createContext, useState, type DragEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, ArrowDown, ArrowUp, PencilSimple, Plus, Trash } from "@phosphor-icons/react";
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
  const finish = () => { setSource(""); setOver(""); };
  const origin = membership.get(source);
  const target = (e: DragEvent) => {
    const el = e.target as HTMLElement;
    const thread = el.closest<HTMLElement>("[data-group-thread]")?.dataset.groupThread;
    const group = el.closest<HTMLElement>("[data-thread-group]")?.dataset.threadGroup;
    return { thread, group };
  };
  const drag = {
    onDragStart(e: DragEvent) {
      const { thread } = target(e);
      if (!thread) return;
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("application/x-dory-thread", thread);
      setSource(thread);
    },
    onDragOver(e: DragEvent) {
      if (!source) return;
      e.preventDefault();
      const { thread, group } = target(e);
      setOver(thread === source || (group && group === origin) ? "" : thread || group || "outside");
    },
    onDragLeave(e: DragEvent) {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver("");
    },
    onDragEnd: finish,
    onDrop(e: DragEvent) {
      if (!source) return;
      e.preventDefault();
      const { thread, group } = target(e);
      finish();
      if (thread === source || (group && group === origin)) return;
      if (group) mutation.mutate({ action: "assign", group_id: group, thread_id: source });
      else if (thread) mutation.mutate({ action: "pair", thread_id: source, target_id: thread });
      else if (origin) mutation.mutate({ action: "remove", group_id: origin, thread_id: source });
    },
  };
  const highlight = (id: string) => over === id ? "rounded-lg outline-2 -outline-offset-2 outline-blue-500" : "";
  const archived = (query.data ?? []).filter(g => g.archived);
  const archivedIDs = new Set(archived.flatMap(g => g.thread_ids));
  return { drag, origin, highlight, archived, archivedIDs, groups, membership, menu, editor, create, controls };
}
