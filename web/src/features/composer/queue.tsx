import { Lightning,PencilSimple,Trash } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect,useRef,useState } from "react";
import { type Attachment,type Message,type ThreadView } from "../../api/client";
import { qk } from "../../api/queries/keys";
import { useQueueAction } from "../../api/queries/threads";
import { HoverCard } from "../../components/tooltip";
import { Button,ErrorText } from "../../components/ui";
import { iconBtn } from "../chat/chat";
import { CodeRefCard } from "../chat/code-ref";
import { MessageParts } from "../chat/message-parts";
import type { DraftQuote } from "../chat/quote-selection";
import { agentNote } from "../chat/subagents";
import { splitAnswer } from "../chat/ask";
import { DictationField } from "./dictation-field";
import { useDictationInProgress } from "./local-dictation";

// Queue shows the messages waiting for the running turn as outlined bubbles,
// each with its actions underneath.
export function Queue({ t }: { t: ThreadView }) {
  const qc = useQueryClient();
  const act = useQueueAction(t.id, {
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.thread(t.id) }),
  });
  if (!t.queue.length) return null;
  const firstPaused = t.queue.findIndex((r) => r.paused);
  return (
    <section aria-label="Mensajes en cola" className="space-y-3 border-t border-dashed border-slate-300 pt-3 dark:border-border">
      {t.queue.map((r, i) => r.question_id ? <QueuedAnswer key={r.run_id} card={t.messages.find((m) => m.params?.request_id === r.question_id)} canRun={!t.running}
        onRun={() => act.mutate({ run: r.run_id, action: "steer" })}
        onCancel={() => act.mutate({ run: r.run_id, action: "cancel" })} /> : <QueuedRow key={r.run_id} text={r.text} files={r.files ?? []} canSteer={t.running}
        paused={Boolean(r.paused)} held={firstPaused >= 0 && i > firstPaused}
        onSteer={() => act.mutate({ run: r.run_id, action: "steer" })}
        onCancel={() => act.mutate({ run: r.run_id, action: "cancel" })}
        onPause={() => act.mutate({ run: r.run_id, action: "pause" })}
        onResume={() => act.mutate({ run: r.run_id, action: "resume" })}
        onEdit={(text) => act.mutate({ run: r.run_id, action: "edit", text })} />)}
      <ErrorText error={act.error} />
    </section>
  );
}

// QueuedAnswer is the answer to a question waiting its turn: it can be run
// when the thread is free or dropped, never edited or put ahead of a turn.
function QueuedAnswer({ card, canRun, onRun, onCancel }: { card?: Message; canRun: boolean; onRun: () => void; onCancel: () => void }) {
  return (
    <div className="msg-in flex flex-col items-end gap-1">
      <div className="w-fit max-w-[85%] rounded-2xl rounded-br-md border border-dashed border-slate-400 px-4 py-2.5 text-sm text-slate-700 dark:border-border-strong dark:text-text-secondary">
        <p className="text-xs opacity-70">Respuesta a una pregunta</p>
        <p className="whitespace-pre-wrap">{card?.tool?.questions?.map((q) => `${q.question} → ${(q.answer ?? []).map((a) => { const x = splitAnswer(a); return [x.text, ...x.files.map((f) => f.name)].filter(Boolean).join(", "); }).join(", ")}`).join("\n")}</p>
      </div>
      <div className="flex items-center gap-0.5">
        <button type="button" className={iconBtn} title="Mandar ya" disabled={!canRun} onClick={onRun}><Lightning /></button>
        <button type="button" className={iconBtn} title="Eliminar de la cola" onClick={onCancel}><Trash /></button>
      </div>
    </div>
  );
}

