import type { CaptainCrewError, CaptainCrewRequest, CardPull, Message, Thread } from "../../api/types.gen.js";
import { ciFlags } from "../github/ci-state.js";
import type { RollupState } from "./thread-groups.js";

export type CaptainCrewSummary = {
  total: number;
  needsYou: number;
  working: number;
  idle: number;
  finished: number;
  line: string;
};

export type CaptainCrewGroups = {
  needsYou: Thread[];
  working: Thread[];
  idle: Thread[];
  finished: Thread[];
};

export type CrewCounts = {
  total: number;
  working: number;
  needsYou: number;
};

export function isCaptain(t?: Pick<Thread, "captain_promoted_at"> | null): boolean {
  return !!t?.captain_promoted_at;
}

export function canBeCaptain(t?: Thread | null): boolean {
  if (!t) return false;
  return !t.archived_at && !t.parent_id && !t.side_of && !t.captain_id && !isCaptain(t);
}

export function canAssignToCaptain(t?: Thread | null): boolean {
  if (!t) return false;
  return !t.archived_at && !t.parent_id && !t.side_of && !isCaptain(t);
}

function threadRecency(t: Thread): string {
  return t.last_activity_at ?? t.created_at ?? "";
}

// isFinished tells whether a crew thread is done: archived, or marked as done
// and not working again.
export function isFinished(t: Pick<Thread, "archived_at" | "settled_at" | "status">): boolean {
  return !!t.archived_at || (!!t.settled_at && t.status !== "working");
}

function defaultNeedsAttention(t: Thread): boolean {
  return !t.archived_at && !t.settled_at && (t.status === "waiting" || t.status === "error" || (t.pending_questions ?? 0) > 0);
}

export function formatCrewCounts(counts?: CrewCounts): string {
  if (!counts || counts.total <= 0) return "Sin tripulación";
  const parts: string[] = [];
  if (counts.needsYou > 0) {
    parts.push(counts.needsYou === 1 ? "1 te necesita" : `${counts.needsYou} te necesitan`);
  }
  if (counts.working > 0) {
    parts.push(`${counts.working} en curso`);
  }
  if (parts.length > 0) return parts.join(" · ");
  return counts.total === 1 ? "1 hilo" : `${counts.total} hilos`;
}

export type CaptainLine = { text: string; tone: "warning" | "danger" | "info" | "success" | "muted" };

// captainCardLine is the status line of a captain's card: what it asks of the
// user itself, else what it says it is doing, else how its crew is. The colour
// follows the state rolled up from the crew, so a message does not hide it.
export function captainCardLine(
  t: Pick<Thread, "status" | "pending_questions" | "captain_status" | "unread">,
  state: RollupState,
  counts?: CrewCounts,
  offline?: boolean,
): CaptainLine {
  if (offline) return { text: "Sin conexión", tone: "muted" };
  if (t.status === "waiting" || (t.pending_questions ?? 0) > 0) return { text: "Te necesita", tone: "warning" };
  if (t.status === "error") return { text: "Error", tone: "danger" };
  const [label, tone]: [string | undefined, CaptainLine["tone"]] =
    state === "attention-waiting" ? ["Te necesita", "warning"]
    : state === "attention-error" ? ["Error", "danger"]
    : state === "working" ? ["En curso", "info"]
    : state === "waiting-subagents" ? ["Esperando", "info"]
    : t.unread ? ["Terminado", "success"]
    : [undefined, "muted"];
  return { text: t.captain_status || (counts ? formatCrewCounts(counts) : label ?? "Capitán"), tone };
}

export function captainCrewSummary(
  crew: Thread[],
  needsAttentionFn: (t: Thread) => boolean = defaultNeedsAttention,
): CaptainCrewSummary {
  const groups = groupCaptainCrew(crew, needsAttentionFn);
  const needsYou = groups.needsYou.length;
  const working = groups.working.length;
  const finished = groups.finished.length;
  const total = crew.length - finished;
  return {
    total,
    needsYou,
    working,
    idle: groups.idle.length,
    finished,
    line: total === 0 && finished > 0 ? "Sin hilos activos" : formatCrewCounts({ total, working, needsYou }),
  };
}

// captainPillLabel is the most urgent part of the summary, what fits in the header.
export function captainPillLabel(summary: CaptainCrewSummary): string {
  return summary.line.split(" · ")[0];
}

// captainPillCount is what stays of the pill when the header has no room for words.
export function captainPillCount(summary: CaptainCrewSummary): string {
  const count = summary.needsYou || summary.working || summary.total;
  return count ? String(count) : "";
}

