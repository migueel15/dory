import { FolderDashed,type IconProps } from "@phosphor-icons/react";
import { Icon } from "./icon";
import { useEffect,useState } from "react";
import type { Project } from "../api/client";
import { monogramOf } from "../lib/monogram";
import { loadPhosphor,loadedPhosphor } from "../lib/phosphor";

// A project stores its look in two fields. icon is "" (the monogram of its
// name), "mono:AB", "emoji:🚀" or "ph:Rocket" (a Phosphor icon); color is one of these.
export const PROJECT_COLORS: Record<string, { name: string; text: string; swatch: string }> = {
  "": { name: "Sin color", text: "", swatch: "bg-slate-400" },
  blue: { name: "Azul", text: "text-blue-600 dark:text-blue-400", swatch: "bg-blue-500" },
  green: { name: "Verde", text: "text-emerald-600 dark:text-emerald-400", swatch: "bg-emerald-500" },
  amber: { name: "Ámbar", text: "text-amber-600 dark:text-amber-400", swatch: "bg-amber-500" },
  red: { name: "Rojo", text: "text-red-600 dark:text-red-400", swatch: "bg-red-500" },
  violet: { name: "Violeta", text: "text-violet-600 dark:text-violet-400", swatch: "bg-violet-500" },
  pink: { name: "Rosa", text: "text-pink-600 dark:text-pink-400", swatch: "bg-pink-500" },
  cyan: { name: "Cian", text: "text-cyan-600 dark:text-cyan-400", swatch: "bg-cyan-500" },
};

// usePhosphor gives the whole icon set, loaded the first time it is needed.
export function usePhosphor(needed: boolean) {
  const [icons, setIcons] = useState(loadedPhosphor);
  useEffect(() => { if (needed && !icons) loadPhosphor().then(setIcons, () => {}); }, [needed, icons]);
  return icons;
}

// ProjectIcon draws a project's icon, emoji or monogram at the size of className;
// without a project, a dashed folder.
export function ProjectIcon({ project, className = "size-4", weight }: { project?: Pick<Project, "name" | "icon" | "color">; className?: string; weight?: IconProps["weight"] }) {
  const value = project?.icon ?? "";
  const named = value.startsWith("ph:");
  const I = usePhosphor(named)?.[value.slice(3)];
  const cls = `shrink-0 ${className} ${PROJECT_COLORS[project?.color ?? ""]?.text ?? ""}`;
  if (!project) return <Icon icon={FolderDashed} aria-hidden="true" className={cls} />;
  if (named && I) return <Icon icon={I} weight={weight} aria-hidden="true" className={cls} />;
  const emoji = value.startsWith("emoji:") ? value.slice(6) : "";
  const letters = value.startsWith("mono:") ? value.slice(5) : monogramOf(project?.name ?? "");
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={cls}>
      {!emoji && <rect x="1" y="1" width="22" height="22" rx="6" fill="currentColor" opacity="0.16" />}
      <text x="12" y="12.5" textAnchor="middle" dominantBaseline="central" fill="currentColor" fontSize={emoji ? 19 : [...letters].length > 1 ? 11 : 14} fontWeight="700">{emoji || letters}</text>
    </svg>
  );
}
