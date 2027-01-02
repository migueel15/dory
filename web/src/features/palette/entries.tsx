// What the command palette finds: one group per kind of thing, built from the
// lists Dory already keeps, so typing never waits for the server.
import { Brain, ChatCircle, CheckCircle, Compass, FlowArrow, GitMerge, GitPullRequest, HardDrives, Kanban, Lightning, Plugs, RadioButton, XCircle, type IconProps } from "@phosphor-icons/react";
import { isCaptain } from "../thread/captain";
import type { NavigateOptions } from "@tanstack/react-router";
import { useMemo, type ComponentType, type ReactNode } from "react";
import { COLUMN_LABELS, repoName, type BoardCard, type Thread } from "../../api/client";
import { artifactKind } from "../../components/artifact-kind";
import { useArtifacts } from "../../api/queries/artifacts";
import { useAutomations } from "../../api/queries/automations";
import { useConnectors } from "../../api/queries/connectors";
import { useGithubOverview } from "../../api/queries/github";
import { useBoard, useMemories, useMesh, useNode, useProjects, useRepositories } from "../../api/queries/hooks";
import { useSkills } from "../../api/queries/skills";
import { needsUser, useThreadList } from "../../api/queries/threads";
import { Icon } from "../../components/icon";
import { ProjectIcon } from "../../components/project-icon";
import { githubRefKey, isRefState, pullState, refStateLabel, refTone, type GithubRefState, type RefTone } from "../../lib/github-refs";
import { events } from "../../lib/store";
import { ago } from "../board/card-layout";
import { GitPullRequestClosed, GitPullRequestDraft } from "../github/ci";
import { SETTINGS, SETTINGS_OPTIONS } from "../settings/settings-index";

export const CATEGORIES = [
  ["all", "Todo"], ["threads", "Hilos"], ["tasks", "Tareas"], ["projects", "Proyectos"], ["pulls", "Pull requests"], ["issues", "Issues"],
  ["automations", "Automatizaciones"], ["artifacts", "Artefactos"], ["actions", "Acciones"], ["settings", "Ajustes"],
] as const;
export type Category = typeof CATEGORIES[number][0];

export type Entry = {
  id: string;
  title: string;
  keywords?: string;
  number?: number | null;
  icon: () => ReactNode;
  // hint says where it belongs and meta its state or age, both on the right.
  hint?: string;
  meta?: string;
  metaTone?: string;
  keys?: string;
  // task marks an issue that is also in the list of tasks, which is enough in "Todo".
  task?: boolean;
  run: () => void;
};
export type Group = { id: string; label: string; category: Category; entries: Entry[] };
export type Go = (to: NavigateOptions) => void;

const gray = "text-slate-500 dark:text-muted";
export const glyph = (icon: ComponentType<IconProps>, tone = gray) => () => <Icon icon={icon} className={`size-5 shrink-0 ${tone}`} />;

const TONES: Record<RefTone, string> = {
  open: "text-success-text", warning: "text-warning-text", muted: gray, alert: "text-danger-text", done: "text-merged-text", github: gray,
};
function githubGlyph(pull: boolean, state?: GithubRefState) {
  const icon = pull
    ? state === "merged" ? GitMerge : state === "draft" ? GitPullRequestDraft : state === "closed" ? GitPullRequestClosed : GitPullRequest
    : state === "closed" ? CheckCircle : state === "not_planned" ? XCircle : RadioButton;
  return glyph(icon, TONES[refTone(pull, state)]);
}

