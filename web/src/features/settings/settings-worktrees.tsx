import { useEffect, useState } from "react";
import { ErrorText, Input, Segmented, SettingGroup, SettingRow, Switch, Textarea } from "../../components/ui";
import { NodeDiff, useNodeDefault, useNodeSettings, type NodeSettingsView, type SectionProps } from "./settings-node";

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

const BRANCH_MODES: readonly (readonly [BranchMode, string])[] = [
  ["simple", "Simple"],
  ["conventional", "Convencional"],
  ["custom", "Personalizada"],
];

const BRANCH_MODE_HELP: Record<BranchMode, string> = {
  simple: "Genera ramas tipo dory/<nombre> sin usar ningún modelo de IA.",
  conventional: "El modelo de títulos elige una rama con formato <tipo>/<nombre>.",
  custom: "Usa tu propia instrucción para que el modelo de títulos nombre la rama.",
};

const branchModeLabel = (v: unknown) =>
  BRANCH_MODES.find(([value]) => value === (v || "conventional"))?.[1] ?? String(v || "Convencional");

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
  const id = `worktrees-${field}`;
  const props = {
    id,
    value: text,
    placeholder,
    disabled: !settings.loaded || settings.pending,
    onChange: (e: { target: { value: string } }) => setText(e.target.value),
    onBlur: () => text !== current[field] && settings.setPath(["worktrees", field], text.trim()),
  };
  return (
    <div className="space-y-2 px-4 py-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <label htmlFor={id} className="block text-sm font-medium text-slate-900 dark:text-text">{title}</label>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-muted">{help}</p>
        </div>
        <NodeDiff settings={settings} field={["worktrees", field]} />
      </div>
      {multiline ? <Textarea rows={3} {...props} /> : <Input type="text" {...props} className="sm:h-8" />}
    </div>
  );
}

// WorktreesSettings is the "Worktrees" section: sync, branch naming, location and cleanup.
export function WorktreesSettings({ node }: SectionProps) {
  const settings = useNodeSettings(node);
  const disabled = !settings.loaded;
  const location = useNodeDefault(node, (d) => d.worktrees, "~/.dory/data/worktrees");
  const current = { ...empty, ...settings.get("worktrees") };
  const branchMode = (current.branch_mode || "conventional") as BranchMode;

  return (
    <div className="space-y-6">
      <SettingGroup title="Worktrees">
        <SettingRow
          title="Sincronizar la rama origen"
          help="Actualiza la rama base desde origin antes de crear un worktree nuevo."
          inline
        >
          <NodeDiff settings={settings} field={["worktrees", "sync_base"]} />
          <Switch
            label="Sincronizar la rama origen"
            checked={!!current.sync_base}
            disabled={disabled}
            onChange={(v) => settings.setPath(["worktrees", "sync_base"], v)}
          />
        </SettingRow>

        <SettingRow
          title="Copiar archivos ignorados"
          help="Copia archivos ignorados por Git (como .env) listados en .worktreeinclude."
          inline
        >
          <NodeDiff settings={settings} field={["worktrees", "include_ignored"]} />
          <Switch
            label="Copiar archivos ignorados"
            checked={!!current.include_ignored}
            disabled={disabled}
            onChange={(v) => settings.setPath(["worktrees", "include_ignored"], v)}
          />
        </SettingRow>

        <TextSetting
          settings={settings}
          field="location"
          title="Ubicación por defecto"
          placeholder={location}
          help="Carpeta donde se crean los nuevos worktrees. Si se deja vacía, se usa la ruta por defecto; no mueve los existentes."
        />
      </SettingGroup>

      <SettingGroup title="Nombres de rama">
        <SettingRow title="Modo" help={BRANCH_MODE_HELP[branchMode]}>
          <NodeDiff settings={settings} field={["worktrees", "branch_mode"]} format={branchModeLabel} />
          <Segmented
            label="Modo de nombres de rama"
            value={branchMode}
            options={BRANCH_MODES}
            disabled={disabled}
            onChange={(v) => settings.setPath(["worktrees", "branch_mode"], v)}
          />
        </SettingRow>

        {branchMode === "custom" && (
          <TextSetting
            settings={settings}
            field="branch_naming"
            title="Instrucción personalizada"
            multiline
            placeholder="p. ej. <tipo>/<id>-<descripción>"
            help="Indica el formato de rama deseado. El modelo recibe el título y el mensaje del hilo (o la issue en tareas)."
          />
        )}
      </SettingGroup>

      <SettingGroup title="Limpieza">
        <SettingRow
          title="Eliminar al borrar o archivar"
          help="Borra la carpeta del worktree si no tiene cambios sin guardar ni otros hilos usándola."
          inline
        >
          <NodeDiff settings={settings} field={["worktrees", "remove_on_archive"]} />
          <Switch
            label="Eliminar al borrar o archivar"
            checked={!!current.remove_on_archive}
            disabled={disabled}
            onChange={(v) => settings.setPath(["worktrees", "remove_on_archive"], v)}
          />
        </SettingRow>

        <SettingRow
          title="Eliminar al mergear su rama"
          help="Borra la carpeta del worktree al fusionar su rama, si no tiene cambios sin guardar ni otros hilos activos."
          inline
        >
          <NodeDiff settings={settings} field={["worktrees", "remove_on_merge"]} />
          <Switch
            label="Eliminar al mergear su rama"
            checked={!!current.remove_on_merge}
            disabled={disabled}
            onChange={(v) => settings.setPath(["worktrees", "remove_on_merge"], v)}
          />
        </SettingRow>
      </SettingGroup>

      <ErrorText error={settings.error} />
    </div>
  );
}
