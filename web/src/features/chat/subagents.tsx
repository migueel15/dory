import { Archive,ArrowBendLeftUp,Clock,WarningCircle,CaretDown,CaretRight,CheckCircle,GitPullRequest,Robot } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode,useState } from "react";
import { type CardPull,type Message,type Thread } from "../../api/client";
import { useBoard } from "../../api/queries/hooks";
import { qk } from "../../api/queries/keys";
import { useInterrupt,useThreadChildren,useThreadRelated,useThreadSides,useThreadSummary } from "../../api/queries/threads";
import { Md } from "../../components/markdown";
import { ProviderIcon } from "../composer/launch-picker";
import { useArchiveFlow } from "../thread/thread-menu";
import { useOpenConversation } from "../../lib/side-chats";

// useSubagents lists the children of a thread, archived ones included: they
// are the finished subagents.
export function useSubagents(id: string, enabled = true) {
  return useThreadChildren(id, { enabled, refetchInterval: enabled ? 3000 : false });
}

type Group = "working" | "action" | "done";
const groupOf = (t: Thread): Group => t.archived_at ? "done" : (t.status === "waiting" || (t.pending_questions ?? 0) > 0 || t.status === "error") ? "action" : t.status === "working" ? "working" : "done";
const statusDot = (t: Thread, g: Group) => {
  const base = "absolute right-0.5 top-0.5 size-1.5 rounded-full";
  if (g === "working") return `${base} bg-blue-500`;
  if (g === "action") return t.status === "error" ? `${base} bg-red-500` : `${base} bg-amber-500`;
  return `${base} bg-emerald-500`;
};

