export function isLocal(raw: string) {
  try {
    const host = new URL(raw).hostname.replace(/\.$/, "");
    return host === "localhost" || host.endsWith(".localhost") || host === "[::1]" || /^\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]$/.test(host) || /^127(?:\.\d{1,3}){3}$/.test(host);
  } catch { return false; }
}

type Route = { url: string; owner_node: string; local_auth: boolean; auth: string };

export function routeViaOwner(c: Route, self?: string) {
  if (!self || !c.owner_node || c.owner_node === self) return false;
  return isLocal(c.url) || (c.auth !== "none" && !c.local_auth);
}

export function authFinished(flow: { win: { closed: boolean } | null; until: number },
  connector: { connected: boolean; local_auth: boolean; url: string } | undefined, now: number) {
  return !!flow.win?.closed || now >= flow.until ||
    !!(connector?.connected && (connector.local_auth || isLocal(connector.url)));
}
