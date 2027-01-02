// Pure data logic for Dory Dev list: filtering, joining threads with hub worktrees, grouping, and sorting.

export const STATE_LABELS = {
  ready: "Listo",
  starting: "Arrancando",
  stopped: "Parado",
  failed: "Error",
  outdated: "Actualiza la rama",
  offline: "Sin conexión",
  missing_service: "Falta el servicio",
};

const STATE_RANK = {
  ready: 0,
  starting: 1,
  failed: 2,
  outdated: 2,
  stopped: 2,
  missing_service: 2,
  offline: 2,
};

/**
 * Returns true if a thread should be shown in Dory Dev.
 * Excludes archived threads, chat threads, and child threads (parent_id set).
 */
export function isDevThread(thread) {
  if (!thread || typeof thread !== "object") return false;
  if (thread.archived_at) return false;
  if (thread.parent_id) return false;
  if (thread.mode === "chat" || thread.kind === "chat") return false;
  return true;
}

/**
 * Builds a node lookup map from /api/mesh response.
 * The local node (mesh.node_id) is always considered connected.
 */
export function buildNodeMap(mesh, fallbackNodes = []) {
  const map = new Map();

  for (const n of fallbackNodes) {
    if (!n || !n.id) continue;
    map.set(n.id, {
      id: n.id,
      name: n.name || n.address || n.id,
      connected: Boolean(n.active),
    });
  }

  if (mesh && mesh.node_id) {
    const existing = map.get(mesh.node_id);
    map.set(mesh.node_id, {
      id: mesh.node_id,
      name: existing ? existing.name : "Este equipo",
      connected: true,
    });
  }

  const peers = mesh && Array.isArray(mesh.peers) ? mesh.peers : [];
  for (const peer of peers) {
    if (!peer || !peer.id) continue;
    map.set(peer.id, {
      id: peer.id,
      name: peer.name || peer.address || peer.id,
      connected: Boolean(peer.connected) && !peer.revoked && !peer.disabled,
    });
  }

  return map;
}

/**
 * Groups eligible dev threads by node_id so each node needs only one hub request.
 */
export function groupThreadsByNode(threads, mesh, fallbackNodes = []) {
  const nodeMap = buildNodeMap(mesh, fallbackNodes);
  const groups = new Map();

  for (const thread of Array.isArray(threads) ? threads : []) {
    if (!isDevThread(thread)) continue;
    const nodeId = thread.node_id || (mesh && mesh.node_id) || "";
    if (!nodeId) continue;

    if (!groups.has(nodeId)) {
      const info = nodeMap.get(nodeId) || { id: nodeId, name: nodeId, connected: true };
      groups.set(nodeId, {
        nodeId,
        nodeName: info.name,
        connected: info.connected,
        threads: [],
      });
    }
    groups.get(nodeId).threads.push(thread);
  }

  return Array.from(groups.values());
}

/**
 * Builds the query string for GET /v1/worktrees with unique thread names and branches.
 */
