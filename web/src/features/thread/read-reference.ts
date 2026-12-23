export async function readReference(thread: string, path: string, signal?: AbortSignal): Promise<Blob> {
  const response = await fetch(`/api/threads/${encodeURIComponent(thread)}/reference-preview`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path }), signal,
  }).catch(() => { throw new Error("Nodo no disponible."); });
  if (!response.ok) {
    const messages: Record<number, string> = {
      400: "Ruta o formato no compatible.",
      403: "Acceso denegado.",
      404: "Archivo no encontrado.",
      413: "Archivo demasiado grande.",
    };
    throw new Error(messages[response.status] ?? "No se pudo abrir el archivo.");
  }
  return response.blob();
}
