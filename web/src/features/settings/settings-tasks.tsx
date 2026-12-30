import { ErrorText, SettingGroup, SettingRow, Switch } from "../../components/ui";
import { NodeDiff, useNodeSettings, type SectionProps } from "./settings-node";

// TaskSettings holds what the selected node(s) do when Dory restarts and
// whether agents may use connected Android devices.
export function TaskSettings({ node }: SectionProps) {
  const settings = useNodeSettings(node);
  const disabled = !settings.loaded;

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <SettingGroup title="Tareas e hilos">
          <SettingRow
            title="Cerrar servicios al reiniciar"
            help="Detiene los servicios de los hilos al reiniciar Dory."
            inline
          >
            <NodeDiff settings={settings} field="stop_services_on_shutdown" />
            <Switch
              label="Cerrar servicios al reiniciar"
              checked={!!settings.get("stop_services_on_shutdown")}
              disabled={disabled}
              onChange={(v) => settings.set({ stop_services_on_shutdown: v })}
            />
          </SettingRow>
        </SettingGroup>
        <ErrorText error={settings.error} />
      </div>

      <SettingGroup title="Dispositivos">
        <SettingRow
          title="Permitir que los agentes usen dispositivos"
          help="Permite a los agentes controlar móviles y emuladores Android conectados a este nodo."
          inline
        >
          <NodeDiff settings={settings} field="agents_use_devices" />
          <Switch
            label="Permitir que los agentes usen dispositivos"
            checked={!!settings.get("agents_use_devices")}
            disabled={disabled}
            onChange={(v) => settings.set({ agents_use_devices: v })}
          />
        </SettingRow>
      </SettingGroup>
    </div>
  );
}
