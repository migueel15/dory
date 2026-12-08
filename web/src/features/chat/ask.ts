import type { Message, Question } from "../../api/types.gen.js";

// isAsk is a call to Dory's ask_user (Claude names it mcp__dory__ask_user,
// OpenCode dory_ask_user, Codex tool "ask_user"): the chat shows it as a question card.
export const isAsk = (m: Message) =>
  m.role === "tool" && !!m.tool && (m.tool.tool === "ask_user" || /(^|[_:/])ask_user$/.test(m.tool.name));

// askQuestions reads the questions of an ask_user call from its arguments.
export function askQuestions(m: Message): Question[] {
  try {
    const a = JSON.parse(m.tool?.input ?? "{}");
    const qs: Question[] = (a.questions ?? []).map((q: Question & { multiSelect?: boolean }) => ({
      ...q,
      multi_select: q.multi_select ?? q.multiSelect,
    }));
    // A lone "question" repeated in "questions" keeps the richer entry (header, options).
    return a.question && !qs.some((q) => q.question === a.question) ? [{ question: a.question }, ...qs] : qs;
  } catch {
    return [];
  }
}

function isQuestionOpen(m: Message): boolean {
  if (m.tool?.questions?.some((q) => q.answer?.length)) return false;
  return !m.status || m.status === "running" || m.status === "waiting";
}

// openAsk finds a question asked through Dory's ask_user that is still
// waiting: the call is running and nothing the user sent came after it. An
// answered or cancelled call has finished, since ask_user returns the answers itself.
export function openAsk(messages: Message[]): { id: string; questions: Question[] } | undefined {
  const viaTool = messages.some(isAsk);
  let open: Message | undefined;
  for (const m of messages) {
    if (m.role === "user") {
      open = undefined;
    } else if (isAsk(m)) {
      open = m.status === "running" || m.status === "waiting" ? m : undefined;
    } else if (m.role === "question") {
      if (!isQuestionOpen(m)) open = undefined;
      else if (!viaTool) open = m;
    }
  }
  if (!open) return undefined;
  const asked = isAsk(open) ? askQuestions(open) : open.tool?.questions ?? [];
  return { id: open.id, questions: asked.length ? asked : [{ question: open.text }] };
}

// askAnswerText writes the answers to an ask_user call as one user message.
export const askAnswerText = (questions: Question[], answers: string[][]) =>
  questions
    .map((q, i) => `${questions.length > 1 ? `**${q.header || q.question}**\n` : ""}${answers[i]?.length ? answers[i].join(", ") : "(sin respuesta)"}`)
    .join("\n\n");
