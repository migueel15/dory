// Pieces shared by the sections of the connectors page.
import { Plug, SpinnerGap } from "@phosphor-icons/react";
import { useState, type ReactNode } from "react";
import type { ConnectorView } from "../../api/client";
import { post } from "../../api/http";
import type { Mesh, NodeInfo } from "../../api/mesh";
import { EnvIcon } from "../../components/env-icon";
import { Icon } from "../../components/icon";
import { Button, type Tone } from "../../components/ui";
import { imageSource } from "../../lib/connector-import";
import { isLocal, routeViaOwner } from "../../lib/connector-routing";

export const AUTH_LABELS: Record<string, string> = {
  none: "Sin autenticación",
  oauth: "OAuth 2.1",
  byo_oauth: "Credenciales propias",
  bearer: "Bearer token",
};

export type Scope = "chat" | "code" | "both";
export const SCOPES: [Scope, string][] = [["chat", "Chat"], ["code", "Código"], ["both", "Ambos"]];

export type ConnectorNode = { name: string; icon?: string; os?: string };
export type NodeRow = ConnectorNode & { id: string };
export type Result = { ok: boolean; text: string; url?: string };

export class AuthLinkError extends Error {
  url: string;
  constructor(url: string) {
    super("El navegador bloqueó la ventana.");
    this.url = url;
  }
}

// Local SVG assets from https://github.com/gilbarbara/logos
export const logos = new Map([
  ["notion", "notion"], ["linear", "linear-icon"], ["figma", "figma"], ["sentry", "sentry-icon"],
  ["google-calendar", "google-calendar"], ["gmail", "google-gmail"], ["google-drive", "google-drive"],
]);

export function ConnectorLogo({ provider, icon }: { provider: string; icon?: string }) {
  const logo = logos.get(provider);
  const [failed, setFailed] = useState<string[]>([]);
  const src = [imageSource(icon), logo && `/connectors/${logo}.svg`].find(url => url && !failed.includes(url));
  return (
    <span aria-hidden="true" className={`grid size-9 shrink-0 place-items-center rounded-lg ${src
      ? "bg-white ring-1 ring-inset ring-slate-200"
      : "bg-slate-100 text-slate-500 dark:bg-raised dark:text-text-secondary"}`}>
      {src ? <img alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(prev => [...prev, src])} src={src} className="size-5 object-contain" /> : <Icon icon={Plug} className="size-4" />}
    </span>
  );
}

export function NodeBadge({ node }: { node: ConnectorNode }) {
  return (
    <span role="img" aria-label={node.name} title={node.name} className="inline-grid size-4 shrink-0 place-items-center">
      <EnvIcon {...node} className="pointer-events-none size-3.5" />
    </span>
  );
}

// Segmented is a compact group of exclusive options.
export function Segmented<T extends string>({ value, options, onChange, label, disabled }: {
  value: T; options: [T, ReactNode][]; onChange: (v: T) => void; label: string; disabled?: boolean;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex max-w-full overflow-x-auto rounded-md border border-slate-200 bg-white p-0.5 no-scrollbar dark:border-border-strong dark:bg-surface">
      {options.map(([id, text]) => (
        <button key={id} type="button" disabled={disabled} aria-pressed={value === id} onClick={() => onChange(id)}
          className={`min-h-9 whitespace-nowrap rounded px-2.5 py-0.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50 sm:min-h-6 ${value === id
            ? "bg-slate-900 text-white dark:bg-accent-subtle dark:text-accent-text"
            : "text-slate-600 hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-raised"}`}>
          {text}
        </button>
      ))}
    </div>
  );
}

