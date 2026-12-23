import { GitBranch, HardDrives, TreeStructure } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { api } from "../../api/client";
import type { Task, ThreadView } from "../../api/types.gen";
import { useCall, useNode, useRepositories } from "../../api/queries/hooks";
import { qk } from "../../api/queries/keys";
import { Button, ErrorText, Modal } from "../../components/ui";
import { Icon } from "../../components/icon";
import { planMessage } from "../../lib/auto-message";
import { launchModels, useLaunchBranch, useLaunchForm } from "../composer/launch-picker";
import { Chip, ModelPicker } from "../composer/model-picker";

export function LaunchModal({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  return createPortal(<div data-task-launch>
    <Modal title={title} onClose={onClose} className="!overflow-visible !max-w-2xl [&>div:first-child>h2]:line-clamp-2">{children}</Modal>
  </div>, document.body);
}

type Target = Pick<Task, "id" | "project_id" | "repository_id" | "title" | "description">;
type Props = {
  action: "define" | "implement";
  task?: Target;
  issue?: { repo: string; number: number; project: string; repository: string };
  current?: ThreadView;
  blocked?: string;
  onClose: () => void;
};

export function TaskLaunch({ action, task, issue, current, blocked, onClose }: Props) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const project = task?.project_id ?? issue?.project;
  const local = useNode().data?.node.id;
  const owner = current?.node_id === local ? "local" : current?.node_id;
  const form = useLaunchForm({ section: "task", project, repository: issue?.repository ?? task?.repository_id ?? undefined, initial: current && { ...current, node: owner } });
  const { node, provider, model, effort } = form.value;
  const { models, effortsOf } = launchModels(form);
  const repos = useRepositories();
  const git = !current && !!(issue || task?.repository_id || repos.data?.some(r => r.project_id === project));
  const [space, setSpace] = useState<string>();
  const [base, setBase] = useState("");
  const mode = space ?? (action === "implement" ? "worktree" : form.defaultWorkspace);
  const worktree = mode === "worktree";
  const { branchList, branch } = useLaunchBranch(node, git ? project : undefined, worktree, base);
  const environment = form.nodes.find(n => n.value === node)?.label;
  const problem = blocked || (!project || !environment || !form.homes.includes(node) || (current && owner !== node)
    ? "No hay un nodo conectado disponible para este proyecto."
    : current && (current.task_id !== task?.id || current.archived_at || current.running || current.blocked_reason || current.status === "working" || current.status === "waiting" || current.state_stale)
      ? "El hilo no está disponible para continuar." : "");
  const empty = git && branchList.isSuccess && !branchList.data.branches.length;
  const ready = form.ready && !problem && repos.isSuccess && !form.loadingDefaults &&
    (!git || (branchList.isSuccess && !branchList.isFetching && (empty || !!branch)));
  const launch = useCall(async (_open: boolean) => {
    if (!ready) throw new Error("Revisa el destino del hilo.");
    form.remember();
    const target = issue ? await api.issueTask(issue.repo, issue.number, { title: "", description: "" }) : task;
    if (!target) throw new Error("Falta la tarea.");
    if (current) {
      await api.implementPlan(current.id, target.id, { provider, model, effort });
      return { thread_id: current.id };
    }
    const choice = { ...form.value, ...(empty ? { worktree: false } : git ? { worktree, base_branch: worktree ? branch : undefined } : {}) };
    if (action === "implement") return api.launch(target.id, choice);
    return api.createThread({ ...choice, project_id: target.project_id, repository_id: target.repository_id ?? undefined,
      task_id: target.id, kind: "plan", title: `Definir: ${target.title}`, text: planMessage(target) });
  }, {
    onSuccess: (result, open) => {
      qc.invalidateQueries({ queryKey: qk.board() });
      qc.invalidateQueries({ queryKey: qk.threads() });
      if (current) qc.invalidateQueries({ queryKey: qk.thread(current.id) });
      if (task) qc.invalidateQueries({ queryKey: qk.card(task.id) });
      onClose();
      if (open) navigate({ to: "/threads/$threadId", params: { threadId: result.thread_id } });
    },
  });
  const disabled = !ready || launch.isPending;
  return <div className="space-y-3">
    <div className="flex flex-wrap items-center gap-1">
      <ModelPicker models={models} providers={form.providers} modelId={model} selected={JSON.stringify([provider, model])}
        effort={effort} effortsOf={effortsOf} onChange={(value, level) => {
          const option = models.find(m => m.value === value);
          if (option) form.selectModel(option.provider, option.model, level);
        }} />
      {!current && form.nodes.length > 0 && <Chip title="Nodo" icon={<Icon icon={HardDrives} />} value={node} options={form.nodes}
        onChange={value => { form.setNode(value); setBase(""); }} />}
      {git && !empty && <>
        <Chip title="Espacio de trabajo" icon={<Icon icon={TreeStructure} />} value={mode}
          options={[{ value: "checkout", label: "Checkout actual" }, { value: "worktree", label: "Nuevo worktree" }]}
          onChange={value => { setSpace(value); setBase(""); }} />
        {worktree && <Chip title="Rama de partida" prefix="Desde" icon={<Icon icon={GitBranch} />} value={branch}
          options={(branchList.data?.branches ?? []).map(b => ({ value: b, label: b }))} onChange={setBase} />}
      </>}
    </div>
    <p className="break-all text-xs text-slate-500 dark:text-muted">{problem || (current
      ? [environment, current.worktree, current.branch].filter(Boolean).join(" · ")
      : git && !empty ? `${worktree ? "Nuevo worktree desde" : "Checkout actual en"} ${branch || "…"} · ${environment}` : environment)}</p>
    <ErrorText error={launch.error ?? form.error ?? branchList.error ?? repos.error} />
    <div className="flex flex-wrap justify-end gap-2">
      {!current && <Button variant="ghost" disabled={disabled} onClick={() => launch.mutate(true)}>Enviar e ir</Button>}
      <Button disabled={disabled} onClick={() => launch.mutate(false)}>{launch.isPending ? "Enviando…" : current ? "Continuar" : action === "define" ? "Definir" : "Implementar"}</Button>
    </div>
  </div>;
}
