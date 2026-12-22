import { Question as QuestionIcon } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import type { Message } from "../../api/types.gen.js";
import { AnsweredQuestions } from "./question-card";
import { asyncState } from "./ask";

const stateLabel: Record<string, string> = {
  open: "Pendiente",
  dispatching: "Enviando",
  queued: "En cola",
  delivered: "Entregada",
  failed: "No se pudo enviar",
  uncertain: "Entrega sin confirmar",
  cancelled: "Cancelada",
  history: "Del historial",
};

// AsyncQuestionCard is a question the agent did not stop for. The chat shows
// it read-only, with the state of its answer; the composer answers it.
export function AsyncQuestionCard({ m, threadId }: { m: Message; threadId: string }) {
  const { state } = asyncState(m);
  return (
    <div data-message className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-sm dark:border-border dark:bg-surface">
      <div className="mb-2 flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-muted">
        <Icon icon={QuestionIcon} className="size-4" />Pregunta del agente
        <span className="ml-auto" role="status">{stateLabel[state]}</span>
      </div>
      <AnsweredQuestions questions={m.tool?.questions ?? []} threadId={threadId} />
    </div>
  );
}
