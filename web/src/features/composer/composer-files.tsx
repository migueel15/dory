import { useRef, useState } from "react";
import { Camera, FilePdf, FileText, Image, Paperclip, UploadSimple, X } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import type { Attachment } from "../../api/client";
import { Sheet } from "../../components/sheet";
import { useMobile } from "../../lib/use-mobile";
import { ComposerMenuItem } from "./composer-menu";
import { errMsg, iconButton, uuid } from "../../components/ui";
import { isPdf } from "../artifacts/use-open-pdf";

export type DraftFile = { key: string; file?: File; name: string; mime: string; preview: string; done?: Attachment; error?: string };

export type ComposerFilesOptions = {
  initial?: Attachment[];
  initialFiles?: File[];
  previewUrl?: (attachment: Attachment) => string;
  // openPdf shows an attached PDF in the thread's viewer; without it, in a new tab.
  openPdf?: (attachment: { id: string; name: string }, local?: File) => void;
  round?: boolean;
};

export const revokePreview = (preview: string) => {
  if (preview.startsWith("blob:")) URL.revokeObjectURL(preview);
};

// useComposerFiles holds the files of a message box: pasted, dropped or
// picked. With upload, each file goes up as soon as it is added (a thread
// that exists); without it they wait for the box to send them.
export function useComposerFiles(upload?: (file: File) => Promise<Attachment>, options?: ComposerFilesOptions) {
  const [files, setFiles] = useState<DraftFile[]>(() => [
    ...(options?.initial ?? []).map((done) => ({
      key: done.id,
      name: done.name,
      mime: done.mime,
      preview: options?.previewUrl?.(done) ?? "",
      done,
    })),
    ...(options?.initialFiles ?? []).map((file) => ({
      key: uuid(),
      file,
      name: file.name,
      mime: file.type,
      preview: URL.createObjectURL(file),
    })),
  ]);
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const add = (list: FileList | File[]) => {
    for (const file of Array.from(list)) {
      const key = uuid();
      const named = file.name ? file : new File([file], `imagen-${new Date().toISOString().slice(11, 19).replace(/:/g, "")}.png`, { type: file.type });
      setFiles((fs) => [...fs, { key, file: named, name: named.name, mime: named.type, preview: URL.createObjectURL(named) }]);
      upload?.(named).then(
        (done) => setFiles((fs) => fs.map((f) => (f.key === key ? { ...f, done } : f))),
        (e: unknown) => setFiles((fs) => fs.map((f) => (f.key === key ? { ...f, error: errMsg(e) || "No se pudo subir" } : f))),
      );
    }
  };
  const remove = (key: string) => setFiles((fs) => fs.filter((f) => { if (f.key === key) revokePreview(f.preview); return f.key !== key; }));
  const clear = () => setFiles((fs) => { fs.forEach((f) => revokePreview(f.preview)); return []; });
  const uploading = !!upload && files.some((f) => !f.done && !f.error);
  const hasFiles = (e: React.DragEvent) => e.dataTransfer.types.includes("Files");
  // Props for the box's form: drop and paste add files.
  const formProps = {
    onDragEnter: (e: React.DragEvent) => { if (hasFiles(e)) { e.preventDefault(); setDragging(true); } },
    onDragOver: (e: React.DragEvent) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; setDragging(true); } },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
    },
    onDrop: (e: React.DragEvent) => {
      setDragging(false);
      if (e.dataTransfer.files.length) { e.preventDefault(); add(e.dataTransfer.files); }
    },
    onPaste: (e: React.ClipboardEvent) => {
      // Screenshots often come only as clipboard items, not in .files.
      const fs = Array.from(e.clipboardData.items).flatMap((i) => { const f = i.kind === "file" ? i.getAsFile() : null; return f ? [f] : []; });
      if (fs.length) { e.preventDefault(); add(fs); }
    },
  };
  const openPdf = options?.openPdf;
  const tray = (files.length > 0 || dragging) && (
    <div className="flex flex-wrap gap-2 px-3 pt-3">
      {files.map((f) => (
        <div key={f.key} title={f.error ?? f.name} className={`group relative size-14 shrink-0 overflow-hidden rounded-xl border bg-slate-50 dark:bg-raised ${f.error ? "border-danger-border" : "border-slate-200 dark:border-border"}`}>
          <a href={f.preview} target="_blank" rel="noreferrer" aria-label={`Ver ${f.name}`} className={`block size-14 ${isPdf(f) && openPdf ? "cursor-pointer" : "cursor-zoom-in"}`}
            onClick={isPdf(f) && openPdf ? (e) => { e.preventDefault(); openPdf({ id: f.done?.id ?? f.key, name: f.name }, f.file); } : undefined}>
            {f.mime.startsWith("image/") ? <img src={f.preview} alt="" className="size-14 shrink-0 object-cover" /> : <span className="grid size-14 shrink-0 place-items-center text-slate-400 dark:text-muted"><Icon icon={isPdf(f) ? FilePdf : FileText} className={`size-6 ${isPdf(f) ? "text-artifact-pdf" : ""}`} /></span>}
          </a>
          {f.error && <span className="absolute inset-x-0 bottom-0 bg-danger text-center text-[0.5625rem] font-medium text-white">Error</span>}
          {upload && !f.done && !f.error && <span className="absolute inset-0 grid place-items-center bg-white/60 dark:bg-black/40"><span className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent" /></span>}
          <button type="button" onClick={() => remove(f.key)} aria-label={`Quitar ${f.name}`} className="absolute right-1 top-1 grid size-5 place-items-center rounded-full bg-slate-900/70 text-white transition-opacity hover:bg-slate-900 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100"><Icon icon={X} className="size-3" /></button>
        </div>
      ))}
      {dragging && (
        <div
          aria-label="Soltar archivos para adjuntar"
          className="pointer-events-none grid size-14 shrink-0 place-items-center rounded-xl border border-dashed border-accent-mark bg-accent-mark/5 text-accent-mark dark:bg-accent-mark/10"
        >
          <Icon icon={UploadSimple} className="size-5" />
        </div>
      )}
    </div>
  );
  const roundAttach = "grid size-9 shrink-0 place-items-center rounded-full bg-slate-100 text-slate-600 transition-colors hover:bg-slate-200 hover:text-slate-900 dark:bg-raised dark:text-text-secondary dark:hover:bg-white/10 dark:hover:text-white";
  const attachClass = options?.round ? roundAttach : iconButton;
  // Phones say where the file comes from. The input lives outside the menu,
  // which is gone by the time the camera or the picker answers.
  const mobile = useMobile();
  const [choosing, setChoosing] = useState(false);
  const source = useRef<HTMLInputElement>(null);
  const pickFrom = (from: "camera" | "photos" | "files") => {
    source.current?.remove();
    const input = document.createElement("input");
    input.type = "file";
    input.hidden = true;
    input.multiple = from !== "camera";
    if (from !== "files") input.accept = "image/*";
    if (from === "camera") input.setAttribute("capture", "environment");
    input.onchange = () => { if (input.files) add(input.files); input.remove(); };
    document.body.append(input);
    source.current = input;
    input.click();
  };
  const sources = mobile
    ? [["camera", "Cámara", Camera], ["photos", "Fotos", Image], ["files", "Archivos", UploadSimple]] as const
    : [["files", "Adjuntar archivos", Paperclip]] as const;
  const attachItems = (close: () => void) => sources.map(([from, label, icon]) => <ComposerMenuItem key={from} icon={icon} label={label} onClick={() => { close(); pickFrom(from); }} />);
  const attachButton = mobile ? <>
    <button type="button" onClick={() => setChoosing(true)} aria-label="Adjuntar" aria-haspopup="dialog" className={roundAttach}>
      <Icon icon={Paperclip} className="size-[1.375rem]" />
    </button>
    {choosing && <Sheet title="Adjuntar" onClose={() => setChoosing(false)}>{attachItems(() => setChoosing(false))}</Sheet>}
  </> : <>
    <input ref={picker} type="file" multiple hidden onChange={(e) => { if (e.target.files) add(e.target.files); e.target.value = ""; }} />
    <button type="button" onClick={() => picker.current?.click()} title="Adjuntar imágenes o ficheros" aria-label="Adjuntar" className={attachClass}>
      <Icon icon={Paperclip} className="size-4" />
    </button>
  </>;
  return { files, add, remove, clear, replace: setFiles, uploading, formProps, tray, attachButton, attachItems };
}
