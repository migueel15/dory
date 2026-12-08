import { useEffect, useState } from "react";
import { Button, ErrorText, Input, Select } from "../../components/ui";
import { NodeDiff, useNodeSettings, type SectionProps } from "./settings-node";

const PROVIDERS = [
  { value: "codex", label: "Codex CLI" },
  { value: "gemini", label: "Google Gemini / Imagen API" },
];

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

  const disabled = !settings.loaded || settings.pending;
  const codexDirty = codexModel.trim() !== (cfg?.codex?.model ?? "");
  const geminiDirty =
    geminiApiKey.trim() !== (cfg?.gemini?.api_key ?? "") ||
    geminiModel.trim() !== (cfg?.gemini?.model ?? "");

  return (
    <div className="space-y-6">
      <section aria-labelledby="images-title" className="space-y-4">
        <div className="flex items-center gap-2">
          <h2 id="images-title" className="text-lg font-semibold">Generación de imágenes</h2>
        </div>
        <p className="text-sm text-slate-600 dark:text-muted">
          Configura el proveedor por defecto y las credenciales para la herramienta MCP <code>generate_image</code>.
        </p>
        <ErrorText error={settings.error} />

        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-border dark:bg-surface">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <label htmlFor="imagegen-default-provider" className="text-sm font-medium">
                  Proveedor por defecto
                </label>
                <NodeDiff settings={settings} field={["image_generation", "default_provider"]} />
              </div>
              <p className="text-xs text-slate-500 dark:text-muted">
                Se usa cuando el agente llama a <code>generate_image</code> sin especificar proveedor.
              </p>
            </div>
            <Select
              value={defaultProvider}
              disabled={disabled}
              options={PROVIDERS}
              onChange={(v) => settings.setPath(["image_generation", "default_provider"], v)}
              className="w-60"
            />
          </div>
        </div>

        <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-border dark:bg-surface">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold">Codex CLI</h3>
              <p className="text-xs text-slate-500 dark:text-muted">
                Ejecuta <code>codex exec</code> localmente con la función <code>image_generation</code>.
              </p>
            </div>
            <NodeDiff settings={settings} field={["image_generation", "codex", "model"]} />
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <label className="min-w-[220px] flex-1 space-y-1 text-xs">
              <span className="font-medium text-slate-700 dark:text-slate-300">Modelo por defecto (opcional)</span>
              <Input
                value={codexModel}
                disabled={disabled}
                placeholder="Modelo por defecto de Codex"
                onChange={(e) => setCodexModel(e.target.value)}
              />
            </label>
            <Button
              type="button"
              disabled={disabled || !codexDirty}
              onClick={() => settings.setPath(["image_generation", "codex", "model"], codexModel.trim())}
            >
              Guardar
            </Button>
          </div>
        </div>

        <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-border dark:bg-surface">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold">Google Gemini / Imagen API</h3>
              <p className="text-xs text-slate-500 dark:text-muted">
                Usa la API oficial de Google Gemini (<code>gemini-2.5-flash-image</code>) o Imagen (<code>imagen-3.0-generate-002</code>).
              </p>
            </div>
            <NodeDiff settings={settings} field={["image_generation", "gemini"]} />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-xs">
              <span className="font-medium text-slate-700 dark:text-slate-300">API key</span>
              <Input
                type="password"
                autoComplete="off"
                value={geminiApiKey}
                disabled={disabled}
                placeholder="AIza... (o GEMINI_API_KEY en el entorno)"
                onChange={(e) => setGeminiApiKey(e.target.value)}
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="font-medium text-slate-700 dark:text-slate-300">Modelo por defecto</span>
              <Input
                value={geminiModel}
                disabled={disabled}
                placeholder="gemini-2.5-flash-image"
                onChange={(e) => setGeminiModel(e.target.value)}
              />
            </label>
          </div>
          <div className="flex justify-end">
            <Button
              type="button"
              disabled={disabled || !geminiDirty}
              onClick={() =>
                settings.setPath(["image_generation", "gemini"], {
                  api_key: geminiApiKey.trim(),
                  model: geminiModel.trim(),
                })
              }
            >
              Guardar
            </Button>
          </div>
        </div>
      </section>
    </div>
  );
}
