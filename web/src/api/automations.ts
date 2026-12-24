// Automations and followed repositories (ADR-070).
import { del, get, post, put } from "./http";
import type {
  AutomationAction as Action, AutomationFilter as Filter, AutomationInput, AutomationLimits as Limits, AutomationNewThread as NewThreadSpec,
  AutomationRun, AutomationSchedule as Schedule, AutomationTrigger as Trigger, AutomationView as Automation, SignalConnectResult as ConnectResult, SignalRepo as RepoStatus,
} from "./types.gen";

export type { Action, Automation, AutomationInput, AutomationRun, ConnectResult, Filter, Limits, NewThreadSpec, RepoStatus, Schedule, Trigger };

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
