import { Paperclip } from "@phosphor-icons/react";
import { createContext, useContext } from "react";
import type { DraftQuote } from "../chat/quote-selection";

export type Reference = Omit<DraftQuote, "id">;
export const ReviewContext = createContext<((ref: Reference, added?: () => void) => void) | null>(null);

export function AttachReference({ text, className }: { text: string; className: string }) {
  const attach = useContext(ReviewContext);
  if (!attach || !text) return null;
  const label = "Añadir al borrador privado del agente";
  return (
    <button type="button" className={className} title={label} aria-label={label}
      onClick={() => attach({ text, reply: "" })}>
      <Paperclip className="size-4" />
    </button>
  );
}
