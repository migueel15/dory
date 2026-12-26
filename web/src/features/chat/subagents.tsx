import { Archive,ArrowBendLeftUp,ChatCircle,SidebarSimple,CaretRight,GitPullRequest,Robot } from "@phosphor-icons/react";
import { DetailList, DetailSection } from "../thread/detail-section";
import { Icon } from "../../components/icon";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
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
const statuses = {
  error: { label: "Error", color: "bg-red-500" },
  action: { label: "Te necesita", color: "bg-amber-500" },
  working: { label: "En curso", color: "bg-blue-500" },
  done: { label: "Terminado", color: "bg-emerald-500" },
};

type DetailStatus = keyof typeof statuses | "read";
const priority: Record<DetailStatus, number> = { error: 0, action: 1, working: 2, done: 3, read: 4 };

function threadStatus(t: Thread): DetailStatus {
  const group = groupOf(t);
  if (group === "done") return t.unread ? "done" : "read";
  return group === "action" && t.status === "error" ? "error" : group;
}

function compareThreads(a: Thread, b: Thread) {
  return priority[threadStatus(a)] - priority[threadStatus(b)]
    || (b.last_activity_at ?? b.created_at).localeCompare(a.last_activity_at ?? a.created_at);
}

function StatusDot({ status, overlay = false }: { status: DetailStatus; overlay?: boolean }) {
  if (status === "read") return null;
  const { label, color } = statuses[status];
  return <span role="img" aria-label={label} title={label}
    className={`size-1.5 shrink-0 rounded-full ${color} ${overlay ? "absolute -right-0.5 -top-0.5" : ""}`} />;
}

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
    <div className="group flex min-h-10 items-center gap-2.5 rounded-lg px-1.5 py-1.5 hover:bg-slate-100 dark:hover:bg-raised">
      <span className="relative grid size-4 shrink-0 place-items-center [&>span:first-child]:size-4 [&>span:first-child]:text-slate-500 dark:[&>span:first-child]:text-muted" title={modelTip}>
        <ProviderIcon driver={t.provider} model={t.model} />
        <StatusDot status={threadStatus(t)} overlay />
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
                <Icon icon={GitPullRequest} className="size-3 shrink-0 text-slate-500 dark:text-muted" />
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
        className={action}><Icon icon={Archive} className="size-3.5 text-slate-500 dark:text-muted" /></button>}
    </div>
  );
}

export function Subagents({ threadId, shown }: { threadId: string; shown: boolean }) {
  const children = useSubagents(threadId, shown);
  const board = useBoard("", { enabled: shown, staleTime: 30_000 }, true);
  const qc = useQueryClient();
  const stop = useInterrupt({ onSettled: () => qc.invalidateQueries({ queryKey: qk.threads() }) });
  const list = children.data ?? [];
  if (!list.length) return null;
  const active = list.filter(t => groupOf(t) !== "done").sort(compareThreads);
  const done = list.filter(t => groupOf(t) === "done").sort(compareThreads);
  const pullsOf = (id: string) => board.data?.cards.find((c) => c.id === id)?.pulls;
  const row = (t: Thread) => (
    <SubagentRow key={t.id} t={t} g={groupOf(t)} pulls={pullsOf(t.id)} onStop={() => stop.mutate(t.id)} stopping={stop.isPending} />
  );
  return (
    <>
      {active.length > 0 && (
        <DetailSection title="Subagentes" count={active.length} defaultOpen icon={<GroupStatus list={active} />}>
          <DetailList items={active} limit={5} renderRow={row} />
          {stop.error && <p className="px-1.5 text-xs text-red-600">{stop.error.message}</p>}
        </DetailSection>
      )}
      {done.length > 0 && (
        <DetailSection title="Subagentes anteriores" count={done.length} icon={<GroupStatus list={done} />}>
          <DetailList items={done} limit={5} renderRow={row} />
        </DetailSection>
      )}
    </>
  );
}

export function RelatedConversations({ threadId, shown, includeSides }: { threadId: string; shown: boolean; includeSides: boolean }) {
  const related = useThreadRelated(threadId, { enabled: shown, refetchInterval: shown ? 5000 : false });
  const sides = useThreadSides(threadId, { enabled: shown && includeSides, refetchInterval: shown && includeSides ? 3000 : false });
  const open = useOpenConversation();
  const conversations = new Map((related.data ?? []).map(t => [t.id, t]));
  if (includeSides) for (const t of sides.data ?? []) conversations.set(t.id, t);
  const list = [...conversations.values()].filter(t => !t.archived_at)
    .sort(compareThreads);
  if (!list.length) return null;
  const row = "flex w-full items-center gap-2.5 rounded-lg px-1.5 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-raised";
  return (
    <DetailSection key={threadId} title="Conversaciones relacionadas" count={list.length} icon={<GroupStatus list={list} />}>
      {list.map(t => {
        const side = t.side_of === threadId;
        const kind = side ? "Chat lateral" : "Hilo independiente";
        const title = t.title || kind;
        const content = <>
          <span className="relative size-4 shrink-0">
            <Icon icon={side ? SidebarSimple : ChatCircle} aria-label={kind} className={`size-4 text-slate-500 dark:text-muted ${side ? "-scale-x-100" : ""}`} />
            <StatusDot status={threadStatus(t)} overlay />
          </span>
          <span className="min-w-0 flex-1 truncate text-sm">{title}</span>
        </>;
        const label = `${kind} · ${title}`;
        return side
          ? <button key={t.id} type="button" {...open(t)} title={label} className={row}>{content}</button>
          : <Link key={t.id} to="/threads/$threadId" params={{ threadId: t.id }} title={label} className={row}>{content}</Link>;
      })}
    </DetailSection>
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

function GroupStatus({ list }: { list: Thread[] }) {
  // The first row carries the highest priority, even when the list is collapsed.
  return list[0] ? <StatusDot status={threadStatus(list[0])} /> : null;
}
