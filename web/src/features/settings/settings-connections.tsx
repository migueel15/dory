import { ArrowCircleUp, ArrowSquareOut, ArrowsClockwise, Check, CheckCircle, Copy, DeviceMobile, DotsThree, Key, Plus, WifiHigh, X } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { type NodeUpdate, type Provider } from "../../api/client";
import { useMesh, useNode, useNodeProviders, usePairedDevices } from "../../api/queries/hooks";
import { qk } from "../../api/queries/keys";
import { useCheckMeshUpdates, usePair, usePairCode, useRevokeDevice, useRevokePeer, useSetPeerEnabled, useUpdateMesh, useUpdateNode } from "../../api/queries/settings";
import { askConfirm } from "../../components/confirm";
import { ContextMenu, type ContextAction } from "../../components/context-menu";
import { EnvIconPicker } from "../../components/env-icon";
import { Icon } from "../../components/icon";
import { PairCodeInput } from "../../components/pair-code-input";
import { pickRelease, ReleaseNotesList, useMeshUpdates } from "../../components/mesh-update";
import { HoverCard } from "../../components/tooltip";
import { Badge, Button, copyText, ErrorText, iconButton, Input, Notice, pill, SettingGroup, StatusPill } from "../../components/ui";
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
  if (node.data) {
    rows.push({
      id: node.data.node.id,
      name: node.data.node.name,
      icon: node.data.node.icon,
      os: node.data.node.os,
      version: node.data.node.version,
      local: true,
      state: "on",
    });
  }
  for (const p of mesh.data?.peers ?? []) {
    if (!p.revoked) {
      rows.push({
        id: p.id,
        name: p.name,
        icon: p.info.node?.icon,
        os: p.info.node?.os,
        version: p.info.node?.version,
        local: false,
        state: p.disabled ? "disabled" : p.connected ? "on" : "off",
        seen: p.last_seen,
        incompatible: p.incompatible,
      });
    }
  }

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
    <div className="space-y-6">
      <ErrorText error={node.error ?? mesh.error ?? all.error ?? recheck.error} />

      <SettingGroup
        title="Actualizaciones"
        action={
          <Button
            type="button"
            variant="ghost"
            className="sm:h-8"
            disabled={recheck.isPending}
            onClick={() => recheck.mutate()}
          >
            <Icon icon={ArrowsClockwise} className={`size-3.5 ${recheck.isPending ? "animate-spin" : ""}`} aria-hidden="true" />
            Buscar actualizaciones
          </Button>
        }
      >
        {pending > 0 ? (
          <>
            <div className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <div className="text-sm font-medium text-slate-900 dark:text-text">
                  {release?.release.title || release?.release.tag || "Actualización disponible"}
                </div>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-muted">
                  {pending === 1 ? "1 entorno listo para actualizar." : `${pending} entornos listos para actualizar.`}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {release?.release.url && (
                  <a href={release.release.url} target="_blank" rel="noopener noreferrer" className={`${pill} flex-1 justify-center sm:h-8 sm:flex-none`}>
                    GitHub
                    <Icon icon={ArrowSquareOut} className="size-3.5" aria-hidden="true" />
                  </a>
                )}
                <Button type="button" className="flex-1 sm:h-8 sm:flex-none" disabled={all.isPending} onClick={onUpdateAll}>
                  <Icon icon={ArrowCircleUp} className="size-4" aria-hidden="true" />
                  {pending === 1 ? "Actualizar" : `Actualizar todo (${pending})`}
                </Button>
              </div>
            </div>
            {!!release?.release.notes?.length && (
              <div className="px-4 py-3">
                <div className="mb-2 text-xs font-medium text-slate-500 dark:text-muted">Novedades</div>
                <ReleaseNotesList notes={release.release.notes} max={5} />
              </div>
            )}
          </>
        ) : (
          <div className="flex items-center gap-2 px-4 py-3 text-sm text-slate-600 dark:text-text-secondary">
            <Icon icon={CheckCircle} weight="fill" className="size-4 shrink-0 text-success-text" aria-hidden="true" />
            Todos los entornos están al día.
          </div>
        )}
      </SettingGroup>

      <SettingGroup
        title="Entornos"
        action={
          <div className="flex w-full items-center gap-2 sm:w-auto">
            <Button
              type="button"
              variant="ghost"
              className="flex-1 sm:h-8 sm:flex-none"
              aria-expanded={panel === "code"}
              onClick={() => togglePanel("code")}
            >
              <Icon icon={Key} className="size-3.5" aria-hidden="true" />
              Mostrar código
            </Button>
            <Button
              type="button"
              className="flex-1 sm:h-8 sm:flex-none"
              aria-expanded={panel === "add"}
              onClick={() => togglePanel("add")}
            >
              <Icon icon={Plus} className="size-3.5" aria-hidden="true" />
              Añadir entorno
            </Button>
          </div>
        }
      >
        {panel === "add" && <AddConnectionPanel onClose={() => setPanel(null)} />}
        {panel === "code" && <ShowCodePanel onClose={() => setPanel(null)} />}
        {rows.map((r) => <NodeCard key={r.id} row={r} update={byNode.get(r.id)} />)}
      </SettingGroup>

      <DiscoveredSection discovered={discovered} />
      <Phones />
    </div>
  );
}

