import { ReviewContext } from "./review-reference";
import { ContextMenu, type ContextAction } from "../../components/context-menu";
import { FileRefContext } from "../../components/refs";
import { useContext, useState } from "react";
import { type GithubDetail, type GithubThread } from "../../api/client";
import { DictationField } from "../composer/dictation-field";
import { useDictationInProgress } from "../composer/local-dictation";
import { ArrowSquareOut, CaretDown, DotsThree, LinkSimple, MarkdownLogo, PencilSimple, Quotes, TextIndent, Trash } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { Badge, Button, Modal, toggleTask } from "../../components/ui";
import { Avatar } from "./pull-row";
import { GhIcon, RefMd, Tip, icons, MentionArea } from "./github-ui";

export type ThreadAct = (a: { type: string; thread_id?: string; body?: string; comment_id?: string }) => Promise<unknown>;

// quote turns a message into a markdown quote to answer it.
export const quote = (who: string, body: string) => `> **@${who}**\n${body.trim().split("\n").map((l) => `> ${l}`).join("\n")}\n\n`;

// Message is one comment: who and when, the text, and a menu (⋯ or right click)
// with the actions GitHub allows the viewer: quote, copy, edit and delete.
export function Message({ author, verb, at, url, body, canEdit, canDelete, editType, deleteType, id, act, busy, onReply, location }: {
  location?: string; author: string; verb?: string; at: string; url?: string; body: string; canEdit: boolean; canDelete?: boolean;
  editType: string; deleteType?: string; id: string; act: ThreadAct; busy: boolean; onReply: (q: string) => void;
}) {
  const [draft, setDraft] = useState<string>();
  const [menu, setMenu] = useState<{ x: number; y: number }>();
  const [confirming, setConfirming] = useState(false);
  const attach = useContext(ReviewContext);
  const dictating = useDictationInProgress();
  const when = new Date(at).toLocaleString();
  const real = !!id && !id.startsWith("pending-");
  const editable = canEdit && real;
  const i = "size-4";
  const actions: ContextAction[] = [
    ...(url ? [{ label: "Copiar enlace", icon: <Icon icon={LinkSimple} className={i} />, run: () => void navigator.clipboard.writeText(url) }] : []),
    ...(body ? [{ label: "Copiar Markdown", icon: <Icon icon={MarkdownLogo} className={i} />, run: () => void navigator.clipboard.writeText(body) },
      { label: "Responder citando", icon: <Icon icon={TextIndent} className={i} />, run: () => onReply(quote(author, body)) }] : []),
    ...(body && attach ? [{ label: "Citar al agente", icon: <Icon icon={Quotes} className={i} />, run: () => attach({ text: `@${author}${location ? " · " + location : ""}\n${body}`, reply: "" }) }] : []),
    ...(url ? [{ label: "Abrir en GitHub", icon: <Icon icon={ArrowSquareOut} className={i} />, run: () => window.open(url, "_blank", "noreferrer"), separated: true }] : []),
    ...(editable ? [{ label: "Editar", icon: <Icon icon={PencilSimple} className={i} />, run: () => setDraft(body), separated: true }] : []),
    ...(canDelete && deleteType && real ? [{ label: "Eliminar", icon: <Icon icon={Trash} className={i} />, run: () => setConfirming(true), danger: true, separated: !editable }] : []),
  ];
  const open = (x: number, y: number) => actions.length && setMenu({ x, y });
  return (
    <div className="group/msg" onContextMenu={(e) => { if (draft !== undefined || (e.target as HTMLElement).closest("a,textarea")) return; e.preventDefault(); open(e.clientX, e.clientY); }}>
      <div className="mb-1 flex items-center gap-2 text-xs text-slate-500 dark:text-muted">
        <Avatar login={author} />
        <span><span className="font-medium text-slate-700 dark:text-text">{author}</span>{verb && ` ${verb}`} · {url ? <a href={url} target="_blank" rel="noreferrer" className="hover:underline">{when}</a> : when}</span>
        {actions.length > 0 && <button type="button" aria-label="Acciones del comentario" aria-haspopup="menu" title="Acciones"
          onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); open(r.right - 200, r.bottom + 4); }}
          className="ml-auto grid size-7 place-items-center rounded-md text-slate-400 dark:text-muted opacity-60 transition hover:bg-slate-100 hover:text-slate-700 group-hover/msg:opacity-100 dark:hover:bg-raised dark:hover:text-text">
          <Icon icon={DotsThree} className="size-4" />
        </button>}
      </div>
      {menu && <ContextMenu x={menu.x} y={menu.y} actions={actions} label="Acciones del comentario" onClose={() => setMenu(undefined)} />}
      {confirming && <Modal title="Eliminar comentario" onClose={() => setConfirming(false)}>
        <p className="text-sm">Se eliminará en GitHub y no se puede deshacer.</p>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setConfirming(false)}>Cancelar</Button>
          <Button variant="danger" disabled={busy} onClick={() => { act({ type: deleteType!, comment_id: id }).catch(() => {}); setConfirming(false); }}>Eliminar</Button>
        </div>
      </Modal>}
      {draft === undefined ? <RefMd onToggle={editable && !busy ? (line) => act({ type: editType, comment_id: id, body: toggleTask(body, line) }) : undefined}>{body}</RefMd> : (
        <div className="space-y-2">
          <DictationField aria-label="Editar mensaje" autoFocus value={draft} onValue={setDraft} onKeyDown={(e) => e.key === "Escape" && setDraft(undefined)} rows={Math.min(14, draft.split("\n").length + 2)} className="p-2 font-mono" />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setDraft(undefined)}>Cancelar</Button>
            <Button disabled={dictating || busy || !draft.trim()} onClick={() => { act({ type: editType, comment_id: id, body: draft }).catch(() => {}); setDraft(undefined); }}>Guardar</Button>
          </div>
        </div>
      )}
    </div>
  );
}

