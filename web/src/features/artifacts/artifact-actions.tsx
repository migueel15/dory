import { createContext, useContext, useEffect, useImperativeHandle, useRef, useState, type ReactNode, type RefObject } from "react";
import { api, type Artifact } from "../../api/client";
import { uuid } from "../../components/ui";
import type { ZoneCommentSubmission } from "../../components/zone-comment";
import { addDraftQuote } from "../../lib/draft-quotes";
import { formatArtifactQuote } from "../chat/artifact-quote";
import { submitZoneComment, zoneFiles } from "../chat/zone-comment-submit";
import { formatZoneQuote } from "../chat/zone-quote";

export type FirstComment = { label: string; message: string; files: File[] };
type Mode = ZoneCommentSubmission["mode"];
type FirstHandler = (mode: Mode, comment: FirstComment) => Promise<void>;
type ArtifactActions = {
  active: boolean;
  setActive: (active: boolean) => void;
  zone: (submission: ZoneCommentSubmission) => Promise<void>;
  quote: (mode: Mode, artifact: Artifact, text: string, reply: string) => Promise<void>;
  first: RefObject<FirstHandler | null>;
};

const Context = createContext<ArtifactActions | null>(null);

// The viewer and its composer share a target. Two views of the same artifact
// can belong to different threads and must never toggle each other.
export function ArtifactActionScope({ threadId, children }: { threadId?: string; children: ReactNode }) {
  const [active, setActive] = useState(false);
  const first = useRef<FirstHandler | null>(null);
  useEffect(() => setActive(false), [threadId]);
  const start: FirstHandler = async (mode, comment) => {
    if (!first.current) throw new Error("Espera a que se cargue la caja de mensaje.");
    await first.current(mode, comment);
  };
  const zone = async (submission: ZoneCommentSubmission) => {
    if (threadId) await submitZoneComment(threadId, submission);
    else {
      const { mode, comment, rect, capture } = submission;
      await start(mode, {
        label: comment || capture.meta.label,
        message: formatZoneQuote({ ...capture.meta, rect, reply: comment }),
        files: zoneFiles(capture),
      });
    }
    setActive(false);
  };
  const quote = async (mode: Mode, { id, title }: Artifact, text: string, reply: string) => {
    const message = formatArtifactQuote({ id, title, quote: text, reply });
    if (!threadId) await start(mode, { label: reply || text, message, files: [] });
    else if (mode === "send") await api.send(threadId, message);
    else addDraftQuote(threadId, { id: uuid(), text, reply, artifact: { id, title } });
    // Adding text goes on, to gather comments on several parts.
    if (mode === "send") setActive(false);
  };
  return <Context.Provider value={{ active, setActive, zone, quote, first }}>{children}</Context.Provider>;
}

export function useArtifactActions() {
  const comments = useContext(Context);
  if (!comments) throw new Error("Falta el contexto de comentarios del artefacto.");
  return comments;
}

// Until the first message there is no thread to upload to. NewThread owns
// the draft, model and environment, so both actions go through its composer.
export function useFirstArtifactComment(handler: FirstHandler) {
  const comments = useContext(Context);
  useImperativeHandle(comments?.first ?? null, () => handler);
}
