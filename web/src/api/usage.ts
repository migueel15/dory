import { get, post, tz } from "./http";
import type { ResetOutcome } from "./node";
import type { UsageBreakdownRow, UsageReport, UsageTurn } from "./types.gen";

export type UsageRange = "24h" | "7d" | "30d" | "90d";

export const usageApi = {
  usageBreakdown: (range: UsageRange, node = "local") => get<UsageBreakdownRow[]>(`/nodes/${node}/usage/breakdown?${new URLSearchParams({ range, tz: tz() })}`),
  threadUsageTurns: (thread: string, range: UsageRange, node: string) => get<UsageTurn[]>(`/nodes/${node}/usage/threads/${encodeURIComponent(thread)}/turns?${new URLSearchParams({ range, tz: tz() })}`),
  usageHistory: (range: UsageRange, node = "local") => get<UsageReport>(`/nodes/${node}/usage/history?${new URLSearchParams({ range, tz: tz() })}`),
  refreshUsage: (provider?: string, node = "local") => post<{ ok: true }>(`/nodes/${node}/usage/refresh`, provider ? { provider } : {}),
  redeemReset: (provider: string, body: { revision: string; reset_id: string; idempotency_key: string }, node = "local") =>
    post<{ outcome: ResetOutcome }>(`/nodes/${node}/providers/${encodeURIComponent(provider)}/resets/redeem`, body),
};
