// @ts-nocheck -- runs with node:test; the project has no @types/node
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileIconName, fileLabel, looksLikeFile } from "./file-icons.js";

test("fileIconName usa el nombre exacto antes que la extensión", () => {
  assert.equal(fileIconName("web/package.json"), "nodejs");
  assert.equal(fileIconName("web/tsconfig.json"), "tsconfig");
  assert.equal(fileIconName("a/b.json"), "json");
  assert.equal(fileIconName("web/src/refs.tsx"), "react_ts");
  assert.equal(fileIconName("a.constructor"), undefined);
});

test("fileLabel conserva la carpeta en los nombres que se repiten", () => {
  assert.equal(fileLabel("web/src/components/refs.tsx"), "refs.tsx");
  assert.equal(fileLabel("web/src/chat/index.ts"), "chat/index.ts");
  assert.equal(fileLabel("README.md"), "README.md");
});

test("looksLikeFile descarta código y ramas", () => {
  for (const path of ["app.go", "web/src/refs.tsx", "a/b.unknown", "Dockerfile"]) assert.ok(looksLikeFile(path), path);
  for (const code of ["React.memo", "process.env", "origin/main", "feat/chips", "application/json"]) assert.ok(!looksLikeFile(code), code);
});
