import { type ReactNode } from "react";
import type { ModelChoice, ThreadDefaults } from "../../api/client";
import { explicitModels, findModel, modelId } from "../../effort";
import { useProviders } from "../composer/launch-picker";
import { useMCPToolStats } from "../../api/queries/settings";
import { ErrorText, Select, SettingGroup, SettingRow, Switch } from "../../components/ui";
import { ALL_NODES, NodeDiff, useNodeSettings, type SectionProps } from "./settings-node";

const NONE: ModelChoice = { provider: "", model: "", effort: "" };
const EMPTY: ThreadDefaults = { default_model: NONE, fallback_model: NONE, chat_model: NONE, title_model: NONE, default_workspace: "" };
const WORKSPACES = [{ value: "checkout", label: "Rama actual (checkout)" }, { value: "worktree", label: "Nuevo worktree" }];

const formatModel = (withEffort: boolean) => (v: unknown) => {
  const c = v as ModelChoice | undefined;
  return c?.provider ? `${c.provider} · ${c.model}${withEffort && c.effort ? ` · ${c.effort}` : ""}` : "sin definir";
};

// ThreadsSettings is the "Hilos" section: what a new thread starts with on the
// selected node(s) and what happens to it when its work is merged.
export function ThreadsSettings({ node }: SectionProps) {
  const settings = useNodeSettings(node);
  const providers = useProviders(node === ALL_NODES ? "local" : node);
  const list = (providers.data ?? []).map((p) => ({ ...p, models: explicitModels(p.models) })).filter((p) => p.models.length > 0);
  const threads = { ...EMPTY, ...settings.get("threads") };
  const disabled = !settings.loaded;
  const stats = useMCPToolStats(node === ALL_NODES ? "local" : node);
  const measured = stats.data;
  const savings = measured ? Math.max(0, Math.round((measured.full_tokens - measured.deferred_tokens) / 1000)) : 0;
  const showStats = !!measured && measured.total > 0 && measured.full_tokens > measured.deferred_tokens;

  const modelRow = (field: "default_model" | "fallback_model" | "chat_model" | "title_model", title: string, help: ReactNode, withEffort = true) => {
    const choice = threads[field];
    const provider = list.find((p) => p.id === choice.provider);
    const model = provider && findModel(provider.models, choice.model);
    const setChoice = (next: ModelChoice) => settings.setPath(["threads", field], next);
    const emptyLabel = withEffort ? "Sin definir" : "Desactivado";
    return (
      <div className="space-y-2.5 px-4 py-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <span className="block text-sm font-medium text-slate-900 dark:text-text">{title}</span>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-muted">{help}</p>
          </div>
          <NodeDiff settings={settings} field={["threads", field]} format={formatModel(withEffort)} />
        </div>
        <div className={withEffort ? "grid gap-2 sm:grid-cols-3" : "grid gap-2 sm:grid-cols-2"}>
          <Select
            ariaLabel={`${title}: proveedor`}
            disabled={disabled}
            value={choice.provider}
            placeholder={emptyLabel}
            onChange={(v) => {
              const first = list.find((p) => p.id === v)?.models[0];
              setChoice(first ? { provider: v, model: modelId(first), effort: "" } : NONE);
            }}
            options={[{ value: "", label: emptyLabel }, ...list.map((p) => ({ value: p.id, label: p.name }))]}
          />
          <Select
            ariaLabel={`${title}: modelo`}
            disabled={disabled || !provider}
            value={model ? modelId(model) : choice.model}
            placeholder="Modelo"
            onChange={(v) => setChoice({ ...choice, model: v, effort: "" })}
            options={(provider?.models ?? []).map((m) => ({ value: modelId(m), label: m.name }))}
          />
          {withEffort && (
            <Select
              ariaLabel={`${title}: razonamiento`}
              disabled={disabled || !model?.efforts?.length}
              value={choice.effort}
              placeholder="Razonamiento"
              onChange={(v) => setChoice({ ...choice, effort: v })}
              options={[{ value: "", label: "Por defecto" }, ...(model?.efforts ?? []).map((e) => ({ value: e, label: e }))]}
            />
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-6">
      <SettingGroup title="Modelos">
        {modelRow("default_model", "Modelo por defecto", "Se selecciona al abrir un hilo nuevo. Si queda sin definir, se usa el último que elegiste.")}
        {modelRow("fallback_model", "Modelo de respaldo", "Se usa automáticamente si el proveedor elegido no está disponible o está desactivado.")}
        {modelRow("chat_model", "Modelo para chats", "Modelo por defecto para los hilos creados en modo Chat.")}
        {modelRow("title_model", "Modelo para títulos", "Genera un título breve para cada hilo nuevo. Si se desactiva, se usa el inicio del primer mensaje.", false)}
      </SettingGroup>

      <SettingGroup title="Comportamiento">
        <SettingRow title="Workspace por defecto" help="Elige si los hilos nuevos trabajan sobre la rama actual o en un worktree aislado.">
          <NodeDiff settings={settings} field={["threads", "default_workspace"]} format={(v) => (v as string | undefined) || "checkout"} />
          <Select
            ariaLabel="Workspace por defecto"
            className="w-full sm:w-52"
            disabled={disabled}
            value={threads.default_workspace || "checkout"}
            onChange={(v) => settings.setPath(["threads", "default_workspace"], v)}
            options={WORKSPACES}
          />
        </SettingRow>
        <SettingRow title="Archivar al fusionar sus PRs" help="Archiva el hilo automáticamente cuando se fusionan sus PRs, esperando a que el agente termine." inline>
          <NodeDiff settings={settings} field="archive_threads_on_finish" />
          <Switch
            label="Archivar al fusionar sus PRs"
            checked={!!settings.get("archive_threads_on_finish")}
            disabled={disabled}
            onChange={(v) => settings.setPath(["archive_threads_on_finish"], v)}
          />
        </SettingRow>
        <SettingRow title="Sugerir siguiente prompt" help="Muestra sugerencias de seguimiento en el cuadro de mensaje al terminar cada turno." inline>
          <NodeDiff settings={settings} field="prompt_suggestions" />
          <Switch
            label="Sugerir siguiente prompt"
            checked={!!settings.get("prompt_suggestions")}
            disabled={disabled}
            onChange={(v) => settings.setPath(["prompt_suggestions"], v)}
          />
        </SettingRow>
      </SettingGroup>

      <div className="space-y-2">
        <SettingGroup title="Herramientas MCP">
          <SettingRow title="Cargar bajo demanda" help="Carga solo las herramientas esenciales al inicio y busca el resto cuando el agente las necesita." inline>
            <NodeDiff settings={settings} field="mcp_deferred_tools" />
            <Switch
              label="Cargar bajo demanda"
              checked={!!settings.get("mcp_deferred_tools")}
              disabled={disabled}
              onChange={(v) => settings.setPath(["mcp_deferred_tools"], v)}
            />
          </SettingRow>
        </SettingGroup>
        {showStats && (
          <p className="text-xs text-slate-500 dark:text-muted tabular-nums">
            {measured.core} de {measured.total} cargadas al empezar · ~{savings} k tokens menos por sesión
          </p>
        )}
      </div>

      <ErrorText error={settings.error ?? providers.error} />
    </div>
  );
}
