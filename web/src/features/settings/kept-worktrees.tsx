import { Check, Copy, GitBranch, Trash } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { qk } from "../../api/queries/keys";
import { useKeptWorktrees, useRemoveThreadWorktree } from "../../api/queries/threads";
import { askConfirm } from "../../components/confirm";
import { Icon } from "../../components/icon";
import { copyText, ErrorText, iconButton } from "../../components/ui";

// KeptWorktrees warns about the worktrees of archived threads that were not
// deleted because they have uncommitted changes, and deletes them on request.
export function KeptWorktrees() {
  const qc = useQueryClient();
  const kept = useKeptWorktrees({ refetchInterval: 30_000 });
  const remove = useRemoveThreadWorktree({
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.keptWorktrees() }),
  });
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const timer = useRef<number | null>(null);
  useEffect(() => () => { if (timer.current) window.clearTimeout(timer.current); }, []);

  const copyPath = (id: string, path: string) => {
    void copyText(path).then((ok) => {
      if (!ok) return;
      setCopiedId(id);
      if (timer.current) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopiedId(null), 1500);
    });
  };

  const dirty = (kept.data ?? []).filter((k) => k.dirty);
  if (!dirty.length) return null;
  return (
    <div role="status" className="mx-2 mb-2 space-y-2 rounded-lg border border-warning-border bg-warning-subtle p-2.5 text-xs text-warning-text">
      <p className="font-medium">
        {dirty.length === 1 ? "Worktree conservado con cambios sin commitear" : "Worktrees conservados con cambios sin commitear"}
      </p>
      <div className="divide-y divide-warning-border/60">
        {dirty.map((k) => {
          const title = k.thread_title?.trim() || "Hilo sin título";
          const copied = copiedId === k.thread_id;
          return (
            <div key={k.thread_id} className="space-y-1 py-1.5 first:pt-0 last:pb-0">
              <div className="flex items-center gap-1">
                <Link
                  to="/threads/$threadId"
                  params={{ threadId: k.thread_id }}
                  title={`Abrir hilo: ${title}`}
                  className="min-w-0 flex-1 truncate font-medium text-slate-900 hover:underline dark:text-text"
                >
                  {title}
                </Link>
                <button
                  type="button"
                  onClick={() => copyPath(k.thread_id, k.path)}
                  title={copied ? "Ruta copiada" : `Copiar ruta: ${k.path}`}
                  aria-label="Copiar ruta del worktree"
                  className={`${iconButton} h-6 min-w-6 max-sm:h-11 max-sm:min-w-11`}
                >
                  <Icon icon={copied ? Check : Copy} className="size-3.5" />
                </button>
                <button
                  type="button"
                  disabled={remove.isPending}
                  onClick={() =>
                    askConfirm("¿Eliminar el worktree? Se perderán los cambios sin commitear.", "Eliminar").then(
                      (ok) => ok && remove.mutate(k.thread_id),
                    )
                  }
                  title="Eliminar worktree"
                  aria-label="Eliminar worktree"
                  className={`${iconButton} h-6 min-w-6 max-sm:h-11 max-sm:min-w-11 enabled:hover:text-danger-text`}
                >
                  <Icon icon={Trash} className="size-3.5" />
                </button>
              </div>
              {(k.project_name || k.branch) && (
                <div className="flex items-center gap-1.5 text-[0.6875rem] text-slate-600 dark:text-text-secondary">
                  {k.project_name && <span className="truncate">{k.project_name}</span>}
                  {k.project_name && k.branch && <span aria-hidden="true">·</span>}
                  {k.branch && (
                    <span className="inline-flex min-w-0 items-center gap-1 font-mono">
                      <Icon icon={GitBranch} className="size-3 shrink-0" />
                      <span className="truncate">{k.branch}</span>
                    </span>
                  )}
                </div>
              )}
              <p className="truncate font-mono text-[0.6875rem] text-slate-500 dark:text-muted" title={k.path}>
                {k.path}
              </p>
            </div>
          );
        })}
      </div>
      <ErrorText error={remove.error} />
    </div>
  );
}
