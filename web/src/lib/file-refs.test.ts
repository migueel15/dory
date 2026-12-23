// @ts-nocheck -- runs with node:test; the project has no @types/node
import assert from "node:assert/strict";
import { test } from "node:test";
import { formatFileHref, parseFileRef } from "./file-refs.js";

test("parseFileRef handles file:// URLs with spaces, %20, lines and non-ASCII characters", () => {
  assert.deepEqual(
    parseFileRef("file:///C:/Users/foo/Documento%20de%20prueba.md"),
    { path: "C:/Users/foo/Documento de prueba.md", line: undefined, end: undefined },
  );
  assert.deepEqual(
    parseFileRef("file:///C:/Users/foo/Documento%20de%20prueba.md#L10-L20"),
    { path: "C:/Users/foo/Documento de prueba.md", line: 10, end: 20 },
  );
  assert.deepEqual(
    parseFileRef("file:///C:/Users/foo/Documento%20de%20prueba.md:10-20"),
    { path: "C:/Users/foo/Documento de prueba.md", line: 10, end: 20 },
  );
  assert.deepEqual(
    parseFileRef("file:///home/user/Carpeta%20Uno/archivo.fig"),
    { path: "/home/user/Carpeta Uno/archivo.fig", line: undefined, end: undefined },
  );
  assert.deepEqual(
    parseFileRef("file:///home/user/Carpeta%20Uno/Makefile"),
    { path: "/home/user/Carpeta Uno/Makefile", line: undefined, end: undefined },
  );
  assert.deepEqual(
    parseFileRef("file:///home/user/Carpeta%20Uno/.env"),
    { path: "/home/user/Carpeta Uno/.env", line: undefined, end: undefined },
  );
  assert.deepEqual(
    parseFileRef("file://localhost/home/user/Carpeta%20Uno/Dockerfile"),
    { path: "/home/user/Carpeta Uno/Dockerfile", line: undefined, end: undefined },
  );
  assert.deepEqual(
    parseFileRef("file://Carpeta%20Uno/archivo.fig"),
    { path: "Carpeta Uno/archivo.fig", line: undefined, end: undefined },
  );
  assert.deepEqual(
    parseFileRef("file:///tmp/Informe%20(final)%20a%C3%B1o.pdf"),
    { path: "/tmp/Informe (final) año.pdf", line: undefined, end: undefined },
  );
});

test("parseFileRef handles percent-encoded relative links and absolute paths with spaces", () => {
  assert.deepEqual(
    parseFileRef("Carpeta%20Uno/archivo.md"),
    { path: "Carpeta Uno/archivo.md", line: undefined, end: undefined },
  );
  assert.deepEqual(
    parseFileRef("Carpeta%20Uno/archivo.md#L5"),
    { path: "Carpeta Uno/archivo.md", line: 5, end: 5 },
  );
  assert.deepEqual(
    parseFileRef("C:/Users/foo/prueba con espacios.md"),
    { path: "C:/Users/foo/prueba con espacios.md", line: undefined, end: undefined },
  );
  assert.deepEqual(
    parseFileRef("/home/user/Carpeta Uno/Makefile"),
    { path: "/home/user/Carpeta Uno/Makefile", line: undefined, end: undefined },
  );
});

test("parseFileRef avoids false positives in inline code and invalid URLs", () => {
  assert.equal(parseFileRef("foo bar/baz.js"), undefined);
  assert.equal(parseFileRef("git commit -m fix/bug.ts"), undefined);
  assert.equal(parseFileRef("file://"), undefined);
  assert.equal(parseFileRef("file://solo-palabra"), undefined);
  assert.equal(parseFileRef("file:///dir/"), undefined);
  assert.equal(parseFileRef("https://example.com/a%20b/file.md"), undefined);
});

test("formatFileHref encodes spaces and parentheses for markdown links", () => {
  assert.equal(
    formatFileHref("/home/user/Carpeta Uno/Informe (final).md", "42"),
    "file:///home/user/Carpeta%20Uno/Informe%20%28final%29.md:42",
  );
  assert.equal(
    formatFileHref("C:\\Users\\foo\\Documento de prueba.md"),
    "file:///C:/Users/foo/Documento%20de%20prueba.md",
  );
});
