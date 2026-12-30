import { useEffect, useState } from "react";
import { Button, ErrorText, Notice, Segmented, Select, SettingGroup, SettingRow, Switch } from "../../components/ui";
import { storage, storageKeys } from "../../lib/storage";
import { NodeDiff, useNodeSettings, type SectionProps } from "./settings-node";

const LINK_TARGETS = [
  ["integrated", "Integrado"],
  ["system", "Del sistema"],
] as const;

type LinkTarget = (typeof LINK_TARGETS)[number][0];

// The ids are the keys of browser.SearchEngines in Go.
const ENGINES = [
  { value: "google", label: "Google" },
  { value: "duckduckgo", label: "DuckDuckGo" },
  { value: "bing", label: "Bing" },
  { value: "brave", label: "Brave Search" },
  { value: "startpage", label: "Startpage" },
];

const engineLabel = (v: unknown) => ENGINES.find((e) => e.value === (v || "google"))?.label ?? String(v || "Google");

type Sources = { sources: { id: string; name: string }[]; default: string };

// BrowserSettings holds the choices of the thread browser of the selected
// node(s): whether agents may use it, the search engine of its address bar
// and the tunnel; and, in the desktop app, where this machine's browser takes
// its sign-ins from (ADR-045).
export function BrowserSettings({ node }: SectionProps) {
  const settings = useNodeSettings(node);
  const disabled = !settings.loaded;
  const [linkTarget, setLinkTarget] = useState<LinkTarget>(() =>
    storage.get(storageKeys.linkOpenTarget) === "system" ? "system" : "integrated",
  );
  const changeLinkTarget = (v: LinkTarget) => {
    setLinkTarget(v);
    storage.set(storageKeys.linkOpenTarget, v);
  };

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <SettingGroup title="Navegador">
          <SettingRow title="Permitir que los agentes usen el navegador" inline>
            <NodeDiff settings={settings} field="agents_use_browser" />
            <Switch
              label="Permitir que los agentes usen el navegador"
              checked={!!settings.get("agents_use_browser")}
              disabled={disabled}
              onChange={(v) => settings.set({ agents_use_browser: v })}
            />
          </SettingRow>
          <SettingRow title="Abrir enlaces en">
            <Segmented
              label="Abrir enlaces en"
              value={linkTarget}
              options={LINK_TARGETS}
              onChange={changeLinkTarget}
            />
          </SettingRow>
          <SettingRow title="Motor de búsqueda">
            <NodeDiff settings={settings} field="browser_search_engine" format={engineLabel} />
            <Select
              ariaLabel="Motor de búsqueda"
              className="w-full sm:w-44"
              value={settings.get("browser_search_engine") || "google"}
              onChange={(v) => settings.set({ browser_search_engine: v })}
              options={ENGINES}
              disabled={disabled}
            />
          </SettingRow>
          <SettingRow
            title="Bloquear el túnel del navegador"
            help="Impide abrir puertos de localhost de este nodo desde hilos remotos."
            inline
          >
            <NodeDiff settings={settings} field="browser_tunnel_disabled" />
            <Switch
              label="Bloquear el túnel del navegador"
              checked={!!settings.get("browser_tunnel_disabled")}
              disabled={disabled}
              onChange={(v) => settings.set({ browser_tunnel_disabled: v })}
            />
          </SettingRow>
        </SettingGroup>
        <ErrorText error={settings.error} />
      </div>
      <CookieSettings />
    </div>
  );
}

// CookieSettings sets where the side browser of the desktop app takes its
// sign-ins from: one of this machine's browsers, imported now or at every
// start. It only exists in the desktop app, which keeps it.
function CookieSettings() {
  const bridge = window.doryDesktop?.browser;
  const [list, setList] = useState<Sources | null>(null);
  const [settings, setSettings] = useState<CookieImportSettings>({ source: "", auto: false });
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (window.doryDesktop?.platform === "darwin") return;
    bridge?.importSources?.().then((r) => {
      setList(r);
      setSettings({ ...r.settings, source: r.settings.source || r.default });
    });
  }, [bridge]);

  if (!bridge?.importSources) return null;

  if (window.doryDesktop?.platform === "darwin") {
    return (
      <section className="space-y-2">
        <h2 className="text-base font-semibold text-slate-900 dark:text-text">Cookies</h2>
        <Notice>En macOS no se importan sesiones de otros navegadores. Inicia sesión en el navegador del hilo.</Notice>
      </section>
    );
  }

  const save = async (next: CookieImportSettings) => {
    setSettings(next);
    await bridge.importSettings?.(next);
  };

  const importNow = async () => {
    setBusy(true);
    setStatus("");
    setError("");
    try {
      const r = await bridge.importCookies!(settings.source);
      setStatus(`Importadas ${r.imported} cookies de ${r.browser}${r.failed ? ` (${r.failed} sin leer)` : ""}.`);
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ""));
    } finally {
      setBusy(false);
    }
  };

  const options = (list?.sources ?? []).map((s) => ({
    value: s.id,
    label: s.id === list?.default ? `${s.name} (predeterminado)` : s.name,
  }));

  const importHelp = error
    ? <span role="alert" className="text-danger-text">{error}</span>
    : status || undefined;

  return (
    <div className="space-y-2">
      <SettingGroup title="Cookies">
        <SettingRow title="Importar sesiones desde" help={importHelp}>
          {list && !options.length ? (
            <span className="text-xs text-slate-500 dark:text-muted">Sin navegadores compatibles</span>
          ) : (
            <div className="flex w-full items-center gap-2 sm:w-auto">
              <Select
                ariaLabel="Importar sesiones desde"
                className="min-w-0 flex-1 sm:w-52 sm:flex-none"
                value={settings.source}
                onChange={(source) => save({ ...settings, source })}
                options={options}
                placeholder="Cargando…"
              />
              <Button
                type="button"
                variant="ghost"
                className="sm:h-8"
                onClick={importNow}
                disabled={busy || !settings.source}
              >
                {busy ? "Importando…" : "Importar"}
              </Button>
            </div>
          )}
        </SettingRow>
        <SettingRow title="Importar al iniciar Dory" inline>
          <Switch
            label="Importar al iniciar Dory"
            checked={settings.auto}
            disabled={!settings.source}
            onChange={(auto) => save({ ...settings, auto })}
          />
        </SettingRow>
      </SettingGroup>
      <p className="text-xs text-slate-500 dark:text-muted">
        Los agentes en segundo plano no reciben estas cookies.
      </p>
    </div>
  );
}
