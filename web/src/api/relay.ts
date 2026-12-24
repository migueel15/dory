// Personal relay API (ADR-069).
import { del, get, patch, post } from "./http";

import type { RelayHistory, RelayLimits, RelaySetup, RelayTestResult, RelayView, RelayWebhook, RelayWebhookSecret } from "./types.gen";

export type { RelayHistoryItem, RelayLimits, RelayNode, RelaySetup, RelayView, RelayWebhook, RelayWebhookSecret } from "./types.gen";

export type NewRelayWebhook = { name: string; kind: RelayWebhook["kind"]; auth: RelayWebhook["auth"]; repo?: string };

const id = encodeURIComponent;

export const relayApi = {
  view: () => get<RelayView>("/relay"),
  setup: (action: RelaySetup["action"]) => post<RelaySetup>("/relay/setup", { action }),
  complete: (callback_url: string) => post<unknown>("/relay/setup/complete", { callback_url }),
  account: (account_id: string) => post<unknown>("/relay/setup/account", { account_id }),
  cancelSetup: () => del("/relay/setup"),
  limits: (limits: RelayLimits) => patch<unknown>("/relay/limits", limits),
  connect: () => post<unknown>("/relay/connect"),
  disconnect: () => post<unknown>("/relay/disconnect"),
  revokeNode: (node: string) => del(`/relay/nodes/${id(node)}`),
  linkNode: (node: string) => post<unknown>(`/relay/nodes/${id(node)}/link`),
  createWebhook: (body: NewRelayWebhook) => post<RelayWebhookSecret>("/relay/webhooks", body),
  updateWebhook: (hook: string, body: { name?: string; enabled?: boolean }) => patch<unknown>(`/relay/webhooks/${id(hook)}`, body),
  deleteWebhook: (hook: string) => del(`/relay/webhooks/${id(hook)}`),
  rotateWebhook: (hook: string, revoke_now: boolean) => post<RelayWebhookSecret>(`/relay/webhooks/${id(hook)}/rotate`, { revoke_now }),
  testWebhook: (hook: string) => post<RelayTestResult>(`/relay/webhooks/${id(hook)}/test`),
  events: (webhook: string) => get<RelayHistory>(`/relay/events${webhook ? `?webhook=${id(webhook)}` : ""}`),
};
