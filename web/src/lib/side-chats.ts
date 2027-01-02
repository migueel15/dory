import { useNavigate, useParams } from "@tanstack/react-router";
import { useState, type MouseEvent } from "react";
import { api, type Thread } from "../api/client";
import { uuid } from "../components/ui";
import { activeSideTab, showSideTab } from "../features/thread/side-panel";
import { storage, storageKeys } from "./storage";
import { getThreadDraft } from "./thread-drafts";

// sideCommand reads "/btw …" or "/side …" as a whole word at the start of a
// message and returns its request, or undefined for any other message.
export function sideCommand(text: string): string | undefined {
  const match = /^\/(?:btw|side)(?:\s+|$)/.exec(text);
  return match ? text.slice(match[0].length).trim() : undefined;
}

// Retrying a failed request reuses its id, so it never opens two chats nor
// sends the message twice.
const pending = new Map<string, string>();
let focusNext: string | undefined;

export function takeSideFocus(id: string) {
  if (focusNext !== id) return false;
  focusNext = undefined;
  return true;
}

export async function openSide(hostId: string, text = "") {
  const key = `${hostId}\n${text}`;
  const id = pending.get(key) ?? uuid();
  pending.set(key, id);
  const side = await api.openSide(hostId, { thread_id: id, ...(text ? { text } : {}) });
  pending.delete(key);
  focusNext = side.id;
  showSideTab(hostId, side.id);
  return side;
}

// runSideCommand sends a request to a new side chat. Without one it goes back
// to the side chat in front or the latest, opening one only when there is none.
export async function runSideCommand(hostId: string, request: string) {
  if (request) return void (await openSide(hostId, request));
  const sides = await api.threads({ side_of: hostId });
  const activity = (t: Thread) => t.last_activity_at ?? t.created_at;
  const last = sides.find((t) => t.id === activeSideTab(hostId)) ?? sides.sort((a, b) => activity(b).localeCompare(activity(a)))[0];
  if (!last) return void (await openSide(hostId));
  focusNext = last.id;
  showSideTab(hostId, last.id);
}

// discardEmptySide deletes a side chat closed before it was ever used. One
// with messages, work in progress or something written is kept.
export async function discardEmptySide(id: string) {
  if (getThreadDraft(id)) return false;
  try {
    const t = await api.thread(id);
    if (!t.side_of || t.messages.length || t.queue.length || t.running) return false;
    await api.threadAction(id, { action: "delete", keep_worktree: true });
    return true;
  } catch {
    return false;
  }
}

export type OpenTarget = "panel" | "main";
const openTarget = (): OpenTarget => (storage.get(storageKeys.sideOpenTarget) === "main" ? "main" : "panel");

export function useSideOpenTarget() {
  const [value, setValue] = useState(openTarget);
  return [value, (next: OpenTarget) => { storage.set(storageKeys.sideOpenTarget, next); setValue(next); }] as const;
}

type Conversation = { id: string; side_of?: string | null; parent_id?: string | null };

// useOpenThreadRef opens a Dory thread reference in the panel of the current
// thread by default. Ctrl/Cmd+click, the middle button or being outside a
// thread open it in the main view instead.
export function useOpenThreadRef() {
  const navigate = useNavigate();
  const { threadId } = useParams({ strict: false }) as { threadId?: string };
  return (id: string) => {
    const openMain = () => void navigate({ to: "/threads/$threadId", params: { threadId: id } });
    const open = (main: boolean) => {
      if (main || !threadId) return openMain();
      if (id === threadId) return;
      showSideTab(threadId, id);
    };
    return {
      onClick: (e: MouseEvent) => {
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          open(true);
          return;
        }
        open(false);
      },
      onAuxClick: (e: MouseEvent) => {
        if (e.button === 1) {
          e.preventDefault();
          open(true);
        }
      },
    };
  };
}

// useOpenConversation gives the click handlers that open a side chat or a
// subagent in the panel of its host or in the main view. Ctrl/Cmd+click and
// the middle button pick the other one.
export function useOpenConversation() {
  const navigate = useNavigate();
  const { threadId } = useParams({ strict: false }) as { threadId?: string };
  return (t: Conversation, forced?: OpenTarget) => {
    const open = (invert: boolean) => {
      const host = t.side_of || t.parent_id;
      let target = forced ?? openTarget();
      if (invert) target = target === "panel" ? "main" : "panel";
      if (!host || target === "main") return void navigate({ to: "/threads/$threadId", params: { threadId: t.id } });
      showSideTab(host, t.id);
      if (threadId !== host) void navigate({ to: "/threads/$threadId", params: { threadId: host } });
    };
    return {
      onClick: (e: MouseEvent) => open(e.ctrlKey || e.metaKey),
      onAuxClick: (e: MouseEvent) => { if (e.button === 1) { e.preventDefault(); open(true); } },
    };
  };
}
