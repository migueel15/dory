import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowUp, Plus, X } from "@phosphor-icons/react";
import { Icon } from "../icon";
import { autosizeTextarea } from "../../features/composer/composer-styles";
import { DictationMic, DictationPreview } from "../../features/composer/dictation-ui";
import { useLocalDictation } from "../../features/composer/local-dictation";
import { ErrorText, iconButton } from "../ui";

export type ZoneCommentBoxProps = {
  // Anchor rectangle in viewport (client) coordinates of the selected zone.
  anchor: DOMRect;
  // Short source label shown at the top (e.g. "Navegador").
  contextLine: string;
  busy?: boolean;
  error?: unknown;
  onSend: (comment: string) => void;
  onAdd: (comment: string) => void;
  onCancel: () => void;
};

const actionBtn =
  "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:text-text-secondary dark:hover:bg-raised";

export function ZoneCommentBox({
  anchor,
  contextLine,
  busy = false,
  error,
  onSend,
  onAdd,
  onCancel,
}: ZoneCommentBoxProps) {
  const [comment, setComment] = useState("");
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const dictation = useLocalDictation(comment, setComment, inputRef, { panelShortcut: true });
  const showingDictation = !!dictation.preview;

  useLayoutEffect(() => {
    const area = inputRef.current;
    if (area && !showingDictation) autosizeTextarea(area, 160);
  }, [comment, showingDictation]);

  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const place = () => {
      const margin = 8;
      const vw = document.documentElement.clientWidth;
      const vh = document.documentElement.clientHeight;
      const w = box.offsetWidth;
      const h = box.offsetHeight;

      // Prefer anchored to the bottom-right corner of the selection, falling back
      // inside the viewport if it would overflow.
      let left = anchor.right + margin;
      if (left + w + margin > vw) {
        left = anchor.right - w;
      }
      if (left < margin) {
        left = Math.max(margin, Math.min(anchor.left, vw - w - margin));
      }

      let top = anchor.bottom + margin;
      if (top + h + margin > vh) {
        top = anchor.top - h - margin;
      }
      if (top < margin) {
        top = Math.max(margin, vh - h - margin);
      }

      box.style.left = `${Math.round(left)}px`;
      box.style.top = `${Math.round(top)}px`;
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(box);
    window.addEventListener("resize", place);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [anchor]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const canSubmit = !busy && dictation.phase !== "finishing";
  const runAction = (fn: (text: string) => void) => {
    if (!canSubmit) return;
    if (dictation.active) {
      dictation.finishAndSubmit((draft) => fn(draft.trim()));
    } else {
      fn(comment.trim());
    }
  };
  const submitSend = () => runAction(onSend);
  const submitAdd = () => runAction(onAdd);

  return createPortal(
    <div
      ref={boxRef}
      data-zone-comment-ui
      data-dictation-panel
      role="dialog"
      aria-label="Comentar zona seleccionada"
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.nativeEvent.isComposing && !dictation.active) {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
        }
      }}
      className="fixed z-50 w-[min(24rem,calc(100vw-1rem))] rounded-xl border border-slate-200 bg-white p-3 shadow-lg dark:border-border-strong dark:bg-surface"
    >
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="min-w-0 truncate text-[11px] font-medium text-slate-500 dark:text-muted" title={contextLine}>
          {contextLine}
        </span>
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          title="Cancelar (Esc)"
          aria-label="Cancelar comentario de zona"
          className="grid size-6 shrink-0 place-items-center rounded-md text-slate-500 hover:text-slate-900 disabled:opacity-40 dark:text-muted dark:hover:text-white"
        >
          <Icon icon={X} className="size-3.5" />
        </button>
      </div>

      <div className="flex items-end gap-1.5">
        {dictation.preview && (
          <DictationPreview
            value={dictation.value}
            range={dictation.preview}
            className="min-w-0 flex-1 !max-h-36 !px-1 !py-1.5 !text-sm !leading-5"
          />
        )}
        <textarea
          ref={inputRef}
          rows={1}
          value={dictation.value}
          readOnly={dictation.active}
          disabled={busy}
          onChange={(e) => setComment(e.target.value)}
          placeholder={dictation.active ? "" : "Escribe un comentario…"}
          aria-label="Comentario sobre la zona"
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submitSend();
            }
          }}
          className={
            showingDictation
              ? "sr-only"
              : "max-h-36 min-w-0 flex-1 resize-none overflow-y-auto bg-transparent px-1 py-1.5 text-sm leading-5 text-slate-900 placeholder:text-slate-400 outline-none! focus-visible:outline-none! disabled:opacity-50 dark:text-text dark:placeholder:text-muted"
          }
        />
        <DictationMic round="phone" dictation={dictation} disabled={busy} />
      </div>

      <div className="mt-2 flex items-center justify-end gap-1 border-t border-slate-100 pt-2 dark:border-border/70">
        <button
          type="button"
          disabled={!canSubmit}
          onClick={submitAdd}
          className={actionBtn}
          title="Añadir esta zona al cuadro de mensaje"
        >
          <Icon icon={Plus} className="size-3.5" />
          Añadir al mensaje
        </button>
        <button
          type="button"
          disabled={!canSubmit}
          onClick={submitSend}
          className={`${iconButton} !bg-slate-900 !text-white hover:!bg-slate-700 dark:!bg-accent dark:hover:!bg-accent-hover`}
          title="Enviar ahora (⌘/Ctrl+↵)"
          aria-label="Enviar comentario"
        >
          {busy ? (
            <span className="size-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" />
          ) : (
            <Icon icon={ArrowUp} className="size-4" />
          )}
        </button>
      </div>

      <ErrorText error={error ?? dictation.error} />
    </div>,
    document.body,
  );
}
