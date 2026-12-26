import { ArrowCircleUp,ArrowSquareOut,ArrowsClockwise,Check,CheckCircle,Copy,DeviceMobile,DotsThree,Key,Plus,WifiHigh,X } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect,useRef,useState } from "react";
import { type NodeUpdate,type Provider } from "../../api/client";
import { useMesh,useNode,useNodeProviders,usePairedDevices } from "../../api/queries/hooks";
import { qk } from "../../api/queries/keys";
import { useCheckMeshUpdates,usePair,usePairCode,useRevokeDevice,useRevokePeer,useSetPeerEnabled,useUpdateMesh,useUpdateNode } from "../../api/queries/settings";
import { askConfirm } from "../../components/confirm";
import { EnvIconPicker } from "../../components/env-icon";
import { pickRelease,ReleaseNotesList,useMeshUpdates } from "../../components/mesh-update";
import { Button,ErrorText,Input } from "../../components/ui";
import { ProviderIcon } from "../composer/launch-picker";
import type { SectionProps } from "./settings-node";

type Row = { id: string; name: string; icon?: string; os?: string; version?: string; local: boolean; state: "on" | "off" | "disabled"; seen?: string; incompatible?: boolean };
type Panel = "add" | "code" | null;

// ConnectionsSettings is the "Conexiones" section: the nodes of the mesh with
// what matters about each one (state, version, updates, providers), and how to
// add a new one. It is global, so it ignores the node selector.
export function ConnectionsSettings(_: SectionProps) {
  const qc = useQueryClient();
  const [panel, setPanel] = useState<Panel>(null);
  const node = useNode({ refetchInterval: 15_000 });
  const mesh = useMesh({ refetchInterval: 5_000 });
  const updates = useMeshUpdates();
  const recheck = useCheckMeshUpdates({ onSuccess: (d) => qc.setQueryData(qk.meshUpdate(), d) });
  const all = useUpdateMesh({ providers: true, force: false }, { onSuccess: (d) => qc.setQueryData(qk.meshUpdate(), d) });
  const rows: Row[] = [];
  if (node.data) rows.push({ id: node.data.node.id, name: node.data.node.name, icon: node.data.node.icon, os: node.data.node.os, version: node.data.node.version, local: true, state: "on" });
  for (const p of mesh.data?.peers ?? []) if (!p.revoked) rows.push({ id: p.id, name: p.name, icon: p.info.node?.icon, os: p.info.node?.os, version: p.info.node?.version, local: false, state: p.disabled ? "disabled" : p.connected ? "on" : "off", seen: p.last_seen, incompatible: p.incompatible });
  const byNode = new Map((updates.data ?? []).map((u) => [u.node, u]));
  const pending = (updates.data ?? []).filter((u) => u.status?.available || u.status?.providers.some((p) => p.available)).length;
  const release = pickRelease(updates.data ?? []);
  const discovered = mesh.data?.discovered ?? [];
  const onUpdateAll = async () => {
    const ok = await askConfirm(
      `¿Actualizar ${pending === 1 ? "1 entorno" : `${pending} entornos`} y sus proveedores? Cada uno se reinicia al terminar.`,
      "Actualizar",
      false,
    );
    if (ok) all.mutate();
  };
  const togglePanel = (next: Exclude<Panel, null>) => setPanel((cur) => (cur === next ? null : next));
  return (
    <section aria-labelledby="connections-title" className="space-y-6">
      <div className="flex items-center gap-2">
        <h2 id="connections-title" className="text-lg font-semibold">Conexiones</h2>
      </div>
      <ErrorText error={node.error ?? mesh.error ?? all.error ?? recheck.error} />

      <div className="space-y-2.5">
        <div className="flex min-h-7 flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-muted">Actualizaciones</h3>
          <button type="button" title="Buscar actualizaciones" aria-label="Buscar actualizaciones" disabled={recheck.isPending} onClick={() => recheck.mutate()}
            className="inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-muted dark:hover:bg-raised dark:hover:text-text">
            <Icon icon={ArrowsClockwise} className={`size-3.5 ${recheck.isPending ? "animate-spin" : ""}`} aria-hidden="true" />
            Buscar actualizaciones
          </button>
        </div>
        {pending > 0 ? (
          <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 dark:border-border dark:bg-raised/40">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <h4 className="text-sm font-semibold text-slate-900 dark:text-text">
                  {release?.release.title || release?.release.tag || "Actualización disponible"}
                </h4>
                <p className="text-xs text-slate-500 dark:text-muted">
                  {pending === 1 ? "1 entorno listo para actualizar." : `${pending} entornos listos para actualizar.`}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {release?.release.url && (
                  <a
                    href={release.release.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 dark:border-border dark:bg-surface dark:text-muted dark:hover:text-text"
                  >
                    Ver en GitHub
                    <Icon icon={ArrowSquareOut} className="size-3.5" aria-hidden="true" />
                  </a>
                )}
                <Button disabled={all.isPending} onClick={onUpdateAll}>
                  <Icon icon={ArrowCircleUp} className="mr-1.5 size-4" aria-hidden="true" />
                  {pending === 1 ? "Actualizar" : `Actualizar todo (${pending})`}
                </Button>
              </div>
            </div>
            {!!release?.release.notes?.length && (
              <div className="mt-3.5 border-t border-slate-200/80 pt-3 dark:border-border">
                <div className="mb-2 text-[11px] font-medium uppercase tracking-wide text-slate-400 dark:text-muted">
                  Novedades de esta versión
                </div>
                <ReleaseNotesList notes={release.release.notes} max={5} />
              </div>
            )}
          </div>
        ) : (
          <div className="flex items-center gap-2 rounded-xl border border-slate-200 px-4 py-3 text-xs text-slate-500 dark:border-border dark:text-muted">
            <Icon icon={CheckCircle} weight="fill" className="size-4 text-emerald-500" aria-hidden="true" />
            Todos los entornos están al día.
          </div>
        )}
      </div>

      <div className="space-y-2.5">
        <div className="flex min-h-7 flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-muted">Entornos</h3>
            <span className="inline-flex h-5 items-center rounded-full bg-slate-100 px-2 text-[11px] font-medium text-slate-600 dark:bg-raised dark:text-muted">{rows.length}</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button type="button" onClick={() => togglePanel("code")} aria-expanded={panel === "code"}
              className={`inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                panel === "code"
                  ? "border-accent bg-accent/10 text-accent dark:border-accent dark:text-accent-text"
                  : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-border dark:bg-surface dark:text-text dark:hover:bg-raised"
              }`}>
              <Icon icon={Key} className="size-3.5" aria-hidden="true" />
              Mostrar código
            </button>
            <button type="button" onClick={() => togglePanel("add")} aria-expanded={panel === "add"}
              className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-slate-900 px-2.5 text-xs font-medium text-white transition-colors hover:bg-slate-700 dark:bg-accent dark:hover:bg-accent-hover">
              <Icon icon={Plus} className="size-3.5" aria-hidden="true" />
              Añadir entorno
            </button>
          </div>
        </div>
        {panel === "add" && <AddConnectionPanel onClose={() => setPanel(null)} />}
        {panel === "code" && <ShowCodePanel onClose={() => setPanel(null)} />}
        <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 dark:divide-border dark:border-border">
          {rows.map((r) => <NodeCard key={r.id} row={r} update={byNode.get(r.id)} />)}
        </div>
      </div>

      <DiscoveredSection discovered={discovered} />
      <Phones />
    </section>
  );
}

const STATE = {
  on: { dot: "bg-emerald-500", text: "Conectado" },
  off: { dot: "bg-slate-400", text: "Desconectado" },
  disabled: { dot: "bg-amber-500", text: "Desactivado" },
};

// NodeCard is one environment: name and state, what can be updated with one
// click, and its providers.
function NodeCard({ row: r, update }: { row: Row; update?: NodeUpdate }) {
  const qc = useQueryClient();
  const [menu, setMenu] = useState(false);
  const providers = useNodeProviders(r.local ? "local" : r.id, { enabled: r.state === "on", staleTime: 60_000 });
  const st = update?.status;
  const core = !!st?.available;
  const provUpdates = st?.providers.filter((p) => p.available) ?? [];
  const run = useUpdateNode(r.local ? "local" : r.id, provUpdates.length > 0, {
    onSettled: () => qc.invalidateQueries({ queryKey: qk.meshUpdate() }),
  });
  const toggle = useSetPeerEnabled({ onSuccess: () => qc.invalidateQueries({ queryKey: qk.mesh() }) });
  const remove = useRevokePeer({ onSuccess: () => qc.invalidateQueries({ queryKey: qk.mesh() }) });
  const failure = (run.error as Error | null)?.message || update?.error;
  const updating = st?.state === "updating" || run.isPending;
  const hasUpdate = core || provUpdates.length > 0;
  const s = STATE[r.state];
  return (
    <div className="px-4 py-3">
      <div className="flex items-center gap-3">
        <EnvIconPicker node={r.local ? "local" : r.id} icon={r.icon} os={r.os} name={r.name} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-sm font-semibold leading-5">{r.name}</span>
            {r.local && (
              <span className="inline-flex h-5 items-center rounded-md border border-slate-200/80 bg-slate-50 px-1.5 text-[11px] font-medium text-slate-600 dark:border-border dark:bg-raised dark:text-muted">
                Este equipo
              </span>
            )}
            {!!providers.data?.length && <ProviderChips list={providers.data} />}
          </div>
          <div className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-500 dark:text-muted">
            <span className={`size-1.5 rounded-full ${s.dot}`} aria-hidden="true" />{s.text}
            {r.state === "off" && r.seen && <span>· visto {new Date(r.seen).toLocaleDateString()}</span>}
            {r.version && <span>· Dory {r.version}</span>}
          </div>
        </div>
        <div className="ml-auto flex items-center gap-1">
          {updating ? (
            <span className="inline-flex h-6 items-center gap-1.5 rounded-md bg-blue-50 px-2 text-xs font-medium text-blue-700 dark:bg-blue-500/15 dark:text-blue-300">
              <Icon icon={ArrowsClockwise} className="size-3.5 animate-spin" aria-hidden="true" />
              {st?.progress?.percent ? `Actualizando… ${Math.round(st.progress.percent)}%` : "Actualizando…"}
            </span>
          ) : hasUpdate ? (
            <div className="group relative flex">
              <button
                type="button"
                aria-label={`Actualizar ${r.name}`}
                onClick={() => run.mutate(false)}
                className="grid size-7 place-items-center rounded-md p-0 leading-none text-blue-600 transition-colors hover:bg-blue-50 dark:text-accent-text dark:hover:bg-accent-subtle"
              >
                <Icon icon={ArrowCircleUp} className="block size-4 shrink-0" aria-hidden="true" />
              </button>
              <div
                role="tooltip"
                className="pointer-events-none invisible absolute right-0 top-full z-20 mt-1.5 w-max max-w-60 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs opacity-0 shadow-lg transition-opacity group-hover:visible group-hover:opacity-100 dark:border-border dark:bg-raised"
              >
                <div className="mb-1 font-medium text-slate-900 dark:text-text">Actualizaciones disponibles</div>
                <ul className="space-y-0.5 text-[11px] text-slate-600 dark:text-muted">
                  {core && <li>Dory {st?.current} → {st?.latest}</li>}
                  {provUpdates.map((p) => <li key={p.id}>{p.name} {p.current} → {p.latest}</li>)}
                </ul>
              </div>
            </div>
          ) : st && st.channel !== "dev" ? (
            <span className="mr-1 inline-flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
              <Icon icon={CheckCircle} weight="fill" className="size-3.5" aria-hidden="true" />
              Al día
            </span>
          ) : null}
          <div className="relative">
            <button type="button" aria-label="Más acciones" onClick={() => setMenu(!menu)} onBlur={() => setTimeout(() => setMenu(false), 150)}
              className="inline-flex size-7 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 dark:text-muted dark:hover:bg-raised">
              <Icon icon={DotsThree} className="size-4 shrink-0" aria-hidden="true" />
            </button>
            {menu && (
              <div className="absolute right-0 z-10 mt-1 w-44 rounded-lg border border-slate-200 bg-white p-1 text-sm shadow-lg dark:border-border dark:bg-raised">
                {hasUpdate && !updating ? (
                  <button type="button" className="w-full rounded px-2 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-hover" onMouseDown={() => run.mutate(false)}>
                    Actualizar
                  </button>
                ) : r.local ? (
                  <span className="block px-2 py-1.5 text-xs text-slate-400 dark:text-muted">Sin actualizaciones</span>
                ) : null}
                {!r.local && (
                  <>
                    <button type="button" className="w-full rounded px-2 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-hover" onMouseDown={() => toggle.mutate({ id: r.id, enabled: r.state === "disabled" })}>{r.state === "disabled" ? "Activar" : "Desactivar"}</button>
                    <button type="button" className="w-full rounded px-2 py-1.5 text-left text-red-600 hover:bg-slate-100 dark:text-red-400 dark:hover:bg-hover"
                      onMouseDown={() => askConfirm(`¿Eliminar ${r.name}? Habrá que emparejarlo de nuevo.`, "Eliminar").then((ok) => ok && remove.mutate(r.id))}>Eliminar</button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
      {r.incompatible && <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">Versión de malla incompatible. Actualiza Dory en {r.name}.</p>}
      {st?.state === "failed" && <p className="mt-2 text-xs text-red-600 dark:text-red-400">La actualización falló: {st.error}</p>}
      {failure && !updating && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-red-600 dark:text-red-400">
          <span>No se pudo actualizar: {failure}</span>
          {r.state === "on" && (
            <button type="button" className="font-medium underline"
              onClick={async () => (await askConfirm(`¿Actualizar ${r.name} igualmente? Se cortarán los turnos en marcha.`, "Actualizar")) && run.mutate(true)}>Actualizar igualmente</button>
          )}
        </div>
      )}
      {(st?.active_turns ?? 0) > 0 && (core || provUpdates.length > 0) && <p className="mt-2 text-xs text-slate-500 dark:text-muted">Tiene {st!.active_turns} turnos en marcha: se actualizará cuando terminen.</p>}
      <ErrorText error={toggle.error ?? remove.error} />
    </div>
  );
}

function ProviderChips({ list }: { list: Provider[] }) {
  const shown = list.filter((p) => p.installed && p.enabled !== false);
  if (!shown.length) return null;
  return (
    <div className="inline-flex h-5 items-center gap-1.5 rounded-md border border-slate-200/80 bg-slate-50 px-1.5 dark:border-border dark:bg-raised">
      {shown.map((p) => (
        <span
          key={p.id}
          className="relative inline-flex items-center justify-center [&_img]:!size-3 [&_svg]:!size-3"
          title={p.logged_in === false ? `${p.name} (sin sesión)` : p.name}
          aria-label={p.logged_in === false ? `${p.name} (sin sesión)` : p.name}
        >
          <ProviderIcon driver={p.driver ?? p.id} compact />
          {p.logged_in === false && (
            <span className="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-amber-500 ring-1 ring-slate-50 dark:ring-raised" aria-hidden="true" />
          )}
        </span>
      ))}
    </div>
  );
}

// AddConnectionPanel pairs a new node by address and pairing code.
function AddConnectionPanel({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [address, setAddress] = useState("");
  const [typed, setTyped] = useState("");
  const pair = usePair(address.trim(), typed.trim(), {
    onSuccess: () => {
      setAddress("");
      setTyped("");
      qc.invalidateQueries({ queryKey: qk.mesh() });
      onClose();
    },
  });
  return (
    <form
      className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/60 p-4 dark:border-border dark:bg-raised/40"
      onSubmit={(e) => { e.preventDefault(); if (address.trim() && typed.trim()) pair.mutate(); }}
    >
      <div className="flex items-center justify-between gap-2">
        <div>
          <h4 className="text-sm font-semibold">Conectar por dirección</h4>
          <p className="text-xs text-slate-500 dark:text-muted">Escribe la dirección del equipo y el código que muestra.</p>
        </div>
        <button type="button" aria-label="Cerrar" onClick={onClose}
          className="grid size-7 place-items-center rounded-md text-slate-500 hover:bg-slate-200/70 hover:text-slate-900 dark:text-muted dark:hover:bg-raised dark:hover:text-text">
          <Icon icon={X} className="size-4" aria-hidden="true" />
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Input bare className="min-w-48 flex-1 rounded-lg bg-slate-100 px-2.5 py-1.5 text-slate-900 placeholder:text-slate-400 dark:bg-raised dark:text-text dark:placeholder:text-muted" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="servidor:7710" />
        <Input bare className="w-40 rounded-lg bg-slate-100 px-2.5 py-1.5 font-mono text-slate-900 placeholder:text-slate-400 dark:bg-raised dark:text-text dark:placeholder:text-muted" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="1234-5678" />
        <Button disabled={!address.trim() || !typed.trim() || pair.isPending}>{pair.isPending ? "Conectando…" : "Conectar"}</Button>
      </div>
      <ErrorText error={pair.error} />
    </form>
  );
}

// DiscoveredSection lists nodes found on the local network in a single card.
function DiscoveredSection({ discovered }: { discovered: { id: string; name: string; address: string }[] }) {
  const qc = useQueryClient();
  const [target, setTarget] = useState<{ address: string; name: string } | null>(null);
  const [typed, setTyped] = useState("");
  const codeInput = useRef<HTMLInputElement>(null);
  const pair = usePair(target?.address.trim() ?? "", typed.trim(), {
    onSuccess: () => {
      setTarget(null);
      setTyped("");
      qc.invalidateQueries({ queryKey: qk.mesh() });
    },
  });
  const pick = (address: string, name: string) => {
    if (target?.address === address) {
      setTarget(null);
      setTyped("");
      return;
    }
    setTarget({ address, name });
    setTyped("");
    setTimeout(() => codeInput.current?.focus(), 0);
  };
  return (
    <div className="space-y-2.5">
      <div className="flex items-center gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-muted">En tu red</h3>
        {discovered.length > 0 && (
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-raised dark:text-muted">{discovered.length}</span>
        )}
      </div>
      <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 dark:divide-border dark:border-border">
        {discovered.length ? discovered.map((d) => (
          <div key={d.id} className="px-4 py-3">
            <div className="flex items-center gap-3">
              <Icon icon={WifiHigh} className="size-4 shrink-0 text-slate-400 dark:text-muted" aria-hidden="true" />
              <div className="min-w-0">
                <div className="text-sm font-medium">{d.name}</div>
                <div className="text-xs text-slate-500 dark:text-muted">{d.address}</div>
              </div>
              <Button variant="ghost" className="ml-auto text-xs" onClick={() => pick(d.address, d.name)}>
                {target?.address === d.address ? "Cancelar" : "Conectar"}
              </Button>
            </div>
            {target?.address === d.address && (
              <form
                className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 dark:border-border"
                onSubmit={(e) => { e.preventDefault(); if (typed.trim()) pair.mutate(); }}
              >
                <span className="w-full text-xs text-slate-500 dark:text-muted">
                  Escribe el código que muestra <strong className="text-slate-900 dark:text-text">{d.name}</strong>.
                </span>
                <Input ref={codeInput} className="w-40 font-mono" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="1234-5678" />
                <Button disabled={!typed.trim() || pair.isPending}>{pair.isPending ? "Conectando…" : "Conectar"}</Button>
                <div className="w-full"><ErrorText error={pair.error} /></div>
              </form>
            )}
          </div>
        )) : (
          <div className="flex items-center gap-2 px-4 py-3 text-xs text-slate-500 dark:text-muted">
            <Icon icon={WifiHigh} className="size-4 shrink-0" aria-hidden="true" />
            Buscando equipos con Dory en tu red…
          </div>
        )}
      </div>
    </div>
  );
}

// ShowCodePanel generates and displays this node's pairing code on demand.
function ShowCodePanel({ onClose }: { onClose: () => void }) {
  const [code, setCode] = useState<{ code: string; expires_at: string }>();
  const [copied, setCopied] = useState(false);
  const show = usePairCode({ onSuccess: setCode });
  useEffect(() => {
    show.mutate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const copy = () => {
    if (!code?.code) return;
    navigator.clipboard?.writeText(code.code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    });
  };
  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 dark:border-border dark:bg-raised/40">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1">
          <h4 className="text-sm font-semibold">Código para conectar a este equipo</h4>
          {code ? (
            <>
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <p className="font-mono text-2xl font-semibold tracking-[0.2em]">{code.code}</p>
                <button type="button" onClick={copy}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-border dark:bg-surface dark:text-text dark:hover:bg-raised">
                  {copied ? <Icon icon={Check} className="size-3.5 text-emerald-500" aria-hidden="true" /> : <Icon icon={Copy} className="size-3.5" aria-hidden="true" />}
                  {copied ? "Copiado" : "Copiar"}
                </button>
              </div>
              <p className="text-xs text-slate-500 dark:text-muted">
                Escríbelo en otro equipo o en la app móvil. Caduca a las {new Date(code.expires_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.
              </p>
            </>
          ) : show.isPending ? (
            <p className="text-xs text-slate-500 dark:text-muted">Generando código…</p>
          ) : null}
          <ErrorText error={show.error} />
        </div>
        <button type="button" aria-label="Cerrar" onClick={onClose}
          className="grid size-7 place-items-center rounded-md text-slate-500 hover:bg-slate-200/70 hover:text-slate-900 dark:text-muted dark:hover:bg-raised dark:hover:text-text">
          <Icon icon={X} className="size-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

// Phones lists the paired mobile apps in a single card.
function Phones() {
  const qc = useQueryClient();
  const devices = usePairedDevices({ refetchInterval: 15_000 });
  const revoke = useRevokeDevice({ onSuccess: () => qc.invalidateQueries({ queryKey: qk.devices() }) });
  if (!devices.data?.length) return null;
  return (
    <div className="space-y-2.5">
      <div className="flex items-center gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-muted">Móviles</h3>
        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-raised dark:text-muted">{devices.data.length}</span>
      </div>
      <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 dark:divide-border dark:border-border">
        {devices.data.map((d) => (
          <div key={d.id} className="flex items-center gap-2 px-4 py-3 text-sm">
            <Icon icon={DeviceMobile} className="size-4" aria-hidden="true" />{d.name}
            <Button variant="ghost" className="ml-auto text-xs" onClick={() => askConfirm(`¿Desconectar ${d.name}? Tendrá que emparejarse de nuevo.`, "Desconectar").then((ok) => ok && revoke.mutate(d.id))}>Desconectar</Button>
          </div>
        ))}
      </div>
      <ErrorText error={revoke.error} />
    </div>
  );
}
