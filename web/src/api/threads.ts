import { clientSnapshot } from "./client-capture";
import { get, post, del, listQuery, upload } from "./http";
import type { Attachment, CaptainOverview, CreateThreadResponse, Entry, External, ExternalView, Message, Thread, ThreadService, ThreadView } from "./types.gen";

export type NewThread = {
  node?: string; project_id?: string | null; task_id?: string | null; repository_id?: string; provider: string; model?: string; effort?: string;
  runtime_mode?: Thread["runtime_mode"]; mode?: "code" | "chat"; title?: string; kind?: Thread["kind"]; text?: string; defer_start?: boolean; worktree?: boolean; branch?: string; base_branch?: string; worktree_path?: string; captain?: boolean; captain_id?: string | null;
};
export type Launch = { worktree?: boolean; node?: string; provider: string; model?: string; effort?: string; runtime_mode?: Thread["runtime_mode"]; base_branch?: string; text?: string };
export type ThreadActionName = "rename" | "pin" | "unpin" | "read" | "unread" | "settle" | "unsettle" | "snooze" | "unsnooze" | "link" | "move_project" | "continue_project" | "archive" | "archive_subagents" | "unarchive" | "delete" | "set_captain" | "assign_captain" | "set_captain_instructions";

// ArchiveFailure is a thread of the group that could not be archived.
export type ArchiveFailure = { thread_id: string; title: string; error: string };

// ArchiveGroupResult says what archiving a thread with its subagents did, or
// what the caller must confirm before it stops any running turn.
export type ArchiveGroupResult = {
  scope: "thread" | "subagents";
  thread_id: string;
  needs_confirmation: boolean;
  active_ids?: string[];
  active_count: number;
  includes_parent: boolean;
  archived?: string[];
  skipped?: string[];
  pending?: string[];
  failed?: ArchiveFailure[];
};

export type ThreadActionBody = {
  action: ThreadActionName;
  title?: string;
  until?: string;
  task_id?: string;
  project_id?: string;
  keep_worktree?: boolean;
  allow_interrupt?: boolean;
  expected_active_ids?: string[];
  captain?: boolean;
  captain_id?: string;
  captain_instructions?: string;
  captain_crew_instructions?: string;
};

// ThreadActionResponse keeps the thread at the top level, plus what the group
// archival did when the action was archive or archive_subagents.
export type ThreadActionResponse = Thread & { archive?: ArchiveGroupResult };

