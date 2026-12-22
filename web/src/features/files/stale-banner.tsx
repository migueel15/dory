import { Warning } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";

type StaleBannerProps = {
  removed?: boolean;
  canMerge: boolean;
  onReload: () => void;
  onViewDiff: () => void;
  onMerge: () => void;
  onKeepMine: () => void;
};

export function StaleBanner({
  removed,
  canMerge,
  onReload,
  onViewDiff,
  onMerge,
  onKeepMine,
}: StaleBannerProps) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-800 dark:text-amber-300">
      <div className="flex items-center gap-1.5">
        <Icon icon={Warning} className="size-4 shrink-0" />
        <span>
          {removed
            ? "Este archivo se ha borrado en disco. Guardar volverá a crearlo."
            : "Este archivo ha cambiado en disco mientras tenías ediciones sin guardar."}
        </span>
      </div>
      {!removed && (
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onReload}
            className="rounded bg-amber-500/20 px-2 py-0.5 font-medium hover:bg-amber-500/30"
          >
            Recargar
          </button>
          <button
            type="button"
            onClick={onViewDiff}
            className="rounded bg-amber-500/20 px-2 py-0.5 font-medium hover:bg-amber-500/30"
          >
            Ver diff
          </button>
          {canMerge && (
            <button
              type="button"
              onClick={onMerge}
              className="rounded bg-amber-500/20 px-2 py-0.5 font-medium hover:bg-amber-500/30"
            >
              Combinar
            </button>
          )}
          <button
            type="button"
            onClick={onKeepMine}
            className="rounded px-2 py-0.5 hover:bg-amber-500/20"
          >
            Mantener lo mío
          </button>
        </div>
      )}
    </div>
  );
}
