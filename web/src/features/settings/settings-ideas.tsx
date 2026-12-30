import { useQueryClient } from "@tanstack/react-query";
import type { TitleModel } from "../../api/types.gen";
import { qk } from "../../api/queries/keys";
import { useSetTitleModel,useTitleModel } from "../../api/queries/settings";
import { ErrorText, Select, SettingGroup, SettingRow } from "../../components/ui";
import { useProviders } from "../composer/launch-picker";

// IdeasSettings picks the provider and model that write the titles of the
// ideas saved in «Nueva idea». Without one, ideas keep their first sentence.
export function IdeasSettings() {
  const qc = useQueryClient();
  const providers = useProviders();
  const current = useTitleModel();
  // The choice shows at once; the server confirms it after.
  const save = useSetTitleModel({
    onMutate: async (next) => {
      await qc.cancelQueries({ queryKey: qk.titleModel() });
      const previous = qc.getQueryData<TitleModel>(qk.titleModel());
      qc.setQueryData<TitleModel>(qk.titleModel(), next);
      return { previous };
    },
    onError: (_error, _vars, context) => {
      const previous = (context as { previous?: TitleModel } | undefined)?.previous;
      if (previous) qc.setQueryData(qk.titleModel(), previous);
    },
    onSuccess: (data) => qc.setQueryData(qk.titleModel(), data),
  });
  const value = current.data?.provider ? `${current.data.provider}\t${current.data.model}` : "";
  const options = [{ value: "", label: "Sin títulos automáticos" },
    ...(providers.data ?? []).flatMap((p) => p.models.map((m) => ({ value: `${p.id}\t${m.slug}`, label: `${p.name} · ${m.name}` })))];
  if (value && !options.some((o) => o.value === value)) options.push({ value, label: `${current.data!.provider} · ${current.data!.model} (no disponible)` });
  return (
    <div className="space-y-2">
      <SettingGroup title="Títulos de las ideas">
        <SettingRow
          title="Modelo"
          help="Genera un título breve al guardar. La descripción conserva el texto completo."
        >
          <Select
            ariaLabel="Modelo para títulos de las ideas"
            className="w-full sm:w-64"
            value={value}
            disabled={current.isPending || save.isPending}
            onChange={(v) => {
              const [provider = "", model = ""] = v.split("\t");
              save.mutate({ provider, model });
            }}
            options={options}
          />
        </SettingRow>
      </SettingGroup>
      <ErrorText error={current.error ?? save.error} />
    </div>
  );
}
