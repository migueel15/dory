import { ArrowsClockwise } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { InstructionDoc, InstructionState, Instructions } from "../../api/instructions";
import { useNode, useMesh } from "../../api/queries/hooks";
import { useInstructionStates, useResolveInstruction } from "../../api/queries/instructions";
import { qk } from "../../api/queries/keys";
import { askConfirm } from "../../components/confirm";
import { Button, ErrorText, Modal, Notice, SettingGroup, StatusPill, iconButton, type Tone } from "../../components/ui";
import { composeInstructions, sameContent } from "./logic";

type NodeRef = { id: string; name: string; connected: boolean };

const STATUS: Record<InstructionState["status"], [string, Tone]> = {
  ok: ["instalado", "green"],
  conflict: ["conflicto", "red"],
  error: ["error", "red"],
  absent: ["no instalado", "slate"],
};

const KIND: Record<NonNullable<InstructionState["kind"]>, string> = {
  link: "el archivo es un enlace a otro sitio",
  foreign: "Dory no escribió este archivo",
  edited: "se editó a mano después de instalarlo",
};

const DOC_LABEL: Record<InstructionDoc, string> = { general: "Generales", code: "Código" };

// NodesPanel lists, for every node of the mesh, the file each provider has and
// whether it matches Dory. A conflict can be adopted into one document or
// replaced with Dory's copy.
export function NodesPanel({ docs }: { docs?: Instructions }) {
  const node = useNode();
  const mesh = useMesh();
  const providers = (node.data?.providers ?? []).filter((p) => p.id === (p.driver ?? p.id));
  const labels = Object.fromEntries(providers.map((p) => [p.id, p.driver_name || p.name]));
  const nodes: NodeRef[] = [
    ...(node.data ? [{ id: node.data.node.id, name: node.data.node.name, connected: true }] : []),
    ...(mesh.data?.peers ?? []).filter((p) => !p.revoked).map((p) => ({ id: p.id, name: p.name, connected: p.connected })),
  ];
  return (
    <div className="space-y-4">
      <ErrorText error={node.error ?? mesh.error} />
      {nodes.length === 0 ? (
        <Notice>No hay nodos disponibles.</Notice>
      ) : (
        <SettingGroup title="Instalación por nodo">
          {nodes.map((n) => (
            <NodeInstructions key={n.id} node={n} docs={docs} labels={labels} />
          ))}
        </SettingGroup>
      )}
    </div>
  );
}

