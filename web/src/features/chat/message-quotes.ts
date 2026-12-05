import { readArtifactQuote, type ArtifactQuoteData } from "./artifact-quote";
import { readCodeRef, type CodeRefData } from "./code-ref";
import { readZoneQuote, type ZoneQuoteData } from "./zone-quote";

export type PdfRefData = {
  id: string;
  title: string;
  page: number;
  visible?: string;
};

export type ArtifactRefData = {
  id: string;
  title: string;
  kind: string;
  detail?: string;
};

const PDF_REF_LINE = /^Sobre el artefacto «([^»]+)» \(id: ([0-9a-zA-Z-]+), pdf\): página actual (\d+)(?:, visibles ([\d–-]+))?$/;
const ARTIFACT_REF_LINE = /^Sobre el artefacto «([^»]+)» \(id: ([0-9a-zA-Z-]+), ([a-z0-9_-]+)\)(?:: (.+))?$/;

export function formatArtifactRef(a: { id: string; title: string; kind: string }, detail?: string) {
  const safeTitle = a.title.replace(/[»\r\n]+/g, " ").trim() || "Sin título";
  const safeDetail = detail?.replace(/[\r\n]+/g, " ").trim();
  return `Sobre el artefacto «${safeTitle}» (id: ${a.id}, ${a.kind})${safeDetail ? `: ${safeDetail}` : ""}`;
}

export type MessagePart =
  | { kind: "text" | "quote"; text: string }
  | { kind: "code"; text: string; ref: CodeRefData }
  | { kind: "artifact"; text: string; ref: ArtifactQuoteData }
  | { kind: "artifact-ref"; text: string; ref: ArtifactRefData }
  | { kind: "zone"; text: string; ref: ZoneQuoteData }
  | { kind: "pdf"; text: string; ref: PdfRefData };

export function splitMessageQuotes(message: string): MessagePart[] {
  const lines = message.split("\n");
  const parts: MessagePart[] = [];
  let textStart = 0;
  let fence: string | undefined;
  const appendText = (end: number) => {
    let text = lines.slice(textStart, end).join("\n").trim();
    const prev = parts.at(-1)?.kind;
    if (prev === "quote" || prev === "artifact" || prev === "zone") {
      text = text.replace(/^\*\*Respuesta a la cita\*\*\n\n/, "");
    }
    if (text) parts.push({ kind: "text", text });
  };

  for (let index = 0; index < lines.length; index++) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(lines[index]);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1].startsWith(fence) && !marker[2].trim()) fence = undefined;
      continue;
    }
    if (!fence) {
      const pdfMatch = PDF_REF_LINE.exec(lines[index]);
      if (pdfMatch) {
        appendText(index);
        parts.push({
          kind: "pdf",
          text: lines[index],
          ref: { id: pdfMatch[2], title: pdfMatch[1], page: Number(pdfMatch[3]), visible: pdfMatch[4] },
        });
        textStart = index + 1;
        continue;
      }
      const refMatch = ARTIFACT_REF_LINE.exec(lines[index]);
      if (refMatch) {
        appendText(index);
        parts.push({
          kind: "artifact-ref",
          text: lines[index],
          ref: { id: refMatch[2], title: refMatch[1], kind: refMatch[3], detail: refMatch[4] },
        });
        textStart = index + 1;
        continue;
      }
      const artifactFound = readArtifactQuote(lines, index);
      if (artifactFound) {
        appendText(index);
        parts.push({ kind: "artifact", text: lines.slice(index, artifactFound.last + 1).join("\n"), ref: artifactFound.ref });
        index = artifactFound.last;
        textStart = index + 1;
        continue;
      }
      const zoneFound = readZoneQuote(lines, index);
      if (zoneFound) {
        appendText(index);
        parts.push({ kind: "zone", text: lines.slice(index, zoneFound.last + 1).join("\n"), ref: zoneFound.ref });
        index = zoneFound.last;
        textStart = index + 1;
        continue;
      }
      const found = readCodeRef(lines, index);
      if (found) {
        appendText(index);
        parts.push({ kind: "code", text: lines.slice(index, found.last + 1).join("\n"), ref: found.ref });
        index = found.last;
        textStart = index + 1;
        continue;
      }
    }
    if (fence || !/^> «[^»]+»$/.test(lines[index]) || !lines[index + 1]?.startsWith(">")) continue;

    appendText(index);
    const quoted: string[] = [];
    while (lines[index + 1]?.startsWith(">")) {
      quoted.push(lines[++index].replace(/^> ?/, ""));
    }
    parts.push({ kind: "quote", text: quoted.join("\n") });
    textStart = index + 1;
  }
  if (!textStart) return [{ kind: "text", text: message }];
  appendText(lines.length);
  return parts;
}
