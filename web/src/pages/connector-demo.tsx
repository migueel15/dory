import { useState } from "react";
import { Button, PageHeader, StatusPill } from "../components/ui";

const nodes = ["Servidor", "Portátil", "Estudio"];

type Integration = {
  name: string;
  source: string;
  transport: string;
  // Each entry represents a usable installation or an authorized cloud session.
  access: string[];
  host?: string;
  stopped?: boolean;
};

const examples: Integration[] = [
  { name: "Notion", source: "Plantilla", transport: "Nube · OAuth", access: [...nodes] },
  { name: "Linear", source: "Antigravity", transport: "Nube · OAuth", access: nodes.slice(1) },
  { name: "Pencil", source: "Escritorio", transport: "stdio", host: nodes[1], access: [nodes[1]] },
  { name: "Figma Desktop", source: "Manual", transport: "HTTP local", host: nodes[2], access: [nodes[2]] },
];

function resolveRoute(item: Integration, agent: string, online: string[]) {
  if (!online.includes(agent)) return { reason: "Agente sin conexión" };
  if (item.host && !online.includes(item.host)) return { reason: "Nodo desconectado" };
  if (item.stopped) return { reason: "Aplicación cerrada" };
  if (!item.access.length) return { reason: "Falta autorización" };
  const target = [agent, ...nodes].find(n => online.includes(n) && item.access.includes(n));
  return target ? { target } : { reason: "Sin nodos autorizados en línea" };
}

// Only retain display metadata. Never store commands, URLs, headers or environment values.
function readConfig(raw: string, host: string): Integration[] {
  const servers = JSON.parse(raw)?.mcpServers;
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) throw Error();
  return Object.entries(servers).map(([name, value]) => {
    const entry = value as Record<string, unknown>;
    if (!name.trim() || !entry) throw Error();
    const source = "Archivo JSON";
    if (typeof entry.command === "string" && entry.command.trim()) {
      return { name, source, transport: "stdio", host, access: [host] };
    }
    const url = new URL(String(entry.serverUrl ?? entry.url));
    if (!["http:", "https:"].includes(url.protocol)) throw Error();
    const local = ["localhost", "[::1]", "127.0.0.1"].includes(url.hostname);
    return { name, source, transport: local ? "HTTP local" : "HTTP remoto",
      host: local ? host : undefined, access: [host] };
  });
}

const panel = "rounded-xl border border-slate-200 bg-white p-4 dark:border-border dark:bg-canvas";
const muted = "text-xs text-slate-500 dark:text-muted";
const action = "rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium hover:bg-slate-100 dark:border-border dark:hover:bg-raised";

export function ConnectorDemo({ onExit }: { onExit: () => void }) {
  const [agent, setAgent] = useState(nodes[0]);
  const [online, setOnline] = useState(nodes);
  const [items, setItems] = useState(examples);
  const [message, setMessage] = useState("");
  const routes = items.map(item => resolveRoute(item, agent, online));

  function change(index: number, patch: Partial<Integration>) {
    setItems(current => current.map((item, i) => i === index ? { ...item, ...patch } : item));
  }

  async function importFile(file: File) {
    try {
      if (file.size > 1024 * 1024) throw Error();
      const entries = readConfig(await file.text(), agent);
      if (!entries.length) throw Error();
      setItems(current => [...current, ...entries]);
      setMessage(`${entries.length} conexiones simuladas en ${agent}. Se han omitido los secretos y comandos.`);
    } catch {
      setMessage("Usa un JSON de hasta 1 MB con mcpServers y command, url o serverUrl en cada entrada.");
    }
  }

  return (
    <div className="space-y-4 text-sm">
      <PageHeader title="Laboratorio MCP" subtitle="Simulación aislada. Al salir se descartan los cambios.">
        <Button onClick={onExit}>Volver al catálogo</Button>
      </PageHeader>
      <section className={panel}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <label>Agente en
            <select className={action + " ml-2 bg-transparent"} value={agent} onChange={e => setAgent(e.target.value)}>
              {nodes.map(n => <option key={n}>{n}</option>)}
            </select>
          </label>
          <strong aria-live="polite">{routes.filter(r => r.target).length} de {items.length} disponibles</strong>
        </div>
        <div className="my-3 grid gap-2 sm:grid-cols-3">
          {nodes.map(n => {
            const active = online.includes(n);
            return (
              <button key={n} aria-pressed={active} className={action + " flex items-center justify-between gap-2"}
                onClick={() => setOnline(active ? online.filter(x => x !== n) : [...online, n])}>
                {n}
                <StatusPill tone={active ? "green" : "slate"}>{active ? "En línea" : "Apagado"}</StatusPill>
              </button>
            );
          })}
        </div>
        <p className={muted}>Pulsa un equipo para apagarlo. Prueba con el portátil y compara la ruta de Linear con la de Pencil.</p>
      </section>
      <div className="grid gap-3 lg:grid-cols-2">
        {items.map((item, i) => {
          const { target, reason } = routes[i];
          return (
            <article key={i} className={panel + " space-y-3"}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="break-all font-semibold">{item.name}</h3>
                  <p className={muted}>{item.source} · {item.transport}</p>
                </div>
                <StatusPill tone={target ? "green" : "amber"}>
                  {target ? target === agent ? "Directo" : "Vía malla" : reason}
                </StatusPill>
              </div>
              <div className="rounded-lg bg-slate-50 p-3 text-xs dark:bg-raised">
                {target ? [agent, ...(target === agent ? [] : [target]), item.name].join(" → ")
                  : item.host ? "Instalado en " + item.host : "Sin ruta disponible"}
              </div>
              {item.host ? (
                <button className={action} onClick={() => change(i, { stopped: !item.stopped })}>
                  {item.stopped ? "Abrir" : "Cerrar"} aplicación en {item.host}
                </button>
              ) : (
                <fieldset className="flex flex-wrap gap-3 text-xs">
                  <legend className={muted + " mb-2"}>Equipos con acceso directo</legend>
                  {nodes.map(n => (
                    <label key={n} className="flex items-center gap-1">
                      <input type="checkbox" checked={item.access.includes(n)}
                        onChange={e => change(i, { access: e.target.checked ? [...item.access, n] : item.access.filter(x => x !== n) })} />
                      {n}
                    </label>
                  ))}
                </fieldset>
              )}
            </article>
          );
        })}
      </div>
      <section className={panel + " space-y-3"}>
        <h3 className="font-semibold">Simular una importación en {agent}</h3>
        <p className={muted}>El archivo se lee solo en el navegador. Se simula el acceso inicial desde el equipo elegido. No se ejecutan comandos ni se abren conexiones.</p>
        <input aria-label="Configuración MCP" type="file" accept=".json" className="max-w-full text-xs"
          onChange={e => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void importFile(file);
          }} />
        <p role="status" className={muted}>{message}</p>
      </section>
    </div>
  );
}
