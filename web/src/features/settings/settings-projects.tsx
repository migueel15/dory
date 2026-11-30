import { useEffect, useState } from "react";
import { ErrorText } from "../../components/ui";
import { Projects } from "../../pages/projects";
import { NodeDiff, useNodeSettings, type SectionProps } from "./settings-node";

const DEFAULT_ROOT = "~/repos";

// ProjectsSettings combines the per-node projects folder setting (used when
// cloning without an explicit path) with the projects list.
export function ProjectsSettings({ node }: SectionProps) {
  const settings = useNodeSettings(node);
  const current = settings.get("projects")?.root ?? "";
  const [text, setText] = useState(current);
  useEffect(() => setText(current), [current]);
  const save = () => {
    const next = text.trim() || DEFAULT_ROOT;
    setText(next);
    if (next !== current) settings.setPath(["projects", "root"], next);
  };
  return (
    <div className="space-y-6">
      <section aria-labelledby="projects-root-title" className="space-y-3 border-b border-slate-200 pb-5 dark:border-border">
        <div className="flex items-start gap-3 text-sm">
          <span className="min-w-0 flex-1">
            <strong id="projects-root-title" className="block font-medium">Carpeta de proyectos</strong>
            <span className="text-slate-600 dark:text-muted">Carpeta base donde se clonan los proyectos nuevos en este nodo cuando no se indica ruta. Por defecto, <code className="font-mono">{DEFAULT_ROOT}</code>.</span>
            <input
              type="text"
              className="mt-1 w-full rounded border border-slate-300 bg-transparent px-2 py-1 text-sm dark:border-white/15"
              value={text}
              placeholder={DEFAULT_ROOT}
              aria-label="Carpeta de proyectos"
              disabled={!settings.loaded || settings.pending}
              onChange={(e) => setText(e.target.value)}
              onBlur={save}
            />
          </span>
          <NodeDiff settings={settings} field={["projects", "root"]} format={(v) => (v as string | undefined) || DEFAULT_ROOT} />
        </div>
        <ErrorText error={settings.error} />
      </section>
      <Projects />
    </div>
  );
}
