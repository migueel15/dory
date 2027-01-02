import { useCallback } from "react";
import { api, type Attachment } from "../../api/client";
import { openReference } from "../thread/open-reference";

export const isPdf = (file: { name: string; type?: string; mime?: string }) =>
  (file.type ?? file.mime) === "application/pdf" || /\.pdf$/i.test(file.name);

// useOpenPdfAttachment opens a PDF of a message, sent or still in the box.
export function useOpenPdfAttachment(threadId: string) {
  return useCallback((file: Pick<Attachment, "id" | "name">, local?: File) => {
    // A stored attachment has the id of its message before the name.
    const name = file.name.replace(/^run-[a-z0-9]{12}-\d{1,6}-/, "") || "documento.pdf";
    openReference({ thread: threadId, path: /\.pdf$/i.test(name) ? name : `${name}.pdf`, read: async () => {
      if (local) return local;
      const res = await fetch(api.attachmentUrl(threadId, file.id), { credentials: "include" }).catch(() => { throw new Error("Nodo no disponible."); });
      if (!res.ok) throw new Error("No se pudo abrir el archivo.");
      return res.blob();
    } });
  }, [threadId]);
}
