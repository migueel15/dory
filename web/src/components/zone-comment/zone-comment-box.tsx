import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowUp, Plus, Trash, X } from "@phosphor-icons/react";
import { viewBox, watchViewport } from "../../lib/anchor";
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
  onSend?: (comment: string) => void;
  onAdd?: (comment: string) => void;
  onCancel: () => void;
  // A comment that already waits in the message: it is saved or removed.
  edit?: { comment: string; onSave: (comment: string) => void; onRemove: () => void };
};

// startOf anchors the box to the start of a wide row, and not beyond its end.
export const startOf = (row: Element) => {
  const { left, top, height } = row.getBoundingClientRect();
  return new DOMRect(left - 8, top, 0, height);
};

const actionBtn =
  "inline-flex h-8 max-sm:h-11 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:text-text-secondary dark:hover:bg-raised";

export function ZoneCommentBox({
  anchor,
  contextLine,
  busy = false,
  error,
  onSend,
  onAdd,
  onCancel,
  edit,
}: ZoneCommentBoxProps) {
  const [comment, setComment] = useState(edit?.comment ?? "");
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
      const view = viewBox();
      box.style.maxHeight = `${Math.max(0, view.bottom - view.top)}px`;
      const w = box.offsetWidth;
      const h = box.offsetHeight;
      // Dock to the visible bottom on phones. On desktop keep the comment
      // next to the selection, switching sides when it would leave the view.
      const dock = window.innerWidth < 640 || view.bottom < window.innerHeight - 150;
      let left = (view.left + view.right - w) / 2;
      let top = view.bottom - h;
      if (!dock) {
        left = anchor.right + 8;
        if (left + w > view.right) left = anchor.right - w;
        if (left < view.left) left = Math.max(view.left, Math.min(anchor.left, view.right - w));
        top = anchor.bottom + 8;
        if (top + h > view.bottom) top = anchor.top - h - 8;
        if (top < view.top) top = view.bottom - h;
      }
      box.style.left = `${Math.round(left)}px`;
      box.style.top = `${Math.round(top)}px`;
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(box);
    const unwatch = watchViewport(place);
    return () => {
      ro.disconnect();
      unwatch();
    };
  }, [anchor]);

  useEffect(() => {
    const area = inputRef.current;
    area?.focus({ preventScroll: true });
    area?.setSelectionRange(area.value.length, area.value.length);
  }, []);

  const canSubmit = !busy && dictation.phase !== "finishing";
  const runAction = (fn?: (text: string) => void) => {
    if (!canSubmit || !fn) return;
    if (dictation.active) {
      dictation.finishAndSubmit((draft) => fn(draft.trim()));
    } else {
      fn(comment.trim());
    }
  };
  const submitSend = () => runAction(edit ? edit.onSave : onSend);
  const submitAdd = () => runAction(onAdd);

  return createPortal(
    <div
      ref={boxRef}
      data-zone-comment-ui
      data-dictation-panel
      role="dialog"
      aria-label={edit ? "Editar comentario" : "Comentar zona seleccionada"}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.nativeEvent.isComposing && !dictation.active) {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
        }
      }}
      className="popup fixed z-50 w-[min(24rem,calc(100vw-1rem))] overflow-y-auto overscroll-contain p-3 max-sm:p-1.5"
    >
      <div className="mb-1.5 flex items-center justify-between gap-2 max-sm:mb-0 max-sm:pl-2">
        <span className="min-w-0 truncate text-[11px] font-medium text-slate-500 dark:text-muted" title={contextLine}>
          {contextLine}
        </span>
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          title="Cancelar (Esc)"
          aria-label={edit ? "Cerrar sin guardar" : "Cancelar comentario de zona"}
          className="grid size-6 max-sm:size-11 shrink-0 place-items-center rounded-md text-slate-500 hover:text-slate-900 disabled:opacity-40 dark:text-muted dark:hover:text-white"
        >
          <Icon icon={X} className="size-3.5" />
        </button>
      </div>

      <div className="flex items-end gap-1.5 max-sm:items-center max-sm:[&>span>button]:!h-11 max-sm:[&>span>button]:!min-w-11">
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
              : "max-h-36 min-w-0 flex-1 resize-none overflow-y-auto bg-transparent px-1 py-1.5 text-sm leading-5 max-sm:text-base max-sm:px-2 max-sm:py-2.5 text-slate-900 placeholder:text-slate-400 outline-none! focus-visible:outline-none! disabled:opacity-50 dark:text-text dark:placeholder:text-muted"
          }
        />
        <DictationMic round="phone" dictation={dictation} disabled={busy} />
      </div>

      <div className="mt-2 flex items-center justify-end gap-1 border-t border-slate-100 pt-2 max-sm:mt-1 max-sm:pt-1 dark:border-border/70">
        {edit ? <>
          <button type="button" disabled={busy} onClick={edit.onRemove} className={`${actionBtn} mr-auto`} title="Quitar este comentario del mensaje">
            <Icon icon={Trash} className="size-3.5" />
            Quitar
          </button>
          <button type="button" disabled={!canSubmit} onClick={submitSend} title="Guardar (⌘/Ctrl+↵)"
            className={`${actionBtn} px-3 !bg-slate-900 !text-white hover:!bg-slate-700 dark:!bg-accent dark:hover:!bg-accent-hover`}>
            Guardar
          </button>
        </> : <>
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
          className={`${iconButton} max-sm:!size-11 !bg-slate-900 !text-white hover:!bg-slate-700 dark:!bg-accent dark:hover:!bg-accent-hover`}
          title="Enviar ahora (⌘/Ctrl+↵)"
          aria-label="Enviar comentario"
        >
          {busy ? (
            <span className="size-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" />
          ) : (
            <Icon icon={ArrowUp} className="size-4" />
          )}
        </button>
        </>}
      </div>

      <ErrorText error={error ?? dictation.error} />
    </div>,
    document.body,
  );
}
