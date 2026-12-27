import { ArrowSquareOut, Check, Plus, SealCheck, SpinnerGap } from "@phosphor-icons/react";
import { useState } from "react";
import type { ConnectorView } from "../../api/client";
import type { CatalogEntry, CatalogQuery } from "../../api/connectors";
import { useConnectorCatalog } from "../../api/queries/connectors";
import { Icon } from "../../components/icon";
import { Button, ErrorText, Notice, Select, Segmented } from "../../components/ui";
import { ResultText } from "./my-connectors";
import { AUTH_LABELS, ConnectorLogo, SectionTitle, panel, type Result } from "./shared";

type TransportFilter = NonNullable<CatalogQuery["transport"]>;
type AuthFilter = NonNullable<CatalogQuery["auth"]>;

const TRANSPORT_FILTERS: [TransportFilter, string][] = [["all", "Todos"], ["http", "Remotos"], ["stdio", "Locales"]];
const AUTH_FILTERS: { value: AuthFilter; label: string }[] = [
  { value: "all", label: "Acceso" },
  { value: "oauth", label: "OAuth" },
  { value: "byo_oauth", label: "Credenciales" },
  { value: "bearer", label: "Bearer" },
  { value: "none", label: "Sin auth" },
];

// What the catalog shows about an entry that is already a connector.
export type EntryState = { connector: ConnectorView; canConnect: boolean; waiting: boolean; result?: Result };

export function CatalogSection({ query, creating, addError, stateOf, onAdd, onConnect }: {
  query: string;
  creating: boolean;
  addError: unknown;
  stateOf: (entry: CatalogEntry) => EntryState | undefined;
  onAdd: (entry: CatalogEntry, preferStdio: boolean) => void;
  onConnect: (c: ConnectorView) => void;
}) {
  const [verified, setVerified] = useState(true);
  const [transport, setTransport] = useState<TransportFilter>("all");
  const [auth, setAuth] = useState<AuthFilter>("all");
  const catalog = useConnectorCatalog({ q: query, transport, auth, verified, limit: 24 });
  const pages = catalog.data?.pages ?? [];
  const items = [...new Map(pages.flatMap(p => p.items ?? []).map(it => [it.id, it])).values()];
  const filtered = transport !== "all" || auth !== "all";
  const clear = () => { setTransport("all"); setAuth("all"); };

  return (
    <>
      <SectionTitle title="Catálogo">
        {catalog.isFetching && !catalog.isFetchingNextPage && <Icon icon={SpinnerGap} aria-label="Buscando" className="size-4 animate-spin text-slate-500 dark:text-muted" />}
        <Segmented size="sm" label="Origen del catálogo" value={verified ? "verified" : "all"} onChange={v => setVerified(v === "verified")}
          options={[["verified", "Verificados"], ["all", "Todos"]]} />
      </SectionTitle>
      <div className="flex flex-wrap items-center gap-2">
        <Segmented size="sm" label="Tipo de servidor" value={transport} options={TRANSPORT_FILTERS} onChange={setTransport} />
        <Select ariaLabel="Autenticación" className="w-36" value={auth} onChange={v => setAuth(v as AuthFilter)} options={AUTH_FILTERS} />
        {filtered && <Button type="button" variant="bare" className="px-2 py-1 text-xs" onClick={clear}>Limpiar</Button>}
      </div>

      {pages.some(p => p.registry_unavailable) && (
        <Notice>
          No se pudo consultar el registro oficial de MCP. Se muestran los conectores integrados.{" "}
          <button type="button" className="underline" onClick={() => void catalog.refetch()}>Reintentar</button>
        </Notice>
      )}
      <ErrorText error={catalog.error ?? addError} />

      {catalog.isPending ? <CatalogSkeleton /> : (
        <div aria-busy={catalog.isPlaceholderData} className={`grid gap-2.5 transition-opacity sm:grid-cols-2 ${catalog.isPlaceholderData ? "opacity-60" : ""}`}>
          {items.map(entry => (
            <CatalogCard key={entry.id} entry={entry} state={stateOf(entry)} transport={transport} creating={creating} onAdd={onAdd} onConnect={onConnect} />
          ))}
        </div>
      )}
      {catalog.isSuccess && !items.length && (
        <Notice>
          {catalog.hasNextPage ? "Nada en esta página del registro. Sigue buscando en las siguientes." : "Ningún conector del catálogo coincide."}
          {filtered && <>{" "}<button type="button" className="underline" onClick={clear}>Quitar filtros</button></>}
        </Notice>
      )}
      {(catalog.hasNextPage || (verified && query)) && !catalog.isPending && (
        <div className="flex flex-wrap justify-center gap-2 pt-1">
          {catalog.hasNextPage && (
            <Button type="button" variant="ghost" disabled={catalog.isFetching} onClick={() => void catalog.fetchNextPage()}>
              {catalog.isFetchingNextPage && <Icon icon={SpinnerGap} className="size-4 animate-spin" />}
              {catalog.isFetchingNextPage ? "Cargando…" : "Cargar más"}
            </Button>
          )}
          {verified && query && <Button type="button" variant="ghost" onClick={() => setVerified(false)}>Buscar en el registro completo</Button>}
        </div>
      )}
    </>
  );
}

