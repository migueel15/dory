import { useEffect, useState, useSyncExternalStore } from "react";
import { Check, CircleNotch, DownloadSimple, ShieldCheck, Trash, X } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { useQueryClient } from "@tanstack/react-query";
import {
  useCancelSpeechModel,
  useDownloadSpeechModel,
  useRemoveSpeechModel,
  useRepairSpeechModel,
  useVerifySpeechModel,
  type SpeechModel,
} from "../../api/queries/dictation";
import { Button, ErrorText, iconButton, Notice, Segmented, SettingGroup, SettingRow, StatusPill } from "../../components/ui";
import { getTranscriptStyle, selectedSpeechModel, setTranscriptStyle, speechKey, subscribe, useSpeechModels, type TranscriptStyle } from "../composer/speech-models";
import { catalogSupportsManagement, dictationDestination } from "../composer/speech-selection";
import { DictationHistory } from "./dictation-history";
import { useNodes } from "../composer/launch-picker";
import { normalizeInput } from "./input-normalize";
import { ValueDiff } from "./input-settings";
import { useNodeSettings, type SectionProps } from "./settings-node";

const oldNodeHint = "Actualiza este nodo para cancelar, verificar, reparar o eliminar modelos.";

const TRANSCRIPT_STYLES: readonly (readonly [TranscriptStyle, string])[] = [
  ["clean", "Limpio"],
  ["verbatim", "Literal"],
];