export function buildWorktreeQuery(threads) {
  const params = new URLSearchParams();
  const names = new Set();
  const branches = new Set();

  for (const thread of Array.isArray(threads) ? threads : []) {
    if (thread && thread.id && !names.has(thread.id)) {
      names.add(thread.id);
      params.append("name", thread.id);
    }
    if (thread && thread.branch && !branches.has(thread.branch)) {
      branches.add(thread.branch);
      params.append("branch", thread.branch);
    }
  }

  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

/**
 * Matches a thread to a hub worktree: first by thread.id === worktree.name,
 * then by matching branch.
 */
export function findWorktreeForThread(thread, worktrees) {
  const list = Array.isArray(worktrees) ? worktrees : [];
  if (!thread || list.length === 0) return null;

  if (thread.id) {
    const byName = list.find((wt) => wt && wt.name === thread.id);
    if (byName) return byName;
  }

  if (thread.branch) {
    const byBranch = list.find((wt) => wt && wt.branch && wt.branch === thread.branch);
    if (byBranch) return byBranch;
  }

  return null;
}

function resolveState(group, worktree, nodeError) {
  if (!group.connected) return "offline";
  if (nodeError === "tools_missing" || nodeError === "missing_service") {
    return "missing_service";
  }
  if (worktree) {
    if (worktree.status === "ready") return "ready";
    if (worktree.status === "starting") return "starting";
    if (worktree.status === "failed") return "failed";
    if (worktree.outdated) return "outdated";
  }
  return "stopped";
}

function activityTime(threads) {
  let max = 0;
  for (const t of threads) {
    const raw = t.last_activity_at || t.updated_at || t.created_at || "";
    const ms = raw ? Date.parse(raw) : 0;
    if (Number.isFinite(ms) && ms > max) max = ms;
  }
  return max;
}

/**
 * Joins dev threads with hub worktrees, groups threads sharing the same worktree,
 * and sorts: ready, starting, then remaining by last_activity_at descending.
 */
export function buildListItems({
  threads = [],
  mesh = null,
  fallbackNodes = [],
  worktreesByNode = {},
  nodeErrors = {},
}) {
  const groups = groupThreadsByNode(threads, mesh, fallbackNodes);
  const itemsByKey = new Map();

  for (const group of groups) {
    const worktrees = worktreesByNode[group.nodeId] || [];
    const nodeError = nodeErrors[group.nodeId] || null;

    for (const thread of group.threads) {
      const worktree = findWorktreeForThread(thread, worktrees);
      // A thread without a worktree on a node whose hub answered cannot be run.
      if (!worktree && group.connected && worktreesByNode[group.nodeId]) continue;
      const key = worktree
        ? `${group.nodeId}:wt:${worktree.id}`
        : `${group.nodeId}:thr:${thread.id}`;

      if (!itemsByKey.has(key)) {
        const state = resolveState(group, worktree, nodeError);
        itemsByKey.set(key, {
          key,
          nodeId: group.nodeId,
          nodeName: group.nodeName,
          connected: group.connected,
          threads: [thread],
          primaryThread: thread,
          worktree,
          state,
          stateLabel: STATE_LABELS[state],
          branch: (worktree && worktree.branch) || thread.branch || "",
          title: thread.title || thread.branch || thread.id,
          error: (worktree && (worktree.error || worktree.build_error)) || "",
          changes: (worktree && worktree.changes) || { mobile: false, desktop: false },
        });
      } else {
        const existing = itemsByKey.get(key);
        existing.threads.push(thread);
      }
    }
  }

  const items = Array.from(itemsByKey.values());

  for (const item of items) {
    item.threads.sort((a, b) => activityTime([b]) - activityTime([a]));
    item.primaryThread = item.threads[0];
    item.title = item.primaryThread.title || item.branch || item.primaryThread.id;
    item.lastActivityMs = activityTime(item.threads);
  }

  items.sort((a, b) => {
    const rankDiff = (STATE_RANK[a.state] ?? 2) - (STATE_RANK[b.state] ?? 2);
    if (rankDiff !== 0) return rankDiff;
    return b.lastActivityMs - a.lastActivityMs;
  });

  return items;
}

/**
 * Filters list items by case-insensitive query against title, branch, nodeName, and stateLabel.
 */
export function filterItems(items, query) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return items;
  return items.filter((item) => {
    return (
      (item.title && item.title.toLowerCase().includes(q)) ||
      (item.branch && item.branch.toLowerCase().includes(q)) ||
      (item.nodeName && item.nodeName.toLowerCase().includes(q)) ||
      (item.stateLabel && item.stateLabel.toLowerCase().includes(q))
    );
  });
}

/**
 * Returns true if any item is currently starting (used to pick 2s vs 5s polling).
 */
export function hasStartingItem(items) {
  return items.some((item) => item.state === "starting");
}

// Pairing codes are XXXX-XXXX. The mask inserts the hyphen after the fourth
// digit, formats pasted codes and deletes across it on backspace.
export function formatPairCode(raw) {
  const digits = String(raw || "").replace(/\D/g, "").slice(0, 8);
  if (digits.length <= 3) return digits;
  if (digits.length === 4) return `${digits}-`;
  return `${digits.slice(0, 4)}-${digits.slice(4)}`;
}

function withPairCodeCaret(raw, caret) {
  const value = formatPairCode(raw);
  const digitsBefore = Math.min(String(raw).slice(0, Math.max(0, caret)).replace(/\D/g, "").length, 8);
  let next = digitsBefore;
  if (digitsBefore === 4) next = 5;
  else if (digitsBefore > 4) next = digitsBefore + 1;
  return { value, caret: Math.min(next, value.length) };
}

export function applyPairCodeEdit(prev, raw, caret, options) {
  const next = withPairCodeCaret(raw, caret);
  const { inputType, selectionStart, selectionEnd } = options || {};
  if (inputType !== "deleteContentBackward" || selectionStart === undefined || selectionEnd === undefined) return next;
  if (selectionStart !== selectionEnd) return next;
  const start = selectionStart;
  if (start <= 0 || prev[start - 1] !== "-") return next;
  if (prev.slice(0, start - 1) + prev.slice(start) !== raw) return next;
  const edited = prev.slice(0, start - 2) + prev.slice(start - 1);
  return withPairCodeCaret(edited, start - 2);
}
