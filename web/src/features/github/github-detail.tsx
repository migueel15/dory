import { CIIndicator, ciStatus, LinkedCI } from "./ci";
import { ApiError } from "../../api/http";
import { parseDiff } from "./diff-parse";
import { api } from "../../api/client";
import { DraftContext, PendingNotes, ReviewDraft, reviewComment } from "./review-draft";
import { storageKeys } from "../../lib/storage";
import type { GithubAction } from "../../api/github";
import { createPortal } from "react-dom";
import { addDraftQuote } from "../../lib/draft-quotes";
import { AttachReference, ReviewContext, type Reference } from "./review-reference";
import { windowCloseInset } from "../../lib/window-close";
import { Robot, SidebarSimple, Plus, Check, ArrowClockwise, Trash } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { useQueryClient } from "@tanstack/react-query";
import { Link,useParams } from "@tanstack/react-router";
import { useCallback,useContext,useEffect,useImperativeHandle,useRef,useState,type Ref } from "react";
import { type GithubDetail,type GithubPull } from "../../api/client";
import { useGithubWatch } from "../../api/live";
import { useCreatePullReview,useGithubDetail,usePullAgent } from "../../api/queries/github";
import { qk } from "../../api/queries/keys";
import { FileRefContext,type FileRef } from "../../components/refs";
import { uuid,Arrow,Badge,Button,Card,ErrorText,Input,Modal,Select,keepAboveKeyboard,pill,toggleTask } from "../../components/ui";
import { DefineIssueDialog } from "../../pages/define-issue";
import { useLaunchForm } from "../composer/launch-picker";
import { DictationMic, DictationPreview, useEnterFinishesDictation } from "../composer/dictation-ui";
import { useDictationInProgress, useLocalDictation } from "../composer/local-dictation";
import { ResizeHandle } from "../../components/resize-handle";
import { ThreadChat } from "../thread/thread";
import { Assignees,IssueActions,MilestonePicker,PullActions,ReviewPicker } from "./detail-actions";
import { useActionQueue } from "./detail-optimistic";
import { Act,canApprove,labels,reviewStates } from "./detail-shared";
import { Message,Threads } from "./detail-threads";
import { StackBar } from "./github";
import { Diff,FullscreenHost } from "./github-diff";
import { GithubMark,GhIcon,MentionArea,RefContext,RefMd,Tip,icons } from "./github-ui";
import { Avatar,PullStatus } from "./pull-row";

