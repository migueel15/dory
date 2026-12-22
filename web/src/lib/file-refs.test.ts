// @ts-nocheck -- runs with node:test; the project has no @types/node
import assert from "node:assert/strict";
import { test } from "node:test";
import { isOutsidePath, linkifyLocalPaths, localUrl, parseFileRef, workspacePath } from "./file-refs.js";

const target = (md: string) => /\]\(([^)]*)\)/.exec(linkifyLocalPaths(md))?.[1] ?? "";

test("Windows links survive Markdown and name the file", () => {
  for (const [md, path, line] of [
    ["[a](C:\\Users\\ana\\.dory\\a.txt)", "C:/Users/ana/.dory/a.txt", undefined],
    ["[a](C:/Users/Ana Gil/a.txt:12)", "C:/Users/Ana Gil/a.txt", 12],
    ["[a](<C:\\Program Files (x86)\\app\\a.ini>)", "C:/Program Files (x86)/app/a.ini", undefined],
    ["[a](file:///C:/Users/Ana%20Gil/informe.pdf)", "C:/Users/Ana Gil/informe.pdf", undefined],
    ["[a](D:\\informe.txt)", "D:/informe.txt", undefined],
    ["[a](e:\\Mis datos\\año 2026\\a.md:7)", "e:/Mis datos/año 2026/a.md", 7],
    ["[a](file:///F:/a.txt)", "F:/a.txt", undefined],
    ["[a](/home/ana/Mis documentos/año.md)", "/home/ana/Mis documentos/año.md", undefined],
  ] as const) {
    const ref = parseFileRef(target(md), true);
    assert.equal(ref?.path, path);
    assert.equal(ref?.line, line);
  }
});

test("other links and code stay as written", () => {
  for (const md of ["[a](https://x.dev/a \"b c\")", "`[a](C:\\x\\a.txt)`", "[a](docs/a.md)", "[a](some words)", "```\n[a](C:\\x\\a.txt)\n```"])
    assert.equal(linkifyLocalPaths(md), md);
  assert.equal(localUrl("javascript:alert(1)"), undefined);
  assert.equal(localUrl("C:%5Cx%5Ca.txt"), "file:///C:/x/a.txt");
});

test("inline code with a command is not a file", () => {
  assert.equal(parseFileRef("/bin/sh run.sh"), undefined);
  assert.deepEqual(parseFileRef("web/src/a.ts:3-5"), { path: "web/src/a.ts", line: 3, end: 5 });
  assert.equal(parseFileRef("https://x.dev/a.html", true), undefined);
});

test("inline code names files of any drive", () => {
  assert.equal(parseFileRef("D:\\informe.txt")?.path, "D:/informe.txt");
  assert.equal(parseFileRef("z:\\Datos y más\\a.pdf")?.path, "z:/Datos y más/a.pdf");
});

test("a reference can leave the folder of the thread", () => {
  assert.equal(parseFileRef("../otro/notas.md:4", true)?.path, "../otro/notas.md");
  for (const p of ["../otro/a.md", "~/a.md", "/etc/hosts", "D:/a.md"]) assert.equal(isOutsidePath(p), true);
  assert.equal(isOutsidePath("src/a.ts"), false);
});

test("workspacePath is relative only inside the folder", () => {
  assert.equal(workspacePath("/w/repo/a.ts", "/w/repo/"), "a.ts");
  assert.equal(workspacePath("/w/repo2/a.ts", "/w/repo"), "/w/repo2/a.ts");
  assert.equal(workspacePath("c:/W/Repo/a.ts", "C:\\w\\repo"), "a.ts");
  assert.equal(workspacePath("D:/w/repo/a.ts", "C:\\w\\repo"), "D:/w/repo/a.ts");
  assert.equal(workspacePath("D:/a.ts", "D:\\"), "a.ts");
  assert.equal(workspacePath("/etc/hosts", ""), "/etc/hosts");
});
