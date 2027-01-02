import { FilePdf,FileText,Lightning,Pause,PencilSimple,Trash } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect,useRef,useState } from "react";
import { api,type Attachment,type Message,type ThreadView } from "../../api/client";
import { qk } from "../../api/queries/keys";
import { useQueueAction } from "../../api/queries/threads";
import { useFileMenu } from "../../components/file-menu";
import { HoverCard } from "../../components/tooltip";
import { ErrorText } from "../../components/ui";
import { iconBtn } from "../chat/chat";
import { CodeRefCard } from "../chat/code-ref";
import { MessageParts } from "../chat/message-parts";
import type { DraftQuote } from "../chat/quote-selection";
import { agentNote } from "../chat/subagents";
import { splitAnswer } from "../chat/ask";
import { isPdf, useOpenPdfAttachment } from "../artifacts/use-open-pdf";
import { useComposerFiles } from "./composer-files";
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
        onCancel={() => act.mutate({ run: r.run_id, action: "cancel" })} /> : <QueuedRow key={r.run_id} threadId={t.id} text={r.text} files={r.files ?? []} canSteer={t.running}
        paused={Boolean(r.paused)} held={firstPaused >= 0 && i > firstPaused}
        onSteer={() => act.mutate({ run: r.run_id, action: "steer" })}
        onCancel={() => act.mutate({ run: r.run_id, action: "cancel" })}
        onPause={() => act.mutate({ run: r.run_id, action: "pause" })}
        onResume={() => act.mutate({ run: r.run_id, action: "resume" })}
        onEdit={(text, files) => act.mutate({ run: r.run_id, action: "edit", text, files })} />)}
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
        <button type="button" className={iconBtn} title="Mandar ya" disabled={!canRun} onClick={onRun}><Icon icon={Lightning} /></button>
        <button type="button" className={iconBtn} title="Eliminar de la cola" onClick={onCancel}><Icon icon={Trash} /></button>
      </div>
    </div>
  );
}

function QueuedEditor({ threadId, initialText, initialFiles, onCancel, onSave }: { threadId: string; initialText: string; initialFiles: Attachment[]; onCancel: () => void; onSave: (text: string, files: string[]) => void }) {
  const [draft, setDraft] = useState(initialText);
  const dictating = useDictationInProgress();
  const openPdf = useOpenPdfAttachment(threadId);
  const attach = useComposerFiles((file) => api.upload(threadId, file), {
    openPdf,
    initial: initialFiles,
    previewUrl: (a) => api.attachmentUrl(threadId, a.id),
  });
  const readyFileIds = attach.files.flatMap((f) => (f.done ? [f.done.id] : []));
  const canSave = !dictating && !attach.uploading && (draft.trim().length > 0 || readyFileIds.length > 0);
  const save = () => {
    if (!canSave) return;
    onSave(draft, readyFileIds);
  };
  return (
    <div className="msg-in flex flex-col items-end">
      <form {...attach.formProps} onSubmit={(e) => { e.preventDefault(); save(); }}
        className="w-full max-w-[85%] overflow-hidden rounded-2xl rounded-br-md border border-slate-200 bg-white shadow-sm dark:border-border dark:bg-surface">
        <div className="flex items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3.5 py-1.5 text-xs text-slate-500 dark:border-border dark:bg-raised dark:text-muted">
          <span className="inline-flex items-center gap-1.5 font-medium">
            <Icon icon={Pause} className="size-3.5" />
            Cola en pausa · Editando
          </span>
          <span className="text-[11px] opacity-75">Esc para cancelar</span>
        </div>
        {attach.tray}
        <div className="px-2 py-1.5">
          <DictationField autoFocus rows={2} aria-label="Editar mensaje en cola" value={draft} onValue={setDraft}
            className="resize-none border-0 bg-transparent px-1.5 py-1 text-sm shadow-none focus:border-transparent focus:ring-0 focus:outline-none dark:border-transparent dark:bg-transparent"
            onKeyDown={(e) => {
              if (e.key === "Escape") onCancel();
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); save(); }
            }} />
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-slate-200 px-3 py-2 dark:border-border">
          <div className="flex items-center gap-1">
            {attach.attachButton}
          </div>
          <div className="flex items-center gap-1.5">
            <button type="button" onClick={onCancel}
              className="inline-flex h-7 items-center rounded-full px-3 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-raised">
              Cancelar
            </button>
            <button type="submit" disabled={!canSave}
              className="inline-flex h-7 items-center rounded-full bg-slate-900 px-3 text-xs font-medium text-white hover:bg-slate-700 disabled:opacity-50 dark:bg-accent dark:hover:bg-accent-hover">
              Guardar
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

