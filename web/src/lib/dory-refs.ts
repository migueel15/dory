// Dory rich references: dory://thread/<uuid>, dory://artifact/<uuid>,
// dory://task/<uuid>, dory://pull/<owner>/<repo>/<number> and
// dory://issue/<owner>/<repo>/<number>.

export type DoryRef =
  | { kind: "thread"; id: string }
  | { kind: "artifact"; id: string }
  | { kind: "task"; id: string }
  | { kind: "pull"; owner: string; repo: string; number: number }
  | { kind: "issue"; owner: string; repo: string; number: number };

export type DoryEntityRef = Extract<DoryRef, { kind: "thread" | "artifact" | "task" }>;

export type DoryThreadInfo = {
  id: string;
  title: string;
  status?: string;
  archived?: boolean;
  side_of?: string | null;
  parent_id?: string | null;
};

export type DoryArtifactInfo = {
  id: string;
  title: string;
  kind?: string;
  archived?: boolean;
};

export type DoryTaskInfo = {
  id: string;
  title: string;
  stage?: string;
  column?: string;
  archived?: boolean;
};

export type DoryRefsIndex = {
  threads: ReadonlyMap<string, DoryThreadInfo>;
  artifacts: ReadonlyMap<string, DoryArtifactInfo>;
  tasks: ReadonlyMap<string, DoryTaskInfo>;
};

export const EMPTY_DORY_REFS: DoryRefsIndex = {
  threads: new Map(),
  artifacts: new Map(),
  tasks: new Map(),
};

export type DoryRefTone = "muted" | "success" | "warning" | "danger" | "info" | "accent";
export type DoryRefStatus = { label: string; tone: DoryRefTone; mark: boolean };

const KIND_LABEL: Record<DoryEntityRef["kind"], string> = {
  thread: "Hilo",
  artifact: "Artefacto",
  task: "Tarea",
};

const THREAD_STATUS: Record<string, { label: string; tone: DoryRefTone; mark: boolean }> = {
  idle: { label: "Inactivo", tone: "muted", mark: false },
  working: { label: "En curso", tone: "info", mark: true },
  waiting: { label: "Te necesita", tone: "warning", mark: true },
  error: { label: "Error", tone: "danger", mark: true },
};

const TASK_STAGE: Record<string, { label: string; tone: DoryRefTone }> = {
  inbox: { label: "Entrada", tone: "muted" },
  ready: { label: "Por hacer", tone: "accent" },
  validating: { label: "En revisión", tone: "warning" },
  done: { label: "Terminado", tone: "success" },
  cancelled: { label: "Cancelado", tone: "muted" },
};

const TASK_COLUMN: Record<string, { label: string; tone: DoryRefTone }> = {
  inbox: { label: "Entrada", tone: "muted" },
  ready: { label: "Por hacer", tone: "accent" },
  working: { label: "En curso", tone: "info" },
  needs_you: { label: "Te necesita", tone: "warning" },
  in_review: { label: "En revisión", tone: "warning" },
  ready_to_merge: { label: "Para fusionar", tone: "success" },
  done: { label: "Terminado", tone: "success" },
  cancelled: { label: "Cancelado", tone: "muted" },
};

const untitled = (title?: string) => !title?.trim() || /^(documento )?sin título$/i.test(title.trim());

export const doryRefKindLabel = (kind: DoryEntityRef["kind"]) => KIND_LABEL[kind];

export function doryRefTitle(ref: DoryEntityRef, index: DoryRefsIndex | undefined, label?: string): string {
  const known = ref.kind === "thread" ? index?.threads.get(ref.id)?.title
    : ref.kind === "artifact" ? index?.artifacts.get(ref.id)?.title
    : index?.tasks.get(ref.id)?.title;
  if (known && !untitled(known)) return known.trim();
  return label?.trim() || KIND_LABEL[ref.kind];
}

