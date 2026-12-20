// @ts-nocheck -- runs with node:test; the project has no @types/node
import assert from "node:assert/strict";
import test from "node:test";
import { isLocalNodeHost, prettyFolderPath, splitDrivePath } from "./folder-path.js";

test("splitDrivePath returns null when no drives are reported", () => {
  assert.equal(splitDrivePath("/home/user/repos", []), null);
  assert.equal(splitDrivePath("C:\\Users\\user", []), null);
});

test("splitDrivePath splits Windows drive roots and subpaths", () => {
  const drives = ["C:\\", "D:\\", "E:\\"];
  assert.deepEqual(splitDrivePath("C:\\", drives), { drive: "C:\\", rest: "" });
  assert.deepEqual(splitDrivePath("C:/", drives), { drive: "C:\\", rest: "" });
  assert.deepEqual(splitDrivePath("C:\\Users\\user", drives), { drive: "C:\\", rest: "Users\\user" });
  assert.deepEqual(splitDrivePath("e:/Dev/dory", drives), { drive: "E:\\", rest: "Dev/dory" });
});

test("splitDrivePath handles unknown drives and non-drive paths", () => {
  const drives = ["C:\\", "E:\\"];
  assert.deepEqual(splitDrivePath("Z:\\tmp", drives), { drive: "Z:\\", rest: "tmp" });
  assert.deepEqual(splitDrivePath("\\\\server\\share", drives), { drive: "", rest: "\\\\server\\share" });
  assert.deepEqual(splitDrivePath("", drives), { drive: "", rest: "" });
});

test("prettyFolderPath shortens home paths on Unix and Windows", () => {
  assert.equal(prettyFolderPath("", "/home/user"), "~");
  assert.equal(prettyFolderPath("/home/user", "/home/user"), "~");
  assert.equal(prettyFolderPath("/home/user/repos", "/home/user"), "~/repos");
  assert.equal(prettyFolderPath("/var/log", "/home/user"), "/var/log");
  assert.equal(prettyFolderPath("C:\\Users\\user\\Desktop", "C:\\Users\\user"), "~\\Desktop");
});

test("isLocalNodeHost matches loopback hosts only", () => {
  assert.equal(isLocalNodeHost("localhost"), true);
  assert.equal(isLocalNodeHost("LOCALHOST"), true);
  assert.equal(isLocalNodeHost("127.0.0.1"), true);
  assert.equal(isLocalNodeHost("127.0.1.1"), true);
  assert.equal(isLocalNodeHost("::1"), true);
  assert.equal(isLocalNodeHost("[::1]"), true);
  assert.equal(isLocalNodeHost("192.168.1.10"), false);
  assert.equal(isLocalNodeHost("dory.example.com"), false);
});
