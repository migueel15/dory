import { ErrorText, SettingGroup, SettingRow, Switch } from "../../components/ui";
import { NodeDiff, useNodeSettings, type SectionProps } from "./settings-node";

const AUTO_PULL_FIELD = ["source_control", "auto_pull"] as const;

// SourceControlSettings is the "Control de versiones" section: what the selected
// node(s) do with the branches their threads run on.
export function SourceControlSettings({ node }: SectionProps) {
  const settings = useNodeSettings(node);
  const disabled = !settings.loaded;

  return (
    <div className="space-y-2">
      <SettingGroup title="Control de versiones">
        <SettingRow
          title="Actualizar la rama del hilo automáticamente"
          help="Hace pull en fast-forward al abrir el hilo y periódicamente, solo si no hay cambios locales ni un turno activo."
          inline
        >
          <NodeDiff settings={settings} field={AUTO_PULL_FIELD} />
          <Switch
            label="Actualizar la rama del hilo automáticamente"
            checked={!!settings.get(AUTO_PULL_FIELD)}
            disabled={disabled}
            onChange={(v) => settings.setPath(AUTO_PULL_FIELD, v)}
          />
        </SettingRow>
      </SettingGroup>
      <ErrorText error={settings.error} />
    </div>
  );
}
