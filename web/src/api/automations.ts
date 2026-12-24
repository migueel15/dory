// Automations and followed repositories (ADR-070). The types mirror
// internal/automation and internal/signals until types.gen.ts has them.
import { del, get, post, put } from "./http";

export type Filter = { path: string; op: "eq" | "neq" | "contains" | "exists" | "gt" | "lt"; value?: unknown };
export type Schedule = { at?: string; every_minutes?: number; daily?: string; weekdays?: number[]; timezone?: string };
export type Trigger = {
  source: "github" | "webhook" | "schedule";
  types?: string[];
  repo?: string;
  number?: number;
  branch?: string;
  workflow?: string;
  sha?: string;
  results?: string[];
  labels?: string[];
  actors?: string[];
  webhook_id?: string;
  filters?: Filter[];
  schedule?: Schedule;
};
export type NewThreadSpec = {
  project_id?: string;
  provider?: string;
  model?: string;
  effort?: string;
  mode?: string;
  runtime_mode?: string;
  title?: string;
  worktree?: boolean;
  nodes?: string[];
};
export type Action = {
  kind: "notify" | "thread" | "new_thread";
  results?: string[];
  instructions?: string;
  thread_id?: string;
  new_thread?: NewThreadSpec;
  finish?: boolean;
};
export type Limits = { max_runs?: number; expires_at?: string; cooldown_seconds?: number; group_seconds?: number; wait_hours?: number };
export type AutomationInput = { name: string; thread_id?: string; node_id?: string; trigger: Trigger; actions: Action[]; limits: Limits };
export type Automation = AutomationInput & {
  id: string;
  node_id: string;
  status: "active" | "paused" | "finished";
  status_reason?: string;
  created_by: string;
  created_in?: string;
  runs: number;
  last_run_at?: string;
  created_at: string;
  updated_at: string;
  thread_title?: string;
  node_name?: string;
  node_online: boolean;
  delivery: "relay" | "poll" | "local" | "unavailable";
  problem?: string;
  next_at?: string;
};
export type AutomationRun = {
  id: string;
  automation_id: string;
  status: "queued" | "grouping" | "waiting" | "done" | "failed" | "cancelled" | "expired";
  reason?: string;
  thread_id?: string;
  node_id?: string;
  created_at: string;
  finished_at?: string;
};
export type RepoStatus = { repo: string; webhook_id?: string; hook: "none" | "active" | "manual" | "failed"; mode: "relay" | "poll"; error?: string; last_sync_at?: string };
export type ConnectResult = { status: RepoStatus; url?: string; secret?: string; events?: string[] };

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