const STATE = {
  on: { dot: "bg-success", text: "Conectado" },
  off: { dot: "bg-slate-400", text: "Desconectado" },
  disabled: { dot: "bg-warning", text: "Desactivado" },
};

// NodeCard is one environment: name and state, what can be updated with one
// click, and its providers.
function NodeCard({ row: r, update }: { row: Row; update?: NodeUpdate }) {
  const qc = useQueryClient();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [updateAnchor, setUpdateAnchor] = useState<HTMLElement | null>(null);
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

  const actions: ContextAction[] = [];
  if (hasUpdate && !updating) {
    actions.push({ label: "Actualizar", run: () => run.mutate(false) });
  }
  if (!r.local) {
    actions.push({
      label: r.state === "disabled" ? "Activar" : "Desactivar",
      run: () => toggle.mutate({ id: r.id, enabled: r.state === "disabled" }),
    });
    actions.push({
      label: "Eliminar",
      danger: true,
      separated: true,
      run: () => {
        void askConfirm(`¿Eliminar ${r.name}? Habrá que emparejarlo de nuevo.`, "Eliminar").then((ok) => {
          if (ok) remove.mutate(r.id);
        });
      },
    });
  }

  return (
    <div className="px-4 py-3">
      <div className="flex items-start gap-3 sm:items-center">
        <EnvIconPicker node={r.local ? "local" : r.id} icon={r.icon} os={r.os} name={r.name} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-sm font-medium text-slate-900 dark:text-text">{r.name}</span>
            {r.local && <Badge>Este equipo</Badge>}
            {!!providers.data?.length && <ProviderChips list={providers.data} />}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-slate-500 dark:text-muted">
            <span className="inline-flex items-center gap-1.5">
              <span className={`size-1.5 rounded-full ${s.dot}`} aria-hidden="true" />
              <span>{s.text}</span>
            </span>
            {r.state === "off" && r.seen && <span>· visto {new Date(r.seen).toLocaleDateString()}</span>}
            {r.version && <span>· Dory {r.version}</span>}
          </div>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {updating ? (
            <StatusPill tone="blue">
              <span className="inline-flex items-center gap-1.5">
                <Icon icon={ArrowsClockwise} className="size-3.5 animate-spin" aria-hidden="true" />
                {st?.progress?.percent ? `${Math.round(st.progress.percent)}%` : "Actualizando…"}
              </span>
            </StatusPill>
          ) : hasUpdate ? (
            <>
              <button
                type="button"
                aria-label={`Actualizar ${r.name}`}
                onPointerEnter={(e) => { if (e.pointerType === "mouse") setUpdateAnchor(e.currentTarget); }}
                onPointerLeave={() => setUpdateAnchor(null)}
                onFocus={(e) => setUpdateAnchor(e.currentTarget)}
                onBlur={() => setUpdateAnchor(null)}
                onClick={() => run.mutate(false)}
                className={`${iconButton} min-h-11 min-w-11 text-accent dark:text-accent-text sm:min-h-0 sm:min-w-8`}
              >
                <Icon icon={ArrowCircleUp} className="size-4" aria-hidden="true" />
              </button>
              <HoverCard anchor={updateAnchor}>
                <p className="font-semibold text-white dark:text-text">Actualizaciones disponibles</p>
                <ul className="mt-1 space-y-0.5 tabular-nums text-[0.6875rem] text-slate-300 dark:text-text-secondary">
                  {core && <li>Dory {st?.current} → {st?.latest}</li>}
                  {provUpdates.map((p) => <li key={p.id}>{p.name} {p.current} → {p.latest}</li>)}
                </ul>
              </HoverCard>
            </>
          ) : st && st.channel !== "dev" ? (
            <span title="Al día" className="mr-1 inline-flex items-center gap-1 text-xs text-success-text">
              <Icon icon={CheckCircle} weight="fill" className="size-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Al día</span>
            </span>
          ) : null}
          <button
            type="button"
            title="Más acciones"
            aria-label="Más acciones"
            aria-haspopup="menu"
            aria-expanded={menu !== null}
            disabled={actions.length === 0}
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              setMenu((cur) => (cur ? null : { x: rect.right, y: rect.bottom + 4 }));
            }}
            className={`${iconButton} min-h-11 min-w-11 sm:min-h-0 sm:min-w-8`}
          >
            <Icon icon={DotsThree} className="size-4" aria-hidden="true" />
          </button>
          {menu && (
            <ContextMenu
              x={menu.x}
              y={menu.y}
              label={`Acciones de ${r.name}`}
              actions={actions}
              onClose={() => setMenu(null)}
            />
          )}
        </div>
      </div>
      {r.incompatible && <p className="mt-2 text-xs text-warning-text">Versión incompatible. Actualiza Dory en {r.name}.</p>}
      {st?.state === "failed" && <p className="mt-2 text-xs text-danger-text">La actualización falló: {st.error}</p>}
      {failure && !updating && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-danger-text">
          <span>No se pudo actualizar: {failure}</span>
          {r.state === "on" && (
            <button
              type="button"
              className="font-medium underline"
              onClick={async () => {
                if (await askConfirm(`¿Actualizar ${r.name} igualmente? Se cortarán los turnos en marcha.`, "Actualizar")) {
                  run.mutate(true);
                }
              }}
            >
              Actualizar igualmente
            </button>
          )}
        </div>
      )}
      {(st?.active_turns ?? 0) > 0 && hasUpdate && (
        <p className="mt-2 text-xs text-slate-500 dark:text-muted">
          {st!.active_turns} turnos en marcha: se actualizará al terminar.
        </p>
      )}
      <ErrorText error={toggle.error ?? remove.error} />
    </div>
  );
}

