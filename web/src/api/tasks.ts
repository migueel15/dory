import { get, post, put, del, resource, upload } from "./http";
import type { Attachment, BoardCard, Card, Column, Dependency, Hit, Task } from "./types.gen";
import type { Launch } from "./threads";

export type TaskInput = Partial<Task> & { title?: string };

export const tasksApi = {
  tasks: resource<Task, TaskInput>("/tasks"),
  // createIdea saves the text (and optional attachments) of «Nueva idea»; the server may retitle it in the background.
  createIdea: (body: { id: string; text: string; project_id: string | null; attachments?: Attachment[] }) => post<Task>("/ideas", body),
  uploadTaskAttachment: (id: string, file: File) => {
    const form = new FormData();
    form.append("file", file);
    return upload<Attachment>(`/tasks/${id}/attachments`, form);
  },
  board: (project?: string, threads = false, kanban = false) => get<{ columns: Column[]; cards: BoardCard[] }>(`/board?project=${encodeURIComponent(project ?? "")}&view=${threads ? "threads" : "tasks"}${kanban ? "&scope=project" : ""}`),
  card: (id: string) => get<Card>(`/tasks/${id}/card`),
  dependencies: (id: string) => get<Dependency[]>(`/tasks/${id}/dependencies`),
  addDependency: (id: string, dep: string) => put<Dependency>(`/tasks/${id}/dependencies/${dep}`),
  removeDependency: (id: string, dep: string) => del(`/tasks/${id}/dependencies/${dep}`),
  launch: (id: string, body: Launch) => post<{ thread_id: string; branch: string }>(`/tasks/${id}/launch`, body),
  searchTasks: (text: string, signal?: AbortSignal) => get<Hit[]>(`/search?type=task&q=${encodeURIComponent(text)}`, signal),
  search: (text: string) => get<Hit[]>(`/search?q=${encodeURIComponent(text)}`),
};
