// splitDrivePath separates a Windows drive root (matched against the node's
// reported drives when available) from the remainder of the path so the folder
// picker can switch drives in place.
export function splitDrivePath(
  path: string,
  drives: readonly string[],
): { drive: string; rest: string } | null {
  if (drives.length === 0) return null;
  const match = /^([A-Za-z]):[\\/]*(.*)$/.exec(path);
  if (!match) return { drive: "", rest: path };
  const letter = match[1].toUpperCase();
  const matched = drives.find((d) => d[0]?.toUpperCase() === letter);
  return { drive: matched ?? `${letter}:\\`, rest: match[2] };
}

export function prettyFolderPath(current: string, home?: string): string {
  if (!current) return "~";
  if (!home) return current;
  if (current === home) return "~";
  if (current.startsWith(`${home}/`) || current.startsWith(`${home}\\`)) {
    return `~${current.slice(home.length)}`;
  }
  return current;
}

// isLocalNodeHost reports whether hostname refers to this machine.
export function isLocalNodeHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === "localhost" || h === "::1" || h === "[::1]" || h.startsWith("127.");
}

// canOpenLocalFolder reports whether this client is a desktop browser or the
// desktop app connected to the node on this same machine (never on phones or
// remote hosts).
export function canOpenLocalFolder(mobile: boolean): boolean {
  if (mobile || "DoryAndroid" in window) return false;
  return "doryDesktop" in window || isLocalNodeHost(window.location.hostname);
}
