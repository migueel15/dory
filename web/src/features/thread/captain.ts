import type { Message, Thread } from "../../api/types.gen.js";

export type CaptainCrewSummary = {
  total: number;
  needsYou: number;
  working: number;
  idle: number;
  archived: number;
  line: string;
};

export type CaptainCrewGroups = {
  needsYou: Thread[];
  working: Thread[];
  idle: Thread[];
  archived: Thread[];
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

export function captainCrewSummary(
  crew: Thread[],
  needsAttentionFn: (t: Thread) => boolean = defaultNeedsAttention,
): CaptainCrewSummary {
  let needsYou = 0;
  let working = 0;
  let idle = 0;
  let archived = 0;

  for (const t of crew) {
    if (t.archived_at) {
      archived += 1;
    } else if (needsAttentionFn(t)) {
      needsYou += 1;
    } else if (t.status === "working") {
      working += 1;
    } else {
      idle += 1;
    }
  }

  const total = crew.length - archived;
  return {
    total,
    needsYou,
    working,
    idle,
    archived,
    line: formatCrewCounts({ total, working, needsYou }),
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
  const archived: Thread[] = [];

  for (const t of crew) {
    if (t.archived_at) archived.push(t);
    else if (needsAttentionFn(t)) needsYou.push(t);
    else if (t.status === "working") working.push(t);
    else idle.push(t);
  }

  const byRecency = (a: Thread, b: Thread) => threadRecency(b).localeCompare(threadRecency(a));
  needsYou.sort(byRecency);
  working.sort(byRecency);
  idle.sort(byRecency);
  archived.sort(byRecency);

  return { needsYou, working, idle, archived };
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
