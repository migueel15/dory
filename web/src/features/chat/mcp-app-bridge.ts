import type { Message } from "../../api/client";

// Protocol constants for modelcontextprotocol/ext-apps (SEP-1865).
export const MCP_APP_PROTOCOL_VERSION = "2026-01-26";
const MAX_MESSAGE_BYTES = 256 * 1024;
const MAX_PENDING_REQUESTS = 16;

export type McpAppRef = {
  connector_id: string;
  tool: string;
  resource_uri: string;
  title: string;
  attachment_id?: string;
};

export type McpAppDisplayMode = "inline" | "fullscreen";

export type McpAppHostContext = {
  theme: "light" | "dark";
  displayMode: McpAppDisplayMode;
  availableDisplayModes: McpAppDisplayMode[];
  containerDimensions: { width: number; maxHeight?: number; height?: number };
  platform: "web";
  locale?: string;
  styles: { variables: Record<string, string> };
};

export type McpAppHostOptions = {
  post: (msg: unknown) => void;
  hostContext: () => McpAppHostContext;
  toolInput?: unknown;
  toolResult?: unknown;
  onCallTool: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  onReadResource: (uri: string) => Promise<unknown>;
  onOpenLink: (url: string) => void;
  onRequestDisplayMode: (mode: McpAppDisplayMode) => McpAppDisplayMode;
  onSizeChanged: (size: { width?: number; height?: number }) => void;
};

export type McpAppHost = {
  receive: (data: unknown) => void;
  setToolData: (input: unknown, result: unknown) => void;
  updateHostContext: () => void;
  teardown: () => void;
};

// mcpAppRef finds the mcp_app reference in a tool message, following the same
// defensive traversal used by htmlRef in html-card.tsx.
export function mcpAppRef(m: Message): McpAppRef | undefined {
  if (m.role !== "tool") return undefined;
  const sources = [m.text, m.detail, m.title, m.tool?.command].filter(
    (s): s is string => typeof s === "string" && s.includes("mcp_app"),
  );
  if (!sources.length) return undefined;
  const valid = (r: any): McpAppRef | undefined =>
    typeof r?.connector_id === "string" &&
    r.connector_id.length > 0 &&
    typeof r?.resource_uri === "string" &&
    r.resource_uri.startsWith("ui://") &&
    typeof r?.tool === "string"
      ? {
          connector_id: r.connector_id,
          tool: r.tool,
          resource_uri: r.resource_uri,
          title: typeof r.title === "string" && r.title ? r.title : r.tool,
          ...(typeof r.attachment_id === "string" && r.attachment_id ? { attachment_id: r.attachment_id } : {}),
        }
      : undefined;

  const walk = (v: any, depth: number): McpAppRef | undefined => {
    if (depth > 8 || v == null) return undefined;
    if (typeof v === "string") {
      if (!v.includes("mcp_app")) return undefined;
      const end = Math.max(v.lastIndexOf("}"), v.lastIndexOf("]"));
      for (let at = 0; at < end; at++) {
        if (v[at] !== "{" && v[at] !== "[") continue;
        let parsed: unknown;
        try {
          parsed = JSON.parse(v.slice(at, end + 1));
        } catch {
          continue;
        }
        const r = walk(parsed, depth + 1);
        if (r) return r;
      }
      return undefined;
    }
    if (Array.isArray(v)) {
      for (const x of v) {
        const r = walk(x, depth + 1);
        if (r) return r;
      }
      return undefined;
    }
    if (typeof v === "object") {
      const r = valid(v.mcp_app);
      if (r) return r;
      for (const x of Object.values(v)) {
        const f = walk(x, depth + 1);
        if (f) return f;
      }
    }
    return undefined;
  };

  for (const s of sources) {
    const r = walk(s, 0);
    if (r) return r;
  }
  return undefined;
}

export function isSafeHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

