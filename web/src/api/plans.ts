import { del, get, post, put } from "./http";
import type { Plan, Task } from "./types.gen";

type PlanHistory = {
  revisions: { revision: number; author: string; saved_at: string }[];
  body_md: string;
  from: number;
  diff: string;
  added: number;
  removed: number;
};

export const plansApi = {
  plans: (id: string) => get<Plan[]>(`/tasks/${id}/plans`),
  // The plan document of a task: one Markdown text with the revision it was read at.
  plan: (id: string) => get<Plan>(`/tasks/${id}/plan`),
  planHistory: (id: string, revision: number) => get<PlanHistory>(`/tasks/${id}/plan/history/${revision}`),
  savePlan: (id: string, body: { body_md: string; revision: number }) => put<Plan>(`/tasks/${id}/plan`, body),
  acceptPlan: (id: string) => post<{ task: Task; plan: Plan }>(`/tasks/${id}/plan/accept`),
  unacceptPlan: (id: string) => del<{ task: Task; plan: Plan }>(`/tasks/${id}/plan/accept`),
};
