// One random id per live document, even for duplicated tabs. Only the routing
// half appears in notifications. A reload intentionally invalidates the id.
const captureClient = Array.from(crypto.getRandomValues(new Uint8Array(32)), (n) => n.toString(16).padStart(2, "0")).join("");
const target = captureClient.slice(0, 32);

const failures: { at_ms: number; line?: number; column?: number; unhandled_rejection?: boolean }[] = [];
function recordFailure(failure: typeof failures[number]) {
  failures.unshift(failure);
  if (failures.length > 10) failures.pop();
}
globalThis.window?.addEventListener("error", (e) => recordFailure({ at_ms: Date.now(), line: e.lineno, column: e.colno }));
globalThis.window?.addEventListener("unhandledrejection", () => recordFailure({ at_ms: Date.now(), unhandled_rejection: true }));
export const clientSnapshot = () => ({ window: captureClient, failures: [...failures] });

type CaptureDevices = MediaDevices & {
  setCaptureHandleConfig?: (config: { handle: string; permittedOrigins: string[] }) => void;
};
type CaptureTrack = MediaStreamTrack & { getCaptureHandle?: () => { handle: string } | null };

const devices = globalThis.navigator?.mediaDevices as CaptureDevices | undefined;
if (devices?.setCaptureHandleConfig && window.top === window && window.isSecureContext) {
  try { devices.setCaptureHandleConfig({ handle: target, permittedOrigins: [location.origin] }); } catch { /* unsupported context */ }
}

function androidImage(capture: () => void): Promise<string> {
  return new Promise((resolve) => {
    const finish = (data: string) => {
      clearTimeout(timer);
      delete window.__doryCapture;
      resolve(data);
    };
    const timer = setTimeout(() => finish(""), 10000);
    window.__doryCapture = finish;
    capture();
  });
}

async function shareTab(): Promise<Blob | null> {
  if (!devices?.getDisplayMedia || !devices.setCaptureHandleConfig) return null;
  const deadline = Date.now() + 40000;
  const stream = await new Promise<MediaStream | null>((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "m-auto max-w-sm rounded-xl bg-white p-5 text-slate-900 shadow-xl";
    dialog.textContent = "El agente solicita una captura de Dory. Selecciona esta pestaña. Se enviará una sola imagen de lo que ves.";
    const button = (label: string, action: () => void) => {
      const b = document.createElement("button");
      b.className = "mt-4 mr-3 rounded-lg bg-slate-100 px-3 py-2 text-sm";
      b.textContent = label;
      b.onclick = action;
      dialog.append(b);
    };
    const close = () => { clearTimeout(timer); dialog.remove(); };
    const cancel = () => { close(); resolve(null); };
    const timer = setTimeout(cancel, 35000);
    dialog.oncancel = cancel;
    button("Elegir pestaña", () => {
      close();
      resolve(devices.getDisplayMedia({ video: true, audio: false, preferCurrentTab: true } as DisplayMediaStreamOptions));
    });
    button("Cancelar", cancel);
    document.body.append(dialog);
    dialog.showModal();
  });
  if (!stream) return null;
  try {
    if (Date.now() >= deadline) return null;
    const track = stream.getVideoTracks()[0] as CaptureTrack;
    if (track.getCaptureHandle?.()?.handle !== target) return null;
    const video = document.createElement("video");
    video.muted = true;
    video.srcObject = stream;
    const stop = setTimeout(() => track.stop(), Math.max(0, deadline - Date.now()));
    try { await video.play(); } finally { clearTimeout(stop); }
    if (track.getCaptureHandle?.()?.handle !== target) return null;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0);
    return await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve));
  } finally {
    stream.getTracks().forEach((track) => track.stop());
  }
}

async function capture(): Promise<Blob | null> {
  if (document.visibilityState !== "visible" || document.querySelector('input[type="password"]:not([hidden])')) return null;
  let png: string;
  if (window.doryDesktop?.capture) png = await window.doryDesktop.capture();
  else if (window.DoryAndroid?.capture) png = await androidImage(() => window.DoryAndroid?.capture?.());
  else return shareTab();
  if (!png) return null;
  return new Blob([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], { type: "image/png" });
}

let busy = false;
export async function requestCapture(thread: string, data: unknown) {
  const event = data as { target?: string; request?: string } | undefined;
  if (event?.target !== target || !event.request || busy) return;
  busy = true;
  try {
    const image = await capture().catch(() => null);
    await fetch(`/api/threads/${encodeURIComponent(thread)}/captures/${encodeURIComponent(event.request)}`, {
      method: "POST", credentials: "include", headers: { "X-Dory-Client": captureClient },
      body: image && image.size <= 12 * 1024 * 1024 ? image : null,
    });
  } finally { busy = false; }
}