function relativeTime(iso: string | null | undefined) {
  if (!iso) return "";
  const ms = Math.max(0, Date.now() - Date.parse(iso));
  if (!Number.isFinite(ms)) return "";
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

const PR_TONE: Record<string, string> = {
  open: "text-emerald-600 dark:text-emerald-400",
  draft: "text-slate-500 dark:text-muted",
  merged: "text-purple-600 dark:text-purple-400",
  closed: "text-red-600 dark:text-red-400",
};

// SubagentRow is one child of the open thread. An unarchived one can be
// stopped while it works, or archived alone, leaving parent and siblings be.
function SubagentRow({ t, g, pulls, onStop, stopping }: { t: Thread; g: Group; pulls?: CardPull[]; onStop: () => void; stopping: boolean }) {
  const flow = useArchiveFlow(t);
  const open = useOpenConversation();
  const action = "grid size-6 shrink-0 place-items-center rounded [@media(hover:hover)]:hidden [@media(hover:hover)]:group-hover:grid focus:grid";
  const activePulls = pulls ?? [];
  const modelTip = [t.model || t.provider, t.effort && `razonamiento ${t.effort}`].filter(Boolean).join(" · ");
  const time = relativeTime(t.last_activity_at ?? t.created_at);
  return (
    <div className="group flex items-center gap-1.5 rounded-lg px-1.5 py-1.5 hover:bg-slate-100 dark:hover:bg-raised">
      <span className="relative grid size-7 shrink-0 place-items-center [&_img]:size-6 [&_svg]:size-6" title={modelTip}>
        <ProviderIcon driver={t.provider} model={t.model} />
        <span className={statusDot(t, g)} />
      </span>
      <div className="min-w-0 flex-1">
        <button type="button" {...open(t)} className="block w-full min-w-0 text-left" title={t.title}>
          <div className="truncate text-sm font-semibold">{t.title || "Subagente"}</div>
        </button>
        {activePulls.length > 0 && (
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[0.6875rem] text-slate-500 dark:text-muted">
            {activePulls.map((pr) => (
              <a key={`${pr.repo}#${pr.number}`} href={pr.url} target="_blank" rel="noreferrer" title={pr.title || `PR #${pr.number}`}
                className={`inline-flex shrink-0 items-center gap-0.5 font-medium hover:underline ${PR_TONE[pr.state] ?? "text-slate-500"}`}>
                <Icon icon={GitPullRequest} className="size-3 shrink-0" />
                <span>#{pr.number}</span>
              </a>
            ))}
          </div>
        )}
      </div>
      {time && <span className="shrink-0 text-xs tabular-nums text-slate-400 dark:text-muted [@media(hover:hover)]:group-hover:hidden">{time}</span>}
      {g === "working" && <button type="button" aria-label={`Parar ${t.title}`} title="Parar" onClick={onStop} disabled={stopping}
        className={action}><span className="size-2.5 rounded-[2px] bg-red-500" /></button>}
      {!t.archived_at && <button type="button" aria-label={`Archivar ${t.title}`} title="Archivar subagente" onClick={flow.archiveChild} disabled={flow.pending}
        className={action}><Icon icon={Archive} className="size-3.5 text-slate-500" /></button>}
    </div>
  );
}

const ACTIVE_ORDER: Record<Group, number> = { working: 0, action: 1, done: 2 };
const VISIBLE_LIMIT = 5;

// Subagents is the section of the thread panel with the child threads:
// active ones (working, waiting, error) flat on top, and a toggle for finished ones.
export function Subagents({ threadId, shown }: { threadId: string; shown: boolean }) {
  const children = useSubagents(threadId, shown);
  const board = useBoard("", { enabled: shown, staleTime: 30_000 }, true);
  const [expanded, setExpanded] = useState(false);
  const [openDone, setOpenDone] = useState(false);
  const qc = useQueryClient();
  const stop = useInterrupt({ onSettled: () => qc.invalidateQueries({ queryKey: qk.threads() }) });
  const list = children.data ?? [];
  if (!list.length) return null;
  const byRecent = (a: Thread, b: Thread) => (b.last_activity_at ?? b.created_at).localeCompare(a.last_activity_at ?? a.created_at);
  const active = list
    .filter((t) => groupOf(t) !== "done")
    .sort((a, b) => ACTIVE_ORDER[groupOf(a)] - ACTIVE_ORDER[groupOf(b)] || byRecent(a, b));
  const done = list.filter((t) => groupOf(t) === "done").sort(byRecent);
  const hasMore = active.length > VISIBLE_LIMIT;
  const headActive = active.slice(0, VISIBLE_LIMIT);
  const tailActive = active.slice(VISIBLE_LIMIT);
  const pullsOf = (id: string) => board.data?.cards.find((c) => c.id === id)?.pulls;
  const row = (t: Thread) => (
    <SubagentRow key={t.id} t={t} g={groupOf(t)} pulls={pullsOf(t.id)} onStop={() => stop.mutate(t.id)} stopping={stop.isPending} />
  );
  return (
    <div className="px-2.5 py-2">
      <div className="px-1.5 pb-1 text-xs text-slate-500">Subagentes</div>
      {headActive.length > 0 && (
        <div className={expanded ? "max-h-64 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" : undefined}>
          {headActive.map(row)}
          {hasMore && (
            <div className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${expanded ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}>
              <div className="overflow-hidden">
                {tailActive.map(row)}
              </div>
            </div>
          )}
        </div>
      )}
      {hasMore && (
        <ShowMore expanded={expanded} count={tailActive.length} onToggle={() => setExpanded(!expanded)} />
      )}
      {done.length > 0 && (
        <div className={headActive.length > 0 ? "mt-1" : undefined}>
          <button type="button" onClick={() => setOpenDone(!openDone)} aria-expanded={openDone}
            className="flex w-full items-center gap-2 rounded-lg px-1.5 py-1.5 text-left text-xs text-slate-600 transition-colors hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-raised">
            <Icon icon={CheckCircle} className="size-4 shrink-0 text-slate-400 dark:text-muted" />
            <span className="flex-1 truncate font-medium">Hilos terminados</span>
            <span className="tabular-nums text-slate-400 dark:text-muted">{done.length}</span>
            <Icon icon={CaretDown} className={`size-3.5 shrink-0 text-slate-400 transition-transform duration-200 dark:text-muted ${openDone ? "rotate-180" : ""}`} />
          </button>
          <div className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${openDone ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}>
            <div className="overflow-hidden">
              <div className={done.length > VISIBLE_LIMIT ? "max-h-64 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" : undefined}>
                {done.map(row)}
              </div>
            </div>
          </div>
        </div>
      )}
      {stop.error && <p className="px-1.5 text-xs text-red-600">{stop.error.message}</p>}
    </div>
  );
}

// Related lists the threads this thread's agent created with thread_create:
// ordinary threads of the list, linked here only by where they came from.
export function Related({ threadId, shown }: { threadId: string; shown: boolean }) {
  const related = useThreadRelated(threadId, { enabled: shown, refetchInterval: shown ? 5000 : false });
  const list = (related.data ?? []).filter((t) => !t.archived_at);
  if (!list.length) return null;
  return (
    <ConversationGroup key={threadId} title="Hilos creados desde aquí" list={list}>
      {list.map((t) => (
        <Link key={t.id} to="/threads/$threadId" params={{ threadId: t.id }} title={t.title} className="flex items-center gap-2.5 rounded-lg px-1.5 py-1.5 hover:bg-slate-100 dark:hover:bg-raised">
          <ProviderIcon driver={t.provider} model={t.model} compact />
          <span className="min-w-0 flex-1 truncate text-sm">{t.title || "Hilo"}</span>
          {t.status === "working" && <span className="size-2.5 shrink-0 animate-spin rounded-full border-2 border-blue-500 border-t-transparent" />}
        </Link>
      ))}
    </ConversationGroup>
  );
}

// SideChats lists the side chats opened from a thread.
export function SideChats({ threadId, shown }: { threadId: string; shown: boolean }) {
  const sides = useThreadSides(threadId, { enabled: shown, refetchInterval: shown ? 3000 : false });
  const open = useOpenConversation();
  const list = [...(sides.data ?? [])].sort((a, b) => (b.last_activity_at ?? b.created_at).localeCompare(a.last_activity_at ?? a.created_at));
  if (!list.length) return null;
  return (
    <ConversationGroup key={threadId} title="Chats laterales" list={list}>
      {list.map((t) => (
        <button key={t.id} type="button" {...open(t)} title={t.title} className="flex w-full items-center gap-2.5 rounded-lg px-1.5 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-raised">
          <ProviderIcon driver={t.provider} model={t.model} compact />
          <span className="min-w-0 flex-1 truncate text-sm">{t.title}</span>
          {t.status === "working" && <span className="size-2.5 shrink-0 animate-spin rounded-full border-2 border-blue-500 border-t-transparent" />}
          {(t.status === "waiting" || (t.pending_questions ?? 0) > 0 || t.status === "error") && <span className="shrink-0 text-xs text-amber-600 dark:text-amber-400">{t.status === "error" ? "error" : "te necesita"}</span>}
        </button>
      ))}
    </ConversationGroup>
  );
}

// ParentBreadcrumb renders the parent thread as a breadcrumb segment before
// a subagent's own title in the main view header.
export function ParentBreadcrumb({ parentId }: { parentId: string }) {
  const parent = useThreadSummary(parentId, { staleTime: 60_000 });
  const title = parent.data?.title || "Hilo padre";
  return (
    <span className="flex min-w-0 max-w-[30%] shrink items-center gap-2 text-slate-500 dark:text-muted">
      <Link to="/threads/$threadId" params={{ threadId: parentId }} title={title} className="truncate hover:text-slate-900 dark:hover:text-white">{title}</Link>
      <span aria-hidden="true">/</span>
    </span>
  );
}

// ParentLink shows in a thread's header the thread it came from: the parent
// that launched a subagent, or the thread whose agent created it.
export function ParentLink({ parentId, origin = false }: { parentId: string; origin?: boolean }) {
  const parent = useThreadSummary(parentId, { staleTime: 60_000 });
  return (
    <Link to="/threads/$threadId" params={{ threadId: parentId }} title={origin ? "Hilo desde el que se creó" : "Hilo que lanzó este subagente"}
      className="flex min-w-0 max-w-[40%] shrink items-center gap-1 truncate rounded px-1.5 py-0.5 text-xs text-slate-500 hover:bg-slate-100 dark:text-muted dark:hover:bg-raised">
      <Icon icon={ArrowBendLeftUp} className="size-3.5 shrink-0" /><span className="truncate">{origin && "Creado desde "}{parent.data?.title || "Hilo padre"}</span>
    </Link>
  );
}

// The header Dory writes on messages between agents: a subagent handing its
// result to its parent, or thread_send. The harness history may give the
// message back without its sender, so the header alone identifies it.
const AGENT_HEADER = /^\[(?:Subagente «(.*?)» \(([0-9a-f-]{36})\) ([^\]\n]+)|Mensaje del (?:hilo|chat lateral) «(.*?)» \(([0-9a-f-]{36})\))\]\s*/;
// Harness markers such as codex web citations (U+E200 … U+E201) are not text.
const MARKERS = /[^]*/g;

