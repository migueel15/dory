package appartifact

import (
	"encoding/json"
	"fmt"

	"github.com/migueel15/dory/internal/htmlrender"
)

// CSP is the Content-Security-Policy header sent on /api/artifacts/{id}/render.
// It forces an opaque origin (no cookies, no same-origin API access) while
// allowing scripts and popups.
const CSP = "sandbox allow-scripts allow-popups"

// Guide is the concise guidance given to agents in artifact_create.
const Guide = "For kind=app: single TSX file with `export default`, compiled with esbuild (JSX automatic). " +
	"Bundled offline libraries: react, react-dom, lucide-react, recharts; any other bare import must pin a version (e.g. `canvas-confetti@1.9.3`) and loads from esm.sh. " +
	"Use Dory theme CSS variables (--background, --foreground, --muted, --card, --border, --accent, --accent-foreground, --success, --warning, --destructive, --chart-1..6, --radius, --font-sans, --font-mono). " +
	"Persistent key-value state is available via `await window.dory.storage.get(key)`, `.set(key, value)`, `.delete(key)`, `.list()`."

const bridgeScript = `<script>
(() => {
  const report = (err) => {
    const payload = {
      message: (err && err.message) ? String(err.message) : String(err),
      stack: (err && err.stack) ? String(err.stack) : "",
    };
    if (parent !== window) parent.postMessage({ doryAppError: payload }, "*");
  };
  window.addEventListener("error", (e) => {
    report(e.error || { message: e.message || "Script error", stack: (e.filename ? e.filename + ":" + e.lineno + ":" + e.colno : "") });
  });
  window.addEventListener("unhandledrejection", (e) => {
    report(e.reason || "Unhandled promise rejection");
  });
  let seq = 0;
  const pending = new Map();
  window.addEventListener("message", (e) => {
    const d = e.data;
    if (!d || typeof d !== "object") return;
    if (d.doryInspectRect && typeof d.reqId === "number") {
      try {
        const r = d.doryInspectRect;
        const x1 = r.x * window.innerWidth, y1 = r.y * window.innerHeight;
        const x2 = (r.x + r.w) * window.innerWidth, y2 = (r.y + r.h) * window.innerHeight;
        const hits = new Set();
        const root = document.getElementById("root") || document.body;
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
        let node;
        while ((node = walker.nextNode())) {
          const b = node.getBoundingClientRect();
          if (b.width <= 0 || b.height <= 0) continue;
          if (b.right < x1 || b.left > x2 || b.bottom < y1 || b.top > y2) continue;
          if (node.children.length === 0) {
            const txt = (node.textContent || "").trim().replace(/\s+/g, " ");
            if (txt) hits.add(txt.slice(0, 120));
          }
        }
        const summary = Array.from(hits).slice(0, 8).join(" · ");
        parent.postMessage({ doryInspectRes: d.reqId, summary }, "*");
      } catch {
        parent.postMessage({ doryInspectRes: d.reqId, summary: "" }, "*");
      }
      return;
    }
    if (typeof d.doryStorageRes !== "number") return;
    const p = pending.get(d.doryStorageRes);
    if (!p) return;
    pending.delete(d.doryStorageRes);
    if (d.ok) p.resolve(d.value);
    else p.reject(new Error(d.error || "storage error"));
  });
  const call = (op, args) => new Promise((resolve, reject) => {
    if (parent === window) { reject(new Error("window.dory.storage requires Dory panel")); return; }
    const id = ++seq;
    pending.set(id, { resolve, reject });
    parent.postMessage({ doryStorageReq: id, op, ...args }, "*");
  });
  window.dory = {
    storage: {
      get: (key) => call("get", { key: String(key) }),
      set: (key, value) => call("set", { key: String(key), value: typeof value === "string" ? value : JSON.stringify(value) }),
      delete: (key) => call("delete", { key: String(key) }),
      list: () => call("list", {}),
    },
  };
})();
</script>`

// RenderApp compiles a TSX app artifact and builds the complete HTML document
// with importmap, theme, error reporting, storage bridge, and React bootstrap.
func RenderApp(tsx string, dark bool) (string, error) {
	js, externals, err := Compile(tsx)
	if err != nil {
		return "", err
	}
	imports := make(map[string]string, len(BuiltinLibs)+len(externals))
	for k, v := range BuiltinLibs {
		imports[k] = v
	}
	for _, spec := range externals {
		imports[spec] = fmt.Sprintf("https://esm.sh/%s?external=react,react-dom", spec)
	}
	importMapJSON, err := json.Marshal(map[string]any{"imports": imports})
	if err != nil {
		return "", err
	}
	codeJSON, err := json.Marshal(js)
	if err != nil {
		return "", err
	}
	inner := fmt.Sprintf(`<style>html{padding:0}html,body,#root{min-height:100%%}*,*::before,*::after{box-sizing:border-box}</style><script type="importmap">%s</script>%s<div id="root"></div><script type="module">
import React from "react";
import { createRoot } from "react-dom/client";

class ErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  componentDidCatch(error) {
    if (parent !== window) {
      parent.postMessage({ doryAppError: { message: String(error?.message || error), stack: String(error?.stack || "") } }, "*");
    }
  }
  render() {
    if (this.state.error) {
      return React.createElement("pre", { style: { color: "var(--destructive)", whiteSpace: "pre-wrap", padding: "12px", fontFamily: "var(--font-mono)" } }, String(this.state.error?.stack || this.state.error));
    }
    return this.props.children;
  }
}

try {
  const code = %s;
  const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
  const mod = await import(url);
  URL.revokeObjectURL(url);
  const App = mod.default;
  if (typeof App !== "function" && typeof App !== "object") {
    throw new Error("default export is not a React component");
  }
  createRoot(document.getElementById("root")).render(
    React.createElement(ErrorBoundary, null, React.createElement(App))
  );
} catch (err) {
  console.error(err);
  if (parent !== window) {
    parent.postMessage({ doryAppError: { message: String(err?.message || err), stack: String(err?.stack || "") } }, "*");
  }
}
</script>`, importMapJSON, bridgeScript, codeJSON)
	return htmlrender.Document(inner, dark), nil
}
