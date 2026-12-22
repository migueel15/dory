import { Check, FileText, PencilSimple, Trash } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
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
  const files = [...new Set(draft.notes.map((n) => n.path))];
  const field = "block w-full resize-none rounded border border-slate-300 bg-transparent px-2 py-1 text-sm dark:border-border";
  const icon = "grid size-6 place-items-center rounded text-slate-400 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40 dark:text-muted dark:hover:bg-raised dark:hover:text-white";
  return (
    <div className="max-h-[45vh] space-y-2 overflow-auto pb-1">
      {files.map((path) => {
        const slash = path.lastIndexOf("/");
        return (
          <section key={path} className="overflow-hidden rounded-md border border-slate-200 dark:border-border">
            <h3 className="flex items-center gap-1.5 truncate border-b border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs dark:border-border dark:bg-raised" title={path}><Icon icon={FileText} className="size-3.5 shrink-0 text-slate-400 dark:text-muted" />
              <span className="text-slate-400 dark:text-muted">{path.slice(0, slash + 1)}</span><span className="font-medium">{path.slice(slash + 1)}</span>
            </h3>
            <div className="divide-y divide-slate-100 dark:divide-border">{draft.notes.filter((n) => n.path === path).map((n) => (
              <div key={n.id} className="group flex items-start gap-2.5 px-2.5 py-2">
                <span className="mt-px shrink-0 rounded bg-blue-50 px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-blue-700 dark:bg-accent/15 dark:text-accent-text">L{n.start_line ? n.start_line + "–" : ""}{n.line}</span>
                <div className="min-w-0 flex-1 space-y-1 text-sm">
                  {editing === n.id ? <>
                    <textarea autoFocus disabled={busy} rows={2} aria-label="Comentario pendiente" value={n.body} placeholder="Comentario" onChange={(e) => change({ ...n, body: e.target.value })} className={field} />
                    {n.replacement !== undefined && <textarea disabled={busy} spellCheck={false} rows={Math.min(8, n.replacement.split("\n").length + 1)} aria-label="Código propuesto" value={n.replacement} onChange={(e) => change({ ...n, replacement: e.target.value })} className={field + " font-mono text-xs"} />}
                  </> : <>
                    {n.body && <p className="whitespace-pre-wrap break-words leading-5">{n.body}</p>}
                    {n.replacement !== undefined && <div className="overflow-hidden rounded border border-green-600/30">
                      <p className="flex items-center gap-1 bg-green-600/10 px-2 py-0.5 text-[11px] font-medium text-green-700 dark:text-green-400"><Icon icon={PencilSimple} className="size-3" />Cambio sugerido</p>
                      <pre className="overflow-auto px-2 py-1 font-mono text-xs leading-5">{n.replacement || "Eliminar líneas"}</pre>
                    </div>}
                  </>}
                </div>
                <div className={`flex shrink-0 ${editing === n.id ? "" : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"}`}>
                  <button type="button" disabled={busy} className={icon} aria-label="Editar comentario pendiente" title="Editar" onClick={() => setEditing(editing === n.id ? "" : n.id)}>
                    {editing === n.id ? <Icon icon={Check} className="size-3.5" /> : <Icon icon={PencilSimple} className="size-3.5" />}
                  </button>
                  <button type="button" disabled={busy} className={icon + " hover:!text-red-600"} aria-label="Quitar de la revisión" title="Quitar" onClick={() => draft.update({ notes: draft.notes.filter((item) => item.id !== n.id) })}><Icon icon={Trash} className="size-3.5" /></button>
                </div>
              </div>
            ))}</div>
          </section>
        );
      })}
    </div>
  );
}
