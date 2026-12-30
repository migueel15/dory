import { get, post, put, del } from "./http";
import type { Job, Provider } from "./types.gen";

export type FavoriteModel = { provider: string; model: string };

export const providersApi = {
  refreshProviders: (node: string) => post<Provider[]>(`/nodes/${node}/providers/refresh`),
  loginInput: (node: string, id: string, data: string) => post<void>(`/nodes/${node}/jobs/${id}/input`, { data }),
  nodeProviders: (node: string) => get<Provider[]>(`/nodes/${node}/providers`),
  addAccount: (node: string, a: { driver: string; name: string; home: string }) => post<{ id: string }>(`/nodes/${node}/accounts`, a),
  updateAccount: (node: string, id: string, a: { name: string; home: string }) => put<void>(`/nodes/${node}/accounts/${id}`, a),
  removeAccount: (node: string, id: string) => del(`/nodes/${node}/accounts/${id}`),
  setProviderEnabled: (node: string, provider: string, enabled: boolean) => put<void>(`/nodes/${node}/providers/${provider}`, { enabled }),
  logoutProvider: (node: string, provider: string) => post<void>(`/nodes/${node}/providers/${provider}/logout`),
  providerJob: (node: string, provider: string, kind: Job["kind"]) => post<Job>(`/nodes/${node}/providers/${provider}/${kind}`),
  job: (node: string, id: string) => get<Job>(`/nodes/${node}/jobs/${id}`),
  submitLoginCode: (node: string, id: string, code: string) => post<void>(`/nodes/${node}/jobs/${id}/code`, { code }),
  favoriteModels: () => get<FavoriteModel[]>("/favorite-models"),
  setFavoriteModels: (favorites: FavoriteModel[]) => put<FavoriteModel[]>("/favorite-models", favorites),
  disabledModels: () => get<FavoriteModel[]>("/disabled-models"),
  setDisabledModels: (disabled: FavoriteModel[]) => put<FavoriteModel[]>("/disabled-models", disabled),
};