function downloadPercent(model: SpeechModel): number | null {
  if (model.percent !== undefined) return Math.min(100, Math.max(0, model.percent));
  if (model.total && model.total > 0) return Math.min(100, Math.round(((model.downloaded ?? 0) * 100) / model.total));
  return null;
}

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
  const [verifiedId, setVerifiedId] = useState<string | null>(null);
  useEffect(() => {
    if (!verifiedId) return;
    const t = setTimeout(() => setVerifiedId(null), 3000);
    return () => clearTimeout(t);
  }, [verifiedId]);

  const nameOf = (id?: string) => id ? catalog.data?.models.find((model) => model.id === id)?.name ?? id : "sin elegir";
  const onCatalog = { onSuccess: (data: typeof catalog.data) => { if (data) qc.setQueryData(speechKey, data); } };
  const download = useDownloadSpeechModel(onCatalog);
  const cancel = useCancelSpeechModel(onCatalog);
  const verify = useVerifySpeechModel({
    onSuccess: (data, id) => {
      if (data) qc.setQueryData(speechKey, data);
      const updated = data?.models.find((m) => m.id === id);
      if (updated?.status === "installed" && updated.weights !== "corrupt") setVerifiedId(id);
    },
  });
  const repair = useRepairSpeechModel(onCatalog);
  const remove = useRemoveSpeechModel({
    onSuccess: (data, id) => {
      if (data) qc.setQueryData(speechKey, data);
      if (chosen === id) settings.setPath(["input", "dictation", "model"], "");
    },
  });
  const actionError = catalog.error ?? download.error ?? cancel.error ?? verify.error ?? repair.error ?? remove.error ?? settings.error;
  const busyFor = (id: string) =>
    (download.isPending && download.variables === id) ||
    (cancel.isPending && cancel.variables === id) ||
    (verify.isPending && verify.variables === id) ||
    (repair.isPending && repair.variables === id) ||
    (remove.isPending && remove.variables === id);

  const models = catalog.data?.models ?? [];
  const modelDiff = (
    <div className="flex items-center gap-2">
      <ValueDiff items={settings.values(["input", "dictation", "model"]).map((v) => ({ label: v.label, text: nameOf(v.value) }))} />
      <span className="text-xs text-slate-500 dark:text-muted">{destination}</span>
    </div>
  );

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        {catalog.isPending ? (
          <section className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-slate-900 dark:text-text">Modelos</h2>
              {modelDiff}
            </div>
            <Notice loading />
          </section>
        ) : models.length === 0 ? (
          <section className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-slate-900 dark:text-text">Modelos</h2>
              {modelDiff}
            </div>
            <Notice>No hay modelos disponibles.</Notice>
          </section>
        ) : (
          <SettingGroup title="Modelos" action={modelDiff}>
            {models.map((model) => {
              const busy = busyFor(model.id);
              const verifying = verify.isPending && verify.variables === model.id;
              const verified = verifiedId === model.id;
              const isRemote = model.origin === "remote";
              const isCorrupt = model.weights === "corrupt";
              const isActive = active?.id === model.id;
              const isDownloading = model.status === "downloading";
              const pct = isDownloading ? downloadPercent(model) : null;
              const haveMiB = Math.round((model.downloaded ?? 0) / 2 ** 20);
              const totalMiB = Math.round((model.total || model.bytes) / 2 ** 20);

              return (
                <SettingRow
                  key={model.id}
                  title={model.name}
                  help={
                    <>
                      {model.streaming ? "Vista previa en directo" : "Transcribe al terminar"}
                      {!isDownloading && ` · ${Math.round(model.bytes / 2 ** 20)} MiB`}
                      {isRemote && " · Remoto"}
                      {verified && <span role="status" className="ml-1.5 font-medium text-success-text">· Archivos íntegros</span>}
                      {model.error && <span role="alert" className="mt-0.5 block text-danger-text">{model.error}</span>}
                    </>
                  }
                >
                  {model.status === "installed" ? (
                    <>
                      {isActive ? (
                        <StatusPill tone="green">En uso</StatusPill>
                      ) : (
                        <Button
                          type="button"
                          variant="ghost"
                          className="sm:h-8"
                          disabled={!catalog.data?.runtime || !settings.loaded || settings.pending}
                          onClick={() => settings.setPath(["input", "dictation", "model"], model.id)}
                        >
                          Usar
                        </Button>
                      )}
                      {!isRemote && (
                        <>
                          <button
                            type="button"
                            className={iconButton}
                            disabled={!canManage || busy}
                            title={canManage ? "Comprobar integridad de los archivos" : oldNodeHint}
                            aria-label={`Verificar ${model.name}`}
                            onClick={() => verify.mutate(model.id)}
                          >
                            {verifying ? (
                              <Icon icon={CircleNotch} className="size-4 animate-spin" aria-hidden="true" />
                            ) : verified ? (
                              <Icon icon={Check} className="size-4 text-success-text" aria-hidden="true" />
                            ) : (
                              <Icon icon={ShieldCheck} className="size-4" aria-hidden="true" />
                            )}
                          </button>
                          <button
                            type="button"
                            className={iconButton}
                            disabled={!canManage || busy}
                            title={canManage ? "Eliminar modelo" : oldNodeHint}
                            aria-label={`Eliminar ${model.name}`}
                            onClick={() => remove.mutate(model.id)}
                          >
                            <Icon icon={Trash} className="size-4" aria-hidden="true" />
                          </button>
                        </>
                      )}
                    </>
                  ) : isDownloading ? (
                    <div className="flex w-full items-center gap-2.5 sm:w-auto">
                      <div className="flex min-w-0 flex-1 flex-col gap-1 sm:w-44 sm:flex-none">
                        <div className="flex items-center justify-between gap-2 font-mono text-xs tabular-nums text-slate-500 dark:text-muted">
                          <span>{pct !== null ? `${pct}%` : "Descargando…"}</span>
                          {totalMiB > 0 && <span>{haveMiB} / {totalMiB} MiB</span>}
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-raised" role="progressbar" aria-valuenow={pct ?? undefined} aria-valuemin={0} aria-valuemax={100} aria-label={`Descargando ${model.name}`}>
                          <div className={`h-full rounded-full bg-accent transition-[width] duration-200 ${pct === null ? "w-1/3 animate-pulse" : ""}`} style={pct !== null ? { width: `${pct}%` } : undefined} />
                        </div>
                      </div>
                      <button
                        type="button"
                        className={iconButton}
                        disabled={!canManage || busy}
                        title={canManage ? "Cancelar descarga" : oldNodeHint}
                        aria-label={`Cancelar descarga de ${model.name}`}
                        onClick={() => cancel.mutate(model.id)}
                      >
                        <Icon icon={X} className="size-4" aria-hidden="true" />
                      </button>
                    </div>
                  ) : isCorrupt || model.status === "failed" ? (
                    <Button
                      type="button"
                      variant="ghost"
                      className="sm:h-8"
                      disabled={busy}
                      onClick={() => (canManage ? repair.mutate(model.id) : download.mutate(model.id))}
                    >
                      <Icon icon={DownloadSimple} className="size-4" aria-hidden="true" />
                      {canManage ? "Reparar" : "Reintentar"}
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="ghost"
                      className="sm:h-8"
                      disabled={busy}
                      onClick={() => download.mutate(model.id)}
                    >
                      <Icon icon={DownloadSimple} className="size-4" aria-hidden="true" />
                      Descargar
                    </Button>
                  )}
                </SettingRow>
              );
            })}
          </SettingGroup>
        )}

        {unavailable && (
          <p role="alert" className="text-xs text-warning-text">
            «{nameOf(chosen)}» no está instalado en este nodo. Descárgalo o elige otro.
          </p>
        )}
        {catalog.data && !catalog.data.runtime && (
          <p role="status" className="text-xs text-warning-text">
            NeMo-Speech no está disponible en este nodo.
          </p>
        )}
        {node !== "all" && node !== "local" && (
          <p role="status" className="text-xs text-slate-500 dark:text-muted">
            Los modelos y descargas corresponden a este dispositivo.
          </p>
        )}
        <ErrorText error={actionError} />
      </div>

      {active?.styles && (
        <SettingGroup title="Transcripción">
          <SettingRow title="Estilo" help="Limpio quita muletillas; literal conserva todo.">
            <Segmented
              label="Estilo de transcripción"
              value={style}
              options={TRANSCRIPT_STYLES}
              onChange={setTranscriptStyle}
            />
          </SettingRow>
        </SettingGroup>
      )}

      <DictationHistory />

      <p className="text-xs text-slate-500 dark:text-muted">
        El atajo de dictado se configura en Atajos.
      </p>
    </div>
  );
}
