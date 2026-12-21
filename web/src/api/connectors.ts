import { del, get, post, put } from "./http";
import type { Connector, ConnectorPresets, ConnectorView, Tool } from "./types.gen";

// ConnectorCredentials is write-only: the values go straight to the vault.
export type ConnectorCredentials = { client_id?: string; client_secret?: string; bearer_token?: string };
export type ConnectorTest = { ok: boolean; tools: Tool[]; count: number };
export type ConnectorCredentialsResult = { ok: boolean; has_client_secret: boolean };

export const connectorsApi = {
  listConnectors: () => get<ConnectorView[]>("/connectors"),
  getConnectorPresets: () => get<ConnectorPresets>("/connectors/presets"),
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
