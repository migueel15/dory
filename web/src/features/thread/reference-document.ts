import { api } from "../../api/client";
import { filesApi } from "../../lib/files/client";
import { htmlApp } from "../artifacts/html-source";
import { readReference } from "./read-reference";
import { showPanelTab } from "./side-panel";

export async function readDocument(thread: string, path: string, signal?: AbortSignal) {
  if (/^(?:[a-z]:)?\//i.test(path)) return readReference(thread, path, signal);
  const file = await filesApi.read(thread, path, signal);
  if (file.binary || file.too_large) throw new Error("Archivo no compatible.");
  return new Blob([file.content], { type: "text/plain" });
}

const pending = new Set<string>();
export async function openDocument(thread: string, project: string | null, path: string, markdown?: string, sourceThread?: string) {
  const key = JSON.stringify([thread, sourceThread ?? thread, path]);
  if (pending.has(key)) return;
  pending.add(key);
  try {
    const kind = markdown === undefined ? "app" : "document";
    const title = path.split("/").pop() || path;
    const body = markdown === undefined ? htmlApp(await (await readDocument(sourceThread ?? thread, path)).text())
      : await (await import("./import-images")).importImages(markdown.trim(), sourceThread ?? thread, path);
    const linked = await api.artifacts.ofThread(thread);
    for (const item of linked) {
      if (item.kind !== kind || item.title !== title) continue;
      if ((await api.artifacts.get(item.id)).body === body) {
        showPanelTab(thread, "artifacts", { artifact: item.id, full: false });
        return;
      }
    }
    const created = await api.artifacts.create({ kind, title, body, thread_id: thread, project_id: project });
    showPanelTab(thread, "artifacts", { artifact: created.id, full: false });
  } finally {
    pending.delete(key);
  }
}
