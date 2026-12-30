// Automations and followed repositories (ADR-070).
import { del, get, post, put } from "./http";
import type {
  AutomationAction as GenAction, AutomationFilter as Filter, AutomationInput as GenAutomationInput, AutomationLimits as Limits, AutomationNewThread as GenNewThreadSpec,
  AutomationRun, AutomationSchedule as GenSchedule, AutomationTrigger as GenTrigger, AutomationView as GenAutomation, SignalConnectResult as ConnectResult, SignalRepo as RepoStatus,
} from "./types.gen";

export type NewThreadSpec = GenNewThreadSpec & { reuse_thread?: boolean; group_id?: string };
export type Action = Omit<GenAction, "new_thread"> & { fresh_session?: boolean; new_thread?: NewThreadSpec };
export type Schedule = GenSchedule & { interval?: number; month_day?: number };
export type Trigger = Omit<GenTrigger, "schedule"> & { schedule?: Schedule };
export type AutomationInput = Omit<GenAutomationInput, "trigger" | "actions"> & { trigger: Trigger; actions: Action[] };
export type Automation = Omit<GenAutomation, "trigger" | "actions"> & { trigger: Trigger; actions: Action[] };
export type { AutomationRun, ConnectResult, Filter, Limits, RepoStatus };

const id = encodeURIComponent;

export const automationsApi = {
  list: (thread?: string) => get<{ automations: Automation[] | null }>(`/automations${thread ? `?thread=${id(thread)}` : ""}`),
  create: (body: AutomationInput) => post<Automation>("/automations", body),
  update: (a: string, body: AutomationInput) => put<Automation>(`/automations/${id(a)}`, body),
  remove: (a: string) => del(`/automations/${id(a)}`),
  pause: (a: string) => post<unknown>(`/automations/${id(a)}/pause`),
  resume: (a: string) => post<unknown>(`/automations/${id(a)}/resume`),
  test: (a: string) => post<unknown>(`/automations/${id(a)}/test`),
  runs: (a: string) => get<{ runs: AutomationRun[] | null }>(`/automations/${id(a)}/runs`),
  cancelRun: (a: string, run: string) => post<unknown>(`/automations/${id(a)}/runs/${id(run)}/cancel`),
  repos: () => get<{ repos: RepoStatus[] | null }>("/signals/repos"),
  connectRepo: (repo: string) => post<ConnectResult>("/signals/repos/connect", { repo }),
  disconnectRepo: (repo: string) => post<unknown>("/signals/repos/disconnect", { repo }),
  refreshRepos: () => post<unknown>("/signals/refresh"),
};
