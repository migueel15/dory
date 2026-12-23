import { useNavigate } from "@tanstack/react-router";
import { repoName } from "../api/client";
import { useRepositories } from "../api/queries/hooks";
import { useCreateThread } from "../api/queries/threads";
import { Button,ErrorText,Modal } from "../components/ui";
import { useLaunchForm } from "../features/composer/launch-picker";
import { autoMessage } from "../lib/auto-message";
import { LaunchModal, TaskLaunch } from "../features/board/task-launch";

type Props = { resolve?: boolean; repo: string; number: number; onClose: () => void };

export function DefineIssueDialog({ resolve, repo, number, onClose }: Props) {
  const repos = useRepositories();
  const registered = repos.data?.find(r => repoName(r.remote_url).toLowerCase() === repo.toLowerCase());
  if (resolve) return <ResolveConflicts repo={repo} number={number} onClose={onClose} />;
  return <LaunchModal title={`Definir · ${repo}#${number}`} onClose={onClose}>
    {registered ? <TaskLaunch action="define" issue={{ repo, number, project: registered.project_id, repository: registered.id }} onClose={onClose} />
      : repos.isSuccess ? <p>Añade el repositorio a un proyecto de Dory para definir la tarea.</p> : <ErrorText error={repos.error} />}
  </LaunchModal>;
}

function ResolveConflicts({ repo, number, onClose }: Props) {
  const navigate = useNavigate();
  const repos = useRepositories();
  const registered = repos.data?.find((r) => repoName(r.remote_url).toLowerCase() === repo.toLowerCase());
  const form = useLaunchForm({ section: "resolve" });
  const agent = useCreateThread(() => {
      form.remember();
      const context = `Resuelve los conflictos de merge de la pull request #${number} de ${repo}. Usa \`gh pr checkout ${number}\` en un worktree aparte, fusiona la rama base, resuelve los conflictos, ejecuta los tests y sube la rama.`;
      const text = autoMessage("pr-conflicts", { repo, pr: number }, context);
      return { ...form.value, project_id: registered?.project_id ?? null, repository_id: registered?.id, title: `Conflictos de ${repo}#${number}`, text };
    }, {
    onSuccess: (r) => navigate({ to: "/threads/$threadId", params: { threadId: r.thread_id } })
  });
  return (
    <Modal title={`Resolver conflictos de #${number}`} onClose={onClose}>
      <div className="space-y-2">
        {form.fields}
        <Button onClick={() => agent.mutate()} disabled={!form.ready || agent.isPending}>Lanzar</Button>
        <ErrorText error={agent.error ?? form.error} />
      </div>
    </Modal>
  );
}