// doryRefStatus is the optional state shown next to a Dory reference.
export function doryRefStatus(ref: DoryEntityRef, index: DoryRefsIndex | undefined): DoryRefStatus | undefined {
  if (ref.kind === "thread") {
    const info = index?.threads.get(ref.id);
    if (!info) return undefined;
    if (info.archived) return { label: "Archivado", tone: "muted", mark: true };
    return THREAD_STATUS[info.status ?? ""] ?? THREAD_STATUS.idle;
  }
  if (ref.kind === "artifact") {
    const info = index?.artifacts.get(ref.id);
    return info?.archived ? { label: "Archivado", tone: "muted", mark: true } : undefined;
  }
  const info = index?.tasks.get(ref.id);
  if (!info) return undefined;
  const column = info.column ? TASK_COLUMN[info.column] : undefined;
  const stage = info.stage ? TASK_STAGE[info.stage] : undefined;
  const state = column ?? stage;
  if (info.archived) return { label: "Archivada", tone: "muted", mark: true };
  return state ? { ...state, mark: true } : undefined;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DORY_ENTITY = /^dory:\/\/(thread|artifact|task)\/([^/?#]+)\/?$/;
const DORY_GITHUB = /^dory:\/\/(pull|issue)\/([\w.-]+)\/([\w.-]+)\/([1-9]\d*)\/?$/;
const DORY_LINK = /dory:\/\/(?:thread|artifact|task)\/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(?![0-9a-fA-F-])|dory:\/\/(?:pull|issue)\/[\w.-]+\/[\w.-]+\/[1-9]\d*(?!\d)/g;

export const isDoryUuid = (text: string) => UUID.test(text);

export function parseDoryRef(href: string | undefined): DoryRef | undefined {
  if (!href?.startsWith("dory://")) return undefined;
  const entity = DORY_ENTITY.exec(href);
  if (entity) {
    const kind = entity[1] as DoryEntityRef["kind"];
    const id = entity[2]!;
    return UUID.test(id) ? { kind, id: id.toLowerCase() } : undefined;
  }
  const github = DORY_GITHUB.exec(href);
  if (!github) return undefined;
  const number = Number(github[4]);
  if (!Number.isSafeInteger(number) || number <= 0) return undefined;
  return { kind: github[1] as "pull" | "issue", owner: github[2]!, repo: github[3]!, number };
}

export function formatDoryRef(ref: DoryRef): string {
  if (ref.kind === "pull" || ref.kind === "issue") return `dory://${ref.kind}/${ref.owner}/${ref.repo}/${ref.number}`;
  return `dory://${ref.kind}/${ref.id}`;
}

export const doryRefKey = (ref: DoryRef) =>
  ref.kind === "pull" || ref.kind === "issue" ? `${ref.kind}:${ref.owner}/${ref.repo}#${ref.number}` : `${ref.kind}:${ref.id}`;

// extractDoryRefs finds complete dory:// references in message Markdown.
export function extractDoryRefs(text: string): DoryRef[] {
  const out: DoryRef[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(DORY_LINK)) {
    const ref = parseDoryRef(match[0]);
    if (!ref) continue;
    const key = doryRefKey(ref);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ref);
  }
  return out;
}

export function collectDoryRefs(texts: readonly string[]): DoryRef[] {
  const out: DoryRef[] = [];
  const seen = new Set<string>();
  for (const text of texts) {
    for (const ref of extractDoryRefs(text)) {
      const key = doryRefKey(ref);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(ref);
    }
  }
  return out;
}

// missingDoryRefs returns the thread, artifact and task ids of refs that are
// not already in the local caches, sorted for a stable query key.
export function missingDoryRefs(
  refs: readonly DoryRef[],
  cached: { threads?: ReadonlySet<string>; artifacts?: ReadonlySet<string>; tasks?: ReadonlySet<string> },
): { threads: string[]; artifacts: string[]; tasks: string[] } {
  const threads = new Set<string>();
  const artifacts = new Set<string>();
  const tasks = new Set<string>();
  for (const ref of refs) {
    if (ref.kind === "thread" && !cached.threads?.has(ref.id)) threads.add(ref.id);
    else if (ref.kind === "artifact" && !cached.artifacts?.has(ref.id)) artifacts.add(ref.id);
    else if (ref.kind === "task" && !cached.tasks?.has(ref.id)) tasks.add(ref.id);
  }
  return {
    threads: [...threads].sort(),
    artifacts: [...artifacts].sort(),
    tasks: [...tasks].sort(),
  };
}

// resolveDoryUuid enriches an inline-code UUID only when exactly one known
// entity owns it. It never requests data.
export function resolveDoryUuid(index: DoryRefsIndex | undefined, text: string): DoryEntityRef | undefined {
  if (!index || !isDoryUuid(text)) return undefined;
  const id = text.toLowerCase();
  const found: DoryEntityRef[] = [];
  if (index.threads.has(id)) found.push({ kind: "thread", id });
  if (index.artifacts.has(id)) found.push({ kind: "artifact", id });
  if (index.tasks.has(id)) found.push({ kind: "task", id });
  return found.length === 1 ? found[0] : undefined;
}
