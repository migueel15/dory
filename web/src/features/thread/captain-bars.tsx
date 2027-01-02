import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Compass } from "@phosphor-icons/react";
import { api, type Thread } from "../../api/client";
import { qk } from "../../api/queries/keys";
import { useThreadSummary } from "../../api/queries/threads";
import { Icon } from "../../components/icon";
import { showToast } from "../../components/notices";

export function CaptainWorkerBar({ thread, underHeader = false }: { thread: Thread; underHeader?: boolean }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const captainId = thread.captain_id ?? "";
  const captain = useThreadSummary(captainId, { enabled: !!captainId, staleTime: 60_000 });
  const title = captain.data?.title || "Capitán";

  const remove = async () => {
    try {
      await api.threadAction(thread.id, { action: "assign_captain", captain_id: "" });
      qc.invalidateQueries({ queryKey: qk.thread(thread.id) });
      qc.invalidateQueries({ queryKey: qk.threads() });
      if (captainId) qc.invalidateQueries({ queryKey: qk.threadCaptain(captainId) });
      showToast({ title: "Hilo sacado de la tripulación" });
    } catch (err) {
      showToast({ kind: "thread.error", title: err instanceof Error ? err.message : String(err) });
    }
  };

  return (
    <div
      className={`pointer-events-none relative z-[15] shrink-0 ${
        underHeader ? "max-sm:mt-[calc(3.75rem_+_var(--safe-top))]" : ""
      }`}
    >
      <div className="pointer-events-auto mx-auto flex w-full max-w-[55.2rem] items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-2 py-1.5 sm:px-6 dark:border-border dark:bg-canvas">
        <div className="flex min-w-0 items-center gap-1.5">
          <Icon icon={Compass} className="size-4 shrink-0 text-accent-mark" />
          <span className="truncate text-xs text-slate-600 dark:text-text-secondary">
            Gestionado por <span className="font-medium text-slate-900 dark:text-text">{title}</span>
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => void navigate({ to: "/threads/$threadId", params: { threadId: captainId } })}
            className="h-7 max-sm:h-9 rounded-md px-2 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-raised"
          >
            Ir al capitán
          </button>
          <button
            type="button"
            onClick={() => void remove()}
            className="h-7 max-sm:h-9 rounded-md px-2 text-xs text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-muted dark:hover:bg-raised dark:hover:text-text"
          >
            Sacar
          </button>
        </div>
      </div>
    </div>
  );
}