function ProviderChips({ list }: { list: Provider[] }) {
  const shown = list.filter((p) => p.installed && p.enabled !== false);
  if (!shown.length) return null;
  return (
    <div className="inline-flex h-5 items-center gap-1.5 rounded bg-slate-100 px-1.5 dark:bg-raised">
      {shown.map((p) => (
        <span
          key={p.id}
          className="relative inline-flex items-center justify-center [&_img]:!size-3 [&_svg]:!size-3"
          title={p.logged_in === false ? `${p.name} (sin sesión)` : p.name}
          aria-label={p.logged_in === false ? `${p.name} (sin sesión)` : p.name}
        >
          <ProviderIcon driver={p.driver ?? p.id} compact />
          {p.logged_in === false && (
            <span className="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-warning ring-1 ring-slate-100 dark:ring-raised" aria-hidden="true" />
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
      className="space-y-3 bg-slate-50/70 px-4 py-3 dark:bg-raised/40"
      onSubmit={(e) => { e.preventDefault(); if (address.trim() && typed.trim()) pair.mutate(); }}
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="text-sm font-medium text-slate-900 dark:text-text">Conectar por dirección</div>
          <p className="text-xs text-slate-500 dark:text-muted">Dirección del equipo y código de emparejamiento.</p>
        </div>
        <button type="button" title="Cerrar" aria-label="Cerrar" onClick={onClose} className={iconButton}>
          <Icon icon={X} className="size-4" aria-hidden="true" />
        </button>
      </div>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <Input
          className="w-full sm:min-w-0 sm:flex-1 sm:h-8"
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          placeholder="servidor:7710"
          aria-label="Dirección del equipo"
        />
        <div className="flex items-center gap-2 sm:shrink-0">
          <PairCodeInput
            className="min-w-0 flex-1 font-mono sm:h-8 sm:w-36 sm:flex-none"
            value={typed}
            onValueChange={setTyped}
            placeholder="1234-5678"
            aria-label="Código de emparejamiento"
          />
          <Button type="submit" className="shrink-0 sm:h-8" disabled={!address.trim() || !typed.trim() || pair.isPending}>
            {pair.isPending ? "Conectando…" : "Conectar"}
          </Button>
        </div>
      </div>
      <ErrorText error={pair.error} />
    </form>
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

  const copy = async () => {
    if (!code?.code) return;
    if (await copyText(code.code)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <div className="bg-slate-50/70 px-4 py-3 dark:bg-raised/40">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="text-sm font-medium text-slate-900 dark:text-text">Código de este equipo</div>
          {code ? (
            <>
              <div className="flex flex-wrap items-center gap-2.5 pt-0.5">
                <span className="font-mono text-xl font-semibold tracking-[0.2em] text-slate-900 dark:text-text">{code.code}</span>
                <Button type="button" variant="ghost" className="sm:h-7 sm:px-2.5 sm:text-xs" onClick={copy}>
                  {copied
                    ? <Icon icon={Check} className="size-3.5 text-success-text" aria-hidden="true" />
                    : <Icon icon={Copy} className="size-3.5" aria-hidden="true" />}
                  {copied ? "Copiado" : "Copiar"}
                </Button>
              </div>
              <p className="text-xs text-slate-500 dark:text-muted">
                Caduca a las {new Date(code.expires_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.
              </p>
            </>
          ) : show.isPending ? (
            <p className="text-xs text-slate-500 dark:text-muted">Generando código…</p>
          ) : null}
          <ErrorText error={show.error} />
        </div>
        <button type="button" title="Cerrar" aria-label="Cerrar" onClick={onClose} className={iconButton}>
          <Icon icon={X} className="size-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

// DiscoveredSection lists nodes found on the local network.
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

  if (!discovered.length) {
    return (
      <section className="space-y-2">
        <h2 className="text-base font-semibold text-slate-900 dark:text-text">En tu red</h2>
        <Notice>Buscando equipos con Dory en tu red…</Notice>
      </section>
    );
  }

  return (
    <SettingGroup title="En tu red">
      {discovered.map((d) => (
        <div key={d.id} className="px-4 py-3">
          <div className="flex items-center gap-3">
            <Icon icon={WifiHigh} className="size-4 shrink-0 text-slate-500 dark:text-muted" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium text-slate-900 dark:text-text">{d.name}</div>
              <div className="text-xs text-slate-500 dark:text-muted">{d.address}</div>
            </div>
            <Button type="button" variant="ghost" className="ml-auto sm:h-8" onClick={() => pick(d.address, d.name)}>
              {target?.address === d.address ? "Cancelar" : "Conectar"}
            </Button>
          </div>
          {target?.address === d.address && (
            <form
              className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-200 pt-3 dark:border-border"
              onSubmit={(e) => { e.preventDefault(); if (typed.trim()) pair.mutate(); }}
            >
              <PairCodeInput
                inputRef={codeInput}
                className="min-w-0 flex-1 font-mono sm:h-8 sm:w-40 sm:flex-none"
                value={typed}
                onValueChange={setTyped}
                placeholder="1234-5678"
                aria-label={`Código de ${d.name}`}
              />
              <Button type="submit" className="shrink-0 sm:h-8" disabled={!typed.trim() || pair.isPending}>
                {pair.isPending ? "Conectando…" : "Conectar"}
              </Button>
              <div className="w-full"><ErrorText error={pair.error} /></div>
            </form>
          )}
        </div>
      ))}
    </SettingGroup>
  );
}

// Phones lists the paired mobile apps.
function Phones() {
  const qc = useQueryClient();
  const devices = usePairedDevices({ refetchInterval: 15_000 });
  const revoke = useRevokeDevice({ onSuccess: () => qc.invalidateQueries({ queryKey: qk.devices() }) });
  if (!devices.data?.length) return null;
  return (
    <div className="space-y-2">
      <SettingGroup title="Móviles">
        {devices.data.map((d) => (
          <div key={d.id} className="flex items-center gap-3 px-4 py-3">
            <Icon icon={DeviceMobile} className="size-4 shrink-0 text-slate-500 dark:text-muted" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate text-sm font-medium text-slate-900 dark:text-text">{d.name}</span>
            <Button
              type="button"
              variant="ghost"
              className="ml-auto sm:h-8"
              onClick={() => askConfirm(`¿Desconectar ${d.name}? Tendrá que emparejarse de nuevo.`, "Desconectar").then((ok) => ok && revoke.mutate(d.id))}
            >
              Desconectar
            </Button>
          </div>
        ))}
      </SettingGroup>
      <ErrorText error={revoke.error} />
    </div>
  );
}
