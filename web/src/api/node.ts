import { get, post, put, del } from "./http";
import type { KeptWorktree, NodeDefaults, NodeSettings, TitleModel, ToolStats, UsageWindow, Version, Provider } from "./types.gen";
import type { NodeInfo, Peer } from "./mesh";

export type ReadingState = "available" | "unknown" | "stale" | "error";

export type Reading<T> = {
  value?: T;
  checked_at: string;
  state: ReadingState;
};

export type ResetInventory = {
  available: number;
  items?: QuotaReset[];
};

export type QuotaReset = {
  id: string;
  title?: string;
  description?: string;
  scope?: string;
  origin?: string;
  status: string;
  expires_at?: string;
};

export type UsageAmount = {
  value: string;
  unit: string;
  unlimited?: boolean;
};

export type CreditSpending = {
  used?: UsageAmount;
  limit?: UsageAmount;
};

export type ProviderUsageReport = {
  resets?: Reading<ResetInventory>;
  balance?: Reading<UsageAmount>;
  spending?: Reading<CreditSpending>;
  manage_url?: string;
  checked_at: string;
  revision?: string;
  can_redeem?: boolean;
  stale?: boolean;
};

export type ResetOutcome = "reset" | "alreadyRedeemed" | "noCredit" | "nothingToReset";

export type NodeStatus = {
  node: NodeInfo;
  providers: Provider[];
  usage: Record<string, UsageWindow[]>;
  usage_reports?: Record<string, ProviderUsageReport>;
  peers?: Peer[];
};

export type MigrateThreadResult = {
  thread: { id: string; node_id: string; branch: string };
  worktree_path?: string;
  isolated_due_to_dirty: boolean;
  derived_branch: boolean;
  native_session: boolean;
  cloned_repo: boolean;
};

export const nodeApi = {
  version: () => get<Version>("/version"),
  folders: (node: string, path = "", hidden = false) => get<{ path: string; parent: string; home: string; drives?: string[]; folders: { name: string; path: string; git: boolean }[] }>(`/nodes/${node}/folders?${new URLSearchParams({ path, ...(hidden && { hidden: "true" }) })}`),
  openFolder: (node: string, path: string) => post<void>(`/nodes/${node}/folders/open`, { path }),
  checkout: (node: string, path: string) => get<{ path: string; name: string; git: boolean; git_root?: string; remote: string; default_branch: string }>(`/nodes/${node}/checkout?path=${encodeURIComponent(path)}`),
  setNodeRepositoryPath: (node: string, id: string, path: string) => put<void>(`/nodes/${node}/repositories/${id}/path`, { path }),
  setNodeIcon: (node: string, icon: string) => put<void>(`/nodes/${node}/icon`, { icon }),
  node: () => get<NodeStatus>("/node"),
  nodeDefaults: (node: string) => get<NodeDefaults>(`/nodes/${node}/defaults`),
  nodeSettings: (node = "local") => get<NodeSettings>(`/nodes/${node}/settings`),
  setNodeSettings: (settings: NodeSettings, node = "local") => put<NodeSettings>(`/nodes/${node}/settings`, settings),
  mcpToolStats: (node = "local") => get<ToolStats>(`/nodes/${node}/settings/mcp-tools`),
  keptWorktrees: (node = "local") => get<KeptWorktree[]>(`/nodes/${node}/kept-worktrees`),
  titleModel: () => get<TitleModel>("/title-model"),
  setTitleModel: (body: TitleModel) => put<TitleModel>("/title-model", body),
  removeThreadWorktree: (id: string) => del(`/threads/${id}/worktree`),
  migrateThread: (id: string, body: { target_node_id: string; clone_if_missing?: boolean; branch_conflict?: "remove_worktree" | "new_branch" }) =>
    post<MigrateThreadResult>(`/threads/${id}/migrate`, body),
};
