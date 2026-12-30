import { CIIndicator } from "../github/ci";
import type { ConversationEvent } from "./conversation-event";
import { Archive, ArrowBendLeftUp, ChatCircle, SidebarSimple, CaretDown, CaretRight, FlowArrow, GitPullRequest, Robot } from "@phosphor-icons/react";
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
import { events } from "../../lib/store";

// useSubagents lists the children of a thread, archived ones included: they
// are the finished subagents.
export function useSubagents(id: string, enabled = true) {
  return useThreadChildren(id, { enabled, refetchInterval: enabled ? 3000 : false });
}

type Group = "working" | "action" | "done";
const groupOf = (t: Thread): Group => t.archived_at ? "done" : (t.status === "waiting" || (t.pending_questions ?? 0) > 0 || t.status === "error") ? "action" : t.status === "working" ? "working" : "done";
const statuses = {
  error: { label: "Error", color: "bg-danger" },
  action: { label: "Te necesita", color: "bg-warning" },
  working: { label: "En curso", color: "bg-blue-500" },
  done: { label: "Terminado", color: "bg-success" },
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
  open: "text-success-text",
  draft: "text-slate-500 dark:text-muted",
  merged: "text-merged-text",
  closed: "text-danger-text",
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
    <div className="group flex min-h-9 items-center gap-2.5 rounded-lg px-1.5 py-1.5 hover:bg-slate-100 dark:hover:bg-raised">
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
                className={`inline-flex shrink-0 items-center gap-0.5 font-medium hover:underline ${PR_TONE[pr.state] ?? "text-slate-500 dark:text-muted"}`}>
                <Icon icon={GitPullRequest} className="size-3 shrink-0 text-slate-500 dark:text-muted" />
                <span>#{pr.number}</span><CIIndicator pull={pr} />
              </a>
            ))}
          </div>
        )}
      </div>
      {time && <span className="shrink-0 text-xs tabular-nums text-slate-400 dark:text-muted [@media(hover:hover)]:group-hover:hidden">{time}</span>}
      {g === "working" && <button type="button" aria-label={`Parar ${t.title}`} title="Parar" onClick={onStop} disabled={stopping}
        className={action}><span className="size-2.5 rounded-[2px] bg-danger" /></button>}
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
          {stop.error && <p className="px-1.5 text-xs text-danger-text">{stop.error.message}</p>}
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
  const row = "flex min-h-9 w-full items-center gap-2.5 rounded-lg px-1.5 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-raised";
  return (
    <DetailSection key={threadId} title="Hilos relacionados" count={list.length} icon={<GroupStatus list={list} />}>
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
  const label = `${origin ? "Creado desde " : ""}${parent.data?.title || "Hilo padre"}`;
  return (
    <Link to="/threads/$threadId" params={{ threadId: parentId }} title={origin ? label : "Hilo que lanzó este subagente"}
      aria-label={label}
      className="flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-xs text-slate-500 hover:bg-slate-100 sm:min-w-0 sm:max-w-[40%] sm:shrink dark:text-muted dark:hover:bg-raised">
      <Icon icon={ArrowBendLeftUp} className="size-3.5 shrink-0" /><span className="hidden truncate sm:inline">{label}</span>
    </Link>
  );
}

// The header Dory writes on messages between agents: a subagent handing its
// result to its parent, or thread_send. The harness history may give the
// message back without its sender, so the header alone identifies it.
const AGENT_HEADER = /^\[(?:Subagente «(.*?)» \(([0-9a-f-]{36})\) ([^\]\n]+)|Mensaje del (?:hilo|chat lateral) «(.*?)» \(([0-9a-f-]{36})\))\]\s*/;
// Harness markers such as codex web citations (U+E200 … U+E201) are not text.
const MARKERS = /[^]*/g;

export type AgentNote = ConversationEvent;

// A message an automation wrote; its sender is "automation:<id>", not a thread.
const AUTOMATION_HEADER = /^\[Automatización «(.*)»\]\n/;
const AUTOMATION_SENDER = "automation:";

// agentNote reads a user message written by another thread's agent, or null.
export function agentNote(m: Message): AgentNote | null {
  if (m.sender_thread_id?.startsWith(AUTOMATION_SENDER)) {
    const header = m.text.match(AUTOMATION_HEADER);
    return { sender: m.sender_thread_id, title: header?.[1] ?? "", state: "", body: header ? m.text.slice(header[0].length).trim() : m.text };
  }
  const match = m.text.match(AGENT_HEADER);
  if (!match && !m.sender_thread_id) return null;
  const body = (match ? m.text.slice(match[0].length) : m.text).replace(MARKERS, "").trim();
  if (match?.[2]) return { sender: m.sender_thread_id || match[2], title: match[1], state: match[3], body };
  if (match?.[5]) return { sender: m.sender_thread_id || match[5], title: match[4], state: "", body };
  return { sender: m.sender_thread_id!, title: "", state: "", body };
}

const EVENT_LABEL: Record<string, string> = {
  "terminó": "Respuesta", "falló": "Error", "espera una respuesta": "Pregunta",
  "se detuvo": "Detenido", "se canceló": "Cancelado",
};
const EFFORT_LABEL: Record<string, string> = {
  minimal: "mínimo", low: "bajo", medium: "medio", high: "alto", xhigh: "muy alto", max: "máximo",
};

export function AgentMessage({ note, host }: { note: AgentNote; host?: string }) {
  return note.sender.startsWith(AUTOMATION_SENDER) ? <AutomationMessage note={note} /> : <ThreadMessage note={note} host={host} />;
}