export function createMcpAppHost(opts: McpAppHostOptions): McpAppHost {
  let pending = 0;
  let disposed = false;
  let initialized = false;
  let toolInput: unknown = opts.toolInput;
  let toolResult: unknown = opts.toolResult;

  const sendResult = (id: string | number, result: unknown) => {
    if (disposed) return;
    opts.post({ jsonrpc: "2.0", id, result });
  };

  const sendError = (id: string | number, code: number, message: string) => {
    if (disposed) return;
    opts.post({ jsonrpc: "2.0", id, error: { code, message } });
  };

  const sendNotification = (method: string, params?: unknown) => {
    if (disposed) return;
    opts.post(params === undefined ? { jsonrpc: "2.0", method } : { jsonrpc: "2.0", method, params });
  };

  const deliverToolData = () => {
    if (!initialized || disposed) return;
    if (toolInput !== undefined) {
      sendNotification("ui/notifications/tool-input", { arguments: toolInput });
    }
    if (toolResult !== undefined) {
      sendNotification("ui/notifications/tool-result", toolResult);
    }
  };

  const receive = (data: unknown) => {
    if (disposed || !data || typeof data !== "object") return;
    const msg = data as Record<string, unknown>;
    if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return;
    try {
      if (JSON.stringify(data).length > MAX_MESSAGE_BYTES) return;
    } catch {
      return;
    }

    const id = typeof msg.id === "string" || typeof msg.id === "number" ? msg.id : undefined;
    const params = (msg.params && typeof msg.params === "object" ? msg.params : {}) as Record<string, unknown>;

    // Notifications (no id)
    if (id === undefined) {
      if (msg.method === "ui/notifications/initialized") {
        initialized = true;
        deliverToolData();
        const ctx = opts.hostContext();
        if (ctx.displayMode !== "inline") {
          sendNotification("ui/notifications/host-context-changed", ctx);
        }
        return;
      }
      if (msg.method === "ui/notifications/size-changed") {
        const width = typeof params.width === "number" ? params.width : undefined;
        const height = typeof params.height === "number" ? params.height : undefined;
        opts.onSizeChanged({ width, height });
        return;
      }
      return;
    }

    // Requests (with id)
    if (msg.method === "ui/initialize") {
      sendResult(id, {
        protocolVersion: MCP_APP_PROTOCOL_VERSION,
        hostInfo: { name: "dory", version: "2.0.0" },
        hostCapabilities: {
          openLinks: {},
          serverTools: {},
          serverResources: {},
        },
        hostContext: opts.hostContext(),
      });
      return;
    }

    if (msg.method === "ui/request-display-mode") {
      const requested = params.mode === "fullscreen" ? "fullscreen" : "inline";
      const mode = opts.onRequestDisplayMode(requested);
      sendResult(id, { mode });
      return;
    }

    if (msg.method === "ui/open-link") {
      const url = typeof params.url === "string" ? params.url : "";
      if (!isSafeHttpUrl(url)) {
        sendError(id, -32602, "URL no permitida");
        return;
      }
      opts.onOpenLink(url);
      sendResult(id, {});
      return;
    }

    if (msg.method === "tools/call" || msg.method === "resources/read") {
      if (pending >= MAX_PENDING_REQUESTS) {
        sendError(id, -32000, "Demasiadas peticiones simultáneas");
        return;
      }
      pending++;
      const run =
        msg.method === "tools/call"
          ? (() => {
              const name = typeof params.name === "string" ? params.name : "";
              const args =
                params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
                  ? (params.arguments as Record<string, unknown>)
                  : {};
              if (!name) return Promise.reject(new Error("Falta el nombre de la herramienta"));
              return opts.onCallTool(name, args);
            })()
          : (() => {
              const uri = typeof params.uri === "string" ? params.uri : "";
              if (!uri.startsWith("ui://")) return Promise.reject(new Error("URI de recurso no válida"));
              return opts.onReadResource(uri);
            })();

      run
        .then((res) => sendResult(id, res))
        .catch((err) => sendError(id, -32000, err instanceof Error ? err.message : "Error al ejecutar la acción"))
        .finally(() => {
          pending = Math.max(0, pending - 1);
        });
      return;
    }

    sendError(id, -32601, `Método no soportado: ${msg.method}`);
  };

  return {
    receive,
    setToolData: (input: unknown, result: unknown) => {
      toolInput = input;
      toolResult = result;
      deliverToolData();
    },
    updateHostContext: () => {
      sendNotification("ui/notifications/host-context-changed", opts.hostContext());
    },
    teardown: () => {
      if (disposed) return;
      sendNotification("ui/resource-teardown", {});
      disposed = true;
    },
  };
}