export function groupCaptainCrew(
  crew: Thread[],
  needsAttentionFn: (t: Thread) => boolean = defaultNeedsAttention,
): CaptainCrewGroups {
  const needsYou: Thread[] = [];
  const working: Thread[] = [];
  const idle: Thread[] = [];
  const finished: Thread[] = [];

  for (const t of crew) {
    if (isFinished(t)) finished.push(t);
    else if (needsAttentionFn(t)) needsYou.push(t);
    else if (t.status === "working") working.push(t);
    else idle.push(t);
  }

  const byRecency = (a: Thread, b: Thread) => threadRecency(b).localeCompare(threadRecency(a));
  needsYou.sort(byRecency);
  working.sort(byRecency);
  idle.sort(byRecency);
  finished.sort(byRecency);

  return { needsYou, working, idle, finished };
}

export type CaptainAttention = {
  text: string;
  tone: "warning" | "danger";
  // Other requests of the same thread that the row does not spell out.
  more: number;
};

// captainAttention is what a thread of the crew needs from the user, in words.
export function captainAttention(
  t: Thread,
  requests: CaptainCrewRequest[],
  errors: CaptainCrewError[],
): CaptainAttention {
  const own = requests.filter((r) => r.thread_id === t.id);
  const first = own[0]?.request;
  if (first) {
    const asked = first.kind === "secret" ? first.secret?.label : first.questions?.[0]?.question;
    const fallback = first.kind === "permission" ? "Pide permiso" : first.kind === "secret" ? "Pide un dato secreto" : "Tiene una pregunta";
    return { text: asked?.trim() || fallback, tone: "warning", more: own.length - 1 };
  }
  const failed = t.status === "error";
  if (failed) {
    const text = errors.find((e) => e.thread_id === t.id)?.text.trim();
    return { text: text || "El hilo ha fallado", tone: "danger", more: 0 };
  }
  // A member on another node sends its state but not the text of its requests.
  return { text: "Responde en el hilo", tone: "warning", more: 0 };
}

// pullRank orders pull requests by what the user can do with them.
function pullRank(pr: CardPull): number {
  if (pr.state === "merged") return 5;
  if (pr.state === "closed") return 6;
  if (pr.state === "draft") return 3;
  if (pr.state !== "open") return 4;
  const ci = ciFlags(pr);
  if (pr.mergeable === "CONFLICTING" || pr.review_decision === "CHANGES_REQUESTED" || ci.failed) return 0;
  if (pr.review_decision === "REVIEW_REQUIRED" || ci.running) return 2;
  return 1;
}

export function sortCaptainPulls(pulls: CardPull[]): CardPull[] {
  return [...pulls].sort((a, b) => pullRank(a) - pullRank(b) || (b.updated_at ?? "").localeCompare(a.updated_at ?? "") || b.number - a.number);
}

export const pullKey = (pr: CardPull) => `${pr.repository_id ?? pr.repo}#${pr.number}`;

// keepPullOrder leaves the rows where they were, so the one in use does not move
// when its state changes; pull requests new to the list go at the end.
export function keepPullOrder(previous: string[], pulls: CardPull[]): CardPull[] {
  const at = (pr: CardPull) => { const i = previous.indexOf(pullKey(pr)); return i < 0 ? previous.length : i; };
  return [...pulls].sort((a, b) => at(a) - at(b));
}

// captainPullSource names the crew threads a pull request comes from.
export function captainPullSource(pr: CardPull, crew: Thread[], captainId: string): string {
  return (pr.thread_ids ?? [])
    .map((id) => {
      if (id === captainId) return "Capitán";
      const member = crew.find((t) => t.id === id);
      return member ? member.title || "Hilo sin título" : "";
    })
    .filter(Boolean)
    .join(", ");
}

function isQuestionMessage(m: Message): boolean {
  if ((m.role as string) === "question") return true;
  if (m.tool?.name === "ask_user" || m.tool?.name === "ask_user_async") return true;
  return false;
}

export function filterCaptainMessages(messages: Message[], showInternal: boolean): Message[] {
  if (showInternal) return messages;

  const runsWithCaptainMessage = new Set<string>();
  for (const m of messages) {
    if (m.run_id && m.code === "captain.message") {
      runsWithCaptainMessage.add(m.run_id);
    }
  }

  return messages.filter((m) => {
    if (m.code === "captain.unanswered_nudge") return false;
    if (m.sender_thread_id) return false;
    if (m.role === "reasoning") return false;

    if (m.role === "user") return true;
    if (isQuestionMessage(m)) return true;

    if (m.role === "system") {
      if (m.code === "captain.promoted" || m.code === "captain.demoted") return true;
      if (m.status === "failed") return true;
      return false;
    }

    if (m.role === "assistant") {
      if (m.code === "captain.message") return true;
      // Safe fallback: if a turn has no captain.message (e.g. replay provider or older model),
      // keep normal assistant messages visible so the chat is not blank.
      if (!m.run_id || !runsWithCaptainMessage.has(m.run_id)) return true;
      return false;
    }

    return false;
  });
}
