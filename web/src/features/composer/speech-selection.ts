// The speech model a node uses is always the one the user chose. Web and
// desktop never fall back to another installed model: picking one implicitly
// would hide that the chosen model is missing on the destination node.
export type SpeechModelLike = { id: string; name: string; status: string };

export function selectedSpeechModel<M extends SpeechModelLike>(
  catalog: { runtime: boolean; models: M[] } | undefined,
  id: string | null | undefined,
): M | undefined {
  if (!catalog?.runtime || !id) return undefined;
  return catalog.models.find((model) => model.id === id && model.status === "installed");
}

export type NodeOption = { value: string; label: string };

// dictationDestination is the label of the node that processes the audio.
// `remoteServer` is reserved for a catalog that reports an external endpoint;
// without that field the interface only knows this device and the connected
// nodes.
export function dictationDestination(node: string, nodes: NodeOption[], options?: { remoteServer?: boolean }): string {
  if (options?.remoteServer) return "Servidor remoto";
  if (node === "all") return "En todos los nodos";
  if (node === "local") return "En este dispositivo";
  const name = nodes.find((option) => option.value === node)?.label ?? node;
  return `En el nodo ${name}`;
}
