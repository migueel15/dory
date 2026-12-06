// A thread is either a coding session or a general chat. The components ask
// this module what each mode can do instead of comparing "chat" everywhere.

export type ThreadMode = "code" | "chat";

export type ModeFeatures = {
  workspace: boolean;
  git: boolean;
  terminal: boolean;
  files: boolean;
  tasks: boolean;
};

// threadMode reads the mode of a thread; anything unknown falls back to code.
export function threadMode(t?: { mode?: string | null } | null): ThreadMode {
  return t?.mode === "chat" ? "chat" : "code";
}

// modeFeatures lists what the interface offers in each mode. A chat keeps the
// conversation, artifacts and the browser, without a workspace or code tools.
export function modeFeatures(mode: ThreadMode): ModeFeatures {
  const code = mode === "code";
  return { workspace: code, git: code, terminal: code, files: code, tasks: code };
}
