import { useState } from "react";
import { Button, ErrorText, Input, Textarea } from "../../components/ui";
import type { MCPServer } from "../../api/client";
import { ALL_NODES, useNodeSettings, type SectionProps } from "./settings-node";

type Editing = number | "new" | null;

type Draft = {
  name: string;
  command: string;
  args: string;
  env: string;
  enabled: boolean;
};

const empty: Draft = { name: "", command: "", args: "", env: "", enabled: true };

const toDraft = (s: MCPServer): Draft => ({
  name: s.name,
  command: s.command,
  args: (s.args ?? []).join("\n"),
  env: Object.entries(s.env ?? {}).map(([k, v]) => `${k}=${v}`).join("\n"),
  enabled: s.enabled,
});

const fromDraft = (d: Draft): MCPServer => {
  const args = d.args.split("\n").map((a) => a.trim()).filter(Boolean);
  const env: Record<string, string> = {};
  for (const line of d.env.split("\n")) {
    const i = line.indexOf("=");
    if (i > 0) env[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  const server: MCPServer = { name: d.name.trim(), command: d.command.trim(), enabled: d.enabled };
  if (args.length) server.args = args;
  if (Object.keys(env).length) server.env = env;
  return server;
};

// MCPSettings edits the external MCP servers of a node. Their commands run on
// the node, so they are local settings and the list is edited one node at a time.
export function MCPSettings({ node }: SectionProps) {
  const settings = useNodeSettings(node);
  const [editing, setEditing] = useState<Editing>(null);
  const [draft, setDraft] = useState<Draft>(empty);
  const servers = settings.get("mcp_servers") ?? [];
  const disabled = node === ALL_NODES || !settings.loaded || settings.pending;

  const start = (i: number | "new") => {
    setDraft(i === "new" ? empty : toDraft(servers[i]));
    setEditing(i);
  };
  const save = (next: MCPServer[]) => {
    settings.setPath(["mcp_servers"], next);
    setEditing(null);
  };
  const apply = () => {
    const server = fromDraft(draft);
    save(editing === "new" ? [...servers, server] : servers.map((s, i) => (i === editing ? server : s)));
  };
  const toggle = (i: number) => save(servers.map((s, j) => (j === i ? { ...s, enabled: !s.enabled } : s)));
  const remove = (i: number) => save(servers.filter((_, j) => j !== i));

  return (
    <section aria-labelledby="mcp-title" className="space-y-4">
      <h2 id="mcp-title" className="text-lg font-semibold">Servidores MCP del nodo</h2>
      <p className="text-sm text-slate-600 dark:text-muted">
        Dory inyecta estos servidores por stdio en los hilos de este nodo, junto al suyo. Los comandos se ejecutan en el nodo: usa rutas locales.
      </p>

      {node === ALL_NODES && <p className="text-sm text-amber-600 dark:text-amber-400">Elige un nodo para editar sus servidores MCP; los comandos son propios de cada máquina.</p>}

      {settings.loaded && servers.length === 0 && <p className="text-sm text-slate-500 dark:text-muted">Este nodo no tiene servidores MCP adicionales.</p>}

      <ul className="space-y-2">
        {servers.map((s, i) => (
          <li key={`${s.name}-${i}`} className="flex items-start gap-3 rounded-md border border-slate-200 p-3 text-sm dark:border-border">
            <input type="checkbox" className="mt-1" aria-label={`Activar ${s.name}`} checked={s.enabled} disabled={disabled || editing !== null && editing !== i} onChange={() => toggle(i)} />
            <div className="min-w-0 flex-1">
              <strong className="block font-medium">{s.name}</strong>
              <code className="block truncate text-xs text-slate-600 dark:text-muted">{[s.command, ...(s.args ?? [])].join(" ")}</code>
              {s.env && Object.keys(s.env).length > 0 && <span className="block text-xs text-slate-500 dark:text-muted">Variables: {Object.keys(s.env).join(", ")}</span>}
            </div>
            <Button type="button" variant="ghost" disabled={disabled} onClick={() => start(i)}>Editar</Button>
            <Button type="button" variant="danger" disabled={disabled} onClick={() => remove(i)}>Quitar</Button>
          </li>
        ))}
      </ul>

      {editing === null ? (
        <Button type="button" disabled={disabled} onClick={() => start("new")}>Añadir servidor</Button>
      ) : (
        <div className="space-y-2 rounded-md border border-slate-200 p-3 dark:border-border">
          <label className="block text-sm">
            <span className="font-medium">Nombre</span>
            <Input className="mt-1" value={draft.name} disabled={settings.pending} placeholder="zenda" onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            <span className="text-xs text-slate-500 dark:text-muted">Minúsculas, números, guion y guion bajo. No puede ser «dory».</span>
          </label>
          <label className="block text-sm">
            <span className="font-medium">Comando</span>
            <Input className="mt-1" value={draft.command} disabled={settings.pending} placeholder="zenda" onChange={(e) => setDraft({ ...draft, command: e.target.value })} />
          </label>
          <label className="block text-sm">
            <span className="font-medium">Argumentos</span>
            <Textarea className="mt-1" rows={2} value={draft.args} disabled={settings.pending} placeholder={"mcp"} onChange={(e) => setDraft({ ...draft, args: e.target.value })} />
            <span className="text-xs text-slate-500 dark:text-muted">Uno por línea.</span>
          </label>
          <label className="block text-sm">
            <span className="font-medium">Variables de entorno</span>
            <Textarea className="mt-1" rows={2} value={draft.env} disabled={settings.pending} placeholder={"TOKEN=valor"} onChange={(e) => setDraft({ ...draft, env: e.target.value })} />
            <span className="text-xs text-slate-500 dark:text-muted">Una por línea, con el formato KEY=valor.</span>
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={draft.enabled} disabled={settings.pending} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })} />
            Activado
          </label>
          <div className="flex gap-2">
            <Button type="button" disabled={settings.pending || !draft.name.trim() || !draft.command.trim()} onClick={apply}>Guardar</Button>
            <Button type="button" variant="ghost" onClick={() => setEditing(null)}>Cancelar</Button>
          </div>
        </div>
      )}

      <ErrorText error={settings.error} />
    </section>
  );
}