function NodeInstructions({ node, docs, labels }: { node: NodeRef; docs?: Instructions; labels: Record<string, string> }) {
  const qc = useQueryClient();
  const states = useInstructionStates(node.id, { enabled: node.connected, refetchInterval: node.connected ? 10_000 : false });
  const [adopt, setAdopt] = useState<InstructionState>();
  const resolve = useResolveInstruction(node.id, {
    onSuccess: () => {
      setAdopt(undefined);
      void qc.invalidateQueries({ queryKey: qk.instructionStates(node.id) });
      void qc.invalidateQueries({ queryKey: qk.instructions() });
    },
  });
  const dory = composeInstructions(docs);
  const label = (harness: string) => labels[harness] ?? harness;
  const entries = states.data ?? [];

  return (
    <div className="space-y-2.5 px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium text-slate-900 dark:text-text">{node.name}</span>
          {node.connected ? <StatusPill tone="green">conectado</StatusPill> : <StatusPill tone="slate">desconectado</StatusPill>}
        </div>
        {node.connected && (
          <button
            type="button"
            title="Actualizar"
            aria-label={`Actualizar ${node.name}`}
            className={iconButton}
            onClick={() => void states.refetch()}
            disabled={states.isFetching}
          >
            <Icon icon={ArrowsClockwise} className={`size-4 ${states.isFetching ? "animate-spin" : ""}`} aria-hidden="true" />
          </button>
        )}
      </div>
      <ErrorText error={states.error ?? resolve.error} />
      {!node.connected ? (
        <p className="text-xs text-slate-500 dark:text-muted">Nodo desconectado.</p>
      ) : states.isPending ? (
        <p className="text-xs text-slate-500 dark:text-muted">Cargando…</p>
      ) : entries.length === 0 ? (
        <p className="text-xs text-slate-500 dark:text-muted">Sin proveedores instalados.</p>
      ) : (
        <ul className="space-y-2">
          {entries.map((state) => (
            <li key={`${state.harness}:${state.path}`} className="rounded-md border border-slate-200 p-2.5 dark:border-border">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium text-slate-900 dark:text-text">{label(state.harness)}</span>
                <StatusPill tone={STATUS[state.status][1]}>{STATUS[state.status][0]}</StatusPill>
                <span className="min-w-0 break-all font-mono text-xs text-slate-500 dark:text-muted">{state.path}</span>
              </div>
              {state.status === "conflict" && (
                <div className="mt-2 space-y-2 text-sm">
                  <p className="text-xs text-slate-600 dark:text-muted">{state.kind ? KIND[state.kind] : "El archivo no coincide con Dory"}.</p>
                  <details className="rounded-md border border-slate-200 dark:border-border">
                    <summary className="cursor-pointer px-2 py-1.5 text-xs font-medium text-slate-600 dark:text-text-secondary">Ver comparación</summary>
                    <div className="grid gap-2 border-t border-slate-200 p-2 dark:border-border sm:grid-cols-2">
                      <div>
                        <p className="mb-1 text-xs font-medium text-slate-600 dark:text-text-secondary">En el nodo</p>
                        <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded border border-slate-200 bg-slate-50 p-2 font-mono text-xs dark:border-border dark:bg-canvas dark:text-text">{state.node_content || "(vacío)"}</pre>
                      </div>
                      <div>
                        <p className="mb-1 text-xs font-medium text-slate-600 dark:text-text-secondary">En Dory</p>
                        <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded border border-slate-200 bg-slate-50 p-2 font-mono text-xs dark:border-border dark:bg-canvas dark:text-text">{dory || "(vacío)"}</pre>
                      </div>
                    </div>
                  </details>
                  {sameContent(state.node_content, dory) && (
                    <p className="text-xs text-slate-500 dark:text-muted">El texto coincide con Dory; el conflicto es del archivo (un enlace o un archivo que Dory no escribió).</p>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <Button className="sm:h-8" onClick={() => setAdopt(state)} disabled={resolve.isPending}>Adoptar…</Button>
                    <Button
                      variant="ghost"
                      className="sm:h-8"
                      disabled={resolve.isPending}
                      onClick={() =>
                        askConfirm(
                          dory ? "Se sustituye el archivo o el enlace del nodo por la copia de Dory. El contenido actual del nodo se pierde." : "Dory no tiene instrucciones: se retira el archivo o el enlace del nodo.",
                          "Restaurar",
                        ).then((ok) => ok && resolve.mutate({ harness: state.harness, action: "restore" }))
                      }
                    >
                      Restaurar
                    </Button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {adopt && (
        <AdoptDialog
          state={adopt}
          nodeName={node.name}
          pending={resolve.isPending}
          onPick={(doc) => resolve.mutate({ harness: adopt.harness, action: "adopt", doc })}
          onClose={() => setAdopt(undefined)}
        />
      )}
    </div>
  );
}

// AdoptDialog asks which document receives the content of the node's file.
// Adopting changes Dory, so the new copy reaches every node.
function AdoptDialog({ state, nodeName, pending, onPick, onClose }: { state: InstructionState; nodeName: string; pending: boolean; onPick: (doc: InstructionDoc) => void; onClose: () => void }) {
  return (
    <Modal title={`Adoptar el archivo de ${nodeName}`} onClose={onClose} wide>
      <div className="space-y-3 text-sm">
        <p className="text-slate-600 dark:text-muted">
          El contenido de <span className="break-all font-mono text-xs">{state.path}</span> sustituye al documento que elijas. Dory lo replicará en todos los nodos.
        </p>
        <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded border border-slate-200 bg-slate-50 p-2 font-mono text-xs dark:border-border dark:bg-canvas dark:text-text">{state.node_content || "(vacío)"}</pre>
        <div className="flex flex-wrap gap-2">
          {(["general", "code"] as const).map((doc) => (
            <Button key={doc} disabled={pending} onClick={() => onPick(doc)}>Adoptar en {DOC_LABEL[doc]}</Button>
          ))}
          <Button variant="ghost" onClick={onClose} disabled={pending}>Cancelar</Button>
        </div>
      </div>
    </Modal>
  );
}
