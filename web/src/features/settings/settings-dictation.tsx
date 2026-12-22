import { useSyncExternalStore } from "react";
import { Check,DownloadSimple } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { useQueryClient } from "@tanstack/react-query";
import {
  useCancelSpeechModel,
  useDownloadSpeechModel,
  useRemoveSpeechModel,
  useRepairSpeechModel,
  useVerifySpeechModel,
} from "../../api/queries/dictation";
import { Button,ErrorText } from "../../components/ui";
import { getTranscriptStyle,selectedSpeechModel,setTranscriptStyle,speechKey,subscribe,useSpeechModels,type TranscriptStyle } from "../composer/speech-models";
import { catalogSupportsManagement,dictationDestination,formatDownloadProgress } from "../composer/speech-selection";
import { DictationHistory } from "./dictation-history";
import { useNodes } from "../composer/launch-picker";
import { normalizeInput } from "./input-normalize";
import { ValueDiff } from "./input-settings";
import { useNodeSettings,type SectionProps } from "./settings-node";

const oldNodeHint = "Actualiza este nodo para cancelar, verificar, reparar o eliminar modelos.";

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
  const destination = dictationDestination(node, nodes, { remoteServer: active?.origin === "remote" });
  const canManage = catalogSupportsManagement(catalog.data);
  const style = useSyncExternalStore(subscribe, getTranscriptStyle);
  const nameOf = (id?: string) => id ? catalog.data?.models.find((model) => model.id === id)?.name ?? id : "sin elegir";
  const onCatalog = { onSuccess: (data: typeof catalog.data) => { if (data) qc.setQueryData(speechKey, data); } };
  const download = useDownloadSpeechModel(onCatalog);
  const cancel = useCancelSpeechModel(onCatalog);
  const verify = useVerifySpeechModel(onCatalog);
  const repair = useRepairSpeechModel(onCatalog);
  const remove = useRemoveSpeechModel(onCatalog);
  const actionError = catalog.error ?? download.error ?? cancel.error ?? verify.error ?? repair.error ?? remove.error ?? settings.error;
  const busyFor = (id: string) =>
    (download.isPending && download.variables === id) ||
    (cancel.isPending && cancel.variables === id) ||
    (verify.isPending && verify.variables === id) ||
    (repair.isPending && repair.variables === id) ||
    (remove.isPending && remove.variables === id);
  return (
    <div className="space-y-6">
      <section aria-labelledby="dictation-title" className="space-y-3">
        <div className="flex items-center gap-2"><h2 id="dictation-title" className="text-lg font-semibold">Dictado</h2><ValueDiff items={settings.values(["input", "dictation", "model"]).map((v) => ({ label: v.label, text: nameOf(v.value) }))} /></div>
        <p className="text-sm text-slate-600 dark:text-muted"><strong>{destination}</strong>. {active?.origin === "remote" ? "El audio se envía al servidor remoto configurado para este modelo." : node === "local" ? "Descarga un modelo y elige cuál usar en el cuadro de mensaje." : "El audio se procesa en el nodo destino y el modelo se elige explícitamente en el cuadro de mensaje."}</p>
        {node !== "all" && node !== "local" && <p role="status" className="text-sm text-slate-500 dark:text-muted">La lista de modelos y las descargas corresponden a este dispositivo.</p>}
        <p className="text-sm text-slate-500 dark:text-muted">Configura el atajo de dictado en Ajustes → Atajos.</p>
        {unavailable && <p role="alert" className="text-sm text-amber-700 dark:text-amber-400">El modelo «{nameOf(chosen)}» no está instalado en este nodo. Descárgalo o elige otro modelo; no se usará otro en su lugar.</p>}
        {catalog.data && !catalog.data.runtime && <p role="status" className="text-sm text-amber-700 dark:text-amber-400">NeMo-Speech no está disponible en este nodo.</p>}
        {catalog.isPending && <p className="text-sm text-slate-500 dark:text-muted">Cargando modelos…</p>}
        <ErrorText error={actionError} />
        <ul aria-label="Modelos de dictado" className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white dark:divide-border dark:border-border dark:bg-surface">
          {catalog.data?.models.map((model) => {
            const busy = busyFor(model.id);
            const isRemote = model.origin === "remote";
            const isCorrupt = model.weights === "corrupt";
            return (
              <li key={model.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div>
                  <h3 className="text-sm font-medium">{model.name}</h3>
                  <p className="text-xs text-slate-500 dark:text-muted">
                    {model.streaming ? "Vista previa en directo" : "Transcribe al terminar"} · {Math.round(model.bytes / 2 ** 20)} MiB
                    {isRemote ? " · Servidor remoto" : ""}
                    {model.status === "downloading" ? ` · ${formatDownloadProgress(model)}` : ""}
                  </p>
                  {model.error && <p role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">{model.error}</p>}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {model.status === "installed" ? (
                    <>
                      {active?.id === model.id ? <span className="inline-flex items-center gap-1.5 px-2 text-sm"><Icon icon={Check} className="size-4" />En uso</span> :
                        <Button type="button" variant="ghost" disabled={!catalog.data?.runtime || !settings.loaded || settings.pending} onClick={() => settings.setPath(["input", "dictation", "model"], model.id)}>Usar modelo</Button>}
                      {!isRemote && (
                        <>
                          <Button type="button" variant="ghost" disabled={!canManage || busy} title={!canManage ? oldNodeHint : undefined} onClick={() => verify.mutate(model.id)}>Verificar</Button>
                          <Button type="button" variant="ghost" disabled={!canManage || busy} title={!canManage ? oldNodeHint : undefined} onClick={() => remove.mutate(model.id)}>Eliminar</Button>
                        </>
                      )}
                    </>
                  ) : model.status === "downloading" ? (
                    <>
                      <span className="px-2 text-xs text-slate-500 dark:text-muted">{formatDownloadProgress(model)}</span>
                      <Button type="button" variant="ghost" disabled={!canManage || busy} title={!canManage ? oldNodeHint : undefined} onClick={() => cancel.mutate(model.id)}>Cancelar</Button>
                    </>
                  ) : isCorrupt || model.status === "failed" ? (
                    <Button type="button" variant="ghost" disabled={busy}
                      onClick={() => (canManage ? repair.mutate(model.id) : download.mutate(model.id))}>
                      <Icon icon={DownloadSimple} className="mr-1.5 size-4" />
                      {canManage ? "Reparar" : "Reintentar"}
                    </Button>
                  ) : (
                    <Button type="button" variant="ghost" disabled={busy}
                      onClick={() => download.mutate(model.id)}>
                      <Icon icon={DownloadSimple} className="mr-1.5 size-4" />
                      Descargar
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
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
      <DictationHistory />
    </div>
  );
}
