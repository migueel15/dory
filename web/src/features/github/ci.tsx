import { CheckCircle, MinusCircle, Prohibit, Spinner, XCircle, type IconProps } from "@phosphor-icons/react";
import type { CardPull } from "../../api/client";
import { useGithubOverview } from "../../api/queries/github";
import { Icon } from "../../components/icon";

export type Checks = Pick<CardPull, "ci" | "ci_passed" | "ci_failed" | "ci_pending">;

// Phosphor-compatible custom glyphs for draft and closed pull requests.
export function GitPullRequestDraft({ size = "1em", color = "currentColor", ...rest }: IconProps) {
  return (
    <svg viewBox="0 0 256 256" width={size} height={size} fill="none" stroke={color} {...rest}>
      <circle cx="72" cy="64" r="24" strokeWidth="16" />
      <circle cx="72" cy="192" r="24" strokeWidth="16" />
      <circle cx="184" cy="192" r="24" strokeWidth="16" />
      <line x1="72" y1="88" x2="72" y2="168" strokeWidth="16" />
      <line x1="184" y1="64" x2="184" y2="76" strokeLinecap="round" strokeWidth="18" />
      <line x1="184" y1="108" x2="184" y2="120" strokeLinecap="round" strokeWidth="18" />
      <line x1="184" y1="152" x2="184" y2="168" strokeLinecap="round" strokeWidth="16" />
    </svg>
  );
}
GitPullRequestDraft.displayName = "GitPullRequestDraft";

export function GitPullRequestClosed({ size = "1em", color = "currentColor", ...rest }: IconProps) {
  return (
    <svg viewBox="0 0 256 256" width={size} height={size} fill="none" stroke={color} {...rest}>
      <circle cx="72" cy="64" r="24" strokeWidth="16" />
      <circle cx="72" cy="192" r="24" strokeWidth="16" />
      <circle cx="184" cy="192" r="24" strokeWidth="16" />
      <line x1="72" y1="88" x2="72" y2="168" strokeWidth="16" />
      <line x1="184" y1="120" x2="184" y2="168" strokeLinecap="round" strokeWidth="16" />
      <line x1="164" y1="44" x2="204" y2="84" strokeLinecap="round" strokeWidth="16" />
      <line x1="204" y1="44" x2="164" y2="84" strokeLinecap="round" strokeWidth="16" />
    </svg>
  );
}
GitPullRequestClosed.displayName = "GitPullRequestClosed";

export const runningTone = "text-warning-text";

export function ciStatus(p?: Checks | null) {
  const pending = p?.ci_pending ?? 0;
  const done = (p?.ci_passed ?? 0) + (p?.ci_failed ?? 0);
  const total = done + pending;
  const running = pending > 0 || p?.ci === "PENDING" || p?.ci === "EXPECTED";
  const cancelled = p?.ci === "CANCELLED";
  const failed = cancelled || !!p?.ci_failed || p?.ci === "FAILURE" || p?.ci === "ERROR";
  // A workflow can still be active between jobs. Never show a finished
  // fraction while GitHub is preparing the next phase.
  const progress = pending > 0 ? `${done}/${total}` : "";
  const fraction = total > 0 ? `${done}/${total}` : "";
  const look = running
    ? { icon: Spinner, tone: runningTone, spin: true, label: progress ? `CI en curso · ${done} de ${total} comprobaciones visibles terminadas` : "CI en curso" }
    : cancelled ? { icon: Prohibit, tone: "text-warning-text", spin: false, label: fraction ? `CI cancelada · ${fraction}` : "CI cancelada" }
    : failed ? { icon: XCircle, tone: "text-danger-text", spin: false, label: fraction ? `CI fallida · ${fraction}` : "CI fallida" }
    : p?.ci === "SUCCESS" ? { icon: CheckCircle, tone: "text-success-text", spin: false, label: fraction ? `CI correcta · ${fraction}` : "CI correcta" }
    : { icon: MinusCircle, tone: "text-slate-500 dark:text-muted", spin: false, label: p?.ci === "SKIPPED" ? "CI omitida" : "Sin CI" };
  return { ...look, progress, fraction, running, failed, visible: running || failed || !!p?.ci };
}

export function CIIndicator({ pull, showCount = false, className = "" }: { pull?: Checks | null; showCount?: boolean; className?: string }) {
  const ci = ciStatus(pull);
  if (!ci.visible) return null;
  return <span role="img" aria-label={ci.label} title={ci.label}
    className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap align-middle text-[0.6875rem] tabular-nums ${ci.tone} ${className}`}>
    <Icon icon={ci.icon} aria-hidden className={`size-3.5${ci.spin ? " animate-spin" : ""}`} />{showCount ? ci.fraction : ""}
  </span>;
}

// References without their own snapshot share the open overview.
export function LinkedCI({ repo, number, showCount = false, className = "" }: { repo: string; number: number; showCount?: boolean; className?: string }) {
  const overview = useGithubOverview<Checks | undefined>({ staleTime: 60_000, retry: false,
    select: data => data.pulls.find(p => p.number === number && p.repo.toLowerCase() === repo.toLowerCase()),
  });
  return <CIIndicator pull={overview.data} showCount={showCount} className={className} />;
}
