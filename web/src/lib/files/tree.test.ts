// @ts-nocheck -- runs with node:test; the project has no @types/node
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildFolderStatusMap,
  filterEntriesByName,
  parentDir,
  sortEntries,
} from "./tree.js";

describe("files/tree", () => {
  it("aggregates strongest status to ancestor folders", () => {
    const folders = buildFolderStatusMap([
      { path: "src/a/new.ts", code: "?" },
      { path: "src/a/mod.ts", code: "M" },
      { path: "src/b/conflict.ts", code: "U" },
    ]);
    assert.equal(folders.get("src/a"), "M");
    assert.equal(folders.get("src/b"), "U");
    assert.equal(folders.get("src"), "U");
  });

  it("sorts directories before files, case-insensitively", () => {
    const sorted = sortEntries([
      { name: "b.ts", path: "b.ts", kind: "file", size: 1 },
      { name: "Zdir", path: "Zdir", kind: "dir", size: 0 },
      { name: "a.ts", path: "a.ts", kind: "file", size: 1 },
      { name: "adir", path: "adir", kind: "dir", size: 0 },
    ]);
    assert.deepEqual(
      sorted.map((e) => e.name),
      ["adir", "Zdir", "a.ts", "b.ts"],
    );
  });

  it("filters entries by name", () => {
    const entries = [
      { name: "README.md", path: "README.md", kind: "file", size: 1 },
      { name: "main.go", path: "main.go", kind: "file", size: 1 },
    ];
    assert.deepEqual(filterEntriesByName(entries, "read"), [entries[0]]);
    assert.deepEqual(filterEntriesByName(entries, ""), entries);
  });

  it("extracts parentDir", () => {
    assert.equal(parentDir("a/b/c.ts"), "a/b");
    assert.equal(parentDir("c.ts"), "");
  });
});
