import { describe, expect, it } from "vitest";
import { fileRefPath } from "./file-ref-path";

describe("fileRefPath", () => {
  it.each([
    ["src/a.md", undefined, "src/a.md"],
    ["./src/../a.md", "/repo", "a.md"],
    ["/repo/src/a.md", "/repo/", "src/a.md"],
    ["C:/Repo/src/a.md", "c:\\repo", "src/a.md"],
    ["C:\\repo\\a.md", "C:/repo/", "a.md"],
  ])("resolves %s inside the thread", (path, root, expected) => {
    expect(fileRefPath(path, root)).toBe(expected);
  });

  it.each([
    ["C:/outside/a.md", "C:/repo"],
    ["D:/repo/a.md", "C:/repo"],
    ["/repo-other/a.md", "/repo"],
    ["/Repo/a.md", "/repo"],
    ["/outside/a.md", undefined],
    ["../a.md", "/repo"],
    ["/repo/src/../../a.md", "/repo"],
  ])("rejects %s outside the thread", (path, root) => {
    expect(fileRefPath(path, root)).toBeUndefined();
  });
});
