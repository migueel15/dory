import { askConfirm } from "../components/confirm";

export const internalImage = /^dory-image:([a-f0-9]{64})$/;

export function remoteImage(src: string) {
  if (!/^https:\/\//i.test(src) || /[\\\s]/.test(src)) return;
  try {
    const url = new URL(src);
    url.hash = "";
    if (!url.username && !url.password) return url;
  } catch { /* malformed URL */ }
}

export function localImage(src: string) {
  return !!src && !/^(?:[a-z][\w+.-]*:|\/\/)|\\/i.test(src.trim());
}

export async function readImage(src: string, thread?: string, document?: string, download = false, signal?: AbortSignal) {
  const hash = internalImage.exec(src)?.[1];
  const remote = remoteImage(src);
  if (!hash && !remote && (!thread || !localImage(src))) throw new Error("Ruta no permitida");
  const response = hash ? await fetch("/api/images/" + hash, { signal }) :
    await fetch(remote ? "/api/images/remote" : "/api/threads/" + encodeURIComponent(thread!) + "/image", {
      method: "POST", headers: { "Content-Type": "application/json" }, signal,
      body: JSON.stringify(remote ? { src: remote.href, download } : { src, document }),
    });
  if (!response.ok) throw new Error("Imagen no disponible");
  return response.blob();
}

export async function importImage(blob: Blob): Promise<string> {
  if (blob.size > 12 * 1024 * 1024) throw new Error("Máximo 12 MiB por imagen");
  // Check browser decoding too, including formats without a native Go decoder.
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
  } finally { URL.revokeObjectURL(url); }
  const response = await fetch("/api/images", {
    method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: blob,
  });
  if (!response.ok) throw new Error("Formato de imagen no admitido");
  return (await response.json()).src;
}

export function consent(host: string) {
  return askConfirm("¿Descargar desde " + host + "?\nEl servidor recibirá la IP de salida del nodo y la URL solicitada.", "Descargar", false);
}
