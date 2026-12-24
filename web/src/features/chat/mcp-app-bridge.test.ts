import { describe, expect, it } from "vitest";
import type { Message } from "../../api/client";
import { createMcpAppHost, isSafeHttpUrl, MCP_APP_PROTOCOL_VERSION, mcpAppRef } from "./mcp-app-bridge";

describe("mcpAppRef", () => {
  it("extracts a valid mcp_app reference from a tool message", () => {
    const msg = {
      id: "m1",
      role: "tool",
      text: JSON.stringify({
        mcp_app: {
          connector_id: "conn-1",
          tool: "demo__chart",
          resource_uri: "ui://demo/chart",
          title: "Gráfica",
        },
      }),
    } as Message;
    expect(mcpAppRef(msg)).toEqual({
      connector_id: "conn-1",
      tool: "demo__chart",
      resource_uri: "ui://demo/chart",
      title: "Gráfica",
    });
  });

  it("ignores non-ui:// URIs", () => {
    const msg = {
      id: "m2",
      role: "tool",
      text: JSON.stringify({
        mcp_app: {
          connector_id: "conn-1",
          tool: "demo__chart",
          resource_uri: "https://example.com/evil",
        },
      }),
    } as Message;
    expect(mcpAppRef(msg)).toBeUndefined();
  });
});

describe("createMcpAppHost", () => {
  it("handles ui/initialize, size-changed, and tools/call", async () => {
    const sent: any[] = [];
    let lastSize: { width?: number; height?: number } = {};
    const host = createMcpAppHost({
      post: (m) => sent.push(m),
      hostContext: () => ({
        theme: "dark",
        displayMode: "inline",
        availableDisplayModes: ["inline", "fullscreen"],
        containerDimensions: { width: 600, maxHeight: 2000 },
        platform: "web",
        styles: { variables: {} },
      }),
      onCallTool: async (name, args) => ({ content: [{ type: "text", text: `${name}:${JSON.stringify(args)}` }] }),
      onReadResource: async () => ({ contents: [] }),
      onOpenLink: () => {},
      onRequestDisplayMode: (mode) => mode,
      onSizeChanged: (s) => {
        lastSize = s;
      },
    });

    host.receive({ jsonrpc: "2.0", id: 1, method: "ui/initialize", params: {} });
    expect(sent[0]).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      result: { protocolVersion: MCP_APP_PROTOCOL_VERSION, hostInfo: { name: "dory" } },
    });

    host.receive({ jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height: 420 } });
    expect(lastSize.height).toBe(420);

    host.receive({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "ping", arguments: { ok: true } } });
    await new Promise((r) => setTimeout(r, 0));
    expect(sent[1]).toEqual({
      jsonrpc: "2.0",
      id: 2,
      result: { content: [{ type: "text", text: 'ping:{"ok":true}' }] },
    });
  });

  it("validates http/https URLs for ui/open-link", () => {
    expect(isSafeHttpUrl("https://dorlab.net")).toBe(true);
    expect(isSafeHttpUrl("javascript:alert(1)")).toBe(false);
  });

  it("emits host-context-changed on initialized when already in fullscreen", () => {
    const sent: any[] = [];
    const host = createMcpAppHost({
      post: (m) => sent.push(m),
      hostContext: () => ({
        theme: "dark",
        displayMode: "fullscreen",
        availableDisplayModes: ["inline", "fullscreen"],
        containerDimensions: { width: 1200, height: 800 },
        platform: "web",
        styles: { variables: {} },
      }),
      onCallTool: async () => ({ content: [] }),
      onReadResource: async () => ({ contents: [] }),
      onOpenLink: () => {},
      onRequestDisplayMode: (mode) => mode,
      onSizeChanged: () => {},
    });

    host.receive({ jsonrpc: "2.0", method: "ui/notifications/initialized" });
    expect(sent).toContainEqual(
      expect.objectContaining({
        jsonrpc: "2.0",
        method: "ui/notifications/host-context-changed",
        params: expect.objectContaining({ displayMode: "fullscreen" }),
      }),
    );
  });
});
