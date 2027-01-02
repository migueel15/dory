import { ChatCircle } from "@phosphor-icons/react";
import { useLayoutEffect, useRef, useState } from "react";
import { Icon } from "../../components/icon";
import { ZoneCommentBox } from "../../components/zone-comment";
import type { PixelRect } from "../../lib/zone-capture";
import { useArtifactActions, type PendingComment } from "./artifact-actions";

// A comment waiting in the message, with where its parts are in the layer.
export type PlacedMark = { comment: PendingComment; boxes: PixelRect[] };
// A page grows with the zoom, so its places are fractions of it.
type Unit = "px" | "%";

// QuoteMarks draws in gray the parts already added to the message. Each kind of
// artifact says where they are; only the icon takes clicks, to edit the comment.
export function QuoteMarks({ marks, unit = "px", className = "z-30" }: { marks: PlacedMark[]; unit?: Unit; className?: string }) {
  return (
    <div data-quote-marks className={`pointer-events-none absolute inset-0 ${className}`}>
      {marks.map((mark) => mark.boxes.length > 0 && <QuoteMark key={mark.comment.id} {...mark} unit={unit} />)}
    </div>
  );
}

function QuoteMark({ comment, boxes, unit }: PlacedMark & { unit: Unit }) {
  const { edit, remove } = useArtifactActions();
  const frame = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const { x, y, w, h } = boxes[0];
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => setAnchor(frame.current?.getBoundingClientRect() ?? null);
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, x, y, w, h]);
  const size = (n: number) => (unit === "%" ? `${n * 100}%` : `${n}px`);
  const close = () => { setOpen(false); setAnchor(null); };
  const label = comment.reply ? `Editar comentario: ${comment.reply}` : "Editar comentario";
  return <>
    {boxes.map((box, i) => (
      <div key={i} ref={i === 0 ? frame : undefined} data-quote-mark style={{ left: size(box.x), top: size(box.y), width: size(box.w), height: size(box.h) }}
        className="absolute rounded-sm border-2 border-dashed border-slate-400 bg-slate-500/5 shadow-[0_0_0_1px_var(--color-white)] dark:shadow-none">
        {i === 0 && (
          <button type="button" aria-label={label} title={comment.reply || "Editar comentario"} aria-expanded={open}
            onPointerDown={(e) => e.stopPropagation()} onClick={() => setOpen(true)}
            // On the border, and inside the view when the frame touches its top.
            style={{ top: unit === "%" ? -14 : Math.max(-14, -box.y) }}
            className="pointer-events-auto absolute right-2 grid size-6 cursor-pointer place-items-center rounded-full border border-slate-300 bg-white text-slate-600 shadow-sm before:absolute before:-inset-2.5 hover:text-slate-900 sm:before:hidden dark:border-border-strong dark:bg-raised dark:text-text-secondary dark:hover:text-white">
            <Icon icon={ChatCircle} weight="fill" className="size-3.5" />
          </button>
        )}
      </div>
    ))}
    {open && anchor && (
      <ZoneCommentBox anchor={anchor} contextLine={comment.label} onCancel={close}
        edit={{ comment: comment.reply, onSave: (reply) => { edit(comment.id, reply); close(); }, onRemove: () => remove(comment.id) }} />
    )}
  </>;
}
