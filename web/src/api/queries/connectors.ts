// Hooks of the connector catalog and its OAuth state.
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { api } from "../client";
import { useCall, type MOpts, type Of, type Opts } from "./hooks";
import { qk } from "./keys";
import type { Connector, ConnectorView } from "../types.gen";
import type { CatalogQuery, ConnectorCredentials, ConnectorCredentialsResult, ConnectorTest } from "../connectors";

export const useConnectors = (o?: Opts<Of<typeof api.listConnectors>>) =>
  useQuery({ queryKey: qk.connectors(), queryFn: api.listConnectors, ...o });
export const useConnectorPresets = (o?: Opts<Of<typeof api.getConnectorPresets>>) =>
  useQuery({ queryKey: qk.connectorPresets(), queryFn: api.getConnectorPresets, ...o });
// The previous results stay on screen while the next search arrives.
export const useConnectorCatalog = (q: Omit<CatalogQuery, "cursor">) =>
  useInfiniteQuery({
    queryKey: ["connector-catalog", q],
    queryFn: ({ pageParam }) => api.getConnectorCatalog({ ...q, cursor: pageParam }),
    initialPageParam: "",
    getNextPageParam: (last) => last.next_cursor || undefined,
    placeholderData: keepPreviousData,
    staleTime: 5 * 60_000,
  });

export const useCreateConnector = (o?: MOpts<ConnectorView, Partial<Connector>>) =>
  useCall((body: Partial<Connector>) => api.createConnector(body), o);
export const useUpdateConnector = (o?: MOpts<ConnectorView, { id: string; body: Partial<Connector> }>) =>
  useCall(({ id, body }: { id: string; body: Partial<Connector> }) => api.updateConnector(id, body), o);
export const useDeleteConnector = (o?: MOpts<void, string>) => useCall((id: string) => api.deleteConnector(id), o);
export const useSetConnectorEnabled = (o?: MOpts<ConnectorView, { id: string; enabled: boolean }>) =>
  useCall(({ id, enabled }: { id: string; enabled: boolean }) => api.setConnectorEnabled(id, enabled), o);
type CredentialInput = { id: string; body: ConnectorCredentials; node?: string };
export const useSaveConnectorCredentials = (o?: MOpts<ConnectorCredentialsResult, CredentialInput>) =>
  useCall(({ id, body, node }: CredentialInput) => api.saveConnectorCredentials(id, body, node), o);
export const useConnectConnector = (o?: MOpts<{ auth_url: string }, string>) => useCall((id: string) => api.connectConnector(id), o);
export const useDisconnectConnector = (o?: MOpts<void, string>) => useCall((id: string) => api.disconnectConnector(id), o);
export const useTestConnector = (o?: MOpts<ConnectorTest, string>) => useCall((id: string) => api.testConnector(id), o);
