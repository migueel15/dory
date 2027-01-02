import { ArrowUp, CircleNotch, PencilSimple } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, type Artifact } from "../../api/client";
import { ErrorText, iconButton } from "../../components/ui";
import { mobileSendButton } from "../composer/mobile-composer";
import { useMobile } from "../../lib/use-mobile";
import { DictationMic } from "../composer/dictation-ui";
import { useLocalDictation } from "../composer/local-dictation";
import { formatArtifactRef } from "../chat/message-quotes";

export const artifactSidePillButton =
  "inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition disabled:opacity-40";
export const artifactSidePillIdle =
  "text-slate-600 hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-raised dark:hover:text-text";
export const artifactSidePillActive =
  "bg-slate-200/90 text-slate-900 dark:bg-raised dark:text-text";

export function artifactRefLine(a: Pick<Artifact, "id" | "title" | "kind">, extra?: string) {
  return formatArtifactRef(a, extra);
}

// ArtifactQuickMessageBox is the minimalist floating box used in artifact side
// panels to send a quick message (or dictation) straight to the thread.
export function ArtifactQuickMessageBox({
  placeholder,
  busy,
  onSend,
  onClose,
}: {
  placeholder?: string;
  busy: boolean;
  onSend: (text: string) => Promise<void>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState("");
  const mobile = useMobile();
  const formRef = useRef<HTMLFormElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (formRef.current && !formRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [onClose]);

  const submit = () => {
    if (draft.trim() && !busy) void onSend(draft);
  };
  const dictation = useLocalDictation(draft, setDraft, area, { onEnter: submit });

  return (
    <form
      ref={formRef}
      onSubmit={(e) => {
        e.preventDefault();
        if (dictation.active) {
          dictation.finishAndSubmit((t) => {
            if (t.trim() && !busy) void onSend(t);
          });
          return;
        }
        submit();
      }}
      className="pointer-events-auto flex w-full max-w-sm items-center gap-1 rounded-2xl max-sm:items-end max-sm:gap-3 max-sm:rounded-[1.75rem] max-sm:p-[9px] max-sm:pl-4 border border-slate-200/90 bg-white/95 py-1.5 pl-3 pr-1.5 shadow-xl shadow-slate-900/10 backdrop-blur-sm dark:border-border-strong dark:bg-surface/95 dark:shadow-black/50"
    >
      <textarea
        ref={area}
        autoFocus
        rows={1}
        data-panel-focus
        value={dictation.value}
        readOnly={dictation.active}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          } else if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            if (dictation.active) {
              dictation.finishAndSubmit((t) => {
                if (t.trim() && !busy) void onSend(t);
              });
            } else {
              submit();
            }
          }
        }}
        placeholder={dictation.active ? "Escuchando…" : placeholder ?? "Mensaje sobre este artefacto…"}
        className="min-w-0 flex-1 resize-none border-0 bg-transparent py-1 text-xs leading-5 max-sm:py-1.5 max-sm:text-[1.0625rem] max-sm:leading-6 text-slate-900 placeholder:text-slate-400 !outline-none focus:ring-0 dark:text-text dark:placeholder:text-muted"
      />
      <DictationMic round="phone" dictation={dictation} disabled={busy} />
      <button
        type="submit"
        disabled={(!draft.trim() && !dictation.active) || busy}
        aria-label="Enviar mensaje"
        className={mobile ? mobileSendButton : iconButton}
      >
        {busy ? <Icon icon={CircleNotch} className="size-4 animate-spin" /> : <Icon icon={ArrowUp} className="size-4" />}
      </button>
    </form>
  );
}

// ArtifactSidePill is the reusable floating toolbar for the artifact side panel:
// it provides a quick message box wired to the active thread + artifact reference,
// and lets each artifact kind plug in its own contextual actions.
export function ArtifactSidePill({
  threadId,
  artifact,
  placeholder,
  messageTitle,
  onSend,
  actions,
  above,
  onOpenMessage,
  align = "center",
}: {
  threadId: string;
  artifact: Pick<Artifact, "id" | "title" | "kind">;
  placeholder?: string;
  messageTitle?: string;
  onSend?: (text: string) => Promise<void>;
  actions?: ReactNode;
  above?: ReactNode;
  onOpenMessage?: () => void;
  align?: "center" | "right";
}) {
  const [msgOpen, setMsgOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const sendMessage = async (text: string) => {
    const body = text.trim();
    if (!body) return;
    setBusy(true);
    setError(null);
    try {
      if (onSend) {
        await onSend(body);
      } else {
        await api.send(threadId, `${artifactRefLine(artifact)}\n\n${body}`);
      }
      setMsgOpen(false);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const posClass =
    align === "right"
      ? "pill-in pointer-events-none absolute bottom-2.5 right-3 z-30 flex flex-col items-end gap-2 pl-3"
      : "pill-in pointer-events-none absolute inset-x-0 bottom-3 z-30 flex flex-col items-center gap-2 px-3";

  return (
    <div className={posClass}>
      {msgOpen && (
        <ArtifactQuickMessageBox
          busy={busy}
          onSend={sendMessage}
          onClose={() => setMsgOpen(false)}
          placeholder={placeholder ?? `Mensaje sobre «${artifact.title}»…`}
        />
      )}
      {above}
      {error ? (
        <div className="pointer-events-auto rounded-md bg-white/95 px-2 dark:bg-surface/95">
          <ErrorText error={error} />
        </div>
      ) : null}
      <div className="pointer-events-auto flex items-center gap-1 rounded-full border border-slate-200/90 bg-white/95 px-1.5 py-1 shadow-lg shadow-slate-900/10 backdrop-blur-sm dark:border-border-strong dark:bg-surface/95 dark:shadow-black/50">
        <button
          type="button"
          aria-pressed={msgOpen}
          onClick={() => {
            const next = !msgOpen;
            setMsgOpen(next);
            if (next) onOpenMessage?.();
          }}
          title={messageTitle ?? "Escribir un mensaje sobre este artefacto"}
          className={`${artifactSidePillButton} ${msgOpen ? artifactSidePillActive : artifactSidePillIdle}`}
        >
          <Icon icon={PencilSimple} className="size-3.5" />
          <span>Mensaje</span>
        </button>
        {actions ? (
          <>
            <div className="h-4 w-px bg-slate-200 dark:bg-border-strong" />
            {actions}
          </>
        ) : null}
      </div>
    </div>
  );
}
