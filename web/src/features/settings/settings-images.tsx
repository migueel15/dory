import { useEffect, useState } from "react";
import { Button, ErrorText, Input, Select, SettingGroup, SettingRow } from "../../components/ui";
import { NodeDiff, useNodeSettings, type SectionProps } from "./settings-node";

const PROVIDERS = [
  { value: "codex", label: "Codex CLI" },
  { value: "gemini", label: "Google Gemini / Imagen" },
];

const providerLabel = (v: unknown) => PROVIDERS.find((p) => p.value === (v || "codex"))?.label ?? String(v || "Codex CLI");
const keyState = (v: unknown) => (v ? "Configurada" : "—");

export function ImageGenerationSettings({ node }: SectionProps) {
  const settings = useNodeSettings(node);
  const cfg = settings.get("image_generation");
  const defaultProvider = cfg?.default_provider || "codex";

  const [codexModel, setCodexModel] = useState("");
  const [geminiApiKey, setGeminiApiKey] = useState("");
  const [geminiModel, setGeminiModel] = useState("");

  useEffect(() => {
    setCodexModel(cfg?.codex?.model ?? "");
    setGeminiApiKey(cfg?.gemini?.api_key ?? "");
    setGeminiModel(cfg?.gemini?.model ?? "");
  }, [cfg?.codex?.model, cfg?.gemini?.api_key, cfg?.gemini?.model]);

  const disabled = !settings.loaded;
  const codexDirty = codexModel.trim() !== (cfg?.codex?.model ?? "");
  const geminiDirty =
    geminiApiKey.trim() !== (cfg?.gemini?.api_key ?? "") ||
    geminiModel.trim() !== (cfg?.gemini?.model ?? "");

  const saveCodex = () => settings.setPath(["image_generation", "codex", "model"], codexModel.trim());
  const saveGemini = () =>
    settings.setPath(["image_generation", "gemini"], {
      api_key: geminiApiKey.trim(),
      model: geminiModel.trim(),
    });

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <SettingGroup title="Generación de imágenes">
          <SettingRow title="Proveedor por defecto" help="Proveedor que usan los agentes al generar imágenes.">
            <NodeDiff settings={settings} field={["image_generation", "default_provider"]} format={providerLabel} />
            <Select
              ariaLabel="Proveedor por defecto"
              className="w-full sm:w-56"
              value={defaultProvider}
              disabled={disabled}
              options={PROVIDERS}
              onChange={(v) => settings.setPath(["image_generation", "default_provider"], v)}
            />
          </SettingRow>
        </SettingGroup>
        <ErrorText error={settings.error} />
      </div>

      <SettingGroup title="Codex CLI">
        <SettingRow title="Modelo" htmlFor="imagegen-codex-model">
          <div className="flex w-full items-center gap-2 sm:w-auto">
            <NodeDiff settings={settings} field={["image_generation", "codex", "model"]} />
            <Input
              id="imagegen-codex-model"
              className="min-w-0 flex-1 sm:h-8 sm:w-56 sm:flex-none"
              value={codexModel}
              disabled={disabled}
              placeholder="Por defecto de Codex"
              onChange={(e) => setCodexModel(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && codexDirty && !disabled) saveCodex(); }}
            />
            <Button
              type="button"
              variant={codexDirty ? "default" : "ghost"}
              className="shrink-0 sm:h-8"
              disabled={disabled || !codexDirty}
              onClick={saveCodex}
            >
              Guardar
            </Button>
          </div>
        </SettingRow>
      </SettingGroup>

      <SettingGroup
        title="Google Gemini / Imagen"
        action={
          <Button
            type="button"
            variant={geminiDirty ? "default" : "ghost"}
            className="shrink-0 sm:h-8"
            disabled={disabled || !geminiDirty}
            onClick={saveGemini}
          >
            Guardar
          </Button>
        }
      >
        <SettingRow title="API key" htmlFor="imagegen-gemini-key" help="Si se deja vacía, se usa la variable de entorno GEMINI_API_KEY.">
          <NodeDiff settings={settings} field={["image_generation", "gemini", "api_key"]} format={keyState} />
          <Input
            id="imagegen-gemini-key"
            type="password"
            autoComplete="off"
            className="w-full sm:h-8 sm:w-56"
            value={geminiApiKey}
            disabled={disabled}
            placeholder="GEMINI_API_KEY"
            onChange={(e) => setGeminiApiKey(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && geminiDirty && !disabled) saveGemini(); }}
          />
        </SettingRow>
        <SettingRow title="Modelo" htmlFor="imagegen-gemini-model">
          <NodeDiff settings={settings} field={["image_generation", "gemini", "model"]} />
          <Input
            id="imagegen-gemini-model"
            className="w-full sm:h-8 sm:w-56"
            value={geminiModel}
            disabled={disabled}
            placeholder="gemini-2.5-flash-image"
            onChange={(e) => setGeminiModel(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && geminiDirty && !disabled) saveGemini(); }}
          />
        </SettingRow>
      </SettingGroup>
    </div>
  );
}
