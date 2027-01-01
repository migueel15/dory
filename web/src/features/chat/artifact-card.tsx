import { FileText } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import type { Message } from "../../api/client";
import { useThreadArtifacts } from "../../api/queries/artifacts";
import { events } from "../../lib/store";

// ArtifactCard shows a clickable inline card in the chat for an artifact
// created, edited, renamed or linked during a turn, or referenced when
// starting a thread from an artifact.

export type ArtifactRef = {
  id: string;
  title?: string;
  kind?: string;
};

const ARTIFACT_TOOLS = new Set([
  "artifact_create",
  "artifact_write",
  "artifact_edit",
  "artifact_rename",
  "artifact_link",
]);

const KIND_LABEL: Record<string, string> = {
  document: "Documento",
  whiteboard: "Pizarra",
  pdf: "PDF",
  app: "App",
};

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ARTIFACT_TOOL_RE = /(?:^|[_\s.:/])artifact_(?:create|write|edit|rename|link)$/;

function isArtifactTool(m: Message): boolean {
  if (m.role !== "tool") return false;
  if (m.tool?.tool && ARTIFACT_TOOLS.has(m.tool.tool)) return true;
  if (m.tool?.name && ARTIFACT_TOOL_RE.test(m.tool.name)) return true;
  if (m.title && ARTIFACT_TOOL_RE.test(m.title)) return true;
  return false;
}

function extractRef(source: string): ArtifactRef | undefined {
  if (!source) return undefined;
  const walk = (v: any, depth: number): ArtifactRef | undefined => {
    if (depth > 8 || v == null) return undefined;
    if (typeof v === "string") {
      const end = Math.max(v.lastIndexOf("}"), v.lastIndexOf("]"));
      for (let at = 0; at < end; at++) {
        if (v[at] !== "{" && v[at] !== "[") continue;
        let parsed: unknown;
        try { parsed = JSON.parse(v.slice(at, end + 1)); } catch { continue; }
        const r = walk(parsed, depth + 1);
        if (r) return r;
      }
      return undefined;
    }
    if (Array.isArray(v)) {
      for (const x of v) {
        const r = walk(x, depth + 1);
        if (r) return r;
      }
      return undefined;
    }
    if (typeof v === "object") {
      const id = typeof v.artifact_id === "string" && ID_RE.test(v.artifact_id)
        ? v.artifact_id
        : typeof v.id === "string" && ID_RE.test(v.id)
          ? v.id
          : undefined;
      if (id) {
        return {
          id,
          title: typeof v.title === "string" && v.title.trim() ? v.title.trim() : undefined,
          kind: typeof v.kind === "string" && v.kind.trim() ? v.kind.trim() : undefined,
        };
      }
      for (const x of Object.values(v)) {
        const r = walk(x, depth + 1);
        if (r) return r;
      }
    }
    return undefined;
  };
  return walk(source, 0);
}

// artifactRef extracts the artifact touched by an MCP artifact tool call.
export function artifactRef(m: Message): ArtifactRef | undefined {
  if (!isArtifactTool(m)) return undefined;
  if (m.status === "failed" || m.status === "error") return undefined;
  const fromResult = extractRef(m.text);
  const fromInput = m.tool?.input ? extractRef(m.tool.input) : undefined;
  const fromDetail = m.detail ? extractRef(m.detail) : undefined;
  const id = fromResult?.id ?? fromInput?.id ?? fromDetail?.id;
  if (!id) return undefined;
  return {
    id,
    title: fromResult?.title ?? fromInput?.title ?? fromDetail?.title,
    kind: fromResult?.kind ?? fromInput?.kind ?? fromDetail?.kind,
  };
}

// turnArtifacts returns the unique artifacts touched in a turn, in order of
// first appearance, keeping the latest title and kind seen in that turn.
export function turnArtifacts(ms: Message[]): ArtifactRef[] {
  const byId = new Map<string, ArtifactRef>();
  for (const m of ms) {
    const ref = artifactRef(m);
    if (!ref) continue;
    const prev = byId.get(ref.id);
    if (prev) {
      byId.set(ref.id, {
        id: ref.id,
        title: ref.title ?? prev.title,
        kind: ref.kind ?? prev.kind,
      });
    } else {
      byId.set(ref.id, ref);
    }
  }
  return [...byId.values()];
}

export function ArtifactCard({ threadId, artifact }: { threadId: string; artifact: ArtifactRef }) {
  const list = useThreadArtifacts(threadId).data;
  const live = list?.find((a) => a.id === artifact.id);
  const title = live?.title || artifact.title || "Artefacto";
  const kind = live?.kind || artifact.kind || "document";
  const kindLabel = KIND_LABEL[kind] ?? kind;

  const open = () => {
    if (!threadId) return;
    events.artifactOpened.emit({ thread: threadId, artifact: artifact.id });
  };

  return (
    <button
      type="button"
      onClick={open}
      className="group/artifact flex w-full max-w-md items-center gap-3 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-left transition-colors hover:border-slate-300 hover:bg-slate-50 dark:border-border dark:bg-surface dark:hover:border-border-strong dark:hover:bg-raised"
    >
      <span className="grid size-10 shrink-0 place-items-center rounded-lg border border-slate-200 bg-slate-50 text-slate-600 dark:border-border dark:bg-raised dark:text-text-secondary">
        <Icon icon={FileText} className="size-5" aria-hidden="true" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-slate-900 dark:text-text">{title}</span>
        <span className="block truncate text-xs text-slate-500 dark:text-muted">{kindLabel}</span>
      </span>
    </button>
  );
}

export function ArtifactCards({ threadId, items }: { threadId: string; items: ArtifactRef[] }) {
  if (!items.length) return null;
  return (
    <div className="my-1 flex flex-col gap-2">
      {items.map((a) => (
        <ArtifactCard key={a.id} threadId={threadId} artifact={a} />
      ))}
    </div>
  );
}
