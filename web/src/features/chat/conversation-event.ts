import type { Message } from "../../api/client";

export type ConversationEvent = {
  sender: string;
  title: string;
  state: string;
  body: string;
  action?: "spawn" | "sent" | "queued";
  provider?: string;
  model?: string;
  effort?: string;
};

const UUID_RE = /^[0-9a-f-]{36}$/;

function eventFromResult(result: Record<string, unknown>, name?: string, body = ""): ConversationEvent | null {
  const sender = result?.thread_id;
  if (typeof sender !== "string" || !UUID_RE.test(sender)) return null;
  if ((!name || name === "subagent_spawn") && result.task_id && typeof result.title === "string") {
    return {
      sender,
      title: result.title,
      state: "",
      body: "",
      action: "spawn",
      provider: typeof result.provider === "string" ? result.provider : undefined,
      model: typeof result.model === "string" ? result.model : undefined,
      effort: typeof result.effort === "string" ? result.effort : undefined,
    };
  }
  if ((!name || name === "thread_send") && result.sent === true) {
    return { sender, title: "", state: "", body, action: result.queued ? "queued" : "sent" };
  }
  return null;
}

// Only promote successful Dory calls. Keep failures and incomplete results
// in the normal tool log, including calls with clipped input.
export function conversationEvents(m: Message): ConversationEvent[] {
  const tool = m.tool;
  const raw = m.text.includes("thread_id") ? m.text : m.detail || "";
  if (m.role !== "tool" || !tool || !raw.includes("thread_id")) return [];
  try {
    const parsed = JSON.parse(tool.input || "{}");
    const result = JSON.parse(raw);
    if (!result || typeof result !== "object") return [];
    const wrapped = parsed?.ServerName === "dory" && typeof parsed?.ToolName === "string";
    if (tool.server === "dory" || wrapped) {
      const toolName = wrapped ? parsed.ToolName : tool.tool;
      const input = wrapped ? (parsed.Arguments ?? {}) : parsed;
      const deferred = toolName === "tool_call";
      const name = deferred ? input.name : toolName;
      const args = deferred ? input.arguments : input;
      const body = typeof args?.text === "string" ? args.text : "";
      const ev = eventFromResult(result as Record<string, unknown>, name, body);
      return ev ? [ev] : [];
    }
    // OpenCode Code Mode bundles Dory MCP calls inside an "execute" tool.
    if (tool.name === "execute") {
      const out: ConversationEvent[] = [];
      const visit = (val: unknown) => {
        if (!val || typeof val !== "object") return;
        if (Array.isArray(val)) { val.forEach(visit); return; }
        const ev = eventFromResult(val as Record<string, unknown>);
        if (ev) { out.push(ev); return; }
        Object.values(val as Record<string, unknown>).forEach(visit);
      };
      visit(result);
      return out;
    }
  } catch {
    return [];
  }
  return [];
}

export function conversationEvent(m: Message): ConversationEvent | null {
  return conversationEvents(m)[0] ?? null;
}
