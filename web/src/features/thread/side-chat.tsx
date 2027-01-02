import { ArrowSquareOut, ChatsCircle, FolderPlus, GitBranch, Quotes, Trash } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { api } from "../../api/client";
import { useProjects, useThreadView } from "../../api/queries/hooks";
import { qk } from "../../api/queries/keys";
import { useThreadSummary } from "../../api/queries/threads";
import { askConfirm } from "../../components/confirm";
import { ContextMenu } from "../../components/context-menu";
import { Icon } from "../../components/icon";
import { ErrorText, iconButton, uuid } from "../../components/ui";
import { addDraftQuote } from "../../lib/draft-quotes";
import { useOpenConversation } from "../../lib/side-chats";
import { ThreadChat } from "./thread";

// SideTabLabel names the tab of a conversation and shows what it needs.
export function SideTabLabel({ id }: { id: string }) {
  const t = useThreadSummary(id, { refetchInterval: 3000 }).data;
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="truncate">{t?.title || "Chat lateral"}</span>
      {t?.status === "working" && <span aria-label="Trabajando" className="size-2.5 shrink-0 animate-spin rounded-full border-2 border-info border-t-transparent" />}
      {(t?.status === "waiting" || (t?.pending_questions ?? 0) > 0) && <span aria-label="Te necesita" className="size-1.5 shrink-0 rounded-full bg-warning" />}
      {t?.status === "error" && <span aria-label="Error" className="size-1.5 shrink-0 rounded-full bg-danger" />}
    </span>
  );
}

// SideChat is a side chat or a subagent of hostId shown in its panel, with the
// same conversation and composer as the main view.
export function SideChat({ hostId, id, onGone }: { hostId: string; id: string; onGone: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const summary = useThreadSummary(id);
  const view = useThreadView(id, { staleTime: 5_000 });
  const projects = useProjects();
  const open = useOpenConversation();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const t = summary.data;
  if (t === null) return <p className="p-4 text-sm text-slate-500 dark:text-muted">Esta conversación ya no está disponible.</p>;
  const side = !!t?.side_of;
  const label = side
    ? t?.mode === "chat" ? "Chat lateral" : "Chat lateral · comparte carpeta y cambios en disco"
    : t?.parent_id ? "Subagente" : t?.archived_at ? "Hilo archivado" : "Hilo";
  const empty = !view.data?.messages.length;
  const addToHost = () => {
    if (!t) return;
    addDraftQuote(hostId, { id: uuid(), text: `Chat lateral «${t.title}»`, reply: "", side: { id, title: t.title } });
  };
  const remove = async () => {
    if (!(await askConfirm("¿Eliminar este chat lateral permanentemente? No se puede deshacer.", "Eliminar"))) return;
    try {
      await api.threadAction(id, { action: "delete", keep_worktree: true });
      onGone();
      await qc.invalidateQueries({ queryKey: qk.threads() });
    } catch (e) { setError(e as Error); }
  };
  const continueIn = async (project: string) => {
    try {
      const created = await api.threadAction(id, { action: "continue_project", project_id: project });
      await qc.invalidateQueries({ queryKey: qk.threads() });
      void navigate({ to: "/threads/$threadId", params: { threadId: created.id } });
    } catch (e) { setError(e as Error); }
  };
  const others = (projects.data ?? []).filter((p) => p.id !== t?.project_id);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b border-slate-200 px-3 py-1 text-xs text-slate-500 dark:border-border dark:text-muted">
        <Icon icon={ChatsCircle} className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {!side && t?.branch && (
          <span className="inline-flex min-w-0 max-w-[40%] shrink items-center gap-1 truncate rounded bg-slate-100 px-1.5 py-0.5 text-[0.6875rem] font-medium text-slate-600 dark:bg-raised dark:text-text-secondary" title={`Rama ${t.branch}`}>
            <Icon icon={GitBranch} className="size-3 shrink-0" />
            <span className="truncate">{t.branch}</span>
          </span>
        )}
        {side && <button type="button" onClick={addToHost} disabled={empty} title={empty ? "El chat lateral está vacío" : "Añadir al chat principal como referencia"} aria-label="Añadir al chat" className={iconButton}><Icon icon={Quotes} className="size-4" /></button>}
        {side && t?.mode !== "chat" && <button type="button" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.left, y: r.bottom + 4 }); }} disabled={empty || !others.length} title="Crear un hilo en otro proyecto con este contexto" aria-label="Continuar en otro proyecto" className={iconButton}><Icon icon={FolderPlus} className="size-4" /></button>}
        {t && <button type="button" {...open(t, "main")} title="Abrir en vista principal" aria-label="Abrir en vista principal" className={iconButton}><Icon icon={ArrowSquareOut} className="size-4" /></button>}
        {side && <button type="button" onClick={() => void remove()} title="Eliminar chat lateral" aria-label="Eliminar chat lateral" className={iconButton}><Icon icon={Trash} className="size-4" /></button>}
      </div>
      <ErrorText error={error} />
      <ThreadChat threadId={id} embedded panelThreadId={hostId} />
      {menu && <ContextMenu x={menu.x} y={menu.y} label="Continuar en otro proyecto" onClose={() => setMenu(null)} actions={others.map((p) => ({ label: p.name, run: () => void continueIn(p.id) }))} />}
    </div>
  );
}
