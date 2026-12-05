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
        if (set.has(args.path)) return { path: args.path, external: true };
        return null;
      });
    },
  };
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
  await bundle("react.js", `import * as R from "react"; export * from "react"; export default R;`);
  await bundle("react-jsx-runtime.js", `export * from "react/jsx-runtime";`, ["react"]);
  await bundle("react-dom.js", `import * as RD from "react-dom"; export * from "react-dom"; export default RD;`, ["react"]);
  await bundle("react-dom-client.js", `import * as RDC from "react-dom/client"; export * from "react-dom/client"; export default RDC;`, ["react", "react-dom"]);
  await bundle("lucide-react.js", `export * from "lucide-react";`, ["react"]);
  await bundle("recharts.js", `export * from "recharts";`, ["react", "react-dom", "react/jsx-runtime"]);
})();
EOF

rm -rf "$WORK"
ls -lh "$OUT"