type HunkLine = { kind: "add" | "del" | "ctx"; old?: number; new?: number; text: string };

// hunkTail parses GitHub's diff hunk, which ends at the commented line, and keeps the last lines.
function hunkTail(hunk: string, count: number): HunkLine[] {
  const out: HunkLine[] = [];
  let o = 0, n = 0;
  for (const raw of hunk.split("\n")) {
    const head = raw.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)/);
    if (head) { o = +head[1]; n = +head[2]; continue; }
    if (raw.startsWith("\\")) continue;
    const c = raw[0];
    if (c === "+") out.push({ kind: "add", new: n++, text: raw.slice(1) });
    else if (c === "-") out.push({ kind: "del", old: o++, text: raw.slice(1) });
    else out.push({ kind: "ctx", old: o++, new: n++, text: raw.slice(1) });
  }
  return out.slice(-count);
}

const rowTone = { add: "bg-success-subtle", del: "bg-danger-subtle", ctx: "" };
const signTone = { add: "text-success-text", del: "text-danger-text", ctx: "text-transparent" };

function HunkRows({ lines, numbers = true }: { lines: HunkLine[]; numbers?: boolean }) {
  return (
    <div className="overflow-x-auto font-mono text-xs leading-5">
      <div className="w-max min-w-full">{lines.map((l, i) => (
        <div key={i} className={`flex ${rowTone[l.kind]}`}>
          {numbers && <span className="w-10 shrink-0 select-none pr-2 text-right text-slate-400 dark:text-muted">{l.old ?? ""}</span>}
          {numbers && <span className="w-10 shrink-0 select-none pr-2 text-right text-slate-400 dark:text-muted">{l.new ?? ""}</span>}
          <span className={`w-5 shrink-0 select-none text-center ${signTone[l.kind]}`}>{l.kind === "add" ? "+" : l.kind === "del" ? "-" : " "}</span>
          <span className="whitespace-pre pr-3">{l.text}</span>
        </div>
      ))}</div>
    </div>
  );
}

