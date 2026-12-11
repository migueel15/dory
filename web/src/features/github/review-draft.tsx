import { PencilSimple, Trash } from "@phosphor-icons/react";
import { createContext, useContext, useState, type ReactNode } from "react";
import type { GithubReviewCommentInput } from "../../api/types.gen";
import { Button, ErrorText, Modal } from "../../components/ui";
import { storage } from "../../lib/storage";

export type Note = GithubReviewCommentInput & { id: string; version: string; replacement?: string };
type Draft = { notes: Note[]; summary: string };
const empty: Draft = { notes: [], summary: "" };

export function reviewComment(note: Note): GithubReviewCommentInput {
  const { path, line, side, start_line, start_side, body, replacement } = note;
  const comment = { path, line, side, start_line, start_side, body };
  if (replacement === undefined) return comment;
  const fence = "`".repeat(Math.max(3, ...(replacement.match(/`+/g) ?? []).map((s) => s.length + 1)));
  return { ...comment, body: [body.trim(), fence + "suggestion\n" + replacement + "\n" + fence].filter(Boolean).join("\n\n") };
}

type ReviewState = Draft & {
  update: (patch: Partial<Draft>) => boolean;
  clear: () => void;
  error: string;
};
export const DraftContext = createContext<ReviewState | null>(null);

export function ReviewDraft({ name, children }: { name: string; children: ReactNode }) {
  const [draft, setDraft] = useState(() => storage.getJSON<Draft>(name, empty));
  const [error, setError] = useState("");
  const update = (patch: Partial<Draft>) => {
    const next = { ...draft, ...patch };
    if (!storage.setJSON(name, next)) {
      setError("No se pudo guardar el borrador en este dispositivo.");
      return false;
    }
    setDraft(next);
    setError("");
    return true;
  };
  const clear = () => { storage.remove(name); setDraft(empty); setError(""); };
  return <DraftContext.Provider value={{ ...draft, update, clear, error }}>{children}</DraftContext.Provider>;
}

const location = (n: Note) => n.path + ":" + (n.start_line ? n.start_line + "–" : "") + n.line;

export function SuggestChange({ note, original, close, saved }: { note: Note; original: string; close: () => void; saved: () => void }) {
  const draft = useContext(DraftContext)!;
  const [replacement, setReplacement] = useState(original);
  return (
    <Modal wide title="Sugerir cambio" onClose={close}>
      <p className="truncate font-mono text-xs text-slate-500 dark:text-muted">{location(note)}</p>
      <textarea autoFocus spellCheck={false} aria-label="Código propuesto" value={replacement} onChange={(e) => setReplacement(e.target.value)}
        rows={Math.min(14, Math.max(3, original.split("\n").length + 1))}
        className="block w-full rounded-md border border-slate-300 p-2 font-mono text-sm dark:border-border dark:bg-canvas" />
      {note.body && <p className="whitespace-pre-wrap text-sm">{note.body}</p>}
      <ErrorText error={draft.error || null} />
      <div className="flex justify-end gap-2">
        <Button variant="bare" onClick={close}>Cancelar</Button>
        <Button disabled={replacement === original} onClick={() => {
          if (draft.update({ notes: [...draft.notes, { ...note, replacement }] })) saved();
        }}>Añadir a revisión</Button>
      </div>
    </Modal>
  );
}

export function PendingNotes({ busy }: { busy: boolean }) {
  const draft = useContext(DraftContext)!;
  const [editing, setEditing] = useState("");
  const change = (note: Note) => draft.update({ notes: draft.notes.map((n) => n.id === note.id ? note : n) });
  return (
    <div className="max-h-[36vh] divide-y divide-slate-200 overflow-auto dark:divide-border">
      {draft.notes.map((n) => (
        <div key={n.id} className="space-y-1 py-2 text-sm">
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate font-mono text-xs" title={location(n)}>{location(n)}</span>
            <Button variant="bare" disabled={busy} className="px-2" aria-label="Editar comentario pendiente" onClick={() => setEditing(editing === n.id ? "" : n.id)}>
              {editing === n.id ? "Listo" : <PencilSimple />}
            </Button>
            <Button variant="bare" disabled={busy} className="px-2" aria-label="Quitar de la revisión" onClick={() => draft.update({ notes: draft.notes.filter((item) => item.id !== n.id) })}><Trash /></Button>
          </div>
          {editing === n.id ? <>
            <textarea disabled={busy} aria-label="Comentario pendiente" value={n.body} placeholder="Comentario" onChange={(e) => change({ ...n, body: e.target.value })} className="block w-full rounded border border-slate-300 p-2 dark:border-border dark:bg-canvas" />
            {n.replacement !== undefined && <textarea disabled={busy} spellCheck={false} aria-label="Código propuesto" value={n.replacement} onChange={(e) => change({ ...n, replacement: e.target.value })} className="block w-full rounded border border-slate-300 p-2 font-mono dark:border-border dark:bg-canvas" />}
          </> : <>
            {n.body && <p className="whitespace-pre-wrap break-words">{n.body}</p>}
            {n.replacement !== undefined && <pre className="overflow-auto rounded bg-green-50 p-2 text-xs dark:bg-green-950">{n.replacement || "Eliminar líneas"}</pre>}
          </>}
        </div>
      ))}
    </div>
  );
}