export function QueuedRow({ threadId, text, files, canSteer, paused, held, onSteer, onCancel, onPause, onResume, onEdit }: { threadId: string; text: string; files: Attachment[]; canSteer: boolean; paused?: boolean; held?: boolean; onSteer: () => void; onCancel: () => void; onPause?: () => void; onResume?: () => void; onEdit: (text: string, files: string[]) => void }) {
  // A result from another agent waits as its one-line summary.
  const note = agentNote({ id: "", role: "user", text, streaming: false, created_at: "" });
  const [editing, setEditing] = useState(false);
  const menu = useFileMenu();
  const openPdf = useOpenPdfAttachment(threadId);
  const editingRef = useRef(false);
  const resumeRef = useRef(onResume);
  editingRef.current = editing;
  resumeRef.current = onResume;
  useEffect(() => () => {
    if (editingRef.current) resumeRef.current?.();
  }, []);
  const startEdit = () => {
    if (editing) return;
    setEditing(true);
    onPause?.();
  };
  const cancelEdit = () => {
    setEditing(false);
    onResume?.();
  };
  const save = (nextText: string, nextFiles: string[]) => {
    onEdit(nextText, nextFiles);
    setEditing(false);
  };
  if (editing) {
    return <QueuedEditor threadId={threadId} initialText={text} initialFiles={files} onCancel={cancelEdit} onSave={save} />;
  }
  return (
    <div className="msg-in flex flex-col items-end gap-1">
      <div className="w-fit max-w-[85%] rounded-2xl rounded-br-md border border-dashed border-slate-400 px-4 py-2.5 text-slate-700 dark:border-border-strong dark:text-text-secondary">
        {(paused || held) && (
          <p className="mb-1 inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 dark:text-muted">
            <Icon icon={Pause} className="size-3" />
            {paused ? "En pausa (editando)" : "En espera por edición anterior"}
          </p>
        )}
        <div className="flex flex-col text-sm">{note ? <span className="truncate">{note.state ? `Subagente «${note.title}» ${note.state}` : `Mensaje de «${note.title}»`}</span> : <MessageParts text={text} />}</div>
        {files.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {files.map((f) => {
              const url = api.attachmentUrl(threadId, f.id);
              return (
                <a key={f.id} href={url} target="_blank" rel="noreferrer" title={f.name} {...menu.props({ url, name: f.name, image: f.mime.startsWith("image/") })}
                  onClick={isPdf(f) ? (e) => { e.preventDefault(); openPdf(f); } : undefined}
                  className="group relative flex items-center gap-1.5 overflow-hidden rounded-lg border border-slate-200 bg-slate-50 text-xs text-slate-600 hover:border-slate-300 dark:border-border dark:bg-raised dark:text-text-secondary">
                  {f.mime.startsWith("image/") ? (
                    <img src={url} alt={f.name} className="size-10 shrink-0 object-cover" />
                  ) : (
                    <span className="inline-flex items-center gap-1 px-2 py-1.5">
                      <Icon icon={isPdf(f) ? FilePdf : FileText} className={`size-3.5 shrink-0 ${isPdf(f) ? "text-artifact-pdf" : "text-slate-400 dark:text-muted"}`} />
                      <span className="max-w-36 truncate">{f.name}</span>
                    </span>
                  )}
                </a>
              );
            })}
            {menu.node}
          </div>
        )}
      </div>
      <div className="flex items-center gap-0.5">
        <button type="button" className={iconBtn} title="Mandar ya: para el turno en curso y lo envía" disabled={!canSteer} onClick={onSteer}><Icon icon={Lightning} /></button>
        <button type="button" className={iconBtn} title="Editar" onClick={startEdit}><Icon icon={PencilSimple} /></button>
        <button type="button" className={iconBtn} title="Eliminar de la cola" onClick={onCancel}><Icon icon={Trash} /></button>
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

