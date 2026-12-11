import { useSyncExternalStore } from "react";
import { Check,DownloadSimple } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { useDownloadSpeechModel } from "../../api/queries/dictation";
import { Button,ErrorText } from "../../components/ui";
import { getTranscriptStyle,selectedSpeechModel,setTranscriptStyle,speechKey,subscribe,useSpeechModels,type TranscriptStyle } from "../composer/speech-models";
import { dictationDestination } from "../composer/speech-selection";
import { useNodes } from "../composer/launch-picker";
import { normalizeInput } from "./input-normalize";
import { ValueDiff } from "./input-settings";
import { useNodeSettings,type SectionProps } from "./settings-node";

// DictationSettings is the Dictado section of the settings: which speech model
// each node uses. The models are downloaded on this node, whose list is shown.
export function DictationSettings({ node }: SectionProps) {
  const settings = useNodeSettings(node);
  const qc = useQueryClient();
  const catalog = useSpeechModels();
  const nodes = useNodes();
  const input = normalizeInput(settings.get("input"));
  const chosen = input.dictation.model;
  const active = selectedSpeechModel(catalog.data, chosen);
  // A chosen model that is not installed is reported instead of replaced.
  const unavailable = !!chosen && !!catalog.data?.runtime && !active;
  const destination = dictationDestination(node, nodes);
  const style = useSyncExternalStore(subscribe, getTranscriptStyle);
  const nameOf = (id?: string) => id ? catalog.data?.models.find((model) => model.id === id)?.name ?? id : "sin elegir";
  const download = useDownloadSpeechModel({ onSuccess: (data) => qc.setQueryData(speechKey, data) });
  return (
    <div className="space-y-6">
      <section aria-labelledby="dictation-title" className="space-y-3">
        <div className="flex items-center gap-2"><h2 id="dictation-title" className="text-lg font-semibold">Dictado</h2><ValueDiff items={settings.values(["input", "dictation", "model"]).map((v) => ({ label: v.label, text: nameOf(v.value) }))} /></div>
        <p className="text-sm text-slate-600 dark:text-muted"><strong>{destination}</strong>. {node === "local" ? "Descarga un modelo y elige cuál usar en el cuadro de mensaje." : "El audio se procesa en el nodo destino y el modelo se elige explícitamente en el cuadro de mensaje."}</p>
        {node !== "all" && node !== "local" && <p role="status" className="text-sm text-slate-500 dark:text-muted">La lista de modelos y las descargas corresponden a este dispositivo.</p>}
        <p className="text-sm text-slate-500 dark:text-muted">Configura el atajo de dictado en Ajustes → Atajos.</p>
        {unavailable && <p role="alert" className="text-sm text-amber-700 dark:text-amber-400">El modelo «{nameOf(chosen)}» no está instalado en este nodo. Descárgalo o elige otro modelo; no se usará otro en su lugar.</p>}
        {catalog.data && !catalog.data.runtime && <p role="status" className="text-sm text-amber-700 dark:text-amber-400">NeMo-Speech no está disponible en este nodo.</p>}
        {catalog.isPending && <p className="text-sm text-slate-500 dark:text-muted">Cargando modelos…</p>}
        <ErrorText error={catalog.error ?? download.error ?? settings.error} />
        <ul aria-label="Modelos de dictado" className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white dark:divide-border dark:border-border dark:bg-surface">
          {catalog.data?.models.map((model) => (
            <li key={model.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div>
                <h3 className="text-sm font-medium">{model.name}</h3>
                <p className="text-xs text-slate-500 dark:text-muted">
                  {model.streaming ? "Vista previa en directo" : "Transcribe al terminar"} · {Math.round(model.bytes / 2 ** 20)} MiB
                </p>
                {model.error && <p role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">{model.error}</p>}
              </div>
              {model.status === "installed" ? (
                active?.id === model.id ? <span className="inline-flex items-center gap-1.5 text-sm"><Check weight="thin" className="size-4" />En uso</span> :
                  <Button type="button" variant="ghost" disabled={!catalog.data?.runtime || !settings.loaded || settings.pending} onClick={() => settings.setPath(["input", "dictation", "model"], model.id)}>Usar modelo</Button>
              ) : (
                <Button type="button" variant="ghost" disabled={model.status === "downloading" || (download.isPending && download.variables === model.id)}
                  onClick={() => download.mutate(model.id)}>
                  <DownloadSimple weight="thin" className="mr-1.5 size-4" />
                  {model.status === "downloading" ? "Descargando…" : model.status === "failed" ? "Reintentar" : "Descargar"}
                </Button>
              )}
            </li>
          ))}
        </ul>
        {active?.styles && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 dark:border-border dark:bg-surface">
            <div>
              <h3 className="text-sm font-medium">Estilo de transcripción</h3>
              <p className="text-xs text-slate-500 dark:text-muted">Limpio elimina muletillas y repeticiones; literal conserva todo lo dicho.</p>
            </div>
            <div className="flex items-center gap-1.5" role="group" aria-label="Estilo de transcripción">
              {(["clean", "verbatim"] as TranscriptStyle[]).map((option) => (
                <Button
                  key={option}
                  type="button"
                  variant={style === option ? "default" : "ghost"}
                  onClick={() => setTranscriptStyle(option)}
                >
                  {option === "clean" ? "Limpio (clean)" : "Literal (verbatim)"}
                </Button>
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