// splitSuggestions separates ```suggestion blocks from the rest of a comment.
function splitSuggestions(body: string) {
  const parts: { text?: string; code?: string }[] = [];
  const re = /(`{3,})suggestion[^\n]*\n([\s\S]*?)\n?\1/g;
  let at = 0;
  for (const m of body.matchAll(re)) {
    if (m.index! > at) parts.push({ text: body.slice(at, m.index) });
    parts.push({ code: m[2] });
    at = m.index! + m[0].length;
  }
  if (at < body.length) parts.push({ text: body.slice(at) });
  return parts;
}

function Suggested({ code, before }: { code: string; before: HunkLine[] }) {
  const removed = before.filter((l) => l.kind !== "del").map((l): HunkLine => ({ kind: "del", text: l.text }));
  const added = code ? code.split("\n").map((text): HunkLine => ({ kind: "add", text })) : [];
  return (
    <div className="my-2 overflow-hidden rounded-md border border-slate-200 dark:border-border">
      <p className="border-b border-slate-200 bg-slate-50 px-3 py-1 text-xs text-slate-500 dark:border-border dark:bg-raised dark:text-muted">Cambio sugerido</p>
      <HunkRows numbers={false} lines={[...removed, ...added]} />
    </div>
  );
}

export function ThreadCard({ t, me, people, links, act, busy }: { t: GithubThread; me: string; people: string[]; links: GithubDetail["links"]; act: ThreadAct; busy: boolean }) {
  const openCode = useContext(FileRefContext);
  const [open, setOpen] = useState(!t.resolved);
  const [reply, setReply] = useState("");
  const dictating = useDictationInProgress();
  const send = () => { act({ type: "reply_thread", thread_id: t.id, body: reply }).catch(() => {}); setReply(""); };
  const span = t.start_line && t.line ? t.line - t.start_line + 1 : 1;
  const code = t.hunk ? hunkTail(t.hunk, Math.max(span, 4)) : [];
  const picked = code.slice(-span);
  const iconButton = "grid size-7 place-items-center rounded-md text-slate-500 hover:bg-slate-200/60 hover:text-slate-900 dark:text-muted dark:hover:bg-raised dark:hover:text-text";
  return (
    <div className="overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-border dark:bg-surface">
      <div className="flex items-center gap-2 border-b border-slate-200 bg-slate-50 px-3 py-1.5 dark:border-border dark:bg-raised/60">
        <button type="button" onClick={() => setOpen(!open)} className="flex min-w-0 flex-1 items-center gap-2 text-left">
          <Icon icon={CaretDown} className={`size-3.5 shrink-0 text-slate-500 dark:text-muted transition-transform ${open ? "" : "-rotate-90"}`} />
          <span className="truncate font-mono text-xs">{t.path}</span>
          {t.line > 0 && <span className="shrink-0 text-xs text-slate-500 dark:text-muted">{t.start_line ? `Líneas ${t.start_line}–${t.line}` : `Línea ${t.line}`}</span>}
        </button>
        {t.outdated && <Badge>desactualizado</Badge>}
        {t.resolved && <Badge>resuelto{t.resolved_by && ` por ${t.resolved_by}`}</Badge>}
        {openCode && !t.outdated && <Tip text="Ver en el código"><button type="button" className={iconButton} aria-label="Ver en el código" onClick={() => openCode({ path: t.path, line: t.line || undefined })}><GhIcon i={icons.code} /></button></Tip>}
      </div>
      {open && <>
        {code.length > 0 && <div className="border-b border-slate-200 dark:border-border"><HunkRows lines={code} /></div>}
        <div className="divide-y divide-slate-100 dark:divide-border">
          {t.comments.map((c, i) => {
            const parts = splitSuggestions(c.body);
            const plain = parts.every((p) => p.code === undefined);
            return (
              <div key={i} className="px-3 py-2.5">
                <Message location={t.line ? `${t.path}:${t.line}` : t.path} author={c.author} at={c.at} url={c.url} body={plain ? c.body : parts.map((p) => p.text ?? "").join("").trim()} canEdit={!!c.can_edit && plain} canDelete={c.can_delete} editType="edit_thread_comment" deleteType="delete_thread_comment" id={c.id} act={act} busy={busy} onReply={(q) => { if (!dictating) setReply(q + reply); }} />
                {!plain && parts.filter((p) => p.code !== undefined).map((p, k) => <Suggested key={k} code={p.code!} before={picked} />)}
              </div>
            );
          })}
        </div>
        <div className="space-y-2 border-t border-slate-200 bg-slate-50 px-3 py-2 dark:border-border dark:bg-raised/40">
          <div className="flex items-start gap-2">
            <MentionArea people={people} links={links} aria-label="Responder en el hilo" value={reply} onValue={setReply} rows={1} inline wrapperClassName="min-w-0 flex-1" placeholder="Escribe una respuesta…" className="block max-h-48 min-h-[34px] w-full resize-none px-2.5 py-1.5 text-sm leading-5 [field-sizing:content]" />
            {!reply && <Button variant="ghost" disabled={busy} className="h-[34px] min-h-0 shrink-0 px-3 text-xs" onClick={() => act({ type: t.resolved ? "unresolve_thread" : "resolve_thread", thread_id: t.id })}>
              {t.resolved ? "Reabrir" : "Resolver"}
            </Button>}
          </div>
          {reply && <div className="flex justify-end gap-2">
            <Button variant="ghost" disabled={dictating} className="h-8 min-h-0 px-3 text-xs" onClick={() => setReply("")}>Descartar</Button>
            <Button disabled={dictating || busy || !reply.trim()} className="h-8 min-h-0 px-3 text-xs" onClick={send}>Responder</Button>
          </div>}
        </div>
      </>}
    </div>
  );
}

export function Threads({ threads, me, people, links, act, busy }: { threads: GithubThread[]; me: string; people: string[]; links: GithubDetail["links"]; act: ThreadAct; busy: boolean }) {
  if (threads.length === 0) return null;
  const pending = threads.filter((t) => !t.resolved).length;
  return (
    <section className="space-y-2">
      <h2 className="text-sm font-semibold">Conversaciones de revisión · {pending} sin resolver de {threads.length}</h2>
      {threads.map((t) => <ThreadCard key={t.id} t={t} me={me} people={people} links={links} act={act} busy={busy} />)}
    </section>
  );
}