export function QueuedRow({ text, files, canSteer, paused, held, onSteer, onCancel, onPause, onResume, onEdit }: { text: string; files: Attachment[]; canSteer: boolean; paused?: boolean; held?: boolean; onSteer: () => void; onCancel: () => void; onPause?: () => void; onResume?: () => void; onEdit: (text: string) => void }) {
  // A result from another agent waits as its one-line summary.
  const note = agentNote({ id: "", role: "user", text, streaming: false, created_at: "" });
  const [draft, setDraft] = useState<string | null>(null);
  const dictating = useDictationInProgress();
  const editingRef = useRef(false);
  const resumeRef = useRef(onResume);
  editingRef.current = draft !== null;
  resumeRef.current = onResume;
  useEffect(() => () => {
    if (editingRef.current) resumeRef.current?.();
  }, []);
  const startEdit = () => {
    if (draft !== null) return;
    setDraft(text);
    onPause?.();
  };
  const cancelEdit = () => {
    setDraft(null);
    onResume?.();
  };
  const save = () => {
    if (dictating || draft === null) return;
    onEdit(draft);
    setDraft(null);
  };
  return (
    <div className="msg-in flex flex-col items-end gap-1">
      <div className="w-fit max-w-[85%] rounded-2xl rounded-br-md border border-dashed border-slate-400 px-4 py-2.5 text-slate-700 dark:border-border-strong dark:text-text-secondary">
        {(paused || held) && <p className="mb-1 text-xs opacity-70">{paused ? "En pausa (editando)" : "En pausa por edición anterior"}</p>}
        {draft === null ? <div className="flex flex-col text-sm">{note ? <span className="truncate">{note.state ? `Subagente «${note.title}» ${note.state}` : `Mensaje de «${note.title}»`}</span> : <MessageParts text={text} />}</div> : (
          <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); save(); }}>
            <DictationField autoFocus rows={2} aria-label="Editar mensaje en cola" value={draft} onValue={setDraft} onKeyDown={(e) => {
              if (e.key === "Escape") cancelEdit();
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); save(); }
            }} />
            <div className="flex items-center gap-2">
              <Button disabled={dictating}>Guardar</Button>
              <Button type="button" variant="ghost" onClick={cancelEdit}>Cancelar</Button>
            </div>
          </form>
        )}
        {files.length > 0 && <p className="mt-1 text-xs opacity-70">{files.map((f) => f.name).join(", ")}</p>}
      </div>
      <div className="flex items-center gap-0.5">
        <button type="button" className={iconBtn} title="Mandar ya: para el turno en curso y lo envía" disabled={!canSteer} onClick={onSteer}><Lightning /></button>
        <button type="button" className={iconBtn} title="Editar" onClick={startEdit}><PencilSimple /></button>
        <button type="button" className={iconBtn} title="Eliminar de la cola" onClick={onCancel}><Trash /></button>
      </div>
    </div>
  );
}

// useCodeTip shows a code reference of the message box in full when the
// pointer rests on it, after the same wait as a tooltip: the file and lines,
// the code as it is in the file, and the comment, each in its own part.
export function useCodeTip() {
  const [tip, setTip] = useState<{ el: HTMLElement; quote: DraftQuote } | null>(null);
  const wait = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(wait.current), []);
  const show = (el: HTMLElement, quote: DraftQuote) => { clearTimeout(wait.current); if (tip?.el === el) return; wait.current = setTimeout(() => setTip({ el, quote }), 700); };
  // Leaving the reference waits a moment, so the pointer can reach the card and scroll its code.
  const hide = () => { clearTimeout(wait.current); wait.current = setTimeout(() => setTip(null), 200); };
  const close = () => { clearTimeout(wait.current); setTip(null); };
  const keep = () => clearTimeout(wait.current);
  const code = tip?.quote.code;
  const card = tip && code && <HoverCard anchor={tip.el} interactive onPointerEnter={keep} onPointerLeave={hide}><CodeRefCard data={{ ...code, code: tip.quote.text, comment: tip.quote.reply }} /></HoverCard>;
  return { show, hide, close, card };
}

