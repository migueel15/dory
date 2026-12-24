import { del, get, post, put } from "./http";
import type { Connector, ConnectorPresets, ConnectorView, Tool } from "./types.gen";

// ConnectorCredentials is write-only: the values go straight to the vault.
export type ConnectorCredentials = { client_id?: string; client_secret?: string; bearer_token?: string };
export type ConnectorTest = { ok: boolean; tools: Tool[]; count: number };
export type ConnectorCredentialsResult = { ok: boolean; has_client_secret: boolean };

export type CatalogRemote = {
  url: string;
  auth: string;
  scope?: string;
  oauth?: Connector["oauth"];
};

export type CatalogEnvVar = {
  name: string;
  description?: string;
  is_required?: boolean;
  is_secret?: boolean;
};

export type CatalogPackage = {
  registry_type: string;
  identifier: string;
  version?: string;
  runtime_hint?: string;
  command: string;
  args?: string[];
  env_vars?: CatalogEnvVar[];
};

export type CatalogEntry = {
  id: string;
  name: string;
  slug: string;
  description?: string;
  icon?: string;
  version?: string;
  website_url?: string;
  repository_url?: string;
  source: "registry" | "builtin";
  verified?: boolean;
  remotes?: CatalogRemote[];
  packages?: CatalogPackage[];
};

export type CatalogQuery = {
  q?: string;
  transport?: "all" | "http" | "stdio";
  auth?: "all" | "oauth" | "byo_oauth" | "bearer" | "none";
  verified?: boolean;
  cursor?: string;
  limit?: number;
};

export type CatalogResponse = {
  items: CatalogEntry[];
  next_cursor?: string;
  redirect_uri?: string;
  registry_unavailable?: boolean;
};

export const connectorsApi = {
  listConnectors: () => get<ConnectorView[]>("/connectors"),
  getConnectorPresets: () => get<ConnectorPresets>("/connectors/presets"),
  getConnectorCatalog: (q: CatalogQuery = {}) => {
    const params = new URLSearchParams();
    if (q.q) params.set("q", q.q);
    if (q.transport && q.transport !== "all") params.set("transport", q.transport);
    if (q.auth && q.auth !== "all") params.set("auth", q.auth);
    if (q.verified) params.set("verified", "true");
    if (q.cursor) params.set("cursor", q.cursor);
    if (q.limit) params.set("limit", String(q.limit));
    const qs = params.toString();
    return get<CatalogResponse>(`/connectors/catalog${qs ? `?${qs}` : ""}`);
  },
  createConnector: (body: Partial<Connector>) => post<ConnectorView>("/connectors", body),
  updateConnector: (id: string, body: Partial<Connector>) => put<ConnectorView>(`/connectors/${id}`, body),
  deleteConnector: (id: string) => del(`/connectors/${id}`),
  setConnectorEnabled: (id: string, enabled: boolean) => put<ConnectorView>(`/connectors/${id}/enabled`, { enabled }),
  saveConnectorCredentials: (id: string, body: ConnectorCredentials, node?: string) => {
    const prefix = node ? `/nodes/${encodeURIComponent(node)}` : "";
    return put<ConnectorCredentialsResult>(`${prefix}/connectors/${encodeURIComponent(id)}/credentials`, body);
  },
  connectConnector: (id: string) => post<{ auth_url: string }>(`/connectors/${id}/connect`),
  disconnectConnector: (id: string) => post<void>(`/connectors/${id}/disconnect`),
  testConnector: (id: string) => post<ConnectorTest>(`/connectors/${id}/test`),
};