export type AgentNote = { sender: string; title: string; state: string; body: string };

// agentNote reads a user message written by another thread's agent, or null.
export function agentNote(m: Message): AgentNote | null {
  const match = m.text.match(AGENT_HEADER);
  if (!match && !m.sender_thread_id) return null;
  const body = (match ? m.text.slice(match[0].length) : m.text).replace(MARKERS, "").trim();
  if (match?.[2]) return { sender: m.sender_thread_id || match[2], title: match[1], state: match[3], body };
  if (match?.[5]) return { sender: m.sender_thread_id || match[5], title: match[4], state: "", body };
  return { sender: m.sender_thread_id!, title: "", state: "", body };
}

const TONE: Record<string, string> = { "terminó": "text-emerald-600 dark:text-emerald-400", "falló": "text-red-600 dark:text-red-400", "espera una respuesta": "text-amber-600 dark:text-amber-400", "se detuvo": "text-slate-500" };

// AgentMessage is a user turn another thread's agent wrote, such as a
// subagent handing over its result: a card folded to one line with its
// sender and state, so the user's own messages stay easy to find.
export function AgentMessage({ note }: { note: AgentNote }) {
  const [open, setOpen] = useState(false);
  const sender = useThreadSummary(note.sender, { staleTime: 60_000 }).data;
  const openSender = useOpenConversation();
  const current = sender?.title;
  const title = current || note.title || "Otro hilo";
  return (
    <div data-message className="w-full max-w-full">
      <div className="flex min-w-0 items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-sm dark:border-border dark:bg-raised/40">
        <Icon icon={Robot} className="size-4 shrink-0 text-slate-500" />
        <button type="button" onClick={() => note.body && setOpen(!open)} aria-expanded={open} disabled={!note.body} className="flex min-w-0 flex-1 items-center gap-1.5 text-left">
          {note.body && <Icon icon={CaretRight} className={`size-3 shrink-0 text-slate-400 transition-transform ${open ? "rotate-90" : ""}`} />}
          <span className="shrink-0 text-slate-500 dark:text-muted">{note.state ? "Subagente" : "Mensaje de"}</span>
          <span className="min-w-0 truncate font-medium">{title}</span>
          {note.state && <span className={`shrink-0 ${TONE[note.state] ?? "text-slate-500"}`}>{note.state}</span>}
        </button>
        <button type="button" {...openSender(sender ?? { id: note.sender })} title="Abrir la conversación que lo envió" className="shrink-0 text-xs text-slate-500 hover:underline">Abrir</button>
      </div>
      {open && note.body && <div className="mt-1 border-l-2 border-slate-200 pl-3 text-sm dark:border-border"><Md>{note.body}</Md></div>}
    </div>
  );
}