function AutomationMessage({ note }: { note: AgentNote }) {
  const [open, setOpen] = useState(false);
  const lines = note.body.split("\n").filter((l) => l.trim());
  const preview = lines[0] ?? "";
  const hasMore = lines.length > 1 || preview.length > 140;
  return (
    <div data-message className="ml-auto w-full max-w-[90%] sm:max-w-[34rem]">
      <div className="rounded-xl border border-accent/25 bg-accent/5 px-3.5 py-2.5 dark:border-accent/35 dark:bg-accent-subtle/40">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <Icon icon={FlowArrow} aria-hidden="true" className="size-4 shrink-0 text-accent dark:text-accent-text" />
            <span className="shrink-0 text-xs font-medium text-accent dark:text-accent-text">Automatización</span>
            {note.title && (
              <>
                <span aria-hidden="true" className="text-xs text-slate-400 dark:text-muted">·</span>
                <span className="min-w-0 truncate text-xs font-semibold text-slate-900 dark:text-text">{note.title}</span>
              </>
            )}
          </div>
          <button
            type="button"
            onClick={() => events.openSettings.emit("automations")}
            className="shrink-0 rounded-md px-2 py-0.5 text-xs font-medium text-slate-600 hover:bg-slate-200/70 hover:text-slate-900 dark:text-text-secondary dark:hover:bg-raised dark:hover:text-text"
          >
            Abrir
          </button>
        </div>
        {note.body && (
          <div className="mt-1.5">
            {/* Plain text: it carries external data. */}
            {open || !hasMore ? (
              <pre className="whitespace-pre-wrap break-words font-sans text-sm text-slate-800 dark:text-text">{note.body}</pre>
            ) : (
              <p className="line-clamp-2 break-words text-sm text-slate-800 dark:text-text">{preview}</p>
            )}
            {hasMore && (
              <button
                type="button"
                aria-expanded={open}
                onClick={() => setOpen(!open)}
                className="mt-1 text-xs font-medium text-slate-500 hover:text-slate-900 dark:text-muted dark:hover:text-text"
              >
                {open ? "Ocultar detalle" : "Ver detalle"}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function ThreadMessage({ note, host }: { note: AgentNote; host?: string }) {
  const [expanded, setExpanded] = useState(false);
  const thread = useThreadSummary(note.sender, { staleTime: 60_000 }).data;
  const open = useOpenConversation();
  const spawn = note.action === "spawn";
  const title = thread?.title || note.title || (spawn ? "Subagente" : "Otro hilo");
  const provider = thread?.provider || note.provider;
  const model = thread?.model || note.model;
  const target = thread ?? { id: note.sender, parent_id: spawn ? host : undefined };
  const effort = thread?.effort || note.effort;
  const tip = [model || provider, effort && `Razonamiento ${EFFORT_LABEL[effort] ?? effort}`].filter(Boolean).join(" · ");
  const label = spawn ? "Creado" : note.action === "queued" ? "En cola" : note.action === "sent" ? "Enviado"
    : note.state ? EVENT_LABEL[note.state] ?? note.state : "Recibido";
  const panel = spawn || !!target.parent_id || !!thread?.side_of;
  const muted = "text-slate-500 dark:text-muted";
  const tone = note.state === "falló" ? "text-danger-text"
    : note.state === "espera una respuesta" ? "text-warning-text" : "text-slate-600 dark:text-text-secondary";
  const action = "flex min-h-11 cursor-pointer items-center rounded-full px-3 hover:bg-slate-200 sm:min-h-8 dark:hover:bg-white/10";
  return (
    <div data-message className="min-w-0 text-sm">
      <div title={tip || undefined} className="inline-flex max-w-full items-center rounded-full bg-slate-100 dark:bg-raised">
        <button type="button" {...open(target, panel ? "panel" : undefined)}
          aria-label={`Abrir ${title}${panel ? " en el panel lateral" : ""}`}
          className={`group min-w-0 gap-2 text-left ${action}`}>
          {provider ? <ProviderIcon driver={provider} model={model} compact /> : <Icon icon={Robot} className="size-4 shrink-0" />}
          <span className="truncate font-medium underline-offset-2 group-hover:underline">{title}</span>
          {panel && <Icon icon={SidebarSimple} className={`size-3.5 shrink-0 -scale-x-100 ${muted}`} />}
        </button>
        <span className="h-4 w-px shrink-0 bg-slate-300 dark:bg-border-strong" />
        {note.body ? (
          <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
            aria-label={`${label} · ${expanded ? "Ocultar" : "Leer"} mensaje · ${title}`}
            className={`shrink-0 gap-1.5 text-xs ${tone} ${action}`}>
            {label}
            <Icon icon={CaretDown} className={`size-3.5 ${expanded ? "rotate-180" : ""}`} />
          </button>
        ) : <span className={`shrink-0 px-3 text-xs ${tone}`}>{label}</span>}
      </div>
      {expanded && note.body && (
        <div className="ml-3 mt-2 max-w-prose overflow-x-auto border-l-2 border-slate-200 pl-3 dark:border-border">
          <Md>{note.body}</Md>
          {tip && <span className={`text-xs sm:hidden ${muted}`}>{tip}</span>}
        </div>
      )}
    </div>
  );
}

function GroupStatus({ list }: { list: Thread[] }) {
  // The first row carries the highest priority, even when the list is collapsed.
  return list[0] ? <StatusDot status={threadStatus(list[0])} /> : null;
}
