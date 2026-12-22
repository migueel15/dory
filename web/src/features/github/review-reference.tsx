import { Quotes } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { createContext, useContext } from "react";
import type { DraftQuote } from "../chat/quote-selection";

export type Reference = Omit<DraftQuote, "id">;
export const ReviewContext = createContext<((ref: Reference, added?: () => void) => void) | null>(null);

export function AttachReference({ text, className }: { text: string; className: string }) {
  const attach = useContext(ReviewContext);
  if (!attach || !text) return null;
  const label = "Citar en el borrador del agente";
  return (
    <button type="button" className={className} title={label} aria-label={label}
      onClick={() => attach({ text, reply: "" })}>
      <Icon icon={Quotes} className="size-4" />
    </button>
  );
}
