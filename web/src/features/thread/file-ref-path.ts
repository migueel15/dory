// Use the thread's path syntax, since the browser may run on another OS.
export function fileRefPath(path: string, worktree?: string | null): string | undefined {
  let relative = path.replace(/\\/g, "/");
  if (/^(?:[a-z]:)?\//i.test(relative)) {
    if (!worktree) return;
    const root = worktree.replace(/\\/g, "/").replace(/\/+$/, "") + "/";
    const prefix = relative.slice(0, root.length);
    const windows = /^[a-z]:\/|^\/\//i.test(root);
    if (windows ? prefix.toLowerCase() !== root.toLowerCase() : prefix !== root) return;
    relative = relative.slice(root.length);
  }

  const parts: string[] = [];
  for (const part of relative.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!parts.length) return;
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  return parts.join("/") || undefined;
}
