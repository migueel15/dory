import { useArtifact } from "../../api/queries/artifacts";
import { ErrorText, Notice } from "../../components/ui";
import { ArtifactApp } from "./artifact-app";
import { ArtifactDoc } from "./artifact-doc";
import type { ArtifactViewProps } from "./artifact-header";
import { ArtifactPdf, type ArtifactPdfProps } from "./artifact-pdf";
import { ArtifactWhiteboard } from "./artifact-whiteboard";

// ArtifactBody shows an artifact of any kind with its header, in the side panel
// or in full screen. kind is what the caller already knows while it loads.
export function ArtifactBody({ kind, initialPage, onPageChange, ...view }: ArtifactViewProps & {
  kind?: string;
} & Pick<ArtifactPdfProps, "initialPage" | "onPageChange">) {
  const { data: a, error } = useArtifact(view.id);
  if (error && !a) return <div className="space-y-2 p-4">{view.lead}<ErrorText error={error} /></div>;
  // In the panel the PDF can start loading while its metadata is on the way.
  if ((a?.kind ?? kind) === "pdf") {
    return <ArtifactPdf key={view.id} {...view} a={a} initialPage={initialPage} onPageChange={onPageChange} />;
  }
  if (!a) return <Notice loading />;
  if (a.kind === "whiteboard") return <ArtifactWhiteboard key={a.id} {...view} a={a} />;
  if (a.kind === "app") return <ArtifactApp key={a.id} {...view} a={a} />;
  return <ArtifactDoc key={a.id} {...view} a={a} />;
}
