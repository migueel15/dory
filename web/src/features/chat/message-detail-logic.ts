import type { Message } from "../../api/client";

export const DETAIL_CHUNK_SIZE = 100;

export function trimmedIds(messages: Message[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of messages) {
    if (m.trimmed && m.id && !seen.has(m.id)) {
      seen.add(m.id);
      out.push(m.id);
    }
  }
  return out;
}

export function detailThreadId(messages: Message[]): string {
  for (const m of messages) {
    if (m.trimmed && m.thread_id) return m.thread_id;
  }
  return messages.find((m) => m.thread_id)?.thread_id ?? "";
}

export function chunkIds(ids: string[], size = DETAIL_CHUNK_SIZE): string[][] {
  if (size <= 0) return ids.length ? [ids] : [];
  const out: string[][] = [];
  for (let i = 0; i < ids.length; i += size) {
    out.push(ids.slice(i, i + size));
  }
  return out;
}

export class MissingMessageError extends Error {
  missingIds: string[];
  constructor(missingIds: string[]) {
    super("No se encontró el detalle de algunos mensajes porque la conversación cambió.");
    this.name = "MissingMessageError";
    this.missingIds = missingIds;
  }
}

export function validateFetchedMessages(requestedIds: string[], fetched: Message[]): Map<string, Message> {
  const byId = new Map<string, Message>();
  for (const m of fetched) byId.set(m.id, m);
  const missing = requestedIds.filter((id) => !byId.has(id));
  if (missing.length > 0) {
    throw new MissingMessageError(missing);
  }
  return byId;
}

export function applyDetailMessages(
  messages: Message[],
  fetchedById: Map<string, Message> | undefined,
  fallbackById?: Map<string, Message>,
): Message[] {
  return messages.map((m) => {
    if (!m.trimmed) return m;
    return fetchedById?.get(m.id) ?? fallbackById?.get(m.id) ?? m;
  });
}
