import { ArrowClockwise, Play } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { Icon } from "../../components/icon";
import { type ThreadView } from "../../api/client";
import { useResumeThread } from "../../api/queries/threads";
import { qk } from "../../api/queries/keys";

export function SyncFailedRecovery({ t }: { t: ThreadView }) {
  const qc = useQueryClient();
  const resume = useResumeThread(t.id, {
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.thread(t.id) });
      qc.invalidateQueries({ queryKey: qk.threads() });
    },
  });

  if (t.blocked_reason !== "sync_failed" || t.running) return null;

  const branch = t.blocked_branch || t.branch;
  return (
    <div
      role="region"
      aria-label="Error de sincronización con origin"
      className="mt-3 flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-amber-200 bg-amber-50/90 px-3.5 py-2.5 text-sm text-amber-950 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200"
    >
      <div className="min-w-0 flex-1 space-y-0.5 text-xs leading-relaxed">
        <p className="font-medium">
          No se pudo sincronizar {branch ? `«${branch}»` : "la rama"} con origin. El agente no ha empezado.
        </p>
        {t.blocked_detail && (
          <p className="truncate opacity-80" title={t.blocked_detail}>
            {t.blocked_detail}
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={resume.isPending}
          onClick={() => resume.mutate({})}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-amber-900 px-3 text-xs font-medium text-white transition-colors hover:bg-amber-800 disabled:opacity-50 dark:bg-amber-500/20 dark:text-amber-200 dark:hover:bg-amber-500/30"
        >
          <Icon icon={ArrowClockwise} className={`size-3.5 ${resume.isPending ? "animate-spin" : ""}`} />
          Reintentar
        </button>
        <button
          type="button"
          disabled={resume.isPending}
          onClick={() => resume.mutate({ skip_sync: true })}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-amber-300 bg-white/80 px-3 text-xs font-medium text-amber-950 transition-colors hover:bg-amber-100 disabled:opacity-50 dark:border-amber-800/60 dark:bg-transparent dark:text-amber-200 dark:hover:bg-amber-950/50"
        >
          <Icon icon={Play} className="size-3.5" />
          Continuar sin sincronizar
        </button>
      </div>
    </div>
  );
}
