import { fileIconName } from "../lib/file-icons";

const files = import.meta.glob("../assets/file-icons/*.svg", { query: "?url", import: "default", eager: true }) as Record<string, string>;

// FileIcon is the icon of a file's kind in its own colors, as editors show it.
export function FileIcon({ path, className = "size-[0.77rem]" }: { path: string; className?: string }) {
  const artifact = /^artefacto «/.test(path);
  const name = artifact ? (/, pdf\)$/.test(path) ? "pdf" : "document") : fileIconName(path) ?? (/[/\\]$/.test(path) ? "folder" : "file");
  return <img src={files[`../assets/file-icons/${name}.svg`]} alt="" aria-hidden="true" draggable={false} className={`shrink-0 ${className}`} />;
}