export const threadsApi = {
  externalSessions: (node: string) => get<ExternalView[]>(`/nodes/${node}/external`),
  externalSession: (node: string, provider: string, id: string) => get<{ session: External; messages: Message[] }>(`/nodes/${node}/external/${provider}/${id}`),
  adoptSession: (node: string, provider: string, id: string) => post<{ thread_id: string }>(`/nodes/${node}/external/${provider}/${id}/adopt`),
  threads: (filter?: Record<string, unknown>, archived = false) => get<Thread[]>("/threads" + listQuery(filter, archived)),
  allThreads: async (archived = false, signal?: AbortSignal): Promise<Thread[]> => {
    const byId = new Map<string, Thread>();
    let offset = 0;
    while (true) {
      const query = listQuery(undefined, archived) + (offset ? `&offset=${offset}` : "");
      const rows = await get<Thread[]>("/threads" + query, signal);
      let added = 0;
      for (const row of rows) {
        if (!byId.has(row.id)) {
          byId.set(row.id, row);
          added++;
        }
      }
      if (rows.length < 1000) break;
      if (added === 0) throw new Error("No se pudo completar la lista de hilos porque el servidor repitió una página.");
      offset += rows.length;
    }
    return [...byId.values()];
  },
  thread: (id: string) => get<ThreadView>(`/threads/${id}?view=light`),
  threadMessages: (id: string, ids: string[]) => get<Message[]>(`/threads/${id}/messages?${ids.map((x) => `id=${encodeURIComponent(x)}`).join("&")}`),
  projectWorktrees: (node: string, project: string) => get<{ path: string; branch: string; threads: number; working: number }[]>(`/nodes/${node || "local"}/projects/${project}/worktrees`),
  projectBranches: (node: string, project: string) => get<{ current: string; default?: string; branches: string[] }>(`/nodes/${node || "local"}/projects/${project}/branches`),
  createThread: ({ node, ...body }: NewThread) => post<CreateThreadResponse>(`/nodes/${node || "local"}/threads`, { ...body, capture_client: clientSnapshot() }),
  openSide: (host: string, body: { thread_id: string; text?: string }) => post<Thread>(`/threads/${host}/sides`, body),
  implementPlan: (id: string, task_id: string, settings: Pick<Thread, "provider" | "model" | "effort">) =>
    post<void>(`/threads/${id}/messages`, { capture_client: clientSnapshot(), implement_plan: { task_id, settings } }),
  send: (id: string, text: string, files: string[] = [], steer = false, kind?: Thread["kind"]) => post<void>(`/threads/${id}/messages`, { capture_client: clientSnapshot(), text, files, steer, ...(kind ? { kind } : {}) }),
  upload: (id: string, file: File) => {
    const form = new FormData();
    form.append("file", file);
    return upload<Attachment>(`/threads/${id}/attachments`, form);
  },
  attachmentUrl: (id: string, file: string) => `/api/threads/${id}/attachments/${file}`,
  queue: (id: string, run: string, action: "edit" | "cancel" | "steer" | "pause" | "resume", text?: string, files?: string[]) => post<void>(`/threads/${id}/queue/${run}`, { action, text, ...(files !== undefined ? { files } : {}) }),
  threadSettings: (id: string, body: { provider?: string; model?: string; effort?: string; runtime_mode?: Thread["runtime_mode"] }) => post<Thread>(`/threads/${id}/settings`, body),
  resumeThread: (id: string, body?: { provider?: string; model?: string; effort?: string; skip_sync?: boolean }) => post<Thread>(`/threads/${id}/resume`, body ?? {}),
  nodeCommands: (node: string, provider: string, project?: string) => get<{ commands: Entry[]; skills: Entry[] }>(`/nodes/${node || "local"}/commands?provider=${encodeURIComponent(provider)}&project=${encodeURIComponent(project ?? "")}`),
  threadCommands: (id: string) => get<{ commands: Entry[]; skills: Entry[] }>(`/threads/${id}/commands`),
  threadFiles: (id: string, q: string) => get<string[]>(`/threads/${id}/files?q=${encodeURIComponent(q)}`),
  answerSecret: (id: string, request: string, body: { values: Record<string, string> } | { decline: true }) => post<void>(`/threads/${id}/secrets/${encodeURIComponent(request)}`, body),
  answer: (id: string, request: string, answers: string[][], files: string[][] = [], cancel = false) =>
    post<void>(`/threads/${id}/requests/${encodeURIComponent(request)}`, cancel ? { answers, files, cancel: true } : { answers, files }),
  interrupt: (id: string) => post<void>(`/threads/${id}/interrupt`),
  revert: (id: string, messageId: string) => post<{ text: string; files_restored: boolean }>(`/threads/${id}/revert`, { message_id: messageId }),
  threadDiff: (id: string, base = "") => get<{ diff: string; branch: string; base?: string; branches?: string[] }>(`/threads/${id}/diff${base ? `?base=${encodeURIComponent(base)}` : ""}`),
  threadServices: (id: string) => get<ThreadService[]>(`/threads/${id}/services`),
  stopThreadService: (id: string, pid: number) => post<void>(`/threads/${id}/processes/${pid}/stop`),
  threadAction: (id: string, body: ThreadActionBody) => post<ThreadActionResponse>(`/threads/${id}/actions`, body),
  captainOverview: (id: string) => get<CaptainOverview>(`/threads/${id}/captain`),
};
