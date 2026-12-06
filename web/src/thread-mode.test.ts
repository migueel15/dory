import { describe, expect, it } from "vitest";
import { modeFeatures, threadMode } from "./thread-mode";

describe("threadMode", () => {
  it("returns chat only when the thread says so", () => {
    expect(threadMode({ mode: "chat" })).toBe("chat");
    expect(threadMode({ mode: "code" })).toBe("code");
  });

  it("falls back to code without a thread or a known mode", () => {
    expect(threadMode()).toBe("code");
    expect(threadMode(null)).toBe("code");
    expect(threadMode({})).toBe("code");
    expect(threadMode({ mode: null })).toBe("code");
    expect(threadMode({ mode: "other" })).toBe("code");
  });
});

describe("modeFeatures", () => {
  it("enables every area in code mode", () => {
    expect(modeFeatures("code")).toEqual({ workspace: true, git: true, terminal: true, files: true, tasks: true });
  });

  it("disables the coding areas in chat mode", () => {
    expect(modeFeatures("chat")).toEqual({ workspace: false, git: false, terminal: false, files: false, tasks: false });
  });
});
