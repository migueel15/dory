import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ApiError } from "../api/client";
import type { InstructionDoc, InstructionDocData, Instructions } from "../api/instructions";
import { useInstructions, useSaveInstruction } from "../api/queries/instructions";
import { qk } from "../api/queries/keys";
import { Button, Card, ErrorText, Notice, PageHeader } from "../components/ui";
import { DictationField } from "../features/composer/dictation-field";
import { useDictationInProgress } from "../features/composer/local-dictation";
import { instructionsDirty } from "../features/instructions/logic";
import { NodesPanel } from "../features/instructions/nodes";

const DOCS: { id: InstructionDoc; label: string; help: string }[] = [
  { id: "general", label: "Generales", help: "Se aplican a todos los hilos, también a los de chat." },
  { id: "code", label: "Código", help: "Se aplican solo a los hilos de código." },
];

// Instructions edits the two documents Dory keeps for its agents: the general
// ones, for every thread including chat, and the code ones, for code threads.
export function Instructions() {
  const docs = useInstructions();
  const [tab, setTab] = useState<InstructionDoc>("general");
  const doc = DOCS.find((d) => d.id === tab)!;
  return (
    <div className="space-y-3">
      <PageHeader title="Instrucciones" subtitle="Lo que Dory entrega a tus agentes en todos los nodos." />
      <ErrorText error={docs.error} />
      <Card>
        <div role="tablist" aria-label="Documento de instrucciones" className="inline-flex rounded-lg bg-slate-100 p-1 dark:bg-raised">
          {DOCS.map((d) => (
            <button
              key={d.id}
              type="button"
              role="tab"
              aria-selected={tab === d.id}
              onClick={() => setTab(d.id)}
              className={`relative z-10 min-h-11 rounded-md px-3 py-1.5 text-sm font-medium transition-colors sm:min-h-0 ${
                tab === d.id
                  ? "bg-white text-slate-900 shadow-sm dark:bg-canvas dark:text-white"
                  : "text-slate-500 hover:text-slate-900 dark:text-muted dark:hover:text-white"
              }`}
            >
              {d.label}
            </button>
          ))}
        </div>
        <p className="mt-2 text-sm text-slate-600 dark:text-muted">{doc.help}</p>
        {docs.isPending ? (
          <Notice loading />
        ) : docs.data ? (
          DOCS.map((d) => (
            <div key={d.id} className={tab === d.id ? undefined : "hidden"}>
              <DocEditor doc={d.id} data={docs.data[d.id]} />
            </div>
          ))
        ) : (
          <Notice>No se pudieron cargar las instrucciones.</Notice>
        )}
      </Card>
      <NodesPanel docs={docs.data} />
    </div>
  );
}

// DocEditor saves one document against the version it read. A stale version
// never overwrites: the screen asks to reload instead.
function DocEditor({ doc, data }: { doc: InstructionDoc; data: InstructionDocData }) {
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
    <div className="mt-3 space-y-3">
      <DictationField
        label={`Instrucciones ${doc === "general" ? "generales" : "de código"} (Markdown)`}
        value={body}
        onValue={setBody}
        rows={18}
        className="min-h-[22rem] resize-y border-slate-200 font-mono !text-xs dark:border-border dark:bg-canvas"
      />
      {stale && (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
          <span className="min-w-0 flex-1">Otra persona o agente cambió estas instrucciones. No se han guardado las tuyas: copia lo que quieras conservar y recarga para ver la última versión.</span>
          <Button onClick={reload}>Recargar</Button>
        </div>
      )}
      {save.error && !stale && <ErrorText error={save.error} />}
      <div className="flex flex-wrap items-center gap-2 border-t border-slate-200 pt-3 dark:border-border">
        <span className="text-xs text-slate-500 dark:text-muted">
          v{data.version}
          {updated && ` · guardadas el ${updated}`}
        </span>
        <span aria-live="polite" className={`text-xs ${dirty ? "text-amber-700 dark:text-amber-300" : "text-slate-400 dark:text-muted"}`}>
          {dirty ? "Sin guardar" : "Guardado"}
        </span>
        <div className="ml-auto flex items-center gap-2">
          <Button onClick={() => save.mutate({ body_md: body, version: data.version })} disabled={!dirty || save.isPending || dictating}>
            {save.isPending ? "Guardando…" : "Guardar"}
          </Button>
        </div>
      </div>
      <p className="text-xs text-slate-500 dark:text-muted">
        Dory replica estas instrucciones en Claude Code, Codex, OpenCode y Antigravity en cada nodo. Los hilos de chat solo reciben las Generales.
      </p>
    </div>
  );
}
