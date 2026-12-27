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

// Only promote successful Dory calls. Keep failures and incomplete results
// in the normal tool log, including calls with clipped input.
export function conversationEvent(m: Message): ConversationEvent | null {
  const tool = m.tool;
  if (m.role !== "tool" || tool?.server !== "dory" || !m.text.includes("thread_id")) return null;
  try {
    const input = JSON.parse(tool.input || "{}");
    const deferred = tool.tool === "tool_call";
    const name = deferred ? input.name : tool.tool;
    const args = deferred ? input.arguments : input;
    const result = JSON.parse(m.text);
    const sender = result?.thread_id;
    if (typeof sender !== "string" || !/^[0-9a-f-]{36}$/.test(sender)) return null;
    if (name === "subagent_spawn" && result.task_id && typeof result.title === "string") {
      return { sender, title: result.title, state: "", body: "", action: "spawn",
        provider: result.provider, model: result.model, effort: result.effort };
    }
    if (name === "thread_send" && result.sent === true && typeof args?.text === "string") {
      return { sender, title: "", state: "", body: args.text, action: result.queued ? "queued" : "sent" };
    }
  } catch {
    return null;
  }
  return null;
}
