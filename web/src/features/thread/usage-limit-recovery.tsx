import { ArrowClockwise } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { type ThreadView } from "../../api/client";
import { useNodeProviders } from "../../api/queries/hooks";
import { useResumeThread } from "../../api/queries/threads";
import { qk } from "../../api/queries/keys";
import { explicitModels, findModel, modelEffort, modelId as concreteModelId, rememberModel } from "../../effort";
import { ProviderIcon } from "../composer/launch-picker";
import { ModelPicker, type ModelProvider } from "../composer/model-picker";

const usable = (p: { installed: boolean; enabled: boolean; models: unknown[] }) => p.installed && p.enabled && p.models.length > 0;

export function UsageLimitRecovery({ t }: { t: ThreadView }) {
  const qc = useQueryClient();
  const providers = useNodeProviders(t.node_id);
  const availableProviders = useMemo(() => (providers.data ?? []).filter(usable), [providers.data]);
  const currentProvider = availableProviders.find((p) => p.id === t.provider);
  const currentModel = findModel(currentProvider?.models ?? [], t.model);
  const selectedModel = currentModel ? concreteModelId(currentModel) : t.model;
  const [draft, setDraft] = useState<{ provider: string; model: string; effort: string } | null>(null);

  useEffect(() => {
    setDraft(null);
  }, [t.id, t.provider, t.model, t.effort, t.blocked_reason, t.running]);

  const activeProvider = draft?.provider ?? t.provider;
  const activeModel = draft?.model ?? selectedModel;
  const activeEffort = draft ? draft.effort : t.effort;
  const selectedModelValue = useMemo(() => JSON.stringify([activeProvider, activeModel]), [activeProvider, activeModel]);
  const modelOptions = useMemo(() => availableProviders.flatMap((provider) => explicitModels(provider.models).map((model) => ({
    value: JSON.stringify([provider.id, concreteModelId(model)]),
    modelId: concreteModelId(model),
    label: model.name,
    provider: provider.id,
    icon: <ProviderIcon driver={provider.id} model={model.slug} />,
    model,
  }))), [availableProviders]);
  const pickerProviders: ModelProvider[] = useMemo(() => availableProviders.map((p) => ({
    id: p.id, name: p.name, disabled: false,
  })), [availableProviders]);
  const modelEffortsOf = useCallback((value: string) => {
    const option = modelOptions.find((model) => model.value === value);
    const efforts = option?.model.efforts;
    return option && efforts?.length ? { values: efforts, initial: modelEffort(option.provider, option.model) } : undefined;
  }, [modelOptions]);

  const resume = useResumeThread(t.id, {
    onSuccess: (updated, body) => {
      setDraft(null);
      if (body?.model) rememberModel(updated);
      qc.invalidateQueries({ queryKey: qk.thread(t.id) });
      qc.invalidateQueries({ queryKey: qk.threads() });
    },
  });

  const handleModelChange = useCallback((value: string, effort: string) => {
    const option = modelOptions.find((m) => m.value === value);
    if (!option) return;
    setDraft({ provider: option.provider, model: option.modelId, effort });
  }, [modelOptions]);

  const handleContinue = () => {
    if (draft) {
      resume.mutate({ provider: draft.provider, model: draft.model, effort: draft.effort });
    } else {
      resume.mutate({});
    }
  };

  if (t.blocked_reason !== "usage_limit" || t.running) return null;

  return (
    <div role="region" aria-label="Recuperación por límite de uso" className="mt-3 flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-warning-border bg-warning-subtle px-3.5 py-2.5 text-sm text-amber-950 dark:text-amber-200">
      <p className="min-w-0 flex-1 text-xs leading-relaxed">
        Hilo pausado por límite de uso. Elige otro modelo o reintenta con el actual y pulsa Continuar.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <ModelPicker
          models={modelOptions}
          providers={pickerProviders}
          selected={selectedModelValue}
          effort={activeEffort}
          modelId={draft ? draft.model : (t.reported_settings?.model ?? selectedModel)}
          reportedEffort={draft ? undefined : t.reported_settings?.effort}
          effortsOf={modelEffortsOf}
          onChange={handleModelChange}
        />
        <button
          type="button"
          disabled={resume.isPending}
          onClick={handleContinue}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-amber-900 px-3 text-xs font-medium text-white transition-colors hover:bg-amber-800 disabled:opacity-50 dark:bg-amber-500/20 dark:text-amber-200 dark:hover:bg-amber-500/30"
        >
          <Icon icon={ArrowClockwise} className={`size-3.5 ${resume.isPending ? "animate-spin" : ""}`} />
          Continuar
        </button>
      </div>
    </div>
  );
}