function CatalogCard({ entry, state, transport, creating, onAdd, onConnect }: {
  entry: CatalogEntry; state?: EntryState; transport: TransportFilter; creating: boolean;
  onAdd: (entry: CatalogEntry, preferStdio: boolean) => void; onConnect: (c: ConnectorView) => void;
}) {
  const remote = entry.remotes?.[0];
  const pkg = entry.packages?.[0];
  const link = entry.website_url || entry.repository_url;
  const facts = [remote && "Remoto", pkg && `Local (${pkg.command})`, remote && (AUTH_LABELS[remote.auth] ?? remote.auth)].filter(Boolean).join(" · ");
  return (
    <article className={`flex min-w-0 flex-col gap-2 p-3 ${panel}`}>
      <div className="flex items-center gap-3">
        <ConnectorLogo provider={entry.source === "builtin" ? entry.slug : ""} icon={entry.icon} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1">
            <h3 className="truncate text-sm font-semibold" title={entry.name}>{entry.name}</h3>
            {entry.verified && <span role="img" aria-label="Verificado" title="Verificado" className="inline-flex shrink-0 text-emerald-600 dark:text-emerald-400"><Icon icon={SealCheck} className="size-3.5" /></span>}
            {link && (
              <a href={link} target="_blank" rel="noreferrer" title="Abrir documentación" aria-label={`Documentación de ${entry.name}`}
                className="shrink-0 p-1 text-slate-500 hover:text-slate-900 dark:text-muted dark:hover:text-text"><Icon icon={ArrowSquareOut} className="size-3.5" /></a>
            )}
          </div>
          <p className="truncate text-xs text-slate-500 dark:text-muted" title={entry.description || facts}>{entry.description || facts}</p>
        </div>
        {!state ? (
          <Button type="button" variant="ghost" disabled={creating} className="px-2.5 py-1 text-xs" aria-label={`Añadir ${entry.name}`} onClick={() => onAdd(entry, transport === "stdio" || !remote)}>
            <Icon icon={Plus} className="size-3.5" />Añadir
          </Button>
        ) : state.waiting ? (
          <span role="status" className="flex shrink-0 items-center gap-1 text-xs text-amber-700 dark:text-amber-400"><Icon icon={SpinnerGap} className="size-3.5 animate-spin" />Conectando…</span>
        ) : state.canConnect ? (
          <Button type="button" className="px-2.5 py-1 text-xs" onClick={() => onConnect(state.connector)}>Conectar</Button>
        ) : (
          <span className="flex shrink-0 items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400"><Icon icon={Check} className="size-3.5" />Añadido</span>
        )}
      </div>
      {state?.result && !state.result.ok && <ResultText result={state.result} />}
    </article>
  );
}

const SKELETON_ROWS = [
  ["w-24", "w-4/5"],
  ["w-32", "w-3/4"],
  ["w-28", "w-5/6"],
  ["w-20", "w-2/3"],
  ["w-36", "w-4/5"],
  ["w-24", "w-3/4"],
  ["w-28", "w-5/6"],
  ["w-32", "w-2/3"],
] as const;

function CatalogSkeleton() {
  return (
    <div role="status">
      <span className="sr-only">Cargando catálogo…</span>
      <div aria-hidden="true" className="grid gap-2.5 sm:grid-cols-2">
        {SKELETON_ROWS.map(([titleW, descW], i) => (
          <div key={i} className={`flex min-w-0 flex-col gap-2 p-3 motion-safe:animate-pulse ${panel}`}>
            <div className="flex items-center gap-3">
              <div className="size-9 shrink-0 rounded-lg bg-slate-200 dark:bg-hover" />
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className={`h-4 rounded bg-slate-200 dark:bg-hover ${titleW}`} />
                <div className={`h-3 rounded bg-slate-100 dark:bg-raised ${descW}`} />
              </div>
              <div className="h-7 w-[74px] shrink-0 rounded-lg bg-slate-100 dark:bg-raised" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