// Header is the single card of the pull request or issue: what it is on top,
// its review state and people in the middle, and the actions at the bottom.
function Header({ d, compact, actions, act, busy, people, onDefine }: { onDefine?: () => void; d: GithubDetail; compact: boolean; actions: React.ReactNode; act: Act; busy: boolean; people: string[] }) {
  const e = d.pull ?? d.issue!;
  const live = d.pull?.state === "OPEN";
  const refs = d.pull?.issues ?? d.issue?.pulls ?? [];
  const [owner, repo] = e.repo.split("/");
  const [draft, setDraft] = useState<{ title: string; body: string }>();
  const dictating = useDictationInProgress();
  const save = () => { if (draft) { act(d.pull ? "edit_pull" : "edit_issue", draft); setDraft(undefined); } };
  const box = "py-1";
  const [expanded, setExpanded] = useState(false);
  const controls = <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 bg-slate-50 px-4 py-2.5 dark:border-border dark:bg-canvas/40">{actions}</div>;
  const collapsed = compact && !expanded && !draft;
  return (
    <Card className={compact && !collapsed ? "max-h-[70%] shrink-0 overflow-y-auto p-0 has-[[data-github-menu]]:overflow-visible" : "shrink-0 p-0"}>
      {compact && d.pull && (
        <button type="button" aria-expanded={!collapsed} disabled={!!draft} onClick={() => setExpanded(!expanded)}
          className="flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm hover:bg-slate-50 dark:hover:bg-raised">
          <span className="font-mono text-xs text-slate-500 dark:text-muted">#{e.number}</span>
          <span className="min-w-0 flex-1 truncate font-semibold" title={e.title}>{collapsed ? e.title : e.repo}</span>
          {collapsed && <CIIndicator pull={d.pull} />}
          <span className="font-mono text-xs text-success-text">+{d.pull.additions}</span>
          <span className="font-mono text-xs text-danger-text">−{d.pull.deletions}</span>
          <span className="ml-1 flex items-center gap-1 border-l border-slate-200 pl-3 text-xs font-medium dark:border-border">
            <span className="hidden sm:inline">{collapsed ? "Acciones de la PR" : "Ocultar detalles"}</span>
            <GhIcon i={icons.chevron} className={`size-4 transition-transform ${collapsed ? "" : "rotate-180"}`} />
          </span>
        </button>
      )}
      <div hidden={collapsed}>
      <div className="space-y-2 p-4">
        <div className={onDefine && !draft ? "flex flex-wrap items-start gap-2 sm:gap-3" : "flex items-start gap-3"}>
          <span className={`mt-0.5 shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold text-white ${stateColor[e.state] ?? "bg-slate-500"}`}>{stateName[e.state] ?? e.state}</span>
          {draft
            ? <Input aria-label="Título" autoFocus value={draft.title} onChange={(ev) => setDraft({ ...draft, title: ev.target.value })} onKeyDown={(ev) => ev.key === "Escape" && setDraft(undefined)} className={`${box} min-w-0 flex-1 !text-lg font-bold`} />
            : <h1 className={`min-w-0 flex-1 break-words text-lg font-bold leading-snug ${onDefine ? "max-sm:order-last max-sm:basis-full" : ""}`}>{e.title}</h1>}
          {(draft ? (
            <span className="flex shrink-0 gap-1">
              <Tip text="Guardar"><button type="button" aria-label="Guardar" disabled={dictating || busy || !draft.title.trim()} onClick={save} className="grid size-8 place-items-center rounded-lg bg-success text-white hover:bg-success disabled:opacity-50"><GhIcon i={icons.check} /></button></Tip>
              <Tip text="Cancelar"><button type="button" aria-label="Cancelar" onClick={() => setDraft(undefined)} className="grid size-8 place-items-center rounded-lg text-slate-500 dark:text-muted hover:bg-slate-100 dark:hover:bg-raised"><GhIcon i={icons.x} /></button></Tip>
            </span>
          ) : (
            <Tip text="Editar título y descripción"><button type="button" aria-label="Editar título y descripción" onClick={() => setDraft({ title: e.title, body: d.body })} className="grid size-8 shrink-0 place-items-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-muted dark:hover:bg-raised dark:hover:text-white"><GhIcon i={icons.edit} /></button></Tip>
          ))}
          <AttachReference text={`${e.title} · ${e.url}\n${d.body}`} className="grid size-8 shrink-0 place-items-center rounded-lg text-slate-500 dark:text-muted hover:bg-slate-100 dark:hover:bg-raised" />
          <Tip text="Abrir en GitHub"><a href={e.url} target="_blank" rel="noreferrer" aria-label="Abrir en GitHub" className="grid size-8 shrink-0 place-items-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-muted dark:hover:bg-raised dark:hover:text-white"><GithubMark /></a></Tip>
          {onDefine && !draft && <Button className="ml-auto shrink-0" onClick={onDefine}>Definir tarea</Button>}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-muted">
          <Avatar login={e.author} title={`Autor: ${e.author}`} />
          <span>{e.repo}#{e.number}</span>
          {d.pull && <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono dark:bg-raised">{d.pull.head_ref} → {d.pull.base_ref}</span>}
          {e.labels.map((l) => <Badge key={l}>{l}</Badge>)}
          {d.parent && <span className="inline-flex items-center gap-1">Padre: <SubLink s={d.parent} here={e.repo} /></span>}
          {refs.map((r) => <Link key={r.number} className="underline" to="/github/$owner/$repo/$kind/$number" params={{ owner, repo, kind: d.pull ? "issues" : "pulls", number: String(r.number) }}>#{r.number} {r.title}{d.issue && <LinkedCI repo={e.repo} number={r.number} />}</Link>)}
        </div>
      </div>
      {d.pull && (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3 border-t border-slate-100 px-4 py-3 dark:border-border">
          <div className="flex min-w-0 flex-wrap items-center gap-2"><PullStatus pull={d.pull} />{live && <ReviewPicker d={d} act={act} busy={busy} />}</div>
          {live && <Assignees d={d} act={act} busy={busy} />}
        </div>
      )}
      {d.issue && (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3 border-t border-slate-100 px-4 py-3 text-xs text-slate-500 dark:border-border dark:text-muted">
          {d.issue.state === "OPEN" ? <Assignees d={d} act={act} busy={busy} /> : d.assignees.length > 0 && (
            <span className="flex items-center gap-2"><GhIcon i={icons.user} />{d.assignees.map((a) => <Avatar key={a.id} login={a.login} />)}</span>
          )}
          <MilestonePicker d={d} act={act} busy={busy} />
          <span className="inline-flex items-center gap-1.5"><GhIcon i={icons.comment} />{d.issue.comments} comentarios</span>
          {d.issue.created_at && <span>Abierta {new Date(d.issue.created_at).toLocaleDateString()}</span>}
        </div>
      )}
      {d.sub_issues.length > 0 && (
        <div className="border-t border-slate-100 px-4 py-3 text-sm dark:border-border">
          <div className="mb-1.5 text-xs font-semibold text-slate-500 dark:text-muted">Sub-issues · {d.sub_issues.filter((s) => s.state !== "OPEN").length}/{d.sub_issues.length} cerradas</div>
          <ul className="space-y-1">{d.sub_issues.map((s) => <li key={`${s.repo}#${s.number}`}><SubLink s={s} here={e.repo} dot /></li>)}</ul>
        </div>
      )}
      {d.pull && controls}
      {draft
        ? <div className="border-t border-slate-100 px-4 py-3 dark:border-border"><MentionArea aria-label="Descripción" value={draft.body} onValue={(body) => setDraft((current) => current && { ...current, body })} people={people} links={d.links} rows={12} className={`${box} font-mono`} /></div>
        : !compact && d.body && <div className={`border-t border-slate-100 px-4 py-3 dark:border-border ${d.issue ? "max-h-[60vh] overflow-auto" : ""}`}><RefMd onToggle={busy ? undefined : (line) => act(d.pull ? "edit_pull" : "edit_issue", { title: e.title, body: toggleTask(d.body, line) })}>{d.body}</RefMd></div>}
      {d.issue && controls}
      </div>
    </Card>
  );
}

// SubLink opens a parent or sub-issue inside Dory, even in another repository.
function SubLink({ s, here, dot }: { s: GithubDetail["sub_issues"][number]; here: string; dot?: boolean }) {
  const [owner, repo] = s.repo.split("/");
  return (
    <Link className="inline-flex items-center gap-1.5 underline" to="/github/$owner/$repo/$kind/$number" params={{ owner, repo, kind: "issues", number: String(s.number) }}>
      {dot && <span className={`size-2 shrink-0 rounded-full ${stateColor[s.state] ?? "bg-slate-500"}`} />}
      {s.repo === here ? "" : s.repo}#{s.number} {s.title}
    </Link>
  );
}

function ReviewInput({ text, onChange, sending, actions, children, placeholder = "Escribe tu revisión…" }: {
  placeholder?: string; text: string; onChange: (value: string) => void; sending: boolean; actions: React.ReactNode; children: React.ReactNode;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const dictation = useLocalDictation(text, onChange, input);
  useEnterFinishesDictation(dictation, input);
  return (
    <div data-dictation-panel>
      {dictation.preview && <DictationPreview value={dictation.value} range={dictation.preview} className="min-h-16 max-h-[35vh] !text-sm" />}
      <textarea ref={input} autoFocus rows={2} disabled={sending} readOnly={dictation.active}
        aria-label="Mensaje de revisión" placeholder={placeholder} value={dictation.value}
        onChange={(e) => onChange(e.currentTarget.value)}
        className={dictation.preview ? "sr-only" : "block max-h-[35vh] min-h-12 w-full resize-none bg-transparent py-1 text-sm leading-5 outline-none! [field-sizing:content]"} />
      <ErrorText error={dictation.error} />
      <div className="flex flex-wrap items-center gap-1 border-t border-slate-200 pt-2 dark:border-border">
        {actions}
        <div className="ml-auto flex items-center gap-1.5">
          <DictationMic round="phone" dictation={dictation} disabled={sending} />
          {children}
        </div>
      </div>
    </div>
  );
}

type ComposerHandle = { quote: (q: string) => void };

// Composer owns the message text, so typing re-renders only the box and not the page or the diff.
function Composer({ ref, reviewHost, boxRef, people, links, pull, viewer, open, onSend }: { ref: Ref<ComposerHandle>; reviewHost?: HTMLElement | null; boxRef: React.RefObject<HTMLTextAreaElement | null>; people: string[]; links: GithubDetail["links"]; pull?: GithubPull; viewer: string; open: boolean; onSend: (action: GithubAction) => Promise<unknown> }) {
  const [text, setText] = useState("");
  const batch = useContext(DraftContext);
  const [reviewing, setReviewing] = useState(false);
  const [decision, setDecision] = useState("comment");
  const [sending, setSending] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const qc = useQueryClient();
  const [error, setError] = useState<unknown>(null);
  const dictating = useDictationInProgress();
  useImperativeHandle(ref, () => ({ quote: (q) => { if (!dictating) setText((t) => q + t); } }), [dictating]);
  const discard = () => { setDecision("comment"); setError(null); setText(""); boxRef.current?.blur(); };
  // Keep the text until GitHub confirms the message; a failure leaves it to retry.
  const send = async (type: string) => {
    setSending(true);
    setError(null);
    try {
      if (reviewing && batch) {
        const { notes, summary } = batch;
        await onSend(notes.length ? {
          type: "submit_review", method: type.toUpperCase(), body: summary, viewer,
          diff_version: notes[0].version, comments: notes.map(reviewComment),
        } : { type, body: summary });
        batch.clear();
        setDecision("comment");
      } else {
        await onSend({ type, body: text });
        discard();
      }
      setReviewing(false);
    } catch (err) {
      setError(err);
    } finally {
      setSending(false);
    }
  };
  const message = (
    <MentionArea disabled={sending} boxRef={boxRef} people={people} links={links} id="composer" aria-label="Mensaje" value={text} onValue={setText} onKeyDown={(e) => e.key === "Escape" && boxRef.current?.blur()} rows={3} inline placeholder="Escribe un comentario…" className="block max-h-[40vh] min-h-20 w-full resize-none !rounded-none !border-0 bg-transparent px-3 py-2 text-sm leading-5 !ring-0 [field-sizing:content]" />
  );
  if (reviewHost === undefined) return (
    <Card className="overflow-hidden !p-0">
      {message}
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-3 py-2 dark:border-border dark:bg-raised/40">
        {text && <Button variant="bare" className="mr-auto" disabled={sending || dictating} onClick={discard}>Descartar</Button>}
        {pull && open && <Button variant="ghost" disabled={sending || dictating || !text.trim()} onClick={() => void send("request_changes")}>Pedir cambios</Button>}
        {pull && open && canApprove(pull, viewer) && <Button variant="ghost" disabled={sending || dictating || !text.trim()} onClick={() => void send("approve")}>Aprobar con mensaje</Button>}
        <Button disabled={sending || dictating || !text.trim()} onClick={() => void send("comment")}>Comentar</Button>
      </div>
    </Card>
  );
  if (!reviewHost || !pull || !batch) return null;
  const stale = error instanceof ApiError && error.code === "conflict";
  // Refreshing moves the pending notes to the latest diff and drops the ones whose file left the PR.
  const refresh = async () => {
    setRefreshing(true);
    try {
      const latest = await qc.fetchQuery({ queryKey: qk.githubDiff(pull.repo, pull.number), queryFn: () => api.githubDiff(pull.repo, pull.number), staleTime: 0 });
      const paths = new Set(parseDiff(latest.diff).map((f) => f.path));
      batch.update({ notes: batch.notes.filter((n) => paths.has(n.path)).map((n) => ({ ...n, version: latest.version })) });
      setError(null);
    } catch (err) { setError(err); } finally { setRefreshing(false); }
  };
  const count = batch.notes.length;
  const invalid = batch.notes.some((n) => n.replacement === undefined && !n.body.trim());
  const needsText = !count || decision === "request_changes";
  const choices = [
    { value: "comment", label: "Comentar" },
    ...(open && pull.author !== viewer ? [{ value: "request_changes", label: "Pedir cambios" }] : []),
    ...(open && canApprove(pull, viewer) ? [{ value: "approve", label: "Aprobar" }] : []),
  ];
  const selected = choices.find((item) => item.value === decision);
  const close = () => {
    if (sending || dictating) return;
    setReviewing(false);
    reviewHost.querySelector("button")?.focus();
  };
  return <>
    {createPortal(
      <Button type="button" variant="ghost" aria-haspopup="dialog" onClick={() => setReviewing(true)} className="h-8 min-h-0 px-2.5 text-xs">
        <GhIcon i={icons.comment} className="size-4" />{open ? "Revisar" : "Comentar"}
        {count > 0 && <span className="font-semibold tabular-nums">({count})</span>}
        {!count && batch.summary && <span aria-label="Borrador" title="Borrador" className="size-1.5 rounded-full bg-blue-600 dark:bg-accent" />}
      </Button>, reviewHost)}
    {reviewing && createPortal(
      <Modal title={`${open ? "Revisar" : "Comentar"} PR #${pull.number}${count ? ` · ${count} pendiente${count > 1 ? "s" : ""}` : ""}`} onClose={close} className="!max-w-lg !space-y-1 !p-3">
        {count > 0 && <><PendingNotes busy={sending} /><p className="pt-2 text-xs font-medium text-slate-500 dark:text-muted">Resumen</p></>}
        <ReviewInput placeholder={count ? (needsText ? "Explica qué cambios pides…" : "Opcional…") : undefined} text={batch.summary} onChange={(summary) => batch.update({ summary })} sending={sending} actions={<>
          {choices.length > 1 && <Select plain className="min-w-0" value={decision} options={choices} onChange={setDecision} disabled={sending} />}
          {batch.summary && <button type="button" aria-label="Borrar resumen" title="Borrar resumen" disabled={sending || dictating} onClick={() => batch.update({ summary: "" })}
            className="grid size-8 place-items-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-danger-text disabled:opacity-50 dark:text-muted dark:hover:bg-raised">
            <Icon icon={Trash} className="size-4" />
          </button>}
        </>}>
          <Button className="h-8 min-h-0 px-3 text-xs" disabled={!selected || sending || dictating || invalid || (needsText && !batch.summary.trim()) || (!!count && !open)} onClick={() => void send(decision)}
            aria-label={`${selected?.label ?? "Publicar"} en GitHub`}>
            <GithubMark className="size-4" />{sending ? "Enviando…" : "Publicar"}
          </Button>
        </ReviewInput>
        {stale && <div className="flex items-center gap-2 rounded-md bg-warning-subtle px-2.5 py-2 text-sm text-warning-text">
          <span className="flex-1">La PR ha cambiado desde que escribiste los comentarios. Revisa que siguen en su sitio.</span>
          <Button variant="ghost" className="h-7 min-h-0 shrink-0 px-2 text-xs" disabled={refreshing} onClick={() => void refresh()}><Icon icon={ArrowClockwise} className="size-3.5" />{refreshing ? "Actualizando…" : "Actualizar código"}</Button>
        </div>}
        {count > 0 && !open && <p className="text-sm">La PR está cerrada. Se mantiene tu borrador.</p>}
        {invalid && <p className="text-sm">Completa o elimina los comentarios vacíos.</p>}
        <ErrorText error={(!stale && error) || batch.error || null} />
      </Modal>, document.body)}
  </>;
}

const stateColor: Record<string, string> = { OPEN: "bg-success", CLOSED: "bg-danger", MERGED: "bg-merged" };
const stateName: Record<string, string> = { OPEN: "Abierta", CLOSED: "Cerrada", MERGED: "Mergeada" };

export function GithubView() {
  const { owner, repo, kind, number } = useParams({ strict: false }) as Record<string, string>;
  return <GithubItem key={`${owner}/${repo}/${kind}/${number}`} owner={owner} repo={repo} kind={kind} number={number} />;
}

function GithubItem({ owner, repo, kind, number }: { owner: string; repo: string; kind: string; number: string }) {
  const full = `${owner}/${repo}`;
  const n = Number(number);
  const qc = useQueryClient();
  const box = useRef<HTMLTextAreaElement>(null);
  const composer = useRef<ComposerHandle>(null);
  // On phones the keyboard shrinks the visual viewport after focus; keep the box above it.
  const focusBox = () => requestAnimationFrame(() => {
    const el = box.current; if (!el) return;
    el.focus({ preventScroll: true });
    keepAboveKeyboard(bottom.current);
  });
  const write = () => { bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" }); focusBox(); };
  const [view, setView] = useState<"conversation" | "code" | "threads">("conversation");
  // Keep the inline comment draft when switching tabs, but fetch code only on demand.
  const [visitedCode, setVisitedCode] = useState(false);
  const scrollArea = useRef<HTMLDivElement>(null);
  const selectView = (next: typeof view) => {
    if (next === "code") setVisitedCode(true);
    scrollArea.current?.scrollTo({ top: 0 });
    setView(next);
  };
  const showDiff = kind === "pulls" && view === "code";
  const showThreads = kind === "pulls" && view === "threads";
  const onAsked = useCallback(() => setChat(true), []);
  const [defining, setDefining] = useState(false);
  useGithubWatch();
  const key = qk.githubDetail(full, kind, n);
  const detail = useGithubDetail(full, kind, n, { refetchInterval: q => ciStatus(q.state.data?.pull).running ? 15_000 : 60_000 });
  // The floating button hides while the composer area is on screen.
  const bottom = useRef<HTMLDivElement>(null);
  const [atBottom, setAtBottom] = useState(false);
  useEffect(() => {
    const el = bottom.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setAtBottom(e.isIntersecting));
    io.observe(el);
    return () => io.disconnect();
  }, [detail.isSuccess]);
  const action = useActionQueue(key, () => {});
  const d = detail.data;
  // People who can be mentioned: the repo's users and everyone in the conversation.
  const people = d ? [...new Set([...d.candidates.map((u) => u.login), (d.pull ?? d.issue)!.author, ...d.timeline.map((e) => e.actor), ...d.threads.flatMap((t) => t.comments.map((c) => c.author))])].filter((p) => /^[\w-]+$/.test(p) && p !== d.viewer).sort() : [];
  const act: Act = (type, extra = {}) => action.mutate({ type, ...extra });
  const open = (d?.pull ?? d?.issue)?.state === "OPEN";
  // A pull request's review thread shows as a chat on the right, 60/40 by
  // default and resizable; asking from the diff always opens it.
  const agent = usePullAgent(full, n, { enabled: kind === "pulls" });
  const [launchReview, setLaunchReview] = useState(false);
  const queued = useRef<((id: string) => void) | null>(null);
  const createReview = useCreatePullReview(full, n, {
    onSuccess: (result) => {
      if (!result.thread_id) return;
      queued.current?.(result.thread_id);
      queued.current = null;
      qc.setQueryData(qk.pullAgent(full, n), result);
      setLaunchReview(false);
      setChat(true);
    },
  });
  const [chat, setChat] = useState(() => window.matchMedia("(min-width: 1024px)").matches);
  const side = useRef<HTMLElement>(null);
  const [width, setWidth] = useState<number | null>(null);
  // Until dragged, the chat takes 40 % of the page.
  const frame = useRef<HTMLDivElement>(null);
  const [frameW, setFrameW] = useState(0);
  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setFrameW(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [agent.data?.thread_id]);
  const panelW = width ?? Math.round((frameW || 1200) * 0.4);
  const reviewThread = agent.data?.available ? agent.data.thread_id : undefined;
  const showChat = !!reviewThread && chat;
  // File references in the chat open the diff on that line.
  const [focus, setFocus] = useState<FileRef & { seq: number }>();
  // With the chat open, the diff's full screen covers only the PR column.
  const [reviewHost, setReviewHost] = useState<HTMLDivElement | null>(null);
  const [toolsHost, setToolsHost] = useState<HTMLDivElement | null>(null);
  const [column, setColumn] = useState<HTMLElement | null>(null);
  const openRef = (ref: FileRef) => { if (!window.matchMedia("(min-width: 1024px)").matches) setChat(false); selectView("code"); setFocus((p) => ({ ...ref, seq: (p?.seq ?? 0) + 1 })); };
  const pending = d?.threads.filter((t) => !t.resolved).length ?? 0;
  const attach = (reference: Reference, added?: () => void) => {
    const save = (id: string) => {
      addDraftQuote(id, { ...reference, id: uuid() });
      added?.();
      setChat(true);
    };
    if (reviewThread) save(reviewThread);
    else {
      queued.current = save;
      createReview.reset();
      setLaunchReview(true);
    }
  };
  const unavailable = agent.isError && !reviewThread;
  const toggleLabel = agent.isPending ? "Buscando agente" : unavailable ? "Reintentar conexión" :
    !reviewThread ? "Crear agente de revisión" : showChat ? "Ocultar agente asociado" : "Abrir agente asociado";
  const navigation = (
    <nav aria-label="Revisión de la PR" className={`mb-2 flex shrink-0 flex-wrap items-center gap-1 rounded-xl sm:flex-nowrap border border-slate-200 bg-white p-1 shadow-sm dark:border-border dark:bg-surface ${windowCloseInset}`}>
      <Link to="/github" aria-label="Volver a GitHub" title="Volver a GitHub" className="grid size-9 shrink-0 place-items-center rounded-lg hover:bg-slate-100 dark:hover:bg-raised"><Arrow back /></Link>
      <span className="mr-1 h-5 w-px shrink-0 bg-slate-200 dark:bg-border" />
      <div className="flex min-w-0 max-w-[calc(100%-8rem)] items-center gap-1 overflow-x-auto sm:max-w-none">
        {([
          ["conversation", icons.comment, "Conversación", null],
          ["code", icons.code, "Código", d?.pull?.changed_files],
          ["threads", icons.eye, "Hilos", pending],
        ] as const).map(([id, icon, label, count]) => (
          <button key={id} type="button" aria-pressed={view === id} onClick={() => { selectView(id); if (!window.matchMedia("(min-width: 1024px)").matches) setChat(false); }}
            className={`flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-2 text-xs font-semibold transition-colors sm:px-3 sm:text-sm ${view === id ? "bg-blue-50 text-blue-700 dark:bg-accent-subtle dark:text-accent-text" : "text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-muted dark:hover:bg-raised dark:hover:text-white"}`}>
            <GhIcon i={icon} className="hidden size-4 sm:block" />{label}
            {count != null && d && <span title={id === "threads" ? "Hilos sin resolver" : "Archivos modificados"}
              className={`rounded-md px-1.5 text-xs tabular-nums ${id === "threads" && count ? "bg-warning-subtle text-warning-text" : "bg-current/10"}`}>{count}</span>}
          </button>
        ))}
      </div>
      {showDiff && <div
        className="order-last flex w-full shrink-0 items-center justify-end gap-1 border-t border-slate-200 pt-1 dark:border-border sm:order-none sm:ml-auto sm:w-auto sm:border-l sm:border-t-0 sm:pl-2 sm:pt-0">
        <div ref={setToolsHost} role="group" aria-label="Vista del código" className="flex gap-1" />
        <div ref={setReviewHost} className="ml-1" />
      </div>}
      <button type="button" disabled={agent.isPending || createReview.isPending} title={toggleLabel} aria-label={toggleLabel}
        aria-expanded={showChat} aria-controls={reviewThread ? "review-panel" : undefined}
        onClick={() => {
          if (unavailable) void agent.refetch();
          else if (reviewThread) setChat(!chat);
          else { createReview.reset(); setLaunchReview(true); }
        }}
        className={`${showDiff ? "ml-auto sm:ml-1" : "ml-auto"} flex h-9 shrink-0 items-center gap-2 rounded-lg border px-2.5 transition-colors disabled:opacity-50 ${showChat ? "border-blue-300 bg-blue-50 text-blue-700 dark:border-accent dark:bg-accent-subtle dark:text-accent-text" : "border-slate-200 hover:bg-slate-100 dark:border-border dark:hover:bg-raised"}`}>
        <span className="relative">
          <Icon icon={Robot} className="size-5" />
          {reviewThread && <Icon icon={Check} className="absolute -bottom-1 -right-1 size-3 rounded-full bg-success p-px text-white" />}
        </span>
        {unavailable || agent.isPending ? <Icon icon={ArrowClockwise} className={`size-4 ${agent.isPending ? "animate-spin" : ""}`} /> :
          reviewThread ? <Icon icon={SidebarSimple} className="size-5 -scale-x-100" /> : <Icon icon={Plus} className="size-4" />}
      </button>
    </nav>
  );
  // The diff owns the remaining height. Only oversized expanded details can overflow.
  const draftKey = d?.pull && d.viewer ? storageKeys.reviewDraft(d.viewer, full, n) : "";
  const page = (
    <div className={showDiff ? "flex h-full min-h-0 flex-col gap-3" : "space-y-3"}>
      {kind !== "pulls" && <Link to="/github" className={pill}><Arrow back /> GitHub</Link>}
      <ErrorText error={detail.error ?? action.error} />
      {detail.isPending && <DetailSkeleton />}
      {d && <RefContext.Provider value={{ owner: full.split("/")[0], repo: full.split("/")[1], links: d.links }}>
        {view === "conversation" && d.pull?.state === "OPEN" && <StackBar repo={full} number={n} />}
        <Header d={d} onDefine={d.issue && open ? () => setDefining(true) : undefined} compact={showDiff || showThreads} act={act} busy={action.isPending} people={people} actions={<>
          {d.pull && <PullActions pull={d.pull} me={d.viewer} act={act} busy={action.isPending} />}
          {d.pull?.mergeable === "CONFLICTING" && open && <Button variant="ghost" className="text-xs" onClick={() => setDefining(true)}>Resolver conflictos</Button>}
          {d.issue && <IssueActions open={open} act={act} busy={action.isPending} />}
        </>} />
        {defining && <DefineIssueDialog resolve={!!d.pull} repo={full} number={n} onClose={() => setDefining(false)} />}
        {launchReview && <ReviewLaunch busy={createReview.isPending} error={createReview.error} onClose={() => { if (!createReview.isPending) { queued.current = null; setLaunchReview(false); } }} onLaunch={(launch) => createReview.mutate(launch)} n={n} />}
        {visitedCode && <div hidden={!showDiff} className="min-h-0 flex-1"><Diff fill allowReview={open} toolsHost={toolsHost} repo={full} pr={n} focus={focus} onAsked={onAsked} /></div>}
        <div hidden={!!d.pull && !showThreads}>
          {showThreads && !d.threads.length && <Card>No hay hilos de revisión en esta PR.</Card>}
          <FileRefContext.Provider value={openRef}>
          <Threads threads={d.threads} me={d.viewer} people={people} links={d.links} act={action.mutateAsync} busy={action.isPending} />
          </FileRefContext.Provider>
        </div>
        <div hidden={showDiff || showThreads} className="space-y-3">
        {d.timeline.map((e, i) => (
          <div key={i} className={e.body ? "" : "px-3 text-xs text-slate-500 dark:text-muted"}>
            {e.body ? (
              <Card>
                <Message author={e.actor} verb={reviewStates[e.state] ?? labels[e.type] ?? e.type} at={e.at} body={e.body} canEdit={!!e.can_edit} canDelete={e.type === "IssueComment" && e.can_delete} editType={e.type === "PullRequestReview" ? "edit_review" : "edit_comment"} deleteType="delete_comment" id={e.id} act={action.mutateAsync} busy={action.isPending}
                  onReply={(q) => { composer.current?.quote(q); write(); }} />
              </Card>
            ) : <>{e.actor} {reviewStates[e.state] ?? labels[e.type] ?? e.type} {e.detail} · {new Date(e.at).toLocaleString()}</>}
          </div>
        ))}
        </div>
        <div ref={bottom} hidden={showDiff}>
          <Composer ref={composer} reviewHost={showDiff ? reviewHost : undefined} boxRef={box} people={people} links={d.links} pull={d.pull ?? undefined} viewer={d.viewer} open={open} onSend={action.mutateAsync} />
        </div>
        {!showDiff && !atBottom && !showChat && (
          <span className="fixed bottom-5 right-5 z-40">
            <Tip text="Escribir un mensaje">
              <button type="button" aria-label="Escribir un mensaje" onClick={write} className="grid size-12 place-items-center rounded-full bg-blue-600 dark:bg-accent text-white shadow-lg ring-4 ring-white/60 transition-transform hover:scale-105 hover:bg-blue-700 dark:hover:bg-accent dark:ring-surface/60">
                <GhIcon i={icons.comment} className="size-5" />
              </button>
            </Tip>
          </span>
        )}
      </RefContext.Provider>}
    </div>
  );
  if (kind !== "pulls") return <div className="mx-auto max-w-6xl">{page}</div>;
  // The chat panel stays mounted and slides its width like the thread's changes
  // panel; its content is pinned right so it enters from the right edge.
  return (
    <div ref={frame} className="keyboard-follow flex flex-col h-[calc(100dvh_-_4rem_-_1px_-_var(--tabbar))] min-h-0 sm:h-[calc(100dvh-3rem-2px)]">
      {navigation}
      <div className="relative flex min-h-0 flex-1">
      <div ref={setColumn} className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <div ref={scrollArea} className={`min-h-0 flex-1 ${showDiff ? "overflow-hidden" : "overflow-y-auto"}`}>
          <FullscreenHost.Provider value={column}>
            <ReviewContext.Provider value={agent.data ? attach : null}>
              <div className={showDiff ? "h-full min-h-0" : "mx-auto max-w-6xl"}>
                {draftKey ? <ReviewDraft key={draftKey} name={draftKey}>{page}</ReviewDraft> : page}
              </div>
            </ReviewContext.Provider>
          </FullscreenHost.Provider>
        </div>
      </div>
      {reviewThread && (
      <aside id="review-panel" inert={!chat} ref={side} aria-label="Hilo de revisión" aria-hidden={!chat} style={{ "--panel-w": `${panelW}px` } as React.CSSProperties}
        className={`absolute inset-0 z-30 min-h-0 overflow-hidden bg-white dark:bg-canvas lg:static lg:flex lg:shrink-0 lg:transition-[width] lg:duration-300 lg:ease-out ${chat ? "flex lg:w-[var(--panel-w)]" : "hidden lg:w-0"}`}>
        <div className="ml-auto flex min-h-0 w-full lg:w-[var(--panel-w)] shrink-0">
          <div className="hidden shrink-0 lg:flex"><ResizeHandle panel={side} width={panelW} onResize={setWidth} storageKey={null} min={360} rest={420} /></div>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <FileRefContext.Provider value={openRef}><ThreadChat threadId={reviewThread} /></FileRefContext.Provider>
          </div>
        </div>
      </aside>)}
      </div>
    </div>
  );
}


// DetailSkeleton holds the layout of an issue or pull request while GitHub answers:
// header, actions, description and a few conversation messages.
function DetailSkeleton() {
  const bar = "rounded bg-slate-200 motion-safe:animate-pulse dark:bg-raised";
  return (
    <div role="status" aria-label="Cargando" className="space-y-3">
      <Card className="space-y-3">
        <div className="flex items-start gap-3">
          <div className={`h-6 w-16 rounded-full ${bar}`} />
          <div className="min-w-0 flex-1 space-y-2"><div className={`h-5 w-3/4 ${bar}`} /><div className={`h-3 w-1/3 ${bar}`} /></div>
        </div>
        <div className="flex flex-wrap gap-2">{[0, 1, 2, 3, 4].map((i) => <div key={i} className={`size-9 rounded-lg ${bar}`} />)}<div className={`ml-auto h-9 w-28 rounded-lg ${bar}`} /></div>
        <div className="flex items-center gap-2 border-t border-slate-100 pt-3 dark:border-border">{[0, 1, 2].map((i) => <div key={i} className={`size-6 rounded-full ${bar}`} />)}<div className={`h-3 w-24 ${bar}`} /></div>
        <div className="space-y-2 border-t border-slate-100 pt-3 dark:border-border">{[92, 85, 97, 60, 78].map((w, i) => <div key={i} className={`h-3 ${bar}`} style={{ width: `${w}%` }} />)}</div>
      </Card>
      {[0, 1, 2].map((k) => (
        <Card key={k} className="space-y-2">
          <div className="flex items-center gap-2"><div className={`size-7 rounded-full ${bar}`} /><div className={`h-3 w-28 ${bar}`} /><div className={`ml-auto h-3 w-16 ${bar}`} /></div>
          {[88, 70, k === 1 ? 45 : 80].map((w, i) => <div key={i} className={`h-3 ${bar}`} style={{ width: `${w}%`, animationDelay: `${k * 0.15}s` }} />)}
        </Card>
      ))}
    </div>
  );
}

// ReviewLaunch picks the agent of the pull request's side chat.
function ReviewLaunch({ n, busy, error, onClose, onLaunch }: { n: number; busy: boolean; error: unknown; onClose: () => void; onLaunch: (l: ReturnType<typeof useLaunchForm>["value"]) => void }) {
  const form = useLaunchForm({ section: "pull-review" });
  return (
    <Modal title={`Crear el hilo de revisión de #${n}`} onClose={onClose}>
      {form.fields}
      <p className="text-xs text-slate-500 dark:text-muted">Se crea un hilo para tus consultas sobre esta PR, en la copia local del repositorio. El agente no modifica nada salvo que se lo pidas.</p>
      <ErrorText error={form.error ?? error} />
      <Button disabled={!form.ready || busy} onClick={() => { form.remember(); onLaunch(form.value); }}>{busy ? "Creando…" : "Crear hilo"}</Button>
    </Modal>
  );
}