export function ShowMore({ expanded, count, onToggle }: { expanded: boolean; count: number; onToggle: () => void }) {
  return (
    <button type="button" onClick={() => onToggle()} aria-expanded={expanded}
      className="mt-0.5 flex w-full items-center gap-2 rounded-lg px-1.5 py-1.5 text-left text-xs text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-muted dark:hover:bg-raised dark:hover:text-white">
      <span className="flex-1 truncate font-medium">{expanded ? "Mostrar menos" : "Mostrar más"}</span>
      {!expanded && <span className="tabular-nums text-slate-400 dark:text-muted">+{count}</span>}
      <Icon icon={CaretDown} className={`size-3.5 shrink-0 transition-transform duration-200 ${expanded ? "rotate-180" : ""}`} />
    </button>
  );
}

function ConversationGroup({ title, list, children }: { title: string; list: Thread[]; children: ReactNode }) {
  const [expanded, setExpanded] = useState(false);
  const status = list.some(t => t.status === "error") ? { icon: WarningCircle, label: "Error", color: "text-red-500" }
    : list.some(t => groupOf(t) === "action") ? { icon: WarningCircle, label: "Te necesita", color: "text-amber-500" }
    : list.some(t => groupOf(t) === "working") ? { icon: Clock, label: "En curso", color: "text-blue-500" }
    : { icon: CheckCircle, label: "Sin actividad", color: "text-slate-400 dark:text-muted" };
  return (
    <div className="px-2.5 py-1">
      <button type="button" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}
        className="flex w-full items-center gap-2 rounded-lg px-1.5 py-1.5 text-left text-xs text-slate-600 transition-colors hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-raised">
        <span title={status.label}><Icon icon={status.icon} aria-label={status.label} className={`size-4 ${status.color}`} /></span>
        <span className="flex-1 truncate font-medium">{title}</span>
        <span className="tabular-nums text-slate-400 dark:text-muted">{list.length}</span>
        <Icon icon={CaretDown} className={`size-3.5 shrink-0 text-slate-400 transition-transform duration-200 dark:text-muted ${expanded ? "rotate-180" : ""}`} />
      </button>
      <div inert={!expanded} className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${expanded ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}>
        <div className="overflow-hidden">{children}</div>
      </div>
    </div>
  );
}
