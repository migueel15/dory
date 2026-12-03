import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowUp, Plus, X } from "@phosphor-icons/react";
import { autosizeTextarea } from "../../features/composer/composer-styles";
import { Button, ErrorText } from "../ui";

export type ZoneCommentBoxProps = {
  // Anchor rectangle in viewport (client) coordinates of the selected zone.
  anchor: DOMRect;
  // Short context line shown at the top (e.g. "Navegador · 320×180 px").
  contextLine: string;
  busy?: boolean;
  error?: unknown;
  onSend: (comment: string) => void;
  onAdd: (comment: string) => void;
  onCancel: () => void;
};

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

  useLayoutEffect(() => {
    const area = inputRef.current;
    if (area) autosizeTextarea(area, 160);
  }, [comment]);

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

  const canSubmit = !busy;
  const submitSend = () => {
    if (canSubmit) onSend(comment.trim());
  };
  const submitAdd = () => {
    if (canSubmit) onAdd(comment.trim());
  };

  return createPortal(
    <div
      ref={boxRef}
      data-zone-comment-ui
      role="dialog"
      aria-label="Comentar zona seleccionada"
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
        }
      }}
      className="fixed z-50 w-[min(22rem,calc(100vw-1rem))] rounded-xl border border-slate-200 bg-white p-3 shadow-lg dark:border-border-strong dark:bg-surface"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="min-w-0 truncate text-xs text-slate-500 dark:text-muted" title={contextLine}>
          {contextLine}
        </span>
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          title="Cancelar (Esc)"
          aria-label="Cancelar comentario de zona"
          className="grid size-6 shrink-0 place-items-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40 dark:text-muted dark:hover:bg-raised dark:hover:text-white"
        >
          <X weight="regular" className="size-3.5" />
        </button>
      </div>

      <textarea
        ref={inputRef}
        rows={2}
        value={comment}
        disabled={busy}
        onChange={(e) => setComment(e.target.value)}
        placeholder="¿Qué quieres preguntar sobre esta zona?"
        aria-label="Comentario sobre la zona"
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
            e.preventDefault();
            submitSend();
          }
        }}
        className="max-h-40 w-full resize-none overflow-y-auto rounded-lg border border-slate-200 bg-slate-50/70 px-2.5 py-2 text-sm leading-5 text-slate-900 placeholder:text-slate-400 focus:border-slate-400 focus:outline-none disabled:opacity-50 dark:border-border dark:bg-raised/60 dark:text-text dark:placeholder:text-muted dark:focus:border-border-strong"
      />

      {Boolean(error) && (
        <div className="mt-1.5">
          <ErrorText error={error} />
        </div>
      )}

      <div className="mt-2.5 flex items-center justify-end gap-1.5">
        <Button
          type="button"
          variant="ghost"
          disabled={!canSubmit}
          onClick={submitAdd}
          className="!min-h-0 !px-2.5 !py-1 !text-xs"
          title="Añadir esta zona al cuadro de mensaje"
        >
          <Plus weight="regular" className="size-3.5" />
          Añadir al mensaje
        </Button>
        <Button
          type="button"
          variant="default"
          disabled={!canSubmit}
          onClick={submitSend}
          className="!min-h-0 !px-2.5 !py-1 !text-xs"
          title="Enviar ahora (⌘/Ctrl+↵)"
        >
          {busy ? (
            <span className="size-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" />
          ) : (
            <ArrowUp weight="regular" className="size-3.5" />
          )}
          Enviar
        </Button>
      </div>
    </div>,
    document.body,
  );
}