export type GithubItem = { repo: string; number: number; title: string; kind: "pulls" | "issues"; state?: string; updated?: string; task?: boolean };
// The state of an issue only says whether it is open; "Lista" is for pull requests.
const stateText = (kind: GithubItem["kind"], state?: GithubRefState) => (kind === "issues" && state === "open" ? "Abierta" : refStateLabel(state));
export function githubEntry(i: GithubItem, go: Go): Entry {
  const state = isRefState(i.state) ? i.state : undefined;
  const [owner, repo] = i.repo.split("/");
  return {
    id: `github:${i.kind}:${githubRefKey(i.repo, i.number)}`, title: i.title, number: i.number, keywords: `${i.repo} #${i.number}`,
    icon: githubGlyph(i.kind === "pulls", state), hint: `${repo} #${i.number}`, meta: stateText(i.kind, state), task: i.task,
    run: () => go({ to: "/github/$owner/$repo/$kind/$number", params: { owner, repo, kind: i.kind, number: String(i.number) } }),
  };
}

const closed = (c: BoardCard) => c.column === "done" || c.column === "cancelled";
// A card of an issue that is not a task yet keeps its number apart.
const issueNumber = (c: Partial<BoardCard>) => c.issue_number ?? (c.source === "github" ? c.number : null);
export const taskEntry = (c: Pick<BoardCard, "id" | "title"> & Partial<BoardCard>, project: string | undefined, go: Go): Entry => ({
  id: `task:${c.id}`, title: c.title, number: issueNumber(c), keywords: [project, c.repo, c.branch, ...(c.labels ?? [])].filter(Boolean).join(" "),
  icon: glyph(Kanban), hint: project ?? "Sin proyecto", meta: c.column && COLUMN_LABELS[c.column],
  run: () => go({ to: "/tasks", search: { task: c.id } as never }),
});

const active = (t: Thread) => t.last_activity_at ?? t.created_at;
function threadMeta(t: Thread): Pick<Entry, "meta" | "metaTone"> {
  if (t.archived_at) return { meta: "Archivado" };
  if (!t.settled_at && needsUser(t)) return { meta: "Te necesita", metaTone: "text-warning-text" };
  if (!t.settled_at && t.status === "error") return { meta: "Error", metaTone: "text-danger-text" };
  if (t.status === "working") return { meta: "En curso", metaTone: "text-info-text" };
  return { meta: ago(active(t)) };
}

const AUTOMATION_STATUS: Record<string, string> = { active: "Activa", paused: "En pausa" };

const settingsEntries: Entry[] = SETTINGS.flatMap((g) => g.sections.flatMap((s) => [
  { id: `settings:${s.id}`, title: s.label, keywords: `ajustes ${g.title}`, icon: glyph(s.icon), hint: g.title, run: () => events.openSettings.emit({ section: s.id }) },
  ...(SETTINGS_OPTIONS[s.id] ?? []).filter((o) => o !== s.label).map((option) => ({
    id: `settings:${s.id}:${option}`, title: option, keywords: `ajustes ${s.label}`, icon: glyph(s.icon), hint: s.label, run: () => events.openSettings.emit({ section: s.id, option }),
  })),
]));

const none: never[] = [];
const fresh = { staleTime: 60_000, retry: false } as const;

