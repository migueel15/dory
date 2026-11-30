import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { Project } from "../api/client";
import { qk } from "../api/queries/keys";
import { useSetProjectLook } from "../api/queries/projects";
import { useOutside } from "../features/composer/model-picker";
import { PROJECT_COLORS,PROJECT_ICONS,ProjectIcon } from "./project-icon";
import { ErrorText } from "./ui";

// ProjectIconPicker shows the project's icon and changes it and its color.
export function ProjectIconPicker({ project }: { project: Project }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const box = useOutside(open, () => setOpen(false));
  const save = useSetProjectLook(project.id, {
    onSuccess: () => { qc.invalidateQueries({ queryKey: qk.projects() }); qc.invalidateQueries({ queryKey: qk.project(project.id) }); },
  });
  // The choice shows at once, while it is being saved.
  const shown = { ...project, ...(save.isPending ? save.variables : undefined) };
  const icon = shown.icon || "folder";
  return (
    <div ref={box} className="relative shrink-0" onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }}>
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} title="Cambiar icono y color" aria-label="Cambiar icono y color"
        className="grid size-14 place-items-center rounded-xl border border-slate-200 bg-white hover:border-slate-400 dark:border-border dark:bg-surface dark:hover:border-muted">
        <ProjectIcon project={shown} className="size-7" />
      </button>
      {open && (
        <div className="notif-in absolute left-0 top-16 z-30 w-64 space-y-2 rounded-lg border border-slate-200 bg-white p-2.5 shadow-xl dark:border-border dark:bg-surface">
          <div className="flex justify-between">
            {Object.entries(PROJECT_COLORS).map(([id, c]) => (
              <button key={id} type="button" disabled={save.isPending} onClick={() => save.mutate({ icon: shown.icon, color: id })} title={c.name} aria-label={c.name} aria-pressed={id === shown.color}
                className={`size-6 rounded-full border-2 border-white dark:border-surface ${c.swatch} ${id === shown.color ? "ring-2 ring-slate-900 dark:ring-white" : ""}`} />
            ))}
          </div>
          <div className="grid grid-cols-6 gap-1">
            {Object.keys(PROJECT_ICONS).map((id) => (
              <button key={id} type="button" disabled={save.isPending} onClick={() => save.mutate({ icon: id, color: shown.color })} title={id} aria-label={id} aria-pressed={id === icon}
                className={`grid size-9 place-items-center rounded-md hover:bg-slate-100 dark:hover:bg-raised ${id === icon ? "bg-slate-200 dark:bg-raised" : ""}`}>
                <ProjectIcon project={{ icon: id, color: shown.color }} className="size-5" />
              </button>
            ))}
          </div>
          <ErrorText error={save.error} />
        </div>
      )}
    </div>
  );
}
