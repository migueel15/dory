import { Briefcase,Cloud,Code,Cpu,Database,Flask,FolderSimple,GameController,Globe,HardDrives,House,Lightning,Planet,Robot,Rocket,Terminal,type Icon,type IconProps } from "@phosphor-icons/react";
import type { Project } from "../api/client";

// The icons and colors a project can take; the ids are what the project stores.
export const PROJECT_ICONS: Record<string, Icon> = {
  folder: FolderSimple, code: Code, terminal: Terminal, rocket: Rocket, database: Database, server: HardDrives,
  cloud: Cloud, globe: Globe, cpu: Cpu, robot: Robot, flask: Flask, lightning: Lightning,
  briefcase: Briefcase, house: House, game: GameController, planet: Planet,
};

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

// ProjectIcon draws a project with its icon and color; a folder by default.
export function ProjectIcon({ project, className = "size-4", weight = "duotone" }: { project?: Pick<Project, "icon" | "color">; className?: string; weight?: IconProps["weight"] }) {
  const I = PROJECT_ICONS[project?.icon ?? ""] ?? FolderSimple;
  return <I weight={weight} aria-hidden="true" className={`shrink-0 ${className} ${PROJECT_COLORS[project?.color ?? ""]?.text ?? ""}`} />;
}
