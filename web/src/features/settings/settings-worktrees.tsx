import { useEffect, useState } from "react";
import { ErrorText } from "../../components/ui";
import { NodeDiff, SettingRow, useNodeDefault, useNodeSettings, type NodeSettingsView, type SectionProps } from "./settings-node";

type BranchMode = "simple" | "conventional" | "custom";
type Worktrees = {
  location: string;
  sync_base: boolean;
  branch_mode: BranchMode;
  branch_naming: string;
  remove_on_archive: boolean;
  remove_on_merge: boolean;
  include_ignored: boolean;
};

const empty: Worktrees = {
  location: "",
  sync_base: true,
  branch_mode: "conventional",
  branch_naming: "",
  remove_on_archive: true,
  remove_on_merge: true,
  include_ignored: true,
};

const branchModes: { value: BranchMode; label: string; help: string }[] = [
  { value: "simple", label: "Simple", help: "dory/<slug del título> sin usar el modelo." },
  { value: "conventional", label: "Convencional", help: "<tipo>/<nombre> (feat, fix, docs, refactor, chore, test) elegido por el modelo de títulos." },
  { value: "custom", label: "Personalizada", help: "Instrucción libre para el modelo de títulos." },
];

// TextSetting saves a text field of the worktrees group when it loses focus.
function TextSetting({ settings, field, title, help, placeholder, multiline }: {
  settings: NodeSettingsView;
  field: "location" | "branch_naming";
  title: string;
  help: string;
  placeholder: string;
  multiline?: boolean;
}) {
  const current = { ...empty, ...settings.get("worktrees") };
  const [text, setText] = useState(current[field]);
  useEffect(() => setText(current[field]), [current[field]]); // eslint-disable-line react-hooks/exhaustive-deps
  const props = {
    className: "mt-1 w-full rounded border border-slate-300 bg-transparent px-2 py-1 text-sm dark:border-white/15",
    value: text,
    placeholder,
    "aria-label": title,
    disabled: !settings.loaded || settings.pending,
    onChange: (e: { target: { value: string } }) => setText(e.target.value),
    onBlur: () => text !== current[field] && settings.setPath(["worktrees", field], text.trim()),
  };
  return (
    <div className="flex items-start gap-3 text-sm">
      <span className="min-w-0 flex-1">
        <strong className="block font-medium">{title}</strong>
        <span className="text-slate-600 dark:text-muted">{help}</span>
        {multiline ? <textarea rows={3} {...props} /> : <input type="text" {...props} />}
      </span>
      <NodeDiff settings={settings} field={["worktrees", field]} />
    </div>
  );
}

// WorktreesSettings is the "Worktrees" section: sync, branch naming, location and cleanup.
export function WorktreesSettings({ node }: SectionProps) {
  const settings = useNodeSettings(node);
  const location = useNodeDefault(node, (d) => d.worktrees, "~/.dory/data/worktrees");
  const current = { ...empty, ...settings.get("worktrees") };
  const branchMode = (current.branch_mode || "conventional") as BranchMode;
  const activeModeHelp = branchModes.find((m) => m.value === branchMode)?.help ?? "";

  return (
    <section aria-labelledby="worktrees-title" className="space-y-4">
      <h2 id="worktrees-title" className="text-lg font-semibold">Worktrees</h2>

      <SettingRow
        settings={settings}
        field={["worktrees", "sync_base"]}
        title="Sincronizar la rama origen"
        help="Sincroniza con origin antes de crear el worktree y espera hasta terminar. Si la sincronización falla, el agente no empieza y puedes reintentar o continuar desde las referencias locales."
      />

      <SettingRow
        settings={settings}
        field={["worktrees", "include_ignored"]}
        title="Copiar archivos ignorados al crear worktrees"
        help="Copia en cada worktree nuevo los archivos ignorados por git que coinciden con `.worktreeinclude` en la raíz del repositorio (misma sintaxis que .gitignore), como `.env` o certificados locales. No sobrescribe archivos existentes."
      />

      <SettingRow
        settings={settings}
        field={["worktrees", "branch_mode"]}
        title="Modo de nombres de rama"
        help={`${activeModeHelp} Se usa en worktrees nuevos y al implementar tareas. Si el modelo falla o no hay modelo de títulos, se usa el modo simple.`}
        control={(value, set, disabled) => (
          <select
            aria-label="Modo de nombres de rama"
            className="mt-0.5 rounded border border-slate-300 bg-transparent px-2 py-1 text-sm dark:border-white/15"
            value={String(value || "conventional")}
            disabled={disabled}
            onChange={(e) => set(e.target.value)}
          >
            {branchModes.map((m) => (
              <option key={m.value} value={m.value} className="bg-white text-slate-900 dark:bg-slate-900 dark:text-slate-100">
                {m.label}
              </option>
            ))}
          </select>
        )}
      />

      {branchMode === "custom" && (
        <TextSetting
          settings={settings}
          field="branch_naming"
          title="Instrucción personalizada de nombres de rama"
          multiline
          placeholder="p. ej. <tipo>/<id de la issue>-<descripción en kebab-case>; sin issue, <tipo>/<descripción>"
          help="Instrucción libre para el modelo de títulos. Recibe título, texto del hilo y, en tareas, número de issue y descripción."
        />
      )}

      <TextSetting
        settings={settings}
        field="location"
        title="Ubicación por defecto"
        placeholder={location}
        help="Ruta absoluta o que empiece por ~ donde se crean los worktrees nuevos (<ubicación>/<proyecto>/<hilo>). Vacío usa la ruta que se muestra. Los worktrees existentes no se mueven."
      />

      <SettingRow
        settings={settings}
        field={["worktrees", "remove_on_archive"]}
        title="Eliminar el worktree al borrar o archivar el hilo"
        help="Se borra su worktree si está limpio y ningún otro hilo lo usa. Con cambios sin commitear se conserva y el hilo archivado lo avisa."
      />

      <SettingRow
        settings={settings}
        field={["worktrees", "remove_on_merge"]}
        title="Eliminar el worktree al mergear su rama"
        help="Al terminar las PRs del ciclo con al menos una fusionada, se elimina el worktree limpio si ningún otro hilo activo lo usa."
      />

      <ErrorText error={settings.error} />
    </section>
  );
}
