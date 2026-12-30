import { CheckCircle, Clock, MinusCircle, Prohibit, XCircle } from "@phosphor-icons/react";
import type { CardPull } from "../../api/client";
import { useGithubOverview } from "../../api/queries/github";
import { Icon } from "../../components/icon";

export type Checks = Pick<CardPull, "ci" | "ci_passed" | "ci_failed" | "ci_pending">;

export const runningTone = "text-blue-600 dark:text-blue-400";

export function ciStatus(p?: Checks | null) {
  const pending = p?.ci_pending ?? 0;
  const done = (p?.ci_passed ?? 0) + (p?.ci_failed ?? 0);
  const running = pending > 0 || p?.ci === "PENDING" || p?.ci === "EXPECTED";
  const cancelled = p?.ci === "CANCELLED";
  const failed = cancelled || !!p?.ci_failed || p?.ci === "FAILURE" || p?.ci === "ERROR";
  // A workflow can still be active between jobs. Never show a finished
  // fraction while GitHub is preparing the next phase.
  const progress = pending > 0 ? `CI ${done}/${done + pending}` : "";
  const look = running
    ? { icon: Clock, tone: runningTone, label: progress ? `CI en curso · ${done} de ${done + pending} comprobaciones visibles terminadas` : "CI en curso" }
    : cancelled ? { icon: Prohibit, tone: "text-warning-text", label: "CI cancelada" }
    : failed ? { icon: XCircle, tone: "text-danger-text", label: "CI fallida" }
    : p?.ci === "SUCCESS" ? { icon: CheckCircle, tone: "text-success-text", label: "CI correcta" }
    : { icon: MinusCircle, tone: "text-slate-500 dark:text-muted", label: p?.ci === "SKIPPED" ? "CI omitida" : "Sin CI" };
  return { ...look, progress, running, failed, visible: running || failed || !!p?.ci };
}

export function CIIndicator({ pull }: { pull?: Checks | null }) {
  const ci = ciStatus(pull);
  if (!ci.visible) return null;
  return <span role="img" aria-label={ci.label} title={ci.label}
    className={`inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap align-middle text-[0.6875rem] tabular-nums ${ci.tone}`}>
    <Icon icon={ci.icon} aria-hidden className="size-3.5" />{ci.progress}
  </span>;
}

// References without their own snapshot share the open overview.
export function LinkedCI({ repo, number }: { repo: string; number: number }) {
  const overview = useGithubOverview<Checks | undefined>({ staleTime: 60_000, retry: false,
    select: data => data.pulls.find(p => p.number === number && p.repo.toLowerCase() === repo.toLowerCase()),
  });
  return <CIIndicator pull={overview.data} />;
}
