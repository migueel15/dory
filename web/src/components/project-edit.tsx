import { useId,useState } from "react";
import type { Project } from "../api/client";
import { useUpdateProject } from "../api/queries/projects";
import { PROJECT_COLORS,ProjectIcon } from "./project-icon";
import { IconChoices } from "./project-icon-picker";
import { Button,ErrorText,Input,Label,Modal } from "./ui";

const slugify = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

// ProjectEdit is the pop-up that changes a project's name, slug, icon and color.
export function ProjectEdit({ project, onClose }: { project: Project; onClose: () => void }) {
  const [name, setName] = useState(project.name);
  // The slug follows the name until it is written by hand; emptying it goes back to following.
  const [ownSlug, setOwnSlug] = useState(project.slug === slugify(project.name) ? "" : project.slug);
  const [look, setLook] = useState({ icon: project.icon, color: project.color });
  const form = useId();
  const save = useUpdateProject(project.id);
  const slug = ownSlug || slugify(name);
  const ready = !!name.trim() && !!slugify(slug) && !save.isPending;
  const shown = { name: name.trim() || project.name, ...look };
  return (
    <Modal title="Editar proyecto" onClose={onClose}>
      <form id={form} className="flex items-start gap-3" onSubmit={(e) => { e.preventDefault(); if (ready) save.mutate({ name: name.trim(), slug: slugify(slug), ...look }, { onSuccess: onClose }); }}>
        <span className="mt-6 grid size-14 shrink-0 place-items-center rounded-xl border border-slate-200 dark:border-border"><ProjectIcon project={shown} className="size-8" /></span>
        <div className="min-w-0 flex-1 space-y-3">
          <Label text="Nombre"><Input autoFocus value={name} onChange={(e) => setName(e.target.value)} /></Label>
          <Label text="Slug"><Input className="font-mono" value={slug} onChange={(e) => setOwnSlug(e.target.value)} /></Label>
        </div>
      </form>
      <IconChoices autoFocus={false} shown={shown} disabled={save.isPending} pick={(icon) => setLook((l) => ({ ...l, icon }))}>
        <div className="flex justify-between">
          {Object.entries(PROJECT_COLORS).map(([id, c]) => (
            <button key={id} type="button" onClick={() => setLook((l) => ({ ...l, color: id }))} title={c.name} aria-label={c.name} aria-pressed={id === look.color}
              className={`size-6 rounded-full border-2 border-white dark:border-surface ${c.swatch} ${id === look.color ? "ring-2 ring-slate-900 dark:ring-white" : ""}`} />
          ))}
        </div>
      </IconChoices>
      <ErrorText error={save.error} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onClose}>Cancelar</Button>
        <Button form={form} disabled={!ready}>Guardar</Button>
      </div>
    </Modal>
  );
}