// useEntries gives every group and whether some list could not be read. Each
// list is built on its own, so a change in one does not rebuild the rest.
export function useEntries(go: Go, actions: Group[]) {
  const projects = useProjects(fresh);
  const repos = useRepositories(fresh);
  const live = useThreadList("active", fresh);
  const archived = useThreadList("archived", fresh);
  const board = useBoard("", fresh);
  const github = useGithubOverview(fresh);
  const artifacts = useArtifacts({});
  const automations = useAutomations();
  const memories = useMemories(fresh);
  const skills = useSkills(fresh);
  const connectors = useConnectors(fresh);
  const node = useNode(fresh);
  const mesh = useMesh(fresh);

  const projectOf = useMemo(() => new Map((projects.data ?? none).map((p) => [p.id, p])), [projects.data]);
  const threads = useMemo<Entry[]>(() => {
    const reposOf = new Map<string, string>();
    for (const r of repos.data ?? none) if (r.project_id && !r.archived_at) reposOf.set(r.project_id, `${reposOf.get(r.project_id) ?? ""} ${repoName(r.remote_url)}`);
    // Subagents are reached from their thread; crew threads stay searchable with their captain hint.
    const all = new Map([...(live.data ?? none), ...(archived.data ?? none)].map((t) => [t.id, t]));
    return [...all.values()]
      .filter((t) => !t.parent_id)
      .sort((a, b) => Number(!!a.archived_at) - Number(!!b.archived_at) || active(b).localeCompare(active(a)))
      .map((t) => {
        const project = projectOf.get(t.project_id ?? "");
        const captain = t.captain_id ? all.get(t.captain_id) : undefined;
        const capLabel = isCaptain(t) ? "capitán" : captain ? `tripulación ${captain.title}` : "";
        return {
          id: `thread:${t.id}`, title: t.title, keywords: `${t.branch ?? ""} ${project?.name ?? ""} ${reposOf.get(t.project_id ?? "") ?? ""} ${capLabel}`,
          icon: isCaptain(t) ? glyph(Compass, "text-accent-mark") : project ? () => <ProjectIcon project={project} className="size-5" /> : glyph(ChatCircle),
          hint: captain ? captain.title || "Capitán" : project?.name,
          ...threadMeta(t),
          run: () => go({ to: "/threads/$threadId", params: { threadId: t.id } }),
        };
      });
  }, [live.data, archived.data, repos.data, projectOf, go]);

  const cards = board.data?.cards;
  const tasks = useMemo<Entry[]>(() => [...(cards ?? none)]
    .sort((a, b) => Number(closed(a)) - Number(closed(b)) || b.updated_at.localeCompare(a.updated_at))
    .map((c) => taskEntry(c, projectOf.get(c.project_id ?? "")?.name, go)), [cards, projectOf, go]);

  // The overview has the open ones; the cards also bring the closed ones that a
  // task keeps, whose pull requests may only have the title of the task.
  const [pulls, issues] = useMemo(() => {
    const found = { pulls: new Map<string, GithubItem>(), issues: new Map<string, GithubItem>() };
    const add = (i: GithubItem) => { const key = githubRefKey(i.repo, i.number); if (i.title && i.repo.includes("/") && !found[i.kind].has(key)) found[i.kind].set(key, i); };
    const ofTasks = new Set((cards ?? none).flatMap((c) => { const n = issueNumber(c); return c.repo && n ? [githubRefKey(c.repo, n)] : []; }));
    for (const p of github.data?.pulls ?? none) add({ ...p, kind: "pulls", state: pullState(p), updated: p.updated_at });
    for (const i of github.data?.issues ?? none) add({ ...i, kind: "issues", state: "open", updated: i.updated_at, task: ofTasks.has(githubRefKey(i.repo, i.number)) });
    for (const c of cards ?? none) {
      for (const p of [...(c.pulls ?? none), ...(c.history ?? none)]) add({ ...p, title: p.title || c.title, kind: "pulls", updated: p.updated_at ?? c.updated_at });
      const number = issueNumber(c);
      if (c.repo && number) add({ repo: c.repo, number, task: true, title: c.title, kind: "issues", state: c.external_state === "closed" && c.state_reason === "not_planned" ? "not_planned" : c.external_state, updated: c.updated_at });
    }
    const over = (i: GithubItem) => Number(i.state === "merged" || i.state === "closed" || i.state === "not_planned");
    return [found.pulls, found.issues].map((m) => [...m.values()]
      .sort((a, b) => over(a) - over(b) || (b.updated ?? "").localeCompare(a.updated ?? ""))
      .map((i) => githubEntry(i, go)));
  }, [github.data, cards, go]);

  const rest = useMemo<Group[]>(() => [
    { id: "projects", label: "Proyectos", category: "projects", entries: (projects.data ?? none).map((p) => ({
      id: `project:${p.id}`, title: p.name, keywords: p.description, icon: () => <ProjectIcon project={p} className="size-5" />, hint: p.description,
      run: () => go({ to: "/projects/$id", params: { id: p.id } }),
    })) },
    { id: "automations", label: "Automatizaciones", category: "automations", entries: (automations.data ?? none).map((a) => ({
      id: `automation:${a.id}`, title: a.name, keywords: `${a.thread_title ?? ""} ${a.node_name ?? ""}`, icon: glyph(FlowArrow), hint: a.thread_title,
      meta: a.problem ? "Con problemas" : AUTOMATION_STATUS[a.status] ?? "", metaTone: a.problem ? "text-warning-text" : undefined,
      run: () => events.openSettings.emit({ section: "automations", option: a.name }),
    })) },
    { id: "artifacts", label: "Artefactos", category: "artifacts", entries: [...(artifacts.data ?? none)].sort((a, b) => b.updated_at.localeCompare(a.updated_at)).map((a) => {
      const kind = artifactKind(a.kind);
      const project = projectOf.get(a.project_id ?? "")?.name;
      return { id: `artifact:${a.id}`, title: a.title, keywords: `${kind.label} ${project ?? ""}`, icon: glyph(kind.icon, kind.tone), hint: project ?? "General", meta: ago(a.updated_at), run: () => go({ to: "/artifacts/$id", params: { id: a.id } }) };
    }) },
    { id: "settings", label: "Ajustes", category: "settings", entries: settingsEntries },
    { id: "nodes", label: "Entornos", category: "settings", entries: [
      ...(node.data ? [{ id: node.data.node.id, name: node.data.node.name, meta: "Este nodo" }] : none),
      ...(mesh.data?.peers ?? none).filter((p) => !p.revoked).map((p) => ({ id: p.id, name: p.name, meta: p.connected ? "Conectado" : "Desconectado" })),
    ].map((n) => ({ id: `node:${n.id}`, title: n.name, icon: glyph(HardDrives), meta: n.meta, run: () => go({ to: "/environments", search: { node: n.id } as never }) })) },
    { id: "skills", label: "Skills", category: "settings", entries: (skills.data ?? none).map((s) => ({
      id: `skill:${s.id}`, title: s.name, keywords: s.description, icon: glyph(Lightning), hint: s.description, run: () => go({ to: "/skills", search: { skill: s.id } }),
    })) },
    { id: "connectors", label: "Conectores", category: "settings", entries: (connectors.data ?? none).map((c) => ({
      id: `connector:${c.id}`, title: c.name, keywords: c.url, icon: glyph(Plugs), meta: c.enabled ? undefined : "Desactivado", run: () => events.openSettings.emit({ section: "connectors", option: c.name }),
    })) },
    { id: "memories", label: "Memorias", category: "settings", entries: (memories.data ?? none).map((m) => ({
      id: `memory:${m.id}`, title: m.title, keywords: `${m.labels.join(" ")} ${m.content}`, icon: glyph(Brain), hint: projectOf.get(m.scope_id)?.name, meta: ago(m.updated_at),
      run: () => go({ to: "/memories", search: { q: m.title, kind: undefined } }),
    })) },
  ], [projects.data, automations.data, artifacts.data, node.data, mesh.data, skills.data, connectors.data, memories.data, projectOf, go]);

  const groups = useMemo<Group[]>(() => [
    { id: "threads", label: "Hilos", category: "threads", entries: threads },
    ...actions,
    { id: "tasks", label: "Tareas", category: "tasks", entries: tasks },
    { id: "pulls", label: "Pull requests", category: "pulls", entries: pulls },
    { id: "issues", label: "Issues", category: "issues", entries: issues },
    ...rest,
  ], [threads, actions, tasks, pulls, issues, rest]);
  const failed = [projects, live, archived, board, artifacts, automations, memories, skills, connectors, node, mesh].some((l) => l.isError && !l.data);
  return { groups, failed, projectOf, cards };
}
