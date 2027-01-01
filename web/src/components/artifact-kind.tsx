import { Atom, FilePdf, FileText, PaintBrush } from "@phosphor-icons/react";
import { Icon, type IconComponent } from "./icon";

// ARTIFACT_KINDS gives each kind of artifact one name, icon and color, the same everywhere.
export const ARTIFACT_KINDS: Record<string, { label: string; icon: IconComponent; tone: string }> = {
  document: { label: "Documento", icon: FileText, tone: "text-artifact-document" },
  pdf: { label: "PDF", icon: FilePdf, tone: "text-artifact-pdf" },
  whiteboard: { label: "Pizarra", icon: PaintBrush, tone: "text-artifact-whiteboard" },
  app: { label: "App (React)", icon: Atom, tone: "text-artifact-app" },
};

export const artifactKind = (kind?: string) => ARTIFACT_KINDS[kind ?? ""] ?? ARTIFACT_KINDS.document;

export function ArtifactIcon({ kind, className = "size-4" }: { kind?: string; className?: string }) {
  const { icon, tone } = artifactKind(kind);
  return <Icon icon={icon} className={`shrink-0 ${tone} ${className}`} />;
}

// ArtifactTile is the icon on a square of its own color, for cards.
export function ArtifactTile({ kind, className = "size-9" }: { kind?: string; className?: string }) {
  const { icon, tone } = artifactKind(kind);
  return <span className={`grid shrink-0 place-items-center rounded-lg bg-current/12 ${tone} ${className}`}><Icon icon={icon} className="size-5" /></span>;
}