export function SectionTitle({ title, count, children }: { title: string; count?: number; children?: ReactNode }) {
  return (
    <div className="flex min-h-8 flex-wrap items-center gap-2">
      <h2 className="text-base font-semibold">{title}</h2>
      {count !== undefined && <span className="text-xs tabular-nums text-slate-500 dark:text-muted">{count}</span>}
      {children && <div className="ml-auto flex max-w-full flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

export const panel = "rounded-xl border border-slate-200 bg-white dark:border-border dark:bg-surface";

export function shortUrl(raw: string): string {
  try {
    const u = new URL(raw);
    return u.host + u.pathname.replace(/\/$/, "");
  } catch {
    return raw;
  }
}

function statusOf(c: ConnectorView): { label: string; tone: Tone; title?: string } {
  if (!c.enabled) return { label: "Desactivado", tone: "slate" };
  switch (c.status) {
    case "connected": return { label: "Conectado", tone: "green" };
    case "needs_auth": return { label: "Requiere login", tone: "amber" };
    case "error": return { label: "Error", tone: "red", title: c.last_error };
    case "disabled": return { label: "Desactivado", tone: "slate" };
    default: return { label: c.auth === "none" ? "Sin probar" : "Sin conectar", tone: "slate" };
  }
}

// describe works out what the page shows about a connector: its state, the
// node that serves it and what the user still has to do.
export function describe(c: ConnectorView, mesh?: Mesh, self?: Partial<NodeInfo>) {
  const local = isLocal(c.url);
  const remote = routeViaOwner(c, mesh?.node_id ?? self?.id);
  const peer = mesh?.peers?.find(p => p.id === c.owner_node);
  const offline = !!(remote && peer && (!peer.connected || peer.disabled || peer.revoked || peer.incompatible));
  const status = c.enabled && offline ? { label: "Nodo desconectado", tone: "amber" as const, title: peer?.name } : statusOf(c);
  const route: ConnectorNode = remote
    ? { ...peer?.info?.node, name: peer?.name || peer?.info?.node?.name || c.owner_node.slice(0, 8) }
    : { ...self, name: self?.name || "Este nodo" };
  const canAuthorize = !(local && remote && (offline || c.auth === "byo_oauth"));
  const action = canAuthorize && c.auth === "bearer" && !c.local_auth && !c.connected ? "credentials" as const
    : canAuthorize && (c.auth === "oauth" || c.auth === "byo_oauth") && (!c.connected || (!local && !c.local_auth)) ? "connect" as const
    : undefined;
  const attention = c.enabled && (status.tone === "amber" || status.tone === "red" || (!!action && !c.connected));
  return { local, remote, offline, status, route, action, attention };
}

// In the Android app the authorization runs in the system browser, because
// Google refuses OAuth inside a WebView, and the app relays the loopback
// callback to this node. In the desktop app Electron intercepts window.open
// for external URLs and opens them in the system browser while returning null.
// Elsewhere it runs in a new tab.
const nativeAuth = () => typeof window.DoryAndroid?.connectorAuth === "function";
const desktopAuth = () => Boolean(window.doryDesktop);

export function reserveAuthWindow() {
  if (nativeAuth() || desktopAuth()) return null;
  const win = window.open("", "_blank");
  if (win) {
    win.opener = null;
    win.document.title = "Dory";
    win.document.body.textContent = "Conectando…";
  }
  return win;
}

export function openAuth(win: Window | null, url: string) {
  if (nativeAuth() && window.DoryAndroid?.connectorAuth?.(url)) return;
  if (win && !win.closed) { win.location.replace(url); return; }
  const opened = window.open(url, "_blank");
  if (opened) { opened.opener = null; return; }
  if (desktopAuth()) return;
  throw new AuthLinkError(url);
}

// activate probes the connector and enables it. It tells whether the user
// still has to authorize it in the window it opened.
export async function activate(node: string, id: string, win: Window | null): Promise<boolean> {
  const { auth_url } = await post<{ auth_url?: string }>(
    `/nodes/${encodeURIComponent(node)}/connectors/${encodeURIComponent(id)}/activate`,
  );
  if (!auth_url) { win?.close(); return false; }
  openAuth(win, auth_url);
  return true;
}

export function ConnectAction({ busy, onConnect }: { busy: boolean; onConnect: () => Promise<void> }) {
  const [pending, setPending] = useState(false);
  return (
    <Button type="button" className="px-2.5 py-1 text-xs" disabled={busy || pending} onClick={async () => {
      setPending(true);
      try { await onConnect(); } finally { setPending(false); }
    }}>
      {pending && <Icon icon={SpinnerGap} className="size-3.5 animate-spin" />}
      {pending ? "Conectando…" : "Conectar"}
    </Button>
  );
}
