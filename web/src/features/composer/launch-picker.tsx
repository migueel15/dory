import { useEffect,useRef,useState } from "react";
import { usable,type LaunchChoice,type Model } from "../../api/client";
import { useNode,useNodeProviders,useNodeSettings,useRepositories,useRepositoryLocations,useProjectLocations } from "../../api/queries/hooks";
import { ModelLogo } from "../../components/model-logo";
import { Label,Select } from "../../components/ui";
import { explicitModels,findModel,lastModel,modelEffort,modelId,rememberModel } from "../../effort";
import { storage,storageKeys } from "../../lib/storage";
import { type ThreadMode } from "../../thread-mode";

export const ProviderIcon = (props: Parameters<typeof ModelLogo>[0]) => <ModelLogo {...props} />;

const stored = (section: string): Partial<LaunchChoice> => {
  try { return JSON.parse(storage.get(storageKeys.launch(section)) ?? "{}"); } catch { return {}; }
};

// useProviders lists the harnesses installed on a node, this one by default.
export function useProviders(node = "local") {
  const local = useNode({ staleTime: 60_000, select: (n) => n.providers.filter(usable), enabled: node === "local" });
  const remote = useNodeProviders(node, { select: (ps) => ps.filter(usable), enabled: node !== "local" });
  return node === "local" ? local : remote;
}

// useNodes lists where a new thread can run: this node and the connected peers.
export function useNodes() {
  const status = useNode({ staleTime: 60_000 });
  const peers = (status.data?.peers ?? []).filter((p) => p.connected && !p.revoked);
  return [{ value: "local", label: status.data?.node.name ?? "Este nodo" }, ...peers.map((p) => ({ value: p.id, label: p.name }))];
}

// useProjectNodes lists the nodes that have a project folder, with
// this node as "local". Empty when the project has no known environment.
export function useProjectNodes(project?: string | null) {
  const status = useNode({ staleTime: 60_000 });
  const repos = useRepositories({ enabled: !!project });
  const locations = useRepositoryLocations({ enabled: !!project });
  const folders = useProjectLocations({ enabled: !!project });
  const ids = new Set((repos.data ?? []).filter((r) => r.project_id === project).map((r) => r.id));
  const self = status.data?.node.id;
  const assigned = (folders.data ?? []).filter((l) => l.project_id === project);
  const available = assigned.length ? assigned : (locations.data ?? []).filter((l) => ids.has(l.repository_id));
  return [...new Set(available.map((l) => (l.node_id === self ? "local" : l.node_id)))];
}

// useLaunchForm picks provider, model, effort and access for a new thread.
// The last selected model is shared across launch forms. Permissions stay per section.
// With a project, only the environments that have its folder are offered.
export function useLaunchForm({ section, mode = "code", project, borderless, initial }: { section: string; mode?: ThreadMode; repo?: string; project?: string | null; borderless?: boolean; initial?: Partial<LaunchChoice> }) {
  const [picked, setNode] = useState(() => initial?.node || "local");
  const all = useNodes();
  const homes = useProjectNodes(project);
  const nodes = homes.length ? all.filter((n) => homes.includes(n.value)) : all;
  const node = nodes.some((n) => n.value === picked) ? picked : nodes[0]?.value ?? "local";
  const providers = useProviders(node);
  const [draft, setDraft] = useState<Partial<LaunchChoice>>(() => (initial?.provider ? { provider: initial.provider, model: initial.model, effort: initial.effort } : {}));
  // Switching between code and chat starts again from that mode's model.
  const previousMode = useRef(mode);
  useEffect(() => {
    if (previousMode.current === mode) return;
    previousMode.current = mode;
    setDraft({});
  }, [mode]);
  const defaults = useNodeSettings(node).data?.threads;
  const last = lastModel() ?? stored(section);
  const list = (providers.data ?? []).map((p) => ({ ...p, models: explicitModels(p.models) })).filter((p) => p.models.length > 0);
  // Precedence: what the user picked in this form, the model the node keeps for
  // this mode, the code fallback when it is not available, the last one used.
  // Chats start from chat_model and fall back to default_model.
  const available = (c?: { provider: string; model: string }) => !!c?.provider && !!findModel(list.find((p) => p.id === c.provider)?.models ?? [], c.model);
  const preferred = mode === "chat" ? defaults?.chat_model : defaults?.default_model;
  const fallback = mode === "chat" ? defaults?.default_model : defaults?.fallback_model;
  const preset = !draft.provider && available(preferred) ? preferred
    : !draft.provider && available(fallback) && (mode === "chat" || preferred?.provider) ? fallback : undefined;
  const wanted = draft.provider ? draft : preset ?? last;
  const provider = list.find((p) => p.id === wanted.provider) ?? list[0];
  const model = provider && (findModel(provider.models, wanted.model ?? "") ?? provider.models[0]);
  const draftEffort = draft.effort ?? (preset && preset.model === (model && modelId(model)) ? preset.effort : "");
  const value: LaunchChoice = {
    node,
    provider: provider?.id ?? "",
    model: model ? modelId(model) : "",
    effort: model && provider
      ? ((draft.model ?? preset?.model) === modelId(model) && model.efforts?.includes(draftEffort) ? draftEffort : modelEffort(provider.id, model))
      : "",
    runtime_mode: "full-access",
  };
  const selectModel = (providerId: string, selected: Model, effort = modelEffort(providerId, selected)) => {
    const choice = { provider: providerId, model: modelId(selected), effort };
    rememberModel(choice);
    setDraft((current) => ({ ...current, ...choice }));
  };
  const fields = (
    <div className="grid gap-2 sm:grid-cols-2">
      {nodes.length > 1 && (
        <Label text="Nodo">
          <Select borderless={borderless} value={node} onChange={setNode} options={nodes} />
        </Label>
      )}
      <Label text="Agente">
        <Select borderless={borderless} value={value.provider} onChange={(v) => { const first = list.find((p) => p.id === v)?.models[0]; if (first) selectModel(v, first); }}
          options={list.map((p) => ({ value: p.id, label: `${p.name}${p.version ? ` · ${p.version.split(" ")[0]}` : ""}`, icon: <ProviderIcon driver={p.id} /> }))} />
      </Label>
      <Label text="Modelo">
        <Select borderless={borderless} value={value.model} onChange={(v) => { const selected = findModel(provider?.models ?? [], v); if (selected) selectModel(value.provider, selected); }} options={(provider?.models ?? []).map((m) => ({ value: modelId(m), label: m.name }))} />
      </Label>
      {!!model?.efforts?.length && (
        <Label text="Razonamiento">
          <Select borderless={borderless} value={value.effort} onChange={(v) => selectModel(value.provider, model, v)} options={model.efforts.map((e) => ({ value: e, label: e }))} />
        </Label>
      )}
    </div>
  );
  return {
    fields, value, nodes, defaultWorkspace: defaults?.default_workspace === "worktree" ? "worktree" as const : "checkout" as const, setNode, selectModel, providers: list, ready: !!model, error: providers.error,
    remember: () => { try { storage.set(storageKeys.launch(section), JSON.stringify({ ...stored(section), runtime_mode: value.runtime_mode })); } catch { /* per browser only */ } },
  };
}
