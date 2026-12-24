import { CheckCircle, DotsThree, SpinnerGap, WarningCircle } from "@phosphor-icons/react";
import { useState } from "react";
import type { ConnectorView } from "../../api/client";
import type { Mesh, NodeInfo } from "../../api/mesh";
import { Icon } from "../../components/icon";
import { Button, Notice, StatusPill, iconButton } from "../../components/ui";
import { stdioURL } from "../../lib/connector-import";
import { ConnectorLogo, NodeBadge, SCOPES, SectionTitle, Segmented, describe, logos, panel, shortUrl, type Result, type Scope } from "./shared";

type RowActions = {
  onConnect: (c: ConnectorView) => void;
  onCredentials: (c: ConnectorView) => void;
  onToggle: (c: ConnectorView) => void;
  onScope: (c: ConnectorView, scope: Scope) => void;
  onMenu: (c: ConnectorView, x: number, y: number) => void;
};
type Filter = "all" | "chat" | "code" | "attention";

// MyConnectors lists the configured connectors, one per row, with everything
// the user changes often at hand.
export function MyConnectors({ connectors, total, loading, searching, mesh, self, waiting, results, disabled, ...actions }: RowActions & {
  connectors: ConnectorView[]; total: number; loading: boolean; searching: boolean;
  mesh?: Mesh; self?: NodeInfo; waiting: Record<string, unknown>; results: Record<string, Result>; disabled: boolean;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const rows = connectors.map(c => ({ c, info: describe(c, mesh, self) }));
  const attention = rows.filter(r => r.info.attention).length;
  const shown = rows.filter(({ c, info }) => filter === "all" || (filter === "attention" ? info.attention : c.scope === filter || c.scope === "both"));
  const filters: [Filter, string][] = [["all", "Todos"], ["chat", "Chat"], ["code", "Código"]];
  if (attention || filter === "attention") filters.push(["attention", `Por revisar (${attention})`]);
  return (
    <>
      <SectionTitle title="Tus conectores" count={loading ? undefined : shown.length}>
        {total > 0 && <Segmented label="Filtrar tus conectores" value={filter} options={filters} onChange={setFilter} />}
      </SectionTitle>
      {shown.length > 0 ? (
        <ul className={`@container divide-y divide-slate-100 dark:divide-border ${panel}`}>
          {shown.map(({ c, info }) => (
            <ConnectorRow key={c.id} connector={c} info={info} waiting={!!waiting[c.id]} result={results[c.id]} disabled={disabled} {...actions} />
          ))}
        </ul>
      ) : loading ? <Notice loading /> : (
        <Notice>
          {!total ? "Sin conectores todavía."
            : searching ? "Sin resultados."
            : filter === "attention" ? "Todo en orden." : "Sin conectores en este ámbito."}
        </Notice>
      )}
    </>
  );
}

function ConnectorRow({ connector: c, info, waiting, result, disabled, onConnect, onCredentials, onToggle, onScope, onMenu }: RowActions & {
  connector: ConnectorView; info: ReturnType<typeof describe>; waiting: boolean; result?: Result; disabled: boolean;
}) {
  const { local, remote, offline, status, route, action } = info;
  const stdio = c.url === stdioURL;
  const error = !offline && c.status === "error" && !result ? c.last_error : undefined;
  return (
    <li className="space-y-2 px-3 py-3 sm:px-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 @2xl:flex-nowrap">
        <div className={`flex min-w-0 basis-full items-center gap-3 @2xl:flex-1 @2xl:basis-0 ${c.enabled ? "" : "opacity-60"}`}>
          <ConnectorLogo icon={c.icon} provider={logos.has(c.preset) ? c.preset : c.slug} />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <p className="truncate text-sm font-semibold" title={c.name}>{c.name}</p>
              <span className="shrink-0" title={status.title}><StatusPill tone={status.tone}>{status.label}</StatusPill></span>
            </div>
            <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-slate-500 dark:text-muted" title={!stdio ? c.url : undefined}>
              {c.connected && !offline ? <span>{c.tool_count} {c.tool_count === 1 ? "herramienta" : "herramientas"}</span> : <span>{stdio ? "Local" : shortUrl(c.url)}</span>}
              {remote && <><Dot /><NodeBadge node={route} /></>}
            </p>
          </div>
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 @2xl:w-auto @2xl:flex-nowrap">
          <Segmented label={`Ámbito de ${c.name}`} value={c.scope as Scope} options={SCOPES} disabled={disabled} onChange={scope => onScope(c, scope)} />
          <div className="ml-auto flex items-center gap-2">
            {waiting ? (
              <span role="status" className="flex items-center gap-1 text-xs text-amber-700 dark:text-amber-400"><Icon icon={SpinnerGap} className="size-3.5 animate-spin" />Conectando…</span>
            ) : action === "credentials" ? (
              <Button variant="ghost" className="px-2.5 py-1 text-xs" onClick={() => onCredentials(c)}>Credenciales</Button>
            ) : action === "connect" ? (
              <Button className="px-2.5 py-1 text-xs" onClick={() => onConnect(c)}>{remote && !local ? "Autorizar aquí" : "Conectar"}</Button>
            ) : null}
            <button type="button" role="switch" aria-checked={c.enabled} disabled={disabled} onClick={() => onToggle(c)}
              aria-label={`${c.enabled ? "Desactivar" : "Activar"} ${c.name}`} title={c.enabled ? "Desactivar conector" : "Activar conector"}
              className={`relative h-5 w-9 shrink-0 rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50 ${c.enabled ? "bg-emerald-500" : "bg-slate-300 dark:bg-border-strong"}`}>
              <span className={`absolute left-0.5 top-0.5 size-4 rounded-full bg-white shadow transition-transform ${c.enabled ? "translate-x-4" : ""}`} />
            </button>
            <button type="button" aria-label={`Acciones de ${c.name}`} className={iconButton} onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              onMenu(c, r.right, r.bottom + 4);
            }}>
              <Icon icon={DotsThree} className="size-5" />
            </button>
          </div>
        </div>
      </div>
      {error && <ResultText result={{ ok: false, text: error }} />}
      {result && <ResultText result={result} />}
    </li>
  );
}

const Dot = () => <span aria-hidden="true">·</span>;

export const ResultText = ({ result }: { result: Result }) => (
  <p role="status" className={`flex items-start gap-1 text-xs ${result.ok ? "text-emerald-700 dark:text-emerald-400" : "text-red-600 dark:text-red-400"}`}>
    <Icon icon={result.ok ? CheckCircle : WarningCircle} className="mt-0.5 size-3.5 shrink-0" />
    <span className="line-clamp-3 min-w-0 break-words" title={result.text}>
      {result.text}
      {result.url && <>{" "}<a href={result.url} target="_blank" rel="noreferrer" className="font-medium underline underline-offset-2">Abrir inicio de sesión</a></>}
    </span>
  </p>
);
