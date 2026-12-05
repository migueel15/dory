#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/internal/appartifact/libs"
WORK="${TMPDIR:-/tmp}/dory-artifact-libs-build"

rm -rf "$WORK" "$OUT"
mkdir -p "$WORK" "$OUT"

cd "$WORK"
npm init -y >/dev/null
npm install --no-audit --no-fund react@19 react-dom@19 lucide-react recharts esbuild >/dev/null

node - "$OUT" <<'EOF'
const esbuild = require("esbuild");
const path = require("path");
const outDir = process.argv[2];

function exactExternal(names) {
  const set = new Set(names);
  return {
    name: "exact-external",
    setup(build) {
      build.onResolve({ filter: /^[^./]/ }, (args) => {
        if (args.namespace === "external-esm-shim") {
          return { path: args.path, external: true };
        }
        if (set.has(args.path)) {
          if (args.kind === "require-call") {
            return { path: args.path, namespace: "external-esm-shim" };
          }
          return { path: args.path, external: true };
        }
        return null;
      });
      build.onLoad({ filter: /.*/, namespace: "external-esm-shim" }, (args) => ({
        contents: `import * as ns from ${JSON.stringify(args.path)}; module.exports = ns.default ?? ns;`,
        loader: "js",
      }));
    },
  };
}

function cjsEntry(pkg) {
  const mod = require(pkg);
  const names = Object.keys(mod).filter((k) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) && k !== "default");
  return `import mod from ${JSON.stringify(pkg)};\nexport default mod;\nexport const { ${names.join(", ")} } = mod;\n`;
}

async function bundle(outfile, contents, externals = []) {
  await esbuild.build({
    stdin: { contents, resolveDir: process.cwd(), loader: "js" },
    bundle: true,
    format: "esm",
    minify: true,
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: externals.length ? [exactExternal(externals)] : [],
    outfile: path.join(outDir, outfile),
  });
}

(async () => {
  await bundle("react.js", cjsEntry("react"));
  await bundle("react-jsx-runtime.js", cjsEntry("react/jsx-runtime"), ["react"]);
  await bundle("react-dom.js", cjsEntry("react-dom"), ["react"]);
  await bundle("react-dom-client.js", cjsEntry("react-dom/client"), ["react", "react-dom"]);
  await bundle("lucide-react.js", `export * from "lucide-react";`, ["react"]);
  await bundle("recharts.js", `export * from "recharts";`, ["react", "react-dom", "react/jsx-runtime"]);
})();
EOF

rm -rf "$WORK"
ls -lh "$OUT"
