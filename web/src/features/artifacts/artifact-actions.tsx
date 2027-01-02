import { createContext, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState, type Dispatch, type ReactNode, type RefObject, type SetStateAction } from "react";
import { api, type Artifact } from "../../api/client";
import { uuid } from "../../components/ui";
import type { ZoneCommentSubmission } from "../../components/zone-comment";
import { addDraftQuote, editDraftQuote, removeDraftQuotes, useDraftQuotes } from "../../lib/draft-quotes";
import { formatArtifactQuote } from "../chat/artifact-quote";
import type { QuoteMark } from "../chat/quote-selection";
import { submitZoneComment, zoneFiles } from "../chat/zone-comment-submit";
import { formatZoneQuote } from "../chat/zone-quote";

// A comment added to the message and not sent yet.
export type PendingComment = { id: string; label: string; reply: string; mark?: QuoteMark };
export type FirstComment = PendingComment & { message: (reply: string) => string; files: File[] };
type Mode = ZoneCommentSubmission["mode"];
type FirstHandler = (mode: Mode, comment: FirstComment) => Promise<void>;
type ArtifactActions = {
  active: boolean;
  setActive: (active: boolean) => void;
  zone: (submission: ZoneCommentSubmission, mark?: QuoteMark) => Promise<void>;
  quote: (mode: Mode, artifact: Artifact, text: string, reply: string, mark?: QuoteMark) => Promise<void>;
  pending: PendingComment[];
  edit: (id: string, reply: string) => void;
  remove: (id: string) => void;
  first: RefObject<FirstHandler | null>;
  firstComments: FirstComment[];
  setFirstComments: Dispatch<SetStateAction<FirstComment[]>>;
};

const Context = createContext<ArtifactActions | null>(null);

// The viewer and its composer share a target. Two views of the same artifact
// can belong to different threads and must never toggle each other.
export function ArtifactActionScope({ threadId, children }: { threadId?: string; children: ReactNode }) {
  const [active, setActive] = useState(false);
  const first = useRef<FirstHandler | null>(null);
  const [firstComments, setFirstComments] = useState<FirstComment[]>([]);
  const quotes = useDraftQuotes(threadId ?? "");
  const pending = useMemo<PendingComment[]>(() => threadId
    ? quotes.map(({ id, text, reply, mark, zone }) => ({ id, label: zone?.label ?? text, reply, mark }))
    : firstComments, [threadId, quotes, firstComments]);
  useEffect(() => { setActive(false); setFirstComments([]); }, [threadId]);
  const edit = (id: string, reply: string) => threadId
    ? editDraftQuote(threadId, id, reply)
    : setFirstComments((all) => all.map((c) => (c.id === id ? { ...c, reply } : c)));
  const remove = (id: string) => threadId
    ? removeDraftQuotes(threadId, [id])
    : setFirstComments((all) => all.filter((c) => c.id !== id));
  const start: FirstHandler = async (mode, comment) => {
    if (!first.current) throw new Error("Espera a que se cargue la caja de mensaje.");
    await first.current(mode, comment);
  };
  const zone = async (submission: ZoneCommentSubmission, mark?: QuoteMark) => {
    if (threadId) await submitZoneComment(threadId, submission, mark);
    else {
      const { mode, comment, rect, capture } = submission;
      await start(mode, {
        id: uuid(), label: capture.meta.label, reply: comment, mark,
        message: (reply) => formatZoneQuote({ ...capture.meta, rect, reply }),
        files: zoneFiles(capture),
      });
    }
    // Adding goes on, to mark several parts. With a finger the layer would keep
    // the page from scrolling to the next one, so there it ends.
    if (submission.mode === "send" || window.matchMedia("(pointer: coarse)").matches) setActive(false);
  };
  const quote = async (mode: Mode, { id, title }: Artifact, text: string, reply: string, mark?: QuoteMark) => {
    const message = (note: string) => formatArtifactQuote({ id, title, quote: text, reply: note });
    if (!threadId) await start(mode, { id: uuid(), label: text, reply, mark, message, files: [] });
    else if (mode === "send") await api.send(threadId, message(reply));
    else addDraftQuote(threadId, { id: uuid(), text, reply, mark, artifact: { id, title } });
    if (mode === "send") setActive(false);
  };
  return <Context.Provider value={{ active, setActive, zone, quote, pending, edit, remove, first, firstComments, setFirstComments }}>{children}</Context.Provider>;
}

export function useArtifactActions() {
  const comments = useContext(Context);
  if (!comments) throw new Error("Falta el contexto de comentarios del artefacto.");
  return comments;
}

type MarkOf<K extends QuoteMark["kind"]> = Extract<QuoteMark, { kind: K }>;
export type MarkedComment<K extends QuoteMark["kind"]> = PendingComment & { mark: MarkOf<K> };

// The comments waiting in the message that have a place on this artifact.
export function useMarkedComments<K extends QuoteMark["kind"]>(artifact: string | undefined, kind: K) {
  const { pending } = useArtifactActions();
  return useMemo(() => pending.filter((c): c is MarkedComment<K> => c.mark?.artifact === artifact && c.mark?.kind === kind), [pending, artifact, kind]);
}

const none: FirstComment[] = [];

// Until the first message there is no thread to upload to. NewThread owns
// the draft, model and environment, so both actions go through its composer.
export function useFirstArtifactComment(handler: FirstHandler) {
  const comments = useContext(Context);
  useImperativeHandle(comments?.first ?? null, () => handler);
}

export function useFirstComments(): [FirstComment[], Dispatch<SetStateAction<FirstComment[]>>] {
  const comments = useContext(Context);
  return [comments?.firstComments ?? none, comments?.setFirstComments ?? (() => {})];
}
