// What can be done with a file shown in Dory: an image, a video or an
// attachment. Each can… says whether this browser is able to.
export type ShownFile = { url: string; name: string; image?: boolean };

declare global {
  interface Window { __doryFile?: (piece?: number) => string }
}

// The WebView of the Android app ignores download links, has no Web Share, opens
// no tabs and says it copied an image when it did not. The app itself saves,
// shares and copies, and tells the result, unless it is an old one.
export const inApp = () => "DoryAndroid" in window;
const appTakesFiles = () => typeof window.DoryAndroid?.takeFile === "function";

// A multiple of 3, so the pieces in Base64 have no padding between them.
const PIECE = 3 * 512 * 1024;

// The app reads the file from this page piece by piece (page-files.kt).
async function giveToApp(file: ShownFile, use: "save" | "share" | "copy") {
  const blob = await read(file);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const offer = (piece?: number) => {
    if (piece === undefined) return JSON.stringify({ name: fileName(file, blob), mime: blob.type.split(";")[0], size: bytes.length });
    const part = bytes.subarray(piece * PIECE, (piece + 1) * PIECE);
    let text = "";
    for (let i = 0; i < part.length; i += 0x8000) text += String.fromCharCode(...part.subarray(i, i + 0x8000));
    // After the last piece the app asks no more: the memory is free again.
    if (!part.length && window.__doryFile === offer) delete window.__doryFile;
    return btoa(text);
  };
  window.__doryFile = offer;
  window.DoryAndroid?.takeFile?.(use);
}

async function read({ url }: ShownFile) {
  const response = await fetch(url);
  if (!response.ok) throw new Error("Archivo no disponible");
  return response.blob();
}
// A name without extension, like the text of an image, takes that of its type.
const fileName = ({ name }: ShownFile, blob: Blob) =>
  /\.\w+$/.test(name) ? name : `${name}.${blob.type.split("/")[1]?.split(/[+;]/)[0] || "bin"}`;

export const canDownload = () => !inApp() || appTakesFiles();
export async function download(file: ShownFile) {
  if (inApp()) return giveToApp(file, "save");
  const { url, name } = file;
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
}

export const canOpenTab = ({ url }: ShownFile) => !inApp() && !url.startsWith("blob:");
export const openTab = ({ url }: ShownFile) => void window.open(url, "_blank", "noopener");

async function toPng(url: string) {
  const image = new Image();
  image.src = url;
  await image.decode();
  const canvas = document.createElement("canvas");
  // A vector image may have no size of its own.
  canvas.width = image.naturalWidth || 1024;
  canvas.height = image.naturalHeight || 1024;
  canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise<Blob>((resolve, reject) => canvas.toBlob((png) => (png ? resolve(png) : reject(new Error("Imagen no válida"))), "image/png"));
}
export const canCopyImage = ({ image }: ShownFile) => !!image && (inApp() ? appTakesFiles() : window.isSecureContext && typeof ClipboardItem === "function" && !!navigator.clipboard?.write);
// The clipboard takes only PNG. It gets the promise, not its result, because
// Safari forgets the click while it waits.
export const copyImage = (file: ShownFile) =>
  inApp() ? giveToApp(file, "copy") : navigator.clipboard.write([new ClipboardItem({ "image/png": toPng(file.url) })]);

export function canShare() {
  if (inApp()) return appTakesFiles();
  try { return !!navigator.canShare?.({ files: [new File(["a"], "a.png", { type: "image/png" })] }); } catch { return false; }
}
export async function share(file: ShownFile) {
  if (inApp()) return giveToApp(file, "share");
  const blob = await read(file);
  try {
    await navigator.share({ files: [new File([blob], fileName(file, blob), { type: blob.type })] });
  } catch (error) {
    if (!(error instanceof DOMException && error.name === "AbortError")) throw error;
  }
}
