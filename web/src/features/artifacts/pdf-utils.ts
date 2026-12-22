import type { PDFDocumentProxy } from "pdfjs-dist";
import { api } from "../../api/client";
import { uuid } from "../../components/ui";
import { filesApi } from "../../lib/files/client";
import { events, type PdfUploadStatus } from "../../lib/store";
import { showPanelTab } from "../thread/side-panel";

let pdfjsPromise: Promise<typeof import("pdfjs-dist")> | null = null;

export async function loadPdfJs() {
  if (!pdfjsPromise) {
    pdfjsPromise = Promise.all([
      import("pdfjs-dist"),
      import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
    ]).then(([pdfjs, worker]) => {
      pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
      return pdfjs;
    });
  }
  return pdfjsPromise;
}

export async function openPdfDocument(src: string | ArrayBuffer | Uint8Array): Promise<PDFDocumentProxy> {
  const pdfjs = await loadPdfJs();
  const task = typeof src === "string"
    ? pdfjs.getDocument({ url: src, withCredentials: true })
    : pdfjs.getDocument({ data: src instanceof Uint8Array ? src : new Uint8Array(src) });
  return task.promise;
}

export async function extractPdfText(
  data: ArrayBuffer,
  onProgress?: (done: number, total: number) => void,
): Promise<{ pages: number; body: string }> {
  const doc = await openPdfDocument(data);
  try {
    const total = doc.numPages;
    const chunks: string[] = [];
    for (let i = 1; i <= total; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      const lines: string[] = [];
      let current = "";
      for (const item of content.items) {
        if (!("str" in item)) continue;
        current += item.str;
        if ("hasEOL" in item && item.hasEOL) {
          lines.push(current.trimEnd());
          current = "";
        } else if (item.str && !item.str.endsWith(" ")) {
          current += " ";
        }
      }
      if (current.trim()) lines.push(current.trimEnd());
      const text = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
      chunks.push(`<!-- page ${i} -->\n${text}`);
      onProgress?.(i, total);
    }
    // Respect server body limit (~900 KiB safety margin)
    let body = chunks.join("\n\n");
    if (body.length > 900_000) {
      body = body.slice(0, 900_000) + "\n\n<!-- truncated -->";
    }
    return { pages: total, body };
  } finally {
    await (doc as { destroy?: () => Promise<void> }).destroy?.();
  }
}

export async function uploadPdfArtifact(opts: {
  file: File;
  threadId: string;
  projectId: string | null;
}): Promise<string> {
  const { file, threadId, projectId } = opts;
  const uploadId = uuid();
  const emit = (patch: Partial<PdfUploadStatus>) => {
    events.pdfUpload.emit({ id: uploadId, threadId, fileName: file.name, phase: "uploading", ...patch });
  };
  emit({ phase: "uploading" });
  try {
    const [{ blob, size }, existingList] = await Promise.all([
      api.artifacts.uploadPdf(file),
      api.artifacts.list({ kind: "pdf" }),
    ]);
    const existing = existingList.find((a) => {
      const meta = a.metadata as { blob?: string } | undefined;
      return meta?.blob === blob && (!a.project_id || !projectId || a.project_id === projectId);
    });
    if (existing) {
      await api.artifacts.link(threadId, existing.id);
      const pages = (existing.metadata as { pages?: number } | undefined)?.pages;
      emit({ phase: "done", pages, extractedPages: pages, artifactId: existing.id });
      showPanelTab(threadId, "artifacts", { artifact: existing.id, full: false, page: 1, visiblePages: [1] });
      return existing.id;
    }
    const buf = await file.arrayBuffer();
    emit({ phase: "extracting", extractedPages: 0 });
    const { pages, body } = await extractPdfText(buf, (done, total) => {
      emit({ phase: "extracting", extractedPages: done, pages: total });
    });
    const title = file.name.replace(/\.pdf$/i, "").trim() || "Documento PDF";
    const created = await api.artifacts.create({
      kind: "pdf",
      title,
      body,
      project_id: projectId,
      thread_id: threadId,
      metadata: { blob, size, file_name: file.name, pages },
    });
    emit({ phase: "done", pages, extractedPages: pages, artifactId: created.id });
    showPanelTab(threadId, "artifacts", { artifact: created.id, full: false, page: 1, visiblePages: [1] });
    return created.id;
  } catch (err) {
    emit({ phase: "error", error: err instanceof Error ? err.message : String(err) });
    throw err;
  }
}

const opening = new Set<string>();

// openPdfFile opens the artifact of a PDF of the computer of the thread, and
// makes it the first time. A file that cannot be read gives false.
export async function openPdfFile(threadId: string, projectId: string | null, path: string): Promise<boolean> {
  const key = `${threadId}:${path}`;
  if (opening.has(key)) return true;
  opening.add(key);
  try {
    let file: File;
    try { file = await filesApi.pdf(threadId, path); } catch { return false; }
    // Its own banner tells the progress and the errors from here on.
    await uploadPdfArtifact({ file, threadId, projectId }).catch(() => {});
    return true;
  } finally {
    opening.delete(key);
  }
}

export async function renderPdfPageToPng(doc: PDFDocumentProxy, pageNum: number, scale = 1.5): Promise<File> {
  const page = await doc.getPage(pageNum);
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("No se pudo crear el contexto 2D");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, canvas, viewport }).promise;
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("No se pudo exportar la página"))), "image/png");
  });
  return new File([blob], `pagina-${pageNum}.png`, { type: "image/png" });
}

export function parsePdfPageBody(body: string): Map<number, string> {
  const map = new Map<number, string>();
  const re = /^<!--\s*page\s+(\d+)\s*-->\s*$/gm;
  const matches = [...body.matchAll(re)];
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i]!;
    const page = Number(m[1]);
    const start = (m.index ?? 0) + m[0].length;
    const end = i + 1 < matches.length ? (matches[i + 1]!.index ?? body.length) : body.length;
    map.set(page, body.slice(start, end).trim());
  }
  return map;
}

export function formatVisibleRange(pages: number[]): string {
  if (pages.length === 0) return "";
  const sorted = [...new Set(pages)].sort((a, b) => a - b);
  if (sorted.length === 1) return `${sorted[0]}`;
  return `${sorted[0]}–${sorted[sorted.length - 1]}`;
}

export function formatPdfPageContext(opts: {
  id: string;
  title: string;
  page: number;
  visiblePages?: number[];
}): string {
  const range = opts.visiblePages && opts.visiblePages.length > 1
    ? `, visibles ${formatVisibleRange(opts.visiblePages)}`
    : "";
  return `Sobre el artefacto «${opts.title}» (id: ${opts.id}, pdf): página actual ${opts.page}${range}`;
}
