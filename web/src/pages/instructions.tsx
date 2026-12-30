import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ApiError } from "../api/client";
import type { InstructionDoc, InstructionDocData, Instructions } from "../api/instructions";
import { useInstructions, useSaveInstruction } from "../api/queries/instructions";
import { qk } from "../api/queries/keys";
import { Button, ErrorText, Notice, Segmented, SettingGroup, StatusPill } from "../components/ui";
import { DictationField } from "../features/composer/dictation-field";
import { useDictationInProgress } from "../features/composer/local-dictation";
import { instructionsDirty } from "../features/instructions/logic";
import { NodesPanel } from "../features/instructions/nodes";

const DOCS: { id: InstructionDoc; label: string; help: string }[] = [
  { id: "general", label: "Generales", help: "Para todos los hilos, incluido el chat." },
  { id: "code", label: "Código", help: "Solo para hilos de código." },
];

// Instructions edits the two documents Dory keeps for its agents: the general
// ones, for every thread including chat, and the code ones, for code threads.
export function Instructions() {
  const docs = useInstructions();
  const [tab, setTab] = useState<InstructionDoc>("general");
  return (
    <div className="space-y-6">
      <ErrorText error={docs.error} />
      <SettingGroup
        title="Documentos"
        action={
          <Segmented
            label="Documento de instrucciones"
            value={tab}
            onChange={setTab}
            options={DOCS.map((d) => [d.id, d.label] as const)}
          />
        }
      >
        {docs.isPending ? (
          <div className="p-4">
            <Notice loading />
          </div>
        ) : docs.data ? (
          DOCS.map((d) => (
            <div key={d.id} className={tab === d.id ? undefined : "hidden"}>
              <DocEditor doc={d.id} help={d.help} data={docs.data[d.id]} />
            </div>
          ))
        ) : (
          <div className="p-4">
            <Notice>No se pudieron cargar las instrucciones.</Notice>
          </div>
        )}
      </SettingGroup>
      <NodesPanel docs={docs.data} />
    </div>
  );
}

// DocEditor saves one document against the version it read. A stale version
// never overwrites: the screen asks to reload instead.
function DocEditor({ doc, help, data }: { doc: InstructionDoc; help: string; data: InstructionDocData }) {
  const qc = useQueryClient();
  const dictating = useDictationInProgress();
  const [body, setBody] = useState(data.body_md);
  const dirty = instructionsDirty(body, data.body_md);
  // Keep the user's unsaved text when a refetch brings the stored one.
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const forceReload = useRef(false);
  // A reload or a save brings a new stored text: show it, unless the user is
  // writing (then their text stays until they choose to reload).
  useEffect(() => {
    if (dirtyRef.current && !forceReload.current) return;
    forceReload.current = false;
    setBody(data.body_md);
  }, [data.body_md, data.version]);
  const save = useSaveInstruction(doc, {
    onSuccess: (next) => qc.setQueryData(qk.instructions(), (cur: Instructions | undefined) => (cur ? { ...cur, [doc]: next } : cur)),
  });
  const stale = save.error instanceof ApiError && save.error.status === 409;
  const reload = () => {
    forceReload.current = true;
    save.reset();
    void qc.invalidateQueries({ queryKey: qk.instructions() });
  };
  const updated = data.updated_at ? new Date(data.updated_at).toLocaleString("es-ES") : "";
  return (
    <div className="space-y-3 px-4 py-3">
      <p className="text-xs text-slate-500 dark:text-muted">{help}</p>
      <DictationField
        aria-label={`Instrucciones ${doc === "general" ? "generales" : "de código"} (Markdown)`}
        value={body}
        onValue={setBody}
        rows={16}
        className="min-h-[20rem] resize-y border-slate-200 font-mono !text-xs dark:border-border dark:bg-canvas"
      />
      {stale && (
        <div role="alert" className="flex flex-col gap-2 rounded-md border border-warning-border bg-warning-subtle px-3 py-2 text-xs text-warning-text sm:flex-row sm:items-center">
          <span className="min-w-0 flex-1">Otra persona o agente cambió este documento. Copia tus cambios y recarga.</span>
          <Button variant="ghost" className="w-full shrink-0 sm:h-8 sm:w-auto" onClick={reload}>Recargar</Button>
        </div>
      )}
      {save.error && !stale && <ErrorText error={save.error} />}
      <div className="flex flex-col gap-3 border-t border-slate-200 pt-3 dark:border-border sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-muted">
          <span className="tabular-nums">
            v{data.version}
            {updated && ` · ${updated}`}
          </span>
          <span aria-live="polite">
            <StatusPill tone={dirty ? "amber" : "slate"}>{dirty ? "Sin guardar" : "Guardado"}</StatusPill>
          </span>
        </div>
        <Button
          className="w-full shrink-0 sm:h-8 sm:w-auto"
          onClick={() => save.mutate({ body_md: body, version: data.version })}
          disabled={!dirty || save.isPending || dictating}
        >
          {save.isPending ? "Guardando…" : "Guardar"}
        </Button>
      </div>
    </div>
  );
}
