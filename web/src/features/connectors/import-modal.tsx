import { useEffect, useState } from "react";
import { api, type ConnectorView } from "../../api/client";
import { useConnectors } from "../../api/queries/connectors";
import { askConfirm } from "../../components/confirm";
import { Card, ErrorText, Modal, StatusPill } from "../../components/ui";
import { maxImportSize, parseServers, slugify, type Candidate } from "../../lib/connector-import";
import { isLocal } from "../../lib/connector-routing";
import { ConnectAction, ConnectorLogo, activate, reserveAuthWindow } from "./shared";

// ImportModal reviews the servers of a JSON configuration and connects each one.
export function ImportModal({ existing, node, initial, hint, onClose }: {
  existing: ConnectorView[]; node: string; initial?: string | File; hint?: string; onClose: () => void;
}) {
  const [rows, setRows] = useState<Candidate[]>([]);
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState<string[]>([]);
  const { refetch } = useConnectors();

  const [source, setSource] = useState("");
  async function load(input: File | string) {
    setRows([]);
    setError(undefined);
    setBusy(true);
    try {
      const file = typeof input === "string" ? new Blob([input]) : input;
      if (file.size > maxImportSize) {
        setSource("");
        throw Error();
      }
      const text = typeof input === "string" ? input : await input.text();
      setSource(text);
      if (text.trim()) setRows(parseServers(text));
    } catch {
      setError(new Error("Introduce un JSON de hasta 1 MB con al menos un servidor MCP."));
    } finally { setBusy(false); }
  }
  useEffect(() => {
    if (initial) void load(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function save({ name, url, token, icon, stdio }: Candidate) {
    if (!url) return;
    setBusy(true);
    setError(undefined);
    const slug = slugify(name);
    if (stdio && !await askConfirm(
      `¿Autorizar la ejecución de ${JSON.stringify([stdio.command, ...(stdio.args ?? [])])} en ${node}? El proceso tendrá acceso a tus archivos y podrá volver a iniciarse cuando se use el conector. Autoriza solo configuraciones de confianza.`,
      "Autorizar y conectar")) {
      setBusy(false);
      return;
    }
    const win = token || stdio ? null : reserveAuthWindow();
    let savingToken = false;
    try {
      const conn = await api.createConnector({
        ...(stdio && { stdio, authorize_stdio: true }),
        name, slug, url, auth: token ? "bearer" : "none", scope: "both",
        enabled: false, preset: "import-json", icon: icon ?? "plug", oauth: {},
      });
      savingToken = !!token;
      if (token) await api.saveConnectorCredentials(conn.id, { bearer_token: token });
      savingToken = false;
      await activate("local", conn.id, win);
      setAdded(previous => [...previous, slug]);
    } catch (e) {
      win?.close();
      setError(savingToken ? new Error("Conector desactivado. Guarda el token desde Credenciales antes de activarlo.") : e);
    } finally {
      await refetch();
      setBusy(false);
    }
  }

  return (
    <Modal title="Importar servidores MCP" onClose={() => { if (!busy) onClose(); }}>
      <div className="space-y-4 text-sm">
        {hint && <p className="rounded-lg bg-slate-100 px-3 py-2 text-xs text-slate-700 dark:bg-raised dark:text-text-secondary">{hint}</p>}
        <div className="space-y-2" onDragOver={e => e.preventDefault()} onDrop={e => {
          if (!e.dataTransfer.files.length) return;
          e.preventDefault();
          if (!busy) void load(e.dataTransfer.files[0]);
        }}>
          <label htmlFor="mcp-json">Pega o escribe la configuración JSON</label>
          <textarea id="mcp-json" spellCheck={false} autoComplete="off" disabled={busy}
            className="block w-full rounded-lg border border-slate-300 bg-transparent p-3 font-mono text-xs dark:border-border"
            rows={7} autoFocus={!initial} placeholder={'{"mcpServers": {}}'} value={source} onChange={e => void load(e.target.value)} />
          <label className="block cursor-pointer rounded-lg border border-dashed border-slate-300 p-4 text-center text-xs focus-within:ring-2 dark:border-border">
            Arrastra un JSON aquí o <span className="underline">selecciona un archivo</span> · hasta 1 MB
            <input aria-label="Configuración JSON" type="file" accept=".json" disabled={busy} className="sr-only"
              onChange={e => { const file = e.target.files?.[0]; e.target.value = ""; if (file) void load(file); }} />
          </label>
        </div>
        <p className="text-xs text-slate-500 dark:text-muted">
          Sirve la configuración de Claude, Cursor, Antigravity, VS Code u OpenCode. Revisa y conecta cada servidor por separado. Los comandos, argumentos, variables y tokens se cifran en {node}.
        </p>
        <ErrorText error={error} />
        {rows.map(row => {
          const slug = slugify(row.name);
          const reason = added.includes(slug) ? "Añadido" : existing.some(c => c.slug === slug) ? "Ya existe" : row.reason;
          return (
            <Card key={row.name}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-2"><ConnectorLogo provider={slug} icon={row.icon} /><strong className="break-all">{row.name}</strong></span>
                {reason ? <StatusPill tone={added.includes(slug) ? "green" : "slate"}>{reason}</StatusPill> :
                  <ConnectAction busy={busy} onConnect={() => save(row)} />}
              </div>
              {row.url && <div className="mt-2 break-all text-xs text-slate-500 dark:text-muted">
                {row.stdio ? "stdio · " + row.stdio.command : row.url}<br />{isLocal(row.url) ? "Local · " + node : "HTTP remoto"}
              </div>}
            </Card>
          );
        })}
      </div>
    </Modal>
  );
}
