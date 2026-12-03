// An artifact quote references a fragment of a Dory artifact, sent with a
// message and an optional reply. It goes to the agent as plain text that reads
// well (including the artifact id) and that the chat recognises again to draw
// a compact, clickable card without exposing the raw UUID:
//
//   Sobre el artefacto «Título» (id: <uuid>):
//
//   > «resumen…»
//   > …the quoted lines…
//
//   **Respuesta a la cita**
//
//   the user's reply

export type ArtifactQuoteData = {
  id: string;
  title: string;
  quote: string;
};

const ARTIFACT_QUOTE_HEADER = /^Sobre el artefacto «([^»]+)» \(id: ([0-9a-zA-Z-]+)\):$/;
const QUOTE_LABEL_LINE = /^> «[^»]+»$/;

export function formatArtifactQuote({
  id,
  title,
  quote,
  reply,
  label,
}: {
  id: string;
  title: string;
  quote: string;
  reply?: string;
  label?: string;
}): string {
  const safeTitle = (title.trim() || "Sin título").replaceAll("»", "›");
  const flat = quote.replace(/\s+/g, " ").trim();
  const short = (label ?? (flat.length > 32 ? `${flat.slice(0, 32).trimEnd()}…` : flat)).replaceAll("»", "›");
  const head = `Sobre el artefacto «${safeTitle}» (id: ${id}):`;
  const block = `> «${short}»\n${quote.split("\n").map((l) => `> ${l}`).join("\n")}`;
  return reply?.trim() ? `${head}\n\n${block}\n\n**Respuesta a la cita**\n\n${reply}` : `${head}\n\n${block}`;
}

// readArtifactQuote reads an artifact quote starting at lines[i]; it returns
// the parsed data and the index of its last line, or undefined when those
// lines are not an artifact quote.
export function readArtifactQuote(lines: string[], i: number): { ref: ArtifactQuoteData; last: number } | undefined {
  const m = ARTIFACT_QUOTE_HEADER.exec(lines[i]);
  if (!m) return undefined;
  let j = i + 1;
  while (j < lines.length && lines[j] === "") j++;
  if (!lines[j]?.startsWith(">")) return undefined;

  // Skip the synthetic «label» first line if followed by the actual quoted lines.
  if (QUOTE_LABEL_LINE.test(lines[j]) && lines[j + 1]?.startsWith(">")) {
    j++;
  }

  const quoted: string[] = [];
  let k = j;
  while (k < lines.length && lines[k].startsWith(">")) {
    quoted.push(lines[k].replace(/^> ?/, ""));
    k++;
  }
  if (!quoted.length) return undefined;

  return {
    ref: {
      title: m[1],
      id: m[2],
      quote: quoted.join("\n"),
    },
    last: k - 1,
  };
}
