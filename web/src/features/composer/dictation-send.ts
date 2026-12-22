import { joinMessage, type DictationOutbound } from "./dictation-records";

export type SendResult = "sent" | "refused" | "session" | "network" | "empty";

const pauses = [0, 3000, 10000];

// sendDictation sends a message whose text was dictated, when this page has to
// do it. The body names the message, so trying again never sends it twice.
export async function sendDictation(outbound: DictationOutbound, spoken: string): Promise<SendResult> {
  const text = joinMessage(outbound, spoken);
  const files = outbound.body.files;
  if (!text && !(Array.isArray(files) && files.length)) return "empty";
  for (const pause of pauses) {
    if (pause) await new Promise((resolve) => window.setTimeout(resolve, pause));
    try {
      const response = await fetch(outbound.path, {
        method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...outbound.body, text }),
      });
      if (response.ok) return "sent";
      if (response.status === 401 || response.status === 403) return "session";
      if (response.status !== 408 && response.status !== 429 && response.status < 500) return "refused";
    } catch {
      // No connection: the next try, or the return of the network, sends it.
    }
  }
  return "network";
}

export const sendErrors: Record<Exclude<SendResult, "sent">, string> = {
  refused: "El nodo no aceptó el mensaje. El texto está guardado.",
  session: "La sesión ha caducado. Inicia sesión y reintenta el envío.",
  network: "Sin conexión con el nodo. El mensaje se enviará al recuperarla.",
  empty: "No se detectó voz. Vuelve a dictar.",
};
